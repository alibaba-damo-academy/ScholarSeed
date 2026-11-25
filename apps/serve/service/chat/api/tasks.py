"""Authenticated activation of current-turn product task identity."""

from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from pathlib import Path

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from starlette.status import HTTP_400_BAD_REQUEST, HTTP_403_FORBIDDEN, HTTP_503_SERVICE_UNAVAILABLE

from service.assistant.service.authorization import PRECISE_SEARCH_FULLTEXT, FulltextAuthorizer
from service.chat.api.bridge import bridge_caller, session_bridge_admission
from service.chat.service.handoffs import ACTIVATION_RECEIPT, publish_receipt
from service.chat.service.sessions import SessionService
from service.chat.service.tasks import (
    ProductTaskLease,
    activate_task,
    task_failure_action,
    verified_authorization_context,
)
from service.platform.activity import Activities, ActivityDomain
from service.platform.bridge import (
    TASK_ACTIVATE_ROUTE,
    TaskActivate,
)
from service.platform.context import ProductTaskType
from service.platform.download import DownloadScopeSigner, download_client_key
from service.platform.storage import filesystem_path
from service.platform.vocabulary import ARTIFACT_PATH_CHARS, DOWNLOAD_SCOPE_ROUTE


class DownloadScopeRequest(BaseModel):
    run: str = Field(min_length=1, max_length=ARTIFACT_PATH_CHARS)


def _failure(reason: str, action: str, status: int = HTTP_400_BAD_REQUEST) -> JSONResponse:
    return JSONResponse(
        {
            "ok": False,
            "error": "task_activation_failed",
            "reason": reason,
            "recoverable": reason not in {"bridge_access_denied", "task_context_stale"},
            "action": action,
        },
        status,
    )


def register_task_routes(
    app: FastAPI,
    sessions: SessionService,
    *,
    activities: Activities,
    prepare_inputs: (
        Callable[[str, Path, ProductTaskLease, Callable[[], None]], Awaitable[dict]] | None
    ) = None,
    download_scopes: DownloadScopeSigner | None = None,
    download_authorizer: FulltextAuthorizer | None = None,
) -> APIRouter:
    router = APIRouter()

    @router.post(
        TASK_ACTIVATE_ROUTE, dependencies=[Depends(session_bridge_admission(sessions, activities))]
    )
    async def activate(request: Request) -> JSONResponse:
        live = bridge_caller(request, sessions)
        if live is None:
            return _failure(
                "bridge_access_denied", "run inside the active ScholarSeed turn", HTTP_403_FORBIDDEN
            )
        activity = live.turn_activity
        turn_id = live.active_product_turn_id
        generation = live.product_turn_generation
        user_id = live.user_id
        task = live.current_task
        project_id = live.project_id
        workdir = live.runtime_workdir
        lease_revision = live.task_lease_revision
        raw = await request.body()
        try:
            command = TaskActivate.model_validate(json.loads(raw))

            async def activate_current():
                if (
                    sessions.bridge_caller(live.id) is not live
                    or live.turn_activity is not activity
                    or live.active_product_turn_id != turn_id
                    or live.product_turn_generation != generation
                    or live.user_id != user_id
                    or live.current_task is not task
                    or live.task_lease_revision != lease_revision
                ):
                    raise ValueError("task_context_stale")
                return await activate_task(live, command, caller=sessions.bridge_caller)

            lease = await activities.finish(ActivityDomain.BRIDGE, activate_current)

            def require_current() -> None:
                if (
                    sessions.bridge_caller(live.id) is not live
                    or live.turn_activity is not activity
                    or live.active_task_lease is not lease
                    or live.active_product_turn_id != turn_id
                    or live.product_turn_generation != generation
                    or live.user_id != user_id
                    or live.project_id != project_id
                    or live.runtime_workdir != workdir
                    or task is None
                    or live.current_task is not task
                    or task.done()
                    or live.interrupting
                    or live.terminating
                    or live.terminated
                ):
                    raise ValueError("task_context_stale")

            inputs = {}
            if prepare_inputs is not None:
                require_current()
                inputs = await prepare_inputs(live.id, workdir, lease, require_current)
                require_current()
            response = {
                "ok": True,
                "task_type": lease.task_type.value,
                "workspace": lease.workspace,
                "run_id": lease.run_id,
                **inputs,
            }
            if lease.task_type is ProductTaskType.LITERATURE_REVIEW:
                require_current()
                response["receipt_ref"] = await activities.to_thread(
                    ActivityDomain.BRIDGE,
                    publish_receipt,
                    workdir,
                    lease.workspace,
                    lease.run_id,
                    ACTIVATION_RECEIPT,
                    dict(response),
                )
                require_current()
        except (OSError, json.JSONDecodeError, ValueError) as error:
            reason = (
                str(error)
                if isinstance(error, ValueError) and str(error)
                else "task_binding_invalid"
            )
            return _failure(reason, task_failure_action(reason))
        return JSONResponse(response)

    @router.post(
        DOWNLOAD_SCOPE_ROUTE,
        include_in_schema=False,
        dependencies=[
            Depends(
                session_bridge_admission(sessions, activities, transform_token=download_client_key)
            )
        ],
    )
    async def download_scope(request: Request, body: DownloadScopeRequest) -> JSONResponse:
        caller = bridge_caller(request, sessions, transform_token=download_client_key)
        if caller is None:
            return JSONResponse({"ok": False, "error": "bridge_access_denied"}, HTTP_403_FORBIDDEN)
        if download_scopes is None or not download_scopes.configured or download_authorizer is None:
            return JSONResponse(
                {"ok": False, "error": "download_browser_unavailable"}, HTTP_503_SERVICE_UNAVAILABLE
            )

        lease = caller.active_task_lease
        activity = caller.turn_activity
        task_type = ProductTaskType.PRECISE_SEARCH
        try:
            context = verified_authorization_context(caller, task_type)
            if context is None or lease is None:
                raise ValueError("download_task_missing")
            expected = filesystem_path(caller.runtime_workdir / lease.workspace).resolve()
            if filesystem_path(expected) != filesystem_path(Path(body.run)):
                raise ValueError("download_workspace_mismatch")
            scope = await activities.to_thread(
                ActivityDomain.BRIDGE,
                download_authorizer.effective_scope,
                session_id=caller.id,
                snapshot_id=caller.active_assistant_snapshot_id or "",
                turn_id=caller.publication_turn_id or lease.turn_id,
                client_turn_id=lease.turn_id,
                authorization_type=PRECISE_SEARCH_FULLTEXT,
                task_context=context,
            )
            if (
                not scope.allowed
                or bridge_caller(request, sessions, transform_token=download_client_key)
                is not caller
                or caller.turn_activity is not activity
                or caller.active_task_lease is not lease
                or verified_authorization_context(caller, task_type) != context
            ):
                raise ValueError("download_authorization_required")
        except (OSError, ValueError):
            return JSONResponse(
                {"ok": False, "error": "download_authorization_required"}, HTTP_403_FORBIDDEN
            )
        token = download_scopes.issue(caller.id, lease.run_id, lease.workspace)
        if token is None:
            return JSONResponse(
                {"ok": False, "error": "download_scope_invalid"}, HTTP_400_BAD_REQUEST
            )
        return JSONResponse({"ok": True, "download_scope": token})

    app.include_router(router)
    return router
