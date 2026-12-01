"""Observe marginal publication yield and recommend bounded early stopping."""
import math
import time

import delivery
import finalize
import state


DEFAULT_THRESHOLD = 5.0
HORIZON = 100
STOP_REASON = "low_marginal_gain"


def configuration(mode, threshold):
    if mode not in (None, "off", "observe", "stop"):
        raise ValueError("yield policy must be off, observe or stop")
    if mode in (None, "off"):
        if threshold is not None:
            raise ValueError("yield threshold requires an enabled yield policy")
        return None
    threshold = DEFAULT_THRESHOLD if threshold is None else threshold
    # generate by onesec-code-guardian skill
    if (isinstance(threshold, bool) or not isinstance(threshold, (int, float))
            or not math.isfinite(threshold) or threshold < 0):
        raise ValueError("yield threshold must be a finite nonnegative number")
    return {"mode": mode, "threshold": float(threshold), "horizon": HORIZON}


def progress(snapshot):
    config = (snapshot.get("pipeline") or {}).get("yield_policy")
    segment = snapshot["budget"]["segment_id"]
    if config is None or snapshot["pipeline"].get("segment_id") != segment:
        return None
    return snapshot.get("yield_progress_by_segment", {}).get(str(segment), {
        "config": config, "points": [], "seen_batches": [], "confirmed_ids": [],
        "low_streak": 0, "decision": "warmup", "fit": None, "first_would_stop": None,
    })


def summary(snapshot):
    details = snapshot.get("delivery", {}).get("stop_details")
    recorded = details.get("yield") if isinstance(details, dict) else None
    if recorded is not None:
        return recorded
    current = progress(snapshot)
    if current is None:
        return None
    return _report(current)


def _report(current):
    return {key: current[key] for key in ("config", "points", "low_streak", "decision", "fit", "first_would_stop")}


def validate_probe(snapshot, queries):
    current = progress(snapshot)
    if not current or current["decision"] != "probe_required":
        raise ValueError("yield probe requires a current probe_required recommendation")

    def signature(query):
        return (query["source"], query["mode"], " ".join(query.get("query", "").casefold().split()),
                tuple(sorted(set(query.get("ids", [])))), query.get("year_start"), query.get("year_end"))

    tried = {signature(query) for plan in snapshot["source_plans"].values()
             for query in plan["queries"]}
    if any(query.get("cursor") is not None or query["mode"] == "papers"
           or signature(query) in tried for query in queries):
        raise ValueError("yield probe requires new search or citation queries (no pagination or detail-only requests)")


def estimate(points):
    """Fit a single exponential and guard its local extrapolation with recent yield."""
    distinct = []
    for point in points:
        if distinct and (point["reviewed"] < distinct[-1]["reviewed"] or
                         point["confirmed"] < distinct[-1]["confirmed"]):
            distinct.clear()
        if distinct and point["reviewed"] == distinct[-1]["reviewed"]:
            distinct[-1] = point
        else:
            distinct.append(point)
    if len(distinct) < 4 or distinct[-1]["reviewed"] - distinct[0]["reviewed"] < HORIZON:
        return None
    origin = distinct[0]
    xs = [p["reviewed"] - origin["reviewed"] for p in distinct[1:]]
    ys = [p["confirmed"] - origin["confirmed"] for p in distinct[1:]]
    span = xs[-1]
    recent = distinct[-3]
    recent_gain = HORIZON * (distinct[-1]["confirmed"] - recent["confirmed"]) / (
        distinct[-1]["reviewed"] - recent["reviewed"])
    if not ys[-1]:
        return {"kind": "zero_observed", "forecast": 0.0,
                "guarded_forecast": 3 * HORIZON / span,
                "origin_reviewed": origin["reviewed"], "origin_confirmed": origin["confirmed"]}

    fits = []
    for step in range(-36, 37):
        tau = span * (10 ** (step / 12))
        factors = [-math.expm1(-x / tau) for x in xs]
        amplitude = max(ys[-1], sum(f * y for f, y in zip(factors, ys)) / sum(f * f for f in factors))
        error = sum((y - amplitude * f) ** 2 for f, y in zip(factors, ys))
        gain = amplitude * math.exp(-span / tau) * -math.expm1(-HORIZON / tau)
        fits.append((error, amplitude, tau, gain))
    error, amplitude, tau, gain = min(fits)
    # A sensitivity envelope, not a statistical prediction interval.
    tolerance = max(1., 4 * error / max(1, len(xs) - 2))
    guarded = max(recent_gain, *(row[3] for row in fits if row[0] <= error + tolerance))
    return {"kind": "exponential", "amplitude": amplitude, "tau": tau, "forecast": gain,
            "guarded_forecast": guarded, "recent_gain": recent_gain,
            "origin_reviewed": origin["reviewed"], "origin_confirmed": origin["confirmed"]}


def measurement(snapshot):
    return measure_results(finalize.build_results(snapshot))


