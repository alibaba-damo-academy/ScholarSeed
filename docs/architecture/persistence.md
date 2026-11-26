---
id: docs-persistence
title: "Persistence Boundaries: Path Owners, Project Databases, and User Asset Retention"
doc_type: architecture
category: architecture
status: active
date: 2026-10-10
updated: 2026-10-17
keywords: [architecture, persistence, session, trace, runtime]
summary: "Choose persistence scope based on whether data moves with a project; paths are defined by their Owners, project databases share resolution and connection rules, and migrations preserve user assets."
code_refs:
  - "apps/serve/service/paths.py"
  - "apps/serve/service/brand.py"
  - "apps/serve/service/bootstrap.py"
  - "apps/serve/service/platform/content.py"
  - "apps/serve/service/content/service/port.py"
  - "apps/serve/service/content/service/space.py"
  - "apps/serve/service/persistence/project.py"
  - "apps/serve/service/chat/persistence/catalog.py"
  - "apps/serve/service/identity/persistence/handoff.py"
  - "apps/serve/tests/contract_project_database.py"
  - "apps/serve/tests/contract_session_catalog.py"
  - "packages/damoatrace/damoatrace/paths.py"
  - "packages/adapters/codex/scholarseed_codex/environment.py"
  - "scripts/ci/lint.py"
  - "apps/desktop/scripts/cd/build.cjs"
---

# Persistence Boundaries

Use this page when adding or changing persistence, checking path ownership, or reviewing migration safety. It explains mechanisms and invariants; it is not a migration script or fixed procedure. Source inspection describes the current implementation and does not prove real-product behavior, recovery, or cross-platform acceptance; see Section 6 for acceptance boundaries. Maintain cross-domain knowledge ownership according to the [Knowledge Architecture Standard](knowledge.md).

## 1. Path Sources of Truth and Startup Projection

| Owner | Current contract and rationale |
| --- | --- |
| Serve: [`service/paths.py`](../../apps/serve/service/paths.py) | The product user root is read from `SCHOLARSEED_HOME` by `global_home()`; when unset, `brand.default_home()` selects `~/.scholarseed`. Product business paths do not belong in Runtime, and business code must not reconstruct them with `Path.home()`. |
| Product entry point: [`service/brand.py`](../../apps/serve/service/brand.py) | Before path consumers are imported, `apply_runtime_defaults()` uses `setdefault` to project the Trace home, ledger root, and Codex home; explicit environment configuration is not overridden. Path constants are evaluated at import time, so changing the environment afterward is not a reliable reconfiguration method. A package-name change is not a reason to migrate existing user directories or databases. |
| Trace: [`damoatrace/paths.py`](../../packages/damoatrace/damoatrace/paths.py) | `TracePaths` owns `DAMOATRACE_HOME` and `DAMOATRACE_LEDGER_ROOT`; standalone use defaults to `~/.damoatrace`. The product entry point supplies a default product root, but does not move the Trace implementation into Serve. |
| Codex Adapter: [`environment.py`](../../packages/adapters/codex/scholarseed_codex/environment.py) | `runtime_home()` reads `SCHOLARSEED_CODEX_HOME` and defaults to `~/.codex` when used independently; the product projects `codex/` under the user root by default. The Adapter does not depend on `service.*`; its storage configuration must also follow the `runtime_storage_roots()` contract. |
| Runtime: [`包 README` (package README)](../../packages/runtime/README.md) | Public contracts and the Gateway do not resolve the product home or initialize user directories. Do not restore the old `DAMOAGENT_HOME` forwarding or Harness path layer. |

The old `VEDA_*` product environment-variable prefix is deprecated and is not a new configuration entry point. The product root uses `SCHOLARSEED_HOME`; Trace and Codex retain variables owned by their respective Owners. The repository's [`lint.py`](../../scripts/ci/lint.py) prevents tracked files from reintroducing the old prefix. `VEDA_DESKTOP_DEFAULT_CONFIG`, retained in [`build.cjs`](../../apps/desktop/scripts/cd/build.cjs), is used only to reject old input and does not indicate compatibility support. Old names in historical text or negative tests are not a basis for runtime configuration. Check the Owner that actually reads a variable before adding one.

The workspace is not the user-state root. [`bootstrap.resolve_workspace_root()`](../../apps/serve/service/bootstrap.py) is the sole resolution Owner: product settings take precedence, followed by `SCHOLARSEED_DEFAULT_WORKSPACE`, then the directory injected by the caller, and finally the process cwd. Do not restore the removed import-time `DEFAULT_WORKSPACE_DIR` constant or change precedence for test isolation. Resolving it independently at different entry points would cause the roots used by logs, registration, and actual operations to drift.

### Desktop Startup Selection and Next-Startup Pointer

Chromium `sessionData` is frozen by the same Storage Owner before the Session is created. The default valid `userData` (the current application name under Electron `appData`) continues to use the existing account-level session directory partitioned by credential lane, preserving existing sign-in state, caches, and browser partitions. A custom valid profile uses a session directory partitioned by lane under its own `userData` and is no longer redirected to another profile's shared directory. This rule does not depend on the test Home, workspace, or CDP port; a valid profile restored by an update follows the same selection. Historical shared data is not copied, migrated, or deleted automatically, and must not be assumed to belong to a particular custom profile. Path normalization is used only to classify the default profile; it does not replace native pin/lineage or reparse-point admission.

The [storage Owner](../../apps/desktop/src/main/storage.ts) selects first, then publishes a frozen snapshot after startup checks; consumers' `desktopHome()` reads only that snapshot and does not resolve the path again after a backend restart or environment change. Selection precedence is explicit environment, the `userData` pointer, then the default. Native startup observation must also verify the actual path and source identity; string normalization does not establish that a directory is safe to use. Selection does not itself mean admission or publication.

The current first-run advanced selection on non-Windows is constrained by `canCommitDataHome` and consumes a one-time selection before side effects. Committing the pointer affects only the next startup; it does not migrate existing databases, active writers, or vendor-private data. A persistence receipt may fail after successful publication; do not select a second directory without a basis. Windows does not provide this runtime pointer entry point, which does not authorize changing the registry or user configuration. The default project-container root is separate from the user home. Verify packaged and development branches separately, and do not use the old proposal's “same parent directory” rule to override explicit workspace settings.

Changes to this boundary require verification of startup ordering, pointer/environment conflicts, failures and restarts, native observation, and preservation of existing assets. The presence of current code does not prove that cross-process data-domain admission or exclusive legacy migration has passed. This page does not grant migration authority.

Changing product identity or package name does not authorize user-data migration. At startup, do not automatically copy, move, merge, or overwrite content because an old directory exists, and do not introduce dual writes or forwarding from an old entry point to obscure path ownership. If migration is necessary, separately establish authorization, source and target, conflict handling, and data-retention rules, then verify it through an explicit, auditable offline operation. This page neither provides nor proves the existence of such a migration tool. Old names in negative tests, historical input, or necessary compatibility reads do not restore an old runtime Owner; a repository-wide zero-match result is not a substitute for verifying the boundary.

The Codex Adapter accepts only remote model connections explicitly supplied by the host. `prepare_codex_runtime_home()` prepares thread storage only; it does not parse, copy, or refresh a personal `auth.json`, and does not inherit personal model-provider configuration. Existing authentication files are neither migrated nor deleted; managed processes use `ephemeral` to prevent fallback to persistent credentials. Thread restoration uses only the official App Server API; reading a vendor-private database or copying a rollout is not a recovery strategy. The Adapter owns these mechanisms; Serve must not invent a compatibility path.

`paths.storage_instance_id()` computes an irreversible fingerprint of the normalized persistence root so the client can check whether the loopback backend belongs to the same storage profile; health responses do not expose the original path. This alone does not prove business availability, authorization, or successful recovery.

## 2. User-Level State and Reasons for Isolation

### Cross-Process Coordination and Retirement of the Old Directory

