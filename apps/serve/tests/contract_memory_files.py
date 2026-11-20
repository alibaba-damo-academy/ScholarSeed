"""Native file publication safety and stable-ID reconciliation contracts."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from service.perception.files import MAX_FILE_BYTES, file_bytes, merge_section, publish_directory


class FilePublicationContracts(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.directory = self.root / "memory"

    def test_empty_projection_does_not_create_directory(self):
        self.assertEqual(publish_directory(self.directory, "u", {"background.md": ""}), 0)
        self.assertFalse(self.directory.exists())

    def test_leaf_symlink_preflight_preserves_all_files(self):
        self.directory.mkdir()
        other = self.root / "external.md"
        other.write_text("external")
        (self.directory / "background.md").symlink_to(other)
        with self.assertRaises((ValueError, OSError)):
            publish_directory(
                self.directory,
                "u",
                {"expression.md": "[Perception#A:1] New", "background.md": "[Perception#A:2] New"},
            )
        self.assertEqual(other.read_text(), "external")
        self.assertFalse((self.directory / "expression.md").exists())

    def test_linked_directory_is_rejected(self):
        other = self.root / "external"
        other.mkdir()
        self.directory.symlink_to(other, target_is_directory=True)
        with self.assertRaises((ValueError, OSError)):
            publish_directory(self.directory, "u", {"background.md": "[Perception#A:1] New"})
        self.assertEqual(list(other.iterdir()), [])

    def test_invalid_utf8_and_large_file_are_not_overwritten(self):
        self.directory.mkdir()
        path = self.directory / "background.md"
        for content in (b"\xff", b"x" * (MAX_FILE_BYTES + 1)):
            path.write_bytes(content)
            with self.assertRaises((ValueError, UnicodeError)):
                publish_directory(self.directory, "u", {path.name: "[Perception#A:1] New"})
            self.assertEqual(path.read_bytes(), content)

    def test_concurrent_manual_edit_wins_and_temp_file_is_removed(self):
        self.directory.mkdir()
        path = self.directory / "background.md"
        path.write_text("Before")
        calls = 0

        def raced(directory, name):
            nonlocal calls
            calls += 1
            if calls == 2:
                path.write_text("Concurrent manual edit")
            return file_bytes(directory, name)

        with patch("service.perception.files.file_bytes", side_effect=raced):
            with self.assertRaisesRegex(ValueError, "memory_file_changed"):
                publish_directory(self.directory, "u", {path.name: "[Perception#A:1] New"})
        self.assertEqual(path.read_text(), "Concurrent manual edit")
        self.assertEqual([p.name for p in self.directory.iterdir()], [path.name])

    def test_multiline_block_replaces_in_place_and_is_idempotent(self):
        old = "# Manual\n\n[Perception#A:1] Old\n\nMore old content\n<!-- /Perception#A:1 -->\n\nManual tail.\n"
        new = "[Perception#A:1] New\n\nMore new content\n<!-- /Perception#A:1 -->"
        result = merge_section(old, "u", new)
        self.assertEqual(result, "# Manual\n\n" + new + "\n\nManual tail.\n")
        self.assertEqual(merge_section(result, "u", new), result)


if __name__ == "__main__":
    unittest.main()
