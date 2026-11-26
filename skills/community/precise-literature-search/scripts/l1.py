#!/usr/bin/env scholarseed-skill-python
"""Generate revision-bound L1 and original evidence for a frozen download batch."""

from __future__ import annotations

import argparse
import json
import subprocess
from concurrent.futures import ThreadPoolExecutor, wait
from functools import partial
from hashlib import sha256
from pathlib import Path, PurePath
from typing import Callable

from evidence import FIELD_LIMITS
from filesystem import canonical_path, filesystem_path
from io_utils import atomic_write_json, read_json
from platform_support import posix_form
from post_open_gate import MANAGED_STORAGE, verified_manifest_download
from process_control import SIGNAL_INTERVAL_SECONDS, cancellation_scope, run_cancellable
from reading import EVIDENCE_WORKERS, L1_BUNDLE_DIR, OUTCOME_FILE, STRUCTURED, evidence_row
from run_state import read_state
from stage_guard import contained, digest, require_worker, serialized
from task_binding import activation_request

from service.literature.service.knowledge import project_knowledge

READING_STAGE = "READING"
READING_LEASE = "reading"
MANIFEST_FILE = "downloads/manifest.json"
MAX_CONCURRENCY = EVIDENCE_WORKERS
L1_TIMEOUT_SECONDS = 45 * 60
CLI = "scholarseed-cli"


def evidence_asset(
    run: Path,
    workspace: str,
    paper_id: str,
    revision: str,
    language: str,
    *,
    check_cancelled: Callable[[], None],
) -> dict:
    request = {"run": workspace, "paper_id": paper_id, "revision": revision, "language": language}
    receipt = run_cancellable(
        [CLI, "literature", "l1", "--json", json.dumps(request, ensure_ascii=False)],
        cwd=run,
        capture_output=True,
        timeout=L1_TIMEOUT_SECONDS,
        check_cancelled=check_cancelled,
    )
    response = json.loads(receipt.stdout)
    if receipt.returncode or response.get("ok") is not True:
        raise ValueError(str(response.get("error") or "precise_l1_generation_failed"))
    if response.get("paper_id") != paper_id or response.get("revision") != revision:
        raise ValueError("precise_l1_receipt_binding_mismatch")
    resource = Path(response["bundle"])
    if resource.parent.as_posix() != L1_BUNDLE_DIR or resource.suffix != ".json":
        raise ValueError("precise_l1_bundle_path_invalid")
    binary = filesystem_path(contained(run, resource.as_posix())).read_bytes()
    if sha256(binary).hexdigest() != response.get("bundle_sha256"):
        raise ValueError("precise_l1_bundle_changed")
    asset = json.loads(binary)
    if asset["source_snapshot"].get("source_revision") != revision:
        raise ValueError("precise_l1_bundle_revision_mismatch")
    if asset.get("l1", {}).get("extraction_quality", {}).get("status") != "READY":
        raise ValueError("precise_l1_generation_incomplete")
    return asset


def frozen_input_digest(frozen: dict, relative: PurePath) -> str | None:
    return frozen.get(posix_form(relative)) or frozen.get(str(relative))


