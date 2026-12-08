<a id="ui-component-guidelines"></a>
# UI Component Guidelines

## Scope / Non-goals

This document covers selection, exports, ownership, addition workflows, and consumption constraints for `components/ui`. It does not maintain component names or export counts; see the dynamic inventory in [`../_generated/components.md`](../_generated/components.md).

Only component selection, business semantics, and consumption boundaries are specified here. Visual details already provided by component defaults are not repeated.

## Source of truth

Vertical `Carousel` instances can set `itemHeight` with a design-token expression.
The slide, viewport, and translation use the same geometry so each advance shows
one complete card. Native and composed `Select` controls share indicator sizes
and trailing insets within each size: 14px for small, 16px for standard and large.

`Tag size="tab"` shares its font, padding, minimum height, and corner radius with
`TabsTrigger`, while retaining tag content and close-button semantics. Use it for
removable chips that must align with secondary tabs; it does not create a tab role.

`components/ui/registry.ts` is the source of truth for intents and family metadata, and `components/ui/index.ts` is the sole consumption entry point. Refer to implementation source for specific props and behavior; `ComponentsPage.tsx` provides the coverage preview.

## Example size notation

The catalogue uses uppercase size grades and dimension-specific pixel mappings from
`components/examples/Sizes.ts`. These are presentation aliases: example code and
production consumers retain their existing component prop values.

| Dimension | Size grades and pixels |
| --- | --- |
| Control height / avatar diameter | XS 20, S 24, M 28, L 32, XL 36, XXL 40 |
| Icon / loading glyph and checkbox box | S 12, M 14, L 16, XL 20, XXL 24, XXXL 32, XXXXL 48 |
| Typography | S 12, M 14, L 16 |
| Skeleton row height | S 16, M 24 |
| Textarea minimum height | S 60, M 120 |
| Dialog preferred width | S 360, M 480, L 640, XL 960 |

Only supported sizes appear; gaps do not renumber the scale. Button `standard`
and Avatar `xl` both appear as XL (36px). Dialog widths remain constrained by the
viewport. Legacy IconButton `mini` (26px) remains API-compatible but is outside
the standard catalogue size choices. Textarea's duplicate 60px aliases and
Select's duplicate 36px aliases each share one choice. Size controls show grade
labels; hover or focus shows only the pixel size (for example, `36px`).

## Current / Required / Gap / Advisory

- **current**: The registry, barrel, preview, and reuse gate now form a component discovery and coverage chain.
- **required**: Before writing a page, MUST search with `npm run ui-find Q="<intent>"` or the `ui-component-reuse` skill. Consumer domains MUST import from the `components/ui` barrel.
- **required**: Do not add native `button/input/select/textarea/table` elements, hand-written SVG icons, or feature-level look-alikes. If a foundational design-system component is genuinely missing, MUST implement it in `components/ui/` and update the barrel, `components/ui/registry.ts`, `components/examples/ComponentsPage.tsx`, and tests. Both registry and preview registration are enforced by the gate.
- **gap**: Existing native controls remain managed by the ratchet. See the generated debt inventory; available budget does not authorize adding more.
- **required**: A single-domain business view belongs in its `features/<domain>/` owner. Cross-domain reusable business components MUST live in `components/business/`; reusable primitives outside the design system MUST live in `components/primitive/`. Business ownership does not justify imitating a design-system component inside a feature, nor moving a business component into the UI layer.

<a id="resizable-independent-dragging"></a>
## Resizable Independent Dragging

The divider handle's hover/focus pill consumes `--bg-gray-default`,
`--divider-default`, and `--icon-outline-default`. While dragging it consumes
`--brand-light-bg-default`, `--brand-light-border`, and
`--brand-text-primary`, including the guide line. These semantic aliases apply
to light, explicit dark, and system dark themes; fixed light palette values must
not be used for the handle surface or drag feedback (user feedback, 2026-11-23).

An explicit `onOffsetChange` on `ResizableHandle` selects independent pixel-offset mode. Even inside a panel group, it does not resize an ancestor panel; the ancestor group's disabled constraint still applies. Without this callback, the handle continues to resize its owning group. Independent mode reuses pointer capture, cancellation cleanup, and arrow-key entry points; consumers maintain the geometry.

An explicit `ResizableHandle.onOffsetChange` selects independent pixel offsets, even inside a panel group. It does not resize the ancestor group and still respects its disabled state. Without that callback, the handle resizes its group. Consumers own geometry; pointer capture, cancellation cleanup and arrow keys remain shared.

