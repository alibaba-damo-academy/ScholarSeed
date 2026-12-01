#!/usr/bin/env python3
"""Export an immutable, validated state revision as JSON, CSV and Markdown."""
import argparse
import copy
import csv
import hashlib
import io
import json
import math
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import time
from urllib.parse import urlsplit
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parent))
import state as search_state
import scoring
import paper_list

STATUSES = ("relevant", "possible", "unreviewed", "irrelevant")
EXPORT_STAGING_PREFIX = ".export-"
RESULTS_SCHEMA = "agentic-search-mvp.results.v6"
CURATED_SCHEMAS = {
    "agentic-search-mvp.results.v2": 2,
    "agentic-search-mvp.results.v3": 3,
    "agentic-search-mvp.results.v4": 4,
    "agentic-search-mvp.results.v5": 5,
    RESULTS_SCHEMA: 6,
}
PAPER_LIST_FIELDS = ("revision", "run_id", "paper_id", "title", "authors", "date", "year", "url",
                     "doi", "arxiv_id", "status", "relevance_score", "reason", "evidence_level")
CSV_FIELDS = ("revision", "run_id", "paper_id", "title", "authors", "date", "year", "url", "doi",
              "arxiv_id", "status", "relevance_score", "reason", "evidence_level",
              "needs_fulltext", "condition_evidence", "found_by", "scope_version",
              "rubric_version", "identity_pending", "binding_status", "confirmation_blocked")


def _safe_url(value):
    value = str(value or "").strip()
    try:
        parsed = urlsplit(value)
        if (parsed.scheme not in ("http", "https") or not parsed.hostname
                or parsed.username or parsed.password
                or any(ord(ch) < 32 for ch in value)):
            return ""
    except ValueError:
        return ""
    return value.replace(" ", "%20").replace("(", "%28").replace(")", "%29").replace(">", "%3E").replace("<", "%3C")


def _md(value):
    text = " ".join(str(value if value is not None else "").split())
    text = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return re.sub(r"([\\\x60*_\[\]{}|])", r"\\\1", text)


def _cell(value):
    if value is None:
        return ""
    if isinstance(value, (dict, list)):
        value = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    if isinstance(value, bool):
        return str(value).lower()
    if isinstance(value, (int, float)):
        return value
    text = str(value)
    if text.lstrip().startswith(("=", "+", "-", "@")) or text.startswith(("\t", "\r")):
        return "'" + text
    return text


def _deadline_label(value):
    return _md("unset" if value is None else value)


def validate_snapshot(snapshot):
    if not isinstance(snapshot, dict) or not isinstance(snapshot.get("pool"), dict):
        raise ValueError("expected an initialized authoritative state with pool")
    scope = snapshot.get("scope")
    if not isinstance(scope, dict):
        raise ValueError("state has no scope")
    for key, paper in snapshot["pool"].items():
        if not isinstance(paper, dict) or paper.get("paper_id") != key:
            raise ValueError("pool key and stable paper_id disagree")
        status = paper.get("status")
        if status == "relevant" and search_state.confirmation_blocked(paper):
            raise ValueError("source binding blocks confirmation: " + key)
        if status not in STATUSES:
            raise ValueError("invalid paper status: " + str(key))
        score = paper.get("relevance_score")
        if status == "unreviewed":
            if score is not None:
                raise ValueError("unreviewed paper has a fabricated score: " + key)
            continue
        if isinstance(score, bool) or not isinstance(score, (int, float)) or not math.isfinite(score) or not 0 <= score <= 100:
            raise ValueError("invalid relevance score: " + key)
        for version in ("scope_version", "rubric_version"):
            if paper.get(version) != snapshot.get(version):
                raise ValueError("stale judgment cannot be exported as current: " + key)
        scoring.validate_judgment(paper, scope)
    json.dumps(snapshot, allow_nan=False)


def _curated_papers(papers, run, schema):
    return paper_list.build(papers, run, _safe_url,
                            prefer_publications=schema >= 3, filter_materials=schema >= 4,
                            expanded_pmc=schema >= 5, validate_article_ids=schema >= 6)


def build_results(snapshot, *, session_dir=None):
    with search_state.binding_verification_context(session_dir):
        return _build_results(snapshot)


