"""Offline regression tests for segment admission and recoverable raw captures."""

from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from threading import Event
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import external_import
import search_round
import sources
import state
import transport


class CaptureTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.session = Path(directory.name)
        state.init_state(self.session, "Offline capture fixture", mode="extreme")
        self.query = sources.normalize_query({"source": "arxiv", "query": "fixture"})
        self.spec = sources.request_spec(self.query)
        self.key = sources.request_key(self.spec)

    def capture(self, batch_id="fixture"):
        return transport.capture(self.query, self.spec, self.session / "raw",
                                 batch_id, self.key, time.time() + 8)

    def envelope(self, **fields):
        return {"batch_id": "external", "source": "user_supplied", "raw_response": "Offline source",
                "papers": [{"title": "Fixture paper"}], "parse_status": "complete", **fields}

    def test_normal_import_rejects_invalid_or_conflicting_segment(self):
        state.stop_run(self.session, reason="user_stop")
        state.resume_state(self.session)
        for segment in (None, True, 0, "2"):
            with self.subTest(segment=segment), self.assertRaisesRegex(ValueError, "positive integer"):
                external_import.import_envelope(self.session, self.envelope(segment_id=segment))
        with self.assertRaisesRegex(ValueError, "does not match"):
            external_import.import_envelope(self.session, self.envelope(segment_id=1), expected_segment_id=2)
        self.assertNotIn("external", state.read_state(self.session)["batches"])

    def test_only_explicit_recovery_can_adopt_a_late_prior_segment_envelope(self):
        state.stop_run(self.session, reason="user_stop")
        state.resume_state(self.session)
        with self.assertRaises(state.SupersededSegmentError):
            external_import.import_envelope(self.session, self.envelope())
        raw_path = self.session / "raw-external/external.json"
        self.assertTrue(raw_path.is_file())
        original = raw_path.read_bytes()
        self.assertEqual(json.loads(original)["segment_id"], 1)
        with self.assertRaisesRegex(ValueError, "captured segment"):
            external_import.import_envelope(self.session, self.envelope(), expected_segment_id=2)
        result = external_import.recover(self.session)["operations"][0]
        self.assertEqual(result["added"], 1)
        self.assertEqual(state.read_state(self.session)["batches"]["external"]["segment_id"], 2)
        self.assertEqual(raw_path.read_bytes(), original)

    def test_legacy_segmentless_archive_cannot_be_relabelled_by_cli_argument(self):
        state.stop_run(self.session, reason="user_stop")
        state.resume_state(self.session)
        path = self.session / "raw-external/external.json"
        transport.atomic_json(path, self.envelope())
        original = path.read_bytes()
        with self.assertRaisesRegex(ValueError, "captured segment"):
            external_import.import_envelope(self.session, self.envelope(), expected_segment_id=2)
        result = external_import.recover(self.session)["operations"][0]
        self.assertEqual(result["added"], 1)
        self.assertEqual(path.read_bytes(), original)

    def test_concurrent_capture_waits_for_one_finished_journal(self):
        entered, release, second_started = Event(), Event(), Event()

        def provider(*_args):
            entered.set()
            if not release.wait(5):
                raise TimeoutError("fixture synchronization timed out")
            return {"status": 200, "body": "fixture response"}

        def second_capture():
            second_started.set()
            return self.capture()

        with (patch.object(transport, "_paced_request", side_effect=provider) as request,
              ThreadPoolExecutor(max_workers=2) as workers):
            first = workers.submit(self.capture)
            try:
                self.assertTrue(entered.wait(3))
                second = workers.submit(second_capture)
                self.assertTrue(second_started.wait(3))
                self.assertFalse(second.done())
            finally:
                release.set()
            self.assertEqual(first.result(timeout=5), second.result(timeout=5))
        request.assert_called_once()

    def test_interrupted_capture_is_not_committed_and_retries_under_same_id(self):
        with patch.object(transport, "_paced_request", side_effect=PermissionError("fixture")):
            with self.assertRaises(PermissionError):
                self.capture()
        raw_path = self.session / "raw/fixture.json"
        journal = json.loads(raw_path.read_text(encoding="utf-8"))
        self.assertFalse(journal["complete"])
        self.assertEqual(journal["error_code"], "capture_io_error")
        recovery = search_round.recover(self.session)
        self.assertEqual(recovery["recovered"], [])
        self.assertEqual(recovery["recovery_gaps"][0]["error_type"], "capture_incomplete")
        self.assertNotIn("fixture", state.read_state(self.session)["batches"])

        reply = {"status": 200, "body": '<feed xmlns="http://www.w3.org/2005/Atom"/>'}
        with patch.object(transport, "_paced_request", return_value=reply) as request:
            finished, _ = self.capture()
        request.assert_called_once()
        self.assertTrue(finished["complete"])
        self.assertEqual(finished["attempts"], [reply])
        self.assertNotIn("error_code", finished)

    def test_offline_recovery_uses_saved_terminal_reply_without_new_request(self):
        reply = {"status": 200, "body": '<feed xmlns="http://www.w3.org/2005/Atom"/>'}
        with patch.object(transport, "_paced_request", return_value=reply):
            journal, raw_path = self.capture()
        journal["complete"] = False
        transport.atomic_json(raw_path, journal)
        with patch.object(transport, "_paced_request") as request:
            recovered = search_round.recover(self.session)
        request.assert_not_called()
        self.assertEqual(recovered["recovered"][0]["batch_id"], "fixture")
        self.assertTrue(json.loads(Path(raw_path).read_text(encoding="utf-8"))["complete"])

    def test_retry_keeps_recorded_attempts_and_only_uses_the_remaining_budget(self):
        first = {"status": 503, "body": "retryable fixture", "headers": {"Retry-After": "0"}}
        last = {"status": 200, "body": '<feed xmlns="http://www.w3.org/2005/Atom"/>'}
        with patch.object(transport, "_paced_request", side_effect=[first, PermissionError("fixture")]):
            with self.assertRaises(PermissionError):
                self.capture()
        self.assertEqual(search_round.recover(self.session)["recovery_gaps"][0]["error_type"], "capture_incomplete")
        with patch.object(transport, "_paced_request", return_value=last) as request:
            journal, _ = self.capture()
        request.assert_called_once()
        self.assertEqual(request.call_args.args[-1], 1)
        self.assertEqual(journal["attempts"], [first, last])
        self.assertEqual(journal["max_attempts"], 2)
        self.assertTrue(journal["complete"])

    def test_quota_rejection_is_archived_inside_capture_and_reused(self):
        query = {"source": "openalex", "query": "fixture"}
        with (patch.object(sources, "_openalex_free_quota",
                           return_value=("free_quota_unverified", "quota-fixture")) as quota,
              patch.object(transport, "_paced_request") as request):
            results = [sources.fetch(query, self.session / "raw", "openalex-fixture", time.time() + 8)
                       for _ in range(2)]
        quota.assert_called_once()
        request.assert_not_called()
        self.assertTrue(all(item["error_code"] == "free_quota_unverified" for item in results))

    def test_quota_denial_after_interruption_is_not_shadowed_by_previous_http_error(self):
        query = {"source": "openalex", "query": "fixture"}
        provider_error = {"status": 503, "body": "", "headers": {"Retry-After": "0"}}

        def fetch():
            return sources.fetch(query, self.session / "raw", "resumed-openalex", time.time() + 8)

        with (patch.object(sources, "_openalex_free_quota", side_effect=[
                  (None, "quota-first"), ("free_quota_exhausted", "quota-second")]) as quota,
              patch.object(transport, "_paced_request", side_effect=[
                  provider_error, PermissionError("fixture")]) as request):
            with self.assertRaises(PermissionError):
                fetch()
            resumed = fetch()
        self.assertEqual(quota.call_count, 2)
        self.assertEqual(request.call_count, 2)
        self.assertEqual(resumed["error_code"], "free_quota_exhausted")
        self.assertEqual(resumed["http_status"], 503)


if __name__ == "__main__":
    unittest.main()
