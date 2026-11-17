"""Project product-owned visible conversation messages into an extraction snapshot."""

from __future__ import annotations

from collections import Counter
from typing import Any

from service.memory.domain.model import fingerprint
from service.memory.service.clarifications import clarification_messages

VISIBLE_PHASES = {None, "", "commentary", "final_answer"}
COMPLETED = "completed"


def conversation_snapshot(session_id: str, history: dict[str, Any], activity: list[dict]) -> dict:
    if history.get("recovery_pending") or history.get("recovery_blocked"):
        raise ValueError("memory_session_busy")
    outcomes = {str(row["turn_id"]): row.get("outcome") for row in activity}
    messages = []
    visible_rows = []
    occurrences: Counter = Counter()
    seen = set()
    for row in history.get("turns", []):
        role, phase = row.get("role"), row.get("phase")
        if role not in ("user", "assistant") or phase not in VISIBLE_PHASES:
            continue
        if (
            row.get("kind") in ("tool", "reasoning", "system", "developer")
            or row.get("status") == "cancelled"
            or row.get("cancelled")
        ):
            continue
        text = row.get("text")
        if not isinstance(text, str) or not text.strip():
            continue
        turn = str(row.get("turn_id") or "")
        # Keep a user's submitted request even if the assistant later failed. Never
        # promote a partial assistant response into a completed result.
        if role == "assistant" and outcomes.get(turn) != COMPLETED:
            continue
        item = str(row.get("item_id") or "")
        key = (turn, role, phase)
        occurrences[key] += 1
        identity = [session_id, turn, item or [role, phase, occurrences[key]]]
        message_id = "msg_" + fingerprint(identity)
        if message_id in seen:
            continue
        seen.add(message_id)
        visible_rows.append(row)
        messages.append(
            {
                "id": message_id,
                "origin_id": message_id,
                "role": role,
                "text": text,
                "time": row.get("time") or None,
            }
        )
    if not messages:
        raise ValueError("memory_history_empty")
    events = history.get("activity_events")
    insertions: dict[int, list[dict]] = {}
    for position, message in clarification_messages(
        session_id, events if isinstance(events, list) else [], visible_rows
    ):
        insertions.setdefault(position, []).append(message)
    combined = []
    for position, message in enumerate(messages):
        combined.extend(insertions.get(position, []))
        combined.append(message)
    combined.extend(insertions.get(len(messages), []))
    return {
        "id": "session_" + session_id,
        "messages": combined,
    }
