"""Private product Bridge operations for the Desktop workbench."""

import base64
import logging
import os
import re
import time
from contextlib import asynccontextmanager
from importlib.metadata import version
from typing import Any

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from service.capabilities.service.authoring import prepare_render
from service.capabilities.service.install import MAX_PACKAGE_BYTES
from service.capabilities.service.package import MAX_FILE_BYTES
from service.capabilities.service.utils import json_object
from service.chat.api.bridge import bridge_caller, callback_headers, session_bridge_admission
from service.chat.service.sessions import SessionService
from service.platform.activity import Activities, ActivityDomain
from service.platform.bridge import (
    BRIDGE_CALLBACK_REQUEST_CHARS,
    BRIDGE_CALLBACK_REQUEST_HEADER,
    BRIDGE_CALLBACK_REQUEST_PATTERN,
    BRIDGE_CALLBACK_TURN_HEADER,
    WORKBENCH_TOOL_ROUTE_PREFIX,
    WorkbenchToolInvocation,
    WorkbenchToolList,
)
from service.platform.vocabulary import PLUGIN_VERIFY_RENDER_ROUTE

logger = logging.getLogger(__name__)

_COMPONENT_CHECK_ROUTE = "/agent/component-check"
_COMPONENT_CHECK_TIMEOUT = 37.0
_COMPONENT_REQUEST_LIMIT = 4 * ((MAX_PACKAGE_BYTES + 2) // 3) + MAX_FILE_BYTES
_COMPONENT_FIELDS = frozenset(
    ("archive", "component", "data", "readySelector", "checks", "viewport", "status", "draft")
)
_COMPONENT_STATUSES = frozenset(
    ("pending", "submitting", "resolved", "cancelled", "stale", "unknown")
)
_COMPONENT_HOST_ROOT_SELECTOR = re.compile(r"^(?:\*|div)?#root$", re.IGNORECASE)
_COMPONENT_HOST_ROOT_ERROR = (
    "readySelector must target a visible element rendered inside #root, not #root itself"
)
_COMPONENT_BUSY_CODES = frozenset(("component_renderer_busy", "request_capacity_exhausted"))
_COMPONENT_STAGE_LIMIT = 64
_COMPONENT_MESSAGE_LIMIT = 512
_COMPONENT_ERRORS_LIMIT = 8


def _is_host_root_selector(selector: str) -> bool:
    return any(
        _COMPONENT_HOST_ROOT_SELECTOR.fullmatch(part.strip()) is not None
        for part in selector.split(",")
    )


def _component_failure_details(outcome: Any) -> dict[str, Any]:
    if not isinstance(outcome, dict):
        return {}
    details: dict[str, Any] = {}
    stage = outcome.get("stage")
    if isinstance(stage, str) and stage.strip():
        details["stage"] = stage.strip()[:_COMPONENT_STAGE_LIMIT]
    message = outcome.get("message")
    if isinstance(message, str) and message.strip():
        details["message"] = message.strip()[:_COMPONENT_MESSAGE_LIMIT]
    raw_errors = outcome.get("renderErrors")
    if isinstance(raw_errors, list):
        errors = [
            item.strip()[:_COMPONENT_MESSAGE_LIMIT]
            for item in raw_errors
            if isinstance(item, str) and item.strip()
        ][:_COMPONENT_ERRORS_LIMIT]
        if errors:
            details["renderErrors"] = errors
    return details


def workbench_tool_router(sessions: SessionService, activities: Activities) -> APIRouter:
    port = os.environ.pop("SCHOLARSEED_AGENT_WORKBENCH_PORT", "")
    key = os.environ.pop("SCHOLARSEED_AGENT_WORKBENCH_KEY", "")
    configured = bool(
        re.fullmatch(r"[0-9]{1,5}", port)
        and 1 <= int(port) <= 65535
        and re.fullmatch(r"[a-f0-9]{64}", key)
    )
    router = APIRouter()
    admit = asynccontextmanager(session_bridge_admission(sessions, activities))
    rendering = False

    @router.post(PLUGIN_VERIFY_RENDER_ROUTE)
    async def verify_render(request: Request) -> JSONResponse:
        nonlocal rendering
        started_at = time.monotonic()

        def failure(code: str, status: int, **details) -> JSONResponse:
            return JSONResponse({"ok": False, "error": code, **details}, status)

        live = bridge_caller(request, sessions)
        grant = getattr(request.state, "bridge_cli_grant", None)
        if live is None or grant is None or not live.active_product_turn_id:
            return failure("bridge_access_denied", 403)
        if not configured:
            logger.warning(
                "verify_render session_id=%s status=503 error=component_renderer_unavailable",
                live.id,
            )
            return failure("component_renderer_unavailable", 503)
        if rendering:
            logger.warning(
                "verify_render session_id=%s status=503 error=component_renderer_busy", live.id
            )
            return failure("component_renderer_busy", 503)
        rendering = True
        try:
            async with admit(request):
                try:
                    body = bytearray()
                    async for chunk in request.stream():
                        if len(body) + len(chunk) > _COMPONENT_REQUEST_LIMIT:
                            return failure("component_render_request_too_large", 413)
                        body.extend(chunk)
                    job = json_object(body)
                    if (
                        job.keys() - _COMPONENT_FIELDS
                        or not isinstance(job.get("component"), str)
                        or "data" not in job
                        or not isinstance(job.get("archive"), str)
                    ):
                        return failure("component_render_request_invalid", 400)
                    ready_selector = job.get("readySelector")
                    if isinstance(ready_selector, str) and _is_host_root_selector(ready_selector):
                        return failure(
                            "component_render_request_invalid",
                            400,
                            stage="request",
                            message=_COMPONENT_HOST_ROOT_ERROR,
                        )
                    if "status" in job and (
                        not isinstance(job["status"], str)
                        or job["status"] not in _COMPONENT_STATUSES
                    ):
                        return failure(
                            "component_render_request_invalid",
                            400,
                            stage="request",
                            message=(
                                "status must be one of pending, submitting, resolved, "
                                "cancelled, stale, or unknown"
                            ),
                        )
                    if "draft" in job and not isinstance(job["draft"], dict):
                        return failure(
                            "component_render_request_invalid",
                            400,
                            stage="request",
                            message="draft must be a JSON object when provided",
                        )
                    archive = base64.b64decode(job.pop("archive"), validate=True)
                    if len(archive) > MAX_PACKAGE_BYTES:
                        return failure("component_render_request_too_large", 413)
                    prepared = await activities.to_thread(
                        ActivityDomain.BRIDGE,
                        prepare_render,
                        archive,
                        job["component"],
                        job["data"],
                        host_version=version("scholarseed"),
                    )
                except (ValueError, TypeError):
                    return failure("component_render_request_invalid", 400)
                if not prepared["valid"]:
                    return failure(
                        "component_render_candidate_invalid", 400, issues=prepared["issues"]
                    )
                if bridge_caller(request, sessions) is not live:
                    return failure("bridge_access_denied", 403)
                job["snapshot"] = prepared["snapshot"]
                try:
                    async with httpx.AsyncClient(
                        timeout=_COMPONENT_CHECK_TIMEOUT, trust_env=False
                    ) as client:
                        response = await client.post(
                            f"http://127.0.0.1:{port}{_COMPONENT_CHECK_ROUTE}",
                            headers={"x-scholarseed-agent-key": key},
                            json=job,
                        )
                    outcome = response.json()
                except (httpx.HTTPError, ValueError) as exc:
                    elapsed_ms = (time.monotonic() - started_at) * 1000
                    logger.warning(
                        "verify_render session_id=%s status=503 error=component_renderer_unavailable "
                        "exc=%s elapsed_ms=%.1f",
                        live.id,
                        type(exc).__name__,
                        elapsed_ms,
                    )
                    return failure("component_renderer_unavailable", 503)
                if bridge_caller(request, sessions) is not live:
                    return failure("bridge_access_denied", 403)
                elapsed_ms = (time.monotonic() - started_at) * 1000
                details = _component_failure_details(outcome)
                if response.status_code == 400:
                    logger.warning(
                        "verify_render session_id=%s status=400 error=component_render_request_invalid "
                        "stage=%s message=%s elapsed_ms=%.1f",
                        live.id,
                        details.get("stage", "request"),
                        details.get("message", ""),
                        elapsed_ms,
                    )
                    return failure("component_render_request_invalid", 400, **details)
                if (
                    response.status_code == 503
                    and isinstance(outcome, dict)
                    and outcome.get("error") in _COMPONENT_BUSY_CODES
                ):
                    logger.warning(
                        "verify_render session_id=%s status=503 error=component_renderer_busy "
                        "elapsed_ms=%.1f",
                        live.id,
                        elapsed_ms,
                    )
                    return failure("component_renderer_busy", 503, **details)
                if response.status_code == 502:
                    logger.warning(
                        "verify_render session_id=%s status=502 error=component_render_failed "
                        "stage=%s message=%s render_errors=%d elapsed_ms=%.1f",
                        live.id,
                        details.get("stage", "render"),
                        details.get("message", ""),
                        len(details.get("renderErrors", ())),
                        elapsed_ms,
                    )
                    return failure("component_render_failed", 502, **details)
                if (
                    not response.is_success
                    or not isinstance(outcome, dict)
                    or not isinstance(outcome.get("receipt"), dict)
                    or not isinstance(outcome.get("screenshot"), str)
                ):
                    logger.warning(
                        "verify_render session_id=%s status=503 error=component_renderer_unavailable "
                        "upstream_status=%d elapsed_ms=%.1f",
                        live.id,
                        response.status_code,
                        elapsed_ms,
                    )
                    return failure("component_renderer_unavailable", 503)
                logger.info(
                    "verify_render session_id=%s status=200 ok=%s elapsed_ms=%.1f",
                    live.id,
                    bool(outcome["receipt"].get("ok")),
                    elapsed_ms,
                )
                return JSONResponse(
                    {
                        "ok": True,
                        "receipt": {**outcome["receipt"], "sha256": prepared["sha256"]},
                        "screenshot": outcome["screenshot"],
                    }
                )
        finally:
            rendering = False

    async def execute(request: Request, operation: str) -> JSONResponse:
        live = bridge_caller(request, sessions)
        callback = callback_headers(request).get(BRIDGE_CALLBACK_REQUEST_HEADER, "")
        if (
            live is None
            or not live.active_product_turn_id
            or not live.ledger.active_turn_id
            or live.attachment_generation < 1
            or len(callback) > BRIDGE_CALLBACK_REQUEST_CHARS
            or not BRIDGE_CALLBACK_REQUEST_PATTERN.fullmatch(callback)
            or callback_headers(request).get(BRIDGE_CALLBACK_TURN_HEADER, "")
            != live.ledger.active_turn_id
        ):
            return JSONResponse({"ok": False, "error": "bridge_access_denied"}, status_code=403)

        def result(error: str) -> JSONResponse:
            return JSONResponse(
                {
                    "ok": False,
                    "status": "failed",
                    "error": error,
                    "request_id": callback,
                }
            )

        if not configured:
            return result("tool_unavailable")

        turn_id = live.ledger.active_turn_id
        context = (
            live.active_product_turn_id,
            live.product_turn_generation,
            live.attachment_generation,
            live.interrupt_generation,
        )

        def current() -> bool:
            return (
                bridge_caller(request, sessions) is live
                and live.ledger.active_turn_id == turn_id
                and context
                == (
                    live.active_product_turn_id,
                    live.product_turn_generation,
                    live.attachment_generation,
                    live.interrupt_generation,
                )
            )

        schema = WorkbenchToolList if operation == "list_tools" else WorkbenchToolInvocation
        try:
            args = schema.model_validate(await request.json()).model_dump(
                mode="json", exclude_none=True
            )
        except (ValidationError, ValueError):
            return result("invalid_arguments")

        async with admit(request):
            if not current():
                return result("context_changed")
            try:
                async with httpx.AsyncClient(timeout=7.0, trust_env=False) as client:
                    response = await client.post(
                        f"http://127.0.0.1:{port}/agent/workbench",
                        headers={"x-scholarseed-agent-key": key},
                        json={
                            "session_id": live.id,
                            "product_turn_id": context[0],
                            "request_id": callback,
                            "operation": operation,
                            **args,
                        },
                    )
                    outcome = response.json()
            except httpx.TimeoutException:
                return result("outcome_unconfirmed")
            except (httpx.HTTPError, ValueError):
                return result("tool_unavailable")

        if not current():
            return result("outcome_unconfirmed")
        if not isinstance(outcome, dict) or outcome.get("status") not in (
            "completed",
            "confirmation_required",
            "failed",
        ):
            return result("tool_unavailable")
        return JSONResponse(
            {
                **outcome,
                "ok": outcome["status"] == "completed",
                "request_id": callback,
            }
        )

    @router.post(WORKBENCH_TOOL_ROUTE_PREFIX + "list_tools")
    async def list_tools(request: Request) -> JSONResponse:
        return await execute(request, "list_tools")

    @router.post(WORKBENCH_TOOL_ROUTE_PREFIX + "invoke_tool")
    async def invoke_tool(request: Request) -> JSONResponse:
        return await execute(request, "invoke_tool")

    return router
