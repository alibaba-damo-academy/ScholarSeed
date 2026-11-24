"""Long acquisition responses survive the ordinary bridge read timeout."""

from __future__ import annotations

import asyncio
import io
import json
import os
import socket
import socketserver
import tempfile
import threading
import time
import unittest
from contextlib import chdir, contextmanager, redirect_stderr, redirect_stdout
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import httpx
from pydantic import ValidationError

from service.capabilities.domain import SkillAdmission
from service.chat.runtime.tools import execute_service_tool as execute_native_tool
from service.platform import channel
from service.platform.bridge import (
    BRIDGE_CALLBACK_REQUEST_HEADER,
    BRIDGE_CALLBACK_TURN_HEADER,
    BRIDGE_REQUESTS,
)
from service.platform.channel import BridgeResponseError
from service.platform.grants import BridgeGrant, read_context
from service.platform.vocabulary import (
    BRIDGE_CONTEXT_ENV,
    BRIDGE_INVOCATION_HEADER,
    BRIDGE_SESSION_ENV,
    BRIDGE_SESSION_HEADER,
    BRIDGE_SOCKET_ENV,
    BRIDGE_TOKEN_ENV,
    BRIDGE_TOKEN_HEADER,
    INTERNAL_BASE_URL_ENV,
)

from .bridge_baseline import execute
from .bridge_baseline import main as cli_main


@contextmanager
def bridge_environment(values, *, clear=False, workdir=None):
    """Host-issued private-file fixtures, never a product environment fallback."""
    if not values.get(BRIDGE_TOKEN_ENV) or not values.get(BRIDGE_SESSION_ENV):
        with patch.dict(os.environ, values, clear=clear):
            yield
        return
    with tempfile.TemporaryDirectory() as temporary:
        grant = BridgeGrant.create(
            "transport",
            values[BRIDGE_SESSION_ENV],
            values.get(INTERNAL_BASE_URL_ENV, ""),
            Path(values[BRIDGE_SOCKET_ENV]) if values.get(BRIDGE_SOCKET_ENV) else None,
            root=Path(temporary),
            workdir=workdir,
        )
        document = read_context(grant.path)
        document["token"] = values[BRIDGE_TOKEN_ENV]  # Known, non-secret contract fixture.
        grant.path.write_text(json.dumps(document))
        try:
            with patch.dict(
                os.environ, {**values, BRIDGE_CONTEXT_ENV: str(grant.path)}, clear=clear
            ):
                yield
        finally:
            grant.close()


@contextmanager
def transport_timeout(seconds):
    with (
        patch("service.platform.channel.BRIDGE_TIMEOUT_SECONDS", seconds),
        patch("service.chat.runtime.tools.BRIDGE_TIMEOUT_SECONDS", seconds),
    ):
        yield


async def execute_transport(arguments, **scope):
    """Exercise retained typed tools or the real CLI parser and entrypoint."""
    if "tool_name" in scope:
        return await execute_native_tool(arguments, **scope)
    argv = [arguments["capability"], arguments["operation"]]
    if "request" in arguments:
        argv += ["--json", json.dumps(arguments["request"])]
    if "request_file" in arguments:
        argv += ["--request-file", str(arguments["request_file"])]
    current = channel.context()
    values = {
        INTERNAL_BASE_URL_ENV: current["base_url"],
        BRIDGE_SOCKET_ENV: current["socket"],
        BRIDGE_SESSION_ENV: scope.get("session_id", current["session_id"]),
        BRIDGE_TOKEN_ENV: scope.get("token", current["token"]),
    }
    output = io.StringIO()
    with (
        bridge_environment(values, workdir=scope.get("workdir")),
        redirect_stdout(output),
        redirect_stderr(io.StringIO()),
    ):
        try:
            cli_main(argv)
        except SystemExit:
            return {"ok": False, "error": "bridge_invalid_parameters"}
    return json.loads(output.getvalue())


