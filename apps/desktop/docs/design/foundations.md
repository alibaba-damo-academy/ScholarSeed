<a id="visual-foundations"></a>

# Visual Foundations

<a id="font-weights"></a>

## Font Weights

**required**: Throughout the ScholarSeed client, regular text defaults to 400 (`--fw-regular`) and bold or emphasized text defaults to 500 (`--fw-medium`). Weights of 600 and above are prohibited in every UI state, including titles, navigation, controls, overlays, and conversation Markdown. Native `b`/`strong` text also uses 500. Do not introduce heavier numeric values, CSS `bold`/`bolder`, or semibold/bold utility classes. The legacy semibold token remains a compatibility alias for medium 500; new consumers use the medium token directly.

<a id="chart-colors-and-text"></a>

## Chart Colors and Text

**current**: Chart semantic tokens are owned by `design/theme.css`. `--chart-series-1` through `--chart-series-8` are used for categorical data in this order: sage green, ochre gold, terracotta, gray-blue, olive, rock brown, sandstone, and gray-purple. Heatmaps use the separate continuous scale `--chart-heat-low/mid/high`; categorical colors do not encode numeric magnitude.
`Chart` reads theme tokens, and `Plot` reuses the same shell for all ten statistical chart types.

**required (2026-11-05 user reference image)**: Map the light-theme header to fill-4 and the content area to fill-2. Use text-tertiary, 12px, weight 400 for all content-area text, including axes, legends, hints, data tables, and descriptions.
Consume these semantics through `--chart-header/surface/text/font-size/font-weight`; define concrete values only in design.
Provide mappings for light, dark, and system themes. Dark-theme colors are inferred.

## Scope / Non-goals

This document governs the use of color, typography, spacing, radius, shadow, layer, theme, and motion tokens. Do not maintain a manually updated inventory of dynamic variables and values in documentation.

## Source of truth

Effective values are defined in `src/web/design/*.css` and its entry point `design/index.css`; see [`../_generated/tokens.md`](../_generated/tokens.md) for the complete derived inventory. `tokens.ts` provides typed access for compatibility with legacy variables; it is not a second source of numeric values.

## Current / Required / Gap / Advisory

- **required (paper discovery, 2026-11-23 user references)**: Hot-topic cards expose “Not interested, show less” through their lower-right More menu, accessible on hover and keyboard focus. Reuse the existing discovery dismissal state sequence: first fade/translate for 300ms, then collapse the card over 300ms while showing feedback; retain the 3-second feedback phase and its 300ms closing transition. Surviving visible cards move from their pre-removal position to their new grid position over `--discovery-reflow-duration` (420ms), using `--ease-standard`; category replacement is not a dismissal animation. Respect reduced motion for both transitions and grid reflow. Hidden papers are excluded for the current mounted discovery view. This local interaction does not establish a persisted recommendation preference or an upstream feedback API.
- **required (future paper interpretation integration, 2026-11-23 user references)**: Reuse the current card and detail components when the API provides one-sentence interpretations. Place card interpretation below the title block and above venue/date/authors, preserving the existing `body-lv1` size/line height, regular weight, secondary text color and ellipsis behavior. Place detail interpretation below the title block and above bibliographic metadata, preserving `Reader`'s reading-summary `body-lv2` size/line height, regular weight and secondary text color with natural wrapping. Keep abstracts separate; do not fabricate interpretation content, map unrelated fields as interpretations, or broadly restyle titles, metadata, thumbnails, card geometry or the detail header during API integration. The dismissal restoration does not add interpretation data or change the current abstract fallback.

- **required (model configuration layout)**: Keep the model name, reasoning, visibility, and context-window columns visible in the Settings content area without initial horizontal scrolling. The compact column allocation and 600px minimum table width are responsive layout derivations, not fixed artboard measurements. Reasoning selectors and context sliders fill their columns; longer model names truncate, and smaller containers retain horizontal scrolling.

