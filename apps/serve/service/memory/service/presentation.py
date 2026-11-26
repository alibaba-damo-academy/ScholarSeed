"""Real memory documents and per-session changes for the Desktop settings surface."""

from datetime import UTC, datetime

from service.memory.persistence.artifacts import MemoryFileConflict
from service.memory.service.documents import DIMENSION_FILES
from service.platform.memory import MEMORY_GLOBAL_NAMESPACE, project_memory_namespace


def session_group(service, owner, session_id, project_id=None):
    namespace = project_memory_namespace(project_id) if project_id else MEMORY_GLOBAL_NAMESPACE
    entries = [
        {
            **{key: value for key, value in row.items() if key != "created_at"},
            "dimension": DIMENSION_FILES[row["dimension"]][0],
            "sessionId": session_id,
            "source": session_id,
            "updatedAt": datetime.fromtimestamp(row["created_at"], UTC).isoformat(),
        }
        for row in service.store.session_changes(owner, namespace, session_id)
    ]
    return {
        "id": project_id or MEMORY_GLOBAL_NAMESPACE,
        "scope": "project" if project_id else "global",
        "name": "",
        "path": str(service.documents.directory(owner, namespace)) + "/",
        "entries": entries,
    }


def library_group(service, owner, project=None):
    namespace = project_memory_namespace(project.id) if project else MEMORY_GLOBAL_NAMESPACE
    group = {
        "id": project.id if project else MEMORY_GLOBAL_NAMESPACE,
        "scope": "project" if project else "global",
        "name": project.name if project else "",
    }
    try:
        snapshot = service.documents.synchronize(owner, namespace)
    except (MemoryFileConflict, OSError):
        return {**group, "path": "", "entries": [], "files": [], "unavailable": True}
    revision = snapshot["revision"]
    rows = service.documents.entries(snapshot)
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
    directory = service.documents.directory(owner, namespace)
    documents = []
    for name, document in sorted(snapshot["files"].items()):
        selected = (
            [
                entry
                for entry in entries
                if any(row["id"] == entry["id"] for row in document.get("entries", []))
            ]
            if name != "MEMORY.md"
            else entries
        )
        documents.append(
            {
                "name": name,
                "path": str(directory / name),
                "text": document["text"] if document["status"] != "unreadable" else "",
                "status": document["status"],
                **(
                    {"dimension": DIMENSION_FILES[document["dimension"]][0]}
                    if document.get("dimension")
                    else {}
                ),
                "updatedAt": document["updated_at"],
                "entries": selected,
            }
        )
    return {
        **group,
        "path": str(directory) + "/",
        "entries": entries,
        "files": documents,
        **({"unavailable": True} if any(f["status"] == "unreadable" for f in documents) else {}),
    }
