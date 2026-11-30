"""Authenticated controls and bounded reading observations for existing objects."""

from __future__ import annotations

import hashlib
import logging
import math
import time
from collections.abc import Callable
from typing import Literal

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from service.identity.utils import request_owner_id, request_user_id
from service.perception.policy import MAX_PAYLOAD_CHARS
from service.perception.service import MemoryService
from service.perception.store import encode
from service.platform.activity import Activities, ActivityDomain

ROUTE = "/api/serve/perception"
IDENTIFIER_LIMIT = 512
MAX_SEARCH_CHARS = 256
MAX_RECORD_ID = (1 << 63) - 1
MAX_READING_POSITION = 1e9
MAX_VISIT_MS = 7 * 86400 * 1000
MAX_VISIT_INTERACTIONS = 1000000
LOGGER = logging.getLogger(__name__)


class ObjectRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["literature", "artifact", "behavior"]
    project_id: str | None = Field(default=None, max_length=IDENTIFIER_LIMIT)
    object_id: str = Field(min_length=1, max_length=IDENTIFIER_LIMIT)


class SummaryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: str = Field(default="", max_length=IDENTIFIER_LIMIT)
    object: ObjectRequest | None = None
    generate: bool = Field(default=False, strict=True)
    language: Literal["zh", "en"] = "zh"


class FilesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    project_id: str = Field(default="", max_length=IDENTIFIER_LIMIT)


class ActionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    event_id: str = Field(min_length=1, max_length=IDENTIFIER_LIMIT)
    project_id: str = Field(default="", max_length=IDENTIFIER_LIMIT)
    context_project_id: str = Field(default="", max_length=IDENTIFIER_LIMIT)
    subject_type: Literal["setting", "panel", "document_view", "task"]
    subject_id: str = Field(min_length=1, max_length=IDENTIFIER_LIMIT)
    action: Literal["change", "pause", "resume", "confirm", "accept", "reject", "rewrite"]
    before: dict = Field(default_factory=dict)
    after: dict = Field(default_factory=dict)
    file: ObjectRequest | None = None
    observed_at: float | None = Field(default=None, ge=0)
    delivery_scope: str | None = Field(default=None, max_length=IDENTIFIER_LIMIT)


class ReadingRequest(ObjectRequest):
    kind: Literal["literature", "artifact"]
    event_id: str = Field(min_length=1, max_length=IDENTIFIER_LIMIT)
    action: Literal["page", "scroll", "zoom"]
    before: dict[str, float] = Field(default_factory=dict)
    after: dict[str, float] = Field(default_factory=dict)
    observed_at: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    delivery_scope: str | None = Field(default=None, max_length=IDENTIFIER_LIMIT)


class SettingsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    enabled: bool


class ModeRequest(SettingsRequest):
    scope: Literal["global", "project"]


class VisitRequest(ObjectRequest):
    kind: Literal["literature", "artifact"]
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    event_id: str = Field(min_length=1, max_length=IDENTIFIER_LIMIT)
    visit_id: str = Field(min_length=1, max_length=IDENTIFIER_LIMIT)
    action: Literal["open", "close"]
    reason: Literal["visible", "hidden", "background", "disposed", "enabled"]
    started_at: float = Field(ge=0)
    ended_at: float = Field(ge=0)
    visible_ms: float = Field(ge=0, le=MAX_VISIT_MS)
    active_ms: float = Field(ge=0, le=MAX_VISIT_MS)
    interaction_count: int = Field(ge=0, le=MAX_VISIT_INTERACTIONS)
    observed_at: float | None = Field(default=None, ge=0)
    delivery_scope: str | None = Field(default=None, max_length=IDENTIFIER_LIMIT)


