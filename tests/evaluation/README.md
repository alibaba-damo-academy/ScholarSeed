# Functional evaluations

For the paired macOS source builds, see [frozen Desktop checks and coverage](project-search/baseline.md). Run `python3 tests/evaluation/run.py frozen-desktop --help` for the manifest-bound entry point.

Start at the [feature index](../../docs/features/README.md). Select a scenario, the candidate, device and purpose. Development and QA share one report when candidate, environment, baseline, data and scope match.

| Scenario | Baseline | Automated coverage |
| --- | --- | --- |
| global-library | [Open Literature Center and view all papers](global-library/baseline.md) | [WebMCP navigation](../../apps/desktop/tests/e2e/webmcp.spec.ts) and [targeted evaluation](../../apps/desktop/tests/e2e/global-library.targeted.ts) |
| resource-copy | [Conflict-free COPY](resource-copy/baseline.md) | [Ordinary import and v1 read-back](../../apps/desktop/tests/e2e/resource-copy.targeted.ts) |
| project-reopen | [Create and reopen the same project](project-reopen/baseline.md) | [Restart and compare project identity](../../apps/desktop/tests/e2e/project-reopen.targeted.ts) |
| pdf-switch | [Switch between project PDFs](pdf-switch/baseline.md) | [Page visibility and live tool lifecycle](../../apps/desktop/tests/e2e/pdf-switch.targeted.ts) |
| project-question | [Answer using project material](project-question/baseline.md) | [Resource read-back, real answer and session history](../../apps/desktop/tests/e2e/project-question.targeted.ts) |

Run `python3 tests/evaluation/run.py --help` from the checkout root. Select one row with `--scenario NAME` or the explicit five-row suite with `--suite pilot-five`. Both selections use the same scenario implementation. For example, from the checkout root with the approved candidate values:

```sh
python3 tests/evaluation/run.py --suite pilot-five --scope tool-acceptance --device local \
  --archive "$CANDIDATE_ARCHIVE" --sha256 "$CANDIDATE_SHA256" --source "$SOURCE_COMMIT"
```

For the paired frozen macOS builds, run the following once per version. Supply
the matching product checkout, build manifest, archive, and previously observed
project-question evidence directory (including the independent judgment).
The functional replay launches four scenarios and reclassifies the recorded
question from the copied start, terminal and screenshot observations in each
case directory. Each reused case retains the original product identity,
Judge decision and historical Judge input, launch receipt and log (the last
three under `original-judge/`, alongside the complete original packet).
The frozen legacy packets have independently recorded per-case digests in
`project-question/history.json`. New outputs record their verified build
digests and packet checksum. Supply the resulting directory as
`--question-evidence` to replay it again. The runner checks that the prompt matches the
observations and current criteria. Historical logs are excluded from current
run usage. The stale PDF binding
control belongs to the separate tool-acceptance report.

For frozen PDF runs, the selected clean product revision supplies the driver,
classifier and baseline together. To evaluate a separately built fix, pass
`--recipe PATH` with its own full source revision, manifest and Electron
digests. Keep the two historical recipe entries and reports intact.
The default recipe also pins the repaired PDF build at `3e71bf89`. Its
manifest lists regular files under `apps/desktop/out` in sorted path order,
excluding `.DS_Store`, with SHA-256 and repository-relative paths. Run
both PDF scopes separately. Historical question evidence belongs to its
original build and cannot qualify the repaired candidate.

To exercise the question regression, run
`python3 tests/evaluation/project-question/replay.py TOOL_ACCEPTANCE_IDENTITY`
from the asset checkout. It replays the recorded command, replays that
output, then checks that a modified or missing historical decision is rejected.

```sh
python3 tests/evaluation/run.py --suite pilot-five --scope functional --device local \
  --product "$PRODUCT_CHECKOUT" --build-manifest "$BUILD_MANIFEST" \
  --archive "$CANDIDATE_ARCHIVE" --sha256 "$CANDIDATE_SHA256" --source "$SOURCE_COMMIT" \
  --question-evidence "$QUESTION_EVIDENCE"
```

The suite records one row per attempted scenario in `tmp/evaluation/pilot-five/<run>/summary.json`, including elapsed seconds and the per-scenario evidence directory. A later individual rerun has its own report. Keep its candidate and initial state with it when comparing results. Use `functional` for the positive case. Only semantic checks need an independent Judge in this scope. Use `tool-acceptance` for initial adoption or changes to the evidence or verdict rules; it includes the adopted controls and any required independent judgments. The controller prints the ignored run directory under `tmp/evaluation/<scenario>/`. Inspect the candidate identity, checks, independent judgments and original observations together. The final summary.json includes each independent Judge result. During a run, python3 tests/evaluation/report.py RUN_DIRECTORY reports incomplete while required judgments are missing. Review gaps and link affected-check reruns to the original report.

When verifying a previously launched source candidate, pass `--source-checkout` to identify its existing local product sources. The controller still loads the scenario and baseline from its own checkout and verifies the launch receipt, snapshot digest, Desktop sources and startup files before operating the renderer.

For a source suite that restarts the application, set `SCHOLARSEED_BINDING_COMMAND` to the controller's trusted connection provider. The runner invokes it before each scenario with `SCHOLARSEED_DEVICE` and `SCHOLARSEED_SOURCE_SHA256` in its environment. The executable writes the current lease-bound connection object to stdout. The next scenario can then bind the new renderer after restart. Keep connection objects out of logs and run directories.

Source candidates require the full Git base commit in the digest-verified snapshot manifest. A mismatch fails before any page or model call. A legacy build archive binds the tested bytes by digest and records the caller's source claim separately; its verified source commit is null.

## Baseline examples awaiting product decisions

- [Filter and select all papers in Literature Center](library-filter-selection/baseline.md) demonstrates exact set comparison across pagination.
- [Fidelity of a paper quick read](paper-quick-read/baseline.md) separates paper identity and numerical checks from independent semantic judgment.

Both are review drafts. The registered scenario table above lists executable evaluations.

Replay a current report using the argument list in `candidate.replayArgs` from the repository root at `candidate.assetCommit`. Supply the same candidate bytes (adjust the path on another machine), model access and login conditions. A dirty checkout produces a `local-trial` report. Promote a result to shared use by rerunning the affected scenario at the committed revision.
