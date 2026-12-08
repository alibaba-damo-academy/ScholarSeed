<a id="component-catalog-and-reuse-guide"></a>

# Component Catalog and Reuse Guide

## Scope / Non-goals

For backend engineers contributing to Desktop pages: find components by intent, inspect their behavior, check their interfaces, and then connect business data. This guide covers existing UI, primitive, and business assets. It does not treat every export as a standalone component or claim that every preview has passed real product acceptance.

## Source of truth

- **[Full component catalog](../_generated/components.md)**: generated from the UI registry and actual business/primitive exports; includes purpose, constraints, source, and direct dependencies.
- [Unified import barrel](../../src/web/components/ui/index.ts): available UI exports and their implementation files.
- [Runnable example source](../../src/web/components/examples/ComponentsPage.tsx): component compositions, props, and state examples.
- [Token list](../_generated/tokens.md): theme, typography, spacing, and layer variables.

## Current / Required / Gap / Advisory

- **current**: `pnpm ops ci check docs desktop --write` generates the catalog; `pnpm ops ci check docs desktop` checks it against source.
- **required**: Find the asset first, then inspect its actual props. Import UI through the `components/ui` barrel and use Tailwind CSS for page layout; see [styling rules](foundations.md) for details.
- **gap**: Business modules may depend on StoreProvider, accounts, projects, sessions, and backend APIs. Listed dependencies represent direct source edges only and do not prove that the full runtime is ready. Some complex UI is still preview-grade; see [interaction rules](interaction.md).
- **advisory**: Prefer composing existing capabilities. When something is missing, add a general variant to its owning component instead of copying a page-specific version.

## Ownership / Dependency

| Layer                  | How to reuse it                                                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `components/ui`        | Choose buttons, inputs, tables, menus, and feedback by intent; drive them with props and do not connect business APIs.                                         |
| `components/primitive` | Mechanisms such as Markdown, attachments, and floating surfaces; read the source to confirm runtime and input assumptions.                                     |
| `components/business`  | Complete business areas such as accounts, sessions, projects, and skills; compose them through existing consumers instead of treating them as context-free UI. |
| `features` / `shell`   | Connect APIs and state and compose pages; keep business data and actions with their respective owners.                                                         |

These are React renderer assets. The Python backend provides data through APIs; reuse these assets in the renderer when building interfaces.

<a id="from-requirements-to-a-running-page"></a>

## From Requirements to a Running Page

