"""Shared Desktop projections never expose another principal or bypass use settings."""

import tempfile
import unittest
from pathlib import Path

from service.perception.store import MemoryStore
from service.perception.workspace import WorkspaceMemory


class AccessContract(unittest.TestCase):
    def test_unavailable_shared_documents_are_not_read_or_cleared(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            folder = root / "memory"
            folder.mkdir()
            source = folder / "background.md"
            original = "[Perception#A:1] Private source\n<!-- /Perception#A:1 -->\n"
            source.write_text(original)
            service = WorkspaceMemory(
                MemoryStore(root / "session.sqlite3"),
                None,
                global_directory=folder,
                project_directory=lambda _: folder,
                projects=lambda: [],
                document_access=lambda owner: owner == "desktop-owner",
            )
            self.assertEqual(service.groups("another-principal")["groups"], [])
            self.assertFalse(service.mode_enabled("another-principal", "global"))
            with self.assertRaises(PermissionError):
                service.clear_group("another-principal", "global")
            self.assertEqual(source.read_text(), original)

    def test_existing_usage_preferences_gate_perception_without_disabling_capture(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            enabled = {"global": True, "project": True}
            service = WorkspaceMemory(
                MemoryStore(root / "session.sqlite3"),
                None,
                global_directory=root / "memory",
                project_directory=lambda _: root / "project",
                projects=lambda: [],
                usage_allowed=lambda owner, scope: enabled[scope],
            )
            service.store.configure("u", True)
            self.assertTrue(service.mode_enabled("u", "project"))
            enabled["project"] = False
            self.assertFalse(service.mode_enabled("u", "project"))
            self.assertTrue(service.mode_enabled("u", "global"))
            self.assertTrue(service.store.enabled("u"))
