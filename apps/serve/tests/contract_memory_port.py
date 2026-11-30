"""Approved personal-memory port: real storage, exact publication and scope gates."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from service.memory.persistence.artifacts import publish_document, read_published_document
from service.perception.files import merge_section
from service.perception.store import MemoryStore
from service.perception.workspace import WorkspaceMemory
from service.persistence.preview import SchemaOwner, preview_database, require_candidate_layout
from service.persistence.project import transaction
from service.platform.inference import ModelInvocationResult, ModelInvocationStatus


class Provider:
    def __init__(self):
        self.calls = []
        self.invalid = False

    async def invoke(self, request):
        self.calls.append(request)
        data = json.loads(request.input_text)
        if request.purpose == "memory.extract":
            operations = data["file"]["operations"]
            result = {
                "memories": [
                    {
                        "text": "用户在本文留下待核验的问题。",
                        "evidence": [o["evidence_id"] for o in operations],
                    }
                ]
            }
        else:
            result = {
                "classifications": [
                    {
                        "memory_id": r["id"],
                        "dimensions": self.labels(r["text"]),
                    }
                    for r in data["memories"]
                ]
            }
            if self.invalid:
                result["classifications"][0]["memory_id"] = -1
        return ModelInvocationResult(
            invocation_id=request.invocation_id,
            status=ModelInvocationStatus.COMPLETED,
            output_text=json.dumps(result),
        )

    @staticmethod
    def labels(text):
        if "自述" in text:
            return ["personal_background"]
        if "表达" in text:
            return ["content_requirements"]
        if "双类" in text:
            return ["research_focus", "research_progress"]
        return ["research_focus"]


class PortContracts(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.projects = {p: self.root / p for p in ("A", "B")}
        for path in self.projects.values():
            path.mkdir()
        self.provider = Provider()
        self.global_store = MemoryStore(self.root / "global.sqlite3")
        self.global_store.configure("u", True)
        self.service = WorkspaceMemory(
            self.global_store,
            self.provider,
            global_directory=self.root / "memory",
            project_directory=lambda project: self.projects[project] / "memory",
            projects=lambda: [{"id": p, "name": p} for p in self.projects],
            context=lambda *_: {
                "title": "Paper",
                "path": str(self.root / "paper.pdf"),
                "abstract": "Precipitation",
            },
            metadata=lambda *_: {"title": "Paper", "path": str(self.root / "paper.pdf")},
            resolve=lambda *_: "A",
        )

    def test_project_store_and_conversation_publication_share_a_private_directory(self):
        directory = self.projects["A"] / "memory"
        directory.mkdir()
        unrelated = directory / "user-notes.txt"
        unrelated.write_text("Keep this document.")
        self.service.for_project("A")
        publish_document(
            self.root / "conversation.sqlite3",
            "u",
            "project-v3:A",
            1,
            "Saved preference",
            directory=directory,
        )
        self.assertEqual(read_published_document(directory / "MEMORY.md"), "Saved preference")
        self.assertEqual(unrelated.read_text(), "Keep this document.")

    def memory(self, project="A", key="paper", text="关注强降水评价。", now=None):
        service = self.service.for_project(project)
        service.store.configure("u", True)
        event = service.store.observe(
            owner="u",
            kind="literature",
            object_id=key,
            project_id=project,
            action="comment",
            event_id=text + key,
            source="note",
            before={},
            after={"text": text},
            actor="user",
            now=now,
        )
        batch = service.store.pending("u", project_id=project, objects=[("literature", key)])[0]
        self.assertTrue(service.store.commit(batch, [{"text": text, "evidence": [event]}]))
        return service.store.records("u", project_id=project, objects=[("literature", key)])[
            "records"
        ][0]

    async def test_project_sqlite_and_namespaced_markers(self):
        a = self.memory("A", text="我自述是气象专业学生。")
        b = self.memory("B", text="我自述学习了 Python。")
        self.assertEqual(a["id"], b["id"])
        for p in self.projects:
            await self.service.export_files("u", user_id="u", project_id=p)
        text = (self.root / "memory/background.md").read_text()
        self.assertEqual(text.count("[Perception#"), 2)
        for p, service in self.service.project_services().items():
            self.assertEqual(service.store.database.parent, self.projects[p] / "memory")
            self.assertEqual(service.store.records("u")["total"], 1)
        self.assertEqual(self.global_store.records("u")["total"], 0)

    async def test_verbatim_project_publication_and_manual_preservation(self):
        self.memory(text="核验 FSS 阈值；尚未完成实验。\n第二行原句。")
        await self.service.export_files("u", user_id="u", project_id="A")
        path = self.projects["A"] / "memory/research-focus.md"
        first = path.read_text()
        self.assertIn("核验 FSS 阈值；尚未完成实验。\n第二行原句。", first)
        path.write_text("# 手写标题\n\n" + first + "\n人工尾注。\n")
        self.memory(text="改为核验 CSI；实验仍未完成。")
        await self.service.export_files("u", user_id="u", project_id="A")
        actual = path.read_text()
        self.assertIn("# 手写标题", actual)
        self.assertIn("人工尾注。", actual)
        self.assertIn("改为核验 CSI；实验仍未完成。", actual)
        self.assertNotIn("核验 FSS", actual)

    def test_file_update_preserves_memory_id(self):
        first = self.memory(text="原问题")
        second = self.memory(text="更新的问题")
        self.assertEqual(first["id"], second["id"])

    async def test_invalid_selection_leaves_existing_files(self):
        self.memory()
        await self.service.export_files("u", user_id="u", project_id="A")
        path = self.projects["A"] / "memory/research-focus.md"
        before = path.read_bytes()
        self.memory(text="新问题")
        self.provider.invalid = True
        with self.assertRaises(ValueError):
            await self.service.export_files("u", user_id="u", project_id="A")
        self.assertEqual(path.read_bytes(), before)

    async def test_top20_uses_strength_not_insertion_id(self):
        for i in range(21):
            self.memory(key=f"p{i}", text=f"关注点{i}", now=1000 + i)
        store = self.service.for_project("A").store
        with transaction(store.database) as db:
            db.execute(
                "UPDATE perception_scoped_objects SET strength=0.3,half_life=1e12,last_review=1000"
            )
            db.execute("UPDATE perception_scoped_objects SET strength=7 WHERE object_id='p0'")
        await self.service.export_files("u", user_id="u", project_id="A")
        rows = json.loads(self.provider.calls[-1].input_text)["memories"]
        self.assertEqual(len(rows), 21)
        self.assertEqual(rows[0]["text"], "关注点0")
        document = (self.projects["A"] / "memory/research-focus.md").read_text()
        self.assertEqual(document.count("[Perception#"), 20)
        self.assertIn("关注点0", document)

    async def test_scope_switch_stops_model_and_injection_but_not_capture(self):
        self.memory()
        await self.service.export_files("u", user_id="u", project_id="A")
        self.assertTrue(self.service.summary("u", "A", "推荐论文", []))
        self.service.configure_mode("u", "project", False)
        count = len(self.provider.calls)
        await self.service.generate_summary("u", user_id="u", project_id="A")
        self.assertEqual(len(self.provider.calls), count)
        self.assertEqual(self.service.summary("u", "A", "推荐论文", []), "")
        self.assertTrue(
            self.service.capture(
                owner="u",
                kind="literature",
                object_id="new",
                project_id="A",
                action="comment",
                event_id="after-off",
                source="note",
                before={},
                after={"text": "仍记录"},
                actor="user",
            )
        )
        self.assertEqual(self.service.for_project("A").store.observations("u")["total"], 2)

    async def test_unscoped_and_nonfile_perception_never_extracts(self):
        for project, kind in [("", "literature"), ("A", "behavior")]:
            self.service.capture(
                owner="u",
                kind=kind,
                object_id="setting:x" if kind == "behavior" else "paper",
                project_id=project,
                action="change",
                event_id="e" + kind,
                source="test",
                before={},
                after={"text": "x"},
                actor="user",
            )
        await self.service.generate_summary("u", user_id="u", project_id="A")
        self.assertEqual(len(self.provider.calls), 0)
        self.assertEqual(self.service.for_project("A").store.records("u")["total"], 0)

    def test_marker_reconciliation_preserves_manual_paragraphs(self):
        before = "# Manual\n\n[Perception#A-1] Old\ncontinued\n\nManual paragraph\n\n[Perception#A-2] Removed\n"
        result = merge_section(before, "u", "[Perception#A-1] New\nsecond line")
        self.assertIn("Manual paragraph", result)
        self.assertIn("# Manual", result)
        self.assertNotIn("Old", result)
        self.assertNotIn("Removed", result)
        self.assertIn("[Perception#A-1] New\nsecond line", result)

    async def test_idempotent_publish_keeps_manual_bytes_and_uses_cache(self):
        self.memory()
        await self.service.export_files("u", user_id="u", project_id="A")
        path = self.projects["A"] / "memory/research-focus.md"
        path.write_text("# Manual\n\n" + path.read_text() + "\nManual tail.\n")
        before, calls = path.read_bytes(), len(self.provider.calls)
        await self.service.export_files("u", user_id="u", project_id="A")
        await self.service.export_files("u", user_id="u", project_id="A")
        self.assertEqual(before, path.read_bytes())
        self.assertEqual(calls, len(self.provider.calls))

    async def test_decay_removes_publication_without_deleting_sqlite(self):
        self.memory()
        await self.service.export_files("u", user_id="u", project_id="A")
        store = self.service.for_project("A").store
        with transaction(store.database) as db:
            db.execute("UPDATE perception_scoped_objects SET strength=0.001")
        await self.service.export_files("u", user_id="u", project_id="A")
        self.assertNotIn(
            "[Perception#", (self.projects["A"] / "memory/research-focus.md").read_text()
        )
        self.assertEqual(store.records("u")["total"], 1)
        self.assertEqual(self.service.summary("u", "A", "", []), "")

    async def test_capture_disabled_does_not_disable_existing_memory(self):
        self.memory()
        await self.service.export_files("u", user_id="u", project_id="A")
        self.global_store.configure("u", False)
        self.assertTrue(self.service.summary("u", "A", "", []))
        self.service.capture(
            owner="u",
            kind="literature",
            object_id="new",
            project_id="A",
            action="comment",
            event_id="disabled",
            source="note",
            before={},
            after={"text": "ignored"},
            actor="user",
        )
        self.assertEqual(self.service.for_project("A").store.observations("u")["total"], 1)

    async def test_clear_preserves_file_memory_and_manual_text(self):
        self.memory()
        await self.service.export_files("u", user_id="u", project_id="A")
        path = self.projects["A"] / "memory/research-focus.md"
        path.write_text("# Manual\n\n" + path.read_text())
        self.service.clear_group("u", "A")
        self.assertIn("# Manual", path.read_text())
        self.assertNotIn("[Perception#", path.read_text())
        self.assertEqual(self.service.for_project("A").store.records("u")["total"], 1)

    async def test_groups_preview_reads_actual_file_content(self):
        self.memory()
        await self.service.export_files("u", user_id="u", project_id="A")
        path = self.projects["A"] / "memory/research-focus.md"
        path.write_text("# Manual heading\n\n" + path.read_text())
        group = next(g for g in self.service.groups("u")["groups"] if g["id"] == "A")
        self.assertEqual(group["documents"][0]["content"], path.read_text())
        self.assertEqual(group["documents"][0]["path"], str(path))

    async def test_unreadable_project_document_does_not_block_healthy_groups(self):
        self.memory("B")
        await self.service.export_files("u", user_id="u", project_id="B")
        directory = self.projects["A"] / "memory"
        directory.mkdir()
        path = directory / "research-focus.md"
        path.write_bytes(b"\xff")
        groups = {group["id"]: group for group in self.service.groups("u")["groups"]}
        self.assertTrue(groups["A"]["unavailable"])
        self.assertTrue(groups["B"]["entries"])
        self.assertEqual(path.read_bytes(), b"\xff")
        path.write_text("Restored local note.")
        groups = {group["id"]: group for group in self.service.groups("u")["groups"]}
        self.assertFalse(groups["A"].get("unavailable"))

    async def test_real_extraction_path_only_calls_extractor_and_classifier(self):
        self.service.capture(
            owner="u",
            kind="literature",
            object_id="paper",
            project_id="A",
            action="comment",
            event_id="read-note",
            source="note",
            before={},
            after={"text": "核验高雨强表现"},
            actor="user",
        )
        result = await self.service.generate_summary(
            "u", user_id="u", project_id="A", session_id="session-A"
        )
        self.assertEqual(result["processed"], 1)
        self.assertEqual(result["errors"], [])
        self.assertEqual(
            [r.purpose for r in self.provider.calls], ["memory.extract", "memory.classify"]
        )
        self.assertTrue((self.projects["A"] / "memory/research-focus.md").is_file())
        group = next(g for g in self.service.groups("u")["groups"] if g["id"] == "A")
        self.assertEqual(group["entries"][0]["sessionId"], "session-A")

    def test_retention_limit_is_shared_across_project_databases(self):
        with patch("service.perception.workspace.MAX_OBSERVATIONS", 3):
            for i, project in enumerate(("A", "B", "A", "B")):
                self.assertTrue(
                    self.service.capture(
                        owner="u",
                        kind="literature",
                        object_id=f"paper{i}",
                        project_id=project,
                        action="comment",
                        event_id=f"e{i}",
                        source="note",
                        before={},
                        after={"text": f"note{i}"},
                        actor="user",
                        now=1000 + i,
                    )
                )
        total = sum(
            s.store.observations("u")["total"] for s in self.service.project_services().values()
        )
        self.assertEqual(total, 3)

    async def test_global_mode_blocks_background_without_blocking_project(self):
        self.memory(text="我自述是气象专业学生。")
        self.memory(key="focus", text="关注降水评价。")
        self.service.configure_mode("u", "global", False)
        await self.service.generate_summary("u", user_id="u", project_id="A")
        self.assertFalse((self.root / "memory/background.md").exists())
        self.assertTrue((self.projects["A"] / "memory/research-focus.md").exists())
        context = self.service.summary("u", "A", "", [])
        self.assertNotIn("气象专业学生", context)
        self.assertIn("降水评价", context)

    async def test_incremental_classification_updates_only_changed_file(self):
        first = self.memory(key="first", text="关注评价方法。")
        second = self.memory(key="second", text="表达要求：保留证据。")
        await self.service.export_files("u", user_id="u", project_id="A")
        expression = self.projects["A"] / "memory/expression.md"
        unchanged = expression.stat().st_mtime_ns
        before = self.service.files.cached(self.service.for_project("A").store, "u")[second["id"]]
        self.memory(key="first", text="更新评价问题。")
        await self.service.export_files("u", user_id="u", project_id="A")
        rows = json.loads(self.provider.calls[-1].input_text)["memories"]
        self.assertEqual([r["id"] for r in rows], [first["id"]])
        self.assertEqual(
            self.service.files.cached(self.service.for_project("A").store, "u")[second["id"]],
            before,
        )
        self.assertEqual(expression.stat().st_mtime_ns, unchanged)

    async def test_categories_rank_independently_and_background_is_not_pretruncated(self):
        for i in range(21):
            self.memory(key=f"focus{i}", text=f"关注方法{i}。")
            self.memory(key=f"expression{i}", text=f"表达要求{i}。")
        background = self.memory(key="background", text="我自述是学生。", now=1000)
        store = self.service.for_project("A").store
        with transaction(store.database) as db:
            db.execute(
                "UPDATE perception_scoped_objects SET strength=0.3,half_life=1e12,last_review=1000 WHERE object_id='background'"
            )
        await self.service.export_files("u", user_id="u", project_id="A")
        for file in ("research-focus.md", "expression.md"):
            self.assertEqual(
                (self.projects["A"] / "memory" / file).read_text().count("[Perception#"), 20
            )
        self.assertIn("我自述是学生。", (self.root / "memory/background.md").read_text())
        self.assertEqual(len(self.service.files.cached(store, "u")), 43)
        self.assertIn(background["id"], self.service.files.cached(store, "u"))

    async def test_multilabel_memory_is_copied_verbatim_to_each_category(self):
        row = self.memory(text="双类：关注评价方法，下一步核验阈值。")
        await self.service.export_files("u", user_id="u", project_id="A")
        for filename in ("research-focus.md", "research-progress.md"):
            self.assertIn(row["text"], (self.projects["A"] / "memory" / filename).read_text())
        cached = self.service.files.cached(self.service.for_project("A").store, "u")
        self.assertEqual(cached[row["id"]][1], ["research_focus", "research_progress"])

    async def test_disabling_during_extraction_does_not_commit_result(self):
        self.service.capture(
            owner="u",
            kind="literature",
            object_id="paper",
            project_id="A",
            action="comment",
            event_id="e",
            source="note",
            before={},
            after={"text": "核验"},
            actor="user",
        )
        original = self.provider.invoke

        async def disable(request):
            self.service.configure_mode("u", "project", False)
            return await original(request)

        self.provider.invoke = disable
        result = await self.service.consolidate("u", user_id="u", project_id="A")
        self.assertIn("memory_disabled", result["errors"])
        self.assertEqual(self.service.for_project("A").store.records("u")["total"], 0)

    def test_artifact_capture_resolves_project_before_selecting_store(self):
        self.assertTrue(
            self.service.capture(
                owner="u",
                kind="artifact",
                object_id="session:artifact",
                project_id="",
                action="edit",
                event_id="artifact-edit",
                source="artifact",
                before={},
                after={"text": "User revision"},
                actor="user",
            )
        )
        self.assertEqual(self.global_store.observations("u")["records"], [])
        records = self.service.for_project("A").store.observations("u")["records"]
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]["project_id"], "A")

    def test_project_annotation_deletion_withdraws_all_scoped_archives(self):
        records = {"marks": [{"id": "mark-one", "text": "Local evidence"}]}
        for project in ("A", "B"):
            self.service.capture_records(
                owner="u",
                object_id="paper",
                source="attachment",
                before={},
                after=records,
                event_id=f"create-{project}",
                project_id=project,
            )
            store = self.service.for_project(project).store
            batch = store.pending("u", project_id=project)[0]
            self.assertTrue(
                store.commit(
                    batch,
                    [
                        {
                            "text": "Local annotation",
                            "evidence": [batch["events"][0]["id"]],
                        }
                    ],
                )
            )
        self.service.capture_records(
            owner="u",
            object_id="paper",
            source="attachment",
            before=records,
            after={"marks": []},
            event_id="delete-mark",
            project_id="B",
        )
        for project in ("A", "B"):
            store = self.service.for_project(project).store
            self.assertEqual(store.archives("u", "literature", "paper", project), [])
            row = store.records("u", project_id=project)["records"][0]
            self.assertFalse(row["active"])
            self.assertFalse(row["scope_valid"])

    def test_artifact_capture_denied_before_creating_project_store(self):
        def denied(*_args):
            raise PermissionError("artifact_not_owned")

        self.service.resolve = denied
        self.assertFalse(
            self.service.capture(
                owner="u",
                kind="artifact",
                object_id="foreign:artifact",
                project_id="B",
                action="edit",
                event_id="denied-edit",
                source="artifact",
                before={},
                after={"text": "Unauthorized"},
                actor="user",
            )
        )
        self.assertEqual(self.service.project_services(), {})
        self.assertEqual(self.global_store.observations("u")["records"], [])

    def test_source_withdrawal_keeps_file_memory_id_and_disables_recall(self):
        first = self.memory(text="待删除的局部问题。")
        store = self.service.for_project("A").store
        store.observe(
            owner="u",
            kind="literature",
            object_id="paper",
            project_id="A",
            action="edit",
            event_id="withdraw",
            source="note",
            before={},
            after={"deleted": True},
            actor="user",
        )
        row = store.records("u", project_id="A")["records"][0]
        self.assertEqual(row["id"], first["id"])
        self.assertFalse(row["active"])
        self.assertFalse(row["scope_valid"])
        self.assertEqual(store.pending("u", project_id="A")[0]["memories"], [])
        next_row = self.memory(text="新的局部问题。")
        self.assertEqual(next_row["id"], first["id"])
        self.assertTrue(next_row["active"])


if __name__ == "__main__":
    unittest.main()


class PerceptionPreviewContract(unittest.TestCase):
    def test_receipt_without_rowid_keeps_its_native_layout_during_startup_preview(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary).resolve() / "perception.sqlite3"
            MemoryStore(path)
            owners = (
                SchemaOwner(
                    "perception",
                    MemoryStore.inspect_connection,
                    MemoryStore.initialize_schema,
                    MemoryStore.inspect_rows,
                ),
            )
            source = preview_database(path, "perception", owners)
            check = require_candidate_layout(source, source, owners)
            self.assertIn("perception", check.row_readers)
            receipt = next(row for row in source.objects if row.name == "perception_receipts")
            self.assertIn("WITHOUT ROWID", receipt.sql.upper())
