# Evidence and final report

The program writes a single `reading-outcome.json` with available original
excerpts, structured L1 notes, attribution context, page numbers, PDF revisions
and exclusions. It renders `paper_summary.md` as a short review view with
addressable evidence anchors, or an explicit evidence gap. Neither excerpt selection nor
successful L1 generation implies complete reading.

After the finish decision, the model writes the synthesis body of
`final_report.md` and uses `[@N:e_ID]` sentence markers copied from the catalog.
For example, a claim followed by a valid marker becomes a numbered link to the
matching evidence anchor in a program-rendered local index. Key or high-risk claims
in any section use `!` and receive checks against retained original text and
context, with targeted same-PDF expansion only when insufficient. Ordinary
background citations need no inspection receipts. The program appends references. A strongly
relevant abstract for an unavailable paper may be identified separately as
`[A1]` with explicit abstract provenance; it cannot support a full-text claim.

Only `final_report.md` is published as a final file card. The rendered
`paper_summary.md` and structured `reading-outcome.json` remain in the run
directory for review, archiving and resume, without separate cards or new controls.

只将 `final_report.md` 发布为最终文件卡片；`paper_summary.md` 和 `reading-outcome.json`
仍保留在运行目录供审阅、归档和恢复，不展示独立卡片，不新增展开交互。
