import json
import tempfile
import unittest
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from service.literature.api.precise import precise_source, register_precise_l1_routes
from service.literature.service.preparation import ReviewMaterials
from service.platform.activity import ActivityDomain
from service.platform.bridge import LITERATURE_L1_ROUTE


class PreciseL1MaterialsTests(unittest.IsolatedAsyncioTestCase):
    async def test_asset_uses_owned_worker_and_reuses_model_settings(self):
        source = SimpleNamespace(snapshot={"source_revision": "fixture-revision"})
        live = SimpleNamespace(user_id="user", project_id="project")
        configured = Mock()
        configured.read_text.return_value = '{"stages":{"processing":{"model":"test-model"}}}'
        actions = Mock(invoke_compiled=AsyncMock())

        async def finish_thread(domain, action, *args, **kwargs):
            self.assertEqual(domain, ActivityDomain.BRIDGE)
            return action(*args, **kwargs)

        async def produce_asset(reading_source, client, **options):
            self.assertIs(reading_source, source)
            self.assertEqual(options["run_in_thread"], materials._finish_thread)
            compiled = SimpleNamespace(input_text="test fragment")
            await client.invoke(compiled, 1)
            await client.invoke(compiled, 2)
            return {"ready": True}

        activities = Mock(finish_thread=AsyncMock(side_effect=finish_thread))
        materials = ReviewMaterials(Path("."), actions, activities)
        with (
            patch("service.literature.service.preparation.prepare_pdf", return_value=source),
            patch(
                "service.literature.service.preparation.material_asset", side_effect=produce_asset
            ),
            patch("service.literature.service.preparation.MODEL_CONFIG", configured),
        ):
            asset = await materials.precise_asset(live, "paper", "en", "Paper", b"PDF", Mock())
        self.assertEqual(asset, {"ready": True})
        activities.finish_thread.assert_awaited_once()
        configured.read_text.assert_called_once_with(encoding="utf-8")
        self.assertEqual(
            [call.kwargs["model_key"] for call in actions.invoke_compiled.await_args_list],
            ["test-model", "test-model"],
        )


class PreciseL1SourceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.run = "run"
        self.pdf = b"%PDF-1.7\nevidence"
        self.revision = "sha256:" + sha256(self.pdf).hexdigest()
        self.entry = {
            "paper_id": "example",
            "title": "Example",
            "status": "downloaded",
            "storage": "managed",
            "ref": "paper:example",
            "revision": self.revision,
            "file_path": None,
        }

    def manifest(self, *entries):
        path = self.root / self.run / "downloads/manifest.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"papers": entries}), encoding="utf-8")

    def source(self, resolver):
        return precise_source(self.root, self.run, "example", self.revision, resolver)

    def test_reads_managed_bytes_by_exact_revision_without_a_local_copy(self):
        self.manifest(self.entry)
        resolved = []

        def resolve(paper_id):
            resolved.append(paper_id)
            return SimpleNamespace(
                title="Authoritative title", revision=self.revision, payload=self.pdf
            )

        self.assertEqual(self.source(resolve), (self.pdf, "Authoritative title"))
        self.assertEqual(resolved, ["example"])
        self.assertFalse((self.root / self.run / "downloads/papers").exists())

    def test_refuses_managed_path_injection_or_ambiguous_manifest(self):
        for entries in (
            [{**self.entry, "file_path": "downloads/papers/old.pdf"}],
            [{**self.entry, "ref": "paper:other"}],
            [self.entry, self.entry],
        ):
            with self.subTest(entries=entries):
                self.manifest(*entries)
                with self.assertRaises(ValueError):
                    self.source(lambda _: self.fail("invalid input must not resolve bytes"))

    def test_checks_local_paid_pdf_revision_and_download_directory(self):
        self.manifest({**self.entry, "storage": "run", "file_path": "downloads/papers/test.pdf"})
        target = self.root / self.run / "downloads/papers/test.pdf"
        target.parent.mkdir()
        target.write_bytes(self.pdf)
        self.assertEqual(self.source(lambda _: None), (self.pdf, "Example"))
        target.write_bytes(self.pdf + b"changed")
        with self.assertRaises(ValueError):
            self.source(lambda _: None)
        self.manifest({**self.entry, "storage": "run", "file_path": "another.pdf"})
        with self.assertRaises(ValueError):
            self.source(lambda _: None)


class PreciseL1RouteTests(unittest.TestCase):
    def route(self, *, denied=False, revoke_on_extract=False):
        app = FastAPI()
        live = SimpleNamespace(
            publication_turn_id="turn",
            active_assistant_snapshot_id="snapshot",
            active_product_turn_id="product-turn",
            active_task_lease=object(),
            id="session",
            runtime_workdir=Path("."),
        )
        sessions = Mock(bridge_caller=Mock(return_value=live))
        self.authorizer = Mock()
        if denied:
            self.authorizer.require.side_effect = ValueError("not_authorized")
        context = SimpleNamespace(workspace="research/run", project_id="project")

        async def invoke(*args):
            if revoke_on_extract:
                live.active_task_lease = object()
            return {"source_snapshot": {"source_revision": self.revision}}

        async def run_work(domain, operation, *args):
            return operation(*args)

        async def admit():
            return None

        materials = Mock(precise_asset=AsyncMock(side_effect=invoke))
        activities = Mock(to_thread=AsyncMock(side_effect=run_work))
        self.enterContext(patch("service.literature.api.precise.bridge_caller", return_value=live))
        self.enterContext(
            patch("service.literature.api.precise.session_bridge_admission", return_value=admit)
        )
        self.enterContext(
            patch(
                "service.literature.api.precise.verified_authorization_context",
                return_value=context,
            )
        )
        source = self.enterContext(
            patch(
                "service.literature.api.precise.precise_source", return_value=(b"%PDF-1.7", "Paper")
            )
        )
        write = self.enterContext(patch("service.literature.api.precise.write_reading_bundle"))
        register_precise_l1_routes(app, sessions, self.authorizer, materials, activities=activities)
        return TestClient(app), source, materials.precise_asset, write

    revision = "sha256:" + "a" * 64

    def request(self, client):
        return client.post(
            LITERATURE_L1_ROUTE,
            json={"run": "research/run", "paper_id": "paper", "revision": self.revision},
        )

    def test_denial_precedes_pdf_access_and_extraction(self):
        client, source, extraction, write = self.route(denied=True)
        self.assertEqual(self.request(client).status_code, 403)
        self.authorizer.require.assert_called_once()
        source.assert_not_called()
        extraction.assert_not_called()
        write.assert_not_called()

    def test_turn_replacement_does_not_publish_bundle(self):
        client, _, extraction, write = self.route(revoke_on_extract=True)
        self.assertEqual(self.request(client).status_code, 403)
        extraction.assert_awaited_once()
        write.assert_not_called()

    def test_success_receipt_pins_written_evidence(self):
        client, _, extraction, write = self.route()
        response = self.request(client)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["revision"], self.revision)
        self.assertEqual(
            response.json()["bundle_sha256"], sha256(write.call_args.args[2]).hexdigest()
        )
        extraction.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