Desktop and standalone Serve share the account-level registry. On macOS each
slot uses a permanent file with a nonblocking `flock`; on Windows each slot uses
a byte range in the bound shared file. The SQLite write transaction covers
both lookup and acquisition. Reclaiming a macOS slot removes its mapping and
keeps its lock file available for reuse. A preexisting macOS byte-range binding
blocks admission so that both protocols cannot grant access to the same data.

Desktop and standalone Serve on macOS and Windows use the account-level
`.scholarseed-locks-v2` by default. SQLite write transactions serialize slot allocation and reclamation. macOS uses a nonblocking `flock` on each `slot-<编号>` (`slot-<number>`) file; Windows uses a native byte-range lock on the shared file. The native lock is acquired while the allocation transaction is held. Reclamation verifies the exclusive lock and persistent references in the same transaction, then deletes the slot mapping. Releasing a lease attempts reclamation; rebinding a directory checks crash-left slots in batches. Physical file identity is verified for both the fixed binding file and the SQLite main database. macOS slot files are retained for reuse of their numbers, and the registry rejects old byte-range bindings. Process families under the directory and incomplete change records retain their respective recovery rules.

Serve on macOS passes the admitted storage occupancy descriptor to the Codex app-server. A child process that inherits the descriptor holds the corresponding lock until it closes the descriptor or exits. Windows continues to use the existing Job object to manage the runtime process family.

On Windows and macOS, Desktop and Serve remove the account-level
`.scholarseed-coordination` directory at startup before using
`.scholarseed-locks-v2`. A missing legacy directory is expected. On a filesystem
error, startup logs the failure and continues, and the next startup retries cleanup.
An older version may recreate the directory
while the new version runs, and their locks cannot coordinate concurrent access.
Standalone Serve on Linux continues to use the original coordination protocol.

At startup, Desktop and Serve on Windows and macOS remove the account-level
`.scholarseed-coordination` (the legacy directory), then use `.scholarseed-locks-v2`.
If the legacy directory is absent, startup continues. If deletion encounters a filesystem error, startup logs the failure and continues; the next startup retries cleanup. An older version may recreate the old directory while the new version runs, and the two lock protocols cannot coordinate concurrent access. Standalone Serve on Linux continues to use the original coordination protocol.

Implementation entry points: [Desktop registry](../../apps/desktop/native/registry.cjs), [Serve registry](../../apps/serve/service/platform/registry.py), and [offline cleanup](../../apps/serve/service/platform/retirement.py).

Use [`service/paths.py`](../../apps/serve/service/paths.py) as the complete path inventory; the table below routes by purpose and is not a second enumerable constants list. The `SYSTEM_LOG` log is at `logs/scholarseed.log` under the product root; `TracePaths` determines Trace's `app`, `trace`, and `metrics` subdirectories. The existence of historical agents, packs, daemon, or REPL directories does not prove that the product still provides the old Harness capabilities.

| State | Constants and Owner | Distinctions that must be preserved |
| --- | --- | --- |
| Operation records, sessions, and project identity | `SERVICE_ACTIONS_DB`, `SESSION_CATALOG_DB`, `CONTENT_DB`; business persistence modules | The product operation envelope is not Trace. Cross-project session directories and project identity belong under the user root and must not be copied with a single project. |
| Session execution files | `SESSION_RUNTIME_DIR`, `SESSION_OUTPUT_DIRNAME`, `SESSION_ATTACHMENT_DIRNAME`; chat domain | Session directories contain `outputs/` and `attachments/`. Check the Owner for other artifact layouts; do not infer recoverability from directory names. |
| Desktop sign-in handoff | `DESKTOP_HANDOFF_DB`; [`identity/persistence/handoff.py`](../../apps/serve/service/identity/persistence/handoff.py) | A leased claim and one-time code have short lifetimes and frequent writes, separate from long-lived session directories. Call `transaction(..., private=True)`; do not put a plaintext code in a project database. |
| Connection configuration and product preferences | `CONFIG_PATH` versus `SERVE_SETTINGS_FILE` | `config.json` contains model/provider connection configuration; `service/settings.json` contains product preferences. Do not mix in preferences such as default permissions. |
| Authentication, memory, skills, and project list | `AUTH_FILE`, `CREDENTIALS_FILE`, `USER_MEMORY_CONFIG_FILE`, `USER_MEMORY_DIR`, `SERVICE_SKILL_STATE_FILE`, `SERVICE_PROJECTS_FILE` | Basic HTTP authentication, CLI credentials, user memory, skill toggles, and the cross-project list each have an Owner. Local HTTP authentication is not model authorization. |
| Skill content and test sessions | `SERVICE_SKILLS_DIR`, `SERVICE_BUNDLED_SKILLS_DIR`, `SERVICE_CASES_DIR` | User `skills/` is mutable. Bundled skills come from code under `capabilities/skills/`; they are not home state, and user skills must not be copied into the package. `test_sessions/` is test state, not a basis for production session recovery. |
| Component revisions, UI packages, and interactions | `SERVICE_COMPONENTS_DATABASE`; [component registry](../../apps/serve/service/capabilities/service/components.py) | SQLite indexes card bindings and component revisions. Each session owns a private `cards.json`; revisions and UI payloads are shared by fingerprint under the component data directory. |
| Literature data | `SERVICE_LITERATURE_DATABASE`, `SERVICE_LITERATURE_FILES_DIR`; [`literature/persistence/store.py`](../../apps/serve/service/literature/persistence/store.py) | The current literature store defaults to user-level SQLite. Do not continue documenting the old `.scholarseed/literature.json` as the store's current on-disk representation. |

**Literature sharing and project projection:** The same `literature_id` can be associated with multiple projects. The literature Repository manages project associations in `literature_projects`; switching projects does not create a second authoritative bibliographic record. Folder classification separately uses global/project scopes; a shared object is not thereby unrestricted. The [counts route](../../apps/serve/service/literature/api/catalogue.py) checks project scope before reading that project's view. Project lists, counts, details, and navigation context must each preserve scope. The [repository contract](../../apps/serve/tests/contract_literature_store.py) verifies cross-project projection for the same ID; it does not prove immediate synchronization across every UI entry point, attachment/reading record, or open title. Real regression must compare object and attachment identities, notes/annotations, and results after refresh across projects A and B and the global view. A healthy model turn proves only connectivity and cannot replace synchronization acceptance; a historical report of conflict-free copies does not mean that arbitrary new imports are automatically deduplicated.

Bridge execution grants are ephemeral rather than user assets. `paths.bridge_context_directory()` keeps macOS at `<SCHOLARSEED_HOME>/bridge-contexts/<scope>/context.json`. On Windows it selects `<OS ProgramData>/ScholarSeed-Bridge-<account SID SHA-256>/<storage-instance SHA-256>/bridge-contexts/<scope>/context.json`; ProgramData comes from `SHGetKnownFolderPath`, not environment text or a hardcoded drive. Account and profile names avoid directory collisions, not sandbox-task read isolation. Only the fixed product namespace receives ACL preparation; each live grant is readable by the verified sandbox group and writable only by trusted host authorities. Existing private-profile grant files are not migrated, copied or automatically cleaned. The host's in-memory grant and turn checks determine authority; leftover files after a crash cannot restore it. See the [Bridge authorization contract](serve.md#product-tool-contract-discovery-and-bounded-correction).

`paths.service_deny_read_roots()` collects business databases and their WAL/SHM sidecars file by file, and includes dedicated private directories; protecting only the main database would miss the latest writes. Do not deny the entire `SERVICE_DIR`, which also contains the controlled bridge and session working directories. When adding state, check this consumer and the actual authorization boundary; path naming is not access control.

The Literature L1 storage interface reuses existing AI results and segmentation tables in `literature/persistence/analysis.py`. Extraction checkpoints are bound to the literature item, file revision, and attachment ID; `summary` stores the complete result, while metadata queries project only eligibility fields. A known reading-depth mislabel from an old producer is corrected only in the read projection; the original JSON is not rewritten. Writes use explicit column names to preserve existing extra columns. No separate database is added and no re-extraction occurs at startup. The literature domain's `reading_state()` determines only structure and source version; it does not establish evidence quality, review eligibility, or acceptance of a new consumer flow.

### Component UI Storage Maintenance

