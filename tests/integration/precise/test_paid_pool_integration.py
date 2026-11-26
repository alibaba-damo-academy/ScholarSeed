from __future__ import annotations

import importlib.util
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from argparse import Namespace
from pathlib import Path
from unittest import mock

from browser_pool_support import EmbeddedService, pool_environment
from embedded import EmbeddedBrowserPool as BrowserPool
from embedded import EmbeddedLease, abandon
from io_utils import atomic_write_json, utc_now
from leases import group_members
from process_control import ChildProcessCancelled
from run_state import increment_search_round, initialize_run, update_status
from stage_guard import authorize_download
from validate_json import validate_data

ROOT = Path(__file__).resolve().parents[3]
ADAPTER = ROOT / "skills/community/precise-literature-search/modules/paid-download/adapter.py"


class PaidPoolIntegrationTests(unittest.TestCase):
    def run_adapter(self, run, adapter):
        output = run / "downloads/manifest.json"
        args = Namespace(input=run / "selection.json", output=output, resume=False)
        with mock.patch.dict(os.environ, self.environment, clear=True):
            result = adapter._run_locked(args, run)
        return result, json.loads(output.read_text())

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        self.environment = pool_environment(self.root)
        self.environment.pop("PAPER_DL_CHROME_EXECUTABLE", None)
        self.service = EmbeddedService(self.root)
        self.environment.update(self.service.environment)
        self.environment.update(
            {
                "PAPER_DL_MODE": "interactive",
                "PAPER_DL_EXECUTABLE": str(
                    ROOT / "tests/integration/precise/fixtures/fake_paper_dl.py"
                ),
            }
        )
        with mock.patch.dict(os.environ, self.environment):
            self.pool = BrowserPool()
        self.processes = []

    def tearDown(self):
        for p in self.processes:
            if p.poll() is None:
                p.terminate()
        for p in self.processes:
            p.communicate(timeout=15)
        with mock.patch.dict(os.environ, self.environment, clear=True):
            for state in self.pool.status():
                if state:
                    abandon(Path(state["run_dir"]))
        self.service.close()
        self.temp.cleanup()

    def prepare_run(self, paper_ids, *, auto_delegated=False):
        run = initialize_run(self.root, "Find papers")
        workflow = json.loads((run / "workflow.json").read_text())
        workflow["auto_delegated"] = auto_delegated
        atomic_write_json(run / "workflow.json", workflow)
        update_status(run, "INTENT_CONFIRMED", "Test intent confirmed")
        increment_search_round(run)
        metadata_relative = "search/round-001/metadata.json"
        metadata_path = run / metadata_relative
        papers = [
            {
                "id": paper_id,
                "title": paper_id,
                "authors": ["Test author"],
                "year": 2025,
                "abstract": "Test abstract",
                "doi": f"10.0000/{paper_id}",
                "venue": "Test venue",
                "open_access": "no",
                "source": "test",
                "relevance": {"reasons": ["Test match"]},
                "is_placeholder": False,
            }
            for paper_id in paper_ids
        ]
        atomic_write_json(
            metadata_path,
            {
                "schema_version": "1.0",
                "run_id": run.name,
                "round": 1,
                "query_summary": "Find papers",
                "generated_at": utc_now(),
                "status": "success",
                "is_placeholder": False,
                "papers": papers,
                "warnings": [],
            },
        )
        update_status(
            run, "REVIEW_PENDING", "Test results ready", {"latest_metadata": metadata_relative}
        )
        selection_path = run / "selection.json"
        atomic_write_json(
            selection_path,
            {
                "schema_version": "1.1",
                "run_id": run.name,
                "metadata_path": metadata_relative,
                "selected_paper_ids": paper_ids,
                "download_open": True,
                "download_paid": True,
                "read_after_download": False,
                "confirmed_by_user": True,
                "paid_download_confirmation": "included_in_selection",
            },
        )
        authorize_download(
            run, selection_path, "auto_delegated" if auto_delegated else "user_explicit"
        )
        manifest = {
            "schema_version": "1.0",
            "run_id": run.name,
            "generated_at": utc_now(),
            "is_placeholder": False,
            "adapter": {"name": "product-bridge"},
            "papers": [
                {
                    "paper_id": paper_id,
                    "title": paper_id,
                    "access_type": "unknown",
                    "download_route": "open-download",
                    "status": "failed",
                    "file_path": None,
                    "verified_exists": False,
                    "message": "Product acquisition failed in test",
                }
                for paper_id in paper_ids
            ],
            "summary": {
                "selected": len(paper_ids),
                "downloaded": 0,
                "action_required": 0,
                "failed": len(paper_ids),
                "skipped": 0,
            },
            "warnings": [],
        }
        validate_data("download-manifest", manifest)
        atomic_write_json(run / "downloads/manifest.json", manifest)
        update_status(
            run, "DOWNLOADING_PAID", "Test paid download started", {"selection": "selection.json"}
        )
        return run

    def launch(self, index, delay="2", mode="interactive", paper_ids=None, **environment):
        run = self.prepare_run(paper_ids or [f"paper-{index}"], auto_delegated=mode == "autodev")
        env = self.environment.copy()
        env["PAPER_DL_MODE"] = mode
        env["PAPER_DL_TEST_DOWNLOADER_DELAY"] = delay
        env.update(environment)
        p = subprocess.Popen(
            [
                sys.executable,
                "-B",
                str(ADAPTER),
                "--input",
                str(run / "selection.json"),
                "--output",
                str(run / "downloads/manifest.json"),
                "--run-dir",
                str(run),
            ],
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
        )
        self.processes.append(p)
        return run, p

    def wait_for_downloads(self, count):
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            states = [s for s in self.pool.status() if s and s.get("download")]
            if len(states) == count:
                return states
            time.sleep(0.05)
        self.fail(f"Expected {count} active downloads")

    def test_batches_serialize_on_the_same_profile_and_isolate_outputs(self):
        first = self.launch(0, delay="2")
        initial = self.wait_for_downloads(1)[0]
        self.assertEqual(initial["slot"], 1)
        self.assertNotIn("endpoint", initial)
        endpoint = self.service.leases[initial["lease_id"]]["endpoint"]
        later = self.launch(1, delay="0", mode="autodev")
        for index, (run, process) in enumerate((first, later)):
            out, err = process.communicate(timeout=15)
            self.assertEqual(process.returncode, 0, out + err)
            self.assertNotIn(endpoint, out)
            manifest = json.loads((run / "downloads/manifest.json").read_text())
            paper = manifest["papers"][0]
            self.assertEqual(paper["paper_id"], f"paper-{index}")
            pdf = run / paper["file_path"]
            self.assertTrue(pdf.is_relative_to(run))
            self.assertTrue(pdf.read_bytes().startswith(b"%PDF-"))
            self.assertTrue(manifest["completion_notice"]["browser_pool_released"])
            if index:
                self.assertIn("Waiting for an available non-arXiv browser slot", out)
        self.assertEqual(self.service.leases, {})
        self.assertEqual(self.pool.status(), [None, None, None])

    def test_cancel_releases_the_profile_for_the_waiting_batch(self):
        run_first, first = self.launch(0, delay="60", mode="autodev")
        own = self.wait_for_downloads(1)[0]
        self.assertEqual(own["run_dir"], str(run_first))
        run_next, waiting = self.launch(1, delay="60")
        first.send_signal(signal.SIGTERM)
        out, err = first.communicate(timeout=15)
        self.assertEqual(first.returncode, 143, out + err)
        progress = json.loads((run_first / "progress.json").read_text())
        self.assertEqual(
            (progress["status"], progress["browser_release"]), ("cancelled", "released")
        )
        other = self.wait_for_downloads(1)[0]
        self.assertEqual(other["run_dir"], str(run_next))
        self.assertEqual(other["slot"], own["slot"])
        self.assertNotIn(own["lease_id"], self.service.leases)
        self.assertFalse(group_members(own["download"]["pid"]))
        self.assertIsNone(waiting.poll())

    def test_two_login_groups_use_the_original_pipe_and_lease(self):
        attempts = {}

        def decision(prompt):
            if prompt["papers"] == 2:
                attempts["first"] = prompt["id"]
                return {"id": prompt["id"], "choice": "retry"}
            attempts["second"] = attempts.get("second", 0) + 1
            if attempts["second"] == 1:
                return {"id": attempts["first"], "choice": "retry"}
            return {"id": prompt["id"], "choice": "skip"}

        self.service.login_decision = decision
        run, process = self.launch(
            0,
            delay="0",
            paper_ids=["direct", "one-login-a", "one-login-b", "two-login"],
            PAPER_DL_TEST_LOGIN_GROUPS="1",
        )
        out, err = process.communicate(timeout=12)
        self.assertEqual(process.returncode, 0, out + err)
        self.assertEqual(out.count("[FAKE CDP]"), 1)
        self.assertEqual(attempts["second"], 2)
        self.assertEqual([prompt["papers"] for _, prompt in self.service.login_prompts], [2, 1])
        self.assertEqual(len({lease for lease, _ in self.service.login_prompts}), 1)
        manifest = json.loads((run / "downloads/manifest.json").read_text())
        self.assertEqual(manifest["summary"]["downloaded"], 3)
        self.assertEqual(manifest["browser_release"], "released")
        row = next(p for p in manifest["papers"] if p["paper_id"] == "two-login")
        self.assertEqual(row["action_url"], "https://doi.org/10.0000/two-login")
        self.assertIn("needs_institutional_login", row["message"])
        self.assertEqual(self.service.leases, {})

    def test_hard_timeout_retains_url_and_confirms_release(self):
        run, process = self.launch(0, delay="60", PAPER_DL_BATCH_TIMEOUT="0.5")
        out, err = process.communicate(timeout=12)
        self.assertEqual(process.returncode, 2, out + err)
        manifest = json.loads((run / "downloads/manifest.json").read_text())
        self.assertEqual((manifest["status"], manifest["browser_release"]), ("failed", "released"))
        self.assertEqual(manifest["papers"][0]["action_url"], "https://doi.org/10.0000/paper-0")
        self.assertEqual(self.service.leases, {})

    def test_download_success_is_not_reported_as_browser_release_without_ack(self):
        self.service.fail_release_once = True
        run, process = self.launch(0, delay="0")
        out, err = process.communicate(timeout=12)
        self.assertEqual(process.returncode, 0, out + err)
        manifest = json.loads((run / "downloads/manifest.json").read_text())
        self.assertEqual(manifest["summary"]["downloaded"], 1)
        self.assertEqual(manifest["browser_release"], "unconfirmed")
        self.assertNotIn("completion_notice", manifest)
        self.assertIn("browser_release=unconfirmed", out)

    def test_unused_browser_requires_a_positive_pool_check(self):
        spec = importlib.util.spec_from_file_location("paid_pool_ack_test", ADAPTER)
        adapter = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(adapter)
        for uncertain in (False, True):
            with self.subTest(uncertain=uncertain):
                run = self.prepare_run(["previously-skipped"])
                path = run / "downloads/manifest.json"
                original = json.loads(path.read_text())
                original["papers"][0]["status"] = "skipped"
                atomic_write_json(path, original)
                with mock.patch.object(adapter, "abandon", wraps=abandon) as verify:
                    if uncertain:
                        verify.side_effect = ValueError("pool unavailable")
                    result, manifest = self.run_adapter(run, adapter)
                verify.assert_called_once_with(run, allow_handoff=False)
                self.assertEqual(result, 0)
                self.assertEqual(manifest["status"], "completed")
                self.assertEqual(
                    manifest["browser_release"], "unconfirmed" if uncertain else "released"
                )
                self.assertEqual("completion_notice" in manifest, not uncertain)

    def test_cancelled_batch_preserves_report_and_primary_status_when_cleanup_fails(self):
        spec = importlib.util.spec_from_file_location("paid_cancel_report_test", ADAPTER)
        adapter = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(adapter)
        run = self.prepare_run(["paper"])

        def cancel(lease, *_args, **_kwargs):
            report = Path(lease.state["embedded_scratch"]) / "report"
            report.mkdir()
            atomic_write_json(report / "report.json", {"results": []})
            raise ChildProcessCancelled(signal.SIGTERM)

        with (
            mock.patch.object(EmbeddedLease, "run_download", cancel),
            mock.patch.object(
                EmbeddedLease, "stop_download", side_effect=[ValueError("reader busy"), None]
            ),
        ):
            result, manifest = self.run_adapter(run, adapter)
        self.assertEqual(result, 128 + signal.SIGTERM)
        self.assertEqual(manifest["status"], "cancelled")
        self.assertTrue(any("reader busy" in warning for warning in manifest["warnings"]))
        self.assertTrue((run / manifest["external_report"]).is_file())
        self.assertIn("cancelled by signal", manifest["papers"][0]["message"])

    def test_signal_during_release_preserves_verified_download_and_cancellation(self):
        spec = importlib.util.spec_from_file_location("paid_release_signal_test", ADAPTER)
        adapter = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(adapter)
        run = self.prepare_run(["paper"])
        close = EmbeddedLease.close

        def unconfirmed_close(lease):
            close(lease)
            raise OSError("close not confirmed")

        with (
            mock.patch.object(
                EmbeddedLease, "release", side_effect=ChildProcessCancelled(signal.SIGTERM)
            ),
            mock.patch.object(EmbeddedLease, "close", unconfirmed_close),
        ):
            result, manifest = self.run_adapter(run, adapter)
        self.assertEqual(result, 128 + signal.SIGTERM)
        self.assertEqual(manifest["status"], "cancelled")
        self.assertEqual(manifest["browser_release"], "unconfirmed")
        self.assertNotIn("completion_notice", manifest)
        self.assertEqual(manifest["summary"]["downloaded"], 1)
        self.assertTrue(
            (run / manifest["papers"][0]["file_path"]).read_bytes().startswith(b"%PDF-")
        )
        self.assertTrue((run / manifest["external_report"]).is_file())
        self.assertEqual(json.loads((run / "progress.json").read_text())["status"], "cancelled")

    def test_signal_during_stop_preserves_verified_download_and_cancellation(self):
        spec = importlib.util.spec_from_file_location("paid_stop_signal_test", ADAPTER)
        adapter = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(adapter)
        run = self.prepare_run(["paper"])
        stop = EmbeddedLease.stop_download
        interrupted = False

        def interrupt_first_stop(lease):
            nonlocal interrupted
            if not interrupted:
                interrupted = True
                raise ChildProcessCancelled(signal.SIGTERM)
            return stop(lease)

        with mock.patch.object(EmbeddedLease, "stop_download", interrupt_first_stop):
            result, manifest = self.run_adapter(run, adapter)
        self.assertEqual(result, 128 + signal.SIGTERM)
        self.assertEqual(manifest["status"], "cancelled")
        self.assertEqual(manifest["browser_release"], "released")
        self.assertNotIn("completion_notice", manifest)
        self.assertEqual(manifest["summary"]["downloaded"], 1)
        self.assertTrue(
            (run / manifest["papers"][0]["file_path"]).read_bytes().startswith(b"%PDF-")
        )
        self.assertTrue((run / manifest["external_report"]).is_file())
        self.assertEqual(json.loads((run / "progress.json").read_text())["status"], "cancelled")

    def test_optional_summary_write_failure_preserves_completed_batch(self):
        spec = importlib.util.spec_from_file_location("paid_summary_write_test", ADAPTER)
        adapter = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(adapter)
        run = self.prepare_run(["paper"])
        download = EmbeddedLease.run_download
        write = adapter.atomic_write_text

        def produce_summary(lease, *args, **kwargs):
            receipt = download(lease, *args, **kwargs)
            (Path(lease.state["embedded_scratch"]) / "report" / "summary.md").write_text(
                "Optional summary", encoding="utf-8"
            )
            return receipt

        def fail_summary(path, text):
            if path.name == "summary.md":
                raise OSError("Summary archive unavailable")
            write(path, text)

        with (
            mock.patch.object(EmbeddedLease, "run_download", produce_summary),
            mock.patch.object(adapter, "atomic_write_text", fail_summary),
        ):
            result, manifest = self.run_adapter(run, adapter)
        self.assertEqual(result, 0)
        self.assertEqual(manifest["status"], "completed")
        self.assertEqual(manifest["summary"]["downloaded"], 1)
        self.assertIn("Could not preserve summary.md: OSError", manifest["warnings"])
        self.assertTrue((run / manifest["external_report"]).is_file())
        self.assertTrue(manifest["completion_notice"]["browser_pool_released"])

    def test_manifest_write_failure_preserves_prior_manifest_and_reports_terminal_progress(self):
        spec = importlib.util.spec_from_file_location("paid_manifest_disk_test", ADAPTER)
        adapter = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(adapter)
        run = self.prepare_run(["paper"])
        path = run / "downloads/manifest.json"
        previous = path.read_bytes()

        def write(destination, payload):
            if destination == path:
                raise OSError("manifest storage unavailable")
            return atomic_write_json(destination, payload)

        with mock.patch.object(adapter, "atomic_write_json", side_effect=write):
            result, _manifest = self.run_adapter(run, adapter)
        self.assertNotEqual(result, 0)
        self.assertEqual(path.read_bytes(), previous)
        progress = json.loads((run / "progress.json").read_text())
        self.assertEqual(progress["status"], "failed")
        self.assertEqual(progress["browser_release"], "released")

    def test_autodev_skips_challenges_and_releases_browser(self):
        run, process = self.launch(
            0, delay="0", mode="autodev", paper_ids=["success", "manual", "login"]
        )
        out, err = process.communicate(timeout=15)
        self.assertEqual(process.returncode, 0, out + err)
        manifest = json.loads((run / "downloads/manifest.json").read_text())
        validate_data("download-manifest", manifest)
        self.assertEqual(manifest["summary"]["downloaded"], 1)
        self.assertEqual(manifest["summary"]["skipped"], 2)
        self.assertEqual(manifest["summary"]["action_required"], 0)
        self.assertNotIn("action", manifest)
        self.assertTrue(manifest["adapter"]["cdp"])
        self.assertIn("[FAKE CDP] attached to", out)
        self.assertNotIn("[ACTION REQUIRED]", out)
        self.assertTrue(manifest["completion_notice"]["browser_pool_released"])
        self.assertEqual(self.pool.status(), [None, None, None])

    def test_partial_batch_releases_tabs_and_preserves_success_on_retry(self):
        spec = importlib.util.spec_from_file_location("paid_pool_recovery_test", ADAPTER)
        adapter = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(adapter)
        run = self.prepare_run(["success", "manual"])
        output = run / "downloads/manifest.json"
        args = Namespace(input=run / "selection.json", output=output, resume=False)
        with mock.patch.dict(os.environ, self.environment, clear=True):
            self.assertEqual(adapter._run_locked(args, run), 0)
            manifest = json.loads(output.read_text())
            validate_data("download-manifest", manifest)
            self.assertEqual(manifest["status"], "completed")
            self.assertEqual(manifest["summary"]["downloaded"], 1)
            self.assertEqual(manifest["summary"]["failed"], 1)
            self.assertNotIn("action", manifest)
            self.assertTrue(manifest["completion_notice"]["browser_pool_released"])
            failed = next(p for p in manifest["papers"] if p["paper_id"] == "manual")
            self.assertEqual(failed["action_url"], "https://doi.org/10.0000/manual")
            downloaded = next(p for p in manifest["papers"] if p["paper_id"] == "success")
            pdf = run / downloaded["file_path"]
            before = (pdf.read_bytes(), pdf.stat().st_ino, pdf.stat().st_mtime_ns)
            self.assertTrue(before[0].startswith(b"%PDF-"))
            self.assertEqual(self.service.leases, {})
            self.assertEqual(self.pool.status(), [None, None, None])
            args.resume = True
            self.assertEqual(adapter._run_locked(args, run), 0)
            resumed = json.loads(output.read_text())
            report = json.loads((run / resumed["external_report"]).read_text())
            self.assertEqual(
                [paper["identifier"]["value"] for paper in report["results"]], ["10.0000/manual"]
            )
            self.assertEqual((pdf.read_bytes(), pdf.stat().st_ino, pdf.stat().st_mtime_ns), before)
            self.assertEqual(self.service.leases, {})


if __name__ == "__main__":
    unittest.main()
