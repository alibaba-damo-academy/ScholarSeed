"""The single-pass user/assistant extraction contract, with role-bound source IDs."""

from copy import deepcopy

import jsonschema

from service.memory.domain import responses
from service.memory.domain.model import (
    DIMENSIONS,
    EXTRACTION_FORMAT,
    require,
    string,
    validate_extraction,
)

FORMAT = EXTRACTION_FORMAT
PROJECTION = "user-and-assistant-v3"
CONTEXT_POLICY = "complete-context-new-messages-v2"
BRANCH = "whole-conversation"
GROUPS = ("user", "assistant")


def _object(properties):
    return {
        "type": "object",
        "properties": properties,
        "required": list(properties),
        "additionalProperties": False,
    }


USER_FIELDS = {
    "id": {"type": "string"},
    "primary_evidence": {
        "type": "array",
        "minItems": 1,
        "items": {
            "type": "object",
            "properties": {"source_id": {"type": "string"}, "quote": {"type": "string"}},
            "required": ["source_id", "quote"],
            "additionalProperties": False,
        },
    },
    "context_source_ids": {"type": "array", "items": {"type": "string"}},
    "what": {
        "type": "string",
        "description": "A self-contained statement of what the user expressed. Identify the "
        "speaker, the person making any reported statement, and the actor of each "
        "action when established. Preserve the distinction between reporting, "
        "proposing, deciding and doing.",
    },
    "scope": {"type": ["string", "null"]},
    "temporal_expression": {
        "type": ["string", "null"],
        "description": "A necessary source-supported temporal expression; "
        "otherwise null. Message timestamps are provenance, not "
        "inferred event dates.",
    },
    "dimension": {
        "type": "string",
        "enum": list(DIMENSIONS),
    },
}

ASSISTANT_FIELDS = {
    "id": {"type": "string", "minLength": 1},
    "dimension": {"type": "string", "enum": ["research_arrangements_and_progress"]},
    "primary_evidence": {
        "type": "array",
        "minItems": 1,
        "items": {
            "type": "object",
            "properties": {
                "source_id": {
                    "type": "string",
                    "description": "Original assistant "
                    "message ID directly "
                    "reporting this "
                    "delivered artifact or "
                    "performed "
                    "operation/result.",
                },
                "quote": {
                    "type": "string",
                    "description": "Continuous original "
                    "assistant words "
                    "supporting the selected "
                    "work; not a generated "
                    "paraphrase.",
                },
            },
            "required": ["source_id", "quote"],
            "additionalProperties": False,
        },
    },
    "context_source_ids": {"type": "array", "items": {"type": "string"}},
    "scope": {
        "type": ["string", "null"],
        "description": "A concise independently identifiable task supported by this item's "
        "cited original messages; null if unknown. Identity only, without "
        "inferred state, reasons or outcome.",
    },
    "what": {
        "type": "string",
        "minLength": 1,
        "description": "A self-contained statement of what the assistant actually supplied, did "
        "or observed.",
    },
    "filename": {
        "type": ["string", "null"],
        "description": "Exact filename or path if this record identifies a delivered file; "
        "otherwise null. Cite the assistant span containing it.",
    },
}

SCHEMA = _object(
    {
        group: {"type": "array", "items": _object(fields)}
        for group, fields in (("user", USER_FIELDS), ("assistant", ASSISTANT_FIELDS))
    }
)


def source_messages(source_view):
    seen = set()
    messages = []
    for message in source_view:
        require(
            message.get("role") in ("user", "assistant", "tool", "system"),
            "structured_message_role",
        )
        string(message.get("id"), "structured_message_id")
        string(message.get("text"), "structured_message_text")
        require(message["id"] not in seen, "structured_message_id_duplicate")
        seen.add(message["id"])
        messages.append(
            {field: message[field] for field in ("id", "role", "text", "time") if field in message}
        )
    return messages


def payload_for(source_view, new_message_ids=None):
    _, targets = responses.view(source_view)
    messages = source_messages(source_view)
    return {
        "messages": messages,
        "response_targets": targets,
        "new_message_ids": (
            [message["id"] for message in messages]
            if new_message_ids is None
            else list(new_message_ids)
        ),
    }


