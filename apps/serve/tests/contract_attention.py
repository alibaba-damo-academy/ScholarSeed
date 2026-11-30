from __future__ import annotations

import asyncio
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import Mock, patch

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from scholarseed_runtime.contract import DeliveryClass, RuntimeEvent, RuntimeEventKind
from service.chat.api.attention import mount_attention_routes
from service.chat.constants import (
    HIL_STATE_CANCELLED,
    PRODUCT_EVENT_HIL_REQUESTED,
    PRODUCT_EVENT_HIL_RESOLVED,
    PRODUCT_EVENT_MESSAGE_DELTA,
    PRODUCT_EVENT_SESSION_STATE,
    PRODUCT_EVENT_TURN_COMPLETED,
    PRODUCT_EVENT_TURN_FAILED,
    PRODUCT_EVENT_TURN_INTERRUPTED,
    PRODUCT_EVENT_TURN_UNKNOWN,
    PRODUCT_EVENT_USER_MESSAGE,
)
from service.chat.persistence.artifacts import SessionArtifactStore
from service.chat.persistence.attention import AttentionStore
from service.chat.persistence.catalog import HilStatus, SessionCatalogStore, SessionPrincipal
from service.chat.persistence.events import ProductEventStore
from service.chat.persistence.notifications import observe_chat
from service.chat.runtime.interaction import SessionInteractions
from service.chat.service.attention import AttentionService
from service.chat.service.sessions import SessionService
from service.platform.activity import Activities
from service.platform.notifications import Change, ChangeTopic
from tests.contract_product_events import (
    OWNER,
    RUNTIME_ID,
    SESSION_ID,
    VENDOR_THREAD_ID,
    register_session,
)

AUTOMATIC_WAIT_TIMEOUT_SECONDS = 5


