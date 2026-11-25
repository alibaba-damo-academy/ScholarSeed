"""Literature version comparison, activation and annotation migration."""

from __future__ import annotations

import asyncio
import hashlib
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
from service.literature.schema import PDF_MEDIA_TYPE, AttachmentRole, VersionSuggestionModel
from service.literature.service.arxiv import (
    ArxivDownloadError,
    arxiv_id_from_doi,
    fetch_arxiv_pdf,
    latest_arxiv_version,
    versioned_arxiv_id,
)
from service.literature.service.attachment import LiteratureAttachmentContent
from service.literature.service.comparison import content_changes
from service.literature.service.overview import generate_preview
from service.literature.service.recommendations import recommend_migration
from service.literature.service.records import AttachmentRecords
from service.literature.service.versions import (
    arxiv_attachment_identifier,
    arxiv_version_attachment_id,
    automatic_locations,
    copy_migration,
    find_locations,
    migration_entries,
    reset_migration,
    same_selection_text,
)
from service.paths import SERVICE_LITERATURE_FILES_DIR
from service.platform.activity import Activities, ActivityDomain, MaintenanceActive
from service.platform.citations import PDF_INDEX_STATE
from service.platform.inference import OneShotModelProvider
from service.platform.pdf import (
    REVISION_PREFIX,
    PdfDocumentError,
    PdfSelectionError,
    pdf_document_info,
    pdf_document_text,
    pdf_page_layouts,
    resolve_pdf_selection,
)
from service.platform.records import RecordOwner, RecordTarget

MAX_MIGRATION_PAGES = 150
MAX_MATCH_TEXT = 12000
MAX_SELECTION_QUADS = 300
VERSION_ROLES = {AttachmentRole.PRIMARY, AttachmentRole.VERSION}
VERSION_PREVIEW_LANGUAGE_PATTERN = r"^(zh|en)$"


class MatchSearch(BaseModel):
    text: Annotated[str, Field(min_length=1, max_length=MAX_MATCH_TEXT)]
    page: Annotated[int, Field(ge=1)] | None = None


class MatchChoice(BaseModel):
    page: Annotated[int, Field(ge=1)]
    start: Annotated[int, Field(ge=0)] | None = None
    text: Annotated[str, Field(min_length=1, max_length=MAX_MATCH_TEXT)] | None = None
    quads: list[tuple[float, float, float, float]] | None = Field(
        default=None, min_length=1, max_length=MAX_SELECTION_QUADS
    )


class VersionPreviewOptions(BaseModel):
    language: str = Field(default="en", pattern=VERSION_PREVIEW_LANGUAGE_PATTERN)


class VersionPreviewGeneration(VersionPreviewOptions):
    regenerate: bool = False


class MigrationOptions(VersionPreviewOptions):
    model: VersionSuggestionModel = VersionSuggestionModel.MAX


class MigrationPreview(MigrationOptions):
    searches: dict[str, MatchSearch] = Field(default_factory=dict, max_length=500)
    recommend: bool = False


class MigrationRevision(BaseModel):
    source_revision: str
    target_revision: str


class MigrationCommit(MigrationPreview, MigrationRevision):
    choices: dict[str, MatchChoice] = Field(max_length=500)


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


def _migration(item_id: str, source_id: str, target_id: str, body: MigrationPreview):
    repository = _pair(item_id, source_id, target_id)
    attachments = LiteratureAttachmentContent(repository)
    records = AttachmentRecords(attachments, repository)
    source_target = RecordTarget(RecordOwner.LITERATURE_ATTACHMENT, item_id, source_id)
    target_target = RecordTarget(RecordOwner.LITERATURE_ATTACHMENT, item_id, target_id)
    try:
        source = records.peek_target(source_target)
        target = (
            records.snapshot_target(target_target)
            if isinstance(body, MigrationCommit)
            else records.peek_target(target_target)
        )
        payload, _, revision = attachments.read_attachment(item_id, target_id, read_only=True)
        if target.source_revision != revision:
            raise HTTPException(409, detail={"code": "revision_conflict"})
        if isinstance(body, MigrationCommit) and (
            source.record_revision != body.source_revision
            or target.record_revision != body.target_revision
        ):
            raise HTTPException(409, detail={"code": "revision_conflict"})
        count = pdf_document_info(payload).page_count if source.records["marks"] else 0
        numbers = (
            range(1, count + 1)
            if count <= MAX_MIGRATION_PAGES
            else sorted(
                {
                    search.page
                    for search in body.searches.values()
                    if search.page is not None and search.page <= count
                }
            )
        )
        layouts = tuple(pdf_page_layouts(payload, numbers)) if numbers else ()
        target_text = (
            pdf_document_text(payload)
            if count
            and (body.recommend or count > MAX_MIGRATION_PAGES)
            and not isinstance(body, MigrationCommit)
            else ()
        )
        searches = {key: search.model_dump() for key, search in body.searches.items()}
        entries = migration_entries(
            source,
            target,
            layouts,
            searches,
            allow_automatic=count <= MAX_MIGRATION_PAGES,
            text_pages=tuple(enumerate(target_text, 1)),
        )
    except (PdfDocumentError, ContentError) as error:
        raise HTTPException(422, detail={"code": "LITERATURE_MIGRATION_UNAVAILABLE"}) from error
    return records, source, target, entries, payload, layouts, target_text