Card data, drafts, copy content, and revisions are written atomically to each session's `cards.json`. SQLite retains lookup keys, session scope, resource digests, and references. The [component registry](../../apps/serve/service/capabilities/service/components.py) reads legacy rows until their replacement has been durably published. It verifies legacy snapshot digests during export and verifies the external resource digests on reads.

The [maintenance runner](../../apps/serve/service/capabilities/service/maintenance.py) starts after workbench admission. It exports one legacy record at a time when session activity is idle and checks for foreground work during the batch. An interrupted batch preserves the legacy index for retry. Once export finishes, qualified SQLite maintenance reclaims free pages. The offline `scholarseed-serve maintain-component-storage` entry uses the same export with exclusive service-directory admission and supports custom `SCHOLARSEED_HOME` values.

UI retention counts distinct sessions plus active system and enabled-revision references. Permanent deletion releases the session's card file and indexes after session removal commits; archiving preserves them for restoration. A retired package is collected when its last reference disappears. A failed unlink retains the package row for retry. An equivalent official UI update can switch historical resource references when its exported contract and runtime files are identical. The card's original binding and payload are preserved. Other historical revisions keep their pinned packages.

### Windows Private Configuration and Runtime Directory Permissions

The identities for SYSTEM, Administrators, and OWNER RIGHTS are obtained uniformly by `service.platform.windows` through Windows `CreateWellKnownSid`; directory admission and private checks use the same source. The current user is read from the process token; no machine or user SID allowlist is configured. Sharing an identity source does not merge authorization policies.

For ordinary product data on Windows (the `userData` pointer, home, coordination records, sessions, logs, and configuration), the effective permissions are the current process's actual open/read/create/write/lock permissions. Existing directories and files are no longer subjected to an additional exclusivity audit for other SIDs or the owner; startup does not stop solely because permissions are shared through inheritance. Actual access denial still fails, and startup does not restore access by automatically rewriting existing ACLs. Newly created objects retain an explicit private descriptor. PRIVATE is a product-record/concurrency-domain role, not a guarantee of cross-account isolation on Windows: writers authorized by the operating system can modify the data and coordination records.

The dedicated permission contracts for explicit `windows.validate_private`, protected operations, and the sandbox remain. The native INSTALLATION role and Python InstallationBinding for the installation tree continue to check the root, internal directories, and seed files; they are not weakened by the relaxed ordinary-data policy. Code signing, component eligibility, and privileged cleanup do not inherit ordinary-data permissions.

Identity, reparse-point, hard-link, lock, atomic-publication, and uncertain-release checks remain; macOS/POSIX rules are unchanged. Targeted contracts such as `contract_lease` and `contract_browser_storage` cover native ACL and data operations. For this round, only lightweight verification is requested and no package build is performed; contract tests do not prove full post-install product acceptance.

### Session Bodies and Scheduled Maintenance

High-frequency streaming events are owned by `chat/persistence/blocks.py`; their location uses the path Owner's
`SESSION_BLOCK_SUFFIX`. For each block, SQLite records the sequence range, committed file range, verification digest, and idempotency-filter digest;
SQLite records each block's sequence range, committed file range, verification digest, and idempotency-filter digest; it does not create another event row or body-digest row for every increment. Blocks retain original event sequence numbers, global identity, timestamps, idempotency keys, and fully reversible bodies. A cumulative answer snapshot stores a prefix reference and suffix only when it extends the same message identity in the same block; rewrites, clears, and shortened values are stored in full. Original increments for reasoning and tool output retain their semantics. Encoded size, expanded size, and event count are all bounded; a large single value gets its own block and remains subject to the original single-value limit.

Writes append a new frame and sync the file before the SQL transaction may commit the block range and session cursor; an uncommitted tail cannot be replayed. Snapshot reads are bound to the committed range: if a concurrent append or tail rollback occurs, the digest of the range already read is checked again. Valid tail changes are allowed, but file-identity replacement, a shortened committed range, or a rewritten body is rejected.
Block files are isolated per session; physical append order and logical event sequence numbers are checked separately, allowing existing data migration to interleave with new events. Idempotency filtering only narrows candidates; the original key and complete event are still compared, so a hash match is not treated as business equality. `ProductEventStore` merges blocks and sparse state events while preserving reconnects from any sequence number, pagination, and recovery projections. `session_artifact_source` stores only source identities actually referenced by artifacts. A new reference must verify the real event in the same transaction, and update checks verify the source as well; block migration must not trigger cascading artifact deletion through the original event foreign key.

The persistent namespace token, filename, and complete file header jointly establish ownership of a block directory. Exclusive maintenance cleans up a matching file only when there are no committed block references; unknown files and missing or corrupted namespaces are retained and reported as errors.

`chat/persistence/journal.py` owns the body JSONL for sparse state events and session state. Its location is derived by paths from
`SESSION_BODY_SUFFIX` to derive a dedicated directory alongside the session database; `service_deny_read_roots()` protects it. SQLite stores the generation, content digest, offset, length, commit boundary, and explicit reference columns for each business table; event IDs, sequence numbers, idempotency keys, timestamps, and runtime identity remain unchanged. New body content is written and synced to disk before its reference is committed in the same SQL transaction; a tail left by rollback is not committed history. Reads verify the digest, boundaries, and fixed file identity, and fail explicitly on corruption. Each Owner restores queues, approvals, history prefixes, and recovery events; no implicit conversion through a global `row_factory` is used.

Startup initializes only the required schema; it does not migrate historical bodies, scan fragments, or run VACUUM.
Serve schedules one read-only, budgeted check after startup and requests another after session deletion commits. Concurrent requests are coalesced. The check reports actionable work and leaves admission open. A busy or over-budget observation is deferred until the next signal or an explicit maintenance invocation. Existing readers continue to read both storage formats.

After stopping users of the data directory, run `scholarseed-serve maintain-session-storage`. Set `SCHOLARSEED_HOME` to the actual Desktop data directory if it differs from the default. The command takes native exclusive qualification on the directory containing session storage and refuses a conflicting owner before touching session data. It rechecks the catalog, migrates a bounded batch and only deletes old rows after verification. Run it again if the command reports pending work. The two-second migration budget is cooperative; filesystem synchronization can take longer. It serves no requests and acquires no authority over unrelated project roots.

书深在启动完成后和会话删除提交后触发有预算的只读检查，同一时间的信号合并。发现待维护数据只记录诊断，在线服务仍可读取新旧格式。退出使用该数据目录的实例后，可执行 `scholarseed-serve maintain-session-storage`。若 Desktop 使用自定义数据目录，先设置 `SCHOLARSEED_HOME` 指向该目录。命令先取得会话存储所在目录的原生独占资格，再重新检查并分批处理；遇到占用会拒绝，报告仍有待处理工作时可再次运行。该命令不启动服务，也不申请无关项目目录的独占权限。

Physical reclamation is considered only after migration completes. When DBSTAT page gaps plus freelist reach the established threshold, disk space is checked and SQLite atomic VACUUM and checkpoint are run. The SQL progress budget can interrupt the rewrite, but filesystem synchronization is not a hard real-time operation. Unknown tables without primary keys and sparse `sqlite_sequence` rowids continue to be skipped for reclamation, preserving user assets. Body logs are reclaimed by generation: first persist a staging manifest, copy and verify live references, sync the new file, then atomically commit the new index and generation. After commit, clean up only files in the retired manifest. Cleanup verifies the file-header nonce and identity and does not scan for and delete unknown files. A failure or interruption does not publish an incomplete artifact and leaves the manifest in place. If file-header ownership cannot be verified, retain the file and report an error for manual verification; do not claim that every interruption can be cleaned up automatically.
Maintenance diagnostics carry a phase and start/finish/failure marker. Directory qualification, occupancy and release are distinguishable from migration, orphan block cleanup, body-log compaction and SQLite reclamation. Failures include the exception type and available native or SQLite error codes. 维护日志按阶段记录开始、结束和失败，并区分目录准入与释放、迁移、孤立事件块清理、正文压缩和 SQLite 回收。失败记录异常类型及可用的原生或 SQLite 错误码。

