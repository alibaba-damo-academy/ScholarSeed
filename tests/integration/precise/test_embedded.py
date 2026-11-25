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

import yaml
from browser_pool_support import EmbeddedService
from embedded import EmbeddedBrowserPool, browser_request
from leases import REFERENCE, PoolError
from redact import redact_stream, redact_text


class EmbeddedBrowserTests(unittest.TestCase):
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

    def test_embedded_lease_has_no_external_profile_and_names_its_recovery_command(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            run = root / "run"
            run.mkdir()
            pool = EmbeddedBrowserPool(root / "pool")
            lease = pool.acquire(run)
            try:
                self.assertNotIn("profile", lease.state)
                with self.assertRaisesRegex(PoolError, "embedded.py abandon"):
                    pool.acquire(run)
            finally:
                lease.close()

    def test_finish_waits_for_pending_login_without_losing_eof(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = root / "run"
            run.mkdir()
            lease = EmbeddedBrowserPool(root / "pool").acquire(run)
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

            def ping(_action, _lease, *, interaction, prompt):
                if not prompt:
                    return {}
                prompts.append(prompt["id"])
                if len(prompts) > 1:
                    return {"decision": {"id": prompt["id"], "choice": "skip"}}
                return {}

            try:
                with (
                    mock.patch("embedded.embedded_output", controls),
                    mock.patch("embedded.browser_request", ping),
                    mock.patch("embedded.INTERACTION_POLL_SECONDS", 0.01),
                ):
                    self.assertEqual(lease.wait_download(worker, 1), 0)
                self.assertEqual(len(set(prompts)), 1)
            finally:
                worker.kill()
                worker.wait()
                worker.stdout.close()
                lease.close()

    def test_download_skill_and_plugin_share_version(self):
        root = Path(__file__).resolve().parents[3] / "skills/community/precise-literature-search"
        version = (root / "VERSION").read_text().strip()
        descriptor = json.loads((root / ".scholarseed-plugin.json").read_text())
        self.assertEqual(descriptor["version"], version)
        metadata = yaml.safe_load((root / "SKILL.md").read_text().split("---", 2)[1])
        self.assertEqual(metadata["version"], version)

    def test_other_desktop_preserves_the_reference_even_after_original_root_disappears(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = root / "run"
            run.mkdir()
            current = EmbeddedBrowserPool(root / "current")
            reference = run / REFERENCE

            def refuse(recorded):
                with mock.patch("embedded.browser_request") as request:
                    for options in ({}, {"existing_only": True, "maintenance": True}):
                        with self.assertRaisesRegex(PoolError, "original Desktop"):
                            current.acquire(run, **options)
                        self.assertEqual(reference.read_bytes(), recorded)
                    request.assert_not_called()
                self.assertFalse(any(current.status()))

            with tempfile.TemporaryDirectory() as original:
                pool = EmbeddedBrowserPool(Path(original) / "pool")
                lease = pool.acquire(run)
                try:
                    recorded = reference.read_bytes()
                    refuse(recorded)
                    self.assertEqual(pool.state(lease.state["slot"]), lease.state)
                finally:
                    lease.close()
            refuse(recorded)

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
            with self.assertRaisesRegex(PoolError, "inside Desktop"):
                EmbeddedBrowserPool()

    def test_embedded_pool_is_bound_to_the_advertised_desktop_root(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            legacy = root / "legacy-pool"
            desktop_roots = [root / "desktop-first", root / "desktop-second"]
            for desktop_root in desktop_roots:
                desktop_root.mkdir(mode=0o700)
                environment = {
                    "SCHOLARSEED_DOWNLOAD_BROWSER": json.dumps(
                        {
                            "port": 8123,
                            "key": "a" * 64,
                            "workRoot": str(desktop_root),
                        }
                    ),
                    "PAPER_DL_EMBEDDED_POOL_DIR": str(legacy),
                }
                with mock.patch.dict(os.environ, environment, clear=True):
                    self.assertEqual(EmbeddedBrowserPool().root, desktop_root / "pool")
            self.assertFalse(legacy.exists())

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
                    pool = EmbeddedBrowserPool()
                    lease = pool.acquire(run)
                    lease.ensure_browser()
                    self.assertIsNone(lease.state["browser"])
                    self.assertEqual(
                        service.leases[lease.state["lease_id"]]["slot"], lease.state["slot"]
                    )
                    lease.close()
                    script = (
                        Path(__file__).resolve().parents[3]
                        / "skills/community/precise-literature-search/scripts/embedded.py"
                    )
                    status = subprocess.run(
                        [sys.executable, str(script), "status"],
                        capture_output=True,
                        text=True,
                        check=True,
                    )
                    self.assertNotIn("endpoint", status.stdout)
                    result = subprocess.run(
                        [sys.executable, str(script), "abandon", "--run-dir", str(run)],
                        capture_output=True,
                        text=True,
                    )
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(service.leases, {})
                    self.assertEqual(pool.status(), [None, None, None])
            finally:
                service.close()
