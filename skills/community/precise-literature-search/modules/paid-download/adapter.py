#!/usr/bin/env scholarseed-skill-python
"""Adapt a user-provided paper-dl CLI to the paid-download contract."""

from __future__ import annotations

import argparse
import errno
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from importlib.util import find_spec
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlparse, urlsplit

if (SKILL_SCRIPTS := str(Path(__file__).resolve().parents[2] / "scripts")) not in sys.path[:1]:
    sys.path.insert(0, SKILL_SCRIPTS)

from download_access import download_access
from embedded import ZOTERO_MODE
from embedded import EmbeddedBrowserPool as BrowserPool
from embedded import abandon, browser_work_root, validate_config
from filesystem import (
    WINDOWS,
    WINDOWS_PATH_BUDGET,
    canonical_path,
    filesystem_path,
    ordinary_windows_path,
    path_exists,
    windows_path_length,
    windows_worst_path_length,
)
from io_utils import (
    atomic_write_json,
    atomic_write_text,
    read_json,
    title_pdf_relative_path,
    utc_now,
)
from leases import (
    cancellation_signals,
    run_lock,
)
from platform_support import executable_command, venv_executable
from post_open_gate import paid_pending, paper_arxiv_id
from process_control import ChildProcessCancelled
from progress import BROWSER_RELEASE_UNCONFIRMED, BROWSER_RELEASED, update_progress
from redact import redact_json, redact_text
from stage_guard import require_download
from validate_json import MANIFEST_PAPER_STATUSES

SKILL_DIR = Path(SKILL_SCRIPTS).parent
AUTODEV_SKIPPED_REASONS = {
    "blocked_captcha_or_cloudflare",
    "needs_manual_solve",
    "needs_institutional_login",
    "institute_no_access",
    "skipped_by_user",
}

INTERACTIVE_SKIPPED_REASONS = {
    "institute_no_access",
    "skipped_by_user",
}

MODES = {"interactive", "autodev"}
DOI_IDENTIFIER = re.compile(r"10\.\d{4,9}/[^\s\x00-\x1f\x7f#]+")
PAPER_TIMEOUT_SECONDS = 120.0
BROWSER_WAIT_SECONDS = 30.0
PAPER_OVERHEAD_SECONDS = 30.0
BATCH_FINALIZATION_SECONDS = 30.0
MIN_BATCH_TIMEOUT_SECONDS = 300.0
BUNDLED_WHEEL_NAME = "paper_fulltext_dl-0.1.3-py3-none-any.whl"
LIBRARY_DIRECTORY = "library"
PAPER_DL_MAX_SLUG = 120
REPORT_FILE = "report.json"
SUMMARY_FILE = "summary.md"
IDENTIFIERS_FILE = "input.txt"
LONG_PATH_STATE = "long_path_blocked"
# Env var the ScholarSeed host injects to pin the product interpreter; its
# presence means this adapter already runs under that interpreter.
PRODUCT_PYTHON_ENV = "SCHOLARSEED_PYTHON"


def paper_timeout_seconds() -> float:
    try:
        configured = float(os.getenv("PAPER_DL_PAPER_TIMEOUT", str(PAPER_TIMEOUT_SECONDS)))
        if not math.isfinite(configured) or configured <= 0:
            raise ValueError
    except ValueError as exc:
        raise ValueError("PAPER_DL_PAPER_TIMEOUT must be a positive number") from exc
    if configured > PAPER_TIMEOUT_SECONDS:
        print(
            f"PAPER_DL_PAPER_TIMEOUT capped at {PAPER_TIMEOUT_SECONDS:g} seconds", file=sys.stderr
        )
    return min(configured, PAPER_TIMEOUT_SECONDS)


def batch_timeout_seconds(paper_timeout: float, paper_count: int) -> float:
    configured = os.getenv("PAPER_DL_BATCH_TIMEOUT")
    if configured is None:
        return max(
            MIN_BATCH_TIMEOUT_SECONDS,
            (paper_timeout + PAPER_OVERHEAD_SECONDS) * paper_count + BATCH_FINALIZATION_SECONDS,
        )
    try:
        timeout = float(configured)
    except ValueError as exc:
        raise ValueError("PAPER_DL_BATCH_TIMEOUT must be a positive number") from exc
    if not math.isfinite(timeout) or timeout <= 0:
        raise ValueError("PAPER_DL_BATCH_TIMEOUT must be a positive number")
    return timeout


def resolve_under_run(run_dir: Path, value: str) -> Path:
    path = Path(value)
    return path if path.is_absolute() else run_dir / path


def require_under_run(run_dir: Path, path: Path, label: str) -> Path:
    """Containment-checked identity in ordinary form; I/O wraps at the boundary."""
    resolved = canonical_path(path)
    try:
        resolved.relative_to(canonical_path(run_dir))
    except ValueError as exc:
        raise ValueError(f"{label} must stay inside the run directory: {resolved}") from exc
    return resolved


def paper_dl_library_root() -> Path:
    """Keep vendor native paths short and isolated from other Desktop instances."""
    return browser_work_root() / LIBRARY_DIRECTORY


