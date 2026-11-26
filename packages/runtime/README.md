# scholarseed-runtime

The neutral integration protocol and Gateway for external agent Harnesses. This package does not implement an Agent loop and does not depend on the ScholarSeed backend, Desktop, or any vendor Adapter.

`RuntimeOpenNotAppliedError` is negative proof for an initial open: it may be raised only after the Provider exclusively claims the reservation, has not called native session creation, and has completed cleanup of its own resources; it must carry the reservation identity. Cancellation, a lost creation receipt, and cleanup failure do not satisfy this contract. This is an optional additive contract; other errors provide no safe-retry guarantee, and the ABI is unchanged.

`contract.incident.RUNTIME_TURN_NOT_SUBMITTED` is an explicit negative-proof error code for a Turn: it may be reported in `safe_error` and `error_code` of `TURN_FAILED` only when the executor proves that it did not attempt the write, or the vendor explicitly did not accept it. `USER_RETRYABLE` by itself is not proof of non-submission; if a write was attempted but the acceptance result is missing, the status must still be `TURN_UNKNOWN`. This error code does not grant automatic retry permission, rewrite historical unknown results, or replace host admission and safety checks.
`CommandReceipt.ACCEPTED` or product-recorded input alone cannot prove that the vendor accepted the Turn.

<a id="代码入口"></a>
## Code Entry Points

- `scholarseed_runtime/contract/`: Public data contracts for Providers, Sessions, commands, events, approval callbacks, capability declarations, session bindings, and related items.
- `scholarseed_runtime/gateway/catalog.py`: Discovers Providers from the `scholarseed_runtime.providers` entry point in installed distributions and checks the ABI, duplicate IDs, and aliases.
- `scholarseed_runtime/gateway/driver.py`: Single-event consumer, binding and sequence validation, and association of command receipts with final results.

Product manifest enablement policy, user authentication, message queues, SSE, and databases are outside this package and owned by `apps/serve/service/`; Codex's native protocol and process execution are owned by `packages/adapters/codex/`.

`ModelCapabilities.native_web_search` can declare whether a model connection can perform server-side native search; `None` means undeclared and `False` means explicitly unsupported. When a host translates protocols through a model bridge, it should pass through the actual upstream capabilities and must not substitute the bridge's inbound protocol. This declaration does not restrict ordinary function search or browser search performed by the host.

`ModelCapabilities.native_agent_messages` declares whether the connection supports native multi-agent communication input; `None` preserves the vendor default, while `False` requires the Adapter to use a compatible local-tool collaboration protocol and does not mean that subtasks are disabled. The declaration belongs to both the model catalog entry and the current model intent, and participates in frozen-catalog and reconfiguration identity; it does not authorize transforming ciphertext or rewriting persisted history.

<a id="接入一个 Harness"></a>
<a id="接入一个-harness"></a>
## Integrating a Harness

The optional `contract.session.RuntimeActorObservation` protocol exposes
`observe_actor(actor_id)` for a verified native descendant and its execution
descendants. Its frozen `ActorObservation` carries `actor_id`, `state`,
`generation`, `revision`, `watermark`, and `safe_error`. `ActorActivityState`
declares `active`, `inactive`, and `unknown`. The executor checks native ownership
before observing activity and invalidates the observation when its attachment,
generation, execution revision, or verified actor ancestry/tree changes during
the read. Known content deltas may advance the returned watermark to the latest
admitted event without invalidating execution evidence. This watermark remains
the product's projection barrier. Inactive execution
leaves logical completion to the product's durable terminal facts. The product
still validates the current task and attempt before and after observation.
This additive protocol preserves the required Session SPI and ABI 6.
`RuntimeDriver.wait_for_projection(watermark)` waits for durable product projection
through the actor observation's admitted event watermark without taking another
native activity snapshot. It rejects invalid watermarks, missing or closed consumers,
and consumer failure/cancellation. Cancelling the waiter does not cancel event
consumption. `drain_observations()` retains its full-session activity snapshot barrier.


可选协议 `contract.session.RuntimeActorObservation` 提供 `observe_actor(actor_id)`，
观测已验证的原生后代及其执行后代。冻结的 `ActorObservation` 包含 `actor_id`、
`state`、`generation`、`revision`、`watermark` 和 `safe_error`，状态枚举为
`active`、`inactive`、`unknown`。执行器先验证原生归属，读取期间附件、代次、
执行修订号或已验证的 actor 祖先链及子树变化时使观测失效。已知内容增量可使返回
水位推进至最新已入队事件，同时保留执行证据的有效性；该水位仍是产品的投影屏障。
空闲执行的逻辑完成结果由产品持久终态决定。
产品仍须在观测前后验证当前任务及执行归属。该增量协议保留必需的 Session SPI 和 ABI 6。
`RuntimeDriver.wait_for_projection(watermark)` 等待产品持久投影达到 actor 观测返回的
已入队事件水位，不重新读取原生活动快照。水位无效、消费者缺失或已关闭、消费失败或被取消
均会拒绝；取消等待者不会取消事件消费。`drain_observations()` 保持整个会话的活动快照屏障。


