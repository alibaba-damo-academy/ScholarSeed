"""ScholarSeed model catalog and Codex App Server connection projection."""

from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import logging
import os
import re
import secrets
from contextlib import asynccontextmanager
from dataclasses import asdict, dataclass, replace
from enum import StrEnum
from typing import Any, AsyncIterator, Awaitable, Callable, Mapping
from urllib.parse import urlparse

from scholarseed_runtime.contract import (
    MODEL_CATALOG_UNAUTHORIZED,
    ModelCapabilities,
    ModelCatalogEntry,
    ModelConnectionMode,
    ModelCredential,
    ModelCredentialPort,
    ModelIntent,
    ModelThinking,
    ModelToolProtocol,
    ModelTransport,
    ModelWireProtocol,
)
from service.chat.active import RUNTIME_ID
from service.chat.provenance import PROVIDER_PRESET_ID_FIELD, ModelRun
from service.chat.service.completions import (
    CHAT_COMPLETIONS_SUFFIX,
    RESPONSES_SUFFIX,
    CompletionBridge,
    CompletionCredentialError,
)
from service.chat.service.probe import list_upstream_models, probe_personal_connection
from service.chat.service.providers import (
    CHAT_OUTPUT_TOKEN_PARAMETER,
    chat_output_token_parameter,
    preset_provider_labels,
    preset_providers,
    uses_vendor_capability_registry,
)
from service.chat.service.settings import SettingsService
from service.chat.service.subscriptions import (
    SUBSCRIPTION_STORAGE_ERROR,
    SUBSCRIPTION_UNAVAILABLE_STATE,
    SubscriptionService,
)
from service.identity.service.account_token import CONV_MESSAGE_ID_HEADER, CONV_TURN_ID_HEADER
from service.identity.utils import LOCAL_USER_ID
from service.platform.activity import Activities, ActivityDomain, ActivityLease, MaintenanceActive
from service.platform.inference import TOOL_FREE_UNSUPPORTED
from service.settings.capabilities import (
    BUDGET_FORM,
    CAPABILITY_DECLARED_KEY,
    CAPABILITY_HINT_KEY,
    CAPABILITY_PROVENANCE_KEY,
    CAPABILITY_PROVENANCE_USER,
    CAPABILITY_REASON_KEY,
    CONTEXT_WINDOW_KEY,
    EFFORT_FORM,
    GATEWAY_CONNECTION,
    IMAGE_INPUT_KEY,
    IMAGE_MODALITY,
    INPUT_MODALITIES_KEY,
    MAX_OUTPUT_LIMIT_KEY,
    MAX_OUTPUT_TOKENS_KEY,
    MODALITY_KINDS,
    OUTPUT_TOKEN_LIMIT_SUPPORTED_KEY,
    PDF_INPUT_KEY,
    PDF_MODALITY,
    REASONING_EFFORTS_KEY,
    REASONING_OPTIONS_KEY,
    TOGGLE_FORM,
    apply_capability,
    bundled_registry,
    modality_flags,
    option_payload,
    reasoning_option,
    subscription_efforts,
    unverified_reason,
    vendor_capability_hint,
)
from service.settings.catalog import (
    GATEWAY_APPROVAL_MODEL_KEY,
    apply_model_to_config,
    available_models,
    current_model_key,
    invalidate_codex_auth_cache,
    resolve_model_choice,
    subscription_groups,
    wire_model_name,
)
from service.settings.config import load_config_values
from service.settings.connections import (
    DECLARED_CAPABILITY_INT_KEYS,
    ENABLED_KEY,
    MODEL_DIRECTORY_KEY,
    MODEL_HIDDEN_KEY,
    MODEL_ID_KEY,
    MODEL_LABEL_KEY,
    OAUTH_PROFILE_ID_PREFIX,
    OPENAI_PROVIDER,
    PRESET_ID_KEY,
    SELECTED_MODELS_KEY,
    ModelProfileStore,
    UnknownProfileError,
    apply_profile,
    is_oauth_connection,
    parse_personal_model_key,
    personal_model_key,
    prepare_personal_connection,
    profile_wire_api,
)
from service.settings.credentials import CredentialState
from service.settings.oauth import OAuthFailure

SCHOLARSEED_CODEX_PROVIDER_ID = "scholarseed"
SCHOLARSEED_CODEX_PROVIDER_NAME = "ScholarSeed"
SCHOLARSEED_MODEL_API_KEY_ENV = "SCHOLARSEED_MODEL_API_KEY"
SCHOLARSEED_MODEL_HEADER_ENV_PREFIX = "SCHOLARSEED_MODEL_HEADER"
SUBSCRIPTION_BILLING = "subscription"
LOGGER = logging.getLogger(__name__)
# Historical session identity only; never offered or admitted as a model connection.
RETIRED_NATIVE_MODEL_KEY = "codex-subscription-default"
API_BILLING = "api"
TITLE_MODEL_KEY = "qwen3.8-flash"
MODEL_TEXT_MODALITY = "text"
MODEL_INPUT_FLAGS = {IMAGE_INPUT_KEY: IMAGE_MODALITY, PDF_INPUT_KEY: PDF_MODALITY}
PERSONAL_MODEL_SOURCE = "personal"
# BYOK reaches an upstream only where a translation leg exists. Today that is the
# OpenAI-compatible one (``CompletionBridge`` turns Responses into Chat Completions).
# Anthropic Messages is proposal 51 P3; until it lands an anthropic profile must be
# refused loudly, because sending OpenAI-shaped bodies to ``/v1/messages`` surfaces as
# an opaque upstream 404 that a user cannot attribute.
BYOK_SUPPORTED_PROVIDERS = frozenset({OPENAI_PROVIDER})
NATIVE_WEB_SEARCH_CAPABILITY_KEY = "native_web_search"
PERSONAL_CONNECTION_INVALID_ERROR = "连接验证失败，请检查服务地址、凭证和模型："
PERSONAL_PROVIDER_UNSUPPORTED_ERROR = (
    "only OpenAI-compatible personal endpoints are supported in this version"
)
# 内置网关模型的鉴权凭据来自登录用户的 access JWT（或自配 api_key）。未登录且无自配
# key 时网关必然拒调用，故选择器里置灰并给出可读原因，执行面也据此拦一层防 UI 被绕过。
GATEWAY_CREDENTIAL_REQUIRED_REASON = "登录后可使用内置模型"
GATEWAY_CREDENTIAL_REQUIRED_CODE = "gateway_credential_required"
SUBSCRIPTION_STORAGE_UNAVAILABLE_REASON = "本地凭据暂不可访问，请恢复存储访问后重试"
SUBSCRIPTION_CONNECTION_REQUIRED_REASON = "请在模型服务中连接 ChatGPT"
SUBSCRIPTION_CONNECTION_REQUIRED_CODE = "subscription_connection_required"
GATEWAY_LOGIN_REQUIRED_ERROR = "使用内置模型需先登录；或在设置中配置自有模型连接后再试。"
OPENAI_PROVIDER_ALIASES = frozenset(("openai", "openai-compatible", "openai_compatible"))
HEADER_ENV_PATTERN = re.compile(r"[^A-Z0-9]+")
MODEL_UNAVAILABLE_ERROR = "session_model_unavailable"
MODEL_CATALOG_CONFLICT = "model_catalog_definition_conflict"
MODEL_CATALOG_STALE = "model_catalog_changed"
MODEL_CATALOG_UNAVAILABLE = "model_catalog_unavailable"
OPTIONAL_PRELOAD_KEY = "optional_preload"
BRIDGED_CATALOG_SCOPE = "product-bridge"
DIRECT_CATALOG_SCOPE = "direct"
# Gateway retries cannot recover a response stream lost before the native client consumes it.
# Keep native stream recovery bounded without adding request retries or changing personal routes.
GATEWAY_STREAM_MAX_RETRIES = 5
GATEWAY_REQUEST_MAX_RETRIES = 0
SUBSCRIPTION_STREAM_MAX_RETRIES = 0
SUBSCRIPTION_REQUEST_MAX_RETRIES = 0
BYOK_STREAM_MAX_RETRIES = 1
BYOK_REQUEST_MAX_RETRIES = 1
# Product-owned configuration accessor.  Kept as a named seam so model tests and
# callers can replace the effective persisted catalog without importing DamoAgent SDK.
load_builtin_work_config = load_config_values


class CatalogValidationReason(StrEnum):
    SELECTED_MODEL_MISSING = "selected_model_missing"
    REQUIRED_MODELS_CHANGED = "required_models_changed"
    SUBSCRIPTIONS_UNAVAILABLE = "subscriptions_unavailable"
    INVALID_MODELS = "invalid_models"
    EMPTY_MODELS = "empty_models"
    INVALID_MODEL = "invalid_model"
    CONFLICTING_MODEL = "conflicting_model"
    MISSING_MODELS = "missing_models"
    REGISTRATION_MISMATCH = "registration_mismatch"


class CatalogValidationPhase(StrEnum):
    REGISTRATION = "registration"
    BEFORE_FETCH = "before_fetch"
    PAYLOAD = "payload"
    AFTER_FETCH = "after_fetch"


class SessionModelUnavailableError(ValueError):
    """The durable UI model key can no longer be projected to a runtime connection."""

    safe_error = MODEL_UNAVAILABLE_ERROR


class SubscriptionAuthorizationError(SessionModelUnavailableError):
    safe_error = MODEL_CATALOG_UNAUTHORIZED


class ModelCatalogDefinitionConflict(SessionModelUnavailableError):
    """Multiple runtime definitions occupy the same provider-facing model name."""

    def __init__(self, model_ref: str) -> None:
        super().__init__(f"{MODEL_CATALOG_CONFLICT}: {model_ref}")


class PersonalConnectionRejectedError(ValueError):
    """A personal connection failed its pre-save availability check.

    Carries the structured reason — which model was actually called, over which wire
    protocol, and what the upstream said — so the HTTP layer can hand the renderer an
    attributable failure instead of a bare status code. Flattening this into a string is
    what turned one model's upstream 500 into a generic「检查服务地址与 API Key」422 the
    user could not act on. ``str()`` keeps the existing human-readable message so logs and
    any caller still catching a plain ``ValueError`` are unaffected.
    """

    def __init__(self, *, model: str, wire_api: str, error_class: str, upstream: str) -> None:
        super().__init__(f"{PERSONAL_CONNECTION_INVALID_ERROR}{upstream}")
        self.model = model
        self.wire_api = wire_api
        self.error_class = error_class
        self.upstream = upstream


class SessionCredentialPort(ModelCredentialPort):
    """Invocation-scoped credential resolver; secret values never enter the intent."""

    def __init__(self, credential_ref: str, credential: ModelCredential) -> None:
        self._credential_ref = credential_ref
        self._credential = credential

    async def resolve(self, credential_ref: str) -> ModelCredential:
        if credential_ref != self._credential_ref:
            raise ValueError("model credential reference is unavailable")
        return self._credential


def _thinking_token(thinking: ModelThinking | None) -> str:
    """把思考意图压成 revision 的一段稳定身份。

    只用于变更检测：开关/预算没有档位名可用，而 revision 必须随选择改变，否则改了开关
    不会形成新的命令身份。这里不引入任何厂商字段名，也不把 ``on``/``off`` 当数据存下来。
    """

    if thinking is None:
        return ""
    enabled = "" if thinking.enabled is None else str(int(thinking.enabled))
    budget = "" if thinking.budget is None else str(thinking.budget)
    return f"{enabled}/{budget}"


