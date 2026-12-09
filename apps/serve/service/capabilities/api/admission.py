"""Authorize a new standard Skill execution against current product state."""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.responses import JSONResponse
from starlette.status import (
    HTTP_400_BAD_REQUEST,
    HTTP_403_FORBIDDEN,
    HTTP_503_SERVICE_UNAVAILABLE,
)

from service.capabilities.domain import (
    SKILL_ADMISSION_ROUTE,
    SkillAdmission,
)
from service.chat.api.bridge import scoped_bridge_admission, scoped_bridge_caller
from service.chat.runtime.composition import LiveSessionService
from service.platform.activity import Activities, ActivityDomain
from service.platform.bridge import SkillCaller

SKILL_ACCESS_DENIED = "skill_access_denied"
SKILL_UNAVAILABLE = "skill_unavailable"
SKILL_ADMISSION_UNAVAILABLE = "skill_admission_unavailable"
SKILL_TURN_START_WAIT_SECONDS = 15


def register_skill_admission(
    app: FastAPI,
    resolve_caller: Callable[[str], SkillCaller | None],
    runtime: LiveSessionService,
    *,
    activities: Activities,
) -> APIRouter:
    router = APIRouter(
        dependencies=[
            Depends(
                scoped_bridge_admission(
                    resolve_caller,
                    activities,
                    turn_start_wait_seconds=SKILL_TURN_START_WAIT_SECONDS,
                )
            )
        ]
    )

    @router.post(SKILL_ADMISSION_ROUTE)
    async def admit(request: Request) -> JSONResponse:
        caller = scoped_bridge_caller(request, resolve_caller)
        if caller is None:
            return JSONResponse({"ok": False, "error": SKILL_ACCESS_DENIED}, HTTP_403_FORBIDDEN)
        activity = caller.bridge_activity
        body = await request.body()
        try:
            command = SkillAdmission.model_validate(json.loads(body))
            script = Path(command.path)
            if not script.is_absolute() or not await activities.finish_observed_thread(
                script.is_file
            ):
                raise ValueError(SKILL_UNAVAILABLE)
        except ValueError:
            return JSONResponse(
                {"ok": False, "error": "bridge_invalid_parameters"}, HTTP_400_BAD_REQUEST
            )
        if (
            scoped_bridge_caller(request, resolve_caller) is not caller
            or caller.bridge_activity is not activity
        ):
            return JSONResponse({"ok": False, "error": SKILL_ACCESS_DENIED}, HTTP_403_FORBIDDEN)
        try:
            skill = await activities.finish(
                ActivityDomain.BRIDGE,
                lambda: runtime.skill_admission(
                    path=script,
                    caller=caller,
                ),
            )
        except (RuntimeError, ValueError, OSError):
            return JSONResponse(
                {"ok": False, "error": SKILL_ADMISSION_UNAVAILABLE}, HTTP_503_SERVICE_UNAVAILABLE
            )
        if (
            scoped_bridge_caller(request, resolve_caller) is not caller
            or caller.bridge_activity is not activity
        ):
            return JSONResponse({"ok": False, "error": SKILL_ACCESS_DENIED}, HTTP_403_FORBIDDEN)
        if skill is None or not skill.get("active"):
            reason = (
                str(skill.get("unavailable_reason") or SKILL_UNAVAILABLE)
                if skill
                else SKILL_UNAVAILABLE
            )
            return JSONResponse({"ok": False, "error": reason}, HTTP_403_FORBIDDEN)
        return JSONResponse(
            {"ok": True, "skill": skill["name"], "builtin": skill.get("builtin") is True}
        )

    app.include_router(router)
    return router