def schema_for(source_view):
    messages = source_messages(source_view)
    _, targets = responses.view(source_view)
    questions = {target["question_source_id"] for target in targets}
    user_view = [
        m
        for m in source_view
        if m["role"] == "user"
        or (m["role"] == "assistant" and (responses.ORIGIN not in m or m["id"] in questions))
    ]
    schema = deepcopy(SCHEMA)
    for group, partition in schema["properties"].items():
        visible = user_view if group == "user" else messages
        role = "user" if group == "user" else "assistant"
        primary_ids = [m["id"] for m in visible if m["role"] == role]
        properties = partition["items"]["properties"]
        primary = properties["primary_evidence"]["items"]["properties"]["source_id"]
        if primary_ids:
            primary["enum"] = primary_ids
        else:
            primary.pop("enum", None)
            partition["maxItems"] = 0
        contexts = properties["context_source_ids"]
        if visible:
            contexts["items"]["enum"] = [m["id"] for m in visible]
        else:
            contexts["items"].pop("enum", None)
            contexts["maxItems"] = 0
    return schema


def alias_request(request):
    wire = deepcopy(request)
    ids = [m["id"] for m in wire["payload"]["messages"]]
    forward = {identifier: "S" + str(i) for i, identifier in enumerate(ids, 1)}
    for message in wire["payload"]["messages"]:
        message["id"] = forward[message["id"]]
    wire["payload"]["new_message_ids"] = [
        forward[identifier] for identifier in wire["payload"]["new_message_ids"]
    ]
    for target in wire["payload"]["response_targets"]:
        for field in ("answer_source_id", "question_source_id"):
            target[field] = forward[target[field]]
    for partition in wire["schema"]["properties"].values():
        properties = partition["items"]["properties"]
        for item in (
            properties["primary_evidence"]["items"]["properties"]["source_id"],
            properties["context_source_ids"]["items"],
        ):
            if "enum" in item:
                item["enum"] = [forward[identifier] for identifier in item["enum"]]
    return wire, {alias: original for original, alias in forward.items()}


def restore(branch, output, reverse, groups=GROUPS):
    require(branch == BRANCH, "singlepass_branch")
    restored = deepcopy(output)
    for group in groups:
        for item in restored.get(group, []):
            for evidence in item.get("primary_evidence", []):
                ref = evidence["source_id"]
                require(ref in reverse, "singlepass_unknown_primary")
                evidence["source_id"] = reverse[ref]
            refs = item.get("context_source_ids", [])
            require(all(ref in reverse for ref in refs), "singlepass_unknown_context")
            item["context_source_ids"] = [reverse[ref] for ref in refs]
    return restored


def evidence_fields(fact, sources, identifier, diagnostics):
    # The per-request schema already checks every source ID and the role of each primary reference.
    primary_ids = [e["source_id"] for e in fact["primary_evidence"]]
    refs = list(dict.fromkeys([*primary_ids, *fact["context_source_ids"]]))
    filename = fact.get("filename")
    if not filename or not filename.strip():
        return refs, None
    if any(filename in sources[ref]["text"] for ref in primary_ids):
        return refs, filename
    diagnostics.append({"fact": identifier, "error": "unverified_filename_omitted"})
    return refs, None


def project_request(branch, output, payload, schema, source_view):
    require(branch == BRANCH, "singlepass_branch")
    require(
        payload == payload_for(source_view, payload.get("new_message_ids"))
        and schema == schema_for(source_view),
        "singlepass_source_mismatch",
    )
    jsonschema.validate(output, schema)
    sources = {m["id"]: m for m in payload["messages"]}
    targets = payload["response_targets"]
    records, diagnostics = [], []
    for group in GROUPS:
        for fact in output[group]:
            identifier = group + "_" + string(fact["id"], "attribution_local_id")
            refs, filename = evidence_fields(fact, sources, identifier, diagnostics)
            if group == "user":
                responses.include_clarification_sources(
                    fact, refs, identifier, targets, diagnostics
                )
            parts = [string(fact["what"], "attribution_what")]
            for field, label in (
                ("scope", "Scope"),
                ("temporal_expression", "Source time expression"),
            ):
                if fact.get(field):
                    parts.append(f"{label}: {fact[field]}")
            if filename and filename not in fact["what"]:
                parts.append(f"File: {filename}")
            records.append(
                {
                    "id": identifier,
                    "dimension": fact["dimension"],
                    "memory": " | ".join(parts),
                    "source_ids": refs,
                }
            )
    projected = {"memories": records}
    validate_extraction(projected, set(sources), current_source_ids=set(sources))
    return projected, diagnostics
