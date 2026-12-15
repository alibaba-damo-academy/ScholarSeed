import { SERIALIZED_WRITE } from '../../../distribution/native/domains.cjs'
import { retryUpdate, transientUpdateFailure, UpdateTransportError } from './retry.ts'
import { assertDownloadSpace, assertUpdateSpace, downloadWithProgress } from './download.ts'
import { rebuildMacUpdateZip } from './maccomponents.ts'
import { macComponentDiagnostic } from './maccomponentfailure.ts'
import { reclaimMacComponentCache } from './maccomponentcache.ts'
import {
  archiveApplicationArguments,
  assertSquirrelArchiveSize,
  MACOS_ARCHIVE_TIMEOUT_MS,
  MACOS_DITTO,
  preflightApplicationArchive,
  UpdateArchiveLimitError,
} from './archive.ts'
import {
  desktopDirectoryMaintenance,
  desktopDirectoryNative,
  desktopDirectoryWriter,
  type RecordWriter,
} from './writer'
import { SuccessorUpdater, type SuccessorBridge } from './successor.ts'
import {
  captureRecord,
  sameRecord,
  TERMINAL_RECORD_LIMITS,
  type CapturedRecord,
} from './terminal.ts'
// ScholarSeed desktop update client. The main process is the single state owner;
// release identity comes from the immutable packaged product.json policy.

import { app, autoUpdater, shell } from 'electron'
import { createHash, randomUUID } from 'crypto'
import * as rejections from './rejections.ts'
import { isDeepStrictEqual } from 'node:util'
import {
  ActivationCandidateChanged,
  discardUpdateErrorBody,
  ActivationExpired,
  ActivationPolicyChanged,
  requestActivationGrant,
  commitWithActivation,
} from './update-authorization.ts'
export { ActivationCandidateChanged } from './update-authorization.ts'
import {
  accessSync,
  constants as fsConstants,
  createReadStream,
  existsSync,
  mkdirSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs'
import { basename, dirname, join, resolve } from 'path'
import { physicalFs, removeUpdateArtifact } from './update-files'

import { InstallationProgress } from './installation.ts'
import { lastUpdateSteps, readFeedbackUpdateLog } from './feedback-log.ts'
import type { ObservedUpdateLaunch, UpdateLaunchContext } from './relaunch.ts'
import {
  SquirrelInstallation,
  SquirrelHandoffConflict,
  SquirrelSourceVerificationRetry,
  SquirrelPreparationProbeRetry,
  SquirrelPreparationRequiresUser,
  SquirrelAuthorizationCancelled,
  SquirrelPreparationChanged,
  type SquirrelPrivilegedProbe,
  discardOnTerminalSquirrelFailure,
  readSquirrelHandoff,
  decodeSquirrelHandoff,
  abandonedSquirrelRequest,
  squirrelPublisherExited,
  squirrelCancelledAuthorization,
  squirrelJobLabel,
  validSquirrelBinding,
  sameSquirrelBinding,
  type SquirrelArchive,
  type SquirrelHandoff,
  type SquirrelRecordMutation,
  squirrelRecordWriter,
  squirrelPreparedDevice,
  retryableSquirrelObservation,
  retryableSquirrelCopyObservation,
  type SquirrelNativeCapture,
  type SquirrelNativeRequest,
  type SquirrelLaunchCleanup,
  shipItDiagnostics,
  squirrelHandoffRecordPath,
  UPDATE_STATE_DIRECTORY,
} from './squirrel.ts'
import {
  bindSquirrelRequest,
  inspectSquirrelStartup,
  settleSquirrelStartup,
  inspectSquirrelIdle,
  inspectFinishedSquirrelRequest,
  inspectCancelledSquirrelPreparation,
  inspectSquirrelAuthorizationCancellation,
  inspectRestoredSquirrelInstallation,
  inspectLegacySquirrelPublisher,
  squirrelNativeRequestAbsent,
  verifySquirrelReplacement,
  squirrelLaunchSuperseded,
  squirrelAdmission,
  type FinishedSquirrelRequest,
  type SquirrelAdmission,
  type SquirrelStartupStatus,
} from './squirrelstartup.ts'
import { retryMacCleanup } from './squirrelcleanup.ts'
import {
  decideUpdateRecovery,
  macPreparationBlock,
  macRestartFailure,
  type MacPreparationBlock,
  type MacRestartReadiness,
  type PreparationPublication,
} from './recovery.ts'
import { repairNativePaths } from './repair.ts'
import type { Qualification } from './restoration.ts'
import { RotatingFileLog } from './logfile'
import { redactUpdateLog } from './redaction.ts'
import { readRecord, writeJson } from './journal.ts'
import {
  appendPreviewContext,
  previewAllows,
  previewContext,
  previewLine,
  previewScope,
  restorePreviewPolicy,
  samePreviewArtifact,
  PreviewPolicyReadError,
  PREVIEW_STATE_FILE,
  PREVIEW_STATE_LIMIT,
  PREVIEW_STATE_SCHEMA,
} from './preview.ts'
import type { PreviewContext } from './preview.ts'
import { isPreviewUpdateChannel, MACOS_UPDATE_ZIP } from '../../common/contracts/updates.ts'
import type { PreviewUpdatePolicy, PreviewUpdateLine } from '../../common/contracts/updates.ts'
import type { PreparationCheckpoint } from './preparation.ts'

import { LOGS_DIRNAME, resolveProductConfig } from './backend'
import { desktopHome, desktopStorage } from './storage'
import { classifyMacosTrust, parseCodesignIdentity } from './codesign.ts'
import {
  NotarizationError,
  notarizationHash,
  verifyNotarization,
  type OfflineNotarization,
} from './notarization.ts'
import { readMachArchitectures } from './macho.ts'
import {
  PreparedArchive,
  PreparedArtifactChangedError,
  PublishedZipDigestMismatch,
  preparedIdentity,
} from './prepared.ts'
import { systemCacheDir } from './cachedir.ts'
import {
  MACOS_HDIUTIL,
  mountPointsOfImage,
  readHdiutilInfoPlist,
  withDmgCleanup,
} from './mounts.ts'
import { planUpdatePrune, stagedInstallerName, updateArtifactKind } from './staging.ts'
import type { UpdateArtifactEntry } from './staging.ts'
import { requireCommandAsync, runCommandAsync, type CommandOptions } from './subprocess.ts'
import {
  UPDATE_PATH_PREFIX,
  appendMacUpdateFormat,
  buildUpdateCheckUrl,
  desktopArchType,
  identityMismatches,
  parseDownloadInfo,
  parseUpdateCheckResult,
} from './release.ts'
import type { DesktopUpdateConfig } from './release.ts'
import { LOCAL_RELEASE_LANE } from './product.ts'
import type {
  DownloadInfo,
  LatestVersionMeta,
  StartUpdateResult,
  UpdateCheckResult,
  UpdateDiagnosis,
  UpdateInstallFallback,
  UpdateProgress,
  UpdateSnapshot,
} from '../../common/contracts/updates.ts'
import { isNewerRelease } from './version.ts'

export type LogSink = (line: string) => void

const UPDATE_CACHE_DIRNAME = 'scholarseed-update'
const SQUIRREL_HANDOFF_LOCK = 'squirrel-handoff.lock'
const UPDATE_CACHE_PROFILE_DIRNAME = 'profiles'
const INACTIVE_UPDATE_CACHE_RETENTION_MS = 7 * 24 * 60 * 60_000
const PREVIEW_CANDIDATE_DIRNAME = 'preview'
// 计时/结果日志额外落一份到 $SCHOLARSEED_HOME/logs/update.log（见 persistUpdateLog）。
export const UPDATE_LOG_FILE = 'update.log'
const UPDATE_LOG_MAX_BYTES = 4 * 1024 * 1024
let updateLog: RotatingFileLog | null = null
const REQUEST_TIMEOUT_MS = 8000
const MACOS_PLATFORM = 'darwin'
const MACOS_ARM64_ARCH_TYPE = 'darwin-arm64'
const MACOS_ARM64 = 'arm64'
const MACOS_X86_64 = 'x86_64'
const WINDOWS_PLATFORM = 'win32'
const PRODUCT_APPLICATION = 'ScholarSeed.app'
// 同一镜像已经挂着时 hdiutil attach 恒报 resource busy（报错文案还随系统语言本地化，不能
// 拿错误串当判据）：陈旧挂载可能来自崩掉的上一轮、手动安装兜底在 Finder 里留下的卷。attach
// 前按 image-path 清扫是自己的挂载态恢复；重试一次覆盖 detach 尚未落定的瞬态忙。
const DMG_ATTACH_ATTEMPTS = 2
const DMG_ATTACH_RETRY_DELAY_MS = 1500
const nativeNotarization: OfflineNotarization | undefined =
  process.platform === 'darwin' ? require('./notarization.node') : undefined

const macLaunchObserver =
  process.platform === MACOS_PLATFORM
    ? (require('./repair.node') as SuccessorBridge & {
        observedLaunch(configuration: string): boolean
        commitPrimary?(binding: string, admit: () => void): void
        rootFailureReceipt?(descriptor: number): boolean
        privilegedPreparation?: SquirrelPrivilegedProbe
        preparationJobAbsent?(configuration: string): boolean
        abandonPreparation(configuration: string): boolean
        open(configuration: string): Qualification
      })
    : undefined

// macOS 安装准备链的外部命令上限（bug 87253073）：hdiutil/codesign 任一条挂起
// （本地校验、diskarbitration 忙）都不会自己退出，没有上限遮罩就永久转圈、用户只能
// 强杀。挂载类命令给 2 分钟；签名/公证校验在慢盘上 codesign --deep 本来就要几十秒，给 3 分钟；
// ditto 整包拷贝按最慢机械盘估 10 分钟。超时即失败并回到可重试态，绝不无限等。
const MACOS_MOUNT_COMMAND_TIMEOUT_MS = 120_000
const MACOS_SIGNATURE_COMMAND_TIMEOUT_MS = 180_000
// 结构化事件行的 schema 版本（提案 §5.1 字段契约）。
const UPDATE_EVENT_SCHEMA_VERSION = 1
const READY_STATE_FILE = 'ready.json'
const ALTERNATE_READY_STATE_FILE = 'ready.next.json'
const READY_STATE_LIMIT = 64 * 1024
const SUCCESSOR_HANDOFF_FILE = 'squirrel.pending.json'
const ANNOUNCED_STATE_FILE = 'announced.json'
// 部分文件比远端对象还大时服务端回这个；留着它只会每次都 416，必须删掉从头下。
// 协议级诊断串，不是界面文案：渲染层把它们当错误详情透出，翻译归属在展示侧。
const DOWNLOAD_METADATA_FAILED = 'download metadata failed'
export const NO_STAGED_UPDATE = 'no staged update to install'

/**
 * 一个已下载并通过 SHA-512 校验、等用户挑时间重启的安装包。
 *
 * 必须跨客户端重启保留：PRD 要求「已完成的下载」不因用户关闭更新卡、选择「稍后」
 * 或重启客户端而作废。只存磁盘路径与安装/校验所需的发布身份，不存 download_url ——
 * 那是短期签名链接，安装阶段用不到它。
 */
interface ReadyState {
  at: number
  path: string
  meta: LatestVersionMeta
  archive?: SquirrelArchive
}

/** 弹窗收起确认；key 是 `updateCandidateKey` 算出来的候选身份。 */
interface AnnouncedState {
  at: number
  key: string
}

export function resolveDesktopConfig(log: LogSink): DesktopUpdateConfig {
  const product = resolveProductConfig(log)
  return {
    baseUrl: product.updateBaseUrl,
    channel: product.updateChannel,
    buildNumber: product.buildNumber,
    productId: product.productId,
    bundleId: product.bundleId,
    expectedTeamId: product.expectedTeamId,
    expectedWindowsPublisher: product.expectedWindowsPublisher,
    releaseLane: product.releaseLane,
  }
}

let previewPolicy: {
  policy: PreviewUpdatePolicy
  bytes: string | null
  source: string
  migrate: boolean
} | null = null
let previewRevision = 0
let previewLines: PreviewUpdateLine[] = []
const validatedPreviewCandidates = new Map<string, LatestVersionMeta>()
const unpublishedRejections = new rejections.UnpublishedRejections()

export function previewUpdatesEnabled(log: LogSink): boolean {
  return isPreviewUpdateChannel(resolveDesktopConfig(log).channel)
}

function previewSource(log: LogSink): string {
  const config = resolveDesktopConfig(log)
  return JSON.stringify([
    config.productId,
    config.bundleId,
    archType(),
    app.getVersion(),
    config.buildNumber,
  ])
}

// Observation never takes the writer lock. Final installation, revalidation and 409
// persistence also call this while holding the shared native rejection lock.
function readPreviewPolicy(log: LogSink): { policy: PreviewUpdatePolicy; migrate: boolean } {
  const path = join(updateStateDirectory(), PREVIEW_STATE_FILE)
  const source = previewSource(log)
  let bytes: string | null = null
  try {
    bytes = readRecord(path, PREVIEW_STATE_LIMIT).toString('utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      if (process.platform === MACOS_PLATFORM && retryableSquirrelObservation(error))
        throw new PreviewPolicyReadError(error)
      throw error
    }
  }
  if (previewPolicy?.bytes === bytes && previewPolicy.source === source) return previewPolicy
  let policy: PreviewUpdatePolicy = { scope: 'current-line' }
  let migrate = false
  if (bytes !== null) {
    const record = JSON.parse(bytes)
    const config = resolveDesktopConfig(log)
    policy = restorePreviewPolicy(
      record,
      source,
      (candidate) =>
        parseUpdateCheckResult({ has_update: true, latest: candidate }, config, archType() || '')
          .latest!
    )
    // Legacy records remain readable and get a fresh generation before an online request.
    migrate =
      (record.source !== source && record.target !== undefined) ||
      typeof record.generation !== 'string' ||
      !record.generation
  }
  if (previewPolicy) {
    previewRevision += 1
    previewLines = []
    validatedPreviewCandidates.clear()
  }
  previewPolicy = { policy, bytes, source, migrate }
  return previewPolicy
}

function savePreviewPolicy(policy: PreviewUpdatePolicy, log: LogSink): void {
  const record = {
    ...policy,
    schema: PREVIEW_STATE_SCHEMA,
    source: previewSource(log),
    generation: randomUUID(),
  }
  const directory = updateStateDirectory()
  // The caller holds the serialized update-directory writer through this publication.
  writeJson(join(directory, PREVIEW_STATE_FILE), record)
  // Read through the same boundary as a peer (including the writer's JSON encoding).
  readPreviewPolicy(log)
}

export function getPreviewUpdatePolicy(log: LogSink): PreviewUpdatePolicy {
  if (!previewUpdatesEnabled(log)) throw new Error('Preview update controls are unavailable')
  let current = readPreviewPolicy(log)
  if (current.migrate) {
    withRejectedRecordLock(rejectedUpdatePath(), () => {
      current = readPreviewPolicy(log)
      if (current.migrate) savePreviewPolicy(current.policy, log)
    })
  }
  return structuredClone(current.policy)
}

export function previewPolicyRevision(): number {
  return previewRevision
}

// Preview callers crossing an asynchronous boundary must also observe changes made by other clients.
export function refreshPreviewPolicyRevision(log: LogSink): number {
  readPreviewPolicy(log)
  return previewRevision
}

export type PreviewPolicyChange = PreviewUpdatePolicy | { targetId: unknown } | { cancel: true }

export function writePreviewUpdatePolicy(
  change: PreviewPolicyChange,
  log: LogSink,
  expectedRevision?: number
): { policy: PreviewUpdatePolicy; revision: number } {
  if (!previewUpdatesEnabled(log)) throw new Error('Preview update controls are unavailable')
  let policy!: PreviewUpdatePolicy
  withRejectedRecordLock(rejectedUpdatePath(), () => {
    if (expectedRevision !== undefined && expectedRevision !== refreshPreviewPolicyRevision(log))
      throw new Error('Preview policy changed before selection was restored')
    if ('scope' in change) {
      previewScope(change.scope)
      policy = change
    } else {
      // Refreshing the shared policy also invalidates listings from an older generation.
      policy = { scope: readPreviewPolicy(log).policy.scope }
      if ('targetId' in change) policy.target = previewTarget(change.targetId)
    }
    savePreviewPolicy(policy, log)
  })
  return { policy, revision: previewRevision }
}

export function previewCandidateAllowed(candidate: LatestVersionMeta, log: LogSink): boolean {
  if (!previewUpdatesEnabled(log)) return true
  const config = resolveDesktopConfig(log)
  return previewAllows(
    readPreviewPolicy(log).policy,
    app.getVersion(),
    config.buildNumber,
    candidate
  )
}

/** An unreadable policy cannot supersede a 409. Its writer will recheck the same generation. */
function observePreviewRefusal(isCurrent: () => boolean): boolean | undefined {
  try {
    return isCurrent()
  } catch {
    return undefined
  }
}

export function isCurrentPreviewResult(result: UpdateCheckResult, log: LogSink): boolean {
  return (
    result.previewRevision === undefined ||
    (result.previewRevision === previewRevision &&
      result.previewRevision === refreshPreviewPolicyRevision(log))
  )
}

function currentPreviewContext(log: LogSink, policy = getPreviewUpdatePolicy(log)): PreviewContext {
  const config = resolveDesktopConfig(log)
  return previewContext(
    policy,
    app.getVersion(),
    config.buildNumber,
    archType() === 'windows-amd64' && config.releaseLane === 'distribution' ? 'velopack' : undefined
  )
}

export async function listPreviewUpdateLines(log: LogSink): Promise<PreviewUpdateLine[]> {
  const config = resolveDesktopConfig(log)
  const context = currentPreviewContext(log)
  const revision = previewRevision
  const url = new URL(buildUpdateCheckUrl(config, app.getVersion(), archType() || ''))
  url.pathname = `${UPDATE_PATH_PREFIX}/preview/lines`
  url.searchParams.delete('channel')
  appendPreviewContext(url, context)
  url.searchParams.delete('target_id')
  url.searchParams.delete('target_line')
  const raw = (await getJson(url.toString(), log)) as { lines?: unknown }
  if (revision !== refreshPreviewPolicyRevision(log))
    throw new Error('Preview policy changed during discovery')
  if (!Array.isArray(raw?.lines) || raw.lines.length > 100) throw new Error('Invalid preview lines')
  const seen = new Set<string>()
  previewLines = raw.lines.map((item) => {
    if (!item || typeof item !== 'object') throw new Error('Invalid preview line')
    const latest = parseUpdateCheckResult(
      { has_update: true, latest: item.latest },
      config,
      archType() || ''
    ).latest!
    if (
      item.line !== previewLine(latest.version) ||
      item.line === previewLine(app.getVersion()) ||
      isNewerRelease(
        { version: app.getVersion(), buildNumber: config.buildNumber },
        { version: latest.version, buildNumber: latest.build_number }
      ) !== true ||
      seen.has(item.line)
    )
      throw new Error('Invalid preview target line')
    seen.add(item.line)
    return { line: item.line, latest }
  })
  return structuredClone(previewLines)
}

function previewTarget(id: unknown): LatestVersionMeta {
  if (typeof id !== 'string') throw new Error('Invalid preview target')
  const line = previewLines.find((entry) => entry.latest.id === id)
  if (!line) throw new Error('Preview target is no longer listed')
  return structuredClone(line.latest)
}

/** Online eligibility is checked even when the archive is already cached. */
export async function validatePreviewCandidate(
  candidate: LatestVersionMeta,
  log: LogSink,
  signal?: AbortSignal
): Promise<void> {
  if (!previewUpdatesEnabled(log)) return
  const policy = getPreviewUpdatePolicy(log)
  if (!previewAllows(policy, app.getVersion(), resolveDesktopConfig(log).buildNumber, candidate))
    throw new ActivationPolicyChanged()
  const revision = previewRevision
  const fresh = await getDownloadInfo(candidate.id, log, signal, candidate)
  if (revision !== refreshPreviewPolicyRevision(log)) throw new ActivationPolicyChanged()
  if (!samePreviewArtifact(candidate, fresh))
    throw new Error('Preview candidate changed during validation')
  validatedPreviewCandidates.set(rejections.artifactKey(candidate), structuredClone(fresh))
}

export function previewCandidateValidated(candidate: LatestVersionMeta, log: LogSink): boolean {
  if (!previewUpdatesEnabled(log)) return true
  if (!previewCandidateAllowed(candidate, log)) return false
  if (unpublishedRejections.has(rejectedUpdatePath(), candidate)) return false
  const validated = validatedPreviewCandidates.get(rejections.artifactKey(candidate))
  return !!validated && samePreviewArtifact(validated, candidate)
}

export function archType(platform = process.platform, arch = process.arch): string | null {
  return desktopArchType(platform, arch)
}

function monotonicUpdateResult(
  currentVersion: string,
  config: DesktopUpdateConfig,
  result: UpdateCheckResult,
  log: LogSink
): UpdateCheckResult {
  if (!result.has_update || !result.latest) return result
  const newer = isNewerRelease(
    { version: currentVersion, buildNumber: config.buildNumber },
    { version: result.latest.version, buildNumber: result.latest.build_number }
  )
  if (newer !== false) return result
  log(
    `[update] ignored non-monotonic candidate ${result.latest.version}-${result.latest.build_number}\n`
  )
  return { has_update: false, latest: null }
}

async function getJson(
  url: string,
  log: LogSink,
  signal?: AbortSignal,
  redirect: 'follow' | 'error' = 'follow'
): Promise<unknown> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    const response = await fetch(url, {
      signal: requestSignal,
      redirect,
    })
    if (!response.ok) {
      await discardUpdateErrorBody(response)
      throw new UpdateTransportError(response.status)
    }
    return await response.json()
  } catch (error) {
    log(`[update] request failed ${url}: ${String(error)}\n`)
    throw error
  }
}

