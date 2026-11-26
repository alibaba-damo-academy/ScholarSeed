# Final-report module

## Responsibility

After the interactive user or auto host finishes report review, the model writes the
answer body of `final_report.md`. The synthesis uses the run's evidence records, confirmed intent, later
search/report-review feedback, and paper metadata. Full-text evidence remains
primary; highly relevant unavailable papers may appear only as explicitly
labeled abstract-level alerts. The module does not search for or download new
evidence.

## Invocation

Run `stage.py report` after the finish decision. Follow its prompt in the current
agent or one optional executor, writing `final_report.md`. Execute the returned
completion command; it validates input hashes and generates the references,
or the honest zero-full-text report, before marking the run complete.

## Boundaries

- Treat `intent.json` as the question and scope source; preserve the original
  request and all interactive user-confirmed or auto-delegated changes.
- Treat prior `review.json` feedback as refinement priorities, not evidence.
- Ground scholarly claims in the structured evidence, including archived iterations.
  Supplement ambiguous claims from needed pages of the same PDF.
- Use a nonempty abstract from a selected, non-placeholder, unavailable paper
  only for a high-relevance reminder under the strict `[A#]` protocol in
  `FINAL_REPORT_AGENT.md`; never substitute it for unreadable full text.
- Do not cite an excluded, unreadable, metadata-only, or placeholder paper as
  full-text evidence.
- Use sentence evidence markers from the supplied catalog. Inspect the
  original sources of key or high-risk claims marked `!` in any section with
  the supplied command. Reuse retained text and context first; add `--pdf`
  only for evidence gaps. Completion checks receipts and generates numbered links
  and references; it does not establish semantic correctness.
- Keep `[A#]` abstract alerts in their dedicated section immediately before the
  final reference list, with a blank line between entries; do not place them in
  the numbered full-text references.
