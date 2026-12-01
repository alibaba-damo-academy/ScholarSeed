#!/usr/bin/env python3
"""Run bounded, durable source batches; recover captured responses without re-fetching."""
import argparse
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
import json
from pathlib import Path
import sys
import time
import uuid

import sources
import state
import transport
import scheduler

UNTIMED_CAPTURE_SECONDS = 60.0
RECOVERY_LOCK_TIMEOUT = .2
PLAN_ADMISSION_LOCK_TIMEOUT = 1.
ADMISSION_REFRESH_SECONDS = 1.0


def _load_plan(path):
    if path == "-":
        value = json.load(sys.stdin)
    else:
        with open(path, encoding="utf-8") as stream:
            value = json.load(stream)
    if not isinstance(value, dict):
        raise ValueError("plan must be an object")
    return value


def _normalize_queries(plan):
    items = plan.get("queries", [])
    if not isinstance(items, list):
        raise ValueError("queries must be a list")
    items = list(items)
    if plan.get("citation_ids"):
        items.append({"source": "paperhub", "mode": "references",
                      "ids": plan["citation_ids"], "limit": plan.get("citation_limit", 100)})
    if plan.get("auto_citations"):
        raise ValueError("Select citation seeds from evidence and provide citation_ids or explicit queries")
    result, seen = [], set()
    for item in items:
        query = sources.normalize_query(item)
        key = sources.request_key(sources.request_spec(query))
        if key not in seen:
            result.append((query, key))
            seen.add(key)
    return result


def _batch_id(plan_id, index):
    return f"{plan_id}-{index:04d}"


def _unstarted_queries(snapshot, plan_id, normalized):
    successful = state.successful_source_request_keys(snapshot)
    batches = snapshot.get("batches", {})
    pending, skipped = [], []
    for index, (query, key) in enumerate(normalized):
        if key in successful:
            skipped.append({"query": query, "reason": "identical_successful_request"})
        elif _batch_id(plan_id, index) in batches:
            skipped.append({"query": query, "reason": "source_batch_already_committed"})
        else:
            pending.append((index, query, key))
    return pending, skipped


def _commit(session, batch_id, parsed, expected_segment_id=None):
    papers = parsed["papers"]
    query = parsed["query"]
    outcome = {k: v for k, v in parsed.items()
               if k not in {"papers", "query", "request_key", "raw_path", "timing"}}
    provenance = {"source": query["source"], "mode": query["mode"],
                  "query": query.get("query"), "seed": query.get("ids"),
                  "batch_id": batch_id, "raw_path": parsed["raw_path"]}
    committed = state.commit_batch(session, batch_id, papers, provenance=provenance,
                                   raw_path=parsed["raw_path"],
                                   request_key=parsed["request_key"],
                                   outcome=outcome, cursor=parsed.get("next_query"),
                                   expected_segment_id=expected_segment_id)
    return {"batch_id": batch_id, "source": query["source"],
            "status": parsed["status"], "returned_count": parsed.get("returned_count"),
            "parsed_count": parsed["parsed_count"], "added": committed.get("added", 0),
            "total_pool": committed.get("total_pool"), "raw_path": parsed["raw_path"],
            "next_query": parsed.get("next_query"), "followups": parsed.get("followups", []),
            "missing_ids": parsed.get("missing_ids", []),
            "parsing_gaps": parsed.get("parsing_gaps", []),
            "timing": parsed.get("timing"),
            "error_code": parsed.get("error_code"), "truncated": parsed.get("truncated", False)}


