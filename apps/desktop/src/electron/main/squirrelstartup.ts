// Read-only startup classification. None of these results authorize backend admission.
import { execFile, execFileSync } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import {
  constants,
  openSync,
  closeSync,
  fstatSync,
  readSync,
  lstatSync,
  realpathSync,
} from 'node:fs'
import { fileURLToPath } from 'node:url'
import { constants as osConstants } from 'node:os'
import { isDeepStrictEqual, promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import {
  captureDirectory,
  capturePreparedDirectory,
  observeSquirrelPreparedCopy,
  validSquirrelNativeRequest,
  retryableSquirrelCopyObservation,
  retryableSquirrelObservation,
  squirrelBundleContentsPath,
  SquirrelPreparationChanged,
  squirrelCaptureMatches,
  sameSquirrelBinding,
  squirrelJobLabel,
  squirrelPublisherExited,
  validSquirrelBinding,
  type SquirrelHandoff,
  type SquirrelCancelledAuthorization,
  type SquirrelNativeRequest,
  type SquirrelSourceVerifier,
  type SquirrelNativeCapture,
  type SquirrelPreparedCapture,
  type SquirrelPrivilegedPreparation,
  type SquirrelPrivilegedProbe,
} from './squirrel.ts'
import { BUILD_NUMBER_PATTERN, isNewerRelease } from './version.ts'
import { classifyMacosTrust, parseCodesignIdentity } from './codesign.ts'
import { captureRecord, sameRecord, type CapturedRecord } from './terminal.ts'

export const SQUIRREL_INSTALLATION_WINDOW_MS = 10 * 60_000
const NATIVE_SETTLE_TIMEOUT_MS = 5000
const NATIVE_SETTLE_INTERVAL_MS = 100
const PROBE_TIMEOUT_MS = 2000
const LOCKED_PROCESS_PROBE_TIMEOUT_MS = 250
const PROBE_MAX_BYTES = 1024 * 1024
const SHIPIT_NAME = 'ShipIt'
const SHIPIT_EXECUTABLE = ['Contents', 'Frameworks', 'Squirrel.framework', 'Resources', SHIPIT_NAME]
const SHIPIT_STATE = 'ShipItState.plist'
const PREPARATION_DIRECTORY = 'CandidatePreparation'

export function squirrelNativeRequestAbsent(
  cache: string,
  bundle: string,
  alternate = false
): boolean {
  if (!/^[A-Za-z0-9.-]+$/.test(bundle)) return false
  try {
    const owner = join(realpathSync(cache), squirrelJobLabel(bundle, alternate))
    try {
      const info = lstatSync(owner)
      if (
        !info.isDirectory() ||
        ![0, process.getuid!()].includes(info.uid) ||
        info.mode & UNSAFE_WRITE_MODE
      )
        return false
      lstatSync(join(owner, SHIPIT_STATE))
      return false
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
    }
  } catch {
    return false
  }
}

export function legacySquirrelPublisherAbsent(
  processes: string,
  pid: number,
  executable: string
): boolean {
  let current = false
  for (const line of processes.split(/\r?\n/)) {
    if (!line.trim()) continue
    const match = /^\s*(\d+)\s+(.+)$/.exec(line)
    if (!match) return false
    const name = basename(match[2])
    if (name === SHIPIT_NAME) return false
    if (name !== basename(executable)) continue
    if (Number(match[1]) !== pid) return false
    current = true
  }
  return current
}

export function inspectLegacySquirrelPublisher(): boolean {
  try {
    const inventory = execFileSync('/bin/ps', ['-ww', '-axo', 'pid=,comm='], {
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: PROBE_MAX_BYTES,
      encoding: 'utf8',
    })
    return legacySquirrelPublisherAbsent(inventory, process.pid, process.execPath)
  } catch {
    return false
  }
}
const SHIPIT_REQUEST_FLAGS = [
  'installationAuthorized',
  'launchAfterInstallation',
  'useUpdateBundleName',
]
const TERMINAL_ACK = '.scholarseed-prepare.plist'
const TERMINAL_ACK_LIMIT = 4096
const ROOT_FAILURE_RECEIPT_FIELDS = 7
// SSReadinessRepublishCancellation publishes this six-field schema-2 ACK.
const CANCELLATION_ACK_FIELDS = 6
const UNSAFE_WRITE_MODE = 0o022
const PRODUCT_CONFIG_BYTES = 64 * 1024
const SIGNATURE_TIMEOUT_MS = 30_000
const SOURCE_PRODUCT_CONFIG = ['Contents', 'Resources', 'product.json']
const run = promisify(execFile)
export type SquirrelStartupStatus = 'installing' | 'restoring' | 'failed' | 'unconfirmed'
export type SquirrelAdmission = 'allow' | 'exit' | 'failed' | 'superseded'

export async function verifySquirrelReplacement(
  application: string,
  bundle: string,
  team: string,
  build: string
): Promise<void> {
  const options = {
    timeout: SIGNATURE_TIMEOUT_MS,
    maxBuffer: PROBE_MAX_BYTES,
    encoding: 'utf8' as const,
  }
  await run(
    '/usr/bin/codesign',
    ['--verify', '--deep', '--strict', '--all-architectures', application],
    options
  )
  const identity = await run(
    '/usr/bin/codesign',
    ['--display', '--verbose=4', application],
    options
  )
  if (
    !classifyMacosTrust(parseCodesignIdentity(identity.stdout + '\n' + identity.stderr), {
      expectedBundleId: bundle,
      expectedTeamId: team,
      metaTeamId: team,
    }).trusted
  )
    throw new Error('Superseding application signature differs')
  const product = JSON.parse(
    readNativeRecord(join(application, ...SOURCE_PRODUCT_CONFIG), PRODUCT_CONFIG_BYTES).toString()
  )
  if (!BUILD_NUMBER_PATTERN.test(build) || product.build_number !== build)
    throw new Error('Superseding application build differs')
}

export function squirrelLaunchSuperseded(
  build: string,
  expected: { sourceBuild?: string; targetBuild: string }
): boolean {
  return (
    BUILD_NUMBER_PATTERN.test(build) &&
    BUILD_NUMBER_PATTERN.test(expected.sourceBuild ?? '') &&
    BUILD_NUMBER_PATTERN.test(expected.targetBuild) &&
    build > expected.sourceBuild! &&
    build > expected.targetBuild
  )
}

function squirrelProcessPaths(
  processes: string,
  uid: number,
  executables: readonly string[],
  refuseUnboundHelpers = false,
  knownHelperRunning?: () => void
): Set<string> | null {
  if (!processes.trim() || !executables.length || executables.some((path) => !isAbsolute(path)))
    return null
  const paths = new Set<string>()
  for (const line of processes.split(/\r?\n/)) {
    if (!line.trim()) continue
    const match = /^\s*(\d+)\s+(.+)$/.exec(line)
    if (!match) return null
    if (![0, uid].includes(Number(match[1]))) continue
    const path = match[2]
    if (executables.includes(path)) {
      knownHelperRunning?.()
      return null
    }
    if (refuseUnboundHelpers && basename(path) === SHIPIT_NAME) return null
    if (!isAbsolute(path)) {
      if (basename(path) === SHIPIT_NAME) return null
      continue
    }
    paths.add(path)
  }
  return paths
}

export async function squirrelHelpersAbsent(
  processes: string,
  uid: number,
  executables: readonly string[],
  canonicalize: (path: string) => Promise<string> = realpath,
  refuseUnboundHelpers = false,
  report?: (reason: string) => void
): Promise<boolean> {
  let reason = 'native-helper-status-unconfirmed'
  const paths = squirrelProcessPaths(processes, uid, executables, refuseUnboundHelpers, () => {
    reason = 'native-helper-running'
  })
  if (!paths) {
    report?.(reason)
    return false
  }
  for (const path of paths) {
    try {
      const canonical = await canonicalize(path)
      if (!isAbsolute(canonical) || executables.includes(canonical)) {
        report?.(isAbsolute(canonical) ? 'native-helper-running' : reason)
        return false
      }
    } catch {
      // A vanished or unreadable helper cannot be classified as another app's.
      if (basename(path) === SHIPIT_NAME) {
        report?.(reason)
        return false
      }
    }
  }
  return true
}

async function squirrelHelperPaths(executable: string, source?: string): Promise<string[]> {
  const executables = [executable]
  if (source) {
    // The bound candidate can own the helper during relaunch.
    const candidateHelper = join(source, ...SHIPIT_EXECUTABLE)
    executables.push(candidateHelper)
    try {
      executables.push(await realpath(candidateHelper))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return executables
}

export async function inspectSquirrelIdle(
  cache: string,
  bundle: string,
  application: string,
  handoff: SquirrelHandoff | null,
  verifyReplacement?: (application: string) => Promise<void>,
  requiredOutcome?:
    | 'cancelled-preparation'
    | 'failed-preparation'
    | 'failed-installation'
    | 'terminal-failure'
    | boolean
    | 'restored',
  orphanedLaunch?: {
    candidate: string
    alternate?: boolean
    observedLaunch(source: string, target: string, alternate: boolean): boolean
  },
  missingAcknowledgement?: () => boolean,
  retainCancellationScope?: (check: () => boolean) => void,
  report?: (reason: string) => void
): Promise<boolean> {
  const refused = (reason: string): false => {
    report?.(reason)
    return false
  }
  if (requiredOutcome === false) requiredOutcome = undefined
  if (requiredOutcome === true) requiredOutcome = 'cancelled-preparation'
  if (requiredOutcome === 'restored') requiredOutcome = 'failed-installation'
  if (process.platform !== 'darwin' || !process.getuid || !/^[A-Za-z0-9.-]+$/.test(bundle))
    return refused('native-inspection-scope-invalid')
  const uid = process.getuid()
  const alternate = handoff?.alternate ?? orphanedLaunch?.alternate ?? false
  const directory = join(cache, squirrelJobLabel(bundle, alternate))
  const snapshot = (owner = directory) => {
    const identity = (path: string) => {
      const info = lstatSync(path)
      if (!info.isDirectory() || ![0, uid].includes(info.uid) || info.mode & UNSAFE_WRITE_MODE)
        throw new Error('Unsafe Squirrel cache directory')
      return { dev: info.dev, ino: info.ino, uid: info.uid }
    }
    const cacheIdentity = identity(cache)
    let directoryIdentity: ReturnType<typeof identity> | null = null
    try {
      directoryIdentity = identity(owner)
      const statePath = join(owner, SHIPIT_STATE)
      const state = lstatSync(statePath)
      const bytes = readNativeRecord(statePath, PROBE_MAX_BYTES)
      return {
        identity: JSON.stringify({
          cacheIdentity,
          directoryIdentity,
          state: {
            dev: state.dev,
            ino: state.ino,
            uid: state.uid,
            mode: state.mode,
            size: state.size,
            mtime: state.mtimeMs,
            ctime: state.ctimeMs,
          },
        }),
        bytes,
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return { identity: JSON.stringify({ cacheIdentity, directoryIdentity }), bytes: null }
    }
  }
  try {
    if ((await realpath(cache)) !== cache) return refused('native-cache-path-changed')
    const target = await realpath(application)
    if (target !== application) return refused('installed-app-path-changed')
    const replacement = captureDirectory(target)
    const contents = captureDirectory(squirrelBundleContentsPath(target))
    const replacementStable = () =>
      isDeepStrictEqual(replacement, captureDirectory(target)) &&
      isDeepStrictEqual(contents, captureDirectory(squirrelBundleContentsPath(target)))
    if (!handoff && orphanedLaunch && orphanedLaunch.alternate === undefined) {
      const slots = [false, true].map((slot) => {
        const owner = join(cache, squirrelJobLabel(bundle, slot))
        return { slot, owner, before: snapshot(owner) }
      })
      const occupied = slots.filter(({ before }) => before.bytes)
      // Both slots inspect the same signed installation. Keep the signature
      // result scoped to this observation and recheck its directory identities.
      let verification: Promise<void> | undefined
      const verifyOnce = verifyReplacement
        ? () => (verification ??= verifyReplacement(target))
        : undefined
      // With no handoff, both slots must stay stable. The historical empty-state
      // path remains available when neither contains a native request.
      const outcomes = await Promise.all(
        (occupied.length ? occupied : slots.slice(0, 1)).map(({ slot }) =>
          inspectSquirrelIdle(
            cache,
            bundle,
            application,
            null,
            verifyOnce,
            requiredOutcome,
            occupied.length ? { ...orphanedLaunch, alternate: slot } : undefined
          )
        )
      )
      return (
        outcomes.filter(Boolean).length === 1 &&
        replacementStable() &&
        slots.every(({ owner, before }) => isDeepStrictEqual(before, snapshot(owner)))
      )
    }
    const native = handoff?.nativeRequest
    if (
      native &&
      (native.target.path !== target ||
        dirname(dirname(native.source.path)) !== directory ||
        !validSquirrelBinding(native.binding) ||
        !sameSquirrelBinding(handoff?.binding, native.binding) ||
        native.binding.candidate !== handoff?.candidate)
    )
      return refused('handoff-native-request-mismatch')
    const executables = await squirrelHelperPaths(
      await realpath(join(target, ...SHIPIT_EXECUTABLE)),
      native?.source.path
    )
    const before = snapshot()
    if (requiredOutcome && (!before.bytes || !native)) return refused('missing-native-state')
    const options = {
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: PROBE_MAX_BYTES,
      encoding: 'utf8' as const,
    }
    const helpersAbsent = async () => {
      const processes = await run('/bin/ps', ['-ww', '-axo', 'uid=,comm='], options)
      // Without a bound candidate, a user/root ShipIt may belong to this update.
      return squirrelHelpersAbsent(
        processes.stdout,
        uid,
        executables,
        undefined,
        handoff === null,
        report
      )
    }
    if (!(await helpersAbsent())) return false
    if (verifyReplacement) await verifyReplacement(target)
    let terminal: (() => boolean | Promise<boolean>) | undefined
    if (before.bytes) {
      if (!native && !orphanedLaunch) return refused('native-request-unbound')
      const conversion = run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], options)
      conversion.child.stdin?.end(before.bytes)
      const request = JSON.parse((await conversion).stdout)
      const source = resolve(fileURLToPath(request.updateBundleURL))
      if (request.bundleIdentifier !== bundle) return refused('native-bundle-mismatch')
      if (dirname(dirname(source)) !== directory) return refused('native-source-owner-mismatch')
      if (!validSquirrelBinding(request.binding)) return refused('invalid-request-binding')
      if (!SHIPIT_REQUEST_FLAGS.every((key) => typeof request[key] === 'boolean'))
        return refused('native-request-flags-invalid')
      if (resolve(fileURLToPath(request.targetBundleURL)) !== target)
        return refused('native-target-path-mismatch')
      if (native) {
        if (!sameSquirrelBinding(request.binding, native.binding))
          return refused('native-request-binding-mismatch')
        if (source !== native.source.path) return refused('native-source-path-mismatch')
        if (
          ((requiredOutcome === 'cancelled-preparation' ||
            requiredOutcome === 'failed-preparation') &&
            (request.installationAuthorized || request.launchAfterInstallation)) ||
          (requiredOutcome === 'failed-installation' &&
            (!request.installationAuthorized || !request.launchAfterInstallation)) ||
          (requiredOutcome === 'terminal-failure' &&
            request.installationAuthorized !== request.launchAfterInstallation) ||
          (request.installationAuthorized && !request.launchAfterInstallation)
        )
          return refused('native-installation-flags-mismatch')
        // Keep the historical failure bound to the original target.
        terminal =
          missingAcknowledgement ??
          (() =>
            readFailure(
              request.updateBundleURL,
              target,
              native,
              verifyReplacement ? replacement : undefined,
              requiredOutcome === 'cancelled-preparation' ? osConstants.errno.ECANCELED : undefined,
              retainCancellationScope
            ))
      } else {
        if (
          !orphanedLaunch ||
          !request.installationAuthorized ||
          !request.launchAfterInstallation ||
          request.binding.candidate !== orphanedLaunch.candidate
        )
          return false
        terminal = () => orphanedLaunch.observedLaunch(source, target, alternate)
      }
      if (!replacementStable()) return refused('installed-app-changed')
      if (!(await terminal())) return refused('native-terminal-proof-unconfirmed')
      if (!replacementStable()) return refused('installed-app-changed')
    }
    // Both branches retain native records. A failed request is terminal evidence,
    // not an invitation to replay installation or delete an unresolved request.
    if (!(await helpersAbsent())) return false
    if (terminal && !(await terminal())) return refused('native-terminal-proof-changed')
    const after = snapshot()
    const stable =
      before.identity === after.identity &&
      replacementStable() &&
      (before.bytes === null ? after.bytes === null : !!after.bytes?.equals(before.bytes))
    return stable || refused('native-snapshot-changed')
  } catch {
    return refused('native-inspection-unavailable')
  }
}

export interface FinishedSquirrelRequest {
  request: SquirrelNativeRequest
  recheck(stateSha256?: string): boolean
  ownerReleased?(rootFailureReceipt?: (descriptor: number) => boolean): boolean
}

// Only a root-owned denial can stand in for the root helper's private journal.
async function ownerFailureScope(
  ack: CapturedRecord,
  state: CapturedRecord,
  slot: string,
  request: SquirrelNativeRequest,
  log?: (line: string) => void
): Promise<{ matches: () => boolean; candidate: string } | undefined> {
  if (ack.snapshot.uid !== 0 || (ack.snapshot.mode & 0o7777) !== 0o644) return undefined
  const conversion = run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], {
    timeout: PROBE_TIMEOUT_MS,
    maxBuffer: TERMINAL_ACK_LIMIT,
    encoding: 'utf8',
  })
  conversion.child.stdin?.end(ack.bytes)
  const record = JSON.parse((await conversion).stdout)
  const proof = record.ownerFailure
  if (
    !proof ||
    typeof proof.candidate !== 'string' ||
    !isAbsolute(proof.candidate) ||
    resolve(proof.candidate) !== proof.candidate ||
    basename(proof.candidate) !== basename(request.source.path)
  )
    return undefined
  const original = JSON.parse(state.bytes.toString('utf8'))
  if (
    original.installationAuthorized !== false ||
    original.launchAfterInstallation !== false ||
    record.schema !== 1 ||
    record.ready !== false ||
    !Number.isSafeInteger(record.code) ||
    !record.code ||
    record.code === osConstants.errno.ECANCELED ||
    !sameSquirrelBinding(record.binding, request.binding) ||
    !isDeepStrictEqual(record.source, request.source) ||
    !isDeepStrictEqual(record.target, request.target)
  )
    return undefined
  if (Object.keys(record).length !== ROOT_FAILURE_RECEIPT_FIELDS) {
    log?.('[update] unexpected root ShipIt failure receipt field count\n')
    return undefined
  }
  const scope = () => {
    const { sha256, device, inode, uid, changed } = state.snapshot
    const parent = captureDirectory(slot).item
    return isDeepStrictEqual(proof, {
      state: { sha256, device, inode, uid, changed, parent },
      candidate: proof.candidate,
      sourceContents: captureDirectory(squirrelBundleContentsPath(request.source.path)).item,
      targetContents: captureDirectory(squirrelBundleContentsPath(request.target.path)).item,
    })
  }
  return scope() ? { matches: scope, candidate: proof.candidate } : undefined
}

