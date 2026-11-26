"""Select original evidence and render deterministic reading artifacts."""

from __future__ import annotations

import html
import re

from evidence import CJK, EVIDENCE_VERSION, evidence_row

STRUCTURED = "structured"
OUTCOME_FILE = "reading-outcome.json"
SUMMARY_FILE = "paper_summary.md"
L1_BUNDLE_DIR = "work-reading/l1"
EVIDENCE_WORKERS = 4
SUMMARY_CHARS = 240
CITATIONS = re.compile(r"\[(\d+(?:\s*,\s*\d+)*)\]")
SENTENCE = re.compile(r"\[@(\d+):(e_[0-9a-f]{24})(!)?\]")
SOURCE_LINK = re.compile(r"\[(\d+)\]\(#(e_[0-9a-f]{24})\)")
SUMMARY_NOTES = 3
INDEX_START = "<!-- evidence-index:start -->"
INDEX_END = "<!-- evidence-index:end -->"
ABSTRACT_HEADING = re.compile(
    r"^##\s+(?:高度相关但未获得全文的文献（摘要级提醒）|"
    r"Highly relevant papers without full text \(abstract-level alerts\))\s*$",
    re.MULTILINE,
)


def inline(text: str) -> str:
    return (
        html.escape(" ".join(text.split()))
        .replace("\\", "\\\\")
        .replace("[", "\\[")
        .replace("]", "\\]")
    )


def context_preview(context: list[dict], chinese: bool) -> str:
    previous_label, following_label = ("前文", "后文") if chinese else ("Before", "After")
    parts = []
    for relation, candidates, label in (
        ("before", reversed(context), previous_label),
        ("after", iter(context), following_label),
    ):
        closest = next((item for item in candidates if item["relation"] == relation), None)
        if closest is None:
            continue
        text = closest["text"]
        truncated = len(text) > SUMMARY_CHARS or closest["truncated"]
        if relation == "before":
            excerpt = ("…" if truncated else "") + text[-SUMMARY_CHARS:]
        else:
            excerpt = text[:SUMMARY_CHARS] + ("…" if truncated else "")
        parts.append(f"{label}: {inline(excerpt)}")
    return " / ".join(parts)


def render_summary(outcome: dict) -> str:
    chinese = outcome.get("language") == "zh"
    heading = "# 论文证据摘要" if chinese else "# Paper evidence summary"
    notice = (
        "以下为程序选出的原文摘录，不代表通读或已核实论点。"
        if chinese
        else "Automatically selected original excerpts; not a whole-paper read or claim verification."
    )
    lines = [heading, "", notice, ""]
    if not outcome["papers"]:
        lines.append("没有已核验全文。" if chinese else "No verified full text was available.")
    for paper in outcome["papers"]:
        title = inline(paper["title"])
        if paper.get("evidence_version") == EVIDENCE_VERSION:
            lines.extend([f"## {title}", ""])
            for note in paper.get("l1_fields", [])[:SUMMARY_NOTES]:
                value = note["value"] if isinstance(note["value"], str) else str(note["value"])
                links = " ".join(
                    f"[{position + 1}](#{source_id})"
                    for position, source_id in enumerate(note["evidence_ids"])
                )
                note_label = "L1 笔记，未核验" if chinese else "L1 note, unverified"
                lines.append(
                    f"- {note_label} ({inline(note['path'])}): {inline(value[:SUMMARY_CHARS])}"
                    f"{'…' if len(value) > SUMMARY_CHARS else ''} {links}"
                )
            for entry in paper["evidence"]:
                source_id = entry["evidence_id"]
                role = (
                    {
                        "own_work": "自身工作",
                        "related_work": "相关工作",
                        "unresolved": "归属待核验",
                    }[entry["attribution"]]
                    if chinese
                    else entry["attribution"]
                )
                pages = ", ".join(map(str, entry["pages"]))
                quote = entry["text"][:SUMMARY_CHARS]
                if len(entry["text"]) > SUMMARY_CHARS or entry["truncated"]:
                    quote += "…"
                lines.extend(
                    [f'<a id="{source_id}"></a>', f"- **{role} · p. {pages}** — {inline(quote)}"]
                )
                nearby = context_preview(entry.get("context", []), chinese)
                if nearby:
                    label = "上下文（节选）" if chinese else "Context (abridged)"
                    lines.append(f"  {label}: {nearby}")
            if not paper["evidence"]:
                lines.append("没有可定位原文。" if chinese else "No locatable original text.")
            if paper.get("selection", {}).get("truncated"):
                lines.append(
                    "证据有截断，详见 JSON。" if chinese else "Evidence truncated; see JSON."
                )
            lines.append("")
            continue
        if not paper["evidence"]:
            message = "没有可定位的原文文本。" if chinese else "No locatable original text."
            lines.append(f"- **{title}** — {message}")
            continue
        first = paper["evidence"][0]
        pages = ", ".join(map(str, first["pages"]))
        quote = first["text"][:SUMMARY_CHARS]
        if len(first["text"]) > SUMMARY_CHARS or first["truncated"]:
            quote += "…"
        label = "页" if chinese else "p."
        lines.append(f"- **{title}** ({label} {pages}) — {inline(quote)}")
    return "\n".join(lines).rstrip() + "\n"


