// Squirrel owns installation after checkForUpdates. There is no public cancellation API.
import { randomBytes, createHash } from 'node:crypto'
import { constants, lstatSync, realpathSync } from 'node:fs'
import { open, readdir, lstat } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'
import { createServer } from 'node:http'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { EventEmitter } from 'node:events'
import { isDeepStrictEqual } from 'node:util'
import { readRecord, uncertainRecordWriteCode, writeRecord } from './journal.ts'
import type { QualifiedRecordConsumer } from './journal.ts'
import { commitWithActivation, type HandoffAuthorization } from './update-authorization.ts'
import { assertSquirrelArchiveSize, MAX_SQUIRREL_ARCHIVE_BYTES } from './archive.ts'

const LOOPBACK = '127.0.0.1'
const HANDOFF_TIMEOUT_MS = 10 * 60_000
const AUTHORIZATION_STATUS_DOMAIN = 'NSOSStatusErrorDomain'
const AUTHORIZATION_CANCELLED_STATUS = -60006 // errAuthorizationCanceled
export const SQUIRREL_INTERACTION_HEADER = 'X-ScholarSeed-Update-Interaction'
const RECORD_MAX_BYTES = 4096
const TRANSIENT_READ_ERRORS = new Set(['EINTR', 'EAGAIN', 'EBUSY'])
const RETRYABLE_OBSERVATION_CODES = new Set([
  'EACCES',
  'EAGAIN',
  'EBUSY',
  'EINTR',
  'EIO',
  'EMFILE',
  'ENFILE',
  'ENOENT',
  'EPERM',
  'ERR_LEASE_BUSY',
  'ERR_RECORD_CHANGED',
  'ESTALE',
  'ETIMEDOUT',
])
export const UPDATE_STATE_DIRECTORY = 'updates'
const HANDOFF_FILE = 'squirrel.json'

export function squirrelHandoffRecordPath(home: string): string {
  return join(home, UPDATE_STATE_DIRECTORY, HANDOFF_FILE)
}

export function retryableSquirrelObservation(error: unknown): boolean {
  return RETRYABLE_OBSERVATION_CODES.has((error as NodeJS.ErrnoException | null)?.code ?? '')
}

export function retryableSquirrelCopyObservation(error: unknown): boolean {
  return (
    (error as NodeJS.ErrnoException | null)?.code !== 'ENOENT' &&
    retryableSquirrelObservation(error)
  )
}

export class SquirrelHandoffConflict extends Error {}
export function validSquirrelBundleId(bundle: string): boolean {
  return typeof bundle === 'string' && /^[A-Za-z0-9.-]+$/.test(bundle)
}
export function squirrelJobLabel(bundle: string, alternate = false): string {
  if (!validSquirrelBundleId(bundle)) throw new Error('Invalid application identifier')
  return alternate ? `${bundle}.ShipIt.next` : `${bundle}.ShipIt`
}

export function consumeSquirrelHandoff(
  consumer: QualifiedRecordConsumer,
  home: string,
  expected: Buffer,
  device: string,
  inode: string
): void {
  consumer.consume(squirrelHandoffRecordPath(home), expected, device, inode)
}

export interface SquirrelArchive {
  path: string
  sha512: string
  size: number
}
export interface SquirrelHandoff {
  alternate?: true
  version: string
  buildNumber: string
  candidate: string
  at: number
  state: 'requested' | 'downloaded' | 'installing' | 'failed'
  sourcePid?: number
  nativeRequest?: SquirrelNativeRequest
  binding?: SquirrelBinding
  /** The active launcher returned errAuthorizationCanceled before submitting ShipIt. */
  authorizationCancelled?: true
  previousAuthorizationCancellation?: SquirrelCancelledAuthorization
  // While native preparation is pending, remember which terminal native request
  // may still occupy ShipItState after an interruption.
  previousFailure?: SquirrelNativeRequest
}
export interface SquirrelBinding {
  schema: 1
  requestId: string
  candidate: string
  sha512: string
  size: number
}
export interface SquirrelCancelledAuthorization {
  sourcePid: number
  binding: SquirrelBinding
  alternate?: true
}

export function squirrelCancelledAuthorization(
  handoff: SquirrelHandoff | undefined
): SquirrelCancelledAuthorization | undefined {
  if (!handoff?.authorizationCancelled || !handoff.sourcePid || !handoff.binding) return
  return {
    sourcePid: handoff.sourcePid,
    binding: handoff.binding,
    ...(handoff.alternate ? { alternate: true } : {}),
  }
}
export function validSquirrelBinding(value: unknown): value is SquirrelBinding {
  if (!value || typeof value !== 'object') return false
  const binding = value as SquirrelBinding
  return (
    Object.keys(binding).length === 5 &&
    binding.schema === 1 &&
    typeof binding.requestId === 'string' &&
    /^[a-f0-9]{64}$/.test(binding.requestId) &&
    typeof binding.candidate === 'string' &&
    binding.candidate.length > 0 &&
    binding.candidate.length <= 512 &&
    typeof binding.sha512 === 'string' &&
    /^[a-f0-9]{128}$/.test(binding.sha512) &&
    Number.isSafeInteger(binding.size) &&
    binding.size > 0 &&
    binding.size <= MAX_SQUIRREL_ARCHIVE_BYTES
  )
}
export function sameSquirrelBinding(left: unknown, right: unknown): boolean {
  return (
    validSquirrelBinding(left) &&
    validSquirrelBinding(right) &&
    (['schema', 'requestId', 'candidate', 'sha512', 'size'] as const).every(
      (key) => left[key] === right[key]
    )
  )
}
export interface SquirrelNativeCapture {
  path: string
  parent: { dev: number; ino: number; uid: number }
  item: { dev: number; ino: number; uid: number }
}
export interface SquirrelPreparedCapture extends SquirrelNativeCapture {
  // Older Desktop handoffs lack this field and remain readable for startup recovery.
  contents?: SquirrelNativeCapture['item']
}

function sameDirectoryIdentity(
  expected: SquirrelNativeCapture['item'] | undefined,
  actual: SquirrelNativeCapture['item'] | undefined
): boolean {
  return (
    !!expected &&
    (['dev', 'ino', 'uid'] as const).every(
      (key) =>
        Number.isSafeInteger(expected[key]) && expected[key] >= 0 && expected[key] === actual?.[key]
    )
  )
}

