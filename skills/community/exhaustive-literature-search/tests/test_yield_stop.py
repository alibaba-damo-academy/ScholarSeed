"""Offline behavior of adaptive yield logging and atomic research closure."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from xml.etree import ElementTree

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import jev_pipeline
import pipeline
import scheduler
import state
import yield_stop


class YieldStopTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.session = directory.name
        state.init_state(self.session, "Literature search", time_budget_minutes=5)
        pipeline.enable(self.session, "gpt-6", "low", yield_policy="observe")

    def batch(self, number, *, probe=False, outcome="success", truncated=False, candidates=()):
        snapshot = state.read_state(self.session)
        plan, bid = f"plan-{number}", f"plan-{number}-0000"
        state.register_source_plan(self.session, plan, {"queries": [], "batch_ids": [bid]},
                                   snapshot["budget"]["segment_id"], queued_for_jev=True, yield_probe=probe)
        papers = [{"arxiv_id": f"2601.{i:05d}", "title": f"Candidate {i}", "abstract": "Test abstract"}
                  for i in candidates]
        receipt = state.commit_batch(self.session, bid, papers, provenance={"source": "arxiv"},
                                     outcome={"status": outcome, "truncated": truncated})
        ids = set(receipt["paper_ids"])
        if ids:
            def judge(value):
                for pid in ids:
                    value["pool"][pid].update(
                        status="possible", relevance_score=50, reason="Evidence is inconclusive",
                        evidence_level="abstract",
                        condition_evidence=[{"condition_id": item["id"], "verdict": "unknown"}
                                            for item in value["scope"]["conditions"]],
                    )
            state.mutate(self.session, judge)
        return ids

    def observe(self, reviewed, confirmed, *, unsettled=False):
        snapshot = state.read_state(self.session)
        with patch.object(yield_stop, "measurement", return_value=(reviewed, confirmed, {})):
            return yield_stop.settle(self.session, snapshot, scheduler.decide(snapshot),
                                     unsettled=unsettled, failed=False)

    def setup_plateau(self):
        for i in range(1, 5):
            self.batch(i)
            result = self.observe(i * 100, {"p_one", "p_two"})
        return result

    def test_probe_and_delayed_confirmation_in_observe_mode(self):
        ready = self.setup_plateau()
        self.assertEqual(ready["decision"], "probe_required")
        # Polling and retries without new source work leave the history unchanged.
        self.assertEqual(self.observe(400, {"p_one", "p_two"}), ready)
        self.batch(5, probe=True, candidates=[1])
        self.assertEqual(self.observe(425, {"p_one", "p_two"}, unsettled=True)["blocked"], "work_pending")
        observed = self.observe(425, {"p_one", "p_two"})
        self.assertEqual(observed["decision"], "would_stop")
        self.assertEqual(observed["first_would_stop"]["reviewed"], 425)
        self.assertEqual(observed["first_would_stop"]["probe_candidates"], 1)
        self.batch(6)
        continued = self.observe(500, {"p_one", "p_two", "p_three"})
        self.assertEqual(continued["first_would_stop"], observed["first_would_stop"])
        self.assertIsNone(state.read_state(self.session)["stop_reason"])
        ElementTree.fromstring(yield_stop.render_svg(continued))

    def test_failed_probe_clears_low_streak(self):
        self.assertEqual(self.setup_plateau()["decision"], "probe_required")
        self.batch(5, probe=True, outcome="error")
        failed = self.observe(400, {"p_one", "p_two"})
        self.assertEqual(failed["low_streak"], 0)
        self.assertIsNone(failed["first_would_stop"])
        self.assertEqual(failed["points"][-1]["reviewed"], 400)

    def test_replaced_confirmation_does_not_count_as_zero(self):
        self.assertEqual(self.setup_plateau()["decision"], "probe_required")
        (new_paper,) = self.batch(5, probe=True, candidates=[1])
        result = self.observe(500, {"p_one", new_paper})
        self.assertEqual(result["points"][-1]["new_confirmed"], 1)
        self.assertEqual(result["points"][-1]["probe_new_confirmed"], 1)
        self.assertIsNone(result["first_would_stop"])

    def test_probe_can_stop_with_a_positive_rate_below_half_the_threshold(self):
        self.assertEqual(self.setup_plateau()["decision"], "probe_required")
        ids = self.batch(5, probe=True, candidates=range(1, 42))
        result = self.observe(441, {"p_one", "p_two", min(ids)})
        self.assertEqual(result["decision"], "would_stop")
        self.assertEqual(result["first_would_stop"]["probe_candidates"], 41)
        self.assertEqual(result["first_would_stop"]["probe_new_confirmed"], 1)

    def test_probe_at_exactly_half_the_threshold_uses_only_its_unique_candidates(self):
        self.assertEqual(self.setup_plateau()["decision"], "probe_required")
        self.batch(5, probe=True, truncated=True, candidates=range(41, 51))
        self.assertEqual(self.observe(410, {"p_one", "p_two"})["decision"], "probe_required")
        ids = self.batch(6, probe=True, candidates=[*range(1, 41), 1])
        result = self.observe(450, {"p_one", "p_two", min(ids)})
        self.assertEqual(result["points"][-1]["probe_candidates"], 40)
        self.assertEqual(result["points"][-1]["probe_new_confirmed"], 1)
        self.assertEqual(result["low_streak"], 0)
        self.assertIsNone(result["first_would_stop"])

    def test_empty_probe_cannot_trigger_stopping(self):
        self.assertEqual(self.setup_plateau()["decision"], "probe_required")
        self.batch(5, probe=True)
        result = self.observe(400, {"p_one", "p_two"})
        self.assertEqual(result["points"][-1]["probe_candidates"], 0)
        self.assertEqual(result["decision"], "probe_required")
        self.assertIsNone(result["first_would_stop"])

    def test_truncated_probe_cannot_trigger_stopping(self):
        self.assertEqual(self.setup_plateau()["decision"], "probe_required")
        self.batch(5, probe=True, truncated=True, candidates=[1])
        result = self.observe(425, {"p_one", "p_two"})
        self.assertEqual(result["decision"], "probe_required")
        self.assertIsNone(result["first_would_stop"])

    def test_repeated_review_count_cannot_supply_second_low_measurement(self):
        for i in range(1, 4):
            self.batch(i)
            result = self.observe(i * 100, {"p_one", "p_two"})
        self.assertEqual(result["low_streak"], 1)
        self.batch(4)
        self.assertEqual(self.observe(300, {"p_one", "p_two"})["low_streak"], 1)

    def test_scope_change_resets_observations(self):
        self.assertEqual(self.setup_plateau()["decision"], "probe_required")
        snapshot = state.read_state(self.session)
        state.change_scope(self.session, snapshot["scope"], query="Changed question")
        report = yield_stop.summary(state.read_state(self.session))
        self.assertEqual(report["decision"], "warmup")
        self.assertEqual(report["points"], [])

    def test_stop_publishes_real_frozen_artifacts_and_guards_state(self):
        state.mutate(self.session, lambda value: value["pipeline"]["yield_policy"].update(mode="stop"))
        self.assertEqual(self.setup_plateau()["decision"], "probe_required")
        self.batch(5, probe=True, candidates=[1])
        report = self.observe(425, {"p_one", "p_two"})
        self.assertTrue(report["delivery"]["delivered"])
        self.assertEqual(report["decision"], "stopped")
        self.assertEqual(report["delivery"]["stop_reason"], "low_marginal_gain")
        self.assertEqual(report["delivery"]["frozen_revision"], report["delivery"]["exported_revision"])
        result_path = report["delivery"]["artifacts"]["results.json"]
        exported = json.loads(Path(result_path).read_text(encoding="utf-8"))
        self.assertEqual(exported["run"]["delivery"]["stop_details"]["yield"]["decision"], "stopped")
        with self.assertRaises(state.ResearchClosedError):
            state.add_query(self.session, "Too late")

    def test_extreme_default_can_freeze_on_low_marginal_gain(self):
        with tempfile.TemporaryDirectory() as extreme:
            self.session = extreme
            state.init_state(extreme, "Literature search", mode="extreme")
            pipeline.enable(extreme, "gpt-6", "low")
            self.assertEqual(self.setup_plateau()["decision"], "probe_required")
            self.batch(5, probe=True, candidates=[1])
            report = self.observe(425, {"p_one", "p_two"})
            self.assertEqual(report["decision"], "stopped")
            self.assertTrue(report["delivery"]["delivered"])
            self.assertIsNone(report["delivery"]["research_deadline_epoch"])

    def test_stale_revision_cannot_freeze(self):
        snapshot = state.read_state(self.session)
        state.add_query(self.session, "Changed")
        with self.assertRaises(state.StaleRevisionError):
            state.freeze_for_delivery(self.session, expected_revision=snapshot["revision"])
        self.assertIsNone(state.read_state(self.session)["stop_reason"])

    def test_flags_and_fresh_probe_validation(self):
        self.assertEqual(yield_stop.summary(state.read_state(self.session))["config"]["threshold"], 5.0)
        with self.assertRaises(ValueError):
            yield_stop.configuration("stop", float("nan"))
        with self.assertRaises(ValueError):
            yield_stop.configuration(None, 0)
        self.assertEqual(yield_stop.configuration("stop", 0)["threshold"], 0.0)
        with self.assertRaises(ValueError):
            jev_pipeline.enqueue(self.session, {"yield_probe": True, "queries": [{"source": "arxiv", "query": "test"}]})
        with (patch.object(jev_pipeline.jev_scoring, "configured_client"),
              self.assertRaisesRegex(ValueError, "probe_required")):
            jev_pipeline.run(self.session, {"yield_probe": True, "queries": [{"source": "arxiv", "query": "test"}]})
        self.setup_plateau()
        query = {"source": "arxiv", "mode": "keyword", "query": "Alpha beta", "limit": 10}
        state.register_source_plan(self.session, "earlier", {"queries": [query], "batch_ids": []},
                                   1, queued_for_jev=True)
        snapshot = state.read_state(self.session)
        with self.assertRaisesRegex(ValueError, "new search"):
            yield_stop.validate_probe(snapshot, [{**query, "query": "alpha   BETA", "limit": 30}])
        with self.assertRaisesRegex(ValueError, "detail-only"):
            yield_stop.validate_probe(snapshot, [{"source": "arxiv", "mode": "papers", "ids": ["2201.12345"]}])


if __name__ == "__main__":
    unittest.main()