def _build_results(snapshot):
    validate_snapshot(snapshot)
    groups = {}
    for status in STATUSES:
        papers = [copy.deepcopy(p) for p in snapshot["pool"].values() if p["status"] == status]
        papers.sort(key=lambda p: (-(p.get("relevance_score") or 0), p["paper_id"]))
        for paper in papers:
            paper["confirmation_blocked"] = search_state.confirmation_blocked(paper)
        groups[status] = papers
    papers = [p for status in STATUSES for p in groups[status]]
    publication = _curated_papers(papers, snapshot, CURATED_SCHEMAS[RESULTS_SCHEMA])
    identity_pending = {pid for group in publication["identity_groups"] for pid in group}
    for paper in papers:
        paper["identity_pending"] = paper["paper_id"] in identity_pending
    counts = {status: len(papers) for status, papers in groups.items()}
    counts["total"] = sum(counts.values())
    counts["reviewed"] = counts["total"] - counts["unreviewed"]
    counts["identity_pending"] = len(identity_pending)
    binding_pending = [p["paper_id"] for p in papers if p["confirmation_blocked"]]
    counts["source_binding_pending"] = len(binding_pending)
    counts["deliverable_confirmed"] = len(publication["confirmed"])
    counts["excluded_materials"] = len(publication["excluded_materials"])
    counts["confirmed_identity_clear"] = (
        counts["deliverable_confirmed"] + len(publication["withheld"]["citation"])
        - len(publication["preferred_publications"])
    )
    return {
        "schema_version": RESULTS_SCHEMA,
        "revision": snapshot.get("revision", 0),
        "run_id": snapshot.get("run_id"),
        "snapshot_at_epoch": snapshot.get("snapshot_at_epoch", time.time()),
        "updated_at": snapshot.get("updated_at"),
        "query": snapshot.get("query", ""),
        "scope": copy.deepcopy(snapshot["scope"]),
        "scope_version": snapshot.get("scope_version"),
        "rubric_version": snapshot.get("rubric_version"),
        "counts": counts,
        "identity_pending_ids": sorted(identity_pending),
        "identity_groups": publication["identity_groups"],
        "paper_list": publication,
        "source_binding_pending_ids": sorted(binding_pending),
        "groups": {status: [p["paper_id"] for p in papers] for status, papers in groups.items()},
        "papers": papers,
        "run": {k: copy.deepcopy(v) for k, v in snapshot.items() if k != "pool"},
    }


def render_report(results):
    if results.get("schema_version") in CURATED_SCHEMAS:
        return render_paper_list(results)
    c = results["counts"]
    run = results["run"]
    delivery = run.get("delivery") or {}
    budget = run.get("budget") or {}
    lines = [
        "# Literature search report", "",
        "Query: " + _md(results["query"]), "",
        "Snapshot revision: " + str(results["revision"]), "",
        "Run ID: " + _md(results["run_id"]), "",
        "Snapshot time (UTC epoch): " + _md(results.get("snapshot_at_epoch")), "",
        "Research deadline (UTC epoch): " + _deadline_label(budget.get("deadline_epoch", "not recorded")), "",
        "Delivery deadline (UTC epoch): " + _deadline_label(delivery.get("delivery_deadline_epoch",
            budget.get("delivery_deadline_epoch", "not recorded"))), "",
        "Timing describes this frozen snapshot; final runtime and cleanup timing are recorded separately in delivery.json.", "",
        f"Relevance-confirmed records: **{c['relevant']}** · Possible: **{c['possible']}** · "
        f"Unreviewed: **{c['unreviewed']}** · Irrelevant: **{c['irrelevant']}** · "
        f"Saved candidates: **{c['total']}**", "",
        f"Identity-cleared confirmed papers: **{c['confirmed_identity_clear']}**. "
        f"Identity review remains pending for **{c['identity_pending']}** candidate records; "
        "these are excluded from the deduplicated performance count.", "",
        f"Source binding remains unresolved for **{c['source_binding_pending']}** candidate records; "
        "these cannot be confirmed relevant.", "",
        "Stop reason: " + _md(run.get("stop_reason") or "checkpoint; run not marked finished"), "",
        "Discovery stop: " + _md(run.get("discovery_stop_reason") or "not recorded"), "",
        "Review stop: " + _md(run.get("review_stop_reason") or "not recorded"), "",
        "Stop details: " + _md(json.dumps(delivery.get("stop_details", {}), ensure_ascii=False, sort_keys=True)), "",
        "Scores measure relevance to this question, not calibrated probabilities. "
        "Eligibility follows the conditions separately. Budget exhaustion does not establish exhaustion of the literature.", "",
    ]
    if results.get("identity_groups"):
        titles = {p["paper_id"]: p.get("title", "") for p in results["papers"]}
        lines += ["## Unresolved identity groups", "",
                  "Each group contains records awaiting identity review, not a confirmed count of independent works.", ""]
        for group in results["identity_groups"]:
            lines.append("- " + "; ".join(_md(pid + ": " + titles.get(pid, "")) for pid in group))
        lines.append("")
    for status, label in (("relevant", "Confirmed relevant"), ("possible", "Possible — evidence incomplete"),
                          ("unreviewed", "Unreviewed"), ("irrelevant", "Irrelevant")):
        items = [p for p in results["papers"] if p["status"] == status]
        lines.extend([f"## {label} ({len(items)})", ""])
        if not items:
            lines.extend(["None in this snapshot.", ""])
        for index, paper in enumerate(items, 1):
            title = _md(paper.get("title") or paper["paper_id"])
            url = "" if paper.get("confirmation_blocked") else _safe_url(paper.get("url"))
            heading = f"[{title}]({url})" if url else title
            authors = paper.get("authors") or []
            if isinstance(authors, str):
                authors = [authors]
            score = "unreviewed" if paper.get("relevance_score") is None else f"{paper['relevance_score']:g}/100"
            lines.extend([f"### {index}. {heading}", "",
                          f"- Score: {score} | ID: {_md(paper['paper_id'])}",
                          "- Authors: " + _md(", ".join(str(a) for a in authors)),
                          "- Date: " + _md(paper.get("date") or paper.get("year") or "unknown"),
                          "- Reason: " + _md(paper.get("reason")),
                          "- Evidence: " + _md(paper.get("evidence_level"))])
            for ev in paper.get("condition_evidence", []):
                source = ev.get("source", "")
                safe = _safe_url(source) if isinstance(source, str) else ""
                locator = ("unbound locator retained in JSON audit" if paper.get("confirmation_blocked") else
                           (f"[source]({safe})" if safe else _md(source)))
                lines.append(f"  - {_md(ev.get('condition_id'))}: {_md(ev.get('verdict'))} — "
                             f"{_md(ev.get('evidence'))} ({locator})")
            if paper.get("needs_fulltext"):
                lines.append("- Full-text verification remains needed.")
            if paper.get("identity_pending"):
                lines.append("- Identity review pending: excluded from the deduplicated count.")
            if paper.get("confirmation_blocked"):
                lines.append("- Source binding unresolved: confirmation blocked independently of full-text access.")
            lines.append("")
    lines.extend(["## Coverage gaps and continuation", ""])
    gaps = run.get("coverage_gaps") or []
    if isinstance(gaps, str):
        gaps = [gaps]
    for gap in gaps:
        lines.append("- " + _md(gap))
    if not gaps:
        lines.append("- No narrative coverage assessment recorded; this is not a completeness claim.")
    batches = run.get("batches", {})
    def has_notice(batch):
        if not isinstance(batch, dict):
            return False
        outcome = batch.get("outcome") or {}
        if not isinstance(outcome, dict):
            return bool(outcome)
        return (batch.get("cursor") is not None
                or outcome.get("status") not in {None, "success", "complete"}
                or any(bool(outcome.get(key)) for key in
                       ("truncated", "body_truncated", "parsing_gaps", "missing_ids",
                        "followups", "error_code", "next_query")))
    outstanding = [(bid, b) for bid, b in batches.items() if has_notice(b)]
    if outstanding:
        lines.extend(["", "Source operations that reported continuations or limitations "
                      "(historical; follow-up receipts are in the run state):"])
        for bid, batch in outstanding:
            lines.append("- " + _md(bid) + ": " + _md(batch.get("outcome", "pending page")))
    if any(b.get("protocol_version") == 2 for b in run.get("scoring_batches", {}).values()):
        queue = scoring.queue_snapshot(run, now=(run.get("delivery") or {}).get(
            "research_stopped_at_epoch", results["snapshot_at_epoch"]))
        lines.extend(["", "Scoring handoff at this snapshot:",
                      f"- {queue['running_count']} execution slots were recorded active; this is not a live process inventory.",
                      f"- {queue['awaiting_review_count']} returned batches have undisposed saved proposals ({len(queue['pending_review_ids'])} papers).",
                      "- Received judgments that pass programmatic validation are committed automatically; this is not an independent semantic quality check.",
                      "- Inspect pipeline.py inbox for validation failures, unfinished work and follow-up reasons; a closed run requires explicit continuation before further scoring."])
    lines.extend(["", f"- {c['unreviewed']} saved candidates have not received a current judgment.",
                  f"- {c['possible']} candidates remain possible and are not counted as confirmed.",
                  "- Every saved candidate, including unreviewed and irrelevant records, is in papers.csv.",
                  "- Raw responses and authoritative search_state.json remain in the run directory.",
                  "- Continue with the same run directory to add a finite budget segment.", ""])
    return "\n".join(lines)


