import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import ts from 'typescript'
import { StartupState } from './startupstate.ts'
import { STARTUP_PHASE } from '../../common/contracts/startup.ts'
import { backgroundPreparationPolicy, UpdatePreparation } from './preparation.ts'
import { BackendMaintenanceRejected } from './backend-control.ts'
import { installationFailure } from './family.ts'
import { updateInstallFailure } from './failure.ts'
import { redactDiagnosticError } from './redaction.ts'
import { retryUpdate, transientUpdateFailure, UpdateTransportError } from './retry.ts'
import * as rejections from './rejections.ts'
import {
  capturePreparedDirectory,
  retryableSquirrelObservation,
  readSquirrelHandoff,
  SquirrelPreparationProbeRetry,
  squirrelPreparedDevice,
} from './squirrel.ts'
import { preparedIdentity } from './prepared.ts'
import { decideUpdateRecovery, macRestartFailure } from './recovery.ts'
import { PreviewPolicyReadError, samePreviewArtifact } from './preview.ts'
import { InstallationProgress } from './installation.ts'
import { updaterFunctions } from './previewcache.fixture.ts'
import { PreferenceQuiescence } from './quiescence.ts'
import {
  ActivationCandidateChanged,
  ActivationExpired,
  ActivationPolicyChanged,
  commitWithActivation,
  type HandoffAdmission,
  type HandoffAuthorization,
} from './update-authorization.ts'
import { WindowsHandoffCancelled, WindowsHandoffExitUnconfirmed } from './transfer.ts'
import {
  MACOS_UPDATE_ZIP,
  updateHandoffAction,
  sameUpdateArtifactIdentity,
  updateHandoffBlocked,
  type LatestVersionMeta,
  type UpdateSnapshot,
} from '../../common/contracts/updates.ts'

