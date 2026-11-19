"""Global half-hour scanning and cross-trigger, per-scope deduplication."""

import asyncio
import json
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

from service.memory.api.routes import SessionMemoryJobs
from service.memory.persistence.store import MemoryStore
from service.memory.persistence.versions import MemoryVersions
from service.memory.service.binding import SessionMemory
from service.memory.service.reflection import MemoryReflection
from service.memory.service.synchronization import MemorySynchronization
from service.platform.activity import Activities

from . import contract_memory_scope_generation as fixtures


class ScanningContract(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.store = MemoryStore(Path(temporary.name).resolve() / "memory.sqlite3")
        self.versions = MemoryVersions(self.store.path)
        self.versions.checkpoint("daily_reflection", "2026-11-19")
        self.versions.checkpoint("half_hour_scan", "2026-11-19T10:00:00")
        self.data = {}
        self.jobs = []
        self.explicit = set()
        self.released = []
        self.memory = SimpleNamespace(
            versions=self.versions,
            owner_for_session=lambda _: "owner",
            access_allowed=lambda sid: self.data[sid]["access"],
            switches=lambda sid: self.data[sid]["switches"],
            scope=lambda sid, _: (None, "project:" + sid),
            consume_sync_request=self.consume,
            _scopes=lambda _: {},
            release=self.released.append,
        )
        self.sessions = SimpleNamespace(
            is_readonly=lambda sid: self.data[sid]["readonly"],
            is_running=lambda sid, _: self.data[sid]["status"].get("running", False),
            history=lambda sid: {"turns": self.data[sid]["messages"], **self.data[sid]["status"]},
            queued=lambda sid: (
                {"messages": self.data[sid]["status"].get("queued_messages", [])},
                0,
            ),
            status=lambda ids, *_: {"sessions": [self.data[sid]["status"] for sid in ids]},
        )
        events = SimpleNamespace(
            turn_activity_snapshot=lambda sid: self.data[sid]["turns"],
            decorate_history=lambda _, rows: rows,
            activity_snapshot=lambda _: [],
        )
        bindings = SimpleNamespace(
            session_jobs=lambda _, namespace, sid: [
                job for job in self.jobs if job["session"] == sid
            ]
        )
        self.sync = MemorySynchronization(self.sessions, events, self.memory, bindings, self.submit)
        self.worker = SimpleNamespace(activities=Activities(), tasks={}, submit=self.submit)
        self.scanner = MemoryReflection(self.sync, self.worker, self.memory, self.sessions)

    def consume(self, sid, _):
        explicit = sid in self.explicit
        self.explicit.discard(sid)
        return explicit

    def submit(self, owner, namespace, sid, snapshot, scopes, **kwargs):
        job = {
            "session": sid,
            "state": "queued",
            "input": {"snapshot": snapshot, "maintenance_scopes": scopes},
        }
        self.jobs.append(job)
        return {"ok": True, "job_id": str(len(self.jobs)), "state": "queued"}

    def session(self, sid, turns=1):
        self.versions.register(sid, "owner")
        self.data[sid] = {
            "access": True,
            "readonly": False,
            "status": {},
            "switches": {"global_enabled": True, "project_enabled": True},
            "turns": [],
            "messages": [],
        }
        for _ in range(turns):
            self.turn(sid)

    def turn(self, sid):
        data = self.data[sid]
        tid = str(len(data["turns"]) + 1)
        data["turns"].append({"turn_id": tid, "outcome": "completed"})
        for role in ("user", "assistant"):
            data["messages"].append({"turn_id": tid, "role": role, "text": role + tid})

    async def tick(self, hour, minute):
        await self.scanner.tick(datetime(2026, 11, 19, hour, minute))

    async def test_global_boundary_flushes_all_sessions_and_retains_pins(self):
        self.session("a", 3)
        self.session("b", 1)
        await self.tick(10, 29)
        self.assertFalse(self.jobs)
        await self.tick(10, 30)
        self.assertEqual([job["session"] for job in self.jobs], ["a", "b"])
        self.assertEqual(
            [len(job["input"]["snapshot"]["completed_turn_ids"]) for job in self.jobs], [3, 1]
        )
        self.assertFalse(self.released)
        self.turn("a")
        await self.tick(10, 31)
        self.assertEqual(len(self.jobs), 2)
        await self.tick(11, 0)
        self.assertEqual(self.jobs[-1]["input"]["snapshot"]["completed_turn_ids"], ["4"])
        self.assertEqual(len(self.jobs), 3)

    async def test_five_turn_and_explicit_triggers_deduplicate_with_scans(self):
        self.session("five", 5)
        self.session("explicit")
        self.sync.completed("five", "owner")
        self.explicit.add("explicit")
        self.sync.completed("explicit", "owner")
        for hour, state in enumerate(("queued", "running", "completed"), 11):
            for job in self.jobs:
                job["state"] = state
            await self.tick(hour, 0)
            self.sync.completed("five", "owner")
            self.assertEqual(len(self.jobs), 2)
        self.turn("five")
        await self.tick(14, 0)
        self.assertEqual(len(self.jobs), 3)
        self.assertEqual(self.jobs[-1]["input"]["snapshot"]["completed_turn_ids"], ["6"])

    async def test_restarts_catch_up_once_and_reuse_durable_checkpoint(self):
        self.session("a")
        await self.tick(12, 7)
        self.assertEqual(len(self.jobs), 1)
        self.turn("a")
        self.scanner = MemoryReflection(self.sync, self.worker, self.memory, self.sessions)
        await self.tick(12, 8)
        self.assertEqual(len(self.jobs), 1)
        await self.tick(12, 30)
        self.assertEqual(len(self.jobs), 2)

    async def test_login_restoration_catches_up_only_deferred_sessions(self):
        self.session("ready")
        self.session("restoring")
        self.data["restoring"]["access"] = False
        await self.tick(12, 7)
        self.assertEqual([job["session"] for job in self.jobs], ["ready"])
        self.turn("ready")
        self.data["restoring"]["access"] = True
        await self.tick(12, 8)
        self.assertEqual([job["session"] for job in self.jobs], ["ready", "restoring"])
        self.turn("restoring")
        await self.tick(12, 9)
        self.assertEqual(len(self.jobs), 2)
        self.assertFalse(self.released)

    async def test_login_catch_up_survives_restart_in_the_same_window(self):
        self.session("restoring")
        self.data["restoring"]["access"] = False
        await self.tick(12, 7)
        self.assertFalse(self.jobs)
        self.scanner = MemoryReflection(self.sync, self.worker, self.memory, self.sessions)
        self.data["restoring"]["access"] = True
        await self.tick(12, 8)
        self.assertEqual(len(self.jobs), 1)
        await self.tick(12, 9)
        self.assertEqual(len(self.jobs), 1)

    async def test_login_catch_up_still_skips_busy_sessions_until_next_boundary(self):
        self.session("restoring")
        self.data["restoring"]["access"] = False
        await self.tick(12, 7)
        self.data["restoring"]["access"] = True
        self.data["restoring"]["status"] = {"running": True}
        await self.tick(12, 8)
        self.assertFalse(self.jobs)
        self.data["restoring"]["status"] = {}
        await self.tick(12, 9)
        self.assertFalse(self.jobs)
        await self.tick(12, 30)
        self.assertEqual(len(self.jobs), 1)

    async def test_deleted_sessions_are_removed_from_deferred_scans(self):
        self.session("deleted")
        self.data["deleted"]["access"] = False
        await self.tick(12, 7)
        self.assertEqual(
            json.loads(self.versions.checkpoint("half_hour_scan_pending")), ["deleted"]
        )
        self.versions.unregister("deleted")
        await self.tick(12, 8)
        self.assertEqual(json.loads(self.versions.checkpoint("half_hour_scan_pending")), [])
        self.assertFalse(self.jobs)

    async def test_busy_readonly_disabled_and_unauthorized_sessions_are_skipped(self):
        for field in (
            "running",
            "recovery_pending",
            "recovery_blocked",
            "pending_hil",
            "queued_messages",
        ):
            self.session(field)
            self.data[field]["status"][field] = (
                ["pending"] if field in ("pending_hil", "queued_messages") else True
            )
        for sid in ("readonly", "disabled", "unauthorized", "empty"):
            self.session(sid, 0 if sid == "empty" else 1)
        self.data["readonly"]["readonly"] = True
        self.data["disabled"]["switches"] = {"global_enabled": False, "project_enabled": False}
        self.data["unauthorized"]["access"] = False
        await self.tick(10, 30)
        self.assertFalse(self.jobs)
        self.data["running"]["status"] = {}
        await self.tick(10, 31)
        self.assertFalse(self.jobs)
        await self.tick(11, 0)
        self.assertEqual([job["session"] for job in self.jobs], ["running"])

    async def test_scopes_already_processed_independently_do_not_repeat(self):
        self.session("a", 2)
        self.jobs.extend(
            [
                {
                    "session": "a",
                    "state": "completed",
                    "input": {
                        "snapshot": {"completed_turn_ids": ["1"]},
                        "maintenance_scopes": ("global",),
                    },
                },
                {
                    "session": "a",
                    "state": "running",
                    "input": {
                        "snapshot": {"completed_turn_ids": ["1"]},
                        "maintenance_scopes": ("project",),
                    },
                },
            ]
        )
        await self.tick(10, 30)
        self.assertEqual(len(self.jobs), 3)
        self.assertEqual(self.jobs[-1]["input"]["snapshot"]["completed_turn_ids"], ["2"])
        self.assertEqual(self.jobs[-1]["input"]["maintenance_scopes"], ("global", "project"))

    async def test_enabling_project_does_not_reprocess_global(self):
        self.session("a", 2)
        self.data["a"]["switches"]["project_enabled"] = False
        self.sync.generate("a", "owner")
        self.data["a"]["switches"]["project_enabled"] = True
        self.turn("a")
        await self.tick(10, 30)
        covered = {}
        for job in self.jobs:
            for scope in job["input"]["maintenance_scopes"]:
                for turn in job["input"]["snapshot"]["completed_turn_ids"]:
                    key = (scope, turn)
                    covered[key] = covered.get(key, 0) + 1
        self.assertEqual(
            covered,
            {(scope, str(turn)): 1 for scope in ("global", "project") for turn in (1, 2, 3)},
        )

    async def test_concurrent_ticks_submit_once_without_waiting_for_model(self):
        self.session("a")
        task = asyncio.create_task(asyncio.Event().wait())
        self.worker.tasks[task] = ("unrelated", ())
        try:
            await asyncio.wait_for(asyncio.gather(self.tick(10, 30), self.tick(10, 30)), timeout=1)
            self.assertEqual(len(self.jobs), 1)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    async def test_daily_and_half_hour_boundary_submit_conversation_once(self):
        self.session("a", 2)
        self.versions.checkpoint("daily_reflection", "2026-11-18")
        await self.tick(2, 0)
        conversation_jobs = [
            job for job in self.jobs if job["input"]["snapshot"].get("completed_turn_ids")
        ]
        self.assertEqual(len(conversation_jobs), 1)
        self.sync.completed("a", "owner")
        await self.tick(2, 1)
        self.assertEqual(len(self.jobs), 2)  # One conversation batch and one daily reflection.

    async def test_real_job_receipts_prevent_duplicates_before_and_after_completion(self):
        fixture = fixtures.ScopeGenerationTest()
        fixture.setUp()
        for function, args, kwargs in fixture._cleanups:
            self.addCleanup(function, *args, **kwargs)
        fixture._cleanups.clear()
        self.session("a", 2)
        self.data["a"]["messages"][0]["text"] = "Background | Research topic"
        memory = SessionMemory(
            fixture.service,
            fixture.bindings,
            lambda *_: "A",
            settings=lambda: {"global": True, "project": True},
        )
        memory.bind("a", fixture.owner, None)
        memory.refresh("a")
        pins = memory.versions.pins("a")
        memory.versions.checkpoint("daily_reflection", "2026-11-19")
        memory.versions.checkpoint("half_hour_scan", "2026-11-19T10:00:00")
        jobs = SessionMemoryJobs(fixture.service, fixture.bindings, Activities())
        self.addAsyncCleanup(jobs.aclose)
        sync = MemorySynchronization(
            self.sessions, self.sync.events, memory, fixture.bindings, jobs.submit
        )
        scanner = MemoryReflection(sync, jobs, memory, self.sessions)
        await scanner.tick(datetime(2026, 11, 19, 10, 30))
        self.assertEqual(jobs.latest(fixture.owner, fixture.a, "a")["state"], "queued")
        # A simultaneous manual/explicit trigger sees the durable queued receipt.
        self.assertIsNone(sync.generate("a", fixture.owner))
        await asyncio.gather(*tuple(jobs.tasks))
        self.assertEqual(jobs.latest(fixture.owner, fixture.a, "a")["state"], "completed")
        self.assertEqual(fixture.model.extractions, 1)
        self.assertEqual(memory.versions.pins("a"), pins)
        restarted = MemoryReflection(sync, jobs, memory, self.sessions)
        await restarted.tick(datetime(2026, 11, 19, 11, 0))
        self.assertEqual(len(fixture.bindings.session_jobs(fixture.owner, fixture.a, "a")), 1)
        self.assertGreater(fixture.store.revision(fixture.owner, "global"), 0)
        self.assertGreater(fixture.store.revision(fixture.owner, fixture.a), 0)


if __name__ == "__main__":
    unittest.main()
