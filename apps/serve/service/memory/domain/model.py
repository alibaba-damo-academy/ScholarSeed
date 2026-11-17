"""Memory contracts: extracted evidence, maintained text and bounded readers."""

from __future__ import annotations

import json
from dataclasses import dataclass
from hashlib import sha256
from typing import Any, Protocol

DIMENSIONS = (
    "personal_context",
    "collaboration_process",
    "research_question",
    "research_implementation",
    "output_requirements",
)
RUNNING = "running"
COMMITTED = "committed"
FAILED = "failed"
CANCELLED = "cancelled"
BUDGET_BLOCKED = "budget_blocked"
COUNTING = "unicode_characters"
EXTRACTION_FORMAT = "attributed-claims-v17"


class MemoryError(ValueError):
    """A checked memory boundary failed; no silent partial publication."""


@dataclass(frozen=True)
class MemoryConfig:
    overview_budget: int = 3200
    overview_target: int = 3000
    max_overview_compressions: int = 2
    read_budget: int = 12288
    maintenance_input_budget: int = 60000
    maintenance_context_budget: int = 4096
    summary_input_budget: int = 144000
    max_plan_calls: int = 16
    max_maintenance_segments: int = 2
    source_limit: int = 12000
    search_limit: int = 8


class JSONModel(Protocol):
    async def complete(
        self, system: str, payload: dict[str, Any], schema: dict[str, Any], purpose: str
    ) -> dict[str, Any]: ...


def encoded(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def fingerprint(value: Any) -> str:
    return sha256(encoded(value).encode("utf-8")).hexdigest()


def identity(prefix: str, *parts: Any) -> str:
    return prefix + "_" + fingerprint(parts)[:32]


def character_count(value: Any) -> int:
    """Count Unicode code points; objects use their canonical JSON representation."""
    text = value if isinstance(value, str) else encoded(value)
    return len(text)


def require(condition: bool, message: str) -> None:
    if not condition:
        raise MemoryError(message)


def string(value: Any, label: str) -> str:
    require(isinstance(value, str) and bool(value.strip()), label)
    return value


def keys(value: Any, expected: set[str], label: str) -> None:
    require(isinstance(value, dict) and set(value) == expected, label)


def strings(value: Any, label: str, *, empty: bool = False) -> list[str]:
    require(isinstance(value, list), label)
    require(empty or bool(value), label)
    require(all(isinstance(x, str) and bool(x) for x in value), label)
    require(len(set(value)) == len(value), label)
    return value


def validate_extraction(
    output: Any,
    source_ids: set[str],
    *,
    current_source_ids: set[str] | None = None,
) -> list[dict[str, Any]]:
    keys(output, {"memories"}, "extraction_schema")
    memories = output["memories"]
    require(isinstance(memories, list), "extraction_memories")
    seen = set()
    for item in memories:
        expected = {"id", "memory", "dimension", "source_ids"}
        keys(item, expected, "memory_schema")
        item_id = string(item["id"], "memory_id")
        require(item_id not in seen, "memory_id_duplicate")
        seen.add(item_id)
        string(item["memory"], "memory_text")
        require(item["dimension"] in DIMENSIONS, "memory_dimension")
        require(
            set(strings(item["source_ids"], "memory_sources")) <= source_ids,
            "memory_source_unknown",
        )
        if current_source_ids is not None:
            require(
                bool(set(item["source_ids"]) & current_source_ids),
                "memory_current_source_required",
            )
    return memories


TEXT = {"type": "string"}
TEXTS = {"type": "array", "items": TEXT}
OVERVIEW_SCHEMA = {
    "type": "object",
    "required": ["store_revision", "items"],
    "additionalProperties": False,
    "properties": {
        "store_revision": TEXT,
        "items": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["dimension", "text", "support_record_ids"],
                "properties": {
                    "dimension": {
                        "type": "string",
                        "enum": list(DIMENSIONS),
                        "description": "The primary purpose and display category of this overview item; at least one cited record must have this dimension.",
                    },
                    "text": {
                        "type": "string",
                        "description": "A brief high-level synthesis, normally one or two short sentences, stating broadly what happened or what matters for future help. State the task identity within this item and retain attribution, scope, status, uncertainty and conditional decisions explicitly. Concrete measurements, parameter values, procedural details and lists remain in referenced memories. Abstract only what the records establish; do not expand the scope, change decision status, or add judgments, advice or next steps.",
                    },
                    "support_record_ids": {
                        **TEXTS,
                        "description": "IDs of supplied records supporting the entire account. Records may span dimensions; include at least one record from the item primary dimension.",
                    },
                },
            },
        },
    },
}


def overview_supports(dimension, refs, record_dimensions) -> bool:
    """Validate a supported primary category without imposing it on every source."""
    return (
        dimension in DIMENSIONS
        and isinstance(refs, list)
        and bool(refs)
        and all(isinstance(ref, str) for ref in refs)
        and len(set(refs)) == len(refs)
        and all(ref in record_dimensions for ref in refs)
        and any(record_dimensions[ref] == dimension for ref in refs)
    )
