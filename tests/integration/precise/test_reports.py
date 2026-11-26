"""Deterministic report naming contracts; not real product acceptance."""

import io
import json
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from hashlib import sha256
from pathlib import Path
from unittest import mock

import finalize
import run_state
import stage
from audit import extract_pages, inspect_sources
from evidence import evidence_row
from io_utils import atomic_write_json, read_json
from reading import OUTCOME_FILE, SUMMARY_FILE, validate_targeted_checks

from apps.serve.tests.contract_comprehension import QUOTE, document

SEARCH_REPORT = "search_report.md"
READ_REPORT = "read_report.md"
LEGACY_REPORT = "report.md"
INVALID_MANIFESTS = (
    ([], "download manifest must be a JSON object"),
    (None, "download manifest must be a JSON object"),
    ("invalid", "download manifest must be a JSON object"),
    ({}, "download manifest papers must be an array"),
    ({"papers": None}, "download manifest papers must be an array"),
    ({"papers": {}}, "download manifest papers must be an array"),
    ({"papers": [None]}, "papers[0] must be a JSON object"),
    ({"papers": [{"status": "downloaded"}, None]}, "papers[1] must be a JSON object"),
    ({"papers": [{"status": []}]}, "papers[0].status must be a non-empty string"),
)


class ReportNamingTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.run = run_state.initialize_run(self.root, "Find relevant papers")
        state = run_state.read_state(self.run)
        state["search_round"] = 1
        state["status"] = "DOWNLOADING_OPEN"
        state["paths"]["selection"] = "selection.json"
        run_state.write_state(self.run, state)
        atomic_write_json(self.run / "selection.json", {})
        atomic_write_json(
            self.run / "downloads/manifest.json",
            {
                "schema_version": "1.0",
                "run_id": self.run.name,
                "generated_at": state["created_at"],
                "is_placeholder": False,
                "papers": [],
                "summary": dict.fromkeys(
                    ("selected", "downloaded", "action_required", "failed", "skipped"), 0
                ),
                "warnings": [],
            },
        )

    def test_search_finalizer_defaults_to_search_report(self):
        output = self.root / "metadata.json"
        argv = [
            "finalize.py",
            "--input",
            str(self.root / "request.json"),
            "--work-dir",
            str(self.root),
            "--output",
            str(output),
        ]
        with (
            mock.patch.object(sys, "argv", argv),
            mock.patch.object(finalize, "read_json", return_value={}),
            mock.patch.object(finalize, "finalize_search") as finish,
            redirect_stdout(io.StringIO()),
        ):
            self.assertEqual(finalize.main(), 0)
        self.assertEqual(finish.call_args.kwargs["report_path"], self.root / SEARCH_REPORT)

    def test_cli_invalid_manifest_returns_structured_error(self):
        state = run_state.read_state(self.run)
        state["status"] = "REPORT_REVIEW_PENDING"
        run_state.write_state(self.run, state)
        for command in ("download", "status"):
            for manifest, reason in INVALID_MANIFESTS:
                with self.subTest(command=command, manifest=manifest):
                    atomic_write_json(self.run / "downloads/manifest.json", manifest)
                    result = subprocess.run(
                        [sys.executable, stage.__file__, command, "--run-dir", str(self.run)],
                        capture_output=True,
                        text=True,
                        check=False,
                    )
                    self.assertEqual(result.returncode, 2, result.stderr)
                    self.assertEqual(result.stderr, "")
                    self.assertEqual(
                        json.loads(result.stdout), {"status": "blocked", "reason": reason}
                    )

    def test_invalid_manifest_does_not_replace_original_download_error(self):
        for manifest, _reason in INVALID_MANIFESTS:
            with self.subTest(manifest=manifest):
                atomic_write_json(self.run / "downloads/manifest.json", manifest)
                output = io.StringIO()
                with (
                    mock.patch.object(
                        sys, "argv", ["stage.py", "download", "--run-dir", str(self.run)]
                    ),
                    mock.patch.object(
                        stage, "download", side_effect=ValueError("original failure")
                    ),
                    redirect_stdout(output),
                ):
                    self.assertEqual(stage.main(), 2)
                self.assertEqual(
                    json.loads(output.getvalue()),
                    {"status": "blocked", "reason": "original failure"},
                )

    def test_status_names_invalid_download_action_fields(self):
        for field in ("paper_id", "title", "action_url"):
            with self.subTest(field=field):
                paper = {
                    "status": "failed",
                    "paper_id": "paper",
                    "title": "Paper",
                    "action_url": "https://example.com/paper",
                }
                if field == "action_url":
                    paper[field] = []
                else:
                    del paper[field]
                atomic_write_json(self.run / "downloads/manifest.json", {"papers": [paper]})
                with self.assertRaisesRegex(ValueError, rf"papers\[0\]\.{field}"):
                    stage.stats(self.run)

    def test_non_download_commands_do_not_request_admission_for_existing_successes(self):
        manifest_path = self.run / "downloads/manifest.json"
        manifest = read_json(manifest_path)
        manifest["papers"] = [{"paper_id": "p1", "status": "downloaded"}]
        atomic_write_json(manifest_path, manifest)
        for command in ("status", "reading", "report", "cancel", "resume"):
            with self.subTest(command=command):
                result = stage.with_task_activation({"command": command}, self.run)
                self.assertIn("task_activation", result)
                self.assertNotIn("download_admission", result)
                self.assertNotIn("download_admission_hint", result)

    def test_cli_download_does_not_request_library_admission(self):
        manifest_path = self.run / "downloads/manifest.json"
        manifest = read_json(manifest_path)
        manifest["papers"] = [{"paper_id": "p1", "status": "downloaded"}]
        atomic_write_json(manifest_path, manifest)
        for command in ("status", "download"):
            with self.subTest(command=command):
                output = io.StringIO()
                with (
                    mock.patch.object(
                        sys, "argv", ["stage.py", command, "--run-dir", str(self.run)]
                    ),
                    mock.patch.object(stage, "stats", return_value={}),
                    mock.patch.object(stage, "download", return_value={}),
                    redirect_stdout(output),
                ):
                    self.assertEqual(stage.main(), 0)
                self.assertNotIn('"download_admission"', output.getvalue())
                self.assertNotIn('"fulltext_delivery"', output.getvalue())

    def test_download_error_preserves_original_error(self):
        manifest_path = self.run / "downloads/manifest.json"
        manifest = read_json(manifest_path)
        manifest["papers"] = [{"paper_id": "p1", "status": "downloaded"}]
        atomic_write_json(manifest_path, manifest)
        output = io.StringIO()
        with (
            mock.patch.object(sys, "argv", ["stage.py", "download", "--run-dir", str(self.run)]),
            mock.patch.object(stage, "download", side_effect=ValueError("browser cleanup failed")),
            redirect_stdout(output),
        ):
            self.assertEqual(stage.main(), 2)
        self.assertNotIn('"download_admission"', output.getvalue())
        self.assertIn('"status": "blocked"', output.getvalue())
        self.assertIn("browser cleanup failed", output.getvalue())

    def test_download_error_without_success_has_no_admission(self):
        output = io.StringIO()
        with (
            mock.patch.object(sys, "argv", ["stage.py", "download", "--run-dir", str(self.run)]),
            mock.patch.object(stage, "download", side_effect=OSError("browser setup failed")),
            redirect_stdout(output),
        ):
            self.assertEqual(stage.main(), 2)
        self.assertNotIn('"download_admission"', output.getvalue())

    def test_non_download_error_never_requests_admission(self):
        manifest = read_json(self.run / "downloads/manifest.json")
        manifest["papers"] = [{"paper_id": "p1", "status": "downloaded"}]
        atomic_write_json(self.run / "downloads/manifest.json", manifest)
        output = io.StringIO()
        with (
            mock.patch.object(sys, "argv", ["stage.py", "status", "--run-dir", str(self.run)]),
            mock.patch.object(stage, "stats", side_effect=ValueError("status unavailable")),
            redirect_stdout(output),
        ):
            self.assertEqual(stage.main(), 2)
        self.assertNotIn('"download_admission"', output.getvalue())

    def test_download_error_with_invalid_manifest_preserves_original_error(self):
        (self.run / "downloads/manifest.json").write_text("invalid JSON", encoding="utf-8")
        output = io.StringIO()
        with (
            mock.patch.object(sys, "argv", ["stage.py", "download", "--run-dir", str(self.run)]),
            mock.patch.object(stage, "download", side_effect=ValueError("original failure")),
            redirect_stdout(output),
        ):
            self.assertEqual(stage.main(), 2)
        self.assertIn("original failure", output.getvalue())
        self.assertNotIn('"download_admission"', output.getvalue())

    def test_zero_fulltext_reading_renders_summary_from_empty_outcome(self):
        result = stage.prepare_reading(self.run, "user_explicit")
        self.assertEqual(result["artifacts"]["report"], OUTCOME_FILE)
        self.assertIn("No verified full text", (self.run / SUMMARY_FILE).read_text())
        self.assertFalse((self.run / READ_REPORT).exists())
        self.assertFalse((self.run / LEGACY_REPORT).exists())
        stage.validate_reading(self.run)

    def local_manifest(self, payload=b"%PDF-1.4 local test"):
        (self.run / "paper.pdf").write_bytes(payload)
        manifest = read_json(self.run / "downloads/manifest.json")
        manifest["papers"] = [
            {
                "paper_id": "paper",
                "title": "Paper",
                "access_type": "open",
                "status": "downloaded",
                "storage": "run",
                "ref": None,
                "revision": "sha256:" + sha256(payload).hexdigest(),
                "file_path": "paper.pdf",
                "verified_exists": True,
                "message": "acquired",
            }
        ]
        atomic_write_json(self.run / "downloads/manifest.json", manifest)
        atomic_write_json(self.run / "intent.json", {})
        return manifest

    def context_reading(self):
        manifest = self.local_manifest(document())
        handoff = stage.prepare_reading(self.run, "user_explicit")
        row = {
            key: manifest["papers"][0][key]
            for key in ("paper_id", "title", "file_path", "revision", "storage")
        }
        paper = evidence_row(
            {**row, "l1_status": "ready"},
            {},
            {
                "fragments": {
                    "1": {"fragment_id": "original", "text": QUOTE, "pages": [1]},
                    "2": {
                        "fragment_id": "qualifier",
                        "text": "Only the evaluated setting supports this claim.",
                        "pages": [1],
                    },
                }
            },
            "accuracy",
        )
        outcome = {
            "schema_version": "1.0",
            "evidence_mode": "structured",
            "language": "en",
            "run_id": self.run.name,
            "search_round": 1,
            "manifest_sha256": stage.digest(self.run / "downloads/manifest.json"),
            "papers": [paper],
        }
        atomic_write_json(self.run / OUTCOME_FILE, outcome)
        stage.complete(self.run, "reading", handoff["token"])
        return paper

    def test_key_claim_requires_recorded_original_evidence_check(self):
        paper = self.context_reading()
        report = stage.prepare_report(self.run, "user_explicit")
        evidence_id = paper["evidence"][0]["evidence_id"]
        output = self.run / "final_report.md"
        output.write_text(f"## Direct answer\n\nThe method improves accuracy [@1:{evidence_id}!].")
        with self.assertRaisesRegex(ValueError, "targeted same-PDF"):
            stage.complete(self.run, "final-report", report["token"])
        result = inspect_sources(self.run, report["token"], [f"1:{evidence_id}"])
        self.assertIn(QUOTE, result["sources"][0]["original"]["text"])
        stage.complete(self.run, "final-report", report["token"])
        self.assertIn(f"[1](#{evidence_id})", output.read_text())
        self.assertIn(f'id="{evidence_id}"', (self.run / SUMMARY_FILE).read_text())
        self.assertEqual(run_state.read_state(self.run)["status"], "COMPLETED")

    def test_background_citation_does_not_require_inspection_in_any_section_layout(self):
        paper = self.context_reading()
        report = stage.prepare_report(self.run, "user_explicit")
        evidence_id = paper["evidence"][0]["evidence_id"]
        for prefix in ("", "## Direct answer\n\n", "## Direct answer\n\n## Background\n\n"):
            with self.subTest(prefix=prefix):
                body = f"{prefix}Background on the method [@1:{evidence_id}]."
                validate_targeted_checks(body, {1: paper}, {})
        output = self.run / "final_report.md"
        output.write_text(body)
        stage.complete(self.run, "final-report", report["token"])
        self.assertIn(f"[1](#{evidence_id})", output.read_text())

    def test_key_claim_outside_opening_still_requires_inspection(self):
        paper = self.context_reading()
        report = stage.prepare_report(self.run, "user_explicit")
        evidence_id = paper["evidence"][0]["evidence_id"]
        output = self.run / "final_report.md"
        output.write_text(
            f"## Direct answer\n\nBackground [@1:{evidence_id}].\n\n"
            f"## Comparison\n\nThe method improves accuracy [@1:{evidence_id}!]."
        )
        with self.assertRaisesRegex(ValueError, "targeted same-PDF"):
            stage.complete(self.run, "final-report", report["token"])

    def test_key_claim_requires_inspection_without_section_headings(self):
        paper = self.context_reading()
        evidence_id = paper["evidence"][0]["evidence_id"]
        with self.assertRaisesRegex(ValueError, "targeted same-PDF"):
            validate_targeted_checks(f"Key result [@1:{evidence_id}!].", {1: paper}, {})

    def test_inspection_reuses_recorded_context_without_pdf_extraction(self):
        paper = self.context_reading()
        report = stage.prepare_report(self.run, "user_explicit")
        evidence_id = paper["evidence"][0]["evidence_id"]
        with (
            mock.patch("audit.PdfReader", side_effect=AssertionError("must reuse evidence")),
            mock.patch("audit.read_scoped_file", side_effect=AssertionError("no PDF reread")),
        ):
            result = inspect_sources(self.run, report["token"], [f"1:{evidence_id}"] * 2)
        self.assertEqual(len(result["sources"]), 1)
        source = result["sources"][0]
        self.assertEqual(source["inspection_mode"], "recorded_original")
        self.assertIn(QUOTE, source["original"]["text"])
        self.assertTrue(source["original"]["context"])
        self.assertEqual(source["original"]["context"], paper["evidence"][0]["context"])
        self.assertEqual(source["pages"], [])
        receipt = read_json(self.run / "stage-lease.json")["evidence_checks"][evidence_id]
        self.assertEqual(receipt["inspection_mode"], "recorded_original")
        self.assertFalse(receipt["semantic_verification"])

    def test_pdf_pages_are_only_extracted_when_explicitly_requested(self):
        paper = self.context_reading()
        report = stage.prepare_report(self.run, "user_explicit")
        evidence_id = paper["evidence"][0]["evidence_id"]
        result = inspect_sources(self.run, report["token"], [f"1:{evidence_id}"], pdf_pages=True)
        self.assertEqual(result["sources"][0]["inspection_mode"], "pdf_pages")
        self.assertIn(QUOTE, result["sources"][0]["pages"][0]["text"])

    def test_targeted_check_refuses_changed_pdf(self):
        paper = self.context_reading()
        report = stage.prepare_report(self.run, "user_explicit")
        (self.run / "paper.pdf").write_bytes(document() + b"changed")
        with self.assertRaisesRegex(ValueError, "input changed"):
            inspect_sources(self.run, report["token"], [f"1:{paper['evidence'][0]['evidence_id']}"])

    def test_managed_targeted_check_passes_cancellation_to_evidence_lookup(self):
        managed = {
            "paper_id": "managed-paper",
            "revision": "sha256:" + "a" * 64,
            "storage": "managed",
            "language": "en",
        }
        with (
            mock.patch(
                "audit.activation_request", return_value={"request": {"workspace": "research/run"}}
            ),
            mock.patch(
                "audit.evidence_asset",
                autospec=True,
                return_value={"source_snapshot": {"fragments": {}}},
            ) as lookup,
        ):
            pages = extract_pages(self.run, managed, {"pages": [1]}, {}, {})
        self.assertEqual(pages[0]["page"], 1)
        self.assertTrue(callable(lookup.call_args.kwargs["check_cancelled"]))

    def test_versioned_evidence_requires_ready_assets_and_complete_coverage_shape(self):
        paper = self.context_reading()
        outcome = read_json(self.run / OUTCOME_FILE)
        for change in (
            {"l1_status": "fallback"},
            {"parse_coverage": {}},
            {"parse_coverage": {"total_pages": -1, "complete": True, "unavailable_pages": []}},
        ):
            with self.subTest(change=change), self.assertRaises(ValueError):
                run_state.validate_reading_outcome({**outcome, "papers": [{**paper, **change}]})

    def test_local_paid_handoff_and_completion(self):
        manifest = self.local_manifest()
        handoff = stage.prepare_reading(self.run, "user_explicit")
        self.assertEqual(handoff["inputs"]["batch_argv"][0], sys.executable)
        self.assertNotIn("extract_command", handoff["inputs"])
        outcome = {
            "schema_version": "1.0",
            "evidence_mode": "structured",
            "language": "en",
            "run_id": self.run.name,
            "search_round": 1,
            "manifest_sha256": stage.digest(self.run / "downloads/manifest.json"),
            "papers": [
                {
                    "paper_id": "paper",
                    "title": "Paper",
                    "file_path": "paper.pdf",
                    "revision": manifest["papers"][0]["revision"],
                    "status": "readable",
                    "reason": None,
                    "coverage": "selected_excerpts",
                    "l1_status": "ready",
                    "evidence": [
                        {
                            "pages": [3],
                            "text": "Test evidence",
                            "truncated": False,
                            "l1_mapped": True,
                        }
                    ],
                }
            ],
        }
        atomic_write_json(self.run / "reading-outcome.json", outcome)
        (self.run / "cache.txt").write_text("Unrelated text")
        outcome["papers"][0]["file_path"] = "cache.txt"
        atomic_write_json(self.run / "reading-outcome.json", outcome)
        with self.assertRaisesRegex(ValueError, "manifest identity"):
            stage.validate_reading(self.run)
        outcome["papers"][0]["file_path"] = "paper.pdf"
        atomic_write_json(self.run / "reading-outcome.json", outcome)
        stage.complete(self.run, "reading", handoff["token"])
        self.assertEqual(run_state.read_state(self.run)["status"], "REPORT_REVIEW_PENDING")
        self.assertFalse((self.run / READ_REPORT).exists())
        self.assertIn("p. 3", (self.run / SUMMARY_FILE).read_text())
        report = stage.prepare_report(self.run, "user_explicit")
        self.assertEqual(report["inputs"]["citation_catalog"][1]["title"], "Paper")
        (self.run / "final_report.md").write_text("The source supports the finding [1].")
        stage.complete(self.run, "final-report", report["token"])
        self.assertIn("## References\n\n[1] Paper", (self.run / "final_report.md").read_text())

    def test_missing_local_copy_blocks_instead_of_unreadable_batch(self):
        self.local_manifest()
        (self.run / "paper.pdf").unlink()
        with self.assertRaisesRegex(ValueError, "verified download or managed reference"):
            stage.prepare_reading(self.run, "user_explicit")
        self.assertFalse((self.run / "reading-outcome.json").exists())
        self.assertEqual(run_state.read_state(self.run)["status"], "DOWNLOADING_OPEN")

    def test_legacy_managed_reading_can_finish_without_migrating_evidence(self):
        manifest = self.local_manifest()
        managed = manifest["papers"][0]
        managed.update(storage="managed", ref="paper:paper", file_path=None)
        manifest_path = self.run / "downloads/manifest.json"
        atomic_write_json(manifest_path, manifest)
        handoff = stage.prepare_reading(self.run, "user_explicit")
        evidence_path = "work-reading/paper.txt"
        (self.run / evidence_path).write_text(QUOTE, encoding="utf-8")
        outcome = {
            "schema_version": "1.0",
            "run_id": self.run.name,
            "search_round": 1,
            "manifest_sha256": stage.digest(manifest_path),
            "papers": [
                {
                    "paper_id": "paper",
                    "file_path": evidence_path,
                    "storage": "managed",
                    "revision": managed["revision"],
                    "status": "readable",
                    "reason": None,
                }
            ],
        }
        atomic_write_json(self.run / OUTCOME_FILE, outcome)
        (self.run / READ_REPORT).write_text("Evidence coverage.", encoding="utf-8")
        (self.run / SUMMARY_FILE).write_text(
            "Interaction summary: A finding.\nQuery-specific evidence: [1].", encoding="utf-8"
        )
        stage.complete(self.run, "reading", handoff["token"])
        report = stage.prepare_report(self.run, "user_explicit")
        (self.run / "final_report.md").write_text(
            "Evidence supports the finding [1].\n\n## References\n\n[1] Paper\n",
            encoding="utf-8",
        )
        stage.complete(self.run, "final-report", report["token"])
        self.assertEqual(run_state.read_state(self.run)["status"], "COMPLETED")
        self.assertEqual(read_json(self.run / OUTCOME_FILE), outcome)

    def test_resume_recreates_single_batch_command(self):
        self.local_manifest()
        handoff = stage.prepare_reading(self.run, "user_explicit")
        resume = stage.resume_stage(self.run, handoff["token"])
        self.assertEqual(handoff["inputs"]["batch_argv"], resume["inputs"]["batch_argv"])

    def test_refinement_archives_one_structured_evidence_record(self):
        stage.prepare_reading(self.run, "user_explicit")
        review_path = run_state.record_report_review(
            self.run, "refine", feedback="Try a narrower query", decision_source="user_explicit"
        )
        review = read_json(review_path)
        self.assertEqual(review["report_path"], OUTCOME_FILE)
        self.assertEqual(
            review["archived_artifacts"]["report"], f"iterations/round-001/{OUTCOME_FILE}"
        )
        self.assertEqual(
            review["archived_artifacts"]["report"], review["archived_artifacts"]["reading_outcome"]
        )
        self.assertTrue((review_path.parent / OUTCOME_FILE).is_file())
        self.assertFalse((review_path.parent / READ_REPORT).exists())
        self.assertFalse((review_path.parent / LEGACY_REPORT).exists())

    def test_archived_evidence_must_match_the_frozen_paper(self):
        self.context_reading()
        state = run_state.read_state(self.run)
        record = run_state.record_report_review(
            self.run, "refine", feedback="Another query", decision_source="user_explicit"
        )
        archived = read_json(record)["archived_artifacts"]
        outcome = read_json(self.run / archived["reading_outcome"])
        atomic_write_json(self.run / OUTCOME_FILE, outcome)
        outcome["papers"][0]["title"] = "Different paper"
        atomic_write_json(self.run / archived["reading_outcome"], outcome)
        with self.assertRaisesRegex(ValueError, "manifest identity"):
            run_state.report_catalog(self.run, state)

    def test_archived_outcome_names_round_with_missing_manifest_path(self):
        self.context_reading()
        state = run_state.read_state(self.run)
        record = run_state.record_report_review(
            self.run, "refine", feedback="Another query", decision_source="user_explicit"
        )
        review = read_json(record)
        archived = review["archived_artifacts"]
        atomic_write_json(self.run / OUTCOME_FILE, read_json(self.run / archived["reading_outcome"]))
        for omitted in (False, True):
            with self.subTest(omitted=omitted):
                if omitted:
                    del archived["download_manifest"]
                else:
                    archived["download_manifest"] = None
                atomic_write_json(record, review)
                with self.assertRaisesRegex(ValueError, "round 1 requires a download manifest path"):
                    run_state.report_catalog(self.run, state)
        del archived["reading_outcome"]
        atomic_write_json(record, review)
        self.assertEqual(run_state.report_catalog(self.run, state)[2], [str(self.run / OUTCOME_FILE)])
