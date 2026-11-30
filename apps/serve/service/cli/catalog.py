"""Generate the Go CLI's offline catalogue from the Serve registry."""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from service.chat.service.contracts import describe_contract
from service.platform.bridge import (
    BLOCKING_CHECKPOINTS,
    BLOCKING_OPERATIONS,
    BRIDGE_REQUESTS,
    BROWSER_BRIDGE_TIMEOUT_SECONDS,
    BROWSER_CAPABILITY,
    BROWSER_HISTORY_CAPABILITY,
    BridgeOperation,
)
from service.platform.vocabulary import (
    BRIDGE_CONTEXT_ENV,
    BRIDGE_CONTEXT_VERSION,
    BRIDGE_INVOCATION_HEADER,
    BRIDGE_MAX_CONTEXT_BYTES,
    BRIDGE_SESSION_HEADER,
    BRIDGE_TIMEOUT_SECONDS,
    BRIDGE_TOKEN_HEADER,
    LOCAL_SOCKET_BASE_URL,
)

HELP_SOURCE = Path(__file__).with_name("help.json")
CATALOG_PATH = Path("apps/cli/internal/catalog/operations.json")
BROWSER_CAPABILITIES = {BROWSER_CAPABILITY, BROWSER_HISTORY_CAPABILITY}
MIN_DESCRIPTION_WORDS = 4
PLACEHOLDER = re.compile(r"\b(?:todo|tbd|placeholder|domain-owned operation)\b", re.I)


def _description(value: Any, label: str) -> str:
    if (
        not isinstance(value, str)
        or len(value.split()) < MIN_DESCRIPTION_WORDS
        or PLACEHOLDER.search(value)
    ):
        raise ValueError(f"{label} needs a specific description")
    return value


def _operation(
    key: tuple[str, str], entry: BridgeOperation, help_entry: dict[str, Any]
) -> dict[str, Any]:
    capability, operation = key
    label = f"{capability}/{operation}"
    contract = describe_contract(*key)
    if not contract["ok"]:
        raise ValueError(f"Cannot generate help for {label}: {contract['error']}")
    summary = _description(help_entry.get("summary", contract["summary"]), f"{label} summary")
    result = _description(help_entry.get("result"), f"{label} receipt")
    example = help_entry.get("example")
    if not isinstance(example, dict):
        raise ValueError(f"{label} needs a JSON object example")
    try:
        entry.request_type.model_validate_json(json.dumps(example, allow_nan=False))
    except ValidationError as error:
        raise ValueError(f"{label} example does not satisfy its request model: {error}") from error
    return {
        **{
            field: contract[field]
            for field in (
                "capability",
                "operation",
                "scope",
                "effect",
                "approval",
                "guidance",
                "prerequisites",
                "request_schema",
                "response_schema",
            )
        },
        "summary": summary,
        "result": result,
        "example": example,
        "route": entry.route,
        "context_env": entry.context_env,
        "token_header": entry.token_header,
        "timeout": (
            BROWSER_BRIDGE_TIMEOUT_SECONDS
            if capability in BROWSER_CAPABILITIES
            else BRIDGE_TIMEOUT_SECONDS
        ),
        "blocking": key in BLOCKING_OPERATIONS,
        "blocking_checkpoints": sorted(BLOCKING_CHECKPOINTS.get(key, ())),
    }


def catalog_bytes(help_source: Path = HELP_SOURCE) -> bytes:
    help_data = json.loads(help_source.read_text(encoding="utf-8"))
    operations = {key: entry for key, entry in BRIDGE_REQUESTS.items() if entry.cli_exposed}
    authored = {
        (capability, operation): details
        for capability, group in help_data.items()
        for operation, details in group["operations"].items()
    }
    if authored.keys() != operations.keys():
        missing = sorted(operations.keys() - authored.keys())
        obsolete = sorted(authored.keys() - operations.keys())
        raise ValueError(f"Operation help coverage differs: missing={missing}, obsolete={obsolete}")
    groups = {
        capability: _description(group.get("summary"), f"{capability} capability")
        for capability, group in help_data.items()
    }
    document = {
        "groups": groups,
        "operations": [
            _operation(key, entry, authored[key]) for key, entry in sorted(operations.items())
        ],
        "wire": {
            "context_env": BRIDGE_CONTEXT_ENV,
            "context_version": BRIDGE_CONTEXT_VERSION,
            "context_limit": BRIDGE_MAX_CONTEXT_BYTES,
            "unix_base_url": LOCAL_SOCKET_BASE_URL,
            "session_header": BRIDGE_SESSION_HEADER,
            "token_header": BRIDGE_TOKEN_HEADER,
            "invocation_header": BRIDGE_INVOCATION_HEADER,
        },
    }
    return (
        json.dumps(document, sort_keys=True, ensure_ascii=False, separators=(",", ":")) + "\n"
    ).encode()


def check_catalog(path: Path) -> None:
    if not path.is_file() or path.read_bytes() != catalog_bytes():
        raise ValueError(f"CLI catalog drift at {path}. Run python -m service.cli.catalog --write.")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="Regenerate the embedded catalog.")
    parser.add_argument("--target", type=Path, default=CATALOG_PATH)
    args = parser.parse_args()
    try:
        if args.write:
            args.target.write_bytes(catalog_bytes())
        else:
            check_catalog(args.target)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
