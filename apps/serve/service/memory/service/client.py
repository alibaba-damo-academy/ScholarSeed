"""Single-attempt JSON model port for background memory jobs."""

from __future__ import annotations

import asyncio
import json
import time
import uuid
from collections.abc import Callable
from copy import deepcopy
from typing import Any
from urllib.parse import urlsplit

import httpx

from service.memory.domain.model import encoded, require

REQUEST_LIMIT = 32
REQUEST_LIMIT_ENV = "SCHOLARSEED_MEMORY_REQUEST_LIMIT"
CONNECT_TIMEOUT = 30.0
READ_TIMEOUT = 1200.0
REASONING_EFFORT = "medium"
WIRE_API = "responses"
EXTRACTION_PURPOSES = frozenset({"extraction"})
SCHEMA_NAME = "memory_output"
SCHEMA_MAPS = frozenset({"properties", "$defs", "definitions", "dependentSchemas"})
SCHEMA_LISTS = frozenset({"allOf", "anyOf", "oneOf", "prefixItems"})
SCHEMA_CHILDREN = frozenset(
    {
        "items",
        "additionalProperties",
        "unevaluatedProperties",
        "unevaluatedItems",
        "not",
        "if",
        "then",
        "else",
    }
)


def request_limit(value: str | None) -> int:
    """Parse the process memory request budget; an explicit bad value fails startup."""
    if value is None:
        return REQUEST_LIMIT
    require(
        isinstance(value, str) and value.strip().isascii() and value.strip().isdecimal(),
        "memory_request_limit_invalid",
    )
    limit = int(value.strip())
    require(limit > 0, "memory_request_limit_invalid")
    return limit


def _wire_schema(schema: dict | bool) -> dict | bool:
    """Remove only unsupported uniqueItems from schema nodes, not user field names."""
    if isinstance(schema, bool):
        return schema
    result = deepcopy(schema)
    result.pop("uniqueItems", None)
    for key, value in schema.items():
        if key in SCHEMA_MAPS:
            result[key] = {name: _wire_schema(child) for name, child in value.items()}
        elif key in SCHEMA_LISTS:
            result[key] = [_wire_schema(child) for child in value]
        elif key in SCHEMA_CHILDREN and isinstance(value, (dict, bool)):
            result[key] = _wire_schema(value)
    return result


