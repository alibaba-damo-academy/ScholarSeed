"""Compile package layout data using only the official UI tool and registry."""

from __future__ import annotations

import base64
import json
import subprocess
from typing import Any
from zipfile import BadZipFile, ZipFile

from service.capabilities.service.declarative import OPENUI_SOURCE_BYTES
from service.capabilities.service.syntax import PARSER_TIMEOUT_SECONDS, parser_process
from service.capabilities.service.utils import json_object
from service.paths import SERVICE_BUNDLED_UI

COMPILER_RESOURCE = "openui-template.cjs"
REGISTRY_RESOURCE = "conversation.json"
HOST_RESOURCE_BYTES = 4 * 1024 * 1024
COMPILER_UNAVAILABLE = "openui_template_compiler_unavailable"
LAYOUT_INVALID = "openui_template_invalid"
RUN_COMPILER = b"""
try {
  const input = JSON.parse(Buffer.from(INPUT, 'base64').toString('utf8'));
  process.stdout.write(JSON.stringify({layout: module.exports.compileLayout(input)}));
} catch (error) {
  process.stdout.write(JSON.stringify({error: error.message}));
}
"""


def compile_layout(
    source: bytes, bindings: dict[str, str], samples: list[dict[str, Any]]
) -> dict[str, Any]:
    if len(source) > OPENUI_SOURCE_BYTES:
        raise ValueError("openui_source_size")
    source_text = source.decode("utf-8")
    executable, environment = parser_process()
    if not executable:
        raise ValueError(COMPILER_UNAVAILABLE)
    try:
        with ZipFile(SERVICE_BUNDLED_UI) as archive:
            resources = (COMPILER_RESOURCE, REGISTRY_RESOURCE)
            if any(archive.getinfo(name).file_size > HOST_RESOURCE_BYTES for name in resources):
                raise ValueError(COMPILER_UNAVAILABLE)
            compiler = archive.read(COMPILER_RESOURCE)
            registry = json_object(archive.read(REGISTRY_RESOURCE), limit=HOST_RESOURCE_BYTES)
        payload = json.dumps(
            {"source": source_text, "bindings": bindings, "samples": samples, "catalog": registry}
        )
        encoded = base64.b64encode(payload.encode("ascii"))
        launch = b'\nconst INPUT = "' + encoded + b'";\n' + RUN_COMPILER
        result = subprocess.run(
            [executable, "-"],
            input=compiler + launch,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env=environment,
            timeout=PARSER_TIMEOUT_SECONDS,
            check=True,
        )
        response = json_object(result.stdout, limit=HOST_RESOURCE_BYTES)
    except (OSError, ValueError, BadZipFile, KeyError, subprocess.SubprocessError) as error:
        raise ValueError(COMPILER_UNAVAILABLE) from error
    if isinstance(layout := response.get("layout"), dict):
        return layout
    code = response.get("error")
    raise ValueError(
        code if isinstance(code, str) and code.startswith("openui_") else LAYOUT_INVALID
    )
