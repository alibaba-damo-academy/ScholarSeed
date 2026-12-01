"""Evaluate scope predicates against provenance-bound provider metadata."""

import calendar
import re
import unicodedata
from datetime import date, datetime

PROVIDERS = {"arxiv", "openalex", "paperhub"}
DATE_FIELDS = {"first_public_date", "first_submission_date", "publication_date"}
MEMBERSHIP_IDS = {
    "author": {"orcid", "openalex", "paperhub"},
    "affiliation": {"ror", "openalex"},
}
OPERATORS = {**{field: {"between", "eq"} for field in DATE_FIELDS},
             **{field: {"contains"} for field in MEMBERSHIP_IDS}}
ID_FORMATS = {
    "orcid": (r"https?://orcid\.org/", r"\d{4}-\d{4}-\d{4}-\d{3}[\dx]"),
    "ror": (r"https?://ror\.org/", r"0[\da-z]{8}"),
    "openalex": (r"https?://openalex\.org/", r"[ai]\d+"),
    "paperhub": (r"", r"\d+"),
}


def _name(value):
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split()) if isinstance(value, str) else ""


def _stable_id(kind, value):
    prefix, pattern = ID_FORMATS[kind]
    identifier = re.sub("^" + prefix, "", _name(value)) if prefix else _name(value)
    return identifier if re.fullmatch(pattern, identifier) else ""


def _date_range(value, *, source=False):
    if source and type(value) is int:
        value = str(value)
    if not isinstance(value, str):
        raise ValueError("dates must be ISO YYYY, YYYY-MM or YYYY-MM-DD strings")
    if source and "T" in value:
        instant = datetime.fromisoformat(value).date()
        return instant, instant
    if re.fullmatch(r"[0-9]{4}", value):
        year = int(value)
        return date(year, 1, 1), date(year, 12, 31)
    if re.fullmatch(r"[0-9]{4}-[0-9]{2}", value):
        year, month = map(int, value.split("-"))
        start = date(year, month, 1)
        return start, date(year, month, calendar.monthrange(year, month)[1])
    if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        instant = date.fromisoformat(value)
        return instant, instant
    raise ValueError("dates must be ISO YYYY, YYYY-MM or YYYY-MM-DD strings")


def _target_window(predicate):
    value = predicate["value"]
    if predicate["op"] == "eq":
        return _date_range(value)
    if not isinstance(value, list) or len(value) != 2:
        raise ValueError("between requires two inclusive endpoints")
    lower, upper = _date_range(value[0])[0], _date_range(value[1])[1]
    if lower > upper:
        raise ValueError("date endpoints are reversed")
    return lower, upper


def _target_identity(field, value):
    if isinstance(value, str) and _name(value):
        return "name", _name(value)
    if isinstance(value, dict) and len(value) == 1:
        kind, identifier = next(iter(value.items()))
        if kind in MEMBERSHIP_IDS[field] and (normalized := _stable_id(kind, identifier)):
            if kind != "openalex" or normalized.startswith("a" if field == "author" else "i"):
                return kind, normalized
    raise ValueError("contains requires a name or a compatible stable identifier")


def validate(predicate):
    if not isinstance(predicate, dict) or set(predicate) != {"field", "op", "value"}:
        raise ValueError("predicate requires field, op and value")
    field, operator = predicate["field"], predicate["op"]
    if not isinstance(field, str) or not isinstance(operator, str) or operator not in OPERATORS.get(field, ()):
        raise ValueError("unsupported predicate field or operator")
    if field in DATE_FIELDS:
        _target_window(predicate)
    else:
        _target_identity(field, predicate["value"])


def _preprint(record):
    doi = str(record.get("doi") or "").casefold()
    record_type = _name(record.get("type"))
    return (record_type in {"preprint", "posted-content"} or
            doi.removeprefix("https://doi.org/").startswith("10.48550/arxiv.") or
            _name(record.get("venue")) in {"arxiv", "arxiv.org"})


def _date_observation(record, source):
    if source == "arxiv" and record.get("date_kind") == "first_submission":
        return "first_submission_date", record.get("date"), "date"
    if source == "arxiv":
        return None
    if _preprint(record):
        return None
    field = "publication_date" if record.get("publication_date") else "year"
    return "publication_date", record.get(field), field


def _locator(source, record, field):
    return f"{source}:{record['source_id']}#{field}"


def _date_verdict(predicate, records):
    field = predicate["field"]
    groups = {}
    any_preprint = any(source == "arxiv" or record.get("arxiv_id") or _preprint(record)
                       for record, source in records)
    for record, source in records:
        observation = _date_observation(record, source)
        if observation is None:
            continue
        basis, raw, attribute = observation
        if field not in (basis, "first_public_date"):
            continue
        try:
            span = _date_range(raw, source=True)
        except ValueError:
            continue
        groups.setdefault(basis, []).append((span, str(raw), _locator(source, record, attribute)))
    if not groups or (field == "first_public_date" and any_preprint and "first_submission_date" not in groups):
        return None
    ranges, witnesses = [], set()
    for observations in groups.values():
        lower = max(span[0] for span, _, _ in observations)
        upper = min(span[1] for span, _, _ in observations)
        if lower > upper:
            return None
        ranges.append((lower, upper))
        witnesses.update((raw, locator) for _, raw, locator in observations)
    earliest, latest = min(span[0] for span in ranges), min(span[1] for span in ranges)
    lower, upper = _target_window(predicate)
    verdict = ("support" if lower <= earliest <= latest <= upper else
               "refute" if latest < lower or earliest > upper else None)
    return (verdict, witnesses) if verdict else None


def _identity_value(entity, kind):
    if not isinstance(entity, dict):
        return ""
    if kind == "name":
        return _name(entity.get("name"))
    identifiers = entity.get("ids")
    return _stable_id(kind, identifiers.get(kind)) if isinstance(identifiers, dict) else ""


def _roster(record):
    rows = record.get("authorships")
    if isinstance(rows, list) and rows:
        return rows, "authorships"
    names = record.get("authors")
    if isinstance(names, list):
        return [{"name": name} for name in names], "authors"
    return [], "authors"


def _membership_verdict(predicate, records):
    field = predicate["field"]
    kind, target = _target_identity(field, predicate["value"])
    votes = {}
    for record, source in records:
        authors, attribute = _roster(record)
        if not authors:
            continue
        complete = record.get("authorships_complete") is True
        matches, items = set(), set()
        for author in authors:
            entities = [author] if field == "author" else author.get("institutions") if isinstance(author, dict) else None
            if not isinstance(entities, list) or not entities:
                complete = False
                continue
            for entity in entities:
                normalized = _identity_value(entity, kind)
                if not normalized:
                    complete = False
                    continue
                value = entity["name"] if kind == "name" else normalized
                items.add(value)
                if normalized == target:
                    matches.add(value)
        if matches or complete:
            verdict = "support" if matches else "refute"
            votes.setdefault(verdict, set()).add((", ".join(sorted(matches or items)), _locator(source, record, attribute)))
    return next(iter(votes.items())) if len(votes) == 1 else None


def evidence(condition, records):
    predicate = condition["predicate"]
    result = (_date_verdict(predicate, records) if predicate["field"] in DATE_FIELDS else
              _membership_verdict(predicate, records))
    if result is None:
        return {"condition_id": condition["id"], "verdict": "unknown", "evidence": "", "source": ""}
    verdict, witnesses = result
    return {"condition_id": condition["id"], "verdict": verdict,
            "evidence": "; ".join(sorted({raw for raw, _ in witnesses})),
            "source": "; ".join(sorted({locator for _, locator in witnesses}))}
