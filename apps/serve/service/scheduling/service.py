import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from functools import partial

from service.scheduling.model import POLL_SECONDS, RunState, ScheduleExecutionError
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
        self.started_at = time.time()

    async def start(self) -> None:
        self.started_at = time.time()
        for project in await _store_io(self.store.content.projects):
            if project.available and project.archived_at is None:
                try:
                    await self.recover(project.id)
                except Exception:
                    logger.exception("Scheduled task recovery failed project=%s", project.id)
        self.loop = asyncio.create_task(self.watch(), name="scheduled-tasks")

    async def recover(self, project_id: str) -> None:
        def recovered(runs: list[dict]) -> None:
            self.recovered.add(project_id)
            for run in runs:
                self.launch(run)

        async with self.recovery_lock:
            if project_id not in self.recovered:
                await _store_io(
                    partial(self.store.recover, project_id, before=self.started_at), recovered
                )

    async def close(self) -> None:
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
        async def finish(status: RunState, reason: str) -> None:
            await _store_io(
                partial(self.store.finish, run["project_id"], run["run_id"], status, reason)
            )

        try:
            await self.execute(run)
        except asyncio.CancelledError:
            await finish(RunState.INTERRUPTED, "schedule_interrupted")
            raise
        except ScheduleExecutionError as error:
            logger.exception("Scheduled task execution failed run=%s", run["run_id"])
            await finish(RunState.FAILED, error.reason)
        except Exception:
            logger.exception("Scheduled task execution failed run=%s", run["run_id"])
            await finish(RunState.FAILED, "schedule_execution_failed")

    async def watch(self) -> None:
        while True:
            try:
                projects = await _store_io(self.store.content.projects)
            except Exception:
                logger.exception("Scheduled task project scan failed")
                await asyncio.sleep(POLL_SECONDS)
                continue
            for project in projects:
                if not project.available or project.archived_at is not None:
                    continue
                try:
                    await self.recover(project.id)
                    for identity in await _store_io(
                        partial(self.store.due, project.id, time.time())
                    ):
                        await _store_io(
                            partial(self.store.claim, project.id, identity), self.launch
                        )
                except Exception:
                    logger.exception("Scheduled task scan failed project=%s", project.id)
            await asyncio.sleep(POLL_SECONDS)
