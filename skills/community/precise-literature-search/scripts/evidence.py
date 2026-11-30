"""Build bounded L1 notes with original passages and attribution context."""

from __future__ import annotations

import json
import re
from hashlib import sha256

EVIDENCE_VERSION = "l1-context-v1"
EVIDENCE_LIMIT = 12
EXCERPT_CHARS = 1600
CONTEXT_CHARS = 400
CONTEXT_RADIUS = 2
FIELD_CHARS = 1800
FIELD_BUDGET = 6000
FIELD_METADATA_CHARS = 256
GROUP_BUDGETS = {"results": 2800, "limitations": 1400, "overview": 800, "method": 1000}
PAPER_CHARS = 18000
FALLBACK_LIMIT = 4
SUPPLEMENT_LIMIT = 2
FIELD_LIMITS = {"results": 6, "limitations": 3, "overview": 2, "method": 2}
ATTRIBUTIONS = ("own_work", "related_work", "unresolved")
GROUP_ORDER = tuple(FIELD_LIMITS)
WORD = re.compile(r"[a-z0-9]+|[\u3400-\u9fff]+")
CJK = re.compile(r"[\u3400-\u9fff]")
HEADING = re.compile(
    r"^(?:\d+(?:\.\d+)*[.)]?\s+)?"
    r"(related work|background|prior work|results|experimental results|"
    r"experiments|evaluation|conclusions?|limitations|discussion)\s*$",
    re.I,
)
RELATED = re.compile(
    r"\b(?:they (?:use|find|observe|report|show)|their (?:study|results|experiments)|"
    r"(?:prior|previous|earlier) (?:work|studies|research))\b|et al\.|相关工作|此前研究",
    re.I,
)
OWN = re.compile(
    r"\b(?:we (?:find|show|observe|evaluate|demonstrate|propose|report)|"
    r"our (?:results|experiments|evaluation|method|study))\b|本文|本研究|我们",
    re.I,
)
RELATED_SECTIONS = frozenset({"related work", "background", "prior work"})
RESULT_SECTIONS = frozenset(
    {"results", "experimental results", "experiments", "evaluation", "conclusion", "conclusions"}
)


def terms(text: str) -> set[str]:
    result = set()
    for word in WORD.findall(text.casefold()):
        if CJK.match(word) and len(word) > 1:
            result.update(word[index : index + 2] for index in range(len(word) - 1))
        elif len(word) > 1:
            result.add(word)
    return result


def original_pages(locators: list | tuple) -> tuple[int, ...]:
    pages = (item.get("page") if isinstance(item, dict) else item for item in locators)
    return tuple(dict.fromkeys(page for page in pages if type(page) is int and page > 0))


def stable_id(revision: str, source_id: str) -> str:
    return "e_" + sha256(json.dumps([revision, source_id]).encode()).hexdigest()[:24]


def attribution(text: str, section: str) -> str:
    previous, own = bool(RELATED.search(text)), bool(OWN.search(text))
    if previous and own:
        return "unresolved"
    if previous or section in RELATED_SECTIONS:
        return "related_work"
    if own or section in RESULT_SECTIONS:
        return "own_work"
    return "unresolved"


