"""Atomic consolidated snapshots backed by immutable extracted memories."""

from __future__ import annotations

import json
import sqlite3
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from service.memory.domain.model import (
    COMMITTED,
    DIMENSIONS,
    RUNNING,
    MemoryError,
    encoded,
    require,
    string,
    strings,
)
from service.persistence.project import reader, transaction
from service.platform.memory import MEMORY_GLOBAL_DIMENSIONS, MEMORY_GLOBAL_NAMESPACE

CONSOLIDATION_DDL = (
    "CREATE TABLE IF NOT EXISTS memory_consolidations(owner TEXT NOT NULL,namespace TEXT NOT NULL,revision INTEGER NOT NULL,batch_id TEXT NOT NULL REFERENCES memory_batches(id),items TEXT NOT NULL,changes TEXT NOT NULL,created_at REAL NOT NULL,PRIMARY KEY(owner,namespace,revision),UNIQUE(batch_id))",
)
ITEM_FIELDS = {"id", "dimension", "memory", "support_memory_ids"}
STAGED_STATES = ("extracting", "ready", RUNNING)


def _revision(db: sqlite3.Connection, owner: str, namespace: str, revision: int | None) -> int:
    string(owner, "owner_required")
    string(namespace, "namespace_required")
    row = db.execute(
        "SELECT revision FROM memory_libraries WHERE owner=? AND namespace=?", (owner, namespace)
    ).fetchone()
    current = int(row[0]) if row else 0
    value = current if revision is None else revision
    require(type(value) is int and 0 <= value <= current, "revision_unavailable")
    return value


def _items(items: Any) -> list[dict]:
    require(isinstance(items, list), "consolidation_items")
    seen = set()
    for item in items:
        require(isinstance(item, dict) and set(item) == ITEM_FIELDS, "consolidation_item_schema")
        item_id = string(item["id"], "consolidation_item_id")
        require(item_id not in seen, "consolidation_item_duplicate")
        seen.add(item_id)
        require(item["dimension"] in DIMENSIONS, "consolidation_dimension")
        string(item["memory"], "consolidation_memory")
        strings(item["support_memory_ids"], "consolidation_support")
    return items


def _changes(changes: Any, before: list[dict], after: list[dict]) -> dict:
    fields = {"added_ids", "updated_ids", "removed_ids", "unchanged_ids", "coverage"}
    require(isinstance(changes, dict) and set(changes) == fields, "consolidation_changes")
    previous, current = {x["id"]: x for x in before}, {x["id"]: x for x in after}
    shared = set(previous) & set(current)
    expected = {
        "added_ids": set(current) - set(previous),
        "removed_ids": set(previous) - set(current),
        "updated_ids": {key for key in shared if previous[key] != current[key]},
        "unchanged_ids": {key for key in shared if previous[key] == current[key]},
    }
    for name, ids in expected.items():
        require(
            set(strings(changes[name], "consolidation_change_ids", empty=True)) == ids,
            "consolidation_changes_mismatch",
        )
    coverage = changes["coverage"]
    require(
        isinstance(coverage, dict)
        and coverage.get("complete") is True
        and isinstance(coverage.get("dimensions"), list)
        and type(coverage.get("model_calls")) is int
        and coverage["model_calls"] >= 0,
        "consolidation_coverage_incomplete",
    )
    encoded(changes)
    return changes


