#!/usr/bin/env scholarseed-skill-python
"""Inspect recorded original evidence; expand PDF pages only for evidence gaps."""

from __future__ import annotations

import argparse
import io
import json
from hashlib import sha256
from pathlib import Path

from evidence import original_pages
from io_utils import atomic_write_json, utc_now
from l1 import evidence_asset
from post_open_gate import MANAGED_STORAGE
from process_control import cancellation_scope
from pypdf import PdfReader
from reading import citation_evidence
from run_state import read_state, report_catalog
from stage_guard import require_worker, serialized
from task_binding import activation_request

from service.literature.persistence.files import read_scoped_file
from service.literature.service.analysis import MAX_PDF_BYTES

FINAL_STAGE = "final-report"
LEASE_FILE = "stage-lease.json"
CHECK_KEY = "evidence_checks"
PAGE_RADIUS = 1
MAX_PAGES = 4
PAGE_CHARS = 10000
MAX_SOURCES = 12
MAX_OUTPUT_CHARS = 60000
RECORDED_ORIGINAL = "recorded_original"
PDF_PAGES = "pdf_pages"


def extract_pages(run: Path, paper: dict, entry: dict, documents: dict, page_cache: dict) -> list:
    revision = paper["revision"]
    if paper.get("storage") == MANAGED_STORAGE:
        key = (paper["paper_id"], revision)
        if key not in documents:
            workspace = activation_request(run)["request"]["workspace"]
            with cancellation_scope() as check_cancelled:
                asset = evidence_asset(
                    run,
                    workspace,
                    paper["paper_id"],
                    revision,
                    paper["language"],
                    check_cancelled=check_cancelled,
                )
            documents[key] = asset["source_snapshot"]["fragments"]
        anchors = entry["pages"]
        if len(anchors) > MAX_PAGES:
            raise ValueError("evidence spans too many pages for a targeted check")
        excerpts = []
        for page in anchors:
            text = "\n".join(
                fragment["text"]
                for fragment in documents[key].values()
                if page in original_pages(fragment.get("pages") or ())
            )
            excerpts.append(
                {
                    "page": page,
                    "text": text[:PAGE_CHARS],
                    "truncated": len(text) > PAGE_CHARS,
                    "visual_verification": False,
                }
            )
        return excerpts
    if revision not in documents:
        payload = read_scoped_file(run, paper["file_path"], MAX_PDF_BYTES)
        if "sha256:" + sha256(payload).hexdigest() != revision:
            raise ValueError("targeted check PDF no longer matches its evidence revision")
        documents[revision] = PdfReader(io.BytesIO(payload))
    document = documents[revision]
    anchors = entry["pages"]
    if any(page > len(document.pages) for page in anchors):
        raise ValueError("targeted evidence page is outside the same PDF")
    if len(anchors) > MAX_PAGES:
        raise ValueError("evidence spans too many pages for a targeted check")
    neighbors = [
        page + delta
        for page in anchors
        for delta in range(-PAGE_RADIUS, PAGE_RADIUS + 1)
        if 1 <= page + delta <= len(document.pages)
    ]
    pages = list(dict.fromkeys([*anchors, *neighbors]))[:MAX_PAGES]
    texts = []
    for page in pages:
        key = (revision, page)
        if key not in page_cache:
            page_cache[key] = document.pages[page - 1].extract_text() or ""
        text = page_cache[key]
        texts.append(
            {
                "page": page,
                "text": text[:PAGE_CHARS],
                "truncated": len(text) > PAGE_CHARS,
                "visual_verification": False,
            }
        )
    return texts


@serialized
def inspect_sources(run: Path, token: str, sources: list[str], *, pdf_pages: bool = False) -> dict:
    if not sources or len(sources) > MAX_SOURCES:
        raise ValueError(f"inspect 1..{MAX_SOURCES} key evidence sources per call")
    lease = require_worker(run, FINAL_STAGE, token, verify_inputs=True)
    _, catalog, _ = report_catalog(run, read_state(run))
    requested = []
    for source in dict.fromkeys(sources):
        number, separator, evidence_id = source.partition(":")
        if not separator or not number.isdecimal():
            raise ValueError("source must be citation-number:evidence-id")
        paper, entry = citation_evidence(catalog, int(number), evidence_id)
        requested.append((int(number), paper, entry))
    documents, page_cache, outputs, receipts = {}, {}, [], {}
    output_size = 0
    for number, paper, entry in requested:
        mode = PDF_PAGES if pdf_pages else RECORDED_ORIGINAL
        texts = extract_pages(run, paper, entry, documents, page_cache) if pdf_pages else []
        available = (
            all(
                any(item["page"] == page and item["text"].strip() for item in texts)
                for page in entry["pages"]
            )
            if pdf_pages
            else bool(entry["text"].strip())
        )
        receipts[entry["evidence_id"]] = {
            "paper_id": paper["paper_id"],
            "revision": paper["revision"],
            "pages": [item["page"] for item in texts] if pdf_pages else entry["pages"],
            "inspection_mode": mode,
            "text_available": available,
            "inspected_at": utc_now(),
            "semantic_verification": False,
        }
        outputs.append(
            {
                "citation": number,
                "evidence_id": entry["evidence_id"],
                "attribution": entry["attribution"],
                "inspection_mode": mode,
                "original": entry,
                "pages": texts,
                "notice": "Compare the claim, author attribution, setting, cost and direction. "
                "Reuse the recorded original and context; add --pdf only if insufficient. "
                "Text extraction does not verify table layout or image pixels. "
                "Qualify or omit unsupported claims; inspect a needed table visually.",
            }
        )
        output_size += len(json.dumps(outputs[-1], ensure_ascii=False))
        if output_size > MAX_OUTPUT_CHARS:
            raise ValueError("targeted check output too large; request fewer sources per call")
    require_worker(run, FINAL_STAGE, token, verify_inputs=True)
    lease.setdefault(CHECK_KEY, {}).update(receipts)
    atomic_write_json(run / LEASE_FILE, lease)
    return {"sources": outputs}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-dir", required=True, type=Path)
    parser.add_argument("--token", required=True)
    parser.add_argument("--source", action="append", required=True)
    parser.add_argument(
        "--pdf", action="store_true", help="Expand same-PDF pages for insufficient evidence"
    )
    args = parser.parse_args()
    print(
        json.dumps(
            inspect_sources(args.run_dir, args.token, args.source, pdf_pages=args.pdf),
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
