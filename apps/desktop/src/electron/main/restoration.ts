import { createHash } from 'node:crypto'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'
import { lstatSync, readdirSync } from 'node:fs'
import { constants } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { ensureDirectories } from '../../../distribution/native/domains.cjs'
import type { DomainNative, Domains } from '../../../distribution/native/domains.cjs'
import { uncertainRecordWriteCode, type QualifiedRecordConsumer } from './journal.ts'
import {
  acquireUpdateLaunchRecordLock,
  consumeUpdateLaunchContext,
  decodeUpdateLaunch,
  updateLaunchContextPath,
  updateStorageIdentities,
  UPDATE_STORAGE_IDENTITY_SCHEMA,
} from './relaunch.ts'
import {
  consumeSquirrelHandoff,
  decodeSquirrelHandoff,
  squirrelHandoffRecordPath,
  type SquirrelHandoff,
  validSquirrelBinding,
} from './squirrel.ts'
import {
  captureRecord,
  inspectTerminalRecovery,
  INSPECTION_ERROR_CODES,
  inspectOrphanRecovery,
  verifyRetirementCapability,
  retirementOperation,
  orphanSource,
  observeAbsentRecord,
  verifyContextApplications,
  verifyContextProof,
  sameRecord,
  TERMINAL_RECORD_LIMITS,
  DISTRIBUTION_LANE,
  sameRepairSelection,
  type CapturedRecord,
  type RecordSnapshot,
  type TerminalRecoveryOptions,
  type RepairSelection,
} from './terminal.ts'
import { BUILD_NUMBER_PATTERN } from './version.ts'

const SCHEMA = 1
const KIND = 'mac-terminal-recovery'
const SELECTED_SCHEMA = 2
const SELECTED_KIND = 'mac-orphan-selection-recovery'
const CONTEXT_SCHEMA = 3
const CONTEXT_KIND = 'mac-context-recovery'
const DIRECTORY = 'terminal-recovery'
const INTENT_BYTES = 512 * 1024
const MARKER_BYTES = 4096
const REQUEST_ID = /^[a-f0-9]{64}$/
const PENDING_LIMIT = 128
const TEAM_ID = /^[A-Z0-9]{10}$/
const QUALIFICATION_ATTEMPTS = 3
const QUALIFICATION_RETRY_MS = 100
const retained: unknown[] = []

export interface RecoveryNative extends DomainNative {
  consumeAt(pin: unknown, name: string, bytes: Buffer, device: string, inode: string): void
}

export interface Qualification {
  observe(): string
  close(): void
  repair?(): void
}

export interface MaintenanceTools {
  native: RecoveryNative
  open(configuration: string): Qualification
}

async function qualify(
  tools: MaintenanceTools,
  configuration: string,
  parkingMayWrite?: () => void
) {
  for (let attempt = 1; ; attempt++) {
    try {
      const qualification = tools.open(configuration)
      parkingMayWrite?.()
      return qualification
    } catch (error) {
      const native = error as { code?: string; systemCode?: number }
      // The bridge reports OPEN before parking. Once any attempt reaches
      // parking or a later stage, a subsequent open failure cannot undo it.
      const beforeParking = ['ERR_TERMINAL_ARGUMENT', 'ERR_TERMINAL_BUSY', 'ERR_TERMINAL_OPEN']
      if (!beforeParking.includes(native.code ?? '')) parkingMayWrite?.()
      const busy =
        native.code === 'ERR_TERMINAL_OPEN' && native.systemCode === constants.errno.EWOULDBLOCK
      const parking =
        native.code === 'ERR_TERMINAL_PARK' &&
        [constants.errno.EBUSY, constants.errno.ESTALE].includes(native.systemCode ?? -1)
      if (!parkingMayWrite || attempt >= QUALIFICATION_ATTEMPTS || (!busy && !parking)) throw error
      await delay(QUALIFICATION_RETRY_MS)
    }
  }
}

export interface TerminalRestorationRuntime {
  platform: NodeJS.Platform
  uid: number
  load(directory: string): MaintenanceTools
  begin(native: DomainNative, coordinator: string, roots: string[]): Domains
  ensureLaunchDirectory(native: DomainNative, coordinator: string, directory: string): void
  verifyApplication(application: string, bundle: string, team: string): Promise<void>
}

export function ensureRepairLaunchDirectory(
  native: DomainNative,
  coordinator: string,
  directory: string
): void {
  native.release(native.pin(coordinator, true))
  ensureDirectories(native, coordinator, [directory])
}

export interface TerminalRestorationOptions extends TerminalRecoveryOptions {
  requestId: string
  recovery?: 'orphan' | 'retire'
}

