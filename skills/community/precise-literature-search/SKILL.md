---
name: precise-literature-search
display_name_zh: 精确文献检索
description: Iteratively search a precise research question, present candidate papers for review and selection, download authorized full texts, verify PDFs, and synthesize evidence grounded in the verified files. Use when the user emphasizes finding specific papers to answer specific research questions that may need fulltext screening. It may run unattended when explicitly requested after this skill is selected. Do not use when the user primarily wants an autonomous narrative literature review, asks broad research questions, or simply wants to download specific papers. The host must be a ScholarSeed product session, where full-text acquisition and reading happen only through the host-authorized `scholarseed-cli` CLI, so other hosts cannot download or read full texts.
description_zh: 围绕明确的研究问题开展迭代检索，展示候选论文供审阅和筛选，下载具有访问授权的全文，核验 PDF，并基于已核验文件中的证据形成综合分析。适用于用户强调查找特定论文来回答可能需要阅读全文才能回答的具体研究问题。选定本技能后，用户明确要求时可无人值守运行。如果用户的主要需求是自主撰写叙述性文献综述，提出宽泛的研究问题，或者下载具体文章，则不应使用本技能。宿主必须是书深（ScholarSeed）产品会话：全文获取与阅读只通过服务进程内的 `scholarseed-cli` 产品工具完成，其他宿主不能下载或阅读全文。
version: "2026.11.26+cli.12"
---

# Precise Literature Search

Turn a research question into relevant papers and an evidence-based answer.
Clarify the research intent, search scholarly metadata and the public web,
review candidates, retrieve authorized full texts, and synthesize the verified
evidence into a cited report. Support interactive review and explicitly
requested autonomous execution, with saved artifacts for refinement and resume.

## Conversation intake

This skill owns its retrieval-specific clarification and confirmation; do not
run the host's general research clarification loop first. Preserve the original
request and actual user answers. Summarize explicit topic, dates, count, paper
types and hard conditions, leaving optional fields unspecified. Follow
[intent clarification](modules/intent/clarification.md) for the question contract.

## Before starting

Before initializing the run or asking a scope question, send a standalone
user-visible duration notice. Do not leave it only in reasoning or a plan.
Tell the user in their language that precise literature search may take a while
because it involves multiple retrieval and evidence checks. Adapt that one notice
to the work actually requested, not the length of the message. A narrow topic
with a few requested records and no full-text synthesis is usually quicker.
A large requested set may take longer because more papers need screening.
A multi-part question requiring cross-study comparison or full-text evidence
may take substantially longer; if the set is also large, mention both drivers.
When scope is unclear, keep the general notice. Use relative expectations rather
than promising a duration or a result count. This notice does not change the
requested scope, mode, result limits, or authorization. Give it as information,
not a question; continue to the applicable path without waiting for a reply.

Proceed to Phase 0–1 without asking whether to begin, whether the skill was
selected explicitly or applied automatically. Starting does not confirm the
research scope or authorize auto mode, result acceptance, or downloads. Keep
the later checkpoints unchanged.

## Complete workflow

| Phase | Agent action | Script / next checkpoint |
|---|---|---|
| 0. Start | Save the original request; choose interactive or explicitly delegated auto mode | `stage.py start` → run directory, intent draft, next command and this turn's task activation request |
| 1. Resolve scope | Edit the generated draft; state a clear scope or ask about a material retrieval fork | Execute the returned search command once scope is resolved |
| 2. Search | Follow exactly one mode prompt; collect and screen evidence | `stage.py search` → stage token, prompt and commands; `complete` → candidates |
| 3. Review | Show real candidates, relevance and limitations | Refine with feedback, stop at metadata, or accept candidates |
| 4. Select and download | The product authorization card carries the exact download subset; download only that scope | `authorize-download`, then the card and the bridge `acquire` tool call, then `download`; resolve or explicitly skip failures |
| 5. Read | Build source-anchored evidence for verified PDFs under product authorization | `reading` → one program batch; `complete` → rendered review summary |
| 6. Finish or refine | Show summaries; ask whether to finish or revise | `report` and `complete` → final answer, or `refine` → Phase 2 |

