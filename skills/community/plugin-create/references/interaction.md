# Host surfaces and workflow state

Discover the active contract with `scholarseed-cli` → `component/catalog`. Pass a specific `slot` for its full contract. Catalog entries describe a surface; they do not create authorization or establish that a business handler is available.

Use `component/preflight` before installation to detect slot collisions. After installation, the plugin's own registered slot returns `occupied` in preflight; that response does not say the slot cannot be invoked. Discover the installed slot with `component/catalog` and follow its request or display contract.

| Requirement | Current host route |
| --- | --- |
| Reusable conversation result | An installed private slot with a fixed `openui` layout; publish with `component/display`. Discover primitives with `{include_ui: true, ui_mode: "declarative"}`. The public `conversation.ui` accepts a document, not the private slot's business JSON; do not substitute it for a packaged layout. |
| Custom OpenUI visual | Define the component in a [plugin-local OpenUI library](custom.md) ([中文版](custom_zh.md)). Package the executable entry in an isolated frame and publish business data to its private slot. |
| Choice or authorization | Use native user input or the operation owned by the domain. For example, literature authorization uses its own host operation and returned grants, not a generic card answer. Continue dependent work only on the actual successful decision. |
| Task Canvas | Discover with `{slot: "canvas.ui", include_ui: true, ui_mode: "canvas"}`. Canvas has its own document contract: use display without interaction, or request with a supported interaction and output schema. It is not a fixed conversation slot or a generic graph editor. Use only verified Canvas components and actions. |
| Independent custom workbench | A packaged sandbox component can declare `workbench: true` when the host supports that route. This is a separate executable surface with a package-local entry and the host `window.plugin` bridge, not an OpenUI layout. Use only if it meets the requirements without the shared plugin UI SDK and is within the agreed design; never use it as an automatic fallback. The host moves the same instance; do not add a navigation button or open another window. |

## Fixed OpenUI layout

See the [OpenUI authoring guide](openui.md) ([中文版](openui_zh.md)) for the fixed layout profile, schema bindings, preview and private slot payload. Use this surface for results only; route decisions and authorization through the native operations above.

When migrating to an external layout or custom OpenUI renderer, change the presentation without changing how the workflow obtains inputs, grants, drafts, or final answers. Keep existing conversation card actions and receipts on the supported route. Schema 3 registers only fixed display components. If a package still needs an executable request, retain its schema 2 registration and keep the OpenUI sources and build entry in its component directory. A result summary can sit beside the editable request but cannot replace it. Keep workbench-only styling in that view instead of applying it to the conversation layout.

## Decisions, drafts and receipts

Treat the request, editable state, saved draft, final answer and artifact as separate records. A successful answer advances dependent work; cancellation, expiration or unknown outcomes do not. Reuse confirmed values for unaffected steps. Use a new request ID for a new result, stage or revision; check the original outcome before an identical transport retry. Do not repeat a business effect to recover an unknown response.

For an agreed sandbox workbench, use the host's `window.plugin` contract from `prepare`, without `window.scholarseedUI`, network, host DOM, popups or standalone HTML. A display card has no pending answer; use `component/request` only when an actual declared answer is needed. Validate submitted values against the action's input schema and component's output schema, not against the outer `{action, values}` envelope.

Keep local edits separate from host data and draft; restore explicit empty values and preserve unsaved changes on state, theme or locale updates. Read the latest edits when saving or submitting. Mark a draft saved only after its receipt and do not overwrite later edits with an older receipt. Wait for the host state after submission; retain the final values for read-only review. If copy is required, register current content through the host contract after the saved revision updates.

A custom submission cannot grant source access, navigate or perform native business actions. Use the owning handler and verify its actual result; declaring an action does not create a handler. If a required action or state transition is missing, expose the gap before packaging.

## Start from the interaction scaffold

For a private executable request, scaffold editable source:

```sh
scholarseed-skill-python "<skill-directory>/scripts/scaffold.py" interaction "$SESSION_DIR/item-review" --name item-review
```

The example initializes editable state from validated host data and the saved draft in the editor's first render. Adapt the data, actions and preview together. Mount the editor only when its required data is available. Keep the item identity stable across updates to theme, language, status and saved revision. A new business item may remount its editor. Restore explicit empty values such as `false`, an empty string or an empty list when the schema allows them. Use host-confirmed values for the resolved view, and keep buttons disabled or absent when the request is no longer pending.

Copy `components/interaction/package.json`, `view.jsx` and any imports (plus `package-lock.json` when rebuilding) to a clean build directory under `work/` (for example, `work/interaction-build/`). Follow the same session-cache build rules as [custom components](custom.md#build-and-register): remove any stale `entry.js`, then run `npm install --ignore-scripts --no-audit --cache ../_npm-cache --registry=<selected-registry> && npm run build && node --check entry.js` using `https://registry.npmjs.org/`, `https://registry.npmmirror.com/` or `https://mirrors.cloud.tencent.com/npm/` (for lockfile rebuilds, use `npm ci --ignore-scripts --cache ../_npm-cache --registry=<selected-registry>`, or `npm ci --offline --ignore-scripts --cache ../_npm-cache` when offline and already cached in `../_npm-cache`). Never rely on the user-level default npm cache or pipe `npm`/build commands through `tail` or another filter that masks exit codes or truncates the leading error. If dependency installation fails, stop immediately at that step, report the actual cause, and do not run `npm run build`, reuse an old `entry.js`, pack a ZIP, or publish an installation card. After the build and syntax check succeed, copy the resulting `entry.js` and lockfile into the component directory. Keep build caches (`work/_npm-cache`) and `node_modules` outside the source. Validate the request, pack the ZIP and follow the [installed workflow checks](testing.md#installed-workflow).
