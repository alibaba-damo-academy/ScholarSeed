"""Atomic project-library clearing without deleting conversation history."""

from __future__ import annotations

import time
from pathlib import Path

from service.memory.persistence.artifacts import DocumentDirectory, remove_documents
from service.memory.persistence.bindings import MEMORY_BINDINGS_TABLE, MEMORY_GLOBAL_BINDINGS_TABLE
from service.persistence.project import reader, transaction


class LibraryAdministration:
    def __init__(
        self, database: Path, *, document_directory: DocumentDirectory | None = None
    ) -> None:
        self.database = database
        self.document_directory = document_directory

    @staticmethod
    def _busy(db, scope: tuple[str, str]) -> bool:
        if (
            scope[1] == "global"
            and db.execute(
                "SELECT 1 FROM memory_import_jobs WHERE owner=? AND namespace LIKE 'project-v3:%' "
                "AND state IN ('queued','running') LIMIT 1",
                (scope[0],),
            ).fetchone()
        ):
            return True
        return bool(
            db.execute(
                "SELECT 1 FROM memory_import_jobs WHERE owner=? AND namespace=? "
                "AND state IN ('queued','running') LIMIT 1",
                scope,
            ).fetchone()
            or db.execute(
                "SELECT 1 FROM memory_batches WHERE owner=? AND namespace=? "
                "AND status IN ('extracting','running') LIMIT 1",
                scope,
            ).fetchone()
        )

    def state(self, owner: str, namespace: str) -> dict:
        scope = (owner, namespace)
        binding_table = (
            MEMORY_GLOBAL_BINDINGS_TABLE if namespace == "global" else MEMORY_BINDINGS_TABLE
        )
        with reader(self.database) as db:
            has_data = any(
                db.execute(
                    f"SELECT 1 FROM memory_{name} WHERE owner=? AND namespace=? LIMIT 1", scope
                ).fetchone()
                for name in (
                    "batches",
                    "sources",
                    "records",
                    "consolidations",
                    "calls",
                    "import_jobs",
                )
            )
            sessions = [
                row[0]
                for row in db.execute(
                    f"SELECT session_id FROM {binding_table} WHERE owner=? AND namespace=?",
                    scope,
                )
            ]
            return {"has_data": has_data, "busy": self._busy(db, scope), "session_ids": sessions}

    def clear(self, owner: str, namespace: str) -> int:
        """Caller checks live-session use; database rechecks all pending writers."""
        scope = (owner, namespace)
        binding_table = (
            MEMORY_GLOBAL_BINDINGS_TABLE if namespace == "global" else MEMORY_BINDINGS_TABLE
        )
        with transaction(self.database, immediate=True, private=True) as db:
            if self._busy(db, scope):
                raise ValueError("memory_library_busy")
            previous = db.execute(
                "SELECT revision FROM memory_libraries WHERE owner=? AND namespace=?",
                scope,
            ).fetchone()
            revision = (int(previous[0]) if previous else 0) + 1
            revisions = [
                int(row[0])
                for row in db.execute(
                    "SELECT revision FROM memory_overviews WHERE owner=? AND namespace=?", scope
                )
            ]
            # Include the current revision: a failed overview transaction may have
            # published its derived file before the SQLite commit failed.
            revisions.append(revision - 1)
            remove_documents(
                self.database,
                owner,
                namespace,
                revisions,
                directory=(
                    self.document_directory(owner, namespace) if self.document_directory else None
                ),
            )
            db.execute(
                "DELETE FROM memory_batch_sources WHERE batch_id IN "
                "(SELECT id FROM memory_batches WHERE owner=? AND namespace=?)",
                scope,
            )
            for name in (
                "scope_extractions",
                "consolidations",
                "records",
                "sources",
                "calls",
                "batches",
                "overview_provenance",
                "overviews",
                "import_jobs",
            ):
                db.execute(f"DELETE FROM memory_{name} WHERE owner=? AND namespace=?", scope)
            for name in ("turn_budgets", "tool_receipts"):
                db.execute(
                    f"DELETE FROM memory_{name} WHERE session_id IN "
                    f"(SELECT session_id FROM {binding_table} WHERE owner=? AND namespace=?)",
                    scope,
                )
            db.execute(
                "INSERT INTO memory_generations VALUES(?,?,?) ON CONFLICT(owner,namespace) "
                "DO UPDATE SET generation=excluded.generation",
                (*scope, revision),
            )
            db.execute(
                "INSERT INTO memory_libraries VALUES(?,?,?) ON CONFLICT(owner,namespace) "
                "DO UPDATE SET revision=excluded.revision",
                (*scope, revision),
            )
            db.execute(
                "INSERT INTO memory_overviews VALUES(?,?,?,'[]',?)",
                (*scope, revision, time.time()),
            )
            db.execute(
                f"UPDATE {binding_table} SET revision=?,overview_units=0 WHERE owner=? AND namespace=?",
                (revision, *scope),
            )
            return revision
