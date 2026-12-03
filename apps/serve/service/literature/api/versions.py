"""Literature version comparison and activation."""

from __future__ import annotations

import asyncio
import sqlite3
from time import monotonic
from typing import Annotated, Any
from weakref import WeakValueDictionary

from fastapi import FastAPI, HTTPException, Query, Request
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from service.content.domain.model import ContentError
from service.identity.utils import request_owner_id, request_user_id
from service.literature.persistence.files import (
    LiteratureFileBatch,
    is_available_attachment,
    managed_object,
)
from service.literature.persistence.store import LiteratureRepository, VersionPreviewKey
from service.literature.schema import PDF_MEDIA_TYPE, AttachmentRole
from service.literature.service.arxiv import (
    ArxivDownloadError,
    arxiv_attachment_identifier,
    arxiv_id_from_doi,
    arxiv_version_attachment_id,
    fetch_arxiv_pdf,
    latest_arxiv_version,
    versioned_arxiv_id,
)
from service.literature.service.attachment import LiteratureAttachmentContent
from service.literature.service.comparison import content_changes
from service.literature.service.overview import (
    PREVIEW_EVIDENCE_FORMAT,
    PREVIEW_INPUT_FORMAT,
    generate_preview,
)
from service.literature.service.positions import position_preview
from service.paths import SERVICE_LITERATURE_FILES_DIR
from service.platform.activity import Activities, ActivityDomain, MaintenanceActive
from service.platform.citations import PDF_INDEX_STATE
from service.platform.inference import OneShotModelProvider
from service.platform.pdf import PdfDocumentError, pdf_document_text

VERSION_ROLES = {AttachmentRole.PRIMARY, AttachmentRole.VERSION}
VERSION_PREVIEW_LANGUAGE_PATTERN = r"^(zh|en)$"


class VersionPreviewGeneration(BaseModel):
    language: str = Field(default="en", pattern=VERSION_PREVIEW_LANGUAGE_PATTERN)
    regenerate: bool = False


def _version(repository: LiteratureRepository, item_id: str, attachment_id: str):
    attachment = repository.attachment(item_id, attachment_id)
    if (
        attachment is None
        or attachment.role not in VERSION_ROLES
        or attachment.media_type != PDF_MEDIA_TYPE
        or not attachment.path
        or not is_available_attachment(attachment.path)
    ):
        raise HTTPException(404, detail={"code": "LITERATURE_VERSION_UNAVAILABLE"})
    return attachment


def _pair(item_id: str, source_id: str, target_id: str) -> LiteratureRepository:
    if source_id == target_id:
        raise HTTPException(422, detail={"code": "LITERATURE_VERSION_IDENTICAL"})
    repository = LiteratureRepository()
    _version(repository, item_id, source_id)
    _version(repository, item_id, target_id)
    return repository


