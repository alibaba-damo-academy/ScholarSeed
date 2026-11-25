"""Memory lifecycle contracts using real SQLite, with no product/model startup."""

from __future__ import annotations

import asyncio
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import Mock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from service.literature.api.catalogue import register_global_routes
from service.literature.persistence.store import LiteratureRepository
from service.literature.schema import LiteratureItem
from service.perception.api import register_memory_routes
from service.perception.service import MemoryService
from service.perception.store import MemoryStore, encode
from service.platform.activity import Activities
from service.platform.inference import ModelInvocationResult, ModelInvocationStatus


class MemoryContracts(unittest.TestCase):
    def test_durable_archive_preserves_original_locator_and_scope_without_rehearsal(self):
        identifier = self.store.observe(
            owner="u",
            kind="artifact",
            object_id="s:a",
            project_id="p",
            action="edit",
            event_id="archive",
            source="a",
            before={"text": "old", "revision": "a"},
            after={"text": "new", "revision": "b"},
            actor="user",
            now=1000,
            locator={"path": r"C:\work\draft.md", "title": "draft.md"},
        )
        batch = self.store.pending("u")[0]
        self.store.commit(batch, [{"text": "new correction", "evidence": [identifier]}])
        before = self.store.objects("u", now=1000)
        archives = self.store.archives("u", "artifact", "s:a", "p")
        self.assertEqual(archives[0]["path"], r"C:\work\draft.md")
        self.assertEqual(archives[0]["event_id"], identifier)
        self.assertEqual(archives[0]["after"]["text"], "new")
        self.assertEqual(self.store.archives("u", "artifact", "s:a", "other"), [])
        self.assertEqual(self.store.archives("other", "artifact", "s:a", "p"), [])
        self.assertEqual(self.store.records("u", query="correction")["total"], 1)
        self.assertEqual(self.store.objects("u", now=1000), before)
        self.store.cleanup("u", now=1000 + 86400 * 1000)
        self.assertEqual(len(self.store.archives("u", "artifact", "s:a", "p")), 1)
        self.assertEqual(self.store.records("u", query="correction")["total"], 1)

    def test_literature_authored_evidence_survives_cleanup_but_memory_fades(self):
        identifier = self.observe()
        self.extract()
        self.store.cleanup("u", now=1000 + 86400 * 1000)
        self.assertEqual(
            len(self.store.evidence("u", self.store.records("u")["records"][0]["id"])), 1
        )
        self.assertFalse(self.store.objects("u", now=1000 + 86400 * 1000)[0]["active"])

    def test_withdrawal_removes_archive_even_while_capture_disabled(self):
        self.observe()
        self.store.configure("u", False)
        self.store.observe(
            owner="u",
            kind="literature",
            object_id="paper",
            project_id="p",
            action="edit",
            event_id="withdraw",
            source="note:n1",
            before={},
            after={"deleted": True},
            actor="user",
        )
        self.assertEqual(self.store.archives("u", "literature", "paper", "p"), [])

    def test_archive_migration_uses_only_retained_historical_fields(self):
        identifier = self.observe()
        self.extract()
        # Isolated historical schema fixture, never a product acceptance mutation.
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("DROP TABLE perception_archives")
        reopened = MemoryStore(self.database)
        archive = reopened.archives("u", "literature", "paper", "p")[0]
        self.assertEqual(archive["event_id"], identifier)
        self.assertIsNone(archive["path"])
        self.assertEqual(archive["before"], {"text": "old"})
        self.assertEqual(archive["after"], {"text": "e1"})
        self.assertFalse(MemoryStore.inspect_schema(self.database).needs_write)

    def test_pdf_record_entity_deletion_immediately_withdraws_memory_and_archive(self):
        service = MemoryService(self.store, Mock())
        records = {"comments": [{"id": "c1", "text": "withdraw this attention"}]}
        service.capture_records(
            owner="u",
            object_id="paper",
            project_id="p",
            source="pdf",
            before={},
            after=records,
            event_id="added",
        )
        self.extract()
        service.capture_records(
            owner="u",
            object_id="paper",
            project_id="q",
            source="pdf",
            before=records,
            after={},
            event_id="removed",
        )
        self.assertFalse(self.store.records("u")["records"][0]["active"])
        self.assertEqual(self.store.archives("u", "literature", "paper", "p"), [])
        batches = self.store.pending("u", project_id="p", rebuild=True)
        self.assertNotIn("withdraw this attention", encode(batches))

    def test_whole_attachment_withdrawal_cascades_across_its_scoped_entities_only(self):
        service = MemoryService(self.store, Mock())
        for project, source in (("p", "pdf"), ("q", "pdf"), ("p", "other")):
            service.capture_records(
                owner="u",
                object_id="paper",
                project_id=project,
                source=source,
                before={},
                after={"marks": [{"id": "m", "text": "passage"}]},
                event_id=f"{project}-{source}",
            )
        service.withdraw_attachment("u", "paper", "pdf")
        self.assertEqual(self.store.archives("u", "literature", "paper", "q"), [])
        remaining = self.store.archives("u", "literature", "paper", "p")
        self.assertEqual([a["source"] for a in remaining], ["annotation:other:marks:m"])

    def test_attachment_revision_is_not_compared_to_annotation_revision(self):
        self.store.observe(
            owner="u",
            kind="literature",
            object_id="paper",
            project_id="p",
            action="comment",
            event_id="e",
            source="annotation:pdf",
            before={},
            after={"revision": "annotation-hash", "text": "attention"},
            actor="user",
        )
        service = MemoryService(
            self.store, Mock(), metadata=lambda *_: {"title": "Paper", "revision": "pdf-byte-hash"}
        )
        self.assertEqual(
            service.source_status("u", "literature", "paper", "p")["status"], "available"
        )

    def test_pending_cutoff_leaves_later_changes(self):
        first = self.observe("first")
        cutoff = self.store.watermark("u")
        second = self.observe("second")
        batch = self.store.pending("u", through_id=cutoff)[0]
        self.assertEqual([e["id"] for e in batch["events"]], [first])
        self.assertTrue(self.store.commit(batch, [{"text": "旧关注", "evidence": [first]}]))
        self.assertEqual([e["id"] for e in self.store.pending("u")[0]["events"]], [second])

    def test_summary_source_limit_is_applied_after_pending_and_faded_filtering(self):
        for index in range(101):
            obj = f"paper-{index}"
            identifier = self.store.observe(
                owner="u",
                kind="literature",
                object_id=obj,
                project_id="",
                action="comment",
                event_id=f"e-{index}",
                source="note",
                before={},
                after={"text": "关注指标"},
                actor="user",
            )
            batch = self.store.pending("u", objects=[("literature", obj)])[0]
            self.store.commit(batch, [{"text": "关注指标", "evidence": [identifier]}])
            if index:
                self.store.observe(
                    owner="u",
                    kind="literature",
                    object_id=obj,
                    project_id="",
                    action="comment",
                    event_id=f"new-{index}",
                    source="note",
                    before={},
                    after={"text": "待更新"},
                    actor="user",
                )
        service = MemoryService(
            self.store,
            Mock(),
            metadata=lambda *_: {"title": "Available fixture", "path": "fixture.md"},
        )
        preview = service.summary_preview("u")
        self.assertEqual(preview["source_count"], 1)
        self.assertFalse(preview["truncated"])

    def test_rebuild_does_not_restore_note_deleted_while_disabled(self):
        old_id = self.observe()
        self.extract()
        self.store.configure("u", False)
        self.store.observe(
            owner="u",
            kind="literature",
            object_id="paper",
            project_id="p",
            action="edit",
            event_id="delete-disabled",
            source="note:n1",
            before={"text": "e1"},
            after={"deleted": True},
            actor="user",
            now=1100,
        )
        self.store.configure("u", True)
        batch = self.store.pending(
            "u", project_id="p", objects=[("literature", "paper")], rebuild=True
        )[0]
        self.assertNotIn(old_id, [e["id"] for e in batch["events"]])
        with self.assertRaises(ValueError):
            self.store.commit(batch, [{"text": "resurrected", "evidence": [old_id]}])

    def test_rebuild_keeps_project_sources_in_separate_atomic_file_records(self):
        for event, project in [("global", ""), ("project", "p"), ("former-project", "old")]:
            self.observe(event, project=project)
            batch = self.store.pending("u", project_id=project, objects=[("literature", "paper")])[
                0
            ]
            self.store.commit(batch, [{"text": event, "evidence": [batch["events"][0]["id"]]}])
        batches = self.store.pending(
            "u", project_id="p", objects=[("literature", "paper")], rebuild=True
        )
        self.assertEqual(len(batches), 1)
        self.assertEqual([event["project_id"] for event in batches[0]["events"]], ["p"])
        self.assertTrue(
            self.store.commit(
                batches[0],
                [{"text": "文件关注内容", "evidence": [e["id"] for e in batches[0]["events"]]}],
            )
        )
        self.assertEqual(self.store.records("u")["total"], 3)

    def test_rebuild_uses_processed_sources_and_replaces_one_file_without_rehearsal(self):
        self.observe()
        self.extract()
        lifecycle = self.store.objects("u", now=1000)
        batch = self.store.pending("u", objects=[("literature", "paper")], rebuild=True)[0]
        self.assertEqual(len(batch["events"]), 1)
        self.assertEqual(batch["events"][0]["processed"], 1)
        with self.assertRaises(ValueError):
            self.store.commit(
                batch,
                [
                    {"text": "focus1", "evidence": [batch["events"][0]["id"]]},
                    {"text": "focus2", "evidence": [batch["events"][0]["id"]]},
                ],
            )
        self.assertTrue(
            self.store.commit(
                batch, [{"text": "关注量化精度比较", "evidence": [batch["events"][0]["id"]]}]
            )
        )
        self.assertEqual(self.store.records("u")["total"], 1)
        self.assertEqual(self.store.objects("u", now=1000), lifecycle)
        stale = self.store.pending("u", objects=[("literature", "paper")], rebuild=True)[0]
        self.observe("new-edit", now=1001)
        self.assertFalse(
            self.store.commit(
                stale, [{"text": "stale focus", "evidence": [stale["events"][0]["id"]]}]
            )
        )

    def test_recent_activity_is_bounded_factual_and_does_not_reinforce(self):
        self.observe("old", now=1000)
        for identifier, action, moment, payload in [
            ("open", "open", 2000, {"visit_id": "v"}),
            ("close", "close", 2090, {"visit_id": "v", "visible_ms": 90000, "active_ms": 60000}),
            ("open-again", "open", 2100, {"visit_id": "v2"}),
        ]:
            self.store.observe(
                owner="u",
                kind="literature",
                object_id="paper",
                project_id="",
                action=action,
                event_id=identifier,
                source="reader-visit",
                before={},
                after=payload,
                actor="user",
                now=moment,
            )
        before = self.store.objects("u", now=2200)
        rows = self.store.recent("u", since=1900, now=2200)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["visits"], 2)
        self.assertEqual(rows[0]["completed_visits"], 1)
        self.assertEqual(rows[0]["active_ms"], 60000)
        self.assertEqual(rows[0]["actions"], {"open": 2, "close": 1})
        self.assertEqual(self.store.recent("other", since=0, now=2200), [])
        self.assertEqual(self.store.objects("u", now=2200), before)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.database = Path(self.temp.name) / "memory.sqlite3"
        self.store = MemoryStore(self.database)
        self.store.configure("u", True)

    def observe(self, event="e1", obj="paper", action="edit", now=1000, owner="u", project="p"):
        return self.store.observe(
            owner=owner,
            kind="literature",
            object_id=obj,
            project_id=project,
            action=action,
            event_id=event,
            source="note:n1",
            before={"text": "old"},
            after={"text": event},
            actor="user",
            now=now,
        )

    def extract(self):
        batch = self.store.pending("u")[0]
        self.assertTrue(
            self.store.commit(
                batch, [{"text": "Compare 4-bit and 8-bit", "evidence": [batch["events"][0]["id"]]}]
            )
        )
        return batch

    def test_schema_is_read_only_when_current_and_preserves_extra_columns(self):
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute(
                "ALTER TABLE perception_scoped_objects ADD COLUMN user_extra TEXT DEFAULT 'retained'"
            )
        self.observe()
        self.assertFalse(MemoryStore.inspect_schema(self.database).needs_write)
        with patch(
            "service.perception.store.transaction", side_effect=AssertionError("unexpected DDL")
        ):
            MemoryStore(self.database)
        with closing(sqlite3.connect(self.database)) as db, db:
            self.assertEqual(
                db.execute("SELECT user_extra FROM perception_scoped_objects").fetchone()[0],
                "retained",
            )
        missing = Path(self.temp.name) / "absent.sqlite3"
        self.assertTrue(MemoryStore.inspect_schema(missing).needs_write)
        self.assertFalse(missing.exists())

    def test_event_weights_are_deterministic_and_repetition_is_bounded(self):
        self.observe("read", action="page", now=1000)
        self.observe("edit", now=1001)
        self.observe("repeat", now=1002)
        rows = self.store.observations("u")["records"]
        self.assertEqual([r["operation_weight"] for r in rows], [2.0, 2.0, 0.2])
        self.assertEqual([r["effective_weight"] for r in rows], [0.0, 1.8, 0.2])
        self.assertTrue(all(r["weight_policy_version"] for r in rows))
        self.assertEqual(self.store.objects("u", now=1002)[0]["bucket_weight"], 2.0)
        batch = self.store.pending("u")[0]
        ids = [e["id"] for e in batch["events"]]
        self.store.commit(batch, [{"text": "constraint", "evidence": ids + ids}])
        memory = self.store.records("u")["records"][0]
        self.assertEqual(memory["source_support"], 2.0)
        self.assertEqual(len(memory["evidence"]), len(ids))

    def test_old_weights_backfill_preserves_lifecycle_and_user_columns(self):
        self.observe()
        self.extract()
        before = self.store.objects("u", now=1000)
        with sqlite3.connect(self.database) as db:
            for column in (
                "operation_weight",
                "effective_weight",
                "weight_policy_version",
                "weight_window",
            ):
                db.execute(f"ALTER TABLE perception_events DROP COLUMN {column}")
            db.execute("ALTER TABLE user_memories DROP COLUMN source_support")
            db.execute("ALTER TABLE perception_events ADD COLUMN custom TEXT DEFAULT 'keep'")
        self.assertTrue(MemoryStore.inspect_schema(self.database).needs_write)
        migrated = MemoryStore(self.database)
        self.assertFalse(MemoryStore.inspect_schema(self.database).needs_write)
        self.assertEqual(migrated.objects("u", now=1000), before)
        self.assertEqual(migrated.observations("u")["records"][0]["operation_weight"], 2.0)
        self.assertEqual(migrated.records("u")["records"][0]["source_support"], 2.0)
        with sqlite3.connect(self.database) as db:
            self.assertEqual(
                db.execute("SELECT custom FROM perception_events").fetchone()[0], "keep"
            )

    def test_binary_edits_reinforce_without_fabricated_text(self):
        MemoryService(self.store, Mock()).capture_artifact(
            owner="u",
            kind="artifact",
            object_id="s:a",
            project_id="",
            action="edit",
            event_id="binary",
            source="a",
            actor="user",
            before=b"PK\xffold",
            after=b"PK\xffnew",
            before_revision="a",
            after_revision="b",
            media_type="application/zip",
        )
        event = self.store.pending("u")[0]["events"][0]
        self.assertEqual(event["payload"]["after"]["content_unavailable"], "binary_format")
        self.assertNotIn("text", event["payload"]["after"])

    def test_long_artifact_tail_edits_retain_actual_change_content(self):
        prefix = "Existing AI output.\n" * 1500
        MemoryService(self.store, Mock()).capture_artifact(
            owner="u",
            kind="artifact",
            object_id="s:a",
            project_id="",
            action="edit",
            event_id="tail",
            source="a",
            actor="user",
            before=(prefix + "All models are accurate.\n").encode(),
            after=(prefix + "Compare CSI at high rainfall thresholds.\n").encode(),
            before_revision="a",
            after_revision="b",
            media_type="text/markdown",
        )
        event = self.store.pending("u")[0]["events"][0]
        after = event["payload"]["after"]
        self.assertIn("Compare CSI at high rainfall thresholds.", after["content_delta"])
        self.assertIn("All models are accurate.", after["content_delta"])
        self.assertTrue(after["text_truncated"])

    def test_disabled_capture_and_excluded_objects(self):
        self.store.configure("u", False)
        self.assertIsNone(self.observe())
        self.assertEqual(self.store.pending("u"), [])
        self.store.configure("u", True)
        with self.assertRaises(ValueError):
            self.store.observe(
                owner="u",
                kind="project",
                object_id="f",
                project_id="p",
                action="edit",
                event_id="bad",
                source="f",
                before={},
                after={},
                actor="user",
                now=1000,
            )

    def test_restart_dedup_and_subjective_weight(self):
        self.observe()
        first = self.store.objects("u", now=1000)[0]
        self.observe()
        self.assertEqual(self.store.objects("u", now=1000)[0]["strength"], first["strength"])
        self.observe("r1", "other", "scroll")
        objects = {o["object_id"]: o for o in self.store.objects("u", now=1000)}
        self.assertGreater(objects["paper"]["strength"], objects["other"]["strength"])
        reopened = MemoryStore(self.database)
        self.assertEqual(len(reopened.objects("u", now=1000)), 2)

    def test_rehearsal_is_bounded_and_delays_forgetting(self):
        self.observe("r1", action="scroll")
        first = self.store.objects("u", now=1000)[0]
        for i in range(10):
            self.observe(f"r{i + 2}", action="scroll", now=1001 + i)
        self.assertEqual(self.store.objects("u", now=1010)[0]["half_life"], first["half_life"])
        self.observe("return", action="page", now=1000 + 86400)
        repeated = self.store.objects("u", now=1000 + 86400)[0]
        self.assertGreater(repeated["half_life"], first["half_life"])
        self.assertLess(self.store.objects("u", now=1000 + 86400 * 1000)[0]["strength"], 0.01)

    def test_scope_summary_and_reads_do_not_rehearse(self):
        self.observe()
        self.extract()
        self.assertIn("4-bit", self.store.summary("u", "p", "compare", [], now=1000))
        self.assertEqual(self.store.summary("other", "p", "", [], now=1000), "")
        self.assertEqual(self.store.summary("u", "other", "", [], now=1000), "")
        before = self.store.objects("u", now=1000)[0]
        self.store.summary("u", "p", "", [], now=1000 + 100)
        self.assertEqual(self.store.objects("u", now=1000)[0], before)
        # Authored literature attention stays available without lookup rehearsal.
        self.assertEqual(self.store.summary("u", "p", "", [], now=1000 + 86400 * 1000), "")

    def test_new_edit_invalidates_old_summary_and_stale_extraction(self):
        self.observe()
        self.extract()
        self.observe("e2", now=2000)
        self.assertEqual(self.store.summary("u", "p", "", [], now=2000), "")
        batch = self.store.pending("u")[0]
        self.observe("e3", now=3000)
        self.assertFalse(self.store.commit(batch, []))
        self.assertTrue(self.store.pending("u"))

    def test_invalid_evidence_is_atomic_and_empty_result_keeps_memory(self):
        self.observe()
        batch = self.store.pending("u")[0]
        with self.assertRaises(ValueError):
            self.store.commit(batch, [{"text": "unsupported", "evidence": [999999]}])
        self.assertTrue(self.store.pending("u"))
        self.extract()
        self.observe("e2", now=2000)
        self.assertTrue(self.store.commit(self.store.pending("u")[0], []))
        self.assertEqual(self.store.records("u", project_id="p")["total"], 1)

    def test_source_withdrawal_removes_memories_and_unprocessed_old_evidence(self):
        self.observe()
        self.extract()
        self.observe("pending", now=1100)
        self.store.observe(
            owner="u",
            kind="literature",
            object_id="paper",
            project_id="p",
            action="edit",
            event_id="remove-source",
            source="note:n1",
            before={},
            after={"deleted": True},
            actor="user",
            now=1200,
        )
        self.assertEqual(self.store.records("u")["total"], 1)
        self.assertFalse(self.store.records("u")["records"][0]["active"])
        pending = self.store.pending("u")[0]
        self.assertEqual([event["event_id"] for event in pending["events"]], ["remove-source"])

    def test_source_deletion_while_disabled_cannot_reappear_on_enable(self):
        self.observe()
        self.extract()
        self.store.configure("u", False)
        self.store.observe(
            owner="u",
            kind="literature",
            object_id="paper",
            project_id="p",
            action="edit",
            event_id="delete",
            source="note:n1",
            before={},
            after={"deleted": True},
            actor="user",
            now=1100,
        )
        self.store.configure("u", True)
        self.assertEqual(self.store.records("u")["total"], 1)
        self.assertFalse(self.store.records("u")["records"][0]["active"])
        self.assertFalse(self.store.pending("u"))

    def test_observation_inspector_reads_pending_and_processed_without_mutation(self):
        self.observe("first")
        self.extract()
        self.observe("second", now=1001)
        self.store.configure("u", False)
        page = self.store.observations("u", limit=1)
        self.assertEqual(page["total"], 2)
        self.assertEqual(page["records"][0]["processed"], 0)
        self.assertIsInstance(page["records"][0]["payload"], dict)
        self.assertNotIn("owner", page["records"][0])
        older = self.store.observations("u", before_id=page["next_cursor"], limit=1)
        self.assertEqual(older["records"][0]["processed"], 1)
        self.assertIsNone(older["next_cursor"])
        self.assertEqual(self.store.observations("other")["records"], [])

    def test_inspector_pagination_owner_scope_and_disabled_visibility(self):
        for i in range(3):
            obj = f"paper-{i}"
            self.observe(str(i), obj=obj)
            batch = self.store.pending("u", objects=[("literature", obj)])[0]
            self.store.commit(batch, [{"text": str(i), "evidence": [batch["events"][0]["id"]]}])
        before = self.store.objects("u", now=1000)
        self.store.configure("u", False)
        first = self.store.records("u", limit=2)
        self.assertEqual(first["total"], 3)
        self.assertEqual(len(first["records"]), 2)
        second = self.store.records("u", before_id=first["next_cursor"], limit=2)
        self.assertEqual(len(second["records"]), 1)
        self.assertIsNone(second["next_cursor"])
        self.assertEqual(self.store.records("other")["records"], [])
        memory_id = first["records"][0]["id"]
        self.assertIsNone(self.store.evidence("other", memory_id))
        evidence = self.store.evidence("u", memory_id)
        assert evidence is not None
        self.assertEqual(len(evidence), 1)
        self.assertEqual(self.store.objects("u", now=1000), before)

    def test_cleanup_retains_inactive_searchable_reading_memory_and_archives_citation(self):
        self.observe(action="page")
        self.extract()
        result = self.store.cleanup("u", now=1000 + 86400 * 1000)
        self.assertEqual(result["memories"], 0)
        self.assertGreater(result["events"], 0)
        record = self.store.records("u", project_id="p", query="4-bit")["records"][0]
        self.assertFalse(record["active"])
        self.assertFalse(record["persistent"])
        self.assertTrue(record["scope_valid"])
        self.assertEqual(len(self.store.evidence("u", record["id"])), 1)
        self.assertEqual(len(self.store.archives("u", "literature", "paper", "p")), 1)
        self.assertEqual(self.store.summary("u", "p", "", [], now=1000 + 86400 * 1000), "")


