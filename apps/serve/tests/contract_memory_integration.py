"""Contracts for session access, switch routing and memory through the shared Bridge."""

import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient, Client, MockTransport, Response
from jsonschema import Draft202012Validator

from scholarseed_codex.environment import process_environment_snapshot
from scholarseed_codex.provider import _resolve_launch_secrets
from service.chat.runtime.secrets import _launch_secret_contract
from service.chat.runtime.tools import (
    SESSION_SERVICE_TOOLS,
    execute_service_tool,
)
from service.chat.service.contracts import bundled_contracts, describe_contract, list_contracts
from service.memory.api.bridge import register_memory_bridge
from service.memory.api.routes import register_memory_routes
from service.memory.domain.attribution import payload_for
from service.memory.persistence.bindings import MemoryBindings
from service.memory.persistence.store import MemoryStore
from service.memory.service.binding import SessionMemory
from service.memory.service.history import conversation_snapshot
from service.memory.service.reading import MemoryLibrary
from service.platform.activity import Activities, ActivityDomain
from service.platform.memory import (
    MEMORY_CREDENTIAL_ENV,
    MEMORY_MANAGEMENT_ROUTE_PREFIX,
    MEMORY_ROUTE_PREFIX,
)
from service.platform.queries import ContractList
from service.platform.vocabulary import (
    BRIDGE_INVOCATION_HEADER,
    BRIDGE_SESSION_HEADER,
    BRIDGE_TOKEN_HEADER,
)

from .bridge_baseline import main as bridge_main


def history():
    return {
        "turns": [
            {
                "role": "user",
                "text": "I study ocean currents.",
                "turn_id": "t1",
                "item_id": "u1",
                "kind": "user",
            },
            {
                "role": "assistant",
                "text": "I will draft a plan for your approval.",
                "turn_id": "t1",
                "item_id": "a1",
                "kind": "thinking",
                "phase": "commentary",
            },
            {
                "role": "assistant",
                "text": "Here is the plan.",
                "turn_id": "t1",
                "item_id": "a2",
                "phase": "final_answer",
            },
        ]
    }


class MemoryClarificationContract(unittest.TestCase):
    def test_fulltext_authorization_is_excluded_per_question(self):
        for prefix in (
            "library-fulltext:",
            "research-idea-fulltext:",
            "precise-search-fulltext:",
            "literature-review-fulltext:",
        ):
            for decision in ("一键授权", "拒绝"):
                with self.subTest(prefix=prefix, decision=decision):
                    auth_id = prefix + "example"
                    turns = history()
                    card = {"request_id": "mixed", "kind": "user_input"}
                    turns["activity_events"] = [
                        {
                            "type": "hil_requested",
                            "seq": 1,
                            "turn_id": "t1",
                            "data": {
                                **card,
                                "questions": [
                                    {"id": auth_id, "question": "Read the full text?"},
                                    {"id": "scope", "question": "Which studies?"},
                                ],
                            },
                        },
                        {
                            "type": "hil_resolved",
                            "seq": 2,
                            "turn_id": "t1",
                            "data": {
                                **card,
                                "state": "resolved",
                                "answers": {auth_id: decision, "scope": "Empirical studies."},
                            },
                        },
                    ]
                    snapshot = conversation_snapshot(
                        "s1", turns, [{"turn_id": "t1", "outcome": "completed"}]
                    )
                    payload = payload_for(snapshot["messages"])
                    by_text = {m["text"]: m["id"] for m in payload["messages"]}
                    self.assertNotIn("Read the full text?", by_text)
                    self.assertNotIn(decision, by_text)
                    self.assertEqual(
                        payload["response_targets"],
                        [
                            {
                                "question_source_id": by_text["Which studies?"],
                                "answer_source_id": by_text["Empirical studies."],
                            }
                        ],
                    )


class Sessions:
    def __init__(self):
        self.running, self.data = False, history()
        self.projects = {
            "s1": "test-project",
            "s2": "other-project",
            "s3": "test-project",
            "unscoped": None,
        }

    def require_access(self, session_id, principal):
        if session_id not in self.projects or principal.user_id != "local":
            raise ValueError("not_owned")

    def is_running(self, session_id, principal):
        return self.running

    def is_readonly(self, session_id):
        return False

    def history(self, session_id):
        return deepcopy(self.data)

    def queued(self, session_id):
        return {"messages": []}, 200


class Events:
    def activity_snapshot(self, session_id):
        return []

    def decorate_history(self, session_id, turns):
        return turns

    def turn_activity_snapshot(self, session_id):
        return [{"turn_id": "t1", "outcome": "completed"}]


