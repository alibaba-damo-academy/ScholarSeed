"""Synchronize editable Markdown with shared immutable memory file versions."""

from __future__ import annotations

import json
import re
from datetime import UTC, datetime

from service.memory.domain.model import fingerprint
from service.memory.domain.utils import render_overview
from service.memory.persistence.artifacts import (
    PROJECTION_BLOCK,
    MemoryFileConflict,
    projection_blocks,
    publish_document,
    read_document,
)
from service.memory.persistence.versions import MemoryVersions
from service.paths import memory_overview_directory
from service.persistence.project import transaction
from service.platform.documents import perception_blocks, projection_lock
from service.platform.memory import (
    MEMORY_GLOBAL_DIMENSIONS,
    MEMORY_GLOBAL_NAMESPACE,
)
from service.platform.storage import canonical_root

DIMENSION_FILES = {
    "personal_background": ("background", "background.md"),
    "collaboration_arrangements": ("collaboration", "collaboration.md"),
    "output_requirements": ("expression", "expression.md"),
    "research_focus": ("focus", "research-focus.md"),
    "research_arrangements_and_progress": ("progress", "research-progress.md"),
}
OVERVIEW_NAME = "MEMORY.md"
FILE_OK, FILE_MISSING, FILE_UNREADABLE = "ok", "missing", "unreadable"
ENTRY_HEADER = re.compile(r"^## ([^\r\n]+)\r?\n\r?\n", re.MULTILINE)
SOURCE_FOOTER = re.compile(r"\n\nSources: [^\n]*\s*\Z")


def entry_text(entry):
    return f"## {entry['id']}\n\n{entry['memory']}\n\nSources: {', '.join(entry['support_memory_ids'])}\n"


def parse_entries(text, dimension, known, filename):
    """Entry headings are optional; free-form Markdown remains user-owned text."""
    matches = list(ENTRY_HEADER.finditer(text))
    if (
        not matches
        or text[: matches[0].start()].strip()
        or len({m[1] for m in matches}) != len(matches)
    ):
        return (
            (
                [
                    {
                        "id": "local_" + fingerprint(filename)[:16],
                        "dimension": dimension,
                        "memory": text,
                        "support_memory_ids": [],
                        "local": True,
                    }
                ],
                {},
            )
            if text.strip()
            else ([], {})
        )
    entries, chunks = [], {}
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        chunk = text[match.start() : end]
        body = SOURCE_FOOTER.sub("", text[match.end() : end].rstrip()).strip()
        prior = known.get(match[1], {})
        entries.append(
            {
                "id": match[1],
                "dimension": dimension,
                "memory": body,
                "support_memory_ids": prior.get("support_memory_ids", []),
                **({"local": True} if body != prior.get("memory") or prior.get("local") else {}),
            }
        )
        chunks[match[1]] = chunk
    return entries, chunks