class Transport:
    def __init__(self, output, status=ModelInvocationStatus.COMPLETED):
        self.output, self.status = output, status

    def available(self):
        return True

    async def cancel(self, *, invocation_id: str, owner_id: str):
        return ModelInvocationResult(invocation_id, ModelInvocationStatus.CANCELLED)

    async def invoke(self, request, **kwargs):
        return ModelInvocationResult(
            request.invocation_id,
            self.status,
            output_text="{}" if request.purpose == "memory.profile" else self.output,
        )


class ExtractionContracts(unittest.IsolatedAsyncioTestCase):
    async def test_authorized_missing_file_uses_archive_but_permission_denial_never_falls_back(
        self,
    ):
        with tempfile.TemporaryDirectory() as directory:
            store = MemoryStore(Path(directory) / "m.sqlite3")
            store.configure("u", True)
            identifier = store.observe(
                owner="u",
                kind="artifact",
                object_id="s:a",
                project_id="p",
                action="edit",
                event_id="e",
                source="a",
                before={"text": "old"},
                after={"text": "corrected", "revision": "b"},
                actor="user",
                locator={"title": "draft.md", "path": "draft.md"},
            )
            provider = Transport(
                json.dumps({"memories": [{"text": "corrected #1", "evidence": [identifier]}]})
            )
            context = {
                "title": "draft.md",
                "path": "draft.md",
                "context_unavailable": True,
                "reason": "source_file_missing",
            }
            service = MemoryService(
                store,
                provider,
                context=lambda *_: dict(context),
                metadata=lambda *_: dict(context),
                resolve=lambda *_: "p",
            )
            status = service.source_status("u", "artifact", "s:a", "p")
            self.assertEqual(status["status"], "archived")
            self.assertEqual(status["reason"], "source_file_missing")
            result = await service.consolidate("u", user_id="u", project_id="p")
            self.assertEqual(result["processed"], 1)
            self.assertEqual(result["errors"], [])

            def denied(*args):
                raise PermissionError("revoked")

            service.metadata = denied
            service.context = denied
            with self.assertRaises(PermissionError):
                service.source_status("u", "artifact", "s:a", "p")
            with self.assertRaises(PermissionError):
                service.extraction_context("u", "artifact", "s:a", "p")

    async def test_bulk_rebuild_has_file_time_and_weight_input_and_preserves_failed_files(self):
        with tempfile.TemporaryDirectory() as directory:
            store = MemoryStore(Path(directory) / "m.sqlite3")
            store.configure("u", True)
            for kind, obj, project in [
                ("literature", "paper", ""),
                ("artifact", "session:artifact", "p"),
            ]:
                identifier = store.observe(
                    owner="u",
                    kind=kind,
                    object_id=obj,
                    project_id=project,
                    action="comment",
                    event_id=obj,
                    source="note",
                    before={},
                    after={"text": "这里的实验足够吗？"},
                    actor="user",
                )
                batch = store.pending("u", objects=[(kind, obj)])[0]
                store.commit(batch, [{"text": "old memory", "evidence": [identifier]}])
            seen = []

            class FocusTransport(Transport):
                async def invoke(self, request, **kwargs):
                    payload = json.loads(request.input_text)
                    seen.append(payload)
                    if payload["file"]["kind"] == "artifact":
                        return ModelInvocationResult(
                            request.invocation_id, ModelInvocationStatus.FAILED
                        )
                    operation = payload["file"]["operations"][0]
                    return ModelInvocationResult(
                        request.invocation_id,
                        ModelInvocationStatus.COMPLETED,
                        output_text=json.dumps(
                            {
                                "memories": [
                                    {
                                        "text": "关注部分：实验评估；用户在批注中询问实验是否充分。",
                                        "evidence": [operation["evidence_id"]],
                                    }
                                ]
                            }
                        ),
                    )

            service = MemoryService(
                store,
                FocusTransport(""),
                context=lambda *_: {"title": "Paper", "abstract": "Source abstract"},
            )
            result = await service.rebuild(
                "u", user_id="u", resolve=lambda owner, kind, obj: "p" if kind == "artifact" else ""
            )
            self.assertEqual(result["total"], 2)
            self.assertEqual(result["completed"], 1)
            self.assertTrue(result["errors"])
            self.assertEqual(len(seen), 2)
            operation = seen[0]["file"]["operations"][0]
            self.assertIn("time_utc", operation)
            self.assertIsNone(operation["duration"])
            self.assertEqual(operation["importance"]["category_weight"], 2)
            self.assertIn("extraction_time_utc", seen[0])
            self.assertIn("实验足够", operation["content"]["after"]["text"])
            rows = store.records("u")["records"]
            self.assertEqual(len(rows), 2)
            self.assertEqual(next(r for r in rows if r["kind"] == "artifact")["text"], "old memory")
            self.assertEqual(store.observations("u")["total"], 2)

    async def test_file_context_and_operation_weights_reach_model_and_changed_context_cannot_commit(
        self,
    ):
        with tempfile.TemporaryDirectory() as directory:
            store = MemoryStore(Path(directory) / "m.sqlite3")
            store.configure("u", True)
            event = store.observe(
                owner="u",
                kind="literature",
                object_id="paper",
                project_id="",
                action="comment",
                event_id="e",
                source="note:n1",
                before={},
                after={"text": "核对高雨强阈值"},
                actor="user",
            )
            context = {"title": "ConvLSTM", "abstract": "Precipitation nowcasting", "revision": "a"}
            seen = []

            class InspectingTransport(Transport):
                async def invoke(self, request, **kwargs):
                    seen.append(request)
                    context["revision"] = "b"
                    return await super().invoke(request, **kwargs)

            provider = InspectingTransport(
                json.dumps(
                    {"memories": [{"text": "用户写下核对高雨强阈值的问题", "evidence": [event]}]}
                )
            )
            service = MemoryService(store, provider, context=lambda *_: dict(context))
            result = await service.consolidate("u", user_id="u", objects=[("literature", "paper")])
            payload = json.loads(seen[0].input_text)
            self.assertEqual(payload["file"]["context"]["abstract"], "Precipitation nowcasting")
            self.assertEqual(payload["file"]["operations"][0]["importance"]["category_weight"], 2)
            self.assertIn("核对高雨强阈值", seen[0].input_text)
            self.assertIn("memory_source_changed", result["errors"])
            self.assertEqual(store.records("u")["total"], 0)
            self.assertTrue(store.pending("u"))

    async def test_extraction_time_budget_leaves_slow_work_pending(self):
        with tempfile.TemporaryDirectory() as directory:
            store = MemoryStore(Path(directory) / "m.sqlite3")
            store.configure("u", True)
            store.observe(
                owner="u",
                kind="literature",
                object_id="paper",
                project_id="p",
                action="edit",
                event_id="e",
                source="note",
                before={},
                after={"text": "constraint"},
                actor="user",
            )

            class SlowTransport(Transport):
                async def invoke(self, request, **kwargs):
                    await asyncio.sleep(60)
                    return await super().invoke(request, **kwargs)

            service = MemoryService(store, SlowTransport('{"memories":[]}'))
            result = await asyncio.wait_for(
                service.consolidate("u", user_id="u", project_id="p", budget_seconds=0.01), 1
            )
            self.assertTrue(result["errors"])
            self.assertEqual(result["processed"], 0)
            self.assertTrue(store.pending("u"))
            self.assertFalse(service.status("u", "p", [("literature", "paper")])["busy"])

    async def test_failed_or_malformed_model_output_keeps_evidence_pending(self):
        with tempfile.TemporaryDirectory() as directory:
            store = MemoryStore(Path(directory) / "m.sqlite3")
            store.configure("u", True)
            store.observe(
                owner="u",
                kind="literature",
                object_id="paper",
                project_id="p",
                action="edit",
                event_id="e",
                source="note",
                before={},
                after={"text": "compare 4 and 8"},
                actor="user",
            )
            for output, status in [
                ("oops", ModelInvocationStatus.COMPLETED),
                ("", ModelInvocationStatus.FAILED),
                (
                    '{"memories":[{"text":"invented","evidence":[999]}]}',
                    ModelInvocationStatus.COMPLETED,
                ),
            ]:
                service = MemoryService(store, Transport(output, status))
                result = await service.consolidate("u", user_id="u", project_id="p")
                self.assertTrue(result["errors"])
                self.assertTrue(store.pending("u"))
                self.assertEqual(store.summary("u", "p", "", []), "")
            event = store.pending("u")[0]["events"][0]["id"]
            service = MemoryService(
                store,
                Transport(
                    json.dumps(
                        {"memories": [{"text": "Compare 4-bit and 8-bit", "evidence": [event]}]}
                    )
                ),
            )
            result = await service.consolidate("u", user_id="u", project_id="p")
            self.assertEqual(result["processed"], 1)
            self.assertFalse(store.pending("u"))
            self.assertIn("4-bit", store.summary("u", "p", "", []))

    async def test_other_project_is_not_sent_to_model(self):
        with tempfile.TemporaryDirectory() as directory:
            store = MemoryStore(Path(directory) / "m.sqlite3")
            store.configure("u", True)
            store.observe(
                owner="u",
                kind="literature",
                object_id="paper",
                project_id="secret",
                action="edit",
                event_id="e",
                source="note",
                before={},
                after={"text": "private"},
                actor="user",
            )
            service = MemoryService(store, Transport('{"memories":[]}'))
            result = await service.consolidate("u", user_id="u", project_id="other")
            self.assertEqual(result["processed"], 0)
            self.assertTrue(store.pending("u"))