def render_paper_list(results):
    counts = results["counts"]
    publication = results["paper_list"]
    withheld = publication["withheld"]
    run = results["run"]
    budget = run.get("budget") or {}
    delivery = run.get("delivery") or {}
    lines = [
        "# Confirmed literature", "", _md(results["query"]), "",
        f"Snapshot revision {results['revision']} · Stop reason {_md(run.get('stop_reason') or 'checkpoint')}", "",
        f"**{counts['deliverable_confirmed']} confirmed papers**",
        "",
        f"Candidate audit in results.json · {counts['total']} records · {counts['possible']} possible · "
        f"{counts['unreviewed']} unreviewed · {counts['irrelevant']} irrelevant",
        f"Confirmed candidate groups withheld · {len(withheld['identity'])} unresolved identities · "
        f"{len(withheld['conflicting_judgments'])} conflicting judgments · {len(withheld['citation'])} incomplete citations",
        "",
    ]
    if not publication["confirmed"]:
        lines += ["No confirmed papers are ready to cite from this snapshot.", ""]
    if publication.get("excluded_materials"):
        lines += [f"Non-paper materials retained in the candidate audit · {len(publication['excluded_materials'])}", ""]
    for index, paper in enumerate(publication["confirmed"], 1):
        lines += [f"### {index}. [{_md(paper['title'])}]({paper['url']})", ""]
        citation = [_md(", ".join(paper["authors"]) or "Authors unavailable"),
                    _md(paper["year"] or "Year unavailable")]
        if paper["doi"]:
            citation.append("DOI " + _md(paper["doi"]))
        if paper["arxiv_id"]:
            citation.append("arXiv " + _md(paper["arxiv_id"]))
        lines += [" · ".join(citation), "",
                  f"**{paper['relevance_score']:g}/100.** " + _md(paper["reason"]), ""]
        if paper["paper_id"] in publication.get("preferred_publications", {}):
            lines += ["Journal version listed. A suspected earlier version is recorded in results.json.", ""]
    lines += ["## Search status", "",
              "Snapshot time (UTC epoch): " + _md(results.get("snapshot_at_epoch")), "",
              "Research deadline (UTC epoch): " + _deadline_label(budget.get("deadline_epoch", "not recorded")), "",
              "Delivery deadline (UTC epoch): " + _deadline_label(delivery.get("delivery_deadline_epoch",
                  budget.get("delivery_deadline_epoch", "not recorded"))), ""]
    details = delivery.get("stop_details") or {}
    curve = (details.get("yield") if isinstance(details, dict) else None)
    if curve:
        details = {k: v for k, v in details.items() if k != "yield"}
    if details:
        lines += ["Stop details: " + _md(json.dumps(details, ensure_ascii=False)), ""]
    curve = curve or (run.get("yield_progress_by_segment") or {}).get(str(budget.get("segment_id")))
    if curve:
        lines += ["## Marginal yield", "", f"Decision: {_md(curve['decision'])}", ""]
        if curve.get("first_would_stop"):
            first = curve["first_would_stop"]
            lines += [f"First eligible stop: {first['elapsed_seconds']:.1f} seconds · "
                      f"{first['reviewed']} unique reviews · {first['confirmed']} confirmed.", ""]
        if curve["fit"]:
            fit = curve["fit"]
            lines += [f"Next 100 unique reviews: {fit['forecast']:.2f} additional confirmations estimated · "
                      f"{fit['guarded_forecast']:.2f} guarded · threshold {curve['config']['threshold']:g}.", ""]
        lines += ["| Elapsed seconds | Unique reviewed | Confirmed |", "|---:|---:|---:|"]
        lines += [f"| {point['elapsed_seconds']:.1f} | {point['reviewed']} | {point['confirmed']} |"
                  for point in curve["points"]]
        lines += ["", "Generate the plotted curve with `pipeline.py yield-curve --session RUN`.", ""]
    lines += ["See delivery.json for recorded timing and results.json for coverage gaps, evidence and pending work.", ""]
    return "\n".join(lines)


