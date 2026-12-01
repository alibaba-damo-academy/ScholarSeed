#!/usr/bin/env python3
"""Atomic JSON state with stable identities, research segments and batch receipts.

The caller saves HTTP responses before commit_batch. Candidate import and cursor
advance share one local atomic replacement; HTTP is not part of that transaction.
"""
import argparse
import copy
import errno
import hashlib
import json
import logging
import math
import os
import re
import sys
import tempfile
import time
import uuid
from collections import defaultdict
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import datetime, timezone
from urllib.parse import unquote

if os.name == "nt":
    import msvcrt
else:
    import fcntl

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import predicates
import search_policy
import source_binding
from settings import SCOPE_SOURCES, valid_source_list

STATUSES = ("unreviewed", "relevant", "possible", "irrelevant")
STOP_REASONS = ("budget_limit", "user_stop", "finite_scope_complete", "no_executable_paths",
                "agent_exit", "agent_error", "preparation_failed", "low_marginal_gain")
JUDGMENT_FIELDS = ("status", "relevance_score", "reason", "condition_evidence",
                   "evidence_level", "needs_fulltext", "scope_version", "rubric_version")
REVIEW_PROVENANCE_FIELDS = ("reviewed_at_epoch", "review_batch_id")
POOL_OWNED_FIELDS = frozenset((*JUDGMENT_FIELDS, *REVIEW_PROVENANCE_FIELDS,
    "paper_id", "aliases", "found_by", "observations", "judgment_history", "evidence_revision",
    "target_paper_id", "source_binding", "source_binding_history", "proposed_record", "confirmation_blocked",
    "source_binding_receipt", "source_binding_receipts", "source_binding_quarantined", "legacy_source_history",
    "binding_required", "binding_aliases", "binding_status", "binding_reason_codes",
    "native_web_candidate_key", "native_web_candidate_keys"))
EXTERNAL_RAW_DIRECTORY = "raw-external"
_BINDING_CONTEXT = ContextVar("binding_verification_context", default=None)
_LOG = logging.getLogger(__name__)


class ResearchClosedError(ValueError):
    pass


class SupersededSegmentError(ResearchClosedError):
    pass


class StaleRevisionError(ValueError):
    pass


@dataclass(frozen=True)
class NoStateChange:
    """Return a replay or no-op without publishing a new revision."""

    result: object


@dataclass
class _BindingContext:
    directory: str
    captures: dict = field(default_factory=dict)
    bindings: dict = field(default_factory=dict)


def external_raw_directory(session_dir):
    return os.path.join(os.path.realpath(session_dir), EXTERNAL_RAW_DIRECTORY)


def owns_external_raw_path(directory, path):
    if isinstance(path, os.PathLike):
        path = os.fspath(path)
    return (isinstance(path, str) and os.path.normcase(os.path.dirname(path)) == os.path.normcase(directory)
            and os.path.normcase(os.path.realpath(path)) == os.path.normcase(path))


@contextmanager
def binding_verification_context(session_dir=None):
    existing = _BINDING_CONTEXT.get()
    directory = external_raw_directory(session_dir) if session_dir is not None else None
    if directory is None or (existing is not None and existing.directory == directory):
        yield existing
        return
    context = _BindingContext(directory)
    token = _BINDING_CONTEXT.set(context)
    try:
        yield context
    finally:
        _BINDING_CONTEXT.reset(token)


def _checkpoint(session_dir, force=False):
    """A published checkpoint failure must not undo a successful research commit."""
    try:
        import delivery
        return delivery.checkpoint(session_dir, force=force)
    except Exception as error:
        try:
            _atomic_json_write(os.path.join(session_dir, "delivery", "checkpoint-error.json"), {
                "error_type": type(error).__name__, "error": str(error), "at_epoch": time.time()})
        except OSError:
            print("checkpoint_error: " + type(error).__name__ + "; error receipt could not be written", file=sys.stderr)
        return {"phase": "checkpoint_failed", "delivered": False,
                "errors": [{"error_type": type(error).__name__, "error": str(error)}]}


def _now_text():
    return datetime.now(timezone.utc).isoformat()


def _canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def _unique(items):
    seen, result = set(), []
    for item in items:
        key = _canonical(item)
        if key not in seen:
            seen.add(key)
            result.append(copy.deepcopy(item))
    return result


def state_path(session_dir):
    return os.path.join(session_dir, "search_state.json")


def state_file_signature(session_dir):
    try:
        info = os.stat(state_path(session_dir))
    except FileNotFoundError:
        return None
    return info.st_ino, info.st_size, info.st_mtime_ns


def pool_path(session_dir):
    """Compatibility locator: pool is now nested in this one authoritative file."""
    return state_path(session_dir)


def _read_state_file(session_dir):
    try:
        with open(state_path(session_dir), encoding="utf-8") as stream:
            value = json.load(stream)
    except FileNotFoundError:
        return None
    if not isinstance(value, dict) or value.get("schema_version") != 1:
        raise ValueError("expected an exhaustive-literature-search state; use a fresh run directory")
    return value


def _load_state_locked(session_dir, expected_segment_id=None):
    value = _read_state_file(session_dir)
    if value is not None and expected_segment_id is not None:
        ensure_active(value, segment_id=expected_segment_id)
    if value is not None and not _research_closed(value):
        original = None
        def preserve_original():
            nonlocal original
            original = copy.deepcopy(value)
        if _migrate_unverified_web(value, preserve_original):
            try:
                _persist(session_dir, value, before_replace=lambda: _research_guard(original, value))
            except ResearchClosedError:
                return original
    return value


def read_state(session_dir, deadline=None):
    with _lock(session_dir, deadline=deadline):
        return _load_state_locked(session_dir)


def read_pool(session_dir):
    return (read_state(session_dir) or {}).get("pool", {})


def sync_directory(directory, *, replacement_visible=False):
    """Distinguish an already visible replacement from a prepublication sync failure."""
    if os.name == "nt":
        return
    try:
        descriptor = os.open(os.fspath(directory), os.O_RDONLY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
    except OSError as error:
        if not replacement_visible:
            raise
        _LOG.warning("Atomic replacement is visible, but directory synchronization failed (errno %s)", error.errno)


def _atomic_json_write(path, value, before_replace=None):
    directory = os.path.dirname(os.path.abspath(path))
    os.makedirs(directory, exist_ok=True)
    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=directory, delete=False) as stream:
            temp_path = stream.name
            json.dump(value, stream, ensure_ascii=False, indent=2, allow_nan=False)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        if before_replace is not None:
            before_replace()
        os.replace(temp_path, path)
        sync_directory(directory, replacement_visible=True)
    finally:
        if temp_path and os.path.exists(temp_path):
            os.unlink(temp_path)


@contextmanager
def file_lock(path, deadline=None):
    """Serialize short local writes using the standard library on POSIX/Windows."""
    if deadline is not None and not math.isfinite(deadline):
        raise ValueError("lock deadline must be finite")
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "a+b") as stream:
        if os.name == "nt":
            if os.fstat(stream.fileno()).st_size == 0:
                stream.write(b"\0")
                stream.flush()
        while True:
            if deadline is not None and time.time() >= deadline:
                raise TimeoutError("local lock deadline exceeded")
            try:
                if os.name == "nt":
                    stream.seek(0)
                    msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError as exc:
                if exc.errno not in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
                    raise
                delay = 0.05 if deadline is None else max(0, min(0.05, deadline - time.time()))
                time.sleep(delay)
        try:
            yield
        finally:
            if os.name == "nt":
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(stream, fcntl.LOCK_UN)


@contextmanager
def _lock(session_dir, deadline=None):
    with file_lock(os.path.join(session_dir, ".state.lock"), deadline=deadline), binding_verification_context(session_dir):
        yield


@contextmanager
def delivery_state(session_dir, deadline=None):
    """Fence receipt reads and active-pointer publication against segment changes."""
    with _lock(session_dir, deadline=deadline):
        value = _read_state_file(session_dir)
        if value is None:
            raise ValueError("state not initialized")
        yield value


def _persist(session_dir, value, before_replace=None):
    value["revision"] = value.get("revision", 0) + 1
    value["updated_at"] = _now_text()
    _atomic_json_write(state_path(session_dir), value, before_replace=before_replace)


def mutate(session_dir, change, expected_segment_id=None):
    """Short, serialized local commits. Never perform network I/O in change."""
    with _lock(session_dir):
        value = _load_state_locked(session_dir, expected_segment_id=expected_segment_id)
        if value is None:
            raise ValueError("state not initialized")
        ensure_active(value, segment_id=expected_segment_id)
        original = copy.deepcopy(value)
        result = change(value)
        _research_guard(original, value)
        if isinstance(result, NoStateChange):
            return result.result
        _persist(session_dir, value, before_replace=lambda: _research_guard(original, value))
    _checkpoint(session_dir)
    return result


