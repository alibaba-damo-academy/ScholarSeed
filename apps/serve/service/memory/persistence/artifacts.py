"""Private Markdown projections; SQLite remains authoritative for scope and references."""

from __future__ import annotations

import os
import re
from collections.abc import Callable
from pathlib import Path

from service.memory.domain.model import fingerprint
from service.paths import memory_overview_directory
from service.platform.documents import projection_lock
from service.platform.storage import canonical_root, open_private_child

OVERVIEW_PENDING_SUFFIX = ".pending"
DocumentDirectory = Callable[[str, str], Path | None]
MEMORY_INDEX = "MEMORY.md"
MEMORY_DOCUMENT_NAMES = (
    MEMORY_INDEX,
    "background.md",
    "collaboration.md",
    "expression.md",
    "research-focus.md",
    "research-progress.md",
)


PROJECTION_START = b"<!-- MemoryProjection -->\n"
PROJECTION_END = b"<!-- /MemoryProjection -->\n"
_MARKER_LINE = rb"^<!-- %sMemoryProjection -->(?:\r?\n|\Z)"
_PROJECTION_MARKER = re.compile(_MARKER_LINE % b"/?", re.MULTILINE)
PROJECTION_BLOCK = re.compile(
    (_MARKER_LINE % b"") + rb"(.*?)" + (_MARKER_LINE % b"/"), re.MULTILINE | re.DOTALL
)


def _document_bytes(handle, name: str) -> bytes:
    try:
        descriptor = handle.open_private(name, os.O_RDONLY)
    except FileNotFoundError:
        return b""
    with os.fdopen(descriptor, "rb") as stream:
        return stream.read()


def read_published_document(path: Path) -> str:
    """Read the actual shared artifact using publication's native path guards."""
    if path.name not in MEMORY_DOCUMENT_NAMES:
        raise ValueError("memory_document_invalid")
    with projection_lock(path.parent):
        handle = open_private_child(canonical_root(path.parent.parent), path.parent.name)
        try:
            descriptor = handle.open_private(path.name, os.O_RDONLY)
            with os.fdopen(descriptor, "r", encoding="utf-8", newline="") as stream:
                return stream.read()
        finally:
            handle.close()


class MemoryFileConflict(ValueError):
    """A document cannot be safely synchronized in its current state."""


def projection_blocks(before: bytes) -> list[re.Match[bytes]]:
    blocks = list(PROJECTION_BLOCK.finditer(before))
    if len(_PROJECTION_MARKER.findall(before)) != 2 * len(blocks):
        raise MemoryFileConflict("memory_projection_invalid")
    return blocks


def _merge_projection(before: bytes, text: bytes) -> bytes:
    """Replace only explicit projection blocks, retaining unmarked bytes verbatim."""
    blocks = projection_blocks(before)
    if text and not text.endswith(b"\n"):
        text += b"\n"
    replacement = PROJECTION_START + text + PROJECTION_END if text else b""
    if not blocks:
        if replacement and before and not before.endswith(b"\n"):
            before += b"\n"
        return before + replacement
    for block in reversed(blocks):
        before = before[: block.start()] + replacement + before[block.end() :]
        replacement = b""
    return before


def _write_document(handle, name: str, payload: bytes, before: bytes) -> None:
    pending = name + OVERVIEW_PENDING_SUFFIX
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
        if _document_bytes(handle, name) != before:
            raise MemoryFileConflict("memory_file_changed")
        handle.replace_private(pending, name)
    finally:
        try:
            handle.remove_private(pending)
        except FileNotFoundError:
            pass


def publish_document(
    database: Path,
    owner: str,
    namespace: str,
    revision: int,
    text: str,
    *,
    latest: bool = True,
    filename: str = MEMORY_INDEX,
    directory: Path | None = None,
    expected_text: str | None | bool = False,
) -> str:
    """Caller holds the database write lock through validation and publication.

    The pending name is deterministic because the database serializes publishers.
    It is also removed by library clear, including after an interrupted write.
    Native private-directory operations pin paths and reject links on both platforms.
    Other producers use separate database locks; the byte check detects edits before
    replacement, but is not a cross-process compare-and-swap operation.
    """
    with projection_lock(directory or memory_overview_directory(database)):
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
        try:
            before = _document_bytes(handle, name)
            if expected_text is not False:
                status, observed = read_document(root, name)
                if (expected_text is None and status != "missing") or (
                    expected_text is not None and (status != "ok" or observed != expected_text)
                ):
                    raise MemoryFileConflict("memory_file_changed")
            payload = text.encode("utf-8")
            if latest and directory is not None and filename != MEMORY_INDEX:
                payload = _merge_projection(before, payload)
            if before != payload:
                _write_document(handle, name, payload, before)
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
    all_content: bool = False,
) -> None:
    """Remove exact owned file names while library clear holds the same write lock."""
    with projection_lock(directory or memory_overview_directory(database)):
        if directory is not None:
            try:
                child = open_private_child(canonical_root(directory.parent), directory.name)
            except FileNotFoundError:
                pass
            else:
                try:
                    for name in MEMORY_DOCUMENT_NAMES:
                        if name == MEMORY_INDEX or all_content:
                            for suffix in ("", OVERVIEW_PENDING_SUFFIX):
                                try:
                                    child.remove_private(name + suffix)
                                except FileNotFoundError:
                                    pass
                            continue
                        before = _document_bytes(child, name)
                        after = _merge_projection(before, b"")
                        if before != after:
                            if after:
                                _write_document(child, name, after, before)
                            else:
                                if _document_bytes(child, name) != before:
                                    raise MemoryFileConflict("memory_file_changed")
                                child.remove_private(name)
                        try:
                            child.remove_private(name + OVERVIEW_PENDING_SUFFIX)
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


def read_document(directory: Path, name: str) -> tuple[str, str]:
    """Only confirmed absence is deletion; native path/read failures preserve the index."""
    if name not in MEMORY_DOCUMENT_NAMES:
        raise ValueError("memory_document_invalid")
    try:
        handle = open_private_child(canonical_root(directory.parent), directory.name)
        try:
            descriptor = handle.open_private(name, os.O_RDONLY)
            with os.fdopen(descriptor, "rb") as stream:
                return "ok", stream.read().decode("utf-8").replace("\r\n", "\n")
        finally:
            handle.close()
    except FileNotFoundError:
        return "missing", ""
    except (OSError, ValueError, UnicodeError, RuntimeError):
        return "unreadable", ""


def prepare_document_directory(directory: Path | None) -> None:
    """Reuse native no-follow admission before accepting a published overview."""
    if directory is not None:
        handle = open_private_child(canonical_root(directory.parent), directory.name, create=True)
        handle.close()
