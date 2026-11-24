"""Candidate source provenance regression checks."""

import io
import json
import unittest
import zipfile

from run import snapshot_revision


class SnapshotRevisionTests(unittest.TestCase):
    def test_valid_snapshot_rejects_incorrect_source(self):
        revision = "a" * 40
        with zipfile.ZipFile(io.BytesIO(), "w") as snapshot:
            snapshot.writestr("manifest.json", json.dumps({"revision": revision}))
            self.assertEqual(snapshot_revision(snapshot, revision), revision)
            with self.assertRaisesRegex(ValueError, "Source commit mismatch"):
                snapshot_revision(snapshot, "b" * 40)
