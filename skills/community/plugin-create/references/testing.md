# Verify a generated workflow

## Before packing

Define expected results independently of the implementation: real inputs, decisive output values and locators, applicable actions and their failure conditions. Use different inputs when they can change the result. Include applicable invalid data, cancellation or unknown delivery; do not require irrelevant scenarios.

For a UI result, record the expected conversation entry, placement of the full result, and any required actions. For a workbench result, check the generated Skill's published slot against the host contract. Check the Canvas document schema for `canvas.ui` or the packaged registration for an independent workbench component.

Use authorized task samples when available. Otherwise, simulate data with the shapes, content lengths, and edge cases that matter in actual use. Before delivery, run the generated artifact with these inputs wherever the available environment supports it. For a display component, load the built entry with this data and inspect the rendered result. Check that the user can read the expected answer and follow the evidence locator when the task calls for it. Fix observed defects, rebuild, and rerun the affected checks. Record the inputs, observed results, and any checks the environment could not exercise. Record installed-workflow verification separately.

If the workflow transforms or compares values from multiple sources, exercise the actual data path with distinguishable source values and different units where applicable. Check that each original value, unit, and source locator stay associated through processing and in the applicable displays and exports. Check derived values against their independently expected results.

If the workflow computes an aggregate, use one eligible sample and one sample with overlapping inputs to exercise [aggregation eligibility](evidence.md#check-aggregation-eligibility). Check the expected total or separate results in the actual output, including displays and exports where applicable.

For a display component, inspect the candidate render against the applicable [layout guidance](DESIGN.md). Record the rendering conditions and any target width that remains unverified.

Validate actual-shaped private-slot invocation payloads, including a malformed OpenUI input that must fail:

```sh
scholarseed-skill-python -m service.cli.plugins validate ./plugin-source/.scholarseed-plugin.json ./work/request.json
```

Fix the reported path rather than weakening the schema. For a fixed layout, check that two data sets populate the same tree with correctly aligned values and evidence. For custom OpenUI, check the built entry with `node --check` and verify the new component in a real installed result. For an executable workbench that collects an answer, validate the scenario's `responses` and representative `submissions` for its declared actions.

Check that a schema 3 ZIP retains the component registration, OpenUI Lang, input schema, preview and request examples under `components/<id>/`. The root points to the registration and does not duplicate its content. Packaging must reject missing or escaping references, invalid Lang, and invalid bindings. An unavailable host compiler means validation failed, not that the layout is ready to ship.

Pack and inspect one candidate. Retain its digest and use the same ZIP for background rendering where applicable and for installation. Run `check <zip> --check-entries` for external or transferred archives, not as a duplicate check of unchanged output from `pack`.

### Background rendering

[Simplified Chinese](background_zh.md)

For a private executable display component, save a verification request under the task work directory. Use the exact candidate archive, the descriptor's component ID, and representative business data. Set `readySelector` to a visible element that appears once the sample result is ready. For each horizontal alignment check, pass at least two CSS selectors in `checks[].selectors`. Use separate selectors for the visible elements being compared, even if they share a class. The check compares the horizontal centers of all matches in CSS pixels.

```json
{
  "package": "plugin.zip",
  "component": "result",
  "data": {"title": "Representative result"},
  "readySelector": ".result-title",
  "checks": [{"name": "reference alignment", "selectors": [".reference-line", ".reference-label"], "tolerance": 1}]
}
```

Run `scholarseed-cli plugin verify-render --request-file ./work/render.json --output-dir ./work/render-result` in the current Desktop turn. Use a fresh output directory for each run. Read the JSON receipt and inspect `component.png`. The running Desktop renders the candidate in a hidden, isolated plugin window using the supplied sample state. Host actions that would change state are unavailable in this check. Exit code 1 means a rendered check failed. Exit code 2 identifies a request failure, an unavailable renderer, or a rendering failure. If the CLI points to a request field, fix that field and retry the same ZIP. Rebuild only for a candidate defect. If the renderer is unavailable, record the error and the outstanding browser checks.

For a layout with a narrow target, render the same ZIP and sample data at a typical width and at the target width. Omit `viewport` for the default 900×720, or set `viewport.width` to an integer from 1 to 4096 CSS px. For a docked Desktop Canvas, use the minimum component width in [DESIGN.md](DESIGN.md). Include the width of any previously observed layout failure when known. Check the actual `viewport` in each result and inspect the screenshots for clipped or overlapping content and for readable label-to-value associations, even when alignment checks pass.

Record the input, ZIP digest, and observed result. Desktop does not provide pre-install interactive component preview; the hidden component window is read-only and does not exercise user clicks, submissions, the conversation card's **Open** action, or the workbench. Verify interactive behavior and host receipts after installation and enablement in the product flow separately.

For workflows that match records across sources, exercise a valid match and a case where some fields agree while a required field differs. Verify that the workflow reports the latter as unmatched or unresolved and preserves the source locator.

## Installed workflow

After user-authorized installation and enablement, run the generated Skill in Desktop with representative task data. Inspect the first view before scrolling. Check labels, values, evidence, narrow widths, themes, and keyboard and pointer operation where applicable. For fixed OpenUI, verify that the Agent sends business data, Desktop renders the expected values, and an earlier result retains its own data when reopened.

### Open a workbench result

1. Find the generated result card in the conversation. Verify that its entry is clear and click the host's **Open** action.
2. Verify that the right-side Canvas tab loads the same result. Check that the full content is present and readable against the expected output. This completes the workbench check for a display-only result.
3. When the workflow calls for interaction, exercise the required behavior in the Canvas. For an edit or decision, check retention, the real receipt, continuation on success, and the resulting artifact or export where applicable.

Record the ZIP digest, actual slot, observations and screenshots before and after clicking **Open**. A missing action, a click that does not open the right-side Canvas, or incomplete, unreadable or incorrect content fails the corresponding check. If Desktop or authorized installation is unavailable, report the affected steps as unverified.

For a component migration or workbench-only restyle, use the same representative input on the baseline and the candidate. Independently check the conversation entry point, applicable native prompts or grants, existing card actions and reopen behavior, and the receipt and resulting artifact. For an edit-and-submit flow, verify that the final edited value reaches the next step. Compare layout and readability in the workbench separately. A required action that has become display-only is a regression even when the layout renders and the ZIP passes its checks.

For every edit-and-submit flow, inspect the generated Skill's actual invocation as well as the component descriptor: it must call `component/request` for the pending answer and consume the returned action and values. During real use, edit a recognizable value, submit it, and verify the receipt and the downstream saved or exported value. Exercise cancellation separately when offered.

Mount executable React components through the host and observe the transition from initial loading to valid data and subsequent updates. Check first render with and without a saved draft, preservation of edits during host updates, and a read-only result after submission where applicable. Check for runtime errors and a visible usable result. Syntax and schema checks cannot exercise Hook order or state initialization across render passes.

Report package checks, background rendering, installation and actual use. Keep evidence of failures and retest affected steps against the new digest after changes.