Update checks use the explicit original database path to validate external bodies protected by directory admission. The journal Owner checks every index boundary and file identity; each business reader validates each referenced body, avoiding repeated full reads. Previews do not create or migrate body files.

On macOS, registry file identity checks observe metadata and ACLs without opening or closing the database file. Closing an extra descriptor would cancel the process's POSIX SQLite locks, including locks held by other worker threads. Metadata and ACLs are read relative to the pinned parent with `getattrlistat`, including paths longer than `MAXPATHLEN`; file type, single-link ownership, actual access, ACL policy, volume and persistent identity checks remain required. Windows retains its handle-based identity checks.

Startup source discovery uses one explicit read-only batch. At entry and exit, it validates every occupied directory binding; within the batch, native file operations still check permissions, identity, and size. A temporary read view grants no write access, cannot be nested, and cannot be used after exit. Any failure inside the batch rejects the entire result; if release state is uncertain, preserve the original exception and stop further releases. Admission is not cached across discovery iterations, and configuration-decoding order and per-file limits remain unchanged.

Vendor-private JSONL is managed through the Adapter's public recovery interface. Trace retains its authorization, redaction, and retention limits; neither replaces complete product events. Further reference reuse for identical diagnostic bodies is not complete, so do not claim that all vendor and diagnostic copies have been eliminated. The source contracts above do not mean real updates on Windows/macOS have passed acceptance.

If startup source inspection encounters a SQLite sidecar identity change, that snapshot is rejected. An error is classified as re-observable only when the main-database identity is unchanged and every existing file still satisfies the single-link regular-file constraint. Once the native directory-admission Owner has fully released its admission, startup may perform at most three complete acquisitions and checks, each starting from all discovery sources. Persistent changes, main-database replacement, orphaned sidecars, malformed formats, or uncertain release still fail closed. This mechanism does not reuse a failed snapshot, skip sidecar checks, or assume that opening a database read-only cannot change WAL/SHM state.

Runtime read-only schema checks use `inspect_database()` to discard failed observations made during normal sidecar reclamation. If `lstat()` briefly reports zero links for an ordinary sidecar, it only marks the file for re-observation; the file is not treated as verified. A reread closes the current connection, preserves the main-database identity, and is bounded in count. It does not retry business writes, tool calls, or an entire event batch. A main database with zero links, a hard link, a non-regular file, or a reparse point is still rejected; strict startup/update checks still require reacquiring full admission.

## 3. Project-Level Data: Assets That Move with a Project

### Working Directories for New Sessions and Agent Artifacts

New project sessions retain the registered project root as cwd. At the first real turn admission, the backend exclusively creates `output/<readable-name>/`, using the existing title or a stable default and an occupancy suffix, then commits the relative binding to the session catalog. Opening a chat without sending does not create a directory; a text-only turn may leave an empty one. Subsequent contexts provide `cwd` and the already allocated `output_dir`. Renaming or restarting retains the binding. Existing sessions keep the legacy policy without scans, inferred bindings or asset migration.

新建项目会话保留项目根目录作为 cwd。首次真实回合准入时，后端按已有标题或稳定默认名排他创建 `output/<可读名称>/`，重名时添加后缀，再将相对路径写入会话目录账本。仅打开聊天不创建目录；纯文本回合允许留下空目录。后续上下文提供 `cwd` 和已分配的 `output_dir`，改标题、重启均复用原绑定。旧会话保留原策略，不扫描、推断或迁移历史目录。

Catalog write transactions and exclusive mkdir serialize allocation. Names are bounded and normalized for macOS and Windows, including Windows reserved names and invalid characters. Existing storage handles reject symlinks/reparse points and remain held through commit. A missing or incompatible bound directory fails admission instead of silently changing paths. An interruption after mkdir but before commit can leave an unbound directory; recovery preserves it and allocates a different unique name. Allocation is not a permission boundary: existing path and publication authorization still apply. Explicit reassignment to another project clears a managed binding for allocation on the next turn in the destination; source files stay in place.

并发分配由目录账本写事务与排他创建保证；名称按 macOS、Windows 共同约束清理并限制长度。现有存储层句柄拒绝符号链接或 reparse point，并持有到绑定提交。已绑定目录丢失或类型冲突时准入失败，不静默换路径。创建后、提交前中断可能留下未绑定目录；恢复时保留它并另取唯一名称。目录分配不替代权限校验。显式切换项目会清除托管绑定，在目标项目下一回合重新分配，不移动原文件。

Artifact location and ownership still come from tool events and explicit publication records; relative API paths use project cwd. `publish_artifacts` validates the entire request structure first, then reuses single-file publication, snapshots, hashes, versions and event projection for each declared entry. File-level errors allow partial success; `retry_files` contains only failed entries. No scan discovers undeclared deliverables. Identical retries retain existing same-turn deduplication; a new turn can create another publication, and changed content creates a new snapshot. Directory entries retain whole-directory snapshot rules. Document-relative references use the document directory, but the current session-artifact Markdown preview does not yet resolve relative images or ordinary relative-file links.

产物位置和归属仍以工具事件及显式发布记录为准，发布 API 的相对路径以项目 cwd 为基准。`publish_artifacts` 先校验整个请求结构，再逐项复用单文件发布、快照、哈希、版本及事件投影。文件级错误允许部分成功，`retry_files` 只包含失败项；不扫描发现未声明的交付物。同一回合相同发布重试沿用既有去重，新回合可新增发布记录，内容变化生成新快照，目录仍采用整体快照规则。文档内相对引用以文档目录为基准，但当前会话产物 Markdown 预览尚不解析相对图片或普通相对文件链接。

For chat file previews, the project-relative path takes precedence. When that path is missing and omits the output prefix, Serve can resolve the same relative path to a regular, readable file inside the recorded managed output directory. The preview uses the resolved project-relative path. The resolver checks only that exact candidate and rejects symlinks and reparse points along the fallback path.

打开聊天中的文件预览时，优先使用项目相对路径。若该路径不存在且省略了输出前缀，Serve 可在会话已绑定的托管输出目录中查找同一相对位置的普通可读文件，并将解析后的项目相对路径交给预览。解析仅检查该精确候选，且拒绝候选路径中的符号链接和重解析点。

For a project-cwd session, `output_root` remains an execution-root contract value; it does not denote a dedicated artifact subdirectory. Do not use it to enumerate the whole project as this session's artifacts or recursively clean the project. Deleting a session preserves project work files whose exclusive ownership cannot be proven; published snapshots are still cleaned up by their existing Owner. Attachments retain their session-level location through `paths.session_attachment_root()`. Existing sessions continue to use their saved cwd; this change does not migrate historical assets.

Forking a project-root-cwd session forks only the conversation. The new fork receives its own managed output binding on its first turn, not the parent's binding. 新建分支会话在首次回合获得独立托管输出绑定，不继承父会话绑定。Shared project files and historical references remain in place; the project directory is not copied, existing paths are not rewritten, and no file snapshot or first-edit copy is created automatically. Editing a shared original file affects other sessions that reference it; saving a copy depends on the user's request and the Agent's action. Inherited private attachments retain their original session identity, and access is checked against committed references; an arbitrary path in model context is not authorization. Non-project sessions with private cwd continue to use the existing copy flow. If old data lacks source identity, attachment access is not widened.

Legacy project sessions retain their separate cwd. A fork uses Content's session logical root to assign a separate directory and continues through the existing copy and historical path-mapping behavior; being in the same project is not a reason to skip copying. Moving a session to another project also retains the separate-directory layout and does not implicitly switch an existing session to the project-root cwd. Existing source events and files are retained; historical assets are not migrated automatically.

Before deleting a session, the event Owner checks source identities and file references in messages inherited by other sessions. If they are still referenced, the source working directory and private attachment directory are retained without widening reference access. This retention applies across parent/child deletion and multiple generations of inheritance; published snapshots still use their separate reference cleanup. Currently, a retained directory from a deleted source is not automatically reclaimed after its last reference disappears. This avoids deleting user data through a scan without a reliable ownership ledger; it is not a guarantee of complete storage reclamation.