class MemoryApiContracts(unittest.TestCase):
    def test_rebuild_route_covers_more_than_eight_files_and_disabled_does_not_invoke(self):
        with tempfile.TemporaryDirectory() as directory:
            store = MemoryStore(Path(directory) / "m.sqlite3")
            store.configure("local", True)
            for index in range(9):
                store.observe(
                    owner="local",
                    kind="literature",
                    object_id=f"paper-{index}",
                    project_id="",
                    action="comment",
                    event_id=str(index),
                    source="note",
                    before={},
                    after={"text": "关注实验评价"},
                    actor="user",
                )
            calls = []

            class FocusTransport(Transport):
                async def invoke(self, request, **kwargs):
                    file = json.loads(request.input_text)["file"]
                    calls.append(file["object_id"])
                    return ModelInvocationResult(
                        request.invocation_id,
                        ModelInvocationStatus.COMPLETED,
                        output_text=json.dumps(
                            {
                                "memories": [
                                    {
                                        "text": "关注实验评价",
                                        "evidence": [file["operations"][0]["evidence_id"]],
                                    }
                                ]
                            }
                        ),
                    )

            app = FastAPI()
            app.state.auth_enabled = False
            register_memory_routes(
                app,
                MemoryService(store, FocusTransport("")),
                resolve=lambda *_: "",
                activities=Activities(),
            )
            with TestClient(app) as client:
                for _ in range(2):
                    response = client.post("/api/serve/perception/rebuild")
                    self.assertEqual(response.status_code, 200)
                    self.assertEqual(response.json()["completed"], 9)
                    self.assertFalse(response.json()["errors"])
                    self.assertEqual(store.records("local")["total"], 9)
                self.assertEqual(len(calls), 18)
                store.configure("local", False)
                self.assertEqual(
                    client.post("/api/serve/perception/rebuild").json()["completed"], 0
                )
                self.assertEqual(len(calls), 18)

    def test_delivery_failure_is_retryable_and_scope_does_not_expose_owner_or_path(self):
        with tempfile.TemporaryDirectory() as directory:
            store = MemoryStore(Path(directory) / "m.sqlite3")
            store.configure("local", True)
            service = MemoryService(store, Mock())
            app = FastAPI()
            app.state.auth_enabled = False
            register_memory_routes(app, service, resolve=lambda *_: "", activities=Activities())
            with TestClient(app) as client:
                scope = client.get("/api/serve/perception/settings").json()["delivery_scope"]
                self.assertEqual(len(scope), 64)
                self.assertNotIn(directory, scope)
                event = {
                    "kind": "literature",
                    "object_id": "paper",
                    "event_id": "retry",
                    "action": "page",
                    "before": {"page": 1},
                    "after": {"page": 2},
                }
                self.assertEqual(
                    client.post(
                        "/api/serve/perception/reading",
                        json={**event, "delivery_scope": "another-owner"},
                    ).status_code,
                    409,
                )
                event["delivery_scope"] = scope
                with patch.object(store, "observe", side_effect=sqlite3.OperationalError("busy")):
                    self.assertEqual(
                        client.post("/api/serve/perception/reading", json=event).status_code, 503
                    )
                self.assertEqual(
                    client.post("/api/serve/perception/reading", json=event).status_code, 200
                )
                self.assertEqual(
                    client.post("/api/serve/perception/reading", json=event).status_code, 200
                )
                self.assertEqual(store.observations("local")["total"], 1)

    def test_visits_preserve_timing_and_wait_for_explicit_memory_extraction(self):
        with tempfile.TemporaryDirectory() as directory:
            store = MemoryStore(Path(directory) / "m.sqlite3")
            store.configure("local", True)
            service = MemoryService(store, Transport('{"memories":[]}'))
            app = FastAPI()
            app.state.auth_enabled = False

            def resolve(owner, kind, object_id):
                if object_id != "paper":
                    raise ValueError("missing")
                return ""

            register_memory_routes(app, service, resolve=resolve, activities=Activities())
            with TestClient(app) as client:
                event = {
                    "kind": "literature",
                    "object_id": "paper",
                    "event_id": "visit-open",
                    "action": "open",
                    "visit_id": "visit1",
                    "reason": "visible",
                    "started_at": 1000,
                    "ended_at": 1000,
                    "visible_ms": 0,
                    "active_ms": 0,
                    "interaction_count": 0,
                }
                response = client.post("/api/serve/perception/visits", json=event)
                self.assertEqual(response.status_code, 200, response.text)
                closed = {
                    **event,
                    "event_id": "visit-close",
                    "action": "close",
                    "reason": "background",
                    "ended_at": 1090,
                    "visible_ms": 90000,
                    "active_ms": 60000,
                }
                self.assertEqual(
                    client.post("/api/serve/perception/visits", json=closed).status_code, 200
                )
                self.assertEqual(
                    client.post("/api/serve/perception/visits", json=closed).status_code, 200
                )
                rows = store.observations("local")["records"]
                self.assertEqual(len(rows), 2)
                self.assertTrue(
                    all(r["operation_weight"] == r["effective_weight"] == 0 for r in rows)
                )
                self.assertEqual(rows[0]["payload"]["after"]["active_ms"], 60000)
                pending = store.pending("local", project_id="")
                self.assertEqual(len(pending), 1)
                self.assertEqual(pending[0]["project_id"], "")
                self.assertEqual(
                    [event["action"] for event in pending[0]["events"]], ["open", "close"]
                )
                self.assertEqual(store.pending("local", project_id="other"), [])
                self.assertEqual(store.records("local")["total"], 0)
                self.assertEqual(
                    client.post(
                        "/api/serve/perception/visits", json={**closed, "active_ms": 90001}
                    ).status_code,
                    422,
                )
                self.assertEqual(
                    client.post(
                        "/api/serve/perception/visits", json={**closed, "object_id": "missing"}
                    ).status_code,
                    404,
                )
                self.assertEqual(
                    client.post(
                        "/api/serve/perception/visits", json={**closed, "action": "edit"}
                    ).status_code,
                    422,
                )
                client.put("/api/serve/perception/settings", json={"enabled": False})
                client.post("/api/serve/perception/visits", json={**closed, "event_id": "disabled"})
                self.assertEqual(len(store.observations("local")["records"]), 2)

    def test_note_save_and_delete_capture_but_failed_write_does_not(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            repo = LiteratureRepository(root / "literature.sqlite3")
            repo.save(LiteratureItem(id="paper", title="Paper"))
            store = MemoryStore(root / "memory.sqlite3")
            store.configure("local", True)
            service = MemoryService(store, Transport('{"memories":[]}'))
            app = FastAPI()
            app.state.auth_enabled = False
            app.state.perception = service
            with patch("service.literature.api.catalogue.LiteratureRepository", return_value=repo):
                register_global_routes(app, catalogue_repository=repo)
                with TestClient(app) as client:
                    response = client.post(
                        "/api/v1/literatures/paper/notes",
                        json={"text": "Compare 4-bit and 8-bit", "title": "Constraints"},
                    )
                    self.assertEqual(response.status_code, 201, response.text)
                    note = response.json()
                    self.assertEqual(len(store.pending("local")[0]["events"]), 1)
                    response = client.patch(
                        f"/api/v1/literatures/paper/notes/{note['id']}",
                        json={"text": "wrong", "version": 999},
                    )
                    self.assertNotEqual(response.status_code, 200)
                    self.assertEqual(len(store.pending("local")[0]["events"]), 1)
                    response = client.delete(f"/api/v1/literatures/paper/notes/{note['id']}")
                    self.assertEqual(response.status_code, 200, response.text)
                    self.assertEqual(len(store.pending("local")[0]["events"]), 1)
                    self.assertEqual(service.capture_failures, 0)

    def test_inspector_routes_paginate_and_do_not_call_the_model(self):
        with tempfile.TemporaryDirectory() as directory:
            store = MemoryStore(Path(directory) / "m.sqlite3")
            store.configure("local", True)
            store.observe(
                owner="local",
                kind="literature",
                object_id="paper",
                project_id="",
                action="edit",
                event_id="e",
                source="note",
                before={},
                after={"text": "constraint"},
                actor="user",
            )
            batch = store.pending("local")[0]
            store.commit(batch, [{"text": "constraint", "evidence": [batch["events"][0]["id"]]}])
            provider = Mock()
            app = FastAPI()
            register_memory_routes(
                app,
                MemoryService(
                    store,
                    provider,
                    metadata=lambda *_: {"title": "Available fixture", "path": "fixture.md"},
                ),
                resolve=lambda *_: "",
                activities=Activities(),
            )
            with TestClient(app) as client:
                observations = client.get("/api/serve/perception/observations?limit=1")
                self.assertEqual(observations.status_code, 200)
                self.assertEqual(
                    observations.json()["records"][0]["payload"]["after"]["text"], "constraint"
                )
                self.assertEqual(
                    client.get("/api/serve/perception/observations?limit=1000").status_code, 422
                )
                records = client.get("/api/serve/perception/memories?limit=1")
                self.assertEqual(records.status_code, 200)
                identifier = records.json()["records"][0]["id"]
                self.assertTrue(records.json()["records"][0]["source"]["archived"])
                self.assertEqual(
                    client.get("/api/serve/perception/memories?q=constraint").json()["total"], 1
                )
                self.assertEqual(
                    client.get("/api/serve/perception/memories?q=absent").json()["total"], 0
                )
                evidence = client.get(
                    f"/api/serve/perception/memories/{identifier}/evidence"
                ).json()
                self.assertEqual(evidence["archives"][0]["after"]["text"], "constraint")
                self.assertIsNone(evidence["archives"][0]["path"])
                self.assertEqual(
                    client.get(f"/api/serve/perception/memories/{identifier}/evidence").status_code,
                    200,
                )
                self.assertEqual(
                    client.get("/api/serve/perception/memories?limit=1000").status_code, 422
                )
                preview = client.post(
                    "/api/serve/perception/summary",
                    json={"object": {"kind": "literature", "object_id": "paper"}},
                )
                self.assertEqual(preview.json()["summary"], "")
                self.assertEqual(preview.json()["source_count"], 1)
                client.put("/api/serve/perception/settings", json={"enabled": False})
                self.assertEqual(client.get("/api/serve/perception/memories").json()["total"], 1)
                self.assertEqual(
                    client.post(
                        "/api/serve/perception/summary",
                        json={"object": {"kind": "literature", "object_id": "paper"}},
                    ).json()["summary"],
                    "",
                )
                provider.invoke.assert_not_called()

    def test_perception_clear_returns_the_file_conflict_code(self):
        app = FastAPI()
        app.state.auth_enabled = False
        service = Mock()
        service.clear_group.side_effect = ValueError("memory_projection_invalid")
        register_memory_routes(app, service, resolve=Mock(), activities=Activities())
        with TestClient(app) as client:
            response = client.post("/api/serve/perception/groups/global/clear")
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["detail"], "memory_projection_invalid")

    def test_reading_route_checks_identity_and_rejects_fake_edits(self):
        with tempfile.TemporaryDirectory() as directory:
            store = MemoryStore(Path(directory) / "m.sqlite3")
            service = MemoryService(store, Transport('{"memories":[]}'))
            app = FastAPI()
            app.state.auth_enabled = False

            def resolve(owner, kind, object_id):
                if object_id != "paper":
                    raise ValueError("missing")
                return ""

            register_memory_routes(app, service, resolve=resolve, activities=Activities())
            with TestClient(app) as client:
                self.assertFalse(client.get("/api/serve/perception/settings").json()["enabled"])
                client.put("/api/serve/perception/settings", json={"enabled": True})
                event = {
                    "kind": "literature",
                    "object_id": "paper",
                    "event_id": "e1",
                    "action": "scroll",
                    "before": {"page": 1},
                    "after": {"page": 2},
                }
                self.assertEqual(
                    client.post("/api/serve/perception/reading", json=event).status_code, 200
                )
                self.assertEqual(
                    client.post(
                        "/api/serve/perception/reading", json={**event, "action": "edit"}
                    ).status_code,
                    422,
                )
                self.assertEqual(
                    client.post(
                        "/api/serve/perception/reading", json={**event, "object_id": "missing"}
                    ).status_code,
                    404,
                )
                pending = store.pending("local", project_id="")
                self.assertEqual(len(pending), 1)
                self.assertEqual(pending[0]["project_id"], "")
                self.assertEqual([event["action"] for event in pending[0]["events"]], ["scroll"])
                self.assertEqual(store.pending("local", project_id="other"), [])
                self.assertEqual(len(store.objects("local")), 1)


if __name__ == "__main__":
    unittest.main()
