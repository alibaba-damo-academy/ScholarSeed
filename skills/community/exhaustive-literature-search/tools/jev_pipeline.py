"""Drain submitted discovery plans alongside bounded Jev scoring workers."""
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
import hashlib
from pathlib import Path
import time
import uuid

import jev_scoring
import pipeline
import scheduler
import scoring
import search_round
import sources
import state


def _queries(plan):
    if not isinstance(plan, dict):
        raise ValueError("run requires a source plan object")
    queries = [query for query, _ in search_round._normalize_queries(plan)]
    if not queries:
        raise ValueError("run requires a nonempty discovery plan")
    return queries


def _register(session, plan_id, queries, segment, *, yield_probe=False):
    return state.register_source_plan(session, plan_id, {
        "queries": queries,
        "batch_ids": [f"{plan_id}-{index:04d}" for index in range(len(queries))],
    }, segment, queued_for_jev=True, yield_probe=yield_probe)


def enqueue(session, plan):
    """Persist a plan for the sole dispatch coordinator without starting a second one."""
    snapshot = pipeline._snapshot(session)
    state.ensure_active(snapshot)
    pipeline._context(snapshot)
    queries = _queries(plan)
    if "yield_probe" in plan:
        raise ValueError("submit a yield probe as an isolated run --input plan")
    # Derive a stable, path-safe identifier from the normalized input.
    # generate by onesec-code-guardian skill
    plan_id = "jev-queued-" + hashlib.sha256(state._canonical(queries).encode()).hexdigest()[:24]
    segment = snapshot["budget"]["segment_id"]
    _register(session, plan_id, queries, segment)
    return {"plan_id": plan_id, "segment_id": segment, "queued": True}


def _queue(snapshot, *, rejected=None):
    segment = snapshot["budget"]["segment_id"]
    for key, entry in snapshot.get("source_plans", {}).items():
        if entry.get("segment_id") != segment or not entry.get("queued_for_jev"):
            continue
        plan = {"batch_id": state.source_plan_id(key), "queries": entry["queries"]}
        try:
            normalized = search_round._normalize_queries(plan)
        except sources.UnsupportedYearFilterError as error:
            if rejected is not None and any(
                    batch_id not in snapshot.get("batches", {}) for batch_id in entry["batch_ids"]):
                rejected.append({"operation": "search", "plan_id": plan["batch_id"],
                                 "error_type": type(error).__name__, "error": str(error)})
            continue
        pending, _ = search_round._unstarted_queries(snapshot, plan["batch_id"], normalized)
        if pending:
            yield plan, [query for _, query, _ in pending]


def run(session, plan=None, *, papers_per_request=jev_scoring.DEFAULT_PAPERS_PER_REQUEST):
    jev_scoring.validate_papers_per_request(papers_per_request)
    snapshot = pipeline._snapshot(session)
    state.ensure_active(snapshot)
    context = pipeline._context(snapshot)
    queries = _queries(plan) if plan is not None else None
    probe = plan.get("yield_probe", False) if plan is not None else False
    if type(probe) is not bool:
        raise ValueError("yield_probe must be a boolean")
    client = jev_scoring.configured_client(context["scoring_backend"])
    lock_path = Path(session) / "scoring" / ".jev-pipeline.lock"
    with state.file_lock(str(lock_path), deadline=time.time() + .1):
        return _run(session, queries, client, snapshot["budget"]["segment_id"], papers_per_request, probe=probe)