def measure_results(results):
    publication = results["paper_list"]
    groups = publication["groups"]
    aliases = {pid: leader for leader, ids in groups.items() for pid in ids}
    skip = (set(results["identity_pending_ids"]) | set(results["source_binding_pending_ids"])
            | set(publication["excluded_materials"]))
    reviewed = {aliases.get(p["paper_id"], p["paper_id"]) for p in results["papers"]
                if p["status"] != "unreviewed" and p["paper_id"] not in skip}
    confirmed = {p["paper_id"] for p in publication["confirmed"]}
    reviewed.update(aliases.get(pid, pid) for pid in confirmed)
    return len(reviewed), confirmed, aliases


def settle(session, snapshot, schedule, *, unsettled, failed):
    """Observe each settled window once and freeze on a validated complementary probe."""
    current = progress(snapshot)
    if current is None:
        return None
    if snapshot.get("stop_reason"):
        return summary(snapshot)
    queue = schedule["queue"]
    if unsettled or any(queue[k] for k in ("running_count", "awaiting_review_count", "correction_count")):
        return {**summary(snapshot), "blocked": "work_pending"}
    if schedule["backlog"]["outstanding_unique"] or any(a["action"] == "hydrate" for a in schedule["actions"]):
        return {**summary(snapshot), "blocked": "work_pending"}

    segment = snapshot["budget"]["segment_id"]
    plans = {batch_id: (plan_id, plan.get("yield_probe", False))
             for plan_id, plan in snapshot["source_plans"].items()
             if plan["segment_id"] == segment and plan.get("queued_for_jev")
             for batch_id in plan.get("batch_ids", [])}
    known = set(current["seen_batches"])
    batches = [batch for bid, batch in snapshot["batches"].items() if bid in plans and bid not in known
               and batch["segment_id"] == segment]
    if not batches and not failed:
        return summary(snapshot)

    updated = {**current, "seen_batches": sorted(known | {batch["batch_id"] for batch in batches})}
    clean = bool(batches) and not failed and all(
        batch["outcome"]["status"] == "success" and not batch.get("parsing_gaps") for batch in batches)
    finalized = False
    if clean:
        with state.binding_verification_context(session):
            n, confirmed, aliases = measurement(snapshot)
        prior = {aliases.get(pid, pid) for pid in
                 (state.canonical_paper_id(snapshot, old_id) for old_id in current["confirmed_ids"])}
        new_confirmed = {aliases.get(pid, pid) for pid in confirmed} - prior
        novel = len(new_confirmed)
        point = {"revision": snapshot["revision"], "reviewed": n, "confirmed": len(confirmed),
                 "new_confirmed": novel, "elapsed_seconds": time.time() - snapshot["budget"]["started_at_epoch"]}
        # Only a fresh, unchanged scope can use the run's original zero point.
        points = current["points"] or ([{"revision": 0, "reviewed": 0, "confirmed": 0,
                                         "new_confirmed": 0, "elapsed_seconds": 0.0}]
                                       if segment == 1 and snapshot["scope_version"] == 1 else [])
        prior_n = points[-1]["reviewed"] if points else n
        points = [*points, point]
        fit = estimate(points)
        threshold = current["config"]["threshold"]
        is_low = fit is not None and fit["guarded_forecast"] <= threshold
        probe_plans = {plans[batch["batch_id"]] for batch in batches}
        marked_probe = any(marker for _, marker in probe_plans)
        probe_passed = False
        if marked_probe and len(probe_plans) == 1 and all(
            not batch.get("cursor") and not batch["outcome"].get("truncated")
            and not batch["outcome"].get("followups") for batch in batches
        ):
            probe_ids = {state.canonical_paper_id(snapshot, pid)
                         for batch in batches for pid in batch["paper_ids"]}
            if all(snapshot["pool"].get(pid, {}).get("status") in ("relevant", "possible", "irrelevant")
                   for pid in probe_ids):
                candidates = {aliases.get(pid, pid) for pid in probe_ids}
                probe_new_confirmed = len(candidates & new_confirmed)
                point.update(probe_candidates=len(candidates), probe_new_confirmed=probe_new_confirmed)
                probe_passed = bool(candidates) and 100 * probe_new_confirmed / len(candidates) < threshold / 2
        point["probe"] = marked_probe
        streak = (current["low_streak"] + int(n > prior_n and not marked_probe)
                  if is_low and not (marked_probe and novel) else 0)
        finalized = current["decision"] == "probe_required" and is_low and probe_passed
        decision = ("would_stop" if finalized else "probe_required" if streak >= 2
                    else "continue" if fit is not None else "warmup")
        updated.update(points=points, confirmed_ids=sorted(confirmed), fit=fit,
                       decision=decision, low_streak=streak)
        if finalized and updated["first_would_stop"] is None:
            updated["first_would_stop"] = point
    else:
        updated.update(decision="continue", low_streak=0)

    report = _report(updated)
    if finalized and current["config"]["mode"] == "stop":
        report["decision"] = "stopped"
        frozen = state.freeze_for_delivery(session, reason=STOP_REASON, expected_segment_id=segment,
                                           expected_revision=snapshot["revision"], details={"yield": report})
        receipt = delivery.finish(session, reason=frozen["stop_reason"], segment_id=segment)
        return {**summary(frozen), "delivery": receipt}

    def persist(value):
        if value["revision"] != snapshot["revision"]:
            raise state.StaleRevisionError("state changed during yield assessment")
        value.setdefault("yield_progress_by_segment", {})[str(segment)] = updated

    state.mutate(session, persist, expected_segment_id=segment)
    return report