Interactive is the default. Auto mode requires an explicit request for automatic,
unattended or no-interaction execution. It delegates research choices within the
confirmed scope, records decisions, uses `PAPER_DL_MODE=autodev`, and skips access
interventions. Both modes connect paper-dl to ScholarSeed's embedded browser
over a lease-scoped CDP connection with an independent persistent login profile.
Never launch Chrome/Edge or route these downloads through Serve; auto mode does
not launch headless Chromium. See [browser lifecycle](references/download-runtime-maintenance.md)
([中文](references/download-runtime-maintenance_zh.md)).
Silence or ordinary acknowledgement is not auto authorization.

## User-facing language

Keep skill instructions in English. In conversation, use the user's language
and describe actions rather than internal stages. Use these aligned labels:

| Internal concept | English | 中文 |
|---|---|---|
| tier 1 | Core matches | 核心相关 |
| tier 2 | Broader matches | 拓展相关 |
| tier 3 | Supporting references | 补充参考 |
| Evidence reading | Read the full texts to check information relevant to your question | 阅读全文，核对与研究问题相关的信息 |
| Metadata | Paper titles, abstracts and bibliographic details | 标题、摘要等论文信息 |

Do not use internal terms as unexplained question labels. Generated search
reports use bilingual group headings; conversational summaries use the matching
label in the user's language. Keep numeric `tier` fields unchanged in
machine-readable artifacts.
These groups describe relevance, not verified findings or paper quality.
When referring to a subset, give its actual count and displayed paper numbers;
never copy an example count or show “Tier 1 (1–12)” as a user-facing option.

## Paths

For a new run, SESSION_DIR is the actual selected conversation output directory, shared with other skills in that conversation. Keep all persistent files generated by this skill, including feedback, search results, reading evidence and final reports, in `SESSION_DIR/.precise-literature-search/runs/<run-id>/`. This is the complete run package, not a process-only folder; do not add an outer work/ layer. Do not change cwd or copy reports to the conversation directory's outer level. Before start returns the run directory, a newly authored UTF-8 request may be staged in a uniquely named file under `SESSION_DIR/.precise-literature-search/`; create that parent if needed. After verifying the run's request.txt matches it, remove only that task-created staging file. Never move or delete a user-supplied input. Product-managed full texts stay in product-owned storage; the run records their authorized references and revisions, not PDF copies. For an existing run, use its recorded run directory and activation request, including the previous session work/ layout and the legacy cwd-level layout; do not move, copy or reinitialize it. Internal run subdirectories such as search/round-NNN/work/ keep their existing meanings. SKILL_DIR is the absolute directory containing this file. Use absolute paths for bundled tools.
WORK_DIR is the current working directory.

### Product Python

Start and resume this Skill with `scholarseed-skill-python`, the host-provided
launcher for the bundled Python 3.11+ runtime. Do not select a system Python,
Homebrew Python, `py`, or a repository/Skill `.venv` yourself. The stage runner
supplies `PLS_PYTHON` and executable commands from its active product interpreter;
use those values unchanged in stage handoffs and subagents. Do not reuse an
interpreter chosen manually in an earlier attempt.

By default the download adapter runs that same Python with `-m paper_dl`, not
the `paper-dl` console script, whose shebang may reference the build machine.
Do not set `PAPER_DL_EXECUTABLE` or `PAPER_DL_ROOT` as an automatic workaround.
Honor an external downloader only when explicitly selected by the user; if an
inherited override has unclear provenance, report it and ask before changing it
or continuing. A successful external override does not verify the product path.

If the product launcher, `paper_dl`, or another required dependency is missing,
stop the affected stage and report the failing command and error. Do not install
dependencies, switch interpreters, or invoke a discovered `paper-dl` launcher.
For native PowerShell syntax, follow [the Windows guide](references/windows.md).

### Product task identity

serve authorizes full-text operations only for a turn whose product task identity it
verified itself. Every `stage.py` command returns `task_activation`: the exact
`scholarseed-cli` request for this run. Call that tool with the request unchanged
once per turn, before the first `literature` or `pdf` operation of that turn. The
lease belongs to the turn that activated it, so a resumed run activates again.

