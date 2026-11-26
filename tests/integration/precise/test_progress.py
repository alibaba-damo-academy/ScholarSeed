from __future__ import annotations

import os
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

import progress
from validate_json import ContractError, validate_browser_release, validate_progress


class HeartbeatPathTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name).resolve()
        self.run = self.root / "run"
        self.run.mkdir()
        self.now = datetime.now(timezone.utc)
        progress.update_progress(self.run, stage="reading", activity="Reading", now=self.now)

    def test_live_paid_progress_can_carry_an_unconfirmed_lease(self):
        record = progress.update_progress(
            self.run, stage="download", activity="Downloading", browser_release="unconfirmed"
        )
        validate_progress(record)
        with self.assertRaisesRegex(ContractError, "terminal"):
            validate_browser_release(record)
        with self.assertRaises(ContractError):
            validate_progress({**record, "browser_release": "unknown"})
        with self.assertRaises(ContractError):
            validate_progress({**record, "stage": "reading"})
        with self.assertRaisesRegex(ContractError, "terminal"):
            validate_progress({**record, "browser_release": progress.BROWSER_RELEASED})
        with self.assertRaisesRegex(ValueError, "terminal"):
            progress.update_progress(
                self.run,
                stage="download",
                activity="Downloading",
                browser_release=progress.BROWSER_RELEASED,
            )

    def assert_canonical_heartbeat(self, path):
        with (
            mock.patch.object(progress, "read_progress", wraps=progress.read_progress) as reader,
            mock.patch.object(
                progress, "atomic_write_json", wraps=progress.atomic_write_json
            ) as writer,
            mock.patch.object(progress, "_progress_lock", wraps=progress._progress_lock) as lock,
        ):
            self.assertTrue(progress.heartbeat_if_due(path, now=self.now + timedelta(seconds=21)))
        lock.assert_called_once_with(self.run)
        reader.assert_called_once_with(self.run)
        self.assertEqual(writer.call_args.args[0], self.run / progress.PROGRESS_FILENAME)
        self.assertEqual(progress.read_progress(self.run)["sequence"], 2)

    def test_relative_path_uses_one_canonical_identity(self):
        self.assert_canonical_heartbeat(Path(os.path.relpath(self.run)))

    def test_release_receipt_survives_updates_but_not_a_new_download_attempt(self):
        def update(**fields):
            return progress.update_progress(
                self.run, stage="download", activity="Checking download", **fields
            )

        update(status="completed", browser_release=progress.BROWSER_RELEASED)
        self.assertEqual(update(status="completed")["browser_release"], progress.BROWSER_RELEASED)
        self.assertEqual(update()["browser_release"], progress.BROWSER_RELEASE_UNCONFIRMED)
        self.assertEqual(
            update(browser_release=progress.BROWSER_RELEASE_UNCONFIRMED)["browser_release"],
            progress.BROWSER_RELEASE_UNCONFIRMED,
        )
        progress.update_progress(self.run, stage="reading", activity="Reading")
        self.assertNotIn("browser_release", update())

    def test_historical_live_positive_is_not_a_release_receipt(self):
        record = progress.update_progress(self.run, stage="download", activity="Downloading")
        record["browser_release"] = progress.BROWSER_RELEASED
        path = self.run / progress.PROGRESS_FILENAME
        progress.atomic_write_json(path, record)
        original = path.read_bytes()
        self.assertEqual(
            progress.read_progress(self.run)["browser_release"],
            progress.BROWSER_RELEASE_UNCONFIRMED,
        )
        self.assertIn("browser_release=unconfirmed", progress.format_progress(record))
        self.assertEqual(path.read_bytes(), original)

    def test_invalid_release_receipt_does_not_break_rendering(self):
        self.assertNotIn(
            "browser_release",
            progress.format_progress({"stage": "download", "browser_release": []}),
        )

    @unittest.skipIf(os.name == "nt", "symlink creation needs separate Windows privileges")
    def test_symlink_uses_one_canonical_identity(self):
        alias = self.root / "alias"
        alias.symlink_to(self.run, target_is_directory=True)
        self.assert_canonical_heartbeat(alias)