- **required (conversation spacing, 2026-11-19 user feedback)**: Conversation content keeps at least 24px of space on each inline side, including between the content and an open task overview panel. Use `--conversation-inline-gutter` for the stream and its aligned controls/composer. Subtract only the actual reserved scrollbar gutter from stream padding; do not add scrollbar padding around the composer or reduce the visible minimum at narrower widths or when the task overview opens.

- **required (task overview placement, 2026-11-23 user feedback)**: When the conversation body is narrower than `--task-overview-dock-min-width`, the expanded overview overlays its right side without reducing the message stream or composer width. Wider bodies reserve space beside the conversation. The 632px threshold is a responsive derivation: 360px for the conversation plus the 240px overview and its 32px horizontal padding. Measure the full body rather than the remaining conversation width so opening the overview cannot oscillate between placements. Preserve the mounted panel and its expansion state while resizing; the header toggle remains available to close the overlay.

- **required (conversation scrollbar placement, 2026-11-23 user feedback)**: The conversation scrollbar overlays the far right edge of the full conversation body, including when task overview is open. It reserves no content padding or reading width. Its thumb, drag and keyboard actions control the message viewport; the overview retains its own independent scrolling. Keep the existing minimum conversation gutters and composer alignment.

- **required (result-card hover, 2026-11-19 user reference)**: Artifact and result receipts, including literature search, schedules, and review checks, do not add shadows on hover. On hover or keyboard focus, replace their description with “View details” or the explicitly configured opening action. Preserve the description when unavailable, retain keyboard focus feedback, and keep card geometry stable while switching text.

- **required (navigation disclosure, 2026-11-19 user reference)**: Navigation selector disclosure chevrons use a 14px vector icon with a 1.1px stroke. Keep the stroke independent of inherited font weight and preserve its pixel width when the SVG scales.

- **required (neutral outlines and separators, 2026-11-19 user feedback)**: Reserve `--border-default` for input controls, buttons, and white card outlines. Table frames, table rows, lists, panel boundaries, content separators, and non-white or transparent containers use `--divider-default`, including explicit and system dark themes. This also applies to shared Table, Divider, muted disclosure content, and legacy soft-divider aliases. Preserve semantic selection, focus, error, warning, and brand feedback.

- **required (card outlines, 2026-11-19 user feedback)**: All card outlines use the divider semantic color through `--card-border` → `--divider-default` in light, explicit dark, and system themes. This includes paper discovery, skills, connectors, schedules, execution records, My Projects, and My Tasks. Card consumers must not override this with the standard control-border color; dashed suggestion cards retain their border style.

- **required (off switches on selected rows, 2026-11-19 user reference)**: Shared Switch controls reuse the popover outline token `--pophover-default` for their thin inset outline when off, including disabled controls. Do not add a Switch-specific token. Light-theme and checked tracks retain their existing appearance. Preserve dimensions, disabled behavior, and the keyboard focus ring.

- **required (labeled activity navigation, 2026-11-19 user reference)**: Main activity entries show their existing localized names below their icons. Increase the rendered main-navigation icons from 19px to 21px. Use an 80px rail and 60×60px main buttons with 4px horizontal padding. At the existing 12px body size, four-character Chinese labels fit. Use regular weight for unselected labels and medium weight for the selected label. Use `--text-primary` for selected labels and icons and `--text-tertiary` for unselected labels and icons, including on hover. Longer localized names truncate and retain their complete tooltip and accessible name.

- **required (described menu items and icon tiles, 2026-11-19 user reference)**: Skill-add and schedule-create menus share the MenuItem `icon`/`description` layout: a 32px icon tile, 16px glyph, 8px gap, and shared title/description typography. Menu tiles and ConfirmationCard icon backgrounds use `--icon-tile-background`: raised white in light mode, muted surface in explicit and system dark modes. Dark icon tiles must remain darker than their containing menu/card. ConfirmationCard retains its existing 36px tile and 8px text gap.

- **required (feedback scrim, 2026-11-19 user feedback)**: Feedback inherits the shared Dialog neutral scrim in light and dark themes. Opening feedback may dim the workspace but must not tint it yellow or introduce a feature-specific overlay color.

