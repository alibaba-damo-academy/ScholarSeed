---
name: llm-evaluation-run
description: Execute adopted ScholarSeed Desktop smoke, change, full, or targeted evaluation checks with evidence from the identified product.
---

# Execute an Evaluation

For the frozen macOS comparison, use the [replay and coverage ledger](../../../tests/evaluation/project-search/baseline.md) from the checked-out asset commit. Run the two products serially. Read each row from its own evidence directory, examine the actual renderer and native window, and keep the original outcome when a retry supplies new evidence. A search result without the selected file and its project-specific heading leaves the destination unverified.

Read the [evaluation architecture](../../../apps/desktop/docs/architecture/evaluation.md) and the adopted baseline from [llm-evaluation-build-baseline](../llm-evaluation-build-baseline/SKILL.md). Freeze the target artifact, environment, cases, inputs, and criteria before execution.

Before starting a run, check for a shared report covering the same candidate, environment, baseline revision, input data and scope. Development or QA can perform the run. At handoff, QA reviews per-check evidence and coverage in the shared report. Reuse sufficient results. QA may add missing cases, data or automated tests. Run only affected scenarios when conditions change, evidence is insufficient, or a finding needs investigation. Link follow-up evidence to the original report.

Use functional for daily positive cases. Select tool-acceptance when adopting a scenario or changing criteria, evidence or classification. Store observed receipts and terminal facts before asserting them. Report an observed mismatch as FAIL and missing required evidence as INSUFFICIENT. Record candidate digest, evaluation commit, replay arguments and login precondition. Label dirty-worktree results as local trials.

Select applicable adopted main flows for smoke evaluation, changed flows and dependent paths for change evaluation, all applicable adopted units for full evaluation, or the user-selected scope for a targeted evaluation. Record missing inputs and unknown coverage.

Use [desktop-control](../desktop-control/SKILL.md) to exercise the real interface when authorized. Capture observations and screenshots per check, with [Trace evidence](../evidence-trace/SKILL.md) when applicable. Classify each unit against its frozen criteria and retain blocked or unverified units. Keep the product and baseline intact. Save authorized task records only under ignored `.ai/work-records/`.

For a targeted global library run, load the [scenario entry](../../../tests/evaluation/global-library/baseline.md). Verify candidate provenance and prepare a fresh isolated runtime. Use [webmcp](../webmcp/SKILL.md) for live discovery and invocation. Give the Driver only the request and authorized schemas. Preserve actual input, choice, receipt and visible terminal evidence. For tool-acceptance, have an independent Judge inspect screenshots, criteria and provenance. Keep each run under ignored tmp/evaluation/global-library with its own ID.

When a global library run is needed, use the baseline command from the existing workspace with the selected candidate. Preserve its complete run directory, including failed attempts and control evidence.
