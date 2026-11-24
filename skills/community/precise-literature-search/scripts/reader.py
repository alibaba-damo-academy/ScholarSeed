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

TEXT_DIRECTORY = "work-reading"
EXTRACTION_FILE = "work-reading/extraction.json"
MANIFEST_FILE = "downloads/manifest.json"


def extract(run: Path) -> dict:
    manifest_path = run / MANIFEST_FILE
    entries = [
        entry
        for entry in read_json(manifest_path)["papers"]
        if entry["status"] == "downloaded" and entry.get("storage") != MANAGED_STORAGE
    ]
    for entry in entries:
        if not verified_manifest_download(entry, run):
            raise ValueError(
                f"Verified local PDF required for {entry['paper_id']}; restore it through the authorized acquisition route"
            )
    result = {
        "manifest_sha256": sha256(filesystem_path(manifest_path).read_bytes()).hexdigest(),
        "papers": [],
    }
    for entry in entries:
        payload = filesystem_path(
            resolve_under_run(run, entry["file_path"], "local PDF")
        ).read_bytes()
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
    print(json.dumps(extract(args.run_dir), ensure_ascii=False))


if __name__ == "__main__":
    main()