<a id="label-and-field-spacing"></a>
## Label and Field Spacing

`Checkbox size="small"` uses a 12px box and proportionally scaled check/mixed
marks. The default `medium` retains the 16px box. Both sizes preserve the shared
keyboard, disabled, controlled-state, and first-line alignment behavior.

Use `form` (the default) for required fields or complex forms, and `display` for simple forms or field-value display.
Prefer `FormField` / `FormLabel` or built-in control labels to reuse default styles and spacing.

`form` labels use the shared 14px regular primary-text tokens; `display` labels use
12px regular tertiary-text tokens. The component examples expose these as Medium
and Small, with an independent required-field control.

## Navigation and Input Examples

Conversation and business detail pages share the top preview layout in `Showcase` and
the stage in `ExampleCard`. A named container query switches at 800px of content
width. The wide layout allocates the remaining space after the 32px gap in a 2:3
ratio, with 280px for the description and 480px for the stage as minimums; the stage
minimum takes priority. Narrow containers stack both regions at full width.
The stage uses 32px padding, a 240px minimum height and the shared 12px radius.
Content determines its height without an aspect ratio or transform scaling, and
components are centered by default. Usage examples and their controls keep their
own layout. Conversation stages use the supplied local `showcase-background.png`
image, centered with cover sizing in both themes. Business stages use the same
theme surface as atomic examples. Only the decorative background is
cropped; the component is never scaled. Code mode removes the brand image from
the entire stage and uses `--bg-gray-default`; preview mode restores the image.
Transparent samples opt into the shared content-sized `Card` surface through
`surfaceComponentExamples`. It stays centered, uses 16px horizontal and 12px
vertical padding, a 12px radius, `--bg-gray-default` (fill-2 in light mode),
and a 1px `--border-default` outline as explicitly requested for these previews.
Opaque components keep their existing surfaces; usage examples are unaffected.
Wide panel samples fill the available stage content width, while compact samples
use content sizing. Centering must not replace a panel's available width with
intrinsic shrink-to-fit sizing, which can collapse nested percentage-based layouts.

`Input`, `PasswordInput`, `SearchBox` and `Textarea` support optional `showCount`
with `maxLength`. The count stays inside the control, reserves editing space, and
remains visible alongside external error messages. Controlled and uncontrolled
values update the count through the same API. Project creation/editing uses this
shared capability instead of separate count overlays.

The data-display examples use seven Badge states (including `info`) and five Tag
tones, with independent size/content or close controls. The Badge composition
shows all seven states in compact cards for text, dot with text, leading icon and
trailing icon. Badge sizes reuse the Tag small/default height, typography and padding.
Badge `appearance="filled"` provides the stronger
filled surfaces from the reference image; the default subtle appearance preserves
existing consumers. `Card` adds `emphasis` and `plain` surfaces while
preserving existing consumers of `bordered`, `elevated`, `flat` and `tinted`.
Example shadows are off by default. Removing Page, Attachments and Markdown from
the atomic directory does not remove their public APIs or conversation examples.

The table examples share `LibraryGridHeader` and `LibraryGridRow` with the actual
literature list. Selection, nested attachments, fixed-column scrolling and
pagination operate on isolated scientific Mock records. Chart examples reuse the
conversation chart samples and palette. Vertical dividers in the typography
examples are four pixels shorter than the inherited font size. Independent
resize handles update visible pane geometry, with pointer and keyboard support.

`Breadcrumb size="small"` preserves its existing default. `large` uses the settings
header's subhead typography. `TabsList appearance` supports `standard` (default),
`lightweight` (neutral reading controls), and `navigation` (underlined categories).
The examples independently switch between text, icons, and icons with text.
`Toggle variant="normal"` uses a neutral selected surface; `tab` uses the research
category chip surface with spaced items. Primary items use a white outlined surface
when unselected and the brand fill when selected, matching scheduled-task weekdays.
The Toggle examples classify Primary, Normal and Tab, with shared single/multiple
selection and Small/Large controls. Document navigation examples use the workbench's Plus action,
closable tabs and an overflow menu, with default and multiple-tab configurations.

