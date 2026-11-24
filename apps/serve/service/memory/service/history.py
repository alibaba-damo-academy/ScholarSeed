"""Project product-owned visible conversation messages into an extraction snapshot."""

from __future__ import annotations

from collections import Counter
from datetime import UTC, datetime
from math import isfinite
from typing import Any

from service.memory.domain.model import fingerprint
from service.memory.service.clarifications import clarification_messages

VISIBLE_PHASES = {None, "", "commentary", "final_answer"}
COMPLETED = "completed"


def conversation_snapshot(session_id: str, history: dict[str, Any], activity: list[dict]) -> dict:
    if history.get("recovery_pending") or history.get("recovery_blocked"):
        raise ValueError("memory_session_busy")
    outcomes = {str(row["turn_id"]): row.get("outcome") for row in activity}
    events = history.get("activity_events")
    events = events if isinstance(events, list) else []
    assistant_times = {}
    for event in events:
        if event.get("type") != "message_delta" or not (event.get("data") or {}).get("delta"):
            continue
        if event.get("session_id", session_id) != session_id:
            continue
        turn, item, timestamp = event.get("turn_id"), event.get("item_id"), event.get("ts")
        if turn and item and type(timestamp) in (int, float) and isfinite(timestamp):
            key = (str(turn), str(item))
            assistant_times[key] = max(timestamp, assistant_times.get(key, timestamp))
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
        source_time = row.get("time") or None
        if role == "assistant" and source_time is None:
            timestamp = assistant_times.get((turn, item))
            if timestamp is not None:
                # Date the actual message's last text chunk, not the turn or memory job.
                source_time = datetime.fromtimestamp(timestamp, UTC).isoformat()
        messages.append(
            {
                "id": message_id,
                "origin_id": message_id,
                "role": role,
                "text": text,
                "time": source_time,
            }
        )
    if not messages:
        raise ValueError("memory_history_empty")
    insertions: dict[int, list[dict]] = {}
    for position, message in clarification_messages(session_id, events, visible_rows):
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
