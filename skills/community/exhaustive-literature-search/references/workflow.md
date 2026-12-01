# Runtime workflow

The main agent submits research through bundled tools; the coordinator can close a segment independently. Network workers save raw returns. Scoring returns are saved, validated per paper, and committed automatically when valid, without main-agent approval. The JSON state is authoritative; exports are complete snapshots. Tool stdout is a compact receipt, not the complete pool.

## Initialize and inspect

Use `scholarseed-skill-python` as `PY` and resolve `SKILL_DIR` from the product Skill locator. The following commands use caller-chosen paths inside the current workspace; do not paste placeholders literally.

~~~sh
"$PY" "$SKILL_DIR/tools/delivery.py" init --session "$RUN" --query "original question" --scope scope.json --mode standard --delivery-window-seconds 120 --started-at-epoch START_EPOCH
"$PY" "$SKILL_DIR/tools/pipeline.py" enable --session "$RUN" --model "$PARENT_MODEL" --effort "$PARENT_EFFORT"
"$PY" "$SKILL_DIR/tools/pipeline.py" status --session "$RUN"
~~~

Capture `START_EPOCH` before configuration checks or conditional reference reading. Preserve any caller-supplied deadline. Pass `--mode quick`, `standard`, `deep` or `extreme` to select a 5-, 15-, 30-minute or untimed research segment. Standard is the default. `--time-budget-minutes MINUTES` supplies a finite override in any mode. Re-initialization preserves the current segment and its clock.

The research deadline includes preparation, retrieval, evidence work and scoring. An additional delivery window of at most 120 seconds permits only frozen export, response and cleanup. For a caller-imposed hard total limit, choose research and delivery windows that fit that limit; do not silently add time beyond it. Initialization produces a zero-candidate checkpoint and starts a separate watcher. Require `supervised: true` before claiming automatic background delivery. When startup returns `watcher_start_pending`, check `delivery.py status` for a heartbeat or delivery receipt rather than starting a duplicate watcher. If the host cannot retain the process, use a host-owned foreground `delivery.py watch --session "$RUN"` task or disclose the checkpoint-only degradation described in SETUP.md.

A scope file is specified in [output-schema.md](output-schema.md). Encode date, author and paper-time affiliation facts as structured predicates, not text-quote conditions. Preserve the user's conditions, exclusions and qualifiers without adding any. OR branches are alternatives, not additional mandatory conditions.

Resolve the discovery agent's model and effort through the host before enabling the pipeline. Jev handles scoring separately. Add repeated `--source` flags for a normalized caller allowlist when needed. Scope restrictions also apply. An unresolved source policy pauses managed discovery until clarified. Active context cannot silently change; after an explicit resume, enable the new segment again. Initialization includes full task conditions and rules; default `status` supplies versions, deadline, counts, queue and continuation. Use `status --full` for full context and recovery commands. Check allowed sources once through the host's established preparation path. A missing optional source permits the documented fallbacks; it does not require probing every source.

