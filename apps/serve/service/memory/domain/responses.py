"""Owner-minted clarification origins and the limited response-target input view."""

from copy import deepcopy

from service.memory.domain.model import fingerprint, keys, require, string

ORIGIN = "clarification_origin"
KIND = "submitted-clarification-v1"
TARGETS = "response_targets"
IDENTITY_FIELDS = ("session_id", "turn_id", "request_id", "question_id")
SIDES = {"question": "assistant", "answer": "user"}


def origin(session_id, turn_id, request_id, question_id, side):
    require(side in SIDES, "clarification_side")
    values = (session_id, turn_id, request_id, question_id)
    for value in values:
        string(value, "clarification_identity")
    return {"kind": KIND, **dict(zip(IDENTITY_FIELDS, values)), "side": side}


def identifier(metadata):
    side = metadata["side"]
    stem = fingerprint(
        [
            metadata["session_id"],
            "clarification",
            metadata["turn_id"],
            metadata["request_id"],
            metadata["question_id"],
        ]
    )
    return "msg_" + stem + ("_q" if side == "question" else "_a")


def view(messages):
    """Admit only origin-bound answered questions; never infer pairing from text or IDs."""
    pairs = {}
    seen = set()
    for position, message in enumerate(messages):
        require(message["id"] not in seen, "clarification_duplicate_source")
        seen.add(message["id"])
        if ORIGIN not in message:
            continue
        meta = message[ORIGIN]
        keys(meta, {"kind", "side", *IDENTITY_FIELDS}, "clarification_origin_schema")
        require(meta["kind"] == KIND and meta["side"] in SIDES, "clarification_origin_kind")
        for field in IDENTITY_FIELDS:
            string(meta[field], "clarification_identity")
        require(
            message["id"] == identifier(meta)
            and message.get("origin_id") == message["id"]
            and message["role"] == SIDES[meta["side"]],
            "clarification_origin_binding",
        )
        key = tuple(meta[field] for field in IDENTITY_FIELDS)
        pair = pairs.setdefault(key, {})
        require(meta["side"] not in pair, "clarification_duplicate_side")
        pair[meta["side"]] = (position, message)
    targets = []
    questions = set()
    for pair in pairs.values():
        if "answer" not in pair:
            continue
        require("question" in pair, "clarification_answer_without_question")
        qpos, question = pair["question"]
        apos, answer = pair["answer"]
        require(qpos < apos, "clarification_answer_order")
        string(question["text"], "clarification_question_empty")
        string(answer["text"], "clarification_answer_empty")
        questions.add(question["id"])
        targets.append(
            (
                apos,
                {"answer_source_id": answer["id"], "question_source_id": question["id"]},
            )
        )
    selected = [deepcopy(m) for m in messages if m["role"] == "user" or m["id"] in questions]
    return selected, [target for _, target in sorted(targets)]


def include_clarification_sources(fact, refs, identifier, targets, diagnostics):
    questions = {target["answer_source_id"]: target["question_source_id"] for target in targets}
    primary = {e["source_id"] for e in fact["primary_evidence"]}
    original_refs = list(refs)
    for answer in (e["source_id"] for e in fact["primary_evidence"]):
        if answer in questions and questions[answer] not in refs:
            question = questions[answer]
            diagnostics.append(
                {
                    "fact": identifier,
                    "error": "clarification_primary_question_added_from_owner",
                    "source_id": answer,
                    "question_source_id": question,
                }
            )
            refs.append(question)
    for target in targets:
        if (
            target["question_source_id"] in original_refs
            and target["answer_source_id"] not in primary
        ):
            diagnostics.append(
                {
                    "fact": identifier,
                    "error": "clarification_context_without_primary_answer",
                    "source_id": target["question_source_id"],
                    "paired_answer_source_id": target["answer_source_id"],
                }
            )