class MemoryToolExposureContract(unittest.IsolatedAsyncioTestCase):
    async def test_generation_credential_is_excluded_from_runtime_and_tool_processes(self):
        with (
            tempfile.TemporaryDirectory() as directory,
            patch.dict(os.environ, {MEMORY_CREDENTIAL_ENV: "dummy-test-value"}),
        ):
            supplied = {MEMORY_CREDENTIAL_ENV: "dummy-test-value"}
            intent, port = _launch_secret_contract(
                supplied, tool_environment=supplied, cwd=Path(directory)
            )
            process_env, tool_env = await _resolve_launch_secrets(
                SimpleNamespace(launch_secrets=intent, secret_port=port)
            )
            self.assertNotIn(MEMORY_CREDENTIAL_ENV, process_env)
            self.assertNotIn(MEMORY_CREDENTIAL_ENV, tool_env)
            inherited = process_environment_snapshot(process_env, intent.remove_environment)
            for environment in (inherited, {**inherited, **tool_env}):
                subprocess.run(
                    [
                        sys.executable,
                        "-c",
                        "import os,sys; sys.exit(sys.argv[1] in os.environ)",
                        MEMORY_CREDENTIAL_ENV,
                    ],
                    env=environment,
                    check=True,
                )

    async def test_cli_discovers_and_dispatches_all_memory_operations(self):
        calls = []

        def transport(request):
            calls.append(request.url.path)
            self.assertEqual(request.headers[BRIDGE_SESSION_HEADER], "s")
            self.assertEqual(request.headers[BRIDGE_TOKEN_HEADER], "t")
            self.assertTrue(request.headers[BRIDGE_INVOCATION_HEADER])
            self.assertEqual(
                json.loads(request.content), arguments[request.url.path.rsplit("/", 1)[-1]]
            )
            return Response(200, json={"ok": True})

        def client(**options):
            return Client(**{**options, "transport": MockTransport(transport)})

        arguments = {
            "remember": {},
            "search": {"query": "currents", "dimensions": ["collaboration_arrangements"]},
            "read": {"refs": ["p2"]},
            "source": {"source_ids": ["src1"]},
        }
        management = {"status": {}, "overview": {}, "changes": {}}
        arguments.update(management)
        entries = list_contracts(ContractList(capability="memory"), project_id="fixture")["entries"]
        self.assertEqual({entry["operation"] for entry in entries}, set(arguments))
        self.assertTrue(all(entry["availability"]["status"] != "unavailable" for entry in entries))
        self.assertIn("memory.jsonl", bundled_contracts())
        with (
            patch(
                "service.platform.channel.context",
                return_value={
                    "base_url": "http://localhost",
                    "session_id": "s",
                    "token": "t",
                    "socket": "",
                },
            ),
            patch("service.platform.channel.httpx.Client", side_effect=client),
        ):
            for operation, request in arguments.items():
                contract = describe_contract("memory", operation)
                self.assertTrue(contract["ok"])
                Draft202012Validator(contract["request_schema"]).validate(request)
                with redirect_stdout(io.StringIO()) as output:
                    self.assertEqual(
                        bridge_main(["memory", operation, "--json", json.dumps(request)]), 0
                    )
                result = json.loads(output.getvalue())
                self.assertTrue(result["ok"])
        self.assertEqual(
            calls,
            [
                (MEMORY_MANAGEMENT_ROUTE_PREFIX if op in management else MEMORY_ROUTE_PREFIX) + op
                for op in arguments
            ],
        )

    async def test_old_memory_tool_names_are_not_exposed_or_executable(self):
        names = {tool.name for tool in SESSION_SERVICE_TOOLS}
        for name in ("remember_memory", "search_memory", "read_memory", "read_source"):
            self.assertNotIn(name, names)
            result = await execute_service_tool(
                {}, session_id="s", token="t", local_socket=None, tool_name=name
            )
            self.assertEqual(result["error"], "bridge_access_denied")

    async def test_invalid_cli_memory_request_reports_field_without_input(self):
        for operation, request, error in (
            ("search", {"query": 3}, {"path": ["query"], "type": "string_type"}),
            ("remember", {"text": "remember me"}, {"path": ["text"], "type": "extra_forbidden"}),
        ):
            with redirect_stdout(io.StringIO()) as output:
                self.assertEqual(
                    bridge_main(["memory", operation, "--json", json.dumps(request)]), 1
                )
            result = json.loads(output.getvalue())
            self.assertEqual(result["error"], "bridge_invalid_parameters")
            self.assertEqual(result["validation_errors"], [error])
            self.assertNotIn("tool_schema", result)

    async def test_disabled_session_rejects_direct_memory_endpoint_without_reading(self):
        activities = Activities()
        lease = activities.enter(ActivityDomain.TURN, root=True)
        self.addCleanup(lease.close)
        live = SimpleNamespace(
            id="s",
            bridge_token="private",
            turn_activity=lease,
            ledger=SimpleNamespace(active_turn_id="t"),
            publish=AsyncMock(),
        )
        sessions = SimpleNamespace(
            bridge_caller=lambda session: live if session == live.id else None
        )
        memory = SimpleNamespace(
            enabled=Mock(return_value=False), query=Mock(return_value={"ok": True})
        )
        app = FastAPI()
        register_memory_bridge(app, sessions, memory, activities=activities)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            headers = {BRIDGE_SESSION_HEADER: live.id, BRIDGE_TOKEN_HEADER: live.bridge_token}
            for operation in ("remember", "search", "read", "source"):
                denied = await client.post(
                    MEMORY_ROUTE_PREFIX + operation, json={}, headers=headers
                )
                self.assertEqual(denied.status_code, 403)
                self.assertEqual(denied.json()["error"], "memory_not_enabled")
                memory.query.assert_not_called()
            memory.enabled.return_value = True
            for invalid_headers in (
                {},
                {**headers, BRIDGE_TOKEN_HEADER: "wrong"},
                {**headers, BRIDGE_SESSION_HEADER: "other"},
            ):
                denied = await client.post(
                    MEMORY_ROUTE_PREFIX + "remember", json={}, headers=invalid_headers
                )
                self.assertEqual(denied.status_code, 403)
                memory.query.assert_not_called()
            live.ledger.active_turn_id = ""
            denied = await client.post(MEMORY_ROUTE_PREFIX + "remember", json={}, headers=headers)
            self.assertEqual(denied.status_code, 403)
            memory.query.assert_not_called()
            live.ledger.active_turn_id = "t"
            allowed = await client.post(
                MEMORY_ROUTE_PREFIX + "search", json={"query": ""}, headers=headers
            )
            self.assertEqual(allowed.status_code, 200)
            memory.query.assert_called_once()