// Contract-test the real IPC handler with controlled installation boundaries;
// this does not substitute for packaged update acceptance.
const source = ts.createSourceFile(
  'index.ts',
  readFileSync(new URL('./index.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest,
  true
)
const declarations: string[] = []
function visit(node: ts.Node): void {
  if (
    ts.isFunctionDeclaration(node) &&
    [
      'installationBlocksUpdateCheck',
      'backgroundMacSource',
      'publishUpdateCheckResult',
      'installWindowsPreparedUpdate',
      'recoverUpdateConflict',
      'reconcileUpdateConflict',
      'recheckMacPreviewCandidate',
      'recoverWindowsInstallationBackend',
      'finishMacUpdateHandoff',
      'checkMacRestartReadiness',
    ].includes(node.name?.text ?? '')
  )
    declarations.push(node.getText(source))
  if (
    ts.isVariableStatement(node) &&
    node.declarationList.declarations.some(
      (entry) => entry.name.getText(source) === 'updateConflictRecovery'
    )
  )
    declarations.push(node.getText(source))
  if (
    ts.isCallExpression(node) &&
    node.expression.getText(source) === 'ipcMain.handle' &&
    ts.isStringLiteral(node.arguments[0]) &&
    node.arguments[0].text === 'scholarseed:update-install'
  )
    declarations.push(node.getText(source))
  ts.forEachChild(node, visit)
}
visit(source)
assert.equal(declarations.length, 12)
const code = ts.transpileModule(declarations.join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText

const PREFLIGHT_FAILURES = ['update_storage_full', 'update_import_store_unavailable'] as const

test('restart readiness classifies eligibility only after proving the original native owner', () => {
  const selected = candidate('202610131000')
  const staged = { meta: selected, archive: { path: 'selected' } }
  let proof: boolean | undefined = true
  let handoffError: Error | undefined
  let eligible = false
  let eligibilityError: Error | undefined
  const readiness = runInNewContext(
    updaterFunctions(['macRestartReadiness', 'macNativePreparationProof']) +
      '\nmacRestartReadiness',
    {
      exports: {},
      readStagedRecord: () => staged,
      macArchiveReady: (record: typeof staged, expected: LatestVersionMeta) =>
        record === staged && samePreviewArtifact(expected, selected),
      squirrel: {
        preparationProof: () => {
          if (handoffError) throw handoffError
          return proof
        },
      },
      retryableSquirrelObservation,
      updateCandidateEligible: () => {
        if (eligibilityError) throw eligibilityError
        return eligible
      },
    }
  )
  assert.equal(readiness(selected), 'ineligible')
  proof = undefined
  assert.equal(readiness(selected), 'probe-unavailable')
  eligible = true
  assert.equal(readiness(selected), 'probe-unavailable')
  assert.equal(readiness({ ...selected, sha512: 'different' }), 'invalid')
  proof = false
  assert.equal(readiness(selected), 'invalid')
  proof = true
  assert.equal(readiness(selected), 'ready')
  for (const code of ['EIO', 'EINTR', 'ERR_RECORD_CHANGED']) {
    handoffError = Object.assign(new Error('handoff read interrupted'), { code })
    assert.equal(readiness(selected), 'probe-unavailable')
  }
  handoffError = new SyntaxError('Invalid Squirrel handoff')
  assert.equal(readiness(selected), 'invalid')
  handoffError = undefined
  assert.equal(readiness(selected), 'ready')
  eligibilityError = Object.assign(new Error('rejection record replaced'), {
    code: 'ERR_RECORD_CHANGED',
  })
  assert.equal(readiness(selected), 'probe-unavailable')
  assert.equal(readiness({ ...selected, sha512: 'different' }), 'invalid')
  eligibilityError = Object.assign(new Error('I/O interrupted'), { code: 'EINTR' })
  assert.equal(readiness(selected), 'probe-unavailable')
  eligibilityError = new SyntaxError('Invalid rejection record')
  assert.equal(readiness(selected), 'invalid')
  eligibilityError = Object.assign(new Error('uncertain writer release'), {
    code: 'ERR_DOMAIN_RELEASE',
  })
  assert.equal(readiness(selected), 'invalid')
})

test('restart distinguishes an unreadable staged slot or archive from a missing or invalid one', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'restart-readiness-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const meta = { ...candidate('202610131000'), artifact_kind: MACOS_UPDATE_ZIP }
  const handoff = join(root, 'squirrel.json')
  const record = join(root, 'ready.next.json')
  const payload = join(root, 'release.zip')
  const archive = { path: payload, size: meta.file_size, sha512: meta.sha512 }
  writeFileSync(payload, 'a')
  writeFileSync(record, JSON.stringify({ meta, path: payload, archive }))
  writeFileSync(
    handoff,
    JSON.stringify({
      alternate: true,
      state: 'downloaded',
      candidate: meta.id,
      version: meta.version,
      buildNumber: meta.build_number,
      at: 1,
    })
  )
  let interrupted: string | undefined
  const observe = (path: string) => {
    if (path === interrupted)
      throw Object.assign(new Error('temporary read failure'), { code: 'EIO' })
  }
  const readiness = runInNewContext(
    updaterFunctions([
      'macRestartReadiness',
      'readStagedRecord',
      'selectedReadyAlternate',
      'readyStatePath',
    ]) + '\nmacRestartReadiness',
    {
      exports: {},
      process: { platform: 'darwin' },
      MACOS_PLATFORM: 'darwin',
      MACOS_UPDATE_ZIP,
      activeReadyAlternate: undefined,
      join,
      squirrelHandoffPath: () => handoff,
      readSquirrelHandoff: (path: string) => {
        observe(path)
        return readSquirrelHandoff(path)
      },
      READY_STATE_FILE: 'ready.json',
      ALTERNATE_READY_STATE_FILE: 'ready.next.json',
      candidateStateDirectory: () => root,
      stagedInstallerPath: () => payload,
      readFileSync: (path: string) => {
        observe(path)
        return readFileSync(path, 'utf8')
      },
      statSync: (path: string) => {
        observe(path)
        return statSync(path)
      },
      macArchiveReady: () => true,
      macNativePreparationProof: () => true,
      updateCandidateEligible: () => true,
      retryableSquirrelObservation,
    }
  )
  for (const path of [handoff, record, payload]) {
    interrupted = path
    assert.equal(readiness(meta), 'probe-unavailable')
    interrupted = undefined
    assert.equal(readiness(meta), 'ready')
  }
  renameSync(payload, payload + '.moved')
  assert.equal(readiness(meta), 'invalid')
  renameSync(payload + '.moved', payload)
  writeFileSync(record, '{')
  assert.equal(readiness(meta), 'invalid')
  rmSync(record)
  assert.equal(readiness(meta), 'invalid')
})

const updateCheckDeclaration = source.statements
  .filter(ts.isVariableStatement)
  .flatMap((entry) => [...entry.declarationList.declarations])
  .find((entry) => entry.name.getText(source) === 'updateChecks')
assert.ok(
  updateCheckDeclaration?.initializer && ts.isNewExpression(updateCheckDeclaration.initializer)
)
const checkCallback = updateCheckDeclaration.initializer.arguments![0]
const checkCode = ts.transpileModule('(' + checkCallback.getText(source) + ')', {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText

for (const exit of ['confirmed', 'unconfirmed'] as const) {
  test(`Windows conflict recovery waits for an existing receipt to close: ${exit}`, async () => {
    const owner = candidate('202610131000')
    let snapshot: UpdateSnapshot = { phase: 'ready', currentVersion: '0.2.0', candidate: owner }
    const events: string[] = []
    let finishClose!: () => void
    const closing = new Promise<void>((resolve) => {
      finishClose = resolve
    })
    const receipt = {
      candidate: owner,
      update: {
        close: async () => {
          events.push('close')
          await closing
          if (exit === 'unconfirmed') throw new Error('coordinator exit unavailable')
        },
      },
    }
    const context = {
      ipcMain: { handle() {} },
      updater: { macHandoffCommitted: () => false },
      app: { getVersion: () => '0.2.0' },
      updateChecks: { invalidate: () => events.push('invalidate') },
      updatePreparation: { reset: async () => events.push('reset') },
      windowsPrepared: receipt,
      latestUpdateCandidate: owner,
      lastPreparationDeferral: null,
      currentUpdateSnapshot: () => snapshot,
      publishUpdateSnapshot: (next: UpdateSnapshot) => {
        snapshot = next
      },
      runBackgroundUpdateCheck: () => events.push('check'),
      pushLog: () => {},
      decideUpdateRecovery,
      redactDiagnosticError,
    }
    runInNewContext(code, context)
    const recover: () => Promise<void> = runInNewContext('recoverUpdateConflict', context)
    const recovery = recover()
    try {
      await new Promise<void>((resolve) => setImmediate(resolve))
      assert.deepEqual(events, ['invalidate', 'reset', 'close'])
      assert.equal(context.windowsPrepared, receipt)
      assert.equal(snapshot.errorFallback, 'activation_pending')
    } finally {
      finishClose()
    }
    await recovery
    if (exit === 'confirmed') {
      assert.deepEqual(events, ['invalidate', 'reset', 'close', 'check'])
      assert.equal(context.windowsPrepared, null)
      assert.equal(snapshot.errorFallback, 'activation_candidate_changed')
    } else {
      assert.deepEqual(events, ['invalidate', 'reset', 'close'])
      assert.equal(context.windowsPrepared, receipt)
      assert.equal(snapshot.errorFallback, 'activation_recovery_required')
    }
  })
}

test('a revoked pending source can resume only its original preparation after readmission', async () => {
  const held = candidate('202610131000')
  for (const outcome of ['readmitted', 'still revoked', 'replaced', 'install'] as const) {
    let eligible = false
    let checks = 0
    let snapshot: UpdateSnapshot = {
      phase: 'failed',
      currentVersion: '0.2.0',
      candidate: held,
      errorOrigin: outcome === 'install' ? 'install' : 'preparation',
      errorFallback: 'preparation_failed',
    }
    const context = {
      ipcMain: { handle() {} },
      loadRendererPreferences: () => ({ autoDownloadUpdates: false }),
      process: { platform: 'darwin' },
      MACOS_PLATFORM: 'darwin',
      WINDOWS_PLATFORM: 'win32',
      completeUpdateLaunch: false,
      macShutdownReady: false,
      macMaintenanceUncertain: false,
      updateInstallAbort: null,
      updateRestartRequested: false,
      updateInstallationInProgress: false,
      previewPolicyChanging: false,
      pushLog() {},
      app: { getVersion: () => '0.2.0' },
      updateChecks: { invalidate() {} },
      updatePreparation: { running: false, reset: async () => {} },
      windowsPrepared: null,
      latestUpdateCandidate: null,
      lastPreparationDeferral: null,
      armBackgroundUpdateCheck() {},
      runBackgroundUpdateCheck() {},
      decideUpdateRecovery,
      updateHandoffAction,
      updateHandoffBlocked,
      redactDiagnosticError: String,
      currentUpdateSnapshot: () => snapshot,
      publishUpdateSnapshot: (next: UpdateSnapshot) => {
        snapshot = next
      },
      updater: {
        macHandoffCommitted: () => true,
        macRestartReadiness: () => 'invalid',
        readRetainedMacPreparation: () => null,
        macPreparationRecoveryPending: () => false,
        observeMacSourceVerification: (candidate: LatestVersionMeta) => {
          assert.equal(candidate, held)
          if (outcome === 'replaced') return null
          return eligible ? { meta: held } : 'ineligible'
        },
        macSourceVerificationPending: (candidate: LatestVersionMeta) =>
          candidate === held && outcome !== 'install',
        checkForUpdate: async () => {
          checks++
          if (checks === 2 && outcome === 'readmitted') eligible = true
          return { has_update: true, latest: held }
        },
      },
    }
    runInNewContext(code, context)
    const refresh = runInNewContext(checkCode, context)
    await runInNewContext('recoverUpdateConflict', context)()
    if (outcome === 'install' || outcome === 'replaced') {
      assert.equal(snapshot.errorFallback, 'activation_recovery_required')
      assert.equal(snapshot.candidate, undefined)
      continue
    }
    assert.equal(snapshot.errorFallback, 'preparation_probe_unavailable')
    assert.equal(snapshot.candidate, held)
    await refresh(() => true)
    assert.equal(updateHandoffAction(snapshot.errorFallback), 'check')
    await refresh(() => true)
    assert.equal(snapshot.phase, outcome === 'readmitted' ? 'available' : 'failed')
    assert.equal(snapshot.candidate, held)
    assert.equal(
      updateHandoffAction(snapshot.errorFallback),
      outcome === 'readmitted' ? undefined : 'check'
    )
  }
})

test('macOS restart rechecks a retained candidate without claiming a changed or inconclusive preparation', async () => {
  const selected = candidate('202610131000')
  for (const outcome of [
    'withdrawn',
    'retry',
    'identity-changed',
    'shutdown',
    'conflict-ready',
    'conflict-ineligible',
    'conflict-unvalidated',
    'conflict-previous-generation',
  ] as const) {
    let status = outcome === 'withdrawn' ? 'ineligible' : 'probe-unavailable'
    let revision = 1
    let policyRead = false
    let snapshot: UpdateSnapshot = {
      phase: 'ready',
      currentVersion: '0.2.0',
      candidate: selected,
    }
    const events: string[] = []
    let install!: (
      event: unknown,
      id: string,
      follow: boolean,
      digest: string
    ) => Promise<{ ok: boolean }>
    const context = {
      ipcMain: {
        handle: (_channel: string, fn: typeof install) => {
          install = fn
        },
      },
      process: { platform: 'darwin' },
      MACOS_PLATFORM: 'darwin',
      WINDOWS_PLATFORM: 'win32',
      completeUpdateLaunch: false,
      requireDesktopWorkbench() {},
      pushLog() {},
      updateHandoffAction,
      sameUpdateArtifactIdentity,
      updateHandoffBlocked,
      decideUpdateRecovery,
      macRestartFailure,
      samePreviewArtifact,
      macShutdownReady: outcome === 'shutdown',
      macMaintenanceUncertain: false,
      updateInstallAbort: null,
      updateRestartRequested: false,
      updateInstallationInProgress: false,
      previewPolicyChanging: false,
      currentUpdateSnapshot: () => snapshot,
      publishUpdateSnapshot: (next: UpdateSnapshot) => {
        snapshot = next
      },
      updater: {
        macHandoffCommitted: () => true,
        macRestartReadiness: (expected: LatestVersionMeta) => {
          assert.equal(expected, selected)
          if (policyRead && outcome === 'conflict-previous-generation') revision = 2
          return status
        },
        macSourceVerificationPending: () => false,
        previewCandidateValidated: (expected: LatestVersionMeta) => {
          policyRead = true
          return expected === selected && outcome !== 'conflict-unvalidated' && revision === 1
        },
        previewPolicyRevision: () => revision,
        checkForUpdate: async () => {
          events.push('online')
          return { has_update: false, latest: null }
        },
      },
      updatePreparation: {
        running: false,
        adopt: (expected: LatestVersionMeta) => {
          assert.equal(expected, selected)
          events.push('adopt')
        },
        reset: async () => {
          events.push('reset')
        },
      },
      updateChecks: { invalidate: () => events.push('invalidate') },
      app: { getVersion: () => '0.2.0' },
      windowsPrepared: null,
      latestUpdateCandidate: selected,
      lastPreparationDeferral: null,
      armBackgroundUpdateCheck: () => events.push('timer'),
      runBackgroundUpdateCheck: () => events.push('check'),
    }
    runInNewContext(code, context)
    const refresh = runInNewContext(checkCode, context)
    if (outcome.startsWith('conflict-')) {
      await runInNewContext('recoverUpdateConflict', context)(selected)
      assert.equal(snapshot.errorFallback, 'preparation_probe_unavailable')
      assert.equal(snapshot.errorOrigin, 'preparation')
      assert.equal(snapshot.candidate, selected)
      assert.equal((await install(null, selected.id, false, selected.sha512)).ok, false)
      assert.deepEqual(events, ['invalidate', 'reset', 'timer'])
      if (outcome === 'conflict-ready') {
        await runInNewContext('recoverUpdateConflict', context)()
        assert.equal(snapshot.errorFallback, 'preparation_probe_unavailable')
        assert.equal(snapshot.candidate, selected)
      }
      status = outcome === 'conflict-ineligible' ? 'ineligible' : 'ready'
      await refresh(() => true)
      if (outcome === 'conflict-ready') {
        assert.equal(snapshot.phase, 'ready')
        assert.equal(snapshot.candidate, selected)
        assert.equal(events.includes('adopt'), true)
      } else {
        assert.equal(snapshot.phase, 'failed')
        assert.equal(snapshot.candidate, undefined)
        assert.equal(snapshot.errorFallback, 'activation_candidate_changed')
        assert.equal(events.includes('adopt'), false)
        assert.equal(events.includes('check'), true)
      }
      continue
    }
    assert.equal((await install(null, selected.id, false, selected.sha512)).ok, false)
    if (outcome === 'withdrawn') {
      assert.equal(snapshot.errorFallback, 'activation_candidate_changed')
      assert.equal(snapshot.candidate, undefined)
      assert.deepEqual(events, ['invalidate', 'reset', 'check'])
    } else if (outcome === 'shutdown') {
      assert.equal(snapshot.errorFallback, 'activation_recovery_required')
      assert.equal(snapshot.errorOrigin, 'install')
      assert.deepEqual(events, [])
    } else {
      assert.equal(snapshot.errorFallback, 'preparation_probe_unavailable')
      assert.equal(snapshot.phase, 'failed')
      assert.equal(snapshot.candidate, selected)
      await refresh(() => true)
      assert.equal(snapshot.errorFallback, 'preparation_probe_unavailable')
      status = outcome === 'retry' ? 'ready' : 'invalid'
      await refresh(() => true)
      assert.equal(snapshot.phase, outcome === 'retry' ? 'ready' : 'failed')
      assert.equal(
        snapshot.errorFallback,
        outcome === 'retry' ? undefined : 'preparation_restart_required'
      )
      assert.equal(snapshot.candidate, selected)
      const expected = ['timer', 'timer', 'online']
      if (outcome === 'retry') expected.push('adopt')
      assert.deepEqual(events, [...expected, 'online'])
    }
  }
})

test('native quit cleanup failure keeps maintenance writes fenced but exposes recovery', async () => {
  let registration = ''
  function find(node: ts.Node): void {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(source) === 'app.on' &&
      ts.isStringLiteral(node.arguments[0]) &&
      node.arguments[0].text === 'before-quit'
    )
      registration = node.getText(source)
    ts.forEachChild(node, find)
  }
  find(source)
  assert.notEqual(registration, '')
  for (const windows of [false, true]) {
    const requests: unknown[] = []
    const preferences = new PreferenceQuiescence((request) => requests.push(request))
    preferences.register()
    const saved = preferences.prepare(undefined, 'maintenance')
    preferences.accept({ requestId: 1, ok: true, writerId: 'renderer', acknowledgedRevision: 0 })
    await saved
    let quit!: (event: { preventDefault: () => void }) => void
    let snapshot: UpdateSnapshot = { phase: 'restarting', currentVersion: '0.3.0' }
    const context = {
      app: {
        on: (_event: string, handler: typeof quit) => {
          quit = handler
        },
      },
      runtimePreparation: null,
      browserVaultIpc: null,
      browserVault: null,
      updateInstallBlockingSince: null,
      updateInstallationInProgress: true,
      updateRestartRequested: true,
      backendQuitFinished: false,
      backendQuitPending: false,
      appQuitting: true,
      backgroundUpdateTimerStopped: true,
      windowsUpdateMaintenanceActive: windows,
      macUpdateMaintenanceActive: !windows,
      preferenceQuiescence: preferences,
      finishApplicationShutdown: async () => {
        throw new Error('cleanup failed')
      },
      currentUpdateSnapshot: () => snapshot,
      publishUpdateSnapshot: (next: UpdateSnapshot) => {
        snapshot = next
      },
      logWindowLifecycle: () => {},
      armBackgroundUpdateCheck: () => {},
      startupScreen: false,
      revealMainWindow: () => {},
      reportStartupFailure: () => {},
      mainLocalization: () => ({ getFixedT: () => (key: string) => key }),
    }
    runInNewContext(
      ts.transpileModule(registration, {
        compilerOptions: { target: ts.ScriptTarget.ES2022 },
      }).outputText,
      context
    )
    quit({ preventDefault: () => {} })
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(context.appQuitting, false)
    assert.equal(snapshot.phase, 'failed')
    assert.equal(snapshot.errorFallback, 'activation_recovery_required')
    assert.deepEqual(requests.at(-1), { requestId: 1, mode: 'maintenance' })
    await assert.rejects(
      preferences.save(undefined, async () => {}),
      /ERR_PREFERENCES_FROZEN/
    )
  }
})

function candidate(build: string): LatestVersionMeta {
  return {
    id: build,
    version: '0.2.0',
    build_number: build,
    channel: 'preview',
    product_id: 'scholarseed',
    bundle_id: 'com.scholarseed.desktop',
    arch_type: 'windows-amd64',
    file_size: 1,
    sha512: 'a'.repeat(128),
  }
}

const preparationDeclaration = source.statements
  .filter(ts.isVariableStatement)
  .flatMap((statement) => Array.from(statement.declarationList.declarations))
  .find((declaration) => declaration.name.getText(source) === 'updatePreparation')
const preparationConstructor = preparationDeclaration?.initializer
assert.ok(preparationConstructor && ts.isNewExpression(preparationConstructor))
const restartReadiness = declarations.filter(
  (text) =>
    text.startsWith('async function checkMacRestartReadiness(') ||
    text.startsWith('function recheckMacPreviewCandidate(')
)
assert.equal(restartReadiness.length, 2)
const preparationWorker = ts.transpileModule(
  `${restartReadiness.join('\n')}\n(${preparationConstructor.arguments?.[0].getText(source)})`,
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } }
).outputText

for (const outcome of [
  'ready',
  'manual-ready',
  'verification-resumed',
  'verification-interrupted',
  'verification-unreadable',
  'verification-terminal',
  'verification-offline',
  'manual-blocked',
  'background-blocked',
  'native-active',
  'journal-conflict',
  'live-active',
  'live-conflict',
  'live-blocked',
  'missing-receipt',
  'probe-unavailable',
  'storage-exhausted',
  'private-copy-changed',
  'candidate-replaced',
  'candidate-rejected',
] as const) {
  test(`macOS waits for a current native receipt before publishing restart readiness: ${outcome}`, async () => {
    const release = candidate('202610131000')
    const snapshots: UpdateSnapshot[] = []
    let current = true
    let ready = false
    const manual =
      outcome === 'manual-ready' ||
      outcome === 'manual-blocked' ||
      outcome.startsWith('live-') ||
      outcome === 'storage-exhausted' ||
      outcome === 'private-copy-changed'
    let staged = 0
    const events: { event: string; result?: string; updateId: string }[] = []
    let rechecks = 0
    let request: { id: string; allowInteraction: boolean } | undefined
    let finishNative!: () => void
    const nativeGate = new Promise<void>((resolve) => {
      finishNative = resolve
    })
    let nativeStarted!: () => void
    const started = new Promise<void>((resolve) => {
      nativeStarted = resolve
    })
    const worker = runInNewContext(preparationWorker, {
      decideUpdateRecovery,
      macRestartFailure,
      samePreviewArtifact,
      redactDiagnosticError,
      app: { getVersion: () => '0.2.0' },
      currentUpdateSnapshot: () => ({ phase: 'preparing', candidate: release }),
      MACOS_PLATFORM: 'darwin',
      completeUpdateLaunch: undefined,
      macShutdownReady: false,
      macStartupDecision: undefined,
      preparationPolicy: {},
      process: { platform: 'darwin' },
      WINDOWS_PLATFORM: 'win32',
      publishUpdateProgress: () => {},
      publishUpdateSnapshot: (next: UpdateSnapshot) => snapshots.push(next),
      armBackgroundUpdateCheck: () => {},
      pushLog: () => {},
      requireDesktopWorkbench: () => {},
      retainedUpdateReady: () => null,
      runBackgroundUpdateCheck: () => {},
      queueMicrotask,
      recoverUpdateConflict: () => {
        rechecks++
      },
      updater: {
        ActivationCandidateChanged,
        isUpdateRejected: () => outcome === 'candidate-rejected',
        logUpdateEvent: (_log: unknown, entry: (typeof events)[number]) => events.push(entry),
        resolveDesktopConfig: () => ({ buildNumber: '202610120900' }),
        validatePreviewCandidate: async () => {
          if (outcome === 'verification-offline') throw new Error('temporarily offline')
        },
        previewCandidateValidated: () => true,
        previewPolicyRevision: () => 1,
        stageUpdate: async () => {
          staged++
          return { ok: true, ready: { meta: release } }
        },
        observeRetainedMacPreparation: () => null,
        recoverMacPreparation: async () => {
          if (outcome === 'live-active') return 'pending'
          if (outcome === 'live-conflict') return 'repair-required'
          return null
        },
        inspectMacPreparationHandoff: async (_log: unknown, mode: string) => {
          assert.ok(!outcome.startsWith('live-'))
          if (outcome === 'journal-conflict') return 'repair-required'
          if (outcome === 'verification-terminal')
            return mode === 'verify' ? null : { publish: () => true }
          if (outcome.endsWith('-blocked')) return null
          if (outcome === 'native-active') return 'pending'
          if (outcome === 'verification-unreadable') return 'probe-unavailable'
          if (outcome.startsWith('verification-'))
            return { verification: { meta: release }, publish: () => assert.fail('must not stage') }
          return { publish: () => true }
        },
        prepareMacUpdate: async (
          id: string,
          _progress: unknown,
          _log: unknown,
          _signal: AbortSignal,
          _startup: unknown,
          allowInteraction: boolean,
          verification?: { meta: LatestVersionMeta }
        ) => {
          if (outcome === 'verification-terminal') {
            request = { id, allowInteraction }
            return { ok: false, errorFallback: 'preparation_failed' }
          }
          if (outcome.startsWith('verification-')) {
            assert.equal(verification?.meta, release)
            assert.equal(staged, 0)
          }
          request = { id, allowInteraction }
          nativeStarted()
          await nativeGate
          if (outcome === 'private-copy-changed')
            return { ok: false, errorFallback: 'preparation_restart_required' }
          if (outcome === 'verification-interrupted')
            return { ok: false, errorFallback: 'preparation_failed' }
          if (outcome === 'storage-exhausted')
            return { ok: false, errorFallback: 'storage_exhausted' }
          return { ok: true }
        },
        macRestartReadiness: () =>
          outcome === 'probe-unavailable' ? 'probe-unavailable' : ready ? 'ready' : 'invalid',
        macHandoffCommitted: () => false,
        macPreparationReady: (meta: LatestVersionMeta) => {
          assert.equal(meta, release)
          return ready
        },
        macPreparationRecoveryPending: () =>
          outcome.startsWith('live-') ||
          (request !== undefined && outcome === 'private-copy-changed'),
      },
    })
    const pending = worker({
      candidate: release,
      generation: 1,
      origin: manual ? 'manual' : 'background',
      verifySource: outcome.startsWith('verification-'),
      isCurrent: () => current,
      signal: new AbortController().signal,
    })
    if (outcome === 'verification-offline') {
      assert.equal(await pending, false)
      assert.equal(staged, 0)
      assert.equal(request, undefined)
      assert.equal(snapshots.at(-1)?.errorOrigin, 'preparation')
      assert.equal(snapshots.at(-1)?.errorFallback, 'preparation_failed')
      assert.match(snapshots.at(-1)?.error ?? '', /temporarily offline/)
      return
    }
    if (outcome === 'verification-terminal') {
      assert.equal(await pending, false)
      assert.equal(staged, 0)
      assert.equal(request, undefined)
      assert.equal(snapshots.at(-1)?.errorFallback, 'activation_recovery_required')
      return
    }
    if (outcome === 'candidate-rejected') {
      assert.equal(await pending, false)
      assert.deepEqual(
        events.map(({ event }) => event),
        ['start', 'origin', 'finish']
      )
      assert.equal(events[2].updateId, events[0].updateId)
      assert.equal(events[2].result, 'activation_candidate_changed')
      assert.equal(rechecks, 1)
      assert.equal(staged, 0)
      return
    }
    if (outcome === 'verification-unreadable') {
      assert.equal(await pending, false)
      assert.equal(snapshots.at(-1)?.errorFallback, 'preparation_probe_unavailable')
      assert.equal(request, undefined)
      assert.equal(staged, 0)
      return
    }
    if (
      outcome.endsWith('-blocked') ||
      outcome.endsWith('-active') ||
      outcome.endsWith('-conflict')
    ) {
      assert.equal(await pending, false)
      assert.equal(staged, 0)
      assert.equal(request, undefined)
      assert.equal(
        snapshots.at(-1)?.errorFallback,
        outcome.endsWith('-active')
          ? 'activation_pending'
          : outcome.endsWith('-conflict')
            ? 'preparation_repair_required'
            : 'activation_recovery_required'
      )
      return
    }
    await started
    assert.deepEqual(request, { id: release.id, allowInteraction: manual })
    assert.ok(snapshots.every((snapshot) => snapshot.phase !== 'ready'))
    current = outcome !== 'candidate-replaced'
    ready = outcome !== 'missing-receipt' && outcome !== 'storage-exhausted'
    finishNative()
    const expectedReady =
      outcome === 'ready' || outcome === 'manual-ready' || outcome === 'verification-resumed'
    assert.equal(await pending, expectedReady)
    const phases = snapshots.map((snapshot) => snapshot.phase)
    assert.equal(phases.includes('ready'), expectedReady)
    assert.equal(
      phases.includes('failed'),
      outcome === 'missing-receipt' ||
        outcome === 'storage-exhausted' ||
        outcome === 'verification-interrupted' ||
        outcome === 'probe-unavailable' ||
        outcome === 'private-copy-changed'
    )
    if (outcome === 'verification-interrupted') {
      assert.equal(snapshots.at(-1)?.errorFallback, 'preparation_failed')
      assert.equal(snapshots.at(-1)?.candidate, release)
    }
    if (outcome === 'probe-unavailable') {
      assert.equal(snapshots.at(-1)?.candidate, release)
      assert.equal(snapshots.at(-1)?.errorFallback, 'preparation_probe_unavailable')
    }
    if (outcome === 'private-copy-changed') {
      assert.equal(snapshots.at(-1)?.errorOrigin, 'preparation')
      assert.equal(snapshots.at(-1)?.errorFallback, 'preparation_restart_required')
    }
    if (outcome === 'storage-exhausted') {
      assert.equal(snapshots.at(-1)?.errorOrigin, 'preparation')
      assert.equal(snapshots.at(-1)?.errorFallback, 'storage_exhausted')
    }
  })
}

for (const outcome of [
  'promoted',
  'promoted-origin-unavailable',
  'promoted-origin-unavailable-and-revoked',
  'promoted-probe-unavailable',
  'promoted-ineligible',
  'retained-probe-unavailable',
  'successor-rejected-probe-unavailable',
  'restored-view',
  'reauthorized-owner',
  'new-policy-promoted',
  'new-policy-failed',
  'previously-ready-before-new-policy',
  'policy-changed-during-promotion',
  'policy-changed-during-failure',
  'stale-restart-while-successor-prepares',
  'policy-changed-at-restart-claim',
  'only-successor-revalidated-before-promotion',
  'replaced-rejected-owner',
  'replaced-rejected-format',
  'readmitted-outside-policy',
  'failed',
  'exception',
  'receipt-lost',
  'archive-limit',
  'restart-active',
] as const) {
  test(`macOS prepares a successor while the active release remains restartable: ${outcome}`, async (t) => {
    const first = candidate('202610131000'),
      next =
        outcome === 'replaced-rejected-format'
          ? { ...first, artifact_kind: 'macos-zip' as const, sha512: 'b'.repeat(128) }
          : candidate('202610131001')
    let active = first
    let receiptLost = false
    let probeUnavailable = false
    let scheduled = 0
    let revoked = false
    let rechecked: LatestVersionMeta | undefined
    let successorReadinessChecks = 0
    const unreadableOrigin =
      outcome === 'promoted-origin-unavailable' ||
      outcome === 'promoted-origin-unavailable-and-revoked'
    const replacesRejected =
      outcome === 'replaced-rejected-owner' || outcome === 'replaced-rejected-format'
    const ineligibleOwner = replacesRejected || outcome === 'readmitted-outside-policy'
    const eligible = (meta: LatestVersionMeta) =>
      !(ineligibleOwner && samePreviewArtifact(meta, first)) &&
      !(revoked && samePreviewArtifact(meta, next))
    const previouslyReady = outcome === 'previously-ready-before-new-policy'
    const newPolicy =
      outcome === 'new-policy-promoted' || outcome === 'new-policy-failed' || previouslyReady
    const peerChangesDuringPreparation =
      outcome === 'policy-changed-during-promotion' || outcome === 'policy-changed-during-failure'
    const recovering = ineligibleOwner || newPolicy || outcome === 'reauthorized-owner'
    let revision = 1
    const validated = new Set<string>([first.id])
    const changePolicy = () => {
      revision++
      validated.clear()
    }
    if (newPolicy || outcome === 'reauthorized-owner') changePolicy()
    const chosen = outcome === 'reauthorized-owner' ? first : next
    let snapshot: UpdateSnapshot =
      recovering && !previouslyReady
        ? {
            phase: 'failed',
            currentVersion: '0.2.0',
            errorOrigin: 'check',
            errorFallback: 'activation_candidate_changed',
          }
        : outcome === 'restored-view'
          ? { phase: 'available', currentVersion: '0.2.0', candidate: next }
          : { phase: 'ready', currentVersion: '0.2.0', candidate: first }
    if (unreadableOrigin) snapshot.readyOrigin = { id: 'earlier', sha512: 'c'.repeat(128) }
    const publications: string[] = []
    const readyPublications: string[] = []
    const events: { event: string; result?: string; diagnostic?: { message: string } }[] = []
    let began!: () => void, finish!: () => void
    const started = new Promise<void>((resolve) => {
      began = resolve
    })
    const waiting = new Promise<void>((resolve) => {
      finish = resolve
    })
    let promotionAllowed: (() => boolean) | undefined
    let nativeSignal: AbortSignal | undefined
    const context = {
      decideUpdateRecovery,
      macRestartFailure,
      samePreviewArtifact,
      updateHandoffBlocked,
      retryableSquirrelObservation,
      MACOS_PLATFORM: 'darwin',
      WINDOWS_PLATFORM: 'win32',
      process: { platform: 'darwin' },
      redactDiagnosticError,
      app: { getVersion: () => snapshot.currentVersion },
      pushLog: () => {},
      currentUpdateSnapshot: () => snapshot,
      publishUpdateSnapshot: (value: UpdateSnapshot, hidden?: string) => {
        snapshot = value
        publications.push(hidden ?? value.candidate!.id)
        if (value.phase === 'ready') readyPublications.push(value.candidate!.id)
      },
      publishUpdateProgress: () => assert.fail('background progress replaced the restart action'),
      requireDesktopWorkbench: () => {},
      runBackgroundUpdateCheck: () => {},
      armBackgroundUpdateCheck: () => scheduled++,
      queueMicrotask,
      recoverUpdateConflict: (owner: LatestVersionMeta) => {
        rechecked = owner
      },
      macShutdownReady: false,
      retainedUpdateReady: () => ({ meta: active }),
      updatePreparation: { adopt: (owner: LatestVersionMeta) => queue.adopt(owner) },
      updateInstallAbort: null,
      appQuitting: false,
      updateRestartRequested: false,
      updateInstallationInProgress: false,
      macMaintenanceUncertain: false,
      previewPolicyChanging: false,
      updater: {
        ActivationCandidateChanged,
        logUpdateEvent: (_log: unknown, event: (typeof events)[number]) => events.push(event),
        resolveDesktopConfig: () => ({ buildNumber: '202610120900' }),
        validatePreviewCandidate: async (meta: LatestVersionMeta) => {
          validated.add(meta.id)
        },
        macHandoffReady: () => true,
        macHandoffCommitted: () => true,
        isUpdateRejected: (release: LatestVersionMeta) =>
          replacesRejected && samePreviewArtifact(release, first),
        updateCandidateEligible: (meta: LatestVersionMeta) => {
          if (unreadableOrigin && active === next && meta === first)
            throw Object.assign(new Error('Rejection record replaced during observation'), {
              code: 'ERR_RECORD_CHANGED',
            })
          return eligible(meta)
        },
        previewCandidateValidated: (meta: LatestVersionMeta) =>
          validated.has(meta.id) && eligible(meta),
        previewPolicyRevision: () => revision,
        observeRetainedMacPreparation: () => (receiptLost ? null : { meta: active }),
        macPreparationReady: (release: LatestVersionMeta) =>
          !receiptLost && samePreviewArtifact(release, active) && eligible(release),
        macRestartReadiness: (release: LatestVersionMeta) => {
          if (release === next) successorReadinessChecks++
          if (receiptLost || !samePreviewArtifact(release, active)) return 'invalid'
          if (probeUnavailable) return 'probe-unavailable'
          return eligible(release) ? 'ready' : 'ineligible'
        },
        prepareMacSuccessor: async (
          candidate: LatestVersionMeta,
          progress: (value: { phase: string }) => void,
          _log: unknown,
          signal: AbortSignal,
          canPromote: () => boolean,
          manual: boolean
        ) => {
          assert.equal(candidate, next)
          assert.equal(manual, outcome !== 'promoted')
          nativeSignal = signal
          promotionAllowed = canPromote
          progress({ phase: 'downloading' })
          began()
          await waiting
          if (peerChangesDuringPreparation) changePolicy()
          if (outcome === 'only-successor-revalidated-before-promotion') {
            changePolicy()
            validated.add(next.id)
          }
          if (outcome === 'exception')
            throw new Error('Transfer failed for https://updates.test/private')
          if (outcome === 'receipt-lost') {
            receiptLost = true
            throw new Error('Active native receipt lost')
          }
          if (outcome === 'successor-rejected-probe-unavailable') {
            probeUnavailable = true
            return { ok: false, errorFallback: 'activation_candidate_changed' }
          }
          probeUnavailable =
            outcome === 'retained-probe-unavailable' || outcome === 'promoted-probe-unavailable'
          if (
            outcome === 'retained-probe-unavailable' ||
            outcome === 'failed' ||
            outcome === 'new-policy-failed' ||
            outcome === 'policy-changed-during-failure' ||
            !canPromote()
          )
            return { ok: false }
          if (outcome === 'archive-limit')
            return { ok: false, errorFallback: 'install_archive_limit' }
          active = next
          revoked =
            outcome === 'promoted-ineligible' ||
            outcome === 'promoted-origin-unavailable-and-revoked'
          return { ok: true, mode: 'auto' }
        },
      },
    }
    const worker = runInNewContext(preparationWorker, context)
    const queue = new UpdatePreparation(worker, undefined, {
      ...backgroundPreparationPolicy('darwin')!,
      coalesceMs: 0,
    })
    if (!recovering) queue.adopt(first)
    queue.observe(chosen)
    assert.ok(outcome === 'promoted' ? queue.background(true) : queue.request(chosen))
    if (outcome === 'reauthorized-owner') {
      await queue.settled()
      assert.equal(nativeSignal, undefined)
      assert.equal(snapshot.phase, 'ready')
      assert.equal(snapshot.candidate?.id, first.id)
      assert.deepEqual(publications, [first.id])
      return
    }
    await started
    if (previouslyReady) {
      assert.equal(snapshot.phase, 'available')
      assert.equal(snapshot.candidate, next)
    } else {
      assert.equal(snapshot.phase, ineligibleOwner || newPolicy ? 'failed' : 'ready')
      assert.equal(snapshot.candidate?.id, ineligibleOwner || newPolicy ? undefined : first.id)
    }
    if (newPolicy) assert.deepEqual([...validated], [next.id])
    assert.equal(promotionAllowed!(), true)
    const staleRestart =
      outcome === 'stale-restart-while-successor-prepares' ||
      outcome === 'policy-changed-at-restart-claim'
    if (staleRestart) {
      if (outcome === 'stale-restart-while-successor-prepares') changePolicy()
      const claim = t.mock.method(
        queue,
        'claim',
        (_owner: LatestVersionMeta, liveReceipt: () => boolean) => {
          changePolicy()
          assert.equal(liveReceipt(), false)
          return false
        }
      )
      let install!: (
        _event: unknown,
        id: string,
        follow: boolean,
        digest: string
      ) => Promise<{ ok: boolean }>
      runInNewContext(code, {
        ...context,
        sameUpdateArtifactIdentity,
        updatePreparation: queue,
        ipcMain: {
          handle: (_name: string, handler: typeof install) => {
            install = handler
          },
        },
      })
      assert.equal((await install(null, first.id, false, first.sha512)).ok, false)
      assert.equal(claim.mock.callCount(), outcome === 'policy-changed-at-restart-claim' ? 1 : 0)
      assert.equal(nativeSignal!.aborted, false)
      assert.notEqual(snapshot.phase, 'ready')
      assert.equal(promotionAllowed!(), true)
      validated.add(next.id)
    }
    if (outcome === 'restart-active') {
      assert.equal(
        queue.claim(next, () => false),
        false
      )
      assert.equal(
        queue.claim(first, () => active.id === first.id),
        true
      )
      assert.equal(nativeSignal!.aborted, true)
      assert.equal(promotionAllowed!(), false)
    }
    finish()
    await queue.settled()
    if (staleRestart || outcome === 'only-successor-revalidated-before-promotion') {
      assert.deepEqual(readyPublications, [next.id])
      assert.equal(snapshot.readyOrigin, undefined)
      return
    }
    if (newPolicy || peerChangesDuringPreparation) {
      if (outcome === 'new-policy-promoted' || previouslyReady) {
        assert.deepEqual(readyPublications, [next.id])
        assert.equal(snapshot.readyOrigin, undefined)
        assert.equal(active, next)
      } else if (outcome === 'policy-changed-during-promotion') {
        assert.deepEqual(readyPublications, [])
        assert.equal(rechecked, next)
      } else {
        assert.deepEqual(readyPublications, [])
        assert.equal(snapshot.phase, 'failed')
        assert.equal(snapshot.candidate, next)
        assert.equal(active, first)
        await queue.reset()
        assert.ok(queue.request(first))
        await queue.settled()
        assert.deepEqual(readyPublications, [first.id])
        assert.equal(snapshot.candidate, first)
      }
      return
    }
    if (outcome === 'promoted-origin-unavailable') {
      assert.equal(snapshot.phase, 'ready')
      assert.equal(snapshot.candidate, next)
      assert.ok(successorReadinessChecks > 0)
      assert.equal(snapshot.readyOrigin, undefined)
      assert.equal(
        queue.claim(first, () => active === first),
        false
      )
      assert.equal(
        queue.claim(next, () => active === next),
        true
      )
      return
    }
    if (outcome === 'successor-rejected-probe-unavailable') {
      assert.equal(rechecked, first)
      assert.equal(active, first)
      assert.deepEqual(publications, [])
      return
    }
    if (revoked) {
      assert.equal(rechecked, next)
      assert.equal(active, next)
      assert.deepEqual(publications, [])
      return
    }
    if (probeUnavailable) {
      const owner = outcome === 'promoted-probe-unavailable' ? next : first
      assert.equal(active, owner)
      assert.equal(snapshot.phase, 'failed')
      assert.equal(snapshot.candidate, owner)
      assert.equal(snapshot.readyOrigin, undefined)
      assert.equal(snapshot.errorFallback, 'preparation_probe_unavailable')
      assert.equal(scheduled, 1)
      probeUnavailable = false
      await runInNewContext('checkMacRestartReadiness', context)(snapshot.candidate)
      assert.equal(snapshot.phase, 'ready')
      assert.equal(snapshot.candidate, owner)
      assert.equal(snapshot.readyOrigin, undefined)
      assert.deepEqual(publications, [owner.id, owner.id])
      assert.ok(queue.claim(owner, () => samePreviewArtifact(owner, active)))
      return
    }
    if (outcome === 'exception') {
      const failure = events.find((event) => event.event === 'finish' && event.result === 'failed')
      assert.equal(failure?.diagnostic?.message, 'Transfer failed for <URL>')
      assert.doesNotMatch(JSON.stringify(failure), /updates\.test\/private/)
    }
    if (receiptLost) {
      assert.equal(snapshot.phase, 'failed')
      assert.equal(snapshot.errorFallback, 'activation_recovery_required')
      assert.equal(
        queue.claim(first, () => false),
        false
      )
      return
    }
    const expected =
      outcome === 'promoted' || outcome === 'restored-view' || ineligibleOwner ? next : first
    assert.equal(active.id, expected.id)
    assert.equal(snapshot.phase, 'ready')
    assert.equal(snapshot.candidate?.id, expected.id)
    assert.equal(
      snapshot.readyOrigin?.id,
      expected === next && !ineligibleOwner ? first.id : undefined
    )
    assert.equal(
      snapshot.readyOrigin?.sha512,
      expected === next && !ineligibleOwner ? first.sha512 : undefined
    )
    assert.deepEqual(
      publications,
      outcome === 'restored-view'
        ? [first.id, next.id]
        : [
              'promoted',
              'replaced-rejected-owner',
              'replaced-rejected-format',
              'readmitted-outside-policy',
              'archive-limit',
            ].includes(outcome)
          ? [next.id]
          : []
    )
    if (outcome === 'promoted')
      assert.equal(
        queue.claim(first, () => active.id === first.id),
        false
      )
    if (outcome !== 'restart-active')
      assert.equal(
        queue.claim(expected, () => active.id === expected.id),
        true
      )
    assert.equal(queue.offer(next), false)
  })
}

for (const windows of [false, true]) {
  for (const rejected of [false, true]) {
    test(`${windows ? 'Velopack' : 'Squirrel'} pins restart across publication and ${rejected ? 'rejection' : 'handoff'}`, async () => {
      const first = candidate('202610131000'),
        newer = candidate('202610131001')
      let snapshot: UpdateSnapshot = { phase: 'ready', currentVersion: '0.2.0', candidate: first }
      let nativeReady = windows
      const prepared: string[] = []
      let finishDisposal!: () => void
      const disposal = new Promise<void>((resolve) => {
        finishDisposal = resolve
      })
      let began!: () => void
      const successorStarted = new Promise<void>((resolve) => {
        began = resolve
      })
      const preparation = new UpdatePreparation(async ({ candidate, signal, isCurrent }) => {
        prepared.push(candidate.id)
        if (candidate.id === newer.id) {
          began()
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true })
          )
          if (rejected) await disposal
          assert.equal(isCurrent(), false)
        }
        return true
      })
      preparation.offer(first)
      await preparation.settled()
      let finish!: () => void
      const waiting = new Promise<void>((resolve) => {
        finish = resolve
      })
      let install!: (
        _event: unknown,
        expectedId: string,
        followNativePromotion?: boolean,
        digest?: string
      ) => Promise<{ ok: boolean }>
      let checks = 0,
        exits = 0
      const window = { webContents: { session: { cookies: { flushStore: async () => {} } } } }
      const context = {
        macShutdownReady: false,
        macRestartFailure,
        previewPolicyChanging: false,
        updateChecks: { isCurrent: () => true },
        sameUpdateArtifactIdentity,
        samePreviewArtifact,
        updateHandoffBlocked,
        updateDebugArguments: () => [],
        preparationPolicy: undefined,
        latestUpdateCandidate: null,
        loadRendererPreferences: () => ({ autoDownloadUpdates: true }),
        installationFailure,
        AbortController,
        fetch,
        process: { platform: windows ? 'win32' : 'darwin' },
        WINDOWS_PLATFORM: 'win32',
        MACOS_PLATFORM: 'darwin',
        ipcMain: {
          handle: (_: string, handler: typeof install) => {
            install = handler
          },
        },
        currentUpdateSnapshot: () => snapshot,
        publishUpdateSnapshot: (next: UpdateSnapshot) => {
          snapshot = next
          return next
        },
        publishUpdateProgress: () => {},
        requireDesktopWorkbench: () => {},
        preferenceQuiescence: new PreferenceQuiescence(() => {}),
        refreshInflight: null,
        aliveMainWindow: () => window,
        desktopWorkbenchReady: () => true,
        updatePreparation: preparation,
        updateInstallAbort: null,
        macInstallCommit: null,
        updateRestartRequested: false,
        updateInstallationInProgress: false,
        macMaintenanceUncertain: false,
        setUpdateInstallationInProgress: (active: boolean) => {
          context.updateInstallationInProgress = active
        },
        windowsPrepared: {
          candidate: first,
          update: {
            lock: async (args: string[]) => {
              assert.deepEqual(Array.from(args), ['--user-data-dir=C:/profile'])
            },
            verify: async () => {},
            apply: async (authorize: HandoffAuthorization, admit: HandoffAdmission) =>
              commitWithActivation(authorize, (guard) => admit(guard)),
            close: async () => {},
          },
        },
        windowsUpdateMaintenanceActive: false,
        backendManaged: true,
        assertWindowsInstallationIdle: () => {},
        desktopStorage: () => ({ userData: 'C:/profile' }),
        clearBackendRestart: () => {},
        drainManagedBackend: async () => ({}),
        requireCleanBackendStop: () => {},
        startManagedBackend: async () => true,
        sendToMainWindow: () => {},
        apiBase: 'http://localhost',
        BackendMaintenanceRejected,
        WindowsHandoffCancelled,
        WindowsHandoffExitUnconfirmed,
        updater: {
          recordRecoveryObservation: () => {},
          ActivationCandidateChanged,
          isCurrentPreviewResult: () => true,
          updateCandidateEligible: () => true,
          commitInstallableCandidate: (_value: LatestVersionMeta, commit: () => void) => commit(),
          NO_STAGED_UPDATE: 'no staged update',
          macHandoffCommitted: () => false,
          macHandoffReady: () => nativeReady,
          macPreparationReady: () => nativeReady,
          macRestartReadiness: () => (nativeReady ? 'ready' : 'invalid'),
          previewCandidateValidated: () => true,
          previewPolicyRevision: () => 1,
          checkForUpdate: async () => {
            checks++
            return { has_update: true, latest: newer }
          },
          authorizeActivation: async (selected: LatestVersionMeta) => {
            assert.equal(selected.id, first.id)
            await waiting
            if (rejected) throw new Error('candidate withdrawn')
            return () => {}
          },
          logUpdateEvent: () => {},
          readReadyState: () => ({}),
          installStagedUpdate: async (
            _progress: unknown,
            _log: unknown,
            _signal: AbortSignal,
            authorize: (selected: LatestVersionMeta) => Promise<() => void>
          ) => {
            const guard = await authorize(first)
            guard()
            return rejected
              ? { ok: false, errorFallback: 'activation_unavailable' }
              : { ok: true, mode: 'manual' }
          },
        },
        desktopHandoff: { isBusy: () => false },
        backend: windows ? null : { stopping: false, proc: { exitCode: null, signalCode: null } },
        backendUpdateControl: () => ({
          prepareUpdate: async () => 'generation',
          resume: async () => {},
        }),
        observeBackendControl: () => ({}),
        resolveProductConfig: () => ({ updateBaseUrl: 'https://updates.example' }),
        pushLog: () => {},
        redactDiagnosticError,
        retryUpdate,
        updateInstallFailure: () => ({ errorOrigin: 'install' }),
        app: {
          getVersion: () => '0.2.0',
          quit: () => {
            exits++
          },
        },
        appQuitting: false,
        isNewerRelease: () => true,
        newer,
      }
      runInNewContext(code, context)
      if (!windows) {
        const blocked = install(null, first.id, false, first.sha512)
        assert.equal(
          context.updateInstallAbort,
          null,
          'archive readiness alone cannot start restart'
        )
        assert.equal((await blocked).ok, false)
        nativeReady = true
        snapshot = { phase: 'ready', currentVersion: '0.2.0', candidate: first }
        preparation.offer(newer)
        await successorStarted
      }
      // These are distinct confirmations: a pinned Windows/old-client request
      // cannot follow a promotion. A macOS latest-ready confirmation from this
      // uninterrupted native chain can, even if the IPC was sent before promotion.
      const origin = 'previously-ready'
      snapshot = { ...snapshot, readyOrigin: { id: origin, sha512: first.sha512 } }
      assert.equal((await install(null, origin)).ok, false)
      assert.equal((await install(null, 'unrelated', true)).ok, false)
      if (windows) assert.equal((await install(null, origin, true)).ok, false)
      assert.equal((await install(null, first.id, false, 'different-digest')).ok, false)
      const pending = install(null, windows ? first.id : origin, !windows, first.sha512)
      assert.equal(checks, 0, 'restart must not reselect the latest release')
      runInNewContext('publishUpdateCheckResult({ has_update: true, latest: newer })', context)
      assert.equal(preparation.offer(newer), false)
      assert.equal(snapshot.candidate?.id, first.id)
      if (!windows && rejected) nativeReady = false
      finish()
      const result = await pending
      assert.equal(result.ok, !rejected)
      assert.equal(checks, 0)
      if (!windows && rejected) {
        assert.equal(preparation.running, true)
        assert.equal(snapshot.phase, 'failed')
        assert.equal(snapshot.errorOrigin, 'install')
      }
      finishDisposal()
      await preparation.settled()
      assert.deepEqual(prepared, windows ? [first.id] : [first.id, newer.id])
      assert.equal(preparation.candidate?.id, first.id)
      assert.equal(snapshot.candidate?.id, first.id)
      assert.equal(exits, windows && !rejected ? 1 : 0)
    })
  }
}

