"""A summary must wait for every applicable independent judgment."""

import tempfile
import unittest
from importlib import import_module
from pathlib import Path

from run import read, save, summarize


class SummaryTests(unittest.TestCase):
    def test_partial_tool_acceptance(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp) / "resource-copy" / "run"
            directory.mkdir(parents=True)
            save(
                directory,
                "identity.json",
                {"scenario": "resource-copy", "scope": "tool-acceptance"},
            )
            cases = {
                "candidate": "PASS",
                "wrong-content": "FAIL",
                "missing-version": "INSUFFICIENT",
            }
            save(directory, "checks.json", cases)
            for case, result in cases.items():
                self.assertEqual(summarize(directory)["status"], "incomplete")
                target = directory if case == "candidate" else directory / case
                target.mkdir(exist_ok=True)
                save(target, "judge.json", {"verdict": result})
            self.assertEqual(summarize(directory)["status"], "passed")

    def test_pdf_early_receipt(self):
        classify = import_module("pdf-switch.checks").classify
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            for receipt, verdict in (({"attachment_id": "B"}, "FAIL"), ({}, "INSUFFICIENT")):
                save(
                    directory,
                    "a-navigation.json",
                    {"expected": {"attachment_id": "A"}, "receipt": receipt},
                )
                self.assertEqual(classify(directory, read), verdict)
