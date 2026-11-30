"""Regression checks for single-call, independently scoped memory generation."""

import asyncio
import json
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from jsonschema import ValidationError

from service.memory.api.routes import SessionMemoryJobs
from service.memory.domain import attribution, model, overview
from service.memory.persistence.bindings import MemoryBindings
from service.memory.persistence.library import LibraryAdministration
from service.memory.persistence.store import GENERATION_USAGE_TRACKING, MemoryStore
from service.memory.service.binding import SessionMemory
from service.memory.service.generation import partition_snapshot
from service.memory.service.identifiers import RequestIdentifiers
from service.memory.service.presentation import library_group, session_group
from service.memory.service.reading import MemoryLibrary
from service.memory.service.reflection import MemoryReflection
from service.platform.activity import Activities
from service.platform.memory import (
    MEMORY_DIMENSION_HEADINGS,
    MEMORY_DIMENSIONS,
    MemoryBindingRequest,
    MemorySearch,
)


class IncrementalInputContract(unittest.TestCase):
    def test_new_ids_alias_and_restore_without_narrowing_existing_evidence_schema(self):
        messages = [
            {"id": "old-user", "role": "user", "text": "I study retrieval."},
            {"id": "old-assistant", "role": "assistant", "text": "Compare chapter headings."},
            {"id": "new-user", "role": "user", "text": "Use that plan."},
        ]
        payload = attribution.payload_for(messages, ["new-user"])
        schema = attribution.schema_for(messages)
        wire, reverse = attribution.alias_request({"payload": payload, "schema": schema})
        self.assertEqual(wire["payload"]["new_message_ids"], ["S3"])
        self.assertEqual(payload["new_message_ids"], ["new-user"])
        primary = wire["schema"]["properties"]["user"]["items"]["properties"]["primary_evidence"]
        self.assertEqual(primary["items"]["properties"]["source_id"]["enum"], ["S1", "S3"])
        for source, text in (("S3", "Use that plan."), ("S1", "I study retrieval.")):
            with self.subTest(source=source):
                output = {
                    "user": [
                        {
                            "id": "u1",
                            "dimension": "research_arrangements_and_progress",
                            "what": text,
                            "scope": None,
                            "temporal_expression": None,
                            "primary_evidence": [{"source_id": source, "quote": text}],
                            "context_source_ids": ["S2"],
                        }
                    ],
                    "assistant": [],
                }
                restored = attribution.restore(attribution.BRANCH, output, reverse)
                projected, _ = attribution.project_request(
                    attribution.BRANCH, restored, payload, schema, messages
                )
                self.assertEqual(
                    projected["memories"][0]["source_ids"], [reverse[source], "old-assistant"]
                )
        self.assertEqual(
            attribution.payload_for(messages)["new_message_ids"],
            [message["id"] for message in messages],
        )


class OverviewSchemaContract(unittest.TestCase):
    def document(self):
        work = {dimension: [] for dimension in model.DIMENSIONS}
        work.update(title="Rice drought study", title_support_ids=["r1"])
        work["research_focus"] = [
            {
                "primary_record_id": "r1",
                "support_record_ids": ["r1"],
                "summary": "Study drought resistance in rice.",
            }
        ]
        return {"store_revision": "1", "works": [work]}

    def test_wire_schema_avoids_unsupported_array_uniqueness(self):
        def check(node):
            if isinstance(node, dict):
                self.assertNotIn("uniqueItems", node)
                for value in node.values():
                    check(value)
            elif isinstance(node, list):
                for value in node:
                    check(value)

        check(overview.schema(1, {"r1": "research_focus"}))

    def test_cross_dimension_evidence_is_preserved_for_readback(self):
        dimensions = {
            "r1": "research_focus",
            "r2": "research_focus",
            "r3": "collaboration_arrangements",
        }
        texts = {key: f"Record {key}." for key in dimensions}
        document = self.document()
        work = document["works"][0]
        work["title_support_ids"] = ["r3"]
        item = work["research_focus"][0]
        item["support_record_ids"] = ["r3", "r2"]
        published = overview.project_for_publication(document, 1, dimensions, texts)
        self.assertEqual(published["items"][0]["support_record_ids"], ["r1", "r3", "r2"])

    def test_duplicate_summary_evidence_is_published_once_in_first_seen_order(self):
        document = self.document()
        document["works"][0]["research_focus"][0]["support_record_ids"] = ["r2", "r1", "r2"]
        dimensions = {"r1": "research_focus", "r2": "research_focus"}
        texts = {key: f"Record {key}." for key in dimensions}
        overview.validate(document, 1, dimensions, texts)
        published = overview.project_for_publication(document, 1, dimensions, texts)
        self.assertEqual(published["items"][0]["support_record_ids"], ["r1", "r2"])

    def test_duplicate_title_evidence_and_unknown_summary_evidence_fail(self):
        dimensions = {"r1": "research_focus"}
        texts = {"r1": "Study drought resistance in rice."}
        overview.validate(self.document(), 1, dimensions, texts)
        document = self.document()
        document["works"][0]["title_support_ids"] = ["r1", "r1"]
        with self.assertRaises(ValueError):
            overview.validate(document, 1, dimensions, texts)
        document = self.document()
        document["works"][0]["research_focus"][0]["support_record_ids"] = ["unknown"]
        with self.assertRaises(ValidationError):
            overview.validate(document, 1, dimensions, texts)