def ensure_paper_dl_paths_fit_budget(
    storage_dir: Path, attempt_root: Path, *, report_dir: Path | None = None
) -> None:
    """Bound the vendor's native Win32 inputs and writes, not the Skill's own archives."""
    if not WINDOWS:
        return
    slug = "i" * PAPER_DL_MAX_SLUG
    longest = max(
        windows_worst_path_length(storage_dir / slug, "metadata.json"),
        windows_path_length(attempt_root / IDENTIFIERS_FILE),
    )
    if report_dir is not None:
        longest = max(
            longest,
            windows_worst_path_length(report_dir, REPORT_FILE),
            windows_worst_path_length(report_dir, SUMMARY_FILE),
        )
    if longest > WINDOWS_PATH_BUDGET:
        raise ValueError(
            f"{LONG_PATH_STATE}: a path the external downloader writes with native "
            f"Windows calls needs up to {longest} characters, past the "
            f"{WINDOWS_PATH_BUDGET}-character limit (LongPathsEnabled is off). Move "
            "the project workspace to a shallower location such as C:\\work\\papers, "
            "or ask an administrator to enable LongPathsEnabled, then resume this "
            "run. download_recovery.py skip-and-read can also complete the run "
            "without this download batch."
        )


def normalize_identifier(value: str) -> str:
    normalized = re.sub(r"^doi:\s*", "", value.strip(), flags=re.I)
    if re.match(r"^https?://(?:dx\.)?doi\.org/", normalized, re.I):
        return urlsplit(normalized).path[1:].lower()
    return (
        normalized if normalized.lower().startswith(("https://", "http://")) else normalized.lower()
    )


def paper_needs_paid_download(paper: dict[str, Any]) -> bool:
    """Route everything except confirmed arXiv OA into paper-dl."""
    if str(paper.get("document_type", "")).strip().casefold() in {
        "blog",
        "documentation",
        "dataset",
        "web_page",
    }:
        return False
    confirmed_oa = str(paper.get("open_access", "")).strip().casefold() == "yes"
    return not (confirmed_oa and paper_arxiv_id(paper) is not None)


def report_by_input(rows: list[Any]) -> dict[str, dict[str, Any]]:
    origins: dict[str, dict[str, Any]] = {}
    value_only: dict[str, dict[str, Any]] = {}
    for row in rows:
        if not isinstance(row, dict) or not isinstance(identifier := row.get("identifier"), dict):
            continue
        original, value = identifier.get("original"), identifier.get("value")
        if isinstance(original, str) and original.strip():
            key = normalize_identifier(original)
            if DOI_IDENTIFIER.fullmatch(key) and isinstance(value, str) and value.strip():
                if normalize_identifier(value) != key:
                    continue
            origins[key] = row
        elif isinstance(value, str) and value.strip():
            value_only[normalize_identifier(value)] = row
    return value_only | origins


def paper_identifier(paper: dict[str, Any]) -> str | None:
    paper_id = paper.get("id", "")
    doi = paper.get("doi") or (paper_id if str(paper_id).lower().startswith("doi:") else None)
    if isinstance(doi, str):
        normalized = normalize_identifier(doi)
        if DOI_IDENTIFIER.fullmatch(normalized):
            return normalized
    arxiv_id = paper_arxiv_id(paper)
    if arxiv_id:
        return f"https://arxiv.org/abs/{arxiv_id}"
    for value in (paper.get("url"), paper_id):
        if not isinstance(value, str):
            continue
        candidate = value.strip()
        if re.search(r"[\s\x00-\x1f\x7f]", candidate):
            continue
        try:
            parsed = urlparse(candidate)
            if (
                parsed.scheme in {"http", "https"}
                and parsed.hostname
                and parsed.username is None
                and parsed.password is None
                and parsed.port in (None, 80, 443)
            ):
                return parsed._replace(fragment="").geturl()
        except ValueError:
            continue
    return None


def paper_action_url(paper: dict[str, Any]) -> str | None:
    """Return a non-secret article URL the user can open in the CDP browser."""
    identifier = paper_identifier(paper)
    if not identifier:
        return None
    if identifier.startswith("10."):
        return f"https://doi.org/{quote(identifier, safe='/():;._-')}"
    return urlparse(identifier)._replace(query="", fragment="").geturl()


def bundled_wheel_path() -> Path:
    return SKILL_DIR / "vendor" / BUNDLED_WHEEL_NAME


def installed_venv_executable() -> Path:
    return venv_executable(SKILL_DIR / ".venv", "paper-dl")


def resolve_paper_dl() -> tuple[list[str], Path | None, str]:
    configured = os.getenv("PAPER_DL_EXECUTABLE")
    if configured:
        candidate = Path(configured).expanduser()
        if not candidate.is_absolute():
            found = shutil.which(configured)
            if found:
                candidate = Path(found)
        if not candidate.is_file():
            raise ValueError(f"PAPER_DL_EXECUTABLE does not name a file: {configured}")
        candidate = candidate.resolve()
        command = executable_command([candidate])
        return command, None, str(candidate)

    root_value = os.getenv("PAPER_DL_ROOT")
    if root_value:
        root = Path(root_value).expanduser().resolve()
        if not (root / "pyproject.toml").is_file():
            raise ValueError(f"PAPER_DL_ROOT is not a paper-dl source tree: {root}")
        source_executable = venv_executable(root / ".venv", "paper-dl")
        if source_executable.is_file():
            return [str(source_executable)], root, str(source_executable)
        uv = shutil.which("uv")
        if uv:
            return [uv, "run", "--project", str(root), "paper-dl"], root, f"uv project {root}"
        raise ValueError(
            f"paper-dl executable is missing at {source_executable} and uv is unavailable under PAPER_DL_ROOT: {root}"
        )

    # Product path: paper_dl is provisioned into this host-pinned interpreter.
    # Use the module entry — the pip-generated `paper-dl` console script carries
    # a build-machine-absolute shebang that breaks once the bundle is relocated.
    if os.getenv(PRODUCT_PYTHON_ENV):
        if find_spec("paper_dl") is None:
            raise ValueError(
                "paper_dl is not importable by the active product interpreter; the "
                f"bundled runtime for {bundled_wheel_path()} is missing. Report an "
                "environment blocker; do not install dependencies or switch "
                "environments during the run."
            )
        return [sys.executable, "-m", "paper_dl"], None, f"{sys.executable} -m paper_dl"

    local_executable = installed_venv_executable()
    if local_executable.is_file():
        local_executable = local_executable.resolve()
        return [str(local_executable)], None, str(local_executable)

    found = shutil.which("paper-dl")
    if found:
        return [found], None, found
    raise ValueError(
        "paper-dl is unavailable; install and configure "
        f"the runtime for {bundled_wheel_path()} and expose it through "
        "the Skill .venv, PATH, or PAPER_DL_EXECUTABLE. "
        "Report an environment blocker; do not install dependencies during the run."
    )