/** Qualify the current native request, then an earlier request if publication was interrupted. */
export async function inspectFinishedSquirrelRequest(
  cache: string,
  bundle: string,
  application: string,
  handoff: SquirrelHandoff,
  mode: 'handoff' | 'failure' | 'cancellation' = 'handoff',
  log?: (line: string) => void,
  report?: (reason: string) => void
): Promise<FinishedSquirrelRequest | null> {
  const unavailable = (reason: string): null => {
    report?.(reason)
    return null
  }
  const { sourcePid } = handoff
  const owner = join(cache, squirrelJobLabel(bundle, handoff.alternate))
  const uid = process.getuid?.()
  const recoverFailure = mode === 'failure'
  const installing = handoff.state === 'installing'
  const abandonedPreparation = () => !!sourcePid && squirrelPublisherExited(sourcePid)
  // A native cancellation still needs an exited publisher when Desktop had
  // already recorded its intent to install.
  const publisherReleased = () =>
    (installing && mode !== 'cancellation') ||
    abandonedPreparation() ||
    (recoverFailure && handoff.state === 'failed')
  if (
    process.platform !== 'darwin' ||
    uid === undefined ||
    !/^[A-Za-z0-9.-]+$/.test(bundle) ||
    (mode === 'cancellation' &&
      !sameSquirrelBinding(handoff.binding, handoff.nativeRequest?.binding))
  )
    return unavailable('request-identity-unconfirmed')
  if (!publisherReleased())
    return unavailable(sourcePid ? 'publisher-exit-unconfirmed' : 'missing-publisher-pid')
  // ShipIt can publish before Desktop records the downloaded event. An older
  // request is only a fallback and must still match the native state on disk.
  const current =
    handoff.nativeRequest ??
    (['requested', 'failed'].includes(handoff.state)
      ? await bindSquirrelRequest(cache, bundle, application, handoff).catch(() => undefined)
      : undefined)
  const outcomes = {
    handoff: installing ? 'failed-installation' : 'cancelled-preparation',
    failure: installing ? 'terminal-failure' : 'failed-preparation',
    cancellation: 'cancelled-preparation',
  } as const
  const inspect = async (
    nativeRequest: SquirrelNativeRequest | undefined,
    expected: NonNullable<Parameters<typeof inspectSquirrelIdle>[5]>
  ): Promise<FinishedSquirrelRequest | null> => {
    try {
      if (!nativeRequest) return unavailable('missing-native-request')
      if (dirname(dirname(nativeRequest.source.path)) !== owner)
        return unavailable('native-owner-mismatch')
      const owners = [0, uid]
      const statePath = join(owner, SHIPIT_STATE)
      const ackPath = join(dirname(nativeRequest.source.path), TERMINAL_ACK)
      let state: CapturedRecord
      try {
        state = captureRecord(statePath, PROBE_MAX_BYTES, owners)
      } catch (error) {
        return unavailable(
          (error as NodeJS.ErrnoException).code === 'ENOENT'
            ? 'missing-native-state'
            : 'native-state-unreadable'
        )
      }
      const readAcknowledgement = () => {
        try {
          return captureRecord(ackPath, TERMINAL_ACK_LIMIT, owners)
        } catch (error) {
          if (recoverFailure && (error as NodeJS.ErrnoException).code === 'ENOENT') return null
          throw error
        }
      }
      let ack: CapturedRecord | null
      try {
        ack = readAcknowledgement()
      } catch (error) {
        return unavailable(
          (error as NodeJS.ErrnoException).code === 'ENOENT'
            ? 'missing-failure-receipt'
            : 'failure-receipt-unreadable'
        )
      }
      const acknowledgementMissing = () => readAcknowledgement() === null
      let cancellationScope: (() => boolean) | undefined
      if (!validSquirrelBinding(nativeRequest.binding))
        return unavailable('invalid-request-binding')
      const bound = {
        ...handoff,
        candidate: nativeRequest.binding.candidate,
        binding: nativeRequest.binding,
        nativeRequest,
      }
      let idleReason = 'native-idle-or-outcome-unconfirmed'
      if (
        !(await inspectSquirrelIdle(
          cache,
          bundle,
          application,
          bound,
          undefined,
          expected,
          undefined,
          ack ? undefined : acknowledgementMissing,
          (check) => {
            cancellationScope = check
          },
          (reason) => {
            idleReason = reason
          }
        ))
      )
        return unavailable(idleReason)
      const recheck = (stateSha256?: string): boolean => {
        try {
          return (
            publisherReleased() &&
            (!cancellationScope || cancellationScope()) &&
            (stateSha256 === state.snapshot.sha256 || (!!ack && stateSha256 === undefined)) &&
            sameRecord(statePath, state, PROBE_MAX_BYTES, owners) &&
            (ack
              ? sameRecord(ackPath, ack, TERMINAL_ACK_LIMIT, owners)
              : acknowledgementMissing()) &&
            squirrelCaptureMatches(
              nativeRequest.source,
              captureDirectory(nativeRequest.source.path)
            ) &&
            squirrelCaptureMatches(nativeRequest.target, captureDirectory(application))
          )
        } catch {
          return false
        }
      }
      if (!recheck(state.snapshot.sha256)) return unavailable('native-record-changed')
      const scope =
        !installing && recoverFailure && ack
          ? await ownerFailureScope(ack, state, owner, nativeRequest, log)
          : undefined
      const ownerReleased =
        scope && ack
          ? (rootFailureReceipt?: (descriptor: number) => boolean) => {
              if (!rootFailureReceipt) return false
              let descriptor: number | undefined
              try {
                descriptor = openSync(
                  ackPath,
                  constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW
                )
                const stat = fstatSync(descriptor, { bigint: true })
                if (
                  String(stat.dev) !== ack.snapshot.device ||
                  String(stat.ino) !== ack.snapshot.inode ||
                  String(stat.ctimeNs) !== ack.snapshot.changed ||
                  !rootFailureReceipt(descriptor)
                )
                  return false
                return (
                  (sourcePid === process.pid || abandonedPreparation()) &&
                  scope.matches() &&
                  restoredHelpersAbsent(
                    application,
                    nativeRequest.source.path,
                    uid,
                    scope.candidate
                  ) &&
                  recheck(state.snapshot.sha256) &&
                  scope.matches()
                )
              } catch {
                return false
              } finally {
                if (descriptor !== undefined) closeSync(descriptor)
              }
            }
          : undefined
      return { request: nativeRequest, recheck, ownerReleased }
    } catch {
      return unavailable('native-record-unreadable')
    }
  }
  return (
    (await inspect(current, outcomes[mode])) ??
    (recoverFailure && handoff.previousFailure
      ? await inspect(handoff.previousFailure, 'terminal-failure')
      : null)
  )
}

