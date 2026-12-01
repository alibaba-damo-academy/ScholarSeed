"""Offline tests of research presets, untimed work and explicit delivery."""
from contextlib import redirect_stderr, redirect_stdout
from concurrent.futures import ThreadPoolExecutor
import hashlib
from http.client import BadStatusLine
import inspect
import io
import json
import math
import os
from pathlib import Path
import subprocess
from threading import Barrier, Event
from types import SimpleNamespace
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import delivery
import doctor
import handoff
import jev_pipeline
import jev_scoring
import paperhub
import pipeline
import pool_inspect
import scheduler
import scoring
import scoring_view
import search_policy
import search_round
import state
import transport
import yield_stop
from settings import (
    BAILIAN_CREDENTIAL,
    BAILIAN_ENDPOINT,
    BAILIAN_MODEL_ENV,
    BAILIAN_WORKSPACE_ENV,
    DECISION_CREDENTIAL,
    DECISION_ENDPOINT,
    DECISION_MODEL,
    DECISION_SESSION_HEADER,
    JEV_CREDENTIAL,
    JEV_ENDPOINT,
    JEV_MODEL,
    PAPERHUB_ENDPOINT,
    SESSION_ENVIRONMENT_KEY,
)


PRODUCT_ENV = {DECISION_CREDENTIAL: "account-fixture"}


def fixture_jev_response(body, model):
    answers = {}
    for name, question in body["questions"].items():
        if question["type"] == "score":
            answers[name] = {"type": "score", "score": 4}
            continue
        question_name = name.split("_", 2)[2] if name.startswith("paper_") else name
        choices = question["criteria"]
        if question_name.startswith("condition_"):
            selected = "support"
        elif question_name.startswith("support_evidence_"):
            selected = next((key for key in choices if key != "no_evidence"), None)
        elif "no_evidence" in choices:
            selected = "no_evidence"
        else:
            selected = next(iter(choices), None)
        if selected not in choices:
            raise AssertionError(f"No fixture choice for {name}: {list(choices)!r}")
        answers[name] = {"type": "choice", "choice": selected}
    return io.BytesIO(json.dumps({"answers": answers, "model": model}).encode())


