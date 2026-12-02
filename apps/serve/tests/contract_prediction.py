"""Deterministic message prediction lifecycle contracts; not model acceptance."""

import asyncio
import logging
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from scholarseed_runtime.contract import (
    AppliedState,
    CapabilitySet,
    CapabilityState,
    CommandState,
    RuntimeCapability,
    RuntimeCapabilityName,
    RuntimeControlKind,
    TurnRequest,
)
from scholarseed_runtime.contract.input import TurnInput
from service.chat.persistence.catalog import SessionPrincipal
from service.chat.runtime.live import LiveSession
from service.chat.service.sessions import PREDICTION_SOURCE_UNAVAILABLE, SessionService
from service.inference.source import ContentSource
from service.platform.activity import Activities


def fixture():
    record = SimpleNamespace(archived=False, last_turn_id="turn", last_turn_status="completed")
    control = AsyncMock(
        return_value=AppliedState(
            "sample",
            "sample",
            CommandState.APPLIED,
            values={"source_turn_id": "turn", "text": " Compare the methods. ", "input_tokens": 12},
        )
    )
    session = SimpleNamespace(
        control=control,
        capabilities=CapabilitySet(
            (RuntimeCapability(RuntimeCapabilityName.TEXT_SAMPLE.value, CapabilityState.SUPPORTED),)
        ),
    )
    live = SimpleNamespace(
        project_path=Path("project"),
        runtime_workdir=Path("project/session"),
        cli_context=None,
        observation_context=None,
        running=False,
        turn_active=False,
        current_task=None,
        resource_task=None,
        lifecycle_lock=asyncio.Lock(),
        catalog=SimpleNamespace(queued_messages=Mock(return_value=())),
        active_product_turn_id="",
        terminating=False,
        terminated=False,
        runtime_session=session,
        prediction_task=None,
        prediction_turn_id="",
        prediction_result=None,
    )
    service = object.__new__(SessionService)
    service.require_access = Mock()
    service._sessions = {"session": live}
    service._access = SimpleNamespace(get=lambda _id: record)
    service._logger = logging.getLogger(__name__)
    return service, live, record, control


def test_prediction_uses_neutral_control_and_caches_only_its_source():
    async def run():
        service, live, record, control = fixture()
        principal = SessionPrincipal("owner")
        first = await service.predict_message("session", "turn", principal)
        assert first == {"source_turn_id": "turn", "text": "Compare the methods."}
        assert await service.predict_message("session", "turn", principal) == first
        assert control.await_count == 1
        assert control.call_args.args[0].kind is RuntimeControlKind.TEXT_SAMPLE
        assert service.require_access.call_count == 2
        assert live.prediction_task is None
        record.last_turn_id = "new-turn"
        with pytest.raises(ValueError, match=PREDICTION_SOURCE_UNAVAILABLE):
            await service.predict_message("session", "turn", principal)

    asyncio.run(run())


def test_busy_and_changed_sources_do_not_publish_suggestions():
    async def run():
        service, live, record, control = fixture()
        live.running = True
        with pytest.raises(ValueError, match=PREDICTION_SOURCE_UNAVAILABLE):
            await service.predict_message("session", "turn", SessionPrincipal("owner"))
        control.assert_not_awaited()
        live.running = False

        async def changed(_request):
            record.last_turn_id = "new-turn"
            return AppliedState(
                "sample",
                "sample",
                CommandState.APPLIED,
                values={"source_turn_id": "turn", "text": "stale"},
            )

        control.side_effect = changed
        with pytest.raises(ValueError, match=PREDICTION_SOURCE_UNAVAILABLE):
            await service.predict_message("session", "turn", SessionPrincipal("owner"))
        assert live.prediction_result is None
        assert live.prediction_task is None

    asyncio.run(run())


def test_prediction_yields_to_queued_messages_and_resource_admission():
    async def run():
        service, live, _record, control = fixture()
        principal = SessionPrincipal("owner")
        live.catalog.queued_messages.return_value = (object(),)
        with pytest.raises(ValueError, match=PREDICTION_SOURCE_UNAVAILABLE):
            await service.predict_message("session", "turn", principal)
        live.catalog.queued_messages.return_value = ()
        live.resource_task = asyncio.get_running_loop().create_future()
        with pytest.raises(ValueError, match=PREDICTION_SOURCE_UNAVAILABLE):
            await service.predict_message("session", "turn", principal)
        control.assert_not_awaited()
        live.resource_task.cancel()

    asyncio.run(run())