const RESTORATION_CODES = [
  'unsupported_platform',
  'invalid_scope',
  'invalid_intent',
  'qualification_refused',
  'evidence_changed',
  'recovery_incomplete',
  'release_uncertain',
] as const
type RestorationCode = (typeof RESTORATION_CODES)[number]
const REPAIR_PHASES = [
  'directories',
  'qualification',
  'intent',
  'native-retirement',
  'desktop-retirement',
  'release-qualification',
] as const
export type RepairPhase = (typeof REPAIR_PHASES)[number]
const DIAGNOSTIC_CODES = new Set<string>([...RESTORATION_CODES, ...INSPECTION_ERROR_CODES])
const NATIVE_DIAGNOSTIC_CODES = new Set([
  'ERR_TERMINAL_ABANDON',
  'ERR_TERMINAL_ARGUMENT',
  'ERR_TERMINAL_BUSY',
  'ERR_TERMINAL_CLOSED',
  'ERR_TERMINAL_HANDLE',
  'ERR_TERMINAL_NATIVE',
  'ERR_TERMINAL_OBSERVATION',
  'ERR_TERMINAL_OPEN',
  'ERR_TERMINAL_PARK',
  'ERR_TERMINAL_RELEASE',
  'ERR_DOMAIN_CHANGED',
  'ERR_DOMAIN_RELEASE',
  'ERR_LEASE_BUSY',
  'ERR_LEASE_CHANGED',
  'ERR_LEASE_IN_USE',
  'ERR_LEASE_MAINTENANCE',
  'ERR_LEASE_MISSING',
  'ERR_LEASE_PERMISSION',
  'ERR_LEASE_RELEASE',
  'ERR_LEASE_RESULT_UNKNOWN',
  'ERR_LEASE_SYNC',
])
const SYSTEM_DIAGNOSTIC_CODES = new Set<number>(Object.values(constants.errno))

export class TerminalRestorationError extends Error {
  constructor(
    readonly code: RestorationCode,
    readonly mutationPerformed = false,
    readonly committed = false,
    readonly nativeCode?: string,
    readonly systemCode?: number,
    readonly phase?: RepairPhase
  ) {
    super(code)
    this.name = 'TerminalRestorationError'
  }
}

export function repairFailureEvidence(error: unknown) {
  const failure = error as Partial<TerminalRestorationError> | null
  return {
    code: failure?.code && DIAGNOSTIC_CODES.has(failure.code) ? failure.code : undefined,
    nativeCode:
      failure?.nativeCode && NATIVE_DIAGNOSTIC_CODES.has(failure.nativeCode)
        ? failure.nativeCode
        : undefined,
    systemCode:
      typeof failure?.systemCode === 'number' && SYSTEM_DIAGNOSTIC_CODES.has(failure.systemCode)
        ? failure.systemCode
        : undefined,
    phase: failure?.phase && REPAIR_PHASES.includes(failure.phase) ? failure.phase : undefined,
    mutationPerformed:
      typeof failure?.mutationPerformed === 'boolean' ? failure.mutationPerformed : undefined,
    committed: typeof failure?.committed === 'boolean' ? failure.committed : undefined,
  }
}

interface SavedRecord {
  bytes: string
  snapshot: RecordSnapshot
}

