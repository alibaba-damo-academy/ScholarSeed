"""Memory synchronization uses completed product turns and the shared model port."""

import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from service.chat.service.settings import SettingsService
from service.memory.persistence.bindings import MemoryBindings
from service.memory.persistence.store import MemoryStore
from service.memory.service.binding import SessionMemory
from service.memory.service.client import JSONModelClient
from service.memory.service.reading import MemoryLibrary
from service.memory.service.synchronization import MemorySynchronization
from service.platform.inference import ModelInvocationResult, ModelInvocationStatus, ReasoningPolicy


class SynchronizationContract(unittest.TestCase):
    def setUp(self):
        self.turns = []
        self.rows = []
        self.jobs = []
        self.switches = {"global_enabled": True, "project_enabled": False}
        self.explicit = False
        sessions = SimpleNamespace(
            history=lambda _: {"turns": self.rows},
            is_readonly=lambda _: False,
        )
        events = SimpleNamespace(
            turn_activity_snapshot=lambda _: self.turns,
            decorate_history=lambda _, rows: rows,
            activity_snapshot=lambda _: [],
        )
        memory = SimpleNamespace(
            versions=SimpleNamespace(pending=lambda _: False),
            switches=lambda _: self.switches,
            scope=lambda *_: (None, "global"),
            consume_sync_request=lambda *_: self.explicit,
        )
        bindings = SimpleNamespace(session_jobs=lambda *_: self.jobs)
        self.submitted = []

        def submit(owner, namespace, session_id, snapshot, scopes):
            self.submitted.append(snapshot)
            self.jobs.append(
                {
                    "state": "completed",
                    "input": {
                        "snapshot": snapshot,
                        "maintenance_scopes": scopes,
                    },
                }
            )
            return {"ok": True}

        self.sync = MemorySynchronization(sessions, events, memory, bindings, submit)

    def add_turn(self, index, outcome="completed"):
        tid = str(index)
        self.turns.append({"turn_id": tid, "outcome": outcome})
        self.rows.extend(
            [
                {"turn_id": tid, "item_id": "u" + tid, "role": "user", "text": "Question " + tid},
                {
                    "turn_id": tid,
                    "item_id": "a" + tid,
                    "role": "assistant",
                    "text": "Answer " + tid,
                },
            ]
        )

    def test_fifth_completed_turn_generates_only_new_messages(self):
        self.add_turn("failed", "failed")
        for index in range(1, 5):
            self.add_turn(index)
            self.sync.completed("s", "local")
        self.assertFalse(self.submitted)
        self.add_turn(5)
        self.sync.completed("s", "local")
        self.assertEqual(len(self.submitted), 1)
        self.assertEqual(len(self.submitted[0]["messages"]), 10)
        self.sync.completed("s", "local")
        self.assertEqual(len(self.submitted), 1)
        for index in range(6, 11):
            self.add_turn(index)
            self.sync.completed("s", "local")
        self.assertEqual(len(self.submitted), 2)
        self.assertEqual(len(self.submitted[1]["messages"]), 10)
        self.assertNotIn("Question 1", [row["text"] for row in self.submitted[1]["messages"]])

    def test_explicit_request_runs_after_one_turn_and_disabled_scopes_do_not_write(self):
        self.add_turn(1)
        self.explicit = True
        self.sync.completed("s", "local")
        self.assertEqual(len(self.submitted), 1)
        self.switches["global_enabled"] = False
        self.add_turn(2)
        self.sync.completed("s", "local")
        self.assertEqual(len(self.submitted), 1)

    def test_assistant_source_times_match_message_items_and_preserve_unknowns(self):
        self.add_turn(1)
        self.add_turn(2)
        self.add_turn(3, "failed")
        self.rows[0]["sent_at"] = 100
        self.rows[3]["item_id"] = "a1"  # Same item name in a different turn is not a match.

        def event(turn, item, timestamp, kind="message_delta", delta="text", session="s"):
            return {
                "session_id": session,
                "turn_id": turn,
                "item_id": item,
                "type": kind,
                "ts": timestamp,
                "data": {"delta": delta},
            }

        self.sync.events.activity_snapshot = lambda _: [
            event("1", "a1", 105),
            event("1", "a1", 110),
            event("1", "a1", 107),
            event("1", "a1", 200, kind="reasoning_delta"),
            event("1", "a1", 300, delta=""),
            event("1", "a1", 400, session="other"),
            event("3", "a3", 500),
        ]
        self.sync.generate("s", "local")
        messages = {row["text"]: row for row in self.submitted[0]["messages"]}
        self.assertEqual(messages["Question 1"]["time"], "1970-01-01T00:01:40+00:00")
        self.assertEqual(messages["Answer 1"]["time"], "1970-01-01T00:01:50+00:00")
        self.assertIsNone(messages["Answer 2"]["time"])
        self.assertNotIn("Answer 3", messages)