export async function inspectCancelledSquirrelPreparation(
  cache: string,
  bundle: string,
  application: string,
  handoff: SquirrelHandoff
): Promise<(() => boolean) | null> {
  if (!['requested', 'downloaded'].includes(handoff.state)) return null
  const proof = await inspectFinishedSquirrelRequest(cache, bundle, application, handoff)
  return proof ? () => proof.recheck() : null
}

/** An authorization cancellation occurs after the plist write, before launchd submission. */
export async function inspectSquirrelAuthorizationCancellation(
  cache: string,
  bundle: string,
  application: string,
  cancellation: SquirrelCancelledAuthorization,
  jobAbsent: (statePath: string) => boolean,
  current: { alternate?: true; allowCurrentPublisher?: boolean } = {}
): Promise<(() => boolean) | null> {
  const { sourcePid, binding, alternate } = cancellation
  const uid = process.getuid?.()
  const publisherReleased = () =>
    (current.allowCurrentPublisher && sourcePid === process.pid) ||
    squirrelPublisherExited(sourcePid)
  if (
    process.platform !== 'darwin' ||
    uid === undefined ||
    !/^[A-Za-z0-9.-]+$/.test(bundle) ||
    !validSquirrelBinding(binding) ||
    !publisherReleased()
  )
    return null
  try {
    const owner = join(cache, squirrelJobLabel(bundle, alternate))
    if (realpathSync(owner) !== owner || realpathSync(application) !== application) return null
    const directory = lstatSync(owner)
    if (
      !directory.isDirectory() ||
      ![0, uid].includes(directory.uid) ||
      (directory.mode & UNSAFE_WRITE_MODE) !== 0
    )
      return null
    const statePath = join(owner, SHIPIT_STATE)
    const otherState =
      alternate !== current.alternate
        ? join(cache, squirrelJobLabel(bundle, current.alternate), SHIPIT_STATE)
        : undefined
    const owners = [0, uid]
    const state = captureRecord(statePath, PROBE_MAX_BYTES, owners)
    const target = captureDirectory(application)
    const contents = captureDirectory(squirrelBundleContentsPath(application))
    const conversion = run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], {
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: PROBE_MAX_BYTES,
      encoding: 'utf8',
    })
    conversion.child.stdin?.end(state.bytes)
    const request = JSON.parse((await conversion).stdout)
    const source = fileURLToPath(request.updateBundleURL)
    if (
      request.bundleIdentifier !== bundle ||
      request.installationAuthorized !== false ||
      request.launchAfterInstallation !== false ||
      !sameSquirrelBinding(binding, request.binding) ||
      fileURLToPath(request.targetBundleURL) !== application ||
      resolve(source) !== source ||
      dirname(dirname(source)) !== owner
    )
      return null
    const recheck = (): boolean => {
      try {
        const currentOwner = lstatSync(owner)
        return (
          publisherReleased() &&
          (!otherState ||
            (squirrelNativeRequestAbsent(cache, bundle, current.alternate) &&
              jobAbsent(otherState))) &&
          currentOwner.dev === directory.dev &&
          currentOwner.ino === directory.ino &&
          currentOwner.uid === directory.uid &&
          currentOwner.mode === directory.mode &&
          squirrelCaptureMatches(target, captureDirectory(application)) &&
          squirrelCaptureMatches(contents, captureDirectory(contents.path)) &&
          jobAbsent(statePath) &&
          restoredHelpersAbsent(application, source, uid) &&
          sameRecord(statePath, state, PROBE_MAX_BYTES, owners)
        )
      } catch {
        return false
      }
    }
    return recheck() ? recheck : null
  } catch {
    return null
  }
}

