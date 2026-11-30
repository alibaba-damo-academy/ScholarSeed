"""Bind native web candidates to complete captured source blocks offline.

`bound` means extraction is traceable to the supplied captured text. It does not
authenticate that text, verify a paper independently, or decide eligibility.
Unsupported formats and ambiguous matches remain pending.
"""
import copy
import hashlib
import argparse
import json
import re
import sys
import unicodedata
from urllib.parse import unquote, urlsplit, urlunsplit

HEADER = re.compile(r"^(?P<title>.+) \((?P<url>https?://[^\s()]+)\)$")
SEPARATOR = re.compile(r"-{80}(?:\r?\n)?")
ARXIV = re.compile(r"(?:[0-9]{4}\.[0-9]{4,5}|[a-z-]+(?:\.[A-Z]{2})?/[0-9]{7})(?:v[0-9]+)?", re.I)
DOI = re.compile(r"10\.[0-9]{4,9}/\S+", re.I)


def digest(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _raw_digest(value):
    if isinstance(value, str):
        return digest(value)
    return digest("json:" + json.dumps(value, ensure_ascii=False, sort_keys=True,
                                      separators=(",", ":"), allow_nan=False))


def _text_surfaces(raw_response):
    """Recognize tool text-content containers; never infer text from papers."""
    if isinstance(raw_response, str):
        return [("", raw_response)]
    if isinstance(raw_response, dict) and isinstance(raw_response.get("content"), list):
        content, prefix = raw_response["content"], "/content"
    elif isinstance(raw_response, list):
        content, prefix = raw_response, ""
    else:
        return []
    result = []
    for index, item in enumerate(content):
        if not isinstance(item, dict) or not isinstance(item.get("type"), str):
            return []
        if item["type"] == "text":
            if not isinstance(item.get("text"), str):
                return []
            result.append((prefix + "/" + str(index) + "/text", item["text"]))
    return result


def title_key(value):
    text = unicodedata.normalize("NFKC", str(value or "")).casefold()
    return " ".join("".join(" " if unicodedata.category(c).startswith("P") else c for c in text).split())


def locator(value):
    """Validate/normalize a claimed main locator without ever fetching it."""
    if not isinstance(value, str) or not value or re.search(r"\s|[\x00-\x1f]", value):
        raise ValueError("invalid_url")
    parsed = urlsplit(value)
    if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError("invalid_url")
    host = parsed.hostname.lower()
    path = unquote(parsed.path)
    if host in ("arxiv.org", "www.arxiv.org", "export.arxiv.org"):
        match = re.fullmatch(r"/(?:abs|pdf)/(.+?)(?:\.pdf)?", path)
        identifier = match.group(1) if match else ""
        if not identifier.isascii() or not ARXIV.fullmatch(identifier):
            raise ValueError("invalid_arxiv_locator")
        return "arxiv:" + re.sub(r"v[0-9]+$", "", identifier, flags=re.I).lower()
    if host in ("doi.org", "dx.doi.org"):
        identifier = path.lstrip("/")
        if not DOI.fullmatch(identifier):
            raise ValueError("invalid_doi_locator")
        return "doi:" + identifier.lower()
    doi = re.search(r"/(?:doi/(?:abs/|full/|pdf/)?)?(10\.[0-9]{4,9}/\S+)$", path, re.I)
    if doi:
        return "doi:" + doi.group(1).lower()
    return "url:" + urlunsplit((parsed.scheme.lower(), parsed.netloc.lower(), parsed.path, parsed.query, ""))


def _claimed_ids(record):
    result = []
    if record.get("arxiv_id"):
        value = str(record["arxiv_id"])
        if not value.startswith(("http://", "https://")):
            value = "https://arxiv.org/abs/" + re.sub(r"^arxiv:", "", value, flags=re.I)
        identity = locator(value)
        if not identity.startswith("arxiv:"):
            raise ValueError("invalid_arxiv_id")
        result.append(identity)
    if record.get("doi"):
        value = re.sub(r"^(?:https?://(?:dx\.)?doi\.org/|doi:)", "", str(record["doi"]), flags=re.I)
        result.append(locator("https://doi.org/" + value))
    return result


def source_blocks(raw_response, raw_id):
    """Parse exact text spans, retaining pointers into unchanged original JSON."""
    surfaces = _text_surfaces(raw_response)
    if not surfaces:
        return []
    try:
        raw_hash = _raw_digest(raw_response)
    except RecursionError:
        raise ValueError("captured source JSON is nested too deeply") from None
    result, index = [], 0
    for pointer, text in surfaces:
        bounds, cursor = [], 0
        for match in SEPARATOR.finditer(text):
            bounds.append((cursor, match.start()))
            cursor = match.end()
        bounds.append((cursor, len(text)))
        for start, end in bounds:
            block_index, index = index, index + 1
            full = text[start:end]
            lines = full.strip().splitlines()
            header = HEADER.fullmatch(lines[0].strip()) if lines else None
            if not header:
                continue
            try:
                identity = locator(header["url"])
            except ValueError:
                continue
            result.append({"raw_id": raw_id, "raw_sha256": raw_hash,
                           "raw_format": "text" if isinstance(raw_response, str) else "json",
                           "json_pointer": pointer,
                           "block_index": block_index, "start": start, "end": end,
                           "offset_unit": "unicode_codepoints", "block_sha256": digest(full),
                           "observed_title": header["title"], "observed_url": header["url"],
                           "normalized_identity": identity, "full_text": full,
                           "evidence_kind": "captured_search_result"})
    return result


class CapturedBlocks:
    def __init__(self, raw_response, raw_id):
        self.blocks = source_blocks(raw_response, raw_id)
        self.by_index = {block["block_index"]: block for block in self.blocks}

    def select(self, index):
        if type(index) is not int or index < 0:
            raise ValueError("source_block must be a nonnegative integer")
        if index not in self.by_index:
            raise ValueError("source_block does not identify a supported captured block")
        return self.by_index[index]

    def observe(self, index):
        block = self.select(index)
        return {"source_block": index, "title": block["observed_title"], "url": block["observed_url"]}

    def bind(self, record):
        return _bind_record(record, self)


def _bind_record(record, captured):
    if not isinstance(record, dict):
        raise ValueError("record must be an object")
    audit = copy.deepcopy(record)
    output = {"binding_status": "pending", "reason_codes": [], "record_audit": audit,
              "bindings": [], "repair_blocks": [], "confirmation_blocked": True,
              "scoring_record": {"title": "", "url": "", "abstract": "", "aliases": [],
                                 "evidence_blocks": [], "extraction_notes": [],
                                 "binding_status": "pending", "confirmation_blocked": True}}
    blocks = captured.blocks
    if not blocks:
        output["reason_codes"].append("unsupported_or_empty_source_format")
    effective = copy.deepcopy(record)
    selection_invalid = False
    if "source_block" in record:
        try:
            selected = captured.select(record["source_block"])
            blocks = [selected]
            for field, observed in (("title", selected["observed_title"]), ("url", selected["observed_url"])):
                if field not in effective or effective[field] in (None, ""):
                    effective[field] = observed
        except ValueError:
            selection_invalid = True
            output["reason_codes"].append("unsupported_source_block")
            blocks = []
    title = title_key(effective.get("title"))
    same_title = [b for b in blocks if title and title_key(b["observed_title"]) == title]
    try:
        proposed = locator(effective["url"]) if effective.get("url") else None
        claimed = _claimed_ids(effective)
    except ValueError as error:
        output["binding_status"] = "invalid"
        output["reason_codes"].append(str(error))
        proposed, claimed = None, []
    if output["binding_status"] != "invalid" and not selection_invalid:
        if record.get("source_id") or record.get("openalex_id") or record.get("aliases"):
            output["reason_codes"].append("unsupported_additional_identifier")
        elif proposed is None and not claimed:
            output["reason_codes"].append("no_claimed_locator")
        else:
            locators = ([proposed] if proposed else []) + claimed
            # A bibliographic ID must identify the same main URL, never merely
            # occur somewhere in the snippet or in another result block.
            matching = [b for b in same_title if all(value == b["normalized_identity"] for value in locators)]
            if len(matching) == 1:
                output["binding_status"] = "bound"
                output["bindings"] = matching
                output["confirmation_blocked"] = False
            elif len(matching) > 1:
                output["reason_codes"].append("ambiguous_duplicate_source_blocks")
            elif same_title or any(b["normalized_identity"] in locators for b in blocks):
                output["binding_status"] = "conflict"
                output["reason_codes"].append("title_locator_not_in_same_source_block")
            else:
                output["reason_codes"].append("no_supporting_source_block")
    if output["binding_status"] != "bound":
        output["repair_blocks"] = same_title
    scoring = output["scoring_record"]
    scoring["binding_status"] = output["binding_status"]
    scoring["confirmation_blocked"] = output["confirmation_blocked"]
    if output["bindings"]:
        block = output["bindings"][0]
        scoring.update(title=block["observed_title"], url=block["observed_url"],
                       evidence_blocks=copy.deepcopy(output["bindings"]))
        # Binding is not independent identity verification. Leave stable aliases
        # to a later authoritative resolver, even when the URL has an arXiv ID.
    if record.get("abstract"):
        abstract = str(record["abstract"])
        excerpt = bool(output["bindings"] and " ".join(abstract.split()) in " ".join(output["bindings"][0]["full_text"].split()))
        scoring["extraction_notes"].append({"field": "abstract", "text": abstract,
            "status": "verbatim_search_excerpt" if excerpt else "unsupported_extraction",
            "authoritative_abstract": False})
    # Unbound proposed locators and metadata stay solely in record_audit. Avoid
    # creating clickable links or merge aliases from an unsupported claim.
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, help="Saved external envelope JSON; - reads stdin")
    parser.add_argument("--select", nargs="+", type=int, help="Return source_block records for these observed indices")
    args = parser.parse_args()
    try:
        if args.input == "-":
            envelope = json.load(sys.stdin)
        else:
            with open(args.input, encoding="utf-8") as stream:
                envelope = json.load(stream)
        raw = envelope["raw_response"]
        raw_id = str(envelope.get("batch_id") or args.input)
        captured = CapturedBlocks(raw, raw_id)
        if args.select is not None:
            result = {"papers": [captured.observe(index) for index in args.select]}
        else:
            result = {"blocks": [{key: value for key, value in block.items() if key != "full_text"}
                                 for block in captured.blocks],
                      "note": "Index only; scoring bindings retain every selected source block in full."}
        print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
        return 0
    except (ValueError, OSError, KeyError, TypeError, RecursionError) as error:
        # No source text, request credentials or arbitrary exception string.
        print(json.dumps({"error_type": type(error).__name__, "error": "source block inspection failed"}), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
