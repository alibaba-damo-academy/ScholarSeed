import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock
from urllib.request import OpenerDirector

import yaml
from browser_pool_support import EmbeddedService, legacy_receipt
from embedded import WORKER_RECEIPT, abandon, browser_request, prepare_download, worker_receipt
from leases import REFERENCE, PoolError, run_lock
from redact import redact_stream, redact_text


class EmbeddedBrowserTests(unittest.TestCase):
    def service(self, root, **options):
        service = EmbeddedService(root, **options)
        self.addCleanup(service.close)
        return service

    def test_startup_requests_share_configured_budget_not_heartbeat_timeout(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            run = root / "run"
            run.mkdir()
            service = self.service(root)
            requests = []
            open_request = OpenerDirector.open

            def observe(opener, request, **kwargs):
                payload = json.loads(request.data)
                requests.append((payload.get("action", "scope"), kwargs["timeout"]))
                return open_request(opener, request, **kwargs)

            with mock.patch.dict(os.environ, service.environment), run_lock(run):
                lease = prepare_download(run)
                try:
                    with mock.patch.object(OpenerDirector, "open", observe):
                        lease.ensure_browser(timeout=25)
                        lease.verify_browser()
                    self.assertEqual([action for action, _ in requests], ["scope", "acquire", "ping"])
                    self.assertTrue(10 < requests[1][1] <= requests[0][1] <= 25)
                    self.assertEqual(requests[-1], ("ping", 10))
                    with mock.patch("embedded.time") as clock:
                        clock.monotonic.side_effect = [1, 3]
                        with self.assertRaisesRegex(PoolError, "startup timed out"):
                            lease.ensure_browser(timeout=1)
                finally:
                    lease.release()

    def test_clean_legacy_run_uses_fresh_scope_and_preserves_its_receipts(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            run = root / "run"
            run.mkdir()
            first, successor = self.service(root), self.service(root)
            state = legacy_receipt(first.legacy_root, run)
            ref = run / REFERENCE
            original = ref.read_bytes(), state.read_bytes()
            with mock.patch.dict(os.environ, successor.environment), run_lock(run):
                with mock.patch.object(successor, "scope_allowed", False):
                    lease = prepare_download(run)
                    with self.assertRaisesRegex(PoolError, "not authorized"):
                        lease.ensure_browser()
                    self.assertIsNone(worker_receipt(run))
                lease = prepare_download(run)
                lease.ensure_browser()
                receipt = worker_receipt(run)
                self.assertNotEqual(receipt["lease_id"], json.loads(original[0])["lease_id"])
                self.assertNotIn("endpoint", receipt)
                self.assertNotIn("embedded_scratch", receipt)
                lease.release()
                self.assertIsNone(worker_receipt(run))
                self.assertEqual(successor.leases, {})
            self.assertEqual((ref.read_bytes(), state.read_bytes()), original)

    def test_unconfirmed_legacy_worker_blocks_its_own_run_only(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            paused, unrelated = root / "paused", root / "unrelated"
            paused.mkdir()
            unrelated.mkdir()
            service = self.service(root)
            worker = {"pid": 123, "started": "old-worker", "job": "old-job"}
            state = legacy_receipt(service.legacy_root, paused, worker=worker)
            original = state.read_bytes()
            with mock.patch.dict(os.environ, service.environment), mock.patch(
                "embedded.worker_active", return_value=True
            ):
                with run_lock(paused):
                    with self.assertRaisesRegex(PoolError, "older download cleanup"):
                        prepare_download(paused)
                    with self.assertRaisesRegex(PoolError, "older download cleanup"):
                        abandon(paused)
                with run_lock(unrelated):
                    lease = prepare_download(unrelated)
                    lease.ensure_browser()
                    lease.release()
            self.assertEqual(state.read_bytes(), original)

    def test_corrupt_or_linked_receipt_cannot_recover_a_worker(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            run = root / "run"
            run.mkdir()
            service = self.service(root)
            with mock.patch.dict(os.environ, service.environment), run_lock(run):
                receipt = run / WORKER_RECEIPT
                target = root / "unrelated.json"
                target.write_text("{}")
                os.link(target, receipt)
                with mock.patch("embedded.stop_process") as stop:
                    with self.assertRaisesRegex(PoolError, "Invalid download receipt"):
                        abandon(run)
                    receipt.unlink()
                    receipt.write_text('{"version": 1, "download": {}}')
                    with self.assertRaisesRegex(PoolError, "Invalid download worker receipt"):
                        abandon(run)
                    stop.assert_not_called()
            self.assertEqual(target.read_text(), "{}")

    def test_cleanup_requires_the_original_profile_and_current_scope(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            run = root / "run"
            run.mkdir()
            first = self.service(root)
            different = self.service(root, legacy_root=root / "other-profile")
            successor = self.service(root)
            with mock.patch.dict(os.environ, first.environment), run_lock(run):
                lease = prepare_download(run)
                lease.ensure_browser()
            with mock.patch.dict(os.environ, different.environment), run_lock(run):
                with self.assertRaisesRegex(PoolError, "original Desktop profile"):
                    abandon(run)
            with mock.patch.dict(os.environ, successor.environment), run_lock(run):
                with self.assertRaisesRegex(PoolError, "cleanup is pending"):
                    prepare_download(run)
                with mock.patch.object(successor, "scope_allowed", False):
                    with self.assertRaisesRegex(PoolError, "not authorized"):
                        abandon(run)
                    self.assertIsNotNone(worker_receipt(run))
                self.assertTrue(abandon(run)["browser_pool_released"])
                lease = prepare_download(run)
                lease.ensure_browser()
                lease.release()
                self.assertIsNone(worker_receipt(run))
            self.assertFalse(first.legacy_root.exists())

    def test_embedded_import_does_not_load_external_browser_profile_code(self):
        result = subprocess.run(
            [
                sys.executable,
                "-c",
                "import embedded, sys; assert 'profile_template' not in sys.modules",
            ],
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_finish_waits_for_pending_login_without_losing_eof(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = root / "run"
            run.mkdir()
            service = self.service(root)
            with mock.patch.dict(os.environ, service.environment):
                lease = prepare_download(run)
            worker = subprocess.Popen(
                [
                    sys.executable,
                    "-c",
                    "import sys; sys.exit(0 if sys.stdin.read() == 's\\n' else 1)",
                ],
                stdout=subprocess.PIPE,
                stdin=subprocess.PIPE,
                text=True,
            )
            prompts = []

            def controls(_stream, _endpoint, _run, notify):
                notify(2)
                notify(None)

            def ping(_action, *, interaction, prompt):
                if not prompt:
                    return {}
                prompts.append(prompt["id"])
                if len(prompts) > 1:
                    return {"decision": {"id": prompt["id"], "choice": "skip"}}
                return {}

            try:
                with (
                    mock.patch("embedded.embedded_output", controls),
                    mock.patch.object(lease, "request", ping),
                    mock.patch("embedded.INTERACTION_POLL_SECONDS", 0.01),
                ):
                    self.assertEqual(lease.wait_download(worker, 1), 0)
                self.assertEqual(len(set(prompts)), 1)
            finally:
                worker.kill()
                worker.wait()
                worker.stdout.close()

    def test_unidentified_login_group_stops_without_answer_or_download_timeout(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = root / "run"
            run.mkdir()
            service = self.service(root)
            with mock.patch.dict(os.environ, service.environment), run_lock(run):
                lease = prepare_download(run)
                lease.ensure_browser()
            prompt = (
                "Enter=login complete, retry group; n=Institute no access "
                "(marks whole platform; be cautious); s=skip group; q=stop login assistance: "
            )
            script = (
                "import sys; print('Institutional login assistance', flush=True); "
                f"print({prompt!r}, end='', flush=True); "
                "sys.exit(0 if sys.stdin.read() == '' else 1)"
            )
            try:
                with (
                    subprocess.Popen(
                        [sys.executable, "-c", script],
                        stdin=subprocess.PIPE,
                        stdout=subprocess.PIPE,
                        text=True,
                    ) as worker,
                    mock.patch.object(lease, "request", return_value={}),
                    mock.patch("embedded.INTERACTION_POLL_SECONDS", 0.01),
                ):
                    with self.assertRaisesRegex(PoolError, "group size"):
                        lease.wait_download(worker, 1)
                    self.assertEqual(worker.wait(timeout=2), 0)
            finally:
                with run_lock(run):
                    lease.release()

    def test_download_skill_and_plugin_share_version(self):
        root = Path(__file__).resolve().parents[3] / "skills/community/precise-literature-search"
        version = (root / "VERSION").read_text().strip()
        descriptor = json.loads((root / ".scholarseed-plugin.json").read_text())
        self.assertEqual(descriptor["version"], version)
        metadata = yaml.safe_load((root / "SKILL.md").read_text(encoding="utf-8").split("---", 2)[1])
        self.assertEqual(metadata["version"], version)

    def test_prompt_without_newline_is_relayed_before_worker_exit(self):
        incoming, outgoing = os.pipe()
        output = io.BytesIO()
        worker = threading.Thread(
            target=redact_stream,
            args=(
                os.fdopen(incoming, "rb"),
                output,
                "ws://127.0.0.1:12345/devtools/browser/" + "a" * 64,
            ),
        )
        worker.start()
        try:
            os.write(outgoing, b"Login required: press Enter")
            for _attempt in range(100):
                if output.getvalue():
                    break
                threading.Event().wait(0.01)
            self.assertEqual(output.getvalue(), b"Login required: press Enter")
        finally:
            os.close(outgoing)
            worker.join(timeout=2)
        self.assertFalse(worker.is_alive())

    def test_missing_desktop_does_not_fall_back_to_external_browser(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            with self.assertRaisesRegex(PoolError, "inside Desktop"):
                browser_request("acquire", "a" * 32)

    def test_wrapped_capability_is_redacted_from_stream_and_reports(self):
        token = "0123456789abcdef" * 4
        endpoint = "ws://127.0.0.1:12345/devtools/browser/" + token
        wrapped = endpoint[: -len(token)] + token[:21] + "\n   " + token[21:43] + "\n" + token[43:]
        for text in [endpoint, wrapped, "prefix " + wrapped + "\nLogin required\n"]:
            output = io.BytesIO()
            redact_stream(io.BytesIO(text.encode()), output, endpoint)
            cleaned = output.getvalue().decode()
            self.assertNotIn(token[:21], cleaned)
            self.assertIn("[embedded-browser]", cleaned)
            self.assertNotIn(token[:21], redact_text(text, endpoint))
        self.assertIn("Login required", cleaned)

    def test_progress_text_survives_terminal_formatting_and_eof(self):
        class Fragments(io.BytesIO):
            def read1(self, size):
                return super().read1(1)

        endpoint = "ws://127.0.0.1/example/download-capability"
        text = "\x1b[?25l\x1b]8;;https://example.org\x1b\\download failed\x1b]8;;\a\n"
        expected = b"download failed\n"
        output, observed = io.BytesIO(), []
        redact_stream(Fragments(text.encode()), output, endpoint, observed.append)
        self.assertEqual(output.getvalue(), expected)
        self.assertEqual(b"".join(observed), expected)
        self.assertEqual(redact_text(text, endpoint), expected.decode())

    def test_interrupted_reference_is_recovered_by_embedded_cli_without_browser_process(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            service = EmbeddedService(root)
            try:
                with mock.patch.dict(os.environ, service.environment):
                    run = root / "run"
                    run.mkdir()
                    with run_lock(run):
                        lease = prepare_download(run)
                        lease.ensure_browser()
                        self.assertEqual(service.leases[lease.state["lease_id"]]["slot"], 1)
                    script = (
                        Path(__file__).resolve().parents[3]
                        / "skills/community/precise-literature-search/scripts/embedded.py"
                    )
                    status = subprocess.run(
                        [sys.executable, str(script), "status", "--run-dir", str(run)],
                        capture_output=True,
                        text=True,
                        check=True,
                    )
                    self.assertNotIn("endpoint", status.stdout)
                    self.assertTrue(json.loads(status.stdout)["cleanup_pending"])
                    result = subprocess.run(
                        [sys.executable, str(script), "abandon", "--run-dir", str(run)],
                        capture_output=True,
                        text=True,
                    )
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(service.leases, {})
                    self.assertIsNone(worker_receipt(run))
            finally:
                service.close()