const windowsHandoff = ts.transpileModule(
  declarations
    .filter(
      (text) =>
        text.startsWith('async function installWindowsPreparedUpdate') ||
        text.startsWith('let updateConflictRecovery') ||
        text.startsWith('function recoverUpdateConflict') ||
        text.startsWith('async function reconcileUpdateConflict') ||
        text.startsWith('async function recoverWindowsInstallationBackend')
    )
    .join('\n'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }
).outputText

for (const failure of [
  'none',
  'preferences',
  'cookie-flush',
  'cancel-preferences',
  'signature',
  'occupied',
  'occupancy-unknown',
  'occupied-after-drain',
  'occupancy-unknown-after-drain',
  'occupied-at-commit',
  'refused',
  ...PREFLIGHT_FAILURES,
  'lost-prepare-update',
  'authorization',
  'candidate-conflict',
  'conflict-superseded',
  'guard-policy-changed',
  'conflict-recovery',
  'conflict-revocation',
  'drain',
  'storage-drain',
  'apply',
  'helper-close-failed',
  'lock-exit-unconfirmed',
  'uac-cancelled',
  'grant-expired',
  'cancel-authorizing',
  'backend-raced',
  'recovery',
  'window-services',
  'stale-recovery',
] as const) {
  test(`Windows handoff preserves exit barrier and same-version recovery: ${failure}`, async () => {
    const events: string[] = []
    const startupState = new StartupState(() => {})
    const window = {
      webContents: {
        session: {
          cookies: {
            flushStore: async () => {
              events.push('cookie-flush')
              if (failure === 'cookie-flush') throw new Error('Cookie flush failed')
            },
          },
        },
      },
    }
    const selected = candidate('202610131000')
    let snapshot: UpdateSnapshot = { phase: 'ready', currentVersion: '0.2.0', candidate: selected }
    const owned = { stopping: false, port: 1234 }
    let verifies = 0
    let occupancyChecks = 0
    const preferenceQuiescence = new PreferenceQuiescence((request) => {
      if (request === null) {
        events.push('preferences-resume')
        return
      }
      if (request.mode === 'shutdown') {
        events.push('preferences-block-interaction')
        return
      }
      const { requestId } = request
      events.push('preferences-freeze')
      // A late renderer write must finish while its backend is still available.
      void (async () => {
        await new Promise<void>((resolve) => setImmediate(resolve))
        if (failure === 'preferences') {
          preferenceQuiescence.accept({ requestId, ok: false })
          return
        }
        await preferenceQuiescence.save(undefined, async () => {
          assert.equal(context.backend, owned)
          assert.equal(owned.stopping, false)
          events.push('preferences-saved')
        })
        if (failure === 'cancel-preferences') context.updateInstallAbort?.abort()
        preferenceQuiescence.accept({
          requestId,
          ok: true,
          writerId: 'renderer',
          acknowledgedRevision: 0,
        })
      })()
    })
    preferenceQuiescence.register()
    const context = {
      decideUpdateRecovery,
      preferenceQuiescence,
      refreshInflight: null,
      updateChecks: { invalidate: () => events.push('invalidate-check') },
      latestUpdateCandidate: selected,
      lastPreparationDeferral: null,
      nextPreparationRetryAt: 0,
      runBackgroundUpdateCheck: () => events.push('fresh-check'),
      updateDebugArguments: () => [],
      process: { argv: [], env: {} },
      installationFailure,
      redactDiagnosticError,
      retryUpdate,
      AbortController,
      BackendMaintenanceRejected,
      WindowsHandoffCancelled,
      WindowsHandoffExitUnconfirmed,
      windowsPrepared: {
        candidate: selected,
        update: {
          lock: async (args: string[]) => {
            events.push('lock')
            if (failure === 'lock-exit-unconfirmed') throw new WindowsHandoffExitUnconfirmed()
            assert.deepEqual(Array.from(args), ['--user-data-dir=C:/frozen-profile'])
          },
          verify: async () => {
            events.push(`verify${++verifies}`)
            if (failure === 'signature') throw new Error('invalid signature')
          },
          apply: async (authorize: HandoffAuthorization, admit: HandoffAdmission) => {
            events.push('apply')
            if (
              [
                'apply',
                'helper-close-failed',
                'recovery',
                'window-services',
                'stale-recovery',
              ].includes(failure)
            )
              throw new Error('apply failed')
            await Promise.resolve()
            if (failure === 'uac-cancelled') throw new WindowsHandoffCancelled()
            events.push('uac-authorized')
            await commitWithActivation(authorize, (guard) => admit(guard))
          },
          close: async () => {
            events.push('close')
            if (failure === 'helper-close-failed') throw new Error('helper exit unconfirmed')
          },
        },
      },
      backend: owned as typeof owned | null,
      backendManaged: true,
      updateInstallAbort: null as AbortController | null,
      windowsUpdateMaintenanceActive: false,
      updateRestartRequested: false,
      appQuitting: false,
      currentUpdateSnapshot: () => snapshot,
      publishUpdateSnapshot: (next: UpdateSnapshot) => {
        snapshot = next
        return next
      },
      desktopHandoff: { isBusy: () => false },
      desktopStorage: () => ({ userData: 'C:/frozen-profile' }),
      assertWindowsInstallationIdle: () => {
        events.push('idle')
        occupancyChecks++
        const blocked =
          (occupancyChecks === 1 && ['occupied', 'occupancy-unknown'].includes(failure)) ||
          (occupancyChecks === 2 &&
            ['occupied-after-drain', 'occupancy-unknown-after-drain'].includes(failure)) ||
          (occupancyChecks === 3 && failure === 'occupied-at-commit')
        if (blocked)
          throw Object.assign(new Error('private diagnostic'), {
            code: failure.startsWith('occupied')
              ? 'ERR_UPDATE_INSTALLATION_IN_USE'
              : 'ERR_UPDATE_INSTALLATION_QUERY',
          })
      },
      backendUpdateControl: () => ({
        quiesce: async () => {
          assert.fail('explicit updates must not quiesce runtime attachments')
        },
        prepareUpdate: async () => {
          events.push('prepare-update')
          if (failure === 'refused') throw new BackendMaintenanceRejected('busy')
          if (failure === 'update_storage_full' || failure === 'update_import_store_unavailable')
            throw new BackendMaintenanceRejected('private diagnostic', failure)
          if (failure === 'lost-prepare-update') throw new Error('response lost')
          return 'owned-generation'
        },
        resume: async (generation: string) => {
          assert.equal(generation, 'owned-generation')
          events.push('resume')
          if (failure === 'conflict-recovery') throw new Error('resume failed')
        },
      }),
      clearBackendRestart: () => {},
      updater: {
        ActivationCandidateChanged,
        macHandoffCommitted: () => false,
        discardRejectedUpdate: (value: LatestVersionMeta) => {
          assert.equal(value, selected)
          events.push('revoke')
          if (failure === 'conflict-revocation') throw new Error('disk unavailable')
        },
        commitInstallableCandidate: (value: LatestVersionMeta, commit: () => void) => {
          assert.equal(value, selected)
          commit()
        },
        authorizeActivation: async (value: LatestVersionMeta) => {
          assert.equal(value, selected)
          events.push('authorize')
          assert.ok(events.includes('verify2'))
          assert.ok(events.includes('uac-authorized'))
          if (failure === 'cancel-authorizing')
            (context.updateInstallAbort as AbortController | null)?.abort()
          if (failure === 'backend-raced') context.backend = { stopping: false, port: 1234 }
          if (failure === 'conflict-superseded')
            throw new ActivationCandidateChanged('old policy refused', {
              isCurrent: () => !events.includes('close'),
            })
          if (failure.startsWith('conflict-') || failure === 'candidate-conflict')
            throw new ActivationCandidateChanged('changed')
          if (failure === 'authorization') throw new Error('withdrawn')
          return () => {
            events.push('grant-check')
            if (failure === 'guard-policy-changed') throw new ActivationPolicyChanged()
            if (failure === 'grant-expired' && events.includes('uac-authorized'))
              throw new ActivationExpired()
          }
        },
      },
      setUpdateInstallationInProgress: () => {},
      drainManagedBackend: async () => {
        events.push('drain')
        owned.stopping = true
        if (failure === 'storage-drain')
          throw new Error('storage cleanup failed after process exit')
        context.backend = null
        return { clean: failure !== 'drain' }
      },
      requireCleanBackendStop: (result: { clean: boolean }) => {
        if (!result.clean) throw new Error('runtime required forced termination')
      },
      stopBackend: async () => {
        events.push('join-family')
      },
      startManagedBackend: async (port: number) => {
        assert.equal(port, owned.port)
        events.push('restart-runtime')
        startupState.begin()
        return !['recovery', 'conflict-recovery'].includes(failure)
      },
      startupState,
      aliveMainWindow: () => window,
      currentStartup: () => failure !== 'stale-recovery',
      initializeWindowServices: async () => {
        events.push('window-services')
        if (failure === 'window-services') throw new Error('window services failed')
      },
      rendererBase: 'http://127.0.0.1:1235',
      ROOT_ROUTE: '/',
      browserStorageWindowGeneration: 1,
      finalizeStartup: () => events.push('ready'),
      sendToMainWindow: () => events.push('obsolete-notification'),
      apiBase: 'http://127.0.0.1:1234',
      updatePreparation: {
        release: () => events.push('release'),
        reset: async () => {
          events.push('reset')
        },
      },
      pushLog: () => {},
      app: { getVersion: () => '0.2.0', quit: () => events.push('quit') },
    }
    if (failure === 'conflict-superseded' || failure === 'guard-policy-changed') {
      const disk = runInNewContext(
        updaterFunctions([
          'discardRejectedUpdate',
          'persistRejectedUpdate',
          'publishUnrecordedRejections',
        ]) + '\ndiscardRejectedUpdate',
        {
          exports: {},
          retryUpdate,
          rejectedUpdatePath: () => 'rejected.json',
          unpublishedRejections: new rejections.UnpublishedRejections(),
          withRejectedRecordLock: (_path: string, inspect: () => void) => {
            assert.equal(failure, 'conflict-superseded')
            events.push('policy-recheck')
            inspect()
          },
          writeRejectedUpdates: () => assert.fail('superseded refusal must not be written'),
          logUpdateEvent: () => assert.fail('superseded refusal must not report revocation'),
        }
      )
      context.updater.discardRejectedUpdate = disk
    }
    runInNewContext(windowsHandoff, context)
    const result = await runInNewContext('installWindowsPreparedUpdate()', context)
    assert.equal(result.ok, failure === 'none')
    assert.equal(events.includes('quit'), failure === 'none')
    assert.equal(events.includes('resume'), false)
    if (events.includes('prepare-update')) {
      assert.ok(events.includes('preferences-saved'))
      assert.ok(events.indexOf('preferences-saved') < events.indexOf('prepare-update'))
      assert.ok(events.includes('cookie-flush'))
      assert.ok(events.indexOf('cookie-flush') < events.indexOf('prepare-update'))
    }
    if (failure === 'cookie-flush') {
      assert.equal(events.includes('apply'), false)
      assert.equal(events.includes('drain'), false)
      assert.equal(context.backend, owned)
    }
    if (['preferences', 'cancel-preferences'].includes(failure)) {
      assert.equal(events.includes('prepare-update'), false)
      assert.equal(events.includes('drain'), false)
      assert.equal(context.backend, owned)
      if (failure === 'preferences') assert.equal(result.errorFallback, 'install_failed')
      else assert.equal(result.cancelled, true)
    }
    assert.equal(
      events.includes('restart-runtime'),
      [
        'authorization',
        'candidate-conflict',
        'conflict-superseded',
        'guard-policy-changed',
        'conflict-recovery',
        'conflict-revocation',
        'lost-prepare-update',
        'drain',
        'storage-drain',
        'apply',
        'recovery',
        'window-services',
        'stale-recovery',
        'uac-cancelled',
        'grant-expired',
        'cancel-authorizing',
        'backend-raced',
        'occupied-after-drain',
        'occupancy-unknown-after-drain',
        'occupied-at-commit',
      ].includes(failure)
    )
    if (
      events.includes('restart-runtime') &&
      ![
        'recovery',
        'conflict-recovery',
        'conflict-revocation',
        'window-services',
        'stale-recovery',
      ].includes(failure)
    ) {
      assert.equal(startupState.snapshot().phase, STARTUP_PHASE.ready)
      assert.equal(startupState.snapshot().apiBase, context.apiBase)
      assert.ok(events.indexOf('window-services') < events.indexOf('ready'))
      assert.equal(events.includes('obsolete-notification'), false)
    }
    assert.equal(events.includes('join-family'), failure === 'storage-drain')
    assert.equal(events.includes('close'), failure !== 'none')
    if (failure.startsWith('occupied') || failure.startsWith('occupancy-unknown')) {
      const expected = failure.startsWith('occupied')
        ? 'install_in_use'
        : 'install_occupancy_unknown'
      assert.equal(result.errorFallback, expected)
      assert.equal(snapshot.errorFallback, expected)
      assert.equal(result.error, undefined)
      assert.equal(snapshot.error, undefined)
      assert.equal(
        events.includes('prepare-update'),
        failure !== 'occupied' && failure !== 'occupancy-unknown'
      )
      assert.equal(snapshot.candidate?.id, selected.id)
    }
    if (['uac-cancelled', 'cancel-authorizing'].includes(failure))
      assert.equal(result.cancelled, true)
    if (failure === 'update_storage_full' || failure === 'update_import_store_unavailable') {
      assert.equal(result.errorFallback, failure)
      assert.equal(snapshot.errorFallback, failure)
      assert.equal(snapshot.error, undefined)
      assert.equal(snapshot.candidate?.id, selected.id)
      assert.equal(events.includes('drain'), false)
      assert.equal(events.includes('apply'), false)
      assert.equal(context.backend, owned)
    }
    if (events.includes('restart-runtime'))
      assert.ok(events.indexOf('close') < events.indexOf('restart-runtime'))
    if (failure === 'grant-expired') assert.equal(events.filter((e) => e === 'authorize').length, 2)
    if (failure === 'uac-cancelled') assert.equal(events.includes('authorize'), false)
    if (events.includes('apply')) {
      assert.ok(events.indexOf('drain') < events.indexOf('verify2'))
      assert.ok(events.indexOf('verify2') < events.indexOf('apply'))
    }
    if (failure === 'none') {
      // before-quit reuses the completed barrier after the backend has exited.
      await preferenceQuiescence.prepare()
      assert.equal(events.filter((event) => event === 'preferences-freeze').length, 1)
      await assert.rejects(
        preferenceQuiescence.save(undefined, async () => {}),
        /FROZEN/
      )
      assert.equal(context.updateRestartRequested, true)
      assert.equal(snapshot.phase, 'installing')
      assert.equal(snapshot.installStage, 'handoff')
      assert.equal(events.includes('release'), false)
    } else if (
      [
        'recovery',
        'window-services',
        'stale-recovery',
        'conflict-recovery',
        'conflict-revocation',
        'helper-close-failed',
        'lock-exit-unconfirmed',
      ].includes(failure)
    ) {
      assert.equal(snapshot.errorFallback, 'activation_recovery_required')
      if (failure === 'lock-exit-unconfirmed') {
        assert.equal(snapshot.phase, 'failed')
        assert.equal(result.errorFallback, 'activation_recovery_required')
        assert.equal(context.windowsUpdateMaintenanceActive, true)
        assert.equal(context.backend, owned)
        assert.equal(events.includes('prepare-update'), false)
      }
      assert.equal(context.backendManaged, !['recovery', 'conflict-recovery'].includes(failure))
      if (failure !== 'conflict-revocation')
        assert.notEqual(startupState.snapshot().phase, STARTUP_PHASE.ready)
      assert.equal(events.includes('release'), false)
      assert.equal(events.includes('preferences-resume'), false)
    } else if (
      ['candidate-conflict', 'conflict-superseded', 'guard-policy-changed'].includes(failure)
    ) {
      assert.equal(result.errorFallback, 'activation_candidate_changed')
      assert.equal(snapshot.phase, 'failed')
      assert.equal(snapshot.candidate, undefined)
      assert.equal(context.windowsPrepared, null)
      if (failure === 'guard-policy-changed') {
        assert.ok(events.includes('grant-check'))
        assert.equal(events.includes('policy-recheck'), false)
      } else {
        const disposition = failure === 'candidate-conflict' ? 'revoke' : 'policy-recheck'
        assert.ok(events.indexOf(disposition) > events.indexOf('close'))
        assert.ok(events.indexOf(disposition) < events.indexOf('restart-runtime'))
      }
      assert.equal(context.windowsUpdateMaintenanceActive, false)
      assert.ok(events.indexOf('close') < events.indexOf('reset'))
      assert.ok(events.indexOf('reset') < events.indexOf('fresh-check'))
      assert.equal(events.includes('apply'), true)
    } else {
      assert.equal(snapshot.phase, 'ready')
      assert.equal(events.includes('release'), true)
    }
    if (events.includes('release')) {
      assert.equal(events.includes('preferences-resume'), events.includes('preferences-freeze'))
      if (events.includes('ready'))
        assert.ok(events.indexOf('ready') < events.indexOf('preferences-resume'))
      await preferenceQuiescence.save(undefined, async () => {})
    }
  })
}

