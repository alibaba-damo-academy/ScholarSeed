"""Run the literature memory refresh on the Desktop's local clock."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable
from datetime import datetime, time, timedelta

from service.perception.policy import DAY
from service.platform.activity import Activities, ActivityDomain, MaintenanceActive

DAILY_REFRESH = time(17, 30)
POLL_INTERVAL_SECONDS = 5
logger = logging.getLogger(__name__)


class LiteratureRefresh:
    def __init__(
        self,
        activities: Activities,
        actor: Callable[[], str],
        last_update: Callable[[], float | None],
        refresh: Callable[[str], Awaitable[None]],
        started: datetime,
    ):
        self.activities = activities
        self.actor = actor
        self.last_update = last_update
        self.refresh = refresh
        self.started = started
        self.startup_pending = True
        self.next_day = started.date()
        if started.time().replace(second=0, microsecond=0) > DAILY_REFRESH:
            self.next_day += timedelta(days=1)

    async def tick(self, now: datetime) -> None:
        daily_date = now.date()
        if now.time() < DAILY_REFRESH:
            daily_date -= timedelta(days=1)
        daily = daily_date >= self.next_day
        if not daily and not self.startup_pending:
            return
        try:
            actor = self.actor()
        except PermissionError:
            # Desktop restores the authenticated account after Serve has started.
            return
        last = self.last_update()
        if daily:
            daily_deadline = datetime.combine(daily_date, DAILY_REFRESH, tzinfo=now.tzinfo)
            if last is not None and last >= daily_deadline.timestamp():
                self.next_day = daily_date + timedelta(days=1)
                daily = False
        overdue = self.startup_pending and (last is None or self.started.timestamp() - last > DAY)
        if not daily and not overdue:
            self.startup_pending = False
            return
        with self.activities.enter(ActivityDomain.MODEL, root=True):
            self.startup_pending = False
            if daily:
                self.next_day = daily_date + timedelta(days=1)
            await self.refresh(actor)

    async def run(self) -> None:
        while True:
            try:
                await self.tick(datetime.now().astimezone())
            except MaintenanceActive:
                pass
            except Exception:
                logger.exception("literature_memory_refresh_failed")
            await asyncio.sleep(POLL_INTERVAL_SECONDS)
