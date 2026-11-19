"""Execution credentials cannot survive their original product turn."""

import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from starlette.requests import Request

from service.chat.api.bridge import callback_headers, scoped_bridge_caller
from service.chat.runtime.tools import session_service_tools
from service.cli.bridge import parser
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


class BridgeGrantContracts(unittest.TestCase):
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