def write_state(session_dir, value):
    with _lock(session_dir):
        current = _read_state_file(session_dir)
        if current is not None and current["revision"] != value.get("revision"):
            raise ValueError("stale state revision; reread before committing")
        if current is None:
            raise ValueError("initialize state before writing")
        current = _load_state_locked(session_dir, expected_segment_id=value.get("budget", {}).get("segment_id"))
        if current["revision"] != value.get("revision"):
            raise ValueError("stale state revision; reread before committing")
        _research_guard(current, value)
        _persist(session_dir, value, before_replace=lambda: _research_guard(current, value))
    _checkpoint(session_dir)


def write_pool(session_dir, pool):
    raise ValueError("use commit_batch or scoring.import_results; no separate pool authority")


def validate_scope(scope, query=""):
    if scope is None:
        scope = {"conditions": [{"id": "c1", "text": query}], "logic": "c1"}
    scope = copy.deepcopy(scope)
    if not isinstance(scope, dict) or not isinstance(scope.get("conditions"), list):
        raise ValueError("scope requires conditions and logic")
    if not valid_source_list(scope.get("source_restrictions", []), SCOPE_SOURCES):
        raise ValueError("source_restrictions must be a list of supported sources")
    ids = []
    for condition in scope["conditions"]:
        if not isinstance(condition, dict) or not isinstance(condition.get("id"), str) or not condition["id"]:
            raise ValueError("condition requires a nonempty string id")
        if not isinstance(condition.get("text"), str) or not condition["text"].strip():
            raise ValueError("condition requires text")
        if "predicate" in condition:
            predicates.validate(condition["predicate"])
        ids.append(condition["id"])
    if not ids or len(set(ids)) != len(ids):
        raise ValueError("scope requires unique, nonempty conditions")
    used = set()
    def check(expr, depth=0):
        if depth > 50:
            raise ValueError("condition logic nesting too deep")
        if isinstance(expr, str):
            if expr not in ids:
                raise ValueError("unknown condition in logic: " + expr)
            used.add(expr)
        elif isinstance(expr, dict) and len(expr) == 1:
            op, child = next(iter(expr.items()))
            if op == "not":
                check(child, depth + 1)
            elif op in ("and", "or") and isinstance(child, list) and child:
                for part in child:
                    check(part, depth + 1)
            else:
                raise ValueError("logic supports nonempty and/or lists and unary not")
        else:
            raise ValueError("invalid condition logic")
    check(scope.get("logic"))
    if used != set(ids):
        raise ValueError("all conditions must occur in logic; preferences go outside conditions")
    return scope


def _make_budget(policy, started, segment_id):
    started = float(started)
    if not math.isfinite(started):
        raise ValueError("start time must be finite")
    minutes = policy["time_budget_minutes"]
    total = None if minutes is None else minutes * 60
    deadline = None if total is None else started + total
    window = policy.get("delivery_window_seconds", 120)
    return {"enabled": True, "segment_id": segment_id, "profile": policy["mode"],
            "total_seconds": total, "started_at_epoch": started, "deadline_epoch": deadline,
            "selection_reserve_seconds": policy["selection_reserve_seconds"], "stop_reason": None,
            "delivery_window_seconds": window, "delivery_deadline_epoch": None if deadline is None else deadline + window}


def init_state(session_dir, query="", mode=None, time_budget_minutes=None,
               selection_reserve_seconds=None, scope=None, started_at_epoch=None, delivery_window_seconds=120):
    with _lock(session_dir):
        current = _load_state_locked(session_dir)
        if current is not None:
            if query and current["query"] != query:
                raise ValueError("run has another query; change scope explicitly or use a fresh directory")
            if scope is not None and validate_scope(scope, current["query"]) != current["scope"]:
                raise ValueError("scope differs; use change-scope")
            result = current
        else:
            if not isinstance(query, str) or not query.strip():
                raise ValueError("query must not be empty")
            policy = search_policy.resolve(mode, time_budget_minutes, selection_reserve_seconds, delivery_window_seconds)
            budget = _make_budget(policy, time.time() if started_at_epoch is None else started_at_epoch, 1)
            value = {"schema_version": 1, "run_id": uuid.uuid4().hex, "revision": 0,
                     "query": query, "original_query": query, "scope": validate_scope(scope, query),
                     "scope_version": 1, "rubric_version": "relevance-v1", "scope_history": [],
                     "mode": policy["mode"], "policy": policy, "budget": budget,
                     "delivery": {"phase": "research", "segment_id": 1},
                     "budget_segments": [copy.deepcopy(budget)], "pool": {}, "batches": {},
                     "source_plans": {}, "scoring_batches": {}, "identity_conflicts": [], "duplicate_suggestions": [],
                     "identity_revision": 1, "identity_history": [], "identity_redirects": {}, "merged_records": {},
                     "searched_queries": [], "subtopics": [], "subtopic_coverage": {},
                     "rounds_completed": 0, "dry_rounds": 0, "round_pending_new_papers": 0,
                     "last_round_auto_citation_count": 0, "evaluation_history": [],
                     "stop_reason": None, "coverage_gaps": [], "created_at": _now_text()}
            _persist(session_dir, value)
            result = value
    _checkpoint(session_dir)
    return result


def is_unlimited(budget):
    return (budget.get("profile") == "extreme" and budget.get("enabled") is True
            and "deadline_epoch" in budget and budget["deadline_epoch"] is None)


def research_deadline(budget):
    """Return a deadline for internal arithmetic. Unlimited research persists as JSON null."""
    if is_unlimited(budget):
        return math.inf
    deadline = budget.get("deadline_epoch")
    if isinstance(deadline, bool) or not isinstance(deadline, (int, float)) or not math.isfinite(deadline):
        raise ValueError("research deadline must be finite or unset in extreme mode")
    return deadline


def validate_stop_time(budget, reason, now):
    if reason == "budget_limit":
        if is_unlimited(budget):
            raise ValueError("untimed research requires an explicit stop reason")
        if now < research_deadline(budget):
            raise ValueError("research deadline has not elapsed; keep pending research open")


def budget_status(session_dir, now=None):
    return _budget_status(_read_state_file(session_dir), now)


def _budget_status(value, now=None):
    if value is None:
        return {"error": "State not initialized"}
    budget = value["budget"]
    now = time.time() if now is None else float(now)
    deadline = research_deadline(budget)
    remaining = max(0.0, deadline - now)
    reserve = budget["selection_reserve_seconds"]
    return {**copy.deepcopy(budget), "mode": value["mode"], "policy": value["policy"],
            "elapsed_seconds": max(0.0, now - budget["started_at_epoch"]),
            "remaining_seconds": remaining if math.isfinite(remaining) else None,
            "retrieval_headroom_seconds": max(0.0, remaining - reserve) if math.isfinite(remaining) else None,
            "should_finalize": remaining <= reserve or bool(value.get("stop_reason")),
            "deadline_exceeded": now >= deadline}


def ensure_active(value, now=None, segment_id=None):
    """Reject new work after an explicit stop or outside its original budget segment."""
    if value is None:
        raise ValueError("state not initialized")
    now = time.time() if now is None else float(now)
    budget = value.get("budget") or {}
    deadline = research_deadline(budget)
    if not math.isfinite(now):
        raise ValueError("current time must be finite")
    if segment_id is not None and segment_id != budget.get("segment_id"):
        raise SupersededSegmentError("work belongs to an earlier budget segment; assign new work after resume")
    if (value.get("stop_reason") or budget.get("stop_reason") or now >= deadline or
            value.get("delivery", {}).get("phase") == "frozen"):
        raise ResearchClosedError("budget segment is stopped or expired; preserve output and resume explicitly")
    return now


def _research_closed(value):
    try:
        ensure_active(value)
        return False
    except ResearchClosedError:
        return True


def _research_guard(original, proposed):
    ensure_active(original)
    ensure_active(proposed, segment_id=original["budget"]["segment_id"])
    if (original["run_id"] != proposed["run_id"] or original["budget"] != proposed["budget"] or
            original.get("delivery") != proposed.get("delivery")):
        raise ResearchClosedError("research mutation cannot alter its budget or delivery lifecycle")


def _close_segment(value, reason, now):
    value["budget"]["stop_reason"] = reason
    value["budget"]["discovery_stop_reason"] = value.get("discovery_stop_reason") or reason
    value["budget"]["review_stop_reason"] = value.get("review_stop_reason") or reason
    value["budget"]["stopped_at_epoch"] = now
    value["budget_segments"][-1] = copy.deepcopy(value["budget"])


def _frozen_path(session_dir, segment_id):
    if isinstance(segment_id, bool) or not isinstance(segment_id, int) or segment_id < 1:
        raise ValueError("segment_id must be a positive integer")
    return os.path.join(session_dir, "delivery", "frozen-segment-%d.json" % segment_id)


def jev_evidence_blocks(value):
    pool = value.get("pool", {})
    return {pid: entry for pid, entry in value.get("jev_evidence_blocks", {}).items()
            if pid in pool and pool[pid].get("evidence_revision") == entry["evidence_revision"]}


