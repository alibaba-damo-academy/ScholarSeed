"""Execution credentials cannot survive their original product turn."""

import asyncio
import os
import tempfile
import unittest
from contextlib import closing, nullcontext
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from starlette.requests import Request

from scholarseed_runtime.contract import CommandReceipt, CommandState, PermissionIntent
from scholarseed_runtime.contract.input import TurnInput
from scholarseed_runtime.gateway.driver import RuntimeCommandError
from service import paths
from service.chat.api.bridge import callback_headers, scoped_bridge_caller
from service.chat.runtime.live import LiveSession
from service.chat.runtime.tools import session_service_tools
from service.platform import grants
from service.platform.bridge import (
    BRIDGE_CALLBACK_REQUEST_HEADER,
    BRIDGE_CALLBACK_TURN_HEADER,
    BRIDGE_REQUESTS,
)
from service.platform.channel import context
from service.platform.grants import BridgeGrant, read_context
from service.platform.vocabulary import (
    BRIDGE_INVOCATION_HEADER,
    BRIDGE_SESSION_HEADER,
    BRIDGE_TOKEN_HEADER,
)

from .bridge_baseline import parser


class BridgeGrantContracts(unittest.TestCase):
    def setUp(self):
        # These contracts exercise POSIX isolation independently of the host OS.
        platform = patch.object(grants, "WINDOWS_CONTEXT", False)
        platform.start()
        self.addCleanup(platform.stop)

    def test_shared_path_uses_os_programdata_and_partitions_account_and_profile(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary)
            with (
                patch.object(paths, "sys", SimpleNamespace(platform="win32")),
                patch.object(
                    paths, "common_data_directory", return_value=str(base / "ProgramData")
                ) as known,
                patch.object(
                    paths.windows, "current_sid", return_value="S-1-5-21-fixture"
                ) as identity,
                patch.dict(os.environ, {"ProgramData": str(base / "untrusted")}),
            ):
                first = paths.bridge_context_directory(base / "home-a")
                expected = (
                    base
                    / "ProgramData"
                    / (paths.BRIDGE_SHARED_NAMESPACE + sha256(b"S-1-5-21-fixture").hexdigest())
                    / paths.storage_instance_id(base / "home-a")
                    / "bridge-contexts"
                )
                self.assertEqual(first, expected)
                self.assertNotEqual(first, paths.bridge_context_directory(base / "home-b"))
                identity.return_value = "S-1-5-21-other"
                self.assertNotEqual(first, paths.bridge_context_directory(base / "home-a"))
                known.assert_called()
                self.assertFalse(first.exists())
            with (
                patch.object(paths, "sys", SimpleNamespace(platform="darwin")),
                patch.object(paths, "common_data_directory") as known,
            ):
                self.assertEqual(paths.bridge_context_directory(base), base / "bridge-contexts")
                known.assert_not_called()

    def test_context_read_failure_identifies_stage_without_credentials(self):
        with tempfile.TemporaryDirectory() as temporary:
            missing = Path(temporary) / "missing" / "context.json"
            with (
                self.assertLogs(grants.LOGGER, level="WARNING") as logs,
                self.assertRaises(OSError),
            ):
                read_context(missing)
            self.assertIn("stage=directory", logs.output[0])
            self.assertIn(str(missing.parent), logs.output[0])
            missing.parent.mkdir(mode=0o700)
            with (
                self.assertLogs(grants.LOGGER, level="WARNING") as logs,
                self.assertRaises(OSError),
            ):
                read_context(missing)
            self.assertIn("stage=file", logs.output[0])

    def test_windows_shared_context_keeps_unrelated_policy_and_revokes_on_close(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            with (
                patch.object(grants, "WINDOWS_CONTEXT", True),
                patch.object(
                    grants, "bridge_context_directory", return_value=root / "bridge-contexts"
                ),
                patch.object(
                    grants,
                    "open_shared_context_directory",
                    side_effect=lambda store, scope: closing(
                        grants.open_private_directory(root, (store.name, scope))
                    ),
                ),
                patch.object(grants, "shared_context_lock", return_value=nullcontext()),
            ):
                first = BridgeGrant.create("a", "a", "http://localhost", None, root=root)
                second = BridgeGrant.create("b", "b", "http://localhost", None, root=root)
                permission = PermissionIntent(
                    deny_read_roots=(root / "unrelated-secret",), read_only_roots=(root / "tools",)
                )
                self.assertEqual(first.restrict(permission), permission)
                self.assertEqual(read_context(first.path)["token"], first.token)
                self.assertEqual(read_context(second.path)["session_id"], "b")
                self.assertNotIn(first.token, first.environment.values())
                owner = SimpleNamespace(bridge_activity=object(), publication_turn_id="native")
                first.activate(owner)
                self.assertTrue(first.authenticates(owner, first.token))
                first.close()
                first.close()
                self.assertFalse(first.authenticates(owner, first.token))
                self.assertFalse(first.path.exists())
                self.assertTrue(second.path.exists())
                second.close()

    def test_private_scope_exposes_only_own_context_and_close_is_idempotent(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            first = BridgeGrant.create("a", "a", "http://localhost", None, root=root)
            second = BridgeGrant.create("b", "b", "http://localhost", None, root=root)
            permission = first.restrict(PermissionIntent())
            self.assertIn(first.path.parent.parent, permission.deny_read_roots)
            self.assertEqual(permission.read_only_roots, (first.path.parent,))
            self.assertFalse(second.path.is_relative_to(first.path.parent))
            inherited = second.restrict(permission)
            self.assertEqual(inherited.read_only_roots, (second.path.parent,))
            paired = first.restrict(permission, companions=(second,))
            self.assertEqual(paired.read_only_roots, (first.path.parent, second.path.parent))
            self.assertEqual(paired.deny_read_roots, permission.deny_read_roots)
            self.assertEqual(paired.writable_roots, permission.writable_roots)
            self.assertNotIn(first.token, first.environment.values())
            first.close()
            first.close()
            self.assertFalse(first.path.parent.exists())
            self.assertTrue(second.path.exists())
            second.close()

    def test_steer_rebinds_only_the_same_live_native_execution(self):
        with tempfile.TemporaryDirectory() as temporary:
            grant = BridgeGrant.create(
                "request", "session", "http://localhost", None, root=Path(temporary)
            )
            owner = SimpleNamespace(
                active_product_turn_id="initial",
                product_turn_generation=1,
                interrupt_generation=0,
                attachment_generation=1,
                vendor_thread_id="thread",
                bridge_activity=object(),
                publication_turn_id="native",
                cli_context=grant,
                observation_context=None,
                runtime_session=SimpleNamespace(
                    steer=AsyncMock(
                        return_value=CommandReceipt("steer", CommandState.ACCEPTED, "native")
                    )
                ),
            )
            grant.activate(owner)
            asyncio.run(
                LiveSession.steer_runtime(
                    owner, TurnInput((), client_user_message_id="steer"), "native"
                )
            )
            self.assertTrue(grant.authenticates(owner, grant.token))
            owner.runtime_session.steer.return_value = CommandReceipt(
                "rejected", CommandState.REJECTED
            )
            with self.assertRaises(RuntimeCommandError):
                asyncio.run(
                    LiveSession.steer_runtime(
                        owner, TurnInput((), client_user_message_id="rejected"), "native"
                    )
                )
            self.assertEqual(owner.active_product_turn_id, "steer")
            self.assertTrue(grant.authenticates(owner, grant.token))
            owner.active_product_turn_id = "unadmitted"
            self.assertFalse(grant.authenticates(owner, grant.token))
            owner.interrupt_generation += 1
            with self.assertRaises(ValueError):
                grant.rebind_product_turn(owner, "steer", "native")
            grant.close()

    def test_unknown_steer_outcome_and_one_shot_interrupt_revoke_authority(self):
        with tempfile.TemporaryDirectory() as temporary:
            grant = BridgeGrant.create(
                "request", "session", "http://localhost", None, root=Path(temporary)
            )
            owner = SimpleNamespace(
                active_product_turn_id="initial",
                bridge_activity=object(),
                publication_turn_id="native",
                cli_context=grant,
                observation_context=None,
                user_interrupted=False,
                runtime_session=SimpleNamespace(
                    steer=AsyncMock(side_effect=OSError("lost receipt"))
                ),
            )
            grant.activate(owner)
            owner.user_interrupted = True
            self.assertFalse(grant.authenticates(owner, grant.token))
            owner.user_interrupted = False
            with self.assertRaises(OSError):
                asyncio.run(
                    LiveSession.steer_runtime(
                        owner, TurnInput((), client_user_message_id="unknown"), "native"
                    )
                )
            self.assertTrue(grant.revoked)
            self.assertFalse(grant.path.exists())

    def test_generic_bridge_is_not_registered_as_a_native_tool(self):
        for enabled in (False, True):
            self.assertNotIn(
                "scholarseed_bridge",
                {tool.name for tool in session_service_tools(product_plan=enabled)},
            )

    def test_cli_covers_the_complete_operation_registry(self):
        root = parser()
        groups = next(action for action in root._actions if action.dest == "capability").choices
        actual = {
            (capability, operation)
            for capability, group in groups.items()
            for operation in next(
                action for action in group._actions if action.dest == "operation"
            ).choices
        }
        self.assertEqual(actual, set(BRIDGE_REQUESTS))

    def test_cli_never_uses_legacy_environment_tokens(self):
        with patch.dict(os.environ, {"SCHOLARSEED_BRIDGE_TOKEN": "fixture"}, clear=True):
            with self.assertRaises(ValueError):
                context()

    def test_cli_callback_turn_comes_from_the_authenticated_grant(self):
        with tempfile.TemporaryDirectory() as temporary:
            grant = BridgeGrant.create(
                "request", "session", "http://localhost", None, root=Path(temporary)
            )
            owner = SimpleNamespace(
                id="session",
                bridge_token="host-only",
                cli_context=grant,
                observation_context=None,
                bridge_activity=object(),
                publication_turn_id="actual-native-turn",
                product_turn_generation=1,
            )
            grant.activate(owner)
            headers = {
                BRIDGE_SESSION_HEADER: "session",
                BRIDGE_TOKEN_HEADER: grant.token,
                BRIDGE_INVOCATION_HEADER: "invocation",
                BRIDGE_CALLBACK_TURN_HEADER: "forged-turn",
            }
            request = Request(
                {
                    "type": "http",
                    "headers": [
                        (name.lower().encode(), value.encode()) for name, value in headers.items()
                    ],
                }
            )
            self.assertIs(scoped_bridge_caller(request, lambda _: owner), owner)
            self.assertEqual(
                callback_headers(request)[BRIDGE_CALLBACK_TURN_HEADER], "actual-native-turn"
            )
            self.assertEqual(
                callback_headers(request)[BRIDGE_CALLBACK_REQUEST_HEADER], "invocation"
            )
            owner.product_turn_generation += 1
            self.assertIsNone(scoped_bridge_caller(request, lambda _: owner))
            grant.close()

    def test_immutable_scope_rejects_other_owner_later_turn_and_revocation(self):
        with tempfile.TemporaryDirectory() as temporary:
            grant = BridgeGrant.create(
                "request", "session-a", "http://localhost", None, root=Path(temporary)
            )
            owner = SimpleNamespace(
                active_product_turn_id="product-a",
                product_turn_generation=1,
                interrupt_generation=0,
                attachment_generation=1,
                vendor_thread_id="thread-a",
                bridge_activity=object(),
                publication_turn_id="native-a",
            )
            grant.activate(owner)
            self.assertEqual(read_context(grant.path)["session_id"], "session-a")
            self.assertNotIn(grant.token, repr(grant))
            self.assertTrue(grant.authenticates(owner, grant.token))
            self.assertFalse(grant.authenticates(SimpleNamespace(**vars(owner)), grant.token))
            owner.product_turn_generation += 1
            self.assertFalse(grant.authenticates(owner, grant.token))
            owner.product_turn_generation -= 1
            owner.publication_turn_id = "native-b"
            self.assertFalse(grant.authenticates(owner, grant.token))
            owner.publication_turn_id = "native-a"
            grant.close()
            self.assertFalse(grant.authenticates(owner, grant.token))
            self.assertFalse(grant.path.exists())

    @unittest.skipUnless(os.name == "posix", "POSIX symlink rejection")
    def test_context_rejects_substituted_leaf(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            grant = BridgeGrant.create("request", "session", "http://localhost", None, root=root)
            other = root / "other"
            grant.path.rename(other)
            grant.path.symlink_to(other)
            with self.assertRaises((OSError, ValueError)):
                read_context(grant.path)


if __name__ == "__main__":
    unittest.main()