- **required (dark brand placeholder, 2026-11-19 user feedback)**: Reduce the prominence of green placeholder text by mapping `--brand-text-placeholder` to existing brand step 5 in explicit and system dark themes. Keep all ten brand-scale values, the step-9 default tint background, and the light-theme mapping unchanged. This semantic adjustment also affects brand Tag accents and the import dialog hint that share the placeholder token; primary brand text continues to use step 3.

- **required (dark outlines)**: Explicit and system dark themes use `--border-default: #363636` for standard outlines and `--divider-default: #303030` for quieter separators. This small contrast increase keeps existing line widths and light-theme values (user-confirmed, 2026-11-19).
- **required (outline buttons)**: Enabled outline buttons retain their default border color during hover and press in both themes. SVG and IconFont icons use `--icon-outline-default`, while labels keep `--text-primary`. Background state feedback and keyboard focus rings remain; disabled and loading borders and foregrounds keep their existing semantics (user-confirmed, 2026-11-19).
- **required (tertiary buttons)**: Use `--other-overlay-1/2/3` for default, hover, and pressed backgrounds. Tertiary buttons use translucent neutral fills in both themes and do not inherit the light outline button's opaque white background. Enabled SVG and IconFont icons use `--icon-outline-default`, while labels keep `--text-primary`; disabled and loading icons inherit the disabled foreground (user-confirmed, 2026-11-19).

- **required (Tabs)**: Horizontal indicators and vertical selected tabs share `--tabs-active-bg` and `--tabs-active-shadow`. Light mode uses the existing raised white surface and level-one center shadow; explicit and system dark modes use `#141414` with a transparent, zero-size shadow to increase selected-fill contrast against the tab-list overlay without a dark halo. This tab-specific value does not alter global surfaces, borders, or dividers. Keyboard focus rings remain visible (user-confirmed direction, 2026-11-19).

- **required (conversation find)**: Keep the existing Input and IconButton styles. When the conversation header has at least `--conversation-find-width` of unused space after its title and actions, show Find in that header. Otherwise use the same controls in a narrower floating panel above the content. Opening Find must not move or reduce the task overview. Preserve the query, match selection and keyboard focus when resizing between placements. Previous/next actions and their spacing to the header action group use `--ai-header-actions-gap`; omit the separate close button. The active search button toggles Find closed, while Escape closes and the search shortcut opens or refocuses it. The 360px width is a layout derivation from the user-confirmed placement requirement (2026-11-19), not a copied reference-image component style.

- **current**: Design tokens use CSS custom properties such as `--text-primary` and `--space-4`. `legacy.css` provides compatibility aliases; aliases that share a name with a design token use the `--legacy-` prefix.
- **required**: New visual styles MUST use existing semantic tokens. If a token is missing, add its semantics in the design owner rather than writing hex/rgb/hsl or fixed Tailwind colors in a feature.
- **required**: Lucide icons consume `--icon-stroke-width` (1.5) through a shared Tailwind descendant utility on the application and component-example root containers. This does not affect non-Lucide SVGs; do not add local stroke widths for Lucide icons except for confirmed design requirements. The 16px composer send icon uses `--composer-send-icon-stroke` (1.8), scoped through the shared stroke variable, and inherits the primary Button foreground tokens (user-confirmed, 2026-11-19).
- **required**: z-index, duration, and size thresholds MUST come from named tokens/constants; “adjust until it covers the other element” is not a valid basis.
- **gap**: Some legacy variables remain defined in both root `styles.css` and `design/legacy.css`. This document records the overlap; it does not claim to have unified them.
- **advisory**: Dynamic geometry, document coordinates, progress, and user-provided colors MAY use inline styles, but SHOULD be passed through CSS custom properties with their source documented.

## Discovery Reader Without an Abstract