def _pending_snapshot(value):
    source_gaps = {bid: {key: copy.deepcopy(batch.get(key)) for key in ("outcome", "cursor", "parsing_gaps", "raw_path")}
                   for bid, batch in value.get("batches", {}).items()
                   if (batch.get("outcome") or {}).get("status") not in ("success", "complete") or
                   batch.get("cursor") is not None or batch.get("parsing_gaps")}
    plans = {pid: {**copy.deepcopy(plan), "uncommitted_batch_ids": [bid for bid in plan.get("batch_ids", [])
                 if bid not in value.get("batches", {})]}
             for pid, plan in value.get("source_plans", {}).items()
             if plan.get("segment_id") == value["budget"]["segment_id"]}
    return {"unreviewed_ids": [pid for pid, p in value["pool"].items() if p["status"] == "unreviewed"],
            "possible_ids": [pid for pid, p in value["pool"].items() if p["status"] == "possible"],
            "scoring_batches": {bid: {key: copy.deepcopy(batch.get(key)) for key in
                ("status", "pending_ids", "unfinished", "segment_id", "release_reason", "protocol_version",
                 "execution_active", "attempt_id", "reserved_ids", "followup", "invalidated_ids")}
                for bid, batch in value.get("scoring_batches", {}).items() if batch.get("status") != "complete"},
            "source_gaps": source_gaps, "source_plans": plans,
            "jev_evidence_blocks": copy.deepcopy(jev_evidence_blocks(value)),
            "coverage_gaps": copy.deepcopy(value.get("coverage_gaps", []))}


def _save_frozen(session_dir, snapshot):
    path = _frozen_path(session_dir, snapshot["budget"]["segment_id"])
    if os.path.exists(path):
        with open(path, encoding="utf-8") as stream:
            existing = json.load(stream)
        if existing != snapshot:
            raise ValueError("immutable frozen snapshot already differs")
    else:
        _atomic_json_write(path, snapshot)


def freeze_for_delivery(session_dir, reason="budget_limit", now=None, deadline=None,
                        expected_segment_id=None, details=None, discovery_reason=None, review_reason=None, gaps=None,
                        expected_revision=None):
    """Close research once, then durably save the same immutable segment snapshot."""
    if reason not in STOP_REASONS:
        raise ValueError("invalid stopping reason")
    if gaps is not None and not isinstance(gaps, (list, tuple)):
        raise ValueError("coverage gaps must be an array")
    if deadline is not None and not math.isfinite(float(deadline)):
        raise ValueError("delivery deadline must be finite")
    with _lock(session_dir, deadline=deadline):
        value = _read_state_file(session_dir)  # Freezing never migrates research evidence.
        if value is None:
            raise ValueError("state not initialized")
        segment = value["budget"]["segment_id"]
        if expected_segment_id is not None and segment != expected_segment_id:
            raise SupersededSegmentError("delivery request was superseded by a resumed segment")
        if value.get("delivery", {}).get("phase") == "frozen":
            _save_frozen(session_dir, value)
            return copy.deepcopy(value)
        frozen_at = time.time() if now is None else float(now)
        if expected_revision is not None:
            if value["revision"] != expected_revision:
                raise StaleRevisionError("state changed before freezing research")
            ensure_active(value, now=frozen_at, segment_id=expected_segment_id)
        if not math.isfinite(frozen_at):
            raise ValueError("freeze time must be finite")
        budget = value["budget"]
        if not value.get("stop_reason"):
            validate_stop_time(budget, reason, frozen_at)
        stopped_at = min(research_deadline(budget), frozen_at,
                         budget.get("stopped_at_epoch", frozen_at))
        window = float(budget.get("delivery_window_seconds", 120))
        if not 0 <= window <= 120:
            raise ValueError("delivery window must be between 0 and 120")
        delivery_end = stopped_at + window
        if deadline is not None:
            delivery_end = min(delivery_end, float(deadline))
        value["stop_reason"] = value.get("stop_reason") or reason
        value["discovery_stop_reason"] = value.get("discovery_stop_reason") or discovery_reason or value["stop_reason"]
        value["review_stop_reason"] = value.get("review_stop_reason") or review_reason or value["stop_reason"]
        value["coverage_gaps"] = _unique(value.get("coverage_gaps", []) + list(gaps or []))
        budget.update(delivery_window_seconds=window, delivery_deadline_epoch=delivery_end)
        _close_segment(value, value["stop_reason"], stopped_at)
        value["delivery"] = {"phase": "frozen", "segment_id": segment,
            "frozen_at_epoch": frozen_at, "research_stopped_at_epoch": stopped_at,
            "delivery_deadline_epoch": delivery_end, "frozen_revision": value["revision"] + 1,
            "pending": _pending_snapshot(value), "stop_details": copy.deepcopy(details)}
        # The authoritative closure commits first: failed snapshot I/O cannot reopen research.
        _persist(session_dir, value)
        _save_frozen(session_dir, value)
        return copy.deepcopy(value)


def read_frozen(session_dir, segment_id=None):
    """Read an immutable snapshot without migrations, receipt reads or state writes."""
    if segment_id is None:
        value = _read_state_file(session_dir)
        if value is None:
            raise ValueError("state not initialized")
        segment_id = value["budget"]["segment_id"]
    with open(_frozen_path(session_dir, segment_id), encoding="utf-8") as stream:
        snapshot = json.load(stream)
    if (snapshot.get("delivery", {}).get("phase") != "frozen" or
            snapshot["delivery"]["segment_id"] != segment_id or
            snapshot["delivery"]["frozen_revision"] != snapshot["revision"]):
        raise ValueError("invalid frozen snapshot")
    return snapshot


def stop_run(session_dir, reason="budget_limit", discovery_reason=None, review_reason=None, gaps=None):
    frozen = freeze_for_delivery(session_dir, reason, discovery_reason=discovery_reason,
                                 review_reason=review_reason, gaps=gaps)
    return {"stop_reason": frozen["stop_reason"], "segment_id": frozen["budget"]["segment_id"],
            "frozen_revision": frozen["revision"], "delivery_deadline_epoch": frozen["delivery"]["delivery_deadline_epoch"]}


def resume_state(session_dir, time_budget_minutes=15, started_at_epoch=None, delivery_window_seconds=120):
    prior = _read_state_file(session_dir)
    if prior is None:
        raise ValueError("state not initialized")
    now = time.time() if started_at_epoch is None else float(started_at_epoch)
    if not prior.get("stop_reason") and now < research_deadline(prior["budget"]):
        raise ValueError("active budget segment; stop it before adding another")
    frozen = freeze_for_delivery(session_dir, prior.get("stop_reason") or "budget_limit", now=now,
                                 expected_segment_id=prior["budget"]["segment_id"])
    with _lock(session_dir):
        value = _read_state_file(session_dir)
        if value["budget"]["segment_id"] != frozen["budget"]["segment_id"]:
            raise SupersededSegmentError("another caller already resumed this segment")
        now = time.time() if started_at_epoch is None else float(started_at_epoch)
        policy = search_policy.resolve("resume", time_budget_minutes, delivery_window_seconds=delivery_window_seconds)
        value.setdefault("delivery_history", []).append(copy.deepcopy(value["delivery"]))
        value["policy"], value["mode"] = policy, "resume"
        value["budget"] = _make_budget(policy, now, len(value["budget_segments"]) + 1)
        value["budget_segments"].append(copy.deepcopy(value["budget"]))
        value["delivery"] = {"phase": "research", "segment_id": value["budget"]["segment_id"]}
        for field in ("stop_reason", "discovery_stop_reason", "review_stop_reason"):
            value[field] = None
        for batch in value["scoring_batches"].values():
            if batch.get("protocol_version") == 2:
                if batch.get("status") != "complete":
                    batch.update(execution_active=False, reserved_ids=[], status="released", release_reason="new_budget_segment")
                continue
            if batch["status"] == "pending":
                batch["status"], batch["release_reason"] = "released", "new_budget_segment"
        _persist(session_dir, value)
        result = copy.deepcopy(value["budget"])
    _checkpoint(session_dir)
    return result


def _reset_judgment(paper, value):
    paper.update(status="unreviewed", relevance_score=None, reason="", condition_evidence=[],
                 evidence_level=None, needs_fulltext=False, scope_version=value["scope_version"],
                 rubric_version=value["rubric_version"])


def _invalidate_scoring(value, reason, paper_ids=None, legacy_status="released"):
    """Invalidation never pretends that a managed worker has stopped executing."""
    affected = set(paper_ids) if paper_ids is not None else None
    for batch in value.get("scoring_batches", {}).values():
        ids = set(batch["paper_ids"]) if affected is None else affected & set(batch["paper_ids"])
        if not ids:
            continue
        if batch.get("protocol_version") == 2:
            for pid in ids & set(batch.get("reserved_ids", [])):
                batch.setdefault("invalidated_ids", {})[pid] = reason
        elif batch["status"] == "pending":
            batch["status"], batch["release_reason"] = legacy_status, reason


