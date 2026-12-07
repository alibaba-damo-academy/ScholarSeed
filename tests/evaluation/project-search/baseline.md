# Frozen macOS Desktop comparison

Use the same clean evaluation asset commit for both runs. The reference is
`16d6dc40b71dd55a89e58f8661f4a89bc4d5ed9d` and the candidate is
`8e6ec00688f86d54a5b6f14d7f46badbfdf9bb24`. The paired pilot established
the two project search entries in real macOS windows. The runner verifies the
frozen build manifest and files before launching Electron. Supply the matching
local source build with its pinned Desktop dependencies and Python environment.
Install the Xcode Command Line Tools for `swiftc` and grant Screen Recording
permission to the terminal that captures the native Desktop window.

```sh
python3 tests/evaluation/run.py frozen-desktop --source-checkout "$PRODUCT_CHECKOUT" \
  --source "$PRODUCT_COMMIT" --build-manifest "$BUILD_MANIFEST" --scope tool-acceptance
```

The default [freeze recipe](frozen.json) pins both builds. For another comparison,
pass `--recipe PATH` to select a reviewed JSON file keyed by full Git commit.
Each entry pins the manifest and Electron executable with `manifestSha256`
and `electronSha256`. Freeze these values independently before replay. The
evidence directory retains the exact recipe bytes and their SHA-256 digest.

Each invocation creates a private profile, home and workspace. Keep the printed
run directory, including identity, observed requests, native window identity,
screenshots, per-ID summary and any startup or teardown errors. Compare rows
only after checking their evidence. A missing receipt leaves the row insufficient.
Use tool-acceptance for changed criteria. Each passing observation is also
checked with one conflicting field and one missing field in separate control
inputs. Use functional to replay only the real positive paths.

| Required ID | Isolated data and action | Terminal observation |
| --- | --- | --- |
| search-button | Create OrbitPilot-F7B and OrbitPilot-Control. Give both a resource named OrbitPilot-F7B-button.md. Search via the sidebar and select the hit. | Request has the target project ID and one matching resource. The selected tab shows the target heading, OrbitPilot F7B Button Target. |
| search-shortcut | Keep the first tab open. Press Command-K and select OrbitPilot-F7B-shortcut.md. The control project has the same name and a different heading. | The scoped request matches the second path and the newly selected tab displays OrbitPilot F7B Shortcut Target. |
| workbench-navigation | Return from the project workspace to Project Center and select the target project again. | The center shows its project card and the reopened workspace identifies the selected project. |
| notification-reopen | In the isolated profile, toggle notification sound, close settings and reopen Notifications. | The preference file and reopened switch both contain the inverse of the initial value. |

The [pilot-five suite](../README.md) retains five required IDs and its own
candidate provenance and replay arguments. Run each applicable check using
`--scenario ID` or the complete selection with `--suite pilot-five`.
The project-question scenario requires authorized product model access. Record
missing access against that row. Use the scenario's own recipe and terminal
criteria for global-library, resource-copy, project-reopen, pdf-switch and
project-question.

## Source mapping and limits

The [preview feature index](../../../docs/features/README.md) identifies the
Literature Center and Project Center. Its catalogue, resources, imports, PDF
and conversation references inform the five existing cases. The historical
6f7072e8 checklist and gallery predate both builds. Keep the following links
at outcome granularity when computing coverage.

| Source | Mapping and applicability |
| --- | --- |
| RE-072, WS-011 | Both search rows cover selecting a project file. Task, literature and asset hits remain conditional on matching data. |
| WS-011, SY-009 | workbench-navigation covers returning to the center and reopening the project. Other activity routes need their own terminal facts. |
| SY-025, preview AccountPanel and candidate assistant/notifications/Page | notification-reopen covers sound persistence. SY-023 and SY-024 cover operating-system settings and unread notifications respectively and require separate inputs. |
| RE-001, RE-056 | global-library and pdf-switch cover the all-papers view and bound reader page. Other categories, text search and annotation are separate outcomes. |
| Project resource, import and conversation requirements | resource-copy, project-reopen and project-question keep their own data, persistence and semantic checks. |
| Library filter selection and paper quick read | Drafts pending adoption. Keep outside the required denominator. |
| assembly-search-removed | Conditional engineering control on a separately built candidate with `searchFeature()` removed from the composition root. Both search triggers disappear and Command-K leaves the panel closed. |
| assembly-notifications-removed | Conditional renderer control. Removing the active Notifications contribution returns to General. Re-registering it restores its original navigation position. |
| Windows, installers and release | Excluded from this frozen local macOS comparison. |

The historical gallery's 03-home, 13-project, 14-search, 20-settings-notifications
and 42-workbench-new-tab identify starting surfaces for the four new rows.
07-library, 16-project-library, 35-pdf-import and 36-library-populated identify
related pilot-five surfaces. The gallery supplies no terminal result for the
frozen builds.

### Remaining historical coverage

Use the original individual IDs within each range. A partial mapping above
adopts only its stated outcome. The 269 historical checks describe a broader
inventory than the nine required replay rows. For change evaluation retain the
following conditional groups and select the individual checks whose entry or
dependency changed. Record selected IDs without evidence as INSUFFICIENT.

| Historical IDs | Conditional entry or input |
| --- | --- |
| WS-001–022 | Project listing, forms, navigation and resource tree with matching projects and files |
| WS-023–058 | Conversation, history, interruption and human input with authorized model and session |
| WS-059–082 | Scheduled tasks, memory, skills and connectors with corresponding local configuration |
| WS-083–087 | Artifact directory containing session-labelled outputs |
| RE-001–042, LD-001–009 | Literature collections, attachments, experiment records, discovery and review data |
| RE-043–061 | Document tabs, native editors, PDF navigation and annotations with suitable files |
| RE-062–076 | Browser, Canvas, scoped search and translation with relevant resources |
| SY-001–021 | First launch, sign-in, activity routes and account surfaces |
| SY-022–058 | Preferences, translation, memory, model and browser configuration |
| SY-059–079 | Storage, archives, version and feedback with corresponding authorization |
| SY-080–081 | No regular Settings entry in the historical inventory. Exclude from ordinary navigation until reachability is established. |
| EX-001–016 | Startup errors, system events and PDFE controls require the corresponding fault or engineering fixture |

The diff relocates the PDF reader as well as the Workbench navigation owner.
For the dependent reading-position checks, use the existing product tests
from the selected source build's Desktop directory. Preserve their Playwright
reports separately from the nine adopted rows.

```sh
node node_modules/@playwright/test/cli.js test --project=workbench workbench.spec.ts \
  --grep 'literature PDF (zoom keeps the scrolled page|keeps reading position)'
```

Run the search control from the disposable build's Desktop directory and the
notification control from the candidate Desktop directory. The environment
flag selects assertions for an already unregistered build. Preserve both
control reports separately from the frozen binaries and their business rows.

```sh
SCHOLARSEED_E2E_SEARCH_UNREGISTERED=1 node node_modules/@playwright/test/cli.js test \
  --project=workbench project-search-workbench.spec.ts
node --experimental-transform-types --test --test-name-pattern='removing the notifications contribution' \
  src/web/features/browser/tests/history.render.test.ts
```