When the original abstract is unavailable, display a centered empty-state card with a title,
an invitation to add the paper to the library, and the existing full-text acquisition action.
Use `EmptyState` with the panel variant, `--space-5` padding, the component's
`--space-2` gaps, and the existing themed card surface, border, and radius.
Keep library continuation outside the empty card until full text is ready; do not show the
ordinary abstract footer or its divider in this state. Preserve acquisition progress,
explicit errors, retry, and continuation after acquisition. Papers with an original abstract
retain the ordinary abstract layout. Dark-theme rendering follows existing semantic tokens;
no separate dark-theme reference was supplied.

## Ownership / Dependency

### Markdown visual editing

**Required (user screenshots, 2026-11-30):** Crepe's editing controls follow the
application's semantic colors in light, dark, and system themes. Map its public
theme variables at the Markdown integration boundary. SVG operation icons use
the icon foreground independently of quiet borders; code text, syntax, gutters,
caret, selection, active lines, menus, and search controls consume the existing
text, code, surface, and state tokens. Do not retain a fixed third-party code theme.

The code-language picker flips when needed and constrains its scrollable list to
the available editor/viewport bounds, including after scroll and resize. Its
search field remains visible. Pointer and keyboard language selection retain
the vendor's document transaction, while Escape closes the picker and returns
focus to its trigger. Deterministic render checks and real Desktop light/dark
editing, language selection, and edge-placement screenshots are separate evidence.

### File format icons

**Required (user reference, 2026-11-30):** The thirteen file-format assets retain
their supplied geometry and light palette. Shared `primitive/FileIcon.tsx` renders
repository-owned SVGs inline, so file lists, tabs, attachments, citations, and
artifact cards inherit the effective application theme. Ordinary unknown files
use the supplied question-mark asset; literature-only fallbacks retain their
book symbol and explicit outline appearances retain their line icons.

`--vds-file-icon-{blue,red,green,cyan,amber}-{surface,outline,symbol}` owns the
file palette. In explicit and system dark modes, these roles reference the
existing notice/error/success/help/warning `light-bg-default`, `light-border`,
and `text-primary` tokens respectively. They classify file formats without
assigning an error or warning state to the file. Do not change global semantic
colors to adjust file assets. Regression checks cover all thirteen assets at
16/24/32px, explicit theme overrides, and live system-theme changes; native
Desktop consumer acceptance remains a separate requirement.

`design/` owns tokens and themes; UI components consume tokens; features consume semantic variables and do not define global themes. Evaluate both light/dark themes and all component consumers when tokens change.

**current**: `design/plugin.css` for isolated conversation components only combines the shared theme, fonts, and Tailwind scanning entry point, and is compiled by `scripts/cd/components.cjs`. The Guest shell consumes utility classes and does not define a private global theme. This style entry point grants no host API, network, or same-origin access.

<a id="examples-and-counterexamples"></a>

## Examples and anti-patterns

```tsx
// Good example: layout and visuals are written on the component; values consume tokens.
<div className="grid gap-[var(--space-3)] text-[var(--text-secondary)]" />
// Bad example: creating a separate .result CSS rule for layout that Tailwind can express.
```

## Enforced by

`scripts/ci/standards.mjs` applies per-file ratchets to fixed colors in consumer domains, fixed Tailwind colors, and visual inline styles; the generated token inventory is used to review duplicate definitions.

## Update triggers

Update the inventory and review this document when adding, removing, or renaming a token, theme entry point, legacy alias, z-index, or style policy.

## Stop condition

Once you find an existing semantic token, continue in the actual CSS. If a token is missing, first define its semantics and theme values in the design owner; do not invent a temporary value in a page.

<a id="mastergo-additional-design-evidence"></a>

## Additional MasterGo Design Evidence

Evidence dated 2026-09-09, source file 203335358980331/page5:43395; see [design entry point](mastergo.md) for original nodes and screenshots by design. The candidates below were checked by role. They do not rewrite current CSS or claim pixel-level parity at runtime.

