# Verify a generated workflow

## Before packing

Define expected results independently of the implementation: real inputs, decisive output values and locators, applicable actions and their failure conditions. Use different inputs when they can change the result. Include applicable invalid data, cancellation or unknown delivery; do not require irrelevant scenarios.

Use authorized task samples when available. Otherwise, simulate data with the shapes, content lengths, and edge cases that matter in actual use. Before delivery, run the generated artifact with these inputs wherever the available environment supports it. For a display component, load the built entry with this data and inspect the rendered result. Check that the user can read the expected answer and follow the evidence locator when the task calls for it. Fix observed defects, rebuild, and rerun the affected checks. Record the inputs, observed results, and any checks the environment could not exercise. Record installed-workflow verification separately.

Validate actual-shaped private-slot invocation payloads, including a malformed OpenUI input that must fail:

```sh
scholarseed-skill-python -m service.cli.plugins validate ./plugin-source/.scholarseed-plugin.json ./work/request.json
```

Fix the reported path rather than weakening the schema. For a fixed layout, check that two data sets populate the same tree with correctly aligned values and evidence. For custom OpenUI, check the built entry with `node --check` and verify the new component in a real installed result. For an executable workbench with actions, include preview `responses` and real-shaped `submissions` for declared actions.

Check that a schema 3 ZIP retains the component registration, OpenUI Lang, input schema, preview and request examples under `components/<id>/`. The root points to the registration and does not duplicate its content. Packaging must reject missing or escaping references, invalid Lang, and invalid bindings. An unavailable host compiler means validation failed, not that the layout is ready to ship.

Pack and inspect one candidate. Retain its digest and use the same ZIP for preview and installation. Run `check <zip> --check-entries` for external or transferred archives, not as a duplicate check of unchanged output from `pack`.

### Background rendering

[Simplified Chinese](background_zh.md)

For a private executable display component, save a verification request under the task work directory. Use the exact candidate archive, the descriptor's component ID, and representative business data. Set `readySelector` to a visible element that appears once the sample result is ready. Pass CSS selectors for any critical horizontal alignment that can be measured in the rendered DOM. Each selector must match a visible element. The check compares the horizontal centers of all matches in CSS pixels.

```json
{
  "package": "plugin.zip",
  "component": "result",
  "data": {"title": "Representative result"},
  "readySelector": ".result-title",
  "checks": [{"name": "reference alignment", "selectors": [".reference-line", ".reference-label"], "tolerance": 1}]
}
```

Run `node <skill-directory>/scripts/verify.cjs ./work/render.json ./work/render-result`. Use a fresh output directory for each candidate. Read the JSON result and inspect its PNG. Desktop renders the candidate in a hidden, isolated plugin window using the supplied sample state. Host actions that would change state are unavailable in this check. An exit code of 1 means a rendered check failed. Exit code 2 identifies a request, launch, or rendering failure. Fix the defect and rerun with a new candidate. If the host capability is unavailable, record the error and the outstanding browser checks.

Record the input, ZIP digest, and observed result. Verify installed behavior with real data in the product flow separately.

For workflows that match records across sources, exercise a valid match and a case where some fields agree while a required field differs. Verify that the workflow reports the latter as unmatched or unresolved and preserves the source locator.

## Preview and real use

Inspect the first view before scrolling. Check labels, values, evidence, narrow widths, themes, and keyboard and pointer operation where applicable. Preview samples are not real model inputs or actual receipts; if preview is unavailable, mark it unverified.

For a packaged executable component, check the archive with the same SHA-256. When Desktop exposes **Preview** for that candidate, open it before confirming installation and verify that sample content replaces the initial loading state. For an editable request, change a recognizable value, test saving where supported, and submit the changed value through the preview response. Passing syntax, a loading label, or a populated preview JSON does not establish that the component ran. If the preview fails, fix the source and rebuild before recommending installation. Record the ZIP digest, the visible behavior, and any failing transition. If the host has no Preview action, record it as unavailable and distinguish any isolated component checks from Desktop preview.

After user-authorized installation and enablement, run the real generated Skill with fresh data. For fixed OpenUI, verify that the Agent sends business data only, Desktop renders the expected values, and an earlier result retains its own data when reopened. If the workflow depends on a decision or workbench, operate the actual surface: check selection and edit retention, the real receipt, continuation only on success, and the final artifact or export. Check recovery and copy where required; a preview or tool response does not prove the installed workflow worked.

For a component migration or workbench-only restyle, use the same representative input on the baseline and the candidate. Independently check the conversation entry point, applicable native prompts or grants, existing card actions and reopen behavior, and the receipt and resulting artifact. For an edit-and-submit flow, verify that the final edited value reaches the next step. Compare layout and readability in the workbench separately. A required action that has become display-only is a regression even when the layout renders and the ZIP passes its checks.

For every edit-and-submit flow, inspect the generated Skill's actual invocation as well as the component descriptor: it must call `component/request` for the pending answer and consume the returned action and values. An action declaration or preview response alone cannot turn `component/display` into a request. During real use, edit a recognizable value, submit it, and verify the receipt and the downstream saved or exported value. Exercise cancellation separately when offered.

Mount executable React components through the host and observe the transition from initial loading to valid data and subsequent updates. Check first render with and without a saved draft, preservation of edits during host updates, and a read-only result after submission where applicable. Check for runtime errors and a visible usable result. Syntax and schema checks cannot exercise Hook order or state initialization across render passes.

Report creation/package, preview, installation and usage separately. Keep evidence of failures and retest affected steps against the new digest after changes. If a required host action or installation consent is unavailable, record the stage and reason; do not replace it with a fixture.
