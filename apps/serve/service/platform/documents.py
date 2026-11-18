"""Process-local coordination for independent producers of shared documents."""

from __future__ import annotations

import os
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