Dropdown and context-menu examples follow shadcn's documented example categories
while retaining the local components and themes. Dropdown panels start open inside
an isolated preview document. Actions operate on Mock materials. The Command
example uses the shared project-search panel surface and explicitly enables
outside-pointer dismissal without changing Dialog's default. Both Command cards
occupy a full row, the trigger sizes to its content, and the modal portals outside
the preview card so opening it cannot change the card or trigger height.

The PDFE atomic directory marks NavigationMenu, Menubar and InputOTP as under
construction because the audited renderer has no product consumer for those
families outside UI implementations, examples and test fixtures. A runnable
example alone does not count as a product integration.

<a id="alert-icons-dismissal-and-session-notices"></a>
## Alert Icons, Dismissal, and Persistent Session Notices

For persistent in-session notices, choose `layout="stacked"`. Use `warning` for recoverable or non-blocking issues and `error` for blocking errors.
Business logic determines whether dismissal is allowed, the recovery action, and submission state; the shared component handles presentation.
Use `actionLayout="responsive"` to place actions below the notice text at the same container breakpoint as `ConfirmationCard`. In narrow cards, each action occupies its own row. Pass multiple actions as sibling elements or as a fragment.

<a id="link-semantics"></a>
## Link Semantics

`Link` is exported from `components/ui`. It requires `href`, accepts optional `icon` / `disabled` and native anchor attributes, and supports refs and standard events. By default it uses the theme link color and its hover, pressed, and disabled states; it has no underline and retains keyboard focus styling. Long URLs may wrap.

Links that open a new window preserve other caller-provided `rel` values, add `noopener noreferrer`, and remove conflicting `opener`. The disabled state removes `href`, removes the link from the Tab order, and prevents activation by the primary or auxiliary mouse buttons. The component does not interpret or rewrite URLs and does not call Desktop capabilities; business callers such as messaging still provide the system-browser policy.

Registration, preview, and render regressions are in place. Light/dark themes and keyboard focus were inspected in the real component preview, as was a real macOS messaging-consumer screenshot. Native Windows acceptance was not performed in this round.

<a id="file-confirmation-and-recovery"></a>
## File Confirmation and Recovery

E09 file-read failures, E10 insufficient save permissions, and E11 native file approvals use custom content composed within `ConfirmationCard`. They retain the shared white shell, two right-side actions, and warning icon; do not redraw the old HTML's red authorization skin or gray file-notice strip. Recovery requests for E09/E10 and native decisions for E11 are still provided by the business owner; the component does not grant permissions or recreate requests. E11 `details` show the native path, actual change type, and scope of this change. `multiline` allows long paths and wrapped patches; scrolling the details area does not move the top actions. Ordinary command approvals do not infer file authorization scope from command strings.

Command approvals reuse the custom confirmation card's compact configuration and orange triangular warning icon. The title, pause explanation, and details field all use the component's default single-line truncation and overflow hint; do not enable `multiline` or add forced-wrapping styles. “命令详情” (“Command details”) directly displays the native command without a collapse control; when it overflows, use the shared hint to view the full content. Show a path only when the request includes a structured path; do not parse shell text to create a file-access promise. Allow-once, deny, and other native authorization options follow the original request decision.

<a id="alert-neutral-results"></a>
## Alert Neutral Results

`Alert`'s `tone="neutral"` is for empty results that do not indicate an error, and retains the information icon and `status` semantics. The background, border, text, and icon respectively use the existing neutral surface, border, and text tokens, following the theme. Other tones retain their existing semantics; do not map a neutral state to warning or error.

The answer-empty state reuses this variant and the existing action slot. Consumers must not redeclare a CSS custom property with the same name and compete with the info tone in the cascade. The registry and preview cover neutral; actual regressions must still check computed styles and real consumers. A passing preview does not prove acceptance across all product themes or native platforms.

<a id="navigation-tab-separator-spacing"></a>
## Navigation Tab Separator Spacing

**required**: Keep equal spacing between the `NavigationTabs` hover background and the separators on both sides, defined by design's
`--navigation-tab-separator-gap`. Account for line width and transparent borders when positioning tab slots and separators.
Do not compensate by changing the tabs' internal padding. This is based on the user's screenshot and the spacing confirmed in this round, and does not constitute new MasterGo evidence.

