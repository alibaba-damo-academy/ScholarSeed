#!/usr/bin/env scholarseed-skill-python
"""Import an independent search result without interpreting AS tools or state."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import tempfile
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'lib'))

from platform_io import file_lock
from task_contract import atomic_json, read_request
from strategy import PROVIDED_ONLY


def search_metadata(path: Path) -> tuple[bytes, int]:
    raw = path.read_bytes()
    metadata = json.loads(raw)
    papers = metadata.get("papers") if isinstance(metadata, dict) else None
    if not isinstance(papers, list) or not papers or any(
        not isinstance(p, dict) or not str(p.get("title") or "").strip() for p in papers
    ):
        raise ValueError("metadata.json must contain a non-empty papers[] with titles")
    return raw, len(papers)


def import_receipt(metadata: Path, count: int) -> dict:
    return {"stage": "retrieval_import", "status": "SUCCESS", "status_reason": "",
            "papers_found": count, "metadata": str(metadata)}


def resume_import(output: Path) -> dict:
    metadata = output / "metadata.json"
    snapshot = output / "as_run" / "metadata.json"
    if metadata.is_file():
        _, count = search_metadata(metadata)
        return import_receipt(metadata, count)
    if not (output / "as_run").exists():
        return {"stage": "retrieval_import", "status": "ABSENT", "papers_found": 0}
    raw, count = search_metadata(snapshot)
    digest = hashlib.sha256(raw).hexdigest()
    manifest = output / "search_import.json"
    if manifest.exists():
        data = json.loads(manifest.read_bytes())
        if not isinstance(data, dict) or data.get("metadata_sha256") != digest:
            raise ValueError("saved search result does not match its import receipt")
    else:
        atomic_json(manifest, {
            "source_dir": None, "snapshot_dir": "as_run",
            "metadata_sha256": digest, "selected_count": count,
        })
    with tempfile.TemporaryDirectory(prefix=".search-import-", dir=output) as tmp:
        staged = Path(tmp) / metadata.name
        staged.write_bytes(raw)
        staged.rename(metadata)
    return import_receipt(metadata, count)


def import_result(source: Path | None, workspace: Path) -> dict:
    workspace = workspace.resolve()
    if (workspace/'01_input/writing_request.json').exists() and read_request(workspace).get('sources',{}).get('policy')==PROVIDED_ONLY:
        raise ValueError('provided_only forbids importing externally discovered papers')
    output = workspace / "02_retrieval"
    with file_lock(workspace / "_status/search-import.lock"):
        if source is None:
            return resume_import(output)
        return import_new(source.resolve(), output)


def import_new(source: Path, output: Path) -> dict:
    if source == output or output in source.parents or source in output.parents:
        raise ValueError("source must be separate from 02_retrieval")
    raw, count = search_metadata(source / "metadata.json")
    # Preserve the whole opaque run, including future AS trace formats. No AS
    # imports, configured paths, or source-specific tool calls belong here.
    destinations = ["as_run", "metadata.json", "search_import.json",
                    "selected_paper.json", "retrieval_report.json", "pipeline_status.json"]
    if any((output / name).exists() for name in destinations):
        raise ValueError("02_retrieval already contains a search or corpus; use a fresh workspace")
    output.mkdir(parents=True, exist_ok=True)
    manifest = {
        "source_dir": str(source), "snapshot_dir": "as_run",
        "metadata_sha256": hashlib.sha256(raw).hexdigest(),
        "selected_count": count,
    }
    with tempfile.TemporaryDirectory(prefix=".search-import-", dir=output) as tmp:
        stage = Path(tmp)
        shutil.copytree(source, stage / "as_run")
        if (stage / "as_run" / "metadata.json").read_bytes() != raw:
            raise ValueError("search output changed during import; wait for AS to finish")
        (stage / "metadata.json").write_bytes(raw)
        (stage / "search_import.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        for name in ("as_run", "search_import.json", "metadata.json"):
            (stage / name).rename(output / name)
    return import_receipt(output / "metadata.json", count)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    selection = parser.add_mutually_exclusive_group(required=True)
    selection.add_argument("--source")
    selection.add_argument("--resume", action="store_true")
    parser.add_argument("--workspace", required=True)
    args = parser.parse_args()
    try:
        status = import_result(Path(args.source) if args.source else None, Path(args.workspace))
    except (OSError, ValueError) as exc:
        status = {"stage": "retrieval_import", "status": "FAILED", "status_reason": str(exc)}
    print(json.dumps(status, ensure_ascii=False))
    return int(status["status"] == "FAILED")


if __name__ == "__main__":
    raise SystemExit(main())
