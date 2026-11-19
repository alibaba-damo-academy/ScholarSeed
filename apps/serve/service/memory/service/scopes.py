"""Scope-qualified references shared by overview, search, and evidence tools."""

from __future__ import annotations

import re

REFERENCE_KEYS = {
    "id",
    "ref",
    "refs",
    "source_id",
    "source_ids",
    "record_refs",
    "support_memory_id",
    "support_memory_ids",
    "support_record_ids",
    "omitted_source_ids",
}


def public_ref(label: str, identifier: str) -> str:
    if re.fullmatch(r"m[0-9]+", identifier):
        return label[0] + identifier[1:]
    return "g:" + identifier if label == "global" else identifier


def parse_ref(identifier: str) -> tuple[str, str]:
    if re.fullmatch(r"[gp][0-9]+", identifier):
        return ("global" if identifier[0] == "g" else "project"), "m" + identifier[1:]
    if identifier.startswith(("p:", "g:")):
        return ("global" if identifier[0] == "g" else "project"), identifier[2:]
    # Unqualified references from historical turns always belonged to the project.
    return "project", identifier


def qualify_result(label, value, key=""):
    if isinstance(value, dict):
        return {name: qualify_result(label, item, name) for name, item in value.items()}
    if isinstance(value, list):
        return [qualify_result(label, item, key) for item in value]
    if isinstance(value, str) and key in REFERENCE_KEYS:
        return public_ref(label, value)
    return value