def render_csv(results):
    stream = io.StringIO(newline="")
    curated = results.get("schema_version") in CURATED_SCHEMAS
    fields = PAPER_LIST_FIELDS if curated else CSV_FIELDS
    writer = csv.DictWriter(stream, fieldnames=fields)
    writer.writeheader()
    for paper in results["paper_list"]["confirmed"] if curated else results["papers"]:
        row = {key: _cell(paper.get(key)) for key in fields}
        if curated:
            row["authors"] = _cell(", ".join(paper["authors"]))
        row.update(revision=results["revision"], run_id=_cell(results["run_id"]))
        writer.writerow(row)
    return stream.getvalue()


def _summary_array(value):
    if isinstance(value, list):
        return value
    if isinstance(value, str) and value.strip():
        return [value]
    return []


def render_metadata(results):
    """Project the ranked confirmed list onto the agentic-search metadata structure."""
    by_id = {paper["paper_id"]: paper for paper in results["papers"]}
    papers = []
    for citation in results["paper_list"]["confirmed"]:
        candidate = by_id[citation["paper_id"]]
        source = candidate.get("source") or "unknown"
        paper = {key: citation[key] for key in ("paper_id", "title", "authors", "date", "url",
                                               "doi", "arxiv_id", "status", "relevance_score", "reason")}
        paper.update(
            year=int(citation["year"]) if citation["year"] else None,
            source="web_only" if source == "native_web" else source,
            access="open" if candidate.get("is_open_access") is True else "closed_or_unknown",
        )
        for key in ("abstract", "venue", "journal_name", "journal_pages", "journal_volume",
                    "publication_date", "date_kind"):
            paper[key] = candidate.get(key) or ""
        for key in ("citation_count", "reference_count", "influential_citation_count", "is_open_access"):
            paper[key] = candidate.get(key)
        for key in ("publication_types", "subtopics_covered"):
            paper[key] = candidate.get(key) or []
        hub_ids = [alias.split(":", 1)[1] for alias in candidate.get("aliases", [])
                   if alias.startswith("paperhub:")]
        if len(hub_ids) == 1:
            paper["paperhub_id"] = hub_ids[0]
        papers.append(paper)

    run = results["run"]
    queries = {query.strip() for query in run.get("searched_queries", [])
               if isinstance(query, str) and query.strip()}
    for batch in run.get("batches", {}).values():
        provenance = batch.get("provenance")
        if not isinstance(provenance, dict):
            continue
        query = provenance.get("query")
        if not query and isinstance(provenance.get("request"), dict):
            query = provenance["request"].get("query")
        if isinstance(query, str) and query.strip():
            queries.add(query.strip())
    subtopics = run.get("subtopics", [])
    unresolved_gaps = run.get("coverage_gaps", [])
    if CURATED_SCHEMAS.get(results.get("schema_version"), 0) >= 6:
        subtopics = _summary_array(subtopics)
        unresolved_gaps = _summary_array(unresolved_gaps)
    summary = {
        "query": results["query"],
        "retrieval_skill": "exhaustive-literature-search",
        "total_rounds": run.get("rounds_completed", 0),
        "total_queries": len(queries),
        "pool_size": len(results["papers"]),
        "selected_count": len(papers),
        "status_counts": {"relevant": len(papers)} if papers else {},
        "subtopics": subtopics,
        "coverage_assessment": "",
        "stop_reason": run.get("stop_reason"),
        "unresolved_gaps": unresolved_gaps,
    }
    return json.dumps({"search_summary": summary, "papers": papers},
                      ensure_ascii=False, indent=2, allow_nan=False) + "\n"