def recover(session):
    snapshot = state.read_state(session)
    if snapshot is None:
        raise ValueError("session is not initialized")
    state.ensure_active(snapshot)
    segment_id = snapshot["budget"]["segment_id"]
    committed = snapshot.get("batches", {})
    results, problems = [], []

    def research_capture(journal):
        batch_id = transport.safe_batch_id(journal["batch_id"])
        if batch_id in committed:
            return False
        query = journal.get("query")
        if not isinstance(query, dict):
            raise ValueError("raw capture query must be an object")
        if query.get("mode") == "quota" or sources.is_legacy_diagnostic_capture(journal):
            return False
        sources.validate_year_filters(query)
        return True

    for path in sorted((Path(session) / "raw").glob("*.json")):
        try:
            journal = transport.recover_journal(path, deadline=time.time() + RECOVERY_LOCK_TIMEOUT,
                                                eligible=research_capture)
            batch_id = transport.safe_batch_id(journal["batch_id"])
            if not research_capture(journal):
                continue
            if not journal.get("complete"):
                problems.append({"raw_path": str(path.resolve()), "error_type": "capture_incomplete",
                                 "batch_id": batch_id, "retryable": True})
                continue
            parsed = sources.parse_envelope(journal)
            parsed.update(raw_path=str(path.resolve()), request_key=journal["request_key"],
                          query=journal["query"])
            results.append(_commit(session, batch_id, parsed, expected_segment_id=segment_id))
        except sources.UnsupportedYearFilterError as error:
            problems.append({"raw_path": str(path.resolve()), "error_type": type(error).__name__,
                             "error": transport.redact(str(error))})
        except (OSError, ValueError, TypeError, KeyError) as error:
            problems.append({"raw_path": str(path.resolve()), "error_type": type(error).__name__})
    return {"recovered": results, "recovery_gaps": problems}


def _fetch_active(session, segment_id, query, raw_dir, batch_id, deadline):
    current = state._read_state_file(session)
    state.ensure_active(current, segment_id=segment_id)
    admission = scheduler.QueryAdmission(current)
    admission.guard(query)
    reserved = False
    if admission.is_hydration(query):
        def reserve_hydration(value):
            latest = scheduler.QueryAdmission(value)
            latest.guard(query)
            if latest.is_hydration(query):
                counts = value.setdefault("pipeline", {}).setdefault("hydration_requests", {})
                key = str(segment_id)
                counts[key] = counts.get(key, 0) + 1
                return True
            return False
        reserved = state.mutate(session, reserve_hydration, expected_segment_id=segment_id)
    started = time.time()
    parsed = sources.fetch(query, raw_dir, batch_id, deadline)
    ended = time.time()
    if reserved and parsed.get("attempts") == 0 and parsed.get("error_code") in transport.LOCAL_PRE_REQUEST_REJECTIONS:
        def release_hydration(value):
            counts = value["pipeline"]["hydration_requests"]
            key = str(segment_id)
            counts[key] = max(0, counts[key] - 1)
        try:
            state.mutate(session, release_hydration, expected_segment_id=segment_id)
        except state.ResearchClosedError:
            pass
        except (OSError, ValueError, KeyError) as error:
            parsed["parsing_gaps"].append({"reason": "local_hydration_reservation_not_released",
                                           "error_type": type(error).__name__})
    parsed["timing"] = {"started_at_epoch": started, "finished_at_epoch": ended,
                        "wall_seconds": max(0., ended - started)}
    return parsed


def _interruption(snapshot, segment_id):
    if snapshot is None:
        return "state_missing"
    return snapshot.get("stop_reason") or (
        "budget_segment_changed" if snapshot["budget"]["segment_id"] != segment_id else None)


