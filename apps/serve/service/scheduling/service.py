import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from functools import partial

from service.content.domain.model import ContentError
from service.scheduling.model import SCHEDULE_RETRY_SECONDS, RunState, ScheduleExecutionError
from service.scheduling.store import ScheduleStore

logger = logging.getLogger(__name__)


async def _store_io[T](operation: Callable[[], T], accept: Callable[[T], None] | None = None) -> T:
    """Finish in-flight I/O and hand committed runs to the loop even during shutdown."""

    async def dispatch() -> T:
        result = await asyncio.to_thread(operation)
        if accept is not None:
            accept(result)
        return result

    task = asyncio.create_task(dispatch())
    cancellation = None
    while not task.done():
        try:
            await asyncio.wait((task,))
        except asyncio.CancelledError as error:
            cancellation = error
    if cancellation is not None:
        raise cancellation from task.exception()
    return task.result()


class Scheduler:
    def __init__(self, store: ScheduleStore, execute: Callable[[dict], Awaitable[None]]) -> None:
        self.store = store
        self.execute = execute
        self.loop: asyncio.Task | None = None
        self.running: set[asyncio.Task] = set()
        self.recovered: set[str] = set()
        self.recovery_lock = asyncio.Lock()
        self.credentials_ready = asyncio.Event()
        self.credentials_ready.set()
        self.started_at = time.time()

        self._owner: asyncio.AbstractEventLoop | None = None
        self._wake = asyncio.Event()
        self._dirty: set[str] = set()
        self._unavailable: set[str] = set()
        self._deadlines: dict[str, float] = {}

    async def start(self) -> None:
        self.started_at = time.time()
        self._owner = asyncio.get_running_loop()
        self.store.on_change = self.project_changed
        self.loop = asyncio.create_task(self.watch(), name="scheduled-tasks")

    def project_changed(self, project_id: str) -> None:
        # Commits can come from a synchronous route on a worker thread.
        owner = self._owner
        if owner is not None:
            owner.call_soon_threadsafe(self._invalidate, project_id)

    def _invalidate(self, project_id: str) -> None:
        self._dirty.add(project_id)
        self._wake.set()

    def system_resumed(self) -> None:
        # asyncio timers are monotonic; deadlines in the database are wall time.
        self._dirty.update(self._unavailable)
        self._wake.set()

    async def recover(self, project_id: str) -> None:
        def recovered(runs: list[dict]) -> None:
            self.recovered.add(project_id)
            for run in runs:
                self.launch(run)

        await self.credentials_ready.wait()
        async with self.recovery_lock:
            if project_id not in self.recovered:
                await _store_io(
                    partial(self.store.recover, project_id, before=self.started_at), recovered
                )

    async def close(self) -> None:
        self._owner = None
        self.store.on_change = None
        if self.loop is not None:
            self.loop.cancel()
            await asyncio.gather(self.loop, return_exceptions=True)
        for task in self.running:
            task.cancel()
        await asyncio.gather(*self.running, return_exceptions=True)

    def launch(self, run: dict | None, *, actor: str | None = None) -> None:
        if run is None or run["status"] != RunState.RUNNING:
            return
        if actor is not None:
            run["actor"] = actor
        task = asyncio.create_task(self.perform(run), name="scheduled-task-run")
        self.running.add(task)
        task.add_done_callback(self.running.discard)

    async def run_now(
        self,
        project_id: str,
        identity: str,
        owner: str,
        actor: str,
        *,
        revision: int | None = None,
        run_id: str | None = None,
    ) -> dict:
        await self.recover(project_id)
        run = await _store_io(
            partial(
                self.store.claim,
                project_id,
                identity,
                owner=owner,
                revision=revision,
                run_id=run_id,
            ),
            partial(self.launch, actor=actor),
        )
        if run is None:
            return {"ok": True, "run_id": run_id, "replayed": True}
        return {"ok": True, "run_id": run["run_id"]}

    async def perform(self, run: dict) -> None:
        async def finish(status: RunState, reason: str, detail: str | None = None) -> None:
            await _store_io(
                partial(self.store.finish, run["project_id"], run["run_id"], status, reason, detail)
            )

        try:
            await self.execute(run)
        except asyncio.CancelledError:
            await finish(RunState.INTERRUPTED, "schedule_interrupted")
            raise
        except ScheduleExecutionError as error:
            logger.exception("Scheduled task execution failed run=%s", run["run_id"])
            await finish(RunState.FAILED, error.reason, error.detail)
        except Exception:
            logger.exception("Scheduled task execution failed run=%s", run["run_id"])
            await finish(RunState.FAILED, "schedule_execution_failed")

    async def _refresh(self, project_id: str) -> float | None:
        self._unavailable.discard(project_id)
        try:
            project = await _store_io(partial(self.store.content.project, project_id))
        except ContentError as error:
            if error.code != "unknown_project":
                raise
            self.recovered.discard(project_id)
            return None
        if project.archived_at is not None:
            return None
        if not project.available:
            self._unavailable.add(project_id)
            return None
        await self.recover(project_id)
        read_deadline = partial(self.store.next_deadline, project_id)
        deadline = await _store_io(read_deadline)
        now = time.time()
        if deadline is None or deadline > now:
            return deadline
        for identity in await _store_io(partial(self.store.due, project_id, now)):
            await _store_io(partial(self.store.claim, project_id, identity), self.launch)
        return await _store_io(read_deadline)

    async def watch(self) -> None:
        while True:
            try:
                projects = await _store_io(self.store.content.projects)
                for project in projects:
                    if project.archived_at is None:
                        (self._dirty if project.available else self._unavailable).add(project.id)
                break
            except Exception:
                logger.exception("Scheduled task startup inventory failed")
                await asyncio.sleep(SCHEDULE_RETRY_SECONDS)

        while True:
            self._wake.clear()
            now = time.time()
            pending = self._dirty
            self._dirty = set()
            pending.update(key for key, at in self._deadlines.items() if at <= now)
            if pending:
                for project_id in pending:
                    try:
                        deadline = await self._refresh(project_id)
                    except Exception:
                        logger.exception("Scheduled task refresh failed project=%s", project_id)
                        deadline = time.time() + SCHEDULE_RETRY_SECONDS
                    if deadline is None:
                        self._deadlines.pop(project_id, None)
                    else:
                        self._deadlines[project_id] = deadline
                continue
            if not self._deadlines:
                await self._wake.wait()
            else:
                delay = max(0.0, min(self._deadlines.values()) - time.time())
                try:
                    await asyncio.wait_for(self._wake.wait(), delay)
                except TimeoutError:
                    pass
