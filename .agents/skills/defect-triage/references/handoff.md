# Local defect handoff, version 1

A description is sufficient to start. For a prepared feedback file, preserve its original ID, wording, build, timestamps and evidence references. Resolve input paths relative to their declaring file. When emitting a new file, rebase references against its directory or use stable absolute local paths. Do not reference transient worktrees after cleanup.

Stage results are JSON objects. Return the object directly, or write it to the requested local output file. Preserve the task ID across stages. Use full resolved Git object IDs. Unknown values are null, collections with no entries are empty arrays. Consumers check the version and stage before reading stage-specific fields. For an unsupported version, unreadable input or absent required field, return the common envelope with status blocked and errors identifying the field or path, reason and requested correction. A valid investigation may finish with a human handoff.

| Common field | Value |
| --- | --- |
| contract_version | Integer 1 |
| stage | triage, repair or regression |
| task_id | Caller ID or a locally assigned stable identifier when absent |
| status | completed, blocked or failed (execution error) |
| errors | Array of objects with field, reason and request |

A completed triage result includes these top-level fields.

| Field | Content |
| --- | --- |
| feedback_id, description | Original identifier if supplied, and reported symptom |
| baseline | reported_build, reported_field_commit (as supplied), field_commit (independently verified), source, analysis_commit, fallback_reason, skill_path and skill_commit |
| feedback_type | defect, requirement, enhancement, non_defect or unknown |
| information_sufficient | Boolean indicating whether the evidence can guide a repair |
| missing_information | Objects with field, impact and request |
| evidence_review | Stable id, kind, source, state (reviewed, irrelevant, missing or unreadable) and observation per artifact. Include material supporting the expected behavior |
| reproduction | state (reproduced, attempted_not_reproduced, blocked or not_attempted), tested_revision, build, environment, steps, observation, evidence_ids and field_match. Report the reason for a skipped or blocked attempt |
| root_cause | Observed mechanism, hypothesis, confidence (confirmed, suspected or unknown) and evidence_ids |
| validation_scenarios | Objects with stable id, prerequisites, steps and observable expected result |
| duplicate_assessment | Candidate IDs with supporting similarities and differences, or an empty list |
| next_action | repair, request_information, product_review or record_conclusion |
| rationale | Explain the route, referencing evidence IDs and validation scenarios |

Before returning the result, check the build mapping. If only a historical excerpt supplies a SHA and its supporting build record or matching artifact cannot be inspected, preserve that SHA in reported_field_commit and set field_commit to null. An excerpt marked resolved is still a reported mapping. Record a separately verified mapping even if its Git object cannot be fetched, and describe any resulting reproduction limitation.

Repair consumes a completed triage object directly when feedback_type is defect, information_sufficient is true and next_action is repair. It also requires the caller's current open repair target. A regression batch consumes actual repair results alongside candidate, environment, artifact and test identities.

For example, the synthetic description “The editor froze once” is valid input. With no known build, steps, timing or local evidence, record unknown field revision, explain why reproduction is blocked, and request the editor action sequence, observed build and a time-correlated log. Do not manufacture a root cause or fix.