def _runtime_capabilities(selected_row: Mapping[str, Any]) -> ModelCapabilities:
    input_modalities = selected_row.get(INPUT_MODALITIES_KEY)
    if input_modalities is None:
        declared_flags = [
            modality for key, modality in MODEL_INPUT_FLAGS.items() if selected_row.get(key) is True
        ]
        if declared_flags:
            input_modalities = [MODEL_TEXT_MODALITY, *declared_flags]
    return ModelCapabilities(
        tool_protocol=ModelToolProtocol.JSON_SCHEMA,
        input_modalities=(tuple(input_modalities) if input_modalities is not None else None),
        reasoning_efforts=tuple(selected_row.get(REASONING_EFFORTS_KEY) or ()),
    )


@dataclass(frozen=True)
class SessionModelSpec:
    """One selected UI model plus the private connection used to open a session."""

    key: str
    model_name: str
    config: dict[str, Any]
    billing: str
    model_run: ModelRun | None = None
    executable: str = ""
    codex_provider: dict[str, Any] | None = None
    process_environment: dict[str, str] | None = None
    # 该坐标声明的思考形态载荷（``reasoning_options``）。思考参数按声明生成，所以解析一次
    # 就要带到消费方；让下游再按模型名判一次，等于回到 proposal 78 I1 否决的做法。
    reasoning_options: list[dict[str, Any]] | None = None
    capabilities: ModelCapabilities = ModelCapabilities()
    catalog_models: tuple[ModelCatalogEntry, ...] = ()
    approval_model_name: str = ""
    runtime_model_ref: str = ""

    def runtime_model(
        self, reasoning_effort: str = "", thinking: ModelThinking | None = None
    ) -> tuple[ModelIntent, ModelCredentialPort | None]:
        """Project product configuration into the vendor-neutral Gateway contract."""

        revision = (
            f"model:{self.key}:effort:{reasoning_effort}:thinking:{_thinking_token(thinking)}"
        )
        provider = dict(self.codex_provider or {})
        native_web_search = provider.get(NATIVE_WEB_SEARCH_CAPABILITY_KEY)
        if not isinstance(native_web_search, bool):
            native_web_search = self.capabilities.native_web_search
        endpoint = str(provider.get("base_url") or "").strip()
        if not endpoint:
            raise SessionModelUnavailableError("model transport endpoint is unavailable")
        environment = dict(self.process_environment or {})
        api_key = str(environment.get(str(provider.get("env_key") or "")) or "")
        headers = {
            str(name): str(environment.get(str(env_name)) or "")
            for name, env_name in dict(provider.get("env_http_headers") or {}).items()
            if str(environment.get(str(env_name)) or "")
        }
        credential_ref = ""
        credential_port: ModelCredentialPort | None = None
        if api_key or headers:
            credential_ref = secrets.token_urlsafe(24)
            credential_port = SessionCredentialPort(
                credential_ref,
                ModelCredential(api_key=api_key, headers=headers),
            )
        context_window = _optional_int(_model_metadata(self.config).get("model_context_window"))
        intent = ModelIntent(
            model_ref=self.runtime_model_ref or self.model_name,
            revision=revision,
            transport=ModelTransport(
                mode=ModelConnectionMode.REMOTE,
                endpoint=endpoint,
                wire_protocol=ModelWireProtocol(
                    str(provider.get("wire_api") or ModelWireProtocol.RESPONSES.value)
                ),
                credential_ref=credential_ref,
                supports_websockets=bool(provider.get("supports_websockets")),
                stream_max_retries=_retry_budget(provider.get("stream_max_retries")),
                request_max_retries=_retry_budget(provider.get("request_max_retries")),
                proxy_bypass_hosts=_proxy_bypass_hosts(provider.get("proxy_bypass_hosts")),
            ),
            context_window=context_window,
            reasoning_effort=reasoning_effort,
            thinking=thinking,
            capabilities=replace(
                self.capabilities,
                native_web_search=native_web_search,
            ),
            catalog_models=self.catalog_models,
            approval_model_ref=self.approval_model_name,
        )
        return intent, credential_port


