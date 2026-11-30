"""Session-bound product capabilities exposed through runtime service callbacks."""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
from typing import Any, Mapping
from urllib.parse import urlsplit

import httpx
from pydantic import ValidationError

from scholarseed_runtime.contract import RuntimeServiceTool
from service.chat.runtime.utils import request_file
from service.chat.service.contracts import contract_query, describe_contract, operation_choices
from service.platform.bridge import (
    ARTIFACT_BATCH_OPERATION,
    ARTIFACT_BATCH_TOOL_NAME,
    BLOCKING_CHECKPOINTS,
    BLOCKING_OPERATIONS,
    BRIDGE_CALLBACK_REQUEST_HEADER,
    BRIDGE_CALLBACK_TURN_HEADER,
    BRIDGE_REQUESTS,
    BROWSER_BRIDGE_TIMEOUT_SECONDS,
    BROWSER_CAPABILITY,
    BROWSER_HISTORY_CAPABILITY,
    BROWSER_UNAVAILABLE_ERROR,
    PLAN_ACTION_STATUSES,
    PLAN_CAPABILITY,
    PLAN_COMPLETE_ACTION,
    PLAN_ENABLE_OPERATION,
    PLAN_NOT_ENABLED,
    SERVICE_PLAN_TOOL_NAME,
    ArtifactsPublish,
    PlanAction,
    PlanRead,
    PlanStructure,
)
from service.platform.vocabulary import (
    BRIDGE_MAX_RESPONSE_BYTES,
    BRIDGE_SESSION_HEADER,
    BRIDGE_TIMEOUT_SECONDS,
    BRIDGE_TOKEN_HEADER,
    INTERNAL_BASE_URL_ENV,
)

PLAN_MODEL_OPERATIONS = ("get", "create", "update", "revise", "release", *PLAN_ACTION_STATUSES)
BRIDGE_INVALID_PARAMETERS = "bridge_invalid_parameters"
MISSING_PARAMETER_ERROR = "missing"


def plan_tool_schema() -> dict[str, Any]:
    read_schema = PlanRead.model_json_schema()
    read_schema["properties"]["operation"] = {"type": "string", "enum": ["get"]}
    read_schema["required"] = ["operation"]
    write_schema = PlanStructure.model_json_schema()
    write_schema["properties"]["items"]["items"] = write_schema["$defs"]["PlanNode"]
    write_schema["properties"]["estimate"]["anyOf"][0] = write_schema["$defs"]["PlanEstimate"]
    action_schema = PlanAction.model_json_schema()
    action_schema["properties"]["operation"] = action_schema["properties"].pop("action")
    action_schema["required"] = [
        "operation" if name == "action" else name for name in action_schema["required"]
    ]
    for schema in (write_schema, action_schema):
        schema["required"].remove("turn_id")
        schema["properties"]["expected_revision"]["description"] = (
            "Required for every mutation. Copy expected_revision from the latest get or successful "
            "write response; do not omit, guess or increment it."
        )
        schema["properties"]["turn_id"]["description"] = (
            "Optional observation only. The host binds mutations to the authenticated tool callback's "
            "turn, not this model-supplied value. Omit it instead of guessing an identity."
        )
    completion_schema = {
        **action_schema,
        "properties": {**action_schema["properties"], "operation": {"const": PLAN_COMPLETE_ACTION}},
        "required": [*action_schema["required"], "reason"],
    }
    completion_schema["properties"]["reason"] = {
        **completion_schema["properties"]["reason"],
        "minLength": 1,
        "pattern": r"\S",
    }
    action_schema["properties"]["operation"] = {
        "enum": [action for action in PLAN_ACTION_STATUSES if action != PLAN_COMPLETE_ACTION]
    }
    schemas = (read_schema, write_schema, action_schema, completion_schema)
    properties = {name: value for schema in schemas for name, value in schema["properties"].items()}
    properties["reason"] = action_schema["properties"]["reason"]
    properties["operation"] = {"type": "string", "enum": list(PLAN_MODEL_OPERATIONS)}
    return {
        "type": "object",
        "properties": properties,
        "required": ["operation"],
        "additionalProperties": False,
        "anyOf": [
            {
                "properties": {
                    **{name: {} for name in schema["properties"]},
                    "operation": schema["properties"]["operation"],
                    **(
                        {"reason": schema["properties"]["reason"]}
                        if "reason" in schema["required"]
                        else {}
                    ),
                },
                "required": schema["required"],
                "additionalProperties": schema["additionalProperties"],
            }
            for schema in schemas
        ],
    }


