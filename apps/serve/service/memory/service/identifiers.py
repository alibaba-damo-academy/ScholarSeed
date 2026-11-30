"""Request-local aliases; canonical memory and evidence IDs never leave storage."""

from __future__ import annotations

from copy import deepcopy

from service.memory.domain.model import DIMENSIONS, require

MAPPED_PURPOSES = frozenset({"maintenance", "overview"})
SCHEMA_IDENTIFIER_FIELDS = {
    "maintenance": frozenset({"id", "support_memory_ids"}),
    "overview": frozenset(
        {
            "support_record_ids",
            "primary_record_id",
            "title_support_ids",
        }
    ),
}


class RequestIdentifiers:
    """Transform only identifier fields, never free text, dates or dimension names."""

    def __init__(self, purpose: str, payload: dict, schema: dict) -> None:
        self.purpose = purpose
        require(purpose in MAPPED_PURPOSES, "memory_request_purpose")
        self.forward: dict[str, str] = {}
        self.reverse: dict[str, str] = {}
        self.counts: dict[str, int] = {}
        self.payload = deepcopy(payload)
        self.schema = deepcopy(schema)
        if purpose == "maintenance":
            for group in ("new_memories", "supporting_memories", "related_new_memories"):
                for item in self.payload.get(group, []):
                    item["id"] = self._alias(item["id"], "F")
                    for source in item.get("source_times", []):
                        source["source_id"] = self._alias(source["source_id"], "S")
            for group in ("existing_memories", "context_entries"):
                for item in self.payload.get(group, []):
                    item["id"] = self._alias(item["id"], "O")
                    item["support_memory_ids"] = [
                        self._alias(ref, "F") for ref in item["support_memory_ids"]
                    ]
        elif purpose == "overview":
            for item in self.payload.get("entries", []):
                item["id"] = self._alias(item["id"], "O")
            # Earlier local overview receipts include this retired input layout marker.
            if "entry_layout" in self.payload:
                require(
                    self.payload.pop("entry_layout") == "dimension-and-scope-label-v1"
                    and "entries" in self.payload,
                    "overview_entry_layout",
                )
            for work in self.payload.get("candidate_works", []):
                for dimension in DIMENSIONS:
                    for item in work[dimension]:
                        item["primary_record_id"] = self._alias(item["primary_record_id"], "O")
                        item["support_record_ids"] = [
                            self._alias(ref, "O") for ref in item["support_record_ids"]
                        ]
                work["title_support_ids"] = [
                    self._alias(ref, "O") for ref in work["title_support_ids"]
                ]
            if "record_update_times" in self.payload:
                self.payload["record_update_times"] = {
                    self._alias(ref, "O"): timestamp
                    for ref, timestamp in self.payload["record_update_times"].items()
                }
        self._schema(self.schema)

    def _alias(self, identifier: str, prefix: str) -> str:
        if identifier not in self.forward:
            self.counts[prefix] = self.counts.get(prefix, 0) + 1
            alias = prefix + str(self.counts[prefix])
            self.forward[identifier] = alias
            self.reverse[alias] = identifier
        return self.forward[identifier]

    def _schema(self, value, *, identifier: bool = False) -> None:
        if isinstance(value, dict):
            for key, child in value.items():
                if key == "properties" and isinstance(child, dict):
                    for name, field in child.items():
                        self._schema(
                            field,
                            identifier=name in SCHEMA_IDENTIFIER_FIELDS.get(self.purpose, ()),
                        )
                elif key == "enum" and identifier and isinstance(child, list):
                    value[key] = [
                        self.forward.get(x, x) if isinstance(x, str) else x for x in child
                    ]
                else:
                    self._schema(child, identifier=identifier)
        elif isinstance(value, list):
            for child in value:
                self._schema(child, identifier=identifier)

    def _original(self, value, *, allow_new: bool = False):
        if allow_new and value == "new":
            return value
        require(
            isinstance(value, str) and value in self.reverse,
            "memory_unknown_request_id",
        )
        return self.reverse[value]

    def restore(self, output: dict) -> dict:
        restored = deepcopy(output)
        if self.purpose == "overview":
            require(
                set(restored) == {"store_revision", "works"},
                "memory_request_output_items",
            )
            require(isinstance(restored["works"], list), "memory_request_output_items")
            for work in restored["works"]:
                require(
                    isinstance(work, dict) and isinstance(work.get("title_support_ids"), list),
                    "memory_request_output_refs",
                )
                for dimension in DIMENSIONS:
                    for item in work[dimension]:
                        require(
                            isinstance(item, dict)
                            and isinstance(item.get("support_record_ids"), list),
                            "memory_request_output_refs",
                        )
                        item["primary_record_id"] = self._original(item.get("primary_record_id"))
                        item["support_record_ids"] = [
                            self._original(ref) for ref in item["support_record_ids"]
                        ]
                work["title_support_ids"] = [
                    self._original(ref) for ref in work["title_support_ids"]
                ]
            return restored
        items = restored.get("items")
        require(isinstance(items, list), "memory_request_output_items")
        for item in items:
            require(isinstance(item, dict), "memory_request_output_item")
            item["id"] = self._original(item.get("id"), allow_new=True)
            field = "support_memory_ids"
            refs = item.get(field)
            require(isinstance(refs, list), "memory_request_output_refs")
            mapped = [self._original(ref) for ref in refs]
            item[field] = list(dict.fromkeys(mapped))
        return restored
