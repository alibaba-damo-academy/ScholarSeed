"""Validate native version-preview line ranges and materialize their text and quads."""

from __future__ import annotations

import logging
from copy import deepcopy
from typing import overload

from service.literature.service.comparison import normalize_pdf_text
from service.platform.pdf import PdfDocumentError, PdfPageLines, pdf_document_lines

logger = logging.getLogger(__name__)
POSITION_ERROR = "version_preview_evidence_unlocatable"
SIDES = ("original", "updated")


class PreviewPositionError(PdfDocumentError):
    """A source range cannot be verified against the native PDF lines."""


def _identity(text: str) -> str:
    return "".join(normalize_pdf_text(text).casefold().split())


def _locate(segment: dict, layout: PdfPageLines) -> None:
    start, end = segment.get("line_start"), segment.get("line_end")
    if type(start) is not int or type(end) is not int or not 1 <= start <= end:
        raise PreviewPositionError("source_line_range_invalid")
    selected = [line for line in layout.lines if start <= line.number <= end]
    if not selected or selected[0].number != start or selected[-1].number != end:
        raise PreviewPositionError("source_line_range_invalid")
    text = " ".join(line.text for line in selected)
    if "text" in segment and _identity(segment["text"]) not in _identity(text):
        raise PreviewPositionError("source_text_mismatch")
    quads = [list(quad) for line in selected for quad in line.quads]
    if not text.strip() or not quads:
        raise PreviewPositionError("source_lines_empty")
    segment.update(text=text, quads=quads)


@overload
def position_preview(preview: dict, previous: bytes, updated: bytes) -> dict: ...


@overload
def position_preview(preview: None, previous: bytes, updated: bytes) -> None: ...


def position_preview(preview: dict | None, previous: bytes, updated: bytes) -> dict | None:
    if not preview or not preview.get("sections"):
        return deepcopy(preview)
    result = deepcopy(preview)
    for side, payload in zip(SIDES, (previous, updated), strict=True):
        sources: list[dict] = []
        segments = []
        for source_index, section in enumerate(result["sections"]):
            source = (section.get("sources") or {}).get(side)
            if not isinstance(source, dict):
                raise PreviewPositionError(f"{POSITION_ERROR}:{side}:missing_source")
            sources.append(source)
            parts = source.get("segments") or [source]
            if not isinstance(parts, list) or not parts:
                raise PreviewPositionError(f"{POSITION_ERROR}:{side}:missing_segments")
            for part_index, part in enumerate(parts):
                if (
                    not isinstance(part, dict)
                    or type(part.get("page")) is not int
                    or part["page"] < 1
                    or not {"line_start", "line_end"} <= part.keys()
                    or (
                        "text" in part
                        and (not isinstance(part["text"], str) or not part["text"].strip())
                    )
                ):
                    raise PreviewPositionError(f"{POSITION_ERROR}:{side}:invalid_segment")
                segments.append((source_index, part_index, part))
        try:
            layouts = {
                page.page: page
                for page in pdf_document_lines(
                    payload, sorted({part["page"] for _, _, part in segments})
                )
            }
            for source_index, part_index, segment in segments:
                try:
                    layout = layouts.get(segment["page"])
                    if layout is None:
                        raise PreviewPositionError("source_page_invalid")
                    _locate(segment, layout)
                except PdfDocumentError as error:
                    raise PreviewPositionError(
                        f"finding={source_index}:segment={part_index}:page={segment['page']}:{error}"
                    ) from error
        except PdfDocumentError as error:
            logger.warning("%s side=%s reason=%s", POSITION_ERROR, side, error)
            raise PreviewPositionError(f"{POSITION_ERROR}:{side}:{error}") from error
        for source in sources:
            if source.get("segments"):
                first = source["segments"][0]
                source.update(
                    page=first["page"],
                    text=" ".join(part["text"] for part in source["segments"]),
                    line_start=first["line_start"],
                    line_end=first["line_end"],
                    quads=first["quads"],
                )
    return result