class ModelService:
    """Expose product-managed model connections independently of runtime authentication."""

    def __init__(
        self,
        settings: SettingsService,
        completions: CompletionBridge | None = None,
        account_tokens: Any | None = None,
        profiles: ModelProfileStore | None = None,
        subscriptions: SubscriptionService | None = None,
        turn_ids: Callable[[str], str] | None = None,
        *,
        activities: Activities,
        held_registration: Callable[[str], str | None] | None = None,
    ) -> None:
        self._activities = activities
        self._directory_tasks: dict[tuple[str, str], asyncio.Task[None]] = {}
        self._closed = False
        self._settings = settings
        self._completions = completions or CompletionBridge("")
        # AccountTokenHolder（可空）。未配账号服务 / 未登录时整条计量腿静默不参与，
        # 网关侧会把这些调用记成 anonymous（预期内，不报错）。
        self._account_tokens = account_tokens
        # 产品会话 id → 当前已准入的产品轮 id（可空）。由组合根注入：轮的真值在会话域的
        # 热会话表里，模型域只负责把它投影成出站计量头。缺省时轮维度留空，与会话头同语义。
        self._turn_ids = turn_ids
        self._profiles = profiles or ModelProfileStore()
        self._subscriptions = subscriptions
        # 本域同时用两个身份，混成一个就会两头都错：真实账号（``user_id``）驱动网关计量与
        # 内置模型凭据门禁，归属身份驱动个人连接的可见性与本地凭据定位。
        self._held_registration = held_registration

    def _owner_id(self, user_id: str) -> str:
        """把真实账号身份投影成本地数据归属身份（只喂个人连接腿，绝不喂计量腿）。"""

        return LOCAL_USER_ID if self._profiles.shared_ownership else user_id

    async def catalog(
        self, *, refresh: bool = False, user_id: str = "", auto_switch: bool = True
    ) -> dict[str, Any]:
        """Project the model menu.

        Built-in models use the authenticated account for gateway access.
        Personal connections use the profile store’s data owner.

        ``auto_switch``：落盘默认模型被凭据门禁置灰且目录里还有可用模型时，自动切换为
        第一个可用模型并落盘。显式选择路径（``select``）关掉它——那次调用刚刚按用户意图
        落盘，不应在同一次调用里被改写；下一次目录读取仍会执行切换。
        """

        with self._activities.enter(ActivityDomain.MODEL):
            if refresh:
                invalidate_codex_auth_cache()
            config = self._config()
            owner_id = self._owner_id(user_id)
            document = self._profiles.list(owner_id=owner_id)
            models = self._catalog_models(config, document)
            self._mark_gateway_credential_gate(models, config, user_id)
            subscriptions = self._subscriptions
            if subscriptions is not None:
                connection_ids = {
                    str(item["profile_id"])
                    for item in models
                    if item.get("billing") == SUBSCRIPTION_BILLING
                }
                await asyncio.gather(
                    *(
                        subscriptions.refresh_expiring(owner_id, profile_id, wait=refresh)
                        for profile_id in connection_ids
                    )
                )
            self._mark_subscription_gate(models, owner_id)
            if subscriptions is not None:
                profiles = {
                    item["profile_id"]
                    for item in models
                    if item.get("billing") == SUBSCRIPTION_BILLING and not item.get("disabled")
                }

                def snapshot_profiles() -> dict[str, dict]:
                    # 快照在私有 profile 上；list() 的 _public 投影是白名单，会丢弃它。
                    out: dict[str, dict] = {}
                    for profile_id in profiles:
                        private = self._profiles.profile(profile_id, owner_id=owner_id)
                        if isinstance(private, dict):
                            out[profile_id] = private
                    return out

                profiles_by_id = snapshot_profiles()
                if refresh:
                    # 显式 refresh = 配置时刻：并行重拉上游并落快照；读路径本身不打上游。
                    async def resync(profile_id: str) -> tuple[str, bool]:
                        try:
                            await subscriptions.sync_directory(owner_id, profile_id)
                            return profile_id, True
                        except OAuthFailure:
                            return profile_id, False

                    outcomes = await asyncio.gather(*(resync(p) for p in profiles))
                    profiles_by_id = snapshot_profiles()
                    for profile_id, ok in outcomes:
                        if not ok:
                            for item in models:
                                if item.get("profile_id") == profile_id:
                                    item["reasoning_efforts"] = None
                                    item["reasoning_effort_error"] = (
                                        "暂时无法读取订阅模型的思考深度，请刷新模型目录。"
                                    )
                for profile_id in profiles:
                    snapshot = (profiles_by_id.get(profile_id) or {}).get(MODEL_DIRECTORY_KEY)
                    if not isinstance(snapshot, dict) or not snapshot.get("models"):
                        # 尚无快照（刚登录、未配置）：读路径不打上游，后台配置时拉取自愈，
                        # 本次先用注册表兜底，界面不阻塞。
                        self._schedule_directory_sync(owner_id, profile_id)
                        continue
                    offered = {row["id"]: row for row in snapshot.get("models") or []}
                    for item in models:
                        if item.get("profile_id") == profile_id:
                            native = offered.get(item["model_id"], {})
                            item.update(_subscription_directory_capability(native))
                            # 订阅目录没给思考形态时回落到注册表：OAuth 端点就是厂商官方面，
                            # 其模型档位属 vendor-doc 真值（与受信预置 BYOK 同一口径），否则
                            # gpt 这类原生支持 reasoning_effort 的订阅模型连滑块都不出现。
                            if (
                                native.get("reasoning_efforts") is None
                                and native.get("reasoning_options") is None
                                and not item.get(REASONING_OPTIONS_KEY)
                                and not item.get(REASONING_EFFORTS_KEY)
                            ):
                                declared = bundled_registry().lookup(item["model_id"])
                                if declared.declared and declared.reasoning_options is not None:
                                    item[REASONING_OPTIONS_KEY] = [
                                        option_payload(option)
                                        for option in declared.reasoning_options
                                    ]
                                    item[REASONING_EFFORTS_KEY] = list(declared.effort_values or ())
            return {
                "configured": bool(models),
                "runtime_id": RUNTIME_ID,
                "service_instance_id": self._activities.instance_id,
                # 默认键被未登录门禁置灰时这里会切换并落盘为第一个可用模型，所有读
                # current_model 的消费方（选择器、invocation、harness）拿到同一个生效键。
                "current_model": (
                    self._auto_switched_default(config, models)
                    if auto_switch
                    else self._selected_key(config, models)
                ),
                "available_models": models,
                # 管理页专用的另一半分区: 关掉显示的模型绝不进 available_models, 否则对话框又能
                # 选到它们; 但管理页必须仍能看到它们, 才谈得上恢复。
                "hidden_models": self._personal_items(document, hidden=True),
                "subscription_groups": subscription_groups(models),
                "reason": "" if models else "scholarseed_model_catalog_empty",
            }

    def _schedule_directory_sync(self, owner_id: str, profile_id: str) -> None:
        """读路径发现缺快照时后台补拉（配置时加载），不阻塞本次读。"""

        scope = (owner_id, profile_id)
        subscriptions = self._subscriptions
        if self._closed or scope in self._directory_tasks:
            return
        if subscriptions is None or subscriptions.sync_on_cooldown(owner_id, profile_id):
            return  # 上游最近在失败，冷却期内不重复锤

        async def run() -> None:
            try:
                await subscriptions.sync_directory(owner_id, profile_id)
            except Exception as error:  # 后台自愈失败只记日志，不影响读路径
                LOGGER.warning(
                    "subscription_directory_background_sync_failed profile=%s error=%s",
                    profile_id,
                    type(error).__name__,
                )

        try:
            task = self._activities.spawn(ActivityDomain.MODEL, run, root=True)
        except (MaintenanceActive, RuntimeError):
            return
        self._directory_tasks[scope] = task
        task.add_done_callback(lambda _done: self._directory_tasks.pop(scope, None))

    async def close(self) -> None:
        self._closed = True
        await asyncio.gather(*tuple(self._directory_tasks.values()), return_exceptions=True)

    async def validate_effort(self, model_id: str, effort: str, *, user_id: str = "") -> None:
        if not effort:
            return
        catalog = await self.catalog(user_id=user_id)
        model = next((row for row in catalog["available_models"] if row["key"] == model_id), None)
        if model is None or effort not in (model.get("reasoning_efforts") or ()):
            raise SessionModelUnavailableError("所选模型不支持此思考深度，请重新选择。")

    async def validate_thinking(
        self, model_id: str, thinking: ModelThinking, *, user_id: str = ""
    ) -> None:
        """开关/预算的选择同样要落在「这条坐标声明过的形态」上。

        与档位的 ``validate_effort`` 同构，且形态判据只查 ``reasoning_option`` 一个点：未声明
        该形态就拒掉 —— 存下界面上看得见、出站时却被静默丢弃的选择，比报错更糟。
        """

        if thinking.enabled is None and thinking.budget is None:
            return
        catalog = await self.catalog(user_id=user_id)
        model = next((row for row in catalog["available_models"] if row["key"] == model_id), None)
        options = (model or {}).get(REASONING_OPTIONS_KEY)
        if thinking.enabled is not None and reasoning_option(options, TOGGLE_FORM) is None:
            raise SessionModelUnavailableError("所选模型不支持思考开关，请重新选择。")
        if thinking.budget is not None:
            budget = reasoning_option(options, BUDGET_FORM)
            if budget is None:
                raise SessionModelUnavailableError("所选模型不支持思考预算，请重新选择。")
            # 没有确认过区间就不发数值（厂商文档两处口径互相矛盾），因此这种选择同样不能存。
            if budget.get("min") is None or budget.get("max") is None:
                raise SessionModelUnavailableError("该模型的思考预算区间尚未确认，请改用思考开关。")

    def _mark_subscription_gate(self, models: list[dict[str, Any]], owner_id: str) -> None:
        for model in models:
            if model.get("billing") != SUBSCRIPTION_BILLING:
                continue
            state = (
                self._subscriptions.status(owner_id, model["profile_id"])["state"]
                if self._subscriptions is not None
                else CredentialState.DISCONNECTED.value
            )
            if state != CredentialState.CONNECTED.value:
                model["disabled"] = True
                unavailable = state == SUBSCRIPTION_UNAVAILABLE_STATE
                model["disabled_reason"] = (
                    SUBSCRIPTION_STORAGE_UNAVAILABLE_REASON
                    if unavailable
                    else SUBSCRIPTION_CONNECTION_REQUIRED_REASON
                )
                model["disabled_reason_code"] = (
                    SUBSCRIPTION_STORAGE_ERROR
                    if unavailable
                    else SUBSCRIPTION_CONNECTION_REQUIRED_CODE
                )

    @classmethod
    def _mark_gateway_credential_gate(
        cls, models: list[dict[str, Any]], config: Mapping[str, Any], user_id: str
    ) -> None:
        """未登录且无自配 key 时，把内置网关模型置灰并给出可读原因。

        只改选择器的可选性投影，不从目录里剔除条目：登录后同一份目录即恢复可选。
        """

        if not cls._gateway_credential_absent(config, user_id):
            return
        for item in models:
            if cls._requires_gateway_credential(item):
                item["disabled"] = True
                item["disabled_reason"] = GATEWAY_CREDENTIAL_REQUIRED_REASON
                item["disabled_reason_code"] = GATEWAY_CREDENTIAL_REQUIRED_CODE

    @staticmethod
    def _first_selectable_key(models: list[dict[str, Any]]) -> str:
        """目录顺序里第一个未置灰的模型键；全灰时返回空串。"""

        return next((str(row.get("key") or "") for row in models if not row.get("disabled")), "")

    @classmethod
    def _credential_blocked(cls, row: Mapping[str, Any] | None) -> bool:
        """Whether the selected model's account or subscription credential is unusable."""

        return row is not None and str(row.get("disabled_reason_code") or "") in {
            GATEWAY_CREDENTIAL_REQUIRED_CODE,
            SUBSCRIPTION_CONNECTION_REQUIRED_CODE,
        }

    def _auto_switched_default(self, config: dict[str, Any], models: list[dict[str, Any]]) -> str:
        """落盘默认模型被凭据门禁置灰时，自动切换为第一个可用模型并落盘。

        幂等：切换后 ``runtime_model()`` 即指向可用键，后续读路径不再触发写入。
        目录整体不可用（无任何可选行）时保留原键，
        让执行面照旧给出「请先登录或配置自有模型」的可读错误。
        """

        selected = self._selected_key(config, models)
        row = next((item for item in models if str(item.get("key") or "") == selected), None)
        if (
            row is None
            or not self._credential_blocked(row)
            or row.get("billing") == SUBSCRIPTION_BILLING
        ):
            return selected
        fallback = self._first_selectable_key(
            [item for item in models if item.get("billing") != SUBSCRIPTION_BILLING]
        )
        if not fallback or fallback == selected:
            return selected
        self._settings.set_runtime_model(fallback)
        LOGGER.info(
            "model_default_auto_switched reason=%s from=%s to=%s",
            str(row.get("disabled_reason_code") or ""),
            selected,
            fallback,
        )
        return fallback

    async def select(self, model_key: str, *, persist: bool, user_id: str = "") -> dict[str, Any]:
        requested = model_key.strip()
        config = self._config()
        document = self._profiles.list(owner_id=self._owner_id(user_id))
        models = self._catalog_models(config, document)
        available = {str(row.get("key") or "") for row in models}
        if not requested or requested not in available:
            raise SessionModelUnavailableError(
                "model is not available in the ScholarSeed model catalog"
            )
        if persist:
            self._settings.set_runtime_model(requested)
        return {
            **await self.catalog(refresh=False, user_id=user_id, auto_switch=False),
            "current_model": requested,
        }

    def profiles(self, *, user_id: str = "") -> dict[str, Any]:
        """Return the redacted personal connection inventory."""

        owner_id = self._owner_id(user_id)
        document = self._profiles.list(owner_id=owner_id)
        if self._subscriptions is not None:
            for profile in document["profiles"]:
                if is_oauth_connection(profile):
                    profile["oauth"] = self._subscriptions.status(owner_id, profile["id"])
        return document

    @asynccontextmanager
    async def inference(
        self, model_key: str, *, user_id: str, invocation_id: str
    ) -> AsyncIterator[dict[str, Any]]:
        connection = await self._activities.to_thread(
            ActivityDomain.MODEL,
            self.inference_connection,
            model_key,
            user_id=user_id,
            invocation_id=invocation_id,
        )
        if connection["billing"] != SUBSCRIPTION_BILLING:
            yield connection
            return
        profile_id, model_id = parse_personal_model_key(connection["key"])
        if self._subscriptions is None or not profile_id or not model_id or not invocation_id:
            raise SessionModelUnavailableError(TOOL_FREE_UNSUPPORTED)
        registration = self._subscriptions.register(
            self._owner_id(user_id),
            profile_id,
            model_id,
            invocation_id,
            {},
            turn_id_provider=lambda _session_id: invocation_id,
        )
        try:
            yield {
                **connection,
                "endpoint": registration.base_url + RESPONSES_SUFFIX,
                "headers": {},
                "wire_api": ModelWireProtocol.RESPONSES.value,
                "model": model_id,
                "provider": OPENAI_PROVIDER,
                "trust_env": False,
            }
        finally:
            await self._completions.release_registration(registration)

    def inference_connection(
        self, model_key: str, *, user_id: str, invocation_id: str = ""
    ) -> dict[str, Any]:
        """Resolve the exact selection without opening/registering a chat bridge.

        Private return value: only the inference transport may consume it.
        """
        config = self._config()
        document = self._profiles.list(owner_id=self._owner_id(user_id))
        if not model_key.strip():
            model_key = self._available_key("", config, document, user_id=user_id)
        rows = self._catalog_models(config, document)
        self._mark_gateway_credential_gate(rows, config, user_id)
        self._mark_subscription_gate(rows, self._owner_id(user_id))
        row = next((item for item in rows if item["key"] == model_key), None)
        if row is None:
            raise SessionModelUnavailableError("请先在设置 → 模型服务配置并选择模型。")
        if row.get("disabled_reason_code") == SUBSCRIPTION_STORAGE_ERROR:
            raise SessionModelUnavailableError(SUBSCRIPTION_STORAGE_UNAVAILABLE_REASON)
        # 一次性推理（图表解释 / Office 文案 / PDF）与目录投影同一条自动切换语义：
        # 请求键被凭据门禁置灰且目录里还有可用模型时，回落到第一个可用模型。
        if self._credential_blocked(row):
            if row.get("billing") == SUBSCRIPTION_BILLING:
                raise SessionModelUnavailableError(SUBSCRIPTION_CONNECTION_REQUIRED_REASON)
            fallback = next(
                (
                    item
                    for item in rows
                    if not item.get("disabled") and item.get("billing") != SUBSCRIPTION_BILLING
                ),
                None,
            )
            if fallback is not None:
                LOGGER.info(
                    "model_invocation_auto_switched reason=%s from=%s to=%s",
                    str(row.get("disabled_reason_code") or ""),
                    model_key,
                    fallback["key"],
                )
                row = fallback
                model_key = str(fallback["key"])
            elif row.get("billing") == SUBSCRIPTION_BILLING:
                raise SessionModelUnavailableError(SUBSCRIPTION_CONNECTION_REQUIRED_REASON)
        if row.get("billing") == SUBSCRIPTION_BILLING:
            profile = self._profiles.profile(
                str(row.get("profile_id") or ""), owner_id=self._owner_id(user_id)
            )
            if isinstance(profile, Mapping):
                snapshot = profile.get(MODEL_DIRECTORY_KEY)
                if isinstance(snapshot, Mapping):
                    native = next(
                        (
                            item
                            for item in snapshot.get("models") or ()
                            if isinstance(item, Mapping)
                            and str(item.get(MODEL_ID_KEY) or "") == row.get("model_id")
                        ),
                        {},
                    )
                    row.update(_subscription_directory_capability(native))
            return {
                "key": model_key,
                "billing": SUBSCRIPTION_BILLING,
                OUTPUT_TOKEN_LIMIT_SUPPORTED_KEY: False,
                "image_input": row.get("image_input") is True,
                "pdf_input": row.get("pdf_input") is True,
                "context_window": row.get("context_window"),
                REASONING_OPTIONS_KEY: row.get(REASONING_OPTIONS_KEY),
            }
        personal = row.get("source") == PERSONAL_MODEL_SOURCE
        effective = (
            apply_profile(config, row["profile_id"], self._profiles, model_id=row["model_id"])
            if personal
            else apply_model_to_config(config, resolve_model_choice(model_key, config))
        )
        _require_supported_personal_provider(effective.get("provider", OPENAI_PROVIDER))
        headers = dict(effective.get("headers") or {})
        token = (
            self._account_tokens.current(user_id) if not personal and self._account_tokens else ""
        )
        key = str(effective.get("api_key") or "") if personal else _api_key(effective)
        bearer = token or key
        if bearer:
            headers["Authorization"] = f"Bearer {bearer}"
        if not headers:
            raise SessionModelUnavailableError("请先登录或在设置 → 模型服务配置自有模型。")
        if invocation_id and not personal:
            # 这条路径上「一次 invocation = 一轮对话」，所以两个维度同值；仍然分两个头发，
            # 因为网关把它们读成两列（chat_id 归并会话、turn_id 归并轮），会话头不能被替换。
            headers[CONV_MESSAGE_ID_HEADER] = invocation_id
            headers[CONV_TURN_ID_HEADER] = invocation_id
        base = _base_url(effective).rstrip("/")
        call_url = str(effective.get("call_url") or "")
        wire = str(
            effective.get("wire_api")
            or (
                ModelWireProtocol.CHAT_COMPLETIONS.value
                if call_url.endswith(CHAT_COMPLETIONS_SUFFIX)
                else ModelWireProtocol.RESPONSES.value
            )
        )
        endpoint = (
            call_url
            or f"{base}{RESPONSES_SUFFIX if wire == ModelWireProtocol.RESPONSES.value else CHAT_COMPLETIONS_SUFFIX}"
        )
        return {
            "key": model_key,
            "billing": API_BILLING,
            "endpoint": endpoint,
            "headers": headers,
            "wire_api": wire,
            "model": wire_model_name(str(effective.get("model_name") or "")),
            "image_input": row.get("image_input") is True,
            "pdf_input": row.get("pdf_input") is True,
            "context_window": row.get("context_window"),
            # 出站思考参数按这条坐标的声明生成，所以形态与 provider 家族要一起带下去；
            # 让 transport 自己按模型名判，就是回到 proposal 78 I1 否决掉的那套做法。
            "provider": str(row.get("provider") or ""),
            REASONING_OPTIONS_KEY: row.get(REASONING_OPTIONS_KEY),
        }

    async def save_profile(
        self, values: Mapping[str, Any], profile_id: str = "", *, user_id: str = ""
    ) -> dict[str, Any]:
        """Validate the current candidate before committing an owned connection."""
        owner_id = self._owner_id(user_id)
        existing = self._profiles.profile(profile_id, owner_id=owner_id) if profile_id else None
        if profile_id and existing is None:
            raise UnknownProfileError("model connection is unavailable")
        candidate = prepare_personal_connection(values, existing=existing)
        if is_oauth_connection(candidate):
            if self._subscriptions is None:
                raise SessionModelUnavailableError("oauth_service_unavailable")
            if candidate[SELECTED_MODELS_KEY]:
                if not profile_id:
                    raise SessionModelUnavailableError("oauth_login_before_model_selection")
                await self._subscriptions.validate_models(
                    owner_id, profile_id, candidate[SELECTED_MODELS_KEY]
                )
        else:
            await self._validate_personal_connection(candidate)
        # Keep the creating account in the profile metadata.
        profile = self._profiles.upsert(candidate, profile_id, owner_id=owner_id, user_id=user_id)
        if is_oauth_connection(profile) and existing is not None:
            if existing[SELECTED_MODELS_KEY] != profile[SELECTED_MODELS_KEY]:
                self._completions.revoke_connection(owner_id, profile_id)
        return {**self.profiles(user_id=user_id), "profile": profile}

    async def set_profile_enabled(
        self, profile_id: str, enabled: bool, *, user_id: str = ""
    ) -> dict[str, Any]:
        """Toggle whether one connection's selected models reach the model menu."""

        owner_id = self._owner_id(user_id)
        if enabled:
            candidate = self._profiles.profile(profile_id, owner_id=owner_id)
            if candidate is None:
                raise UnknownProfileError("model connection is unavailable")
            if not is_oauth_connection(candidate):
                await self._validate_personal_connection(candidate)
        self._profiles.set_enabled(profile_id, enabled, owner_id=owner_id)
        if not enabled:
            self._completions.revoke_connection(owner_id, profile_id)
        return self.profiles(user_id=user_id)

    async def set_model_hidden(
        self, profile_id: str, model_id: str, hidden: bool, *, user_id: str = ""
    ) -> dict[str, Any]:
        """Toggle whether one selected model of one connection reaches the model menu.

        与 ``set_profile_enabled`` 不同, 这里不重新校验连接: 改的是自己库存里某个模型的显示
        状态, 走一次 probe 会让「关掉显示」取决于那个端点当时是否可达。也不吊销连接的补全
        缓存 —— 同一条连接上其余模型仍然可见可用。
        """

        # Admit the mutation before writing and retain its lease through the
        # catalogue projection, so a concurrent drain cannot split the result.
        with self._activities.enter(ActivityDomain.MODEL, root=True):
            self._profiles.set_model_hidden(
                profile_id, model_id, hidden, owner_id=self._owner_id(user_id)
            )
            return await self._selection(user_id=user_id)

    @staticmethod
    async def _validate_personal_connection(candidate: Mapping[str, Any]) -> None:
        """Check the frozen candidate without writing state or blocking Serve's loop."""
        _require_supported_personal_provider(candidate.get("provider"))
        selected = bool(candidate[SELECTED_MODELS_KEY])
        validate = probe_personal_connection if selected else list_upstream_models
        result = await validate(candidate)
        if result["ok"]:
            return
        # Only the selected-model path names a model, because only it really called one.
        # The directory-only path (no selection) failed before any model was exercised, so
        # there is nothing to attribute and the renderer classifies by ``error_class``.
        model = str(candidate.get("model_name") or "") if selected else ""
        error_class = str(result.get("error_class") or "")
        wire_api = profile_wire_api(candidate)
        # The upstream reason never reached the logs before, so this 422 was undiagnosable
        # server-side too. Record the attributable parts only — never the credential.
        LOGGER.warning(
            "personal_connection_validation_failed model=%s wire_api=%s error_class=%s",
            model or "-",
            wire_api,
            error_class or "-",
        )
        raise PersonalConnectionRejectedError(
            model=model,
            wire_api=wire_api,
            error_class=error_class,
            upstream=str(result.get("message") or ""),
        )

    async def delete_profile(self, profile_id: str, *, user_id: str = "") -> dict[str, Any]:
        owner_id = self._owner_id(user_id)
        profile = self._profiles.profile(profile_id, owner_id=owner_id)
        warning = ""
        if profile is not None and is_oauth_connection(profile) and self._subscriptions is not None:
            try:
                await self._subscriptions.disconnect(owner_id, profile_id)
            except OAuthFailure as error:
                if error.code != "oauth_revocation_unconfirmed":
                    raise
                warning = error.code
        self._profiles.delete(profile_id, owner_id=owner_id)
        # A committed mutation must not depend on a new model/catalog activity.
        # The renderer refreshes the model menu independently of this receipt.
        return {
            **self.profiles(user_id=user_id),
            **({"warning": warning} if warning else {}),
        }

    async def probe_profile(
        self, values: Mapping[str, Any], profile_id: str = "", *, user_id: str = ""
    ) -> dict[str, Any]:
        """Test endpoint access through its model directory, without running inference."""

        return await self.profile_models(values, profile_id, user_id=user_id)

    @staticmethod
    def providers() -> dict[str, Any]:
        """Expose the endpoint presets the connection editor offers as form hints."""

        return {"providers": preset_providers()}

    async def profile_models(
        self, values: Mapping[str, Any], profile_id: str = "", *, user_id: str = ""
    ) -> dict[str, Any]:
        """Read the models a candidate endpoint advertises, without saving anything."""

        _require_supported_personal_provider(values.get("provider"))
        existing = (
            await asyncio.to_thread(
                self._profiles.profile, profile_id, owner_id=self._owner_id(user_id)
            )
            if profile_id
            else None
        )
        if profile_id and existing is None:
            raise UnknownProfileError("model connection is unavailable")
        if is_oauth_connection(values) or (existing and is_oauth_connection(existing)):
            raise SessionModelUnavailableError("use_oauth_model_directory")
        return await list_upstream_models(values, existing)

    async def _selection(self, *, user_id: str = "") -> dict[str, Any]:
        """Project catalogue and inventory together, as the selector expects them."""

        return {
            **await self.catalog(refresh=False, user_id=user_id),
            **self.profiles(user_id=user_id),
        }

    def selected_model_key(self, model_key: str = "", *, user_id: str = "") -> str:
        """Resolve account-visible model intent without registering execution credentials."""
        config = self._config()
        document = self._profiles.list(owner_id=self._owner_id(user_id))
        return self._available_key(model_key, config, document, user_id=user_id)

    def is_model_selectable(self, model_key: str, user_id: str) -> bool:
        """Check a pinned connection against current credentials without changing the default."""
        config = self._config()
        owner_id = self._owner_id(user_id)
        document = self._profiles.list(owner_id=owner_id)
        models = self._catalog_models(config, document)
        # A scheduled run can outlive the login that supplied its stored actor ID.
        gateway_user = (
            user_id if self._account_tokens is None or self._account_tokens.current(user_id) else ""
        )
        self._mark_gateway_credential_gate(models, config, gateway_user)
        self._mark_subscription_gate(models, owner_id)
        return any(row["key"] == model_key and not row.get("disabled") for row in models)

    def title_model_key(self, model_key: str, user_id: str) -> str:
        profile_id, _model_id = parse_personal_model_key(model_key)
        if profile_id or user_id.strip() in ("", LOCAL_USER_ID):
            return model_key
        return TITLE_MODEL_KEY

    def _available_key(
        self,
        model_key: str,
        config: dict[str, Any],
        document: Mapping[str, Any],
        *,
        user_id: str = "",
    ) -> str:
        models = self._catalog_models(config, document)
        self._mark_gateway_credential_gate(models, config, user_id)
        self._mark_subscription_gate(models, self._owner_id(user_id))
        selected = model_key.strip() or self._selected_key(config, models)
        available = {str(row.get("key") or "") for row in models}
        if not selected:
            raise SessionModelUnavailableError("selected ScholarSeed model is unavailable: <empty>")
        if selected not in available:
            raise SessionModelUnavailableError(
                f"selected ScholarSeed model is unavailable: {selected}; select a configured model connection"
            )
        # 会话/执行链路拿着已被凭据门禁置灰的键进来时（登出前开的会话、过期缓存），
        # 回落到第一个可用模型而不是把必然失败的网关调用放行；目录全灰时保持原键，
        # 让下游照旧给出可读错误。
        row = next(item for item in models if str(item.get("key") or "") == selected)
        if row and row.get("disabled_reason_code") == SUBSCRIPTION_STORAGE_ERROR:
            raise SessionModelUnavailableError(SUBSCRIPTION_STORAGE_UNAVAILABLE_REASON)
        if self._credential_blocked(row):
            if row.get("billing") == SUBSCRIPTION_BILLING:
                raise SubscriptionAuthorizationError(SUBSCRIPTION_CONNECTION_REQUIRED_REASON)
            fallback = self._first_selectable_key(
                [item for item in models if item.get("billing") != SUBSCRIPTION_BILLING]
            )
            if fallback and fallback != selected:
                LOGGER.info(
                    "model_resolution_auto_switched reason=%s from=%s to=%s",
                    str(row.get("disabled_reason_code") or ""),
                    selected,
                    fallback,
                )
                return fallback
        return selected

    async def authorize_subscription(self, model_key: str, *, user_id: str) -> None:
        """Check the selected credential even when a warm host already has its metadata."""
        if self._subscriptions is None:
            raise SessionModelUnavailableError("oauth_service_unavailable")
        connection, _ = parse_personal_model_key(model_key)
        try:
            await self._subscriptions.resolve(self._owner_id(user_id), connection)
        except CompletionCredentialError as error:
            raise SubscriptionAuthorizationError(str(error)) from error

    def session_spec(
        self,
        model_key: str = "",
        *,
        session_id: str = "",
        user_id: str = "",
        reasoning_effort: str | None = None,
        thinking: ModelThinking | None = None,
        turn_id_provider: Callable[[str], str] | None = None,
        source_text: str | None = None,
        catalog_activity: ActivityLease | None = None,
        allow_tools: bool = True,
    ) -> SessionModelSpec:
        """Project the selected model onto one session's private connection.

        ``session_id`` / ``user_id`` only feed the gateway metering headers: the product
        session id is what makes per-session cost aggregation work at all (the gateway's
        materialised view filters on a non-empty chat id), and the user id is what lets the
        outbound token be resolved *at call time* instead of snapshotted here.

        ``turn_id_provider`` feeds the third metering dimension (per-turn aggregation). It is a
        hook rather than a value because one registration outlives many turns; callers whose
        registration *is* one turn pass their own resolver, everyone else gets the session-keyed
        one injected into this service.

        ``user_id`` 是真实账号身份, 计量腿原样用它; 个人连接腿一律用 ``_owner_id`` 投影出的
        归属身份, 所以执行面只带着计量身份进来也能解析到本机的订阅连接。
        """

        config = self._config()
        owner_id = self._owner_id(user_id)
        document = self._profiles.list(owner_id=owner_id)
        selected = self._available_key(model_key, config, document, user_id=user_id)
        selected_row = next(
            row for row in self._catalog_models(config, document) if row["key"] == selected
        )
        if selected_row.get("billing") == SUBSCRIPTION_BILLING:
            profile = self._profiles.profile(str(selected_row["profile_id"]), owner_id=owner_id)
            snapshot = (profile or {}).get(MODEL_DIRECTORY_KEY)
            if isinstance(snapshot, dict):
                native = next(
                    (
                        row
                        for row in snapshot.get("models") or ()
                        if row.get("id") == selected_row.get("model_id")
                    ),
                    {},
                )
                selected_row.update(_subscription_directory_capability(native))
        catalog_rows, catalog_models = self._execution_catalog(
            config, document, selected_row, user_id=user_id
        )
        approval_model_name = str(selected_row.get(GATEWAY_APPROVAL_MODEL_KEY) or "")
        declared_options = selected_row.get(REASONING_OPTIONS_KEY)
        reasoning_options: list[dict[str, Any]] | None = list(declared_options or ()) or None
        capabilities = _runtime_capabilities(selected_row)
        model_run = ModelRun(
            provider_id=str(
                selected_row.get("profile_id") or selected_row.get("provider") or selected
            ),
            provider_label=str(
                selected_row.get("provider_label") or selected_row.get("provider") or selected
            ),
            model_id=wire_model_name(
                str(selected_row.get("model_id") or selected_row.get("model_name") or selected)
            ),
            provider_preset_id=str(selected_row.get(PROVIDER_PRESET_ID_FIELD) or ""),
        )
        resolve_turn_id = turn_id_provider if turn_id_provider is not None else self._turn_ids
        personal_profile_id, personal_model_id = parse_personal_model_key(selected)
        if personal_profile_id in self._profile_ids(document):
            profile = self._profiles.profile(personal_profile_id, owner_id=owner_id)
            if profile is not None and is_oauth_connection(profile):
                if self._subscriptions is None:
                    raise SessionModelUnavailableError("oauth_service_unavailable")
                registration = self._subscriptions.register(
                    owner_id,
                    personal_profile_id,
                    personal_model_id,
                    session_id,
                    {},
                    reasoning_effort=reasoning_effort,
                    reasoning_options=reasoning_options,
                    catalog_identity=json.dumps(
                        [asdict(entry) for entry in catalog_models], sort_keys=True
                    ),
                    catalog_activity=catalog_activity,
                    catalog_resolver=self._catalog_resolver(
                        catalog_rows,
                        selected_row,
                        user_id=user_id,
                        registration_owner=owner_id,
                        registration_connection=personal_profile_id,
                        session_id=session_id,
                    ),
                    allow_tools=allow_tools,
                )
                return SessionModelSpec(
                    key=selected,
                    model_run=model_run,
                    model_name=personal_model_id,
                    config={},
                    billing=SUBSCRIPTION_BILLING,
                    reasoning_options=reasoning_options,
                    capabilities=ModelCapabilities(
                        tool_protocol=ModelToolProtocol.PROVIDER_NATIVE,
                        input_modalities=capabilities.input_modalities,
                        reasoning_efforts=capabilities.reasoning_efforts,
                        native_agent_messages=False,
                    ),
                    catalog_models=catalog_models,
                    approval_model_name=approval_model_name,
                    codex_provider={
                        "base_url": registration.base_url,
                        "wire_api": ModelWireProtocol.RESPONSES.value,
                        # A local subscription bridge is not the built-in gateway route.
                        # Preserve its existing retry policy independently.
                        "stream_max_retries": SUBSCRIPTION_STREAM_MAX_RETRIES,
                        "request_max_retries": SUBSCRIPTION_REQUEST_MAX_RETRIES,
                        "proxy_bypass_hosts": _proxy_bypass_hosts(registration.proxy_bypass_host),
                    },
                )
            # ``apply_profile`` 是唯一让个人连接完全决定路由的入口: 它清掉内置配置里
            # 指向产品网关的 call_url 与 *_env 间接键, 再按声明的协议派生调用地址。
            runtime_config = apply_profile(
                config,
                personal_profile_id,
                self._profiles,
                model_id=personal_model_id,
            )
            _require_supported_personal_provider(runtime_config.get("provider"))
            runtime_config[MAX_OUTPUT_TOKENS_KEY] = selected_row.get(MAX_OUTPUT_TOKENS_KEY)
            runtime_config[OUTPUT_TOKEN_LIMIT_SUPPORTED_KEY] = selected_row.get(
                OUTPUT_TOKEN_LIMIT_SUPPORTED_KEY
            )
            runtime_model_ref = next(
                (
                    self._catalog_entry(row).model_ref
                    for row in catalog_rows
                    if row["key"] == selected
                ),
                "",
            )
            if not runtime_model_ref:
                raise SessionModelUnavailableError(MODEL_CATALOG_UNAVAILABLE)
            personal_provider, personal_environment = _codex_provider(
                runtime_config,
                self._completions,
                session_id=session_id,
                reasoning_effort=reasoning_effort,
                reasoning_options=reasoning_options,
                thinking=thinking,
                turn_id_provider=resolve_turn_id,
                source_text=source_text,
                runtime_model_ref=runtime_model_ref,
                renewal_source=lambda: (
                    owner_id,
                    selected,
                    self._config(),
                    self._profiles.profile(personal_profile_id, owner_id=owner_id),
                ),
                catalog_resolver=self._catalog_resolver(
                    catalog_rows,
                    selected_row,
                    user_id=user_id,
                    registration_owner="",
                    session_id=session_id,
                    catalog_activity=catalog_activity,
                ),
                allow_tools=allow_tools,
            )
            return SessionModelSpec(
                key=selected,
                model_run=model_run,
                model_name=wire_model_name(str(runtime_config.get("model_name") or "").strip()),
                runtime_model_ref=runtime_model_ref,
                config=runtime_config,
                billing=API_BILLING,
                reasoning_options=reasoning_options,
                capabilities=capabilities,
                catalog_models=catalog_models,
                approval_model_name=approval_model_name,
                executable=self._settings.runtime_executable(),
                codex_provider=personal_provider,
                process_environment=personal_environment,
            )
        choice = resolve_model_choice(selected, config)
        runtime_config = apply_model_to_config(config, choice)
        runtime_config[MAX_OUTPUT_TOKENS_KEY] = selected_row.get(MAX_OUTPUT_TOKENS_KEY)
        runtime_config[OUTPUT_TOKEN_LIMIT_SUPPORTED_KEY] = selected_row.get(
            OUTPUT_TOKEN_LIMIT_SUPPORTED_KEY
        )
        billing = str(choice.get("billing") or API_BILLING).strip()
        if str(user_id or "").strip() == LOCAL_USER_ID and not _api_key(runtime_config):
            raise SessionModelUnavailableError(GATEWAY_LOGIN_REQUIRED_ERROR)
        provider, environment = _codex_provider(
            runtime_config,
            self._completions,
            session_id=session_id,
            user_id=user_id,
            account_tokens=self._account_tokens,
            reasoning_effort=reasoning_effort,
            reasoning_options=reasoning_options,
            thinking=thinking,
            turn_id_provider=resolve_turn_id,
            source_text=source_text,
            renewal_source=lambda: (owner_id, selected, self._config()),
            approval_model_ref=approval_model_name,
            catalog_resolver=self._catalog_resolver(
                catalog_rows,
                selected_row,
                user_id=user_id,
                registration_owner=user_id,
                session_id=session_id,
                catalog_activity=catalog_activity,
            ),
            allow_tools=allow_tools,
        )
        return SessionModelSpec(
            key=selected,
            model_run=model_run,
            model_name=wire_model_name(str(runtime_config.get("model_name") or "").strip()),
            config=runtime_config,
            billing=billing,
            reasoning_options=reasoning_options,
            capabilities=capabilities,
            catalog_models=catalog_models,
            approval_model_name=approval_model_name,
            executable=self._settings.runtime_executable(),
            codex_provider=provider,
            process_environment=environment,
        )

    def rebind_owner(self, session_id: str, user_id: str) -> int:
        """Move one session's outbound metering identity to the account driving it now.

        Called when a warm session is handed to a different logged-in account: the bridge
        resolves the token from that account's slot, so leaving the old id in place makes every
        model call reach for a signed-out credential.
        """

        return self._completions.rebind_owner(session_id, user_id)

    def account_turn_active(self, session_id: str) -> bool:
        return self._completions.account_turn_active(session_id)

    async def suspend_session(self, session_id: str) -> None:
        await self._completions.suspend(session_id)

    def bridge_id_of(self, base_url: str) -> str | None:
        return self._completions.bridge_id_of(base_url)

    def held_binding_state(self, session_id: str) -> dict[str, object]:
        """Sync read-only view of the binding the attached native runtime holds."""

        held = self._held_registration(session_id) if self._held_registration is not None else None
        return {
            "bridge_backed": bool(held),
            "bridge_id": held or "",
            "alive": self._completions.is_live_registration(held) if held else False,
        }

    def release_session(self, session_id: str) -> int:
        """Drop the bridge registrations a closed session owned.

        Called from ``LiveSession.aclose``. Without it a closed session's ``bridge_id``
        stays callable (loopback reachability is the only check) until the TTL sweep runs,
        and every open/rebind/resume would leak one more entry holding an api key.
        """

        return self._completions.release(session_id)

    @staticmethod
    def usage(session_id: str) -> dict[str, Any]:
        return {
            "session_id": session_id or None,
            "input_tokens": 0,
            "output_tokens": 0,
            "cost_usd": None,
        }

    @staticmethod
    def _config() -> dict[str, Any]:
        try:
            return load_builtin_work_config()
        except (FileNotFoundError, ValueError):
            return {}

    @classmethod
    def _catalog_models(
        cls, config: dict[str, Any], document: Mapping[str, Any]
    ) -> list[dict[str, Any]]:
        """Combine the built-in catalogue with the user's own endpoints.

        个人条目**不经** ``available_models``: 那条路径按 ``base_url`` 匹配决定用网关目录
        还是已清空的通用目录, 让个人端点参与进去会把「加了自己的端点, 内置模型列表空了」
        这个漂移带进来。产品层追加则对内置枚举零影响。
        """

        return [*cls._available(config), *cls._personal_items(document)]

    def _catalog_scope(
        self,
        config: dict[str, Any],
        document: Mapping[str, Any],
        row: Mapping[str, Any],
    ) -> tuple[str, str]:
        profile_id = str(row.get("profile_id") or "")
        if profile_id:
            profile = next(
                (item for item in document.get("profiles") or () if item.get("id") == profile_id),
                None,
            )
            if profile is None:
                raise SessionModelUnavailableError(MODEL_CATALOG_UNAVAILABLE)
            endpoint = _base_url(profile).rstrip("/") + RESPONSES_SUFFIX
            if (
                is_oauth_connection(profile)
                or profile_wire_api(profile) == ModelWireProtocol.CHAT_COMPLETIONS.value
                or self._completions.accepts_source(endpoint)
            ):
                return BRIDGED_CATALOG_SCOPE, ""
            return DIRECT_CATALOG_SCOPE, profile_id
        choice = resolve_model_choice(str(row["key"]), config)
        runtime_config = apply_model_to_config(config, choice)
        endpoint = str(runtime_config.get("call_url") or "")
        if not endpoint:
            endpoint = _base_url(runtime_config).rstrip("/") + RESPONSES_SUFFIX
        if (
            self._account_tokens is not None
            or endpoint.endswith(CHAT_COMPLETIONS_SUFFIX)
            or self._completions.accepts_source(endpoint)
        ):
            return BRIDGED_CATALOG_SCOPE, ""
        return DIRECT_CATALOG_SCOPE, str(row["key"])

    def _catalog_rows(
        self,
        config: dict[str, Any],
        document: Mapping[str, Any],
        selected_row: Mapping[str, Any],
        *,
        user_id: str,
    ) -> list[dict[str, Any]]:
        scope = self._catalog_scope(config, document, selected_row)
        owner_id = self._owner_id(user_id)
        profiles = []
        for profile in document.get("profiles") or ():
            if profile.get(ENABLED_KEY) and is_oauth_connection(profile):
                private = self._profiles.profile(str(profile["id"]), owner_id=owner_id) or {}
                profile = {**profile, MODEL_DIRECTORY_KEY: private.get(MODEL_DIRECTORY_KEY)}
            profiles.append(profile)
        rows = [
            *self._available(config),
            *self._personal_items({"profiles": profiles}, preload=True),
        ]
        self._mark_gateway_credential_gate(rows, config, user_id)
        self._mark_subscription_gate(rows, owner_id)
        scoped = [
            (
                {
                    **row,
                    "runtime_model_ref": "personal-"
                    + hashlib.sha256(str(row["key"]).encode()).hexdigest(),
                }
                if scope[0] == BRIDGED_CATALOG_SCOPE
                and row.get("source") == PERSONAL_MODEL_SOURCE
                and row.get("billing") == API_BILLING
                else row
            )
            for row in sorted(rows, key=lambda item: str(item["key"]))
            if not row.get("disabled") and self._catalog_scope(config, document, row) == scope
        ]
        required_refs = set()
        optional_sources: dict[str, set[str]] = {}
        for row in scoped:
            entry = self._catalog_entry(row)
            if entry.optional_preload:
                optional_sources.setdefault(entry.model_ref, set()).add(entry.native_catalog_source)
            else:
                required_refs.update((entry.model_ref, entry.approval_model_ref))
        return [
            (
                {**row, OPTIONAL_PRELOAD_KEY: True}
                if row.get("billing") == SUBSCRIPTION_BILLING
                and row.get("profile_id") != selected_row.get("profile_id")
                else row
            )
            for row in scoped
            if not row.get(OPTIONAL_PRELOAD_KEY)
            or (
                (ref := self._catalog_entry(row).model_ref) not in required_refs
                and len(optional_sources[ref]) == 1
            )
        ]

    @staticmethod
    def _catalog_entry(row: Mapping[str, Any]) -> ModelCatalogEntry:
        capabilities = _runtime_capabilities(row)
        if row.get("billing") == SUBSCRIPTION_BILLING:
            capabilities = replace(
                capabilities,
                tool_protocol=ModelToolProtocol.PROVIDER_NATIVE,
                native_agent_messages=False,
            )
        return ModelCatalogEntry(
            model_ref=str(row.get("runtime_model_ref") or "")
            or wire_model_name(str(row.get("model_id") or row.get("model_name") or "")),
            capabilities=capabilities,
            context_window=_optional_int(row.get(CONTEXT_WINDOW_KEY)),
            approval_model_ref=str(row.get(GATEWAY_APPROVAL_MODEL_KEY) or ""),
            native_catalog_source=(
                str(row["profile_id"])
                if capabilities.tool_protocol is ModelToolProtocol.PROVIDER_NATIVE
                else ""
            ),
            optional_preload=bool(row.get(OPTIONAL_PRELOAD_KEY)),
        )

    def _execution_catalog(
        self,
        config: dict[str, Any],
        document: Mapping[str, Any],
        selected_row: Mapping[str, Any],
        *,
        user_id: str,
    ) -> tuple[list[dict[str, Any]], tuple[ModelCatalogEntry, ...]]:
        rows = self._catalog_rows(config, document, selected_row, user_id=user_id)
        try:
            return rows, self._catalog_entries(rows)
        except ModelCatalogDefinitionConflict:
            # The runtime indexes its catalog by wire model name. Narrow an
            # ambiguous snapshot to the authority of the selected product key.
            connection = selected_row.get("profile_id")
            rows = [row for row in rows if row.get("profile_id") == connection]
        try:
            return rows, self._catalog_entries(rows)
        except ModelCatalogDefinitionConflict:
            # Multiple product keys in one connection can normalize to the
            # same wire name. The selected key still identifies one definition.
            rows = [row for row in rows if row["key"] == selected_row["key"]]
            return rows, self._catalog_entries(rows)

    @classmethod
    def _catalog_entries(cls, rows: list[dict[str, Any]]) -> tuple[ModelCatalogEntry, ...]:
        entries: dict[str, ModelCatalogEntry] = {}
        for row in rows:
            entry = cls._catalog_entry(row)
            model_ref = entry.model_ref
            if not model_ref:
                continue
            previous = entries.setdefault(model_ref, entry)
            if previous != entry:
                raise ModelCatalogDefinitionConflict(model_ref)
        for approval_model in sorted(
            {entry.approval_model_ref for entry in entries.values()} - {""}
        ):
            capability = bundled_registry().lookup(approval_model, GATEWAY_CONNECTION)
            if not capability.declared:
                raise SessionModelUnavailableError(
                    f"auto review model capability is undeclared: {approval_model}"
                )
            reviewer = apply_capability(
                {"model_name": approval_model}, capability, lane=GATEWAY_CONNECTION
            )
            entry = ModelCatalogEntry(
                model_ref=approval_model,
                capabilities=_runtime_capabilities(reviewer),
                context_window=_optional_int(reviewer.get(CONTEXT_WINDOW_KEY)),
                approval_model_ref=approval_model,
            )
            previous = entries.setdefault(approval_model, entry)
            if previous != entry:
                raise ModelCatalogDefinitionConflict(approval_model)
        return tuple(entries[model_ref] for model_ref in sorted(entries))

    def _catalog_resolver(
        self,
        frozen_rows: list[dict[str, Any]],
        selected_row: Mapping[str, Any],
        *,
        user_id: str,
        registration_owner: str,
        registration_connection: str = "",
        catalog_activity: ActivityLease | None = None,
        session_id: str = "",
    ) -> Callable[[str, str], Awaitable[dict[str, Any]]] | None:
        native_connections = tuple(
            sorted(
                {
                    str(row["profile_id"])
                    for row in frozen_rows
                    if row.get("billing") == SUBSCRIPTION_BILLING
                }
            )
        )
        if not native_connections:
            return None
        native_models = {
            connection_id: {
                self._catalog_entry(row).model_ref
                for row in frozen_rows
                if row.get("profile_id") == connection_id
            }
            for connection_id in native_connections
        }
        admitted_refs = set().union(*native_models.values())
        owner_id = self._owner_id(user_id)
        selected_key = str(selected_row["key"])
        required_rows = {
            str(row["key"]): self._catalog_entry(row)
            for row in frozen_rows
            if (row.get("billing") == SUBSCRIPTION_BILLING and not row.get(OPTIONAL_PRELOAD_KEY))
            or row["key"] == selected_key
        }
        required_native_models = {
            connection_id: {
                entry.model_ref
                for entry in required_rows.values()
                if entry.native_catalog_source == connection_id
            }
            for connection_id in native_connections
        }

        def rejected(
            reason: CatalogValidationReason,
            phase: CatalogValidationPhase,
            error: str,
            *,
            connection_id: str = "",
            model_ref: str = "",
            row_index: int | None = None,
            received_count: int | None = None,
            missing_count: int | None = None,
        ) -> SessionModelUnavailableError:
            # Fingerprints correlate catalog entries without logging upstream text,
            # credentials, account identifiers, or user-defined model/connection names.
            diagnostic = {
                "reason": reason,
                "phase": phase,
                "session_id": session_id,
                "selected_ref": hashlib.sha256(selected_key.encode()).hexdigest(),
                "connection_ref": (
                    hashlib.sha256(connection_id.encode()).hexdigest() if connection_id else None
                ),
                "model_ref": hashlib.sha256(model_ref.encode()).hexdigest() if model_ref else None,
                "connection_count": len(native_connections),
                "required_count": len(native_models.get(connection_id, required_rows)),
                "received_count": received_count,
                "missing_count": missing_count,
                "row_index": row_index,
            }
            LOGGER.warning(
                "model_catalog_validation_failed %s", json.dumps(diagnostic, sort_keys=True)
            )
            return SessionModelUnavailableError(error)

        def validate(phase: CatalogValidationPhase) -> dict[str, ModelCatalogEntry]:
            current_config = self._config()
            current_document = self._profiles.list(owner_id=owner_id)
            current_row = next(
                (
                    row
                    for row in self._catalog_models(current_config, current_document)
                    if row["key"] == selected_key
                ),
                None,
            )
            if current_row is None:
                raise rejected(
                    CatalogValidationReason.SELECTED_MODEL_MISSING, phase, MODEL_CATALOG_STALE
                )
            current_rows = {
                str(row["key"]): self._catalog_entry(row)
                for row in self._catalog_rows(
                    current_config, current_document, current_row, user_id=user_id
                )
            }
            if any(current_rows.get(key) != entry for key, entry in required_rows.items()):
                raise rejected(
                    CatalogValidationReason.REQUIRED_MODELS_CHANGED, phase, MODEL_CATALOG_STALE
                )
            return current_rows

        def native_definitions(
            connection_id: str, payload: dict[str, Any]
        ) -> dict[str, dict[str, Any]]:
            source = payload.get("models")
            required = required_native_models[connection_id]
            if not isinstance(source, list) or (not source and required):
                raise rejected(
                    (
                        CatalogValidationReason.EMPTY_MODELS
                        if isinstance(source, list)
                        else CatalogValidationReason.INVALID_MODELS
                    ),
                    CatalogValidationPhase.PAYLOAD,
                    MODEL_CATALOG_UNAVAILABLE,
                    connection_id=connection_id,
                    received_count=len(source) if isinstance(source, list) else None,
                )
            definitions: dict[str, dict[str, Any]] = {}
            for row_index, row in enumerate(source):
                if (
                    not isinstance(row, dict)
                    or not isinstance(row.get("slug"), str)
                    or not row["slug"]
                ):
                    raise rejected(
                        CatalogValidationReason.INVALID_MODEL,
                        CatalogValidationPhase.PAYLOAD,
                        MODEL_CATALOG_UNAVAILABLE,
                        connection_id=connection_id,
                        row_index=row_index,
                        received_count=len(source),
                    )
                model_ref = row["slug"]
                previous = definitions.setdefault(model_ref, row)
                if previous != row:
                    raise rejected(
                        CatalogValidationReason.CONFLICTING_MODEL,
                        CatalogValidationPhase.PAYLOAD,
                        f"{MODEL_CATALOG_CONFLICT}: {model_ref}",
                        connection_id=connection_id,
                        model_ref=model_ref,
                        row_index=row_index,
                        received_count=len(source),
                    )
            missing = required.difference(definitions)
            if missing:
                raise rejected(
                    CatalogValidationReason.MISSING_MODELS,
                    CatalogValidationPhase.PAYLOAD,
                    MODEL_CATALOG_UNAVAILABLE,
                    connection_id=connection_id,
                    received_count=len(source),
                    missing_count=len(missing),
                )
            return definitions

        async def read() -> dict[str, Any]:
            validate(CatalogValidationPhase.BEFORE_FETCH)
            subscriptions = self._subscriptions
            if subscriptions is None:
                raise rejected(
                    CatalogValidationReason.SUBSCRIPTIONS_UNAVAILABLE,
                    CatalogValidationPhase.BEFORE_FETCH,
                    MODEL_CATALOG_UNAVAILABLE,
                )
            selected_connection = selected_row.get("profile_id")
            selected_payload = (
                await subscriptions.catalog(owner_id, selected_connection)
                if selected_connection in native_connections
                else None
            )
            current_rows = validate(CatalogValidationPhase.AFTER_FETCH)
            rows: dict[str, dict[str, Any]] = {}
            extra_rows: dict[str, dict[str, Any]] = {}
            conflicting_extras: set[str] = set()
            for connection_id in native_connections:
                if connection_id == selected_connection:
                    payload = selected_payload
                else:
                    if any(
                        current_rows.get(row["key"]) != self._catalog_entry(row)
                        for row in frozen_rows
                        if row.get("profile_id") == connection_id
                    ):
                        continue
                    payload = subscriptions.cached_catalog(owner_id, connection_id)
                if payload is None:
                    continue
                try:
                    definitions = native_definitions(connection_id, payload)
                except SessionModelUnavailableError:
                    if connection_id == selected_connection:
                        raise
                    continue
                rows.update(
                    {
                        model_ref: copy.deepcopy(definitions[model_ref])
                        for model_ref in native_models[connection_id].intersection(definitions)
                    }
                )
                for model_ref in definitions.keys() - admitted_refs:
                    definition = definitions[model_ref]
                    if extra_rows.setdefault(model_ref, definition) != definition:
                        conflicting_extras.add(model_ref)
            rows.update(
                {
                    model_ref: copy.deepcopy(definition)
                    for model_ref, definition in extra_rows.items()
                    if model_ref not in conflicting_extras
                }
            )
            return {"models": [rows[model_ref] for model_ref in sorted(rows)]}

        async def resolve(owner: str, connection: str) -> dict[str, Any]:
            if owner != registration_owner or connection != registration_connection:
                raise rejected(
                    CatalogValidationReason.REGISTRATION_MISMATCH,
                    CatalogValidationPhase.REGISTRATION,
                    MODEL_CATALOG_UNAVAILABLE,
                )
            if catalog_activity is None:
                return await read()
            with self._activities.continue_from(catalog_activity, ActivityDomain.MODEL):
                return await read()

        return resolve

    @staticmethod
    def _personal_items(
        document: Mapping[str, Any], *, hidden: bool = False, preload: bool = False
    ) -> list[dict[str, Any]]:
        """Project enabled connections' selected models, one visibility partition at a time.

        ``hidden`` 取「用户关掉了显示」的那一半。两个分区共用同一套投影, 模型管理页才能列出
        已隐藏的模型供恢复, 而不必在前端重算厂商标签和复合 key —— 那会变成第二份真值。
        """

        preset_labels = preset_provider_labels()
        items: list[dict[str, Any]] = []
        for profile in document.get("profiles") or ():
            if not bool(profile.get(ENABLED_KEY)):
                continue
            profile_id = str(profile.get("id") or "")
            vendor, vendor_preset_id = _vendor_label(profile, preset_labels)
            selected = profile.get(SELECTED_MODELS_KEY) or ()
            selected_ids = {model.get(MODEL_ID_KEY) for model in selected}
            models = selected
            if preload and is_oauth_connection(profile):
                directory = profile.get(MODEL_DIRECTORY_KEY)
                discovered = directory.get("models") if isinstance(directory, Mapping) else None
                by_id = {
                    str(model.get(MODEL_ID_KEY) or ""): model
                    for model in (discovered if isinstance(discovered, list) else ())
                    if isinstance(model, Mapping)
                }
                for model in selected:
                    model_id = str(model.get(MODEL_ID_KEY) or "")
                    native = by_id.get(model_id)
                    by_id[model_id] = (
                        {**model, **_subscription_directory_capability(native)}
                        if native is not None
                        else model
                    )
                models = by_id.values()
            for model in models:
                model_id = str(model.get(MODEL_ID_KEY) or "")
                if not model_id:
                    continue
                if bool(model.get(MODEL_HIDDEN_KEY)) != hidden and not (
                    preload and is_oauth_connection(profile)
                ):
                    continue
                model_label = str(model.get(MODEL_LABEL_KEY) or "") or model_id
                items.append(
                    {
                        "key": personal_model_key(profile_id, model_id),
                        "label": f"{vendor} · {model_label}" if vendor else model_label,
                        "provider": str(profile.get("provider") or ""),
                        "provider_label": vendor,
                        **(
                            {PROVIDER_PRESET_ID_FIELD: vendor_preset_id} if vendor_preset_id else {}
                        ),
                        "model_label": model_label,
                        "model_name": model_id,
                        "model_id": model_id,
                        **(
                            {OPTIONAL_PRELOAD_KEY: True}
                            if preload and model_id not in selected_ids
                            else {}
                        ),
                        **_personal_capability(model, profile, model_id),
                        "source": PERSONAL_MODEL_SOURCE,
                        "profile_id": profile_id,
                        "billing": (
                            SUBSCRIPTION_BILLING if is_oauth_connection(profile) else API_BILLING
                        ),
                        "reasoning_effort": "",
                    }
                )
        return items

    @staticmethod
    def _profile_ids(document: Mapping[str, Any]) -> set[str]:
        return {str(profile.get("id") or "") for profile in document.get("profiles") or ()}

    @staticmethod
    def _available(config: dict[str, Any]) -> list[dict[str, Any]]:
        # Native runtime authentication is not a product model connection. Until a
        # subscription connection supplies its own transport, it cannot be offered.
        return [
            dict(row)
            for row in available_models(config)
            if not bool(row.get("disabled")) and row.get("billing") != SUBSCRIPTION_BILLING
        ]

    @staticmethod
    def _requires_gateway_credential(item: Mapping[str, Any]) -> bool:
        """内置网关模型（非 Codex 订阅、非个人连接）调用时需要网关鉴权凭据。"""

        return (
            str(item.get("billing") or "") != SUBSCRIPTION_BILLING
            and str(item.get("source") or "") != PERSONAL_MODEL_SOURCE
        )

    @staticmethod
    def _gateway_credential_absent(config: Mapping[str, Any], user_id: str) -> bool:
        """网关凭据是否缺失：未登录（回落 local / 无身份）且 config 无自配 api_key。

        登录用户的真实 sub 会在调用时带出 access JWT；未登录回落 ``local``，网关只能拒。
        自建 / 自托管在 config 里显式配了 ``api_key`` 的场景不受影响。
        """

        if str(user_id or "").strip() not in ("", LOCAL_USER_ID):
            return False
        return not _api_key(config)

    def _selected_key(self, config: dict[str, Any], models: list[dict[str, Any]]) -> str:
        available = {str(row.get("key") or "") for row in models}
        selected = self._settings.runtime_model() or current_model_key(config)
        if selected in available:
            return selected
        # An explicitly selected retired native connection must not silently switch
        # subscription usage to a paid API connection. The user selects a replacement.
        if selected == RETIRED_NATIVE_MODEL_KEY or selected.startswith(OAUTH_PROFILE_ID_PREFIX):
            return ""
        configured = current_model_key(config)
        if configured in available:
            return configured
        return ""


