"""User-scoped immutable memory records and atomic revision publication."""

from __future__ import annotations

import json
import time
import uuid
from pathlib import Path
from typing import Any

from service.memory.domain.model import (
    CANCELLED,
    COMMITTED,
    FAILED,
    RUNNING,
    encoded,
    fingerprint,
    identity,
    overview_supports,
    require,
    string,
)
from service.memory.domain.utils import render_overview
from service.memory.persistence.artifacts import (
    DocumentDirectory,
    publish_document,
    read_published_document,
)
from service.memory.persistence.bindings import MEMORY_JOBS_TABLE
from service.memory.persistence.consolidation import (
    CONSOLIDATION_DDL,
    ConsolidationStore,
    consolidated_mode,
    visible_items,
)
from service.memory.persistence.schema import SchemaOwner
from service.persistence.project import reader, transaction

SOURCE_METADATA_QUERY_SIZE = 400

GENERATION_JOB_KEY = "generation_job_id"
GENERATION_USAGE_TRACKING = "generation_usage_v1"

DDL = (
    *CONSOLIDATION_DDL,
    "CREATE TABLE IF NOT EXISTS memory_scope_extractions(owner TEXT NOT NULL,namespace TEXT NOT NULL,checkpoint TEXT NOT NULL,partitions TEXT NOT NULL,PRIMARY KEY(owner,namespace,checkpoint))",
    "CREATE TABLE IF NOT EXISTS memory_generations(owner TEXT NOT NULL,namespace TEXT NOT NULL,generation INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(owner,namespace))",
    "CREATE TABLE IF NOT EXISTS memory_libraries(owner TEXT,namespace TEXT,revision INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(owner,namespace))",
    "CREATE TABLE IF NOT EXISTS memory_batches(id TEXT PRIMARY KEY,owner TEXT NOT NULL,namespace TEXT NOT NULL,snapshot_id TEXT NOT NULL,snapshot_hash TEXT NOT NULL,idempotency_key TEXT NOT NULL,prompt_hash TEXT NOT NULL,status TEXT NOT NULL,base_revision INTEGER NOT NULL,revision INTEGER,error TEXT NOT NULL DEFAULT '',created_at REAL NOT NULL,updated_at REAL NOT NULL,UNIQUE(owner,namespace,idempotency_key))",
    "CREATE INDEX IF NOT EXISTS memory_batch_scope ON memory_batches(owner,namespace,status)",
    "CREATE TABLE IF NOT EXISTS memory_sources(id TEXT PRIMARY KEY,owner TEXT NOT NULL,namespace TEXT NOT NULL,batch_id TEXT NOT NULL REFERENCES memory_batches(id),local_id TEXT NOT NULL,role TEXT NOT NULL,text TEXT NOT NULL,time TEXT NOT NULL)",
    "CREATE INDEX IF NOT EXISTS memory_source_scope_local ON memory_sources(owner,namespace,local_id)",
    "CREATE TABLE IF NOT EXISTS memory_records(id TEXT PRIMARY KEY,owner TEXT NOT NULL,namespace TEXT NOT NULL,batch_id TEXT NOT NULL REFERENCES memory_batches(id),local_id TEXT NOT NULL,dimension TEXT NOT NULL,text TEXT NOT NULL,source_ids TEXT NOT NULL,revision INTEGER)",
    "CREATE TABLE IF NOT EXISTS memory_batch_sources(batch_id TEXT NOT NULL REFERENCES memory_batches(id),source_id TEXT NOT NULL REFERENCES memory_sources(id),local_id TEXT NOT NULL,PRIMARY KEY(batch_id,local_id),UNIQUE(batch_id,source_id))",
    "CREATE INDEX IF NOT EXISTS memory_record_scope ON memory_records(owner,namespace,revision,dimension)",
    "CREATE TABLE IF NOT EXISTS memory_overviews(owner TEXT,namespace TEXT,revision INTEGER,items TEXT NOT NULL,created_at REAL NOT NULL,PRIMARY KEY(owner,namespace,revision))",
    "CREATE TABLE IF NOT EXISTS memory_overview_provenance(owner TEXT NOT NULL,namespace TEXT NOT NULL,revision INTEGER NOT NULL,generation_key TEXT NOT NULL,items_hash TEXT NOT NULL,PRIMARY KEY(owner,namespace,revision),FOREIGN KEY(owner,namespace,revision) REFERENCES memory_overviews(owner,namespace,revision) ON DELETE CASCADE)",
    "CREATE TABLE IF NOT EXISTS memory_calls(id TEXT PRIMARY KEY,batch_id TEXT,owner TEXT NOT NULL,namespace TEXT NOT NULL,purpose TEXT NOT NULL,request TEXT NOT NULL,result TEXT,error TEXT NOT NULL,created_at REAL NOT NULL)",
)


