"""Private product Bridge operations for the Desktop workbench."""

import os
import re
from contextlib import asynccontextmanager

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from service.chat.api.bridge import bridge_caller, callback_headers, session_bridge_admission
from service.chat.service.sessions import SessionService
from service.platform.activity import Activities
from service.platform.bridge import (
    BRIDGE_CALLBACK_REQUEST_CHARS,
    BRIDGE_CALLBACK_REQUEST_HEADER,
    BRIDGE_CALLBACK_REQUEST_PATTERN,
    BRIDGE_CALLBACK_TURN_HEADER,
    WORKBENCH_TOOL_ROUTE_PREFIX,
    WorkbenchToolInvocation,
    WorkbenchToolList,
)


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