def _evidence(
    db: sqlite3.Connection,
    owner: str,
    namespace: str,
    raw_id: str,
    revision: int,
    batch_id: str = "",
) -> dict:
    raw = db.execute(
        "SELECT r.*,b.status AS batch_status,b.revision AS batch_revision "
        "FROM memory_records r JOIN memory_batches b ON b.id=r.batch_id "
        "AND b.owner=r.owner AND b.namespace=r.namespace "
        "WHERE r.owner=? AND r.namespace=? AND r.id=?",
        (owner, namespace, raw_id),
    ).fetchone()
    require(raw is not None, "raw_memory_unavailable")
    committed = (
        raw["revision"] is not None
        and raw["revision"] <= revision
        and raw["batch_status"] == COMMITTED
        and raw["batch_revision"] == raw["revision"]
    )
    staged = (
        bool(batch_id)
        and raw["batch_id"] == batch_id
        and raw["revision"] is None
        and raw["batch_status"] in (STAGED_STATES)
    )
    require(committed or staged, "raw_memory_revision_unavailable")
    source_ids = strings(json.loads(raw["source_ids"]), "raw_memory_sources")
    times = []
    for source_id in source_ids:
        source = db.execute(
            "SELECT s.time,l.batch_id,b.status,b.revision "
            "FROM memory_sources s JOIN memory_batch_sources l ON l.source_id=s.id "
            "JOIN memory_batches b ON b.id=l.batch_id AND b.owner=s.owner AND b.namespace=s.namespace "
            "WHERE s.owner=? AND s.namespace=? AND s.id=? AND l.batch_id=?",
            (owner, namespace, source_id, raw["batch_id"]),
        ).fetchone()
        require(source is not None, "raw_memory_source_unavailable")
        require(
            (
                source["status"] == COMMITTED
                and source["revision"] is not None
                and source["revision"] <= revision
            )
            or (
                bool(batch_id)
                and source["batch_id"] == batch_id
                and source["status"] in (STAGED_STATES)
            ),
            "raw_memory_source_revision_unavailable",
        )
        times.append(
            {
                "source_id": source_id,
                "time": source["time"] if source["time"] != "" else None,
            }
        )
    return {
        "id": raw["id"],
        "dimension": raw["dimension"],
        "memory": raw["text"],
        "source_ids": source_ids,
        "source_times": times,
    }


def _cleared(db: sqlite3.Connection, owner: str, namespace: str, revision: int) -> bool:
    row = db.execute(
        "SELECT generation FROM memory_generations WHERE owner=? AND namespace=?",
        (owner, namespace),
    ).fetchone()
    return row is not None and revision <= row[0]


def _snapshot(db: sqlite3.Connection, owner: str, namespace: str, revision: int) -> list[dict]:
    if revision == 0 or _cleared(db, owner, namespace, revision):
        return []
    row = db.execute(
        "SELECT items FROM memory_consolidations WHERE owner=? AND namespace=? AND revision=?",
        (owner, namespace, revision),
    ).fetchone()
    require(row is not None, "consolidated_revision_unavailable")
    return _items(json.loads(row[0]))


def consolidated_mode(db: sqlite3.Connection, owner: str, namespace: str) -> bool:
    revision = _revision(db, owner, namespace, None)
    return (
        revision == 0
        or _cleared(db, owner, namespace, revision)
        or db.execute(
            "SELECT 1 FROM memory_consolidations WHERE owner=? AND namespace=? LIMIT 1",
            (owner, namespace),
        ).fetchone()
        is not None
    )


def visible_items(db: sqlite3.Connection, owner: str, namespace: str, revision: int) -> list[dict]:
    visible = []
    for item in _snapshot(db, owner, namespace, revision):
        supports = [
            _evidence(db, owner, namespace, raw_id, revision)
            for raw_id in item["support_memory_ids"]
        ]
        require(
            any(raw["dimension"] == item["dimension"] for raw in supports),
            "consolidation_support_dimension",
        )
        visible.append(item)
    return visible


def _inspect_rows(db: sqlite3.Connection) -> None:
    """Validate additive snapshots without rewriting legacy data or hidden evidence."""
    for row in db.execute("SELECT * FROM memory_consolidations ORDER BY owner,namespace,revision"):
        revision = _revision(db, row["owner"], row["namespace"], row["revision"])
        require(revision > 0, "consolidation_revision")
        batch = db.execute(
            "SELECT status,revision,base_revision FROM memory_batches WHERE id=? AND owner=? AND namespace=?",
            (row["batch_id"], row["owner"], row["namespace"]),
        ).fetchone()
        require(
            batch is not None
            and batch["status"] == COMMITTED
            and batch["revision"] == revision
            and batch["base_revision"] == revision - 1,
            "consolidation_batch_mismatch",
        )
        previous = _snapshot(db, row["owner"], row["namespace"], revision - 1)
        items = _items(json.loads(row["items"]))
        for item in items:
            supports = [
                _evidence(db, row["owner"], row["namespace"], raw_id, revision)
                for raw_id in item["support_memory_ids"]
            ]
            require(
                any(raw["dimension"] == item["dimension"] for raw in supports),
                "consolidation_support_dimension",
            )
        _changes(json.loads(row["changes"]), previous, items)