def change_scope(session_dir, scope, query=None):
    def change(value):
        new_query = value["query"] if query is None else query
        proposed = validate_scope(scope, new_query)
        if proposed == value["scope"] and new_query == value["query"]:
            return NoStateChange({"changed": False, "scope_version": value["scope_version"]})
        value["scope_history"].append({"scope": value["scope"], "query": value["query"],
                                        "scope_version": value["scope_version"], "time": _now_text()})
        value["scope"], value["query"] = proposed, new_query
        value["scope_version"] += 1
        segment = value["budget"]["segment_id"]
        if (value.get("pipeline") or {}).get("yield_policy") and value["pipeline"].get("segment_id") == segment:
            value.setdefault("yield_progress_by_segment", {})[str(segment)] = {
                "config": value["pipeline"]["yield_policy"], "points": [],
                "seen_batches": sorted(value["batches"]), "confirmed_ids": [],
                "low_streak": 0, "decision": "warmup", "fit": None, "first_would_stop": None,
            }
        for paper in value["pool"].values():
            if paper["status"] != "unreviewed":
                paper.setdefault("judgment_history", []).append(
                    {**{k: paper.get(k) for k in JUDGMENT_FIELDS}, "change_reason": "scope_changed"})
            _reset_judgment(paper, value)
        _invalidate_scoring(value, "scope_changed", legacy_status="stale_scope")
        return {"changed": True, "scope_version": value["scope_version"]}
    return mutate(session_dir, change)


def _title_key(title):
    return "".join(c for c in str(title).casefold() if c.isalnum())


def _evidence_key(paper):
    excluded = set(JUDGMENT_FIELDS) | {"found_by", "observations", "judgment_history",
        "evidence_revision", "reviewed_at_epoch", "review_batch_id"}
    metadata = {key: content for key, content in paper.items() if key not in excluded}
    records = [{"record": {key: content for key, content in entry["record"].items() if key != "found_by"},
                "parsed_source": entry.get("parsed_source") is True}
               for entry in paper.get("observations", [])]
    return _canonical({"metadata": metadata, "source_records": _unique(records)})


def _aliases(paper, provenance=None):
    if paper.get("source_binding") is not None and (paper.get("source") == "native_web" or
            isinstance(provenance, dict) and provenance.get("source") == "native_web"):
        return binding_aliases(paper)
    source = str(paper.get("source") or (provenance or {}).get("source") or "").lower()
    raw_aliases = paper.get("aliases", [])
    if isinstance(raw_aliases, dict):
        raw_aliases = [str(k) + ":" + str(v) for k, values in raw_aliases.items()
                       for v in (values if isinstance(values, list) else [values])]
    if not isinstance(raw_aliases, list):
        raw_aliases = []
    fields = [("doi", paper.get("doi")), ("arxiv", paper.get("arxiv_id")),
              ("openalex", paper.get("openalex_id"))]
    if source:
        external_id = paper.get("source_id") or paper.get("paper_id")
        if external_id and not str(external_id).startswith("p_"):
            fields.append((source, external_id))
    for alias in raw_aliases:
        if isinstance(alias, str) and ":" in alias:
            fields.append(tuple(alias.split(":", 1)))
    result = []
    for namespace, raw in fields:
        if raw is None or not str(raw).strip():
            continue
        namespace, val = str(namespace).lower(), unquote(str(raw).strip())
        if namespace == "doi":
            val = re.sub(r"^(?:https?://(?:dx\.)?doi\.org/|doi:)", "", val, flags=re.I).lower()
            if not re.match(r"^10\.\d{4,9}/\S+$", val):
                continue
        elif namespace == "arxiv":
            val = re.sub(r"^(?:https?://(?:export\.)?arxiv\.org/(?:abs|pdf)/|arxiv:)", "", val, flags=re.I)
            val = re.sub(r"\.pdf$", "", val, flags=re.I)
            val = re.sub(r"v\d+$", "", val).lower()
            if not re.match(r"^(?:\d{4}\.\d{4,5}|[a-z.-]+/\d{7})$", val):
                continue
        elif namespace == "openalex":
            val = val.rsplit("/", 1)[-1].upper()
            if not re.match(r"^W\d+$", val):
                continue
        result.append(namespace + ":" + val)
    return sorted(set(result))


def binding_aliases(paper):
    """Promote only identities observed in successful, importer-verified blocks."""
    binding = paper.get("source_binding") or {}
    if binding.get("binding_status") != "bound":
        return []
    aliases = []
    for block in binding.get("bindings", []):
        identity = block.get("normalized_identity", "")
        if identity.startswith(("arxiv:", "doi:")):
            aliases.extend(_aliases({"aliases": [identity]}))
    return sorted(set(aliases))


def has_native_web(paper):
    """Include legacy provenance, not only the normalized top-level source."""
    if paper.get("source") == "native_web" or any(key in paper for key in
            ("source_binding", "source_binding_receipt", "source_binding_receipts")) or paper.get("binding_required"):
        return True
    found = paper.get("found_by") or []
    origins = list(found) if isinstance(found, list) else [found]
    origins += [entry.get("provenance") for entry in paper.get("observations", []) if isinstance(entry, dict)]
    origins += [entry.get("record", {}).get("source") for entry in paper.get("observations", [])
                if isinstance(entry, dict) and isinstance(entry.get("record"), dict)]
    return any((isinstance(origin, dict) and origin.get("source") == "native_web") or
               (isinstance(origin, str) and (origin == "native_web" or origin.startswith("native_web:")))
               for origin in origins)


def _origin_source(provenance):
    if isinstance(provenance, dict):
        return provenance.get("source")
    return provenance.split(":", 1)[0] if isinstance(provenance, str) else None


def _matching_primary(paper, *, captured_only=False):
    primary = []
    for entry in paper.get("observations", []):
        if not isinstance(entry, dict) or not isinstance(entry.get("record"), dict):
            continue
        if captured_only and entry.get("parsed_source") is not True:
            continue
        record = entry["record"]
        origin = _origin_source(entry.get("provenance"))
        if origin not in ("paperhub", "arxiv", "openalex", "user_supplied", "fulltext"):
            continue
        if (record.get("title") and _title_key(record["title"]) == _title_key(paper.get("title")) and
                set(_aliases(record, {"source": origin})) & set(paper.get("aliases", []))):
            primary.append((record, origin))
    return primary


def _independent_primary(paper):
    """Require the current public metadata, not just an API presence, to be supported."""
    primary = _matching_primary(paper)
    if not primary:
        return None
    aliases = {alias for record, origin in primary for alias in _aliases(record, {"source": origin})}
    paper_aliases = set(paper.get("aliases", []))
    if not paper_aliases.issubset(aliases):
        supplemental = _receipt_aliases(receipt for receipt in _web_receipts(paper) if _verify_receipt(receipt))
        if not paper_aliases.issubset(aliases | supplemental):
            return None
    claimed = _aliases({key: paper.get(key) for key in ("doi", "arxiv_id", "openalex_id")})
    if not set(claimed).issubset(aliases):
        return None
    if paper.get("source_id") and not any(paper["source_id"] == record.get("source_id") for record, _ in primary):
        return None
    if paper.get("url"):
        try:
            identity = source_binding.locator(paper["url"])
            supported_urls = {source_binding.locator(record["url"]) for record, _ in primary if record.get("url")}
            if identity not in aliases and identity not in supported_urls:
                return None
        except ValueError:
            return None
    if paper.get("abstract"):
        supporting_abstracts = []
        for entry in paper.get("observations", []):
            record = entry.get("record") or {}
            origin = _origin_source(entry.get("provenance"))
            if (origin in ("paperhub", "arxiv", "openalex", "user_supplied", "fulltext") and
                    set(_aliases(record, {"source": origin})) & aliases):
                supporting_abstracts.append(record.get("abstract"))
        if paper["abstract"] not in supporting_abstracts:
            return None
    return primary[0][0]


def structured_evidence(condition, paper):
    records = [(record, origin) for record, origin in _matching_primary(paper, captured_only=True)
               if origin in predicates.PROVIDERS and record.get("source") == origin and record.get("source_id")]
    return predicates.evidence(condition, records)


def _native_record(proposed, captured, raw_path, batch_id, index):
    binding = captured.bind(proposed)
    receipt = {"raw_path": raw_path, "batch_id": batch_id, "record_index": index, "binding": binding}
    record = copy.deepcopy(binding["scoring_record"])
    record.update(source="native_web", source_binding=binding, source_binding_receipt=receipt,
                  proposed_record=binding["record_audit"], native_web_candidate_key=batch_id + ":" + str(index))
    if proposed.get("target_paper_id"):
        record["target_paper_id"] = proposed["target_paper_id"]
    return record


def native_records(envelope, raw_path):
    """Build the only accepted native-web input shape from a saved raw envelope."""
    raw_path = os.path.realpath(raw_path)
    captured = source_binding.CapturedBlocks(envelope["raw_response"], raw_path)
    return [_native_record(record, captured, raw_path, envelope["batch_id"], index)
            if isinstance(record, dict) else record for index, record in enumerate(envelope.get("papers", []))]


