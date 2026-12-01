from __future__ import annotations

import math
import sqlite3
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

from service.identity.utils import LOCAL_USER_ID
from service.paths import PROJECT_DB_RELATIVE
from service.persistence.project import reader, transaction
from service.platform.content import ContentPort
from service.scheduling.model import MISFIRE_SECONDS, NO_NEXT_RUN, RunFailure, RunState, Schedule

TASK_TABLE = "scheduled_tasks"
RUN_TABLE = "scheduled_runs"
MIGRATIONS_TABLE = "scheduled_migrations"
LOCAL_OWNERSHIP_MIGRATION = "local_ownership"
HISTORY_LIMIT = 200
SINGLE_RUN_INDEX = "scheduled_single_run"


class ScheduleConflict(ValueError):
    pass


def _local_ownership_migrated(connection: sqlite3.Connection) -> bool:
    return (
        connection.execute(
            f"SELECT 1 FROM {MIGRATIONS_TABLE} WHERE name=?", (LOCAL_OWNERSHIP_MIGRATION,)
        ).fetchone()
        is not None
    )


class ScheduleStore:
    def __init__(self, content: ContentPort, model_selectable: Callable[[str, str], bool]) -> None:
        self.content = content
        self._model_selectable = model_selectable
        self.on_change: Callable[[str], None] | None = None

    def model_available(self, schedule: Schedule, actor: str) -> bool:
        return schedule.execution is not None and self._model_selectable(
            schedule.execution.model_key, actor
        )

    def database(self, project_id: str):
        database = self.content.resolve(project_id, PROJECT_DB_RELATIVE)
        with transaction(database, immediate=True) as connection:
            connection.execute(f"""CREATE TABLE IF NOT EXISTS {TASK_TABLE} (
                id TEXT PRIMARY KEY, owner TEXT NOT NULL, actor TEXT NOT NULL,
                body TEXT NOT NULL, enabled INTEGER NOT NULL, next_at REAL NOT NULL,
                revision INTEGER NOT NULL, created_at REAL NOT NULL
            )""")
            connection.execute(f"""CREATE TABLE IF NOT EXISTS {RUN_TABLE} (
                id TEXT PRIMARY KEY, task_id TEXT NOT NULL, owner TEXT NOT NULL,
                name TEXT NOT NULL, started_at REAL NOT NULL, finished_at REAL,
                status TEXT NOT NULL, session_id TEXT, error TEXT, error_detail TEXT
            )""")
            columns = connection.execute(f"PRAGMA table_info({RUN_TABLE})")
            if "error_detail" not in {row["name"] for row in columns}:
                connection.execute(f"ALTER TABLE {RUN_TABLE} ADD COLUMN error_detail TEXT")
            connection.execute(f"DROP INDEX IF EXISTS {SINGLE_RUN_INDEX}")
            connection.execute(
                f"CREATE INDEX IF NOT EXISTS scheduled_history_order "
                f"ON {RUN_TABLE}(owner, started_at DESC, id DESC)"
            )
            connection.execute(
                f"CREATE TABLE IF NOT EXISTS {MIGRATIONS_TABLE} (name TEXT PRIMARY KEY)"
            )
            if not _local_ownership_migrated(connection):
                for table in (TASK_TABLE, RUN_TABLE):
                    connection.execute(
                        f"UPDATE {table} SET owner=? WHERE owner<>?", (LOCAL_USER_ID, LOCAL_USER_ID)
                    )
                connection.execute(
                    f"INSERT INTO {MIGRATIONS_TABLE} (name) VALUES (?)", (LOCAL_OWNERSHIP_MIGRATION,)
                )
        return database

    @contextmanager
    def _reader(self, project_id: str) -> Iterator[sqlite3.Connection | None]:
        database = self.content.resolve(project_id, PROJECT_DB_RELATIVE, read_only=True)
        if not Path(database).is_file():
            yield None
            return
        with reader(database) as connection:
            tables = {
                row["name"]
                for row in connection.execute(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name IN (?, ?)",
                    (TASK_TABLE, MIGRATIONS_TABLE),
                )
            }
            if TASK_TABLE not in tables:
                yield None
                return
            if MIGRATIONS_TABLE in tables and _local_ownership_migrated(connection):
                yield connection
                return
        # Close the read connection before migrating an existing schedule database.
        with reader(self.database(project_id)) as connection:
            yield connection

    def exists(self, project_id: str) -> bool:
        with self._reader(project_id) as connection:
            return connection is not None

    def next_deadline(self, project_id: str) -> float | None:
        with self._reader(project_id) as connection:
            if connection is None:
                return None
            return connection.execute(
                f"SELECT MIN(next_at) FROM {TASK_TABLE} WHERE enabled=1"
            ).fetchone()[0]

    @staticmethod
    def task(row) -> dict:
        body = Schedule.model_validate_json(row["body"]).model_dump(mode="json")
        if body.get("execution") is None:
            body.pop("execution", None)
        return {
            **body,
            **{key: row[key] for key in ("id", "revision", "next_at", "created_at")},
            "enabled": bool(row["enabled"]),
        }

    def list(self, project_id: str, owner: str) -> dict:
        with transaction(self.database(project_id)) as connection:
            tasks = connection.execute(
                f"SELECT * FROM {TASK_TABLE} WHERE owner=? ORDER BY created_at DESC", (owner,)
            ).fetchall()
            runs = connection.execute(
                f"SELECT * FROM {RUN_TABLE} WHERE owner=? ORDER BY started_at DESC LIMIT ?",
                (owner, HISTORY_LIMIT),
            ).fetchall()
        return {"tasks": [self.task(row) for row in tasks], "runs": [dict(row) for row in runs]}

    def history(
        self,
        project_id: str,
        owner: str,
        task_id: str | None,
        status: RunState | None,
        before: tuple[float, str] | None,
        limit: int,
    ) -> list[dict]:
        conditions = ["owner=?"]
        values: list[str | float] = [owner]
        if before:
            conditions.append("(started_at, id) < (?, ?)")
            values.extend(before)
        if task_id is not None:
            conditions.append("task_id=?")
            values.append(task_id)
        if status == RunState.FAILED:
            conditions.append("status IN (?,?)")
            values.extend([RunState.FAILED, RunState.MISSED])
        elif status:
            conditions.append("status=?")
            values.append(status)
        with self._reader(project_id) as connection:
            if connection is None:
                return []
            rows = connection.execute(
                f"SELECT * FROM {RUN_TABLE} WHERE {' AND '.join(conditions)} "
                "ORDER BY started_at DESC, id DESC LIMIT ?",
                (*values, limit),
            )
            return [dict(row) for row in rows]

    def history_tasks(self, project_id: str, owner: str) -> list[dict]:
        with self._reader(project_id) as connection:
            if connection is None:
                return []
            rows = connection.execute(
                f"SELECT task_id, name, MAX(started_at) AS latest FROM {RUN_TABLE} "
                "WHERE owner=? GROUP BY task_id ORDER BY latest DESC, task_id",
                (owner,),
            )
            return [{"task_id": row["task_id"], "name": row["name"]} for row in rows]

    def starts_for_sessions(
        self, project_id: str, owner: str, session_ids: tuple[str, ...]
    ) -> dict[str, float]:
        if not session_ids:
            return {}
        with self._reader(project_id) as connection:
            if connection is None:
                return {}
            placeholders = ",".join("?" for _ in session_ids)
            rows = connection.execute(
                f"SELECT session_id, started_at FROM {RUN_TABLE} "
                f"WHERE owner=? AND session_id IN ({placeholders})",
                (owner, *session_ids),
            )
            return {row["session_id"]: row["started_at"] for row in rows}

    def groups(self, project_id: str, owner: str) -> list[dict]:
        if not self.exists(project_id):
            return []
        with transaction(self.database(project_id)) as connection:
            tasks = connection.execute(
                f"SELECT * FROM {TASK_TABLE} WHERE owner=?", (owner,)
            ).fetchall()
            runs = connection.execute(
                f"SELECT task_id, name, session_id FROM {RUN_TABLE} WHERE owner=? AND session_id IS NOT NULL ORDER BY started_at DESC, id DESC",
                (owner,),
            ).fetchall()
        names = {row["id"]: self.task(row)["name"] for row in tasks}
        groups: dict[str, dict] = {}
        for row in runs:
            identity = row["task_id"]
            group = groups.setdefault(
                identity,
                {
                    "id": identity,
                    "title": names.get(identity, row["name"]),
                    "entrySessionId": row["session_id"],
                    "sessionIds": [],
                },
            )
            if row["session_id"] not in group["sessionIds"]:
                group["sessionIds"].append(row["session_id"])
        return list(groups.values())

    def conversation(self, project_id: str, identity: str, owner: str) -> dict:
        with transaction(self.database(project_id)) as connection:
            task = connection.execute(
                f"SELECT * FROM {TASK_TABLE} WHERE id=? AND owner=?", (identity, owner)
            ).fetchone()
            runs = connection.execute(
                f"SELECT * FROM {RUN_TABLE} WHERE task_id=? AND owner=? ORDER BY started_at DESC, id DESC",
                (identity, owner),
            ).fetchall()
        if task is None and not runs:
            raise ScheduleConflict("schedule_not_found")
        session_id = next((row["session_id"] for row in runs if row["session_id"]), None)
        return {
            "task": self.task(task) if task else None,
            "runs": [dict(row) for row in runs],
            "session_id": session_id,
        }

    def get(self, project_id: str, identity: str, owner: str) -> dict:
        with transaction(self.database(project_id)) as connection:
            row = connection.execute(
                f"SELECT * FROM {TASK_TABLE} WHERE id=? AND owner=?", (identity, owner)
            ).fetchone()
        if row is None:
            raise ScheduleConflict("schedule_not_found")
        return self.task(row)

    def has_run(self, project_id: str, identity: str, owner: str, run_id: str) -> bool:
        with transaction(self.database(project_id)) as connection:
            return (
                connection.execute(
                    f"SELECT 1 FROM {RUN_TABLE} WHERE id=? AND task_id=? AND owner=?",
                    (run_id, identity, owner),
                ).fetchone()
                is not None
            )

    def save(
        self,
        project_id: str,
        identity: str,
        owner: str,
        actor: str,
        schedule: Schedule,
        revision: int | None,
        enabled: bool,
    ) -> dict:
        now = time.time()
        body = schedule.model_dump_json()
        with transaction(self.database(project_id), immediate=True) as connection:
            row = connection.execute(
                f"SELECT * FROM {TASK_TABLE} WHERE id=?", (identity,)
            ).fetchone()
            if row is not None:
                if row["owner"] != owner:
                    raise ScheduleConflict("schedule_conflict")
                unchanged = Schedule.model_validate_json(row["body"]) == schedule
                if revision is None and unchanged:
                    return self.task(row)
                if revision != row["revision"]:
                    raise ScheduleConflict("schedule_conflict")
                if (enabled or not unchanged) and not self.model_available(schedule, actor):
                    raise ValueError(RunFailure.MODEL)
                next_at = schedule.next_after(now)
                if enabled and next_at == NO_NEXT_RUN:
                    raise ValueError("schedule_time_unavailable")
                connection.execute(
                    f"UPDATE {TASK_TABLE} SET body=?, actor=?, enabled=?, next_at=?, revision=revision+1 WHERE id=?",
                    (body, actor, enabled, next_at, identity),
                )
            else:
                if revision is not None:
                    raise ScheduleConflict("schedule_not_found")
                if not self.model_available(schedule, actor):
                    raise ValueError(RunFailure.MODEL)
                next_at = schedule.next_after(now)
                if next_at == NO_NEXT_RUN:
                    raise ValueError("schedule_time_unavailable")
                connection.execute(
                    f"INSERT INTO {TASK_TABLE} VALUES (?,?,?,?,?,?,?,?)",
                    (identity, owner, actor, body, enabled, next_at, 1, now),
                )
            result = connection.execute(
                f"SELECT * FROM {TASK_TABLE} WHERE id=?", (identity,)
            ).fetchone()
        if changed := self.on_change:
            changed(project_id)
        return self.task(result)

    def delete(self, project_id: str, identity: str, owner: str, revision: int) -> None:
        with transaction(self.database(project_id), immediate=True) as connection:
            if connection.execute(
                f"SELECT 1 FROM {RUN_TABLE} WHERE task_id=? AND status=?",
                (identity, RunState.RUNNING),
            ).fetchone():
                raise ScheduleConflict("schedule_running")
            cursor = connection.execute(
                f"DELETE FROM {TASK_TABLE} WHERE id=? AND owner=? AND revision=?",
                (identity, owner, revision),
            )
            if not cursor.rowcount:
                raise ScheduleConflict("schedule_conflict")

        if changed := self.on_change:
            changed(project_id)

    def claim(
        self,
        project_id: str,
        identity: str,
        *,
        owner: str | None = None,
        now: float | None = None,
        revision: int | None = None,
        run_id: str | None = None,
    ) -> dict | None:
        now = time.time() if now is None else now
        with transaction(self.database(project_id), immediate=True) as connection:
            if (
                run_id is not None
                and connection.execute(
                    f"SELECT 1 FROM {RUN_TABLE} WHERE id=? AND task_id=? AND owner=?",
                    (run_id, identity, owner),
                ).fetchone()
            ):
                return None
            row = connection.execute(
                f"SELECT * FROM {TASK_TABLE} WHERE id=?", (identity,)
            ).fetchone()
            if row is None and owner is None:
                return None
            if row is None or (owner is not None and owner != row["owner"]):
                raise ScheduleConflict("schedule_not_found")
            if revision is not None and revision != row["revision"]:
                raise ScheduleConflict("schedule_conflict")
            manual = owner is not None
            if not manual and (not row["enabled"] or row["next_at"] > now):
                return None
            if (
                manual
                and connection.execute(
                    f"SELECT 1 FROM {RUN_TABLE} WHERE task_id=? AND status=?",
                    (identity, RunState.RUNNING),
                ).fetchone()
            ):
                raise ScheduleConflict("schedule_running")
            return self._record(connection, row, project_id, manual=manual, now=now, run_id=run_id)

    def _record(
        self,
        connection: sqlite3.Connection,
        row: sqlite3.Row,
        project_id: str,
        *,
        manual: bool,
        now: float,
        offline_before: float | None = None,
        run_id: str | None = None,
    ) -> dict:
        schedule = Schedule.model_validate_json(row["body"])
        missed = (
            offline_before - row["next_at"] >= MISFIRE_SECONDS
            if offline_before is not None
            else not manual and now - row["next_at"] > MISFIRE_SECONDS
        )
        status = RunState.MISSED if missed else RunState.RUNNING
        run_id = run_id or str(uuid4())
        connection.execute(
            f"INSERT INTO {RUN_TABLE} "
            "(id, task_id, owner, name, started_at, finished_at, status, session_id, error) "
            "VALUES (?,?,?,?,?,?,?,?,?)",
            (
                run_id,
                row["id"],
                row["owner"],
                schedule.name,
                now,
                now if missed else None,
                status,
                None,
                (
                    (RunFailure.OFFLINE if offline_before is not None else RunFailure.MISSED)
                    if missed
                    else None
                ),
            ),
        )
        if not manual:
            next_at = schedule.next_after(
                math.nextafter(offline_before, -math.inf) if offline_before is not None else now,
                anchor=row["next_at"],
            )
            enabled = next_at != NO_NEXT_RUN
            connection.execute(
                f"UPDATE {TASK_TABLE} SET next_at=?, enabled=?, revision=revision+? WHERE id=?",
                (next_at, enabled, int(not enabled), row["id"]),
            )
        return {
            "run_id": run_id,
            "project_id": project_id,
            "owner": row["owner"],
            "actor": row["actor"],
            "schedule": schedule,
            "status": status,
        }

    def due(self, project_id: str, now: float) -> list[str]:
        with self._reader(project_id) as connection:
            if connection is None:
                return []
            return [
                row["id"]
                for row in connection.execute(
                    f"SELECT id FROM {TASK_TABLE} WHERE enabled=1 AND next_at<=?", (now,)
                )
            ]

    def attach(self, project_id: str, run_id: str, session_id: str) -> None:
        with transaction(self.database(project_id)) as connection:
            connection.execute(
                f"UPDATE {RUN_TABLE} SET session_id=? WHERE id=?", (session_id, run_id)
            )

    def finish(
        self,
        project_id: str,
        run_id: str,
        status: RunState,
        error: str | None = None,
        detail: str | None = None,
    ) -> None:
        with transaction(self.database(project_id)) as connection:
            connection.execute(
                f"UPDATE {RUN_TABLE} SET status=?, error=?, error_detail=?, finished_at=? WHERE id=?",
                (status, error, detail, time.time(), run_id),
            )

    def recover(self, project_id: str, *, before: float | None = None) -> list[dict]:
        if not self.exists(project_id):
            return []
        now = time.time()
        cutoff = now if before is None else before
        with transaction(self.database(project_id), immediate=True) as connection:
            connection.execute(
                f"UPDATE {RUN_TABLE} SET status=?, error=?, finished_at=? WHERE status=?",
                (RunState.INTERRUPTED, RunFailure.INTERRUPTED, now, RunState.RUNNING),
            )
            rows = connection.execute(
                f"SELECT * FROM {TASK_TABLE} WHERE enabled=1 AND next_at<?", (cutoff,)
            ).fetchall()
            runs = [
                self._record(
                    connection, row, project_id, manual=False, now=now, offline_before=cutoff
                )
                for row in rows
            ]
        return runs
