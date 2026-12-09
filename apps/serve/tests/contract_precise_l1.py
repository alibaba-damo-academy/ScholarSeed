import asyncio
import json
import sqlite3
import tempfile
import unittest
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, call, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from service.literature.api.precise import precise_source, register_precise_l1_routes
from service.literature.service.comprehension import INPUT_TOO_LARGE, ComprehensionError
from service.literature.service.preparation import ReviewMaterials
from service.platform.activity import ActivityDomain
from service.platform.bridge import LITERATURE_L1_ROUTE
from service.platform.citations import CitationSourceChanged


class PreciseL1MaterialsTests(unittest.IsolatedAsyncioTestCase):
    async def test_concurrent_readers_share_the_first_model_lookup(self):
        loading, release = asyncio.Event(), asyncio.Event()
        calls = 0

        async def load(domain, operation):
            nonlocal calls
            calls += 1
            loading.set()
            await release.wait()
            return "shared-model"

        actions = Mock(invoke_compiled=AsyncMock())
        materials = ReviewMaterials(
            Path("."), actions, Mock(finish_thread=load), parse_index=Mock()
        )
        source = SimpleNamespace(snapshot={"source_revision": "revision"})
        live = SimpleNamespace(user_id="user", project_id="project")
        client = materials._reading_client(live, "paper", source, AsyncMock())
        compiled = SimpleNamespace(input_text="text")
        pending = [asyncio.create_task(client.invoke(compiled, index)) for index in range(4)]
        try:
            await asyncio.wait_for(loading.wait(), 1)
            await asyncio.sleep(0)
        finally:
            release.set()
            await asyncio.gather(*pending)
        self.assertEqual(calls, 1)
        self.assertEqual(actions.invoke_compiled.await_count, 4)

    async def test_asset_uses_owned_worker_and_reuses_model_settings(self):
        source = SimpleNamespace(snapshot={"source_revision": "fixture-revision"})
        live = SimpleNamespace(user_id="user", project_id="project")
        configured = Mock()
        configured.read_text.return_value = '{"stages":{"processing":{"model":"test-model"}}}'
        actions = Mock(invoke_compiled=AsyncMock())
        check = AsyncMock()

        async def finish_thread(domain, action, *args, **kwargs):
            self.assertEqual(domain, ActivityDomain.BRIDGE)
            return action(*args, **kwargs)

        async def produce_asset(reading_source, client, **options):
            self.assertIs(reading_source, source)
            self.assertEqual(await options["run_in_thread"](str.upper, "worker"), "WORKER")
            self.assertIs(options["require_current"], check)
            compiled = SimpleNamespace(input_text="test fragment")
            await client.invoke(compiled, 1)
            await client.invoke(compiled, 2)
            return {"ready": True}

        activities = Mock(finish_thread=AsyncMock(side_effect=finish_thread))
        materials = ReviewMaterials(Path("."), actions, activities, parse_index=Mock())
        with (
            patch(
                "service.literature.service.preparation.prepare_pdf", return_value=source
            ) as prepare,
            patch(
                "service.literature.service.preparation.material_asset", side_effect=produce_asset
            ),
            patch("service.literature.service.preparation.MODEL_CONFIG", configured),
        ):
            asset = await materials.precise_asset(
                live, "paper", "fixture-revision", "en", "Paper", b"PDF", check
            )
        self.assertEqual(asset, {"ready": True})
        prepare.assert_called_once_with(
            b"PDF",
            "Paper",
            "",
            language="en",
            database=materials.database,
            parse_index=materials._parse_index,
        )
        activities.finish_thread.assert_has_awaits(
            [call(ActivityDomain.BRIDGE, str.upper, "worker")]
        )
        check.assert_awaited()
        configured.read_text.assert_called_once_with(encoding="utf-8")
        self.assertEqual(
            [call.kwargs["model_key"] for call in actions.invoke_compiled.await_args_list],
            ["test-model", "test-model"],
        )
        attempts = []
        for action in actions.invoke_compiled.await_args_list:
            args = action.kwargs
            self.assertEqual(
                (args["owner_id"], args["project_id"], args["source_id"], args["source_revision"]),
                ("user", "project", "paper", "fixture-revision"),
            )
            self.assertEqual(args["evidence_hash"], sha256(b"test fragment").hexdigest())
            self.assertEqual(args["client_action_id"], args["client_attempt_id"])
            attempts.append(args["client_attempt_id"])
        self.assertNotEqual(*attempts)

    async def test_revoked_grant_prevents_decode(self):
        activities = Mock(finish_thread=AsyncMock())
        materials = ReviewMaterials(Path("."), Mock(), activities, parse_index=Mock())
        with self.assertRaises(PermissionError):
            await materials.precise_asset(
                Mock(),
                "paper",
                "revision",
                "en",
                "Paper",
                b"PDF",
                AsyncMock(side_effect=PermissionError),
            )
        activities.finish_thread.assert_not_awaited()

    async def test_failure_retries_without_blocking_other_revisions(self):
        entered, release = asyncio.Event(), asyncio.Event()
        attempts = []

        async def decode(_domain, _operation, payload, *_args, **_kwargs):
            return SimpleNamespace(snapshot={"source_revision": payload.decode()})

        async def extract(source, _client, **_kwargs):
            revision = source.snapshot["source_revision"]
            attempts.append(revision)
            if revision == "first" and attempts.count(revision) == 1:
                entered.set()
                await release.wait()
                raise ValueError("transient")
            return revision

        def request(revision):
            return materials.precise_asset(
                Mock(), "paper", revision, "en", "Paper", revision.encode(), AsyncMock()
            )

        materials = ReviewMaterials(
            Path("."), Mock(), Mock(finish_thread=decode), parse_index=Mock()
        )
        with patch("service.literature.service.preparation.material_asset", side_effect=extract):
            first = asyncio.create_task(request("first"))
            await asyncio.wait_for(entered.wait(), 1)
            duplicates = [asyncio.create_task(request("first")) for _ in range(4)]
            try:
                self.assertEqual(await asyncio.wait_for(request("other"), 1), "other")
            finally:
                release.set()
                outcomes = await asyncio.gather(first, *duplicates, return_exceptions=True)
            self.assertIsInstance(outcomes[0], ValueError)
            self.assertEqual(outcomes[1:], ["first"] * len(duplicates))
            self.assertEqual(await request("first"), "first")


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
                with self.assertRaisesRegex(ValueError, "^precise_l1_source_invalid$"):
                    self.source(lambda _: self.fail("invalid input must not resolve bytes"))

    def test_refuses_missing_stale_or_non_pdf_managed_bytes(self):
        self.manifest(self.entry)
        for document in (
            None,
            SimpleNamespace(revision="old", payload=self.pdf, title="Paper"),
            SimpleNamespace(revision=self.revision, payload=b"not a PDF", title="Paper"),
        ):
            with (
                self.subTest(document=document),
                self.assertRaisesRegex(ValueError, "^precise_l1_source_invalid$"),
            ):
                self.source(lambda _: document)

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
        with self.assertRaisesRegex(ValueError, "^precise_l1_source_invalid$"):
            self.source(lambda _: None)
        for spelling in (str(target.resolve()), "downloads/papers/../other.pdf"):
            with self.subTest(spelling=spelling), self.assertRaisesRegex(ValueError, "path"):
                self.manifest({**self.entry, "storage": "run", "file_path": spelling})
                self.source(lambda _: None)


