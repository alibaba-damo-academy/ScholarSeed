"""Check navigation evidence precedence independently of the product run."""

import tempfile
import unittest
from importlib import import_module
from pathlib import Path


class NavigationEvidenceTests(unittest.TestCase):
    def test_missing_and_contradictory_observations(self):
        classify = import_module("global-library.checks").classify
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in ("before.png", "before.txt", "after.png", "after.txt"):
                (root / name).touch()
            for start, scope, expected in (
                ("home", "global", "PASS"),
                ("home", None, "INSUFFICIENT"),
                ("home", "project", "FAIL"),
                ("activity-settings", None, "FAIL"),
            ):
                evidence = {
                    "start.json": {"selected": start},
                    "receipt.json": {"view": "literature", "status": "completed"},
                    "terminal.json": {
                        "selected": "activity-literature",
                        "scope": "all",
                        "empty": True,
                        "zeroCount": True,
                        "importVisible": True,
                    },
                }
                if scope is not None:
                    evidence["receipt.json"]["scope"] = scope
                with self.subTest(start=start, scope=scope):
                    self.assertEqual(classify(root, lambda _, name: evidence[name]), expected)