class ResearchModeTests(unittest.TestCase):
    def session(self, mode=None, **budget):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        state.init_state(directory.name, "Find fixture papers", mode=mode, **budget)
        return directory.name

    def test_source_permissions_are_an_unordered_context(self):
        session = self.session("quick")
        pipeline.enable(session, "gpt-6", "low", allowed_sources=["paperhub", "arxiv"])
        original = state.read_state(session)
        pipeline.enable(session, "gpt-6", "low", allowed_sources=["arxiv", "paperhub", "arxiv"])
        current = state.read_state(session)
        self.assertEqual(original["pipeline"]["initial_context_id"], current["pipeline"]["initial_context_id"])
        self.assertEqual(original["revision"], current["revision"])

    def test_concurrent_identical_pipeline_enable_only_prepares_once(self):
        session = self.session("quick")
        original = state.read_state(session)
        real_snapshot = pipeline._snapshot
        both_initial = Barrier(2)
        def snapshot(directory):
            value = real_snapshot(directory)
            if not value.get("pipeline"):
                both_initial.wait(timeout=5)
            return value
        with (patch.object(pipeline, "_snapshot", side_effect=snapshot),
              patch.object(pipeline, "note_event") as note,
              ThreadPoolExecutor(max_workers=2) as workers):
            jobs = [workers.submit(pipeline.enable, session, "gpt-fixture", "low") for _ in range(2)]
            results = [job.result(timeout=8) for job in jobs]
        note.assert_called_once_with(session, "prepared", segment_id=1)
        self.assertTrue(all(result["context"]["enabled"] for result in results))
        self.assertEqual(state.read_state(session)["revision"], original["revision"] + 1)

    def test_scope_replay_does_not_change_state_or_checkpoint(self):
        session = self.session("quick")
        stored = state.read_state(session)
        path = Path(state.state_path(session))
        before = path.read_bytes()
        with patch.object(state, "_checkpoint") as checkpoint:
            result = state.change_scope(session, stored["scope"], query=stored["query"])
        checkpoint.assert_not_called()
        self.assertEqual(result, {"changed": False, "scope_version": stored["scope_version"]})
        self.assertEqual(path.read_bytes(), before)

    def test_summary_uses_the_budget_from_its_candidate_snapshot(self):
        session = self.session("quick")
        stored = state.read_state(session)
        newer = {**stored, "budget": {**stored["budget"], "segment_id": 2}, "stop_reason": "user_stop"}
        with patch.object(state, "_read_state_file", side_effect=[stored, newer]) as read:
            summary = state.summary(session)
        read.assert_called_once()
        self.assertEqual(summary["budget"]["segment_id"], stored["budget"]["segment_id"])
        self.assertEqual(summary["stop_reason"], stored["stop_reason"])

    def test_supplied_only_scope_keeps_discovery_paused(self):
        scope = {"conditions": [{"id": "c1", "text": "fixture"}], "logic": "c1",
                 "source_restrictions": ["user_supplied"]}
        normalized = state.validate_scope(scope)
        allowed, reason = scheduler._source_policy(
            {"scope": normalized, "pipeline": {"allowed_sources": ["arxiv"]}})
        self.assertEqual(allowed, [])
        self.assertEqual(reason, "no_allowed_sources")
        invalid = {**scope, "source_restrictions": "supplied only"}
        with self.assertRaisesRegex(ValueError, "source_restrictions"):
            state.validate_scope(invalid)
        self.assertEqual(scheduler._source_policy({"scope": invalid}), ([], "source_policy_unresolved"))

    def test_paperhub_cli_reports_invalid_input_without_traceback(self):
        session = self.session("quick")
        error = io.StringIO()
        argv = ["paperhub", "references", "fixture", "--year-start", "2020", "--session", session]
        with patch.object(sys, "argv", argv), redirect_stderr(error), self.assertRaises(SystemExit) as raised:
            paperhub.main()
        self.assertEqual(raised.exception.code, 2)
        self.assertIn("does not support year filters", error.getvalue())

    def test_pipeline_metrics_accepts_explicit_timestamp_without_observation_time(self):
        session = self.session("quick")
        budget = state.read_state(session)["budget"]
        event = {"segment_id": budget["segment_id"], "operation_id": "fixture"}
        events = Path(session) / "pipeline-events"
        for kind, offset in (("search_started", 1), ("search_finished", 3)):
            transport.atomic_json(events / (kind + ".json"), {
                **event, "kind": kind, "at_epoch": budget["started_at_epoch"] + offset,
            })
        with patch.object(pipeline.time, "time", return_value=budget["started_at_epoch"] + 5):
            metrics = pipeline.metrics(session)
        self.assertEqual(metrics["search_wall_seconds"], 2)

    def test_status_and_metrics_reuse_the_scheduled_queue(self):
        session = self.session("quick")
        for action in (lambda: pipeline.status(session, full=True), lambda: pipeline.metrics(session)):
            with patch.object(scoring, "queue_snapshot", wraps=scoring.queue_snapshot) as queue:
                result = action()
            queue.assert_called_once()
            self.assertEqual(result["queue"], result["schedule"]["queue"])

    def test_dispatch_rejects_the_segment_only_gpt_fallback_flag(self):
        argv = ["pipeline", "dispatch", "--session", "unused", "--gpt-fallback"]
        error = io.StringIO()
        with (patch.object(sys, "argv", argv), patch.object(pipeline, "dispatch") as dispatch,
              redirect_stderr(error), self.assertRaises(SystemExit) as raised):
            pipeline.main()
        dispatch.assert_not_called()
        self.assertEqual(raised.exception.code, 2)
        self.assertIn("--gpt-fallback requires enable", error.getvalue())

    def test_pipeline_cli_preserves_each_default_and_explicit_limit(self):
        cases = (("dispatch", scheduler.BATCH_SIZE), ("score", scheduler.BATCH_SIZE),
                 ("gpt-fallback", scheduler.BATCH_SIZE), ("inbox", 10))
        for action, default in cases:
            handler = action.replace("-", "_")
            signature = inspect.signature(getattr(pipeline, handler))
            for options, limit in (([], default), (["--limit", "2"], 2)):
                with (self.subTest(action=action, limit=limit),
                      patch.object(pipeline, handler, return_value={}) as operation,
                      patch.object(sys, "argv", ["pipeline", action, "--session", "fixture", *options]),
                      redirect_stdout(io.StringIO())):
                    pipeline.main()
                    bound = signature.bind(*operation.call_args.args, **operation.call_args.kwargs)
                    bound.apply_defaults()
                    self.assertEqual(bound.arguments["limit"], limit)

    def test_compact_status_preserves_continuation_counts_and_leaves_full_view_intact(self):
        session = self.session("quick")
        full = pipeline.status(session, full=True)
        entries = [{"from_plan_id": f"plan-{index}"} for index in range(pipeline.COMPACT_CONTINUATION_LIMIT + 2)]
        full["schedule"].update(continuations=entries, continuation_gaps=entries[:-1])
        compact = pipeline.compact_status(full, {})
        self.assertEqual(compact["schedule"]["continuation_count"], len(entries))
        self.assertEqual(compact["schedule"]["continuation_gap_count"], len(entries) - 1)
        self.assertEqual(compact["schedule"]["continuations"], entries[:pipeline.COMPACT_CONTINUATION_LIMIT])
        self.assertEqual(len(full["schedule"]["continuations"]), len(entries))

    def test_dispatch_cli_checks_explicit_parent_model_and_effort_before_assignment(self):
        session = self.session("extreme")
        pipeline.enable(session, "gpt-fixture", "low", yield_policy="off")
        state.add_papers(session, [{"title": "Fixture paper", "abstract": "Observed evidence."}])
        command = ["pipeline.py", "dispatch", "--session", session, "--batch-id", "fixture"]
        for option, mismatched in (("--model", "other-model"), ("--effort", "high")):
            with self.subTest(option=option):
                stderr = io.StringIO()
                with (patch.object(sys, "argv", [*command, option, mismatched]),
                      redirect_stdout(io.StringIO()), redirect_stderr(stderr),
                      self.assertRaises(SystemExit) as exited):
                    pipeline.main()
                self.assertEqual(exited.exception.code, 2)
                self.assertIn("worker model and effort must equal", stderr.getvalue())
                self.assertEqual(state.read_state(session)["scoring_batches"], {})
        stdout = io.StringIO()
        with (patch.object(sys, "argv", [*command, "--model", "gpt-fixture", "--effort", "low"]),
              redirect_stdout(stdout)):
            pipeline.main()
        self.assertTrue(json.loads(stdout.getvalue())["dispatchable"])

    def test_jev_response_fixture_identifies_an_unanswerable_question(self):
        for name, choices in (("paper_1_support_evidence_0", {"no_evidence": "None"}), ("empty_choice", {})):
            with self.subTest(name=name), self.assertRaisesRegex(AssertionError, name):
                fixture_jev_response({"questions": {name: {"type": "choice", "criteria": choices}}}, "fixture")

    def test_scheduler_projects_evidence_blocks_once_for_both_scorers(self):
        session = self.session("quick")
        snapshot = state.read_state(session)
        for scorer in (None, "gpt"):
            with patch.object(state, "jev_evidence_blocks", wraps=state.jev_evidence_blocks) as blocked:
                result = scheduler.decide(snapshot, scorer=scorer)
            blocked.assert_called_once()
            self.assertEqual(result["queue"]["jev_evidence_blocked_count"], 0)

    def test_handoff_boundaries_keep_the_exact_deterministic_worker_view(self):
        session = self.session("quick")
        paper_id, = state.add_papers(session, [{"title": "Fixture paper", "abstract": "Observed evidence."}])["paper_ids"]
        bundle = scoring.assign_batch(session, "fixture-handoff", [paper_id], managed=True)
        preparation = {"model": "fixture-model", "effort": "low", "now": bundle["deadline_epoch"] - 1}
        packet = handoff.prepare(bundle, **preparation)
        self.assertEqual(packet, handoff.prepare(bundle, **preparation))
        encoded = packet["prompt"].rsplit("\n", 1)[1].encode("utf-8")
        self.assertEqual(packet["content_bytes"], len(encoded))
        self.assertEqual(packet["input_sha256"], hashlib.sha256(encoded).hexdigest())
        self.assertEqual(packet["permissions"]["read_paths"], [])

        bundle_path = Path(session) / "bundle.json"
        bundle_path.write_text(json.dumps(bundle), encoding="utf-8")
        view_path = Path(session) / "view.json"
        view_path.write_bytes(encoded)
        file_options = {"mode": "file", "bundle_path": bundle_path}
        persisted_views = []
        with self.assertRaisesRegex(ValueError, "handoff mode"):
            handoff.prepare(bundle, **preparation, mode="files", persist_view=persisted_views.append)
        with self.assertRaisesRegex(ValueError, "explicit permitted read path"):
            handoff.prepare(bundle, **preparation, **file_options, persist_view=persisted_views.append)
        file_packet = handoff.prepare(bundle, **preparation, **file_options,
                                      allow_file_read=True, view_path=view_path)
        self.assertEqual(file_packet["permissions"]["read_paths"], [str(view_path.resolve())])
        self.assertEqual(file_packet["input_sha256"], packet["input_sha256"])
        view_path.write_text("{}", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "deterministic view"):
            handoff.prepare(bundle, **preparation, **file_options, allow_file_read=True, view_path=view_path)
        bundle_path.write_text("{}", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "immutable bundle"):
            handoff.prepare(bundle, **preparation, **file_options, allow_file_read=True,
                            persist_view=persisted_views.append)
        self.assertEqual(len(persisted_views), 0)
        with self.assertRaisesRegex(ValueError, "deadline"):
            handoff.prepare(bundle, **{**preparation, "now": bundle["deadline_epoch"]})
        with self.assertRaisesRegex(ValueError, "distinct"):
            handoff.prepare({**bundle, "papers": bundle["papers"] * 2}, **preparation)

    def test_invalid_handoff_modes_do_not_start_a_scoring_attempt(self):
        session = self.session("quick")
        pipeline.enable(session, "gpt-fixture", "low")
        for action, start in ((pipeline.dispatch, "assign_batch"), (pipeline.followup, "start_followup")):
            with self.subTest(action=action.__name__), patch.object(scoring, start) as create:
                with self.assertRaisesRegex(ValueError, "handoff mode"):
                    action(session, "fixture", mode="files")
                create.assert_not_called()

    def test_dispatch_builds_one_scoring_view_for_prompt_and_archive(self):
        for mode in ("inline", "file"):
            with self.subTest(mode=mode):
                session = self.session("extreme")
                pipeline.enable(session, "gpt-fixture", "low", yield_policy="off")
                state.add_papers(session, [{"title": "Fixture paper", "abstract": "Observed evidence."}])
                with patch.object(scoring_view, "build", wraps=scoring_view.build) as build:
                    packet = pipeline.dispatch(session, "fixture", mode=mode,
                                               allow_file_read=mode == "file", include_references=True)
                build.assert_called_once()
                path = Path(packet["scoring_view_path"])
                saved = json.loads(path.read_bytes())
                wire = json.dumps(saved, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                                  allow_nan=False).encode("utf-8")
                self.assertEqual(packet["input_sha256"], hashlib.sha256(wire).hexdigest())
                if mode == "inline":
                    self.assertTrue(packet["prompt"].endswith(wire.decode("utf-8")))
                else:
                    self.assertEqual(packet["permissions"]["read_paths"], [str(path)])

    def test_explicit_empty_allowed_sources_does_not_enable_discovery(self):
        session = self.session("extreme")
        result = pipeline.enable(session, "gpt-fixture", "low", allowed_sources=[], yield_policy="off")
        self.assertEqual(result["context"]["allowed_sources"], [])
        self.assertFalse(result["schedule"]["allow"]["discover"])
        with self.assertRaisesRegex(ValueError, "active pipeline context differs"):
            pipeline.enable(session, "gpt-fixture", "low")

    def test_handoff_reports_cleanup_failure_without_replacing_the_primary_error(self):
        session = self.session("quick")
        pipeline.enable(session, "gpt-fixture", "low")
        bundle = {"segment_id": 1, "batch_id": "fixture", "attempt_id": "attempt-fixture"}
        for action, assign, cleanup_failure in (
                (pipeline.dispatch, "assign_batch", KeyError("missing local receipt")),
                (pipeline.followup, "start_followup", TypeError("invalid local receipt"))):
            with (self.subTest(action=action.__name__),
                  patch.object(scoring, assign, return_value=bundle),
                  patch.object(pipeline, "_packet", side_effect=ValueError("primary handoff failure")),
                  patch.object(scoring, "fail_attempt", side_effect=cleanup_failure),
                  patch.object(pipeline, "note_event") as observe):
                with self.assertRaisesRegex(ValueError, "primary handoff failure"):
                    action(session, "fixture")
                observe.assert_called_once_with(session, "handoff_cleanup_failed",
                                                segment_id=1, batch_id="fixture",
                                                attempt_id="attempt-fixture", error_type=type(cleanup_failure).__name__)

    def test_interrupted_handoff_clears_active_attempt_without_releasing_evidence(self):
        for action in (pipeline.dispatch, pipeline.followup):
            with self.subTest(action=action.__name__):
                session = self.session("extreme")
                pipeline.enable(session, "gpt-fixture", "low", yield_policy="off")
                paper_id, = state.add_papers(session, [{"title": "Fixture paper",
                                                       "abstract": "Observed evidence."}])["paper_ids"]
                batch_id = "interrupted-work"
                if action is pipeline.followup:
                    bundle = scoring.assign_batch(session, batch_id, [paper_id], managed=True)
                    payload = {key: bundle[key] for key in ("batch_id", "attempt_id", "segment_id",
                                                            "scope_version", "rubric_version")}
                    scoring.receive_results(session, batch_id, payload, attempt_id=bundle["attempt_id"],
                                            receipt_id="missing-judgment")
                interruption = KeyboardInterrupt("fixture")
                with (patch.object(pipeline, "_packet", side_effect=interruption),
                      self.assertRaises(KeyboardInterrupt) as raised):
                    action(session, batch_id)
                self.assertIs(raised.exception, interruption)
                batch = state.read_state(session)["scoring_batches"][batch_id]
                self.assertFalse(batch["execution_active"])
                self.assertEqual(batch["reserved_ids"], [paper_id])
                self.assertIn(paper_id, batch["followup"])

    def test_search_policy_cli_reports_invalid_budgets_as_json(self):
        for minutes in ("0", "nan"):
            with self.subTest(minutes=minutes):
                result = subprocess.run([sys.executable, search_policy.__file__, "quick",
                                         "--time-budget-minutes", minutes],
                                        capture_output=True, text=True, check=False)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertEqual(json.loads(result.stderr)["error"], "time_budget_minutes must be finite and positive")

    def test_missing_jev_excerpts_cannot_turn_an_unrequested_verdict_into_evidence(self):
        scope = {"conditions": [{"id": "method", "text": "Uses a specified method"}], "logic": "method"}
        bundle = {"query": "Fixture question", "scope": scope, "rubric": scoring.RUBRIC}
        paper = {"paper_id": "fixture", "evidence": [{}], "confirmation_blocked": False}
        request = jev_scoring.request_for(bundle, paper, "fixture-model")
        self.assertEqual(request["state"]["assigned_excerpts"], {})
        self.assertEqual(set(request["questions"]), {"relevance", "fulltext"})
        answers = {"relevance": {"type": "score", "score": 3},
                   "fulltext": {"type": "choice", "choice": "needed"},
                   "condition_0": {"type": "choice", "choice": "support"}}
        result = jev_scoring.judgment(bundle, paper, request, {"answers": answers})
        self.assertEqual(result["status"], "possible")
        self.assertEqual(result["condition_evidence"],
                         [{"condition_id": "method", "verdict": "unknown", "evidence": "", "source": ""}])
        self.assertTrue(result["needs_fulltext"])
        invalid = {**answers, "fulltext": {"type": "choice", "choice": "invalid"}}
        with self.assertRaisesRegex(jev_scoring.JevError, "invalid Jev choice for fulltext"):
            jev_scoring.judgment(bundle, paper, request, {"answers": invalid})

    def test_scoring_view_roundtrip_resolves_escaped_paths_without_restoring_omissions(self):
        passage = "Same captured passage."
        paper = {"paper_id": "fixture", "source/~": [{"text": passage}], "abstract": passage,
                 "referenced_works": ["separate bibliographic metadata"]}
        bundle = {"papers": [paper]}
        complete = scoring_view.build(bundle, include_references=True)
        self.assertEqual(complete["papers"][0]["abstract"],
                         {scoring_view.MARKER: "/papers/0/source~1~0/0/text"})
        self.assertEqual(scoring_view.expand(complete), bundle)
        compact = scoring_view.build(bundle)
        expected = {"papers": [{key: value for key, value in paper.items() if key != "referenced_works"}]}
        self.assertEqual(scoring_view.expand(compact), expected)
        self.assertEqual(paper["referenced_works"], ["separate bibliographic metadata"])

    def test_review_replay_does_not_reapply_historical_ids_or_write_a_revision(self):
        session = self.session("quick")
        paper_id, = state.add_papers(session, [{"title": "Fixture paper", "abstract": "Observed evidence."}])["paper_ids"]
        batch_id, review_id = "fixture-review", "already-applied"
        scoring.assign_batch(session, batch_id, [paper_id], managed=True)
        decisions = [{"paper_id": paper_id, "decision": "approve"}]
        digest = hashlib.sha256(state._canonical(decisions).encode()).hexdigest()
        def historical_receipt(value):
            value["scoring_batches"][batch_id]["review_receipts"][review_id] = {
                "digest": digest, "result": {"applied": 1, "applied_ids": [paper_id], "duplicate": False}}
        state.mutate(session, historical_receipt)
        path = Path(state.state_path(session))
        original = path.read_bytes()
        with patch.object(state, "_checkpoint") as checkpoint:
            result = scoring.review_batch(session, batch_id, decisions, review_id=review_id)
        checkpoint.assert_not_called()
        self.assertEqual(result, {"applied": 0, "applied_ids": [], "duplicate": True})
        self.assertEqual(path.read_bytes(), original)

    def test_correction_age_starts_at_accepted_review_including_legacy_dispositions(self):
        session = self.session("extreme")
        paper_id, = state.add_papers(session, [{"title": "Fixture paper", "abstract": "Observed evidence."}])["paper_ids"]
        bundle = scoring.assign_batch(session, "fixture-review", [paper_id], managed=True)
        payload = {key: bundle[key] for key in ("batch_id", "attempt_id", "segment_id", "scope_version", "rubric_version")}
        with patch.object(scoring, "_commit_received", return_value=[]):
            scoring.receive_results(session, bundle["batch_id"], payload, attempt_id=bundle["attempt_id"],
                                    receipt_id="legacy-worker-return")
        batch = state.read_state(session)["scoring_batches"][bundle["batch_id"]]
        proposal, = batch["proposals"][paper_id]
        reviewed_at = batch["returned_at_epoch"] + 90
        decision = {"paper_id": paper_id, "proposal_digest": proposal["digest"], "decision": "needs_correction",
                    "reason": "Review requested a correction", "evidence_checks": []}
        with patch.object(scoring.time, "time", return_value=reviewed_at):
            reviewed = scoring.review_batch(session, bundle["batch_id"], [decision], review_id="review-now")
        self.assertTrue(reviewed["outcomes"][0]["accepted"])
        snapshot = state.read_state(session)
        batch = snapshot["scoring_batches"][bundle["batch_id"]]
        stored_disposition = batch["proposal_dispositions"][proposal["digest"]]
        for disposition in (stored_disposition, decision):
            with self.subTest(legacy=disposition is decision):
                batch["proposal_dispositions"][proposal["digest"]] = disposition
                fresh = scoring.queue_snapshot(snapshot, now=reviewed_at + 1)
                self.assertEqual(fresh["oldest_correction_age_seconds"], 1)
                self.assertEqual(fresh["alerts"], [])
                aged = scoring.queue_snapshot(snapshot, now=reviewed_at + 31)
                self.assertEqual(aged["alerts"][0]["reason"], "validation_correction_overdue")
        self.assertEqual(stored_disposition["at_epoch"], reviewed_at)
        self.assertEqual(stored_disposition["validation"], "review")
        self.assertEqual(stored_disposition["receipt_id"], "legacy-worker-return")

    def test_pool_lookup_preserves_first_occurrence_and_legacy_title_probes(self):
        papers = [{"paper_id": "p1", "title": "Paper one", "found_by": "title:Paper one"},
                  {"paper_id": "p2", "title": "Paper two"}]
        matched = pool_inspect._lookup(papers, ["p1", "p1", "p2"], [], 2)
        self.assertEqual([row["paper_id"] for row in matched], ["p1", "p2"])
        hits = pool_inspect._exact_title_probe_hits(papers, 2)
        self.assertEqual([row["paper_id"] for row in hits], ["p1"])

    def test_pool_cli_reports_missing_and_invalid_files_without_traceback(self):
        session = Path(self.session("extreme"))
        invalid = session / "invalid-pool.json"
        invalid.write_text("{", encoding="utf-8")
        for pool, error_type in ((session / "missing.json", "FileNotFoundError"),
                                 (invalid, "JSONDecodeError")):
            with self.subTest(pool=pool.name):
                result = subprocess.run([sys.executable, "-P", pool_inspect.__file__, "--pool", str(pool)],
                                        capture_output=True, text=True, check=False)
                self.assertEqual(result.returncode, 2)
                self.assertEqual(result.stdout, "")
                self.assertIn(f"could not load pool data ({error_type})", result.stderr)
                self.assertNotIn("Traceback", result.stderr)

    def test_scheduler_cli_reports_a_corrupt_run_without_traceback(self):
        session = self.session("quick")
        state._atomic_json_write(state.state_path(session), {"schema_version": 0})
        result = subprocess.run([sys.executable, scheduler.__file__, "--session", session],
                                capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertEqual(json.loads(result.stderr)["error_type"], "ValueError")

    def test_scheduler_ignores_throughput_when_budget_is_not_available(self):
        schedule = scheduler.decide({"pipeline": {"enabled": True}}, now=120)
        self.assertEqual(schedule["remaining_seconds"], 0)
        self.assertFalse(schedule["allow"]["dispatch"])
        self.assertEqual(schedule["rates"]["unique_committed_in_segment"], 0)

    def test_pool_views_never_publish_nonfinite_json(self):
        session = self.session("quick")
        pool = Path(session) / "legacy.json"
        pool.write_text('[{"paper_id":"p1","title":"Paper one","year":NaN,"found_by":["title:Paper one"]}]',
                        encoding="utf-8")
        for option in (["--ids", "p1"], ["--provenance-audit"]):
            with self.subTest(option=option):
                output = io.StringIO()
                error = io.StringIO()
                argv = ["pool_inspect", "--pool", str(pool), *option]
                with (patch.object(sys, "argv", argv), redirect_stdout(output), redirect_stderr(error),
                      self.assertRaises(SystemExit) as raised):
                    pool_inspect.main()
                self.assertEqual(raised.exception.code, 2)
                self.assertEqual(output.getvalue(), "")
                self.assertIn("cannot be represented as JSON", error.getvalue())

    def test_pool_ranking_updates_similarity_once_per_new_pick(self):
        papers = [{"title": title} for title in ("alpha first", "alpha second", "beta third", "gamma fourth")]
        with (patch.object(pool_inspect, "prepare_concepts", wraps=pool_inspect.prepare_concepts) as prepare,
              patch.object(pool_inspect, "compute_similarity", wraps=pool_inspect.compute_similarity) as compare,
              patch.object(pool_inspect, "similarity_words", wraps=pool_inspect.similarity_words) as tokenize):
            ranked = pool_inspect._rank(papers, ["alpha"], 3, .25)
        self.assertEqual([paper["title"] for paper in ranked], ["alpha first", "alpha second", "beta third"])
        self.assertEqual(compare.call_count, 5)
        self.assertEqual(tokenize.call_count, len(papers))
        prepare.assert_called_once()

    def test_pool_accepts_missing_provenance_in_optional_found_by(self):
        rows = [{"title": "Paper from older export", "found_by": None}]
        view = pool_inspect.build_view(rows, exact_title_probe_hits=True)
        self.assertEqual(view["pool_size"], 1)
        self.assertEqual(view["papers"], [])

    def test_pool_ranks_whole_ascii_concepts_and_keeps_multilingual_matches(self):
        papers = [{"title": "Maintain HTML"},
                  {"title": "AI-enabled 检索工具"},
                  {"title": "Methods", "abstract": "We use ML."}]
        view = pool_inspect.build_view(papers, concepts=["ai", "ml", "检索"])
        self.assertEqual([(row["title"], row["retrieval_priority"]) for row in view["papers"]],
                         [("AI-enabled 检索工具", 5), ("Methods", 1), ("Maintain HTML", 0)])

    def test_pool_view_sorts_optional_citation_counts_without_discarding_metadata(self):
        papers = [
            {"paper_id": paper_id, "title": "Same title", "found_by": "title:Same title",
             "citation_count": count}
            for paper_id, count in (("unknown", "unknown"), ("numeric", 50), ("grouped", "1,234"))
        ]
        for options in ({"title_fragments": ["Same title"]}, {"exact_title_probe_hits": True}):
            with self.subTest(options=options):
                rows = pool_inspect.build_view(papers, **options)["papers"]
                self.assertEqual([row["paper_id"] for row in rows], ["grouped", "numeric", "unknown"])
                self.assertEqual([row["citation_count"] for row in rows], ["1,234", 50, "unknown"])

    def test_fallback_preview_validates_the_batch_limit(self):
        session = self.session("quick")
        pipeline.enable(session, "gpt-6", "low", gpt_fallback=True)
        with self.assertRaisesRegex(ValueError, "limit"):
            pipeline.gpt_fallback(session, limit=-1)

    def test_doctor_reports_local_probe_failure_and_continues(self):
        session = self.session("quick")
        output = io.StringIO()
        argv = ["doctor", "--live", "--source", "paperhub", "--source", "arxiv", "--output-dir", session]
        success = {"status": "success", "papers": [{}], "http_status": 200, "parsed_count": 1,
                   "attempts": 1, "error_code": None, "raw_path": None, "parsing_gaps": []}
        with (patch.object(sys, "argv", argv), redirect_stdout(output),
              patch.object(doctor.sources, "fetch", side_effect=[PermissionError("fixture"), success])):
            self.assertEqual(doctor.main(), 1)
        report = json.loads(output.getvalue())
        self.assertFalse(report["probes"]["paperhub"]["ok"])
        self.assertEqual(report["probes"]["paperhub"]["error_type"], "PermissionError")
        self.assertTrue(report["probes"]["arxiv"]["ok"])
        saved = Path(session) / "doctor-report.json"
        self.assertEqual(json.loads(saved.read_text(encoding="utf-8")), report)

    def test_doctor_distinguishes_skipped_sources_after_global_deadline(self):
        session = self.session("quick")
        argv = ["doctor", "--live", "--source", "paperhub", "--source", "arxiv", "--output-dir", session]
        output = io.StringIO()
        with (patch.object(sys, "argv", argv), redirect_stdout(output),
              patch.object(doctor.time, "time", side_effect=[100, 100, 176]),
              patch.object(doctor, "probe", return_value={"ok": True, "status": "success"}) as probe):
            self.assertEqual(doctor.main(), 1)
        probe.assert_called_once()
        result = json.loads(output.getvalue())["probes"]
        self.assertEqual(result["arxiv"]["status"], "skipped")
        self.assertEqual(result["arxiv"]["error_code"], "budget_limit")

    def test_checkpoint_can_retry_a_missing_machine_receipt(self):
        session = self.session("quick")
        with patch.object(state, "_checkpoint"):
            state.add_papers(session, [{"title": "A checkpoint fixture", "doi": "10.1234/checkpoint"}])
        with patch.object(delivery, "_write_receipt", side_effect=TimeoutError("fixture")):
            failed = delivery.checkpoint(session, force=True)
        self.assertEqual(failed["phase"], "checkpoint_failed")
        retried = delivery.checkpoint(session)
        self.assertTrue(retried["delivered"])
        receipt = Path(session) / "delivery.json"
        self.assertEqual(json.loads(receipt.read_text(encoding="utf-8"))["export_id"], retried["export_id"])
        transport.atomic_json(receipt, {**retried, "counts": None})
        self.assertEqual(delivery.checkpoint(session)["export_id"], retried["export_id"])

    def test_completion_keeps_primary_receipt_when_optional_cleanup_is_not_json(self):
        session = self.session("quick")
        receipt = delivery.finish(session, reason="user_stop")
        completed = delivery.record_completion(session, receipt, cleanup={"fixture": {"not-json"}})
        self.assertTrue(completed["receipt_persisted"])
        self.assertNotIn("cleanup", completed)
        self.assertTrue(any(error.get("operation") == "cleanup" for error in completed["errors"]))
        json.dumps(completed, allow_nan=False)

    def test_completion_keeps_primary_receipt_when_timing_update_fails(self):
        session = self.session("quick")
        finished = delivery.finish(session, reason="user_stop")
        deadline = finished["delivery_deadline_epoch"]
        persist = delivery._write_receipt
        writes = []

        def write_receipt(session, receipt, **kwargs):
            writes.append(receipt["delivery_window_exceeded"])
            if len(writes) > 1:
                raise OSError("timing refresh fixture")
            return persist(session, receipt, **kwargs)

        with (patch.object(delivery, "_write_receipt", side_effect=write_receipt),
              patch.object(delivery.time, "time", return_value=deadline + 1)):
            returned = delivery.record_completion(session, finished, ended_at=deadline - 1)
        self.assertEqual(writes, [False, True])
        self.assertTrue(returned["delivered"])
        self.assertTrue(returned["receipt_persisted"])
        self.assertTrue(returned["delivery_window_exceeded"])
        self.assertEqual(returned["errors"][-1]["operation"], "timing_update")
        stored = delivery.status(session)["delivery"]
        self.assertEqual(stored["export_id"], finished["export_id"])
        self.assertTrue(stored["receipt_persisted"])
        self.assertFalse(stored["delivery_window_exceeded"])

    def test_timing_refresh_returns_the_stronger_receipt_saved_between_writes(self):
        session = self.session("quick")
        delivery.finish(session, reason="user_stop")
        finished = delivery.status(session)["delivery"]
        weak = {**finished, "export_succeeded": False, "fallback": True}
        stronger = {**finished, "cleanup": {"finished": True}}
        deadline = finished["delivery_deadline_epoch"]
        persist = delivery._write_receipt
        writes = []

        def write_receipt(session, receipt, **kwargs):
            writes.append(receipt["export_succeeded"])
            previous = persist(session, receipt, **kwargs)
            if len(writes) == 1:
                persist(session, stronger)
            return previous

        with (patch.object(delivery, "_write_receipt", side_effect=write_receipt),
              patch.object(delivery.time, "time", return_value=deadline + 1)):
            returned = delivery._record_completion(session, weak, ended_at=deadline - 1, replace_prior=finished)
        self.assertEqual(writes, [False, False])
        self.assertEqual(returned, stronger)
        self.assertEqual(delivery.status(session)["delivery"], stronger)

    def test_delivery_sanitizes_structured_stop_and_cleanup_metadata(self):
        session = self.session("quick")
        finished = delivery.finish(session, reason="user_stop", details={"diagnostic": {"api_key": "fixture"}})
        cleanup = {"jobs": ({"authorization": "fixture", "ended": True},)}
        completed = delivery.record_completion(session, finished, cleanup=cleanup)
        self.assertTrue(completed["receipt_persisted"])
        stored = delivery.status(session)["delivery"]
        self.assertEqual(stored["stop_details"], {"diagnostic": {"api_key": transport.REDACTED}})
        self.assertEqual(stored["cleanup"], {"jobs": [{"authorization": transport.REDACTED, "ended": True}]})

    def test_timed_out_export_worker_leaves_no_owned_staging(self):
        session = self.session("quick")
        snapshot = state.read_state(session)
        def time_out(command, *, stdin, timeout, **kwargs):
            self.assertEqual(json.load(stdin)["revision"], snapshot["revision"])
            staging = Path(command[command.index("--staging-directory") + 1])
            (staging / "partial.json").write_text("partial", encoding="utf-8")
            raise delivery.subprocess.TimeoutExpired(command, timeout)
        with (patch.object(delivery.subprocess, "run", side_effect=time_out),
              self.assertRaises(delivery.subprocess.TimeoutExpired)):
            delivery._publish_bounded(session, snapshot, time.time() + 5)
        self.assertEqual(list((Path(session) / "exports").glob(".export-*")), [])

    def test_jev_timing_failure_does_not_invalidate_a_committed_result(self):
        session = self.session("quick")
        bundle = {"segment_id": 1, "batch_id": "batch", "attempt_id": "attempt"}
        with (patch.object(jev_scoring, "evaluate", return_value=({"unfinished": []}, {})),
              patch.object(pipeline.scoring, "receive_results", return_value={"applied": 1}),
              patch.object(pipeline.scoring, "fail_attempt") as fail_attempt,
              patch.object(state, "mutate", side_effect=KeyError("timing fixture"))):
            self.assertEqual(pipeline._score_jev_bundle(session, bundle, None)["applied"], 1)
        fail_attempt.assert_not_called()

    def test_mode_presets_and_explicit_minutes(self):
        for mode, minutes in ((None, 15), ("quick", 5), ("standard", 15), ("deep", 30), ("extreme", None)):
            with self.subTest(mode=mode):
                self.assertEqual(search_policy.resolve(mode)["time_budget_minutes"], minutes)
                self.assertEqual(search_policy.resolve(mode, 7)["time_budget_minutes"], 7)
        session = self.session("extreme", time_budget_minutes=3)
        self.assertEqual(state.budget_status(session)["total_seconds"], 180)
        self.assertTrue(math.isfinite(state.budget_status(session)["deadline_epoch"]))

    def test_enable_defaults_off_observe_and_legacy_session(self):
        session = self.session("quick")
        enabled = pipeline.enable(session, "gpt-6", "low", yield_threshold=2)
        self.assertEqual(enabled["yield"]["config"]["mode"], "stop")
        self.assertEqual(enabled["yield"]["config"]["threshold"], 2)
        self.assertEqual(pipeline.enable(session, "gpt-6", "low")["yield"]["config"]["threshold"], 2)

        session = self.session()
        self.assertNotIn("yield", pipeline.enable(session, "gpt-6", "low", yield_policy="off"))
        self.assertNotIn("yield", pipeline.enable(session, "gpt-6", "low"))

        session = self.session("deep")
        observed = pipeline.enable(session, "gpt-6", "low", yield_policy="observe")
        self.assertEqual(observed["yield"]["config"], yield_stop.configuration("observe", 5))

        session = self.session()
        state.mutate(session, lambda snapshot: snapshot["policy"].pop("default_yield_policy"))
        self.assertNotIn("yield", pipeline.enable(session, "gpt-6", "low"))

    def test_timed_expiration_freezes_at_the_original_deadline(self):
        session = self.session("quick", started_at_epoch=time.time() - 320)
        receipt = delivery.finish(session)
        self.assertTrue(receipt["delivered"])
        self.assertEqual(receipt["stop_reason"], "budget_limit")
        self.assertEqual(receipt["research_elapsed_seconds"], 300)
        with self.assertRaises(state.ResearchClosedError):
            state.add_query(session, "late query")

    def test_product_credentials_cannot_be_redirected_by_local_configuration(self):
        overrides = {"PAPERHUB_URL": "https://other.example", "JEV_BACKEND": "openrouter",
                     "OPENROUTER_API_KEY": "other-key"}
        with patch.dict(os.environ, overrides | {"SCHOLARSEED_API_KEY": "paperhub-key"}, clear=True):
            self.assertEqual(paperhub.endpoint(), PAPERHUB_ENDPOINT)
            self.assertEqual(transport.credential("paperhub"), "paperhub-key")
            with self.assertRaisesRegex(jev_scoring.JevError, "credential is unavailable"):
                jev_scoring.configured_client()
            for endpoint in ("https://other.example", PAPERHUB_ENDPOINT.replace("https:", "http:")):
                with self.assertRaises(ValueError):
                    transport.validate_endpoint("paperhub", endpoint)

    def test_scoring_backend_is_explicit_and_bound_to_the_run(self):
        default_run = self.session("quick")
        external_run = self.session("quick")
        self.assertEqual(pipeline.enable(default_run, "gpt-6", "low")["context"]["scoring_backend"],
                         "scholarseed")
        selected = pipeline.enable(external_run, "gpt-6", "low", scoring_backend="bailian")
        self.assertEqual(selected["context"]["scoring_backend"], "bailian")
        self.assertEqual(pipeline.enable(external_run, "gpt-6", "low")["context"]["scoring_backend"],
                         "bailian")
        with self.assertRaisesRegex(ValueError, "scoring backend"):
            pipeline.enable(external_run, "gpt-6", "low", scoring_backend="jev")
        delivery.finish(external_run, reason="user_stop")
        state.resume_state(external_run)
        self.assertEqual(pipeline.enable(external_run, "gpt-6", "low")["context"]["scoring_backend"],
                         "bailian")

    def test_explicit_provider_uses_its_own_key_endpoint_and_request_shape(self):
        environment = PRODUCT_ENV | {
            BAILIAN_CREDENTIAL: "bailian-fixture",
            BAILIAN_WORKSPACE_ENV: "ws-example",
            JEV_CREDENTIAL: "jev-fixture",
            SESSION_ENVIRONMENT_KEY: "internal-session-fixture",
        }
        cases = (
            ("bailian", BAILIAN_ENDPOINT.format(workspace="ws-example"), DECISION_MODEL, "bailian-fixture"),
            ("jev", JEV_ENDPOINT, JEV_MODEL, "jev-fixture"),
        )
        for backend, endpoint, model, key in cases:
            with self.subTest(backend=backend), patch.dict(os.environ, environment, clear=True):
                session = self.session("quick")
                pipeline.enable(session, "gpt-6", "low", scoring_backend=backend)
                state.add_papers(session, [{
                    "title": "A fixture paper", "arxiv_id": "2601.00001",
                    "abstract": "The paper matches the fixture.",
                }])

                def respond(request, timeout):
                    self.assertEqual(request.full_url, endpoint)
                    self.assertEqual(request.get_header("Authorization"), f"Bearer {key}")
                    self.assertNotIn(DECISION_SESSION_HEADER.lower(),
                                     {name.lower() for name, _ in request.header_items()})
                    body = json.loads(request.data)
                    self.assertEqual(body["model"], model)
                    self.assertIsInstance(body["state"], dict)
                    self.assertEqual(body["questions"]["relevance"]["type"], "score")
                    return fixture_jev_response(body, model)

                with patch.object(jev_scoring, "build_opener") as opener:
                    opener.return_value.open.side_effect = respond
                    result = pipeline.score(session, "chosen")
                self.assertEqual(result["applied"], 1)
                self.assertEqual(result["jev"]["backend"], backend)

    def test_decision_response_size_limit_is_distinct_from_json_errors(self):
        client = SimpleNamespace(endpoint=JEV_ENDPOINT, key="fixture", product_gateway=False)
        cases = (
            (b"{}   ", "Jev API response exceeds size limit"),
            (b'{"', "Jev API returned malformed JSON"),
            (b"\xff", "Jev API returned malformed JSON"),
        )
        with (patch.object(jev_scoring, "DECISION_MAX_RESPONSE_BYTES", 4),
              patch.object(jev_scoring, "build_opener") as opener):
            response = opener.return_value.open.return_value
            response.__enter__.return_value = response
            response.read.return_value = b"{}  "
            self.assertEqual(jev_scoring.call_api({}, client, deadline=None), {})
            for body, message in cases:
                with self.subTest(body=body), self.assertRaisesRegex(jev_scoring.JevError, message):
                    response.read.return_value = body
                    jev_scoring.call_api({}, client, deadline=None)
            response.read.return_value = b"1234"
            with (patch.object(jev_scoring.json, "loads", side_effect=ValueError("integer conversion limit")),
                  self.assertRaisesRegex(jev_scoring.JevError, "Jev API returned malformed JSON")):
                jev_scoring.call_api({}, client, deadline=None)

    def test_external_configuration_never_falls_back_to_another_credential_or_host(self):
        with patch.dict(os.environ, PRODUCT_ENV, clear=True):
            for backend, variable in (("bailian", BAILIAN_CREDENTIAL), ("jev", JEV_CREDENTIAL)):
                with self.subTest(backend=backend), self.assertRaisesRegex(jev_scoring.JevError, variable):
                    jev_scoring.configured_client(backend)
        with patch.dict(os.environ, {BAILIAN_CREDENTIAL: "test", BAILIAN_WORKSPACE_ENV: "ws-a@evil.example"},
                        clear=True):
            with self.assertRaisesRegex(jev_scoring.JevError, BAILIAN_WORKSPACE_ENV):
                jev_scoring.configured_client("bailian")
        with patch.dict(os.environ, {BAILIAN_CREDENTIAL: "test", BAILIAN_WORKSPACE_ENV: "ws-example",
                                    BAILIAN_MODEL_ENV: "decision-model-preview"}, clear=True):
            self.assertEqual(jev_scoring.configured_client("bailian").model, "decision-model-preview")

    def test_managed_search_uses_the_bound_scoring_backend(self):
        session = self.session("quick")
        pipeline.enable(session, "gpt-6", "low", scoring_backend="jev")
        with (patch.dict(os.environ, {JEV_CREDENTIAL: "jev-fixture"}, clear=True),
              patch.object(jev_pipeline, "_run") as coordinator):
            jev_pipeline.run(session)
        self.assertEqual(coordinator.call_args.args[2].backend, "jev")

    def test_search_alias_accepts_the_jev_request_size(self):
        plan = {"queries": [{"source": "arxiv", "query": "fixture"}]}
        with (patch.object(sys, "argv", ["pipeline.py", "search", "--session", "run",
                                        "--input", "-", "--jev-papers-per-request", "10"]),
              patch.object(sys, "stdin", io.StringIO(json.dumps(plan))),
              patch.object(pipeline, "run", return_value={}) as run,
              redirect_stdout(io.StringIO())):
            pipeline.main()
        run.assert_called_once_with("run", plan, papers_per_request=10)

    def test_coordinator_reports_held_scoring_batches_without_redispatching(self):
        session = self.session("extreme")
        pipeline.enable(session, "gpt-6", "low", yield_policy="off")
        state.add_papers(session, [{"title": "Fixture paper", "arxiv_id": "2601.00001",
                                    "abstract": "The paper matches the fixture."}])
        scoring.assign_batch(session, "previous-run", managed=True, scorer="jev")
        with (patch.object(jev_scoring, "configured_client"),
              patch.object(pipeline, "_score_jev_bundle") as score):
            result = jev_pipeline.run(session)
        score.assert_not_called()
        self.assertEqual(result["stop_reason"], "paused")
        self.assertEqual(result["scoring_recovery"]["open_batch_ids"], ["previous-run"])
        self.assertEqual(result["scoring_recovery"]["running_ids"], ["previous-run"])

    def test_coordinator_errors_name_the_failed_plan_and_scoring_attempt(self):
        session = self.session("extreme")
        pipeline.enable(session, "gpt-6", "low", yield_policy="off")
        state.add_papers(session, [{"title": "Fixture paper", "arxiv_id": "2601.00001",
                                    "abstract": "The paper matches the fixture."}])
        plan = {"queries": [{"source": "arxiv", "query": "fixture"}]}
        with (patch.object(jev_scoring, "configured_client"),
              patch.object(pipeline, "_score_jev_bundle", side_effect=OSError) as score,
              patch.object(pipeline, "search", side_effect=OSError) as search):
            result = jev_pipeline.run(session, plan)
        score.assert_called_once()
        search.assert_called_once()
        bundle = score.call_args.args[1]
        self.assertCountEqual(result["errors"], [
            {"operation": "score", "batch_id": bundle["batch_id"],
             "attempt_id": bundle["attempt_id"], "error_type": "OSError"},
            {"operation": "search", "plan_id": search.call_args.args[1]["batch_id"], "error_type": "OSError"},
        ])
        self.assertEqual(result["scoring_recovery"]["open_batch_ids"], [bundle["batch_id"]])

    def test_coordinator_keeps_other_results_after_worker_protocol_error(self):
        session = self.session("extreme")
        pipeline.enable(session, "gpt-6", "low", yield_policy="off")
        state.add_papers(session, [{"title": "Fixture paper", "arxiv_id": "2601.00001",
                                    "abstract": "The paper matches the fixture."}])
        plan = {"queries": [{"source": "arxiv", "query": "fixture"}]}
        separate_result = {"operations": [{"status": "success"}], "not_started": []}
        with (patch.object(jev_scoring, "configured_client"),
              patch.object(jev_scoring, "evaluate", side_effect=BadStatusLine("fixture")),
              patch.object(pipeline, "search", return_value=separate_result)):
            result = jev_pipeline.run(session, plan)
        self.assertEqual(result["searches"], [separate_result])
        error, = result["errors"]
        self.assertEqual(error["error_type"], "BadStatusLine")
        held = state.read_state(session)["scoring_batches"][error["batch_id"]]
        self.assertFalse(held["execution_active"])
        self.assertEqual(result["scoring_recovery"]["open_batch_ids"], [error["batch_id"]])

    def test_coordinator_checks_external_plans_while_waiting_for_a_worker(self):
        session = self.session("extreme")
        pipeline.enable(session, "gpt-6", "low", yield_policy="off")
        state.add_papers(session, [{"title": "Fixture paper", "arxiv_id": "2601.00001",
                                    "abstract": "The paper matches the fixture."}])
        waiting, searched, release = Event(), Event(), Event()
        wait = jev_pipeline.wait

        def wait_for_work(futures, **kwargs):
            waiting.set()
            return wait(futures, **kwargs)

        def hold_scoring(*args, **kwargs):
            release.wait(10)
            return {"invalid_ids": []}

        def observe_search(*args, **kwargs):
            searched.set()
            return {"operations": [], "not_started": []}

        with (patch.object(jev_scoring, "configured_client"),
              patch.object(pipeline, "_score_jev_bundle", side_effect=hold_scoring),
              patch.object(pipeline, "search", side_effect=observe_search),
              patch.object(jev_pipeline, "wait", side_effect=wait_for_work) as waits,
              ThreadPoolExecutor(max_workers=1) as executor):
            run = executor.submit(jev_pipeline.run, session)
            try:
                self.assertTrue(waiting.wait(5))
                jev_pipeline.enqueue(session, {"queries": [{"source": "arxiv", "query": "queued independently"}]})
                self.assertTrue(searched.wait(5))
            finally:
                release.set()
            self.assertEqual(len(run.result(timeout=5)["searches"]), 1)
        self.assertTrue(all(1 <= call.kwargs["timeout"] <= 2 for call in waits.call_args_list))

    def test_coordinator_does_not_claim_new_segment_work_during_resume(self):
        session = self.session("extreme")
        pipeline.enable(session, "gpt-6", "low", yield_policy="off")
        state.add_papers(session, [{"title": "Fixture paper", "arxiv_id": "2601.00001",
                                    "abstract": "The paper matches the fixture."}])
        prior_plan = {"queries": [{"source": "arxiv", "query": "before resume"}]}
        new_plan = {"queries": [{"source": "arxiv", "query": "after resume"}]}
        assign_batch = scoring.assign_batch

        def assign_after_resume(*args, **kwargs):
            if state.read_state(session)["budget"]["segment_id"] == 1:
                state.stop_run(session, "user_stop")
                state.resume_state(session)
                pipeline.enable(session, "gpt-6", "low", yield_policy="off")
                jev_pipeline.enqueue(session, new_plan)
            return assign_batch(*args, **kwargs)

        with (patch.object(jev_scoring, "configured_client"),
              patch.object(scoring, "assign_batch", side_effect=assign_after_resume),
              patch.object(pipeline, "_score_jev_bundle", return_value={"invalid_ids": []}) as score,
              patch.object(pipeline, "search", return_value={"not_started": []}) as search):
            result = jev_pipeline.run(session, prior_plan)
        score.assert_not_called()
        search.assert_not_called()
        self.assertEqual(result["stop_reason"], "research_closed")
        self.assertEqual(result["not_started"], [])
        self.assertNotIn("scoring_recovery", result)
        self.assertFalse(result["needs_source_plan"])
        self.assertEqual(state.read_state(session)["scoring_batches"], {})

    def test_jev_worker_checks_its_assigned_segment_before_scoring(self):
        session = self.session("extreme")
        pipeline.enable(session, "gpt-6", "low", yield_policy="off")
        state.add_papers(session, [{"title": "Fixture paper", "arxiv_id": "2601.00001",
                                    "abstract": "The paper matches the fixture."}])
        bundle = scoring.assign_batch(session, "prior-work", managed=True, scorer="jev")
        state.stop_run(session, "user_stop")
        state.resume_state(session)
        with patch.object(jev_scoring, "evaluate") as evaluate:
            with self.assertRaises(state.SupersededSegmentError):
                pipeline._score_jev_bundle(session, bundle, None)
        evaluate.assert_not_called()

    def test_explicit_scoring_and_handoff_do_not_claim_work_after_resume(self):
        for action in (pipeline.score, pipeline.dispatch):
            with self.subTest(action=action.__name__):
                session = self.session("extreme")
                pipeline.enable(session, "gpt-6", "low", yield_policy="off")
                state.add_papers(session, [{"title": "Fixture paper", "arxiv_id": "2601.00001",
                                            "abstract": "The paper matches the fixture."}])
                assign_batch = scoring.assign_batch

                def assign_after_resume(*args, **kwargs):
                    state.stop_run(session, "user_stop")
                    state.resume_state(session)
                    pipeline.enable(session, "gpt-6", "low", yield_policy="off")
                    return assign_batch(*args, **kwargs)

                with (patch.object(scoring, "assign_batch", side_effect=assign_after_resume),
                      patch.object(jev_scoring, "configured_client"),
                      patch.object(pipeline, "_score_jev_bundle") as score,
                      patch.object(pipeline, "_packet", wraps=pipeline._packet) as packet,
                      self.assertRaises(state.SupersededSegmentError)):
                    action(session, "prior-work")
                score.assert_not_called()
                packet.assert_not_called()
                self.assertEqual(state.read_state(session)["scoring_batches"], {})

    def test_grouped_scoring_uses_the_product_gateway_and_wire_contract(self):
        session = self.session("extreme")
        pipeline.enable(session, "gpt-6", "low")
        state.add_papers(session, [
            {"title": f"Fixture paper {index}", "arxiv_id": f"2601.{index:05}",
             "abstract": "The paper matches the fixture."}
            for index in range(1, 9)
        ])
        requested_groups = []

        def respond(request, timeout):
            self.assertEqual(request.full_url, DECISION_ENDPOINT)
            self.assertEqual(request.get_header("Authorization"), "Bearer account-fixture")
            body = json.loads(request.data)
            self.assertEqual(body["model"], DECISION_MODEL)
            count = len(json.loads(body["state"])["papers"])
            self.assertEqual(len(body["questions"]), count * 5)
            requested_groups.append(count)
            return fixture_jev_response(body, DECISION_MODEL)

        with (patch.dict(os.environ, PRODUCT_ENV, clear=True),
              patch.object(jev_scoring, "build_opener") as opener):
            opener.return_value.open.side_effect = respond
            result = pipeline.score(session, "fixture")
        self.assertCountEqual(requested_groups, [3, 3, 2])
        self.assertEqual(result["jev"]["request_groups"], 3)
        self.assertEqual(result["jev"]["backend"], "scholarseed")
        self.assertEqual(result["applied"], 8)
        self.assertEqual(result["jev"]["models"], [DECISION_MODEL])

    def test_gateway_requires_answers_from_each_part_of_a_split_paper(self):
        conditions = [{"id": f"c{index}", "text": f"Condition {index}"} for index in range(5)]
        scope = {"conditions": conditions, "logic": {"and": [item["id"] for item in conditions]}}
        for failure in (None, "missing-answer", "http-error"):
            with self.subTest(failure=failure):
                session = self.session("extreme")
                state.change_scope(session, scope)
                pipeline.enable(session, "gpt-6", "low")
                state.add_papers(session, [{"title": "Fixture paper", "arxiv_id": "2601.00001"}])
                requests = []

                def respond(request, timeout):
                    body = json.loads(request.data)
                    body["state"] = json.loads(body["state"])
                    requests.append(body)
                    reply = json.load(fixture_jev_response(body, "decision-model"))
                    if failure == "missing-answer":
                        if len(requests) == 1:
                            reply["answers"]["refute_evidence_4"] = {"type": "choice", "choice": "no_evidence"}
                        else:
                            reply["answers"].clear()
                    if failure == "http-error" and len(requests) == 2:
                        raise HTTPError(DECISION_ENDPOINT, 400, "fixture error", {}, None)
                    return io.BytesIO(json.dumps(reply).encode())

                with (patch.dict(os.environ, PRODUCT_ENV, clear=True),
                      patch.object(jev_scoring, "build_opener") as opener):
                    opener.return_value.open.side_effect = respond
                    result = pipeline.score(session, "split")
                self.assertEqual([len(body["questions"]) for body in requests], [16, 1])
                self.assertEqual(requests[0]["state"], requests[1]["state"])
                self.assertEqual(requests[0]["questions"].keys() & requests[1]["questions"].keys(), set())
                self.assertEqual(result["jev"]["request_groups"], 2)
                receipt_path, = (Path(session) / "raw-scoring").glob("*.json")
                raw = json.loads(json.loads(receipt_path.read_text(encoding="utf-8"))["raw_text"])
                self.assertEqual([audit["request"] for audit in raw["jev_responses"]], requests)
                self.assertEqual(result["applied"], int(failure is None))
                self.assertEqual(result["jev"]["unfinished"], int(failure is not None))
                if failure is None:
                    self.assertEqual([row["verdict"] for row in raw["results"][0]["condition_evidence"]],
                                     ["support"] * len(conditions))
                else:
                    self.assertEqual(raw["results"], [])

    def test_extreme_runs_a_managed_search_and_stops_on_exhaustion(self):
        session = self.session("extreme")
        enabled = pipeline.enable(session, "gpt-6", "low")
        for key in ("remaining_seconds", "retrieval_headroom_seconds"):
            self.assertIsNone(enabled["schedule"][key])
        self.assertIsNone(enabled["budget"]["deadline_epoch"])
        self.assertEqual(enabled["yield"]["config"], yield_stop.configuration("stop", 5))
        self.assertEqual(enabled["schedule"]["dispatch_limit"], 30)
        json.dumps(enabled, allow_nan=False)
        state.ensure_active(state.read_state(session), now=time.time() + 366 * 24 * 60 * 60)

        def fetch(query, directory, batch_id, deadline):
            self.assertTrue(math.isfinite(deadline))
            return {"query": query, "request_key": "fixture", "status": "success", "parsed_count": 1,
                    "returned_count": 1, "raw_path": None,
                    "papers": [{"title": "A fixture paper", "arxiv_id": "2601.00001",
                                "abstract": "The paper matches the fixture."}]}

        def respond(request, timeout):
            self.assertEqual(timeout, 15)
            self.assertEqual(request.full_url, DECISION_ENDPOINT)
            self.assertEqual(request.get_header("Authorization"), "Bearer account-fixture")
            body = json.loads(request.data)
            self.assertEqual(body["model"], DECISION_MODEL)
            return fixture_jev_response(body, DECISION_MODEL)

        with (patch.dict(os.environ, PRODUCT_ENV, clear=True),
              patch.object(search_round.sources, "fetch", side_effect=fetch),
              patch.object(jev_scoring, "build_opener", return_value=SimpleNamespace(open=respond))):
            result = jev_pipeline.run(session, {"queries": [{"source": "arxiv", "query": "fixture"}]})
        self.assertEqual(result["counts"]["relevant"], 1)
        self.assertEqual(result["stop_reason"], "plan_drained")
        self.assertTrue(result["needs_source_plan"])
        self.assertIsNone(state.read_state(session)["stop_reason"])
        self.assertGreaterEqual(pipeline.metrics(session)["research_elapsed_seconds"], 0)

        receipt = delivery.finish(session, reason="no_executable_paths")
        self.assertTrue(receipt["delivered"])
        self.assertEqual(receipt["stop_reason"], "no_executable_paths")
        self.assertIsNone(receipt["research_deadline_epoch"])
        self.assertAlmostEqual(receipt["delivery_deadline_epoch"] - receipt["research_stopped_at_epoch"], 120)
        self.assertEqual(receipt["frozen_revision"], receipt["exported_revision"])

    def test_failed_extreme_freeze_can_be_retried_as_user_stop(self):
        session = self.session("extreme")
        with self.assertRaisesRegex(ValueError, "explicit stop reason"):
            delivery.finish(session)
        with patch.object(state, "freeze_for_delivery", side_effect=TimeoutError("test lock contention")):
            failed = delivery.finish(session, reason="user_stop")
        self.assertEqual(failed["phase"], "finish_failed")
        self.assertFalse(failed["delivered"])
        self.assertIsNone(state.read_state(session)["stop_reason"])
        receipt = delivery.finish(session, reason="user_stop")
        self.assertTrue(receipt["delivered"])
        self.assertEqual(receipt["stop_reason"], "user_stop")
        self.assertEqual(delivery.finish(session)["frozen_revision"], receipt["frozen_revision"])

    def test_late_receipt_cannot_publish_as_current_after_resume(self):
        session = self.session("extreme")
        stopped = state.stop_run(session, reason="user_stop")
        pointer = Path(session) / "delivery.json"
        previous_pointer = pointer.read_bytes()
        frozen = state.read_state(session)
        receipt = {"run_id": frozen["run_id"], "phase": "finished", "segment_id": 1,
                   "export_succeeded": True, "frozen_revision": stopped["frozen_revision"],
                   "delivered": True, "exported_revision": stopped["frozen_revision"],
                   "artifacts": {"metadata.json": "fixture"},
                   "started_at_epoch": frozen["budget"]["started_at_epoch"],
                   "research_stopped_at_epoch": frozen["delivery"]["research_stopped_at_epoch"],
                   "delivery_deadline_epoch": frozen["delivery"]["delivery_deadline_epoch"],
                   "ended_at_epoch": time.time()}
        atomic_write = state._atomic_json_write

        def resume_at_history_write(path, value, *args, **kwargs):
            if Path(path).name == "receipt-segment-1.json":
                state.resume_state(session)
            return atomic_write(path, value, *args, **kwargs)

        with (patch.object(state, "_checkpoint"),
              patch.object(state, "_atomic_json_write", side_effect=resume_at_history_write)):
            delivery._write_receipt(session, receipt)
        self.assertEqual(pointer.read_bytes(), previous_pointer)
        self.assertEqual(state.read_state(session)["budget"]["segment_id"], 2)
        late_failure = dict(receipt, export_succeeded=False)
        self.assertEqual(delivery._write_receipt(session, late_failure), receipt)
        history = delivery._read_json(Path(session) / "delivery/receipt-segment-1.json")
        self.assertEqual(history, receipt)

    def test_status_does_not_present_previous_receipt_or_heartbeat_as_current(self):
        session = self.session("extreme")
        receipt = delivery.finish(session, reason="user_stop")
        self.assertTrue(receipt["delivered"])
        with patch.object(state, "_checkpoint"):
            state.resume_state(session)
        self.assertEqual(delivery._read_json(Path(session) / "delivery.json")["segment_id"], 1)
        state._atomic_json_write(Path(session) / "delivery/watcher.json", {
            "segment_id": 1, "heartbeat_at_epoch": time.time()})
        status = delivery.status(session)
        self.assertEqual(status["segment_id"], 2)
        self.assertIsNone(status["delivery"])
        self.assertIsNone(status["latest"])
        self.assertFalse(status["watcher_heartbeat_recent"])

    def test_late_checkpoint_does_not_label_new_segment_export_as_old(self):
        session = self.session("extreme")
        history_path = Path(session) / "delivery/receipt-segment-1.json"
        previous = history_path.read_bytes()
        publish = delivery._publish_bounded

        def publish_newer_first(path, snapshot, deadline):
            state.stop_run(path, reason="user_stop")
            state.resume_state(path)
            publish(path, state.read_state(path), deadline)
            exported = publish(path, snapshot, deadline)
            self.assertEqual(exported["segment_id"], 2)
            self.assertEqual(exported["publication_status"], "superseded")
            return exported

        with (patch.object(state, "_checkpoint"),
              patch.object(delivery, "_publish_bounded", side_effect=publish_newer_first)):
            self.assertIsNone(delivery.checkpoint(session, force=True))
        self.assertEqual(history_path.read_bytes(), previous)
        status = delivery.status(session)
        self.assertEqual(status["segment_id"], 2)
        self.assertIsNone(status["delivery"])
        self.assertEqual(status["latest"]["segment_id"], 2)

    def test_status_distinguishes_verified_recovery_from_finished_receipt(self):
        session = self.session("extreme")
        checkpoint = delivery.checkpoint(session, force=True)
        finished = delivery.finish(session, reason="user_stop")
        Path(finished["artifacts"]["report.md"]).write_text("Corrupted fixture", encoding="utf-8")
        status = delivery.status(session)
        self.assertEqual(status["delivery"]["exported_revision"], finished["exported_revision"])
        self.assertEqual(status["latest"]["revision"], checkpoint["exported_revision"])
        self.assertEqual(status["latest"]["artifacts"], checkpoint["artifacts"])
        self.assertTrue(status["latest"]["recovered"])

    def test_damaged_checkpoint_receipt_does_not_block_stop_or_status(self):
        session = self.session("extreme")
        receipt_path = Path(session) / "delivery/receipt-segment-1.json"
        bad_receipt = b"{"
        receipt_path.write_bytes(bad_receipt)
        status = delivery.status(session)
        self.assertIsNone(status["delivery"])
        self.assertIsNotNone(status["latest"])
        self.assertEqual(status["receipt_error"]["type"], "JSONDecodeError")
        finished = delivery.finish(session, reason="user_stop")
        self.assertTrue(finished["delivered"])
        self.assertTrue(finished["receipt_persisted"])
        self.assertEqual(state.read_state(session)["stop_reason"], "user_stop")
        self.assertEqual(delivery.status(session)["delivery"]["phase"], "finished")
        self.assertEqual(Path(finished["quarantined_receipt"]).read_bytes(), bad_receipt)

    def test_watcher_retries_transient_finish_io_without_reopening_research(self):
        session = self.session("extreme")
        state.stop_run(session, reason="user_stop")
        finish = delivery.finish
        retries = []

        def delayed_finish(*args, **kwargs):
            retries.append(True)
            if len(retries) == 1:
                raise PermissionError("fixture")
            return finish(*args, **kwargs)

        with (patch.object(delivery, "finish", side_effect=delayed_finish),
              patch.object(delivery.time, "sleep")):
            result = delivery.watch(session, 1, "fixture")
        self.assertEqual(len(retries), 2)
        self.assertTrue(result["delivered"])
        self.assertEqual(result["stop_reason"], "user_stop")

    def test_watcher_retries_timed_freeze_instead_of_acknowledging_unfrozen_state(self):
        session = self.session("quick", started_at_epoch=time.time() - 301)
        freeze = state.freeze_for_delivery
        calls = []

        def delayed_freeze(*args, **kwargs):
            calls.append(True)
            if len(calls) == 1:
                raise PermissionError("fixture")
            return freeze(*args, **kwargs)

        with (patch.object(state, "freeze_for_delivery", side_effect=delayed_freeze),
              patch.object(delivery.time, "sleep")):
            result = delivery.watch(session, 1, "fixture")
        self.assertEqual(len(calls), 2)
        self.assertTrue(result["delivered"])
        self.assertEqual(state.read_state(session)["delivery"]["phase"], "frozen")

    def test_damaged_finished_receipt_recovers_verified_export_after_deadline(self):
        now = time.time()
        session = self.session("extreme", started_at_epoch=now - 300)
        frozen = state.freeze_for_delivery(session, reason="user_stop", now=now - 200)
        verified = delivery._publish_bounded(session, frozen, time.time() + 5)
        path = Path(session) / "delivery/receipt-segment-1.json"
        path.write_text("{", encoding="utf-8")
        with patch.object(delivery, "_publish_bounded") as publish:
            recovered = delivery.finish(session, reason="user_stop")
        publish.assert_not_called()
        self.assertTrue(recovered["delivered"])
        self.assertTrue(recovered["fallback"])
        self.assertTrue(recovered["delivery_window_exceeded"])
        self.assertEqual(recovered["exported_revision"], verified["revision"])
        self.assertIsNone(recovered["unincorporated_revision"])
        self.assertEqual(recovered["delivery_deadline_epoch"], frozen["delivery"]["delivery_deadline_epoch"])

    def test_damaged_receipt_does_not_allow_budget_limit_before_deadline(self):
        session = self.session("quick")
        path = Path(session) / "delivery/receipt-segment-1.json"
        path.write_text("{", encoding="utf-8")
        with self.assertRaises(ValueError):
            delivery.finish(session, reason="budget_limit")
        self.assertEqual(path.read_text(encoding="utf-8"), "{")
        self.assertIsNone(state.read_state(session)["stop_reason"])

    def test_structurally_invalid_finished_receipt_is_not_returned_as_success(self):
        session = self.session("extreme")
        prior = delivery.finish(session, reason="user_stop")
        prior.pop("delivery_deadline_epoch")
        path = Path(session) / "delivery/receipt-segment-1.json"
        state._atomic_json_write(path, prior)
        self.assertEqual(delivery.status(session)["receipt_error"]["message"],
                         "finished delivery receipt requires a finite delivery_deadline_epoch")
        repaired = delivery.finish(session, reason="user_stop")
        self.assertTrue(repaired["delivered"])
        self.assertIn("delivery_deadline_epoch", repaired)
        self.assertEqual(json.loads(Path(repaired["quarantined_receipt"]).read_text(encoding="utf-8")), prior)

    def test_verified_fallback_supersedes_a_known_broken_success_after_deadline(self):
        now = time.time()
        session = self.session("extreme", started_at_epoch=now - 300)
        checkpoint = delivery.status(session)["delivery"]
        frozen = state.freeze_for_delivery(session, reason="user_stop", now=now - 200)
        exported = delivery._publish_bounded(session, frozen, time.time() + 5)
        prior = {**exported, "phase": "finished", "export_succeeded": True, "delivered": True,
                 "frozen_revision": frozen["revision"], "exported_revision": exported["revision"],
                 "started_at_epoch": frozen["budget"]["started_at_epoch"],
                 "research_stopped_at_epoch": frozen["delivery"]["research_stopped_at_epoch"],
                 "delivery_deadline_epoch": frozen["delivery"]["delivery_deadline_epoch"],
                 "ended_at_epoch": frozen["delivery"]["research_stopped_at_epoch"]}
        delivery._write_receipt(session, prior)
        Path(exported["artifacts"]["report.md"]).write_text("Damaged fixture", encoding="utf-8")
        result = delivery.finish(session, reason="user_stop")
        self.assertTrue(result["delivered"])
        self.assertTrue(result["fallback"])
        self.assertTrue(result["delivery_window_exceeded"])
        self.assertEqual(result["exported_revision"], checkpoint["exported_revision"])
        self.assertEqual(result["artifacts"], checkpoint["artifacts"])
        self.assertEqual(delivery.status(session)["delivery"]["exported_revision"], result["exported_revision"])

    def test_completion_requires_finished_receipt_with_measured_timing(self):
        session = self.session("extreme")
        checkpoint = delivery.checkpoint(session, force=True)
        self.assertIsNone(checkpoint["delivery_deadline_epoch"])
        with self.assertRaisesRegex(ValueError, "finished receipt"):
            delivery.record_completion(session, checkpoint)
        finished = delivery.finish(session, reason="user_stop")
        incomplete = dict(finished, delivery_deadline_epoch=None)
        with self.assertRaisesRegex(ValueError, "delivery_deadline_epoch"):
            delivery.record_completion(session, incomplete)
        with self.assertRaisesRegex(ValueError, "positive segment_id"):
            delivery.record_completion(session, dict(finished, segment_id=None))
        wrong_run = delivery.record_completion(session, dict(finished, run_id="another-run"))
        self.assertFalse(wrong_run["receipt_persisted"])
        self.assertEqual(delivery.status(session)["delivery"]["run_id"], finished["run_id"])
        late = delivery.record_completion(session, finished, ended_at=finished["delivery_deadline_epoch"] + 1)
        self.assertTrue(late["delivery_window_exceeded"])

    def test_watch_recovers_transient_failures_then_refreshes_without_mtime_change(self):
        session = self.session("extreme")
        active = state.read_state(session)
        stopped = dict(active, stop_reason="user_stop")
        with (patch.object(delivery, "_control", side_effect=[PermissionError("busy"), active, active, stopped]),
              patch.object(delivery, "_state_stamp", return_value=42),
              patch.object(delivery, "_write_heartbeat", side_effect=[PermissionError("busy"), None]),
              patch.object(delivery, "_record_error") as report,
              patch.object(delivery, "checkpoint"),
              patch.object(delivery, "finish", return_value={"delivered": True}) as finish,
              patch.object(delivery.time, "sleep"),
              patch.object(delivery, "WATCHER_HEARTBEAT_INTERVAL", 0)):
            self.assertTrue(delivery.watch(session, 1, "watch-test")["delivered"])
        finish.assert_called_once_with(session, reason="user_stop", segment_id=1)
        self.assertEqual(report.call_count, 2)

    def test_watch_records_a_structurally_invalid_state_and_stops_after_bounded_retries(self):
        session = self.session("quick")
        path = Path(state.state_path(session))
        path.write_text('{"schema_version": 0}', encoding="utf-8")
        original = path.read_bytes()
        with (patch.object(delivery, "WATCHER_RETRY_LIMIT", 2),
              patch.object(delivery.time, "sleep") as wait):
            result = delivery.watch(session, 1, "fixture")
        wait.assert_called_once()
        self.assertEqual(result["phase"], "watch_failed")
        self.assertFalse(result["delivered"])
        error = json.loads((Path(session) / "delivery/last-error.json").read_bytes())
        self.assertEqual(error["error"]["type"], "ValueError")
        self.assertEqual(path.read_bytes(), original)

    def test_watch_rejects_malformed_current_control_before_heartbeat_or_retiring(self):
        for field in ("budget", "revision", "segment_id", "deadline_epoch", "run_id"):
            with self.subTest(field=field):
                session = self.session("quick")
                value = state.read_state(session)
                if field == "budget":
                    value["budget"] = None
                elif field == "segment_id":
                    value["budget"][field] = "1"
                elif field == "deadline_epoch":
                    value["budget"][field] = None
                else:
                    del value[field]
                path = Path(state.state_path(session))
                state._atomic_json_write(path, value)
                original = path.read_bytes()
                with (patch.object(delivery, "WATCHER_RETRY_LIMIT", 2),
                      patch.object(delivery.time, "sleep") as wait):
                    result = delivery.watch(session, 1, "fixture")
                wait.assert_called_once()
                self.assertEqual(result["phase"], "watch_failed")
                self.assertFalse(result["delivered"])
                directory = Path(session) / "delivery"
                self.assertFalse((directory / "watcher.json").exists())
                error = delivery._read_json(directory / "last-error.json")
                self.assertEqual(error["operation"], "watch")
                self.assertEqual(error["error"]["type"], "ValueError")
                self.assertEqual(path.read_bytes(), original)

    def test_watch_persistent_read_failure_is_bounded(self):
        session = self.session("extreme")
        with (patch.object(delivery, "_control", side_effect=PermissionError("busy")) as control,
              patch.object(delivery.time, "sleep"),
              patch.object(delivery, "WATCHER_RETRY_LIMIT", 2)):
            result = delivery.watch(session, 1, "watch-test")
        self.assertEqual(result["phase"], "watch_failed")
        self.assertFalse(result["supervised"])
        self.assertEqual(control.call_count, 2)
        self.assertEqual(delivery._read_json(Path(session) / "delivery/last-error.json")["operation"], "watch")

    def test_start_rejects_stale_or_other_segment_heartbeat(self):
        session = self.session("extreme")
        directory = Path(session) / "delivery"
        for segment, age in ((1, 60), (2, 0)):
            with self.subTest(segment=segment, age=age):
                state._atomic_json_write(directory / "watcher.json", {
                    "segment_id": segment, "heartbeat_at_epoch": time.time() - age})
                with state.file_lock(str(directory / ".watcher-1.lock")):
                    pending = delivery.start(session)
                    self.assertFalse(pending["supervised"])
                    self.assertEqual(pending["status"], "watcher_start_pending")

    def test_watcher_start_timeout_reaps_an_unclaimed_owned_child(self):
        session = self.session("quick")
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
        try:
            with (patch.object(delivery, "checkpoint"),
                  patch.object(delivery, "WATCHER_START_TIMEOUT", .05),
                  patch.object(delivery.subprocess, "Popen", return_value=child) as spawn):
                result = delivery.start(session)
            spawn.assert_called_once()
            self.assertFalse(result["supervised"])
            self.assertEqual(result["status"], "background_watcher_unavailable")
            self.assertIsNotNone(child.poll())
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=3)

    def test_watcher_start_timeout_leaves_a_claimed_child_and_reports_its_pid(self):
        session = self.session("quick")
        directory = Path(session) / "delivery"
        lease = directory / ".watcher-1.lock"
        marker = directory / "fixture-lease-acquired"
        owned = []
        real_popen = subprocess.Popen
        script = (
            "import sys, time\nfrom pathlib import Path\nsys.path.insert(0, sys.argv[1])\nimport state\n"
            "with state.file_lock(sys.argv[2]):\n    Path(sys.argv[3]).touch()\n    time.sleep(30)\n"
        )
        def spawn(*args, **kwargs):
            child = real_popen([sys.executable, "-c", script, str(Path(delivery.__file__).parent),
                                str(lease), str(marker)])
            owned.append(child)
            limit = time.monotonic() + 5
            while not marker.exists() and child.poll() is None and time.monotonic() < limit:
                time.sleep(.01)
            self.assertTrue(marker.exists())
            return child
        try:
            with (patch.object(delivery, "checkpoint"),
                  patch.object(delivery, "WATCHER_START_TIMEOUT", .05),
                  patch.object(delivery.subprocess, "Popen", side_effect=spawn)):
                result = delivery.start(session)
            child, = owned
            self.assertFalse(result["supervised"])
            self.assertEqual(result["status"], "watcher_start_pending")
            self.assertEqual(result["watcher_pid"], child.pid)
            self.assertIsNone(child.poll())
        finally:
            for child in owned:
                if child.poll() is None:
                    child.kill()
                    child.wait(timeout=3)

    def test_old_watcher_cannot_overwrite_resumed_segment_heartbeat(self):
        session = self.session("extreme")
        publish = delivery._write_heartbeat

        def resume_before_publish(directory, snapshot, nonce, now):
            state.stop_run(session, reason="user_stop")
            state.resume_state(session)
            publish(directory, state.read_state(session), "new-watcher", now)
            publish(directory, snapshot, nonce, now)

        with patch.object(delivery, "_write_heartbeat", side_effect=resume_before_publish):
            self.assertEqual(delivery.watch(session, 1, "old-watcher"), {"superseded_segment": True})
        status = delivery.status(session)
        self.assertEqual(status["watcher"]["nonce"], "new-watcher")
        self.assertTrue(status["watcher_heartbeat_recent"])

    def test_doctor_persists_the_same_sanitized_report_it_prints(self):
        session = self.session("extreme")
        output = io.StringIO()
        report_path = Path(session) / "doctor-report.json"
        fixture_token = "fixture-diagnostic-value"
        with (patch.dict(os.environ, {DECISION_CREDENTIAL: fixture_token}),
              patch.object(sys, "argv", ["doctor", "--live", "--source", "paperhub", "--output-dir", session]),
              patch.object(doctor, "probe", return_value={"ok": True, "error_detail": fixture_token}),
              redirect_stdout(output)):
            self.assertEqual(doctor.main(), 0)
        printed = json.loads(output.getvalue())
        self.assertEqual(json.loads(report_path.read_text(encoding="utf-8")), printed)
        self.assertEqual(printed["probes"]["paperhub"]["error_detail"], "[REDACTED]")

    def test_export_error_tails_redact_whole_diagnostic(self):
        session = self.session("extreme")
        fixture_token = "fixture-sensitive-looking-value"
        with patch.dict(os.environ, {DECISION_CREDENTIAL: fixture_token}):
            for runner, limit, error in (
                (lambda: delivery._latest(session, state.read_state(session)["run_id"]), 1500, ValueError),
                (lambda: delivery._publish_bounded(session, state.read_state(session), time.time() + 5), 2000, RuntimeError),
            ):
                with self.subTest(limit=limit):
                    output = SimpleNamespace(returncode=1, stderr=fixture_token + "x" * (limit - 8))
                    with patch.object(delivery.subprocess, "run", return_value=output):
                        with self.assertRaises(error) as raised:
                            runner()
                    self.assertNotIn(fixture_token[-8:], str(raised.exception))


if __name__ == "__main__":
    unittest.main()