def _optional_file_env(name: str) -> Path | None:
    value = os.getenv(name)
    if not value:
        return None
    path = Path(value).expanduser().resolve()
    if not path.is_file():
        raise ValueError(f"{name} does not name a file: {path}")
    return path


def paid_download_mode() -> str:
    mode = os.getenv("PAPER_DL_MODE", "interactive").strip().lower()
    if mode not in MODES:
        raise ValueError("PAPER_DL_MODE must be interactive or autodev")
    return mode


def build_external_command(
    base_command: list[str],
    identifiers_path: Path,
    storage_dir: Path,
    report_dir: Path,
    paper_timeout: float,
    mode: str,
    endpoint: str | None = None,
    config: Path | None = None,
) -> list[str]:
    command = base_command + [
        "--input",
        str(identifiers_path),
        "--storage",
        str(storage_dir),
        "--out",
        str(report_dir),
        "--paper-timeout",
        str(paper_timeout),
        "--prefer-oa",
    ]
    command.append("--no-zotero")
    if not endpoint:
        raise ValueError("paper-dl/non-arXiv download requires a browser-pool CDP endpoint")
    command.extend(["--connect-cdp", endpoint, "--no-headless", "--keep-open"])
    if mode == "autodev":
        command.append("--autodev")
    if config:
        command.extend(["--config", str(config)])
    email = os.getenv("PAPER_DL_EMAIL")
    if email:
        command.extend(["--email", email])
    return command


def summarize(items: list[dict[str, Any]], selected_count: int) -> dict[str, int]:
    return {
        "selected": selected_count,
        "downloaded": sum(item["status"] == "downloaded" for item in items),
        "action_required": sum(item["status"] == "action_required" for item in items),
        "failed": sum(item["status"] == "failed" for item in items),
        "skipped": sum(item["status"] == "skipped" for item in items),
    }


def refresh_existing_access(
    existing: dict[str, dict[str, Any]], papers_by_id: dict[str, dict[str, Any]]
) -> None:
    # Older manifests used the module name as access evidence. Refresh only
    # these descriptive fields; verified files and resume state stay intact.
    for existing_id, item in existing.items():
        paper = papers_by_id.get(existing_id)
        route = item.get("download_route")
        if route == "paid-download" or (
            route is None
            and paper
            and paper_arxiv_id(paper) is None
            and paper_needs_paid_download(paper)
        ):
            evidence = download_access(paper, "paid-download")
            if route == "paid-download" and item.get("access_type") == "open":
                evidence["access_type"] = "open"
            item.update(evidence)


def pdf_sha256(path: Path) -> str:
    with filesystem_path(path).open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def paper_file_binding(paper: dict[str, Any], run_dir: Path) -> tuple[Path, dict, str, str]:
    """Load the run-local write-ahead identity ledger; never infer from titles."""
    path = require_under_run(
        run_dir, run_dir / "downloads/paper-dl-files.json", "paper-dl file index"
    )
    ledger = read_json(path) if path_exists(path) else {"schema_version": "1.0", "files": {}}
    if (
        not isinstance(ledger, dict)
        or ledger.get("schema_version") != "1.0"
        or not isinstance(ledger.get("files"), dict)
        or any(not isinstance(value, dict) for value in ledger["files"].values())
    ):
        raise ValueError("invalid paper-dl file identity index")
    # Hash identifiers so URL query strings or credentials are not copied here.
    identifier_hash = hashlib.sha256(
        str(paper_identifier(paper) or paper.get("id")).encode()
    ).hexdigest()
    key = hashlib.sha256(
        json.dumps([str(paper.get("id", "unknown")), identifier_hash]).encode()
    ).hexdigest()
    return path, ledger, key, identifier_hash