LEGACY_EXPORT_FILES = ("results.json", "papers.csv", "report.md")
METADATA_FILE = "metadata.json"
EXPORT_FILES = (*LEGACY_EXPORT_FILES, METADATA_FILE)
EXPORT_FORMAT = 3
EXPORT_FILES_BY_FORMAT = {2: LEGACY_EXPORT_FILES, EXPORT_FORMAT: EXPORT_FILES}
EXPORT_ID = re.compile(r"r([0-9]{8,})-[0-9a-f]{12}")


def _check_deadline(deadline):
    if deadline is not None:
        if not math.isfinite(deadline):
            raise ValueError("export deadline must be finite")
        if time.time() >= deadline:
            raise TimeoutError("export deadline exceeded")


def _canonical_hash(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                   separators=(",", ":"), allow_nan=False).encode("utf-8")).hexdigest()


def _write_text(path, content):
    with path.open("w", encoding="utf-8", newline="") as handle:
        handle.write(content)
        handle.flush()
        os.fsync(handle.fileno())


def _load_export_json(text):
    def finite_number(value):
        number = float(value)
        if not math.isfinite(number):
            raise ValueError("export JSON numbers must be finite")
        return number
    return json.loads(text, parse_float=finite_number, parse_constant=finite_number)


def _snapshot_time(snapshot):
    epoch = snapshot.get("snapshot_at_epoch", (snapshot.get("delivery") or {}).get("frozen_at_epoch"))
    if epoch is not None:
        value = float(epoch)
        if not math.isfinite(value):
            raise ValueError("snapshot time must be finite")
        return value
    if snapshot.get("updated_at"):
        from datetime import datetime
        try:
            return datetime.fromisoformat(snapshot["updated_at"].replace("Z", "+00:00")).timestamp()
        except (TypeError, ValueError, AttributeError):
            pass
    return time.time()


def _receipt(results, manifest, target, session_dir, preview_limit, recovered=False, deadline=None):
    _check_deadline(deadline)
    curated = results.get("schema_version") in CURATED_SCHEMAS
    relevant = results["paper_list"]["confirmed"] if curated else [
        p for p in results["papers"] if p["status"] == "relevant"
        and not p["identity_pending"] and not p.get("confirmation_blocked")]
    run = results["run"]
    pending_batches = [bid for bid, batch in run.get("scoring_batches", {}).items()
                       if isinstance(batch, dict) and (batch.get("status") == "pending" or
                           (batch.get("protocol_version") == 2 and batch.get("reserved_ids")
                            and batch.get("segment_id") == run.get("budget", {}).get("segment_id")))]
    pending_ids = sorted({pid for bid in pending_batches
                          for pid in run["scoring_batches"][bid].get("pending_ids",
                                     run["scoring_batches"][bid].get("paper_ids", []))})
    queue_state = {**run, "pool": {paper["paper_id"]: paper for paper in results["papers"]}}
    manifest_hash = hashlib.sha256((target / "manifest.json").read_bytes()).hexdigest()
    _check_deadline(deadline)
    return {
        "run_id": results["run_id"], "revision": results["revision"], "counts": results["counts"],
        "curated_paper_list": curated,
        "results_schema": results.get("schema_version"),
        "segment_id": (run.get("budget") or {}).get("segment_id"),
        "export_id": manifest["export_id"], "snapshot_sha256": manifest["snapshot_sha256"],
        "snapshot_at_epoch": results.get("snapshot_at_epoch"), "updated_at": results.get("updated_at"),
        "stop_reason": run.get("stop_reason"),
        "discovery_stop_reason": run.get("discovery_stop_reason"),
        "review_stop_reason": run.get("review_stop_reason"),
        "stop_details": copy.deepcopy((run.get("delivery") or {}).get("stop_details", {})),
        "research_deadline_epoch": (run.get("budget") or {}).get("deadline_epoch"),
        "delivery_deadline_epoch": (run.get("delivery") or {}).get("delivery_deadline_epoch"),
        "pending": {"unreviewed": results["counts"]["unreviewed"],
                    "possible": results["counts"]["possible"],
                    "identity": results["counts"]["identity_pending"],
                    "source_binding": results["counts"]["source_binding_pending"],
                    "scoring_batch_ids": pending_batches, "scoring_paper_ids": pending_ids,
                    "scoring_at_snapshot": scoring.queue_snapshot(queue_state, now=(run.get("delivery") or {}).get(
                        "research_stopped_at_epoch", results["snapshot_at_epoch"]))},
        "pending_scoring_ids": pending_ids,
        "session_dir": str(Path(session_dir).resolve()),
        "artifacts": {**manifest["paths"], "manifest.json": str(target / "manifest.json")},
        "hashes": {**manifest["files"], "manifest.json": manifest_hash},
        "preview": [{key: p.get(key) for key in ("paper_id", "title", "relevance_score", "reason", "url")}
                    for p in relevant[:preview_limit]],
        "preview_is_complete": len(relevant) <= preview_limit, "recovered": recovered,
    }


