"""Offline tests of research presets, untimed work and explicit delivery."""
import io
import json
import math
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import delivery
import jev_pipeline
import jev_scoring
import paperhub
import pipeline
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
            selected = next(key for key in choices if key != "no_evidence")
        elif "no_evidence" in choices:
            selected = "no_evidence"
        else:
            selected = next(iter(choices))
        answers[name] = {"type": "choice", "choice": selected}
    return io.BytesIO(json.dumps({"answers": answers, "model": model}).encode())


class ResearchModeTests(unittest.TestCase):
    def session(self, mode=None, **budget):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        state.init_state(directory.name, "Find fixture papers", mode=mode, **budget)
        return directory.name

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
        self.assertEqual(requested_groups, [3, 3, 2])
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
                raw = json.loads(json.loads(receipt_path.read_text())["raw_text"])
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

        class FixtureOpener:
            def open(self, request, timeout):
                assert timeout == 15
                assert request.full_url == DECISION_ENDPOINT
                assert request.get_header("Authorization") == "Bearer account-fixture"
                body = json.loads(request.data)
                assert body["model"] == DECISION_MODEL
                return fixture_jev_response(body, DECISION_MODEL)

        with (patch.dict(os.environ, PRODUCT_ENV, clear=True),
              patch.object(search_round.sources, "fetch", side_effect=fetch),
              patch.object(jev_scoring, "build_opener", return_value=FixtureOpener())):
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
