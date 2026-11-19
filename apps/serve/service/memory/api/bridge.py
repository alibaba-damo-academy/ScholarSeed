"""Authenticated native memory tools with server-bound owner and revision."""

from __future__ import annotations

import json
import time

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from service.chat.api.bridge import bridge_caller, session_bridge_admission
from service.chat.service.sessions import SessionService
from service.memory.service.binding import SessionMemory
from service.platform.activity import Activities
from service.platform.memory import MEMORY_REQUESTS, MEMORY_ROUTE_PREFIX

MEMORY_TOOL_REQUEST_BYTES = 16_384

MEMORY_RETRIEVED_EVENT = "memory_retrieved"


def register_memory_bridge(
    app: FastAPI, sessions: SessionService, memory: SessionMemory, *, activities: Activities
) -> APIRouter:
    router = APIRouter(dependencies=[Depends(session_bridge_admission(sessions, activities))])

    @router.post(MEMORY_ROUTE_PREFIX + "{operation}")
    async def query(operation: str, request: Request) -> JSONResponse:
        live = bridge_caller(request, sessions)
        if live is None:
            return JSONResponse({"ok": False, "error": "bridge_access_denied"}, 403)
        if not memory.enabled(live.id):
            return JSONResponse({"ok": False, "error": "memory_not_enabled"}, 403)
        request_type = MEMORY_REQUESTS.get(operation)
        if request_type is None:
            return JSONResponse({"ok": False, "error": "memory_operation_unknown"}, 400)
        raw = bytearray()
        async for part in request.stream():
            raw.extend(part)
            if len(raw) > MEMORY_TOOL_REQUEST_BYTES:
                return JSONResponse({"ok": False, "error": "bridge_request_too_large"}, 413)
        turn_id = live.ledger.active_turn_id
        try:
            payload = request_type.model_validate(json.loads(raw))
            if not turn_id or sessions.bridge_caller(live.id) is not live:
                return JSONResponse({"ok": False, "error": "bridge_access_denied"}, 403)
            started = time.perf_counter()
            result = memory.query(live.id, turn_id, operation, payload.model_dump())
            result["local_elapsed_ms"] = round((time.perf_counter() - started) * 1000, 3)
        except (ValueError, ValidationError) as error:
            return JSONResponse({"ok": False, "error": str(error)}, 400)
        await live.publish(
            MEMORY_RETRIEVED_EVENT,
            {
                "operation": operation,
                "status": result.get("status", "ok"),
                "local_elapsed_ms": result["local_elapsed_ms"],
                "budget": result.get("budget"),
            },
            turn_id=turn_id,
        )
        return JSONResponse(result)

    app.include_router(router)
    return router
