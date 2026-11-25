"""Compare literature PDFs and copy their canonical annotation records."""

from __future__ import annotations

import re
import unicodedata
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any
from uuid import NAMESPACE_URL, uuid5

from service.platform.pdf import PdfPageLayout, PdfRect
from service.platform.records import POINT_COMMENT_STYLE, PdfRecordSnapshot

MAX_LOCATIONS = 20
SUGGESTION_COUNT = 4
MIN_WORD_LENGTH = 3
SNIPPET_LENGTH = 360
LINES_PER_SNIPPET = 3
STOP_WORDS = frozenset(
    "the and for are was were with from that this which have has had using into can their been not our its these those".split()
)


@dataclass(frozen=True)
class SearchPassage:
    page: int
    text: str
    terms: frozenset[str]


def _terms(text: str) -> frozenset[str]:
    return frozenset(
        word
        for word in re.findall(r"[\w-]+", text.casefold())
        if len(word) >= MIN_WORD_LENGTH and word not in STOP_WORDS
    )


def search_passages(pages: Sequence[tuple[int, str]]) -> tuple[list[SearchPassage], Counter[str]]:
    passages = []
    words: Counter[str] = Counter()
    for page, content in pages:
        lines = [line for raw in content.splitlines() if (line := _clean(raw))]
        for start in range(0, len(lines), LINES_PER_SNIPPET):
            snippet = " ".join(lines[start : start + LINES_PER_SNIPPET])[:SNIPPET_LENGTH]
            terms = _terms(snippet)
            if terms:
                passages.append(SearchPassage(page, snippet, terms))
                words.update(terms)
    return passages, words


def relevant_passages(index, text: str, old_page: int) -> list[SearchPassage]:
    passages, counts = index
    terms = _terms(text)
    if not terms:
        return []
    scored = []
    for passage in passages:
        shared = passage.terms & terms
        if shared:
            score = sum(1 / counts[word] ** 0.5 for word in shared)
            scored.append((score, -abs(passage.page - old_page), passage))
    scored.sort(key=lambda entry: entry[:2], reverse=True)
    return [entry[2] for entry in scored[:SUGGESTION_COUNT]]


def _clean(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).replace("\u00ad", "").split())


def same_selection_text(selected: str, resolved: str) -> bool:
    return _clean(selected) == _clean(resolved)


def _line_geometry(page: PdfPageLayout) -> tuple[str, list[tuple[int, PdfRect, bool] | None]]:
    parts: list[str] = []
    offsets: list[tuple[int, PdfRect, bool] | None] = []
    for index, line in enumerate(page.lines):
        if line.vertical:
            continue
        text = _clean(line.text)
        if not text:
            continue
        characters = sorted(
            (char for char in page.characters if line.bounds.intersects(char.bounds)),
            key=lambda char: char.bounds.x0,
        )
        flat = [
            (character, char.bounds)
            for char in characters
            for character in _clean(char.text)
            if not character.isspace()
        ]
        has_geometry = "".join(character for character, _ in flat) == text.replace(" ", "")
        boxes = iter(flat)
        if parts:
            offsets.append(None)
        parts.append(text)
        offsets.extend(
            (
                None
                if character.isspace()
                else (
                    index,
                    next(boxes)[1] if has_geometry else line.bounds,
                    has_geometry or not page.characters,
                )
            )
            for character in text
        )
    return " ".join(parts), offsets


def _coordinates(bounds: PdfRect, page: PdfPageLayout) -> list[float]:
    return [
        min(1.0, max(0.0, value / size))
        for value, size in zip(
            (bounds.x0, bounds.top, bounds.x1, bounds.bottom),
            (page.width, page.height, page.width, page.height),
            strict=True,
        )
    ]


def _locations(
    pages: Sequence[tuple[PdfPageLayout, str, list[tuple[int, PdfRect, bool] | None]]],
    quotation: str,
    page_number: int | None = None,
) -> list[dict[str, Any]]:
    phrase = _clean(quotation)
    if not phrase:
        return []
    matches: list[dict[str, Any]] = []
    prefix = r"(?<![A-Za-z0-9_])" if re.match(r"[A-Za-z0-9_]", phrase[0]) else ""
    suffix = r"(?![A-Za-z0-9_])" if re.match(r"[A-Za-z0-9_]", phrase[-1]) else ""
    pattern = re.compile(prefix + re.escape(phrase) + suffix)
    for page, text, offsets in pages:
        if page_number is not None and page.page != page_number:
            continue
        for match in pattern.finditer(text):
            lines: dict[int, PdfRect] = {}
            precise = True
            for offset in offsets[match.start() : match.end()]:
                if offset is None:
                    continue
                line, bounds, exact = offset
                precise &= exact
                lines[line] = lines[line].union(bounds) if line in lines else bounds
            quads = [
                quad
                for bounds in lines.values()
                if (quad := _coordinates(bounds, page))[0] < quad[2] and quad[1] < quad[3]
            ]
            if not quads:
                continue
            matches.append(
                {
                    "page": page.page,
                    "start": match.start(),
                    "quads": quads,
                    "text": match.group(),
                    "precise": precise,
                    "context": text[max(0, match.start() - 45) : match.end() + 45],
                }
            )
            if len(matches) == MAX_LOCATIONS:
                return matches
    return matches


def index_locations(pages: Sequence[PdfPageLayout]):
    return [(page, *_line_geometry(page)) for page in pages]


def find_locations(
    pages: Sequence[PdfPageLayout], quotation: str, page_number: int | None = None
) -> list[dict[str, Any]]:
    return _locations(index_locations(pages), quotation, page_number)


