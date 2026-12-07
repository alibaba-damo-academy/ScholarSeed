# scholarseed-codex

An independent adapter for the official Codex App Server. It converts unified Runtime commands into native calls and converts native notifications and approval requests into the Runtime protocol.

<a id="边界"></a>
## Boundaries

- Depends only on the public `contract` from `scholarseed-runtime`, in one direction;
- **Does not** depend on the `scholarseed` product backend (`apps/serve`) or Desktop;
- Does not own product authentication, product sessions, or UI logic — those belong to Serve.

### Native planning / 原生计划

Open and resume requests can disable native `update_plan` with `native_plan_enabled=False`.
ScholarSeed Serve uses this setting for its sessions and enables structured tracking
through the product Bridge on explicit user or workflow demand. Other adapter callers
retain the native default. A same-name service tool and generation-only mode also
disable native planning.

创建或恢复会话时可通过 `native_plan_enabled=False` 关闭原生 `update_plan`。
书深 Serve 使用此设置，用户或工作流明确要求时通过产品 Bridge 启用结构化跟踪。
其他适配器调用方沿用原生默认值。同名服务工具及 generation-only 模式也会关闭原生计划。

<a id="提供什么"></a>
## What It Provides

Session capabilities use the runtime version observed at successful open, before
publishing the binding. Their read-only projection remains available during native
detach and after close; it does not dereference an unloaded Thread's Host. This
prevents concurrent product status/list reads from failing during suspend/resume.
The retained declaration grants no authority to execute on a detached session;
command admission and native resource gates still determine actual availability.

`ModelCapabilities.native_agent_messages=False` constrains `multi_agent_version` on the corresponding frozen catalog row to official V1 and disables the V2 override in that model's Thread config.
Other native metadata (including Lite, tool mode, instruction templates, and unknown extension fields) remains unchanged; unknown or supported connections do not change backend selection. V1's `fork_context=true` inherits context through native FullHistory; local spawn, send_input, and wait do not depend on managed AgentMessage. Existing V2 Threads retain their historical version; this projection does not migrate, delete, or textualize their encrypted history. When unsupported, the product capability terminal state still rejects explicitly.

`OpenSessionRequest.fork_source` can create a new Thread from the end of a completed turn in an existing native thread under normal resource admission, mapping to the official `thread/fork` `lastTurnId` (including that turn). The product must verify source-session ownership, the completed turn, and the source binding, then inject the new task's own execution scope, credentials, and instructions; the Adapter does not copy product events, files, approvals, or queues. After a successful native fork, the one-time thread-opening intent is cleared, so later configuration updates and recovery do not fork again. This session-opening path does not declare the existing, unimplemented `RuntimeSession.fork()` available or enable its capability.

Error attribution distinguishes executable-entry probing from physical Host startup. During Host startup, preserve the existing `AppServerError.safe_error`, including MCP publication failures; startup exceptions without an explicit safe error code are classified as `codex_host_start_failed` and must not all be misreported as `codex_executable_unavailable`.
System logs retain the original exception and call chain; public errors pass only the safe error code.

Execution requests can explicitly authorize cross-session reuse for the same principal through `process_sharing_scope`; both platforms use the same rules. The Host compares startup cwd, Skill roots, the frozen process environment, and startup arguments. Ordinary Thread sandbox, approval, network, cwd, or permission profiles no longer define process compatibility.
Product session IDs, Threads, and leases remain independent; models, instructions, dynamic tools, and the complete permission profile are supplied per Thread. Managed sessions start the Host with the existing private discovery home, while Thread cwd remains unchanged; non-sensitive `execution_environment` is projected per Thread, and caches remain in each session directory, without merging directories or permissions.
Different principals, unknown sharing scopes, different credentials, or different startup environments are not merged.

The first valid grant locks the execution Host's process configuration. Later conflicts return
`runtime_host_configuration_conflict`; they are not queued for automatic replacement, do not create a second execution Host, and do not interrupt existing owners. The lock persists across zero Threads, explicit resource draining, failures, and recovery with the same configuration; ordinary configuration admission does not switch it. After the host blocks new tasks as directed by the product, explicit `reconfigure(HostWarmupRequest)` reuses real draining, exit, and resource cleanup, then clears the old configuration lock and grants the target under the same preparation lock, preventing default prewarming from reclaiming the old configuration. Ordinary resource release still does not unlock it, and no second Host is added. Principal and control-write uncertainty fences remain; a login-identity change can take over explicitly only after the old Host has actually drained.
Logout immediately fences the old sharing scope while admitted operations may finish. An unowned Host exits after the native idle check; a busy or unknown-state Host retains its physical resource lease, is not force-killed, and is not reported as released. If starting the target fails, the fence remains in place; do not falsely report recovery of the old configuration. Current deterministic regression coverage does not equal macOS/Windows product acceptance.
Multiple Threads with the same configuration continue to run concurrently; a larger or unlimited physical budget does not remove this admission restriction.

Managed App Servers disable legacy shell snapshots on both platforms to avoid
cross-thread cleanup in the shared Codex home. On macOS, eligible local login-shell
commands use the official executor's snapshot V2; on Windows, V2 stays disabled
and PowerShell keeps its existing execution path. This policy neither edits user
configuration nor creates a separate App Server for invocations.

Managed App Servers disable legacy shell snapshots on both platforms to avoid cross-thread cleanup in the shared Codex home.
On macOS, eligible local login-shell commands use the official executor's snapshot V2; on Windows, V2 remains disabled and PowerShell keeps its existing execution path. This policy does not modify user configuration or start a separate App Server for one-off invocations.

The explicit model catalog is compiled from each model's protocol, capabilities, and approval references; native entries in a mixed catalog retain all native metadata. Conflicting definitions under the same name are rejected. The catalog is published as an immutable file named by its content hash, and the Pool pins the version after an actual grant. An older version continues to be reused when it covers the current model and approval dependencies with the same declarations; new startup arguments are generated only for a new target or changed declarations, and upgrades use the existing controlled reconfiguration path. The catalog path remains part of the full compatibility fingerprint. Files are not hot-edited, and catalog membership is not treated as connection authorization; the host bridge verifies actual upstream credentials and invocation boundaries.

Compatibility keys compare the final frozen environment, not the redundant remove list used to construct that environment; the original request fingerprint still compares remove intent to reject mixing idempotency identities. JSON Schema catalog templates are no longer embedded in session instructions; instructions are passed through Thread parameters, and empty values retain their original omission/inheritance semantics. The catalog is still named by its effective content hash; model capabilities, approval models, and the native catalog are not reduced. The artifact, startup arguments, effective environment of authentication and secrets, CODEX_HOME/store context, sharing scope, startup cwd, and shared Skill roots remain compatibility boundaries.
Native shared ModelsManager/AuthManager/Skill services cannot be simplified based on a four-item TUI feature allowlist.

