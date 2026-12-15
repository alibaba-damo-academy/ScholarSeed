import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { retryUpdate, transientUpdateFailure, UpdateTransportError } from './retry.ts'
import ts from 'typescript'
import { decideUpdateRecovery, type PreparationPublication } from './recovery.ts'
import { ActivationCandidateChanged, requestActivationGrant } from './update-authorization.ts'
import { BackendMaintenanceRejected } from './backend-control.ts'
import { installationFailure } from './family.ts'
import { PackageValidationError, verifyPackageAsset } from './nupkg.ts'
import { WindowsHandoffCancelled, WindowsHandoffExitUnconfirmed } from './transfer.ts'
import { advancesArtifact, backgroundPreparationPolicy, UpdatePreparation } from './preparation.ts'
import type { PreparationCheckpoint, PreparationPersistence } from './preparation.ts'
import type { PrepareWindowsVelopackOptions } from './velopack.ts'
import { nextUpdateCheckAt, UpdateChecks } from './checks.ts'
import { readRecord, writeJson } from './journal.ts'
import * as rejections from './rejections.ts'
import { previewAllows, samePreviewArtifact } from './preview.ts'
import { artifact, previewFlow } from './previewflow.fixture.ts'
import { isNewerRelease } from './version.ts'
import { PREFERENCES_SAVE_CHANNEL } from '../../common/contracts/preferences.ts'
import { PreferenceDiagnostics } from '../../common/diagnostics/preferences.ts'
import { parsePreferenceSubmission } from '../../common/contracts/preferencesubmission.ts'
import {
  MACOS_UPDATE_ZIP,
  sameUpdateArtifactIdentity,
  updateCandidateKey,
  updateHandoffAction,
  updateHandoffBlocked,
} from '../../common/contracts/updates.ts'
import type { LatestVersionMeta, UpdateSnapshot } from '../../common/contracts/updates.ts'

