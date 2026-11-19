"""Bounded provenance pages without changing stored memory records or their text."""

from __future__ import annotations

import time

from service.memory.domain.model import BUDGET_BLOCKED, COUNTING, character_count, require

EVIDENCE_ORDER = "support_commit_revision_desc_then_id"
EVIDENCE_UNIT = "support_memory_id"
USER_EVIDENCE_SCOPE = (
    "User messages linked on this evidence page only; not a complete history. "
    "Absence does not establish that a proposal was never accepted."
)


def attach_user_sources(
    page: dict, sources: dict[str, dict], budget: int, started_at: float
) -> dict:
    """Use remaining space for complete user messages without changing the page."""
    if page["status"] != "ok" or not page["source_ids"]:
        return page

    def measured(result: dict) -> dict:
        result = {**result, "elapsed_ms": round((time.monotonic() - started_at) * 1000, 3)}
        needed = character_count(result)
        while result["required_characters"] != needed:
            result["required_characters"] = needed
            needed = character_count(result)
        return result

    def unchanged() -> dict:
        result = measured(page)
        return result if result["required_characters"] <= budget else page

    eligible = [
        sources[key]
        for key in page["source_ids"]
        if key in sources and sources[key]["role"] == "user"
    ]
    if not eligible:
        return unchanged()

    def response(selected: list[dict]) -> dict:
        selected_ids = {item["id"] for item in selected}
        extension = {
            "scope": USER_EVIDENCE_SCOPE,
            "messages": selected,
            "omitted_source_ids": [
                item["id"] for item in eligible if item["id"] not in selected_ids
            ],
        }
        content = {
            key: page[key]
            for key in ("memories", "extracted_memories", "source_ids", "evidence_page")
        }
        content["user_evidence"] = extension
        return measured({**page, **content, "characters": character_count(content)})

    result = response([])
    if result["required_characters"] > budget:
        return unchanged()
    selected = []
    for source in eligible:
        message = {key: source[key] for key in ("id", "role", "text", "time")}
        candidate = response(selected + [message])
        if candidate["required_characters"] <= budget:
            selected.append(message)
    result = response(selected)
    return result if result["required_characters"] <= budget else unchanged()


def evidence_page(
    consolidated: list[dict],
    evidence: list[dict],
    raw_ids: list[str],
    records: dict[str, dict],
    *,
    revision: int,
    offset: int,
    limit: int,
    source_offset: int,
    include_body: bool,
    budget: int,
    started_at: float,
) -> dict:
    """Keep whole text on page zero; evidence rows are independently pageable."""
    raw = {item["id"]: item for item in evidence}
    associations = {item["id"]: item["support_memory_ids"] for item in consolidated}
    associations.update({key: [key] for key in raw_ids})
    refs_by_support: dict[str, list[str]] = {}
    for ref, keys in associations.items():
        for key in keys:
            refs_by_support.setdefault(key, []).append(ref)
    ordered = sorted(refs_by_support, key=lambda key: (-records[key]["revision"], key))
    total = len(ordered)
    require(offset <= total, "evidence_offset_invalid")
    if source_offset:
        require(
            offset < total and source_offset < len(raw[ordered[offset]]["source_ids"]),
            "evidence_source_offset_invalid",
        )

    def response(
        selected: list[dict], *, body: bool, next_source: int = 0, status: str = "ok"
    ) -> dict:
        supports: dict[str, set[str]] = {}
        sources: dict[str, set[str]] = {}
        for link in selected:
            key = link["support_memory_id"]
            sources[key] = set(link["source_ids"])
            for ref in link["refs"]:
                supports.setdefault(ref, set()).add(key)
        projected = (
            [
                {
                    **item,
                    "support_memory_ids": [
                        key
                        for key in item["support_memory_ids"]
                        if key in supports.get(item["id"], set())
                    ],
                }
                for item in consolidated
            ]
            if body
            else []
        )
        extracted = (
            [
                {
                    **raw[key],
                    "source_ids": [
                        source
                        for source in raw[key]["source_ids"]
                        if source in sources.get(key, set())
                    ],
                    "source_times": [
                        entry
                        for entry in raw[key]["source_times"]
                        if entry["source_id"] in sources.get(key, set())
                    ],
                }
                for key in raw_ids
            ]
            if body
            else []
        )
        next_offset = offset if next_source else offset + len(selected)
        content = {
            "memories": projected,
            "extracted_memories": extracted,
            "source_ids": list(
                dict.fromkeys(sid for link in selected for sid in link["source_ids"])
            ),
            "evidence_page": {
                "offset": offset,
                "returned": len(selected),
                "total": total,
                "next_offset": next_offset if next_offset < total and status == "ok" else None,
                **({"next_source_offset": next_source} if next_source else {}),
                **(
                    {"next_evidence_only": True} if body and not selected and offset < total else {}
                ),
                "unit": EVIDENCE_UNIT,
                "ordering": EVIDENCE_ORDER,
                "body_included": body,
                "lists_are_page_projections": True,
                "links": selected,
            },
        }
        result = {
            "revision": revision,
            **content,
            "status": status,
            "required_characters": 0,
            "characters": character_count(content),
            "counting": COUNTING,
            "elapsed_ms": round((time.monotonic() - started_at) * 1000, 3),
        }
        needed = character_count(result)
        while result["required_characters"] != needed:
            result["required_characters"] = needed
            needed = character_count(result)
        return result

    selected: list[dict] = []
    result = response(selected, body=include_body)
    minimum = result["required_characters"]
    if minimum <= budget:
        for key in ordered[offset : offset + limit]:
            all_sources = raw[key]["source_ids"]
            start = source_offset if not selected else 0
            link = {
                "refs": sorted(refs_by_support[key]),
                "support_memory_id": key,
                "source_ids": all_sources[start:],
            }
            candidate = response(selected + [link], body=include_body)
            if candidate["required_characters"] <= budget:
                selected.append(link)
                result = candidate
                continue
            minimum = candidate["required_characters"]
            if selected:
                break
            # Keep the group intact whenever it fits on a fresh evidence-only page.
            if include_body and response([link], body=False)["required_characters"] <= budget:
                return result
            # A single group can have more source IDs than fit in an entire response.
            # Page only this group's sources and leave the support offset in place.
            lo, hi = 1, len(all_sources) - start - 1
            partial = None
            while lo <= hi:
                count = (lo + hi) // 2
                until = start + count
                candidate = response(
                    [{**link, "source_ids": all_sources[start:until]}],
                    body=include_body,
                    next_source=until,
                )
                if candidate["required_characters"] <= budget:
                    partial = candidate
                    lo = count + 1
                else:
                    minimum = candidate["required_characters"]
                    hi = count - 1
            if partial:
                return partial
            if include_body:
                return result
            break
        if selected or offset == total:
            final = response(selected, body=include_body)
            return final if final["required_characters"] <= budget else result
    blocked = response([], body=False, status=BUDGET_BLOCKED)
    blocked["hint"] = "Request fewer refs, or set evidence_only=true to omit memory text."
    blocked["required_characters"] = minimum
    return blocked