class PreferencesContract(unittest.TestCase):
    def test_defaults_persisted_choices_and_restored_session_binding(self):
        with (
            tempfile.TemporaryDirectory() as directory,
            patch(
                "service.chat.service.settings.SERVE_SETTINGS_FILE",
                Path(directory) / "settings.json",
            ),
        ):
            settings = SettingsService()
            self.assertEqual(settings.memory(), {"global": True, "project": True})
            store = MemoryStore(Path(directory) / "memory.sqlite3")
            bindings = MemoryBindings(store.path)
            bindings.initialize()
            memory = SessionMemory(
                MemoryLibrary(store, None),
                bindings,
                project_for_session=lambda sid, _: "A" if sid == "project" else None,
                settings=settings.memory,
                owner_for_session=lambda _: "local",
            )
            memory.refresh("unscoped")
            self.assertEqual(
                memory.switches("unscoped"), {"global_enabled": True, "project_enabled": False}
            )
            instructions = memory.instructions("unscoped")
            self.assertIn("scholarseed_bridge", instructions)
            self.assertIn('"operation":"remember"', instructions)
            self.assertNotIn("remember_memory", instructions)
            memory.query("unscoped", "turn", "remember", {})
            self.assertTrue(memory.consume_sync_request("unscoped", {"turn"}))
            self.assertFalse(memory.consume_sync_request("unscoped", {"turn"}))
            settings.set_memory({"global": False})
            self.assertEqual(SettingsService().memory(), {"global": False, "project": True})
            self.assertFalse(memory.enabled("unscoped"))
            self.assertEqual(memory.instructions("unscoped"), "")
            memory.refresh("project")
            self.assertEqual(
                memory.switches("project"), {"global_enabled": False, "project_enabled": True}
            )


class SharedModelContract(unittest.IsolatedAsyncioTestCase):
    async def test_identity_schema_and_model_use_existing_provider(self):
        provider = SimpleNamespace(
            invoke=AsyncMock(
                return_value=ModelInvocationResult(
                    "call",
                    ModelInvocationStatus.COMPLETED,
                    "configured",
                    output_text='{"items": []}',
                )
            )
        )
        client = JSONModelClient(provider)
        schema = {"type": "object"}
        with client.session("owner", "configured", user_id="logged-in-user"):
            result = await client.complete("instructions", {"messages": []}, schema, "extraction")
        request = provider.invoke.call_args.args[0]
        self.assertEqual(request.user_id, "logged-in-user")
        self.assertEqual(request.model_key, "configured")
        self.assertEqual(request.output_schema, schema)
        self.assertEqual(json.loads(request.input_text), {"messages": []})
        self.assertTrue(request.require_tool_free)
        self.assertEqual(request.reasoning_policy, ReasoningPolicy.LOW_LATENCY)
        self.assertEqual(result["output"], {"items": []})


if __name__ == "__main__":
    unittest.main()
