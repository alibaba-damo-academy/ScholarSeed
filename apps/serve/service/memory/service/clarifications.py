"""Place submitted clarification exchanges among the product's visible messages."""

from collections import defaultdict
from datetime import datetime, timezone

from service.assistant.service.authorization import FULLTEXT_AUTHORIZATION_POLICIES
from service.memory.domain.model import fingerprint
from service.memory.domain.responses import ORIGIN, origin

FULLTEXT_QUESTION_PREFIXES = tuple(
    policy.question_prefix for policy in FULLTEXT_AUTHORIZATION_POLICIES
)


def _position(indexes, rows, anchors, turn, seq):
    for index in indexes:
        row = rows[index]
        if row.get("role") != "assistant":
            continue
        anchor = anchors.get((turn, row.get("item_id")))
        if (anchor is not None and anchor > seq) or (
            anchor is None and row.get("phase") == "final_answer"
        ):
            return index
    return indexes[-1] + 1


def clarification_messages(session_id, events, rows):
    """Yield insertion indexes in transcript order, using the product's event sequence."""
    turns = defaultdict(list)
    for index, row in enumerate(rows):
        turns[str(row.get("turn_id") or "")].append(index)
    anchors = {}
    cards = []
    timeline_kinds = {"message_delta", "message_completed", "hil_requested", "hil_resolved"}
    relevant = (
        event
        for event in events
        if isinstance(event, dict)
        and event.get("type") in timeline_kinds
        and type(event.get("seq")) is int
    )
    for event in sorted(relevant, key=lambda event: event["seq"]):
        turn, item = event.get("turn_id"), event.get("item_id")
        if turn not in turns:
            continue
        kind = event.get("type")
        if kind in ("message_delta", "message_completed") and item:
            anchors.setdefault((turn, item), event["seq"])
        elif kind in ("hil_requested", "hil_resolved"):
            cards.append(event)

    questions = {}
    emitted = set()
    for event in cards:
        data = event.get("data") or {}
        turn, request = event["turn_id"], data.get("request_id")
        if not request or data.get("kind") not in ("user_input", "question"):
            continue
        key = (turn, request)
        asked = event["type"] == "hil_requested"
        if asked:
            questions[key] = [
                (q["id"], q["question"])
                for q in data.get("questions", [])
                if isinstance(q, dict)
                and isinstance(q.get("question"), str)
                and q["question"].strip()
                and isinstance(q.get("id"), str)
                and not q["id"].startswith(FULLTEXT_QUESTION_PREFIXES)
                and not q.get("isSecret")
                and not q.get("is_secret")
            ]
        elif data.get("state") != "resolved" or data.get("timed_out") or data.get("cancelled"):
            continue
        fields = questions.get(key, [])
        answers = data.get("answers") or {}
        role = "assistant" if asked else "user"
        position = _position(turns[turn], rows, anchors, turn, event["seq"])
        ts = event.get("ts")
        time = (
            datetime.fromtimestamp(ts, timezone.utc).isoformat()
            if isinstance(ts, (int, float))
            else None
        )
        for qid, question in fields:
            identity = (turn, request, qid, role)
            if identity in emitted:
                continue
            if asked:
                text = question
            else:
                value = answers.get(qid)
                if not isinstance(value, str) or not value.strip():
                    continue
                text = value
            emitted.add(identity)
            # The common stem pairs questions and answers without adding words to either speaker.
            stem = fingerprint([session_id, "clarification", turn, request, qid])
            message_id = f"msg_{stem}_{'q' if asked else 'a'}"
            yield (
                position,
                dict(
                    id=message_id,
                    origin_id=message_id,
                    role=role,
                    text=text,
                    time=time,
                    **{
                        ORIGIN: origin(
                            session_id, turn, request, qid, "question" if asked else "answer"
                        )
                    },
                ),
            )