export async function inspectRestoredSquirrelInstallation(
  cache: string,
  bundle: string,
  application: string,
  handoff: SquirrelHandoff,
  legacyPublisherAbsent?: () => boolean
): Promise<(() => boolean) | null> {
  if (handoff.state !== 'installing') return null
  const publisherAbsent = () =>
    handoff.sourcePid === undefined
      ? legacyPublisherAbsent?.() === true
      : squirrelPublisherExited(handoff.sourcePid)
  if (!publisherAbsent()) return null
  const contents = captureDirectory(squirrelBundleContentsPath(application))
  const proof = await inspectFinishedSquirrelRequest(cache, bundle, application, handoff)
  if (!proof) return null
  const recheck = () => {
    try {
      return (
        publisherAbsent() &&
        proof.recheck() &&
        squirrelCaptureMatches(contents, captureDirectory(contents.path)) &&
        restoredHelpersAbsent(application, proof.request.source.path, process.getuid!())
      )
    } catch {
      return false
    }
  }
  return recheck() ? recheck : null
}

// The async admission already inspected all processes. Bound the repeat scan under the
// handoff lock; a slow or unavailable process inventory leaves the previous request intact.
function restoredHelpersAbsent(
  application: string,
  source: string,
  uid: number,
  preparedCandidate?: string
): boolean {
  try {
    const candidate = join(source, ...SHIPIT_EXECUTABLE)
    const helpers = [realpathSync.native(join(application, ...SHIPIT_EXECUTABLE)), candidate]
    if (preparedCandidate) helpers.push(join(preparedCandidate, ...SHIPIT_EXECUTABLE))
    try {
      helpers.push(realpathSync.native(candidate))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const processes = execFileSync('/bin/ps', ['-ww', '-axo', 'uid=,comm='], {
      timeout: LOCKED_PROCESS_PROBE_TIMEOUT_MS,
      maxBuffer: PROBE_MAX_BYTES,
      encoding: 'utf8',
    })
    const paths = squirrelProcessPaths(processes, uid, helpers)
    if (!paths) return false
    for (const path of paths) {
      try {
        if (helpers.includes(realpathSync.native(path))) return false
      } catch {
        if (basename(path) === SHIPIT_NAME) return false
      }
    }
    return true
  } catch {
    return false
  }
}

export function squirrelAdmission(
  current: { version: string; buildNumber: string },
  handoff: SquirrelHandoff | null,
  status: SquirrelStartupStatus
): SquirrelAdmission {
  if (!handoff) return 'allow'
  const newer = isNewerRelease(current, handoff)
  if (newer === false) return 'allow'
  return newer === true &&
    status === 'failed' &&
    validSquirrelBinding(handoff.binding) &&
    handoff.binding.candidate === handoff.candidate
    ? 'failed'
    : 'exit'
}

function readNativeRecord(path: string, limit: number): Buffer {
  const descriptor = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  )
  try {
    const before = fstatSync(descriptor)
    if (
      !before.isFile() ||
      before.nlink !== 1 ||
      ![0, process.getuid!()].includes(before.uid) ||
      (before.mode & UNSAFE_WRITE_MODE) !== 0 ||
      before.size <= 0 ||
      before.size > limit
    )
      throw new Error('Unsafe native request record')
    const bytes = Buffer.alloc(before.size + 1)
    let length = 0
    while (length < bytes.length) {
      const count = readSync(descriptor, bytes, length, bytes.length - length, null)
      if (count === 0) break
      length += count
    }
    const after = fstatSync(descriptor)
    if (
      length !== before.size ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs
    )
      throw new Error('Native request changed during read')
    return bytes.subarray(0, length)
  } finally {
    closeSync(descriptor)
  }
}