def inspect_rows(db: sqlite3.Connection) -> None:
    try:
        _inspect_rows(db)
    except (MemoryError, ValueError, TypeError, KeyError) as exc:
        raise RuntimeError("invalid memory consolidation row") from exc


class ConsolidationStore:
    """Mixin owned by MemoryStore; all IO uses its existing connection boundary."""

    path: Path

    def has_consolidation(self, owner: str, namespace: str, revision: int | None = None) -> bool:
        with reader(self.path) as db:
            db.execute("BEGIN")
            revision = _revision(db, owner, namespace, revision)
            if revision == 0 or _cleared(db, owner, namespace, revision):
                return True
            return (
                db.execute(
                    "SELECT 1 FROM memory_consolidations WHERE owner=? AND namespace=? AND revision=?",
                    (owner, namespace, revision),
                ).fetchone()
                is not None
            )

    def is_consolidated(self, owner: str, namespace: str) -> bool:
        with reader(self.path) as db:
            db.execute("BEGIN")
            return consolidated_mode(db, owner, namespace)

    def readable_sources(self, owner, namespace, revision, source_ids, *, users_only=False):
        """Return just the requested evidence linked inside the pinned library."""
        if not source_ids:
            return {}
        with reader(self.path) as db:
            db.execute("BEGIN")
            revision = _revision(db, owner, namespace, revision)
            rows = db.execute(
                "SELECT id,role,text,time FROM memory_sources "
                "WHERE owner=? AND namespace=? "
                + ("AND role='user' " if users_only else "")
                + "AND id IN (SELECT value FROM json_each(?)) "
                "AND id IN (SELECT link.value FROM memory_records r, json_each(r.source_ids) link "
                "WHERE r.owner=? AND r.namespace=? AND r.revision<=?)",
                (owner, namespace, encoded(source_ids), owner, namespace, revision),
            )
            return {row["id"]: dict(row) for row in rows}

    def consolidated(self, owner: str, namespace: str, revision: int | None = None) -> list[dict]:
        with reader(self.path) as db:
            db.execute("BEGIN")
            revision = _revision(db, owner, namespace, revision)
            return visible_items(db, owner, namespace, revision)

    def consolidated_update_times(
        self, owner: str, namespace: str, revision: int | None = None
    ) -> dict[str, str | None]:
        """Date each record by the new source evidence behind its latest update."""
        with reader(self.path) as db:
            db.execute("BEGIN")
            revision = _revision(db, owner, namespace, revision)
            result = {item["id"]: None for item in _snapshot(db, owner, namespace, revision)}
            unresolved = set(result)
            rows = db.execute(
                "SELECT revision,items,changes FROM memory_consolidations "
                "WHERE owner=? AND namespace=? AND revision<=? ORDER BY revision DESC",
                (owner, namespace, revision),
            )
            for row in rows:
                if not unresolved or _cleared(db, owner, namespace, row["revision"]):
                    break
                changes = json.loads(row["changes"])
                changed = unresolved.intersection(changes["added_ids"] + changes["updated_ids"])
                if not changed:
                    continue
                previous = {
                    item["id"]: item
                    for item in _snapshot(db, owner, namespace, row["revision"] - 1)
                }
                for item in json.loads(row["items"]):
                    if item["id"] not in changed:
                        continue
                    old_supports = previous.get(item["id"], {}).get("support_memory_ids", [])
                    added = set(item["support_memory_ids"]) - set(old_supports)
                    if not added:
                        # Rewording or reordering existing evidence does not refresh its date.
                        continue
                    known = []
                    for raw_id in added:
                        evidence = _evidence(db, owner, namespace, raw_id, row["revision"])
                        for source in evidence["source_times"]:
                            value = source["time"]
                            try:
                                parsed = datetime.fromisoformat(value) if value else None
                            except ValueError:
                                parsed = None
                            if parsed is not None and parsed.utcoffset() is not None:
                                known.append(parsed)
                    result[item["id"]] = max(known).astimezone(UTC).isoformat() if known else None
                    # Missing dates on the latest evidence must not inherit an older date.
                    unresolved.remove(item["id"])
            return result

    def consolidation_changes(self, owner: str, namespace: str, batch_id: str) -> dict | None:
        string(owner, "owner_required")
        string(namespace, "namespace_required")
        string(batch_id, "batch_id_required")
        with reader(self.path) as db:
            row = db.execute(
                "SELECT changes FROM memory_consolidations WHERE owner=? AND namespace=? AND batch_id=?",
                (owner, namespace, batch_id),
            ).fetchone()
            return json.loads(row[0]) if row is not None else None

    def session_changes(self, owner: str, namespace: str, session_id: str) -> list[dict]:
        """Read immutable, committed text changes, never the current document projection."""
        string(session_id, "session_required")
        with reader(self.path) as db:
            db.execute("BEGIN")
            rows = db.execute(
                "SELECT c.* FROM memory_consolidations c JOIN memory_batches b "
                "ON b.id=c.batch_id AND b.owner=c.owner AND b.namespace=c.namespace "
                "WHERE c.owner=? AND c.namespace=? AND b.snapshot_id=? AND b.status=? "
                "ORDER BY c.revision",
                (owner, namespace, "session_" + session_id, COMMITTED),
            ).fetchall()
            result = []
            for row in rows:
                if _cleared(db, owner, namespace, row["revision"]):
                    continue
                before = {
                    item["id"]: item
                    for item in _snapshot(db, owner, namespace, row["revision"] - 1)
                }
                changes = json.loads(row["changes"])
                changed = set(changes["added_ids"] + changes["updated_ids"])
                for item in _items(json.loads(row["items"])):
                    if item["id"] not in changed:
                        continue
                    previous = before.get(item["id"])
                    # Additional evidence alone is not a user-visible text modification.
                    if previous is not None and previous["memory"] == item["memory"]:
                        continue
                    result.append(
                        {
                            "id": row["batch_id"] + ":" + item["id"],
                            "dimension": item["dimension"],
                            "content": item["memory"],
                            "previous": previous["memory"] if previous is not None else None,
                            "change": "updated" if previous is not None else "added",
                            "revision": row["revision"],
                            "created_at": row["created_at"],
                        }
                    )
            return result

    def raw_evidence(
        self,
        owner: str,
        namespace: str,
        raw_ids: list[str],
        revision: int | None = None,
        *,
        batch_id: str = "",
    ) -> list[dict]:
        strings(raw_ids, "raw_memory_ids", empty=True)
        with reader(self.path) as db:
            db.execute("BEGIN")
            revision = _revision(db, owner, namespace, revision)
            if batch_id:
                batch = db.execute(
                    "SELECT status,base_revision FROM memory_batches WHERE id=? AND owner=? AND namespace=?",
                    (batch_id, owner, namespace),
                ).fetchone()
                require(
                    batch is not None
                    and batch["status"] in STAGED_STATES
                    and batch["base_revision"] == revision,
                    "raw_memory_batch_unavailable",
                )
            result = []
            for raw_id in raw_ids:
                raw = _evidence(
                    db,
                    owner,
                    namespace,
                    raw_id,
                    revision,
                    batch_id,
                )
                result.append(raw)
            return result

    def commit_consolidation(self, batch: dict, items: list[dict], changes: dict) -> int:
        # Copy JSON inputs before entering the transaction so caller mutation cannot
        # change the validated snapshot while it is being published.
        items, changes = json.loads(encoded(_items(items))), json.loads(encoded(changes))
        owner, namespace = batch["owner"], batch["namespace"]
        with transaction(self.path, immediate=True, private=True) as db:
            stored = db.execute(
                "SELECT * FROM memory_batches WHERE id=? AND owner=? AND namespace=?",
                (batch["id"], owner, namespace),
            ).fetchone()
            require(stored is not None and stored["status"] == RUNNING, "batch_not_running")
            current = _revision(db, owner, namespace, None)
            require(
                stored["base_revision"] == batch["base_revision"] == current,
                "base_revision_changed",
            )
            previous = _snapshot(db, owner, namespace, current)
            _changes(changes, previous, items)
            old_dimensions = {}
            for snapshot in db.execute(
                "SELECT items FROM memory_consolidations WHERE owner=? AND namespace=?",
                (owner, namespace),
            ):
                old_dimensions.update(
                    {x["id"]: x["dimension"] for x in _items(json.loads(snapshot[0]))}
                )
            for item in items:
                require(
                    old_dimensions.get(item["id"], item["dimension"]) == item["dimension"],
                    "consolidation_dimension_changed",
                )
                supports = []
                for raw_id in item["support_memory_ids"]:
                    raw = _evidence(db, owner, namespace, raw_id, current, batch["id"])
                    supports.append(raw)
                require(
                    any(raw["dimension"] == item["dimension"] for raw in supports),
                    "consolidation_support_dimension",
                )
            supported = {key for entry in items for key in entry["support_memory_ids"]}
            required_support = {key for entry in previous for key in entry["support_memory_ids"]}
            unused = []
            for raw in db.execute(
                "SELECT id,dimension,source_ids FROM memory_records WHERE owner=? AND namespace=? AND batch_id=?",
                (owner, namespace, batch["id"]),
            ):
                if (
                    namespace != MEMORY_GLOBAL_NAMESPACE
                    or raw["dimension"] in MEMORY_GLOBAL_DIMENSIONS
                ):
                    required_support.add(raw[0])
                elif raw["id"] not in supported:
                    unused.append(raw)
                _evidence(db, owner, namespace, raw[0], current, batch["id"])
            require(required_support <= supported, "consolidation_support_coverage_incomplete")
            # Candidates are staged for maintenance/retry; only cited cross-dimensional
            # evidence becomes part of the committed global library.
            unused_sources = {sid for raw in unused for sid in json.loads(raw["source_ids"])}
            for raw in unused:
                db.execute(
                    "DELETE FROM memory_records WHERE id=? AND owner=? AND namespace=? AND batch_id=? AND revision IS NULL",
                    (raw["id"], owner, namespace, batch["id"]),
                )
            for source_id in unused_sources:
                db.execute(
                    "DELETE FROM memory_batch_sources WHERE batch_id=? AND source_id=? "
                    "AND NOT EXISTS (SELECT 1 FROM memory_records r,json_each(r.source_ids) s "
                    "WHERE r.owner=? AND r.namespace=? AND r.batch_id=? AND s.value=?)",
                    (batch["id"], source_id, owner, namespace, batch["id"], source_id),
                )
                db.execute(
                    "DELETE FROM memory_sources WHERE id=? AND owner=? AND namespace=? "
                    "AND NOT EXISTS (SELECT 1 FROM memory_batch_sources WHERE source_id=?) "
                    "AND NOT EXISTS (SELECT 1 FROM memory_records r,json_each(r.source_ids) s "
                    "WHERE r.owner=? AND r.namespace=? AND s.value=?)",
                    (source_id, owner, namespace, source_id, owner, namespace, source_id),
                )
            if sorted(items, key=lambda item: item["id"]) == sorted(
                previous, key=lambda item: item["id"]
            ):
                # An unchanged result completes the batch without a new library version.
                db.execute(
                    "UPDATE memory_records SET revision=? WHERE owner=? AND namespace=? AND batch_id=? AND revision IS NULL",
                    (current, owner, namespace, batch["id"]),
                )
                db.execute(
                    "UPDATE memory_batches SET status=?,revision=?,updated_at=? WHERE id=? AND owner=? AND namespace=? AND status=?",
                    (COMMITTED, current, time.time(), batch["id"], owner, namespace, RUNNING),
                )
                return current
            revision = current + 1
            changed = db.execute(
                "UPDATE memory_libraries SET revision=? WHERE owner=? AND namespace=? AND revision=?",
                (revision, owner, namespace, current),
            ).rowcount
            require(changed == 1, "base_revision_changed")
            db.execute(
                "UPDATE memory_records SET revision=? WHERE owner=? AND namespace=? AND batch_id=? AND revision IS NULL",
                (revision, owner, namespace, batch["id"]),
            )
            db.execute(
                "INSERT INTO memory_consolidations(owner,namespace,revision,batch_id,items,changes,created_at) VALUES (?,?,?,?,?,?,?)",
                (
                    owner,
                    namespace,
                    revision,
                    batch["id"],
                    encoded(items),
                    encoded(changes),
                    time.time(),
                ),
            )
            db.execute(
                "UPDATE memory_batches SET status=?,revision=?,updated_at=? WHERE id=? AND owner=? AND namespace=? AND status=?",
                (COMMITTED, revision, time.time(), batch["id"], owner, namespace, RUNNING),
            )
        return revision