export function squirrelCaptureMatches(
  expected: SquirrelNativeCapture,
  actual: SquirrelNativeCapture
): boolean {
  return (
    typeof expected?.path === 'string' &&
    expected.path === actual?.path &&
    sameDirectoryIdentity(expected.parent, actual.parent) &&
    sameDirectoryIdentity(expected.item, actual.item)
  )
}

function matchingPreparedCopy(
  prepared: SquirrelPreparedCapture | undefined
): SquirrelPreparedCapture | undefined {
  if (!prepared?.contents) return undefined
  const current = capturePreparedDirectory(realpathSync(prepared.path))
  if (
    squirrelCaptureMatches(prepared, current) &&
    sameDirectoryIdentity(prepared.contents, current.contents)
  )
    return current
}

function ordinaryPreparationProof(
  prepared: SquirrelPreparedCapture | undefined
): boolean | undefined {
  try {
    return matchingPreparedCopy(prepared) !== undefined
  } catch (error) {
    return retryableSquirrelCopyObservation(error) ? undefined : false
  }
}

export function observeSquirrelPreparedCopy(
  prepared: SquirrelPreparedCapture | undefined
): SquirrelPreparedCapture | undefined {
  try {
    return matchingPreparedCopy(prepared)
  } catch {
    return undefined
  }
}

export function squirrelPreparedDevice(
  prepared: SquirrelPreparedCapture | undefined
): number | undefined {
  return observeSquirrelPreparedCopy(prepared)?.item.dev
}

export function squirrelBundleContentsPath(path: string, ...parts: string[]): string {
  return posix.join(path, 'Contents', ...parts)
}

export function capturePreparedDirectory(path: string): Required<SquirrelPreparedCapture> {
  const bundle = captureDirectory(path)
  const contents = captureDirectory(squirrelBundleContentsPath(path))
  if (!sameDirectoryIdentity(bundle.item, contents.parent))
    throw new Error('Squirrel prepared bundle changed during capture')
  return { ...bundle, contents: contents.item }
}

export function captureDirectory(path: string): SquirrelNativeCapture {
  const identity = (value: string) => {
    const info = lstatSync(value)
    // /Applications can be admin-group writable. Its exact identity, rather
    // than a private-cache permission policy, binds the replacement namespace.
    if (!info.isDirectory() || ![0, process.getuid!()].includes(info.uid))
      throw new Error('Unsafe Squirrel directory')
    return { dev: info.dev, ino: info.ino, uid: info.uid }
  }
  return { path, parent: identity(dirname(path)), item: identity(path) }
}

export interface SquirrelNativeRequest {
  source: SquirrelNativeCapture
  target: SquirrelNativeCapture
  prepared?: SquirrelPreparedCapture
  binding?: SquirrelBinding
}
export function validSquirrelNativeRequest(value: unknown): value is SquirrelNativeRequest {
  if (!value || typeof value !== 'object') return false
  if (
    (value as SquirrelNativeRequest).binding !== undefined &&
    !validSquirrelBinding((value as SquirrelNativeRequest).binding)
  )
    return false
  const keys = ['source', 'target']
  if ((value as SquirrelNativeRequest).prepared !== undefined) keys.push('prepared')
  return keys.every((key) => {
    const capture = (value as Record<string, SquirrelPreparedCapture>)[key]
    const parts: ('parent' | 'item' | 'contents')[] = ['parent', 'item']
    if (key === 'prepared' && capture?.contents !== undefined) parts.push('contents')
    return (
      capture &&
      typeof capture.path === 'string' &&
      capture.path.startsWith('/') &&
      parts.every((part) => {
        const identity = capture[part]
        return (
          identity &&
          ['dev', 'ino', 'uid'].every(
            (field) =>
              Number.isSafeInteger(identity[field as keyof typeof identity]) &&
              identity[field as keyof typeof identity] >= 0
          )
        )
      })
    )
  })
}
export interface SquirrelGrantPort {
  commit(binding: SquirrelBinding, admit: () => void): void
  quit(): void
}

export interface SquirrelUpdater extends Pick<EventEmitter, 'on' | 'once' | 'removeListener'> {
  setFeedURL(options: { url: string; headers?: Record<string, string> }): void
  checkForUpdates(): void
  readonly grant?: SquirrelGrantPort
}

/** A committed handoff was durably recorded as failed. */
export const SQUIRREL_HANDOFF_FAILED_EVENT = 'handoff-failed'
export type SquirrelLaunchCleanup = (outcome?: 'failed') => void

/**
 * A terminal native failure after handoff ends the launch transaction this process
 * owns; consume the launch-context discard so storage and future updates recover.
 */
export function discardOnTerminalSquirrelFailure(
  event: string,
  discard: SquirrelLaunchCleanup | undefined
): SquirrelLaunchCleanup | undefined {
  if (event !== SQUIRREL_HANDOFF_FAILED_EVENT || !discard) return discard
  discard('failed')
  return undefined
}