def migrated_id(source_id: str, record_id: str) -> str:
    return uuid5(NAMESPACE_URL, f"scholarseed:literature-version:{source_id}:{record_id}").hex


def _mark_location(mark):
    anchored = mark["anchor_state"] == "anchored"
    return {
        "page": mark["page"],
        "text": mark["text"],
        "quads": mark["quads"] if anchored else [],
        "point": mark.get("point") if anchored else None,
    }


def migration_entries(source, target, pages, searches, *, allow_automatic, text_pages=()):
    known = {mark["id"]: mark for mark in target.records["marks"]}
    index = index_locations(pages)
    passages = search_passages(text_pages or tuple((page.page, page.text) for page in pages))
    comments_by_mark: dict[str, list[str]] = {}
    for comment in source.records["comments"]:
        comments_by_mark.setdefault(comment["mark_id"], []).append(comment["body"])
    saved_comments: dict[str, list[str]] = {}
    for comment in target.records["comments"]:
        saved_comments.setdefault(comment["mark_id"], []).append(comment["body"])
    entries = []
    for mark in source.records["marks"]:
        mark_id = mark["id"]
        saved = known.get(migrated_id(source.record_target.subject_id, mark_id))
        if saved is not None:
            state, locations = "migrated", []
        else:
            manual = searches.get(mark_id)
            quotation = manual["text"] if manual else mark["text"]
            locations = _locations(index, quotation, manual.get("page") if manual else None)
            state = (
                "ready"
                if len(locations) == 1
                and locations[0]["precise"]
                and not manual
                and allow_automatic
                and mark["anchor_state"] == "anchored"
                else "review"
            )
        hint = None
        if state == "review" and not any(location["precise"] for location in locations):
            related = relevant_passages(
                passages, " ".join([mark["text"], *comments_by_mark.get(mark_id, [])]), mark["page"]
            )
            hint = (
                {"page": related[0].page, "text": related[0].text}
                if related
                else {"page": None, "text": ""}
            )
        entries.append(
            {
                "id": mark_id,
                "style": mark["style"],
                "page": mark["page"],
                "text": mark["text"],
                "comments": comments_by_mark.get(mark_id, []),
                "saved_comments": saved_comments.get(saved["id"], []) if saved is not None else [],
                "state": state,
                "locations": locations,
                "original": _mark_location(mark),
                "saved": _mark_location(saved) if saved is not None else None,
                "hint": hint,
            }
        )
    return entries


def automatic_locations(entries: Sequence[dict]) -> dict[str, dict]:
    locations = {}
    for entry in entries:
        if entry["state"] == "migrated" or entry.get("meaning_changed"):
            continue
        candidates = entry["locations"]
        location = (
            candidates[0]
            if entry["state"] == "ready" and len(candidates) == 1
            else (entry.get("strong_location"))
        )
        if location and location["precise"] and location["quads"]:
            locations[entry["id"]] = location
    return locations


def copy_migration(source, target, entries, choices, *, additional=None):
    selected = {}
    additional = additional or {}
    for entry in entries:
        mark_id = entry["id"]
        if mark_id not in choices or entry["state"] == "migrated":
            continue
        choice = choices[mark_id]
        location = additional.get(mark_id) or next(
            (
                candidate
                for candidate in entry["locations"]
                if candidate["page"] == choice["page"]
                and candidate["start"] == choice["start"]
                and candidate["precise"]
            ),
            None,
        )
        if location is None:
            raise ValueError("migration_location_changed")
        selected[mark_id] = location

    source_id = source.record_target.subject_id
    marks = []
    for original in source.records["marks"]:
        mark_id = original["id"]
        if mark_id not in selected:
            continue
        location = selected[mark_id]
        mark = {
            **original,
            "id": migrated_id(source_id, mark_id),
            "page": location["page"],
            "anchor_state": "anchored",
        }
        if mark["style"] == POINT_COMMENT_STYLE:
            left, top, _, _ = location["quads"][0]
            mark["point"] = [left, top]
        else:
            mark.update(text=location["text"], quads=location["quads"])
        marks.append(mark)
    comments = [
        {
            **comment,
            "id": migrated_id(source_id, comment["id"]),
            "mark_id": migrated_id(source_id, comment["mark_id"]),
        }
        for comment in source.records["comments"]
        if comment["mark_id"] in selected
    ]
    return {
        **target.records,
        "marks": [*target.records["marks"], *marks],
        "comments": [*target.records["comments"], *comments],
    }, len(marks)


def reset_migration(
    source: PdfRecordSnapshot, target: PdfRecordSnapshot
) -> tuple[dict[str, Any], int]:
    source_id = source.record_target.subject_id
    copied_ids = {migrated_id(source_id, mark["id"]) for mark in source.records["marks"]}
    marks = [mark for mark in target.records["marks"] if mark["id"] not in copied_ids]
    removed = len(target.records["marks"]) - len(marks)
    return {
        **target.records,
        "marks": marks,
        "comments": [
            comment
            for comment in target.records["comments"]
            if comment["mark_id"] not in copied_ids
        ],
    }, removed


def arxiv_version_attachment_id(item_id: str, identifier: str) -> str:
    return str(uuid5(NAMESPACE_URL, f"scholarseed:literature-arxiv:{item_id}:{identifier}"))


def arxiv_attachment_identifier(item_id: str, attachment_id: str, name: str) -> str | None:
    identifier = name.removesuffix(".pdf").replace("_", "/")
    if arxiv_version_attachment_id(item_id, identifier) == attachment_id:
        return identifier
    return None