CONTROL no longer owns an independent physical Host. Skill, model, and MCP inventory and execution-tree diagnostics borrow an EXECUTION lease using the complete startup intent; requests are rejected if principal/startup context is missing or configuration is incompatible, and no fallback process is started.
Skill roots are fixed when the Host initializes; control reads do not union or reassert roots. The unified coordinator publishes MCP configuration and requests native reloads without waiting for global task idleness or freezing execution admission; it retains configuration versions, process generations, and actual reload errors. An RPC acknowledgment does not mean every Thread has applied the change; native inventory still verifies connection state.
Inventory for an attached Thread inherits its execution lease, reuses the same control port, and pins the RPC generation. Ordinary per-turn reads do not forcibly clear the shared Skill cache. Explicit refreshes and enabled-configuration writes use ordinary control admission; they do not require the execution Host to be globally idle and do not freeze or interrupt running tasks. Skill files may be added or removed while a task is running; if a later Agent read finds a file missing, explain the actual result to the user rather than treating it as a runtime crash.

Ordinary chats and CONTROL use official Codex with `SkillPolicy.INHERIT` and share the authorized Host.
Serve's plain-model transport handles temporary plain-text actions; they do not create a native Thread or depend on a custom DENY patch.
Tool-based tasks retain the existing Skill/permission admission rules. If they cannot be shared safely, reject them explicitly without starting a fallback Host.

Managed App Server launches on macOS and Windows disable shell snapshots through a
launch override, without editing user configuration. This avoids cross-thread
snapshot cleanup; it does not change the upstream cleanup algorithm. Normal chats
and tool invocations share the same authorized process when compatible.

Managed App Servers on macOS and Windows disable Shell snapshots through startup arguments without rewriting user configuration.
This avoids the cross-Thread snapshot cleanup problem; it does not fix the upstream cleanup algorithm. When configurations are compatible, ordinary chats and tool calls still share the same authorized process.
A recorded `SkillPolicy.DENY` binding is not automatically downgraded to inherit. If the official artifact has no proven support for this capability, recovery continues to be explicitly rejected; no custom candidate admission or compatibility-version override is retained.

The application owns the Host lifecycle. Optional `prewarm(HostWarmupRequest)` reuses the session's model connection, catalog, instructions, secret ports, and admission without creating a native Thread or Turn. On macOS and Windows, a healthy shared Host of the same generation remains resident and holds its physical resource lease after the last session lease is released. There is no process idle timer and processes are not automatically scaled by Thread count. A process with no Threads is not restarted in the background after it exits; later admission requests start it on demand.
The capacity setting `idle_seconds` is now the native `thread_unload_delay_secs`, defaulting to exactly 1800 seconds and passed explicitly through the existing CLI config; Serve attachments no longer add their own 30-minute timer. Native unsubscribe is not an unload acknowledgment; actual unload is determined by native state/`thread/closed`, and persistent history is not deleted.
When opening a root Thread managed directly by the Adapter, the unload delay is overridden to zero: its subscription lifetime is determined by the product lease. Explicit suspension and in-place model switching wait for `thread/closed` from the current generation before resuming; an unsubscribe ACK cannot be treated as proof that the native writer has been released. This does not change Host capacity or admission and does not terminate executing child tasks; do not report a switch as successful when closure is unconfirmed.
Explicit draining, application exit, and failure cleanup retain real exit gates. Execution Hosts are not pressure-replaced automatically for requests from incompatible scopes. A Host with unknown cleanup status cannot be newly shared; existing owners are not proactively stopped, and terminal cleanup runs after the last owner releases. Targeted lifecycle contracts have run. Session-idle verification and same-process model switching use the activity revision of the owning root Thread's execution tree; streaming output from another known root Thread does not invalidate the current session's idle snapshot, and subagent activity counts toward its owning root.
Notifications with unknown ownership still invalidate every session snapshot. Host draining continues to use the process-level activity revision; Skill and MCP management are not rejected because these activity snapshots change.
The process environment is frozen at reservation time, or during construction when the Host is created directly; spawn and environment-based startup arguments no longer read a later parent environment. MCP continues to use the existing unified coordinator and does not become Thread-private configuration.
Native calls without a separately declared launch cwd still compare session cwd. Sharing does not solve native crashes, machine-level firewall contention, or security-software execution admission. Sharing scopes, environment values, and compatibility digests are not included in public diagnostics.

On first open, return `RuntimeOpenNotAppliedError` only when an exclusively claimed resource fails during `consume_resource`, `session.open` has not yet been called, process-pool cancellation and session detach have both completed, and the reservation has been detached from the slot. During cleanup, still wait for the actual process to finish. Cancellation, cleanup exceptions, and errors during native open retain an unknown result; do not treat a safe error code as proof that no session was created. Resume does not return this negative proof.

The Provider reuses attached Threads on both platforms and does not forcibly suspend and resume before each turn.
Explicit suspension, model switching, configuration rebuilds, and exit retain their respective idle, HIL, and unknown-submission protections. Releasing an attachment from a shared Host does not guarantee a different physical process and cannot provide process isolation for native crashes.
This policy does not prove that historical native Windows crashes are fixed. Root Threads have no default limit of 128, and exceeding a Thread count does not automatically create a second Host. Callers may explicitly configure a reject-only limit; physical Host budgets and queueing remain governed by existing capacity policies. `agents.max_threads` is not a root-conversation limit.
A crash in one Host affects all its Threads, so do not claim process-level fault isolation.
A process becoming ready after restart does not mean every Thread recovered. Only when `thread/resume` for the exact Thread in the current generation returns the official `-32600` / `no rollout found for thread id …` does the Adapter stop attachment retries for that generation and exclude it from MCP configuration membership. Product bindings and unknown-submission protections remain; the Adapter does not replace the Thread or resend an unknown message. Other recovery errors do not prove that the native Thread is missing. Configuration publication still verifies global pending writes, interaction/tool callbacks, native activity, and MCP state for the Host/effective Thread. If the native member reappears or the generation changes, the missing-thread proof becomes invalid. Only successfully attached Threads receive a recovery-success event.
Background submission failures use a public, typed incident. Unknown results continue to project as `turn.unknown`; a failure event does not lift the fence, and late error events and incidents retain the original request generation.
Negative proof of submission and retryability are separate. For each `turn/start`, record the write attempt inside the JSON-line write lock immediately before calling `stream.write`; a failure during preparation, admission, or waiting for the write lock is proven not submitted only if writing was never entered. A `-32601` method-not-found response matching the request and generation also proves that dispatch did not occur; other native error codes, including invalid-parameter and internal errors, do not imply rejection. An exception during the write call, drain failure, lost or malformed ACK all remain unknown. Absence of a rollout, success log, or process-exit timestamp is not negative proof.
Normalize Skill inventory and recognized native warnings as `skills.changed` and `runtime.warning`, respectively. Diagnostics without a native Turn/Item are not execution evidence; unrecognized notifications remain opaque extensions and prevent empty-thread replacement. Native warnings retain Turn/Item identity and cannot hide evidence of execution. Initial eligibility for a newly created empty Thread is read only from the native open contract; resume and fork do not confer eligibility even if they return empty history, and any later history-injection attempt revokes it before writing.
Evidence that a native Turn has started is not downgraded by a late rejection. Project negative proof through the typed submission-failure incident and the final `runtime_turn_not_submitted` public error code. Automatically retry within the same budget only when the current call has definite evidence that it was not written, the failure is transient, and the original intent and native-activity admission have been revalidated.
Admission, recovery, file watching, and write-lock waits before writing are subject to deadlines and cancellation. After an actual write attempt, the recovery budget no longer cancels native execution. Requests with unknown results and historical requests without persisted negative proof retain their existing fences.

