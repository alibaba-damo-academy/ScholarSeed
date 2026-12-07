"""Workspace package handoff and host-owned installation receipts."""

from __future__ import annotations

import os
from enum import StrEnum
from pathlib import Path, PureWindowsPath
from typing import Any, Mapping, Protocol

from service.capabilities.service.install import MAX_PACKAGE_BYTES
from service.capabilities.service.package import VERSION_PATTERN, digest
from service.platform.storage import open_directory

INSTALLATION_FIELD = "plugin_installation"
INSTALLATION_CHANGED = "plugin_delivery_changed"
INSTALLATION_PATH_INVALID = "plugin_delivery_path_invalid"
INSTALLATION_RECEIPT_INVALID = "plugin_installation_receipt_invalid"
INSTALLATION_CLOSED = "plugin_delivery_closed"
INSTALLATION_SUPERSEDED = "plugin_delivery_superseded"
REVISION_CHANGED = "plugin_revision_changed"
VERSION_CONFLICT = "plugin_version_conflict"
VERSION_DOWNGRADE = "plugin_downgrade"
VERSION_UNCOMPARABLE = "plugin_version_uncomparable"


class InstallationStatus(StrEnum):
    PENDING = "pending"
    SKIPPED = "skipped"
    INSTALLING = "installing"
    FAILED = "failed"
    INSTALLED = "installed"
    UNKNOWN = "unknown"
    UPGRADE_AVAILABLE = "upgrade_available"
    BLOCKED = "blocked"


def _version_precedence(version: str) -> tuple | None:
    """Rank SemVer 2.0 identities without reinterpreting legacy non-SemVer strings."""
    if not VERSION_PATTERN.fullmatch(version):
        return None
    release, _, build = version.partition("+")
    core, _, prerelease = release.partition("-")
    numbers = core.split(".")
    identifiers = prerelease.split(".") if prerelease else []
    if "" in identifiers or (build and "" in build.split(".")):
        return None
    numeric_identifiers = [*numbers, *(item for item in identifiers if item.isdigit())]
    if any(len(item) > 1 and item.startswith("0") for item in numeric_identifiers):
        return None
    # Length then digits compares unbounded numbers without integer conversions.
    return (
        tuple((len(item), item) for item in numbers),
        not identifiers,
        tuple((0, len(item), item) if item.isdigit() else (1, 0, item) for item in identifiers),
    )


def installation_result(
    report: Mapping[str, Any],
    previous: Mapping[str, Any],
    installed: Mapping[str, Any] | None,
    enabled: bool,
    *,
    allow_upgrade: bool = False,
) -> dict[str, Any]:
    if installed is not None:
        if installed["fingerprint"] != report.get("fingerprint"):
            current = installed.get("descriptor", {})
            target = report["descriptor"]
            if current.get("id") != target["id"] or not current.get("version"):
                return {"status": InstallationStatus.UNKNOWN, "error": REVISION_CHANGED}
            versions = {
                "installed_version": current["version"],
                "target_version": target["version"],
            }
            before = _version_precedence(current["version"])
            after = _version_precedence(target["version"])
            if before is None or after is None:
                error = VERSION_UNCOMPARABLE
            elif after < before:
                error = VERSION_DOWNGRADE
            elif after == before:
                error = VERSION_CONFLICT
            elif not allow_upgrade:
                error = INSTALLATION_CLOSED
            else:
                return {"status": InstallationStatus.UPGRADE_AVAILABLE, **versions}
            return {"status": InstallationStatus.BLOCKED, "error": error, **versions}
        return {
            "status": InstallationStatus.INSTALLED,
            "receipt": {
                "name": report["descriptor"]["id"],
                "version": report["descriptor"]["version"],
                "sha256": report["sha256"],
                "enabled": enabled,
            },
        }
    if previous.get("status") in {
        InstallationStatus.INSTALLING,
        InstallationStatus.INSTALLED,
        InstallationStatus.UNKNOWN,
    }:
        return {"status": InstallationStatus.FAILED, "error": "plugin_not_installed"}
    if previous.get("status") in {InstallationStatus.UPGRADE_AVAILABLE, InstallationStatus.BLOCKED}:
        return {"status": InstallationStatus.PENDING}
    return dict(previous) or {"status": InstallationStatus.PENDING}


class InstallationCandidates(Protocol):
    def delivery(
        self,
        workspace: Path,
        path: str,
        sha256: str,
        *,
        request_id: str | None = None,
        installed_fingerprint: str | None = None,
    ) -> dict[str, Any]: ...
    def discard(self, token: str) -> None: ...
    def receipt(self, token: str, sha256: str) -> dict[str, Any] | None: ...


def read_delivery(workspace: Path, path: str, sha256: str) -> bytes:
    relative = Path(path)
    if (
        relative.is_absolute()
        or PureWindowsPath(path).drive
        or "\\" in path
        or not relative.parts
        or ".." in relative.parts
        or relative.suffix.lower() != ".zip"
    ):
        raise ValueError(INSTALLATION_PATH_INVALID)
    directory = open_directory(workspace, tuple(relative.parts[:-1]))
    try:
        with os.fdopen(directory.open_regular(relative.name), "rb") as handle:
            payload = handle.read(MAX_PACKAGE_BYTES + 1)
    finally:
        directory.close()
    if len(payload) > MAX_PACKAGE_BYTES or digest(payload) != sha256:
        raise ValueError(INSTALLATION_CHANGED)
    return payload


def validate_receipt(receipt: Mapping[str, Any] | None, answer: Any) -> dict[str, Any]:
    if receipt is None or not isinstance(answer, dict) or dict(receipt) != answer:
        raise ValueError(INSTALLATION_RECEIPT_INVALID)
    return dict(receipt)
