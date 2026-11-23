"""Workspace exchange between the review skill and the authorized literature service."""

import json
from hashlib import sha256

MATERIALS_CHECKPOINT = "materials"
MATERIAL_DIRECTORY = "02_retrieval/_materials"
MATERIAL_REQUEST = MATERIAL_DIRECTORY + "/request.json"
DOCUMENT_MAX_BYTES = 100 * 1024 * 1024
# These attribution/presentation fields cannot change the selected source. Keep
# every other (including future/unknown) field bound, particularly local paths,
# source revisions, identifiers, URLs, abstracts and identity fallback metadata.
AUTHORIZATION_METADATA_FIELDS = frozenset(
    (
        "authors",
        "author_metadata",
        "venue",
        "citation_count",
        "citationCount",
        "selection_reason",
        "reason",
        "tier",
    )
)


def review_source_digest(identity: str, record: dict) -> str:
    source = {
        key: value for key, value in record.items() if key not in AUTHORIZATION_METADATA_FIELDS
    }
    return sha256(
        json.dumps(
            {identity: source}, sort_keys=True, ensure_ascii=False, separators=(",", ":")
        ).encode()
    ).hexdigest()


def material_source(revision: str) -> str:
    if len(revision) != 64 or any(char not in "0123456789abcdef" for char in revision):
        raise ValueError("invalid_material_revision")
    return f"{MATERIAL_DIRECTORY}/{revision}.pdf"


def material_result(paper_id: str) -> str:
    identity = sha256(paper_id.encode()).hexdigest()
    return f"{MATERIAL_DIRECTORY}/{identity}.json"
