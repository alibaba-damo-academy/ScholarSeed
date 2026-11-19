"""Functional scope and subject contracts; no semantic quality evaluation."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from service.perception.api import register_memory_routes
from service.perception.service import MemoryService
from service.perception.store import MemoryStore
from service.platform.activity import Activities


class ActionContracts(unittest.TestCase):
    def test_source_lookup_checks_owner_and_search_keeps_project_scope(self):
        with tempfile.TemporaryDirectory() as directory:
            store = MemoryStore(Path(directory) / "m.sqlite3")
            store.configure("local", True)
            store.configure("other", True)
            ids = []
            for owner, project in [("local", ""), ("local", "A"), ("other", "A")]:
                event = store.observe(
                    owner=owner,
                    kind="literature",
                    object_id="paper",
                    project_id=project,
                    action="comment",
                    event_id=owner + project,
                    source="note",
                    before={},
                    after={"text": "CSI%"},
                    actor="user",
                )
                batch = store.pending(owner, project_id=project)[0]
                store.commit(batch, [{"text": "CSI%", "evidence": [event]}])
                ids.append(store.records(owner, project_id=project)["records"][0]["id"])
            app = FastAPI()
            register_memory_routes(
                app,
                MemoryService(store, None),
                resolve=lambda *_: "",
                activities=Activities(),
                validate_project=lambda *_: None,
            )
            with TestClient(app) as client:
                self.assertEqual(
                    client.get(f"/api/serve/perception/memories/{ids[1]}").json()["project_id"], "A"
                )
                self.assertEqual(
                    client.get(f"/api/serve/perception/memories/{ids[2]}").status_code, 404
                )
                self.assertEqual(
                    client.get(
                        "/api/serve/perception/memories/999999999999999999999999"
                    ).status_code,
                    404,
                )
                result = client.get(
                    "/api/serve/perception/observations", params={"project_id": "A", "q": "%"}
                ).json()
                self.assertEqual(result["total"], 1)
                self.assertTrue(all(row["project_id"] == "A" for row in result["records"]))
                self.assertEqual(
                    client.get(
                        "/api/serve/perception/observations", params={"q": "x" * 257}
                    ).status_code,
                    422,
                )

    def test_explicit_setting_survives_inactivity_while_observed_ui_usage_fades(self):
        with tempfile.TemporaryDirectory() as directory:
            store = MemoryStore(Path(directory) / "m.sqlite3")
            store.configure("u", True)
            for subject in ["setting", "panel"]:
                identifier = f"{subject}:appearance"
                event = store.observe(
                    owner="u",
                    kind="behavior",
                    object_id=identifier,
                    project_id="",
                    subject_type=subject,
                    action="change",
                    event_id=subject,
                    source=subject,
                    before={},
                    after={"value": "dark"},
                    actor="user",
                    now=1000,
                )
                batch = store.pending("u", project_id="", objects=[("behavior", identifier)])[0]
                store.commit(batch, [{"text": "dark", "evidence": [event]}])
            store.cleanup("u", now=1000 + 86400 * 1000)
            records = store.records("u")["records"]
            by_subject = {row["object_id"]: row for row in records}
            self.assertEqual(set(by_subject), {"setting:appearance", "panel:appearance"})
            self.assertTrue(by_subject["setting:appearance"]["active"])
            self.assertTrue(by_subject["setting:appearance"]["persistent"])
            self.assertFalse(by_subject["panel:appearance"]["active"])
            self.assertFalse(by_subject["panel:appearance"]["persistent"])
            self.assertTrue(by_subject["panel:appearance"]["scope_valid"])
            self.assertEqual(store.records("u", query="dark")["total"], 2)

    def test_file_and_nonfile_actions_keep_effective_and_context_scopes(self):
        with tempfile.TemporaryDirectory() as directory:
            store = MemoryStore(Path(directory) / "m.sqlite3")
            store.configure("local", True)
            service = MemoryService(store, None)
            app = FastAPI()

            def validate(_owner, project):
                if project not in {"A", "B"}:
                    raise ValueError("unknown_project")

            register_memory_routes(
                app,
                service,
                resolve=lambda *_: "",
                activities=Activities(),
                validate_project=validate,
            )
            with TestClient(app) as client:
                setting = {
                    "event_id": "theme",
                    "subject_type": "setting",
                    "subject_id": "appearance.theme",
                    "action": "change",
                    "project_id": "",
                    "context_project_id": "A",
                    "before": {"value": "light"},
                    "after": {"value": "dark"},
                }
                self.assertEqual(
                    client.post("/api/serve/perception/actions", json=setting).status_code, 200
                )
                panel = {
                    **setting,
                    "event_id": "panel",
                    "subject_type": "panel",
                    "subject_id": "reader.panel",
                    "project_id": "A",
                }
                self.assertEqual(
                    client.post("/api/serve/perception/actions", json=panel).status_code, 200
                )
                file = {
                    **panel,
                    "event_id": "mode",
                    "subject_type": "document_view",
                    "file": {"kind": "literature", "object_id": "paper"},
                }
                self.assertEqual(
                    client.post("/api/serve/perception/actions", json=file).status_code, 200
                )
                self.assertEqual(
                    client.post("/api/serve/perception/actions", json=file).status_code, 200
                )
                self.assertEqual(
                    client.post(
                        "/api/serve/perception/actions", json={**panel, "project_id": "missing"}
                    ).status_code,
                    404,
                )
                self.assertEqual(
                    client.post(
                        "/api/serve/perception/actions", json={**setting, "project_id": "A"}
                    ).status_code,
                    422,
                )
                rows = client.get("/api/serve/perception/observations").json()["records"]
            self.assertEqual(len(rows), 3)
            by_id = {r["event_id"]: r for r in rows}
            self.assertEqual(by_id["theme"]["project_id"], "")
            self.assertEqual(by_id["theme"]["context_project_id"], "A")
            self.assertFalse(by_id["theme"]["file_related"])
            self.assertEqual(by_id["mode"]["project_id"], "A")
            self.assertTrue(by_id["mode"]["file_related"])
            self.assertGreater(
                by_id["theme"]["operation_weight"], by_id["mode"]["operation_weight"]
            )


if __name__ == "__main__":
    unittest.main()
