"""Machine extraction/cache/import boundaries; deterministic responses, not E2E."""

import asyncio
import json
import sqlite3
import tempfile
import threading
import unittest
from copy import deepcopy
from dataclasses import replace
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from apps.serve.tests.contract_comprehension import (
    CLASSIFICATION,
    EXTRACTION,
    block_record,
    document,
    record,
)
from service.literature.domain.material import MATERIAL_REQUEST, material_result, material_source
from service.literature.persistence.analysis import AnalysisStore
from service.literature.persistence.assets import MaterialAssets
from service.literature.persistence.store import LiteratureRepository
from service.literature.service.atomic import material_asset, parse_source
from service.literature.service.comprehension import (
    COMPATIBLE_EXTRACTOR_VERSIONS,
    VALIDATION_ATTEMPTS,
    ComprehensionError,
    ReadingClient,
    prepare_reading,
    project_saved,
    saved_source,
)
from service.literature.service.interpretation import compile_reading
from service.literature.service.preparation import ReviewMaterials
from service.literature.service.review import CORPUS, review_source_digest
from service.platform.activity import Activities, ActivityDomain
from service.workbench.service.extraction import extract
from service.workbench.service.indexing import PdfIndexService


class MaterialContracts(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.database = Path(self.folder.name) / "literature.sqlite3"
        self.repository = LiteratureRepository(self.database)
        self.indexes = PdfIndexService(SimpleNamespace(), activities=Activities())
        self.addCleanup(self.indexes.close)
        self.payload = document()
        index = extract(self.payload)
        self.source = prepare_reading(
            index,
            doc_id="task-paper",
            title="Paper",
            abstract="",
            language="en",
            input_limit=120000,
        )

    def test_task_pdf_is_parseable_without_access_to_the_product_store(self):
        pdf = Path(self.folder.name) / "source.pdf"
        pdf.write_bytes(self.payload)
        with patch.object(MaterialAssets, "get", side_effect=PermissionError("product store")):
            parsed = parse_source(pdf)
        self.assertEqual(parsed["source_sha256"], sha256(self.payload).hexdigest())
        self.assertTrue(parsed["sentences"].strip())

    async def generate(self):
        invoke = AsyncMock(
            side_effect=[record("classify", CLASSIFICATION), block_record("extract", EXTRACTION)]
        )
        asset = await material_asset(
            self.source,
            ReadingClient(self.source, invoke),
            database=self.database,
            paper={"title": "Paper", "doi": "10.1000/paper"},
            pdf_payload=self.payload,
        )
        return asset, invoke

    async def test_review_checkpoint_keeps_authorized_cards_when_a_sibling_fails(self):
        root = Path(self.folder.name).resolve()
        workspace = root / "survey"
        revision = sha256(self.payload).hexdigest()
        paper = {"title": "Paper", "doi": "10.1000/paper", "local_source": {"sha256": revision}}
        (workspace / MATERIAL_REQUEST).parent.mkdir(parents=True)
        (workspace / CORPUS).write_text(json.dumps({"p1": paper, "p2": paper}))
        (workspace / MATERIAL_REQUEST).write_text(json.dumps({"p2": revision, "p1": revision}))
        (workspace / material_source(revision)).write_bytes(self.payload)
        live = SimpleNamespace(
            runtime_workdir=root, user_id="reader", project_id="", model_id="model"
        )
        actions = SimpleNamespace(
            invoke_compiled=AsyncMock(
                side_effect=[
                    record("classify", CLASSIFICATION),
                    block_record("extract", EXTRACTION),
                ]
            )
        )
        service = ReviewMaterials(
            self.database, actions, Activities(), parse_index=self.indexes.parse_index
        )

        async def authorize(ref, digest, library_refs):
            if ref != "paper:p1" or digest != "artifact:" + review_source_digest("p1", paper):
                raise PermissionError()

        for _ in range(2):
            report = await service.prepare(live, "survey", lambda: None, authorize, None)
            self.assertEqual(report["completed"], ["p1"], report)
            self.assertEqual(report["failures"], {"p2": "review_material_not_authorized"})
            result = json.loads((workspace / material_result("p1")).read_bytes())
            self.assertEqual(result["card"]["asset_revision"], revision)
            self.assertTrue(result["card"]["has_parse_dict"])
            self.assertFalse((workspace / material_result("p2")).exists())
        self.assertEqual(actions.invoke_compiled.await_count, 2)
        self.assertNotEqual(actions.invoke_compiled.await_args.kwargs["model_key"], live.model_id)
        self.assertEqual(MaterialAssets(self.database).source_for(paper), self.payload)
        with patch.object(
            self.indexes, "_run_parser", side_effect=AssertionError("reparsed cached PDF")
        ):
            reading = await service._prepare_pdf(self.payload, "Paper")
        self.assertEqual(reading.snapshot["source_revision"], f"sha256:{revision}")

    async def test_review_batch_joins_active_paper_before_propagating_failure_or_cancellation(self):
        async def check_cleanup(cancel_request):
            with self.subTest(cancel_request=cancel_request):
                activities = Activities()
                service = ReviewMaterials(
                    self.database,
                    SimpleNamespace(),
                    activities,
                    parse_index=self.indexes.parse_index,
                )
                running = asyncio.Event()
                fail = asyncio.Event()
                cleaning = asyncio.Event()
                finish_cleanup = asyncio.Event()
                siblings = []

                async def prepare_paper(live, workspace, context, check, authorize, pid, *_):
                    if pid == "first":
                        await fail.wait()
                        raise RuntimeError("material extraction failed")
                    with activities.enter(ActivityDomain.ACTION):
                        siblings.append(asyncio.current_task())
                        running.set()
                        try:
                            await finish_cleanup.wait()
                        finally:
                            cleaning.set()
                            await finish_cleanup.wait()

                with (
                    patch.object(
                        service,
                        "_read",
                        side_effect=[b'{"first": "", "sibling": ""}', b"{}"],
                    ),
                    patch.object(service, "_prepare_paper", side_effect=prepare_paper),
                ):
                    request = asyncio.create_task(
                        service.prepare(None, "survey", lambda: None, AsyncMock(), None)
                    )
                    cleanup_started = asyncio.create_task(cleaning.wait())
                    try:
                        await asyncio.wait_for(running.wait(), timeout=5)
                        if cancel_request:
                            request.cancel()
                        else:
                            fail.set()
                        await asyncio.wait(
                            (request, cleanup_started),
                            timeout=5,
                            return_when=asyncio.FIRST_COMPLETED,
                        )
                        self.assertTrue(cleaning.is_set())
                        self.assertFalse(request.done())
                        self.assertEqual(activities.snapshot().counts, {"action": 1})
                        if cancel_request:
                            request.cancel()
                            await asyncio.sleep(0)
                            self.assertEqual(activities.snapshot().counts, {"action": 1})
                    finally:
                        finish_cleanup.set()
                        fail.set()
                        cleanup_started.cancel()
                        await asyncio.gather(cleanup_started, return_exceptions=True)
                        outcome = (await asyncio.gather(request, return_exceptions=True))[0]
                        await asyncio.gather(*siblings, return_exceptions=True)
                if cancel_request:
                    self.assertIsInstance(outcome, asyncio.CancelledError)
                else:
                    self.assertIsInstance(outcome, RuntimeError)
                    self.assertEqual(str(outcome), "material extraction failed")
                self.assertEqual(activities.snapshot().counts, {})

        for cancel_request in (False, True):
            await check_cleanup(cancel_request)

    async def test_review_batch_waits_for_pdf_and_cache_threads_after_sibling_failure(self):
        root = Path(self.folder.name).resolve()
        revision = sha256(self.payload).hexdigest()
        paper = {"title": "Paper", "local_source": {"sha256": revision}}
        live = SimpleNamespace(runtime_workdir=root, user_id="reader", project_id="")
        loop = asyncio.get_running_loop()

        async def check_thread(target, result):
            activities = Activities()
            service = ReviewMaterials(
                self.database, SimpleNamespace(), activities, parse_index=self.indexes.parse_index
            )
            entered = asyncio.Event()
            release = threading.Event()
            exited = threading.Event()

            def block(*args, **kwargs):
                loop.call_soon_threadsafe(entered.set)
                try:
                    if not release.wait(5):
                        raise TimeoutError("test thread was not released")
                    return result
                finally:
                    exited.set()

            async def read(live, workspace, name, limit):
                if name == MATERIAL_REQUEST:
                    return json.dumps({"first": "", "pdf": revision}).encode()
                if name == CORPUS:
                    return json.dumps({"first": {"abstract": "Abstract"}, "pdf": paper}).encode()
                if name == material_source(revision):
                    return self.payload
                raise FileNotFoundError(name)

            async def prepare_first(live, workspace, context, check, authorize, pid, *args):
                if pid == "first":
                    await entered.wait()
                    raise RuntimeError("sibling failed")
                await prepare_paper(live, workspace, context, check, authorize, pid, *args)

            prepare_paper = service._prepare_paper
            with (
                patch.object(service, "_read", side_effect=read),
                patch.object(service, "_prepare_paper", side_effect=prepare_first),
                patch(target, side_effect=block),
            ):
                request = asyncio.create_task(
                    service.prepare(live, "survey", lambda: None, AsyncMock(), None)
                )
                try:
                    await asyncio.wait_for(entered.wait(), timeout=5)
                    done, _ = await asyncio.wait((request,), timeout=0.1)
                    self.assertFalse(done, "batch returned while a worker thread was still active")
                    self.assertIn(ActivityDomain.BRIDGE.value, activities.snapshot().counts)
                finally:
                    release.set()
                    outcome = (await asyncio.gather(request, return_exceptions=True))[0]
                self.assertTrue(exited.is_set())
                self.assertIsInstance(outcome, RuntimeError)
                self.assertEqual(str(outcome), "sibling failed")
                self.assertEqual(activities.snapshot().counts, {})

        with self.subTest(stage="pdf"):
            await check_thread("service.literature.service.preparation.prepare_pdf", self.source)
        with self.subTest(stage="cache"):
            await check_thread(
                "service.literature.persistence.assets.MaterialAssets.save_source", None
            )

    async def test_repeated_material_checkpoint_preserves_failed_pdf_without_new_model_work(self):
        root = Path(self.folder.name).resolve()
        workspace = root / "survey"
        revision = sha256(self.payload).hexdigest()
        (workspace / MATERIAL_REQUEST).parent.mkdir(parents=True)
        (workspace / CORPUS).write_text(json.dumps({"p": {"title": "Paper"}}))
        (workspace / MATERIAL_REQUEST).write_text(json.dumps({"p": revision}))
        (workspace / material_source(revision)).write_bytes(self.payload)
        live = SimpleNamespace(runtime_workdir=root)
        service = ReviewMaterials(
            self.database, SimpleNamespace(), Activities(), parse_index=self.indexes.parse_index
        )
        failure = ComprehensionError(
            "pdf_ai_l1_incomplete",
            diagnostics={
                "l1": {
                    "extraction_quality": {
                        "errors": ["card.problem is required for type=benchmark"]
                    }
                }
            },
        )
        with patch(
            "service.literature.service.preparation.material_asset", side_effect=failure
        ) as extract:
            for _ in range(2):
                result = await service.prepare(live, "survey", lambda: None, AsyncMock(), None)
                self.assertEqual(result["failures"], {"p": failure.code})
            extract.assert_awaited_once()
        saved = json.loads((workspace / material_result("p")).read_bytes())
        self.assertEqual(saved["errors"], ["card.problem is required for type=benchmark"])
        self.assertNotIn("card", saved)

    async def test_machine_asset_is_reused_without_reading_generation_or_library_insert(self):
        source_file = Path(self.folder.name) / "source.pdf"
        output_dir = Path(self.folder.name) / "not-created"
        source_file.write_bytes(self.payload)
        parsed = parse_source(source_file, output_dir)
        self.assertEqual(parsed["source_sha256"], sha256(self.payload).hexdigest())
        self.assertEqual(parsed["status"], "ok")
        self.assertTrue(parsed["sentences"].strip())
        self.assertEqual(source_file.read_bytes(), self.payload)
        self.assertFalse(output_dir.exists())
        missing = Path(self.folder.name) / "missing.pdf"
        with self.assertRaises(FileNotFoundError):
            parse_source(missing)
        with self.assertRaisesRegex(ValueError, "Original PDF required"):
            parse_source(missing, materialized_text=True)
        asset, invoke = await self.generate()
        self.assertEqual(invoke.await_count, 2)
        self.assertNotIn("modules", asset)
        self.assertIn("card_mapping", asset["source_mapping"])
        self.assertEqual(self.repository.view("").items, ())
        second = AsyncMock(side_effect=AssertionError("valid asset must not be re-extracted"))
        reused = await material_asset(
            self.source, ReadingClient(self.source, second), database=self.database
        )
        self.assertEqual(reused, asset)
        second.assert_not_called()

    async def test_same_asset_supports_framework_reading_projection_without_reextracting(self):
        asset, _ = await self.generate()
        reading = saved_source(asset, "en", 120000)
        plan = compile_reading(asset, reading)
        self.assertIsNotNone(plan)
        projected = project_saved(asset)
        self.assertIn("summary", projected["modules"])
        self.assertEqual(projected["l1"], asset["l1"])
        self.assertEqual(projected["source_mapping"], asset["source_mapping"])

    async def test_explicit_import_can_reuse_source_and_l1_without_overwriting_metadata(self):
        asset, _ = await self.generate()
        store = MaterialAssets(self.database)
        self.assertEqual(store.source_for({"title": "Paper", "doi": "10.1000/paper"}), self.payload)
        self.assertIsNone(store.source_for({"title": "Other", "doi": "10.1000/paper"}))
        self.assertIsNone(store.source_for({"title": "Paper"}))
        linked = AnalysisStore(self.database).reading_l1(
            "explicit-import", asset["revision"], "attachment"
        )
        self.assertIsNone(linked)
        self.assertEqual(self.repository.view("").items, ())

    async def test_failed_extraction_does_not_write_an_asset_or_damage_a_valid_version(self):
        asset, _ = await self.generate()
        store = MaterialAssets(self.database)
        with self.assertRaisesRegex(ValueError, "not_ready"):
            store.save({**asset, "l1": {"extraction_quality": {"status": "DEGRADED"}}})
        self.assertEqual(store.get(asset["revision"]), asset)
        invalid = deepcopy(EXTRACTION)
        invalid["card"]["experiments"]["results"] = [
            {"metric": "accuracy", "value": "12%", "conditions": "fixture", "source_ids": [999]}
        ]
        invoke = AsyncMock(
            side_effect=[record("classify", CLASSIFICATION)]
            + [block_record("extract", invalid), record("repair", invalid)]
        )
        source = replace(self.source, language="zh")
        with self.assertRaises(ComprehensionError) as failure:
            await material_asset(source, ReadingClient(source, invoke), database=self.database)
        self.assertEqual(invoke.await_count, 1 + VALIDATION_ATTEMPTS)
        self.assertIsNone(store.get(asset["revision"], "zh"))
        self.assertEqual(store.get(asset["revision"]), asset)
        self.assertIn("source_map", failure.exception.detail)
        with sqlite3.connect(self.database) as connection:
            rows = connection.execute("SELECT payload FROM literature_material_failures").fetchall()
        self.assertEqual(len(rows), 1)
        diagnostic = json.loads(rows[0][0])
        self.assertEqual(diagnostic["l1"]["extraction_quality"]["status"], "DEGRADED")
        self.assertEqual(len(diagnostic["l1"]["extraction_diagnostics"]), 2)
        self.assertEqual(diagnostic["source_snapshot"], json.loads(json.dumps(source.snapshot)))

    async def test_failed_mixed_recovery_keeps_saved_success_and_partial_diagnostic(self):
        saved, _ = await self.generate()
        store = MaterialAssets(self.database)
        initial = block_record("extract", EXTRACTION)
        initial = replace(
            initial,
            output_text=initial.output_text.replace(
                "<common_fields>{", "<common_fields>{broken,", 1
            ),
        )
        invoke = AsyncMock(
            side_effect=[
                initial,
                record("syntax", {}),
                record("content", {"fields": {}, "source_map": {}}),
            ]
        )
        source = replace(self.source, language="zh")
        with self.assertRaises(ComprehensionError) as failure:
            await material_asset(
                source, ReadingClient(source, invoke), database=self.database, paper_type="method"
            )
        self.assertEqual(invoke.await_count, 3)
        self.assertEqual(store.get(saved["revision"], "en"), saved)
        self.assertIsNone(store.get(saved["revision"], "zh"))
        self.assertEqual(failure.exception.diagnostics["l1"]["card"], EXTRACTION["card"])
        self.assertEqual(
            failure.exception.diagnostics["source_mapping"]["card_mapping"][
                "card.method.description"
            ],
            [1],
        )
        with sqlite3.connect(self.database) as connection:
            rows = connection.execute("SELECT payload FROM literature_material_failures").fetchall()
        self.assertEqual(len(rows), 1)
        self.assertEqual(json.loads(rows[0][0])["l1"]["extraction_quality"]["status"], "DEGRADED")

    async def test_compatible_saved_assets_survive_extractor_upgrade(self):
        for version in COMPATIBLE_EXTRACTOR_VERSIONS[1:]:
            database = Path(self.folder.name) / f"legacy-{version}.sqlite3"
            asset, _ = await self.generate()
            asset["metadata"]["extractor_version"] = version
            MaterialAssets(database).save(asset)
            invoke = AsyncMock(side_effect=AssertionError("compatible L1 must not regenerate"))
            reused = await material_asset(
                self.source,
                ReadingClient(self.source, invoke),
                database=database,
                paper_type="method",
            )
            self.assertEqual(reused, asset)
            invoke.assert_not_called()

    async def test_missing_common_recovery_preserves_existing_card_and_mapping(self):
        initial = deepcopy(EXTRACTION)
        common = initial.pop("common_fields")
        # Only keep mappings whose target survived the omitted common block.
        initial["source_map"] = {"card.method.description": [1]}
        repaired = {
            "fields": {"common_fields": common},
            "source_map": {
                "common_fields.claims[0].claim": [1],
                "common_fields.limitations[0]": [1],
            },
        }
        invoke = AsyncMock(
            side_effect=[
                record(
                    "extract",
                    "<card>"
                    + json.dumps(initial["card"])
                    + "</card><source_map>"
                    + json.dumps(initial["source_map"])
                    + "</source_map>",
                ),
                record("repair", repaired),
            ]
        )
        asset = await material_asset(
            self.source,
            ReadingClient(self.source, invoke),
            database=self.database,
            paper_type="method",
        )
        self.assertEqual(invoke.await_count, 2)
        self.assertEqual(asset["l1"]["card"], initial["card"])
        self.assertEqual(asset["l1"]["common_fields"], common)
        self.assertEqual(asset["source_mapping"]["card_mapping"]["card.method.description"], [1])
        self.assertEqual(asset["l1"]["extraction_quality"]["status"], "READY")
        self.assertIn("Repair only", invoke.call_args.args[0].input_text)


if __name__ == "__main__":
    unittest.main()