def result_item(
    paper: dict[str, Any],
    external: dict[str, Any] | None,
    run_dir: Path,
    mode: str = "autodev",
    occupied_paths: set[str] | None = None,
    preferred_path: str | None = None,
    claimed_paths: set[str] | None = None,
) -> dict[str, Any]:
    paper_id = str(paper.get("id", "unknown"))
    title = str(paper.get("title") or (external or {}).get("title") or "Untitled")
    if external is None:
        return {
            "paper_id": paper_id,
            "title": title,
            **download_access(paper, "paid-download", external),
            "status": "failed",
            "file_path": None,
            "content_type": None,
            "verified_exists": False,
            "message": "paper-dl report did not contain a result for this identifier.",
        }
    status = external.get("status")
    reason = str(external.get("reason") or "unknown_error")
    if status not in {"success", "cached"}:
        skipped_reasons = (
            AUTODEV_SKIPPED_REASONS if mode == "autodev" else INTERACTIVE_SKIPPED_REASONS
        )
        skipped = reason in skipped_reasons
        prefix = (
            "Skipped in paper-dl --autodev"
            if skipped and mode == "autodev"
            else "Skipped by interactive paper-dl" if skipped else "paper-dl failed"
        )
        return {
            "paper_id": paper_id,
            "title": title,
            **download_access(paper, "paid-download", external),
            "status": "skipped" if skipped else "failed",
            "file_path": None,
            "content_type": None,
            "verified_exists": False,
            "message": f"{prefix}: {reason}.",
        }
    if external.get("content_type", "pdf") != "pdf":
        return {
            "paper_id": paper_id,
            "title": title,
            **download_access(paper, "paid-download", external),
            "status": "failed",
            "file_path": None,
            "content_type": None,
            "verified_exists": False,
            "message": "paper-dl returned non-PDF full text, which this reader contract does not accept.",
        }

    chosen: Path | None = None
    run_root = canonical_path(run_dir)
    for key in ("original_path",):
        value = external.get(key)
        if not isinstance(value, str) or not value:
            continue
        try:
            candidate = Path(value).expanduser()
            if not candidate.is_absolute():
                candidate = run_root / candidate
            candidate = canonical_path(candidate)
            # The external downloader may only feed this adapter from the run
            # area or from the library root this adapter selected for it.
            if not (
                candidate.is_relative_to(run_root)
                or candidate.is_relative_to(canonical_path(paper_dl_library_root()))
            ):
                continue
            candidate_file = filesystem_path(candidate)
            if not candidate_file.is_file():
                continue
            with candidate_file.open("rb") as handle:
                signature = handle.read(5)
            if signature == b"%PDF-":
                chosen = candidate
                break
        except (OSError, ValueError):
            continue
    if chosen is None:
        # Recover a moved file only with this paper's persisted identity/hash.
        try:
            _, ledger, key, identifier_hash = paper_file_binding(paper, run_dir)
            binding = ledger["files"].get(key, {})
            relative = binding.get("file_path")
            if (
                binding.get("paper_id") == paper_id
                and binding.get("identifier_sha256") == identifier_hash
                and isinstance(relative, str)
                and Path(relative).parent == Path("downloads/papers")
                and Path(relative).suffix.casefold() == ".pdf"
                and relative not in (claimed_paths or set())
            ):
                destination = require_under_run(run_dir, run_dir / relative, "bound paper-dl PDF")
                with filesystem_path(destination).open("rb") as handle:
                    valid_pdf = handle.read(5) == b"%PDF-"
                if valid_pdf and pdf_sha256(destination) == binding.get("sha256"):
                    return {
                        "paper_id": paper_id,
                        "title": title,
                        **download_access(paper, "paid-download", external),
                        "status": "downloaded",
                        "file_path": relative,
                        "content_type": "application/pdf",
                        "verified_exists": True,
                        "message": "Verified identity and SHA-256 of the paper-dl PDF already present after its source was moved.",
                    }
        except (OSError, ValueError):
            pass
        return {
            "paper_id": paper_id,
            "title": title,
            **download_access(paper, "paid-download", external),
            "status": "failed",
            "file_path": None,
            "content_type": None,
            "verified_exists": False,
            "message": "paper-dl reported success but no identity-bound verified PDF existed inside the run directory; retry acquisition or use explicit manual recovery.",
        }
    # Existing unbound files remain intact, including files from older rounds.
    occupied = set(occupied_paths or set()) | {
        Path(ordinary_windows_path(entry)).relative_to(run_dir).as_posix()
        for entry in filesystem_path(run_dir / "downloads/papers").glob("*")
    }
    if chosen.is_relative_to(run_root):
        occupied.discard(chosen.relative_to(run_root).as_posix())
    relative_path = title_pdf_relative_path(
        title,
        paper_id,
        occupied,
        preferred=preferred_path,
    )
    destination = require_under_run(
        run_dir,
        run_dir / relative_path,
        "title-based paper PDF path",
    )
    copied_source = False
    cleanup_messages: list[str] = []
    try:
        index_path, ledger, key, identifier_hash = paper_file_binding(paper, run_dir)
        source_hash = pdf_sha256(chosen)
        ledger["files"][key] = {
            "paper_id": paper_id,
            "identifier_sha256": identifier_hash,
            "file_path": relative_path.as_posix(),
            "sha256": source_hash,
        }
        # Persist before os.replace so a crash after the move remains recoverable.
        atomic_write_json(index_path, ledger)
        if canonical_path(chosen) != canonical_path(destination):
            filesystem_path(destination.parent).mkdir(parents=True, exist_ok=True)
            try:
                os.replace(filesystem_path(chosen), filesystem_path(destination))
            except OSError as exc:
                if exc.errno != errno.EXDEV:
                    raise
                staging: Path | None = None
                try:
                    with tempfile.NamedTemporaryFile(
                        dir=filesystem_path(destination.parent),
                        prefix=f".{destination.name}.staging-",
                        delete=False,
                    ) as staging_handle:
                        staging = Path(staging_handle.name)
                        with filesystem_path(chosen).open("rb") as source_handle:
                            shutil.copyfileobj(source_handle, staging_handle)
                    os.replace(filesystem_path(staging), filesystem_path(destination))
                    copied_source = True
                finally:
                    if staging is not None:
                        try:
                            filesystem_path(staging).unlink(missing_ok=True)
                        except OSError as cleanup_exc:
                            cleanup_messages.append(f"Temporary PDF cleanup failed: {cleanup_exc}.")
        with filesystem_path(destination).open("rb") as handle:
            if handle.read(5) != b"%PDF-":
                raise OSError("moved paper-dl PDF failed verification")
        if pdf_sha256(destination) != source_hash:
            raise OSError("moved paper-dl PDF content hash changed")
    except (OSError, ValueError) as exc:
        return {
            "paper_id": paper_id,
            "title": title,
            **download_access(paper, "paid-download", external),
            "status": "failed",
            "file_path": None,
            "content_type": None,
            "verified_exists": False,
            "message": " ".join(
                [
                    f"paper-dl PDF could not be moved into downloads/papers: {exc}",
                    *cleanup_messages,
                ]
            ),
        }
    if copied_source:
        try:
            filesystem_path(chosen).unlink(missing_ok=True)
        except OSError as exc:
            cleanup_messages.append(f"Verified PDF delivered; source cache cleanup failed: {exc}.")
    relative = relative_path.as_posix()
    return {
        "paper_id": paper_id,
        "title": title,
        **download_access(paper, "paid-download", external),
        "status": "downloaded",
        "file_path": relative,
        "content_type": "application/pdf",
        "verified_exists": True,
        "message": " ".join(
            [
                f"Downloaded by paper-dl in {mode} mode ({status}) and moved to the papers directory.",
                *cleanup_messages,
            ]
        ),
    }


