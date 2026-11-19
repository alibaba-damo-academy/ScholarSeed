"""Shared model receipts, snapshots and source reads for consolidated memory."""

from __future__ import annotations

import asyncio
import time
from contextlib import contextmanager
from contextvars import ContextVar
from copy import deepcopy
from hashlib import sha256
from pathlib import Path
from typing import Any

from service.memory.domain import attribution, overview
from service.memory.domain.model import (
    BUDGET_BLOCKED,
    COUNTING,
    JSONModel,
    MemoryConfig,
    character_count,
    fingerprint,
    require,
    strings,
)
from service.memory.persistence.store import GENERATION_JOB_KEY, MemoryStore
from service.memory.service.documents import MemoryDocuments
from service.memory.service.identifiers import MAPPED_PURPOSES, RequestIdentifiers

PROMPTS = Path(__file__).parent.parent / "prompts"


class MemoryService:
    def __init__(
        self,
        store: MemoryStore,
        model: JSONModel | None = None,
        config: MemoryConfig | None = None,
    ) -> None:
        self.store, self.model, self.config = store, model, config or MemoryConfig()
        self.documents = MemoryDocuments(store)
        self.scope_writers = {}
        self.extraction_prompt = (PROMPTS / "singlepassuser.txt").read_text(encoding="utf-8")
        self.definitions = (PROMPTS / "dimensions.txt").read_text(encoding="utf-8")
        self._generation_job: ContextVar[str | None] = ContextVar(GENERATION_JOB_KEY, default=None)

    @contextmanager
    def tracking_generation(self, job_id: str):
        """Propagate receipt ownership to child tasks without modifying model input."""
        token = self._generation_job.set(job_id)
        try:
            yield
        finally:
            self._generation_job.reset(token)

    def list_batches(self, owner: str, namespace: str) -> list[dict]:
        return self.store.batches(owner, namespace)

    def status(self, owner: str, namespace: str) -> dict:
        revision = self.store.revision(owner, namespace)
        return {
            "owner": owner,
            "namespace": namespace,
            "revision": revision,
            "records": len(self.store.records(owner, namespace, revision)),
            "batches": self.list_batches(owner, namespace),
            "overview_published": self.store.overview(owner, namespace, revision) is not None,
        }

    async def _call(
        self,
        owner: str,
        namespace: str,
        batch_id: str,
        purpose: str,
        system: str,
        payload: dict,
        schema: dict,
        *,
        call_id: str = "",
        extraction_branch: str = "",
        extraction_source_view: list[dict] | None = None,
        overview_dimensions: dict[str, str] | None = None,
        overview_texts: dict[str, str] | None = None,
    ) -> dict:
        require(self.model is not None, "memory_model_not_configured")
        request = {"system": system, "payload": payload, "schema": schema}
        if extraction_branch:
            contract = attribution
            require(
                purpose == "extraction" and extraction_branch == contract.BRANCH,
                "attribution_branch_unknown",
            )
            require(isinstance(extraction_source_view, list), "attribution_source_view_required")
            request["extraction_branch"] = extraction_branch
            request["extraction_source_view"] = deepcopy(extraction_source_view)
        if overview_dimensions is not None:
            require(purpose == "overview" and not extraction_branch, "overview_call_purpose")
            require(
                schema == overview.schema(payload["store_revision"], overview_dimensions),
                "overview_call_schema",
            )
            overview.validate_scope(payload, overview_dimensions, overview_texts)
            request["overview_contract"] = overview.CONTRACT
            request["overview_record_dimensions"] = deepcopy(overview_dimensions)
            request["overview_record_texts"] = deepcopy(overview_texts)
        start = time.monotonic()
        call_id = call_id or self.store.start_call(
            owner,
            namespace,
            batch_id,
            purpose,
            request,
            generation_job_id=self._generation_job.get(),
        )
        result = None
        try:
            identifiers = None
            wire_payload, wire_schema = payload, schema
            if extraction_branch:
                wire, reverse = contract.alias_request(request)
                wire_payload, wire_schema = wire["payload"], wire["schema"]
            elif purpose in MAPPED_PURPOSES:
                identifiers = RequestIdentifiers(purpose, payload, schema)
                wire_payload, wire_schema = identifiers.payload, identifiers.schema
            result = await self.model.complete(
                system,
                wire_payload,
                wire_schema,
                purpose,
            )
            require(
                isinstance(result, dict) and isinstance(result.get("output"), dict),
                "model_result_schema",
            )
            if extraction_branch:
                result = {
                    **result,
                    "provider_output": result["output"],
                    "request_id_map": reverse,
                    "extraction_contract": contract.FORMAT,
                    "extraction_branch": extraction_branch,
                    "extraction_projection": contract.PROJECTION,
                    "extraction_input_hash": fingerprint({"contract": contract.FORMAT, **request}),
                }
                canonical_output = contract.restore(
                    extraction_branch, result["provider_output"], reverse
                )
                result["structured_output"] = canonical_output
                projected, diagnostics = contract.project_request(
                    extraction_branch, canonical_output, payload, schema, extraction_source_view
                )
                result["projection_diagnostics"] = diagnostics
                result["output"] = projected
            elif identifiers is not None:
                result = {
                    **result,
                    "provider_output": result["output"],
                    "request_id_map": identifiers.reverse,
                }
                if overview_dimensions is not None:
                    result["overview_contract"] = overview.CONTRACT
                    result["overview_projection"] = overview.PROJECTION
                    result["overview_input_hash"] = fingerprint(request)
                    # Validate before alias restoration so reference deduplication cannot
                    # turn malformed new-contract output into a successful receipt.
                    wire_dimensions = {
                        identifiers.forward[rid]: dimension
                        for rid, dimension in overview_dimensions.items()
                    }
                    overview.validate(
                        result["provider_output"],
                        payload["store_revision"],
                        wire_dimensions,
                        {identifiers.forward[rid]: text for rid, text in overview_texts.items()},
                    )
                canonical_output = identifiers.restore(result["provider_output"])
                if overview_dimensions is not None:
                    result["structured_output"] = canonical_output
                    result["output"] = overview.project(
                        canonical_output,
                        payload["store_revision"],
                        overview_dimensions,
                        overview_texts,
                    )
                else:
                    result["output"] = canonical_output
        except BaseException as exc:
            self.store.finish_call(
                call_id,
                getattr(
                    exc,
                    "receipt",
                    (
                        result
                        if isinstance(result, dict)
                        else {
                            "elapsed_seconds": time.monotonic() - start,
                            "usage": None,
                        }
                    ),
                ),
                type(exc).__name__,
            )
            raise
        self.store.finish_call(call_id, result)
        # The directory pipeline retains slots for synthesis/compression. Receipts
        # always expose the canonical three-field projection in result.output.
        return result["structured_output"] if overview_dimensions is not None else result["output"]

    @staticmethod
    async def _settled(tasks: list[asyncio.Task]) -> list[Any]:
        """Do not release the parent job until every child has saved its receipt."""
        group = asyncio.gather(*tasks, return_exceptions=True)
        try:
            return await asyncio.shield(group)
        except BaseException:
            for task in tasks:
                if not task.done():
                    task.cancel()
            while not group.done():
                try:
                    await asyncio.shield(group)
                except asyncio.CancelledError:
                    continue
            group.result()
            raise

    def interrupt_batch(self, owner: str, namespace: str, batch_id: str) -> dict:
        """Record an explicitly interrupted writer; caller owns actual cancellation."""
        batch = self.store.batch(owner, namespace, batch_id)
        self.store.fail(
            batch,
            "explicit_interrupt; in-flight provider usage may remain unknown",
            cancelled=True,
        )
        return self.store.batch(owner, namespace, batch_id)

    def snapshot(self, owner: str, namespace: str, revision: int | None = None) -> dict:
        current = self.store.revision(owner, namespace)
        revision = current if revision is None else revision
        require(
            isinstance(revision, int) and 0 <= revision <= current,
            "revision_unavailable",
        )
        overview = self.store.overview(owner, namespace, revision)
        return {
            "owner": owner,
            "namespace": namespace,
            "revision": revision,
            "current_revision": current,
            "overview": overview or [],
            "overview_available": overview is not None,
            "characters": character_count(overview or []),
            "counting": COUNTING,
        }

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
        start = time.monotonic()
        strings(source_ids, "source_ids")
        require(
            isinstance(offset, int)
            and offset >= 0
            and isinstance(limit, int)
            and 0 < limit <= self.config.source_limit,
            "source_range_invalid",
        )
        revision = self.store.revision(owner, namespace) if revision is None else revision
        sources = self.store.readable_sources(owner, namespace, revision, source_ids)
        require(set(source_ids) <= sources.keys(), "source_unavailable")
        items = []
        for key in source_ids:
            item = sources[key]
            text = item["text"]
            require(offset <= len(text), "source_offset_invalid")
            end = min(len(text), offset + limit)
            part = {
                "id": key,
                "role": item["role"],
                "text": text[offset:end],
                "time": item["time"],
                "start": offset,
                "end": end,
                "total_characters": len(text),
                "next_offset": end if end < len(text) else None,
                "sha256": sha256(text.encode("utf-8")).hexdigest(),
            }
            items.append(part)
        needed = character_count(items)
        blocked = needed > budget
        return {
            "revision": revision,
            "sources": [] if blocked else items,
            "status": BUDGET_BLOCKED if blocked else "ok",
            "required_characters": needed,
            "characters": 0 if blocked else needed,
            "counting": COUNTING,
            "elapsed_ms": (time.monotonic() - start) * 1000,
        }
