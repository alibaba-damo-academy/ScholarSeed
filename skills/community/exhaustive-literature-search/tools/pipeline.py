#!/usr/bin/env python3
"""Shared ordinary-caller and host-adapter entrypoints for managed research."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import sys
import time
import uuid

import handoff
import jev_scoring
import scheduler
import scoring
import state
from transport import redact
from settings import DEFAULT_SCORING_BACKEND, DISCOVERY_SOURCES, valid_source_list

COMPACT_CONTINUATION_LIMIT = 10


def _snapshot(session):
    value = state.read_state(session)
    if value is None:
        raise ValueError("initialize the session with delivery.py init first")
    return value


def _context(value):
    context = value.get("pipeline") or {}
    if not context.get("enabled") or context.get("segment_id") != value["budget"]["segment_id"]:
        raise ValueError("enable the pipeline for this research segment with the resolved parent model/effort")
    return {**context, "scoring_backend": _bound_scoring_backend(context)}


def _bound_scoring_backend(context, requested=None):
    if context.get("enabled"):
        bound = context.get("scoring_backend", DEFAULT_SCORING_BACKEND)
        if requested is not None and requested != bound:
            raise ValueError("cannot change the scoring backend of an existing run; start a new run")
    else:
        bound = DEFAULT_SCORING_BACKEND if requested is None else requested
    jev_scoring.scoring_route(bound)
    return bound


def _matches_active_context(old, proposed, allowed_sources, gpt_fallback):
    stored = {**old, "scoring_backend": _bound_scoring_backend(old)}
    if valid_source_list(stored.get("allowed_sources"), DISCOVERY_SOURCES):
        stored["allowed_sources"] = sorted(set(stored["allowed_sources"]))
    return (all(stored.get(key) == value for key, value in proposed.items())
            and not (allowed_sources is None and "allowed_sources" in old)
            and bool(old.get("gpt_fallback")) == gpt_fallback
            and old.get("yield_policy") == proposed.get("yield_policy"))


def enable(session, model, effort, *, allowed_sources=None, gpt_fallback=False,
           yield_policy=None, yield_threshold=None, scoring_backend=None):
    """Bind a prepared host context once; never initialize or reset its clock."""
    if not isinstance(model, str) or not model.strip() or not isinstance(effort, str) or not effort.strip():
        raise ValueError("resolved parent model and effort are required")
    if gpt_fallback and not model.startswith("gpt-"):
        raise ValueError("GPT fallback requires a resolved GPT model")
    if allowed_sources is not None:
        if isinstance(allowed_sources, tuple):
            allowed_sources = list(allowed_sources)
        if not valid_source_list(allowed_sources, DISCOVERY_SOURCES):
            raise ValueError("allowed_sources must be an explicit supported source list")
        allowed_sources = sorted(set(allowed_sources))
    initial = _snapshot(session)
    state.ensure_active(initial)
    old = initial.get("pipeline") or {}
    proposed = {"enabled": True, "segment_id": initial["budget"]["segment_id"],
                "model": model, "effort": effort,
                "scoring_backend": _bound_scoring_backend(old, scoring_backend)}
    if allowed_sources is not None:
        proposed["allowed_sources"] = allowed_sources
    if gpt_fallback:
        proposed["gpt_fallback"] = True
    active_context = old.get("enabled") and old.get("segment_id") == proposed["segment_id"]
    if active_context and yield_policy is None and yield_threshold is None:
        yield_config = old.get("yield_policy")
    else:
        import yield_stop

        mode = (initial.get("policy") or {}).get("default_yield_policy") if yield_policy is None else yield_policy
        yield_config = yield_stop.configuration(mode, yield_threshold)
    if yield_config is not None:
        proposed["yield_policy"] = yield_config
    if active_context:
        if not _matches_active_context(old, proposed, allowed_sources, gpt_fallback):
            raise ValueError("active pipeline context differs; do not silently change model or source permissions")
        return _status(initial, full=True)
    def change(value):
        prior = value.get("pipeline") or {}
        if _bound_scoring_backend(prior, scoring_backend) != proposed["scoring_backend"]:
            raise ValueError("pipeline was enabled concurrently with a different scoring backend")
        if prior.get("enabled") and prior.get("segment_id") == proposed["segment_id"]:
            if not _matches_active_context(prior, proposed, allowed_sources, gpt_fallback):
                raise ValueError("pipeline was enabled concurrently with a different context")
            return state.NoStateChange(False)
        value["pipeline"] = {**proposed, "prepared_at_epoch": time.time()}
        value["pipeline"]["initial_context_id"] = _context_id(value)
        return True
    if state.mutate(session, change, expected_segment_id=proposed["segment_id"]):
        note_event(session, "prepared", segment_id=proposed["segment_id"])
    return status(session, full=True)


def _task_context(value):
    context = value.get("pipeline") or {}
    settings = {key: context.get(key) for key in ("allowed_sources", "model", "effort")}
    settings["scoring_backend"] = _bound_scoring_backend(context)
    if context.get("gpt_fallback"):
        settings["gpt_fallback"] = True
    if context.get("yield_policy"):
        settings["yield_policy"] = context["yield_policy"]
    return {"query": value["original_query"], "current_query": value["query"],
            "scope": value["scope"], "scope_version": value["scope_version"],
            "rubric": scoring.RUBRIC, "rubric_version": value["rubric_version"],
            "budget": value["budget"],
            "sources_and_model": settings}


def _context_id(value):
    return hashlib.sha256(state._canonical(_task_context(value)).encode()).hexdigest()


def _discovery_startup(value, schedule):
    segment = value["budget"]["segment_id"]
    attempts = []
    for batch in value.get("batches", {}).values():
        if batch.get("segment_id") != segment:
            continue
        outcome = batch.get("outcome") or {}
        source = (batch.get("provenance") or {}).get("source")
        stamp = outcome.get("request_started_at_epoch")
        if stamp is None and outcome.get("http_status") is not None:
            stamp = batch.get("committed_at_epoch")
        if source in {"paperhub", "arxiv", "openalex"} and isinstance(stamp, (int, float)):
            attempts.append((stamp, source, outcome.get("status")))
    if attempts:
        stamp, source, status = min(attempts, key=lambda attempt: attempt[0])
        return {"status": "request_observed", "source": source, "outcome": status,
                "elapsed_seconds": round(max(0, stamp - value["budget"]["started_at_epoch"]), 3)}
    if not schedule["enabled"] or (value.get("pipeline") or {}).get("segment_id") != segment:
        return {"status": "enable_required"}
    if not schedule["allow"]["discover"]:
        return {"status": "blocked", "reasons": schedule["reasons"]["discover"]}
    if not set(schedule["allowed_sources"]) & {"paperhub", "arxiv", "openalex"}:
        return {"status": "external_source_only"}
    if any("from_plan_id" in row for row in schedule["continuations"]):
        return {"status": "first_plan_pending", "next_action": "retain_active_run_or_start_queued_plan"}
    return {"status": "first_plan_required", "next_action": "submit_starter_plan"}


def _status(value, full=False, known_context=None):
    schedule = scheduler.decide(value)
    result = {"run_id": value["run_id"], "segment_id": value["budget"]["segment_id"],
            "revision": value["revision"], "query": value["original_query"],
            "scope": value["scope"], "scope_version": value["scope_version"],
            "rubric": scoring.RUBRIC, "rubric_version": value["rubric_version"],
            "counts": state.snapshot_counts(value), "budget": value["budget"],
            "stop_reason": value.get("stop_reason"), "context": value.get("pipeline"),
            "queue": schedule["queue"], "schedule": schedule,
            "recovery": {"inbox": "pipeline.py inbox --session RUN",
                         "review": "pipeline.py review --session RUN --batch-id B --review-id R --input decisions.json",
                         "followup": "pipeline.py followup --session RUN --batch-id B --paper-ids P...",
                         "release_failed_or_stale": "scoring.py release --dir RUN --batch-id B --reason REASON (only after execution has ended)",
                         "principle": "Receive validates and commits valid judgments automatically. Inspect validation failures for targeted recovery; optional semantic checks are not a submission gate."}}
    context_id = _context_id(value)
    prior = known_context if known_context is not None else (value.get("pipeline") or {}).get("initial_context_id")
    result.update(context_id=context_id, context_changed=prior != context_id,
                  discovery_startup=_discovery_startup(value, result["schedule"]))
    if (value.get("pipeline") or {}).get("yield_policy"):
        import yield_stop

        result["yield"] = yield_stop.summary(value)
    if full:
        result["current_query"] = value["query"]
        return result
    return compact_status(result, _task_context(value))


def compact_status(result, task_context):
    """Pure output projection; admission decisions and clocks are not recomputed."""
    compact = {key: result[key] for key in ("run_id", "segment_id", "revision", "scope_version",
               "rubric_version", "counts", "stop_reason", "context_id", "context_changed", "discovery_startup")}
    compact["budget"] = {key: result["budget"].get(key) for key in
                         ("deadline_epoch", "delivery_window_seconds")}
    queue = result["queue"]
    compact["queue"] = {key: val for key, val in queue.items() if key not in ("reserved_ids", "pending_review_ids")}
    compact["queue"].update(reserved_count=len(queue["reserved_ids"]), pending_review_count=len(queue["pending_review_ids"]))
    compact["schedule"] = {key: val for key, val in result["schedule"].items()
                           if key not in ("queue", "revision", "segment_id", "note", "enabled")}
    for key, count_key in (("continuations", "continuation_count"),
                           ("continuation_gaps", "continuation_gap_count")):
        entries = compact["schedule"][key]
        compact["schedule"][key] = entries[:COMPACT_CONTINUATION_LIMIT]
        compact["schedule"][count_key] = len(entries)
    compact["full_status"] = "pipeline.py status --session RUN --full"
    if result.get("yield") is not None:
        curve = result["yield"]
        compact["yield"] = {**curve, "points": curve["points"][-8:], "point_count": len(curve["points"])}
    if compact["context_changed"]:
        compact["task_context"] = task_context
    return compact


def status(session, *, full=False, known_context=None):
    return _status(_snapshot(session), full=full, known_context=known_context)


def _packet(session, bundle, context, *, mode="inline", allow_file_read=False, include_references=False):
    directory = Path(session) / "scoring" / "assignments"
    # User/model identifiers never become path components.
    key = hashlib.sha256(state._canonical([bundle["segment_id"], bundle["batch_id"], bundle["attempt_id"]]).encode()).hexdigest()
    path = directory / (key + ".json")
    state._atomic_json_write(str(path), bundle)
    view_path = directory / (key + ".view.json")
    packet = handoff.prepare(bundle, context["model"], context["effort"], mode=mode,
                             bundle_path=path, allow_file_read=allow_file_read,
                             view_path=view_path, include_references=include_references,
                             persist_view=lambda view: state._atomic_json_write(str(view_path), view))
    packet["assignment_path"] = str(path.resolve())
    packet["scoring_view_path"] = str(view_path.resolve())
    packet.update(dispatchable=True, already_prepared=False)
    return packet


def _existing_ticket(bundle):
    return {key: bundle[key] for key in ("batch_id", "attempt_id", "segment_id", "deadline_epoch")} | {
        "dispatchable": False, "already_prepared": True,
        "recovery": "Locate this exact segment/batch/attempt in the host registry. Do not start a second worker. If the host confirms no execution exists, record failure and explicitly recover the held assignment."}


def _cleanup_failed_handoff(session, bundle):
    batch_id, attempt_id = bundle["batch_id"], bundle["attempt_id"]
    try:
        scoring.fail_attempt(session, batch_id, attempt_id=attempt_id, reason="handoff_preparation_failed")
    except (OSError, ValueError, KeyError, TypeError) as error:
        note_event(session, "handoff_cleanup_failed", segment_id=bundle["segment_id"],
                   batch_id=batch_id, attempt_id=attempt_id, error_type=type(error).__name__)


def dispatch(session, batch_id, model=None, effort=None, *, ids=None, limit=scheduler.BATCH_SIZE,
             mode="inline", allow_file_read=False, include_references=False, gpt_fallback=False):
    handoff.validate_mode(mode)
    value = _snapshot(session)
    state.ensure_active(value)
    context = _context(value)
    if (model is not None and model != context["model"]) or (effort is not None and effort != context["effort"]):
        raise ValueError("worker model and effort must equal the resolved parent configuration")
    if mode == "file" and allow_file_read is not True:
        raise ValueError("file-only handoff without read permission is prohibited; use inline")
    bundle = scoring.assign_batch(session, batch_id, ids, limit, managed=True, gpt_fallback=gpt_fallback,
                                  expected_segment_id=value["budget"]["segment_id"])
    if bundle.get("assignment_reused"):
        return _existing_ticket(bundle)
    try:
        packet = _packet(session, bundle, context, mode=mode, allow_file_read=allow_file_read,
                         include_references=include_references)
    except (Exception, KeyboardInterrupt):
        _cleanup_failed_handoff(session, bundle)
        raise
    note_event(session, "handoff_prepared", segment_id=bundle["segment_id"], batch_id=batch_id,
               attempt_id=bundle["attempt_id"], paper_count=packet["paper_count"],
               content_bytes=packet["content_bytes"], bundle_sha256=packet["bundle_sha256"])
    return packet


def receive(session, batch_id, payload, *, attempt_id, receipt_id, execution_complete=True):
    # The same receive path serves CLI callers and host callbacks. Raw output is
    # saved first; current valid rows commit without a main-agent approval.
    return scoring.receive_results(session, batch_id, payload, attempt_id=attempt_id,
                                   receipt_id=receipt_id, execution_complete=execution_complete)


def score(session, batch_id, *, paper_ids=None, limit=scheduler.BATCH_SIZE, followup_attempt=None,
          papers_per_request=jev_scoring.DEFAULT_PAPERS_PER_REQUEST):
    jev_scoring.validate_papers_per_request(papers_per_request)
    value = _snapshot(session)
    state.ensure_active(value)
    context = _context(value)
    client = jev_scoring.configured_client(context["scoring_backend"])
    if followup_attempt is None:
        bundle = scoring.assign_batch(session, batch_id, paper_ids, limit, managed=True, scorer="jev",
                                      expected_segment_id=value["budget"]["segment_id"])
    else:
        bundle = scoring.start_followup(session, batch_id, attempt_id=followup_attempt,
                                        paper_ids=paper_ids, scorer="jev")
    if bundle.get("assignment_reused"):
        return _existing_ticket(bundle)
    return _score_jev_bundle(session, bundle, client, papers_per_request=papers_per_request)


def _score_jev_bundle(session, bundle, client, *, papers_per_request=jev_scoring.DEFAULT_PAPERS_PER_REQUEST):
    batch_id = bundle["batch_id"]
    attempt_id = bundle["attempt_id"]
    state.ensure_active(_snapshot(session), segment_id=bundle["segment_id"])
    event = {"segment_id": bundle["segment_id"], "batch_id": batch_id, "attempt_id": attempt_id}
    note_event(session, "worker_dispatched", **event)
    try:
        try:
            payload, timing = jev_scoring.evaluate(bundle, client, papers_per_request=papers_per_request)
            blocked = {row["paper_id"] for row in payload["unfinished"]
                       if row.get("code") == jev_scoring.EVIDENCE_LIMIT_CODE}
            result = scoring.receive_results(session, batch_id, payload, attempt_id=attempt_id,
                                             receipt_id="jev-" + attempt_id, _jev_evidence_blocked=blocked)
        except (Exception, KeyboardInterrupt):
            try:
                scoring.fail_attempt(session, batch_id, attempt_id=attempt_id, reason="jev_worker_interrupted")
            except (OSError, ValueError, KeyError, TypeError) as error:
                note_event(session, "jev_cleanup_unavailable", error_type=type(error).__name__, **event)
            raise
        def record_timing(value):
            attempt = value["scoring_batches"][batch_id]["attempts"][attempt_id]
            attempt["jev_metrics"] = {**timing, "committed": result["applied"]}
        try:
            state.mutate(session, record_timing, expected_segment_id=bundle["segment_id"])
        except (OSError, ValueError, KeyError, TypeError) as error:
            note_event(session, "jev_metrics_unavailable", error_type=type(error).__name__, **event)
        return {**result, "jev": timing}
    finally:
        note_event(session, "worker_completed", **event)


def run(session, plan=None, *, papers_per_request=jev_scoring.DEFAULT_PAPERS_PER_REQUEST):
    import jev_pipeline

    return jev_pipeline.run(session, plan, papers_per_request=papers_per_request)


def enqueue_plan(session, plan):
    import jev_pipeline

    return jev_pipeline.enqueue(session, plan)


def gpt_fallback(session, batch_id=None, *, paper_ids=None, limit=scheduler.BATCH_SIZE):
    if type(limit) is not int or not 1 <= limit <= scoring.MAX_BATCH_SIZE:
        raise ValueError(f"limit must be an integer from 1 to {scoring.MAX_BATCH_SIZE}")
    value = _snapshot(session)
    state.ensure_active(value)
    if not _context(value).get("gpt_fallback"):
        raise ValueError("enable GPT fallback for this research segment first")
    if batch_id is None:
        rows = scoring.gpt_fallback_candidates(value)
        return {"count": len(rows), "candidates": rows[:limit]}
    return dispatch(session, batch_id, ids=paper_ids, limit=limit, gpt_fallback=True)


def inbox(session, batch_id=None, paper_ids=None, limit=10, *, full=False, proposal_digest=None):
    return scoring.review_inbox(session, batch_id, paper_ids, limit,
                                full=full, proposal_digest=proposal_digest)


def review(session, batch_id, decisions, *, review_id):
    value = _snapshot(session)
    state.ensure_active(value)
    _context(value)
    result = scoring.review_batch(session, batch_id, decisions, review_id=review_id)
    note_event(session, "reviewed", segment_id=value["budget"]["segment_id"],
               batch_id=batch_id, review_id=review_id)
    return {**result, "queue": scoring.queue_snapshot(_snapshot(session))}


def followup(session, batch_id, *, paper_ids=None, attempt_id=None,
             mode="inline", allow_file_read=False, include_references=False):
    handoff.validate_mode(mode)
    value = _snapshot(session)
    state.ensure_active(value)
    _context(value)
    if mode == "file" and allow_file_read is not True:
        raise ValueError("file-only handoff without read permission is prohibited; use inline")
    bundle = scoring.start_followup(session, batch_id, attempt_id=attempt_id or uuid.uuid4().hex,
                                    paper_ids=paper_ids)
    if bundle.get("assignment_reused"):
        return _existing_ticket(bundle)
    try:
        packet = _packet(session, bundle, _context(value), mode=mode, allow_file_read=allow_file_read,
                         include_references=include_references)
    except (Exception, KeyboardInterrupt):
        _cleanup_failed_handoff(session, bundle)
        raise
    note_event(session, "followup_prepared", segment_id=bundle["segment_id"], batch_id=batch_id,
               attempt_id=bundle["attempt_id"], paper_count=packet["paper_count"])
    return packet


def search(session, plan, *, expected_segment_id=None):
    if not isinstance(plan, dict) or not (
            isinstance(plan.get("queries"), list) and bool(plan["queries"]) or
            isinstance(plan.get("citation_ids"), (str, list)) and bool(plan["citation_ids"])):
        raise ValueError('search plan requires a nonempty queries array, e.g. '
                         '{"queries":[{"source":"paperhub","query":"topic"}]}, or citation_ids; '
                         'top-level query/sources and operations are not search plans')
    value = _snapshot(session)
    state.ensure_active(value, segment_id=expected_segment_id)
    _context(value)
    import search_round
    operation_id = uuid.uuid4().hex
    segment = value["budget"]["segment_id"]
    note_event(session, "search_started", segment_id=segment, operation_id=operation_id)
    try:
        return search_round.run_plan(session, plan, expected_segment_id=segment)
    finally:
        note_event(session, "search_finished", segment_id=segment, operation_id=operation_id)


def note_event(session, kind, **metadata):
    """Non-authoritative timing observations, separate from frozen research.

    Metadata contains no prompts, model reasoning or credentials. These logs
    never authorize an operation or backdate state. A failed observation cannot
    undo an already committed review or suppress its result.
    """
    allowed = {"segment_id", "batch_id", "attempt_id", "worker_thread_id", "review_id",
               "operation_id", "paper_count", "content_bytes", "bundle_sha256", "at_epoch", "error_type"}
    data = {key: value for key, value in metadata.items() if key in allowed}
    data.update(kind=kind, observed_at_epoch=time.time())
    path = Path(session) / "pipeline-events" / (uuid.uuid4().hex + ".json")
    try:
        state._atomic_json_write(str(path), data)
    except (OSError, ValueError):
        return {"recorded": False, "kind": kind}
    return {"recorded": True, "path": str(path.resolve())}


def _union_seconds(intervals):
    total, end = 0.0, float("-inf")
    for start, stop in sorted(intervals):
        if stop > max(start, end):
            total += stop - max(start, end)
        end = max(end, stop)
    return total


def metrics(session):
    """Wall-clock intervals and formal unique commits; parallel time is not added."""
    value = _snapshot(session)
    budget = value["budget"]
    segment, start = budget["segment_id"], budget["started_at_epoch"]
    end = min(time.time(), state.research_deadline(budget),
              value.get("delivery", {}).get("research_stopped_at_epoch", float("inf")))
    events, errors = [], 0
    for path in (Path(session) / "pipeline-events").glob("*.json"):
        try:
            event = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(event, dict):
                raise ValueError("invalid pipeline event")
            if event.get("segment_id") != segment:
                continue
            stamp = event.get("at_epoch", event.get("observed_at_epoch"))
            kind = event.get("kind")
            if type(stamp) not in (int, float) or not math.isfinite(stamp) or not isinstance(kind, str):
                raise ValueError("invalid pipeline event time or kind")
            if kind in {"search_started", "search_finished"} and not isinstance(event.get("operation_id"), str):
                raise ValueError("search timing event requires an operation ID")
            if kind in {"worker_dispatched", "worker_returned", "worker_completed"} and any(
                    not isinstance(event.get(key), str) for key in ("batch_id", "attempt_id")):
                raise ValueError("worker timing event requires batch and attempt IDs")
            events.append((stamp, event))
        except (OSError, ValueError, OverflowError):
            errors += 1
    # A host can observe a fast worker return before turn/start replies. Its
    # dispatch event is then persisted later, with the actual send timestamp.
    # These clocks are measurement only; they never authorize state writes.
    events.sort(key=lambda item: item[0])
    searches, workers, search_spans, worker_spans = {}, {}, [], []
    for stamp, event in events:
        at = min(end, max(start, stamp))
        kind = event["kind"]
        worker_key = (event.get("batch_id"), event.get("attempt_id"))
        if kind == "search_started":
            searches[event["operation_id"]] = at
        elif kind == "search_finished" and event.get("operation_id") in searches:
            search_spans.append((searches.pop(event["operation_id"]), at))
        elif kind == "worker_dispatched":
            workers[worker_key] = at
        elif kind in {"worker_returned", "worker_completed"} and worker_key in workers:
            worker_spans.append((workers.pop(worker_key), at))
    search_spans.extend((at, end) for at in searches.values())
    worker_spans.extend((at, end) for at in workers.values())
    formal = {pid for event in value.get("evaluation_history", [])
              if start <= event.get("time_epoch", 0) <= end
              and event.get("scope_version") == value["scope_version"]
              and event.get("rubric_version") == value["rubric_version"]
              for pid in event.get("paper_ids", [])}
    first_search = min((a for a, _ in search_spans), default=None)
    elapsed = max(0.0, end - start)
    worker_attempts, review_latencies, approval_latencies, audit_counts = [], [], [], {}
    validation_counts = {}
    draft_keys = set()
    for bid, batch in value.get("scoring_batches", {}).items():
        if batch.get("segment_id") != segment or batch.get("protocol_version") != 2:
            continue
        for aid, attempt in batch.get("attempts", {}).items():
            receipts = [r for r in batch.get("received", {}).values() if r.get("attempt_id") == aid]
            returned_at = min((r["received_at_epoch"] for r in receipts), default=None)
            worker_attempts.append({"batch_id": bid, "attempt_id": aid,
                "assigned_at_epoch": attempt["started_at_epoch"], "returned_at_epoch": returned_at,
                "assignment_to_return_seconds": None if returned_at is None else max(0, returned_at - attempt["started_at_epoch"]),
                "execution_complete": attempt.get("execution_complete", False)})
        for pid, proposals in batch.get("proposals", {}).items():
            for proposal in proposals:
                if proposal.get("valid"):
                    draft_keys.add((bid, proposal["attempt_id"], pid))
        for check in batch.get("validation_history", []):
            outcome = check["outcome"]
            choice = outcome["decision"]
            validation_counts[choice] = validation_counts.get(choice, 0) + 1
            receipt = batch.get("received", {}).get(check["receipt_id"])
            if receipt is not None:
                latency = max(0, check["at_epoch"] - receipt["received_at_epoch"])
                review_latencies.append(latency)
                if outcome.get("applied"):
                    approval_latencies.append(latency)
        for audit in batch.get("review_history", []):
            if not audit.get("outcome", {}).get("accepted"):
                continue
            decision = audit["decision"]
            choice = decision["decision"]
            audit_counts[choice] = audit_counts.get(choice, 0) + 1
            proposal = next((p for p in batch.get("proposals", {}).get(decision["paper_id"], [])
                             if p["digest"] == decision["proposal_digest"]), None)
            receipt = batch.get("received", {}).get((proposal or {}).get("receipt_id"))
            if receipt is not None:
                latency = max(0, audit["at_epoch"] - receipt["received_at_epoch"])
                review_latencies.append(latency)
                if choice == "approve":
                    approval_latencies.append(latency)
    schedule = scheduler.decide(value)
    return {"segment_id": segment, "research_elapsed_seconds": elapsed,
            "preparation_to_first_search_seconds": None if first_search is None else first_search - start,
            "search_wall_seconds": _union_seconds(search_spans),
            "worker_wall_seconds": _union_seconds(worker_spans),
            "phase_times_are_not_additive": True, "formal_reviewed_unique_records": len(formal),
            "formal_reviewed_records_per_minute": len(formal) * 60 / elapsed if elapsed else 0,
            "worker_attempts": worker_attempts, "structurally_valid_draft_records": len(draft_keys),
            "return_to_disposition_seconds": review_latencies,
            "return_to_commit_seconds": approval_latencies, "semantic_review_dispositions": audit_counts,
            "programmatic_validation_dispositions": validation_counts,
            "current_counts": state.snapshot_counts(value), "queue": schedule["queue"],
            "schedule": schedule, "timing_observation_errors": errors,
            "semantic_quality_verified_by_metrics": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__, epilog="search is an alias for run --input.")
    parser.add_argument("action", choices=("enable", "status", "run", "enqueue-plan", "score", "gpt-fallback", "yield-curve",
                                          "dispatch", "receive", "inbox", "review", "followup", "search", "metrics"))
    parser.add_argument("--session", required=True)
    parser.add_argument("--model")
    parser.add_argument("--effort")
    parser.add_argument("--scoring-backend", choices=tuple(jev_scoring.SCORING_ROUTES),
                        help="Select a backend on enable (default for new runs: scholarseed)")
    parser.add_argument("--gpt-fallback", action="store_true", help="Enable optional GPT review when binding a segment")
    parser.add_argument("--yield-policy", choices=("off", "observe", "stop"),
                        help="Marginal yield policy (default for new runs: stop)")
    parser.add_argument("--yield-threshold", type=float, help="Guarded gain per 100 further reviewed papers (default: 5)")
    parser.add_argument("--source", action="append")
    parser.add_argument("--batch-id")
    parser.add_argument("--attempt-id")
    parser.add_argument("--receipt-id")
    parser.add_argument("--review-id")
    parser.add_argument("--paper-ids", nargs="+")
    parser.add_argument("--limit", type=int, help="Use the selected action's batch or preview limit by default")
    parser.add_argument("--jev-papers-per-request", type=int, metavar="N",
                        help=f"Maximum papers in one Jev request for run, search, or score "
                             f"(default: {jev_scoring.DEFAULT_PAPERS_PER_REQUEST})")
    parser.add_argument("--input")
    parser.add_argument("--queued", action="store_true", help="Run previously queued source plans without a new input")
    parser.add_argument("--output")
    parser.add_argument("--partial", action="store_true")
    parser.add_argument("--handoff-mode", choices=handoff.MODES, default="inline")
    parser.add_argument("--allow-file-read", action="store_true")
    parser.add_argument("--include-references", action="store_true")
    parser.add_argument("--full", action="store_true")
    parser.add_argument("--known-context")
    parser.add_argument("--proposal-digest")
    args = parser.parse_args()
    if args.queued and (args.action != "run" or args.input is not None):
        parser.error("--queued requires run without --input")
    if args.jev_papers_per_request is not None and args.action not in ("run", "search", "score"):
        parser.error("--jev-papers-per-request requires run, search, or score")
    if (args.yield_policy is not None or args.yield_threshold is not None) and args.action != "enable":
        parser.error("--yield-policy and --yield-threshold require enable")
    if args.scoring_backend is not None and args.action != "enable":
        parser.error("--scoring-backend requires enable")
    if args.gpt_fallback and args.action != "enable":
        parser.error("--gpt-fallback requires enable; use the gpt-fallback action to dispatch review")
    limit_args = {"limit": args.limit} if args.limit is not None else {}
    papers_per_request = (
        jev_scoring.DEFAULT_PAPERS_PER_REQUEST if args.jev_papers_per_request is None else args.jev_papers_per_request
    )
    try:
        if args.action == "enable":
            result = enable(args.session, args.model, args.effort, allowed_sources=args.source,
                            gpt_fallback=args.gpt_fallback, yield_policy=args.yield_policy,
                            yield_threshold=args.yield_threshold, scoring_backend=args.scoring_backend)
        elif args.action == "yield-curve":
            import yield_stop

            if args.output:
                parser.error("yield-curve writes SVG to stdout")
            print(yield_stop.render_svg(yield_stop.summary(_snapshot(args.session))))
            return
        elif args.action == "status":
            result = status(args.session, full=args.full, known_context=args.known_context)
        elif args.action == "dispatch":
            result = dispatch(args.session, args.batch_id, model=args.model, effort=args.effort, ids=args.paper_ids,
                              mode=args.handoff_mode, allow_file_read=args.allow_file_read,
                              include_references=args.include_references, **limit_args)
        elif args.action == "score":
            result = score(args.session, args.batch_id, paper_ids=args.paper_ids,
                           followup_attempt=args.attempt_id, papers_per_request=papers_per_request, **limit_args)
        elif args.action == "gpt-fallback":
            result = gpt_fallback(args.session, args.batch_id, paper_ids=args.paper_ids, **limit_args)
        elif args.action == "receive":
            raw = sys.stdin.read() if args.input in (None, "-") else Path(args.input).read_text(encoding="utf-8")
            result = receive(args.session, args.batch_id, raw, attempt_id=args.attempt_id,
                             receipt_id=args.receipt_id, execution_complete=not args.partial)
        elif args.action == "inbox":
            result = inbox(args.session, args.batch_id, args.paper_ids,
                           full=args.full, proposal_digest=args.proposal_digest, **limit_args)
        elif args.action == "review":
            data = state._input(args.input)
            result = review(args.session, args.batch_id, data if isinstance(data, list) else data["decisions"], review_id=args.review_id)
        elif args.action == "followup":
            result = followup(args.session, args.batch_id, paper_ids=args.paper_ids, attempt_id=args.attempt_id,
                              mode=args.handoff_mode, allow_file_read=args.allow_file_read,
                              include_references=args.include_references)
        elif args.action == "search":
            result = run(args.session, state._input(args.input), papers_per_request=papers_per_request)
        elif args.action == "run":
            plan = None if args.queued else state._input(args.input)
            result = run(args.session, plan, papers_per_request=papers_per_request)
        elif args.action == "enqueue-plan":
            result = enqueue_plan(args.session, state._input(args.input))
        else:
            result = metrics(args.session)
        if args.output:
            state._atomic_json_write(args.output, result)
            print(json.dumps({"output": str(Path(args.output).resolve()), "action": args.action}))
        else:
            print(json.dumps(result, ensure_ascii=False, allow_nan=False))
    except (OSError, ValueError, KeyError, TypeError) as exc:
        parser.exit(2, redact(str(exc)) + "\n")


if __name__ == "__main__":
    main()