export function decodeSquirrelHandoff(bytes: Buffer): SquirrelHandoff {
  const value = JSON.parse(bytes.toString()) as SquirrelHandoff
  if (
    typeof value.version !== 'string' ||
    !/^[A-Za-z0-9.+_-]{1,128}$/.test(value.version) ||
    typeof value.buildNumber !== 'string' ||
    !/^[A-Za-z0-9.+_-]{1,128}$/.test(value.buildNumber) ||
    typeof value.candidate !== 'string' ||
    !value.candidate ||
    !Number.isSafeInteger(value.at) ||
    value.at < 0 ||
    (value.alternate !== undefined && value.alternate !== true) ||
    !['requested', 'downloaded', 'installing', 'failed'].includes(value.state) ||
    (value.sourcePid !== undefined &&
      (!Number.isSafeInteger(value.sourcePid) || value.sourcePid <= 0)) ||
    (value.nativeRequest !== undefined && !validSquirrelNativeRequest(value.nativeRequest)) ||
    (value.previousFailure !== undefined &&
      (!['requested', 'failed'].includes(value.state) ||
        value.nativeRequest !== undefined ||
        !validSquirrelNativeRequest(value.previousFailure) ||
        !validSquirrelBinding(value.previousFailure.binding))) ||
    (value.binding !== undefined &&
      (!validSquirrelBinding(value.binding) || value.binding.candidate !== value.candidate)) ||
    (value.authorizationCancelled !== undefined &&
      (value.authorizationCancelled !== true ||
        value.state !== 'failed' ||
        !value.sourcePid ||
        value.nativeRequest !== undefined ||
        !validSquirrelBinding(value.binding))) ||
    (value.previousAuthorizationCancellation !== undefined &&
      (!value.previousAuthorizationCancellation ||
        !['requested', 'failed'].includes(value.state) ||
        value.nativeRequest !== undefined ||
        !value.sourcePid ||
        !validSquirrelBinding(value.binding) ||
        !Number.isSafeInteger(value.previousAuthorizationCancellation.sourcePid) ||
        value.previousAuthorizationCancellation.sourcePid <= 0 ||
        (value.previousAuthorizationCancellation.alternate !== undefined &&
          value.previousAuthorizationCancellation.alternate !== true) ||
        !validSquirrelBinding(value.previousAuthorizationCancellation.binding))) ||
    (value.binding !== undefined &&
      value.nativeRequest !== undefined &&
      !sameSquirrelBinding(value.binding, value.nativeRequest.binding))
  )
    throw new Error('Invalid Squirrel handoff')
  return value
}

export function readSquirrelHandoff(path: string): SquirrelHandoff | null {
  try {
    return decodeSquirrelHandoff(readRecord(path, RECORD_MAX_BYTES))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    // An unreadable record is not proof that no installation is pending.
    throw error
  }
}

function unstartedSquirrelRequest(handoff: SquirrelHandoff): boolean {
  return (
    handoff.state === 'requested' &&
    !handoff.nativeRequest &&
    validSquirrelBinding(handoff.binding) &&
    handoff.binding.candidate === handoff.candidate
  )
}

function sameRequestedHandoff(
  requested: SquirrelHandoff | null,
  identity: SquirrelHandoff
): requested is SquirrelHandoff {
  return (
    !!requested &&
    unstartedSquirrelRequest(requested) &&
    requested.sourcePid === process.pid &&
    requested.at === identity.at &&
    requested.alternate === identity.alternate &&
    requested.candidate === identity.candidate &&
    requested.version === identity.version &&
    requested.buildNumber === identity.buildNumber &&
    sameSquirrelBinding(requested.binding, identity.binding)
  )
}

export function abandonedSquirrelRequest(
  handoff: SquirrelHandoff,
  legacyPublisherAbsent?: () => boolean
): boolean {
  if (!unstartedSquirrelRequest(handoff)) return false
  if (!handoff.sourcePid) return legacyPublisherAbsent?.() === true
  return squirrelPublisherExited(handoff.sourcePid)
}

export function squirrelPublisherExited(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

function replaceableHandoff(prior: SquirrelHandoff, allowInteraction: boolean): boolean {
  switch (prior.state) {
    case 'installing':
      return (
        allowInteraction &&
        sameSquirrelBinding(prior.binding, prior.nativeRequest?.binding) &&
        (!prior.sourcePid || squirrelPublisherExited(prior.sourcePid))
      )
    case 'downloaded':
      return !!prior.sourcePid && squirrelPublisherExited(prior.sourcePid)
    case 'requested':
      return prior.sourcePid ? abandonedSquirrelRequest(prior) : unstartedSquirrelRequest(prior)
    case 'failed':
      return true
    default:
      return false
  }
}

/** Serve a verified, pinned archive only to the capability supplied to Squirrel. */
export async function squirrelFeed(
  archive: SquirrelArchive,
  binding?: SquirrelBinding
): Promise<{
  url: string
  close: () => Promise<void>
}> {
  assertSquirrelArchiveSize(archive.size)
  if (
    binding &&
    (!validSquirrelBinding(binding) ||
      binding.size !== archive.size ||
      binding.sha512 !== archive.sha512.toLowerCase())
  )
    throw new Error('Squirrel feed binding differs from the verified ZIP')
  const file = await open(archive.path, constants.O_RDONLY | constants.O_NOFOLLOW)
  const workers = new Set<Promise<void>>()
  const streams = new Set<ReturnType<typeof file.createReadStream>>()
  const token = randomBytes(32).toString('hex')
  const feedPath = `/${token}/feed`
  const zipPath = `/${token}/application.zip`
  let host = ''
  const server = createServer((request, response) => {
    if (
      request.method !== 'GET' ||
      request.headers.host !== host ||
      request.headers.origin ||
      ![feedPath, zipPath].includes(request.url ?? '')
    ) {
      response.writeHead(404).end()
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    if (request.url === feedPath) {
      response.setHeader('Content-Type', 'application/json')
      response.end(
        JSON.stringify({
          url: `http://${host}${zipPath}`,
          name: binding && JSON.stringify(binding),
        })
      )
      return
    }
    // Ignore Range and send a complete 200 response. Every transfer verifies all bytes.
    const source = file.createReadStream({ start: 0, autoClose: false })
    streams.add(source)
    const hash = createHash('sha512')
    let size = 0
    let last: Buffer | undefined
    const verified = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length
        if (size > archive.size) return callback(new Error('Squirrel archive grew'))
        hash.update(chunk)
        if (last) this.push(last)
        last = chunk
        callback()
      },
      flush(callback) {
        if (size !== archive.size || hash.digest('hex') !== archive.sha512.toLowerCase())
          return callback(new Error('Squirrel archive changed'))
        // Withhold the final bytes until verification, including with Content-Length.
        if (last) this.push(last)
        callback()
      },
    })
    response.setHeader('Content-Type', 'application/zip')
    response.setHeader('Content-Length', archive.size)
    const work = pipeline(source, verified, response)
      .catch(() => response.destroy())
      .then(() => {
        streams.delete(source)
        workers.delete(work)
      })
    workers.add(work)
  })
  const close = async (): Promise<void> => {
    server.closeAllConnections()
    for (const stream of streams) stream.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await Promise.allSettled([...workers])
    await file.close()
  }
  try {
    const before = await file.stat()
    if (!before.isFile() || before.size !== archive.size || archive.size <= 0)
      throw new Error('Invalid Squirrel archive')
    const hash = createHash('sha512')
    for await (const chunk of file.createReadStream({ start: 0, autoClose: false }))
      hash.update(chunk)
    if (hash.digest('hex') !== archive.sha512.toLowerCase())
      throw new Error('Squirrel archive digest differs')
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, LOOPBACK, () => {
        server.removeListener('error', reject)
        resolve()
      })
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Squirrel feed unavailable')
    host = `${LOOPBACK}:${address.port}`
    return { url: `http://${host}${feedPath}`, close }
  } catch (error) {
    await close()
    throw error
  }
}

