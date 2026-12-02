"""Resolve sent file references for turn reads, citations and project imports."""

from __future__ import annotations

import os
from contextlib import closing
from dataclasses import dataclass
from hashlib import file_digest, sha256
from pathlib import Path

from service.chat.constants import (
    PRODUCT_EVENT_USER_MESSAGE,
    PRODUCT_REFERENCE_DIRECTORY,
    PRODUCT_REFERENCE_FILE,
    PRODUCT_REFERENCE_ORIGIN_LOCAL_DIRECTORY,
    PRODUCT_REFERENCE_ORIGIN_LOCAL_FILE,
    USER_MESSAGE_BINDING_BOUND,
    USER_MESSAGE_ORIGIN_STEER,
    USER_MESSAGE_ORIGIN_TURN,
)
from service.chat.persistence.catalog import SessionCatalogStore
from service.chat.persistence.events import ProductEventStore
from service.chat.service.artifacts import ArtifactReadError
from service.paths import session_attachment_directory, session_attachment_root
from service.platform.citations import CitationDocument, CitationSourceChanged
from service.platform.limits import ATTACHMENT_MAX_BYTES
from service.platform.storage import open_directory

ATTACHMENT_NOT_FOUND = "session_attachment_not_found"
ATTACHMENT_CHANGED = "session_attachment_changed"
ATTACHMENT_FORBIDDEN = "session_attachment_forbidden"


@dataclass(frozen=True)
class TurnFile:
    path: Path
    upload_directory: Path | None
    digest: str

    def read_upload(self) -> bytes:
        """Read only the flat, private upload approved by the owning user message."""
        if self.upload_directory is None or self.path.parent != self.upload_directory:
            raise ArtifactReadError(ATTACHMENT_FORBIDDEN)
        with (
            closing(open_directory(self.upload_directory, ())) as directory,
            os.fdopen(directory.open_regular(self.path.name), "rb") as stream,
        ):
            identity = os.fstat(stream.fileno())
            if identity.st_nlink != 1 or identity.st_size > ATTACHMENT_MAX_BYTES:
                raise ArtifactReadError(ATTACHMENT_FORBIDDEN)
            payload = stream.read(identity.st_size + 1)
            after = os.fstat(stream.fileno())
            if len(payload) != identity.st_size or after.st_mtime_ns != identity.st_mtime_ns:
                raise ArtifactReadError(ATTACHMENT_CHANGED)
        return payload


