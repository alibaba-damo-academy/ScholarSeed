"""Extract a conversation once and independently publish each eligible memory library."""

from __future__ import annotations

import asyncio

from service.memory.domain import attribution
from service.memory.domain.model import fingerprint, require, validate_extraction
from service.memory.persistence.scopes import GLOBAL_NAMESPACE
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
    results = {}
    for label, target in (("global", GLOBAL_NAMESPACE), ("project", namespace)):
        if label == "project" and namespace == GLOBAL_NAMESPACE:
            continue
        if label not in maintenance_scopes or label not in checkpoint:
            continue
        lock = service.scope_writers.setdefault((owner, target), asyncio.Lock())
        async with lock:
            result = await apply_partition(service, owner, target, key, checkpoint[label], publish)
            results[label] = result
            require(result["status"] == "committed", "scoped_maintenance_incomplete")
    primary = results.get("project", results.get("global", {}))
    errors = [
        result["overview_error"] for result in results.values() if result.get("overview_error")
    ]
    return {
        **primary,
        "status": "committed",
        "record_count": sum(len(checkpoint[label]["records"]) for label in results),
        "revision": service.store.revision(owner, namespace),
        "scope_revisions": {label: result["revision"] for label, result in results.items()},
        "overview_published": publish and not errors,
        "overview_error": " / ".join(errors),
    }
