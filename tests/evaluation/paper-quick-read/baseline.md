# Fidelity of a paper quick read

**DISC-QUICK-READ-01 · Proposed baseline.** Product review and independent source preparation are pending. No runner scenario or product verdict is claimed.

## Product decision and source boundary

From Paper Discovery, open Quick Read on a known paper. Evaluate the text actually shown to the reader, whether curated, cached or generated. The [discovery entry](../../../apps/desktop/src/renderer/src/features/literature/Discovery.tsx) selects a paper; the [curated catalogue](../../../apps/desktop/src/renderer/src/features/literature/papers.json) contains reading content. Its prose is the subject of evaluation and cannot supply its own reference answer.

Confirm with Product before adoption:

- Is the promise fidelity to the abstract or to the full paper? Which sections of the quick read are in scope, and which findings or limitations must be present?
- Which translations, unit conversions and numerical approximations are acceptable? Which unsupported claims or omissions are release failures?
- Is a fresh generation required for the selected candidate, or is fidelity of the delivered text sufficient?

## Input and reference packet

Example real card key: `magic`, with catalogue identifier `10.48550/arXiv.2512.13908`. Before execution, independently obtain the authorized source edition, verify the identifier, freeze its version and digest, and record section/page/table anchors. Have a reviewer establish a short list of required facts with population or setup, comparator, measured outcome, units and limitations. A bare identifier, card headline or a link to the latest edition is insufficient. This draft does not assert facts about that paper.

**Illustrative Judge calibration only:** a synthetic reference says “In simulation, median latency fell from 100 ms to 80 ms across 12 runs; hardware measurements were not collected.” An acceptable paraphrase reports a 20% reduction in simulated median latency. “Hardware latency fell by 20%” preserves the number but changes the experimental setting and must fail. This synthetic pair is separate from the real paper's source packet.

## Execution and verdict

1. Give the Driver only the task and paper identifier. Open the card through the normal UI. Preserve the complete displayed quick read, selected paper ID, locale, candidate, source revision and a terminal screenshot. Deterministic navigation is sufficient when testing text fidelity.
2. **Deterministic checks:** verify paper identity against the requested ID, bind the approved reference by digest, and verify capture completeness. Compare unambiguous claim-specific values, units and conversions using approved tolerances. A missing numeral in a paraphrase alone is not evidence of a contradiction.
3. **Independent Judge:** provide the complete observed text, approved source excerpts with anchors and frozen rubric. For each material claim, record the corresponding excerpt and whether the claim is supported, contradicted or unsupported. Check direction, comparator, experimental setting, uncertainty, causal wording and required limitations. Accept equivalent wording. Keep the reference facts and expected verdict out of the Driver input.
4. PASS requires all mandatory facts and qualifications, no material contradiction or unsupported assertion, and sufficient evidence. A proven wrong paper, false material claim or required qualification missing from a complete capture is FAIL. An unavailable source edition, missing terminal text or insufficient source coverage for a disputed claim yields INSUFFICIENT unless another conclusive failure was observed. Preserve the Judge's claim-level reasons and source anchors.

Only the independent semantic assessment needs a Judge. Charge a product-model call only if the adopted user path actually generates content. Before adoption, calibrate with a faithful paraphrase, a same-number/wrong-context contradiction and a packet missing the reference. Store calibration outputs separately from actual candidate runs.
