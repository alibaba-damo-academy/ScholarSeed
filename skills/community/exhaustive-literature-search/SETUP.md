# Running in ScholarSeed

Use the bundled `scholarseed-skill-python` launcher. No extra package installation
is required. The signed-in product session supplies separate credentials for
PaperHub and the ScholarSeed decision gateway.

## Scoring backend

| Backend | Model | Host configuration |
| --- | --- | --- |
| `scholarseed` (default) | `decision-model` | Product-supplied `SCHOLARSEED_ACCOUNT_TOKEN` |
| `bailian` (explicit opt-in) | `decision-model` | `BAILIAN_API_KEY` and Beijing `BAILIAN_WORKSPACE_ID`; optionally set `BAILIAN_MODEL=decision-model-preview` |
| `jev` (explicit opt-in) | Typesafe `jev-latest` | `JEV_API_KEY` |

Set external credentials in the trusted environment that starts Desktop, not in
the prompt, project files or command arguments. The prompt can say “Use Bailian
to score this exhaustive search.” Resume keeps the existing backend; request a
fresh run to switch. Missing credentials or unsupported questions do not trigger
a switch or make unscored results confirmed.

`scholarseed-skill-python <skill-dir>/tools/doctor.py --scoring-backend <backend>`
reports scoring configuration in `decision.credential_ready`. The offline exit
status indicates Python compatibility, not credential readiness. `--live`
probes discovery sources only; neither mode tests the scoring endpoint.
Record unavailable discovery sources and use other allowed ones. Credentialed OpenAlex
checks free quota; arXiv needs no key. Use `web-search` for public-web searches.

Keep state, raw source receipts and final exports under the current workspace,
outside the installed package. Use [the workflow](references/workflow.md) for
entry points and [the output contract](references/output-schema.md) for delivery.
If the host cannot supervise the watcher, retain an active command or finish via
`delivery.py finish`; never imply a deadline export is supervised without its receipt.