| Design role and direct value | Existing current candidate | Required / gap |
| --- | --- | --- |
| Warm workbench background #FAF8F4 | --bg-gray-default | Not equivalent to --bg-page; choose by semantic role and the corresponding design |
| Web/Settings surface #FAF9F7 | --bg-gray-light-default | Do not declare the old Landing `--auth-page-bg` duplicate equivalent |
| Settings navigation #F6F3EE | --bg-component | Not a fixed template shared with the white profile shell |
| Primary text #272727, secondary #4C4C4C, muted #6D6D6D | --text-primary/secondary/tertiary | Choose by the actual node role; do not substitute based on approximate color similarity |
| Divider #E8E8E8 / border #DFDFDF | --divider-default / --border-default | These differ; do not unify both under border-default |
| Brand #2C5545 | --brand-6 / --brand-bg-default | `brand-text-primary` is a different value; do not claim the colors match |
| Label 14px/20px/500 | body-lv2 size 14, medium 500 | body-lv2 line height is 22, so a difference remains; do not claim a complete match |
| Heading: Source Han Serif CN | --font-serif fallback entry | Noto Serif SC is currently preferred; this does not prove the actual font is the same |
| Explicitly expanded button height 36 | New `control-height-standard=36`; retain old 28/32/40 | Button/Input/Select explicitly use `standard`; distinguish a component name such as L-36 from its actual height |
| Model overlays .2/.3, ordinary Settings .3 | Current `--bg-mask` is .5 | Preserve per-design differences; do not infer one unified overlay from matching Settings names |

**required**: Shadows/fonts/colors inside images are raster content and must not be turned into product tokens; use expanded design nodes as evidence for exact values. Keep dark, hover/focus/error, and narrow-window behavior unknown when not shown.

**advisory**: The workbench's 320/700/420 columns, 48px top bar, and 56px activity rail may serve as comparison baselines for the corresponding 1440 design. Implement with existing responsive boundaries and themes; do not mechanically infer responsive behavior from exported absolute positioning or `overflow:hidden`.

<a id="page-styling-prefer-tailwind-css"></a>

## Page Styling: Prefer Tailwind CSS

- **required**: In owned pages, panels, and components, use Tailwind CSS for every style it can express. This includes layout, spacing, dimensions, typography, color, borders, shadows, responsive rules, pseudo-elements, and hover/focus/disabled/data/aria states. Use arbitrary variants/properties for complex selectors or nonstandard properties.
- **required**: Prefer existing UI props/variants. Reuse repeated combinations through static className constants or `cx` in the owning module. Do not add page CSS, CSS Modules, or CSS-in-JS, move page styles back into CSS with `@apply`, or dynamically concatenate Tailwind class fragments.
- **required**: Write selector CSS only when an adaptation must override a third-party library's internal DOM, such as Milkdown/Crepe or the PDF.js text layer. First use the library's theme/API/className capabilities; override only when they are insufficient. Keep overrides in the integration owner, scope them to a container, and comment with the library name, overridden behavior, and why the public API cannot provide it. Owned shells, toolbars, and buttons are not third-party overrides.
- **required**: `design/` still owns foundational declarations (CSS variables, Tailwind entry points, necessary font declarations, and shared keyframes for animations unavailable as built-ins). This does not authorize ordinary page selectors to remain in CSS. Preserve third-party distributed CSS/font assets from their original sources; do not mechanically translate vendor files. Migrate reset/typography rules that Preflight/component utilities can replace.
- **required**: Pass dynamic coordinates, scaling, dragging, and user data through existing geometry contracts or CSS custom properties for Tailwind to consume. Do not enumerate arbitrary runtime values just to generate classes. Themes must consistently use `--*`; migration must not introduce fixed light colors.
- **gap**: Current gates check fixed colors, inline styles, component reuse, and dependency boundaries, but do not automatically prove that all migratable CSS has been migrated. Third-party exceptions and migration status still require source review and screenshots of real pages.

<a id="existing-css-categories-and-migration-requirements"></a>
### Existing CSS Categories and Migration Requirements

The following analysis is based on selectors and imports read on 2026-09-10; it does not claim that migration is complete. The scope is the Desktop renderer; styles for the static Wiki site are not application-page styles.

