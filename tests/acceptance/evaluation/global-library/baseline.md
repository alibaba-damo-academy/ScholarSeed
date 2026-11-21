# Global library navigation

| Field | Frozen value |
| --- | --- |
| Scenario | LIT-GLOBAL-OPEN-01, targeted, revision 1 |
| Requirement | [Global Literature Center](../../../../docs/features/literature-center/global-library/requirements.md) |
| Input | [User request](./request.txt), [empty workspace, revision 1](../../../../examples/workspaces/empty.json) |
| Basis | Global navigation pilot and the corresponding Desktop WebMCP navigation contract. |
| Prerequisites | macOS development build with experimental page WebMCP, isolated Desktop home, authorized Driver and independent Judge. |
| Automated check | From apps/desktop run `node node_modules/@playwright/test/cli.js test --project webmcp --grep '^.*WebMCP opens the literature view$'`. |

Prepare an isolated empty runtime and select Project Center. Capture its selected state before discovery. Send only the request and live tool schemas to the isolated Driver. Invoke its selected operation once in the same window. Preserve the inventory, exact model input, choice and receipt.

Pass requires all three observations on the identified candidate:

1. Project Center was selected before the action.
2. The action completed for the global literature view.
3. Literature Center is selected and the collection surface shows an empty library with an import entry. Inspect the actual screenshot and accessibility snapshot.

Record the asset commit, candidate source and artifact digest, environment, automated result and evidence for each item. A wrong destination fails. Missing identity, inaccessible tools or missing terminal evidence leaves acceptance incomplete. Development and QA use separate ignored run directories and fresh runtime state.

## QA replay

Use an independent checkout with Desktop dependencies prepared and the supplied candidate extracted at `apps/desktop/out`. Bring the archive into QA storage and supply its frozen SHA-256 and build commit. From repository root:

```sh
python3 tests/acceptance/evaluation/global-library/run.py --archive "$QA_ARCHIVE" --sha256 "$CANDIDATE_SHA256" --source "$BUILD_COMMIT" --controls
```

The command checks every installed candidate file against the archive, runs the linked automated check, and starts a fresh home for the targeted run. The untouched Project Center must already be selected. An independent Judge receives the candidate observations and screenshots. Inspect the printed run directory for logs, identity, checks and verdict. Controls are separate from the candidate result: capture the real Project Center after intentionally leaving the collection as a wrong destination, then evaluate a packet retaining the receipt but withholding terminal observations. Expect FAIL and INSUFFICIENT respectively.
