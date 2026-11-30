"""Per-session idle synchronization and local 02:00 reflection."""

from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timedelta

from service.chat.persistence.catalog import SessionPrincipal
from service.memory.service.synchronization import PreparedMemory
from service.platform.activity import ActivityDomain
from service.platform.memory import MEMORY_IDLE_SECONDS

SCAN_PAGE_SIZE = 128
REFLECTION_HOUR = 2
REFLECTION_INTERVAL_SECONDS = 30
REFLECTION_CHECKPOINT = "daily_reflection"
logger = logging.getLogger(__name__)


def reflection_day(now: datetime) -> str:
    day = now.date()
    if now.hour < REFLECTION_HOUR:
        day -= timedelta(days=1)
    return day.isoformat()


class MemoryReflection:
    def __init__(
        self,
        synchronization,
        jobs,
        memory,
        sessions,
        *,
        scan_access=None,
        scan_events=None,
        settings=None,
    ):
        self.synchronization, self.jobs = synchronization, jobs
        self.memory, self.sessions = memory, sessions
        self.versions = memory.versions
        self.scan_access = scan_access
        self.scan_events = scan_events
        self.settings = settings
        self.lock = asyncio.Lock()
        self.task: asyncio.Task | None = None

    def start(self):
        if self.task is None:
            self.jobs.closed = False
            self.task = asyncio.create_task(self.run(), name="memory-reflection")

    async def stop(self):
        task = self.task
        if task is not None:
            if not task.cancelling():
                task.cancel()
            await asyncio.wait((task,))
            if not task.cancelled():
                task.result()
            self.task = None

    async def prepare_for_update(self):
        self.jobs.closed = True
        if self.task is not None and not self.task.cancelling():
            self.task.cancel()
        try:
            await self.jobs.cancel_jobs(for_update=True)
        finally:
            await self.stop()

    def busy(self, row):
        session_id = row["session_id"]
        states = self.sessions.status([session_id], SessionPrincipal(row["owner"]), {})["sessions"]
        return not states or any(
            state.get(field)
            for state in states
            for field in (
                "running",
                "recovery_pending",
                "recovery_blocked",
                "pending_hil",
                "queued_messages",
            )
        )

    async def tick(self, now=None):
        async with self.lock:
            with self.jobs.activities.enter(ActivityDomain.IMPORT, root=True):
                await self._reflect(now)

    async def work(self, operation, *args, **kwargs):
        return await self.jobs.activities.finish_thread(
            ActivityDomain.IMPORT, operation, *args, **kwargs
        )

    def eligible(self, registered, day, due, idle_before):
        # New registrations and old databases have no cached idle deadline yet.
        if self.scan_events and not due:
            unknown = [
                r
                for r in registered
                if r["due_at"] == 0
                and not r["pending_release"]
                and not r["pending_reflection"]
                and not r["resume_update"]
            ]
            clocks = self.scan_events.last_conversation_activity_times(
                [r["session_id"] for r in unknown]
            )
            deferred = {}
            for row in unknown:
                sid = row["session_id"]
                at = clocks.get(sid)
                if at is None or at > idle_before:
                    deferred[sid] = (
                        None if at is None else at + MEMORY_IDLE_SECONDS,
                        sid,
                        row["generation"],
                    )
            self.versions.finish_checks(deferred.values())
            registered = [r for r in registered if r["session_id"] not in deferred]

        rows = []
        missing, denied = [], []
        access = self.scan_access(registered) if self.scan_access else None
        for row in registered:
            sid = row["session_id"]
            if access is None:
                try:
                    if self.memory.owner_for_session:
                        self.memory.owner_for_session(sid)
                    allowed = self.memory.access_allowed(sid)
                except ValueError as error:
                    if str(error) != "session_not_found":
                        raise
                    missing.append(sid)
                    continue
            elif sid not in access:
                missing.append(sid)
                continue
            else:
                allowed = access[sid]
            if allowed:
                rows.append(row)
            elif due:
                denied.append(sid)
        for sid in missing:
            self.memory.release(sid)
            self.versions.unregister(sid)
        self.versions.defer_many(denied, day)
        return rows

    def prepare(self, row, daily, idle_before):
        sid, owner = row["session_id"], row["owner"]
        if daily:
            for binding in self.memory._scopes(sid).values():
                self.memory.service.documents.synchronize(binding["owner"], binding["namespace"])
        if self.busy(row):
            return PreparedMemory(next_check=0)
        if not any(self.memory.switches(sid).values()):
            return PreparedMemory()
        return self.synchronization.prepare(
            sid, owner, idle_before=None if daily or row["resume_update"] else idle_before
        )

    async def _reflect(self, now=None):
        now = now or datetime.now().astimezone()
        day = reflection_day(now)
        due = await self.work(self.versions.checkpoint, REFLECTION_CHECKPOINT) != day
        if self.settings:
            await self.work(self.versions.check_settings, await self.work(self.settings))
        if self.scan_events:
            await self.refresh_activity()
        idle_before = now.timestamp() - MEMORY_IDLE_SECONDS
        rows = []
        started = time.monotonic()
        examined = admitted = 0
        after = ""
        while page := await self.work(
            self.versions.scan_page, after, now.timestamp(), due, SCAN_PAGE_SIZE
        ):
            after = page[-1]["session_id"]
            eligible = await self.work(self.eligible, page, day, due, idle_before)
            examined += len(page)
            admitted += len(eligible)
            rows.extend(await self.process(eligible, day if due else None, idle_before))
        log_scan = logger.info if examined else logger.debug
        log_scan(
            "memory_scan_candidates daily=%s examined=%d admitted=%d elapsed_ms=%.1f",
            due,
            examined,
            admitted,
            (time.monotonic() - started) * 1000,
        )
        # Idle scans only submit work; durable job receipts prevent duplicate batches.
        # Startup and restored authentication use the same persisted activity clock.
        if not due and not rows:
            return
        # Await actual extraction/consolidation before making new versions visible on rebind.
        if self.jobs.tasks:
            await asyncio.shield(asyncio.gather(*tuple(self.jobs.tasks), return_exceptions=True))
        reflected = set()
        failed = set()
        for row in rows:
            try:
                if await self.work(self.busy, row):
                    continue
                switches = await self.work(self.memory.switches, row["session_id"])
                _, namespace = await self.work(self.memory.scope, row["session_id"], row["owner"])
                scopes = tuple(
                    label
                    for label in ("global", "project")
                    if switches[f"{label}_enabled"]
                    and (row["owner"], "global" if label == "global" else namespace)
                    not in reflected
                )
                if scopes and self.memory.access_allowed(row["session_id"]) and not self.busy(row):
                    self.jobs.submit(
                        row["owner"],
                        namespace,
                        row["session_id"],
                        {"id": "reflection_" + day, "messages": []},
                        scopes,
                        reflection_day=day,
                    )
                    reflected.update(
                        (row["owner"], "global" if label == "global" else namespace)
                        for label in scopes
                    )
            except (ValueError, PermissionError, KeyError):
                failed.add(row["session_id"])
                self.versions.defer(row["session_id"], day)
                logger.exception(
                    "memory_daily_consolidation_failed session_id=%s", row["session_id"]
                )
        if self.jobs.tasks:
            await asyncio.shield(asyncio.gather(*tuple(self.jobs.tasks), return_exceptions=True))
        for row in rows:
            if row["session_id"] in failed:
                continue
            try:
                await self.work(self.finish_session, row, day, due)
            except (ValueError, PermissionError, KeyError):
                logger.exception(
                    "memory_reflection_release_failed session_id=%s", row["session_id"]
                )
                await self.work(self.versions.defer, row["session_id"], day)
        if due:
            await self.work(self.versions.checkpoint, REFLECTION_CHECKPOINT, day)
        await self.work(self.versions.collect)

    def finish_session(self, row, day, due):
        busy = not self.memory.access_allowed(row["session_id"]) or self.busy(row)
        self.versions.finish_reflection(
            row, day, due or row["pending_release"], busy, self.memory.bindings.replace_scopes_in
        )

    async def refresh_activity(self):
        stored = await self.work(self.versions.checkpoint, "activity_cursor")
        cursor = int(stored) if stored is not None else None
        target = None
        while True:
            end, changes, latest = await self.work(
                self.scan_events.conversation_activity_changes, cursor, SCAN_PAGE_SIZE
            )
            if target is None:
                target = latest
            if cursor != end:
                deadlines = [(at + MEMORY_IDLE_SECONDS, sid) for sid, at in changes.items()]
                await self.work(
                    self.versions.apply_activity,
                    end,
                    deadlines,
                    reset=cursor is not None and end < cursor,
                )
            if end >= min(target, latest):
                return
            cursor = end

    async def process(self, rows, due_day, idle_before):
        checks = []
        resumed = []
        daily_rows = []
        for row in rows:
            daily = bool(due_day) or row["pending_release"] or row["pending_reflection"]
            try:
                plan = await self.work(self.prepare, row, daily, idle_before)
                sid, owner = row["session_id"], row["owner"]
                if plan.batches:
                    # The project, switches or idle clock may change during worker reads.
                    if not daily and not row["resume_update"]:
                        latest = await self.work(
                            self.synchronization.events.last_conversation_activity_at, sid
                        )
                        if latest is None or latest > idle_before:
                            continue
                    if not self.memory.access_allowed(sid) or self.busy(row):
                        continue
                    _, current_namespace = self.memory.scope(sid, owner)
                    enabled = self.memory.switches(sid)
                    for namespace, snapshot, scopes in plan.batches:
                        if namespace == current_namespace and all(
                            enabled[f"{scope}_enabled"] for scope in scopes
                        ):
                            self.synchronization.submit(owner, namespace, sid, snapshot, scopes)
                checks.append((plan.next_check, sid, row["generation"]))
                if row["resume_update"] and (plan.batches or plan.next_check != 0):
                    resumed.append((sid, row["generation"]))
                if daily:
                    daily_rows.append(row)
            except (ValueError, PermissionError, KeyError):
                logger.exception(
                    "memory_reflection_session_failed session_id=%s", row["session_id"]
                )
                if daily:
                    self.versions.defer(row["session_id"], due_day)
                continue
        await self.work(self.versions.finish_checks, checks, resumed)
        return daily_rows

    async def run(self):
        while True:
            try:
                await self.jobs.activities.wait_open()
                await self.tick()
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("memory_reflection_failed")
            await asyncio.sleep(REFLECTION_INTERVAL_SECONDS)
