"""Offline author commands exercise actual ZIP bytes without installing or executing."""

from __future__ import annotations

import base64
import contextlib
import hashlib
import io
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from service.capabilities.service.candidates import Candidates
from service.capabilities.service.descriptor import (
    PLUGIN_DESCRIPTOR,
    PluginComponent,
    validate_component_submission,
)
from service.capabilities.service.package import PACKAGE_MANIFEST
from service.cli.plugins import main
from service.platform.bridge import BRIDGE_REQUESTS, ComponentInvocation


class AuthoringContract(unittest.TestCase):
    def test_openui_layout_is_data_only(self):
        declaration = {
            "id": "result",
            "slot": "test.result",
            "preview": "result.json",
            "input_schema": {
                "type": "object",
                "properties": {"title": {"type": "string"}},
                "required": ["title"],
            },
            "openui": {
                "component": "Conversation",
                "args": [[{"component": "TextContent", "args": [{"field": "title"}]}]],
            },
        }
        self.assertIsNone(PluginComponent.model_validate(declaration).entry)
        for override in (
            {"entry": "card.js"},
            {"actions": [{"id": "confirm", "capability": "interaction.answer"}]},
            {"openui": {"component": "Conversation", "args": [{"field": "unknown"}]}},
            {"openui": {"component": "TextContent", "args": ["not the root"]}},
        ):
            with self.subTest(override=override), self.assertRaises(ValueError):
                PluginComponent.model_validate({**declaration, **override})

    def test_authoring_reuses_registered_plan_contract_without_session_state(self):
        status, result = self.call("describe")
        self.assertEqual(status, 0, result)
        planning = result["planning"]
        self.assertFalse(planning["grants_permissions"])
        for operation in ("get", "write"):
            self.assertEqual(
                planning["operations"][operation],
                BRIDGE_REQUESTS[("plan", operation)].request_type.model_json_schema(),
            )
        self.assertNotIn("expected_revision", planning)
        self.assertNotIn("turn_id", planning)

    def test_authoring_points_to_offline_cli_help(self):
        status, result = self.call("describe")
        self.assertEqual(status, 0, result)
        self.assertEqual(
            result["cli_help"],
            {
                "root": "scholarseed-cli --help",
                "group": "scholarseed-cli <capability> --help",
                "operation": "scholarseed-cli <capability> <operation> --help",
                "grants_permissions": False,
            },
        )
        self.assertNotIn("native_contract_discovery", result)

    def test_prepare_reuses_only_exact_contract_snapshot(self):
        snapshot = self.root / "contract.json"
        _, contract = self.call("describe")
        snapshot.write_text(json.dumps(contract))
        status, prepared = self.call("prepare", snapshot)
        self.assertEqual(status, 0, prepared)
        self.assertTrue(prepared["matched"])
        self.assertNotIn("contract", prepared)
        self.assertEqual(prepared["identity"], contract["identity"])
        self.assertFalse(prepared["authorized"])
        contract["component_sdk"]["state"]["draft"] = "wrong shape"
        snapshot.write_text(json.dumps(contract))
        status, prepared = self.call("prepare", snapshot)
        self.assertEqual(status, 0, prepared)
        self.assertFalse(prepared["matched"])
        self.assertNotEqual(prepared["contract"]["component_sdk"], contract["component_sdk"])

    def test_prepare_rejects_stale_planning_contract_even_with_claimed_identity(self):
        snapshot = self.root / "contract.json"
        _, current = self.call("describe")
        for missing in (False, True):
            with self.subTest(missing=missing):
                candidate = json.loads(json.dumps(current))
                if missing:
                    del candidate["planning"]
                else:
                    candidate["planning"]["operations"]["write"]["required"] = []
                snapshot.write_text(json.dumps(candidate))
                status, prepared = self.call("prepare", snapshot)
                self.assertEqual(status, 0, prepared)
                self.assertFalse(prepared["matched"])
                self.assertEqual(prepared["contract"], current)
                self.assertFalse(prepared["authorized"])

    def test_bundled_authoring_snapshot_matches_current_contract(self):
        snapshot = (
            Path(__file__).resolve().parents[3]
            / "skills/community/plugin-create/references/contract.json"
        )
        status, actual = self.call("describe")
        self.assertEqual(status, 0)
        self.assertEqual(json.loads(snapshot.read_text()), actual)

    def test_component_build_guides_pin_session_npm_cache_and_fail_fast(self):
        def check_commands(label: str, content: str) -> bool:
            found = False
            for line in content.splitlines():
                if "npm install" not in line and "npm ci" not in line:
                    continue
                for token in ("npm install", "npm ci"):
                    start = 0
                    while (index := line.find(token, start)) != -1:
                        found = True
                        window = line[index : index + 140]
                        self.assertIn(
                            "--cache ../_npm-cache",
                            window,
                            f"{label} missing session npm cache: {window!r}",
                        )
                        if "--offline" not in window:
                            self.assertIn(
                                "--registry=",
                                window,
                                f"{label} missing explicit npm registry: {window!r}",
                            )
                        start = index + len(token)
            return found

        skill_root = Path(__file__).resolve().parents[3] / "skills/community/plugin-create"
        command_files = [
            guide.relative_to(skill_root).as_posix()
            for guide in sorted(skill_root.rglob("*.md"))
            if check_commands(guide.name, guide.read_text(encoding="utf-8"))
        ]
        self.assertEqual(
            command_files,
            [
                "references/custom.md",
                "references/custom_zh.md",
                "references/interaction.md",
            ],
        )
        for relative in command_files:
            text = (skill_root / relative).read_text(encoding="utf-8")
            self.assertIn("npm ci --offline --ignore-scripts --cache ../_npm-cache", text)
            self.assertIn("tail", text)
            self.assertIn("entry.js", text)
        for invalid in (
            "npm install --ignore-scripts --no-audit --registry=https://registry.npmjs.org/",
            "npm ci --offline --ignore-scripts",
            "npm ci --ignore-scripts --cache ../_npm-cache",
        ):
            with self.subTest(invalid=invalid), self.assertRaises(AssertionError):
                check_commands("negative-sample.md", invalid)

    def test_template_generates_data_only_package_without_overwriting(self):
        script = (
            Path(__file__).resolve().parents[3]
            / "skills/community/plugin-create/scripts/scaffold.py"
        )
        source = self.root / "comparison"
        command = [
            sys.executable,
            str(script),
            "comparison",
            str(source),
            "--name",
            "test-comparison",
            "--host",
            ">=0.2.0,<0.4.0",
        ]
        generated = subprocess.run(command, capture_output=True, text=True, check=True)
        self.assertFalse(json.loads(generated.stdout)["ready_for_delivery"])
        component_root = source / "components/comparison"
        declaration = json.loads((source / PLUGIN_DESCRIPTOR).read_text(encoding="utf-8"))
        self.assertEqual(declaration["schema"], 3)
        self.assertEqual(declaration["components"], ["components/comparison/component.json"])
        layout = {"component": "Conversation", "args": [{"field": "current"}]}
        compiler = patch(
            "service.capabilities.service.descriptor.compile_layout", return_value=layout
        )
        checked = compiler.start()
        self.addCleanup(compiler.stop)
        archive = self.root / "comparison.zip"
        status, result = self.call(
            "pack",
            source,
            "--name",
            "test-comparison",
            "--version",
            "0.1.0",
            "--output",
            archive,
        )
        self.assertEqual(status, 0, result)
        self.assertFalse(result["runtime_verified"])
        self.assertEqual(result["package_schema"], 3)
        descriptor = result["descriptor"]
        self.assertIsNone(descriptor.get("ui"))
        (component,) = descriptor["components"]
        self.assertIsNone(component.get("entry"))
        self.assertEqual(component["openui"]["component"], "Conversation")
        with zipfile.ZipFile(archive) as package:
            self.assertFalse(any(path.endswith(".js") for path in package.namelist()))
            self.assertEqual(json.loads(package.read(PLUGIN_DESCRIPTOR)), declaration)
            for filename in (
                "component.json",
                "layout.openui",
                "input.schema.json",
                "example.json",
                "requests/display.json",
            ):
                self.assertEqual(
                    package.read(f"components/comparison/{filename}"),
                    (component_root / filename).read_bytes(),
                )
        checked.assert_called_once()
        self.assertEqual(component["preview"], "components/comparison/example.json")
        checked.reset_mock()
        candidates = Candidates(host_version="0.2.0", capabilities=())
        candidate = candidates.check(archive.read_bytes())
        checked.assert_called_once()
        self.assertTrue(candidate["capabilities_verified"])
        preview = candidates.preview(candidate["candidate"], candidate["sha256"])
        self.assertEqual(preview["descriptor"], result["descriptor"])
        self.assertEqual(preview["scenarios"], result["scenarios"])
        request_path = component_root / "requests/display.json"
        request = json.loads(request_path.read_text(encoding="utf-8"))
        self.assertEqual(request["slot"], component["slot"])
        for current, valid in ((["15 days"], True), (["21 days"], True), (21, False)):
            request["data"]["current"] = current
            request_path.write_text(json.dumps(request), encoding="utf-8")
            status, validation = self.call("validate", source / PLUGIN_DESCRIPTOR, request_path)
            self.assertEqual(status == 0, valid, validation)
        self.assertIn("requests/display.json", (source / "SKILL.md").read_text(encoding="utf-8"))
        before = (source / "SKILL.md").read_bytes()
        duplicate = subprocess.run(command, capture_output=True)
        self.assertNotEqual(duplicate.returncode, 0)
        self.assertEqual(before, (source / "SKILL.md").read_bytes())

    def test_interactive_scaffold_packages_a_private_request_with_answer_examples(self):
        script = (
            Path(__file__).resolve().parents[3]
            / "skills/community/plugin-create/scripts/scaffold.py"
        )
        source = self.root / "selection"
        generated = subprocess.run(
            [
                sys.executable,
                str(script),
                "interaction",
                str(source),
                "--name",
                "test-selection",
                "--host",
                "==0.2.0",
            ],
            capture_output=True,
            text=True,
        )
        self.assertEqual(generated.returncode, 0, generated.stderr)
        report = json.loads(generated.stdout)
        self.assertFalse(report["ready_for_delivery"])
        component_root = source / "components/interaction"
        descriptor = source / PLUGIN_DESCRIPTOR
        request = component_root / "requests/request.json"
        status, validation = self.call("validate", descriptor, request)
        self.assertEqual(status, 0, validation)
        self.assertFalse((component_root / "entry.js").exists())
        (component_root / "entry.js").write_text("(() => {})();", encoding="utf-8")
        archive = self.root / "selection.zip"
        status, checked = self.call(
            "pack",
            source,
            "--name",
            "test-selection",
            "--version",
            "0.1.0",
            "--output",
            archive,
            "--check-entries",
        )
        self.assertEqual(status, 0, checked)
        self.assertEqual(checked["descriptor"]["schema"], 2)
        (component,) = checked["descriptor"]["components"]
        self.assertEqual(component["slot"], "test-selection.interaction")
        self.assertTrue(component["workbench"])
        validate_component_submission(component, "apply", {"selected": False})
        with self.assertRaises(ValueError):
            validate_component_submission(component, "apply", {"selected": "false"})
        scenario = checked["scenarios"]["interaction"]
        self.assertEqual(
            {item["selected"] for item in scenario["submissions"]["apply"]}, {True, False}
        )
        self.assertFalse(checked["runtime_verified"])
        with zipfile.ZipFile(archive) as package:
            for name in ("view.jsx", "entry.js", "example.json", "requests/request.json"):
                self.assertIn(f"components/interaction/{name}", package.namelist())

    def test_external_paths_are_rejected_and_missing_compiler_fails_closed(self):
        declaration = {
            **self.descriptor,
            "schema": 3,
            "components": ["components/../component.json"],
        }
        request = self.root / "request.json"
        request.write_text("{}", encoding="utf-8")
        self.descriptor = declaration
        self.save_descriptor()
        status, result = self.call("validate", self.source / PLUGIN_DESCRIPTOR, request)
        self.assertEqual(status, 1)
        self.assertEqual(result["issues"][0]["code"], "component_path_invalid")
        component = self.source / "components/comparison"
        component.mkdir(parents=True)
        declaration["components"] = ["components/comparison/component.json"]
        self.save_descriptor()
        registration = {
            "id": "comparison",
            "slot": "sample.comparison",
            "layout": {"format": "openui-lang", "version": 1, "path": "layout.openui"},
            "input_schema": "input.schema.json",
            "preview": "../comparison.json",
            "bindings": {},
        }
        (component / "input.schema.json").write_text('{"type":"object"}', encoding="utf-8")
        (component / "layout.openui").write_text("root = Conversation([])", encoding="utf-8")
        (component / "component.json").write_text(json.dumps(registration), encoding="utf-8")
        status, result = self.call("validate", self.source / PLUGIN_DESCRIPTOR, request)
        self.assertEqual(status, 1)
        self.assertEqual(result["issues"][0]["code"], "component_resource_path_invalid")
        registration["preview"] = "comparison.json"
        (component / "component.json").write_text(json.dumps(registration), encoding="utf-8")
        status, result = self.call("validate", self.source / PLUGIN_DESCRIPTOR, request)
        self.assertEqual(status, 1)
        self.assertEqual(result["issues"][0]["code"], "resource_missing")
        (component / "comparison.json").write_text('{"data":{},"responses":{}}', encoding="utf-8")
        with patch(
            "service.capabilities.service.layout.SERVICE_BUNDLED_UI", self.root / "absent.zip"
        ):
            status, result = self.call("validate", self.source / PLUGIN_DESCRIPTOR, request)
        self.assertEqual(status, 1)
        self.assertEqual(result["issues"][0]["code"], "openui_template_compiler_unavailable")

    def test_contract_identity_matches_full_contract_and_is_compact(self):
        status, full = self.call("describe")
        self.assertEqual(status, 0)
        identity = full.pop("identity")
        canonical = json.dumps(full, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
        self.assertEqual(identity["sha256"], hashlib.sha256(canonical.encode()).hexdigest())
        self.assertEqual(identity["version"], "2.0.0")
        status, compact = self.call("describe", "--identity")
        self.assertEqual(status, 0)
        self.assertEqual(compact, identity)
        self.assertNotIn("schema", compact)

    def test_describe_exposes_actual_component_invocation_and_transport_limit(self):
        status, result = self.call("describe")
        self.assertEqual(status, 0)
        self.assertEqual(
            result["component_invocation_schema"], ComponentInvocation.model_json_schema()
        )
        self.assertIn("title", result["component_invocation_schema"]["required"])
        self.assertNotIn("bridge_request_max_bytes", result)
        self.assertFalse(result["grants_permissions"])

    def test_validate_request_preserves_input_and_reports_missing_material_id(self):
        self.descriptor["capabilities"] = ["interaction.answer"]
        self.descriptor["components"] = [
            {
                "id": "scope",
                "slot": "sample.scope",
                "entry": "scope.js",
                "preview": "scope.json",
                "input_schema": {
                    "type": "object",
                    "properties": {
                        "materials": {
                            "type": "array",
                            "items": {"type": "object", "required": ["ref_id"]},
                        }
                    },
                },
                "actions": [{"id": "confirm", "capability": "interaction.answer"}],
            }
        ]
        self.save_descriptor()
        request = self.root / "request.json"
        original = json.dumps(
            {
                "request_id": "scope-1",
                "slot": "sample.scope",
                "title": "Scope",
                "data": {"materials": [{"title": "keep material"}], "goal": "keep goal"},
            }
        )
        request.write_text(original)
        status, result = self.call("validate", self.source / PLUGIN_DESCRIPTOR, request)
        self.assertEqual(status, 1)
        self.assertEqual(result["issues"][0]["detail"]["missing"], ["ref_id"])
        self.assertEqual(request.read_text(), original)
        updated = json.loads(original)
        updated["data"]["materials"][0]["ref_id"] = "actual-reference"
        request.write_text(json.dumps(updated))
        status, result = self.call("validate", self.source / PLUGIN_DESCRIPTOR, request)
        self.assertEqual(status, 0)
        self.assertTrue(result["valid"])
        self.assertFalse(result["authorized"])
        self.assertFalse(result["runtime_verified"])

    def test_submission_validates_values_not_the_action_envelope(self):
        schema = {
            "type": "object",
            "required": ["feedback"],
            "properties": {"feedback": {"type": "string"}},
            "additionalProperties": False,
        }
        component = {
            "id": "scope",
            "actions": [
                {"id": "confirm", "capability": "interaction.answer", "input_schema": schema}
            ],
            "output_schema": schema,
        }
        validate_component_submission(component, "confirm", {"feedback": "keep scope"})
        with self.assertRaisesRegex(ValueError, "component_value_invalid") as failure:
            validate_component_submission(
                component, "confirm", {"feedback": "keep scope", "stage": "scope"}
            )
        self.assertEqual(failure.exception.detail["layer"], "action.input_schema")
        self.assertNotIn("keep scope", json.dumps(failure.exception.detail))
        component["output_schema"] = {"type": "object", "required": ["action"]}
        with self.assertRaisesRegex(ValueError, "component_value_invalid") as failure:
            validate_component_submission(component, "confirm", {"feedback": "keep scope"})
        self.assertEqual(failure.exception.detail["layer"], "component.output_schema")
        self.assertEqual(failure.exception.detail["keyword"], "required")

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.source = self.root / "source"
        self.source.mkdir()
        (self.source / "SKILL.md").write_text(
            "---\nname: sample-plugin\nversion: 0.1.0\ndescription: Test plugin\n---\nUse the available tools.\n",
            encoding="utf-8",
        )
        self.descriptor = {
            "schema": 2,
            "id": "sample-plugin",
            "version": "0.1.0",
            "host": ">=0.2.0,<0.3.0",
            "skill": "SKILL.md",
            "capabilities": [],
        }
        self.save_descriptor()

    def save_descriptor(self):
        (self.source / PLUGIN_DESCRIPTOR).write_text(json.dumps(self.descriptor), encoding="utf-8")

    def call(self, *args):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            status = main(["--host-version", "0.2.0", *map(str, args)])
        return status, json.loads(output.getvalue())

    def pack(self, output):
        return self.call(
            "pack", self.source, "--name", "sample-plugin", "--version", "0.1.0", "--output", output
        )

    def test_describe_has_no_runtime_claim(self):
        status, result = self.call("describe")
        self.assertEqual(status, 0)
        self.assertFalse(result["runtime_verified"])

    def test_pack_checks_actual_submission_examples(self):
        schema = {
            "type": "object",
            "properties": {"feedback": {"type": "string"}},
            "required": ["feedback"],
            "additionalProperties": False,
        }
        self.descriptor["capabilities"] = ["interaction.answer"]
        self.descriptor["components"] = [
            {
                "id": "scope",
                "entry": "scope.js",
                "preview": "scope.json",
                "actions": [
                    {"id": "confirm", "capability": "interaction.answer", "input_schema": schema}
                ],
                "output_schema": schema,
            }
        ]
        self.save_descriptor()
        (self.source / "scope.js").write_text("window.plugin.onState(() => {});")
        scenario = {
            "data": {},
            "responses": {"confirm": {"state": "resolved", "data": {}}},
            "submissions": {"confirm": [{"feedback": "private", "stage": "scope"}]},
        }
        (self.source / "scope.json").write_text(json.dumps(scenario))
        archive = self.root / "sample.zip"
        status, result = self.pack(archive)
        self.assertNotEqual(status, 0)
        self.assertFalse(archive.exists())
        issue = next(
            issue for issue in result["issues"] if issue["code"] == "component_value_invalid"
        )
        self.assertEqual(issue["detail"]["layer"], "action.input_schema")
        self.assertNotIn("private", json.dumps(result))
        scenario["submissions"]["confirm"][0].pop("stage")
        (self.source / "scope.json").write_text(json.dumps(scenario))
        status, result = self.pack(archive)
        self.assertEqual(status, 0, result)

    @unittest.skipUnless(shutil.which("node"), "requires a JavaScript parser")
    def test_entry_syntax_gate_checks_archive_as_classic_script_without_executing(self):
        self.descriptor["components"] = [
            {"id": "card", "entry": "card.js", "preview": "card.json", "actions": []}
        ]
        self.save_descriptor()
        (self.source / "card.json").write_text('{"data": {}, "responses": {}}')
        source = self.source / "card.js"
        source.write_text("const okay = true;\nwindow.mount(1;\n")
        archive = self.root / "sample.zip"
        self.assertEqual(self.pack(archive)[0], 0)
        status, report = self.call("check", archive, "--check-entries")
        self.assertEqual(status, 1, report)
        self.assertEqual(report["issues"][-1]["code"], "component_entry_syntax_invalid")
        self.assertEqual(report["issues"][-1]["path"], "card.js")
        self.assertEqual(report["issues"][-1]["detail"]["line"], 2)
        self.assertIn("missing )", report["issues"][-1]["message"])

        candidate = self.root / "candidate.zip"
        args = (
            "pack",
            self.source,
            "--name",
            "sample-plugin",
            "--version",
            "0.1.0",
            "--output",
            candidate,
            "--check-entries",
        )
        self.assertEqual(self.call(*args)[0], 1)
        self.assertFalse(candidate.exists())
        source.write_text("throw new Error('must not execute');")
        status, report = self.call(*args)
        self.assertEqual(status, 0, report)
        self.assertEqual(report["entry_syntax"]["checked"], ["card.js"])
        self.assertFalse(report["runtime_verified"])
        self.assertTrue(candidate.is_file())

    def test_pack_and_check_share_the_same_descriptor(self):
        archive = self.root / "sample.zip"
        status, packed = self.pack(archive)
        self.assertEqual(status, 0, packed)
        status, checked = self.call("check", archive)
        self.assertEqual(status, 0, checked)
        self.assertEqual(checked["sha256"], packed["sha256"])
        self.assertEqual(checked["descriptor"]["id"], "sample-plugin")
        self.assertEqual(checked["validation_stage"], "offline")
        self.assertFalse(checked["authorized"])
        self.assertFalse(checked["runtime_verified"])

    def test_render_input_binds_the_executable_and_checks_sample_data(self):
        self.descriptor["components"] = [
            {
                "id": "card",
                "slot": "sample-plugin.card",
                "entry": "card.js",
                "preview": "card.json",
                "input_schema": {
                    "type": "object",
                    "properties": {"label": {"type": "string"}},
                    "required": ["label"],
                },
            }
        ]
        self.save_descriptor()
        entry = b"window.plugin.onState(() => {});"
        (self.source / "card.js").write_bytes(entry)
        (self.source / "card.json").write_text(
            '{"data": {"label": "example"}, "responses": {}}', encoding="utf-8"
        )
        archive = self.root / "sample.zip"
        status, package = self.pack(archive)
        self.assertEqual(status, 0, package)
        for sample in ({"label": "样例"}, {"label": False}):
            request = {"package": str(archive), "component": "card", "data": sample}
            with (
                self.subTest(sample=sample),
                patch("sys.stdin", io.TextIOWrapper(io.BytesIO(json.dumps(request).encode()))),
            ):
                status, result = self.call("render-input")
            if isinstance(sample["label"], str):
                self.assertEqual(status, 0, result)
                self.assertEqual(result["sha256"], package["sha256"])
                self.assertEqual(base64.b64decode(result["snapshot"]["files"]["card.js"]), entry)
            else:
                self.assertEqual(status, 1, result)
                self.assertNotIn("snapshot", result)

    def test_invalid_plugin_does_not_publish_archive(self):
        self.descriptor["ui"] = {"entry": "missing.html", "preview": "preview.json"}
        self.save_descriptor()
        archive = self.root / "invalid.zip"
        status, result = self.pack(archive)
        self.assertEqual(status, 1)
        self.assertFalse(result["valid"])
        self.assertFalse(archive.exists())

    def test_pack_never_overwrites_existing_output(self):
        archive = self.root / "existing.zip"
        archive.write_bytes(b"previous release")
        status, result = self.pack(archive)
        self.assertEqual(status, 1)
        self.assertFalse(result["valid"])
        self.assertEqual(archive.read_bytes(), b"previous release")

    def test_check_rejects_corrupt_archives(self):
        archive = self.root / "broken.zip"
        archive.write_bytes(b"not a zip")
        status, result = self.call("check", archive)
        self.assertEqual(status, 1)
        self.assertEqual(result["issues"][0]["code"], "package_invalid")

    def test_plugin_scripts_are_not_executed(self):
        sentinel = self.root / "executed"
        (self.source / "install.py").write_text(
            f"from pathlib import Path\nPath({str(sentinel)!r}).touch()\n",
            encoding="utf-8",
        )
        archive = self.root / "sample.zip"
        status, result = self.pack(archive)
        self.assertEqual(status, 0, result)
        self.assertEqual(self.call("check", archive)[0], 0)
        self.assertFalse(sentinel.exists())

    def test_existing_dependency_declaration_is_preserved(self):
        dependencies = {"python": ["numpy==2.1.0"], "skills": ["agentic-search"]}
        (self.source / PACKAGE_MANIFEST).write_text(
            json.dumps({"dependencies": dependencies}), encoding="utf-8"
        )
        archive = self.root / "sample.zip"
        status, result = self.pack(archive)
        self.assertEqual(status, 0, result)
        with zipfile.ZipFile(archive) as package:
            manifest = json.loads(package.read(PACKAGE_MANIFEST))
        self.assertEqual(manifest["dependencies"], dependencies)
        self.assertFalse(result["dependencies_verified"])

    def test_non_directory_pack_returns_json_error(self):
        self.source = self.root / "broken.txt"
        self.source.write_text("not an archive", encoding="utf-8")
        status, result = self.pack(self.root / "sample.zip")
        self.assertEqual(status, 1)
        self.assertFalse(result["valid"])

    def test_duplicate_package_keys_are_rejected(self):
        archive = self.root / "sample.zip"
        self.assertEqual(self.pack(archive)[0], 0)
        with zipfile.ZipFile(archive) as package:
            payloads = {name: package.read(name) for name in package.namelist()}
        original = payloads[PACKAGE_MANIFEST]
        payloads[PACKAGE_MANIFEST] = b'{"dependencies": {},' + original.lstrip()[1:]
        changed = self.root / "duplicate.zip"
        with zipfile.ZipFile(changed, "w") as package:
            for name, payload in payloads.items():
                package.writestr(name, payload)
        status, result = self.call("check", changed)
        self.assertEqual(status, 1)
        self.assertFalse(result["valid"])


if __name__ == "__main__":
    unittest.main()