For a new run, omit `--scoring-backend` to use ScholarSeed, or append `--scoring-backend bailian` / `--scoring-backend jev` to `enable` only when the user explicitly requests it. See [Scoring backend](../SETUP.md#scoring-backend) for credentials. Check `context.scoring_backend` in the enable receipt; retries and resume keep that selection. Start a separate run rather than mixing scoring backends.

`--source` accepts discovery sources `paperhub`, `arxiv`, `openalex` and `native_web`. `user_supplied` and `fulltext` identify external-import envelopes, not discovery adapters. For a supplied-documents-only task, omit this optional flag, preserve that restriction in scope and leave discovery paused; local import, assignment and scoring remain available.

## Marginal yield and early stopping

New runs default to `--yield-policy stop` when enabling the pipeline. Use `off` to disable yield tracking and yield-based stopping. Use `observe` for developer mode to record the curve and the first eligible stop while research continues. `--yield-threshold N` sets the largest guarded forecast per 100 further unique reviews compatible with stopping. The default is 5. The threshold accepts a finite nonnegative value with `stop` or `observe`. Set these options when enabling a segment. Re-enable explicitly after a continuation.

The Jev coordinator records one observation when it returns after managed source work and executable scoring work have drained. Run one managed plan per invocation and wait for its receipt before submitting the next plan. A continuously fed queue can leave too few observations for a fit. Standalone `search` and external imports can inform the pool. They provide no independent round or verification receipt. The curve relates unique reviewed papers to the size of the curated confirmed list. A first estimate requires four distinct reviewed counts, including the starting count, and at least 100 additional unique reviews. The single-exponential fit estimates the gain over another 100 reviews. The guarded value also considers nearby fits and recent yield. An all-zero curve uses a conservative small-sample rule. The guard is a heuristic, with no claimed statistical coverage or estimate of global completeness.

Two consecutive low-yield measurements with added unique reviews make `yield.decision` become `probe_required`. Address material metadata gaps and useful continuations. Select a complementary route such as fresh terminology on another source or forward citations from a known seed. Submit it by itself using `run --input probe.json`, with `"yield_probe": true` next to the `queries` array. Use queries that can finish without a continuation.

Compute the rate after all probe candidates have committed judgments and all pages and detail followups are processed. Count each paper returned by this probe once, including previously seen papers. A passing probe returns at least one candidate and satisfies `100 × newly confirmed probe candidates ÷ unique probe candidates < N / 2` (below 2.5% by default). Its guarded forecast must stay at or below `N`. At threshold zero the curve is still recorded, but no probe passes the strict inequality; automatic yield stopping cannot freeze the run. Observe mode records `first_would_stop` and continues research. Stop mode freezes with `low_marginal_gain`. A probe that adds confirmations resets the low-yield streak for subsequent rounds.

The `yield` field in full status contains observations and the forecast. Compact status contains the recent points. Final output includes a table and preserves the underlying observations in `results.json`. To generate a plot after at least one settled observation, run:

~~~sh
"$PY" "$SKILL_DIR/tools/pipeline.py" yield-curve --session "$RUN" > "$RUN/yield-curve.svg"
~~~

Use the delivery receipt as the authority on the stop reason and the published revision. A safety deadline, provider failure or lack of executable work can end the run with its own reason.

## Source rounds

`pipeline.py status` returns a compact scheduling view by default: remaining time,
status counts, execution/capacity information, unresolved work, admission decisions,
actions and bounded previews of continuation requests and gaps, with total counts. The queue is included once. Initialization
(`enable`) supplies full conditions, rubric, source/model context and budget.
Use `status --full` (host tool `full:true`) for the complete status at any time.
Each status/enable response includes a `context_id`. Changed task conditions, versions, source/model
settings or budget produce `context_changed:true` and the full `task_context`.
CLI callers can pass `--known-context ID` after reading that context; otherwise a
change from initialization continues to be shown. The host tracks the last delivered
context ID automatically. Status reads do not mutate research state or polling policy.

Immediately after enabling the pipeline, save a small executable starter plan and retain this command through the host:

~~~sh
"$PY" "$SKILL_DIR/tools/pipeline.py" run --session "$RUN" --input plan.json
~~~

Use `status.discovery_startup` to distinguish `first_plan_required`, `first_plan_pending`, and `request_observed`. The last state is based on a committed transport attempt and includes the source, outcome and elapsed time before the request. Check the outcome for source failure and use an available allowed route. Initialization's empty checkpoint and a queued plan are interim state. Continue planning while the first request runs. If the coordinator exits before a source attempt, start executable queued work or submit a starter plan. Honor source restrictions and the original research deadline.

`run` executes submitted source plans and scores available candidates, with up to three scoring batches active and twelve Jev requests in flight. Retain the command through the host so the main agent can plan the next queries while it runs. Submit the next plan with `pipeline.py enqueue-plan --session RUN --input next.json` while the current plan or scoring is active. Include useful returned continuations in that plan. The same coordinator consumes the queue as capacity permits. Repeated submissions of the same normalized plan reuse its queue identity.

When the coordinator exits, `run --queued` resumes durable queued work in the active segment. If a plan arrives just as the prior coordinator exits, it stays queued for that command. A receipt with `needs_source_plan: true` means discovery is admitted and the queue has no remaining queries. Review source outcomes and use a new query or a useful continuation. The original session deadline and the source and capacity guards apply to queued plans. In a live session, feed supplements through `run` or `enqueue-plan`, not the low-level source runner. `pipeline.py search` uses the same managed coordinator as `run --input`.

A query identifies `source` (`paperhub`, `arxiv` or `openalex`), `mode`, and `query` or `seed`. Inspect the runner's returned `next_query`/followups and source limits. Take the returned continuation object as the next request rather than inventing a cursor. Do not treat a response preview as the full returned set. Schemas and examples are in [output-schema.md](output-schema.md).

Initial discovery should use complementary short queries rather than one overspecified conjunction. Use synonyms, methods/objects, landmark titles and appropriate date/source slices; choose further batches from observed gaps and scored evidence. Forward citations reveal later work; backward references reveal antecedents. Do not force citation expansion from every result.

Managed admission permits discovery while workers execute if there is useful headroom. With the Jev runner active, the buffer targets about 30 seconds of estimated scoring work, capped at 180 outstanding records. Cold start assumes three four-request lanes at 0.75 seconds per paper per lane. After batches complete, recent validated Jev attempt durations update the estimate. Deadline admission reserves observed request tail latency and three seconds for submission; the discovery drain reserve is capped by the session's configured selection reserve. The schedule exposes `jev_throughput` and `queued_scoring_seconds`. GPT fallback retains its own conservative dispatch estimate.

Returned validation failures have targeted recovery actions and remain bounded by held-work capacity. The runner makes one followup attempt per failed batch within the original deadline; remaining problems stay visible in the inbox. A single source page may overshoot a smaller soft target within the hard admission bound. All actual returned candidates are retained even if a service over-returns. Capacity pauses retain unstarted queries and source continuation. Consider these alongside semantic gaps. Use one source-plan dispatcher per session.

PaperHub reference IDs may initially be identity-only stubs; use returned batched detail requests to obtain metadata. Missing abstracts should drive targeted hydration, not fabricated eligibility. A lack of arXiv ID is not a defect in a valid non-arXiv paper.

`status.schedule` includes unstarted source-plan queries in `continuations`, metadata-only counts in `backlog.metadata_pending`, and concrete `hydrate` actions. When a committed source attempt failed without records, `continuation_gaps` identifies the query, plan, batch and provider outcome, unless the request is already queued or succeeded elsewhere. Inspect the cause and submit a new plan if another attempt is appropriate; replaying the original plan does not retry a committed request. The coordinator does not construct searches from missing conditions. Use `pool_inspect.py --session "$RUN" --ids ID` or `--title-contains TEXT` to see known `aliases` and `blocking_conditions`. These conditions are unknown on branches that still affect an undecided eligibility expression. Decide whether and how to supplement them within the allowed sources and time, and submit through the managed runner. Requests of at most 50 already-known IDs use a separate admission check with an allowance of 6 requests per segment. Returned unrequested identities remain in the raw response with a parsing gap. After an evidence update, candidates with an invalidated eligible or possible judgment are reassessed before fresh candidates. The old judgment stays in audit history, not the current ranking; retain `possible` if evidence remains insufficient.

Exact successful requests can be skipped. Do not reject useful query refinements based on Jaccard overlap or concept subsets. Stop retrying unavailable sources after bounded attempts and use accessible routes with a disclosed gap. Honor caller source restrictions when falling back.

Parseable detail responses report requested IDs not observed in that captured batch as `missing_ids`. A continuation may return more IDs; do not treat a partial or empty detail batch as evidence that all requested records were found.

Live `doctor.py` probes are diagnostics, not research evidence. They write under `doctor-raw/` in the requested output directory; ordinary search recovery also skips recognizable legacy doctor captures in `raw/`.

Before delegating to `$web-search` or obtaining source evidence through allowed product capabilities, inspect `pipeline.py status` for capacity, unfinished work and allowed sources, then call `delivery.py guard --session "$RUN" --segment-id N` using the current segment and pass the original research deadline to workers. The guard checks the research clock at that instant; host tools are outside the managed search adapter, so the host must enforce source policy, scheduling and cancellation. Only import observed records with their complete captured result in the external envelope, including `segment_id: N`. If a web-search envelope cannot be bound to original evidence, treat it as a lead for a managed source lookup, not as confirmed evidence.

~~~sh
"$PY" "$SKILL_DIR/tools/source_binding.py" --input web-envelope.json
"$PY" "$SKILL_DIR/tools/source_binding.py" --input web-envelope.json --select 0 2
"$PY" "$SKILL_DIR/tools/external_import.py" --session "$RUN" --segment-id N --input web-envelope.json
~~~

Put the chosen source_block records in that envelope's papers list, keeping raw_response unchanged. Indices refer to supported original blocks, not the displayed list position; retain every recognizable paper and disclose unparsed portions. A missing or unsupported format does not justify inventing metadata: import the candidate as pending, then obtain supported evidence. See [output-schema.md](output-schema.md) for supported text/JSON formats and explicit correction with target_paper_id.

## Scoring pipeline

~~~sh
"$PY" "$SKILL_DIR/tools/pipeline.py" score --session "$RUN" --batch-id score-001 --limit 30
~~~

Use a fresh batch ID and the returned `schedule.dispatch_limit`. Omit `--paper-ids` to select unreviewed work with scorable evidence, or pass specific unreserved IDs. The tool retains an immutable assignment. At most three batches may run simultaneously, with four concurrent requests within each batch. Use a host-retained command to let discovery proceed while scoring runs. A duplicate receipt with `dispatchable: false` means the original invocation owns execution.

By default, a scoring group contains up to eight papers. See [Scoring backend](../SETUP.md#scoring-backend) for provider selection. Add `--jev-papers-per-request 1` to `run` or `score` to evaluate papers individually. A positive value sets the paper limit for the current command. `run` retries unresolved papers individually on its automatic followup.

The bundled scorer sends at most 16 questions per product gateway request. It fits whole papers into requests using their actual question counts. A paper with assigned excerpts has two questions plus three per semantic condition. Structured predicates are evaluated locally. If a single paper exceeds the limit, the scorer sends its question parts with identical assigned evidence and combines answers by ID before validating the judgment. Incomplete papers remain eligible for the standard retry.

Each request contains the unchanged original research question, scope and numbered excerpts from assigned evidence. Batched questions name the target paper, and returned answers are matched by question ID. Each paper has its own `score` question with the five fixed anchors. The returned 0–4 weighted score is multiplied by 25. Each semantic condition has exactly three verdict choices: support, refute and unknown, plus two independent questions selecting the strongest supporting and refuting excerpts about the entity being judged. Both selectors include `no_evidence`. A separate choice asks whether unresolved semantic eligibility requires full text. A high relevance score does not establish eligibility.

The program validates all declared answers and takes only evidence matching a support/refute verdict. `no_evidence` downgrades that condition to unknown. Opposite-direction evidence cannot substitute or reverse a verdict, and an unknown verdict remains unknown regardless of the evidence choices. The program copies literal text and its assigned source, evaluates scope logic and applies the existing source-binding gate.

The tool saves each provider `request` and original `response` in `raw-scoring/` inside the normal receipt (`jev_responses`), with elapsed time and successful request time (`request_seconds`). A multi-paper entry lists its `paper_ids` in the order of the request labels. A split paper has one entry per request part. Batch metrics report the configured `papers_per_request`, prepared `request_groups` and `answered` provider responses. Token usage is in each saved response. Each worker executes its requests in sequence within the twelve-request concurrency cap and the original research deadline. The existing bounded transport retry may repeat a failed request. Provider errors, missing answers and evidence exceeding the 127-excerpt limit appear as unfinished papers. Other valid papers in a partial response can still commit. Each completed batch calls the existing receive validator and requests an immediate atomic checkpoint if judgments were committed. Scoring or export failures leave the last verified export available. Research guards reject late submissions. A local timeout may leave a remote request in flight.

Use `pipeline.py inbox` to see unresolved papers and their diagnostics. Use a row's `detail_request`, or `inbox --full --batch-id B --paper-ids P --proposal-digest D`, to inspect the exact saved proposal and assigned evidence. For a targeted retry with a fresh evidence snapshot, use a new attempt ID on the same batch:

~~~sh
"$PY" "$SKILL_DIR/tools/pipeline.py" score --session "$RUN" --batch-id score-001 --attempt-id correction-001 --paper-ids PAPER_ID
~~~

If `pipeline.py run` pauses with `scoring_recovery`, inspect the listed batches using full status and the inbox. A later coordinator does not replay earlier assignments automatically. After a scoring process is known to have stopped without a terminal receipt, use `scoring.py fail --dir "$RUN" --batch-id B --attempt-id A --reason REASON` to free its execution slot while retaining unresolved reservations. If the ended assignment should be abandoned, use `scoring.py release --dir "$RUN" --batch-id B --reason REASON`. Reassess a committed judgment only with a fresh explicit assignment. A frozen segment permits inspection. New scoring requires explicit continuation and fresh assignments.

Use `score --attempt-id` for Jev corrections so the same command takes ownership and runs the worker. The generic `followup` command prepares host-worker packets. For Jev evidence above 127 excerpts, the item remains unreviewed with a `needs_evidence` disposition in the inbox. It frees its reservation and is excluded from Jev assignment until the saved evidence revision changes. After revising the evidence, use a fresh batch. Other invalid returns remain eligible for targeted correction.

`pipeline.py metrics` reports scoring wall time as the union of observed batch intervals, elapsed research time and committed results. Individual `score` receipts also report Jev evaluation time and the resolved model. Use `delivery.json` for total time through file delivery. Retrieve specific evidence with `pool_inspect.py --session "$RUN" --ids ...`. Semantic checks are independent of structural validation.

## Optional GPT fallback

When requested, add `--gpt-fallback` to the initial `pipeline.py enable` for the segment. Bind the resolved GPT model and effort as usual. By default, only the selected decision model scores papers. The option is fixed for the active segment.

~~~sh
"$PY" "$SKILL_DIR/tools/pipeline.py" gpt-fallback --session "$RUN"
"$PY" "$SKILL_DIR/tools/pipeline.py" gpt-fallback --session "$RUN" --batch-id gpt-001 --limit 20 --output "$RUN/gpt-001.json"
"$PY" "$SKILL_DIR/tools/pipeline.py" receive --session "$RUN" --batch-id gpt-001 --attempt-id attempt-1 --receipt-id gpt-001-return --input "$RUN/gpt-001-response.json"
~~~

The queue selects current Jev judgments with either of these combinations, using the fixed rubric's background and clearly relevant anchors:

- `relevant` with a relevance score below 25, recorded as `low_score_inclusion`.
- `irrelevant` with a relevance score of at least 75, recorded as `high_score_exclusion`.

Only these combinations trigger review. Possible records and title citations alone remain outside the queue. Score and eligibility measure different aspects of the question, so a flagged combination can be justified by a hard condition. GPT must assess the assigned scope and evidence before proposing a correction.

Reserved papers are skipped. With a batch ID, the command reserves eligible IDs and prepares an ordinary GPT scoring packet. Optional `--paper-ids` restricts the batch to a subset of the current queue. Use fresh batch IDs within the scheduler and research deadline.

Give the bound GPT model the entire packet prompt. It receives the assigned paper evidence and scope with prior judgments and scores removed. Use the packet's actual attempt ID, save the complete result, and call `receive` as shown. Use a retained host worker when available or score the packet in the GPT main agent. Valid returns update eligibility and supporting evidence, preserve the Jev ranking score, and retain the superseded judgment. The GPT score remains in the saved proposal. Unfinished or rejected returns leave the current Jev judgment available. Use `inbox` and the ordinary `followup` command for targeted recovery within the same research deadline.

## Identity review

The exporter groups compatible records offline using normalized identifiers, recognized article locators, or matching title, authors and year. OpenAlex observations also retain recorded PubMed, PMC and arXiv links for the same work, so alternate copies can be resolved from the frozen candidate set. This step leaves the search state and judgments intact.

A group with one confirmed DOI-bearing article or review can list that record when all other members are classified as preprints by OpenAlex and have the same title and author names. Author order can differ. The publisher's record uses its own judgment, and `paper_list.preferred_publications` preserves the suspected relationship without merging records. Identifier collisions or contradictory judgments keep the group pending.

For unresolved groups, inspect `duplicate_suggestions`, `identity_conflicts` and native-web source-binding status during research. Use the observed title and main URL from one source block. Record an identity decision when the evidence supports it.

~~~sh
"$PY" "$SKILL_DIR/tools/state.py" merge-identities --dir "$RUN" --input identity-decision.json
"$PY" "$SKILL_DIR/tools/state.py" distinguish-identities --dir "$RUN" --input distinct-decision.json
~~~

The merge input is `{"keep_id":"p...","duplicate_ids":["p..."],"reason":"...","evidence":"...","source":"https://..."}`. The distinct input uses `paper_ids:["p...","p..."]` with the same required reason, evidence and source. Contradictory identifiers cannot be merged. Merges preserve retired IDs and history and require fresh scoring of the combined evidence. If unresolved, leave the records visible with their identity-pending flag.

## Recovery and scope changes

~~~sh
"$PY" "$SKILL_DIR/tools/state.py" resume --dir "$RUN" --time-budget-minutes 15 --delivery-window-seconds 120
"$PY" "$SKILL_DIR/tools/delivery.py" start --session "$RUN"
"$PY" "$SKILL_DIR/tools/search_round.py" --session "$RUN" --recover
"$PY" "$SKILL_DIR/tools/external_import.py" --session "$RUN" --recover
~~~

These commands require an explicit continuation request. If the user also changes scope, use `state.py change-scope --dir "$RUN" --scope revised-scope.json` during the new research segment before reassessing results. Recover raw-saved operations before repeating network work. Source recovery commits completed journals and can finalize a saved terminal reply without a network call; `capture_incomplete` means the same plan and batch may retry under the current deadline without discarding previously saved attempts. A crash before a reply reaches the journal can still require another request. Explicit external recovery may adopt a prior segment's saved envelope; it never edits the envelope or an earlier frozen export. Use a new scoring batch after a scope change or budget segment; stale assignments cannot silently contribute current results. Carry the new segment ID in subsequent external envelopes.

During active research, reading state checks older native-web records. Unverifiable metadata and evidence are isolated in history in one atomic revision, and affected judgments return to unreviewed; confirmed counts can decrease. Frozen or expired state is not migrated by a read. Resume explicitly for further repair. Independently supported API metadata cannot validate unrelated web passages. For a web-only candidate, submit a new captured batch with `target_paper_id` and a supported source block, then reassign scoring; do not restore an old judgment or edit a binding flag. Keep raw envelopes accessible at their recorded paths. The state schema describes `primary_supported` separately from receipt binding states.

Continuation is user-triggered: first deliver the current snapshot, then recommend a finite extra segment directed at remaining discovery, scoring or full-text gaps. Keep earlier stop reasons. A source access barrier may need configuration rather than simply more time.

## Export

~~~sh
"$PY" "$SKILL_DIR/tools/delivery.py" finish --session "$RUN" --reason budget_limit
"$PY" "$SKILL_DIR/tools/delivery.py" status --session "$RUN"
~~~

Use `budget_limit` only after the finite deadline actually elapses; use `status` or `checkpoint` to observe provisional results while reassessment is possible. Extreme mode with no time override closes on a passing yield probe, `no_executable_paths`, or `user_stop`. Use `no_executable_paths` after inspecting useful continuations, pending work and plausible alternatives on the allowed sources. Pass that reason explicitly to `finish`. A genuinely completed finite scope can use `finite_scope_complete`. Use `agent_exit` for an interrupted agent, `agent_error` for an exception, and `preparation_failed` for blocked preparation.

The first persisted candidates trigger a complete checkpoint; a scoring receive that commits results requests an immediate complete checkpoint for that batch or partial return. Other changed state is published on roughly 30-second or 100-candidate increments. `delivery.py checkpoint` requests an explicit interim snapshot. Checkpoint failure preserves committed state and the previous complete generation; distinguish a committed judgment from a successful export. A failed machine receipt does not count toward checkpoint throttling. Final delivery freezes the segment, attempts a bounded export independently of scoring, and validates any fallback against the same run, same segment and no later than the frozen revision. A slow export/verification worker is bounded by the delivery window. Failed updates leave prior complete generations intact. If fallback is used, report its snapshot time and revision plus newer persisted work not included.

The bounded exporter uses a temporary snapshot stream and an owned staging directory; a timed-out child is reaped before the parent cleans that directory. Incomplete staging directories are not eligible export generations. On POSIX, atomic replacements also attempt to synchronize the directory entry. A sync error after replacement warns about durability without claiming the already visible replacement was undone. Windows retains its atomic replacement and file synchronization path without a POSIX directory-sync guarantee.

The exporter publishes a complete immutable directory under `RUN/exports/`, with the four deliverables and a checksum manifest. `exports/latest.json` points to the latest published generation. In `delivery.py status --session "$RUN"`, `delivery` is the active segment's machine receipt and `latest` is its currently verified generation. Either can be null; `latest` can recover an older valid export or precede receipt publication. Use only its paths and counts together. Compare `latest.revision` with `delivery.exported_revision` before describing delivery as complete; disclose older recovery and do not present an unacknowledged snapshot as completed delivery. If a receipt is unreadable, `status` reports `receipt_error` and can still verify existing exports. Publishing a replacement preserves a damaged receipt at the reported `quarantined_receipt` path. Recovery after the delivery deadline does not publish a new export or extend that deadline. `RUN/delivery.json` mirrors the last receipt published while its segment was active, so it can still point to the previous segment just after a resume. `RUN/delivery/receipt-segment-N.json` retains each segment's receipt. Do not manually maintain a second selected-results state. `finalize.py` remains a low-level publisher; it does not by itself start deadline supervision.

Publication filtering uses the frozen metadata to identify non-paper materials before grouping identities. Examples include searchRxiv search strategies, explicitly labeled attachments, and standalone search templates described as blank or fillable. A paper that studies a template or publishes a study protocol remains eligible. The audit retains the record and the matching evidence.

To regenerate an older export from OpenAlex response journals already saved under `RUN/raw/`, run `finalize.py --session "$RUN" --output-dir "$REPLAY_DIR" --replay-identity` with the project interpreter and a fresh output directory outside the source run. Replay matches the original observation by batch, OpenAlex ID, DOI and title. `results.json.run.identity_replay` records restored observations and unavailable journals. Replay keeps the original snapshot time and judgments and does not replace the original delivery receipt.

Use the receipt's separate research, delivery and total timing. A standalone watcher's receipt measures through its local file delivery; it cannot observe later chat responses or host cleanup. Label this as file-delivery timing, not end-to-end completion. A host adapter that owns those later steps must update the receipt after they actually finish through the Python API `delivery.record_completion(session_dir, receipt, ended_at=time.time(), cleanup=cleanup_summary)`. Import `delivery` from this package's `tools` directory and pass the `finished` receipt for that segment returned by `finish` or published by the watcher. Checkpoints and missing timing fields are rejected. A `timing_update` error with `receipt_persisted: true` means the primary receipt was saved, but its final timing refresh was not confirmed. There is no CLI completion action. This update records elapsed work; it does not extend either deadline. An agent cannot measure work after its own final response without such host support.

If measured cleanup or file publication exceeds the delivery deadline, disclose the overrun; otherwise do not imply that unobserved host work was within the window. Do not call a minute-16 delivery complete within 15 minutes. If no verified complete generation is available, report `delivered: false`, the error and recovery paths, not fabricated paper counts.

Use the user's language for the chat response. Show at most the default 20-paper preview unless requested otherwise. In a standalone conversation, publish the verified `papers.csv` and `metadata.json` as separate file cards from the same delivery receipt; publishing a paper card does not replace either file card. Link the Markdown report, the all-candidate audit in `results.json`, and the run directory for continuation. Use `counts.deliverable_confirmed` for the published list size. If recovery returns `curated_paper_list: false`, label those files as an older candidate audit.