Recovery for a missing first-turn empty Thread additionally requires proof that this instance was newly created with no initial history, no submission was attempted and no execution/callback observed during its entire attachment lifetime, its creation generation actually exited and was cleaned up, and a later generation precisely confirmed that the rollout is missing.
After the Host closes the old attachment, the Adapter emits a nonterminal `turn.not_submitted` with a unique call token. After durable projection, the Gateway delivers typed proof only to the current call associated with that ACCEPTED receipt; a command that has already started and a late or mismatched proof cannot substitute. Serve reuses `ActivationPlan.replaces`: it first persists a creation fence, then performs CAS using the full binding, queue operation, attachment generation, configuration, and candidate binding. The Adapter does not swap IDs. The replacement Thread receives no user history from this turn and continues with the complete TurnRequest frozen on the first attempt; replacement occurs at most once and uses the original retry-count and time budgets. Intermediate recovery emits no terminal state and does not unlock the queue.
Uncertain creation ACK or cleanup remains UNKNOWN across processes, and startup does not replay. If initialization fails after CAS, retain the candidate binding; do not reopen the old Thread. Only proof that the exact reservation was not created may finally fail as not submitted. Thereafter, creation is reauthorized only when the user explicitly retries that same failed message; the proof cannot be consumed automatically.
Same-Thread retries for the current call are delivered through the Runtime typed negative-proof port. The Gateway first verifies the receipt call token, monotonic attempt count, and durable projection watermark; Serve revalidates the original intent and queue and returns a guard to be rechecked inside the write lock. When restoring model-bridge permissions, RecoveryService creates a separate checkpoint epoch for the new attempt and preserves the old sealed audit; it does not blindly clear the seal or overwrite old events. Empty replacements follow the same reauthorization boundary.
An explicit manual retry reuses the original admitted user facts and adds only the checkpoint epoch for this attempt. It does not write the old message into the event store again across native Threads or use it both as initial history and as new Turn input.
Registered Threads continue to use the Host's bounded-backoff rebuild and `thread/resume` recovery. Requests that are not yet attached but already have a native Thread ID also retain their original lease; after the failed process actually exits and cleanup completes, recovery continues on the process rebuilt by the same recovery task. IDs confirmed in a creation ACK are saved before process inspection and are not lost if the process later crashes. Do not blindly retry creation when there is no ID and its result is unknown, when an RPC times out against a live process, when identity does not match, or when cancellation occurs.
Recovery-attempt and time limits for a single attachment use the Host's existing recovery configuration; fail explicitly when repeated crashes exhaust the budget.
Attachment-cleanup uncertainty is stored by process generation and cleared only after that generation actually exits and cleanup completes; it does not clear errors or Turn-submission ambiguity from a new generation. If disconnect projection fails, physical cleanup and disconnect handling for other Threads still proceed, and the original exception remains in diagnostics. These mechanisms do not fix native DLL failures or replay tools, approvals, or `turn/start`.

For a non-empty Thread whose exact history is missing after a crash, the optional `thread_replacement` port can close the old attachment so the product can rebuild the logical session. This port verifies the complete binding, current `RESUME_FAILED` incident, actual exit cleanup for the old attachment's disconnect generation, and the exact current generation in which the history is missing. It does not accept arbitrary historical exits from the same Host or another `-32600` response. Within the same total budget, prepare first waits for any existing process-recovery task, then checks the old missing attachment and waits for the session's original failed background submission to finish naturally. Only then does it check idleness, the missing root Thread's remaining execution tree, pending callbacks, and activity revision. Purely observational watermark changes are resampled within the existing attempt count and total deadline; changes to process, attachment, or configuration identity still cause rejection. Cancellation or budget exhaustion does not cancel shared Host recovery or the original submission, and does not close the attachment early.
Normal work in other known root Threads does not require the entire Host to be idle; unknown ownership still fails closed. After the product durably persists the replacement fence, commit rechecks the ticket generation, watermark, configuration-admission epoch, and attachment identity before closing the old input.
Unknown original submissions, observed execution, and interruption audits are not cleared or misrepresented as not submitted. Closing an already-fenced missing attachment does not send an invalid unsubscribe again. The product Owner decides whether to create a new Thread, rebuild context, or continue the command; this is not lossless recovery of the original Thread or a strict exactly-once guarantee. macOS and Windows use the same ticket contract; passing targeted contracts does not mean real crashes and product continuation have been accepted on both platforms.
For a remote catalog GET/status-validation HTTP failure, return preparation REJECTED with `MODEL_CATALOG_UNAVAILABLE` only after both the HTTP client and preparation lease have been cleaned up. Do not release, reset, or reserve the execution Host. Native/control catalog probes, cancellation, cleanup exceptions, and failures after configuration reset are outside this known-rejection boundary and retain the original unknown-result fence; rejection does not mean the catalog service had no cache or credential-side effects.
For an exact PROCESS_EXIT/DETECTED, `TURN_UNKNOWN` releases only the old activity cache for the corresponding Thread. It does not confirm the unknown result or clear activity for a replacement turn. Process recovery is announced by the Host lifecycle; Turn terminal-state reconciliation cannot synthesize a process-recovered event. Serve decides whether it is safe for the product to start a new command; this is not Adapter replay.

`TURN_ADMISSION` is an optional host authorization-fulfillment capability. An authorized new command must match the Host generation, activity revision, and durable projection watermark, and pass the synchronous product predicate. Recheck independently under the Session admission lock and the JSON-line writer lock; the latter check occurs before the actual write. Adjust activity revisions caused by the submission itself only for exact ownership.
If authorization is stale or the predicate raises an exception, fail safely with `runtime_turn_admission_stale`; do not write an RPC or widen the sandbox. An Adapter without this capability does not accept automatic host continuation. Normal explicit commands do not carry this optional fence and retain their existing behavior.

When the process connection is lost, a request without a native Turn ACK still reports an unknown result under its client-submission identity; that identity is not registered as a native Turn. Release only command-activity accounting that exactly matches the session and request. Delayed publication cannot clear a replacement command. This does not clear native submission ambiguity or replace actual Host exit or human risk confirmation.
Explicit risk confirmation runs through Runtime typed confirmation, independently of ordinary configuration admission. It requires that the same Host has actually waited for the failed process to exit, the current attachment has recovered, and a complete native-activity check has no blockers. Only after exactly rechecking the client, incident, generation, attachment and activity revision, admission epoch, and durable projection watermark may it release the old submission ambiguity.
Reject same-generation timeouts, historical unknowns with lost native credentials, active work, or expired tickets. Repeated confirmation returns the original receipt; it does not clear later commands or fabricate a Turn terminal state. The configuration coordinator must still complete its existing checks before restoring shared admission.
Shared PID semantics do not prove Windows cold-start behavior, native capability-persistence race handling, or acceptance of the installed build. This development implementation does not mean those upstream issues are fixed; passing configuration contracts must not be presented as delivery acceptance.

