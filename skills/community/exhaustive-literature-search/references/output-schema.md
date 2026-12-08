# Input and output contracts

## Scope

~~~json
{
  "conditions": [
    {"id":"c1","text":"The paper evaluates a tracking method"},
    {"id":"c2","text":"First appeared from 2017 through 2019",
     "predicate":{"field":"first_public_date","op":"between","value":["2017","2019"]}},
    {"id":"c3","text":"Jia Li is a coauthor",
     "predicate":{"field":"author","op":"contains","value":"Jia Li"}},
    {"id":"c4","text":"Authors include University A as an affiliation on this paper",
     "predicate":{"field":"affiliation","op":"contains","value":"University A"}}
  ],
  "logic":{"and":["c1","c2",{"or":["c3","c4"]}]},
  "preferences":[],
  "source_restrictions":[],
  "date_semantics":"as requested by the user"
}
~~~

Discovery intersects any explicit pipeline source list with nonempty scope `source_restrictions`. Use the discovery identifiers `paperhub`, `arxiv`, `openalex` or `native_web`; `user_supplied` and `fulltext` are local evidence routes, not discovery sources. An omitted or empty scope list creates no additional discovery restriction. An invalid restriction is not treated as permission to discover.

Leaves are condition IDs. Operators are `{"and":[...]}`, `{"or":[...]}` and `{"not":expression}`. For an exclusion, define the positive prohibited property and negate it; an unknown property remains unknown under NOT. Keep original query and scope versions. Scope changes require state invalidation, not ad-hoc edits.

Keep each structured predicate atomic; a condition without a predicate is semantic. Do not duplicate the same factual requirement as a semantic condition or hide it inside a semantic clause.

| Field | Operator and value | Meaning |
| --- | --- | --- |
| `first_public_date` | `between`: two inclusive endpoints; `eq`: one ISO date, month or year string | Earliest documented first submission or publication. If a preprint is known but its first-submission date is missing, do not infer the date from a later publication. |
| `first_submission_date` | `between` or `eq` as above | First arXiv submission, not a revision or journal date. |
| `publication_date` | `between` or `eq` as above | Non-preprint publication date from source metadata, not first public appearance. |
| `author` | `contains`: exact name or a one-key ID object (`orcid`, `openalex`, `paperhub`) | A listed author of the work. Use a stable ID if the request refers to a specific person and the name is ambiguous. |
| `affiliation` | `contains`: exact name or a one-key ID object (`ror`, `openalex`) | A listed affiliation on the work, not an author's current institution. |

Date bounds accept `YYYY`, `YYYY-MM` and `YYYY-MM-DD`; a source year alone cannot establish a narrower window. Name matching normalizes Unicode, case and whitespace, not aliases; only use known equivalent names as explicit alternatives. A roster lacking the requested identifier or affiliation cannot establish absence. Separate author and affiliation predicates match anywhere in the respective rosters; a requirement that a particular author held a particular affiliation is not equivalent and must not be decomposed that way.

Structured support/refute uses provider values and their source locators in `evidence` and `source`. The program recomputes them at receipt and export; do not produce or quote them yourself. Captured PaperHub, arXiv and OpenAlex source rounds can supply facts where they expose compatible metadata. Older observations without capture provenance may need retrieval again. Conflicts or missing facts stay unknown. Semantic rows still require assigned text quotes for support/refute.

## Source plan

~~~json
{
  "queries":[
    {"source":"paperhub","mode":"keyword","query":"tracking benchmark","limit":40},
    {"source":"arxiv","mode":"keyword","query":"all:tracking AND all:benchmark","limit":40},
    {"source":"openalex","mode":"keyword","query":"tracking benchmark","limit":40}
  ]
}
~~~

