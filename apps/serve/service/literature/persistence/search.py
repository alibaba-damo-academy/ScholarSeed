"""Persistent literature-owned agentic search tasks."""

from __future__ import annotations

import asyncio
import builtins
import json
import logging
import os
import re
import shutil
import tempfile
import time
from collections.abc import AsyncGenerator
from contextlib import aclosing
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal
from uuid import uuid4

from scholarseed_runtime.contract import RuntimeEventKind
from service.chat.constants import SSE_HEARTBEAT_SECONDS
from service.invocation.service.model import (
    DEFAULT_INVOCATION_EXECUTION,
    InvocationCommand,
    InvocationSkill,
)
from service.invocation.service.runtime import (
    InvocationService,
    TrustedInvocationWorkspace,
)
from service.literature.service.discovery import SKILL_ID, DiscoverySearch
from service.paths import (
    LITERATURE_SEARCH_DELETE_FLAG_FILENAME,
    LITERATURE_SEARCH_DIR,
    LITERATURE_SEARCH_QUERY_FILENAME,
    LITERATURE_SEARCH_STATE_FILENAME,
    LITERATURE_SEARCH_TASK_PREFIX,
)
from service.platform.activity import Activities, ActivityDomain

FAST_SEARCH_HEURISTIC_SCORE = "relevance_score"
SEARCH_PROMPT_TEMPLATE = """
### Search Protocol Instructions

This is a **one-time, quick retrieval** via the search bar. Users have **no entry point for multi-turn dialogue**, and the keywords are **finalized by the user**. Even if the scope is broad, **do not ask follow-up questions**.

*   **Do not request clarification.**
*   **Do not provide options.**
*   **Immediately and strictly execute** the `Veryfast` workflow of the `fast-search` skill.

### Output Formatting & Progress Updates

The content wrapped between `<<<` and `>>>` will be **displayed to the user**. You must inform the user of the current step in **every stage** of execution using a **single, concise sentence**.

*   **Real-time Feedback Required:** Since skill execution takes time, you cannot wait until the end to output information. You must report progress at each step.
*   **Examples:**
    *   At the start: State your intended approach.
    *   Before calling a script: Describe what action you are taking.
    *   During branching logic: Explain the decision or next step.

### Critical Constraints

1.  **No Meta-Commentary:** **Do not** output sentences like *"The user wants me to wrap the output in <<< and >>>"*. This leaks internal instructions (specifically the character "and") to the user. **Even during reasoning/thinking processes, do not output such text.**
2.  **Completion Message:** Upon finishing the search, output **only** the completion status and the **number of results**. **Do not** output file paths.
3.  **Error Handling:** If any failure occurs or no result files are generated, output the **error reason**. If the `SCHOLARSEED_API_KEY` is missing, instruct the user that **login is required**.
4.  **Language Matching:** Your output language must match the **user's keyword language**.

**Search Keywords:** `{query}`
"""

