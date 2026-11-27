import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import ts from 'typescript'
import { StartupState, STARTUP_PHASE } from '../startup.ts'
import { backgroundPreparationPolicy, UpdatePreparation } from './preparation.ts'
import { BackendMaintenanceRejected } from './backend-control.ts'
import { installationFailure } from './family.ts'
import { updateInstallFailure } from './failure.ts'
import { redactDiagnosticError } from './redaction.ts'
import { retryUpdate, transientUpdateFailure, UpdateTransportError } from './retry.ts'
import { capturePreparedDirectory, squirrelPreparedDevice } from './squirrel.ts'
import { preparedIdentity } from './prepared.ts'
import { decideUpdateRecovery } from './recovery.ts'
import { samePreviewArtifact } from './preview.ts'
import { InstallationProgress } from './installation.ts'
import { updaterFunctions } from './previewcache.fixture.ts'
import { PreferenceQuiescence } from '../quiescence.ts'
import {
  ActivationCandidateChanged,
  ActivationExpired,
  commitWithActivation,
  type HandoffAdmission,
  type HandoffAuthorization,
} from './update-authorization.ts'
import { WindowsHandoffCancelled, WindowsHandoffExitUnconfirmed } from './transfer.ts'
import { updateHandoffBlocked, type LatestVersionMeta, type UpdateSnapshot } from '../updates.ts'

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
      'publishUpdateCheckResult',
      'installWindowsPreparedUpdate',
      'recoverUpdateConflict',
      'recoverWindowsInstallationBackend',
      'finishMacUpdateHandoff',
    ].includes(node.name?.text ?? '')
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
assert.equal(declarations.length, 7)
const code = ts.transpileModule(declarations.join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText

const PREFLIGHT_FAILURES = ['update_storage_full', 'update_import_store_unavailable'] as const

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
const preparationWorker = ts.transpileModule(
  `(${preparationConstructor.arguments?.[0].getText(source)})`,
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } }
).outputText

for (const outcome of [
  'ready',
  'manual-ready',
  'manual-blocked',
  'background-blocked',
  'native-active',
  'missing-receipt',
  'storage-exhausted',
  'candidate-replaced',
  'candidate-rejected',
] as const) {
  test(`macOS waits for a current native receipt before publishing restart readiness: ${outcome}`, async () => {
    const release = candidate('202610131000')
    const snapshots: UpdateSnapshot[] = []
    let current = true
    let ready = false
    const manual =
      outcome === 'manual-ready' || outcome === 'manual-blocked' || outcome === 'storage-exhausted'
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
        validatePreviewCandidate: async () => {},
        stageUpdate: async () => {
          staged++
          return { ok: true, ready: { meta: release } }
        },
        readRetainedMacPreparation: () => null,
        inspectMacPreparationHandoff: async () =>
          outcome.endsWith('-blocked')
            ? null
            : outcome === 'native-active'
              ? 'pending'
              : { publish: () => true },
        prepareMacUpdate: async (
          id: string,
          _progress: unknown,
          _log: unknown,
          _signal: AbortSignal,
          _startup: unknown,
          allowInteraction: boolean
        ) => {
          request = { id, allowInteraction }
          nativeStarted()
          await nativeGate
          if (outcome === 'storage-exhausted')
            return { ok: false, errorFallback: 'storage_exhausted' }
          return { ok: true }
        },
        macPreparationReady: () => ready,
        macPreparationRecoveryPending: () => false,
      },
    })
    const pending = worker({
      candidate: release,
      generation: 1,
      origin: manual ? 'manual' : 'background',
      isCurrent: () => current,
      signal: new AbortController().signal,
    })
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
    if (outcome.endsWith('-blocked') || outcome === 'native-active') {
      assert.equal(await pending, false)
      assert.equal(staged, 0)
      assert.equal(request, undefined)
      assert.equal(
        snapshots.at(-1)?.errorFallback,
        outcome === 'native-active' ? 'activation_pending' : 'activation_recovery_required'
      )
      return
    }
    await started
    assert.deepEqual(request, { id: release.id, allowInteraction: manual })
    assert.ok(snapshots.every((snapshot) => snapshot.phase !== 'ready'))
    current = outcome !== 'candidate-replaced'
    ready = outcome !== 'missing-receipt' && outcome !== 'storage-exhausted'
    finishNative()
    const expectedReady = outcome === 'ready' || outcome === 'manual-ready'
    assert.equal(await pending, expectedReady)
    const phases = snapshots.map((snapshot) => snapshot.phase)
    assert.equal(phases.includes('ready'), expectedReady)
    assert.equal(
      phases.includes('failed'),
      outcome === 'missing-receipt' || outcome === 'storage-exhausted'
    )
    if (outcome === 'storage-exhausted') {
      assert.equal(snapshots.at(-1)?.errorOrigin, 'preparation')
      assert.equal(snapshots.at(-1)?.errorFallback, 'storage_exhausted')
    }
  })
}

