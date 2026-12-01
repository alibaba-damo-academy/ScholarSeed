"""Provider requests and loss-aware parsing for PaperHub, arXiv and OpenAlex."""

import hashlib
import json
import re
import math
from pathlib import Path
import urllib.parse
import uuid
import xml.etree.ElementTree as ET

import paperhub
import transport
from identifiers import arxiv_identifier
from settings import ARXIV_ENDPOINT, OPENALEX_QUOTA_ENDPOINT, OPENALEX_WORKS_ENDPOINT

SOURCE_MODES = {"paperhub": {"keyword", "title", "papers", "references"},
                "openalex": {"keyword", "title", "papers", "citations", "references"},
                "arxiv": {"keyword", "title", "papers"}}
YEAR_FILTER_MODES = {"paperhub": {"keyword", "title"}, "openalex": SOURCE_MODES["openalex"],
                     "arxiv": {"keyword", "title"}}
ATOM = {"atom": "http://www.w3.org/2005/Atom", "arxiv": "http://arxiv.org/schemas/atom",
        "os": "http://a9.com/-/spec/opensearch/1.1/"}
ARXIV_XML_MAX_DEPTH = 64


class UnsupportedYearFilterError(ValueError):
    pass


def _ids(value):
    values = value if isinstance(value, list) else str(value or "").split(",")
    return [str(item).strip() for item in values if str(item).strip()]


def normalize_query(item):
    if isinstance(item, str):
        item = {"query": item}
    if not isinstance(item, dict):
        raise ValueError("each query must be a string or object")
    source = str(item.get("source", "paperhub")).lower()
    mode = str(item.get("mode", "keyword")).lower()
    if source not in SOURCE_MODES or mode not in SOURCE_MODES[source]:
        raise ValueError("unsupported source/mode combination")
    allowed = {"source", "mode", "query", "seed", "ids", "limit", "cursor", "year_start", "year_end", "ensure_abstract"}
    unknown = set(item) - allowed
    if unknown:
        raise ValueError("unknown query fields: " + ", ".join(sorted(unknown)))
    q = {"source": source, "mode": mode, "limit": int(item.get("limit", 40))}
    maximum = 1000 if source == "paperhub" else 100
    if isinstance(item.get("limit"), bool) or not 1 <= q["limit"] <= maximum:
        raise ValueError("limit outside supported source range")
    if mode in {"keyword", "title"}:
        q["query"] = str(item.get("query", "")).strip()
        if not q["query"]:
            raise ValueError("query must be nonempty")
    else:
        q["ids"] = _ids(item.get("ids", item.get("seed", item.get("query"))))
        if not q["ids"] or len(q["ids"]) > 100:
            raise ValueError("use 1–100 source IDs per query")
    for name in ("year_start", "year_end"):
        value = item.get(name)
        if value is None:
            continue
        if type(value) not in (int, float, str):
            raise ValueError(f"{name} must be an integer year")
        try:
            year = int(value)
        except (ValueError, OverflowError):
            raise ValueError(f"{name} must be an integer year") from None
        if isinstance(value, float) and year != value:
            raise ValueError(f"{name} must be an integer year")
        if not 1000 <= year <= 9999:
            raise ValueError(f"invalid year for {name}")
        q[name] = year
    if q.get("year_start", 1000) > q.get("year_end", 9999):
        raise ValueError("year_start exceeds year_end")
    if item.get("cursor") is not None:
        if source == "paperhub":
            raise ValueError("PaperHub does not expose a documented cursor")
        q["cursor"] = str(item["cursor"])
        if source == "arxiv" and (not q["cursor"].isdigit() or int(q["cursor"]) > 30000):
            raise ValueError("arXiv cursor must be a nonnegative result offset <=30000")
    if source == "paperhub":
        q["ensure_abstract"] = bool(item.get("ensure_abstract", True))
    return q


def diagnostic_query(source):
    return normalize_query(
        {"source": source, "mode": "papers", "ids": ["1706.03762"], "limit": 1}
        if source == "arxiv" else
        {"source": source, "mode": "title", "query": "Attention Is All You Need", "limit": 1})