| File | Current responsibility | Requirement |
| --- | --- | --- |
| `styles.css` | Mixes legacy tokens, global element rules, component styles, and animations | Consolidate tokens in design; move owned layout/interactions to Tailwind and remove duplicate legacy definitions. |
| `shell/workbench.css` | Mixes workbench, conversation, project/literature pages, and internal Crepe overrides | Migrate owned areas to Tailwind; extract only necessary Crepe overrides to the editor integration owner. Do not exempt the entire file. |
| `features/literature/literature.css` | Lists, filters, details, sidebar, and overrides for owned UI | Migrate all owned-page styles; compressing them into a few long lines does not reduce the debt. |
| `features/workbench/image.css` | Owned image container, toolbar, and drag states | Replace all expressible styles with utilities; preserve the source of runtime scale/coordinate values. |
| `features/workbench/MonacoDocument.tsx` | Owned grid container and toolbar around Monaco | Already migrated to component Tailwind classes and the old editor.css removed; govern iframe/vendor internals separately. |
| `features/workbench/pdf/pdf.css` | Mixes owned toolbar/sidebar/annotations with PDF.js TextLayer | Move owned styles to Tailwind. Retain evidence-backed integration CSS for positioning, rotation, scaling, and selection behavior of the text layer generated by PDF.js. The owned annotation layer is not library-generated DOM. |
| `design/*.css` | Tokens, entry points, themes, animations, and legacy utility selectors | Keep necessary foundational declarations; migrate legacy utility selectors. Legacy aliases are transitional debt. |
| `Iconfont/download/` | Icon-font binary and vendor JSON mapping | IconFont reads glyphs from JSON, and Tailwind pseudo-elements display them; `design/typography.css` owns required font declarations. Legacy CSS and unused download demos were removed; the original export is traceable to 0165dcf13. Do not modify font binaries or the debt inventory. |

Historical infrastructure remediation does not mean that the business pages above have been migrated. Page owners should handle relevant UI only when adding or changing it; they are not required to rewrite an entire page. Determine actual remaining debt from current source, style gates, and real acceptance of the relevant pages; do not carry forward completion checks from old plans.

Migrate page by page: record existing light/dark screenshots and interaction states → move owned styles to the real component → remove corresponding CSS and stale imports → check third-party content and cascade → run deterministic checks and the real Desktop flow, then inspect screenshots. Do not merely delete CSS, reduce functionality, or substitute static screenshots for product acceptance.

<a id="foundational-component-token-reference-check"></a>

## Foundational Component Token Reference Check

The update/restart destructive confirmation reuses `AlertDialog` through `components/business/UpdateAction.tsx` and covers the update notice and the Settings update entry. Its overlay and content consume `--z-update-confirmation-overlay` and `--z-update-confirmation` from `zindex.css`, placing them above the update notice and below installation loading. Business components do not calculate layers themselves. macOS and Windows share this renderer semantic, but real update and interruption-recovery flows still require separate acceptance on both platforms; deterministic DOM tests do not replace product evidence.

**current**: `pnpm ops ci check docs desktop` and standards tests check that static `var(--*)` references in design and components/ui have declarations. They recognize CSS declarations, Tailwind-local custom properties, and runtime property names; explicit fallbacks may be undefined. New dangling references fail directly; the historical page-debt baseline is not changed.

**required**: A declared reference does not prove that scope or CSS value type is correct. Use `shadow-[var(--focus-brand)]` for a focus shadow; a box-shadow string cannot be used as an outline color. Review state colors, typography, and shadows in the real component.

**gap**: This check verifies static symbol resolution but not dynamic concatenation, runtime cascade, or unit semantics. Existing style ratchets continue to govern business pages; this task does not require clearing all historical page debt.

<a id="foundational-css-selector-gate"></a>

## Foundational CSS Selector Gate

