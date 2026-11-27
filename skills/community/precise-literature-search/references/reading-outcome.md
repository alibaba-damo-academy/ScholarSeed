# Reading scope and outcomes

## Scope

Distinguish an acquired PDF, selected original passages, and complete reading.
Every verified download is handled, but L1 mapping and source anchoring do
not verify a scholarly claim or prove all pages were read. Captions or nearby
text do not validate omitted tables, figures or formulas. An unreadable PDF or
missing evidence must not be replaced with metadata or a different revision.

During final synthesis, verify evidence needed for material claims. If a
specific passage, exact number, table or figure is ambiguous or missing, inspect
only the necessary page(s) in the same authorized PDF after confirming the
recorded SHA-256 revision. If the exact source or content is unavailable, qualify
or omit the claim and state the gap. If the user required complete reading,
do not claim it based on these excerpts; state any remaining coverage limit.

## Manifest-bound outcomes

The batch writes one `reading-outcome.json` with schema version `1.0`,
`evidence_mode: structured`, output language, run ID, search round and SHA-256 of the
download manifest. It contains exactly one row per downloaded paper, including
papers with no readable text, but no failed or skipped downloads. Each row records
the manifest identity, authorized ref or local PDF path, source revision, L1 status, available
parse coverage, and either page-anchored excerpts or an exclusion reason.
`selected_excerpts` covers only the recorded passages. `readable` means usable,
locatable PDF text exists; `completion_outcome: full_text` means the report
uses full-text evidence, not that the PDFs were read end to end.

For a readable managed full text, `file_path` remains null and `ref` must match
the exact product-acquired `paper:` identity and revision. For a run-contained
PDF use its manifest `file_path`; the file must still exist when reading ends.

## Structured notes and sentence citations

Paper rows with `evidence_version: l1-context-v1` contain `l1_fields` with
path, value, group, retained evidence IDs and unresolved source IDs. These are
derived notes, not verified scholarly claims. Results and limitations receive
separate field budgets so keyword-rich background cannot replace them.

Each original excerpt has a stable `evidence_id`, original `source_id`,
page numbers, text, truncation flag and before/after context. `attribution` is
`own_work`, `related_work` or `unresolved`, based only on source cues. A
results-labelled L1 field does not by itself establish own-work attribution.
Never promote a related-work quotation into this paper's experiment, or turn
unresolved attribution into confirmed authorship. Read the actual original
context and preserve conditions, counterexamples and limitations.

The report body cites original evidence with `[@N:e_ID]`, where N and the
full evidence ID come from the supplied catalog. Use `[@N:e_ID!]` for key or
high-risk claims in any section. Completion generates numbered links to
a local evidence index rendered from the active and archived records and appends
references. This uses the workbench's existing same-document anchors; no
separate model-authored reading artifact is needed.

The final-stage `inspect_argv` plus repeated `--source N:e_ID` arguments
returns retained original text and context from the revision-bound record and
records private inspection receipts in the existing stage lease. Only citations
marked `!` require receipts, independent of section layout. All citations still
undergo evidence-ID and revision validation. The author must mark answer-deciding
conclusions, important numbers/comparisons, causal or cross-paper agreement
claims, and claims with uncertain attribution, conflicts or missing conditions;
the validator cannot infer importance or detect an unmarked key claim.

Use the retained original and context first. Add `--pdf` only when they are
insufficient to expand cited pages and nearby context from the hash-matched PDF.
Input hashes remain checked in both modes. Receipts identify `recorded_original`
or `pdf_pages` inspection and do not establish semantic support. Inspect necessary
table/figure pixels when layout matters, and qualify or remove unsupported
assertions. Missing pages or insufficient evidence never justify a successful
full-text claim.

核验按结论重要性和证据风险选择，不按摘要位置或固定数量选择。所有引用均检查证据身份与版本；
决定答案方向的重要结论、数值比较、因果与跨论文一致性，以及归属不明、冲突或条件缺失的结论，
必须标记 `!` 并核验。优先复用同版原文及上下文，不足才用 `--pdf` 补读相关页；依赖布局时另看
表格或图像。回执只记录读取方式，不证明语义支持，程序也不能识别未标记的重要结论。

## No readable full text

When current and archived outcomes have no readable papers, the program still
records and renders the evidence gap. Offer the same finish/refine review.
On finish, write a limitations report with `## No readable full text` in English
or the Chinese heading required by the validator. Explain why no full-text
answer can be established. Apply the abstract-alert rules separately, never as
full-text support. Do not use numbered citations; the program appends an empty
references section. Existing legacy runs keep their original format.