def is_legacy_diagnostic_capture(journal):
    query = journal.get("query")
    batch_id = journal.get("batch_id")
    if not isinstance(query, dict) or not isinstance(batch_id, str) or journal.get("max_attempts") != 1:
        return False
    source = query.get("source")
    return (source in SOURCE_MODES
            and re.fullmatch(r"doctor-" + re.escape(source) + r"-[0-9a-f]{12}", batch_id) is not None
            and query == diagnostic_query(source))


def _openalex_id(value):
    value = re.sub(r"^https?://openalex\.org/", "", str(value))
    if not re.fullmatch(r"W\d+", value, re.I):
        raise ValueError("citation seeds must be OpenAlex work IDs (W followed by digits)")
    return value.upper()


def validate_year_filters(query):
    source, mode = query.get("source", "paperhub"), query.get("mode", "keyword")
    if mode not in YEAR_FILTER_MODES.get(source, ()) and (
            query.get("year_start") is not None or query.get("year_end") is not None):
        raise UnsupportedYearFilterError(
            f"{source}/{mode} does not support year filters; use a supported source mode "
            "or enforce the date as a research-scope condition after retrieving explicit metadata")


def request_spec(query):
    validate_year_filters(query)
    source, mode = query["source"], query["mode"]
    if source == "paperhub":
        payload = {}
        if mode in {"keyword", "title"}:
            payload = paperhub._search_payload(query["limit"], query["ensure_abstract"],
                                               query.get("year_start"), query.get("year_end"))
            payload["query" if mode == "keyword" else "title"] = query["query"]
        else:
            payload["cited_by" if mode == "references" else "ids"] = [paperhub._mget_id(i) for i in query["ids"]]
        return {"source": source, "method": "POST", "url": paperhub.endpoint(), "json": payload}
    if source == "openalex":
        params = {"per_page": query["limit"], "cursor": query.get("cursor", "*")}
        filters = []
        if mode in {"keyword", "title"}:
            params["search"] = query["query"]
        elif mode in {"citations", "references"}:
            key = "cites" if mode == "citations" else "cited_by"
            filters.append(key + ":" + "|".join(_openalex_id(i) for i in query["ids"]))
        elif mode == "papers":
            filters.append("openalex_id:" + "|".join(_openalex_id(i) for i in query["ids"]))
        if "year_start" in query:
            filters.append("from_publication_date:%s-01-01" % query["year_start"])
        if "year_end" in query:
            filters.append("to_publication_date:%s-12-31" % query["year_end"])
        if filters:
            params["filter"] = ",".join(filters)
        return {"source": source, "method": "GET", "url": OPENALEX_WORKS_ENDPOINT + "?" + urllib.parse.urlencode(params)}
    params = {"start": int(query.get("cursor", "0")), "max_results": query["limit"]}
    if mode == "papers":
        params["id_list"] = ",".join(arxiv_identifier(value, include_version=True) for value in query["ids"])
    else:
        text = query["query"]
        if mode == "title":
            text = 'ti:"' + text.replace('"', " ") + '"'
        if "year_start" in query or "year_end" in query:
            # arXiv's native date filter is submission time, not journal publication.
            text = "(" + text + ") AND submittedDate:[%s01010000 TO %s12312359]" % (query.get("year_start", 1000), query.get("year_end", 9999))
        params["search_query"] = text
        params.update(sortBy="relevance", sortOrder="descending")
    return {"source": source, "method": "GET", "url": ARXIV_ENDPOINT + "?" + urllib.parse.urlencode(params),
            "accept": "application/atom+xml"}