Source query syntax remains source-specific. PaperHub and arXiv keyword/title searches and OpenAlex requests support `year_start` and `year_end`; arXiv keyword/title limits apply to submission dates. PaperHub detail/reference requests and arXiv ID lookups reject these parameters before dispatch. For those modes, retrieve explicit metadata and enforce any date requirement in the research scope; do not assume a source filter was applied. The scheduler reports previously queued unsupported queries in `continuation_gaps`, not as executable continuations. Recovery reports uncommitted legacy captures of such queries in `recovery_gaps` without changing the raw files or importing them as filtered evidence. For citation expansion use a valid known source identifier with `mode:"citations"` for OpenAlex or `mode:"references"` for PaperHub. The runner returns usable continuation/detail operations; reuse those objects rather than constructing source-specific offsets from guesses. Page sizes, rate limits and detail batch sizes are service controls, not total paper caps. A plan ID must leave room for the generated query batch suffix. A prior plan ID can only be reused for the same input.

Only one execution can write a given source plan at a time. Replaying it keeps the archived operation for each previously processed batch; the command response lists only work processed by that invocation. A replay with nothing left to run does not replace the completed archive.

## Native web / external evidence

Save the complete tool response, not just selected hits, in this envelope:

~~~json
{
  "batch_id":"web-001",
  "source":"native_web",
  "request":{"query":"the exact query"},
  "raw_response":"Observed paper title (https://example.org/paper)\nThe complete captured result text.",
  "papers":[
    {"source_block":0}
  ],
  "parse_status":"partial",
  "parse_notes":"Describe still-unparsed hits or unsupported response portions"
}
~~~

Import with `external_import.py --session RUN --input envelope.json`. Sources are `native_web`, `user_supplied` or `fulltext`. Every recognizable paper hit must be included regardless of relevance. Unknown metadata is empty/null, not invented. Use `parse_status:"complete"` only when all recognizable returned papers have been extracted; otherwise preserve `partial` or `unparsed`. A raw return alone is not an imported candidate set. The envelope is saved before the state commit and supports replay.

Keep saved journals immutable and named after their batch IDs. If an uncommitted older journal requires credential redaction, leave the archive untouched and re-import a sanitized envelope under a new batch ID.

For `native_web`, use `source_binding.py --input envelope.json` to inspect observed result indices, then `--select N [N...]` to obtain records with source_block, observed title and observed URL. A record containing only `source_block:N` also imports these fields directly from that block. Optional title, URL, DOI or arXiv ID must agree with the same block; another result's URL or an identifier mentioned in the body cannot substitute for its main locator. Preserve the original complete raw_response, not text reconstructed from the proposed papers.

Supported raw formats are captured search text with `Title (https://main-url)` result headers and 80-hyphen result separators, a tool-return `{"content":[{"type":"text","text":"..."}]}` container, or an array of those content blocks. The original JSON stays in the raw journal. Bindings include its hash, JSON pointer, source-block index, exact text offsets and the complete source block. Unknown formats remain pending and can receive supported evidence later.

Receipt binding states are `bound/pending/conflict/invalid`. Only bound source metadata enters the scoring record; unsupported proposed URLs and identifiers stay in the audit record and cannot become clickable paper links or identity aliases. A binding establishes traceability to captured text, not independent authenticity or research eligibility. Missing/conflicting bindings prevent confirmation even if a worker supplies a high score. For explicit correction or supplemental evidence use a new batch and optional `target_paper_id` on the record to identify an existing local candidate; preserve the prior record and re-score after its evidence changes.

At paper level, `binding_status: primary_supported` means unverified web evidence was isolated while independently supported API/user-provided identity and evidence remain available for fresh review; it does not mean the web receipt is bound. `source_binding_receipt` and `source_binding_receipts` refer to saved raw envelopes in the owning run's `raw-external/` directory and are rechecked centrally. `legacy_source_history` preserves isolated metadata, evidence and prior judgments. `source_binding_pending_ids` and `counts.source_binding_pending` are separate from duplicate-identity conflicts.

When merging duplicate identities, keep a record with a verified binding or independently supported primary metadata rather than retiring the sole bound record into a pending candidate. Verified passages remain available; retired records and their provenance stay in the identity audit.

