import io
import json
import os
import signal
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

import download_recovery
import run_state
import stage
from browser_pool_support import EmbeddedService
from embedded import EmbeddedBrowserPool
from io_utils import atomic_write_json, read_json
from leases import REFERENCE
from process_control import ChildProcessCancelled
from progress import read_progress
from validate_json import ContractError, validate_data


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.run = run_state.initialize_run(Path(temporary.name).resolve(), "Review this paper")
        state = run_state.read_state(self.run)
        state.update(search_round=1, status="DOWNLOADING_PAID")
        run_state.write_state(self.run, state)
        atomic_write_json(self.run / "selection.json", {})
        atomic_write_json(self.run / "intent.json", {})
        self.path = self.run / "downloads/manifest.json"
        self.plan = self.run / "recovery.json"
        self.target = "downloads/papers/Paper.pdf"
        self.manifest = {
            "schema_version": "1.0",
            "run_id": self.run.name,
            "is_placeholder": False,
            "generated_at": state["created_at"],
            "warnings": [],
            "status": "completed",
            "summary": {
                "selected": 1,
                "downloaded": 0,
                "failed": 1,
                "action_required": 0,
                "skipped": 0,
            },
            "papers": [
                {
                    "paper_id": "one",
                    "title": "Paper",
                    "status": "failed",
                    "access_type": "paid",
                    "file_path": None,
                    "verified_exists": False,
                    "message": "unavailable",
                }
            ],
            "browser_release": "released",
        }
        atomic_write_json(self.path, self.manifest)
        atomic_write_json(
            self.plan,
            {
                "run_id": self.run.name,
                "manifest_path": "downloads/manifest.json",
                "options": {
                    "manual_download": {"papers": [{"paper_id": "one", "target_file": self.target}]}
                },
            },
        )
        target = self.run / self.target
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"%PDF-1.4 test")

    def require_retry(self, recover, argument, expected, cleanup):
        def inspect_before_cleanup(_run):
            saved = read_json(self.path)
            self.assertEqual(saved["papers"][0]["status"], expected)
            self.assertEqual(saved["browser_release"], "unconfirmed")
            self.assertNotIn("completion_notice", saved)
            if isinstance(cleanup, Exception):
                raise cleanup
            return cleanup

        with (
            mock.patch.object(download_recovery, "abandon", side_effect=inspect_before_cleanup),
            redirect_stdout(io.StringIO()),
        ):
            self.assertNotEqual(recover(self.run, argument), 0)
        self.assertEqual(read_progress(self.run)["browser_release"], "unconfirmed")
        manifest = read_json(self.path)
        validate_data("download-manifest", manifest)
        self.assertEqual(manifest["status"], "failed")
        self.assertTrue(manifest["warnings"])
        with self.assertRaisesRegex(ValueError, "settled download batch"):
            stage.prepare_reading(self.run, "user_explicit")
        with (
            mock.patch.object(
                download_recovery, "abandon", return_value={"browser_pool_released": True}
            ),
            redirect_stdout(io.StringIO()),
        ):
            self.assertEqual(recover(self.run, argument), 0)
        manifest = read_json(self.path)
        self.assertEqual(manifest["status"], "completed")
        self.assertEqual(manifest["browser_release"], "released")
        self.assertTrue(manifest["completion_notice"]["browser_pool_released"])
        self.assertEqual(read_progress(self.run)["browser_release"], "released")
        self.assertEqual(manifest["papers"][0]["status"], expected)
        validate_data("download-manifest", manifest)
        validate_data("progress", read_progress(self.run))

    def test_manual_download_survives_unavailable_desktop_and_retry(self):
        self.require_retry(
            download_recovery.finish_manual,
            self.plan,
            "downloaded",
            ValueError("Desktop unavailable"),
        )
        stage.prepare_reading(self.run, "user_explicit")
        self.assertEqual(run_state.read_state(self.run)["status"], "READING")

    def test_other_desktop_cannot_settle_manual_or_skip_with_a_new_scope(self):
        first = EmbeddedService(self.run.parent)
        self.addCleanup(first.close)
        second = EmbeddedService(self.run.parent)
        self.addCleanup(second.close)
        with mock.patch.dict(os.environ, first.environment):
            pool = EmbeddedBrowserPool()
            lease = pool.acquire(self.run)
            lease.close()
        state = pool.state(1)
        reference = (self.run / REFERENCE).read_bytes()
        original_pdf = (self.run / self.target).read_bytes()
        with mock.patch.dict(os.environ, second.environment), redirect_stdout(io.StringIO()):
            for operation, argument in (
                (download_recovery.finish_manual, self.plan),
                (download_recovery.skip_remaining, self.path),
            ):
                with self.subTest(operation=operation.__name__):
                    self.assertNotEqual(operation(self.run, argument), 0)
                    saved = read_json(self.path)
                    self.assertEqual(saved["papers"][0]["status"], "downloaded")
                    self.assertEqual(saved["browser_release"], "unconfirmed")
                    self.assertEqual(saved["status"], "failed")
                    self.assertNotIn("completion_notice", saved)
                    self.assertEqual((self.run / self.target).read_bytes(), original_pdf)
                    self.assertEqual((self.run / REFERENCE).read_bytes(), reference)
                    self.assertEqual(pool.state(1), state)

    def test_skip_survives_negative_ack_and_retry_enters_no_pdf_reading(self):
        self.require_retry(
            download_recovery.skip_remaining, self.path, "skipped", {"browser_pool_released": False}
        )
        stage.prepare_reading(self.run, "user_explicit")
        self.assertTrue((self.run / "reading-outcome.json").is_file())

    def test_stale_manual_plan_cannot_replace_a_terminal_skip(self):
        self.manifest["papers"][0]["status"] = "skipped"
        with mock.patch.object(download_recovery, "is_pdf") as probe:
            result = download_recovery.verify_manual(self.run, read_json(self.plan), self.manifest)
        probe.assert_not_called()
        self.assertEqual(result["verified_paper_ids"], [])
        self.assertEqual(self.manifest["papers"][0]["status"], "skipped")

    def test_partial_manual_verification_keeps_actions_and_does_not_attest_release(self):
        pending = {**self.manifest["papers"][0], "paper_id": "two", "status": "action_required"}
        self.manifest["papers"].append(pending)
        self.manifest["summary"]["selected"] = 2
        self.manifest["status"] = "action_required"
        self.manifest.pop("browser_release")
        atomic_write_json(self.path, self.manifest)
        with (
            mock.patch.object(download_recovery, "abandon") as cleanup,
            redirect_stdout(io.StringIO()),
        ):
            self.assertEqual(download_recovery.finish_manual(self.run, self.plan), 0)
        cleanup.assert_not_called()
        manifest = read_json(self.path)
        self.assertEqual(
            [item["status"] for item in manifest["papers"]], ["downloaded", "action_required"]
        )
        self.assertNotIn("completion_notice", manifest)
        self.assertNotIn("browser_release", manifest)
        self.assertIsNone(read_progress(self.run))

    def test_cancelled_batch_does_not_advance_with_settled_papers(self):
        self.manifest["status"] = "cancelled"
        self.manifest["papers"][0]["status"] = "skipped"
        atomic_write_json(self.path, self.manifest)
        with self.assertRaisesRegex(ValueError, "settled download batch"):
            stage.prepare_reading(self.run, "user_explicit")

    def test_cancelled_cleanup_returns_receipt_and_preserves_manual_pdf(self):
        output = io.StringIO()
        with (
            mock.patch.object(
                download_recovery, "abandon", side_effect=ChildProcessCancelled(signal.SIGTERM)
            ),
            redirect_stdout(output),
        ):
            result = download_recovery.finish_manual(self.run, self.plan)
        self.assertEqual(result, 128 + signal.SIGTERM)
        receipt = json.loads(output.getvalue())
        self.assertEqual(receipt["verified_paper_ids"], ["one"])
        self.assertEqual(receipt["browser_release"], "unconfirmed")
        saved = read_json(self.path)
        self.assertEqual(saved["papers"][0]["status"], "downloaded")
        self.assertEqual(saved["browser_release"], "unconfirmed")
        self.assertNotIn("completion_notice", saved)
        with self.assertRaisesRegex(ValueError, "settled download batch"):
            stage.prepare_reading(self.run, "user_explicit")

    def test_manifest_validation_preserves_legacy_status_omission(self):
        legacy = dict(self.manifest)
        del legacy["status"]
        del legacy["browser_release"]
        validate_data("download-manifest", legacy)

        for fields, label in (
            ({"warnings": None}, "warnings"),
            ({"warnings": [1]}, "warnings"),
            ({"summary": {}}, "selected"),
            ({"summary": {**legacy["summary"], "selected": True}}, "selected"),
            ({"status": ["invalid"]}, "status"),
        ):
            with self.subTest(fields=fields), self.assertRaisesRegex(ContractError, label):
                validate_data("download-manifest", {**legacy, **fields})
