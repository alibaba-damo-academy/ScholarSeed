"""Extract a conversation once and independently publish each eligible memory library."""

from __future__ import annotations

import asyncio
from itertools import zip_longest

from service.memory.domain import attribution
from service.memory.domain.model import character_count, fingerprint, require, validate_extraction
from service.memory.persistence.scopes import GLOBAL_NAMESPACE
from service.memory.service.ranking import bm25_rank_queries
from service.platform.memory import MEMORY_GLOBAL_DIMENSIONS


def partition_snapshot(snapshot, records):
    messages = {message["id"]: message for message in snapshot["messages"]}
    partitions = {}
    for scope, personal in (("global", True), ("project", False)):
        sources = {}
        selected = []
        for record in records:
            if (record["dimension"] in MEMORY_GLOBAL_DIMENSIONS) != personal:
                continue
            for sid in record["source_ids"]:
                sources[sid] = messages[sid]
            selected.append(record)
        if selected:
            partitions[scope] = {
                "snapshot": {"id": snapshot["id"], "messages": list(sources.values())},
                "records": selected,
            }
    return partitions


def background_partition(service, owner, snapshot, checkpoint):
    """Keep matched raw evidence with the global assertion, independently of project retention."""
    direct = checkpoint.get("global", {}).get("records", [])
    candidates = checkpoint.get("project", {}).get("records", [])
    existing = service.store.consolidated(owner, GLOBAL_NAMESPACE)
    rankings = bm25_rank_queries(
        (entry["memory"] for entry in existing),
        (entry["memory"] for entry in candidates),
    )
    selected, seen = [], set()
    for hits in zip_longest(*rankings):
        for hit in hits:
            if hit is None or hit[0] in seen:
                continue
            seen.add(hit[0])
            candidate = candidates[hit[0]]
            if character_count([*selected, candidate]) <= service.config.maintenance_context_budget:
                selected.append(candidate)
    records = [*direct, *selected]
    source_ids = {sid for record in records for sid in record["source_ids"]}
    messages = [item for item in snapshot["messages"] if item["id"] in source_ids]
    # An evidence-free check still needs a batch receipt, but no invented conversation source.
    if not messages:
        messages = [
            {
                "id": "background-check",
                "role": "system",
                "text": "Check existing personal background; no new evidence.",
            }
        ]
    return {"snapshot": {"id": snapshot["id"], "messages": messages}, "records": records}


async def apply_partition(service, owner, namespace, checkpoint, chunk, publish):
    """Use the committed side as a receipt when the other side needs a retry."""
    generation = service.store.generation(owner, namespace)
    key = fingerprint(["scope-ingestion", checkpoint, generation])
    existing = service.store.split_batch(owner, namespace, key)
    if existing and existing["status"] == "committed":
        if publish:
            await service.publish_overview(owner, namespace)
        return {**existing, "replayed": True, "overview_published": publish, "overview_error": ""}
    if existing and existing["status"] == "ready":
        return await service.resume(owner, namespace, existing["id"], publish_overview=publish)
    if existing:
        # A rejected/failed attempt remains immutable for audit. Retry the same saved
        # projection rather than calling extraction again or overwriting its receipts.
        key += "." + str(existing["id"])
    return await service.ingest_records(
        owner,
        namespace,
        chunk["snapshot"],
        chunk["records"],
        key,
        publish_overview=publish,
    )


async def generate_scopes(service, owner, namespace, snapshot, publish, maintenance_scopes):
    require(
        bool(maintenance_scopes) and set(maintenance_scopes) <= {"global", "project"},
        "invalid_maintenance_scopes",
    )
    key = fingerprint([owner, namespace, snapshot, service.prompt_hash])
    async with service.scope_writers.setdefault((owner, namespace), asyncio.Lock()):
        checkpoint = service.store.scoped_extraction(owner, namespace, key)
        if checkpoint is None:
            receipts = service.store.extraction_results(owner, namespace, key)
            if len(receipts) == 1 and receipts[0].get("extraction_contract") == attribution.FORMAT:
                # The receipt can reach disk before a crash interrupts writing the partitions.
                # Its checkpoint binds both the exact snapshot and the extraction policy.
                sources = {item["id"] for item in snapshot["messages"]}
                records = validate_extraction(
                    receipts[0]["output"], sources, current_source_ids=sources
                )
            else:
                records = await service.extract_snapshot(owner, namespace, key, snapshot)
            checkpoint = partition_snapshot(snapshot, records)
            service.store.save_scoped_extraction(owner, namespace, key, checkpoint)

    async def generate_scope(label, target):
        lock = service.scope_writers.setdefault((owner, target), asyncio.Lock())
        async with lock:
            chunk = (
                background_partition(service, owner, snapshot, checkpoint)
                if label == "global"
                else checkpoint[label]
            )
            result = await apply_partition(service, owner, target, key, chunk, publish)
            require(result["status"] == "committed", "scoped_maintenance_incomplete")
            return result

    scopes = {
        label: target
        for label, target in (("global", GLOBAL_NAMESPACE), ("project", namespace))
        if label in maintenance_scopes
        and (label == "global" or (namespace != GLOBAL_NAMESPACE and label in checkpoint))
    }
    completed = await service._settled(
        [asyncio.create_task(generate_scope(label, target)) for label, target in scopes.items()]
    )
    # Preserve successful receipts and join both writers before reporting a failure.
    for result in completed:
        if isinstance(result, BaseException):
            raise result
    results = dict(zip(scopes, completed))
    primary = results.get("project", results.get("global", {}))
    errors = [
        result["overview_error"] for result in results.values() if result.get("overview_error")
    ]
    return {
        **primary,
        "status": "committed",
        "record_count": sum(len(checkpoint.get(label, {}).get("records", [])) for label in results),
        "revision": service.store.revision(owner, namespace),
        "scope_revisions": {label: result["revision"] for label, result in results.items()},
        "overview_published": publish and not errors,
        "overview_error": " / ".join(errors),
    }