SEARCH_RESULT_FILENAME = "metadata.json"
SEARCH_FAILURE_FILENAME = "search_failure.json"
SEARCH_FAILURE_MAX_BYTES = 4096
SEARCH_FAILURE_CODES = frozenset({"fast_search_target_unresolved", "fast_search_target_not_found"})
SEARCH_RESULT_FAILURE_STATUSES = frozenset({"missing", "invalid", "ambiguous"})
SEARCH_SCHEMA_VERSION = 1
SEARCH_RESULT_MAX_BYTES = 8 * 1024 * 1024
SEARCH_RESULT_MAX_PAPERS = 1_000
SEARCH_DELETE_WAIT_SECONDS = 10
SEARCH_TASK_PATTERN = re.compile(r"^task-(\d+)$")
SEARCH_STATUS_RUNNING = "running"
SEARCH_STATUS_COMPLETED = "completed"
SEARCH_STATUS_FAILED = "failed"
SEARCH_STATUS_INTERRUPTED = "interrupted"
SEARCH_STATUS_UNKNOWN = "unknown"
# A job still on disk but not in a success terminal state: this process has neither its in-memory state nor a way to resume it. The read side projects it uniformly
# into this read-only state instead of surfacing internal error codes or "unknown status" to users.
SEARCH_STATUS_UNRECOVERED = "search_interrupted"
SEARCH_COMPLETED_EVENT = "result.completed"
SEARCH_TERMINAL_STATUSES = {
    SEARCH_COMPLETED_EVENT: SEARCH_STATUS_COMPLETED,
    "invocation.failed": SEARCH_STATUS_FAILED,
    "invocation.interrupted": SEARCH_STATUS_INTERRUPTED,
    "invocation.unknown": SEARCH_STATUS_UNKNOWN,
}
SEARCH_TERMINAL_EVENTS = frozenset(SEARCH_TERMINAL_STATUSES)
SEARCH_RUNTIME_LOST = "literature_search_runtime_lost"
# Runtime events live only in memory: on Windows, a CreateFile/fsync/rename per event is intercepted by real-time scanning, indexers
# or sync-client handles (sharing violation), and one transient IO failure must not end the whole search. Persistence happens only twice —
# write known information at creation and the result snapshot at the success terminal state.
SEARCH_REPLAY_EVENT_LIMIT = 512
SEARCH_STATE_WRITE_ATTEMPTS = 4
SEARCH_STATE_WRITE_BACKOFF_SECONDS = 0.05
# The delete marker is a plain empty file; 0600 matches other job artifacts and keeps other local users out.
SEARCH_DELETE_FLAG_MODE = 0o600
# content.delta carries both reasoning and user-visible channels, and the adapter distinguishes them via data.role
# (packages/adapters/codex/scholarseed_codex/events.py). Reasoning text can contain literal <<< >>>,
# and mixing it into output pollutes the delimiter-based user-visible progress, so accumulate only the non-reasoning channel.
SEARCH_OUTPUT_EVENT_KIND = RuntimeEventKind.CONTENT_DELTA
SEARCH_REASONING_ROLE = "reasoning"

logger = logging.getLogger(__name__)


class LiteratureSearchError(RuntimeError):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass
class LiveSearch:
    """One search this process still owns: live state, replay buffer, SSE subscribers."""

    state: dict[str, Any]
    events: builtins.list[dict[str, Any]] = field(default_factory=builtins.list)
    subscribers: set[asyncio.Queue[dict[str, Any] | None]] = field(default_factory=set)
    task: asyncio.Task[None] | None = None

    @property
    def settled(self) -> bool:
        return str(self.state.get("status", "")) != SEARCH_STATUS_RUNNING

    def record(self, event: dict[str, Any]) -> None:
        self.events.append(event)
        overflow = len(self.events) - SEARCH_REPLAY_EVENT_LIMIT
        if overflow > 0:
            del self.events[:overflow]

    def broadcast(self, event: dict[str, Any] | None) -> None:
        # The subscription queue is unbounded: total events per search are already bounded by SEARCH_REPLAY_EVENT_LIMIT,
        # and a bounded queue would only drop events or hang on slow consumers.
        for subscriber in tuple(self.subscribers):
            subscriber.put_nowait(event)