Native-web summaries are not original abstracts. The scoring assignment carries complete bound `evidence_blocks`; `abstract` remains empty for these search excerpts. Agent-authored abstract text is retained as a typed extraction note, marked unsupported unless it is a checkable excerpt from the bound block. Even a verbatim search excerpt retains its search-evidence type. Evaluate conditions from the source block and any separately retrieved primary evidence, not from repeated summaries or metadata in audit history.

For full-text evidence, attach the extracted passage to the existing paper by copying its known `aliases`, DOI or arXiv ID; a local `paper_id` alone is not an external identity. For example, the envelope may use `source:"fulltext"` and `papers:[{"aliases":["doi:10.1234/example"],"evidence":[{"text":"Observed passage","source":"https://example.org/paper.pdf#page=4","section":"Experiments"}]}]`. Use the actual identifier and passage. Retain the complete fetched response under `raw_response`; scoring assignments include the merged evidence and source observations. Reassign after new evidence arrives. If a record has no known identifier, keep the evidence record visible and use the evidence-backed identity merge workflow before scoring the combined record.

## Scoring receipt

`pipeline.py score` builds this receipt from Jev's typed answers and the assignment's batch ID, attempt ID, segment and versions. Every assigned paper receives a judgment or an unfinished reason. The original provider responses are stored as `jev_responses` in the same receipt, and the existing receive validator commits valid judgments.

~~~json
{
  "batch_id":"score-001",
  "attempt_id":"attempt-1",
  "segment_id":1,
  "scope_version":1,
  "rubric_version":"relevance-v1",
  "results":[{
    "paper_id":"copy the assigned stable ID",
    "status":"relevant",
    "relevance_score":86,
    "reason":"A short explanation tied to the original question",
    "condition_evidence":[
      {"condition_id":"c1","verdict":"support","quote":"Verbatim supporting excerpt","evidence":"Verbatim supporting excerpt","source":"abstract"},
      {"condition_id":"c2","verdict":"support","evidence":"2018-02-12T10:15:00Z","source":"arxiv:1802.01234v1#date"}
    ],
    "evidence_level":"abstract",
    "needs_fulltext":false
  }],
  "unfinished":[]
}
~~~

Condition verdicts are `support/refute/unknown`, with one entry per condition. The scorer asks an independent three-way verdict plus a supporting and a refuting excerpt choice for each semantic condition. Structured conditions are evaluated locally. Both excerpt choices include `no_evidence`; neither depends on another answer. The program uses only the choice matching a support/refute verdict. Missing matching evidence downgrades the condition to unknown; opposite-direction evidence cannot replace it or reverse the verdict. Unknown verdicts remain unknown even when selectors choose quotations. All declared answers must be valid, including unused evidence choices. A supported AND/OR/NOT expression gives `relevant` unless source binding prevents confirmation; a refuted expression gives `irrelevant`; an indeterminate expression gives `possible`.

Assess each user condition independently. Cite evidence about the entity being judged. Missing information, conflicting evidence and insufficient context remain unknown.

For native-web records, source-binding and confirmation gates in the assignment remain authoritative. Workers cannot clear them. Cite the bound block's locator and observed text; unresolved identity or source binding stays possible/unreviewed until new evidence resolves it. Audit-only proposed metadata and extraction notes do not establish a condition.

Scored statuses require a finite numeric `relevance_score` in [0,100], nonempty reason and evidence level, boolean `needs_fulltext`, and source locators for support/refute. Unreviewed records have null scores. Put unfinished records in `unfinished:[{"paper_id":"...","reason":"..."}]`, not a fake zero-score decision.

The rubric is holistic: **0 unrelated, 25 background only, 50 partial relation, 75 clearly relevant, 100 directly and highly aligned**. Interpolate using directness, centrality and actual contribution to the question. No citation/recency bonus. These are not probabilities and are not comparable across different questions. Eligibility has no score threshold.