export async function authorizeActivation(
  candidate: LatestVersionMeta,
  log: LogSink,
  signal: AbortSignal
): Promise<() => void> {
  const product = resolveProductConfig(log)
  if (!Object.keys(product.updateActivationKeys).length) {
    throw new Error('update activation trust roots are not configured')
  }
  const config = resolveDesktopConfig(log)
  parseUpdateCheckResult({ has_update: true, latest: candidate }, config, archType() || '')
  if (
    isNewerRelease(
      { version: app.getVersion(), buildNumber: config.buildNumber },
      { version: candidate.version, buildNumber: candidate.build_number }
    ) !== true
  )
    throw new Error('prepared update is not newer than the running release')
  const context = previewUpdatesEnabled(log) ? currentPreviewContext(log) : undefined
  const revision = previewRevision
  const isCurrent = () =>
    !context || (previewCandidateAllowed(candidate, log) && revision === previewRevision)
  const assertCurrent = () => {
    if (!isCurrent()) throw new ActivationPolicyChanged()
  }
  await validatePreviewCandidate(candidate, log, signal)
  assertCurrent()
  let grant: Awaited<ReturnType<typeof requestActivationGrant>>
  try {
    grant = await requestActivationGrant(
      `${product.updateBaseUrl}${UPDATE_PATH_PREFIX}/authorize-activation`,
      product.updateActivationKeys,
      candidate,
      signal,
      REQUEST_TIMEOUT_MS,
      context
    )
  } catch (error) {
    if (context && error instanceof ActivationCandidateChanged) {
      signal.throwIfAborted()
      if (observePreviewRefusal(isCurrent) === false) throw new ActivationPolicyChanged()
      throw new ActivationCandidateChanged(error.message, { cause: error, isCurrent })
    }
    throw error
  }
  logUpdateLine(
    log,
    `[update] activation authorized candidate=${candidate.id} revision=${grant.revision}\n`
  )
  return () => {
    assertCurrent()
    grant.assertValid()
  }
}

function updateStateDirectory(): string {
  return join(desktopHome(), UPDATE_STATE_DIRECTORY)
}

// Candidate records and payloads may be revoked independently of release.
// Keep installation/recovery journals at their existing paths.
function candidateStateDirectory(): string {
  const base = updateStateDirectory()
  const directory =
    process.platform === MACOS_PLATFORM
      ? join(base, UPDATE_CACHE_PROFILE_DIRNAME, updateProfileKey())
      : base
  return previewUpdatesEnabled(() => {}) ? join(directory, PREVIEW_CANDIDATE_DIRNAME) : directory
}

const PREPARATION_STATE_FILE = 'preparation.json'
const REJECTED_STATE_FILE = 'rejected.json'
const REJECTED_STATE_LOCK = 'rejected.lock'

function rejectedUpdatePath(): string {
  const directory = updateStateDirectory()
  // Rejections predate profile-scoped preparation and remain shared by channel.
  return previewUpdatesEnabled(() => {})
    ? join(directory, PREVIEW_CANDIDATE_DIRNAME, REJECTED_STATE_FILE)
    : join(directory, REJECTED_STATE_FILE)
}

function readRejectedUpdate(
  path = rejectedUpdatePath(),
  lockHeld = false,
  finalMacGrant = false
): rejections.State {
  let snapshot: ReturnType<typeof rejections.load>
  try {
    snapshot = rejections.load(path, readRecord)
  } catch (error) {
    throw finalMacGrant ? SquirrelPreparationProbeRetry.fromObservation(error) : error
  }
  if (!snapshot.imported) return snapshot.state
  // Reconcile legacy writes and interrupted revocations under the writer lock.
  // A concurrent admission must not be overwritten by an optimistic snapshot.
  const importLegacy = () => {
    if (!lockHeld) snapshot = rejections.load(path, readRecord)
    if (snapshot.imported) {
      if (snapshot.restoreMarker) writeJson(path, snapshot.restoreMarker)
      writeJson(rejections.historyPath(path), snapshot.imported)
      if (snapshot.pending) rmSync(rejections.pendingPath(path), { force: true })
    }
  }
  if (lockHeld) importLegacy()
  else withRejectedRecordLock(path, importLegacy)
  return snapshot.state
}

function writeRejectedUpdates(
  path: string,
  state: rejections.State,
  rejected?: LatestVersionMeta,
  published?: () => void
): void {
  const { history, marker } = rejections.publication(path, state, rejected, readRecord)
  if (rejected) {
    if (!marker) throw new Error('Missing compatibility marker for revoked update')
    // A single-file intent retains all revocations if an older client replaces its
    // slot after a crash. Publish the old reader's denial before committing history.
    writeJson(rejections.pendingPath(path), { ...history, marker }, (event) => {
      // A peer can replay the intent following the rename, even if directory sync then fails.
      if (event.published && event.result === 'failed') published?.()
    })
    published?.()
    writeJson(path, marker)
    writeJson(rejections.historyPath(path), history)
    rmSync(rejections.pendingPath(path), { force: true })
    return
  }
  // A grant is durable before the conservative compatibility marker is relaxed.
  writeJson(rejections.historyPath(path), history)
  if (marker) writeJson(path, marker)
  else rmSync(path, { force: true })
}

export function isUpdateRejected(candidate: LatestVersionMeta): boolean {
  const path = rejectedUpdatePath()
  return (
    unpublishedRejections.has(path, candidate) ||
    rejections.rejectedRevision(readRejectedUpdate(path), candidate) !== undefined
  )
}

function publishUnrecordedRejections(path: string, candidate: LatestVersionMeta): void {
  unpublishedRejections.publish(path, candidate, (revision, published) => {
    const current = readRejectedUpdate(path, true)
    const recorded = () => {
      published()
      validatedPreviewCandidates.delete(rejections.artifactKey(candidate))
    }
    if (rejections.rejectedRevision(current, candidate) === revision) recorded()
    else
      writeRejectedUpdates(
        path,
        rejections.reject(current, candidate, revision),
        candidate,
        recorded
      )
  })
}

function readAdmissionRejections(
  path: string,
  candidate: LatestVersionMeta,
  locked = false
): rejections.State {
  if (unpublishedRejections.has(path, candidate)) {
    if (locked) publishUnrecordedRejections(path, candidate)
    else withRejectedRecordLock(path, () => publishUnrecordedRejections(path, candidate))
  }
  return readRejectedUpdate(path, locked)
}

function withRejectedRecordLock(path: string, mutate: (policyWriter?: RecordWriter) => void): void {
  const writer = desktopDirectoryWriter(dirname(path))
  try {
    writer.withRecordLock(REJECTED_STATE_LOCK, () => {
      if (!previewUpdatesEnabled(() => {})) return mutate()
      // Older policy writers hold shared occupancy on updates itself. They
      // do not take the rejection lock inside its preview subdirectory.
      const policyWriter = desktopDirectoryWriter(updateStateDirectory(), SERIALIZED_WRITE)
      try {
        mutate(policyWriter)
      } finally {
        policyWriter.close()
      }
    })
  } finally {
    writer.close()
  }
}

/** Share the rejection writer's linearization point with the irreversible native command. */
export function commitInstallableCandidate(
  candidate: LatestVersionMeta,
  commit: (policyWriter?: RecordWriter) => void,
  log: LogSink
): void {
  const path = rejectedUpdatePath()
  let entered = false
  let committed = false
  try {
    withRejectedRecordLock(path, (policyWriter) => {
      entered = true
      if (unpublishedRejections.has(path, candidate)) {
        try {
          publishUnrecordedRejections(path, candidate)
        } catch (cause) {
          throw new ActivationCandidateChanged(
            'Candidate rejection could not be recorded before installation',
            { cause }
          )
        }
      }
      const rejected = readRejectedUpdate(path, true, process.platform === MACOS_PLATFORM)
      if (rejections.rejectedRevision(rejected, candidate) !== undefined)
        throw new ActivationCandidateChanged('candidate was rejected before installation', {
          recorded: true,
        })
      commit(policyWriter)
      committed = true
    })
  } catch (error) {
    if (!entered && (error as NodeJS.ErrnoException).code === 'ERR_LEASE_BUSY')
      throw Object.assign(new Error('Update rejection record is busy', { cause: error }), {
        code: 'EBUSY',
      })
    if (!committed) throw error
    // The native owner already has the command. Its acknowledgement and recovery still apply.
    log(`[update] rejection lock release failed after native handoff: ${String(error)}\n`)
  }
}

async function persistRejectedUpdate(
  candidate: LatestVersionMeta,
  cleanup?: () => void,
  conflict?: ActivationCandidateChanged
): Promise<'recorded' | 'superseded'> {
  if (conflict?.evidence?.policyChanged) return 'superseded'
  if (conflict?.evidence?.recorded) return 'recorded'
  const path = rejectedUpdatePath()
  const claim = unpublishedRejections.add(path, candidate, conflict?.evidence?.isCurrent)
  const failed = await retryUpdate(async () => {
    let acquired = false
    try {
      withRejectedRecordLock(path, () => {
        acquired = true
        const previouslyPublished = claim.disposition === 'recorded'
        if (!claim.disposition) publishUnrecordedRejections(path, candidate)
        if (claim.disposition !== 'recorded') return
        if (
          previouslyPublished &&
          rejections.rejectedRevision(readRejectedUpdate(path, true), candidate) !== claim.revision
        )
          return
        cleanup?.()
      })
    } catch (error) {
      // Once mutation starts, a write or release failure can have an uncertain outcome.
      if (acquired) return { error }
      if ((error as NodeJS.ErrnoException).code === 'ERR_LEASE_BUSY')
        throw Object.assign(new Error('Update rejection record is busy', { cause: error }), {
          code: 'EBUSY',
        })
      throw error
    }
  })
  if (failed) throw failed.error
  return claim.disposition === 'superseded' ? 'superseded' : 'recorded'
}

/** Persist revocation before cleanup so a crash cannot restore installation readiness. */
export async function discardRejectedUpdate(
  candidate: LatestVersionMeta,
  log: LogSink,
  conflict?: ActivationCandidateChanged
): Promise<void> {
  const disposition = await persistRejectedUpdate(
    candidate,
    () => {
      // Native recovery may still need this archive to identify the owner of the prepared request.
      const nativeOwner =
        process.platform === MACOS_PLATFORM &&
        (macHandoffCommitted() || readSquirrelHandoff(squirrelHandoffPath()) !== null)
      const staged = nativeOwner ? null : readStagedRecord()
      if (staged && samePreviewArtifact(staged.meta, candidate)) dropStagedUpdate(staged, log)
      const checkpoint = readPreparationCheckpoint()
      if (checkpoint && samePreviewArtifact(checkpoint.desiredRelease, candidate))
        rmSync(join(candidateStateDirectory(), PREPARATION_STATE_FILE), { force: true })
    },
    conflict
  )
  if (disposition === 'recorded')
    logUpdateEvent(log, { phase: 'activation', event: 'candidate-revoked', updateId: candidate.id })
}

export function readPreparationCheckpoint(): PreparationCheckpoint | null {
  try {
    const value = JSON.parse(
      readFileSync(join(candidateStateDirectory(), PREPARATION_STATE_FILE), 'utf8')
    )
    return Number.isSafeInteger(value?.generation) &&
      value.generation >= 0 &&
      typeof value.desiredRelease?.id === 'string'
      ? value
      : null
  } catch {
    return null
  }
}

export function writePreparationCheckpoint(value: PreparationCheckpoint): void {
  writeJson(join(candidateStateDirectory(), PREPARATION_STATE_FILE), value)
}

export async function checkForUpdate(
  log: LogSink,
  signal?: AbortSignal,
  readRetainedCandidate?: () => LatestVersionMeta | undefined
): Promise<UpdateCheckResult> {
  const targetArchType = archType()
  if (!targetArchType)
    throw new Error(`unsupported desktop target ${process.platform}/${process.arch}`)
  const config = resolveDesktopConfig(log)
  if (!config.baseUrl) throw new Error('packaged product policy has no update base URL')
  const version = app.getVersion()
  const policy = previewUpdatesEnabled(log) ? getPreviewUpdatePolicy(log) : null
  const revision = previewRevision
  const url = new URL(buildUpdateCheckUrl(config, version, targetArchType, policy?.target))
  if (policy) appendPreviewContext(url, currentPreviewContext(log, policy))
  // A manual caller may join an older background check after already observing a new policy.
  // Only the check that started the network requests knows which generation owns their errors.
  const failCheck = (error: unknown): never => {
    if (policy && (revision !== previewRevision || revision !== refreshPreviewPolicyRevision(log)))
      throw new ActivationCandidateChanged('Preview policy changed during update check', {
        policyChanged: true,
        cause: error,
      })
    throw error
  }
  const raw = await getJson(url.toString(), log, signal).catch(failCheck)
  if (policy) readPreviewPolicy(log)
  try {
    const result = monotonicUpdateResult(
      version,
      config,
      parseUpdateCheckResult(raw, config, targetArchType),
      log
    )
    if (
      policy &&
      result.latest &&
      !previewAllows(policy, version, config.buildNumber, result.latest)
    )
      throw new Error('Server returned a preview candidate outside the selected range')
    if (!policy || revision === previewRevision) {
      try {
        await validateListedCandidate(result.latest, 'listing', log, signal)
      } catch (error) {
        const listed = result.latest
        const retained =
          policy && listed && !signal?.aborted ? readRetainedCandidate?.() : undefined
        if (
          !retained ||
          !listed ||
          samePreviewArtifact(retained, listed) ||
          !updateCandidateEligible(retained, log) ||
          revision !== previewRevision
        )
          throw error
        // Withhold the failed offer. The caller still verifies the retained receipt in this generation.
        log(
          `[update] listed preview unavailable during retained preparation check: ${String(error)}\n`
        )
        return { has_update: false, latest: null, previewRevision: revision }
      }
    }
    return policy ? { ...result, previewRevision: revision } : result
  } catch (error) {
    return failCheck(error)
  }
}

/** Publication and manual selection share rejection history. Installation obtains its own grant. */
export async function validateListedCandidate(
  candidate: LatestVersionMeta | null,
  origin: 'listing' | 'selection',
  log: LogSink,
  signal?: AbortSignal
): Promise<void> {
  if (!candidate) return
  const rejectedPath = rejectedUpdatePath()
  let rejected = rejections.rejectedRevision(
    readAdmissionRejections(rejectedPath, candidate),
    candidate
  )
  let assertValid: () => void
  try {
    if (!rejected && origin === 'selection') {
      await validatePreviewCandidate(candidate, log, signal)
      rejected = rejections.rejectedRevision(
        readAdmissionRejections(rejectedPath, candidate),
        candidate
      )
    }
    if (!rejected) return
    assertValid = await authorizeActivation(candidate, log, signal ?? new AbortController().signal)
  } catch (error) {
    if (
      error instanceof ActivationCandidateChanged &&
      (await persistRejectedUpdate(candidate, undefined, error)) === 'superseded'
    )
      throw new ActivationPolicyChanged()
    throw error
  }
  withRejectedRecordLock(rejectedPath, () => {
    const current = readAdmissionRejections(rejectedPath, candidate, true)
    const revisionNow = rejections.rejectedRevision(current, candidate)
    assertValid()
    if (revisionNow === undefined) return
    if (revisionNow !== rejected)
      throw new ActivationCandidateChanged('candidate rejection changed during revalidation', {
        recorded: true,
      })
    writeRejectedUpdates(rejectedPath, rejections.admit(current, candidate))
  })
}

// Local-lane builds carry no signing expectation (product.ts only mandates
// expected_team_id for distribution + darwin), so they are not update targets:
// a check from such a build can only end in the identity gate rejecting a
// signed row, or in an unhandled rejection on identity-less rows.
export function updateLaneUnsupported(log: LogSink): boolean {
  return resolveDesktopConfig(log).releaseLane === LOCAL_RELEASE_LANE
}

// Read-only diagnosis for exactly that case: fetch /check and line the server
// identity up against the packaged policy, without downloading, installing or
// writing any check state. Reports the same field list the check rejects on.
export async function diagnoseUpdate(log: LogSink): Promise<UpdateDiagnosis> {
  const config = resolveDesktopConfig(log)
  const targetArchType = archType()
  const diagnosis: UpdateDiagnosis = {
    url: '',
    releaseLane: config.releaseLane,
    policy: {
      productId: config.productId,
      bundleId: config.bundleId,
      expectedTeamId: config.expectedTeamId,
      channel: config.channel,
    },
    server: null,
    mismatches: [],
  }
  if (process.platform === MACOS_PLATFORM) {
    try {
      await syncMacUpdateDiagnostics(log)
      const handoff = readSquirrelHandoff(squirrelHandoffPath())
      if (handoff)
        diagnosis.recordedUpdate = { version: handoff.version, build: handoff.buildNumber }
      diagnosis.lastSteps = lastUpdateSteps(
        await readFeedbackUpdateLog(join(desktopHome(), LOGS_DIRNAME, UPDATE_LOG_FILE)),
        handoff
      )
    } catch {
      // An unreadable handoff cannot identify an earlier native request.
      diagnosis.lastSteps = []
    }
  }
  if (!targetArchType) {
    diagnosis.error = `unsupported desktop target ${process.platform}/${process.arch}`
    return diagnosis
  }
  if (!config.baseUrl) {
    diagnosis.error = 'packaged product policy has no update base URL'
    return diagnosis
  }
  diagnosis.url = buildUpdateCheckUrl(config, app.getVersion(), targetArchType)
  let raw: unknown
  try {
    raw = await getJson(diagnosis.url, log)
  } catch (error) {
    diagnosis.error = String(error)
    return diagnosis
  }
  const source = (raw as { latest?: unknown }).latest
  if (typeof source !== 'object' || source === null) return diagnosis
  const row = source as Record<string, unknown>
  const text = (field: string): string =>
    typeof row[field] === 'string' ? (row[field] as string).trim() : ''
  const meta: LatestVersionMeta = {
    id: text('id'),
    version: text('version'),
    build_number: text('build_number'),
    product_id: text('product_id'),
    bundle_id: text('bundle_id'),
    arch_type: text('arch_type'),
    ...(text('team_id') ? { team_id: text('team_id') } : {}),
    channel: text('channel'),
    file_size: typeof row.file_size === 'number' ? row.file_size : 0,
    sha512: text('sha512'),
  }
  diagnosis.server = {
    version: meta.version,
    buildNumber: meta.build_number,
    productId: meta.product_id,
    bundleId: meta.bundle_id,
    teamId: meta.team_id ?? '',
    channel: meta.channel,
    archType: meta.arch_type,
  }
  diagnosis.mismatches = identityMismatches(meta, config, targetArchType)
  return diagnosis
}

function packageDownloadUrl(config: DesktopUpdateConfig, id: string): URL {
  return new URL(
    `${config.baseUrl}${UPDATE_PATH_PREFIX}/packages/${encodeURIComponent(id)}/download`
  )
}

export async function getDownloadInfo(
  id: string,
  log: LogSink,
  signal?: AbortSignal,
  selected?: LatestVersionMeta,
  forDownload = false
): Promise<DownloadInfo> {
  const targetArchType = archType()
  if (!targetArchType) throw new Error('unsupported desktop target')
  const config = resolveDesktopConfig(log)
  const preview = previewUpdatesEnabled(log)
  const url = packageDownloadUrl(config, id)
  const policy = preview ? getPreviewUpdatePolicy(log) : undefined
  const target = selected ?? policy?.target
  let requestComponents = appendMacUpdateFormat(url, config, targetArchType, target, forDownload)
  let manifestFallback: ReturnType<typeof macComponentDiagnostic> | undefined
  if (policy) appendPreviewContext(url, currentPreviewContext(log, policy))
  const revision = previewRevision
  const raw = await retryUpdate(
    async () => {
      try {
        return await getJson(url.toString(), log, signal)
      } catch (error) {
        signal?.throwIfAborted()
        if (
          preview &&
          selected?.id === id &&
          error instanceof UpdateTransportError &&
          error.status === ActivationCandidateChanged.httpStatus
        ) {
          const isCurrent = () =>
            previewCandidateAllowed(selected, log) && revision === previewRevision
          const current = observePreviewRefusal(isCurrent)
          if (revision !== previewRevision) throw new ActivationPolicyChanged()
          if (current === false) throw error
          if (current) validatedPreviewCandidates.delete(rejections.artifactKey(selected))
          throw new ActivationCandidateChanged('Preview candidate eligibility changed', {
            cause: error,
            isCurrent,
          })
        }
        throw error
      }
    },
    signal,
    (_attempt, error) => {
      // Optional storage metadata may time out even when the selected full ZIP is available.
      if (requestComponents) {
        manifestFallback = macComponentDiagnostic(error, 'manifest-request')
        requestComponents = false
        url.searchParams.delete('macos_components')
      }
    }
  )
  const info = parseDownloadInfo(raw, config, targetArchType, id, requestComponents)
  if (preview) {
    const allowed = previewCandidateAllowed(info, log)
    if (revision !== previewRevision) throw new ActivationPolicyChanged()
    if (!allowed) throw new Error('Preview download is outside the selected range')
  }
  signal?.throwIfAborted()
  if (manifestFallback)
    logUpdateEvent(log, {
      phase: 'download',
      event: 'zip-components-fallback',
      updateId: id,
      ...manifestFallback,
    })
  return info
}

/**
 * 待装安装包、安装脚本与 DMG 挂载点所在的工作目录。
 *
 * 用系统缓存目录而不是 temp：暂存包要活到用户点「立即更新」，中间可能跨天、跨重启，
 * 而 temp 不承诺存活（macOS 清长期未访问项，Windows 存储感知扫 %TEMP%）。缓存目录
 * 本来就是系统与用户清理工具的管辖范围，要腾空间的用户找得到它。
 */
function updateProfileKey(): string {
  const { home, userData } = desktopStorage()
  return createHash('sha256')
    .update(JSON.stringify([home, userData]))
    .digest('hex')
}

