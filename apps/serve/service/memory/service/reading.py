"""Versioned consolidated reads with explicit raw-memory and message provenance."""

from __future__ import annotations

import time

from service.memory.domain.model import (
    BUDGET_BLOCKED,
    COUNTING,
    DIMENSIONS,
    character_count,
    require,
    strings,
)
from service.memory.service.consolidation import ConsolidatedMemoryService
from service.memory.service.pagination import attach_user_sources, evidence_page
from service.memory.service.provenance import (
    PROVENANCE_CONTEXT,
    attach_read_provenance,
    attach_search_provenance,
)
from service.memory.service.ranking import bm25_rank
from service.memory.service.scopes import public_ref
from service.platform.memory import (
    MEMORY_EVIDENCE_PAGE_LIMIT,
    MEMORY_SEARCH_PREVIEW_CHARACTERS,
)


class MemoryLibrary(ConsolidatedMemoryService):
    def _document_snapshot(self, owner, namespace, revision, version):
        if version is None:
            return None
        snapshot = self.documents.versions.read(version)
        require(
            snapshot is not None
            and snapshot["owner"] == owner
            and snapshot["namespace"] == namespace
            and snapshot["revision"] == revision,
            "memory_file_version_unavailable",
        )
        return snapshot

    def _revision(self, owner: str, namespace: str, revision: int | None) -> int:
        current = self.store.revision(owner, namespace)
        revision = current if revision is None else revision
        require(type(revision) is int and 0 <= revision <= current, "revision_unavailable")
        return revision

    def status(self, owner: str, namespace: str) -> dict:
        result = super().status(owner, namespace)
        consolidated = self.store.is_consolidated(owner, namespace)
        result["mode"] = "consolidated" if consolidated else "unavailable"
        result["consolidated_memories"] = (
            len(self.store.consolidated(owner, namespace)) if consolidated else None
        )
        return result

    def snapshot(self, owner: str, namespace: str, revision: int | None = None) -> dict:
        revision = self._revision(owner, namespace, revision)
        return {
            **super().snapshot(owner, namespace, revision),
            "mode": (
                "consolidated" if self.store.is_consolidated(owner, namespace) else "unavailable"
            ),
        }

    def search(
        self,
        owner: str,
        namespace: str,
        query: str,
        dimensions: list[str] | None = None,
        revision: int | None = None,
        limit: int = 8,
        *,
        budget: int = 12288,
        offset: int = 0,
        file_version: int | None = None,
    ) -> dict:
        revision = self._revision(owner, namespace, revision)
        bindings = {
            "": {
                "owner": owner,
                "namespace": namespace,
                "revision": revision,
                "file_version": file_version,
            }
        }
        return self.search_scopes(
            bindings,
            query=query,
            dimensions=dimensions,
            limit=limit,
            offset=offset,
            budget=budget,
        )

    def search_scopes(
        self,
        bindings: dict,
        *,
        query: str,
        dimensions: list[str] | None = None,
        limit: int = 8,
        budget: int = 12288,
        offset: int = 0,
    ) -> dict:
        """Rank all records from enabled libraries together, at their pinned revisions."""
        start = time.monotonic()
        require(type(offset) is int and offset >= 0, "search_offset_invalid")
        require(isinstance(query, str), "query_invalid")
        require(
            dimensions is None
            or isinstance(dimensions, list)
            and set(dimensions) <= set(DIMENSIONS),
            "dimensions_invalid",
        )
        require(type(limit) is int and 1 <= limit <= 50, "search_limit_invalid")
        require(type(budget) is int and budget >= 0, "read_budget_invalid")
        items, libraries = [], {}
        for label, binding in sorted(bindings.items()):
            owner, namespace, revision = (
                binding[key] for key in ("owner", "namespace", "revision")
            )
            version = binding.get("file_version")
            snapshot = self._document_snapshot(owner, namespace, revision, version)
            records = (
                self.documents.entries(snapshot)
                if snapshot
                else self.store.consolidated(owner, namespace, revision)
            )
            for record in records:
                if dimensions and record["dimension"] not in dimensions:
                    continue
                ref = public_ref(label, record["id"]) if label else record["id"]
                libraries[ref] = label
                items.append({**record, "id": ref})
        directory = not query.strip()
        require(directory or offset == 0, "directory_offset_requires_empty_query")
        if directory:
            items.sort(key=lambda item: (libraries[item["id"]], item["id"]))
            ranks = [(index, 0.0) for index in range(len(items))]
        else:
            ranks = bm25_rank(query, [item["memory"] for item in items])
        results = []
        for index, score in ranks[offset : offset + limit]:
            item = items[index]
            preview = {
                "ref": item["id"],
                "dimension": item["dimension"],
                "preview": item["memory"][:MEMORY_SEARCH_PREVIEW_CHARACTERS],
                "preview_truncated": len(item["memory"]) > MEMORY_SEARCH_PREVIEW_CHARACTERS,
                "score": score,
            }
            if character_count(results + [preview]) > budget:
                break
            results.append(preview)
        response = {
            **(
                {"revision": next(iter(bindings.values()))["revision"]}
                if len(bindings) == 1
                else {"revisions": {label: row["revision"] for label, row in bindings.items()}}
            ),
            "results": results,
            "characters": character_count(results),
            "counting": COUNTING,
            "elapsed_ms": (time.monotonic() - start) * 1000,
            "status": "ok" if results or offset >= len(ranks) else BUDGET_BLOCKED,
            "retrieval": (
                "directory of consolidated memories, ordered by ref at this revision"
                if directory
                else "lexical BM25 over consolidated memories; no match does not establish absence"
            ),
            **(
                {
                    "offset": offset,
                    "total": len(items),
                    "next_offset": (
                        offset + len(results) if offset + len(results) < len(items) else None
                    ),
                }
                if directory
                else {}
            ),
        }
        if results:
            returned_refs = {row["ref"] for row in results}
            selected = {item["id"]: item for item in items if item["id"] in returned_refs}
            metadata = []
            for label, binding in bindings.items():
                support_ids = list(
                    dict.fromkeys(
                        key
                        for ref, item in selected.items()
                        if libraries[ref] == label
                        for key in item["support_memory_ids"]
                    )
                )
                if not support_ids:
                    continue
                rows = self.store.support_source_metadata(
                    binding["owner"], binding["namespace"], support_ids, binding["revision"]
                )
                if label:
                    # The same source and record identifiers can exist in separate libraries.
                    for ref, record in selected.items():
                        if libraries[ref] == label:
                            record["support_memory_ids"] = [
                                public_ref(label, key) for key in record["support_memory_ids"]
                            ]
                    rows = [
                        {
                            **row,
                            "support_memory_id": public_ref(label, row["support_memory_id"]),
                            "id": public_ref(label, row["id"]),
                        }
                        for row in rows
                    ]
                metadata.extend(rows)
            # Leave room for the existing model-visible envelope and SessionMemory's ok field.
            envelope = {
                key: value
                for key, value in response.items()
                if key not in {"characters", "counting", "elapsed_ms"}
            }
            overhead = character_count(
                {
                    "ok": True,
                    **envelope,
                    "provenance": PROVENANCE_CONTEXT,
                }
            ) - character_count(results)
            response["results"] = attach_search_provenance(
                results, selected, metadata, max(0, budget - overhead)
            )
            if response["results"] is not results:
                response = {"provenance": dict(PROVENANCE_CONTEXT), **response}
            response["characters"] = character_count(response["results"])
            response["elapsed_ms"] = (time.monotonic() - start) * 1000
        return response

    def read_memory(
        self,
        owner: str,
        namespace: str,
        refs: list[str],
        revision: int | None = None,
        *,
        budget: int = 12288,
        evidence_offset: int = 0,
        evidence_limit: int = MEMORY_EVIDENCE_PAGE_LIMIT,
        evidence_source_offset: int = 0,
        evidence_only: bool = False,
        file_version: int | None = None,
    ) -> dict:
        start = time.monotonic()
        require(
            type(evidence_offset) is int and evidence_offset >= 0,
            "evidence_offset_invalid",
        )
        require(
            type(evidence_limit) is int and 1 <= evidence_limit <= MEMORY_EVIDENCE_PAGE_LIMIT,
            "evidence_limit_invalid",
        )
        require(type(evidence_only) is bool, "evidence_only_invalid")
        require(
            type(evidence_source_offset) is int and evidence_source_offset >= 0,
            "evidence_source_offset_invalid",
        )
        require(
            not (evidence_offset or evidence_source_offset) or revision is not None,
            "evidence_revision_required",
        )
        revision = self._revision(owner, namespace, revision)
        strings(refs, "memory_refs")
        require(type(budget) is int and budget >= 0, "read_budget_invalid")
        snapshot = self._document_snapshot(owner, namespace, revision, file_version)
        visible = (
            self.documents.entries(snapshot)
            if snapshot
            else self.store.consolidated(owner, namespace, revision)
        )
        items = {item["id"]: item for item in visible}
        overview = (
            snapshot["files"].get("MEMORY.md", {}).get("overview", [])
            if snapshot
            else self.store.overview(owner, namespace, revision) or []
        )
        mapping = {item["ref"]: item["support_record_ids"] for item in overview if item.get("ref")}
        requested = list(dict.fromkeys(key for ref in refs for key in mapping.get(ref, [ref])))
        if file_version:
            require(set(requested) <= set(items), "memory_ref_unavailable")
        raw_ids = [key for key in requested if key not in items]
        records = {item["id"]: item for item in self.store.records(owner, namespace, revision)}
        require(set(raw_ids) <= set(records), "memory_ref_unavailable")
        consolidated = [items[key] for key in requested if key in items]
        evidence_ids = list(
            dict.fromkeys(
                raw_ids + [ref for item in consolidated for ref in item["support_memory_ids"]]
            )
        )
        evidence = self.store.raw_evidence(owner, namespace, evidence_ids, revision)
        page = evidence_page(
            consolidated,
            evidence,
            raw_ids,
            records,
            revision=revision,
            offset=evidence_offset,
            limit=evidence_limit,
            source_offset=evidence_source_offset,
            include_body=not (evidence_offset or evidence_source_offset or evidence_only),
            budget=budget,
            started_at=start,
        )
        if page["status"] != "ok" or not page["source_ids"]:
            return page
        # The page's sources were checked against committed raw supports at this revision.
        users = self.store.readable_sources(
            owner, namespace, revision, page["source_ids"], users_only=True
        )
        page = attach_user_sources(page, users, budget, start)
        metadata = self.store.source_metadata(owner, namespace, page["source_ids"])
        return attach_read_provenance(page, metadata, budget, start)

    def read_source(
        self,
        owner: str,
        namespace: str,
        source_ids: list[str],
        revision: int | None = None,
        offset: int = 0,
        limit: int = 12000,
        *,
        budget: int = 12288,
    ) -> dict:
        revision = self._revision(owner, namespace, revision)
        result = super().read_source(
            owner, namespace, source_ids, revision, offset, limit, budget=budget
        )
        if self.store.is_consolidated(owner, namespace) and result["status"] != BUDGET_BLOCKED:
            for source in result["sources"]:
                source["time"] = source["time"] or None
            size = character_count(result["sources"])
            result.update(required_characters=size, characters=size)
            if size > budget:
                result.update(sources=[], status=BUDGET_BLOCKED, characters=0)
        return result
