"""Cancellable product admission and checkpointed runtime attachment ownership."""

from __future__ import annotations

import asyncio
import time
import uuid
from contextlib import AsyncExitStack
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Awaitable, Callable, Mapping

from scholarseed_runtime.contract import (
    OpenSessionRequest,
    ResumeSessionRequest,
    RuntimeBinding,
    RuntimeProvider,
)
from scholarseed_runtime.contract.command import EmptyThreadReplacementProof, ThreadReplacementProof
from scholarseed_runtime.contract.evidence import RuntimeTimingPort
from scholarseed_runtime.contract.provider import RuntimeHistoryMissingError
from scholarseed_runtime.contract.resource import (
    RESOURCE_CANCELLED,
    RESOURCE_HOST_CONFIGURATION_CONFLICT,
    RESOURCE_QUEUE_FULL,
    RESOURCE_RESERVATION_INVALID,
    RESOURCE_THREAD_CAPACITY,
    RESOURCE_WAIT_TIMEOUT,
    ResourcePolicy,
    ResourcePurpose,
    ResourceReceipt,
    ResourceRequest,
    ResourceState,
)
from scholarseed_runtime.contract.sandbox import SANDBOX_STARTUP_ERRORS
from scholarseed_runtime.contract.session import RUNTIME_TRANSIENT_ACTIVITY_BLOCKERS
from service.chat.constants import RUNTIME_PERMISSION_MODE_UNSUPPORTED
from service.chat.persistence.catalog import OpenState, SessionCatalogStore
from service.chat.provenance import ModelRun
from service.chat.runtime.live import PENDING_HIL_BLOCKER, SUSPEND_CLOSING_BLOCKER, LiveSession
from service.chat.runtime.timing import ActivationStage
from service.platform.activity import (
    Activities,
    ActivityDomain,
    ActivityPhase,
    MaintenanceActive,
    MaintenanceStale,
)
from service.platform.grants import BridgeGrant

SESSION_OPEN_UNKNOWN = "runtime_session_open_unknown"
SESSION_HISTORY_UNAVAILABLE = "runtime_session_history_unavailable"
SESSION_ACTIVATION_CLOSED = "runtime_session_activation_closed"
RESOURCE_WAIT_BLOCKED = "runtime_resource_wait_blocked"
RESOURCE_WAIT_PENDING_HIL = "runtime_resource_wait_pending_hil"
RESOURCE_WAIT_ACTIVITY_UNAVAILABLE = "runtime_resource_wait_activity_unavailable"
ACTIVATION_SAFE_ERRORS = frozenset(
    {
        RESOURCE_CANCELLED,
        RESOURCE_HOST_CONFIGURATION_CONFLICT,
        RESOURCE_QUEUE_FULL,
        RESOURCE_RESERVATION_INVALID,
        RESOURCE_THREAD_CAPACITY,
        RESOURCE_WAIT_TIMEOUT,
        RESOURCE_WAIT_BLOCKED,
        RESOURCE_WAIT_PENDING_HIL,
        RESOURCE_WAIT_ACTIVITY_UNAVAILABLE,
        RUNTIME_PERMISSION_MODE_UNSUPPORTED,
        SESSION_OPEN_UNKNOWN,
        SESSION_HISTORY_UNAVAILABLE,
        SESSION_ACTIVATION_CLOSED,
        *SANDBOX_STARTUP_ERRORS,
    }
)
RESOURCE_SWEEP_INTERVAL_SECONDS = 1.0
TURN_ATTACHMENT_REFRESH = "turn_attachment_refresh"


def _wait_deadline(policy: ResourcePolicy) -> float:
    return time.time() + policy.wait_seconds


def session_open_retry_error(catalog: SessionCatalogStore, session_id: str) -> str | None:
    """Read durable uncertainty without activating or clearing the open fence."""
    activation = catalog.activation(session_id)
    if activation is not None and activation.open_state is OpenState.OPEN_UNKNOWN:
        return SESSION_OPEN_UNKNOWN
    return None


ResourceWaitObserver = Callable[[ResourceReceipt, float], Awaitable[None]]