// Writers expose the exact serialized bytes before replacement, since a sync or unlock may throw.
type SquirrelRecordWrite = (handoff: SquirrelHandoff, onAttempt?: (bytes: Buffer) => void) => void
export type SquirrelRecordMutation = (operation: (write: SquirrelRecordWrite) => void) => void

export function squirrelRecordWriter(replace: (bytes: Buffer) => void): SquirrelRecordWrite {
  return (handoff, onAttempt) => {
    const bytes = Buffer.from(JSON.stringify(handoff) + '\n')
    if (bytes.length > RECORD_MAX_BYTES)
      throw new Error('Squirrel handoff exceeds its record limit')
    onAttempt?.(bytes)
    replace(bytes)
  }
}

function readPublishedHandoff(read: () => Buffer): Buffer {
  try {
    return read()
  } catch (error) {
    if (!TRANSIENT_READ_ERRORS.has((error as NodeJS.ErrnoException | null)?.code ?? '')) throw error
    // Repeat only the qualified observation. The publication itself is never replayed.
    return read()
  }
}

export class SquirrelSourceVerificationRetry extends Error {}
export class SquirrelPreparationRequiresUser extends Error {}
export class SquirrelAuthorizationCancelled extends Error {
  override name = 'SquirrelAuthorizationCancelled'
}
export class SquirrelPreparationProbeRetry extends Error {
  /** Only classify read failures before native authorization is published or after a confirmed rollback. */
  static fromObservation(error: unknown): unknown {
    return retryableSquirrelObservation(error)
      ? new SquirrelPreparationProbeRetry('Squirrel preparation could not be confirmed', {
          cause: error,
        })
      : error
  }
}
export class SquirrelPreparationChanged extends Error {}

// A bound denial from the helper or a change to the pinned request invalidates readiness.
// An unavailable helper supplies no readiness proof and may be checked again.
export type SquirrelPrivilegedPreparation = () => boolean | undefined
export type SquirrelPrivilegedProbe = (configuration: string) => boolean | 'invalid'

export type SquirrelSourceVerifier = (
  source: string,
  request: SquirrelNativeRequest
) => Promise<void>

export class SquirrelInstallation {
  private handedOff = false
  private downloaded = false
  private nativeFailed = false
  private installRequested = false
  private binding: SquirrelBinding | undefined
  private downloadedHandoff?: SquirrelHandoff
  private privilegedPreparation?: SquirrelPrivilegedPreparation
  private interactivePreparation = false
  private cancelledAuthorization?: SquirrelHandoff
  private detached = false
  private stopWaiting?: () => void
  private pendingVerification?: {
    identity: SquirrelHandoff
    source?: SquirrelNativeRequest
    bound?: SquirrelNativeRequest
    privileged?: SquirrelPrivilegedPreparation
  }
  private running: Promise<void> | null = null
  private readonly nativeError = (error: unknown): void => {
    if (this.detached) return
    this.nativeFailed = true
    // A feed initialization error before the retry publishes belongs to no new request.
    if (this.cancelledAuthorization) return
    if (this.handedOff) {
      const { code, domain } = (error as { code?: unknown; domain?: unknown } | undefined) ?? {}
      const beforeSubmission = Boolean(
        this.interactivePreparation &&
        this.running &&
        !this.installRequested &&
        domain === AUTHORIZATION_STATUS_DOMAIN &&
        code === AUTHORIZATION_CANCELLED_STATUS
      )
      const terminal = this.recordFailure(this.mutateRecord, beforeSubmission)
      if (terminal?.authorizationCancelled) {
        this.cancelledAuthorization = terminal
        this.diagnostic('authorization-cancelled')
        return
      }
      this.cancelledAuthorization = undefined
      this.diagnostic(
        'native-error',
        typeof code === 'number' && Number.isSafeInteger(code) ? String(code) : undefined
      )
      this.diagnostic(terminal ? SQUIRREL_HANDOFF_FAILED_EVENT : 'native-outcome-unknown')
    }
  }
  private recordFailure(
    mutate = this.mutateRecord,
    beforeSubmission = false
  ): SquirrelHandoff | null {
    this.nativeFailed = true
    this.pendingVerification = undefined
    try {
      let recorded: SquirrelHandoff | null = null
      mutate((write) => {
        const handoff = readSquirrelHandoff(this.recordPath)
        if (!handoff) throw new Error('Squirrel handoff missing')
        if (!sameSquirrelBinding(handoff.binding, this.binding))
          throw new Error('Squirrel handoff changed')
        if (handoff.state === 'installing') return
        const cancelled =
          beforeSubmission &&
          handoff.state === 'requested' &&
          handoff.sourcePid === process.pid &&
          !handoff.nativeRequest
        const failed: SquirrelHandoff = {
          ...handoff,
          state: 'failed',
          ...(cancelled ? { authorizationCancelled: true } : {}),
        }
        if (!cancelled) delete failed.authorizationCancelled
        write(failed)
        recorded = failed
      })
      return recorded
    } catch {
      // Keep the in-memory gate closed even if persistence fails.
      this.diagnostic('handoff-failure-write-failed')
      return null
    }
  }
  constructor(
    private readonly updater: SquirrelUpdater,
    private recordPath: string,
    private readonly diagnostic: (event: string, errorCode?: string, requestId?: string) => void,
    private readonly timeoutMs = HANDOFF_TIMEOUT_MS,
    private readonly bindNativeRequest?: (
      identity: SquirrelHandoff,
      verifySource?: SquirrelSourceVerifier,
      retainPrivileged?: (probe: SquirrelPrivilegedPreparation) => void
    ) => Promise<SquirrelNativeRequest>,
    private mutateRecord: SquirrelRecordMutation = (operation) =>
      operation(squirrelRecordWriter((bytes) => writeRecord(recordPath, bytes))),
    private requiresPromotion = false,
    private readonly mayReplaceHandoff?: (
      prior: SquirrelHandoff
    ) => boolean | SquirrelNativeRequest,
    private readonly nativeGrant: SquirrelGrantPort | undefined = updater.grant
  ) {
    // A late error revokes readiness without restoring candidate replacement.
    // The durable handoff remains consumed until startup reconciles the installed build.
    updater.on('error', this.nativeError)
  }
  get committed(): boolean {
    return this.handedOff
  }
  private get nativeReady(): boolean {
    return this.downloaded && !this.nativeFailed && !this.detached && !this.installRequested
  }
  get ready(): boolean {
    return this.nativeReady && !this.requiresPromotion
  }