def _run(session, queries, client, segment, papers_per_request, *, probe=False):
    if probe:
        import yield_stop

        before = pipeline._snapshot(session)
        yield_stop.validate_probe(before, queries)
        if any(_queue(before)):
            raise ValueError("yield probe requires a drained plan queue")
    def enable_runtime(value):
        value["pipeline"]["jev_runtime"] = {"max_requests": jev_scoring.MAX_PIPELINE_REQUESTS,
                                            "buffer_seconds": scheduler.JEV_BUFFER_SECONDS}
    state.mutate(session, enable_runtime, expected_segment_id=segment)
    run_id = "jev-" + uuid.uuid4().hex
    searches, scores, errors = [], [], []
    if queries is not None:
        _register(session, run_id + "-source", queries, segment, yield_probe=probe)
    search_plan = None
    settled_plans = set()
    retried = set()
    sequence = 0
    futures = {}
    started = time.monotonic()
    # The fourth coordinator worker owns the only source-plan dispatcher.
    with ThreadPoolExecutor(max_workers=scoring.CAPACITY["max_running"] + 1) as executor:
        while True:
            for future in [job for job in futures if job.done()]:
                kind = futures.pop(future)
                try:
                    result = future.result()
                except (OSError, ValueError, KeyError, TypeError) as exc:
                    errors.append({"operation": kind, "error_type": type(exc).__name__})
                    if kind == "search":
                        settled_plans.add(search_plan)
                        search_plan = None
                    continue
                if kind == "search":
                    searches.append(result)
                    if not result["not_started"]:
                        settled_plans.add(search_plan)
                    search_plan = None
                else:
                    scores.append(result)

            snapshot = pipeline._snapshot(session)
            decision = scheduler.decide(snapshot)
            active = (snapshot["budget"]["segment_id"] == segment and not snapshot.get("stop_reason")
                      and time.time() < state.research_deadline(snapshot["budget"]))
            if active:
                # Reserve assignments before launching, so every execution has a durable owner.
                while decision["queue"]["running_count"] < scoring.CAPACITY["max_running"]:
                    bundle = None
                    request_size = papers_per_request
                    if decision["allow"]["dispatch"] and decision["backlog"]["unassigned"]:
                        sequence += 1
                        try:
                            bundle = scoring.assign_batch(session, f"{run_id}-{sequence}",
                                                          limit=30, managed=True, scorer="jev")
                        except (OSError, ValueError) as exc:
                            errors.append({"operation": "assign", "error_type": type(exc).__name__})
                            break
                    elif decision["allow"]["followup"]:
                        retry = next((row for row in scores if row["invalid_ids"]
                                      and row["batch_id"] not in retried
                                      and snapshot["scoring_batches"][row["batch_id"]].get("followup")), None)
                        if retry:
                            batch_id = retry["batch_id"]
                            retried.add(batch_id)
                            batch = snapshot["scoring_batches"][batch_id]
                            ids = list(batch.get("followup", {}))[:decision["dispatch_limit"]]
                            if ids:
                                try:
                                    bundle = scoring.start_followup(session, batch_id, attempt_id="retry-1",
                                                                    paper_ids=ids, scorer="jev")
                                    request_size = 1
                                except (OSError, ValueError) as exc:
                                    errors.append({"operation": "followup", "error_type": type(exc).__name__})
                    if bundle is None:
                        break
                    if not bundle.get("assignment_reused"):
                        job = executor.submit(pipeline._score_jev_bundle, session, bundle, client,
                                              papers_per_request=request_size)
                        futures[job] = "score"
                    snapshot = pipeline._snapshot(session)
                    decision = scheduler.decide(snapshot)

                if search_plan is None:
                    admission = scheduler.QueryAdmission(snapshot, decision=decision)
                    for plan, pending in _queue(snapshot):
                        if plan["batch_id"] not in settled_plans and any(
                                _can_search(admission, query) for query in pending):
                            futures[executor.submit(pipeline.search, session, plan)] = "search"
                            search_plan = plan["batch_id"]
                            break
            if not futures:
                break
            wait(futures, timeout=.1, return_when=FIRST_COMPLETED)

    snapshot = pipeline._snapshot(session)
    latest = pipeline._status(snapshot)
    pending = [query for _, queries in _queue(snapshot, rejected=errors) for query in queries]
    curve = None
    if (snapshot.get("pipeline") or {}).get("yield_policy") and snapshot["budget"]["segment_id"] == segment:
        import yield_stop

        try:
            curve = yield_stop.settle(
                session, snapshot, scheduler.decide(snapshot), unsettled=bool(pending),
                failed=bool(errors) or any(op["status"] != "success" for result in searches for op in result["operations"]),
            )
        except (state.StaleRevisionError, state.ResearchClosedError):
            curve = yield_stop.summary(pipeline._snapshot(session))
        snapshot = pipeline._snapshot(session)
        latest = pipeline._status(snapshot)
        pending = [query for _, queries in _queue(snapshot) for query in queries]
    unfinished = pending or latest["schedule"]["backlog"]["unassigned"] or latest["queue"]["correction_count"]
    remaining = latest["schedule"]["remaining_seconds"]
    closed = (latest.get("stop_reason") or (remaining is not None and remaining <= 0)
              or latest["segment_id"] != segment)
    reason = "research_closed" if closed else "paused" if unfinished else "plan_drained"
    return {"run_id": run_id, "searches": searches, "scoring": scores, "errors": errors,
            "not_started": pending, "needs_source_plan": not pending and latest["schedule"]["allow"]["discover"]
            and not closed,
            "elapsed_seconds": time.monotonic() - started, "counts": latest["counts"],
            "discovery_startup": latest["discovery_startup"],
            "schedule": latest["schedule"],
            "stop_reason": reason, **({"yield": curve} if curve is not None else {})}


def _can_search(admission, query):
    try:
        decision = admission.guard(query)
    except scheduler.SchedulingPaused:
        return False
    return (admission.is_hydration(query)
            or query.get("limit", 40) <= decision["single_page_headroom"])