def _verify_receipt(receipt):
    """Re-parse the persisted raw and proposed record; self-reported hashes are insufficient."""
    context = _BINDING_CONTEXT.get()
    if context is None:
        return False
    try:
        path = receipt["raw_path"]
        index = receipt["record_index"]
        batch_id = receipt["batch_id"]
        if (not owns_external_raw_path(context.directory, path)
                or not isinstance(batch_id, str) or os.path.basename(path) != batch_id + ".json"
                or type(index) is not int or index < 0):
            return False
        if path not in context.captures:
            context.captures[path] = None
            with open(path, encoding="utf-8") as stream:
                saved = json.load(stream)
            if (isinstance(saved, dict) and saved.get("source") == "native_web"
                    and saved.get("batch_id") == batch_id):
                context.captures[path] = (saved["papers"], source_binding.CapturedBlocks(saved["raw_response"], path))
        capture = context.captures[path]
        if capture is None:
            return False
        key = (path, index)
        if key not in context.bindings:
            records, blocks = capture
            context.bindings[key] = blocks.bind(records[index])
        return context.bindings[key] == receipt["binding"]
    except (OSError, ValueError, TypeError, KeyError, IndexError, AttributeError, RecursionError):
        return False


def _web_receipts(paper):
    receipts = list(paper.get("source_binding_receipts") or [])
    current = paper.get("source_binding_receipt")
    if current and current not in receipts:
        receipts.append(current)
    return receipts


def _receipt_aliases(receipts):
    return {alias for receipt in receipts for alias in binding_aliases({"source_binding": receipt["binding"]})}


def _verified_web_state(paper):
    current = paper.get("source_binding_receipt")
    if not isinstance(current, dict) or not _verify_receipt(current):
        return False
    if current["binding"] != paper.get("source_binding"):
        return False
    receipts = paper.get("source_binding_receipts", []) or [current]
    if current not in receipts:
        return False
    valid = [receipt for receipt in receipts if _verify_receipt(receipt)]
    blocks = _unique([block for receipt in valid for block in receipt["binding"]["bindings"]])
    if any(block not in blocks for block in paper.get("evidence_blocks", [])):
        return False
    if any(block not in paper.get("evidence_blocks", []) for block in blocks):
        return False
    allowed_aliases = _receipt_aliases(valid)
    primary = _matching_primary(paper)
    allowed_aliases.update(alias for record, origin in primary for alias in _aliases(record, {"source": origin}))
    if not set(paper.get("aliases", [])).issubset(allowed_aliases):
        return False
    claimed = _aliases({key: paper.get(key) for key in ("doi", "arxiv_id", "openalex_id")})
    if not set(claimed).issubset(allowed_aliases):
        return False
    if paper.get("url"):
        try:
            identity = source_binding.locator(paper["url"])
            observed = {block["normalized_identity"] for block in blocks}
            observed.update(source_binding.locator(record["url"]) for record, _ in primary if record.get("url"))
            if identity not in allowed_aliases and identity not in observed:
                return False
        except ValueError:
            return False
    if blocks and _title_key(paper.get("title")) not in {_title_key(b["observed_title"]) for b in blocks} and not primary:
        return False
    return True


def _verified_blocks(paper):
    return _unique([block for receipt in _web_receipts(paper) if _verify_receipt(receipt)
                    for block in receipt["binding"]["bindings"]])


def _primary_passages(paper):
    passages = []
    for entry in paper.get("observations", []):
        record = entry.get("record") or {}
        origin = _origin_source(entry.get("provenance"))
        if (origin in ("paperhub", "arxiv", "openalex", "user_supplied", "fulltext") and
                set(_aliases(record, {"source": origin})) & set(paper.get("aliases", []))):
            passages.extend(record.get("evidence") or [])
    return _unique(passages)


def _unverified_web_evidence(paper):
    verified = _verified_blocks(paper)
    if any(block not in verified for block in paper.get("evidence_blocks", [])):
        return True
    evidence = paper.get("evidence", [])
    primary = _primary_passages(paper) if evidence else ()
    if any(passage not in primary for passage in evidence):
        return True
    current = paper.get("source_binding_receipt")
    return bool(paper.get("source_binding") is not None and
                (not isinstance(current, dict) or not _verify_receipt(current) or
                 current["binding"] != paper["source_binding"]))


def confirmation_blocked(paper):
    """Use independently supported primary data or re-verified saved raw receipts."""
    if not has_native_web(paper):
        return False
    if _independent_primary(paper) is not None:
        return _unverified_web_evidence(paper)
    return not (_verified_web_state(paper) and paper["source_binding"]["binding_status"] == "bound")


def _migrate_unverified_web(value, preserve_original):
    """Quarantine old/forged web metadata once; caller owns the state-file lock."""
    changed = False
    for pid, paper in value["pool"].items():
        if not has_native_web(paper):
            continue
        primary = _independent_primary(paper)
        if primary is not None and not _unverified_web_evidence(paper):
            continue
        if primary is None and _verified_web_state(paper):
            continue
        if (paper.get("source_binding_quarantined") and paper.get("status") != "relevant" and
                not paper.get("aliases") and not paper.get("url") and not paper.get("evidence_blocks")):
            continue
        if not changed:
            preserve_original()
            changed = True
        prior = copy.deepcopy(paper)
        prior.pop("legacy_source_history", None)
        paper.setdefault("legacy_source_history", []).append(prior)
        if paper.get("status") != "unreviewed":
            paper.setdefault("judgment_history", []).append({**{key: paper.get(key) for key in JUDGMENT_FIELDS},
                "change_reason": "unverified_native_web_quarantined"})
        if primary is not None:
            paper["evidence_blocks"] = [block for block in paper.get("evidence_blocks", [])
                                        if block in _verified_blocks(paper)]
            paper["evidence"] = [passage for passage in paper.get("evidence", [])
                                 if passage in _primary_passages(paper)]
            current = paper.get("source_binding_receipt")
            if not isinstance(current, dict) or not _verify_receipt(current):
                valid_receipts = [receipt for receipt in paper.get("source_binding_receipts", [])
                                  if _verify_receipt(receipt)]
                for key in ("source_binding", "source_binding_receipt"):
                    paper.pop(key, None)
                paper["source_binding_receipts"] = valid_receipts
                paper["binding_status"] = "primary_supported"
            elif current["binding"] != paper.get("source_binding"):
                paper["source_binding"] = copy.deepcopy(current["binding"])
                paper["binding_status"] = current["binding"]["binding_status"]
            paper["confirmation_blocked"] = False
            paper["source_binding_legacy_repaired"] = True
            paper["evidence_revision"] = paper.get("evidence_revision", 0) + 1
            _reset_judgment(paper, value)
            _invalidate_scoring(value, "unverified_native_web_quarantined", [pid])
            value["coverage_gaps"] = _unique(value.get("coverage_gaps", []) + [
                "Unverified legacy web evidence was isolated from primary-supported candidate " + pid + "; re-review required"])
            continue
        paper["proposed_record"] = {key: copy.deepcopy(prior.get(key)) for key in
            ("title", "url", "abstract", "authors", "doi", "arxiv_id", "openalex_id", "source_id", "aliases")}
        for key in ("doi", "arxiv_id", "openalex_id", "source_id", "source_binding", "source_binding_receipt",
                    "source_binding_receipts"):
            paper.pop(key, None)
        paper.update(title="Unbound web candidate " + pid, url="", abstract="", authors=[], date=None, year=None,
                     aliases=[], evidence_blocks=[], binding_aliases=[], binding_required=True,
                     binding_status="pending", confirmation_blocked=True, source_binding_quarantined=True,
                     binding_reason_codes=["unverified_native_web_quarantined"])
        paper["evidence_revision"] = paper.get("evidence_revision", 0) + 1
        _reset_judgment(paper, value)
        _invalidate_scoring(value, "unverified_native_web_quarantined", [pid])
        gap = "Source binding requires re-verification for legacy or unverified native-web candidate " + pid
        value["coverage_gaps"] = _unique(value.get("coverage_gaps", []) + [gap])
    return changed


def _native_only(paper):
    return all(_origin_source(entry.get("provenance")) == "native_web"
               for entry in paper.get("observations", []))


