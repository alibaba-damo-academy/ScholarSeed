from __future__ import annotations

import asyncio
import base64
import copy
import json
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from apps.serve.tests.pdf import PageFixture, TextFixture, build_pdf
from service.literature.api import versions
from service.literature.service.overview import generate_preview
from service.literature.service.positions import position_preview
from service.platform.activity import Activities
from service.platform.inference import ModelInvocationResult, ModelInvocationStatus
from service.platform.pdf import PdfDocumentError


def pdf(text):
    return build_pdf(PageFixture(texts=(TextFixture(x=40, top=80, text=text),)))


class PreviewStore:
    def __init__(self, saved=None):
        self.saved = copy.deepcopy(saved)
        self.saves = []

    def version_preview(self, key):
        return copy.deepcopy(self.saved)

    def save_version_preview(self, key, result, *, regenerate):
        self.saves.append((key, result, regenerate))
        self.saved = copy.deepcopy(result)
        return result


class EmptyModel:
    def __init__(self):
        self.requests = []

    async def invoke(self, request, **kwargs):
        self.requests.append(request)
        return ModelInvocationResult(
            request.invocation_id,
            ModelInvocationStatus.COMPLETED,
            model_key=request.model_key,
            output_text=json.dumps({"findings": [], "impact": "uncertain"}),
        )