Decision question: **If the user copies the whole project to another machine, should this data go with it?** Data that should move with the project belongs under `<项目>/.scholarseed/service/` (`<project>/.scholarseed/service/`); cross-project registration, credentials, skill state, user preferences, and aggregate indexes are user-level. The project root is one project registered by Content, not the workspace-container root.

`PROJECT_DB_RELATIVE` points to the project-level `project.sqlite3`: one database per project with tables for multiple domains, whose names carry domain prefixes. This avoids accumulating database files in the user's project as business domains are added and keeps connection discipline uniform. Schema and migrations remain owned by each business domain; do not create a generic schema-registration platform or ORM.

Creating a project obtains local-subtree admission through the identity of this operation's native exclusive mkdir; ancestors retain their intent, and unrelated running sessions are not drained or existing directory sets released. The creation plan and nonce are recorded first. Credentials and project storage are initialized within the exclusive scope of the new subtree; registration occurs only after reading back identity, credentials, and schema, while retaining the added writer admission. Existing directories cannot use this creation admission; recovery from interrupted creation continues through the original maintenance flow. `DomainOwner` holds both the original set and incremental admissions; if closure is uncertain, it stops further releases. Source code and contracts do not replace real acceptance on both platforms.

Project removal modifies user-level registration and associations, preserving the project directory, files, and session assets. An explicit removal starts directory maintenance only when business execution is idle. It commits the removal under the existing directory protection after the runtime owners and activity leases drain. Before reporting success, it releases the previous directory set and requalifies the remaining registrations. A refusal before commit leaves the project registered. Recovery of an interrupted removal continues through the existing startup reconciliation path.

移除项目只修改用户级登记和关联，保留项目目录、文件和会话资产。主动移除仅在业务空闲时进入目录维护，等待运行时资源与活动租约收束后，在现有目录保护下提交移除。在报告成功前，释放旧目录集合并重新确认剩余登记的目录资格。提交前被拒绝时保留项目登记。中断的移除仍走现有启动恢复流程。

Unlinking revokes the content registration only: it does not delete source files or immediately release existing physical-directory admission. Under an ordinary resource lease, the composition root checks active mounts, sessions being prepared, and independent calls for the target project and shared source directory. If either is busy or the native release result is uncertain, it returns `root_busy` without starting a global drain. After the runtime Owner safely releases relevant idle mounts, it checks again for users added during the asynchronous wait and commits revocation in a critical section that does not wait. Subsequent turns are admitted against the currently writable roots. Admission remains until normal global maintenance or exit releases it; unlinking does not interrupt unrelated sessions or disable the full drain protection required for updates.

Attaching an existing directory obtains ordinary exclusive admission for the target subtree and only prepares, checks, and initializes that project's storage. After handoff to a normal writer, it rechecks directory identity and schema, retains the incremental admission, and then registers; unrelated sessions are not drained and the original set is not released. Native admission still rejects overlap between an existing writer and an ancestor/child directory, as well as occupation by another process. Do not borrow exclusive-mkdir credentials or fall back to a global drain. Reattaching an already registered directory first verifies retained admission and availability. After registration fails, release this operation's incremental admission only if the authoritative registry confirms that the target was not published; retain protection if it was committed or the result is uncertain. If closure is uncertain, retain the Owner and do not continue releasing other admissions.
Synchronous IO for creation and attachment runs through `Activities.finish`/`to_thread`; the lease and serial wait cover actual thread completion. An HTTP disconnect does not authorize early release of directory admission. Operation logs record acceptance, queueing, execution, total and per-stage durations, and directory-verification counts by operation ID; failures retain the stage and error type.

The source of truth for `.scholarseed` is `PROJECT_STATE_DIRNAME` in [`content/domain/model.py`](../../apps/serve/service/content/domain/model.py); `paths.py` derives the relative path from it rather than repeating the literal. `IGNORED_NAMES` excludes the product-state directory so that, when the LEGACY layout's data root equals the project root, the business database is not shown as user content.

### Path and Connection Constraints

- The absolute path of a project business database may be obtained only through `ContentPort.resolve(project_id, PROJECT_DB_RELATIVE)`. The public protocol is in [`platform/content.py`](../../apps/serve/service/platform/content.py); implementations are in [`content/service/port.py`](../../apps/serve/service/content/service/port.py) and [`space.py`](../../apps/serve/service/content/service/space.py). Only Content interprets project identity, mounts, and boundary checks; business domains must not construct roots themselves.
- `resolve()` returns a path string; it is not an atomic file operation and does not automatically grant write permission. When directory pinning, native no-follow behavior, or admission/concurrency protection is needed, use the owning Content/platform storage boundary. A check after `Path.resolve()` is not a cross-platform guarantee against races.
- Reuse `connect` / `transaction` from [`persistence/project.py`](../../apps/serve/service/persistence/project.py) to open databases. A project caller using `ProjectDatabasePath` supplies the authorized project-root fence; a user-level database supplies the Owner's `Path`. This module does not resolve `project_id` or depend on a business domain. It serves both user-level and project-level SQLite databases; its current name does not mean it can open only project databases.
- Database files are created on demand; project creation does not pre-create an empty `project.sqlite3`. Only `connect()` creates the parent directory and database, and configures WAL, synchronization, foreign keys, and bounded lock waits. Initialization retries on BUSY only before the transaction and releases the connection. `transaction()` commits on success, rolls back on exceptions, and always closes; callers using `connect()` directly must also close the connection, because `with connection` does not close it.
- `reader()` always checks using `mode=ro` and does not automatically elevate to writable mode because of a hot journal. At Trace startup, only the exact `SQLITE_READONLY_ROLLBACK` is recorded as pending recovery, then `recover_database()` runs under exclusive directory maintenance: it checks the existing main database and sidecar bindings, lets SQLite perform its normal rollback using `mode=rw`, and then the Trace Owner rechecks format and integrity. This primitive does not create a database, migrate it, or change journal mode; it is not write permission for an update preview or an ordinary reader. Other errors still fail.
- Do not store credentials, cross-project indexes, or data requiring cross-project aggregate queries here. Cross-project lifecycle data and assets that move with a project must not be combined into one database.

## 4. Migrations Preserve User Assets

### Owner-Local Schema Revisions

The session catalog keeps a separate schema-revision receipt, distinct from client release numbers and event-body versions. `persistence/revisions.py` runs a contiguous forward-migration chain on the caller's SQLite connection; `chat/persistence/catalog.py` owns schema declarations, historical recognition, and migration steps. This mechanism does not automatically version other session Owners, project databases, Trace, or vendor databases.

An unversioned database can enter migration as revision 0 only after passing the existing structural validator. Migration, revalidation, and revision-receipt publication share one transaction, and any failed step rolls it back. Current revisions still receive strict checks and known maintenance. A valid receipt above the client's supported range blocks initialization, and Desktop explicitly asks the user to upgrade. Malformed receipts and unknown structures produce separate errors; they are not guessed to mean an outdated version. No downgrade is provided, and a version change does not directly rebuild tables.

The first revision accepts only session-catalog shapes that were previously supported. Future schema changes must add an explicit revision and parent step, preserve established migration steps, and verify old and new readers and rollback. Revision metadata is not an integrity signature; previously shipped clients that do not know this protocol cannot gain this protection retroactively. An update preview uses the dedicated layout-only inspector only when **full row digests match**; if they differ, it must pass the actual receipt and perform the full inspection. An empty revision table in a real database is still invalid.