def evidence_row(row: dict, projection: dict, snapshot: dict, question: str) -> dict:
    original, sections = [], {}
    section = ""
    for number, fragment in snapshot.get("fragments", {}).items():
        text = fragment.get("text") or ""
        pages = original_pages(fragment.get("pages") or ())
        if heading := HEADING.fullmatch(" ".join(text.split())):
            section = heading[1].casefold()
        if not text.strip() or not pages:
            continue
        source_id = fragment.get("fragment_id") or str(number)
        sections[source_id] = section
        original.append(
            {
                **fragment,
                "text": text,
                "pages": list(pages),
                "source_id": source_id,
                "evidence_id": stable_id(row.get("revision", ""), source_id),
            }
        )
    by_id = {item["source_id"]: index for index, item in enumerate(original)}
    fields, omissions, reserved = [], [], 0
    group_sizes = dict.fromkeys(FIELD_LIMITS, 0)
    for field in projection.get("fields", []):
        if len(json.dumps(field["value"], ensure_ascii=False)) > FIELD_CHARS:
            omissions.append({"path": field["path"], "reason": "oversized_l1_field"})
            continue
        size = len(json.dumps(field, ensure_ascii=False)) + FIELD_METADATA_CHARS
        group = field.get("group", "overview")
        if reserved + size > FIELD_BUDGET or group_sizes[group] + size > GROUP_BUDGETS[group]:
            omissions.append({"path": field["path"], "reason": "l1_field_budget"})
            continue
        fields.append(field)
        reserved += size
        group_sizes[group] += size
    mapped = dict.fromkeys(
        source_id
        for field in fields
        for source_id in field.get("evidence_ids", [])
        if source_id in by_id
    )
    query = terms(question)
    ranked = sorted(
        range(len(original)),
        key=lambda index: (
            original[index]["source_id"] in mapped,
            len(query & terms(original[index]["text"])),
        ),
        reverse=True,
    )
    anchors = []
    for group in GROUP_ORDER:
        group_fields = [field for field in fields if field.get("group") == group]
        for field in group_fields:
            for source_id in field.get("evidence_ids", []):
                if source_id in by_id and by_id[source_id] not in anchors:
                    anchors.append(by_id[source_id])
                    break
    anchors.extend(index for index in ranked if original[index]["source_id"] in mapped)
    fallback = [index for index in ranked if original[index]["source_id"] not in mapped]
    anchors.extend(fallback[: SUPPLEMENT_LIMIT if mapped else FALLBACK_LIMIT])
    evidence, used = [], reserved
    for index in dict.fromkeys(anchors):
        if len(evidence) >= EVIDENCE_LIMIT:
            break
        source = original[index]
        context = []
        for neighbor in range(
            max(0, index - CONTEXT_RADIUS), min(len(original), index + CONTEXT_RADIUS + 1)
        ):
            if neighbor == index:
                continue
            item = original[neighbor]
            if (
                item.get("continuity", 0) != source.get("continuity", 0)
                or min(abs(page - other) for page in item["pages"] for other in source["pages"]) > 1
            ):
                continue
            text = (
                item["text"][-CONTEXT_CHARS:] if neighbor < index else item["text"][:CONTEXT_CHARS]
            )
            context.append(
                {
                    "source_id": item["source_id"],
                    "text": text,
                    "pages": item["pages"],
                    "relation": "before" if neighbor < index else "after",
                    "truncated": len(item["text"]) > CONTEXT_CHARS,
                }
            )
        entry = {
            "evidence_id": source["evidence_id"],
            "source_id": source["source_id"],
            "text": source["text"][:EXCERPT_CHARS],
            "pages": source["pages"],
            "kind": source.get("kind", "text"),
            "section_hint": sections[source["source_id"]],
            "attribution": attribution(source["text"], sections[source["source_id"]]),
            "attribution_basis": "source_cues_only_not_semantic_verification",
            "truncated": len(source["text"]) > EXCERPT_CHARS,
            "l1_mapped": source["source_id"] in mapped,
            "context": context,
        }
        size = len(json.dumps(entry, ensure_ascii=False))
        if used + size > PAPER_CHARS:
            omissions.append({"source_id": source["source_id"], "reason": "paper_evidence_budget"})
            continue
        evidence.append(entry)
        used += size
    selected = {entry["source_id"]: entry["evidence_id"] for entry in evidence}
    notes = []
    for field in fields:
        entry = {
            "group": field.get("group", "overview"),
            "path": field["path"],
            "value": field["value"],
            "evidence_ids": list(
                dict.fromkeys(
                    selected[source_id]
                    for source_id in field.get("evidence_ids", [])
                    if source_id in selected
                )
            ),
            "unresolved_source_ids": [
                source_id
                for source_id in field.get("evidence_ids", [])
                if source_id not in selected
            ],
        }
        notes.append(entry)
    return {
        **row,
        "evidence_version": EVIDENCE_VERSION,
        "status": "readable" if evidence else "unreadable",
        "reason": None if evidence else "no_locatable_original_text",
        "coverage": "selected_excerpts" if evidence else "none",
        "evidence": evidence,
        "l1_fields": notes,
        "selection": {
            "mode": "l1_mapped_first",
            "semantic_verification": False,
            "truncated": bool(omissions) or projection.get("truncated", False),
            "omissions": omissions,
        },
    }


def validate_paper(paper: dict) -> None:
    if paper.get("evidence_version") != EVIDENCE_VERSION:
        raise ValueError("unsupported sentence evidence version")
    if (
        not isinstance(paper.get("selection"), dict)
        or paper["selection"].get("mode") != "l1_mapped_first"
        or paper["selection"].get("semantic_verification") is not False
    ):
        raise ValueError("sentence evidence must disclose its unverified selection")
    if len(paper["evidence"]) > EVIDENCE_LIMIT:
        raise ValueError("sentence evidence exceeds the per-paper limit")
    ids = set()
    for entry in paper["evidence"]:
        evidence_id = entry.get("evidence_id")
        source_id = entry.get("source_id")
        if (
            not isinstance(source_id, str)
            or not source_id
            or evidence_id != stable_id(paper["revision"], source_id)
            or evidence_id in ids
        ):
            raise ValueError(
                "sentence evidence IDs must uniquely bind to the PDF revision and source"
            )
        ids.add(evidence_id)
        if (
            entry.get("attribution") not in ATTRIBUTIONS
            or not isinstance(entry.get("section_hint"), str)
            or not isinstance(entry.get("context"), list)
        ):
            raise ValueError("sentence evidence requires attribution and original context")
        for item in entry["context"]:
            if (
                not isinstance(item, dict)
                or not isinstance(item.get("text"), str)
                or not item["text"].strip()
                or not isinstance(item.get("source_id"), str)
                or item.get("relation") not in {"before", "after"}
                or not isinstance(item.get("pages"), list)
                or not item["pages"]
                or any(type(page) is not int or page < 1 for page in item["pages"])
                or type(item.get("truncated")) is not bool
            ):
                raise ValueError("invalid source context in sentence evidence")
    if not isinstance(paper.get("l1_fields"), list):
        raise ValueError("sentence evidence requires structured L1 fields")
    for field in paper["l1_fields"]:
        if (
            not isinstance(field, dict)
            or field.get("group") not in FIELD_LIMITS
            or not isinstance(field.get("path"), str)
            or "value" not in field
            or not isinstance(field.get("evidence_ids"), list)
            or any(
                not isinstance(source_id, str) or source_id not in ids
                for source_id in field["evidence_ids"]
            )
            or not isinstance(field.get("unresolved_source_ids"), list)
        ):
            raise ValueError("L1 fields must refer only to retained original evidence")
