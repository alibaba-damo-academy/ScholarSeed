"""Host-owned immutable credentials for one CLI execution scope."""

from __future__ import annotations

import json
import os
import secrets
import uuid
from contextlib import closing
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from service.paths import SCHOLARSEED_HOME
from service.platform.storage import canonical_root, open_private_directory
from service.platform.vocabulary import (
    BRIDGE_CONTEXT_DIRECTORY,
    BRIDGE_CONTEXT_ENV,
    BRIDGE_CONTEXT_TOKEN_BYTES,
    BRIDGE_CONTEXT_VERSION,
    BRIDGE_MAX_CONTEXT_BYTES,
)

CONTEXT_UNAVAILABLE = "bridge_context_unavailable"
CONTEXT_INVALID = "bridge_context_invalid"
CONTEXT_FILENAME_SUFFIX = ".json"


def read_context(path: Path) -> dict[str, Any]:
    """Read a private ordinary file without following a substituted leaf."""
    with closing(open_private_directory(canonical_root(path.parent), ())) as directory:
        with os.fdopen(directory.open_private(path.name, os.O_RDONLY), "rb") as stream:
            raw = stream.read(BRIDGE_MAX_CONTEXT_BYTES + 1)
    if len(raw) > BRIDGE_MAX_CONTEXT_BYTES:
        raise ValueError(CONTEXT_INVALID)
    document = json.loads(raw)
    if (
        not isinstance(document, dict)
        or document.get("version") != BRIDGE_CONTEXT_VERSION
        or any(
            not isinstance(document.get(key), str)
            for key in ("session_id", "token", "base_url", "socket")
        )
        or not document["token"]
        or not document["session_id"]
    ):
        raise ValueError(CONTEXT_INVALID)
    return document


@dataclass
class BridgeGrant:
    """A bearer grant whose authority remains with its live host owner."""

    key: str
    session_id: str
    path: Path
    token: str = field(repr=False)
    owner: Any = field(default=None, repr=False)
    snapshot: tuple[Any, ...] = field(default=(), repr=False)
    native_turn: str = ""
    revoked: bool = False

    @classmethod
    def create(
        cls,
        key: str,
        session_id: str,
        base_url: str,
        socket: Path | None,
        *,
        root: Path = SCHOLARSEED_HOME,
        workdir: Path | None = None,
    ) -> BridgeGrant:
        token = secrets.token_urlsafe(BRIDGE_CONTEXT_TOKEN_BYTES)
        name = uuid.uuid4().hex + CONTEXT_FILENAME_SUFFIX
        with closing(
            open_private_directory(canonical_root(root), (BRIDGE_CONTEXT_DIRECTORY,))
        ) as directory:
            document = {
                "version": BRIDGE_CONTEXT_VERSION,
                "session_id": session_id,
                "token": token,
                "base_url": base_url,
                "socket": str(socket or ""),
                "workdir": str(workdir or root),
            }
            with os.fdopen(
                directory.open_private(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL), "wb"
            ) as stream:
                stream.write(json.dumps(document).encode())
                stream.flush()
            path = directory.path / name
        return cls(key, session_id, path, token)

    @property
    def environment(self) -> dict[str, str]:
        return {BRIDGE_CONTEXT_ENV: str(self.path)}

    @staticmethod
    def _snapshot(owner: Any) -> tuple[Any, ...]:
        return (
            getattr(owner, "user_id", ""),
            getattr(owner, "runtime_workdir", None),
            getattr(owner, "active_product_turn_id", ""),
            getattr(owner, "product_turn_generation", 0),
            getattr(owner, "interrupt_generation", 0),
            getattr(owner, "attachment_generation", 0),
            getattr(owner, "vendor_thread_id", ""),
            owner.bridge_activity,
        )

    def activate(self, owner: Any) -> None:
        if self.revoked or self.owner is not None:
            raise ValueError(CONTEXT_INVALID)
        self.owner = owner
        self.snapshot = self._snapshot(owner)

    def authenticates(self, owner: Any, token: str) -> bool:
        turn = owner.publication_turn_id
        if (
            self.revoked
            or self.owner is not owner
            or not token
            or not secrets.compare_digest(token.encode(), self.token.encode())
            or self.snapshot != self._snapshot(owner)
            or owner.bridge_activity is None
            or not turn
        ):
            return False
        if not self.native_turn:
            self.native_turn = turn
        return self.native_turn == turn

    def close(self) -> None:
        self.revoked = True
        self.owner = None
        self.snapshot = ()
        with closing(open_private_directory(canonical_root(self.path.parent), ())) as directory:
            try:
                directory.remove_private(self.path.name)
            except FileNotFoundError:
                pass