SERVICE_PLAN_TOOL = RuntimeServiceTool(
    name=SERVICE_PLAN_TOOL_NAME,
    description=(
        "Manage the conversation execution plan; follow the scholarseed-product-operations plan guide. "
        "Arguments are flat: never add a request wrapper or operation=write. "
        "First use operation=get alone for the current plan, expected_revision and transitions. "
        "Copy the returned revision; use a fresh request_id for changed writes. "
        "The host binds the turn; omit turn_id rather than guess it. "
        "Structure edits send complete flat items without status; execution actions use step_ids. "
        "Keep stable IDs and execution history; never delete a started leaf or turn it into a parent. "
        "Start leaves before work; pause for user checkpoints and start again before handling results. "
        "After verification, prefer complete with a nonempty reason citing observed completion evidence. "
        "It handles started and unstarted leaves without inventing starts or durations. "
        "A selected group must be nonempty and all descendants already complete or completing in that call; "
        "selecting a parent never completes unselected children. Block only for actual obstacles. "
        "Estimates describe agreed whole-plan processing time, not skill selection or a processing budget. "
        "The host records real timing; never backdate progress. "
        "After rejection, get current state and follow next_action; do not repeat invalid arguments."
    ),
    input_schema=plan_tool_schema(),
)


def artifact_tool_schema() -> dict[str, Any]:
    schema = ArtifactsPublish.model_json_schema()
    schema["properties"]["files"]["items"] = schema.pop("$defs")["ArtifactPublish"]
    return schema


SERVICE_ARTIFACT_TOOL = RuntimeServiceTool(
    name=ARTIFACT_BATCH_TOOL_NAME,
    description=(
        "Publish explicitly requested deliverables after writing and verification. "
        "Follow the scholarseed-product-operations artifacts guide. "
        "Paths are cwd-relative; user-requested code is eligible. No contract query is needed. "
        "Returns completed/partial/failed and per-file receipts; correct and retry only retry_files."
    ),
    input_schema=artifact_tool_schema(),
)
SESSION_SERVICE_TOOLS = (SERVICE_ARTIFACT_TOOL,)


def session_service_tools(*, product_plan: bool) -> tuple[RuntimeServiceTool, ...]:
    return (SERVICE_PLAN_TOOL, SERVICE_ARTIFACT_TOOL) if product_plan else SESSION_SERVICE_TOOLS


SERVICE_TOOL_CAPABILITIES = {
    SERVICE_PLAN_TOOL_NAME: PLAN_CAPABILITY,
    ARTIFACT_BATCH_TOOL_NAME: "artifact",
}


def artifact_tool_missing_parameters(tool_name: object, result: Mapping[str, Any]) -> bool:
    """Recognize missing fields in the typed tool's local preflight result."""
    if (
        tool_name != ARTIFACT_BATCH_TOOL_NAME
        or result.get("ok") is not False
        or result.get("error") != BRIDGE_INVALID_PARAMETERS
        or result.get("tool_schema") is not SERVICE_ARTIFACT_TOOL.input_schema
    ):
        return False
    errors = result.get("validation_errors")
    if not isinstance(errors, list):
        return False
    for error in errors:
        if not isinstance(error, Mapping) or error.get("type") != MISSING_PARAMETER_ERROR:
            continue
        match error.get("path"):
            case ["files"] | ["files", int(), "path"]:
                return True
    return False


