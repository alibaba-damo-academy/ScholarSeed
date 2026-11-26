"""Record named native delegations and recover their confirmed attempt state."""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from hashlib import sha256
from typing import Any

from scholarseed_runtime.contract.session import ActorActivityState, RuntimeActorObservation
from scholarseed_runtime.gateway.driver import RuntimeDriverError
from service.chat.constants import (
    PRODUCT_EVENT_NATIVE_ACTIVITY_COMPLETED,
    PRODUCT_EVENT_SUBAGENT_COMPLETED,
    PRODUCT_EVENT_SUBAGENT_FAILED,
    PRODUCT_EVENT_SUBAGENT_INTERRUPTED,
    PRODUCT_EVENT_TURN_INTERRUPTED,
)
from service.chat.persistence.events import MAXIMUM_REPLAY_LIMIT, ProductEventStore
from service.platform.bridge import TASK_EXECUTION_REF_PATTERN, TaskObserve

SUBTASK_FIELD = "subtask"
SUBTASK_PREFIX = "ScholarSeed subtask: "
SUBTASK_KEY = re.compile(r"[a-z][a-z0-9_.-]{0,79}")
SUBTASK_TITLE_LIMIT = 80
SUBTASK_HEADER_LIMIT = 512
SUBTASK_EXECUTION_REF = re.compile(TASK_EXECUTION_REF_PATTERN + r"\Z")
RECOVERY_TASK_LIMIT = 20
SPAWN_ACTIVITY = "agent_collaboration"
SPAWN_OPERATION = "spawnAgent"
ATTEMPT_UNCONFIRMED = "unconfirmed"
ATTEMPT_TERMINALS = {
    PRODUCT_EVENT_SUBAGENT_COMPLETED: "completed",
    PRODUCT_EVENT_SUBAGENT_FAILED: "failed",
    PRODUCT_EVENT_SUBAGENT_INTERRUPTED: "interrupted",
}
EXECUTION_TREE_IDLE_FIELD = "execution_tree_idle"
OBSERVATION_CONTEXT_STALE = "task_observation_context_stale"
OBSERVATION_UNAVAILABLE = "task_observation_unavailable"
OBSERVATION_EXECUTION_NOT_FOUND = "task_observation_execution_not_found"
RECOVERY_EVENT_KINDS = (
    PRODUCT_EVENT_NATIVE_ACTIVITY_COMPLETED,
    PRODUCT_EVENT_TURN_INTERRUPTED,
    *ATTEMPT_TERMINALS,
)


def task_scope(session_id: str, skill: str, workspace: str, run_id: str) -> str:
    identity = "\0".join((session_id, skill, workspace, run_id))
    return sha256(identity.encode()).hexdigest() if run_id else ""


def record_subtask_spawn(payload: dict[str, Any], scope: str) -> None:
    """Link validated display metadata to the receiver of a successful native spawn."""
    if payload["activity_type"] != SPAWN_ACTIVITY or payload.get("success") is not True:
        return
    details = payload["details"]
    if details.get("operation") != SPAWN_OPERATION:
        return
    attempt = details.get("agent_thread_id")
    prompt = details.get("prompt")
    if not isinstance(attempt, str) or not attempt or not isinstance(prompt, str):
        return
    header, separator, assignment = prompt.partition("\n")
    if not separator or len(header) > SUBTASK_HEADER_LIMIT or not header.startswith(SUBTASK_PREFIX):
        return
    try:
        metadata = json.loads(header.removeprefix(SUBTASK_PREFIX))
    except (json.JSONDecodeError, RecursionError):
        return
    if (
        not isinstance(metadata, dict)
        or not {"key", "title"} <= metadata.keys()
        or metadata.keys() - {"key", "title", "execution_ref"}
    ):
        return
    execution_ref = metadata.get("execution_ref")
    if "execution_ref" in metadata and (
        not isinstance(execution_ref, str) or SUBTASK_EXECUTION_REF.fullmatch(execution_ref) is None
    ):
        return
    key = metadata["key"]
    title = metadata["title"]
    if not isinstance(key, str) or SUBTASK_KEY.fullmatch(key) is None:
        return
    if (
        not isinstance(title, str)
        or not title.strip()
        or len(title) > SUBTASK_TITLE_LIMIT
        or not title.isprintable()
    ):
        return
    payload[SUBTASK_FIELD] = {
        "id": f"{scope}:{key}" if scope else key,
        "key": key,
        "title": title.strip(),
        "attempt_id": attempt,
        "scope": scope,
    }
    if execution_ref is not None:
        payload[SUBTASK_FIELD]["execution_ref"] = execution_ref
    details["prompt"] = assignment


