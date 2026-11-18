"""Optional historical provenance cards; no claim classification or text rewriting."""

from __future__ import annotations

import time
from copy import deepcopy
from datetime import datetime

from service.memory.domain.model import character_count

SUMMARY_KIND = "model_generated"
LINK_MEANING = "provenance_not_verification_or_acceptance"
TIME_BASIS = "original_message_time_not_fact_validity"
PAGE_SCOPE = "linked_sources_on_this_evidence_page_only"
SOURCE_TEXT_LOCATION = "memory/source"
PROVENANCE_CONTEXT = {
    "summary_kind": SUMMARY_KIND,
    "link_meaning": LINK_MEANING,
    "time_basis": TIME_BASIS,
}


def _time_range(sources: list[dict]) -> dict:
    known = []
    unknown = 0
    for source in sources:
        value = source.get("time")
        try:
            parsed = datetime.fromisoformat(value) if isinstance(value, str) and value else None
        except ValueError:
            parsed = None
        # Do not invent a time zone or ordering precision for dates/naive timestamps.
        if parsed is None or parsed.tzinfo is None or parsed.utcoffset() is None:
            unknown += 1
        else:
            known.append((parsed, value))
    known.sort(key=lambda entry: entry[0])
    return {
        "earliest": known[0][1] if known else None,
        "latest": known[-1][1] if known else None,
        "unknown_count": unknown,
    }


def attach_search_provenance(
    results: list[dict],
    records: dict[str, dict],
    metadata: list[dict],
    budget: int,
) -> list[dict]:
    by_support: dict[str, list[dict]] = {}
    for source in metadata:
        by_support.setdefault(source["support_memory_id"], []).append(source)
    expanded = deepcopy(results)
    for result in expanded:
        sources = {
            source["id"]: source
            for key in records[result["ref"]]["support_memory_ids"]
            for source in by_support.get(key, [])
        }
        result["provenance"] = {
            **result.get("provenance", {}),
            "source_roles": sorted({source["role"] for source in sources.values()}),
            "source_count": len(sources),
            "source_time_range": _time_range(list(sources.values())),
        }
    # Metadata never removes an existing result or changes the directory cursor.
    return expanded if character_count(expanded) <= budget else results


def attach_read_provenance(
    page: dict,
    metadata: list[dict],
    budget: int,
    started_at: float,
) -> dict:
    if page["status"] != "ok" or not page["source_ids"]:
        return page
    relations: dict[str, list[str]] = {}
    for link in page["evidence_page"]["links"]:
        for sid in link["source_ids"]:
            relation = relations.setdefault(sid, [])
            for ref in link["refs"]:
                if ref not in relation:
                    relation.append(ref)
    source_by_id = {row["id"]: row for row in metadata}
    result = deepcopy(page)
    messages = result.get("user_evidence", {}).get("messages", [])
    included = {message["id"] for message in messages}
    for message in messages:
        message["record_refs"] = relations[message["id"]]
    cards = []
    for sid in page["source_ids"]:
        if sid in included:
            continue
        source = source_by_id.get(sid)
        cards.append(
            {
                "id": sid,
                "role": source["role"] if source else None,
                "time": (source.get("time") or None) if source else None,
                "record_refs": relations[sid],
            }
        )
    result["provenance"] = {
        **PROVENANCE_CONTEXT,
        "scope": PAGE_SCOPE,
        "sources_not_in_user_evidence": cards,
        "text_location": SOURCE_TEXT_LOCATION,
    }
    # Keep exact user text once, adjacent to its linked record IDs, before generated text.
    first = ("revision", "provenance", "user_evidence")
    result = {**{key: result[key] for key in first if key in result}, **result}
    content_keys = (
        "memories",
        "extracted_memories",
        "source_ids",
        "evidence_page",
        "user_evidence",
        "provenance",
    )
    result["characters"] = character_count(
        {key: result[key] for key in content_keys if key in result}
    )
    result["elapsed_ms"] = round((time.monotonic() - started_at) * 1000, 3)
    needed = character_count(result)
    while result["required_characters"] != needed:
        result["required_characters"] = needed
        needed = character_count(result)
    if needed <= budget:
        return result
    # Preserve the fully built old page, including all user_evidence, when space is tight.
    unchanged = {**page, "elapsed_ms": result["elapsed_ms"]}
    needed = character_count(unchanged)
    while unchanged["required_characters"] != needed:
        unchanged["required_characters"] = needed
        needed = character_count(unchanged)
    return unchanged if needed <= budget else page
