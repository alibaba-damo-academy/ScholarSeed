"""Process-local coordination for independent producers of shared documents."""

from __future__ import annotations

import os
import re
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from threading import Lock, RLock
from weakref import WeakValueDictionary

_registry_guard = Lock()
_directory_locks = WeakValueDictionary()


@contextmanager
def projection_lock(directory: Path) -> Iterator[None]:
    """Serialize a directory's read/merge/write cycles within this process.

    Native path guards remain authoritative. This coordination does not provide
    cross-process exclusion or protect against external editors after byte checks.
    Weak entries retire when no caller holds or waits for their lock.
    """
    key = os.path.normcase(str(directory.resolve()))
    with _registry_guard:
        lock = _directory_locks.get(key)
        if lock is None:
            lock = RLock()
            _directory_locks[key] = lock
    with lock:
        yield


PERCEPTION_MARKER = re.compile(r"(?m)^\[Perception#([^\]\r\n]+)\][ \t]?")


def perception_blocks(text: str):
    ranges = []
    for match in PERCEPTION_MARKER.finditer(text):
        end_marker = f"<!-- /Perception#{match[1]} -->"
        end = text.find(end_marker, match.end())
        if end >= 0:
            end += len(end_marker)
        else:
            blank = text.find("\n\n", match.end())
            end = len(text) if blank < 0 else blank
            next_marker = PERCEPTION_MARKER.search(text, match.end())
            if next_marker:
                end = min(end, next_marker.start())
        ranges.append((match[1], match.start(), end))
    return ranges
