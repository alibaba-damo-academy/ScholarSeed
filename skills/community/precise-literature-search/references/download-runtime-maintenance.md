# Download runtime maintenance

[中文](download-runtime-maintenance_zh.md)

## Download ownership

paper-dl resolves and downloads non-arXiv papers itself. Serve's acquisition
chain is not a replacement. Desktop supplies only an embedded browser lease,
scoped CDP connection and browser download-file handoff. Both interactive and
`autodev` modes use this connection; no external Chrome, Edge or headless
Chromium is launched. Missing Desktop connectivity is an environment error.

The product pins `SCHOLARSEED_PYTHON` and invokes `-m paper_dl`.
An explicitly selected `PAPER_DL_EXECUTABLE` or `PAPER_DL_ROOT` overrides only
the downloader. Do not install dependencies or change environments during a run.
`PAPER_DL_CONFIG`, `PAPER_DL_EMAIL`, `PAPER_DL_PAPER_TIMEOUT` and
`PAPER_DL_BATCH_TIMEOUT` retain their meaning. The per-paper limit is at most
120 seconds. Zotero stays `off`.

For interactive development, source [the bash/zsh preset](../config/paid-download.env)
or dot-source [the PowerShell preset](../config/paid-download.ps1). Both clear retired
external-browser overrides in the current shell only; neither stores credentials.

## Profiles and leases

A single leased download profile reuses the persistent Electron partition
under the current Desktop profile. The authenticated Desktop transport
provides a private lease pool for this profile. Its slot records identify the
run, lease, Desktop generation and registered download worker. CDP endpoints,
credentials and scratch paths are not stored in these records. The paper-dl
library cache and working files stay in temporary directories.
The Skill does not write to `~/.paper-dl`. When the sandbox restricts Desktop
loopback, submit the confirmed batch's bundled download command for one-time
host approval before its first execution. Approval covers the command and its
children, not just the port. Do not request it for a custom downloader or a
later batch on the strength of this confirmation. With sufficient access, run
normally; if required approval is denied or unavailable, do not start the batch.
Contention within one instance waits at most 30 seconds; do not attach to
another run or switch profiles.

The adapter requests a signed browser scope from Serve just before acquiring the
lease. Serve checks the current task and its persisted full-text grant. The
scope binds the side browser to the originating conversation, where the workbench
shows control at CDP startup and signals live verification or login prompts.
Neither the signed scope nor the session's private client capability belongs in
logs or artifacts.

`PAPER_DL_CDP_STARTUP_TIMEOUT` (15 seconds by default) is the shared budget for
the embedded browser's startup requests, including scope and lease acquisition.
After startup, ordinary requests such as heartbeats use a 10-second timeout.

Do not set `PAPER_DL_CDP_ENDPOINT`, `PAPER_DL_CDP_PROFILE`, `PAPER_DL_PROFILE`,
`PAPER_DL_CHROME_EXECUTABLE`, `PAPER_DL_PROFILE_TEMPLATE` or
`PAPER_DL_AUTO_LAUNCH_CHROME`; the adapter rejects external browser selections.
The private host capability is inherited via `SCHOLARSEED_DOWNLOAD_BROWSER`;
never copy it, print it or put it in artifacts.

An active adapter renews its lease and owns the original paper-dl process's
stdin pipe. It forwards a retry or skip from the live institutional-login prompt
only once. The per-group limit is three minutes and the cumulative limit is ten
minutes, separate from download execution time. Unresolved items retain article
URLs; a timed-out login does not record that an institution lacks access.
Completion, cancellation and explicit abandonment release only the registered
processes, owned pages, CDP connections and temporary files. This leaves
login state, the Desktop window, and ordinary tabs in place. Uncertain
cleanup retains the lease instead of force-reusing it.

Download pages and cookies are excluded from ordinary Agent and public CDP
targets. Browser downloads pass through a private staging directory and a
pinned-directory, no-overwrite file handoff, with a 512 MiB per-file browser
handoff limit. This does not replace paper-dl's fetching, reporting, cache or
PDF validation. Connection capabilities are redacted from streamed output and
staged reports before publishing them to the run.

| Behavior | macOS | Windows |
| --- | --- | --- |
| Browser/profile | Embedded Electron persistent partition | Same ownership and isolation |
| Downloader cancellation | Registered process group | Registered Job/process ownership |
| Login and finish input | Inherited private stdin pipe (no TTY) | Inherited private stdin pipe (no console) |
| File handoff | Descriptor-relative no-follow copy | Handle-relative copy, no reparse traversal |
| Resume | Same slot; fresh connection when necessary | Same slot; fresh connection when necessary |

Native Windows build, download, login and cancellation must be verified on
Windows; macOS tests do not establish Windows acceptance.

## Inspect and recover

Run inside the same Desktop environment:

```bash
scholarseed-skill-python "$SKILL_DIR/scripts/embedded.py" status
scholarseed-skill-python "$SKILL_DIR/scripts/embedded.py" abandon --run-dir "$RUN_DIR"
```

Abandon only when explicitly requested and after the active adapter stops.
Never delete locks, profiles or private state to force capacity. Use
`download_recovery.py` for verified manual PDFs, retries or skipping the
remainder; it uses the same embedded lease owner. Successful PDFs and saved
per-paper actions survive connection failures.

While the original Desktop process is running, a Serve or download transport
restart does not change the Desktop owner. To resume a cleanly paused run,
the same Desktop must hold the profile lock, the previous adapter must have
released the execution lock, and the current Serve session must reauthorize
the same run. An interrupted run requires explicit abandonment in that Desktop;
only its verified, registered worker can be stopped.

Relaunching Desktop creates a different owner, even with the same profile.
It cannot resume or abandon an old lease or claim that cleanup succeeded.
A legacy or damaged ownership record is not enough either. If the original
Desktop is still running, return to it; otherwise keep the old run, verified
PDFs, references and locks intact. Neither `verify-manual` nor `skip-and-read`
can confirm release in another Desktop. Starting a new task does not free a
reserved slot in the same profile.

The old `browser_pool.py` CLI is only for explicit maintenance of pre-existing
external-browser leases. It must not create a browser or login template for
an embedded run. Old data stays untouched; migration requires a separate decision.
On macOS, a legacy command line and start time cannot authorize stopping a
live process group. If you recognize the original task, stop it through its
own controls and retry abandonment; an empty group requires no signal.
Otherwise keep the lease reserved. Do not signal a PID or delete its receipt or locks.

## Optional translators

Bundled paper-dl contains no Zotero translator sources or generated adapters.
Normal downloads leave translators disabled. Only an explicitly selected,
reviewed directory outside the repository, skill and run may be used through
`browser.translators_dir` in `PAPER_DL_CONFIG`. Translator code executes in
the browser and retains its upstream license; never enable unreviewed code.
