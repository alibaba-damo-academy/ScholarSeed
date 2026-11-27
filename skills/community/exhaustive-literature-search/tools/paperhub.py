#!/usr/bin/env python3
"""PaperHub normalization and compatibility CLI for the persisted source runner."""
import argparse
import json
import re

import transport
from settings import PAPERHUB_ENDPOINT


def endpoint():
    return PAPERHUB_ENDPOINT


def _api_key():
    return transport.credential("paperhub")


def _mget_id(value):
    value = str(value).strip()
    return value[len("unified_"):] if value.startswith("unified_") else value


def _external_id(external_ids, name):
    if not isinstance(external_ids, dict):
        return ""
    wanted = name.lower()
    for key, value in external_ids.items():
        if str(key).lower() == wanted and value is not None:
            return str(value)
    return ""


def _year_from_paper(paper):
    year = paper.get("year")
    if isinstance(year, int):
        return year
    if isinstance(year, str) and re.fullmatch(r"\d{4}", year.strip()):
        return int(year)
    publication_date = str(paper.get("publicationdate") or paper.get("publication_date") or "")
    match = re.search(r"(?<!\d)((?:19|20|21)\d{2})(?!\d)", publication_date)
    return int(match.group(1)) if match else None


def _int_value(value, default=0):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _string_value(*values):
    """Return the first non-empty value as a whitespace-trimmed string."""
    for value in values:
        if value is not None:
            text = str(value).strip()
            if text:
                return text
    return ""


def _normalize_paper(paper):
    """Extract clean paper metadata from a PaperHub result."""
    authors = []
    raw_authors = paper.get("authors") or []
    roster_complete = isinstance(raw_authors, list) and bool(raw_authors)
    authorships = []
    if not isinstance(raw_authors, list):
        raw_authors = [raw_authors]
    for author in raw_authors:
        if isinstance(author, dict):
            name = _string_value(author.get("name"))
            identifier = author.get("authorId") or author.get("authorid") or author.get("author_id")
            ids = {"paperhub": str(identifier)} if type(identifier) in (str, int) else {}
        else:
            name = _string_value(author)
            ids = {}
        authors.append(name)
        authorships.append({"name": name, "ids": ids})
    external_ids = paper.get("externalids") or paper.get("external_ids") or {}
    publication_date = paper.get("publicationdate") or paper.get("publication_date") or ""
    return {
        "paper_id": str(paper.get("id") or paper.get("paper_id") or ""),
        "title": str(paper.get("title") or ""),
        "authors": authors,
        "authorships": authorships,
        "authorships_complete": roster_complete and all(authors),
        "year": _year_from_paper(paper),
        "venue": paper.get("venue") or "",
        "journal_name": _string_value(
            paper.get("journalname"), paper.get("journal_name"),
        ),
        "journal_pages": _string_value(
            paper.get("journalpages"), paper.get("journal_pages"), paper.get("pages"),
        ),
        "journal_volume": _string_value(
            paper.get("journalvolume"), paper.get("journal_volume"), paper.get("volume"),
        ),
        "abstract": str(paper.get("abstract") or ""),
        "citation_count": _int_value(paper.get("citationcount", paper.get("citation_count", 0))),
        "doi": _external_id(external_ids, "DOI") or str(paper.get("doi") or ""),
        "arxiv_id": _external_id(external_ids, "ArXiv") or str(paper.get("arxiv_id") or ""),
        "is_open_access": paper.get("isopenaccess", paper.get("is_open_access")),
        "url": paper.get("url") or "",
        "publication_date": str(publication_date),
        "reference_count": _int_value(paper.get("referencecount", paper.get("reference_count", 0))),
        "influential_citation_count": _int_value(
            paper.get("influentialcitationcount", paper.get("influential_citation_count", 0))
        ),
        "publication_types": paper.get("publicationtypes") or paper.get("publication_types") or [],
        "source": "paperhub",
    }


def _extract_data(body):
    """Return v2 response data, or an explicit protocol error."""
    if not isinstance(body, dict):
        return None, "PaperHub response is not a JSON object"
    if body.get("error"):
        return None, str(body["error"])
    if body.get("success") is not True:
        return None, "PaperHub response is missing success=true"
    data = body.get("data")
    if isinstance(data, dict):
        data = [data]
    if not isinstance(data, list):
        return None, "PaperHub response data is not a list"
    return data, None


def _failure(body, error, elapsed, **fields):
    result = {"error": error, "elapsed": elapsed, **fields}
    if isinstance(body, dict):
        for key in ("error_code", "status"):
            if key in body:
                result[key] = body[key]
    return result


def _search_payload(limit, ensure_abstract, year_start=None, year_end=None):
    payload = {"limit": limit, "ensure_abstract": bool(ensure_abstract)}
    if year_start is not None:
        payload["year_start"] = year_start
    if year_end is not None:
        payload["year_end"] = year_end
    return payload



def main():
    parser = argparse.ArgumentParser(description="Run one persisted PaperHub operation")
    parser.add_argument("mode", choices=("keyword", "title", "references", "papers"))
    parser.add_argument("query_or_ids")
    parser.add_argument("--session", required=True, help="initialized run directory")
    parser.add_argument("--limit", type=int, default=40)
    parser.add_argument("--year-start", type=int)
    parser.add_argument("--year-end", type=int)
    parser.add_argument("--allow-missing-abstract", action="store_true")
    args = parser.parse_args()
    from search_round import run_plan
    query = {"source": "paperhub", "mode": args.mode, "query": args.query_or_ids,
             "limit": args.limit, "ensure_abstract": not args.allow_missing_abstract}
    for name in ("year_start", "year_end"):
        if getattr(args, name) is not None:
            query[name] = getattr(args, name)
    result = run_plan(args.session, {"queries": [query]})
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
