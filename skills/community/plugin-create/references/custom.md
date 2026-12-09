# Define custom OpenUI components

Use a plugin-local OpenUI library for a new visual element such as an evidence badge, a confidence indicator or a domain-specific comparison. [The evidence badge template](../templates/custom-openui/view.jsx) defines an `EvidenceBadge` component and renders the [Lang layout](../templates/custom-openui/layout.openui) with it.

## Design the contract

1. Define each component with `defineComponent`: give it a unique name, a short purpose, Zod props in Lang argument order and a React view. Required props come first. For a container, use `Child.ref` to specify allowed child types and `renderNode` to render them. Use `createLibrary` to register the root and all called components. Parse and render with the same library.
2. Keep the layout in `layout.openui`. Read `data`, `language` and `theme` through `window.plugin.onState`. Validate data, serialize it as Lang literals and fill named variables in the authored layout. File paths, component names and Lang expressions belong to plugin source.
3. Render inside the host's `#root` using its color scheme and locale. Check text, units and states at narrow widths. Keep local UI state in the component and use the [host contract](interaction.md) for business operations and decisions.

Call React Hooks unconditionally and in the same order on every render. Place all Hooks before loading, invalid-data or other early returns; derive values safely while data is absent. Exercise the initial empty state followed by valid host data, later state updates and an invalid payload in a real mounted component. A syntax check or a successful bundle does not exercise these transitions.

For an editor, reuse the [interaction scaffold](interaction.md#start-from-the-interaction-scaffold). Let a boundary component receive and validate host data. Mount the editor with a complete initial state from the data and draft in that render. Use Effects to subscribe to the host, not to fill state that the first render already reads.

## Build and register

Copy the template to `components/evidence-badge/` in the editable plugin source. In a clean build directory under `work/` (for example, `work/evidence-badge-build/`, with no stale `entry.js`), put copies of `package.json`, `view.jsx` and `layout.openui` (plus `package-lock.json` when rebuilding), then run each step with a session-writable npm cache (`../_npm-cache`, which stays under `work/` and outside the plugin source):

```sh
rm -f entry.js
npm install --ignore-scripts --no-audit --cache ../_npm-cache --registry=https://registry.npmjs.org/ &&
npm run build &&
node --check entry.js
```

Use the official npm registry or choose one supported mirror for the build: `https://registry.npmmirror.com/` or `https://mirrors.cloud.tencent.com/npm/`. Pass both `--cache ../_npm-cache` and the selected `--registry` on the command line; never rely on the user-level default npm cache outside the session workspace. Do not pipe `npm` or build commands through `tail` or another filter that masks a non-zero exit status or truncates the leading error code (in PowerShell, remove any stale `entry.js` and check `$LASTEXITCODE` after each command). If dependency installation fails, stop immediately at that step, report the actual failure reason, and do not run `npm run build`, reuse a previous `entry.js`, pack a ZIP, or publish an installation card.

After all three commands succeed, copy `entry.js` and the generated `package-lock.json` back next to the source; rebuild from the lock with `npm ci --ignore-scripts --cache ../_npm-cache --registry=<selected-registry>`. When the registry is unreachable, use `npm ci --offline --ignore-scripts --cache ../_npm-cache` if all locked dependencies are already cached in `../_npm-cache`, or build in an authorized environment and bring back the verified entry and lock. Keep any notices required by bundled dependencies. Leave `node_modules`, build caches, dev servers and remote scripts out of the plugin.

Use executable component registration (`schema: 2`): add the object below to the root descriptor's `components` list. Use the live authoring contract for the host range and a private slot owned by the plugin. For this display component, set the plugin's `capabilities` to `[]`.

```json
{
  "id": "evidence-badge",
  "slot": "review.evidence-count",
  "entry": "components/evidence-badge/entry.js",
  "preview": "components/evidence-badge/example.json",
  "input_schema": {
    "type": "object",
    "additionalProperties": false,
    "required": ["label", "count"],
    "properties": {
      "label": {"type": "string", "minLength": 1},
      "count": {"type": "integer", "minimum": 0, "maximum": 9007199254740991}
    }
  }
}
```

## Validate and run

- Set the [sample scenario](../templates/custom-openui/example.json) referenced by `preview` to a recognizable value (7 in the template). Update the slot in the [request example](../templates/custom-openui/requests/display.json) to match registration and validate it. After installation and enablement, use `component/display` with a different count and check the rendered result. Exercise wrong types, long labels and visible parse errors.
- If arguments or references fail, replay the exact Lang program with the plugin's library. If it parses but the view is blank during background rendering or installed use, check that the entry runs inside the isolated frame and receives state through `window.plugin`. Follow the [testing guide](testing.md) for package and runtime checks.