function updateCacheRoot(): string {
  const root = join(systemCacheDir(), UPDATE_CACHE_DIRNAME)
  return process.platform === MACOS_PLATFORM
    ? join(root, UPDATE_CACHE_PROFILE_DIRNAME, updateProfileKey())
    : root
}

function updateCacheDir(): string {
  const root = updateCacheRoot()
  const directory = previewUpdatesEnabled(() => {}) ? join(root, PREVIEW_CANDIDATE_DIRNAME) : root
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  return directory
}

function inactiveMacCache(active: string): string | null {
  if (process.platform !== MACOS_PLATFORM || macHandoffCommitted()) return null
  const root = updateCacheRoot()
  const preview = join(root, PREVIEW_CANDIDATE_DIRNAME)
  if (active !== root && active !== preview) return null
  const inactive = active === root ? preview : root
  const location = lstatSync(inactive, { throwIfNoEntry: false })
  if (
    !location?.isDirectory() ||
    realpathSync(inactive) !== inactive ||
    location.dev !== statSync(active).dev
  )
    return null
  const mounted = readdirSync(inactive, { withFileTypes: true }).some(
    (entry) =>
      entry.isDirectory() &&
      updateArtifactKind(entry.name) === 'mount' &&
      readdirSync(join(inactive, entry.name)).length > 0
  )
  return mounted ? null : inactive
}

async function pruneInactiveMacCache(log: LogSink, signal?: AbortSignal): Promise<void> {
  if (process.platform !== MACOS_PLATFORM) return
  try {
    const inactive = inactiveMacCache(updateCacheDir())
    if (!inactive) return
    const location = statSync(inactive)
    const cutoff = Date.now() - INACTIVE_UPDATE_CACHE_RETENTION_MS
    for (const entry of readdirSync(inactive, { withFileTypes: true })) {
      const kind = updateArtifactKind(entry.name)
      if (!(kind === 'payload' && entry.isFile()) && !(kind === 'prepared' && entry.isDirectory()))
        continue
      const path = join(inactive, entry.name)
      const info = lstatSync(path)
      if (info.dev !== location.dev || info.mtimeMs > cutoff) continue
      if ((kind === 'payload' && info.isFile()) || (kind === 'prepared' && info.isDirectory()))
        await removeUpdateArtifact(path)
    }
    const cache = join(inactive, 'mac-components')
    if (existsSync(cache))
      await reclaimMacComponentCache(
        desktopDirectoryNative(),
        cache,
        signal ?? new AbortController().signal,
        cutoff
      )
  } catch (error) {
    log(`[update] inactive cache cleanup deferred: ${String(error)}\n`)
  }
}

function stagedInstallerPath(meta: LatestVersionMeta): string {
  return join(
    updateCacheDir(),
    stagedInstallerName(
      meta.version,
      meta.build_number,
      process.platform,
      meta.artifact_kind === MACOS_UPDATE_ZIP
    )
  )
}

/**
 * 回收更新工作目录里不可能再被用到的东西：身份不是 `keepPayload` 的暂存包，以及卸载后
 * 没人 rmdir 的空挂载点。判定规则在 staging.ts，这里只做文件系统动作。
 *
 * 挂载点用 rmdirSync 而不是递归删：rmdir 只对空目录成立，仍挂着的卷会以
 * ENOTEMPTY/EBUSY 失败，绝不会顺着挂载点删掉卷内内容（rmSync 加 recursive 就会）。
 * 清理失败只记日志：它是省磁盘的附带动作，不该把一次更新变成失败。
 */
function pruneUpdateArtifacts(
  keepPayload: string | null,
  log: LogSink,
  retainedPayloads: readonly string[] = []
): void {
  const directory = updateCacheDir()
  try {
    const entries: UpdateArtifactEntry[] = readdirSync(directory, { withFileTypes: true }).map(
      (entry) => ({
        name: entry.name,
        directory: entry.isDirectory(),
        empty: entry.isDirectory() && readdirSync(join(directory, entry.name)).length === 0,
      })
    )
    const plan = planUpdatePrune(entries, keepPayload, retainedPayloads)
    for (const name of plan.files) {
      rmSync(join(directory, name), { force: true })
      log(`[update] pruned superseded installer ${name}\n`)
    }
    for (const name of plan.directories) {
      rmdirSync(join(directory, name))
      log(`[update] pruned detached mount point ${name}\n`)
    }
  } catch (error) {
    log(`[update] prune skipped: ${String(error)}\n`)
  }
}

/** 失败态要如实说明「已下载内容是否保留」：留着且不完整才有续传可言。 */
function downloadResumable(destination: string, expectedSize: number): boolean {
  if (!existsSync(destination)) return false
  const size = statSync(destination).size
  return size > 0 && size < expectedSize
}