**required (latest user interaction adjustment)**: Document tabs adapt to their name length by default, retain the existing maximum width and long-title truncation, and keep the right-side close button visible with space reserved for it.
When space is insufficient, tabs shrink to fit the container. In the compact state, only the active tab shows a close button, while retaining at least the icon. On an extremely narrow active tab, the close button replaces the icon hit area; the full title remains available through a hint and the tab list. Tighten the active tab's left and right padding by 4px each without changing its allocated width. Keep displaying the title until the tab reaches its minimum icon width; on narrower active tabs, give title space priority over the icon. Text before the close button fades naturally through a gradient mask that follows the tab surface and theme. Preserve the unsaved marker; closing must not trigger selection or dragging.
When activating a clipped tab, the horizontal scroll range includes the complete curved borders on both sides and reserves border space at the end. Under reduced-motion preference, scroll directly to the tab.

**current**: Pressing a tab with the primary mouse button activates it immediately; the subsequent `click` does not activate it again. Native dragging must not lose this selection even if it suppresses `click`. Activate the source tab before dragging; sorting and placement across split panes continue to use native dragging.
Touch, keyboard, and assistive technology retain their respective click or key activation paths. The close button and auxiliary mouse buttons do not trigger primary-button press activation.

`onOverflowChange` reports when even the icon cannot fit. The host may place `NavigationTabsMenu` in its own toolbar slot; when no callback is provided, the component displays the entry point. The workbench places it to the left of the fullscreen button. Its list uses the existing order, icons, and actual activation behavior of all visible tabs; it does not create separate tab state. The same entry point aggregates split-pane overflow.
Align the curved selected state's visual spacing with the tab body's side and the adjacent hover background; do not add spacing based on the bounding box of the bottom-extending rounded corners. The underline appearance does not use this curve compensation. The hidden measurement slot uses the compensated spacing but does not publish a selected state, so it cannot interfere with real-tab scroll positioning. Verify the visual result with an actual hover screenshot.

**required**: When tabs overflow, the entire row, including the gaps between tabs, is part of the horizontal scrolling interaction area and must not swallow input as a native-window drag region. Both the mouse wheel and trackpad can scroll it. Blank areas without overflow retain window-drag semantics; tab clicking, closing, context menus, and document dragging do not change because of scrolling.

<a id="dialog-header"></a>
## Dialog Header

`DialogContent` can use `headerLayout="aligned"` to select a header matching the detail dialog: it reuses the subhead font size, regular weight, md control height, and existing padding tokens so a single-line title and close button share a horizontal centerline, with safe spacing for the close action. This option does not change default dialogs or dangerous-action confirmations. Long titles may wrap; form content and dismissal/focus behavior retain their original semantics.

<a id="tooltip-boundary-positioning"></a>
## Tooltip Boundary Positioning

Caller width utilities on Tooltip replace its default content width. EllipsisText
uses the resulting constrained width to detect actual overflow: fitting text has
no tooltip, while truncated text ends in an ellipsis and exposes its full content
on hover. The component examples compare short and long text within the same
fixed width and retain the full-text tooltip only while overflow exists.

`consumeEscape` defaults to `true`, preserving tooltip-first dismissal. A persistent tool's hint may explicitly set it to `false`: dismiss the hint without consuming Escape, allowing the host to cancel the operation according to its own input and overlay boundaries. This does not change the dismissal priority of Popover, Menu, or Dialog.

`consumeEscape` defaults to `true`, preserving tooltip-first dismissal. A continuous tool may set it to `false` to dismiss the hint without consuming Escape, leaving cancellation and editable/overlay boundaries to the host. Popover, Menu and Dialog priorities remain unchanged.

**current**: Tooltip content is mounted in a Portal under body by default, positioned in the direction specified by the caller and constrained to the viewport to avoid panel clipping. Explicit `portalled={false}` retains inline mode; Portal content styles are passed through `contentClassName`, without relying on trigger descendant selectors. Escape closes only a tooltip whose current trigger or content is hovered or focused, and does not consume dismissal events for other overlays.

**gap**: Component regressions for viewport boundaries and clipping containers do not replace real Desktop acceptance of each panel's final version.

## Ownership / Dependency

The restricted OpenUI Lang composition for conversations is registered in `packages/ui/library.tsx` and reuses upstream official components, Renderer, and CSS; the theme is mapped only in Desktop's `design/conversation.ts`. Charts and tables are framed by the host through `ConversationChartContext` and `ConversationTableContext`; the table reuses the shared `Tabulation` frame instead of the upstream nowrap table. It is a reuse entry point for declarative conversations, not an exemption allowing business pages to copy native controls. Creating equivalent foundational components or placing executable code in the host remains prohibited.
Domain views remain with their existing owners and provide references and artifacts through session/turn-bound ports; ordinary pages continue to consume `components/ui`. Referencing official resources does not change executable-plugin sandboxing or native permission gates.

