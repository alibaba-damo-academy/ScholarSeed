"""A summary must wait for every applicable independent judgment."""

import json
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

    def test_pdf_native_rejection_requires_the_retained_handle_and_exact_exception(self):
        classify = import_module("pdf-switch.checks").native_rejection
        error = {"type": "DOMException", "name": "InvalidStateError", "message": "Target frame is detached."}
        packet = {"entry": "native-retained", "tool": "go_to_pdf_page", "exception": error}
        self.assertEqual(classify(packet), "PASS")
        for change in (
            {"entry": "bridge"},
            {"tool": "open_literature_item"},
            {"exception": dict(error, type="Error")},
            {"exception": dict(error, name="AbortError")},
            {"exception": dict(error, message="Execution context was destroyed.")},
            {"exception": "Target frame is detached."},
            {"raw": "invalid"},
        ):
            with self.subTest(change=change):
                self.assertEqual(classify({**packet, **change}), "INSUFFICIENT")
        completed = {"content": [{"text": json.dumps({"status": "completed"})}]}
        for status, reason, expected in (
            ("failed", "context_changed", "PASS"),
            ("failed", "tool_unavailable", "PASS"),
            ("failed", "timeout", "INSUFFICIENT"),
            ("pending", "context_changed", "INSUFFICIENT"),
        ):
            raw = json.dumps({"content": [{"text": json.dumps({"status": status, "error": reason})}]})
            retained = {"entry": "native-retained", "tool": "go_to_pdf_page", "raw": raw}
            with self.subTest(status=status, reason=reason):
                self.assertEqual(classify(retained), expected)
                self.assertEqual(classify(dict(retained, exception=error)), "INSUFFICIENT")
                self.assertEqual(classify(dict(retained, entry="bridge")), "INSUFFICIENT")
        self.assertEqual(classify({"raw": json.dumps(completed)}), "FAIL")

    def test_pdf_bridge_rejection_requires_a_structured_cli_receipt(self):
        classify = import_module("pdf-switch.checks").bridge_rejection
        receipt = {"status": "failed", "ok": False, "error": "context_changed", "request_id": "callback-1"}
        for changes, verdict in (
            ({}, "PASS"),
            ({"error": "tool_unavailable"}, "PASS"),
            ({"error": "outcome_unconfirmed"}, "INSUFFICIENT"),
            ({"request_id": ""}, "INSUFFICIENT"),
            ({"ok": True}, "INSUFFICIENT"),
            ({"status": "completed"}, "FAIL"),
        ):
            with self.subTest(changes=changes):
                output = "Process exited\nOutput:\n" + json.dumps({**receipt, **changes})
                self.assertEqual(classify({"raw": json.dumps(output)}), verdict)
        for raw in ("context_changed", json.dumps("Output: context_changed"), "{}"):
            self.assertEqual(classify({"raw": raw}), "INSUFFICIENT")
