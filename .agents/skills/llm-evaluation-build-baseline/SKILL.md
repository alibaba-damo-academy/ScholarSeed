---
name: llm-evaluation-build-baseline
description: Build a source-backed evaluation baseline for ScholarSeed Desktop and hand adopted checks to the evaluation runner.
---

# Build an Evaluation Baseline

For frozen macOS version comparisons, start with the [coverage ledger](../../../tests/evaluation/project-search/baseline.md). Map each reference entry and candidate change to its business outcome. Record partial coverage at the outcome level. The search button and shortcut have separate IDs even though they select files through the same panel. Retain historical observations, draft criteria and assembly controls with their original scope. Give QA the exact asset commit, both product commits and the verified manifests.

Read the [evaluation architecture](../../../apps/desktop/docs/architecture/evaluation.md). Identify the target pages or flows, requirements, source revision, artifact identity, and any supplied scenarios. Keep source inspection, real product observations, and acceptance criteria separate.

For each candidate check, record the real product entry, inputs, observable end state, source requirement, adoption evidence, and applicability. Keep stable IDs and record intentional exclusions and unknown coverage. For a development diff, classify direct changes and dependent regression paths. A source location alone does not establish that a flow is reachable.

Describe the initial state, one user action and one to three essential outcomes. For each outcome choose a deterministic observation or a semantic Judge, and name the evidence that distinguishes a contradiction from missing information. Put controls under tool-acceptance and the ordinary positive path under functional. Ask Product only about unresolved expectations.

Hand the versioned checks and inputs to [llm-evaluation-run](../llm-evaluation-run/SKILL.md). Keep exploratory results separate from adopted expectations. Save authorized task records only under the current checkout's ignored `.ai/work-records/`.

For global Literature Center navigation, maintain the [tracked baseline](../../../tests/evaluation/global-library/baseline.md) and its separately readable Driver request. Link the product requirement, immutable example recipe, automated case and adoption basis. Use [webmcp](../webmcp/SKILL.md) to explore reachability. Keep product expectations and Judge references outside the Driver context. Hand development and QA the same asset commit and candidate identity.