class LiteratureSearchService:
    def __init__(
        self,
        invocations: InvocationService,
        *,
        activities: Activities,
        discovery: DiscoverySearch,
        root: Path = LITERATURE_SEARCH_DIR,
    ) -> None:
        self._activities = activities
        self._invocations = invocations
        self._discovery = discovery
        self._root = root.expanduser().resolve()
        self._root.mkdir(parents=True, exist_ok=True)
        self._live: dict[str, LiveSearch] = {}
        self._sweep_deleted()

    async def create(
        self, query: str, *, owner_id: str, user_id: str, origin: Literal["discovery"] | None = None
    ) -> dict[str, Any]:
        with self._activities.enter(ActivityDomain.LITERATURE, root=True):
            cleaned = query.strip()
            if not cleaned:
                raise LiteratureSearchError("literature_search_query_required")
            task_id, workspace = self._create_workspace()
            self._atomic_text(workspace / LITERATURE_SEARCH_QUERY_FILENAME, cleaned + "\n")
            try:
                if origin == "discovery":
                    await self._discovery.admit(workspace, user_id)
                    invocation_id = uuid4().hex
                    source = self._discovery.stream(
                        cleaned, workspace, owner_id, user_id, invocation_id
                    )
                else:
                    command = InvocationCommand(
                        prompt=SEARCH_PROMPT_TEMPLATE.format(query=cleaned),
                        skill=InvocationSkill(id=SKILL_ID),
                        developer_prompt=False,
                        execution=DEFAULT_INVOCATION_EXECUTION,
                    )
                    prepared = await self._invocations.prepare(
                        command,
                        owner_id=owner_id,
                        user_id=user_id,
                        trusted_workspace=TrustedInvocationWorkspace(
                            root=self._root, path=workspace
                        ),
                    )
                    invocation_id = prepared.record.invocation_id
                    source = self._invocations.stream(prepared)
            except Exception:
                self._remove(workspace)
                raise
            # Persist known information once at creation so query / owner / invocation_id survive a killed process,
            # and invocation_id remains the only clue to rejoin the trace ledger. Runtime events are no longer written per event.
            state = self._initial_state(task_id, cleaned, owner_id)
            if origin is not None:
                state["origin"] = origin
            state["invocation_id"] = invocation_id
            try:
                await self._publish_state(workspace, state)
            except Exception:
                # Do not leave an ownerless directory when even the creation record cannot be written; the caller returns 503 as runtime-unavailable.
                self._remove(workspace)
                raise
            live = LiveSearch(state=state)
            self._live[task_id] = live
            live.task = self._activities.spawn(
                ActivityDomain.LITERATURE,
                lambda: self._consume(task_id, workspace, source),
                name=f"literature-search-{task_id}",
            )
            return self._public(state)

    def list(self, *, owner_id: str) -> builtins.list[dict[str, Any]]:
        """只读投影: 本进程在跑的任务给内存态, 其余给磁盘快照, 绝不回写。"""
        items: builtins.list[dict[str, Any]] = []
        for workspace in self._workspaces():
            if self._flagged(workspace):
                # Marked deleted: equivalent to nonexistent for users, and real deletion is left to the next startup sweep.
                continue
            live = self._live.get(workspace.name)
            if live is not None and live.state.get("owner_id") == owner_id:
                items.append(self._public(live.state))
                continue
            state = self._read_state(workspace)
            if state is None or state.get("owner_id") != owner_id:
                continue
            items.append(self._public(self._restored(state)))
        return items

    async def events(
        self, task_id: str, *, owner_id: str, after_seq: int
    ) -> AsyncGenerator[dict[str, Any] | None, None]:
        live = self._live.get(task_id)
        if live is None or live.state.get("owner_id") != owner_id:
            # A persisted historical job has no live stream to subscribe to; finish after ownership validation and let the frontend render the terminal snapshot.
            self._owned(task_id, owner_id)
            return
        subscriber: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
        # Subscribe before replay: yields during replay let the consumer run, otherwise intermediate events are missed.
        live.subscribers.add(subscriber)
        try:
            next_seq = max(0, after_seq)
            for event in builtins.list(live.events):
                sequence = int(event["seq"])
                if sequence <= next_seq:
                    continue
                next_seq = sequence
                yield event
            if live.settled:
                return
            while True:
                try:
                    live_event = await asyncio.wait_for(
                        subscriber.get(), timeout=SSE_HEARTBEAT_SECONDS
                    )
                except TimeoutError:
                    yield None
                    continue
                if live_event is None:
                    return
                sequence = int(live_event["seq"])
                if sequence <= next_seq:
                    continue
                next_seq = sequence
                yield live_event
                if live.settled:
                    return
        finally:
            live.subscribers.discard(subscriber)

    def get(self, task_id: str, *, owner_id: str) -> dict[str, Any]:
        _workspace, state = self._owned(task_id, owner_id)
        live = self._live.get(task_id)
        if live is not None and live.state.get("owner_id") == owner_id:
            return self._public(live.state)
        return self._public(self._restored(state))

    async def delete(self, task_id: str, *, owner_id: str) -> None:
        _workspace, state = self._owned(task_id, owner_id)
        live = self._live.get(task_id)
        active = live.task if live is not None else None
        if active is not None and not active.done():
            if state.get("origin") == "discovery":
                active.cancel()
                await asyncio.gather(active, return_exceptions=True)
            else:
                await self._invocations.interrupt(
                    str(state.get("invocation_id", "")), owner_id=owner_id
                )
                try:
                    await asyncio.wait_for(
                        asyncio.shield(active), timeout=SEARCH_DELETE_WAIT_SECONDS
                    )
                except TimeoutError:
                    active.cancel()
                    await asyncio.gather(active, return_exceptions=True)
        if live is not None:
            live.broadcast(None)
        self._live.pop(task_id, None)
        checked, _state = self._owned(task_id, owner_id)
        self._remove(checked)

    async def _consume(
        self, task_id: str, workspace: Path, source: AsyncGenerator[dict | None, None]
    ) -> None:
        live = self._live.get(task_id)
        if live is None:
            return
        state = live.state
        try:
            async with aclosing(source):
                async for sourceEvent in source:
                    event = sourceEvent
                    if event is None:
                        continue
                    state["last_seq"] = int(event["seq"])
                    event_type = str(event["type"])
                    data = event.get("data", {})
                    if (
                        event_type == SEARCH_OUTPUT_EVENT_KIND.value
                        and str(data.get("role") or "") != SEARCH_REASONING_ROLE
                    ):
                        state["output"] += str(data.get("text") or data.get("delta") or "")
                    if event_type in SEARCH_TERMINAL_EVENTS:
                        state["completed_at"] = int(time.time() * 1000)
                        state["status"] = SEARCH_TERMINAL_STATUSES[event_type]
                        state["error"] = str(data.get("error", ""))
                        if event_type == SEARCH_COMPLETED_EVENT:
                            self._resolve_result(workspace, state)
                            # Persist the validated search result before broadcasting the terminal event.
                            await self._publish_state(workspace, state)
                            if state["status"] == SEARCH_STATUS_FAILED:
                                # Publish the literature result, not a misleading
                                # model-completed event before artifact validation.
                                event = {
                                    **event,
                                    "type": "invocation.failed",
                                    "data": {**data, "error": state["error"]},
                                }
                    live.record(event)
                    live.broadcast(event)
        except asyncio.CancelledError:
            state["status"] = SEARCH_STATUS_INTERRUPTED
            state["completed_at"] = int(time.time() * 1000)
            raise
        except Exception as error:
            # The fallback is no longer silent: the failure site, exception type and Windows sharing-violation code must be traceable.
            logger.error(
                "literature_search_runtime_lost task=%s invocation_id=%s last_seq=%s "
                "failure_type=%s errno=%s winerror=%s",
                task_id,
                state.get("invocation_id", ""),
                state.get("last_seq", 0),
                type(error).__name__,
                getattr(error, "errno", None),
                getattr(error, "winerror", None),
            )
            state["status"] = SEARCH_STATUS_UNKNOWN
            state["error"] = SEARCH_RUNTIME_LOST
            state["completed_at"] = int(time.time() * 1000)
        finally:
            live.broadcast(None)

    @staticmethod
    def _result_candidates(workspace: Path, filename: str) -> builtins.list[Path]:
        workspace = workspace.resolve()
        candidates: list[Path] = []
        for candidate in workspace.rglob(filename):
            if candidate.is_symlink() or not candidate.is_file():
                continue
            resolved = candidate.resolve()
            try:
                resolved.relative_to(workspace)
            except ValueError:
                continue
            candidates.append(resolved)
        return candidates

    def _failure_code(self, workspace: Path) -> str:
        failures = self._result_candidates(workspace, SEARCH_FAILURE_FILENAME)
        if len(failures) == 1:
            try:
                if failures[0].stat().st_size <= SEARCH_FAILURE_MAX_BYTES:
                    payload = json.loads(failures[0].read_text(encoding="utf-8"))
                    if (
                        isinstance(payload, dict)
                        and payload.get("schema") == "fast_search.failure.v1"
                    ):
                        code = payload.get("error")
                        if isinstance(code, str) and code in SEARCH_FAILURE_CODES:
                            return code
            except (OSError, UnicodeError, ValueError):
                pass
        return "literature_search_result_missing"

    def _resolve_result(self, workspace: Path, state: dict[str, Any]) -> None:
        candidates = self._result_candidates(workspace, SEARCH_RESULT_FILENAME)
        if not candidates:
            state["status"] = SEARCH_STATUS_FAILED
            state["result_status"] = "missing"
            state["error"] = self._failure_code(workspace)
            return
        if len(candidates) != 1:
            state["status"] = SEARCH_STATUS_FAILED
            state["result_status"] = "ambiguous"
            state["error"] = "literature_search_result_ambiguous"
            return
        candidate = candidates[0]
        try:
            if candidate.stat().st_size > SEARCH_RESULT_MAX_BYTES:
                raise ValueError("too_large")
            payload = json.loads(candidate.read_text(encoding="utf-8"))
            if (
                not isinstance(payload, dict)
                or not isinstance(payload.get("search_summary"), dict)
                or not isinstance(payload.get("papers"), list)
            ):
                raise ValueError("invalid")
            papers = payload["papers"]
            if len(papers) > SEARCH_RESULT_MAX_PAPERS or any(
                not self._valid_paper(paper) for paper in papers
            ):
                raise ValueError("invalid")
        except (OSError, UnicodeError, ValueError, KeyError, TypeError, json.JSONDecodeError):
            state["status"] = SEARCH_STATUS_FAILED
            state["result_status"] = "invalid"
            state["error"] = "literature_search_result_invalid"
            return
        state["result_status"] = "ready"
        state["result"] = payload

    @staticmethod
    def _valid_paper(paper: object) -> bool:
        if not isinstance(paper, dict) or not isinstance(paper.get("title"), str):
            return False
        authors = paper.get("authors", [])
        numeric = ("year", "citation_count", "tier")
        text = ("paper_id", "venue", "abstract", "doi", "arxiv_id", "reason", "access", "source")
        subtopics = paper.get("subtopics_covered", [])
        return (
            bool(paper["title"].strip())
            and isinstance(authors, list)
            and all(isinstance(author, str) for author in authors)
            and all(
                paper.get(key) is None
                or (isinstance(paper.get(key), int) and not isinstance(paper.get(key), bool))
                for key in numeric
            )
            and all(
                paper.get(key, "") is None or isinstance(paper.get(key, ""), str) for key in text
            )
            and isinstance(subtopics, list)
            and all(isinstance(subtopic, str) for subtopic in subtopics)
        )

    def _create_workspace(self) -> tuple[str, Path]:
        timestamp = int(time.time() * 1000)
        while True:
            task_id = f"{LITERATURE_SEARCH_TASK_PREFIX}{timestamp}"
            workspace = self._root / task_id
            try:
                workspace.mkdir()
                return task_id, workspace.resolve()
            except FileExistsError:
                timestamp += 1

    def _workspaces(self) -> builtins.list[Path]:
        rows = [
            child
            for child in self._root.iterdir()
            if child.is_dir()
            and not child.is_symlink()
            and SEARCH_TASK_PATTERN.fullmatch(child.name)
        ]

        def task_sequence(row: Path) -> int:
            match = SEARCH_TASK_PATTERN.fullmatch(row.name)
            if match is None:
                raise LiteratureSearchError("literature_search_workspace_invalid")
            return int(match.group(1))

        return sorted(rows, key=task_sequence)

    @staticmethod
    def _delete_flag(workspace: Path) -> Path:
        return workspace / LITERATURE_SEARCH_DELETE_FLAG_FILENAME

    def _flagged(self, workspace: Path) -> bool:
        flag = self._delete_flag(workspace)
        # Accept only regular files: directories or symlinks/junctions are not valid delete markers.
        return flag.is_file() and not flag.is_symlink()

    def _mark_deleted(self, workspace: Path) -> None:
        """把删除意图写进目录本身。

        标记必须能在"部分删除"之后重新落下: ``rmtree`` 自底向上删, 失败时可能已经吃掉了
        上一轮写的 deleted.flag, 所以每次失败都无条件重写, 而不是只在首次删除时写一次。
        """
        flag = self._delete_flag(workspace)
        try:
            # The job directory is the skill's writable cwd, so a same-named entry may be a symlink/junction pointing elsewhere.
            # Remove the link itself first, then create a plain empty file with O_EXCL: a link slipped in during the window fails outright,
            # never writing outside the workspace through it. O_NOFOLLOW is POSIX-only and cannot implement Windows.
            flag.unlink(missing_ok=True)
            os.close(os.open(flag, os.O_CREAT | os.O_EXCL | os.O_WRONLY, SEARCH_DELETE_FLAG_MODE))
        except FileNotFoundError:
            # The directory vanished concurrently: equivalent to a successful delete.
            return
        except OSError as error:
            logger.error(
                "literature_search_delete_flag_failed task=%s failure_type=%s errno=%s winerror=%s",
                workspace.name,
                type(error).__name__,
                getattr(error, "errno", None),
                getattr(error, "winerror", None),
            )

    def _remove(self, workspace: Path) -> bool:
        """删除任务目录; 删不掉就留下 deleted.flag, 由下次启动清扫重试。

        macOS/Linux 即使有进程把该目录当 cwd 也删得掉; Windows 会以共享冲突拒绝(子进程还在
        退出, 或实时扫描仍持有句柄)。这类失败不该冒泡成用户可见错误: 任务立刻从列表消失,
        磁盘回收延后到下次启动。
        """
        try:
            shutil.rmtree(workspace)
            return True
        except FileNotFoundError:
            return True
        except OSError as error:
            logger.warning(
                "literature_search_delete_deferred task=%s failure_type=%s errno=%s winerror=%s",
                workspace.name,
                type(error).__name__,
                getattr(error, "errno", None),
                getattr(error, "winerror", None),
            )
            self._mark_deleted(workspace)
            return False

    def _sweep_deleted(self) -> None:
        """启动清扫: 重试上次没删掉的任务目录, 再失败就把标记补回去。"""
        try:
            pending = [row for row in self._workspaces() if self._flagged(row)]
        except OSError as error:
            logger.error(
                "literature_search_sweep_failed failure_type=%s errno=%s winerror=%s",
                type(error).__name__,
                getattr(error, "errno", None),
                getattr(error, "winerror", None),
            )
            return
        for workspace in pending:
            self._remove(workspace)

    def _owned(self, task_id: str, owner_id: str) -> tuple[Path, dict[str, Any]]:
        if SEARCH_TASK_PATTERN.fullmatch(task_id) is None:
            raise LiteratureSearchError("literature_search_not_found")
        workspace = (self._root / task_id).resolve()
        if workspace.parent != self._root or workspace.is_symlink():
            raise LiteratureSearchError("literature_search_not_found")
        if self._flagged(workspace):
            # A deleted-marked job is uniformly "nonexistent" externally and can no longer be read, subscribed to or deleted again.
            raise LiteratureSearchError("literature_search_not_found")
        state = self._read_state(workspace)
        if state is None or state.get("task_id") != task_id or state.get("owner_id") != owner_id:
            raise LiteratureSearchError("literature_search_not_found")
        return workspace, state

    @staticmethod
    def _initial_state(task_id: str, query: str, owner_id: str) -> dict[str, Any]:
        match = SEARCH_TASK_PATTERN.fullmatch(task_id)
        created_at = int(match.group(1)) if match else 0
        return {
            "schema_version": SEARCH_SCHEMA_VERSION,
            "task_id": task_id,
            "query": query,
            "owner_id": owner_id,
            "created_at": created_at,
            "completed_at": None,
            "invocation_id": "",
            "status": SEARCH_STATUS_RUNNING,
            "last_seq": 0,
            "output": "",
            "error": "",
            "result_status": "pending",
            "result": None,
        }

    @staticmethod
    def _public(state: dict[str, Any]) -> dict[str, Any]:
        """Do not present fast-search heuristics as final ranked relevance scores."""
        public = {key: value for key, value in state.items() if key not in {"owner_id", "task_id"}}
        result = public.get("result")
        if isinstance(result, dict) and isinstance(result.get("papers"), list):
            public["result"] = {
                **result,
                "papers": [
                    (
                        {
                            key: value
                            for key, value in paper.items()
                            if key != FAST_SEARCH_HEURISTIC_SCORE
                        }
                        if isinstance(paper, dict)
                        else paper
                    )
                    for paper in result["papers"]
                ],
            }
        public["id"] = state["task_id"]
        return public

    @staticmethod
    def _restored(state: dict[str, Any]) -> dict[str, Any]:
        """Project a persisted task this process no longer owns in memory.

        只有成功终态会被写盘, 所以磁盘上任何非 completed 的记录都意味着这场检索没能跑完
        (进程被杀、崩溃、或创建后从未写成功)。保留 query / created_at 等已确定的信息,
        状态统一投影为 search_interrupted, 内部错误码不外泄。
        """
        if str(state.get("status", "")) == SEARCH_STATUS_COMPLETED:
            # Older snapshots recorded absent/invalid artifacts as completed.
            if state.get("result") is None and state.get("result_status") in {
                "empty",
                *SEARCH_RESULT_FAILURE_STATUSES,
            }:
                return {
                    **state,
                    "status": SEARCH_STATUS_FAILED,
                    "error": state.get("error") or "literature_search_result_missing",
                }
            return state
        if (
            state.get("status") == SEARCH_STATUS_FAILED
            and state.get("result_status") in SEARCH_RESULT_FAILURE_STATUSES
        ):
            return state
        restored = dict(state)
        restored["status"] = SEARCH_STATUS_UNRECOVERED
        restored["error"] = ""
        restored["output"] = ""
        restored["result"] = None
        return restored

    def _read_state(self, workspace: Path) -> dict[str, Any] | None:
        try:
            payload = json.loads((workspace / LITERATURE_SEARCH_STATE_FILENAME).read_text("utf-8"))
            return (
                payload
                if isinstance(payload, dict) and payload.get("schema_version") == 1
                else None
            )
        except (OSError, ValueError, TypeError):
            return None

    def _write_state(self, workspace: Path, state: dict[str, Any]) -> None:
        self._atomic_text(
            workspace / LITERATURE_SEARCH_STATE_FILENAME,
            json.dumps(state, ensure_ascii=False, sort_keys=True, indent=2) + "\n",
        )

    async def _publish_state(self, workspace: Path, state: dict[str, Any]) -> None:
        """Write the snapshot, retrying transient sharing errors instead of losing the search.

        Windows 上 ``os.replace`` 需要目标的 DELETE 访问权, 实时扫描 / 索引器 / 同步客户端
        短暂持有句柄就会让单次写入失败。这类错误可重试, 不该升级成终态。
        """
        for attempt in range(1, SEARCH_STATE_WRITE_ATTEMPTS + 1):
            try:
                self._write_state(workspace, state)
                return
            except OSError as error:
                if attempt >= SEARCH_STATE_WRITE_ATTEMPTS:
                    logger.error(
                        "literature_search_state_write_failed task=%s attempt=%s "
                        "failure_type=%s errno=%s winerror=%s",
                        workspace.name,
                        attempt,
                        type(error).__name__,
                        getattr(error, "errno", None),
                        getattr(error, "winerror", None),
                    )
                    raise
                await asyncio.sleep(SEARCH_STATE_WRITE_BACKOFF_SECONDS * attempt)

    @staticmethod
    def _atomic_text(target: Path, text: str) -> None:
        temporary = ""
        try:
            with tempfile.NamedTemporaryFile(
                mode="w", encoding="utf-8", dir=target.parent, delete=False
            ) as handle:
                handle.write(text)
                handle.flush()
                os.fsync(handle.fileno())
                temporary = handle.name
            os.replace(temporary, target)
        finally:
            if temporary:
                Path(temporary).unlink(missing_ok=True)


__all__ = ["LiteratureSearchError", "LiteratureSearchService"]
