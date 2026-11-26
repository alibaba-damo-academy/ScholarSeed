# Filter and select all papers in Literature Center

**LIT-FILTER-SELECT-01 · Proposed baseline.** Product review is pending. The unified runner has no registered scenario for this draft.

## User outcome and decisions

Open Literature Center and view **All** under **My literature**. Start with no papers selected, apply a filter and select all. The proposed invariant is that every selected paper belongs to the filtered set. Product must confirm the scope of “all”: matching rows in the current viewport or all matches across API pages. Also confirm whether changing the filter clears the previous selection before adding a separate case with preselected items. This example starts clean to keep those decisions independent.

The [list implementation](../../../apps/desktop/src/renderer/src/features/literature/LiteratureList.tsx) passes the current items' IDs to the selection action. This documents observed implementation intent. The product decision determines the expected set. The [functional evaluation index](../README.md) lists adopted scenarios separately.

## Reproducible input and expected sets

Use an isolated set of papers in Literature Center with stable fixture keys. Let N be the verified first-page capacity, with more rows than fit in the viewport. Prepare N+1 matching papers labeled A001 through A(N+1), all tagged Pilot, and two controls B001 and B002 tagged Other. Give each a distinct sortable title. Record the key-to-product-ID mapping at insertion, the viewport, sort order, page size and expected membership. Capture the visible IDs immediately before selection if the viewport rule is adopted. Confirm the fixture distinguishes the two scopes before evaluating.

| Product decision | Expected IDs after selecting all |
| --- | --- |
| Current viewport | Matching fixture IDs visible at the frozen viewport position |
| All matching papers | All N+1 matching IDs, including the match on the next page |

## Action, assertions and evidence

1. Open Literature Center and view **All** under **My literature**. Apply the Pilot tag and wait for the filtered listing to finish. Record filter, order, page boundary and initial empty selection.
2. Use the header checkbox. Capture the resulting selected IDs through observable row states or a supported read-only batch preview that preserves selection. Verify the complete set, including off-page items when applicable. Capture checked paper rows while scrolling the virtual list without changing the filter or selection. Deduplicate stable paper IDs across samples and compare the cardinality with the unchanged selection toolbar total. If rows lack exposed IDs, use unique fixture titles mapped to IDs at insertion. A count mismatch or missing identity makes collection incomplete. A selected count or a header checkbox alone cannot establish membership.
3. Compare actual IDs with the frozen expected set by exact equality. Require both B IDs to be absent. Save expected and actual IDs, row-state evidence, candidate and baseline identifiers. Use screenshots to illustrate the control and filter.

**Decision owner:** deterministic set comparison. No Driver model, product model or independent Judge is needed. An extra or missing ID is FAIL; an incomplete observation of the selected set is INSUFFICIENT. Exact equality with complete evidence is PASS after Product selects a scope. Until then report the observed set and keep adoption pending.

**Calibration:** replacing A001 with B001 in a copy of a complete receipt must fail even though the count stays unchanged. Removing the identity receipt while retaining only the count must yield INSUFFICIENT. Keep these controls separate from product evidence.
