"""Memory requires a live account and uses the official medium-effort model."""

import unittest
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock

from fastapi import APIRouter, FastAPI
from httpx import ASGITransport, AsyncClient

from service.memory.api.routes import register_memory_routes
from service.memory.service.access import MemoryAccess, MemoryProvider
from service.perception.api import register_memory_routes as register_perception_routes
from service.platform.activity import Activities, ActivityDomain
from service.platform.inference import (
    ModelInvocationLimits,
    ModelInvocationRequest,
    ModelInvocationResult,
    ModelInvocationStatus,
    ReasoningPolicy,
)
from service.platform.memory import MEMORY_MANAGEMENT_ROUTE_PREFIX
from service.platform.vocabulary import BRIDGE_SESSION_HEADER, BRIDGE_TOKEN_HEADER

from . import contract_memory_integration as integration
from . import contract_memory_port as perception


class MemoryAccessContract(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.accounts = {"account"}
        self.access = MemoryAccess(lambda actor: actor in self.accounts, lambda _: "local")
        self.provider = SimpleNamespace(
            invoke=AsyncMock(
                return_value=ModelInvocationResult("call", ModelInvocationStatus.COMPLETED)
            ),
            available=lambda: True,
        )
        self.model = MemoryProvider(self.provider, self.access)
        self.request = ModelInvocationRequest(
            "call",
            "local",
            "project",
            "memory.extract",
            "personal:chat",
            "",
            "",
            ModelInvocationLimits(100, None),
            user_id="account",
            reasoning_policy=ReasoningPolicy.LOW_LATENCY,
        )

    def test_local_owner_is_not_a_login(self):
        self.assertFalse(self.access.available("local"))
        with self.assertRaisesRegex(PermissionError, "memory_login_required"):
            self.access.bind("local", "local")
        self.access.bind("local", "account")
        self.assertTrue(self.access.available("local"))
        self.accounts.clear()
        self.assertFalse(self.access.available("local"))

    def test_owner_must_match_verified_identity(self):
        with self.assertRaises(PermissionError):
            self.access.bind("someone-else", "account")

    async def test_all_memory_purposes_use_exact_official_model_and_medium(self):
        for purpose in (
            "memory.extract",
            "memory.consolidate",
            "memory.overview",
            "memory.reflect",
            "perception.extract",
            "perception.classify",
        ):
            await self.model.invoke(replace(self.request, purpose=purpose))
            request = self.provider.invoke.call_args.args[0]
            self.assertEqual(request.model_key, "qwen3.8-max")
            self.assertEqual(request.reasoning_effort, "medium")
            self.assertTrue(request.exact_model)
            self.assertEqual(request.reasoning_policy, ReasoningPolicy.DEFAULT)
            self.assertEqual(request.user_id, "account")

    async def test_anonymous_never_invokes_and_logout_rejects_inflight_result(self):
        self.accounts.clear()
        with self.assertRaises(PermissionError):
            await self.model.invoke(self.request)

        self.provider.invoke.assert_not_called()
        self.accounts.add("account")

        async def revoke(*args, **kwargs):
            self.accounts.clear()
            return ModelInvocationResult("call", ModelInvocationStatus.COMPLETED)

        self.provider.invoke.side_effect = revoke
        with self.assertRaises(PermissionError):
            await self.model.invoke(self.request)


class MemoryAdmissionContract(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.fixture = integration.SessionIntegrationContract()
        await self.fixture.asyncSetUp()
        self.addAsyncCleanup(self.fixture.asyncTearDown)
        self.addCleanup(self.fixture.doCleanups)
        self.accounts = {"account"}
        self.access = MemoryAccess(lambda actor: actor in self.accounts, lambda _: "local")

    async def test_management_reads_match_http_and_stay_in_the_granted_session(self):
        fixture = self.fixture
        app = FastAPI()
        app.state.ownership_axis = "machine"
        activities = Activities()
        turn = activities.enter(ActivityDomain.TURN)
        self.addCleanup(turn.close)
        live = SimpleNamespace(
            id="s1",
            project_id="test-project",
            ledger=SimpleNamespace(active_turn_id="turn"),
            turn_activity=turn,
            bridge_token="test-token",
        )
        fixture.sessions.bridge_caller = lambda session_id: live if session_id == live.id else None
        self.access.bind("local", "account")
        fixture.memory.owner_for_session = lambda _: "local"
        fixture.memory.access_allowed = lambda _: self.access.available("local")

        local = APIRouter()
        jobs = register_memory_routes(
            app,
            fixture.service,
            fixture.bindings,
            activities=activities,
            sessions=fixture.sessions,
            events=fixture.events,
            memory=fixture.memory,
            authorize_project=fixture.authorize_project,
            management_router=local,
        )
        self.addAsyncCleanup(jobs.aclose)
        local_app = FastAPI()
        local_app.include_router(local)
        headers = {BRIDGE_SESSION_HEADER: live.id, BRIDGE_TOKEN_HEADER: live.bridge_token}
        scope = "/api/serve/memory"
        async with (
            AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as desktop_client,
            AsyncClient(transport=ASGITransport(app=local_app), base_url="http://test") as client,
        ):
            for operation, desktop_path in (
                ("status", "/sessions/s1"),
                ("overview", "/projects/test-project/overview"),
                ("changes", "/sessions/s1/changes"),
            ):
                route = MEMORY_MANAGEMENT_ROUTE_PREFIX + operation
                denied = await client.post(route, json={})
                self.assertEqual(denied.status_code, 403)
                foreign = await client.post(route, headers=headers, json={"session_id": "s2"})
                self.assertEqual(foreign.status_code, 400)
                bridge = await client.post(route, headers=headers, json={})
                desktop = await desktop_client.get(scope + desktop_path)
                self.assertEqual((bridge.status_code, bridge.json()), (200, desktop.json()))
            self.accounts.clear()
            revoked = await client.post(
                MEMORY_MANAGEMENT_ROUTE_PREFIX + "status", headers=headers, json={}
            )
            self.assertEqual(revoked.json(), {"ok": False, "error": "memory_login_required"})

    async def test_both_http_surfaces_require_verified_login_even_with_local_ownership(self):
        fixture = self.fixture
        app = FastAPI()
        app.state.ownership_axis = "machine"

        @app.middleware("http")
        async def verified_identity(request, call_next):
            request.state.user_id = request.headers.get("fixture-verified-actor", "")
            return await call_next(request)

        jobs = register_memory_routes(
            app,
            fixture.service,
            fixture.bindings,
            activities=Activities(),
            sessions=fixture.sessions,
            events=fixture.events,
            memory=fixture.memory,
            login_required=self.access.require_request,
        )
        self.addAsyncCleanup(jobs.aclose)
        store = SimpleNamespace(database=fixture.store.path, enabled=lambda _: True)
        register_perception_routes(
            app,
            SimpleNamespace(store=store),
            resolve=lambda *_: "",
            activities=Activities(),
            login_required=self.access.require_request,
        )
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            for path in ("/api/serve/memory/sessions/s1", "/api/serve/perception/settings"):
                response = await client.get(path)
                self.assertEqual(response.status_code, 401)
                self.assertEqual(response.json()["detail"], "memory_login_required")
                response = await client.get(path, headers={"fixture-verified-actor": "account"})
                self.assertEqual(response.status_code, 200, response.text)
                # A remembered owner never authorizes a later anonymous HTTP request.
                self.assertEqual((await client.get(path)).status_code, 401)
            self.accounts.clear()
            response = await client.get(
                "/api/serve/perception/settings", headers={"fixture-verified-actor": "account"}
            )
            self.assertEqual(response.status_code, 401)

    async def test_logout_hides_pinned_memory_without_changing_pins_or_settings(self):
        memory = self.fixture.memory
        memory.access_allowed = lambda _: self.access.available("local")
        memory.bind("s1", "local", {"global_enabled": True})
        self.assertEqual(memory.refresh("s1"), ())
        self.assertEqual(memory.versions.pins("s1"), {})
        self.access.bind("local", "account")
        memory.bind("s1", "local", {"global_enabled": True})
        pins = memory.versions.pins("s1")
        self.assertTrue(pins)
        self.assertTrue(memory.instructions("s1"))
        self.accounts.clear()
        self.assertEqual(memory.instructions("s1"), "")
        self.assertFalse(any(memory.switches("s1").values()))
        self.assertEqual(memory.query("s1", "turn", "remember", {})["status"], "empty")
        self.assertEqual(memory.refresh("s1"), ())
        self.assertEqual(memory.versions.pins("s1"), pins)
        self.accounts.add("account")
        self.assertTrue(memory.instructions("s1"))


class CaptureAdmissionContract(unittest.IsolatedAsyncioTestCase):
    async def test_logged_out_capture_does_not_create_project_store_or_change_preferences(self):
        fixture = perception.PortContracts()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        service = fixture.service
        allowed = False
        service.access_allowed = lambda _: allowed
        event = dict(
            owner="u",
            kind="literature",
            object_id="paper",
            project_id="A",
            action="comment",
            event_id="one",
            source="note",
            before={},
            after={"text": "A research question"},
            actor="user",
        )
        self.assertTrue(service.capture(**event))
        self.assertFalse(service._services)
        self.assertTrue(service.store.enabled("u"))
        result = await service.generate_summary("u", user_id="account", project_id="A")
        self.assertFalse(result["enabled"])
        allowed = True
        self.assertTrue(service.mode_enabled("u", "project"))
        self.assertTrue(service.capture(**event))
        self.assertTrue(service.for_project("A").store.pending("u", project_id="A"))


if __name__ == "__main__":
    unittest.main()