class MemoryDocuments:
    def __init__(self, store):
        self.store = store
        self.versions = MemoryVersions(store.path)

    def directory(self, owner, namespace):
        return self.store.document_root(owner, namespace) or memory_overview_directory(
            self.store.path
        ) / fingerprint([owner, namespace])

    def synchronize(self, owner, namespace):
        with projection_lock(self.directory(owner, namespace)):
            return self._synchronize(owner, namespace)

    def _synchronize(self, owner, namespace):
        # The same SQLite writer lock serializes publication across scopes/processes.
        with transaction(self.store.path, immediate=True, private=True) as db:
            current = db.execute(
                "SELECT version,state FROM memory_file_current WHERE owner=? AND namespace=?",
                (owner, namespace),
            ).fetchone()
            previous = self.versions.read(current["version"]) if current else None
            state = json.loads(current["state"]) if current else {}
            previous_files = previous["files"] if previous else {}
            revision = self.store.published_revision(owner, namespace)
            rows = self.store.consolidated(owner, namespace, revision)
            directory = self.directory(owner, namespace)
            files = {}
            deleted = set(state.get("deleted", []))
            protected = state.get("protected", {})
            generated = state.get("generated", {})
            external_protected = state.setdefault("external_protected", {})
            for dimension, (_, name) in DIMENSION_FILES.items():
                if (dimension in MEMORY_GLOBAL_DIMENSIONS) != (
                    namespace == MEMORY_GLOBAL_NAMESPACE
                ):
                    continue
                candidates = [row for row in rows if row["dimension"] == dimension]
                prior = previous_files.get(name)
                status, text = read_document(directory, name)
                if status == FILE_UNREADABLE:
                    if prior:
                        files[name] = {**prior, "status": FILE_UNREADABLE}
                    continue
                if status == FILE_MISSING and (prior or name in deleted):
                    deleted.add(name)
                    continue
                if status == FILE_OK:
                    deleted.discard(name)
                prior_entries = {
                    item["id"]: item
                    for item in (prior or {}).get("conversation_entries", candidates)
                }
                old_generated = {item["id"]: item for item in generated.get(name, candidates)}
                observed_text = text if status == FILE_OK else None
                blocks = {key: text[start:end] for key, start, end in perception_blocks(text)}
                protections_external = external_protected.setdefault(name, {})
                if prior and status == FILE_OK:
                    old_blocks = {
                        key: prior["text"][start:end]
                        for key, start, end in perception_blocks(prior["text"])
                    }
                    for key, block in old_blocks.items():
                        if blocks.get(key) != block:
                            protections_external[key] = blocks.get(key)
                outside = text
                for _, start, end in reversed(perception_blocks(outside)):
                    outside = outside[:start] + outside[end:]
                raw = outside.encode("utf-8")
                projections = projection_blocks(raw)
                conversation = b"\n".join(
                    match[0].split(b"\n", 1)[1].rsplit(b"<!-- /MemoryProjection -->", 1)[0]
                    for match in projections
                ).decode("utf-8")
                manual = PROJECTION_BLOCK.sub(b"", raw).decode("utf-8")
                text = conversation
                if status == FILE_MISSING:
                    text = "\n".join(entry_text(item) for item in candidates)
                    entries, chunks = candidates, {
                        item["id"]: entry_text(item) for item in candidates
                    }
                else:
                    entries, chunks = parse_entries(text, dimension, prior_entries, name)
                current_entries = {item["id"]: item for item in entries}
                protections = protected.setdefault(name, {})
                if status == FILE_OK and (prior is None or text != prior.get("conversation", "")):
                    for key, item in prior_entries.items():
                        if (
                            key not in current_entries
                            or current_entries[key]["memory"] != item["memory"]
                        ):
                            protections[key] = item["support_memory_ids"]
                    for item in entries:
                        if item.get("local"):
                            protections[item["id"]] = item["support_memory_ids"]
                # Rebase automatic changes on the last synchronized text, retaining local edits.
                changed_generation = generated.get(name) != candidates
                if changed_generation and chunks:
                    proposed = {item["id"]: item for item in candidates}
                    merged = []
                    for item in entries:
                        key = item["id"]
                        if key in protections or item.get("local"):
                            merged.append(item)
                        elif key in proposed:
                            merged.append(proposed[key])
                        elif key not in old_generated:
                            merged.append(item)
                    blocked_supports = {key for values in protections.values() for key in values}
                    present = {item["id"] for item in merged}
                    for item in candidates:
                        if (
                            item["id"] not in present
                            and item["id"] not in protections
                            and not blocked_supports.intersection(item["support_memory_ids"])
                        ):
                            merged.append(item)
                    text = "\n".join(
                        (
                            chunks[item["id"]].rstrip()
                            if item["id"] in chunks and current_entries[item["id"]] == item
                            else entry_text(item).rstrip()
                        )
                        for item in merged
                    ) + ("\n" if merged else "")
                    entries = merged
                elif changed_generation and status == FILE_OK and not chunks:
                    # Free-form files are one explicit local instruction; append only independent new facts.
                    blocked = {key for values in protections.values() for key in values}
                    additions = [
                        item
                        for item in candidates
                        if item["id"] not in old_generated
                        and not blocked.intersection(item["support_memory_ids"])
                    ]
                    if additions:
                        text += "\n\n" + "\n".join(entry_text(item) for item in additions)
                        entries += additions
                if not entries and not prior and status == FILE_MISSING:
                    continue
                original = observed_text
                # publish_document checks the observed text again before replacing the file.
                if (status == FILE_MISSING and text) or text != conversation:
                    publish_document(
                        self.store.path,
                        owner,
                        namespace,
                        revision,
                        text,
                        directory=directory,
                        filename=name,
                        expected_text=original,
                    )
                status_after, published = read_document(directory, name)
                if status_after != FILE_OK:
                    raise MemoryFileConflict("memory_file_changed")
                # Foreign generated blocks never become explicit user instructions.
                manual_entries, _ = parse_entries(manual, dimension, {}, name + ":manual")
                for item in manual_entries:
                    item["local"] = True
                files[name] = {
                    "text": published,
                    "conversation": text,
                    "conversation_entries": entries,
                    "perception": list(blocks.values()),
                    "records": {
                        key: {
                            **record,
                            "text": blocks[key]
                            .split("]", 1)[1]
                            .rsplit("<!-- /Perception#", 1)[0]
                            .strip(),
                        }
                        for key, record in (prior or {}).get("records", {}).items()
                        if key in blocks
                    },
                    "entries": entries + manual_entries,
                    "dimension": dimension,
                    "status": FILE_OK,
                }
                generated[name] = candidates
            effective = [item for file in files.values() for item in file["entries"]]
            overview = self.store.overview(owner, namespace, revision) or []
            visible = {item["id"]: item for item in effective}
            original = {item["id"]: item for item in rows}
            if visible != original:
                overview = [
                    {
                        "dimension": item["dimension"],
                        "text": item["memory"],
                        "support_record_ids": [item["id"]],
                    }
                    for item in effective
                ]
            rendered = render_overview(revision, overview, namespace=namespace)
            status, text = read_document(directory, OVERVIEW_NAME)
            prior = previous_files.get(OVERVIEW_NAME)
            if status == FILE_UNREADABLE:
                if prior:
                    files[OVERVIEW_NAME] = {**prior, "status": FILE_UNREADABLE}
            elif status == FILE_MISSING and (prior or OVERVIEW_NAME in deleted):
                deleted.add(OVERVIEW_NAME)
            elif effective or status == FILE_OK:
                local = status == FILE_OK and (
                    (
                        not prior
                        and text != rendered
                        and not text.startswith("# Research memory overview\n")
                    )
                    or (
                        prior and (
                            prior.get("local")
                            or (
                                text != prior["text"]
                                and prior.get("previous_generated_text_hash") != fingerprint(text)
                            )
                        )
                    )
                )
                chosen = text if local else rendered
                if status == FILE_MISSING or chosen != text:
                    publish_document(
                        self.store.path,
                        owner,
                        namespace,
                        revision,
                        chosen,
                        directory=directory,
                        expected_text=text if status == FILE_OK else None,
                    )
                files[OVERVIEW_NAME] = {
                    "text": chosen,
                    "overview": overview,
                    "entries": [],
                    "status": FILE_OK,
                    "local": local,
                }
                deleted.discard(OVERVIEW_NAME)
            for name, payload in files.items():
                prior = previous_files.get(name)
                payload["updated_at"] = (
                    prior.get("updated_at")
                    if prior and prior["text"] == payload["text"]
                    else datetime.now(UTC).isoformat()
                )
            version = self.versions.publish_in(
                db,
                owner,
                namespace,
                revision,
                files,
                {
                    **state,
                    "generated": generated,
                    "protected": protected,
                    "deleted": sorted(deleted),
                },
            )
        return self.versions.read(version)

    def publish_projection(self, owner, namespace, sections, publisher, records=None):
        """Rebase a second producer on synchronized user edits, then acknowledge its bytes.

        The directory lock covers reconciliation and both publications. The original
        producer still owns its block format and native atomic write implementation.
        """
        directory = self.directory(owner, namespace)
        with projection_lock(directory):
            snapshot = self.synchronize(owner, namespace)
            _, state = self.versions.current(owner, namespace)
            plans = {}
            for name, content in sections.items():
                if name not in {value[1] for value in DIMENSION_FILES.values()}:
                    raise ValueError("memory_document_invalid")
                current = snapshot["files"].get(name, {})
                if name in state.get("deleted", []) or current.get("status") == FILE_UNREADABLE:
                    continue
                replacements = {
                    key: content[start:end] for key, start, end in perception_blocks(content)
                }
                for key, protected in state.get("external_protected", {}).get(name, {}).items():
                    if protected is None:
                        replacements.pop(key, None)
                    else:
                        replacements[key] = protected
                plans[name] = "\n\n".join(replacements.values())
            written = publisher(
                canonical_root(directory.parent) / directory.name,
                owner,
                plans,
                expected={name: snapshot["files"].get(name, {}).get("text") for name in plans},
            )
            # Acknowledge successful automatic writes before another synchronization
            # can interpret the external producer's changes as a user's edits.
            for name in plans:
                status, text = read_document(directory, name)
                if status != FILE_OK:
                    if status == FILE_MISSING:
                        continue
                    raise MemoryFileConflict("memory_file_changed")
                dimension = next(key for key, value in DIMENSION_FILES.items() if value[1] == name)
                payload = snapshot["files"].setdefault(
                    name,
                    {
                        "entries": [],
                        "conversation_entries": [],
                        "conversation": "",
                        "dimension": dimension,
                        "status": FILE_OK,
                    },
                )
                changed = payload.get("text") != text
                payload["text"] = text
                payload["perception"] = [
                    text[start:end] for _, start, end in perception_blocks(text)
                ]
                actual = {key: text[start:end] for key, start, end in perception_blocks(text)}
                known = {**payload.get("records", {}), **(records or {}).get(name, {})}
                payload["records"] = {
                    key: {
                        **record,
                        "text": actual[key]
                        .split("]", 1)[1]
                        .rsplit("<!-- /Perception#", 1)[0]
                        .strip(),
                    }
                    for key, record in known.items()
                    if key in actual
                }
                if changed:
                    payload["updated_at"] = datetime.now(UTC).isoformat()
            self.versions.publish(owner, namespace, snapshot["revision"], snapshot["files"], state)
            return written

    def clear_projection(self, owner, namespace, sections, publisher):
        with projection_lock(self.directory(owner, namespace)):
            snapshot = self.synchronize(owner, namespace)
            _, state = self.versions.current(owner, namespace)
            protections = state.setdefault("external_protected", {})
            for name in sections:
                keys = {
                    key
                    for key, _, _ in perception_blocks(
                        snapshot["files"].get(name, {}).get("text", "")
                    )
                }
                keys.update(protections.get(name, {}))
                protections[name] = dict.fromkeys(keys)
            self.versions.publish(owner, namespace, snapshot["revision"], snapshot["files"], state)
            return self.publish_projection(owner, namespace, sections, publisher)

    @staticmethod
    def entries(snapshot):
        entries = [
            (
                {**entry, "support_memory_ids": [], "origin": "local_markdown"}
                if entry.get("local")
                else entry
            )
            for name, file in snapshot["files"].items()
            if name != OVERVIEW_NAME
            for entry in file.get("entries", [])
        ]
        overview = snapshot["files"].get(OVERVIEW_NAME, {})
        if overview.get("local") and overview.get("text", "").strip():
            entries.append(
                {
                    "id": "local_overview",
                    "dimension": (
                        "personal_background"
                        if snapshot["namespace"] == MEMORY_GLOBAL_NAMESPACE
                        else "output_requirements"
                    ),
                    "memory": overview["text"],
                    "support_memory_ids": [],
                    "local": True,
                }
            )
        return entries