class JSONModelClient:
    """Credentials and a process-wide request limiter are injected by composition."""

    def __init__(
        self,
        endpoint: str,
        credential: Callable[[], str],
        *,
        limiter: asyncio.Semaphore,
        extraction_model: str,
        maintenance_model: str,
        thinking_parameters: dict[str, Any] | None = None,
        timeout: float = READ_TIMEOUT,
    ) -> None:
        require(extraction_model.strip() and maintenance_model.strip(), "memory_model_unconfigured")
        parsed = urlsplit(endpoint)
        require(parsed.scheme == "https" and bool(parsed.hostname), "memory_endpoint_invalid")
        require(
            not parsed.username and not parsed.password and not parsed.query,
            "memory_endpoint_invalid",
        )
        self.endpoint = endpoint.rstrip("/")
        if self.endpoint.endswith("/chat/completions"):
            self.endpoint = self.endpoint.removesuffix("/chat/completions")
        if not self.endpoint.endswith("/responses"):
            self.endpoint += "/responses"
        self.credential = credential
        self.limiter = limiter
        self.extraction_model = extraction_model
        self.maintenance_model = maintenance_model
        self.thinking_parameters = (
            deepcopy(thinking_parameters)
            if thinking_parameters is not None
            else {"reasoning": {"effort": REASONING_EFFORT}}
        )
        self.timeout = timeout

    async def complete(self, system: str, payload: dict, schema: dict, purpose: str) -> dict:
        model = self.extraction_model if purpose in EXTRACTION_PURPOSES else self.maintenance_model
        response_format = {
            "type": "json_schema",
            "name": SCHEMA_NAME,
            "strict": True,
            "schema": _wire_schema(schema),
        }
        body = {
            "model": model,
            "input": [
                {"role": "system", "content": system},
                {"role": "user", "content": encoded({"input": payload, "output_schema": schema})},
            ],
            "stream": True,
            "store": False,
            "text": {"format": response_format},
            **self.thinking_parameters,
        }
        receipt = {
            "model": model,
            "request_id": uuid.uuid4().hex,
            "provider_request_id": "",
            "usage": None,
            "raw_text": "",
            "attempt": 1,
            "thinking": self.thinking_parameters,
            "wire_api": WIRE_API,
            "reasoning_effort": self.thinking_parameters.get("reasoning", {}).get("effort"),
            "finish_reason": "",
            "request_sent": False,
            "response_format": deepcopy(response_format),
        }
        queued = time.monotonic()
        started = queued
        parts = []
        reasoning_parts = []
        try:
            async with self.limiter:
                started = time.monotonic()
                receipt["queue_seconds"] = started - queued
                key = self.credential()
                require(bool(key), "memory_credential_unavailable")
                timeout = httpx.Timeout(self.timeout, connect=CONNECT_TIMEOUT)
                async with asyncio.timeout(self.timeout):
                    async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
                        receipt["request_sent"] = True
                        async with client.stream(
                            "POST",
                            self.endpoint,
                            json=body,
                            headers={"Authorization": "Bearer " + key},
                        ) as response:
                            receipt["http_status"] = response.status_code
                            require(
                                response.status_code == 200,
                                "memory_upstream_http_" + str(response.status_code),
                            )
                            async for line in response.aiter_lines():
                                if not line.startswith("data:"):
                                    continue
                                data = line[5:].strip()
                                if not data or data == "[DONE]":
                                    continue
                                packet = json.loads(data)
                                require(not packet.get("error"), "memory_upstream_stream_error")
                                event_type = packet.get("type")
                                document = packet.get("response") or {}
                                if document.get("id"):
                                    receipt["provider_request_id"] = document["id"]
                                if isinstance(document.get("usage"), dict):
                                    usage = document["usage"]
                                    receipt["usage"] = {
                                        **usage,
                                        "prompt_tokens": usage.get("input_tokens"),
                                        "completion_tokens": usage.get("output_tokens"),
                                        "prompt_tokens_details": usage.get(
                                            "input_tokens_details", {}
                                        ),
                                        "completion_tokens_details": usage.get(
                                            "output_tokens_details", {}
                                        ),
                                    }
                                if isinstance(document.get("reasoning"), dict):
                                    receipt["provider_reasoning"] = document["reasoning"]
                                require(
                                    event_type
                                    not in {"response.failed", "response.incomplete", "error"},
                                    "memory_upstream_incomplete",
                                )
                                if event_type == "response.output_text.delta":
                                    parts.append(packet.get("delta", ""))
                                elif event_type in {
                                    "response.reasoning_text.delta",
                                    "response.reasoning_summary_text.delta",
                                }:
                                    reasoning_parts.append(packet.get("delta", ""))
                                elif event_type == "response.completed":
                                    require(
                                        document.get("status") == "completed",
                                        "memory_upstream_incomplete",
                                    )
                                    messages = [
                                        item
                                        for item in document.get("output", [])
                                        if item.get("type") == "message"
                                    ]
                                    finals = [
                                        item
                                        for item in messages
                                        if item.get("phase") == "final_answer"
                                    ]
                                    reply = (finals or messages)[-1] if messages else {}
                                    parts = [
                                        part["text"]
                                        for part in reply.get("content", [])
                                        if part.get("type") == "output_text"
                                    ]
                                    receipt["finish_reason"] = "stop"
                require(receipt["finish_reason"] == "stop", "memory_upstream_incomplete")
                output = json.loads("".join(parts))
                require(isinstance(output, dict), "memory_upstream_json_object")
                return {
                    **receipt,
                    "output": output,
                    "raw_text": "".join(parts),
                    # Audit only: the service passes only `output` to later stages.
                    "reasoning_content": "".join(reasoning_parts),
                    "elapsed_seconds": time.monotonic() - started,
                }
        except BaseException as exc:
            receipt.update(
                {
                    "raw_text": "".join(parts),
                    "reasoning_content": "".join(reasoning_parts),
                    "elapsed_seconds": time.monotonic() - started,
                    "error_type": type(exc).__name__,
                }
            )
            if isinstance(exc, asyncio.CancelledError):
                exc.receipt = receipt
                raise
            raise ModelCallError(type(exc).__name__, receipt) from None


class ModelCallError(RuntimeError):
    def __init__(self, category: str, receipt: dict) -> None:
        super().__init__("memory_model_call_failed:" + category)
        self.receipt = receipt