export async function bindSquirrelRequest(
  cache: string,
  bundle: string,
  application: string,
  handoff: SquirrelHandoff,
  applicationSupport?: string,
  verifySource?: SquirrelSourceVerifier,
  privileged?: {
    probe: SquirrelPrivilegedProbe
    retain(check: SquirrelPrivilegedPreparation): void
  },
  ordinaryCopyCheck: 'observe' | 'before-publication' = 'observe'
): Promise<SquirrelNativeRequest> {
  if (!/^[A-Za-z0-9.-]+$/.test(bundle)) throw new Error('Invalid Squirrel request bundle')
  const owner = join(realpathSync(cache), squirrelJobLabel(bundle, handoff.alternate))
  const ownerInfo = lstatSync(owner)
  if (
    !ownerInfo.isDirectory() ||
    ![0, process.getuid!()].includes(ownerInfo.uid) ||
    ownerInfo.mode & UNSAFE_WRITE_MODE
  )
    throw new Error('Unsafe Squirrel request directory')
  const statePath = join(owner, SHIPIT_STATE)
  const owners = [0, process.getuid!()]
  const original = privileged ? captureRecord(statePath, PROBE_MAX_BYTES, owners) : undefined
  const bytes = original?.bytes ?? readNativeRecord(statePath, PROBE_MAX_BYTES)
  const conversion = run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], {
    timeout: PROBE_TIMEOUT_MS,
    maxBuffer: PROBE_MAX_BYTES,
    encoding: 'utf8',
  })
  conversion.child.stdin?.end(bytes)
  const state = JSON.parse((await conversion).stdout)
  if (
    !validSquirrelBinding(handoff.binding) ||
    handoff.binding.candidate !== handoff.candidate ||
    !sameSquirrelBinding(state.binding, handoff.binding)
  )
    throw new Error('Squirrel request artifact binding differs')
  if (state.bundleIdentifier !== bundle)
    throw new Error('Squirrel request bundle identifier differs')
  if (state.launchAfterInstallation !== false)
    throw new Error('Squirrel request launch flag differs')
  if (state.installationAuthorized !== false)
    throw new Error('Squirrel request installation authorization differs')
  const source = realpathSync(fileURLToPath(state.updateBundleURL))
  const target = realpathSync(fileURLToPath(state.targetBundleURL))
  if (
    dirname(dirname(source)) !== owner ||
    source !== resolve(fileURLToPath(state.updateBundleURL))
  )
    throw new Error('Squirrel request source differs')
  if (target !== realpathSync(application)) throw new Error('Squirrel request target differs')
  const nativeRequest = {
    source: captureDirectory(source),
    target: captureDirectory(target),
    binding: handoff.binding,
  }
  const product = JSON.parse(
    readNativeRecord(join(source, ...SOURCE_PRODUCT_CONFIG), PRODUCT_CONFIG_BYTES).toString()
  )
  const versionResult = run(
    '/usr/bin/plutil',
    ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', '-'],
    {
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: TERMINAL_ACK_LIMIT,
      encoding: 'utf8',
    }
  )
  versionResult.child.stdin?.end(
    readNativeRecord(squirrelBundleContentsPath(source, 'Info.plist'), PRODUCT_CONFIG_BYTES)
  )
  const version = await versionResult
  const scopeUnchanged = () => {
    const currentOwner = lstatSync(owner)
    return (
      currentOwner.dev === ownerInfo.dev &&
      currentOwner.ino === ownerInfo.ino &&
      currentOwner.uid === ownerInfo.uid &&
      currentOwner.mode === ownerInfo.mode &&
      squirrelCaptureMatches(nativeRequest.source, captureDirectory(source)) &&
      squirrelCaptureMatches(nativeRequest.target, captureDirectory(target))
    )
  }
  const requestUnchanged = () =>
    scopeUnchanged() && readNativeRecord(statePath, PROBE_MAX_BYTES).equals(bytes)
  if (version.stdout.trim() !== handoff.version || product.build_number !== handoff.buildNumber)
    throw new Error('Squirrel request candidate changed or differs')
  if (verifySource) {
    if (!requestUnchanged()) throw new Error('Squirrel request candidate changed or differs')
    await verifySource(source, nativeRequest)
  }
  let prepared: SquirrelPreparedCapture | undefined
  if (applicationSupport) {
    const ackPath = join(dirname(source), TERMINAL_ACK)
    if (process.getuid!() !== 0 && lstatSync(ackPath, { throwIfNoEntry: false })?.uid === 0) {
      if (ordinaryCopyCheck === 'before-publication' && (!privileged || !original))
        throw new SquirrelPreparationChanged(
          'Privileged Squirrel readiness requires its bound live probe'
        )
      if (privileged && original) {
        const ack = captureRecord(ackPath, TERMINAL_ACK_LIMIT, [0])
        const conversion = run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], {
          timeout: PROBE_TIMEOUT_MS,
          maxBuffer: TERMINAL_ACK_LIMIT,
          encoding: 'utf8',
        })
        conversion.child.stdin?.end(ack.bytes)
        const actual = JSON.parse((await conversion).stdout)
        const preparation = actual?.preparation
        const scope = { ...nativeRequest, preparation }
        const expected = { schema: 1, ...scope, ready: true, code: 0 }
        if (
          typeof preparation !== 'string' ||
          !/^[a-f0-9]{64}$/.test(preparation) ||
          !isDeepStrictEqual(actual, expected)
        )
          throw new Error('Privileged Squirrel readiness does not match the native request')
        const configuration = JSON.stringify(scope)
        // The acknowledgement binds this helper's original request. Only its live
        // observation can establish the current state of the inaccessible private copy.
        privileged.retain(() => {
          let live: boolean | undefined
          try {
            const result = privileged.probe(configuration)
            if (result === true) live = true
            else if (result === 'invalid') live = false
          } catch {
            // The native query could not establish readiness on this attempt.
          }
          try {
            if (
              !sameRecord(ackPath, ack, TERMINAL_ACK_LIMIT, [0]) ||
              !sameRecord(statePath, original, PROBE_MAX_BYTES, owners) ||
              !scopeUnchanged()
            )
              return false
            return live
          } catch (error) {
            // A failed read does not invalidate the pinned records. A negative helper
            // verdict or an observed structural/identity violation remains definitive.
            return live !== false && retryableSquirrelObservation(error) ? undefined : false
          }
        })
      }
    } else {
      prepared = await readPreparedCandidate(
        applicationSupport,
        bundle,
        nativeRequest,
        handoff.alternate,
        ordinaryCopyCheck
      )
    }
  }
  if (!requestUnchanged()) {
    throw new Error(
      verifySource
        ? 'Squirrel request changed during app verification'
        : 'Squirrel request candidate changed or differs'
    )
  }
  return prepared ? { ...nativeRequest, prepared } : nativeRequest
}