class ScopedModel:
    def __init__(self):
        self.extractions = 0
        self.fail_project_once = False
        self.all_dimensions = False
        self.include_background = True

    async def complete(self, system, payload, schema, purpose):
        if purpose != "extraction":
            if (
                self.fail_project_once
                and purpose == "maintenance"
                and payload["dimension"] == "research_focus"
            ):
                self.fail_project_once = False
                raise ValueError("simulated interruption")
            if purpose == "maintenance":
                items = payload["existing_memories"]
                for entry in payload["new_memories"]:
                    target = next(
                        (item for item in items if item["memory"] == entry["memory"]), None
                    )
                    if target is None:
                        target = {
                            "id": "new",
                            "dimension": payload["dimension"],
                            "memory": entry["memory"],
                            "support_memory_ids": [],
                        }
                        items.append(target)
                    target["support_memory_ids"].append(entry["id"])
                return {"output": {"items": items}}
            work = {dim: [] for dim in model.DIMENSIONS}
            work.update(title=None, title_support_ids=[])
            for entry in payload["entries"]:
                work[entry["dimension"]].append(
                    {
                        "primary_record_id": entry["id"],
                        "support_record_ids": [],
                        "summary": entry["memory"],
                    }
                )
            return {"output": {"store_revision": payload["store_revision"], "works": [work]}}
        self.extractions += 1
        message = payload["messages"][0]
        background, research = message["text"].split(" | ")

        def fact(dimension, text):
            return {
                "id": dimension,
                "dimension": dimension,
                "primary_evidence": [{"source_id": message["id"], "quote": text}],
                "context_source_ids": [],
                "scope": None,
                "what": text,
                "temporal_expression": None,
            }

        facts = [fact("research_focus", research)]
        if self.include_background:
            facts.append(fact("personal_background", background))
        if self.all_dimensions:
            facts.extend(
                fact(dimension, research)
                for dimension in (
                    "collaboration_arrangements",
                    "output_requirements",
                    "research_arrangements_and_progress",
                )
            )
        return {
            "output": {
                "user": facts,
                "assistant": [],
            }
        }


class ScopeGenerationTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.path = Path(temporary.name) / "memory.sqlite3"
        self.home = self.path.parent / "home"
        self.home.mkdir()
        self.projects = {name: self.path.parent / name for name in ("A", "B")}
        for root in self.projects.values():
            root.mkdir()
            (root / "sessions").mkdir()
        self.store = MemoryStore(self.path, document_directory=self.document_directory)
        self.bindings = MemoryBindings(self.path)
        self.bindings.initialize()
        self.model = ScopedModel()
        self.service = MemoryLibrary(self.store, self.model)
        self.owner = "researcher"
        self.a = "project-v3:A"
        self.b = "project-v3:B"

    def document_directory(self, owner, namespace):
        root = (
            self.home
            if namespace == "global"
            else self.projects[namespace.removeprefix("project-v3:")]
        )
        return root / "memory"

    async def test_session_changes_keep_exact_before_after_and_exclude_support_only_updates(self):
        async def ingest(session, text):
            snapshot = self.snapshot("A")
            snapshot["id"] = "session_" + session
            snapshot["messages"][0]["text"] = "I study acoustics. | " + text
            return await self.service.ingest(self.owner, self.a, snapshot)

        await ingest("one", "Evaluate the first baseline.")
        complete = self.model.complete

        async def correct(system, payload, schema, purpose):
            if purpose == "maintenance" and payload["existing_memories"]:
                item = deepcopy(payload["existing_memories"][0])
                item["memory"] = payload["new_memories"][-1]["memory"]
                item["support_memory_ids"] = list(
                    dict.fromkeys(
                        item["support_memory_ids"] + [x["id"] for x in payload["new_memories"]]
                    )
                )
                return {"output": {"items": [item]}}
            return await complete(system, payload, schema, purpose)

        with patch.object(self.model, "complete", side_effect=correct):
            await ingest("two", "Evaluate the corrected baseline.")
            await ingest("three", "Evaluate the corrected baseline.")

        one = session_group(self.service, self.owner, "one", "A")
        two = session_group(self.service, self.owner, "two", "A")
        self.assertEqual(len(one["entries"]), 1)
        self.assertEqual(one["entries"][0]["change"], "added")
        self.assertIsNone(one["entries"][0]["previous"])
        self.assertEqual(one["entries"][0]["content"], "Evaluate the first baseline.")
        self.assertEqual(len(two["entries"]), 1)
        self.assertEqual(two["entries"][0]["change"], "updated")
        self.assertEqual(two["entries"][0]["previous"], "Evaluate the first baseline.")
        self.assertEqual(two["entries"][0]["content"], "Evaluate the corrected baseline.")
        self.assertFalse(session_group(self.service, self.owner, "three", "A")["entries"])
        with patch.object(self.model, "complete", side_effect=correct):
            await ingest("two", "Evaluate the final baseline.")
        repeated = session_group(self.service, self.owner, "two", "A")["entries"]
        self.assertEqual(len(repeated), 2)
        self.assertEqual(repeated[0], two["entries"][0])
        self.assertEqual(repeated[1]["previous"], "Evaluate the corrected baseline.")
        self.assertEqual(repeated[1]["content"], "Evaluate the final baseline.")
        self.assertFalse(session_group(self.service, "other", "two", "A")["entries"])
        self.assertFalse(session_group(self.service, self.owner, "two", "B")["entries"])
        self.administration().clear(self.owner, self.a)
        self.assertFalse(session_group(self.service, self.owner, "one", "A")["entries"])

    def administration(self):
        return LibraryAdministration(self.path, document_directory=self.document_directory)

    async def test_global_and_project_revisions_change_only_with_consolidated_results(self):
        calls = []
        complete = self.model.complete

        async def recorded(system, payload, schema, purpose):
            calls.append(purpose)
            return await complete(system, payload, schema, purpose)

        self.model.complete = recorded
        for namespace, dimension in (("global", "personal_background"), (self.a, "research_focus")):
            with self.subTest(namespace=namespace):

                async def ingest(name, text):
                    result = await self.service.ingest_records(
                        self.owner,
                        namespace,
                        {
                            "id": name,
                            "messages": [
                                {
                                    "id": "user",
                                    "role": "user",
                                    "text": text,
                                    "time": "2026-11-19T12:00:00Z",
                                }
                            ],
                        },
                        [
                            {
                                "id": "fact",
                                "dimension": dimension,
                                "memory": text,
                                "source_ids": ["user"],
                            }
                        ],
                        name,
                    )
                    self.service.documents.synchronize(self.owner, namespace)
                    return result

                await ingest("initial", "Initial information.")
                old = self.store.consolidated(self.owner, namespace)
                overview = self.store.overview(self.owner, namespace, 1)
                path = self.document_directory(self.owner, namespace) / "MEMORY.md"
                content, modified = path.read_bytes(), path.stat().st_mtime_ns
                summaries, maintenance = calls.count("overview"), calls.count("maintenance")

                unchanged = await self.service.reflect(self.owner, namespace, "2026-11-19")
                self.assertEqual(unchanged["status"], "committed")
                self.assertEqual(unchanged["revision"], 1)
                self.assertGreater(calls.count("maintenance"), maintenance)
                self.assertEqual(calls.count("overview"), summaries)
                self.assertEqual(self.store.revision(self.owner, namespace), 1)
                self.assertEqual(self.store.consolidated(self.owner, namespace), old)
                self.assertEqual(self.store.overview(self.owner, namespace, 1), overview)
                self.assertEqual((path.read_bytes(), path.stat().st_mtime_ns), (content, modified))

                changed = await ingest("additional", "Additional supported information.")
                self.assertEqual(changed["revision"], 2)
                self.assertEqual(self.store.revision(self.owner, namespace), 2)
                self.assertEqual(len(self.store.consolidated(self.owner, namespace)), 2)
                self.assertEqual(calls.count("overview"), summaries + 1)
                self.assertNotEqual(path.read_bytes(), content)

                # A new citation changes the result even when prose and source time match;
                # the existing overview-input comparison can still reuse the overview.
                repeated = await ingest("extra-citation", "Additional supported information.")
                self.assertEqual(repeated["revision"], 3)
                current = self.store.consolidated(self.owner, namespace)
                entry = next(
                    item
                    for item in current
                    if item["memory"] == "Additional supported information."
                )
                self.assertEqual(len(entry["support_memory_ids"]), 2)
                self.assertEqual(calls.count("overview"), summaries + 1)

    async def test_empty_overview_groups_do_not_block_publication(self):
        complete = self.model.complete

        async def with_empty_groups(system, payload, schema, purpose):
            result = await complete(system, payload, schema, purpose)
            if purpose == "overview":
                empty = {dim: [] for dim in model.DIMENSIONS}
                empty.update(title=None, title_support_ids=[])
                result["output"]["works"].insert(0, empty)
                result["output"]["works"].append(deepcopy(empty))
            return result

        with patch.object(self.model, "complete", side_effect=with_empty_groups):
            result = await self.service.ingest(
                self.owner, self.a, self.snapshot("A"), maintenance_scopes=("project",)
            )
        self.assertTrue(result["overview_published"])
        entries = self.store.overview(self.owner, self.a, 1)
        self.assertTrue(entries)
        self.assertTrue(all(item["text"].strip() for item in entries))

    async def test_cross_dimension_primary_publishes_markdown_and_resolves_to_source(self):
        complete = self.model.complete

        async def misplaced(system, payload, schema, purpose):
            result = await complete(system, payload, schema, purpose)
            if purpose == "overview":
                work = result["output"]["works"][0]
                work["output_requirements"], work["research_focus"] = work["research_focus"], []
            return result

        with patch.object(self.model, "complete", side_effect=misplaced):
            result = await self.service.ingest(
                self.owner, self.a, self.snapshot("A"), maintenance_scopes=("project",)
            )
        self.assertTrue(result["overview_published"], result["overview_error"])
        path = self.document_directory(self.owner, self.a) / "MEMORY.md"
        self.assertIn("Evaluate A-private baseline. [p1]", path.read_text())
        self.assertEqual(
            self.store.overview(self.owner, self.a, 1)[0]["dimension"], "output_requirements"
        )
        agent = SessionMemory(self.service, self.bindings, project_for_session=lambda *_: "A")
        agent.set_switches(
            "session", self.owner, MemoryBindingRequest(global_enabled=False, project_enabled=True)
        )
        page = agent.query("session", "read", "read", {"refs": ["p1"]})
        self.assertEqual([m["dimension"] for m in page["memories"]], ["research_focus"])
        source = agent.query("session", "source", "source", {"source_ids": page["source_ids"]})
        self.assertEqual(source["sources"][0]["text"], self.snapshot("A")["messages"][0]["text"])

    def test_empty_groups_are_absent_from_candidates_and_references(self):
        empty = {dim: [] for dim in model.DIMENSIONS}
        empty.update(title="Unused task", title_support_ids=["unused"])
        document = {"store_revision": "1", "works": [empty]}
        self.assertFalse(overview.has_content(document))
        self.assertEqual(overview.reference_order(document), [])
        self.assertEqual(overview.candidate_payload(document), {"candidate_works": []})
        dimensions = {"unused": "research_focus"}
        texts = {"unused": "An unselected topic."}
        self.assertEqual(overview.combine([document], 1, dimensions, texts)["works"], [])

    def test_nonempty_group_still_requires_task_evidence(self):
        work = {dim: [] for dim in model.DIMENSIONS}
        work.update(title="A task", title_support_ids=[])
        work["research_focus"] = [
            {"primary_record_id": "r1", "support_record_ids": [], "summary": "A topic."}
        ]
        with self.assertRaisesRegex(ValueError, "named_title_sources_required"):
            overview.validate(
                {"store_revision": "1", "works": [work]},
                1,
                {"r1": "research_focus"},
                {"r1": "A topic."},
            )

    def snapshot(self, project):
        return {
            "id": f"session-{project}",
            "messages": [
                {
                    "id": "u1",
                    "role": "user",
                    "text": f"I study acoustics. | Evaluate {project}-private baseline.",
                },
            ],
        }

    async def test_projects_share_background_with_full_sources_and_generate_once_per_snapshot(self):
        await asyncio.gather(
            *(
                self.service.ingest(self.owner, ns, self.snapshot(label))
                for ns, label in ((self.a, "A"), (self.b, "B"))
            )
        )
        self.assertEqual(self.model.extractions, 2)
        for target, expected, hidden in (
            ("global", "acoustics", "private"),
            (self.a, "A-private", "B-private"),
            (self.b, "B-private", "A-private"),
        ):
            rows = self.store.consolidated(self.owner, target)
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["dimension"] == "personal_background", target == "global")
            document = self.service.documents.synchronize(self.owner, target)["files"]["MEMORY.md"]
            self.assertIn(expected, document["text"])
            self.assertNotIn(hidden, document["text"])
            self.assertIn("[g1]" if target == "global" else "[p1]", document["text"])
            sources = self.store.sources(self.owner, target)
            if target != "global":
                self.assertTrue(all(hidden not in row["text"] for row in sources))
            else:
                self.assertEqual(
                    {s["text"] for s in sources},
                    {self.snapshot(k)["messages"][0]["text"] for k in ("A", "B")},
                )
            self.assertTrue(all(expected in row["text"] for row in sources))
            if target != "global":
                self.assertTrue(all("acoustics" in row["text"] for row in sources))
        global_rev = self.store.revision(self.owner, "global")
        await self.service.ingest(self.owner, self.a, self.snapshot("A"))
        self.assertEqual(self.model.extractions, 2)
        self.assertEqual(self.store.revision(self.owner, "global"), global_rev)
        current = self.service.documents.synchronize(self.owner, "global")["files"]["MEMORY.md"]
        current_path = self.home / "memory" / "MEMORY.md"
        self.assertEqual(current_path.read_text(), current["text"])
        self.administration().clear(self.owner, self.a)
        self.assertTrue(current_path.exists())
        await self.service.ingest(self.owner, self.a, self.snapshot("A"))
        self.assertEqual(self.store.revision(self.owner, "global"), global_rev)

    async def test_retry_resumes_from_successful_scope_and_cached_extraction(self):
        self.model.fail_project_once = True
        with self.assertRaises(Exception):
            await self.service.ingest(self.owner, self.a, self.snapshot("A"))
        self.assertEqual(1, self.store.revision(self.owner, "global"))
        self.assertEqual(0, self.store.revision(self.owner, self.a))
        result = await self.service.ingest(self.owner, self.a, self.snapshot("A"))
        self.assertEqual(1, self.model.extractions)
        self.assertEqual(result["scope_revisions"], {"global": 1, "project": 1})

    async def test_overview_examples_match_the_scope_sent_to_the_model(self):
        with patch.object(self.model, "complete", wraps=self.model.complete) as complete:
            result = await self.service.ingest(self.owner, self.a, self.snapshot("A"))
        self.assertTrue(result["overview_published"])
        observed = []
        for call in complete.await_args_list:
            system, payload, _, purpose = call.args
            if purpose != "overview":
                continue
            global_scope = payload["entries"][0]["dimension"] == "personal_background"
            observed.append(global_scope)
            expected = (
                {"personal_background"}
                if global_scope
                else set(model.DIMENSIONS) - {"personal_background"}
            )
            definitions = {
                line[2:].split(":", 1)[0] for line in system.splitlines() if line.startswith("- ")
            }
            self.assertEqual(definitions, expected)
            sample = system.split("Complete example (fictional, not actual evidence):\n")[
                1
            ].splitlines()
            entries = json.loads(sample[0].removeprefix("Input: "))["entries"]
            output = json.loads(sample[1].removeprefix("Output: "))
            dimensions = {entry["id"]: entry["dimension"] for entry in entries}
            self.assertEqual(set(dimensions.values()), expected)
            overview.validate(
                output,
                output["store_revision"],
                dimensions,
                {e["id"]: e["memory"] for e in entries},
            )
            if not global_scope:
                self.assertTrue(
                    any(
                        work["title"] is None and work["research_focus"] for work in output["works"]
                    )
                )
        self.assertCountEqual(observed, [True, False])

    async def test_project_overview_can_finish_while_global_overview_waits(self):
        global_started = asyncio.Event()
        project_finished = asyncio.Event()
        complete = self.model.complete

        async def overlapping(system, payload, schema, purpose):
            if purpose == "overview":
                personal = payload["entries"][0]["dimension"] == "personal_background"
                if personal:
                    global_started.set()
                    await asyncio.wait_for(project_finished.wait(), 5)
                else:
                    await asyncio.wait_for(global_started.wait(), 5)
                    result = await complete(system, payload, schema, purpose)
                    project_finished.set()
                    return result
            return await complete(system, payload, schema, purpose)

        with patch.object(self.model, "complete", side_effect=overlapping):
            result = await self.service.ingest(self.owner, self.a, self.snapshot("A"))
        self.assertTrue(project_finished.is_set())
        self.assertTrue(result["overview_published"])
        self.assertEqual(result["scope_revisions"], {"global": 1, "project": 1})
        for namespace in ("global", self.a):
            path = self.document_directory(self.owner, namespace)
            self.assertTrue((path / "MEMORY.md").is_file())
            self.assertFalse(list(path.glob("*.pending")))

    async def test_global_failure_joins_project_and_retry_reuses_project(self):
        complete = self.model.complete
        failed = asyncio.Event()

        async def fail_global(system, payload, schema, purpose):
            if purpose == "maintenance":
                if payload["dimension"] == "personal_background":
                    failed.set()
                    raise ValueError("global failed")
                await failed.wait()
                await asyncio.sleep(0)
            return await complete(system, payload, schema, purpose)

        with patch.object(self.model, "complete", side_effect=fail_global):
            with self.assertRaisesRegex(ValueError, "global failed"):
                await self.service.ingest(self.owner, self.a, self.snapshot("A"))
        self.assertEqual(self.store.revision(self.owner, "global"), 0)
        self.assertEqual(self.store.revision(self.owner, self.a), 1)
        project_calls = len(self.store.calls(self.owner, self.a))
        result = await self.service.ingest(self.owner, self.a, self.snapshot("A"))
        self.assertTrue(result["overview_published"])
        self.assertEqual(self.model.extractions, 1)
        self.assertEqual(len(self.store.calls(self.owner, self.a)), project_calls)

    async def test_cancellation_joins_both_scopes_before_releasing_locks(self):
        entered = set()
        exited = set()
        both_started = asyncio.Event()
        complete = self.model.complete

        async def blocked(system, payload, schema, purpose):
            if purpose != "maintenance":
                return await complete(system, payload, schema, purpose)
            dimension = payload["dimension"]
            entered.add(dimension)
            if len(entered) == 2:
                both_started.set()
            try:
                await asyncio.Event().wait()
            finally:
                await asyncio.sleep(0)
                exited.add(dimension)

        with patch.object(self.model, "complete", side_effect=blocked):
            task = asyncio.create_task(self.service.ingest(self.owner, self.a, self.snapshot("A")))
            try:
                await asyncio.wait_for(both_started.wait(), 5)
            finally:
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
        self.assertEqual(exited, {"personal_background", "research_focus"})
        for namespace in ("global", self.a):
            self.assertFalse(self.service.scope_writers[self.owner, namespace].locked())
            self.assertFalse(
                any(
                    batch["status"] == "running"
                    for batch in self.store.batches(self.owner, namespace)
                )
            )

    async def test_overview_dates_follow_latest_new_evidence_not_all_historical_support(self):
        calls = []
        complete = self.model.complete

        async def capture(system, payload, schema, purpose):
            if purpose == "overview":
                calls.append(deepcopy(payload))
            return await complete(system, payload, schema, purpose)

        self.model.complete = capture

        async def ingest(name, timestamps, dimension="research_focus"):
            messages = [
                {"id": f"s{i}", "role": "user", "text": name, "time": timestamp}
                for i, timestamp in enumerate(timestamps)
            ]
            await self.service.ingest_records(
                self.owner,
                self.a,
                {"id": name, "messages": messages},
                [
                    {
                        "id": "f1",
                        "dimension": dimension,
                        "memory": "A maintained statement.",
                        "source_ids": [message["id"] for message in messages],
                    }
                ],
            )
            return self.store.consolidated_update_times(self.owner, self.a)

        initial = await ingest("first", ["2026-11-18T12:00:00+00:00"])
        ref = next(iter(initial))
        self.assertEqual(initial[ref], "2026-11-18T12:00:00+00:00")
        # Newly imported evidence can predate old evidence. Compare instants, not strings.
        updated = await ingest("second", ["2026-11-17T10:00:00+08:00", "2026-11-17T03:00:00Z"])
        self.assertEqual(updated[ref], "2026-11-17T03:00:00+00:00")
        self.assertEqual(
            len(calls), 2
        )  # Same prose, different chronology: no stale overview reuse.
        alias = calls[-1]["entries"][0]["id"]
        self.assertEqual(calls[-1]["record_update_times"], {alias: updated[ref]})
        self.assertNotIn(ref, calls[-1]["record_update_times"])
        self.assertEqual(self.store.consolidated_update_times(self.owner, self.a, 1), initial)

        unchanged = await ingest("other dimension", ["2026-11-19T12:00:00Z"], "output_requirements")
        self.assertEqual(unchanged[ref], updated[ref])
        missing = await ingest("unknown", [None, "invalid", "2026-11-20T12:00:00"])
        self.assertIsNone(missing[ref])
        self.assertEqual(self.store.consolidated_update_times(self.owner, self.b), {})

        # Metadata is an overview input; it is not automatically rendered into Markdown.
        document = self.service.documents.synchronize(self.owner, self.a)["files"]["MEMORY.md"]
        self.assertNotIn("2026-11-", document["text"])
        self.administration().clear(self.owner, self.a)
        self.assertEqual(self.store.consolidated_update_times(self.owner, self.a), {})

    def test_overview_sends_flat_records_even_for_a_receipt_with_the_old_layout_marker(self):
        entries = [
            {"id": "r1", "dimension": "research_focus", "memory": "Question. | Scope: project"},
            {"id": "r2", "dimension": "research_focus", "memory": "A general interest."},
            {
                "id": "r3",
                "dimension": "output_requirements",
                "memory": "方法段可含公式。适用范围：内部记录。",
            },
        ]
        payload = {"entries": entries, "record_update_times": {row["id"]: None for row in entries}}
        schema = overview.schema(1, {row["id"]: row["dimension"] for row in entries})
        current = RequestIdentifiers("overview", payload, schema)
        archived = RequestIdentifiers(
            "overview", {**payload, "entry_layout": "dimension-and-scope-label-v1"}, schema
        )
        expected_entries = [dict(row, id=current.forward[row["id"]]) for row in entries]
        self.assertEqual(current.payload["entries"], expected_entries)
        self.assertEqual(archived.payload, current.payload)
        self.assertEqual(archived.schema, current.schema)
        self.assertEqual(archived.reverse, current.reverse)

    def test_candidate_overview_dates_use_the_same_reference_aliases(self):
        work = {dimension: [] for dimension in model.DIMENSIONS}
        work.update(title="A task", title_support_ids=["task"])
        work["research_focus"] = [
            {"primary_record_id": "focus", "support_record_ids": ["task"], "summary": "A focus."}
        ]
        identifiers = RequestIdentifiers(
            "overview",
            {
                "candidate_works": [work],
                "record_update_times": {"focus": "2026-11-18T12:00:00+00:00", "task": None},
            },
            {},
        )
        item = identifiers.payload["candidate_works"][0]["research_focus"][0]
        dates = identifiers.payload["record_update_times"]
        self.assertEqual(dates[item["primary_record_id"]], "2026-11-18T12:00:00+00:00")
        self.assertIsNone(dates[item["support_record_ids"][0]])
        self.assertNotIn("focus", dates)

    async def test_no_project_publishes_global_documents_with_session_provenance(self):
        snapshot = self.snapshot("unscoped")
        snapshot["id"] = "session_unscoped"
        await self.service.ingest(self.owner, "global", snapshot, maintenance_scopes=("global",))
        group = library_group(self.service, self.owner)
        self.assertEqual(Path(group["path"]), self.home / "memory")
        self.assertEqual([file["name"] for file in group["files"]], ["MEMORY.md", "background.md"])
        self.assertEqual(group["entries"][0]["sessionIds"], ["unscoped"])
        for document in group["files"]:
            self.assertEqual(Path(document["path"]).read_text(), document["text"])
            self.assertNotIn("private baseline", document["text"])
        self.administration().clear(self.owner, "global")
        self.assertTrue(all(not Path(document["path"]).exists() for document in group["files"]))

    async def test_invalid_project_projection_is_isolated_until_repaired(self):
        projects = [SimpleNamespace(id=name, name=name) for name in self.projects]
        for project, namespace in zip(projects, (self.a, self.b)):
            await self.service.ingest(self.owner, namespace, self.snapshot(project.id))
        path = self.projects["A"] / "memory" / "research-focus.md"
        original = path.read_bytes()
        damaged = original + b"\n<!-- MemoryProjection -->\nmanual note\n"
        path.write_bytes(damaged)
        broken, healthy = [library_group(self.service, self.owner, project) for project in projects]
        self.assertTrue(broken["unavailable"])
        self.assertEqual(broken["id"], "A")
        self.assertTrue(healthy["entries"])
        self.administration().clear(self.owner, self.b)
        self.assertEqual(path.read_bytes(), damaged)
        path.write_bytes(original)
        self.assertTrue(library_group(self.service, self.owner, projects[0])["entries"])

    async def test_project_documents_and_clear_are_scoped_to_project_root(self):
        for name, namespace in (("A", self.a), ("B", self.b)):
            await self.service.ingest(self.owner, namespace, self.snapshot(name))
        groups = {
            name: library_group(self.service, self.owner, SimpleNamespace(id=name, name=name))
            for name in self.projects
        }
        for name, group in groups.items():
            self.assertEqual(Path(group["path"]), self.projects[name] / "memory")
            self.assertEqual(
                [f["name"] for f in group["files"]], ["MEMORY.md", "research-focus.md"]
            )
            for document in group["files"]:
                self.assertIn(name + "-private", Path(document["path"]).read_text())
        note = self.projects["A"] / "memory" / "notes.md"
        note.write_text("user-owned note")
        self.administration().clear(self.owner, self.a)
        self.assertEqual(note.read_text(), "user-owned note")
        self.assertTrue((self.projects["A"] / "sessions").is_dir())
        self.assertTrue(all(not Path(f["path"]).exists() for f in groups["A"]["files"]))
        self.assertTrue(all(Path(f["path"]).exists() for f in groups["B"]["files"]))
        self.assertFalse(self.service.documents.synchronize(self.owner, self.a)["files"])

    async def test_document_directory_symlink_cannot_redirect_publication(self):
        target = self.path.parent / "outside"
        target.mkdir()
        (self.home / "memory").symlink_to(target, target_is_directory=True)
        result = await self.service.ingest(
            self.owner, "global", self.snapshot("unscoped"), maintenance_scopes=("global",)
        )
        self.assertFalse(result["overview_published"])
        self.assertTrue(result["overview_error"])
        self.assertEqual(list(target.iterdir()), [])

    def test_scope_partition_has_one_global_and_four_project_dimensions(self):
        records = [{"dimension": dimension, "source_ids": ["u1"]} for dimension in model.DIMENSIONS]
        partitions = partition_snapshot(self.snapshot("A"), records)
        self.assertEqual(
            {r["dimension"] for r in partitions["global"]["records"]},
            {"personal_background"},
        )
        self.assertEqual(
            {r["dimension"] for r in partitions["project"]["records"]},
            {
                "collaboration_arrangements",
                "output_requirements",
                "research_focus",
                "research_arrangements_and_progress",
            },
        )

    async def test_all_project_dimensions_publish_and_read_only_in_their_project(self):
        self.model.all_dimensions = True
        for name, namespace in (("A", self.a), ("B", self.b)):
            await self.service.ingest(self.owner, namespace, self.snapshot(name))
        global_group = library_group(self.service, self.owner)
        self.assertEqual(
            {file["name"] for file in global_group["files"]}, {"MEMORY.md", "background.md"}
        )
        for name, namespace in (("A", self.a), ("B", self.b)):
            group = library_group(self.service, self.owner, SimpleNamespace(id=name, name=name))
            self.assertEqual(
                {file["name"] for file in group["files"]},
                {
                    "MEMORY.md",
                    "collaboration.md",
                    "expression.md",
                    "research-focus.md",
                    "research-progress.md",
                },
            )
            self.assertEqual(len(self.store.consolidated(self.owner, namespace)), 4)
            agent = SessionMemory(
                self.service, self.bindings, project_for_session=lambda *_, project=name: project
            )
            agent.set_switches(
                name, self.owner, MemoryBindingRequest(global_enabled=True, project_enabled=True)
            )
            results = agent.query(name, "turn", "search", {"query": ""})["results"]
            self.assertEqual(len(results), 5)
            other = "B" if name == "A" else "A"
            self.assertNotIn(other + "-private", agent.instructions(name))
            self.assertTrue(all(other + "-private" not in row["preview"] for row in results))
            for file in group["files"]:
                self.assertIn(name + "-private", Path(file["path"]).read_text())
                self.assertNotIn(other + "-private", Path(file["path"]).read_text())

    async def test_no_project_never_writes_project_dimensions_even_with_default_scopes(self):
        self.model.all_dimensions = True
        await self.service.ingest(self.owner, "global", self.snapshot("unscoped"))
        self.assertEqual(
            [row["dimension"] for row in self.store.consolidated(self.owner, "global")],
            ["personal_background"],
        )
        group = library_group(self.service, self.owner)
        self.assertEqual({file["name"] for file in group["files"]}, {"MEMORY.md", "background.md"})

    async def test_existing_global_entries_are_preserved_when_new_entries_go_to_project(self):
        self.model.all_dimensions = True
        with patch(
            "service.memory.service.generation.MEMORY_GLOBAL_DIMENSIONS",
            {"personal_background", "collaboration_arrangements", "output_requirements"},
        ):
            await self.service.ingest(self.owner, self.a, self.snapshot("A"))
        original = self.store.consolidated(self.owner, "global")
        await self.service.ingest(self.owner, self.b, self.snapshot("B"))
        current = self.store.consolidated(self.owner, "global")
        for dimension in ("collaboration_arrangements", "output_requirements"):
            self.assertEqual(
                [row for row in original if row["dimension"] == dimension],
                [row for row in current if row["dimension"] == dimension],
            )
        self.assertEqual(len(self.store.consolidated(self.owner, self.b)), 4)

    async def test_no_project_does_not_publish_project_only_snapshot(self):
        self.model.all_dimensions = True
        self.model.include_background = False
        await self.service.ingest(self.owner, "global", self.snapshot("unscoped"))
        self.assertEqual(self.store.revision(self.owner, "global"), 0)
        self.assertEqual(self.store.consolidated(self.owner, "global"), [])
        self.assertFalse((self.home / "memory" / "background.md").exists())

    def test_project_reads_original_message_independently_of_extraction_quotes(self):
        snap = self.snapshot("A")
        records = [
            {"id": "user_background", "dimension": "personal_background", "source_ids": ["u1"]},
            {"id": "user_task", "dimension": "research_focus", "source_ids": ["u1"]},
        ]

        partitions = partition_snapshot(snap, records)
        for scope in ("global", "project"):
            self.assertEqual(partitions[scope]["records"][0]["source_ids"], ["u1"])
            self.assertEqual(partitions[scope]["snapshot"]["messages"], snap["messages"])

    async def test_restart_after_extraction_receipt_precedes_checkpoint(self):
        snapshot = self.snapshot("A")
        snapshot["messages"].append(
            {"id": "a1", "role": "assistant", "text": "I can help evaluate the baseline."}
        )
        snapshot["new_message_ids"] = ["a1"]
        with patch.object(
            self.store, "save_scoped_extraction", side_effect=RuntimeError("interrupted")
        ):
            with self.assertRaisesRegex(RuntimeError, "interrupted"):
                await self.service.ingest(self.owner, self.a, snapshot)
        result = await self.service.ingest(self.owner, self.a, snapshot)
        self.assertEqual(result["scope_revisions"], {"global": 1, "project": 1})
        self.assertEqual(self.model.extractions, 1)

    async def test_job_status_and_token_counts_cover_both_scopes(self):

        jobs = SessionMemoryJobs(self.service, self.bindings, None)
        job = self.bindings.create_job(
            self.owner,
            self.a,
            {
                "session_id": "metric-test",
                "usage_call_ids": [],
                "usage_tracking": GENERATION_USAGE_TRACKING,
            },
        )
        self.bindings.update_job(job, "running")
        phases = [
            (self.a, "extraction", "extraction"),
            ("global", "maintenance", "consolidation"),
            ("global", "overview", "overview"),
            (self.a, "maintenance", "consolidation"),
            (self.a, "overview", "overview"),
        ]
        for ns, purpose, expected in phases:
            call = self.store.start_call(
                self.owner, ns, "batch", purpose, {}, generation_job_id=job
            )
            self.assertEqual(jobs.latest(self.owner, self.a, "metric-test")["stage"], expected)
            self.store.finish_call(call, {"usage": {"input_tokens": 12, "output_tokens": 3}})
        self.bindings.update_job(job, "completed")
        metrics = jobs.latest(self.owner, self.a, "metric-test")["metrics"]
        self.assertEqual(
            (metrics["input_tokens"], metrics["output_tokens"], metrics["model_calls"]), (60, 15, 5)
        )
        self.assertGreaterEqual(metrics["elapsed_seconds"], 0)
        self.assertTrue(metrics["usage_complete"])

    async def test_disabling_scope_cancels_queued_writer_without_leaving_library_busy(self):
        jobs = SessionMemoryJobs(self.service, self.bindings, Activities())
        submitted = jobs.submit(self.owner, self.a, "session", self.snapshot("A"), ("global",))
        await jobs.cancel_jobs({"project"})
        self.assertEqual(
            self.bindings.job(self.owner, self.a, submitted["job_id"])["state"], "queued"
        )
        await jobs.cancel_jobs({"global"})
        self.assertEqual(
            self.bindings.job(self.owner, self.a, submitted["job_id"])["state"], "interrupted"
        )
        self.assertFalse(LibraryAdministration(self.path).state(self.owner, self.a)["busy"])
        self.assertEqual(self.model.extractions, 0)
        await jobs.aclose()

    async def test_update_interrupts_consolidation_and_joins_model_cleanup(self):
        jobs = SessionMemoryJobs(self.service, self.bindings, Activities())
        scanner = MemoryReflection(None, jobs, SimpleNamespace(versions=None), None)
        entered, interrupted, release = asyncio.Event(), asyncio.Event(), asyncio.Event()
        complete = self.model.complete

        async def hold_maintenance(system, payload, schema, purpose):
            if purpose == "maintenance":
                entered.set()
                try:
                    await release.wait()
                except asyncio.CancelledError:
                    interrupted.set()
                    await release.wait()
                    raise
            return await complete(system, payload, schema, purpose)

        with patch.object(self.model, "complete", hold_maintenance):
            running = jobs.submit(self.owner, self.a, "active", self.snapshot("A"), ("project",))
            await asyncio.wait_for(entered.wait(), 2)
            queued = jobs.submit(self.owner, self.a, "next", self.snapshot("B"), ("global",))
            shutdown = asyncio.create_task(scanner.prepare_for_update())
            try:
                await asyncio.wait_for(interrupted.wait(), 2)
                self.assertFalse(shutdown.done())
                self.assertTrue(jobs.activities.snapshot().counts)
                with self.assertRaisesRegex(ValueError, "memory_jobs_closed"):
                    jobs.submit(self.owner, self.a, "late", self.snapshot("A"), ("project",))
            finally:
                release.set()
                await shutdown

        for submission in (running, queued):
            row = self.bindings.job(self.owner, self.a, submission["job_id"])
            self.assertEqual((row["state"], row["error"]), ("interrupted", "update_interrupted"))
        self.assertFalse(jobs.activities.snapshot().counts)
        self.assertFalse(LibraryAdministration(self.path).state(self.owner, self.a)["busy"])
        restarted = SessionMemoryJobs(self.service, self.bindings, Activities())
        retry = restarted.submit(self.owner, self.a, "active", self.snapshot("A"), ("project",))
        await asyncio.gather(*tuple(restarted.tasks))
        self.assertEqual(
            self.bindings.job(self.owner, self.a, retry["job_id"])["state"], "completed"
        )
        self.assertEqual(self.model.extractions, 1)

    async def test_update_before_first_step_preserves_interrupted_receipt(self):
        jobs = SessionMemoryJobs(self.service, self.bindings, Activities())
        queued = jobs.submit(self.owner, self.a, "queued", self.snapshot("A"), ("global",))
        await jobs.cancel_jobs(for_update=True)
        row = self.bindings.job(self.owner, self.a, queued["job_id"])
        self.assertEqual(row["state"], "interrupted")
        self.assertEqual(self.model.extractions, 0)
        await jobs.aclose()
        self.assertEqual(self.bindings.job(self.owner, self.a, queued["job_id"]), row)

    async def test_interrupted_daily_reflection_can_finish_on_the_same_day(self):
        await self.service.ingest(self.owner, self.a, self.snapshot("A"))
        day = "2026-11-19"
        entered = asyncio.Event()

        async def hold_model(*_args, **_kwargs):
            entered.set()
            await asyncio.Future()

        jobs = SessionMemoryJobs(self.service, self.bindings, Activities())
        with patch.object(self.model, "complete", hold_model):
            jobs.submit(
                self.owner,
                self.a,
                "active",
                {"id": day, "messages": []},
                ("project",),
                reflection_day=day,
            )
            await asyncio.wait_for(entered.wait(), 2)
            await jobs.cancel_jobs(for_update=True)
        first = self.store.split_batch(self.owner, self.a, "reflection:" + day)
        self.assertEqual(first["status"], "cancelled")
        retry = await self.service.reflect(self.owner, self.a, day)
        self.assertEqual(retry["status"], "committed")
        self.assertNotEqual(retry["id"], first["id"])
        replay = await self.service.reflect(self.owner, self.a, day)
        self.assertEqual(replay["id"], retry["id"])

    async def test_switches_filter_maintenance_after_shared_extraction(self):
        await self.service.ingest(
            self.owner, self.a, self.snapshot("A"), maintenance_scopes=("project",)
        )
        self.assertEqual(0, self.store.revision(self.owner, "global"))
        self.assertEqual(1, self.store.revision(self.owner, self.a))
        await self.service.ingest(
            self.owner, self.a, self.snapshot("A"), maintenance_scopes=("global",)
        )
        self.assertEqual(self.model.extractions, 1)
        self.assertEqual(1, self.store.revision(self.owner, "global"))
        self.assertEqual(1, self.store.revision(self.owner, self.a))

    async def test_dimension_ids_are_shared_by_extraction_storage_overview_and_search(self):
        await self.service.ingest(self.owner, self.a, self.snapshot("A"))
        schema = MemorySearch.model_json_schema()
        choices = schema["properties"]["dimensions"]["anyOf"][0]["items"]["enum"]
        self.assertEqual(tuple(choices), MEMORY_DIMENSIONS)
        self.assertEqual(tuple(MEMORY_DIMENSION_HEADINGS), MEMORY_DIMENSIONS)
        self.assertEqual(tuple(attribution.USER_FIELDS["dimension"]["enum"]), MEMORY_DIMENSIONS)
        prompt_root = Path(__file__).parents[1] / "service" / "memory" / "prompts"
        for prompt in ("singlepassuser.txt", "dimensions.txt"):
            content = (prompt_root / prompt).read_text()
            prompt_headings = {
                **MEMORY_DIMENSION_HEADINGS,
                "collaboration_arrangements": "Collaboration with the AI Assistant",
            }
            for dimension, heading in prompt_headings.items():
                self.assertIn(f"{dimension} — {heading}", content)
        for dimension in MEMORY_DIMENSIONS:
            self.assertEqual(MemorySearch(query="", dimensions=[dimension]).dimensions, [dimension])
            for namespace in ("global", self.a):
                result = self.service.search(
                    self.owner,
                    namespace,
                    **MemorySearch(query="", dimensions=[dimension]).model_dump(),
                )["results"]
                self.assertTrue(all(item["dimension"] == dimension for item in result))
                records = [
                    item
                    for item in self.store.consolidated(self.owner, namespace)
                    if item["dimension"] == dimension
                ]
                self.assertEqual({item["ref"] for item in result}, {item["id"] for item in records})
        background = self.service.search(
            self.owner, "global", "", dimensions=["personal_background"]
        )["results"]
        research = self.service.search(self.owner, self.a, "", dimensions=["research_focus"])[
            "results"
        ]
        self.assertEqual(len(background), 1)
        self.assertEqual(len(research), 1)
        self.assertEqual(background[0]["dimension"], "personal_background")
        self.assertEqual(research[0]["dimension"], "research_focus")

    async def test_injection_search_and_readback_follow_the_same_switches(self):
        await self.service.ingest(self.owner, self.a, self.snapshot("A"))
        await self.service.ingest(self.owner, self.b, self.snapshot("B"))
        agent = SessionMemory(self.service, self.bindings, project_for_session=lambda *_: "A")
        for global_on, project_on in ((False, False), (True, False), (False, True), (True, True)):
            agent.set_switches(
                "session",
                self.owner,
                MemoryBindingRequest(global_enabled=global_on, project_enabled=project_on),
            )
            instructions = agent.instructions("session")
            injected_overview = (
                instructions.split("<user_memory_markdown>", 1)[1].split(
                    "</user_memory_markdown>", 1
                )[0]
                if instructions
                else ""
            )
            self.assertEqual("[g1]" in injected_overview, global_on)
            self.assertEqual("[p1]" in injected_overview, project_on)
            self.assertNotRegex(injected_overview, r"\([gp]\d+\)")
            self.assertEqual("acoustics" in instructions, global_on)
            self.assertEqual("A-private" in instructions, project_on)
            self.assertNotIn("B-private", instructions)
            search = agent.query("session", "round", "search", {"query": ""})
            previews = [r["preview"] for r in search.get("results", [])]
            self.assertEqual(any("acoustics" in p for p in previews), global_on)
            self.assertEqual(any("A-private" in p for p in previews), project_on)
            self.assertFalse(any("B-private" in p for p in previews))
            if not (project_on or global_on):
                continue
            for enabled, ref in ((global_on, "g1"), (project_on, "p1")):
                if enabled:
                    page = agent.query(
                        "session", "read-" + str((global_on, project_on)), "read", {"refs": [ref]}
                    )
                    result = agent.query(
                        "session",
                        "source-" + str((global_on, project_on)),
                        "source",
                        {"source_ids": [page["source_ids"][0]]},
                    )
                    self.assertIn("study acoustics", result["sources"][0]["text"])
                else:
                    with self.assertRaisesRegex(ValueError, "scope_unavailable"):
                        agent.query("session", "turn", "read", {"refs": [ref]})


if __name__ == "__main__":
    unittest.main()
