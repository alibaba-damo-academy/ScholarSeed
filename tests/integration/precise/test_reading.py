import unittest
from copy import deepcopy

from evidence import validate_paper
from reading import citation_catalog, evidence_row, render_references, render_summary


class StructuredReadingTests(unittest.TestCase):
    def test_l1_results_outrank_keyword_rich_related_work_and_keep_context(self):
        row = {"paper_id": "paper", "title": "Example", "revision": "sha256:" + "a" * 64}
        snapshot = {
            "fragments": {
                "1": {"fragment_id": "related", "text": "Related Work", "pages": [3]},
                "2": {
                    "fragment_id": "prior",
                    "text": "They use debate voting budget accuracy and find no gain.",
                    "pages": [3],
                },
                "3": {"fragment_id": "heading", "text": "4 Results", "pages": [5]},
                "4": {
                    "fragment_id": "result",
                    "text": "Our experiments show an improvement.",
                    "pages": [5],
                },
                "5": {
                    "fragment_id": "condition",
                    "text": "Only when using more agents than rounds.",
                    "pages": [5],
                },
            }
        }
        projection = {
            "fields": [
                {
                    "group": "results",
                    "path": "card.conclusion",
                    "value": "Conditional improvement",
                    "evidence_ids": ["result"],
                }
            ],
            "evidence": [snapshot["fragments"]["4"]],
        }
        result = evidence_row(row, projection, snapshot, "debate voting budget accuracy")
        first = result["evidence"][0]
        self.assertEqual(first["source_id"], "result")
        self.assertEqual(first["attribution"], "own_work")
        self.assertIn("Only when", " ".join(item["text"] for item in first["context"]))
        self.assertEqual(result["l1_fields"][0]["evidence_ids"], [first["evidence_id"]])
        prior = next(item for item in result["evidence"] if item["source_id"] == "prior")
        self.assertEqual(prior["attribution"], "related_work")
        summary = render_summary({"papers": [result]})
        self.assertIn(first["evidence_id"], summary)
        self.assertIn("Conditional improvement", summary)

    def test_context_summary_keeps_the_nearest_text_on_each_side(self):
        row = {"paper_id": "paper", "title": "Example", "revision": "sha256:" + "a" * 64}
        texts = (
            "Distant earlier paragraph",
            "A" * 300 + " nearest before",
            "Our findings improve accuracy.",
            "nearest after " + "B" * 300,
            "Distant later paragraph",
        )
        projection = {
            "fields": [
                {
                    "group": "results",
                    "path": "card.conclusion",
                    "value": "Improved accuracy",
                    "evidence_ids": ["passage-2"],
                }
            ]
        }
        snapshot = {
            "fragments": {
                str(index): {"fragment_id": f"passage-{index}", "text": text, "pages": [1]}
                for index, text in enumerate(texts)
            }
        }
        result = evidence_row(row, projection, snapshot, "accuracy")
        result["evidence"] = result["evidence"][:1]
        stored_context = deepcopy(result["evidence"][0]["context"])
        for language, before, after in (("en", "Before", "After"), ("zh", "前文", "后文")):
            with self.subTest(language=language):
                summary = render_summary({"papers": [result], "language": language})
                self.assertIn(f"{before}: …", summary)
                self.assertIn(f"nearest before / {after}: nearest after", summary)
                self.assertNotIn("Distant", summary)
        self.assertEqual(result["evidence"][0]["context"], stored_context)

    def test_sentence_citation_resolves_only_to_its_paper_revision(self):
        row = {"paper_id": "paper", "title": "Example", "revision": "sha256:" + "a" * 64}
        result = evidence_row(
            row,
            {},
            {
                "fragments": {
                    "1": {
                        "fragment_id": "result",
                        "text": "Our results improve accuracy.",
                        "pages": [5],
                    }
                }
            },
            "accuracy",
        )
        evidence_id = result["evidence"][0]["evidence_id"]
        rendered = render_references(f"Finding [@1:{evidence_id}].", {1: result}, "en")
        self.assertIn(f"[1](#{evidence_id})", rendered)
        self.assertIn(f'<a id="{evidence_id}"></a>', rendered)
        self.assertNotIn("[@", rendered)
        with self.assertRaisesRegex(ValueError, "evidence"):
            render_references("Wrong [@1:e_missing].", {1: result}, "en")
        with self.assertRaisesRegex(ValueError, "sentence"):
            render_references("Unbound claim [1].", {1: result}, "en")

    def test_l1_note_without_original_support_is_explicit_and_not_citable(self):
        row = {"paper_id": "paper", "title": "Example", "revision": "sha256:" + "a" * 64}
        result = evidence_row(
            row,
            {
                "fields": [
                    {
                        "group": "results",
                        "path": "card.conclusion",
                        "value": "An AI conclusion",
                        "evidence_ids": ["missing"],
                    }
                ]
            },
            {},
            "question",
        )
        self.assertEqual(result["status"], "unreadable")
        self.assertEqual(result["l1_fields"][0]["evidence_ids"], [])
        self.assertEqual(result["l1_fields"][0]["unresolved_source_ids"], ["missing"])
        validate_paper(result)

    def test_attribution_is_not_inferred_from_l1_result_field_alone(self):
        row = {"paper_id": "paper", "title": "Example", "revision": "sha256:" + "a" * 64}
        fragment = {"fragment_id": "ambiguous", "text": "The accuracy was better.", "pages": [2]}
        result = evidence_row(
            row,
            {
                "fields": [
                    {
                        "group": "results",
                        "path": "card.conclusion",
                        "value": "Improvement",
                        "evidence_ids": ["ambiguous"],
                    }
                ]
            },
            {"fragments": {"1": fragment}},
            "accuracy",
        )
        self.assertEqual(result["evidence"][0]["attribution"], "unresolved")
        changed = deepcopy(result)
        changed["revision"] = "sha256:" + "b" * 64
        with self.assertRaisesRegex(ValueError, "revision"):
            validate_paper(changed)

    def test_archived_evidence_renders_a_local_target_in_final_report(self):
        row = {"paper_id": "paper", "title": "Example", "revision": "sha256:" + "a" * 64}
        result = evidence_row(
            row,
            {},
            {
                "fragments": {
                    "1": {
                        "fragment_id": "original",
                        "text": "Our results improve accuracy.",
                        "pages": [5],
                    }
                }
            },
            "accuracy",
        )
        result["summary_path"] = "iterations/round-001/paper_summary.md"
        source_id = result["evidence"][0]["evidence_id"]
        body = f"Finding [@1:{source_id}]."
        rendered = render_references(body, {1: result}, "en")
        self.assertIn(f"[1](#{source_id})", rendered)
        self.assertIn(f'<a id="{source_id}"></a>', rendered)

    def test_generated_evidence_index_is_idempotent_and_keeps_alerts_last(self):
        row = {"paper_id": "paper", "title": "Example", "revision": "sha256:" + "a" * 64}
        result = evidence_row(
            row,
            {},
            {
                "fragments": {
                    "1": {
                        "fragment_id": "original",
                        "text": "Our results improve accuracy.",
                        "pages": [5],
                    }
                }
            },
            "accuracy",
        )
        source_id = result["evidence"][0]["evidence_id"]
        body = (
            f"Finding [@1:{source_id}]. Reminder [A1].\n\n"
            "## Highly relevant papers without full text (abstract-level alerts)\n\n"
            "[A1] Other paper. Evidence level: abstract; full text not read."
        )
        rendered = render_references(body, {1: result}, "en")
        self.assertLess(
            rendered.index("## Cited original evidence"), rendered.index("## Highly relevant")
        )
        regenerated = render_references(rendered.split("\n\n## References")[0], {1: result}, "en")
        self.assertEqual(rendered, regenerated)

    def test_context_does_not_cross_discontinuous_source_regions(self):
        row = {"paper_id": "paper", "title": "Example", "revision": "sha256:" + "a" * 64}
        result = evidence_row(
            row,
            {},
            {
                "fragments": {
                    "1": {"text": "References unrelated material.", "pages": [2], "continuity": 1},
                    "2": {"text": "Our results improve accuracy.", "pages": [2], "continuity": 2},
                }
            },
            "accuracy",
        )
        self.assertEqual(result["evidence"][0]["context"], [])

    def test_reuses_original_snapshot_without_claiming_complete_reading(self):
        row = {"paper_id": "paper", "title": "Example", "file_path": "downloads/paper.pdf"}
        snapshot = {
            "fragments": {
                "1": {"text": "Unrelated introduction.", "pages": [1]},
                "2": {"text": "Voting achieved 82% accuracy.", "pages": [3]},
            }
        }
        result = evidence_row(row, {}, snapshot, "voting accuracy")
        self.assertEqual(result["status"], "readable")
        self.assertEqual(result["evidence"][0]["pages"], [3])
        self.assertIn("82%", result["evidence"][0]["text"])
        self.assertEqual(result["coverage"], "selected_excerpts")
        self.assertIn("82%", render_summary({"papers": [result]}))

    def test_no_text_keeps_explicit_gap(self):
        row = {"paper_id": "paper", "title": "Example", "file_path": "downloads/paper.pdf"}
        result = evidence_row(row, {}, {}, "voting")
        self.assertEqual(result["status"], "unreadable")
        self.assertTrue(result["reason"])
        self.assertFalse(result["evidence"])

    def test_references_generated_only_for_cited_paper_revision(self):
        before = {"paper_id": "paper", "title": "First", "revision": "before", "status": "readable"}
        after = {**before, "revision": "after", "title": "Second"}
        catalog = citation_catalog([{"papers": [before]}, {"papers": [after, after]}])
        self.assertEqual(
            render_references("Comparison [2].", catalog, "en"),
            "Comparison [2].\n\n## References\n\n[2] Second\n",
        )
        with self.assertRaisesRegex(ValueError, "outside the evidence catalog"):
            render_references("Unsupported [3].", catalog, "en")