  get failedPreparation(): boolean {
    return (
      this.handedOff &&
      this.nativeFailed &&
      !this.running &&
      !this.installRequested &&
      !this.cancelledAuthorization
    )
  }

  get requestBinding(): Readonly<SquirrelBinding> | undefined {
    return this.binding
  }

  get authorizationCancelled(): boolean {
    return this.cancelledAuthorization !== undefined
  }

  get installationRequested(): boolean {
    return this.installRequested
  }

  releaseFailedPreparation(handoff: SquirrelHandoff): boolean {
    if (
      !this.failedPreparation ||
      handoff.state !== 'failed' ||
      !sameSquirrelBinding(handoff.binding, this.binding)
    )
      return false
    this.updater.removeListener('error', this.nativeError)
    return true
  }

  preparedCandidate(): SquirrelPreparedCapture | undefined {
    if (!this.nativeReady) return undefined
    const request = readSquirrelHandoff(this.recordPath)?.nativeRequest
    return request && sameSquirrelBinding(request.binding, this.binding)
      ? request.prepared
      : undefined
  }

  private matchesPreparedCapture(request: SquirrelNativeRequest | undefined): boolean | undefined {
    if (!request || !isDeepStrictEqual(request, this.downloadedHandoff?.nativeRequest)) return false
    if (this.privilegedPreparation) return this.privilegedPreparation()
    return ordinaryPreparationProof(request.prepared)
  }

  matches(
    archive: SquirrelArchive,
    identity: Pick<SquirrelHandoff, 'candidate' | 'version' | 'buildNumber'>
  ): boolean {
    return this.preparationProof(archive, identity) === true
  }

  preparationProof(
    archive: SquirrelArchive,
    identity: Pick<SquirrelHandoff, 'candidate' | 'version' | 'buildNumber'>
  ): boolean | undefined {
    if (!this.nativeReady || !this.binding) return false
    const handoff = readSquirrelHandoff(this.recordPath)
    return (
      !!handoff &&
      handoff.state === 'downloaded' &&
      handoff.candidate === identity.candidate &&
      handoff.version === identity.version &&
      handoff.buildNumber === identity.buildNumber &&
      archive.size === this.binding.size &&
      archive.sha512.toLowerCase() === this.binding.sha512 &&
      validSquirrelNativeRequest(handoff.nativeRequest) &&
      sameSquirrelBinding(handoff.binding, this.binding) &&
      sameSquirrelBinding(handoff.nativeRequest.binding, this.binding) &&
      this.matchesPreparedCapture(handoff.nativeRequest)
    )
  }

  canRetrySourceVerification(
    archive: SquirrelArchive,
    identity: Pick<SquirrelHandoff, 'candidate' | 'version' | 'buildNumber'>,
    requested?: SquirrelHandoff | null
  ): boolean {
    const pending = this.pendingVerification?.identity
    return (
      !this.detached &&
      !this.nativeFailed &&
      !!pending?.binding &&
      pending.candidate === identity.candidate &&
      pending.version === identity.version &&
      pending.buildNumber === identity.buildNumber &&
      pending.binding.size === archive.size &&
      pending.binding.sha512 === archive.sha512.toLowerCase() &&
      (requested === undefined || sameRequestedHandoff(requested, pending))
    )
  }

  canRetryAuthorization(
    archive: SquirrelArchive,
    identity: Pick<SquirrelHandoff, 'candidate' | 'version' | 'buildNumber'>
  ): boolean {
    const cancelled = this.cancelledAuthorization
    return (
      !this.detached &&
      !!cancelled?.binding &&
      cancelled.candidate === identity.candidate &&
      cancelled.version === identity.version &&
      cancelled.buildNumber === identity.buildNumber &&
      cancelled.binding.size === archive.size &&
      cancelled.binding.sha512 === archive.sha512.toLowerCase()
    )
  }

  prepare(
    archive: SquirrelArchive,
    identity: SquirrelHandoff,
    authorize: HandoffAuthorization,
    allowInteraction = false,
    mayReplaceHandoff?: (prior: SquirrelHandoff) => boolean | SquirrelNativeRequest,
    verifySource?: SquirrelSourceVerifier
  ): Promise<void> {
    if (this.detached) return Promise.reject(new Error('Squirrel handoff detached'))
    if (this.running) return this.running
    if (this.matches(archive, identity)) return Promise.resolve()
    const pending = this.pendingVerification
    const retry =
      pending &&
      (pending.privileged || verifySource || (pending.bound && !pending.source)) &&
      this.canRetrySourceVerification(archive, identity)
    const retryAuthorization =
      allowInteraction && this.canRetryAuthorization(archive, identity)
        ? this.cancelledAuthorization
        : undefined
    if (this.handedOff && !retry && !retryAuthorization)
      return Promise.reject(new Error('Squirrel handoff already consumed'))
    this.running = (
      retry
        ? this.bindAndPublish(pending.identity, verifySource)
        : this.start(
            archive,
            identity,
            authorize,
            allowInteraction,
            mayReplaceHandoff,
            verifySource,
            retryAuthorization
          )
    )
      .catch((error) => {
        if (this.handedOff && !this.pendingVerification) this.nativeFailed = true
        throw error
      })
      .finally(() => {
        this.running = null
      })
    return this.running
  }

