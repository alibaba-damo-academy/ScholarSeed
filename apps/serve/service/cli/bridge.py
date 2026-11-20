"""Stateless command client for host-authorized ScholarSeed operations."""

from __future__ import annotations

import argparse
import json
import sys
import uuid
from pathlib import Path

import httpx
from pydantic import ValidationError

from service.chat.runtime.utils import request_file
from service.platform.bridge import (
    BLOCKING_CHECKPOINTS,
    BLOCKING_OPERATIONS,
    BRIDGE_COMMAND,
    BRIDGE_REQUESTS,
    BROWSER_BRIDGE_TIMEOUT_SECONDS,
    BROWSER_CAPABILITY,
    BROWSER_HISTORY_CAPABILITY,
)
from service.platform.channel import (
    BRIDGE_CONTEXT_RECOVERY,
    BRIDGE_CONTEXT_UNAVAILABLE,
    BridgeContextError,
    BridgeResponseError,
    context,
    decode,
    request,
)

EXIT_FAILURE = 1
COMMAND_FAILED = "bridge_request_failed"
ERROR_CODE_PREFIX = "bridge_"


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(
        prog=BRIDGE_COMMAND,
        description="Run one product operation in the current host-authorized execution scope. Credentials are never command arguments.",
    )
    groups = root.add_subparsers(dest="capability")
    capabilities = {}
    for (capability, operation), entry in BRIDGE_REQUESTS.items():
        if capability not in capabilities:
            group = groups.add_parser(capability)
            verbs = group.add_subparsers(dest="operation")
            capabilities[capability] = verbs
        command = capabilities[capability].add_parser(
            operation, help=entry.summary, description=entry.guidance or entry.summary
        )
        inputs = command.add_mutually_exclusive_group()
        command.add_argument(
            "--call-id",
            type=uuid.UUID,
            help="Stable UUID for an identical logical invocation; never an authorization identity.",
        )
        inputs.add_argument("--json", help="Business request JSON; never credentials.")
        inputs.add_argument(
            "--request-file", help="Complete request JSON inside the authorized working directory."
        )
        inputs.add_argument(
            "--stdin", action="store_true", help="Read business request JSON from stdin."
        )
        command.epilog = json.dumps(entry.request_type.model_json_schema(), ensure_ascii=False)
    return root


def execute(capability: str, operation: str, raw: str, *, call_id: str = "") -> dict:
    entry = BRIDGE_REQUESTS[(capability, operation)]
    payload = decode(raw, entry.request_type)
    blocking = (capability, operation) in BLOCKING_OPERATIONS or payload.get(
        "checkpoint"
    ) in BLOCKING_CHECKPOINTS.get((capability, operation), ())
    return request(
        entry.route,
        payload,
        blocking=blocking,
        call_id=call_id,
        timeout_seconds=(
            BROWSER_BRIDGE_TIMEOUT_SECONDS
            if capability in {BROWSER_CAPABILITY, BROWSER_HISTORY_CAPABILITY}
            else None
        ),
    )


def main(argv: list[str] | None = None) -> int:
    root = parser()
    args = root.parse_args(argv)
    if not args.capability or not args.operation:
        root.print_help()
        return 0
    try:
        if args.request_file:
            document = context()
            raw = request_file(Path(document["workdir"]), args.request_file).decode("utf-8")
        elif args.stdin:
            raw = sys.stdin.read()
        else:
            raw = args.json or "{}"
        result = execute(
            args.capability, args.operation, raw, call_id=args.call_id.hex if args.call_id else ""
        )
    except ValidationError as error:
        result = {
            "ok": False,
            "error": "bridge_invalid_parameters",
            "validation_errors": [
                {"path": list(entry["loc"]), "type": entry["type"]}
                for entry in error.errors(include_input=False, include_url=False)
            ],
        }
    except httpx.HTTPError:
        result = {"ok": False, "error": "bridge_transport_failed"}
    except json.JSONDecodeError:
        result = {"ok": False, "error": "bridge_invalid_parameters"}
    except BridgeResponseError as error:
        result = error.payload
    except BridgeContextError:
        result = {
            "ok": False,
            "error": BRIDGE_CONTEXT_UNAVAILABLE,
            "next_action": BRIDGE_CONTEXT_RECOVERY,
        }
    except (OSError, ValueError, TypeError) as error:
        code = str(error)
        result = {
            "ok": False,
            "error": (
                code
                if code.startswith(ERROR_CODE_PREFIX) and code.isascii() and code.isidentifier()
                else COMMAND_FAILED
            ),
        }
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result.get("ok") else EXIT_FAILURE


if __name__ == "__main__":
    sys.exit(main())