def _apply_binding(paper, incoming, value):
    binding = copy.deepcopy(incoming["source_binding"])
    prior = paper.get("source_binding")
    if prior is not None and prior != binding:
        paper.setdefault("source_binding_history", []).append(copy.deepcopy(prior))
    if _native_only(paper) or paper.get("source_binding_quarantined"):
        previous_aliases = set(paper.get("binding_aliases", []))
        paper["aliases"] = sorted((set(paper["aliases"]) - previous_aliases) | set(binding_aliases(incoming)))
        supported = binding["scoring_record"]
        paper["title"] = supported.get("title") or "Unbound web candidate " + paper["paper_id"]
        paper["url"], paper["abstract"] = supported.get("url", ""), supported.get("abstract", "")
        for field, prefix in (("arxiv_id", "arxiv:"), ("doi", "doi:")):
            paper.pop(field, None)
            identities = [alias[len(prefix):] for alias in binding_aliases(incoming) if alias.startswith(prefix)]
            if identities:
                paper[field] = identities[0]
    paper["source_binding"] = binding
    paper["source_binding_receipt"] = copy.deepcopy(incoming["source_binding_receipt"])
    paper["source_binding_receipts"] = _unique(paper.get("source_binding_receipts", []) + [incoming["source_binding_receipt"]])
    paper["proposed_record"] = copy.deepcopy(incoming["proposed_record"])
    paper["binding_required"] = True
    paper.pop("source_binding_quarantined", None)
    paper["binding_aliases"] = binding_aliases(incoming)
    paper["binding_status"] = binding["binding_status"]
    paper["confirmation_blocked"] = confirmation_blocked(paper)
    paper["binding_reason_codes"] = copy.deepcopy(binding["reason_codes"])
    paper["evidence_blocks"] = _unique(paper.get("evidence_blocks", []) + binding["bindings"])
    paper["extraction_notes"] = copy.deepcopy(binding["scoring_record"].get("extraction_notes", []))
    paper["native_web_candidate_keys"] = _unique(paper.get("native_web_candidate_keys", []) + [incoming["native_web_candidate_key"]])


def worker_paper(paper):
    """Expose complete bound evidence while keeping proposed extraction in the audit store."""
    result = copy.deepcopy(paper)
    result["confirmation_blocked"] = confirmation_blocked(paper)
    if has_native_web(paper):
        for key in ("source_binding", "source_binding_history", "source_binding_receipt", "source_binding_receipts",
                    "legacy_source_history", "proposed_record", "judgment_history"):
            result.pop(key, None)
        result["observations"] = [entry for entry in result.get("observations", [])
                                  if _origin_source(entry.get("provenance")) != "native_web"]
        result["extraction_notes"] = [{key: val for key, val in entry.items() if key != "text"}
                                      for entry in result.get("extraction_notes", [])]
        blocks = result.get("evidence_blocks", [])
        evidence = result.get("evidence", [])
        verified = _verified_blocks(paper) if blocks else ()
        primary = _primary_passages(paper) if evidence else ()
        result["evidence_blocks"] = [block for block in blocks if block in verified]
        result["evidence"] = [passage for passage in evidence if passage in primary]
    return result


def _conflicting(left, right):
    def group(aliases):
        result = {}
        for alias in aliases:
            ns, val = alias.split(":", 1)
            result.setdefault(ns, set()).add(val)
        return result
    left, right = group(left), group(right)
    return any(left[ns].isdisjoint(right[ns]) for ns in left.keys() & right.keys())


def canonical_paper_id(value, paper_id):
    seen = set()
    redirects = value.get("identity_redirects", {})
    while paper_id in redirects:
        if paper_id in seen:
            raise ValueError("identity redirect cycle")
        seen.add(paper_id)
        paper_id = redirects[paper_id]
    return paper_id


def has_scoring_evidence(paper):
    """Identity-only stubs need metadata before a semantic assignment."""
    return any(isinstance(paper.get(k), str) and paper[k].strip()
               for k in ("title", "abstract", "full_text", "fulltext")) or bool(
                   paper.get("evidence_blocks") or paper.get("evidence"))


def _clearly_distinct(left, right):
    """A same-title hint alone must not conflate different identified authors' works."""
    if set(left.get("aliases", [])) & set(right.get("aliases", [])):
        return False
    def families(paper):
        result = set()
        for author in paper.get("authors", []):
            name = author.get("name", "") if isinstance(author, dict) else str(author)
            words = re.findall(r"[^\W\d_]+", name.casefold())
            if words and len(words[-1]) > 1:
                result.add(words[-1])
        return result
    la, ra = families(left), families(right)
    ld = {a for a in left.get("aliases", []) if a.startswith("doi:")}
    rd = {a for a in right.get("aliases", []) if a.startswith("doi:")}
    return bool(la and ra and la.isdisjoint(ra) and ld and rd and ld.isdisjoint(rd))


def unresolved_identity_groups(value):
    """Current IDs in unresolved duplicate suggestions or identifier collisions."""
    distinct = set()
    for decision in value.get("identity_history", []):
        if decision["decision"] == "distinct":
            ids = sorted(set(canonical_paper_id(value, pid) for pid in decision["paper_ids"]))
            distinct.update((left, right) for i, left in enumerate(ids) for right in ids[i + 1:])
    groups = [(g, False) for g in value.get("duplicate_suggestions", [])]
    groups += [(issue["paper_ids"], True) for issue in value.get("identity_conflicts", [])]
    links = {}
    for group, conflict in groups:
        ids = sorted({canonical_paper_id(value, pid) for pid in group} & set(value["pool"]))
        for i, left in enumerate(ids):
            for right in ids[i + 1:]:
                if ((left, right) not in distinct and
                        (conflict or not _clearly_distinct(value["pool"][left], value["pool"][right]))):
                    links.setdefault(left, set()).add(right)
                    links.setdefault(right, set()).add(left)
    result, seen = [], set()
    for pid in sorted(links):
        if pid in seen:
            continue
        pending, group = [pid], set()
        while pending:
            current = pending.pop()
            if current in group:
                continue
            group.add(current)
            pending.extend(links[current] - group)
        seen.update(group)
        result.append(sorted(group))
    return result


def unresolved_identity_ids(value):
    return sorted({pid for group in unresolved_identity_groups(value) for pid in group})


def _identity_evidence(reason, evidence, source):
    if any(not isinstance(text, str) or not text.strip() for text in (reason, evidence)):
        raise ValueError("identity decision requires a reason and explicit evidence")
    if not isinstance(source, (str, dict)) or not source:
        raise ValueError("identity decision requires a source locator")
    return {"reason": reason, "evidence": evidence, "source": copy.deepcopy(source), "time": _now_text()}


def _has_bound_evidence(paper):
    return ((paper.get("source_binding") or {}).get("binding_status") == "bound"
            and _verified_web_state(paper))


def _merge_verified_web_evidence(keep, duplicate):
    verified = [receipt for receipt in _web_receipts(duplicate)
                if _verify_receipt(receipt) and receipt["binding"]["bindings"]]
    if verified:
        aliases = _receipt_aliases(verified).intersection(duplicate["aliases"])
        keep["aliases"] = sorted(set(keep["aliases"]) | aliases)
        keep["source_binding_receipts"] = _unique(_web_receipts(keep) + verified)
        keep["evidence_blocks"] = _unique(keep.get("evidence_blocks", []) + [
            block for receipt in verified for block in receipt["binding"]["bindings"]])


def merge_identities(session_dir, keep_id, duplicate_ids, reason, evidence, source):
    """Main-writer evidence decision; conflicting stable identifiers cannot be overridden."""
    decision = _identity_evidence(reason, evidence, source)
    if not isinstance(duplicate_ids, list) or not duplicate_ids or keep_id in duplicate_ids or len(set(duplicate_ids)) != len(duplicate_ids):
        raise ValueError("provide distinct duplicate_ids excluding keep_id")
    def change(value):
        ids = [keep_id] + duplicate_ids
        if any(pid not in value["pool"] for pid in ids):
            raise ValueError("identity decision requires current paper IDs")
        papers = [value["pool"][pid] for pid in ids]
        if any(_conflicting(left["aliases"], right["aliases"])
               for i, left in enumerate(papers) for right in papers[i + 1:]):
            raise ValueError("conflicting stable identifiers require investigation; automatic override is prohibited")
        keep = papers[0]
        if (not _independent_primary(keep) and not _has_bound_evidence(keep)
                and any(_has_bound_evidence(duplicate) for duplicate in papers[1:])):
            raise ValueError("keep the verified native-web candidate to preserve its active source binding")
        previous_judgments = [{**{k: copy.deepcopy(p.get(k)) for k in (*JUDGMENT_FIELDS, *REVIEW_PROVENANCE_FIELDS)},
                               "original_paper_id": p["paper_id"], "change_reason": "identity_merge"}
                              for p in papers if p["status"] != "unreviewed"]
        for duplicate in papers[1:]:
            value.setdefault("merged_records", {})[duplicate["paper_id"]] = copy.deepcopy(duplicate)
            native = has_native_web(duplicate)
            if not native or _independent_primary(duplicate):
                for field, content in duplicate.items():
                    if field in POOL_OWNED_FIELDS or (native and field == "evidence_blocks"):
                        continue
                    if keep.get(field) in (None, "", [], {}):
                        keep[field] = copy.deepcopy(content)
                    elif field == "abstract" and len(str(content)) > len(str(keep[field])):
                        keep[field] = content
                    elif field in ("evidence", "evidence_blocks") and isinstance(content, list):
                        keep[field] = _unique(list(keep.get(field, [])) + content)
                keep["aliases"] = _unique(keep["aliases"] + duplicate["aliases"])
            if native:
                _merge_verified_web_evidence(keep, duplicate)
            for field in ("found_by", "observations", "judgment_history"):
                keep[field] = _unique(keep[field] + duplicate[field])
            value.setdefault("identity_redirects", {})[duplicate["paper_id"]] = keep_id
            del value["pool"][duplicate["paper_id"]]
        keep["judgment_history"] = _unique(keep["judgment_history"] + previous_judgments)
        for field in REVIEW_PROVENANCE_FIELDS:
            keep.pop(field, None)
        keep["evidence_revision"] += 1
        _reset_judgment(keep, value)
        _invalidate_scoring(value, "identity_merge", ids)
        value["identity_revision"] = value.get("identity_revision", 1) + 1
        value.setdefault("identity_history", []).append({**decision, "decision": "merge",
            "paper_ids": ids, "keep_id": keep_id, "identity_revision": value["identity_revision"]})
        return {"paper_id": keep_id, "retired_ids": duplicate_ids,
                "identity_revision": value["identity_revision"], "unresolved_ids": unresolved_identity_ids(value)}
    return mutate(session_dir, change)