class PreciseL1RouteTests(unittest.TestCase):
    def route(self, *, denied=False, revoke_on_extract=None, raise_server_exceptions=True):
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
        context = SimpleNamespace(workspace="verified/run", project_id="project")

        async def invoke(*args):
            if revoke_on_extract == "session":
                sessions.bridge_caller.return_value = None
            elif revoke_on_extract:
                setattr(live, revoke_on_extract, object())
            return {"source_snapshot": {"source_revision": self.revision}}

        async def run_work(domain, operation, *args, **kwargs):
            self.assertEqual(domain, ActivityDomain.BRIDGE)
            return operation(*args, **kwargs)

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
        return (
            TestClient(app, raise_server_exceptions=raise_server_exceptions),
            source,
            materials.precise_asset,
            write,
        )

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
        for key in (
            "session",
            "publication_turn_id",
            "active_assistant_snapshot_id",
            "active_product_turn_id",
            "active_task_lease",
        ):
            with self.subTest(key=key):
                client, _, extraction, write = self.route(revoke_on_extract=key)
                response = self.request(client)
                self.assertEqual(response.status_code, 403)
                self.assertEqual(response.json()["error"], "precise_l1_access_denied")
                extraction.assert_awaited_once()
                write.assert_not_called()

    def test_write_failure_is_not_an_invalid_source_or_permission_denial(self):
        for failure in (OSError("unavailable"), PermissionError("not writable")):
            with self.subTest(failure=failure):
                client, _, _, write = self.route()
                write.side_effect = failure
                response = self.request(client)
                self.assertEqual(response.status_code, 500)
                self.assertEqual(response.json()["error"], "precise_l1_write_failed")

    def test_source_model_and_preparation_failures_have_distinct_receipts(self):
        private_diagnostic = "private diagnostic text"
        for stage, failure, status, error in (
            ("source", ValueError(private_diagnostic), 400, "precise_l1_source_invalid"),
            (
                "source",
                sqlite3.OperationalError(private_diagnostic),
                500,
                "precise_l1_preparation_failed",
            ),
            (
                "asset",
                sqlite3.OperationalError(private_diagnostic),
                500,
                "precise_l1_preparation_failed",
            ),
            ("asset", ValueError(private_diagnostic), 500, "precise_l1_preparation_failed"),
            ("asset", ComprehensionError(private_diagnostic), 500, "precise_l1_generation_failed"),
            ("asset", ComprehensionError(INPUT_TOO_LARGE), 400, INPUT_TOO_LARGE),
            ("asset", CitationSourceChanged(private_diagnostic), 400, "precise_l1_source_invalid"),
        ):
            with self.subTest(stage=stage, status=status, error=error):
                client, source, extraction, write = self.route(raise_server_exceptions=False)
                (source if stage == "source" else extraction).side_effect = failure
                response = self.request(client)
                self.assertEqual(response.status_code, status)
                self.assertEqual(response.json(), {"ok": False, "error": error})
                write.assert_not_called()

    def test_oversized_bundle_is_not_an_invalid_source(self):
        client, _, extraction, write = self.route()
        with patch("service.literature.api.precise.BUNDLE_MAX_BYTES", 1):
            response = self.request(client)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json(), {"ok": False, "error": "precise_l1_bundle_too_large"})
        extraction.assert_awaited_once()
        write.assert_not_called()

    def test_success_receipt_pins_written_evidence(self):
        client, source, extraction, write = self.route()
        response = self.request(client)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["revision"], self.revision)
        bundle = json.dumps({"source_snapshot": {"source_revision": self.revision}}).encode()
        self.assertEqual(response.json()["bundle_sha256"], sha256(bundle).hexdigest())
        identifier = sha256(f"paper\0{self.revision}\0en".encode()).hexdigest()
        relative = f"work-reading/l1/{identifier}.json"
        self.assertEqual(response.json()["bundle"], relative)
        write.assert_called_once_with(Path("."), f"verified/run/{relative}", bundle)
        self.assertEqual(
            source.call_args.args[:4], (Path("."), "verified/run", "paper", self.revision)
        )
        self.assertEqual(source.call_args.args[4].args, ("project",))
        extraction.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
