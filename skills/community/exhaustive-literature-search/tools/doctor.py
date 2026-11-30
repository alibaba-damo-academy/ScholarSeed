#!/usr/bin/env python3
"""Report credential presence and optionally run one bounded query per source."""
import argparse
import json
from pathlib import Path
import sys
import time
import uuid

import jev_scoring
import paperhub
import sources
import transport
from settings import ARXIV_ENDPOINT, DEFAULT_SCORING_BACKEND, OPENALEX_ENDPOINT


def readiness(backend=DEFAULT_SCORING_BACKEND):
    route = jev_scoring.scoring_route(backend)
    scoring = {"backend": backend, "credential_variable": route.credential, "credential_ready": False}
    try:
        client = jev_scoring.configured_client(backend)
    except jev_scoring.JevError as error:
        scoring["error"] = str(error)
    else:
        scoring.update(endpoint=client.endpoint, model=client.model, credential_ready=True)
    return {"python": {"version": sys.version.split()[0], "supported": sys.version_info >= (3, 11)},
            "paperhub": {"endpoint": paperhub.endpoint(),
                         "api_key_present": bool(transport.credential("paperhub"))},
            "decision": scoring,
            "openalex": {"endpoint": OPENALEX_ENDPOINT,
                         "api_key_present": bool(transport.credential("openalex")),
                         "cost_policy": "verify free quota before each credentialed request; prepaid spillover disabled"},
            "arxiv": {"endpoint": ARXIV_ENDPOINT, "api_key_required": False},
            "native_web": "provided by the host agent; not tested by this Python process"}


def probe(source, raw_dir, deadline):
    query = sources.diagnostic_query(source)
    try:
        result = sources.fetch(query, raw_dir, "doctor-" + source + "-" + uuid.uuid4().hex[:12],
                               deadline, max_attempts=1)
    except (OSError, ValueError, TypeError, KeyError) as error:
        return {"ok": False, "status": "error", "http_status": None, "parsed_count": 0,
                "attempts": None, "error_code": "probe_failed", "error_type": type(error).__name__,
                "raw_path": None, "parsing_gaps": []}
    return {"ok": result["status"] in {"success", "partial"} and bool(result["papers"]),
            "status": result["status"], "http_status": result["http_status"],
            "parsed_count": result["parsed_count"], "attempts": result["attempts"],
            "error_code": result["error_code"], "raw_path": result["raw_path"],
            "parsing_gaps": result["parsing_gaps"]}


def main():
    parser = argparse.ArgumentParser(
        description=__doc__,
        epilog="Check decision.credential_ready in the report for scoring configuration. "
               "Exit status covers Python support and, with --live, discovery probes and writing the report.")
    parser.add_argument("--scoring-backend", choices=tuple(jev_scoring.SCORING_ROUTES),
                        default=DEFAULT_SCORING_BACKEND)
    parser.add_argument("--live", action="store_true", help="Probe discovery sources, not scoring")
    parser.add_argument("--source", action="append", choices=tuple(sources.SOURCE_MODES))
    parser.add_argument("--output-dir", help="required for live probes; retains raw response journals")
    parser.add_argument("--timeout-seconds", type=float, default=75)
    args = parser.parse_args()
    if not 0 < args.timeout_seconds <= 120:
        parser.error("timeout must be between 0 and 120 seconds")
    if args.live and not args.output_dir:
        parser.error("--live requires --output-dir")
    report = readiness(args.scoring_backend)
    ok = report["python"]["supported"]
    if args.live:
        deadline = time.time() + args.timeout_seconds
        report["probes"] = {}
        for source in dict.fromkeys(args.source or sources.SOURCE_MODES):
            if time.time() >= deadline:
                result = {"ok": False, "status": "skipped", "error_code": "budget_limit",
                          "http_status": None, "parsed_count": 0, "attempts": 0,
                          "raw_path": None, "parsing_gaps": []}
            else:
                result = probe(source, Path(args.output_dir) / "doctor-raw", deadline)
            report["probes"][source] = result
            ok = ok and result["ok"]
    report = transport.redact_json(report)
    if args.live:
        try:
            transport.atomic_json(Path(args.output_dir) / "doctor-report.json", report)
        except (OSError, ValueError) as error:
            report["report_write_error"] = type(error).__name__
            ok = False
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