def distinguish_identities(session_dir, paper_ids, reason, evidence, source):
    """Record evidence that a suggested group contains distinct works."""
    decision = _identity_evidence(reason, evidence, source)
    if not isinstance(paper_ids, list) or len(paper_ids) < 2 or len(set(paper_ids)) != len(paper_ids):
        raise ValueError("distinguish at least two different paper IDs")
    def change(value):
        if any(pid not in value["pool"] for pid in paper_ids):
            raise ValueError("identity decision requires current paper IDs")
        value["identity_revision"] = value.get("identity_revision", 1) + 1
        value.setdefault("identity_history", []).append({**decision, "decision": "distinct",
            "paper_ids": paper_ids, "identity_revision": value["identity_revision"]})
        return {"identity_revision": value["identity_revision"], "unresolved_ids": unresolved_identity_ids(value)}
    return mutate(session_dir, change)


def _merge_papers(value, papers, provenance=None, batch_id=None, *, parsed_source=False):
    if not isinstance(papers, list):
        raise ValueError("papers must be a list")
    pool, assigned, gaps, added = value["pool"], [], [], 0
    if not papers:
        return added, assigned, gaps
    by_alias, by_title = defaultdict(set), defaultdict(set)
    pool_order = {paper_id: index for index, paper_id in enumerate(pool)}
    for paper_id, stored in pool.items():
        for alias in stored["aliases"]:
            by_alias[alias].add(paper_id)
        by_title[_title_key(stored.get("title"))].add(paper_id)
    suggestions = {tuple(pair) for pair in value["duplicate_suggestions"]}
    for index, incoming in enumerate(papers):
        if not isinstance(incoming, dict):
            gaps.append({"record_index": index, "reason": "not an object", "record": incoming})
            continue
        native = has_native_web(incoming) or (isinstance(provenance, dict) and provenance.get("source") == "native_web")
        if native and not isinstance(incoming.get("source_binding"), dict):
            raise ValueError("native_web records must pass external_import source binding")
        aliases = _aliases(incoming, provenance if isinstance(provenance, dict) else None)
        title = incoming.get("title") if isinstance(incoming.get("title"), str) else ""
        if not native and not aliases and not (isinstance(title, str) and title.strip()):
            gaps.append({"record_index": index, "reason": "no recognizable identity", "record": incoming})
            continue
        matches = {paper_id for alias in aliases for paper_id in by_alias.get(alias, ())}
        candidates = [pool[paper_id] for paper_id in sorted(matches, key=pool_order.__getitem__)]
        compatible = [p for p in candidates if not _conflicting(p["aliases"], aliases)]
        paper = compatible[0] if len(compatible) == len(candidates) == 1 else None
        target = incoming.get("target_paper_id") if native else None
        if target:
            if (target not in pool or not has_native_web(pool[target]) or
                    not (_native_only(pool[target]) or pool[target].get("source_binding_quarantined"))):
                raise ValueError("target_paper_id must identify a native-web candidate in this run")
            paper = pool[target]
            if _conflicting(paper["aliases"], aliases):
                raise ValueError("corrected bound identity conflicts with existing stable identifiers")
            others = [p["paper_id"] for p in candidates if p is not paper]
            if others:
                value["identity_conflicts"].append({"paper_ids": [target] + others, "aliases": aliases, "batch_id": batch_id})
        original_aliases = set() if paper is None else set(paper["aliases"])
        original_title = None if paper is None else _title_key(paper.get("title"))
        if paper is None:
            paper_id = "p_" + uuid.uuid4().hex[:20]
            paper = {"paper_id": paper_id, "aliases": [], "title": title or "", "authors": [],
                     "date": None, "url": None, "abstract": "", "found_by": [], "observations": [],
                     "judgment_history": [], "evidence_revision": 0}
            _reset_judgment(paper, value)
            pool_order[paper_id] = len(pool)
            pool[paper_id] = paper
            added += 1
            if candidates:
                value["identity_conflicts"].append({"paper_ids": [p["paper_id"] for p in candidates] + [paper_id],
                                                     "aliases": aliases, "batch_id": batch_id})
            if title:
                matching_titles = by_title.get(_title_key(title), ())
                for other_id in sorted(matching_titles, key=pool_order.__getitem__):
                    pair = tuple(sorted((paper_id, other_id)))
                    if pair not in suggestions:
                        value["duplicate_suggestions"].append(list(pair))
                        suggestions.add(pair)
        before = _evidence_key(paper)
        paper["aliases"] = sorted(set(paper["aliases"]) | set(aliases))
        for field, content in incoming.items():
            if field not in POOL_OWNED_FIELDS and content not in (None, "", [], {}):
                if field in ("title", "abstract") and not isinstance(content, str):
                    continue
                if paper.get(field) in (None, "", [], {}):
                    paper[field] = copy.deepcopy(content)
                elif field == "abstract" and isinstance(content, str) and len(content) > len(str(paper[field])):
                    paper[field] = content
                elif field == "evidence" and isinstance(content, list):
                    paper[field] = _unique(list(paper.get(field, [])) + content)
        if native:
            _apply_binding(paper, incoming, value)
        paper_id, current_aliases, current_title = paper["paper_id"], set(paper["aliases"]), _title_key(paper.get("title"))
        for alias in original_aliases - current_aliases:
            by_alias[alias].discard(paper_id)
        for alias in current_aliases - original_aliases:
            by_alias[alias].add(paper_id)
        if original_title != current_title:
            if original_title is not None:
                by_title[original_title].discard(paper_id)
            by_title[current_title].add(paper_id)
        if not paper.get("date"):
            paper["date"] = incoming.get("publication_date")
        observation = {"record": incoming, "batch_id": batch_id, "provenance": provenance}
        if parsed_source:
            observation["parsed_source"] = True
        paper["observations"] = _unique(paper["observations"] + [observation])
        found = incoming.get("found_by") or []
        found = found if isinstance(found, list) else [found]
        paper["found_by"] = _unique(paper["found_by"] + found + ([] if provenance is None else [provenance]))
        if before != _evidence_key(paper):
            paper["evidence_revision"] += 1
            reason = "source_binding_changed" if native else "evidence_changed"
            if paper["status"] != "unreviewed":
                paper["judgment_history"].append({**{key: copy.deepcopy(paper.get(key)) for key in JUDGMENT_FIELDS},
                    "change_reason": reason})
                _reset_judgment(paper, value)
            if native:
                _invalidate_scoring(value, reason, [paper["paper_id"]])
        assigned.append(paper["paper_id"])
    return added, assigned, gaps


def successful_source_request_keys(snapshot):
    return {key for batch in snapshot.get("batches", {}).values()
            if isinstance(batch, dict) and (batch.get("outcome") or {}).get("status") == "success"
            and (key := batch.get("request_key"))}