`ResourcePolicy.refresh_before_turn` is an explicit Provider opt-in, not an operating-system switch. Healthy session attachments are reused by default; only a Provider that declares it needs reattachment requests safe suspension before admission of a new Turn on an idle Thread, and the suspension and subsequent resource request use the same deadline. Codex does not enable this on either macOS or Windows.

The optional `contract.provider.RuntimeHostRetirement` allows a host, when revoking a verified login identity, to synchronously fence off the old shared domain; it does not interrupt admitted operations or return a process-release receipt. The Adapter must still confirm physical release through safe draining.

The optional `contract.provider.RuntimeHostReconfiguration` contract and `host_reconfiguration` capability support product-authorization-intent-driven switching of shared Host configuration. The host first blocks new root tasks and drains attachments and execution resources; after the Provider proves the old physical process has exited, it atomically lifts the configuration lock and initializes the specified target. Ordinary `reserve`/`prewarm` and `release_idle_resources` do not switch configuration automatically; unknown exits or writes remain fenced and must not be misrepresented as rollback. This additive protocol does not change the ABI. `APPLIED` does not prove that a real model Turn succeeded and does not create a Session or Turn.

The optional `turn_confirmation` capability and `contract.session.RuntimeTurnConfirmation` provide two-phase risk confirmation for an unknown submission without changing the required SPI or ABI 6. The exact target includes the product/native session, client, incident, and failure generation; the ticket is bound to the executor instance, active revision, and observation watermark. The Gateway commits the confirmation only after the watermark has been durably projected; it rejects on consumption failure. `APPLIED` proves only that the admission ambiguity for this submission was safely resolved by the executor; it does not prove that the original submission succeeded, failed, or was not executed, and does not authorize replay. Serve persists the product decision and confirmation credential.

The optional `thread_replacement` capability and `contract.session.RuntimeThreadReplacement` provide a two-phase closure port after a native thread becomes unrecoverable. The target includes the complete binding, product command, the current thread-recovery failure incident, and the original failure generation; `ThreadReplacementProof` preserves the exact missing generation and observation watermark. The Gateway verifies identity and waits for projection of the original observation watermark; the product persists the replacement fence before submitting the ticket. `APPLIED` proves only that the old attachment was closed and the original execution process actually exited and finished cleanup; it does not prove that the old Turn was unsubmitted, unexecuted, or resolved. It is independent of the non-submission proof in `EmptyThreadReplacementProof`; it does not resolve the original unknown result or authorize replay. The product is responsible for candidate creation, atomic binding switch, context reconstruction, and bounded continuation; it explicitly rejects when the old capability is missing. This optional additive contract does not change the required SPI or ABI 6; real cross-platform failure recovery still requires product acceptance.

The optional `contract.provider.RuntimeHostWarmup` contract and `host_warmup` capability support warming up a Host at application startup; `contract.command.HostWarmupRequest` must explicitly declare the shared authorization domain and still uses the existing model and secret ports. `APPLIED` proves only Host protocol initialization; it does not create a Session/Thread/Turn or prove that a model call succeeded or upstream authentication is valid. A healthy Host can remain resident independently of attachments, and exit is still coordinated through explicit draining and `shutdown`. This additive protocol does not change the required Provider SPI or ABI 6; it is not called implicitly when the capability is undeclared.

`shared_host_control` declares that the execution Host is reused even without Thread control. The optional `host` in inventory and skill-configuration requests must include the real authorization domain and complete `HostWarmupRequest` startup intent; if missing, an anonymous identity must not be inferred and an arbitrary existing Host must not be selected. `RuntimeInventory.host_identity` is a non-authorizing identity/generation marker for cache verification; the host still validates the complete intent before each cache use and does not parse or persist a compatibility summary. Codex declaring this capability does not accept standalone `launch_secrets` for inventory; secrets are resolved only from the complete host intent. When shared configuration is busy, return `runtime_host_busy`; when the write result cannot be confirmed, remain fenced and return `runtime_host_configuration_uncertain`. Other configuration publication must not clear this failure.

`ResourceReceipt.safe_error=runtime_host_configuration_conflict` means that the request is incompatible with the process context of the resident execution Host. The Provider rejects admission and is not authorized to create another execution process, evict existing resources, or interrupt other work. Warmup may return `RESTART_REQUIRED` with the same safety code; this receipt is not permission to restart, and the host must separately perform explicit confirmation and complete draining. The receipt carries no credentials, environment, or compatibility summary.

