"""Prepare missing review cards inside Serve from an authorized task workspace."""

from __future__ import annotations

import asyncio
import json
import sqlite3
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

MODEL_CONFIG = (
    SERVICE_BUNDLED_SKILLS_DIR / "literature-review" / "config" / "model_config.fast.json"
)


class ReviewMaterials:
    def __init__(self, database: Path, actions: AssistantActionService, activities: Activities):
        self.database = database
        self.actions = actions
        self._finish_thread = partial(activities.finish_thread, ActivityDomain.BRIDGE)
        self.extractions: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()
        # Bound simultaneous PDF decoding and model calls across review workspaces.
        self.slots = asyncio.Semaphore(4)

    async def precise_asset(self, live, paper_id, language, title, payload, require_current):
        async with self.slots:
            require_current()
            source = await self._finish_thread(
                prepare_pdf,
                payload,
                title,
                language=language,
                database=self.database,
            )
            revision = source.snapshot["source_revision"]
            action_id = uuid4().hex
            model_key = None

            async def invoke(compiled, number):
                nonlocal model_key
                require_current()
                if model_key is None:
                    settings = json.loads(MODEL_CONFIG.read_text(encoding="utf-8"))
                    configured = settings.get("stages", {}).get("processing", {}).get("model")
                    if not isinstance(configured, str) or not configured:
                        raise ValueError("review_processing_model_missing")
                    model_key = configured
                attempt = f"{action_id}-{number}"
                record = await self.actions.invoke_compiled(
                    owner_id=live.user_id,
                    client_action_id=attempt,
                    client_attempt_id=attempt,
                    retry_of_attempt_id=None,
                    project_id=live.project_id or "",
                    source_id=paper_id,
                    source_revision=revision,
                    evidence_hash=sha256(compiled.input_text.encode()).hexdigest(),
                    compiled=compiled,
                    model_key=model_key,
                )
                require_current()
                return record

            lock = self.extractions.setdefault(revision, asyncio.Lock())
            async with lock:
                require_current()
                return await material_asset(
                    source,
                    ReadingClient(source, invoke),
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

        def check():
            require_current()
            authorize(
                AUTHORIZATION_PAPER_PREFIX + pid,
                AUTHORIZATION_ARTIFACT_PREFIX + record_digest,
                tuple(library_refs),
            )

        check()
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
        check()
        source = (
            await self._finish_thread(
                prepare_pdf,
                payload,
                title if verified else "",
                abstract if verified else "",
                database=self.database,
            )
            if payload is not None
            else prepare_abstract(title, abstract)
        )
        check()
        action_id = uuid4().hex
        model_key = None

        async def invoke(compiled, number):
            nonlocal model_key
            check()
            if model_key is None:
                settings = json.loads(MODEL_CONFIG.read_text(encoding="utf-8"))
                model_key = settings.get("stages", {}).get("processing", {}).get("model")
                if not isinstance(model_key, str) or not model_key:
                    raise ValueError("review_processing_model_missing")
            attempt = f"{action_id}-{number}"
            record = await self.actions.invoke_compiled(
                owner_id=live.user_id,
                client_action_id=attempt,
                client_attempt_id=attempt,
                retry_of_attempt_id=None,
                project_id=live.project_id or "",
                source_id=pid,
                source_revision=source.snapshot["source_revision"],
                evidence_hash=sha256(compiled.input_text.encode()).hexdigest(),
                compiled=compiled,
                model_key=model_key,
            )
            check()
            return record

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
                check()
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
                        ReadingClient(source, invoke),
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
                        check()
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
        check()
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
