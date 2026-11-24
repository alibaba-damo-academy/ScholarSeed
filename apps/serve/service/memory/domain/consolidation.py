"""Contracts for evidence-backed incremental memory drafts."""

from __future__ import annotations

from copy import deepcopy

from service.memory.domain.model import DIMENSIONS, keys, require, string, strings

ENTRY_KEYS = {"id", "dimension", "memory", "support_memory_ids"}
NEW_ENTRY_ID = "new"
MAX_CALLS = 32


def draft_schema(
    dimension: str,
    support_ids: list[str],
    existing_ids: list[str],
    *,
    require_items: bool = False,
    allow_new: bool = True,
) -> dict:
    schema = {
        "type": "object",
        "additionalProperties": False,
        "required": ["items"],
        "properties": {
            "items": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": False,
                    "required": sorted(ENTRY_KEYS),
                    "properties": {
                        "id": {
                            "type": "string",
                            "enum": sorted(set(existing_ids))
                            + ([NEW_ENTRY_ID] if allow_new else []),
                        },
                        "dimension": {"type": "string", "enum": [dimension]},
                        "memory": {"type": "string"},
                        "support_memory_ids": {
                            "type": "array",
                            "minItems": 1,
                            "items": {"type": "string", "enum": support_ids},
                        },
                    },
                },
            }
        },
    }
    if require_items:
        schema["properties"]["items"]["minItems"] = 1
    if not existing_ids and not allow_new:
        # No anchor or direct background input can create an entry. Avoid empty enums.
        schema["properties"]["items"].update(maxItems=0, items={"type": "string"})
    return schema


def validate_draft(
    output: dict,
    dimension: str,
    existing: list[dict],
    evidence: list[dict],
    context_entries: list[dict] | None = None,
) -> list[dict]:
    """Validate references and lossless evidence accounting, not semantic accuracy."""
    keys(output, {"items"}, "consolidation_output")
    require(dimension in DIMENSIONS, "consolidation_dimension")
    require(isinstance(output["items"], list), "consolidation_items")
    old = {item["id"]: item for item in existing}
    old_ids = set(old)
    items = deepcopy(output["items"])
    required = {item["id"] for item in evidence}
    context_support = {
        ref for entry in (context_entries or []) for ref in entry["support_memory_ids"]
    }
    allowed = required | context_support
    # Optional context can clarify a target assertion, but cannot supply its anchor.
    anchors = {item["id"] for item in evidence if item["dimension"] == dimension}
    seen, used = set(), set()
    for item in items:
        keys(item, ENTRY_KEYS, "consolidation_item")
        identifier = string(item["id"], "consolidation_id")
        require(identifier in old_ids or identifier == NEW_ENTRY_ID, "consolidation_unknown_id")
        require(identifier == NEW_ENTRY_ID or identifier not in seen, "consolidation_duplicate_id")
        require(item["dimension"] == dimension, "consolidation_dimension")
        string(item["memory"], "consolidation_memory")
        refs = strings(item["support_memory_ids"], "consolidation_support")
        require(set(refs) <= allowed, "consolidation_unknown_support")
        require(set(refs) & anchors, "consolidation_support_dimension")
        previous = old.get(identifier)
        if previous and all(item[key] == previous[key] for key in ("id", "dimension", "memory")):
            refs.extend(ref for ref in previous["support_memory_ids"] if ref not in refs)
            require(set(refs) <= allowed, "consolidation_unknown_support")
        if identifier != NEW_ENTRY_ID:
            seen.add(identifier)
        used.update(refs)
    require(required <= used, "consolidation_unaccounted_evidence")
    return items


def snapshot_changes(before: list[dict], after: list[dict], coverage: dict) -> dict:
    old = {item["id"]: item for item in before}
    new = {item["id"]: item for item in after}
    shared = set(old) & set(new)
    return {
        "added_ids": sorted(set(new) - set(old)),
        "updated_ids": sorted(x for x in shared if old[x] != new[x]),
        "removed_ids": sorted(set(old) - set(new)),
        "unchanged_ids": sorted(x for x in shared if old[x] == new[x]),
        "coverage": coverage,
    }