def _vendor_label(profile: Mapping[str, Any], preset_labels: Mapping[str, str]) -> tuple[str, str]:
    """Return the vendor label and its preset identity only when that branch supplied it.

    The stored ``provider`` is only the wire family (``openai``), so it is useless as a
    vendor name. A connection's own label wins, then the preset it declared, then the
    endpoint host — anything rather than letting a raw key reach the model menu.
    """

    own_label = str(profile.get("preview_name") or "").strip()
    if own_label:
        return own_label, ""
    preset_id = str(profile.get(PRESET_ID_KEY) or "").strip()
    preset_label = preset_labels.get(preset_id, "")
    if preset_label:
        return preset_label, preset_id
    return str(urlparse(str(profile.get("base_url") or "")).hostname or ""), ""


def _personal_capability(
    model: Mapping[str, Any], profile: Mapping[str, Any], model_id: str
) -> dict[str, Any]:
    """Project capabilities from user declarations or an exact official endpoint.

    自定义/代理端点仍严格遵守 proposal 78 I3：同一 id 可能是量化版或被代理
    截断，因此只信用户声明。但当 base_url 精确命中一条声明为厂商直连的预置时，
    该端点与 wire model 共同构成已验证坐标，可使用内置能力声明。用户显式声明始终覆盖
    厂商默认；未命中受信端点的字段仍按未确认收敛（fail-closed）。
    """

    trusted_endpoint = is_oauth_connection(profile) or uses_vendor_capability_registry(
        str(profile.get("base_url") or "")
    )
    registry_capability = bundled_registry().lookup(model_id) if trusted_endpoint else None
    vendor = (
        registry_capability
        if registry_capability is not None and registry_capability.declared
        else None
    )
    out = apply_capability({}, vendor, lane=PERSONAL_MODEL_SOURCE) if vendor else {}
    unresolved: list[str] = []
    provenance = dict(out.get(CAPABILITY_PROVENANCE_KEY) or {})

    modalities = _declared_list(model, INPUT_MODALITIES_KEY)
    if modalities is None:
        if vendor is None or vendor.input_modalities is None:
            # 连接级两个布尔是既有声明面（设置页尚无模态入口），沿用其保守默认。
            out[IMAGE_INPUT_KEY] = bool(profile.get(IMAGE_INPUT_KEY, False))
            out[PDF_INPUT_KEY] = bool(profile.get(PDF_INPUT_KEY, False))
            unresolved.append("modalities")
    else:
        out[INPUT_MODALITIES_KEY] = modalities
        out.update(modality_flags(modalities))
        provenance["modalities"] = CAPABILITY_PROVENANCE_USER

    for key in DECLARED_CAPABILITY_INT_KEYS:
        declared = _optional_int(model.get(key)) or _optional_int(profile.get(key))
        if declared is None:
            if key not in out:
                unresolved.append(key)
            continue
        out[key] = declared
        provenance["limits"] = CAPABILITY_PROVENANCE_USER

    efforts = _declared_list(model, REASONING_EFFORTS_KEY)
    if efforts:
        options = out.get(REASONING_OPTIONS_KEY) or []
        effort = {
            **(reasoning_option(options, EFFORT_FORM) or {}),
            "kind": EFFORT_FORM,
            "values": efforts,
        }
        effort.pop("default", None)
        out[REASONING_EFFORTS_KEY] = efforts
        # An effort override does not revoke an independently verified toggle or budget.
        out[REASONING_OPTIONS_KEY] = [
            effort,
            *(option for option in options if option.get("kind") != EFFORT_FORM),
        ]
        provenance["reasoning"] = CAPABILITY_PROVENANCE_USER
    elif vendor is None or vendor.reasoning_options is None:
        out[REASONING_EFFORTS_KEY] = None
        out[REASONING_OPTIONS_KEY] = None
        unresolved.append("reasoning")

    out[CAPABILITY_DECLARED_KEY] = bool(provenance) or bool(vendor and vendor.declared)
    out[CAPABILITY_PROVENANCE_KEY] = provenance
    if unresolved:
        out[CAPABILITY_REASON_KEY] = ";".join(
            unverified_reason(field_name, PERSONAL_MODEL_SOURCE) for field_name in unresolved
        )
    hint = vendor_capability_hint(model_id)
    if hint:
        out[CAPABILITY_HINT_KEY] = hint
    return out


