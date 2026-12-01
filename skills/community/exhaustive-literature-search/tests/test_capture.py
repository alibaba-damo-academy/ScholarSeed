"""Offline regression tests for segment admission and recoverable raw captures."""

from concurrent.futures import ThreadPoolExecutor
from http.client import BadStatusLine, IncompleteRead
import json
import os
from pathlib import Path
import stat
import sys
from tempfile import TemporaryDirectory
from threading import Event, current_thread
import time
import unittest
from unittest.mock import MagicMock, patch
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import doctor
import external_import
import finalize
import jev_pipeline
import pipeline
import scheduler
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

    def test_detail_batches_report_unreturned_requested_ids(self):
        atom = ('<feed xmlns="http://www.w3.org/2005/Atom"><entry>'
                '<id>https://arxiv.org/abs/2401.00001v2</id><title>Paper one</title></entry></feed>')
        openalex = json.dumps({"results": [{"id": "https://openalex.org/W123", "title": "Paper one"}]})
        for source, ids, body in (
                ("arxiv", ["2401.00001", "2401.00002"], atom),
                ("openalex", ["w123", "https://openalex.org/W124"], openalex)):
            with self.subTest(source=source):
                query = sources.normalize_query({"source": source, "mode": "papers", "ids": ids})
                result = sources.parse_envelope({"query": query, "complete": True,
                                                 "attempts": [{"status": 200, "body": body}]})
                self.assertEqual(result["parsed_count"], 1)
                self.assertEqual(result["status"], "partial")
                self.assertEqual(result["missing_ids"], ids[1:])
                empty = sources.parse_envelope({"query": query, "complete": True, "attempts": [{
                    "status": 200, "body": ('<feed xmlns="http://www.w3.org/2005/Atom"/>' if source == "arxiv"
                                            else '{"results": []}'),
                }]})
                self.assertNotEqual(empty["status"], "success")
                self.assertEqual(empty["missing_ids"], ids)

    def test_arxiv_detail_request_and_capture_use_one_normalized_identity(self):
        original = "https://WWW.ARXIV.ORG/PDF/math.gt/0301001V2.PDF"
        query = sources.normalize_query({"source": "arxiv", "mode": "papers", "ids": [original]})
        request = sources.request_spec(query)
        self.assertEqual(parse_qs(urlsplit(request["url"]).query)["id_list"], ["math.GT/0301001v2"])
        body = ('<feed xmlns="http://www.w3.org/2005/Atom"><entry>'
                '<id>https://arxiv.org/abs/math.GT/0301001v2</id><title>Fixture</title></entry></feed>')
        result = sources.parse_envelope({"query": query, "complete": True,
                                         "attempts": [{"status": 200, "body": body}]})
        self.assertEqual(result["status"], "success")
        self.assertEqual(state.source_binding.locator("https://arxiv.org:443/abs/math.GT/0301001v2"),
                         "arxiv:math.gt/0301001")
        self.assertEqual(state._aliases({"arxiv_id": "math.GT/0301001v2"}), ["arxiv:math.gt/0301001"])

    def test_arxiv_legacy_ids_do_not_use_condensed_matter_metadata_subclasses(self):
        query = sources.normalize_query({"source": "arxiv", "mode": "papers", "ids": ["cond-mat/0201001"]})
        self.assertEqual(parse_qs(urlsplit(sources.request_spec(query)["url"]).query)["id_list"], ["cond-mat/0201001"])
        invalid = sources.normalize_query({"source": "arxiv", "mode": "papers", "ids": ["cond-mat.stat-mech/0201001"]})
        with self.assertRaisesRegex(ValueError, "invalid arXiv identifier"):
            sources.request_spec(invalid)

    def test_literature_locators_recognize_europe_pmc_article_routes(self):
        for url in ("https://europepmc.org/articles/PMC123456",
                    "https://europepmc.org/article/PMC/123456"):
            with self.subTest(url=url):
                self.assertEqual(finalize.paper_list._article_locator(url), "pmc:PMC123456")

    def test_openalex_publication_provenance_ignores_incomplete_older_observations(self):
        record = {"title": "Fixture article", "authors": ["Author"], "openalex_id": "W123",
                  "type": "preprint", "identity_locations": ["https://arxiv.org/abs/2401.00001"]}
        paper = {**record, "observations": [None, {"provenance": {"source": "openalex"}},
                                           {"provenance": {"source": "openalex"}, "record": record}]}
        paper_list = finalize.paper_list
        aliases = set(state._aliases(record))
        self.assertEqual(list(paper_list._openalex_aliases(
            paper, aliases, state.source_binding.title_key(paper["title"]), expanded_pmc=True)), ["arxiv:2401.00001"])
        self.assertTrue(paper_list._openalex_type(paper, {"preprint"}))

    def test_legacy_doctor_probe_journal_is_not_recovered_as_search_evidence(self):
        body = ('<feed xmlns="http://www.w3.org/2005/Atom"><entry>'
                '<id>https://arxiv.org/abs/1706.03762</id><title>Diagnostic example</title></entry></feed>')
        with patch.object(transport, "_paced_request", return_value={"status": 200, "body": body}):
            probe = doctor.probe("arxiv", self.session / "raw", time.time() + 5)
        raw_path = Path(probe["raw_path"])
        saved = raw_path.read_bytes()
        self.assertTrue(probe["ok"])
        self.assertEqual(search_round.recover(self.session)["recovered"], [])
        self.assertEqual(state.read_state(self.session)["pool"], {})
        self.assertEqual(raw_path.read_bytes(), saved)

    def test_running_plan_records_when_state_disappears(self):
        register = state.register_source_plan
        def register_then_remove(*args, **kwargs):
            registered = register(*args, **kwargs)
            Path(state.state_path(self.session)).unlink()
            return registered
        plan = {"batch_id": "no-state", "queries": [self.query]}
        with (patch.object(state, "register_source_plan", side_effect=register_then_remove),
              patch.object(search_round, "_fetch_active") as fetch):
            result = search_round.run_plan(self.session, plan)
        fetch.assert_not_called()
        self.assertEqual(result["stop_reason"], "state_missing")
        recorded = json.loads(Path(result["plan_path"]).read_text(encoding="utf-8"))
        self.assertEqual(recorded["not_started"], [self.query])
        self.assertEqual(recorded["stop_reason"], "state_missing")

    def test_scheduler_admission_uses_one_decision_and_identity_index(self):
        state.add_papers(self.session, [{"title": "A known paper", "arxiv_id": "2401.00001"}])
        snapshot = state.read_state(self.session)
        hydrate = sources.normalize_query({"source": "arxiv", "mode": "papers", "ids": ["2401.00001"]})
        with (patch.object(scheduler, "decide", wraps=scheduler.decide) as decide,
              patch.object(scheduler, "_pool_aliases", wraps=scheduler._pool_aliases) as aliases):
            admission = scheduler.QueryAdmission(snapshot)
            for query in (self.query, hydrate, hydrate, self.query):
                admission.guard(query)
            self.assertTrue(admission.is_hydration(hydrate))
        self.assertEqual(decide.call_count, 1)
        self.assertEqual(aliases.call_count, 1)

    def test_source_plan_does_not_reload_unchanged_state_on_each_idle_wait(self):
        pipeline.enable(self.session, "gpt-6", "low", allowed_sources=["arxiv"], yield_policy="off")
        plan = {"batch_id": "bounded-idle", "queries": [
            {"source": "arxiv", "query": "large page", "limit": 80},
            {"source": "arxiv", "query": "waiting page", "limit": 50},
        ]}
        read_state = state._read_state_file
        wait_for_first = search_round.wait
        coordinator = current_thread()
        started, release = Event(), Event()
        self.addCleanup(release.set)
        reads, reads_during_idle = [], []
        calls = []

        def read(session):
            if current_thread() is coordinator:
                reads.append(session)
            return read_state(session)

        def provider(*args, **kwargs):
            calls.append(1)
            if len(calls) == 1:
                started.set()
                if not release.wait(5):
                    raise AssertionError("source worker not released")
            return {"status": 200, "body": '<feed xmlns="http://www.w3.org/2005/Atom"/>'}

        def observe(futures, **kwargs):
            if not started.wait(5):
                raise AssertionError("source worker never admitted")
            reads_during_idle.append(len(reads))
            if len(reads_during_idle) < 4:
                return set(), set(futures)
            release.set()
            return wait_for_first(futures, **kwargs)

        with (patch.object(state, "_read_state_file", side_effect=read),
              patch.object(transport, "_paced_request", side_effect=provider),
              patch.object(search_round, "wait", side_effect=observe)):
            result = search_round.run_plan(self.session, plan, workers=2)
        self.assertEqual(len(set(reads_during_idle[:4])), 1)
        self.assertEqual(calls, [1, 1])
        self.assertEqual([row["status"] for row in result["operations"]], ["success", "success"])

    def test_web_evidence_filters_resolve_each_provenance_set_once(self):
        blocks = [{"text": "first"}, {"text": "second"}]
        passages = [{"text": "record one"}, {"text": "record two"}]
        paper = {"evidence_blocks": blocks, "evidence": passages}
        with (patch.object(state, "_verified_blocks", return_value=blocks) as verified,
              patch.object(state, "_primary_passages", return_value=passages) as primary):
            self.assertFalse(state._unverified_web_evidence(paper))
            verified.assert_called_once_with(paper)
            primary.assert_called_once_with(paper)
        with (patch.object(state, "confirmation_blocked", return_value=False),
              patch.object(state, "has_native_web", return_value=True),
              patch.object(state, "_verified_blocks", return_value=blocks[:1]) as verified,
              patch.object(state, "_primary_passages", return_value=passages[:1]) as primary):
            worker = state.worker_paper(paper)
        verified.assert_called_once_with(paper)
        primary.assert_called_once_with(paper)
        self.assertEqual(worker["evidence_blocks"], blocks[:1])
        self.assertEqual(worker["evidence"], passages[:1])

    @unittest.skipIf(os.name == "nt", "directory fsync uses POSIX file descriptors")
    def test_failed_directory_sync_does_not_hide_a_visible_atomic_write(self):
        sync_file = os.fsync
        def sync(descriptor):
            if stat.S_ISDIR(os.fstat(descriptor).st_mode):
                raise OSError("directory sync unavailable in this fixture")
            return sync_file(descriptor)
        paths = [self.session / name for name in ("state-fixture.json", "raw-fixture.json")]
        with (patch.object(os, "fsync", side_effect=sync),
              self.assertLogs("state", level="WARNING") as observed):
            state._atomic_json_write(paths[0], {"saved": True})
            transport.atomic_json(paths[1], {"saved": True})
        self.assertEqual(len(observed.output), 2)
        for path in paths:
            self.assertTrue(json.loads(path.read_text(encoding="utf-8"))["saved"])

    def test_native_web_binding_requires_the_owning_run_context(self):
        result = external_import.import_envelope(self.session, {
            "batch_id": "local-evidence", "source": "native_web", "parse_status": "complete",
            "raw_response": "Fixture paper (https://example.org/paper)\nEvidence excerpt.",
            "papers": [{"source_block": 0}],
        })
        paper_id, = result["paper_ids"]
        snapshot = state.read_state(self.session)
        paper = snapshot["pool"][paper_id]
        self.assertEqual(paper["binding_status"], "bound")
        self.assertTrue(state.confirmation_blocked(paper))
        with state.binding_verification_context(self.session):
            self.assertFalse(state.confirmation_blocked(paper))
            with TemporaryDirectory() as separate_run, state.binding_verification_context(separate_run):
                self.assertTrue(state.confirmation_blocked(paper))
            self.assertFalse(state.confirmation_blocked(paper))
        exported = finalize.build_results(snapshot, session_dir=self.session)
        self.assertEqual(exported["source_binding_pending_ids"], [])

    def test_manual_identity_merge_cannot_retire_the_only_bound_candidate(self):
        envelope = {"source": "native_web", "parse_status": "complete",
                    "raw_response": "A rainfall model (https://example.org/paper)\nCaptured passage."}
        pending = external_import.import_envelope(self.session, {
            **envelope, "batch_id": "pending-citation", "papers": [{"title": "A rainfall model"}],
        })["paper_ids"][0]
        bound = external_import.import_envelope(self.session, {
            **envelope, "batch_id": "bound-citation", "papers": [{"source_block": 0}],
        })["paper_ids"][0]
        identity = {"reason": "same observed result", "evidence": "The capture contains the same title and page.",
                    "source": "https://example.org/paper"}
        with self.assertRaisesRegex(ValueError, "keep the verified"):
            state.merge_identities(self.session, pending, [bound], **identity)
        self.assertEqual(set(state.read_state(self.session)["pool"]), {pending, bound})
        state.merge_identities(self.session, bound, [pending], **identity)
        final = state.read_state(self.session)
        self.assertEqual(final["pool"][bound]["binding_status"], "bound")
        self.assertEqual(len(final["pool"][bound]["evidence_blocks"]), 1)
        self.assertEqual(final["merged_records"][pending]["binding_status"], "pending")

    def test_manual_identity_merge_keeps_both_captured_passages_and_the_active_receipt(self):
        paper_ids = []
        for suffix in ("repository", "journal"):
            imported = external_import.import_envelope(self.session, {
                "source": "native_web", "parse_status": "complete",
                "raw_response": f"A rainfall model (https://example.org/{suffix})\nPassage from {suffix}.",
                "batch_id": suffix, "papers": [{"source_block": 0}],
            })
            paper_ids.extend(imported["paper_ids"])
        keep, duplicate = paper_ids
        original = state.read_state(self.session)["pool"][keep]["source_binding_receipt"]
        state.mutate(self.session, lambda value: value["pool"][keep].pop("source_binding_receipts"))
        state.merge_identities(self.session, keep, [duplicate], reason="same result",
                               evidence="The repository and the journal list the same paper.",
                               source="https://example.org/journal")
        final = state.read_state(self.session)["pool"][keep]
        self.assertEqual(final["source_binding_receipt"], original)
        self.assertEqual(len(final["source_binding_receipts"]), 2)
        self.assertEqual(len(final["evidence_blocks"]), 2)
        with state.binding_verification_context(self.session):
            self.assertFalse(state.confirmation_blocked(final))

    def test_locally_blocked_hydration_does_not_consume_a_request_slot(self):
        state.add_papers(self.session, [{"title": "Fixture paper", "source": "paperhub", "source_id": "123"}])
        pipeline.enable(self.session, "gpt-6", "low")
        query = sources.normalize_query({"source": "paperhub", "mode": "papers", "ids": ["123"]})
        with (patch.dict(os.environ, {transport.PAPERHUB_CREDENTIAL: ""}),
              patch.object(transport, "_paced_request") as outbound):
            reply = search_round._fetch_active(self.session, 1, query, self.session / "raw", "local-guard", time.time() + 5)
        outbound.assert_not_called()
        self.assertEqual(reply["error_code"], "auth_missing")
        self.assertEqual(scheduler.decide(state.read_state(self.session))["hydration_requests_remaining"],
                         scheduler.HYDRATION_REQUEST_LIMIT)

    def test_manual_merge_preserves_verified_alias_for_future_imports(self):
        doi = "10.1234/rainfall-model"
        for keeper_source in ("native_web", "user_supplied"):
            with self.subTest(keeper_source=keeper_source), TemporaryDirectory() as session:
                state.init_state(session, "Identity alias fixture", mode="quick")
                keep_record = (
                    {"raw_response": "A rainfall model (https://arxiv.org/abs/2401.00001)\nCaptured abstract.",
                     "papers": [{"source_block": 0}]} if keeper_source == "native_web" else
                    {"raw_response": "A rainfall model. Catalogue abstract.",
                     "papers": [{"title": "A rainfall model", "source_id": "catalogue-paper",
                                 "abstract": "Catalogue abstract."}]}
                )
                keep, = external_import.import_envelope(session, {
                    **keep_record, "source": keeper_source, "parse_status": "complete", "batch_id": "keeper",
                })["paper_ids"]
                duplicate, = external_import.import_envelope(session, {
                    "source": "native_web", "parse_status": "complete", "batch_id": "duplicate",
                    "raw_response": f"A rainfall model (https://doi.org/{doi})\nJournal evidence.",
                    "papers": [{"source_block": 0}],
                })["paper_ids"]
                state.merge_identities(session, keep, [duplicate], reason="same paper",
                                       evidence="Both sources attest the same paper.", source=f"https://doi.org/{doi}")
                merged = state.read_state(session)["pool"][keep]
                self.assertIn("doi:" + doi, merged["aliases"])
                with state.binding_verification_context(session):
                    self.assertFalse(state.confirmation_blocked(merged))
                if keeper_source == "user_supplied":
                    self.assertEqual(merged["abstract"], "Catalogue abstract.")
                    self.assertNotIn("source_binding_receipt", merged)
                loaded = external_import.import_envelope(session, {
                    "source": "user_supplied", "parse_status": "complete", "batch_id": "same-doi",
                    "raw_response": f"A rainfall model, DOI {doi}.",
                    "papers": [{"title": "A rainfall model", "doi": doi}],
                })
                self.assertEqual(loaded["paper_ids"], [keep])
                final_pool = state.read_state(session)["pool"]
                self.assertEqual(set(final_pool), {keep})
                with state.binding_verification_context(session):
                    self.assertFalse(state.confirmation_blocked(final_pool[keep]))

    def test_hydration_http_rejection_still_consumes_a_request_slot(self):
        state.add_papers(self.session, [{"title": "Fixture paper", "source": "paperhub", "source_id": "123"}])
        pipeline.enable(self.session, "gpt-6", "low")
        query = sources.normalize_query({"source": "paperhub", "mode": "papers", "ids": ["123"]})
        with (patch.dict(os.environ, {transport.PAPERHUB_CREDENTIAL: "fixture"}),
              patch.object(transport, "_paced_request", return_value={"status": 400, "body": "{}"}) as outbound):
            reply = search_round._fetch_active(self.session, 1, query, self.session / "raw", "sent-request", time.time() + 5)
        outbound.assert_called_once()
        self.assertEqual(reply["attempts"], 1)
        self.assertEqual(scheduler.decide(state.read_state(self.session))["hydration_requests_remaining"],
                         scheduler.HYDRATION_REQUEST_LIMIT - 1)

    def test_native_summary_parses_one_capture_once(self):
        separator = "\n" + "-" * 80 + "\n"
        raw = separator.join(f"Paper {index} (https://example.org/papers/{index})\nCaptured evidence."
                             for index in range(4))
        external_import.import_envelope(self.session, {
            "batch_id": "multiple-records", "source": "native_web", "raw_response": raw,
            "papers": [{"source_block": index} for index in range(4)], "parse_status": "complete",
        })
        with patch.object(state.source_binding, "source_blocks", wraps=state.source_binding.source_blocks) as parse:
            summary = state.summary(self.session)
        self.assertEqual(summary["source_binding_pending_ids"], [])
        self.assertEqual(parse.call_count, 1)

    def test_identity_indexes_follow_updates_within_the_same_batch(self):
        initial = state.add_papers(self.session, [{"doi": "10.1234/first"}])
        first_id, = initial["paper_ids"]
        change = state.add_papers(self.session, [
            {"doi": "10.1234/first", "title": "Shared title"},
            {"doi": "10.1234/distinct", "title": "Shared title"},
            {"doi": "10.1234/distinct", "abstract": "Evidence for the second paper."},
        ])
        duplicate_id = change["paper_ids"][1]
        self.assertEqual(change["paper_ids"], [first_id, duplicate_id, duplicate_id])
        current = state.read_state(self.session)
        self.assertEqual(current["duplicate_suggestions"], [sorted([first_id, duplicate_id])])
        self.assertEqual(current["pool"][duplicate_id]["abstract"], "Evidence for the second paper.")

    def envelope(self, **fields):
        return {"batch_id": "external", "source": "user_supplied", "raw_response": "Offline source",
                "papers": [{"title": "Fixture paper"}], "parse_status": "complete", **fields}

    def test_legacy_external_replay_reads_commit_state_after_lock_admission(self):
        archived = self.envelope(segment_id=1, raw_response={"authorization": "older fixture value"})
        raw_path = self.session / "raw-external/external.json"
        transport.atomic_json(raw_path, archived)
        original = raw_path.read_bytes()
        before_commit = state._read_state_file(self.session)
        state.commit_batch(self.session, archived["batch_id"], archived["papers"], raw_path=str(raw_path),
                           provenance={"source": "user_supplied", "request": {}},
                           outcome={"status": "success", "parse_status": "complete", "parse_notes": "",
                                    "parsed_records": 1}, expected_segment_id=1)
        read_state_file = state._read_state_file
        initial = [before_commit]

        def read(session_dir):
            return initial.pop() if initial else read_state_file(session_dir)

        with patch.object(state, "_read_state_file", side_effect=read):
            replay = external_import.import_envelope(self.session, archived)
        self.assertTrue(replay["duplicate"])
        self.assertEqual(raw_path.read_bytes(), original)

    def test_conflicting_archived_plan_is_rejected_without_registering_it_after_resume(self):
        original = {"batch_id": "same", "queries": [{"source": "arxiv", "query": "original"}]}
        replacement = {"batch_id": "same", "queries": [{"source": "arxiv", "query": "different"}]}
        with patch.object(search_round, "_fetch_active", side_effect=PermissionError("offline fixture")):
            search_round.run_plan(self.session, original)
        archived = self.session / "plans/same.json"
        before = archived.read_bytes()
        state.stop_run(self.session, reason="user_stop")
        state.resume_state(self.session)
        with (patch.object(search_round, "_fetch_active") as fetch,
              self.assertRaisesRegex(ValueError, "belongs to different plan content")):
            search_round.run_plan(self.session, replacement)
        fetch.assert_not_called()
        self.assertNotIn("2:same", state.read_state(self.session)["source_plans"])
        self.assertEqual(archived.read_bytes(), before)

    def test_plan_id_leaves_room_for_generated_batch_suffix_before_registration(self):
        query = {"source": "arxiv", "query": "fixture"}
        long_id = "a" * 116
        with (patch.object(search_round, "_fetch_active") as fetch,
              self.assertRaisesRegex(ValueError, "generated query batch suffix")):
            search_round.run_plan(self.session, {"batch_id": long_id, "queries": [query]})
        fetch.assert_not_called()
        self.assertFalse((self.session / "plans").exists())
        self.assertEqual(state.read_state(self.session)["source_plans"], {})
        max_id = "a" * 115
        with patch.object(search_round, "_fetch_active", side_effect=PermissionError("offline fixture")):
            result = search_round.run_plan(self.session, {"batch_id": max_id, "queries": [query]})
        self.assertEqual(result["operations"][0]["batch_id"], max_id + "-0000")

    def test_year_filters_rejected_in_unsupported_modes_before_plan_registration(self):
        for source, mode, identifier, bound in (
            ("paperhub", "references", "123", "year_start"),
            ("paperhub", "papers", "123", "year_end"),
            ("arxiv", "papers", "1706.03762", "year_start"),
        ):
            with self.subTest(source=source, mode=mode):
                query = {"source": source, "mode": mode, "ids": [identifier], bound: 2020}
                with self.assertRaisesRegex(ValueError, f"{source}/{mode} does not support year filters"):
                    sources.request_spec(sources.normalize_query(query))
                with (patch.object(search_round, "_fetch_active") as fetch,
                      self.assertRaisesRegex(ValueError, "does not support year filters")):
                    search_round.run_plan(self.session, {"batch_id": "dated", "queries": [query]})
                fetch.assert_not_called()
        self.assertEqual(state.read_state(self.session)["source_plans"], {})
        self.assertFalse((self.session / "plans").exists())

    def test_year_filters_require_lossless_integer_conversion(self):
        for year in (2020.5, "2020.5", float("inf")):
            with self.subTest(year=year), self.assertRaisesRegex(ValueError, "year_start"):
                sources.normalize_query({**self.query, "year_start": year})
        self.assertEqual(sources.normalize_query({**self.query, "year_start": "2020",
                                                  "year_end": 2022.0})["year_end"], 2022)

    def test_arxiv_atom_parsing_applies_the_nesting_budget(self):
        fixture = ('<feed xmlns="http://www.w3.org/2005/Atom"><entry>'
                   '<id>https://arxiv.org/abs/2401.00001</id><title>Paper one</title></entry></feed>')
        with patch.object(sources, "ARXIV_XML_MAX_DEPTH", 3, create=True):
            self.assertEqual(sources._arxiv(fixture, self.query)["papers"][0]["title"], "Paper one")
        with (patch.object(sources, "ARXIV_XML_MAX_DEPTH", 2, create=True),
              self.assertRaisesRegex(ValueError, "arXiv feed exceeds XML depth limit")):
            sources._arxiv(fixture, self.query)

    def test_openalex_retains_valid_metadata_when_a_numeric_field_is_not_finite(self):
        source_query = {"source": "openalex", "query": "offline fixture"}
        document = ('{"results":[{"id":"https://openalex.org/W123","title":"First","cited_by_count":1e309},'
                    '{"id":"https://openalex.org/W124","title":"Second","cited_by_count":5}]}')
        with (patch.object(sources, "_openalex_free_quota", return_value=(None, None)),
              patch.object(transport, "_paced_request", return_value={"status": 200, "body": document})):
            operation, = search_round.run_plan(self.session, {"queries": [source_query]})["operations"]
        self.assertEqual(operation["status"], "partial")
        self.assertEqual(operation["added"], 2)
        self.assertIn("non-finite", operation["parsing_gaps"][0]["reason"])
        journal = json.loads(Path(operation["raw_path"]).read_text(encoding="utf-8"))
        self.assertEqual(journal["attempts"][0]["body"], document)
        pool = {row["title"]: row for row in state.read_state(self.session)["pool"].values()}
        self.assertIsNone(pool["First"].get("citation_count"))
        self.assertEqual(pool["Second"]["citation_count"], 5)

    def test_supported_year_filters_still_reach_provider_requests(self):
        years = {"year_start": 2020, "year_end": 2022}
        def request(query):
            return sources.request_spec(sources.normalize_query({**query, **years}))

        paperhub_request = request({"source": "paperhub", "mode": "title", "query": "fixture"})
        self.assertEqual({key: paperhub_request["json"][key] for key in years}, years)
        arxiv_request = request({"source": "arxiv", "query": "fixture"})
        arxiv_query = parse_qs(urlsplit(arxiv_request["url"]).query)["search_query"][0]
        self.assertIn("submittedDate:[202001010000 TO 202212312359]", arxiv_query)
        openalex_request = request({"source": "openalex", "mode": "references", "ids": ["W123"]})
        filters = parse_qs(urlsplit(openalex_request["url"]).query)["filter"][0]
        self.assertIn("from_publication_date:2020-01-01,to_publication_date:2022-12-31", filters)

    def test_legacy_queued_plan_with_unsupported_year_filter_reports_rejection(self):
        pipeline.enable(self.session, "gpt-6", "low", yield_policy="off")
        query = sources.normalize_query({"source": "arxiv", "mode": "papers",
                                         "ids": ["1706.03762"], "year_start": 2020})
        state.register_source_plan(self.session, "legacy-year", {
            "queries": [query], "batch_ids": ["legacy-year-0000"],
        }, 1, queued_for_jev=True)
        with (patch.object(jev_pipeline.jev_scoring, "configured_client"),
              patch.object(pipeline, "search", side_effect=AssertionError("unsupported plan reached dispatch")) as search):
            result = jev_pipeline.run(self.session)
        search.assert_not_called()
        self.assertEqual(result["errors"][0]["plan_id"], "legacy-year")
        self.assertIn("does not support year filters", result["errors"][0]["error"])
        self.assertEqual(result["schedule"]["continuations"], [])
        gap = result["schedule"]["continuation_gaps"][0]
        self.assertEqual(gap["from_plan_id"], "legacy-year")
        self.assertEqual(gap["from_plan_segment_id"], 1)

    def test_same_source_plan_has_only_one_writer_while_a_request_is_active(self):
        plan = {"batch_id": "shared-plan", "queries": [self.query]}
        entered, release = Event(), Event()
        self.addCleanup(release.set)
        reply = {"status": 200, "body": '<feed xmlns="http://www.w3.org/2005/Atom"/>'}

        def respond(*args, **kwargs):
            entered.set()
            release.wait(2)
            return reply

        with (patch.object(transport, "_paced_request", side_effect=respond) as request,
              patch.object(search_round, "PLAN_ADMISSION_LOCK_TIMEOUT", .15),
              ThreadPoolExecutor(max_workers=1) as executor):
            first = executor.submit(search_round.run_plan, self.session, plan)
            try:
                self.assertTrue(entered.wait(5))
                path = self.session / "plans/shared-plan.json"
                active = path.read_bytes()
                with self.assertRaises(TimeoutError):
                    search_round.run_plan(self.session, plan)
                self.assertEqual(path.read_bytes(), active)
            finally:
                release.set()
            finished = first.result(timeout=5)
        request.assert_called_once()
        self.assertEqual(finished["operations"][0]["status"], "success")
        self.assertEqual(json.loads(path.read_bytes())["operations"], finished["operations"])

    def test_partial_plan_replay_preserves_successful_history_and_only_returns_new_work(self):
        plan = {"batch_id": "resume-plan", "queries": [self.query, {**self.query, "query": "followup"}]}
        reply = {"status": 200, "body": '<feed xmlns="http://www.w3.org/2005/Atom"/>'}
        fetch = search_round._fetch_active

        def interrupted(session, segment, query, raw_dir, batch_id, deadline):
            if query["query"] == "followup":
                raise PermissionError("offline fixture")
            return fetch(session, segment, query, raw_dir, batch_id, deadline)

        with (patch.object(transport, "_paced_request", return_value=reply),
              patch.object(search_round, "_fetch_active", side_effect=interrupted)):
            first = search_round.run_plan(self.session, plan, workers=1)
        self.assertEqual([op["status"] for op in first["operations"]], ["success", "uncommitted"])
        with patch.object(transport, "_paced_request", return_value=reply) as request:
            replay = search_round.run_plan(self.session, plan, workers=1)
        request.assert_called_once()
        self.assertEqual([op["batch_id"] for op in replay["operations"]], ["resume-plan-0001"])
        report = Path(replay["plan_path"])
        archived = report.read_bytes()
        self.assertEqual(json.loads(archived)["operations"], [first["operations"][0], replay["operations"][0]])
        revision = state.read_state(self.session)["revision"]
        with patch.object(transport, "_paced_request") as request:
            repeated = search_round.run_plan(self.session, plan, workers=1)
        request.assert_not_called()
        self.assertEqual(repeated["operations"], [])
        self.assertEqual(report.read_bytes(), archived)
        self.assertEqual(state.read_state(self.session)["revision"], revision)

    def test_committed_source_failure_remains_visible_until_a_new_plan_succeeds(self):
        plan = {"batch_id": "failed-source", "queries": [self.query]}
        with patch.object(transport, "_paced_request", return_value={"status": 400, "body": ""}):
            failed = search_round.run_plan(self.session, plan)["operations"][0]
        self.assertEqual(failed["error_code"], "http_400")
        raw = Path(failed["raw_path"])
        original = raw.read_bytes()
        decision = scheduler.decide(state.read_state(self.session))
        self.assertEqual(decision["continuations"], [])
        self.assertEqual(decision["continuation_gaps"], [{
            "query": self.query, "from_plan_id": "failed-source", "from_plan_segment_id": 1,
            "from_batch_id": "failed-source-0000", "reason": "source_batch_failed",
            "status": "error", "error_code": "http_400",
        }])
        with patch.object(transport, "_paced_request") as request:
            replay = search_round.run_plan(self.session, plan)
            search_round.recover(self.session)
        request.assert_not_called()
        self.assertEqual(replay["skipped"][0]["reason"], "source_batch_already_committed")
        self.assertEqual(raw.read_bytes(), original)
        reply = {"status": 200, "body": '<feed xmlns="http://www.w3.org/2005/Atom"/>'}
        with patch.object(transport, "_paced_request", return_value=reply) as request:
            retried = search_round.run_plan(self.session, {**plan, "batch_id": "new-plan"})
        request.assert_called_once()
        self.assertEqual(retried["operations"][0]["status"], "success")
        self.assertEqual(scheduler.decide(state.read_state(self.session))["continuation_gaps"], [])
        self.assertEqual(raw.read_bytes(), original)

    def test_source_failure_is_not_offered_again_when_the_same_wire_query_is_queued(self):
        pipeline.enable(self.session, "gpt-6", "low", yield_policy="off")
        query = {"source": "arxiv", "mode": "papers", "ids": ["2401.00001"]}
        alias = {**query, "ids": ["https://arxiv.org/abs/2401.00001"]}
        with patch.object(transport, "_paced_request", return_value={"status": 400, "body": ""}):
            search_round.run_plan(self.session, {"batch_id": "failed-source", "queries": [query]})
        self.assertEqual(len(scheduler.decide(state.read_state(self.session))["continuation_gaps"]), 1)
        jev_pipeline.enqueue(self.session, {"queries": [alias]})
        decision = scheduler.decide(state.read_state(self.session))
        self.assertEqual([entry["query"]["ids"] for entry in decision["continuations"]], [alias["ids"]])
        self.assertEqual(decision["continuation_gaps"], [])

    def test_pipeline_search_does_not_register_an_old_plan_after_resume(self):
        pipeline.enable(self.session, "gpt-6", "low", yield_policy="off")
        plan = {"batch_id": "prior-plan", "queries": [self.query]}

        def resume_after_snapshot(session, kind, **metadata):
            if kind == "search_started":
                state.stop_run(session, "user_stop")
                state.resume_state(session)
                pipeline.enable(session, "gpt-6", "low", yield_policy="off")

        reply = {"status": 200, "body": '<feed xmlns="http://www.w3.org/2005/Atom"/>'}
        with (patch.object(pipeline, "note_event", side_effect=resume_after_snapshot),
              patch.object(transport, "_paced_request", return_value=reply) as request):
            with self.assertRaises(state.SupersededSegmentError):
                pipeline.search(self.session, plan)
        request.assert_not_called()
        self.assertEqual(state.read_state(self.session)["source_plans"], {})

    def test_recovery_preserves_legacy_unfiltered_journals_without_committing_them(self):
        query = sources.normalize_query({"source": "arxiv", "mode": "papers",
                                         "ids": ["1706.03762"], "year_start": 2020})
        preserved = {}
        for batch_id, complete in (("complete-old", True), ("partial-old", False)):
            raw_path = self.session / "raw" / (batch_id + ".json")
            transport.atomic_json(raw_path, {
                "format_version": 1, "batch_id": batch_id, "query": query,
                "request_key": batch_id, "complete": complete,
                "attempts": [{"status": 200, "body": '<feed xmlns="http://www.w3.org/2005/Atom"/>'}],
            })
            preserved[raw_path] = raw_path.read_bytes()
        with patch.object(sources, "parse_envelope") as parse:
            recovered = search_round.recover(self.session)
        parse.assert_not_called()
        self.assertEqual(recovered["recovered"], [])
        self.assertEqual([gap["error_type"] for gap in recovered["recovery_gaps"]],
                         ["UnsupportedYearFilterError"] * 2)
        self.assertTrue(all("does not support year filters" in gap["error"] for gap in recovered["recovery_gaps"]))
        self.assertEqual(state.read_state(self.session)["batches"], {})
        self.assertEqual({path: path.read_bytes() for path in preserved}, preserved)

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

    def test_external_import_sanitizes_structured_fields_before_journaling(self):
        envelope = self.envelope(request={"filters": {"api_key": "fixture", "year": 2025},
                                          "headers": {"Authorization": "fixture"}})
        imported = external_import.import_envelope(self.session, envelope)
        self.assertEqual(imported["added"], 1)
        path = self.session / "raw-external/external.json"
        saved = path.read_bytes()
        self.assertEqual(json.loads(saved)["request"],
                         {"filters": {"api_key": transport.REDACTED, "year": 2025},
                          "headers": {"Authorization": transport.REDACTED}})
        state_path = Path(state.state_path(self.session))
        original_state = state_path.read_bytes()
        with patch.object(state, "_checkpoint") as checkpoint:
            self.assertTrue(external_import.import_envelope(self.session, envelope)["duplicate"])
        checkpoint.assert_not_called()
        self.assertEqual(state_path.read_bytes(), original_state)
        self.assertEqual(path.read_bytes(), saved)

    def test_uncommitted_legacy_journal_that_needs_redaction_stays_read_only(self):
        path = self.session / "raw-external/external.json"
        legacy = self.envelope(request={"api_key": "legacy-placeholder"})
        transport.atomic_json(path, legacy)
        original = path.read_bytes()
        recovered = external_import.recover(self.session)["operations"][0]
        self.assertIn("needs redaction", recovered["error"])
        self.assertNotIn("external", state.read_state(self.session)["batches"])
        self.assertEqual(path.read_bytes(), original)
        imported = external_import.import_envelope(self.session, {**legacy, "batch_id": "replacement"})
        self.assertEqual(imported["added"], 1)
        batches = state.read_state(self.session)["batches"]
        self.assertEqual(batches["replacement"]["provenance"]["request"]["api_key"], transport.REDACTED)

    def test_recovery_reports_renamed_archive_without_creating_a_new_journal(self):
        path = self.session / "raw-external/renamed.json"
        transport.atomic_json(path, self.envelope())
        original = path.read_bytes()
        operation, = external_import.recover(self.session)["operations"]
        self.assertIn("does not match its filename", operation["error"])
        self.assertEqual(path.read_bytes(), original)
        self.assertFalse((path.parent / "external.json").exists())
        self.assertEqual(state.read_state(self.session)["batches"], {})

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

    def test_http_protocol_error_finishes_its_batch_and_search_continues(self):
        def respond(request, timeout):
            query = parse_qs(urlsplit(request.full_url).query)["search_query"][0]
            if "broken" in query:
                raise BadStatusLine("fixture diagnostic not for the journal")
            response = MagicMock(code=200, headers={}, _sock=None, fp=None, raw=None)
            response.read1.side_effect = [b'<feed xmlns="http://www.w3.org/2005/Atom"/>', b""]
            return response

        plan = {"batch_id": "protocol-error", "queries": [
            {"source": "arxiv", "query": "broken"},
            {"source": "arxiv", "query": "healthy"},
        ]}
        with (patch.dict(transport.INTERVALS, {"arxiv": 0}),
              patch.object(transport.urllib.request, "build_opener") as opener):
            opener.return_value.open.side_effect = respond
            result = search_round.run_plan(self.session, plan, workers=1)
        failed, healthy = result["operations"]
        self.assertEqual(failed["error_code"], "transport_error")
        self.assertEqual(healthy["status"], "success")
        self.assertEqual(result["stop_reason"], "batch_complete")
        raw_text = Path(failed["raw_path"]).read_text(encoding="utf-8")
        self.assertTrue(json.loads(raw_text)["complete"])
        self.assertIn("BadStatusLine", raw_text)
        self.assertNotIn("fixture diagnostic", raw_text)

    def test_incomplete_http_read_keeps_received_body_in_journal(self):
        secret = "redaction-fixture-secret"
        prefix = b"received prefix "
        partial = f"and partial {secret}".encode()
        response = MagicMock(code=200, headers={}, _sock=None, fp=None, raw=None)
        response.read1.side_effect = [prefix, IncompleteRead(partial + b" beyond limit")]
        with (patch.dict(os.environ, {transport.DECISION_CREDENTIAL: secret}),
              patch.object(transport, "MAX_BODY_BYTES", len(prefix) + len(partial) - 1),
              patch.object(transport.urllib.request, "build_opener") as opener):
            opener.return_value.open.return_value = response
            journal, _ = self.capture()
        self.assertTrue(journal["complete"])
        reply, = journal["attempts"]
        self.assertEqual(reply["status"], 200)
        self.assertEqual(reply["body"], "received prefix and partial [REDACTED]")
        self.assertTrue(reply["body_truncated"])
        self.assertEqual(reply["error_code"], "response_read_error")

    def test_bounded_incomplete_response_keeps_the_safe_prefix(self):
        marker = "offline-marker-value"
        prefix = b"Readable fixture content: "
        response = MagicMock(code=200, headers={}, _sock=None, fp=None, raw=None)
        response.read1.side_effect = [prefix, IncompleteRead(marker.encode("utf-8"))]
        with (patch.dict(os.environ, {transport.DECISION_CREDENTIAL: marker}),
              patch.object(transport, "MAX_BODY_BYTES", len(prefix) + 9),
              patch.object(transport.urllib.request, "build_opener") as opener):
            opener.return_value.open.return_value = response
            journal, _ = self.capture()
        reply, = journal["attempts"]
        self.assertEqual(reply["body"], prefix.decode("utf-8") + transport.REDACTED)
        self.assertTrue(reply["body_truncated"])

    def test_json_redaction_reuses_spellings_without_removing_abstract_positions(self):
        environment = dict.fromkeys(transport.KEY_NAMES, "")
        environment[transport.DECISION_CREDENTIAL] = "fixture key/encoded"
        document = {
            "abstract_inverted_index": {"authorization": [1]},
            "items": [{"label": "fixture key/encoded", "notes": "fixture%20key%2Fencoded",
                       "access_token": "placeholder"}],
        }
        with (patch.dict(os.environ, environment),
              patch.object(transport.urllib.parse, "quote", wraps=transport.urllib.parse.quote) as encode):
            result = json.loads(transport._redact_body(
                json.dumps(document), "application/json", preserve_word_indices=True))
        encode.assert_called_once()
        self.assertEqual(result, {
            "abstract_inverted_index": {"authorization": [1]},
            "items": [{"label": "[REDACTED]", "notes": "[REDACTED]", "access_token": "[REDACTED]"}],
        })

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

    def test_recovery_reports_a_bad_query_and_recovers_other_captures(self):
        reply = {"status": 200, "body": '<feed xmlns="http://www.w3.org/2005/Atom"/>'}
        with patch.object(transport, "_paced_request", return_value=reply):
            original, bad_path = self.capture("a-bad")
            self.capture("z-good")
        transport.atomic_json(bad_path, {**original, "query": None, "complete": False})
        bad_bytes = Path(bad_path).read_bytes()
        with patch.object(transport, "_paced_request") as request:
            recovered = search_round.recover(self.session)
        request.assert_not_called()
        self.assertEqual([item["batch_id"] for item in recovered["recovered"]], ["z-good"])
        self.assertEqual(recovered["recovery_gaps"], [{"raw_path": str(Path(bad_path).resolve()),
                                                       "error_type": "ValueError"}])
        self.assertEqual(Path(bad_path).read_bytes(), bad_bytes)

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

    def test_quota_deadline_reaches_the_parent_result_without_a_search_request(self):
        query = {"source": "openalex", "query": "fixture"}
        raw_dir = self.session / "raw"
        real_capture = transport.capture
        fixtures = {
            "before-attempt": {"error_code": "budget_limit", "attempts": []},
            "while-pacing": {"attempts": [{"status": None, "error_code": "budget_limit"}]},
            "unverified": {"attempts": [{"status": 503}]},
        }
        for batch_id, quota_journal in fixtures.items():
            with self.subTest(batch_id=batch_id):
                quota_path = str(raw_dir / f"quota-{batch_id}.json")
                def capture(item, spec, directory, capture_id, request_id, deadline, **options):
                    if item.get("mode") == "quota":
                        transport.atomic_json(quota_path, quota_journal)
                        return quota_journal, quota_path
                    return real_capture(item, spec, directory, capture_id, request_id, deadline, **options)
                with (patch.dict(os.environ, {transport.OPENALEX_CREDENTIAL: "offline-fixture"}),
                      patch.object(transport, "capture", side_effect=capture),
                      patch.object(transport, "_paced_request") as request):
                    result = sources.fetch(query, raw_dir, batch_id, time.time() + 8)
                request.assert_not_called()
                expected = "free_quota_unverified" if batch_id == "unverified" else "budget_limit"
                self.assertEqual(result["error_code"], expected)
                self.assertEqual(result["status"], "error" if batch_id == "unverified" else expected)
                saved = json.loads(Path(result["raw_path"]).read_bytes())
                self.assertEqual(saved["quota_raw_path"], quota_path)
                self.assertEqual(saved["attempts"], [])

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