**current**: `scripts/shared/styles.cjs` owns Tailwind PostCSS scanning configuration.
The normal `postcss.config.cjs` scans the product renderer with feature-owned `scenarios/` excluded. PDFE's `vite.preview.config.ts` includes those scenarios and the PDFE console. Both use the same product `styles.css` and design tokens. Scan ranges use absolute `node:path` paths and are independent of the working directory. Actual compilation has run on macOS. Windows host verification remains pending.
`scripts/shared/__tests__/styles.test.cjs` alternates compilation of normal/PDFE/normal styles to check that scan dependencies do not leak between configurations. Isolating build inputs does not equal acceptance of the complete release artifact or native product.

**current**: `docs:check` requires `design/*.css` to contain only root theme properties and shared keyframes; it prohibits `@apply` and selectors for owned components. `components/ui/` may not contain private CSS files. System dark mode continues to use `:root:not([data-theme]):not(.light)` and does not change manual-theme priority. Unused legacy reset/typography utility selectors have been removed.

**current**: The foundational-structure gate and the CSS rule-identity ratchet below jointly cover the renderer. Existing fixed colors in CSS remain constrained by the original per-file count ratchet.

<a id="css-rule-identity-and-third-party-override-gate"></a>

## CSS Rule Identity and Third-Party Override Gate

**current**: Native browser scrollbars use low-specificity Tailwind descendant rules at the renderer entry point. Markdown overrides size and thumb geometry with Tailwind on the actual Crepe container; it does not mix with unlayered global CSS.
Native scrollbar size uses `--native-scrollbar-size`; ScrollArea continues to use the existing `--scrollbar-size`. These values are not changed to match each other. The thumb uses a background-color utility to avoid the background shorthand resetting background-clip; ordinary areas retain content-box, and Markdown retains padding-box. Both light and dark themes consume the same semantic color token.

**current**: `scripts/ci/css.mjs` is integrated into `docs:check` and the standards tests in `npm test`. It scans all renderer CSS; design is covered by the foundational-structure gate, and other files are constrained by rule identities in `scripts/ci/css.baseline.json`. Vendor-distributed font files are explicitly registered too; directories are not exempted wholesale. The initial inventory came from the development-branch baseline commit recorded in the file, not from the remediated working tree.

Rule identity includes the complete parent selector/@rule context, declaration order, properties and values, and the important flag; comments and formatting between declarations do not affect identity. Historical rules may be preserved unchanged or removed entirely. New files, selector replacements, declaration changes, and duplicated old rules cannot reuse historical allowances. When changing a historical rule, move the related owned UI to Tailwind; unrelated rules may remain, and a whole page need not be cleared at once. Formatting inside selectors may be detected as a change, so do not format unrelated business CSS.

**current**: A top-level `@import 'tailwindcss'` without a rule body (optionally with `source(none)`) and an `@source` in the same file that references scan paths are Tailwind build entry points, not hand-written styles. Other CSS imports, nested/directives with rule bodies, owned selectors, and `@apply` do not qualify. Positive and negative examples are covered by `scripts/ci/__tests__/standards.test.mjs`.

**required**: Register genuinely necessary overrides of third-party internals in the `overrides` array of `scripts/ci/css.exceptions.json`, with path, scope, selector, library, reason, and verification for each. `scope` must be a single class for the integration container; each selector must be a descendant within that container and match exactly. Whole-file and directory wildcards are not accepted. Explain in `reason` why the public theme/API is insufficient, and in `verification` give the real verification steps. New rules must use flat selectors; do not nest owned rules or use `@apply`. Updating library-distributed files is a vendor asset upgrade: review its source and diff separately and update the corresponding inventory. It is not an exception for owned CSS.

```json
{
  "path": "src/web/features/example/vendor.css",
  "scope": ".document-integration",
  "selector": ".document-integration .vendor-generated-text",
  "library": "enter the actual dependency name and version",
  "reason": "provide evidence about the actual internal DOM and why the public API is insufficient",
  "verification": "provide the real editor/document scenario, steps, and screenshot location"
}
```