An ABI 6 Provider must provide a side-effect-free `storage_roots()` returning an immutable tuple of `StorageRoot(path, create)`: `path` is an absolute Path, and `create` must be an explicitly provided Boolean. It declares only whether the host may prepare a missing directory structure; it does not allow changing existing permissions or reading/writing data on that basis. For a shared path, preparation is allowed only if every declaration permits creation; otherwise, a missing path must cause an error. Explicitly return an empty tuple when there is no persistent state. The declaration is called before configuration/execution and must not create directories, start processes, or prepare authentication. The Catalog checks the selected Provider's declaration and explicitly rejects old ABIs or a missing declaration.

`storage_roots(inspection)` is the read-only discovery phase after root eligibility has been granted. The Provider may read bounded files in selected directories only through the public `StorageInspection.selected/read` API; for an unselected source, it first returns the directory declaration so the host can grant eligibility in the next round. The no-argument phase must not open persistent files. Neither phase performs business writes. The Catalog's `inspect_storage` also records each read source's path, existence, length, and SHA-256, and returns an immutable `StorageInventory`; if the same file is read repeatedly during one discovery and its contents change, the operation is rejected. The read-only view given to the Provider expires when the synchronous discovery call ends; the host retains eligibility for the underlying directories. Fingerprints are for comparing discovery snapshots, not proof of compatibility with older-version reads, and should not be written to public diagnostic logs. These paths are only an inventory; the host still coordinates actual directory occupancy, data-format validation, and revalidation after root changes. The host provides the session workspace separately; a directory declaration must not be treated as permission to restart.

The current Provider configuration can inject a physical-resource lease factory. The Adapter acquires a lease before creating a native resource and closes it only after confirming that the OS lifecycle has ended; return of the last request cannot substitute for release.
`release_idle_resources` releases only unowned resources confirmed idle. Returning `APPLIED` means that this inspection found no remaining resources; it does not permanently close the Provider or block admission of new work. The caller must coordinate admission and other activity independently and must not treat this receipt directly as permission to restart the application. Final `shutdown` retains its separate semantics.

An independent Adapter implements `contract.provider.RuntimeProvider` and `contract.session.RuntimeSession`, and registers its factory in its own `pyproject.toml`:

```toml
[project.entry-points."scholarseed_runtime.providers"]
example = "example_adapter.provider:provider"
```

The factory descriptor's runtime ID must match the entry point name, and its ABI must equal the host's current version. Actual capabilities are declared through capability declarations; unsupported capabilities must explicitly return unsupported, not simulate an implementation.

<a id="边界与验证"></a>
## Boundaries and Verification

The optional `process_sharing_scope` in an Open/Resume request is a process-sharing authorization domain declared by the trusted host; it does not replace `execution_scope`, the product session, or native session identity. An empty value does not authorize sharing across execution scopes; a non-empty value is not a mandatory sharing requirement either. The Provider must still check platform, authentication, and process-configuration compatibility, and must remain exclusive if sharing is unsupported. The shared domain is not a credential and must not be used to infer or combine permissions; credential-value changes must still be resolved through the existing security port and admitted again. This additive intent does not require older Providers to implement reuse; the ABI is unchanged.

`execution_environment` in Open/Resume carries only non-sensitive session-tool configuration (for example, a session-private compilation cache). It does not change the Host startup environment or grant directory or network permissions. Credentials are still passed through `launch_secrets` and `secret_port`. The Provider must preserve execution configuration during recovery and the existing security semantics for environment inheritance.

`PermissionIntent.read_only_roots` declares narrow readable exceptions strictly inside `deny_read_roots`. Providers must enforce these paired rules together or reject execution; silently ignoring the denials is not supported. This is separate from optional legacy deny-only intent. The official Codex adapter projects the pair through each Thread's filesystem profile, preserving a shared Host; changing the scope requires a new attachment. Explicit full-access mode retains its authorized unsandboxed semantics.

`OpenSessionRequest` distinguishes `required_capabilities` (reject if unavailable) from `optional_capabilities` (negotiate according to the actual model/vendor and do not enable if unsupported). The two must not overlap; cancellation, credential failures, and process failures are not “unsupported” and must still be propagated and cleaned up. The Session binding's capability set records the actually enabled state, while the separate `optional_capabilities` preserves the strength of the requirement; recovery must not upgrade it to required.

The distribution name is `scholarseed-runtime`, and the import name is `scholarseed_runtime`; there is no `damoagent` compatibility forwarding layer, and user paths are not initialized. The repository-root `tests/contract_runtime_gateway.py` and `tests/contract_runtime_driver.py` check general mechanisms, and the release gate checks wheel contents; real product acceptance still requires running ScholarSeed Desktop.

The Windows sandbox resource port `prepare(local_group, *, cwd)` must carry the cwd for this execution.
ABI 6 is incompatible with old host callbacks; Runtime/Codex 0.2.1 must be delivered together. Path and ACL policies remain host-owned.
