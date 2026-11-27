import io
import json
import os
import stat
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock
from urllib.request import OpenerDirector

import yaml
from browser_pool_support import EmbeddedService
from embedded import EmbeddedBrowserPool, abandon, browser_request
from leases import REFERENCE, PoolError
from redact import redact_stream, redact_text


class EmbeddedBrowserTests(unittest.TestCase):
    def test_startup_requests_share_configured_budget_not_heartbeat_timeout(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = root / "run"
            run.mkdir()
            service = self.service(root)
            with mock.patch.dict(os.environ, service.environment):
                lease = self.pool(service).acquire(run)
                requests = []
                open_request = OpenerDirector.open

                def observe(opener, request, **kwargs):
                    payload = json.loads(request.data)
                    requests.append((payload.get("action", "scope"), kwargs["timeout"]))
                    return open_request(opener, request, **kwargs)

                try:
                    with mock.patch.object(OpenerDirector, "open", observe):
                        lease.ensure_browser(timeout=25)
                        startup = requests.copy()
                        lease.verify_browser()
                    self.assertIn("scope", [action for action, _ in startup])
                    self.assertIn("acquire", [action for action, _ in startup])
                    lock_probes = [(action, limit) for action, limit in startup if limit <= 2]
                    self.assertEqual([action for action, _ in lock_probes], ["owner"])
                    limits = [limit for _, limit in startup if limit > 2]
                    self.assertTrue(all(10 < limit <= 25 for limit in limits))
                    self.assertEqual(limits, sorted(limits, reverse=True))
                    self.assertEqual(requests[-1], ("ping", 10))
                    with mock.patch("embedded.time") as clock:
                        clock.monotonic.side_effect = [1, 3]
                        with self.assertRaisesRegex(PoolError, "startup timed out"):
                            lease.ensure_browser(timeout=1)
                    self.assertEqual(lease.verify_browser(), lease.endpoint)
                finally:
                    lease.release()
                    lease.close()

    def service(self, root, *, desktop_owner=None):
        service = EmbeddedService(root, desktop_owner=desktop_owner)
        self.addCleanup(service.close)
        return service

    def pool(self, service):
        with mock.patch.dict(os.environ, service.environment):
            return EmbeddedBrowserPool()

    def test_paused_lease_requires_fresh_scope_after_same_desktop_transport_restart(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = root / "run"
            run.mkdir()
            first = self.service(root)
            second = self.service(root, desktop_owner=first.owner)
            before, after = self.pool(first), self.pool(second)
            with mock.patch.dict(os.environ, first.environment):
                lease = before.acquire(run)
                try:
                    lease.ensure_browser()
                    lease.pause()
                    slot = lease.state["slot"]
                    state = before.state(slot)
                    self.assertNotIn("endpoint", state)
                    self.assertNotIn("embedded_scratch", state)
                    self.assertEqual(state["pool_owner"], first.owner)
                    first.active = False
                    with self.assertRaisesRegex(PoolError, "already executing"):
                        after.acquire(run)
                finally:
                    lease.close()
                with self.assertRaises(PoolError):
                    before.acquire(run)
            with mock.patch.dict(os.environ, second.environment):
                recorded = (run / REFERENCE).read_bytes()
                old_scope = next(iter(first.download_scopes))
                with mock.patch("embedded.authorized_scope", return_value=old_scope):
                    with self.assertRaises(PoolError):
                        after.acquire(run, existing_only=True, maintenance=True)
                self.assertEqual((run / REFERENCE).read_bytes(), recorded)
                self.assertEqual(after.state(slot), state)
                second.scope_allowed = False
                with self.assertRaisesRegex(PoolError, "not authorized"):
                    after.acquire(run)
                self.assertEqual(after.state(slot), state)
                second.scope_allowed = True
                open_request = OpenerDirector.open
                recovery_checks = []

                def observe(opener, request, **kwargs):
                    payload = json.loads(request.data)
                    action = payload.get("action", "scope")
                    if action == "scope" or "scope" in payload or kwargs["timeout"] <= 2:
                        recovery_checks.append((action, kwargs["timeout"]))
                    return open_request(opener, request, **kwargs)

                def timeout_scope(opener, request, **kwargs):
                    if "action" not in json.loads(request.data):
                        self.assertLessEqual(kwargs["timeout"], 2)
                        raise TimeoutError
                    return open_request(opener, request, **kwargs)

                with mock.patch.object(OpenerDirector, "open", timeout_scope):
                    with self.assertRaisesRegex(PoolError, "scope service is unavailable"):
                        after.acquire(run)
                self.assertEqual((run / REFERENCE).read_bytes(), recorded)
                self.assertEqual(after.state(slot), state)
                with mock.patch.object(OpenerDirector, "open", observe):
                    resumed = after.acquire(run)
                try:
                    self.assertEqual(
                        [action for action, _ in recovery_checks], ["owner", "scope", "owner"]
                    )
                    budgets = [limit for _, limit in recovery_checks]
                    self.assertTrue(all(0 < limit <= 2 for limit in budgets))
                    self.assertEqual(budgets, sorted(budgets, reverse=True))
                    self.assertEqual(resumed.state["pool_owner"], second.owner)
                    self.assertIsNone(resumed.endpoint)
                    resumed.ensure_browser()
                    self.assertIn(resumed.state["lease_id"], second.leases)
                    resumed.release()
                finally:
                    resumed.close()
                self.assertIsNone(after.state(slot))

    def test_different_desktop_cannot_resume_or_abandon_paused_run_in_same_profile(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = root / "run"
            run.mkdir()
            first = self.service(root)
            second = self.service(root)
            before, after = self.pool(first), self.pool(second)
            with mock.patch.dict(os.environ, first.environment):
                lease = before.acquire(run)
                try:
                    lease.ensure_browser()
                    lease.pause()
                finally:
                    lease.close()
            state = before.state(1)
            reference = (run / REFERENCE).read_bytes()
            first.active = False
            with mock.patch.dict(os.environ, second.environment):
                for operation in (after.acquire, abandon):
                    with self.subTest(operation=operation.__name__):
                        with self.assertRaisesRegex(PoolError, "original Desktop"):
                            operation(run)
                        self.assertEqual(before.state(1), state)
                        self.assertEqual((run / REFERENCE).read_bytes(), reference)
            self.assertFalse(second.download_scopes)

    def test_unclean_run_allows_only_original_desktop_to_clean_registered_worker(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = root / "run"
            run.mkdir()
            first = self.service(root)
            foreign = self.service(root)
            second = self.service(root, desktop_owner=first.owner)
            with mock.patch.dict(os.environ, first.environment):
                before = self.pool(first)
                lease = before.acquire(run)
                try:
                    lease.ensure_browser()
                    worker = lease.spawn(
                        "download", [sys.executable, "-c", "import time; time.sleep(30)"]
                    )
                finally:
                    lease.close()
            try:
                first.active = False
                retained = (run / REFERENCE).read_bytes()
                with mock.patch.dict(os.environ, foreign.environment):
                    with self.assertRaisesRegex(PoolError, "original Desktop"):
                        abandon(run)
                    self.assertIsNone(worker.poll())
                    self.assertEqual((run / REFERENCE).read_bytes(), retained)
                after = self.pool(second)
                with mock.patch.dict(os.environ, second.environment):
                    with self.assertRaisesRegex(PoolError, "did not pause cleanly"):
                        after.acquire(run)
                    recovery = after.acquire(run, existing_only=True, maintenance=True)
                    try:
                        with mock.patch(
                            "embedded.stop_process", side_effect=PoolError("uncertain owner")
                        ):
                            with self.assertRaisesRegex(PoolError, "uncertain owner"):
                                recovery.release()
                        self.assertEqual((run / REFERENCE).read_bytes(), retained)
                        self.assertEqual(after.state(1)["download"]["pid"], worker.pid)
                        recovery.release()
                    finally:
                        recovery.close()
                    worker.wait(timeout=5)
                    self.assertIsNone(after.state(1))
                    self.assertFalse((run / REFERENCE).exists())
            finally:
                if worker.poll() is None:
                    worker.kill()
                    worker.wait()
                worker.stdin.close()
                worker.stdout.close()

    def test_unproven_reference_stays_reserved_in_current_profile(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = root / "run"
            run.mkdir()
            pool = self.pool(self.service(root))
            lease = pool.acquire(run)
            lease.close()
            reference = run / REFERENCE
            legacy = json.loads(reference.read_bytes())
            del legacy["protocol"]
            original_bytes = json.dumps(legacy).encode()
            reference.write_bytes(original_bytes)
            record = pool.state(1)
            with self.assertRaisesRegex(PoolError, "original Desktop"):
                pool.acquire(run, existing_only=True, maintenance=True)
            self.assertEqual(reference.read_bytes(), original_bytes)
            self.assertEqual(pool.state(1), record)

    def test_lease_storage_rejects_links_and_corrupt_owner_before_worker_cleanup(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = root / "run"
            run.mkdir()
            pool = self.pool(self.service(root))
            lease = pool.acquire(run)
            lease.close()
            reference = (run / REFERENCE).read_bytes()
            slot = pool.state_path(1).parent
            saved = pool.state(1)
            metadata = slot.lstat()
            linked = mock.Mock(st_mode=stat.S_IFLNK, st_file_attributes=0)
            reparse = mock.Mock(st_mode=metadata.st_mode, st_file_attributes=0x400)
            for info in (linked, reparse):
                with self.subTest(info=info), mock.patch.object(Path, "lstat", return_value=info):
                    with self.assertRaisesRegex(PoolError, "directory"):
                        pool.directory(slot)
                    with self.assertRaisesRegex(PoolError, "file"):
                        pool.regular(info)
            pool.state_path(1).write_text(json.dumps({**saved, "pool_owner": ""}))
            with mock.patch("embedded.stop_process") as stop:
                with self.assertRaisesRegex(PoolError, "original Desktop"):
                    pool.acquire(run, existing_only=True, maintenance=True)
                stop.assert_not_called()
            self.assertEqual((run / REFERENCE).read_bytes(), reference)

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
            pool = self.pool(self.service(root))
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
            lease = self.pool(self.service(root)).acquire(run)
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
                    mock.patch.object(lease.pool, "request", ping),
                    mock.patch("embedded.INTERACTION_POLL_SECONDS", 0.01),
                ):
                    self.assertEqual(lease.wait_download(worker, 1), 0)
                self.assertEqual(len(set(prompts)), 1)
            finally:
                worker.kill()
                worker.wait()
                worker.stdout.close()
                lease.close()

    def test_unidentified_login_group_stops_without_answer_or_download_timeout(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = root / "run"
            run.mkdir()
            service = self.service(root)
            lease = self.pool(service).acquire(run)
            with mock.patch.dict(os.environ, service.environment):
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
                    mock.patch.object(lease.pool, "request", return_value={}),
                    mock.patch("embedded.INTERACTION_POLL_SECONDS", 0.01),
                ):
                    with self.assertRaisesRegex(PoolError, "group size"):
                        lease.wait_download(worker, 1)
                    self.assertEqual(worker.wait(timeout=2), 0)
            finally:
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
            current = self.pool(self.service(root))
            reference = run / REFERENCE

            def refuse(recorded):
                with mock.patch("embedded.browser_request", wraps=browser_request) as request:
                    for options in ({}, {"existing_only": True, "maintenance": True}):
                        with self.assertRaisesRegex(PoolError, "original Desktop"):
                            current.acquire(run, **options)
                        self.assertEqual(reference.read_bytes(), recorded)
                    self.assertTrue(all(call.args[0] == "owner" for call in request.call_args_list))
                self.assertFalse(any(current.status()))

            with tempfile.TemporaryDirectory() as original:
                pool = self.pool(self.service(Path(original)))
                lease = pool.acquire(run)
                try:
                    recorded = reference.read_bytes()
                    refuse(recorded)
                    self.assertEqual(
                        pool.state(lease.state["slot"])["lease_id"], lease.state["lease_id"]
                    )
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
            for service in (self.service(root), self.service(root)):
                environment = {**service.environment, "PAPER_DL_EMBEDDED_POOL_DIR": str(legacy)}
                with mock.patch.dict(os.environ, environment, clear=True):
                    self.assertEqual(EmbeddedBrowserPool().root, service.pool_root)
                configuration = json.loads(environment["SCHOLARSEED_DOWNLOAD_BROWSER"])
                configuration["poolRoot"] = str(legacy)
                with mock.patch.dict(
                    os.environ, {"SCHOLARSEED_DOWNLOAD_BROWSER": json.dumps(configuration)}
                ):
                    with self.assertRaisesRegex(PoolError, "no longer owns"):
                        EmbeddedBrowserPool()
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