class MemoryStore(ConsolidationStore, SchemaOwner):
    """Path is supplied by the product composition root; never by the model."""

    DDL = DDL

    def __init__(
        self,
        path: Path,
        *,
        initialize: bool = True,
        document_directory: DocumentDirectory | None = None,
    ) -> None:
        self.path = Path(path)
        self.document_directory = document_directory
        if initialize:
            self.ensure_schema(self.path)

    def document_root(self, owner: str, namespace: str) -> Path | None:
        return self.document_directory(owner, namespace) if self.document_directory else None

    def detail_document(
        self, owner: str, namespace: str, revision: int, text: str, filename: str
    ) -> str:
        """Serialize detail publication with scope clearing and overview updates."""
        with transaction(self.path, immediate=True, private=True) as connection:
            newest = connection.execute(
                "SELECT MAX(revision) FROM memory_overviews WHERE owner=? AND namespace=?",
                (owner, namespace),
            ).fetchone()[0]
            require(newest == revision, "overview_revision_changed")
            return publish_document(
                self.path,
                owner,
                namespace,
                revision,
                text,
                filename=filename,
                directory=self.document_root(owner, namespace),
            )

    def document_text(self, path: str) -> str:
        """Return the published artifact, including other producers' retained text."""
        return read_published_document(Path(path))

    def scoped_extraction(self, owner, namespace, checkpoint):
        with reader(self.path) as db:
            row = db.execute(
                "SELECT partitions FROM memory_scope_extractions WHERE owner=? AND namespace=? AND checkpoint=?",
                (owner, namespace, checkpoint),
            ).fetchone()
        return json.loads(row[0]) if row else None

    def save_scoped_extraction(self, owner, namespace, checkpoint, partitions):
        with transaction(self.path, immediate=True, private=True) as db:
            db.execute(
                "INSERT INTO memory_scope_extractions VALUES (?,?,?,?)",
                (owner, namespace, checkpoint, encoded(partitions)),
            )

    def extraction_results(self, owner, namespace, checkpoint):
        with reader(self.path) as db:
            rows = db.execute(
                "SELECT result FROM memory_calls WHERE owner=? AND namespace=? "
                "AND batch_id=? AND purpose='extraction' AND error='' AND result IS NOT NULL",
                (owner, namespace, checkpoint),
            )
            return [json.loads(row[0]) for row in rows]

    def split_batch(self, owner, namespace, key):
        with reader(self.path) as db:
            row = db.execute(
                "SELECT * FROM memory_batches WHERE owner=? AND namespace=? AND "
                "(idempotency_key=? OR idempotency_key GLOB ?) "
                "ORDER BY created_at DESC, rowid DESC LIMIT 1",
                (owner, namespace, key, key + ".*"),
            ).fetchone()
            return dict(row) if row else None

    def generation(self, owner: str, namespace: str) -> int:
        with reader(self.path) as db:
            row = db.execute(
                "SELECT generation FROM memory_generations WHERE owner=? AND namespace=?",
                (owner, namespace),
            ).fetchone()
            return int(row[0]) if row else 0

    def recover_interrupted(self) -> dict:
        """Run once at startup, before admitting jobs; never retry unknown calls."""
        with transaction(self.path, immediate=True, private=True) as connection:
            failed = connection.execute(
                "UPDATE memory_batches SET status=?,error=?,updated_at=? WHERE status IN (?,?)",
                (
                    FAILED,
                    "process_interrupted_before_commit; explicit new attempt required",
                    time.time(),
                    RUNNING,
                    "extracting",
                ),
            ).rowcount
            unknown = connection.execute(
                "UPDATE memory_calls SET error=? WHERE error=?",
                ("process_interrupted_usage_unknown", "in_flight_usage_unknown"),
            ).rowcount
            ready = connection.execute(
                "SELECT COUNT(*) FROM memory_batches WHERE status='ready'"
            ).fetchone()[0]
        return {
            "failed_batches": failed,
            "unknown_calls": unknown,
            "ready_to_resume": ready,
            "automatic_continuations": [],
        }

    def revision(self, owner: str, namespace: str) -> int:
        string(owner, "owner_required")
        string(namespace, "namespace_required")
        with reader(self.path) as connection:
            row = connection.execute(
                "SELECT revision FROM memory_libraries WHERE owner=? AND namespace=?",
                (owner, namespace),
            ).fetchone()
            return int(row[0]) if row else 0

    def published_revision(self, owner: str, namespace: str) -> int:
        """Select the latest published overview that has not been invalidated."""
        string(owner, "owner_required")
        string(namespace, "namespace_required")
        with reader(self.path) as connection:
            row = connection.execute(
                "SELECT MAX(o.revision) FROM memory_overviews o "
                "JOIN memory_libraries l ON l.owner=o.owner AND l.namespace=o.namespace "
                "WHERE o.owner=? AND o.namespace=? AND o.revision<=l.revision",
                (owner, namespace),
            ).fetchone()
            return int(row[0]) if row[0] is not None else 0

    def begin(
        self,
        owner: str,
        namespace: str,
        snapshot: dict,
        prompt_hash: str,
        key: str = "",
        *,
        extracting: bool = False,
    ) -> tuple[dict, bool]:
        """Claim one writer. Pending/failed jobs are never silently retried."""
        string(owner, "owner_required")
        string(namespace, "namespace_required")
        snapshot_id = string(snapshot.get("id"), "snapshot_id_required")
        messages = snapshot.get("messages")
        require(isinstance(messages, list) and bool(messages), "messages_required")
        local_ids = set()
        for item in messages:
            require(isinstance(item, dict), "message_schema")
            local_id = string(item.get("id"), "message_id")
            require(local_id not in local_ids, "message_id_duplicate")
            local_ids.add(local_id)
            require(item.get("role") in ("user", "assistant", "system", "tool"), "message_role")
            string(item.get("text"), "message_text")
            if "source_text" in item:
                require(item["role"] == "tool", "source_text_requires_tool")
                string(item["source_text"], "message_source_text")
        digest = fingerprint({k: v for k, v in snapshot.items() if k != "adapter_metadata"})
        key = key or fingerprint((snapshot_id, digest, prompt_hash))
        now = time.time()
        with transaction(self.path, immediate=True, private=True) as connection:
            found = connection.execute(
                "SELECT * FROM memory_batches WHERE owner=? AND namespace=? AND idempotency_key=?",
                (owner, namespace, key),
            ).fetchone()
            if found:
                require(
                    found["snapshot_hash"] == digest and found["prompt_hash"] == prompt_hash,
                    "idempotency_conflict",
                )
                return dict(found), False
            busy = connection.execute(
                "SELECT id FROM memory_batches WHERE owner=? AND namespace=? AND status=?",
                (owner, namespace, RUNNING),
            ).fetchone()
            require(extracting or busy is None, "memory_writer_busy")
            connection.execute(
                "INSERT OR IGNORE INTO memory_libraries(owner,namespace) VALUES (?,?)",
                (owner, namespace),
            )
            revision = connection.execute(
                "SELECT revision FROM memory_libraries WHERE owner=? AND namespace=?",
                (owner, namespace),
            ).fetchone()[0]
            generation_row = connection.execute(
                "SELECT generation FROM memory_generations WHERE owner=? AND namespace=?",
                (owner, namespace),
            ).fetchone()
            generation = int(generation_row[0]) if generation_row else 0
            batch_id = identity("batch", owner, namespace, [generation, key] if generation else key)
            connection.execute(
                "INSERT INTO memory_batches(id,owner,namespace,snapshot_id,snapshot_hash,idempotency_key,prompt_hash,status,base_revision,revision,error,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?, ?,?)",
                (
                    batch_id,
                    owner,
                    namespace,
                    snapshot_id,
                    digest,
                    key,
                    prompt_hash,
                    "extracting" if extracting else RUNNING,
                    revision,
                    None,
                    "",
                    now,
                    now,
                ),
            )
            for message in messages:
                origin = message.get("origin_id") or [snapshot_id, message["id"]]
                source_text = message.get("source_text", message["text"])
                source_id = identity(
                    "src",
                    owner,
                    namespace,
                    [generation, origin] if generation else origin,
                    message["role"],
                    source_text,
                    str(message.get("time") or ""),
                )
                connection.execute(
                    "INSERT OR IGNORE INTO memory_sources(id,owner,namespace,batch_id,local_id,role,text,time) VALUES (?,?,?,?,?,?,?,?)",
                    (
                        source_id,
                        owner,
                        namespace,
                        batch_id,
                        message["id"],
                        message["role"],
                        source_text,
                        str(message.get("time") or ""),
                    ),
                )
                connection.execute(
                    "INSERT INTO memory_batch_sources(batch_id,source_id,local_id) VALUES (?,?,?)",
                    (batch_id, source_id, message["id"]),
                )
            result = dict(
                connection.execute(
                    "SELECT * FROM memory_batches WHERE id=?", (batch_id,)
                ).fetchone()
            )
        return result, True

    def batch(self, owner: str, namespace: str, batch_id: str) -> dict:
        with reader(self.path) as connection:
            row = connection.execute(
                "SELECT * FROM memory_batches WHERE owner=? AND namespace=? AND id=?",
                (owner, namespace, batch_id),
            ).fetchone()
            require(row is not None, "batch_not_found")
            return dict(row)

    def batches(self, owner: str, namespace: str) -> list[dict]:
        with reader(self.path) as connection:
            return [
                dict(x)
                for x in connection.execute(
                    "SELECT * FROM memory_batches WHERE owner=? AND namespace=? ORDER BY created_at,id",
                    (owner, namespace),
                )
            ]

    def sources(self, owner: str, namespace: str, batch_id: str = "") -> list[dict]:
        with reader(self.path) as connection:
            if batch_id:
                return [
                    dict(x)
                    for x in connection.execute(
                        "SELECT s.id,s.owner,s.namespace,l.batch_id,l.local_id,s.role,s.text,s.time FROM memory_sources s JOIN memory_batch_sources l ON l.source_id=s.id JOIN memory_batches b ON b.id=l.batch_id AND b.owner=s.owner AND b.namespace=s.namespace WHERE s.owner=? AND s.namespace=? AND l.batch_id=? ORDER BY l.rowid",
                        (owner, namespace, batch_id),
                    )
                ]
            return [
                dict(x)
                for x in connection.execute(
                    "SELECT * FROM memory_sources WHERE owner=? AND namespace=? ORDER BY rowid",
                    (owner, namespace),
                )
            ]

    def user_sources(self, owner: str, namespace: str, source_ids: list[str]) -> list[dict]:
        """Load only the requested archived user messages, within the caller's scope."""
        source_ids = list(dict.fromkeys(source_ids))
        if not source_ids:
            return []
        placeholders = ",".join("?" for _ in source_ids)
        with reader(self.path) as connection:
            return [
                dict(row)
                for row in connection.execute(
                    "SELECT id,role,text,time FROM memory_sources "
                    "WHERE owner=? AND namespace=? AND role=? "
                    f"AND id IN ({placeholders}) ORDER BY rowid",
                    (owner, namespace, "user", *source_ids),
                )
            ]

    def source_metadata(self, owner: str, namespace: str, source_ids: list[str]) -> list[dict]:
        """Read only original roles/times for the requested, already-authorized sources."""
        keys = list(dict.fromkeys(source_ids))
        result = []
        if not keys:
            return result
        with reader(self.path) as connection:
            for start in range(0, len(keys), SOURCE_METADATA_QUERY_SIZE):
                batch = keys[start : start + SOURCE_METADATA_QUERY_SIZE]
                placeholders = ",".join("?" for _ in batch)
                result.extend(
                    dict(row)
                    for row in connection.execute(
                        "SELECT id,role,time FROM memory_sources "
                        "WHERE owner=? AND namespace=? "
                        f"AND id IN ({placeholders}) ORDER BY rowid",
                        (owner, namespace, *batch),
                    )
                )
        return result

    def support_source_metadata(
        self, owner: str, namespace: str, support_ids: list[str], revision: int
    ) -> list[dict]:
        """Resolve committed supports to message metadata without loading message text."""
        keys = list(dict.fromkeys(support_ids))
        result = []
        if not keys:
            return result
        with reader(self.path) as connection:
            for start in range(0, len(keys), SOURCE_METADATA_QUERY_SIZE):
                batch = keys[start : start + SOURCE_METADATA_QUERY_SIZE]
                placeholders = ",".join("?" for _ in batch)
                result.extend(
                    dict(row)
                    for row in connection.execute(
                        "SELECT r.id AS support_memory_id,s.id,s.role,s.time "
                        "FROM memory_records r JOIN memory_batches b ON b.id=r.batch_id "
                        "AND b.owner=r.owner AND b.namespace=r.namespace "
                        "JOIN json_each(r.source_ids) j JOIN memory_sources s ON s.id=j.value AND s.owner=r.owner "
                        "AND s.namespace=r.namespace "
                        "WHERE r.owner=? AND r.namespace=? AND r.revision<=? "
                        "AND b.status=? AND b.revision=r.revision "
                        f"AND r.id IN ({placeholders}) ORDER BY r.id,j.key",
                        (owner, namespace, revision, COMMITTED, *batch),
                    )
                )
        return result

    def stage(self, batch: dict, memories: list[dict]) -> list[dict]:
        sources = {
            x["local_id"]: x["id"]
            for x in self.sources(batch["owner"], batch["namespace"], batch["id"])
        }
        records = []
        with transaction(self.path, immediate=True, private=True) as connection:
            self._claim(connection, batch, allow_extracting=True)
            for memory in memories:
                refs = memory["source_ids"]
                require(set(refs) <= set(sources), "memory_source_unknown")
                mapped = [sources[x] for x in refs]
                require(len(mapped) == len(set(mapped)), "memory_source_alias_duplicate")
                self._check_sources(connection, batch, mapped)
                record = {
                    "id": identity("mem", batch["id"], memory["id"]),
                    "dimension": memory["dimension"],
                    "text": memory["memory"],
                    "source_ids": mapped,
                    "batch_id": batch["id"],
                    "revision": None,
                }
                connection.execute(
                    "INSERT INTO memory_records(id,owner,namespace,batch_id,local_id,dimension,text,source_ids) VALUES (?,?,?,?,?,?,?,?)",
                    (
                        record["id"],
                        batch["owner"],
                        batch["namespace"],
                        batch["id"],
                        memory["id"],
                        record["dimension"],
                        record["text"],
                        encoded(record["source_ids"]),
                    ),
                )
                records.append(record)
            connection.execute(
                "UPDATE memory_batches SET status=CASE WHEN status='extracting' THEN 'ready' ELSE status END WHERE id=?",
                (batch["id"],),
            )
        return records

    @staticmethod
    def _check_sources(connection: Any, batch: dict, source_ids: list[str]) -> None:
        for source_id in source_ids:
            row = connection.execute(
                "SELECT id FROM memory_sources WHERE id=? AND owner=? AND namespace=?",
                (source_id, batch["owner"], batch["namespace"]),
            ).fetchone()
            require(row is not None, "memory_source_unavailable")

    def claim_writer(self, owner: str, namespace: str, batch_id: str) -> dict:
        with transaction(self.path, immediate=True, private=True) as connection:
            row = connection.execute(
                "SELECT * FROM memory_batches WHERE id=? AND owner=? AND namespace=?",
                (batch_id, owner, namespace),
            ).fetchone()
            require(row is not None and row["status"] == "ready", "batch_not_ready")
            busy = connection.execute(
                "SELECT id FROM memory_batches WHERE owner=? AND namespace=? AND status=?",
                (owner, namespace, RUNNING),
            ).fetchone()
            require(busy is None, "memory_writer_busy")
            revision = connection.execute(
                "SELECT revision FROM memory_libraries WHERE owner=? AND namespace=?",
                (owner, namespace),
            ).fetchone()[0]
            connection.execute(
                "UPDATE memory_batches SET status=?,base_revision=?,updated_at=? WHERE id=?",
                (RUNNING, revision, time.time(), batch_id),
            )
            return dict(
                connection.execute(
                    "SELECT * FROM memory_batches WHERE id=?", (batch_id,)
                ).fetchone()
            )

    def records(
        self, owner: str, namespace: str, revision: int | None = None, *, batch_id: str = ""
    ) -> list[dict]:
        current = self.revision(owner, namespace)
        revision = current if revision is None else revision
        require(type(revision) is int and 0 <= revision <= current, "revision_unavailable")
        with reader(self.path) as connection:
            rows = connection.execute(
                "SELECT * FROM memory_records WHERE owner=? AND namespace=? AND ((revision IS NOT NULL AND revision<=?) OR batch_id=?) ORDER BY rowid",
                (owner, namespace, revision, batch_id),
            ).fetchall()
        return [{**dict(row), "source_ids": json.loads(row["source_ids"])} for row in rows]

    def fail(self, batch: dict, error: str, *, cancelled: bool = False) -> None:
        with transaction(self.path, immediate=True, private=True) as connection:
            connection.execute(
                "UPDATE memory_batches SET status=?,error=?,updated_at=? WHERE id=? AND status IN (?,?,?)",
                (
                    CANCELLED if cancelled else FAILED,
                    error,
                    time.time(),
                    batch["id"],
                    RUNNING,
                    "extracting",
                    "ready",
                ),
            )

    def start_call(
        self,
        owner: str,
        namespace: str,
        batch_id: str,
        purpose: str,
        request: dict,
        *,
        generation_job_id: str | None = None,
    ) -> str:
        call_id = uuid.uuid4().hex
        with transaction(self.path, immediate=True, private=True) as connection:
            require(
                "reference_context_receipt" not in request,
                "extraction_context_not_supported",
            )
            connection.execute(
                "INSERT INTO memory_calls(id,batch_id,owner,namespace,purpose,request,result,error,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
                (
                    call_id,
                    batch_id,
                    owner,
                    namespace,
                    purpose,
                    encoded(request),
                    None,
                    "in_flight_usage_unknown",
                    time.time(),
                ),
            )
            if generation_job_id is not None:
                updated = connection.execute(
                    f"UPDATE {MEMORY_JOBS_TABLE} SET input_json="
                    "json_insert(input_json,'$.usage_call_ids[#]',?) "
                    "WHERE job_id=? AND owner=? AND (namespace=? OR (?='global' AND namespace GLOB 'project-v3:*')) "
                    "AND json_extract(input_json,'$.usage_tracking')=? "
                    "AND json_type(input_json,'$.usage_call_ids')='array'",
                    (
                        call_id,
                        generation_job_id,
                        owner,
                        namespace,
                        namespace,
                        GENERATION_USAGE_TRACKING,
                    ),
                )
                require(updated.rowcount == 1, "memory_generation_job_unavailable")
        return call_id

    def finish_call(self, call_id: str, result: dict | None, error: str = "") -> None:
        with transaction(self.path, immediate=True, private=True) as connection:
            connection.execute(
                "UPDATE memory_calls SET result=?,error=? WHERE id=?",
                (encoded(result) if result is not None else None, error, call_id),
            )

    def record_call(
        self,
        owner: str,
        namespace: str,
        batch_id: str,
        purpose: str,
        request: dict,
        result: dict | None,
        error: str = "",
    ) -> None:
        with transaction(self.path, immediate=True, private=True) as connection:
            connection.execute(
                "INSERT INTO memory_calls(id,batch_id,owner,namespace,purpose,request,result,error,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
                (
                    uuid.uuid4().hex,
                    batch_id,
                    owner,
                    namespace,
                    purpose,
                    encoded(request),
                    encoded(result) if result is not None else None,
                    error,
                    time.time(),
                ),
            )

    def calls(self, owner: str, namespace: str) -> list[dict]:
        with reader(self.path) as connection:
            rows = connection.execute(
                "SELECT * FROM memory_calls WHERE owner=? AND namespace=? ORDER BY created_at,id",
                (owner, namespace),
            ).fetchall()
        return [
            {
                **dict(row),
                "request": json.loads(row["request"]),
                "result": json.loads(row["result"]) if row["result"] else None,
            }
            for row in rows
        ]

    def generation_stage(self, owner: str, namespace: str, job_id: str) -> str:
        with reader(self.path) as db:
            call = db.execute(
                f"SELECT c.purpose FROM {MEMORY_JOBS_TABLE} j "
                "JOIN json_each(j.input_json,'$.usage_call_ids') ids "
                "JOIN memory_calls c ON c.id=ids.value AND c.owner=j.owner "
                "AND (c.namespace=j.namespace OR (c.namespace='global' AND j.namespace GLOB 'project-v3:*')) "
                "WHERE j.job_id=? AND j.owner=? AND j.namespace=? ORDER BY ids.key DESC LIMIT 1",
                (job_id, owner, namespace),
            ).fetchone()
        if call and call[0].startswith("overview"):
            return "overview"
        if call and call[0].startswith("maintenance"):
            return "consolidation"
        return "extraction"

    def generation_usage(self, owner: str, namespace: str, job_id: str) -> dict:
        """Count provider-reported usage for this exact generation, including failures."""
        with reader(self.path) as connection:
            rows = connection.execute(
                f"SELECT json_extract(c.result,'$.usage') AS usage FROM {MEMORY_JOBS_TABLE} j "
                "JOIN json_each(j.input_json,'$.usage_call_ids') ids "
                "LEFT JOIN memory_calls c ON c.id=ids.value AND c.owner=j.owner "
                "AND (c.namespace=j.namespace OR (c.namespace='global' AND j.namespace GLOB 'project-v3:*')) "
                "WHERE j.job_id=? AND j.owner=? AND j.namespace=?",
                (job_id, owner, namespace),
            ).fetchall()
        totals = {"input_tokens": 0, "output_tokens": 0}
        reported = {key: 0 for key in totals}
        aliases = {"input_tokens": "prompt_tokens", "output_tokens": "completion_tokens"}
        for row in rows:
            usage = json.loads(row["usage"]) if isinstance(row["usage"], str) else None
            if not isinstance(usage, dict):
                continue
            for key, alias in aliases.items():
                value = usage.get(key, usage.get(alias))
                if type(value) is int and value >= 0:
                    totals[key] += value
                    reported[key] += 1
        return {
            **{key: value if reported[key] or not rows else None for key, value in totals.items()},
            "usage_complete": all(count == len(rows) for count in reported.values()),
            "model_calls": len(rows),
        }

    def save_overview(
        self,
        owner: str,
        namespace: str,
        revision: int,
        items: list[dict],
        *,
        generation_key: str = "",
    ) -> None:
        with transaction(self.path, immediate=True, private=True) as connection:
            row = connection.execute(
                "SELECT revision FROM memory_libraries WHERE owner=? AND namespace=?",
                (owner, namespace),
            ).fetchone()
            require(row is not None and row[0] == revision, "overview_revision_changed")
            if consolidated_mode(connection, owner, namespace):
                visible = {
                    x["id"]: x["dimension"]
                    for x in visible_items(connection, owner, namespace, revision)
                }
                require(isinstance(items, list), "overview_items")
                refs = set()
                for item in items:
                    require(
                        isinstance(item, dict)
                        and set(item) - {"task_title"}
                        in (
                            {"dimension", "text", "support_record_ids"},
                            {"dimension", "text", "support_record_ids", "ref"},
                        ),
                        "overview_item_schema",
                    )
                    string(item["text"], "overview_text")
                    title = item.get("task_title")
                    if title is not None:
                        require(
                            isinstance(title, str)
                            and title.strip()
                            and item["text"].startswith(title + "："),
                            "overview_task_title",
                        )
                    if "ref" in item:
                        ref = string(item["ref"], "overview_ref")
                        require(ref not in refs, "overview_ref_duplicate")
                        refs.add(ref)
                    supports = item["support_record_ids"]
                    require(
                        overview_supports(item["dimension"], supports, visible),
                        "overview_consolidated_support_unavailable",
                    )
            statement = "INSERT INTO memory_overviews(owner,namespace,revision,items,created_at) VALUES (?,?,?,?,?)"
            if generation_key:
                # Regeneration is explicit; startup never rewrites old overview content.
                statement += " ON CONFLICT(owner,namespace,revision) DO UPDATE SET items=excluded.items,created_at=excluded.created_at"
            connection.execute(statement, (owner, namespace, revision, encoded(items), time.time()))
            if generation_key:
                connection.execute(
                    "INSERT INTO memory_overview_provenance(owner,namespace,revision,generation_key,items_hash) VALUES (?,?,?,?,?) "
                    "ON CONFLICT(owner,namespace,revision) DO UPDATE SET generation_key=excluded.generation_key,items_hash=excluded.items_hash",
                    (owner, namespace, revision, generation_key, fingerprint(items)),
                )
            publish_document(
                self.path,
                owner,
                namespace,
                revision,
                render_overview(revision, items, namespace=namespace),
                directory=self.document_root(owner, namespace),
            )

    def overview_generated(
        self, owner: str, namespace: str, revision: int, generation_key: str
    ) -> bool:
        with reader(self.path) as connection:
            row = connection.execute(
                "SELECT p.generation_key,p.items_hash,o.items FROM memory_overview_provenance p "
                "JOIN memory_overviews o USING(owner,namespace,revision) "
                "WHERE p.owner=? AND p.namespace=? AND p.revision=?",
                (owner, namespace, revision),
            ).fetchone()
            return bool(
                row and row[0] == generation_key and row[1] == fingerprint(json.loads(row[2]))
            )

    @staticmethod
    def _overview(connection: Any, owner: str, namespace: str, revision: int) -> list[dict] | None:
        row = connection.execute(
            "SELECT items,created_at FROM memory_overviews WHERE owner=? AND namespace=? AND revision=?",
            (owner, namespace, revision),
        ).fetchone()
        if row is None:
            return None
        items = json.loads(row[0])
        if consolidated_mode(connection, owner, namespace):
            visible = {
                x["id"]: x["dimension"]
                for x in visible_items(connection, owner, namespace, revision)
            }
            return [
                item
                for item in items
                if overview_supports(
                    item["dimension"],
                    item["support_record_ids"],
                    visible,
                )
            ]
        return items

    def overview(self, owner: str, namespace: str, revision: int) -> list[dict] | None:
        with reader(self.path) as connection:
            connection.execute("BEGIN")
            return self._overview(connection, owner, namespace, revision)

    def overview_document(self, owner: str, namespace: str, revision: int) -> dict[str, str]:
        """Materialize the selected published revision, never trust a stale file.

        A missing overview has no artifact. This covers initial empty libraries and
        removed revisions without recreating cleared content. The lock serializes
        materialization, explicit regeneration, and library clear across processes.
        """
        with transaction(self.path, immediate=True, private=True) as connection:
            items = self._overview(connection, owner, namespace, revision)
            text = render_overview(revision, items or [], namespace=namespace)
            newest = connection.execute(
                "SELECT MAX(revision) FROM memory_overviews WHERE owner=? AND namespace=?",
                (owner, namespace),
            ).fetchone()[0]
            path = (
                publish_document(
                    self.path,
                    owner,
                    namespace,
                    revision,
                    text,
                    latest=revision == newest,
                    directory=self.document_root(owner, namespace) if revision == newest else None,
                )
                if items is not None
                else ""
            )
            return {"text": text, "path": path}

    @staticmethod
    def _claim(connection: Any, batch: dict, *, allow_extracting: bool = False) -> None:
        row = connection.execute(
            "SELECT status FROM memory_batches WHERE id=? AND owner=? AND namespace=?",
            (batch["id"], batch["owner"], batch["namespace"]),
        ).fetchone()
        require(
            row is not None
            and row[0] in ((RUNNING, "extracting") if allow_extracting else (RUNNING,)),
            "batch_not_running",
        )
