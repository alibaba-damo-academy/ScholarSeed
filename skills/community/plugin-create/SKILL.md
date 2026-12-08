---
name: plugin-create
display_name_zh: 创建插件
description: Create or revise a local ScholarSeed workflow plugin with editable source and an inspected installation ZIP. Use to build plugins, author fixed OpenUI layouts or custom OpenUI components, and revise existing workflows.
description_zh: 创建或迭代书深本地工作流插件，交付可编辑源码和经检查的安装包。适用于新建插件、编写固定 OpenUI 布局或自定义 OpenUI 组件，以及修改已有工作流。
version: "2026.12.08+1"
---

# Create a ScholarSeed workflow plugin

Use this Skill only when asked to create or revise a local ScholarSeed plugin. The generated Skill owns the workflow: it reads authorized inputs, obtains decisions when necessary, performs the work and delivers the actual results. Components present data or collect decisions; they do not replace those steps or grant permissions. Use the user's language.

## Quick start

Define the workflow and choose its authoring patterns before writing files. Use the [comparison example](#examples) if a fixed OpenUI result fits. Deliver editable source, an inspected ZIP, an installation card for the user's decision, and a copyable test case.

## Instructions

### 1. Confirm the scope

Identify the real inputs, decisions, constraints, outputs and any required interaction or workbench behavior. Ask only about gaps that affect the outcome. For multi-round authoring, you may keep a `requirements.md` beside the source, outside the package. For revisions, read the affected source and available requirements, preserve unchanged inputs and decisions, and remove withdrawn steps and their associated actions and scenarios.

For a component or layout revision, record what stays the same in the conversation: the entry point, source authorization, prompts, result-card actions, receipts, and follow-up or export, where applicable. Moving OpenUI files or restyling the workbench is not a request to change those behaviors.

Define the expected output and failure cases before implementation using the [testing guide](references/testing.md). For a UI result, decide what belongs in the conversation, where the full result opens, and what the user needs to see or do there.

### 2. Choose Skill patterns and check the host

Choose the simplest combination of [authoring patterns](#common-patterns). Read-only, script-driven and multi-file describe the Skill inside the plugin; none requires a custom component.

Run `scholarseed-skill-python -m service.cli.plugins prepare "<skill-directory>/references/contract.json"` once. If matched, use the [snapshot](references/contract.json); otherwise use the returned contract. Use `describe` only if `prepare` is unavailable. For product operations, use the contract's `cli_help` commands to find and read the operation's help. Use the [interaction guide](references/interaction.md) to map each step to a supported surface:

- Honor the requested placement. Otherwise, weigh content length, its relationship to the surrounding Markdown, and delivery complexity. Embed content that directly explains or supports nearby prose. Use the side workbench for a standalone deliverable the user can explore independently, especially when it needs more space. Even display-only results can benefit from the workbench when users need to switch between or cross-reference several views. When both apply, keep the relevant summary with the prose and put the full result behind the conversation card's **Open** action.
- For a conversation result that fits the host catalog, use a fixed OpenUI Lang layout. When it needs a new visual component, define an OpenUI component and bundle its registry and renderer in an isolated plugin entry. Both routes take business JSON at a private slot.
- For decisions, authorization and execution, use the applicable native question or domain operation and consume its actual result. Do not put confirmation in a display-only card.
- For a workbench result, check the native `canvas.ui` contract first. When it cannot provide the required behavior, evaluate the supported independent integration with `workbench: true`. Use the host's **Open** action for the right-side Canvas. For an existing workflow, keep its supported route and state transitions unless the user asks to change them.

If an essential behavior has no compatible surface, explain the missing capability, affected steps and supported alternatives. Agree on a changed flow before substituting another surface or omitting a requirement; otherwise leave the affected delivery blocked.

### 3. Choose the location and create the source directory

Use the actual session output directory (`SESSION_DIR`) or another authorized location. Keep intermediate files under `work/` and the ZIP outside the source directory. For a new plugin, choose a new directory. If using the optional scaffold, let it create that directory; otherwise create it directly. For a revision, use the existing editable source, not the installed copy.

### 4. Write the frontmatter

Start the generated `SKILL.md` with YAML frontmatter. Use a lowercase slug for `name` and keep it identical to the plugin ID. Match `version` to the descriptor. Set `display_name_zh` and `description_zh` for Skill Manager's Chinese display copy. The current host reads `display_name_zh`, not `name_zh`; keep the display name separate from the canonical ID.

```yaml
---
name: document-compare
display_name_zh: 文档版本对比
description: Compare two document versions and cite the changed passages. Use when asked what changed between drafts or versions.
description_zh: 对比两个文档版本并引用变更段落。适用于查看两份草稿或不同版本之间的变化。
version: "0.1.0"
---
```

### 5. Write the trigger description

In `description`, state what the Skill does and when to use it. Include phrases users would actually say and the relevant inputs or operations. Keep `description_zh` aligned with that scope. Avoid broad triggers that would select the Skill for unrelated tasks.

### 6. Organize the body

Start with the purpose and a quick start. Give numbered instructions with the real inputs, actions, success criteria and failure handling. Include a realistic example and required tools or permissions. Put advanced details in linked references. For research, include the applicable [evidence checks](references/evidence.md).

### 7. Add supporting files

#### 7.1 Script-driven

Put deterministic helpers under `scripts/`. In the calling step, give the exact command, inputs, outputs and failure handling. Confirm the target host can run the interpreter and dependencies; do not assume packaging installs them.

#### 7.2 Multi-file

Put detailed guidance, examples and reusable assets in references or templates. Link them from the step that needs them, and state when to load them.

#### 7.3 Plugin package

Keep one root `SKILL.md`. Read the [OpenUI authoring guide](references/openui.md) or its [Chinese edition](references/openui_zh.md) before drafting. For fixed OpenUI, use schema 3 and reference `components/<id>/component.json` from the root descriptor. Keep the layout, input schema, preview and request examples under that component directory in both source and ZIP.

For custom OpenUI, follow the [custom component guide](references/custom.md) or its [Chinese edition](references/custom_zh.md). For a component that edits or submits values, start from the [interaction scaffold](references/interaction.md#start-from-the-interaction-scaffold) and adapt its data and actions. Use the executable component contract. Build executable components under `work/` with `--cache ../_npm-cache` and stop immediately if dependency installation fails. Keep editable definitions, layout when applicable, preview, request examples and the built entry together under `components/<id>/`.

For a private component, the generated Skill prepares data against the component schema and sends it to the registered slot. For native Canvas, publish the document to `canvas.ui` with the discovered contract. Keep sample values in package examples and business decisions in the workflow.

Choose how to publish independently of placement. Use `component/display` for results that need no answer, including local view switching and filtering. When the workflow needs a submitted answer to continue, write the actual `component/request` call into the generated Skill and show how it consumes the returned action and values. If the host cannot support a required submission, report the missing capability.

### 8. Validate and prepare delivery

Check the source structure, YAML, canonical ID and version, localized copy, referenced files and example commands. Confirm the description matches the workflow and the package contains only intended files.

#### 8.1 Verify scripts and the plugin

Run included helpers against representative valid and invalid inputs; compare the outputs and errors with step 1. For components, validate actual-shaped requests according to the [testing guide](references/testing.md) and check custom slots with `component/preflight`; success does not reserve a slot.

Before delivery, use realistic data to run as much of the generated artifact as the available environment and permissions allow. Check the result of the user's core task against the expected outcome from step 1. Fix any defects the checks reveal, rerun the affected checks, and report what ran and any remaining verification gaps. Follow the [testing guide](references/testing.md#before-packing) for preparing data and checking the rendered result.

After packing a private executable display component, run [background rendering](references/testing.md#background-rendering) on the candidate ZIP before publishing its installation card. Inspect the component screenshot and check any layout relationship that is critical to reading the result.

Before packing, trace the expected placement and any required actions through the generated Skill's actual bridge operation, slot, component declaration where applicable, and result handling. For a workbench result, verify the [installed **Open** path](references/testing.md#installed-workflow) in an authorized Desktop environment when available. If the host path cannot run, report which steps remain unverified.

Use `component/preflight` to check whether a new slot is free before installation. For an installed plugin, use `component/catalog` to discover its registered slot; `occupied` from preflight means a slot is registered and does not by itself mean the installed component is unusable. Do not instruct the generated Skill to treat its own installed slot as a conflict.

[Pack and inspect a new ZIP](#examples) and retain its SHA-256. Deliver editable source and the ZIP, then publish the installation card with `scholarseed-cli plugin install --json '<request JSON>'` using `{request_id, path, sha256}`. Use the workspace-relative path and checked digest. Report the checks actually run on this ZIP and any outstanding checks. If delivery is unknown, retain any receipt and report the uncertainty. Finish the handoff after publishing the card and leave installation to the host confirmation flow.

For a revision, bump both source versions and use a fresh archive and request ID. Never replace a ZIP referenced by an earlier card. If keeping iteration notes, record package identity, source, ZIP, digest and request ID.

### 9. Generate a test case

After successful creation, include one copyable line in a plain-text code block in the handoff. Format it as `/<skill-name> <prompt>`, using the generated Skill's canonical `name` and a concrete prompt in the user's language that exercises the main workflow. Use supplied inputs or tell the user what to attach; do not invent file paths.

```text
/document-compare Compare the two attached drafts and cite the passages that changed.
```

The copyable command is for use after installation and enablement. Report the checks you actually ran before delivery under step 8.1.

## Examples

**Compare two document versions.** Verify the old and new values against their sources, then render the changes and evidence in a fixed OpenUI result. Scaffold an editable example using the actual Skill directory and session output directory:

```sh
scholarseed-skill-python "<skill-directory>/scripts/scaffold.py" comparison "$SESSION_DIR/document-compare" --name document-compare --version 0.1.0
```

After adapting and checking the source, pack it:

```sh
scholarseed-skill-python -m service.cli.plugins pack "$SESSION_DIR/document-compare" --name document-compare --version 0.1.0 --output "$SESSION_DIR/document-compare-0.1.0.zip" --check-entries
```

**Read literature that requires authorization.** Use the domain's native authorization operation and continue with the returned grants. Present the findings in a result view if useful; that view does not grant source access.

## Common patterns

The first three patterns describe how to write the generated Skill; the plugin pattern describes how to package it and, when needed, add a host surface. These patterns can be combined.

### Read-only Skill

Use for tasks such as reviewing supplied documents and reporting discrepancies. Read only authorized sources, cite the relevant locations and return findings without modifying source files or business records. State the read-only boundary in `SKILL.md`; the instruction does not change host permissions.

### Script-driven Skill

Use when a deterministic helper is more reliable than model reasoning, such as aggregating a CSV and checking required columns. See [script files](#71-script-driven).

### Multi-file Skill

Use when some guidance or assets only apply to specific steps. For example, a literature review Skill can load full-text evidence rules only for full-text analysis. See [supporting files](#72-multi-file).

### Packaged plugin

Use to deliver a locally installable workflow. A document comparison can use a fixed OpenUI view; a workflow using only native operations needs no custom component. See [package files](#73-plugin-package).

## Best practices

- Write required host CLI commands, evidence rules, and interaction contracts directly into the generated Skill. Do not instruct a generated plugin to require loading host-managed meta-skills (`academic-research-guidance` or `scholarseed-product-operations`) as a blocking prerequisite at runtime.
- Do not modify the host, credentials or an installed plugin. Resolve identity conflicts instead of overwriting or silently renaming a package.
- Do not depend on `components/ui` or its shared plugin UI SDK. Never present a static substitute as working interaction.
- Keep secrets, caches and dependency environments out of the ZIP.

## Requirements

- A ScholarSeed host with `scholarseed-skill-python` and `scholarseed-cli` available for the documented CLI and Bridge operations.
- A writable session output directory, or another authorized location. Each required interaction must be supported by the active host contract.

## Advanced usage

See the [interaction guide](references/interaction.md) for slot discovery, Canvas, independent workbench integration, drafts and receipts. Use the [testing guide](references/testing.md) for negative inputs, background rendering and installed-workflow evidence.
