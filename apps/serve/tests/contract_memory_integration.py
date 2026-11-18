"""Contracts for session access, switch routing and native memory tools in Serve."""

import os
import subprocess
import sys
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient, MockTransport, Response

from scholarseed_codex.environment import process_environment_snapshot
from scholarseed_codex.provider import _resolve_launch_secrets
from service.chat.runtime.secrets import _launch_secret_contract
from service.chat.runtime.tools import execute_service_tool
from service.chat.service.contracts import describe_contract
from service.memory.api.bridge import register_memory_bridge
from service.memory.api.routes import register_memory_routes
from service.memory.persistence.bindings import MemoryBindings
from service.memory.persistence.store import MemoryStore
from service.memory.service.binding import SessionMemory
from service.memory.service.reading import MemoryLibrary
from service.platform.activity import Activities
from service.platform.memory import (
    MEMORY_CREDENTIAL_ENV,
    MEMORY_NATIVE_OPERATIONS,
    MEMORY_ROUTE_PREFIX,
)
from service.platform.vocabulary import INTERNAL_BASE_URL_ENV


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

    async def test_generic_bridge_excludes_memory_and_native_tools_keep_private_routes(self):
        self.assertFalse(describe_contract("memory", "search")["ok"])
        generic = await execute_service_tool(
            {"capability": "memory", "operation": "search", "request": {"query": ""}},
            session_id="s",
            token="t",
            local_socket=None,
        )
        self.assertEqual(generic["error"], "bridge_operation_unknown")
        calls = []

        def transport(request):
            calls.append(request.url.path)
            return Response(200, json={"ok": True})

        def client(**options):
            return AsyncClient(**{**options, "transport": MockTransport(transport)})

        arguments = {
            "remember_memory": {},
            "search_memory": {"query": "currents"},
            "read_memory": {"refs": ["m1"]},
            "read_source": {"source_ids": ["src1"]},
        }
        with (
            patch.dict(os.environ, {INTERNAL_BASE_URL_ENV: "http://localhost"}),
            patch("service.chat.runtime.tools.httpx.AsyncClient", side_effect=client),
        ):
            for name, request in arguments.items():
                result = await execute_service_tool(
                    request,
                    session_id="s",
                    token="t",
                    local_socket=None,
                    tool_name=name,
                )
                self.assertTrue(result["ok"])
        self.assertEqual(
            calls, [MEMORY_ROUTE_PREFIX + op for op in MEMORY_NATIVE_OPERATIONS.values()]
        )

    async def test_disabled_session_rejects_direct_memory_endpoint_without_reading(self):
        async def admission():
            yield

        live = SimpleNamespace(
            id="s", ledger=SimpleNamespace(active_turn_id="t"), publish=AsyncMock()
        )
        sessions = SimpleNamespace(bridge_caller=lambda _session: live)
        memory = SimpleNamespace(
            enabled=Mock(return_value=False), query=Mock(return_value={"ok": True})
        )
        app = FastAPI()
        with patch("service.memory.api.bridge.session_bridge_admission", return_value=admission):
            register_memory_bridge(app, sessions, memory, activities=Activities())
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            with patch("service.memory.api.bridge.bridge_caller", return_value=live):
                denied = await client.post(MEMORY_ROUTE_PREFIX + "search", json={"query": ""})
                self.assertEqual(denied.status_code, 403)
                self.assertEqual(denied.json()["error"], "memory_not_enabled")
                memory.query.assert_not_called()
                memory.enabled.return_value = True
                allowed = await client.post(MEMORY_ROUTE_PREFIX + "search", json={"query": ""})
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

    async def test_project_overview_requires_authorization(self):
        response = await self.client.get("/api/serve/memory/projects/unknown/overview")
        self.assertEqual(response.status_code, 403)


if __name__ == "__main__":
    unittest.main()
