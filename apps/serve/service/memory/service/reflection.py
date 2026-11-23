"""Per-session idle synchronization and local 02:00 reflection."""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta

from service.chat.persistence.catalog import SessionPrincipal
from service.platform.activity import ActivityDomain
from service.platform.memory import MEMORY_IDLE_SECONDS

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
    def __init__(self, synchronization, jobs, memory, sessions):
        self.synchronization, self.jobs = synchronization, jobs
        self.memory, self.sessions = memory, sessions
        self.versions = memory.versions
        self.lock = asyncio.Lock()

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

    def eligible(self, registered, day, due):
        rows = []
        for row in registered:
            if self.memory.owner_for_session:
                try:
                    self.memory.owner_for_session(row["session_id"])
                except ValueError as error:
                    if str(error) != "session_not_found":
                        raise
                    self.memory.release(row["session_id"])
                    self.versions.unregister(row["session_id"])
                    continue
            if not self.memory.access_allowed(row["session_id"]):
                if due:
                    self.versions.defer(row["session_id"], day)
                continue
            rows.append(row)
        return rows

    def prepare(self, row, daily, idle_before):
        sid, owner = row["session_id"], row["owner"]
        if daily:
            for binding in self.memory._scopes(sid).values():
                self.memory.service.documents.synchronize(binding["owner"], binding["namespace"])
        if self.busy(row) or not any(self.memory.switches(sid).values()):
            return []
        return self.synchronization.prepare(sid, owner, idle_before=None if daily else idle_before)

    async def _reflect(self, now=None):
        now = now or datetime.now().astimezone()
        day = reflection_day(now)
        due = await self.work(self.versions.checkpoint, REFLECTION_CHECKPOINT) != day
        registered = await self.work(self.versions.sessions)
        rows = await self.work(self.eligible, registered, day, due)
        idle_before = now.timestamp() - MEMORY_IDLE_SECONDS
        for row in rows:
            daily = due or row["pending_release"] or row["pending_reflection"]
            try:
                batches = await self.work(self.prepare, row, daily, idle_before)
                sid, owner = row["session_id"], row["owner"]
                if batches and self.memory.access_allowed(sid) and not self.busy(row):
                    for namespace, snapshot, scopes in batches:
                        self.synchronization.submit(owner, namespace, sid, snapshot, scopes)
            except (ValueError, PermissionError, KeyError):
                logger.exception(
                    "memory_reflection_session_failed session_id=%s", row["session_id"]
                )
                if daily:
                    self.versions.defer(row["session_id"])
                continue
        # Idle scans only submit work; durable job receipts prevent duplicate batches.
        # Startup and restored authentication use the same persisted activity clock.
        if not due and not any(row["pending_release"] or row["pending_reflection"] for row in rows):
            return
        # Await actual extraction/consolidation before making new versions visible on rebind.
        if self.jobs.tasks:
            await asyncio.shield(asyncio.gather(*tuple(self.jobs.tasks), return_exceptions=True))
        reflected = set()
        for row in rows:
            if not due and not row["pending_release"] and not row["pending_reflection"]:
                continue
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
                logger.exception(
                    "memory_daily_consolidation_failed session_id=%s", row["session_id"]
                )
        if self.jobs.tasks:
            await asyncio.shield(asyncio.gather(*tuple(self.jobs.tasks), return_exceptions=True))
        for row in rows:
            if not due and not row["pending_release"] and not row["pending_reflection"]:
                continue
            await asyncio.sleep(0)
            try:
                if self.busy(row):
                    if due or row["pending_release"]:
                        self.versions.defer(row["session_id"], day)
                else:
                    if due or row["pending_release"]:
                        self.memory.release(row["session_id"])
                    self.versions.reflected(row["session_id"])
            except (ValueError, PermissionError, KeyError):
                logger.exception(
                    "memory_reflection_release_failed session_id=%s", row["session_id"]
                )
        if due:
            self.versions.checkpoint(REFLECTION_CHECKPOINT, day)
        await self.work(self.versions.collect)

    async def run(self):
        while True:
            try:
                await self.tick()
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("memory_reflection_failed")
            await asyncio.sleep(REFLECTION_INTERVAL_SECONDS)
