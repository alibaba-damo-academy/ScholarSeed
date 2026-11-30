"""Shared immutable file revisions and reference-counted session indexes."""

from __future__ import annotations

import json
from pathlib import Path

from service.memory.domain.model import encoded, fingerprint
from service.persistence.project import reader, transaction

VERSION_DDL = (
    "CREATE TABLE IF NOT EXISTS memory_file_revisions(id TEXT PRIMARY KEY,payload TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS memory_file_versions(id INTEGER PRIMARY KEY AUTOINCREMENT,owner TEXT NOT NULL,namespace TEXT NOT NULL,revision INTEGER NOT NULL,files TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS memory_file_current(owner TEXT NOT NULL,namespace TEXT NOT NULL,version INTEGER NOT NULL REFERENCES memory_file_versions(id),state TEXT NOT NULL,PRIMARY KEY(owner,namespace))",
    "CREATE TABLE IF NOT EXISTS memory_file_pins(session_id TEXT NOT NULL,scope TEXT NOT NULL,version INTEGER NOT NULL REFERENCES memory_file_versions(id),PRIMARY KEY(session_id,scope))",
    "CREATE TABLE IF NOT EXISTS memory_session_lifecycle(session_id TEXT PRIMARY KEY,owner TEXT NOT NULL,pending_release INTEGER NOT NULL DEFAULT 0,pending_reflection TEXT NOT NULL DEFAULT '')",
    "CREATE TABLE IF NOT EXISTS memory_idle_schedule(session_id TEXT PRIMARY KEY REFERENCES memory_session_lifecycle(session_id) ON DELETE CASCADE,due_at REAL,generation INTEGER NOT NULL DEFAULT 0)",
    "CREATE TABLE IF NOT EXISTS memory_update_resumptions(session_id TEXT PRIMARY KEY REFERENCES memory_session_lifecycle(session_id) ON DELETE CASCADE)",
    "CREATE INDEX IF NOT EXISTS memory_idle_due ON memory_idle_schedule(due_at,session_id) WHERE due_at IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS memory_deferred_sessions ON memory_session_lifecycle(session_id) WHERE pending_release=1 OR pending_reflection != ''",
    "CREATE TABLE IF NOT EXISTS memory_reflection_state(key TEXT PRIMARY KEY,value TEXT NOT NULL)",
)


