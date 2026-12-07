"""Diagnostic bundle export and standalone problem-report submission."""

from __future__ import annotations

import json
import logging
import os
from hashlib import sha256

from fastapi import APIRouter, Depends, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import JSONResponse, Response
from pydantic import ValidationError
from starlette.status import (
    HTTP_403_FORBIDDEN,
    HTTP_404_NOT_FOUND,
    HTTP_422_UNPROCESSABLE_CONTENT,
    HTTP_503_SERVICE_UNAVAILABLE,
)

from damoatrace.recording.diagnostics import DIAGNOSTIC_MEDIA_TYPE
from scholarseed_runtime.contract.session import RuntimeExecutionThread
from service.chat.api.bridge import (
    bridge_caller,
    callback_headers,
    invalid_bridge_request,
    session_bridge_admission,
)
from service.chat.constants import (
    PRODUCT_EVENT_TURN_FAILED,
    PRODUCT_EVENT_TURN_INTERRUPTED,
    PRODUCT_EVENT_TURN_UNKNOWN,
    PRODUCT_INTERACTION_MANUAL,
)
from service.chat.persistence.catalog import (
    HilStatus,
    SessionAccessError,
    SessionCatalogStore,
    SessionPrincipal,
    SessionStateConflictError,
)
from service.chat.persistence.events import ProductEventStore
from service.chat.runtime.composition import LiveSessionService
from service.chat.service.diagnostics import DIAGNOSTIC_FILENAME, export_diagnostics
from service.chat.service.feedback import (
    MAX_FEEDBACK_EXECUTION_THREADS,
    MAX_HOST_DIAGNOSTICS_SIZE,
    MAX_IMAGE_SIZE,
    MAX_IMAGES,
    MAX_IMAGES_TOTAL_SIZE,
    MAX_RECORDING_REPORT_SIZE,
    FeedbackImage,
    FeedbackService,
    FeedbackSubmission,
    FeedbackValidationError,
    ThreadEvidenceStatus,
    session_error_summary,
    session_thread_history,
)
from service.chat.service.sessions import SessionService
from service.identity.service.skill_credentials import (
    SKILL_API_KEY_ENV,
    SkillCredentialService,
)
from service.identity.utils import (
    HOST_PROCESS_KEY_ENV,
    bearer_or_cookie,
    request_owner_id,
    request_user_id,
    require_host_process,
)
from service.platform.activity import Activities, ActivityDomain, MaintenanceActive
from service.platform.bridge import (
    BRIDGE_CALLBACK_TURN_HEADER,
    FEEDBACK_CLAIMED,
    FEEDBACK_INTERACTION,
    FEEDBACK_PREPARE,
    FEEDBACK_ROUTE_PREFIX,
    FEEDBACK_SUBMIT,
    FeedbackDraft,
    FeedbackPrepare,
    FeedbackReceipt,
)

logger = logging.getLogger(__name__)
FEEDBACK_BUNDLE_PATH = "/api/serve/feedback/bundle"

DEFAULT_IMAGE_MEDIA_TYPE = "application/octet-stream"
UNSPECIFIED_IMAGE_NAME = "screenshot.png"
RECORDING_REPORT_MEDIA_TYPE = "application/json"
HOST_DIAGNOSTICS_MEDIA_TYPE = "text/plain"
RECORDING_REPORT_SCHEMA_VERSION = 1
# 上游按 IP 限频, 超限是最可能被用户撞上的一种失败, 原样透出状态码让前端能给出
# 「稍后再试」而不是笼统的「提交失败」。
UPSTREAM_RATE_LIMITED = 429
FEEDBACK_CONFIRM_SECONDS = 600
FEEDBACK_CLAIM_PATH = "/api/serve/sessions/{session_id}/feedback/{request_id}/claim"


def previous_feedback_evidence(events: ProductEventStore, session_id: str, turn_id: str) -> dict:
    user_message = events.original_user_message_for_turn(session_id, turn_id)
    target = (
        events.continuation_terminal(session_id, through_seq=user_message.product_seq - 1)
        if user_message
        else ""
    )
    summary = session_error_summary(session_id, turn_id=target) if target else b""
    evidence = json.loads(summary)["events"] if summary else []
    if target and not evidence:
        terminals = events.turn_records(
            session_id,
            target,
            target,
            kinds=(
                PRODUCT_EVENT_TURN_FAILED,
                PRODUCT_EVENT_TURN_INTERRUPTED,
                PRODUCT_EVENT_TURN_UNKNOWN,
            ),
        )
        if terminals:
            terminal = terminals[-1]
            evidence = [{"kind": terminal.kind, "event_id": terminal.event_id}]
    return {
        "ok": True,
        "target_turn_id": target,
        "evidence_status": "available" if evidence else "unavailable",
        "evidence": evidence,
    }


