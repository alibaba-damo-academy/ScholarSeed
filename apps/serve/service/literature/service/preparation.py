"""Prepare missing review cards inside Serve from an authorized task workspace."""

from __future__ import annotations

import asyncio
import json
import sqlite3
from collections.abc import Callable
from functools import partial
from hashlib import sha256
from pathlib import Path
from uuid import uuid4
from weakref import WeakValueDictionary

from service.assistant.service.actions import AssistantActionService
from service.literature.domain.material import (
    DOCUMENT_MAX_BYTES,
    MATERIAL_REQUEST,
    material_result,
    material_source,
    review_source_digest,
)
from service.literature.persistence.files import (
    read_scoped_file,
    scoped_workspace_path,
    write_reading_bundle,
)
from service.literature.service.atomic import material_asset, prepare_abstract, prepare_pdf
from service.literature.service.comprehension import (
    EXTRACTION_INCOMPLETE,
    ComprehensionError,
    ReadingClient,
    ReadingInput,
)
from service.literature.service.fulltexts import ManagedFulltexts
from service.literature.service.result import (
    AUTHORIZATION_ARTIFACT_PREFIX,
    AUTHORIZATION_PAPER_PREFIX,
    SEARCH_MAX_PAPERS,
)
from service.literature.service.reuse import SELECTED_MAX_BYTES, SELECTED_PAPERS
from service.paths import SERVICE_BUNDLED_SKILLS_DIR
from service.platform.activity import Activities, ActivityDomain
from service.platform.citations import CitationSourceChanged, PdfIndex

MODEL_CONFIG = (
    SERVICE_BUNDLED_SKILLS_DIR / "literature-review" / "config" / "model_config.fast.json"
)


def processing_model() -> str:
    settings = json.loads(MODEL_CONFIG.read_text(encoding="utf-8"))
    model = settings.get("stages", {}).get("processing", {}).get("model")
    if not isinstance(model, str) or not model:
        raise ValueError("review_processing_model_missing")
    return model