def register_version_routes(
    app: FastAPI,
    api_prefix: str,
    *,
    model: OneShotModelProvider | None = None,
    activities: Activities | None = None,
) -> None:
    base = f"{api_prefix}/literatures/{{item_id}}/versions"

    checked_at: dict[tuple[str, str, int], float] = {}
    check_interval = 60 * 60
    last_request = -3.0
    request_lock = asyncio.Lock()
    preview_locks: WeakValueDictionary[tuple[str, str, str, str], asyncio.Lock] = (
        WeakValueDictionary()
    )

    @app.post(f"{base}/check")
    async def check(item_id: str) -> dict[str, str]:
        repository = LiteratureRepository()
        item = repository.get(item_id)
        if item is None:
            raise HTTPException(404, detail={"code": "LITERATURE_NOT_FOUND"})
        nonlocal last_request
        current = repository.primary_attachment(item_id)
        identifier = (
            arxiv_attachment_identifier(item_id, current.id, current.name) if current else None
        )
        baseline = (
            versioned_arxiv_id(identifier or "")
            or versioned_arxiv_id(item.arxiv)
            or versioned_arxiv_id(arxiv_id_from_doi(item.doi))
        )
        if baseline is None:
            return {"state": "unsupported"}
        base_id, existing_version = baseline
        cache_key = (item_id, base_id, existing_version)
        async with request_lock:
            now = monotonic()
            if now - checked_at.get(cache_key, -check_interval) < check_interval:
                return {"state": "cached"}
            if now - last_request < 3.0:
                return {"state": "unavailable"}
            last_request = now
            latest = await latest_arxiv_version(base_id)
            if latest is None:
                return {"state": "unavailable"}
            if len(checked_at) >= 1024:
                checked_at.clear()
            checked_at[cache_key] = monotonic()
        if latest[1] <= existing_version:
            return {"state": "unchanged"}
        version_id = f"{base_id}v{latest[1]}"
        attachment_id = arxiv_version_attachment_id(item_id, version_id)
        if repository.attachment(item_id, attachment_id) is None:
            try:
                repository.add_attachment(
                    item_id,
                    f"{version_id.replace('/', '_')}.pdf",
                    "",
                    "pdf",
                    revision="",
                    role=AttachmentRole.VERSION,
                    media_type=PDF_MEDIA_TYPE,
                    attachment_id=attachment_id,
                )
            except sqlite3.IntegrityError as error:
                if repository.attachment(item_id, attachment_id) is None:
                    raise HTTPException(
                        409, detail={"code": "LITERATURE_VERSION_UNAVAILABLE"}
                    ) from error
        return {"state": "found"}

    @app.post(f"{base}/{{target_id}}/download", status_code=204)
    def download(item_id: str, target_id: str, request: Request) -> None:
        repository = LiteratureRepository()
        attachment = repository.attachment(item_id, target_id)
        identifier = (
            arxiv_attachment_identifier(item_id, attachment.id, attachment.name)
            if attachment
            else None
        )
        if attachment is None or identifier is None:
            raise HTTPException(404, detail={"code": "LITERATURE_VERSION_UNAVAILABLE"})
        if attachment.path and is_available_attachment(attachment.path):
            return
        try:
            _, payload = fetch_arxiv_pdf(identifier)
        except ArxivDownloadError as error:
            raise HTTPException(502, detail={"code": error.code}) from error
        output = managed_object(item_id, payload, ".pdf")
        with LiteratureFileBatch(SERVICE_LITERATURE_FILES_DIR) as batch:
            path = batch.stage(output.name, payload)

            def save() -> None:
                if not repository.replace_attachment_location(
                    item_id,
                    target_id,
                    attachment.path,
                    path,
                    output.revision,
                    PDF_MEDIA_TYPE,
                    "pdf",
                ):
                    raise HTTPException(409, detail={"code": "revision_conflict"})

            batch.commit_operation(save)
        LiteratureAttachmentContent(repository).prewarm(
            getattr(request.app.state, PDF_INDEX_STATE, None), item_id, target_id
        )

    @app.post(f"{base}/{{target_id}}/activate", status_code=204)
    def activate(item_id: str, target_id: str) -> None:
        repository = LiteratureRepository()
        _version(repository, item_id, target_id)
        if not repository.select_attachment_version(item_id, target_id):
            raise HTTPException(404, detail={"code": "LITERATURE_VERSION_UNAVAILABLE"})

    def comparison_files(item_id: str, source_id: str, target_id: str):
        repository = _pair(item_id, source_id, target_id)
        attachments = LiteratureAttachmentContent(repository)
        try:
            previous, _, original_revision = attachments.read_attachment(
                item_id, source_id, read_only=True
            )
            updated, _, updated_revision = attachments.read_attachment(
                item_id, target_id, read_only=True
            )
            return (
                repository,
                previous,
                updated,
                {
                    "original": original_revision,
                    "updated": updated_revision,
                },
            )
        except (PdfDocumentError, ContentError):
            return repository, b"", b"", {}

    def comparison_text(previous: bytes, updated: bytes):
        try:
            return pdf_document_text(previous), pdf_document_text(updated)
        except PdfDocumentError:
            return (), ()

    @app.get(f"{base}/{{source_id}}/{{target_id}}/preview")
    def compare(item_id: str, source_id: str, target_id: str) -> dict[str, Any]:
        _, previous, updated, _ = comparison_files(item_id, source_id, target_id)
        return {**content_changes(*comparison_text(previous, updated))}

    @app.get(f"{base}/{{source_id}}/{{target_id}}/saved-preview")
    def saved_preview(
        item_id: str,
        source_id: str,
        target_id: str,
        request: Request,
        language: Annotated[str, Query(pattern=VERSION_PREVIEW_LANGUAGE_PATTERN)] = "en",
    ) -> dict[str, Any] | None:
        owner = request_owner_id(request)
        repository, previous, updated, revisions = comparison_files(item_id, source_id, target_id)
        if not revisions:
            return None
        key = VersionPreviewKey(
            owner, source_id, target_id, language, revisions["original"], revisions["updated"]
        )
        saved = repository.version_preview(key)
        if (
            not saved
            or saved.get("input_format") != PREVIEW_INPUT_FORMAT
            or saved.get("evidence_format") != PREVIEW_EVIDENCE_FORMAT
        ):
            return None
        try:
            return position_preview(saved, previous, updated)
        except PdfDocumentError as error:
            raise HTTPException(
                502, detail={"code": "LITERATURE_VERSION_PREVIEW_FAILED"}
            ) from error

    @app.post(f"{base}/{{source_id}}/{{target_id}}/preview")
    async def preview_version(
        item_id: str,
        source_id: str,
        target_id: str,
        body: VersionPreviewGeneration,
        request: Request,
    ):
        owner = request_owner_id(request)
        pair = (owner, source_id, target_id, body.language)
        lock = preview_locks.setdefault(pair, asyncio.Lock())
        async with lock:
            repository, previous_pdf, updated_pdf, revisions = await run_in_threadpool(
                comparison_files, item_id, source_id, target_id
            )
            if not revisions:
                if body.regenerate:
                    raise HTTPException(502, detail={"code": "LITERATURE_VERSION_PREVIEW_FAILED"})
                return content_changes((), ())
            key = VersionPreviewKey(*pair, revisions["original"], revisions["updated"])
            saved = await run_in_threadpool(repository.version_preview, key)
            current = (
                saved is not None
                and saved.get("input_format") == PREVIEW_INPUT_FORMAT
                and saved.get("evidence_format") == PREVIEW_EVIDENCE_FORMAT
            )
            if current and not body.regenerate:
                try:
                    return await run_in_threadpool(
                        position_preview, saved, previous_pdf, updated_pdf
                    )
                except PdfDocumentError as error:
                    raise HTTPException(
                        502, detail={"code": "LITERATURE_VERSION_PREVIEW_FAILED"}
                    ) from error
            previous, updated = await run_in_threadpool(comparison_text, previous_pdf, updated_pdf)
            local = await run_in_threadpool(content_changes, previous, updated)
            generated = None
            if model is not None and activities is not None:
                try:
                    with activities.enter(ActivityDomain.ACTION, root=True):
                        generated = await generate_preview(
                            previous_pdf,
                            updated_pdf,
                            model,
                            owner=owner,
                            user=request_user_id(request),
                            language=body.language,
                        )
                except MaintenanceActive:
                    pass
            if generated is None:
                raise HTTPException(502, detail={"code": "LITERATURE_VERSION_PREVIEW_FAILED"})
            result = {**local, **(generated or {}), "revisions": revisions, "saved": True}
            return await run_in_threadpool(
                repository.save_version_preview,
                key,
                result,
                regenerate=body.regenerate or (saved is not None and not current),
            )