class MemoryVersions:
    def __init__(self, path: Path):
        self.path = path

    @staticmethod
    def publish_in(db, owner, namespace, revision, files, state):
        ids = {}
        for name, payload in sorted(files.items()):
            key = fingerprint(payload)
            db.execute(
                "INSERT OR IGNORE INTO memory_file_revisions(id,payload) VALUES (?,?)",
                (key, encoded(payload)),
            )
            ids[name] = key
        previous = db.execute(
            "SELECT v.* FROM memory_file_current c JOIN memory_file_versions v ON v.id=c.version WHERE c.owner=? AND c.namespace=?",
            (owner, namespace),
        ).fetchone()
        serialized = encoded(ids)
        if previous and previous["revision"] == revision and previous["files"] == serialized:
            version = previous["id"]
        else:
            version = db.execute(
                "INSERT INTO memory_file_versions(owner,namespace,revision,files) VALUES (?,?,?,?)",
                (owner, namespace, revision, serialized),
            ).lastrowid
        db.execute(
            "INSERT INTO memory_file_current(owner,namespace,version,state) VALUES (?,?,?,?) ON CONFLICT(owner,namespace) DO UPDATE SET version=excluded.version,state=excluded.state",
            (owner, namespace, version, encoded(state)),
        )
        return version

    def publish(self, owner, namespace, revision, files, state=None):
        with transaction(self.path, immediate=True, private=True) as db:
            return self.publish_in(db, owner, namespace, revision, files, state or {})

    def current(self, owner, namespace):
        with reader(self.path) as db:
            row = db.execute(
                "SELECT version,state FROM memory_file_current WHERE owner=? AND namespace=?",
                (owner, namespace),
            ).fetchone()
            return (row["version"], json.loads(row["state"])) if row else (None, {})

    def read(self, version):
        with reader(self.path) as db:
            db.execute("BEGIN")
            row = db.execute("SELECT * FROM memory_file_versions WHERE id=?", (version,)).fetchone()
            if row is None:
                return None
            result = dict(row)
            result["files"] = {
                name: json.loads(
                    db.execute(
                        "SELECT payload FROM memory_file_revisions WHERE id=?", (key,)
                    ).fetchone()[0]
                )
                for name, key in json.loads(row["files"]).items()
            }
            return result

    def file_ids(self, version):
        with reader(self.path) as db:
            row = db.execute(
                "SELECT files FROM memory_file_versions WHERE id=?", (version,)
            ).fetchone()
            return json.loads(row[0]) if row else {}

    def register(self, session_id, owner):
        with transaction(self.path, immediate=True, private=True) as db:
            self.register_in(db, session_id, owner)

    @staticmethod
    def register_in(db, session_id, owner):
        prior = db.execute(
            "SELECT owner FROM memory_session_lifecycle WHERE session_id=?", (session_id,)
        ).fetchone()
        if prior and prior[0] != owner:
            raise ValueError("memory_owner_mismatch")
        db.execute(
            "INSERT OR IGNORE INTO memory_session_lifecycle(session_id,owner) VALUES (?,?)",
            (session_id, owner),
        )
        db.execute(
            "INSERT INTO memory_idle_schedule(session_id,due_at) VALUES (?,0) ON CONFLICT(session_id) DO UPDATE SET generation=generation+1",
            (session_id,),
        )

    def scan_page(self, after, now, daily, limit):
        with reader(self.path) as db:
            candidates = (
                ""
                if daily
                else """
                AND l.session_id IN (
                    SELECT session_id FROM memory_idle_schedule WHERE due_at <= ?
                    UNION ALL SELECT session_id FROM memory_update_resumptions
                    UNION ALL SELECT session_id FROM memory_session_lifecycle
                    WHERE pending_release=1 OR pending_reflection != ''
                )"""
            )
            return [
                dict(row)
                for row in db.execute(
                    f"""SELECT l.*, s.generation, s.due_at, u.session_id IS NOT NULL AS resume_update
                    FROM memory_session_lifecycle l
                    JOIN memory_idle_schedule s USING(session_id)
                    LEFT JOIN memory_update_resumptions u USING(session_id)
                    WHERE l.session_id > ? {candidates}
                    ORDER BY l.session_id LIMIT ?""",
                    (after, limit) if daily else (after, now, limit),
                )
            ]

    def finish_checks(self, results, resumed=()):
        if results:
            with transaction(self.path, immediate=True, private=True) as db:
                db.executemany(
                    "UPDATE memory_idle_schedule SET due_at=? WHERE session_id=? AND generation=?",
                    results,
                )
                db.executemany(
                    "DELETE FROM memory_update_resumptions WHERE session_id=? AND EXISTS "
                    "(SELECT 1 FROM memory_idle_schedule s WHERE s.session_id=memory_update_resumptions.session_id AND s.generation=?)",
                    resumed,
                )

    @staticmethod
    def wake_in(db, session_id):
        db.execute(
            "UPDATE memory_idle_schedule SET due_at=0,generation=generation+1 WHERE session_id=?",
            (session_id,),
        )

    def apply_activity(self, cursor, deadlines, *, reset=False):
        with transaction(self.path, immediate=True, private=True) as db:
            if reset:
                db.execute("UPDATE memory_idle_schedule SET due_at=0,generation=generation+1")
            db.executemany(
                "UPDATE memory_idle_schedule SET due_at=?,generation=generation+1 WHERE session_id=?",
                deadlines,
            )
            db.execute(
                "INSERT OR REPLACE INTO memory_reflection_state(key,value) VALUES ('activity_cursor',?)",
                (str(cursor),),
            )

    def check_settings(self, settings):
        signature = encoded(settings)
        if self.checkpoint("scan_settings") == signature:
            return
        with transaction(self.path, immediate=True, private=True) as db:
            db.execute("UPDATE memory_idle_schedule SET due_at=0,generation=generation+1")
            db.execute(
                "INSERT OR REPLACE INTO memory_reflection_state(key,value) VALUES ('scan_settings',?)",
                (signature,),
            )

    def pin(self, session_id, owner, scope, version):
        with transaction(self.path, immediate=True, private=True) as db:
            row = db.execute(
                "SELECT owner FROM memory_file_versions WHERE id=?", (version,)
            ).fetchone()
            session = db.execute(
                "SELECT owner FROM memory_session_lifecycle WHERE session_id=?", (session_id,)
            ).fetchone()
            if session and session[0] != owner:
                raise ValueError("memory_owner_mismatch")
            if row is None or row[0] != owner:
                raise ValueError("memory_owner_mismatch")
            db.execute(
                "INSERT INTO memory_file_pins(session_id,scope,version) VALUES (?,?,?) ON CONFLICT(session_id,scope) DO UPDATE SET version=excluded.version",
                (session_id, scope, version),
            )

    def retain_pins(self, session_id, scopes):
        with transaction(self.path, immediate=True, private=True) as db:
            for row in db.execute(
                "SELECT scope FROM memory_file_pins WHERE session_id=?", (session_id,)
            ).fetchall():
                if row[0] not in scopes:
                    db.execute(
                        "DELETE FROM memory_file_pins WHERE session_id=? AND scope=?",
                        (session_id, row[0]),
                    )
            self.collect_in(db)

    def pending(self, session_id):
        with reader(self.path) as db:
            row = db.execute(
                "SELECT pending_release FROM memory_session_lifecycle WHERE session_id=?",
                (session_id,),
            ).fetchone()
            return bool(row and row[0])

    def pins(self, session_id):
        with reader(self.path) as db:
            return dict(
                db.execute(
                    "SELECT scope,version FROM memory_file_pins WHERE session_id=?", (session_id,)
                )
            )

    @staticmethod
    def collect_in(db):
        db.execute(
            "DELETE FROM memory_file_versions WHERE id NOT IN (SELECT version FROM memory_file_current UNION SELECT version FROM memory_file_pins)"
        )
        referenced = {
            key
            for row in db.execute("SELECT files FROM memory_file_versions")
            for key in json.loads(row[0]).values()
        }
        for row in db.execute("SELECT id FROM memory_file_revisions").fetchall():
            if row[0] not in referenced:
                db.execute("DELETE FROM memory_file_revisions WHERE id=?", (row[0],))

    def collect(self):
        with transaction(self.path, immediate=True, private=True) as db:
            self.collect_in(db)

    def release(self, session_id):
        with transaction(self.path, immediate=True, private=True) as db:
            db.execute("DELETE FROM memory_file_pins WHERE session_id=?", (session_id,))
            db.execute(
                "UPDATE memory_session_lifecycle SET pending_release=0 WHERE session_id=?",
                (session_id,),
            )
            self.collect_in(db)

    def sessions(self):
        with reader(self.path) as db:
            return [dict(row) for row in db.execute("SELECT * FROM memory_session_lifecycle")]

    def unregister(self, session_id):
        self.release(session_id)
        with transaction(self.path, immediate=True, private=True) as db:
            db.execute("DELETE FROM memory_session_lifecycle WHERE session_id=?", (session_id,))

    def defer(self, session_id, day=None):
        self.defer_many([session_id], day)

    def defer_many(self, ids, day):
        if ids:
            with transaction(self.path, immediate=True, private=True) as db:
                db.executemany(
                    "UPDATE memory_session_lifecycle SET pending_release=1,pending_reflection=COALESCE(?,pending_reflection) WHERE session_id=?",
                    ((day, sid) for sid in ids),
                )

    def finish_reflection(self, row, day, release, busy, replace_scopes):
        """Check the binding generation and release both bindings and pins atomically."""
        sid = row["session_id"]
        with transaction(self.path, immediate=True, private=True) as db:
            current = db.execute(
                "SELECT generation FROM memory_idle_schedule WHERE session_id=?", (sid,)
            ).fetchone()
            if current is None:
                return
            if current[0] != row["generation"]:
                # A new binding owns its pins; retry consolidation with the new state.
                db.execute(
                    "UPDATE memory_session_lifecycle SET pending_reflection=? WHERE session_id=?",
                    (day, sid),
                )
                return
            if busy:
                if release:
                    db.execute(
                        "UPDATE memory_session_lifecycle SET pending_release=1,pending_reflection=? WHERE session_id=?",
                        (day, sid),
                    )
                return
            if release:
                replace_scopes(db, sid, row["owner"], {})
                db.execute("DELETE FROM memory_file_pins WHERE session_id=?", (sid,))
            db.execute(
                "UPDATE memory_session_lifecycle SET pending_release=0,pending_reflection='' WHERE session_id=?",
                (sid,),
            )

    def checkpoint(self, key, value=None):
        with (
            reader(self.path)
            if value is None
            else transaction(self.path, immediate=True, private=True)
        ) as db:
            if value is not None:
                db.execute(
                    "INSERT INTO memory_reflection_state(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                    (key, value),
                )
            row = db.execute(
                "SELECT value FROM memory_reflection_state WHERE key=?", (key,)
            ).fetchone()
            return row[0] if row else None
