"""Durable file snapshots, local edits and daily session release contracts."""

import asyncio
import sqlite3
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

from service.memory.api.routes import SessionMemoryJobs
from service.memory.persistence.store import MemoryStore
from service.memory.persistence.upgrade_dimensions import OLD_DIMENSION, OLD_HEADING
from service.memory.persistence.versions import MemoryVersions
from service.memory.service.binding import SessionMemory
from service.memory.service.reflection import MemoryReflection, reflection_day
from service.memory.service.synchronization import PreparedMemory
from service.perception.files import publish_directory
from service.platform.activity import Activities

from . import contract_memory_scope_generation as fixtures


class VersionsTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.store = MemoryStore(self.root / "memory.sqlite3")
        self.versions = MemoryVersions(self.store.path)

    def test_dimension_upgrade_preserves_pins_and_user_authored_text(self):
        entry = {"dimension": OLD_DIMENSION, "text": f"User wrote {OLD_DIMENSION}."}
        text = f"# Research memory overview\n\n## {OLD_HEADING}\n\n- {entry['text']}\n"
        versions = {}
        for local in (False, True):
            file = {"text": text, "overview": [entry], "local": local}
            version = self.versions.publish("u", "project", 1, {"MEMORY.md": file})
            self.versions.pin(str(local), "u", "project", version)
            versions[local] = version
        with sqlite3.connect(self.store.path) as db:
            db.execute("DROP TABLE memory_schema_revision")
        MemoryStore(self.store.path)
        self.assertFalse(MemoryStore.inspect_schema(self.store.path).needs_write)
        for local, version in versions.items():
            self.assertEqual(self.versions.pins(str(local))["project"], version)
            migrated = self.versions.read(version)["files"]["MEMORY.md"]
            self.assertEqual(migrated["overview"], [{**entry, "dimension": "collaboration_arrangements"}])
            self.assertEqual(migrated["text"], text if local else text.replace(OLD_HEADING, "Collaboration arrangements"))

    def test_copy_on_write_and_last_reference_collection(self):
        first = self.versions.publish("u", "global", 1, {"MEMORY.md": {"text": "one"}})
        self.versions.pin("a", "u", "global", first)
        self.versions.pin("b", "u", "global", first)
        middle = self.versions.publish("u", "global", 2, {"MEMORY.md": {"text": "two"}})
        latest = self.versions.publish("u", "global", 3, {"MEMORY.md": {"text": "three"}})
        self.versions.collect()
        self.assertEqual(self.versions.read(first)["files"]["MEMORY.md"]["text"], "one")
        self.assertEqual(self.versions.read(latest)["files"]["MEMORY.md"]["text"], "three")
        self.assertIsNone(self.versions.read(middle))
        self.versions.release("a")
        self.assertIsNotNone(self.versions.read(first))
        self.versions.release("b")
        self.assertIsNone(self.versions.read(first))

    def test_shared_file_revision_and_owned_pin(self):
        files = {"MEMORY.md": {"text": "same"}, "background.md": {"text": "first"}}
        first = self.versions.publish("u", "global", 1, files)
        self.versions.pin("a", "u", "global", first)
        files["background.md"] = {"text": "second"}
        second = self.versions.publish("u", "global", 2, files)
        self.assertEqual(
            self.versions.file_ids(first)["MEMORY.md"], self.versions.file_ids(second)["MEMORY.md"]
        )
        with self.assertRaises(ValueError):
            self.versions.pin("evil", "other", "global", first)


class DocumentLifecycleTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.fixture = fixtures.ScopeGenerationTest()
        self.fixture.setUp()
        for function, args, kwargs in self.fixture._cleanups:
            self.addCleanup(function, *args, **kwargs)
        self.fixture._cleanups.clear()
        self.store, self.service = self.fixture.store, self.fixture.service
        self.owner = self.fixture.owner
        await self.service.ingest(self.owner, self.fixture.a, self.fixture.snapshot("A"))

    async def test_logged_out_reflection_waits_for_login_and_preserves_pins(self):
        authenticated = True
        memory = SessionMemory(
            self.service,
            self.fixture.bindings,
            lambda *_: "A",
            settings=lambda: {"global": True, "project": True},
            access_allowed=lambda _: authenticated,
        )
        memory.bind("account-session", self.owner, None)
        memory.refresh("account-session")
        pins = memory.versions.pins("account-session")
        submissions = []
        sessions = SimpleNamespace(status=lambda *_: {"sessions": [{"running": False}]})
        jobs = SessionMemoryJobs(self.service, self.fixture.bindings, Activities())
        reflection = MemoryReflection(
            SimpleNamespace(
                prepare=lambda *args, **kwargs: (
                    submissions.append(args) or PreparedMemory(next_check=0)
                )
            ),
            jobs,
            memory,
            sessions,
        )
        authenticated = False
        await reflection.tick(datetime(2026, 11, 18, 2, 0))
        self.assertFalse(submissions)
        self.assertEqual(memory.versions.pins("account-session"), pins)
        self.assertTrue(memory.versions.pending("account-session"))
        authenticated = True
        await reflection.tick(datetime(2026, 11, 18, 2, 1))
        self.assertEqual(len(submissions), 1)
        self.assertFalse(memory.versions.pins("account-session"))
        await jobs.aclose()

    async def test_shared_projection_updates_are_not_user_edits_and_pins_are_stable(self):
        docs = self.service.documents
        namespace = self.fixture.a
        directory = docs.directory(self.owner, namespace)
        memory = SessionMemory(
            self.service,
            self.fixture.bindings,
            lambda *_: "A",
            settings=lambda: {"global": True, "project": True},
        )

        def publish(text):
            return docs.publish_projection(
                self.owner,
                namespace,
                {"research-focus.md": f"[Perception#A:1] {text}\n<!-- /Perception#A:1 -->"},
                publish_directory,
            )

        publish("First file evidence")
        memory.bind("old-file", self.owner, None)
        memory.refresh("old-file")
        self.assertIn("First file evidence", memory.file_evidence("old-file"))
        publish("Second file evidence")
        current = docs.synchronize(self.owner, namespace)
        self.assertNotIn("Second file evidence", str(docs.entries(current)))
        self.assertIn("First file evidence", memory.file_evidence("old-file"))
        memory.bind("new-file", self.owner, None)
        memory.refresh("new-file")
        self.assertIn("Second file evidence", memory.file_evidence("new-file"))
        self.assertEqual((directory / "research-focus.md").read_text().count("Perception#A:1]"), 1)

    async def test_user_perception_edit_deletion_and_file_deletion_survive_publication(self):
        docs = self.service.documents
        directory = docs.directory(self.owner, self.fixture.a)
        path = directory / "research-focus.md"

        def publish(text):
            docs.publish_projection(
                self.owner,
                self.fixture.a,
                {path.name: f"[Perception#A:1] {text}\n<!-- /Perception#A:1 -->"},
                publish_directory,
            )

        publish("Generated evidence")
        path.write_text(path.read_text().replace("Generated evidence", "User corrected evidence"))
        publish("Automatic revision")
        self.assertIn("User corrected evidence", path.read_text())
        self.assertNotIn("Automatic revision", path.read_text())
        path.write_text(
            path.read_text().replace(
                "[Perception#A:1] User corrected evidence\n<!-- /Perception#A:1 -->", ""
            )
        )
        publish("Resurrected evidence")
        self.assertNotIn("Perception#A:1", path.read_text())
        path.unlink()
        publish("Recreated file")
        self.assertFalse(path.exists())

    async def test_cleared_projection_does_not_resurrect_and_new_ids_can_publish(self):
        docs = self.service.documents
        namespace = self.fixture.a
        path = docs.directory(self.owner, namespace) / "research-focus.md"
        section = {path.name: "[Perception#A:1] Old evidence\n<!-- /Perception#A:1 -->"}
        docs.publish_projection(self.owner, namespace, section, publish_directory)
        docs.clear_projection(self.owner, namespace, {path.name: ""}, publish_directory)
        self.fixture.administration().clear(self.owner, namespace)
        docs.publish_projection(self.owner, namespace, section, publish_directory)
        self.assertNotIn("Old evidence", path.read_text() if path.exists() else "")
        section[path.name] += "\n[Perception#A:2] New evidence\n<!-- /Perception#A:2 -->"
        docs.publish_projection(self.owner, namespace, section, publish_directory)
        self.assertIn("New evidence", path.read_text())
        self.assertNotIn("Old evidence", path.read_text())

    async def test_projection_refuses_user_edit_between_sync_and_write(self):
        docs = self.service.documents
        path = docs.directory(self.owner, self.fixture.a) / "research-focus.md"

        def edited(directory, owner, plans, **kwargs):
            path.write_text(path.read_text() + "\nA concurrent user edit.\n")
            return publish_directory(directory, owner, plans, **kwargs)

        with self.assertRaisesRegex(ValueError, "memory_file_changed"):
            docs.publish_projection(
                self.owner,
                self.fixture.a,
                {path.name: "[Perception#A:1] Generated\n<!-- /Perception#A:1 -->"},
                edited,
            )
        self.assertIn("A concurrent user edit", path.read_text())
        self.assertNotIn("Perception#", path.read_text())

    async def test_manual_edit_keeps_old_session_and_new_session_reads_latest(self):
        memory = SessionMemory(
            self.service,
            self.fixture.bindings,
            lambda *_: "A",
            settings=lambda: {"global": True, "project": True},
        )
        memory.bind("old", self.owner, None)
        self.assertEqual(memory.revision("old"), ())
        memory.refresh("old")
        initial = memory.instructions("old")
        directory = self.fixture.projects["A"] / "memory"
        path = directory / "research-focus.md"
        path.write_text(
            path.read_text().replace(
                "Evaluate A-private baseline.", "The user changed the research target."
            )
        )
        memory.refresh("old")
        self.assertEqual(memory.instructions("old"), initial)
        memory.bind("new", self.owner, None)
        memory.refresh("new")
        self.assertIn("user changed", memory.instructions("new"))
        result = memory.query("new", "turn", "search", {"query": "changed"})
        self.assertIn("user changed", str(result))
        ref = result["results"][0]["ref"]
        self.assertIn("user changed", str(memory.query("new", "turn", "read", {"refs": [ref]})))
        memory.release("old")
        memory.refresh("old")
        self.assertIn("user changed", memory.instructions("old"))

    async def test_deleted_and_unreadable_files_do_not_get_recreated(self):
        docs = self.service.documents
        first = docs.synchronize(self.owner, self.fixture.a)
        path = self.fixture.projects["A"] / "memory" / "research-focus.md"
        path.write_bytes(b"\xff")
        unreadable = docs.synchronize(self.owner, self.fixture.a)
        self.assertEqual(unreadable["files"]["research-focus.md"]["status"], "unreadable")
        self.assertEqual(path.read_bytes(), b"\xff")
        self.assertEqual(
            unreadable["files"]["research-focus.md"]["text"],
            first["files"]["research-focus.md"]["text"],
        )
        path.unlink()
        removed = docs.synchronize(self.owner, self.fixture.a)
        self.assertNotIn("research-focus.md", removed["files"])
        docs.synchronize(self.owner, self.fixture.a)
        self.assertFalse(path.exists())
        self.assertNotIn("A-private", removed["files"]["MEMORY.md"]["text"])

    async def test_reflection_releases_idle_and_defers_busy_sessions(self):
        memory = SessionMemory(
            self.service,
            self.fixture.bindings,
            lambda *_: "A",
            settings=lambda: {"global": True, "project": True},
        )
        for sid in ("idle", "busy"):
            memory.bind(sid, self.owner, None)
            memory.refresh(sid)
        pinned = memory.revision("busy")
        running = {"busy"}
        sessions = SimpleNamespace(
            status=lambda ids, *_: {"sessions": [{"running": sid in running} for sid in ids]},
        )
        submissions = []
        sync = SimpleNamespace(
            prepare=lambda sid, owner, **kwargs: (
                submissions.append((sid, kwargs)) or PreparedMemory(next_check=0)
            )
        )
        jobs = SessionMemoryJobs(self.service, self.fixture.bindings, Activities())
        reflection = MemoryReflection(sync, jobs, memory, sessions)
        memory.versions.checkpoint("daily_reflection", "2026-11-17")
        await reflection.tick(datetime(2026, 11, 18, 1, 59))
        self.assertTrue(memory.revision("idle"))
        await reflection.tick(datetime(2026, 11, 18, 2, 0))
        self.assertFalse(memory.revision("idle"))
        self.assertEqual(memory.revision("busy"), pinned)
        self.assertTrue(memory.versions.pending("busy"))
        self.assertIn(("idle", {"idle_before": None}), submissions)
        self.assertTrue(
            any(
                row["purpose"] == "maintenance"
                and "reflection"
                in self.store.batch(self.owner, "global", row["batch_id"])["snapshot_id"]
                for row in self.store.calls(self.owner, "global")
            )
        )
        running.clear()
        # A queued next question may pin before the scheduler's next poll.
        memory.refresh("busy")
        next_pin = memory.revision("busy")
        self.assertTrue(next_pin)
        await reflection.tick(datetime(2026, 11, 18, 2, 1))
        self.assertEqual(memory.revision("busy"), next_pin)
        self.assertFalse(
            next(row for row in memory.versions.sessions() if row["session_id"] == "busy")[
                "pending_reflection"
            ]
        )
        count = len(submissions)
        maintenance_calls = len(self.store.calls(self.owner, "global"))
        await reflection.tick(datetime(2026, 11, 18, 12, 0))
        self.assertEqual(len(submissions), count + 2)
        self.assertEqual(len(self.store.calls(self.owner, "global")), maintenance_calls)
        self.assertEqual(memory.revision("busy"), next_pin)
        memory.refresh("idle")
        restarted = MemoryReflection(sync, jobs, memory, sessions)
        await restarted.tick(datetime(2026, 11, 20, 10, 0))
        self.assertFalse(memory.revision("idle"))
        await jobs.aclose()

    async def test_concurrent_writers_preserve_local_deletion_and_each_others_additions(self):
        path = self.fixture.projects["A"] / "memory" / "research-focus.md"
        path.write_text("")
        await asyncio.gather(
            *(
                self.service.ingest(self.owner, self.fixture.a, self.fixture.snapshot(name))
                for name in ("next", "final")
            )
        )
        self.assertNotIn("A-private", path.read_text())
        self.assertIn("next-private", path.read_text())
        self.assertIn("final-private", path.read_text())
        MemoryStore.ensure_schema(self.store.path)

    async def test_manual_change_survives_new_generation(self):
        docs = self.service.documents
        docs.synchronize(self.owner, self.fixture.a)
        path = self.fixture.projects["A"] / "memory" / "research-focus.md"
        path.write_text("User instruction: only study the new target.\n")
        snapshot = self.fixture.snapshot("next")
        await self.service.ingest(self.owner, self.fixture.a, snapshot)
        docs.synchronize(self.owner, self.fixture.a)
        self.assertIn("only study the new target", path.read_text())
        self.assertNotIn("A-private", path.read_text())
        self.assertIn("next-private", path.read_text())


class ReflectionClockTest(unittest.TestCase):
    def test_local_two_am_cutoff_and_missed_startup(self):
        self.assertEqual(reflection_day(datetime(2026, 11, 18, 1, 59)), "2026-11-17")
        self.assertEqual(reflection_day(datetime(2026, 11, 18, 2, 0)), "2026-11-18")
        self.assertEqual(reflection_day(datetime(2026, 11, 20, 10, 0)), "2026-11-20")


if __name__ == "__main__":
    unittest.main()