def _selected_locations(choices, payload, layouts):
    by_page = {page.page: page for page in layouts}
    additional = {}
    for mark_id, choice in choices.items():
        if choice.text is None:
            if choice.start is None or choice.quads is not None:
                raise ValueError("migration_location_changed")
            continue
        if choice.quads is not None:
            digest = f"{REVISION_PREFIX}{hashlib.sha256(choice.text.encode()).hexdigest()}"
            locator = {"page": choice.page, "quads": choice.quads, "text_length": len(choice.text)}
            resolved = resolve_pdf_selection(payload, locator, digest)
            if not same_selection_text(choice.text, resolved):
                raise ValueError("migration_location_changed")
            additional[mark_id] = {
                "page": choice.page,
                "text": choice.text,
                "quads": [list(quad) for quad in choice.quads],
            }
        else:
            if choice.page not in by_page:
                by_page[choice.page] = next(pdf_page_layouts(payload, [choice.page]))
            matches = find_locations([by_page[choice.page]], choice.text, choice.page)
            match = next(
                (
                    location
                    for location in matches
                    if location["start"] == choice.start and location["precise"]
                ),
                None,
            )
            if match is None:
                raise ValueError("migration_location_changed")
            additional[mark_id] = match
    return additional


def _commit_copies(records, source, target, updated, copied):
    if not copied:
        return
    if records.peek_target(source.record_target).record_revision != source.record_revision:
        raise ContentError("revision_conflict")
    records.commit_target(
        target.record_target, updated, target.record_revision, target.source_revision
    )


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
        return content_changes(*comparison_text(previous, updated))

    @app.get(f"{base}/{{source_id}}/{{target_id}}/saved-preview")
    def saved_preview(
        item_id: str,
        source_id: str,
        target_id: str,
        request: Request,
        language: Annotated[str, Query(pattern=VERSION_PREVIEW_LANGUAGE_PATTERN)] = "en",
    ) -> dict[str, Any] | None:
        owner = request_owner_id(request)
        repository, _, _, revisions = comparison_files(item_id, source_id, target_id)
        if not revisions:
            return None
        key = VersionPreviewKey(
            owner, source_id, target_id, language, revisions["original"], revisions["updated"]
        )
        return repository.version_preview(key)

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
            if saved is not None and not body.regenerate:
                return saved
            previous, updated = await run_in_threadpool(comparison_text, previous_pdf, updated_pdf)
            local = await run_in_threadpool(content_changes, previous, updated)
            generated = None
            if model is not None and activities is not None and local["state"] == "changed":
                try:
                    with activities.enter(ActivityDomain.ACTION, root=True):
                        generated = await generate_preview(
                            previous,
                            updated,
                            local,
                            model,
                            owner=owner,
                            user=request_user_id(request),
                            language=body.language,
                        )
                except MaintenanceActive:
                    pass
            if generated is None and local["state"] != "unchanged":
                if body.regenerate:
                    raise HTTPException(502, detail={"code": "LITERATURE_VERSION_PREVIEW_FAILED"})
                return local
            result = {**local, **(generated or {}), "revisions": revisions, "saved": True}
            return await run_in_threadpool(
                repository.save_version_preview, key, result, regenerate=body.regenerate
            )

    async def assess_migration(
        item_id: str, source_id: str, target_id: str, body: MigrationPreview, request: Request
    ):
        records, source, target, entries, _, layouts, updated = await run_in_threadpool(
            _migration, item_id, source_id, target_id, body
        )
        analysis = None
        if body.recommend:
            analysis = {
                "checked": 0,
                "total": sum(entry["state"] != "migrated" for entry in entries),
            }
            if model is not None and activities is not None and analysis["total"]:

                def previous_text():
                    attachments = LiteratureAttachmentContent(_pair(item_id, source_id, target_id))
                    payload, _, revision = attachments.read_attachment(
                        item_id, source_id, read_only=True
                    )
                    if source.source_revision != revision:
                        raise HTTPException(409, detail={"code": "revision_conflict"})
                    return pdf_document_text(payload)

                try:
                    with activities.enter(ActivityDomain.ACTION, root=True):
                        previous = await activities.to_thread(ActivityDomain.ACTION, previous_text)
                        analysis = await recommend_migration(
                            entries,
                            previous,
                            updated,
                            layouts,
                            model,
                            owner=request_owner_id(request),
                            user=request_user_id(request),
                            language=body.language,
                            model_key=body.model,
                        )
                except (ContentError, PdfDocumentError, MaintenanceActive):
                    pass  # Exact matches and locally verified navigation remain available.
            analysis = {**analysis, "model": body.model}
        return records, source, target, entries, analysis

    @app.post(f"{base}/{{source_id}}/{{target_id}}/migration-preview")
    async def preview_migration(
        item_id: str, source_id: str, target_id: str, body: MigrationPreview, request: Request
    ):
        _, source, target, entries, analysis = await assess_migration(
            item_id, source_id, target_id, body, request
        )
        return {
            "source_revision": source.record_revision,
            "target_revision": target.record_revision,
            "entries": entries,
            "analysis": analysis,
        }

    @app.post(f"{base}/{{source_id}}/{{target_id}}/auto-migrate")
    async def auto_migrate(
        item_id: str, source_id: str, target_id: str, body: MigrationOptions, request: Request
    ):
        records, source, target, entries, _ = await assess_migration(
            item_id,
            source_id,
            target_id,
            MigrationPreview(recommend=True, **body.model_dump()),
            request,
        )
        locations = automatic_locations(entries)
        updated, copied = copy_migration(source, target, entries, locations, additional=locations)
        try:
            await run_in_threadpool(_commit_copies, records, source, target, updated, copied)
        except ContentError as error:
            raise HTTPException(409, detail={"code": "revision_conflict"}) from error
        return {
            "copied": copied,
            "comments": len(updated["comments"]) - len(target.records["comments"]),
            "skipped": sum(entry["state"] != "migrated" for entry in entries) - copied,
        }

    @app.post(f"{base}/{{source_id}}/{{target_id}}/migrate")
    def migrate(item_id: str, source_id: str, target_id: str, body: MigrationCommit):
        records, source, target, entries, payload, layouts, _ = _migration(
            item_id, source_id, target_id, body
        )
        try:
            additional = _selected_locations(body.choices, payload, layouts)
            updated, copied = copy_migration(
                source,
                target,
                entries,
                {key: choice.model_dump() for key, choice in body.choices.items()},
                additional=additional,
            )
            _commit_copies(records, source, target, updated, copied)
        except (
            ContentError,
            PdfDocumentError,
            PdfSelectionError,
            StopIteration,
            ValueError,
        ) as error:
            raise HTTPException(409, detail={"code": "revision_conflict"}) from error
        return {"copied": copied}

    @app.post(f"{base}/{{source_id}}/{{target_id}}/reset-migration")
    def reset(item_id: str, source_id: str, target_id: str, body: MigrationRevision):
        repository = _pair(item_id, source_id, target_id)
        records = AttachmentRecords(LiteratureAttachmentContent(repository), repository)
        source_target = RecordTarget(RecordOwner.LITERATURE_ATTACHMENT, item_id, source_id)
        target_target = RecordTarget(RecordOwner.LITERATURE_ATTACHMENT, item_id, target_id)
        try:
            source = records.peek_target(source_target)
            target = records.peek_target(target_target)
            if (
                source.record_revision != body.source_revision
                or target.record_revision != body.target_revision
            ):
                raise ContentError("revision_conflict")
            updated, removed = reset_migration(source, target)
            if removed:
                records.commit_target(
                    target_target, updated, target.record_revision, target.source_revision
                )
        except ContentError as error:
            raise HTTPException(409, detail={"code": "revision_conflict"}) from error
        return {"removed": removed}
