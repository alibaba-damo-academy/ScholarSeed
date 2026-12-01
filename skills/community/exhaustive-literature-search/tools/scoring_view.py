"""Lossless text aliases for model input; never replace authoritative evidence."""
import copy
import hashlib
import json

TEXT_KEYS = {"abstract", "text", "full_text", "fulltext", "body", "content", "evidence"}
MARKER = "$scoring_text"


def encoded(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def _part(key):
    return str(key).replace("~", "~0").replace("/", "~1")


def _collision(value):
    if isinstance(value, dict):
        return MARKER in value or any(_collision(v) for v in value.values())
    return isinstance(value, list) and any(_collision(v) for v in value)


def build(bundle, include_references=False):
    """Keep all metadata and source associations; alias only exactly equal text.

    Deduplication is per paper, without whitespace/Unicode normalization. Unknown
    shapes stay intact. Original locators remain valid after deterministic expansion.
    """
    if "scoring_view" in bundle or _collision(bundle):
        return copy.deepcopy(bundle)  # An ambiguous representation stays original.
    result = copy.deepcopy(bundle)
    omitted = []
    for index, paper in enumerate(result["papers"]):
        seen = {}
        def walk(value, path, key=None):
            if isinstance(value, str) and key in TEXT_KEYS and value:
                if value in seen:
                    return {MARKER: seen[value]}
                seen[value] = path
                return value
            if isinstance(value, dict):
                return {k: walk(v, path + "/" + _part(k), k) for k, v in value.items()}
            if isinstance(value, list):
                return [walk(v, path + "/" + str(i), key) for i, v in enumerate(value)]
            return value
        # References are omitted only at documented bibliographic record fields,
        # never inside evidence, source-binding records or condition definitions.
        records = [(paper, f"/papers/{index}")] + [
            (obs["record"], f"/papers/{index}/observations/{i}/record")
            for i, obs in enumerate(paper.get("observations", []))
            if isinstance(obs, dict) and isinstance(obs.get("record"), dict)]
        if not include_references:
            for record, path in records:
                refs = record.get("referenced_works")
                if isinstance(refs, list) and refs:
                    omitted.append({"path": path + "/referenced_works", "count": len(refs),
                                    "sha256": hashlib.sha256(encoded(refs)).hexdigest()})
                    del record["referenced_works"]
        result["papers"][index] = walk(paper, f"/papers/{index}")
    result["scoring_view"] = {"version": 1, "text_marker": MARKER,
        "assignment_sha256": hashlib.sha256(encoded(bundle)).hexdigest(),
        "omitted_reference_lists": omitted}
    return result


def expand(view):
    """Resolve aliases for compatibility checks; omitted references remain omitted."""
    if "scoring_view" not in view:
        return copy.deepcopy(view)
    def resolve(value):
        if isinstance(value, dict) and set(value) == {MARKER}:
            target = view
            for part in value[MARKER].split("/")[1:]:
                part = part.replace("~1", "/").replace("~0", "~")
                target = target[int(part)] if isinstance(target, list) else target[part]
            if not isinstance(target, str):
                raise ValueError("scoring text alias must point directly to original text")
            return target
        if isinstance(value, dict):
            return {k: resolve(v) for k, v in value.items()}
        if isinstance(value, list):
            return [resolve(v) for v in value]
        return value
    result = resolve(view)
    del result["scoring_view"]
    return result