def manifest_bindings(outcome: dict, rows: list) -> dict:
    if not isinstance(rows, list):
        raise ValueError("download manifest requires a papers array")
    entries = {}
    for entry in rows:
        if not isinstance(entry, dict) or not isinstance(entry.get("paper_id"), str):
            raise ValueError("invalid download manifest paper identity")
        if entry.get("status") != "downloaded":
            continue
        if entry["paper_id"] in entries:
            raise ValueError("ambiguous download manifest paper identity")
        entries[entry["paper_id"]] = entry
    actual = [paper["paper_id"] for paper in outcome["papers"]]
    if len(actual) != len(entries) or set(actual) != entries.keys():
        raise ValueError("reading outcome does not cover exactly the downloaded papers")
    if outcome.get("evidence_mode") == STRUCTURED:
        for paper in outcome["papers"]:
            entry = entries[paper["paper_id"]]
            if (
                paper["title"] != entry.get("title")
                or paper["file_path"] != entry.get("file_path")
                or (paper.get("storage") or "run") != (entry.get("storage") or "run")
                or paper.get("ref") != entry.get("ref")
                or ((entry.get("storage") == "managed" or entry.get("revision") is not None)
                    and paper["revision"] != entry.get("revision"))
            ):
                raise ValueError("structured evidence differs from its manifest identity")
    return entries


def citation_catalog(outcomes: list[dict]) -> dict[int, dict]:
    unique = {}
    for outcome in outcomes:
        for paper in outcome["papers"]:
            if paper["status"] == "readable":
                unique[(paper["paper_id"], paper.get("revision"))] = paper
    return dict(enumerate(unique.values(), start=1))


def render_references(body: str, catalog: dict[int, dict], language: str) -> str:
    body = without_evidence_index(body)
    body = render_sentence_citations(body, catalog)
    cited = dict.fromkeys(
        int(number) for group in CITATIONS.findall(body) for number in group.split(",")
    )
    if set(cited) - catalog.keys():
        raise ValueError("final report cites a paper outside the evidence catalog")
    references = []
    for number in cited:
        paper = catalog[number]
        title = paper.get("title") or paper["paper_id"]
        references.append(f"[{number}] {inline(paper.get('bibliography') or title)}")
    entries = []
    for number, evidence_id in dict.fromkeys(
        (int(match[1]), match[2]) for match in SOURCE_LINK.finditer(body)
    ):
        paper, excerpt = citation_evidence(catalog, number, evidence_id)
        pages = ", ".join(map(str, excerpt["pages"]))
        entries.extend(
            [
                f'<a id="{evidence_id}"></a>',
                f"**{inline(paper['title'])} · p. {pages} · {excerpt['attribution']}**",
                "",
                f"> {inline(excerpt['text'][:SUMMARY_CHARS])}"
                f"{'…' if len(excerpt['text']) > SUMMARY_CHARS or excerpt['truncated'] else ''}",
                "",
            ]
        )
    if entries:
        label = "## 引用证据定位" if language == "zh" else "## Cited original evidence"
        index = "\n".join([INDEX_START, label, "", *entries, INDEX_END])
        alert = ABSTRACT_HEADING.search(body)
        if alert:
            body = body[: alert.start()].rstrip() + "\n\n" + index + "\n\n" + body[alert.start() :]
        else:
            body = body.rstrip() + "\n\n" + index
    heading = "## 参考资料" if language == "zh" else "## References"
    return body.rstrip() + "\n\n" + heading + "\n\n" + "\n\n".join(references) + "\n"


def without_evidence_index(body: str) -> str:
    if INDEX_START not in body and INDEX_END not in body:
        return body
    if body.count(INDEX_START) != 1 or body.count(INDEX_END) != 1:
        raise ValueError("invalid generated evidence index")
    start, end = body.index(INDEX_START), body.index(INDEX_END)
    if end < start:
        raise ValueError("invalid generated evidence index")
    return body[:start].rstrip() + "\n\n" + body[end + len(INDEX_END) :].lstrip()


def citation_evidence(catalog: dict, number: int, evidence_id: str) -> tuple[dict, dict]:
    paper = catalog.get(number)
    if paper is None:
        raise ValueError("sentence citation names a paper outside the evidence catalog")
    entry = next(
        (entry for entry in paper.get("evidence", []) if entry.get("evidence_id") == evidence_id),
        None,
    )
    if entry is None:
        raise ValueError("sentence citation names missing evidence or another PDF revision")
    return paper, entry


def render_sentence_citations(body: str, catalog: dict) -> str:
    def substitute(match: re.Match) -> str:
        number, evidence_id = int(match[1]), match[2]
        citation_evidence(catalog, number, evidence_id)
        return f"[{number}](#{evidence_id})"

    rendered = SENTENCE.sub(substitute, body)
    if "[@" in rendered:
        raise ValueError("invalid sentence evidence citation")
    for match in SOURCE_LINK.finditer(rendered):
        citation_evidence(catalog, int(match[1]), match[2])
    plain = SOURCE_LINK.sub("", rendered)
    for group in CITATIONS.findall(plain):
        for number in map(int, group.split(",")):
            if catalog.get(number, {}).get("evidence_version") == EVIDENCE_VERSION:
                raise ValueError("use sentence evidence citations, not paper-only numbers")
    return rendered


def validate_targeted_checks(body: str, catalog: dict, checks: dict) -> None:
    body = without_evidence_index(body)
    for match in SENTENCE.finditer(body):
        if not match[3]:
            continue
        number, evidence_id = int(match[1]), match[2]
        paper, _ = citation_evidence(catalog, number, evidence_id)
        receipt = checks.get(evidence_id, {})
        if (
            receipt.get("revision") != paper["revision"]
            or receipt.get("paper_id") != paper["paper_id"]
            or not receipt.get("pages")
            or not receipt.get("text_available")
        ):
            raise ValueError("key conclusion requires a targeted same-PDF evidence check")