def render_svg(report):
    """Render a static, dependency-free chart from numeric observations."""
    if report is None or not report["points"]:
        raise ValueError("no settled yield observations")
    points, fit = report["points"], report["fit"]
    last = points[-1]
    projected = last["confirmed"] + (fit["guarded_forecast"] if fit else 0)
    xmax = max(1, max(p["reviewed"] for p in points), last["reviewed"] + (HORIZON if fit else 0))
    ymax = max(1, math.ceil(max(projected, *(p["confirmed"] for p in points))))
    left, top, width, height = 76, 64, 632, 290

    def xy(x, y):
        return (left + width * x / xmax, top + height * (1 - y / ymax))

    def polyline(rows, color, dash=""):
        coords = " ".join(f"{x:.2f},{y:.2f}" for x, y in (xy(*row) for row in rows))
        return f'<polyline points="{coords}" fill="none" stroke="{color}" stroke-width="2" stroke-dasharray="{dash}"/>'

    lines = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 760 440" role="img" aria-labelledby="title desc">',
             '<title id="title">Literature search yield</title>',
             '<desc id="desc">Observed confirmed papers by unique reviewed papers, with a fitted curve and next-100 forecast where available.</desc>',
             '<rect width="760" height="440" fill="white"/>',
             '<g font-family="system-ui, sans-serif" font-size="13" fill="#243242">',
             '<text x="76" y="28" font-size="20" font-weight="600">Literature search yield</text>']
    for tick in range(5):
        v = ymax * tick / 4
        _, y = xy(0, v)
        lines += [f'<path d="M{left} {y:.2f}h{width}" stroke="#dce3eb" fill="none"/>',
                  f'<text x="66" y="{y + 4:.2f}" text-anchor="end">{v:.0f}</text>']
        v = xmax * tick / 4
        x, y = xy(v, 0)
        lines.append(f'<text x="{x:.2f}" y="{y + 20:.2f}" text-anchor="middle">{v:.0f}</text>')
    lines += ['<text x="392" y="410" text-anchor="middle">Unique reviewed papers</text>',
              '<text transform="translate(19 212) rotate(-90)" text-anchor="middle">Confirmed papers</text>',
              polyline([(p["reviewed"], p["confirmed"]) for p in points], "#245bbb")]
    if fit:
        if fit["kind"] == "exponential":
            anchor, offset = fit["origin_reviewed"], fit["origin_confirmed"]
            xs = [anchor + (last["reviewed"] - anchor) * i / 50 for i in range(51)]
            ys = [offset + fit["amplitude"] * -math.expm1(-(x - anchor) / fit["tau"]) for x in xs]
            lines.append(polyline(zip(xs, ys), "#b04425", "5 4"))
        future = last["reviewed"] + HORIZON
        lines.append(polyline([(last["reviewed"], last["confirmed"]),
                               (future, last["confirmed"] + fit["forecast"])], "#b04425", "5 4"))
        x, y1 = xy(future, last["confirmed"] + fit["forecast"])
        _, y2 = xy(future, projected)
        lines.append(f'<path d="M{x:.2f} {y1:.2f}V{y2:.2f}" stroke="#b04425" stroke-width="2" fill="none"/>')
        lines.append(f'<text x="76" y="49" fill="#943719">Next 100: +{fit["forecast"]:.1f} estimated · {fit["guarded_forecast"]:.1f} guarded</text>')
    else:
        lines.append('<text x="76" y="49">Gathering observations for the first estimate</text>')
    for point in points:
        x, y = xy(point["reviewed"], point["confirmed"])
        lines.append(f'<circle cx="{x:.2f}" cy="{y:.2f}" r="3" fill="#245bbb"/>')
    if report.get("first_would_stop"):
        stop = report["first_would_stop"]
        x, y = xy(stop["reviewed"], stop["confirmed"])
        lines.append(f'<circle cx="{x:.2f}" cy="{y:.2f}" r="6" fill="none" stroke="#4f377a" stroke-width="2"/>')
        lines.append(f'<text x="392" y="431" text-anchor="middle" fill="#4f377a">First eligible stop: {stop["reviewed"]} reviews</text>')
    lines.extend(['</g>', '</svg>'])
    return "\n".join(lines)
