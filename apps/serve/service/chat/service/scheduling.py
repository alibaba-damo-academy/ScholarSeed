import asyncio
from pathlib import Path
from typing import TYPE_CHECKING
from uuid import uuid4

from service.chat.constants import PRODUCT_TURN_OUTCOME_COMPLETED, PRODUCT_TURN_OUTCOME_INTERRUPTED
from service.chat.persistence.catalog import SessionPrincipal
from service.chat.service.sessions import SessionService
from service.chat.service.turns import HTTP_ACCEPTED, HTTP_OK, TurnService
from service.platform.context import ContextRef
from service.scheduling.model import (
    ExecutionContext,
    RunFailure,
    RunState,
    Schedule,
    ScheduleExecution,
    ScheduleExecutionError,
)
from service.scheduling.store import ScheduleConflict, ScheduleStore

if TYPE_CHECKING:
    from service.assistant.service.context import AssistantService


class ScheduledConversations:
    def __init__(self, store: ScheduleStore, sessions: SessionService) -> None:
        self.store = store
        self.sessions = sessions
        self.lock = asyncio.Lock()

    async def open(self, project_id: str, identity: str, owner: str, actor: str) -> str | None:
        async with self.lock:
            conversation = self.store.conversation(project_id, identity, owner)
            principal = SessionPrincipal(owner)
            candidates = [run["session_id"] for run in conversation["runs"] if run["session_id"]]
            rows = self.sessions.status(candidates, principal, {})["sessions"]
            available = {row["session_id"] for row in rows if not row.get("archived")}
            for session_id in candidates:
                if session_id in available:
                    return session_id
            if conversation["task"] is None:
                raise ScheduleConflict("schedule_not_found")
            return None


class ScheduledExecution:
    def __init__(
        self,
        store: ScheduleStore,
        sessions: SessionService,
        turns: TurnService,
        assistant: "AssistantService",
    ) -> None:
        self.store = store
        self.sessions = sessions
        self.turns = turns
        self.assistant = assistant

    async def __call__(self, run: dict) -> None:
        project = self.store.content.project(run["project_id"])
        principal = SessionPrincipal(run["owner"])
        schedule = run["schedule"]
        execution = schedule.execution
        open_body: dict = {"project_path": project.root}
        if execution is not None:
            open_body["model_id"] = execution.model_key
            if execution.reasoning_effort:
                open_body["reasoning_effort"] = execution.reasoning_effort
        opened, status = await self.sessions.open(open_body, principal, actor_id=run["actor"])
        if status != HTTP_OK:
            raise ScheduleExecutionError(RunFailure.SESSION)
        session_id = opened["session_id"]
        self.store.attach(project.id, run["run_id"], session_id)
        await self.sessions.rename(session_id, schedule.name, principal)
        model_id = self.sessions.model(session_id)["model_id"]
        if execution is not None and model_id != execution.model_key:
            raise ScheduleExecutionError(RunFailure.MODEL)
        async with self.sessions.turn_admission(
            session_id,
            principal,
            actor_id=run["actor"],
            model_id=model_id,
            service_instance_id=None,
        ):
            body: dict = {
                "input": self._input(session_id, schedule),
                "client_user_message_id": run["run_id"],
                "wait": True,
            }
            context_revision = self._apply_context(session_id, execution)
            if context_revision is not None:
                body["assistant_context_revision"] = context_revision
            result, status = await self.turns.post(
                session_id,
                body,
                side=False,
                expected_model_id=model_id,
                prepared_activity=True,
            )
        if status not in {HTTP_OK, HTTP_ACCEPTED}:
            raise ScheduleExecutionError(RunFailure.TURN)
        outcome = result.get("status")
        state = (
            RunState.COMPLETED
            if outcome == PRODUCT_TURN_OUTCOME_COMPLETED
            else (
                RunState.INTERRUPTED
                if outcome == PRODUCT_TURN_OUTCOME_INTERRUPTED
                else RunState.FAILED
            )
        )
        self.store.finish(
            project.id,
            run["run_id"],
            state,
            (
                None
                if state == RunState.COMPLETED
                else (
                    result.get("error")
                    or (
                        RunFailure.INTERRUPTED
                        if state == RunState.INTERRUPTED
                        else RunFailure.EXECUTION
                    )
                )
            ),
        )

    def _input(self, session_id: str, schedule: Schedule) -> list[dict]:
        items: list[dict] = [{"type": "text", "text": schedule.prompt}]
        execution = schedule.execution
        if execution is None:
            return items
        files = [ref for ref in execution.references if ref.type != "skill"]
        registered: dict[str, dict] = {}
        if files:
            registered = {
                entry["path"]: entry
                for entry in self.sessions.register_local_paths(
                    session_id, tuple(ref.path for ref in files)
                )
            }
        for ref in execution.references:
            if ref.type == "skill":
                # 版本以执行时的 Codex inventory 为准，避免保存版本漂移导致永久失败。
                items.append({"type": "skill", "name": ref.id, "path": ref.path})
                continue
            entry = registered.get(str(Path(ref.path).expanduser().resolve()))
            if entry is None:
                raise ScheduleExecutionError(RunFailure.REFERENCE)
            if ref.type == "directory":
                items.append(
                    {"type": "directory", "reference_id": entry["reference_id"], "name": ref.title}
                )
            else:
                media_type = entry.get("media_type") or ""
                items.append(
                    {
                        "type": "local_image" if media_type.startswith("image/") else "file",
                        "reference_id": entry["reference_id"],
                        "name": ref.title,
                        "media_type": media_type,
                    }
                )
        return items

    def _apply_context(self, session_id: str, execution: ScheduleExecution | None) -> int | None:
        if execution is None or not execution.contexts:
            return None
        current = self.assistant.selection(session_id)
        selection = self.assistant.replace_selection(
            session_id=session_id,
            expected_revision=current.revision,
            project_policy=current.project_policy,
            search_scope=current.search_scope,
            refs=tuple(self._context_ref(candidate) for candidate in execution.contexts),
        )
        return selection.revision

    @staticmethod
    def _context_ref(candidate: ExecutionContext) -> ContextRef:
        return ContextRef(
            ref_id=uuid4().hex,
            kind=candidate.kind,
            source_id=candidate.source_id,
            label=candidate.label,
            source_revision=candidate.source_revision,
            anchor=candidate.anchor,
            retention=candidate.retention,
            origin=candidate.origin,
            label_fallback=candidate.label_fallback,
            selection_source_label=candidate.selection_source_label,
            project_id=candidate.project_id,
        )
