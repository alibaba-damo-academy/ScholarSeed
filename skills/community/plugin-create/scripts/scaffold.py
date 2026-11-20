"""Create editable source for a ScholarSeed plugin."""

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
    PLUGIN_SCHEMA,
    ComponentFile,
    ExternalPluginDescriptor,
    PluginDescriptor,
)

TEMPLATES = Path(__file__).resolve().parent.parent / "templates"
COMPARISON = "comparison"
INTERACTION = "interaction"


def write_json(path: Path, value: dict[str, Any]) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def comparison(args: argparse.Namespace) -> None:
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
        f"Call `scholarseed-bridge component display --json '<request JSON>'` on `{slot}`. "
        "Send only business JSON in `data`. The host owns layout binding and rendering; "
        "do not read or rewrite the layout to publish a result. If display fails, "
        "report the failure and return the verified comparison in the conversation.\n",
        encoding="utf-8",
    )


def interaction(args: argparse.Namespace) -> None:
    template = TEMPLATES / INTERACTION
    component = json.loads((template / COMPONENT_DESCRIPTOR).read_text(encoding="utf-8"))
    component_directory = Path(COMPONENT_DIRECTORY) / component["id"]
    component["slot"] = f"{args.name}.{component['id']}"
    for field in ("entry", "preview"):
        component[field] = (component_directory / component[field]).as_posix()
    descriptor = {
        "schema": PLUGIN_SCHEMA,
        "id": args.name,
        "version": args.version,
        "host": args.host,
        "skill": "SKILL.md",
        "capabilities": list(
            dict.fromkeys(action["capability"] for action in component["actions"])
        ),
        "components": [component],
    }
    PluginDescriptor.model_validate(descriptor)

    scenario = json.loads((template / Path(component["preview"]).name).read_text(encoding="utf-8"))
    request_path = component_directory / "requests/request.json"
    args.destination.mkdir(parents=True, exist_ok=False)
    shutil.copytree(
        template,
        args.destination / component_directory,
        ignore=shutil.ignore_patterns(COMPONENT_DESCRIPTOR),
    )
    write_json(args.destination / PLUGIN_DESCRIPTOR, descriptor)
    (args.destination / request_path).parent.mkdir()
    write_json(
        args.destination / request_path,
        {
            "request_id": "review-selection",
            "title": "Review selection",
            "prompt": "Review the item and confirm whether to include it.",
            "slot": component["slot"],
            "data": scenario["data"],
        },
    )
    (args.destination / "SKILL.md").write_text(
        f'---\nname: {args.name}\nversion: "{args.version}"\n'
        "display_name_zh: 复核选择\n"
        "description: Ask the user to confirm whether to include an item.\n"
        "description_zh: 请用户确认是否纳入指定条目。\n---\n\n"
        "Use the actual item ID, label and initial selection from the task. "
        f"Use [the request example]({request_path.as_posix()}) for its shape only. "
        f"Call `scholarseed-bridge component request --json '<request JSON>'` on `{component['slot']}` "
        "with a fresh request ID. Use the returned `apply` action and its boolean `selected` "
        "value as the user's decision, including an explicit false. Advance only after a "
        "successful answer. Report the item and decision once it is confirmed.\n",
        encoding="utf-8",
    )


def main() -> None:
    generators = {COMPARISON: comparison, INTERACTION: interaction}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=generators)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--name", required=True)
    parser.add_argument("--version", default="0.1.0")
    parser.add_argument("--host", default=f"=={version('scholarseed')}")
    args = parser.parse_args()
    generators[args.kind](args)
    print(json.dumps({"source": str(args.destination), "ready_for_delivery": False}))


if __name__ == "__main__":
    main()
