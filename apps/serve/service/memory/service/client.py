"""Memory JSON calls through the product's configured model and credential service."""

from __future__ import annotations

import asyncio
import json
import time
import uuid
from contextlib import contextmanager
from contextvars import ContextVar

from service.memory.domain.model import encoded, require
from service.platform.inference import (
    ModelInvocationLimits,
    ModelInvocationRequest,
    ModelInvocationStatus,
    OneShotModelProvider,
    ReasoningPolicy,
)
from service.platform.memory import MEMORY_INPUT_BYTES


class JSONModelClient:
    def __init__(self, provider: OneShotModelProvider) -> None:
        self.provider = provider
        self._session = ContextVar("memory_model_session", default=None)

    @contextmanager
    def session(self, owner: str, model_key: str, *, user_id: str = ""):
        token = self._session.set((owner, model_key, user_id or owner))
        try:
            yield
        finally:
            self._session.reset(token)

    async def complete(self, system: str, payload: dict, schema: dict, purpose: str) -> dict:
        scope = self._session.get()
        require(scope is not None, "memory_model_session_required")
        owner, model_key, user_id = scope
        started = time.monotonic()
        result = await self.provider.invoke(
            ModelInvocationRequest(
                invocation_id=uuid.uuid4().hex,
                owner_id=owner,
                user_id=user_id,
                project_id="",
                model_key=model_key,
                purpose="memory." + purpose,
                instructions=system,
                input_text=encoded(payload),
                limits=ModelInvocationLimits(MEMORY_INPUT_BYTES, None),
                output_schema=schema,
                json_output=True,
                reasoning_policy=ReasoningPolicy.LOW_LATENCY,
                require_tool_free=True,
            )
        )
        receipt = {
            "model": result.model_key,
            "elapsed_seconds": time.monotonic() - started,
            "usage": (
                {
                    "input_tokens": result.usage.input_tokens,
                    "output_tokens": result.usage.output_tokens,
                }
                if result.usage.receipt_id
                else None
            ),
        }
        if result.status is ModelInvocationStatus.CANCELLED:
            raise asyncio.CancelledError
        if result.status is not ModelInvocationStatus.COMPLETED:
            raise ModelCallError(result.error_code or result.status.value, receipt)
        try:
            output = json.loads(result.output_text)
            require(isinstance(output, dict), "memory_model_output_invalid")
        except ValueError as error:
            raise ModelCallError("memory_model_output_invalid", receipt) from error
        return {**receipt, "output": output}


class ModelCallError(ValueError):
    def __init__(self, category: str, receipt: dict) -> None:
        super().__init__("memory_model_call_failed:" + category)
        self.receipt = receipt
