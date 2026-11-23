"""Contracts for purpose-only observation of one recorded subtask execution."""

from __future__ import annotations

import asyncio
import json
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from scholarseed_runtime.contract import DeliveryClass, RuntimeEvent, RuntimeEventKind
from scholarseed_runtime.contract.secret import LaunchSecretScope
from scholarseed_runtime.gateway.driver import RuntimeDriver, RuntimeDriverError
from service.chat.constants import (
    PRODUCT_EVENT_NATIVE_ACTIVITY_COMPLETED,
    PRODUCT_EVENT_SUBAGENT_COMPLETED,
)
from service.chat.persistence.events import ProductEventStore
from service.chat.runtime import secrets as runtime_secrets
from service.chat.runtime.tools import execute_service_tool, service_tool_schema
from service.chat.service.contracts import describe_contract
from service.chat.service.subtasks import observe_subtask, record_subtask_spawn, task_scope
from service.cli import bridge
from service.platform import channel
from service.platform.bridge import TaskObserve

from . import contract_task_lease as leases


class ObservationContract(unittest.TestCase):
    def setUp(self) -> None:
        fixture = leases.TaskLeaseContract()
        self.addCleanup(fixture.doCleanups)
        fixture.setUp()
        self.fixture = fixture
        self.live = fixture.live
        self.live.observation_token = "observe-only-secret"
        self.live.observation_owner_id = self.live.user_id
        self.live.attachment_generation = 1
        self.live._events = ProductEventStore(fixture.catalog.database.resolve())
        self.live._subtask_turn_scopes = {}
        self.live._subtask_scope = lambda: leases.LiveSession._subtask_scope(self.live)
        self.actor_calls = []
        self.on_observe = lambda: None
        self.observed_state = "active"
        self.projection_calls = []
        self.on_projection = lambda: None
        self.on_drain = lambda: None
        self.drain_calls = 0

        async def wait_for_projection(watermark):
            self.projection_calls.append(watermark)
            self.on_projection()
            return watermark

        async def drain_observations():
            self.drain_calls += 1
            self.on_drain()
            return 9

        self.live.runtime_driver = SimpleNamespace(
            wait_for_projection=wait_for_projection, drain_observations=drain_observations
        )

        async def observe_actor(actor_id):
            self.actor_calls.append(actor_id)
            self.on_observe()
            return SimpleNamespace(
                actor_id=actor_id,
                state=self.observed_state,
                generation="native:1",
                revision=3,
                watermark=9,
                safe_error="",
            )

        self.live.runtime_session = SimpleNamespace(
            observe_actor=observe_actor,
            binding=SimpleNamespace(
                opaque_session_ref="native-session",
                product_session_id=self.live.id,
                runtime_id="codex",
            ),
        )
        self.live.runtime_driver.session = self.live.runtime_session
        self.live.ledger.active_turn_id = "native-turn-1"
        self.route = "/api/internal/bridge/task/observe"
        self.headers = {
            "X-ScholarSeed-Session": self.live.id,
            "X-ScholarSeed-Observation-Token": self.live.observation_token,
        }

    def activate(self):
        result = self.fixture.client.post(
            leases.TASK_ACTIVATE_ROUTE,
            json=self.fixture.payload(),
            headers=self.fixture.headers,
        )
        self.assertEqual(result.status_code, 200, result.text)
        context = result.json().get("observation_context")
        self.assertIsNotNone(context, "activation must return a public pinned observation context")
        return context

    def spawn(self, *, ref="execution-one", actor="child-one", scope=None):
        lease = self.live.active_task_lease
        scope = scope or task_scope(self.live.id, lease.skill_name, lease.workspace, lease.run_id)
        self.live._events.append(
            session_id=self.live.id,
            runtime_id="codex",
            vendor_thread_id="native-session",
            vendor_turn_id="native-turn-1",
            vendor_item_id="spawn:" + actor,
            kind=PRODUCT_EVENT_NATIVE_ACTIVITY_COMPLETED,
            payload={
                "subtask": {
                    "key": "review.figures",
                    "execution_ref": ref,
                    "scope": scope,
                    "attempt_id": actor,
                }
            },
            idempotency_key="spawn:" + actor,
        )

    def query(self, context, **updates):
        return self.fixture.client.post(
            self.route,
            json={
                "context": context,
                "key": "review.figures",
                "execution_ref": "execution-one",
                **updates,
            },
            headers=self.headers,
        )

    def test_annotation_binds_execution_reference_only_to_real_spawn(self):
        payload = {
            "activity_type": "agent_collaboration",
            "success": True,
            "details": {
                "operation": "spawnAgent",
                "agent_thread_id": "actual-child",
                "prompt": 'ScholarSeed subtask: {"key":"review.figures","title":"Figures","execution_ref":"execution-one"}\nDraw.',
            },
        }
        record_subtask_spawn(payload, "scope-one")
        self.assertEqual(payload.get("subtask", {}).get("attempt_id"), "actual-child")
        self.assertEqual(payload["subtask"]["execution_ref"], "execution-one")
        self.assertEqual(payload["details"]["prompt"], "Draw.")

    def test_only_dedicated_capability_observes_pinned_scope_and_actor(self):
        context = self.activate()
        self.spawn()
        result = self.query(context)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertTrue(result.json()["observation"]["active"])
        self.assertEqual(self.actor_calls, ["child-one"])
        self.assertEqual(result.json()["context"], context)
        self.assertNotIn(self.live.observation_token, result.text)
        generic = self.fixture.client.post(
            self.route,
            json={"context": context, "key": "review.figures", "execution_ref": "execution-one"},
            headers=self.fixture.headers,
        )
        self.assertEqual(generic.status_code, 403)
        activation = self.fixture.client.post(
            leases.TASK_ACTIVATE_ROUTE, json=self.fixture.payload(), headers=self.headers
        )
        self.assertEqual(activation.status_code, 403)
        self.assertNotEqual(self.query({**context, "scope": "another-scope"}).status_code, 200)
        self.assertNotEqual(self.query(context, execution_ref="other-execution").status_code, 200)

    def test_capability_cannot_cross_its_attachment_owner_before_request(self):
        context = self.activate()
        self.spawn()
        self.live.user_id = "another-owner"
        self.assertEqual(self.query(context).status_code, 403)
        self.assertEqual(self.actor_calls, [])

    def test_reactivation_attachment_and_execution_changes_fail_closed(self):
        context = self.activate()
        self.spawn()
        current = self.activate()
        self.assertNotEqual(context, current)
        self.assertNotEqual(self.query(context).status_code, 200)
        self.on_observe = lambda: setattr(self.live, "attachment_generation", 2)
        self.assertNotEqual(self.query(current).status_code, 200)
        self.live.attachment_generation = 1
        self.on_observe = lambda: self.spawn(actor="child-two")
        self.assertNotEqual(self.query(current).status_code, 200)

    def test_ambiguous_reference_never_follows_a_new_attempt(self):
        context = self.activate()
        self.spawn()
        self.spawn(actor="child-two")
        self.assertNotEqual(self.query(context).status_code, 200)
        self.assertEqual(self.actor_calls, [])

    def test_terminal_record_cannot_become_active(self):
        context = self.activate()
        self.spawn()
        self.live._events.append(
            session_id=self.live.id,
            runtime_id="codex",
            vendor_thread_id="native-session",
            vendor_turn_id="native-turn-1",
            vendor_item_id="child-one",
            kind=PRODUCT_EVENT_SUBAGENT_COMPLETED,
            payload={"subagent_id": "child-one"},
            idempotency_key="terminal",
        )
        result = self.query(context)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertFalse(result.json()["observation"]["active"])
        self.assertTrue(result.json()["observation"]["terminal"])

    def test_inactive_or_unknown_actor_never_establishes_terminal_or_active(self):
        context = self.activate()
        self.spawn()
        for state in ("inactive", "unknown"):
            with self.subTest(state=state):
                self.observed_state = state
                result = self.query(context)
                self.assertEqual(result.status_code, 200, result.text)
                self.assertFalse(result.json()["observation"]["active"])
                self.assertFalse(result.json()["observation"]["confirmed"])
                self.assertFalse(result.json()["observation"]["terminal"])

    def test_ownership_or_lease_change_during_actor_read_is_rejected(self):
        context = self.activate()
        self.spawn()
        changes = (
            ("user_id", "foreign-owner"),
            ("project_id", "foreign-project"),
            ("runtime_session", object()),
            ("active_task_lease", None),
            ("task_lease_revision", 999),
            ("terminating", True),
        )
        for attribute, changed in changes:
            original = getattr(self.live, attribute)
            self.on_observe = lambda a=attribute, v=changed: setattr(self.live, a, v)
            with self.subTest(attribute=attribute):
                self.assertNotEqual(self.query(context).status_code, 200)
            setattr(self.live, attribute, original)

    def test_successor_execution_does_not_adopt_a_previous_reference(self):
        context = self.activate()
        self.spawn()
        self.spawn(ref="execution-two", actor="child-two")
        self.assertNotEqual(self.query(context).status_code, 200)
        self.assertEqual(self.actor_calls, [])

    def test_delayed_successor_projection_rejects_previous_reference(self):
        context = self.activate()
        self.spawn()
        self.on_projection = lambda: self.spawn(ref="execution-two", actor="child-two")
        result = self.query(context)
        self.assertNotEqual(result.status_code, 200, result.text)
        self.assertEqual(self.projection_calls, [9])

    def test_delayed_terminal_projection_is_read_before_returning_status(self):
        context = self.activate()
        self.spawn()

        def terminal():
            self.live._events.append(
                session_id=self.live.id,
                runtime_id="codex",
                vendor_thread_id="native-session",
                vendor_turn_id="native-turn-1",
                vendor_item_id="child-one",
                kind=PRODUCT_EVENT_SUBAGENT_COMPLETED,
                payload={"subagent_id": "child-one"},
                idempotency_key="delayed-terminal",
            )

        self.on_projection = terminal
        result = self.query(context)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertTrue(result.json()["observation"]["terminal"])
        self.assertFalse(result.json()["observation"]["active"])
        self.assertEqual(self.projection_calls, [9])

    def test_initial_unprojected_spawn_drains_once_before_exact_lookup(self):
        context = self.activate()
        self.on_drain = self.spawn
        result = self.query(context)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(self.drain_calls, 1)
        self.assertEqual(self.actor_calls, ["child-one"])
        self.assertEqual(self.projection_calls, [9])

    def test_ambiguous_superseded_and_missing_references_do_not_retry(self):
        context = self.activate()
        missing = self.query(context)
        self.assertNotEqual(missing.status_code, 200)
        self.assertEqual(self.drain_calls, 1)
        self.spawn()
        self.spawn(ref="execution-two", actor="child-two")
        self.assertNotEqual(self.query(context).status_code, 200)
        self.assertEqual(self.drain_calls, 1)
        self.spawn(actor="child-three")
        self.assertNotEqual(self.query(context).status_code, 200)
        self.assertEqual(self.drain_calls, 1)

    def test_initial_drain_rechecks_context_and_never_uses_replacement_driver(self):
        context = self.activate()
        self.on_drain = lambda: setattr(self.live, "task_lease_revision", 999)
        result = self.query(context)
        self.assertEqual(result.status_code, 400, result.text)
        self.assertEqual(result.json()["error"], "task_observation_context_stale")
        self.assertEqual(self.actor_calls, [])
        self.assertEqual(self.drain_calls, 1)

    def test_real_gateway_projects_delayed_successor_before_observation_returns(self):
        context = self.activate()
        self.spawn()
        command = TaskObserve.model_validate(
            {"context": context, "key": "review.figures", "execution_ref": "execution-one"}
        )

        async def scenario():
            queue = asyncio.Queue()
            projecting = asyncio.Event()
            release = asyncio.Event()
            observed = asyncio.Event()
            runtime = self.live.runtime_session
            original_observe = runtime.observe_actor

            async def events():
                while True:
                    yield await queue.get()

            async def detach():
                return None

            async def observe_actor(actor):
                result = await original_observe(actor)
                observed.set()
                return result

            async def project(_event):
                projecting.set()
                await release.wait()
                self.spawn(ref="execution-two", actor="child-two")

            runtime.events = events
            runtime.detach = detach
            runtime.observe_actor = observe_actor
            driver = RuntimeDriver(runtime, project)
            self.live.runtime_driver = driver
            driver.start()
            queue.put_nowait(
                RuntimeEvent(
                    schema_version=1,
                    event_id="delayed-spawn",
                    runtime_id="codex",
                    product_session_id=self.live.id,
                    native_session_id="native-session",
                    process_generation=1,
                    sequence=9,
                    kind=RuntimeEventKind.TOOL_COMPLETED,
                    delivery=DeliveryClass.MUST_PERSIST,
                    observed_at="2026-11-23T00:00:00Z",
                    native_turn_id="native-turn-1",
                    payload={},
                )
            )
            observation = asyncio.create_task(
                observe_subtask(self.live, command, caller=lambda _id: self.live)
            )
            try:
                await projecting.wait()
                await observed.wait()
                self.assertFalse(observation.done())
                release.set()
                with self.assertRaisesRegex(ValueError, "task_observation_execution_superseded"):
                    await observation
            finally:
                release.set()
                await driver.close()
                await asyncio.gather(observation, return_exceptions=True)

        asyncio.run(scenario())

    def test_context_driver_and_owner_change_during_projection_are_rejected(self):
        context = self.activate()
        self.spawn()
        changes = (
            ("runtime_driver", object()),
            ("runtime_session", object()),
            ("attachment_generation", 2),
            ("active_task_lease", None),
            ("task_lease_revision", 999),
            ("user_id", "another-owner"),
            ("project_id", "another-project"),
            ("terminating", True),
        )
        for attribute, changed in changes:
            original = getattr(self.live, attribute)
            self.on_projection = lambda a=attribute, v=changed: setattr(self.live, a, v)
            with self.subTest(attribute=attribute):
                self.assertNotEqual(self.query(context).status_code, 200)
            setattr(self.live, attribute, original)

    def test_driver_change_during_actor_read_is_rejected(self):
        context = self.activate()
        self.spawn()
        self.on_observe = lambda: setattr(self.live, "runtime_driver", object())
        self.assertNotEqual(self.query(context).status_code, 200)
        self.assertEqual(self.projection_calls, [])

    def test_failed_projection_never_returns_confirmed_actor(self):
        context = self.activate()
        self.spawn()

        def fail():
            raise RuntimeDriverError("private projection failure")

        self.on_projection = fail
        result = self.query(context)
        self.assertEqual(result.status_code, 400, result.text)
        self.assertEqual(result.json()["error"], "task_observation_unavailable")

    def test_cancelled_projection_propagates_without_observation_result(self):
        context = self.activate()
        self.spawn()
        command = TaskObserve.model_validate(
            {"context": context, "key": "review.figures", "execution_ref": "execution-one"}
        )

        async def scenario():
            waiting = asyncio.Event()
            release = asyncio.Event()

            async def project(_watermark):
                waiting.set()
                await release.wait()

            self.live.runtime_driver.wait_for_projection = project
            observation = asyncio.create_task(
                observe_subtask(self.live, command, caller=lambda _id: self.live)
            )
            try:
                entered = asyncio.create_task(waiting.wait())
                try:
                    done, _pending = await asyncio.wait(
                        (entered, observation), return_when=asyncio.FIRST_COMPLETED
                    )
                    self.assertIn(
                        entered, done, "observation returned before waiting for projection"
                    )
                finally:
                    entered.cancel()
                    await asyncio.gather(entered, return_exceptions=True)
                self.assertFalse(observation.done())
                observation.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await observation
            finally:
                release.set()
                observation.cancel()
                await asyncio.gather(observation, return_exceptions=True)

        asyncio.run(scenario())

    def test_status_cli_routes_only_to_purpose_transport(self):
        payload = {
            "context": {"turn_id": "turn", "generation": 1, "lease_revision": 1, "scope": "scope"},
            "key": "review.figures",
            "execution_ref": "execution-one",
        }
        with (
            patch("service.cli.bridge.request_observation", return_value={"ok": True}) as observe,
            patch("service.cli.bridge.request") as generic,
        ):
            self.assertEqual(bridge.execute("task", "observe", json.dumps(payload)), {"ok": True})
        observe.assert_called_once_with(payload)
        generic.assert_not_called()

    def test_observation_transport_rejects_nonlocal_capability_destinations(self):
        with patch.dict(
            os.environ,
            {
                "SCHOLARSEED_OBSERVATION_TOKEN": "tool-only-secret",
                "SCHOLARSEED_OBSERVATION_SESSION": "session",
                "SCHOLARSEED_OBSERVATION_BASE_URL": "https://example.invalid",
            },
            clear=True,
        ):
            with patch("service.platform.channel.httpx.Client") as client:
                with self.assertRaisesRegex(
                    ValueError, "task_observation_local_transport_required"
                ):
                    channel.request_observation({})
                client.assert_not_called()

    def test_cli_only_observation_is_not_advertised_or_dispatched_as_a_model_tool(self):
        task_schema = next(
            branch
            for branch in service_tool_schema()["oneOf"]
            if branch["properties"]["capability"].get("const") == "task"
        )
        self.assertNotIn("observe", task_schema["properties"]["operation"]["enum"])
        self.assertTrue(describe_contract("task", "observe")["cli_only"])
        result = asyncio.run(
            execute_service_tool(
                {"capability": "task", "operation": "observe", "request": {}},
                session_id="session",
                token="generic-secret",
                local_socket=None,
            )
        )
        self.assertEqual(result["error"], "bridge_operation_cli_only")

    def test_dedicated_tool_transport_reads_status_without_any_bridge_credential(self):
        context = self.activate()
        self.spawn()
        payload = {"context": context, "key": "review.figures", "execution_ref": "execution-one"}
        with (
            patch.dict(
                os.environ,
                {
                    "SCHOLARSEED_OBSERVATION_TOKEN": self.live.observation_token,
                    "SCHOLARSEED_OBSERVATION_SESSION": self.live.id,
                    "SCHOLARSEED_OBSERVATION_SOCKET": str(self.fixture.root / "api.sock"),
                },
                clear=True,
            ),
            patch("service.platform.channel.httpx.Client") as client,
        ):
            client.return_value.__enter__.return_value = self.fixture.client
            with patch.object(
                self.fixture.client, "stream", wraps=self.fixture.client.stream
            ) as stream:
                result = bridge.execute("task", "observe", json.dumps(payload))
            headers = stream.call_args.kwargs["headers"]
            self.assertNotIn("X-ScholarSeed-Bridge-Token", headers)
            self.assertEqual(
                headers["X-ScholarSeed-Observation-Token"], self.live.observation_token
            )
            self.assertFalse(client.call_args.kwargs["trust_env"])
        self.assertTrue(result["observation"]["active"])

    def test_cli_observation_uses_purpose_auth_without_generic_bridge(self):
        with patch.dict(os.environ, {}, clear=True):
            result = bridge.main(
                [
                    "task",
                    "observe",
                    "--json",
                    json.dumps(
                        {
                            "context": {
                                "turn_id": "turn",
                                "generation": 1,
                                "lease_revision": 1,
                                "scope": "scope",
                            },
                            "key": "review.figures",
                            "execution_ref": "execution-one",
                        }
                    ),
                ]
            )
        self.assertEqual(result, 1)

    def test_observation_credentials_are_explicit_tool_secrets_and_never_inherited(self):
        environment = getattr(runtime_secrets, "observation_environment", None)
        self.assertIsNotNone(environment, "observation requires a dedicated tool environment")
        with patch.dict(
            os.environ, {"SCHOLARSEED_OBSERVATION_TOKEN": "foreign-inherited-token"}, clear=True
        ):
            tools = environment(
                "session", "tool-only-secret", local_socket=self.fixture.root / "api.sock"
            )
            intent, port = runtime_secrets._launch_secret_contract(
                {}, tool_environment=tools, cwd=self.fixture.root
            )
            projected = {
                (binding.scope, binding.name): asyncio.run(port.resolve(binding.secret_ref)).value
                for binding in intent.bindings
            }
            self.assertEqual(
                projected[(LaunchSecretScope.TOOL, "SCHOLARSEED_OBSERVATION_TOKEN")],
                "tool-only-secret",
            )
            self.assertFalse(
                any(
                    scope is LaunchSecretScope.PROCESS
                    for scope, name in projected
                    if name.startswith("SCHOLARSEED_OBSERVATION_")
                )
            )
            self.assertNotIn("tool-only-secret", repr(intent))
            self.assertNotIn("SCHOLARSEED_BRIDGE_TOKEN", [name for scope, name in projected])
            warmup, _ = runtime_secrets._launch_secret_contract({})
            self.assertFalse(
                any(
                    binding.name.startswith("SCHOLARSEED_OBSERVATION_")
                    for binding in warmup.bindings
                )
            )
            self.assertIn("SCHOLARSEED_OBSERVATION_TOKEN", warmup.remove_environment)


if __name__ == "__main__":
    unittest.main()
