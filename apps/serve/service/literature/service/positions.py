"""Attach PDF-native line coordinates to version-preview evidence."""

from __future__ import annotations

import logging
from bisect import bisect_right
from copy import deepcopy
from typing import overload

from service.literature.service.comparison import normalize_pdf_text
from service.literature.service.overview import LINK_CLAIM, reference_sources
from service.platform.pdf import PdfDocumentError, pdf_document_lines, pdf_document_text

logger = logging.getLogger(__name__)


@overload
def position_preview(preview: dict, previous: bytes, updated: bytes) -> dict: ...


@overload
def position_preview(preview: None, previous: bytes, updated: bytes) -> None: ...


def position_preview(preview: dict | None, previous: bytes, updated: bytes) -> dict | None:
    if not preview or not preview.get("sections"):
        return preview
    result = deepcopy(preview)
    link_sections = [
        section
        for section in result["sections"]
        if LINK_CLAIM.search(f"{section.get('title', '')} {' '.join(section.get('sentences', []))}")
    ]
    if link_sections:
        try:
            old_text, new_text = pdf_document_text(previous), pdf_document_text(updated)
            for section in link_sections:
                sources = section.get("sources") or {}
                aligned = reference_sources(
                    old_text,
                    new_text,
                    f"{section.get('title', '')} {' '.join(section.get('sentences', []))}",
                    sources.get("original"),
                    sources.get("updated"),
                )
                if aligned is not None:
                    section["sources"] = aligned
        except PdfDocumentError:
            logger.warning("version_preview_reference_layout_unavailable", exc_info=True)
    for side, payload in (("original", previous), ("updated", updated)):
        passages = [(section.get("sources") or {}).get(side) for section in result["sections"]]
        segments = [
            segment
            for passage in passages
            if passage
            for segment in passage.get("segments") or [passage]
        ]
        required = [
            segment
            for segment in segments
            if isinstance(segment, dict)
            and type(segment.get("page")) is int
            and segment["page"] > 0
            and isinstance(segment.get("text"), str)
            and segment["text"]
            and not segment.get("quads")
        ]
        if not required:
            continue
        try:
            layouts = {
                page.page: page
                for page in pdf_document_lines(
                    payload, sorted({segment["page"] for segment in required})
                )
            }
        except PdfDocumentError:
            logger.warning("version_preview_line_layout_unavailable side=%s", side, exc_info=True)
            continue
        for segment in required:
            layout = layouts[segment["page"]]
            lines = [(line, normalize_pdf_text(line.text).casefold()) for line in layout.lines]
            lines = [(line, value) for line, value in lines if value]
            full = " ".join(value for _, value in lines)
            query = normalize_pdf_text(segment["text"]).casefold()
            if not query:
                continue
            if "line_start" in segment and "line_end" in segment:
                selected = [
                    line
                    for line in layout.lines
                    if segment["line_start"] <= line.number <= segment["line_end"]
                ]
                selected_text = normalize_pdf_text(
                    " ".join(line.text for line in selected)
                ).casefold()
                if query not in selected_text:
                    segment["quads"] = []
                    logger.warning(
                        "version_preview_line_evidence_mismatch page=%d", segment["page"]
                    )
                    continue
            else:
                if full.count(query) != 1:
                    continue
                start = full.find(query)
                offsets, cursor = [], 0
                for _, value in lines:
                    offsets.append(cursor)
                    cursor += len(value) + 1
                first = max(0, bisect_right(offsets, start) - 1)
                last = max(first, bisect_right(offsets, start + len(query) - 1) - 1)
                selected = [line for line, _ in lines[first : last + 1]]
            quads = [list(quad) for line in selected for quad in line.quads]
            if quads:
                segment.update(
                    line_start=selected[0].number, line_end=selected[-1].number, quads=quads
                )
    return result
