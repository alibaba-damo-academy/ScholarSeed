# PDF evidence batch

## L1 handoff

After verifying that the product receipt covers every downloaded entry, run the
exact `batch_argv` returned by `stage.py reading`. Do not start a reader agent
or run a separate full-text extractor. If local execution is unavailable, report
a blocked stage, not an unreadable paper.

The batch calls `scholarseed-cli literature l1` for each verified revision. Serve
resolves managed refs internally and retains only paid downloads as run-local PDF
files. It reuses compatible L1; on a cache miss it runs the existing L1 extractor
under the current task authorization. It does not export managed PDF bytes.
The batch is bounded by the product's shared extraction and model limits.

Four program workers retain structured L1 overview, method, results and limitations,
prioritizing their mapped original passages before lexical supplements. Passages
have stable revision-bound IDs, source-attribution hints and neighboring context.
Attribution hints are conservative source cues, not a verified interpretation.
Fields without retained original support remain explicitly ungrounded AI notes.
When L1 cannot be generated, report the stage failure without substituting a
summary. Do not publish intermediate files or source snapshots. Run the returned completion command to validate
`reading-outcome.json` and render `paper_summary.md`. All limits and omissions
are explicit; do not interpret an exhausted excerpt budget as complete coverage.

See [scope and outcomes](../../references/reading-outcome.md) for evidence
limits and [the final-report prompt](../final-report/FINAL_REPORT_AGENT.md) for
same-revision page checks.
