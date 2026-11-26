#!/usr/bin/env scholarseed-skill-python
"""Extract every page of verified local PDFs; extraction is not model reading."""

from __future__ import annotations

import argparse
import io
import json
from hashlib import sha256
from pathlib import Path

from filesystem import filesystem_path
from io_utils import atomic_write_json, atomic_write_text, read_json
from post_open_gate import MANAGED_STORAGE, resolve_under_run, verified_manifest_download
from pypdf import PdfReader
from validate_json import ContractError, download_manifest_papers

from service.literature.persistence.files import read_scoped_file
from service.literature.service.analysis import MAX_PDF_BYTES

TEXT_DIRECTORY = "work-reading"
EXTRACTION_FILE = "work-reading/extraction.json"
MANIFEST_FILE = "downloads/manifest.json"


def extract(run: Path) -> dict:
    manifest_path = run / MANIFEST_FILE
    entries = []
    for index, entry in enumerate(download_manifest_papers(read_json(manifest_path))):
        if entry["status"] != "downloaded" or entry.get("storage") == MANAGED_STORAGE:
            continue
        paper_id = entry.get("paper_id")
        if not isinstance(paper_id, str) or not paper_id.strip():
            raise ContractError(f"papers[{index}].paper_id must be a non-empty string")
        if not verified_manifest_download(entry, run):
            raise ValueError(
                f"Verified local PDF required for {paper_id}; restore it through the authorized acquisition route"
            )
        entries.append(entry)
    result = {
        "manifest_sha256": sha256(filesystem_path(manifest_path).read_bytes()).hexdigest(),
        "papers": [],
    }
    for entry in entries:
        payload = read_scoped_file(run, entry["file_path"], MAX_PDF_BYTES)
        revision = "sha256:" + sha256(payload).hexdigest()
        record = {
            "paper_id": entry["paper_id"],
            "file_path": entry["file_path"],
            "revision": revision,
            "page_count": 0,
            "text_pages": 0,
            "unavailable_pages": [],
            "errors": [],
            "text_path": None,
        }
        sections = []
        try:
            document = PdfReader(io.BytesIO(payload))
            record["page_count"] = len(document.pages)
            for number, page in enumerate(document.pages, start=1):
                try:
                    text = (page.extract_text() or "").strip()
                except Exception as error:
                    text = ""
                    record["errors"].append(f"page {number}: {type(error).__name__}")
                if text:
                    record["text_pages"] += 1
                else:
                    record["unavailable_pages"].append(number)
                sections.append(
                    f"## Page {number}\n\n{text or '[No extractable text; visual reading required]'}\n"
                )
        except Exception as error:
            record["errors"].append(f"PDF extraction failed: {type(error).__name__}")
        if sections:
            relative = f"{TEXT_DIRECTORY}/{sha256(entry['paper_id'].encode()).hexdigest()}.txt"
            atomic_write_text(resolve_under_run(run, relative, "reading text"), "\n".join(sections))
            record["text_path"] = relative
        result["papers"].append(record)
    atomic_write_json(resolve_under_run(run, EXTRACTION_FILE, "extraction report"), result)
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-dir", required=True, type=Path)
    args = parser.parse_args()
    try:
        result = extract(args.run_dir)
    except (OSError, ValueError) as error:
        parser.exit(2, f"{parser.prog}: {error}\n")
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