def commit_batch(session_dir, batch_id, papers, *, provenance=None, raw_path=None,
                 request_key=None, outcome=None, cursor=None, expected_segment_id=None):
    initial = _read_state_file(session_dir)
    ensure_active(initial, segment_id=expected_segment_id)
    segment_id = initial["budget"]["segment_id"]
    if not isinstance(batch_id, str) or not batch_id.strip():
        raise ValueError("batch_id must be a nonempty string")
    if not isinstance(papers, list):
        raise ValueError("papers must be a list")
    if raw_path is not None and not os.path.isfile(raw_path):
        raise ValueError("raw response must be saved before committing")
    native = ((isinstance(provenance, dict) and provenance.get("source") == "native_web") or
              any(has_native_web(paper) for paper in papers if isinstance(paper, dict)))
    if native:
        directory = external_raw_directory(session_dir)
        if (not owns_external_raw_path(directory, raw_path) or
                not isinstance(provenance, dict) or provenance.get("source") != "native_web"):
            raise ValueError("native_web writes require external_import and an existing raw-external envelope")
        with open(raw_path, encoding="utf-8") as stream:
            saved = json.load(stream)
        if saved.get("source") != "native_web" or saved.get("batch_id") != batch_id:
            raise ValueError("native_web raw envelope does not match this batch")
        expected = native_records(saved, raw_path)
        if papers != expected:
            raise ValueError("native_web records or receipts do not match the re-parsed saved raw envelope")
    payload = {"papers": papers, "provenance": provenance, "request_key": request_key,
               "outcome": outcome, "cursor": cursor}
    digest = hashlib.sha256(_canonical(payload).encode()).hexdigest()
    def replay(value):
        existing = value["batches"].get(batch_id)
        if existing is None:
            return None
        if existing["digest"] != digest:
            raise ValueError("batch_id reused with different content")
        return {"added": 0, "total_pool": len(value["pool"]), "paper_ids": existing["paper_ids"], "duplicate": True}

    existing = replay(initial)
    if existing is not None:
        return existing

    def change(value):
        existing = replay(value)
        if existing is not None:
            return NoStateChange(existing)
        captured = bool(raw_path and request_key and _origin_source(provenance) in predicates.PROVIDERS)
        added, ids, gaps = _merge_papers(value, papers, provenance, batch_id, parsed_source=captured)
        value["batches"][batch_id] = {
            "batch_id": batch_id, "segment_id": segment_id, "digest": digest, "paper_ids": ids, "raw_path": raw_path,
            "provenance": provenance, "request_key": request_key, "outcome": outcome or {"status": "success"},
            "cursor": cursor, "parsing_gaps": gaps, "committed_at_epoch": time.time(),
            "after_deadline": time.time() > research_deadline(value["budget"])}
        return {"added": added, "added_papers": added, "total_pool": len(value["pool"]),
                "pool_size": len(value["pool"]), "paper_ids": ids, "parsing_gaps": gaps, "duplicate": False}
    return mutate(session_dir, change, expected_segment_id=segment_id)


def source_plan_id(storage_key):
    return storage_key.partition(":")[2] if ":" in storage_key else storage_key


def register_source_plan(session_dir, plan_id, plan, expected_segment_id, *, queued_for_jev=False, yield_probe=False):
    def change(value):
        entry = {**copy.deepcopy(plan), "segment_id": expected_segment_id}
        key = str(expected_segment_id) + ":" + plan_id
        existing = value.setdefault("source_plans", {}).get(key)
        if existing is not None and {k: v for k, v in existing.items() if k not in ("queued_for_jev", "yield_probe")} != entry:
            raise ValueError("source plan ID already belongs to different work")
        if queued_for_jev or (existing or {}).get("queued_for_jev"):
            entry["queued_for_jev"] = True
        if yield_probe or (existing or {}).get("yield_probe"):
            entry["yield_probe"] = True
        value["source_plans"][key] = entry
        return {"plan_id": plan_id}
    return mutate(session_dir, change, expected_segment_id=expected_segment_id)


def add_papers(session_dir, papers):
    return commit_batch(session_dir, "manual-" + uuid.uuid4().hex, papers, provenance={"source": "manual"})


def add_queries(session_dir, queries):
    def change(value):
        before = len(value["searched_queries"])
        value["searched_queries"] = _unique(value["searched_queries"] + [str(q).strip() for q in queries if str(q).strip()])
        return {"added": len(value["searched_queries"]) - before, "total_queries": len(value["searched_queries"])}
    return mutate(session_dir, change)


def add_query(session_dir, query):
    return add_queries(session_dir, [query])


def record_round(session_dir, payload):
    subtopics = payload.get("subtopics")
    if subtopics is not None and not isinstance(subtopics, list):
        raise ValueError("round subtopics must be an array")
    batch_id = payload.get("batch_id") or "round-" + hashlib.sha256(_canonical(payload).encode()).hexdigest()
    result = commit_batch(session_dir, batch_id, payload.get("papers", []), provenance=payload.get("provenance"))
    if not result["duplicate"]:
        def change(value):
            value["searched_queries"] = _unique(value["searched_queries"] + payload.get("queries", []))
            value["subtopic_coverage"].update(payload.get("coverage") or {})
            if subtopics:
                value["subtopics"] = subtopics
            if payload.get("finish_round", True):
                value["rounds_completed"] += 1
            return value["rounds_completed"]
        result["round"] = mutate(session_dir, change)
    return result


def finish_round(session_dir, new_papers):
    def change(value):
        value["rounds_completed"] += 1
        value["dry_rounds"] = value["dry_rounds"] + 1 if new_papers == 0 else 0
        return {"rounds_completed": value["rounds_completed"], "dry_rounds": value["dry_rounds"]}
    return mutate(session_dir, change)


def snapshot_counts(value):
    counts = {status: 0 for status in STATUSES}
    for paper in value["pool"].values():
        counts[paper["status"]] += 1
    return counts


def _binding_pending_ids(value):
    return [pid for pid, paper in value["pool"].items() if confirmation_blocked(paper)]


def evaluation_counts(value, *, binding_pending=None):
    """Separate record counts from identity-cleared distinct candidate counts."""
    pending = set(unresolved_identity_ids(value))
    blocked = set(_binding_pending_ids(value) if binding_pending is None else binding_pending)
    reviewed = {pid for pid, paper in value["pool"].items() if paper["status"] != "unreviewed"}
    relevant = {pid for pid, paper in value["pool"].items()
                if paper["status"] == "relevant" and pid not in blocked}
    return {"raw_n": len(reviewed), "raw_R": len(relevant),
            "n": len(reviewed - pending), "R": len(relevant - pending),
            "identity_pending": len(pending), "identity_pending_reviewed": len(reviewed & pending),
            "identity_pending_relevant": len(relevant & pending),
            "source_binding_pending": len(blocked)}


def summary(session_dir):
    with binding_verification_context(session_dir):
        value = read_state(session_dir)
        if value is None:
            return {"error": "State not initialized"}
        counts, binding_pending = snapshot_counts(value), _binding_pending_ids(value)
        return {"query": value["query"], "run_id": value["run_id"], "revision": value["revision"],
                "pool_size": len(value["pool"]), "counts": counts,
                **evaluation_counts(value, binding_pending=binding_pending),
                "scope_version": value["scope_version"],
                "identity_revision": value.get("identity_revision", 1),
                "unresolved_identity_ids": unresolved_identity_ids(value),
                "source_binding_pending_ids": binding_pending,
                "queries_searched": len(value["searched_queries"]), "rounds_completed": value["rounds_completed"],
                "budget": _budget_status(value), "stop_reason": value.get("stop_reason")}


def _input(path):
    if not path or path == "-":
        return json.load(sys.stdin)
    with open(path, encoding="utf-8") as stream:
        return json.load(stream)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["init", "read", "add-papers", "add-query", "add-queries",
                                          "record-round", "finish-round", "summary", "budget", "resume", "stop", "change-scope",
                                          "merge-identities", "distinguish-identities"])
    parser.add_argument("--dir", "-d", required=True)
    parser.add_argument("--query", "-q", default=None)
    parser.add_argument("--input", "-i")
    parser.add_argument("--scope")
    parser.add_argument("--mode", choices=sorted(search_policy.MODE_ALIASES))
    parser.add_argument("--time-budget-minutes", type=float)
    parser.add_argument("--selection-reserve-seconds", type=float)
    parser.add_argument("--delivery-window-seconds", type=float, default=120)
    parser.add_argument("--started-at-epoch", type=float)
    parser.add_argument("--reason", default="budget_limit")
    parser.add_argument("--new-papers", type=int, default=0)
    args = parser.parse_args()
    try:
        if args.action == "init":
            result = init_state(args.dir, args.query or "", args.mode, args.time_budget_minutes,
                                args.selection_reserve_seconds, _input(args.scope) if args.scope else None,
                                args.started_at_epoch, args.delivery_window_seconds)
        elif args.action == "resume":
            result = resume_state(args.dir, args.time_budget_minutes if args.time_budget_minutes is not None else 15,
                                  args.started_at_epoch, args.delivery_window_seconds)
        elif args.action == "change-scope":
            result = change_scope(args.dir, _input(args.input), args.query)
        elif args.action == "merge-identities":
            result = merge_identities(args.dir, **_input(args.input))
        elif args.action == "distinguish-identities":
            result = distinguish_identities(args.dir, **_input(args.input))
        elif args.action == "stop":
            result = stop_run(args.dir, args.reason, **(_input(args.input) if args.input else {}))
        elif args.action == "add-papers":
            data = _input(args.input)
            result = add_papers(args.dir, data if isinstance(data, list) else data.get("papers", data.get("results", [])))
        elif args.action == "add-query":
            result = add_query(args.dir, args.query or "")
        elif args.action == "add-queries":
            data = _input(args.input)
            result = add_queries(args.dir, data if isinstance(data, list) else data["queries"])
        elif args.action == "record-round":
            result = record_round(args.dir, _input(args.input))
        elif args.action == "finish-round":
            result = finish_round(args.dir, args.new_papers)
        else:
            result = {"read": read_state, "summary": summary, "budget": budget_status}[args.action](args.dir)
        print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
    except (ValueError, OSError, KeyError, TypeError) as exc:
        parser.exit(2, str(exc) + "\n")


if __name__ == "__main__":
    main()