def _subscription_directory_capability(native: Mapping[str, Any]) -> dict[str, Any]:
    """Project the authenticated directory consistently for menu and execution."""
    out: dict[str, Any] = {}
    modalities = _declared_list(native, INPUT_MODALITIES_KEY)
    if modalities and all(modality in MODALITY_KINDS for modality in modalities):
        out.update({INPUT_MODALITIES_KEY: modalities, **modality_flags(modalities)})
    efforts = native.get(REASONING_EFFORTS_KEY)
    # Older snapshots may contain levels that the current client cannot select.
    if isinstance(efforts, list):
        efforts = subscription_efforts(efforts)
    default = str(native.get("reasoning_effort") or "").strip().lower()
    options = native.get(REASONING_OPTIONS_KEY)
    if efforts is not None:
        out[REASONING_EFFORTS_KEY] = efforts
    if options is not None:
        out[REASONING_OPTIONS_KEY] = options
    elif isinstance(efforts, list):
        option: dict[str, Any] = {"kind": EFFORT_FORM, "values": efforts}
        if default in efforts:
            option["default"] = default
        out[REASONING_OPTIONS_KEY] = [option] if efforts else []
    out["reasoning_effort"] = default if default in (efforts or ()) else ""
    return out


def _declared_list(entry: Mapping[str, Any], key: str) -> list[str] | None:
    """Read one user-declared enum set; ``None`` means「没声明」而不是「声明为空集」."""

    value = entry.get(key)
    if not isinstance(value, list):
        return None
    items = list(dict.fromkeys(str(item).strip().lower() for item in value if str(item).strip()))
    return items or None


