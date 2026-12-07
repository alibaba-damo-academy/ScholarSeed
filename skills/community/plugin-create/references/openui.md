# Author OpenUI components

Use schema 3 for a fixed result built with the host registry. For a new component name or domain-specific visual, [define a custom OpenUI component](custom.md) and package its renderer in the isolated entry. In both cases, the generated Skill reads sources and prepares business data; use the [applicable native operation](interaction.md) for decisions and authorization.

## Choose what to show

- Lead with the user's first task. Use `TextContent` for findings, a table for exact values, a bar chart for category comparisons, or a line chart for ordered trends. Explain what to look for. Keep units and source locators next to the values. See the [first-view guide](DESIGN.md).
- Call `component/catalog` with `{include_ui: true, ui_mode: "declarative"}` for the host signatures. Set `ui_detail: "schema"` when checking allowed children, enums or argument types.

## Write the layout and data contract

The root `.scholarseed-plugin.json` uses `schema: 3` and lists package-relative references such as `["components/summary/component.json"]`. Registration paths are relative to that component directory and cannot leave it:

```json
{
  "id": "summary",
  "slot": "sample.summary",
  "layout": {"format": "openui-lang", "version": 1, "path": "layout.openui"},
  "input_schema": "input.schema.json",
  "preview": "example.json",
  "requests": ["requests/display.json"],
  "bindings": {"resultSummary": "summary"}
}
```

Write plain text in `layout.openui`, without Markdown fences:

```text
root = Conversation([body])
body = TextContent(resultSummary)
resultSummary = ""
```

- Put `root` first. Give logical blocks and data series their own named assignments. References can point forward; each name must resolve exactly once, be reachable from `root` and not form a cycle.
- Arguments follow the catalog order. Separate them with commas, enclose arrays in brackets, and use double quotes for strings. Omit trailing optional arguments. Use `null` in the middle only when the signature accepts it.
- Save the complete layout using registered calls, references, scalars and arrays. Validate against the same host registry used to render the result.

The binding key `resultSummary` is a literal placeholder in the layout. The value `summary` is a required top-level field in `input.schema.json`; give it a concrete scalar or array-of-literals type. The placeholder is not a fallback. Use schema descriptions for units and meaning where the type is not enough. For tables with parallel columns, derive the arrays from the same ordered rows and check alignment in the workflow.

## Sample scenario and publish

Name the component's sample scenario `example.json` and reference it via the descriptor's `preview` field (used for package schema validation, not a pre-install interactive UI). Example: `{"data":{"summary":"Review period changed from 7 to 12 days (§2.1)."},"responses":{}}`. Try a second case with meaningfully different data, such as a long label, a valid empty result or a change in ordering. For charts, specify the expected units, series and order before validating.

The request example contains the inner request object. Call `scholarseed-cli component display --json '<request JSON>'` with `{request_id, slot, title, data}`. Use the installed private slot, a fresh ID for a new result, and business JSON that matches the input schema. `conversation.ui` is the separate slot for complete OpenUI documents.

Follow the [testing guide](testing.md) using independent expected values and the exact ZIP. If a check fails, fix the first failing boundary:

| Failure | What to check |
| --- | --- |
| Resource missing or rejected | Root references, component-local paths and files in the ZIP. |
| Lang or registry rejection | Replay the complete input with the same registry. Find the first failing statement; check its name, argument order and allowed child types. |
| Binding or data mismatch | Placeholder → required schema field → preview data and real invocation. Check type, units and row alignment. |
| Package passes but results do not render | Verify installed/enabled state, slot, display receipt and the actual Desktop result separately. |