The Shell environment follows native defaults: when no explicit tool environment is supplied, do not override `inherit` or `ignore_default_excludes`; the audited Codex 0.159.0 default inherits the full environment and skips filtering by sensitive names.
Set `inherit=core` only when the caller supplies a TOOL secret; a non-sensitive execution environment sets variables only. Both use dotted Thread config to avoid replacing the entire table and overwriting the startup CLI's HOME recovery configuration. Duplicate names, MCP secret prefixes, and ordinary environment variables that override managed Home recovery entries are all rejected. The default inheritance and exclusion policies remain unchanged.
Serve login credentials continue to use process-level admission; there is no general Skill environment-variable allowlist.
Therefore, an ordinary Shell may read model and MCP credentials within the same environment-credential trust boundary as its parent process. Credential parsing, alias mapping, and launcher isolation for MCP services remain unchanged; this does not mean ordinary Shell and MCP credentials are isolated from each other. macOS and Windows use the same conditional policy, while the native platform determines the base environment set.

Optional native Web Search is negotiated before Thread creation using the actual model protocol and a provider-capability query against the same App Server. Set `live` only when supported; otherwise set `disabled`, with the binding reflecting the actual capability and optional requirement. Required capabilities are still rejected strictly. When a session with optional capabilities changes models, renegotiate through the existing restart/resume path instead of reusing the old result on the original Thread. Query cancellation or runtime failure is not downgraded to unsupported.

The factory in `provider.py` exports `RuntimeProvider` and provides descriptor, probe, inspect, open, and resume. `CodexRuntimeSession` in `session.py` implements the unified session ABI; `thread.py` owns the native `CodexThreadSession`.