def _read_export(root, export_id, run_id, session_dir, preview_limit=20, location=None, deadline=None,
                 segment_id=None, max_revision=None):
    """Verify a complete publication without revisiting mutable source/raw state."""
    _check_deadline(deadline)
    match = EXPORT_ID.fullmatch(export_id) if isinstance(export_id, str) else None
    if not match:
        raise ValueError("invalid export ID")
    if max_revision is not None and int(match.group(1)) > max_revision:
        raise ValueError("export revision exceeds the frozen snapshot")
    target = root / export_id
    directory = target if location is None else location
    if directory.is_symlink() or not directory.is_dir() or directory.resolve().parent != root:
        raise ValueError("export directory escapes its root")
    manifest_path = directory / "manifest.json"
    if manifest_path.is_symlink() or not manifest_path.is_file() or manifest_path.resolve().parent != directory.resolve():
        raise ValueError("invalid export manifest path")
    manifest = _load_export_json(manifest_path.read_text(encoding="utf-8"))
    _check_deadline(deadline)
    if not isinstance(manifest, dict):
        raise ValueError("manifest is not an object")
    export_files = EXPORT_FILES_BY_FORMAT.get(manifest.get("format_version"))
    if (export_files is None or manifest.get("export_id") != export_id
            or manifest.get("run_id") != run_id or type(manifest.get("revision")) is not int
            or manifest["revision"] != int(match.group(1))):
        raise ValueError("manifest identity mismatch")
    if not re.fullmatch(r"[0-9a-f]{64}", str(manifest.get("snapshot_sha256", ""))):
        raise ValueError("manifest has no snapshot hash")
    if set(manifest.get("files", {})) != set(export_files):
        raise ValueError("manifest does not cover all deliverables")
    if manifest.get("paths") != {name: str(target / name) for name in export_files}:
        raise ValueError("manifest artifact paths mismatch")
    content = {}
    # generate by onesec-code-guardian skill
    for name in export_files:
        _check_deadline(deadline)
        path = directory / name
        if path.is_symlink() or not path.is_file() or path.resolve().parent != directory.resolve():
            raise ValueError("invalid export artifact path")
        data = path.read_bytes()
        _check_deadline(deadline)
        if hashlib.sha256(data).hexdigest() != manifest["files"][name]:
            raise ValueError("export checksum mismatch: " + name)
        content[name] = data.decode("utf-8")
        _check_deadline(deadline)
    results = _load_export_json(content["results.json"])
    if not isinstance(results, dict) or not isinstance(results.get("run"), dict):
        raise ValueError("exported snapshot is not an object")
    if segment_id is not None and (results["run"].get("budget") or {}).get("segment_id") != segment_id:
        raise ValueError("export belongs to a different budget segment")
    if (results.get("revision") != manifest["revision"] or results.get("run_id") != run_id
            or results.get("counts") != manifest.get("counts")
            or results.get("snapshot_sha256") != manifest["snapshot_sha256"]
            or results.get("run", {}).get("revision") != results["revision"]
            or results["run"].get("run_id") != run_id):
        raise ValueError("JSON and manifest snapshots disagree")
    papers = results["papers"]
    if (not isinstance(papers, list) or any(not isinstance(p, dict) for p in papers)
            or len({p["paper_id"] for p in papers}) != len(papers)):
        raise ValueError("invalid exported candidate set")
    if set(results["groups"]) != set(STATUSES):
        raise ValueError("export is missing a status group")
    for status in STATUSES:
        ids = [p["paper_id"] for p in papers if p["status"] == status]
        if ids != results["groups"][status] or len(ids) != results["counts"][status]:
            raise ValueError("export candidate groups disagree")
    if (sum(results["counts"][status] for status in STATUSES) != len(papers)
            or results["counts"]["total"] != len(papers)):
        raise ValueError("export candidate totals disagree")
    if results.get("schema_version") in CURATED_SCHEMAS:
        _check_deadline(deadline)
        schema = CURATED_SCHEMAS[results["schema_version"]]
        publication = _curated_papers(papers, results["run"], schema)
        if (publication != results["paper_list"]
                or len(publication["confirmed"]) != results["counts"]["deliverable_confirmed"]
                or (schema >= 4 and len(publication["excluded_materials"]) != results["counts"]["excluded_materials"])):
            raise ValueError("confirmed paper list does not match the candidate audit")
    # Re-render the user-facing files from the same frozen JSON.
    _check_deadline(deadline)
    if content["papers.csv"] != render_csv(results):
        raise ValueError("CSV does not match the JSON snapshot")
    _check_deadline(deadline)
    if content["report.md"] != render_report(results):
        raise ValueError("report does not match the JSON snapshot")
    _check_deadline(deadline)
    if METADATA_FILE in export_files and content[METADATA_FILE] != render_metadata(results):
        raise ValueError("metadata does not match the JSON snapshot")
    _check_deadline(deadline)
    if location is not None:
        return results, manifest
    return _receipt(results, manifest, target, session_dir, preview_limit, deadline=deadline)


class NoVerifiedExportError(ValueError):
    pass