class ReviewMaterials:
    def __init__(
        self,
        database: Path,
        actions: AssistantActionService,
        activities: Activities,
        *,
        parse_index: Callable[[bytes], PdfIndex],
    ):
        self.database = database
        self._parse_index = parse_index
        self.actions = actions
        self._finish_thread = partial(activities.finish_thread, ActivityDomain.BRIDGE)
        self.extractions: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()
        self.precise_admissions: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()
        self._model_key: str | None = None
        self._model_lock = asyncio.Lock()
        # Bound simultaneous PDF decoding and model calls across review workspaces.
        self.slots = asyncio.Semaphore(4)

    async def _prepare_pdf(
        self, payload: bytes, title: str, abstract: str = "", language: str = "en"
    ) -> ReadingInput:
        return await self._finish_thread(
            prepare_pdf,
            payload,
            title,
            abstract,
            language=language,
            database=self.database,
            parse_index=self._parse_index,
        )

    def _reading_client(self, live, paper_id, source, require_current):
        action_id = uuid4().hex

        async def invoke(compiled, number):
            await require_current()
            if self._model_key is None:
                async with self._model_lock:
                    if self._model_key is None:
                        self._model_key = await self._finish_thread(processing_model)
                await require_current()
            attempt = f"{action_id}-{number}"
            record = await self.actions.invoke_compiled(
                owner_id=live.user_id,
                client_action_id=attempt,
                client_attempt_id=attempt,
                retry_of_attempt_id=None,
                project_id=live.project_id or "",
                source_id=paper_id,
                source_revision=source.snapshot["source_revision"],
                evidence_hash=sha256(compiled.input_text.encode()).hexdigest(),
                compiled=compiled,
                model_key=self._model_key,
            )
            await require_current()
            return record

        return ReadingClient(source, invoke)

    async def precise_asset(
        self, live, paper_id, revision, language, title, payload, require_current
    ):
        admission = self.precise_admissions.setdefault(revision, asyncio.Lock())
        async with admission, self.slots:
            await require_current()
            source = await self._prepare_pdf(payload, title, language=language)
            if source.snapshot["source_revision"] != revision:
                raise CitationSourceChanged("precise_l1_source_invalid")
            lock = self.extractions.setdefault(revision, asyncio.Lock())
            async with lock:
                await require_current()
                return await material_asset(
                    source,
                    self._reading_client(live, paper_id, source, require_current),
                    database=self.database,
                    require_current=require_current,
                    run_in_thread=self._finish_thread,
                )

    async def prepare(self, live, workspace, require_current, authorize, context):
        require_current()
        requests = json.loads(
            await self._read(live, workspace, MATERIAL_REQUEST, SELECTED_MAX_BYTES)
        )
        papers = json.loads(await self._read(live, workspace, SELECTED_PAPERS, SELECTED_MAX_BYTES))
        if (
            not isinstance(requests, dict)
            or len(requests) > SEARCH_MAX_PAPERS
            or not isinstance(papers, dict)
        ):
            raise ValueError("review_material_request_invalid")

        async def prepare_one(pid, revision):
            try:
                async with self.slots:
                    require_current()
                    await self._prepare_paper(
                        live,
                        workspace,
                        context,
                        require_current,
                        authorize,
                        pid,
                        papers.get(pid),
                        revision,
                    )
            except PermissionError:
                require_current()
                return "review_material_not_authorized"
            except ComprehensionError as exc:
                return exc.code
            except (OSError, sqlite3.Error, ValueError) as exc:
                return str(exc) if isinstance(exc, ValueError) else type(exc).__name__
            return None

        tasks = [
            asyncio.create_task(prepare_one(pid, revision)) for pid, revision in requests.items()
        ]
        batch = asyncio.gather(*tasks)
        try:
            # Keep cancellation of the children under the batch owner's control.
            await asyncio.wait((batch,))
            results = batch.result()
        except BaseException:
            for task in tasks:
                if not task.done() and not task.cancelling():
                    task.cancel()
            # Keep ownership of the remaining actions until their cleanup finishes,
            # even if the request is cancelled again during shutdown.
            joined = asyncio.gather(batch, *tasks, return_exceptions=True)
            cancellation = None
            while not joined.done():
                try:
                    await asyncio.shield(joined)
                except asyncio.CancelledError as error:
                    cancellation = error
            if cancellation is not None:
                raise cancellation
            raise
        require_current()
        failures = {pid: error for pid, error in zip(requests, results, strict=True) if error}
        completed = [pid for pid in requests if pid not in failures]
        return {
            "ok": not failures,
            "completed": completed,
            "failures": failures,
            "next_action": "Resume workflow evidence --from processing to collect completed cards and inspect failures.",
        }

    async def _read(self, live, workspace, name, limit):
        return await self._finish_thread(
            read_scoped_file,
            live.runtime_workdir,
            scoped_workspace_path(workspace, name),
            limit,
        )

    async def _write_result(self, live, workspace, pid, result):
        await self._finish_thread(
            write_reading_bundle,
            live.runtime_workdir,
            scoped_workspace_path(workspace, material_result(pid)),
            json.dumps(result).encode(),
        )

    async def _prepare_paper(
        self, live, workspace, context, require_current, authorize, pid, paper, revision
    ):
        if not isinstance(paper, dict) or not isinstance(revision, str):
            raise ValueError("review_material_source_invalid")
        record_digest = review_source_digest(pid, paper)
        library_refs = paper.get("library_refs", [])
        if not isinstance(library_refs, list) or not all(
            isinstance(ref, str) for ref in library_refs
        ):
            raise ValueError("review_library_references_invalid")

        async def check():
            require_current()
            await authorize(
                AUTHORIZATION_PAPER_PREFIX + pid,
                AUTHORIZATION_ARTIFACT_PREFIX + record_digest,
                tuple(library_refs),
            )
            require_current()

        await check()
        title, abstract = paper.get("title") or "", paper.get("abstract") or ""
        payload = None
        managed = None
        if revision:
            expected = (paper.get("local_source") or {}).get("sha256")
            if expected and expected != revision:
                raise ValueError("local_source_revision_mismatch")
            payload = await self._read(
                live, workspace, material_source(revision), DOCUMENT_MAX_BYTES
            )
            if sha256(payload).hexdigest() != revision:
                raise ValueError("review_material_source_changed")
        if context is not None and context.project_id:
            managed = await self._finish_thread(
                ManagedFulltexts().managed_fulltext_document,
                context.project_id,
                pid,
                task_context=context,
            )
            if managed is not None and (
                not revision or managed.revision.removeprefix("sha256:") == revision
            ):
                payload = managed.payload
            else:
                managed = None
        local_revision = (paper.get("local_source") or {}).get("sha256")
        if local_revision and payload is not None and sha256(payload).hexdigest() != local_revision:
            raise ValueError("local_source_revision_mismatch")
        verified = managed is not None or bool(revision and local_revision == revision)
        await check()
        source = (
            await self._prepare_pdf(
                payload,
                title if verified else "",
                abstract if verified else "",
            )
            if payload is not None
            else prepare_abstract(title, abstract)
        )
        await check()

        # Only product-bound source identities may associate external identifiers with
        # stored PDF bytes. Other task-supplied bytes still reuse L1 by content hash.
        binding = {
            "source_digest": record_digest,
            "pdf_sha256": revision,
            "source_revision": source.snapshot["source_revision"],
        }
        try:
            lock = self.extractions.setdefault(source.snapshot["source_revision"], asyncio.Lock())
            async with lock:
                await check()
                try:
                    previous = json.loads(
                        await self._read(live, workspace, material_result(pid), SELECTED_MAX_BYTES)
                    )
                except FileNotFoundError:
                    previous = {}
                if (
                    isinstance(previous, dict)
                    and previous.get("failure")
                    and all(previous.get(k) == v for k, v in binding.items())
                ):
                    raise ComprehensionError(previous["failure"])
                try:
                    asset = await material_asset(
                        source,
                        self._reading_client(live, pid, source, check),
                        database=self.database,
                        paper=paper if verified else None,
                        pdf_payload=payload,
                        paper_type=(
                            (paper.get("paper_type") or "") if verified or payload is None else ""
                        ),
                        require_current=check,
                        run_in_thread=self._finish_thread,
                    )
                except ComprehensionError as error:
                    if payload is not None or error.code != EXTRACTION_INCOMPLETE:
                        await check()
                        await self._write_result(
                            live,
                            workspace,
                            pid,
                            {
                                **binding,
                                "failure": error.code,
                                "errors": error.diagnostics.get("l1", {})
                                .get("extraction_quality", {})
                                .get("errors", []),
                            },
                        )
                    raise
            fields = {
                **asset["l1"],
                "asset_revision": asset["revision"],
                "source_coverage": asset["metadata"]["coverage"],
            }
        except ComprehensionError as error:
            if payload is not None or error.code != EXTRACTION_INCOMPLETE:
                raise
            fields = {
                "card": {"abstract": abstract},
                "reading_depth": "abstract_only",
                "source_coverage": source.coverage,
                "extraction_notice": error.code,
            }
        await check()
        card = {
            **fields,
            "paperId": pid,
            "title": title,
            "abstract": abstract,
            "authors": paper.get("authors") or [],
            "year": paper.get("year"),
            "has_parse_dict": payload is not None,
        }
        result = {**binding, "card": card}
        if managed is not None or payload is None:
            result["source_info"] = {
                "info_type": "origin_pdf" if managed is not None else "abstract",
                "sentences": source.content,
                "parse_report": {
                    "source_sha256": source.snapshot["source_revision"].removeprefix("sha256:"),
                    "source_coverage": source.coverage,
                },
            }
        await self._write_result(live, workspace, pid, result)
