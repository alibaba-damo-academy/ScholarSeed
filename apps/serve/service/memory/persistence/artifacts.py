"""Private Markdown projections; SQLite remains authoritative for scope and references."""

from __future__ import annotations

import os
from pathlib import Path

from service.memory.domain.model import fingerprint
from service.paths import memory_overview_directory
from service.platform.storage import canonical_root, open_private_child

OVERVIEW_PENDING_SUFFIX = ".pending"
MEMORY_DOCUMENT_NAMES = (
    "MEMORY.md",
    "background.md",
    "collaboration.md",
    "expression.md",
    "research-focus.md",
    "research-progress.md",
)


def publish_document(
    database: Path,
    owner: str,
    namespace: str,
    revision: int,
    text: str,
    *,
    latest: bool = True,
    filename: str = "MEMORY.md",
) -> str:
    """Caller holds the database write lock through validation and publication.

    The pending name is deterministic because the database serializes publishers.
    It is also removed by library clear, including after an interrupted write.
    Native private-directory operations pin paths and reject links on both platforms.
    """
    if filename not in MEMORY_DOCUMENT_NAMES:
        raise ValueError("memory_document_invalid")
    root = memory_overview_directory(database)
    parent = open_private_child(canonical_root(root.parent), root.name, create=True)
    try:
        scope = fingerprint([owner, namespace])
        location = scope if latest else f"{scope}-r{revision}"
        directory = open_private_child(parent.path, location, create=True)
    finally:
        parent.close()
    name = filename
    root = root / location
    pending = name + OVERVIEW_PENDING_SUFFIX
    payload = text.encode("utf-8")
    try:
        try:
            descriptor = directory.open_private(name, os.O_RDONLY)
        except FileNotFoundError:
            pass
        else:
            with os.fdopen(descriptor, "rb") as stream:
                if stream.read(len(payload) + 1) == payload:
                    return str(root / name)
        try:
            directory.remove_private(pending)
        except FileNotFoundError:
            pass
        descriptor = directory.open_private(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL)
        try:
            with os.fdopen(descriptor, "wb") as stream:
                stream.write(payload)
                stream.flush()
                os.fsync(stream.fileno())
            directory.replace_private(pending, name)
        finally:
            try:
                directory.remove_private(pending)
            except FileNotFoundError:
                pass
        return str(root / name)
    finally:
        directory.close()


def remove_documents(database: Path, owner: str, namespace: str, revisions: list[int]) -> None:
    """Remove exact owned file names while library clear holds the same write lock."""
    root = memory_overview_directory(database)
    try:
        directory = open_private_child(canonical_root(root.parent), root.name)
    except FileNotFoundError:
        return
    try:
        scope = fingerprint([owner, namespace])
        locations = [scope, *(f"{scope}-r{rev}" for rev in set(revisions))]
        for location in locations:
            try:
                child = open_private_child(directory.path, location)
            except FileNotFoundError:
                continue
            try:
                for filename in (
                    name + suffix
                    for name in MEMORY_DOCUMENT_NAMES
                    for suffix in ("", OVERVIEW_PENDING_SUFFIX)
                ):
                    try:
                        child.remove_private(filename)
                    except FileNotFoundError:
                        pass
            finally:
                child.close()
            directory.rmdir(location)
    finally:
        directory.close()