async function readPreparedCandidate(
  support: string,
  bundle: string,
  request: SquirrelNativeRequest,
  alternate: boolean | undefined,
  ordinaryCopyCheck: 'observe' | 'before-publication'
): Promise<SquirrelPreparedCapture | undefined> {
  try {
    const owner = join(realpathSync(support), squirrelJobLabel(bundle, alternate))
    const directory = join(owner, PREPARATION_DIRECTORY)
    for (const path of [owner, directory]) {
      const info = lstatSync(path)
      if (!info.isDirectory() || info.uid !== process.getuid!() || info.mode & UNSAFE_WRITE_MODE)
        return undefined
    }
    const bytes = readNativeRecord(join(directory, 'journal.plist'), PROBE_MAX_BYTES)
    const conversion = run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], {
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: PROBE_MAX_BYTES,
      encoding: 'utf8',
    })
    conversion.child.stdin?.end(bytes)
    const { schema, record } = JSON.parse((await conversion).stdout)
    if (
      schema !== '1' ||
      record?.state !== 'ready' ||
      record.failure ||
      record.ownership ||
      !sameSquirrelBinding(record.binding, request.binding) ||
      !squirrelCaptureMatches(record.source, request.source) ||
      !squirrelCaptureMatches(record.target, request.target)
    )
      return undefined
    const candidate = record.candidate
    if (!candidate?.contents || !validSquirrelNativeRequest({ ...request, prepared: candidate }))
      return undefined
    if (alternate && dirname(dirname(candidate.path)) !== directory) return undefined
    // Publication pins the journal's identities and observes the copy under the handoff lock.
    return ordinaryCopyCheck === 'before-publication'
      ? candidate
      : observeSquirrelPreparedCopy(candidate)
  } catch (error) {
    if (ordinaryCopyCheck === 'before-publication' && retryableSquirrelCopyObservation(error))
      throw error
    return undefined
  }
}

