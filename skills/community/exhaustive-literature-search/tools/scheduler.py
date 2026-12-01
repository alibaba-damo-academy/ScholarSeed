#!/usr/bin/env python3
"""Pipeline scheduling from persisted state, without network calls.

Thresholds control work in progress; they certify neither quality nor recall.
Legacy sessions retain their existing guards unless pipeline.enabled is true.
"""
import argparse
import copy
import json
import math
import sys
import time

import sources
import state
from settings import DISCOVERY_SOURCES, SCOPE_SOURCES, valid_source_list
from transport import redact

BATCH_SIZE = 30
RATE_WINDOW_SECONDS = 120.0
HYDRATION_REQUEST_LIMIT = 6
DETAIL_BATCH_LIMIT = 50
JEV_BUFFER_SECONDS = 30.0
JEV_SUBMISSION_SECONDS = 3.0


class SchedulingPaused(ValueError):
    def __init__(self, reason, decision):
        super().__init__(reason)
        self.reason, self.decision = reason, decision


def _finite(value, default=0.0):
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) else default


def _source_policy(snapshot):
    pipeline = snapshot.get("pipeline") or {}
    restriction = (snapshot.get("scope") or {}).get("source_restrictions", [])
    explicit = pipeline.get("allowed_sources")
    if not valid_source_list(restriction, SCOPE_SOURCES) or (
            explicit is not None and not valid_source_list(explicit, DISCOVERY_SOURCES)):
        return [], "source_policy_unresolved"
    allowed = set(DISCOVERY_SOURCES if explicit is None else explicit)
    if restriction:
        allowed.intersection_update(restriction)
    return sorted(allowed), None if allowed else "no_allowed_sources"


def _canonical_id(snapshot, pid):
    redirects, seen = snapshot.get("identity_redirects", {}), set()
    while pid in redirects and pid not in seen:
        seen.add(pid)
        pid = redirects[pid]
    return pid


def _throughput(snapshot, budget, now):
    started, segment = _finite(budget.get("started_at_epoch"), now), budget.get("segment_id")
    batches = snapshot.get("scoring_batches", {})
    assignments = [_finite(b.get("created_at_epoch"), started) for b in batches.values()
                   if b.get("segment_id") == segment]
    anchor = max(started, min(assignments, default=started))
    window_start = max(anchor, now - RATE_WINDOW_SECONDS)
    events = []
    for event in snapshot.get("evaluation_history", []):
        stamp = _finite(event.get("time_epoch"), -1)
        event_segment = event.get("segment_id", batches.get(event.get("batch_id"), {}).get("segment_id", segment))
        if (event_segment == segment and started <= stamp <= now
                and event.get("scope_version") == snapshot.get("scope_version")
                and event.get("rubric_version") == snapshot.get("rubric_version")):
            events.append((stamp, event))
    seen, recent = set(), set()
    pool = snapshot.get("pool", {})
    for stamp, event in sorted(events, key=lambda item: item[0]):
        for raw_id in event.get("paper_ids", []):
            pid = _canonical_id(snapshot, raw_id)
            if pid in seen:
                continue
            seen.add(pid)
            paper = pool.get(pid, {})
            if not state.has_scoring_evidence(paper):
                continue
            if (stamp >= window_start and paper.get("status") not in (None, "unreviewed")
                    and paper.get("scope_version") == snapshot.get("scope_version")
                    and paper.get("rubric_version") == snapshot.get("rubric_version")):
                recent.add(pid)
    wall = max(0., now - window_start)
    return {"unique_committed_in_window": len(recent), "unique_committed_in_segment": len(seen),
            "window_start_epoch": window_start, "window_end_epoch": now, "wall_seconds": wall,
            "committed_per_second": len(recent) / max(1., wall) if events else None,
            "confidence": "observed" if events else "cold_start",
            "basis": "distinct formally committed current-scope IDs / one shared wall interval; worker times are not summed"}