The Provider's ABI 6 `storage_roots()` reuses `environment.runtime_storage_roots()` and first declares the runtime Home and explicit `CODEX_SQLITE_HOME`. After directory eligibility is granted, `storage_roots(inspection)` parses the runtime Home's `config.toml` through the host's bounded read-only interface and adds `StorageRoot(path, create=True)` for `sqlite_home` / `log_dir`, deduplicated by path, so the host can discover and prepare App Server-owned directories before execution.
The declaration call itself does not create directories or synchronize credentials. It is a snapshot of current path configuration, not a data-occupancy or compatibility receipt; the host must revalidate after actually granting directory eligibility.
Update boundary: the current declaration does not prove cross-version format compatibility for the App Server's private database/rollout.
Desktop updates retain the official executable. Before candidate commit, only isolated version probing is allowed; actual persistent-data and authentication access must wait for host resource admission. After commit, do not automatically downgrade without inspection. See [Desktop update compatibility boundary](../../../apps/desktop/distribution/updater/README.md#windows-velopack) for the full design.
`CODEX_SQLITE_HOME` must be an absolute path. An empty value preserves the native default and is not proof that the config file selected no other SQLite directory. Reject relative values before creating any directory or synchronizing credentials, so different session cwd values cannot point to different databases. Managed startup fixes the environment selection; a session environment cannot select an undeclared directory. On Windows, environment-variable names are case-insensitive, and conflicting spellings are rejected. Resolve relative directories in Home config against the Home containing that config; resolve `~` against the managed subprocess's discovery Home, not the parent process's personal Home. Reject invalid TOML, invalid path-field types, or Windows drive-relative paths during the host's protected discovery phase. Conservatively retain and deduplicate directories declared by the environment and Home config without rewriting config or migrating data. This does not cover a separate `sqlite_home`, `log_dir`, or dynamic changes in system, enterprise, profile, or project config. Runtime must still protect actual storage occupancy; these declarations must not be treated as a complete config snapshot or proof of private-format compatibility. Do not initialize a real Provider before application commit. Update admission checks product-owned data and execution boundaries using the design above; it does not require rebuilding official Codex startup configuration.
`prepare_codex_runtime_home()` prepares Thread storage only; it does not import personal authentication or model-provider configuration. Model connections must explicitly declare a remote endpoint; reject missing connections or `NATIVE` mode before preparing the runtime directory. No longer read/synchronize `auth.json`, use `SCHOLARSEED_CODEX_SOURCE_HOME`, or run `codex login status`. Both execution Hosts and official catalog probes use `ephemeral`; existing authentication files remain untouched and are not used as fallback. SIWC and API credentials are handled by the host connection; official catalog data, Thread recovery, and resource leases remain in place.
The host cannot treat `storage_roots` as permission for update admission, nor relocate the entire Home as a separately rollbackable copy without actually verifying recovery. Updates are not required to prove independently that the official private format can be downgraded; recovery of real old sessions remains a release-acceptance item, and after a healthy commit only restarting the current version or fixing forward is allowed.
Preparing runtime and discovery-isolation directories assigns private creation permissions only to missing directories. Existing directories retain their permissions, identity, and contents; host eligibility checks determine whether they can be used. Do not repair them with chmod or bypass a rejection.

- `events.py`, `protocol/`: event conversion and vendor-private types.
- `process.py`, `pool.py`: App Server connections, notification handling, and process reuse; further separation of responsibilities is still in progress.
- The physical process pool holds neutral resource leases injected through Provider configuration, including unowned reused processes and processes that are exiting.
  `release_idle_resources` releases unowned processes after a native idle check; busy, unknown, and failed states do not return APPLIED, and cancellation of the call does not release the physical lease early. After successful release, resources can be created normally; only final shutdown closes the pool.
- Before preparing the runtime directory and constructing a session, the Provider also acquires the same host-injected resource lease and holds it through resource reservation or completion of `control.open`; the process pool separately holds a lease covering the actual process lifetime.
  If the host rejects preparation admission, no runtime directory is created.
- On Host startup failure, `pool._start` writes `codex_host_start_failed`, host ID, role, the original exception, and traceback (including the cause chain) to local logs; a shared Host is logged only once, and normal cancellation is not an error.
  The frontend and resource receipts continue to use safe error codes; logs do not append startup arguments, environment, or configuration contents.
  Preserve existing `AppServerError.safe_error` unchanged; other Host startup exceptions fall back to `codex_host_start_failed`. Troubleshooting must consult the original logs and cannot conclude that the executable is missing from the safe error code alone.
  Coordinator shutdown uses `mcp_coordinator_closed`, and duplicate registration uses `mcp_host_already_registered`; do not conflate these or downgrade them to general Host startup failures.
- MCP configuration application logs `mcp_configuration_apply_failed`, revision, and the original exception chain in `coordination._run`; failure receipts still use safe error codes, while normal cancellation and internal retries for stale generations are not logged as errors.
- MCP configuration is published atomically first, then safely reloaded independently by each Host; a busy Host does not block other Hosts or new tasks.
  New processes do not wait for MCP connection and inventory observation; status queries reuse a single background observer. Service failures affect only MCP status and do not freeze ordinary chats. Actual native reload still checks idleness and releases that Host's short critical section after success, failure, or cancellation. The product configuration is determined by the latest successful save; an old client revision does not reject a new save. File-replacement detection during atomic writes, credential authorization, and path protections remain unchanged.
- `rpc.py`: generation-associated request Futures, JSON-line writes, and write lock; `process.py` still manages process startup and exit.
- `router.py`: maps thread, turn, item, and subagent ownership without depending on product sessions.
- `profile.py`: the single source for protocol identity, version compatibility policy, and capability declarations.
- `executable.py`: official executable discovery, version checks, and startup checks.
- Version probing runs `--version` in a one-shot temporary Home/cwd and minimal system environment. Do not pass it a persistent Provider Home, credentials, or host-loader configuration. Limit output while reading; on overflow, terminate the process and wait for child-process cleanup before removing the temporary directory. Overflow does not mean the user is logged out.
  Version probing does not determine upstream login status. This is isolation of probe configuration; it does not prove that an older version can read newer data or that the full process tree has exited.
- `environment.py`: runtime-directory and environment isolation. `runtime_home(environ=None)` only resolves the App Server storage path for pre-write directory protection and does not create directories. `prepare_codex_runtime_home` reuses that resolution to perform preparation; session recovery does not read or copy rollouts from Codex's private database.
- `isolation.py`: the discovery Home and highest-priority configuration for managed App Servers. It prevents inheritance of instructions, Skills, Plugins, Hooks, and MCP from the user Home or project cwd; the user Home is passed back only to child shells. Managed startup sets `features.plugins=false` at highest priority; clearing only `plugins` / `marketplaces` does not disable synchronization of the official built-in marketplace. This switch prevents background Git network requests from non-product Plugins from delaying Windows process-tree cleanup after the main process exits; explicit product Skill roots remain. ScholarSeed does not provide ChatGPT Remote Control; managed processes disable it at startup to avoid repeatedly reloading authentication in the background when ChatGPT is not logged in. The host explicitly supplies model connections and authentication.
- `permission.py`: maps unified permission intent, approval policy, and local-service authorization to native Codex configuration.
  Exact read denials remain in restricted macOS and Windows profiles even when no nested read exception is requested. The pinned Windows executor accepts these rules; an older executor rejecting them is an execution blocker, not permission to silently discard protected paths. Explicit full access remains unsandboxed. Filesystem projection tests do not prove native ACL enforcement.
  The restricted local permission profile on Windows explicitly sets `features.network_proxy.enable_socks5_udp=false` and provides no SOCKS5 UDP forwarding; HTTP/HTTPS and SOCKS5 TCP configuration, domain, and Unix socket policies remain unchanged.
  macOS/Linux do not override the native UDP default, and this profile is not created in full-permission mode. This transport restriction affects every Windows session using this profile, not only precise search; passing configuration contracts does not mean real product acceptance of firewall prompts, search, or full-text retrieval has passed.
- `sandbox.py`: official readiness/setup startup gates for restricted Windows execution. Acceptance of an initialization request does not mean the environment is ready; the completion notification must match the current generation, followed by a readiness query after success.
  Failure, rejection, disconnection, or timeout does not fall back to an unsandboxed or weaker backend. Waiters are released only after cleanup under the coordination lock completes, but actual Windows evidence is still needed for the external elevated helper's terminal state and exit of the entire process family.
  This does not establish that Windows initialization ran on macOS, in control without that parameter, or in an explicitly full-permission session.
  Do not infer readiness from private marker files or relax network, file-root, or local bridge permissions to reduce approvals; passing setup does not prove that the bridge, PDF, and model turn are all usable.

On Windows 11 workstations with a machine-registered Codex Core, ScholarSeed selects the native offline MXC sandbox for its managed App Server. This avoids shared setup with the registered Core. The App Server uses the user's selected model connection from the host process. Sandboxed commands retain their workspace and protected-file policy and have no network access or approval-based escape from the sandbox. Startup and thread attachment still probe execution with the selected sandbox and fail closed if it cannot enforce the policy. Other hosts keep their existing selection. Windows operators can override detection with `SCHOLARSEED_WINDOWS_MXC_OFFLINE=1` for MXC or `SCHOLARSEED_WINDOWS_MXC_OFFLINE=0` for elevated mode.

在有机器级 Codex Core 注册的 Windows 11 工作站，书深为其托管的 App Server 选用原生离线 MXC 沙箱，避免与已注册 Core 共用准备流程。App Server 从宿主进程连接用户选择的模型。沙箱命令保留工作区和受保护文件的权限，禁用网络访问以及通过审批离开沙箱执行。启动和会话接入仍会在所选沙箱内检查实际执行，无法执行权限策略时拒绝启动。其他宿主保留已有选择。Windows 运维人员可用 `SCHOLARSEED_WINDOWS_MXC_OFFLINE=1` 指定 MXC，或用 `SCHOLARSEED_WINDOWS_MXC_OFFLINE=0` 指定提权模式。
  The Provider can inject a fixed `sandbox_resources` host port. Only approved elevated Windows versions wait for it before creating or resuming each Thread, preparing tool metadata for the actual cwd.
  This port does not allocate native workspace capability. It runs for both an already-ready Host and a new process generation, and cannot be hot-swapped within one Provider; do not portray persistent tool access as a session-temporary permission.
  Port failure does not close sibling Hosts that share the process; cancellation must wait for the host-native operation to reach a terminal state. Official artifacts and discovery isolation are not modified.
  Host initialization performs a read-only runner handshake only in a system directory and does not consume any Thread workspace or tool probe.
  Readiness/setup share a bounded initialization budget. The first runner handshake can use setup budget not yet consumed in this generation, covering elevated initialization triggered by the official implementation before command/exec. The budget is transferred only once, without adding a full setup wait; native command execution, subsequent Thread prechecks, and ordinary RPC timeouts remain unchanged. Timeout still fails closed; do not treat a late UAC approval as successful initialization or resend a command with an unknown result.
  Before creating, forking, or resuming a Thread, prepare resources for that Thread's cwd and permissions, then run a network-disabled tool precheck. Verify process generation before writing; cancellation waits for the probe and output-validation cleanup. Failure rejects only the current attachment and does not close shared siblings.
  The exact allowlist for Windows tool-permission preparation is official 0.159.0, 0.163.0, 0.165.0, and 0.171.0 (including `codex-cli`-prefixed output); other versions remain rejected. This allowlist confirms only resource-interface compatibility, not concurrent initialization, file operations, or acceptance of an entire conversation.
- `mutex.py`: On Windows, a dedicated thread holds a machine-wide named mutex to prevent reentrancy of a Win32 mutex on one event-loop thread from allowing multiple coroutines to enter simultaneously. It covers App Server startup, official initialization, readiness rechecks, resource preparation, and the first execution check; control startup is also serialized to avoid SQLite cold-start contention in the shared Home.
  The wait budget totals 240 seconds: the default cold-start setup and execution check plus allowance for three RPCs. The queue remains bounded and does not guarantee admission of any arbitrary number of slow startups. Access denied and abandoned owner states fail explicitly; system-object DACLs are not modified. Cancelling a waiter closes its handle; cancelling a startup that has begun waits for the official startup request to reach a terminal state and cleans up this process before releasing coordination.
  Logs record attempt, host PID, wait duration, and release; they do not prove cleanup of an external helper's entire process family.
- A Windows execution Host checks its read-only startup profile with the native permission catalog before setup. The elevated backend derives that profile from `:read-only` and uses the same managed loopback proxy configuration as Threads. Its proxy route denies all domains and disables upstream proxying. Each Thread continues to use the network grants from its own permission policy. Offline MXC uses the built-in `:read-only` profile with no managed proxy.
  中文：Windows 执行 Host 在初始化前用原生权限目录确认启动配置可用。提权沙箱从 `:read-only` 派生启动配置，与 Thread 共享受控回环代理设置。启动路由拒绝全部域名且关闭上游代理，Thread 继续使用各自的网络授权。离线 MXC 使用原生 `:read-only` 配置并关闭代理。
  Before Host READY, run the read-only, network-disabled `cmd /d /c exit 0` through official `command/exec` in a system directory. This prepares only the shared runner and does not claim that each Thread's workspace capability is ready.
  Do not directly read or write Codex private marker or capability files. Native requests explicitly override Thread permissions, still subject to managed policy.
  Initialization and per-Thread metadata preparation run under a short lock; commands and entire turns are not serialized.
  macOS does not acquire the Windows lock or run this check and keeps its existing startup and execution paths.
  Commands remain concurrent after initialization. This coordination constrains only participants using this Adapter; it does not intercept external Codex. It does not claim to provide official per-instance firewall isolation or cover every race involving authorization roots added during execution or force-killing an elevated helper.
  Cancellation, failure, or unknown result during sandbox initialization ends automatic recovery for the turn; changing process generation does not request setup again. Fixed-runner and tool prechecks retain known sandbox classification and RPC evidence, while timeout remains unknown. Tool-precheck failure logs associate `command/exec` with native PID, process generation, and request ID. Project `native_stage`, `native_code_type`, and `native_code` only from that request's known Windows error response. Unrecognized or absent fields are `None`; do not borrow side-channel stderr, command exit codes, or data from another request, and do not retain the response body.
  Do not guess that a generic RPC rejection means user cancellation or that UAC is pending. Initialization waiters in one generation share a failed terminal state; an explicit new generation can be checked again. Do not create a permanent Home-disabled cache. A Thread precheck failure blocks automatic attachment only for the current generation and does not affect sibling Threads or an explicit user reconnect. Cleanup failure cannot overwrite the first initialization error, and initialization failure does not clear the original Turn's UNKNOWN state or event audit.
  The shared proxy configuration prevents the execution Host's offline probes from toggling the native firewall settings when a Thread uses the managed proxy. External processes and changes outside this Host still require native coordination.
  中文：共享代理设置让执行 Host 的离线探针与受控代理会话使用相同的原生防火墙配置。外部进程和该 Host 之外的配置变化仍由原生沙箱协调。
- A Windows packaged host can inject the `sandbox_recovery` port. For 0.163.0 / 0.165.0 / 0.171.0, it prepares a private directory before and after official readiness/setup under the same startup coordination lock and resource lease. It receives the Home, version, and executable from the actual child-process environment; the host revalidates the frozen manifest, entry digest, original user, and target identity. Other versions skip recovery without changing the existing compatibility policy; control and macOS do not call it. A custom Home is explicitly recorded as unsupported; do not fall back to the default directory or claim a repair succeeded, and continue with native startup precheck.
  Create a new directory as the ordinary user with a private DACL. For a reviewed old directory, restore Owner first, then verify the ability to delete children; if missing, add only a non-inheriting `FILE_DELETE_CHILD` ACE on the directory itself for the original user.
  Preserve existing ACEs byte for byte (especially sandbox-group denials). Control may set only the Windows auto-inherit status bit and must not change protection bits. Prepare again under the existing startup coordination lock before each Thread precheck, covering DACL replacement by official reconstruction.
  Do not read or delete credentials or replay user commands; unknown ACLs, identity changes, read-only files, and contention still fail closed.
  An Administrators Owner with temporary WRITE_DAC is not durable health because full official initialization rebuilds explicit ACLs. Only a fixed helper requests UAC when targeted self-repair lacks permission; the main app does not elevate.
  Release startup coordination only after cancellation waits for the native terminal state. Successful recovery does not equal command or conversation acceptance.
- `model.py`, `skill.py`, `mcp.py`, `control.py`: native capability mapping, queries, and control.

Remote Control startup behavior for managed App Servers:

Discovery isolation is not terminal file-permission isolation: `isolation.py` isolates the discovery Home while leaving the real cwd unchanged, adds strict configuration and high-priority parameters that disable project discovery, and registers explicit product roots separately. Child shells receive the original Home and any preexisting USERPROFILE/XDG/Claude config-directory variables to preserve user-tool semantics.
Setting only `CODEX_HOME` cannot replace this boundary, and disabling all Skill instructions would also damage product SOPs.
The current implementation has no `skip_host_skill_discovery` flag from the old proposal; do not present an old constants table as current parameters.
Declared SQLite roots cannot be overridden by a one-off process environment. Unknown configuration must surface as a compatibility failure; do not silently restore host discovery.
These source mechanisms still require evidence from real hostile parent directories, explicit roots, shell Home, and both platforms; acceptance from older versions does not carry over.

| Platform | Startup environment | Expected behavior |
| --- | --- | --- |
| macOS | Set `CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED=1` for the managed process | Do not read ChatGPT Remote Control preferences; model authentication proceeds normally |
| Windows | Set the same environment variable for the managed process without relying on POSIX paths or signals | Same behavior as macOS; still requires verification in a real Windows Desktop flow |

The Adapter does not directly output SSE or file cards; Serve owns artifact registration, message queues, user identity, and frontend event projection.

<a id="启用方式"></a>
## Enabling

The Runtime Gateway discovers an installed distribution through its entry point:

```toml
[project.entry-points."scholarseed_runtime.providers"]
codex = "scholarseed_codex.provider:provider"
```

ScholarSeed selects the enabled Provider through the product manifest: standalone Serve uses the root `product.json` by default, while development Desktop injects `apps/desktop/distribution/resources/product.json`. Discovery and ABI validation belong to the generic Gateway; product enablement policy belongs to Serve, and the Adapter does not read the product manifest.

<a id="版本兼容"></a>
## Version Compatibility

<a id="隔离文本采样"></a>
### Isolated Text Sampling

Runtime's `TEXT_SAMPLE` control maps to the experimental `thread/sample` interface on Codex 0.164.0 and later, passing a completed source turn and prompt. The result includes the source turn, nullable text, and token statistics; it is not generated through the main conversation's `turn/start`, and the prediction is not treated as a user message. Native sampling intercepts the model response before Core consumes it; tool calls return empty text. Cancellation calls `thread/sample/cancel` with the original request ID and waits for the original request to finish.
Older versions are rejected before any sampling RPC; only an open session on a qualifying version declares sampling capability.
Serve/Desktop still own product triggers, toggles, stale results, and UI interactions; the unimplemented `thread/prediction/request` is not called. Support for this interface does not mean all model connections have passed real generation acceptance.

<a id="托管启动"></a>
### Managed Startup

The minimum ordinary version is 0.159.0. Current managed startup requires strict-config and host Skill discovery isolation; 0.149.0 cannot recognize the required configuration and cannot be made compatible by removing isolation parameters.
The verified protocol baseline is 0.159.0; descriptor and executable prechecks share the policy in `profile.py`. Versions below the minimum return incompatible during readiness. Versions newer than the tested upper bound are still allowed to start and return a `codex_version_newer_than_tested` warning.

Self-compiled 0.0.0 builds are rejected by default and allowed only when the existing `DAMOAGENT_CODEX_ALLOW_DEVELOPMENT_VERSION` switch is set explicitly. Do not put this switch in the product manifest. The exact installed-package version and hash are frozen by the Desktop vendor manifest and managed separately from the Adapter's compatibility range.

<a id="windows-01650-沙箱适配"></a>
### Windows 0.165.0 Sandbox Compatibility

On 2026-10-29, a comparison of official `rust-v0.163.0` and `rust-v0.165.0` found the following seven files byte-for-byte identical: `setup.rs`, `setup_provisioning.rs`, `identity.rs`, `acl.rs`, and `setup_error.rs` under `windows-sandbox-rs/src/`; the App Server's `request_processors/windows_sandbox_processor.rs`; and protocol `protocol/v2/windows_sandbox.rs`. Evidence: official [initialization and private-directory handling](https://github.com/openai/codex/blob/rust-v0.165.0/codex-rs/windows-sandbox-rs/src/setup_provisioning.rs), [readiness/setup handling](https://github.com/openai/codex/blob/rust-v0.165.0/codex-rs/app-server/src/request_processors/windows_sandbox_processor.rs), and the same paths in `rust-v0.163.0` source. Compatibility is not inferred from nearby version numbers.

**historical**: The resource port added exact admission for `0.165.0` / `codex-cli 0.165.0`. Current packaged helper admission is documented below; an older component cannot substitute for the requested version.

| Platform | Change in this update | Acceptance boundary |
| --- | --- | --- |
| Windows | Exact-version admission and matching component identity; sequence remains recovery → readiness/setup → recovery → resource preparation | Local contracts and cross-compilation do not replace first installation, UAC, restricted-tool turns, or restart recovery |
| macOS | Does not select Windows sandbox parameters or call the recovery port; behavior is unchanged | Deterministic host tests do not prove native Windows ACL or process behavior |

**gap**: Windows hardware, signed installer, and real Desktop model/tool turns for 0.165.0 have not yet been accepted.

<a id="windows-01710-沙箱适配"></a>
### Windows 0.171.0 Sandbox Compatibility

The reviewed 0.165.0 → 0.171.0 comparison keeps `setup.rs`, `setup_error.rs`, the App Server sandbox processor, and sandbox protocol byte-identical. `acl.rs` factors handle-based DACL reading; `identity.rs` checks optional protected Core registration; `setup_provisioning.rs` verifies inherited metadata policies in registered provisioning and grants SYSTEM the bin maintenance `WRITE_DAC` right. The existing helper already recognizes SYSTEM as a trusted writer. No product ACL policy or UAC boundary is widened. Upstream registered Core remains explicitly enabled by `CODEX_WINDOWS_REGISTERED_CORE=1`; this update does not enable it.

The Adapter admits exact 0.171.0 resource/recovery interfaces. The packaged helper accepts only 0.171.0 and requires the matching authenticated component version and executable digest. Recovery, readiness/setup, recovery, and resource preparation retain their order. Source comparison and deterministic contracts do not establish Windows installation, UAC, or restricted-tool acceptance.

中文：已核对官方 0.165.0 与 0.171.0 的沙箱初始化、错误、ACL、身份、预置流程和 App Server 协议。四个文件完全相同；其余差异涉及句柄读取、可选 Core 注册及 SYSTEM 的 bin 维护权限，现有产品策略已识别 SYSTEM，不扩大 ACL 或 UAC 边界。原生辅助程序仅接受 0.171.0 及匹配的已认证组件；Windows 真机安装、UAC 和受限工具验收仍需独立完成。

### Native Context Policy

Spending and active context are separate measurements. The Adapter projects cumulative spending deltas, including incomplete responses, and native compaction checkpoints. Official Codex 0.171.0 retains the last usable usage boundary and estimates later history items, including failed output, until another usable response covers them. Its existing context policy decides when to compact. The Adapter does not infer context occupancy from billed tokens, issue an error-specific compact request, or automatically continue a failed task.

The native integration contract in `tests/integration/context.py`, called by `tests/contract_codex_isolation.py`, verifies successful and truncated output against the same native threshold with a deterministic local protocol fixture. Real Desktop model acceptance is separate.

中文：消耗用量与当前上下文占用独立处理。适配层只投影累计消耗增量和原生压缩检查点；官方 Codex 0.171.0 按最近有效用量边界，加上其后尚未覆盖的历史内容（包括失败输出）估算上下文，由原有策略统一决定压缩。不根据计费用量推断上下文，不增加异常专用压缩入口，也不自动续跑失败任务。原生协议回归与真实 Desktop 模型验收分别取证。
This update delivers local changes only; source compatibility review is not described as acceptance of native security policy or product flows.

<a id="设计决策正文流式与阶段确认解耦"></a>
## Design Decision: Decouple Body Streaming from Phase Confirmation

Confirmed on 2026-10-15: phase metadata may be delayed, but body deltas that have already arrived must not be delayed as a result.
The `phase` of `item/agentMessage/delta` may not yet be known; that does not mean the body cannot be displayed or that it should be classified as reasoning. The Adapter should send body deltas immediately and omit `phase` while it is unknown, without guessing `commentary` or `final_answer`. When the authoritative phase arrives, correct the classification through the existing completion event and message identity; do not append text that has already been output a second time.

This decision chooses “output immediately, confirm the phase later” and rejects “buffer until the phase is known, then output”: although the latter ensures that every delta has a phase, models that provide the phase only at completion would degrade to whole-body output.
It also rejects fabricated phases and frontend typing animations: the former corrupts message semantics, while the latter hides real transport latency.
Messages whose phase is already known continue to carry it on every delta. An out-of-order path where a delta arrives before `item/started` must not replay the body; a completion message that never received a delta must still be displayed through the existing completion path.

Responsibility belongs in `scholarseed_codex/turn.py`; do not add model-specific cases, timing thresholds, or a new Runtime protocol. Historical commit `0952a2966` supported real-time output with an unknown phase, while `a67ed1739` changed the behavior to wait for the phase. This change moves forward to meet the user-confirmed interaction requirement; it does not undo the entire historical commit.

Regression checks must inspect visible events after every delta and before the item/turn completes; checking only that the final text matches is insufficient. Also verify that no label is fabricated while the phase is unknown, late phase confirmation does not duplicate output, and the final phase is correct.
Real Desktop acceptance should observe the body growing multiple times before completion and verify body-delta timing in Trace. An HTTP streaming response, final screenshot, or passing contract test alone does not constitute acceptance of real streaming.

Automated protection has three layers: `tests/contract_codex_adapter.py` checks incremental sends before completion and deduplication after late phase confirmation; `apps/serve/tests/contract_codex_service.py` checks that a body with no phase is published as a product message before completion; `apps/desktop/src/web/transcript.test.ts` checks that the same message continues growing before phase confirmation and is reclassified in place afterward. These cases are included in the existing Adapter/Serve suites and Desktop test discovery path; they are not isolated scripts invoked only by hand. Real-model behavior and continuous DOM growth still require Desktop acceptance. Neither a final-response assertion nor the layered contracts in this section prove end-to-end streaming acceptance.

<a id="验证"></a>
## Verification

`CodexRuntimeSession.observe_actor` implements Runtime's optional
`RuntimeActorObservation` protocol. It verifies the target below the attached
native root through scoped descendant listings and actual parent identities,
then inspects the actor's loaded execution descendants through the existing
native activity reader. Parent and sibling activity does not make the actor
active. A native turn or background terminal in the actor's tree establishes
active execution. An unchanged idle observation returns `inactive`; logical
terminal outcomes remain product-owned. Missing ownership, unavailable native
state, unloaded threads, changed actor ancestry/tree, or a changed generation
or execution revision returns `unknown` with a safe diagnostic. The observation
revision tracks actor-subtree execution and session provenance changes separately
from ordinary text, reasoning, tool-output and usage deltas. Existing activity
and drain revisions retain every notification. The returned watermark covers the
latest admitted event, including concurrent content deltas. New sibling activity
does not invalidate a stable target; target descendants and ancestry are rechecked.
Cancellation propagates.
The read uses the attached Host and generation and cannot start a replacement
process. `tests/contract_codex_activity.py` covers these deterministic boundaries.

`CodexRuntimeSession.observe_actor` 实现 Runtime 的可选协议
`RuntimeActorObservation`。它通过限定原生根的后代列表及实际父线程身份验证目标，
再复用原生活性读取器检查该 actor 已加载的执行后代。父线程和旁支活跃不使目标
变为活跃。目标树中的原生 turn 或后台终端证明执行活跃，稳定的空闲观测返回
`inactive`，逻辑终态由产品维护。归属缺失、原生状态不可用、线程未加载、actor
祖先链及子树变化，以及代次或执行修订号变化均返回带安全诊断的 `unknown`。
观测修订号跟踪 actor 子树执行和会话来源变化，普通文本、思考、工具输出和用量增量
单独处理；原有活性及排空修订号仍保留每一条通知。返回水位覆盖最新已入队事件，
包括并发到达的内容增量。旁支新增执行不使稳定目标失效，目标后代及祖先链仍会复核。
取消继续向上传播。
查询复用已附着的 Host 和代次，不启动替代进程。
`tests/contract_codex_activity.py` 覆盖这些确定性边界。

| Platform | Actor observation behavior | Acceptance |
| --- | --- | --- |
| macOS | Generation-pinned native metadata RPCs on the existing attachment | Deterministic contracts verified locally; real product acceptance remains required |
| Windows | The same native RPC and ownership contracts | Native Windows product acceptance remains pending |

| 平台 | Actor 观测行为 | 验收 |
| --- | --- | --- |
| macOS | 在已有附件上执行固定代次的原生元数据 RPC | 本机确定性契约已验证，仍需真实产品验收 |
| Windows | 使用相同的原生 RPC 和归属契约 | 原生 Windows 产品验收待完成 |

`tests/contract_codex_adapter.py` checks ABI mapping and capability declarations; `tests/contract_codex_isolation.py` checks discovery isolation using a real App Server and hostile parent directories; Serve contracts check product projection. Contract tests cannot replace acceptance of real Electron conversations, tool calls, and official session recovery.

The Windows sandbox resource port `prepare(local_group, *, cwd)` must carry the cwd for this execution.
ABI 6 is incompatible with older host callbacks; Runtime/Codex 0.2.1 must be delivered together. Path and ACL policy remain owned by the host.

MCP's optional `startup_timeout_ms` is independent of `tool_timeout_ms` and maps to native `startup_timeout_sec`; omit that native field when unset. The fixed 0.159.0 source has a default of 30 seconds.
A credential-bearing stdio launcher emits a startup-failure event with a fixed schema on stderr, distinguishes the bindings and exec stages, and retains numeric errno/winerror and a correlation ID; stdout remains reserved for the MCP protocol.
After validating the complete schema, the host writes it to existing diagnostic logs at WARNING level without exporting free text or secrets.
This does not change version admission for Codex, MXC, sandbox ACLs, or private-state recovery.

The Windows launcher first adds itself to a private, non-breakaway KILL_ON_JOB_CLOSE Job and creates the child process only after success. If the Job cannot be created or joined, fail at the containment stage and do not execute the MCP command.
The Job handle is not inherited by the child; it remains open until this one-shot launcher exits, at which point the kernel closes it and terminates descendants. This does not depend on whether the official Job succeeds. Explicit standard streams preserve argv containing spaces/quotes and wait for the real exit code; macOS continues to use exec. Native focused verification is required for Windows forced-parent termination and descendant cleanup after normal exit; abnormal exit and reopening of the fully installed build still require CI-artifact acceptance.

The fixed build forwards MCP child-process stderr at INFO level. Managed MCP startup appends only `codex_rmcp_client::stdio_server_launcher=info` after the existing `RUST_LOG` (an empty value preserves the error default for other modules), ensuring the fixed schema reaches the host. Other stderr remains limited to summaries/fingerprints; free text is not written to product logs.

Consume native stderr in chunks, buffering at most 64 KiB per line. For an overlong line, output only its length and SHA-256, then continue reading the next line. Do not apply StreamReader's protocol line limit to the diagnostic pipe or export truncated content.

RPC rejection logs also retain the reviewed `native_stage`, `native_code_type`, and `native_code`, associated with request ID, host PID, generation, and error fingerprint. Unknown stages or absent system error codes remain empty; do not infer permission/login errors from free text. Setup-completion notifications also project the reviewed stage, system-code type, and system code. Label the initial fixed probe `bootstrap` and the fixed probe during session attachment `thread`, separately from later built-in tool checks. Recognize only reviewed ACL-helper, private-desktop, and runner errors returned by the official implementation. Do not infer unreported setup/ACL-refresh or handshake internals, and do not collect passwords, the full environment, or vendor error bodies.