def recover_subtasks(
    events: ProductEventStore, session_id: str, scope: str
) -> list[dict[str, str | bool]]:
    """Fold durable spawn and terminal facts using the original native turn and receiver."""
    latest: dict[str, tuple[str, str]] = {}
    terminal: dict[tuple[str, str], str] = {}
    idle_turns: set[str] = set()
    sequence = 0
    while True:
        page = events.replay(session_id, after_seq=sequence, kinds=RECOVERY_EVENT_KINDS)
        for event in page:
            turn = event.vendor_turn_id
            if not turn:
                continue
            if event.kind == PRODUCT_EVENT_NATIVE_ACTIVITY_COMPLETED:
                task = event.payload.get(SUBTASK_FIELD)
                if isinstance(task, dict) and task.get("scope") == scope:
                    key = str(task["key"])
                    latest.pop(key, None)
                    latest[key] = (turn, str(task["attempt_id"]))
            elif event.kind == PRODUCT_EVENT_TURN_INTERRUPTED:
                if event.payload.get(EXECUTION_TREE_IDLE_FIELD) is True:
                    idle_turns.add(turn)
            else:
                attempt = str(event.payload.get("subagent_id") or "")
                if attempt:
                    terminal.setdefault((turn, attempt), ATTEMPT_TERMINALS[event.kind])
        if len(page) < MAXIMUM_REPLAY_LIMIT:
            break
        sequence = page[-1].product_seq
    result = []
    for key, (turn, attempt) in list(latest.items())[-RECOVERY_TASK_LIMIT:]:
        status = terminal.get((turn, attempt), ATTEMPT_UNCONFIRMED)
        row: dict[str, str | bool] = {
            "key": key,
            "attempt_id": attempt,
            "status": status,
        }
        if status == ATTEMPT_UNCONFIRMED and turn in idle_turns:
            row["retry_safe"] = True
        result.append(row)
    return result


def observation_context(live: Any) -> dict[str, str | int]:
    """Expose a non-authorizing identity pinned to this activation revision."""
    lease = live.active_task_lease
    if lease is None:
        raise ValueError(OBSERVATION_CONTEXT_STALE)
    return {
        "turn_id": lease.turn_id,
        "generation": lease.generation,
        "lease_revision": live.task_lease_revision,
        "scope": task_scope(live.id, lease.skill_name, lease.workspace, lease.run_id),
    }


def _recorded_execution(
    events: ProductEventStore, session_id: str, scope: str, key: str, execution_ref: str
) -> tuple[str, str, str, str]:
    """Resolve an immutable native spawn occurrence; never follow a newer attempt."""
    sequence = 0
    matches = []
    latest = None
    terminals = {}
    while True:
        page = events.replay(session_id, after_seq=sequence, kinds=RECOVERY_EVENT_KINDS)
        for event in page:
            if event.kind == PRODUCT_EVENT_NATIVE_ACTIVITY_COMPLETED:
                task = event.payload.get(SUBTASK_FIELD)
                if not isinstance(task, dict) or task.get("scope") != scope:
                    continue
                identity = (event.vendor_thread_id, event.vendor_turn_id, task.get("attempt_id"))
                if task.get("key") == key:
                    latest = identity
                if task.get("execution_ref") == execution_ref:
                    matches.append((task.get("key"), identity))
            elif event.kind in ATTEMPT_TERMINALS:
                identity = (
                    event.vendor_thread_id,
                    event.vendor_turn_id,
                    event.payload.get("subagent_id"),
                )
                terminals.setdefault(identity, ATTEMPT_TERMINALS[event.kind])
        if len(page) < MAXIMUM_REPLAY_LIMIT:
            break
        sequence = page[-1].product_seq
    if not matches:
        raise ValueError(OBSERVATION_EXECUTION_NOT_FOUND)
    if len(matches) != 1:
        raise ValueError("task_observation_execution_ambiguous")
    recorded_key, identity = matches[0]
    if recorded_key != key or latest != identity:
        raise ValueError("task_observation_execution_superseded")
    if any(not isinstance(value, str) or not value for value in identity):
        raise ValueError("task_observation_execution_invalid")
    return (*identity, terminals.get(identity, ATTEMPT_UNCONFIRMED))


