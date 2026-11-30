import asyncio
import json
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager
from hashlib import sha256
from typing import cast
from uuid import NAMESPACE_URL, uuid5

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from scholarseed_runtime.contract import RuntimePermissionMode
from service.chat.api.bridge import bridge_caller, invalid_bridge_request, session_bridge_admission
from service.chat.api.commands import SessionCommand, register_session_commands
from service.chat.constants import PRODUCT_INTERACTION_MANUAL
from service.chat.persistence.catalog import SessionPrincipal
from service.chat.runtime.live import LiveSession
from service.chat.service.scheduling import ScheduledCreation
from service.chat.service.sessions import SessionService
from service.content.domain.model import ContentError
from service.identity.utils import (
    OWNERSHIP_AXIS_DEFAULT,
    OWNERSHIP_AXIS_STATE,
    owner_id_for,
    request_owner_id,
    request_user_id,
    require_host_process,
)
from service.platform.activity import Activities
from service.platform.bridge import BRIDGE_REQUESTS, SCHEDULE_MANAGEMENT
from service.platform.queries import READ_EFFECT
from service.scheduling.model import (
    TASK_ID_LIMIT,
    CreateSchedule,
    RunSchedule,
    RunState,
    Schedule,
    ScheduleCard,
    ScheduleRevision,
    UpdateSchedule,
)
from service.scheduling.service import Scheduler
from service.scheduling.store import ScheduleConflict, ScheduleStore

API_ROOT = "/api/serve/projects/{project_id}/schedules"
SCHEDULE_CONFIRM_SECONDS = 120
SCHEDULE_CONFIRM_ACTIONS = {
    "delete": (
        "Delete",
        'Delete the scheduled task "{name}"?',
        "Remove the schedule and keep its run history.",
    ),
    "run": (
        "Run now",
        'Run the scheduled task "{name}" now?',
        "Start a new execution using the saved prompt and model.",
    ),
}
SCHEDULE_DENIED = "schedule_user_denied"