async def execute_service_tool(
    arguments: object,
    *,
    session_id: str,
    token: str,
    local_socket: Path | None,
    callback_request_id: str = "",
    callback_turn_id: str = "",
    tool_name: str,
    workdir: Path | None = None,
    product_plan: bool = True,
) -> dict[str, Any]:
    if tool_name not in SERVICE_TOOL_CAPABILITIES:
        return {"ok": False, "error": "bridge_access_denied"}
    if not isinstance(arguments, Mapping):
        return {"ok": False, "error": "bridge_invalid_parameters"}
    if not product_plan and tool_name == SERVICE_PLAN_TOOL_NAME:
        return {"ok": False, "error": PLAN_NOT_ENABLED}
    capability_override = SERVICE_TOOL_CAPABILITIES[tool_name]
    legacy_plan = (
        tool_name == SERVICE_PLAN_TOOL_NAME
        and set(arguments) == {"operation", "request"}
        and arguments.get("operation") in ("get", "write")
    )
    model_plan = tool_name == SERVICE_PLAN_TOOL_NAME and not legacy_plan
    model_artifacts = tool_name == ARTIFACT_BATCH_TOOL_NAME
    if model_artifacts:
        arguments = {
            "capability": "artifact",
            "operation": ARTIFACT_BATCH_OPERATION,
            "request": arguments,
        }
    elif model_plan:
        mutation = arguments.get("operation")
        if mutation not in PLAN_MODEL_OPERATIONS:
            return {
                "ok": False,
                "error": "bridge_operation_unknown",
                "valid_operations": list(PLAN_MODEL_OPERATIONS),
                "tool_schema": SERVICE_PLAN_TOOL.input_schema,
            }
        request = {name: value for name, value in arguments.items() if name != "operation"}
        if "action" in request:
            return {
                "ok": False,
                "error": "bridge_invalid_parameters",
                "invalid_parameters": ["action"],
                "tool_schema": SERVICE_PLAN_TOOL.input_schema,
                "next_action": "Use operation=start/finish/pause/block/fail/partial/reconcile, not a separate action field.",
            }
        endpoint = (
            "get"
            if mutation == "get"
            else "action" if mutation in PLAN_ACTION_STATUSES else "structure"
        )
        if endpoint == "structure":
            request["operation"] = mutation
        elif endpoint == "action":
            request["action"] = mutation
        if endpoint != "get":
            if not callback_request_id or not callback_turn_id:
                return {"ok": False, "error": "bridge_context_unavailable"}
            request.setdefault("turn_id", callback_turn_id)
        arguments = {"operation": endpoint, "request": request, "capability": capability_override}
    elif legacy_plan:
        arguments = {**arguments, "capability": PLAN_CAPABILITY}
    return await invoke_bridge_operation(
        arguments,
        session_id=session_id,
        token=token,
        local_socket=local_socket,
        callback_request_id=callback_request_id,
        callback_turn_id=callback_turn_id,
        workdir=workdir,
        product_plan=product_plan,
        tool_name=tool_name,
        legacy_plan=legacy_plan,
    )