def verified_manifest_download(item: Any, run_dir: Path) -> bool:
    """Return true only for a still-valid downloaded PDF inside this run."""
    if not isinstance(item, dict):
        return False
    if item.get("status") != "downloaded" or item.get("verified_exists") is not True:
        return False
    file_value = item.get("file_path")
    if not isinstance(file_value, str) or not file_value:
        return False
    try:
        candidate = require_under_run(
            run_dir,
            resolve_under_run(run_dir, file_value),
            "existing downloaded file",
        )
        if not filesystem_path(candidate).is_file():
            return False
        with filesystem_path(candidate).open("rb") as handle:
            return handle.read(5) == b"%PDF-"
    except (OSError, ValueError):
        return False


def make_manifest(
    selection: dict[str, Any],
    items_by_id: dict[str, dict[str, Any]],
    is_placeholder: bool,
    warnings: list[str],
    status: str,
    mode: str,
    external_report: str | None = None,
) -> dict[str, Any]:
    items = list(items_by_id.values())
    manifest: dict[str, Any] = {
        "schema_version": "1.0",
        "run_id": selection.get("run_id", "unknown"),
        "generated_at": utc_now(),
        "is_placeholder": is_placeholder,
        "status": status,
        "papers": items,
        "summary": summarize(items, len(selection.get("selected_paper_ids", []))),
        "warnings": warnings,
        "adapter": {
            "name": "paper-dl",
            "mode": mode,
            "autodev": mode == "autodev",
            "cdp": True,
            "zotero_mode": ZOTERO_MODE,
        },
    }
    if external_report:
        manifest["external_report"] = external_report
    return manifest


def unused_browser_release(run_dir, warnings):
    try:
        if abandon(run_dir, allow_handoff=False)["browser_pool_released"]:
            return BROWSER_RELEASED
    except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
        warnings.append(f"Browser release not confirmed: {exc}")
    return BROWSER_RELEASE_UNCONFIRMED