class PdfPreviewTests(unittest.TestCase):
    def test_preview_sends_both_original_pdf_files_without_extracted_candidate_text(self):
        before = pdf("We evaluated only one configuration and observed that errors increased.")
        after = pdf("We evaluated several configurations and observed that errors decreased.")
        model = EmptyModel()
        app = FastAPI()
        versions.register_version_routes(app, "/api", model=model, activities=Activities())
        with (
            patch.object(versions, "_pair", return_value=PreviewStore()),
            patch.object(versions, "request_owner_id", return_value="owner"),
            patch.object(versions, "request_user_id", return_value="user"),
            patch.object(
                versions.LiteratureAttachmentContent,
                "read_attachment",
                side_effect=[(before, None, "old"), (after, None, "new")],
            ),
        ):
            response = TestClient(app).post(
                "/api/literatures/paper/versions/old/new/preview",
                json={"regenerate": True, "language": "en"},
            )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(model.requests)
        self.assertEqual(len(model.requests[0].attachments), 2)
        self.assertEqual(
            [part.media_type for part in model.requests[0].attachments], ["application/pdf"] * 2
        )
        self.assertEqual(
            [base64.b64decode(part.data) for part in model.requests[0].attachments], [before, after]
        )
        self.assertNotIn("We evaluated only one", model.requests[0].input_text)
        self.assertEqual(len(model.requests[1].attachments), 0)
        self.assertIn("We evaluated only one", model.requests[1].input_text)
        for request in model.requests:
            self.assertFalse(request.thinking.enabled)
        self.assertEqual(response.json()["sections"], [])
        self.assertTrue(response.json()["saved"])

    def test_text_cache_is_preserved_but_requires_pdf_regeneration(self):
        saved = {"state": "changed", "preview": "Legacy extracted-text result", "sections": []}
        store, model = PreviewStore(saved), EmptyModel()
        app = FastAPI()
        versions.register_version_routes(app, "/api", model=model, activities=Activities())
        payload = pdf("An unchanged experiment description.")
        with (
            patch.object(versions, "_pair", return_value=store),
            patch.object(versions, "request_owner_id", return_value="owner"),
            patch.object(versions, "request_user_id", return_value="user"),
            patch.object(
                versions.LiteratureAttachmentContent,
                "read_attachment",
                side_effect=lambda *args, **kwargs: (payload, None, "revision"),
            ),
        ):
            client = TestClient(app)
            response = client.get("/api/literatures/paper/versions/old/new/saved-preview")
            self.assertEqual(response.status_code, 200)
            self.assertIsNone(response.json())
            self.assertEqual(store.saved, saved)
            self.assertEqual(store.saves, [])
            response = client.post(
                "/api/literatures/paper/versions/old/new/preview", json={"language": "en"}
            )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["input_format"], "pdf")
        self.assertEqual(len(model.requests), 2)
        self.assertTrue(store.saves[0][2])

    def test_verified_pdf_cache_is_reused_without_another_model_request(self):
        saved = {
            "state": "unchanged",
            "input_format": "pdf",
            "evidence_format": "native_lines",
            "sections": [],
            "saved": True,
        }
        store, model = PreviewStore(saved), EmptyModel()
        app = FastAPI()
        versions.register_version_routes(app, "/api", model=model, activities=Activities())
        payload = pdf("An unchanged experiment description.")
        with (
            patch.object(versions, "_pair", return_value=store),
            patch.object(versions, "request_owner_id", return_value="owner"),
            patch.object(
                versions.LiteratureAttachmentContent,
                "read_attachment",
                side_effect=lambda *args, **kwargs: (payload, None, "revision"),
            ),
        ):
            response = TestClient(app).post(
                "/api/literatures/paper/versions/old/new/preview", json={"language": "en"}
            )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), saved)
        self.assertEqual(model.requests, [])
        self.assertEqual(store.saves, [])

    def test_unmatched_evidence_fails_instead_of_returning_unboxed_sources(self):
        payload = pdf("The experiment used exactly the same configuration.")
        preview = {
            "sections": [
                {
                    "title": "Result",
                    "sentences": ["The configuration changed."],
                    "sources": {
                        side: {"page": 1, "text": "This quotation does not occur in the PDF."}
                        for side in ["original", "updated"]
                    },
                }
            ]
        }
        with self.assertRaises(PdfDocumentError):
            position_preview(preview, payload, payload)

    def test_validation_error_identifies_the_failing_finding_and_physical_page(self):
        payload = pdf("The experiment used exactly the same configuration.")
        valid = {
            "sources": {
                side: {
                    "page": 1,
                    "line_start": 1,
                    "line_end": 1,
                    "text": "The experiment used exactly the same configuration.",
                }
                for side in ["original", "updated"]
            }
        }
        invalid = copy.deepcopy(valid)
        invalid["sources"]["updated"]["text"] = "This quotation is absent."
        with self.assertRaisesRegex(PdfDocumentError, "finding=1:segment=0:page=1"):
            position_preview({"sections": [valid, invalid]}, payload, payload)

    def test_stored_coordinates_are_revalidated_against_native_lines(self):
        payload = pdf("The experiment used exactly the same configuration.")
        stale = [[0.8, 0.8, 0.9, 0.9]]
        preview = {
            "sections": [
                {
                    "sources": {
                        side: {
                            "page": 1,
                            "text": "The experiment used exactly the same configuration.",
                            "line_start": 1,
                            "line_end": 1,
                            "quads": stale,
                        }
                        for side in ["original", "updated"]
                    }
                }
            ]
        }
        saved = copy.deepcopy(preview)
        located = position_preview(preview, payload, payload)
        self.assertEqual(preview, saved)
        for source in located["sections"][0]["sources"].values():
            self.assertGreater(source.get("line_start", 0), 0)
            self.assertNotEqual(source["quads"], stale)

    def test_native_ranges_preserve_wrapped_words_and_cache_revalidation(self):
        payload = build_pdf(
            PageFixture(
                texts=(
                    TextFixture(40, 80, "The cross-validation perfor-"),
                    TextFixture(40, 100, "mance increased."),
                )
            )
        )
        preview = {
            "sections": [
                {
                    "sources": {
                        side: {"page": 1, "line_start": 1, "line_end": 1}
                        for side in ("original", "updated")
                    }
                }
            ]
        }
        result = position_preview(preview, payload, payload)
        for source in result["sections"][0]["sources"].values():
            self.assertEqual(len(source["quads"]), 2)
            self.assertIn("cross-validation", source["text"])
        self.assertEqual(position_preview(result, payload, payload), result)

    def test_out_of_bounds_range_is_rejected_even_when_cached_text_matches(self):
        payload = pdf("The same result.")
        preview = {
            "sections": [
                {
                    "sources": {
                        side: {
                            "page": 1,
                            "line_start": 1,
                            "line_end": 999,
                            "text": "The same result.",
                        }
                        for side in ("original", "updated")
                    }
                }
            ]
        }
        with self.assertRaisesRegex(PdfDocumentError, "source_line_range_invalid"):
            position_preview(preview, payload, payload)


OLD_TEXT = "The experiment used a one-hour budget for every framework."
NEW_TEXT = "The experiment used a four-hour budget for every framework."


def finding(old_page=1, old_text=OLD_TEXT, new_page=1, new_text=NEW_TEXT):
    return {
        "title": "Evaluation budget changed",
        "summary": "The experiment uses a four-hour budget.",
        "category": "method",
        "sources": {
            "original": {"segments": [{"page": old_page, "text": old_text}]},
            "updated": {"segments": [{"page": new_page, "text": new_text}]},
        },
    }


