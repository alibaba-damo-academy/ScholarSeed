"""Generate memory from owned chat history and control use in an individual session."""

from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager, nullcontext
from dataclasses import dataclass
from typing import Any, Callable

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from service.chat.persistence.catalog import SessionPrincipal
from service.identity.utils import request_owner_id
from service.memory.api.bridge import register_memory_management_bridge
from service.memory.domain.model import fingerprint
from service.memory.domain.utils import OVERVIEW_FILENAME, OVERVIEW_FORMAT, overview_groups
from service.memory.persistence.bindings import MemoryBindings
from service.memory.persistence.library import LibraryAdministration
from service.memory.persistence.store import GENERATION_USAGE_TRACKING
from service.memory.service.binding import SessionMemory
from service.memory.service.presentation import library_group, session_group
from service.memory.service.reflection import MemoryReflection
from service.memory.service.synchronization import MemorySynchronization
from service.platform.activity import Activities, ActivityDomain
from service.platform.http_activity import execution_admission
from service.platform.memory import (
    MEMORY_API_PREFIX,
    MEMORY_GLOBAL_NAMESPACE,
    MEMORY_INPUT_BYTES,
    MemoryBindingRequest,
    project_memory_namespace,
)


@dataclass
class _SessionJob:
    job_id: str
    scopes: tuple[str, ...]
    started: bool = False
    for_update: bool = False


class SessionMemoryJobs:
    def __init__(
        self, service, bindings: MemoryBindings, activities: Activities, model_scope=None
    ) -> None:
        self.service, self.bindings, self.activities = service, bindings, activities
        self.tasks: dict[asyncio.Task, _SessionJob] = {}
        self.locks: dict[tuple[str, str], asyncio.Lock] = {}
        self.closed = False
        self.model_scope = model_scope or (lambda _session, _owner: nullcontext())

    def submit(
        self,
        owner: str,
        namespace: str,
        session_id: str,
        snapshot: dict,
        scopes: tuple[str, ...],
        *,
        reflection_day: str | None = None,
    ) -> dict:
        if self.closed:
            raise ValueError("memory_jobs_closed")
        if self.service.model is None:
            raise ValueError("memory_model_unconfigured")
        if len(json.dumps(snapshot, ensure_ascii=False).encode()) > MEMORY_INPUT_BYTES:
            raise ValueError("memory_input_too_large")
        model_scope = self.model_scope(session_id, owner)
        key = fingerprint(
            [
                session_id,
                snapshot,
                self.service.prompt_hash,
                scopes,
                *([self.service.store.generation(owner, "global")] if "global" in scopes else []),
                self.service.store.generation(owner, namespace),
            ]
        )
        payload = {
            "session_id": session_id,
            "snapshot": snapshot,
            "reflection_day": reflection_day,
            "maintenance_scopes": scopes,
            "idempotency_key": key,
            "logical_key": key,
            "overview_policy_hash": self.service.overview_policy_hash,
            "usage_tracking": GENERATION_USAGE_TRACKING,
            "usage_call_ids": [],
        }
        job_id, fresh = self.bindings.claim_session_job(owner, namespace, payload)
        if not fresh:
            job = self.bindings.job(owner, namespace, job_id)
            return {"ok": True, "job_id": job_id, "state": job["state"], "replayed": True}

        submitted = _SessionJob(job_id, scopes)

        async def run() -> None:
            submitted.started = True
            try:
                with self.service.tracking_generation(job_id), model_scope:
                    await execute()
            except asyncio.CancelledError:
                self._interrupted(submitted)
                raise
            except Exception as error:
                self.bindings.update_job(job_id, "failed", error=type(error).__name__)

        async def execute() -> None:
            async with self.locks.setdefault((owner, namespace), asyncio.Lock()):
                self.bindings.update_job(job_id, "running", result={"stage": "extraction"})
                if reflection_day:
                    results = []
                    for label in scopes:
                        target = MEMORY_GLOBAL_NAMESPACE if label == "global" else namespace
                        results.append(await self.service.reflect(owner, target, reflection_day))
                    result = {
                        "status": (
                            "committed"
                            if all(row.get("status") == "committed" for row in results)
                            else "partial"
                        ),
                        "overview_error": next(
                            (
                                row.get("overview_error")
                                for row in results
                                if row.get("overview_error")
                            ),
                            "",
                        ),
                    }
                else:
                    result = await self.service.ingest(
                        owner, namespace, snapshot, maintenance_scopes=scopes
                    )
                for label in scopes:
                    target = MEMORY_GLOBAL_NAMESPACE if label == "global" else namespace
                    self.service.documents.synchronize(owner, target)
                complete = result.get("status") == "committed" and not result.get("overview_error")
                self.bindings.update_job(
                    job_id,
                    "completed" if complete else "partial",
                    result=result,
                    error=None if complete else "memory_overview_incomplete",
                )

        try:
            task = self.activities.spawn(
                ActivityDomain.IMPORT, run, root=True, name="session-memory"
            )
        except Exception as error:
            self.bindings.update_job(job_id, "failed", error=type(error).__name__)
            raise
        self.tasks[task] = submitted
        task.add_done_callback(lambda done: self.tasks.pop(done, None))
        return {"ok": True, "job_id": job_id, "state": "queued", "replayed": False}

    def _interrupted(self, job: _SessionJob) -> None:
        if job.for_update:
            self.bindings.interrupt_for_update(job.job_id)
        else:
            self.bindings.update_job(job.job_id, "interrupted", error="operation_cancelled")

    async def cancel_jobs(
        self, scopes: set[str] | None = None, *, for_update: bool = False
    ) -> None:
        pending = {
            task: job
            for task, job in self.tasks.items()
            if scopes is None or scopes.intersection(job.scopes)
        }
        if not pending:
            return
        for task, job in pending.items():
            if task.done() or task.cancelling():
                continue
            job.for_update = for_update
            task.cancel()
            if not job.started:
                # Cancellation before the first step cannot enter run's handler.
                self._interrupted(job)
        await asyncio.wait(pending)
        for task in pending:
            if not task.cancelled():
                task.result()

    def latest(self, owner: str, namespace: str, session_id: str) -> dict | None:
        rows = self.bindings.session_jobs(owner, namespace, session_id)
        if not rows:
            return None
        row = rows[0]
        result = self.bindings.job(owner, namespace, row["job_id"])
        state = result["state"]
        stage = "completed" if state == "completed" else state
        if state == "running":
            stage = self.service.store.generation_stage(owner, namespace, row["job_id"])
        usage = self.service.store.generation_usage(owner, namespace, row["job_id"])
        # Recovery knows when an interrupted job was discovered, not when it stopped.
        finished = result.get("finished_at")
        elapsed = (
            max(0.0, finished - result["created_at"])
            if finished is not None and result.get("error") != "process_interrupted"
            else None
        )
        return {
            k: result.get(k) for k in ("job_id", "state", "error", "created_at", "finished_at")
        } | {"stage": stage, "metrics": {**usage, "elapsed_seconds": elapsed}}

    async def aclose(self) -> None:
        self.closed = True
        if self.tasks:
            await asyncio.gather(*tuple(self.tasks), return_exceptions=True)