def _require_supported_personal_provider(provider: Any) -> None:
    """Refuse a personal provider whose upstream protocol has no translation leg."""

    if str(provider or "").strip().lower() not in BYOK_SUPPORTED_PROVIDERS:
        raise SessionModelUnavailableError(PERSONAL_PROVIDER_UNSUPPORTED_ERROR)


def _codex_provider(
    config: Mapping[str, Any],
    completions: CompletionBridge,
    *,
    session_id: str = "",
    user_id: str = "",
    account_tokens: Any | None = None,
    reasoning_effort: str | None = None,
    reasoning_options: list[dict[str, Any]] | None = None,
    thinking: ModelThinking | None = None,
    turn_id_provider: Callable[[str], str] | None = None,
    source_text: str | None = None,
    approval_model_ref: str = "",
    runtime_model_ref: str = "",
    catalog_resolver: Callable[[str, str], Awaitable[dict[str, Any]]] | None = None,
    allow_tools: bool = True,
    renewal_source: Callable[[], object] | None = None,
) -> tuple[dict[str, Any], dict[str, str]]:
    base_url = _base_url(config)
    if not base_url:
        raise SessionModelUnavailableError("ScholarSeed model API base_url is missing")
    api_key = _api_key(config)
    headers = config.get("headers")
    private_headers = dict(headers) if isinstance(headers, Mapping) else {}
    call_url = str(config.get("call_url") or "").strip()
    chat_completions = call_url.endswith(CHAT_COMPLETIONS_SUFFIX)
    responses_endpoint = f"{base_url.rstrip('/')}{RESPONSES_SUFFIX}"
    # endpoint 归属是产品拓扑事实（只有自有网关有重试+降级链），在这一层判定一次，
    # 再投影成出站重试预算随 provider dict 下行；adapter 只应用预算，不认网关地址。
    gateway_owned = completions.accepts_source(call_url or responses_endpoint)
    stream_max_retries, request_max_retries = (
        (GATEWAY_STREAM_MAX_RETRIES, GATEWAY_REQUEST_MAX_RETRIES)
        if gateway_owned
        else (BYOK_STREAM_MAX_RETRIES, BYOK_REQUEST_MAX_RETRIES)
    )
    if (
        chat_completions
        or (
            runtime_model_ref
            and runtime_model_ref != wire_model_name(str(config.get("model_name") or ""))
        )
        or bool(session_id)
        or not allow_tools
        or reasoning_effort is not None
        or account_tokens is not None
        or gateway_owned
        or _optional_int(config.get(MAX_OUTPUT_TOKENS_KEY)) is not None
    ):
        # 会话 id 按会话固定，可以随注册快照；用户 token 7 天到期且现在直接站网关的鉴权位
        # （验签腿必须校 exp），所以必须**调用时动态取** —— 注册时快照会让长会话后期整批 401。
        # 身份本身也不能随闭包钉死：桌面端可以在会话热着的时候切号，之后由 rebind_owner
        # 把 owner_id 挪到当前账号（见 CompletionUpstream）。
        # 轮 id 同理但更甚：一次注册要跨这个会话之后所有的轮，快照只会把整会话记成一轮，
        # 所以它也是**调用时动态取**的钩子（形状对齐 token_provider）。
        metering_headers = dict(private_headers)
        if session_id:
            metering_headers[CONV_MESSAGE_ID_HEADER] = session_id
        selected_model = wire_model_name(str(config.get("model_name") or ""))
        allowed_models = frozenset({selected_model, approval_model_ref} - {""})

        def request_policy(payload: Mapping[str, Any]) -> dict[str, Any]:
            model = str(payload.get("model") or "")
            if runtime_model_ref and model == runtime_model_ref:
                model = selected_model
            if model not in allowed_models:
                raise SessionModelUnavailableError(MODEL_UNAVAILABLE_ERROR)
            request = {**payload, "model": model}
            maximum = (
                _optional_int(config.get(MAX_OUTPUT_TOKENS_KEY))
                if model == selected_model
                else None
            )
            if model != selected_model and gateway_owned:
                maximum = _optional_int(
                    bundled_registry()
                    .lookup(model, GATEWAY_CONNECTION)
                    .limits.get(MAX_OUTPUT_LIMIT_KEY)
                )
            if maximum is not None and config.get(OUTPUT_TOKEN_LIMIT_SUPPORTED_KEY) is not False:
                budget_key = (
                    chat_output_token_parameter(base_url)
                    if chat_completions
                    else MAX_OUTPUT_TOKENS_KEY
                )
                requested = _optional_int(payload.get(budget_key)) or maximum
                if chat_completions and budget_key != CHAT_OUTPUT_TOKEN_PARAMETER:
                    converted_budget = (
                        _optional_int(request.pop(CHAT_OUTPUT_TOKEN_PARAMETER, None)) or maximum
                    )
                    requested = min(requested, converted_budget)
                request[budget_key] = min(requested, maximum)
            return request

        def renewal_intent() -> object:
            return (
                config,
                sorted(allowed_models),
                runtime_model_ref,
                user_id,
                account_tokens.revision if account_tokens is not None else None,
                renewal_source() if renewal_source is not None else None,
            )

        registration = completions.register(
            endpoint=call_url or responses_endpoint,
            responses_endpoint=responses_endpoint,
            wire_protocol=(
                ModelWireProtocol.CHAT_COMPLETIONS
                if chat_completions
                else ModelWireProtocol.RESPONSES
            ),
            api_key=api_key,
            headers=metering_headers,
            token_provider=(account_tokens.current if account_tokens is not None else None),
            turn_id_provider=turn_id_provider,
            source_text=source_text,
            owner_id=user_id,
            session_id=session_id,
            reasoning_effort=reasoning_effort,
            reasoning_options=reasoning_options,
            thinking=thinking,
            provider=str(config.get("provider") or ""),
            reasoning_summary_models=frozenset(
                model
                for model in allowed_models
                if gateway_owned
                and bundled_registry().lookup(model, GATEWAY_CONNECTION).responses_reasoning_summary
                is True
            ),
            approval_model_ref=approval_model_ref,
            catalog_resolver=catalog_resolver,
            request_policy=request_policy,
            allow_tools=allow_tools,
            renewal_source=renewal_intent,
        )
        return {
            "name": SCHOLARSEED_CODEX_PROVIDER_NAME,
            "base_url": registration.base_url,
            NATIVE_WEB_SEARCH_CAPABILITY_KEY: False if chat_completions else None,
            "wire_api": "responses",
            "requires_openai_auth": False,
            "supports_websockets": False,
            "stream_max_retries": stream_max_retries,
            "request_max_retries": request_max_retries,
            # 这条路 Codex 打的是本进程的本机通道，必须绕过宿主系统代理；与上游是
            # 网关还是 BYOK 无关 —— 判定依据是「经不经 bridge」，不是 endpoint 归属。
            "proxy_bypass_hosts": _proxy_bypass_hosts(registration.proxy_bypass_host),
        }, {}
    provider: dict[str, Any] = {
        "name": SCHOLARSEED_CODEX_PROVIDER_NAME,
        "base_url": base_url.rstrip("/"),
        "wire_api": "responses",
        "supports_websockets": False,
        "stream_max_retries": stream_max_retries,
        "request_max_retries": request_max_retries,
        # 直连外部上游：保持用户自己的代理语义，不声明任何豁免。
        "proxy_bypass_hosts": (),
    }
    environment: dict[str, str] = {}
    if api_key:
        provider["env_key"] = SCHOLARSEED_MODEL_API_KEY_ENV
        environment[SCHOLARSEED_MODEL_API_KEY_ENV] = api_key
    if isinstance(headers, Mapping):
        env_headers: dict[str, str] = {}
        for index, (raw_name, raw_value) in enumerate(headers.items()):
            name = str(raw_name).strip()
            value = str(raw_value).strip()
            if not name or not value:
                continue
            slug = HEADER_ENV_PATTERN.sub("_", name.upper()).strip("_") or str(index)
            env_name = f"{SCHOLARSEED_MODEL_HEADER_ENV_PREFIX}_{slug}_{index}"
            env_headers[name] = env_name
            environment[env_name] = value
        if env_headers:
            provider["env_http_headers"] = env_headers
    if not api_key and "env_http_headers" not in provider:
        raise SessionModelUnavailableError("ScholarSeed model API credential is missing")
    return provider, environment


