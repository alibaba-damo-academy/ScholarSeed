import asyncio
import json
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager, nullcontext
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError

from scholarseed_runtime.contract import RuntimePermissionMode
from service.chat.service.scheduling import (
    ScheduledConversations,
    ScheduledCreation,
    ScheduledExecution,
)
from service.chat.service.sessions import SessionService
from service.identity.api.routes import register_auth
from service.identity.service.account_token import AccountTokenHolder
from service.identity.utils import HOST_PROCESS_HEADER, HOST_PROCESS_KEY_ENV
from service.persistence.project import transaction
from service.platform.activity import Activities, ActivityDomain
from service.platform.bridge import BLOCKING_OPERATIONS, SCHEDULE_ROUTE_PREFIX
from service.platform.toolchain import ToolchainReadiness
from service.platform.vocabulary import BRIDGE_SESSION_HEADER, BRIDGE_TOKEN_HEADER
from service.scheduling.api import mount_schedule_bridge, mount_schedules
from service.scheduling.model import (
    CreateSchedule,
    Frequency,
    RunState,
    Schedule,
    ScheduleExecution,
    ScheduleExecutionError,
    validate_card,
)
from service.scheduling.service import Scheduler
from service.scheduling.store import HISTORY_LIMIT, RUN_TABLE, ScheduleConflict, ScheduleStore


class Content:
    def __init__(self, root: Path) -> None:
        self.root = root

    def project(self, project_id):
        return next(item for item in self.projects() if item.id == project_id)

    def resolve(self, project: str, path: str, *, read_only: bool = False):
        return str(self.root / project / "project.sqlite3")


class ConversationContract(unittest.IsolatedAsyncioTestCase):
    async def test_deleted_plan_with_no_available_batches_does_not_create_a_session(self):
        store = Mock()
        store.conversation.return_value = {"task": None, "runs": [{"session_id": "deleted"}]}
        sessions = SimpleNamespace(status=Mock(return_value={"sessions": []}), open=AsyncMock())
        with self.assertRaises(ScheduleConflict):
            await ScheduledConversations(store, sessions).open("project", "task", "owner", "actor")
        sessions.open.assert_not_awaited()

    async def test_open_reuses_history_without_creating_a_session(self):
        store = Mock()
        store.conversation.return_value = {
            "runs": [
                {"session_id": "deleted"},
                {"session_id": "archived"},
                {"session_id": "history"},
            ]
        }
        sessions = SimpleNamespace(
            open=AsyncMock(),
            rename=AsyncMock(),
            status=Mock(
                return_value={
                    "sessions": [
                        {"session_id": "archived", "archived": True},
                        {"session_id": "history"},
                    ]
                }
            ),
        )
        conversations = ScheduledConversations(store, sessions)
        self.assertEqual(await conversations.open("project", "task", "owner", "actor"), "history")
        sessions.open.assert_not_awaited()
        store.bind.assert_not_called()

    async def test_empty_or_unavailable_opens_never_create_a_session(self):
        store = Mock()
        sessions = SimpleNamespace(
            open=AsyncMock(),
            rename=AsyncMock(),
            status=Mock(return_value={"sessions": [{"session_id": "old", "archived": True}]}),
        )
        conversations = ScheduledConversations(store, sessions)
        for runs in (
            [],
            [{"session_id": None}],
            [{"session_id": "old"}],
            [{"session_id": "deleted"}],
        ):
            store.conversation.return_value = {
                "runs": runs,
                "initial_session_id": "legacy",
                "task": {"name": "Scheduled task"},
            }
            results = await asyncio.gather(
                *[conversations.open("project", "task", "owner", "actor") for _ in range(2)]
            )
            self.assertEqual(results, [None, None])
        sessions.open.assert_not_awaited()
        sessions.rename.assert_not_awaited()
        store.bind.assert_not_called()


