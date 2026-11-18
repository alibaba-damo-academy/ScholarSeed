"""Real memory documents and per-session changes for the Desktop settings surface."""

from datetime import UTC, datetime
from pathlib import Path

from service.memory.persistence.artifacts import publish_document
from service.platform.memory import MEMORY_GLOBAL_NAMESPACE, project_memory_namespace

DIMENSION_FILES = {
    "personal_context": ("background", "background.md"),
    "collaboration_process": ("collaboration", "collaboration.md"),
    "output_requirements": ("expression", "expression.md"),
    "research_question": ("focus", "research-focus.md"),
    "research_implementation": ("progress", "research-progress.md"),
}


def library_group(service, owner, project=None):
    namespace = project_memory_namespace(project.id) if project else MEMORY_GLOBAL_NAMESPACE
    revision = service.store.published_revision(owner, namespace)
    rows = service.store.consolidated(owner, namespace, revision)
    batches = [
        b
        for b in service.store.batches(owner, namespace)
        if b["status"] == "committed" and b["revision"] <= revision
    ]
    changes = {}
    for batch in batches:
        delta = service.store.consolidation_changes(owner, namespace, batch["id"]) or {}
        for identifier in [*delta.get("added_ids", []), *delta.get("updated_ids", [])]:
            changes.setdefault(identifier, []).append(batch)
    entries = []
    for row in rows:
        updates = changes.get(row["id"], [])
        latest = updates[-1] if updates else (batches[-1] if batches else None)
        entries.append(
            {
                "id": row["id"],
                "dimension": DIMENSION_FILES[row["dimension"]][0],
                "content": row["memory"],
                "change": "updated" if len(updates) > 1 else "added",
                "sessionId": latest["snapshot_id"].removeprefix("session_") if latest else "",
                "sessionIds": list(
                    dict.fromkeys(b["snapshot_id"].removeprefix("session_") for b in updates)
                ),
                "source": ", ".join(row["support_memory_ids"]),
                "updatedAt": datetime.fromtimestamp(
                    latest["updated_at"] if latest else 0, UTC
                ).isoformat(),
            }
        )
    overview = service.store.overview_document(owner, namespace, revision)
    documents = []
    if entries:
        updated = max(e["updatedAt"] for e in entries)
        documents.append(
            {
                "name": "MEMORY.md",
                "path": overview["path"],
                "text": overview["text"],
                "updatedAt": updated,
                "entries": entries,
            }
        )
        for dimension, filename in DIMENSION_FILES.values():
            selected = [entry for entry in entries if entry["dimension"] == dimension]
            if not selected:
                continue
            text = (
                "\n\n".join(
                    f"## {entry['id']}\n\n{entry['content']}\n\nSources: {entry['source']}"
                    for entry in selected
                )
                + "\n"
            )
            path = publish_document(
                service.store.path, owner, namespace, revision, text, filename=filename
            )
            documents.append(
                {
                    "name": filename,
                    "path": path,
                    "text": text,
                    "dimension": dimension,
                    "updatedAt": max(e["updatedAt"] for e in selected),
                    "entries": selected,
                }
            )
    return {
        "id": project.id if project else MEMORY_GLOBAL_NAMESPACE,
        "scope": "project" if project else "global",
        "name": project.name if project else "",
        "path": str(Path(overview["path"]).parent) + "/" if overview["path"] else "",
        "entries": entries,
        "files": documents,
    }
