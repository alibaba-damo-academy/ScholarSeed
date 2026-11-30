"""Incremental consolidated memory with complete, bounded evidence accounting."""

from __future__ import annotations

import asyncio
from copy import deepcopy
from itertools import zip_longest

from service.memory.domain import attribution, overview
from service.memory.domain.consolidation import (
    MAX_CALLS,
    NEW_ENTRY_ID,
    draft_schema,
    snapshot_changes,
    validate_draft,
)
from service.memory.domain.model import (
    CANCELLED,
    COMMITTED,
    DIMENSIONS,
    OVERVIEW_SCHEMA,
    MemoryError,
    character_count,
    fingerprint,
    identity,
    keys,
    overview_supports,
    require,
    string,
    strings,
    validate_extraction,
)
from service.memory.domain.utils import compose_overview, overview_text_characters
from service.memory.service.engine import PROMPTS, MemoryService
from service.memory.service.generation import generate_scopes
from service.memory.service.identifiers import RequestIdentifiers
from service.memory.service.ranking import bm25_rank, bm25_rank_queries
from service.platform.memory import MEMORY_GLOBAL_DIMENSIONS, MEMORY_GLOBAL_NAMESPACE

OVERVIEW_GENERATION_POLICY = "model-generated-overview-qualitative-directory-v1"


def restored_supports(original, checked):
    return [
        {"id": item["id"], "support_memory_ids": added}
        for prior, item in zip(original, checked)
        if (
            added := [
                ref for ref in item["support_memory_ids"] if ref not in prior["support_memory_ids"]
            ]
        )
    ]