  private async bindAndPublish(
    identity: SquirrelHandoff,
    verifySource?: SquirrelSourceVerifier,
    isActive = () => true,
    onReady?: () => void
  ): Promise<void> {
    let captured: SquirrelNativeRequest | undefined
    let observingRequest = false
    try {
      this.diagnostic('handoff-binding-request')
      const pending = this.pendingVerification
      let privileged = pending?.privileged
      // Preserve the original ACK, state and helper scope across an inconclusive probe.
      observingRequest = true
      const nativeRequest = pending?.privileged
        ? pending.bound
        : await this.bindNativeRequest?.(
            identity,
            verifySource &&
              (async (source, request) => {
                if (pending?.source && !isDeepStrictEqual(request, pending.source))
                  throw new Error('Squirrel request changed before source verification retry')
                captured = request
                observingRequest = false
                await verifySource(source, request)
                observingRequest = true
              }),
            this.interactivePreparation
              ? (probe) => {
                  privileged = probe
                }
              : undefined
          )
      observingRequest = false
      if (!isActive()) return
      if (this.detached) throw new Error('Squirrel handoff detached')
      if (
        !nativeRequest ||
        !validSquirrelNativeRequest(nativeRequest) ||
        !sameSquirrelBinding(nativeRequest.binding, identity.binding) ||
        (verifySource && !captured && !pending?.privileged)
      )
        throw new Error('Squirrel request binding unavailable')
      if (pending?.bound && !isDeepStrictEqual(nativeRequest, pending.bound))
        throw new SquirrelPreparationChanged(
          'Squirrel request changed before prepared copy recheck'
        )
      if (this.nativeFailed) throw new Error('Squirrel native readiness revoked')
      this.mutateRecord((write) => {
        let requested: SquirrelHandoff | null
        try {
          requested = readSquirrelHandoff(this.recordPath)
        } catch (error) {
          // Only a previously bound request may retry this read before publication.
          throw pending?.bound ? SquirrelPreparationProbeRetry.fromObservation(error) : error
        }
        if (!sameRequestedHandoff(requested, identity))
          throw new Error('Squirrel handoff changed during request binding')
        const proof = privileged ? privileged() : ordinaryPreparationProof(nativeRequest.prepared)
        if (proof === undefined) {
          this.pendingVerification = {
            identity,
            source: captured ?? pending?.source,
            bound: nativeRequest,
            privileged,
          }
          throw new SquirrelPreparationProbeRetry('Squirrel prepared copy could not be confirmed')
        }
        if (!proof) {
          if (privileged)
            throw new SquirrelPreparationChanged('Privileged prepared copy is missing or changed')
          throw new Error('Squirrel prepared copy is missing or changed')
        }
        const downloadedHandoff: SquirrelHandoff = {
          ...identity,
          sourcePid: requested.sourcePid,
          nativeRequest,
          state: 'downloaded',
        }
        write(downloadedHandoff)
        this.downloadedHandoff = downloadedHandoff
        this.privilegedPreparation = privileged
      })
      this.pendingVerification = undefined
      this.downloaded = true
      this.diagnostic('handoff-downloaded')
      onReady?.()
    } catch (error) {
      if (!isActive()) return
      if (this.detached) throw new Error('Squirrel handoff detached')
      if (
        observingRequest &&
        this.pendingVerification?.bound?.prepared?.contents &&
        !this.nativeFailed &&
        retryableSquirrelCopyObservation(error)
      )
        error = new SquirrelPreparationProbeRetry('Squirrel request could not be rechecked', {
          cause: error,
        })
      if (error instanceof SquirrelPreparationProbeRetry && !this.nativeFailed) {
        this.diagnostic('handoff-preparation-probe-retry')
      } else if (
        error instanceof SquirrelSourceVerificationRetry &&
        captured &&
        !this.nativeFailed
      ) {
        this.pendingVerification ??= { identity, source: captured }
        this.diagnostic('handoff-source-verification-retry')
      } else {
        this.diagnostic('handoff-binding-failed')
        if (this.recordFailure()) this.diagnostic(SQUIRREL_HANDOFF_FAILED_EVENT)
      }
      throw error
    }
  }

