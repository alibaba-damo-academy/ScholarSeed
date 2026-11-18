"""Private Markdown projections; SQLite remains authoritative for scope and references."""

from __future__ import annotations

import os
from collections.abc import Callable
from pathlib import Path

from service.memory.domain.model import fingerprint
from service.paths import memory_overview_directory
from service.platform.storage import canonical_root, open_private_child

OVERVIEW_PENDING_SUFFIX = ".pending"
DocumentDirectory = Callable[[str, str], Path | None]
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
    directory: Path | None = None,
) -> str:
    """Caller holds the database write lock through validation and publication.

    The pending name is deterministic because the database serializes publishers.
    It is also removed by library clear, including after an interrupted write.
    Native private-directory operations pin paths and reject links on both platforms.
    """
    if filename not in MEMORY_DOCUMENT_NAMES:
        raise ValueError("memory_document_invalid")
    if latest and directory is not None:
        root = directory
        handle = open_private_child(canonical_root(root.parent), root.name, create=True)
    else:
        root = memory_overview_directory(database)
        parent = open_private_child(canonical_root(root.parent), root.name, create=True)
        try:
            scope = fingerprint([owner, namespace])
            location = scope if latest else f"{scope}-r{revision}"
            handle = open_private_child(parent.path, location, create=True)
        finally:
            parent.close()
        root = root / location
    name = filename
    pending = name + OVERVIEW_PENDING_SUFFIX
    payload = text.encode("utf-8")
    try:
        try:
            descriptor = handle.open_private(name, os.O_RDONLY)
        except FileNotFoundError:
            pass
        else:
            with os.fdopen(descriptor, "rb") as stream:
                if stream.read(len(payload) + 1) == payload:
                    return str(root / name)
        try:
            handle.remove_private(pending)
        except FileNotFoundError:
            pass
        descriptor = handle.open_private(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL)
        try:
            with os.fdopen(descriptor, "wb") as stream:
                stream.write(payload)
                stream.flush()
                os.fsync(stream.fileno())
            handle.replace_private(pending, name)
        finally:
            try:
                handle.remove_private(pending)
            except FileNotFoundError:
                pass
        return str(root / name)
    finally:
        handle.close()


def remove_documents(
    database: Path,
    owner: str,
    namespace: str,
    revisions: list[int],
    *,
    directory: Path | None = None,
) -> None:
    """Remove exact owned file names while library clear holds the same write lock."""
    if directory is not None:
        try:
            child = open_private_child(canonical_root(directory.parent), directory.name)
        except FileNotFoundError:
            pass
        else:
            try:
                for name in MEMORY_DOCUMENT_NAMES:
                    for suffix in ("", OVERVIEW_PENDING_SUFFIX):
                        try:
                            child.remove_private(name + suffix)
                        except FileNotFoundError:
                            pass
            finally:
                child.close()
        # Leave the public directory and unrelated user files intact.
    root = memory_overview_directory(database)
    try:
        cache = open_private_child(canonical_root(root.parent), root.name)
    except FileNotFoundError:
        return
    try:
        scope = fingerprint([owner, namespace])
        locations = [scope, *(f"{scope}-r{rev}" for rev in set(revisions))]
        for location in locations:
            try:
                child = open_private_child(cache.path, location)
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
            cache.rmdir(location)
    finally:
        cache.close()
