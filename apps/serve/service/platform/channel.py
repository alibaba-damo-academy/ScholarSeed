"""Authenticated transport shared by scoped product clients."""

from __future__ import annotations

import json
import os
from urllib.parse import urlsplit

import httpx
from pydantic import BaseModel

from service.platform.bridge import TASK_OBSERVE_ROUTE
from service.platform.vocabulary import (
    BRIDGE_MAX_RESPONSE_BYTES,
    BRIDGE_SESSION_ENV,
    BRIDGE_SESSION_HEADER,
    BRIDGE_SOCKET_ENV,
    BRIDGE_TIMEOUT_SECONDS,
    BRIDGE_TOKEN_ENV,
    BRIDGE_TOKEN_HEADER,
    INTERNAL_BASE_URL_ENV,
    LOCAL_SOCKET_BASE_URL,
    LOOPBACK_NAMES,
    OBSERVATION_BASE_URL_ENV,
    OBSERVATION_SESSION_ENV,
    OBSERVATION_SOCKET_ENV,
    OBSERVATION_TOKEN_ENV,
    OBSERVATION_TOKEN_HEADER,
)

BRIDGE_CONTEXT_UNAVAILABLE = (
    "bridge_context_unavailable: this terminal has no authenticated bridge context"
)
BRIDGE_CONTEXT_RECOVERY = (
    "In a ScholarSeed Agent turn, call the scholarseed_bridge model tool with the same "
    "capability, operation and request. Do not retry this terminal command or copy credentials. "
    "Outside an Agent turn, stop and return to ScholarSeed."
)


class BridgeResponseError(ValueError):
    def __init__(self, payload: dict) -> None:
        super().__init__(str(payload.get("error") or "bridge_query_failed"))
        self.payload = payload


def decode(raw: str, request_type: type[BaseModel]) -> dict:
    return request_type.model_validate(json.loads(raw)).model_dump(exclude_unset=True)


def request(route: str, payload: dict, *, blocking: bool = False) -> dict:
    base_url = os.environ.get(INTERNAL_BASE_URL_ENV, "").rstrip("/")
    token = os.environ.get(BRIDGE_TOKEN_ENV, "")
    session_id = os.environ.get(BRIDGE_SESSION_ENV, "")
    local_socket = os.environ.get(BRIDGE_SOCKET_ENV, "")
    if (not base_url and not local_socket) or not token or not session_id:
        raise ValueError(BRIDGE_CONTEXT_UNAVAILABLE)
    return _request(
        route, payload, base_url, local_socket, session_id, token, BRIDGE_TOKEN_HEADER, blocking
    )


def request_observation(payload: dict) -> dict:
    """The tool capability has exactly one status-read endpoint, never a route parameter."""
    base_url = os.environ.get(OBSERVATION_BASE_URL_ENV, "").rstrip("/")
    local_socket = os.environ.get(OBSERVATION_SOCKET_ENV, "")
    token = os.environ.get(OBSERVATION_TOKEN_ENV, "")
    session_id = os.environ.get(OBSERVATION_SESSION_ENV, "")
    if (not base_url and not local_socket) or not token or not session_id:
        raise ValueError("task_observation_context_unavailable")
    if not local_socket and urlsplit(base_url).hostname not in LOOPBACK_NAMES:
        raise ValueError("task_observation_local_transport_required")
    return _request(
        TASK_OBSERVE_ROUTE,
        payload,
        base_url,
        local_socket,
        session_id,
        token,
        OBSERVATION_TOKEN_HEADER,
    )


def _request(
    route: str,
    payload: dict,
    base_url: str,
    local_socket: str,
    session_id: str,
    token: str,
    token_header: str,
    blocking: bool = False,
) -> dict:
    if local_socket:
        base_url = LOCAL_SOCKET_BASE_URL
    address = urlsplit(base_url)
    if address.username or address.password or address.query or address.fragment:
        raise ValueError("bridge_address_invalid")
    if address.scheme != "https" and not (
        address.scheme == "http" and address.hostname in LOOPBACK_NAMES
    ):
        raise ValueError("bridge_secure_transport_required")
    transport = httpx.HTTPTransport(uds=local_socket) if local_socket else None
    timeout = (
        httpx.Timeout(BRIDGE_TIMEOUT_SECONDS, read=None)
        if blocking
        else httpx.Timeout(BRIDGE_TIMEOUT_SECONDS)
    )
    with httpx.Client(timeout=timeout, trust_env=False, transport=transport) as client:
        with client.stream(
            "POST",
            f"{base_url}{route}",
            headers={BRIDGE_SESSION_HEADER: session_id, token_header: token},
            json=payload,
        ) as response:
            body = bytearray()
            for chunk in response.iter_bytes():
                body.extend(chunk)
                if len(body) > BRIDGE_MAX_RESPONSE_BYTES:
                    raise ValueError("bridge_response_too_large")
            result = json.loads(body)
            if not isinstance(result, dict):
                raise ValueError("bridge_response_invalid")
            if response.is_error:
                raise BridgeResponseError(result)
            return result