def test_prediction_cancellation_waits_for_runtime_cleanup():
    async def run():
        service, live, _record, control = fixture()
        started, cleaned = asyncio.Event(), asyncio.Event()

        async def pending(_request):
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                cleaned.set()

        control.side_effect = pending
        task = asyncio.create_task(
            service.predict_message("session", "turn", SessionPrincipal("owner"))
        )
        await started.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert cleaned.is_set() and live.prediction_task is None
        assert live.prediction_result is None
        assert live.auxiliary_model_request_id == ""
        assert live.auxiliary_model_source is None

    asyncio.run(run())


def test_auxiliary_model_context_never_relabels_the_main_turn():
    live = object.__new__(LiveSession)
    live.active_product_turn_id = "main-turn"
    live.auxiliary_model_request_id = "sample-request"
    live.auxiliary_model_source = ContentSource("Suggest the next user message")
    live.id = "session"
    live._events = SimpleNamespace(by_key=Mock(return_value=None))
    assert live.model_request_id == "sample-request"
    activities = Activities()
    assert (
        asyncio.run(live.content_source("sample-request", activities))
        == live.auxiliary_model_source
    )
    assert asyncio.run(live.content_source("unrelated", activities)) is None
    assert live.active_product_turn_id == "main-turn"
    live.auxiliary_model_request_id = ""
    live.auxiliary_model_source = None
    assert live.model_request_id == "main-turn"


@pytest.mark.parametrize("cleanup_fails", [False, True])
def test_main_submission_drains_prediction_started_after_preparation(cleanup_fails):
    async def run():
        service, live, _record, control = fixture()
        started, cancelling, release = asyncio.Event(), asyncio.Event(), asyncio.Event()
        live.model_run = None
        live.runtime_driver = SimpleNamespace(submit=AsyncMock(return_value="main-result"))

        async def pending(_request):
            started.set()
            try:
                await asyncio.Event().wait()
            finally:
                cancelling.set()
                await release.wait()
                assert live.active_product_turn_id == ""
                if cleanup_fails:
                    raise RuntimeError("auxiliary provider failure")

        async def submit(request):
            assert live.prediction_task is None
            assert live.auxiliary_model_request_id == ""
            assert live.auxiliary_model_source is None
            assert LiveSession.model_request_id.fget(live) == request.command_id
            return "main-result"

        control.side_effect = pending
        live.runtime_driver.submit.side_effect = submit
        prediction = asyncio.create_task(
            service.predict_message("session", "turn", SessionPrincipal("owner"))
        )
        await started.wait()
        live.running = True
        main = asyncio.create_task(
            LiveSession.run_runtime(
                live,
                TurnInput((), client_user_message_id="main-turn"),
                frozen_request=TurnRequest("main-turn", ("hello",)),
            )
        )
        try:
            await asyncio.wait_for(cancelling.wait(), timeout=1)
            live.runtime_driver.submit.assert_not_awaited()
            with pytest.raises(ValueError, match=PREDICTION_SOURCE_UNAVAILABLE):
                await service.predict_message("session", "turn", SessionPrincipal("owner"))
        finally:
            release.set()
            if not cancelling.is_set():
                prediction.cancel()
            results = await asyncio.gather(prediction, main, return_exceptions=True)
        assert isinstance(results[0], RuntimeError if cleanup_fails else asyncio.CancelledError)
        assert results[1] == "main-result"
        live.runtime_driver.submit.assert_awaited_once()

    asyncio.run(run())


def main():
    test_prediction_uses_neutral_control_and_caches_only_its_source()
    test_busy_and_changed_sources_do_not_publish_suggestions()
    test_prediction_yields_to_queued_messages_and_resource_admission()
    test_prediction_cancellation_waits_for_runtime_cleanup()
    test_auxiliary_model_context_never_relabels_the_main_turn()
    test_main_submission_drains_prediction_started_after_preparation(cleanup_fails=False)
    test_main_submission_drains_prediction_started_after_preparation(cleanup_fails=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
