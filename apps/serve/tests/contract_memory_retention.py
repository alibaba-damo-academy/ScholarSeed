"""Bounded raw perception with independent evidence and deterministic ranking."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from service.perception.store import MemoryStore
from service.persistence.project import reader, transaction


class RetentionContracts(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.store = MemoryStore(Path(self.temp.name) / "memory.sqlite3")
        self.store.configure("u", True)

    def observe(
        self,
        event,
        *,
        kind="literature",
        action="page",
        project="",
        occurred=1000,
        actor="user",
        source=None,
    ):
        return self.store.observe(
            owner="u",
            kind=kind,
            object_id="paper",
            project_id=project,
            action=action,
            event_id=str(event),
            source=source or str(event),
            before={},
            after={"text": str(event)},
            actor=actor,
            now=occurred,
        )

    def test_actual_2001_boundary_is_per_owner_across_scopes(self):
        for index in range(2001):
            self.observe(index, project="p" if index % 2 else "", occurred=1000 + index)
        page = self.store.observations("u", limit=100, now=4000)
        self.assertEqual(page["total"], 2000)
        self.assertEqual(page["retention_limit"], 2000)
        self.assertEqual(page["ranking_policy"], "time-category-v1")
        self.assertEqual(self.store.archives("u", "literature", "paper", ""), [])
        self.store.configure("other", True)
        self.store.observe(
            owner="other",
            kind="literature",
            object_id="paper",
            project_id="",
            action="page",
            event_id="0",
            source="reader",
            before={},
            after={},
            actor="user",
            now=1000,
        )
        self.assertEqual(self.store.observations("other")["total"], 1)

    def test_time_category_ranking_pagination_and_expired_anchor(self):
        with patch("service.perception.store.MAX_OBSERVATIONS", 3):
            older_edit = self.observe("edit", action="edit", occurred=1000)
            read = self.observe("read", occurred=1001)
            assistant = self.observe("assistant", action="edit", occurred=1002, actor="assistant")
            page = self.store.observations("u", limit=1, now=1003)
            self.assertEqual(page["records"][0]["id"], older_edit)
            self.assertGreater(page["records"][0]["priority_score"], 2.99)
            following = self.store.observations(
                "u", before_id=page["next_cursor"], limit=2, now=1003
            )
            self.assertEqual([r["id"] for r in following["records"]], [read, assistant])
            self.observe("new", occurred=1003)
            expired = self.store.observations("u", before_id=assistant, now=1003)
            self.assertTrue(expired["cursor_expired"])
            self.assertEqual(expired["records"], [])

    def test_trim_preserves_pending_exactly_once_and_replay_does_not_reinforce(self):
        with patch("service.perception.store.MAX_OBSERVATIONS", 1):
            old = self.observe("valuable", action="edit", occurred=1000, source="note")
            self.observe("new", occurred=1000 + 86400 * 100)
            self.assertNotIn(old, [r["id"] for r in self.store.observations("u")["records"]])
            batch = self.store.pending("u")[0]
            self.assertIn(old, [e["id"] for e in batch["events"]])
            before = self.store.objects("u", now=1000)
            self.assertIsNone(self.observe("valuable", action="edit", occurred=1000, source="note"))
            self.assertEqual(self.store.objects("u", now=1000), before)
            self.assertTrue(
                self.store.commit(batch, [{"text": "important correction", "evidence": [old]}])
            )
            memory = self.store.records("u")["records"][0]
            self.assertTrue(memory["scope_valid"])
            self.assertEqual([e["id"] for e in self.store.evidence("u", memory["id"])], [old])
            self.assertFalse(
                any(e["id"] == old for b in self.store.pending("u") for e in b["events"])
            )

    def test_withdrawal_finds_archived_references_before_purging(self):
        with patch("service.perception.store.MAX_OBSERVATIONS", 1):
            old = self.observe("old", action="edit", source="note", occurred=1000)
            self.store.commit(
                self.store.pending("u")[0], [{"text": "withdraw me", "evidence": [old]}]
            )
            self.observe("new", occurred=1000 + 86400 * 100)
            self.store.observe(
                owner="u",
                kind="literature",
                object_id="paper",
                project_id="",
                action="edit",
                event_id="withdraw",
                source="note",
                before={},
                after={"deleted": True},
                actor="user",
                now=1000 + 86400 * 101,
            )
            self.assertFalse(self.store.records("u")["records"][0]["active"])
            self.assertNotIn(
                old, [e["id"] for b in self.store.pending("u", rebuild=True) for e in b["events"]]
            )

    def test_cited_reading_and_important_behavior_survive_without_archiving_all_reads(self):
        with patch("service.perception.store.MAX_OBSERVATIONS", 1):
            old = self.observe("cited", occurred=1000)
            self.store.commit(
                self.store.pending("u")[0], [{"text": "observed reading", "evidence": [old]}]
            )
            self.observe("uncited", occurred=1001)
            action = self.observe("setting", kind="behavior", action="confirm", occurred=1002)
            self.observe("future", occurred=1000 + 86400 * 100)
            memory = self.store.records("u")["records"][0]
            self.assertTrue(memory["scope_valid"])
            self.assertFalse(memory["persistent"])
            self.assertIn(action, [e["id"] for b in self.store.pending("u") for e in b["events"]])
            self.assertEqual(len(self.store.archives("u", "literature", "paper", "")), 1)

    def test_replay_of_evicted_read_or_withdrawn_edit_never_reinforces_or_resurrects(self):
        with patch("service.perception.store.MAX_OBSERVATIONS", 1):
            self.observe("read", occurred=1000)
            old = self.observe("edit", action="edit", source="note", occurred=1001)
            self.store.commit(
                self.store.pending("u")[0], [{"text": "withdraw me", "evidence": [old]}]
            )
            self.observe("future", occurred=1000 + 86400 * 100)
            self.store.observe(
                owner="u",
                kind="literature",
                object_id="paper",
                project_id="",
                action="edit",
                event_id="withdraw",
                source="note",
                before={},
                after={"deleted": True},
                actor="user",
                now=1000 + 86400 * 101,
            )
            before = self.store.objects("u", now=1000 + 86400 * 101)
            self.assertIsNone(self.observe("read", occurred=1000 + 86400 * 102))
            self.assertIsNone(
                self.observe("edit", action="edit", source="note", occurred=1000 + 86400 * 103)
            )
            self.assertEqual(self.store.objects("u", now=1000 + 86400 * 101), before)
            self.assertFalse(self.store.records("u")["records"][0]["active"])

    def test_zero_gain_correction_remains_pending_and_weighted(self):
        with patch("service.perception.store.MAX_OBSERVATIONS", 1):
            self.observe("edit-one", action="edit", occurred=1000)
            correction = self.observe("edit-two", action="edit", occurred=1001)
            self.observe("future", occurred=1000 + 86400 * 100)
            event = next(
                e for b in self.store.pending("u") for e in b["events"] if e["id"] == correction
            )
            self.assertEqual(event["effective_weight"], 0)
            self.assertEqual(event["operation_weight"], 2)
            self.assertEqual(self.store.pending_count("u", "", [("literature", "paper")]), 3)
            self.assertEqual(self.store.watermark("u"), self.store.pending_stamp("u")[1])

    def test_equal_rank_ties_use_latest_id_and_clock_only_changes_score(self):
        first = self.observe("first", occurred=1000)
        second = self.observe("second", occurred=1000)
        initial = self.store.observations("u", now=1000)
        later = self.store.observations("u", now=1000 + 86400 * 7)
        self.assertEqual([r["id"] for r in initial["records"]], [second, first])
        self.assertEqual([r["id"] for r in later["records"]], [second, first])
        self.assertAlmostEqual(
            later["records"][0]["priority_score"], initial["records"][0]["priority_score"] / 2
        )

    def test_cleanup_preserves_important_pending_even_without_cap_pressure(self):
        identifier = self.observe("important", kind="behavior", action="confirm", occurred=1000)
        self.store.cleanup("u", now=1000 + 86400 * 1000)
        self.assertIn(identifier, [e["id"] for b in self.store.pending("u") for e in b["events"]])

    def test_additive_upgrade_backfills_evidence_and_receipts_before_trim(self):
        old = self.observe("old-note", action="edit", source="note", occurred=1000)
        self.store.commit(self.store.pending("u")[0], [{"text": "durable note", "evidence": [old]}])
        self.observe("recent", occurred=1000 + 86400 * 100)
        with transaction(self.store.database, immediate=True) as db:
            db.execute("DROP TABLE perception_receipts")
            db.execute("ALTER TABLE perception_archives DROP COLUMN event_metadata")
            db.execute("ALTER TABLE perception_archives DROP COLUMN durable")
            db.execute("ALTER TABLE perception_archives ADD COLUMN user_extra TEXT DEFAULT 'keep'")
        with patch("service.perception.store.MAX_OBSERVATIONS", 1):
            upgraded = MemoryStore(self.store.database)
        record = upgraded.records("u")["records"][0]
        self.assertTrue(record["scope_valid"])
        self.assertEqual(record["source_support"], 2)
        self.assertEqual(upgraded.evidence("u", record["id"])[0]["actor"], "user")
        self.assertIsNone(
            upgraded.observe(
                owner="u",
                kind="literature",
                object_id="paper",
                project_id="",
                action="edit",
                event_id="old-note",
                source="note",
                before={},
                after={"text": "old-note"},
                actor="user",
                now=2000,
            )
        )
        with reader(upgraded.database) as db:
            self.assertEqual(
                db.execute("SELECT user_extra FROM perception_archives").fetchone()[0], "keep"
            )

    def test_existing_rows_are_trimmed_on_reopen_and_cleanup(self):
        for index in range(4):
            self.observe(index)
        with patch("service.perception.store.MAX_OBSERVATIONS", 2):
            reopened = MemoryStore(self.store.database)
            self.assertEqual(reopened.observations("u")["total"], 2)
            reopened.cleanup("u", now=1002)
            with reader(reopened.database) as db:
                self.assertEqual(
                    db.execute(
                        "SELECT COUNT(*) FROM perception_events WHERE owner=?", ("u",)
                    ).fetchone()[0],
                    2,
                )


if __name__ == "__main__":
    unittest.main()
