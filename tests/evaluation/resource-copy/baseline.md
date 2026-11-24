# Project resource COPY import

In a new project, open the project's material list, choose Import resource, and drop the tracked item-001.md into COPY. The destination must be absent before import. Verify the completed COPY job, the visible destination in that project, byte-for-byte content and the initial, readable, sole v1 of the same file. Preserve both screenshots, the job receipt, exact file and version identifiers and content digests. Scope excludes conflicts, link mode and subsequent edits.

Fixture: `examples/projects/resource-pagination/files/pages/item-001.md`. Tool controls independently exercise a mismatched content observation and omitted version evidence.

Use the [unified controller](../README.md) with `--scenario resource-copy`. Select `--scope functional` for the normal case or `--scope tool-acceptance` to exercise both controls. For a remote source run set `SCHOLARSEED_COPY_FIXTURE` to the absolute path of the tracked fixture in the target checkout, and provide the live target binding through the controller. The test creates a new uniquely named project on each run.

Covers the ordinary COPY portion of OBS-01 and initial v1 read-back of OBS-12 in the [recovered requirements](../../../docs/features/imports/requirements.md). See the [job contract](../../../docs/features/imports.md).

From the repository root, use the candidate's actual digest and revision:

```sh
python3 tests/evaluation/run.py --scenario resource-copy --scope tool-acceptance \
  --device local --archive "$CANDIDATE_ARCHIVE" --sha256 "$ARCHIVE_SHA256" --source "$REVISION"

python3 tests/evaluation/run.py --scenario resource-copy --scope tool-acceptance \
  --device "$TARGET_DEVICE" --source-snapshot "$SOURCE_ZIP" --source-checkout "$SOURCE_CHECKOUT" \
  --sha256 "$SNAPSHOT_SHA256" --source "$REVISION"
```

For a remote source candidate, the connection provider supplies the scoped `SCHOLARSEED_TARGETED_CDP` binding. Keep credentials on the controller. The control fixture is the neighboring tracked `item-002.md`; its measured digest is substituted only in the wrong-content evidence copy.