def _scan_exports(root, run_id, session_dir, preview_limit=20, deadline=None, segment_id=None, max_revision=None):
    _check_deadline(deadline)
    candidates = []
    for path in root.iterdir() if root.is_dir() else []:
        _check_deadline(deadline)
        match = EXPORT_ID.fullmatch(path.name)
        if match and (max_revision is None or int(match.group(1)) <= max_revision):
            candidates.append(path.name)
    candidates.sort(key=lambda name: (int(EXPORT_ID.fullmatch(name).group(1)), name), reverse=True)
    legacy = None
    for export_id in candidates:
        _check_deadline(deadline)
        if legacy and int(EXPORT_ID.fullmatch(export_id).group(1)) < legacy["revision"]:
            break
        try:
            receipt = _read_export(root, export_id, run_id, session_dir, preview_limit, deadline=deadline,
                                   segment_id=segment_id, max_revision=max_revision)
            if receipt["results_schema"] == RESULTS_SCHEMA and METADATA_FILE in receipt["artifacts"]:
                return receipt
            if (legacy is None or CURATED_SCHEMAS.get(receipt["results_schema"], 0)
                    > CURATED_SCHEMAS.get(legacy["results_schema"], 0)):
                legacy = receipt
        except TimeoutError:
            raise
        except (ValueError, OSError, KeyError, TypeError, UnicodeError, AttributeError, IndexError):
            continue
    if legacy:
        return legacy
    raise NoVerifiedExportError("no complete verified export for this run")


def read_latest(session_dir, output_dir=None, preview_limit=20, run_id=None,
                segment_id=None, max_revision=None, deadline=None):
    """Read a complete receipt within this run, optional segment and revision cap."""
    _check_deadline(deadline)
    if type(preview_limit) is not int or preview_limit < 0:
        raise ValueError("preview_limit must be a nonnegative integer")
    if segment_id is not None and (type(segment_id) is not int or segment_id < 1):
        raise ValueError("segment_id must be a positive integer")
    if max_revision is not None and (type(max_revision) is not int or max_revision < 0):
        raise ValueError("max_revision must be a nonnegative integer")
    if run_id is None:
        snapshot = search_state.read_state(session_dir)
        _check_deadline(deadline)
        run_id = snapshot.get("run_id") if snapshot else None
    if not isinstance(run_id, str) or not run_id:
        raise ValueError("run_id is required to recover an export")
    root = Path(output_dir or Path(session_dir) / "exports").resolve()
    try:
        if (root / "latest.json").is_symlink():
            raise ValueError("latest pointer cannot be a symlink")
        pointer = _load_export_json((root / "latest.json").read_text(encoding="utf-8"))
        _check_deadline(deadline)
        if not isinstance(pointer, dict):
            raise ValueError("latest pointer is not an object")
        if pointer.get("run_id") != run_id:
            raise ValueError("latest pointer belongs to another run")
        receipt = _read_export(root, pointer["export_id"], run_id, session_dir, preview_limit,
                               deadline=deadline, segment_id=segment_id, max_revision=max_revision)
        if any(pointer.get(key) != receipt[key] for key in ("revision", "counts")):
            raise ValueError("latest pointer metadata mismatch")
        if pointer.get("manifest_sha256") != receipt["hashes"]["manifest.json"]:
            raise ValueError("latest pointer manifest checksum mismatch")
        _check_deadline(deadline)
        return receipt
    except TimeoutError:
        raise
    except (ValueError, OSError, KeyError, TypeError, UnicodeError, AttributeError, IndexError):
        receipt = _scan_exports(root, run_id, session_dir, preview_limit, deadline=deadline,
                                segment_id=segment_id, max_revision=max_revision)
        receipt["recovered"] = True
        return receipt


def _publish_latest(root, receipt, deadline):
    """Fsync a fresh pointer and only then replace the previous successful index."""
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=str(root),
                                         prefix=".latest-", delete=False) as handle:
            temporary = Path(handle.name)
            json.dump({"export_id": receipt["export_id"], "run_id": receipt["run_id"],
                       "revision": receipt["revision"], "counts": receipt["counts"],
                       "manifest_sha256": receipt["hashes"]["manifest.json"]},
                      handle, ensure_ascii=False, allow_nan=False)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        _check_deadline(deadline)
        os.replace(temporary, root / "latest.json")
        search_state.sync_directory(root, replacement_visible=True)
    finally:
        if temporary is not None and temporary.exists():
            temporary.unlink()


def export_directory(session_dir, output_dir=None):
    return Path(output_dir or Path(session_dir) / "exports").resolve()


def _staging_path(root, directory):
    if directory is None:
        return Path(tempfile.mkdtemp(prefix=EXPORT_STAGING_PREFIX, dir=str(root)))
    staging = Path(directory)
    if (staging.parent != root or not staging.name.startswith(EXPORT_STAGING_PREFIX)
            or staging.resolve(strict=True) != staging or not staging.is_dir() or any(staging.iterdir())):
        raise ValueError("export staging must be a fresh directory inside the export root")
    return staging