async def invoke_bridge_operation(
    arguments: Mapping[str, Any],
    *,
    session_id: str,
    token: str,
    local_socket: Path | None,
    callback_request_id: str = "",
    callback_turn_id: str = "",
    workdir: Path | None = None,
    product_plan: bool = True,
    tool_name: str = "",
    legacy_plan: bool = False,
) -> dict[str, Any]:
    """Validate and send an operation using an authenticated host callback."""
    capability = arguments.get("capability")
    operation = arguments.get("operation")
    if not isinstance(capability, str) or not isinstance(operation, str):
        return {"ok": False, "error": "bridge_invalid_parameters"}
    if not product_plan and capability == PLAN_CAPABILITY and operation != PLAN_ENABLE_OPERATION:
        return {"ok": False, "error": PLAN_NOT_ENABLED}
    capability_override = SERVICE_TOOL_CAPABILITIES.get(tool_name)
    model_artifacts = tool_name == ARTIFACT_BATCH_TOOL_NAME
    model_plan = tool_name == SERVICE_PLAN_TOOL_NAME and not legacy_plan
    entry = BRIDGE_REQUESTS.get((capability, operation))
    if entry is None:
        return operation_choices(capability, product_plan=product_plan)
    if entry.cli_only:
        return {"ok": False, "error": "bridge_operation_cli_only", "next_action": entry.guidance}

    request_type, route = entry.request_type, entry.route
    if ("request" in arguments) == ("request_file" in arguments):
        return {
            "ok": False,
            "error": "bridge_invalid_parameters",
            "next_action": "Supply exactly one of request or request_file.",
        }
    if "request_file" in arguments:
        if workdir is None:
            return {"ok": False, "error": "bridge_context_unavailable"}
        try:
            raw = await asyncio.to_thread(request_file, workdir, arguments["request_file"])
        except (OSError, ValueError):
            return {
                "ok": False,
                "error": "bridge_request_file_unavailable",
                "next_action": "Use an existing regular JSON file inside the session working directory, without links or parent traversal.",
            }
    else:
        try:
            raw = json.dumps(arguments["request"], ensure_ascii=False).encode("utf-8")
        except (TypeError, ValueError):
            return {"ok": False, "error": "bridge_invalid_parameters"}
    try:
        payload = request_type.model_validate_json(raw).model_dump(mode="json", exclude_unset=True)
    except ValidationError as error:
        errors = error.errors(include_url=False, include_context=False, include_input=False)
        result = {
            "ok": False,
            "error": BRIDGE_INVALID_PARAMETERS,
            "valid_parameters": list(request_type.model_fields),
            "invalid_parameters": list(
                dict.fromkeys(
                    str(item["loc"][0]) if item["loc"] else "request"
                    for item in errors
                    if item["type"] != MISSING_PARAMETER_ERROR
                )
            ),
            "required_parameters": list(
                dict.fromkeys(
                    str(item["loc"][0]) if item["loc"] else "request"
                    for item in errors
                    if item["type"] == MISSING_PARAMETER_ERROR
                )
            ),
            "validation_errors": [
                {
                    "path": (["request"] if capability_override is None or legacy_plan else [])
                    + list(item["loc"]),
                    "type": item["type"],
                    "message": item["msg"],
                }
                for item in errors
            ],
            "describe": contract_query(capability, operation),
            "contract_version": describe_contract(capability, operation).get("contract_version"),
            "next_action": (
                f"Use scholarseed-cli {capability} {operation} --help to correct validation_errors."
            ),
        }
        if capability_override is not None:
            result.pop("describe")
            result.pop("contract_version")
            if model_artifacts:
                result["tool_schema"] = SERVICE_ARTIFACT_TOOL.input_schema
                if artifact_tool_missing_parameters(tool_name, result):
                    result["next_action"] = (
                        "No files were published. Correct the missing fields once using tool_schema "
                        "and verified session-relative paths. Do not guess paths or repeat the same arguments."
                    )
                else:
                    result["next_action"] = (
                        "Correct validation_errors using the publish_artifacts schema; no files were published."
                    )
            elif legacy_plan:
                result["request_schema"] = request_type.model_json_schema()
                result["next_action"] = (
                    "Keep the declared get/write tool's request envelope. Correct request using "
                    "request_schema and validation_errors; do not mix in flat-tool arguments."
                )
            else:
                result["valid_parameters"] = [
                    "operation" if name == "action" else name for name in request_type.model_fields
                ]
                result["tool_schema"] = SERVICE_PLAN_TOOL.input_schema
                result["next_action"] = (
                    "Correct validation_errors in the flat update_plan arguments using tool_schema. "
                    "Do not add a request wrapper, guess fields, or repeat invalid arguments."
                )
        return result
    except (TypeError, ValueError):
        return {"ok": False, "error": "bridge_invalid_parameters"}
    if model_plan and operation != "get":
        payload["turn_id"] = callback_turn_id
    base_url = os.environ.get(INTERNAL_BASE_URL_ENV, "").rstrip("/")
    if local_socket:
        base_url = "http://localhost"
    address = urlsplit(base_url)
    if not token or not session_id or address.scheme not in {"http", "https"}:
        return {"ok": False, "error": "bridge_context_unavailable"}
    if (
        address.username
        or address.password
        or address.query
        or address.fragment
        or (not local_socket and address.hostname not in {"localhost", "127.0.0.1", "::1"})
    ):
        return {"ok": False, "error": "bridge_secure_transport_required"}
    transport = httpx.AsyncHTTPTransport(uds=str(local_socket)) if local_socket else None
    browser_read_action = (
        capability == BROWSER_HISTORY_CAPABILITY
        or capability == BROWSER_CAPABILITY
        and operation
        in {
            "snapshot",
            "read",
            "navigate",
            "interact",
            "submit",
        }
    )
    timeout = (
        httpx.Timeout(BROWSER_BRIDGE_TIMEOUT_SECONDS)
        if browser_read_action
        else (
            httpx.Timeout(BRIDGE_TIMEOUT_SECONDS, read=None)
            if (capability, operation) in BLOCKING_OPERATIONS
            or payload.get("checkpoint") in BLOCKING_CHECKPOINTS.get((capability, operation), ())
            else httpx.Timeout(BRIDGE_TIMEOUT_SECONDS)
        )
    )
    try:
        headers = {BRIDGE_SESSION_HEADER: session_id, BRIDGE_TOKEN_HEADER: token}
        if entry.requires_turn_context and callback_request_id:
            headers[BRIDGE_CALLBACK_REQUEST_HEADER] = callback_request_id
            if callback_turn_id:
                headers[BRIDGE_CALLBACK_TURN_HEADER] = callback_turn_id
        async with asyncio.timeout(BROWSER_BRIDGE_TIMEOUT_SECONDS if browser_read_action else None):
            async with httpx.AsyncClient(
                timeout=timeout, trust_env=False, transport=transport
            ) as client:
                async with client.stream(
                    "POST",
                    f"{base_url}{route}",
                    headers=headers,
                    json=payload,
                ) as response:
                    body = bytearray()
                    async for chunk in response.aiter_bytes():
                        body.extend(chunk)
                        if len(body) > BRIDGE_MAX_RESPONSE_BYTES:
                            return {"ok": False, "error": "bridge_response_too_large"}
                    result = json.loads(body)
                    if not isinstance(result, dict):
                        return {"ok": False, "error": "bridge_response_invalid"}
                    return result
    except (httpx.HTTPError, ValueError, json.JSONDecodeError, TimeoutError):
        return {
            "ok": False,
            "error": (
                BROWSER_UNAVAILABLE_ERROR
                if capability in {BROWSER_CAPABILITY, BROWSER_HISTORY_CAPABILITY}
                else "bridge_transport_failed"
            ),
        }
