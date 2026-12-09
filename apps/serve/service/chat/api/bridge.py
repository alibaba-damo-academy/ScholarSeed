"""Shared admission for session-bound internal product capabilities."""

from __future__ import annotations

import logging
import secrets
from collections.abc import AsyncIterator, Callable
from typing import Any, TypeVar, cast

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from starlette.status import HTTP_400_BAD_REQUEST

from service.chat.runtime.live import LiveSession
from service.chat.service.sessions import SessionService
from service.platform.activity import (
    Activities,
    ActivityDomain,
    MaintenanceActive,
    MaintenanceStale,
)
from service.platform.bridge import (
    BRIDGE_CALLBACK_REQUEST_CHARS,
    BRIDGE_CALLBACK_REQUEST_HEADER,
    BRIDGE_CALLBACK_REQUEST_PATTERN,
    BRIDGE_CALLBACK_TURN_HEADER,
    BridgeCaller,
)
from service.platform.grants import BridgeGrant
from service.platform.vocabulary import (
    BRIDGE_CONTEXT_ENV,
    BRIDGE_INVOCATION_HEADER,
    BRIDGE_SESSION_HEADER,
    BRIDGE_TOKEN_HEADER,
)

BridgeCallerT = TypeVar("BridgeCallerT", bound=BridgeCaller)
PARAMETER_ERROR = "bridge_invalid_parameters"
VALIDATION_DETAIL_LIMIT = 32
DEFAULT_CLI_TURN_START_WAIT_SECONDS = 5.0
LOGGER = logging.getLogger(__name__)


def invalid_bridge_request(request: Request, error: ValueError) -> JSONResponse:
    payload: dict[str, Any] = {"ok": False, "error": PARAMETER_ERROR}
    if getattr(request.state, "bridge_cli_grant", None) and isinstance(error, ValidationError):
        payload["validation_errors"] = [
            {"path": list(item["loc"]), "type": item["type"]}
            for item in error.errors(include_input=False, include_context=False, include_url=False)[
                :VALIDATION_DETAIL_LIMIT
            ]
        ]
    return JSONResponse(payload, HTTP_400_BAD_REQUEST)


def _valid_invocation_id(invocation_id: str) -> bool:
    return (
        len(invocation_id) <= BRIDGE_CALLBACK_REQUEST_CHARS
        and BRIDGE_CALLBACK_REQUEST_PATTERN.fullmatch(invocation_id) is not None
    )


def scoped_bridge_caller(
    request: Request,
    resolver: Callable[[str], BridgeCallerT | None],
    *,
    transform_token: Callable[[str], str] | None = None,
) -> BridgeCallerT | None:
    """Authenticate one active product execution scope with its private token."""

    scope_id = request.headers.get(BRIDGE_SESSION_HEADER, "")
    token = request.headers.get(BRIDGE_TOKEN_HEADER, "")
    caller = resolver(scope_id)
    if caller is None or not token:
        return None
    invocation_id = request.headers.get(BRIDGE_INVOCATION_HEADER, "")
    if invocation_id and not _valid_invocation_id(invocation_id):
        return None
    owner = getattr(caller, "identity", caller)
    grant = getattr(owner, "cli_context", None)
    if (
        transform_token is None
        and isinstance(grant, BridgeGrant)
        and grant.context_env == BRIDGE_CONTEXT_ENV
        and grant.session_id == caller.id
        and grant.authenticates(owner, token)
    ):
        request.state.bridge_cli_grant = grant
        return caller
    if request.headers.get(BRIDGE_INVOCATION_HEADER):
        return None
    if not caller.bridge_token:
        return None
    expected = transform_token(caller.bridge_token) if transform_token else caller.bridge_token
    return caller if secrets.compare_digest(token.encode(), expected.encode()) else None


def callback_headers(request: Request):
    """Project host-verified CLI scope instead of trusting claimed callback turns."""
    grant = getattr(request.state, "bridge_cli_grant", None)
    if grant is None:
        return request.headers
    return {
        **dict(request.headers),
        BRIDGE_CALLBACK_REQUEST_HEADER: request.headers.get(BRIDGE_INVOCATION_HEADER, ""),
        BRIDGE_CALLBACK_TURN_HEADER: grant.native_turn,
    }


def bridge_caller(
    request: Request,
    sessions: SessionService,
    *,
    transform_token: Callable[[str], str] | None = None,
) -> LiveSession | None:
    """Return the active session only when the private capability token matches."""

    caller = scoped_bridge_caller(request, sessions.bridge_caller, transform_token=transform_token)
    return cast(LiveSession | None, caller)