class SchedulingContract(unittest.IsolatedAsyncioTestCase):
    async def test_deadline_dispatch_performs_io_off_the_http_loop(self):
        loop_thread = threading.get_ident()
        project = SimpleNamespace(id="project", available=True, archived_at=None)
        store = Mock()
        io_threads = []

        def observe(result):
            def read(*args, **kwargs):
                io_threads.append(threading.get_ident())
                return result

            return read

        store.content.projects.side_effect = observe([project])
        store.content.project.side_effect = observe(project)
        deadlines = iter([1.0, None])
        store.next_deadline.side_effect = lambda _: next(deadlines)
        store.recover.side_effect = observe([])
        store.due.side_effect = observe(["task"])
        store.claim.side_effect = observe({"status": RunState.RUNNING})
        executed = asyncio.Event()

        async def execute(run):
            self.assertEqual(threading.get_ident(), loop_thread)
            executed.set()

        scheduler = Scheduler(store, execute)
        await scheduler.start()
        try:
            await asyncio.wait_for(executed.wait(), 2)
        finally:
            await scheduler.close()
        store.content.projects.assert_called_once()
        store.recover.assert_called_once()
        store.due.assert_called_once()
        store.claim.assert_called_once()
        self.assertNotIn(loop_thread, io_threads)

    async def test_commits_rearm_only_the_affected_project_and_resume_checks_wall_time(self):
        a = SimpleNamespace(id="a", available=True, archived_at=None)
        b = SimpleNamespace(id="b", available=True, archived_at=None)
        self.store.content.projects = Mock(return_value=[a, b])
        self.store.content.project = {"a": a, "b": b}.__getitem__
        scheduler = Scheduler(self.store, AsyncMock())
        original = self.store.next_deadline
        checked = asyncio.Queue()
        loop = asyncio.get_running_loop()

        def read(project):
            at = original(project)
            loop.call_soon_threadsafe(checked.put_nowait, (project, at))
            return at

        async def checked_once():
            return await asyncio.wait_for(checked.get(), 2)

        async def save(identity, schedule, revision=None, enabled=True):
            return await asyncio.to_thread(
                self.store.save, "b", identity, "owner", "actor", schedule, revision, enabled
            )

        clock = [time.time()]
        with (
            patch.object(self.store, "next_deadline", side_effect=read),
            patch("service.scheduling.service.time.time", side_effect=lambda: clock[0]),
        ):
            await scheduler.start()
            try:
                self.assertEqual(
                    {await checked_once(), await checked_once()}, {("a", None), ("b", None)}
                )
                daily = self.schedule.model_copy(
                    update={"frequency": Frequency.INTERVAL, "interval_minutes": 20}
                )
                late = await save("later", daily)
                self.assertEqual(await checked_once(), ("b", late["next_at"]))
                early = await save("earlier", daily.model_copy(update={"interval_minutes": 1}))
                self.assertLess(early["next_at"], late["next_at"])
                self.assertEqual(await checked_once(), ("b", early["next_at"]))
                edited = await save("earlier", daily, early["revision"])
                self.assertEqual(await checked_once(), ("b", late["next_at"]))
                await asyncio.to_thread(
                    self.store.delete, "b", "earlier", "owner", edited["revision"]
                )
                self.assertEqual(await checked_once(), ("b", late["next_at"]))
                paused = await save("later", daily, late["revision"], False)
                self.assertEqual(await checked_once(), ("b", None))
                with self.assertRaises(ScheduleConflict):
                    await save("later", daily, late["revision"])
                active = await save("later", daily, paused["revision"])
                self.assertEqual(await checked_once(), ("b", active["next_at"]))
                async with asyncio.timeout(2):
                    while scheduler._deadlines.get("b") != active["next_at"]:
                        await asyncio.sleep(0)
                clock[0] = active["next_at"] + 1
                scheduler.system_resumed()
                self.assertEqual(await checked_once(), ("b", active["next_at"]))
                project, next_at = await checked_once()
                self.assertEqual(project, "b")
                self.assertGreater(next_at, clock[0])
                scheduler.execute.assert_awaited_once()
                self.store.content.projects.assert_called_once()
                runs = self.store.list("b", "owner")["runs"]
                self.assertEqual([r["task_id"] for r in runs], ["later"])
            finally:
                await scheduler.close()

    async def test_edit_during_initial_read_is_not_lost_when_the_read_returns_empty(self):
        project = SimpleNamespace(id="project", archived_at=None, available=True)
        store = Mock()
        store.content.projects.return_value = [project]
        store.content.project.return_value = project
        store.recover.return_value = []
        store.due.return_value = ["new-task"]
        store.claim.return_value = {"status": RunState.RUNNING}
        loop = asyncio.get_running_loop()
        entered = asyncio.Event()
        release = threading.Event()
        executed = asyncio.Event()
        reads = iter([None, 1.0, None])

        def read(project_id):
            value = next(reads)
            if not release.is_set():
                loop.call_soon_threadsafe(entered.set)
                if not release.wait(2):
                    raise TimeoutError("initial deadline read was not released")
            return value

        async def execute(run):
            executed.set()

        store.next_deadline.side_effect = read
        scheduler = Scheduler(store, execute)
        await scheduler.start()
        try:
            await asyncio.wait_for(entered.wait(), 2)
            await asyncio.to_thread(store.on_change, project.id)
            release.set()
            await asyncio.wait_for(executed.wait(), 2)
            store.content.projects.assert_called_once()
            store.claim.assert_called_once_with(project.id, "new-task")
        finally:
            release.set()
            await scheduler.close()

    async def test_timer_fires_without_a_change_or_resume_and_disarms_after_once(self):
        project = SimpleNamespace(id="project", available=True, archived_at=None)
        self.store.content.projects = Mock(return_value=[project])
        self.store.content.project = Mock(return_value=project)
        once = self.schedule.model_copy(
            update={"frequency": Frequency.ONCE, "once_date": "2099-01-01"}
        )
        deadline = once.next_after(time.time())
        origin = time.monotonic()

        def wall_time():
            return deadline - 0.35 + (time.monotonic() - origin)

        executed = asyncio.Event()

        async def execute(run):
            self.store.finish("project", run["run_id"], RunState.COMPLETED)
            executed.set()

        with patch("service.scheduling.service.time.time", side_effect=wall_time):
            self.store.save("project", "once", "owner", "actor", once, None, True)
            scheduler = Scheduler(self.store, execute)
            await scheduler.start()
            try:
                await asyncio.wait_for(executed.wait(), 3)
                self.assertIsNone(self.store.next_deadline("project"))
                history = self.store.list("project", "owner")["runs"]
                self.assertEqual([r["status"] for r in history], [RunState.COMPLETED])
                self.store.content.projects.assert_called_once()
            finally:
                await scheduler.close()

    async def test_manual_run_waits_for_inflight_recovery_of_the_same_project(self):
        loop = asyncio.get_running_loop()
        entered = asyncio.Event()
        release = threading.Event()
        store = Mock()

        def recover(*args, **kwargs):
            loop.call_soon_threadsafe(entered.set)
            if not release.wait(2):
                raise TimeoutError("recovery was not released")
            return []

        store.recover.side_effect = recover
        store.claim.return_value = None
        scheduler = Scheduler(store, AsyncMock())
        first = asyncio.create_task(scheduler.recover("project"))
        try:
            await asyncio.wait_for(entered.wait(), 2)
            manual = asyncio.create_task(scheduler.run_now("project", "task", "owner", "actor"))
            await asyncio.sleep(0)
            store.claim.assert_not_called()
        finally:
            release.set()
        await asyncio.gather(first, manual)
        store.recover.assert_called_once()
        store.claim.assert_called_once()

    async def test_shutdown_waits_for_a_pending_claim_and_interrupts_its_run(self):
        loop = asyncio.get_running_loop()
        entered = asyncio.Event()
        release = threading.Event()
        store = Mock()
        store.content.projects.return_value = [
            SimpleNamespace(id="project", available=True, archived_at=None)
        ]
        store.content.project.return_value = store.content.projects.return_value[0]
        store.next_deadline.return_value = 1.0
        store.recover.return_value = []
        store.due.return_value = ["task"]

        def claim(*args):
            loop.call_soon_threadsafe(entered.set)
            if not release.wait(2):
                raise TimeoutError("claim was not released")
            return {"project_id": "project", "run_id": "run", "status": RunState.RUNNING}

        async def execute(run):
            await asyncio.Event().wait()

        store.claim.side_effect = claim
        scheduler = Scheduler(store, execute)
        await scheduler.start()
        try:
            await asyncio.wait_for(entered.wait(), 2)
            closing = asyncio.create_task(scheduler.close())
            await asyncio.sleep(0)
            self.assertFalse(closing.done())
        finally:
            release.set()
        await asyncio.wait_for(closing, 2)
        store.finish.assert_called_once_with(
            "project", "run", RunState.INTERRUPTED, "schedule_interrupted", None
        )

    def test_automatic_batches_overlap_but_each_deadline_is_claimed_once(self):
        schedule = self.schedule.model_copy(
            update={"frequency": Frequency.INTERVAL, "interval_minutes": 1}
        )
        task = self.store.save("project", "overlap", "owner", "actor", schedule, None, True)
        first = self.store.claim("project", "overlap", now=task["next_at"])
        self.store.attach("project", first["run_id"], "first-session")
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(
                pool.map(
                    lambda _: self.store.claim("project", "overlap", now=task["next_at"] + 60),
                    range(2),
                )
            )
        second = next((run for run in results if run is not None), None)
        self.assertIsNotNone(second)
        self.assertEqual(sum(run is not None for run in results), 1)
        self.store.attach("project", second["run_id"], "second-session")
        self.store.finish("project", first["run_id"], RunState.INTERRUPTED)
        records = {run["id"]: run for run in self.store.list("project", "owner")["runs"]}
        self.assertEqual(records[second["run_id"]]["status"], RunState.RUNNING)
        self.assertEqual(len(self.store.groups("project", "owner")), 1)

    def test_existing_single_run_index_is_migrated_without_losing_history(self):
        task = self.store.save("project", "legacy", "owner", "actor", self.schedule, None, True)
        first = self.store.claim("project", "legacy", now=task["next_at"])
        with transaction(self.store.database("project")) as connection:
            connection.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS scheduled_single_run ON scheduled_runs(task_id) WHERE status = 'running'"
            )
            connection.execute(
                "UPDATE scheduled_tasks SET next_at=? WHERE id=?", (task["next_at"], "legacy")
            )
        second = self.store.claim("project", "legacy", now=task["next_at"])
        self.assertIsNotNone(second)
        self.assertNotEqual(first["run_id"], second["run_id"])
        self.assertEqual(len(self.store.list("project", "owner")["runs"]), 2)

    async def test_recovery_replays_once_only_inside_startup_grace(self):
        for delay in (30, 189, 299, 300, 301):
            with self.subTest(delay=delay):
                identity = f"restart-{delay}"
                schedule = self.schedule.model_copy(
                    update={"frequency": Frequency.INTERVAL, "interval_minutes": 1}
                )
                task = self.store.save("project", identity, "owner", "actor", schedule, None, True)
                restart = task["next_at"] + delay

                async def execute(run):
                    self.store.attach("project", run["run_id"], "recovered-session")
                    self.store.finish("project", run["run_id"], RunState.COMPLETED)

                executor = AsyncMock(side_effect=execute)
                with patch("service.scheduling.service.time.time", return_value=restart):
                    scheduler = Scheduler(self.store, executor)
                # Recovery work may finish outside the grace window; admission uses startup.
                with patch("service.scheduling.store.time.time", return_value=restart + 15):
                    await scheduler.recover("project")
                    await scheduler.recover("project")
                    await asyncio.gather(*scheduler.running)
                runs = self.store.conversation("project", identity, "owner")["runs"]
                self.assertEqual(len(runs), 1)
                if delay < 300:
                    executor.assert_awaited_once()
                    self.assertEqual(runs[0]["status"], RunState.COMPLETED)
                    self.assertIsNone(runs[0]["error"])
                    self.assertEqual(runs[0]["session_id"], "recovered-session")
                else:
                    executor.assert_not_awaited()
                    self.assertEqual(runs[0]["status"], RunState.MISSED)
                    self.assertEqual(runs[0]["error"], "schedule_missed_offline")
                    self.assertIsNone(runs[0]["session_id"])
                latest = self.store.conversation("project", identity, "owner")["task"]
                self.assertGreaterEqual(latest["next_at"], restart)
                self.assertEqual((latest["next_at"] - task["next_at"]) % 60, 0)
                following = self.store.claim("project", identity, now=latest["next_at"] + 2)
                self.assertEqual(
                    following["status"],
                    RunState.RUNNING,
                )
                self.store.finish("project", following["run_id"], RunState.COMPLETED)
                # A later application instance must not replay the consumed deadline.
                with patch("service.scheduling.service.time.time", return_value=restart):
                    restarted = Scheduler(self.store, executor)
                    await restarted.recover("project")
                self.assertFalse(restarted.running)
                self.store.delete("project", identity, "owner", latest["revision"])

    async def test_slow_recovery_does_not_discard_deadlines_after_scheduler_started(self):
        schedule = self.schedule.model_copy(
            update={"frequency": Frequency.INTERVAL, "interval_minutes": 1}
        )
        task = self.store.save("project", "startup", "owner", "actor", schedule, None, True)
        cutoff = task["next_at"] + 60
        with patch("service.scheduling.service.time.time", return_value=cutoff):
            scheduler = Scheduler(self.store, AsyncMock())
        with patch("service.scheduling.store.time.time", return_value=cutoff + 10):
            await scheduler.recover("project")
            await asyncio.gather(*scheduler.running)
        latest = self.store.conversation("project", "startup", "owner")["task"]
        self.assertEqual(latest["next_at"], cutoff)
        self.assertEqual(
            self.store.claim("project", "startup", now=cutoff + 10)["status"], RunState.RUNNING
        )
        await scheduler.recover("project")
        self.assertEqual(len(self.store.conversation("project", "startup", "owner")["runs"]), 2)

    def test_recovery_preserves_startup_boundary_and_once_completion(self):
        task = self.store.save("project", "boundary", "owner", "actor", self.schedule, None, True)
        self.store.recover("project", before=task["next_at"])
        self.assertEqual(
            self.store.claim("project", "boundary", now=task["next_at"] + 2)["status"],
            RunState.RUNNING,
        )
        once = self.schedule.model_copy(
            update={"frequency": Frequency.ONCE, "once_date": "2099-01-01"}
        )
        for delay in (30, 300):
            identity = f"once-offline-{delay}"
            task = self.store.save("project", identity, "owner", "actor", once, None, True)
            self.store.recover("project", before=task["next_at"] + delay)
            result = self.store.conversation("project", identity, "owner")
            self.assertFalse(result["task"]["enabled"])
            self.assertEqual(result["task"]["next_at"], 0)
            self.assertEqual(
                result["runs"][0]["status"],
                RunState.RUNNING if delay < 300 else RunState.MISSED,
            )

    async def test_desktop_recovery_waits_for_credential_restore_before_claiming(self):
        task = self.store.save("project", "due", "owner", "actor", self.schedule, None, True)
        holder = AccountTokenHolder()
        token = "test.account.credential"
        observed = []

        async def execute(run):
            observed.append(holder.current(run["actor"]))

        scheduler = Scheduler(self.store, execute)
        scheduler.started_at = task["next_at"] + 1
        app = FastAPI()
        mount_schedules(app, self.store, scheduler, AsyncMock(), Mock())
        auth = Mock(providers=[])
        auth.identity.return_value = {"user_id": "actor", "email": ""}
        register_auth(
            app, activities=Activities(), enabled=False, service=auth, account_tokens=holder
        )
        app.state.schedule_credentials_ready.clear()
        recovery = asyncio.create_task(scheduler.recover("project"))
        await asyncio.sleep(0)
        self.assertFalse(recovery.done())
        self.assertEqual(self.store.conversation("project", "due", "owner")["runs"], [])
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            with patch.dict("os.environ", {HOST_PROCESS_KEY_ENV: "test-host"}):
                path = "/api/serve/schedules/start"
                self.assertEqual((await client.post(path)).status_code, 403)
                self.assertFalse(app.state.schedule_credentials_ready.is_set())
                client.cookies.set("scholarseed_token", token)
                for _ in range(2):
                    response = await client.post(path, headers={HOST_PROCESS_HEADER: "test-host"})
                    self.assertEqual(response.status_code, 200)
        await asyncio.wait_for(recovery, timeout=3)
        await asyncio.gather(*scheduler.running)
        self.assertEqual(observed, [token])
        self.assertEqual(len(self.store.conversation("project", "due", "owner")["runs"]), 1)

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.models = {"configured", "model", "saved-model"}
        self.store = ScheduleStore(
            Content(Path(self.temporary.name)), lambda key, actor: key in self.models
        )
        self.schedule = Schedule(
            name="Research",
            execution=ScheduleExecution(model_key="configured"),
            prompt="Summarize papers",
            frequency="weekly",
            time="09:00",
            timezone="Asia/Shanghai",
            weekdays=[0],
        )

    def test_legacy_run_retains_original_error_after_detail_migration(self):
        database = self.store.database("project")
        with transaction(database) as connection:
            connection.execute(f"ALTER TABLE {RUN_TABLE} DROP COLUMN error_detail")
            connection.execute(
                f"INSERT INTO {RUN_TABLE} VALUES (?,?,?,?,?,?,?,?,?)",
                (
                    "old",
                    "paper",
                    "owner",
                    "Paper",
                    1,
                    2,
                    RunState.FAILED,
                    None,
                    "schedule_execution_failed",
                ),
            )
        old = self.store.history("project", "owner", None, None, None, 10)[0]
        self.assertNotIn("error_detail", old)
        migrated = self.store.list("project", "owner")["runs"][0]
        self.assertEqual(migrated, {**old, "error_detail": None})

    async def test_legacy_tasks_and_history_become_machine_owned_before_first_history_read(self):
        original = self.store.save(
            "project", "scheduled", "old-account", "execution-account", self.schedule, None, True
        )
        self.store.save("project", "deleted", "other-account", "actor", self.schedule, None, True)
        run = self.store.claim("project", "deleted", owner="other-account")
        self.store.attach("project", run["run_id"], "previous-session")
        self.store.finish("project", run["run_id"], RunState.COMPLETED)
        self.store.delete("project", "deleted", "other-account", 1)
        self.store.save("project", "existing-local", "local", "actor", self.schedule, None, False)

        # Simulate an existing database written before the ownership migration.
        with transaction(self.store.database("project")) as connection:
            connection.execute("DROP TABLE IF EXISTS scheduled_migrations")

        self.store.content.projects = lambda: [
            SimpleNamespace(id="project", available=True, archived_at=None)
        ]
        app = FastAPI()
        mount_schedules(app, self.store, Mock(), AsyncMock(), Mock())
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get("/api/serve/projects/project/schedules/history")
        self.assertEqual(response.status_code, 200, response.text)
        history = response.json()["runs"]
        self.assertEqual(
            [(row["id"], row["task_id"], row["session_id"], row["status"]) for row in history],
            [(run["run_id"], "deleted", "previous-session", RunState.COMPLETED)],
        )
        self.assertEqual(self.store.get("project", "scheduled", "local"), original)
        self.assertEqual(
            {task["id"] for task in self.store.list("project", "local")["tasks"]},
            {"scheduled", "existing-local"},
        )

        reopened = ScheduleStore(self.store.content, lambda key, _actor: key in self.models)
        self.assertEqual(reopened.history("project", "local", None, None, None, 10), history)
        self.assertEqual(reopened.get("project", "scheduled", "local"), original)
        claimed = reopened.claim("project", "scheduled", owner="local")
        self.assertEqual((claimed["owner"], claimed["actor"]), ("local", "execution-account"))
        reopened.finish("project", claimed["run_id"], RunState.COMPLETED)
        reopened.delete("project", "scheduled", "local", original["revision"])

    async def test_history_retains_missing_reference_and_retry_succeeds_after_restore(self):
        root = Path(self.temporary.name)
        present, missing = root / "first.txt", root / "甲资料.txt"
        present.touch()
        schedule = self.schedule.model_copy(
            update={
                "execution": ScheduleExecution.model_validate(
                    {
                        "model_key": "configured",
                        "references": [
                            {"type": "file", "id": path.name, "title": path.name, "path": str(path)}
                            for path in (present, missing)
                        ],
                    }
                )
            }
        )
        task = self.store.save("project", "paper", "owner", "actor", schedule, None, True)
        self.store.content.project = lambda _: SimpleNamespace(id="project", root=str(root))
        sessions = Mock(
            open=AsyncMock(return_value=({"session_id": "session"}, 200)), rename=AsyncMock()
        )
        sessions._sessions = {"session": Mock()}
        sessions.model.return_value = {"model_id": "configured"}
        sessions.turn_admission.return_value = nullcontext()
        sessions.register_local_paths.side_effect = (
            lambda *args: SessionService.register_local_paths(sessions, *args)
        )
        turns = Mock(post=AsyncMock(return_value=({"status": "completed"}, 202)))
        scheduler = Scheduler(
            self.store,
            ScheduledExecution(self.store, sessions, turns, Mock(), ToolchainReadiness()),
        )

        with self.assertLogs("service.scheduling.service", level="ERROR"):
            await scheduler.perform(self.store.claim("project", "paper", now=task["next_at"]))
        turns.post.assert_not_awaited()
        missing.touch()
        await scheduler.perform(self.store.claim("project", "paper", owner="owner"))
        turns.post.assert_awaited_once()
        rows = self.store.history("project", "owner", "paper", None, None, 10)
        self.assertEqual(len(rows), 2)
        failed = next(row for row in rows if row["status"] == RunState.FAILED)
        self.assertEqual(failed["error"], "schedule_reference_unavailable")
        self.assertEqual(failed["error_detail"], "local_file_not_found (甲资料.txt)")
        self.assertTrue(any(row["status"] == RunState.COMPLETED for row in rows))

    async def test_run_requires_exact_saved_connection_even_with_another_model_available(self):
        personal = "personal-one:qwen3.8-max"
        schedule = self.schedule.model_copy(
            update={"execution": ScheduleExecution(model_key=personal)}
        )
        self.models.add(personal)
        task = self.store.save("project", "pinned", "owner", "local", schedule, None, True)
        self.models.remove(personal)
        self.models.add("personal-two:qwen3.8-max")
        self.store.content.project = lambda _: SimpleNamespace(id="project", root="/project")
        sessions = Mock(open=AsyncMock())
        turns = Mock(post=AsyncMock())
        scheduler = Scheduler(
            self.store,
            ScheduledExecution(self.store, sessions, turns, Mock(), ToolchainReadiness()),
        )
        for claim in ({"owner": "owner"}, {"now": task["next_at"]}):
            run = self.store.claim("project", "pinned", **claim)
            with self.assertLogs("service.scheduling.service", level="ERROR"):
                await scheduler.perform(run)
            record = self.store.list("project", "owner")["runs"][0]
            self.assertEqual(
                (record["status"], record["error"]), (RunState.FAILED, "schedule_model_unavailable")
            )
            self.assertIsNone(record["session_id"])
        sessions.open.assert_not_awaited()
        turns.post.assert_not_awaited()
        with self.assertRaisesRegex(ValueError, "schedule_model_unavailable"):
            self.store.save("project", "new", "owner", "local", schedule, None, True)
        self.store.save("project", "pinned", "owner", "local", schedule, task["revision"], False)
        with self.assertRaisesRegex(ValueError, "schedule_model_unavailable"):
            self.store.save(
                "project",
                "empty",
                "owner",
                "local",
                self.schedule.model_copy(update={"execution": None}),
                None,
                True,
            )

    def bridge(self):
        app = FastAPI()
        activities = Activities()
        turn = activities.enter(ActivityDomain.TURN)
        self.addCleanup(turn.close)
        live = SimpleNamespace(
            id="conversation",
            project_id="project",
            user_id="owner",
            ledger=SimpleNamespace(active_turn_id="turn"),
            turn_activity=turn,
            bridge_token="bridge-test-token",
            activation_lock=asyncio.Lock(),
            applied_permission_mode=RuntimePermissionMode.ASK.value,
            interactions=SimpleNamespace(request_product_input=AsyncMock()),
        )
        self.store.content.projects = lambda: [
            SimpleNamespace(id="project", available=True, archived_at=None),
            SimpleNamespace(id="other-project", available=True, archived_at=None),
        ]
        sessions = SimpleNamespace(bridge_caller=lambda key: live if key == live.id else None)
        launched = AsyncMock()
        completed = asyncio.Event()

        async def execute(run):
            await launched(run)
            self.store.finish(run["project_id"], run["run_id"], RunState.COMPLETED)
            completed.set()

        scheduler = Scheduler(self.store, execute)
        self.addAsyncCleanup(scheduler.close)
        router = mount_schedule_bridge(app, self.store, scheduler, sessions, activities)
        local = FastAPI()
        local.include_router(router)
        client = AsyncClient(
            transport=ASGITransport(app=local),
            base_url="http://test",
            headers={BRIDGE_SESSION_HEADER: live.id, BRIDGE_TOKEN_HEADER: live.bridge_token},
        )
        self.addAsyncCleanup(client.aclose)
        return live, launched, client, completed

    async def test_conversation_history_returns_the_completed_runs_summary(self):
        self.store.content.projects = lambda: [
            SimpleNamespace(id="project", available=True, archived_at=None)
        ]
        self.store.save("project", "task", "local", "local", self.schedule, None, True)
        run = self.store.claim("project", "task", owner="local")["run_id"]
        self.store.attach("project", run, "session")
        self.store.finish("project", run, RunState.COMPLETED)
        summaries = Mock(return_value={run: "Three papers found."})
        app = FastAPI()
        mount_schedules(app, self.store, Mock(), AsyncMock(), summaries)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get("/api/serve/projects/project/schedules/task/conversation")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["runs"][0]["summary"], "Three papers found.")
        self.assertEqual(summaries.call_args.args[1], {run: "session"})

    async def test_bridge_lists_current_scope_and_updates_only_observed_revision(self):
        live, _, client, _ = self.bridge()
        self.store.save("project", "task", "local", "actor", self.schedule, None, True)
        self.store.save("project", "foreign-owner", "different", "actor", self.schedule, None, True)
        self.store.save(
            "other-project", "foreign-project", "local", "actor", self.schedule, None, True
        )
        path = SCHEDULE_ROUTE_PREFIX
        response = await client.post(path + "list", json={})
        self.assertEqual([task["id"] for task in response.json()["tasks"]], ["task"])
        self.assertEqual(
            (await client.post(path + "list", json={"project_id": "other-project"})).status_code,
            400,
        )
        denied = await client.post(path + "history", json={"task_id": "foreign-owner"})
        self.assertEqual(denied.json()["error"], "schedule_not_found")

        change = {"task_id": "task", "revision": 1}
        live.applied_permission_mode = RuntimePermissionMode.READ_ONLY.value
        self.assertEqual((await client.post(path + "disable", json=change)).status_code, 403)
        live.applied_permission_mode = RuntimePermissionMode.ASK.value
        disabled = (await client.post(path + "disable", json=change)).json()["task"]
        self.assertFalse(disabled["enabled"])
        self.assertEqual(disabled["revision"], 2)
        self.assertEqual((await client.post(path + "enable", json=change)).status_code, 409)
        body = {**self.schedule.model_dump(mode="json", exclude={"execution"}), "name": "Revised"}
        revised = await client.post(
            path + "update", json={**change, "revision": 2, "schedule": body}
        )
        self.assertEqual(revised.json()["task"]["name"], "Revised")
        self.assertEqual(revised.json()["task"]["execution"]["model_key"], "configured")
        self.assertFalse(revised.json()["task"]["enabled"])
        enabled = await client.post(path + "enable", json={**change, "revision": 3})
        self.assertTrue(enabled.json()["task"]["enabled"])

    async def test_bridge_waits_for_confirmation_and_replays_manual_run(self):
        live, launched, client, completed = self.bridge()
        self.store.save("project", "task", "local", "actor", self.schedule, None, True)
        confirm = live.interactions.request_product_input
        self.assertIn(("schedule", "run"), BLOCKING_OPERATIONS)
        self.assertIn(("schedule", "delete"), BLOCKING_OPERATIONS)
        path = SCHEDULE_ROUTE_PREFIX
        change = {"task_id": "task", "revision": 1}
        confirm.return_value = {"cancelled": True}
        denied = await client.post(path + "delete", json=change)
        self.assertEqual(denied.json()["error"], "schedule_user_denied")
        self.assertEqual(self.store.get("project", "task", "local")["id"], "task")
        launched.assert_not_awaited()

        async def approve(question, *, turn_id, timeout_seconds):
            self.assertIn(turn_id, ("turn", "replacement-turn"))
            self.assertEqual(timeout_seconds, 120)
            return {"answers": {question["id"]: question["options"][0]["label"]}}

        confirm.side_effect = approve
        payload = {**change, "request_id": "run-1"}
        submitted = (await client.post(path + "run", json=payload)).json()
        await asyncio.wait_for(completed.wait(), timeout=3)
        replay = (await client.post(path + "run", json=payload)).json()
        self.assertEqual(replay, {**submitted, "replayed": True})
        launched.assert_awaited_once()
        self.assertEqual(launched.call_args.args[0]["actor"], live.user_id)
        self.assertEqual(confirm.await_count, 2)
        history = await client.post(path + "history", json={"task_id": "task"})
        self.assertEqual(history.json()["runs"][0]["id"], submitted["run_id"])
        self.assertEqual(history.json()["runs"][0]["status"], RunState.COMPLETED)

        async def approve_after_interrupt(question, **kwargs):
            live.ledger.active_turn_id = "replacement-turn"
            return await approve(question, **kwargs)

        confirm.side_effect = approve_after_interrupt
        self.assertEqual((await client.post(path + "delete", json=change)).status_code, 403)
        self.assertEqual(self.store.get("project", "task", "local")["id"], "task")
        confirm.side_effect = approve
        deleted = await client.post(path + "delete", json=change)
        self.assertEqual(deleted.json(), {"ok": True, "task_id": "task"})
        history = await client.post(path + "history", json={"task_id": "task"})
        self.assertIsNone(history.json()["task"])
        self.assertEqual(history.json()["runs"][0]["id"], submitted["run_id"])

    def test_conversation_creation_is_saved_once_with_server_owned_execution(self):
        live = SimpleNamespace(
            project_id="project",
            user_id="actor",
            model_id="model",
            reasoning_effort="high",
            catalog=SimpleNamespace(get=lambda _: SimpleNamespace(principal_id="owner")),
        )
        sessions = SimpleNamespace(bridge_caller=lambda _: live)
        self.store.content.project = lambda _: SimpleNamespace(available=True, archived_at=None)
        create = ScheduledCreation(self.store, sessions)
        request = CreateSchedule(
            request_id="weather", schedule=self.schedule.model_copy(update={"execution": None})
        )
        first = create.create("session", "project", request)
        second = create.create("session", "project", request)
        self.assertEqual(first, second)
        saved = self.store.list("project", "local")
        self.assertEqual(len(saved["tasks"]), 1)
        self.assertEqual(saved["runs"], [])
        self.assertEqual(saved["tasks"][0]["execution"]["model_key"], "model")
        self.assertEqual(saved["tasks"][0]["execution"]["reasoning_effort"], "high")
        self.assertEqual(first.task_id, saved["tasks"][0]["id"])
        first_due = saved["tasks"][0]["next_at"]
        self.assertEqual(first.first_run_at.timestamp(), first_due)
        self.assertTrue(first.model_dump(mode="json")["first_run_at"].endswith("T09:00:00+08:00"))
        self.store.claim("project", first.task_id, now=first_due)
        self.assertGreater(self.store.get("project", first.task_id, "local")["next_at"], first_due)
        self.assertEqual(create.create("session", "project", request), first)
        self.assertEqual(self.store.list("project", "other")["tasks"], [])
        self.store.content.project = lambda _: SimpleNamespace(available=False, archived_at=None)
        with self.assertRaises(ValueError):
            create.create("session", "project", request)
        self.store.content.project = lambda _: SimpleNamespace(available=True, archived_at=None)
        live.project_id = "other"
        with self.assertRaises(ValueError):
            create.create("session", "project", request)

    def test_creation_receipt_matches_first_deadline_in_the_task_timezone(self):
        live = SimpleNamespace(
            project_id="project",
            user_id="actor",
            model_id="model",
            reasoning_effort="high",
            catalog=SimpleNamespace(get=lambda _: object()),
        )
        self.store.content.project = lambda _: SimpleNamespace(available=True, archived_at=None)
        creation = ScheduledCreation(
            self.store, SimpleNamespace(bridge_caller=lambda _: live)
        )
        cases = [
            (Frequency.DAILY, "Asia/Shanghai", "2026-11-24T00:59:00Z", "2026-11-24T09:00:00+08:00"),
            (Frequency.DAILY, "Asia/Shanghai", "2026-11-24T01:01:00Z", "2026-11-25T09:00:00+08:00"),
            (
                Frequency.WEEKLY,
                "America/New_York",
                "2026-11-24T01:01:00Z",
                "2026-11-30T09:00:00-05:00",
            ),
        ]
        for frequency, zone, created_at, expected in cases:
            with self.subTest(created_at=created_at, timezone=zone):
                schedule = self.schedule.model_copy(
                    update={"frequency": frequency, "timezone": zone, "execution": None}
                )
                request = CreateSchedule(request_id=f"{zone}-{created_at}", schedule=schedule)
                now = datetime.fromisoformat(created_at).timestamp()
                with patch("service.scheduling.store.time.time", return_value=now):
                    receipt = creation.create("session", "project", request)
                task = self.store.get("project", receipt.task_id, "local")
                self.assertEqual(receipt.model_dump(mode="json")["first_run_at"], expected)
                self.assertEqual(task["next_at"], receipt.first_run_at.timestamp())

    def test_conversation_creation_rejects_execution_override_and_invalid_schedule(self):
        for schedule in (
            {**self.schedule.model_dump(), "execution": {"model_key": "forged"}},
            {**self.schedule.model_dump(), "time": "invalid"},
        ):
            with self.assertRaises(ValidationError):
                CreateSchedule(request_id="create", schedule=schedule)
        self.assertEqual(validate_card({"task_id": "saved"}), {"task_id": "saved"})
        with self.assertRaises(ValidationError):
            validate_card({"task_id": "saved", "name": "invented"})

    def test_recurrence_and_validation(self):
        after = datetime(2026, 11, 6, tzinfo=UTC).timestamp()
        self.assertEqual(
            self.schedule.next_after(after), datetime(2026, 11, 9, 1, tzinfo=UTC).timestamp()
        )
        with self.assertRaises(ValueError):
            self.schedule.model_validate({**self.schedule.model_dump(), "weekdays": []})

    def test_conversation_groups_preserve_batches_and_owner(self):
        self.store.save("project", "task", "owner", "actor", self.schedule, None, True)
        first = self.store.claim("project", "task", owner="owner")
        self.store.attach("project", first["run_id"], "first-session")
        self.store.finish("project", first["run_id"], RunState.COMPLETED)
        second = self.store.claim("project", "task", owner="owner")
        self.store.attach("project", second["run_id"], "second-session")
        self.store.finish("project", second["run_id"], RunState.COMPLETED)
        groups = self.store.groups("project", "owner")
        self.assertEqual(len(groups), 1)
        self.assertEqual(groups[0]["entrySessionId"], "second-session")
        self.assertEqual(set(groups[0]["sessionIds"]), {"first-session", "second-session"})
        self.assertEqual(self.store.groups("project", "other"), [])
        with self.assertRaises(ScheduleConflict):
            self.store.conversation("project", "task", "other")
        self.store.delete("project", "task", "owner", 1)
        history = self.store.conversation("project", "task", "owner")
        self.assertIsNone(history["task"])
        self.assertEqual(len(history["runs"]), 2)
        self.assertEqual(len(self.store.groups("project", "owner")), 1)
        sessions = ("first-session", "second-session", "ordinary-session")
        self.assertEqual(
            self.store.starts_for_sessions("project", "owner", sessions),
            {run["session_id"]: run["started_at"] for run in history["runs"]},
        )
        self.assertEqual(self.store.starts_for_sessions("project", "other", sessions), {})
        self.assertEqual(self.store.starts_for_sessions("empty", "owner", sessions), {})

    def test_saved_plan_and_legacy_anchor_do_not_create_execution_entries(self):
        self.store.save("project", "task", "owner", "actor", self.schedule, None, True)
        self.assertIsNone(self.store.conversation("project", "task", "owner")["session_id"])
        with transaction(self.store.database("project")) as connection:
            connection.execute(
                "CREATE TABLE IF NOT EXISTS scheduled_conversations (task_id TEXT PRIMARY KEY, owner TEXT, session_id TEXT)"
            )
            connection.execute(
                "INSERT INTO scheduled_conversations VALUES ('task','owner','legacy')"
            )
        self.assertEqual(self.store.groups("project", "owner"), [])
        self.assertIsNone(self.store.conversation("project", "task", "owner")["session_id"])
        self.assertEqual(self.store.list("project", "owner")["runs"], [])
        with transaction(self.store.database("project")) as connection:
            self.assertEqual(
                connection.execute("SELECT session_id FROM scheduled_conversations").fetchone()[0],
                "legacy",
            )

    def test_extended_frequencies(self):
        after = datetime(2026, 11, 6, 1, 10, tzinfo=UTC).timestamp()
        for patch, expected in [
            (
                {"frequency": "once", "once_date": "2026-11-07"},
                datetime(2026, 11, 7, 1, tzinfo=UTC).timestamp(),
            ),
            ({"frequency": "interval", "interval_minutes": 30}, after + 1800),
            ({"frequency": "hourly", "time": "00:15"}, after + 300),
            (
                {"frequency": "custom", "cron": "0 9 * * 1-5"},
                datetime(2026, 11, 9, 1, tzinfo=UTC).timestamp(),
            ),
            (
                {"frequency": "monthly", "month_day": 31},
                datetime(2026, 12, 31, 1, tzinfo=UTC).timestamp(),
            ),
        ]:
            schedule = Schedule.model_validate({**self.schedule.model_dump(), **patch})
            self.assertEqual(schedule.next_after(after), expected)
        for patch in [
            {"frequency": "interval", "interval_minutes": 0},
            {"frequency": "once", "once_date": "2026-02-30"},
            {"frequency": "custom", "cron": "60 9 * * *"},
            {"frequency": "custom", "cron": "*/0 * * * *"},
            {"frequency": "custom", "cron": "0 9 * * * command"},
        ]:
            with self.assertRaises(ValueError):
                Schedule.model_validate({**self.schedule.model_dump(), **patch})

    def test_cron_calendar_and_dst(self):
        schedule = Schedule.model_validate(
            {**self.schedule.model_dump(), "frequency": "custom", "cron": "0 9 29 2 *"}
        )
        self.assertEqual(
            schedule.next_after(datetime(2026, 11, 6, tzinfo=UTC).timestamp()),
            datetime(2028, 2, 29, 1, tzinfo=UTC).timestamp(),
        )
        sunday = Schedule.model_validate({**schedule.model_dump(), "cron": "0 9 * * 7"})
        self.assertEqual(
            sunday.next_after(datetime(2026, 11, 6, tzinfo=UTC).timestamp()),
            datetime(2026, 11, 8, 1, tzinfo=UTC).timestamp(),
        )
        impossible = Schedule.model_validate({**schedule.model_dump(), "cron": "0 9 31 2 *"})
        with self.assertRaises(ValueError):
            impossible.next_after(datetime(2026, 11, 6, tzinfo=UTC).timestamp())

    def test_once_consumed_atomically_and_past_date_rejected(self):
        now = datetime(2026, 11, 6, tzinfo=UTC).timestamp()
        schedule = Schedule.model_validate(
            {**self.schedule.model_dump(), "frequency": "once", "once_date": "2026-11-07"}
        )
        with patch("service.scheduling.store.time.time", return_value=now):
            task = self.store.save("project", "once", "owner", "actor", schedule, None, True)
        run = self.store.claim("project", "once", now=task["next_at"])
        self.assertEqual(run["status"], RunState.RUNNING)
        saved = self.store.list("project", "owner")["tasks"][0]
        self.assertFalse(saved["enabled"])
        self.assertEqual(saved["revision"], task["revision"] + 1)
        self.assertEqual(self.store.due("project", task["next_at"] + 1), [])
        with patch("service.scheduling.store.time.time", return_value=task["next_at"] + 1):
            with self.assertRaises(ValueError):
                self.store.save(
                    "project", "once", "owner", "actor", schedule, saved["revision"], True
                )

    def test_interval_preserves_anchor_and_manual_run_does_not_shift_it(self):
        schedule = Schedule.model_validate(
            {**self.schedule.model_dump(), "frequency": "interval", "interval_minutes": 30}
        )
        task = self.store.save("project", "interval", "owner", "actor", schedule, None, True)
        run = self.store.claim("project", "interval", owner="owner")
        self.assertEqual(
            self.store.list("project", "owner")["tasks"][0]["next_at"], task["next_at"]
        )
        self.store.finish("project", run["run_id"], RunState.COMPLETED)
        self.store.claim("project", "interval", now=task["next_at"] + 7)
        self.assertEqual(
            self.store.list("project", "owner")["tasks"][0]["next_at"], task["next_at"] + 1800
        )

    def test_dst_nonexistent_time_is_skipped(self):
        schedule = Schedule(
            name="DST", prompt="Check", frequency="daily", time="02:30", timezone="America/New_York"
        )
        after = datetime(2026, 3, 8, 5, tzinfo=UTC).timestamp()
        self.assertEqual(
            schedule.next_after(after), datetime(2026, 3, 9, 6, 30, tzinfo=UTC).timestamp()
        )

    def test_cron_lists_steps_and_day_union(self):
        schedule = Schedule.model_validate(
            {**self.schedule.model_dump(), "frequency": "custom", "cron": "*/15 9-10 * * 1,5"}
        )
        self.assertEqual(
            schedule.next_after(datetime(2026, 11, 6, 1, 16, tzinfo=UTC).timestamp()),
            datetime(2026, 11, 6, 1, 30, tzinfo=UTC).timestamp(),
        )
        schedule.cron = "0 9 1 * 1"
        self.assertEqual(
            schedule.next_after(datetime(2026, 11, 6, tzinfo=UTC).timestamp()),
            datetime(2026, 11, 9, 1, tzinfo=UTC).timestamp(),
        )

    def test_custom_dst_skips_missing_and_second_occurrence(self):
        schedule = Schedule.model_validate(
            {
                **self.schedule.model_dump(),
                "frequency": "custom",
                "cron": "30 2 * * *",
                "timezone": "America/New_York",
            }
        )
        self.assertEqual(
            schedule.next_after(datetime(2026, 3, 8, 5, tzinfo=UTC).timestamp()),
            datetime(2026, 3, 9, 6, 30, tzinfo=UTC).timestamp(),
        )
        schedule.cron = "30 1 * * *"
        self.assertEqual(
            schedule.next_after(datetime(2026, 11, 1, 5, 30, tzinfo=UTC).timestamp()),
            datetime(2026, 11, 2, 6, 30, tzinfo=UTC).timestamp(),
        )

    def test_legacy_payload_reads_and_retries_without_migration(self):
        task = self.store.save("project", "legacy", "owner", "actor", self.schedule, None, True)
        legacy = self.schedule.model_dump_json(exclude={"once_date", "interval_minutes", "cron"})
        with transaction(self.store.database("project")) as connection:
            connection.execute("UPDATE scheduled_tasks SET body=? WHERE id=?", (legacy, "legacy"))
        retried = self.store.save("project", "legacy", "owner", "actor", self.schedule, None, True)
        self.assertEqual(retried, task)

    def test_idempotency_revision_and_owner(self):
        first = self.store.save("project", "one", "owner", "actor", self.schedule, None, True)
        self.assertEqual(
            first, self.store.save("project", "one", "owner", "actor", self.schedule, None, True)
        )
        with self.assertRaises(ScheduleConflict):
            self.store.save("project", "one", "other", "actor", self.schedule, None, True)
        self.assertEqual(self.store.list("project", "other")["tasks"], [])
        self.store.save("project", "one", "owner", "actor", self.schedule, 1, False)
        with self.assertRaises(ScheduleConflict):
            self.store.save("project", "one", "owner", "actor", self.schedule, 1, True)

    def test_no_overlap_and_history_retained(self):
        self.store.save("project", "one", "owner", "actor", self.schedule, None, True)
        run = self.store.claim("project", "one", owner="owner")
        with self.assertRaises(ScheduleConflict):
            self.store.claim("project", "one", owner="owner")
        with self.assertRaises(ScheduleConflict):
            self.store.delete("project", "one", "owner", 1)
        self.store.finish("project", run["run_id"], RunState.COMPLETED)
        self.store.delete("project", "one", "owner", 1)
        result = self.store.list("project", "owner")
        self.assertEqual(len(result["runs"]), 1)
        self.assertEqual(result["tasks"], [])

    def test_missed_run_is_not_silently_executed(self):
        task = self.store.save("project", "one", "owner", "actor", self.schedule, None, True)
        run = self.store.claim("project", "one", now=task["next_at"] + 3600)
        self.assertEqual(run["status"], RunState.MISSED)
        self.assertIsNone(self.store.claim("project", "one", now=task["next_at"] + 3600))

    def test_paused_and_future_tasks_do_not_run(self):
        task = self.store.save("project", "one", "owner", "actor", self.schedule, None, False)
        self.assertIsNone(self.store.claim("project", "one", now=task["next_at"] + 1))
        self.assertEqual(self.store.due("project", task["next_at"] + 1), [])
        self.assertIsNone(self.store.claim("project", "one", now=task["next_at"] - 1))

    def test_scan_does_not_create_databases_for_untouched_projects(self):
        self.assertEqual(self.store.due("unused", 0), [])
        self.store.recover("unused")
        self.assertFalse(Path(self.store.content.resolve("unused", "")).exists())

    def test_execution_config_round_trips_and_requires_model(self):
        with self.assertRaises(ValidationError):
            ScheduleExecution.model_validate({"reasoning_effort": "high"})
        schedule = self.schedule.model_copy(
            update={
                "execution": ScheduleExecution.model_validate(
                    {
                        "model_key": "saved-model",
                        "reasoning_effort": "high",
                        "references": [
                            {
                                "type": "file",
                                "id": "/project/notes.md",
                                "title": "notes.md",
                                "path": "/project/notes.md",
                                "mediaType": "text/markdown",
                            }
                        ],
                        "contexts": [
                            {
                                "kind": "session",
                                "source_id": "session-1",
                                "label": "进展讨论",
                                "origin": "explicit",
                                "hintKey": "wholeSession",
                            }
                        ],
                    }
                )
            }
        )
        saved = self.store.save("project", "one", "owner", "actor", schedule, None, True)
        self.assertEqual(saved["execution"]["model_key"], "saved-model")
        self.assertEqual(saved["execution"]["references"][0]["path"], "/project/notes.md")
        self.assertEqual(saved["execution"]["contexts"][0]["source_id"], "session-1")
        self.assertEqual(
            saved, self.store.save("project", "one", "owner", "actor", schedule, None, True)
        )
        listed = self.store.list("project", "owner")["tasks"][0]
        self.assertEqual(listed["execution"], saved["execution"])

    def test_card_and_task_omit_empty_execution(self):
        card = validate_card(
            {
                "name": "Check",
                "prompt": "Reply once",
                "time": "09:00",
                "timezone": "Asia/Shanghai",
            }
        )
        self.assertNotIn("execution", card)
        self.store.save("project", "one", "owner", "actor", self.schedule, None, True)
        legacy = self.schedule.model_dump_json(exclude={"execution"})
        with transaction(self.store.database("project")) as connection:
            connection.execute("UPDATE scheduled_tasks SET body=? WHERE id=?", (legacy, "one"))
        self.assertNotIn("execution", self.store.list("project", "owner")["tasks"][0])
        with_execution = validate_card(
            {
                "name": "Check",
                "prompt": "Reply once",
                "time": "09:00",
                "timezone": "Asia/Shanghai",
                "execution": {"model_key": "saved-model"},
            }
        )
        self.assertEqual(with_execution["execution"]["model_key"], "saved-model")

    @unittest.skipUnless(shutil.which("node"), "requires the Desktop TypeScript runtime")
    def test_card_normalization_satisfies_desktop_card_validation(self):
        model_path = (
            Path(__file__).resolve().parents[3]
            / "apps/desktop/src/renderer/src/features/schedules/model.ts"
        )
        base = {
            "name": "Check",
            "prompt": "Reply once",
            "time": "09:00",
            "timezone": "Asia/Shanghai",
        }
        plain = validate_card(base)
        configured = validate_card({**base, "execution": {"model_key": "saved-model"}})
        legacy_null = {**plain, "execution": None}
        script = """
const [plain, configured, legacy] = process.argv.slice(1, 4).map(JSON.parse);
const model = await import(process.argv[4]);
for (const value of [plain, configured, legacy]) {
  if (!model.scheduleValid(value)) throw new Error('card rejected: ' + JSON.stringify(value));
  const payload = model.schedulePayload(value);
  if (payload.execution !== undefined && payload.execution === null)
    throw new Error('payload kept null execution');
  if (Boolean(value.execution) !== Boolean(payload.execution))
    throw new Error('payload dropped a saved execution');
}
console.log('CROSS_LAYER_OK');
"""
        result = subprocess.run(
            [
                shutil.which("node"),
                "--experimental-transform-types",
                "--input-type=module",
                "-e",
                script,
                json.dumps(plain),
                json.dumps(configured),
                json.dumps(legacy_null),
                model_path.as_uri(),
            ],
            capture_output=True,
            text=True,
            timeout=120,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("CROSS_LAYER_OK", result.stdout)

    def test_history_reads_are_bounded(self):
        self.store.save("project", "one", "owner", "actor", self.schedule, None, True)
        with transaction(self.store.database("project")) as connection:
            for index in range(HISTORY_LIMIT + 5):
                connection.execute(
                    f"INSERT INTO {RUN_TABLE} VALUES (?,?,?,?,?,?,?,?,?,NULL)",
                    (
                        f"run-{index}",
                        "one",
                        "owner",
                        "Research",
                        float(index),
                        float(index),
                        RunState.COMPLETED,
                        None,
                        None,
                    ),
                )
        runs = self.store.list("project", "owner")["runs"]
        self.assertEqual(len(runs), HISTORY_LIMIT)
        self.assertEqual(runs[0]["id"], f"run-{HISTORY_LIMIT + 4}")
        with transaction(self.store.database("project")) as connection:
            connection.execute(
                f"UPDATE {RUN_TABLE} SET task_id='old', status=? WHERE id='run-0'",
                (RunState.MISSED,),
            )
        first = self.store.history("project", "owner", None, None, None, HISTORY_LIMIT)
        self.assertEqual(len(first), HISTORY_LIMIT)
        self.store.claim("project", "one", owner="owner")
        cursor = (first[-1]["started_at"], first[-1]["id"])
        older = self.store.history("project", "owner", None, None, cursor, HISTORY_LIMIT)
        self.assertEqual([row["id"] for row in older], [f"run-{i}" for i in reversed(range(5))])
        filtered = self.store.history("project", "owner", "old", RunState.FAILED, None, 20)
        self.assertEqual([row["id"] for row in filtered], ["run-0"])
        self.assertEqual(self.store.history("project", "other", None, None, None, 20), [])

    def test_history_pages_reach_the_oldest_run_with_tied_start_times(self):
        for count in (199, 200, 201):
            owner = f"owner-{count}"
            ids = [f"{owner}-{index:03d}" for index in range(count)]
            with transaction(self.store.database("project")) as connection:
                connection.executemany(
                    f"INSERT INTO {RUN_TABLE} VALUES (?,?,?,?,?,?,?,?,?,NULL)",
                    [
                        (key, "one", owner, "Task", 1, 2, RunState.COMPLETED, None, None)
                        for key in ids
                    ],
                )
            actual = []
            cursor = None
            while page := self.store.history("project", owner, None, None, cursor, 20):
                actual.extend(run["id"] for run in page)
                cursor = (page[-1]["started_at"], page[-1]["id"])
            self.assertEqual(actual, ids[::-1])

    async def test_recovery_is_once_per_project(self):
        scheduler = Scheduler(self.store, AsyncMock())
        await scheduler.recover("project")
        self.store.save("project", "one", "owner", "actor", self.schedule, None, True)
        self.store.claim("project", "one", owner="owner")
        await scheduler.recover("project")
        self.assertEqual(self.store.list("project", "owner")["runs"][0]["status"], RunState.RUNNING)
        await Scheduler(self.store, AsyncMock()).recover("project")
        self.assertEqual(
            self.store.list("project", "owner")["runs"][0]["status"], RunState.INTERRUPTED
        )


class ExecutionContract(unittest.IsolatedAsyncioTestCase):
    async def test_startup_execution_waits_for_toolchain_without_opening_early(self):
        for ready in (True, False):
            with self.subTest(ready=ready):
                toolchain = ToolchainReadiness()
                toolchain.defer()
                store = Mock()
                sessions = Mock(open=AsyncMock(return_value=({}, 503)))
                execution = ScheduledExecution(store, sessions, Mock(), Mock(), toolchain)
                run = {
                    "project_id": "project",
                    "owner": "owner",
                    "actor": "actor",
                    "schedule": Schedule(
                        name="Startup",
                        prompt="Reply once",
                        time="09:00",
                        timezone="Asia/Shanghai",
                        execution=ScheduleExecution(model_key="configured"),
                    ),
                }
                pending = asyncio.create_task(execution(run))
                await asyncio.sleep(0)
                sessions.open.assert_not_awaited()
                toolchain.complete(ready)
                with self.assertRaises(ScheduleExecutionError):
                    await pending
                self.assertEqual(sessions.open.await_count, int(ready))

    async def test_pending_startup_execution_can_be_cancelled_without_opening(self):
        toolchain = ToolchainReadiness()
        toolchain.defer()
        sessions = Mock(open=AsyncMock())
        pending = asyncio.create_task(
            ScheduledExecution(Mock(), sessions, Mock(), Mock(), toolchain)({})
        )
        await asyncio.sleep(0)
        pending.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await pending
        toolchain.complete(True)
        sessions.open.assert_not_awaited()

    def test_status_exposes_confirmed_interruption_even_before_a_turn_exists(self):
        service = Mock()
        service._sessions = {
            "session": SimpleNamespace(interrupting=False, last_interrupt_succeeded=True)
        }
        service._access.status_records.return_value = {
            "session": SimpleNamespace(
                record=SimpleNamespace(status="idle", last_product_seq=0, last_turn_id=None),
                state=SimpleNamespace(pending=None),
                hil=[],
                uncertainties=[],
                queue=[],
                acknowledged_queue_ids=[],
            )
        }
        service._list_row.return_value = {"last_turn_status": None, "recovery_blocked": False}
        snapshot = SessionService.status(service, ["session"], Mock(), {})["sessions"][0]
        self.assertIs(snapshot["last_interrupt_succeeded"], True)
        service._sessions.clear()
        snapshot = SessionService.status(service, ["session"], Mock(), {})["sessions"][0]
        self.assertIsNone(snapshot["last_interrupt_succeeded"])

    async def test_execution_uses_session_admission_and_terminal_turn_outcome(self):
        store = Mock()
        store.content.project.return_value = SimpleNamespace(id="project", root="/project")
        sessions = Mock()
        sessions.open = AsyncMock(return_value=({"session_id": "session"}, 200))
        sessions.rename = AsyncMock()
        sessions.model.return_value = {"model_id": "configured"}
        sessions.status.return_value = {
            "sessions": [{"running": False, "last_turn_status": "completed"}]
        }
        admitted = []

        @asynccontextmanager
        async def admission(session_id, principal, *, actor_id, model_id, service_instance_id):
            admitted.append(
                {
                    "actor_id": actor_id,
                    "model_id": model_id,
                    "service_instance_id": service_instance_id,
                }
            )
            yield

        sessions.turn_admission = admission
        turns = Mock(
            post=AsyncMock(
                return_value=({"ok": True, "turn_id": "turn", "status": "completed"}, 202)
            )
        )
        schedule = Schedule(
            name="Check",
            prompt="Reply once",
            time="09:00",
            timezone="Asia/Shanghai",
            execution=ScheduleExecution(model_key="configured"),
        )
        run = {
            "project_id": "project",
            "owner": "owner",
            "actor": "actor",
            "schedule": schedule,
            "run_id": "run",
        }
        with patch("service.chat.service.scheduling.asyncio.sleep", new=AsyncMock()):
            await ScheduledExecution(store, sessions, turns, Mock(), ToolchainReadiness())(run)
        self.assertEqual(admitted[0]["actor_id"], "actor")
        self.assertEqual(admitted[0]["model_id"], "configured")
        self.assertEqual(
            turns.post.call_args.args[1]["input"], [{"type": "text", "text": "Reply once"}]
        )
        self.assertNotIn("assistant_context_revision", turns.post.call_args.args[1])
        self.assertTrue(turns.post.call_args.kwargs["prepared_activity"])
        self.assertEqual(turns.post.call_args.kwargs.get("source"), "scheduled_execution")
        self.assertTrue(turns.post.call_args.args[1]["wait"])
        sessions.status.assert_not_called()
        store.finish.assert_called_once_with("project", "run", RunState.COMPLETED, None)
        # Resource preparation can outlast the old polling window. Only this
        # submitted turn's terminal result may finish the execution record.
        started = asyncio.Event()
        completed = asyncio.Event()

        async def delayed_turn(*args, **kwargs):
            started.set()
            await completed.wait()
            return {"status": "completed", "ok": True}, 202

        store.finish.reset_mock()
        turns.post.side_effect = delayed_turn
        execution_task = asyncio.create_task(
            ScheduledExecution(store, sessions, turns, Mock(), ToolchainReadiness())(run)
        )
        await started.wait()
        store.finish.assert_not_called()
        sessions.status.assert_not_called()
        completed.set()
        await execution_task
        store.finish.assert_called_once_with("project", "run", RunState.COMPLETED, None)
        turns.post.side_effect = None
        for outcome, expected in (
            ("interrupted", RunState.INTERRUPTED),
            ("failed", RunState.FAILED),
            ("completed", RunState.COMPLETED),
        ):
            with self.subTest(outcome=outcome):
                store.finish.reset_mock()
                turns.post.return_value = ({"status": outcome, "ok": outcome == "completed"}, 202)
                with patch("service.chat.service.scheduling.asyncio.sleep", new=AsyncMock()):
                    await ScheduledExecution(store, sessions, turns, Mock(), ToolchainReadiness())(
                        run
                    )
                store.finish.assert_called_once_with(
                    "project",
                    "run",
                    expected,
                    (
                        None
                        if expected == RunState.COMPLETED
                        else (
                            "schedule_interrupted"
                            if expected == RunState.INTERRUPTED
                            else "schedule_execution_failed"
                        )
                    ),
                )

    async def test_execution_applies_saved_model_references_and_context(self):
        store = Mock()
        store.content.project.return_value = SimpleNamespace(id="project", root="/project")
        sessions = Mock()
        sessions.open = AsyncMock(return_value=({"session_id": "session"}, 200))
        sessions.rename = AsyncMock()
        sessions.model.return_value = {"model_id": "saved-model"}
        sessions.register_local_paths.return_value = [
            {
                "reference_id": "ref-1",
                # 与真实 register_local_paths 一致返回规范路径；Windows 上会解析到当前盘符。
                "path": str(Path("/project/notes.md").expanduser().resolve()),
                "kind": "file",
                "media_type": "text/markdown",
            }
        ]
        sessions.status.return_value = {
            "sessions": [{"running": False, "last_turn_status": "completed"}]
        }
        admitted = []

        @asynccontextmanager
        async def admission(session_id, principal, *, actor_id, model_id, service_instance_id):
            admitted.append(model_id)
            yield

        sessions.turn_admission = admission
        turns = Mock(post=AsyncMock(return_value=({"ok": True, "status": "completed"}, 202)))
        assistant = Mock()
        assistant.selection.return_value = SimpleNamespace(
            revision=0, project_policy="explicit_only", search_scope="web"
        )
        assistant.replace_selection.return_value = SimpleNamespace(revision=3)
        schedule = Schedule(
            name="Check",
            prompt="Reply once",
            time="09:00",
            timezone="Asia/Shanghai",
            execution=ScheduleExecution.model_validate(
                {
                    "model_key": "saved-model",
                    "reasoning_effort": "high",
                    "references": [
                        {
                            "type": "skill",
                            "id": "deep-research",
                            "title": "deep-research",
                            "path": "/skills/deep-research/SKILL.md",
                        },
                        {
                            "type": "file",
                            "id": "/project/notes.md",
                            "title": "notes.md",
                            "path": "/project/notes.md",
                        },
                    ],
                    "contexts": [
                        {"kind": "session", "source_id": "session-1", "label": "进展讨论"}
                    ],
                }
            ),
        )
        run = {
            "project_id": "project",
            "owner": "owner",
            "actor": "actor",
            "schedule": schedule,
            "run_id": "run",
        }
        with patch("service.chat.service.scheduling.asyncio.sleep", new=AsyncMock()):
            await ScheduledExecution(store, sessions, turns, assistant, ToolchainReadiness())(run)
        open_body = sessions.open.call_args.args[0]
        self.assertEqual(open_body["model_id"], "saved-model")
        self.assertEqual(open_body["reasoning_effort"], "high")
        self.assertEqual(admitted, ["saved-model"])
        sessions.register_local_paths.assert_called_once_with("session", ("/project/notes.md",))
        body = turns.post.call_args.args[1]
        self.assertEqual(
            body["input"],
            [
                {"type": "text", "text": "Reply once"},
                {
                    "type": "skill",
                    "name": "deep-research",
                    "path": "/skills/deep-research/SKILL.md",
                },
                {
                    "type": "file",
                    "reference_id": "ref-1",
                    "name": "notes.md",
                    "media_type": "text/markdown",
                },
            ],
        )
        self.assertEqual(body["assistant_context_revision"], 3)
        self.assertEqual(turns.post.call_args.kwargs["expected_model_id"], "saved-model")
        replace = assistant.replace_selection.call_args.kwargs
        self.assertEqual(replace["expected_revision"], 0)
        self.assertEqual(replace["session_id"], "session")
        self.assertEqual(len(replace["refs"]), 1)
        self.assertEqual(replace["refs"][0].source_id, "session-1")
        store.finish.assert_called_once_with("project", "run", RunState.COMPLETED, None)

    async def test_execution_fails_instead_of_substituting_saved_model(self):
        store = Mock()
        store.content.project.return_value = SimpleNamespace(id="project", root="/project")
        sessions = Mock()
        sessions.open = AsyncMock(return_value=({"session_id": "session"}, 200))
        sessions.rename = AsyncMock()
        sessions.model.return_value = {"model_id": "fallback-model"}
        turns = Mock(post=AsyncMock())
        schedule = Schedule(
            name="Check",
            prompt="Reply once",
            time="09:00",
            timezone="Asia/Shanghai",
            execution=ScheduleExecution(model_key="saved-model"),
        )
        run = {
            "project_id": "project",
            "owner": "owner",
            "actor": "actor",
            "schedule": schedule,
            "run_id": "run",
        }
        with self.assertRaises(RuntimeError):
            await ScheduledExecution(store, sessions, turns, Mock(), ToolchainReadiness())(run)
        turns.post.assert_not_awaited()
        store.attach.assert_not_called()
        store.finish.assert_not_called()

    async def test_execution_failure_is_recorded_not_reported_as_success(self):
        store = Mock()
        scheduler = Scheduler(store, AsyncMock(side_effect=RuntimeError("unavailable")))
        with self.assertLogs("service.scheduling.service", level="ERROR"):
            await scheduler.perform({"project_id": "project", "run_id": "run"})
        store.finish.assert_called_once_with(
            "project", "run", RunState.FAILED, "schedule_execution_failed", None
        )


if __name__ == "__main__":
    unittest.main()