def select_evidence(
    entry: dict,
    *,
    run: Path,
    workspace: str,
    question: str,
    language: str,
    frozen: dict,
    check_cancelled: Callable[[], None],
) -> dict:
    paper_id = entry["paper_id"]
    row = {key: entry.get(key) for key in ("paper_id", "title", "file_path", "storage", "ref")}
    if entry.get("storage") == MANAGED_STORAGE:
        revision = entry["revision"]
    else:
        file_digest = frozen_input_digest(frozen, Path(entry["file_path"]))
        if not file_digest:
            raise ValueError("every local evidence PDF must be frozen by the reading stage")
        revision = "sha256:" + file_digest
    row.update(revision=revision, l1_status="ready", language=language)
    try:
        asset = evidence_asset(
            run, workspace, paper_id, revision, language, check_cancelled=check_cancelled
        )
    except (OSError, ValueError, TypeError, KeyError, subprocess.TimeoutExpired) as error:
        raise ValueError(f"L1 generation failed for {paper_id}: {error}") from error
    coverage = asset.get("metadata", {}).get("coverage", {})
    if coverage:
        row["parse_coverage"] = {
            key: coverage.get(key) for key in ("total_pages", "unavailable_pages", "complete")
        }
    projection = {"fields": [], "truncated": False}
    for group, limit in FIELD_LIMITS.items():
        projected = project_knowledge(
            asset,
            revision,
            [group],
            0,
            limit,
            document_title=row["title"],
            question=question,
            field_paths=["card", "common_fields"],
        )
        projection["fields"].extend(
            {**field, "group": group} for field in projected.get("fields", [])
        )
        projection["truncated"] |= bool(projected.get("truncated"))
    return evidence_row(row, projection, asset["source_snapshot"], question)


@serialized
def run_batch(
    run: Path, language: str, question: str, *, token: str, concurrency: int = MAX_CONCURRENCY
) -> dict:
    if not 1 <= concurrency <= MAX_CONCURRENCY:
        raise ValueError(f"L1 concurrency must be in 1..{MAX_CONCURRENCY}")
    run = canonical_path(run)
    state = read_state(run)
    if state["status"] != READING_STAGE:
        raise ValueError("L1 evidence requires the active reading stage")
    lease = require_worker(run, READING_LEASE, token, verify_inputs=True)
    manifest = digest(contained(run, MANIFEST_FILE))
    entries = [
        entry
        for entry in read_json(contained(run, MANIFEST_FILE))["papers"]
        if entry["status"] == "downloaded"
    ]
    if len({entry["paper_id"] for entry in entries}) != len(entries) or not all(
        verified_manifest_download(entry, run) for entry in entries
    ):
        raise ValueError("L1 requires an unambiguous, verified download manifest")
    workspace = activation_request(run)["request"]["workspace"]
    with (
        cancellation_scope() as check_cancelled,
        ThreadPoolExecutor(max_workers=concurrency) as executor,
    ):
        select = partial(
            select_evidence,
            run=run,
            workspace=workspace,
            question=question,
            language=language,
            frozen=lease["input_sha256"],
            check_cancelled=check_cancelled,
        )
        futures = [executor.submit(select, entry) for entry in entries]
        papers = []
        for future in futures:
            while not future.done():
                wait((future,), timeout=SIGNAL_INTERVAL_SECONDS)
                check_cancelled()
            papers.append(future.result())
        check_cancelled()
    if digest(contained(run, MANIFEST_FILE)) != manifest:
        raise ValueError("L1 manifest changed while preparing evidence")
    require_worker(run, READING_LEASE, token, verify_inputs=True)
    result = {
        "schema_version": "1.0",
        "evidence_mode": STRUCTURED,
        "language": language,
        "run_id": state["run_id"],
        "search_round": state["search_round"],
        "manifest_sha256": manifest,
        "papers": papers,
    }
    atomic_write_json(run / OUTCOME_FILE, result)
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-dir", required=True, type=Path)
    parser.add_argument("--language", choices=("en", "zh"), default="en")
    parser.add_argument("--question", required=True)
    parser.add_argument("--token", required=True)
    parser.add_argument("--concurrency", type=int, default=MAX_CONCURRENCY)
    args = parser.parse_args()
    result = run_batch(
        args.run_dir, args.language, args.question, token=args.token, concurrency=args.concurrency
    )
    print(
        json.dumps(
            {
                OUTCOME_FILE: str(args.run_dir / OUTCOME_FILE),
                "papers": [
                    {
                        "paper_id": row["paper_id"],
                        "status": row["status"],
                        "l1_status": row["l1_status"],
                    }
                    for row in result["papers"]
                ],
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