def run_plan(session, plan, workers=3, *, expected_segment_id=None):
    session = str(Path(session).resolve())
    if not isinstance(plan, dict):
        raise ValueError("plan must be an object")
    normalized = _normalize_queries(plan)
    plan_id = transport.safe_batch_id(str(plan.get("batch_id") or ("round-" + uuid.uuid4().hex)))
    try:
        transport.safe_batch_id(_batch_id(plan_id, max(0, len(normalized) - 1)))
    except ValueError as error:
        raise ValueError("plan batch_id must leave room for the generated query batch suffix") from error
    snapshot = state.read_state(session)
    if snapshot is None:
        raise ValueError("initialize the session with state.py before searching")
    state.ensure_active(snapshot, segment_id=expected_segment_id)
    budget = snapshot.get("budget") or {}
    if not budget.get("enabled"):
        raise ValueError("an enabled research budget is required")
    deadline = state.research_deadline(budget)
    segment_id = budget["segment_id"]
    plan_path = Path(session) / "plans" / (plan_id + ".json")
    with state.file_lock(str(plan_path) + ".lock", deadline=min(deadline, time.time() + PLAN_ADMISSION_LOCK_TIMEOUT)):
        return _run_admitted_plan(session, plan, normalized, plan_id, plan_path, workers, segment_id)


