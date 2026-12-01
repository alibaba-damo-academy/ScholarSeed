import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import jev_scoring
import scoring


def choice(value):
    return {"type": "choice", "choice": value}


class ScoringRequestTests(unittest.TestCase):
    def setUp(self):
        self.paper = {"paper_id": "p_example", "title": "Soil water retention",
                      "abstract": "This study measures a single soil sample.",
                      "confirmation_blocked": False}
        self.bundle = {"original_query": "按原样检索。\nOnly include field studies.  ", "query": "rewritten keywords",
                       "rubric": scoring.RUBRIC,
                       "scope": {"conditions": [{"id": "method", "text": "The paper studies method A"}],
                                 "logic": "method"}}

    def test_original_query_is_unchanged_in_single_and_grouped_requests(self):
        request = jev_scoring.request_for(self.bundle, self.paper, "test")
        batch = jev_scoring.group_request({"paper_1": request, "paper_2": request})
        for payload in (request, batch):
            self.assertEqual(payload["state"]["research_question"], self.bundle["original_query"])
            self.assertEqual(payload["state"]["scope"], self.bundle["scope"])
        self.assertEqual(batch["questions"]["paper_2_relevance"]["type"], "score")
        self.assertEqual(batch["questions"]["paper_1_refute_evidence_0"]["type"], "choice")

    def test_an_unrelated_field_does_not_receive_originality_rules(self):
        request = jev_scoring.request_for(self.bundle, self.paper, "test")
        for key in ("condition_0", "support_evidence_0", "refute_evidence_0"):
            prompt = request["questions"][key]["instructions"].lower()
            self.assertIn("method a", prompt)
            for term in ("originality", "original presentation", "predecessor", "title and abstract", "replication"):
                self.assertNotIn(term, prompt)

    def answers(self, verdict, support, refute):
        return {"answers": {"relevance": {"type": "score", "score": 1.25}, "fulltext": choice("not_needed"),
                            "condition_0": choice(verdict), "support_evidence_0": choice(support),
                            "refute_evidence_0": choice(refute)}}

    def test_missing_same_direction_quote_stays_unknown(self):
        request = jev_scoring.request_for(self.bundle, self.paper, "test")
        result = jev_scoring.judgment(self.bundle, self.paper, request,
                                     self.answers("support", "no_evidence", "excerpt_1"))
        self.assertEqual(result["status"], "possible")
        self.assertEqual(result["condition_evidence"][0]["verdict"], "unknown")

    def test_refuted_method_does_not_veto_matching_author(self):
        scope = self.bundle["scope"]
        scope["logic"] = {"or": ["method", "author"]}
        scope["conditions"].append(
            {"id": "author", "text": "Written by Jia Li",
             "predicate": {"field": "author", "op": "contains", "value": "Jia Li"}})
        record = {"source": "arxiv", "source_id": "2001.00001", "title": self.paper["title"], "authors": ["Jia Li"]}
        self.paper.update(aliases=["arxiv:2001.00001"],
                          observations=[{"parsed_source": True, "provenance": {"source": "arxiv"}, "record": record}])
        request = jev_scoring.request_for(self.bundle, self.paper, "test")
        self.assertNotIn("condition_1", request["questions"])
        result = jev_scoring.judgment(self.bundle, self.paper, request,
                                     self.answers("refute", "no_evidence", "excerpt_1"))
        self.assertEqual(result["relevance_score"], 31.25)
        self.assertEqual(result["status"], "relevant")
        self.assertEqual([row["verdict"] for row in result["condition_evidence"]], ["refute", "support"])


if __name__ == "__main__":
    unittest.main()