class AttentionContract(unittest.TestCase):
    def test_incremental_snapshot_route_validates_cursor_and_never_adds_content_endpoint(
        self,
    ) -> None:
        baseline = self.attention.snapshot(OWNER)
        self.emit(PRODUCT_EVENT_MESSAGE_DELTA, "answer", item="answer", delta="**Answer**")
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "done")
        service = AttentionService(self.attention, self.catalog, self.events, Mock())
        app = FastAPI()

        @app.middleware("http")
        async def identity(request: Request, call_next):
            request.state.user_id = request.headers.get("test-owner", OWNER.user_id)
            return await call_next(request)

        mount_attention_routes(app, service)
        with TestClient(app) as client:
            path = "/api/serve/attention"
            self.assertNotIn("markdown", client.get(path).json()["items"][0])
            query = {"epoch": baseline["epoch"], "after_revision": baseline["revision"]}
            response = client.get(path, params=query)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers["cache-control"], "no-store")
            self.assertEqual(response.json()["items"][0]["markdown"], "**Answer**")
            self.assertEqual(
                client.get(path, params=query, headers={"test-owner": "stranger"}).json()["items"],
                [],
            )
            for value in ("-1", "oops", "1.5"):
                self.assertEqual(
                    client.get(path, params={"after_revision": value}).status_code, 422
                )
            self.assertEqual(client.get(path + "/missing/content").status_code, 404)

    def test_incremental_original_is_bound_to_completed_item_not_later_text(self) -> None:
        baseline = self.attention.snapshot(OWNER)
        self.emit(
            PRODUCT_EVENT_MESSAGE_DELTA,
            "original",
            item="answer",
            delta="Original",
            phase="final_answer",
        )
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "done")
        self.emit(PRODUCT_EVENT_MESSAGE_DELTA, "late", item="answer", delta="Late replacement")
        self.emit(PRODUCT_EVENT_MESSAGE_DELTA, "another", item="another", delta="Other item")
        service = AttentionService(self.attention, self.catalog, self.events, Mock())
        result = service.snapshot(
            OWNER, epoch=baseline["epoch"], after_revision=baseline["revision"]
        )
        self.assertEqual(result["items"][0]["markdown"], "Original")
        self.attention.read(OWNER, epoch=result["epoch"], through_revision=result["revision"])
        self.assertEqual(
            service.snapshot(OWNER, epoch=baseline["epoch"], after_revision=0)["items"], []
        )

    def test_snapshot_bounds_serialized_utf8_without_partial_markdown(self) -> None:
        baseline = self.attention.snapshot(OWNER)
        answers = ["**" + "中" * 30 + "**", "**hello**", "**" + "字" * 9 + "**"]
        for index, answer in enumerate(answers):
            turn = f"turn-{index}"
            self.emit(
                PRODUCT_EVENT_MESSAGE_DELTA, f"text-{index}", turn=turn, item=turn, delta=answer
            )
            self.emit(PRODUCT_EVENT_TURN_COMPLETED, f"done-{index}", turn=turn)
        service = AttentionService(self.attention, self.catalog, self.events, Mock())
        with (
            patch("service.chat.service.attention.ATTENTION_SOURCE_BYTES", 40),
            patch("service.chat.service.attention.ATTENTION_BATCH_BYTES", 40),
        ):
            result = service.snapshot(
                OWNER, epoch=baseline["epoch"], after_revision=baseline["revision"]
            )
        self.assertEqual([item["markdown"] for item in result["items"]], [None, "**hello**", None])
        self.assertEqual(result["unread_count"], 3)

    def test_snapshot_does_not_read_sources_for_cold_old_or_plain_reminders(self) -> None:
        baseline = self.attention.snapshot(OWNER)
        self.emit(PRODUCT_EVENT_TURN_FAILED, "failed", message="**plain failure**")
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "empty", turn="empty")
        service = AttentionService(self.attention, self.catalog, self.events, Mock())
        with patch.object(
            self.events, "latest_answer", side_effect=AssertionError("unexpected read")
        ):
            cold = service.snapshot(OWNER)
            service.snapshot(OWNER, epoch="other", after_revision=0)
            service.snapshot(OWNER, epoch=cold["epoch"], after_revision=cold["revision"])
            fresh = service.snapshot(OWNER, epoch=baseline["epoch"], after_revision=0)
        self.assertNotIn("markdown", fresh["items"][0])
        self.assertEqual(fresh["items"][0]["body"], "**plain failure**")
        self.assertIsNone(fresh["items"][1]["markdown"])

    def test_snapshot_carries_complete_answers_only_after_same_scope_cursor(self) -> None:
        service = AttentionService(self.attention, self.catalog, self.events, Mock())
        baseline = self.attention.snapshot(OWNER)
        answer = "# Heading\n\n**" + "word " * 80 + "end**\n\n`**literal**`"
        self.emit(PRODUCT_EVENT_MESSAGE_DELTA, "original", item="answer", delta=answer)
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "done")
        self.emit(PRODUCT_EVENT_MESSAGE_DELTA, "later", turn="other", item="other", delta="Other")
        fresh = service.snapshot(
            OWNER, epoch=baseline["epoch"], after_revision=baseline["revision"]
        )
        self.assertEqual(fresh["items"][0]["markdown"], answer)
        self.assertLess(len(fresh["items"][0]["body"]), len(answer))
        self.assertEqual(self.events.latest_answer(SESSION_ID, "turn-1").payload["delta"], answer)
        for result in (
            service.snapshot(OWNER),
            service.snapshot(OWNER, epoch="other", after_revision=0),
            service.snapshot(OWNER, epoch=fresh["epoch"], after_revision=fresh["revision"]),
            service.snapshot(OWNER, epoch=fresh["epoch"], after_revision=fresh["revision"] + 1),
        ):
            self.assertNotIn("markdown", result["items"][0])
        stranger = service.snapshot(
            SessionPrincipal("stranger"), epoch=baseline["epoch"], after_revision=0
        )
        self.assertEqual(stranger["items"], [])
        self.assertEqual(self.attention.snapshot(OWNER)["unread_count"], 1)

    def test_rename_advances_snapshot_but_not_item_revision(self) -> None:
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "done")
        before = self.attention.snapshot(OWNER)
        self.catalog.rename(SESSION_ID, OWNER, "New title")
        after = self.attention.snapshot(OWNER)
        self.assertGreater(after["revision"], before["revision"])
        self.assertEqual(after["items"][0]["revision"], before["items"][0]["revision"])
        self.assertEqual(after["items"][0]["title"], "New title")

    def test_delete_advances_snapshot_revision(self) -> None:
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "done")
        before = self.attention.snapshot(OWNER)
        self.catalog.release(SESSION_ID, OWNER)
        after = self.attention.snapshot(OWNER)
        self.assertGreater(after["revision"], before["revision"])
        self.assertEqual(after["unread_count"], 0)

    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.database = Path(self.temporary.name).resolve() / "catalog.sqlite3"
        self.catalog = register_session(self.database)
        self.events = ProductEventStore(self.database)
        self.notifications: list[Change] = []
        hub = Mock()
        hub.publish.side_effect = self.notifications.extend
        self.catalog.observe = lambda connection: observe_chat(connection, hub, shared=False)
        self.events.observe = self.catalog.observe
        self.attention = AttentionStore(self.catalog)

    def test_completed_summary_is_scoped_to_the_requested_session_and_logical_turn(self):
        self.emit(PRODUCT_EVENT_USER_MESSAGE, "bound", client_turn_id="scheduled-run")
        self.emit(PRODUCT_EVENT_MESSAGE_DELTA, "answer", delta="Three papers found.")
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "done")
        self.emit(PRODUCT_EVENT_MESSAGE_DELTA, "follow-up", turn="later", delta="Another answer.")
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "later-done", turn="later")
        self.attention.read(OWNER, through_revision=self.attention.snapshot(OWNER)["revision"])
        requested = {"scheduled-run": SESSION_ID, "unknown": SESSION_ID, "later": "other-session"}
        self.assertEqual(
            self.attention.completed_turn_summaries(OWNER, requested),
            {"scheduled-run": "Three papers found."},
        )
        self.assertEqual(
            self.attention.completed_turn_summaries(SessionPrincipal("other"), requested), {}
        )

    def test_notifications_follow_final_commit_and_skip_text_deltas(self) -> None:
        self.emit(PRODUCT_EVENT_MESSAGE_DELTA, "text", delta="message", role="assistant")
        self.assertEqual(self.notifications, [])
        with self.assertRaises(RuntimeError):
            with self.events.transaction() as connection:
                self.events.append(
                    session_id=SESSION_ID,
                    runtime_id=RUNTIME_ID,
                    vendor_thread_id=VENDOR_THREAD_ID,
                    vendor_turn_id="turn",
                    vendor_item_id=None,
                    kind=PRODUCT_EVENT_TURN_COMPLETED,
                    payload={},
                    idempotency_key="rolled-back",
                    connection=connection,
                )
                self.assertEqual(self.notifications, [])
                raise RuntimeError("rollback")
        self.assertEqual(self.notifications, [])
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "done")
        self.assertTrue(any(change.topic is ChangeTopic.ATTENTION for change in self.notifications))
        self.assertTrue(any(change.topic is ChangeTopic.SESSIONS for change in self.notifications))

    def test_status_reads_pending_interactions_without_opening_runtime(self) -> None:
        self.record_request("pending")
        runtime = Mock()
        service = SessionService(
            self.database.parent,
            {},
            activities=Activities(),
            access=self.catalog,
            events=self.events,
            runtime=runtime,
            workspaces=Mock(),
            artifacts=SessionArtifactStore(self.database),
            settings=Mock(),
            credentials=Mock(),
            logger=Mock(),
        )
        service._list_row = Mock(
            return_value={"session_id": SESSION_ID, "running": False, "last_seq": 99}
        )
        before = self.catalog.get(SESSION_ID).last_product_seq
        status = service.status([SESSION_ID], OWNER, {})["sessions"][0]
        self.assertEqual(status["summary_seq"], before)
        self.assertEqual(status["pending_hil"][0]["request_id"], "pending")
        self.assertNotIn("last_seq", status)
        self.catalog.resolve_hil("pending", {"approved": True})
        self.assertEqual(service.status([SESSION_ID], OWNER, {})["sessions"][0]["pending_hil"], [])
        self.assertEqual(runtime.mock_calls, [])

    def emit(
        self, kind: str, key: str, turn: str = "turn-1", item: str | None = None, **payload: object
    ) -> None:
        self.events.append(
            session_id=SESSION_ID,
            runtime_id=RUNTIME_ID,
            vendor_thread_id=VENDOR_THREAD_ID,
            vendor_turn_id=turn,
            vendor_item_id=item,
            kind=kind,
            payload=dict(payload),
            idempotency_key=key,
        )

    def test_distinct_requests_and_rounds_are_counted_once(self) -> None:
        self.emit(PRODUCT_EVENT_HIL_REQUESTED, "request-1", request_id="one")
        self.emit(PRODUCT_EVENT_HIL_REQUESTED, "request-1", request_id="one")
        self.emit(PRODUCT_EVENT_HIL_REQUESTED, "request-2", request_id="two")
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "done-1")
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "done-2", turn="turn-2")
        snapshot = self.attention.snapshot(OWNER)
        self.assertEqual(snapshot["unread_count"], 4)
        self.assertEqual(snapshot["by_session"], {SESSION_ID: 4})

    def test_independent_card_does_not_create_waiting_attention(self) -> None:
        self.emit(PRODUCT_EVENT_HIL_REQUESTED, "offer-1", request_id="offer", blocking=False)
        self.assertEqual(self.attention.snapshot(OWNER)["unread_count"], 0)
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "done-1")
        self.assertEqual(self.attention.snapshot(OWNER)["unread_count"], 1)

    def test_settled_request_snapshots_do_not_create_waiting_attention(self) -> None:
        before = self.attention.snapshot(OWNER)
        for state in (
            HilStatus.RESOLVED.value,
            HilStatus.EXPIRED.value,
            HilStatus.STALE.value,
            HIL_STATE_CANCELLED,
        ):
            with self.subTest(state=state):
                self.emit(
                    PRODUCT_EVENT_HIL_REQUESTED,
                    f"settled:{state}",
                    request_id=f"request:{state}",
                    state=state,
                    blocking=True,
                )
                self.assertEqual(self.attention.snapshot(OWNER), before)
        self.assertFalse(
            any(change.topic is ChangeTopic.ATTENTION for change in self.notifications)
        )

    def test_resolution_withdraws_only_matching_waiting_attention(self) -> None:
        self.record_request("one")
        self.record_request("two")
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "done")
        self.emit(PRODUCT_EVENT_TURN_FAILED, "failed", turn="failed-turn")
        before = self.attention.snapshot(OWNER)
        reminder = next(item for item in before["items"] if item["request_id"] == "one")
        self.catalog.resolve_hil("one", {"approved": True})
        self.notifications.clear()
        self.emit(PRODUCT_EVENT_HIL_RESOLVED, "resolved", request_id="one")
        after = self.attention.snapshot(OWNER)
        self.assertEqual(after["unread_count"], 3)
        self.assertGreater(after["revision"], before["revision"])
        self.assertIsNone(self.attention.get(OWNER, reminder["id"]))
        self.assertEqual(self.catalog.hil("one").status, HilStatus.RESOLVED)
        self.assertEqual(self.catalog.hil("one").decision, {"approved": True})
        self.assertIsNotNone(self.events.latest_kind(SESSION_ID, PRODUCT_EVENT_HIL_REQUESTED))
        self.assertIsNotNone(self.events.latest_kind(SESSION_ID, PRODUCT_EVENT_HIL_RESOLVED))
        self.assertTrue(any(change.topic is ChangeTopic.ATTENTION for change in self.notifications))
        self.notifications.clear()
        self.emit(PRODUCT_EVENT_HIL_RESOLVED, "resolved", request_id="one")
        self.emit(PRODUCT_EVENT_HIL_RESOLVED, "resolved-again", request_id="one")
        self.emit(
            PRODUCT_EVENT_HIL_REQUESTED,
            "one",
            request_id="one",
            questions=[{"question": "Confirm scope"}],
        )
        self.emit(PRODUCT_EVENT_HIL_REQUESTED, "late-request", request_id="one")
        self.assertEqual(self.attention.snapshot(OWNER), after)
        self.assertFalse(
            any(change.topic is ChangeTopic.ATTENTION for change in self.notifications)
        )

    def test_catalog_settlement_prevents_a_late_pending_reminder(self) -> None:
        self.catalog.record_hil(
            product_request_id="automatic",
            session_id=SESSION_ID,
            vendor_request_id="automatic",
            vendor_turn_id="turn-1",
            vendor_item_id="question",
            method="request_user_input",
            payload={},
        )
        self.catalog.resolve_hil("automatic", {"approved": True})
        self.emit(
            PRODUCT_EVENT_HIL_REQUESTED,
            "automatic-request",
            request_id="automatic",
            state=HilStatus.PENDING.value,
        )
        self.assertEqual(self.attention.snapshot(OWNER)["unread_count"], 0)

    def test_withdrawal_is_session_scoped_and_keeps_unknown_requests(self) -> None:
        other_session = "other-session"
        register_session(self.database, other_session)
        self.record_request("one")
        self.emit(
            PRODUCT_EVENT_HIL_REQUESTED,
            "unknown-request",
            request_id="unknown",
            state=HilStatus.UNKNOWN.value,
        )
        before = self.attention.snapshot(OWNER)
        self.events.append(
            session_id=other_session,
            runtime_id=RUNTIME_ID,
            vendor_thread_id=f"thread:{other_session}",
            vendor_turn_id="turn-1",
            vendor_item_id=None,
            kind=PRODUCT_EVENT_HIL_RESOLVED,
            payload={"request_id": "one"},
            idempotency_key="other-resolution",
        )
        self.emit(PRODUCT_EVENT_HIL_RESOLVED, "missing-request")
        self.assertEqual(self.attention.snapshot(OWNER), before)

    def test_withdrawal_rolls_back_with_event_and_notification(self) -> None:
        self.record_request("one")
        before = self.attention.snapshot(OWNER)
        self.notifications.clear()
        with self.assertRaisesRegex(RuntimeError, "rollback"):
            with self.events.transaction() as connection:
                self.events.append(
                    session_id=SESSION_ID,
                    runtime_id=RUNTIME_ID,
                    vendor_thread_id=VENDOR_THREAD_ID,
                    vendor_turn_id="turn-1",
                    vendor_item_id=None,
                    kind=PRODUCT_EVENT_HIL_RESOLVED,
                    payload={"request_id": "one"},
                    idempotency_key="withdraw-rollback",
                    connection=connection,
                )
                count = connection.execute(
                    "SELECT COUNT(*) FROM session_attention WHERE session_id=?", (SESSION_ID,)
                ).fetchone()[0]
                self.assertEqual(count, 0)
                self.assertEqual(self.notifications, [])
                raise RuntimeError("rollback")
        self.assertEqual(self.attention.snapshot(OWNER), before)
        self.assertEqual(self.notifications, [])

    def test_reopening_does_not_repair_historical_unread_reminders(self) -> None:
        self.record_request("historic")
        self.catalog.resolve_hil("historic", {"approved": True})
        before = self.attention.snapshot(OWNER)
        ProductEventStore(self.database)
        reopened = AttentionStore(self.catalog)
        self.assertEqual(before["unread_count"], 1)
        self.assertEqual(reopened.snapshot(OWNER), before)

    def test_automatic_interactions_never_leave_waiting_attention(self) -> None:
        async def scenario(immediate: bool) -> None:
            counts = []
            request_id = f"automatic:{immediate}"
            decision = {"answers": {request_id: "approved"}}

            async def publish(kind, data, *, turn_id="", item_id="", idempotency_key=""):
                event = self.events.append(
                    session_id=SESSION_ID,
                    runtime_id=RUNTIME_ID,
                    vendor_thread_id=VENDOR_THREAD_ID,
                    vendor_turn_id=turn_id,
                    vendor_item_id=item_id or None,
                    kind=kind,
                    payload=data,
                    idempotency_key=idempotency_key,
                )
                counts.append(self.attention.snapshot(OWNER)["unread_count"])
                return event

            interactions = SessionInteractions(SESSION_ID, self.catalog, publish)
            result = await asyncio.wait_for(
                interactions.request_product_input(
                    {"id": request_id, "question": "Approve?", "options": []},
                    turn_id="turn-1",
                    automatic_decision=lambda: decision if immediate or counts else None,
                ),
                AUTOMATIC_WAIT_TIMEOUT_SECONDS,
            )
            self.assertEqual(result, decision)
            self.assertEqual(counts, [0] if immediate else [1, 0])
            self.assertEqual(self.catalog.hil(request_id).status, HilStatus.RESOLVED)

        for immediate in (True, False):
            with self.subTest(immediate=immediate):
                asyncio.run(scenario(immediate))

    def test_resolved_product_interactions_withdraw_waiting_attention(self) -> None:
        async def scenario() -> None:
            counts = []
            request_id = "resolved-product-request"
            decision = {"answers": {request_id: "approved"}}
            requested = asyncio.Event()

            async def publish(kind, data, *, turn_id="", item_id="", idempotency_key=""):
                event = self.events.append(
                    session_id=SESSION_ID,
                    runtime_id=RUNTIME_ID,
                    vendor_thread_id=VENDOR_THREAD_ID,
                    vendor_turn_id=turn_id,
                    vendor_item_id=item_id or None,
                    kind=kind,
                    payload=data,
                    idempotency_key=idempotency_key,
                )
                counts.append(self.attention.snapshot(OWNER)["unread_count"])
                if kind == PRODUCT_EVENT_HIL_REQUESTED:
                    requested.set()
                return event

            interactions = SessionInteractions(SESSION_ID, self.catalog, publish)
            request = asyncio.create_task(
                interactions.request_product_input(
                    {"id": request_id, "question": "Approve?", "options": []},
                    turn_id="turn-1",
                )
            )
            try:
                async with asyncio.timeout(AUTOMATIC_WAIT_TIMEOUT_SECONDS):
                    await requested.wait()
                    await interactions.resolve(None, request_id, decision, active_turn_id="turn-1")
                    result = await request
            finally:
                if not request.done():
                    request.cancel()
                await asyncio.gather(request, return_exceptions=True)
            self.assertEqual(result, decision)
            self.assertEqual(counts, [1, 0])
            self.assertEqual(self.catalog.hil(request_id).status, HilStatus.RESOLVED)

        asyncio.run(scenario())

    def test_read_all_preserves_concurrent_new_reminders_and_survives_reopen(self) -> None:
        self.emit(PRODUCT_EVENT_HIL_REQUESTED, "request-1", request_id="one")
        snapshot = self.attention.snapshot(OWNER)
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "done-1")
        self.attention.read(OWNER, through_revision=snapshot["revision"])
        reopened = AttentionStore(self.catalog).snapshot(OWNER)
        self.assertEqual(reopened["unread_count"], 1)
        self.emit(PRODUCT_EVENT_HIL_REQUESTED, "request-1", request_id="one")
        self.assertEqual(self.attention.snapshot(OWNER)["unread_count"], 1)

    def test_waiting_summaries_use_specific_browser_and_permission_content(self) -> None:
        cases = (
            (
                {"intent": "Search local browser history", "title": "Approval"},
                "Search local browser history",
            ),
            (
                {"body": "Read research files token=secret", "title": "Permission request"},
                "Read research files [redacted]",
            ),
            (
                {
                    "body": "Confirm data source",
                    "method": "mcpServer/elicitation/request",
                    "title": "Input",
                },
                "Confirm data source",
            ),
            (
                {
                    "body": "item/fileChange/requestApproval",
                    "method": "item/fileChange/requestApproval",
                    "path": "/research/report.md",
                    "title": "Permission",
                },
                "/research/report.md",
            ),
            ({"prompt": "Choose the candidate papers"}, "Choose the candidate papers"),
        )
        for index, (payload, expected) in enumerate(cases):
            with self.subTest(payload=payload):
                self.emit(
                    PRODUCT_EVENT_HIL_REQUESTED,
                    f"summary-{index}",
                    request_id=f"summary-{index}",
                    **payload,
                )
                self.assertEqual(self.attention.snapshot(OWNER)["items"][-1]["body"], expected)

    def test_only_definitive_failures_and_completed_rounds_create_terminal_items(self) -> None:
        self.emit(PRODUCT_EVENT_TURN_UNKNOWN, "unknown")
        self.emit(PRODUCT_EVENT_TURN_INTERRUPTED, "interrupt", turn="turn-2")
        self.assertEqual(self.attention.snapshot(OWNER)["unread_count"], 0)
        self.emit(
            PRODUCT_EVENT_TURN_FAILED, "failure", message="Service unavailable", retryable=True
        )
        self.emit(
            PRODUCT_EVENT_TURN_FAILED,
            "failure-replay",
            message="Service unavailable",
            retryable=True,
        )
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "contradictory-terminal")
        snapshot = self.attention.snapshot(OWNER)
        self.assertEqual(snapshot["unread_count"], 1)
        self.assertEqual(snapshot["items"][0]["kind"], "failed")
        self.assertEqual(snapshot["items"][0]["body"], "Service unavailable")

    def test_recovery_blockage_does_not_consume_later_completion_slot(self) -> None:
        self.emit(PRODUCT_EVENT_SESSION_STATE, "ordinary-failed", state="failed")
        self.assertEqual(self.attention.snapshot(OWNER)["unread_count"], 0)
        payload = {
            "state": "failed",
            "recovery_blocked": True,
            "recovery_pending": True,
            "incident_id": "incident",
            "reason": "Recovery unavailable",
        }
        self.emit(PRODUCT_EVENT_SESSION_STATE, "blocked", **payload)
        self.emit(PRODUCT_EVENT_SESSION_STATE, "blocked-replay", **payload)
        reminder = self.attention.snapshot(OWNER)["items"][0]
        self.assertEqual(reminder["anchor_kind"], "recovery")
        self.assertEqual(reminder["incident_id"], "incident")
        self.assertEqual(reminder["source_seq"], 2)
        self.assertEqual(
            self.events.recovery_snapshot(SESSION_ID, "turn-1"),
            {"recovery_incident_id": "incident", "recovery_source_seq": 3},
        )
        sessions = Mock(spec=SessionService)
        sessions.navigation.return_value = ({"session_id": SESSION_ID}, 200)
        service = AttentionService(self.attention, self.catalog, self.events, sessions)
        self.assertEqual(service.navigation(reminder["id"], OWNER)[0]["focus"]["kind"], "recovery")
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "recovered")
        self.assertEqual(service.navigation(reminder["id"], OWNER)[0]["focus"]["kind"], "completed")
        snapshot = self.attention.snapshot(OWNER)
        self.assertEqual([item["kind"] for item in snapshot["items"]], ["failed", "completed"])
        self.assertEqual(snapshot["items"][0]["body"], "Recovery unavailable")

    def test_detached_history_returns_only_recovery_card_watermark(self) -> None:
        self.emit(
            PRODUCT_EVENT_SESSION_STATE,
            "blocked",
            state="failed",
            recovery_blocked=True,
            recovery_pending=True,
            incident_id="recovery-incident",
        )
        event = RuntimeEvent(
            schema_version=1,
            event_id="settlement",
            runtime_id=RUNTIME_ID,
            product_session_id=SESSION_ID,
            native_session_id=VENDOR_THREAD_ID,
            process_generation=1,
            sequence=1,
            kind=RuntimeEventKind.TURN_COMPLETED,
            delivery=DeliveryClass.MUST_PERSIST,
            observed_at="fixture",
            native_turn_id="turn-1",
            correlation_id="client-turn",
            payload={"status": "completed"},
        )
        self.catalog.record_turn_settlement(SESSION_ID, "client-turn", event)
        self.catalog.mark_turn_recovery_blocked(SESSION_ID, True)
        service = SessionService(
            self.database.parent,
            {},
            activities=Activities(),
            access=self.catalog,
            events=self.events,
            runtime=Mock(),
            workspaces=Mock(),
            artifacts=SessionArtifactStore(self.database),
            settings=Mock(),
            credentials=Mock(),
            logger=Mock(),
        )
        history = service.history(SESSION_ID)
        self.assertTrue(history["recovery_blocked"])
        self.assertEqual(history["recovery_incident_id"], "recovery-incident")
        self.assertEqual(history["recovery_source_seq"], 1)
        self.assertNotIn("last_seq", history)

    def test_completed_summary_and_anchor_read_committed_message_blocks(self) -> None:
        self.emit(PRODUCT_EVENT_MESSAGE_DELTA, "message-1", item="answer", delta="Old draft")
        self.emit(
            PRODUCT_EVENT_MESSAGE_DELTA,
            "message-2",
            item="answer",
            delta="Final result",
            phase="final_answer",
        )
        self.emit(
            PRODUCT_EVENT_MESSAGE_DELTA,
            "commentary",
            item="commentary",
            delta="Not final",
            phase="commentary",
        )
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "done-1")
        reminder = self.attention.snapshot(OWNER)["items"][0]
        self.assertEqual(reminder["body"], "Final result")
        self.assertEqual(reminder["item_id"], "answer")

    def test_terminal_identity_uses_product_round_across_native_binding(self) -> None:
        self.emit(
            PRODUCT_EVENT_USER_MESSAGE,
            "bound-a",
            turn="native-a",
            client_turn_id="round",
            binding="bound",
            text="Hello",
        )
        self.emit(PRODUCT_EVENT_TURN_FAILED, "failed-a", turn="native-a")
        self.emit(
            PRODUCT_EVENT_USER_MESSAGE,
            "bound-b",
            turn="native-b",
            client_turn_id="round",
            binding="bound",
            text="Hello",
        )
        self.emit(PRODUCT_EVENT_TURN_FAILED, "failed-b", turn="native-b")
        self.assertEqual(self.attention.snapshot(OWNER)["unread_count"], 1)

    def test_event_transaction_rollback_does_not_publish_reminder(self) -> None:
        with self.assertRaisesRegex(RuntimeError, "rollback"):
            with self.events.transaction() as connection:
                self.events.append(
                    session_id=SESSION_ID,
                    runtime_id=RUNTIME_ID,
                    vendor_thread_id=VENDOR_THREAD_ID,
                    vendor_turn_id="turn",
                    vendor_item_id=None,
                    kind=PRODUCT_EVENT_TURN_COMPLETED,
                    payload={},
                    idempotency_key="rollback",
                    connection=connection,
                )
                raise RuntimeError("rollback")
        self.assertEqual(self.attention.snapshot(OWNER)["unread_count"], 0)

    def test_epoch_scope_and_explicit_item_acknowledgement(self) -> None:
        self.emit(PRODUCT_EVENT_HIL_REQUESTED, "request", request_id="one")
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "done")
        snapshot = self.attention.snapshot(OWNER)
        self.assertNotEqual(
            snapshot["epoch"], self.attention.snapshot(SessionPrincipal("stranger"))["epoch"]
        )
        with self.assertRaisesRegex(ValueError, "epoch changed"):
            self.attention.read(OWNER, through_revision=snapshot["revision"], epoch="stale")
        self.attention.read(
            OWNER,
            through_revision=snapshot["revision"],
            epoch=snapshot["epoch"],
            ids=(snapshot["items"][0]["id"],),
        )
        self.assertEqual(self.attention.snapshot(OWNER)["unread_count"], 1)
        shared = AttentionStore(SessionCatalogStore(self.database, shared_ownership=True))
        self.assertEqual(
            shared.snapshot(OWNER)["epoch"], shared.snapshot(SessionPrincipal("stranger"))["epoch"]
        )

    def test_read_all_preserves_hil_business_state_and_deletion_cascades_reminders(self) -> None:
        self.record_request("one")
        self.emit(PRODUCT_EVENT_TURN_FAILED, "failed")
        snapshot = self.attention.snapshot(OWNER)
        self.attention.read(OWNER, through_revision=snapshot["revision"])
        self.assertEqual(self.catalog.hil("one").status, HilStatus.PENDING)
        self.assertEqual(self.attention.snapshot(OWNER)["unread_count"], 0)
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "next", turn="next")
        self.catalog.release(SESSION_ID, OWNER)
        self.assertEqual(self.attention.snapshot(OWNER)["unread_count"], 0)
        self.assertIsNone(self.attention.get(OWNER, snapshot["items"][0]["id"]))

    def test_concurrent_append_and_read_all_retains_new_reminder(self) -> None:
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "done")
        snapshot = self.attention.snapshot(OWNER)
        with ThreadPoolExecutor(max_workers=2) as executor:
            append = executor.submit(self.emit, PRODUCT_EVENT_TURN_COMPLETED, "next", "next")
            read = executor.submit(
                self.attention.read, OWNER, through_revision=snapshot["revision"]
            )
            append.result()
            read.result()
        self.assertEqual(self.attention.snapshot(OWNER)["unread_count"], 1)

    def test_initialization_never_backfills_old_events(self) -> None:
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "historic")
        with sqlite3.connect(self.database) as connection:
            connection.execute("DROP TABLE session_attention")
            connection.execute("DROP TABLE session_attention_clock")
        ProductEventStore(self.database)
        self.assertEqual(self.attention.snapshot(OWNER)["unread_count"], 0)

    def test_layout_inspection_does_not_replace_clock_row_validation(self) -> None:
        for mutation in (
            "DELETE FROM session_attention_clock",
            "UPDATE session_attention_clock SET epoch=''",
            "UPDATE session_attention_clock SET revision=-1",
        ):
            with self.subTest(mutation=mutation):
                with sqlite3.connect(self.database) as connection:
                    connection.row_factory = sqlite3.Row
                    original = tuple(connection.execute("SELECT * FROM session_attention_clock"))
                    connection.execute(mutation)
                    connection.commit()
                    before = tuple(connection.iterdump())
                    self.assertFalse(ProductEventStore.inspect_connection(connection).needs_write)
                    with self.assertRaisesRegex(RuntimeError, "invalid attention clock"):
                        ProductEventStore.inspect_rows(connection, database=self.database)
                    with self.assertRaisesRegex(RuntimeError, "invalid attention clock"):
                        ProductEventStore.initialize_schema(connection)
                    with self.assertRaisesRegex(RuntimeError, "invalid attention clock"):
                        ProductEventStore(self.database)
                    self.assertEqual(tuple(connection.iterdump()), before)
                    connection.execute("DELETE FROM session_attention_clock")
                    connection.executemany(
                        "INSERT INTO session_attention_clock VALUES (?,?,?)", original
                    )

    def record_request(self, identity: str) -> None:
        self.catalog.record_hil(
            product_request_id=identity,
            session_id=SESSION_ID,
            vendor_request_id=identity,
            vendor_turn_id="turn-1",
            vendor_item_id="question",
            method="request_user_input",
            payload={"questions": [{"question": "Confirm scope"}]},
        )
        self.emit(
            PRODUCT_EVENT_HIL_REQUESTED,
            identity,
            request_id=identity,
            questions=[{"question": "Confirm scope"}],
        )

    def test_routes_and_navigation_resolve_current_state_without_actions(self) -> None:
        sessions = Mock(spec=SessionService)
        sessions.navigation.return_value = ({"session_id": SESSION_ID, "project_path": None}, 200)
        service = AttentionService(self.attention, self.catalog, self.events, sessions)
        app = FastAPI()

        @app.middleware("http")
        async def identity(request: Request, call_next):
            request.state.user_id = request.headers.get("test-owner", OWNER.user_id)
            return await call_next(request)

        mount_attention_routes(app, service)
        self.record_request("one")
        with TestClient(app) as client:
            snapshot = client.get("/api/serve/attention").json()
            reminder = snapshot["items"][0]
            navigation = f"/api/serve/attention/{reminder['id']}/navigation"
            self.assertEqual(client.get(navigation).json()["focus"]["request_id"], "one")
            self.assertEqual(
                client.get(navigation, headers={"test-owner": "stranger"}).status_code, 404
            )
            self.assertEqual(
                client.post(
                    "/api/serve/attention/read-all",
                    json={"epoch": "wrong", "through_revision": snapshot["revision"]},
                ).status_code,
                409,
            )
            self.catalog.resolve_hil("one", {"approved": True})
            self.record_request("two")
            self.assertEqual(client.get(navigation).json()["focus"]["request_id"], "two")
            self.catalog.resolve_hil("two", {"approved": True})
            self.emit(
                PRODUCT_EVENT_MESSAGE_DELTA, "partial", item="partial", delta="Partial output"
            )
            self.emit(PRODUCT_EVENT_TURN_FAILED, "failed", message="Unavailable")
            focus = client.get(navigation).json()["focus"]
            self.assertEqual(
                focus,
                {
                    "kind": "failed",
                    "incident_id": None,
                    "request_id": None,
                    "turn_id": "turn-1",
                    "item_id": None,
                },
            )
            self.emit(PRODUCT_EVENT_SESSION_STATE, "resumed", turn="", state="idle")
            self.emit(
                PRODUCT_EVENT_USER_MESSAGE,
                "cancelled",
                turn="",
                client_turn_id="cancelled",
                binding="cancelled",
                text="Cancelled queue",
            )
            self.assertEqual(client.get(navigation).json()["focus"], focus)
            self.emit(
                PRODUCT_EVENT_SESSION_STATE,
                "retry",
                turn="turn-2",
                active_turn_id="turn-2",
                state="running",
            )
            focus = client.get(navigation).json()["focus"]
            self.assertEqual(focus["kind"], "progress")
            self.assertEqual(focus["turn_id"], "turn-2")
            self.assertEqual(
                client.post(
                    "/api/serve/attention/read",
                    json={
                        "epoch": snapshot["epoch"],
                        "through_revision": snapshot["revision"],
                        "ids": [reminder["id"]],
                    },
                ).status_code,
                200,
            )
            latest = client.get("/api/serve/attention").json()
            self.assertEqual(latest["unread_count"], 2)
            cleared = client.post(
                "/api/serve/attention/read-all",
                json={"epoch": latest["epoch"], "through_revision": latest["revision"]},
            ).json()
            self.assertEqual(cleared["unread_count"], 0)
            self.assertEqual(client.get(navigation).status_code, 200)
            self.assertEqual(client.get("/api/serve/attention/missing/navigation").status_code, 404)
        sessions.open.assert_not_called()

    def test_ownership_filters_counts_and_read_all(self) -> None:
        self.emit(PRODUCT_EVENT_TURN_COMPLETED, "done-1")
        stranger = SessionPrincipal("another-owner")
        self.assertEqual(self.attention.snapshot(stranger)["unread_count"], 0)
        self.attention.read(stranger, through_revision=self.attention.snapshot(OWNER)["revision"])
        self.assertEqual(self.attention.snapshot(OWNER)["unread_count"], 1)


if __name__ == "__main__":
    unittest.main()