for (const failure of [
  'none',
  'preferences',
  'refused',
  ...PREFLIGHT_FAILURES,
  'lost-prepare-update',
  'candidate-conflict',
  'offline',
  'shutdown',
  'final-transport',
  'final-rejection-read',
  'final-witness-unavailable',
  'substituted-digest',
  'final-transport-lost-copy',
  'final-transport-lost-probe',
  'grant-probe-unavailable',
  'grant-ineligible',
  'grant-identity-changed',
  'grant-resume-unconfirmed',
  'grant-conflict-probe',
  'grant-conflict-identity',
  'grant-conflict-submitted',
  'grant-conflict-changed-on-resume',
  'cancelled',
  'expired',
  'resume-failed',
] as const) {
  const finalTransport = failure.startsWith('final-transport')
  const finalObservation =
    failure === 'final-rejection-read' || failure === 'final-witness-unavailable'
  const finalHandoff = finalTransport || finalObservation
  const grantChanged = failure.startsWith('grant-')
  const conflictDuringGrant = failure.startsWith('grant-conflict-')
  test(`macOS resumes maintenance without consuming handoff: ${failure}`, async (t) => {
    if (finalHandoff && process.platform !== 'darwin') return t.skip('macOS copy identity')
    const selected = candidate('202610131000')
    let snapshot: UpdateSnapshot = { phase: 'ready', currentVersion: '0.2.0', candidate: selected }
    const preparation = new UpdatePreparation(async () => true)
    preparation.offer(selected)
    await preparation.settled()
    const events: string[] = []
    let rejected = false
    let readiness: 'ready' | 'probe-unavailable' | 'invalid' | 'ineligible' = 'ready'
    let authorizeStarted!: () => void
    let returnGrant!: () => void
    const waiting = new Promise<void>((resolve) => {
      authorizeStarted = resolve
    })
    const grant = new Promise<void>((resolve) => {
      returnGrant = resolve
    })
    const updateEvents: Array<Record<string, unknown>> = []
    let install!: (
      _event: unknown,
      expectedId: string,
      followNativePromotion: boolean,
      digest: string
    ) => Promise<{ ok: boolean; cancelled?: boolean; errorFallback?: string }>
    const context = {
      macShutdownReady: false,
      completeUpdateLaunch: false,
      armBackgroundUpdateCheck: () => events.push('arm-probe'),
      decideUpdateRecovery,
      macRestartFailure,
      samePreviewArtifact,
      updateChecks: { invalidate: () => events.push('invalidate-check') },
      runBackgroundUpdateCheck: () => events.push('fresh-check'),
      latestUpdateCandidate: selected,
      windowsPrepared: null,
      lastPreparationDeferral: null,
      storageNative: {},
      coordinationRoot: () => '/coordination',
      userInfo: () => ({ uid: 501 }),
      applicationBundle: () => '/Applications/ScholarSeed.app',
      desktopStorage: () => ({ home: '/home', userData: '/profile', workspace: '/workspace' }),
      resolveProductConfig: () => ({
        bundleId: 'com.scholarseed.desktop',
        buildNumber: '202610130001',
      }),
      sameUpdateArtifactIdentity,
      updateHandoffBlocked,
      updateHandoffAction,
      persistUpdateLaunch: () => {
        events.push('context')
        return () => {}
      },
      AbortController,
      process: { platform: 'darwin' },
      WINDOWS_PLATFORM: 'win32',
      MACOS_PLATFORM: 'darwin',
      previewPolicyChanging: false,
      updateInstallAbort: null as AbortController | null,
      macInstallCommit: null,
      updateRestartRequested: false,
      updateInstallationInProgress: false,
      macMaintenanceUncertain: false,
      macUpdateMaintenanceActive: false,
      currentUpdateSnapshot: () => snapshot,
      publishUpdateSnapshot: (next: UpdateSnapshot) => {
        snapshot = next
        return next
      },
      publishUpdateProgress: () => {},
      requireDesktopWorkbench: () => {},
      preferenceQuiescence: {
        prepare: async () => {
          events.push('preferences-saved')
          if (failure === 'preferences') throw new Error('ERR_PREFERENCES_UNSAVED')
        },
        resume: () => {
          events.push('preferences-resume')
        },
        allowInteraction: () => {
          events.push('preferences-allow-interaction')
        },
      },
      finishApplicationShutdown: async () => {
        events.push('drain')
        if (failure === 'shutdown') throw new Error('cleanup failed')
        context.backend = null
        return {}
      },
      requireCleanBackendStop: () => {},
      ipcMain: {
        handle: (_name: string, handler: typeof install) => {
          install = handler
        },
      },
      updatePreparation: preparation,
      desktopHandoff: { isBusy: () => false },
      backend: { stopping: false, proc: { exitCode: null, signalCode: null } } as {
        stopping: boolean
        proc: { exitCode: null; signalCode: null }
      } | null,
      clearBackendRestart: () => {},
      BackendMaintenanceRejected,
      retryUpdate,
      backendUpdateControl: () => ({
        quiesce: async () => {
          assert.fail('explicit updates must not quiesce runtime attachments')
        },
        prepareUpdate: async () => {
          events.push('prepare-update')
          if (failure === 'refused') throw new BackendMaintenanceRejected('busy')
          if (failure === 'update_storage_full' || failure === 'update_import_store_unavailable')
            throw new BackendMaintenanceRejected('private diagnostic', failure)
          if (failure === 'lost-prepare-update') throw new Error('response lost')
          return 'generation'
        },
        resume: async (generation: string) => {
          assert.equal(generation, 'generation')
          events.push('resume')
          if (failure === 'grant-conflict-changed-on-resume') readiness = 'invalid'
          if (failure === 'resume-failed' || failure === 'grant-resume-unconfirmed')
            throw new Error('resume failed')
        },
      }),
      setUpdateInstallationInProgress: () => {},
      pushLog: () => {},
      app: {
        getVersion: () => '0.2.0',
        getPath: () => '/Applications/ScholarSeed.app/Contents/MacOS/ScholarSeed',
      },
      updateInstallFailure,
      updater: {
        logUpdateEvent: (_log: unknown, event: Record<string, unknown>) =>
          updateEvents.push({ ...event }),
        NO_STAGED_UPDATE: 'none',
        checkForUpdate: async () => ({ has_update: false, latest: null }),
        macHandoffCommitted: () => failure === 'candidate-conflict' || grantChanged || finalHandoff,
        macHandoffReady: () => !(failure === 'grant-conflict-submitted' && rejected),
        macSourceVerificationPending: () => false,
        macPreparationReady: () => !rejected && readiness === 'ready',
        previewCandidateValidated: () => !rejected,
        previewPolicyRevision: () => 0,
        macRestartReadiness: () => (rejected && readiness === 'ready' ? 'ineligible' : readiness),
        macHandoffFailure: () => 'activation_recovery_required',
        readReadyState: () => ({ meta: selected }),
        quitMacUpdate: async (
          _candidate: LatestVersionMeta,
          _log: unknown,
          beforeCommit: () => void
        ) => {
          beforeCommit()
          events.push('quit')
        },
        authorizeActivation: async () => {
          events.push('authorize')
          if (grantChanged) {
            authorizeStarted()
            await grant
            if (conflictDuringGrant) throw new ActivationCandidateChanged('changed')
            return () => {}
          }
          if (failure === 'none' || failure === 'shutdown' || finalHandoff) return () => {}
          if (failure === 'candidate-conflict') throw new ActivationCandidateChanged('changed')
          if (failure === 'cancelled') context.updateInstallAbort?.abort()
          if (failure === 'expired')
            return () => {
              throw new ActivationExpired()
            }
          throw new Error('offline')
        },
        installStagedUpdate: async (
          _progress: unknown,
          _log: unknown,
          _signal: unknown,
          authorize: (value: LatestVersionMeta) => Promise<() => void>,
          prepareLaunch: (value: LatestVersionMeta) => Promise<() => void>
        ) => {
          events.push('prepared')
          events.push('native-ready')
          await prepareLaunch(selected)
          await commitWithActivation(
            () =>
              authorize(
                failure === 'substituted-digest'
                  ? { ...selected, sha512: 'b'.repeat(128) }
                  : selected
              ),
            (guard) => {
              guard()
              events.push('commit')
            }
          )
          return { ok: true, mode: 'auto' }
        },
      },
    }
    if (failure === 'candidate-conflict' || grantChanged) {
      const native = context.updater
      native.installStagedUpdate = runInNewContext(
        updaterFunctions(['installStagedUpdate', 'revokeMacCandidate']) + '\ninstallStagedUpdate',
        {
          exports: {},
          ...native,
          readReadyState: () => (rejected ? null : { meta: selected, archive: {} }),
          macPrepared: { receipt: {} },
          squirrel: { preparedCandidate: () => undefined },
          app: context.app,
          process: context.process,
          MACOS_PLATFORM: context.MACOS_PLATFORM,
          InstallationProgress,
          commitWithActivation,
          assertSquirrelInstallSpace() {},
          ActivationCandidateChanged,
          discardRejectedUpdate(meta: LatestVersionMeta) {
            assert.equal(meta, selected)
            rejected = true
            events.push('revoke')
          },
          macLaunchCleanup: undefined,
          persistUpdateLog() {},
          updateLog: undefined,
        }
      )
    }
    if (finalHandoff) {
      const directory = realpathSync(mkdtempSync(join(tmpdir(), 'mac-handoff-retry-')))
      t.after(() => rmSync(directory, { recursive: true, force: true }))
      const path = join(directory, 'Prepared.app')
      mkdirSync(join(path, 'Contents'), { recursive: true })
      const prepared = capturePreparedDirectory(path)
      const staged = { meta: selected, archive: {} }
      let grants = 0
      let interruptRejectionRead = failure === 'final-rejection-read'
      let interruptWitness = failure === 'final-witness-unavailable'
      const native = runInNewContext(
        updaterFunctions([
          'macHandoffFailure',
          'macPreparationReady',
          'macArchiveReady',
          'macNativePreparationProof',
          'macRestartReadiness',
          'readReadyState',
          'quitMacUpdate',
        ]) + '\n({ macHandoffFailure, quitMacUpdate })',
        {
          exports: {},
          AbortController,
          ActivationExpired,
          ActivationCandidateChanged,
          ActivationPolicyChanged,
          SquirrelPreparationProbeRetry,
          retryableSquirrelObservation,
          macHandoffReady: () => true,
          preparedIdentity,
          PreviewPolicyReadError,
          macRestartFailure,
          retryUpdate,
          transientUpdateFailure,
          commitWithActivation,
          readStagedRecord: () => staged,
          isUpdateRejected: (meta: LatestVersionMeta) => {
            assert.equal(meta, selected)
            assert.equal(context.backend, null)
            if (interruptRejectionRead) {
              interruptRejectionRead = false
              events.push('final-rejection-read-interrupted')
              throw Object.assign(new Error('Interrupted reading rejection state'), {
                code: 'EINTR',
              })
            }
            return false
          },
          updateCandidateEligible: () => true,
          macPrepared: { receipt: { matches: () => true } },
          squirrel: {
            ready: true,
            preparedCandidate: () => prepared,
            matches() {
              return this.preparationProof() === true
            },
            preparationProof() {
              if (grants && interruptWitness) {
                interruptWitness = false
                events.push('final-witness-unavailable')
                return undefined
              }
              if (grants && failure === 'final-transport-lost-probe') return undefined
              return squirrelPreparedDevice(prepared) !== undefined
            },
            quitAndInstall: (guard: () => void) => {
              assert.ok(finalObservation)
              guard()
              events.push('native-quit')
            },
          },
          assertSquirrelInstallSpace() {},
          commitInstallableCandidate: (meta: LatestVersionMeta, commit: () => void) => {
            assert.equal(meta, selected)
            commit()
          },
          authorizeActivation: async (meta: LatestVersionMeta) => {
            assert.equal(meta, selected)
            grants++
            if (finalObservation) {
              const issued = grants
              events.push('final-grant-' + issued)
              return () => events.push('check-final-grant-' + issued)
            }
            if (grants === 1 && failure === 'final-transport-lost-copy')
              renameSync(path, path + '.moved')
            events.push('offline-final-grant')
            throw new UpdateTransportError(503)
          },
        }
      )
      Object.assign(context.updater, native)
    }
    runInNewContext(code, context)
    const installing = install(null, selected.id, false, selected.sha512)
    if (grantChanged) {
      await waiting
      assert.equal(snapshot.phase, 'installing')
      assert.equal(context.macUpdateMaintenanceActive, true)
      readiness =
        failure === 'grant-identity-changed' || failure === 'grant-conflict-identity'
          ? 'invalid'
          : failure === 'grant-ineligible'
            ? 'ineligible'
            : 'probe-unavailable'
      returnGrant()
    }
    const result = await installing
    if (grantChanged) {
      assert.equal(result.ok, false)
      assert.equal(snapshot.phase, 'failed')
      assert.equal(events.includes('drain'), false)
      assert.equal(events.includes('quit'), false)
      if (
        failure === 'grant-conflict-identity' ||
        failure === 'grant-conflict-submitted' ||
        failure === 'grant-conflict-changed-on-resume'
      ) {
        assert.equal(rejected, true)
        assert.equal(snapshot.errorFallback, 'activation_recovery_required')
        assert.equal(events.includes('resume'), failure === 'grant-conflict-changed-on-resume')
        assert.equal(events.includes('preferences-resume'), false)
        assert.equal(events.includes('arm-probe'), false)
        assert.equal(events.includes('fresh-check'), false)
        return
      }
      assert.equal(events.includes('resume'), true)
      if (failure === 'grant-resume-unconfirmed') {
        assert.equal(snapshot.errorFallback, 'activation_recovery_required')
        assert.equal(snapshot.errorOrigin, 'install')
        assert.equal(context.macMaintenanceUncertain, true)
        assert.equal(events.includes('preferences-resume'), false)
        assert.equal(events.includes('arm-probe'), false)
        return
      }
      assert.ok(events.indexOf('preferences-resume') > events.indexOf('resume'))
      assert.equal(context.macUpdateMaintenanceActive, false)
      if (failure === 'grant-ineligible') {
        assert.equal(snapshot.errorFallback, 'activation_candidate_changed')
        assert.equal(snapshot.candidate, undefined)
        assert.equal(events.includes('fresh-check'), true)
      } else if (failure === 'grant-identity-changed') {
        assert.equal(snapshot.errorFallback, 'preparation_restart_required')
        assert.equal(events.includes('arm-probe'), false)
      } else {
        assert.equal(snapshot.errorFallback, 'preparation_probe_unavailable')
        assert.equal(snapshot.errorOrigin, 'preparation')
        assert.equal(snapshot.installStage, undefined)
        assert.equal(snapshot.candidate, selected)
        assert.equal(events.includes('arm-probe'), true)
        readiness = 'ready'
        await runInNewContext(checkCode, context)(() => true)
        if (failure === 'grant-conflict-probe') {
          assert.equal(rejected, true)
          assert.equal(snapshot.errorFallback, 'activation_candidate_changed')
          assert.equal(snapshot.candidate, undefined)
          assert.equal(events.includes('fresh-check'), true)
          assert.equal((await install(null, selected.id, false, selected.sha512)).ok, false)
          return
        }
        assert.equal(snapshot.phase, 'ready')
        assert.equal(snapshot.errorFallback, undefined)
        assert.equal(events.includes('drain'), false)
        assert.equal(events.includes('quit'), false)
        assert.equal((await install(null, selected.id, false, selected.sha512)).ok, true)
        assert.equal(events.filter((event) => event === 'drain').length, 1)
        assert.equal(events.filter((event) => event === 'quit').length, 1)
      }
      return
    }
    if (finalObservation) {
      assert.equal(result.ok, false)
      assert.equal(result.errorFallback, 'activation_unavailable')
      assert.equal(snapshot.phase, 'ready')
      assert.equal(snapshot.errorFallback, 'activation_unavailable')
      assert.equal(snapshot.candidate, selected)
      assert.equal(context.backend, null)
      const afterShutdown = events.slice(events.indexOf('drain') + 1)
      const finalEvents = afterShutdown.filter(
        (event) => event.startsWith('final-') || event === 'native-quit'
      )
      assert.deepEqual(
        finalEvents,
        failure === 'final-rejection-read'
          ? ['final-rejection-read-interrupted']
          : ['final-grant-1', 'final-witness-unavailable']
      )
      const nextGrant = failure === 'final-rejection-read' ? 1 : 2
      const beforeRetry = events.length
      assert.equal((await install(null, selected.id, false, '0'.repeat(128))).ok, false)
      assert.equal(events.length, beforeRetry)
      assert.equal((await install(null, selected.id, false, selected.sha512)).ok, true)
      assert.deepEqual(events.slice(beforeRetry), [
        'final-grant-' + nextGrant,
        'check-final-grant-' + nextGrant,
        'native-quit',
      ])
      assert.equal(events.filter((event) => event === 'drain').length, 1)
      return
    }
    if (finalTransport) {
      const lost = failure !== 'final-transport'
      assert.equal(result.ok, false)
      assert.equal(
        result.errorFallback,
        lost ? 'activation_recovery_required' : 'activation_unavailable'
      )
      assert.equal(snapshot.phase, lost ? 'failed' : 'ready')
      assert.equal(snapshot.errorFallback, result.errorFallback)
      assert.equal(snapshot.candidate, selected)
      assert.equal(events.filter((event) => event === 'offline-final-grant').length, 3)
      if (lost) {
        const afterFailure = events.slice()
        for (let attempt = 0; attempt < 3; attempt++)
          assert.equal((await install(null, selected.id, false, selected.sha512)).ok, false)
        assert.deepEqual(events, afterFailure)
      } else {
        // A peer can exclude the proven candidate while the user waits to retry.
        readiness = 'ineligible'
        const afterFailure = events.slice()
        assert.equal((await install(null, selected.id, false, selected.sha512)).ok, false)
        assert.equal(snapshot.phase, 'failed')
        assert.equal(snapshot.errorFallback, 'preparation_restart_required')
        assert.deepEqual(events, afterFailure)
      }
      return
    }
    if (failure === 'candidate-conflict') {
      assert.equal(result.errorFallback, 'activation_candidate_changed')
      assert.equal(snapshot.phase, 'failed')
      assert.equal(snapshot.errorOrigin, 'check')
      assert.equal(snapshot.errorFallback, 'activation_candidate_changed')
      assert.equal(snapshot.candidate, undefined)
      assert.equal(context.macUpdateMaintenanceActive, false)
      assert.deepEqual(events, [
        'preferences-saved',
        'prepare-update',
        'context',
        'authorize',
        'revoke',
        'resume',
        'preferences-resume',
        'invalidate-check',
        'fresh-check',
      ])
      const afterConflict = events.slice()
      for (let attempt = 0; attempt < 3; attempt++)
        assert.equal((await install(null, selected.id, false, selected.sha512)).ok, false)
      assert.deepEqual(events, afterConflict)
      return
    }
    if (failure === 'substituted-digest') {
      assert.equal(result.ok, false)
      assert.ok(events.includes('resume'))
      assert.ok(!events.includes('authorize'))
      assert.ok(!events.includes('commit'))
      return
    }
    if (failure === 'shutdown') {
      assert.equal(result.ok, false)
      assert.equal(snapshot.phase, 'failed')
      assert.equal(snapshot.errorFallback, 'activation_recovery_required')
      assert.equal(events.includes('preferences-allow-interaction'), true)
      assert.equal(events.includes('preferences-resume'), false)
      assert.equal(events.includes('quit'), false)
      assert.equal(events.includes('commit'), true)
      return
    }
    if (failure === 'none') {
      assert.equal(result.ok, true)
      assert.equal(snapshot.phase, 'installing')
      assert.equal(snapshot.installStage, 'handoff')
      assert.ok(events.indexOf('native-ready') < events.indexOf('preferences-saved'))
      assert.ok(events.indexOf('preferences-saved') < events.indexOf('prepare-update'))
      assert.ok(events.indexOf('commit') < events.indexOf('drain'))
      assert.ok(events.indexOf('drain') < events.indexOf('quit'))
      assert.equal(events.includes('preferences-resume'), false)
      return
    }
    if (failure === 'preferences') {
      assert.equal(result.ok, false)
      assert.equal(snapshot.phase, 'ready')
      assert.equal(events.includes('prepare-update'), false)
      assert.equal(events.includes('commit'), false)
      assert.equal(events.includes('drain'), false)
      assert.equal(events.includes('preferences-resume'), true)
      assert.equal(preparation.claim(selected), true)
      return
    }
    if (
      failure === 'refused' ||
      failure === 'lost-prepare-update' ||
      failure === 'update_storage_full' ||
      failure === 'update_import_store_unavailable'
    ) {
      const refused = failure !== 'lost-prepare-update'
      const reason = PREFLIGHT_FAILURES.find((value) => value === failure)
      assert.deepEqual(
        updateEvents,
        reason
          ? [
              {
                phase: 'macos-install',
                event: 'prepare-update-rejected',
                result: 'failed',
                errorCode: reason,
              },
            ]
          : []
      )
      assert.equal(result.ok, false)
      assert.equal(events.includes('commit'), false)
      assert.equal(events.includes('drain'), false)
      assert.equal(events.includes('resume'), false)
      assert.equal(events.includes('authorize'), false)
      assert.equal(events.includes('preferences-resume'), refused)
      assert.equal(snapshot.phase, refused ? 'ready' : 'failed')
      if (failure === 'lost-prepare-update') {
        assert.equal(result.errorFallback, 'activation_recovery_required')
        assert.equal(context.macMaintenanceUncertain, true)
        assert.equal(context.macUpdateMaintenanceActive, true)
      } else {
        assert.equal(context.macMaintenanceUncertain, false)
        assert.equal(context.macUpdateMaintenanceActive, false)
        assert.equal(preparation.claim(selected), true)
        if (failure !== 'refused') {
          assert.equal(result.errorFallback, failure)
          assert.equal(snapshot.errorFallback, failure)
          assert.equal(snapshot.error, undefined)
        }
      }
      return
    }
    assert.equal(result.ok, false)
    assert.equal(events.includes('commit'), false)
    assert.equal(events.includes('resume'), true)
    assert.ok(events.indexOf('prepared') < events.indexOf('authorize'))
    assert.equal(
      events.filter((event) => event === 'authorize').length,
      failure === 'expired' ? 2 : 1
    )
    assert.equal(events.filter((event) => event === 'prepare-update').length, 1)
    assert.ok(events.includes('preferences-saved'))
    assert.ok(events.indexOf('preferences-saved') < events.indexOf('prepare-update'))
    assert.equal(events.includes('preferences-resume'), failure !== 'resume-failed')
    assert.equal(context.updateRestartRequested, false)
    assert.equal(result.cancelled, failure === 'cancelled' ? true : undefined)
    assert.equal(snapshot.phase, failure === 'resume-failed' ? 'failed' : 'ready')
    if (failure === 'resume-failed')
      assert.equal(result.errorFallback, 'activation_recovery_required')
    else assert.equal(preparation.claim(selected), true)
  })
}