function sha512OfFile(path: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512')
    const stream = createReadStream(path, { signal })
    stream.on('error', reject)
    stream.on('data', (chunk: Buffer | string) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

/**
 * 把一行更新诊断额外落到 `$SCHOLARSEED_HOME/logs/update.log`。
 *
 * 主进程的 log sink（index.ts pushLog）只写 stdout 与一条渲染层 IPC：Windows 安装包是 GUI
 * 子系统、没有控制台，stdout 无处可看；那条 IPC 渲染层没有消费者；而且安装一旦发起，app 立刻
 * quit()，内存缓冲也没了。要在真机上定位更新各阶段耗时，这些行必须自己落盘。放在 logs/ 下
 * 还能被问题反馈的日志打包一并收走。写失败只吞掉——日志是附带动作，绝不能把一次更新搞砸。
 */
export async function closeUpdateLog(): Promise<void> {
  await updateLog?.end()
}

function persistUpdateLog(line: string): void {
  try {
    const directory = join(desktopHome(), LOGS_DIRNAME)
    // 行内带时间戳：反馈包里的 update.log 是唯一真机现场，没有时刻就无法回答「卡了多久、
    // 和截图/反馈提交时刻怎么对齐」（bug 87253073 的定位正是止步于此）。
    updateLog ??= new RotatingFileLog(join(directory, UPDATE_LOG_FILE), {
      maxBytes: UPDATE_LOG_MAX_BYTES,
      acquireWriter: () => desktopDirectoryWriter(directory),
    })
    updateLog.write(`[${new Date().toISOString()}] ${redactUpdateLog(line)}`)
  } catch {
    // 落盘失败不影响更新本身。
  }
}

/**
 * 把一段耗时打进日志。更新链路里下载、两次 SHA-512、Windows 签名校验都是「用户干等、
 * 界面看不出在做什么」的重活；出问题时（例如 Win10 报的「等 2 分钟才开始安装」）只有
 * 这些毫秒数能说明时间到底花在哪一步，所以每一步都留一条，并落盘（见 persistUpdateLog）。
 */
function logTiming(log: LogSink, label: string, startedAt: number): void {
  const line = `[update] ${label} took ${Date.now() - startedAt}ms\n`
  log(line)
  persistUpdateLog(line)
}

/** 一行更新诊断同时进主进程 log sink 与 update.log 落盘。 */
function logUpdateLine(log: LogSink, line: string): void {
  log(line)
  persistUpdateLog(line)
}

/**
 * 跑准备链的一步并留下「开始 / 耗时 / 失败」三类落盘日志（bug 87253073）。
 *
 * 准备阶段此前只有清理残留挂载和 attach 失败会落盘，真机卡住时日志里看不出卡在哪一步；
 * 有了 start 行，下一次反馈即使再次挂起，也能从「最后一条 start 没有对应 took」直接指认步骤。
 */
async function runLoggedCommand(
  log: LogSink,
  label: string,
  executable: string,
  args: string[],
  options: CommandOptions = {}
): Promise<string> {
  logUpdateLine(log, `[update] step start ${label}\n`)
  const startedAt = Date.now()
  try {
    const output = await requireCommandAsync(executable, args, label, options)
    logTiming(log, label, startedAt)
    return output
  } catch (error) {
    logUpdateLine(log, `[update] step failed ${label}: ${String(error)}\n`)
    throw error
  }
}

/**
 * 签名校验失败的类别，决定 Windows native owner / Squirrel.Mac 回报哪种 errorFallback（见 updates.ts）。
 * 平台中立：Windows(Authenticode) 与 macOS(codesign 离线信任锚) 共用同一套分类与文案映射。
 */
type UpdateVerifyFailure =
  'verify-env-unavailable' | 'signature-untrusted' | 'notarization-indeterminate'

/**
 * Classification for macOS verification. Detailed diagnostics stay in update.log.
 */
class UpdateVerifyError extends Error {
  constructor(
    message: string,
    readonly kind: UpdateVerifyFailure
  ) {
    super(message)
  }
}

/** 把校验/安装异常映射成结构化 errorFallback；原始文本只落日志，不进用户文案（Windows/macOS 共用）。 */
function updateInstallFallback(error: unknown): UpdateInstallFallback {
  if (error instanceof UpdateVerifyError) {
    if (error.kind === 'verify-env-unavailable') return 'install_verify_unavailable'
    if (error.kind === 'notarization-indeterminate') return 'install_notarization_indeterminate'
    return 'install_signature_untrusted'
  }
  // 校验工具本身缺失（codesign ENOENT）＝本机无法执行校验，不是签名不可信（bug 87435837）。
  if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
    return 'install_verify_unavailable'
  }
  return 'install_failed'
}

/**
 * 结构化更新事件行（提案 108 §5.1 字段契约）：JSON 单行，同时进 log sink 与 update.log。
 * Correlate events by updateId and use elapsedMs for durations.
 */
interface UpdateEventFields {
  phase: string
  event: string
  result?: string
  errorCode?: string
  stage?: string
  step?: string
  requestId?: string
  attemptId?: string
  previousBuild?: string
  requestedBuild?: string
  reason?: string
  diagnostic?: unknown
  httpStatus?: number
  expectedBytes?: number
  receivedBytes?: number
  reusedBytes?: number
  writtenBytes?: number
  updateId?: string
  fromVersion?: string
  toVersion?: string
  elapsedMs?: number
  generation?: number
  reclaimedBytes?: number
  remainingBytes?: number
  nextAttemptAt?: number
  payloadBytes?: number
  archiveBytes?: number
  attempt?: number
}

export function logUpdateEvent(log: LogSink, fields: UpdateEventFields): void {
  const line = `${JSON.stringify({
    schemaVersion: UPDATE_EVENT_SCHEMA_VERSION,
    timestampUtc: new Date().toISOString(),
    processId: process.pid,
    ...fields,
  })}\n`
  log(line)
  persistUpdateLog(line)
}

// Identical background observations must not rotate the original failure out of the log.
const lastRecoveryObservations = new Map<string, string>()

export function recordRecoveryObservation(log: LogSink, fields: UpdateEventFields): void {
  const key = fields.step ?? fields.event
  const signature = JSON.stringify(fields)
  if (lastRecoveryObservations.get(key) === signature) return
  lastRecoveryObservations.set(key, signature)
  logUpdateEvent(log, fields)
}

function beginUpdateStep(
  log: LogSink,
  fields: Omit<UpdateEventFields, 'event'> & { step: string },
  observing = false
) {
  const started = Date.now()
  const start = { ...fields, event: 'step-start' }
  if (observing) {
    const key = `start:${fields.step}`
    const signature = JSON.stringify(start)
    if (lastRecoveryObservations.get(key) !== signature) {
      lastRecoveryObservations.set(key, signature)
      lastRecoveryObservations.delete(fields.step)
      logUpdateEvent(log, start)
    }
  } else logUpdateEvent(log, start)
  return (
    result: string,
    reason?: string,
    details?: Pick<UpdateEventFields, 'stage' | 'errorCode'>
  ) => {
    if (observing) {
      recordRecoveryObservation(log, { ...fields, ...details, event: 'step-end', result, reason })
      return
    }
    logUpdateEvent(log, {
      ...fields,
      event: 'step-end',
      result,
      reason,
      ...details,
      elapsedMs: Date.now() - started,
    })
  }
}

function realpathOrSelf(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 卸载这个镜像当前所有挂载点：attach 同一份已挂载的镜像恒报 resource busy（真机复现过），
 * 而陈旧挂载有自己的来源 —— 崩掉的上一轮漏掉的 mount-<uuid>、手动安装兜底在 Finder 里留下
 * 的卷、用户自己双击过暂存包。卷是只读安装介质，没有任何合法持有者能横跨一次安装，force
 * 卸载是根因恢复而不是重试碰运气。探针失败只降级为不清扫：恢复手段不能变成安装前置条件。
 */
async function detachStaleMountsOf(
  dmgPath: string,
  log: LogSink,
  installation: InstallationProgress
): Promise<void> {
  installation.step('mounts')
  let points: string[]
  try {
    const info = await readHdiutilInfoPlist({
      timeoutMs: MACOS_MOUNT_COMMAND_TIMEOUT_MS,
      signal: installation.signal,
    })
    points = mountPointsOfImage(info, [dmgPath, realpathOrSelf(dmgPath)])
  } catch (error) {
    installation.signal?.throwIfAborted()
    log(`[update] stale mount probe skipped: ${String(error)}\n`)
    return
  }
  for (const point of points) {
    installation.step('mounts', MACOS_MOUNT_COMMAND_TIMEOUT_MS)
    logUpdateLine(log, `[update] detaching stale mount ${point} of staged installer\n`)
    const result = await runCommandAsync(MACOS_HDIUTIL, ['detach', point, '-force'], {
      signal: installation.signal,
      timeoutMs: MACOS_MOUNT_COMMAND_TIMEOUT_MS,
    })
    if (result.status !== 0) {
      logUpdateLine(
        log,
        `[update] stale mount detach failed ${point}: ${result.stderr || result.stdout}\n`
      )
    }
  }
}

async function mountDmg(
  dmgPath: string,
  log: LogSink,
  installation: InstallationProgress
): Promise<string> {
  const { signal } = installation
  // 安装期不再对 DMG 做 hdiutil 完整性预校验（bug 87435837 性能）：整包字节已由 SHA-512 对着
  // HTTPS 发布元数据在下载与安装前各钉死一次，打包期 verify.cjs 也已 hdiutil 校验过，attach 对
  // 结构损坏自身会失败；此处省掉一次全量只读校验（真机 ~37s）。
  const mount = join(updateCacheDir(), `mount-${randomUUID()}`)
  mkdirSync(mount, { recursive: true })
  const attachArgs = [
    'attach',
    '-readonly',
    '-nobrowse',
    '-noautoopen',
    '-mountpoint',
    mount,
    dmgPath,
  ]
  let transferred = false
  try {
    let lastError: unknown = null
    for (let attempt = 1; attempt <= DMG_ATTACH_ATTEMPTS; attempt++) {
      signal?.throwIfAborted()
      if (attempt > 1) await delayMs(DMG_ATTACH_RETRY_DELAY_MS)
      await detachStaleMountsOf(dmgPath, log, installation)
      installation.step('mounting', MACOS_MOUNT_COMMAND_TIMEOUT_MS)
      try {
        await runLoggedCommand(log, `DMG attach attempt ${attempt}`, MACOS_HDIUTIL, attachArgs, {
          timeoutMs: MACOS_MOUNT_COMMAND_TIMEOUT_MS,
          signal,
        })
        signal?.throwIfAborted()
        transferred = true
        return mount
      } catch (error) {
        lastError = error
        signal?.throwIfAborted()
      }
    }
    throw lastError
  } finally {
    if (!transferred) {
      // Even an interrupted attach can have mounted the volume before exiting.
      await runCommandAsync(MACOS_HDIUTIL, ['detach', mount, '-force'], {
        timeoutMs: MACOS_MOUNT_COMMAND_TIMEOUT_MS,
      })
      try {
        rmdirSync(mount)
      } catch {
        /* Never recursively remove a mounted volume. */
      }
    }
  }
}

async function plistValue(
  appPath: string,
  field: string,
  log: LogSink,
  installation: InstallationProgress,
  application: 'source' | 'staged'
): Promise<string> {
  const { signal } = installation
  installation.step('identity', MACOS_SIGNATURE_COMMAND_TIMEOUT_MS, application)
  return await runLoggedCommand(
    log,
    `read ${field}`,
    '/usr/bin/plutil',
    ['-extract', field, 'raw', join(appPath, 'Contents/Info.plist')],
    { timeoutMs: MACOS_SIGNATURE_COMMAND_TIMEOUT_MS, signal }
  )
}

async function verifyUpdateApplication(
  appPath: string,
  meta: LatestVersionMeta,
  config: DesktopUpdateConfig,
  log: LogSink,
  installation: InstallationProgress,
  application: 'source' | 'staged'
): Promise<void> {
  const { signal } = installation
  // Local identity, integrity and the attached Apple-signed ticket are all required.
  // Ticket verification never queries Apple or accepts a previous cached verdict.
  try {
    if (
      (await plistValue(appPath, 'CFBundleIdentifier', log, installation, application)) !==
      config.bundleId
    ) {
      throw new UpdateVerifyError(
        'downloaded app Bundle ID differs from packaged product policy',
        'signature-untrusted'
      )
    }
    if (
      (await plistValue(appPath, 'CFBundleShortVersionString', log, installation, application)) !==
      meta.version
    ) {
      throw new UpdateVerifyError(
        'downloaded app version differs from release metadata',
        'signature-untrusted'
      )
    }
    const bundledPolicy = JSON.parse(
      readFileSync(join(appPath, 'Contents/Resources/product.json'), 'utf8')
    ) as Record<string, unknown>
    if (
      bundledPolicy.build_number !== meta.build_number ||
      bundledPolicy.product_id !== meta.product_id
    ) {
      throw new UpdateVerifyError(
        'downloaded app build identity differs from release metadata',
        'signature-untrusted'
      )
    }
    const executable = await plistValue(
      appPath,
      'CFBundleExecutable',
      log,
      installation,
      application
    )
    installation.step('identity', MACOS_SIGNATURE_COMMAND_TIMEOUT_MS, application)
    const architectures = await readMachArchitectures(
      join(appPath, 'Contents/MacOS', executable),
      signal
    )
    logUpdateLine(log, `[update] application architecture check: ${architectures.join(' ')}\n`)
    const expectedArch = meta.arch_type === MACOS_ARM64_ARCH_TYPE ? MACOS_ARM64 : MACOS_X86_64
    if (!architectures.includes(expectedArch))
      throw new UpdateVerifyError(
        'downloaded app architecture is incompatible',
        'signature-untrusted'
      )
    // 身份锚：一次 `codesign -d --verbose=4` 解析出 Developer ID 链 / TeamID / 硬化运行时 / 安全时间戳 /
    // Identifier，交纯模块 classifyMacosTrust 离线判定（可 node --test 直接跑）。承重判据是
    // TeamIdentifier==expectedTeamId：Authority 行是自报文本、可被伪造链拼出，TeamID 来自真实证书 OU
    // 且受随后的原生离线严格签名校验保护，故空 / not set 一律拒（见 codesign.ts）。
    installation.step('publisher', MACOS_SIGNATURE_COMMAND_TIMEOUT_MS, application)
    const identityOutput = await runLoggedCommand(
      log,
      'codesign metadata',
      '/usr/bin/codesign',
      ['-d', '--verbose=4', appPath],
      { timeoutMs: MACOS_SIGNATURE_COMMAND_TIMEOUT_MS, signal }
    )
    const identity = parseCodesignIdentity(identityOutput)
    const verdict = classifyMacosTrust(identity, {
      expectedTeamId: config.expectedTeamId,
      expectedBundleId: config.bundleId,
      metaTeamId: meta.team_id ?? '',
    })
    if (!verdict.trusted) {
      // 拒绝原因只落 update.log 与错误诊断，不进用户文案（用户文案由 errorFallback 分类决定）。
      persistUpdateLog(
        `[update] macOS offline trust anchor rejected (${application}): ${verdict.reason}\n`
      )
      throw new UpdateVerifyError(
        `downloaded app failed the macOS offline trust anchor: ${verdict.reason}`,
        'signature-untrusted'
      )
    }
    await verifyMountedNotarization(appPath, log, installation, application)
    // 离线锚明细落盘供审计（含 cdhash，便于事后吊销核对）。
    persistUpdateLog(
      `[update] macOS offline trust anchor passed (${application}): ` +
        `developerId="${identity.developerIdAuthority}" teamId=${identity.teamIdentifier} ` +
        `hardenedRuntime=${identity.hardenedRuntime} secureTimestamp=${identity.hasSecureTimestamp} ` +
        `identifier=${identity.identifier} cdhash=${identity.cdhash}\n`
    )
  } catch (error) {
    if (error instanceof UpdateVerifyError) throw error
    // Normalize cancellation from both command probes and the native ticket verifier.
    signal?.throwIfAborted()
    // 校验工具缺失（codesign ENOENT）＝本机无法执行校验，非签名不可信（引导手动下载而非官方渠道重取）。
    if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
      throw new UpdateVerifyError(
        'macOS code signing verification tool is unavailable',
        'verify-env-unavailable'
      )
    }
    // Other local identity/integrity failures remain a security rejection.
    throw new UpdateVerifyError(
      `downloaded app failed macOS signature verification: ${
        error instanceof Error ? error.message : String(error)
      }`,
      'signature-untrusted'
    )
  }
}

/** Attached ticket authenticity is independent of archive integrity. Native Squirrel
 * performs the final nested/strict signature check on the actual extracted ZIP.
 */
async function verifyMountedNotarization(
  appPath: string,
  log: LogSink,
  installation: InstallationProgress,
  application: 'source' | 'staged'
): Promise<void> {
  const { signal } = installation
  try {
    installation.step('notarization', MACOS_SIGNATURE_COMMAND_TIMEOUT_MS, application)
    const ticketStartedAt = Date.now()
    logUpdateLine(log, '[update] step start notarization ticket\n')
    const executable = await plistValue(
      appPath,
      'CFBundleExecutable',
      log,
      installation,
      application
    )
    const architectures = await readMachArchitectures(
      join(appPath, 'Contents/MacOS', executable),
      signal
    )
    const hashes: Buffer[] = []
    for (const arch of architectures) {
      const metadata = await runLoggedCommand(
        log,
        `ticket code directory ${arch}`,
        '/usr/bin/codesign',
        ['-d', '--verbose=4', '--arch', arch, appPath],
        { timeoutMs: MACOS_SIGNATURE_COMMAND_TIMEOUT_MS, signal }
      )
      hashes.push(notarizationHash(metadata))
    }
    await verifyNotarization({
      appPath,
      hashes,
      native: nativeNotarization,
      timeoutMs: MACOS_SIGNATURE_COMMAND_TIMEOUT_MS,
      signal,
    })
    logUpdateLine(
      log,
      `[update] offline Apple ticket passed: architectures=${architectures.join(',')} cdhashes=${hashes.map((hash) => hash.toString('hex')).join(',')}\n`
    )
    logTiming(log, 'notarization ticket', ticketStartedAt)
  } catch (error) {
    if (signal?.aborted) throw error
    if (error instanceof NotarizationError) {
      const kind: UpdateVerifyFailure =
        error.verdict === 'untrusted'
          ? 'signature-untrusted'
          : error.verdict === 'unavailable' || error.verdict === 'unsupported-code-directory'
            ? 'verify-env-unavailable'
            : 'notarization-indeterminate'
      throw new UpdateVerifyError(error.message, kind)
    }
    throw error
  }
}

let squirrel: SquirrelInstallation | null = null
let activeSuccessorUpdater: SuccessorUpdater | undefined
let activeReadyAlternate: boolean | undefined
let successorPreparing = false
let activeMacFailure: (() => void) | undefined
interface MacPreparedApplication {
  receipt: PreparedArchive
  workspace?: string
}
let macPrepared: MacPreparedApplication | null = null
let macLaunchCleanup: SquirrelLaunchCleanup | undefined
let macPreparationEpoch = 0

function macArchiveReady(ready: ReadyState, meta: LatestVersionMeta): boolean {
  return (
    !!ready.archive &&
    preparedIdentity(ready.meta) === preparedIdentity(meta) &&
    !!macPrepared?.receipt.matches(meta, ready.archive)
  )
}

function macNativePreparationProof(staged: ReadyState): boolean | undefined {
  if (!squirrel || !staged.archive) return false
  return squirrel.preparationProof(staged.archive, {
    candidate: staged.meta.id,
    version: staged.meta.version,
    buildNumber: staged.meta.build_number,
  })
}

export function macRestartReadiness(meta: LatestVersionMeta): MacRestartReadiness {
  try {
    const staged = readStagedRecord(true)
    if (!staged || !macArchiveReady(staged, meta)) return 'invalid'
    const proof = macNativePreparationProof(staged)
    if (proof === undefined) return 'probe-unavailable'
    if (!proof) return 'invalid'
    return updateCandidateEligible(meta, () => {}) ? 'ready' : 'ineligible'
  } catch (error) {
    // A failed observation cannot establish that the retained preparation has changed.
    return retryableSquirrelObservation(error) ? 'probe-unavailable' : 'invalid'
  }
}

export function macPreparationReady(meta: LatestVersionMeta): boolean {
  return macRestartReadiness(meta) === 'ready'
}

async function ensureMacUpdateSpace(
  destination: string,
  check: () => void,
  signal?: AbortSignal,
  options: { volume?: string; preserveActiveCache?: boolean } = {}
): Promise<void> {
  try {
    check()
  } catch (pressure) {
    if ((pressure as NodeJS.ErrnoException).code !== 'ENOSPC') throw pressure
    const cleanupSignal = signal ?? new AbortController().signal
    cleanupSignal.throwIfAborted()
    const active = dirname(destination)
    if (options.volume && statSync(options.volume).dev !== statSync(active).dev) throw pressure

    // An assembly holds the active cache lock and still needs its verified objects.
    const lanes = options.preserveActiveCache ? ['inactive'] : ['inactive', 'active']
    for (const lane of lanes) {
      try {
        const directory = lane === 'inactive' ? inactiveMacCache(active) : active
        if (!directory) continue
        await reclaimMacComponentCache(
          desktopDirectoryNative(),
          join(directory, 'mac-components'),
          cleanupSignal,
          Infinity
        )
      } catch {
        // A damaged or inaccessible cache is optional. Recheck even after a partial cleanup.
      }
      cleanupSignal.throwIfAborted()
      try {
        check()
        return
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOSPC') throw error
      }
    }
    throw pressure
  }
}

async function assertSquirrelPreparationSpace(
  archive: SquirrelArchive,
  expandedBytes: number,
  allowInteraction: boolean,
  destination: string,
  signal: AbortSignal
): Promise<void> {
  const application = resolve(dirname(process.execPath), '..', '..')
  const expanded = BigInt(expandedBytes)
  const volumes = new Map<number, { path: string; bytes: bigint }>()
  const reserve = (path: string, bytes: bigint) => {
    const device = statSync(path).dev
    const previous = volumes.get(device)
    if (previous) previous.bytes += bytes
    else volumes.set(device, { path, bytes })
    return device
  }
  reserve(systemCacheDir(), BigInt(archive.size) + expanded)
  // Background preparation runs in the user domain. An interactive helper may
  // run as root, whose private support directory is owned by that helper.
  const candidateDevice = allowInteraction ? undefined : reserve(app.getPath('appData'), expanded)
  if (candidateDevice !== statSync(dirname(application)).dev)
    reserve(dirname(application), expanded)
  for (const { path, bytes } of volumes.values())
    await ensureMacUpdateSpace(destination, () => assertUpdateSpace(path, bytes), signal, {
      volume: path,
    })
}

function assertSquirrelInstallSpace(expandedBytes: number, prepared?: SquirrelNativeCapture): void {
  const application = resolve(dirname(process.execPath), '..', '..')
  const target = dirname(application)
  if (squirrelPreparedDevice(prepared) !== statSync(target).dev)
    assertUpdateSpace(target, BigInt(expandedBytes))
}

/** Mount lifetime is owned here, including failures and cancellation. The caller
 * can only operate on the exact application in this read-only source volume.
 */
async function withMountedDmg<T>(
  dmgPath: string,
  installation: InstallationProgress,
  log: LogSink,
  operation: (source: string) => Promise<T>
): Promise<T> {
  const mount = await mountDmg(dmgPath, log, installation)
  return withDmgCleanup(
    async () => {
      const source = join(mount, PRODUCT_APPLICATION)
      if (
        !lstatSync(source).isDirectory() ||
        realpathSync(source) !== join(realpathSync(mount), PRODUCT_APPLICATION)
      )
        throw new Error('DMG application must be an exact directory inside the mounted image')
      installation.signal?.throwIfAborted()
      return operation(source)
    },
    async () => {
      // Cleanup must not inherit an already-aborted operation signal.
      await runLoggedCommand(
        log,
        'detach update image',
        MACOS_HDIUTIL,
        ['detach', mount, '-force'],
        {
          timeoutMs: MACOS_MOUNT_COMMAND_TIMEOUT_MS,
        }
      )
      rmdirSync(mount)
    },
    (error) => logUpdateLine(log, `[update] secondary DMG cleanup failure: ${String(error)}\n`)
  )
}

function squirrelHandoffPath(home = desktopHome()): string {
  return squirrelHandoffRecordPath(home)
}

// The TS handoff keeps its original device IDs until replacement. Read-only polls
// can reuse the native cancellation receipt while this exact handoff still exists.
let retainedMacCancellation:
  | { path: string; snapshot: CapturedRecord['snapshot']; outcome: FinishedSquirrelRequest }
  | undefined

function forgetMacCancellation(path: string): void {
  if (retainedMacCancellation?.path === path) retainedMacCancellation = undefined
}

export interface MacStartupAdmission {
  readonly admission: SquirrelAdmission
  readonly status?: SquirrelStartupStatus
  readonly preparationFinished?: boolean
  readonly reboundPreparation?: FinishedSquirrelRequest
  readonly cause?: unknown
  readonly evidence?: {
    readonly home: string
    readonly version: string
    readonly buildNumber: string
    readonly handoff: string
    readonly record: CapturedRecord | null
    readonly launch: string | null
  }
}

const orphanedReleaseIdentities = new WeakMap<Readonly<UpdateLaunchContext>, LatestVersionMeta>()

async function confirmOrphanedRelease(
  expected: Readonly<UpdateLaunchContext>,
  current: { version: string; buildNumber: string },
  log: LogSink
): Promise<boolean> {
  if (current.buildNumber === expected.targetBuild) return true
  if (!squirrelLaunchSuperseded(current.buildNumber, expected)) return false
  let release = orphanedReleaseIdentities.get(expected)
  if (!release) {
    const config = resolveDesktopConfig(log)
    const targetArchType = archType()
    const url = packageDownloadUrl(config, expected.candidate)
    if (!targetArchType || url.protocol !== 'https:') return false
    // This reads an already published identity and does not obtain install consent.
    // Preview download selection needs initialized storage and ranks a future update.
    const raw = await getJson(url.toString(), log, undefined, 'error')
    release = parseDownloadInfo(raw, config, targetArchType, expected.candidate)
    if (release.build_number !== expected.targetBuild) return false
    orphanedReleaseIdentities.set(expected, release)
  }
  return (
    isNewerRelease({ version: release.version, buildNumber: release.build_number }, current) ===
    true
  )
}

export async function macStartupAdmission(
  home: string,
  log: LogSink,
  expected?: Readonly<UpdateLaunchContext>,
  allowAbandonment = true
): Promise<MacStartupAdmission> {
  if (process.platform !== MACOS_PLATFORM || !app.isPackaged) return { admission: 'allow' }
  try {
    const path = squirrelHandoffPath(home)
    const liveHandoff = readSquirrelHandoff(path)
    const record = liveHandoff
      ? captureRecord(path, TERMINAL_RECORD_LIMITS.handoff, [process.getuid!()])
      : null
    if (
      retainedMacCancellation &&
      (retainedMacCancellation.path !== path ||
        !record ||
        !isDeepStrictEqual(retainedMacCancellation.snapshot, record.snapshot))
    )
      retainedMacCancellation = undefined
    const retained = retainedMacCancellation
    if (
      record &&
      JSON.stringify(decodeSquirrelHandoff(record.bytes)) !== JSON.stringify(liveHandoff)
    )
      throw new Error('Mac handoff changed during startup observation')
    const admittedBytes = expected?.admittedHandoff
    if (record && admittedBytes && record.bytes.toString('base64') !== admittedBytes)
      throw new Error('Mac handoff differs from the retained admission')
    const handoff =
      liveHandoff ??
      (admittedBytes ? decodeSquirrelHandoff(Buffer.from(admittedBytes, 'base64')) : null)
    if (
      expected &&
      handoff &&
      (handoff.candidate !== expected.candidate || handoff.buildNumber !== expected.targetBuild)
    )
      throw new Error('Mac launch context does not match the pending handoff')
    const config = resolveDesktopConfig(log)
    const current = { version: app.getVersion(), buildNumber: config.buildNumber }
    const admitted = (admission: SquirrelAdmission): MacStartupAdmission => ({
      admission,
      evidence: {
        home,
        ...current,
        handoff: JSON.stringify(liveHandoff),
        record,
        launch: expected ? JSON.stringify(expected) : null,
      },
    })
    if (
      admittedBytes &&
      expected &&
      current.buildNumber !== expected.targetBuild &&
      !squirrelLaunchSuperseded(current.buildNumber, expected)
    )
      throw new Error('Mac retained handoff cannot reopen the source build')
    if (expected && !handoff) {
      const application = realpathSync(resolve(dirname(process.execPath), '..', '..'))
      const cache = systemCacheDir()
      const exactBuild = current.buildNumber === expected.targetBuild
      if (
        expected.home !== home ||
        expected.application !== application ||
        expected.bundleId !== config.bundleId ||
        expected.uid !== process.getuid!() ||
        expected.targetBuild <= expected.sourceBuild ||
        !(await confirmOrphanedRelease(expected, current, log)) ||
        !(await inspectSquirrelIdle(
          cache,
          config.bundleId,
          application,
          null,
          (target) =>
            verifySquirrelReplacement(
              target,
              config.bundleId,
              config.expectedTeamId,
              current.buildNumber
            ),
          undefined,
          {
            candidate: expected.candidate,
            observedLaunch: (source, target, alternate) => {
              const { cleanup } = repairNativePaths(
                {
                  cache,
                  bundleId: config.bundleId,
                  applicationSupport: app.getPath('appData'),
                },
                alternate
              )
              return (
                macLaunchObserver?.observedLaunch(JSON.stringify({ cleanup, source, target })) ===
                true
              )
            },
          }
        )) ||
        readSquirrelHandoff(path) !== null
      )
        throw new Error('Mac launch context without handoff has unconfirmed installation evidence')
      log('[update] resuming installed Mac launch with a retained context\n')
      return admitted(exactBuild ? 'allow' : 'superseded')
    }
    if (squirrelAdmission(current, handoff, 'unconfirmed') === 'allow') {
      if (!handoff) return admitted('allow')
      const application = realpathSync(resolve(dirname(process.execPath), '..', '..'))
      if (!expected && handoff.nativeRequest?.target.path !== application)
        throw new Error(
          'Pending Mac update belongs to another or unbound installation; independent repair is required'
        )
      if (!expected || !squirrelLaunchSuperseded(config.buildNumber, expected))
        return admitted('allow')
      if (
        !(await inspectSquirrelIdle(
          systemCacheDir(),
          config.bundleId,
          application,
          handoff,
          (application) =>
            verifySquirrelReplacement(
              application,
              config.bundleId,
              config.expectedTeamId,
              config.buildNumber
            )
        ))
      )
        throw new Error(
          'Superseded Mac launch still has native update activity or uncertain evidence'
        )
      if (JSON.stringify(readSquirrelHandoff(path)) !== JSON.stringify(liveHandoff))
        throw new Error('Mac handoff changed during superseded startup admission')
      log(`[update] startup admission=superseded candidate=${handoff!.candidate}\n`)
      return admitted('superseded')
    }
    let status = await settleSquirrelStartup(() =>
      inspectSquirrelStartup(
        handoff!,
        systemCacheDir(),
        config.bundleId,
        resolve(dirname(process.execPath), '..', '..')
      )
    )
    const recoverInstallation = status !== 'failed' && handoff?.state === 'installing'
    const recoverPreparation =
      !expected && !!handoff && (handoff.state === 'requested' || handoff.state === 'downloaded')
    let preparationFinished = false
    if (
      !expected &&
      handoff &&
      record &&
      (handoff.authorizationCancelled || handoff.previousAuthorizationCancellation)
    )
      preparationFinished = !!(await observeMacAuthorizationCancellation(handoff, log))
    let reboundPreparation: FinishedSquirrelRequest | undefined
    if (handoff && (recoverInstallation || (recoverPreparation && !preparationFinished))) {
      const cache = systemCacheDir()
      const application = realpathSync(resolve(dirname(process.execPath), '..', '..'))
      const finished = () =>
        inspectFinishedSquirrelRequest(
          cache,
          config.bundleId,
          application,
          handoff,
          'failure',
          (line) => logUpdateLine(log, line)
        )
      const confirmed = (outcome: FinishedSquirrelRequest | null, rebound = false): boolean => {
        if (!outcome) return false
        if (recoverPreparation && !rebound && outcome.recheck()) return true
        const qualification = qualifyMacRetry(outcome.request, outcome.recheck, log)
        if (!qualification) return false
        qualification.close()
        return true
      }
      let terminal = confirmed(await finished())
      if (
        !terminal &&
        record &&
        retained &&
        retained === retainedMacCancellation &&
        sameRecord(path, record, TERMINAL_RECORD_LIMITS.handoff, [process.getuid!()]) &&
        retained.outcome.recheck()
      ) {
        terminal = confirmed(retained.outcome, true)
        if (terminal) reboundPreparation = retained.outcome
      }
      if (!terminal && allowAbandonment && record) {
        const abandoned = await abandonMacPreparation(path, record, handoff, application, log)
        terminal = !!abandoned && confirmed(abandoned.outcome, abandoned.rebound)
        if (terminal && abandoned?.rebound) reboundPreparation = abandoned.outcome
      }
      if (terminal && recoverInstallation) status = 'failed'
      preparationFinished = recoverPreparation && terminal
    }
    const admission = squirrelAdmission(current, handoff, status)
    if (JSON.stringify(readSquirrelHandoff(path)) !== JSON.stringify(liveHandoff))
      throw new Error('Mac handoff changed during startup admission')
    if (reboundPreparation && record) {
      if (!sameRecord(path, record, TERMINAL_RECORD_LIMITS.handoff, [process.getuid!()]))
        throw new Error('Mac handoff replaced during cancellation admission')
      retainedMacCancellation = { path, snapshot: record.snapshot, outcome: reboundPreparation }
    }
    log(
      `[update] startup admission=${admission} status=${status} candidate=${handoff!.candidate}\n`
    )
    return { ...admitted(admission), status, preparationFinished, reboundPreparation }
  } catch (error) {
    log(`[update] startup admission=exit evidence unavailable: ${String(error)}\n`)
    return { admission: 'exit', status: 'unconfirmed', cause: error }
  }
}

function readAdmittedMacHandoff(
  log: LogSink,
  startup?: MacStartupAdmission
): SquirrelHandoff | null {
  if (process.platform !== MACOS_PLATFORM || !app.isPackaged) return null
  const handoff = readSquirrelHandoff(squirrelHandoffPath())
  const evidence = startup?.evidence
  if (
    !evidence ||
    !['allow', 'failed', 'superseded'].includes(startup?.admission ?? '') ||
    evidence.home !== desktopHome() ||
    evidence.version !== app.getVersion() ||
    evidence.buildNumber !== resolveDesktopConfig(log).buildNumber ||
    evidence.handoff !== JSON.stringify(handoff)
  )
    throw new Error('Mac startup admission evidence changed or is unavailable')
  return handoff
}

export async function completeMacStartupAdmission(
  log: LogSink,
  startup?: MacStartupAdmission,
  launch?: ObservedUpdateLaunch | null
): Promise<void> {
  let handoff = readAdmittedMacHandoff(log, startup)
  if (startup?.admission === 'superseded' || (!handoff && launch)) {
    const refreshed = await macStartupAdmission(desktopHome(), log, launch?.context)
    if (
      refreshed.admission !== startup?.admission ||
      refreshed.evidence?.handoff !== startup?.evidence?.handoff
    )
      throw new Error('Mac installed update recovery evidence changed or is unavailable')
  }
  if (handoff?.state === 'installing' && startup?.admission === 'failed') {
    const refreshed = await macStartupAdmission(desktopHome(), log)
    if (refreshed.admission !== 'failed')
      throw new Error('Mac native restoration evidence changed or is unavailable')
  }
  if (
    startup?.evidence &&
    startup.evidence.launch !== (launch ? JSON.stringify(launch.context) : null)
  )
    throw new Error('Mac startup launch context differs from admission')
  launch?.verify()
  handoff = readAdmittedMacHandoff(log, startup)
  if (!handoff || startup?.admission === 'failed') return
  const record = startup?.evidence?.record
  if (!record) throw new Error('Mac startup handoff file identity is unavailable')
  const path = squirrelHandoffPath()
  const maintenance = desktopDirectoryMaintenance(dirname(path))
  try {
    if (launch && !sameRecord(path, record, TERMINAL_RECORD_LIMITS.handoff, [process.getuid!()]))
      throw new Error('Mac startup handoff file identity changed')
    // Persist the verified handoff before retiring it. Backend and renderer can
    // fail before readiness acknowledges the launch context.
    launch?.retainAdmittedHandoff(record.bytes)
    forgetMacCancellation(path)
    maintenance.consume(basename(path), record.bytes, record.snapshot.device, record.snapshot.inode)
  } finally {
    maintenance.close()
  }
  logUpdateEvent(log, {
    phase: 'macos-install',
    event:
      startup?.admission === 'superseded'
        ? 'superseded-build-observed'
        : 'installed-build-observed',
    updateId: handoff.candidate,
    toVersion: handoff.version,
    result: 'success',
  })
}

export function macHandoffCommitted(): boolean {
  return process.platform === MACOS_PLATFORM && !!squirrel?.committed
}

export function macPreparationRecoveryPending(): boolean {
  return process.platform === MACOS_PLATFORM && squirrel?.failedPreparation === true
}

interface MacPreparationHandoff extends PreparationPublication {
  readonly startup?: MacStartupAdmission
  readonly verification?: ReadyState
  readonly authorizationRetry?: ReadyState
}

export function macSourceVerificationPending(
  candidate: LatestVersionMeta,
  requested?: SquirrelHandoff | null
): boolean {
  const receipt = macPrepared?.receipt
  return (
    !!receipt &&
    receipt.matches(candidate, receipt.archive) &&
    !!squirrel?.canRetrySourceVerification(
      receipt.archive,
      { candidate: candidate.id, version: candidate.version, buildNumber: candidate.build_number },
      requested
    )
  )
}

export function canResumeMacSourceInBackground(candidate: LatestVersionMeta): boolean | undefined {
  if (!macSourceVerificationPending(candidate)) return false
  const writable = macInstallationWritability()
  return writable === 'read-only' ? false : writable
}

export function observeMacSourceVerification(
  candidate: LatestVersionMeta,
  log: LogSink
): ReadyState | 'probe-unavailable' | 'ineligible' | null {
  if (!macSourceVerificationPending(candidate)) return null
  // Only these reads precede rebinding the original request. Publication and unlock failures stay terminal.
  try {
    if (!macSourceVerificationPending(candidate, readSquirrelHandoff(squirrelHandoffPath())))
      return null
    const staged = readStagedRecord(true)
    if (!staged || !macArchiveReady(staged, candidate)) return null
    return updateCandidateEligible(candidate, log, 'observe') ? staged : 'ineligible'
  } catch (error) {
    log(`[update] macOS source verification handoff unavailable: ${String(error)}\n`)
    return retryableSquirrelCopyObservation(error) ? 'probe-unavailable' : null
  }
}

/** Inspect the actual installation before staging can replace the selected payload. */
export async function inspectMacPreparationHandoff(
  log: LogSink,
  mode: 'prepare' | 'observe' | 'preserve' | 'verify',
  candidate?: LatestVersionMeta
): Promise<MacPreparationHandoff | MacPreparationBlock | 'probe-unavailable' | 'read-only'> {
  const home = desktopHome()
  const path = squirrelHandoffPath(home)
  if (mode === 'prepare' && candidate && squirrel?.authorizationCancelled) {
    try {
      const staged = readReadyState('handoff')
      if (
        staged?.archive &&
        macArchiveReady(staged, candidate) &&
        squirrel.canRetryAuthorization(staged.archive, {
          candidate: candidate.id,
          version: candidate.version,
          buildNumber: candidate.build_number,
        })
      )
        return { authorizationRetry: staged, publish: () => false }
      return null
    } catch (error) {
      if (error instanceof SquirrelPreparationProbeRetry || retryableSquirrelObservation(error))
        return 'probe-unavailable'
      throw error
    }
  }
  if (candidate && macHandoffCommitted() && macSourceVerificationPending(candidate)) {
    const verification = observeMacSourceVerification(candidate, log)
    // A withdrawn request can only be checked again. It may resume after a fresh admission.
    if (verification === 'ineligible') return 'probe-unavailable'
    if (!verification || verification === 'probe-unavailable') return verification
    return { verification, publish: () => false }
  }
  if (mode === 'verify') return null
  let end: ReturnType<typeof beginUpdateStep> | undefined
  let result = 'failed'
  let reason: string | undefined
  let errorCode: string | undefined
  try {
    const prior = readSquirrelHandoff(path)
    if (prior && (mode === 'prepare' || mode === 'preserve' || mode === 'observe'))
      end = beginUpdateStep(
        log,
        {
          phase: 'recovery',
          step: 'check-previous-handoff',
          updateId: prior.candidate,
          requestId: prior.binding?.requestId,
          stage: prior.state,
          previousBuild: prior.buildNumber,
          requestedBuild: candidate?.build_number,
        },
        mode === 'observe'
      )
    if (!prior) forgetMacCancellation(path)
    if (squirrel?.installationRequested) {
      result = 'pending'
      reason = 'installation-requested'
      return 'pending'
    }
    if (macHandoffCommitted() || (prior && mode === 'preserve')) {
      result = 'pending'
      reason = 'handoff-in-use'
      return null
    }
    const readOnly = macInstallationWritability() === 'read-only'
    const startup = prior
      ? await macStartupAdmission(home, log, undefined, mode === 'prepare' && !readOnly)
      : undefined
    const record = startup?.evidence?.record
    if (startup?.status === 'installing' || startup?.status === 'restoring') {
      result = 'pending'
      reason = startup.status
      return 'pending'
    }
    if (readOnly) {
      reason = 'read-only-volume'
      return 'read-only'
    }
    if (
      prior &&
      (startup?.admission !== 'failed' ||
        !record ||
        startup.evidence?.handoff !== JSON.stringify(prior))
    ) {
      reason =
        startup?.admission !== 'failed'
          ? 'previous-admission-unconfirmed'
          : !record
            ? 'previous-record-missing'
            : 'previous-record-changed'
      return null
    }
    // Admission has already attempted any eligible abandonment. Publication only observes.
    const qualify = record
      ? await macHandoffReplacement(
          record,
          log,
          false,
          startup?.reboundPreparation,
          (value, code) => {
            reason = value
            errorCode = code
          }
        )
      : undefined
    const unchanged = (): boolean => {
      try {
        return (
          home === desktopHome() &&
          !macHandoffCommitted() &&
          (record
            ? sameRecord(path, record, TERMINAL_RECORD_LIMITS.handoff, [process.getuid!()])
            : readSquirrelHandoff(path) === null)
        )
      } catch {
        return false
      }
    }
    const publish = (operation: () => void): boolean => {
      let published = false
      mutateMacRecord(path)(() => {
        if (!unchanged()) return
        const claim = qualify?.()
        if (record && !claim) return
        try {
          operation()
          published = true
        } finally {
          claim?.qualification?.close()
        }
      })
      return published
    }
    const snapshotChanged = !!record && !unchanged()
    const observation = record && !snapshotChanged ? qualify?.() : undefined
    observation?.qualification?.close()
    if (record && (!observation || !unchanged())) {
      if (prior?.nativeRequest && sameSquirrelBinding(prior.binding, prior.nativeRequest.binding)) {
        const status = await inspectSquirrelStartup(
          prior,
          systemCacheDir(),
          resolveDesktopConfig(log).bundleId,
          realpathSync(resolve(dirname(process.execPath), '..', '..')),
          true
        )
        if ((status === 'installing' || status === 'restoring') && unchanged()) {
          result = 'pending'
          reason = status
          return 'pending'
        }
      }
      reason =
        snapshotChanged || observation || !unchanged()
          ? 'handoff-changed'
          : (reason ?? 'replacement-unconfirmed')
      const block = macPreparationBlock(reason)
      if (block === 'pending') result = 'pending'
      recordRecoveryObservation(log, {
        phase: 'preparation',
        event: 'retained-handoff',
        result: result === 'pending' ? 'pending' : 'unconfirmed',
        reason,
        errorCode,
        requestId: prior?.binding?.requestId,
        updateId: prior?.candidate,
        stage: prior?.state,
        toVersion: prior?.buildNumber,
        previousBuild: prior?.buildNumber,
        requestedBuild: candidate?.build_number,
      })
      return block
    }
    if (mode === 'observe') lastRecoveryObservations.delete('retained-handoff')
    reason = undefined
    result = 'ok'
    return { startup, publish }
  } catch (error) {
    reason = 'inspection-error'
    log(`[update] macOS preparation handoff unavailable: ${String(error)}\n`)
    return null
  } finally {
    end?.(result, reason, { errorCode })
  }
}

// A remount can change device numbers while preserving both directory identities.
function sameDirectoryAcrossMounts(
  before: SquirrelNativeCapture,
  after: SquirrelNativeCapture
): boolean {
  return (
    before.path === after.path &&
    before.parent.ino === after.parent.ino &&
    before.parent.uid === after.parent.uid &&
    before.item.ino === after.item.ino &&
    before.item.uid === after.item.uid
  )
}

async function observeMacAuthorizationCancellation(
  handoff: SquirrelHandoff,
  log: LogSink,
  allowCurrentPublisher = false
): Promise<(() => boolean) | null> {
  const publisher = handoff.sourcePid
  if (!publisher || handoff.nativeRequest || !['requested', 'failed'].includes(handoff.state))
    return null
  const publisherReleased = () =>
    (allowCurrentPublisher && publisher === process.pid) || squirrelPublisherExited(publisher)
  if (!publisherReleased()) return null
  const cancellation =
    squirrelCancelledAuthorization(handoff) ?? handoff.previousAuthorizationCancellation
  if (!cancellation) return null
  const { bundleId } = resolveDesktopConfig(log)
  const cache = systemCacheDir()
  const application = realpathSync(resolve(dirname(process.execPath), '..', '..'))
  const recheck = await inspectSquirrelAuthorizationCancellation(
    cache,
    bundleId,
    application,
    cancellation,
    (state) =>
      macLaunchObserver?.preparationJobAbsent?.(JSON.stringify({ bundle: bundleId, state })) ===
      true,
    { alternate: handoff.alternate, allowCurrentPublisher }
  )
  return recheck ? () => publisherReleased() && recheck() : null
}

/** Native evidence is observed before the lock and rechecked inside every publication. */
async function macHandoffReplacement(
  record: CapturedRecord,
  log: LogSink,
  allowAbandonment: boolean,
  reboundPreparation?: FinishedSquirrelRequest,
  report?: (reason: string, code?: string) => void
): Promise<
  () => { replacement: true | SquirrelNativeRequest; qualification?: Qualification } | undefined
> {
  const prior = decodeSquirrelHandoff(record.bytes)
  if (prior.authorizationCancelled || prior.previousAuthorizationCancellation) {
    const recheck = await observeMacAuthorizationCancellation(prior, log, true)
    if (recheck)
      return () => (recheck() ? { replacement: prior.previousFailure ?? true } : undefined)
  }
  const cache = systemCacheDir()
  const bundle = resolveDesktopConfig(log).bundleId
  const application = realpathSync(resolve(dirname(process.execPath), '..', '..'))
  const publisherAbsent = () => app.hasSingleInstanceLock() && inspectLegacySquirrelPublisher()
  const neverPublished = () =>
    (!prior.previousFailure && abandonedSquirrelRequest(prior, publisherAbsent)) ||
    (prior.state === 'failed' &&
      !prior.nativeRequest &&
      !prior.previousFailure &&
      validSquirrelBinding(prior.binding) &&
      (prior.sourcePid ? squirrelPublisherExited(prior.sourcePid) : publisherAbsent()))
  if (
    neverPublished() &&
    squirrelNativeRequestAbsent(cache, bundle, prior.alternate) &&
    (await inspectSquirrelIdle(cache, bundle, application, prior))
  ) {
    return () =>
      neverPublished() && squirrelNativeRequestAbsent(cache, bundle, prior.alternate)
        ? { replacement: true }
        : undefined
  }
  const cancelled = ['requested', 'downloaded'].includes(prior.state)
    ? await inspectFinishedSquirrelRequest(cache, bundle, application, prior)
    : null
  if (cancelled?.recheck())
    return () => (cancelled.recheck() ? { replacement: cancelled.request } : undefined)
  let terminal = await inspectFinishedSquirrelRequest(
    cache,
    bundle,
    application,
    prior,
    'failure',
    (line) => logUpdateLine(log, line),
    report
  )
  if (
    !terminal &&
    reboundPreparation &&
    prior.sourcePid &&
    (prior.state === 'downloaded' || (prior.state === 'installing' && prior.nativeRequest))
  ) {
    const { request } = reboundPreparation
    const retained = retainedMacCancellation
    if (
      retained?.outcome === reboundPreparation &&
      retained.path === squirrelHandoffPath() &&
      isDeepStrictEqual(retained.snapshot, record.snapshot) &&
      squirrelPublisherExited(prior.sourcePid) &&
      request.binding?.candidate === prior.candidate &&
      sameSquirrelBinding(prior.binding, request.binding) &&
      request.target.path === application &&
      dirname(dirname(request.source.path)) ===
        join(cache, squirrelJobLabel(bundle, prior.alternate)) &&
      (!prior.nativeRequest ||
        (sameDirectoryAcrossMounts(prior.nativeRequest.source, request.source) &&
          sameDirectoryAcrossMounts(prior.nativeRequest.target, request.target))) &&
      reboundPreparation.recheck()
    )
      terminal = reboundPreparation
  }
  if (!terminal && allowAbandonment) {
    const abandoned = await abandonMacPreparation(
      squirrelHandoffPath(),
      record,
      prior,
      application,
      log
    )
    terminal = abandoned?.outcome ?? null
  }
  return () => {
    if (!terminal) return undefined
    if (terminal.ownerReleased?.(macLaunchObserver?.rootFailureReceipt))
      return { replacement: terminal.request }
    const qualification = qualifyMacRetry(terminal.request, terminal.recheck, log, report)
    return qualification ? { replacement: terminal.request, qualification } : undefined
  }
}

export function macInstallationRequested(): boolean {
  return process.platform === MACOS_PLATFORM && squirrel?.installationRequested === true
}

export async function recoverMacPreparation(
  log: LogSink,
  observing = false,
  requestedBuild?: string
): Promise<MacStartupAdmission | MacPreparationBlock> {
  const installation = squirrel
  if (!macPreparationRecoveryPending() || !installation) return null
  const home = desktopHome()
  const scope = {
    phase: 'recovery',
    requestedBuild,
    requestId: installation.requestBinding?.requestId,
    updateId: installation.requestBinding?.candidate,
  }
  let endStep = beginUpdateStep(log, { ...scope, step: 'read-failed-handoff' }, observing)
  let stage: string | undefined
  try {
    const startup = await macStartupAdmission(home, log)
    const record = startup.evidence?.record
    if (startup.admission !== 'failed' || !record) {
      endStep('failed', !record ? 'missing-handoff-record' : 'admission-unconfirmed')
      return null
    }
    const handoff = decodeSquirrelHandoff(record.bytes)
    if (handoff.state !== 'failed' || handoff.sourcePid !== process.pid) {
      endStep(
        'failed',
        handoff.state !== 'failed' ? 'handoff-state-changed' : 'different-publisher'
      )
      return null
    }
    endStep('ok')
    const fields = {
      phase: 'recovery',
      requestedBuild,
      previousBuild: handoff.buildNumber,
      updateId: handoff.candidate,
      requestId: handoff.binding?.requestId,
    }
    endStep = beginUpdateStep(log, { ...fields, step: 'check-native-outcome' }, observing)
    let nativeReason: string | undefined
    const cancelled = handoff.previousAuthorizationCancellation
      ? await observeMacAuthorizationCancellation(handoff, log, true)
      : null
    const outcome = cancelled
      ? null
      : await inspectFinishedSquirrelRequest(
          systemCacheDir(),
          resolveDesktopConfig(log).bundleId,
          realpathSync(resolve(dirname(process.execPath), '..', '..')),
          handoff,
          'failure',
          (line) => logUpdateLine(log, line),
          (value) => {
            nativeReason = value
          }
        )
    if (
      !cancelled &&
      (!outcome || !sameSquirrelBinding(handoff.binding, outcome.request.binding))
    ) {
      const reason = outcome
        ? 'request-binding-changed'
        : (nativeReason ?? 'native-outcome-unconfirmed')
      const block = macPreparationBlock(reason)
      endStep(block === 'pending' ? 'pending' : 'failed', reason)
      return block
    }
    endStep(
      'ok',
      cancelled ? 'authorization-cancellation-confirmed' : 'native-terminal-state-confirmed'
    )
    endStep = beginUpdateStep(log, { ...fields, step: 'release-failed-handoff' }, observing)
    const path = squirrelHandoffPath(home)
    stage = 'open-handoff-directory'
    const writer = desktopDirectoryWriter(dirname(path))
    let qualified = false
    let reason = 'handoff-changed'
    let errorCode: string | undefined
    try {
      stage = 'acquire-handoff-lock'
      writer.withRecordLock(SQUIRREL_HANDOFF_LOCK, () => {
        stage = 'check-handoff-owner'
        if (installation !== squirrel) {
          reason = 'installation-changed'
          return
        }
        if (home !== desktopHome()) {
          reason = 'desktop-home-changed'
          return
        }
        if (!sameRecord(path, record, TERMINAL_RECORD_LIMITS.handoff, [process.getuid!()])) return
        if (cancelled) {
          stage = 'recheck-authorization-cancellation'
          qualified = cancelled()
          reason = qualified
            ? 'authorization-cancellation-confirmed'
            : 'authorization-cancellation-changed'
          return
        }
        if (!outcome) return
        stage = 'check-owner-release'
        if (outcome.ownerReleased?.(macLaunchObserver?.rootFailureReceipt)) {
          qualified = true
          reason = 'owner-release-confirmed'
          return
        }
        stage = 'check-native-retry-proof'
        const qualification = qualifyMacRetry(
          outcome.request,
          outcome.recheck,
          log,
          (detail, code) => {
            reason = detail
            errorCode = code
          }
        )
        if (!qualification) return
        stage = 'release-native-qualification'
        qualification.close()
        reason = 'native-retry-proof-confirmed'
        qualified = true
      })
    } finally {
      writer.close()
    }
    if (qualified) stage = 'release-failed-preparation'
    if (!qualified || !installation.releaseFailedPreparation(handoff)) {
      endStep('failed', qualified ? 'installation-changed' : reason, { stage, errorCode })
      return qualified ? null : macPreparationBlock(reason)
    }
    forgetMacCancellation(path)
    squirrel = null
    logUpdateLine(log, '[update] terminal native preparation recovered in this session\n')
    endStep('ok', reason, { stage })
    return startup
  } catch (error) {
    endStep('failed', 'inspection-error', { stage })
    throw error
  }
}

export function macHandoffReady(): boolean {
  return process.platform === MACOS_PLATFORM && !!squirrel?.ready
}

export function onActiveMacUpdateFailure(listener: () => void): void {
  activeMacFailure = listener
}

/** A temporary observation failure leaves the downloaded owner unconfirmed. */
export function observeRetainedMacPreparation(
  expected?: LatestVersionMeta
): ReadyState | null | undefined {
  if (!macHandoffReady()) return null
  try {
    const staged = readStagedRecord(true)
    if (!staged || !macArchiveReady(staged, expected ?? staged.meta)) return null
    const proof = macNativePreparationProof(staged)
    if (proof === undefined) return undefined
    return proof ? staged : null
  } catch (error) {
    return retryableSquirrelObservation(error) ? undefined : null
  }
}

/** Prove ownership of a prepared request independently of its current online eligibility. */
export function readRetainedMacPreparation(expected?: LatestVersionMeta): ReadyState | null {
  return observeRetainedMacPreparation(expected) ?? null
}

/** An online admission cannot override the preview scope selected for this installation. */
export function updateCandidateEligible(
  candidate: LatestVersionMeta,
  log: LogSink,
  mode: 'reconcile' | 'observe' = 'reconcile'
): boolean {
  if (!previewCandidateAllowed(candidate, log)) return false
  if (mode === 'reconcile') return !isUpdateRejected(candidate)
  // Guards under the handoff lock may observe legacy and pending denials, but cannot
  // acquire their writer to migrate them. Final installation takes the rejection lock first.
  const path = rejectedUpdatePath()
  if (unpublishedRejections.has(path, candidate)) return false
  const { state } = rejections.load(path, readRecord)
  return rejections.rejectedRevision(state, candidate) === undefined
}

export function canPrepareMacSuccessor(): boolean | undefined {
  if (
    macLaunchObserver?.supportsInstallAdmission?.() !== true ||
    !macLaunchObserver.prepareSuccessor
  )
    return false
  const owner = observeRetainedMacPreparation()
  if (owner === undefined) return undefined
  return owner !== null
}

/** Keep the currently installable request selected until the successor has its own native receipt. */
export async function prepareMacSuccessor(
  candidate: LatestVersionMeta,
  onProgress: (progress: UpdateProgress) => void,
  log: LogSink,
  signal: AbortSignal,
  canPromote: () => boolean,
  manual = false
): Promise<StartUpdateResult> {
  const active = squirrel
  const retained = readRetainedMacPreparation()
  if (successorPreparing || !active || !retained || !macLaunchObserver?.prepareSuccessor)
    return { ok: false, errorFallback: 'preparation_failed' }

  if (macLaunchObserver.supportsInstallAdmission?.() !== true) {
    logUpdateLine(
      log,
      '[update] macOS native installation admission unavailable for the successor slot\n'
    )
    return { ok: false, errorFallback: 'preparation_failed' }
  }

  // Retry an inconclusive filesystem observation once. A confirmed denial still selects the interactive path.
  const writable = macInstallationWritability() ?? macInstallationWritability()
  if (writable === 'read-only') return { ok: false, errorFallback: 'preparation_read_only_volume' }
  if (writable === undefined) {
    logUpdateLine(log, '[update] macOS successor installation writability is unavailable\n')
    return { ok: false, errorFallback: 'preparation_failed' }
  }
  const interactive = !writable
  const nextRelease = { version: candidate.version, buildNumber: candidate.build_number }
  const newer =
    isNewerRelease(
      { version: retained.meta.version, buildNumber: retained.meta.build_number },
      nextRelease
    ) === true
  const canReplace = () => {
    if (!updateCandidateEligible(candidate, log, 'observe')) return false
    if (!interactive && newer) return true
    if (updateCandidateEligible(retained.meta, log, 'observe')) return false
    if (
      interactive &&
      !(
        manual &&
        macLaunchObserver.prepareInteractiveSuccessor &&
        macLaunchObserver.privilegedPreparation &&
        previewCandidateValidated(candidate, log)
      )
    )
      return false
    // Re-admitting the old artifact online does not put it back inside a newly selected line.
    return (
      newer ||
      (stagedInstallerPath(candidate) !== retained.path &&
        isNewerRelease(
          { version: app.getVersion(), buildNumber: resolveDesktopConfig(log).buildNumber },
          nextRelease
        ) === true)
    )
  }
  if (!canReplace()) return { ok: false, errorFallback: 'preparation_failed' }
  const canonical = squirrelHandoffPath()
  const previous = readSquirrelHandoff(canonical)
  if (!previous || previous.state !== 'downloaded' || previous.candidate !== retained.meta.id)
    return { ok: false, errorFallback: 'preparation_failed' }
  const alternate = !previous.alternate
  const checkSelection = () => {
    signal.throwIfAborted()
    if (
      !canPromote() ||
      !canReplace() ||
      squirrel !== active ||
      canonical !== squirrelHandoffPath() ||
      !readRetainedMacPreparation(retained.meta)
    )
      throw new Error('Active macOS installation changed during successor preparation')
  }
  successorPreparing = true
  const port = new SuccessorUpdater(macLaunchObserver, alternate, interactive)
  let discardStaged: (() => void) | undefined
  let readyWriteAttempted = false
  let portReleaseFailed = false
  let pending: SquirrelInstallation | undefined
  let progress: InstallationProgress | undefined
  let promoted = false
  const disposePort = (updater?: SuccessorUpdater) => {
    try {
      updater?.dispose()
    } catch (error) {
      if (updater === port) portReleaseFailed = true
      logUpdateLine(log, `[update] successor handle disposal failed: ${String(error)}\n`)
    }
  }
  const cancel = () => {
    disposePort(port)
    pending?.detach()
  }
  try {
    checkSelection()
    const staged = await stageUpdate(candidate, onProgress, log, signal, retained)
    if (!staged.ok) return { ok: false, error: staged.error, errorFallback: staged.errorFallback }
    const { ready, prepared } = staged
    const workspace = prepared?.workspace
    if (workspace && ready.archive) {
      const remainingFiles = captureSuccessorFiles(ready.path, workspace, ready.archive.path)
      discardStaged = () => {
        mutateMacRecord(canonical)(() => {
          const present = remainingFiles()
          if (present)
            discardUnselectedSuccessor(
              canonical,
              previous,
              ready,
              workspace,
              present,
              readyWriteAttempted,
              log
            )
        })
      }
    }
    checkSelection()
    if (!workspace || !ready.archive || !prepared?.receipt.matches(candidate, ready.archive))
      throw new Error('Successor archive not ready')
    progress = new InstallationProgress(
      (value) => onProgress({ ...value, phase: 'preparing' }),
      signal,
      (event) =>
        logUpdateEvent(log, { ...event, attemptId: event.updateId, updateId: candidate.id })
    )
    const archive = await revalidateMacArchive(prepared, ready, progress, log, signal)
    checkSelection()
    await assertSquirrelPreparationSpace(
      archive,
      prepared.receipt.expandedBytes,
      interactive,
      ready.path,
      signal
    )
    checkSelection()
    const standby = newMacInstallation(
      port,
      join(workspace, SUCCESSOR_HANDOFF_FILE),
      candidate,
      log,
      true
    )
    pending = standby
    signal.addEventListener('abort', cancel, { once: true })
    const identity: SquirrelHandoff = {
      candidate: candidate.id,
      buildNumber: candidate.build_number,
      version: candidate.version,
      state: 'requested',
      at: Date.now(),
      ...(alternate ? { alternate: true } : {}),
    }
    const authorize = async () => {
      const grant = await retryUpdate(() => authorizeActivation(candidate, log, signal), signal)
      return () => {
        checkSelection()
        grant()
      }
    }
    const verifySource = macZipSourceVerifier(candidate, progress, log)
    await retryUpdate(
      () => {
        checkSelection()
        return standby.prepare(archive, identity, authorize, interactive, undefined, verifySource)
      },
      signal,
      undefined,
      (error) => error instanceof SquirrelPreparationProbeRetry
    )
    // Recheck and promote the same standby. A temporary loss of witness connectivity
    // must not dispose the prepared slot or issue another native request.
    const result = await retryUpdate(
      async () => {
        checkSelection()
        const proof = standby.preparationProof(archive, identity)
        if (proof === undefined)
          throw new SquirrelPreparationProbeRetry('Successor preparation probe unavailable')
        if (interactive && proof === false)
          throw new SquirrelPreparationChanged('Privileged successor preparation changed')
        if ((!interactive && !standby.preparedCandidate()) || proof !== true)
          throw new Error('Successor native readiness was revoked')
        // A crash before the handoff CAS still selects the previous ready file. After it,
        // startup resolves both the native state and the staged payload from the new slot.
        standby.promoteTo(
          canonical,
          mutateMacRecord(canonical),
          previous,
          () => {
            checkSelection()
            readyWriteAttempted = true
            writeReadyState(ready, alternate)
          },
          () => captureRecord(canonical, TERMINAL_RECORD_LIMITS.handoff, [process.getuid!()]).bytes
        )
        const oldPort = activeSuccessorUpdater
        squirrel = standby
        macPrepared = prepared
        activeReadyAlternate = alternate
        activeSuccessorUpdater = port
        promoted = true
        active.detach()
        disposePort(oldPort)
        logUpdateEvent(log, {
          phase: 'macos-install',
          event: 'successor-selected',
          updateId: candidate.id,
          result: 'ok',
        })
        return { ok: true, mode: 'auto' } as const
      },
      signal,
      undefined,
      (error) => error instanceof SquirrelPreparationProbeRetry
    )
    progress.finish('handoff')
    return result
  } catch (error) {
    progress?.finish(signal.aborted ? 'cancelled' : 'failed')
    logUpdateLine(log, `[update] successor preparation failed: ${String(error)}\n`)
    if (error instanceof SquirrelPreparationChanged)
      return { ok: false, errorFallback: 'preparation_restart_required' }
    if (error instanceof ActivationCandidateChanged)
      return await revokeMacCandidate(candidate, log, error)
    if (signal.aborted) return { ok: false, cancelled: true }
    if (error instanceof SquirrelSourceVerificationRetry)
      return { ok: false, errorFallback: 'install_notarization_indeterminate' }
    if (error instanceof UpdateVerifyError)
      return { ok: false, errorFallback: updateInstallFallback(error) }
    if (error instanceof UpdateArchiveLimitError)
      return { ok: false, errorFallback: 'install_archive_limit' }
    return { ok: false, errorFallback: 'preparation_failed' }
  } finally {
    signal.removeEventListener('abort', cancel)
    if (!promoted) {
      cancel()
      if (!portReleaseFailed) {
        try {
          discardStaged?.()
        } catch (error) {
          logUpdateLine(log, `[update] successor cleanup deferred: ${String(error)}\n`)
        }
      }
    }
    progress?.dispose()
    successorPreparing = false
  }
}

function captureSuccessorFiles(installer: string, workspace: string, archive: string) {
  const identity = (path: string, allowMissing: boolean) => {
    const directory = path === workspace
    const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false })
    if (!stat && allowMissing && !directory) return undefined
    if (!stat || (directory ? !stat.isDirectory() : !stat.isFile()))
      throw new Error('Unexpected successor artifact type')
    // Creating the handoff sidecar changes directory timestamps.
    return `${stat.dev}:${stat.ino}:${directory ? stat.birthtimeNs : stat.ctimeNs}`
  }
  const captured = new Map(
    [...new Set([workspace, installer, archive])].map((path) => [path, identity(path, false)])
  )
  return () => {
    const present = new Set<string>()
    for (const [path, expected] of captured) {
      const current = identity(path, true)
      if (current === undefined) continue
      if (current !== expected) return undefined
      present.add(path)
    }
    return present
  }
}