def register_memory_routes(
    app: FastAPI,
    service,
    bindings: MemoryBindings,
    *,
    activities: Activities,
    sessions,
    events,
    memory: SessionMemory,
    authorize_project: Callable[[str, str], str] | None = None,
    model_scope=None,
    settings=None,
    projects=None,
    bind_sync=None,
    scan_access=None,
    scan_events=None,
    login_required=None,
    management_router: APIRouter | None = None,
) -> SessionMemoryJobs:
    service.store.recover_interrupted()
    bindings.recover()
    jobs = SessionMemoryJobs(service, bindings, activities, model_scope)
    synchronization = MemorySynchronization(sessions, events, memory, bindings, jobs.submit)
    if bind_sync is not None:
        bind_sync(synchronization.completed)
    libraries = LibraryAdministration(
        service.store.path, document_directory=service.store.document_directory
    )
    router = APIRouter(
        prefix=MEMORY_API_PREFIX,
        dependencies=[Depends(login_required)] if login_required else [],
    )
    admission = Depends(execution_admission(activities, ActivityDomain.IMPORT))

    def owned(session_id: str, request: Request) -> tuple[str, SessionPrincipal]:
        owner = request_owner_id(request)
        principal = SessionPrincipal(owner)
        sessions.require_access(session_id, principal)
        return owner, principal

    def session_busy(session_id: str, principal: SessionPrincipal) -> bool:
        busy = sessions.is_running(session_id, principal)
        history = sessions.history(session_id)
        busy = busy or bool(history.get("recovery_pending") or history.get("recovery_blocked"))
        queued, _ = sessions.queued(session_id)
        return busy or bool(queued.get("messages"))

    def library_state(owner: str, project_id: str | None) -> dict:
        namespace = project_memory_namespace(project_id) if project_id else MEMORY_GLOBAL_NAMESPACE
        stored = libraries.state(owner, namespace)
        busy = stored["busy"]
        for session_id in stored["session_ids"]:
            if memory.enabled(session_id) and session_busy(session_id, SessionPrincipal(owner)):
                busy = True
        revision = service.store.published_revision(owner, namespace)
        current = service.documents.synchronize(owner, namespace)
        document = current["files"].get("MEMORY.md", {"text": ""})
        items = document.get("overview", [])
        return {
            "ok": True,
            "project_id": project_id,
            "published_revision": revision,
            "overview": document["text"] if document.get("status") != "unreadable" else "",
            "file_status": document.get("status", "missing"),
            "overview_format": OVERVIEW_FORMAT,
            "overview_filename": OVERVIEW_FILENAME,
            "overview_items": [
                {"dimension": item["dimension"], "text": item["text"]} for item in items
            ],
            "overview_groups": [
                {
                    "dimension": group["dimension"],
                    "title": group["title"],
                    "texts": [item["text"] for item in group["items"]],
                }
                for group in overview_groups(items)
            ],
            "empty": not bool(current["files"]),
            "has_data": stored["has_data"],
            "busy": busy,
            "can_clear": not busy and stored["has_data"],
        }

    def state(session_id: str, owner: str) -> dict:
        busy = session_busy(session_id, SessionPrincipal(owner))
        history = sessions.history(session_id)
        try:
            project_id, namespace = memory.scope(session_id, owner)
        except ValueError as error:
            if str(error) != "memory_project_required":
                raise
            project_id, namespace = None, None
        library = library_state(owner, project_id)
        job = jobs.latest(owner, namespace, session_id) if namespace else None
        switches = memory.switches(session_id)
        return {
            "ok": True,
            "project_id": project_id,
            **switches,
            "enabled": switches["project_enabled"],
            "model_configured": service.model is not None,
            "published_revision": library.get("published_revision", 0),
            "has_data": library.get("has_data", False),
            "can_clear": library.get("can_clear", False),
            "job": job,
            "busy": busy,
            "can_generate": any(switches.values())
            and not busy
            and not sessions.is_readonly(session_id)
            and service.model is not None
            and bool(history.get("turns"))
            and (job is None or job["state"] not in ("queued", "running")),
        }

    @router.get("/sessions/{session_id}")
    async def get_state(session_id: str, request: Request) -> Any:
        owner, _ = owned(session_id, request)
        return state(session_id, owner)

    def changes(session_id: str, owner: str) -> dict:
        project_id, _ = memory.scope(session_id, owner)
        if project_id:
            project_scope(project_id, owner)
        groups = [session_group(service, owner, session_id)]
        if project_id:
            groups.append(session_group(service, owner, session_id, project_id))
        return {"ok": True, "groups": groups}

    @router.get("/sessions/{session_id}/changes")
    async def session_changes(session_id: str, request: Request) -> Any:
        try:
            owner, _ = owned(session_id, request)
            return changes(session_id, owner)
        except (ValueError, PermissionError) as error:
            return JSONResponse(
                {"ok": False, "error": str(error)},
                403 if isinstance(error, PermissionError) else 400,
            )

    @router.put("/sessions/{session_id}", dependencies=[admission])
    async def toggle(session_id: str, payload: MemoryBindingRequest, request: Request) -> Any:
        owner, _ = owned(session_id, request)
        if state(session_id, owner)["busy"] or sessions.is_readonly(session_id):
            return JSONResponse({"ok": False, "error": "memory_session_busy"}, 409)
        try:
            memory.set_switches(session_id, owner, payload)
        except ValueError as error:
            return JSONResponse({"ok": False, "error": str(error)}, 400)
        return state(session_id, owner)

    def clear_library(owner: str, project_id: str | None) -> dict:
        current = library_state(owner, project_id)
        if current["busy"]:
            raise ValueError("memory_library_busy")
        if current["has_data"]:
            libraries.clear(
                owner,
                (
                    project_memory_namespace(project_id)
                    if project_id is not None
                    else MEMORY_GLOBAL_NAMESPACE
                ),
            )
        return library_state(owner, project_id)

    def project_scope(project_id: str, owner: str) -> str:
        if authorize_project is None:
            raise ValueError("memory_project_required")
        resolved = authorize_project(project_id, owner)
        if resolved != project_id:
            raise ValueError("memory_project_required")
        return resolved

    def read_libraries(owner: str) -> dict[str, Any]:
        groups = [library_group(service, owner)]
        for project in projects() if projects else ():
            if not project.available:
                continue
            try:
                project_scope(project.id, owner)
            except (ValueError, PermissionError):
                continue
            groups.append(library_group(service, owner, project))
        return {
            "ok": True,
            "enabled": settings.memory() if settings else {"global": True, "project": True},
            "groups": groups,
        }

    @router.get("/libraries")
    async def memory_libraries(request: Request) -> Any:
        owner = request_owner_id(request)
        return await activities.finish_thread(ActivityDomain.IMPORT, read_libraries, owner)

    @router.put("/settings", dependencies=[admission])
    async def update_memory_settings(payload: MemoryBindingRequest, request: Request) -> Any:
        request_owner_id(request)
        if settings is None:
            return JSONResponse({"ok": False, "error": "memory_settings_unavailable"}, 503)
        enabled = settings.set_memory(
            {
                label: value
                for label, value in (
                    ("global", payload.global_enabled),
                    ("project", payload.project_switch),
                )
                if value is not None
            }
        )
        await jobs.cancel_jobs({scope for scope, value in enabled.items() if not value})
        return {"ok": True, "enabled": enabled}

    @router.get("/global/overview")
    async def global_overview(request: Request) -> Any:
        return library_state(request_owner_id(request), None)

    @router.delete("/global/library", dependencies=[admission])
    async def clear_global(request: Request) -> Any:
        try:
            return clear_library(request_owner_id(request), None)
        except ValueError as error:
            return JSONResponse(
                {"ok": False, "error": str(error)},
                409 if str(error) == "memory_library_busy" else 400,
            )

    @router.get("/projects/{project_id}/overview")
    async def project_overview(project_id: str, request: Request) -> Any:
        try:
            owner = request_owner_id(request)
            project_id = project_scope(project_id, owner)
        except (ValueError, PermissionError) as error:
            return JSONResponse(
                {"ok": False, "error": str(error)},
                403 if isinstance(error, PermissionError) else 400,
            )
        return library_state(owner, project_id)

    @router.delete("/projects/{project_id}/library", dependencies=[admission])
    async def clear_project(project_id: str, request: Request) -> Any:
        try:
            owner = request_owner_id(request)
            project_id = project_scope(project_id, owner)
            return clear_library(owner, project_id)
        except (ValueError, PermissionError) as error:
            code = (
                403
                if isinstance(error, PermissionError)
                else (409 if str(error) == "memory_library_busy" else 400)
            )
            return JSONResponse({"ok": False, "error": str(error)}, code)

    @router.get("/sessions/{session_id}/overview")
    async def session_overview(session_id: str, request: Request) -> Any:
        owner, _ = owned(session_id, request)
        try:
            project_id, _ = memory.scope(session_id, owner)
        except ValueError as error:
            return JSONResponse({"ok": False, "error": str(error)}, 400)
        return library_state(owner, project_id)

    @router.delete("/sessions/{session_id}/library", dependencies=[admission])
    async def clear_session(session_id: str, request: Request) -> Any:
        owner, _ = owned(session_id, request)
        try:
            project_id, _ = memory.scope(session_id, owner)
            clear_library(owner, project_id)
        except ValueError as error:
            return JSONResponse(
                {"ok": False, "error": str(error)},
                409 if str(error) == "memory_library_busy" else 400,
            )
        return state(session_id, owner)

    @router.post("/sessions/{session_id}/generate", dependencies=[admission])
    async def generate(session_id: str, request: Request) -> Any:
        owner, _ = owned(session_id, request)
        if state(session_id, owner)["busy"] or sessions.is_readonly(session_id):
            return JSONResponse({"ok": False, "error": "memory_session_busy"}, 409)
        try:
            result = synchronization.generate(session_id, owner)
            return JSONResponse(result or {"ok": True, "state": "unchanged"}, 202)
        except (ValueError, ValidationError) as error:
            return JSONResponse({"ok": False, "error": str(error)}, 400)

    if management_router is not None:
        management_router.include_router(
            register_memory_management_bridge(
                app,
                sessions,
                memory,
                {
                    "status": lambda session_id, owner, _project: state(session_id, owner),
                    "overview": lambda _session, owner, project: library_state(
                        owner, project_scope(project, owner)
                    ),
                    "changes": lambda session_id, owner, _project: changes(session_id, owner),
                },
                activities=activities,
            )
        )

    reflection = MemoryReflection(
        synchronization,
        jobs,
        memory,
        sessions,
        scan_access=scan_access,
        scan_events=scan_events,
        settings=settings.memory if settings else None,
    )
    app.state.memory_reflection = reflection
    prior_lifespan = app.router.lifespan_context

    @asynccontextmanager
    async def lifespan(application):
        async with prior_lifespan(application):
            reflection.start()
            try:
                yield
            finally:
                await reflection.stop()
                await jobs.aclose()

    app.router.lifespan_context = lifespan
    app.include_router(router)
    return jobs
