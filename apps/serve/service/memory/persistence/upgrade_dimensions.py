"""Upgrade typed dimension metadata while preserving evidence and historical call receipts."""

import json

from service.memory.domain.model import encoded, fingerprint
from service.platform.memory import MEMORY_DIMENSION_HEADINGS


# The previous file heading and its corresponding snake-case dimension key.
OLD_HEADING = "Collaboration process"
OLD_DIMENSION = OLD_HEADING.lower().replace(" ", "_")
NEW_DIMENSION = "collaboration_arrangements"


def _entries(rows):
    for item in rows:
        if isinstance(item, dict) and item.get("dimension") == OLD_DIMENSION:
            item["dimension"] = NEW_DIMENSION


def _legacy_json(db, table, field):
    return db.execute(
        f"SELECT rowid,{field} FROM {table} WHERE instr({field}, ?) > 0",
        (json.dumps(OLD_DIMENSION),),
    )


def _save(db, table, field, rowid, value):
    db.execute(f"UPDATE {table} SET {field}=? WHERE rowid=?", (encoded(value), rowid))


def upgrade(db):
    db.execute(
        "UPDATE memory_records SET dimension=? WHERE dimension=?", (NEW_DIMENSION, OLD_DIMENSION)
    )
    for rowid, raw in _legacy_json(db, "memory_scope_extractions", "partitions"):
        parts = json.loads(raw)
        for part in parts.values():
            _entries(part["records"])
        _save(db, "memory_scope_extractions", "partitions", rowid, parts)

    for rowid, raw in _legacy_json(db, "memory_consolidations", "items"):
        items = json.loads(raw)
        _entries(items)
        _save(db, "memory_consolidations", "items", rowid, items)
    for rowid, raw in _legacy_json(db, "memory_consolidations", "changes"):
        changes = json.loads(raw)
        dimensions = changes["coverage"]["dimensions"]
        _entries(dimensions)
        changes["coverage"]["dimensions"] = [
            NEW_DIMENSION if item == OLD_DIMENSION else item for item in dimensions
        ]
        _save(db, "memory_consolidations", "changes", rowid, changes)
    for rowid, raw in _legacy_json(db, "memory_overviews", "items"):
        items = json.loads(raw)
        old_hash = fingerprint(items)
        _entries(items)
        _save(db, "memory_overviews", "items", rowid, items)
        db.execute(
            "UPDATE memory_overview_provenance SET items_hash=? WHERE items_hash=? "
            "AND (owner,namespace,revision)=(SELECT owner,namespace,revision FROM memory_overviews WHERE rowid=?)",
            (fingerprint(items), old_hash, rowid),
        )
    for rowid, raw in _legacy_json(db, "memory_file_current", "state"):
        state = json.loads(raw)
        for entries in state.get("generated", {}).values():
            _entries(entries)
        _save(db, "memory_file_current", "state", rowid, state)

    # Keep version numbers and pins. File revisions are content addressed, so
    # write a new blob before redirecting file maps. Only generated Markdown
    # headings can change. The first sync still recognizes the old disk bytes.
    remap = {}
    for key, raw in db.execute(
        "SELECT id,payload FROM memory_file_revisions WHERE instr(payload,?)>0",
        (json.dumps(OLD_DIMENSION),),
    ).fetchall():
        payload = json.loads(raw)
        if fingerprint(payload) != key:
            raise RuntimeError("invalid memory file revision digest")
        _entries([payload])
        for field in ("entries", "conversation_entries", "overview"):
            _entries(payload.get(field, []))
        if "overview" in payload and not payload.get("local"):
            text = payload["text"]
            updated = text.replace(
                f"\n## {OLD_HEADING}\n", f"\n## {MEMORY_DIMENSION_HEADINGS[NEW_DIMENSION]}\n"
            )
            if updated != text:
                payload["previous_generated_text_hash"] = fingerprint(text)
                payload["text"] = updated
        new_key = fingerprint(payload)
        if key != new_key:
            db.execute(
                "INSERT OR IGNORE INTO memory_file_revisions VALUES (?,?)",
                (new_key, encoded(payload)),
            )
            remap[key] = new_key
    if remap:
        for version, raw in db.execute("SELECT id,files FROM memory_file_versions"):
            files = json.loads(raw)
            if remap.keys() & set(files.values()):
                updated = {name: remap.get(key, key) for name, key in files.items()}
                db.execute(
                    "UPDATE memory_file_versions SET files=? WHERE id=?",
                    (encoded(updated), version),
                )
        db.executemany("DELETE FROM memory_file_revisions WHERE id=?", ((key,) for key in remap))