@contextmanager
def slow_backend(status=200, payload=None, received_requests=None):
    body = json.dumps(payload or {"ok": True, "completed": True}).encode()
    received_headers = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            received_headers.append(dict(self.headers))
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if received_requests is not None:
                received_requests.append(request)
            time.sleep(0.3)
            try:
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except ConnectionError:
                pass  # The ordinary-operation test deliberately times out.

        def log_message(self, *_args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            with (
                bridge_environment(
                    {
                        INTERNAL_BASE_URL_ENV: f"http://127.0.0.1:{server.server_port}",
                        BRIDGE_SESSION_ENV: "transport-test",
                        BRIDGE_TOKEN_ENV: "transport-test",
                        BRIDGE_SOCKET_ENV: "",
                    },
                ),
                patch("service.platform.channel.BRIDGE_TIMEOUT_SECONDS", 0.1),
                patch("service.chat.runtime.tools.BRIDGE_TIMEOUT_SECONDS", 0.1),
            ):
                yield received_headers
        finally:
            server.shutdown()
            worker.join()


class BridgeTransportContract(unittest.TestCase):
    def setUp(self):
        self.enterContext(
            bridge_environment(
                {
                    INTERNAL_BASE_URL_ENV: "http://127.0.0.1",
                    BRIDGE_TOKEN_ENV: "transport-test",
                    BRIDGE_SESSION_ENV: "transport-test",
                    BRIDGE_SOCKET_ENV: "",
                }
            )
        )

    def test_request_file_sends_complete_large_body_without_model_copying(self):
        payload = {
            "request_id": "file-data",
            "slot": "rich-content.compose",
            "title": "Plot",
            "data": {"text": "数值" * 10000},
        }
        received_requests = []
        with tempfile.TemporaryDirectory() as directory:
            workdir = Path(directory)
            source = workdir / "数据 空格.json"
            source.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            for path in (source.name, str(source)):
                with (
                    chdir(workdir),
                    slow_backend(received_requests=received_requests),
                    transport_timeout(1),
                ):
                    result = asyncio.run(
                        execute_transport(
                            {
                                "capability": "component",
                                "operation": "display",
                                "request_file": path,
                            },
                            session_id="session",
                            token="token",
                            local_socket=None,
                            workdir=workdir,
                            callback_request_id="callback",
                            callback_turn_id="turn",
                        )
                    )
                self.assertTrue(result["ok"], result)
            self.assertEqual(received_requests, [payload, payload])

    def test_cli_search_requires_query_before_dispatch(self):
        with patch(f"{cli_main.__module__}.request", return_value={"ok": True}) as send:
            for request in ({}, {"purpose": "find evidence"}, {"query": ""}, {"query": []}):
                with self.subTest(request=request), redirect_stdout(io.StringIO()) as output:
                    self.assertNotEqual(
                        cli_main(["search", "run", "--json", json.dumps(request)]), 0
                    )
                    result = json.loads(output.getvalue())
                    self.assertEqual(result["error"], "bridge_invalid_parameters")
                    self.assertEqual(result["validation_errors"][0]["path"], ["query"])
            send.assert_not_called()
            with redirect_stdout(io.StringIO()):
                self.assertEqual(cli_main(["search", "run", "--json", '{"query":"memory"}']), 0)
            send.assert_called_once()
            self.assertEqual(send.call_args.args[1]["query"], "memory")

    def test_cli_request_file_uses_shell_cwd_without_changing_business_paths(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            nested = root / "子目录 with spaces"
            nested.mkdir()
            payload = {"path": "output/report.md"}
            (nested / "请求.json").write_text(json.dumps(payload), encoding="utf-8")
            # A same-named file at the grant root must not win over the shell cwd.
            (root / "请求.json").write_text('{"path":"wrong.md"}', encoding="utf-8")
            for value in ("./请求.json", str(nested / "请求.json")):
                with (
                    chdir(nested),
                    bridge_environment(
                        {
                            INTERNAL_BASE_URL_ENV: "http://127.0.0.1",
                            BRIDGE_SESSION_ENV: "session",
                            BRIDGE_TOKEN_ENV: "fixture",
                        },
                        workdir=root,
                    ),
                    patch(
                        f"{__package__}.bridge_baseline.execute", return_value={"ok": True}
                    ) as execute,
                    redirect_stdout(io.StringIO()),
                ):
                    self.assertEqual(cli_main(["artifact", "publish", "--request-file", value]), 0)
                    self.assertEqual(json.loads(execute.call_args.args[2]), payload)

    def test_cli_request_file_errors_are_actionable_and_never_dispatch(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            workdir = root / "authorized"
            workdir.mkdir()
            (root / "outside.json").write_text("{}", encoding="utf-8")
            (workdir / "encoding.json").write_bytes(b"\xff")
            (workdir / "invalid.json").write_text("not JSON", encoding="utf-8")
            cases = (
                ("missing.json", "bridge_request_file_unavailable"),
                (str(workdir), "bridge_request_file_invalid"),
                ("", "bridge_request_file_invalid"),
                ("../outside.json", "bridge_request_file_invalid"),
                (str(root / "outside.json"), "bridge_request_file_invalid"),
                ("encoding.json", "bridge_request_file_invalid_encoding"),
                ("invalid.json", "bridge_invalid_parameters"),
            )
            with (
                chdir(workdir),
                bridge_environment(
                    {
                        INTERNAL_BASE_URL_ENV: "http://127.0.0.1",
                        BRIDGE_SESSION_ENV: "session",
                        BRIDGE_TOKEN_ENV: "fixture",
                    },
                    workdir=workdir,
                ),
                patch(f"{__package__}.bridge_baseline.request") as dispatch,
            ):
                for value, error in cases:
                    with self.subTest(path=value), redirect_stdout(io.StringIO()) as output:
                        self.assertEqual(cli_main(["history", "list", "--request-file", value]), 1)
                        result = json.loads(output.getvalue())
                        self.assertEqual(result["error"], error)
                        if error.startswith("bridge_request_file_"):
                            self.assertTrue(result["next_action"])
                        self.assertNotIn(str(root), output.getvalue())
                        self.assertNotIn("fixture", output.getvalue())
                dispatch.assert_not_called()

    def test_cli_request_file_rejects_links_and_cwd_outside_grant(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            workdir = root / "authorized"
            workdir.mkdir()
            (workdir / "request.json").write_text("{}", encoding="utf-8")
            (root / "outside.json").write_text("{}", encoding="utf-8")
            link = workdir / "linked.json"
            link.symlink_to(workdir / "request.json")
            directory_link = workdir / "linked-directory"
            directory_link.symlink_to(workdir, target_is_directory=True)
            cases = (
                (workdir, "linked.json", "bridge_request_file_unavailable"),
                (workdir, "linked-directory/request.json", "bridge_request_file_unavailable"),
                (root, "outside.json", "bridge_request_file_invalid"),
                (root, str(workdir / "request.json"), None),
            )
            with bridge_environment(
                {
                    INTERNAL_BASE_URL_ENV: "http://127.0.0.1",
                    BRIDGE_SESSION_ENV: "session",
                    BRIDGE_TOKEN_ENV: "fixture",
                },
                workdir=workdir,
            ):
                for cwd, value, error in cases:
                    with (
                        self.subTest(cwd=cwd, path=value),
                        chdir(cwd),
                        patch(
                            f"{__package__}.bridge_baseline.execute", return_value={"ok": True}
                        ) as execute,
                        redirect_stdout(io.StringIO()) as output,
                    ):
                        status = cli_main(["history", "list", "--request-file", value])
                        if error:
                            self.assertEqual(status, 1)
                            self.assertEqual(json.loads(output.getvalue())["error"], error)
                            execute.assert_not_called()
                        else:
                            self.assertEqual(status, 0)
                            execute.assert_called_once()

    def test_request_file_rejects_ambiguous_inputs_and_invalid_or_outside_files(self):
        with tempfile.TemporaryDirectory() as directory:
            workdir = Path(directory)
            (workdir / "invalid.json").write_text("not JSON", encoding="utf-8")
            (workdir / "array.json").write_text("[]", encoding="utf-8")
            arguments = {"capability": "component", "operation": "display"}
            cases = [
                arguments,
                {**arguments, "request": {}, "request_file": "invalid.json"},
                *(
                    {**arguments, "request_file": path}
                    for path in (
                        "",
                        1,
                        "../outside.json",
                        "missing.json",
                        "invalid.json",
                        "array.json",
                        str(workdir.parent / "outside.json"),
                    )
                ),
            ]
            with patch("service.chat.runtime.tools.httpx.AsyncClient") as client:
                for case in cases:
                    with self.subTest(arguments=case):
                        result = asyncio.run(
                            execute_transport(
                                case,
                                session_id="session",
                                token="token",
                                local_socket=None,
                                workdir=workdir,
                            )
                        )
                        self.assertFalse(result["ok"], result)
                client.assert_not_called()

    def test_existing_native_threads_keep_the_published_get_write_envelope(self):
        received = []
        write = {
            "operation": "create",
            "plan_id": "plan",
            "expected_revision": 0,
            "turn_id": "turn",
            "request_id": "request",
            "items": [{"id": "leaf", "content": "work", "status": "pending"}],
        }
        with (
            slow_backend(received_requests=received),
            transport_timeout(1),
        ):
            for operation, request in (("get", {}), ("write", write)):
                result = asyncio.run(
                    execute_transport(
                        {"operation": operation, "request": request},
                        session_id="transport-test",
                        token="transport-test",
                        local_socket=None,
                        tool_name="update_plan",
                    )
                )
                self.assertTrue(result["ok"], result)
                self.assertEqual(received[-1], request)

    def test_flat_plan_mutations_keep_explicit_identity_and_existing_transport_payload(self):
        metadata = {
            "plan_id": "review",
            "expected_revision": 1,
            "request_id": "request",
            "turn_id": "turn",
        }
        requests = []
        with (
            slow_backend(received_requests=requests),
            transport_timeout(1),
        ):
            for operation in (
                "create",
                "update",
                "revise",
                "release",
                "start",
                "finish",
                "pause",
                "block",
                "fail",
                "partial",
            ):
                execution = operation in ("start", "finish", "pause", "block", "fail", "partial")
                data = (
                    {"step_ids": ["leaf"]}
                    if execution
                    else {
                        "items": [{"id": "leaf", "content": "work"}],
                        "reason": "real structure change",
                    }
                )
                result = asyncio.run(
                    execute_transport(
                        {"operation": operation, **metadata, **data},
                        session_id="transport-test",
                        token="transport-test",
                        local_socket=None,
                        tool_name="update_plan",
                        callback_request_id="callback",
                        callback_turn_id="turn",
                    )
                )
                self.assertTrue(result["ok"], result)
                expected = {**metadata, **data}
                expected["action" if execution else "operation"] = operation
                self.assertEqual(requests[-1], expected)

    def test_shared_channel_rejects_missing_context_and_insecure_addresses(self):
        with (
            bridge_environment({}, clear=True),
            self.assertRaisesRegex(ValueError, "context_unavailable"),
        ):
            channel.request("/test", {})
        for address in (
            "http://remote.example",
            "https://user:password@example.com",
            "https://example.com?secret=1",
            "https://example.com#fragment",
        ):
            with (
                self.subTest(address=address),
                bridge_environment(
                    {
                        INTERNAL_BASE_URL_ENV: address,
                        BRIDGE_TOKEN_ENV: "token",
                        BRIDGE_SESSION_ENV: "session",
                        BRIDGE_SOCKET_ENV: "",
                    },
                    clear=True,
                ),
                patch.object(httpx, "Client") as client,
            ):
                with self.assertRaises(ValueError):
                    channel.request("/test", {})
                client.assert_not_called()

    def test_shared_channel_accepts_large_requests_and_preserves_strict_validation(self):
        payload = {"path": "script.py"}
        self.assertEqual(channel.decode(" " * 20000 + json.dumps(payload), SkillAdmission), payload)
        for payload in ({"path": 1}, {"path": ""}, {"path": "script.py", "caller": "other"}):
            with self.subTest(payload=payload), self.assertRaises(ValidationError):
                channel.decode(json.dumps(payload), SkillAdmission)

    def test_shared_channel_preserves_response_limits_json_and_error_payload(self):
        for body, status, error_type in (
            (b"[]", 200, ValueError),
            (b"not json", 200, ValueError),
            (b"x" * (channel.BRIDGE_MAX_RESPONSE_BYTES + 1), 200, ValueError),
            (b'{"ok":false,"error":"denied"}', 403, BridgeResponseError),
        ):
            with self.subTest(body_size=len(body), status=status):
                client = httpx.Client(
                    transport=httpx.MockTransport(
                        lambda request, status=status, body=body: httpx.Response(
                            status, content=body
                        )
                    )
                )
                with (
                    bridge_environment(
                        {
                            INTERNAL_BASE_URL_ENV: "http://127.0.0.1",
                            BRIDGE_TOKEN_ENV: "token",
                            BRIDGE_SESSION_ENV: "session",
                            BRIDGE_SOCKET_ENV: "",
                        },
                        clear=True,
                    ),
                    patch.object(httpx, "Client", return_value=client) as create,
                ):
                    with self.assertRaises(error_type):
                        channel.request("/test", {})
                    self.assertFalse(create.call_args.kwargs["trust_env"])

    @unittest.skipUnless(
        hasattr(socket, "AF_UNIX") and os.name != "nt", "Unix domain sockets require POSIX"
    )
    def test_shared_channel_uses_real_unix_socket_and_scoped_headers(self):
        requests = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                requests.append((self.path, dict(self.headers)))
                self.rfile.read(int(self.headers["Content-Length"]))
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"ok":true}')

            def log_message(self, *_args):
                pass

        with tempfile.TemporaryDirectory() as directory:
            endpoint = str(Path(directory) / "bridge.sock")
            with socketserver.UnixStreamServer(endpoint, Handler) as server:
                worker = threading.Thread(target=server.serve_forever, daemon=True)
                worker.start()
                try:
                    with bridge_environment(
                        {
                            INTERNAL_BASE_URL_ENV: "",
                            BRIDGE_TOKEN_ENV: "token",
                            BRIDGE_SESSION_ENV: "session",
                            BRIDGE_SOCKET_ENV: endpoint,
                        },
                        clear=True,
                    ):
                        self.assertTrue(channel.request("/test", {})["ok"])
                finally:
                    server.shutdown()
                    worker.join()
        self.assertEqual(requests[0][0], "/test")
        self.assertEqual(requests[0][1][BRIDGE_SESSION_HEADER], "session")
        self.assertEqual(requests[0][1][BRIDGE_TOKEN_HEADER], "token")

    def test_plan_alias_uses_the_same_authenticated_product_transport(self):
        requests = []
        with (
            slow_backend(received_requests=requests) as received,
            transport_timeout(1),
        ):
            result = asyncio.run(
                execute_transport(
                    {"operation": "get"},
                    session_id="transport-test",
                    token="transport-test",
                    local_socket=None,
                    callback_request_id="plan-call",
                    callback_turn_id="turn",
                    tool_name="update_plan",
                )
            )
        self.assertTrue(result["ok"], result)
        self.assertEqual(requests, [{}])
        self.assertEqual(received[0][BRIDGE_SESSION_HEADER], "transport-test")
        self.assertEqual(received[0][BRIDGE_TOKEN_HEADER], "transport-test")
        denied = asyncio.run(
            execute_transport(
                {"capability": "resource", "operation": "get", "request": {}},
                session_id="transport-test",
                token="transport-test",
                local_socket=None,
                tool_name="update_plan",
            )
        )
        self.assertFalse(denied["ok"])

    def test_skill_management_transport_always_sends_callback_identity(self):
        requests = {
            "search": {"query": "diagram"},
            "detail": {"slug": "diagram", "version": "1.0.0"},
            "list": {},
            "document": {"name": "diagram"},
            "install": {"slug": "diagram", "version": "1.0.0", "client_op_id": "install"},
            "enable": {"name": "diagram", "client_op_id": "enable"},
            "disable": {"name": "diagram", "client_op_id": "disable"},
            "update": {
                "name": "diagram",
                "version": "2.0.0",
                "expected_version": "1.0.0",
                "client_op_id": "update",
            },
            "delete": {"name": "diagram", "client_op_id": "delete"},
        }
        with (
            slow_backend() as received,
            transport_timeout(1),
        ):
            for operation, body in requests.items():
                result = asyncio.run(
                    execute_transport(
                        {"capability": "skill", "operation": operation, "request": body},
                        session_id="transport-test",
                        token="transport-test",
                        local_socket=None,
                        callback_request_id="skill-call",
                        callback_turn_id="native-turn",
                    )
                )
                self.assertTrue(result["ok"], result)
        self.assertEqual(len(received), len(requests))
        for headers in received:
            self.assertIn(BRIDGE_INVOCATION_HEADER, headers)
            self.assertNotIn(BRIDGE_CALLBACK_REQUEST_HEADER, headers)
            self.assertNotIn(BRIDGE_CALLBACK_TURN_HEADER, headers)

    def test_mcp_stdio_json_arguments_reach_backend(self):
        received_requests = []
        request = {
            "expected_revision": 0,
            "mutation": {
                "operation": "upsert",
                "server": {
                    "id": "stdio-probe",
                    "transport": "stdio",
                    "command": "python",
                    "args": ["probe.py", "--label", "with spaces"],
                },
            },
            "intent": "Register local test service",
        }
        with (
            slow_backend(received_requests=received_requests),
            transport_timeout(1),
        ):
            result = asyncio.run(
                execute_transport(
                    {"capability": "mcp", "operation": "plan", "request": request},
                    session_id="transport-test",
                    token="transport-test",
                    local_socket=None,
                    callback_request_id="callback",
                    callback_turn_id="turn",
                )
            )
        self.assertTrue(result["ok"], result)
        self.assertEqual(len(received_requests), 1)
        self.assertEqual(
            received_requests[0]["mutation"]["server"]["args"],
            request["mutation"]["server"]["args"],
        )

    def test_registered_context_policy_controls_callback_headers(self):
        operation = ("literature", "review")
        original = BRIDGE_REQUESTS[operation]
        for required in (False, True):
            with (
                self.subTest(required=required),
                patch.dict(
                    BRIDGE_REQUESTS,
                    {operation: replace(original, requires_turn_context=required)},
                ),
                slow_backend() as received,
            ):
                result = asyncio.run(
                    execute_transport(
                        {
                            "capability": "literature",
                            "operation": "review",
                            "request": {"workspace": "survey", "checkpoint": "outline"},
                        },
                        session_id="transport-test",
                        token="transport-test",
                        local_socket=None,
                        callback_request_id="callback",
                        callback_turn_id="turn",
                    )
                )
                self.assertTrue(result["ok"], result)
                self.assertEqual(len(received), 1)
                self.assertIn(BRIDGE_INVOCATION_HEADER, received[0])
                self.assertNotIn(BRIDGE_CALLBACK_REQUEST_HEADER, received[0])
                self.assertNotIn(BRIDGE_CALLBACK_TURN_HEADER, received[0])

    def test_outline_confirmation_waits_in_both_transports(self):
        request = {"workspace": "survey", "checkpoint": "outline"}
        with slow_backend():
            self.assertTrue(execute("literature", "review", json.dumps(request))["ok"])
            result = asyncio.run(
                execute_transport(
                    {"capability": "literature", "operation": "review", "request": request},
                    session_id="transport-test",
                    token="transport-test",
                    local_socket=None,
                )
            )
            self.assertTrue(result["ok"])

    def test_fulltext_authorization_waits_for_decisions_in_both_transports(self):
        request = {
            "authorization_type": "precise_search_fulltext",
            "refs": ["literature:paper"],
        }
        for disposition in ("authorized", "rejected", "cancelled"):
            decision = {
                "ok": True,
                "disposition": disposition,
                "granted_refs": request["refs"] if disposition == "authorized" else [],
            }
            for transport in ("cli", "cli-entrypoint"):
                with (
                    self.subTest(disposition=disposition, transport=transport),
                    slow_backend(payload=decision),
                ):
                    if transport == "cli":
                        result = execute("literature", "authorize", json.dumps(request))
                    else:
                        result = asyncio.run(
                            execute_transport(
                                {
                                    "capability": "literature",
                                    "operation": "authorize",
                                    "request": request,
                                },
                                session_id="transport-test",
                                token="transport-test",
                                local_socket=None,
                                callback_request_id="authorization-call",
                                callback_turn_id="turn",
                            )
                        )
                    self.assertEqual(result, decision)

    def acquire(self):
        return execute(
            "literature",
            "acquire",
            json.dumps(
                {
                    "run": "run",
                    "papers": [
                        {
                            "paper_id": "1",
                            "identifier": "1706.03762",
                            "identifier_kind": "arxiv",
                        }
                    ],
                }
            ),
        )

    def service_tool(self, operation):
        request = {"run": "run"}
        if operation == "acquire":
            request["papers"] = [
                {"paper_id": "1", "identifier": "1706.03762", "identifier_kind": "arxiv"}
            ]
        return asyncio.run(
            execute_transport(
                {"capability": "literature", "operation": operation, "request": request},
                session_id="transport-test",
                token="transport-test",
                local_socket=None,
            )
        )

    def test_service_tool_acquisition_waits_for_completion(self):
        with slow_backend():
            self.assertEqual(self.service_tool("acquire"), {"ok": True, "completed": True})

    def test_service_tool_ordinary_receipt_keeps_timeout(self):
        with slow_backend():
            self.assertEqual(
                self.service_tool("receipt"), {"ok": False, "error": "bridge_transport_failed"}
            )

    def test_service_tool_preserves_backend_rejection(self):
        denial = {"ok": False, "error": "fulltext_authorization_required"}
        with slow_backend(400, denial):
            self.assertEqual(self.service_tool("acquire"), denial)

    def test_acquisition_waits_for_backend_completion(self):
        with slow_backend():
            self.assertEqual(self.acquire(), {"ok": True, "completed": True})

    def test_ordinary_receipt_keeps_read_timeout(self):
        with slow_backend():
            with self.assertRaises(httpx.ReadTimeout):
                execute("literature", "receipt", json.dumps({"run": "run"}))

    def test_acquisition_preserves_backend_rejection(self):
        denial = {"ok": False, "error": "fulltext_authorization_required"}
        with slow_backend(400, denial):
            with self.assertRaises(BridgeResponseError) as failure:
                self.acquire()
            self.assertEqual(failure.exception.payload, denial)


if __name__ == "__main__":
    unittest.main()