def export_snapshot(session_dir, output_dir=None, preview_limit=20, snapshot=None, deadline=None, *,
                    staging_directory=None):
    """Publish one immutable revision; explicit snapshots never re-read live state."""
    if type(preview_limit) is not int or preview_limit < 0:
        raise ValueError("preview_limit must be a nonnegative integer")
    _check_deadline(deadline)
    if snapshot is None:
        snapshot = search_state.read_state(session_dir)
    if snapshot is None:
        raise ValueError("session is not initialized")
    snapshot = copy.deepcopy(snapshot)
    if (not isinstance(snapshot.get("run_id"), str) or not snapshot["run_id"]
            or type(snapshot.get("revision")) is not int or snapshot["revision"] < 0):
        raise ValueError("snapshot needs a run_id and nonnegative revision")
    fingerprint = _canonical_hash(snapshot)
    results = build_results(snapshot, session_dir=session_dir)
    results.update(snapshot_sha256=fingerprint, snapshot_at_epoch=_snapshot_time(snapshot))
    _check_deadline(deadline)
    root = export_directory(session_dir, output_dir)
    root.mkdir(parents=True, exist_ok=True)
    export_id = f"r{results['revision']:08d}-{uuid.uuid4().hex[:12]}"
    target = root / export_id
    staging = _staging_path(root, staging_directory)
    try:
        for name, render in (("results.json", lambda: json.dumps(results, ensure_ascii=False, indent=2, allow_nan=False) + "\n"),
                             ("papers.csv", lambda: render_csv(results)),
                             ("report.md", lambda: render_report(results)),
                             (METADATA_FILE, lambda: render_metadata(results))):
            _check_deadline(deadline)
            content = render()
            _check_deadline(deadline)
            _write_text(staging / name, content)
        _check_deadline(deadline)
        manifest = {
            "format_version": EXPORT_FORMAT, "revision": results["revision"], "run_id": results["run_id"],
            "snapshot_sha256": fingerprint, "export_id": export_id, "created_at_epoch": time.time(),
            "counts": results["counts"], "paths": {name: str(target / name) for name in EXPORT_FILES},
            "files": {name: hashlib.sha256((staging / name).read_bytes()).hexdigest() for name in EXPORT_FILES},
        }
        _write_text(staging / "manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2, allow_nan=False) + "\n")
        search_state.sync_directory(staging)
        _read_export(root, export_id, results["run_id"], session_dir, preview_limit, location=staging, deadline=deadline)
        with search_state.file_lock(str(root / ".export.lock"), deadline=deadline):
            _check_deadline(deadline)
            try:
                current = _scan_exports(root, results["run_id"], session_dir, preview_limit, deadline)
            except ValueError:
                current = None
            if current and current["revision"] >= results["revision"]:
                if current["revision"] == results["revision"]:
                    if current["snapshot_sha256"] != fingerprint:
                        raise ValueError("same revision has different snapshot content")
                    if current["results_schema"] == RESULTS_SCHEMA and METADATA_FILE in current["artifacts"]:
                        current["publication_status"] = "reused"
                        _publish_latest(root, current, deadline)
                        return current
                else:
                    current.update(publication_status="superseded", requested_revision=results["revision"])
                    _publish_latest(root, current, deadline)
                    return current
            _check_deadline(deadline)
            os.replace(staging, target)
            search_state.sync_directory(root, replacement_visible=True)
            receipt = _read_export(root, export_id, results["run_id"], session_dir, preview_limit, deadline=deadline)
            _check_deadline(deadline)
            _publish_latest(root, receipt, deadline)
            receipt["publication_status"] = "published"
            return receipt
    finally:
        if staging.exists():
            shutil.rmtree(staging)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--session", required=True)
    parser.add_argument("--output-dir")
    parser.add_argument("--replay-identity", action="store_true",
                        help="Restore OpenAlex identity links from saved responses into a separate export")
    parser.add_argument("--preview-limit", type=int, default=20)
    parser.add_argument("--stop-reason", choices=sorted(search_state.STOP_REASONS))
    parser.add_argument("--discovery-reason")
    parser.add_argument("--review-reason")
    parser.add_argument("--gaps", help="JSON array of coverage gaps")
    args = parser.parse_args()
    if not args.stop_reason:
        for option in ("discovery_reason", "review_reason", "gaps"):
            if getattr(args, option) is not None:
                parser.error(f"--{option.replace('_', '-')} requires --stop-reason")
    try:
        snapshot = None
        if args.replay_identity:
            if (not args.output_dir or args.stop_reason
                    or Path(args.output_dir).resolve().is_relative_to(Path(args.session).resolve())):
                raise ValueError("identity replay requires an output directory outside the source session")
            from sources import replay_openalex_identity
            snapshot = search_state._read_state_file(args.session)
            if snapshot is None:
                raise ValueError("session is not initialized")
            snapshot = replay_openalex_identity(snapshot, args.session)
        if args.stop_reason:
            gaps = None
            if args.gaps is not None:
                with open(args.gaps, encoding="utf-8") as handle:
                    gaps = json.load(handle)
                if not isinstance(gaps, list):
                    raise ValueError("gaps must be a JSON array")
            search_state.stop_run(args.session, args.stop_reason,
                                  discovery_reason=args.discovery_reason,
                                  review_reason=args.review_reason, gaps=gaps)
        result = export_snapshot(args.session, args.output_dir, args.preview_limit, snapshot=snapshot)
        print(json.dumps(result, ensure_ascii=False, allow_nan=False))
    except (ValueError, OSError, TypeError, KeyError) as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