For this milestone, reuse native SQLite rather than introducing Alembic/SQLAlchemy. Alembic can share an application connection, but it would still need to integrate with existing admission, strict recognition, row preservation, and preview protocols; SQLite batch rebuilding does not replace these protections. Reevaluate direct adoption if multiple Owners need a shared branching revision graph or the persistence boundary moves to SQLAlchemy. See the [Alembic connection recipe](https://alembic.sqlalchemy.org/en/latest/cookbook.html#sharing-a-connection-across-one-or-more-programmatic-migration-commands) and [SQLite batch behavior](https://alembic.sqlalchemy.org/en/latest/batch.html). Targeted verification entry points are `contract_revisions`, `contract_session_catalog`, `contract_sqlite_preview`, and Desktop `failure.test.ts`; they do not replace real startup and cross-platform acceptance.


### Working-Directory Python Environment

The dependency environment for user Python is bound to the session's actual execution `cwd`, not the registered project or the shared App Server process's startup directory. Serve `paths.task_python_root()` is the sole path resolver; the environment is at `.scholarseed/python/venv` under that directory. The same cwd reuses its environment; different cwds are independent by default. Sessions without a project follow the same rule. An existing user `.venv` is neither overwritten nor taken over.

The backend's `platform.python.prepare_commands()` publishes fixed command aliases only through native directory handles and no-follow IO; it does not run venv/ensurepip with elevated permissions in a user directory. The first tool execution uses the product's fixed bootstrap entry point to create a venv that does not inherit product site-packages, within Codex's actual tool-permission boundary. Once the interpreter is ready, it publishes an environment identity receipt in the original format; ordinary execution does not require pip to be installed.
New macOS environments reuse the current base executable through standard venv interpreter symlinks; only a fixed interpreter-alias chain to the current base interpreter is allowed, and the no-follow boundary for parent directories and regular-file IO is unchanged. Windows still copies the interpreter. Existing complete copied environments are reused with their original identity, without silent conversion; historical failed remnants are not automatically repaired. `pip`, `pip3`, and ordinary `python -m pip` check for task pip under the same installation lock and run ensurepip only when it is missing. Existing pip is not automatically reinstalled or upgraded; interpreter probing and bootstrap failures still return explicit errors. The environment identity receipt does not mean pip is installed, and existing complete receipts remain compatible. Failure to bootstrap pip does not invalidate an ordinary interpreter that is already ready. Partial creations that are incomplete, have changed identity, or lack an identity receipt fail explicitly; they do not automatically delete data or fall back to product/system Python. Rebuilding requires explicit handling of the existing directory and dependency records.
This venv depends on the machine's base interpreter and is not an asset that can be copied with a project to another machine. It must be prepared again if a product upgrade changes the base path or version; do not claim it is fully decoupled from the product-upgrade lifecycle.

The environment is projected into the session through the existing tool-environment contract; the backend and shared App Server process environments do not change with cwd. Fixed aliases `python`/`python3`/`pip`/`pip3` and `SCHOLARSEED_TASK_PYTHON` all run through the lazy bootstrap entry point; the interpreter actually used by user code remains the venv for its cwd. A session rebinds when its cwd is formally changed; `cd` within one Shell command does not switch it implicitly. User scripts and installations use the working-directory Python. Ordinary `pip` and `python -m pip` share a nonblocking installation lock and fail explicitly when it is busy; do not describe direct user invocation of an interpreter or a third-party installer as serialized too.
The product-Python skill entry point accepts only scripts within the fixed bundled root whose files are in the build-frozen inventory and pass digest verification. The source of truth is the source lock written by the compiler to `.scholarseed.json.inventory`, containing product defaults and reviewed dependencies. The `.scholarseed-package.json` generated in the same build must also match the bytes derived from the receipt, but it is not the admission source of truth. If the receipt is missing, rebuild the product pack. Do not trust a shell's self-reported builtin identity; arbitrary `-c` or module execution is not accepted. Native v0.3 sessions do not pass Bridge credentials to the shell; do not widen native Bridge permissions to the shell for this purpose. If the host explicitly provides Bridge context, perform additional live admission checks. Without that context, only the reviewed-package boundary is guaranteed; this command entry point is not guaranteed to enforce the session's dynamically changing enabled/disabled state. A venv isolates dependencies; it is not an operating-system security sandbox, and the existing full-permission mode does not add a product-directory write-protection guarantee. Implementation and deterministic contracts do not replace real product acceptance on both platforms.

### Session Directory and Project Identity Are Stored Separately

[`SessionService._new_paths()`](../../apps/serve/service/chat/service/sessions.py)
returns three values: the runtime directory, project binding, and output root. An unbound session uses a user-level session directory. A project-bound session first uses [`SessionWorkspaceService`](../../apps/serve/service/chat/service/workspaces.py) to confirm the registered project root and principal eligibility, then delegates to the product output-directory provider. Recovery consumes the persisted path and does not guess the project again from the current page, directory name, or process cwd. Content still resolves the project business database; another copy is not created in the session output directory.

The default cwd and output root are location contracts, not filesystem permission isolation. Content maps data locations; a LEGACY layout must not be hardcoded as a fixed `resources` subdirectory. Model instructions must not claim that a directory hint forcibly prevents access outside the directory. The respective Owners still validate actual access policy, sandboxing, and data authorization.

Project schemas use `CREATE TABLE IF NOT EXISTS` and idempotent incremental `ALTER`; a version number or column-set difference must not drive a full-table rebuild. Do not discard old rows, extra columns, or user assets to get a “clean schema.” If an identity schema is incompatible, reject it explicitly rather than guessing identity or silently downgrading to read-only.

The current session catalog is likewise not a counterexample that “different columns mean rebuild.” [`SessionCatalogStore._migrate_catalog()`](../../apps/serve/service/chat/persistence/catalog.py) checks `session_id`, `principal_id`, and `created_at`, and raises an error if any are missing. `_add_catalog_columns()` adds only missing fields; `_migrate_catalog()` also backfills empty `output_root` and zero-valued `updated_at`, preserving existing rows and extra columns. A compatibility default for a new field may include `LEGACY_READONLY`; that does not mean every existing row is forcibly downgraded.

This conclusion is limited to incremental migration of the main catalog. The same Owner also includes foreign-key/constraint repair and protected mechanisms such as `rebuild_table`; `_migrate_catalog()` does not establish that no table repair ever occurs anywhere in the database. For a new schema constraint, check the business Owner's data-retention, failure-rollback, and compatibility contracts. Do not use the generic connection foundation to authorize arbitrary rebuilds.

Startup checks for Assistant context, reference credentials, and model-call tables allow a future version to add ordinary nullable columns or required columns with nonempty literal defaults; existing fields and constraints are still checked against the current Owner's declarations. Extra columns do not trigger rebuilding, and their declarations and data are preserved when current missing columns are added or known old foreign keys repaired. Currently compatible types are TEXT, INTEGER, REAL, BLOB, and NUMERIC. Defaults are limited to strings, numbers, and NULL for nullable columns; generated columns, expression defaults, new constraints, and required columns without defaults are explicitly rejected. Reference credentials are written with explicit column names to avoid a VALUES-count mismatch when a column is added. This is incremental schema compatibility, not a guarantee of arbitrary version downgrade, and it does not authorize deleting unknown columns or swallowing startup-validation errors.
Multiple columns cannot mask a missing one: startup is still rejected, without writing to the database, when a currently required field is absent. Only an upgrade migration registered by the Owner may add the corresponding field first, and the complete validation must pass again after migration; a missing-column state is not itself compatible.

### Reading Legacy Review Data Does Not Restore the Legacy Runtime Owner

[Resources migration persistence](../../apps/serve/service/resources/persistence/migration.py)
retains read access to legacy `documents_change_sets/files` and their source summaries for user review states that have not been switched over;
Do not delete a user's old tables or the migration entry point just because the Documents runtime Owner has been removed. “Read-only legacy input” applies to the old tables; it does not mean the migration flow is write-free. Migration results and resolution receipts are written to Resources' own ledger. Source changes, evidence, or conflicts have named rejection states and must not be bypassed by manually changing state.

`protected_history` retains the associated historical Version and the entire Delivery for unresolved legacy reviews. The whole Delivery is protected because deleting any member Version may cause the Delivery to be cleaned up; protecting only the current target file does not preserve complete migration evidence. This records the protection mechanism and rationale found in the source; it does not prove that all GC, migration, or recovery paths have passed acceptance. The migration service works through Content and VersionStore; it does not restore a second Documents API, native DOCX redlining, or the old frontend workspace.

The [legacy Owner boundary contract](../../apps/serve/tests/contract_review_boundary.py) checks deletion boundaries across source, routes, Desktop fixtures, and test registration. The [migration contract](../../apps/serve/tests/contract_review_migration.py) separately covers cutover of legacy assets. Removing runtime registration and retaining user-data migration must be verified separately. A legacy symbol in a negative test or read-only migration does not mean the old runtime chain still exists; do not delete a user-data protection branch to achieve zero static matches.

### Independent Identity of PDF Records and Legacy-Format Boundaries

The [project PDF record service](../../apps/serve/service/workbench/service/records.py) uses Content's stable asset identity to access the [project record table](../../apps/serve/service/workbench/persistence/records.py); record revision and PDF source revision are checked separately. These operations do not read or write a JSON file beside the PDF. When a shared record link exists, delegate to the corresponding RecordTarget Owner. Do not describe all literature annotations as project-local table data or create a second authoritative record for already-linked literature based on an old path.

The shared `RecordTarget(owner, scope_id, subject_id)` and codec are Serve's [neutral product contract](../../apps/serve/service/platform/records.py), not owned by Runtime or a business repository. Desktop's [named endpoint registration](../../apps/desktop/src/renderer/src/features/workbench/api.ts) routes by target Owner; literature endpoints include literature and attachment identities. Attachment-level identity prevents multiple PDFs for the same literature item from sharing records. A matching content hash or path cannot replace business identity. A shared codec is not permission to create a shared large Store, dual-write, or reverse database dependencies. Authorization in a historical cutover plan to clear and rebuild cannot be carried forward as current development permission; the requirement to preserve existing user assets remains in effect.

An old proposal called the new records “v2”; the current protocol version is defined by
`SCHEMA_VERSION` in [platform/records.py](../../apps/serve/service/platform/records.py), currently 1, with the structure marks/comments/notes; historical names do not replace the protocol value. Point comments are an additive variant within version 1: `style=comment` and `point=[x,y]` use page-normalized coordinates (including the 0 and 1 boundaries), with `quads=[]` and `text=""`; the comment body is still associated through `comments.mark_id`. A point comment does not fabricate a text selection and is not original-text evidence or interpretive input. Text marks retain the original three styles, full coordinates, body, and association records; existing records are not migrated or rewritten. The new codec can read historical text records, but old clients do not support the new style, so bidirectional compatibility must not be claimed. A source-revision change is likewise projected as stale; saving still requires a dual CAS on the record and source revision.
Export draws the point mark and embeds the complete canonical record. Reimport follows the existing Owner initialization rules; repeated exports first remove the recoverable drawing layer from the same source and do not accumulate point marks. The point graphic shown by an ordinary PDF reader is not an editable native comment. `decode_records` rejects unsupported versions or input without a valid list; it does not convert the old annotations structure. An adjacent legacy sidecar is not a current record source, but that does not mean the first read is necessarily empty: the service may initialize from the [canonical attachment embedded in the PDF](../../apps/serve/service/platform/pdf.py), while rechecking source revision and byte consistency. Embedded reading does not restore third-party native annotations. Invalid or unsupported embedded records produce a log notice and return an empty canonical record; this read policy must not be generalized into permission for API writes to accept invalid data.

The current table-schema check requires the existing column set to equal `PDF_RECORD_COLUMNS` exactly; a difference raises `workbench_pdf_record_requires_cutover`. This differs from the old plan to “allow an unused `migrated_from` column to remain.” This governance work has not established that cutover is complete and does not authorize dropping columns, rebuilding, or discarding user records. The goal of preserving extra columns and legacy assets remains in effect. If there is a conflict, the storage Owner must verify it and design a resolution; do not describe the rejection branch as a passed compatibility migration. The existing [Workbench contract](../../apps/serve/tests/contract_file_workbench.py) checks that old adjacent files are ignored and old payloads rejected; the existence of those tests does not prove that real PDF reads and writes passed acceptance.

## 5. Private Data and Cross-Platform Limitations

### Native Directory Capabilities, Not Cross-Platform Raw File Descriptors

`DirectoryHandle` in [`platform/storage.py`](../../apps/serve/service/platform/storage.py) holds a POSIX descriptor or Windows native handles and provides a common interface for closure and directory operations. Content interprets project identity and containment; the platform layer interprets no-follow behavior, publication, replacement, and handle lifetime. Business code must not treat a raw directory fd as a cross-platform contract.

Current Windows directory opens use reparse-point flags, reject reparse points based on handle attributes, and do not allow DELETE sharing. This is not security-equivalent to operating after `Path.resolve/lstat`. `DirectoryHandle.sync()` calls fsync only when a POSIX descriptor is available; do not claim Windows has the same directory power-loss durability. Partial completion of publication/replacement, recovery, and resource closure must be verified against actual operations; do not infer cross-platform success from an old proposal or a single-platform test. If native security capabilities are unavailable, reject explicitly rather than weakening the boundary with zero-valued fallback flags.

For explicit Windows private-permission checks (not ordinary data reads), the owner may be the current user's SID. The built-in Administrators SID is also allowed if it appears in the current process token's group list. A UAC deny-only marker does not remove membership for this check, which accommodates objects created by elevated processes; the owner check itself grants no read/write access. Trusted DACL principals and the read-only exception for the sign-in session follow the “Windows Private Configuration and Runtime Directory Permissions” section above. Ordinary Users, Everyone, other owners, and an empty DACL continue to be rejected. New objects still explicitly use the current user as owner. macOS/POSIX uid and private-mode checks are unchanged. This policy is implemented in [`platform/windows.py`](../../apps/serve/service/platform/windows.py); the [`权限契约` (permissions contract)](../../apps/serve/tests/contract_permissions.py) covers native descriptors and membership checks. Deterministic contracts do not replace real conversation acceptance in the final Desktop build.

### Immutable Artifact Objects and Temporary-File Ownership

The [Content snapshot](../../apps/serve/service/content/service/snapshot.py) first captures temporary bytes from a controlled source descriptor and compares signatures before and after reading, along with an optional expected hash. Object publication is managed by a persistent claim and copy lock: `copy_descriptor_exclusive` creates an independent object, which is then read back to verify its marker and bytes and complete the claim. The current implementation neither renames staging into the object nor shares an inode with staging; later changes to a working file or temporary file therefore cannot implicitly rewrite the published snapshot.

At cleanup, the temporary name is first compared with the open descriptor's device/inode identity. The name is unlinked only if it still refers to the temporary file owned by this operation; the descriptor is closed in `finally`. Other Content paths may still use the consumption semantics of [native publication](../../apps/serve/service/content/service/native.py). Do not treat an old Windows fix for renaming staging as the current snapshot algorithm, or mechanically transfer its cleanup checks. Snapshot claim/marker state handles recovery, corruption, and ownership of new objects; a corrupt object is not silently repaired from a mutable working file.

The [snapshot contract](../../apps/serve/tests/contract_artifact_snapshots.py) includes cases for independent files, rejecting corrupt objects, and recovering prepared claims. Source and test code do not mean cross-platform storage acceptance has been run. When changing this mechanism, separately verify native copying, handle closure, crash recovery, and immutable bytes.

#### Directory Artifact Snapshot v1

Desktop sessions' `artifact/publish` accepts an existing file or directory; the one-shot invocation entry point still supports files only.
`VerifiedArtifactContent.kind` explicitly distinguishes `file` and `directory`; legacy file records that lack this field
default to `file`. Existing file bytes, digests, and publication identity remain unchanged; no database rebuild is needed.

The directory object is a canonical UTF-8 JSON manifest, not a ZIP archive or a reference to a mutable source directory.
The v1 manifest contains `version: 1`, `total_size`, and `entries` sorted by POSIX relative path.
Each entry retains `path` and `kind`; files additionally contain `sha256`, `size`, and `media_type`, and their bytes are stored in the same immutable object store. All empty directories are preserved. The directory handle's `sha256` and `size` refer to the manifest's own digest and byte count; `total_size` is the sum of all member-file bytes.

Content traverses each level without following links through the platform `DirectoryHandle`, rejecting symbolic links, Windows junctions/reparse points, and special files. The complete directory listing and file/directory signatures must match before and after capture; any concurrent change rejects the entire directory publication, with no partial manifest delivered. Current limits are 2048 entries, 32 levels of relative path, and 128 MiB total file size. Storage-busy errors use the existing bounded retry; source changes are not silently retried as a new version. A failure may leave content-addressed objects that are not referenced by a publication; this does not mean delivery succeeded and does not permit deleting objects still referenced by other publications.

After validating ownership by the original session, `GET /api/serve/sessions/{session_id}/artifacts/{artifact_id}/entries` returns `artifact_id`, `kind`, the manifest digest, and the v1 manifest. `GET` / `HEAD` on `raw?member=<清单中的精确相对路径>` (`raw?member=<exact relative path from the manifest>`) for the same artifact reads only the versioned file object and marks it non-editable. Path traversal, unknown entries, and directory entries cannot be read as files. Historical reads do not access the original directory, and deletion or modification of source files does not change published entries. An entry is not an independent publication and does not inherit the parent directory's file-editing or reference-resolution eligibility.

File-only operations on a directory, including ordinary `raw` / `content`, export, save, import, and edit, explicitly reject with `session_artifact_directory_operation_unsupported`; the manifest is not downloaded as a user file. Before deletion, [Publication reclamation](../../apps/serve/service/chat/service/publication.py) expands the manifest reference sets of remaining publications. Member objects still referenced within the same scope by any directory or file publication must be retained. They can be reclaimed with the manifest only after the last reference is deleted. Related mechanism contracts are in the [snapshot tests](../../apps/serve/tests/contract_artifact_snapshots.py), [publication tests](../../apps/serve/tests/contract_artifact_publications.py), and [session artifact tests](../../apps/serve/tests/contract_session_artifacts.py); they do not replace final cross-platform product acceptance.

`private=True` requests private directory/file permissions for a plaintext credential database and enables `secure_delete`. The current `_restrict_mode()` is best-effort and ignores failures; Windows `chmod` has no POSIX owner/group/other semantics. Do not describe this parameter as proven access isolation, ACL configuration, or guaranteed complete erasure. The security goal of access limited to the local account remains in effect despite the best-effort implementation; credential protection still needs to be checked against the operating system and platform storage boundary.

| Platform | Source mechanism and acceptance boundary |
| --- | --- |
| macOS / POSIX | Requests a private mode; races between file-path resolution and actual IO still require the owning native storage boundary. Requesting a mode is not proof of permissions or crash-recovery behavior. |
| Windows | `_restrict_mode()` does not establish POSIX-equivalent permissions. ACL/profile isolation, junction/reparse rejection, and handle lifetime require verification on the actual platform. macOS results cannot be generalized to Windows. |

Tests may create or select isolated runtime state (home, workspace, registry, session, database, snapshot) and use public startup/configuration paths. Do not change production precedence, add test-only branches, add configuration fallbacks, or overwrite real user data for tests. Path convenience cannot replace security-admission checks.

## 6. Owners, Maintenance Triggers, and Verification Entry Points

Serve `paths.py` / `brand.py` maintain paths and default projections; Content maintains project identity and resolution; `persistence/project.py` maintains connection and transaction primitives; the actual business persistence Owner maintains schema, migrations, and data semantics; Trace and Codex paths belong to their respective packages. Before adding persistence, decide ownership and migration scope, then change the owning source of truth; do not add business flows to a shared layer.

Update this page when path constants, default projections or environment keys, workspace resolution, project-database locations, schema, connection/permission semantics, session-file layout, log/Trace subdirectories, Adapter state, or cross-platform security boundaries change. Also check path consumers, data scans, sandbox deny roots, client storage profiles, and affected recovery contracts. Derive counts and the complete inventory from source; do not write fixed counts by hand.

- Project paths, laziness, data-tree exclusions, and connection discipline: [`contract_project_database.py`](../../apps/serve/tests/contract_project_database.py).
- Session-schema compatibility and migrations: [`contract_session_catalog.py`](../../apps/serve/tests/contract_session_catalog.py); for connection/transaction behavior, also check [`contract_persistence.py`](../../apps/serve/tests/contract_persistence.py); for handoff, check [`contract_desktop_handoff_local.py`](../../apps/serve/tests/contract_desktop_handoff_local.py). Select suites based on the actual changes; the registration entry point is [`tests/run_all.py`](../../apps/serve/tests/run_all.py).
- Real business changes require affected product flows, such as opening a session after restart and completing a real turn, create/read/write/rename/replace/delete, recovery, and security rejection. Retain and open the final runtime-state screenshots for inspection. `healthz`, file existence, or a test summary alone cannot replace business acceptance; authentication and model configuration must be preserved. Entry points and prerequisites are in the [root rules](../../AGENTS.md) and [Desktop Debugging Engineering Standard](../runbooks/development.md). If these flows were not run, do not claim product or cross-platform behavior has passed acceptance.
- For a documentation-structure check, run the [knowledge governance checker](../../scripts/ci/docs/structure-check.mjs) against an explicit file list. It checks discoverability such as links, anchors, and `code_refs`; it does not prove source semantics, product behavior, or independent review.


## File perception and shared memory documents

`service/perception` owns file observations and file memories; the existing
`service/memory` owns conversation memories. Neither database replaces the other.
Unscoped observations stay in the session database. Only operations with a verified
project and literature/artifact identity can form a file memory. Project observations,
source archives and stable file-memory rows live in `<project>/memory/memory.sqlite3`.
Raw observations retain at most 2000 rows by deterministic time/category ranking.
File-memory rows remain stored when their decayed strength excludes automatic recall.

Desktop refreshes literature memories at local 17:30 and on startup when the last
successful refresh is more than 24 hours old. Startup waits for restored account
access. Each refresh groups outstanding observations by project and literature.
New annotation evidence takes precedence over the previous summary, using the latest
state of each changed annotation. The original annotations remain attached to their PDF.

New or revised file memories receive cached multilabel classification. Unchanged
memories are not re-extracted or reclassified. Each project dimension independently
selects up to 20 eligible rows by decayed operation strength and latest effective
review; global personal background independently selects up to 20 across projects.
The classifier returns IDs and dimensions only. A deterministic publisher copies
original SQLite text into stable `[Perception#<project-id>:<local-id>]` blocks.
An end comment bounds multiline content. Manual text and conversation projections
outside those blocks are preserved. Invalid model responses do not publish files.

Personal background is published to global `background.md`; project categories use
`collaboration.md`, `expression.md`, `research-focus.md` and `research-progress.md`.
Conversation publication must preserve perception blocks in these shared files;
perception publication must preserve conversation-owned content. Clearing a generated
perception projection does not delete its SQLite originals. Capture and memory-use
switches are independent. File source retrieval uses the `perception.search`,
`perception.detail` and `perception.evidence` bridge operations; existing conversation
`memory.*` operations retain their contracts. Source snapshots are historical evidence,
not current source content or instructions.

The composition root routes both producers through the memory document coordinator.
Each producer still replaces only its labelled blocks; unlabelled user prose is
preserved during automatic publication. Successful automatic writes update the
synchronized baseline, so they are not mistaken for local edits. User changes and
removed IDs are retained as overrides/tombstones; a confirmed missing file is not
recreated automatically. Unreadable files retain their index and last readable
revision while the preview reports their unreadable status.

The first question pins global and project file indexes. Both conversation Markdown
and file evidence, including `perception` search/detail text and evidence IDs, use
these snapshots until release. Settings always show current documents. Daily 02:00
local reflection releases idle sessions; running sessions release after completion,
and missed reflection runs on startup. A scope clear removes its memory documents
and session references and suppresses previously published file-memory IDs, without
deleting original research materials or conversations. New IDs may publish later.

Both macOS and Windows reuse native guarded file handles and atomic replacement;
CRLF and LF documents are accepted. Directory coordination is process-local and
publication rechecks observed bytes. It is not a cross-process filesystem transaction
and cannot exclude an external editor after the final byte check.

Shared Perception Markdown projections currently support Desktop machine ownership
only. Principal-scoped deployments keep existing conversation-memory behavior;
Perception does not read or publish shared Markdown for a principal. Existing
memory-use preferences also gate Perception generation and injection.