def _base_url(config: Mapping[str, Any]) -> str:
    env_name = str(config.get("base_url_env") or "").strip()
    base = str(os.environ.get(env_name) or "").strip() if env_name else ""
    if not base:
        base = str(config.get("base_url") or "").strip()
    suffix = str(config.get("base_url_env_suffix") or "").strip().strip("/")
    return f"{base.rstrip('/')}/{suffix}" if base and suffix else base


def _api_key(config: Mapping[str, Any]) -> str:
    explicit = str(config.get("api_key") or "").strip()
    if explicit:
        return explicit
    names = [str(config.get("api_key_env") or "").strip()]
    names.extend(str(name).strip() for name in config.get("api_key_env_fallbacks") or ())
    provider = str(config.get("provider") or "openai").strip().lower()
    if provider in OPENAI_PROVIDER_ALIASES:
        names.append("OPENAI_API_KEY")
    elif provider:
        names.append(f"{provider.upper().replace('-', '_')}_API_KEY")
    for name in names:
        value = str(os.environ.get(name) or "").strip() if name else ""
        if value:
            return value
    return ""


def _model_metadata(config: Mapping[str, Any]) -> dict[str, Any]:
    context_window = config.get("context_window")
    if isinstance(context_window, int) and context_window > 0:
        return {"model_context_window": context_window}
    return {}


def _optional_int(value: Any) -> int | None:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return None
    return parsed if parsed > 0 else None


def _retry_budget(value: Any) -> int | None:
    """Project a declared retry budget; ``0`` is meaningful (no retry) and must survive."""

    if value is None:
        return None
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return None
    return parsed if parsed >= 0 else None


def _proxy_bypass_hosts(value: Any) -> tuple[str, ...]:
    """Normalize declared proxy-bypass hosts, dropping empty and duplicate entries."""

    if value is None:
        return ()
    declared = value if isinstance(value, (list, tuple)) else (value,)
    hosts = (str(host).strip() for host in declared)
    return tuple(dict.fromkeys(host for host in hosts if host))


__all__ = [
    "MODEL_UNAVAILABLE_ERROR",
    "ModelService",
    "PersonalConnectionRejectedError",
    "SessionModelSpec",
    "SessionModelUnavailableError",
]