class SaveSchedule(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schedule: Schedule
    enabled: bool = True
    revision: int | None = Field(default=None, ge=1)


def _check_project(store: ScheduleStore, project_id: str) -> None:
    try:
        project = store.content.project(project_id)
    except ContentError as error:
        if error.code != "unknown_project":
            raise
        raise HTTPException(404, "schedule_project_unavailable") from error
    if project.id != project_id:
        raise HTTPException(404, "schedule_project_unavailable")
    if not project.available or project.archived_at is not None:
        raise HTTPException(409, "schedule_project_unavailable")


def mount_schedules(
    app: FastAPI,
    store: ScheduleStore,
    scheduler: Scheduler,
    open_conversation: Callable[[str, str, str, str], Awaitable[str | None]],
    completed_turn_summaries: Callable[[SessionPrincipal, dict[str, str]], dict[str, str]],
) -> None:
    previous = app.router.lifespan_context
    app.state.schedule_credentials_ready = scheduler.credentials_ready

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        async with previous(application):
            await scheduler.start()
            try:
                yield
            finally:
                await scheduler.close()

    app.router.lifespan_context = lifespan

    @app.post("/api/serve/schedules/start", dependencies=[Depends(require_host_process)])
    async def start_desktop_schedules() -> dict[str, bool]:
        # The identity middleware has already checked the desktop session cookie, if present.
        scheduler.credentials_ready.set()
        return {"ok": True}

    @app.get(API_ROOT)
    def list_schedules(project_id: str, request: Request):
        _check_project(store, project_id)
        return store.list(project_id, request_owner_id(request))

    @app.get(API_ROOT + "/history")
    def run_history(
        project_id: str,
        request: Request,
        task_id: str | None = None,
        status: RunState | None = None,
        before: str | None = None,
        before_time: float | None = None,
        limit: int = Query(50, ge=1, le=200),
        include_tasks: bool = False,
    ):
        _check_project(store, project_id)
        owner = request_owner_id(request)
        if (before is None) != (before_time is None):
            raise HTTPException(422, "schedule_history_cursor_invalid")
        cursor = (before_time, before) if before_time is not None and before is not None else None
        return {
            "runs": store.history(project_id, owner, task_id, status, cursor, limit),
            "tasks": store.history_tasks(project_id, owner) if include_tasks else [],
        }

    @app.put(API_ROOT + "/{identity}")
    def save_schedule(project_id: str, identity: str, body: SaveSchedule, request: Request):
        _check_project(store, project_id)
        if not identity or len(identity) > TASK_ID_LIMIT:
            raise HTTPException(422, "schedule_identity_invalid")
        try:
            return store.save(
                project_id,
                identity,
                request_owner_id(request),
                request_user_id(request),
                body.schedule,
                body.revision,
                body.enabled,
            )
        except ScheduleConflict as error:
            raise HTTPException(409, str(error)) from error
        except ValueError as error:
            raise HTTPException(422, str(error)) from error

    @app.get(API_ROOT + "/groups")
    def conversation_groups(project_id: str, request: Request):
        _check_project(store, project_id)
        return store.groups(project_id, request_owner_id(request))

    @app.get(API_ROOT + "/{identity}/conversation")
    def conversation_history(project_id: str, identity: str, request: Request):
        _check_project(store, project_id)
        owner = request_owner_id(request)
        try:
            history = store.conversation(project_id, identity, owner)
        except ScheduleConflict as error:
            raise HTTPException(404, str(error)) from error
        runs = history["runs"]
        summaries = completed_turn_summaries(
            SessionPrincipal(owner),
            {
                run["id"]: run["session_id"]
                for run in runs
                if run["session_id"] and run["status"] == RunState.COMPLETED
            },
        )
        for run in runs:
            if run["id"] in summaries:
                run["summary"] = summaries[run["id"]]
        return history

    @app.post(API_ROOT + "/{identity}/conversation")
    async def open_task_conversation(project_id: str, identity: str, request: Request):
        _check_project(store, project_id)
        try:
            session_id = await open_conversation(
                project_id, identity, request_owner_id(request), request_user_id(request)
            )
            return {"session_id": session_id}
        except ScheduleConflict as error:
            raise HTTPException(404, str(error)) from error
        except RuntimeError as error:
            raise HTTPException(503, "schedule_session_unavailable") from error

    @app.delete(API_ROOT + "/{identity}")
    def delete_schedule(project_id: str, identity: str, revision: int, request: Request):
        _check_project(store, project_id)
        try:
            store.delete(project_id, identity, request_owner_id(request), revision)
            return {"ok": True}
        except ScheduleConflict as error:
            raise HTTPException(409, str(error)) from error

    @app.post(API_ROOT + "/{identity}/run")
    async def run_schedule(project_id: str, identity: str, request: Request):
        await asyncio.to_thread(_check_project, store, project_id)
        try:
            return await scheduler.run_now(
                project_id, identity, request_owner_id(request), request_user_id(request)
            )
        except ScheduleConflict as error:
            raise HTTPException(409, str(error)) from error


async def _confirm(
    live: LiveSession, turn_id: str, operation: str, change: ScheduleRevision, name: str
) -> bool:
    action, prompt, description = SCHEDULE_CONFIRM_ACTIONS[operation]
    identity = json.dumps([live.id, turn_id, operation, change.model_dump()], sort_keys=True)
    question_id = "schedule-" + sha256(identity.encode()).hexdigest()
    question = {
        "id": question_id,
        "header": "Schedule",
        "question": prompt.format(name=name),
        "options": [
            {
                "label": action,
                "description": description,
            },
            {"label": "Cancel", "description": "Keep the current task and run state."},
        ],
        PRODUCT_INTERACTION_MANUAL: True,
    }
    decision = await live.interactions.request_product_input(
        question, turn_id=turn_id, timeout_seconds=SCHEDULE_CONFIRM_SECONDS
    )
    return not (decision.get("cancelled") or decision.get("timed_out")) and decision.get(
        "answers"
    ) == {question_id: action}


def mount_schedule_bridge(
    app: FastAPI,
    store: ScheduleStore,
    scheduler: Scheduler,
    sessions: SessionService,
    activities: Activities,
) -> APIRouter:
    axis = getattr(app.state, OWNERSHIP_AXIS_STATE, OWNERSHIP_AXIS_DEFAULT)
    creation = ScheduledCreation(store, sessions, axis)
    create_router = register_session_commands(
        app,
        sessions,
        {
            ("schedule", "create"): SessionCommand(
                lambda context, query: creation.create(
                    context.session_id, context.project_id, cast(CreateSchedule, query)
                ),
                (ValueError,),
            )
        },
        activities=activities,
    )
    router = APIRouter(dependencies=[Depends(session_bridge_admission(sessions, activities))])

    def endpoint(operation: str):
        contract = BRIDGE_REQUESTS[("schedule", operation)]

        async def invoke(request: Request) -> JSONResponse:
            live = bridge_caller(request, sessions)
            if live is None or not live.ledger.active_turn_id:
                return JSONResponse({"ok": False, "error": "bridge_access_denied"}, 403)
            project_id, turn_id, actor = live.project_id, live.ledger.active_turn_id, live.user_id
            owner = owner_id_for(actor, axis)

            def current() -> bool:
                return (
                    bridge_caller(request, sessions) is live
                    and live.project_id == project_id
                    and live.ledger.active_turn_id == turn_id
                    and live.user_id == actor
                )

            def writable() -> bool:
                return live.applied_permission_mode != RuntimePermissionMode.READ_ONLY.value

            try:
                payload = contract.request_type.model_validate_json(await request.body())
            except ValidationError as error:
                return invalid_bridge_request(request, error)
            try:
                if not current() or (contract.effect != READ_EFFECT and not writable()):
                    return JSONResponse({"ok": False, "error": "bridge_access_denied"}, 403)
                _check_project(store, project_id)
                if operation == "list":
                    return JSONResponse({"ok": True, **store.list(project_id, owner)})
                identity = cast(ScheduleCard, payload).task_id
                if operation == "history":
                    return JSONResponse(
                        {"ok": True, **store.conversation(project_id, identity, owner)}
                    )

                change = cast(ScheduleRevision, payload)
                run_id = None
                if isinstance(change, RunSchedule):
                    key = json.dumps([project_id, owner, identity, change.request_id])
                    run_id = str(uuid5(NAMESPACE_URL, "scholarseed:schedule:" + key))
                    if store.has_run(project_id, identity, owner, run_id):
                        return JSONResponse({"ok": True, "run_id": run_id, "replayed": True})
                task = store.get(project_id, identity, owner)
                if task["revision"] != change.revision:
                    raise ScheduleConflict("schedule_conflict")
                if operation in SCHEDULE_CONFIRM_ACTIONS and not await _confirm(
                    live, turn_id, operation, change, task["name"]
                ):
                    return JSONResponse({"ok": False, "error": SCHEDULE_DENIED}, 403)
                async with live.activation_lock:
                    if not current() or not writable():
                        return JSONResponse({"ok": False, "error": "bridge_access_denied"}, 403)
                    _check_project(store, project_id)
                    if operation == "delete":
                        store.delete(project_id, identity, owner, change.revision)
                        return JSONResponse({"ok": True, "task_id": identity})
                    if operation == "run":
                        return JSONResponse(
                            await scheduler.run_now(
                                project_id,
                                identity,
                                owner,
                                actor,
                                revision=change.revision,
                                run_id=run_id,
                            )
                        )
                    saved = Schedule.model_validate(
                        {key: value for key, value in task.items() if key in Schedule.model_fields}
                    )
                    if isinstance(change, UpdateSchedule):
                        schedule = change.schedule.model_copy(update={"execution": saved.execution})
                        enabled = task["enabled"] if change.enabled is None else change.enabled
                    else:
                        schedule = saved
                        enabled = operation == "enable"
                    task = store.save(
                        project_id, identity, owner, actor, schedule, change.revision, enabled
                    )
                    return JSONResponse({"ok": True, "task": task})
            except HTTPException as error:
                return JSONResponse({"ok": False, "error": error.detail}, error.status_code)
            except ScheduleConflict as error:
                return JSONResponse({"ok": False, "error": str(error)}, 409)
            except ValueError as error:
                return JSONResponse({"ok": False, "error": str(error)}, 400)

        return invoke

    for operation in SCHEDULE_MANAGEMENT:
        router.add_api_route(
            BRIDGE_REQUESTS[("schedule", operation)].route, endpoint(operation), methods=["POST"]
        )
    app.include_router(router)
    combined = APIRouter()
    combined.include_router(create_router)
    combined.include_router(router)
    return combined