Do not compute the request yourself, change its fields, supply a different `run_id`,
or invoke a bridge command in a subprocess: serve re-reads the run's binding file and
checks it against its own skill inventory, and rejects any mismatch. When a
`literature` or `pdf` call returns `fulltext_authorization_task_required`, activate
the lease and retry the same call. If activation itself fails, stop and report the
returned reason; never claim full-text results without it.

## Agent delegation

The current agent decides whether to use subagents based on task size,
context load, and opportunities for parallel work. Do not delegate by default.
Use subagents when the expected benefits of context isolation or parallel
execution outweigh startup and handoff overhead.
The PDF evidence batch is program-driven; do not start reader agents.


## Phase 0–1: start and resolve scope

```bash
scholarseed-skill-python "$SKILL_DIR/scripts/stage.py" start \
  --work-dir "$WORK_DIR" --session-dir "$SESSION_DIR" --request-file "$REQUEST_FILE"
```

Add `--auto-delegated` only when explicitly requested. Start returns `run_dir`,
`intent_file` (a complete, unconfirmed draft), `task_activation` (see Product task
identity) and an executable `next_command`.
Edit that file from the user's request: restate the intent and fill supported
criteria; leave unspecified values empty or null. The copied request is a draft,
not an inferred scope. Follow [intent clarification](modules/intent/clarification.md)
before discovery. If scope is clear from the request, send a short user-visible
scope statement before the search command, as a statement rather than a question.
Do not put it only in a plan, tool call, or reasoning. If the duration notice
already states that scope, do not repeat it. Proceed without waiting using
`confirmation_source: request_clear`.
If plausible interpretations would materially change results, ask only about
the concrete fork and wait for the answer. Once it resolves the scope, proceed
with `confirmation_source: user_explicit`; do not ask for a second confirmation.
Reuse explicitly confirmed scope and handle delegated intent as described in
the clarification procedure. Set `confirmed: true` only once scope is resolved,
then run `next_command`. This does not authorize result selection or downloads.

## Phase 2: search

Choose `balance` by default; an explicit choice wins:

- `balance`: one entity-resolution, PaperHub and citation iteration; default
  60-minute ceiling, at most 20 eligible papers, no result-count or tier quota.
- `fast_mock`: one-paper quick search for explicit quick requests or smoke tests;
  it still retrieves real scholarly records.
- `full`: entity/probe planning with up to eight adaptive iterations.

```bash
scholarseed-skill-python "$SKILL_DIR/scripts/stage.py" search \
  --run-dir "$RUN_DIR" --intent "$INTENT_FILE" --profile balance
```

Optional `--max-results` and `--time-budget-seconds` respect mode/user limits.
Read only the returned prompt. Use returned commands and inputs; balance starts
with `worker_context_command`, which already includes its paths and local stage token.

