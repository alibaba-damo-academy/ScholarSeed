"""Operation help gate and Python/Go wire comparison."""

from __future__ import annotations

import json
import os
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import unittest
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from service.chat.service.contracts import bundled_contracts
from service.cli.catalog import CATALOG_PATH, HELP_SOURCE, catalog_bytes, check_catalog
from service.platform.grants import BridgeGrant

REPOSITORY = Path(__file__).resolve().parents[3]
CLI_ENV = "SCHOLARSEED_TEST_CLI"
EXECUTION_TIMEOUT = 10
MATCHING_CALL_ID = "53be1a16-efc2-41fe-8741-b72198d57228"


class CatalogContract(unittest.TestCase):
    def test_generated_catalog_matches_serves_registry(self) -> None:
        check_catalog(REPOSITORY / CATALOG_PATH)

    def test_discovery_is_not_exposed_as_a_cli_command(self) -> None:
        catalog = json.loads(catalog_bytes())
        self.assertNotIn("contract", catalog["groups"])
        self.assertNotIn(
            "contract", {operation["capability"] for operation in catalog["operations"]}
        )
        self.assertNotIn("contract.jsonl", bundled_contracts())

    def test_gate_rejects_missing_operations_placeholder_help_and_bad_examples(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            draft = Path(directory) / "help.json"
            for problem in ("missing", "summary", "example"):
                with self.subTest(problem):
                    source = json.loads(HELP_SOURCE.read_bytes())
                    operation = source["history"]["operations"]["read"]
                    if problem == "missing":
                        del source["history"]["operations"]["read"]
                    elif problem == "summary":
                        operation["summary"] = "TODO describe this operation later"
                    else:
                        operation["example"] = {"session_id": None}
                    draft.write_text(json.dumps(source), encoding="utf-8")
                    with self.assertRaisesRegex(
                        ValueError,
                        {
                            "missing": "coverage differs",
                            "summary": "specific description",
                            "example": "example does not satisfy",
                        }[problem],
                    ):
                        catalog_bytes(draft)

    def test_retired_python_entry_has_only_a_migration_notice(self) -> None:
        result = subprocess.run(
            [sys.executable, "-m", "service.cli.bridge", "history", "list", "--stdin"],
            input=b'{"unexpected":"input"}',
            capture_output=True,
            timeout=EXECUTION_TIMEOUT,
        )
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, b"")
        self.assertIn(b"retired", result.stderr)
        self.assertIn(b"scholarseed-cli --help", result.stderr)


@contextmanager
def wire_fixture():
    calls = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_arguments):
            pass

        def do_POST(self):
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            calls.append((self.path, request, self.headers["X-ScholarSeed-Invocation"]))
            payload = {"ok": True, "request": request}
            status = 200
            if request.get("query") == "missing":
                status = 403
                payload = {"ok": False, "error": "bridge_access_denied"}
            elif "files" in request:
                payload = {
                    "ok": True,
                    "status": "partial",
                    "items": [{"ok": True}, {"ok": False, "error": "path_missing"}],
                    "retry_files": [request["files"][-1]],
                }
            self.send_response(status)
            self.end_headers()
            self.wfile.write(json.dumps(payload).encode())

    with tempfile.TemporaryDirectory(
        prefix="ss-cli-", dir="/tmp" if sys.platform == "darwin" else None
    ) as temporary:
        root = Path(temporary).resolve()
        if sys.platform == "darwin":
            endpoint = root / "api.sock"
            server = socketserver.UnixStreamServer(str(endpoint), Handler)
            base_url = "http://localhost"
        else:
            endpoint = None
            server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
            base_url = f"http://127.0.0.1:{server.server_port}"
        grant = BridgeGrant.create("test-turn", "fixture-session", base_url, endpoint, root=root)
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            yield root, grant, calls
        finally:
            grant.close()
            server.shutdown()
            thread.join()
            server.server_close()


class WireContract(unittest.TestCase):
    @unittest.skipUnless(os.environ.get(CLI_ENV), f"{CLI_ENV} supplies the built CLI")
    def test_default_omission_explicit_null_business_refusal_and_partial_receipt(self) -> None:
        executable = str(Path(os.environ[CLI_ENV]).resolve())
        python = [sys.executable, "-m", __package__ + ".bridge_baseline"]
        with wire_fixture() as (root, grant, calls):
            environment = {**os.environ, **grant.environment}
            cases = (
                (["history", "list"], None, 0),
                (
                    ["plan", "structure"],
                    {
                        "operation": "create",
                        "plan_id": "plan-1",
                        "request_id": "request-1",
                        "turn_id": "turn-1",
                        "expected_revision": 0,
                        "estimate": None,
                        "items": [{"id": "one", "content": "Review the data"}],
                    },
                    0,
                ),
                (["history", "search"], {"query": "missing"}, 1),
                (["artifact", "publish-many"], {"files": [{"path": "a.md"}, {"path": "b.md"}]}, 0),
            )
            for operation, body, status in cases:
                with self.subTest(operation):
                    args = [*operation, "--call-id", MATCHING_CALL_ID]
                    if body is not None:
                        args += ["--json", json.dumps(body)]
                    before = len(calls)
                    actual = []
                    for command in (python, [executable]):
                        command_result = subprocess.run(
                            [*command, *args],
                            env=environment,
                            capture_output=True,
                            timeout=EXECUTION_TIMEOUT,
                        )
                        self.assertEqual(command_result.returncode, status, command_result.stderr)
                        receipt = json.loads(command_result.stdout)
                        receipt.pop("next_action", None)
                        actual.append(receipt)
                    self.assertEqual(len(calls), before + 2)
                    self.assertEqual(calls[-1], calls[-2])
                    self.assertEqual(actual[0], actual[1])
            nested = root / "nested"
            nested.mkdir()
            (nested / "request.json").write_text('{"limit":2}', encoding="utf-8")
            file_result = subprocess.run(
                [executable, "history", "list", "--request-file", "request.json"],
                cwd=nested,
                env=environment,
                capture_output=True,
                timeout=EXECUTION_TIMEOUT,
            )
            self.assertEqual(file_result.returncode, 0, file_result.stdout)
            self.assertEqual(calls[-1][1], {"limit": 2})
            grant.close()
            expired = subprocess.run(
                [executable, "history", "list"],
                env=environment,
                capture_output=True,
                timeout=EXECUTION_TIMEOUT,
            )
            self.assertEqual(expired.returncode, 1)
            self.assertEqual(json.loads(expired.stdout)["error"], "bridge_context_unavailable")


if __name__ == "__main__":
    unittest.main()
