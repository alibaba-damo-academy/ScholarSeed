"""Verify the standard metadata artifact through the normal export path."""
from contextlib import redirect_stderr, redirect_stdout
import csv
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import delivery
import finalize
import state


class MetadataExportTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.session = directory.name
        state.init_state(self.session, "Panel tracking", time_budget_minutes=5)

    def test_finalize_rejects_stop_details_without_a_stop_reason(self):
        for flag in ("--discovery-reason", "--review-reason", "--gaps"):
            with self.subTest(flag=flag):
                stderr = io.StringIO()
                with (patch.object(sys, "argv", ["finalize.py", "--session", self.session, flag, ""]),
                      patch.object(finalize, "export_snapshot", return_value={}) as export,
                      redirect_stdout(io.StringIO()), redirect_stderr(stderr),
                      self.assertRaises(SystemExit) as raised):
                    finalize.main()
                self.assertEqual(raised.exception.code, 2)
                self.assertIn(f"{flag} requires --stop-reason", stderr.getvalue())
                export.assert_not_called()

    def test_export_receipt_counts_evidence_blocks_bound_to_the_snapshot(self):
        saved = state.add_papers(self.session, [{"title": "Fixture paper", "doi": "10.1234/evidence"}])
        paper_id, = saved["paper_ids"]
        def mark(value):
            paper = value["pool"][paper_id]
            value["jev_evidence_blocks"] = {paper_id: {"evidence_revision": paper["evidence_revision"]}}
        state.mutate(self.session, mark)
        receipt = finalize.export_snapshot(self.session)
        self.assertEqual(receipt["pending"]["scoring_at_snapshot"]["jev_evidence_blocked_count"], 1)
        self.assertEqual(finalize.read_latest(self.session)["pending"]["scoring_at_snapshot"]["jev_evidence_blocked_count"], 1)

    def test_export_json_rejects_nonfinite_values(self):
        self.assertEqual(finalize._load_export_json('{"score":87.5}'), {"score": 87.5})
        for number in ("NaN", "Infinity", "-Infinity", "1e10000"):
            with self.subTest(number=number), self.assertRaisesRegex(ValueError, "finite"):
                finalize._load_export_json('{"score":' + number + "}")

    def test_summary_array_inputs_are_validated_before_state_writes(self):
        initial = state.read_state(self.session)
        with self.assertRaisesRegex(ValueError, "subtopics must be"):
            state.record_round(self.session, {
                "subtopics": "Methods",
                "papers": [{"title": "A normally admissible candidate"}],
            })
        self.assertEqual(state.read_state(self.session), initial)
        with self.assertRaisesRegex(ValueError, "gaps must be"):
            state.stop_run(self.session, reason="user_stop", gaps="More data needed")
        self.assertEqual(state.read_state(self.session), initial)

        state.record_round(self.session, {"subtopics": ["Methods"]})
        state.stop_run(self.session, reason="user_stop", gaps=["More data needed"])
        receipt = finalize.export_snapshot(self.session)
        summary = json.loads(Path(receipt["artifacts"]["metadata.json"]).read_bytes())["search_summary"]
        self.assertEqual(summary["subtopics"], ["Methods"])
        self.assertEqual(summary["unresolved_gaps"], ["More data needed"])

    def test_current_summary_normalizes_legacy_fields_without_changing_v5(self):
        def legacy_state(value):
            value.update(subtopics="Methods", coverage_gaps="More data needed")

        state.mutate(self.session, legacy_state)
        with patch.object(finalize, "RESULTS_SCHEMA", "agentic-search-mvp.results.v5"):
            older = finalize.export_snapshot(self.session)
        old_metadata = Path(older["artifacts"]["metadata.json"])
        old_bytes = old_metadata.read_bytes()
        self.assertEqual(json.loads(old_bytes)["search_summary"]["subtopics"], "Methods")
        self.assertEqual(finalize.read_latest(self.session)["export_id"], older["export_id"])

        current = finalize.export_snapshot(self.session)
        self.assertEqual(current["revision"], older["revision"])
        self.assertNotEqual(current["export_id"], older["export_id"])
        summary = json.loads(Path(current["artifacts"]["metadata.json"]).read_bytes())["search_summary"]
        self.assertEqual(summary["subtopics"], ["Methods"])
        self.assertEqual(summary["unresolved_gaps"], ["More data needed"])
        self.assertEqual(old_metadata.read_bytes(), old_bytes)

    def test_current_export_validates_article_aliases_and_preserves_v5(self):
        fixtures = (
            ("Sensor evaluation", "pmc:catalogue", "https://example.test/sensors",
             "https://example.test/sensors"),
            ("Panel feasibility", "pmid:catalogue", "https://example.test/panels",
             "https://example.test/panels"),
            ("Randomized comparisons", "pmc:PMC1234567", "https://example.test/comparisons",
             "https://pmc.ncbi.nlm.nih.gov/articles/PMC1234567/"),
            ("Control decoders", "pmid:12345678", "https://example.test/decoders",
             "https://pubmed.ncbi.nlm.nih.gov/12345678/"),
        )
        state.add_papers(self.session, [{"title": title, "url": source_url, "aliases": [alias]}
                                        for title, alias, source_url, _ in fixtures])

        def judge(value):
            for paper in value["pool"].values():
                if paper["title"] == "Sensor evaluation":
                    paper["observations"].append({
                        "provenance": {"source": "openalex"},
                        "record": {"title": paper["title"], "aliases": ["pmc:catalogue"],
                                   "identity_locations": ["https://europepmc.org/article/PMC/PMC2345678"]},
                    })
                paper.update(
                    status="relevant", relevance_score=90, reason="Reports a relevant experiment.",
                    evidence_level="abstract", needs_fulltext=False,
                    condition_evidence=[{"condition_id": condition["id"], "verdict": "support",
                                         "source": "abstract", "evidence": "Reports an experiment."}
                                        for condition in value["scope"]["conditions"]],
                )

        state.mutate(self.session, judge)
        with patch.object(finalize, "RESULTS_SCHEMA", "agentic-search-mvp.results.v5"):
            older = finalize.export_snapshot(self.session)
        old_artifacts = {name: Path(path).read_bytes() for name, path in older["artifacts"].items()}
        self.assertEqual(finalize.read_latest(self.session)["export_id"], older["export_id"])

        current = finalize.export_snapshot(self.session)
        metadata = json.loads(Path(current["artifacts"]["metadata.json"]).read_bytes())
        self.assertEqual({paper["title"]: paper["url"] for paper in metadata["papers"]},
                         {title: canonical for title, _, _, canonical in fixtures})
        self.assertEqual(finalize.read_latest(self.session)["export_id"], current["export_id"])
        self.assertEqual({name: Path(path).read_bytes() for name, path in older["artifacts"].items()},
                         old_artifacts)

    def test_v4_export_keeps_its_original_pmc_identity(self):
        url = "https://europepmc.org/article/PMC/PMC1234567"
        saved = state.add_papers(self.session, [{"title": "Fixture paper", "url": url}])
        paper_id, = saved["paper_ids"]
        def judge(value):
            value["pool"][paper_id].update(
                status="relevant", relevance_score=90, reason="Reports a relevant experiment.",
                evidence_level="abstract", needs_fulltext=False,
                condition_evidence=[{"condition_id": "c1", "verdict": "support",
                                     "source": "abstract", "evidence": "Reports an experiment."}],
            )
        state.mutate(self.session, judge)
        root = Path(self.session) / "separate-compatibility-exports"
        old_schema = "agentic-search-mvp.results.v4"
        build = finalize.paper_list.build
        with patch.object(finalize, "RESULTS_SCHEMA", old_schema):
            old = finalize.export_snapshot(self.session, output_dir=root)
        old_manifest = Path(old["artifacts"]["manifest.json"])
        saved_bytes = old_manifest.read_bytes()
        with patch.object(finalize.paper_list, "build", wraps=build) as read_publication:
            recovered = finalize.read_latest(self.session, output_dir=root)
        read_publication.assert_called_once()
        self.assertIs(read_publication.call_args.kwargs["expanded_pmc"], False)
        self.assertEqual(recovered["results_schema"], old_schema)
        self.assertEqual(recovered["export_id"], old["export_id"])
        self.assertEqual(recovered["preview"][0]["url"], url)

        current = finalize.export_snapshot(self.session, output_dir=root)
        self.assertEqual(current["results_schema"], "agentic-search-mvp.results.v6")
        self.assertEqual(current["revision"], old["revision"])
        self.assertIn("pmc.ncbi.nlm.nih.gov/articles/PMC1234567", current["preview"][0]["url"])
        self.assertEqual(old_manifest.read_bytes(), saved_bytes)

    def test_delivery_publishes_the_ranked_confirmed_metadata(self):
        state.commit_batch(
            self.session, "metadata-fixture",
            [
                {"title": "Panel tracking analysis", "doi": "10.1234/tracking",
                 "authors": ["Jia Li"], "abstract": "摘要：本研究评估了追踪方法。",
                 "publication_date": "2024-05-16", "source": "paperhub", "source_id": "123",
                 "journal_name": "Tracking Research", "is_open_access": True},
                {"title": "An experiment on panels", "arxiv_id": "2501.12345",
                 "date": "2025-01-17T00:00:00Z", "date_kind": "first_submission", "source": "arxiv"},
                {"title": "Panel tracking feasibility", "doi": "10.1234/feasibility"},
                {"title": "Pending panel tracking", "doi": "10.1234/pending",
                 "abstract": "An unreviewed candidate."},
            ],
            provenance={"source": "paperhub", "query": "panel tracking"},
        )

        def judge(snapshot):
            scores = {"Panel tracking analysis": 87.5, "An experiment on panels": 50,
                      "Panel tracking feasibility": 49}
            for paper in snapshot["pool"].values():
                if paper["title"] in scores:
                    paper.update(
                        status="relevant", relevance_score=scores[paper["title"]],
                        reason="The paper reports a tracking experiment.", needs_fulltext=False,
                        evidence_level="abstract",
                        condition_evidence=[{"condition_id": condition["id"], "verdict": "support",
                                             "source": "abstract", "evidence": "Reports an experiment."}
                                            for condition in snapshot["scope"]["conditions"]],
                    )
        state.mutate(self.session, judge)

        receipt = delivery.finish(self.session, reason="user_stop")
        self.assertTrue(receipt["export_succeeded"], receipt.get("errors"))
        artifacts = receipt["artifacts"]
        metadata = json.loads(Path(artifacts["metadata.json"]).read_text(encoding="utf-8"))
        with open(artifacts["papers.csv"], encoding="utf-8", newline="") as stream:
            confirmed_rows = list(csv.DictReader(stream))
        papers = metadata["papers"]
        self.assertEqual(set(metadata), {"search_summary", "papers"})
        self.assertEqual(metadata["search_summary"]["selected_count"], 3)
        self.assertEqual(metadata["search_summary"]["pool_size"], 4)
        self.assertEqual(metadata["search_summary"]["total_queries"], 1)
        self.assertEqual(metadata["search_summary"]["stop_reason"], "user_stop")
        self.assertEqual([paper["paper_id"] for paper in papers], [row["paper_id"] for row in confirmed_rows])
        self.assertEqual([paper["relevance_score"] for paper in papers],
                         [float(row["relevance_score"]) for row in confirmed_rows])
        self.assertEqual([paper["relevance_score"] for paper in papers], [87.5, 50, 49])
        self.assertTrue(all("tier" not in paper for paper in papers))
        self.assertEqual(papers[0]["title"], "Panel tracking analysis")
        self.assertEqual(papers[0]["authors"], ["Jia Li"])
        self.assertEqual(papers[0]["year"], 2024)
        self.assertEqual(papers[0]["publication_date"], "2024-05-16")
        self.assertEqual(papers[0]["abstract"], "摘要：本研究评估了追踪方法。")
        self.assertEqual(papers[0]["paperhub_id"], "123")
        self.assertEqual(papers[0]["access"], "open")
        self.assertEqual(papers[1]["date"], "2025-01-17T00:00:00Z")
        self.assertEqual(papers[1]["publication_date"], "")
        self.assertEqual(papers[1]["abstract"], "")

    def test_legacy_recovery_and_same_revision_publication(self):
        legacy = finalize.export_snapshot(self.session)["artifacts"]
        manifest_path = Path(legacy["manifest.json"])
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["format_version"] = 2
        del manifest["files"]["metadata.json"]
        del manifest["paths"]["metadata.json"]
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
        Path(legacy["metadata.json"]).unlink()

        recovered = finalize.read_latest(self.session)
        self.assertEqual(recovered["artifacts"]["manifest.json"], str(manifest_path))
        self.assertNotIn("metadata.json", recovered["artifacts"])

        fresh = finalize.export_snapshot(self.session)
        self.assertEqual(fresh["revision"], recovered["revision"])
        self.assertEqual(fresh["publication_status"], "published")
        self.assertEqual(finalize.export_snapshot(self.session)["export_id"], fresh["export_id"])
        artifacts = fresh["artifacts"]
        metadata_path = Path(artifacts["metadata.json"])
        metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
        self.assertEqual(metadata["papers"], [])

        metadata["search_summary"]["selected_count"] = 1
        metadata_path.write_text(json.dumps(metadata), encoding="utf-8")
        fresh_manifest_path = Path(artifacts["manifest.json"])
        fresh_manifest = json.loads(fresh_manifest_path.read_text(encoding="utf-8"))
        fresh_manifest["files"]["metadata.json"] = hashlib.sha256(metadata_path.read_bytes()).hexdigest()
        fresh_manifest_path.write_text(json.dumps(fresh_manifest), encoding="utf-8")
        fallback = finalize.read_latest(self.session)
        self.assertEqual(fallback["export_id"], recovered["export_id"])


if __name__ == "__main__":
    unittest.main()
