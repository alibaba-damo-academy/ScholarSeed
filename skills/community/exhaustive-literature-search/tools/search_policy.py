#!/usr/bin/env python3
"""Exhaustive search policy: caller budgets, no research-count quotas."""
import argparse
import copy
import json
import math

MODE_ALIASES = dict.fromkeys(("standard", "exhaustive", "baseline", "quality", "full", "timed"), "standard")
USER_MODES = {"quick": 5.0, "standard": 15.0, "deep": 30.0, "extreme": None}
MODE_ALIASES.update({mode: mode for mode in USER_MODES})
MODE_ALIASES["resume"] = "resume"
POLICIES = {"exhaustive": {
    "mode": "exhaustive", "product_target": "exhaustive literature discovery",
    "default_time_budget_minutes": None, "max_logical_rounds": None,
    "max_search_queries": None, "max_keyword_queries": None,
    "max_title_queries": None, "native_web_batches": None,
    "citation_strategy": "model_selected", "citation_anchor_count": None,
    "citation_limit": None, "selection_strategy": "model_with_provenance_audit",
    "selected_count": None, "tier_budget": None, "output": "metadata_json_only",
}}


def canonical_mode(value):
    key = str(value or "").strip().lower().replace("_", "-")
    if key not in MODE_ALIASES:
        raise ValueError("unsupported mode %r; use quick, standard, deep, extreme or resume" % value)
    return MODE_ALIASES[key]


def mode_for_budget(time_budget_minutes):
    if time_budget_minutes is not None:
        minutes = float(time_budget_minutes)
        if not math.isfinite(minutes) or minutes <= 0:
            raise ValueError("time_budget_minutes must be finite and positive")
    return "standard"


def default_selection_reserve(total_seconds, mode):
    return min(60.0, total_seconds * 0.1)


def resolve(mode=None, time_budget_minutes=None, selection_reserve_seconds=None, delivery_window_seconds=120):
    resolved_mode = canonical_mode(mode) if mode else mode_for_budget(time_budget_minutes)
    policy = copy.deepcopy(POLICIES["exhaustive"])
    default_minutes = USER_MODES.get(resolved_mode, USER_MODES["standard"])
    policy.update(mode=resolved_mode, output="ranked_full_files", max_scoring_workers=3,
                  default_time_budget_minutes=default_minutes, default_yield_policy="stop")
    if time_budget_minutes is None:
        time_budget_minutes = default_minutes
    mode_for_budget(time_budget_minutes)
    minutes = None if time_budget_minutes is None else float(time_budget_minutes)
    total = None if minutes is None else minutes * 60.0
    if total is None:
        reserve = 0.0 if selection_reserve_seconds is None else float(selection_reserve_seconds)
    else:
        reserve = (default_selection_reserve(total, resolved_mode)
                   if selection_reserve_seconds is None else float(selection_reserve_seconds))
    if not math.isfinite(reserve) or reserve < 0 or (total is not None and
            (not math.isfinite(total) or reserve >= total)):
        raise ValueError("selection reserve must be finite and below any finite research budget")
    window = float(delivery_window_seconds)
    if not math.isfinite(window) or not 0 <= window <= 120:
        raise ValueError("delivery_window_seconds must be between 0 and 120")
    policy.update(time_budget_minutes=minutes, selection_reserve_seconds=reserve, delivery_window_seconds=window)
    return policy


def from_state(state):
    # Keep existing deadlines, but do not revive quotas from older snapshots.
    budget = state.get("budget") if isinstance(state, dict) else None
    if isinstance(budget, dict) and budget.get("enabled"):
        total = budget["total_seconds"]
        return resolve(mode=state.get("mode", "standard"), time_budget_minutes=None if total is None else float(total) / 60.0,
                       selection_reserve_seconds=budget.get("selection_reserve_seconds"),
                       delivery_window_seconds=budget.get("delivery_window_seconds", 120))
    return resolve()


def main():
    parser = argparse.ArgumentParser(description="Inspect exhaustive search policy")
    parser.add_argument("mode", nargs="?", choices=sorted(MODE_ALIASES))
    parser.add_argument("--time-budget-minutes", type=float)
    args = parser.parse_args()
    print(json.dumps(resolve(args.mode, args.time_budget_minutes), indent=2))


if __name__ == "__main__":
    main()
