"""Authenticated transport shared by scoped product clients."""

from __future__ import annotations

import json
import os
import uuid
from pathlib import Path
from urllib.parse import urlsplit

import httpx
from pydantic import BaseModel

from service.platform.grants import read_context
from service.platform.vocabulary import (
    BRIDGE_CONTEXT_ENV,
    BRIDGE_INVOCATION_HEADER,
    BRIDGE_MAX_RESPONSE_BYTES,
    BRIDGE_SESSION_HEADER,
    BRIDGE_TIMEOUT_SECONDS,
    BRIDGE_TOKEN_HEADER,
    LOCAL_SOCKET_BASE_URL,
    LOOPBACK_NAMES,
)

BRIDGE_CONTEXT_UNAVAILABLE = "bridge_context_unavailable"
BRIDGE_CONTEXT_RECOVERY = (
    "Stop: this command requires a current ScholarSeed execution context. "
    "Do not copy credentials, inspect another session, or retry through another entry."
)


class BridgeContextError(ValueError):
    """The caller has no readable current execution context."""


class BridgeResponseError(ValueError):
    def __init__(self, payload: dict) -> None:
        super().__init__(str(payload.get("error") or "bridge_query_failed"))
        self.payload = payload


def decode(raw: str, request_type: type[BaseModel]) -> dict:
    return request_type.model_validate_json(raw).model_dump(mode="json", exclude_unset=True)


def context() -> dict:
    location = os.environ.get(BRIDGE_CONTEXT_ENV, "")
    if not location:
        raise BridgeContextError(BRIDGE_CONTEXT_UNAVAILABLE)
    try:
        return read_context(Path(location))
    except (OSError, ValueError, TypeError) as from_error:
        raise BridgeContextError(BRIDGE_CONTEXT_UNAVAILABLE) from from_error


def request(
    route: str,
    payload: dict,
    *,
    blocking: bool = False,
    call_id: str = "",
    timeout_seconds: float | None = None,
) -> dict:
    document = context()
    base_url = document["base_url"].rstrip("/")
    token, session_id, local_socket = document["token"], document["session_id"], document["socket"]
    if local_socket:
        base_url = LOCAL_SOCKET_BASE_URL
    address = urlsplit(base_url)
    if address.username or address.password or address.query or address.fragment:
        raise ValueError("bridge_address_invalid")
    if address.scheme != "http" or address.hostname not in LOOPBACK_NAMES:
        raise ValueError("bridge_secure_transport_required")
    transport = httpx.HTTPTransport(uds=local_socket) if local_socket else None
    duration = BRIDGE_TIMEOUT_SECONDS if timeout_seconds is None else timeout_seconds
    timeout = httpx.Timeout(duration, read=None) if blocking else httpx.Timeout(duration)
    with httpx.Client(timeout=timeout, trust_env=False, transport=transport) as client:
        with client.stream(
            "POST",
            f"{base_url}{route}",
            headers={
                BRIDGE_SESSION_HEADER: session_id,
                BRIDGE_TOKEN_HEADER: token,
                BRIDGE_INVOCATION_HEADER: call_id or uuid.uuid4().hex,
            },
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