for (const outcome of [
  'promoted',
  'restored-view',
  'reauthorized-owner',
  'replaced-rejected-owner',
  'replaced-rejected-format',
  'failed',
  'exception',
  'receipt-lost',
  'archive-limit',
  'restart-active',
] as const) {
  test(`macOS prepares a successor while the active release remains restartable: ${outcome}`, async () => {
    const first = candidate('202610131000'),
      next =
        outcome === 'replaced-rejected-format'
          ? { ...first, artifact_kind: 'macos-zip' as const, sha512: 'b'.repeat(128) }
          : candidate('202610131001')
    let active = first
    let receiptLost = false
    const replacesRejected =
      outcome === 'replaced-rejected-owner' || outcome === 'replaced-rejected-format'
    const recovering = replacesRejected || outcome === 'reauthorized-owner'
    const chosen = outcome === 'reauthorized-owner' ? first : next
    let snapshot: UpdateSnapshot = recovering
      ? {
          phase: 'failed',
          currentVersion: '0.2.0',
          errorOrigin: 'check',
          errorFallback: 'activation_candidate_changed',
        }
      : outcome === 'restored-view'
        ? { phase: 'available', currentVersion: '0.2.0', candidate: next }
        : { phase: 'ready', currentVersion: '0.2.0', candidate: first }
    const publications: string[] = []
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
    const worker = runInNewContext(preparationWorker, {
      decideUpdateRecovery,
      samePreviewArtifact,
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
      },
      publishUpdateProgress: () => assert.fail('background progress replaced the restart action'),
      requireDesktopWorkbench: () => {},
      runBackgroundUpdateCheck: () => {},
      retainedUpdateReady: () => ({ meta: active }),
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
        validatePreviewCandidate: async () => {},
        macHandoffReady: () => true,
        isUpdateRejected: (release: LatestVersionMeta) =>
          replacesRejected && samePreviewArtifact(release, first),
        readRetainedMacPreparation: () => (receiptLost ? null : { meta: active }),
        macPreparationReady: (release: LatestVersionMeta) =>
          !receiptLost &&
          release.id === active.id &&
          !(replacesRejected && samePreviewArtifact(release, first)),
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
          if (outcome === 'exception')
            throw new Error('Transfer failed for https://updates.test/private')
          if (outcome === 'receipt-lost') {
            receiptLost = true
            throw new Error('Active native receipt lost')
          }
          if (outcome === 'failed' || !canPromote()) return { ok: false }
          if (outcome === 'archive-limit')
            return { ok: false, errorFallback: 'install_archive_limit' }
          active = next
          return { ok: true, mode: 'auto' }
        },
      },
    })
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
    assert.equal(snapshot.phase, replacesRejected ? 'failed' : 'ready')
    assert.equal(snapshot.candidate?.id, replacesRejected ? undefined : first.id)
    assert.equal(promotionAllowed!(), true)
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
      outcome === 'promoted' || outcome === 'restored-view' || replacesRejected ? next : first
    assert.equal(active.id, expected.id)
    assert.equal(snapshot.phase, 'ready')
    assert.equal(snapshot.candidate?.id, expected.id)
    assert.equal(
      snapshot.readyOrigin?.id,
      expected === next && !replacesRejected ? first.id : undefined
    )
    assert.equal(
      snapshot.readyOrigin?.sha512,
      expected === next && !replacesRejected ? first.sha512 : undefined
    )
    assert.deepEqual(
      publications,
      outcome === 'restored-view'
        ? [first.id, next.id]
        : [
              'promoted',
              'replaced-rejected-owner',
              'replaced-rejected-format',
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
        previewPolicyChanging: false,
        updateChecks: { isCurrent: () => true },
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
          ActivationCandidateChanged,
          isCurrentPreviewResult: () => true,
          commitInstallableCandidate: (_value: LatestVersionMeta, commit: () => void) => commit(),
          NO_STAGED_UPDATE: 'no staged update',
          macHandoffCommitted: () => false,
          macHandoffReady: () => nativeReady,
          macPreparationReady: () => nativeReady,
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
        text.startsWith('async function recoverUpdateConflict') ||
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
          if (failure.startsWith('conflict-') || failure === 'candidate-conflict')
            throw new ActivationCandidateChanged('changed')
          if (failure === 'authorization') throw new Error('withdrawn')
          return () => {
            events.push('grant-check')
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
    } else if (failure === 'candidate-conflict') {
      assert.equal(result.errorFallback, 'activation_candidate_changed')
      assert.equal(snapshot.phase, 'failed')
      assert.equal(snapshot.candidate, undefined)
      assert.equal(context.windowsPrepared, null)
      assert.ok(events.indexOf('revoke') < events.indexOf('restart-runtime'))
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
  'final-transport-lost-copy',
  'cancelled',
  'expired',
  'resume-failed',
] as const) {
  const finalTransport = failure === 'final-transport' || failure === 'final-transport-lost-copy'
  test(`macOS resumes maintenance without consuming handoff: ${failure}`, async (t) => {
    if (finalTransport && process.platform !== 'darwin') return t.skip('macOS copy identity')
    const selected = candidate('202610131000')
    let snapshot: UpdateSnapshot = { phase: 'ready', currentVersion: '0.2.0', candidate: selected }
    const preparation = new UpdatePreparation(async () => true)
    preparation.offer(selected)
    await preparation.settled()
    const events: string[] = []
    let rejected = false
    const updateEvents: Array<Record<string, unknown>> = []
    let install!: (
      _event: unknown,
      expectedId: string,
      followNativePromotion: boolean,
      digest: string
    ) => Promise<{ ok: boolean; cancelled?: boolean; errorFallback?: string }>
    const context = {
      macShutdownReady: false,
      decideUpdateRecovery,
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
      updateHandoffBlocked,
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
          if (failure === 'resume-failed') throw new Error('resume failed')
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
        macHandoffCommitted: () => failure === 'candidate-conflict',
        readRetainedMacPreparation: () => ({ meta: selected }),
        macHandoffReady: () => true,
        macPreparationReady: () => !rejected,
        macHandoffRetryable: () => false,
        readReadyState: () => ({ meta: selected }),
        quitMacUpdate: async (_log: unknown, beforeCommit: () => void) => {
          beforeCommit()
          events.push('quit')
        },
        authorizeActivation: async () => {
          events.push('authorize')
          if (failure === 'none' || failure === 'shutdown' || finalTransport) return () => {}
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
            () => authorize(selected),
            (guard) => {
              guard()
              events.push('commit')
            }
          )
          return { ok: true, mode: 'auto' }
        },
      },
    }
    if (failure === 'candidate-conflict') {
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
    if (finalTransport) {
      const directory = realpathSync(mkdtempSync(join(tmpdir(), 'mac-handoff-retry-')))
      t.after(() => rmSync(directory, { recursive: true, force: true }))
      const path = join(directory, 'Prepared.app')
      mkdirSync(join(path, 'Contents'), { recursive: true })
      const prepared = capturePreparedDirectory(path)
      const staged = { meta: selected, archive: {} }
      let grants = 0
      const native = runInNewContext(
        updaterFunctions([
          'macHandoffRetryable',
          'macPreparationReady',
          'macArchiveReady',
          'macNativePreparationMatches',
          'quitMacUpdate',
        ]) + '\n({ macHandoffRetryable, quitMacUpdate })',
        {
          exports: {},
          AbortController,
          ActivationExpired,
          ActivationCandidateChanged,
          macHandoffReady: () => true,
          preparedIdentity,
          retryUpdate,
          transientUpdateFailure,
          commitWithActivation,
          readReadyState: () => staged,
          macPrepared: { receipt: { matches: () => true } },
          squirrel: {
            ready: true,
            matches: () => squirrelPreparedDevice(prepared) !== undefined,
            quitAndInstall: () => assert.fail('offline authorization cannot install'),
          },
          authorizeActivation: async () => {
            if (++grants === 1 && failure === 'final-transport-lost-copy')
              renameSync(path, path + '.moved')
            events.push('offline-final-grant')
            throw new UpdateTransportError(503)
          },
        }
      )
      Object.assign(context.updater, native)
    }
    runInNewContext(code, context)
    const result = await install(null, selected.id, false, selected.sha512)
    if (finalTransport) {
      const lost = failure === 'final-transport-lost-copy'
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
