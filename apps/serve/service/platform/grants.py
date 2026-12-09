"""Host-owned immutable credentials for one CLI execution scope."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import secrets
import sys
import uuid
from contextlib import closing
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

from scholarseed_runtime.contract import PermissionIntent
from service.paths import SCHOLARSEED_HOME, bridge_context_directory
from service.platform.access import open_shared_context_directory, shared_context_lock
from service.platform.storage import canonical_root, open_private_directory
from service.platform.vocabulary import (
    BRIDGE_CONTEXT_DIRECTORY,
    BRIDGE_CONTEXT_ENV,
    BRIDGE_CONTEXT_FILENAME,
    BRIDGE_CONTEXT_TOKEN_BYTES,
    BRIDGE_CONTEXT_VERSION,
    BRIDGE_MAX_CONTEXT_BYTES,
)

CONTEXT_UNAVAILABLE = "bridge_context_unavailable"
CONTEXT_INVALID = "bridge_context_invalid"
WINDOWS_CONTEXT = sys.platform == "win32"
LOGGER = logging.getLogger(__name__)


def read_context(path: Path) -> dict[str, Any]:
    """Read a private ordinary file without following a substituted leaf."""
    stage = "directory"
    try:
        with closing(open_private_directory(path.parent, (), search_ancestors=True)) as directory:
            stage = "file"
            with os.fdopen(directory.open_private(path.name, os.O_RDONLY), "rb") as stream:
                raw = stream.read(BRIDGE_MAX_CONTEXT_BYTES + 1)
    except OSError as error:
        LOGGER.warning(
            "Bridge context read failed: stage=%s target=%s system_error=%s incident=%s",
            stage,
            path.parent if stage == "directory" else path,
            getattr(error, "winerror", None) or error.errno,
            getattr(error, "permission_incident_id", ""),
        )
        raise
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
    context_env: str = BRIDGE_CONTEXT_ENV
    shared: bool = False
    owner: Any = field(default=None, repr=False)
    snapshot: tuple[Any, ...] = field(default=(), repr=False)
    native_turn: str = ""
    revoked: bool = False
    _turn_ready: asyncio.Event = field(
        default_factory=asyncio.Event, repr=False, init=False, compare=False
    )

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
        context_env: str = BRIDGE_CONTEXT_ENV,
    ) -> BridgeGrant:
        token = secrets.token_urlsafe(BRIDGE_CONTEXT_TOKEN_BYTES)
        scope = uuid.uuid4().hex
        store = bridge_context_directory(root)
        opened = (
            open_shared_context_directory(store, scope)
            if WINDOWS_CONTEXT
            else closing(
                open_private_directory(canonical_root(root), (BRIDGE_CONTEXT_DIRECTORY, scope))
            )
        )
        with opened as directory:
            document = {
                "version": BRIDGE_CONTEXT_VERSION,
                "session_id": session_id,
                "token": token,
                "base_url": base_url,
                "socket": str(socket or ""),
                "workdir": str(workdir or root),
                "context_env": context_env,
            }
            raw = json.dumps(document).encode()
            with os.fdopen(
                directory.open_private(
                    BRIDGE_CONTEXT_FILENAME, os.O_WRONLY | os.O_CREAT | os.O_EXCL
                ),
                "wb",
            ) as stream:
                stream.write(raw)
                stream.flush()
            path = directory.path / BRIDGE_CONTEXT_FILENAME
        return cls(key, session_id, path, token, context_env=context_env, shared=WINDOWS_CONTEXT)

    @property
    def environment(self) -> dict[str, str]:
        return {self.context_env: str(self.path)}

    def restrict(
        self, permission: PermissionIntent, *, companions: tuple[BridgeGrant, ...] = ()
    ) -> PermissionIntent:
        """POSIX isolates peer grants; Windows explicitly permits shared task reads."""
        if self.shared:
            return permission
        root = self.path.parent.parent
        return replace(
            permission,
            deny_read_roots=tuple(dict.fromkeys((*permission.deny_read_roots, root))),
            read_only_roots=(
                *(path for path in permission.read_only_roots if not path.is_relative_to(root)),
                self.path.parent,
                *(grant.path.parent for grant in companions if not grant.revoked),
            ),
        )

    @staticmethod
    def _snapshot(owner: Any, *, product_turn: str | None = None) -> tuple[Any, ...]:
        return (
            getattr(owner, "user_id", ""),
            getattr(owner, "runtime_workdir", None),
            getattr(owner, "active_product_turn_id", "") if product_turn is None else product_turn,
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

    def rebind_product_turn(self, owner: Any, previous: str, native_turn: str) -> None:
        """Follow only a host-admitted steer within the same native execution."""
        if (
            self.revoked
            or self.owner is not owner
            or self._snapshot(owner, product_turn=previous) != self.snapshot
            or owner.publication_turn_id != native_turn
            or (self.native_turn and self.native_turn != native_turn)
        ):
            raise ValueError(CONTEXT_INVALID)
        self.native_turn = native_turn
        self.snapshot = self._snapshot(owner)

    def _matches_owner(self, owner: Any, token: str) -> bool:
        return not (
            self.revoked
            or self.owner is not owner
            or not token
            or not secrets.compare_digest(token.encode(), self.token.encode())
            or self.snapshot != self._snapshot(owner)
            or owner.bridge_activity is None
            or getattr(owner, "user_interrupted", False)
        )

    def mark_turn_ready(self) -> None:
        self._turn_ready.set()

    async def wait_for_turn(self, owner: Any, token: str, timeout: float) -> None:
        """Wait for startup projection of the same grant without authorizing execution."""
        if self.native_turn or owner.publication_turn_id or not self._matches_owner(owner, token):
            return
        try:
            await asyncio.wait_for(self._turn_ready.wait(), timeout)
        except TimeoutError:
            return

    def authenticates(self, owner: Any, token: str) -> bool:
        turn = owner.publication_turn_id
        if not turn or not self._matches_owner(owner, token):
            return False
        if not self.native_turn:
            self.native_turn = turn
        return self.native_turn == turn

    def denial_reason(self, owner: Any, token: str) -> str:
        if self.revoked:
            return "grant_revoked"
        if self.owner is not owner:
            return "owner_mismatch"
        if not token:
            return "missing_token"
        if not secrets.compare_digest(token.encode(), self.token.encode()):
            return "token_mismatch"
        if self.snapshot != self._snapshot(owner):
            return "snapshot_mismatch"
        if owner.bridge_activity is None:
            return "missing_bridge_activity"
        if getattr(owner, "user_interrupted", False):
            return "user_interrupted"
        turn = owner.publication_turn_id
        if not turn:
            return "missing_publication_turn"
        if self.native_turn and self.native_turn != turn:
            return "native_turn_mismatch"
        return "access_denied"

    def close(self) -> None:
        self.revoked = True
        self.owner = None
        self.snapshot = ()
        self._turn_ready.set()
        try:
            if self.shared:
                with shared_context_lock(self.path.parent.parent):
                    self._remove_files()
            else:
                self._remove_files()
        except FileNotFoundError:
            pass

    def _remove_files(self) -> None:
        with closing(open_private_directory(canonical_root(self.path.parent), ())) as directory:
            try:
                directory.remove_private(self.path.name)
            except FileNotFoundError:
                pass
        with closing(
            open_private_directory(canonical_root(self.path.parent.parent), ())
        ) as directory:
            directory.rmdir(self.path.parent.name)