1. Search the catalog by intent, such as “form,” “search selection,” or “details drawer.” You can also run `npm run ui-find Q="表单"` from the repository root.
2. Start the preview with `pnpm ops dev browser` and open [component examples](http://localhost:5173/?dev=components). Find examples in the left component menu, switch light/dark themes at the top, and use “View code” on the right to see how components are composed.
3. Follow the unified barrel to the implementation and check required props, event parameters, controlled state, and Providers. For business examples that require a real Serve, start `.venv/bin/scholarseed-serve`; a configuration or login prompt does not mean the component API is missing.
4. Calculate the relative import path from your page directory and connect real data plus pending/error states. Use `rg` to find existing uses of the same component.
5. Open the actual page and verify light/dark themes, long text, empty data, failures, keyboard use, and narrow windows. A component showcase does not replace business-flow acceptance.

Selection tips: use Select for choosing form values and DropdownMenu for actions; Tooltip for short explanations and Popover for interactive floating surfaces; Alert for persistent notices and Toast for transient feedback; Sheet for a details side panel and AlertDialog to confirm dangerous actions. Refer to the catalog for the full set of choices and constraints.

### Component detail layout

The PDFE design-system categories share the detail presentation in
`components/examples/Showcase.tsx` and `Example.tsx`. Keep the component's own
appearance and props intact: the example host owns titles, descriptions, controls,
preview/code switching, and copying.

- Introduce the component with its Chinese/English name, concise purpose, and an
  interactive representative preview in the right column, including complex components.
  Stack these columns only when the available width is narrow. Follow it with unnumbered usage examples; add useful
  compositions only when they illustrate a distinct task.
- Show meaningful variants in separate cards. Size and supported states belong
  in shared compact controls with a reset action. Use left-aligned underline tabs
  for genuine categories, rather than adding a card for each size/state pair.
- Describe each component as its name, example categories and child examples,
  configuration names and values, then composition categories and their examples.
  Preserve existing categories when adding coverage. A dimension represented by
  its own category must not also appear as a duplicate configuration control.
  Conversation examples reuse the actual message bubble, revision editor and
  attachment components; example hosts do not recreate their appearance.
- File artifacts include image artifacts and distinguish file types from counts.
  Citation sources and markers include compositions showing their placement in a response.
  Permission risk and lifecycle are separate categories; details and selectable content
  are configuration values. Clarification questions distinguish single choice, multiple
  choice and free text, with lifecycle configuration and an interactive full-flow composition.
  Research mocks use distinct titles, excerpts and materials rather than repeated filler.
- Without configuration controls, align reset with the usage heading, including
  categories whose only content is example cards. With state switches or other
  configuration controls, keep reset in the controls row.
  Text-message categories without configuration controls keep reset at the usage heading:
  regular messages show short then long previews in separate full-width rows,
  while message editing is a separate category using the real revision editor.
  Both basic previews and usage cards expose one code-copy action, without a duplicate reference-copy action.
- Use two columns when space permits and a single column in narrow containers.
  Conversation, atomic and business directories share a 180px menu. Menu and page
  scrollbars sit at their regions' right edges; content padding belongs inside
  the scrolling viewports rather than outside their scrollbar tracks.
  The directory search field stays with its fixed header; only component entries scroll.
  Cards in the same row stretch to equal height; their preview backgrounds reach
  the same bottom edge. Content-heavy samples can explicitly use `fullWidth` to
  occupy a full row with natural height, such as multiple-image, multiple-file
  and mixed-reference compositions. Component-wide metadata must not force all
  usage cards to span both columns.
- Preview/code switching preserves the preview canvas height. Code scrolls inside
  that canvas; switching mode must not resize the card or adjacent examples.
- Keep each card's title and 28px preview/code controls vertically centered in one
  row. Put its description on an independent full-width row, with a 12px visual
  text gap, single-line ellipsis, and an overflow tooltip for the complete text.
- Preview, displayed code, copied code, and PDFE scene references must identify
  the same example and selected public props. Examples that import a local sample
  helper must export that helper with its real dependencies; do not invent APIs.
- Use the existing UI components and semantic tokens for light/dark themes.
  Preserve every catalog entry and its existing interactive behavior.

<a id="examples-and-counterexamples"></a>

## Examples and anti-patterns

The paths below apply to pages under `features/<domain>/`; adjust them for other directory depths. Business owners provide the example props; do not invent APIs:

```tsx
import { Button, Card, Input } from '../../components/ui'

interface NameEditorProps {
  name: string
  saving: boolean
  onNameChange: (value: string) => void
  onSave: () => void
}

export function NameEditor({ name, saving, onNameChange, onSave }: NameEditorProps) {
  return (
    <Card className="grid gap-[var(--space-4)]">
      <Input label="Name" value={name} onChange={(event) => onNameChange(event.target.value)} />
      <Button loading={saving} disabled={!name.trim()} onClick={onSave}>
        Save
      </Button>
    </Card>
  )
}
```

Counterexamples: copying native button/input elements and writing custom CSS; deep-importing an internal UI file; placing AccountPanel in a new page without its required context; or guessing props from an asset name.

## Enforced by

`pnpm ops ci check docs desktop` and `scripts/ci/__tests__/standards.test.mjs` check catalog generation consistency. `scripts/ci/__tests__/reuse.test.mjs` checks the UI barrel, intents, and preview coverage. `pnpm ops ci check types desktop` checks consumer APIs; verify real pages according to the [testing rules](../quality/testing.md).

## Update triggers

After adding or removing exports or changing UI intents/usage constraints, run `pnpm ops ci check docs desktop --write` and include the generated catalog changes. When business purpose or runtime requirements change, update the relevant examples in this guide too. Do not edit generated tables by hand.

The generated catalog's English descriptions are maintained in `scripts/ci/ui-registry-en.json`; Chinese search keywords remain in `registry.ts`. After changing the first four `intents`, `use`, or `avoid` entries in the registry, review and update the corresponding English translation. Set `sourceHash` to the SHA-256 digest, in UTF-8, of `JSON.stringify([entry.intents.slice(0, 4), entry.use, entry.avoid])`.

## Stop condition

Start page development once you have found a suitable component, confirmed its props and dependencies, and inspected its states in the examples. If a capability is missing, extend the owning component; do not replace source registration with a new list.

<a id="ai-development-entry-point"></a>

## AI Development Entry Point

The component reuse contract is defined by [components](components.md) and the actual registry. The public search tool is `apps/desktop/scripts/ci/find.mjs`; it does not depend on an internal development Skill.
Project development Skills follow the [repository discovery boundary](../../../../docs/architecture/skills.md#development-workflow-boundary).
Desktop documentation and reuse gates continue to check actual source and derived assets. Business pages are improved incrementally only within the scope of each development task.