A paper can score highly yet be possible because one hard condition is unknown. A narrower contribution can be eligible with a lower score. Do not change the original question to justify a higher score.

## Automatic validation and commit

`pipeline.py receive` durably saves the complete raw response before parsing. It checks the envelope's assignment, attempt, segment and versions, then validates each judgment independently against the assigned evidence and current state. This includes identity/reservation compatibility, current scope/rubric/evidence revision, status/score shape, condition coverage and logic, and source-binding confirmation gates. Valid rows commit in the same state transaction without a main-agent approval step. Partial returns can commit valid rows immediately; they do not prove the worker has ended.

The receipt distinguishes `applied`/`applied_ids`, per-paper `outcomes`, invalid IDs and diagnostics. Programmatic outcomes are recorded in `validation_history`, separately from optional semantic review records. A receive that commits results requests a complete atomic checkpoint and reports its export outcome. Export failure does not roll back judgments or destroy the previous complete export. If research has closed, the delivery coordinator publishes the frozen state instead of accepting more scoring work.

Invalid and unfinished rows retain paper-specific correction reasons and reservations; they do not block other valid rows or unrelated batches. A structurally valid `possible` judgment with unknown conditions is a formal possible result, while a paper without a valid judgment remains unreviewed. Already committed rows cannot be overwritten by duplicate or conflicting returns. Evidence/scope/identity changes invalidate old assignments; neither saved drafts nor old valid scores bypass current checks.

Validation establishes a consistent, traceable submission; it does not establish semantic truth or score calibration. The worker must assess the actual conditions and evidence. Optional semantic spot checks may inspect high-score, boundary or excluded cases without delaying submission. For a corrected judgment on an already committed paper, use a fresh explicitly selected scoring assignment, preserving the previous judgment in history. Evidence updates go through the state tools and require fresh scoring after invalidation.

Receipts are idempotent for identical content. Conflicting reuse is rejected and raw conflicting returns remain saved. Partial-to-terminal receipt upgrades release the execution slot without double-counting committed rows. A valid commit releases that paper's reservation; unresolved papers stay reserved until recovery or explicit release. After the original research deadline, returns may be saved as raw data but cannot commit scores or modify the frozen delivery.

## Optional review of unhandled proposals

`pipeline.py inbox` returns full proposal/evidence pairs, their `proposal_digest`, dispositions, validation diagnostics and per-paper `evidence_check_sources`. Its default view includes unresolved corrections; specify paper IDs to inspect completed proposals. Use targeted `followup` for automatically recorded validation failures and unfinished rows. No review call is needed for valid received judgments.

For an unhandled proposal from a compatible older run, or an explicit problem assessment where no disposition exists, `pipeline.py review` accepts the following audit format. It cannot re-approve, overwrite or delay an already committed judgment. Copy a source value from `evidence_check_sources` and an exact quote from its matching assigned evidence; the list is not a semantic endorsement:

~~~json
{
  "decisions":[{
    "paper_id":"copy the inbox paper_id",
    "proposal_digest":"copy this proposal's digest",
    "decision":"approve",
    "reason":"Explain why the proposal matches the original conditions and assigned evidence",
    "evidence_checks":[{
      "condition_id":"c1",
      "source":"abstract",
      "quote":"Copy an exact passage from this paper's assigned abstract",
      "assessment":"Explain what this passage establishes and its limits"
    }]
  }]
}
~~~

Decision values are `approve`, `needs_evidence` and `needs_correction`. Every decision requires a reason and an `evidence_checks` list; approval needs at least one check. Each check identifies a known condition and contains nonempty source, exact quote and assessment. Source and quote must identify the **same verified assigned evidence**: use `abstract`, `title`, `full_text`, `evidence[N]`, `evidence_blocks[N]`, or that passage's actual source URL as applicable. Do not put a quote from one paper or locator under another. Passing this binding check cannot prove that the assessment is logically correct. These audit fields belong to the optional review interface, not the worker's automatic submission contract.