The dependency direction is `feature/shell/business → components/ui → design`; UI MAY depend on primitives without business semantics. UI MUST NOT depend on app, shell, feature, business, API, or store.

<a id="reference-detail-trigger-area"></a>
## Reference Detail Trigger Area

**current**: In the outer `HoverCard`, the primitive `ReferenceAttachment`'s `previewTrigger` makes the entire reference card the hover trigger for details, uses a pointer cursor, and allows the count button to receive keyboard focus.
The icon and source row share the hover details; removal remains the caller's responsibility, and the source row no longer has a native title hint. Annotation summaries, text selections, and PDF annotation drafts use the same trigger implementation; the two-line detail reference in `SentReferenceAttachment` uses it as well.
The popup aligns to the left of the reference card with an 8px gap. `HoverCardTrigger.positionAnchorRef` provides a separate positioning anchor, and `sideOffset` configures the gap. The shared overlay continues to follow scrolling and size changes and remain within viewport boundaries.
Open, edit, and remove actions in the details remain the responsibility of each business owner; reference data and authorization are unchanged.

**required**: The sole scroll container for long annotation details is constrained by both the design maximum and `--floating-available-height`, published by shared overlay geometry. An explicit side does not flip, and viewport clamping must not obscure reference-card actions.
This variable is measured against the current anchor and viewport, with the overlay's own vertical padding and border deducted; it represents the content-area budget and is not a new fixed visual token. Without an overlay context, retain the design maximum and do not add a second scroll container.

<a id="native-control-reuse-ratchet"></a>
## Native Control Reuse Ratchet

**current**: `scripts/ci/reuse.policy.json` defines scan roots, extensions, prohibited tags, and exact exemptions. `scripts/ci/reuse.mjs` compares each file with `scripts/ci/reuse.baseline.json`; files not listed have a budget of zero.
`scripts/ci/__tests__/reuse.test.mjs` checks newly added debt, baselines not tightened after debt reduction, and stale file entries. It is wired into the deterministic gate through `pnpm ops ci test --scope desktop`. The inventory is generated from source; do not manually copy counts into this document.

**required**: Per-file counts may only decrease. Do not broaden the policy or increase budgets to pass; do not hand-edit the baseline to turn the gate green or move page code into an exempt directory to evade checks.
After debt actually decreases, tighten the baseline with the existing tool only in a separate, explicitly reviewed change; the tool's write prompt does not constitute authorization for that change. A green ratchet proves only its actual scan scope and does not replace acceptance of component behavior, themes, keyboard use, or real Desktop consumer flows.

<a id="resizable-disabled-boundary"></a>
## Resizable Disabled Boundary

`ResizableHandle` can receive horizontal pixel movement, measured from the current press position, through `onOffsetChange` when outside a panel group; consumers constrain the edge and width. `onResizeStart` / `onResizeEnd` provide size snapshots and a cleanup point.
Independent mode supports left/right arrow keys and retains pointer capture, blur, and cancellation cleanup; it does not move business panels itself. `appearance="invisible"` provides only a hit area and resize cursor, rendering no divider, background, or grip; use it on the edge of a floating surface.

`ResizablePanelGroup.disabled` only prevents resizing panels; it does not disable business controls inside a panel.
The group marks this state with `data-resize-disabled`. Do not set `aria-disabled` on an ancestor where it would be inherited by all descendants; the drag handle retains its own `aria-disabled`, keyboard focus, and interaction guard.
Real navigation regressions must show both that dragging is disabled when archive is closed and that task and project entry points remain operable.

<a id="resizable-swap-contract"></a>
## Resizable Swap Contract

- **current**: For a two-panel `ResizablePanel`, `reversed` controls both horizontal order and drag-offset direction. `leftPanel` / `rightPanel` and their widths continue to refer to logical panels; they are not renamed or reset based on screen position. This property does not affect the vertical mobile layout.
- **required**: Consumers MUST pass `reversed` when swapping two panels; they MUST NOT flip only the visual order with `flex-row-reverse`. The divider always follows the pointer within the boundary; width constraints and write-back at drag end still belong to the original logical panel.
- **required**: For a horizontal two-panel layout with no explicit right-panel width, the right panel fills the remaining space beyond the left panel's actual constrained width and the divider using flex; do not subtract from an unconstrained requested width. Explicit right-panel widths and the vertical mobile layout retain their respective existing size contracts.

