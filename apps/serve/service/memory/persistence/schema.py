"""Read-only startup inspection and additive memory-store schema migration."""

from __future__ import annotations

import json
import sqlite3
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path

from service.memory.domain.model import DIMENSIONS, fingerprint
from service.memory.persistence.consolidation import inspect_rows as inspect_consolidation_rows
from service.memory.persistence.upgrade_dimensions import upgrade as upgrade_dimensions
from service.persistence.project import (
    database_files,
    reader,
    reject_schema_residue,
    sql_tokens,
    table_clauses,
    transaction,
)
from service.persistence.revisions import Migration, Revisions


@dataclass(frozen=True)
class MemorySchema:
    missing_objects: tuple[str, ...]

    @property
    def needs_write(self) -> bool:
        return bool(self.missing_objects)


class SchemaOwner:
    DDL: tuple[str, ...]

    @classmethod
    def _create_schema(cls, db: sqlite3.Connection) -> None:
        for statement in cls.DDL:
            db.execute(statement)

    @classmethod
    def inspect_connection(cls, db: sqlite3.Connection) -> MemorySchema:
        revisions = cls._revisions()
        layout = cls._inspect_structure(db)
        if revisions.inspect(db) == revisions.current:
            return layout
        return MemorySchema((*layout.missing_objects, revisions.table))

    @classmethod
    def _revisions(cls) -> Revisions:
        return Revisions("memory", (Migration(1, 0, cls._upgrade),))

    @classmethod
    def _inspect_structure(cls, db: sqlite3.Connection) -> MemorySchema:
        missing = []
        with closing(sqlite3.connect(":memory:")) as reference:
            cls._create_schema(reference)
            expected = list(
                reference.execute(
                    "SELECT name,type,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'"
                )
            )
            reject_schema_residue(db, tuple(r[0] for r in expected if r[1] == "table"))
            for name, kind, sql in expected:
                actual = db.execute(
                    "SELECT type,sql FROM sqlite_master WHERE name=?", (name,)
                ).fetchone()
                if actual is None:
                    missing.append(name)
                    continue
                if actual[0] != kind:
                    raise RuntimeError("unsupported memory schema object")
                if kind == "index":
                    if sql_tokens(actual[1]) != sql_tokens(sql):
                        raise RuntimeError("unsupported memory index definition")
                    continue
                required, observed = (
                    set(table_clauses(sql, name)),
                    set(table_clauses(actual[1], name)),
                )
                if not required <= observed:
                    raise RuntimeError("unsupported memory table definition")
                owned = {c[0] for c in required}
                for clause in observed - required:
                    if clause[0] in owned or clause[0] in (
                        "constraint",
                        "primary",
                        "unique",
                        "foreign",
                        "check",
                    ):
                        raise RuntimeError("unsupported memory extension constraint")
                for column in db.execute(f"PRAGMA table_info({name})"):
                    if column[1] not in owned and column[3] and column[4] is None:
                        raise RuntimeError("unsupported required memory extension column")
        return MemorySchema(tuple(missing))

    @classmethod
    def inspect_schema(cls, database: Path) -> MemorySchema:
        with database_files(database) as present:
            if not present:
                with closing(sqlite3.connect(":memory:")) as db:
                    return cls.inspect_connection(db)
            with reader(database) as db:
                db.execute("BEGIN")
                return cls.inspect_connection(db)

    @classmethod
    def initialize_schema(cls, db: sqlite3.Connection) -> None:
        cls._revisions().migrate(
            db,
            validate=lambda connection: cls._inspect_structure(connection).needs_write,
            repair=cls._initialize_structure,
        )

    @classmethod
    def _upgrade(cls, db: sqlite3.Connection) -> None:
        cls._initialize_structure(db)
        upgrade_dimensions(db)
        cls.inspect_rows(db)

    @classmethod
    def _initialize_structure(cls, db: sqlite3.Connection) -> None:
        missing = cls._inspect_structure(db).missing_objects
        cls._create_schema(db)
        if "memory_idle_schedule" in missing:
            db.execute(
                "INSERT INTO memory_idle_schedule(session_id,due_at) SELECT session_id,0 FROM memory_session_lifecycle"
            )
        if cls._inspect_structure(db).needs_write:
            raise RuntimeError("memory schema initialization incomplete")

    @classmethod
    def ensure_schema(cls, database: Path) -> None:
        if cls.inspect_schema(database).needs_write:
            with transaction(database, immediate=True, private=True) as db:
                cls.initialize_schema(db)
                cls.inspect_rows(db)
        else:
            with reader(database) as db:
                cls.inspect_rows(db)

    @staticmethod
    def inspect_rows(db: sqlite3.Connection) -> None:
        inspect_consolidation_rows(db)
        for suffix in (
            "libraries",
            "generations",
            "batches",
            "sources",
            "records",
            "overviews",
            "overview_provenance",
            "calls",
        ):
            for raw in db.execute(f"SELECT * FROM memory_{suffix}"):
                row = dict(raw)
                for key in ("id", "owner", "namespace", "snapshot_id", "local_id"):
                    if key in row and (not isinstance(row[key], str) or not row[key].strip()):
                        raise RuntimeError("invalid memory row identity")
                for key in ("revision", "base_revision", "generation"):
                    if (
                        key in row
                        and row[key] is not None
                        and (type(row[key]) is not int or row[key] < 0)
                    ):
                        raise RuntimeError("invalid memory row revision")
                if suffix == "batches" and row["status"] not in (
                    "extracting",
                    "ready",
                    "running",
                    "committed",
                    "failed",
                    "cancelled",
                ):
                    raise RuntimeError("invalid memory batch state")
                if suffix == "sources" and (
                    row["role"] not in ("user", "assistant", "system", "tool")
                    or not isinstance(row["text"], str)
                    or not row["text"].strip()
                ):
                    raise RuntimeError("invalid memory source row")
                if suffix == "records":
                    sources = json.loads(row["source_ids"])
                    if (
                        row["dimension"] not in DIMENSIONS
                        or not isinstance(row["text"], str)
                        or not row["text"].strip()
                        or not isinstance(sources, list)
                        or not sources
                        or any(not isinstance(x, str) or not x for x in sources)
                        or len(set(sources)) != len(sources)
                    ):
                        raise RuntimeError("invalid memory record row")
                    for sid in sources:
                        source = db.execute(
                            "SELECT owner,namespace FROM memory_sources WHERE id=?", (sid,)
                        ).fetchone()
                        if source is None or tuple(source) != (row["owner"], row["namespace"]):
                            raise RuntimeError("invalid memory record source")
                if suffix == "overviews":
                    items = json.loads(row["items"])
                    if not isinstance(items, list):
                        raise RuntimeError("invalid memory overview JSON")
                    for item in items:
                        if (
                            not isinstance(item, dict)
                            or item.get("dimension") not in DIMENSIONS
                            or not isinstance(item.get("text"), str)
                            or not item["text"].strip()
                            or not isinstance(item.get("support_record_ids"), list)
                            or not item["support_record_ids"]
                            or any(
                                not isinstance(x, str) or not x for x in item["support_record_ids"]
                            )
                        ):
                            raise RuntimeError("invalid memory overview row")
                if suffix == "overview_provenance":
                    overview = db.execute(
                        "SELECT items FROM memory_overviews WHERE owner=? AND namespace=? AND revision=?",
                        (row["owner"], row["namespace"], row["revision"]),
                    ).fetchone()
                    if (
                        not isinstance(row["generation_key"], str)
                        or len(row["generation_key"]) != 64
                        or overview is None
                        or row["items_hash"] != fingerprint(json.loads(overview[0]))
                    ):
                        raise RuntimeError("invalid memory overview provenance")
                if suffix == "calls":
                    if not isinstance(json.loads(row["request"]), dict) or (
                        row["result"] is not None
                        and not isinstance(json.loads(row["result"]), dict)
                    ):
                        raise RuntimeError("invalid memory call JSON")
        invalid = db.execute(
            "SELECT 1 FROM memory_batch_sources l LEFT JOIN memory_sources s ON s.id=l.source_id LEFT JOIN memory_batches b ON b.id=l.batch_id WHERE s.id IS NULL OR b.id IS NULL OR s.owner != b.owner OR s.namespace != b.namespace LIMIT 1"
        ).fetchone()
        if invalid:
            raise RuntimeError("invalid memory batch source association")
        for table in ("sources", "records"):
            invalid = db.execute(
                f"SELECT 1 FROM memory_{table} AS child LEFT JOIN memory_batches AS parent ON parent.id=child.batch_id WHERE parent.id IS NULL OR child.owner != parent.owner OR child.namespace != parent.namespace LIMIT 1"
            ).fetchone()
            if invalid:
                raise RuntimeError("invalid memory parent relationship")