  private async start(
    archive: SquirrelArchive,
    identity: SquirrelHandoff,
    authorize: HandoffAuthorization,
    allowInteraction: boolean,
    mayReplaceHandoff?: (prior: SquirrelHandoff) => boolean | SquirrelNativeRequest,
    verifySource?: SquirrelSourceVerifier,
    retryAuthorization?: SquirrelHandoff
  ): Promise<void> {
    this.nativeFailed = false
    this.interactivePreparation = allowInteraction
    identity = {
      ...identity,
      binding: {
        schema: 1,
        requestId: randomBytes(32).toString('hex'),
        candidate: identity.candidate,
        sha512: archive.sha512.toLowerCase(),
        size: archive.size,
      },
    }
    const feed = await squirrelFeed(archive, identity.binding)
    try {
      if (this.detached) throw new Error('Squirrel handoff detached')
      let initializationFailed = false
      const failedInitialization = (): void => {
        initializationFailed = true
      }
      this.updater.on('error', failedInitialization)
      try {
        this.updater.setFeedURL(
          allowInteraction
            ? { url: feed.url, headers: { [SQUIRREL_INTERACTION_HEADER]: '1' } }
            : { url: feed.url }
        )
      } finally {
        this.updater.removeListener('error', failedInitialization)
      }
      if (initializationFailed) throw new Error('Squirrel initialization failed')
      let completion: Promise<void> | undefined
      await commitWithActivation(authorize, (guard) => {
        if (this.nativeFailed || this.detached) throw new Error('Squirrel initialization failed')
        this.mutateRecord((write) => {
          const prior = readSquirrelHandoff(this.recordPath)
          if (retryAuthorization) {
            // AuthorizationCreate cancelled before ShipIt was submitted. Keep this
            // process as the owner and retain its ungranted binding until the fresh request binds.
            if (
              this.cancelledAuthorization !== retryAuthorization ||
              !isDeepStrictEqual(prior, retryAuthorization)
            )
              throw new SquirrelHandoffConflict('Cancelled authorization handoff changed')
            guard()
            const { authorizationCancelled: _cancelled, ...request } = retryAuthorization
            write({
              ...request,
              binding: identity.binding,
              at: identity.at,
              state: 'requested',
              previousAuthorizationCancellation: squirrelCancelledAuthorization(retryAuthorization),
            })
            this.cancelledAuthorization = undefined
            return
          }
          if (!prior && mayReplaceHandoff)
            throw new SquirrelHandoffConflict('Squirrel handoff disappeared')
          let replacement: boolean | SquirrelNativeRequest | undefined
          if (prior) {
            const replaceable =
              prior.state === 'failed' ||
              (prior.state === 'installing' &&
                !!prior.nativeRequest &&
                sameSquirrelBinding(prior.binding, prior.nativeRequest.binding)) ||
              (prior.state === 'downloaded' &&
                !!prior.sourcePid &&
                squirrelPublisherExited(prior.sourcePid)) ||
              (unstartedSquirrelRequest(prior) &&
                (!prior.sourcePid || abandonedSquirrelRequest(prior)))
            replacement =
              replaceable &&
              (this.mayReplaceHandoff
                ? this.mayReplaceHandoff(prior)
                : replaceableHandoff(prior, allowInteraction) && mayReplaceHandoff?.(prior))
            if (!replacement || (prior.state === 'installing' && replacement === true))
              throw new SquirrelHandoffConflict('Squirrel handoff already exists')
          }
          guard()
          const requested: SquirrelHandoff = {
            ...identity,
            state: 'requested',
            sourcePid: process.pid,
          }
          if (typeof replacement === 'object') requested.previousFailure = replacement
          // The Desktop record can be replaced before Squirrel writes its new plist.
          const previousCancellation =
            squirrelCancelledAuthorization(prior ?? undefined) ??
            prior?.previousAuthorizationCancellation
          if (previousCancellation)
            requested.previousAuthorizationCancellation = previousCancellation
          write(requested)
        })
        this.binding = identity.binding
        this.handedOff = true
        this.diagnostic('handoff-requested', undefined, identity.binding?.requestId)
        completion = new Promise<void>((resolve, reject) => {
          let settled = false
          const cleanup = (): void => {
            settled = true
            this.stopWaiting = undefined
            clearTimeout(timer)
            this.updater.removeListener('update-downloaded', downloaded)
            this.updater.removeListener('error', failed)
            this.updater.removeListener('update-not-available', unavailable)
          }
          const failed = (): void => {
            cleanup()
            // The lifetime error listener already recorded and reported this native error.
            reject(
              this.cancelledAuthorization
                ? new SquirrelAuthorizationCancelled('macOS update authorization was cancelled')
                : new Error('Squirrel reported an installation error')
            )
          }
          const unavailable = (): void => {
            cleanup()
            this.diagnostic('handoff-candidate-unavailable')
            if (this.recordFailure()) this.diagnostic(SQUIRREL_HANDOFF_FAILED_EVENT)
            reject(new Error('Squirrel candidate unavailable'))
          }
          const downloaded = (): void => {
            // ZIP verification has its own probe and ticket deadlines. The native
            // preparation deadline must not turn a slow ticket into a terminal error.
            if (verifySource) clearTimeout(timer)
            void this.bindAndPublish(
              identity,
              verifySource,
              () => !settled,
              () => {
                cleanup()
                resolve()
              }
            ).catch((error) => {
              if (settled) return
              cleanup()
              reject(error)
            })
          }
          const timer = setTimeout(() => {
            cleanup()
            this.diagnostic('handoff-timeout')
            if (this.recordFailure()) this.diagnostic(SQUIRREL_HANDOFF_FAILED_EVENT)
            reject(new Error('Squirrel installation outcome unknown'))
          }, this.timeoutMs)
          this.updater.once('error', failed)
          this.stopWaiting = () => {
            cleanup()
            reject(new Error('Squirrel handoff detached'))
          }
          this.updater.once('update-not-available', unavailable)
          this.updater.once('update-downloaded', downloaded)
          try {
            this.updater.checkForUpdates()
          } catch (error) {
            this.recordFailure()
            cleanup()
            reject(error)
          }
        })
      })
      await completion
    } finally {
      await feed.close()
    }
    if (!this.nativeReady) throw new Error('Squirrel installation outcome unknown')
  }
  dispose(): void {
    if (this.handedOff) throw new Error('Cannot dispose a consumed Squirrel handoff')
    this.updater.removeListener('error', this.nativeError)
  }
  detach(): void {
    this.detached = true
    this.updater.removeListener('error', this.nativeError)
    this.stopWaiting?.()
  }
  promoteTo(
    recordPath: string,
    mutateRecord: SquirrelRecordMutation,
    previous: SquirrelHandoff,
    guard: () => void,
    readPublished?: () => Buffer
  ): void {
    if (!this.requiresPromotion || this.recordPath === recordPath || !this.nativeReady)
      throw new Error('Squirrel successor is not ready for promotion')
    let attempted: Buffer | undefined
    let written = false
    try {
      mutateRecord((write) => {
        const current = readSquirrelHandoff(recordPath)
        const successor = readSquirrelHandoff(this.recordPath)
        if (
          !current ||
          current.state !== 'downloaded' ||
          current.sourcePid !== process.pid ||
          !isDeepStrictEqual(current, previous) ||
          !sameSquirrelBinding(current.binding, current.nativeRequest?.binding) ||
          !successor ||
          successor.state !== 'downloaded' ||
          successor.sourcePid !== process.pid ||
          !isDeepStrictEqual(successor, this.downloadedHandoff) ||
          !sameSquirrelBinding(successor.binding, this.binding) ||
          !sameSquirrelBinding(successor.nativeRequest?.binding, this.binding) ||
          current.alternate === successor.alternate ||
          current.binding!.requestId === successor.binding!.requestId ||
          !isDeepStrictEqual(current.nativeRequest?.target, successor.nativeRequest?.target)
        )
          throw new Error('Squirrel handoff changed before promotion')
        const proof = this.matchesPreparedCapture(successor.nativeRequest)
        if (proof === undefined)
          throw new SquirrelPreparationProbeRetry('Successor preparation probe unavailable')
        if (proof === false && this.privilegedPreparation)
          throw new SquirrelPreparationChanged('Privileged successor preparation changed')
        if (!proof) throw new Error('Squirrel successor preparation changed before promotion')
        guard()
        write(successor, (bytes) => {
          attempted = Buffer.from(bytes)
        })
        written = true
      })
    } catch (error) {
      const code = uncertainRecordWriteCode(error)
      if (!attempted || !code || !readPublished) throw error
      // A successful rename can precede a failed directory sync or lock release.
      // Keep the selected handle only after a qualified read of its exact bytes.
      let current: Buffer
      try {
        current = readPublishedHandoff(readPublished)
      } catch (readError) {
        this.diagnostic('handoff-promotion-requires-startup-reconciliation', code)
        throw new AggregateError([error, readError], 'Squirrel promotion could not be confirmed')
      }
      if (!current.equals(attempted)) throw error
      written = true
      this.diagnostic('handoff-promotion-observed-after-writer-error', code)
    }
    if (!written) throw new Error('Squirrel promotion was not published')
    this.recordPath = recordPath
    this.mutateRecord = mutateRecord
    this.requiresPromotion = false
  }
  quitAndInstall(
    assertAuthorized: () => void,
    selectedWriter?: (path: string) => SquirrelRecordMutation
  ): void {
    if (!this.ready) throw new Error('Squirrel installation is not ready')
    const grant = this.nativeGrant
    if (!grant) throw new Error('Native Squirrel installation admission unavailable')
    let claiming = false
    const mutate = selectedWriter?.(this.recordPath) ?? this.mutateRecord
    try {
      mutate((write) => {
        let handoff: SquirrelHandoff | null
        try {
          handoff = readSquirrelHandoff(this.recordPath)
        } catch (error) {
          throw SquirrelPreparationProbeRetry.fromObservation(error)
        }
        if (!handoff || handoff.state !== 'downloaded')
          throw new Error('Squirrel handoff is not downloaded')
        if (!validSquirrelBinding(handoff.binding)) throw new Error('Squirrel binding missing')
        if (
          !sameSquirrelBinding(handoff.binding, this.binding) ||
          !sameSquirrelBinding(handoff.nativeRequest?.binding, this.binding)
        )
          throw new Error('Squirrel request binding changed')
        grant.commit(handoff.binding, () => {
          // Native owns the coordinated state file. Check the private copy and the
          // grant here, after any wait for coordination, while holding both Desktop locks.
          let proof: boolean | undefined
          try {
            proof = this.matchesPreparedCapture(handoff.nativeRequest)
            if (proof) assertAuthorized()
          } catch (error) {
            throw SquirrelPreparationProbeRetry.fromObservation(error)
          }
          if (proof === undefined)
            throw new SquirrelPreparationProbeRetry('Squirrel preparation probe unavailable')
          if (!proof)
            throw new SquirrelHandoffConflict('Squirrel prepared copy changed before installation')
          claiming = true
          write({ ...handoff, state: 'installing', at: Date.now() })
          try {
            assertAuthorized()
          } catch (error) {
            // Native has not submitted its atomic write. Restore a retryable request.
            write(handoff)
            claiming = false
            throw SquirrelPreparationProbeRetry.fromObservation(error)
          }
        })
        this.installRequested = true
      })
    } catch (error) {
      if (!this.installRequested) {
        if (claiming && !(error instanceof SquirrelHandoffConflict)) this.recordFailure(mutate)
        throw error
      }
      this.diagnostic('handoff-lock-release-failed-after-native-grant')
    }
    this.diagnostic('quit-and-install')
    // Both slots have already committed their grant. Closing windows only exits.
    grant.quit()
  }
}