<a id="scrollarea-height-contract"></a>
## ScrollArea Height Contract

`ScrollAreaScrollbar` reuses the overlay track, thumb, dragging and keyboard behavior
for an existing viewport. Pass `viewport`, `orientation`, and an optional `container`
when the track is mounted outside that viewport; the container owns track length,
while scroll position and page movement remain bound to the viewport. The caller
hides the native scrollbar and provides a labeled viewport with a stable ID.

Horizontal edge gradients default to the theme-aware page surface (`--bg-gray-default`). Hosts on a different surface override `--scroll-area-horizontal-fade`, as the Composer does. Both edges retain overflow-based visibility; fixed light palette fills must not be used as the theme fallback.

`verticalControls={{ previous, next }}` adds top/bottom arrow buttons only where content
remains in that direction. Buttons scroll one viewport height and respect reduced motion;
labels are supplied by the consumer. Task overview uses these controls for overflowing content.
Set `verticalControls.variant="image"` to reuse the 24px image-attachment arrow
surface, border, and shadow. The default retains the compact controls.
Task overview uses the `disclosure` variant for execution-disclosure sizing and a
visible surface over the cards. Its overlay scrollbar is inset from both ends.

**current**: The optional `overlay` mode hides the native scrollbar and draws an absolutely positioned scrollbar at the viewport edge without taking content width. It retains native wheel and trackpad scrolling and supports dragging, track clicks, arrow keys, PageUp/PageDown, and Home/End.
ResizeObserver synchronizes size and content changes; the default mode retains the native scrollbar. Callers provide an accessible name for the viewport.
The overlay viewport's content wrapper uses a grid with minimum full height: direct children can stretch to fill a short-content viewport, while long lists grow naturally. Avoid relying only on nested `min-height: 100%` to propagate height, which can make loading or empty states jump to the top.

**current**: By default, the viewport inherits the root node's `max-height` and `min-height`. When callers explicitly pass `max-h-*` or `min-h-*`, only the corresponding default group is replaced; this does not depend on Tailwind output order.
Responsive or state variants retain the unconditional defaults.

**required**: In a flex dialog with a fixed header and footer, the root node owns the maximum height, shrinking, and clipping; the viewport scrolls in the remaining space through `flex-1 min-h-0`. The list height limit consumes `--dialog-list-max-height`; `max-height` alone does not ensure that the viewport shrinks with the root.
Do not change ScrollArea's global layout or clipping defaults, to preserve compatibility with ordinary content flow and horizontal scrolling.

`shadow="auto"` uses the viewport, content size, and scroll position to show a gradient only on sides where content remains above or below. It fades at the boundary and switches immediately when reduced motion is preferred. The gradient uses semantic surface colors: white in light mode and the overlay surface in dark mode. The mask does not receive pointer events. `shadow=true` retains the existing two-sided mask semantics.

<a id="examples-and-counterexamples"></a>
## Examples and anti-patterns

```tsx
// Good example
import { Button, ToggleGroup } from '../../components/ui'
// Bad example: deep imports and hand-rolled controls
import { Button } from '../../components/ui/Button'
const Save = () => <button>Save</button>
```

## Enforced by

`reuse.test.mjs` covers native controls and registry/preview coverage; `standards.test.mjs` covers barrel imports and reverse dependencies.

## Update triggers

Update when a component family, barrel, registry field, reuse strategy, ownership, or component maturity changes.

### Activity navigation collapse

The activity rail reuses `resizableHandleClassName` through the UI barrel for its boundary
toggle. The toggle uses the divider's pill geometry and semantic surface, outline, and
foreground colors, replacing the grip dots with a solid directional triangle colored
with `--icon-outline-default`. Its centering area includes an immediately preceding
workbench header so the toggle aligns with the adjacent full-height divider. It appears on
boundary hover or keyboard focus. The shell owns the collapsed state in window session
storage: navigation and renderer reloads retain the latest choice, while a full client
restart defaults to the expanded rail. Collapsed entries retain their accessible names,
tooltips, and selected state.
The triangle uses the 8px rail-toggle icon token, centered inside the unchanged handle.
The shared Tooltip announces the next action: shrink navigation or expand navigation.
Rail width, item geometry, label height/opacity, and triangle rotation transition together
using the standard motion duration and easing. Labels remain mounted during the transition
and become hidden from assistive technology when collapsed. Reduced-motion preferences
disable these transitions, and an interrupted transition can reverse from its current frame.
The labeled and icon-only widths consume the rail tokens in `design/layout.css`.
This interaction follows the user-provided reference screenshots of 2026-11-23; dark mode
uses the existing divider theme semantics rather than a separate supplied design.

