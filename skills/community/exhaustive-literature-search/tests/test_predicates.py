import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import jev_scoring
import scoring
import sources
import state


class StructuredEvidenceTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.run = Path(directory.name)
        self.raw = self.run / "capture.json"
        self.raw.write_text("{}")
        self.scope = {
            "conditions": [
                {"id": "topic", "text": "Introduces a tracking method"},
                {"id": "window", "text": "First public in 2017–2019",
                 "predicate": {"field": "first_public_date", "op": "between", "value": ["2017", "2019"]}},
                {"id": "author", "text": "Includes Jia Li",
                 "predicate": {"field": "author", "op": "contains", "value": "Jia Li"}},
                {"id": "institution", "text": "Includes University A",
                 "predicate": {"field": "affiliation", "op": "contains", "value": "University A"}},
            ],
            "logic": {"and": ["topic", "window", {"or": ["author", "institution"]}]},
        }
        state.init_state(self.run, "Paper tracking", scope=self.scope)
        self.preprint = {"source": "arxiv", "source_id": "1810.12345v3", "arxiv_id": "1810.12345v3",
                         "title": "Paper tracking", "abstract": "We introduce a tracking method.",
                         "authors": ["Jia Li"], "date": "2018-01-01T00:50:01Z", "date_kind": "first_submission"}

    def commit(self, source, name, record, *, captured=True):
        receipt = state.commit_batch(self.run, name, [record], provenance={"source": source},
                                     raw_path=str(self.raw) if captured else None,
                                     request_key=name if captured else None)
        return state.read_state(self.run)["pool"][receipt["paper_ids"][0]]

    def facts(self, paper, scope=None):
        return {condition["id"]: state.structured_evidence(condition, paper)["verdict"]
                for condition in (scope or self.scope)["conditions"] if "predicate" in condition}

    def test_composes_actual_metadata_with_model_quotes_and_rejects_forged_fact(self):
        paper = self.commit("arxiv", "a", self.preprint)
        worker = state.worker_paper(paper)
        bundle = {"scope": self.scope, "query": "Paper tracking", "rubric": scoring.RUBRIC}
        request = jev_scoring.request_for(bundle, worker, "test")
        self.assertEqual({key for key in request["questions"] if "condition_" in key}, {"condition_0"})
        response = {"answers": {
            "relevance": {"type": "score", "score": 3.5},
            "fulltext": {"type": "choice", "choice": "not_needed"},
            "condition_0": {"type": "choice", "choice": "support"},
            "support_evidence_0": {"type": "choice", "choice": "excerpt_1"},
            "refute_evidence_0": {"type": "choice", "choice": "no_evidence"},
        }}
        result = jev_scoring.judgment(bundle, worker, request, response)
        self.assertEqual(self.facts(paper), {"window": "support", "author": "support", "institution": "unknown"})
        self.assertEqual(result["status"], "relevant")
        self.assertEqual(result["relevance_score"], 87.5)
        scoring.validate_judgment(result, self.scope, paper)
        scoring._check_grounding(result, paper, self.scope)
        forged = copy.deepcopy(result)
        forged["condition_evidence"][1]["evidence"] = "2017-12-05"
        with self.assertRaisesRegex(ValueError, "structured evidence"):
            scoring.validate_judgment(forged, self.scope, paper)

    def test_uncaptured_claim_and_conflicting_dates_never_establish_a_fact(self):
        paper = self.commit("arxiv", "uncaptured", self.preprint, captured=False)
        self.assertEqual(set(self.facts(paper).values()), {"unknown"})
        self.commit("arxiv", "a", self.preprint)
        paper = self.commit("arxiv", "b", {**self.preprint, "date": "2024-01-01T00:50:01Z"})
        self.assertEqual(self.facts(paper)["window"], "unknown")
        self.assertEqual(self.facts(paper)["author"], "support")

    def test_date_precision_and_publication_are_distinct_from_preprint(self):
        paper = self.commit("arxiv", "a", self.preprint)
        scoped = copy.deepcopy(self.scope)
        scoped["conditions"][1]["predicate"] = {
            "field": "publication_date", "op": "between", "value": ["2019-04-01", "2019-04-30"],
        }
        self.assertEqual(self.facts(paper, scoped)["window"], "unknown")
        paper = self.commit("paperhub", "b", {**self.preprint, "source": "paperhub", "source_id": "123",
                                              "date": None, "date_kind": None, "year": 2019,
                                              "publication_date": None, "venue": "Conference"})
        self.assertEqual(self.facts(paper, scoped)["window"], "unknown")
        scoped["conditions"][1]["predicate"]["value"] = ["2019", "2019"]
        self.assertEqual(self.facts(paper, scoped)["window"], "support")

    def test_openalex_affiliation_and_author_ids_and_partial_negative(self):
        payload = {"id": "https://openalex.org/W17", "title": self.preprint["title"],
                   "doi": "10.48550/arxiv.1810.12345", "authorships": [
                       {"author": {"display_name": "Jia Li", "orcid": "https://orcid.org/0000-0002-1825-0097"},
                        "institutions": [{"display_name": "University A", "ror": "https://ror.org/02catss52"}]},
                       {"author": {"display_name": "Second Author"}, "institutions": []},
                   ]}
        record = sources._openalex(json.dumps({"results": [payload]}), {})["papers"][0]
        paper = self.commit("openalex", "a", record)
        scoped = copy.deepcopy(self.scope)
        scoped["conditions"][2]["predicate"]["value"] = {"orcid": "0000-0002-1825-0097"}
        scoped["conditions"][3]["predicate"]["value"] = {"ror": "https://ror.org/02catss52"}
        self.assertEqual(self.facts(paper, scoped), {"window": "unknown", "author": "support", "institution": "support"})
        scoped["conditions"][3]["predicate"]["value"] = "University B"
        self.assertEqual(self.facts(paper, scoped)["institution"], "unknown")

    def test_rejects_unsupported_field_and_operator(self):
        invalid = copy.deepcopy(self.scope)
        invalid["conditions"][2]["predicate"]["op"] = "regex"
        with self.assertRaises(ValueError):
            state.validate_scope(invalid)


if __name__ == "__main__":
    unittest.main()