def _log_cli_denial(
    request: Request,
    resolver: Callable[[str], Any],
    *,
    transform_token: Callable[[str], str] | None = None,
) -> None:
    invocation_id = request.headers.get(BRIDGE_INVOCATION_HEADER, "")
    if not invocation_id:
        return
    scope_id = request.headers.get(BRIDGE_SESSION_HEADER, "")
    token = request.headers.get(BRIDGE_TOKEN_HEADER, "")
    if not _valid_invocation_id(invocation_id):
        reason = "invalid_invocation_id"
    elif transform_token is not None:
        reason = "transformed_route_rejects_cli"
    else:
        caller = resolver(scope_id)
        if caller is None:
            reason = "caller_not_found"
        elif not token:
            reason = "missing_token"
        else:
            owner = getattr(caller, "identity", caller)
            observation_grant = getattr(owner, "observation_context", None)
            grant = getattr(owner, "cli_context", None)
            if (
                isinstance(observation_grant, BridgeGrant)
                and observation_grant.token
                and secrets.compare_digest(token.encode(), observation_grant.token.encode())
            ):
                reason = "observation_context_misuse"
            elif (
                isinstance(grant, BridgeGrant)
                and grant.context_env == BRIDGE_CONTEXT_ENV
                and grant.session_id == caller.id
            ):
                reason = grant.denial_reason(owner, token)
            else:
                reason = "cli_context_unavailable"
    LOGGER.warning(
        "bridge_cli_access_denied scope_id=%s route=%s reason=%s",
        scope_id,
        request.url.path,
        reason,
    )


def session_bridge_admission(
    sessions: SessionService,
    activities: Activities,
    *,
    transform_token: Callable[[str], str] | None = None,
    turn_start_wait_seconds: float = DEFAULT_CLI_TURN_START_WAIT_SECONDS,
) -> Callable[[Request], AsyncIterator[None]]:
    """Continue a server-owned turn, never create a new root from a bridge token.

    Routes retain their existing anonymous/capability error payloads. An invalid
    caller receives no execution lease and must be rejected by the route itself.
    """

    async def admit(request: Request) -> AsyncIterator[None]:
        live = bridge_caller(request, sessions, transform_token=transform_token)
        if live is None and transform_token is None and turn_start_wait_seconds > 0:
            await _await_scoped_cli_turn(request, sessions.bridge_caller, turn_start_wait_seconds)
            live = bridge_caller(request, sessions, transform_token=transform_token)
        if live is None:
            _log_cli_denial(request, sessions.bridge_caller, transform_token=transform_token)
            yield
            return
        try:
            activity = activities.continue_from(live.turn_activity, ActivityDomain.BRIDGE)
        except (MaintenanceActive, MaintenanceStale) as error:
            raise HTTPException(503, "update_activity_expired") from error
        with activity:
            yield

    return admit


async def _await_scoped_cli_turn(
    request: Request,
    resolver: Callable[[str], Any],
    timeout: float,
) -> None:
    invocation_id = request.headers.get(BRIDGE_INVOCATION_HEADER, "")
    if not invocation_id or not _valid_invocation_id(invocation_id):
        return
    caller = resolver(request.headers.get(BRIDGE_SESSION_HEADER, ""))
    owner = getattr(caller, "identity", caller)
    grant = getattr(owner, "cli_context", None)
    if (
        caller is not None
        and isinstance(grant, BridgeGrant)
        and grant.context_env == BRIDGE_CONTEXT_ENV
        and grant.session_id == caller.id
    ):
        await grant.wait_for_turn(owner, request.headers.get(BRIDGE_TOKEN_HEADER, ""), timeout)


def scoped_bridge_admission(
    resolver: Callable[[str], BridgeCaller | None],
    activities: Activities,
    *,
    turn_start_wait_seconds: float = DEFAULT_CLI_TURN_START_WAIT_SECONDS,
) -> Callable[[Request], AsyncIterator[None]]:
    """Hold the authenticated execution's live capability across the whole route."""

    async def admit(request: Request) -> AsyncIterator[None]:
        caller = scoped_bridge_caller(request, resolver)
        if caller is None and turn_start_wait_seconds > 0:
            await _await_scoped_cli_turn(request, resolver, turn_start_wait_seconds)
            caller = scoped_bridge_caller(request, resolver)
        if caller is None:
            _log_cli_denial(request, resolver)
            yield
            return
        try:
            activity = activities.continue_from(caller.bridge_activity, ActivityDomain.BRIDGE)
        except (MaintenanceActive, MaintenanceStale) as error:
            raise HTTPException(503, "update_activity_expired") from error
        with activity:
            yield

    return admit
