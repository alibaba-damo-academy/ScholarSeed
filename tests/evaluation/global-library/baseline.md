# Open Literature Center and view all papers

| Field | Frozen value |
| --- | --- |
| Scenario | LIT-GLOBAL-OPEN-01, targeted, revision 3 |
| Requirement | [Literature Center navigation](../../../docs/features/literature-center/requirements.md) |
| Input | [User request](./request.txt), [empty workspace, revision 1](../../../examples/workspaces/empty.json) |
| Basis | Global navigation pilot and the corresponding Desktop WebMCP navigation contract. |
| Prerequisites | WebMCP-enabled Desktop candidate, isolated Desktop home, and the existing project workspace on the controller with access to the Driver and Judge. |
| Automated check | From apps/desktop run `node node_modules/@playwright/test/cli.js test --project webmcp --grep '^.*WebMCP opens the literature view$'`. |

Prepare an isolated empty runtime and select Project Center. Capture its selected state before discovery. Send only the request and live tool schemas to the isolated Driver. Invoke its selected operation once in the same window. Preserve the inventory, exact model input, choice and receipt.

Pass requires all three observations on the identified candidate:

1. Project Center was selected before the action.
2. The action completed for the global literature view.
3. Literature Center is selected and **All** under **My literature** shows zero papers with an import entry. Inspect the actual screenshot and accessibility snapshot.

Record the asset commit, candidate source and artifact digest, environment, automated result and evidence for each item. A wrong module or a selected Recent scope fails even when the view is empty. Capture the active sidebar scope and the zero count for All. Missing identity, inaccessible tools or missing terminal evidence leaves acceptance incomplete. Each execution records its initial state and writes to a fresh ignored evidence directory.

## Developer and QA replay

The QA controller owns the test runner, model credentials, Driver, Judge, and evidence directory. The Windows device runs the selected Desktop candidate and exposes its authorized renderer connection. Bind the renderer to the selected source snapshot or built artifact before navigation.

One run covers both development and QA review for the same candidate, device, baseline revision, and scope. Both roles inspect the same verdict and evidence. Rerun after a relevant change or to investigate a specific result. Reuse the development workspace for both roles. Start each run with isolated application data and a new evidence directory. Prepare the controller dependencies. For a local target, extract the candidate at `apps/desktop/out`. Set `DEVICE` to `local` or the leased device ID. Use `SCOPE=functional` for routine verification and `SCOPE=tool-acceptance` to also exercise the wrong page, wrong library scope, and missing terminal controls. From the checkout root:

```sh
python3 tests/evaluation/run.py --scenario global-library --archive "$QA_ARCHIVE" --sha256 "$CANDIDATE_SHA256" --source "$BUILD_COMMIT" --device "$DEVICE" --scope "$SCOPE"
```

The command checks every installed candidate file against the archive, runs the linked automated check, and starts a fresh home for the targeted run. The untouched Project Center must already be selected. In tool-acceptance scope an independent Judge receives the candidate observations and screenshots. Inspect the printed run directory for logs, identity, checks and verdict. Controls are separate from the candidate result: capture Recent within Literature Center and Project Center as two wrong destinations, then evaluate a packet retaining the receipt but withholding terminal observations. With tool-acceptance scope, the deterministic checks and a separate independent Judge invocation must agree on all four results. Each Judge sees only its observations and available screenshots. Expect FAIL for both wrong destinations and INSUFFICIENT for missing terminal evidence.

For a remote device, deliver
`SCHOLARSEED_AUTOMATED_CDP` and `SCHOLARSEED_TARGETED_CDP` to the controller
process through a trusted connection provider. Each value contains the
attested `device` ID, lease-scoped CDP `url`, authentication `headers`, and exact `renderer` URL.
Bind a separate fresh home for each stage, both launched from the same verified
archive. Keep connection material out of evidence files. The controller hashes
the archive and compares each active renderer's entry script against it before
navigation. The launcher must separately attest which archive it started.

For a development run on an existing source-debug instance, use the same
runner with `--source-snapshot "$SOURCE_ZIP"` in place of `--archive`.
Supply the snapshot SHA-256, source revision, device ID, and scope as above.
The controller's targeted binding must identify the live renderer target ID
(`targetId`) and the launched snapshot digest (`snapshotSha256`). Before either stage, the controller compares Desktop sources and startup files with the local workspace, including the Desktop development scripts, Desktop package manifest, root Desktop launcher and its preparation and execution helpers. Inspect `startup-files.json` for the verified startup hashes. Both stages
use that connection. Targeted navigation runs first and records any setup
navigation back to Project Center. The automated stage then exercises repeated
navigation. Evidence identifies this as a source-snapshot run.