When using this optional interface, approve only after examining the unhandled proposal against the original scope and evidence. Use a unique `review_id`; outcomes are per paper. Problem decisions record the paper ID/reason, leave its current judgment unchanged, and enable a targeted followup. Followup cannot include already committed papers and captures fresh evidence. Never label an automatic validation outcome a semantic audit or restore a judgment invalidated by evidence changes.

Review IDs are idempotent for identical content; conflicting reuse is rejected. A failed optional review decision does not undo another paper's committed result. The same active-research, version, identity and evidence checks apply; this interface cannot bypass them.

## Persistent state and delivered files

`search_state.json` owns stable paper identities, aliases, source observations, current judgments, histories, scopes, batches and budget segments. Raw HTTP and native-tool responses are immutable evidence journals. State writes are atomic local replacements; HTTP calls are not part of that transaction.

Managed `scoring_batches` retain attempts, complete assignments, raw receipt paths/times, proposals, program validation outcomes, optional review decisions and per-paper followup reasons. Batch status and `execution_active` are separate. `pipeline.py status` exposes running slots, unresolved correction IDs, any legacy undisposed returns, held IDs, capacity and overdue alerts; `pipeline.py metrics` measures unique formal commits and return-to-disposition/commit delays. Draft counts are never formal-judgment counts. Metrics distinguish automatic validation from semantic review and cannot certify quality, authorize work or backdate a commit.

Paper aliases preserve normalized DOI, arXiv version-family and source IDs; local `paper_id` remains stable. Matching titles produce suggestions, not automatic merges. Identity conflicts require explicit evidence-backed resolution. No per-record arXiv lookup is required.

An ordinary title-only suggestion is not blocking when both records have disjoint identified author families and disjoint DOI identities with no shared alias. Actual collision groups remain blocking. `results.json.identity_groups` lists unresolved groups of current record IDs. A title match alone cannot merge records or link a preprint to a published version.

`counts.relevant` counts candidate records with a positive eligibility judgment. `counts.confirmed_identity_clear` counts distinct papers after excluding non-paper materials, unresolved identities and contradictory relevance judgments. `counts.deliverable_confirmed` counts the papers actually listed and requires a usable title and link. It includes the journal records in `paper_list.preferred_publications`, which maps each listed record ID to the IDs of its suspected earlier versions. Their relationship remains unresolved in `identity_groups`. `paper_list.withheld` lists group IDs and the reason each was withheld. A group ID is the smallest candidate ID in that group; `paper_list.groups` maps it to all members when there is more than one.

New managed scoring attempts record `grounded_evidence: true`. Each support/refute entry in `condition_evidence` supplies a literal `quote` (or uses its `evidence` as the literal passage), plus an assigned source label or matching URL. Unknown conditions need no invented quotation. A quote from another field/source or an identifier-only field fails validation and remains a targeted correction. Historical attempts without this contract flag and frozen results retain their original interpretation; they are not silently regraded.

State summaries and evaluation history distinguish `raw_n/raw_R` (formally judged/relevant records) from `n/R` (identity-cleared formally judged/relevant papers). Here formally judged includes automatically validated worker judgments; it does not imply a second semantic review. Identity-pending records are counted separately. History retains the scope, rubric and identity revision of each point; do not combine different scope versions into a single performance curve.

`results.json` schema `agentic-search-mvp.results.v6` contains all candidate `papers`, `groups` (IDs by status), `counts` and `run` metadata from one revision. Canonical PubMed and PMC links require an ASCII numeric PMID or a PMCID of the form `PMC` followed by ASCII digits. An invalid alias cannot supply an article identity or a canonical link; an eligible paper may still use its validated source URL. Historical exports are verified with the projection rules of their own recorded schema. `paper_list.excluded_materials` maps each identified non-paper candidate ID to its `kind` and `evidence`. These records keep their original observations and judgments in `papers`; `counts.excluded_materials` includes all identified material records across statuses. `paper_list.confirmed` contains the same ranked citations, scores and reasons as `papers.csv`, `report.md` and the receipt preview. Each published `paper_id` points to the candidate whose current judgment was used. Missing author and year data stay empty when none of the matched records supplies them. The immutable manifest identifies the revision, snapshot hash and file checksums. `exports/latest.json` is atomically replaced only after a complete generation validates.

