"""Background updates use current raw evidence without creating project entries globally."""

import tempfile
import unittest
from copy import deepcopy
from pathlib import Path

from service.memory.persistence.bindings import MemoryBindings
from service.memory.persistence.library import LibraryAdministration
from service.memory.persistence.store import MemoryStore
from service.memory.service.reading import MemoryLibrary

from .contract_memory_scope_generation import ScopedModel


class BackgroundModel(ScopedModel):
    def __init__(self):
        super().__init__()
        self.requests = []
        self.next_records = []
        self.revise = False
        self.fail_once = False
        self.ignored_reference_texts = set()

    async def complete(self, system, payload, schema, purpose):
        self.requests.append((purpose, deepcopy(payload), deepcopy(schema)))
        if purpose == "extraction":
            message = payload["messages"][-1]["id"]
            return {
                "output": {
                    "user": [
                        {
                            "id": str(i),
                            "dimension": dimension,
                            "what": text,
                            "scope": None,
                            "temporal_expression": None,
                            "primary_evidence": [{"source_id": message, "quote": text}],
                            "context_source_ids": [],
                        }
                        for i, (dimension, text) in enumerate(self.next_records)
                    ],
                    "assistant": [],
                }
            }
        if purpose == "maintenance" and payload["dimension"] == "personal_background":
            if self.fail_once:
                self.fail_once = False
                raise ValueError("background interruption")
            if self.revise:
                entries = deepcopy(payload["existing_memories"])
                for entry in entries:
                    entry["memory"] = "The user has completed one LoRA experiment."
                    entry["support_memory_ids"].extend(
                        item["id"] for item in payload["new_memories"]
                    )
                    entry["support_memory_ids"].extend(
                        item["id"]
                        for item in payload["related_new_memories"]
                        if item["memory"] not in self.ignored_reference_texts
                    )
                return {"output": {"items": entries}}
        return await super().complete(system, payload, schema, purpose)


class BackgroundTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for namespace in ("global", "A", "B"):
            (self.root / namespace).mkdir()
        self.store = MemoryStore(
            self.root / "memory.sqlite3",
            document_directory=lambda owner, namespace: self.root
            / namespace.removeprefix("project-v3:")
            / "memory",
        )
        MemoryBindings(self.store.path).initialize()
        self.model = BackgroundModel()
        self.service = MemoryLibrary(self.store, self.model)
        self.owner = "researcher"

    async def generate(self, name, records, scopes=("global", "project"), project="A"):
        self.model.next_records = records
        return await self.service.ingest(
            self.owner,
            "project-v3:" + project,
            {
                "id": name,
                "messages": [
                    {
                        "id": name,
                        "role": "user",
                        "text": " / ".join(text for _, text in records) or "Hello",
                        "time": "2026-11-19T12:00:00Z",
                    }
                ],
            },
            maintenance_scopes=scopes,
        )

    def requests(self, purpose):
        return [entry for entry in self.model.requests if entry[0] == purpose]

    async def seed(self):
        await self.generate("initial", [("personal_background", "The user has never done LoRA.")])
        return self.store.consolidated(self.owner, "global")[0]

    async def test_update_without_direct_background_and_keep_sources_after_project_clear(self):
        old = await self.seed()
        self.model.revise = True
        await self.generate(
            "practice",
            [("research_arrangements_and_progress", "User completed a LoRA experiment.")],
        )
        current = self.store.consolidated(self.owner, "global")[0]
        self.assertEqual(old["id"], current["id"])
        self.assertEqual(current["dimension"], "personal_background")
        self.assertEqual(len(current["support_memory_ids"]), 2)
        self.assertEqual(len(self.store.records(self.owner, "global")), 2)
        LibraryAdministration(
            self.store.path, document_directory=self.store.document_directory
        ).clear(self.owner, "project-v3:A")
        evidence = self.store.raw_evidence(self.owner, "global", current["support_memory_ids"])
        self.assertEqual(
            {e["dimension"] for e in evidence},
            {"personal_background", "research_arrangements_and_progress"},
        )
        self.assertTrue(all(e["source_times"][0]["time"] for e in evidence))
        self.assertEqual(len(self.service.search(self.owner, "global", "LoRA")["results"]), 1)
        sources = self.store.sources(self.owner, "global")
        self.assertTrue(any("completed" in s["text"] for s in sources))

    async def test_project_disabled_still_updates_background_and_global_disabled_does_not(self):
        old = await self.seed()
        self.model.revise = True
        await self.generate(
            "practice",
            [("research_arrangements_and_progress", "User completed a LoRA experiment.")],
            scopes=("global",),
        )
        self.assertEqual(self.store.revision(self.owner, "project-v3:A"), 0)
        self.assertEqual(self.store.consolidated(self.owner, "global")[0]["id"], old["id"])
        revision = self.store.revision(self.owner, "global")
        await self.generate(
            "project-only",
            [
                ("personal_background", "User became a doctoral student."),
                ("research_focus", "Study news retrieval."),
            ],
            scopes=("project",),
            project="B",
        )
        self.assertEqual(self.store.revision(self.owner, "global"), revision)
        self.assertTrue(self.store.consolidated(self.owner, "project-v3:B"))

    async def test_no_match_or_empty_extraction_checks_background_without_overview_call(self):
        old = await self.seed()
        path = self.root / "global" / "memory" / "MEMORY.md"
        text, modified = path.read_bytes(), path.stat().st_mtime_ns
        count = len(self.requests("overview"))
        for name, records in (("no-match", [("research_focus", "海洋酸化")]), ("empty", [])):
            await self.generate(name, records, scopes=("global",), project="B")
            self.assertEqual(self.store.consolidated(self.owner, "global"), [old])
            request = self.requests("maintenance")[-1]
            self.assertEqual(request[1]["related_new_memories"], [])
            self.assertNotIn(
                "new", request[2]["properties"]["items"]["items"]["properties"]["id"]["enum"]
            )
        self.assertEqual(len(self.requests("overview")), count)
        self.assertEqual((path.read_bytes(), path.stat().st_mtime_ns), (text, modified))

    async def test_keyword_match_is_optional_evidence_and_retry_reuses_extraction(self):
        old = await self.seed()
        self.model.fail_once = True
        records = [("research_arrangements_and_progress", "Assistant proposes LoRA training.")]
        with self.assertRaisesRegex(ValueError, "background interruption"):
            await self.generate("proposal", records, scopes=("global",))
        self.assertTrue(
            any("proposes" in source["text"] for source in self.store.sources(self.owner, "global"))
        )
        count = len(self.requests("extraction"))
        result = await self.generate("proposal", records, scopes=("global",))
        self.assertEqual(len(self.requests("extraction")), count)
        self.assertEqual(self.store.consolidated(self.owner, "global"), [old])
        self.assertEqual(self.store.sources(self.owner, "global", result["id"]), [])
        self.assertEqual(
            {record["id"] for record in self.store.records(self.owner, "global")},
            set(old["support_memory_ids"]),
        )
        request = self.requests("maintenance")[-1][1]
        self.assertEqual(len(request["related_new_memories"]), 1)
        self.assertEqual(request["new_memories"], [])

    async def test_unused_keyword_match_does_not_retain_raw_memory_or_sources(self):
        old = await self.seed()
        old_sources = self.store.sources(self.owner, "global")
        revision = self.store.revision(self.owner, "global")
        records = [("research_arrangements_and_progress", "Assistant proposes LoRA training.")]
        result = await self.generate("unused-proposal", records, scopes=("global",))
        request = self.requests("maintenance")[-1][1]
        self.assertEqual(len(request["related_new_memories"]), 1)
        self.assertEqual(self.store.consolidated(self.owner, "global"), [old])
        self.assertEqual(self.store.revision(self.owner, "global"), revision)
        self.assertEqual(self.store.sources(self.owner, "global"), old_sources)
        self.assertEqual(self.store.sources(self.owner, "global", result["id"]), [])
        self.assertEqual(
            {record["id"] for record in self.store.records(self.owner, "global")},
            set(old["support_memory_ids"]),
        )

    async def test_empty_background_does_not_create_entries_from_project_evidence(self):
        await self.generate(
            "no-background",
            [("research_arrangements_and_progress", "User completed a LoRA experiment.")],
            scopes=("global",),
        )
        self.assertEqual(self.store.consolidated(self.owner, "global"), [])
        request = self.requests("maintenance")[-1]
        self.assertEqual(request[2]["properties"]["items"]["maxItems"], 0)
        self.assertEqual(request[1]["related_new_memories"], [])

    async def test_only_cited_candidates_survive_with_shared_source_and_direct_background(self):
        old = await self.seed()
        self.model.revise = True
        ignored = "Assistant proposes further LoRA training."
        self.model.ignored_reference_texts = {ignored}
        snapshot = {
            "id": "mixed",
            "messages": [
                {"id": "used", "role": "user", "text": "I completed LoRA; more was proposed."},
                {"id": "unused", "role": "assistant", "text": ignored},
                {"id": "direct", "role": "user", "text": "I have never done LoRA."},
                {
                    "id": "history",
                    "origin_id": ["initial", "initial"],
                    "role": "user",
                    "text": "The user has never done LoRA.",
                    "time": "2026-11-19T12:00:00Z",
                },
            ],
        }
        records = [
            {
                "id": name,
                "dimension": dimension,
                "memory": memory,
                "source_ids": sources,
            }
            for name, dimension, memory, sources in (
                ("used", "research_arrangements_and_progress", "User completed LoRA.", ["used"]),
                (
                    "unused",
                    "research_arrangements_and_progress",
                    ignored,
                    ["unused", "used", "direct", "history"],
                ),
                ("direct", "personal_background", "The user has never done LoRA.", ["direct"]),
            )
        ]
        result = await self.service.ingest_records(self.owner, "global", snapshot, records, "mixed")
        retained = self.store.records(self.owner, "global")
        self.assertEqual({record["local_id"] for record in retained}, {"user_0", "used", "direct"})
        current = self.store.consolidated(self.owner, "global")[0]
        self.assertEqual(set(current["support_memory_ids"]), {record["id"] for record in retained})
        self.assertEqual(
            {
                source["local_id"]
                for source in self.store.sources(self.owner, "global", result["id"])
            },
            {"used", "direct"},
        )
        self.assertEqual(
            {source["text"] for source in self.store.sources(self.owner, "global")},
            {
                "The user has never done LoRA.",
                snapshot["messages"][0]["text"],
                snapshot["messages"][2]["text"],
            },
        )
        self.assertEqual(
            len(self.store.raw_evidence(self.owner, "global", old["support_memory_ids"])), 1
        )
        count = len(self.model.requests)
        repeated = await self.service.ingest_records(
            self.owner, "global", snapshot, records, "mixed"
        )
        self.assertTrue(repeated["replayed"])
        self.assertEqual(len(self.model.requests), count)


if __name__ == "__main__":
    unittest.main()