function discardUnselectedSuccessor(
  canonical: string,
  previous: SquirrelHandoff,
  ready: ReadyState,
  workspace: string,
  present: ReadonlySet<string>,
  readyWriteAttempted: boolean,
  log: LogSink
): void {
  // A promotion write may have reached disk even if its acknowledgement failed.
  // Re-read the selection under its publication lock before retiring any files.
  const selected = readSquirrelHandoff(canonical)
  if (
    !selected ||
    canonical !== squirrelHandoffPath() ||
    selected.alternate !== previous.alternate ||
    selected.candidate !== previous.candidate ||
    selected.binding?.requestId !== previous.binding?.requestId ||
    selected.sourcePid !== process.pid ||
    previous.sourcePid !== process.pid ||
    ready.path !== stagedInstallerPath(ready.meta) ||
    workspace !== preparedApplicationDirectory(ready.meta) ||
    ready.archive?.path !==
      (ready.meta.artifact_kind === MACOS_UPDATE_ZIP
        ? ready.path
        : join(workspace, 'application.zip'))
  )
    return
  const sidecar = join(workspace, SUCCESSOR_HANDOFF_FILE)
  const lock = join(workspace, SQUIRREL_HANDOFF_LOCK)
  const owner = readSquirrelHandoff(sidecar)
  if (owner && (owner.sourcePid !== process.pid || owner.candidate !== ready.meta.id)) return
  if (!owner && existsSync(lock)) return
  const expected = Buffer.from(`${JSON.stringify(ready)}\n`)
  for (const standby of [false, true]) {
    const path = readyStatePath(standby ? !previous.alternate : !!previous.alternate)
    try {
      const stored = readRecord(path, Math.max(expected.length, READY_STATE_LIMIT))
      if (standby && readyWriteAttempted && stored.equals(expected)) rmSync(path)
      else {
        const other: ReadyState = JSON.parse(stored.toString('utf8'))
        if (
          (!standby && other.meta?.id !== selected.candidate) ||
          typeof other.path !== 'string' ||
          typeof other.archive?.path !== 'string' ||
          other.path === ready.path ||
          other.archive.path === ready.archive.path
        )
          return
      }
    } catch (error) {
      if (!standby || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  if (present.has(ready.path)) removeStaleInstaller(ready.path, log)
  if (ready.archive.path !== ready.path && present.has(ready.archive.path))
    rmSync(ready.archive.path, { force: true })
  // Native preparation uses a separate record lock in this workspace. Its
  // control files follow normal cache retirement; only remove an empty root.
  if (!owner) rmdirSync(workspace)
}

/** Only selects a startup notice. The consumed handoff still forbids backend startup. */
export async function macStartupStatus(log: LogSink): Promise<SquirrelStartupStatus> {
  try {
    const handoff = readSquirrelHandoff(squirrelHandoffPath())
    if (!handoff) return 'unconfirmed'
    const status = await inspectSquirrelStartup(
      handoff,
      systemCacheDir(),
      resolveDesktopConfig(log).bundleId,
      resolve(dirname(process.execPath), '..', '..')
    )
    logUpdateEvent(log, {
      phase: 'macos-install',
      event: `startup-${status}`,
      updateId: handoff.candidate,
    })
    return status
  } catch {
    return 'unconfirmed'
  }
}

export async function syncMacUpdateDiagnostics(log: LogSink): Promise<void> {
  if (process.platform !== MACOS_PLATFORM) return
  const config = resolveDesktopConfig(log)
  try {
    for (const item of await shipItDiagnostics(systemCacheDir(), config.bundleId)) {
      const detail = 'error' in item ? `Unable to read ShipIt logs: ${item.error}` : item.text
      persistUpdateLog(`[update] ShipIt ${item.name}\n${detail}\n`)
    }
    await updateLog?.flush()
  } catch (error) {
    logUpdateLine(log, `[update] ShipIt diagnostics unavailable: ${String(error)}\n`)
  }
}

let macCleanupStarted = false
export function startMacDeferredCleanup(log: LogSink): void {
  if (macCleanupStarted || process.platform !== MACOS_PLATFORM || !app.isPackaged) return
  macCleanupStarted = true
  void retryMacCleanup(
    {
      platform: process.platform,
      packaged: app.isPackaged,
      application: resolve(dirname(process.execPath), '..', '..'),
      bundle: resolveDesktopConfig(log).bundleId,
      applicationSupport: app.getPath('appData'),
    },
    (line) => logUpdateLine(log, line)
  ).catch(() => {
    logUpdateLine(log, '[update-cleanup] event=scheduling-failed\n')
  })
}

export function macHandoffFailure(error: unknown, candidate: LatestVersionMeta) {
  const policyChanged = error instanceof ActivationPolicyChanged
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  const diskFull = code === 'ENOSPC'
  // An unrecorded refusal stays blocked even if its storage error is transient.
  const retryable =
    error instanceof ActivationCandidateChanged
      ? policyChanged
      : diskFull ||
        code === 'ERR_UPDATE_GRANT_UNAVAILABLE' ||
        error instanceof SquirrelPreparationProbeRetry ||
        error instanceof ActivationExpired ||
        transientUpdateFailure(error)
  if (!retryable || !macHandoffReady()) return 'activation_recovery_required'
  const readiness = macRestartReadiness(candidate)
  if (readiness === 'ready') return diskFull ? 'install_disk_space' : 'activation_unavailable'
  if (readiness === 'ineligible' && !policyChanged) return 'activation_recovery_required'
  return macRestartFailure(readiness, { committed: true, shutdown: true })
}

export async function quitMacUpdate(
  expected: LatestVersionMeta,
  log: LogSink,
  beforeCommit: () => void
): Promise<void> {
  const staged = readReadyState('handoff')
  const receipt = macPrepared?.receipt
  if (
    !squirrel?.ready ||
    !staged?.archive ||
    preparedIdentity(staged.meta) !== preparedIdentity(expected) ||
    !receipt?.matches(staged.meta, staged.archive)
  )
    throw new Error('Squirrel installation unavailable')
  const signal = new AbortController().signal
  await commitWithActivation(
    async () => {
      try {
        return await retryUpdate(() => authorizeActivation(staged.meta, log, signal), signal)
      } catch (error) {
        if (error instanceof ActivationCandidateChanged) {
          let disposition: Awaited<ReturnType<typeof persistRejectedUpdate>>
          try {
            disposition = await persistRejectedUpdate(staged.meta, undefined, error)
          } catch (failure) {
            throw new ActivationCandidateChanged('Cannot persist final installation refusal', {
              cause: failure,
            })
          }
          if (disposition === 'superseded') throw new ActivationPolicyChanged()
        } else if (error instanceof PreviewPolicyReadError) {
          throw SquirrelPreparationProbeRetry.fromObservation(error)
        }
        throw error
      }
    },
    (guard) => {
      beforeCommit()
      const installation = squirrel
      if (!installation) throw new Error('Squirrel installation unavailable')
      try {
        const proof = installation.preparationProof(staged.archive!, {
          candidate: staged.meta.id,
          version: staged.meta.version,
          buildNumber: staged.meta.build_number,
        })
        if (proof === undefined)
          throw new SquirrelPreparationProbeRetry('Squirrel preparation probe unavailable')
        if (!proof) throw new Error('Squirrel candidate changed before installation authorization')
        assertSquirrelInstallSpace(receipt.expandedBytes, installation.preparedCandidate())
      } catch (error) {
        throw SquirrelPreparationProbeRetry.fromObservation(error)
      }
      commitInstallableCandidate(
        staged.meta,
        (writer) =>
          installation.quitAndInstall(
            guard,
            writer && ((path) => mutateMacRecord(path, undefined, writer))
          ),
        log
      )
    }
  )
}

function preparedApplicationDirectory(meta: LatestVersionMeta): string {
  return `${stagedInstallerPath(meta)}.prepared`
}

async function prepareDmg(
  dmgPath: string,
  meta: LatestVersionMeta,
  installation: InstallationProgress,
  log: LogSink,
  cached?: SquirrelArchive
): Promise<MacPreparedApplication> {
  if (process.platform !== MACOS_PLATFORM || !app.isPackaged)
    throw new Error('automatic update requires a packaged macOS application')
  meta = Object.freeze({ ...meta })
  const { signal } = installation
  const epoch = macPreparationEpoch
  const directory = preparedApplicationDirectory(meta)
  const archive = join(directory, 'application.zip')
  const startedAt = Date.now()
  if (cached?.path === archive) {
    let receipt: PreparedArchive | undefined
    try {
      receipt = await PreparedArchive.reattach(
        meta,
        dmgPath,
        cached,
        (verify) =>
          withMountedDmg(dmgPath, installation, log, async (source) => {
            await verifyUpdateApplication(
              source,
              meta,
              resolveDesktopConfig(log),
              log,
              installation,
              'source'
            )
            const attributes = await runLoggedCommand(
              log,
              'inspect source extended attributes for ZIP reuse',
              '/usr/bin/xattr',
              ['-rs', source],
              { timeoutMs: MACOS_SIGNATURE_COMMAND_TIMEOUT_MS, signal }
            )
            if (attributes.trim())
              throw new PreparedArtifactChangedError('Source extended attributes need a fresh ZIP')
            return verify({ path: source, fs: physicalFs })
          }),
        signal
      )
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof UpdateVerifyError) throw error
      logUpdateLine(log, `[update] cached ZIP needs conversion: ${String(error)}\n`)
    }
    if (receipt) {
      signal?.throwIfAborted()
      if (epoch !== macPreparationEpoch) throw new Error('macOS preparation was superseded')
      logTiming(log, 'cached ZIP source proof', startedAt)
      return { receipt, workspace: directory }
    }
  }
  await removeUpdateArtifact(directory)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  try {
    const receipt = await PreparedArchive.create(
      meta,
      dmgPath,
      archive,
      () =>
        withMountedDmg(dmgPath, installation, log, async (source) => {
          await verifyUpdateApplication(
            source,
            meta,
            resolveDesktopConfig(log),
            log,
            installation,
            'source'
          )
          const budget = await preflightApplicationArchive({ path: source, fs: physicalFs }, signal)
          await ensureMacUpdateSpace(
            dmgPath,
            () => assertUpdateSpace(directory, BigInt(Math.max(budget.expanded, budget.metadata))),
            signal
          )
          installation.step('copying', MACOS_ARCHIVE_TIMEOUT_MS)
          await runLoggedCommand(
            log,
            'archive mounted application',
            MACOS_DITTO,
            archiveApplicationArguments(source, archive),
            { timeoutMs: MACOS_ARCHIVE_TIMEOUT_MS, signal }
          )
        }),
      signal
    )
    signal?.throwIfAborted()
    if (epoch !== macPreparationEpoch) throw new Error('macOS preparation was superseded')
    logTiming(log, 'final ZIP preparation', startedAt)
    return { receipt, workspace: directory }
  } catch (error) {
    await removeUpdateArtifact(directory)
    throw error
  }
}

function readyStatePath(alternate = false): string {
  return join(candidateStateDirectory(), alternate ? ALTERNATE_READY_STATE_FILE : READY_STATE_FILE)
}

function selectedReadyAlternate(): boolean {
  return (
    process.platform === MACOS_PLATFORM &&
    (activeReadyAlternate ?? readSquirrelHandoff(squirrelHandoffPath())?.alternate === true)
  )
}

/**
 * 读回一个仍然成立的「已就绪」暂存态。
 *
 * 暂存包必须还在磁盘上且大小与发布元数据一致 —— 系统会清理 temp 目录，用户也可能
 * 手删，少了这道校验就会报一个假的「已就绪」，等用户点重启才失败。
 */
function readStagedRecord(propagateReadErrors = false): ReadyState | null {
  try {
    const value = JSON.parse(
      readFileSync(readyStatePath(selectedReadyAlternate()), 'utf8')
    ) as ReadyState
    const meta = value.meta
    if (typeof value.path !== 'string' || !meta || typeof meta.sha512 !== 'string') return null
    const zip = meta.artifact_kind === MACOS_UPDATE_ZIP
    if (meta.artifact_kind !== undefined && (process.platform !== MACOS_PLATFORM || !zip))
      return null
    if (value.path !== stagedInstallerPath(meta)) return null
    if (typeof meta.file_size !== 'number' || meta.file_size <= 0) return null
    if (statSync(value.path).size !== meta.file_size) return null
    if (process.platform === MACOS_PLATFORM) {
      const archive = value.archive
      const expectedArchive = zip
        ? value.path
        : join(preparedApplicationDirectory(meta), 'application.zip')
      if (
        !archive ||
        archive.path !== expectedArchive ||
        (zip &&
          (archive.size !== meta.file_size || archive.sha512 !== meta.sha512.toLowerCase())) ||
        !/^[a-f0-9]{128}$/i.test(archive.sha512) ||
        !Number.isSafeInteger(archive.size) ||
        archive.size <= 0 ||
        statSync(archive.path).size !== archive.size
      )
        return null
    }
    return value
  } catch (error) {
    if (propagateReadErrors && (error as NodeJS.ErrnoException | null)?.code !== 'ENOENT')
      throw error
    return null
  }
}

export function readReadyState(purpose?: 'handoff'): ReadyState | null {
  try {
    const staged = readStagedRecord(purpose === 'handoff')
    return staged && !isUpdateRejected(staged.meta) ? staged : null
  } catch (error) {
    // Only a read before native admission can leave this downloaded request retryable.
    if (purpose === 'handoff') {
      if (retryableSquirrelObservation(error))
        throw new SquirrelPreparationProbeRetry('Final update eligibility could not be read', {
          cause: error,
        })
      throw error
    }
    return null
  }
}

function writeReadyState(ready: ReadyState, alternate = false): void {
  const path = readyStatePath(alternate)
  writeJson(path, ready)
}

export function clearReadyState(): void {
  macPreparationEpoch += 1
  macPrepared = null
  rmSync(readyStatePath(selectedReadyAlternate()), { force: true })
  activeReadyAlternate = undefined
}

/**
 * 「发现新版本」弹窗已经被用户收起过的候选身份。
 *
 * 归主进程持有而不是渲染层：渲染层的 origin 含后端随机端口，localStorage 按 origin
 * 分区，写在那里的确认每次启动都读不回来（bug 86968393）。落盘才跨客户端重启有效。
 *
 * 目录可注入：生产走
 * 默认值，测试用真实临时目录验落盘与读回。
 */
export function readAnnouncedKey(directory: string = updateStateDirectory()): string | null {
  try {
    const value = JSON.parse(
      readFileSync(join(directory, ANNOUNCED_STATE_FILE), 'utf8')
    ) as AnnouncedState
    return typeof value.key === 'string' && value.key ? value.key : null
  } catch {
    return null
  }
}

export function writeAnnouncedKey(key: string, directory: string = updateStateDirectory()): void {
  const path = join(directory, ANNOUNCED_STATE_FILE)
  mkdirSync(directory, { recursive: true })
  const state: AnnouncedState = { key, at: Date.now() }
  writeFileSync(path, JSON.stringify(state), 'utf8')
}

/**
 * 过期暂存包本体也要回收：清掉 ready 记录只解决「别再报已就绪」，几百 MB 的文件还躺在
 * 磁盘上。旧候选的安装包在实际安装完成或被更新候选替代后回收。
 *
 * 只删文件名符合本模块命名的东西：ready.json 是磁盘上的可变状态，不能拿它当任意路径的
 * 删除授权。
 */
function removeStaleInstaller(path: string, log: LogSink): void {
  if (dirname(path) !== updateCacheDir() || updateArtifactKind(basename(path)) !== 'payload') return
  try {
    rmSync(path, { force: true })
    log(`[update] pruned stale installer ${basename(path)}\n`)
  } catch (error) {
    // A locked obsolete payload is cleanup debt, not a failed new candidate.
    // Later cache pruning retries it; never keep ready permission for its sake.
    log(`[update] stale installer cleanup deferred ${basename(path)}: ${String(error)}\n`)
  }
}

/**
 * 一个已经用不上的暂存包，记录和包体一起回收。
 *
 * 两件事必须同时做：只清记录，几百 MB 会一直躺在磁盘上；只删包体，下一次启动
 * `initialUpdateSnapshot` 又会因为记录还在而重新认领它（然后因为文件缺失报不出「已就绪」，
 * 白占一轮状态）。启动时发现暂存包不再比运行版本新、运行期发现线上有更新的发布，走的都是
 * 这一条。
 */
function dropStagedUpdate(staged: ReadyState, log: LogSink): void {
  clearReadyState()
  removeStaleInstaller(staged.path, log)
  if (process.platform === MACOS_PLATFORM && !macHandoffCommitted()) {
    try {
      rmSync(preparedApplicationDirectory(staged.meta), { recursive: true, force: true })
    } catch (error) {
      log(`[update] prepared archive cleanup deferred: ${String(error)}\n`)
    }
  }
}

/**
 * 线上候选是否已经取代当前暂存的「已就绪」包；取代时把旧包回收掉。
 *
 * 「已就绪」是**等用户挑时间**的等待态，不是下载/安装那种进行中态：等待期间线上还会继续
 * 发布，一次检查发现更新的构建就必须能推进过去，否则界面被钉死在当初暂存的那一个包上 ——
 * 用户看到的是「更新完还不是最新、得级一级升」。
 *
 * 反过来，候选不比暂存包新时一律不动：既不能把用户从一个已校验可安装的包上拽下来，也不能
 * 丢掉安装失败留在 ready 相位上的唯一结果表面（bug 86968393）。排不出先后（身份串不合契约）
 * 时同样不动，让已经下载好的那一个继续有效。
 */
/** Revoke only this updater's candidate records after its workers have stopped. */
export function discardPreviewPreparation(
  log: LogSink,
  retained: LatestVersionMeta | undefined,
  expectedRevision: number
): boolean {
  if (!previewUpdatesEnabled(log)) return false
  const writer = desktopDirectoryWriter(updateStateDirectory(), SERIALIZED_WRITE)
  try {
    if (expectedRevision !== refreshPreviewPolicyRevision(log)) return false
    if (macHandoffCommitted() && !(retained && readRetainedMacPreparation(retained)))
      throw new Error('Update handoff already committed')
    validatedPreviewCandidates.clear()
    rmSync(join(candidateStateDirectory(), PREPARATION_STATE_FILE), { force: true })
    // Policy changes revoke selection. Native cancellation or promotion owns the retained payload.
    if (
      process.platform === MACOS_PLATFORM &&
      (retained || readSquirrelHandoff(squirrelHandoffPath()))
    )
      return true
    // Cleanup needs the owned archive path; consulting eligibility could reacquire the policy writer.
    const staged = readStagedRecord()
    if (staged) dropStagedUpdate(staged, log)
    else clearReadyState()
    // A cancelled download has no ready record yet. Its resumable payload must
    // also be reclaimed after the preparation worker has drained.
    pruneUpdateArtifacts(null, log)
    return true
  } finally {
    writer.close()
  }
}

export function supersedeStagedUpdate(candidate: LatestVersionMeta | null, log: LogSink): boolean {
  if (!candidate || macHandoffCommitted()) return false
  const staged = readReadyState()
  if (!staged) return false
  const newer = isNewerRelease(
    { version: staged.meta.version, buildNumber: staged.meta.build_number },
    { version: candidate.version, buildNumber: candidate.build_number }
  )
  if (newer !== true) return false
  log(
    `[update] staged ${staged.meta.version}-${staged.meta.build_number} superseded by ` +
      `${candidate.version}-${candidate.build_number}\n`
  )
  dropStagedUpdate(staged, log)
  return true
}

async function discardPreparedApplications(
  log: LogSink,
  keep: string,
  retained: readonly string[] = [],
  active?: ReadyState
): Promise<void> {
  if (process.platform !== MACOS_PLATFORM) return
  if (macHandoffCommitted() && !(active && readRetainedMacPreparation(active.meta)))
    throw new Error('Squirrel handoff requires recovery')
  for (const entry of readdirSync(updateCacheDir(), { withFileTypes: true })) {
    if (!entry.isDirectory() || updateArtifactKind(entry.name) !== 'prepared') continue
    if (entry.name === keep || retained.includes(entry.name)) continue
    await removeUpdateArtifact(join(updateCacheDir(), entry.name))
  }
  logUpdateEvent(log, { phase: 'gc', event: 'discard-prepared-archives', result: 'ok' })
}

/** stageUpdate 的结果：要么停在「已就绪」，要么带着「部分包是否保留」失败。 */
export type StageUpdateResult =
  | { ok: true; ready: ReadyState; prepared?: MacPreparedApplication }
  | {
      ok: false
      error?: string
      errorFallback?: UpdateInstallFallback
      errorOrigin: 'download' | 'preparation'
      resumable: boolean
    }

/**
 * 下载并校验安装包，然后停在「已就绪」。
 *
 * 安装是独立的一步、由用户挑时间触发：下载完就自动换掉正在运行的客户端，等于替
 * 用户决定什么时候中断手头的科研工作（PRD 第 7/8 条）。
 */
export async function stageUpdate(
  candidate: LatestVersionMeta,
  onProgress: (progress: UpdateProgress) => void,
  log: LogSink,
  signal?: AbortSignal,
  retained?: ReadyState,
  handoff?: MacPreparationHandoff
): Promise<StageUpdateResult> {
  const previousPreparation = macPrepared
  let previousReady: ReadyState | null = null
  if (retained) {
    const observed = observeRetainedMacPreparation(retained.meta)
    if (observed === undefined)
      return {
        ok: false,
        errorFallback: 'preparation_failed',
        errorOrigin: 'preparation',
        resumable: false,
      }
    previousReady = observed
  } else if (process.platform === MACOS_PLATFORM) previousReady = readReadyState()
  if (!retained && previousReady && macArchiveReady(previousReady, candidate))
    return { ok: true, ready: previousReady }
  try {
    // Only the preparation owner calls this after its previous worker has drained.
    if (retained ? !previousReady : macHandoffCommitted())
      return {
        ok: false,
        errorFallback: 'activation_recovery_required',
        errorOrigin: 'preparation',
        resumable: false,
      }
    if (process.platform !== MACOS_PLATFORM) clearReadyState()
    signal?.throwIfAborted()
  } catch (error) {
    return { ok: false, error: String(error), errorOrigin: 'preparation', resumable: false }
  }
  const macStep = (step: string) =>
    process.platform === MACOS_PLATFORM
      ? beginUpdateStep(log, { phase: 'preparation', step, updateId: candidate.id })
      : undefined
  let end = macStep('fetch-package-metadata')
  let info: DownloadInfo
  try {
    info = await getDownloadInfo(candidate.id, log, signal, candidate, true)
    if (!samePreviewArtifact(candidate, info))
      throw new Error('Download artifact differs from the selected update')
    signal?.throwIfAborted()
    if (retained && stagedInstallerPath(info) === retained.path)
      throw new Error('Successor release identity changed')
    end?.('ok')
  } catch (error) {
    end?.(signal?.aborted ? 'cancelled' : 'failed')
    if (error instanceof ActivationCandidateChanged) throw error
    return {
      ok: false,
      error: `${DOWNLOAD_METADATA_FAILED}: ${String(error)}`,
      errorOrigin: 'download',
      resumable: false,
    }
  }
  if (info.artifact_kind === MACOS_UPDATE_ZIP) {
    end = macStep('check-package-size')
    try {
      assertSquirrelArchiveSize(info.file_size)
      end?.('ok')
    } catch (error) {
      end?.('failed')
      if (!(error instanceof UpdateArchiveLimitError)) throw error
      return {
        ok: false,
        errorFallback: 'install_archive_limit',
        errorOrigin: 'preparation',
        resumable: false,
      }
    }
  }
  const destination = stagedInstallerPath(info)
  end = macStep('prune-update-cache')
  try {
    await discardPreparedApplications(
      log,
      basename(preparedApplicationDirectory(info)),
      previousReady ? [basename(preparedApplicationDirectory(previousReady.meta))] : [],
      retained
    )
    await pruneInactiveMacCache(log, signal)
    signal?.throwIfAborted()
  } catch (error) {
    end?.(signal?.aborted ? 'cancelled' : 'failed')
    return { ok: false, error: String(error), errorOrigin: 'preparation', resumable: false }
  }
  pruneUpdateArtifacts(
    basename(destination),
    log,
    previousReady ? [basename(previousReady.path)] : []
  )
  end?.('ok')
  onProgress({ phase: 'downloading', percent: 0, receivedBytes: 0 })
  const { download_url, macos_zip_components, ...meta } = info
  end = macStep('download-archive')
  try {
    const downloadStartedAt = Date.now()
    const report = (percent: number, receivedBytes: number) =>
      onProgress({ phase: 'downloading', percent, receivedBytes })
    let assembled = false
    let componentFallback = false
    if (
      macos_zip_components &&
      meta.artifact_kind === MACOS_UPDATE_ZIP &&
      !existsSync(destination)
    ) {
      try {
        const transfer = await rebuildMacUpdateZip({
          native: desktopDirectoryNative(),
          downloadUrl: download_url,
          components: macos_zip_components,
          expected: meta,
          cacheDirectory: join(dirname(destination), 'mac-components'),
          destination,
          checkSpaceAfterPruning: (check, activeSignal) =>
            ensureMacUpdateSpace(destination, check, activeSignal, { preserveActiveCache: true }),
          signal,
          onProgress: report,
        })
        assembled = true
        logUpdateEvent(log, {
          phase: 'download',
          event: 'zip-components',
          updateId: meta.id,
          receivedBytes: transfer.downloadedBytes,
          reusedBytes: transfer.reusedBytes,
        })
      } catch (error) {
        signal?.throwIfAborted()
        componentFallback = true
        logUpdateEvent(log, {
          phase: 'download',
          event: 'zip-components-fallback',
          updateId: meta.id,
          ...macComponentDiagnostic(error),
        })
      }
    }
    if (!assembled) {
      if (process.platform === MACOS_PLATFORM)
        await ensureMacUpdateSpace(
          destination,
          () => assertDownloadSpace(destination, info.file_size),
          signal
        )
      const fetchArchive = (url: string) =>
        retryUpdate(
          () => downloadWithProgress(url, destination, info.file_size, report, signal),
          signal,
          (attempt) => logUpdateEvent(log, { phase: 'download', event: 'transient-retry', attempt })
        )
      try {
        await fetchArchive(download_url)
      } catch (error) {
        signal?.throwIfAborted()
        if (
          !componentFallback ||
          !(error instanceof UpdateTransportError) ||
          (error.status !== 401 && error.status !== 403)
        )
          throw error
        // A slow component transfer can outlive all URLs issued with its manifest.
        const renewed = await getDownloadInfo(candidate.id, log, signal, candidate)
        if (!samePreviewArtifact(candidate, renewed))
          throw new Error('Download artifact differs from the selected update', { cause: error })
        signal?.throwIfAborted()
        await fetchArchive(renewed.download_url)
      }
    }
    logTiming(log, `downloaded installer (${info.file_size} bytes)`, downloadStartedAt)
    end?.('ok')
    end = undefined
    onProgress({ phase: 'verifying' })
    if (info.artifact_kind !== MACOS_UPDATE_ZIP) {
      end = macStep('verify-archive')
      const verifyStartedAt = Date.now()
      const actual = await sha512OfFile(destination, signal)
      logTiming(log, `downloaded installer SHA-512 (${info.file_size} bytes)`, verifyStartedAt)
      if (actual.toLowerCase() !== info.sha512.toLowerCase()) {
        rmSync(destination, { force: true })
        throw new Error('SHA-512 differs from release metadata')
      }
      end?.('ok')
    }
  } catch (error) {
    end?.(signal?.aborted ? 'cancelled' : 'failed')
    if (error instanceof ActivationCandidateChanged) throw error
    // 下载失败保留部分文件，「重试下载」才是真的从断点继续而不是从头再来。
    return {
      ok: false,
      error: String(error),
      errorOrigin: 'download',
      resumable: downloadResumable(destination, info.file_size),
    }
  }
  let archive: SquirrelArchive | undefined
  let prepared: MacPreparedApplication | null = null
  if (process.platform === MACOS_PLATFORM) {
    const preparation = new InstallationProgress(
      (progress) => onProgress({ ...progress, phase: 'preparing' }),
      signal,
      (event) =>
        logUpdateEvent(log, {
          ...event,
          attemptId: event.updateId,
          updateId: meta.id,
          fromVersion: app.getVersion(),
          toVersion: meta.version,
        })
    )
    try {
      if (meta.artifact_kind === MACOS_UPDATE_ZIP) {
        preparation.step('package')
        const startedAt = Date.now()
        prepared = { receipt: await PreparedArchive.fromReleaseZip(meta, destination, signal) }
        if (retained) {
          // The published ZIP is the payload itself. Only its standby handoff needs a workspace.
          const workspace = preparedApplicationDirectory(meta)
          await removeUpdateArtifact(workspace)
          mkdirSync(workspace, { recursive: true, mode: 0o700 })
          prepared.workspace = workspace
        }
        logTiming(log, `downloaded ZIP SHA-512 and structure (${meta.file_size} bytes)`, startedAt)
      } else {
        const cached =
          previousReady?.archive && preparedIdentity(previousReady.meta) === preparedIdentity(meta)
            ? previousReady.archive
            : undefined
        prepared = await prepareDmg(destination, meta, preparation, log, cached)
      }
      archive = prepared.receipt.archive
      signal?.throwIfAborted()
      preparation.finish('ok')
    } catch (error) {
      preparation.finish(signal?.aborted ? 'cancelled' : 'failed')
      if (prepared?.workspace) await removeUpdateArtifact(prepared.workspace)
      persistUpdateLog(`[update] macOS preparation failed: ${String(error)}\n`)
      if (error instanceof PublishedZipDigestMismatch) {
        removeStaleInstaller(destination, log)
        return { ok: false, error: String(error), errorOrigin: 'download', resumable: false }
      }
      if (!signal?.aborted && error instanceof UpdateArchiveLimitError) {
        return {
          ok: false,
          errorFallback: 'install_archive_limit',
          errorOrigin: 'preparation',
          resumable: false,
        }
      }
      if (!signal?.aborted && error instanceof UpdateVerifyError) {
        return {
          ok: false,
          errorFallback: updateInstallFallback(error),
          errorOrigin: 'preparation',
          resumable: error.kind === 'notarization-indeterminate',
        }
      }
      return { ok: false, error: String(error), errorOrigin: 'preparation', resumable: true }
    } finally {
      preparation.dispose()
    }
  }
  const ready: ReadyState = { at: Date.now(), path: destination, meta, archive }
  if (retained) {
    // Only the native downloaded receipt can select this payload for restart.
    return { ok: true, ready, prepared: prepared ?? undefined }
  }
  try {
    signal?.throwIfAborted()
    if (handoff) {
      if (!handoff.publish(() => writeReadyState(ready))) {
        return {
          ok: false,
          errorFallback: 'activation_recovery_required',
          errorOrigin: 'preparation',
          resumable: false,
        }
      }
    } else {
      writeReadyState(ready)
    }
    if (prepared) {
      macPrepared = prepared
      activeReadyAlternate = false
    }
  } catch (error) {
    const published = readReadyState()
    if (
      prepared &&
      published?.archive &&
      prepared.receipt.matches(published.meta, published.archive)
    ) {
      macPrepared = prepared
    } else {
      macPrepared = previousPreparation
      if (prepared?.workspace) await removeUpdateArtifact(prepared.workspace)
    }
    return { ok: false, error: String(error), errorOrigin: 'preparation', resumable: true }
  }
  if (previousReady && previousReady.path !== ready.path) {
    removeStaleInstaller(previousReady.path, log)
  }
  if (previousReady && preparedApplicationDirectory(previousReady.meta) !== prepared?.workspace) {
    try {
      await removeUpdateArtifact(preparedApplicationDirectory(previousReady.meta))
    } catch (error) {
      log(`[update] previous prepared archive cleanup deferred: ${String(error)}\n`)
    }
  }
  log(`[update] staged ${meta.version}-${meta.build_number}\n`)
  logUpdateEvent(log, {
    phase: 'preparation',
    event: 'artifacts-published',
    result: 'ok',
    updateId: meta.id,
    payloadBytes: meta.file_size,
    archiveBytes: archive?.size,
  })
  return { ok: true, ready }
}

function macInstallationWritability(): boolean | 'read-only' | undefined {
  try {
    const application = realpathSync(resolve(dirname(process.execPath), '..', '..'))
    accessSync(application, fsConstants.W_OK)
    accessSync(dirname(application), fsConstants.W_OK)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EROFS') return 'read-only'
    if (code === 'EACCES' || code === 'EPERM') return false
    return retryableSquirrelCopyObservation(error) ? undefined : false
  }
}

async function abandonMacPreparation(
  path: string,
  record: CapturedRecord,
  handoff: SquirrelHandoff,
  application: string,
  log: LogSink
): Promise<{ outcome: FinishedSquirrelRequest; rebound: boolean } | null> {
  const publisher = handoff.sourcePid
  if (!macLaunchObserver?.abandonPreparation || !publisher || !squirrelPublisherExited(publisher))
    return null
  const downloaded = handoff.state === 'downloaded'
  // Desktop may have recorded installing before the atomic native grant. Native
  // abandonment checks the ungranted request under both maintenance locks.
  const allowMissingCandidate =
    !!handoff.nativeRequest && (downloaded || handoff.state === 'installing')
  const { bundleId } = resolveDesktopConfig(log)
  const cache = systemCacheDir()
  const bindRequest = (phase: 'before' | 'after') =>
    bindSquirrelRequest(cache, bundleId, application, handoff).catch((error) => {
      logUpdateLine(
        log,
        `[update] ShipIt request binding failed ${phase} cancellation: ${String(error)}\n`
      )
      return undefined
    })
  const request = handoff.nativeRequest ?? (await bindRequest('before'))
  if (
    !request ||
    !sameSquirrelBinding(handoff.binding, request.binding) ||
    request.target.path !== application
  )
    return null
  const { nativeState, cleanup, preparation } = repairNativePaths(
    {
      bundleId,
      cache,
      applicationSupport: app.getPath('appData'),
    },
    handoff.alternate
  )
  const writer = desktopDirectoryWriter(dirname(path))
  let abandoned = false
  try {
    writer.withRecordLock(SQUIRREL_HANDOFF_LOCK, () => {
      if (!sameRecord(path, record, TERMINAL_RECORD_LIMITS.handoff, [process.getuid!()])) return
      abandoned = macLaunchObserver.abandonPreparation(
        JSON.stringify({
          schema: 1,
          mode: 'abandon',
          cleanup,
          preparation,
          state: nativeState,
          source: request.source.path,
          target: request.target.path,
          binding: request.binding,
          publisher,
          ...(allowMissingCandidate ? { allowMissingCandidate: true } : {}),
        })
      )
    })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_TERMINAL_RELEASE') throw error
    log(`[update] old preparation abandonment deferred: ${String(error)}\n`)
  } finally {
    writer.close()
  }
  if (!abandoned) return null
  log('[update] unauthorized native preparation abandoned\n')
  if (downloaded && !handoff.nativeRequest) {
    // Native abandonment required the complete preparation. Pin its pre-cancellation
    // directories when checking the receipt and require native qualification for reuse.
    const outcome = await inspectFinishedSquirrelRequest(cache, bundleId, application, {
      ...handoff,
      nativeRequest: request,
    })
    return outcome ? { outcome, rebound: true } : null
  }
  const finished = await inspectFinishedSquirrelRequest(
    cache,
    bundleId,
    application,
    handoff,
    handoff.state === 'installing' ? 'cancellation' : 'failure',
    (line) => logUpdateLine(log, line)
  )
  if (finished) return { outcome: finished, rebound: false }
  if (!allowMissingCandidate) return null

  // Native cancellation can publish current snapshots after a mount device number changes.
  // Rebind only this request and require its exact cancellation receipt before reusing it.
  const current = await bindRequest('after')
  if (
    !current ||
    !sameDirectoryAcrossMounts(request.source, current.source) ||
    !sameDirectoryAcrossMounts(request.target, current.target)
  )
    return null
  // A temporarily inconclusive first observation can recover on the same mount.
  // Keep checking the original claim unless a captured device actually changed.
  const remounted = (['source', 'target'] as const).some(
    (scope) =>
      request[scope].parent.dev !== current[scope].parent.dev ||
      request[scope].item.dev !== current[scope].item.dev
  )
  const outcome = await inspectFinishedSquirrelRequest(
    cache,
    bundleId,
    application,
    remounted ? { ...handoff, nativeRequest: current } : handoff,
    'cancellation'
  )
  if (!outcome) return null
  return { outcome, rebound: remounted }
}

function qualifyMacRetry(
  failure: SquirrelNativeRequest,
  recheck: (stateSha256: string) => boolean,
  log: LogSink,
  refused?: (reason: string, code?: string) => void
): Qualification | undefined {
  const { bundleId } = resolveDesktopConfig(log)
  const { nativeState, cleanup, preparation } = repairNativePaths(
    {
      bundleId,
      cache: systemCacheDir(),
      applicationSupport: app.getPath('appData'),
    },
    dirname(dirname(failure.source.path)) ===
      join(systemCacheDir(), squirrelJobLabel(bundleId, true))
  )
  let holder: Qualification | undefined
  try {
    holder = macLaunchObserver?.open(
      JSON.stringify({
        schema: 1,
        mode: 'retry',
        cleanup,
        preparation,
        state: nativeState,
        source: failure.source.path,
        target: failure.target.path,
        binding: failure.binding,
      })
    )
    if (!holder) {
      refused?.('native-observer-unavailable')
      return undefined
    }
    const { proof } = JSON.parse(holder.observe())
    if (proof?.kind !== 'terminal-failure-observation') refused?.('native-proof-kind-mismatch')
    else if (proof.bundleIdentifier !== bundleId) refused?.('native-proof-bundle-mismatch')
    else if (typeof proof.state?.sha256 !== 'string') refused?.('native-proof-state-missing')
    else if (!recheck(proof.state.sha256)) refused?.('native-state-or-receipt-changed')
    else {
      const qualified = holder
      holder = undefined
      return qualified
    }
  } catch (error) {
    const { code, systemCode } = error as { code?: string; systemCode?: number }
    const detail = Number.isSafeInteger(systemCode) ? String(systemCode) : undefined
    if (code === 'ERR_TERMINAL_OTHER_REQUEST') refused?.('journal-request-mismatch', detail)
    else if (code === 'ERR_TERMINAL_MISSING_PUBLICATION')
      refused?.('journal-publication-missing', detail)
    else
      refused?.(
        code === 'ERR_TERMINAL_OPEN' ? 'native-journal-open-failed' : 'native-observation-refused',
        detail
      )
    if (code === 'ERR_TERMINAL_RELEASE') throw error
  } finally {
    holder?.close()
  }
  return undefined
}

function mutateMacRecord(
  path: string,
  releaseQualification?: () => void,
  policyWriter?: RecordWriter
): SquirrelRecordMutation {
  return (operation) => {
    if (policyWriter && path !== squirrelHandoffPath())
      throw new Error('Preview writer requires the selected installation handoff')
    const writer = policyWriter ?? desktopDirectoryWriter(dirname(path))
    try {
      writer.withRecordLock(SQUIRREL_HANDOFF_LOCK, () =>
        operation(
          squirrelRecordWriter((bytes) => {
            forgetMacCancellation(path)
            writer.replace(basename(path), bytes)
          })
        )
      )
    } finally {
      try {
        releaseQualification?.()
      } finally {
        if (!policyWriter) writer.close()
      }
    }
  }
}

function newMacInstallation(
  port: SuccessorUpdater,
  path: string,
  meta: LatestVersionMeta,
  log: LogSink,
  standby: boolean
): SquirrelInstallation {
  const instance = new SquirrelInstallation(
    port,
    path,
    (event, errorCode, requestId) => {
      logUpdateEvent(log, {
        phase: 'macos-install',
        event,
        errorCode,
        requestId,
        updateId: meta.id,
        toVersion: meta.version,
      })
      if (squirrel === instance) {
        macLaunchCleanup = discardOnTerminalSquirrelFailure(event, macLaunchCleanup)
        if (event === 'native-error') activeMacFailure?.()
      }
    },
    undefined,
    (identity, verifySource, retainPrivileged) =>
      bindSquirrelRequest(
        systemCacheDir(),
        resolveDesktopConfig(log).bundleId,
        resolve(dirname(process.execPath), '..', '..'),
        identity,
        app.getPath('appData'),
        verifySource,
        retainPrivileged && macLaunchObserver?.privilegedPreparation
          ? { probe: macLaunchObserver.privilegedPreparation, retain: retainPrivileged }
          : undefined,
        'before-publication'
      ),
    mutateMacRecord(path),
    standby,
    undefined,
    { commit: (binding, admit) => port.commit(binding, admit), quit: () => app.quit() }
  )
  return instance
}

function revalidateMacArchive(
  prepared: MacPreparedApplication,
  staged: ReadyState,
  installation: InstallationProgress,
  log: LogSink,
  signal: AbortSignal
): Promise<SquirrelArchive> {
  return retryUpdate(
    () =>
      prepared.receipt.revalidate(
        () =>
          withMountedDmg(staged.path, installation, log, (source) =>
            verifyMountedNotarization(source, log, installation, 'source')
          ),
        signal
      ),
    signal
  )
}

function macZipSourceVerifier(
  meta: LatestVersionMeta,
  installation: InstallationProgress,
  log: LogSink
) {
  if (meta.artifact_kind !== MACOS_UPDATE_ZIP) return undefined
  return async (source: string) => {
    const { signal } = installation
    try {
      await verifyUpdateApplication(
        source,
        meta,
        resolveDesktopConfig(log),
        log,
        installation,
        'staged'
      )
      signal?.throwIfAborted()
    } catch (error) {
      if (signal?.aborted && error === signal.reason)
        throw new SquirrelSourceVerificationRetry('ZIP source verification paused', {
          cause: error,
        })
      if (error instanceof UpdateVerifyError && error.kind === 'notarization-indeterminate')
        throw new SquirrelSourceVerificationRetry(error.message, { cause: error })
      throw error
    }
  }
}

/** Verify the staged candidate and obtain the bound, unauthorized native receipt. */
export async function prepareMacUpdate(
  expectedId: string,
  onProgress: (progress: UpdateProgress) => void,
  log: LogSink,
  signal: AbortSignal,
  startup?: MacStartupAdmission,
  allowInteraction = false,
  verification?: ReadyState,
  authorizationRetry?: ReadyState
): Promise<StartUpdateResult & { awaitingUser?: true }> {
  if (process.platform !== MACOS_PLATFORM) return { ok: false, error: NO_STAGED_UPDATE }
  const staged = verification
    ? observeMacSourceVerification(verification.meta, log)
    : (authorizationRetry ?? readReadyState())
  if (staged === 'probe-unavailable' || staged === 'ineligible')
    return { ok: false, errorFallback: 'preparation_probe_unavailable' }
  if (verification && (!staged || !macHandoffCommitted()))
    return { ok: false, errorFallback: 'activation_recovery_required' }
  if (!staged?.archive || staged.meta.id !== expectedId)
    return { ok: false, error: NO_STAGED_UPDATE }
  if (signal.aborted) return { ok: false, cancelled: true }
  if (macLaunchObserver?.supportsInstallAdmission?.() !== true) {
    logUpdateLine(
      log,
      '[update] macOS native installation admission unavailable for the primary slot\n'
    )
    return { ok: false, errorFallback: 'preparation_failed' }
  }
  if (macPreparationReady(staged.meta)) return { ok: true, mode: 'auto' }
  const handoffIdentity = {
    version: staged.meta.version,
    buildNumber: staged.meta.build_number,
    candidate: staged.meta.id,
  }
  const retryingAuthorization =
    allowInteraction &&
    squirrel?.authorizationCancelled &&
    squirrel.canRetryAuthorization(staged.archive, handoffIdentity)
  const retryingVerification = macHandoffCommitted() && !retryingAuthorization
  if (
    retryingVerification &&
    !squirrel?.canRetrySourceVerification(staged.archive, handoffIdentity)
  )
    return { ok: false, errorFallback: 'activation_recovery_required' }
  const writable = macInstallationWritability()
  if (writable === 'read-only') return { ok: false, errorFallback: 'preparation_read_only_volume' }
  if (!allowInteraction && (!retryingVerification || verification)) {
    if (writable === undefined) return { ok: false, errorFallback: 'preparation_probe_unavailable' }
    if (!writable) {
      logUpdateLine(log, '[update] macOS native preparation needs an explicit user action\n')
      return { ok: false, awaitingUser: true }
    }
  }
  const prepared = macPrepared
  if (!prepared?.receipt.matches(staged.meta, staged.archive))
    return { ok: false, error: NO_STAGED_UPDATE }
  const installation = new InstallationProgress(
    (progress) => onProgress({ ...progress, phase: 'preparing' }),
    signal,
    (event) =>
      logUpdateEvent(log, {
        ...event,
        updateId: staged.meta.id,
        attemptId: event.updateId,
        fromVersion: app.getVersion(),
        toVersion: `${staged.meta.version}-${staged.meta.build_number}`,
      })
  )
  let pendingRefusal: ActivationCandidateChanged | undefined
  try {
    installation.step('package')
    // A verification retry uses the already byte-bound native extraction.
    let frozen = prepared.receipt.archive
    if (!retryingVerification) {
      const startedAt = Date.now()
      frozen = await revalidateMacArchive(prepared, staged, installation, log, signal)
      await assertSquirrelPreparationSpace(
        frozen,
        prepared.receipt.expandedBytes,
        allowInteraction,
        staged.path,
        signal
      )
      logTiming(log, 'final ZIP and current source trust recheck', startedAt)
    }
    logUpdateEvent(log, {
      phase: 'macos-install',
      event: retryingVerification ? 'retry-native-source-verification' : 'reuse-prepared-archive',
      updateId: staged.meta.id,
    })
    // Background identity is byte-bound; native Squirrel must validate the actual
    // extracted ZIP before emitting update-downloaded. Never quit on this receipt.
    // The pinned feed verifies the full final ZIP before and during every transfer.
    // A receipt grants no installation authorization.
    signal?.throwIfAborted()
    const failureRecord =
      !retryingVerification && startup?.admission === 'failed' ? startup.evidence?.record : null
    let qualifyReplacement: Awaited<ReturnType<typeof macHandoffReplacement>> | undefined
    let retryQualification: Qualification | undefined
    signal.throwIfAborted()
    squirrel ??= new SquirrelInstallation(
      autoUpdater,
      squirrelHandoffPath(),
      (event, errorCode, requestId) => {
        logUpdateEvent(log, {
          phase: 'macos-install',
          event,
          errorCode,
          requestId,
          updateId: staged.meta.id,
          toVersion: staged.meta.version,
        })
        // A committed handoff whose native installer terminally fails will never relaunch
        // the target; drop the launch context so this live session recovers storage and
        // future updates instead of carrying a dead transaction.
        macLaunchCleanup = discardOnTerminalSquirrelFailure(event, macLaunchCleanup)
        if (event === 'native-error') activeMacFailure?.()
      },
      undefined,
      (identity, verifySource, retainPrivileged) =>
        bindSquirrelRequest(
          systemCacheDir(),
          resolveDesktopConfig(log).bundleId,
          resolve(dirname(process.execPath), '..', '..'),
          identity,
          app.getPath('appData'),
          verifySource,
          retainPrivileged && macLaunchObserver?.privilegedPreparation
            ? { probe: macLaunchObserver.privilegedPreparation, retain: retainPrivileged }
            : undefined,
          'before-publication'
        ),
      mutateMacRecord(squirrelHandoffPath(), () => {
        const qualification = retryQualification
        retryQualification = undefined
        qualification?.close()
      }),
      false,
      () => {
        const evidence = startup?.evidence
        if (
          startup?.admission !== 'failed' ||
          evidence?.home !== desktopHome() ||
          !evidence.record ||
          !sameRecord(squirrelHandoffPath(), evidence.record, TERMINAL_RECORD_LIMITS.handoff, [
            process.getuid!(),
          ])
        )
          return false
        const claim = qualifyReplacement?.()
        retryQualification = claim?.qualification
        if (!claim || claim.replacement === true) return claim?.replacement ?? false
        const { source, target, binding } = claim.replacement
        return { source, target, binding }
      },
      {
        commit(binding, admit) {
          if (!macLaunchObserver?.commitPrimary)
            throw new Error('Primary Squirrel installation admission unavailable')
          macLaunchObserver.commitPrimary(JSON.stringify(binding), admit)
        },
        quit: () => app.quit(),
      }
    )
    if (!retryingVerification) installation.step('helper')
    await squirrel.prepare(
      frozen,
      {
        ...handoffIdentity,
        at: Date.now(),
        state: 'requested',
      },
      async () => {
        const guard = await retryUpdate(() => authorizeActivation(staged.meta, log, signal), signal)
        // Take the native observation after the network request, then recheck its
        // file identities together with the old handoff under the record lock.
        if (failureRecord)
          qualifyReplacement = await macHandoffReplacement(
            failureRecord,
            log,
            true,
            startup?.reboundPreparation
          )
        return () => {
          signal.throwIfAborted()
          if (
            failureRecord &&
            !sameRecord(squirrelHandoffPath(), failureRecord, TERMINAL_RECORD_LIMITS.handoff, [
              process.getuid!(),
            ])
          )
            throw new SquirrelHandoffConflict('Squirrel handoff changed before publication')
          const current = readStagedRecord(retryingAuthorization === true)
          if (!current || !macArchiveReady(current, staged.meta))
            throw new Error('Staged artifact changed before native preparation')
          if (!allowInteraction) {
            const writable = macInstallationWritability()
            if (writable === undefined)
              throw new SquirrelPreparationProbeRetry('Mac installation writability is unavailable')
            if (writable === 'read-only') throw new Error('Mac installation volume is read-only')
            if (!writable)
              throw new SquirrelPreparationRequiresUser(
                'Mac native preparation requires user interaction'
              )
          }
          // Observe under the handoff lock and publish existing in-memory claims only after release.
          const allowed = previewCandidateAllowed(staged.meta, log)
          const rejectedPath = allowed ? rejectedUpdatePath() : undefined
          const pending = rejectedPath && unpublishedRejections.has(rejectedPath, staged.meta)
          const recorded =
            rejectedPath &&
            !pending &&
            rejections.rejectedRevision(
              rejections.load(rejectedPath, readRecord).state,
              staged.meta
            ) !== undefined
          guard()
          if (!allowed) throw new ActivationPolicyChanged()
          if (pending) {
            pendingRefusal = new ActivationCandidateChanged(
              'Candidate rejection is awaiting publication'
            )
            throw pendingRefusal
          }
          if (recorded)
            throw new ActivationCandidateChanged('Candidate was rejected before preparation', {
              recorded: true,
            })
        }
      },
      allowInteraction,
      undefined,
      macZipSourceVerifier(staged.meta, installation, log)
    )
    const readiness = macRestartReadiness(staged.meta)
    if (readiness === 'invalid') throw new SquirrelPreparationChanged('Mac prepared copy changed')
    if (readiness === 'probe-unavailable') {
      installation.finish('failed')
      return { ok: false, errorFallback: 'preparation_probe_unavailable' }
    }
    if (readiness !== 'ready') throw new Error('Mac update native readiness is required')
    installation.finish('handoff')
    return { ok: true, mode: 'auto' }
  } catch (error) {
    if (error instanceof SquirrelAuthorizationCancelled) {
      installation.finish('cancelled')
      return { ok: false, awaitingUser: true }
    }
    if (error instanceof SquirrelPreparationRequiresUser) {
      installation.finish('awaiting-user')
      logUpdateLine(log, '[update] macOS native preparation needs an explicit user action\n')
      return { ok: false, awaitingUser: true }
    }
    const cancelled =
      signal.aborted &&
      (!macHandoffCommitted() ||
        macHandoffReady() ||
        squirrel?.canRetrySourceVerification(staged.archive, handoffIdentity))
    installation.finish(cancelled ? 'cancelled' : 'failed')
    persistUpdateLog(`[update] native preparation failed: ${String(error)}\n`)
    if (error instanceof SquirrelPreparationChanged)
      return { ok: false, errorFallback: 'preparation_restart_required' }
    if (error instanceof SquirrelHandoffConflict)
      return { ok: false, error: String(error), errorFallback: 'activation_recovery_required' }
    if (error instanceof ActivationCandidateChanged)
      return await revokeMacCandidate(staged.meta, log, error, error === pendingRefusal)
    if (
      retryingAuthorization &&
      squirrel?.authorizationCancelled &&
      (error instanceof SquirrelPreparationProbeRetry ||
        retryableSquirrelObservation(error) ||
        transientUpdateFailure(error))
    )
      return { ok: false, awaitingUser: true }
    if (error instanceof PreparedArtifactChangedError) macPrepared = null
    if (cancelled) return { ok: false, cancelled: true }
    if (!macHandoffCommitted() && error instanceof SquirrelPreparationProbeRetry)
      return { ok: false, errorFallback: 'preparation_probe_unavailable' }
    if (error instanceof SquirrelSourceVerificationRetry)
      return { ok: false, errorFallback: 'install_notarization_indeterminate' }
    if (error instanceof UpdateVerifyError)
      return { ok: false, errorFallback: updateInstallFallback(error) }
    if (error instanceof UpdateArchiveLimitError)
      return { ok: false, errorFallback: 'install_archive_limit' }
    if (macHandoffCommitted() && !macHandoffReady())
      return {
        ok: false,
        errorFallback: squirrel?.canRetrySourceVerification(staged.archive, handoffIdentity)
          ? 'preparation_failed'
          : 'activation_recovery_required',
      }
    if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOSPC')
      return { ok: false, errorFallback: 'storage_exhausted' }
    return { ok: false, error: String(error) }
  } finally {
    installation.dispose()
    if (squirrel && !squirrel.committed) {
      squirrel.dispose()
      squirrel = null
    }
    await updateLog?.flush()
  }
}

async function revokeMacCandidate(
  candidate: LatestVersionMeta,
  log: LogSink,
  conflict: ActivationCandidateChanged,
  publishPending = false
): Promise<StartUpdateResult> {
  try {
    if (publishPending) readAdmissionRejections(rejectedUpdatePath(), candidate)
    else await discardRejectedUpdate(candidate, log, conflict)
    return { ok: false, errorFallback: 'activation_candidate_changed' }
  } catch (error) {
    log(`[update] candidate revocation failed: ${String(error)}\n`)
    return { ok: false, errorFallback: 'activation_recovery_required' }
  }
}

/** Prepare the current workbench for exit after the user confirms an already verified update. */
export async function installStagedUpdate(
  onProgress: (progress: UpdateProgress) => void,
  log: LogSink,
  signal?: AbortSignal,
  authorize?: (candidate: LatestVersionMeta) => Promise<() => void>,
  prepareLaunch?: (candidate: LatestVersionMeta) => Promise<SquirrelLaunchCleanup>
): Promise<StartUpdateResult> {
  if (process.platform !== MACOS_PLATFORM) return { ok: false, error: NO_STAGED_UPDATE }
  if (!authorize || !prepareLaunch) {
    log('[update] activation authorization and launch preparation are required\n')
    return { ok: false, errorFallback: 'activation_authorization_required' }
  }
  const staged = readReadyState()
  const receipt = macPrepared?.receipt
  if (!staged?.archive || !receipt || !macPreparationReady(staged.meta))
    return { ok: false, error: NO_STAGED_UPDATE }
  const installation = new InstallationProgress(onProgress, signal, (event) =>
    logUpdateEvent(log, {
      ...event,
      updateId: staged.meta.id,
      attemptId: event.updateId,
      fromVersion: app.getVersion(),
      toVersion: `${staged.meta.version}-${staged.meta.build_number}`,
    })
  )
  let handoffReady = false
  try {
    assertSquirrelInstallSpace(receipt.expandedBytes, squirrel?.preparedCandidate())
    installation.step('saving')
    macLaunchCleanup = await prepareLaunch(staged.meta)
    await commitWithActivation(
      () => authorize(staged.meta),
      (guard) => {
        signal?.throwIfAborted()
        guard()
        if (!macPreparationReady(staged.meta))
          throw new Error('Mac update native readiness was revoked')
      }
    )
    handoffReady = true
    installation.finish('handoff')
    return { ok: true, mode: 'auto' }
  } catch (error) {
    installation.finish(signal?.aborted && macHandoffReady() ? 'cancelled' : 'failed')
    persistUpdateLog(`[update] installation failed: ${String(error)}\n`)
    if (error instanceof ActivationCandidateChanged)
      return await revokeMacCandidate(staged.meta, log, error)
    if (!macHandoffReady()) return { ok: false, errorFallback: 'activation_recovery_required' }
    if (signal?.aborted) return { ok: false, cancelled: true }
    return { ok: false, error: String(error) }
  } finally {
    installation.dispose()
    if (!handoffReady) {
      macLaunchCleanup?.()
      macLaunchCleanup = undefined
    }
    await updateLog?.flush()
  }
}

export function initialUpdateSnapshot(log: LogSink, startup?: MacStartupAdmission): UpdateSnapshot {
  if (process.platform === MACOS_PLATFORM && app.isPackaged) {
    try {
      const handoff = readAdmittedMacHandoff(log, startup)
      if (handoff && startup?.admission === 'failed' && startup.preparationFinished) {
        // A confirmed cancellation releases the native handoff, not a prior online rejection.
        const staged = readStagedRecord()
        const matches =
          staged?.meta.id === handoff.candidate &&
          staged.meta.version === handoff.version &&
          staged.meta.build_number === handoff.buildNumber
        const recovery = decideUpdateRecovery({
          owner: 'released',
          successorEligibility:
            matches && isUpdateRejected(staged.meta) ? 'rejected' : 'unrejected',
        })
        if (recovery.action === 'check')
          return {
            phase: 'failed',
            currentVersion: app.getVersion(),
            errorOrigin: 'check',
            errorFallback: recovery.errorFallback,
          }
      }
      if (startup?.admission === 'failed' && !startup.preparationFinished)
        return {
          phase: 'failed',
          currentVersion: app.getVersion(),
          errorFallback: 'install_failed',
          errorOrigin: 'install',
        }
    } catch (error) {
      return {
        phase: 'failed',
        currentVersion: app.getVersion(),
        error: String(error),
        errorFallback: 'activation_recovery_required',
        errorOrigin: 'install',
      }
    }
  }
  const currentVersion = app.getVersion()
  const staged = readReadyState()
  if (staged) {
    const { buildNumber } = resolveDesktopConfig(log)
    // 暂存包必须仍然比正在运行的版本新：用户可能已经手动装了更新的构建，这时候再报
    // 「已就绪」就是在引导降级。过期的记录直接清掉，别让它一直躺在磁盘上。
    const newer = isNewerRelease(
      { version: currentVersion, buildNumber },
      { version: staged.meta.version, buildNumber: staged.meta.build_number }
    )
    if (newer === false) {
      log(
        `[update] dropped stale staged update ${staged.meta.version}-${staged.meta.build_number}\n`
      )
      dropStagedUpdate(staged, log)
    }
  }
  // Disk state is only a reusable payload. A fresh check/preparation must select
  // it before the UI offers installation, including after an older client failed.
  return { phase: 'idle', currentVersion }
}