`metadata.json` uses the agentic-search `search_summary` and `papers` structure. The summary sets `retrieval_skill` to `exhaustive-literature-search` so covered consumers can distinguish score ranking from tiered retrieval. The confirmed papers follow the same ordering as CSV, with the original numeric `relevance_score` on the 0–100 scale. Each entry includes the citation, selection reason, saved candidate abstract, and bibliographic fields. `date` carries the source date when available, and `publication_date` carries an explicitly recorded publication date. Missing abstracts are empty strings. A snapshot with zero confirmed papers exports an empty `papers` array. In v6 exports, `subtopics` and `unresolved_gaps` are arrays. A nonempty legacy string becomes one entry without changing the frozen state or earlier exports.

Result contract: v6 exports generate canonical links only from PMIDs in ASCII numeric format or PMCIDs consisting of `PMC` followed by ASCII digits; when a canonical identifier cannot be used, a validated source link may be retained. `subtopics` and `unresolved_gaps` are arrays; a nonempty legacy string is retained as one entry, and `papers` is an empty array when zero papers are confirmed. Historical artifacts are validated under their original version's projection rules and are not rewritten.

Only metadata with this retrieval marker supplies final 0–100 scores to ScholarSeed. Other search flows may contain internal ranking signals that are not comparable and are not displayed as final scores. If ScholarSeed returns `agentic_search_metadata_too_large`, deliver the unchanged verified file artifacts instead of truncating the export for a card. A card warning of `agentic_search_report_too_large` means only the optional report attachment was skipped; its local file is unchanged.

The schema identifier versions the saved format independently of the skill's invocation name. In untimed extreme mode, research `deadline_epoch` and `total_seconds` are JSON `null`. The schedule reports `null` for unbounded remaining time. An active untimed segment has no delivery deadline until closure sets it from the stop time and delivery window.

Manifest format 3 includes and verifies `metadata.json`. Format 2 remains recoverable with the original files. A checksum-verified v1 results snapshot can still be recovered with `curated_paper_list: false`. It retains the older all-candidate CSV and Markdown layout. Reading an expired run does not extend its budget or rewrite its files.

`budget.deadline_epoch` is the research deadline. `delivery_window_seconds` defaults to 120 and cannot exceed 120; freezing may shorten the absolute delivery deadline on an earlier stop, never extend research. `delivery/frozen-segment-N.json` is an immutable budget-segment snapshot. Later raw returns do not update it. An external envelope's `segment_id` must be a positive integer when present, and must agree with an explicit CLI segment. When neither is given the initial segment is assumed. Resumed work must explicitly identify its current segment; only the explicit recovery action may adopt a saved prior-segment envelope.

The coordinator's machine receipt includes `segment_id`, `delivered`, `export_succeeded`, `fallback`, `artifacts`, `counts`, `frozen_revision`, `exported_revision`, `snapshot_at_epoch`, `pending`, `errors`, `stop_reason`, and separate research/delivery/total timing. Use `delivery.py status` for the active segment; the `delivery.json` mirror can still refer to a previous segment. A fallback's counts belong to its exported revision; `current_persisted_counts` and `unincorporated_revision` describe newer work, not additional delivered papers. A final report's timing describes its snapshot. Standalone watcher timing ends at local file delivery and excludes subsequent chat response and host cleanup; it is not an end-to-end measurement. Hosts that own those later steps must use the `record_completion` Python API described in [workflow.md](workflow.md), and disclose `delivery_window_exceeded` instead of claiming in-budget completion. Without that integration, label the measured boundary and leave subsequent host duration unmeasured.