def answer(row):
    return {"findings": [row], "impact": "extension"}


def line_answer(row=None, *, original=((1, 1, 1),), updated=((1, 1, 1),)):
    row = copy.deepcopy(row or finding())
    for side, ranges in (("original", original), ("updated", updated)):
        row["sources"][side]["segments"] = [
            {"page": page, "line_start": start, "line_end": end} for page, start, end in ranges
        ]
    return answer(row)


class SequenceModel(EmptyModel):
    def __init__(self, outputs, failed=False, audit_output=None, scope_output=None):
        super().__init__()
        self.outputs = list(outputs)
        self.failed = failed
        self.audit_output = audit_output
        self.scope_output = scope_output
        self.last_output = None

    async def invoke(self, request, **kwargs):
        self.requests.append(request)
        # Audit fixtures preserve the last stage response unless a regression
        # supplies an explicit correction; they do not consume a repair fixture.
        phase = json.loads(request.input_text).get("phase")
        if phase in ("audit", "scope"):
            specific = self.audit_output if phase == "audit" else self.scope_output
            output = specific if specific is not None else self.last_output
        else:
            output = self.outputs.pop(0) if self.outputs else None
        self.last_output = output
        return ModelInvocationResult(
            request.invocation_id,
            ModelInvocationStatus.FAILED if self.failed else ModelInvocationStatus.COMPLETED,
            model_key=request.model_key,
            output_text=json.dumps(output) if output is not None else "",
            error_code="model_pdf_input_unsupported" if self.failed else "",
        )


