"""Scoped memory contracts against isolated, real SQLite databases."""

from __future__ import annotations

import sqlite3
import tempfile
import time
import unittest
from contextlib import closing
from pathlib import Path

from service.perception.store import MemoryStore


class MemoryScopeContracts(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "memory.sqlite"
        self.store = MemoryStore(self.path)
        self.store.configure("u", True)

    def observe(self, project, event, after=None, now=1000, action="edit"):
        return self.store.observe(
            owner="u",
            kind="literature",
            object_id="paper",
            project_id=project,
            action=action,
            event_id=event,
            source="note",
            before={},
            after=after or {"text": event},
            actor="user",
            now=now,
        )

    def remember(self, project, event, action="edit"):
        identifier = self.observe(project, event, action=action)
        batch = self.store.pending("u", project_id=project)[0]
        self.assertTrue(self.store.commit(batch, [{"text": event, "evidence": [identifier]}]))
        return identifier

    def test_read_only_file_events_wait_for_scoped_commit_without_reinforcement(self):
        self.observe("b", "other-project")
        for action in ("open", "close", "page", "scroll", "zoom"):
            with self.subTest(action=action):
                identifier = self.store.observe(
                    owner="u",
                    kind="literature",
                    object_id=action,
                    project_id="a",
                    action=action,
                    event_id=action,
                    source="reader",
                    before={},
                    after={"page": 4, "zoom": 1.5, "visible_ms": 3000},
                    actor="user",
                    now=1000,
                )
                self.assertEqual(
                    self.store.records("u", project_id="a", objects=[("literature", action)])[
                        "total"
                    ],
                    0,
                )
                batches = self.store.pending("u", project_id="a", objects=[("literature", action)])
                self.assertEqual(len(batches), 1)
                batch = batches[0]
                self.assertEqual(batch["project_id"], "a")
                self.assertEqual([event["id"] for event in batch["events"]], [identifier])
                self.assertEqual(batch["events"][0]["processed"], 0)
                lifecycle = self.store.objects("u", now=1000)
                weights = self.store.observations("u")["records"]
                self.assertTrue(
                    self.store.commit(
                        batch, [{"text": f"Observed {action}", "evidence": [identifier]}]
                    )
                )
                self.assertEqual(
                    self.store.pending("u", project_id="a", objects=[("literature", action)]), []
                )
                self.assertEqual(self.store.objects("u", now=1000), lifecycle)
                after = self.store.observations("u")["records"]
                self.assertEqual(
                    [(r["operation_weight"], r["effective_weight"]) for r in weights],
                    [(r["operation_weight"], r["effective_weight"]) for r in after],
                )
        self.assertEqual(self.store.pending_stamp("u", "b")[0], 1)
        self.assertEqual(self.store.records("u", project_id="a")["total"], 5)

    def test_equal_source_digest_is_independent_per_project(self):
        self.assertIsNotNone(self.observe("a", "one", {"text": "same"}))
        self.assertIsNotNone(self.observe("b", "two", {"text": "same"}))
        self.assertIsNone(self.observe("a", "three", {"text": "same"}))

    def test_strength_and_revision_do_not_cross_projects(self):
        self.observe("a", "one")
        self.observe("b", "two")
        before = {o["project_id"]: o for o in self.store.objects("u", now=1000)}
        self.observe("a", "three", now=200000)
        after = {o["project_id"]: o for o in self.store.objects("u", now=1000)}
        self.assertEqual(before["b"], after["b"])
        self.assertGreater(after["a"]["revision"], before["a"]["revision"])

    def test_other_project_edit_does_not_invalidate_commit(self):
        identifier = self.observe("a", "one")
        batch = self.store.pending("u", project_id="a")[0]
        self.observe("b", "two")
        self.assertTrue(self.store.commit(batch, [{"text": "a", "evidence": [identifier]}]))

    def test_withdrawal_only_invalidates_same_project_memory(self):
        self.remember("a", "one")
        self.remember("b", "two")
        self.observe("a", "delete", {"deleted": True})
        self.assertEqual(self.store.records("u", project_id="a")["total"], 1)
        self.assertFalse(self.store.records("u", project_id="a")["records"][0]["active"])
        self.assertEqual(self.store.records("u", project_id="b")["total"], 1)
        batch = self.store.pending("u", project_id="b", rebuild=True)[0]
        self.assertEqual([e["event_id"] for e in batch["events"]], ["two"])

    def test_project_queries_exclude_global_unless_requested(self):
        self.observe("", "global")
        self.observe("a", "one")
        self.assertEqual(len(self.store.pending("u", project_id="a")), 1)
        self.assertEqual(len(self.store.pending("u", project_id="a", include_global=True)), 2)
        self.assertEqual(self.store.pending_count("u", "a", [("literature", "paper")]), 1)
        self.assertEqual(self.store.pending_stamp("u", "", [("literature", "paper")])[0], 1)
        self.assertEqual(self.store.pending_stamp("u", None)[0], 2)

    def test_rebuild_preserves_other_project_memory(self):
        self.remember("a", "one")
        self.remember("b", "two")
        batch = self.store.pending("u", project_id="a", rebuild=True)[0]
        self.assertEqual([e["event_id"] for e in batch["events"]], ["one"])
        self.assertTrue(
            self.store.commit(batch, [{"text": "rebuilt", "evidence": [batch["events"][0]["id"]]}])
        )
        self.assertEqual(self.store.records("u")["total"], 2)

    def test_summary_strength_and_pending_state_are_project_local(self):
        first = self.observe("a", "one")
        batch = self.store.pending("u", project_id="a")[0]
        self.store.commit(batch, [{"text": "alpha", "evidence": [first]}])
        self.observe("b", "two")
        self.assertIn("alpha", self.store.summary("u", "a", "", [], now=1000))
        self.assertNotIn("alpha", self.store.summary("u", "b", "", [], now=1000))
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute(
                "UPDATE perception_scoped_objects SET last_review=? WHERE project_id='a'",
                (time.time(),),
            )
        self.assertTrue(self.store.records("u", project_id="a")["records"][0]["active"])

    def test_records_global_scope_requires_explicit_opt_in(self):
        self.remember("", "global")
        self.remember("a", "one")
        self.assertEqual(
            self.store.records("u", project_id="a", objects=[("literature", "paper")])["total"], 1
        )
        self.assertEqual(self.store.records("u", project_id="a", include_global=True)["total"], 2)
        self.assertEqual(self.store.records("u", project_id="")["total"], 1)
        self.assertEqual(self.store.records("u")["total"], 2)

    def test_cleanup_of_expired_reading_scope_preserves_other_project(self):
        self.remember("a", "one", action="page")
        self.remember("b", "two", action="page")
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute(
                "UPDATE perception_scoped_objects SET strength=0,last_review=0 WHERE project_id='a'"
            )
            db.execute(
                "UPDATE perception_scoped_objects SET last_review=100000000000 WHERE project_id='b'"
            )
        self.store.cleanup("u", now=100000000000)
        self.assertEqual(self.store.records("u", project_id="a")["total"], 1)
        self.assertFalse(self.store.records("u", project_id="a")["records"][0]["active"])
        self.assertTrue(self.store.records("u", project_id="a")["records"][0]["scope_valid"])
        self.assertEqual(self.store.records("u", project_id="b")["total"], 1)

    def test_evidence_reader_ignores_cross_project_legacy_evidence(self):
        first = self.remember("a", "one")
        second = self.observe("b", "two")
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute(
                "UPDATE user_memories SET evidence=? WHERE project_id='a'", (f"[{first},{second}]",)
            )
            memory_id = db.execute("SELECT id FROM user_memories WHERE project_id='a'").fetchone()[
                0
            ]
        self.assertEqual([e["id"] for e in self.store.evidence("u", memory_id)], [first])

    def test_operation_metadata_is_retained(self):
        self.store.observe(
            owner="u",
            kind="literature",
            object_id="paper",
            project_id="",
            action="edit",
            event_id="meta",
            source="note",
            before={},
            after={"text": "x"},
            actor="user",
            context_project_id="a",
            subject_type="file",
        )
        event = self.store.observations("u")["records"][0]
        self.assertEqual(event["context_project_id"], "a")
        self.assertEqual(event["subject_type"], "file")

    def test_migration_clones_only_unambiguous_lifecycle_without_replay(self):
        self.remember("a", "one")
        self.remember("b", "two")
        self.store.observe(
            owner="u",
            kind="literature",
            object_id="sole",
            project_id="",
            action="edit",
            event_id="sole",
            source="sole-note",
            before={},
            after={"text": "sole"},
            actor="user",
            now=1000,
        )
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute(
                "INSERT INTO perception_objects VALUES('u','literature','paper',50,100,20,20,3,9)"
            )
            db.execute(
                "INSERT INTO perception_objects VALUES('u','literature','sole',25,200,40,40,4,7)"
            )
            db.execute(
                "INSERT INTO perception_sources VALUES('u','literature','sole','sole-note','retained-digest')"
            )
            legacy = db.execute("SELECT * FROM perception_objects").fetchall()
            evidence = db.execute("SELECT * FROM perception_events").fetchall()
            memories = db.execute("SELECT * FROM user_memories").fetchall()
            db.execute("DROP TABLE perception_scoped_objects")
            db.execute("DROP TABLE perception_scoped_sources")
        migrated = MemoryStore(self.path)
        objects = {(o["object_id"], o["project_id"]): o for o in migrated.objects("u", now=40)}
        self.assertEqual(objects[("sole", "")]["strength"], 25)
        self.assertEqual(objects[("sole", "")]["revision"], 7)
        self.assertEqual(objects[("paper", "a")]["strength"], 0)
        self.assertEqual(objects[("paper", "b")]["strength"], 0)
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT * FROM perception_objects").fetchall(), legacy)
            self.assertEqual(db.execute("SELECT * FROM perception_events").fetchall(), evidence)
            self.assertEqual(db.execute("SELECT * FROM user_memories").fetchall(), memories)
            self.assertEqual(
                db.execute(
                    "SELECT digest FROM perception_scoped_sources WHERE object_id='sole'"
                ).fetchone()[0],
                "retained-digest",
            )

        migrated.cleanup("u", now=100000000000)
        self.assertEqual(migrated.records("u", project_id="a")["total"], 1)
        self.assertEqual(migrated.records("u", project_id="b")["total"], 1)

    def test_ambiguous_legacy_withdrawal_receipt_remains_project_local(self):
        first = self.observe("a", "one")
        second = self.remember("b", "two")
        self.observe("a", "delete", {"deleted": True})
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("DROP TABLE perception_scoped_objects")
            db.execute("DROP TABLE perception_scoped_sources")
        migrated = MemoryStore(self.path)
        a = migrated.pending("u", project_id="a", rebuild=True)[0]
        b = migrated.pending("u", project_id="b", rebuild=True)[0]
        self.assertNotIn(first, [event["id"] for event in a["events"]])
        self.assertIn(second, [event["id"] for event in b["events"]])

    def test_additive_metadata_migration_preserves_retained_weights(self):
        self.remember("", "global")
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("UPDATE user_memories SET source_support=37")
            db.execute("UPDATE perception_events SET effective_weight=31")
            db.execute("ALTER TABLE perception_events DROP COLUMN context_project_id")
            db.execute("ALTER TABLE perception_events DROP COLUMN subject_type")
            db.execute("ALTER TABLE perception_events ADD COLUMN user_extra TEXT DEFAULT 'kept'")
        migrated = MemoryStore(self.path)
        event = migrated.observations("u")["records"][0]
        self.assertEqual(event["context_project_id"], "")
        self.assertEqual(event["subject_type"], "")
        self.assertEqual(event["effective_weight"], 31)
        self.assertEqual(migrated.records("u")["records"][0]["source_support"], 37)
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(
                db.execute("SELECT user_extra FROM perception_events").fetchone()[0], "kept"
            )

    def test_observation_query_is_literal_scoped_and_read_only(self):
        ids = {}
        for project, event, text in [
            ("A", "first", "needle 50%"),
            ("A", "second", "needle under_score"),
            ("A", "third", r"needle back\slash"),
            ("B", "other-project", "needle 50% under_score"),
            ("", "global", "needle 50%"),
        ]:
            ids[event] = self.observe(project, event, {"text": text})
        self.store.configure("other", True)
        self.store.observe(
            owner="other",
            kind="literature",
            object_id="paper",
            project_id="A",
            action="edit",
            event_id="other-owner",
            source="note",
            before={},
            after={"text": "needle 50%"},
            actor="user",
            now=1000,
        )
        lifecycle = self.store.objects("u", now=1000)
        events = self.store.observations("u")
        first = self.store.observations("u", project_id="A", query="needle", limit=1)
        self.assertEqual(first["total"], 3)
        self.assertEqual([row["id"] for row in first["records"]], [ids["third"]])
        second = self.store.observations(
            "u", project_id="A", query="needle", limit=1, before_id=first["next_cursor"]
        )
        self.assertEqual(second["total"], 3)
        self.assertEqual([row["id"] for row in second["records"]], [ids["second"]])
        for query, event in [("%", "first"), ("_", "second"), ("\\", "third")]:
            result = self.store.observations("u", project_id="A", query=query)
            self.assertEqual(result["total"], 1)
            self.assertEqual([row["id"] for row in result["records"]], [ids[event]])
        for field_query in ("edit", "note", "paper", "literature"):
            self.assertEqual(
                self.store.observations("u", project_id="A", query=field_query)["total"], 3
            )
        self.assertEqual(self.store.observations("u", project_id="", query="%")["total"], 1)
        self.assertEqual(
            self.store.observations("missing", project_id="A", query="needle")["total"], 0
        )
        self.assertEqual(self.store.objects("u", now=1000), lifecycle)
        self.assertEqual(self.store.observations("u"), events)

    def test_legacy_foreign_evidence_is_excluded_from_scoped_extraction(self):
        foreign = self.remember("", "global")
        local = self.observe("A", "local")
        batch = self.store.pending("u", project_id="A")[0]
        self.store.commit(batch, [{"text": "local memory", "evidence": [local]}])
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute(
                "UPDATE user_memories SET evidence=?,text='legacy mixed claim' WHERE project_id='A'",
                (f"[{foreign}]",),
            )
            db.execute(
                "UPDATE perception_scoped_objects SET strength=5,last_review=? WHERE project_id='A'",
                (time.time(),),
            )
        invalid = self.store.records("u", project_id="A")["records"][0]
        self.assertFalse(invalid["scope_valid"])
        self.assertFalse(invalid["active"])
        fresh = self.observe("A", "fresh", now=2000)
        lifecycle = self.store.objects("u", now=2000)
        batch = self.store.pending("u", project_id="A")[0]
        self.assertEqual(batch["memories"], [])
        self.assertTrue(
            self.store.commit(batch, [{"text": "fresh scoped claim", "evidence": [fresh]}])
        )
        self.assertEqual(self.store.objects("u", now=2000), lifecycle)
        valid = self.store.records("u", project_id="A")["records"][0]
        self.assertTrue(valid["scope_valid"])
        self.assertEqual(valid["evidence"], [fresh])
        self.assertEqual(self.store.observations("u")["total"], 3)
        self.assertEqual(self.store.records("u", project_id="")["total"], 1)

    def test_commit_rejects_evidence_borrowed_from_another_project(self):
        first = self.observe("a", "one")
        second = self.observe("b", "two")
        batch = self.store.pending("u", project_id="a")[0]
        batch["events"][0]["id"] = second
        with self.assertRaises(ValueError):
            self.store.commit(batch, [{"text": "borrowed", "evidence": [second]}])
        self.assertEqual(self.store.pending_stamp("u", "a")[0], 1)
        self.assertEqual(self.store.pending("u", project_id="a")[0]["events"][0]["id"], first)


if __name__ == "__main__":
    unittest.main()