async def observe_subtask(
    live: Any, command: TaskObserve, *, caller: Callable[[str], Any]
) -> dict[str, Any]:
    """Observe only this activation's recorded actor, fencing every await/read."""
    context = command.context.model_dump()
    task = live.current_task
    runtime = live.runtime_session
    driver = live.runtime_driver
    attachment = live.attachment_generation
    lease = live.active_task_lease
    user_id, project_id, workdir = live.user_id, live.project_id, live.runtime_workdir
    turn_activity = live.turn_activity
    native_turn = live.ledger.active_turn_id
    native_root = runtime.binding.opaque_session_ref if runtime is not None else ""

    def require_current() -> None:
        if (
            caller(live.id) is not live
            or live.user_id != user_id
            or live.project_id != project_id
            or live.runtime_workdir != workdir
            or live.turn_activity is not turn_activity
            or live.active_task_lease is not lease
            or observation_context(live) != context
            or live.active_product_turn_id != context["turn_id"]
            or live.product_turn_generation != context["generation"]
            or live.current_task is not task
            or task is None
            or task.done()
            or live.interrupting
            or live.terminating
            or live.terminated
            or live.runtime_session is not runtime
            or runtime is None
            or live.runtime_driver is not driver
            or driver is None
            or driver.session is not runtime
            or live.attachment_generation != attachment
            or runtime.binding.opaque_session_ref != native_root
            or runtime.binding.product_session_id != live.id
            or live.ledger.active_turn_id != native_turn
        ):
            raise ValueError(OBSERVATION_CONTEXT_STALE)

    require_current()
    try:
        execution = _recorded_execution(
            live._events, live.id, context["scope"], command.key, command.execution_ref
        )
    except ValueError as error:
        if str(error) != OBSERVATION_EXECUTION_NOT_FOUND:
            raise
        require_current()
        try:
            await driver.drain_observations()
        except RuntimeDriverError:
            raise ValueError(OBSERVATION_UNAVAILABLE) from None
        require_current()
        execution = _recorded_execution(
            live._events, live.id, context["scope"], command.key, command.execution_ref
        )
    require_current()
    root, turn, actor, recorded_status = execution
    if root != native_root or turn != live.ledger.active_turn_id:
        raise ValueError("task_observation_actor_owner_changed")
    if not isinstance(runtime, RuntimeActorObservation):
        raise ValueError(OBSERVATION_UNAVAILABLE)
    observed = await runtime.observe_actor(actor)
    require_current()
    try:
        await driver.wait_for_projection(observed.watermark)
    except RuntimeDriverError:
        raise ValueError(OBSERVATION_UNAVAILABLE) from None
    require_current()
    current = _recorded_execution(
        live._events, live.id, context["scope"], command.key, command.execution_ref
    )
    require_current()
    if current[:3] != execution[:3] or observed.actor_id != actor:
        raise ValueError("task_observation_actor_owner_changed")
    recorded_status = current[3]
    terminal = recorded_status != ATTEMPT_UNCONFIRMED
    active = not terminal and observed.state == ActorActivityState.ACTIVE
    return {
        "ok": True,
        "context": context,
        "subtask": {
            "key": command.key,
            "execution_ref": command.execution_ref,
            "attempt_id": actor,
            "recorded_status": recorded_status,
        },
        "observation": {
            "confirmed": terminal or active,
            "active": active,
            "terminal": terminal,
            "generation": observed.generation,
            "revision": observed.revision,
            "watermark": observed.watermark,
            "safe_reason": observed.safe_error,
        },
    }