const SHIPIT_LOG_BYTES = 64 * 1024
const SHIPIT_LOG_FILES = 4
const collectedLogs = new Map<string, string>()

/** Copy only bounded log tails, never modify Squirrel's cache or installation state. */
export async function shipItDiagnostics(
  cache: string,
  bundle: string
): Promise<({ name: string; text: string } | { name: string; error: string })[]> {
  const slots = await Promise.all(
    [false, true].map((alternate) => {
      const directory = join(cache, squirrelJobLabel(bundle, alternate))
      return shipItSlotDiagnostics(directory, alternate).catch((error: NodeJS.ErrnoException) => [
        {
          name: alternate ? 'next/diagnostics' : 'primary/diagnostics',
          error: error.code ?? error.message,
        },
      ])
    })
  )
  return slots.flat()
}

async function shipItSlotDiagnostics(directory: string, alternate: boolean) {
  let names: string[]
  try {
    if (!(await lstat(directory)).isDirectory()) return []
    names = await readdir(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const candidates = await Promise.all(
    names
      .filter(
        (name) =>
          name === 'Squirrel_timing.log' ||
          /^ShipIt_(stdout|stderr)\.log(?:\.(?:[1-9][0-9]?|100))?$/.test(name)
      )
      .map(async (name) => {
        try {
          const info = await lstat(join(directory, name))
          return info.isFile() ? { name, mtime: info.mtimeMs } : null
        } catch {
          return null
        }
      })
  )
  const result: { name: string; text: string }[] = []
  for (const entry of candidates
    .filter((item) => item !== null)
    .sort(
      (a, b) =>
        Number(b.name === 'Squirrel_timing.log') - Number(a.name === 'Squirrel_timing.log') ||
        b.mtime - a.mtime
    )
    .slice(0, SHIPIT_LOG_FILES)) {
    const file = await open(join(directory, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const info = await file.stat()
      if (!info.isFile()) continue
      const buffer = Buffer.alloc(Math.min(info.size, SHIPIT_LOG_BYTES))
      const { bytesRead } = await file.read(
        buffer,
        0,
        buffer.length,
        Math.max(0, info.size - buffer.length)
      )
      const bytes = buffer.subarray(0, bytesRead)
      const key = join(directory, entry.name)
      const digest = createHash('sha256').update(bytes).digest('hex')
      if (collectedLogs.get(key) === digest) continue
      collectedLogs.set(key, digest)
      result.push({
        name: alternate ? `next/${entry.name}` : entry.name,
        text: bytes.toString('utf8'),
      })
    } finally {
      await file.close()
    }
  }
  return result
}
