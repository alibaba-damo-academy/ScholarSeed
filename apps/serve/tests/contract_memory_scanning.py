"""Per-session idle scanning and cross-trigger, per-scope deduplication."""

import asyncio
import sqlite3
import tempfile
import threading
import unittest
from contextlib import closing
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from service.memory.api.routes import SessionMemoryJobs
from service.memory.persistence.store import MemoryStore
from service.memory.persistence.versions import MemoryVersions
from service.memory.service.binding import SessionMemory
from service.memory.service.reflection import MemoryReflection
from service.memory.service.synchronization import MemorySynchronization
from service.platform.activity import Activities
from service.platform.parent_control import ParentControl

from . import contract_memory_scope_generation as fixtures


class ScanningContract(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.store = MemoryStore(Path(temporary.name).resolve() / "memory.sqlite3")
        self.versions = MemoryVersions(self.store.path)
        self.versions.checkpoint("daily_reflection", "2026-11-19")
        self.activity = []
        self.data = {}
        self.jobs = []
        self.explicit = set()
        self.released = []
        self.now = datetime(2026, 11, 19, 10, 0)
        self.memory = SimpleNamespace(
            versions=self.versions,
            bindings=SimpleNamespace(
                replace_scopes_in=lambda db, sid, owner, scopes: self.released.append(sid)
            ),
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
            conversation_activity_changes=self.changes,
            last_conversation_activity_times=lambda ids: {
                sid: self.data[sid]["last_activity"] for sid in ids
            },
            last_conversation_activity_at=lambda sid: self.data[sid]["last_activity"],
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
        self.scanner = MemoryReflection(
            self.sync, self.worker, self.memory, self.sessions, scan_events=self.sync.events
        )

    def changes(self, after, limit):
        if after is None:
            return len(self.activity), {}, len(self.activity)
        page = self.activity[after : after + limit]
        return after + len(page), dict(page), len(self.activity)

    def consume(self, sid, _):
        explicit = sid in self.explicit
        self.explicit.discard(sid)
        return explicit

    def submit(self, owner, namespace, sid, snapshot, scopes, **kwargs):
        job = {
            "session": sid,
            "state": "queued",
            "created_at": self.now.timestamp(),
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
            "last_activity": None,
            "turns": [],
            "messages": [],
        }
        for _ in range(turns):
            self.turn(sid)

    def turn(self, sid):
        self.activity.append((sid, self.now.timestamp()))
        data = self.data[sid]
        data["last_activity"] = self.now.timestamp()
        tid = str(len(data["turns"]) + 1)
        data["turns"].append({"turn_id": tid, "outcome": "completed"})
        for role in ("user", "assistant"):
            data["messages"].append({"turn_id": tid, "role": role, "text": role + tid})

    async def tick(self, hour, minute):
        self.now = datetime(2026, 11, 19, hour, minute)
        await self.scanner.tick(self.now)

    async def test_scan_reads_do_not_run_on_the_request_loop(self):
        self.session("a")
        loop_thread = threading.get_ident()
        threads = []
        self.memory.owner_for_session = lambda _: threads.append(threading.get_ident()) or "owner"
        await self.tick(10, 30)
        self.assertTrue(threads)
        self.assertNotIn(loop_thread, threads)

    async def test_no_catalog_checks_after_empty_sessions_are_examined(self):
        for index in range(20):
            self.session(str(index), 0)
        await self.tick(10, 0)
        examined = []
        self.memory.owner_for_session = lambda sid: examined.append(sid) or "owner"
        await self.tick(10, 1)
        self.assertEqual(examined, [])

    async def test_upgrade_backfills_and_a_wakeup_wins_over_stale_scan(self):
        self.session("old")
        with closing(sqlite3.connect(self.store.path)) as db:
            db.execute("DROP TABLE memory_update_resumptions")
            db.execute("DROP TABLE memory_idle_schedule")
            db.commit()
        MemoryStore.ensure_schema(self.store.path)
        (row,) = self.versions.scan_page("", 0, False, 5)
        self.assertFalse(row["resume_update"])
        self.versions.apply_activity(7, [(100, "old")])
        self.versions.finish_checks([(None, "old", row["generation"])])
        self.assertFalse(self.versions.scan_page("", 99, False, 5))
        self.assertEqual(self.versions.scan_page("", 100, False, 5)[0]["session_id"], "old")
        self.assertEqual(self.versions.checkpoint("activity_cursor"), "7")

    async def test_daily_worker_cannot_release_a_newer_binding(self):
        self.session("active")
        (row,) = self.versions.scan_page("", 0, True, 1)
        self.versions.register("active", "owner")
        self.scanner.finish_session(row, "2026-11-19", True)
        self.assertFalse(self.released)
        (saved,) = self.versions.sessions()
        self.assertEqual(saved["pending_reflection"], "2026-11-19")
        self.assertFalse(saved["pending_release"])

    async def test_quiet_sessions_wake_only_for_new_conversation_activity(self):
        self.session("a", 0)
        self.session("b", 0)
        await self.tick(10, 0)
        self.turn("b")
        examined = []
        self.memory.owner_for_session = lambda sid: examined.append(sid) or "owner"
        await self.tick(10, 29)
        self.assertEqual(examined, [])
        await self.tick(10, 30)
        self.assertEqual(examined, ["b"])
        self.assertEqual([job["session"] for job in self.jobs], ["b"])

    async def test_each_session_waits_thirty_minutes_without_releasing_pins(self):
        self.session("a", 3)
        await self.tick(10, 20)
        self.session("b", 1)
        await self.tick(10, 29)
        self.assertFalse(self.jobs)
        await self.tick(10, 30)
        self.assertEqual([job["session"] for job in self.jobs], ["a"])
        self.assertEqual(self.jobs[0]["input"]["snapshot"]["completed_turn_ids"], ["1", "2", "3"])
        self.assertFalse(self.released)
        await self.tick(10, 49)
        self.assertEqual(len(self.jobs), 1)
        await self.tick(10, 50)
        self.assertEqual([job["session"] for job in self.jobs], ["a", "b"])

    async def test_new_activity_resets_idle_even_when_latest_turn_failed(self):
        self.session("a", 2)
        await self.tick(10, 20)
        self.turn("a")
        self.data["a"]["turns"][-1]["outcome"] = "failed"
        await self.tick(10, 30)
        self.assertFalse(self.jobs)
        await self.tick(10, 49)
        self.assertFalse(self.jobs)
        await self.tick(10, 50)
        self.assertEqual(self.jobs[0]["input"]["snapshot"]["completed_turn_ids"], ["1", "2"])

    async def test_unknown_or_future_activity_does_not_trigger(self):
        self.session("unknown")
        self.data["unknown"]["last_activity"] = None
        self.session("future")
        self.data["future"]["last_activity"] = datetime(2026, 11, 19, 12, 0).timestamp()
        await self.tick(10, 30)
        self.assertFalse(self.jobs)

    async def test_failed_idle_attempt_does_not_retry_on_every_poll(self):
        self.session("a")
        await self.tick(10, 30)
        self.jobs[0]["state"] = "failed"
        self.jobs[0]["finished_at"] = datetime(2026, 11, 19, 10, 31).timestamp()
        await self.tick(10, 32)
        self.assertEqual(len(self.jobs), 1)
        self.scanner = MemoryReflection(
            self.sync, self.worker, self.memory, self.sessions, scan_events=self.sync.events
        )
        await self.tick(11, 0)
        self.assertEqual(len(self.jobs), 1)
        await self.tick(11, 1)
        self.assertEqual(len(self.jobs), 2)

    async def test_login_does_not_bypass_recent_conversation_activity(self):
        self.session("a")
        self.data["a"]["access"] = False
        await self.tick(10, 20)
        self.data["a"]["access"] = True
        await self.tick(10, 21)
        self.assertFalse(self.jobs)
        await self.tick(10, 30)
        self.assertEqual(len(self.jobs), 1)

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

    async def test_restarts_preserve_activity_time_and_skip_processed_turns(self):
        self.session("a")
        await self.tick(12, 7)
        self.assertEqual(len(self.jobs), 1)
        self.turn("a")
        self.scanner = MemoryReflection(
            self.sync, self.worker, self.memory, self.sessions, scan_events=self.sync.events
        )
        await self.tick(12, 8)
        self.assertEqual(len(self.jobs), 1)
        await self.tick(12, 36)
        self.assertEqual(len(self.jobs), 1)
        await self.tick(12, 37)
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

    async def test_login_catch_up_survives_restart(self):
        self.session("restoring")
        self.data["restoring"]["access"] = False
        await self.tick(12, 7)
        self.assertFalse(self.jobs)
        self.scanner = MemoryReflection(
            self.sync, self.worker, self.memory, self.sessions, scan_events=self.sync.events
        )
        self.data["restoring"]["access"] = True
        await self.tick(12, 8)
        self.assertEqual(len(self.jobs), 1)
        await self.tick(12, 9)
        self.assertEqual(len(self.jobs), 1)

    async def test_login_catch_up_waits_thirty_minutes_after_busy_session_finishes(self):
        self.session("restoring")
        self.data["restoring"]["access"] = False
        await self.tick(12, 7)
        self.data["restoring"]["access"] = True
        self.data["restoring"]["status"] = {"running": True}
        await self.tick(12, 8)
        self.assertFalse(self.jobs)
        self.data["restoring"]["status"] = {}
        self.turn("restoring")
        await self.tick(12, 9)
        self.assertFalse(self.jobs)
        await self.tick(12, 37)
        self.assertFalse(self.jobs)
        await self.tick(12, 38)
        self.assertEqual(len(self.jobs), 1)

    async def test_deleted_sessions_are_not_scanned(self):
        self.session("deleted")
        self.data["deleted"]["access"] = False
        await self.tick(12, 7)
        self.versions.unregister("deleted")
        await self.tick(12, 8)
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
        self.turn("running")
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

    async def test_daily_and_idle_triggers_submit_conversation_once(self):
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
        jobs = SessionMemoryJobs(fixture.service, fixture.bindings, Activities())
        self.addAsyncCleanup(jobs.aclose)
        sync = MemorySynchronization(
            self.sessions, self.sync.events, memory, fixture.bindings, jobs.submit
        )
        scanner = MemoryReflection(sync, jobs, memory, self.sessions)
        release = asyncio.Event()
        complete = fixture.model.complete

        async def hold_model(*args, **kwargs):
            await release.wait()
            return await complete(*args, **kwargs)

        fixture.model.complete = hold_model
        try:
            await scanner.tick(datetime(2026, 11, 19, 10, 30))
            self.assertIn(
                jobs.latest(fixture.owner, fixture.a, "a")["state"], ("queued", "running")
            )
            self.assertIsNone(sync.generate("a", fixture.owner))
        finally:
            release.set()
        await asyncio.gather(*tuple(jobs.tasks))
        self.assertEqual(jobs.latest(fixture.owner, fixture.a, "a")["state"], "completed")
        self.assertEqual(fixture.model.extractions, 1)
        self.assertEqual(memory.versions.pins("a"), pins)
        restarted = MemoryReflection(sync, jobs, memory, self.sessions)
        await restarted.tick(datetime(2026, 11, 19, 11, 0))
        self.assertEqual(len(fixture.bindings.session_jobs(fixture.owner, fixture.a, "a")), 1)
        self.assertGreater(fixture.store.revision(fixture.owner, "global"), 0)
        self.assertGreater(fixture.store.revision(fixture.owner, fixture.a), 0)

    async def test_update_resumes_interrupted_generation_on_first_eligible_scan(self):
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
        memory.versions.checkpoint("daily_reflection", "2026-11-19")

        def worker():
            jobs = SessionMemoryJobs(fixture.service, fixture.bindings, Activities())
            sync = MemorySynchronization(
                self.sessions, self.sync.events, memory, fixture.bindings, jobs.submit
            )
            scanner = MemoryReflection(
                sync,
                jobs,
                memory,
                self.sessions,
                scan_events=self.sync.events,
                scan_access=lambda rows: {
                    row["session_id"]: self.data[row["session_id"]]["access"] for row in rows
                },
            )
            self.addAsyncCleanup(jobs.aclose)
            return jobs, sync, scanner

        jobs, sync, scanner = worker()
        submitted = sync.generate("a", fixture.owner)
        await scanner.prepare_for_update()
        self.assertEqual(jobs.latest(fixture.owner, fixture.a, "a")["state"], "interrupted")
        self.assertEqual(fixture.model.extractions, 0)
        restarted, _, scanner = worker()
        self.data["a"]["access"] = False
        await scanner.tick(self.now)
        self.assertFalse(restarted.tasks)
        self.data["a"]["access"] = True
        self.data["a"]["status"]["running"] = True
        await scanner.tick(self.now)
        self.assertFalse(restarted.tasks)
        self.data["a"]["status"]["running"] = False
        await scanner.tick(self.now)
        await asyncio.gather(*tuple(restarted.tasks))
        latest = restarted.latest(fixture.owner, fixture.a, "a")
        self.assertNotEqual(latest["job_id"], submitted["job_id"])
        self.assertEqual(latest["state"], "completed")
        await scanner.tick(self.now)
        self.assertEqual(fixture.model.extractions, 1)
        self.assertEqual(len(fixture.bindings.session_jobs(fixture.owner, fixture.a, "a")), 2)

    async def test_cancelling_an_update_restarts_the_stopped_scanner(self):
        interrupted = asyncio.Event()
        scanning = asyncio.Event()

        async def scan():
            scanning.set()
            try:
                await asyncio.Future()
            finally:
                interrupted.set()

        self.worker.cancel_jobs = AsyncMock()
        gate = self.worker.activities

        async def prepare(_generation):
            await self.scanner.prepare_for_update()

        control = ParentControl(
            gate, prepare_update=prepare, resume_update=lambda _generation: self.scanner.start()
        )
        with patch.object(self.scanner, "tick", scan):
            self.scanner.start()
            try:
                await asyncio.wait_for(scanning.wait(), 2)
                receipt = await control._command(
                    {"operation": "prepare_update", "generation": None}
                )
                self.assertEqual(receipt[:1], b"\x01")
                self.assertTrue(interrupted.is_set())
                self.assertIsNone(self.scanner.task)
                self.worker.cancel_jobs.assert_awaited_once_with(for_update=True)
                scanning.clear()
                self.assertEqual(
                    await control._command(
                        {"operation": "resume", "generation": receipt[1:].decode()}
                    ),
                    b"\x01",
                )
                await asyncio.wait_for(scanning.wait(), 2)
                self.assertFalse(self.worker.closed)
            finally:
                await self.scanner.stop()
                await control.aclose()


if __name__ == "__main__":
    unittest.main()