The example above documents the schema; it does not authorize an exception. The current override list is empty, and existing mixed CSS is historical inventory. Do not change the baseline or broaden scope to make new violations pass; business pages are not migrated on the foundational branch. Historical allowances removed later should be tightened in a separate review. `docs:write` does not modify this inventory and provides no automatic rebuild command.

**gap**: Static checks cannot prove that a class was generated by a third party or automatically establish that the public API is insufficient, or that CSS value types, cascade, and visuals are correct. Check real source and screenshots for these. This gate covers CSS files; CSS-in-JS, dynamically generated class names, and similar cases still require source review and other applicable rules.

<a id="page-defaults-and-new-fixed-values"></a>

## Page Defaults and New Fixed Values

**current**: layout.css retains only the page padding, section/control spacing, and reading width actually consumed by Page compositions.
Unused workbench dimensions, overlays, controls, and shadow aliases were removed to avoid a second source of truth alongside theme.css/components.
See the [page contract](vibe-coding.md) for page-composition rules and the [new visual-value gate](visual-gate.md) for its check scope.
**gap**: Historical CSS/style-gate debt remains unresolved. Passing the new gate does not mean all historical layouts have been unified.

<a id="layering-contract"></a>

## Layering Contract

`design/zindex.css` is the sole owner of renderer layer values. Pages and UI families consume only its `--z-*` tokens; do not write `z-10`, `z-[97]`, `zIndex: 97`, or reuse a layer value from another family.

| Use | Token family | Constraint |
| --- | --- | --- |
| Decoration/hit target in the same local stacking context | `--z-local-*` | Express sibling order only; do not use it to cover a portal or Dialog. |
| Persistent workbench panels, in-session scrolling controls, and in-session confirmation | `--z-surface-panel`, `--z-scroll-control`, `--z-session-confirm` | Use only for sibling panels or feedback within the corresponding surface; do not replace cross-portal layering for Dialog/Popover. |
| Sheet, inline flyout, and Dialog | `--z-sheet-*`, `--z-inline-flyout`, `--z-dialog-*` | Preserve the currently verified order across siblings. Nested dangerous confirmations use `--z-dialog-nested-overlay` / `--z-dialog-nested` above the parent Dialog; components must not promote themselves into a global top layer. |
| Action menu inside a drawer | `--z-sheet-flyout` | Above Sheet content and below the Dialog overlay. Menus reuse the shared portal; forms and confirmation dialogs inside a drawer use DialogPortal / AlertDialogPortal to escape the host stacking context, without raising ordinary workbench menus. |
| Nested dialogs and dropdowns inside a global modal | `--z-modal-nested-*` | Use the existing Dialog composition to preserve the parent window, focus, and dismissal return behavior. Nested dropdowns use `--z-modal-nested-flyout` above nested content; raising only the container could leave its original portal obscured. Ordinary Sheets do not use this layer to escape the modal. |
| Host sticky headers and local state gates | `--z-sticky-header`, `--z-surface-gate` | Keep sticky headers below the resize handle. A surface gate blocks only its own workbench and must stay below global search/Settings surfaces. |
| Cross-portal menus, hints, overlays, notifications, and loading | `--z-dropdown` and subsequent global layers | First confirm opening location, focus, and dismissal semantics, then select a family token. |

**current**: Foundational UI local layers, Sheet, inline overlays, and Dialog consume tokens. Toast, Tooltip, Sheet, and LoadingOverlay layer aliases in theme also point back to `zindex.css`.
**required**: Before adding a layer, determine whether it is local or cross-portal. Only the design owner may add a token, and must document its purpose, relative order, and real interaction verification. `visual.mjs` must resolve each `--z-*` reference in a changed file to an actual definition in `zindex.css`; do not evade bare-value checks with similarly named variables.
**gap**: Historical pages, `styles.css`, and business components still contain bare numeric layers. The new-value gate prevents further additions but does not mean the repository-wide migration is complete.
**advisory**: Migrate current values into compatibility bands that preserve behavior. Tokenization is not a reason to move menus/hover cards into a higher global band.