def mount_feedback_bridge(
    app: FastAPI,
    sessions: SessionService,
    catalog: SessionCatalogStore,
    events: ProductEventStore,
    activities: Activities,
) -> APIRouter:
    router = APIRouter(dependencies=[Depends(session_bridge_admission(sessions, activities))])

    def denied() -> JSONResponse:
        return JSONResponse({"ok": False, "error": "bridge_access_denied"}, HTTP_403_FORBIDDEN)

    def active(request: Request):
        live = bridge_caller(request, sessions)
        if (
            live is None
            or not live.active_product_turn_id
            or not live.ledger.active_turn_id
            or callback_headers(request).get(BRIDGE_CALLBACK_TURN_HEADER)
            != live.ledger.active_turn_id
        ):
            return None
        return live, live.ledger.active_turn_id

    @router.post(FEEDBACK_ROUTE_PREFIX + FEEDBACK_PREPARE)
    async def prepare(request: Request):
        caller = active(request)
        if caller is None:
            return denied()
        live, turn_id = caller
        try:
            FeedbackPrepare.model_validate_json(await request.body())
        except ValidationError as error:
            return invalid_bridge_request(request, error)
        result = await activities.to_thread(
            ActivityDomain.BRIDGE, previous_feedback_evidence, events, live.id, turn_id
        )
        if active(request) != (live, turn_id):
            return denied()
        return result

    @router.post(FEEDBACK_ROUTE_PREFIX + FEEDBACK_SUBMIT)
    async def submit(request: Request):
        caller = active(request)
        if caller is None:
            return denied()
        live, turn_id = caller
        if not os.environ.get(HOST_PROCESS_KEY_ENV, "").strip():
            return {"ok": False, "status": "desktop_unavailable"}
        try:
            draft = FeedbackDraft.model_validate_json(await request.body())
        except ValidationError as error:
            return invalid_bridge_request(request, error)
        if active(request) != (live, turn_id):
            return denied()
        identity = json.dumps([live.id, live.active_product_turn_id])
        request_id = f"feedback-{sha256(identity.encode()).hexdigest()}"
        question = {
            "id": request_id,
            "question": draft.description,
            "presentation": {"kind": FEEDBACK_INTERACTION},
            PRODUCT_INTERACTION_MANUAL: True,
        }
        try:
            decision = await live.interactions.request_product_input(
                question, turn_id=turn_id, timeout_seconds=FEEDBACK_CONFIRM_SECONDS
            )
        except SessionStateConflictError:
            return {"ok": False, "status": "request_already_exists", "request_id": request_id}
        raw = decision.get("answers", {}).get(request_id)
        if raw is None:
            return {"ok": False, "status": "cancelled", "request_id": request_id}
        result = FeedbackReceipt.model_validate_json(raw)
        return {
            "ok": result.status == "submitted",
            "request_id": request_id,
            **result.model_dump(exclude_defaults=True),
        }

    @app.post(FEEDBACK_CLAIM_PATH, dependencies=[Depends(require_host_process)])
    async def claim(request: Request, session_id: str, request_id: str):
        try:
            catalog.require(session_id, SessionPrincipal(user_id=request_owner_id(request)))
            record = catalog.hil(request_id)
        except SessionAccessError as error:
            raise HTTPException(404, "feedback_request_not_found") from error
        live = sessions.bridge_caller(session_id)
        questions = record.payload.get("questions", [])
        if (
            live is None
            or record.session_id != session_id
            or record.vendor_turn_id != live.ledger.active_turn_id
            or record.status is not HilStatus.PENDING
            or len(questions) != 1
            or not isinstance(questions[0], dict)
            or questions[0].get("presentation") != {"kind": FEEDBACK_INTERACTION}
        ):
            raise HTTPException(409, "feedback_request_unavailable")
        if not catalog.update_pending_hil_decision(
            request_id, {FEEDBACK_CLAIMED: True}, only_if_empty=True
        ):
            raise HTTPException(409, "feedback_submission_in_progress")
        return {"ok": True}

    app.include_router(router)
    return router


def _total_exceeded_detail() -> str:
    """One wording for the aggregate cap, so route and service can't drift."""

    return f"images exceed {MAX_IMAGES_TOTAL_SIZE // (1024 * 1024)}MB in total"


