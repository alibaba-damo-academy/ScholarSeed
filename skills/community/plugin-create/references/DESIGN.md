# Design the plugin's first view

Start with what the user needs to see, compare and do. Show the result or decision first, with its units and conditions; put supporting evidence near the related item. Use realistic long labels and values before choosing a layout.

| Job | First view |
| --- | --- |
| Scan a result | Short conclusion, key values and evidence locator. Use registered OpenUI text and list primitives when they fit. |
| Compare values | Align the item, earlier value, revised value and source. Use display precision that preserves meaningful differences and their direction. Keep unknown values explicit and wrap long cells without separating a number from its unit. |
| Compare trends | Use a supported chart with a shared scale and clear units. Retain a readable value or evidence path for the decisive result. |
| Make a decision | Show the choice and trade-offs at the point the workflow needs an answer. Use the native decision surface rather than styling a display as a form. |
| Explore dense results | Keep the conversation summary useful on its own. In a supported workbench, place controls beside the affected data and let the host own scrolling and opening the view. |

Use the host's theme and typography. Keep the first view readable at narrow widths; do not add another shell, vertical scrollbar or a redundant heading. For actual interactions, keep focus and edits on failure, distinguish saving from submitting, and show artifacts only after successful creation. Keep the submitted result and evidence readable after confirmation.

Use realistically long labels when checking dense layouts at the available widths. Preserve the words that distinguish entries, along with key values and units. Let labels wrap or move supporting text into details when space is limited. When labels, values and graphics are shown in separate columns, align them to the same row boundaries as content wraps. If labels are shortened, keep the distinguishing text visible and provide the full name in the corresponding detail.

A single Canvas tab in Desktop's docked, side-by-side workspace has **336 CSS px** available to the component at the minimum pane width. The pane is 360 px wide with 12 px of Canvas padding on each side. Use 336 px as a layout and verification target for executable workbench content. At that width, keep each label distinguishable and its key values, ranges, and units fully readable. When columns no longer fit, let labels wrap or move values to a line within the same item. Check the result using realistically long labels and values at 336 px and a typical width.

Use the same checked records for conversation, workbench, copy and exported results. Preserve stable IDs and source locators. See [testing](testing.md) for observable checks.

For a fixed display component, design labels and hierarchy once in `layout.openui`. Bind changing values from the schema; keep source citations and business decisions in the workflow, not in layout expressions. Check a second realistic data set before treating the layout as reusable.