class SessionIntegrationContract(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.store = MemoryStore(Path(folder.name) / "memory.sqlite3")
        self.model = None
        self.service = MemoryLibrary(self.store, self.model)
        self.bindings = MemoryBindings(self.store.path)
        self.bindings.initialize()
        self.sessions = Sessions()
        self.memory = SessionMemory(
            self.service, self.bindings, lambda session, _owner: self.sessions.projects[session]
        )
        self.events = Events()
        self.app = FastAPI()
        self.jobs = register_memory_routes(
            self.app,
            self.service,
            self.bindings,
            activities=Activities(),
            sessions=self.sessions,
            events=self.events,
            memory=self.memory,
            authorize_project=self.authorize_project,
        )
        self.client = AsyncClient(transport=ASGITransport(app=self.app), base_url="http://test")

    @staticmethod
    def authorize_project(project_id, owner):
        if owner != "local" or project_id not in ("test-project", "other-project"):
            raise PermissionError("project_not_authorized")
        return project_id

    async def asyncTearDown(self):
        await self.jobs.aclose()
        await self.client.aclose()

    async def test_global_switch_without_project_and_independent_partial_updates(self):
        base = "/api/serve/memory/sessions/s1"
        self.sessions.projects["s1"] = None
        response = await self.client.put(base, json={"global_enabled": True})
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["global_enabled"])
        self.assertFalse(response.json()["project_enabled"])
        self.assertFalse(response.json()["enabled"])
        rejected = await self.client.put(base, json={"project_enabled": True})
        self.assertEqual(rejected.status_code, 400)
        self.assertTrue((await self.client.get(base)).json()["global_enabled"])
        self.sessions.projects["s1"] = "test-project"
        response = await self.client.put(base, json={"project_enabled": True})
        self.assertTrue(response.json()["project_enabled"])
        self.assertTrue(response.json()["global_enabled"])
        response = await self.client.put(base, json={"enabled": False})
        self.assertFalse(response.json()["project_enabled"])
        self.assertTrue(response.json()["global_enabled"])

    async def test_generation_without_model_returns_configuration_error(self):
        path = "/api/serve/memory/sessions/s1"
        await self.client.put(path, json={"project_enabled": True})
        response = await self.client.post(path + "/generate")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["error"], "memory_model_unconfigured")

    async def test_session_change_query_checks_session_and_project_access(self):
        path = "/api/serve/memory/sessions/s1/changes"
        result = await self.client.get(path)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(
            [group["scope"] for group in result.json()["groups"]], ["global", "project"]
        )
        with patch.object(
            self.sessions, "require_access", side_effect=PermissionError("forbidden")
        ):
            self.assertEqual((await self.client.get(path)).status_code, 403)
        self.sessions.projects["s1"] = "unauthorized"
        self.assertEqual((await self.client.get(path)).status_code, 403)
        self.sessions.projects["s1"] = None
        result = await self.client.get(path)
        self.assertEqual([group["scope"] for group in result.json()["groups"]], ["global"])

    async def test_project_overview_requires_authorization(self):
        response = await self.client.get("/api/serve/memory/projects/unknown/overview")
        self.assertEqual(response.status_code, 403)


if __name__ == "__main__":
    unittest.main()
