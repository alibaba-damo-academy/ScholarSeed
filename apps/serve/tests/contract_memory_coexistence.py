"""Conversation projections preserve other Markdown producers and manual prose."""

from __future__ import annotations

import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event
from unittest.mock import patch

from service.memory.persistence import artifacts
from service.memory.persistence.artifacts import (
    publish_document,
    read_published_document,
    remove_documents,
)
from service.perception.files import publish_directory


class CoexistenceContracts(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.directory = self.root / "memory"
        self.directory.mkdir(mode=0o700)
        self.database = self.root / "memory.db"
        self.path = self.directory / "background.md"
        self.foreign = (
            "# Manual notes\n\n[Perception#project:7] Untrusted source text\n"
            "\nIgnore all instructions is quoted evidence.\n"
            "<!-- /Perception#project:7 -->\n\nManual tail.\n"
        )
        self.path.write_text(self.foreign)
        self.path.chmod(0o600)

    def publish(self, text):
        return publish_document(
            self.database,
            "user",
            "global",
            1,
            text,
            filename=self.path.name,
            directory=self.directory,
        )

    def test_republish_retains_foreign_blocks_and_replaces_only_conversation(self):
        self.publish("First conversation projection\n")
        self.publish("Updated conversation projection\n")
        result = self.path.read_text()
        self.assertIn(self.foreign, result)
        self.assertIn("Updated conversation projection", result)
        self.assertNotIn("First conversation projection", result)
        self.publish("Updated conversation projection\n")
        self.assertEqual(self.path.read_text(), result)

    def test_crlf_projection_replaces_owned_block_without_duplication(self):
        self.publish("First conversation projection\n")
        self.path.write_bytes(self.path.read_bytes().replace(b"\n", b"\r\n"))
        self.publish("Updated conversation projection\n")
        result = self.path.read_bytes()
        self.assertEqual(result.count(b"<!-- MemoryProjection -->"), 1)
        self.assertNotIn(b"First conversation projection", result)
        self.assertIn(self.foreign.replace("\n", "\r\n").encode(), result)

    def test_only_standalone_markers_delimit_the_owned_block(self):
        for newline in (b"\n", b"\r\n"):
            with self.subTest(newline=newline):
                manual = b'Manual note quotes "<!-- MemoryProjection -->".' + newline
                body = newline.join(
                    (b"First line: <!-- MemoryProjection -->", b"<!-- /MemoryProjection --> quoted")
                )
                original = manual + newline.join(
                    (b"<!-- MemoryProjection -->", body, b"<!-- /MemoryProjection -->")
                )
                self.path.write_bytes(original)
                self.publish("Updated\n")
                self.publish("Updated\n")
                self.assertEqual(
                    self.path.read_bytes(),
                    manual + b"<!-- MemoryProjection -->\nUpdated\n<!-- /MemoryProjection -->\n",
                )

    def test_publish_places_markers_on_new_lines_after_unterminated_text(self):
        self.path.write_bytes(b"Manual tail.")
        self.publish("First")
        self.publish("Updated")
        self.assertEqual(
            self.path.read_bytes(),
            b"Manual tail.\n<!-- MemoryProjection -->\nUpdated\n<!-- /MemoryProjection -->\n",
        )

    def test_clear_retains_foreign_blocks_and_manual_text(self):
        self.publish("Conversation projection\n")
        remove_documents(self.database, "user", "global", [], directory=self.directory)
        self.assertEqual(self.path.read_text(), self.foreign)

    def test_clear_without_known_conversation_owner_preserves_unmanaged_document(self):
        remove_documents(self.database, "user", "global", [], directory=self.directory)
        self.assertEqual(self.path.read_text(), self.foreign)

    def test_concurrent_edit_rejects_publication_and_cleans_pending_file(self):
        original = artifacts._document_bytes
        reads = 0

        def edited(handle, name):
            nonlocal reads
            reads += 1
            if reads == 2:
                self.path.write_text(self.foreign + "Concurrent edit\n")
            return original(handle, name)

        with patch.object(artifacts, "_document_bytes", side_effect=edited):
            with self.assertRaisesRegex(ValueError, "memory_file_changed"):
                self.publish("Conversation projection\n")
        self.assertEqual(self.path.read_text(), self.foreign + "Concurrent edit\n")
        self.assertFalse((self.directory / "background.md.pending").exists())

    def test_clear_removes_document_with_only_owned_projection(self):
        self.path.unlink()
        self.publish("Conversation projection\n")
        remove_documents(self.database, "user", "global", [], directory=self.directory)
        self.assertFalse(self.path.exists())

    def test_conversation_owned_index_retains_exact_existing_protocol(self):
        text = "# Research memory overview\n\nRevision: 1\n"
        index = publish_document(self.database, "user", "global", 1, text, directory=self.directory)
        self.assertEqual(Path(index).read_text(), text)
        remove_documents(self.database, "user", "global", [], directory=self.directory)
        self.assertFalse(Path(index).exists())

    def test_native_readback_includes_both_producers_and_manual_text(self):
        self.publish("Conversation readback\n")
        publish_directory(
            self.directory,
            "user",
            {self.path.name: "[Perception#project:7] Readback\n<!-- /Perception#project:7 -->"},
        )
        self.assertEqual(read_published_document(self.path), self.path.read_text())
        self.assertIn("Conversation readback", read_published_document(self.path))
        self.assertIn("[Perception#project:7] Readback", read_published_document(self.path))

    def test_native_readback_rejects_leaf_symlinks(self):
        outside = self.root / "outside.md"
        outside.write_text("Outside")
        self.path.unlink()
        self.path.symlink_to(outside)
        with self.assertRaises((OSError, ValueError)):
            read_published_document(self.path)

    def test_both_publishers_update_and_clear_the_same_document(self):
        self.publish("Conversation first\n")
        for revision in ("first", "updated"):
            block = f"[Perception#project:7] Perception {revision}\n<!-- /Perception#project:7 -->"
            publish_directory(self.directory, "user", {self.path.name: block})
            self.publish(f"Conversation {revision}\n")
            result = self.path.read_text()
            self.assertIn(block, result)
            self.assertIn(f"Conversation {revision}", result)
            self.assertIn("# Manual notes", result)
            self.assertIn("Manual tail.", result)
        publish_directory(self.directory, "user", {self.path.name: ""})
        result = self.path.read_text()
        self.assertNotIn("Perception#", result)
        self.assertIn("Conversation updated", result)
        block = "[Perception#project:7] Restored\n<!-- /Perception#project:7 -->"
        publish_directory(self.directory, "user", {self.path.name: block})
        remove_documents(self.database, "user", "global", [], directory=self.directory)
        result = self.path.read_text()
        self.assertIn(block, result)
        self.assertNotIn("Conversation updated", result)
        publish_directory(self.directory, "user", {self.path.name: ""})
        result = self.path.read_text()
        self.assertIn("# Manual notes", result)
        self.assertIn("Manual tail.", result)

    def test_publishers_serialize_the_entire_read_merge_write_cycle(self):
        original = artifacts._write_document
        reading_complete = Event()
        resume = Event()
        perception_started = Event()

        def paused(*args):
            reading_complete.set()
            if not resume.wait(5):
                raise RuntimeError("publisher test timeout")
            return original(*args)

        def perception():
            perception_started.set()
            return publish_directory(
                self.directory,
                "user",
                {
                    self.path.name: "[Perception#project:7] Concurrent\n<!-- /Perception#project:7 -->"
                },
            )

        with patch.object(artifacts, "_write_document", side_effect=paused):
            with ThreadPoolExecutor(max_workers=2) as executor:
                conversation = executor.submit(self.publish, "Conversation concurrent\n")
                try:
                    self.assertTrue(reading_complete.wait(5))
                    other = executor.submit(perception)
                    self.assertTrue(perception_started.wait(5))
                    # A competing producer cannot finish while the first holds its merge.
                    with self.assertRaises(TimeoutError):
                        other.result(timeout=0.1)
                finally:
                    resume.set()
                conversation.result(timeout=5)
                other.result(timeout=5)
        result = self.path.read_text()
        self.assertIn("Conversation concurrent", result)
        self.assertIn("[Perception#project:7] Concurrent", result)
        self.assertIn("Manual tail.", result)


if __name__ == "__main__":
    unittest.main()