def request_key(spec):
    return hashlib.sha256(json.dumps(spec, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _recognizable(record):
    return bool(str(record.get("title") or "").strip() or record.get("source_id") or record.get("doi") or record.get("arxiv_id"))


def _provider_json(text):
    nonfinite = False

    def number(token):
        nonlocal nonfinite
        value = float(token)
        if math.isfinite(value):
            return value
        nonfinite = True
        return None

    value = json.loads(text, parse_float=number, parse_constant=number)
    gaps = [{"reason": "non-finite numeric metadata treated as unknown"}] if nonfinite else []
    return value, gaps


def _paperhub(text, query):
    body, gaps = _provider_json(text)
    if not isinstance(body, dict):
        raise ValueError("PaperHub body is not an object")
    data = body.get("data")
    if isinstance(data, dict):
        data = [data]
    if not isinstance(data, list):
        raise ValueError("PaperHub response has no record list")
    records = []
    for index, item in enumerate(data):
        if not isinstance(item, dict):
            gaps.append({"index": index, "reason": "record is not an object"})
            continue
        if query["mode"] == "references":
            values = item.get("ids")
            if not isinstance(values, list):
                gaps.append({"index": index, "reason": "reference IDs missing"})
                continue
            seed = str(item.get("cited_by") or "")
            for reference in values:
                if isinstance(reference, (str, int)) and str(reference).strip():
                    records.append({"source": "paperhub", "source_id": str(reference),
                                    "title": "", "abstract": "", "reference_seed": seed})
                else:
                    gaps.append({"index": index, "reason": "unrecognized reference ID"})
        else:
            record = paperhub._normalize_paper(item)
            record["source_id"] = record.pop("paper_id", "")
            record["date"] = record.get("publication_date") or None
            if _recognizable(record):
                records.append(record)
            else:
                gaps.append({"index": index, "reason": "record has no identity or title"})
    followups = []
    if query["mode"] == "references":
        ids = list(dict.fromkeys(p["source_id"] for p in records))
        followups = [{"source": "paperhub", "mode": "papers", "ids": ids[i:i+50], "limit": 50} for i in range(0, len(ids), 50)]
    possibly_truncated = query["mode"] in {"keyword", "title"} and len(data) >= query["limit"]
    returned = sum(len(item.get("ids", [])) for item in data if isinstance(item, dict) and isinstance(item.get("ids"), list)) if query["mode"] == "references" else len(data)
    return {"papers": records, "returned_count": returned, "parsing_gaps": gaps,
            "next_query": None, "followups": followups, "missing_ids": [],
            "truncated": possibly_truncated, "cursor_supported": False,
            "protocol_error": body.get("success") is not True,
            "note": "PaperHub has no documented pagination; reaching the request limit leaves possible truncation." if possibly_truncated else None}


def _abstract(inverted):
    if not isinstance(inverted, dict):
        return ""
    tokens = {}
    for token, positions in inverted.items():
        if isinstance(positions, list):
            for position in positions:
                if isinstance(position, int) and not isinstance(position, bool) and 0 <= position < 1000000:
                    tokens[position] = str(token)
    # Do not allocate by a maliciously large sparse position or fabricate text.
    return " ".join(tokens[position] for position in sorted(tokens))


def _openalex_entity(value, identifier):
    if not isinstance(value, dict):
        return {}
    identifiers = {"openalex": value["id"]} if isinstance(value.get("id"), str) else {}
    if isinstance(value.get(identifier), str):
        identifiers[identifier] = value[identifier]
    return {"name": value.get("display_name"), "ids": identifiers}


def _openalex_authorship(value):
    if not isinstance(value, dict):
        return {}
    author = _openalex_entity(value.get("author"), "orcid")
    institutions = value.get("institutions")
    if isinstance(institutions, list):
        author["institutions"] = [_openalex_entity(entity, "ror") for entity in institutions]
    return author


def _openalex(text, query):
    body, gaps = _provider_json(text)
    if not isinstance(body, dict) or not isinstance(body.get("results"), list):
        raise ValueError("OpenAlex response has no results list")
    records = []
    for index, item in enumerate(body["results"]):
        if not isinstance(item, dict):
            gaps.append({"index": index, "reason": "record is not an object"})
            continue
        upstream_id = str(item.get("id") or "")
        location = item.get("primary_location") or {}
        if not isinstance(location, dict):
            location = {}
        ids = item.get("ids")
        identity_locations = [ids.get(key) for key in ("pmid", "pmcid")] if isinstance(ids, dict) else []
        locations = item.get("locations")
        if isinstance(locations, list):
            identity_locations.extend(entry.get("landing_page_url") for entry in locations
                                      if isinstance(entry, dict) and entry.get("version") in
                                      ("publishedVersion", "acceptedVersion", "submittedVersion"))
        authorships = item.get("authorships") or []
        if not isinstance(authorships, list):
            authorships = []
            gaps.append({"index": index, "reason": "authorships is not a list"})
        roster = [_openalex_authorship(authorship) for authorship in authorships]
        record = {"source": "openalex", "source_id": upstream_id,
                  "openalex_id": upstream_id, "doi": item.get("doi") or "",
                  "title": str(item.get("title") or item.get("display_name") or ""),
                  "authors": [str(a.get("author", {}).get("display_name") or "") for a in authorships if isinstance(a, dict) and isinstance(a.get("author"), dict)],
                  "authorships": roster,
                  "authorships_complete": bool(roster) and len(roster) < 100 and not item.get("is_authors_truncated"),
                  "abstract": _abstract(item.get("abstract_inverted_index")),
                  "date": item.get("publication_date"), "publication_date": item.get("publication_date"),
                  "year": item.get("publication_year"),
                  "url": location.get("landing_page_url") or item.get("doi") or upstream_id,
                  "pdf_url": location.get("pdf_url"), "type": item.get("type"),
                  "referenced_works": item.get("referenced_works") or [],
                  "citation_count": item.get("cited_by_count"),
                  "abstract_source": "abstract_inverted_index"}
        identity_locations = list(dict.fromkeys(url for url in identity_locations if isinstance(url, str) and url))
        if identity_locations:
            record["identity_locations"] = identity_locations
        if _recognizable(record):
            records.append(record)
        else:
            gaps.append({"index": index, "reason": "record has no identity or title"})
    meta = body.get("meta") or {}
    if not isinstance(meta, dict):
        meta = {}
    cursor = meta.get("next_cursor")
    next_query = None
    if cursor and body["results"]:
        next_query = dict(query, cursor=str(cursor))
    return {"papers": records, "returned_count": len(body["results"]), "parsing_gaps": gaps,
            "next_query": next_query, "followups": [], "total_available": meta.get("count"),
            "truncated": bool(next_query), "provider_meta": meta}


class _ArxivTreeBuilder(ET.TreeBuilder):
    def __init__(self):
        super().__init__()
        self.depth = 0

    def start(self, tag, attributes):
        self.depth += 1
        if self.depth > ARXIV_XML_MAX_DEPTH:
            raise ValueError("arXiv feed exceeds XML depth limit")
        return super().start(tag, attributes)

    def end(self, tag):
        self.depth -= 1
        return super().end(tag)


def _arxiv(text, query):
    if re.search(r"<!\s*(DOCTYPE|ENTITY)", text, re.I):
        raise ValueError("DTD/entity declarations are not accepted in source XML")
    root = ET.fromstring(text, parser=ET.XMLParser(target=_ArxivTreeBuilder()))
    if root.tag != "{http://www.w3.org/2005/Atom}feed":
        raise ValueError("arXiv response is not an Atom feed")
    records, gaps = [], []
    entries = root.findall("atom:entry", ATOM)
    for index, item in enumerate(entries):
        url = item.findtext("atom:id", "", ATOM)
        if "/api/errors" in url:
            gaps.append({"index": index, "reason": "arXiv API error entry"})
            continue
        identifier = re.sub(r"^https?://(?:export\.)?arxiv\.org/abs/", "", url)
        title = " ".join(item.findtext("atom:title", "", ATOM).split())
        roster = [{"name": author.findtext("atom:name", "", ATOM),
                   "institutions": [{"name": affiliation.text} for affiliation in author.findall("arxiv:affiliation", ATOM)]}
                  for author in item.findall("atom:author", ATOM)]
        record = {"source": "arxiv", "source_id": identifier, "arxiv_id": identifier,
                  "title": title, "authors": [author["name"] for author in roster],
                  "authorships": roster, "authorships_complete": bool(roster),
                  "abstract": item.findtext("atom:summary", "", ATOM).strip(),
                  "date": item.findtext("atom:published", "", ATOM), "date_kind": "first_submission",
                  "updated": item.findtext("atom:updated", "", ATOM),
                  "doi": item.findtext("arxiv:doi", "", ATOM), "url": url,
                  "journal_ref": item.findtext("arxiv:journal_ref", "", ATOM)}
        if _recognizable(record):
            records.append(record)
        else:
            gaps.append({"index": index, "reason": "entry has no identity or title"})
    total_text = root.findtext("os:totalResults", "", ATOM)
    total = int(total_text) if total_text.isdigit() else None
    start = int(query.get("cursor", "0"))
    more = bool(entries) and total is not None and start + len(entries) < total
    next_query = dict(query, cursor=str(start + len(entries))) if more else None
    if next_query and int(next_query["cursor"]) >= 30000:
        next_query = None
        gaps.append({"reason": "arXiv 30000 result window reached; refine the query"})
    return {"papers": records, "returned_count": len(entries), "parsing_gaps": gaps,
            "next_query": next_query, "followups": [], "total_available": total, "truncated": more}


def parse_envelope(journal):
    query = journal["query"]
    parser = {"paperhub": _paperhub, "openalex": _openalex, "arxiv": _arxiv}[query["source"]]
    papers, gaps, attempts = [], [], journal.get("attempts", [])
    final = {"next_query": None, "followups": [], "truncated": False}
    successful = False
    for index, response in enumerate(attempts):
        successful = False
        text = response.get("body", "")
        if not text:
            continue
        try:
            parsed = parser(text, query)
            papers.extend(parsed.pop("papers"))
            gaps.extend(dict(gap, attempt=index + 1) for gap in parsed.pop("parsing_gaps", []))
            final = parsed
            successful = (response.get("status") is not None and 200 <= response["status"] < 300
                          and not response.get("error_code") and not parsed.get("protocol_error"))
        except (ValueError, TypeError, KeyError, AttributeError, ET.ParseError) as error:
            gaps.append({"attempt": index + 1, "reason": type(error).__name__ + ": source response could not be parsed"})
    if query.get("mode") == "papers":
        def source_key(identifier):
            text = str(identifier)
            if query["source"] == "paperhub":
                return str(paperhub._mget_id(text))
            if query["source"] == "openalex":
                return _openalex_id(text)
            return arxiv_identifier(text)
        requested = {source_key(identifier) for identifier in query["ids"]}
        kept, received = [], set()
        for paper in papers:
            # generate by onesec-code-guardian skill
            try:
                identity = source_key(paper.get("source_id", ""))
            except (ValueError, TypeError):
                identity = None
            if identity in requested:
                kept.append(paper)
                received.add(identity)
            else:
                gaps.append({"reason": "detail response identity was not requested"})
        papers = kept
        if "returned_count" in final:
            final["missing_ids"] = [identifier for identifier in query["ids"] if source_key(identifier) not in received]
    last = attempts[-1] if attempts else {}
    error_code = journal.get("error_code") or last.get("error_code")
    http_status = last.get("status")
    if not journal.get("error_code") and http_status is not None and http_status >= 400:
        error_code = "http_" + str(http_status)
    status = "success" if successful and not final.get("missing_ids") else "error"
    if papers and (gaps or not successful or final.get("missing_ids") or error_code):
        status = "partial"
    elif gaps and not papers:
        status = "parse_error"
    if error_code in {"budget_limit", "auth_missing", "cursor_requires_key"} and not papers:
        status = error_code
    if not attempts and not error_code:
        status, error_code = "interrupted", "capture_incomplete"
    final.update(papers=papers, status=status, parsed_count=len(papers), parsing_gaps=gaps,
                 error_code=error_code, http_status=http_status, attempts=len(attempts),
                 raw_path=None, captured_complete=journal.get("complete", False))
    started = [stamp for row in attempts if isinstance(stamp := row.get("request_started_at_epoch"), (int, float))
               and math.isfinite(stamp)]
    if started:
        final["request_started_at_epoch"] = min(started)
    return final


def replay_openalex_identity(snapshot, session_dir):
    """Restore only the identity locations from committed OpenAlex response journals."""
    raw_dir = Path(session_dir).resolve() / "raw"
    records_by_batch, gaps = {}, []
    for batch_id, batch in snapshot.get("batches", {}).items():
        if (batch.get("provenance") or {}).get("source") != "openalex":
            continue
        try:
            # generate by onesec-code-guardian skill
            path = raw_dir / (transport.safe_batch_id(batch_id) + ".json")
            if path.resolve() != path or not path.is_file() or path.stat().st_size > 4 * transport.MAX_BODY_BYTES:
                raise ValueError("missing, redirected or oversized raw journal")
            journal = json.loads(path.read_text(encoding="utf-8"))
            if (journal.get("batch_id") != batch_id or journal.get("request_key") != batch.get("request_key")
                    or (journal.get("query") or {}).get("source") != "openalex"
                    or journal.get("source") != "openalex"):
                raise ValueError("raw journal does not match committed OpenAlex batch")
            parsed = parse_envelope(journal)
            if parsed["status"] not in {"success", "partial"}:
                raise ValueError("raw journal could not be replayed")
            records_by_batch[batch_id] = {(p["source_id"], p["doi"], p["title"]): p["identity_locations"]
                                          for p in parsed["papers"] if p.get("identity_locations")}
        except (OSError, ValueError, TypeError, KeyError, AttributeError) as exc:
            gaps.append({"batch_id": batch_id, "error_type": type(exc).__name__})
    restored = 0
    for paper in snapshot["pool"].values():
        for observation in paper.get("observations", []):
            if not isinstance(observation, dict):
                gaps.append({"paper_id": paper.get("paper_id"), "error_type": "invalid_observation"})
                continue
            records = records_by_batch.get(observation.get("batch_id"))
            if not records:
                continue
            record = observation.get("record")
            if not isinstance(record, dict):
                gaps.append({"batch_id": observation["batch_id"], "paper_id": paper.get("paper_id"),
                             "error_type": "invalid_observation"})
                continue
            locations = records.get((record.get("source_id"), record.get("doi"), record.get("title")))
            if locations and not record.get("identity_locations"):
                record["identity_locations"] = locations
                restored += 1
    snapshot["identity_replay"] = {"restored_observations": restored, "gaps": gaps}
    return snapshot


def _openalex_free_quota(query, raw_dir, batch_id, deadline, attempts):
    if not transport.credential("openalex"):
        return None, None
    quota_spec = {"source": "openalex", "method": "GET", "url": OPENALEX_QUOTA_ENDPOINT}
    quota_id = "quota-" + hashlib.sha256((batch_id + ":" + uuid.uuid4().hex).encode()).hexdigest()[:32]
    journal, path = transport.capture({"source": "openalex", "mode": "quota"}, quota_spec,
                                      raw_dir, quota_id, request_key(quota_spec), deadline, max_attempts=1)
    if journal.get("error_code") == "budget_limit":
        return "budget_limit", path
    try:
        last = journal["attempts"][-1]
        if last.get("error_code") == "budget_limit":
            return "budget_limit", path
        if last.get("status") != 200 or last.get("body_truncated"):
            return "free_quota_unverified", path
        limits = json.loads(last["body"])["rate_limit"]
        remaining = float(limits["daily_remaining_usd"])
        prepaid = float(limits["prepaid_remaining_usd"])
        cost_name = "search" if query["mode"] in {"keyword", "title"} else "list"
        cost = float(limits["endpoint_costs_usd"][cost_name])
        if any(not math.isfinite(n) or n < 0 for n in (remaining, prepaid, cost)):
            return "free_quota_unverified", path
        # Do not expose an existing prepaid wallet to automatic spillover. A caller
        # may explicitly implement a different paid policy outside this free MVP.
        if prepaid > 0:
            return "prepaid_spillover_not_authorized", path
        if remaining < cost * max(1, attempts):
            return "free_quota_exhausted", path
        return None, path
    except (KeyError, TypeError, ValueError, IndexError):
        return "free_quota_unverified", path


def fetch(query, raw_dir, batch_id, deadline, max_attempts=2):
    query = normalize_query(query)
    spec = request_spec(query)
    def verify_quota(remaining_attempts):
        return _openalex_free_quota(query, raw_dir, batch_id, deadline, remaining_attempts)

    preflight = verify_quota if query["source"] == "openalex" else None
    journal, path = transport.capture(query, spec, raw_dir, batch_id, request_key(spec), deadline,
                                     max_attempts=max_attempts, before_requests=preflight)
    parsed = parse_envelope(journal)
    parsed["raw_path"] = path
    parsed["request_key"] = journal["request_key"]
    parsed["query"] = query
    return parsed
