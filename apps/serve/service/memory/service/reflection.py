"""Half-hour conversation scans and local 02:00 reflection with durable catch-up."""

from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime, timedelta

from service.chat.persistence.catalog import SessionPrincipal
from service.platform.activity import ActivityDomain

REFLECTION_HOUR = 2
REFLECTION_INTERVAL_SECONDS = 30
REFLECTION_CHECKPOINT = "daily_reflection"
SCAN_MINUTES = 30
SCAN_CHECKPOINT = "half_hour_scan"
SCAN_PENDING_CHECKPOINT = "half_hour_scan_pending"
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

    async def _reflect(self, now=None):
        now = now or datetime.now().astimezone()
        day = reflection_day(now)
        due = self.versions.checkpoint(REFLECTION_CHECKPOINT) != day
        slot = now.replace(
            minute=now.minute // SCAN_MINUTES * SCAN_MINUTES, second=0, microsecond=0
        ).isoformat()
        scan_due = self.versions.checkpoint(SCAN_CHECKPOINT) != slot
        pending_checkpoint = self.versions.checkpoint(SCAN_PENDING_CHECKPOINT)
        scan_pending = set(json.loads(pending_checkpoint or "[]"))
        registered = self.versions.sessions()
        scan_pending.intersection_update(row["session_id"] for row in registered)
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
                    scan_pending.discard(row["session_id"])
                    continue
            if not self.memory.access_allowed(row["session_id"]):
                if scan_due:
                    scan_pending.add(row["session_id"])
                if due:
                    self.versions.defer(row["session_id"], day)
                continue
            rows.append(row)
        for row in rows:
            daily = due or row["pending_release"] or row["pending_reflection"]
            if not daily and not scan_due and row["session_id"] not in scan_pending:
                continue
            # Restored authentication grants one catch-up attempt, with the same busy
            # and switch checks as a scheduled scan. It never releases session pins.
            scan_pending.discard(row["session_id"])
            try:
                # Sync before any model call; running conversations retain their old indexes.
                for binding in self.memory._scopes(row["session_id"]).values():
                    self.memory.service.documents.synchronize(
                        binding["owner"], binding["namespace"]
                    )
                if self.busy(row):
                    continue
                switches = self.memory.switches(row["session_id"])
                if any(switches.values()):
                    self.synchronization.generate(row["session_id"], row["owner"], automatic=False)
            except (ValueError, PermissionError, KeyError):
                logger.exception(
                    "memory_reflection_session_failed session_id=%s", row["session_id"]
                )
                if daily:
                    self.versions.defer(row["session_id"])
                continue
        # Submissions persist their queued receipt synchronously, before yielding to another
        # trigger. A scan records its window even when all candidates are busy or disabled.
        # Persist deferred admission before advancing the window so a restart cannot
        # lose work while Desktop is still restoring its authenticated requests.
        pending_value = json.dumps(sorted(scan_pending))
        if pending_value != pending_checkpoint:
            self.versions.checkpoint(SCAN_PENDING_CHECKPOINT, pending_value)
        if scan_due:
            self.versions.checkpoint(SCAN_CHECKPOINT, slot)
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
                if self.busy(row):
                    continue
                switches = self.memory.switches(row["session_id"])
                _, namespace = self.memory.scope(row["session_id"], row["owner"])
                scopes = tuple(
                    label
                    for label in ("global", "project")
                    if switches[f"{label}_enabled"]
                    and (row["owner"], "global" if label == "global" else namespace)
                    not in reflected
                )
                if scopes:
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
        self.versions.collect()

    async def run(self):
        while True:
            try:
                await self.tick()
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("memory_reflection_failed")
            await asyncio.sleep(REFLECTION_INTERVAL_SECONDS)
