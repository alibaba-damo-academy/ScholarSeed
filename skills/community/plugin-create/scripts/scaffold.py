"""Create an editable display-only OpenUI plugin."""

from __future__ import annotations

import argparse
import json
import shutil
from importlib.metadata import version
from pathlib import Path
from typing import Any

from service.capabilities.service.descriptor import (
    COMPONENT_DESCRIPTOR,
    COMPONENT_DIRECTORY,
    EXTERNAL_PLUGIN_SCHEMA,
    PLUGIN_DESCRIPTOR,
    ComponentFile,
    ExternalPluginDescriptor,
)

TEMPLATES = Path(__file__).resolve().parent.parent / "templates"
COMPARISON = "comparison"


def write_json(path: Path, value: dict[str, Any]) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=(COMPARISON,))
    parser.add_argument("destination", type=Path)
    parser.add_argument("--name", required=True)
    parser.add_argument("--version", default="0.1.0")
    parser.add_argument("--host", default=f"=={version('scholarseed')}")
    args = parser.parse_args()
    template = TEMPLATES / args.kind
    component = json.loads((template / COMPONENT_DESCRIPTOR).read_text(encoding="utf-8"))
    component_directory = Path(COMPONENT_DIRECTORY) / component["id"]
    component_path = component_directory / COMPONENT_DESCRIPTOR
    slot = f"{args.name}.{component['id']}"
    component["slot"] = slot
    ComponentFile.model_validate(component)
    scenario = json.loads((template / component["preview"]).read_text(encoding="utf-8"))
    request_path = component_directory / component["requests"][0]
    schema_path = component_directory / component["input_schema"]
    descriptor = {
        "schema": EXTERNAL_PLUGIN_SCHEMA,
        "id": args.name,
        "version": args.version,
        "host": args.host,
        "skill": "SKILL.md",
        "capabilities": [],
        "components": [component_path.as_posix()],
    }
    ExternalPluginDescriptor.model_validate(descriptor)
    args.destination.mkdir(parents=True, exist_ok=False)
    write_json(args.destination / PLUGIN_DESCRIPTOR, descriptor)
    shutil.copytree(template, args.destination / component_directory)
    write_json(args.destination / component_path, component)
    (args.destination / request_path).parent.mkdir()
    write_json(
        args.destination / request_path,
        {
            "request_id": "comparison-result",
            "title": "Version comparison",
            "slot": slot,
            "data": scenario["data"],
        },
    )
    (args.destination / "SKILL.md").write_text(
        f'---\nname: {args.name}\nversion: "{args.version}"\n'
        "display_name_zh: 文档版本对比\n"
        "description: Compare two document versions and cite verified changes. Use when asked what changed between drafts or versions.\n"
        "description_zh: 对比两份文档并引用经核实的变更。适用于查看草稿或版本之间的变化。\n---\n\n"
        "Read the selected versions and verify each old and new value against its source. "
        "Keep missing values and unverified sources explicit.\n\n"
        f"Build business JSON against [the input schema]({schema_path.as_posix()}). "
        f"Use [the display request]({request_path.as_posix()}) for the call shape only; "
        "never use sample evidence or values as findings. "
        "Keep columns aligned and assign a fresh request ID for each result. "
        f"Call `scholarseed_bridge` → `component/display` on `{slot}`. "
        "Send only business JSON in `data`. The host owns layout binding and rendering; "
        "do not read or rewrite the layout to publish a result. If display fails, "
        "report the failure and return the verified comparison in the conversation.\n",
        encoding="utf-8",
    )
    print(json.dumps({"source": str(args.destination), "ready_for_delivery": False}))


if __name__ == "__main__":
    main()
