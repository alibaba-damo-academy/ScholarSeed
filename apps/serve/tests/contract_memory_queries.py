"""Read-only model memory retrieval against an isolated real memory store."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from service.perception.queries import MemoryQueries
from service.perception.store import MemoryStore
from service.platform.queries import MemoryDetail, MemorySearch, ProjectQueryError


class MemoryQueryContracts(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.store = MemoryStore(Path(self.directory.name) / "memory.sqlite")
        self.store.configure("owner", True)
        self.checked = []
        self.queries = MemoryQueries(SimpleNamespace(store=self.store, source_status=self.source))
        for owner, project, text in [
            ("owner", "project", "needle"),
            ("other", "project", "secret"),
            ("owner", "foreign", "foreign"),
        ]:
            self.store.configure(owner, True)
            event = self.store.observe(
                owner=owner,
                kind="artifact",
                object_id="file",
                project_id=project,
                action="edit",
                event_id=text,
                source="editor",
                before={},
                after={"text": text},
                actor="user",
                now=1000,
            )
            batch = self.store.pending(owner, project_id=project)[0]
            self.assertTrue(self.store.commit(batch, [{"text": text, "evidence": [event]}]))
        self.identifier = self.store.records("owner", project_id="project")["records"][0]["id"]

    def source(self, owner, kind, object_id, project):
        self.checked.append((owner, project))
        return {
            "status": "archived",
            "title": "File",
            "path": "/missing",
            "reason": "missing",
            "archived": True,
            "revision": None,
        }

    def test_search_includes_inactive_without_reinforcement_and_exact_scope(self):
        before = self.store.objects("owner", now=1000)
        result = self.queries.search("owner", "project", MemorySearch(query="needle"))
        self.assertEqual([row["text"] for row in result.records], ["needle"])
        self.assertFalse(result.records[0]["active"])
        self.assertEqual(self.checked, [("owner", "project")])
        self.assertEqual(self.store.objects("owner", now=1000), before)
        self.assertEqual(
            self.queries.search("other", "project", MemorySearch(query="needle")).records, []
        )

    def test_detail_and_evidence_reject_foreign_identity_before_source(self):
        for owner, project in [("other", "project"), ("owner", "foreign")]:
            for method in (self.queries.detail, self.queries.evidence):
                with self.assertRaises(ProjectQueryError):
                    method(owner, project, MemoryDetail(memory_id=self.identifier))
        self.assertEqual(self.checked, [])
        result = self.queries.evidence("owner", "project", MemoryDetail(memory_id=self.identifier))
        self.assertEqual(result.events[0]["payload"]["after"]["text"], "needle")

    def test_session_queries_use_frozen_text_and_evidence(self):
        frozen = self.store.records("owner", project_id="project")["records"]
        original = frozen[0]["text"]
        frozen[0]["text"] = "Frozen user correction"
        self.queries.snapshot = lambda sid, owner, project: frozen if sid == "old" else []
        detail = self.queries.session_detail(
            "old", "owner", "project", MemoryDetail(memory_id=self.identifier)
        )
        self.assertEqual(detail.record["text"], "Frozen user correction")
        result = self.queries.session_search(
            "old", "owner", "project", MemorySearch(query="correction")
        )
        self.assertEqual(len(result.records), 1)
        evidence = self.queries.session_evidence(
            "old", "owner", "project", MemoryDetail(memory_id=self.identifier)
        )
        self.assertEqual(evidence.events[0]["payload"]["after"]["text"], original)
        self.assertEqual(
            self.queries.session_search("new", "owner", "project", MemorySearch()).records, []
        )

    def test_disabled_memory_cannot_be_read_by_model(self):
        self.store.configure("owner", False)
        for method, command in (
            (self.queries.search, MemorySearch(query="needle")),
            (self.queries.detail, MemoryDetail(memory_id=self.identifier)),
            (self.queries.evidence, MemoryDetail(memory_id=self.identifier)),
        ):
            with self.assertRaisesRegex(ProjectQueryError, "memory_disabled"):
                method("owner", "project", command)
        self.assertEqual(self.checked, [])

    def test_authorization_failure_never_exposes_archive(self):
        def denied(*args):
            raise PermissionError("withdrawn")

        self.queries.service.source_status = denied
        self.assertEqual(
            self.queries.search("owner", "project", MemorySearch(query="needle")).records, []
        )
        with self.assertRaises(ProjectQueryError):
            self.queries.evidence("owner", "project", MemoryDetail(memory_id=self.identifier))


if __name__ == "__main__":
    unittest.main()