def _run_locked(args: argparse.Namespace, run_dir: Path) -> int:
    lease = None
    manifest = None
    result = 0
    status = "completed"
    error = None
    browser_release = BROWSER_RELEASE_UNCONFIRMED
    try:
        require_download(run_dir, args.input, "paid-download")
        mode = paid_download_mode()
        endpoint = None
        validate_config()
        selection_path = require_under_run(run_dir, args.input, "selection input")
        output_path = require_under_run(run_dir, args.output, "paid output")
        selection = read_json(selection_path)
        if not isinstance(selection, dict) or selection.get("confirmed_by_user") is not True:
            raise ValueError("paper-dl/non-arXiv download requires a user-confirmed selection")
        if args.resume and selection.get("download_paid") is not True:
            raise ValueError("resume refused because download_paid is not enabled")
        metadata_value = selection.get("metadata_path")
        selected = selection.get("selected_paper_ids")
        if not isinstance(metadata_value, str) or not isinstance(selected, list):
            raise ValueError("selection needs metadata_path and selected_paper_ids")
        update_progress(
            run_dir,
            stage="download",
            activity="Preparing paper-dl/non-arXiv downloads",
            browser_release=BROWSER_RELEASE_UNCONFIRMED,
            current=0,
            total=len(selected),
            completed=0,
            emit=lambda message: print(message, flush=True),
        )
        metadata_path = require_under_run(
            run_dir, resolve_under_run(run_dir, metadata_value), "selection metadata"
        )
        metadata = read_json(metadata_path)
        if not isinstance(metadata, dict) or not isinstance(metadata.get("papers"), list):
            raise ValueError("selection metadata must contain a papers array")
        papers_by_id = {
            str(paper.get("id")): paper
            for paper in metadata["papers"]
            if isinstance(paper, dict) and paper.get("id") is not None
        }
        existing: dict[str, dict[str, Any]] = {}
        existing_placeholder = False
        output_file = filesystem_path(output_path)
        if output_file.is_file() and output_file.stat().st_size:
            previous = read_json(output_path)
            if not isinstance(previous, dict) or not isinstance(previous.get("papers"), list):
                raise ValueError("previous download manifest requires a papers array")
            existing_placeholder = bool(previous.get("is_placeholder"))
            for item in previous["papers"]:
                if (
                    not isinstance(item, dict)
                    or not isinstance(item.get("paper_id"), str)
                    or item["paper_id"] in existing
                    or item.get("status") not in MANIFEST_PAPER_STATUSES
                ):
                    raise ValueError("previous download manifest has an invalid or duplicate paper")
                existing[item["paper_id"]] = item
        refresh_existing_access(existing, papers_by_id)
        candidates: list[dict[str, Any]] = []
        for paper_id in selected:
            paper = papers_by_id.get(str(paper_id))
            if paper is None:
                existing[str(paper_id)] = {
                    "paper_id": str(paper_id),
                    "title": "Unknown selected paper",
                    **download_access(paper, "paid-download"),
                    "status": "failed",
                    "file_path": None,
                    "content_type": None,
                    "verified_exists": False,
                    "message": "Selected paper ID was not present in metadata.",
                }
            elif paid_pending(existing.get(str(paper_id))):
                # Only papers serve already reported as unsuccessful for a granted
                # acquisition may reach paper-dl; a terminal skip is never a target.
                candidates.append(paper)

        pending_candidates = [
            paper
            for paper in candidates
            if not verified_manifest_download(existing.get(str(paper["id"])), run_dir)
        ]
        preserved_downloads = len(candidates) - len(pending_candidates)
        papers_root = run_dir / "downloads" / "papers"
        occupied_pdf_paths = {
            Path(ordinary_windows_path(entry)).relative_to(run_dir).as_posix()
            for entry in filesystem_path(papers_root).glob("*.pdf")
            if entry.is_file()
        }
        claimed_pdf_paths = {
            str(item.get("file_path"))
            for item in existing.values()
            if verified_manifest_download(item, run_dir)
        }
        for paper in pending_candidates:
            previous_path = existing.get(str(paper["id"]), {}).get("file_path")
            if isinstance(previous_path, str):
                occupied_pdf_paths.discard(previous_path)

        placeholder_input = any(bool(paper.get("is_placeholder")) for paper in candidates)
        is_placeholder = existing_placeholder or placeholder_input
        if not selection.get("download_paid"):
            for paper in pending_candidates:
                existing[str(paper["id"])] = {
                    "paper_id": str(paper["id"]),
                    "title": str(paper.get("title", "Untitled")),
                    **download_access(paper, "paid-download"),
                    "status": "skipped",
                    "file_path": None,
                    "content_type": None,
                    "verified_exists": False,
                    "message": "The authorized paper-dl flow was not selected by the user.",
                }
            manifest = make_manifest(selection, existing, is_placeholder, [], "completed", mode)
            browser_release = unused_browser_release(run_dir, manifest["warnings"])
            manifest["browser_release"] = browser_release
            atomic_write_json(output_path, manifest)
            update_progress(
                run_dir,
                stage="download",
                activity="paper-dl/non-arXiv route skipped by selection",
                browser_release=browser_release,
                status="completed",
                current=len(selected),
                total=len(selected),
                completed=len(selected),
                emit=lambda message: print(message, flush=True),
            )
            print(f"paper-dl/non-arXiv download skipped by selection: {output_path}")
            return 0

        eligible: list[tuple[dict[str, Any], str]] = []
        for paper in pending_candidates:
            paper_id = str(paper["id"])
            identifier = paper_identifier(paper)
            if paper.get("is_placeholder"):
                existing[paper_id] = {
                    "paper_id": paper_id,
                    "title": str(paper.get("title", "Untitled")),
                    **download_access(paper, "paid-download"),
                    "status": "skipped",
                    "file_path": None,
                    "content_type": None,
                    "verified_exists": False,
                    "message": "Refused to send placeholder metadata to the real paper-dl CLI.",
                }
            elif not identifier:
                existing[paper_id] = {
                    "paper_id": paper_id,
                    "title": str(paper.get("title", "Untitled")),
                    **download_access(paper, "paid-download"),
                    "status": "skipped",
                    "file_path": None,
                    "content_type": None,
                    "verified_exists": False,
                    "message": "No DOI, URL, or arXiv identifier was available for paper-dl.",
                }
            else:
                eligible.append((paper, identifier))

        warnings: list[str] = []
        if preserved_downloads:
            warnings.append(
                f"Preserved {preserved_downloads} previously verified downloaded PDF(s) without retrying them."
            )
        external_report_relative: str | None = None
        if eligible:
            logs_root = run_dir / "downloads" / "paper-dl-logs"
            storage_dir = paper_dl_library_root()
            warnings.append(
                "paper-dl library cache root: "
                f"{storage_dir} (isolated Desktop work directory, outside the run)"
            )
            attempt_root = logs_root / "paper-dl-attempts" / uuid.uuid4().hex[:12]
            report_dir = attempt_root / "output"
            published_report_dir = report_dir
            identifiers_path = attempt_root / IDENTIFIERS_FILE
            ensure_paper_dl_paths_fit_budget(storage_dir, attempt_root)
            last_wait_notice = [0.0]
            slot_deadline = time.monotonic() + BROWSER_WAIT_SECONDS

            def waiting_for_slot():
                if time.monotonic() >= slot_deadline:
                    raise ValueError(
                        "The download browser is busy. Retry this run after the current batch ends."
                    )
                if time.monotonic() - last_wait_notice[0] >= 10:
                    update_progress(
                        run_dir,
                        stage="download",
                        status="running",
                        activity="Waiting for an available non-arXiv browser slot",
                        needs_user_action=False,
                        emit=lambda message: print(message, flush=True),
                    )
                    last_wait_notice[0] = time.monotonic()

            lease = BrowserPool().acquire(run_dir, on_wait=waiting_for_slot)
            startup_timeout = float(os.getenv("PAPER_DL_CDP_STARTUP_TIMEOUT", "15"))
            if not math.isfinite(startup_timeout) or startup_timeout <= 0:
                raise ValueError("PAPER_DL_CDP_STARTUP_TIMEOUT must be a positive number")
            lease.ensure_browser(timeout=startup_timeout)
            endpoint = lease.endpoint
            report_dir = Path(lease.state["embedded_scratch"]) / "report"
            ensure_paper_dl_paths_fit_budget(storage_dir, attempt_root, report_dir=report_dir)
            if mode == "interactive":
                warnings.append(
                    "paper-dl used a user-controlled local CDP browser; login/CAPTCHA steps require manual authorized interaction and are never bypassed."
                )
            else:
                warnings.append(
                    "paper-dl used the shared local CDP browser with --autodev; human-verification/login items were skipped, never bypassed."
                )
            paper_dl_config = _optional_file_env("PAPER_DL_CONFIG")
            base_command, cwd, command_label = resolve_paper_dl()
            filesystem_path(attempt_root).mkdir(parents=True, exist_ok=False)
            atomic_write_text(
                identifiers_path,
                "\n".join(identifier for _, identifier in eligible) + "\n",
            )
            paper_timeout = paper_timeout_seconds()
            command = build_external_command(
                base_command,
                identifiers_path,
                storage_dir,
                report_dir,
                paper_timeout,
                mode,
                endpoint,
                paper_dl_config,
            )
            batch_timeout = batch_timeout_seconds(paper_timeout, len(eligible))
            print(
                f"paper-dl adapter: executable={command_label} items={len(eligible)} "
                f"mode={mode} zotero={ZOTERO_MODE}",
                flush=True,
            )
            print(
                f"[DOWNLOAD STATUS] paper-dl/non-arXiv batch running: {len(eligible)} paper(s) queued.",
                flush=True,
            )
            update_progress(
                run_dir,
                stage="download",
                activity="Running paper-dl/non-arXiv batch",
                current=1,
                total=len(eligible),
                completed=0,
                emit=lambda message: print(message, flush=True),
            )
            print(
                "[CDP READY] Using ScholarSeed's embedded browser with an independent persistent profile.",
                flush=True,
            )
            if mode == "interactive":
                print(
                    "[REMINDER] Keep the side browser open. Follow any live publisher prompt; the downloader reports unresolved items at the end.",
                    flush=True,
                )
            else:
                print(
                    "[AUTODEV] Login/CAPTCHA/manual-solve items will be skipped; no user intervention is requested.",
                    flush=True,
                )
            completed = None
            try:
                completed = lease.run_download(command, cwd=cwd, timeout=batch_timeout)
            except ChildProcessCancelled as exc:
                status, result = "cancelled", 128 + exc.signum
                error = f"paper-dl cancelled by signal {exc.signum}"
            except subprocess.TimeoutExpired:
                status, result = "failed", 2
                error = f"paper-dl exceeded batch timeout ({batch_timeout:.0f}s)"
            except (OSError, ValueError) as exc:
                status, result, error = "failed", 2, str(exc)
            finally:
                try:
                    lease.stop_download()
                except ChildProcessCancelled as exc:
                    if status != "cancelled":
                        status, result = "cancelled", 128 + exc.signum
                        error = (
                            f"paper-dl cancelled during download shutdown by signal {exc.signum}"
                        )
                except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
                    warnings.append(f"Download shutdown not confirmed: {exc}")
                    if not error:
                        status, result, error = "failed", 2, warnings[-1]
                for name in (REPORT_FILE, SUMMARY_FILE):
                    source = report_dir / name
                    try:
                        if source.is_file() and not source.is_symlink():
                            if name == REPORT_FILE:
                                atomic_write_json(
                                    published_report_dir / name,
                                    redact_json(read_json(source), endpoint),
                                )
                            else:
                                atomic_write_text(
                                    published_report_dir / name,
                                    redact_text(source.read_text(encoding="utf-8"), endpoint),
                                )
                    except (OSError, ValueError) as exc:
                        warnings.append(f"Could not preserve {name}: {type(exc).__name__}")
                        if name == REPORT_FILE and not error:
                            status, result, error = "failed", 2, warnings[-1]
            external_report = published_report_dir / REPORT_FILE
            if completed and completed.returncode not in {0, 1} and not error:
                detail = (
                    completed.stderr or completed.stdout or "see the streamed paper-dl output"
                ).strip()
                detail = re.sub(r"https?://\S+", "[url]", detail)[:1200]
                status, result, error = (
                    "failed",
                    2,
                    f"paper-dl exited {completed.returncode}: {detail}",
                )
            try:
                report = read_json(external_report) if path_exists(external_report) else None
            except (OSError, ValueError):
                if not error:
                    raise
                report = None
            if isinstance(report, dict) and isinstance(report.get("results"), list):
                external_report_relative = canonical_path(external_report).relative_to(run_dir).as_posix()
            elif not error:
                raise ValueError(f"paper-dl report has no results array: {external_report}")
            result_by_identifier = report_by_input(
                report["results"] if external_report_relative else []
            )
            for index, (paper, identifier) in enumerate(eligible, start=1):
                external = result_by_identifier.get(normalize_identifier(identifier))
                previous_item = existing.get(str(paper["id"]), {})
                previous_path = previous_item.get("file_path")
                existing[str(paper["id"])] = result_item(
                    paper,
                    external,
                    run_dir,
                    mode,
                    occupied_pdf_paths,
                    previous_path if isinstance(previous_path, str) else None,
                    claimed_pdf_paths,
                )
                if error and external is None:
                    existing[str(paper["id"])]["message"] = error
                downloaded_path = existing[str(paper["id"])].get("file_path")
                if existing[str(paper["id"])].get("status") == "downloaded" and isinstance(
                    downloaded_path, str
                ):
                    occupied_pdf_paths.add(downloaded_path)
                    claimed_pdf_paths.add(downloaded_path)
                title = " ".join(str(paper.get("title") or "Untitled").split())[:120]
                print(
                    f"[DOWNLOAD STATUS] paper-dl/non-arXiv {index}/{len(eligible)} {title or 'Untitled'}: "
                    f"{existing[str(paper['id'])]['status']}",
                    flush=True,
                )
                update_progress(
                    run_dir,
                    stage="download",
                    activity=f"Processed {title or 'Untitled'} via paper-dl/non-arXiv",
                    current=index,
                    total=len(eligible),
                    completed=index,
                    emit=lambda message: print(message, flush=True),
                )
            if completed and completed.returncode == 1:
                warnings.append(
                    "paper-dl returned a partial-failure exit code; per-paper results were preserved."
                )
        elif pending_candidates:
            warnings.append(
                "paper-dl was not invoked because no eligible real identifier remained."
            )

        for paper_id, item in existing.items():
            if item.get("status") in ("failed", "skipped"):
                url = paper_action_url(papers_by_id.get(paper_id, {}))
                if url:
                    item["action_url"] = url
        manifest = make_manifest(
            selection,
            existing,
            is_placeholder,
            warnings,
            status,
            mode,
            external_report_relative,
        )
        if lease is None:
            browser_release = unused_browser_release(run_dir, warnings)
    except ChildProcessCancelled as exc:
        status, result = "cancelled", 128 + exc.signum
        error = f"paper-dl cancelled by signal {exc.signum}"
    except (OSError, ValueError) as exc:
        status, result, error = "failed", 2, str(exc)
    finally:
        if lease:
            cleanup_confirmed = True
            for cleanup in (lease.release, lease.close):
                try:
                    cleanup()
                except ChildProcessCancelled as exc:
                    cleanup_confirmed = False
                    if status != "cancelled":
                        status, result = "cancelled", 128 + exc.signum
                        error = f"paper-dl cancelled during browser cleanup by signal {exc.signum}"
                except (OSError, ValueError, subprocess.TimeoutExpired) as cleanup_error:
                    cleanup_confirmed = False
                    print(
                        f"Browser slot retained: {cleanup_error}. Use embedded.py abandon --run-dir {run_dir}",
                        file=sys.stderr,
                    )
            if cleanup_confirmed:
                browser_release = BROWSER_RELEASED
    if manifest is not None:
        manifest["status"] = status
        manifest["browser_release"] = browser_release
        if status == "completed" and browser_release == BROWSER_RELEASED:
            manifest["completion_notice"] = {
                "type": "paid_download_finished",
                "title": "Non-arXiv download batch completed",
                "message": "No download browser remains reserved for this batch.",
                "browser_pool_released": True,
                "safe_to_close_cdp_browser": False,
                "safe_to_close_zotero_desktop": False,
            }
        try:
            atomic_write_json(output_path, manifest)
        except (OSError, ValueError) as write_error:
            print(f"Could not save download manifest: {write_error}", file=sys.stderr, flush=True)
            if status != "cancelled":
                status, result = "failed", 2
        else:
            print(f"paper-dl {mode} manifest written: {output_path}")
    try:
        update_progress(
            run_dir,
            stage="download",
            activity=f"Non-arXiv download batch {status}",
            status=status,
            total=manifest["summary"]["selected"] if manifest is not None else None,
            browser_release=browser_release,
            emit=lambda message: print(message, flush=True),
        )
    except (OSError, ValueError) as progress_error:
        print(
            f"Could not save terminal download progress ({status}, browser_release={browser_release}): {progress_error}",
            file=sys.stderr, flush=True,
        )
        if result == 0:
            result = 2
    if error:
        print(f"paid-download adapter: {error}", file=sys.stderr, flush=True)
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--run-dir", required=True, type=Path)
    parser.add_argument("--resume", action="store_true")
    args = parser.parse_args()
    try:
        run_dir = args.run_dir.resolve()
        if not filesystem_path(run_dir).is_dir():
            raise ValueError(f"run directory does not exist: {run_dir}")
        with cancellation_signals(), run_lock(run_dir):
            return _run_locked(args, run_dir)
    except ChildProcessCancelled as exc:
        print(
            "paid-download cancelled; any unverified browser cleanup remains reserved",
            file=sys.stderr,
        )
        return 128 + exc.signum
    except (OSError, ValueError) as exc:
        print(f"paid-download adapter failed for {args.input}: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
