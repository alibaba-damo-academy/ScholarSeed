"""Render bounded overviews and memory tool responses."""

from __future__ import annotations

import html
import json
import re
from collections.abc import Iterable, Mapping
from typing import Any

from service.memory.domain.model import DIMENSIONS, require


def render_memory_display(value: Mapping[str, Any]) -> str:
    """Render compact, escaped JSON for injection into the agent context."""
    return (
        json.dumps(value, ensure_ascii=False, separators=(",", ":"))
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
    )


OVERVIEW_FILENAME = "MEMORY.md"
OVERVIEW_FORMAT = "markdown"


OVERVIEW_HEADINGS = {
    "personal_context": "Personal Background",
    "collaboration_process": "Collaboration process",
    "research_question": "Research Focus",
    "research_implementation": "Research Arrangements and Progress",
    "output_requirements": "Output requirements",
}


def _markdown_text(text: str) -> str:
    """Keep remembered prose literal rather than allowing it to create document structure."""
    text = html.escape(text, quote=False)
    text = re.sub(r"([\\`*_[\]#|~])", r"\\\1", text)
    return re.sub(r"(?m)^(\s*)([-+] |[0-9]+[.)] )", r"\1\\\2", text)


def overview_groups(items):
    """Group by the recorded task identity, preserving order and revision-bound references."""
    groups = {dimension: {} for dimension in DIMENSIONS}
    for item in items:
        title = item.get("task_title")
        text = item["text"].removeprefix(title + "：") if title else item["text"]
        groups[item["dimension"]].setdefault(title, []).append({**item, "text": text})
    ordered = []
    for dimension, by_title in groups.items():
        # Unscoped bullets must precede task subheadings in Markdown.
        for title in sorted(by_title, key=lambda name: name is not None):
            ordered.append({"dimension": dimension, "title": title, "items": by_title[title]})
    return ordered


def render_overview(
    revision: int, items: Iterable[Mapping[str, Any]], *, namespace: str = ""
) -> str:
    """Render one heading per dimension and task; retain each bullet's original read reference."""
    lines = ["# Research memory overview", "", f"Revision: {revision}"]
    previous = None
    for group in overview_groups(items):
        dimension = group["dimension"]
        if dimension != previous:
            lines.extend(["", f"## {OVERVIEW_HEADINGS[dimension]}"])
            previous = dimension
        if group["title"]:
            heading = " ".join(group["title"].splitlines())
            lines.extend(["", "### " + _markdown_text(heading)])
        lines.append("")
        for item in group["items"]:
            prose = _markdown_text(item["text"]).replace("\n", "\n  ")
            if item.get("ref"):
                ref = item["ref"]
                if re.fullmatch(r"m[0-9]+", ref):
                    if namespace == "global":
                        ref = "g" + ref[1:]
                    elif namespace.startswith("project-v3:"):
                        ref = "p" + ref[1:]
                prose += " (" + _markdown_text(ref) + ")"
            elif item.get("support_record_ids"):
                refs = ", ".join(
                    _markdown_text(("g:" if namespace == "global" else "") + key)
                    for key in item["support_record_ids"]
                )
                prose += f" (Supporting records: {refs})"
            lines.append("- " + prose)
    return "\n".join(lines) + "\n"


def overview_text_characters(items: Iterable[Mapping[str, Any]]) -> int:
    """Count Unicode characters in the overview prose before JSON escaping."""
    return sum(len(item["text"]) for item in items)


def compose_overview(
    revision: int,
    items: Iterable[Mapping[str, Any]],
    budget: int,
) -> dict[str, Any]:
    """Display the complete accepted overview; never drop items to fit."""
    require(type(budget) is int and budget >= 0, "overview_budget_invalid")
    projected = []
    for item in items:
        visible = {key: item[key] for key in ("dimension", "text")}
        if "task_title" in item:
            visible["task_title"] = item["task_title"]
        if item.get("ref"):
            visible["ref"] = item["ref"]
        elif "support_record_ids" in item:
            # Old published rows may predate overview aliases. Expose their
            # canonical references without inventing an m-alias read_memory lacks.
            visible["support_record_ids"] = list(item["support_record_ids"])
        projected.append(visible)
    require(overview_text_characters(projected) <= budget, "summary_too_large")
    return {"revision": revision, "items": projected}