class PdfGenerationTests(unittest.TestCase):
    def test_focused_repair_preserves_other_verified_findings(self):
        after = build_pdf(
            PageFixture(
                texts=(
                    TextFixture(40, 80, NEW_TEXT),
                    TextFixture(
                        40, 110, "Small number of instances but more than 731 features prefer B."
                    ),
                )
            )
        )
        bad = finding()
        bad.update(title="Branch comparison", summary="For more than 731 features B is preferred.")
        correct = copy.deepcopy(bad)
        correct["summary"] = (
            "For a small number of instances and more than 731 features B is preferred."
        )
        reviewed = line_answer()
        reviewed["findings"].extend(line_answer(bad, updated=((1, 2, 2),))["findings"])
        model = SequenceModel(
            [answer(finding()), reviewed, line_answer(correct, updated=((1, 2, 2),))]
        )
        result = self.generate(model, after=after)
        self.assertEqual(
            [p["title"] for p in result["sections"]],
            ["Evaluation budget changed", "Branch comparison"],
        )
        self.assertEqual(result["sections"][0]["sentences"], [finding()["summary"]])
        self.assertEqual(result["sections"][1]["sentences"], [correct["summary"]])
        request = model.requests[4]
        data = json.loads(request.input_text)
        self.assertEqual(len(data["draft"]["findings"]), 1)
        self.assertEqual(data["repair_target"]["original_finding_index"], 1)
        self.assertEqual(data["validation_errors"][0]["finding"], 0)
        self.assertIn("Small number of instances", str(data["validation_errors"]))
        self.assertNotEqual(request.model_key, model.requests[1].model_key)

    def test_model_can_drop_only_the_unsupported_repair_target(self):
        after = build_pdf(
            PageFixture(
                texts=(
                    TextFixture(40, 80, NEW_TEXT),
                    TextFixture(
                        40, 110, "Small number of instances but more than 731 features prefer B."
                    ),
                )
            )
        )
        bad = finding()
        bad.update(title="Branch comparison", summary="For more than 731 features B is preferred.")
        reviewed = line_answer()
        reviewed["findings"].extend(line_answer(bad, updated=((1, 2, 2),))["findings"])
        model = SequenceModel(
            [answer(finding()), reviewed, {"findings": [], "impact": "uncertain"}]
        )
        result = self.generate(model, after=after)
        self.assertEqual(len(result["sections"]), 1)
        self.assertEqual(result["sections"][0]["title"], "Evaluation budget changed")
        self.assertEqual(result["state"], "changed")

    def test_feature_threshold_claim_keeps_its_own_sample_scope_after_bounded_repair(self):
        for language, cutoff in (("en", "731"), ("zh", "2467")):
            with self.subTest(language=language):
                evidence = (
                    "For very wide datasets with a similarly small number of instances "
                    f"but more than {cutoff} features, method B is preferred."
                )
                incomplete = finding()
                incomplete.update(
                    title="Branch comparison" if language == "en" else "分支比较",
                    summary=(
                        f"Small datasets prefer A. For wide datasets with more than {cutoff} features, B is preferred."
                        if language == "en"
                        else f"小样本数据偏好A。特征数超过{cutoff}的宽数据偏好B。"
                    ),
                )
                complete = copy.deepcopy(incomplete)
                complete["summary"] = (
                    f"For wide datasets with a small number of instances and more than {cutoff} features, B is preferred."
                    if language == "en"
                    else f"样本数较少且特征数超过{cutoff}的宽数据偏好B。"
                )
                model = SequenceModel(
                    [answer(incomplete), line_answer(incomplete), line_answer(complete)]
                )
                result = self.generate(model, after=pdf(evidence), language=language)
                self.assertEqual(result["sections"][0]["sentences"], [complete["summary"]])
                repair = json.loads(model.requests[4].input_text)
                self.assertEqual(
                    repair["validation_errors"][0]["code"], "missing_conjunctive_scope"
                )
                self.assertIn(cutoff, str(repair["validation_errors"]))
                self.assertEqual(len(model.requests), 5)

    def test_feature_threshold_scope_accepts_an_explicit_instance_bound(self):
        evidence = (
            "In this branch a small number means at most 400 instances. "
            "For wide datasets with a small number of instances but more than 731 features, "
            "method B is preferred."
        )
        row = finding()
        row["summary"] = "For at most 400 instances and more than 731 features, B is preferred."
        model = SequenceModel([answer(row), line_answer(row)])
        result = self.generate(model, after=pdf(evidence))
        self.assertEqual(result["sections"][0]["sentences"], [row["summary"]])
        self.assertEqual(len(model.requests), 4)

    def test_focused_scope_check_publishes_parent_condition_and_metric_denominator(self):
        before = build_pdf(
            *[
                PageFixture(texts=(TextFixture(40, 80, text),))
                for text in (
                    "The earlier efficiency comparison.",
                    "Related original context.",
                    "Unrelated original page.",
                    "Global counterevidence must remain in the novelty audit.",
                )
            ]
        )
        after = build_pdf(
            *[
                PageFixture(texts=(TextFixture(40, 80, text),))
                for text in (
                    "The following comparison applies to the small-sample branch.",
                    "For wide inputs B obtains twice the ESS per gradient evaluation.",
                    "Other branches prefer A.",
                    "An unrelated appendix.",
                )
            ]
        )
        incomplete = finding()
        incomplete["summary"] = "For wide inputs B obtains twice the ESS."
        complete = copy.deepcopy(incomplete)
        complete["summary"] = (
            "Within the small-sample branch, wide inputs give B twice the ESS per gradient evaluation."
        )
        model = SequenceModel(
            [answer(incomplete), line_answer(incomplete, updated=((2, 1, 1),))],
            scope_output=line_answer(complete, updated=((1, 1, 1), (2, 1, 1))),
        )
        result = self.generate(model, before=before, after=after)
        self.assertEqual(result["sections"][0]["sentences"], [complete["summary"]])
        scope = json.loads(model.requests[3].input_text)
        self.assertEqual(scope["phase"], "scope")
        self.assertNotEqual(model.requests[3].model_key, model.requests[1].model_key)
        self.assertEqual([p["page"] for p in scope["documents"][0]["pages"]], [1, 2])
        self.assertEqual([p["page"] for p in scope["documents"][1]["pages"]], [1, 2, 3])
        self.assertIn("small-sample branch", model.requests[3].input_text)
        self.assertIn("per gradient evaluation", model.requests[3].input_text)
        novelty = json.loads(model.requests[2].input_text)
        self.assertEqual(len(novelty["documents"][0]["pages"]), 4)
        self.assertTrue(all(request.thinking.enabled is False for request in model.requests))

    def test_final_audit_reads_parent_context_and_can_correct_a_missing_intersection(self):
        updated = build_pdf(
            PageFixture(
                texts=(TextFixture(40, 80, "The following branch requires small samples."),)
            ),
            PageFixture(texts=(TextFixture(40, 80, "Within that branch, wide samples prefer B."),)),
            PageFixture(texts=(TextFixture(40, 80, "Other branches prefer A."),)),
        )
        incomplete = finding()
        incomplete["summary"] = "Wide samples prefer B."
        complete = copy.deepcopy(incomplete)
        complete["summary"] = "Within the small-sample branch, wide samples prefer B."
        model = SequenceModel(
            [answer(incomplete), line_answer(incomplete, updated=((2, 1, 1),))],
            audit_output=line_answer(complete, updated=((1, 1, 1), (2, 1, 1))),
        )
        result = self.generate(model, after=updated)
        self.assertEqual(result["sections"][0]["sentences"], [complete["summary"]])
        audit = json.loads(model.requests[2].input_text)
        self.assertEqual(audit["phase"], "audit")
        self.assertNotEqual(model.requests[2].model_key, model.requests[0].model_key)
        self.assertFalse(model.requests[2].thinking.enabled)
        self.assertEqual([p["page"] for p in audit["documents"][1]["pages"]], [1, 2, 3])
        self.assertIn("requires small samples", model.requests[2].input_text)

    def test_audit_retains_the_complete_original_for_uncited_counterevidence(self):
        before = build_pdf(
            PageFixture(texts=(TextFixture(40, 80, "Method A already uses joint optimization."),)),
            PageFixture(texts=(TextFixture(40, 80, "Other background."),)),
            PageFixture(texts=(TextFixture(40, 80, "More background."),)),
            PageFixture(texts=(TextFixture(40, 80, "The earlier resource address."),)),
        )
        draft = finding()
        draft["summary"] = "The update introduces Method A."
        verified = finding()
        verified["summary"] = "The experiment uses a four-hour budget."
        model = SequenceModel(
            [answer(draft), line_answer(draft, original=((4, 1, 1),))],
            audit_output=line_answer(verified, original=((4, 1, 1),)),
        )
        self.generate(model, before=before)
        audit = json.loads(model.requests[2].input_text)
        self.assertIn("Method A already uses joint optimization", model.requests[2].input_text)
        self.assertEqual([p["page"] for p in audit["documents"][0]["pages"]], [1, 2, 3, 4])

    def test_pdf_draft_is_audited_against_complete_native_documents_and_returns_line_ids(self):
        before = build_pdf(
            PageFixture(texts=(TextFixture(40, 80, OLD_TEXT),)),
            PageFixture(texts=(TextFixture(40, 80, "The same mode already existed."),)),
        )
        after = build_pdf(
            PageFixture(texts=(TextFixture(40, 80, NEW_TEXT),)),
            PageFixture(
                texts=(TextFixture(40, 80, "The result excludes explicitly selected presets."),)
            ),
        )
        reviewed = finding()
        for source in reviewed["sources"].values():
            source["segments"] = [{"page": 1, "line_start": 1, "line_end": 1}]
        model = SequenceModel([answer(finding()), answer(reviewed)])
        result = self.generate(model, before=before, after=after)
        self.assertIsNotNone(result)
        self.assertEqual(len(model.requests[0].attachments), 2)
        self.assertEqual(len(model.requests[1].attachments), 0)
        review = json.loads(model.requests[1].input_text)
        self.assertEqual(len(review["documents"][0]["pages"]), 2)
        self.assertEqual(len(review["documents"][1]["pages"]), 2)
        self.assertIn("same mode already existed", str(review["documents"][0]))
        self.assertIn("excludes explicitly selected presets", str(review["documents"][1]))
        for source in result["sections"][0]["sources"].values():
            self.assertEqual(source["line_start"], 1)
            self.assertTrue(source["quads"])

    def test_native_review_does_not_receive_unverified_draft_claims_to_copy(self):
        draft = finding()
        draft["summary"] = "The original preferred method A in all other cases."
        model = SequenceModel([answer(draft), line_answer()])
        result = self.generate(model)
        self.assertIsNotNone(result)
        review = json.loads(model.requests[1].input_text)
        self.assertNotIn(draft["summary"], model.requests[1].input_text)
        self.assertEqual(
            review["candidate_topics"],
            [{"title": draft["title"], "category": draft["category"]}],
        )
        self.assertEqual(len(review["documents"]), 2)

    def test_native_line_reference_materializes_text_without_model_transcription(self):
        payload = pdf(OLD_TEXT)
        preview = {
            "sections": [
                {
                    "sources": {
                        side: {"page": 1, "line_start": 1, "line_end": 1}
                        for side in ("original", "updated")
                    }
                }
            ]
        }
        result = position_preview(preview, payload, payload)
        self.assertEqual(result["sections"][0]["sources"]["original"]["text"], OLD_TEXT)

    def generate(self, model, before=None, after=None, language="en"):
        return asyncio.run(
            generate_preview(
                before or pdf(OLD_TEXT),
                after or pdf(NEW_TEXT),
                model,
                owner="owner",
                user="user",
                language=language,
            )
        )

    def test_review_replaces_draft_and_publishes_native_coordinates_on_both_sides(self):
        draft = finding()
        draft["title"] = "Unreviewed draft"
        model = SequenceModel([answer(draft), line_answer()])
        result = self.generate(model)
        self.assertEqual(result["sections"][0]["title"], "Evaluation budget changed")
        self.assertEqual(len(model.requests), 4)
        for side in ["original", "updated"]:
            source = result["sections"][0]["sources"][side]
            self.assertEqual(source["page"], 1)
            self.assertTrue(source["quads"])
        self.assertEqual(result["input_format"], "pdf")

    def test_advisory_70_target_allows_up_to_200_in_both_languages(self):
        for language, words, title in (
            ("en", 100, "Evaluation budget changed"),
            ("en", 197, "Evaluation budget changed"),
            ("zh", 100, "范围更新"),
            ("zh", 195, "范围更新"),
        ):
            with self.subTest(language=language, size=words):
                detailed = finding()
                detailed["title"] = title
                detailed["summary"] = (
                    " ".join(["result"] * words) + "." if language == "en" else "结" * words + "。"
                )
                model = SequenceModel([answer(detailed), line_answer(detailed)])
                result = self.generate(model, language=language)
                self.assertEqual(result["sections"][0]["sentences"], [detailed["summary"]])
                self.assertEqual(len(model.requests), 4)

    def test_length_repair_receives_the_exact_remaining_summary_budget(self):
        for language, title, summary, unit, title_size in (
            ("en", "Evaluation budget changed", " ".join(["result"] * 198) + ".", "words", 3),
            ("zh", "范围更新", "结" * 196 + "。", "characters", 4),
        ):
            with self.subTest(language=language):
                oversized = finding()
                oversized.update(title=title, summary=summary)
                model = SequenceModel([answer(oversized), line_answer(oversized), line_answer()])
                result = self.generate(model, language=language)
                self.assertIsNotNone(result)
                repair = json.loads(model.requests[4].input_text)
                feedback = repair["validation_errors"][0]
                self.assertEqual(feedback["finding"], 0)
                self.assertEqual(feedback["maximum_total"], 200)
                self.assertEqual(feedback["total_length"], 201)
                self.assertEqual(feedback["unit"], unit)
                self.assertEqual(feedback["maximum_summary_with_current_title"], 200 - title_size)
                self.assertEqual(len(model.requests[4].attachments), 0)

    def test_verified_old_new_values_are_not_rejected_by_wording(self):
        before = pdf("The random forest performance is normalized to minus one.")
        after = pdf(
            "The random forest performance is normalized to zero, and the best framework to one."
        )
        for language, title, summary in (
            (
                "en",
                "Normalization changed",
                "The original version used -1 for random forest; the updated version uses 0 for random forest and 1 for the best framework.",
            ),
            ("zh", "归一化基线更新", "旧版随机森林缩放值为-1，新版改为0，最佳框架为1。"),
        ):
            with self.subTest(language=language):
                row = finding()
                row.update(title=title, summary=summary)
                model = SequenceModel([answer(row), line_answer(row)])
                result = self.generate(model, before=before, after=after, language=language)
                self.assertIsNotNone(result)
                self.assertEqual(result["sections"][0]["sentences"], [summary])
                self.assertEqual(len(model.requests), 4)

    def test_method_does_not_inherit_an_unrelated_year_from_its_quotation(self):
        after = pdf(
            "The random forest performance is normalized to zero. Some framework versions ran in September of 2021."
        )
        row = finding()
        row.update(
            title="Normalization changed",
            summary="The random forest performance is normalized to zero.",
        )
        model = SequenceModel([answer(row), line_answer(row)])
        result = self.generate(model, after=after)
        self.assertIsNotNone(result)
        self.assertEqual(result["sections"][0]["sentences"], [row["summary"]])
        self.assertEqual(len(model.requests), 4)

    def test_updated_facts_can_reference_the_original_method_and_reused_data(self):
        row = finding()
        row["summary"] = "The updated analysis retains the original method and reuses earlier data."
        model = SequenceModel([answer(row), line_answer(row)])
        self.assertEqual(self.generate(model)["sections"][0]["sentences"], [row["summary"]])
        self.assertEqual(len(model.requests), 4)

    def test_review_must_retain_an_explicit_year_in_the_supported_result_scope(self):
        after = pdf("For frameworks evaluated in 2024 under both budgets, total errors decrease.")
        incomplete = finding(
            new_text="For frameworks evaluated in 2024 under both budgets, total errors decrease."
        )
        incomplete.update(
            title="Error trend",
            summary="Total errors decrease for frameworks evaluated under both budgets.",
            category="result",
        )
        complete = copy.deepcopy(incomplete)
        complete["summary"] = (
            "Total errors decrease for frameworks evaluated in 2024 under both budgets."
        )
        model = SequenceModel([answer(incomplete), line_answer(incomplete), line_answer(complete)])
        result = self.generate(model, after=after)
        self.assertIn("2024", result["sections"][0]["sentences"][0])
        self.assertEqual(len(model.requests), 5)
        feedback = json.loads(model.requests[4].input_text)["validation_errors"][0]
        self.assertEqual(feedback["required_values"], ["2024"])

    def test_time_scope_check_accepts_citations_and_a_year_stated_in_the_title(self):
        for language, source, title, summary in (
            (
                "en",
                "Example (2024) describes the error reduction.",
                "Error reduction",
                "The error rate decreases.",
            ),
            (
                "zh",
                "For frameworks evaluated in 2024 under both budgets, total errors decrease.",
                "2024年错误趋势",
                "同时接受两种预算评估的框架总错误数下降。",
            ),
        ):
            with self.subTest(language=language):
                row = finding(new_text=source)
                row.update(title=title, summary=summary, category="result")
                model = SequenceModel([answer(row), line_answer(row)])
                self.assertIsNotNone(self.generate(model, after=pdf(source), language=language))
                self.assertEqual(len(model.requests), 4)

    def test_native_review_corrects_a_wrong_pdf_draft_page(self):
        model = SequenceModel([answer(finding(old_page=9)), line_answer()])
        result = self.generate(model)
        self.assertIsNotNone(result)
        source = result["sections"][0]["sources"]["original"]
        self.assertEqual(source["page"], 1)
        self.assertTrue(source["quads"])
        self.assertEqual(len(model.requests), 4)
        self.assertEqual(json.loads(model.requests[1].input_text)["validation_errors"], [])

    def test_native_review_receives_both_complete_documents_even_if_pdf_quotation_is_inaccurate(
        self,
    ):
        wrong = answer(finding(new_text="A visual transcription with altered wording."))
        model = SequenceModel([wrong, line_answer()])
        result = self.generate(model)
        self.assertIsNotNone(result)
        correction = json.loads(model.requests[1].input_text)
        evidence = correction["documents"]
        self.assertEqual(evidence[0]["pages"][0]["page"], 1)
        self.assertIn(OLD_TEXT, str(evidence[0]["pages"]))
        self.assertIn(NEW_TEXT, str(evidence[1]["pages"]))
        self.assertEqual(len(model.requests[1].attachments), 0)

    def test_semantic_review_also_receives_context_around_already_valid_quotations(self):
        context = "The tuned reference estimator is the comparison baseline."
        after = build_pdf(
            PageFixture(
                texts=(
                    TextFixture(40, 80, context),
                    TextFixture(40, 100, NEW_TEXT),
                )
            )
        )
        model = SequenceModel([answer(finding()), line_answer(updated=((1, 2, 2),))])
        self.assertIsNotNone(self.generate(model, after=after))
        self.assertNotIn(context, model.requests[0].input_text)
        review = json.loads(model.requests[1].input_text)
        self.assertEqual(review["validation_errors"], [])
        self.assertIn(context, str(review["documents"][1]["pages"]))
        self.assertIn(OLD_TEXT, str(review["documents"][0]["pages"]))

    def test_localisation_repairs_are_bounded_and_invalid_sources_are_never_returned(self):
        bad = answer(finding(new_text="This quotation is absent from the actual document."))
        model = SequenceModel(
            [bad, line_answer(updated=((1, 999, 999),)), line_answer(updated=((1, 999, 999),))]
        )
        self.assertIsNone(self.generate(model))
        self.assertEqual(len(model.requests), 5)

    def test_cross_page_evidence_keeps_each_native_page(self):
        after = build_pdf(
            PageFixture(texts=(TextFixture(40, 80, NEW_TEXT),)),
            PageFixture(
                texts=(TextFixture(40, 80, "Memory errors increased under the longer budget."),)
            ),
        )
        row = finding()
        row["sources"]["updated"]["segments"].append(
            {"page": 2, "text": "Memory errors increased under the longer budget."}
        )
        model = SequenceModel([answer(row), line_answer(row, updated=((1, 1, 1), (2, 1, 1)))])
        result = self.generate(model, after=after)
        self.assertEqual(
            [s["page"] for s in result["sections"][0]["sources"]["updated"]["segments"]], [1, 2]
        )
        self.assertTrue(
            all(s["quads"] for s in result["sections"][0]["sources"]["updated"]["segments"])
        )

    def test_separate_quotations_on_the_same_page_preserve_evidence_gaps(self):
        after = build_pdf(
            PageFixture(
                texts=(
                    TextFixture(40, 80, NEW_TEXT),
                    TextFixture(40, 100, "Unrelated chart and caption between the quotations."),
                    TextFixture(40, 120, "Memory errors increased under the longer budget."),
                )
            )
        )
        row = finding()
        row["sources"]["updated"]["segments"].append(
            {"page": 1, "text": "Memory errors increased under the longer budget."}
        )
        model = SequenceModel([answer(row), line_answer(row, updated=((1, 1, 1), (1, 3, 3)))])
        result = self.generate(model, after=after)
        source = result["sections"][0]["sources"]["updated"]
        self.assertEqual(len(source["segments"]), 2)
        self.assertIn(NEW_TEXT, source["text"])
        self.assertIn("Memory errors increased", source["text"])
        self.assertNotIn("Unrelated", source["text"])
        self.assertTrue(all(len(part["quads"]) == 1 for part in source["segments"]))
        self.assertEqual(position_preview(result, pdf(OLD_TEXT), after), result)

    def test_quotations_cannot_replace_native_line_ids(self):
        payload = build_pdf(
            PageFixture(texts=(TextFixture(40, 80, OLD_TEXT), TextFixture(40, 120, OLD_TEXT)))
        )
        preview = {
            "sections": [
                {
                    "sources": {
                        side: {"page": 1, "text": OLD_TEXT} for side in ["original", "updated"]
                    }
                }
            ]
        }
        with self.assertRaises(PdfDocumentError):
            position_preview(preview, payload, payload)

    def test_wrong_page_is_not_repaired_by_global_text_search(self):
        payload = build_pdf(
            PageFixture(texts=(TextFixture(40, 80, OLD_TEXT),)),
            PageFixture(texts=(TextFixture(40, 80, OLD_TEXT),)),
        )
        preview = {
            "sections": [
                {
                    "sources": {
                        side: {"page": 9, "line_start": 1, "line_end": 1, "text": OLD_TEXT}
                        for side in ["original", "updated"]
                    }
                }
            ]
        }
        with self.assertRaises(PdfDocumentError):
            position_preview(preview, payload, payload)

    def test_supplied_wrong_lines_cannot_be_replaced_by_text_search(self):
        payload = build_pdf(
            PageFixture(texts=(TextFixture(40, 80, OLD_TEXT), TextFixture(40, 120, NEW_TEXT)))
        )
        preview = {
            "sections": [
                {
                    "sources": {
                        side: {"page": 1, "text": NEW_TEXT, "line_start": 1, "line_end": 1}
                        for side in ["original", "updated"]
                    }
                }
            ]
        }
        with self.assertRaises(PdfDocumentError):
            position_preview(preview, payload, payload)

    def test_provider_failure_cannot_return_a_local_text_preview(self):
        before, after = pdf(OLD_TEXT), pdf(NEW_TEXT)
        model = SequenceModel([], failed=True)
        app = FastAPI()
        versions.register_version_routes(app, "/api", model=model, activities=Activities())
        with (
            patch.object(versions, "_pair", return_value=PreviewStore()),
            patch.object(versions, "request_owner_id", return_value="owner"),
            patch.object(versions, "request_user_id", return_value="user"),
            patch.object(
                versions.LiteratureAttachmentContent,
                "read_attachment",
                side_effect=[(before, None, "old"), (after, None, "new")],
            ),
        ):
            response = TestClient(app).post(
                "/api/literatures/paper/versions/old/new/preview", json={"language": "en"}
            )
        self.assertEqual(response.status_code, 502, response.text)
        self.assertEqual(len(model.requests), 1)


if __name__ == "__main__":
    unittest.main()