def register_memory_routes(
    app: FastAPI,
    service: MemoryService,
    *,
    resolve: Callable[[str, str, str], str],
    activities: Activities,
    validate_project: Callable[[str, str], None] | None = None,
    login_required=None,
) -> None:
    router = APIRouter(dependencies=[Depends(login_required)] if login_required else [])

    def delivery_scope(owner: str) -> str:
        return hashlib.sha256(f"{service.store.database}:{owner}".encode()).hexdigest()

    def scope(owner: str, project_id: str) -> str:
        if project_id:
            if validate_project is None:
                raise HTTPException(503, "memory_scope_validator_unavailable")
            try:
                validate_project(owner, project_id)
            except (ValueError, PermissionError, LookupError) as error:
                raise HTTPException(404, "memory_project_unavailable") from error
        return project_id

    def selected(project_id: str):
        return (
            service.for_project(project_id)
            if project_id and hasattr(service, "for_project")
            else service
        )

    @router.get(f"{ROUTE}/groups")
    def groups(request: Request):
        return service.groups(request_owner_id(request))

    @router.put(f"{ROUTE}/modes")
    def modes(request: Request, body: ModeRequest):
        owner = request_owner_id(request)
        service.configure_mode(owner, body.scope, body.enabled)
        return service.groups(owner)

    @router.post(f"{ROUTE}/groups/{{group_id}}/clear")
    def clear_group(request: Request, group_id: str):
        owner = request_owner_id(request)
        if group_id != "global":
            scope(owner, group_id)
        try:
            service.clear_group(owner, group_id)
        except PermissionError as error:
            raise HTTPException(403, str(error)) from error
        except ValueError as error:
            if str(error) not in {
                "memory_file_changed",
                "memory_projection_invalid",
                "memory_file_too_large",
                "memory_document_invalid",
                "memory_project_unavailable",
            }:
                raise
            raise HTTPException(409, str(error)) from error
        return service.groups(owner)

    def target(request: Request, body: ObjectRequest):
        owner = request_owner_id(request)
        try:
            project = resolve(owner, body.kind, body.object_id)
        except (ValueError, PermissionError, LookupError) as error:
            raise HTTPException(404, "memory_object_unavailable") from error
        if body.project_id is not None:
            requested = scope(owner, body.project_id)
            if body.kind == "artifact" and requested != project:
                raise HTTPException(409, "memory_artifact_scope_mismatch")
            project = requested
        return owner, project, [(body.kind, body.object_id)]

    @router.get(f"{ROUTE}/settings")
    def settings(request: Request):
        owner = request_owner_id(request)
        scope = delivery_scope(owner)
        return {"enabled": service.store.enabled(owner), "delivery_scope": scope}

    @router.put(f"{ROUTE}/settings")
    def configure(request: Request, body: SettingsRequest):
        service.store.configure(request_owner_id(request), body.enabled)
        return {"enabled": body.enabled}

    @router.post(f"{ROUTE}/status")
    def status(request: Request, body: ObjectRequest):
        owner, project, objects = target(request, body)
        return service.status(owner, project, objects)

    @router.get(f"{ROUTE}/observations")
    def observations(
        request: Request,
        before_id: int = Query(default=0, ge=0),
        limit: int = Query(default=30, ge=1, le=100),
        project_id: str | None = Query(default=None, max_length=IDENTIFIER_LIMIT),
        q: str = Query(default="", max_length=MAX_SEARCH_CHARS),
    ):
        owner = request_owner_id(request)
        if project_id is not None:
            scope(owner, project_id)
        return selected(project_id).store.observations(
            owner, before_id=before_id, limit=limit, project_id=project_id, query=q
        )

    @router.get(f"{ROUTE}/memories")
    def records(
        request: Request,
        before_id: int = Query(default=0, ge=0),
        limit: int = Query(default=30, ge=1, le=100),
        project_id: str | None = Query(default=None, max_length=IDENTIFIER_LIMIT),
        q: str = Query(default="", max_length=MAX_SEARCH_CHARS),
    ):
        owner = request_owner_id(request)
        if project_id is not None:
            scope(owner, project_id)
        page = selected(project_id).store.records(
            owner, before_id=before_id, limit=limit, project_id=project_id, query=q
        )
        visible = []
        for row in page["records"]:
            try:
                row["source"] = service.source_status(
                    owner, row["kind"], row["object_id"], row["project_id"]
                )
            except (ValueError, PermissionError, LookupError):
                continue
            row["title"] = row["source"]["title"]
            visible.append(row)
        page["records"] = visible
        return page

    @router.get(f"{ROUTE}/memories/{{memory_id}}")
    def memory(request: Request, memory_id: int, project_id: str = ""):
        owner = request_owner_id(request)
        if memory_id < 1 or memory_id > MAX_RECORD_ID:
            raise HTTPException(404, "memory_not_found")
        scope(owner, project_id)
        records = selected(project_id).store.records(
            owner,
            project_id=project_id if hasattr(service, "for_project") else None,
            before_id=0 if memory_id == MAX_RECORD_ID else memory_id + 1,
            limit=1,
        )["records"]
        if not records or records[0]["id"] != memory_id:
            raise HTTPException(404, "memory_not_found")
        row = records[0]
        if row["revision"] < 0:
            raise HTTPException(404, "memory_not_found")
        try:
            row["source"] = service.source_status(
                owner, row["kind"], row["object_id"], row["project_id"]
            )
        except (ValueError, PermissionError, LookupError) as error:
            raise HTTPException(404, "memory_not_found") from error
        row["title"] = row["source"]["title"]
        return row

    @router.get(f"{ROUTE}/memories/{{memory_id}}/evidence")
    def evidence(request: Request, memory_id: int, project_id: str = ""):
        record = memory(request, memory_id, project_id)
        owner = request_owner_id(request)
        rows = selected(project_id).store.evidence(owner, memory_id)
        if rows is None:
            raise HTTPException(404, "memory_not_found")
        archives = selected(project_id).store.archives(
            owner, record["kind"], record["object_id"], record["project_id"]
        )
        identifiers = set(record["evidence"])
        return {
            "events": rows,
            "archives": [a for a in archives if a["event_id"] in identifiers],
            "source": record["source"],
        }

    @router.post(f"{ROUTE}/files")
    async def publish_files(request: Request, body: FilesRequest):
        owner = request_owner_id(request)
        project = scope(owner, body.project_id)
        try:
            with activities.enter(ActivityDomain.MODEL):
                return await service.export_files(
                    owner, user_id=request_user_id(request), project_id=project
                )
        except Exception as error:
            LOGGER.warning("memory_files_failed type=%s", type(error).__name__)
            raise HTTPException(503, "memory_files_failed") from error

    @router.post(f"{ROUTE}/summary")
    async def summary(request: Request, body: SummaryRequest):
        owner = request_owner_id(request)
        project, objects = scope(owner, body.project_id), []
        if body.object is not None:
            owner, project, objects = target(request, body.object)
        if body.generate:
            try:
                with activities.enter(ActivityDomain.MODEL):
                    result = await service.generate_summary(
                        owner,
                        user_id=request_user_id(request),
                        project_id=project,
                        objects=objects,
                        language=body.language,
                    )
            except Exception as error:
                LOGGER.warning("memory_summary_failed type=%s", type(error).__name__)
                raise HTTPException(503, "memory_summary_failed") from error
        else:
            result = service.summary_preview(owner, project, objects, body.language)
        return {
            **result,
            "project_id": project,
            "object": body.object.model_dump() if body.object else None,
            "recent": service.recent(owner, project),
        }

    @router.post(f"{ROUTE}/actions")
    def actions(request: Request, body: ActionRequest):
        owner = request_owner_id(request)
        project = scope(owner, body.project_id)
        scope(owner, body.context_project_id)
        if body.delivery_scope is not None and body.delivery_scope != delivery_scope(owner):
            raise HTTPException(409, "perception_scope_changed")
        if len(encode({"before": body.before, "after": body.after})) > MAX_PAYLOAD_CHARS:
            raise HTTPException(422, "perception_action_too_large")
        if body.subject_type == "setting" and project:
            raise HTTPException(422, "perception_setting_requires_global_scope")
        kind, identifier = "behavior", f"{body.subject_type}:{body.subject_id}"
        if body.file is not None:
            if body.file.kind == "behavior":
                raise HTTPException(422, "perception_file_required")
            file = body.file.model_copy(update={"project_id": project})
            _owner, _project, _objects = target(request, file)
            kind, identifier = file.kind, file.object_id
        elif body.subject_type == "task":
            try:
                actual_project = resolve(owner, "task", body.subject_id)
            except (ValueError, PermissionError, LookupError) as error:
                raise HTTPException(404, "memory_task_unavailable") from error
            if actual_project != project:
                raise HTTPException(409, "memory_task_scope_mismatch")
        captured = service.capture(
            owner=owner,
            kind=kind,
            object_id=identifier,
            project_id=project,
            context_project_id=body.context_project_id,
            subject_type=body.subject_type,
            action=body.action,
            event_id=body.event_id,
            source=f"{body.subject_type}:{body.subject_id}",
            before=body.before,
            after=body.after,
            actor="user",
            now=min(body.observed_at if body.observed_at is not None else time.time(), time.time()),
        )
        if not captured:
            raise HTTPException(503, "perception_capture_failed")
        return {"ok": True}

    @router.post(f"{ROUTE}/reading")
    def reading(request: Request, body: ReadingRequest):
        owner, project, _objects = target(request, body)
        if body.delivery_scope is not None and body.delivery_scope != delivery_scope(owner):
            raise HTTPException(409, "perception_scope_changed")
        allowed = {"page", "scrollTop", "scrollLeft", "scale"}
        if (set(body.before) | set(body.after)) - allowed or any(
            value < 0 or value > MAX_READING_POSITION or not math.isfinite(value)
            for value in (*body.before.values(), *body.after.values())
        ):
            raise HTTPException(422, "invalid_reading_position")
        if body.before != body.after:
            captured = service.capture(
                owner=owner,
                kind=body.kind,
                object_id=body.object_id,
                project_id=project,
                action=body.action,
                event_id=body.event_id,
                source="reader",
                before=body.before,
                after=body.after,
                actor="user",
                now=min(
                    body.observed_at if body.observed_at is not None else time.time(), time.time()
                ),
            )
            if not captured:
                raise HTTPException(503, "perception_capture_failed")
        return {"ok": True}

    @router.post(f"{ROUTE}/visits")
    def visits(request: Request, body: VisitRequest):
        owner, project, _objects = target(request, body)
        if body.delivery_scope is not None and body.delivery_scope != delivery_scope(owner):
            raise HTTPException(409, "perception_scope_changed")
        if (
            body.active_ms > body.visible_ms
            or body.ended_at < body.started_at
            or (
                body.action == "open"
                and (body.visible_ms or body.active_ms or body.interaction_count)
            )
        ):
            raise HTTPException(422, "invalid_visit_timing")
        captured = service.capture(
            owner=owner,
            kind=body.kind,
            object_id=body.object_id,
            project_id=project,
            action=body.action,
            event_id=body.event_id,
            source="reader-visit",
            actor="user",
            before={},
            after=body.model_dump(
                exclude={"kind", "object_id", "event_id", "action", "observed_at", "delivery_scope"}
            ),
            now=min(
                body.observed_at if body.observed_at is not None else body.ended_at, time.time()
            ),
        )
        if not captured:
            raise HTTPException(503, "perception_capture_failed")
        return {"ok": True}

    @router.post(f"{ROUTE}/consolidate")
    async def consolidate(request: Request, body: ObjectRequest):
        owner, project, objects = target(request, body)
        with activities.enter(ActivityDomain.MODEL):
            return await service.consolidate(
                owner, user_id=request_user_id(request), project_id=project, objects=objects
            )

    @router.post(f"{ROUTE}/rebuild")
    async def rebuild(request: Request):
        with activities.enter(ActivityDomain.MODEL):
            return await service.rebuild(
                request_owner_id(request), user_id=request_user_id(request), resolve=resolve
            )

    @router.post(f"{ROUTE}/cleanup")
    def cleanup(request: Request):
        return service.store.cleanup(request_owner_id(request))

    app.include_router(router)