def mount_feedback_routes(
    app: FastAPI,
    *,
    activities: Activities,
    feedback: FeedbackService,
    catalog: SessionCatalogStore,
    credentials: SkillCredentialService,
    runtime: LiveSessionService | None = None,
) -> None:
    """Expose the desktop feedback submit endpoint."""

    async def admit():
        try:
            lease = activities.enter(ActivityDomain.DIAGNOSTIC, root=True)
        except MaintenanceActive as error:
            raise HTTPException(503, "update_maintenance") from error
        with lease:
            yield

    admission = [Depends(admit)]

    @app.get("/api/serve/sessions/{session_id}/diagnostics", dependencies=admission)
    async def download_diagnostics(session_id: str, request: Request) -> Response:
        try:
            bundle = await activities.to_thread(
                ActivityDomain.DIAGNOSTIC,
                export_diagnostics,
                catalog,
                session_id=session_id,
                principal=SessionPrincipal(user_id=request_owner_id(request)),
            )
        except SessionAccessError as error:
            raise HTTPException(HTTP_404_NOT_FOUND, "session not found") from error
        except ValueError as error:
            raise HTTPException(HTTP_422_UNPROCESSABLE_CONTENT, str(error)) from error
        except OSError as error:
            raise HTTPException(HTTP_503_SERVICE_UNAVAILABLE, "trace export unavailable") from error
        return Response(
            bundle,
            media_type=DIAGNOSTIC_MEDIA_TYPE,
            headers={
                "Content-Disposition": f'attachment; filename="{DIAGNOSTIC_FILENAME}"',
                "Cache-Control": "no-store",
            },
        )

    def resolve_vendor_thread(session_id: str, owner: str) -> str | None:
        """Map the active product session to its Codex thread id.

        必须校归属: session_id 是前端传的, 不校就等于让任何登录用户填别人的
        会话 id, 把别人的对话打进自己的反馈包里上传。查不到或无权寻址则
        当作「无活跃会话」处理 —— 不报错, 但也不收任何对话数据。

        判定必须委派 catalog.require —— 它是归属的唯一真源, 且随归属轴退化。手写比较
        record.principal_id 会绕过轴: machine 轴下调用方的归属身份是机器级常量, 而
        principal_id 记的是建会话的真实账号, 两者永不相等, 于是每次都静默丢掉会话数据。
        """

        if not session_id:
            return None
        record = catalog.get(session_id)
        if record is None:
            logger.info("feedback: unknown session_id, conversation set skipped")
            return None
        try:
            catalog.require(session_id, SessionPrincipal(user_id=owner))
        except SessionAccessError:
            logger.warning("feedback: session_id not owned by caller, conversation set skipped")
            return None
        return str(getattr(record, "vendor_thread_id", "") or "")

    @app.post(FEEDBACK_BUNDLE_PATH, dependencies=admission)
    @app.post("/api/serve/feedback", dependencies=admission)
    async def submit_feedback(
        request: Request,
        description: str = Form(""),
        email: str = Form(""),
        include_logs: bool = Form(False),
        include_trace: bool = Form(False),
        session_id: str = Form(""),
        images: list[UploadFile] = File(default_factory=list),
        recording_report: UploadFile | None = File(None),
        renderer_diagnostics: UploadFile | None = File(None),
        host_diagnostics: UploadFile | None = File(None),
    ) -> Response:
        if len(images) > MAX_IMAGES:
            raise HTTPException(422, f"at most {MAX_IMAGES} images")
        # 归属身份 (谁能引用这个 session_id) 与真实账号身份 (拿谁的凭据、上报给谁) 是两件
        # 事: 归属可能被收敛到机器级, 混用会让凭据腿静默用错身份。
        owner_id = request_owner_id(request)
        actor_id = request_user_id(request)
        attachments: list[FeedbackImage] = []
        # 逐张累加大小，已知会超出总量时在读取前拒绝；读取后再按实际字节数核对。
        # 这样遇到超限就能停止，无需先把整批图片读入内存。
        total = 0
        for upload in images:
            declared = upload.size if isinstance(upload.size, int) else None
            if declared is not None and total + declared > MAX_IMAGES_TOTAL_SIZE:
                raise HTTPException(422, _total_exceeded_detail())
            data = await upload.read()
            if not data:
                continue
            if len(data) > MAX_IMAGE_SIZE:
                raise HTTPException(422, f"image {upload.filename} exceeds 20MB")
            total += len(data)
            # declared 只是提前量, 不可信; 读完后的真实长度才是判定依据。
            if total > MAX_IMAGES_TOTAL_SIZE:
                raise HTTPException(422, _total_exceeded_detail())
            attachments.append(
                FeedbackImage(
                    filename=upload.filename or UNSPECIFIED_IMAGE_NAME,
                    content_type=upload.content_type or DEFAULT_IMAGE_MEDIA_TYPE,
                    data=data,
                )
            )

        report_bytes = b""
        if recording_report is not None:
            declared = recording_report.size if isinstance(recording_report.size, int) else None
            if declared is not None and declared > MAX_RECORDING_REPORT_SIZE:
                raise HTTPException(422, "recording report exceeds 2MB")
            content_type = str(recording_report.content_type or "").split(";", 1)[0].strip().lower()
            if content_type != RECORDING_REPORT_MEDIA_TYPE:
                raise HTTPException(422, "recording report must be application/json")
            report_bytes = await recording_report.read(MAX_RECORDING_REPORT_SIZE + 1)
            if len(report_bytes) > MAX_RECORDING_REPORT_SIZE:
                raise HTTPException(422, "recording report exceeds 2MB")
            try:
                report_payload = json.loads(report_bytes)
            except (UnicodeDecodeError, json.JSONDecodeError) as error:
                raise HTTPException(422, "recording report must contain valid JSON") from error
            if (
                not isinstance(report_payload, dict)
                or report_payload.get("schemaVersion") != RECORDING_REPORT_SCHEMA_VERSION
            ):
                raise HTTPException(422, "recording report schema is unsupported")

        renderer_diagnostics_bytes = b""
        if renderer_diagnostics is not None:
            declared = (
                renderer_diagnostics.size if isinstance(renderer_diagnostics.size, int) else None
            )
            if declared is not None and declared > MAX_RECORDING_REPORT_SIZE:
                raise HTTPException(422, "renderer diagnostics exceed 2MB")
            content_type = (
                str(renderer_diagnostics.content_type or "").split(";", 1)[0].strip().lower()
            )
            if content_type != RECORDING_REPORT_MEDIA_TYPE:
                raise HTTPException(422, "renderer diagnostics must be application/json")
            renderer_diagnostics_bytes = await renderer_diagnostics.read(
                MAX_RECORDING_REPORT_SIZE + 1
            )
            if len(renderer_diagnostics_bytes) > MAX_RECORDING_REPORT_SIZE:
                raise HTTPException(422, "renderer diagnostics exceed 2MB")
            try:
                renderer_diagnostics_payload = json.loads(renderer_diagnostics_bytes)
            except (UnicodeDecodeError, json.JSONDecodeError) as error:
                raise HTTPException(422, "renderer diagnostics must contain valid JSON") from error
            if (
                not isinstance(renderer_diagnostics_payload, dict)
                or renderer_diagnostics_payload.get("schemaVersion")
                != RECORDING_REPORT_SCHEMA_VERSION
            ):
                raise HTTPException(422, "renderer diagnostics schema is unsupported")

        host_diagnostics_bytes = b""
        if host_diagnostics is not None:
            declared = host_diagnostics.size if isinstance(host_diagnostics.size, int) else None
            if declared is not None and declared > MAX_HOST_DIAGNOSTICS_SIZE:
                raise HTTPException(422, "host diagnostics exceed 256KB")
            content_type = str(host_diagnostics.content_type or "").split(";", 1)[0].strip().lower()
            if content_type != HOST_DIAGNOSTICS_MEDIA_TYPE:
                raise HTTPException(422, "host diagnostics must be text/plain")
            host_diagnostics_bytes = await host_diagnostics.read(MAX_HOST_DIAGNOSTICS_SIZE + 1)
            if len(host_diagnostics_bytes) > MAX_HOST_DIAGNOSTICS_SIZE:
                raise HTTPException(422, "host diagnostics exceed 256KB")
            try:
                host_diagnostics_bytes.decode("utf-8")
            except UnicodeDecodeError as error:
                raise HTTPException(422, "host diagnostics must be valid UTF-8") from error

        # 复用替登录用户备好的那把 ssk- API key（skill 也用它）。上游账号服务的机器面
        # 只认 API key、拒用户 JWT —— 用户 JWT 是全权限凭据, 一个只需要「这是谁」的
        # 服务不该拿到。ensure 缓存命中就沿用、没有就签一把; 拿不到 (未登录/未配账号
        # 服务) 就返回空, 反馈照收、只是落成匿名。
        bundle_only = request.url.path == FEEDBACK_BUNDLE_PATH
        credential_env = (
            {} if bundle_only else await credentials.ensure(actor_id, bearer_or_cookie(request))
        )
        api_key = credential_env.get(SKILL_API_KEY_ENV, "")

        vendor_thread_id = resolve_vendor_thread(session_id, owner_id)
        authorized_session_id = session_id if vendor_thread_id is not None else ""
        execution_threads: tuple[RuntimeExecutionThread, ...] = ()
        execution_tree_status = ThreadEvidenceStatus.UNAVAILABLE.value
        thread_history = None
        if include_logs and include_trace and authorized_session_id:
            thread_history = await activities.to_thread(
                ActivityDomain.DIAGNOSTIC,
                session_thread_history,
                authorized_session_id,
                vendor_thread_id or "",
            )
        if thread_history is not None and thread_history.thread_ids and runtime is not None:
            nodes: dict[str, RuntimeExecutionThread] = {}
            discovered = 0
            for thread_id in thread_history.thread_ids:
                try:
                    descendants = await runtime.execution_threads(
                        session_id,
                        root_thread_id=thread_id,
                        user_id=actor_id,
                    )
                    discovered += 1
                    nodes.update((node.thread_id, node) for node in descendants)
                    if len(nodes) > MAX_FEEDBACK_EXECUTION_THREADS:
                        nodes = dict(tuple(nodes.items())[:MAX_FEEDBACK_EXECUTION_THREADS])
                        execution_tree_status = ThreadEvidenceStatus.LIMIT_EXCEEDED.value
                        break
                except (RuntimeError, ValueError) as error:
                    logger.warning("feedback: execution tree unavailable: %s", type(error).__name__)
            execution_threads = tuple(nodes.values())
            if execution_tree_status != ThreadEvidenceStatus.LIMIT_EXCEEDED.value:
                if discovered == len(thread_history.thread_ids):
                    execution_tree_status = ThreadEvidenceStatus.COMPLETE.value
                elif discovered:
                    execution_tree_status = ThreadEvidenceStatus.PARTIAL.value
            logger.info(
                "feedback: execution tree status=%s threads=%d",
                execution_tree_status,
                len(execution_threads),
            )

        submission = FeedbackSubmission(
            description=description,
            # 上报给上游的真实账号身份。上游不收自报身份, 它自己拿下面那把 key 去账号
            # 服务求证 —— 这里给的只是便于对账的声明值。
            user_id=actor_id,
            email=email,
            # 转发 ssk- API key, 让上游能自己求证归属 —— serve 说「我验过了」在那一跳不作数。
            api_key=api_key,
            include_logs=include_logs,
            # trace 是用户的研究内容, 只有 include_logs 同时成立才有意义 ——
            # 单独勾 trace 不该悄悄触发一次日志打包。
            include_trace=include_trace and include_logs,
            session_id=authorized_session_id,
            vendor_thread_id=vendor_thread_id or "",
            execution_threads=execution_threads,
            execution_tree_status=execution_tree_status,
            thread_history=thread_history,
            images=tuple(attachments),
            recording_report=report_bytes,
            renderer_diagnostics=renderer_diagnostics_bytes,
            host_diagnostics=host_diagnostics_bytes,
        )
        try:
            if bundle_only:
                bundle = await activities.to_thread(
                    ActivityDomain.DIAGNOSTIC, feedback.build_bundle, submission
                )
                return Response(
                    bundle, media_type="application/zip", headers={"Cache-Control": "no-store"}
                )
            # submit 是同步的 (zip 打包 + 阻塞 httpx): 一个 40MB 的日志包上传要好几秒,
            # 留在 event loop 里会把整个 serve 卡住 —— 包括正在流式输出的会话。
            result = await activities.to_thread(
                ActivityDomain.DIAGNOSTIC, feedback.submit, submission
            )
        except FeedbackValidationError as exc:
            raise HTTPException(422, str(exc)) from exc
        if not result.ok:
            status = result.status_code if result.status_code == UPSTREAM_RATE_LIMITED else 502
            raise HTTPException(status, result.error or "feedback upstream unavailable")
        logger.info(
            "feedback forwarded id=%s images=%d bundle_bytes=%d",
            result.feedback_id,
            len(attachments),
            result.bundle_bytes,
        )
        return JSONResponse(
            {"ok": True, "id": result.feedback_id, "bundle_bytes": result.bundle_bytes}
        )


__all__ = ["mount_feedback_routes"]