class SessionActivationError(RuntimeError):
    """An admission failure with a closed, user-safe code vocabulary."""

    def __init__(self, safe_error: str) -> None:
        self.safe_error = (
            safe_error if safe_error in ACTIVATION_SAFE_ERRORS else RESOURCE_RESERVATION_INVALID
        )
        super().__init__(self.safe_error)


@dataclass(frozen=True)
class ActivationPlan:
    provider: RuntimeProvider
    request: OpenSessionRequest | ResumeSessionRequest
    revision: tuple[object, ...]
    model_run: ModelRun | None = None
    replaces: RuntimeBinding | None = None
    replacement_proof: EmptyThreadReplacementProof | ThreadReplacementProof | None = None
    replacement_manual: bool = False
    cli_context: BridgeGrant | None = None
    rebuild_command: str = ""


class SessionActivation:
    """Serialize attachments, release idle leases, and leave native execution to providers."""

    def __init__(
        self,
        *,
        activities: Activities,
        build: Callable[[LiveSession, RuntimeBinding | None], ActivationPlan],
        revision: Callable[[LiveSession], tuple[object, ...]],
        attach: Callable[[LiveSession, ActivationPlan, str], Awaitable[None]],
        provider: Callable[[str], RuntimeProvider],
        prepare: Callable[[LiveSession, RuntimeTimingPort], Awaitable[None]],
        discard: Callable[[LiveSession], None],
        logger: Any,
    ) -> None:
        self._activities = activities
        self._build = build
        self._revision = revision
        self._attach = attach
        self._provider = provider
        self._prepare = prepare
        self._discard = discard
        self._logger = logger
        self._sessions: Mapping[str, LiveSession] = {}
        self._pending: dict[str, asyncio.Task[Any]] = {}
        self._acquisitions: set[asyncio.Task[Any]] = set()
        self._idle_since: dict[str, float] = {}
        self._idle_task: asyncio.Task[None] | None = None
        self._closed = False

    def bind_sessions(self, sessions: Mapping[str, LiveSession]) -> None:
        self._sessions = sessions

    def directory_sessions(self, project_id: str, source: Path) -> tuple[LiveSession, ...]:
        related: list[LiveSession] = []
        for live in tuple(self._sessions.values()):
            paths = (live.runtime_workdir, live.output_root, *live.writable_roots)
            if live.project_id == project_id or any(
                path == source or path.is_relative_to(source) or source.is_relative_to(path)
                for path in paths
            ):
                related.append(live)
        return tuple(related)

    def directory_blockers(self, project_id: str, source: Path) -> tuple[str, ...]:
        return tuple(
            live.id
            for live in self.directory_sessions(project_id, source)
            if live.running
            or live.waiting_resources
            or live.activation_lock.locked()
            or live.lifecycle_lock.locked()
            or live.runtime_session is not None
            or live.attachment_activity is not None
        )

    async def release_directory_attachments(self, project_id: str, source: Path) -> tuple[str, ...]:
        blocked: set[str] = set()
        for live in self.directory_sessions(project_id, source):
            if (
                live.running
                or live.waiting_resources
                or live.activation_lock.locked()
                or live.lifecycle_lock.locked()
            ):
                blocked.add(live.id)
                continue
            if live.runtime_session is not None and not await live.suspend_runtime():
                blocked.add(live.id)
        blocked.update(self.directory_blockers(project_id, source))
        return tuple(sorted(blocked))

    async def start(self) -> None:
        if self._idle_task is None:
            self._idle_task = asyncio.create_task(self._maintain())

    async def ensure_active(
        self,
        live: LiveSession,
        *,
        purpose: ResourcePurpose = ResourcePurpose.SESSION,
        request_id: str = "",
        deadline: float | None = None,
        on_wait: ResourceWaitObserver | None = None,
    ) -> None:
        timing = live.activation_timing(request_id or live.id)
        async with AsyncExitStack() as activation_scope:
            activation_scope.enter_context(timing.measure(ActivationStage.TOTAL))
            with timing.measure(ActivationStage.LOCK_WAIT):
                await activation_scope.enter_async_context(live.activation_lock)
            task = asyncio.current_task()
            if task is None:
                raise RuntimeError("session activation requires an asyncio task")
            self._pending[live.id] = task
            expires = deadline
            try:
                # Serialize the grant with the attachment it configures. A resume
                # that won this lock must finish before the turn can refresh it.
                if purpose is ResourcePurpose.TURN and request_id:
                    if live.cli_context is None or live.cli_context.key != request_id:
                        if live.runtime_session is not None:
                            await self.wait_until_suspended(live, deadline=expires)
                        live.prepare_cli_context(request_id)
                if (
                    purpose is ResourcePurpose.TURN
                    and live.runtime_session is not None
                    and not live.running
                ):
                    policy = self._provider(live.runtime_id).resource_policy
                    if policy.refresh_before_turn:
                        live.trace_resource(TURN_ATTACHMENT_REFRESH)
                        if expires is None:
                            expires = _wait_deadline(policy)
                        await self.wait_until_suspended(live, deadline=expires)
                        if request_id:
                            live.prepare_cli_context(request_id)
                missing_binding = None
                while True:
                    async with AsyncExitStack() as lifecycle_scope:
                        with timing.measure(ActivationStage.LIFECYCLE_LOCK_WAIT):
                            await lifecycle_scope.enter_async_context(live.lifecycle_lock)
                        if (
                            self._closed
                            or live.terminated
                            or (live.terminating and live.termination_task is not task)
                        ):
                            raise SessionActivationError(SESSION_ACTIVATION_CLOSED)
                        if live.runtime_session is not None:
                            return
                        preparing_revision = self._revision(live)
                    with timing.measure(ActivationStage.SKILLS):
                        await self._prepare(live, timing)
                    async with AsyncExitStack() as lifecycle_scope:
                        with timing.measure(ActivationStage.LIFECYCLE_LOCK_WAIT):
                            await lifecycle_scope.enter_async_context(live.lifecycle_lock)
                        if (
                            self._closed
                            or live.terminated
                            or (live.terminating and live.termination_task is not task)
                        ):
                            raise SessionActivationError(SESSION_ACTIVATION_CLOSED)
                        if live.runtime_session is not None:
                            return
                        if self._revision(live) != preparing_revision:
                            continue
                        live.prepare_runtime_attachment()
                        with timing.measure(ActivationStage.PLAN):
                            if missing_binding and live.waiting_request_id != request_id:
                                raise SessionActivationError(SESSION_OPEN_UNKNOWN)
                            plan = self._build(live, missing_binding)
                            plan = replace(plan, request=replace(plan.request, timing=timing))
                    if expires is None:
                        expires = _wait_deadline(plan.provider.resource_policy)
                    # A fresh opaque admission id prevents a changed configuration from
                    # being mistaken for a retry of the former reservation fingerprint.
                    admission_id = f"{request_id or live.id}:{uuid.uuid4().hex}"

                    async def waiting(receipt: ResourceReceipt, wait_deadline: float) -> None:
                        live.waiting_resources = True
                        live.trace_resource("waiting", receipt)
                        if on_wait is not None:
                            await on_wait(receipt, wait_deadline)

                    with timing.measure(ActivationStage.ADMISSION):
                        receipt = await self.acquire(
                            plan.provider,
                            ResourceRequest(admission_id, purpose, expires, plan.request),
                            on_wait=waiting,
                        )
                    if receipt.deadline:
                        expires = min(expires, receipt.deadline)
                    live.trace_resource("granted", receipt)
                    try:
                        async with AsyncExitStack() as lifecycle_scope:
                            with timing.measure(ActivationStage.LIFECYCLE_LOCK_WAIT):
                                await lifecycle_scope.enter_async_context(live.lifecycle_lock)
                            if (
                                self._closed
                                or live.terminated
                                or (live.terminating and live.termination_task is not task)
                            ):
                                raise SessionActivationError(SESSION_ACTIVATION_CLOSED)
                            if self._revision(live) != plan.revision:
                                # Configuration changed while no lifecycle lock was held.
                                # The granted slot must not launch with stale authorization.
                                continue
                            live.waiting_resources = False
                            with timing.measure(ActivationStage.ATTACH):
                                await self._attach(live, plan, receipt.reservation_id)
                            return
                    except RuntimeHistoryMissingError as error:
                        if (
                            missing_binding is not None
                            or purpose is not ResourcePurpose.TURN
                            or not request_id
                            or live.waiting_request_id != request_id
                            or not isinstance(plan.request, ResumeSessionRequest)
                            or error.binding != plan.request.binding
                            or error.reservation_id != receipt.reservation_id
                        ):
                            raise
                        missing_binding = error.binding
                    finally:
                        # Consumed reservations make this a no-op; unused grants are freed
                        # on stale intent, cancellation, and native-open failures alike.
                        await plan.provider.cancel_resource(receipt.reservation_id)
            finally:
                live.waiting_resources = False
                if live.runtime_session is None:
                    live.close_cli_context()
                    self._discard(live)
                if self._pending.get(live.id) is task:
                    self._pending.pop(live.id, None)

    async def wait_until_suspended(
        self,
        live: LiveSession,
        *,
        deadline: float | None = None,
    ) -> None:
        expires = deadline
        if expires is None:
            expires = _wait_deadline(self._provider(live.runtime_id).resource_policy)
        while True:
            if self._closed or live.terminated or live.terminating:
                raise SessionActivationError(SESSION_ACTIVATION_CLOSED)
            if await live.suspend_runtime():
                return
            refusal = getattr(live, "durable_suspend_refusal", None)
            kind = refusal() if callable(refusal) else None
            if kind == PENDING_HIL_BLOCKER:
                raise SessionActivationError(RESOURCE_WAIT_PENDING_HIL)
            if kind == SUSPEND_CLOSING_BLOCKER:
                raise SessionActivationError(RESOURCE_WAIT_BLOCKED)
            blockers = set(getattr(live, "suspend_blockers", ()))
            if blockers - RUNTIME_TRANSIENT_ACTIVITY_BLOCKERS:
                error = (
                    RESOURCE_WAIT_PENDING_HIL
                    if PENDING_HIL_BLOCKER in blockers
                    else RESOURCE_WAIT_BLOCKED
                )
                raise SessionActivationError(error)
            remaining = expires - time.time()
            if remaining <= 0:
                raise SessionActivationError(RESOURCE_WAIT_TIMEOUT)
            await asyncio.sleep(min(RESOURCE_SWEEP_INTERVAL_SECONDS, remaining))

    async def acquire(
        self,
        provider: RuntimeProvider,
        request: ResourceRequest,
        on_wait: ResourceWaitObserver | None = None,
    ) -> ResourceReceipt:
        if self._closed:
            raise SessionActivationError(SESSION_ACTIVATION_CLOSED)
        task = asyncio.current_task()
        if task is not None:
            self._acquisitions.add(task)
        receipt: ResourceReceipt | None = None
        granted = False
        try:
            receipt = await provider.reserve(request)
            if (
                receipt.state is ResourceState.REJECTED
                and receipt.safe_error == RESOURCE_THREAD_CAPACITY
            ):
                await provider.cancel_resource(receipt.reservation_id)
                await self._reclaim(provider.descriptor.runtime_id, pressure=True)
                receipt = await provider.reserve(
                    replace(request, request_id=f"{request.request_id}:{uuid.uuid4().hex}")
                )
            if receipt.state is ResourceState.WAITING:
                if on_wait is not None:
                    await on_wait(receipt, receipt.deadline or request.deadline)
                await self._reclaim(provider.descriptor.runtime_id, pressure=True)
                receipt = await provider.wait_resource(receipt.reservation_id)
            if receipt.state is not ResourceState.GRANTED:
                raise SessionActivationError(receipt.safe_error or RESOURCE_RESERVATION_INVALID)
            granted = True
            return receipt
        finally:
            if task is not None:
                self._acquisitions.discard(task)
            if receipt is not None and not granted:
                await provider.cancel_resource(receipt.reservation_id)

    async def cancel(self, session_id: str) -> bool:
        task = self._pending.get(session_id)
        if task is None or task.done():
            return False
        if task is asyncio.current_task():
            raise RuntimeError("activation cannot cancel its own task")
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        return True

    async def _reclaim(self, runtime_id: str, *, pressure: bool) -> None:
        await self._activities.finish(
            ActivityDomain.RUNTIME, lambda: self._reclaim_batch(runtime_id, pressure=pressure)
        )

    async def drain_attachments(self, generation: str) -> tuple[str, ...]:
        """Suspend owned idle attachments; this is not permission to stop Serve.

        Unknown opens and other execution owners remain in the shared registry.
        A caller must also verify those owners before attempting a final seal.
        """

        def check_generation() -> None:
            snapshot = self._activities.snapshot()
            if snapshot.phase is not ActivityPhase.DRAINING or snapshot.generation != generation:
                raise MaintenanceStale("update_maintenance_stale")

        check_generation()
        blocked: list[str] = []
        for live in tuple(self._sessions.values()):
            check_generation()
            parent = live.attachment_activity
            if parent is None and live.runtime_session is None:
                continue
            if (
                parent is None
                or live.activation_lock.locked()
                or live.lifecycle_lock.locked()
                or live.running
                or live.waiting_resources
            ):
                blocked.append(live.id)
                continue
            try:
                with self._activities.continue_from(parent, ActivityDomain.RUNTIME):

                    async def suspend(live: LiveSession = live) -> bool:
                        session = live.runtime_session
                        if session is not None:
                            activity = await session.activity()
                            check_generation()
                            if not activity.idle or not activity.execution_tree_idle:
                                return False
                        return await live.suspend_runtime()

                    released = await self._activities.finish(ActivityDomain.RUNTIME, suspend)
                if not released or live.attachment_activity is not None:
                    blocked.append(live.id)
            except MaintenanceStale:
                raise
            except Exception:
                blocked.append(live.id)
                self._logger.exception("session_runtime_drain_failed session_id=%s", live.id)
            check_generation()
        check_generation()
        return tuple(blocked)

    async def _reclaim_batch(self, runtime_id: str, *, pressure: bool) -> None:
        now = time.monotonic()
        for live in tuple(self._sessions.values()):
            if (
                live.runtime_id != runtime_id
                or live.runtime_session is None
                or live.activation_lock.locked()
                or live.lifecycle_lock.locked()
                or live.running
                or live.waiting_resources
            ):
                self._idle_since.pop(live.id, None)
                continue
            try:
                if live.runtime_driver is not None and live.runtime_driver.suspending:
                    if await live.suspend_runtime(require_unsubscribed=True):
                        self._idle_since.pop(live.id, None)
                    continue
                if live.subscribers:
                    self._idle_since.pop(live.id, None)
                    continue
                activity = await live.runtime_session.activity()
                if not activity.idle or not activity.execution_tree_idle:
                    self._idle_since.pop(live.id, None)
                    continue
                since = self._idle_since.setdefault(live.id, now)
                if not pressure:
                    policy = self._provider(runtime_id).resource_policy
                    if now - since < policy.idle_seconds:
                        continue
                if await live.suspend_runtime(require_unsubscribed=True):
                    self._idle_since.pop(live.id, None)
            except Exception:
                # Inspection failure is never positive evidence of quiescence.
                self._idle_since.pop(live.id, None)
                self._logger.exception("session_runtime_suspend_failed session_id=%s", live.id)

    async def _maintain(self) -> None:
        while True:
            await asyncio.sleep(RESOURCE_SWEEP_INTERVAL_SECONDS)
            try:
                lease = self._activities.enter(ActivityDomain.RUNTIME, root=True)
            except MaintenanceActive:
                continue
            with lease:
                runtime_ids = {live.runtime_id for live in self._sessions.values()}
                for runtime_id in runtime_ids:
                    await self._reclaim(runtime_id, pressure=False)

    async def aclose(self) -> None:
        self._closed = True
        tasks = set(self._pending.values()) | self._acquisitions
        if self._idle_task is not None:
            tasks.add(self._idle_task)
        tasks.discard(asyncio.current_task())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self._idle_task = None