export async function readSquirrelFailure(
  source: string,
  application: string,
  expected?: SquirrelNativeRequest
): Promise<boolean> {
  return readFailure(source, application, expected)
}

async function readFailure(
  source: string,
  application: string,
  expected?: SquirrelNativeRequest,
  replacement?: SquirrelNativeCapture,
  failureCode?: number,
  retainCancellationScope?: (check: () => boolean) => void
): Promise<boolean> {
  let descriptor: number | undefined
  try {
    if (!expected || !validSquirrelBinding(expected.binding)) return false
    const path = fileURLToPath(source)
    const parent = realpathSync(dirname(path))
    const sourcePath = join(parent, basename(path))
    const targetPath = realpathSync(application)
    const expectedSource = captureDirectory(sourcePath)
    const expectedTarget = captureDirectory(targetPath)
    const parentInfo = lstatSync(parent)
    if (
      (parentInfo.mode & UNSAFE_WRITE_MODE) !== 0 ||
      ![0, process.getuid!()].includes(parentInfo.uid)
    )
      return false
    descriptor = openSync(
      join(parent, TERMINAL_ACK),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    )
    const before = fstatSync(descriptor)
    if (
      !before.isFile() ||
      before.nlink !== 1 ||
      ![0, process.getuid!()].includes(before.uid) ||
      (before.mode & UNSAFE_WRITE_MODE) !== 0 ||
      before.size <= 0 ||
      before.size > TERMINAL_ACK_LIMIT
    )
      return false
    const buffer = Buffer.alloc(before.size + 1)
    let length = 0
    while (length < buffer.length) {
      const count = readSync(descriptor, buffer, length, buffer.length - length, null)
      if (count === 0) break
      length += count
    }
    const bytes = buffer.subarray(0, length)
    const after = fstatSync(descriptor)
    if (
      bytes.length !== before.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ctimeMs !== after.ctimeMs
    )
      return false
    const conversion = run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], {
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: TERMINAL_ACK_LIMIT,
      encoding: 'utf8',
    })
    conversion.child.stdin?.end(bytes)
    const result = await conversion
    const record = JSON.parse(result.stdout)
    const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)
    const matches = (observed: typeof expectedSource, expected: typeof expectedSource) =>
      observed?.path === expected.path &&
      ['parent', 'item'].every((key) => {
        const part = key as 'parent' | 'item'
        return (
          observed[part]?.dev === expected[part].dev &&
          observed[part]?.ino === expected[part].ino &&
          observed[part]?.uid === expected[part].uid
        )
      })
    // Missing-copy cancellations bind both Contents directories. Retain that exact
    // scope for the synchronous handoff recheck after the async plist inspection.
    const captureWithContents = (path: string) => {
      const scope = capturePreparedDirectory(path)
      for (const part of [scope.parent, scope.item, scope.contents]) {
        if (!Object.values(part).every(Number.isSafeInteger))
          throw new Error('Unrepresentable native cancellation identity')
      }
      return scope
    }
    const cancellationScope =
      record.schema === 2
        ? () =>
            isDeepStrictEqual(record.source, captureWithContents(sourcePath)) &&
            isDeepStrictEqual(record.target, captureWithContents(targetPath))
        : undefined
    const valid =
      ((record.schema === 1 && !('contents' in record.source) && !('contents' in record.target)) ||
        (record.schema === 2 &&
          Object.keys(record).length === CANCELLATION_ACK_FIELDS &&
          record.code === osConstants.errno.ECANCELED)) &&
      record.ready === false &&
      Number.isSafeInteger(record.code) &&
      record.code !== 0 &&
      (failureCode === undefined || record.code === failureCode) &&
      sameSquirrelBinding(record.binding, expected.binding) &&
      matches(record.source, expectedSource) &&
      (replacement
        ? matches(expectedTarget, replacement) &&
          expectedTarget.path === expected.target.path &&
          same(expectedTarget.parent, expected.target.parent)
        : matches(record.target, expectedTarget)) &&
      matches(record.source, expected.source) &&
      matches(record.target, expected.target) &&
      same(expectedSource, captureDirectory(sourcePath)) &&
      same(expectedTarget, captureDirectory(targetPath)) &&
      (!cancellationScope || cancellationScope())
    if (valid && cancellationScope) retainCancellationScope?.(cancellationScope)
    return valid
  } catch {
    return false
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
  }
}
interface InstallationEvidence {
  application: string
  executable: string
  uid: number
  target: string
  processes: string
}

