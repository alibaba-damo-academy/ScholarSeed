"""Shared Desktop projections never expose another principal or bypass use settings."""

import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock

from service.perception.refresh import LiteratureRefresh
from service.perception.service import extraction_input
from service.perception.store import MemoryStore
from service.perception.workspace import WorkspaceMemory
from service.platform.activity import Activities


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


class LiteratureRefreshContract(unittest.IsolatedAsyncioTestCase):
    async def test_runs_at_local_slot_once_and_only_catches_up_after_24_hours(self):
        slot = datetime(2026, 11, 25, 17, 30, tzinfo=UTC)
        last_update = slot - timedelta(hours=24)
        refresh = AsyncMock()

        def clock_at(value):
            return LiteratureRefresh(
                Activities(), lambda: "actor", last_update.timestamp, refresh, value
            )

        running = clock_at(slot - timedelta(minutes=1))
        await running.tick(slot - timedelta(seconds=1))
        refresh.assert_not_awaited()
        await running.tick(slot)
        await running.tick(slot + timedelta(minutes=1))
        self.assertEqual(refresh.await_count, 1)

        refresh.reset_mock()
        starting = clock_at(slot + timedelta(minutes=1))
        await starting.tick(slot + timedelta(minutes=1))
        await starting.tick(slot + timedelta(minutes=2))
        refresh.assert_awaited_once_with("actor")

        refresh.reset_mock()
        last_update = slot - timedelta(hours=23)
        starting = clock_at(slot + timedelta(minutes=1))
        await starting.tick(slot + timedelta(minutes=1))
        refresh.assert_not_awaited()

    def test_new_literature_annotations_take_precedence_in_extraction_input(self):
        def event(identifier, source, text):
            return {
                "id": identifier,
                "source": source,
                "payload": {"after": {"text": text}},
                "action": "comment",
                "actor": "user",
                "occurred": identifier,
                "operation_weight": 2,
                "effective_weight": 0,
                "weight_policy_version": "",
            }

        batch = {
            "kind": "literature",
            "object_id": "paper",
            "context": {},
            "events": [event(1, "mark", "Old draft"), event(2, "mark", "Revised method")],
            "memories": [{"text": "Earlier conclusion", "evidence": [3]}],
        }
        payload = extraction_input(batch, 4)
        self.assertEqual(payload["existing_memory"], [])
        self.assertEqual([item["evidence_id"] for item in payload["file"]["operations"]], [2])
