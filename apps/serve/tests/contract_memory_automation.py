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

    def test_fifth_completed_turn_supplies_full_context_and_marks_new_messages(self):
        self.add_turn("failed", "failed")
        for index in range(1, 5):
            self.add_turn(index)
            self.sync.completed("s", "local")
        self.assertFalse(self.submitted)
        self.add_turn(5)
        self.sync.completed("s", "local")
        self.assertEqual(len(self.submitted), 1)
        self.assertEqual(len(self.submitted[0]["messages"]), 10)
        self.assertEqual(
            self.submitted[0]["new_message_ids"],
            [row["id"] for row in self.submitted[0]["messages"]],
        )
        self.sync.completed("s", "local")
        self.assertEqual(len(self.submitted), 1)
        for index in range(6, 11):
            self.add_turn(index)
            self.sync.completed("s", "local")
        self.assertEqual(len(self.submitted), 2)
        snapshot = self.submitted[1]
        self.assertEqual(len(snapshot["messages"]), 20)
        self.assertEqual(snapshot["messages"][:10], self.submitted[0]["messages"])
        self.assertEqual(
            snapshot["new_message_ids"], [row["id"] for row in snapshot["messages"][10:]]
        )
        self.assertEqual(set(snapshot["completed_turn_ids"]), {str(i) for i in range(6, 11)})
        self.sync.completed("s", "local")
        self.assertEqual(len(self.submitted), 2)

    def test_scope_catchup_keeps_independent_new_ids_with_shared_context(self):
        for index in range(1, 6):
            self.add_turn(index)
        self.sync.completed("s", "local")
        self.switches["project_enabled"] = True
        self.add_turn(6)
        self.explicit = True
        self.sync.completed("s", "local")
        global_input, project_input = self.submitted[-2:]
        self.assertEqual(global_input["messages"], project_input["messages"])
        self.assertEqual(len(global_input["messages"]), 12)
        self.assertEqual(global_input["completed_turn_ids"], ["6"])
        self.assertEqual(len(global_input["new_message_ids"]), 2)
        self.assertEqual(len(project_input["new_message_ids"]), 12)
        self.assertEqual(self.jobs[-2]["input"]["maintenance_scopes"], ("global",))
        self.assertEqual(self.jobs[-1]["input"]["maintenance_scopes"], ("project",))

    def test_incremental_ids_include_clarifications_without_changing_turn_count(self):
        for index in range(1, 6):
            self.add_turn(index)
        self.sync.completed("s", "local")
        self.add_turn(6)
        self.rows[-1]["phase"] = "final_answer"
        self.rows.insert(
            -1,
            {
                "turn_id": "6",
                "item_id": "a6-commentary",
                "role": "assistant",
                "phase": "commentary",
                "text": "I will check the selected scope.",
            },
        )
        card = {"request_id": "scope-card", "kind": "user_input"}
        self.sync.events.activity_snapshot = lambda _: [
            {
                "type": "hil_requested",
                "seq": 1,
                "turn_id": "6",
                "data": {
                    **card,
                    "questions": [
                        {"id": "scope", "question": "Which papers?"},
                        {
                            "id": "literature-review-fulltext:papers",
                            "question": "Authorize full text?",
                        },
                    ],
                },
            },
            {
                "type": "hil_resolved",
                "seq": 2,
                "turn_id": "6",
                "data": {
                    **card,
                    "state": "resolved",
                    "answers": {
                        "scope": "Empirical papers.",
                        "literature-review-fulltext:papers": "一键授权",
                    },
                },
            },
        ]
        self.sync.completed("s", "local")
        self.assertEqual(len(self.submitted), 1)
        self.explicit = True
        self.sync.completed("s", "local")
        snapshot = self.submitted[-1]
        self.assertEqual(len(snapshot["messages"]), 15)
        self.assertEqual(snapshot["completed_turn_ids"], ["6"])
        fresh = {m["text"] for m in snapshot["messages"] if m["id"] in snapshot["new_message_ids"]}
        self.assertEqual(
            fresh,
            {
                "Question 6",
                "Answer 6",
                "I will check the selected scope.",
                "Which papers?",
                "Empirical papers.",
            },
        )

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
            for operation in ("remember", "read", "search", "source"):
                self.assertIn(f"scholarseed-bridge memory {operation}", instructions)
            self.assertNotIn("scholarseed_bridge", instructions)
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