class ConsolidatedMemoryService(MemoryService):
    """Keep raw extraction immutable; maintain a separate revisioned reading layer."""

    def __init__(self, store, model=None, config=None) -> None:
        super().__init__(store, model, config)
        self.maintenance_prompt = (PROMPTS / "consolidation.txt").read_text(encoding="utf-8")
        self.background_prompt = (PROMPTS / "background.txt").read_text(encoding="utf-8")
        common_overview = (PROMPTS / "summary.txt").read_text(encoding="utf-8")
        self.overview_prompts = {
            scope: common_overview
            + "\n"
            + (PROMPTS / f"summary_{scope}.txt").read_text(encoding="utf-8")
            for scope in ("global", "project")
        }
        self.prompt_hash = fingerprint(
            (
                attribution.FORMAT,
                attribution.PROJECTION,
                attribution.SCHEMA,
                attribution.CONTEXT_POLICY,
                sorted(MEMORY_GLOBAL_DIMENSIONS),
                {attribution.BRANCH: self.extraction_prompt},
                self.maintenance_prompt,
                self.background_prompt,
                self.definitions,
            )
        )

    @property
    def overview_policy_hash(self) -> str:
        """Identify overview-only inputs without invalidating extracted evidence."""
        return fingerprint(
            {
                "policy": OVERVIEW_GENERATION_POLICY,
                "prompts": self.overview_prompts,
                "schema": overview.policy(),
                "reference_schema": OVERVIEW_SCHEMA,
                "contract": overview.CONTRACT,
                "projection": overview.PROJECTION,
                "target": self.config.overview_target,
                "budget": self.config.overview_budget,
                "input_budget": self.config.summary_input_budget,
                "max_compressions": self.config.max_overview_compressions,
            }
        )

    def _writable(self, owner: str, namespace: str) -> None:
        revision = self.store.revision(owner, namespace)
        require(
            revision == 0 or self.store.has_consolidation(owner, namespace, revision),
            "legacy_memory_library_read_only",
        )

    async def ingest(
        self,
        owner,
        namespace,
        snapshot,
        *,
        publish_overview=True,
        maintenance_scopes=("global", "project"),
    ):
        result = await generate_scopes(
            self, owner, namespace, snapshot, publish_overview, maintenance_scopes
        )
        if publish_overview and not result.get("overview_error"):
            for label in maintenance_scopes:
                target = MEMORY_GLOBAL_NAMESPACE if label == "global" else namespace
                self.documents.synchronize(owner, target)
        return result

    async def reflect(self, owner, namespace, day):
        """Reconsider the current consolidated content without inventing user evidence."""
        async with self.scope_writers.setdefault((owner, namespace), asyncio.Lock()):
            self.documents.synchronize(owner, namespace)
            if not self.store.consolidated(owner, namespace):
                return {"status": "committed", "overview_error": ""}
            snapshot = {
                "id": "reflection_" + day,
                "messages": [
                    {
                        "id": "reflection",
                        "role": "system",
                        "text": "Daily memory consolidation: " + day,
                    }
                ],
            }
            key = "reflection:" + day
            previous = self.store.split_batch(owner, namespace, key)
            if previous and previous["status"] == CANCELLED:
                key += "." + previous["id"]
            elif previous:
                key = previous["idempotency_key"]
            batch, fresh = self.store.begin(
                owner, namespace, snapshot, self.prompt_hash, key, extracting=True
            )
            if not fresh:
                if batch["status"] == COMMITTED:
                    await self.publish_overview(owner, namespace, batch_id=batch["id"])
                return batch
            try:
                self.store.stage(batch, [])
                return await self._maintain(batch, [], publish_overview=True, reflect=True)
            except BaseException as exc:
                self.store.fail(
                    batch,
                    type(exc).__name__ + ":" + str(exc),
                    cancelled=isinstance(exc, asyncio.CancelledError),
                )
                raise

    async def extract_snapshot(self, owner, namespace, batch_id, snapshot):
        source_view = snapshot["messages"]
        payload = attribution.payload_for(source_view, snapshot.get("new_message_ids"))
        current = {message["id"] for message in source_view}
        if not any(message["role"] in ("user", "assistant") for message in source_view):
            return []
        output = await self._call(
            owner,
            namespace,
            batch_id,
            "extraction",
            self.extraction_prompt,
            payload,
            attribution.schema_for(source_view),
            extraction_branch=attribution.BRANCH,
            extraction_source_view=source_view,
        )
        return validate_extraction(output, current, current_source_ids=current)

    async def ingest_records(
        self,
        owner,
        namespace,
        snapshot,
        memories,
        idempotency_key="",
        *,
        publish_overview=True,
    ) -> dict:
        self._writable(owner, namespace)
        checked = validate_extraction(
            {"memories": memories}, {x["id"] for x in snapshot["messages"]}
        )
        import_hash = fingerprint((self.prompt_hash, checked, "consolidated-record-import"))
        batch, fresh = self.store.begin(
            owner, namespace, snapshot, import_hash, idempotency_key, extracting=True
        )
        if not fresh:
            return {**batch, "replayed": True}
        try:
            records = self.store.stage(batch, checked)
            return await self._maintain(batch, records, publish_overview=publish_overview)
        except BaseException as exc:
            self.store.fail(
                batch,
                type(exc).__name__ + ":" + str(exc),
                cancelled=isinstance(exc, asyncio.CancelledError),
            )
            raise

    def _draft_input(
        self, dimension, new, existing, raw, context_entries=()
    ) -> tuple[dict, dict, list]:
        support = {rid for item in existing for rid in item["support_memory_ids"]}
        evidence = {x["id"]: x for x in new}
        evidence.update({rid: raw[rid] for rid in support})
        readonly = list(context_entries)
        require(
            all(
                item["dimension"] in DIMENSIONS and item["dimension"] != dimension
                for item in readonly
            ),
            "consolidation_context_dimension",
        )
        context_support = {ref for item in readonly for ref in item["support_memory_ids"]}
        require(context_support <= raw.keys(), "consolidation_unknown_context_support")

        def model_evidence(item):
            # source_times already pairs every source ID with its time (or null).
            return {key: item[key] for key in ("id", "dimension", "memory", "source_times")}

        payload = {
            "dimension": dimension,
            "dimension_definitions": self.definitions,
            "new_memories": [model_evidence(item) for item in new],
            "context_entries": readonly,
            "existing_memories": existing,
            "supporting_memories": [model_evidence(raw[rid]) for rid in sorted(support)],
        }
        background = dimension in MEMORY_GLOBAL_DIMENSIONS
        if background:
            payload.pop("context_entries")
            payload["related_new_memories"] = [
                model_evidence(raw[ref]) for ref in sorted(context_support)
            ]
        return (
            payload,
            draft_schema(
                dimension,
                sorted(evidence.keys() | context_support),
                [item["id"] for item in existing],
                require_items=bool(evidence),
                allow_new=not background or bool(new),
            ),
            list(evidence.values()),
        )

    def _maintenance_prompt(self, dimension):
        return (
            self.background_prompt
            if dimension in MEMORY_GLOBAL_DIMENSIONS
            else self.maintenance_prompt
        )

    def _draft_characters(self, request: tuple) -> int:
        payload, schema, _ = request
        identifiers = RequestIdentifiers("maintenance", payload, schema)
        return character_count(
            {
                "system": self._maintenance_prompt(payload["dimension"]),
                "payload": identifiers.payload,
                "schema": identifiers.schema,
            }
        )

    def _fits_draft(self, request: tuple) -> bool:
        return self._draft_characters(request) <= self.config.maintenance_input_budget

    def _select_context_entries(self, revision, dimension, new, existing, raw, before):
        """Interleave per-memory BM25 matches from the fixed, read-only prior revision."""
        budget = self.config.maintenance_context_budget
        require(type(budget) is int and budget >= 0, "consolidation_context_budget")
        candidates = [item for item in before if item["dimension"] != dimension]
        rankings = (
            bm25_rank_queries(
                (item["memory"] for item in new),
                (item["memory"] for item in candidates),
            )
            if budget and candidates
            else []
        )
        selected = []
        if any(rankings):
            baseline = self._draft_characters(self._draft_input(dimension, new, [], raw))
            # Reserve the largest indivisible target entry and its supporting evidence.
            required_peak = max(
                (
                    self._draft_characters(self._draft_input(dimension, new, [item], raw))
                    for item in existing
                ),
                default=baseline,
            )
            seen = set()
            selected_characters = character_count([])
            for round_hits in zip_longest(*rankings):
                for hit in round_hits:
                    if hit is None or hit[0] in seen:
                        continue
                    index = hit[0]
                    seen.add(index)
                    trial = [*selected, candidates[index]]
                    request = self._draft_input(dimension, new, [], raw, trial)
                    identifiers = RequestIdentifiers("maintenance", request[0], request[1])
                    trial_characters = character_count(identifiers.payload["context_entries"])
                    if trial_characters > budget:
                        continue
                    extra = self._draft_characters(request) - baseline
                    if required_peak + extra <= self.config.maintenance_input_budget:
                        selected = trial
                        selected_characters = trial_characters
        selected_ids = {item["id"] for item in selected}
        return selected, {
            "base_revision": str(revision),
            "method": "bm25",
            "selected_ids": [item["id"] for item in selected],
            "omitted_ids": [item["id"] for item in candidates if item["id"] not in selected_ids],
            "characters": selected_characters if selected else 0,
            "character_budget": budget,
        }

    @staticmethod
    def _draft_ids(items: list[dict]) -> list[dict]:
        result = []
        for item in items:
            item = deepcopy(item)
            if item["id"] == NEW_ENTRY_ID:
                item["id"] = identity(
                    "draft",
                    item["dimension"],
                    item["memory"],
                    sorted(item["support_memory_ids"]),
                )
            result.append(item)
        require(
            len({item["id"] for item in result}) == len(result),
            "consolidation_duplicate_id",
        )
        return result

    def _dimension_plan(self, dimension, new, existing, raw, context_entries=()) -> list:
        ranked = bm25_rank(
            " ".join(x["memory"] for x in new),
            (x["memory"] for x in existing),
        )
        order = [i for i, _ in ranked]
        ranked_indices = set(order)
        order.extend(i for i in range(len(existing)) if i not in ranked_indices)
        ordered = [existing[i] for i in order]
        require(
            self._fits_draft(self._draft_input(dimension, new, [], raw, context_entries)),
            "consolidation_new_input_too_large",
        )
        partitions, current = [], []
        for item in ordered:
            request = self._draft_input(
                dimension,
                new,
                current + [item],
                raw,
                context_entries,
            )
            if current and not self._fits_draft(request):
                partitions.append(current)
                current = []
            require(
                self._fits_draft(self._draft_input(dimension, new, [item], raw, context_entries)),
                "consolidation_entry_too_large",
            )
            current.append(item)
        if current or not partitions:
            partitions.append(current)
        return partitions

    def _parallel_plan(self, batch, new, before, raw) -> dict | None:
        maximum = min(MAX_CALLS, self.config.max_plan_calls * self.config.max_maintenance_segments)
        plans, reserved = {}, 0
        for dimension in DIMENSIONS:
            incoming = [raw[item["id"]] for item in new if item["dimension"] == dimension]
            existing = [item for item in before if item["dimension"] == dimension]
            if not incoming:
                continue
            try:
                context_entries, selection = self._select_context_entries(
                    batch["base_revision"],
                    dimension,
                    incoming,
                    existing,
                    raw,
                    before,
                )
                partitions = self._dimension_plan(
                    dimension, incoming, existing, raw, context_entries
                )
            except MemoryError:
                # Preserve the serial error/call boundary for inputs that cannot be planned.
                return None
            reserved += len(partitions) + (len(partitions) > 1)
            if reserved > maximum:
                # A possible reconciliation may not be needed. Keep the original
                # actual-call budget behavior instead of rejecting on this upper bound.
                return None
            plans[dimension] = (
                incoming,
                existing,
                context_entries,
                selection,
                partitions,
            )
        return plans

    async def _dimension(
        self,
        batch,
        dimension,
        new,
        existing,
        raw,
        coverage,
        *,
        context_entries=(),
        context_entry_selection=None,
        plan=None,
    ) -> list[dict]:
        partitions = (
            plan
            if plan is not None
            else self._dimension_plan(dimension, new, existing, raw, context_entries)
        )
        maximum = min(MAX_CALLS, self.config.max_plan_calls * self.config.max_maintenance_segments)
        require(
            coverage["model_calls"] + len(partitions) + (len(partitions) > 1) <= maximum,
            "consolidation_call_budget_exceeded",
        )

        async def draft(entries, new_input):
            payload, schema, evidence = self._draft_input(
                dimension, new_input, entries, raw, context_entries
            )
            require(
                self._fits_draft((payload, schema, evidence)),
                "consolidation_reconciliation_too_large",
            )
            coverage["model_calls"] += 1
            output = await self._call(
                batch["owner"],
                batch["namespace"],
                batch["id"],
                "maintenance",
                self._maintenance_prompt(dimension),
                payload,
                schema,
            )
            validated = validate_draft(
                output,
                dimension,
                entries,
                evidence,
                list(context_entries),
            )
            if dimension in MEMORY_GLOBAL_DIMENSIONS and not new_input:
                require(
                    all(item["id"] != NEW_ENTRY_ID for item in validated),
                    "background_new_entry_without_evidence",
                )
            restored = restored_supports(output["items"], validated)
            if restored:
                coverage.setdefault("restored_support_ids", []).extend(restored)
            return self._draft_ids(validated)

        checked, results = [], []
        for partition in partitions:
            results.append(await draft(partition, new))
            checked.extend(item["id"] for item in partition)
        require(
            set(checked) == {x["id"] for x in existing} and len(checked) == len(existing),
            "consolidation_coverage_incomplete",
        )
        coverage["dimensions"].append(
            {
                "dimension": dimension,
                "new_memory_ids": [x["id"] for x in new],
                "context_entry_selection": context_entry_selection,
                "checked_existing_ids": checked,
                "partitions": len(partitions),
            }
        )
        if len(partitions) == 1:
            return results[0]
        # Unchanged entries stay outside final synthesis. All affected drafts are
        # reconciled together so repeated new candidates are not published once per shard.
        before = {x["id"]: x for x in existing}
        unchanged, affected = {}, {}
        for items in results:
            for item in items:
                if before.get(item["id"]) == item:
                    unchanged[item["id"]] = item
                else:
                    affected[item["id"]] = item
        merged = await draft(list(affected.values()), []) if affected else []
        return list(unchanged.values()) + merged

    async def _maintain(
        self, batch: dict, new: list[dict], *, publish_overview: bool, reflect=False
    ) -> dict:
        owner, namespace = batch["owner"], batch["namespace"]
        batch = self.store.claim_writer(owner, namespace, batch["id"])
        self._writable(owner, namespace)
        before = self.store.consolidated(owner, namespace, batch["base_revision"])
        support = {rid for item in before for rid in item["support_memory_ids"]}
        support.update(item["id"] for item in new)
        evidence = self.store.raw_evidence(
            owner,
            namespace,
            sorted(support),
            revision=batch["base_revision"],
            batch_id=batch["id"],
        )
        raw = {item["id"]: item for item in evidence}
        coverage = {"complete": False, "dimensions": [], "model_calls": 0}
        background = namespace == MEMORY_GLOBAL_NAMESPACE
        plans = None if reflect or background else self._parallel_plan(batch, new, before, raw)
        if background:
            dimension = next(iter(MEMORY_GLOBAL_DIMENSIONS))
            incoming = [raw[item["id"]] for item in new if item["dimension"] == dimension]
            related = [raw[item["id"]] for item in new if item["dimension"] != dimension]
            context = [{**item, "support_memory_ids": [item["id"]]} for item in related]
            items = await self._dimension(
                batch,
                dimension,
                incoming,
                before,
                raw,
                coverage,
                context_entries=context,
                context_entry_selection={
                    "method": "bm25",
                    "selected_ids": [item["id"] for item in related],
                },
            )
            optional = {item["id"] for item in related}
        elif plans is None:
            items = []
            for dimension in DIMENSIONS:
                incoming = [raw[item["id"]] for item in new if item["dimension"] == dimension]
                existing = [item for item in before if item["dimension"] == dimension]
                if incoming or (
                    reflect
                    and existing
                    and (
                        (dimension in MEMORY_GLOBAL_DIMENSIONS)
                        == (namespace == MEMORY_GLOBAL_NAMESPACE)
                    )
                ):
                    context_entries, selection = self._select_context_entries(
                        batch["base_revision"],
                        dimension,
                        incoming,
                        existing,
                        raw,
                        before,
                    )
                    items.extend(
                        await self._dimension(
                            batch,
                            dimension,
                            incoming,
                            existing,
                            raw,
                            coverage,
                            context_entries=context_entries,
                            context_entry_selection=selection,
                        )
                    )
                else:
                    items.extend(existing)
        else:

            async def maintain_dimension(dimension, planned):
                incoming, existing, context_entries, selection, partitions = planned
                local = {"dimensions": [], "model_calls": 0}
                maintained = await self._dimension(
                    batch,
                    dimension,
                    incoming,
                    existing,
                    raw,
                    local,
                    context_entries=context_entries,
                    context_entry_selection=selection,
                    plan=partitions,
                )
                return maintained, local

            results = await self._settled(
                [
                    asyncio.create_task(maintain_dimension(dimension, planned))
                    for dimension, planned in plans.items()
                ]
            )
            # Wait for every call receipt, then report the first error in dimension order.
            for result in results:
                if isinstance(result, BaseException):
                    raise result
            completed = dict(zip(plans, results))
            items = []
            for dimension in DIMENSIONS:
                if dimension in completed:
                    maintained, local = completed[dimension]
                    items.extend(maintained)
                    coverage["dimensions"].extend(local["dimensions"])
                    coverage["model_calls"] += local["model_calls"]
                    if local.get("restored_support_ids"):
                        coverage.setdefault("restored_support_ids", []).extend(
                            local["restored_support_ids"]
                        )
                else:
                    items.extend(item for item in before if item["dimension"] == dimension)
        old_ids = {item["id"] for item in before}
        for item in items:
            if item["id"] not in old_ids:
                item["id"] = identity("con", batch["id"], item["id"])
        require(len({x["id"] for x in items}) == len(items), "consolidation_duplicate_id")
        used = {rid for x in items for rid in x["support_memory_ids"]}
        required = support - (optional if background else set())
        require(required <= used <= support, "consolidation_coverage_incomplete")
        coverage["complete"] = True
        changes = snapshot_changes(before, items, coverage)
        revision = self.store.commit_consolidation(batch, items, changes)
        error = ""
        if publish_overview:
            try:
                await self.publish_overview(owner, namespace, revision, batch_id=batch["id"])
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                error = type(exc).__name__ + ":" + str(exc)
        return {
            **self.store.batch(owner, namespace, batch["id"]),
            "record_count": len(new),
            "consolidated_count": len(items),
            "coverage": coverage,
            "changes": changes,
            "overview_error": error,
            "overview_published": self.store.overview(owner, namespace, revision) is not None,
        }

    async def resume(self, owner, namespace, batch_id, *, publish_overview=True) -> dict:
        self._writable(owner, namespace)
        batch = self.store.batch(owner, namespace, batch_id)
        require(batch["status"] == "ready", "consolidation_batch_not_ready")
        records = [
            item
            for item in self.store.records(owner, namespace, batch_id=batch_id)
            if item["batch_id"] == batch_id
        ]
        try:
            return await self._maintain(batch, records, publish_overview=publish_overview)
        except BaseException as exc:
            self.store.fail(
                batch,
                type(exc).__name__ + ":" + str(exc),
                cancelled=isinstance(exc, asyncio.CancelledError),
            )
            raise

    def list_batches(self, owner: str, namespace: str) -> list[dict]:
        batches = super().list_batches(owner, namespace)
        for batch in batches:
            changes = self.store.consolidation_changes(owner, namespace, batch["id"])
            if changes is not None:
                batch["changes"] = changes
                batch["coverage"] = changes["coverage"]
        return batches

    @staticmethod
    def _summary_items(output, revision, entries):
        keys(output, {"store_revision", "items"}, "summary_output")
        require(str(output["store_revision"]) == str(revision), "summary_revision")
        require(isinstance(output["items"], list), "summary_items")
        records = {x["id"]: x for x in entries}
        record_dimensions = {key: item["dimension"] for key, item in records.items()}
        for item in output["items"]:
            keys(item, {"dimension", "text", "support_record_ids"}, "summary_item")
            string(item["text"], "summary_text")
            refs = strings(item["support_record_ids"], "summary_support")
            require(set(refs) <= set(records), "summary_unknown_support")
            require(
                overview_supports(item["dimension"], refs, record_dimensions),
                "summary_dimension",
            )
        return output["items"]

    def snapshot(self, owner, namespace, revision=None) -> dict:
        snapshot = super().snapshot(owner, namespace, revision)
        display = compose_overview(
            snapshot["revision"], snapshot["overview"], self.config.overview_budget
        )
        return {
            **snapshot,
            "overview_display": display,
            "display_characters": overview_text_characters(display["items"]),
        }

    def _overview_fits(self, items) -> bool:
        return overview_text_characters(items) <= self.config.overview_budget

    async def publish_overview(self, owner, namespace, revision=None, *, batch_id="") -> dict:
        self._writable(owner, namespace)
        revision = self.store.revision(owner, namespace) if revision is None else revision
        entries = [
            {key: item[key] for key in ("id", "dimension", "memory")}
            for item in self.store.consolidated(owner, namespace, revision)
        ]
        record_texts = {entry["id"]: entry["memory"] for entry in entries}
        existing_overview = self.store.overview(owner, namespace, revision)
        if not entries:
            if existing_overview is None:
                self.store.save_overview(owner, namespace, revision, [])
            return self.snapshot(owner, namespace, revision)
        update_times = self.store.consolidated_update_times(owner, namespace, revision)
        generation_key = fingerprint(
            {
                "policy": self.overview_policy_hash,
                "entries": sorted(entries, key=lambda item: item["id"]),
                "record_update_times": update_times,
            }
        )
        if existing_overview is not None and self.store.overview_generated(
            owner, namespace, revision, generation_key
        ):
            return self.snapshot(owner, namespace, revision)
        require(
            revision == self.store.revision(owner, namespace),
            "overview_revision_changed",
        )
        if revision > 1 and self.store.has_consolidation(owner, namespace, revision - 1):
            old_overview = self.store.overview(owner, namespace, revision - 1)
            if (
                old_overview is not None
                and self.store.overview_generated(owner, namespace, revision - 1, generation_key)
                and self._overview_fits(old_overview)
            ):
                self._summary_items(
                    {
                        "store_revision": str(revision),
                        "items": [
                            {key: item[key] for key in ("dimension", "text", "support_record_ids")}
                            for item in old_overview
                        ],
                    },
                    revision,
                    entries,
                )
                self.store.save_overview(
                    owner,
                    namespace,
                    revision,
                    old_overview,
                    generation_key=generation_key,
                )
                return self.snapshot(owner, namespace, revision)

        scope = "global" if namespace == MEMORY_GLOBAL_NAMESPACE else "project"
        prompt = self.overview_prompts[scope]

        def request(partition, candidates=False, current_characters=None):
            refs = {x["id"]: x["dimension"] for x in entries}
            if candidates:
                refs = {rid: refs[rid] for rid in overview.reference_order(partition)}
            else:
                refs = {x["id"]: x["dimension"] for x in partition}
            schema = overview.schema(revision, refs)
            payload = {
                "store_revision": str(revision),
                "record_update_times": {rid: update_times[rid] for rid in refs},
                "display_target_characters": min(
                    self.config.overview_target, self.config.overview_budget
                ),
            }
            if candidates:
                payload.update(overview.candidate_payload(partition))
            else:
                payload["entries"] = partition
            if current_characters is not None:
                payload["current_display_characters"] = current_characters
            return payload, schema, refs

        def fits(partition, candidates=False, current_characters=None):
            payload, schema, refs = request(partition, candidates, current_characters)
            identifiers = RequestIdentifiers("overview", payload, schema)
            return (
                character_count(
                    {
                        "system": prompt,
                        "payload": identifiers.payload,
                        "schema": identifiers.schema,
                    }
                )
                <= self.config.summary_input_budget
            )

        partitions, current = [], []
        for item in entries:
            if current and not fits(current + [item]):
                partitions.append(current)
                current = []
            require(fits([item]), "summary_entry_too_large")
            current.append(item)
        if current:
            partitions.append(current)
        require(
            len(partitions) + (len(partitions) > 1) + self.config.max_overview_compressions
            <= MAX_CALLS,
            "summary_call_budget_exceeded",
        )

        async def summarize(partition, candidates=False, current_characters=None):
            require(
                fits(partition, candidates, current_characters),
                "summary_candidates_too_large",
            )
            payload, schema, refs = request(partition, candidates, current_characters)
            output = await self._call(
                owner,
                namespace,
                batch_id,
                "overview",
                prompt,
                payload,
                schema,
                overview_dimensions=refs,
                overview_texts={rid: record_texts[rid] for rid in refs},
            )
            supplied_ids = (
                overview.references(partition) if candidates else {item["id"] for item in partition}
            )
            # Both canonical validation and candidate slots refer only to this call's
            # original entry set. Candidate primary dimensions never redefine sources.
            self._summary_items(
                overview.project(output, revision, refs, {rid: record_texts[rid] for rid in refs}),
                revision,
                [item for item in entries if item["id"] in supplied_ids],
            )
            return output

        documents = []
        for partition in partitions:
            documents.append(await summarize(partition))
        candidates = overview.combine(
            documents,
            revision,
            {item["id"]: item["dimension"] for item in entries},
            record_texts,
        )
        if len(partitions) > 1 and overview.has_content(candidates):
            candidates = await summarize(candidates, True)

        def render(document):
            projected = overview.project_for_publication(
                document,
                revision,
                {entry["id"]: entry["dimension"] for entry in entries},
                record_texts,
            )
            return [{**item, "ref": "m" + str(i + 1)} for i, item in enumerate(projected["items"])]

        rendered = render(candidates)
        for _ in range(self.config.max_overview_compressions):
            if self._overview_fits(rendered):
                break
            candidates = await summarize(candidates, True, overview_text_characters(rendered))
            rendered = render(candidates)
        require(self._overview_fits(rendered), "summary_too_large")
        self.store.save_overview(
            owner, namespace, revision, rendered, generation_key=generation_key
        )
        return self.snapshot(owner, namespace, revision)