class AttachmentService:
    """Read references from durable sent messages, including after cold resume."""

    def __init__(self, catalog: SessionCatalogStore, events: ProductEventStore) -> None:
        self._catalog = catalog
        self._events = events

    def turn_file(
        self, session_id: str, turn_id: str, locator: str, *, path_only: bool
    ) -> TurnFile | None:
        references = (
            (ref, message.product_seq)
            for message in reversed(self._events.user_messages_for_turn(session_id, turn_id))
            if message.payload.get("binding") == USER_MESSAGE_BINDING_BOUND
            and message.payload.get("origin")
            in (USER_MESSAGE_ORIGIN_TURN, USER_MESSAGE_ORIGIN_STEER)
            for ref in message.payload.get("refs", [])
        )
        for ref, sequence in references:
            if not isinstance(ref, dict) or ref.get("type") != PRODUCT_REFERENCE_FILE:
                continue
            if ref.get("path") != locator and (path_only or ref.get("id") != locator):
                continue
            path = Path(str(ref.get("path") or ""))
            if not path.is_absolute():
                continue
            directory = None
            if not ref.get("origin"):
                session = self._catalog.get(session_id)
                if session is None:
                    raise ArtifactReadError(ATTACHMENT_NOT_FOUND)
                origin = self._events.workspace_for_sequence(session, sequence)
                root = session_attachment_directory(
                    origin.session_id,
                    Path(origin.runtime_workdir),
                    Path(origin.project_path) if origin.project_path else None,
                )
                if path.parent == root:
                    directory = root
            return TurnFile(path, directory, str(ref.get("sha256") or ""))
        return None

    def pdf_references(self, session_id: str, turn_id: str) -> tuple[dict, ...]:
        return tuple(ref for ref, _ in self._pdf_references(session_id, turn_id))

    def _pdf_references(self, session_id: str, turn_id: str) -> tuple[tuple[dict, int], ...]:
        references = {}
        for event in self._events.user_messages_for_turn(session_id, turn_id):
            for ref in event.payload.get("refs", []):
                if (
                    isinstance(ref, dict)
                    and ref.get("type") == PRODUCT_REFERENCE_FILE
                    and str(ref.get("path", "")).lower().endswith(".pdf")
                ):
                    references[str(ref["id"])] = (ref, event.product_seq)
        return tuple(references.values())

    def pdf_document(self, session_id: str, turn_id: str, reference_id: str) -> CitationDocument:
        found = next(
            (
                (ref, seq)
                for ref, seq in self._pdf_references(session_id, turn_id)
                if ref["id"] == reference_id
            ),
            None,
        )
        if found is None:
            raise ValueError(ATTACHMENT_NOT_FOUND)
        ref, source_seq = found
        try:
            source = self._reference_path(session_id, ref, source_seq)
            payload = source.read_bytes()
        except ArtifactReadError as error:
            raise ValueError(error.code) from error
        except OSError as error:
            raise ValueError(ATTACHMENT_NOT_FOUND) from error
        digest = sha256(payload).hexdigest()
        if ref.get("sha256") and ref["sha256"] != digest:
            raise CitationSourceChanged(ATTACHMENT_CHANGED)
        return CitationDocument(
            "",
            str(ref.get("title") or source.name),
            str(ref.get("title") or source.name),
            "sha256:" + digest,
            payload,
            session_id,
            reference_id,
        )

    def source_path(self, session_id: str, reference_id: str) -> str:
        session = self._catalog.get(session_id)
        if session is None:
            raise ArtifactReadError(ATTACHMENT_NOT_FOUND)
        after = 0
        while records := self._events.replay(session_id, after_seq=after):
            after = records[-1].product_seq
            for event in records:
                if event.kind != PRODUCT_EVENT_USER_MESSAGE:
                    continue
                for ref in event.payload.get("refs", []):
                    if not isinstance(ref, dict):
                        continue
                    if ref.get("type") not in (
                        PRODUCT_REFERENCE_FILE,
                        PRODUCT_REFERENCE_DIRECTORY,
                    ) or reference_id not in (ref.get("id"), ref.get("path")):
                        continue
                    target = self._reference_path(session_id, ref, event.product_seq)
                    try:
                        if ref.get("type") == PRODUCT_REFERENCE_FILE and ref.get("sha256"):
                            with target.open("rb") as stream:
                                if file_digest(stream, "sha256").hexdigest() != ref["sha256"]:
                                    raise ArtifactReadError(ATTACHMENT_CHANGED)
                    except OSError as error:
                        raise ArtifactReadError(ATTACHMENT_NOT_FOUND) from error
                    return str(target)
        raise ArtifactReadError(ATTACHMENT_NOT_FOUND)

    def _reference_path(self, session_id: str, ref: dict, source_seq: int) -> Path:
        session = self._catalog.get(session_id)
        if session is None:
            raise ArtifactReadError(ATTACHMENT_NOT_FOUND)
        raw = Path(str(ref.get("path") or ""))
        if not raw.is_absolute():
            raise ArtifactReadError(ATTACHMENT_FORBIDDEN)
        target = raw.resolve()
        if target != raw:
            raise ArtifactReadError(ATTACHMENT_FORBIDDEN)
        directory = ref.get("type") == PRODUCT_REFERENCE_DIRECTORY
        expected_origin = (
            PRODUCT_REFERENCE_ORIGIN_LOCAL_DIRECTORY
            if directory
            else PRODUCT_REFERENCE_ORIGIN_LOCAL_FILE
        )
        if ref.get("origin") != expected_origin:
            if directory:
                raise ArtifactReadError(ATTACHMENT_FORBIDDEN)
            try:
                origin = self._events.workspace_for_sequence(session, source_seq)
            except ValueError as error:
                raise ArtifactReadError(ATTACHMENT_FORBIDDEN) from error
            root = session_attachment_root(
                origin.session_id,
                Path(origin.runtime_workdir),
                Path(origin.project_path) if origin.project_path else None,
            )
            if not target.is_relative_to(root):
                raise ArtifactReadError(ATTACHMENT_FORBIDDEN)
        if not (target.is_dir() if directory else target.is_file()):
            raise ArtifactReadError(ATTACHMENT_NOT_FOUND)
        return target
