"""Issue short-lived Desktop browser scopes from an authorized task turn."""

from __future__ import annotations

import base64
import hmac
import json
import logging
import os
import time
from urllib.parse import urlsplit

from service.platform.vocabulary import (
    DOWNLOAD_BROWSER_ENV,
    DOWNLOAD_CLIENT_ENV,
    DOWNLOAD_SCOPE_KEY_ENV,
    INTERNAL_BASE_URL_ENV,
)

SCOPE_SECONDS = 30 * 60
KEY_BYTES = 32
SCOPE_PAYLOAD_CHARS = 1024
CLIENT_PURPOSE = b"scholarseed:desktop-download-scope:v1"


def download_client_key(bridge_token: str) -> str:
    return (
        hmac.digest(bridge_token.encode(), CLIENT_PURPOSE, "sha256").hex() if bridge_token else ""
    )


def download_client_environment(session_id: str, client_key: str) -> dict[str, str]:
    if not session_id or not client_key or not os.environ.get(DOWNLOAD_BROWSER_ENV):
        return {}
    try:
        address = urlsplit(os.environ.get(INTERNAL_BASE_URL_ENV, ""))
        port = address.port
    except ValueError:
        return {}
    if (
        address.scheme != "http"
        or not port
        or address.netloc != f"127.0.0.1:{port}"
        or address.path not in ("", "/")
        or address.query
        or address.fragment
    ):
        return {}
    return {
        DOWNLOAD_CLIENT_ENV: json.dumps({"port": port, "session": session_id, "key": client_key})
    }


class DownloadScopeSigner:
    def __init__(self) -> None:
        raw = os.environ.pop(DOWNLOAD_SCOPE_KEY_ENV, "")
        try:
            self._key = bytes.fromhex(raw)
        except ValueError:
            self._key = b""
        if raw and not self.configured:
            logging.getLogger(__name__).warning(
                "Invalid Desktop download signing key; downloads disabled"
            )
        elif not raw and os.environ.get(DOWNLOAD_BROWSER_ENV):
            logging.getLogger(__name__).warning(
                "Desktop download transport has no signing key; downloads disabled"
            )

    @property
    def configured(self) -> bool:
        return len(self._key) == KEY_BYTES

    def issue(self, session_id: str, run_id: str, workspace: str) -> str | None:
        if not self.configured or not all(
            isinstance(value, str) and value for value in (session_id, run_id, workspace)
        ):
            return None
        payload = json.dumps(
            {
                "sessionId": session_id,
                "runId": run_id,
                "workspace": workspace,
                "expires": int(time.time()) + SCOPE_SECONDS,
            },
            separators=(",", ":"),
            ensure_ascii=False,
        )
        encoded = base64.urlsafe_b64encode(payload.encode()).decode().rstrip("=")
        if len(encoded) > SCOPE_PAYLOAD_CHARS:
            return None
        signature = hmac.digest(self._key, encoded.encode(), "sha256").hex()
        return f"{encoded}.{signature}"
