"""Durable session bindings and import lifecycle, separate from semantic records."""

from __future__ import annotations

import json
import sqlite3
import time
import uuid
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from service.memory.domain.model import COUNTING
from service.memory.persistence.versions import MemoryVersions
from service.persistence.project import (
    database_files,
    reader,
    reject_schema_residue,
    table_clauses,
    transaction,
)

MEMORY_BINDINGS_TABLE = "memory_session_bindings"
MEMORY_GLOBAL_BINDINGS_TABLE = "memory_global_session_bindings"
MEMORY_JOBS_TABLE = "memory_import_jobs"
MEMORY_BUDGET_TABLE = "memory_turn_budgets"
MEMORY_RECEIPTS_TABLE = "memory_tool_receipts"
MEMORY_COUNTING_TABLE = "memory_session_counting"
INFLIGHT_JOB_STATES = ("queued", "running")
UPDATE_INTERRUPTED = "update_interrupted"


@dataclass(frozen=True)
class MemoryBindingSchema:
    missing_tables: tuple[str, ...]

    @property
    def needs_write(self) -> bool:
        return bool(self.missing_tables)


class MemoryBindings:
    def __init__(self, database: Path) -> None:
        self.database = database

    @staticmethod
    def _create_tables(db: sqlite3.Connection) -> None:
        for table in (MEMORY_BINDINGS_TABLE, MEMORY_GLOBAL_BINDINGS_TABLE):
            db.execute(
                f"CREATE TABLE IF NOT EXISTS {table} ("
                "session_id TEXT PRIMARY KEY, owner TEXT NOT NULL, namespace TEXT NOT NULL, "
                "revision INTEGER NOT NULL, overview_units INTEGER NOT NULL, created_at REAL NOT NULL)"
            )
        db.execute(
            f"CREATE TABLE IF NOT EXISTS {MEMORY_JOBS_TABLE} ("
            "job_id TEXT PRIMARY KEY, owner TEXT NOT NULL, namespace TEXT NOT NULL, "
            "state TEXT NOT NULL, input_json TEXT NOT NULL, result_json TEXT, error TEXT, "
            "created_at REAL NOT NULL, finished_at REAL)"
        )
        db.execute(
            f"CREATE TABLE IF NOT EXISTS {MEMORY_BUDGET_TABLE} ("
            "session_id TEXT NOT NULL, turn_id TEXT NOT NULL, calls INTEGER NOT NULL, "
            "units INTEGER NOT NULL, PRIMARY KEY(session_id,turn_id))"
        )
        db.execute(
            f"CREATE TABLE IF NOT EXISTS {MEMORY_RECEIPTS_TABLE} ("
            "session_id TEXT NOT NULL, turn_id TEXT NOT NULL, request_id TEXT NOT NULL, "
            "fingerprint TEXT NOT NULL, result_json TEXT NOT NULL, "
            "PRIMARY KEY(session_id,turn_id,request_id))"
        )

        db.execute(
            f"CREATE TABLE IF NOT EXISTS {MEMORY_COUNTING_TABLE} ("
            "session_id TEXT PRIMARY KEY, counting TEXT NOT NULL)"
        )

    @classmethod
    def inspect_connection(cls, connection: sqlite3.Connection) -> MemoryBindingSchema:
        tables = (
            MEMORY_BINDINGS_TABLE,
            MEMORY_GLOBAL_BINDINGS_TABLE,
            MEMORY_JOBS_TABLE,
            MEMORY_BUDGET_TABLE,
            MEMORY_RECEIPTS_TABLE,
            MEMORY_COUNTING_TABLE,
        )
        reject_schema_residue(connection, tables)
        missing = []
        with closing(sqlite3.connect(":memory:")) as reference:
            cls._create_tables(reference)
            for table in tables:
                actual = connection.execute(
                    "SELECT type,sql FROM sqlite_master WHERE name=?", (table,)
                ).fetchone()
                if actual is None:
                    missing.append(table)
                    continue
                expected = reference.execute(
                    "SELECT sql FROM sqlite_master WHERE name=?", (table,)
                ).fetchone()[0]
                try:
                    valid = actual[0] == "table" and table_clauses(
                        actual[1], table
                    ) == table_clauses(expected, table)
                except ValueError as error:
                    raise RuntimeError("unsupported memory binding table definition") from error
                if not valid:
                    raise RuntimeError("unsupported memory binding table definition")
        return MemoryBindingSchema(tuple(missing))

    @classmethod
    def inspect_schema(cls, database: Path) -> MemoryBindingSchema:
        with database_files(database) as present:
            if not present:
                with closing(sqlite3.connect(":memory:")) as connection:
                    return cls.inspect_connection(connection)
            with reader(database) as connection:
                connection.execute("BEGIN")
                return cls.inspect_connection(connection)

    @classmethod
    def initialize_schema(cls, connection: sqlite3.Connection) -> None:
        if cls.inspect_connection(connection).needs_write:
            cls._create_tables(connection)
        if cls.inspect_connection(connection).needs_write:
            raise RuntimeError("memory binding initialization did not converge")

    @staticmethod
    def inspect_rows(connection: sqlite3.Connection) -> None:
        for row in connection.execute(
            f"SELECT * FROM {MEMORY_BINDINGS_TABLE} UNION ALL SELECT * FROM {MEMORY_GLOBAL_BINDINGS_TABLE}"
        ):
            if (
                not row["session_id"]
                or not row["owner"]
                or not row["namespace"]
                or row["revision"] < 0
                or row["overview_units"] < 0
            ):
                raise RuntimeError("invalid memory binding row")
        for row in connection.execute(f"SELECT * FROM {MEMORY_COUNTING_TABLE}"):
            bound = connection.execute(
                f"SELECT 1 FROM {MEMORY_BINDINGS_TABLE} WHERE session_id=? UNION ALL "
                f"SELECT 1 FROM {MEMORY_GLOBAL_BINDINGS_TABLE} WHERE session_id=?",
                (row["session_id"], row["session_id"]),
            ).fetchone()
            if not bound or row["counting"] != COUNTING:
                raise RuntimeError("invalid memory counting contract")
        for row in connection.execute(f"SELECT * FROM {MEMORY_JOBS_TABLE}"):
            if (
                not row["job_id"]
                or not row["owner"]
                or not row["namespace"]
                or row["state"]
                not in (*INFLIGHT_JOB_STATES, "completed", "partial", "failed", "interrupted")
            ):
                raise RuntimeError("invalid memory import row")
            if not isinstance(json.loads(row["input_json"]), dict):
                raise RuntimeError("invalid memory import payload")
            if row["result_json"] is not None:
                json.loads(row["result_json"])
        for row in connection.execute(f"SELECT * FROM {MEMORY_BUDGET_TABLE}"):
            if not row["session_id"] or not row["turn_id"] or row["calls"] < 0 or row["units"] < 0:
                raise RuntimeError("invalid memory budget row")
        for row in connection.execute(f"SELECT * FROM {MEMORY_RECEIPTS_TABLE}"):
            if (
                not row["session_id"]
                or not row["turn_id"]
                or not row["request_id"]
                or not row["fingerprint"]
            ):
                raise RuntimeError("invalid memory read receipt")
            json.loads(row["result_json"])

    def initialize(self) -> None:
        self.inspect_schema(self.database)
        with transaction(self.database, immediate=True, private=True) as db:
            self.initialize_schema(db)

    def replace_scopes(
        self, session_id: str, owner: str, scopes: dict, *, wake_idle: bool = False
    ) -> None:
        """Publish both switches and pinned revisions together, including when disabling one."""
        with transaction(self.database, immediate=True, private=True) as db:
            self.replace_scopes_in(db, session_id, owner, scopes)
            if wake_idle:
                MemoryVersions.wake_in(db, session_id)

    @staticmethod
    def replace_scopes_in(db, session_id, owner, scopes):
        tables = {"project": MEMORY_BINDINGS_TABLE, "global": MEMORY_GLOBAL_BINDINGS_TABLE}
        changed = False
        for name, table in tables.items():
            previous = db.execute(
                f"SELECT owner,namespace,revision,overview_units FROM {table} WHERE session_id=?",
                (session_id,),
            ).fetchone()
            if previous and previous["owner"] != owner:
                raise ValueError("memory_owner_mismatch")
            entry = scopes.get(name)
            if entry is None:
                if previous:
                    db.execute(f"DELETE FROM {table} WHERE session_id=?", (session_id,))
                    changed = True
            elif previous is None or tuple(previous) != (owner, *entry):
                db.execute(
                    f"INSERT INTO {table} VALUES(?,?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET "
                    "namespace=excluded.namespace,revision=excluded.revision,overview_units=excluded.overview_units",
                    (session_id, owner, *entry, time.time()),
                )
                changed = changed or previous is None or previous["namespace"] != entry[0]
        if changed:
            db.execute(f"DELETE FROM {MEMORY_BUDGET_TABLE} WHERE session_id=?", (session_id,))
            db.execute(f"DELETE FROM {MEMORY_RECEIPTS_TABLE} WHERE session_id=?", (session_id,))
        if scopes:
            db.execute(
                f"INSERT OR REPLACE INTO {MEMORY_COUNTING_TABLE} VALUES(?,?)",
                (session_id, COUNTING),
            )
        else:
            db.execute(f"DELETE FROM {MEMORY_COUNTING_TABLE} WHERE session_id=?", (session_id,))

    def bind(
        self, session_id: str, owner: str, namespace: str, revision: int, overview_units: int
    ) -> None:
        self.replace_scopes(session_id, owner, {"project": (namespace, revision, overview_units)})

    def get_scopes(self, session_id: str) -> dict:
        with reader(self.database) as db:
            tables = {"project": MEMORY_BINDINGS_TABLE, "global": MEMORY_GLOBAL_BINDINGS_TABLE}
            db.execute("BEGIN")
            contract = db.execute(
                f"SELECT counting FROM {MEMORY_COUNTING_TABLE} WHERE session_id=?", (session_id,)
            ).fetchone()
            bindings = {}
            for name, table in tables.items():
                row = db.execute(
                    f"SELECT * FROM {table} WHERE session_id=?", (session_id,)
                ).fetchone()
                if row:
                    bindings[name] = {
                        **dict(row),
                        "counting": contract["counting"] if contract else "",
                    }
            return bindings

    def get(self, session_id: str) -> dict[str, Any] | None:
        return self.get_scopes(session_id).get("project")

    def unbind(self, session_id: str) -> None:
        scopes = self.get_scopes(session_id)
        if scopes:
            self.replace_scopes(session_id, next(iter(scopes.values()))["owner"], {})

    def session_jobs(self, owner: str, namespace: str, session_id: str) -> list[dict]:
        with reader(self.database) as db:
            rows = db.execute(
                f"SELECT * FROM {MEMORY_JOBS_TABLE} WHERE owner=? AND namespace=? ORDER BY created_at DESC",
                (owner, namespace),
            ).fetchall()
        results = []
        for row in rows:
            payload = json.loads(row["input_json"])
            if payload.get("session_id") == session_id:
                results.append({**dict(row), "input": payload})
        return results

    def claim_session_job(self, owner: str, namespace: str, payload: dict) -> tuple[str, bool]:
        with transaction(self.database, immediate=True, private=True) as db:
            rows = db.execute(
                f"SELECT job_id,state,input_json FROM {MEMORY_JOBS_TABLE} WHERE owner=? AND namespace=? ORDER BY created_at DESC",
                (owner, namespace),
            ).fetchall()
            for row in rows:
                prior = json.loads(row["input_json"])
                if prior.get("logical_key", prior.get("idempotency_key")) != payload["logical_key"]:
                    continue
                if row["state"] in INFLIGHT_JOB_STATES or (
                    row["state"] == "completed"
                    and prior.get("overview_policy_hash") == payload.get("overview_policy_hash")
                ):
                    return row["job_id"], False
                # An explicit click retries a failed stage or refreshes a changed
                # overview policy. Preserve the previous batch and every receipt;
                # completed extraction and maintenance are not run again.
                payload["retry_of"] = row["job_id"]
                payload["retry_key"] = prior["idempotency_key"]
                payload["idempotency_key"] += ":" + row["job_id"]
                break
            job_id = uuid.uuid4().hex
            db.execute(
                f"INSERT INTO {MEMORY_JOBS_TABLE} VALUES(?,?,?,?,?,?,?,?,?)",
                (
                    job_id,
                    owner,
                    namespace,
                    "queued",
                    json.dumps(payload, ensure_ascii=False),
                    None,
                    None,
                    time.time(),
                    None,
                ),
            )
            return job_id, True

    def create_job(self, owner: str, namespace: str, payload: dict[str, Any]) -> str:
        job_id = uuid.uuid4().hex
        with transaction(self.database, immediate=True, private=True) as db:
            db.execute(
                f"INSERT INTO {MEMORY_JOBS_TABLE} VALUES(?,?,?,?,?,?,?,?,?)",
                (
                    job_id,
                    owner,
                    namespace,
                    "queued",
                    json.dumps(payload, ensure_ascii=False),
                    None,
                    None,
                    time.time(),
                    None,
                ),
            )
        return job_id

    def update_job(
        self,
        job_id: str,
        state: str,
        result: dict[str, Any] | None = None,
        error: str | None = None,
    ) -> None:
        with transaction(self.database, immediate=True, private=True) as db:
            db.execute(
                f"UPDATE {MEMORY_JOBS_TABLE} SET state=?, result_json=?, error=?, finished_at=? WHERE job_id=?",
                (
                    state,
                    json.dumps(result, ensure_ascii=False) if result is not None else None,
                    error,
                    None if state in INFLIGHT_JOB_STATES else time.time(),
                    job_id,
                ),
            )

    def interrupt_for_update(self, job_id: str) -> None:
        with transaction(self.database, immediate=True, private=True) as db:
            row = db.execute(
                f"UPDATE {MEMORY_JOBS_TABLE} SET state='interrupted', result_json=NULL, "
                "error=?, finished_at=? WHERE job_id=? AND state IN ('queued','running') "
                "RETURNING owner,input_json",
                (UPDATE_INTERRUPTED, time.time(), job_id),
            ).fetchone()
            if row is None:
                return
            payload = json.loads(row["input_json"])
            # Stopping the daily scan leaves its existing day checkpoint pending.
            if payload.get("reflection_day"):
                return
            sid = payload["session_id"]
            MemoryVersions.register_in(db, sid, row["owner"])
            db.execute("INSERT OR IGNORE INTO memory_update_resumptions VALUES (?)", (sid,))

    def job(self, owner: str, namespace: str, job_id: str) -> dict[str, Any] | None:
        with reader(self.database) as db:
            row = db.execute(
                f"SELECT job_id,state,result_json,error,created_at,finished_at FROM {MEMORY_JOBS_TABLE} "
                "WHERE job_id=? AND owner=? AND namespace=?",
                (job_id, owner, namespace),
            ).fetchone()
        if row is None:
            return None
        result = dict(row)
        result["result"] = json.loads(result.pop("result_json") or "null")
        return result

    def recover(self) -> None:
        with transaction(self.database, immediate=True, private=True) as db:
            db.execute(
                f"UPDATE {MEMORY_JOBS_TABLE} SET state='interrupted',error='process_interrupted',"
                "finished_at=? WHERE state IN ('queued','running')",
                (time.time(),),
            )

    def budget(self, session_id: str, turn_id: str, initial_units: int) -> dict[str, int]:
        """Storage uses legacy units columns; callers must validate the session contract."""
        with reader(self.database) as db:
            row = db.execute(
                f"SELECT calls,units FROM {MEMORY_BUDGET_TABLE} WHERE session_id=? AND turn_id=?",
                (session_id, turn_id),
            ).fetchone()
        return dict(row) if row is not None else {"calls": 0, "units": initial_units}

    def charge(
        self,
        session_id: str,
        turn_id: str,
        *,
        initial_units: int,
        units: int,
        increment: bool = True,
    ) -> dict[str, int]:
        """Atomically accumulate observational usage without imposing a turn quota."""
        if units < 0 or initial_units < 0:
            raise ValueError("memory_usage_negative")
        with transaction(self.database, immediate=True, private=True) as db:
            row = db.execute(
                f"SELECT calls,units FROM {MEMORY_BUDGET_TABLE} WHERE session_id=? AND turn_id=?",
                (session_id, turn_id),
            ).fetchone()
            calls, used = (row["calls"], row["units"]) if row else (0, initial_units)
            current = {"calls": calls + int(increment), "units": used + units}
            db.execute(
                f"INSERT INTO {MEMORY_BUDGET_TABLE} VALUES(?,?,?,?) "
                "ON CONFLICT(session_id,turn_id) DO UPDATE SET calls=excluded.calls,units=excluded.units",
                (session_id, turn_id, current["calls"], current["units"]),
            )
        return current

    def seen(self, session_id: str, turn_id: str, fingerprint: str) -> bool:
        with reader(self.database) as db:
            return (
                db.execute(
                    f"SELECT 1 FROM {MEMORY_RECEIPTS_TABLE} WHERE session_id=? AND turn_id=? AND request_id=?",
                    (session_id, turn_id, fingerprint),
                ).fetchone()
                is not None
            )

    def mark_seen(self, session_id: str, turn_id: str, fingerprint: str) -> None:
        with transaction(self.database, immediate=True, private=True) as db:
            db.execute(
                f"INSERT OR IGNORE INTO {MEMORY_RECEIPTS_TABLE} VALUES(?,?,?,?,?)",
                (session_id, turn_id, fingerprint, fingerprint, "{}"),
            )
