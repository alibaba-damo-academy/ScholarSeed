"""Prepare L1 evidence for an authorized precise-search download."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable
from functools import partial
from hashlib import sha256
from pathlib import Path, PurePosixPath

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.responses import JSONResponse
from starlette.status import (
    HTTP_400_BAD_REQUEST,
    HTTP_403_FORBIDDEN,
    HTTP_500_INTERNAL_SERVER_ERROR,
)

from service.assistant.service.authorization import FulltextAuthorizer, task_authorization_policy
from service.chat.api.bridge import bridge_caller, session_bridge_admission
from service.chat.service.sessions import SessionService
from service.chat.service.tasks import verified_authorization_context
from service.literature.domain.material import DOCUMENT_MAX_BYTES
from service.literature.persistence.files import (
    payload_revision,
    read_scoped_file,
    scoped_relative,
    scoped_workspace_path,
    write_reading_bundle,
)
from service.literature.service.comprehension import (
    INPUT_TOO_LARGE,
    INPUT_UNAVAILABLE,
    ComprehensionError,
)
from service.literature.service.fulltexts import PAPER_REF_PREFIX, ManagedFulltexts
from service.literature.service.preparation import ReviewMaterials
from service.literature.service.result import (
    DOWNLOAD_MANIFEST_FILE,
    DOWNLOADED_STATUS,
    MANAGED_STORAGE,
    SEARCH_FILE_BYTES,
)
from service.literature.service.reuse import BUNDLE_MAX_BYTES
from service.platform.activity import Activities, ActivityDomain
from service.platform.bridge import LITERATURE_L1_ROUTE, LiteratureL1
from service.platform.citations import CitationDocument, CitationSourceChanged
from service.platform.context import ProductTaskType

DOWNLOAD_PAPERS = ("downloads", "papers")
L1_BUNDLE_DIRECTORY = "work-reading/l1"
L1_SOURCE_INVALID = "precise_l1_source_invalid"
L1_ACCESS_DENIED = "precise_l1_access_denied"
L1_PREPARATION_FAILED = "precise_l1_preparation_failed"
L1_GENERATION_FAILED = "precise_l1_generation_failed"
L1_BUNDLE_TOO_LARGE = "precise_l1_bundle_too_large"
L1_WRITE_FAILED = "precise_l1_write_failed"


def precise_source(
    workdir: Path,
    workspace: str,
    paper_id: str,
    revision: str,
    managed: Callable[[str], CitationDocument | None],
) -> tuple[bytes, str]:
    manifest = json.loads(
        read_scoped_file(
            workdir, scoped_workspace_path(workspace, DOWNLOAD_MANIFEST_FILE), SEARCH_FILE_BYTES
        )
    )
    papers = manifest.get("papers") if isinstance(manifest, dict) else None
    if not isinstance(papers, list):
        raise ValueError(L1_SOURCE_INVALID)
    entries = [
        entry for entry in papers if isinstance(entry, dict) and entry.get("paper_id") == paper_id
    ]
    if len(entries) != 1 or entries[0].get("status") != DOWNLOADED_STATUS:
        raise ValueError(L1_SOURCE_INVALID)
    entry = entries[0]
    if entry.get("storage") == MANAGED_STORAGE:
        if (
            entry.get("ref") != PAPER_REF_PREFIX + paper_id
            or entry.get("revision") != revision
            or entry.get("file_path") is not None
        ):
            raise ValueError(L1_SOURCE_INVALID)
        document = managed(paper_id)
        if document is None or document.revision != revision:
            raise ValueError(L1_SOURCE_INVALID)
        payload, title = document.payload, document.title
    else:
        relative = entry.get("file_path")
        if entry.get("storage") not in (None, "run") or not isinstance(relative, str):
            raise ValueError(L1_SOURCE_INVALID)
        relative = scoped_relative(relative)
        parts = PurePosixPath(relative).parts
        if parts[: len(DOWNLOAD_PAPERS)] != DOWNLOAD_PAPERS:
            raise ValueError(L1_SOURCE_INVALID)
        payload = read_scoped_file(
            workdir, scoped_workspace_path(workspace, relative), DOCUMENT_MAX_BYTES
        )
        title = entry.get("title")
    if (
        len(payload) > DOCUMENT_MAX_BYTES
        or not payload.startswith(b"%PDF-")
        or payload_revision(payload) != revision
    ):
        raise ValueError(L1_SOURCE_INVALID)
    return payload, title if isinstance(title, str) else ""


def register_precise_l1_routes(
    app: FastAPI,
    sessions: SessionService,
    authorizer: FulltextAuthorizer,
    materials: ReviewMaterials,
    *,
    activities: Activities,
) -> APIRouter:
    router = APIRouter(dependencies=[Depends(session_bridge_admission(sessions, activities))])
    task_type = ProductTaskType.PRECISE_SEARCH
    policy = task_authorization_policy(task_type.value)
    if policy is None:
        raise RuntimeError("precise_l1_authorization_policy_missing")
    fulltexts = ManagedFulltexts()

    @router.post(LITERATURE_L1_ROUTE)
    async def prepare_l1(request: Request) -> JSONResponse:
        live = bridge_caller(request, sessions)
        if live is None or not live.publication_turn_id:
            return JSONResponse({"ok": False, "error": L1_ACCESS_DENIED}, HTTP_403_FORBIDDEN)
        turn, snapshot = live.publication_turn_id, live.active_assistant_snapshot_id
        client_turn = live.active_product_turn_id
        lease = live.active_task_lease
        try:
            query = LiteratureL1.model_validate_json(await request.body())
        except ValueError:
            return JSONResponse({"ok": False, "error": L1_SOURCE_INVALID}, HTTP_400_BAD_REQUEST)
        try:
            ctx = verified_authorization_context(live, task_type, workspace=query.run)
        except ValueError:
            ctx = None
        if ctx is None:
            return JSONResponse({"ok": False, "error": L1_ACCESS_DENIED}, HTTP_403_FORBIDDEN)

        def current_turn() -> None:
            if (
                sessions.bridge_caller(live.id) is not live
                or live.publication_turn_id != turn
                or live.active_assistant_snapshot_id != snapshot
                or live.active_product_turn_id != client_turn
                or live.active_task_lease is not lease
                or verified_authorization_context(live, task_type, workspace=query.run) != ctx
            ):
                raise ValueError(L1_ACCESS_DENIED)

        async def require_current() -> None:
            try:
                current_turn()
                await activities.to_thread(
                    ActivityDomain.BRIDGE,
                    authorizer.require,
                    session_id=live.id,
                    snapshot_id=snapshot,
                    turn_id=turn,
                    authorization_type=policy.authorization_type,
                    ref_id=PAPER_REF_PREFIX + query.paper_id,
                    client_turn_id=client_turn,
                    task_context=ctx,
                )
                current_turn()
            except ValueError as error:
                raise PermissionError(L1_ACCESS_DENIED) from error

        try:
            await require_current()
            try:
                payload, title = await activities.to_thread(
                    ActivityDomain.BRIDGE,
                    precise_source,
                    live.runtime_workdir,
                    ctx.workspace,
                    query.paper_id,
                    query.revision,
                    partial(fulltexts.managed_fulltext_document, ctx.project_id, task_context=ctx),
                )
            except PermissionError:
                raise
            except (OSError, ValueError):
                return JSONResponse({"ok": False, "error": L1_SOURCE_INVALID}, HTTP_400_BAD_REQUEST)
            await require_current()
            asset = await materials.precise_asset(
                live,
                query.paper_id,
                query.revision,
                query.language,
                title,
                payload,
                require_current,
            )
            bundle = json.dumps(asset, ensure_ascii=False).encode("utf-8")
            if len(bundle) > BUNDLE_MAX_BYTES:
                return JSONResponse(
                    {"ok": False, "error": L1_BUNDLE_TOO_LARGE}, HTTP_400_BAD_REQUEST
                )
            identifier = sha256(
                f"{query.paper_id}\0{query.revision}\0{query.language}".encode()
            ).hexdigest()
            relative = scoped_relative(L1_BUNDLE_DIRECTORY, f"{identifier}.json")
            await require_current()
            try:
                await activities.to_thread(
                    ActivityDomain.BRIDGE,
                    write_reading_bundle,
                    live.runtime_workdir,
                    scoped_workspace_path(ctx.workspace, relative),
                    bundle,
                )
            except OSError:
                return JSONResponse(
                    {"ok": False, "error": L1_WRITE_FAILED}, HTTP_500_INTERNAL_SERVER_ERROR
                )
            await require_current()
        except PermissionError:
            return JSONResponse({"ok": False, "error": L1_ACCESS_DENIED}, HTTP_403_FORBIDDEN)
        except CitationSourceChanged:
            return JSONResponse({"ok": False, "error": L1_SOURCE_INVALID}, HTTP_400_BAD_REQUEST)
        except ComprehensionError as error:
            if error.code in {INPUT_TOO_LARGE, INPUT_UNAVAILABLE}:
                return JSONResponse({"ok": False, "error": error.code}, HTTP_400_BAD_REQUEST)
            return JSONResponse(
                {"ok": False, "error": L1_GENERATION_FAILED}, HTTP_500_INTERNAL_SERVER_ERROR
            )
        except (OSError, sqlite3.Error, ValueError):
            return JSONResponse(
                {"ok": False, "error": L1_PREPARATION_FAILED}, HTTP_500_INTERNAL_SERVER_ERROR
            )
        return JSONResponse(
            {
                "ok": True,
                "paper_id": query.paper_id,
                "revision": query.revision,
                "bundle": relative,
                "bundle_sha256": sha256(bundle).hexdigest(),
            }
        )

    app.include_router(router)
    return router