const source = ts.createSourceFile(
  'index.ts',
  readFileSync(new URL('./index.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest,
  true
)
const declarations: string[] = []
const handlers = [
  'scholarseed:update-check',
  'scholarseed:update-start',
  'scholarseed:update-install',
  'scholarseed:update-announce-ack',
]
function visit(node: ts.Node): void {
  if (
    ts.isFunctionDeclaration(node) &&
    [
      'publishUpdateSnapshot',
      'withAnnouncedKey',
      'currentUpdateSnapshot',
      'installationBlocksUpdateCheck',
      'installWindowsPreparedUpdate',
      'setUpdateInstallationInProgress',
      'publishUpdateCheckResult',
      'armBackgroundUpdateCheck',
      'backgroundMacSource',
      'reconcileWindowsPreparation',
      'recoverFailedWindowsPreparation',
      'runBackgroundUpdateCheck',
      'recheckMacPreviewCandidate',
      'retainedUpdateReady',
      'resetPreviewCandidates',
    ].includes(node.name?.text ?? '')
  )
    declarations.push(node.getText(source))
  if (
    ts.isCallExpression(node) &&
    node.expression.getText(source) === 'ipcMain.handle' &&
    ((ts.isStringLiteral(node.arguments[0]) && handlers.includes(node.arguments[0].text)) ||
      node.arguments[0].getText(source) === 'PREFERENCES_SAVE_CHANNEL')
  )
    declarations.push(node.getText(source))
  ts.forEachChild(node, visit)
}
visit(source)
assert.equal(declarations.length, 20)
const code = ts.transpileModule(declarations.join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText
const first = { id: 'first', version: '0.2.0', build_number: '202610152235' } as LatestVersionMeta
const newer = { ...first, id: 'newer', build_number: '202610160100' }

function workerSource(name: 'updateChecks' | 'updatePreparation', argument = 0): string {
  const registration = source.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) => Array.from(statement.declarationList.declarations))
    .find((declaration) => declaration.name.getText(source) === name)!.initializer
  assert.ok(registration && ts.isNewExpression(registration))
  const owner =
    name === 'updateChecks'
      ? declarations
          .filter(
            (text) =>
              text.startsWith('function backgroundMacSource(') ||
              text.startsWith('async function reconcileWindowsPreparation(')
          )
          .join('\n')
      : ''
  return ts.transpileModule(`${owner}\n(${registration.arguments![argument].getText(source)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText
}

test('preparation carries a publication handle only when the handoff was inspected', () => {
  for (const owner of ['released', 'retained'] as const) {
    assert.deepEqual(decideUpdateRecovery({ owner, successorEligibility: 'unrejected' }), {
      action: 'prepare',
    })
  }
  const handoff = { publish: () => assert.fail('the decision must not publish') }
  const decision = decideUpdateRecovery({ owner: handoff, successorEligibility: 'unrejected' })
  assert.equal(decision.action, 'prepare')
  assert.equal(decision.handoff, handoff)
})

test('checks resample blocked preparation without downloading or abandoning the old native request', async () => {
  let snapshot: UpdateSnapshot = {
    phase: 'failed',
    currentVersion: '0.4.0',
    candidate: first,
    errorOrigin: 'preparation',
    errorFallback: 'activation_recovery_required',
  }
  let inspection:
    | 'pending'
    | 'repair-required'
    | 'probe-unavailable'
    | null
    | (PreparationPublication & { verification?: { meta: LatestVersionMeta } }) = 'pending'
  let retryingSource = false
  let live = false
  let reads = 0
  const run = runInNewContext(workerSource('updateChecks'), {
    decideUpdateRecovery,
    MACOS_PLATFORM: 'darwin',
    WINDOWS_PLATFORM: 'win32',
    process: { platform: 'darwin' },
    pushLog: () => {},
    updateHandoffBlocked,
    updateHandoffAction,
    currentUpdateSnapshot: () => snapshot,
    completeUpdateLaunch: undefined,
    macShutdownReady: false,
    updatePreparation: { running: false },
    loadRendererPreferences: () => ({ autoDownloadUpdates: false }),
    previewPolicyChanging: false,
    updateInstallAbort: null,
    updateRestartRequested: false,
    updateInstallationInProgress: false,
    macMaintenanceUncertain: false,
    armBackgroundUpdateCheck: () => {},
    publishUpdateSnapshot: (next: UpdateSnapshot) => {
      snapshot = next
    },
    checkMacRestartReadiness: () =>
      assert.fail('an unbound source verification has no restart receipt'),
    app: { getVersion: () => '0.4.0' },
    updater: {
      checkForUpdate: async () => ({ has_update: true, latest: newer }),
      macPreparationRecoveryPending: () => live,
      recoverMacPreparation: async () => inspection,
      macSourceVerificationPending: () => retryingSource,
      observeMacSourceVerification: (candidate: LatestVersionMeta) => {
        assert.equal(candidate, first)
        reads++
        return typeof inspection === 'object' ? (inspection?.verification ?? null) : inspection
      },
      inspectMacPreparationHandoff: async (
        _log: unknown,
        mode: string,
        candidate?: LatestVersionMeta
      ) => {
        assert.equal(mode, 'observe')
        if (retryingSource) assert.equal(candidate, first)
        reads++
        return inspection
      },
    },
  })
  await run(() => true)
  assert.equal(snapshot.errorFallback, 'activation_pending')
  inspection = 'repair-required'
  await run(() => true)
  assert.equal(snapshot.errorFallback, 'preparation_repair_required')
  live = true
  inspection = 'pending'
  await run(() => true)
  assert.equal(snapshot.errorFallback, 'activation_pending')
  inspection = 'repair-required'
  await run(() => true)
  assert.equal(snapshot.errorFallback, 'preparation_repair_required')
  inspection = null
  await run(() => true)
  assert.equal(snapshot.errorFallback, 'activation_recovery_required')
  assert.equal(reads, 2, 'a live owner refusal must not fall through to a second inspection')
  live = false
  await run(() => true)
  assert.equal(snapshot.errorFallback, 'activation_recovery_required')
  inspection = { publish: () => assert.fail('an observation must not publish') }
  await run(() => true)
  assert.equal(snapshot.phase, 'idle')
  snapshot = {
    phase: 'failed',
    currentVersion: '0.4.0',
    candidate: first,
    errorOrigin: 'preparation',
    errorFallback: 'preparation_probe_unavailable',
  }
  retryingSource = true
  inspection = 'probe-unavailable'
  await run(() => true)
  assert.equal(snapshot.errorFallback, 'preparation_probe_unavailable')
  inspection = null
  await run(() => true)
  assert.equal(snapshot.errorFallback, 'activation_recovery_required')
  inspection = { verification: { meta: first }, publish: () => assert.fail('check must not stage') }
  await run(() => true)
  assert.equal(snapshot.phase, 'available')
  assert.equal(snapshot.candidate, first)
  snapshot = {
    ...snapshot,
    phase: 'failed',
    errorOrigin: 'install',
    errorFallback: 'activation_recovery_required',
  }
  await run(() => true)
  assert.equal(snapshot.errorFallback, 'activation_recovery_required')
  assert.equal(reads, 7)
})

async function harness(platform: 'win32' | 'darwin' = 'win32') {
  const ipc = new Map<string, (...args: unknown[]) => Promise<unknown>>()
  let prepares = 0
  let announcedKey: string | null = null
  const timers: number[] = []
  const observations: Record<string, unknown>[] = []
  const platformPolicy = backgroundPreparationPolicy(platform)
  assert.ok(platformPolicy)
  const policy = { ...platformPolicy, coalesceMs: 0, intervalMs: 0 }
  const preparation = new UpdatePreparation(
    async () => {
      prepares++
      return true
    },
    undefined,
    policy
  )
  preparation.offer(first)
  await preparation.settled()
  const context = {
    PREFERENCES_SAVE_CHANNEL,
    MACOS_PLATFORM: 'darwin',
    WINDOWS_PLATFORM: 'win32',
    updateStartupVerification: undefined as UpdateSnapshot['startupVerification'],
    transientUpdateFailure,
    latest: first,
    process: { platform },
    previewPolicyChanging: false,
    ipcMain: {
      handle: (name: string, fn: (...args: unknown[]) => Promise<unknown>) => ipc.set(name, fn),
    },
    preparationPolicy: policy,
    lastPreparationDeferral: null,
    latestUpdateCandidate: null,
    updateAnnouncedKey: null,
    updateCandidateKey,
    updateHandoffBlocked,
    sendToMainWindow: (_channel: string, _snapshot: UpdateSnapshot) => {},
    updateSnapshot: { phase: 'ready', currentVersion: '0.2.0', candidate: first } as UpdateSnapshot,
    updateInstallAbort: null as AbortController | null,
    updateRestartRequested: false,
    updateInstallationInProgress: false,
    macMaintenanceUncertain: false,
    macShutdownReady: false,
    desktopWorkbenchReady: () => true,
    requireDesktopWorkbench: () => {},
    app: { getVersion: () => '0.2.0', isPackaged: false },
    windowsPrepared: null as { candidate: LatestVersionMeta } | null,
    backgroundUpdateTimer: null,
    backgroundUpdateTimerStarted: true,
    backgroundUpdateTimerStopped: false,
    nextPeriodicUpdateCheckAt: Date.now() + 60_000,
    ACTIVE_UPDATE_CHECK_INTERVAL_MS: 60_000,
    updateCheckRetryAt: 0,
    nextUpdateCheckAt,
    clearTimeout: () => {},
    setTimeout: (_callback: () => void, delay: number) => {
      timers.push(delay)
      return { unref: () => {} }
    },
    pushLog: () => {},
    updatePreparation: preparation,
    nextPreparationRetryAt: 0,
    loadRendererPreferences: () => ({ autoDownloadUpdates: true }),
    PackageValidationError,
    samePreviewArtifact,
    sameUpdateArtifactIdentity,
    advancesArtifact,
    isNewerRelease,
    updater: {
      readAnnouncedKey: () => announcedKey,
      writeAnnouncedKey: (key: string) => {
        announcedKey = key
      },
      isCurrentPreviewResult: () => true,
      previewUpdatesEnabled: () => false,
      previewPolicyRevision: () => 0,
      macHandoffCommitted: () => false,
      macSourceVerificationPending: () => false,
      canResumeMacSourceInBackground: () => false,
      macPreparationRecoveryPending: () => false,
      canPrepareMacSuccessor: () => false,
      macPreparationReady: () => true,
      updateLaneUnsupported: () => false,
      archType: () => 'windows-amd64',
      recordRecoveryObservation: (_log: unknown, event: Record<string, unknown>) =>
        observations.push(event),
      logUpdateEvent: () => {},
    },
    updateChecks: {
      isCurrent: () => true,
      run: async () => {
        throw new Error('check unavailable')
      },
    },
  }
  runInNewContext(code, context)
  const invoke = (name: string, ...args: unknown[]) =>
    ipc.get('scholarseed:update-' + name)!(null, ...args)
  const check = (latest = first) => {
    context.latest = latest
    return runInNewContext('publishUpdateCheckResult({has_update: true, latest})', context)
  }
  return {
    context,
    invoke,
    saveAutoDownload: async (enabled: boolean) => {
      Object.assign(context, {
        isMainWindowSender: () => true,
        remoteServeWorkspace: false,
        PreferenceDiagnostics,
        parsePreferenceSubmission,
        logPreferenceDiagnostic: () => {},
        preferenceQuiescence: {
          save: (_submission: unknown, save: () => Promise<unknown>) => save(),
        },
        commitRendererPreferences: async (saved: { autoDownloadUpdates: boolean }) => {
          context.loadRendererPreferences = () => saved
          return saved
        },
      })
      return ipc.get(PREFERENCES_SAVE_CHANNEL)!(
        { senderFrame: {} },
        { autoDownloadUpdates: enabled }
      )
    },
    check,
    snapshot: () => runInNewContext('currentUpdateSnapshot()', context) as UpdateSnapshot,
    counts: () => ({ prepares }),
    schedule: () => runInNewContext('armBackgroundUpdateCheck()', context),
    timers,
    observations,
  }
}

test('a newer macOS build seen during restart is recorded without replacing the active update', async () => {
  const h = await harness('darwin')
  h.context.updateRestartRequested = true
  const next = { ...first, id: 'next', build_number: '202610162235' }
  h.check(next)
  assert.equal(h.snapshot().candidate?.id, first.id)
  assert.equal(h.observations.length, 1)
  assert.equal(h.observations[0].previousBuild, first.build_number)
  assert.equal(h.observations[0].requestedBuild, next.build_number)
  assert.equal(h.observations[0].reason, 'restart-requested')
})

test('a manual preview check reports an unreadable policy without retrying the failed read', async () => {
  const h = await harness()
  h.context.updateSnapshot = { phase: 'idle', currentVersion: first.version }
  let attempts = 0
  Object.assign(h.context.updater, {
    ActivationCandidateChanged,
    previewUpdatesEnabled: () => true,
    refreshPreviewPolicyRevision: () => {
      attempts++
      throw new Error('policy unavailable')
    },
  })
  await h.invoke('check')
  assert.equal(attempts, 1)
  assert.equal(h.snapshot().phase, 'failed')
  assert.equal(h.snapshot().errorOrigin, 'check')
  assert.match(h.snapshot().error ?? '', /policy unavailable/)
})

for (const outcome of [
  'ready',
  'offline',
  'withdrawn',
  'invalidated',
  'newer selected while offline',
  'peer changed',
  'peer changed after validation',
  'peer changed while offline',
  'refreshed snapshot',
  'paused auto download',
  'other',
  'other auto download',
  'other auto download while offline',
  'other while offline',
  'other after offline',
  'other after policy read interruption',
  'other after withdrawal',
  'same build second format',
  'post-validation interruption',
  'different native owner',
  'native observation unavailable',
  'native identity changed',
  'refused listing',
  'none',
] as const) {
  test(`ordinary preview checks revalidate the retained macOS receipt: ${outcome}`, async () => {
    const h = await harness('darwin')
    const context = h.context
    context.updateSnapshot.readyOrigin = { id: 'older', sha512: 'a'.repeat(128) }
    let validated = false
    let rejected = false
    let validations = 0
    let nativeChecks = 0
    let generation = 2
    let recoveries = 0
    let interrupted = false
    const otherListed = outcome.startsWith('other') || outcome === 'different native owner'
    const autoDownloadOther = outcome.startsWith('other auto download')
    const offlineOnce =
      outcome === 'offline' ||
      outcome === 'other while offline' ||
      outcome === 'other after offline' ||
      outcome === 'other auto download while offline'
    const listed = otherListed
      ? newer
      : outcome === 'same build second format'
        ? { ...first, artifact_kind: 'macos-zip' as const, sha512: 'e'.repeat(128) }
        : first
    if (otherListed)
      context.loadRendererPreferences = () => ({ autoDownloadUpdates: autoDownloadOther })
    let finish!: () => void
    const barrier = new Promise<void>((resolve) => {
      finish = resolve
    })
    const checks = new UpdateChecks(runInNewContext(workerSource('updateChecks'), context))
    if (outcome === 'different native owner') {
      context.updateSnapshot = {
        phase: 'available',
        currentVersion: first.version,
        candidate: newer,
        errorOrigin: 'check',
      }
    }
    Object.assign(context, {
      completeUpdateLaunch: false,
      updateChecks: checks,
      checkMacRestartReadiness: async (held: LatestVersionMeta, status: string) => {
        assert.equal(held, first)
        assert.equal(
          status,
          outcome === 'native observation unavailable' ? 'probe-unavailable' : 'invalid'
        )
        context.updateSnapshot = {
          phase: 'failed',
          currentVersion: first.version,
          candidate: held,
          errorOrigin: 'preparation',
          errorFallback:
            status === 'probe-unavailable'
              ? 'preparation_probe_unavailable'
              : 'preparation_restart_required',
        }
      },
      recoverUpdateConflict: async (owner: LatestVersionMeta) => {
        assert.equal(owner, first)
        recoveries++
        checks.invalidate()
        context.updateSnapshot = {
          phase: 'failed',
          currentVersion: first.version,
          errorOrigin: 'check',
          errorFallback: 'activation_candidate_changed',
        }
      },
    })
    Object.assign(context.updater, {
      ActivationCandidateChanged,
      previewUpdatesEnabled: () => true,
      refreshPreviewPolicyRevision: () => generation,
      previewPolicyRevision: () => generation,
      isCurrentPreviewResult: (result: { previewRevision: number }) => {
        if (
          (outcome === 'post-validation interruption' ||
            outcome === 'other after policy read interruption') &&
          validated &&
          !interrupted
        ) {
          interrupted = true
          throw Object.assign(new Error('shared policy read interrupted'), { code: 'EINTR' })
        }
        return result.previewRevision === generation
      },
      macHandoffCommitted: () => true,
      canPrepareMacSuccessor: () => true,
      readRetainedMacPreparation: (expected?: LatestVersionMeta) =>
        !outcome.startsWith('native ') && (!expected || samePreviewArtifact(expected, first))
          ? { meta: first }
          : null,
      updateCandidateEligible: () => !rejected,
      previewCandidateValidated: () => validated,
      macRestartReadiness: () => {
        nativeChecks++
        if (outcome === 'native observation unavailable') return 'probe-unavailable'
        return outcome === 'native identity changed' ? 'invalid' : 'ready'
      },
      checkForUpdate: async (
        _log: unknown,
        _signal?: AbortSignal,
        readRetainedCandidate?: () => LatestVersionMeta | undefined
      ) => {
        if (outcome === 'refused listing') {
          assert.equal(readRetainedCandidate?.(), first)
          return { previewRevision: generation, has_update: false, latest: null }
        }
        return {
          previewRevision: generation,
          has_update: outcome !== 'none',
          latest: outcome === 'none' ? null : listed,
        }
      },
      validateListedCandidate: async (candidate: LatestVersionMeta, origin: string) => {
        assert.equal(candidate, first)
        assert.equal(origin, 'selection')
        validations++
        await barrier
        if (validations === 1 && outcome.startsWith('peer changed')) {
          generation++
          if (outcome === 'peer changed')
            throw new ActivationCandidateChanged('newer policy', { policyChanged: true })
          if (outcome === 'peer changed while offline') throw new Error('offline on old policy')
          return
        }
        if (validations === 1 && offlineOnce) throw new Error('offline')
        if (outcome === 'newer selected while offline') throw new Error('old request failed')
        if (outcome === 'withdrawn' || outcome === 'other after withdrawal') {
          rejected = true
          throw new ActivationCandidateChanged('refused', { recorded: true })
        }
        validated = true
      },
    })
    const firstCheck = h.invoke('check')
    const joined = h.invoke('check')
    await new Promise<void>((resolve) => setImmediate(resolve))
    if (outcome === 'different native owner') {
      await Promise.all([firstCheck, joined])
      assert.equal(validations, 0)
      return
    }
    assert.equal(validations, 1, outcome)
    assert.notEqual(h.snapshot().phase, 'ready')
    assert.equal(h.snapshot().readyOrigin, undefined)
    if (outcome === 'invalidated' || outcome === 'newer selected while offline') {
      if (outcome === 'invalidated') checks.invalidate()
      context.updateSnapshot = {
        phase: 'available',
        currentVersion: first.version,
        candidate: newer,
      }
    }
    if (outcome === 'refreshed snapshot')
      context.updateSnapshot = { ...context.updateSnapshot, checkedAt: Date.now() }
    if (outcome === 'paused auto download') {
      context.loadRendererPreferences = () => ({ autoDownloadUpdates: false })
      context.updateSnapshot = { ...context.updateSnapshot, phase: 'available' }
    }
    finish()
    await Promise.all([firstCheck, joined])
    if (outcome === 'invalidated' || outcome === 'newer selected while offline') {
      assert.equal(h.snapshot().candidate, newer)
      assert.equal(h.snapshot().phase, 'available')
      assert.equal(h.snapshot().error, undefined)
      return
    }
    if (outcome === 'withdrawn' || outcome === 'other after withdrawal') {
      assert.notEqual(h.snapshot().phase, 'ready')
      assert.equal(h.snapshot().errorFallback, 'activation_candidate_changed')
      assert.equal(recoveries, 1)
      return
    }
    if (outcome.startsWith('native ')) {
      assert.equal(h.snapshot().phase, 'failed')
      assert.equal(h.snapshot().errorOrigin, 'preparation')
      assert.equal(h.snapshot().readyOrigin, undefined)
      assert.equal(validations, 1)
      return
    }
    if (outcome === 'offline') {
      assert.notEqual(h.snapshot().phase, 'ready')
      assert.match(h.snapshot().error ?? '', /offline/)
    }
    if (outcome === 'other while offline') {
      assert.equal(h.snapshot().phase, 'available')
      assert.equal(h.snapshot().candidate, newer)
      await h.invoke('start', newer.id)
      assert.equal(h.counts().prepares, 2)
      return
    }
    if (outcome === 'other after offline' || outcome === 'other after policy read interruption') {
      assert.equal(h.snapshot().phase, 'available')
      assert.equal(h.snapshot().candidate, newer)
    }
    if (autoDownloadOther) {
      await context.updatePreparation.settled()
      assert.equal(context.updatePreparation.candidate, newer)
      assert.equal(h.counts().prepares, 2)
      return
    }
    if (outcome === 'post-validation interruption') {
      assert.equal(interrupted, true)
      assert.equal(h.snapshot().phase, 'failed')
      assert.equal(h.snapshot().readyOrigin, undefined)
    }
    if (outcome.startsWith('peer changed')) {
      assert.notEqual(h.snapshot().phase, 'ready')
      assert.equal(h.snapshot().candidate, first)
      assert.equal(h.snapshot().error, undefined)
    }
    await h.invoke('check')
    assert.equal(h.snapshot().phase, 'ready')
    assert.equal(h.snapshot().candidate, first)
    if (otherListed) assert.equal(h.snapshot().latestCandidate, newer)
    if (outcome === 'same build second format')
      assert.equal(h.snapshot().latestCandidate, undefined)
    assert.equal(h.snapshot().readyOrigin, undefined)
    assert.equal(validations, offlineOnce || outcome.startsWith('peer changed') ? 2 : 1)
    assert.ok(nativeChecks >= 1)
    assert.equal(h.counts().prepares, 1)
  })
}

test('a manual check joining an older policy discards its failure and remains retryable', async () => {
  for (const state of ['idle', 'ready', 'newer-snapshot'] as const) {
    const h = await harness()
    if (state !== 'ready')
      h.context.updateSnapshot = { phase: 'idle', currentVersion: first.version }
    let posted!: () => void
    let fail!: (error: Error) => void
    const started = new Promise<void>((resolve) => {
      posted = resolve
    })
    let requests = 0
    const checks = new UpdateChecks(async () => {
      if (++requests > 1) throw new Error('current policy unavailable')
      return new Promise((_resolve, reject) => {
        fail = reject
        posted()
      })
    })
    Object.assign(h.context, { updateChecks: checks })
    Object.assign(h.context.updater, {
      ActivationCandidateChanged,
      previewUpdatesEnabled: () => true,
      refreshPreviewPolicyRevision: () => 2,
      previewPolicyRevision: () => 2,
    })
    const background = checks.run()
    await started
    const manual = h.invoke('check')
    if (state === 'newer-snapshot')
      h.context.updateSnapshot = {
        phase: 'available',
        currentVersion: first.version,
        candidate: newer,
      }
    fail(new ActivationCandidateChanged('old policy', { policyChanged: true }))
    await Promise.all([manual, assert.rejects(background, /old policy/)])
    assert.equal(requests, 1)
    const snapshot = h.snapshot()
    assert.equal(snapshot.phase, state === 'newer-snapshot' ? 'available' : state)
    assert.equal(
      snapshot.candidate?.id,
      state === 'newer-snapshot' ? newer.id : state === 'ready' ? first.id : undefined
    )
    assert.equal(snapshot.error, undefined)
    await h.invoke('check')
    assert.equal(requests, 2)
    assert.match(h.snapshot().error ?? '', /current policy unavailable/)
    assert.equal(h.snapshot().candidate, snapshot.candidate)
  }
})

test('an invalidated check cannot publish a failure or delay the next check after recovery', async () => {
  const h = await harness()
  let fail!: (error: Error) => void
  let requests = 0
  const checks = new UpdateChecks(async () => {
    if (++requests === 1)
      return new Promise((_resolve, reject) => {
        fail = reject
      })
    return { has_update: false, latest: null }
  })
  const context = Object.assign(h.context, {
    updateChecks: checks,
    completeUpdateLaunch: undefined,
    PERIODIC_UPDATE_CHECK_INTERVAL_MS: 60_000,
    updateSnapshot: { phase: 'idle', currentVersion: first.version } as UpdateSnapshot,
  })
  Object.assign(context.updater, {
    ActivationCandidateChanged,
    previewUpdatesEnabled: () => true,
    refreshPreviewPolicyRevision: () => 2,
    previewPolicyRevision: () => 2,
  })
  runInNewContext('runBackgroundUpdateCheck()', context)
  const manual = h.invoke('check')
  await Promise.resolve()
  checks.invalidate()
  runInNewContext('runBackgroundUpdateCheck()', context)
  await h.invoke('check')
  await new Promise<void>((resolve) => setImmediate(resolve))
  const fresh = h.snapshot()
  assert.equal(fresh.phase, 'up-to-date')
  assert.equal(context.updateCheckRetryAt, 0)
  fail(new Error('HTTP 503'))
  await manual
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(requests, 2)
  assert.equal(h.snapshot(), fresh)
  assert.equal(context.updateCheckRetryAt, 0)
})

test('an active native preparation remains observable while it owns the update', async () => {
  const h = await harness('darwin')
  h.context.updater.macHandoffCommitted = () => true
  h.context.updateSnapshot = {
    ...h.context.updateSnapshot,
    phase: 'failed',
    errorOrigin: 'preparation',
    errorFallback: 'activation_pending',
  }
  h.schedule()
  assert.equal(h.timers.length, 1)
  assert.ok(h.timers[0] > 0)
})

test('an identified journal conflict stops the periodic timer until an explicit recheck', async () => {
  const h = await harness('darwin')
  const context = Object.assign(h.context, {
    completeUpdateLaunch: undefined,
    decideUpdateRecovery,
    updateHandoffAction,
  })
  context.updateSnapshot = {
    ...context.updateSnapshot,
    phase: 'failed',
    errorOrigin: 'preparation',
    errorFallback: 'activation_pending',
  }
  let inspection = 'repair-required'
  Object.assign(context.updater, {
    checkForUpdate: async () => ({ has_update: false, latest: null }),
    inspectMacPreparationHandoff: async () => inspection,
  })
  const check = runInNewContext(workerSource('updateChecks'), context)
  h.schedule()
  assert.ok(context.backgroundUpdateTimer)
  await check(() => true)
  assert.equal(h.snapshot().errorFallback, 'preparation_repair_required')
  assert.equal(context.backgroundUpdateTimer, null)
  inspection = 'pending'
  await check(() => true)
  assert.equal(h.snapshot().errorFallback, 'activation_pending')
  assert.ok(context.backgroundUpdateTimer)
})

test('periodic checks stay armed for failed preparation but stop after installation handoff', async () => {
  const h = await harness('darwin')
  h.context.updater.macHandoffCommitted = () => true
  h.schedule()
  assert.equal(h.timers.length, 0)
  h.context.updater.macPreparationRecoveryPending = () => true
  h.schedule()
  assert.equal(h.timers.length, 1)
  assert.ok(h.timers[0] > 0)
  h.context.macShutdownReady = true
  h.schedule()
  assert.equal(h.timers.length, 1)
})

test('automatic preparation schedules only the noninteractive pending source after readmission', async () => {
  for (const outcome of [
    'backoff',
    'immediate',
    'disabled',
    'interactive',
    'access unavailable',
    'different digest',
    'newer queued',
    'empty listing',
    'refused',
    'missing',
    'install',
  ] as const) {
    const h = await harness('darwin')
    const { context } = h
    let now = Date.now()
    let runs = 0
    let nextTick: (() => void) | undefined
    const held = { ...first, sha512: 'a'.repeat(128) }
    let listed: LatestVersionMeta | null = held
    if (outcome === 'different digest') listed = { ...held, sha512: 'b'.repeat(128) }
    if (outcome === 'newer queued') listed = newer
    if (outcome === 'empty listing') listed = null
    const delayed =
      outcome === 'backoff' ||
      outcome === 'different digest' ||
      outcome === 'newer queued' ||
      outcome === 'empty listing'
    const policy = { ...context.preparationPolicy, retryBaseMs: 15_000, retryJitter: 0 }
    let initialFailure = delayed
    let saved: PreparationCheckpoint | undefined
    const queue = new UpdatePreparation(
      async ({ candidate, origin, verifySource }) => {
        assert.equal(samePreviewArtifact(candidate, held), true)
        if (initialFailure) return false
        assert.equal(origin, 'background')
        assert.equal(verifySource, true)
        runs++
        return true
      },
      {
        load: () => null,
        save: (checkpoint) => {
          saved = checkpoint
        },
        failed: (error) => {
          throw error
        },
      },
      policy,
      () => now,
      () => 0
    )
    if (initialFailure) {
      queue.request(held)
      await queue.settled()
      initialFailure = false
    }
    if (listed && (outcome === 'different digest' || outcome === 'newer queued'))
      queue.observe(listed)
    Object.assign(context, {
      Date: { now: () => now },
      completeUpdateLaunch: false,
      UPDATE_CHECK_JITTER: 0,
      nextPeriodicUpdateCheckAt: now + context.ACTIVE_UPDATE_CHECK_INTERVAL_MS,
      updatePreparation: queue,
      preparationPolicy: policy,
      loadRendererPreferences: () => ({ autoDownloadUpdates: outcome !== 'disabled' }),
      clearTimeout: () => {
        nextTick = undefined
      },
      setTimeout: (callback: () => void, delay: number) => {
        h.timers.push(delay)
        nextTick = callback
        return { unref() {} }
      },
      updateHandoffAction,
      decideUpdateRecovery,
    })
    context.updateSnapshot = delayed
      ? {
          phase: 'failed',
          candidate: held,
          currentVersion: first.version,
          errorOrigin: 'preparation',
          errorFallback: 'preparation_probe_unavailable',
        }
      : {
          phase: 'available',
          candidate: held,
          currentVersion: first.version,
          errorOrigin: outcome === 'install' ? 'install' : undefined,
        }
    Object.assign(context.updater, {
      macHandoffCommitted: () => true,
      canPrepareMacSuccessor: () => false,
      macSourceVerificationPending: (meta: LatestVersionMeta) => samePreviewArtifact(meta, held),
      checkForUpdate: async () => ({ has_update: !!listed, latest: listed }),
      canResumeMacSourceInBackground: (meta: LatestVersionMeta) => {
        if (outcome === 'access unavailable') return undefined
        return samePreviewArtifact(meta, held) && outcome !== 'interactive'
      },
      observeMacSourceVerification: (meta: LatestVersionMeta) => {
        assert.equal(samePreviewArtifact(meta, held), true)
        if (outcome === 'missing') return null
        if (outcome === 'refused') return 'ineligible'
        return { meta: held }
      },
    })
    const checks = new UpdateChecks(runInNewContext(workerSource('updateChecks'), context))
    Object.assign(context, { updateChecks: checks })
    await checks.run()
    await queue.settled()
    assert.equal(runs, outcome === 'immediate' ? 1 : 0)
    h.schedule()
    if (delayed) {
      assert.equal(h.timers.at(-1), policy.retryBaseMs)
      assert.ok(nextTick)
      now += policy.retryBaseMs
      nextTick()
      await new Promise<void>((resolve) => setImmediate(resolve))
      await queue.settled()
      assert.equal(runs, 1)
      if (outcome === 'newer queued' || outcome === 'different digest') {
        assert.equal(queue.latest, listed)
        assert.equal(saved?.admission?.pending?.candidate, listed)
      }
    } else if (outcome !== 'immediate') {
      assert.equal(queue.latest, null)
      if (outcome === 'access unavailable')
        assert.equal(h.timers.at(-1), context.ACTIVE_UPDATE_CHECK_INTERVAL_MS)
      if (outcome === 'disabled' || outcome === 'interactive' || outcome === 'install')
        assert.equal(nextTick, undefined)
    }
  }
})

for (const fault of ['checkpoint unavailable', 'offline check during backoff'] as const) {
  test(`automatic verification of the requested source resumes after ${fault}`, async (t) => {
    const h = await harness('darwin')
    const { context } = h
    const directory = mkdtempSync(join(tmpdir(), 'scholarseed-source-retry-'))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    const checkpointRoot = join(directory, 'state')
    const checkpointPath = join(checkpointRoot, 'preparation.json')
    const held = { ...first, sha512: 'a'.repeat(128) }
    const policy = { ...context.preparationPolicy, retryBaseMs: 15_000, retryJitter: 0 }
    let now = Date.now()
    let nextTick: (() => void) | undefined
    let writes = 0
    let verifications = 0
    let offline = fault === 'offline check during backoff'
    Object.assign(context, {
      completeUpdateLaunch: false,
      Date: { now: () => now },
      UPDATE_CHECK_JITTER: 0,
      updateHandoffAction,
      nextPeriodicUpdateCheckAt: now + context.ACTIVE_UPDATE_CHECK_INTERVAL_MS,
      clearTimeout: () => {
        nextTick = undefined
      },
      setTimeout: (callback: () => void, delay: number) => {
        h.timers.push(delay)
        nextTick = callback
        return { unref() {} }
      },
      updateSnapshot: {
        phase: 'failed',
        candidate: held,
        currentVersion: first.version,
        errorOrigin: 'preparation',
        errorFallback: 'preparation_failed',
      },
    })
    Object.assign(context.updater, {
      ActivationCandidateChanged,
      macHandoffCommitted: () => true,
      macPreparationReady: () => false,
      canResumeMacSourceInBackground: (meta: LatestVersionMeta) => samePreviewArtifact(meta, held),
      observeMacSourceVerification: (meta: LatestVersionMeta) =>
        samePreviewArtifact(meta, held) ? { meta: held } : null,
      readReadyState: () => null,
      readPreparationCheckpoint: () => null,
      writePreparationCheckpoint: (checkpoint: PreparationCheckpoint) => {
        writes++
        writeJson(checkpointPath, checkpoint)
      },
      checkForUpdate: async () => {
        if (offline) throw new Error('offline')
        return { has_update: true, latest: newer }
      },
    })
    const queue = new UpdatePreparation(
      async ({ candidate, origin, verifySource }) => {
        assert.equal(candidate, held)
        if (origin === 'manual') return false
        assert.equal(verifySource, true)
        verifications++
        return true
      },
      runInNewContext(workerSource('updatePreparation', 1), context),
      policy,
      () => now,
      () => 0,
      () => queueMicrotask(h.schedule)
    )
    Object.assign(context, {
      updatePreparation: queue,
      updateChecks: new UpdateChecks(runInNewContext(workerSource('updateChecks'), context)),
    })
    if (fault === 'checkpoint unavailable') writeFileSync(checkpointRoot, '')
    else {
      assert.ok(queue.request(held))
      await queue.settled()
    }
    await h.invoke('check')
    assert.equal(h.snapshot().errorOrigin, offline ? 'check' : 'preparation')
    assert.ok(h.snapshot().error?.includes(offline ? 'offline' : checkpointRoot))
    assert.equal(verifications, 0)
    h.schedule()
    const tick = async () => {
      assert.ok(nextTick, 'the bound request must retain a scheduled retry')
      const delay = h.timers.at(-1)!
      assert.ok(delay > 0, 'a failed checkpoint must not cause a zero-delay loop')
      now += delay
      nextTick()
      await new Promise<void>((resolve) => setImmediate(resolve))
      await queue.settled()
    }
    if (fault === 'checkpoint unavailable') {
      const before = writes
      assert.equal(h.timers.at(-1), policy.retryBaseMs)
      await h.invoke('check')
      assert.equal(writes, before)
      await tick()
      assert.ok(writes > before)
      assert.equal(verifications, 0)
      assert.equal(h.timers.at(-1), 2 * policy.retryBaseMs)
      rmSync(checkpointRoot)
    } else {
      assert.equal(h.timers.at(-1), policy.retryBaseMs)
      offline = false
    }
    await tick()
    assert.equal(verifications, 1)
    assert.equal(JSON.parse(readFileSync(checkpointPath, 'utf8')).preparedRelease, held.id)
  })
}

test('a temporarily unreadable downloaded owner keeps a periodic check without preparing a successor', async () => {
  const h = await harness('darwin')
  const { context } = h
  const interval = context.ACTIVE_UPDATE_CHECK_INTERVAL_MS
  let now = Date.now()
  let proof: boolean | undefined = true
  let nextTick: (() => void) | undefined
  let checks = 0
  Object.assign(context, {
    Date: { now: () => now },
    nextPeriodicUpdateCheckAt: now - 1,
    UPDATE_CHECK_JITTER: 0,
    completeUpdateLaunch: undefined,
    updateChecks: new UpdateChecks(async () => {
      checks++
      return { has_update: true, latest: newer }
    }),
    clearTimeout: () => {
      nextTick = undefined
    },
    setTimeout: (callback: () => void, delay: number) => {
      h.timers.push(delay)
      nextTick = callback
      return { unref() {} }
    },
  })
  Object.assign(context.updater, {
    macHandoffCommitted: () => true,
    canPrepareMacSuccessor: () => proof,
  })
  h.schedule()
  assert.ok(nextTick)
  proof = undefined
  h.schedule()
  assert.equal(h.timers.at(-1), interval)
  assert.ok(nextTick)
  h.check(newer)
  assert.equal(h.snapshot().latestCandidate, undefined)
  const before = h.counts().prepares
  now += interval
  nextTick()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(checks, 1)
  assert.equal(h.counts().prepares, before)
  assert.equal(h.timers.at(-1), interval)
  assert.ok(nextTick)
  proof = true
  now += interval
  nextTick()
  await new Promise<void>((resolve) => setImmediate(resolve))
  await context.updatePreparation.settled()
  assert.equal(checks, 2)
  assert.equal(h.counts().prepares, before + 1)
  proof = false
  h.schedule()
  assert.equal(nextTick, undefined)
  proof = undefined
  context.macShutdownReady = true
  h.schedule()
  assert.equal(nextTick, undefined)
})

for (const [outcome, fallback] of [
  ['pending', 'activation_pending'],
  ['repair-required', 'preparation_repair_required'],
  ['replaced', 'preparation_failed'],
] as const) {
  test(`background macOS recovery respects the current preparation: ${outcome}`, async () => {
    const h = await harness('darwin')
    const context = Object.assign(h.context, {
      updateChecks: new UpdateChecks(async () => ({ has_update: false, latest: null })),
      completeUpdateLaunch: undefined,
      UPDATE_CHECK_JITTER: 0,
      decideUpdateRecovery,
    })
    context.updateSnapshot = {
      ...h.snapshot(),
      phase: 'failed',
      errorOrigin: 'preparation',
      errorFallback: 'preparation_failed',
    }
    let attempts = 0
    Object.assign(context.updater, {
      macHandoffCommitted: () => true,
      macPreparationRecoveryPending: () => true,
      recoverMacPreparation: async () => {
        attempts++
        if (outcome === 'replaced') {
          context.updateSnapshot = { ...context.updateSnapshot, candidate: newer }
          return 'repair-required'
        }
        return outcome
      },
    })
    const before = h.counts().prepares
    runInNewContext('runBackgroundUpdateCheck()', context)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(attempts, 1)
    assert.equal(h.snapshot().candidate, outcome === 'replaced' ? newer : first)
    assert.equal(h.snapshot().errorFallback, fallback)
    assert.equal(h.counts().prepares, before)
    assert.equal(h.timers.length, outcome === 'repair-required' ? 0 : 1)
  })
}

test('an invalidated background poll cannot replace a newer macOS startup decision after recovery', async () => {
  const h = await harness('darwin')
  const checks = new UpdateChecks(async () => ({ has_update: false, latest: null }))
  let enter!: () => void
  let resume!: () => void
  const started = new Promise<void>((resolve) => {
    enter = resolve
  })
  const context = Object.assign(h.context, {
    updateChecks: checks,
    completeUpdateLaunch: undefined,
    UPDATE_CHECK_JITTER: 0,
    macStartupDecision: 'original',
  })
  Object.assign(context.updater, {
    macPreparationRecoveryPending: () => true,
    recoverMacPreparation: async () => {
      enter()
      await new Promise<void>((resolve) => {
        resume = resolve
      })
      return { admission: 'failed' }
    },
  })
  runInNewContext('runBackgroundUpdateCheck()', context)
  await started
  checks.invalidate()
  context.macStartupDecision = 'replacement'
  resume()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(context.macStartupDecision, 'replacement')
})

for (const enabled of [false, true]) {
  test(`a reserved macOS release keeps checking for newer builds (automatic=${enabled})`, async () => {
    const h = await harness('darwin')
    const { context } = h
    context.updater.macHandoffCommitted = () => true
    context.loadRendererPreferences = () => ({ autoDownloadUpdates: enabled })
    h.schedule()
    h.check(newer)
    assert.equal(context.updatePreparation.latest?.id, newer.id)
    assert.equal(context.updatePreparation.running, false)
    assert.equal(h.timers.length, 0)
    assert.equal(context.updateSnapshot.latestCandidate, undefined)
    context.updater.canPrepareMacSuccessor = () => true
    h.schedule()
    assert.equal(h.timers.length, 1)
    let finish!: () => void
    const waiting = new Promise<void>((resolve) => {
      finish = resolve
    })
    const attempts: string[] = []
    context.updatePreparation = new UpdatePreparation(
      async ({ origin, candidate }) => {
        attempts.push(origin)
        await waiting
        if (enabled) context.updateSnapshot = { ...context.updateSnapshot, candidate }
        return enabled
      },
      undefined,
      context.preparationPolicy
    )
    h.check(newer)
    await Promise.resolve()
    assert.equal(context.updateSnapshot.phase, 'ready')
    assert.equal(context.updateSnapshot.candidate?.id, first.id)
    assert.equal(h.snapshot().latestCandidate?.id, newer.id)
    assert.deepEqual(attempts, enabled ? ['background'] : [])
    let answered = false
    const response = h.invoke('start', newer.id).then((value) => {
      answered = true
      return value as { ok: boolean; errorFallback?: string }
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(answered, false, 'accepting the request does not establish readiness')
    assert.deepEqual(attempts, [enabled ? 'background' : 'manual'])
    assert.equal(context.updateSnapshot.candidate?.id, first.id)
    finish()
    const result = await response
    assert.equal(result.ok, enabled)
    assert.equal(result.errorFallback, enabled ? undefined : 'preparation_failed')
    assert.equal(context.updateSnapshot.phase, 'ready')
    assert.equal(context.updateSnapshot.candidate?.id, enabled ? newer.id : first.id)
  })
}

test('a persisted archive limit projects the failure on the first cold update check', async () => {
  const h = await harness('darwin')
  let checkpoint: PreparationCheckpoint | null = null
  const persistence = {
    load: () => checkpoint,
    save: (value: PreparationCheckpoint) => {
      checkpoint = value
    },
    failed: (error: unknown) => {
      throw error
    },
  }
  const old = new UpdatePreparation(
    async () => 'archive-limit',
    persistence,
    backgroundPreparationPolicy('darwin')
  )
  old.offer(newer)
  await old.settled()
  h.context.updatePreparation = new UpdatePreparation(
    async () => {
      assert.fail('cold start must not prepare the rejected archive again')
    },
    persistence,
    backgroundPreparationPolicy('darwin')
  )
  h.context.updateSnapshot = { phase: 'idle', currentVersion: '0.2.0' }
  for (const enabled of [true, false]) {
    h.context.loadRendererPreferences = () => ({ autoDownloadUpdates: enabled })
    h.context.updateSnapshot = { phase: 'idle', currentVersion: '0.2.0' }
    h.check(newer)
    assert.equal(h.context.updateSnapshot.phase, 'failed')
    assert.equal(h.context.updateSnapshot.errorFallback, 'install_archive_limit')
    assert.equal(h.context.updateSnapshot.errorOrigin, 'preparation')
    h.context.updateSnapshot = { phase: 'ready', currentVersion: '0.2.0', candidate: first }
    h.check(newer)
    assert.equal(h.context.updateSnapshot.phase, 'ready')
    assert.equal(h.context.updateSnapshot.candidate?.id, first.id)
    assert.equal(h.context.updateSnapshot.latestCandidate, undefined)
  }
})

test('offering a ZIP for the natively ready build preserves its DMG receipt and restart action', async () => {
  const h = await harness('darwin')
  h.context.updater.macHandoffCommitted = () => true
  h.context.updater.canPrepareMacSuccessor = () => true
  const zip: LatestVersionMeta = {
    ...first,
    artifact_kind: 'macos-zip',
    file_size: 100,
    sha512: 'b'.repeat(128),
  }
  h.check(zip)
  await h.context.updatePreparation.settled()
  assert.equal(h.counts().prepares, 1)
  assert.deepEqual(h.context.updateSnapshot.candidate, first)
  assert.equal(h.context.updateSnapshot.phase, 'ready')
  assert.equal(h.context.updateSnapshot.latestCandidate, undefined)
  assert.equal(h.context.updatePreparation.decision(true).reason, 'already-ready')
})

test('a ready release stays selectable as an oversized successor is retried with its published ZIP', async () => {
  const h = await harness('darwin')
  const { context } = h
  context.updater.macHandoffCommitted = () => true
  context.updater.canPrepareMacSuccessor = () => true
  const zip: LatestVersionMeta = {
    ...newer,
    artifact_kind: 'macos-zip',
    file_size: 100,
    sha512: 'b'.repeat(128),
  }
  let complete!: () => void
  const verifying = new Promise<void>((resolve) => {
    complete = resolve
  })
  const attempts: LatestVersionMeta[] = []
  context.updatePreparation = new UpdatePreparation(
    async ({ candidate }) => {
      attempts.push(candidate)
      if (!candidate.artifact_kind) return 'archive-limit'
      await verifying
      context.updateSnapshot = { ...context.updateSnapshot, candidate }
      return true
    },
    undefined,
    context.preparationPolicy
  )
  h.check(newer)
  await context.updatePreparation.settled()
  h.check(newer)
  assert.equal(context.updateSnapshot.latestCandidate, undefined)
  h.check(zip)
  const response = h.invoke('start', zip.id)
  assert.equal(context.updateSnapshot.phase, 'ready')
  assert.deepEqual(context.updateSnapshot.candidate, first)
  complete()
  assert.equal(((await response) as { ok: boolean }).ok, true)
  assert.deepEqual(attempts, [newer, zip])
  assert.deepEqual(context.updateSnapshot.candidate, zip)
})

test('manual download becomes available when a ZIP replaces the same build’s oversized DMG', async () => {
  const h = await harness('darwin')
  const dmg = { ...newer, file_size: 200, sha512: 'a'.repeat(128) }
  const zip: LatestVersionMeta = {
    ...dmg,
    artifact_kind: 'macos-zip',
    file_size: 100,
    sha512: 'b'.repeat(128),
  }
  const attempts: LatestVersionMeta[] = []
  h.context.updatePreparation = new UpdatePreparation(
    async ({ candidate }) => {
      attempts.push(candidate)
      if (!candidate.artifact_kind) return 'archive-limit'
      h.context.updateSnapshot = { phase: 'ready', candidate, currentVersion: first.version }
      return true
    },
    undefined,
    h.context.preparationPolicy
  )
  h.context.loadRendererPreferences = () => ({ autoDownloadUpdates: false })
  h.context.updateSnapshot = { phase: 'idle', currentVersion: first.version }
  h.context.updatePreparation.request(dmg)
  await h.context.updatePreparation.settled()
  h.check(dmg)
  assert.equal(h.context.updateSnapshot.errorFallback, 'install_archive_limit')
  for (let check = 0; check < 2; check++) {
    h.check(zip)
    const state = h.context.updateSnapshot
    assert.equal(state.phase, 'available')
    assert.deepEqual(state.candidate, zip)
    assert.equal(state.errorFallback, undefined)
    assert.equal(state.errorOrigin, undefined)
    assert.equal(state.resumable, undefined)
  }
  assert.deepEqual(attempts, [dmg])
  const result = (await h.invoke('start', zip.id)) as { ok: boolean }
  assert.equal(result.ok, true)
  assert.deepEqual(attempts, [dmg, zip])
})

for (const platform of ['win32', 'darwin'] as const)
  test(`${platform} install rejection survives periodic and failed manual checks`, async () => {
    const h = await harness(platform)
    h.context.updateSnapshot = {
      ...h.context.updateSnapshot,
      phase: 'failed',
      errorOrigin: 'install',
      errorFallback: 'activation_unavailable',
    }
    for (let i = 0; i < 5; i++) h.check()
    await h.invoke('check')
    assert.equal(h.context.updateSnapshot.errorOrigin, 'install')
    assert.equal(h.context.updateSnapshot.errorFallback, 'activation_unavailable')
    assert.equal(h.counts().prepares, 1)
    h.check(newer)
    await h.context.updatePreparation.settled()
    assert.equal(h.counts().prepares, 2, 'safe failure must still allow a genuinely newer release')
  })

test('the shell publishes, returns and restores the acknowledged announcement', async () => {
  const h = await harness()
  const events: UpdateSnapshot[] = []
  h.context.sendToMainWindow = (channel, snapshot) => {
    assert.equal(channel, 'scholarseed:update-state')
    events.push(snapshot)
  }
  const key = updateCandidateKey(first)
  assert.ok(key)
  assert.equal(await h.invoke('announce-ack'), true)
  assert.equal(events.length, 1)
  assert.equal(events[0].announcedKey, key)
  assert.equal(h.snapshot(), events[0])

  h.context.updateStartupVerification = 'verified'
  h.context.latest = newer
  const available = runInNewContext(
    "publishUpdateSnapshot({phase: 'available', currentVersion: '0.2.0', candidate: latest})",
    h.context
  )
  assert.equal(events.length, 2)
  assert.equal(events[1], available)
  assert.equal(available, h.snapshot())
  assert.equal(available.startupVerification, undefined)
  assert.equal(available.announcedKey, key)
  runInNewContext('updateSnapshot = undefined; updateAnnouncedKey = null', h.context)
  assert.equal(h.snapshot().announcedKey, key)
})

for (const interrupted of ['details', 'owner observation'] as const)
  test(`a successor can retry a transient ${interrupted} failure after a rejected native owner`, async () => {
    const h = await harness('darwin')
    const { context } = h
    let online = false
    let promoted = false
    let validations = 0
    let primaryInspections = 0
    const owner = { meta: first }
    function restartReadiness(candidate: LatestVersionMeta) {
      if (promoted && candidate.id === newer.id) return 'ready'
      if (!promoted && candidate.id === first.id) return 'ineligible'
      return 'invalid'
    }
    Object.assign(context, {
      decideUpdateRecovery,
      appQuitting: false,
      completeUpdateLaunch: false,
      redactDiagnosticError: String,
      runBackgroundUpdateCheck: () => {},
    })
    Object.assign(context.updater, {
      ActivationCandidateChanged,
      resolveDesktopConfig: () => ({ buildNumber: '202610150001' }),
      macHandoffCommitted: () => true,
      macHandoffReady: () => true,
      readRetainedMacPreparation: () =>
        interrupted === 'owner observation' && !online ? null : owner,
      observeRetainedMacPreparation: () =>
        interrupted === 'owner observation' && !online ? undefined : owner,
      inspectMacPreparationHandoff: async () => {
        primaryInspections++
        return null
      },
      canPrepareMacSuccessor: () => true,
      macRestartReadiness: restartReadiness,
      macPreparationReady: (candidate: LatestVersionMeta) =>
        restartReadiness(candidate) === 'ready',
      previewCandidateValidated: (candidate: LatestVersionMeta) =>
        candidate.id === newer.id && online,
      isUpdateRejected: (candidate: LatestVersionMeta) => candidate.id === first.id,
      updateCandidateEligible: (candidate: LatestVersionMeta) => candidate.id !== first.id,
      validatePreviewCandidate: async (candidate: LatestVersionMeta) => {
        assert.equal(candidate.id, newer.id)
        validations++
        if (interrupted === 'details' && !online) throw new UpdateTransportError(503)
      },
      prepareMacSuccessor: async (
        _candidate: LatestVersionMeta,
        _progress: unknown,
        _log: unknown,
        _signal: AbortSignal,
        canPromote: () => boolean
      ) => {
        assert.equal(canPromote(), true)
        promoted = true
        return { ok: true, mode: 'auto' }
      },
    })
    context.updatePreparation = new UpdatePreparation(
      runInNewContext(workerSource('updatePreparation'), context),
      undefined,
      context.preparationPolicy
    )
    context.updateSnapshot = {
      phase: 'failed',
      currentVersion: first.version,
      errorOrigin: 'check',
      errorFallback: 'activation_candidate_changed',
    }
    context.loadRendererPreferences = () => ({ autoDownloadUpdates: false })
    h.check(newer)
    assert.equal(((await h.invoke('start', newer.id)) as { ok: boolean }).ok, false)
    assert.equal(primaryInspections, 0)
    assert.equal(promoted, false)
    assert.equal(updateHandoffBlocked(h.snapshot().errorFallback), false)
    online = true
    assert.equal(((await h.invoke('start', newer.id)) as { ok: boolean }).ok, true)
    assert.equal(validations, interrupted === 'details' ? 2 : 1)
    assert.equal(primaryInspections, 0)
    assert.equal(h.snapshot().phase, 'ready')
    assert.equal(h.snapshot().candidate?.id, newer.id)
  })

test('manual preparation rejects a ready snapshot for a different artifact of the requested build', async () => {
  const h = await harness('darwin')
  const zip: LatestVersionMeta = { ...newer, artifact_kind: 'macos-zip' }
  h.context.updateSnapshot = { phase: 'available', currentVersion: first.version, candidate: zip }
  h.context.updatePreparation = new UpdatePreparation(async () => {
    h.context.updateSnapshot = { ...h.context.updateSnapshot, phase: 'ready', candidate: newer }
    return true
  })
  const result = (await h.invoke('start', zip.id)) as { ok: boolean }
  assert.equal(result.ok, false)
})

test('macOS update checks preserve the staged wait state until the user continues', async () => {
  const h = await harness('darwin')
  const { context } = h
  const candidate = { ...newer, sha512: 'a'.repeat(128) }
  let probeUnavailable = false
  const interactions: boolean[] = []
  const phases: UpdateSnapshot['phase'][] = []
  const outcomes: string[] = []
  Object.assign(context, {
    completeUpdateLaunch: false,
    decideUpdateRecovery,
    runBackgroundUpdateCheck: () => {},
    redactDiagnosticError: String,
    sendToMainWindow: (_channel: string, snapshot: UpdateSnapshot) => phases.push(snapshot.phase),
  })
  Object.assign(context.updater, {
    resolveDesktopConfig: () => ({ buildNumber: '202610150001' }),
    isUpdateRejected: () => false,
    observeRetainedMacPreparation: () => null,
    validatePreviewCandidate: async () => {},
    inspectMacPreparationHandoff: async () => (probeUnavailable ? 'probe-unavailable' : {}),
    stageUpdate: async (candidate: LatestVersionMeta) => ({ ok: true, ready: { meta: candidate } }),
    prepareMacUpdate: async (
      _id: string,
      _progress: unknown,
      _log: unknown,
      _signal: unknown,
      _startup: unknown,
      allowInteraction: boolean
    ) => {
      interactions.push(allowInteraction)
      return interactions.length === 3 ? { ok: true } : { ok: false, awaitingUser: true }
    },
    previewCandidateValidated: () => true,
    macRestartReadiness: () => 'ready',
    logUpdateEvent: (_log: unknown, event: { event: string; result?: string }) => {
      if (event.event === 'finish' && event.result) outcomes.push(event.result)
    },
  })
  const queue = new UpdatePreparation(
    runInNewContext(workerSource('updatePreparation'), context),
    undefined,
    context.preparationPolicy
  )
  context.updatePreparation = queue
  context.updateSnapshot = { phase: 'available', currentVersion: first.version, candidate }
  h.check(candidate)
  await queue.settled()
  h.check(candidate)
  assert.equal(h.snapshot().phase, 'awaiting-user')
  assert.equal(h.snapshot().candidate, candidate)
  assert.equal(h.snapshot().errorFallback, undefined)
  assert.equal(h.snapshot().nextBackgroundPreparationAt, undefined)
  assert.deepEqual(interactions, [false])

  phases.length = 0
  for (const digest of [undefined, 'f'.repeat(128)]) {
    assert.equal(((await h.invoke('start', candidate.id, digest)) as { ok: boolean }).ok, false)
  }
  assert.deepEqual(interactions, [false])
  assert.equal(
    ((await h.invoke('start', candidate.id, candidate.sha512)) as { ok: boolean }).ok,
    false
  )
  assert.deepEqual(phases, ['preparing', 'awaiting-user'])
  assert.equal(queue.decision(true).reason, 'awaiting-user')
  h.check(candidate)
  assert.deepEqual(interactions, [false, true])

  probeUnavailable = true
  assert.equal(
    ((await h.invoke('start', candidate.id, candidate.sha512)) as { ok: boolean }).ok,
    false
  )
  assert.equal(h.snapshot().phase, 'awaiting-user')
  assert.equal(queue.decision(true).reason, 'awaiting-user')
  assert.deepEqual(interactions, [false, true])
  probeUnavailable = false

  phases.length = 0
  assert.equal(
    ((await h.invoke('start', candidate.id, candidate.sha512)) as { ok: boolean }).ok,
    true
  )
  assert.deepEqual(phases, ['preparing', 'ready'])
  assert.deepEqual(interactions, [false, true, true])
  assert.deepEqual(outcomes, ['awaiting-user', 'awaiting-user', 'awaiting-user', 'ready'])
})

test('a new candidate consumes the previous success receipt before it is published', async () => {
  const { context } = await harness('darwin')
  context.updateStartupVerification = 'verified'
  runInNewContext(
    "publishUpdateSnapshot({ phase: 'up-to-date', currentVersion: '0.2.0' })",
    context
  )
  assert.equal(context.updateSnapshot.startupVerification, 'verified')

  runInNewContext(
    "publishUpdateSnapshot({ phase: 'available', currentVersion: '0.2.0', candidate: latest })",
    context
  )
  assert.equal(context.updateSnapshot.candidate?.id, first.id)
  assert.equal(context.updateSnapshot.announcedKey, undefined)
  assert.equal(context.updateSnapshot.startupVerification, undefined)

  runInNewContext(
    "publishUpdateSnapshot({ phase: 'up-to-date', currentVersion: '0.2.0' })",
    context
  )
  assert.equal(context.updateSnapshot.startupVerification, undefined)
})

test('native preparation never publishes a workbench-blocking restart, while quiescence does', async () => {
  const current = await harness('darwin')
  const controller = new AbortController()
  const context = current.context
  context.updateInstallAbort = controller
  runInNewContext("publishUpdateSnapshot({...updateSnapshot, phase: 'preparing'})", context)
  assert.equal(context.updateSnapshot.restartPending, false)
  assert.equal(context.updateSnapshot.restartPreparing, true)
  assert.equal(context.updateSnapshot.phase, 'preparing')
  runInNewContext("publishUpdateSnapshot({...updateSnapshot, phase: 'installing'})", context)
  assert.equal(context.updateSnapshot.restartPending, true)
  assert.equal(context.updateSnapshot.restartPreparing, false)
  controller.abort()
  runInNewContext("publishUpdateSnapshot({...updateSnapshot, phase: 'ready'})", context)
  assert.equal(context.updateSnapshot.restartPending, false)
})

test('expired preparation deadlines cannot spin the timer after install failure', async () => {
  const h = await harness('darwin')
  h.context.updateSnapshot = {
    ...h.context.updateSnapshot,
    errorOrigin: 'install',
    errorFallback: 'activation_unavailable',
  }
  h.context.updatePreparation.decision = () => ({ reason: 'failure-backoff', at: 1 })
  h.schedule()
  assert.equal(h.timers.length, 1)
  assert.ok(h.timers[0] > 50_000 && h.timers[0] <= 60_000)
})

test('only transport and sharing contention is transient, not trust, permissions or transactions', () => {
  for (const code of ['EBUSY', 'ECONNRESET', 'ETIMEDOUT'])
    assert.equal(transientUpdateFailure({ code }), true)
  for (const code of ['EACCES', 'EPERM', 'ESTALE', 'ERR_TERMINAL_RELEASE'])
    assert.equal(transientUpdateFailure({ code }), false)
  for (const status of [408, 429, 503])
    assert.equal(transientUpdateFailure(new UpdateTransportError(status)), true)
  for (const status of [401, 403, 404, 409])
    assert.equal(transientUpdateFailure(new UpdateTransportError(status)), false)
  assert.equal(transientUpdateFailure(new Error('signature invalid')), false)
  assert.equal(transientUpdateFailure(new DOMException('request timed out', 'TimeoutError')), true)
  assert.equal(transientUpdateFailure(new DOMException('cancelled', 'AbortError')), false)
})

test('retry is bounded, preserves cancellation and never retries nontransient errors', async () => {
  let calls = 0
  assert.equal(
    await retryUpdate(async () => {
      if (++calls === 1) throw new UpdateTransportError(503)
      return 'ok'
    }),
    'ok'
  )
  assert.equal(calls, 2)
  calls = 0
  await assert.rejects(
    retryUpdate(async () => {
      calls++
      throw new Error('binding changed')
    }),
    /binding/
  )
  assert.equal(calls, 1)
  const controller = new AbortController()
  calls = 0
  await assert.rejects(
    retryUpdate(async () => {
      calls++
      controller.abort()
      throw new UpdateTransportError(503)
    }, controller.signal)
  )
  assert.equal(calls, 1)
})

test('transient exhaustion stops after three attempts rather than extending indefinitely', async () => {
  let calls = 0
  await assert.rejects(
    retryUpdate(async () => {
      calls++
      throw new UpdateTransportError(503)
    }),
    /503/
  )
  assert.equal(calls, 3)
})

for (const [channel, boundary] of [
  ['preview', 'manual'],
  ['preview', 'automatic'],
  ['preview', 'checkpoint failure'],
  ['preview', 'offered package readmitted after checkpoint failure'],
  ['preview', 'initial offer checkpoint failure'],
  ['preview', 'initial offer checkpoint and eligibility read failure'],
  ['release', 'initial offer checkpoint failure'],
  ['release', 'initial offer checkpoint and eligibility read failure'],
  ['preview', 'stale policy'],
  ['preview', 'stale empty result'],
  ['preview', 'running worker'],
  ['preview', 'install'],
  ['preview', 'different receipt'],
  ['preview', 'prepared package withdrawn by a peer'],
  ['preview', 'prepared package retained after install failure'],
] as const) {
  test(`a Windows ${channel} check reconciles its prepared package: ${boundary}`, async (t) => {
    const h = await harness('win32')
    const { context } = h
    const ready = { ...first, id: 'prepared', channel, sha512: 'a'.repeat(128) }
    const current = { ...ready, ...newer, sha512: 'c'.repeat(128) }
    const excluded = { ...current, id: 'next-version', version: '0.2.1', sha512: 'd'.repeat(128) }
    let revision = 1
    let ownerValidatedAt = revision
    let changeAgain = false
    let failCheckpoint = false
    const readmitted = boundary === 'offered package readmitted after checkpoint failure'
    const failedObservation = boundary === 'initial offer checkpoint and eligibility read failure'
    const firstOffer = boundary === 'initial offer checkpoint failure' || failedObservation
    let interrupted = false
    let checkpointPath: string | undefined
    let failedWrites = 0
    if (firstOffer || readmitted) {
      const directory = mkdtempSync(join(tmpdir(), 'scholarseed-windows-offer-'))
      t.after(() => rmSync(directory, { recursive: true, force: true }))
      checkpointPath = join(directory, 'preparation.json')
    }
    let offline = false
    let automatic = false
    let finishWorker: (() => void) | undefined
    const prepared: LatestVersionMeta[] = []
    let listed = excluded
    const withdrawn = boundary === 'prepared package withdrawn by a peer'
    const failedInstall = boundary === 'prepared package retained after install failure'
    let rejectionPath: string | undefined
    let installationAttempts = 0
    let helperCloses = 0
    const receipt = {
      candidate: ready,
      update: {
        lock: async () => {
          installationAttempts++
        },
        verify: async () => {},
        apply: () => assert.fail('an occupied installation must not commit'),
        close: async () => {
          if (!withdrawn && !failedInstall) assert.fail('closed a retained helper')
          helperCloses++
        },
      },
    }
    const runtime = Object.assign(context, {
      windowsPrepared: receipt,
      sameUpdateArtifactIdentity,
      updateSnapshot: { phase: 'ready', currentVersion: first.version, candidate: ready },
      loadRendererPreferences: () => ({ autoDownloadUpdates: automatic }),
    })
    const allowed = (candidate: LatestVersionMeta) =>
      channel === 'release' ||
      previewAllows(
        { scope: revision === 2 ? 'current-version' : 'current-line' },
        first.version,
        '202610152000',
        candidate
      )
    const rejected = (candidate: LatestVersionMeta) =>
      rejectionPath !== undefined &&
      rejections.rejectedRevision(rejections.load(rejectionPath, readRecord).state, candidate) !==
        undefined
    Object.assign(context.updater, {
      ActivationCandidateChanged,
      readPreparationCheckpoint: () => null,
      writePreparationCheckpoint: (checkpoint: PreparationCheckpoint) => {
        if (failCheckpoint) {
          failCheckpoint = false
          if (checkpointPath) {
            // Preserve the old record while the operating system refuses the atomic replacement.
            const previous = checkpointPath + '.saved'
            renameSync(checkpointPath, previous)
            try {
              mkdirSync(checkpointPath)
              writeJson(checkpointPath, checkpoint, ({ result }) => {
                if (result === 'failed') failedWrites++
              })
            } finally {
              rmSync(checkpointPath, { recursive: true, force: true })
              renameSync(previous, checkpointPath)
            }
          }
          throw Object.assign(new Error('checkpoint temporarily unavailable'), { code: 'EIO' })
        }
        if (checkpointPath) writeJson(checkpointPath, checkpoint)
      },
      checkForUpdate: async () => {
        if (offline) throw new Error('listing temporarily unavailable')
        const result = { has_update: true, latest: listed }
        return channel === 'preview' ? { ...result, previewRevision: revision } : result
      },
      previewUpdatesEnabled: () => channel === 'preview',
      previewPolicyRevision: () => revision,
      refreshPreviewPolicyRevision: () => revision,
      isCurrentPreviewResult: (result: { previewRevision?: number }) =>
        result.previewRevision === undefined || result.previewRevision === revision,
      previewCandidateAllowed: allowed,
      previewCandidateValidated: (candidate: LatestVersionMeta) =>
        ownerValidatedAt === revision && samePreviewArtifact(candidate, ready),
      validatePreviewCandidate: async (candidate: LatestVersionMeta) => {
        assert.ok(samePreviewArtifact(candidate, ready) && allowed(candidate))
        ownerValidatedAt = revision
      },
      discardPreviewPreparation: (_log: unknown, _retained: unknown, expectedRevision: number) =>
        expectedRevision === revision,
      updateCandidateEligible: (candidate: LatestVersionMeta, _log: unknown, mode?: string) => {
        if (
          failedObservation &&
          failedWrites &&
          !interrupted &&
          candidate === ready &&
          mode === 'observe'
        ) {
          interrupted = true
          throw Object.assign(new Error('package eligibility temporarily unavailable'), {
            code: 'EIO',
          })
        }
        const eligible = allowed(candidate) && !rejected(candidate)
        if (!eligible && changeAgain) {
          revision++
          changeAgain = false
        }
        return eligible
      },
    })
    const queue = new UpdatePreparation(
      async ({ candidate }) => {
        prepared.push(candidate)
        if (boundary === 'running worker')
          await new Promise<void>((resolve) => {
            finishWorker = resolve
          })
        context.updateSnapshot = { phase: 'ready', currentVersion: first.version, candidate }
        return true
      },
      runInNewContext(workerSource('updatePreparation', 1), context),
      context.preparationPolicy
    )
    queue.adopt(ready)
    const checks = new UpdateChecks(runInNewContext(workerSource('updateChecks'), context))
    Object.assign(context, {
      updatePreparation: queue,
      updateChecks: checks,
    })
    failCheckpoint = firstOffer
    await h.invoke('check')
    if (checkpointPath) {
      if (readmitted) {
        revision++
        listed = current
        failCheckpoint = true
        await h.invoke('check')
        // The peer widens the scope before the failed retirement is retried.
        revision++
        listed = excluded
      }
      assert.equal(failedWrites, 1)
      assert.equal(interrupted, failedObservation)
      assert.equal(h.snapshot().phase, failedObservation ? 'failed' : 'ready')
      assert.equal(h.snapshot().candidate, ready)
      assert.equal(h.snapshot().errorFallback, 'preparation_failed')
      if (failedObservation) {
        const install = await h.invoke('install', ready.id, false, ready.sha512)
        assert.equal((install as { ok: boolean }).ok, false)
        assert.equal(installationAttempts, 0)
      }
      for (let check = 0; check < 2; check++) {
        await h.invoke('check')
        assert.equal(h.snapshot().phase, 'ready')
        assert.equal(h.snapshot().candidate, ready)
        assert.equal(h.snapshot().latestCandidate, excluded)
        assert.equal(h.snapshot().errorFallback, undefined)
        assert.equal(h.snapshot().errorOrigin, undefined)
        assert.equal(runtime.windowsPrepared, receipt)
        assert.equal(queue.latest, excluded)
        assert.deepEqual(prepared, [])
      }
      assert.equal(queue.claim(ready), true)
      queue.release()
      assert.equal(((await h.invoke('start', excluded.id)) as { ok: boolean }).ok, true)
      assert.deepEqual(prepared, [excluded])
      return
    }
    assert.equal(h.snapshot().latestCandidate, excluded)
    assert.equal(queue.latest, excluded)
    if (withdrawn) {
      const directory = mkdtempSync(join(tmpdir(), 'scholarseed-windows-rejection-'))
      t.after(() => rmSync(directory, { recursive: true, force: true }))
      rejectionPath = join(directory, 'rejected.json')
      const state = rejections.reject([], ready)
      const { history, marker } = rejections.publication(rejectionPath, state, ready, readRecord)
      assert.ok(marker)
      writeJson(rejectionPath, marker)
      writeJson(rejections.historyPath(rejectionPath), history)
      assert.equal(rejections.load(rejectionPath, readRecord).imported, undefined)
    }
    if (failedInstall) {
      Object.assign(context, {
        AbortController,
        BackendMaintenanceRejected,
        WindowsHandoffCancelled,
        WindowsHandoffExitUnconfirmed,
        installationFailure,
        redactDiagnosticError: String,
        backend: null,
        desktopStorage: () => ({ userData: 'profile' }),
        updateDebugArguments: () => [],
        desktopHandoff: { isBusy: () => false },
        assertWindowsInstallationIdle: () => {
          throw Object.assign(new Error('installation in use'), {
            code: 'ERR_UPDATE_INSTALLATION_IN_USE',
          })
        },
      })
      const result = await h.invoke('install', ready.id, false, ready.sha512)
      assert.equal((result as { errorFallback: string }).errorFallback, 'install_in_use')
      assert.equal(context.updateInstallAbort, null)
      assert.equal(context.updateInstallationInProgress, false)
      assert.equal(installationAttempts, 1)
      assert.equal(helperCloses, 1)
    }
    revision++
    listed = current
    changeAgain = boundary === 'stale policy'
    failCheckpoint = boundary === 'checkpoint failure'
    automatic = boundary === 'automatic'
    if (boundary === 'stale empty result') {
      let finish!: () => void
      const entered = new Promise<void>((resolve) => {
        Object.assign(context.updater, {
          checkForUpdate: async () => {
            resolve()
            await new Promise<void>((resume) => {
              finish = resume
            })
            return { previewRevision: revision, has_update: false, latest: null }
          },
        })
      })
      const pending = h.invoke('check')
      await entered
      checks.invalidate()
      finish()
      await pending
      assert.equal(h.snapshot().candidate, ready)
      assert.equal(h.snapshot().latestCandidate, excluded)
      assert.equal(queue.latest, excluded)
      return
    }
    if (boundary === 'running worker') assert.ok(queue.request(excluded))
    if (boundary === 'install') context.updateInstallationInProgress = true
    if (boundary === 'different receipt') receipt.candidate = { ...ready, sha512: 'f'.repeat(128) }
    await h.invoke('check')
    if (boundary === 'running worker') {
      assert.equal(queue.latest, excluded)
      assert.equal(queue.running, true)
      finishWorker!()
      await queue.settled()
      assert.deepEqual(prepared, [excluded])
      return
    }
    if (boundary === 'stale policy' || boundary === 'install' || boundary === 'different receipt') {
      assert.equal(changeAgain, false)
      assert.equal(queue.latest, excluded)
      assert.deepEqual(prepared, [])
      return
    }
    if (boundary === 'checkpoint failure') {
      assert.equal(failCheckpoint, false)
      assert.equal(queue.latest, excluded)
      assert.equal(h.snapshot().phase, 'ready')
      assert.equal(h.snapshot().candidate, ready)
      assert.equal(h.snapshot().errorFallback, 'preparation_failed')
      assert.equal(h.snapshot().latestCandidate, undefined)
      offline = true
      await h.invoke('check')
      assert.equal(h.snapshot().errorOrigin, 'check')
      offline = false
      await h.invoke('check')
      assert.equal(h.snapshot().errorOrigin, undefined)
      assert.equal(h.snapshot().error, undefined)
    }
    if (boundary === 'automatic') {
      await queue.settled()
      assert.deepEqual(prepared, [current])
      assert.equal(queue.latest, current)
      return
    }
    if (withdrawn) {
      assert.equal(helperCloses, 1)
      assert.equal(runtime.windowsPrepared, null)
      if (h.snapshot().phase === 'ready')
        assert.equal(sameUpdateArtifactIdentity(h.snapshot().candidate, ready), false)
      assert.equal(h.snapshot().latestCandidate ?? h.snapshot().candidate, current)
      const restart = await h.invoke('install', ready.id, false, ready.sha512)
      assert.equal((restart as { ok: boolean }).ok, false)
    } else {
      assert.equal(h.snapshot().phase, 'ready')
      assert.equal(h.snapshot().candidate, ready)
      assert.equal(h.snapshot().latestCandidate, current)
    }
    if (failedInstall) {
      assert.equal(helperCloses, 1)
      assert.equal(runtime.windowsPrepared, receipt)
      assert.equal(h.snapshot().errorOrigin, 'install')
      assert.equal(h.snapshot().errorFallback, 'install_in_use')
    }
    assert.equal(queue.latest, current)
    assert.deepEqual(prepared, [])
    assert.equal(((await h.invoke('start', current.id)) as { ok: boolean }).ok, true)
    assert.deepEqual(prepared, [current])
    assert.equal(installationAttempts, failedInstall ? 1 : 0)
  })
}

for (const mode of [
  'manual',
  'automatic',
  'already offered',
  'policy changes again',
  'withdrawn',
  'withdrawn after listing',
  'interrupted after withdrawal',
  'offered checkpoint failure',
  'offered policy read failure',
  'owner and offer outside scope',
  'excluded queue behind current offer',
  'excluded queue without a displayed candidate',
  'unconfirmed slot after withdrawal',
] as const) {
  test(`a current preview check retires only an ineligible queued successor: ${mode}`, async () => {
    const h = await harness('darwin')
    const { context } = h
    const bothOutside =
      mode === 'owner and offer outside scope' || mode.startsWith('excluded queue')
    const initiallyOffered =
      mode === 'already offered' ||
      mode.startsWith('offered ') ||
      bothOutside ||
      mode === 'unconfirmed slot after withdrawal'
    const ready = {
      ...first,
      version: bothOutside ? '0.2.1' : first.version,
      channel: 'preview',
      sha512: 'b'.repeat(128),
    }
    const inScope = { ...ready, ...newer, sha512: 'c'.repeat(128) }
    const oldListing = {
      ...inScope,
      id: 'other-version',
      version: '0.2.2',
      sha512: 'd'.repeat(128),
    }
    let revision = 1
    let narrowed = false
    let withdrawn = false
    let receiptAvailable = true
    let interruptPolicy = false
    let failCheckpoint = false
    let checkpointErrors = 0
    let resets = 0
    let changeAgain = false
    let offline = false
    let listed: LatestVersionMeta | null = oldListing
    let validated = true
    let validations = 0
    const prepared: LatestVersionMeta[] = []
    let finish!: () => void
    const barrier = new Promise<void>((resolve) => {
      finish = resolve
    })
    Object.assign(context.updater, {
      readReadyState: () => ({ meta: ready }),
      readPreparationCheckpoint: () => null,
      writePreparationCheckpoint: () => {
        if (failCheckpoint) {
          failCheckpoint = false
          checkpointErrors++
          throw Object.assign(new Error('checkpoint temporarily unavailable'), { code: 'EIO' })
        }
      },
    })
    context.updatePreparation = new UpdatePreparation(
      async ({ candidate }) => {
        prepared.push(candidate)
        await barrier
        context.updateSnapshot = { phase: 'ready', currentVersion: first.version, candidate }
        return true
      },
      runInNewContext(workerSource('updatePreparation', 1), context),
      context.preparationPolicy
    )
    context.updatePreparation.adopt(ready)
    const allowed = (candidate: LatestVersionMeta) =>
      previewAllows(
        { scope: narrowed ? 'current-version' : 'current-line' },
        first.version,
        '202610152000',
        candidate
      )
    context.updateSnapshot = { phase: 'ready', currentVersion: first.version, candidate: ready }
    context.loadRendererPreferences = () => ({
      autoDownloadUpdates: mode === 'automatic' && narrowed,
    })
    const checks = new UpdateChecks(runInNewContext(workerSource('updateChecks'), context))
    Object.assign(context, {
      updateChecks: checks,
      windowsPrepared: null,
      completeUpdateLaunch: false,
    })
    Object.assign(context.updater, {
      ActivationCandidateChanged,
      checkForUpdate: async () => ({
        previewRevision: revision,
        has_update: !!listed,
        latest: listed,
      }),
      previewUpdatesEnabled: () => true,
      isCurrentPreviewResult: (result: { previewRevision: number }) =>
        result.previewRevision === revision,
      refreshPreviewPolicyRevision: () => revision,
      previewPolicyRevision: () => revision,
      macHandoffCommitted: () => true,
      canPrepareMacSuccessor: () => true,
      discardPreviewPreparation: (
        _log: unknown,
        owner: LatestVersionMeta,
        expectedRevision: number
      ) => {
        assert.equal(owner, ready)
        assert.equal(expectedRevision, revision)
        resets++
        return true
      },
      readRetainedMacPreparation: (expected?: LatestVersionMeta) =>
        receiptAvailable && (!expected || samePreviewArtifact(expected, ready))
          ? { meta: ready }
          : null,
      updateCandidateEligible: (candidate: LatestVersionMeta) => {
        const eligible = allowed(candidate) && !(withdrawn && candidate === oldListing)
        if (changeAgain && !eligible) {
          revision++
          narrowed = false
          changeAgain = false
        }
        return eligible
      },
      previewCandidateAllowed: allowed,
      previewCandidateValidated: () => {
        if (interruptPolicy) {
          interruptPolicy = false
          throw Object.assign(new Error('policy read interrupted'), { code: 'EINTR' })
        }
        return validated
      },
      validateListedCandidate: async (candidate: LatestVersionMeta) => {
        assert.equal(candidate, ready)
        validations++
        if (offline) throw new Error('owner metadata offline')
        validated = true
      },
      macRestartReadiness: () => 'ready',
    })
    await h.invoke('check')
    assert.equal(h.snapshot().latestCandidate, oldListing)
    listed = inScope
    await h.invoke('check')
    assert.equal(h.snapshot().latestCandidate, oldListing)

    if (mode === 'interrupted after withdrawal') {
      withdrawn = true
      interruptPolicy = true
      Object.assign(context, { UPDATE_CHECK_JITTER: 0 })
      runInNewContext('runBackgroundUpdateCheck()', context)
      await new Promise<void>((resolve) => setImmediate(resolve))
      assert.equal(interruptPolicy, false)
      assert.equal(context.updatePreparation.latest, null)
      await h.invoke('check')
      assert.equal(h.snapshot().candidate, ready)
      assert.equal(h.snapshot().latestCandidate, inScope)
      return
    }
    if (mode === 'withdrawn' || mode === 'withdrawn after listing') {
      withdrawn = true
      listed = mode === 'withdrawn' ? null : oldListing
      await h.invoke('check')
      assert.equal(validations, 0)
      assert.equal(h.snapshot().candidate, ready)
      assert.equal(h.snapshot().latestCandidate, undefined)
      assert.equal(context.updatePreparation.latest, null)
      return
    }
    if (initiallyOffered) {
      revision++
      validated = false
      offline = true
      listed = oldListing
      await h.invoke('check')
      assert.equal(h.snapshot().phase, 'available')
      assert.equal(h.snapshot().candidate, oldListing)
      offline = false
      listed = inScope
    }
    if (mode === 'unconfirmed slot after withdrawal') {
      receiptAvailable = false
      withdrawn = true
      listed = oldListing
      const oldView = h.snapshot()
      const result = await checks.run()
      assert.equal(result.has_update, false)
      assert.equal(result.latest, null)
      assert.equal(h.snapshot(), oldView)
      assert.equal(context.updatePreparation.latest, oldListing)
      assert.equal(resets, 0)
      return
    }
    if (mode === 'excluded queue behind current offer')
      context.updateSnapshot = {
        phase: 'available',
        currentVersion: first.version,
        candidate: inScope,
      }
    if (mode === 'excluded queue without a displayed candidate')
      context.updateSnapshot = { phase: 'idle', currentVersion: first.version }
    revision++
    narrowed = true
    changeAgain = mode === 'policy changes again'
    validated = false
    failCheckpoint = mode === 'offered checkpoint failure'
    interruptPolicy = mode === 'offered policy read failure'
    await h.invoke('check')
    if (mode === 'offered checkpoint failure' || mode === 'offered policy read failure') {
      assert.equal(checkpointErrors, mode === 'offered checkpoint failure' ? 1 : 0)
      assert.equal(interruptPolicy, false)
      await h.invoke('check')
    }
    if (mode === 'policy changes again') {
      assert.equal(changeAgain, false)
      assert.equal(h.snapshot().latestCandidate, oldListing)
      assert.equal(context.updatePreparation.latest, oldListing)
      return
    }
    assert.equal(validations, initiallyOffered && !bothOutside ? 2 : 1)
    assert.equal(resets, bothOutside ? 1 : 0)
    assert.equal(h.snapshot().candidate, bothOutside ? inScope : ready)
    assert.equal(h.snapshot().latestCandidate, bothOutside ? undefined : inScope)
    assert.equal(context.updatePreparation.latest, inScope)
    const start = mode !== 'automatic' ? h.invoke('start', inScope.id) : undefined
    finish()
    if (start) assert.equal(((await start) as { ok: boolean }).ok, true)
    await context.updatePreparation.settled()
    assert.equal(context.updatePreparation.candidate, inScope)
    assert.deepEqual(prepared, [inScope])
  })
}

test('manual source verification keeps the requested ZIP when a same-release DMG is queued', async () => {
  const h = await harness('darwin')
  const { context } = h
  const dmg = {
    ...first,
    product_id: 'scholarseed',
    bundle_id: 'org.scholarseed.desktop',
    team_id: 'TESTTEAM',
    channel: 'preview',
    arch_type: 'darwin-arm64',
    file_size: 20,
    sha512: 'd'.repeat(128),
  }
  const zip: LatestVersionMeta = {
    ...dmg,
    artifact_kind: MACOS_UPDATE_ZIP,
    file_size: 10,
    sha512: 'a'.repeat(128),
  }
  const attempts: { candidate: LatestVersionMeta; origin: string; verifySource?: boolean }[] = []
  let held = false
  let now = Date.now()
  const queue = new UpdatePreparation(
    async ({ candidate, origin, verifySource }) => {
      attempts.push({ candidate, origin, verifySource })
      if (attempts.length === 1) {
        // A normal listing arrives while the original download still owns the worker.
        h.check(dmg)
        held = true
        return false
      }
      if (origin === 'background') return false
      if (!verifySource || !samePreviewArtifact(candidate, zip)) return false
      context.updateSnapshot = { phase: 'ready', currentVersion: first.version, candidate }
      return true
    },
    undefined,
    context.preparationPolicy,
    () => now
  )
  Object.assign(context, {
    completeUpdateLaunch: false,
    updatePreparation: queue,
    loadRendererPreferences: () => ({ autoDownloadUpdates: true }),
  })
  Object.assign(context.updater, {
    macHandoffCommitted: () => held,
    macSourceVerificationPending: (candidate: LatestVersionMeta) =>
      held && samePreviewArtifact(candidate, zip),
    canResumeMacSourceInBackground: (candidate: LatestVersionMeta) =>
      held && samePreviewArtifact(candidate, zip),
    observeMacSourceVerification: () => ({ meta: zip }),
    checkForUpdate: async () => ({ has_update: true, latest: dmg }),
  })
  context.updateSnapshot = { phase: 'downloading', currentVersion: first.version, candidate: zip }
  queue.request(zip)
  await queue.settled()
  context.updateSnapshot = {
    phase: 'failed',
    currentVersion: first.version,
    candidate: zip,
    errorOrigin: 'preparation',
    errorFallback: 'install_notarization_indeterminate',
  }
  const checks = new UpdateChecks(runInNewContext(workerSource('updateChecks'), context))
  Object.assign(context, { updateChecks: checks })
  now += context.preparationPolicy.retryMaxMs
  await checks.run()
  await queue.settled()
  assert.equal(queue.nextBackgroundAt > now, true)
  assert.equal(queue.latest, dmg)
  context.updateSnapshot = { ...h.snapshot(), latestCandidate: newer }
  assert.equal(((await h.invoke('start', newer.id)) as { ok: boolean }).ok, false)
  const [firstClick, secondClick] = await Promise.all([
    h.invoke('start', zip.id),
    h.invoke('start', zip.id),
  ])
  assert.equal((firstClick as { ok: boolean }).ok, true)
  assert.equal((secondClick as { ok: boolean }).ok, true)
  assert.deepEqual(
    attempts.map(({ origin, candidate, verifySource }) => [origin, candidate, !!verifySource]),
    [
      ['manual', zip, false],
      ['background', zip, true],
      ['manual', zip, true],
    ]
  )
  assert.equal(h.snapshot().candidate, zip)
  assert.equal(queue.latest, dmg)
})

async function windowsPreviewRecovery(
  t: test.TestContext,
  preparing?: (signal: AbortSignal) => Promise<void>,
  channel = 'preview'
) {
  const h = await harness('win32')
  const service = previewFlow(channel)
  const root = mkdtempSync(join(tmpdir(), 'scholarseed-windows-preview-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const owner = { ...artifact('0.2.0', channel), arch_type: 'windows-amd64' }
  const middle = { ...owner, id: 'middle', build_number: '202610201002', sha512: 'b'.repeat(128) }
  const higher = { ...owner, id: 'higher', version: '0.2.1', sha512: 'c'.repeat(128) }
  const newest = { ...higher, id: 'newest', version: '0.2.2', sha512: 'd'.repeat(128) }
  const refused = new Set<string>()
  const server = {
    latest: owner,
    offline: false,
    refusals: 0,
    refused,
    beforeDetailResponse: undefined as
      ((candidate: LatestVersionMeta) => Promise<Response | void>) | undefined,
  }
  const config = { ...service.context.resolveDesktopConfig(), expectedWindowsPublisher: 'CN=Test' }
  Object.assign(service.context, {
    process: { platform: 'win32', pid: process.pid },
    archType: () => owner.arch_type,
    resolveDesktopConfig: () => config,
    resolveProductConfig: () => ({ updateActivationKeys: { fixture: 'key' } }),
    updateStateDirectory: () => root,
    readRecord,
    writeJson,
    rmSync,
  })
  service.responder(async () => {
    const path = service.requests.at(-1)!.pathname
    if (path.endsWith('/check'))
      return server.offline
        ? new Response(null, { status: 503 })
        : { has_update: true, latest: server.latest }
    const meta = [owner, middle, higher, newest].find((candidate) =>
      path.endsWith('/' + candidate.id + '/download')
    )
    assert.ok(meta, path)
    if (refused.has(meta.id)) {
      server.refusals++
      return new Response(null, { status: 409 })
    }
    if (server.beforeDetailResponse) {
      const response = await server.beforeDetailResponse(meta)
      if (response) return response
    }
    return { ...meta, download_url: 'https://cdn.example/package' }
  })
  const log = () => {}
  const refuse = async (candidate: LatestVersionMeta) => {
    refused.add(candidate.id)
    await assert.rejects(
      service.api.validateListedCandidate(candidate, 'selection', log),
      ActivationCandidateChanged
    )
    assert.ok(service.api.isUpdateRejected(candidate))
  }
  const attempts = { lock: 0, close: 0, prepared: [] as string[] }
  const receipt = {
    candidate: owner,
    update: {
      lock: async () => {
        attempts.lock++
        throw new Error('unexpected installation attempt')
      },
      close: async () => {
        attempts.close++
      },
    },
  }
  const publish = runInNewContext('publishUpdateSnapshot', h.context) as (
    next: UpdateSnapshot
  ) => UpdateSnapshot
  const queue = new UpdatePreparation(
    async ({ candidate, signal, isCurrent }) => {
      attempts.prepared.push(candidate.id)
      await service.api.validatePreviewCandidate(candidate, log, signal)
      if (!isCurrent()) return false
      publish({ phase: 'preparing', currentVersion: owner.version, candidate })
      if (preparing) await preparing(signal)
      if (!isCurrent()) return false
      h.context.windowsPrepared = { ...receipt, candidate }
      publish({ phase: 'ready', currentVersion: owner.version, candidate })
      return true
    },
    undefined,
    h.context.preparationPolicy
  )
  queue.adopt(owner)
  Object.assign(h.context.updater, service.api, {
    ActivationCandidateChanged,
    readRetainedMacPreparation: () => null,
    discardPreviewPreparation: (_log: unknown, _retained: unknown, revision: number) =>
      service.api.refreshPreviewPolicyRevision(log) === revision,
  })
  const runtime = Object.assign(h.context, {
    updateSnapshot: { phase: 'ready', currentVersion: owner.version, candidate: owner },
    updatePreparation: queue,
    windowsPrepared: receipt,
    completeUpdateLaunch: false,
    loadRendererPreferences: () => ({ autoDownloadUpdates: false }),
    sameUpdateArtifactIdentity,
    AbortController,
    WindowsHandoffCancelled,
    WindowsHandoffExitUnconfirmed,
    BackendMaintenanceRejected,
    installationFailure,
    redactDiagnosticError: String,
    backend: null,
    desktopStorage: () => ({ userData: root }),
    updateDebugArguments: () => [],
    desktopHandoff: { isBusy: () => false },
  })
  Object.assign(runtime, {
    updateChecks: new UpdateChecks(runInNewContext(workerSource('updateChecks'), runtime)),
  })
  return {
    h,
    service,
    server,
    runtime,
    receipt,
    owner,
    middle,
    higher,
    newest,
    attempts,
    refuse,
    log,
  }
}

function configureWindowsPreparationWorker(
  { runtime, service, owner }: Awaited<ReturnType<typeof windowsPreviewRecovery>>,
  prepare?: (options: PrepareWindowsVelopackOptions) => Promise<unknown>,
  persistence?: PreparationPersistence,
  now = Date.now
) {
  Object.assign(runtime.updater, { resolveDesktopConfig: service.context.resolveDesktopConfig })
  if (prepare)
    Object.assign(runtime, {
      resolveProductConfig: () => ({ updateBaseUrl: 'https://updates.example' }),
      UPDATE_PATH_PREFIX: '/api/v1/updates',
      storageNative: {},
      join,
      desktopHome: () => runtime.desktopStorage().userData,
      LOGS_DIRNAME: 'logs',
      NATIVE_UPDATE_LOG_FILE: 'native-update.log',
      publishUpdateProgress: () => {},
      runBackgroundUpdateCheck: () => {},
      prepareWindowsVelopack: prepare,
    })
  runtime.updatePreparation = new UpdatePreparation(
    runInNewContext(workerSource('updatePreparation'), runtime),
    persistence,
    runtime.preparationPolicy,
    now
  )
  runtime.updatePreparation.adopt(owner)
  return runtime.updatePreparation
}

async function installRetainedWindows(
  recovery: Awaited<ReturnType<typeof windowsPreviewRecovery>>
) {
  const { h, service, runtime, receipt, owner } = recovery
  const events: string[] = []
  const window = { webContents: { session: { cookies: { flushStore: async () => {} } } } }
  Object.assign(runtime, {
    aliveMainWindow: () => window,
    assertWindowsInstallationIdle: () => {},
    backendUpdateControl: () => ({ prepareUpdate: async () => 'generation' }),
    windowsUpdateMaintenanceActive: false,
    updateInstallBlockingSince: null,
    preferenceQuiescence: { prepare: async () => {} },
    refreshInflight: null,
    clearBackendRestart: () => {},
    drainManagedBackend: async () => ({ clean: true }),
    requireCleanBackendStop: ({ clean }: { clean: boolean }) => assert.ok(clean),
    appQuitting: false,
    retryUpdate,
  })
  Object.assign(runtime.app, { quit: () => events.push('quit') })
  Object.assign(service.context, {
    logUpdateLine: () => {},
    requestActivationGrant: async (_url: string, _keys: unknown, selected: LatestVersionMeta) => {
      assert.ok(samePreviewArtifact(selected, owner))
      events.push('authorize')
      return { revision: 'current', assertValid: () => events.push('grant') }
    },
  })
  Object.assign(receipt.update, {
    lock: async () => {
      events.push('lock')
    },
    verify: async () => {
      events.push('verify')
    },
    apply: async (authorize: () => Promise<() => void>, admit: (commit: () => void) => void) => {
      const guard = await authorize()
      admit(() => {
        guard()
        events.push('commit')
      })
    },
  })
  const installation = (await h.invoke('install', owner.id, false, owner.sha512)) as { ok: boolean }
  assert.equal(installation.ok, true)
  assert.deepEqual(events, ['lock', 'verify', 'verify', 'authorize', 'grant', 'commit', 'quit'])
}

for (const [channel, action] of [
  ['preview', 'manual retry'],
  ['release', 'manual retry'],
  ['preview', 'disable automatic downloads'],
  ['release', 'disable automatic downloads'],
  ['preview', 'eligibility still unavailable'],
  ['preview', 'disable while eligibility is unavailable'],
  ['preview', 'owner withdrawn'],
  ['preview', 'disable after withdrawal'],
  ['preview', 'changed policy still admits the owner'],
  ['preview', 'changed policy refuses only the owner'],
  ['preview', 'ordinary check sees the owner refused after a policy rewrite'],
  ['preview', 'disable automatic downloads after a policy rewrite refuses the owner'],
  ['preview', 'policy changes again after validating the owner'],
  ['preview', 'ordinary check policy changes again after validating the owner'],
  ['preview', 'owner metadata temporarily unavailable after a policy rewrite'],
  ['preview', 'owner metadata changed after a policy rewrite'],
  ['preview', 'owner metadata changed after a policy rewrite and a withdrawal races its successor'],
  ['preview', 'owner metadata changed after a policy rewrite and the successor checkpoint fails'],
  [
    'preview',
    'owner metadata changed after a policy rewrite and the successor checkpoint fails before an interrupted observation',
  ],
  [
    'preview',
    'owner metadata changed after a policy rewrite and a withdrawal races its successor with a queued offer',
  ],
  [
    'preview',
    'owner metadata stays unavailable after a policy rewrite and a withdrawal races its successor with a queued offer',
  ],
  [
    'preview',
    'owner metadata stays unavailable after a policy rewrite and both successors are withdrawn',
  ],
  [
    'preview',
    'owner metadata stays unavailable after a policy rewrite and the queued offer is withdrawn during receipt revalidation',
  ],
] as const) {
  test(`a failed Windows receipt is rechecked in place: ${channel} ${action}`, async (t) => {
    const recovery = await windowsPreviewRecovery(t, undefined, channel)
    const { h, runtime, service, server, owner, higher, receipt, attempts } = recovery
    const checkpointPath = join(runtime.desktopStorage().userData, 'preparation.json')
    const refresh = action.includes('policy')
    const ownerDetails = () =>
      service.requests.filter((url) => url.pathname.endsWith('/' + owner.id + '/download')).length
    await service.api.validatePreviewCandidate(owner, recovery.log)
    assert.equal(ownerDetails(), channel === 'preview' ? 1 : 0)
    let failOffer = true
    let failStartCheckpoint = false
    let interruptSuccessorObservation = false
    let failObservation = false
    Object.assign(runtime.updater, {
      readPreparationCheckpoint: () => null,
      writePreparationCheckpoint: (checkpoint: PreparationCheckpoint) => {
        if (failStartCheckpoint && checkpoint.admission?.inFlight?.candidateId === higher.id) {
          failStartCheckpoint = false
          throw Object.assign(new Error('in-flight checkpoint unavailable'), { code: 'EIO' })
        }
        if (failOffer && checkpoint.admission?.pending?.candidate.id === higher.id) {
          failOffer = false
          failObservation = true
          throw Object.assign(new Error('pending offer could not be saved'), { code: 'EIO' })
        }
        writeJson(checkpointPath, checkpoint)
      },
      updateCandidateEligible: (
        candidate: LatestVersionMeta,
        log: () => void,
        mode?: 'observe'
      ) => {
        if (interruptSuccessorObservation && samePreviewArtifact(candidate, higher)) {
          interruptSuccessorObservation = false
          throw Object.assign(new Error('offer observation interrupted'), { code: 'EINTR' })
        }
        if (failObservation && samePreviewArtifact(candidate, owner)) {
          failObservation = false
          throw Object.assign(new Error('eligibility record unavailable'), { code: 'EIO' })
        }
        return service.api.updateCandidateEligible(candidate, log, mode)
      },
    })
    runtime.preparationPolicy = backgroundPreparationPolicy('win32')!
    configureWindowsPreparationWorker(
      recovery,
      async ({ candidate }) => {
        attempts.prepared.push(candidate.id)
        return receipt.update
      },
      runInNewContext(workerSource('updatePreparation', 1), runtime)
    )
    server.latest = higher
    const disable = action.startsWith('disable')
    runtime.loadRendererPreferences = () => ({ autoDownloadUpdates: disable })
    await h.invoke('check')
    assert.equal(h.snapshot().phase, 'failed')
    assert.equal(h.snapshot().errorFallback, 'preparation_failed')
    assert.equal(h.snapshot().candidate?.id, owner.id)
    assert.equal(runtime.windowsPrepared, receipt)
    if (refresh) {
      service.api.writePreviewUpdatePolicy({ scope: 'current-line' }, recovery.log)
      assert.equal(service.api.previewCandidateValidated(owner, recovery.log), false)
      if (action.includes('refuse')) {
        server.refused.add(owner.id)
        Object.assign(service.context, {
          readPreparationCheckpoint: () => null,
          readStagedRecord: () => null,
        })
        if (disable) await h.saveAutoDownload(false)
        else if (action.startsWith('ordinary')) await h.invoke('check')
        else assert.equal(((await h.invoke('start', owner.id)) as { ok: boolean }).ok, false)
        assert.equal(server.refusals, 1)
        assert.equal(service.api.isUpdateRejected(owner), true)
        assert.equal(runtime.windowsPrepared, null)
        assert.equal(attempts.close, 1)
        assert.equal(h.snapshot().candidate?.id, higher.id)
        assert.equal(
          ((await h.invoke('install', owner.id, false, owner.sha512)) as { ok: boolean }).ok,
          false
        )
        assert.equal(attempts.lock, 0)
        assert.equal(((await h.invoke('start', higher.id)) as { ok: boolean }).ok, true)
        return
      }
      if (action.includes('changes again')) {
        Object.assign(runtime.updater, {
          validatePreviewCandidate: async (
            ...args: Parameters<typeof service.api.validatePreviewCandidate>
          ) => {
            await service.api.validatePreviewCandidate(...args)
            service.api.writePreviewUpdatePolicy({ scope: 'current-line' }, recovery.log)
          },
        })
      } else if (action.includes('metadata')) {
        server.beforeDetailResponse = async (candidate) => {
          if (candidate.id !== owner.id) return
          if (action.includes('unavailable')) return new Response(null, { status: 503 })
          return Response.json({
            ...owner,
            sha512: higher.sha512,
            download_url: 'https://cdn.example/package',
          })
        }
      }
      if (action !== 'changed policy still admits the owner') {
        if (action.startsWith('ordinary')) await h.invoke('check')
        else assert.equal(((await h.invoke('start', owner.id)) as { ok: boolean }).ok, false)
        assert.equal(h.snapshot().phase, 'failed')
        assert.equal(runtime.windowsPrepared, receipt)
        assert.equal(attempts.close, 0)
        assert.equal(service.api.previewCandidateValidated(owner, recovery.log), false)
        assert.equal(
          ((await h.invoke('install', owner.id, false, owner.sha512)) as { ok: boolean }).ok,
          false
        )
        assert.equal(attempts.lock, 0)
        if (action.includes('metadata')) {
          for (let check = 0; check < 2; check++) {
            await h.invoke('check')
            assert.equal(h.snapshot().phase, 'available')
            assert.equal(h.snapshot().candidate?.id, higher.id)
            assert.equal(runtime.windowsPrepared, receipt)
            assert.equal(attempts.close, 0)
          }
          if (action.includes('successor checkpoint fails')) {
            failStartCheckpoint = true
            assert.equal(((await h.invoke('start', higher.id)) as { ok: boolean }).ok, false)
            assert.equal(h.snapshot().phase, 'failed')
            assert.equal(h.snapshot().candidate?.id, higher.id)
            assert.equal(runtime.windowsPrepared, receipt)
            assert.deepEqual(attempts.prepared, [])
            server.beforeDetailResponse = undefined
            if (action.endsWith('interrupted observation')) {
              interruptSuccessorObservation = true
              server.latest = recovery.middle
              await h.invoke('check')
              assert.equal(interruptSuccessorObservation, false)
              assert.equal(h.snapshot().phase, 'failed')
              assert.equal(h.snapshot().candidate?.id, higher.id)
              assert.equal(runtime.windowsPrepared, receipt)
              assert.equal(attempts.close, 0)
              assert.equal(service.api.isUpdateRejected(higher), false)
              server.latest = higher
            }
            await recovery.refuse(higher)
            const denials = server.refusals
            for (let check = 0; check < 2; check++) {
              await h.invoke('check')
              assert.equal(h.snapshot().phase, 'ready')
              assert.equal(h.snapshot().candidate?.id, owner.id)
              assert.equal(h.snapshot().latestCandidate, undefined)
              assert.equal(runtime.windowsPrepared, receipt)
            }
            assert.equal(server.refusals - denials, 2)
            assert.equal(service.api.previewCandidateValidated(owner, recovery.log), true)
            assert.equal(attempts.close, 0)
            await installRetainedWindows(recovery)
            return
          }
          const withdrawDuringRevalidation = action.endsWith(
            'withdrawn during receipt revalidation'
          )
          const bothWithdrawn =
            action.endsWith('both successors are withdrawn') || withdrawDuringRevalidation
          if (action.includes('races its successor') || bothWithdrawn) {
            const queuedOffer = action.endsWith('with a queued offer') || bothWithdrawn
            const ownerUnavailable = action.includes('stays unavailable')
            const ownerDetail = ownerUnavailable ? server.beforeDetailResponse : undefined
            let finishEarlierDetail: (() => void) | undefined
            t.after(() => finishEarlierDetail?.())
            server.beforeDetailResponse = async (candidate) => {
              if (withdrawDuringRevalidation && candidate.id === owner.id) {
                if (server.latest.id === recovery.newest.id) {
                  await new Promise<void>((resolve) => {
                    finishEarlierDetail = resolve
                  })
                  return new Response(null, { status: 404 })
                }
                if (!server.refused.has(recovery.newest.id)) await recovery.refuse(recovery.newest)
              }
              if (candidate.id !== higher.id) return ownerDetail?.(candidate)
              if (queuedOffer) {
                server.latest = recovery.newest
                await h.invoke('check')
                assert.equal(h.snapshot().latestCandidate?.id, recovery.newest.id)
              }
              await recovery.refuse(higher)
              if (bothWithdrawn && !withdrawDuringRevalidation)
                await recovery.refuse(recovery.newest)
            }
            assert.equal(((await h.invoke('start', higher.id)) as { ok: boolean }).ok, false)
            assert.equal(service.api.isUpdateRejected(higher), true)
            assert.equal(runtime.windowsPrepared, receipt)
            assert.equal(attempts.close, 0)
            assert.deepEqual(attempts.prepared, [])
            if (withdrawDuringRevalidation) {
              await new Promise<void>((resolve) => setImmediate(resolve))
              assert.ok(finishEarlierDetail)
              assert.equal(service.api.isUpdateRejected(recovery.newest), false)
            } else server.beforeDetailResponse = ownerDetail
            if (queuedOffer && !ownerUnavailable) {
              server.latest = higher
              await h.invoke('check')
              assert.equal(h.snapshot().phase, 'ready')
              assert.equal(h.snapshot().candidate?.id, owner.id)
              assert.equal(h.snapshot().latestCandidate?.id, recovery.newest.id)
            }
            server.latest = recovery.middle
            const eligibleOffer = bothWithdrawn ? recovery.middle : recovery.newest
            for (let check = 0; check < 2; check++) {
              await h.invoke('check')
              finishEarlierDetail?.()
              assert.equal(runtime.windowsPrepared, receipt)
              assert.equal(attempts.close, 0)
              if (ownerUnavailable) {
                assert.equal(h.snapshot().phase, 'available')
                assert.equal(h.snapshot().candidate?.id, eligibleOffer.id)
                if (bothWithdrawn) {
                  assert.equal(service.api.isUpdateRejected(recovery.newest), true)
                  assert.equal(runtime.updatePreparation.latest?.id, eligibleOffer.id)
                  assert.equal(h.snapshot().latestCandidate, undefined)
                }
              } else {
                assert.equal(h.snapshot().phase, 'ready')
                assert.equal(h.snapshot().candidate?.id, owner.id)
                assert.equal(
                  h.snapshot().latestCandidate?.id,
                  queuedOffer ? recovery.newest.id : recovery.middle.id
                )
              }
            }
            assert.equal(
              service.api.previewCandidateValidated(owner, recovery.log),
              !ownerUnavailable
            )
            if (queuedOffer) {
              assert.equal(
                ((await h.invoke('install', higher.id, false, higher.sha512)) as { ok: boolean })
                  .ok,
                false
              )
              assert.equal(
                ((await h.invoke('start', eligibleOffer.id)) as { ok: boolean }).ok,
                true
              )
              assert.deepEqual(attempts.prepared, [eligibleOffer.id])
              assert.equal(attempts.close, 1)
            } else await installRetainedWindows(recovery)
            return
          }
          assert.equal(((await h.invoke('start', higher.id)) as { ok: boolean }).ok, true)
          assert.equal(attempts.close, 1)
          assert.equal(runtime.windowsPrepared?.candidate.id, higher.id)
          return
        }
        Object.assign(runtime.updater, {
          validatePreviewCandidate: service.api.validatePreviewCandidate,
        })
        server.beforeDetailResponse = undefined
      }
      const previous = ownerDetails()
      assert.equal(((await h.invoke('start', owner.id)) as { ok: boolean }).ok, true)
      assert.equal(ownerDetails(), previous + 1)
      assert.equal(service.api.previewCandidateValidated(owner, recovery.log), true)
      assert.equal(runtime.windowsPrepared, receipt)
      await h.invoke('check')
      assert.equal(ownerDetails(), previous + 1)
      await installRetainedWindows(recovery)
    } else if (action === 'owner withdrawn' || action === 'disable after withdrawal') {
      await recovery.refuse(owner)
      if (disable) await h.saveAutoDownload(false)
      else assert.equal(((await h.invoke('start', owner.id)) as { ok: boolean }).ok, false)
      assert.equal(runtime.windowsPrepared, null)
      assert.equal(attempts.close, 1)
      assert.equal(
        ((await h.invoke('install', owner.id, false, owner.sha512)) as { ok: boolean }).ok,
        false
      )
      assert.equal(attempts.lock, 0)
    } else {
      if (
        action === 'eligibility still unavailable' ||
        action === 'disable while eligibility is unavailable'
      ) {
        failObservation = true
        if (disable) await h.saveAutoDownload(false)
        else assert.equal(((await h.invoke('start', owner.id)) as { ok: boolean }).ok, false)
        assert.equal(h.snapshot().phase, 'failed')
        assert.equal(runtime.windowsPrepared, receipt)
      }
      if (action === 'disable automatic downloads') await h.saveAutoDownload(false)
      else assert.equal(((await h.invoke('start', owner.id)) as { ok: boolean }).ok, true)
      assert.equal(h.snapshot().phase, 'ready')
      assert.equal(h.snapshot().errorFallback, undefined)
      for (let check = 0; check < 2; check++) {
        await h.invoke('check')
        assert.equal(h.snapshot().phase, 'ready')
        assert.equal(h.snapshot().candidate?.id, owner.id)
        assert.equal(h.snapshot().latestCandidate?.id, higher.id)
        assert.equal(runtime.windowsPrepared, receipt)
      }
      assert.equal(ownerDetails(), channel === 'preview' ? 1 : 0)
      await installRetainedWindows(recovery)
      assert.equal(attempts.close, 0)
    }
    assert.deepEqual(attempts.prepared, [])
  })
}

test('disabling automatic Windows downloads pauses an active package and leaves it available', async (t) => {
  const recovery = await windowsPreviewRecovery(t)
  const { runtime, h, higher, server } = recovery
  let started!: (signal: AbortSignal) => void
  const downloading = new Promise<AbortSignal>((resolve) => {
    started = resolve
  })
  const downloads: string[] = []
  const queue = configureWindowsPreparationWorker(
    recovery,
    async ({ candidate, signal, onStage }) => {
      downloads.push(candidate.id)
      onStage?.('full-download')
      assert.ok(signal)
      started(signal)
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true })
      )
      throw signal.reason
    }
  )
  runtime.loadRendererPreferences = () => ({ autoDownloadUpdates: true })
  server.latest = higher
  await h.invoke('check')
  const signal = await downloading
  assert.equal(queue.running, true)
  await h.saveAutoDownload(false)
  assert.equal(signal.aborted, true)
  assert.equal(queue.running, false)
  await h.invoke('check')
  assert.equal(h.snapshot().phase, 'available')
  assert.equal(h.snapshot().candidate?.id, higher.id)
  assert.deepEqual(downloads, [higher.id])
})

for (const change of [
  'repeated successor 409',
  'withdrawn before click',
  'excluded before click',
  'withdrawn during manual preparation',
  'withdrawn during automatic preparation',
  'newer offer during refusal',
  'readmitted during refusal',
] as const) {
  test(`a Windows prepared package survives its successor becoming ineligible: ${change}`, async (t) => {
    const recovery = await windowsPreviewRecovery(t)
    const { h, service, server, runtime, receipt, owner, higher, newest, attempts, refuse, log } =
      recovery
    Object.assign(service.context, {
      readStagedRecord: () => null,
      readPreparationCheckpoint: () => null,
    })
    Object.assign(runtime.updater, {
      discardRejectedUpdate: async (
        ...args: Parameters<typeof service.api.discardRejectedUpdate>
      ) => {
        await service.api.discardRejectedUpdate(...args)
        if (change === 'newer offer during refusal') {
          server.latest = newest
          await h.invoke('check')
        } else if (change === 'readmitted during refusal') {
          // A peer committed a later admission for this exact artifact.
          const path = runInNewContext('rejectedUpdatePath()', service.context) as string
          const current = rejections.load(path, readRecord).state
          const { history, marker } = rejections.publication(
            path,
            rejections.admit(current, higher),
            undefined,
            readRecord
          )
          writeJson(rejections.historyPath(path), history)
          if (marker) writeJson(path, marker)
          else rmSync(path, { force: true })
          server.refused.delete(higher.id)
        }
      },
    })
    configureWindowsPreparationWorker(recovery)
    server.latest = higher
    await h.invoke('check')
    assert.equal(h.snapshot().latestCandidate?.id, higher.id)
    if (change === 'excluded before click')
      service.api.writePreviewUpdatePolicy({ scope: 'current-version' }, log)
    else if (change === 'repeated successor 409' || change === 'withdrawn before click')
      await refuse(higher)
    else server.refused.add(higher.id)

    if (change === 'repeated successor 409') {
      for (let check = 0; check < 2; check++) {
        await h.invoke('check')
        assert.equal(h.snapshot().latestCandidate, undefined)
      }
    }
    if (change === 'withdrawn during automatic preparation') {
      runtime.loadRendererPreferences = () => ({ autoDownloadUpdates: true })
      await h.invoke('check')
      await runtime.updatePreparation.settled()
      await new Promise<void>((resolve) => setImmediate(resolve))
    } else {
      const start = (await h.invoke('start', higher.id)) as { ok: boolean }
      assert.equal(start.ok, false)
    }
    const offers: Partial<Record<typeof change, LatestVersionMeta>> = {
      'newer offer during refusal': newest,
      'readmitted during refusal': higher,
    }
    const offered = offers[change]
    assert.equal(runtime.updatePreparation.latest?.id, offered?.id)
    assert.equal(h.snapshot().phase, 'ready')
    assert.equal(h.snapshot().candidate?.id, owner.id)
    assert.equal(h.snapshot().latestCandidate?.id, offered?.id)
    assert.equal(runtime.windowsPrepared, receipt)
    assert.equal(attempts.close, 0)
    if (change === 'withdrawn during manual preparation') {
      await installRetainedWindows(recovery)
      return
    }
    await h.invoke('install', owner.id, false, owner.sha512)
    assert.equal(attempts.lock, 1)
  })
}

for (const change of [
  'peer refusal',
  'unreadable rejection history',
  'unavailable detail',
] as const) {
  test(`a late Windows successor detail response rechecks admission before closing the ready receipt: ${change}`, async (t) => {
    const recovery = await windowsPreviewRecovery(t)
    const { h, service, server, runtime, receipt, owner, higher, attempts, refuse } = recovery
    configureWindowsPreparationWorker(recovery)
    server.latest = higher
    await h.invoke('check')

    let entered!: () => void
    let finish!: () => void
    const requested = new Promise<void>((resolve) => {
      entered = resolve
    })
    const response = new Promise<void>((resolve) => {
      finish = resolve
    })
    server.beforeDetailResponse = async (meta) => {
      assert.ok(samePreviewArtifact(meta, higher))
      if (change !== 'unavailable detail') server.beforeDetailResponse = undefined
      entered()
      await response
      if (change === 'unavailable detail') return new Response(null, { status: 503 })
    }
    const start = h.invoke('start', higher.id)
    let interrupted = false
    try {
      await requested
      if (change === 'peer refusal') await refuse(higher)
      else if (change === 'unreadable rejection history') {
        const path = runInNewContext('rejectedUpdatePath()', service.context) as string
        Object.assign(service.context, {
          readRecord: (...args: Parameters<typeof readRecord>) => {
            if (!interrupted && args[0] === rejections.historyPath(path)) {
              interrupted = true
              throw Object.assign(new Error('rejection history temporarily unavailable'), {
                code: 'EIO',
              })
            }
            return readRecord(...args)
          },
        })
      }
    } finally {
      finish()
    }
    assert.equal(((await start) as { ok: boolean }).ok, false)
    server.beforeDetailResponse = undefined
    assert.equal(attempts.close, 0)
    assert.equal(interrupted, change === 'unreadable rejection history')
    assert.equal(service.api.isUpdateRejected(higher), change === 'peer refusal')
    assert.equal(h.snapshot().phase, 'ready')
    assert.equal(h.snapshot().candidate?.id, owner.id)
    assert.equal(
      h.snapshot().latestCandidate?.id,
      change === 'peer refusal' ? undefined : higher.id
    )
    assert.equal(runtime.windowsPrepared, receipt)
    await installRetainedWindows(recovery)
  })
}

test('a Windows successor cannot reuse the prepared package after its helper exit is uncertain', async (t) => {
  const recovery = await windowsPreviewRecovery(t)
  const { h, server, receipt, owner, higher, attempts } = recovery
  configureWindowsPreparationWorker(recovery)
  server.latest = higher
  await h.invoke('check')
  receipt.update.close = async () => {
    attempts.close++
    throw new WindowsHandoffExitUnconfirmed()
  }
  const start = (await h.invoke('start', higher.id)) as { ok: boolean }
  assert.equal(start.ok, false)
  assert.equal(attempts.close, 1)
  assert.equal(h.snapshot().phase, 'failed')
  assert.equal(h.snapshot().errorFallback, 'activation_recovery_required')
  const install = (await h.invoke('install', owner.id, false, owner.sha512)) as { ok: boolean }
  assert.equal(install.ok, false)
  assert.equal(attempts.lock, 0)
})

for (const failure of ['repeated owner 409', 'unrelated 409', 'offline listing'] as const) {
  test(`a failed Windows preview check reconciles only the refused package: ${failure}`, async (t) => {
    const { h, server, runtime, receipt, owner, middle, attempts, refuse } =
      await windowsPreviewRecovery(t)
    server.latest = failure === 'unrelated 409' ? middle : owner
    if (failure === 'offline listing') server.offline = true
    else await refuse(server.latest)
    for (let count = 0; count < 2; count++) await h.invoke('check')
    if (failure === 'repeated owner 409') {
      assert.equal(server.refusals, 3)
      const result = await h.invoke('install', owner.id, false, owner.sha512)
      assert.equal(attempts.lock, 0)
      assert.equal((result as { ok: boolean }).ok, false)
      assert.equal(attempts.close, 1)
      assert.notEqual(h.snapshot().phase, 'ready')
    } else {
      assert.equal(server.refusals, failure === 'unrelated 409' ? 3 : 0)
      assert.equal(attempts.close, 0)
      assert.equal(runtime.windowsPrepared, receipt)
      assert.equal(h.snapshot().phase, 'ready')
      assert.equal(h.snapshot().candidate?.id, owner.id)
    }
  })
}

for (const listing of ['older eligible offer', 'higher offer excluded', 'newer listing'] as const) {
  test(`retiring a Windows preview package preserves the newest eligible offer: ${listing}`, async (t) => {
    const { h, service, server, owner, middle, higher, newest, attempts, refuse, log } =
      await windowsPreviewRecovery(t)
    server.latest = higher
    await h.invoke('check')
    assert.equal(h.snapshot().latestCandidate?.id, higher.id)
    await service.api.validatePreviewCandidate(higher, log)
    await refuse(owner)
    if (listing === 'higher offer excluded')
      service.api.writePreviewUpdatePolicy({ scope: 'current-version' }, log)
    server.latest = listing === 'newer listing' ? newest : middle
    const expected = listing === 'older eligible offer' ? higher : server.latest
    for (let check = 1; check <= 2; check++) {
      await h.invoke('check')
      assert.equal(
        (h.snapshot().latestCandidate ?? h.snapshot().candidate)?.id,
        expected.id,
        `selected offer after listing ${check}`
      )
    }
    assert.equal(attempts.close, 1)
    const result = await h.invoke('start', expected.id)
    assert.equal((result as { ok: boolean }).ok, true)
    assert.deepEqual(attempts.prepared, [expected.id])
  })
}

async function failedWindowsDownloadWithSuccessor(
  t: test.TestContext,
  now = Date.now,
  beforeCheckpoint?: () => void
) {
  const recovery = await windowsPreviewRecovery(t)
  const { h, server, higher, newest, receipt } = recovery
  const backgroundCheck: () => void = runInNewContext('runBackgroundUpdateCheck', recovery.runtime)
  const checkpoint = join(recovery.runtime.desktopStorage().userData, 'preparation.json')
  let entered!: () => void
  let resume!: () => void
  const downloading = new Promise<void>((resolve) => {
    entered = resolve
  })
  const completion = new Promise<void>((resolve) => {
    resume = resolve
  })
  const downloads: string[] = []
  const queue = configureWindowsPreparationWorker(
    recovery,
    async (options) => {
      downloads.push(options.candidate.id)
      if (downloads.length === 1) {
        options.onStage?.('full-download')
        entered()
        await completion
        throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' })
      }
      return receipt.update
    },
    {
      load: () => null,
      save: (value) => {
        beforeCheckpoint?.()
        writeJson(checkpoint, value)
      },
      failed: beforeCheckpoint
        ? (
            runInNewContext(
              workerSource('updatePreparation', 1),
              recovery.runtime
            ) as PreparationPersistence
          ).failed
        : (error) => {
            throw error
          },
    },
    now
  )
  server.latest = higher
  await h.invoke('check')
  const attempt = h.invoke('start', higher.id)
  await downloading
  server.latest = newest
  try {
    await h.invoke('check')
    assert.equal(queue.latest?.id, newest.id)
  } finally {
    resume()
    await attempt
  }
  assert.equal(h.snapshot().errorFallback, 'download_failed')
  assert.equal(queue.isRetryableDownload(higher), true)
  const retryAt = queue.nextBackgroundAt
  assert.ok(retryAt > now())
  return { ...recovery, backgroundCheck, checkpoint, queue, downloads, retryAt }
}

for (const successor of [
  'eligible',
  'withdrawn',
  'withdrawn after another check',
  'repeated listing refusal',
  'offline listing with eligible successor',
] as const) {
  test(`a failed Windows download reconciles its queued successor independently: ${successor}`, async (t) => {
    const { h, server, higher, middle, newest, runtime, refuse, queue, downloads, retryAt } =
      await failedWindowsDownloadWithSuccessor(t)
    server.latest = middle
    const offline = successor === 'offline listing with eligible successor'
    const refusedListing = successor === 'repeated listing refusal'
    if (successor === 'withdrawn after another check' || refusedListing || offline) {
      await h.invoke('check')
      assert.equal(h.snapshot().candidate?.id, newest.id)
    }
    if (successor !== 'eligible' && !offline) await refuse(newest)
    if (refusedListing) server.latest = newest
    server.offline = offline
    const refusals = server.refusals
    runtime.loadRendererPreferences = () => ({ autoDownloadUpdates: true })
    const expected = successor === 'eligible' || offline ? newest : higher
    for (let check = 0; check < 2; check++) {
      await h.invoke('check')
      await queue.settled()
      assert.equal(h.snapshot().candidate?.id, expected.id)
      assert.equal(queue.latest?.id, expected.id)
      assert.equal(queue.nextBackgroundAt, retryAt)
      if (expected === higher) assert.equal(h.snapshot().errorFallback, 'download_failed')
    }
    if (refusedListing) assert.equal(server.refusals - refusals, 2)
    assert.deepEqual(downloads, [higher.id])
    assert.equal(((await h.invoke('start', expected.id)) as { ok: boolean }).ok, true)
    assert.deepEqual(downloads, [higher.id, expected.id])
  })
}

test('a failed Windows download withdrawn by repeated listings yields its download action to the eligible successor', async (t) => {
  const recovery = await failedWindowsDownloadWithSuccessor(t)
  const { h, server, higher, middle, newest, runtime, refuse, queue, downloads, retryAt } = recovery
  const check = () => h.invoke('check')
  server.latest = middle
  await refuse(middle)
  await check()
  assert.equal(h.snapshot().candidate?.id, higher.id)
  assert.equal(queue.latest?.id, newest.id)
  assert.equal(queue.isRetryableDownload(higher), true)

  server.latest = higher
  await refuse(higher)
  let unreadable = true
  Object.assign(runtime.updater, {
    updateCandidateEligible: (
      ...args: Parameters<typeof recovery.service.api.updateCandidateEligible>
    ) => {
      if (unreadable && args[0].id === higher.id) {
        unreadable = false
        throw Object.assign(new Error('rejection history unavailable'), { code: 'EIO' })
      }
      return recovery.service.api.updateCandidateEligible(...args)
    },
  })
  await check()
  assert.equal(unreadable, false)
  assert.equal(h.snapshot().candidate?.id, higher.id)
  assert.equal(queue.isRetryableDownload(higher), true)
  assert.equal(queue.latest?.id, newest.id)
  const refusals = server.refusals
  for (let attempt = 0; attempt < 2; attempt++) {
    await check()
    assert.equal(h.snapshot().phase, 'available')
    assert.equal(h.snapshot().candidate?.id, newest.id)
    assert.equal(h.snapshot().latestCandidate, undefined)
    assert.equal(h.snapshot().errorFallback, undefined)
    assert.equal(queue.isRetryableDownload(higher), false)
    assert.equal(queue.nextBackgroundAt, retryAt)
  }
  assert.equal(server.refusals - refusals, 2)
  const saved: PreparationCheckpoint = JSON.parse(readFileSync(recovery.checkpoint, 'utf8'))
  assert.equal(saved.desiredRelease.id, newest.id)
  assert.equal(saved.preparedRelease, null)
  assert.equal(saved.admission?.retry.at, retryAt)
  assert.deepEqual(downloads, [higher.id])
  const displayed = h.snapshot().candidate
  assert.ok(displayed)
  assert.equal(((await h.invoke('start', displayed.id)) as { ok: boolean }).ok, true)
  assert.equal(runtime.windowsPrepared?.candidate.id, newest.id)
  assert.deepEqual(downloads, [higher.id, newest.id])
})

function scheduleWindowsBackground(
  { h, runtime }: Awaited<ReturnType<typeof windowsPreviewRecovery>>,
  backgroundCheck: () => void,
  now: () => number,
  checkAt: number
) {
  let tick: (() => void) | undefined
  Object.assign(runtime, {
    Date: { now },
    UPDATE_CHECK_JITTER: 0,
    PERIODIC_UPDATE_CHECK_INTERVAL_MS: 30 * 60_000,
    nextPeriodicUpdateCheckAt: checkAt,
    runBackgroundUpdateCheck: backgroundCheck,
    setTimeout: (callback: () => void, delay: number) => {
      h.timers.push(delay)
      tick = callback
      return { unref() {} }
    },
  })
  h.schedule()
  return async (advanceClock: (delay: number) => void) => {
    assert.ok(tick)
    const scheduledCheck = tick
    tick = undefined
    advanceClock(h.timers.at(-1)!)
    scheduledCheck()
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

test('automatic Windows preparation starts an eligible successor after the withdrawn download backoff', async (t) => {
  let now = Date.now()
  const recovery = await failedWindowsDownloadWithSuccessor(t, () => now)
  const { h, server, higher, newest, runtime, refuse, queue, downloads, retryAt, backgroundCheck } =
    recovery
  server.latest = higher
  await refuse(higher)
  runtime.loadRendererPreferences = () => ({ autoDownloadUpdates: true })
  await h.invoke('check')
  assert.equal(h.snapshot().phase, 'available')
  assert.equal(h.snapshot().candidate?.id, newest.id)
  assert.equal(queue.nextBackgroundAt, retryAt)
  assert.deepEqual(downloads, [higher.id])

  now = retryAt - 1
  const tick = scheduleWindowsBackground(recovery, backgroundCheck, () => now, retryAt)
  assert.equal(h.timers.at(-1), 1)
  const refusals = server.refusals
  await tick((delay) => {
    now += delay
  })
  await queue.settled()
  assert.ok(server.refusals > refusals)
  assert.deepEqual(downloads, [higher.id, newest.id])
  assert.equal(h.snapshot().phase, 'ready')
  assert.equal(runtime.windowsPrepared?.candidate.id, newest.id)
})

for (const receiptState of ['ready', 'temporarily unreadable'] as const) {
  test(`automatic Windows preparation starts a queued successor while a valid receipt survives repeated refusals: ${receiptState}`, async (t) => {
    const recovery = await windowsPreviewRecovery(t)
    const { h, server, owner, higher, newest, runtime, service, refuse, receipt, attempts } =
      recovery
    const backgroundCheck: () => void = runInNewContext('runBackgroundUpdateCheck', runtime)
    const checkpoint = join(runtime.desktopStorage().userData, 'preparation.json')
    let now = Date.now()
    let checkpointUnavailable = false
    let failedWrites = 0
    let eligibilityUnavailable = false
    let failedObservations = 0
    Object.assign(runtime.updater, {
      readPreparationCheckpoint: () => null,
      writePreparationCheckpoint: (value: PreparationCheckpoint) => {
        if (checkpointUnavailable && value.admission?.pending?.candidate.id === newest.id) {
          failedWrites++
          if (failedWrites === 1) eligibilityUnavailable = true
          throw Object.assign(new Error('pending offer checkpoint unavailable'), { code: 'EIO' })
        }
        writeJson(checkpoint, value)
      },
      updateCandidateEligible: (
        candidate: LatestVersionMeta,
        log: () => void,
        mode?: 'observe'
      ) => {
        if (eligibilityUnavailable && mode === 'observe' && samePreviewArtifact(owner, candidate)) {
          eligibilityUnavailable = false
          failedObservations++
          throw Object.assign(new Error('receipt eligibility temporarily unavailable'), {
            code: 'EIO',
          })
        }
        return service.api.updateCandidateEligible(candidate, log, mode)
      },
    })
    runtime.preparationPolicy = { ...runtime.preparationPolicy, coalesceMs: 1000 }
    const queue = configureWindowsPreparationWorker(
      recovery,
      async ({ candidate }) => {
        attempts.prepared.push(candidate.id)
        return receipt.update
      },
      runInNewContext(workerSource('updatePreparation', 1), runtime),
      () => now
    )
    server.latest = higher
    await h.invoke('check')
    server.latest = newest
    checkpointUnavailable = receiptState === 'temporarily unreadable'
    await h.invoke('check')
    checkpointUnavailable = false
    if (receiptState === 'temporarily unreadable') {
      assert.ok(failedWrites > 0)
      assert.equal(failedObservations, 1)
      assert.equal(h.snapshot().phase, 'failed')
      assert.equal(h.snapshot().errorFallback, 'preparation_failed')
      assert.equal(h.snapshot().candidate?.id, owner.id)
    }
    server.latest = higher
    await refuse(higher)
    runtime.loadRendererPreferences = () => ({ autoDownloadUpdates: true })
    if (receiptState === 'ready') {
      await h.invoke('check')
      assert.equal(h.snapshot().phase, 'ready')
    }
    assert.equal(h.snapshot().latestCandidate?.id, newest.id)
    assert.equal(runtime.windowsPrepared, receipt)
    assert.equal(attempts.close, 0)
    assert.deepEqual(attempts.prepared, [])

    const prepareAt = queue.nextBackgroundAt
    assert.ok(prepareAt > now)
    const tick = scheduleWindowsBackground(recovery, backgroundCheck, () => now, prepareAt)
    const refusals = server.refusals
    await tick((delay) => {
      now += delay
    })
    await queue.settled()
    assert.ok(server.refusals > refusals)
    assert.deepEqual(attempts.prepared, [newest.id])
    assert.equal(attempts.close, 1)
    assert.equal(h.snapshot().phase, 'ready')
    assert.equal(runtime.windowsPrepared?.candidate.id, newest.id)
  })
}

for (const listing of ['repeated refusal', 'offline manual check'] as const) {
  test(`automatic Windows preparation resumes a queued successor after its checkpoint becomes writable: ${listing}`, async (t) => {
    let checkpointUnavailable = false
    let failedWrites = 0
    let now = Date.now()
    const recovery = await failedWindowsDownloadWithSuccessor(
      t,
      () => now,
      () => {
        if (!checkpointUnavailable) return
        failedWrites++
        throw Object.assign(new Error('preparation checkpoint is temporarily unavailable'), {
          code: 'EIO',
        })
      }
    )
    const {
      h,
      server,
      higher,
      newest,
      runtime,
      refuse,
      queue,
      downloads,
      retryAt,
      backgroundCheck,
    } = recovery
    server.latest = higher
    await refuse(higher)
    runtime.loadRendererPreferences = () => ({ autoDownloadUpdates: true })
    assert.equal(runtime.windowsPrepared, null)
    now = retryAt - 1
    const tick = scheduleWindowsBackground(recovery, backgroundCheck, () => now, retryAt)
    checkpointUnavailable = true
    const refusals = server.refusals
    const advanceClock = (delay: number) => {
      now += delay
    }
    await tick(advanceClock)
    await queue.settled()
    assert.ok(failedWrites > 0)
    assert.equal(server.refusals, refusals + 1)
    assert.equal(queue.latest?.id, newest.id)
    assert.deepEqual(downloads, [higher.id])
    assert.equal(h.snapshot().phase, 'failed')
    assert.equal(h.snapshot().candidate?.id, newest.id)

    checkpointUnavailable = false
    if (listing === 'offline manual check') {
      server.offline = true
      await h.invoke('check')
      server.offline = false
      assert.equal(h.snapshot().candidate?.id, newest.id)
      assert.deepEqual(downloads, [higher.id])
    }
    await tick(advanceClock)
    await queue.settled()
    assert.ok(server.refusals > refusals + 1)
    assert.deepEqual(downloads, [higher.id, newest.id])
    assert.equal(h.snapshot().phase, 'ready')
    assert.equal(h.snapshot().candidate?.id, newest.id)
  })
}

for (const failure of ['digest', 'size'] as const) {
  test(`a release check offers a valid lower Windows build after a confirmed package mismatch: ${failure}`, async (t) => {
    const recovery = await windowsPreviewRecovery(t, undefined, 'release')
    const { h, runtime, server, higher, middle, receipt } = recovery
    const downloads: string[] = []
    const fallback = failure === 'digest' ? 'preparation_failed' : 'download_failed'
    configureWindowsPreparationWorker(recovery, async (options) => {
      downloads.push(options.candidate.id)
      if (options.candidate.id === higher.id) {
        options.onStage?.('full-download')
        if (failure === 'size')
          throw new PackageValidationError('Velopack asset exceeds signed size')
        const size = higher.file_size
        const path = join(runtime.desktopStorage().userData, 'corrupt.nupkg')
        writeFileSync(path, Buffer.alloc(size))
        try {
          await verifyPackageAsset(path, {
            FileName: 'corrupt.nupkg',
            Version: higher.version,
            Type: 'Full',
            Size: size,
            SHA256: 'f'.repeat(64),
          })
        } catch (error) {
          options.onFullDownload?.({
            stage: 'digest',
            result: 'failed',
            expectedBytes: size,
            receivedBytes: size,
            writtenBytes: size,
          })
          throw error
        }
      }
      return receipt.update
    })
    server.latest = higher
    await h.invoke('check')
    assert.equal(((await h.invoke('start', higher.id)) as { ok: boolean }).ok, false)
    assert.equal(h.snapshot().errorFallback, fallback)
    assert.equal(runtime.windowsPrepared, null)
    server.offline = true
    await h.invoke('check')
    assert.equal(h.snapshot().candidate?.id, higher.id)
    assert.equal(h.snapshot().errorFallback, fallback)
    assert.equal(h.snapshot().errorOrigin, failure === 'digest' ? 'preparation' : 'download')
    server.offline = false
    server.latest = middle
    for (let check = 0; check < 2; check++) {
      await h.invoke('check')
      assert.equal(h.snapshot().phase, 'available')
      assert.equal(h.snapshot().candidate?.id, middle.id)
    }
    assert.equal(((await h.invoke('start', middle.id)) as { ok: boolean }).ok, true)
    assert.deepEqual(downloads, [higher.id, middle.id])
  })
}

test('a release check replaces a failed Windows package withdrawn by peer installation authorization', async (t) => {
  const recovery = await windowsPreviewRecovery(t, undefined, 'release')
  const { h, service, server, higher, middle, receipt, log } = recovery
  const downloads: string[] = []
  configureWindowsPreparationWorker(recovery, async (options) => {
    downloads.push(options.candidate.id)
    options.onStage?.('full-download')
    if (options.candidate.id === higher.id) throw new UpdateTransportError(404)
    return receipt.update
  })
  server.latest = higher
  await h.invoke('check')
  assert.equal(((await h.invoke('start', higher.id)) as { ok: boolean }).ok, false)
  assert.equal(h.snapshot().errorFallback, 'download_failed')
  const peer = previewFlow('release')
  Object.assign(peer.context, {
    process: service.context.process,
    archType: service.context.archType,
    resolveDesktopConfig: service.context.resolveDesktopConfig,
    resolveProductConfig: () => ({
      updateBaseUrl: 'https://updates.example',
      updateActivationKeys: { test: 'key' },
    }),
    updateStateDirectory: service.context.updateStateDirectory,
    readRecord,
    writeJson,
    rmSync,
    readStagedRecord: () => null,
    readPreparationCheckpoint: () => null,
    requestActivationGrant,
  })
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.ok(url.endsWith('/authorize-activation'))
    assert.equal(init.method, 'POST')
    assert.equal(JSON.parse(String(init.body)).candidate.id, higher.id)
    return new Response(null, { status: 409 })
  })
  const refusal = await peer.api
    .authorizeActivation(higher, log, new AbortController().signal)
    .catch((error: unknown) => error)
  assert.ok(refusal instanceof ActivationCandidateChanged)
  await peer.api.discardRejectedUpdate(higher, log, refusal)
  assert.ok(service.api.isUpdateRejected(higher))
  server.latest = middle
  for (let check = 0; check < 2; check++) {
    await h.invoke('check')
    assert.equal(h.snapshot().candidate?.id, middle.id)
  }
  assert.equal(((await h.invoke('start', middle.id)) as { ok: boolean }).ok, true)
  assert.deepEqual(downloads, [higher.id, middle.id])
})

for (const [outcome, failure, retryDownload, stage] of [
  ['manual retry', 'ECONNRESET', true],
  ['offline check before retry', 'ECONNRESET', true],
  ['file I/O failure', 'EIO', true],
  ['digest read interrupted', 'EIO', true, 'digest'],
  ['digest file busy', 'EBUSY', true, 'digest'],
  ['cached package read interrupted after SDK copy', 'EIO', true, 'package-verification'],
  ['cached package busy after SDK copy', 'EBUSY', true, 'package-verification'],
  ['cached package member digest differs', 'package-digest', false, 'package-verification'],
  ['runtime metadata read interrupted', 'EIO', true, 'runtime-manifest'],
  ['runtime metadata temporarily busy', 'EBUSY', true, 'runtime-manifest'],
  ['runtime metadata digest differs', 'package-digest', false, 'runtime-manifest'],
  ['server unavailable', 503, true],
  ['package missing', 404, false],
  ['digest mismatch', 'digest', false, 'digest'],
  ['digest mismatch after disabling automatic downloads', 'digest', false, 'digest'],
  ['package exceeds signed size', 'oversize', false],
  ['storage full', 'ENOSPC', false],
  ['withdrawn', 'ECONNRESET', false],
  ['outside scope', 'ECONNRESET', false],
] as const) {
  test(`a failed Windows download keeps its retry ahead of an older listing: ${outcome}`, async (t) => {
    const recovery = await windowsPreviewRecovery(t)
    const { h, runtime, service, server, owner, middle, higher, receipt, refuse, log } = recovery
    const downloads: string[] = []
    const queue = configureWindowsPreparationWorker(recovery, async (options) => {
      downloads.push(options.candidate.id)
      options.onStage?.('full-download')
      if (downloads.length === 1) {
        if (stage === 'digest') {
          const size = options.candidate.file_size
          options.onFullDownload?.({
            stage: 'digest',
            result: 'failed',
            expectedBytes: size,
            receivedBytes: size,
            writtenBytes: size,
          })
          if (failure !== 'digest') throw Object.assign(new Error(failure), { code: failure })
          const path = join(runtime.desktopStorage().userData, 'corrupt.nupkg')
          writeFileSync(path, Buffer.alloc(size))
          await verifyPackageAsset(path, {
            FileName: 'corrupt.nupkg',
            Version: higher.version,
            Type: 'Full',
            Size: size,
            SHA256: 'f'.repeat(64),
          })
          assert.fail('the package digest should differ')
        }
        if (stage === 'package-verification' || stage === 'runtime-manifest') {
          const size = options.candidate.file_size
          options.onFullDownload?.({
            stage: 'digest',
            result: 'ready',
            expectedBytes: size,
            receivedBytes: size,
            writtenBytes: size,
          })
          options.onStage?.(stage)
          if (failure === 'package-digest')
            throw new PackageValidationError('package member digest differs')
        }
        if (typeof failure === 'number') throw new UpdateTransportError(failure)
        if (failure === 'oversize')
          throw new PackageValidationError('Velopack asset exceeds signed size')
        throw Object.assign(new Error(failure), { code: failure })
      }
      return receipt.update
    })
    server.latest = higher
    await h.invoke('check')
    await service.api.validatePreviewCandidate(higher, log)
    await refuse(owner)
    server.latest = middle
    await h.invoke('check')
    assert.equal(((await h.invoke('start', higher.id)) as { ok: boolean }).ok, false)
    assert.equal(
      h.snapshot().errorFallback,
      failure === 'digest' || failure === 'package-digest'
        ? 'preparation_failed'
        : outcome === 'storage full'
          ? 'storage_exhausted'
          : 'download_failed'
    )
    assert.equal(h.snapshot().candidate?.id, higher.id)
    assert.equal(
      queue.isInvalidPackage(higher),
      failure === 'digest' || failure === 'package-digest' || failure === 'oversize'
    )
    const retryAt = queue.nextBackgroundAt
    assert.ok(retryAt > Date.now())
    if (outcome === 'digest mismatch after disabling automatic downloads') {
      runtime.loadRendererPreferences = () => ({ autoDownloadUpdates: true })
      await h.saveAutoDownload(false)
      assert.equal(h.snapshot().phase, 'failed')
      assert.equal(h.snapshot().errorFallback, 'preparation_failed')
    }
    if (outcome === 'withdrawn') await refuse(higher)
    if (outcome === 'outside scope')
      service.api.writePreviewUpdatePolicy({ scope: 'current-version' }, log)
    if (outcome === 'offline check before retry') {
      server.offline = true
      await h.invoke('check')
      server.offline = false
    }
    runtime.loadRendererPreferences = () => ({ autoDownloadUpdates: retryDownload })
    const expected = retryDownload ? higher : middle
    for (let check = 0; check < 2; check++) {
      await h.invoke('check')
      await queue.settled()
      assert.equal(h.snapshot().candidate?.id, expected.id)
      if (retryDownload) {
        assert.equal(h.snapshot().errorFallback, 'download_failed')
        assert.equal(h.snapshot().errorOrigin, 'download')
        assert.equal(queue.nextBackgroundAt, retryAt)
      }
    }
    assert.deepEqual(downloads, [higher.id])
    assert.equal(((await h.invoke('start', expected.id)) as { ok: boolean }).ok, true)
    assert.equal(h.snapshot().phase, 'ready')
    assert.equal(runtime.windowsPrepared?.candidate.id, expected.id)
    assert.deepEqual(downloads, [higher.id, expected.id])
    assert.equal(queue.isRetryableDownload(higher), false)
    assert.equal(queue.isInvalidPackage(higher), false)
  })
}

for (const stage of ['manual preparation in progress', 'automatic preparation ready'] as const) {
  test(`an older Windows preview listing preserves the successor: ${stage}`, async (t) => {
    let started!: (signal: AbortSignal) => void
    let finish!: () => void
    const inProgress = new Promise<AbortSignal>((resolve) => {
      started = resolve
    })
    const manual = stage === 'manual preparation in progress'
    const waitForDownload = (signal: AbortSignal) =>
      new Promise<void>((resolve) => {
        finish = resolve
        signal.addEventListener('abort', () => resolve(), { once: true })
        started(signal)
      })
    const { h, runtime, service, server, owner, middle, higher, attempts, refuse, log } =
      await windowsPreviewRecovery(t, manual ? waitForDownload : undefined)
    server.latest = higher
    await h.invoke('check')
    await service.api.validatePreviewCandidate(higher, log)
    await refuse(owner)
    runtime.loadRendererPreferences = () => ({ autoDownloadUpdates: !manual })
    await h.invoke('check')
    assert.equal(attempts.close, 1)
    if (manual) {
      const download = h.invoke('start', higher.id)
      const signal = await inProgress
      try {
        assert.equal(h.snapshot().phase, 'preparing')
        assert.equal(h.snapshot().candidate?.id, higher.id)
        server.latest = middle
        await h.invoke('check')
        assert.equal(signal.aborted, false, 'the lower release cancelled the active download')
      } finally {
        finish()
        await download
      }
    } else {
      await runtime.updatePreparation.settled()
      assert.equal(h.snapshot().phase, 'ready')
      assert.equal(runtime.windowsPrepared?.candidate.id, higher.id)
      server.latest = middle
      for (let check = 1; check <= 2; check++) {
        await h.invoke('check')
        await runtime.updatePreparation.settled()
        assert.equal(h.snapshot().candidate?.id, higher.id, `native package after check ${check}`)
      }
    }
    assert.equal(h.snapshot().phase, 'ready')
    assert.equal(h.snapshot().candidate?.id, higher.id)
    assert.equal(runtime.windowsPrepared?.candidate.id, higher.id)
    assert.deepEqual(attempts.prepared, [higher.id])
  })
}

test('a failed Windows listing keeps the selected target after an offline check', async (t) => {
  const { h, service, server, owner, higher, attempts, log } = await windowsPreviewRecovery(t)
  server.latest = higher
  await h.invoke('check')
  server.offline = true
  service.api.writePreviewUpdatePolicy({ scope: 'current-line', target: higher }, log)
  assert.equal(service.api.isUpdateRejected(owner), false)
  await h.invoke('check')
  assert.equal(attempts.close, 1)
  assert.notEqual(h.snapshot().phase, 'ready')
  await h.invoke('install', owner.id, false, owner.sha512)
  assert.equal(attempts.lock, 0)
  assert.equal(h.snapshot().candidate?.id, higher.id)
})

test('a failed Windows listing retires a prepared next version when the scope narrows', async (t) => {
  const { h, service, server, runtime, middle, higher, attempts, refuse, log } =
    await windowsPreviewRecovery(t)
  server.latest = higher
  await h.invoke('check')
  assert.equal(((await h.invoke('start', higher.id)) as { ok: boolean }).ok, true)
  assert.equal(runtime.windowsPrepared?.candidate.id, higher.id)
  service.api.writePreviewUpdatePolicy({ scope: 'current-version' }, log)
  assert.equal(service.api.isUpdateRejected(higher), false)
  await refuse(middle)
  server.latest = middle
  for (let check = 0; check < 2; check++) {
    await h.invoke('check')
    assert.equal(runtime.windowsPrepared, null)
    assert.notEqual(h.snapshot().phase, 'ready')
  }
  assert.equal(server.refusals, 3)
  assert.equal(attempts.close, 1)
  await h.invoke('install', higher.id, false, higher.sha512)
  assert.equal(attempts.lock, 0)
})

for (const reason of ['withdrawn', 'outside current policy', 'unreadable'] as const) {
  test(`Windows rechecks the displayed package before claiming its helper: ${reason}`, async (t) => {
    const { h, service, server, runtime, receipt, owner, higher, attempts, refuse, log } =
      await windowsPreviewRecovery(t)
    server.latest = higher
    await h.invoke('check')
    const confirm = () => h.invoke('install', owner.id, false, owner.sha512)
    if (reason === 'withdrawn') await refuse(owner)
    else if (reason === 'outside current policy') {
      service.api.writePreviewUpdatePolicy({ scope: 'current-line', target: higher }, log)
    } else {
      let interrupted = false
      Object.assign(service.context, {
        readRecord: (path: string, limit: number) => {
          if (!interrupted && path.endsWith('rejected.json')) {
            interrupted = true
            throw Object.assign(new Error('interrupted observation'), { code: 'EINTR' })
          }
          return readRecord(path, limit)
        },
      })
      const result = await confirm()
      assert.equal(attempts.lock, 0)
      assert.equal(attempts.close, 0)
      assert.equal(interrupted, true)
      assert.equal((result as { errorFallback: string }).errorFallback, 'activation_unavailable')
      assert.equal(runtime.windowsPrepared, receipt)
      assert.equal(h.snapshot().phase, 'ready')
      await confirm()
      assert.equal(attempts.lock, 1)
      return
    }
    const [first, duplicate] = await Promise.all([confirm(), confirm()])
    for (const result of [first, duplicate]) assert.equal((result as { ok: boolean }).ok, false)
    assert.equal(attempts.lock, 0)
    assert.equal(attempts.close, 1)
    assert.equal(runtime.windowsPrepared, null)
    assert.equal(h.snapshot().candidate?.id, higher.id)
    assert.equal(((await h.invoke('start', higher.id)) as { ok: boolean }).ok, true)
  })
}

for (const change of [
  'withdrawn',
  'withdrawn with a newer offer',
  'outside scope',
  'read interrupted',
  'superseded worker',
  'new eligible policy',
  'new policy changes again',
  'refused on revalidation',
  'release',
  'unchanged',
  'cleanup unconfirmed',
] as const) {
  test(`Windows checks an unclaimed download receipt before reporting ready: ${change}`, async (t) => {
    const recovery = await windowsPreviewRecovery(
      t,
      undefined,
      change === 'release' ? 'release' : 'preview'
    )
    const { h, runtime, service, server, higher, newest, log, refuse, receipt } = recovery
    let opened!: () => void, finish!: () => void
    const downloading = new Promise<void>((resolve) => {
      opened = resolve
    })
    const remaining = new Promise<void>((resolve) => {
      finish = resolve
    })
    let closed = 0
    const returned = {
      ...receipt.update,
      close: async () => {
        closed++
        if (change === 'cleanup unconfirmed') throw new Error('helper exit unconfirmed')
      },
    }
    const queue = configureWindowsPreparationWorker(recovery, async ({ candidate }) => {
      if (candidate.id === higher.id) {
        opened()
        await remaining
      }
      return returned
    })
    const ready: string[] = []
    runtime.sendToMainWindow = (_channel, state) => {
      if (state.phase === 'ready' && state.candidate) ready.push(state.candidate.id)
    }
    server.latest = higher
    await h.invoke('check')
    const start = h.invoke('start', higher.id)
    await downloading
    let superseded: Promise<void> | undefined
    try {
      if (change.startsWith('withdrawn') || change === 'cleanup unconfirmed') await refuse(higher)
      if (change === 'withdrawn with a newer offer' || change === 'refused on revalidation') {
        server.latest = newest
        await h.invoke('check')
        assert.equal(queue.latest?.id, newest.id)
      }
      if (change === 'outside scope')
        service.api.writePreviewUpdatePolicy({ scope: 'current-version' }, log)
      if (
        change === 'new eligible policy' ||
        change === 'new policy changes again' ||
        change === 'refused on revalidation'
      )
        service.api.writePreviewUpdatePolicy({ scope: 'current-line' }, log)
      if (change === 'new policy changes again') {
        Object.assign(runtime.updater, {
          validatePreviewCandidate: async (
            ...args: Parameters<typeof service.api.validatePreviewCandidate>
          ) => {
            await service.api.validatePreviewCandidate(...args)
            service.api.writePreviewUpdatePolicy({ scope: 'current-line' }, log)
          },
        })
      }
      if (change === 'refused on revalidation') {
        Object.assign(service.context, {
          readStagedRecord: () => null,
          readPreparationCheckpoint: () => null,
        })
        server.refused.add(higher.id)
      }
      if (change === 'superseded worker') superseded = queue.pause()
      if (change === 'read interrupted') {
        let interrupted = false
        Object.assign(service.context, {
          readRecord: (path: string, limit: number) => {
            if (!interrupted && path.endsWith('rejected.json')) {
              interrupted = true
              throw Object.assign(new Error('interrupted observation'), { code: 'EINTR' })
            }
            return readRecord(path, limit)
          },
        })
      }
    } finally {
      finish()
    }
    const result = (await start) as { ok: boolean }
    await superseded
    if (change === 'unchanged' || change === 'new eligible policy' || change === 'release') {
      assert.equal(result.ok, true)
      assert.equal(closed, 0)
      const details = service.requests.filter((url) =>
        url.pathname.endsWith('/' + higher.id + '/download')
      )
      const expectedDetails = { unchanged: 1, 'new eligible policy': 2, release: 0 }
      assert.equal(details.length, expectedDetails[change])
      assert.equal(runtime.windowsPrepared?.candidate.id, higher.id)
      await installRetainedWindows({
        ...recovery,
        owner: higher,
        receipt: { candidate: higher, update: returned },
      })
      return
    }
    assert.equal(result.ok, false)
    assert.equal(closed, 1)
    assert.equal(runtime.windowsPrepared, null)
    assert.ok(!ready.includes(higher.id))
    assert.equal(
      ((await h.invoke('install', higher.id, false, higher.sha512)) as { ok: boolean }).ok,
      false
    )
    if (change === 'withdrawn with a newer offer' || change === 'refused on revalidation') {
      assert.equal(h.snapshot().candidate?.id, newest.id)
      assert.equal(((await h.invoke('start', newest.id)) as { ok: boolean }).ok, true)
    }
    if (change === 'new policy changes again') {
      assert.equal(h.snapshot().phase, 'available')
      assert.equal(h.snapshot().candidate?.id, higher.id)
      Object.assign(runtime.updater, {
        validatePreviewCandidate: service.api.validatePreviewCandidate,
      })
    }
    if (change === 'read interrupted' || change === 'new policy changes again') {
      assert.equal(((await h.invoke('start', higher.id)) as { ok: boolean }).ok, true)
    }
    if (change === 'cleanup unconfirmed')
      assert.equal(h.snapshot().errorFallback, 'activation_recovery_required')
  })
}