/** Evidence only changes the notice; version reconciliation owns successful admission. */
export function classifySquirrelStartup(
  handoff: SquirrelHandoff,
  evidence: InstallationEvidence,
  now: number
): SquirrelStartupStatus {
  if (handoff.state === 'failed')
    return validSquirrelBinding(handoff.binding) && handoff.binding.candidate === handoff.candidate
      ? 'failed'
      : 'unconfirmed'
  const age = now - handoff.at
  if (
    !['installing', 'downloaded'].includes(handoff.state) ||
    !Number.isSafeInteger(age) ||
    age < 0 ||
    age > SQUIRREL_INSTALLATION_WINDOW_MS
  )
    return 'unconfirmed'
  try {
    if (resolve(fileURLToPath(evidence.target.trim())) !== resolve(evidence.application))
      return 'unconfirmed'
  } catch {
    return 'unconfirmed'
  }
  const active = evidence.processes.split(/\r?\n/).some((line) => {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line)
    return (
      match !== null &&
      [0, evidence.uid].includes(Number(match[1])) &&
      match[2] === evidence.executable
    )
  })
  return active ? 'installing' : 'unconfirmed'
}

/** Wait for the launching native helper to exit; absence still grants nothing. */
export async function settleSquirrelStartup(
  probe: () => Promise<SquirrelStartupStatus>
): Promise<SquirrelStartupStatus> {
  const deadline = performance.now() + NATIVE_SETTLE_TIMEOUT_MS
  let status = await probe()
  while (['installing', 'restoring'].includes(status) && performance.now() < deadline) {
    await delay(NATIVE_SETTLE_INTERVAL_MS)
    status = await probe()
  }
  return status
}

export async function inspectSquirrelStartup(
  handoff: SquirrelHandoff,
  cache: string,
  bundle: string,
  application: string,
  inspectActivePreparation = false
): Promise<SquirrelStartupStatus> {
  if (handoff.state === 'failed')
    return validSquirrelBinding(handoff.binding) && handoff.binding.candidate === handoff.candidate
      ? 'failed'
      : 'unconfirmed'
  if (
    !inspectActivePreparation &&
    validSquirrelBinding(handoff.binding) &&
    handoff.binding.candidate === handoff.candidate &&
    ['requested', 'downloaded'].includes(handoff.state)
  )
    return 'failed'
  if (process.platform !== 'darwin' || !process.getuid || !/^[A-Za-z0-9.-]+$/.test(bundle))
    return 'unconfirmed'
  try {
    const directory = join(cache, squirrelJobLabel(bundle, handoff.alternate))
    const statePath = join(directory, SHIPIT_STATE)
    if (handoff.nativeRequest && dirname(dirname(handoff.nativeRequest.source.path)) !== directory)
      return 'unconfirmed'
    const options = {
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: PROBE_MAX_BYTES,
      encoding: 'utf8' as const,
    }
    const bytes = readNativeRecord(statePath, PROBE_MAX_BYTES)
    const conversion = run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], options)
    conversion.child.stdin?.end(bytes)
    const [state, processes] = await Promise.all([
      conversion,
      run('/bin/ps', ['-ww', '-axo', 'uid=,comm='], options),
    ])
    const executable = await realpath(join(application, ...SHIPIT_EXECUTABLE))
    const uid = process.getuid()
    const request = JSON.parse(state.stdout)
    const native = handoff.nativeRequest
    if (
      request.bundleIdentifier !== bundle ||
      (native &&
        (((native.binding || request.binding) &&
          !sameSquirrelBinding(native.binding, request.binding)) ||
          resolve(fileURLToPath(request.updateBundleURL)) !== native.source.path ||
          resolve(fileURLToPath(request.targetBundleURL)) !== native.target.path)) ||
      !readNativeRecord(statePath, PROBE_MAX_BYTES).equals(bytes)
    )
      return 'unconfirmed'
    if (
      native &&
      sameSquirrelBinding(handoff.binding, native.binding) &&
      (await readSquirrelFailure(request.updateBundleURL, application, native))
    ) {
      const executables = await squirrelHelperPaths(executable, native.source.path)
      return (await squirrelHelpersAbsent(processes.stdout, uid, executables))
        ? 'failed'
        : 'restoring'
    }
    const candidates = processes.stdout.split(/\r?\n/).flatMap((line) => {
      const match = /^\s*(\d+)\s+(.+)$/.exec(line)
      return match && [0, uid].includes(Number(match[1])) && match[2].endsWith('/ShipIt')
        ? [{ uid: Number(match[1]), path: match[2] }]
        : []
    })
    const canonical = await Promise.allSettled(
      candidates.map(async (candidate) => `${candidate.uid} ${await realpath(candidate.path)}`)
    )
    const observed = canonical.flatMap((entry) =>
      entry.status === 'fulfilled' ? [entry.value] : []
    )
    return classifySquirrelStartup(
      handoff,
      {
        application,
        executable,
        uid,
        target: request.targetBundleURL,
        processes: observed.join('\n'),
      },
      Date.now()
    )
  } catch {
    // Missing/stale native state, command failure and timeout never release the handoff.
    return 'unconfirmed'
  }
}