def _query_key(query):
    return json.dumps(sources.normalize_query(query), sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def _pool_aliases(snapshot):
    return {alias for paper in snapshot.get("pool", {}).values() for alias in paper.get("aliases", [])}


class _HydrationIndex:
    def __init__(self, snapshot):
        self._snapshot = snapshot
        self._aliases = None

    def contains(self, query):
        ids, source = query.get("ids", []), query.get("source")
        if query.get("mode") != "papers" or not ids:
            return False
        if self._aliases is None:
            self._aliases = _pool_aliases(self._snapshot)
        for identifier in ids:
            record = {"source": source, "source_id": identifier}
            if source in ("arxiv", "openalex"):
                record[source + "_id"] = identifier
            if not self._aliases.intersection(state._aliases(record)):
                return False
        return True


class QueryAdmission:
    """Evaluate a batch of queries against one unchanged scheduling snapshot."""

    def __init__(self, snapshot, now=None, *, decision=None):
        self._hydration = _HydrationIndex(snapshot)
        self.decision = decide(snapshot, now, _hydration=self._hydration) if decision is None else decision

    def is_hydration(self, query):
        return self._hydration.contains(query)

    def guard(self, query):
        operation = "hydrate" if self.is_hydration(query) else "discover"
        decision = _guard_decision(self.decision, operation)
        if operation == "hydrate" and len(query["ids"]) > DETAIL_BATCH_LIMIT:
            raise SchedulingPaused("detail_batch_limit", decision)
        if operation == "discover" and decision["retrieval_headroom_seconds"] == 0:
            raise SchedulingPaused("selection_reserve", decision)
        if query["source"] not in decision["allowed_sources"]:
            raise SchedulingPaused("source_restricted", decision)
        if (decision["enabled"] and query.get("mode") == "references"
                and decision["backlog"]["metadata_pending"]):
            raise SchedulingPaused("hydrate_references_first", decision)
        return decision


def _jev_timing(snapshot, batch_slots):
    """Estimate one four-request lane from completed, validated Jev attempts."""
    samples = []
    for batch in snapshot.get("scoring_batches", {}).values():
        if (batch.get("segment_id") != snapshot.get("budget", {}).get("segment_id")
                or batch.get("scope_version") != snapshot.get("scope_version")
                or batch.get("rubric_version") != snapshot.get("rubric_version")):
            continue
        for attempt in batch.get("attempts", {}).values():
            metric = attempt.get("jev_metrics") or {}
            elapsed, count = _finite(metric.get("evaluation_seconds")), _finite(metric.get("committed"))
            if elapsed > 0 and count > 0 and attempt.get("execution_complete"):
                samples.append((attempt.get("completed_at_epoch", 0), elapsed / count,
                                _finite(metric.get("request_p90_seconds"), 3.0)))
    recent = sorted(samples)[-6:]
    costs = sorted(sample[1] for sample in recent)
    tails = sorted(sample[2] for sample in recent)
    index = min(len(recent) - 1, int(len(recent) * .75))
    cost = max(.01, costs[index]) if recent else .75
    tail = max(.01, tails[index]) if recent else 3.0
    return {"seconds_per_paper_per_lane": cost, "request_tail_seconds": tail,
            "papers_per_second": batch_slots / cost, "confidence": "observed" if recent else "cold_start",
            "completed_attempts": len(recent)}


def _dispatch_limit(snapshot, remaining, jev=None):
    if jev is not None:
        cost = jev["seconds_per_paper_per_lane"]
        available = remaining - JEV_SUBMISSION_SECONDS - jev["request_tail_seconds"]
        return int(min(BATCH_SIZE, max(0, available / cost))), cost
    costs = []
    for batch in snapshot.get("scoring_batches", {}).values():
        if batch.get("segment_id") != snapshot.get("budget", {}).get("segment_id") or batch.get("status") != "complete":
            continue
        stamps = [e.get("at_epoch", 0) for e in batch.get("validation_history", [])]
        end = max(stamps + [batch.get("returned_at_epoch", 0)])
        count = len(batch.get("paper_ids", []))
        duration = end - batch.get("created_at_epoch", end)
        if count and duration > 0:
            costs.append((end, duration / count))
    recent = sorted(c for _, c in sorted(costs)[-5:])
    cost = max(1., recent[min(len(recent) - 1, int(len(recent) * .75))]) if recent else 6.
    return int(min(BATCH_SIZE, max(0, (remaining - 10.) / cost))), cost


def _continuations(snapshot, allowed):
    batches = snapshot.get("batches", {})
    consumed = set()
    for plan in snapshot.get("source_plans", {}).values():
        for query, bid in zip(plan.get("queries", []), plan.get("batch_ids", [])):
            if (batches.get(bid, {}).get("outcome") or {}).get("status") == "success":
                consumed.add(_query_key(query))
    result, gaps, seen, failures = [], [], set(), []
    successful_requests = state.successful_source_request_keys(snapshot)

    def add(query, origin):
        if not isinstance(query, dict) or query.get("source") not in allowed:
            return
        key = _query_key(query)
        if key in consumed or key in seen:
            return
        seen.add(key)
        candidate = {**origin, "query": copy.deepcopy(query)}
        try:
            sources.validate_year_filters(query)
        except sources.UnsupportedYearFilterError as error:
            gaps.append({**candidate, "error_type": type(error).__name__, "error": str(error)})
        else:
            result.append(candidate)

    for plan_key, plan in snapshot.get("source_plans", {}).items():
        origin = {"from_plan_id": state.source_plan_id(plan_key),
                  "from_plan_segment_id": plan.get("segment_id")}
        for query, bid in zip(plan.get("queries", []), plan.get("batch_ids", [])):
            batch = batches.get(bid)
            if batch is None:
                add(query, origin)
                continue
            outcome = batch.get("outcome") or {}
            status = outcome.get("status")
            request_key = batch.get("request_key")
            if (status not in (None, "success", "partial") and not batch.get("paper_ids")
                    and request_key not in successful_requests
                    and isinstance(query, dict) and query.get("source") in allowed):
                failures.append((request_key, {**origin, "from_batch_id": bid, "query": query,
                                               "reason": "source_batch_failed", "status": status,
                                               "error_code": outcome.get("error_code")}))
    for bid, batch in batches.items():
        outcome = batch.get("outcome") or {}
        queries = [batch.get("cursor"), outcome.get("next_query")] + list(outcome.get("followups") or [])
        for query in queries:
            add(query, {"from_batch_id": bid})
    if failures:
        pending_requests = set()
        for continuation in result:
            try:
                query = sources.normalize_query(continuation["query"])
                pending_requests.add(sources.request_key(sources.request_spec(query)))
            except ValueError:
                continue
        for request_key, failure in failures:
            key = _query_key(failure["query"])
            if key not in consumed and key not in seen and request_key not in pending_requests:
                seen.add(key)
                if request_key:
                    pending_requests.add(request_key)
                gaps.append(copy.deepcopy(failure))
    return result, gaps


def decide(snapshot, now=None, *, scorer=None, _hydration=None):
    """Pure decision over one snapshot (supply now for deterministic replay)."""
    import scoring  # Delayed to let scoring.assign_batch call guard safely.
    now = time.time() if now is None else float(now)
    if not math.isfinite(now):
        raise ValueError("scheduler time must be finite")
    budget = snapshot.get("budget") or {}
    deadline = math.inf if state.is_unlimited(budget) else _finite(budget.get("deadline_epoch"), now)
    remaining = max(0., deadline - now)
    reserve = max(0., _finite(budget.get("selection_reserve_seconds")))
    headroom_seconds = max(0., remaining - reserve)
    blocked_ids = state.jev_evidence_blocks(snapshot)
    queue = scoring.queue_snapshot(snapshot, now, evidence_blocked_ids=blocked_ids)
    reserved, returned = set(queue["reserved_ids"]), set(queue["pending_review_ids"])
    unreviewed = {pid for pid, paper in snapshot.get("pool", {}).items() if paper.get("status") == "unreviewed"}
    metadata_pending = {pid for pid, paper in snapshot.get("pool", {}).items() if not state.has_scoring_evidence(paper)}
    evidence_blocked = set(blocked_ids) if scorer != "gpt" else set()
    unassigned = unreviewed - reserved - metadata_pending - evidence_blocked
    allowed, source_reason = _source_policy(snapshot)
    rate = _throughput(snapshot, budget, now)
    capacity = queue["capacity"]
    # A rolling work-in-progress target, never a cumulative candidate cap.
    target = (capacity["max_running"] * BATCH_SIZE if rate["committed_per_second"] is None else
              max(BATCH_SIZE, math.ceil(rate["committed_per_second"] * min(RATE_WINDOW_SECONDS, headroom_seconds))))
    target = min(capacity["max_reserved"], target)
    outstanding = (unreviewed - metadata_pending - evidence_blocked) | reserved
    jev = None
    if (snapshot.get("pipeline") or {}).get("jev_runtime") and scorer != "gpt":
        jev = _jev_timing(snapshot, capacity["max_running"])
        rate_per_second = jev["papers_per_second"]
        reserve = min(reserve, max(BATCH_SIZE, len(outstanding)) / rate_per_second
                      + jev["request_tail_seconds"] + JEV_SUBMISSION_SECONDS)
        headroom_seconds = max(0., remaining - reserve)
        target = min(capacity["max_reserved"], max(BATCH_SIZE,
                     math.ceil(rate_per_second * min(JEV_BUFFER_SECONDS, headroom_seconds))))
    candidate_headroom = max(0, target - len(outstanding))
    enabled = (snapshot.get("pipeline") or {}).get("enabled") is True
    reasons = {"discover": [], "dispatch": [], "followup": [], "hydrate": []}
    dispatch_limit, seconds_per_paper = _dispatch_limit(snapshot, remaining, jev)
    hydration_used = (snapshot.get("pipeline") or {}).get("hydration_requests", {}).get(str(budget.get("segment_id")), 0)
    if snapshot.get("stop_reason") or (snapshot.get("delivery") or {}).get("phase") == "frozen" or remaining <= 0:
        for values in reasons.values():
            values.append("research_closed")
    elif headroom_seconds <= 0:
        # The reserve belongs to selection/review; it is not an earlier scoring deadline.
        reasons["discover"].append("selection_reserve")
    if not candidate_headroom:
        reasons["discover"].append("candidate_buffer_full")
    if source_reason:
        reasons["discover"].append(source_reason)
        reasons["hydrate"].append(source_reason)
    if hydration_used >= HYDRATION_REQUEST_LIMIT:
        reasons["hydrate"].append("hydration_request_limit")
    if not dispatch_limit:
        reasons["dispatch"].append("insufficient_scoring_time")
        reasons["followup"].append("insufficient_scoring_time")
    for condition, reason in ((queue["running_count"] >= capacity["max_running"], "worker_capacity_full"),
                              (queue["open_batch_count"] >= capacity["max_batches"], "open_batch_capacity_full"),
                              (len(reserved) >= capacity["max_reserved"], "reserved_capacity_full")):
        if condition:
            reasons["dispatch"].append(reason)
    if queue["running_count"] >= capacity["max_running"]:
        reasons["followup"].append("worker_capacity_full")
    allow = {op: not values if enabled else True for op, values in reasons.items()}
    continuations, continuation_gaps = _continuations(snapshot, allowed)
    actions = []
    if remaining <= 0 or snapshot.get("stop_reason") or (snapshot.get("delivery") or {}).get("phase") == "frozen":
        actions.append({"action": "finalize"})
    else:
        if queue["awaiting_review_count"]:
            actions.append({"action": "inspect_saved_returns", "batch_ids": queue["awaiting_review_ids"]})
        if allow["followup"]:
            for bid, batch in snapshot.get("scoring_batches", {}).items():
                if batch.get("segment_id") == budget.get("segment_id") and batch.get("followup") and not batch.get("execution_active"):
                    actions.append({"action": "followup", "batch_id": bid, "paper_ids": list(batch["followup"]),
                                    "reasons": copy.deepcopy(batch["followup"])})
        if allow["dispatch"] and unassigned:
            actions.append({"action": "assign", "limit": min(dispatch_limit, len(unassigned), capacity["max_reserved"] - len(reserved))})
        if allow["hydrate"] and continuations:
            hydration = _HydrationIndex(snapshot) if _hydration is None else _hydration
            for continuation in continuations:
                if hydration.contains(continuation["query"]):
                    actions.append({"action": "hydrate", "query": continuation["query"]})
        if allow["discover"]:
            actions.append({"action": "discover", "suggested_page_limit": candidate_headroom})
        if not actions:
            actions.append({"action": "wait_or_audit", "seconds": min(5., remaining)})
    return {"enabled": enabled, "segment_id": budget.get("segment_id"), "revision": snapshot.get("revision"),
            "remaining_seconds": remaining if math.isfinite(remaining) else None,
            "selection_reserve_seconds": reserve,
            "retrieval_headroom_seconds": headroom_seconds if math.isfinite(headroom_seconds) else None,
            "allow": allow, "reasons": reasons,
            "backlog": {"unreviewed": len(unreviewed), "unassigned": len(unassigned),
                        "metadata_pending": len(metadata_pending),
                        "reserved": len(reserved), "inflight_or_held": len(reserved - returned),
                        "returned_awaiting_review": len(returned), "outstanding_unique": len(outstanding)},
            "queue": queue, "rates": rate, "buffer_target": target, "candidate_headroom": candidate_headroom,
            "single_page_headroom": max(0, capacity["max_reserved"] - len(outstanding)),
            "allowed_sources": allowed, "continuations": continuations, "continuation_gaps": continuation_gaps,
            "dispatch_limit": dispatch_limit, "estimated_seconds_per_paper": seconds_per_paper,
            "hydration_requests_remaining": max(0, HYDRATION_REQUEST_LIMIT - hydration_used),
            **({"jev_throughput": jev, "queued_scoring_seconds": len(outstanding) / jev["papers_per_second"]}
               if jev is not None else {}),
            "actions": actions, "next_check_after_seconds": min(5., remaining),
            "note": "Scheduling heuristic, not a quality or completeness claim; existing candidates are never discarded."}


def _guard_decision(decision, operation):
    if operation not in ("discover", "dispatch", "followup", "hydrate"):
        raise ValueError("operation must be discover, dispatch, followup or hydrate")
    if not decision["allow"][operation]:
        raise SchedulingPaused(decision["reasons"][operation][0], decision)
    return decision


def guard(snapshot, operation, now=None, *, scorer=None):
    return _guard_decision(decide(snapshot, now, scorer=scorer), operation)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--session", required=True)
    args = parser.parse_args()
    try:
        value = state.read_state(args.session)
        if value is None:
            raise ValueError("session is not initialized")
        print(json.dumps(decide(value), ensure_ascii=False, indent=2, allow_nan=False))
    except (AttributeError, KeyError, OSError, OverflowError, RecursionError, TypeError, ValueError) as error:
        print(json.dumps({"error_type": type(error).__name__, "error": redact(str(error))},
                         ensure_ascii=False), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
