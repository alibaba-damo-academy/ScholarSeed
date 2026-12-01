import copy
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import delivery
import pool_inspect
import scoring
import state


class ReassessmentTests(unittest.TestCase):
    def test_detail_has_only_blocking_conditions_and_existing_identifiers(self):
        scope = {"conditions": [
            {"id": "method", "text": "Uses method A"},
            {"id": "author", "text": "Written by Jia Li"},
            {"id": "population", "text": "Uses field samples"},
            {"id": "excluded", "text": "Excluded population"},
        ], "logic": {"and": [{"or": ["method", "author"]}, "population", {"not": "excluded"}]}}
        paper = {"paper_id": "p_one", "title": "Field sampling", "status": "possible",
                 "aliases": ["arxiv:2001.00101", "doi:10.1234/abc"],
                 "condition_evidence": [{"condition_id": "method", "verdict": "support"},
                                        *[{"condition_id": condition, "verdict": "unknown"}
                                          for condition in ("author", "population", "excluded")]]}
        original = copy.deepcopy(paper)
        details = pool_inspect.build_view([paper], ids=["p_one"], scope=scope)["papers"][0]
        self.assertEqual(details["aliases"], ["arxiv:2001.00101", "doi:10.1234/abc"])
        self.assertEqual(paper, original)
        self.assertEqual([item["id"] for item in details["blocking_conditions"]], ["population", "excluded"])
        paper["condition_evidence"][2]["verdict"] = "refute"
        details = pool_inspect.build_view([paper], ids=["p_one"], scope=scope)["papers"][0]
        self.assertEqual(details["blocking_conditions"], [])

    def test_reassessment_precedes_fresh_candidate_for_a_bounded_assignment(self):
        with tempfile.TemporaryDirectory() as session:
            state.init_state(session, "test", time_budget_minutes=5)
            receipt = state.add_papers(session, [
                {"title": "Fresh paper", "abstract": "Abstract", "source": "arxiv", "arxiv_id": "2001.00101"},
                {"title": "Prior candidate", "abstract": "Abstract", "source": "arxiv", "arxiv_id": "2001.00102"},
            ])
            _, prior = receipt["paper_ids"]
            def add_history(value):
                value["pool"][prior]["judgment_history"] = [
                    {"status": "possible", "relevance_score": 93, "change_reason": "evidence_changed",
                     "scope_version": value["scope_version"], "rubric_version": value["rubric_version"]}]
            state.mutate(session, add_history)
            bundle = scoring.assign_batch(session, "one", limit=1, managed=True, scorer="jev")
            self.assertEqual(bundle["pending_ids"], [prior])
            self.assertIsNone(bundle["papers"][0]["relevance_score"])

    def test_budget_limit_cannot_close_or_seal_an_active_segment(self):
        with tempfile.TemporaryDirectory() as session:
            state.init_state(session, "test", time_budget_minutes=5)
            with self.assertRaisesRegex(ValueError, "deadline"):
                delivery.finish(session, reason="budget_limit")
            with self.assertRaisesRegex(ValueError, "deadline"):
                state.freeze_for_delivery(session, reason="budget_limit")
            self.assertIsNone(state.read_state(session)["stop_reason"])
            self.assertEqual(delivery.finish(session, reason="user_stop")["stop_reason"], "user_stop")


if __name__ == "__main__":
    unittest.main()