When the mode needs Web, discover the current executor's available capability via
[Web search capability](modules/search/DECISION_INPUTS.md#web-search-capability), then
record actual queries, durations, statuses and raw results through the mode's
recording command. This is retrospective accounting: local scripts cannot
intercept Web providers or enforce their call counts. Replaying saved results is
idempotent; classification repairs are not new searches. On resume, reuse saved
outcomes. Research-stage tokens, state and deadlines still apply. If Web fails
or is unavailable, preserve the failure and coverage limitation; never invent results.

Assess candidates against the full intent before tiering. The agent may select
promising papers for reading even when some clues remain unverified. Explain the
selection and remaining uncertainty; per-criterion proofs and metadata quotes
are optional. Selection is a candidate handoff, not confirmation of the answer.
Reuse bounded views and valid cached findings; never pad results to fill a count.
In balance, if no useful in-scope candidate exists, up to three separately labelled
related papers may be shown; these alternatives are not download choices.

Execute the returned `complete_command` after the search output is ready. It
validates the saved inputs, results and stage token before changing run state.

## Phase 3: review or refine

Before asking the user to select papers or a download scope, publish the completed
search round in a ScholarSeed conversation. After the search `complete_command`
succeeds, activate this turn's task lease and call the `scholarseed-cli` CLI with
`{"capability":"literature","operation":"result","request":{"run":"<actual run directory relative to the session working directory>","checkpoint":"search"}}`.
Use this checkpoint only for this active skill's run under
`.precise-literature-search/runs`, never for an `agentic-search-results` directory
or another skill's output. The checkpoint is mandatory and must not be omitted
from the request.
This existing checkpoint publishes the current `search_report.md` and `metadata.json`
referenced by `state.json`, and displays the literature search-result card; it does
not request full-text authorization. Require `ok: true` and a non-empty `card_id`
before claiming delivery or continuing to download choices. On failure, preserve
the run, report the delivery failure, and do not proceed to download selection.
Do not rerun retrieval to repair publication or defer this step to `checkpoint=selection`.
Outside ScholarSeed, when the bridge is unavailable, present the candidates and
local report path without claiming a product card exists.

Present numbered candidates with title, identity, access status, tier, relevance
and a concise summary of the available evidence. State source failures, coverage
limits and details still needing full-text verification. A promising candidate
can proceed to authorized download without proving every clue at search time.
Allow refinement, metadata-only stopping or acceptance. Do not infer download
permission from accepting the candidate set.

When the user explicitly requests full-text evidence and relevant candidates are
available, continue to Phase 4 in the same turn. If the user asks to review
first, share the results and wait for feedback.

Distinguish the user's requested outcome without adding a mandatory question.
Use the user's language for any labels. The English examples describe the
same choices in every language:

- “Paper list only; finish this task”: prepare the candidates
  and relevance explanations, close the run with `metadata-only`, then deliver the list.
- “Continue with abstract-based analysis; do not read full texts”:
  prepare an answer from the available titles and abstracts, with paper identities
  and an explicit “Full texts not read” limitation in the user's language. Close the run with
  `metadata-only`, then deliver that answer in the final response. The command closes
  saved workflow state, not the obligation to answer; do not leave the run at
  `REVIEW_PENDING` when ending the turn. Do not enter the PDF reader/final full-text
  report flow, invent page citations, or label this answer as full-text verified.
- “Select papers and continue to full-text reading”: use the existing product authorization card below;
  do not add another download-scope or reading-confirmation question.

Do not call either no-full-text outcome “Stop at metadata” or its equivalent in
the user's language. Follow a clear request directly; clarify only when it is
unclear whether the user wants a list or an answer.

For refinement, save concrete feedback and run `stage.py refine --run-dir
"$RUN_DIR" --feedback-file "$FEEDBACK_FILE"`, then `stage.py search --run-dir
"$RUN_DIR"`. The mode and feedback carry forward. A material scope change needs
an updated confirmed `--intent`. In interactive mode, only after the user explicitly
confirms the new scope, set `confirmed: true` and `confirmation_source: user_explicit`.
Use `confirmation_source: auto_delegated` only when initial auto delegation was
recorded. An explicit mode change uses `--profile`.
To stop before downloads, use `stage.py metadata-only --run-dir "$RUN_DIR"
--decision-source user_explicit`.

## Phase 4: authorize and download

Before writing an intermediate download-request file (for example, `$RUN_DIR/work/acquire-papers.json`), create its parent directory if it does not exist.

Present the candidate list with identity, access status, tier and relevance.
The product authorization card carries the download subset selection; do not
ask a separate scope question and do not infer download permission from
accepting the candidate set. Some sources need login, subscription or human
verification. Use arXiv/non-arXiv in messages;
`download_open` and `download_paid` are the two internal route fields.

Save the proposed candidates to `selection.json`, bound to the current round's
`metadata.json`, as described in [selection input](references/integration-contracts.md).
The search worker's `search/round-NNN/work/selection.json` is a ranked search
artifact, not the authorized download subset. Pass the proposed candidates to
`stage.py authorize-download`; this validates and registers the run-level
`selection.json`. In a ScholarSeed conversation, activate this turn's task lease
(see Product task identity), then publish that registered
selection with the product-owned `checkpoint=selection` flow. The skill stage is
preparation, not the product authorization decision. Do not start either download route
until the product checkpoint returns `authorization.disposition=authorized`.
A rejection, publication failure, or interruption ends the current turn immediately
and preserves the run for resume.
On a later product continuation after rejection, follow its instruction to answer
from titles and abstracts, as described above; rejection is not a request to
terminate the research task. Never retry authorization without a new user request.

Keep waiting on the blocking checkpoint until it returns; keep the existing
plan unchanged while waiting and continue in the same turn only on authorization.
Before starting a user-confirmed replacement download scope, settle the existing
plan steps that belong to the superseded batch whose work has actually returned.
For a returned batch with successes and unresolved failures, use the existing
`partial` execution action with those observed results and the user's replacement
as its reason, before starting the new acquisition. Preserve the real failures;
do not mark the old batch successful or repeat it just to update its plan.
New authorization does not prove an older downloader stopped: leave genuinely
running work and unrelated parallel steps unchanged.
The product owns the `精准检索授权` interaction, including the download subset
chosen on that card. Do not call `literature authorize` for this task or ask a
separate reading-confirmation question; acquisition and reading remain behind
the card's decision.

```bash
scholarseed-skill-python "$SKILL_DIR/scripts/stage.py" authorize-download \
  --run-dir "$RUN_DIR" --selection "$SELECTION_FILE" --decision-source user_explicit
```
Then call the `scholarseed-cli` CLI with `{"capability":"literature","operation":"result","request":{"run":"<actual run directory relative to the session workdir>","checkpoint":"selection"}}`. Its `authorization` carries `disposition` and `granted_refs`: the `paper:<id>` subset that serve derived from the user's persisted card decision — never guess or invent it. Only after it returns `authorization.disposition=authorized`, call the `scholarseed-cli` CLI with `{"capability":"literature","operation":"acquire","request":{"run":"<same run directory>","papers":[{"paper_id":"<id>","identifier":"<arxiv id or doi>","identifier_kind":"arxiv","title":"<title>"}]}}` for every paper in `granted_refs` — serve acquires by arXiv id or DOI — at most 5 papers per call, batching the rest. For each paper send its arXiv id with `"identifier_kind":"arxiv"` when it has one, otherwise its DOI with `"identifier_kind":"doi"`; do not filter the granted subset by access metadata. Save the acquire response verbatim as `downloads/acquire-result.json` in the run directory — never rewrite, hand-author or fabricate it; when several batches were needed, carry every batch's reported entries into that one record unchanged. Then run `stage.py download`, which treats that record as untrusted input: it shape-checks it, asserts it never exceeds the confirmed selection, and binds the managed entries into `downloads/manifest.json`. Never fetch full-text bytes inside the sandbox. A paper the record never mentions — because it is outside the granted subset or has no arXiv/DOI identifier serve can fetch — is recorded as a terminal `skipped` entry: it is never routed to a downloader and no full text may be claimed for it. No PDF copy is written into the run directory; serve re-verifies every managed entry against its own object map at the delivery checkpoint.
```bash
scholarseed-skill-python "$SKILL_DIR/scripts/stage.py" download --run-dir "$RUN_DIR"
```

If the checkpoint returns `literature_result_selection_not_prepared`, run the
preparation command once with the already confirmed selection and retry the same
checkpoint. Do not substitute the worker selection, change scope, or bypass the
product gate.

Authorization binds current IDs, selection, metadata and round. Changed inputs
require a new decision. In auto mode use `auto_delegated` for decision-source;
the script accepts it only when initial delegation was recorded.

The paper-dl per-paper deadline is 120 seconds in both modes, including internal
resolution, requests and browser waits. Overrides may shorten, not extend it.
Worker cleanup and batch/browser setup are separate overhead, not another
per-paper download budget. Do not automatically retry a timeout.

Before the first download, explain once: a host stop control may leave the
background downloader running; send “stop download” (or its language equivalent)
to cancel it. On cancellation, interrupt the original active command, verify its
child processes stopped, then use scoped browser cleanup. Do not merely stop
polling, kill by process name, or close a browser another run may now own.

At `PAID_DOWNLOAD_PENDING`, obtain separate confirmation for the granted non-arXiv
batch. When offering a channel choice, put the permission notice first in the
**browser retry option's description**, before the user selects it. In Chinese:
“该命令需完全访问权限以启用内置浏览器下载交互。此权限作用于整个会话，选择此项不会自动开启。”
Use the equivalent in the user's language. Keep the option to skip and read
verified papers available without a permission change. Selecting browser retry
confirms only this batch; it does not grant host approval. After confirmation, submit only
`scholarseed-skill-python "$SKILL_DIR/scripts/stage.py" download --run-dir "$RUN_DIR" --confirm-non-arxiv`:
- If the current sandbox restricts the Desktop loopback connection, request the
  host's native one-command approval on the **first** invocation of the bundled
  downloader (Codex: `sandbox_permissions="require_escalated"` with a justification
  naming this batch and the embedded browser). Do not run a failing probe, repeat
  the download confirmation, or request a persistent command rule.
- If already permitted, including in full access, run normally. Never request
  elevation for a custom downloader. If approval is required but unavailable or
  denied, leave the batch unstarted and report that the verified papers remain available.
- If that one-time approval **succeeds** but the launcher reports
  `bridge_context_unavailable` before the download starts, stop; do not repeat
  the approval. Tell the user they can keep their current permissions and use
  the verified papers, or manually switch this session to **Full Access**
  (完全访问) and ask to retry. Full Access broadens permissions for the whole
  session, not just this command. Never switch it for the user, suggest it
  after a denial, or retry automatically.

A terminal `skipped` paper outside the grant is never retried. The downloader
receives one DOI or article URL per input line.

Run and monitor one download command without providing terminal input. Relay new
progress and remind the user only when a live action is reported. For CAPTCHA,
wait for paper-dl to detect clearance. During the end-of-batch login phase, the
side browser shows the current publisher group and accepts the user's retry or
skip choice. The adapter forwards only that prompt's choice to the original
process, enforces separate login wait limits, and closes stdin at the finish prompt.
Never automate publisher login, verification, or access decisions.

Report unresolved papers with the article URLs, together with the verified PDF
count. Read `stage.py status` after a nonzero download exit before reporting.
Report `browser_release=released` as closed; otherwise say release was not confirmed.
Do not infer browser state from stdout or the downloader exit code. If any fail, offer manual retry or explicit skip with
[download recovery](scripts/download_recovery.py); wait for the user's choice
before acting. Preserve verified PDFs and use the same run for retries.

Report computed acquired/selected counts and unresolved counts. Give the actual
run-local PDF paths when requested; never expose managed-store object paths.

### Managed full text

Acquisition keeps authoritative managed bytes in Serve, not as copies in the run. It does not add entries to the library. For library actions and BibTeX export, direct the user to the existing research results.

## Phase 5: read verified full texts

After the product full-text authorization (or recorded auto delegation):

```bash
scholarseed-skill-python "$SKILL_DIR/scripts/stage.py" reading \
  --run-dir "$RUN_DIR" --decision-source user_explicit
```

Resolve or explicitly skip failures first. Activate this turn's task lease before
the first bridge call of the turn (see Product task identity). Follow the
shared [reading outcomes](references/reading-outcome.md) contract. Call the
`scholarseed-cli` CLI with
`{"capability":"literature","operation":"receipt","request":{"run":"<run directory>"}}`
to confirm this turn's authorized scope (`disposition` plus granted refs). Do not
start the L1 batch unless the grant covers every downloaded paper in the manifest.
The host's L1 service uses the bundled `literature-review` processing-model
configuration; that Skill must be installed, but must not be invoked for this step.
Follow the [L1 handoff](modules/pdf-reader/MODULE.md#l1-handoff). Run the
returned `batch_argv` once, then the stage completion command. Do not launch a
reader agent, re-extract all PDFs, or write reading reports with a model.
The program writes structured L1 notes, mapped original passages and neighboring
context into the manifest-bound `reading-outcome.json`, then renders a concise
`paper_summary.md`. Preserve own-work, related-work and unresolved attribution.
Show the evidence coverage and gaps,
not a generated per-paper narrative. If there is no verified full text, the
script records it without running a batch, and no separate reading-confirmation question is asked.

## Phase 6: finish or iterate

After an explicit finish decision (or recorded auto delegation):

```bash
scholarseed-skill-python "$SKILL_DIR/scripts/stage.py" report \
  --run-dir "$RUN_DIR" --decision-source user_explicit
```

Follow its prompt and returned completion command. The model writes only the
cross-paper answer body of `final_report.md` using sentence evidence citations.
Use the returned `inspect_argv` for key or high-risk claims marked `!`, not every
opening-answer citation. Reuse original text and context; add `--pdf` only for gaps.
The [final-report prompt](modules/final-report/FINAL_REPORT_AGENT.md) defines the
source checks and citation syntax. The program renders links and references. Preserve the
[reading scope and gaps](references/reading-outcome.md) in the answer.

In a ScholarSeed conversation, `complete --stage final-report` validates the run
but does not itself deliver the files. After it succeeds, publish the terminal
artifacts through the product-owned checkpoint, with this turn's task lease active
(see Product task identity) and using the actual run path relative
to the session working directory:

Call the `scholarseed-cli` CLI with `{"capability":"literature","operation":"result","request":{"run":"<task_activation.request.workspace>","checkpoint":"final"}}`.

The checkpoint validates the retained evidence files but snapshots and publishes
only `final_report.md` as the final artifact. Claim delivery only when it returns
`ok: true` and the final-report artifact reference. Keep `paper_summary.md` and
`reading-outcome.json` in the run directory for review, archiving and resume;
do not publish them separately, add evidence-expansion controls or create
outer-level copies. A resumed legacy run retains its existing `read_report.md`
internally as well. On failure, preserve the completed run, report that delivery
failed, and do not say the report is available in ScholarSeed. This checkpoint is separate
from the literature search-result card and does not republish intermediate files.
Web provider JSON under the search round's `work/results/` is internal evidence;
retain and register it, but never publish it as a file card at any stage.


If the user refines, return to Phase 3. In auto mode refine only for a concrete
gap and a different retrieval direction; stop when further work is unlikely to
add useful evidence. Preserve source limitations, including no-answer outcomes.

## Resume and errors

When asked about authorization, check the selection response from this turn or
activate the turn's lease and query `literature receipt` for the same run.
Describe only the current authorization status, any granted papers, and whether
the user can act now. Only a product-confirmed open request is actionable.
Publishing results, preparing candidates, or a `pending` receipt alone does not
establish an open request. Both checkpoints' `card_id` values identify search-result
cards. The full-text request is a separate interaction. Never describe it as
part of a result card. Leave out internal IDs, historical or inferred card
locations, and offers to send another request. If the request failed, report
the actual error. A location question does not start or retry a request.

ScholarSeed observes the run artifacts and may interrupt an unauthorized download.
If its continuation message grants authorization, resume the saved run immediately
after candidate selection without searching, selecting or asking for authorization
again. Re-activate this turn's task lease and read the product receipt for the
authorized subset before acquisition. If the continuation rejects authorization,
read no full text; any permitted metadata-only response must be labeled
`未读取原文`. Never treat this authorization pause as a skill failure or bypass it
through another download or reading route.

Use `stage.py status --run-dir "$RUN_DIR"` for counts/paths, and `stage.py resume
--run-dir "$RUN_DIR" --token "$STAGE_TOKEN"` for an interrupted stage. It retains
the request, plan, deadline and input bindings. Stop an optional executor before
resuming locally. To abandon its stage, first stop the active command/executor,
then `stage.py cancel --run-dir "$RUN_DIR" --token "$STAGE_TOKEN"`; a later resume
returns a new token. Never clear files or edit hashes to force recovery.

Keep successful outputs when a command fails; correct only the failed output
and retry completion. Relay [progress](references/progress.md) changes and quiet
20-second heartbeats without repeating unchanged reports. Consult
[workflow states](references/workflow.md) for transition diagnosis, or
[integration contracts](references/integration-contracts.md) for exact file shapes.
