import { realpathSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { dirname, join } from 'node:path'
import {
  applyTerminalRecovery,
  pendingOrphanRecovery,
  type RepairPhase,
  type TerminalRestorationRuntime,
  type TerminalRestorationOptions,
} from './restoration.ts'
import {
  captureRecord,
  orphanSource,
  readContextRequest,
  retirementOperation,
  TERMINAL_RECORD_LIMITS,
  observeAbsentRecord,
  sameRecord,
} from './terminal.ts'
import { decodeUpdateLaunch, updateLaunchContextPath, updateStorageIdentities } from './relaunch.ts'
import {
  decodeSquirrelHandoff,
  squirrelHandoffRecordPath,
  squirrelJobLabel,
  validSquirrelBundleId,
} from './squirrel.ts'

export const UPDATE_REPAIR_ARGUMENT = '--repair-update-target='
export const UPDATE_REPAIR_PROTOCOL = 1
export const UPDATE_REPAIR_MODE = '--repair-update-mode='
export function updateRepairMode(argv: readonly string[]): 'orphan' | 'retire' {
  const values = argv.filter((value) => value.startsWith(UPDATE_REPAIR_MODE))
  if (!values.length) return 'orphan'
  if (
    values.length !== 1 ||
    values[0] !== UPDATE_REPAIR_MODE + 'retire' ||
    !argv.some((value) => value.startsWith(UPDATE_REPAIR_ARGUMENT))
  )
    throw new Error('ERR_UPDATE_REPAIR_ARGUMENT')
  return 'retire'
}
export const UPDATE_REPAIR_SELECTION = {
  home: '--repair-update-home=',
  userData: '--repair-update-user-data=',
  workspace: '--repair-update-workspace=',
} as const
const PREPARATION_DIRECTORY = 'CandidatePreparation'
const CLEANUP_DIRECTORY = 'DeferredCleanup'
const NATIVE_STATE = 'ShipItState.plist'
const MAC_EXECUTABLE_DIRECTORY = ['Contents', 'MacOS']
const INFO_PLIST = ['Contents', 'Info.plist']
const EXECUTABLE_TIMEOUT_MS = 10_000
const EXECUTABLE_OUTPUT_BYTES = 4096
const run = promisify(execFile)

export function updateRepairTarget(
  argv: readonly string[],
  platform: NodeJS.Platform,
  packaged: boolean
): string | null {
  const values = argv.filter((value) => value.startsWith(UPDATE_REPAIR_ARGUMENT))
  if (!values.length) {
    if (
      argv.some((value) =>
        Object.values(UPDATE_REPAIR_SELECTION).some((prefix) => value.startsWith(prefix))
      )
    )
      throw new Error('ERR_UPDATE_REPAIR_ARGUMENT')
    return null
  }
  if (platform !== 'darwin' || !packaged || values.length !== 1)
    throw new Error('ERR_UPDATE_REPAIR_ARGUMENT')
  const target = values[0].slice(UPDATE_REPAIR_ARGUMENT.length)
  if (
    !target ||
    !target.startsWith('/') ||
    target.includes('\0') ||
    realpathSync.native(target) !== target
  )
    throw new Error('ERR_UPDATE_REPAIR_ARGUMENT')
  return target
}
export function updateRepairSelection(argv: readonly string[]) {
  const selected: Partial<Record<keyof typeof UPDATE_REPAIR_SELECTION, string>> = {}
  for (const [key, prefix] of Object.entries(UPDATE_REPAIR_SELECTION)) {
    const values = argv.filter((value) => value.startsWith(prefix))
    if (!values.length) continue
    if (values.length !== 1) throw new Error('ERR_UPDATE_REPAIR_ARGUMENT')
    const path = values[0].slice(prefix.length)
    if (!path.startsWith('/') || path.includes('\0') || realpathSync.native(path) !== path)
      throw new Error('ERR_UPDATE_REPAIR_ARGUMENT')
    selected[key as keyof typeof UPDATE_REPAIR_SELECTION] = path
  }
  if (!Object.keys(selected).length) return undefined
  if (!selected.home || !selected.userData || !selected.workspace)
    throw new Error('ERR_UPDATE_REPAIR_SELECTION_REQUIRED')
  return { home: selected.home, userData: selected.userData, workspace: selected.workspace }
}

export interface UpdateRepairScope {
  application: string
  repairApplication: string
  coordinator: string
  applicationSupport: string
  cache: string
  bundleId: string
  expectedTeam: string
  selection?: TerminalRestorationOptions['selection']
  recovery?: 'orphan' | 'retire'
  selectedRequestId?: string
  resumeRequestId?: string
  automatic?: true
}

export function repairNativePaths(
  scope: Pick<UpdateRepairScope, 'bundleId' | 'applicationSupport' | 'cache'>,
  alternate = false
) {
  try {
    const owner = squirrelJobLabel(scope.bundleId, alternate)
    return {
      nativeState: join(scope.cache, owner, NATIVE_STATE),
      preparation: join(scope.applicationSupport, owner, PREPARATION_DIRECTORY),
      cleanup: join(scope.applicationSupport, owner, CLEANUP_DIRECTORY),
    }
  } catch (cause) {
    throw new Error('ERR_UPDATE_REPAIR_STATE', { cause })
  }
}

function matchesNativePaths(scope: UpdateRepairScope, recorded: TerminalRestorationOptions) {
  if (!validSquirrelBundleId(scope.bundleId)) return false
  return [false, true].some(
    (alternate) =>
      (!recorded.contextRequest ||
        recorded.contextRequest.otherSlot.path ===
          repairNativePaths(scope, !alternate).nativeState) &&
      Object.entries(repairNativePaths(scope, alternate)).every(
        ([key, path]) => recorded[key as keyof ReturnType<typeof repairNativePaths>] === path
      )
  )
}

function locateContextRequest(
  scope: UpdateRepairScope,
  context: ReturnType<typeof decodeUpdateLaunch>,
  uid: number
) {
  const slots = [false, true].map((alternate) => repairNativePaths(scope, alternate))
  const occupied = slots.flatMap((slot, index) => {
    try {
      return [
        {
          index,
          slot,
          state: captureRecord(slot.nativeState, TERMINAL_RECORD_LIMITS.product, [uid]),
        },
      ]
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  })
  if (occupied.length !== 1) throw new Error('ERR_UPDATE_REPAIR_STATE')
  const { index, slot, state } = occupied[0]
  const otherSlot = observeAbsentRecord(slots[1 - index].nativeState, uid)
  const contextRequest = readContextRequest(state, context, otherSlot)
  return { ...slot, contextRequest, requestId: contextRequest.binding.requestId }
}

export async function verifyRepairApplication(
  application: string,
  bundle: string,
  team: string,
  runtime: TerminalRestorationRuntime
) {
  const path = join(application, 'Contents', 'Resources', 'product.json')
  const owners = [0, runtime.uid]
  const record = captureRecord(path, TERMINAL_RECORD_LIMITS.product, owners)
  await runtime.verifyApplication(application, bundle, team)
  const product = JSON.parse(record.bytes.toString('utf8'))
  if (
    !sameRecord(path, record, TERMINAL_RECORD_LIMITS.product, owners) ||
    product?.update_repair_protocol !== UPDATE_REPAIR_PROTOCOL ||
    product.bundle_id !== bundle ||
    product.expected_team_id !== team ||
    product.release_lane !== 'distribution'
  )
    throw new Error('ERR_UPDATE_REPAIR_CAPABILITY')
}

/** An installer image may be opened after preparation failed, before Desktop
 * persisted its restart context. Discovery only selects a request for consent. */
export function failedImageRequest(home: string, uid: number): string | undefined {
  let record
  try {
    record = captureRecord(squirrelHandoffRecordPath(home), TERMINAL_RECORD_LIMITS.handoff, [uid])
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  const handoff = decodeSquirrelHandoff(record.bytes)
  return handoff.state === 'failed' ? handoff.binding?.requestId : undefined
}

export async function planInstalledUpdate(
  scope: UpdateRepairScope,
  runtime: TerminalRestorationRuntime
) {
  const selection = scope.selection
  if (!selection) throw new Error('ERR_UPDATE_REPAIR_SELECTION_REQUIRED')
  const pending = pendingOrphanRecovery(
    {
      application: scope.application,
      coordinator: scope.coordinator,
      expectedTeam: scope.expectedTeam,
      toolDirectory: scope.repairApplication,
      selection,
    },
    runtime.uid
  )
  if (pending) {
    if (!matchesNativePaths(scope, pending)) throw new Error('ERR_UPDATE_REPAIR_SCOPE')
    await runtime.verifyApplication(scope.application, scope.bundleId, scope.expectedTeam)
    return
  }
  const handoff = decodeSquirrelHandoff(
    captureRecord(squirrelHandoffRecordPath(selection.home), TERMINAL_RECORD_LIMITS.handoff, [
      runtime.uid,
    ]).bytes
  )
  if (!handoff.binding || !['requested', 'failed'].includes(handoff.state))
    throw new Error('ERR_UPDATE_REPAIR_STATE')
  const nativePaths = repairNativePaths(scope, handoff.alternate)
  const options = { ...nativePaths, application: scope.application }
  const source = orphanSource(options, undefined, runtime.uid)
  await runtime.verifyApplication(scope.application, scope.bundleId, scope.expectedTeam)
  await runtime.verifyApplication(source, scope.bundleId, scope.expectedTeam)
  const tools = runtime.load(scope.repairApplication)
  const holder = tools.open(
    JSON.stringify({
      schema: 1,
      mode: 'orphan-plan',
      cleanup: nativePaths.cleanup,
      preparation: nativePaths.preparation,
      state: nativePaths.nativeState,
      source,
      target: scope.application,
      binding: handoff.binding,
      selection: {
        schema: 2,
        paths: [selection.home, selection.userData, selection.workspace],
        identities: updateStorageIdentities(tools.native, [
          selection.home,
          selection.userData,
          selection.workspace,
        ]),
      },
    })
  )
  try {
    const result = JSON.parse(holder.observe())
    if (
      result.proof?.kind !== 'orphan-preparation-plan' ||
      result.proof.binding?.requestId !== handoff.binding.requestId
    )
      throw new Error('ERR_UPDATE_REPAIR_STATE')
  } finally {
    holder.close()
  }
}

const REPAIR_REQUEST_ID = /^[a-f0-9]{64}$/

type RepairStep =
  | RepairPhase
  | 'check-repair-scope'
  | 'verify-repair-application'
  | 'read-repair-records'
  | 'check-repair-evidence'
  | 'verify-restored-application'
  | 'resolve-launch-executable'

export type RepairStepEvent = { step: RepairStep; sequence: number; requestId?: string } & (
  { event: 'step-start' } | { event: 'step-end'; result: 'ok' | 'failed'; elapsedMs: number }
)

export async function repairInstalledUpdate(
  scope: UpdateRepairScope,
  runtime: TerminalRestorationRuntime,
  report?: (event: RepairStepEvent) => void
) {
  let active: RepairStep | undefined
  let started = 0
  let sequence = 0
  const selected = scope.selectedRequestId ?? scope.resumeRequestId
  let requestId = selected && REPAIR_REQUEST_ID.test(selected) ? selected : undefined
  const emit = (event: RepairStepEvent) => {
    try {
      report?.(event)
    } catch {
      // Diagnostics must never change the recovery decision.
    }
  }
  const end = (result: 'ok' | 'failed') => {
    if (active)
      emit({
        event: 'step-end',
        step: active,
        sequence,
        requestId,
        result,
        elapsedMs: Math.max(0, Date.now() - started),
      })
  }
  const begin = (step: RepairStep, confirmedRequest?: string) => {
    end('ok')
    if (confirmedRequest && REPAIR_REQUEST_ID.test(confirmedRequest)) requestId = confirmedRequest
    active = step
    started = Date.now()
    emit({ event: 'step-start', step, sequence: ++sequence, requestId })
  }
  begin('check-repair-scope')
  try {
    const result = await repairInstallation(scope, runtime, begin)
    end('ok')
    return result
  } catch (error) {
    end('failed')
    throw error
  }
}

async function repairInstallation(
  scope: UpdateRepairScope,
  runtime: TerminalRestorationRuntime,
  begin: (step: RepairStep, requestId?: string) => void
) {
  if (
    runtime.platform !== 'darwin' ||
    scope.application === scope.repairApplication ||
    (scope.automatic && scope.recovery === 'retire')
  )
    throw new Error('ERR_UPDATE_REPAIR_SCOPE')
  try {
    for (const path of [
      scope.application,
      scope.repairApplication,
      scope.applicationSupport,
      scope.cache,
    ])
      if (realpathSync.native(path) !== path) throw new Error('ERR_UPDATE_REPAIR_SCOPE')
    try {
      if (realpathSync.native(scope.coordinator) !== scope.coordinator)
        throw new Error('ERR_UPDATE_REPAIR_SCOPE')
    } catch (error) {
      const parent = dirname(scope.coordinator)
      if (
        !scope.selection ||
        (error as NodeJS.ErrnoException).code !== 'ENOENT' ||
        realpathSync.native(parent) !== parent
      )
        throw error
    }
  } catch (error) {
    throw new Error('ERR_UPDATE_REPAIR_SCOPE', { cause: error })
  }
  begin('verify-repair-application')
  if (scope.automatic)
    await verifyRepairApplication(
      scope.repairApplication,
      scope.bundleId,
      scope.expectedTeam,
      runtime
    )
  else await runtime.verifyApplication(scope.repairApplication, scope.bundleId, scope.expectedTeam)
  begin('read-repair-records')
  const common = {
    application: scope.application,
    coordinator: scope.coordinator,
    expectedTeam: scope.expectedTeam,
    toolDirectory: scope.repairApplication,
  }
  let options: TerminalRestorationOptions | null = pendingOrphanRecovery(
    { ...common, selection: scope.selection },
    runtime.uid
  )
  if (
    scope.selectedRequestId &&
    (options || !scope.selection || !scope.automatic || scope.recovery === 'retire')
  )
    throw new Error('ERR_UPDATE_REPAIR_STATE')
  const resuming = options !== null
  if (scope.resumeRequestId !== undefined && options?.requestId !== scope.resumeRequestId)
    throw new Error('ERR_UPDATE_REPAIR_STATE')
  if (options && options.recovery !== (scope.recovery ?? 'orphan'))
    throw new Error('ERR_UPDATE_REPAIR_SCOPE')
  if (options && !matchesNativePaths(scope, options)) throw new Error('ERR_UPDATE_REPAIR_SCOPE')
  if (!options) {
    let context: ReturnType<typeof decodeUpdateLaunch> | null = null
    try {
      context = decodeUpdateLaunch(
        captureRecord(
          updateLaunchContextPath(scope.coordinator, scope.application),
          TERMINAL_RECORD_LIMITS.context,
          [runtime.uid]
        ).bytes
      )
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error('ERR_UPDATE_REPAIR_STATE', { cause: error })
    }
    if (
      context &&
      (context.bundleId !== scope.bundleId ||
        context.uid !== runtime.uid ||
        context.application !== scope.application)
    )
      throw new Error('ERR_UPDATE_REPAIR_SCOPE')
    if (!context && !scope.selection) throw new Error('ERR_UPDATE_REPAIR_SELECTION_REQUIRED')
    const handoffPath = squirrelHandoffRecordPath(context?.home ?? scope.selection!.home)
    let handoffBytes: Buffer | undefined
    try {
      handoffBytes = captureRecord(handoffPath, TERMINAL_RECORD_LIMITS.handoff, [runtime.uid]).bytes
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== 'ENOENT' ||
        !context ||
        scope.recovery === 'retire'
      )
        throw new Error('ERR_UPDATE_REPAIR_STATE', { cause: error })
    }
    if (scope.selectedRequestId && (context || !handoffBytes))
      throw new Error('ERR_UPDATE_REPAIR_STATE')
    let transaction
    if (handoffBytes) {
      const handoff = decodeSquirrelHandoff(handoffBytes)
      if (
        scope.selectedRequestId &&
        (handoff.state !== 'failed' || handoff.binding?.requestId !== scope.selectedRequestId)
      )
        throw new Error('ERR_UPDATE_REPAIR_STATE')
      const binding =
        scope.recovery === 'retire' ? retirementOperation(handoffBytes) : handoff.binding
      if (
        !binding ||
        ![
          'requested',
          'failed',
          ...(scope.recovery === 'retire' ? ['installing', 'downloaded'] : []),
        ].includes(handoff.state)
      )
        throw new Error('ERR_UPDATE_REPAIR_STATE')
      transaction = { ...repairNativePaths(scope, handoff.alternate), requestId: binding.requestId }
    } else {
      transaction = locateContextRequest(scope, context!, runtime.uid)
    }
    options = {
      ...common,
      ...transaction,
      handoff: handoffPath,
      recovery: scope.recovery ?? 'orphan',
      ...(scope.selection ? { selection: scope.selection } : {}),
    }
  }
  begin('check-repair-evidence', options.requestId)
  const result = await applyTerminalRecovery(options, runtime, {
    onPhase: begin,
    requireIntent: resuming,
    automatic: scope.automatic,
  })
  begin('verify-restored-application')
  await runtime.verifyApplication(scope.application, scope.bundleId, scope.expectedTeam)
  begin('resolve-launch-executable')
  return {
    ...result,
    executable: await repairExecutable(result.startup.application),
    arguments: [`--user-data-dir=${result.startup.userData}`],
  }
}

export async function repairExecutable(application: string) {
  const executable = await run(
    '/usr/bin/plutil',
    ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', join(application, ...INFO_PLIST)],
    { timeout: EXECUTABLE_TIMEOUT_MS, maxBuffer: EXECUTABLE_OUTPUT_BYTES }
  )
  const name = executable.stdout.trim()
  if (!name || name === '.' || name === '..' || /[\\/\x00-\x1f\x7f]/.test(name))
    throw new Error('ERR_UPDATE_REPAIR_EXECUTABLE')
  return join(application, ...MAC_EXECUTABLE_DIRECTORY, name)
}