interface Intent {
  schema: number
  kind: string
  requestId: string
  options: Omit<TerminalRestorationOptions, 'toolDirectory'>
  context: SavedRecord | null
  selection?: RepairSelection
  handoff: SavedRecord | null
  product: SavedRecord
  proof: unknown
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([first], [second]) => first.localeCompare(second))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`
  const serialized = JSON.stringify(value)
  if (serialized === undefined) throw new TerminalRestorationError('invalid_intent')
  return serialized
}

function digest(value: Uint8Array): string {
  return createHash('sha256').update(value).digest('hex')
}

function stageMarker(
  intent: Intent,
  intentSha256: string,
  stage: 'context' | 'handoff' | 'committed'
): Buffer {
  return Buffer.from(
    canonical({
      schema: intent.schema,
      kind: intent.kind,
      requestId: intent.requestId,
      intentSha256,
      stage,
    }) + '\n'
  )
}

function saved(record: CapturedRecord): SavedRecord {
  return { bytes: record.bytes.toString('base64'), snapshot: record.snapshot }
}

function restored(record: SavedRecord, maximum: number, owners: readonly number[]): CapturedRecord {
  if (!record || typeof record.bytes !== 'string' || !record.snapshot)
    throw new TerminalRestorationError('invalid_intent')
  const bytes = Buffer.from(record.bytes, 'base64')
  if (
    !bytes.length ||
    bytes.length > maximum ||
    bytes.toString('base64') !== record.bytes ||
    digest(bytes) !== record.snapshot.sha256 ||
    record.snapshot.size !== bytes.length ||
    !owners.includes(record.snapshot.uid) ||
    typeof record.snapshot.device !== 'string' ||
    typeof record.snapshot.inode !== 'string' ||
    !/^\d+$/.test(record.snapshot.device) ||
    !/^\d+$/.test(record.snapshot.inode) ||
    typeof record.snapshot.modified !== 'string' ||
    typeof record.snapshot.changed !== 'string' ||
    !/^\d+$/.test(record.snapshot.modified) ||
    !/^\d+$/.test(record.snapshot.changed) ||
    !Number.isSafeInteger(record.snapshot.mode) ||
    Boolean(record.snapshot.mode & 0o022)
  )
    throw new TerminalRestorationError('invalid_intent')
  return { bytes, snapshot: record.snapshot }
}

function decodeProductPolicy(record: CapturedRecord): Record<string, unknown> {
  try {
    const policy: unknown = JSON.parse(record.bytes.toString('utf8'))
    if (!policy || typeof policy !== 'object' || Array.isArray(policy))
      throw new TerminalRestorationError('invalid_scope')
    return policy as Record<string, unknown>
  } catch (error) {
    if (error instanceof TerminalRestorationError) throw error
    throw new TerminalRestorationError('invalid_scope')
  }
}

function optionsWithoutTool(
  options: TerminalRestorationOptions
): Omit<TerminalRestorationOptions, 'toolDirectory'> {
  const { toolDirectory: _toolDirectory, ...scope } = options
  return scope
}

function proof(qualification: Qualification): unknown {
  const output = JSON.parse(qualification.observe())
  if (!output || output.schema !== SCHEMA || output.mode !== 'inspect' || !output.proof)
    throw new TerminalRestorationError('qualification_refused')
  return output.proof
}

function uncertain(error: unknown): boolean {
  return (
    uncertainRecordWriteCode(error) !== undefined ||
    (error as NodeJS.ErrnoException | null)?.code === 'ERR_TERMINAL_RELEASE'
  )
}

function optionalRecord(
  filename: string,
  maximum: number,
  owners: readonly number[]
): CapturedRecord | null {
  try {
    return captureRecord(filename, maximum, owners)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

function decodeIntent(
  record: CapturedRecord,
  options: TerminalRestorationOptions,
  uid: number
): Intent {
  const intent = JSON.parse(record.bytes.toString('utf8')) as Intent
  if (!intent || typeof intent !== 'object' || Array.isArray(intent))
    throw new TerminalRestorationError('invalid_intent')
  let validShape: boolean
  if (intent.context === null) {
    validShape =
      Object.keys(intent).sort().join(',') ===
        'context,handoff,kind,options,product,proof,requestId,schema,selection' &&
      intent.schema === SELECTED_SCHEMA &&
      intent.kind === SELECTED_KIND &&
      Boolean(options.selection) &&
      options.recovery !== undefined &&
      !options.contextRequest &&
      !!intent.handoff &&
      Boolean(intent.selection)
  } else if (intent.handoff === null) {
    validShape =
      Object.keys(intent).sort().join(',') ===
        'context,handoff,kind,options,product,proof,requestId,schema' &&
      intent.schema === CONTEXT_SCHEMA &&
      intent.kind === CONTEXT_KIND &&
      Boolean(options.contextRequest) &&
      options.recovery === 'orphan'
  } else {
    validShape =
      Object.keys(intent).sort().join(',') ===
        'context,handoff,kind,options,product,proof,requestId,schema' &&
      intent.schema === SCHEMA &&
      intent.kind === KIND &&
      !options.contextRequest
  }
  if (
    !validShape ||
    intent.requestId !== options.requestId ||
    canonical(intent.options) !== canonical(optionsWithoutTool(options))
  )
    throw new TerminalRestorationError('invalid_intent')
  if (intent.context) restored(intent.context, TERMINAL_RECORD_LIMITS.context, [uid])
  if (intent.handoff) restored(intent.handoff, TERMINAL_RECORD_LIMITS.handoff, [uid])
  restored(intent.product, TERMINAL_RECORD_LIMITS.product, [0, uid])
  return intent
}

export function pendingOrphanRecovery(
  scope: {
    application: string
    coordinator: string
    expectedTeam: string
    toolDirectory: string
    selection?: TerminalRecoveryOptions['selection']
  },
  uid: number
): TerminalRestorationOptions | null {
  const directory = join(
    dirname(updateLaunchContextPath(scope.coordinator, scope.application)),
    DIRECTORY
  )
  let names: string[]
  try {
    names = readdirSync(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  if (names.length > PENDING_LIMIT) throw new TerminalRestorationError('invalid_intent')
  const pending: TerminalRestorationOptions[] = []
  for (const name of names.filter((name) => name.endsWith('.intent'))) {
    const requestId = name.slice(0, -'.intent'.length)
    if (!REQUEST_ID.test(requestId)) throw new TerminalRestorationError('invalid_intent')
    const record = captureRecord(join(directory, name), INTENT_BYTES, [uid])
    const raw = JSON.parse(record.bytes.toString('utf8')) as Intent
    const options = { ...raw.options, toolDirectory: scope.toolDirectory }
    if (
      options.application !== scope.application ||
      options.coordinator !== scope.coordinator ||
      options.expectedTeam !== scope.expectedTeam ||
      options.requestId !== requestId ||
      options.recovery === undefined
    )
      continue
    decodeIntent(record, options, uid)
    const committed = optionalRecord(join(directory, `${requestId}.committed`), MARKER_BYTES, [uid])
    if (committed) {
      const expected = stageMarker(raw, digest(record.bytes), 'committed')
      if (!committed.bytes.equals(expected)) throw new TerminalRestorationError('invalid_intent')
      if (
        ![
          [
            updateLaunchContextPath(scope.coordinator, scope.application),
            TERMINAL_RECORD_LIMITS.context,
          ],
          [options.handoff, TERMINAL_RECORD_LIMITS.handoff],
        ].every(([filename, maximum]) => !optionalRecord(String(filename), Number(maximum), [uid]))
      )
        continue
      const nativeState = optionalRecord(options.nativeState, TERMINAL_RECORD_LIMITS.product, [uid])
      if (
        options.contextRequest?.authorized
          ? !!nativeState &&
            canonical(nativeState.snapshot) === canonical(options.contextRequest.state)
          : !nativeState
      )
        pending.push(options)
    } else pending.push(options)
  }
  if (pending.length > 1) throw new TerminalRestorationError('invalid_intent')
  const options = pending[0]
  if (!options) return null
  if (scope.selection) {
    const intent = decodeIntent(
      captureRecord(join(directory, `${options.requestId}.intent`), INTENT_BYTES, [uid]),
      options,
      uid
    )
    const selected = intent.context
      ? decodeUpdateLaunch(restored(intent.context, TERMINAL_RECORD_LIMITS.context, [uid]).bytes)
      : intent.selection!
    if (!sameRepairSelection(scope.selection, selected))
      throw new TerminalRestorationError('invalid_scope')
  }
  return options
}

function validateSelection(
  context: RepairSelection,
  handoff: SquirrelHandoff | null,
  options: TerminalRestorationOptions,
  uid: number
): void {
  if (
    context.uid !== uid ||
    context.application !== options.application ||
    squirrelHandoffRecordPath(context.home) !== options.handoff
  )
    throw new TerminalRestorationError('invalid_scope')
  if (handoff) {
    if (
      context.candidate !== handoff.candidate ||
      context.targetBuild !== handoff.buildNumber ||
      handoff.binding?.requestId !== options.requestId ||
      (options.recovery === undefined &&
        handoff.nativeRequest?.binding?.requestId !== options.requestId)
    )
      throw new TerminalRestorationError('invalid_scope')
    return
  }
  const binding = options.contextRequest?.binding
  if (
    options.recovery !== 'orphan' ||
    !validSquirrelBinding(binding) ||
    binding.requestId !== options.requestId ||
    binding.candidate !== context.candidate ||
    context.admittedHandoff !== undefined ||
    context.targetBuild <= context.sourceBuild
  )
    throw new TerminalRestorationError('invalid_scope')
}

export async function applyTerminalRecovery(
  options: TerminalRestorationOptions,
  runtime: TerminalRestorationRuntime,
  {
    requireIntent,
    automatic,
    onPhase,
  }: {
    requireIntent?: boolean
    automatic?: true
    onPhase?: (phase: RepairPhase) => void
  } = {}
) {
  if (runtime.platform !== 'darwin' || !Number.isSafeInteger(runtime.uid) || runtime.uid < 0)
    throw new TerminalRestorationError('unsupported_platform')
  for (const field of [
    'application',
    'coordinator',
    'handoff',
    'nativeState',
    'preparation',
    'cleanup',
    'toolDirectory',
  ] as const) {
    const value = options[field]
    if (
      typeof value !== 'string' ||
      !isAbsolute(value) ||
      normalize(value) !== value ||
      value.includes('\0')
    )
      throw new TerminalRestorationError('invalid_scope')
  }
  if (!REQUEST_ID.test(options.requestId) || !TEAM_ID.test(options.expectedTeam))
    throw new TerminalRestorationError('invalid_scope')
  if (options.recovery !== undefined && !['orphan', 'retire'].includes(options.recovery))
    throw new TerminalRestorationError('invalid_scope')
  if (automatic && options.recovery !== 'orphan')
    throw new TerminalRestorationError('invalid_scope')
  if (
    options.selection &&
    (options.recovery === undefined ||
      Object.keys(options.selection).sort().join(',') !== 'home,userData,workspace')
  )
    throw new TerminalRestorationError('invalid_scope')
  const contextPath = updateLaunchContextPath(options.coordinator, options.application)
  const recoveryDirectory = join(dirname(contextPath), DIRECTORY)
  const intentPath = join(recoveryDirectory, `${options.requestId}.intent`)
  const originalIntent = optionalRecord(intentPath, INTENT_BYTES, [runtime.uid])
  if (requireIntent && !originalIntent) throw new TerminalRestorationError('invalid_intent')
  let intent = originalIntent ? decodeIntent(originalIntent, options, runtime.uid) : undefined
  let contextRecord: CapturedRecord | null
  if (intent) {
    contextRecord = intent.context
      ? restored(intent.context, TERMINAL_RECORD_LIMITS.context, [runtime.uid])
      : null
  } else if (options.selection && options.recovery !== undefined) {
    contextRecord = optionalRecord(contextPath, TERMINAL_RECORD_LIMITS.context, [runtime.uid])
  } else {
    contextRecord = captureRecord(contextPath, TERMINAL_RECORD_LIMITS.context, [runtime.uid])
  }
  const contextRequest = options.contextRequest
  if (contextRequest && (!contextRecord || options.recovery !== 'orphan'))
    throw new TerminalRestorationError('invalid_scope')
  const handoffRecord = contextRequest
    ? null
    : intent
      ? restored(intent.handoff!, TERMINAL_RECORD_LIMITS.handoff, [runtime.uid])
      : captureRecord(options.handoff, TERMINAL_RECORD_LIMITS.handoff, [runtime.uid])
  const originalHandoff = handoffRecord ? decodeSquirrelHandoff(handoffRecord.bytes) : null
  const handoff =
    options.recovery === 'retire'
      ? { ...originalHandoff!, binding: retirementOperation(handoffRecord!.bytes) }
      : originalHandoff
  const productPath = join(options.application, 'Contents', 'Resources', 'product.json')
  const productRecord = intent
    ? restored(intent.product, TERMINAL_RECORD_LIMITS.product, [0, runtime.uid])
    : captureRecord(productPath, TERMINAL_RECORD_LIMITS.product, [0, runtime.uid])
  const policy = decodeProductPolicy(productRecord)
  const tools = runtime.load(options.toolDirectory)
  let context: RepairSelection
  if (contextRecord) {
    context = decodeUpdateLaunch(contextRecord.bytes)
    if (options.selection && !sameRepairSelection(options.selection, context))
      throw new TerminalRestorationError('invalid_scope')
  } else if (intent?.selection) {
    context = intent.selection
  } else {
    if (!options.selection || options.recovery === undefined || !handoff)
      throw new TerminalRestorationError('invalid_scope')
    for (const root of Object.values(options.selection))
      if (
        typeof root !== 'string' ||
        !isAbsolute(root) ||
        normalize(root) !== root ||
        root.includes('\0')
      )
        throw new TerminalRestorationError('invalid_scope')
    if (
      typeof policy.bundle_id !== 'string' ||
      typeof policy.build_number !== 'string' ||
      !BUILD_NUMBER_PATTERN.test(policy.build_number) ||
      !BUILD_NUMBER_PATTERN.test(handoff.buildNumber) ||
      (options.recovery !== 'retire' &&
        handoff.buildNumber <= policy.build_number &&
        !(
          handoff.buildNumber < policy.build_number &&
          handoff.state === 'failed' &&
          !handoff.nativeRequest
        ))
    )
      throw new TerminalRestorationError('invalid_scope')
    context = {
      schema: UPDATE_STORAGE_IDENTITY_SCHEMA,
      uid: runtime.uid,
      application: options.application,
      bundleId: policy.bundle_id,
      sourceBuild: policy.build_number,
      targetBuild: handoff.buildNumber,
      candidate: handoff.candidate,
      ...options.selection,
      identities: updateStorageIdentities(tools.native, [
        options.selection.home,
        options.selection.userData,
        options.selection.workspace,
      ]),
    }
  }
  validateSelection(context, handoff, options, runtime.uid)
  if (!contextRecord) {
    if (
      policy.bundle_id !== context.bundleId ||
      policy.build_number !== context.sourceBuild ||
      policy.expected_team_id !== options.expectedTeam ||
      policy.release_lane !== DISTRIBUTION_LANE
    )
      throw new TerminalRestorationError('invalid_scope')
  }
  if (options.selection && !sameRepairSelection(options.selection, context))
    throw new TerminalRestorationError('invalid_scope')
  const checkContext = () => {
    if (contextRecord) {
      if (!sameRecord(contextPath, contextRecord, TERMINAL_RECORD_LIMITS.context, [runtime.uid]))
        throw new TerminalRestorationError('evidence_changed')
    } else if (optionalRecord(contextPath, TERMINAL_RECORD_LIMITS.context, [runtime.uid]))
      throw new TerminalRestorationError('evidence_changed')
  }
  const verifyRepairContext = () => {
    if (
      !contextRequest ||
      !originalIntent ||
      optionalRecord(contextPath, TERMINAL_RECORD_LIMITS.context, [runtime.uid])
    ) {
      checkContext()
      return
    }
    const marker = captureRecord(
      join(recoveryDirectory, `${options.requestId}.context`),
      MARKER_BYTES,
      [runtime.uid]
    )
    const expected = stageMarker(intent!, digest(originalIntent.bytes), 'context')
    if (!marker.bytes.equals(expected)) throw new TerminalRestorationError('invalid_intent')
  }
  const checkContextRequest = (nativeConsumed: boolean) => {
    if (!contextRequest) return
    if (
      canonical(observeAbsentRecord(options.handoff, runtime.uid)) !==
        canonical(contextRequest.absentHandoff) ||
      canonical(observeAbsentRecord(contextRequest.otherSlot.path, runtime.uid)) !==
        canonical(contextRequest.otherSlot)
    )
      throw new TerminalRestorationError('evidence_changed')
    const state = optionalRecord(options.nativeState, TERMINAL_RECORD_LIMITS.product, [runtime.uid])
    if (
      state
        ? canonical(state.snapshot) !== canonical(contextRequest.state)
        : !nativeConsumed || contextRequest.authorized
    )
      throw new TerminalRestorationError('evidence_changed')
  }
  let qualification: Qualification | undefined
  let domains: Domains | undefined
  const pins: unknown[] = []
  let recordLock: unknown
  let writesStarted = Boolean(originalIntent)
  let nativeRetirementStarted = Boolean(originalIntent)
  let committed = false
  let failure: unknown
  let releaseUncertain = false
  let phase: RepairPhase = 'directories'
  const enterPhase = (next: RepairPhase) => {
    phase = next
    onPhase?.(next)
  }
  let result:
    | {
        schema: number
        mode: 'apply'
        outcome: 'recovered'
        requestId: string
        sourceBuild: string
        targetBuild: string
        candidate: string
        mutationPerformed: true
        installationPerformed: false
        executionAuthority: false
        startup: {
          application: string
          home: string
          userData: string
          workspace: string
          debugPort?: number
        }
        intent: string
      }
    | undefined
  try {
    enterPhase('directories')
    const launchDirectory = dirname(contextPath)
    let needsLaunchDirectory = false
    if (!contextRecord && options.selection) {
      try {
        lstatSync(options.coordinator)
        lstatSync(launchDirectory)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        needsLaunchDirectory = true
      }
    }
    if (needsLaunchDirectory) {
      await runtime.verifyApplication(options.application, context.bundleId, options.expectedTeam)
      // A created prefix may survive an interrupted directory preparation.
      writesStarted = true
      runtime.ensureLaunchDirectory(tools.native, options.coordinator, launchDirectory)
    }
    domains = runtime.begin(tools.native, options.coordinator, [
      ...new Set([
        context.home,
        context.userData,
        context.workspace,
        dirname(contextPath),
        // The home domain fences writers to updates/ even if the entire directory is missing.
        ...(contextRequest ? [] : [dirname(options.handoff)]),
      ]),
    ])
    domains.occupy()
    const contextPin = tools.native.pin(dirname(contextPath), false)
    pins.push(contextPin)
    const handoffPin = contextRequest
      ? undefined
      : tools.native.pin(dirname(options.handoff), false)
    if (handoffPin !== undefined) pins.push(handoffPin)
    recordLock = acquireUpdateLaunchRecordLock(tools.native, contextPin)
    enterPhase('qualification')
    if (contextRequest) {
      verifyRepairContext()
      checkContextRequest(!!intent)
      await verifyContextApplications(options, context, runtime)
      verifyRepairContext()
      checkContextRequest(!!intent)
    } else
      await runtime.verifyApplication(options.application, context.bundleId, options.expectedTeam)
    if (options.recovery === 'retire')
      await verifyRetirementCapability(options.application, runtime.uid)
    if (originalIntent) {
      if (!sameRecord(intentPath, originalIntent, INTENT_BYTES, [runtime.uid]))
        throw new TerminalRestorationError('invalid_intent')
    } else {
      checkContext()
      if (
        handoffRecord &&
        !sameRecord(options.handoff, handoffRecord, TERMINAL_RECORD_LIMITS.handoff, [runtime.uid])
      )
        throw new TerminalRestorationError('evidence_changed')
    }
    const source =
      contextRequest?.source ??
      (options.recovery !== undefined
        ? orphanSource(options, intent?.proof, runtime.uid)
        : handoff!.nativeRequest!.source.path)
    if (
      options.recovery === 'retire' &&
      handoff?.nativeRequest &&
      (handoff.nativeRequest.source.path !== source ||
        handoff.nativeRequest.target.path !== options.application)
    )
      throw new TerminalRestorationError('invalid_scope')
    qualification = await qualify(
      tools,
      JSON.stringify({
        schema: SCHEMA,
        cleanup: options.cleanup,
        preparation: options.preparation,
        source,
        target: options.application,
        state: options.nativeState,
        binding: contextRequest?.binding ?? handoff!.binding,
        ...(automatic ? { automatic } : {}),
        selection: {
          schema: context.schema,
          paths: [context.home, context.userData, context.workspace],
          identities: context.identities,
        },
        ...(contextRequest?.authorized
          ? { mode: 'restored' }
          : options.recovery !== undefined
            ? { mode: options.recovery, park: true, ...(intent ? { expected: intent.proof } : {}) }
            : {}),
      }),
      options.recovery === undefined
        ? undefined
        : () => {
            writesStarted = true
          }
    )
    let recoveryPin: unknown
    const currentProof = proof(qualification)
    if (contextRequest) verifyContextProof(currentProof, contextRequest, context)
    if (intent && canonical(currentProof) !== canonical(intent.proof))
      throw new TerminalRestorationError('evidence_changed')
    const verifyNative = () => {
      domains!.check()
      checkContextRequest(nativeRetirementStarted)
      if (canonical(proof(qualification!)) !== canonical(intent?.proof ?? currentProof))
        throw new TerminalRestorationError('evidence_changed')
      if (!sameRecord(productPath, productRecord, TERMINAL_RECORD_LIMITS.product, [0, runtime.uid]))
        throw new TerminalRestorationError('evidence_changed')
      domains!.check()
    }
    const verifySignature = async () => {
      if (contextRequest) await verifyContextApplications(options, context, runtime)
      else
        await runtime.verifyApplication(options.application, context.bundleId, options.expectedTeam)
      if (options.recovery === 'retire')
        await verifyRetirementCapability(options.application, runtime.uid)
      verifyNative()
    }
    const byteCheck = (
      filename: string,
      expected: CapturedRecord,
      maximum: number,
      missing: boolean
    ) => {
      const current = optionalRecord(filename, maximum, [runtime.uid])
      if (!current) {
        if (missing) return
        throw new TerminalRestorationError('evidence_changed')
      }
      if (
        !current.bytes.equals(expected.bytes) ||
        canonical(current.snapshot) !== canonical(expected.snapshot)
      )
        throw new TerminalRestorationError('evidence_changed')
    }
    if (!intent) {
      domains.checkWritable()
      checkContext()
      if (handoffRecord)
        byteCheck(options.handoff, handoffRecord, TERMINAL_RECORD_LIMITS.handoff, false)
      else checkContextRequest(false)
      let inspectionUncertainty: unknown
      try {
        const inspect =
          options.recovery !== undefined ? inspectOrphanRecovery : inspectTerminalRecovery
        if (!contextRequest)
          await inspect(options, {
            platform: runtime.platform,
            uid: runtime.uid,
            ...(!contextRecord ? { selection: context } : {}),
            verifyApplication: runtime.verifyApplication,
            probe: async () => {
              try {
                return proof(qualification!)
              } catch (error) {
                if (uncertain(error)) inspectionUncertainty = error
                throw error
              }
            },
          })
      } catch (error) {
        throw inspectionUncertainty ?? error
      }
      verifyNative()
      intent = {
        schema: contextRequest ? CONTEXT_SCHEMA : contextRecord ? SCHEMA : SELECTED_SCHEMA,
        kind: contextRequest ? CONTEXT_KIND : contextRecord ? KIND : SELECTED_KIND,
        requestId: options.requestId,
        options: optionsWithoutTool(options),
        context: contextRecord ? saved(contextRecord) : null,
        ...(!contextRecord ? { selection: context } : {}),
        handoff: handoffRecord ? saved(handoffRecord) : null,
        product: saved(productRecord),
        proof: currentProof,
      }
    }
    await verifySignature()
    enterPhase('intent')
    const intentBytes = originalIntent?.bytes ?? Buffer.from(canonical(intent) + '\n')
    const intentSha256 = digest(intentBytes)
    if (intentBytes.length > INTENT_BYTES) throw new TerminalRestorationError('invalid_intent')
    try {
      recoveryPin = tools.native.pin(recoveryDirectory, false)
    } catch (error) {
      if (
        String((error as { code?: string }).code) !== 'ERR_LEASE_MISSING' &&
        (error as NodeJS.ErrnoException).code !== 'ENOENT'
      )
        throw error
      writesStarted = true
      tools.native.createChild(contextPin, DIRECTORY)
      recoveryPin = tools.native.pin(recoveryDirectory, false)
    }
    pins.push(recoveryPin)
    const readIntent = tools.native.readAt(recoveryPin, `${options.requestId}.intent`, INTENT_BYTES)
    if (originalIntent) {
      if (
        !readIntent?.equals(intentBytes) ||
        !sameRecord(intentPath, originalIntent, INTENT_BYTES, [runtime.uid])
      )
        throw new TerminalRestorationError('invalid_intent')
    } else {
      if (readIntent !== null) throw new TerminalRestorationError('invalid_intent')
      writesStarted = true
      tools.native.createAt(recoveryPin, `${options.requestId}.intent`, intentBytes)
    }
    const marker = (stage: 'context' | 'handoff' | 'committed', create: boolean): boolean => {
      const name = `${options.requestId}.${stage}`
      const bytes = stageMarker(intent!, intentSha256, stage)
      const previous = tools.native.readAt(recoveryPin, name, MARKER_BYTES)
      if (previous !== null) {
        if (!previous.equals(bytes)) throw new TerminalRestorationError('invalid_intent')
        return true
      }
      if (create) tools.native.createAt(recoveryPin, name, bytes)
      return create
    }
    const validateRecords = () => {
      if (contextRecord)
        byteCheck(
          contextPath,
          contextRecord,
          TERMINAL_RECORD_LIMITS.context,
          marker('context', false)
        )
      else checkContext()
      if (handoffRecord)
        byteCheck(
          options.handoff,
          handoffRecord,
          TERMINAL_RECORD_LIMITS.handoff,
          marker('handoff', false)
        )
      else checkContextRequest(nativeRetirementStarted)
    }
    const consumer: QualifiedRecordConsumer = Object.freeze({
      consume(filename: string, expected: Buffer, device: string, inode: string) {
        verifyNative()
        const selected =
          filename === contextPath
            ? contextPin
            : filename === options.handoff
              ? handoffPin
              : undefined
        if (selected === undefined) throw new TerminalRestorationError('invalid_scope')
        tools.native.consumeAt(selected, basename(filename), expected, device, inode)
        verifyNative()
      },
    })
    validateRecords()
    await verifySignature()
    const reservation = domains.reserveMutation(
      canonical({
        schema: intent.schema,
        kind: intent.kind,
        requestId: options.requestId,
        intentSha256,
      })
    )
    writesStarted = true
    verifyNative()
    if (options.recovery !== undefined && !contextRequest?.authorized) {
      enterPhase('native-retirement')
      if (typeof qualification.repair !== 'function')
        throw new TerminalRestorationError('qualification_refused')
      nativeRetirementStarted = true
      qualification.repair()
      verifyNative()
    }
    enterPhase('desktop-retirement')
    marker('context', true)
    if (
      contextRecord &&
      tools.native.readAt(contextPin, basename(contextPath), TERMINAL_RECORD_LIMITS.context) !==
        null
    )
      consumeUpdateLaunchContext(
        consumer,
        options.coordinator,
        options.application,
        contextRecord.bytes,
        contextRecord.snapshot.device,
        contextRecord.snapshot.inode
      )
    validateRecords()
    await verifySignature()
    if (options.recovery === 'orphan' && !contextRequest?.authorized) {
      enterPhase('native-retirement')
      if (typeof qualification.repair !== 'function')
        throw new TerminalRestorationError('qualification_refused')
      qualification.repair()
      verifyNative()
    }
    enterPhase('desktop-retirement')
    marker('handoff', true)
    if (
      handoffRecord &&
      handoffPin !== undefined &&
      tools.native.readAt(handoffPin, basename(options.handoff), TERMINAL_RECORD_LIMITS.handoff) !==
        null
    )
      consumeSquirrelHandoff(
        consumer,
        context.home,
        handoffRecord.bytes,
        handoffRecord.snapshot.device,
        handoffRecord.snapshot.inode
      )
    validateRecords()
    if (
      tools.native.readAt(contextPin, basename(contextPath), TERMINAL_RECORD_LIMITS.context) !==
        null ||
      (handoffPin !== undefined &&
        tools.native.readAt(
          handoffPin,
          basename(options.handoff),
          TERMINAL_RECORD_LIMITS.handoff
        ) !== null)
    )
      throw new TerminalRestorationError('evidence_changed')
    await verifySignature()
    marker('committed', true)
    committed = true
    reservation.finish()
    result = {
      schema: SCHEMA,
      mode: 'apply',
      outcome: 'recovered',
      requestId: options.requestId,
      sourceBuild: context.sourceBuild,
      targetBuild: context.targetBuild,
      candidate: context.candidate,
      mutationPerformed: true,
      installationPerformed: false,
      executionAuthority: false,
      startup: {
        application: context.application,
        home: context.home,
        userData: context.userData,
        workspace: context.workspace,
        ...(context.debugPort === undefined ? {} : { debugPort: context.debugPort }),
      },
      intent: intentPath,
    }
  } catch (error) {
    failure = error
    releaseUncertain = uncertain(error)
  }
  if (!releaseUncertain) {
    try {
      if (!failure) enterPhase('release-qualification')
      if (recordLock !== undefined) tools.native.release(recordLock)
      while (pins.length) tools.native.release(pins.pop())
      domains?.close()
      qualification?.close()
    } catch (error) {
      failure = error
      releaseUncertain = true
    }
  }
  if (releaseUncertain) {
    retained.push({ tools, qualification, domains, pins, recordLock })
    throw new TerminalRestorationError(
      'release_uncertain',
      writesStarted,
      committed,
      undefined,
      undefined,
      phase
    )
  }
  if (failure)
    throw new TerminalRestorationError(
      failure instanceof TerminalRestorationError
        ? failure.code
        : writesStarted
          ? 'recovery_incomplete'
          : 'qualification_refused',
      writesStarted,
      committed,
      /^ERR_(?:TERMINAL|LEASE|DOMAIN)_[A-Z_]+$/.test(String((failure as { code?: unknown }).code))
        ? String((failure as { code?: unknown }).code)
        : undefined,
      Number.isSafeInteger((failure as { systemCode?: unknown }).systemCode)
        ? Number((failure as { systemCode?: unknown }).systemCode)
        : undefined,
      phase
    )
  return result!
}