## Stop condition

Once an existing family is identified, read its implementation and types directly. If no match exists, stop at the owner determination; do not first write a replacement inside a feature.

## Feedback and Overlay Presentation

Execution-record specimens use the real `Stream` transcript projection. Terminal
command permissions are hidden in production history, so the authorization
sample includes the subsequent tool result, or an expiry notice without tool
execution. Confirmed clarification answers use the production read-only replay;
cancelled and expired questions retain their corresponding terminal states.
Record specimens omit the unrelated composer and grow with expanded content.
Public link examples and web-search results use verified destinations from
`components/examples/Sources.ts`, with matching publication titles for results.

Avatar sizes XS/S/M/L/XL/XXL map to 20/24/28/32/36/40px and share a 1px
`border-default` outline. The example size controls show the size name; their
hover/focus hints show the pixel value. The bundled portrait sample comes from
[Joseph Gonzalez's portrait](https://unsplash.com/photos/man-wearing-white-v-neck-shirt-iFgRcqHznqg)
under the [Unsplash License](https://unsplash.com/license), which permits free
commercial use, modification and redistribution. The original page explicitly
labels the image free to download and use. The locally bundled `portrait.jpg`
is a 96×96 grayscale face crop of `photo-1507003211169-0a1dd7228f2d`; preview
does not depend on third-party image requests. The photograph is a sample identity
and does not represent a product user or endorsement.

Progress tracks use `other-overlay-2`. Indeterminate rings animate unless reduced
motion is requested, and progress percentages use ordinary tertiary text.
Titleless Alert icons align with the first description line. Dialog descriptions
use regular weight. Toast uses a compact close control aligned to the first
title line, a 12px status icon, and a 4px icon-to-text gap.

Horizontal Popovers constrain their width to the available side of the anchor;
they may use the opposite horizontal side when the requested side cannot fit.
The arrow follows the resulting placement. Examples isolate overlays in compact,
transparent documents so they stay within their own specimen without clipping
other examples. Production Popovers retain their normal portal and focus scope.

`TabsTrigger.hint` provides shared hover/focus help without changing tab discovery
or keyboard selection. Example categories with a single option omit the
nonfunctional tab bar, and examples without configuration put Reset in the header.

`OnboardingDialog` demonstrates welcome and feature layouts, optional visuals,
and consumer-controlled steps. It is currently a catalog component; existing
business onboarding still composes Dialog with its own navigation, spotlight and
project-creation policies. Its catalog presence does not establish product integration.
Conversation loading examples directly reuse the message stream's `Working`
component, including its animated image, copy, dimensions and spacing.
LoadingOverlay is a Loading composition rather than a separate atomic directory item.

<a id="mastergo-component-alignment-entry-point"></a>
## MasterGo Component Alignment Entry Point

**required**: Read the [public design contract](foundations.md) to confirm the specific page, state, and real integration, then search registry intents and read component props. A `ui-component` name in a design file is not this project's component API. Menus, empty states, and model settings with the same name may represent different states; verify by layer ID.

**gap**: This source analysis found that Input has no generic leading-icon prop and that Checkbox's string label and button body cannot directly contain a policy link. These are candidate capability limitations; they do not authorize hand-writing replacement components in a feature. The component size name L-36 is not equivalent to the existing `size=lg`.

**advisory**: For repeated menus, project cards, trees, tables, and editor toolbars, prefer compositions of existing families or business owners. List supporting assets and their states separately in the [design entry point](mastergo.md); do not copy the full component inventory into page documentation.

<a id="form-size-compatibility"></a>
## Form Size Compatibility

`SelectTrigger variant="toolbar"` reuses the outline Button background and border states for selectors placed beside toolbar buttons. The project-file category selector uses this variant beside the literature group filter. The default form variant remains unchanged; the language selector in ComponentsPage demonstrates the toolbar variant.

**current**: Composed `SelectContent` is left-aligned by default; `align="end"` aligns it with the trigger's right edge. The overlay's width and horizontal position are constrained to the viewport. The Markdown view-mode selector uses right alignment without changing the mode value or keyboard selection behavior.

Cancel actions default to `outline`: `DialogClose` and `AlertDialogCancel` retain a neutral surface instead of using the brand-light `secondary`. When Input has `required` and a label, it also displays the required-field asterisk.
Selected Select items have no persistent background. Selected and unselected items share the `--bg-gray-default-transparent` background on hover and keyboard focus; the selection indicator remains visible independently of those interaction states.

**current**: Button, Input (including PasswordInput), and Select support `size="standard"`, with a height of 36px and a label line height of 20px. The design basis is the current HTTP properties of file 203335358980331, nodes 25:36281/25:36288/25:36297. Button sizes `md/sm/xs` correspond to design sizes M/S/XS: heights 32/28/24px, body text 14/14/12px, and icons 16/14/12px. Select's existing md size was already 36px; md on the other form controls remains 32px. The composed Select Trigger inherits its size from the root.

**required**: Select the size tier for the specific design; do not mechanically interpret the design's L-36 as code `lg`. See the [ledger](../work/plan/infrastructure.md) for runtime verification status.

Evidence, implementation, and runtime status for the 19 foundational component families in this round are in the [design alignment matrix](alignment.md). Do not infer that pending items are complete just because assets are registered.

<a id="iconbutton-geometry-and-states"></a>
## IconButton Geometry and States

**required (user-confirmed, 2026-11-10)**: Disabled and loading `danger` / `destructive` variants of `Button` continue to use the `--static-white` foreground and retain the existing disabled danger background. Generic disabled text colors must not override danger buttons; other variants retain their existing disabled rules.

**Required (user-confirmed, 2026-11-10)**: Disabled and loading `danger` / `destructive` buttons retain the `--static-white` foreground and their existing disabled danger background. Generic disabled text colors must not override these variants; other variants keep their existing disabled styling.

IconButton supports the mini/xs/sm/md/lg API, with actual square side lengths of 26/24/28/32/40px and icon sizes of 12/12/14/16/16px. mini corresponds to the user's supplemental Tertiary/Mini screenshot (12px icon, 7px padding on each side). Do not add text Button padding on top of these sizes. Explicitly override the icon font's unlayered vendor default size and retain normal weight so it does not inherit the text button's weight and thicken the strokes. md/sm/xs match the M/S/XS button contract at content-action node 5:027657; the 40px ghost still corresponds to node 5:81200. Use an 8px radius. In light mode, hover/selected use surface-hover/active (#F4F1EB/#EAE6DD); derive dark mode from the same semantics. Loading replaces the icon instead of squeezing in two pieces of content at once.


<a id="emptystate-panel-variant"></a>
## EmptyState Panel Variant

`EmptyState variant="panel"` uses a rounded-square icon background, primary-color title, and secondary-color description, and suits empty states in file and other panels.
Callers provide the icon, title, and description; styling reuses component defaults.
This is based on the user's “Open File” screenshot provided on 2026-10-26. The attached MasterGo node currently returns “暂无技能 / 系统预置” (“No skills / Built-in”) and is not the source of exact properties for that screenshot. Dark mode is derived from existing theme semantics; do not claim that a corresponding dark-mode design exists.

<a id="copybutton-feedback"></a>
## CopyButton Feedback

CopyButton's `copiedIcon` applies in both text and `iconOnly` modes; consumers can use `feedbackDuration` to configure how long success/failure feedback remains visible. Replace the icon with the success icon only after an actual successful copy; on failure or reset, return to the original icon, preserving the existing hit area and accessible feedback.

<a id="card-composition-by-design"></a>
## Card Composition by Design

**current**: Card's default 8px radius remains for compatibility. The existing API can express the container geometry of 25:58306: use `padding="md"` with `className="grid gap-[var(--space-3)] [--card-radius:var(--radius-6)]"`, which yields 16px padding, 12px gap, and a 12px radius. ComponentsPage's “Design Container” provides a copyable example; light and dark checks at 480px showed no horizontal overflow.

**required**: 430×148 is the size of a project-card composition, not the default size for every Card; determine width and height from the page layout. Override only Card's existing custom property locally; do not add CSS selectors or duplicate card components. Whether business interactions and hover apply depends on the specific design role.