def _run_admitted_plan(session, plan, normalized, plan_id, plan_path, workers, segment_id):
    snapshot = state._read_state_file(session)
    state.ensure_active(snapshot, segment_id=segment_id)
    budget = snapshot["budget"]
    deadline = state.research_deadline(budget)
    batch_ids = [_batch_id(plan_id, index) for index in range(len(normalized))]
    # Keep original indices when an earlier operation already committed: replay
    # must address the same raw journal, including after a mid-plan crash.
    pending, skipped = _unstarted_queries(snapshot, plan_id, normalized)
    try:
        with plan_path.open(encoding="utf-8") as stream:
            existing = json.load(stream)
    except FileNotFoundError:
        existing = None
    else:
        if not isinstance(existing, dict) or existing.get("input_plan") != plan:
            raise ValueError("plan batch_id belongs to different plan content")
    previous = (existing or {}).get("operations")
    recorded = {}
    if isinstance(previous, list):
        known_batches = set(batch_ids)
        for row in previous:
            batch_id = row.get("batch_id") if isinstance(row, dict) else None
            if isinstance(batch_id, str) and batch_id in known_batches:
                recorded[batch_id] = row
    operations = []
    envelope = {"plan_id": plan_id, "input_plan": plan, "started_at_epoch": time.time(),
                "queued_queries": [query for _, query, _ in pending], "skipped": skipped,
                "operations": list(recorded.values()), "not_started": []}
    publish = bool(pending) or existing is None or not existing.get("finished_at_epoch")
    if publish:
        state.register_source_plan(session, plan_id, {
            "queries": [query for query, _ in normalized], "batch_ids": batch_ids}, segment_id)
        transport.atomic_json(plan_path, envelope)

    def record_operation(operation):
        operations.append(operation)
        recorded[operation["batch_id"]] = operation
        envelope["operations"] = list(recorded.values())

    workers = max(1, min(3, int(workers)))
    active = {}
    interrupted = None
    paused = None
    current, signature, admission = None, None, None
    last_refresh = 0.
    refresh = True
    executor = ThreadPoolExecutor(max_workers=workers)
    try:
        while pending or active:
            observed = state.state_file_signature(session)
            now = time.monotonic()
            if refresh or observed != signature or now - last_refresh >= ADMISSION_REFRESH_SECONDS:
                current = state._read_state_file(session)
                signature, last_refresh, admission = observed, now, None
            interrupted = _interruption(current, segment_id)
            while pending and not interrupted and len(active) < workers and time.time() < deadline:
                if admission is None:
                    admission = scheduler.QueryAdmission(current)
                decision = admission.decision
                eligible = []
                for position, item in enumerate(pending):
                    try:
                        admission.guard(item[1])
                        eligible.append((position, item))
                    except scheduler.SchedulingPaused as reason:
                        paused = reason.reason
                available = decision["candidate_headroom"] - sum(
                    item[2].get("limit", 40) for item in active.values()
                    if not admission.is_hydration(item[2]))
                if not eligible:
                    break
                fitting = [(i, item) for i, item in eligible
                           if not decision["enabled"] or admission.is_hydration(item[1])
                           or item[1].get("limit", 40) <= available]
                if not fitting and not active:
                    # One intact source page may exceed the soft target. It runs alone,
                    # remains inside the hard WIP allowance, and never rewrites query IDs.
                    fitting = [(i, item) for i, item in eligible
                               if item[1].get("limit", 40) <= decision["single_page_headroom"]]
                if not fitting:
                    paused = "request_exceeds_candidate_headroom"
                    break
                position, (index, query, key) = fitting[0]
                pending.pop(position)
                paused = None
                batch_id = batch_ids[index]
                capture_deadline = time.time() + UNTIMED_CAPTURE_SECONDS if state.is_unlimited(budget) else deadline
                future = executor.submit(
                    _fetch_active, session, segment_id, query, Path(session) / "raw", batch_id, capture_deadline)
                active[future] = (index, batch_id, query, key)
            if not active:
                break
            done, _ = wait(active, timeout=max(0.01, min(0.2, deadline - time.time())), return_when=FIRST_COMPLETED)
            refresh = bool(done)
            for future in done:
                index, batch_id, query, key = active.pop(future)
                try:
                    parsed = future.result()
                    record_operation(_commit(session, batch_id, parsed, expected_segment_id=segment_id))
                except scheduler.SchedulingPaused as reason:
                    pending.append((index, query, key))
                    pending.sort(key=lambda item: item[0])
                    paused = reason.reason
                except (OSError, ValueError, TypeError, KeyError) as error:
                    # Keep the durable raw journal recoverable if parse/import failed.
                    record_operation({"batch_id": batch_id, "source": query["source"],
                                      "status": "uncommitted", "error_type": type(error).__name__,
                                      "raw_path": str(Path(session) / "raw" / (batch_id + ".json"))})
                transport.atomic_json(plan_path, envelope)
            if interrupted or time.time() >= deadline:
                for future, (index, batch_id, query, key) in active.items():
                    future.cancel()
                    record_operation({"batch_id": batch_id, "source": query["source"],
                                      "status": "unfinished_after_stop" if interrupted else "unfinished_at_deadline",
                                      "raw_path": str(Path(session) / "raw" / (batch_id + ".json"))})
                break
    finally:
        # Captures have finite deadlines. Stop waiting cannot cancel a remote request.
        executor.shutdown(wait=False)
    current = state._read_state_file(session)
    interrupted = interrupted or _interruption(current, segment_id)
    envelope["not_started"] = [q for _, q, _ in pending]
    envelope["pause_reason"] = paused if pending else None
    envelope["scheduler"] = scheduler.decide(current) if current is not None else None
    envelope["finished_at_epoch"] = time.time()
    envelope["stop_reason"] = (interrupted or ("budget_limit" if time.time() >= deadline else
                               "selection_reserve" if paused == "selection_reserve" else
                               "scheduler_paused" if pending and paused else
                               "selection_reserve" if pending else "batch_complete"))
    if publish:
        transport.atomic_json(plan_path, envelope)
    return {"plan_id": plan_id, "plan_path": str(plan_path), "operations": operations,
            "skipped": skipped, "not_started": envelope["not_started"],
            "pause_reason": envelope["pause_reason"], "scheduler": envelope["scheduler"],
            "stop_reason": envelope["stop_reason"], "budget": state.budget_status(session)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--session", required=True)
    parser.add_argument("--plan", help="JSON plan file, or - for stdin")
    parser.add_argument("--recover", action="store_true")
    parser.add_argument("--workers", type=int, default=3)
    args = parser.parse_args()
    if not args.plan and not args.recover:
        parser.error("provide --plan or --recover")
    try:
        result = {}
        if args.recover:
            result["recovery"] = recover(args.session)
        if args.plan:
            result["search"] = run_plan(args.session, _load_plan(args.plan), args.workers)
        print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
        return 0
    except (ValueError, OSError, KeyError, TypeError) as error:
        print(json.dumps({"error_type": type(error).__name__, "error": transport.redact(str(error))}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
