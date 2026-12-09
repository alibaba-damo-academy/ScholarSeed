import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import ts from 'typescript'
import { zipSync } from 'fflate'
import { assertSquirrelArchiveSize, UpdateArchiveLimitError } from './archive.ts'
import { assertDownloadSpace, downloadWithProgress } from './download.ts'
import { preparedIdentity, PreparedArchive, PublishedZipDigestMismatch } from './prepared.ts'
import { componentStep, macComponentDiagnostic } from './maccomponentfailure.ts'
import { PreviewPolicyReadError, samePreviewArtifact } from './preview.ts'
import { macRestartFailure } from './recovery.ts'
import { planUpdatePrune, stagedInstallerName, updateArtifactKind } from './staging.ts'
import { InstallationProgress } from './installation.ts'
import {
  abandonedSquirrelRequest,
  decodeSquirrelHandoff,
  readSquirrelHandoff,
  retryableSquirrelCopyObservation,
  retryableSquirrelObservation,
  SQUIRREL_INTERACTION_HEADER,
  SquirrelInstallation,
  SquirrelSourceVerificationRetry,
  SquirrelPreparationProbeRetry,
  SquirrelPreparationRequiresUser,
  SquirrelAuthorizationCancelled,
  SquirrelPreparationChanged,
  SquirrelHandoffConflict,
  type SquirrelHandoff,
} from './squirrel.ts'
import {
  commitWithActivation,
  ActivationCandidateChanged,
  ActivationExpired,
  ActivationPolicyChanged,
} from './update-authorization.ts'
import { retryUpdate, transientUpdateFailure, UpdateTransportError } from './retry.ts'
import { basename, dirname, join, resolve } from 'node:path'
import { SuccessorUpdater } from './successor.ts'
import { readRecord, writeJson } from './journal.ts'
import { MACOS_UPDATE_ZIP, type LatestVersionMeta } from '../../common/contracts/updates.ts'
import { updaterFunctions } from './previewcache.fixture.ts'
import { SERIALIZED_WRITE } from '../../../distribution/native/domains.cjs'
import { REGISTRY_DIRECTORY } from '../../../distribution/native/registry.cjs'
import * as rejections from './rejections.ts'
import { acquireDirectoryWriter } from './writer.ts'

const source = readFileSync(new URL('./updater.ts', import.meta.url), 'utf8')
const parsed = ts.createSourceFile('updater.ts', source, ts.ScriptTarget.Latest, true)
const slotBinding = {
  schema: 1 as const,
  candidate: 'release',
  requestId: 'a'.repeat(64),
  sha512: 'b'.repeat(128),
  size: 8,
}

test('successor rejects feed headers and releases a failed native disposal only once', () => {
  let disposals = 0
  const updater = new SuccessorUpdater(
    {
      prepareSuccessor: () => 42,
      disposeSuccessor: (handle) => {
        assert.equal(handle, 42)
        disposals++
        throw new Error('native release failed')
      },
    },
    true
  )
  assert.throws(() => updater.setFeedURL({ url: 'local', headers: {} }), /headers/)
  assert.throws(() => updater.checkForUpdates(), /unavailable/)
  updater.setFeedURL({ url: 'local' })
  updater.checkForUpdates()
  assert.throws(() => updater.dispose(), /native release failed/)
  updater.dispose()
  assert.equal(disposals, 1)
  assert.throws(() => updater.commit(slotBinding, () => {}), /unavailable/)
})

test('a failed native grant cannot reopen a successor disposed during admission', () => {
  let preparations = 0
  const bridge = {
    prepareSuccessor: () => ++preparations,
    commitSuccessor(_handle: number, _binding: string, admit: () => void) {
      admit()
      throw new Error('grant refused')
    },
    disposeSuccessor() {},
  }
  const port = new SuccessorUpdater(bridge, false)
  port.setFeedURL({ url: 'local' })
  port.checkForUpdates()
  assert.throws(() => port.commit(slotBinding, () => port.dispose()), /grant refused/)
  assert.throws(() => port.checkForUpdates(), /unavailable/)
  assert.equal(preparations, 1)
})

test('successor consumes only a successful install and keeps its handle for disposal', () => {
  const installations: number[] = []
  const disposed: number[] = []
  let complete!: (error: string | null) => void
  const port = new SuccessorUpdater(
    {
      prepareSuccessor(_url, _alternate, callback) {
        complete = callback
        return 19
      },
      commitSuccessor(handle, binding, admit) {
        assert.equal(binding, JSON.stringify(slotBinding))
        admit()
        installations.push(handle)
        if (installations.length === 1) throw new Error('grant refused')
        assert.throws(
          () => port.commit(slotBinding, () => {}),
          /Successor installation unavailable/
        )
      },
      disposeSuccessor(handle) {
        disposed.push(handle)
      },
    },
    false
  )
  let downloaded = 0
  port.on('update-downloaded', () => downloaded++)
  port.setFeedURL({ url: 'local' })
  port.checkForUpdates()
  complete(null)
  assert.equal(downloaded, 1)
  assert.throws(() => port.commit(slotBinding, () => {}), /grant refused/)
  port.commit(slotBinding, () => {})
  assert.throws(() => port.commit(slotBinding, () => {}), /Successor installation unavailable/)
  assert.throws(() => port.checkForUpdates(), /Successor preparation unavailable/)
  complete(null)
  assert.equal(downloaded, 1)
  port.dispose()
  port.dispose()
  assert.deepEqual(installations, [19, 19])
  assert.deepEqual(disposed, [19])
})

test('only the explicit successor port accepts the interaction marker and selects the interactive factory', () => {
  const calls: boolean[] = []
  const legacy = {
    prepareSuccessor: () => assert.fail('the ordinary factory cannot elevate'),
    disposeSuccessor() {},
  }
  const marker = { [SQUIRREL_INTERACTION_HEADER]: '1' }
  const withoutFactory = new SuccessorUpdater(legacy, true, true)
  withoutFactory.setFeedURL({ url: 'loopback', headers: marker })
  assert.throws(() => withoutFactory.checkForUpdates(), /unavailable/)
  for (const alternate of [false, true]) {
    const bridge = {
      ...legacy,
      prepareInteractiveSuccessor(url: string, slot: boolean) {
        assert.equal(url, 'loopback')
        calls.push(slot)
        return 42
      },
    }
    assert.throws(
      () =>
        new SuccessorUpdater(bridge, alternate).setFeedURL({ url: 'loopback', headers: marker }),
      /headers/
    )
    const port = new SuccessorUpdater(bridge, alternate, true)
    assert.throws(() => port.setFeedURL({ url: 'loopback' }), /explicit/)
    assert.throws(
      () => port.setFeedURL({ url: 'loopback', headers: { ...marker, Other: '1' } }),
      /explicit/
    )
    port.setFeedURL({ url: 'loopback', headers: marker })
    port.checkForUpdates()
  }
  assert.deepEqual(calls, [false, true])
})

test('a successor only replaces the selected slot after its native receipt and an uncontested commit', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'update-successor-retirement-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const outcome of [
    'promoted',
    'zip-promoted',
    'zip-withdrawn-dmg',
    'returned-to-line',
    'readmitted-after-line-change',
    'interactive-readmitted-after-line-change',
    'interactive-successor',
    'interactive-proof-lost',
    'interactive-delayed',
    'interactive-recheck-delayed',
    'interactive-promotion-delayed',
    'ordinary-delayed',
    'ordinary-writability-delayed',
    'ordinary-recheck-delayed',
    'ordinary-promotion-delayed',
    'interactive-exhausted',
    'zip-verification-failed',
    'zip-clicked',
    'rotated',
    'download-failed',
    'native-failed',
    'successor-conflict',
    'missing-copy',
    'clicked',
    'changed-on-disk',
    'cancelled-after-staging',
    'write-failed',
    'write-refused',
    'another-ready-record',
    'publication-uncertain',
    'standby-references-D',
    'active-references-D',
    'different-publisher',
    'changed-ZIP',
    'missing-archive-before-cleanup',
    'missing-archive-during-cleanup',
    'release-failed',
    'invalid-sidecar',
  ] as const) {
    const alternate = outcome === 'rotated'
    const cache = join(root, outcome)
    mkdirSync(cache)
    const zip = outcome.startsWith('zip-')
    const installer = (meta: { id: string; artifact_kind?: string }) =>
      join(cache, meta.id + (meta.artifact_kind === MACOS_UPDATE_ZIP ? '.zip' : '.dmg'))
    const workspace = (meta: { id: string }) => installer(meta) + '.prepared'
    const readyPath = (slot: boolean) => join(cache, slot ? 'ready.next.json' : 'ready.json')
    const release = (id: string, build_number: string, asZip = zip) => {
      const meta = {
        id,
        version: '1',
        build_number,
        ...(asZip ? { artifact_kind: MACOS_UPDATE_ZIP } : {}),
      }
      return {
        meta,
        path: installer(meta),
        archive: { path: asZip ? installer(meta) : join(workspace(meta), 'application.zip') },
      }
    }
    const interactive = outcome.startsWith('interactive-')
    const delayedBinding = outcome === 'interactive-delayed' || outcome === 'ordinary-delayed'
    const delayedRecheck = outcome.endsWith('-recheck-delayed')
    const delayedPromotion = outcome.endsWith('-promotion-delayed')
    const readmitted = outcome.endsWith('readmitted-after-line-change')
    const withdrawn =
      outcome === 'zip-withdrawn-dmg' || outcome === 'returned-to-line' || interactive || readmitted
    let ownerRejected = withdrawn
    const current = release('B', '2', zip && !withdrawn)
    const next =
      outcome === 'zip-withdrawn-dmg'
        ? release('B', '2')
        : release('D', outcome === 'returned-to-line' || readmitted ? '1' : '4')
    for (const item of outcome === 'download-failed' ? [current] : [current, next]) {
      writeFileSync(item.path, item.meta.id)
      mkdirSync(workspace(item.meta))
      writeFileSync(item.archive.path, item.meta.id)
    }
    writeJson(readyPath(alternate), current)
    const other = release('A', '1')
    if (outcome === 'write-refused') writeJson(readyPath(!alternate), other)
    if (outcome === 'standby-references-D') writeJson(readyPath(!alternate), next)
    const previous = {
      candidate: 'B',
      state: 'downloaded',
      sourcePid: process.pid,
      ...(alternate ? { alternate } : {}),
    }
    let canonical: { candidate: string; state: string; sourcePid: number; alternate?: boolean } =
      previous
    const events: string[] = []
    let probeAttempts = 0
    let promotionChecks = 0
    const controller = new AbortController()
    const active = {
      detach() {
        events.push('detach B')
      },
    }
    const prepared = {
      workspace: workspace(next.meta),
      receipt: { matches: () => true, archive: next.archive },
    }
    const pending = {
      async prepare(
        archive: unknown,
        identity: { alternate?: true },
        authorize: Function,
        _interaction: boolean,
        _replacement: unknown,
        verifySource?: (source: string) => Promise<void>
      ) {
        assert.equal(archive, next.archive)
        assert.equal(_interaction, interactive)
        assert.equal(!!identity.alternate, !alternate)
        if ((delayedBinding || outcome === 'interactive-exhausted') && ++probeAttempts > 1) {
          if (outcome === 'interactive-exhausted')
            throw new SquirrelPreparationProbeRetry('probe unavailable')
          return
        }
        const grant = await authorize()
        grant()
        events.push('native checked')
        if (delayedBinding || outcome === 'interactive-exhausted')
          throw new SquirrelPreparationProbeRetry('probe unavailable')
        assert.equal(!!verifySource, zip)
        if (verifySource) await verifySource('/native/standby')
        const sidecar = join(prepared.workspace, 'squirrel.pending.json')
        if (outcome === 'native-failed' || outcome === 'different-publisher') {
          writeJson(sidecar, {
            candidate: 'D',
            state: 'requested',
            version: '1',
            buildNumber: '4',
            at: 1,
            sourcePid: outcome === 'native-failed' ? process.pid : process.pid + 1,
          })
          writeFileSync(join(prepared.workspace, 'squirrel-handoff.lock'), '')
        }
        if (outcome === 'invalid-sidecar') writeFileSync(sidecar, '{')
        if (outcome === 'active-references-D') writeJson(readyPath(alternate), next)
        if (outcome === 'changed-ZIP') writeFileSync(next.archive.path, 'another ZIP')
        if (outcome === 'missing-archive-before-cleanup') rmSync(next.archive.path)
        if (
          [
            'native-failed',
            'standby-references-D',
            'active-references-D',
            'different-publisher',
            'changed-ZIP',
            'missing-archive-before-cleanup',
            'missing-archive-during-cleanup',
            'release-failed',
            'invalid-sidecar',
          ].includes(outcome)
        )
          throw new Error('refused')
        if (outcome === 'clicked' || outcome === 'zip-clicked') controller.abort()
      },
      preparationProof: () => {
        if (delayedRecheck && ++promotionChecks === 1) return undefined
        return outcome !== 'interactive-proof-lost'
      },
      preparedCandidate: () =>
        interactive || outcome === 'missing-copy' ? undefined : { device: 1 },
      promoteTo(path: string, _mutation: unknown, prior: unknown, guard: Function) {
        assert.equal(path, '/canonical')
        assert.equal(previous, prior)
        if (outcome === 'changed-on-disk') throw new Error('different request')
        if (delayedPromotion && ++promotionChecks === 1)
          throw new SquirrelPreparationProbeRetry('temporarily unavailable')
        guard()
        canonical = { ...previous, candidate: next.meta.id, alternate: !alternate }
        if (outcome === 'publication-uncertain') throw new Error('unconfirmed after write')
        events.push('commit')
      },
      detach() {
        events.push('detach D')
      },
    }
    const exports: Record<string, Function> = {}
    let writabilityChecks = 0
    const environment = {
      exports,
      squirrel: active,
      macPrepared: {},
      successorPreparing: false,
      activeReadyAlternate: alternate,
      activeSuccessorUpdater: undefined,
      macInstallationWritability: () =>
        ++writabilityChecks === 1 && outcome === 'ordinary-writability-delayed'
          ? undefined
          : !interactive,
      readRetainedMacPreparation: () => current,
      isNewerRelease: (from: { buildNumber: string }, to: { buildNumber: string }) =>
        to.buildNumber > from.buildNumber,
      app: { getVersion: () => '1' },
      isUpdateRejected: (meta: unknown) => ownerRejected && meta === current.meta,
      rejectedUpdatePath: () => join(cache, 'rejected.json'),
      unpublishedRejections: new rejections.UnpublishedRejections(),
      rejections: {
        load: () => ({ state: ownerRejected }),
        rejectedRevision: (rejected: boolean, meta: unknown) =>
          rejected && meta === current.meta ? 'revision' : undefined,
      },
      previewCandidateAllowed: (meta: unknown) => meta === next.meta || !readmitted,
      previewCandidateValidated: (meta: unknown) => meta === next.meta,
      squirrelHandoffPath: () => '/canonical',
      readSquirrelHandoff: (path: string) =>
        path === '/canonical' ? canonical : readSquirrelHandoff(path),
      macLaunchObserver: {
        supportsInstallAdmission: () => true,
        prepareSuccessor: () => 11,
        prepareInteractiveSuccessor: () => {
          events.push('interactive factory')
          return 12
        },
        privilegedPreparation: () => outcome !== 'interactive-proof-lost',
        disposeSuccessor: () => {
          if (interactive) events.push('disposed standby')
          if (outcome === 'release-failed') throw new Error('unknown handle')
        },
      },
      SuccessorUpdater,
      InstallationProgress,
      join,
      stageUpdate: async (
        candidate: unknown,
        _progress: unknown,
        _log: unknown,
        _signal: unknown,
        retained: unknown
      ) => {
        assert.equal(retained, current)
        assert.equal(candidate, next.meta)
        if (readmitted) ownerRejected = false
        if (outcome === 'cancelled-after-staging') controller.abort()
        return outcome === 'download-failed' ? { ok: false } : { ok: true, ready: next, prepared }
      },
      revalidateMacArchive: async () => next.archive,
      MACOS_UPDATE_ZIP,
      SquirrelSourceVerificationRetry,
      SquirrelPreparationProbeRetry,
      SquirrelPreparationChanged,
      resolveDesktopConfig: () => ({ buildNumber: '0' }),
      verifyUpdateApplication: async (source: string, meta: unknown) => {
        assert.equal(source, '/native/standby')
        assert.equal(meta, next.meta)
        events.push('verified standby ZIP')
        if (outcome === 'zip-verification-failed') throw new Error('Invalid publisher')
      },
      assertSquirrelPreparationSpace() {},
      newMacInstallation: (port: SuccessorUpdater) => {
        port.setFeedURL({
          url: 'local',
          ...(interactive ? { headers: { [SQUIRREL_INTERACTION_HEADER]: '1' } } : {}),
        })
        port.checkForUpdates()
        return pending
      },
      SUCCESSOR_HANDOFF_FILE: 'squirrel.pending.json',
      ActivationCandidateChanged,
      authorizeActivation: async () => {
        if (outcome === 'successor-conflict') throw new ActivationCandidateChanged('rejected')
        return () => {}
      },
      revokeMacCandidate: async (meta: typeof next.meta) => {
        assert.equal(meta, next.meta)
        events.push('revoke D')
        return { ok: false, errorFallback: 'activation_candidate_changed' }
      },
      retryUpdate,
      squirrelPreparedDevice: (copy?: { device: number }) => copy?.device,
      mutateMacRecord: () => (operation: () => void) => operation(),
      stagedInstallerPath: installer,
      preparedApplicationDirectory: workspace,
      readyStatePath: readyPath,
      removeStaleInstaller: (path: string) => {
        if (outcome === 'missing-archive-during-cleanup') rmSync(next.archive.path)
        rmSync(path)
      },
      rmSync,
      rmdirSync,
      existsSync,
      lstatSync,
      process,
      SQUIRREL_HANDOFF_LOCK: 'squirrel-handoff.lock',
      Buffer,
      readRecord,
      READY_STATE_LIMIT: 64 * 1024,
      writeReadyState(ready: typeof current, nextSlot: boolean) {
        assert.equal(nextSlot, !alternate)
        if (outcome === 'write-refused') throw new Error('could not write standby')
        writeJson(readyPath(nextSlot), ready)
        if (outcome === 'another-ready-record') {
          writeJson(readyPath(nextSlot), { ...ready, at: 99 })
          throw new Error('standby changed')
        }
        if (outcome === 'write-failed') throw new Error('standby flush failed')
      },
      logUpdateEvent() {},
      logUpdateLine() {},
      UpdateVerifyError: class extends Error {},
      UpdateArchiveLimitError: class extends Error {},
    }
    runInNewContext(
      updaterFunctions([
        'updateCandidateEligible',
        'prepareMacSuccessor',
        'captureSuccessorFiles',
        'macZipSourceVerifier',
        'discardUnselectedSuccessor',
      ]),
      environment
    )
    const result = await exports.prepareMacSuccessor(
      next.meta,
      () => {},
      () => {},
      controller.signal,
      () => !controller.signal.aborted,
      interactive
    )
    assert.equal(writabilityChecks, outcome === 'ordinary-writability-delayed' ? 2 : 1)
    const selected =
      outcome === 'promoted' ||
      outcome === 'rotated' ||
      outcome === 'zip-promoted' ||
      outcome.startsWith('ordinary-') ||
      (withdrawn && outcome !== 'interactive-proof-lost' && outcome !== 'interactive-exhausted')
    if (interactive) {
      assert.equal(events.filter((event) => event === 'interactive factory').length, 1)
      assert.equal(events.filter((event) => event === 'native checked').length, 1)
      assert.equal(events.filter((event) => event === 'disposed standby').length, selected ? 0 : 1)
      if (outcome === 'interactive-exhausted') assert.equal(probeAttempts, 3)
    }
    if (delayedBinding) assert.equal(probeAttempts, 2)
    if (delayedRecheck || delayedPromotion) assert.equal(promotionChecks, 2)
    if (outcome.startsWith('ordinary-'))
      assert.equal(events.filter((event) => event === 'native checked').length, 1)
    assert.equal(events.includes('verified standby ZIP'), zip)
    assert.equal(result.ok, selected, outcome)
    assert.equal(events.includes('revoke D'), outcome === 'successor-conflict')
    if (outcome === 'successor-conflict')
      assert.equal(result.errorFallback, 'activation_candidate_changed')
    if (outcome === 'interactive-proof-lost')
      assert.equal(result.errorFallback, 'preparation_restart_required')
    assert.deepEqual(
      JSON.parse(readFileSync(readyPath(environment.activeReadyAlternate), 'utf8')),
      selected || outcome === 'active-references-D' ? next : current,
      outcome
    )
    assert.equal(environment.squirrel, selected ? pending : active, outcome)
    assert.equal(events.includes('detach B'), selected, outcome)
    assert.equal(environment.successorPreparing, false, outcome)
    const keepNext =
      selected ||
      [
        'publication-uncertain',
        'another-ready-record',
        'standby-references-D',
        'active-references-D',
        'different-publisher',
        'changed-ZIP',
        'release-failed',
        'invalid-sidecar',
      ].includes(outcome)
    for (const path of [next.path, next.archive.path])
      assert.equal(existsSync(path), keepNext, outcome)
    if (outcome === 'native-failed') {
      assert.deepEqual(readdirSync(prepared.workspace).sort(), [
        'squirrel-handoff.lock',
        'squirrel.pending.json',
      ])
    } else assert.equal(existsSync(prepared.workspace), keepNext, outcome)
    assert.equal(
      existsSync(readyPath(!alternate)),
      selected ||
        [
          'publication-uncertain',
          'another-ready-record',
          'standby-references-D',
          'write-refused',
        ].includes(outcome),
      outcome
    )
    if (outcome === 'write-refused')
      assert.deepEqual(JSON.parse(readFileSync(readyPath(!alternate), 'utf8')), other)
    for (const path of [current.path, current.archive.path, readyPath(alternate)])
      assert.ok(existsSync(path), outcome)
  }
})

test('interactive successor refuses background work, unconfirmed withdrawal, unvalidated candidates and older hosts before staging', async () => {
  for (const reason of [
    'background',
    'background probe unavailable',
    'manual probe unavailable',
    'not-withdrawn',
    'unvalidated',
    'legacy',
    'no-probe',
    'no-grant',
  ]) {
    const probeUnavailable = reason.endsWith('probe unavailable')
    let probes = 0
    const logs: string[] = []
    const current = { id: 'withdrawn', version: '1', build_number: '2' }
    const next = { id: 'next', version: '2', build_number: '3' }
    const prepare = runInNewContext(
      updaterFunctions(['updateCandidateEligible', 'prepareMacSuccessor']) +
        '\nprepareMacSuccessor',
      {
        exports: {},
        squirrel: {},
        successorPreparing: false,
        readRetainedMacPreparation: () => ({ meta: current }),
        macInstallationWritability: () => {
          probes++
          return probeUnavailable ? undefined : false
        },
        isNewerRelease: () => true,
        logUpdateLine: (_log: unknown, line: string) => logs.push(line),
        macLaunchObserver: {
          supportsInstallAdmission: () => reason !== 'no-grant',
          prepareSuccessor() {},
          ...(reason === 'legacy' ? {} : { prepareInteractiveSuccessor() {} }),
          ...(reason === 'no-probe' ? {} : { privilegedPreparation() {} }),
        },
        isUpdateRejected: (meta: unknown) => meta === current && reason !== 'not-withdrawn',
        rejectedUpdatePath: () => '/rejected.json',
        unpublishedRejections: new rejections.UnpublishedRejections(),
        readRecord() {},
        rejections: {
          load: () => ({ state: {} }),
          rejectedRevision: (_state: unknown, meta: unknown) =>
            meta === current && reason !== 'not-withdrawn' ? 'revision' : undefined,
        },
        previewCandidateValidated: (meta: unknown) => meta === next && reason !== 'unvalidated',
        previewCandidateAllowed: () => true,
        stageUpdate: () => assert.fail('no authority to stage the successor'),
      }
    )
    const result = await prepare(
      next,
      () => {},
      () => {},
      new AbortController().signal,
      () => true,
      !reason.startsWith('background')
    )
    assert.equal(result.ok, false, reason)
    assert.equal(result.errorFallback, 'preparation_failed', reason)
    assert.equal(probes, probeUnavailable ? 2 : reason === 'no-grant' ? 0 : 1, reason)
    assert.equal(
      logs.some((line) => line.includes('writability is unavailable')),
      probeUnavailable
    )
  }
})

test('cold-start selection follows the canonical handoff across a staged but uncommitted promotion', (t) => {
  const cache = mkdtempSync(join(tmpdir(), 'update-slots-'))
  t.after(() => rmSync(cache, { recursive: true, force: true }))
  let alternate = false
  let selectedIsRejected = false
  let liveOwner = true
  let nativeProof: boolean | undefined = true
  let readError: Error | undefined
  const installation = { installationRequested: false }
  const exports: Record<string, Function> = {}
  const path = (meta: { id: string; artifact_kind?: string }) =>
    join(cache, meta.id + (meta.artifact_kind === MACOS_UPDATE_ZIP ? '.zip' : '.dmg'))
  const directory = (meta: { id: string }) => path(meta) + '.prepared'
  runInNewContext(
    updaterFunctions([
      'readReadyState',
      'readStagedRecord',
      'readRetainedMacPreparation',
      'observeRetainedMacPreparation',
      'canPrepareMacSuccessor',
      'readyStatePath',
      'selectedReadyAlternate',
      'writeReadyState',
    ]) + '\nexports.writeReadyState = writeReadyState',
    {
      exports,
      join,
      writeJson,
      MACOS_UPDATE_ZIP,
      MACOS_PLATFORM: 'darwin',
      process: { platform: 'darwin' },
      activeReadyAlternate: undefined,
      squirrelHandoffPath: () => '/canonical',
      readSquirrelHandoff: () => (alternate ? { alternate } : {}),
      READY_STATE_FILE: 'ready.json',
      ALTERNATE_READY_STATE_FILE: 'ready.next.json',
      candidateStateDirectory: () => cache,
      isUpdateRejected: () => selectedIsRejected,
      macHandoffReady: () => liveOwner && !installation.installationRequested,
      squirrel: installation,
      macLaunchObserver: { supportsInstallAdmission: () => true, prepareSuccessor() {} },
      retryableSquirrelObservation,
      macArchiveReady: (staged: { meta: { id: string } }, expected: { id: string }) =>
        staged.meta.id === expected.id,
      macNativePreparationProof: () => nativeProof,
      stagedInstallerPath: path,
      preparedApplicationDirectory: directory,
      readFileSync: (path: string) => {
        if (readError) throw readError
        return readFileSync(path, 'utf8')
      },
      existsSync,
      statSync,
    }
  )
  for (const id of ['B', 'D']) {
    const meta = {
      id,
      sha512: '0'.repeat(128),
      file_size: 1,
      ...(id === 'D' ? { artifact_kind: MACOS_UPDATE_ZIP } : {}),
    }
    const archive = {
      path: id === 'D' ? path(meta) : join(directory(meta), 'application.zip'),
      size: 1,
      sha512: meta.sha512,
    }
    mkdirSync(directory(meta))
    writeFileSync(archive.path, id)
    writeFileSync(path(meta), id)
    exports.writeReadyState({ meta, archive, path: path(meta) }, id === 'D')
  }
  assert.equal(exports.readReadyState().meta.id, 'B')
  selectedIsRejected = true
  for (let attempt = 0; attempt < 4; attempt++) {
    assert.equal(exports.readReadyState(), null)
    assert.equal(exports.readRetainedMacPreparation()?.meta.id, 'B')
  }
  assert.equal(exports.readRetainedMacPreparation({ id: 'D' }), null)
  assert.equal(exports.canPrepareMacSuccessor(), true)
  nativeProof = undefined
  assert.equal(exports.canPrepareMacSuccessor(), undefined)
  assert.equal(exports.readRetainedMacPreparation(), null)
  nativeProof = false
  assert.equal(exports.canPrepareMacSuccessor(), false)
  nativeProof = true
  readError = Object.assign(new Error('staged record read interrupted'), { code: 'EINTR' })
  assert.equal(exports.canPrepareMacSuccessor(), undefined)
  readError = new SyntaxError('invalid staged record')
  assert.equal(exports.canPrepareMacSuccessor(), false)
  readError = undefined
  installation.installationRequested = true
  assert.equal(exports.canPrepareMacSuccessor(), false)
  assert.equal(exports.readRetainedMacPreparation(), null)
  installation.installationRequested = false
  liveOwner = false
  assert.equal(exports.readRetainedMacPreparation(), null)
  assert.equal(exports.readReadyState(), null)
  selectedIsRejected = false
  alternate = true
  assert.equal(exports.readReadyState().meta.id, 'D')
})

test('a failed successor download preserves the rejected owner and its archive through cache cleanup', async (t) => {
  const cache = mkdtempSync(join(tmpdir(), 'update-successor-'))
  t.after(() => rmSync(cache, { recursive: true, force: true }))
  const dmg = (meta: { id: string }) => join(cache, `scholarseed-${meta.id}.dmg`)
  const directory = (meta: { id: string }) => dmg(meta) + '.prepared'
  const b = { id: 'B' },
    d = { id: 'D', file_size: 1, sha512: 'verified' }
  const retained = { meta: b, path: dmg(b) }
  let proof: boolean | undefined
  for (const meta of [b, { id: 'obsolete' }]) {
    mkdirSync(directory(meta))
    writeFileSync(dmg(meta), meta.id)
    writeFileSync(join(directory(meta), 'application.zip'), meta.id)
  }
  const exports: Record<string, Function> = {}
  const noop = () => {}
  runInNewContext(
    updaterFunctions([
      'stageUpdate',
      'beginUpdateStep',
      'pruneUpdateArtifacts',
      'discardPreparedApplications',
      'ensureMacUpdateSpace',
    ]),
    {
      exports,
      MACOS_PLATFORM: 'darwin',
      process: { platform: 'darwin' },
      macPrepared: {},
      macArchiveReady: () => false,
      MACOS_UPDATE_ZIP,
      samePreviewArtifact,
      macHandoffCommitted: () => true,
      readReadyState: () => null,
      readRetainedMacPreparation: (meta: unknown) => (meta === b && proof ? retained : null),
      observeRetainedMacPreparation: (meta: unknown) =>
        proof === undefined ? undefined : meta === b && proof ? retained : null,
      getDownloadInfo: async () => d,
      ActivationCandidateChanged,
      preparedIdentity: (meta: { id: string }) => meta.id,
      updateCacheDir: () => cache,
      stagedInstallerPath: dmg,
      preparedApplicationDirectory: directory,
      removeUpdateArtifact: async (path: string) => rmSync(path, { recursive: true }),
      join,
      basename,
      readdirSync,
      rmSync,
      rmdirSync,
      planUpdatePrune,
      updateArtifactKind,
      pruneInactiveMacCache: noop,
      logUpdateEvent: noop,
      assertDownloadSpace: noop,
      logTiming: noop,
      retryUpdate,
      downloadWithProgress: async (_url: unknown, destination: string) =>
        writeFileSync(destination, 'D'),
      sha512OfFile: async () => 'damaged',
      downloadResumable: () => false,
    }
  )
  const stage = () => exports.stageUpdate(d, noop, noop, new AbortController().signal, retained)
  assert.equal((await stage()).errorFallback, 'preparation_failed')
  proof = false
  assert.equal((await stage()).errorFallback, 'activation_recovery_required')
  assert.equal(existsSync(directory({ id: 'obsolete' })), true)
  proof = true
  const result = await stage()
  assert.equal(result.ok, false)
  assert.match(result.error, /SHA-512/)
  assert.equal(readFileSync(dmg(b), 'utf8'), 'B')
  assert.equal(readFileSync(join(directory(b), 'application.zip'), 'utf8'), 'B')
  assert.equal(existsSync(dmg(d)), false)
  assert.equal(existsSync(directory({ id: 'obsolete' })), false)
})

test(
  'ZIP staging discards corrupt bytes and hashes the corrected download exactly once',
  {
    skip: process.platform !== 'darwin',
  },
  async (t) => {
    const cache = mkdtempSync(join(tmpdir(), 'zip-stage-'))
    t.after(() => rmSync(cache, { recursive: true, force: true }))
    const bytes = Buffer.from(
      zipSync(
        {
          'ScholarSeed.app/': new Uint8Array(),
          'ScholarSeed.app/Contents/Info.plist': Buffer.from('fixture'),
        },
        { level: 0 }
      )
    )
    const candidate = {
      id: 'zip',
      artifact_kind: MACOS_UPDATE_ZIP,
      file_size: bytes.length,
      version: '0.3.2',
      build_number: '202611240001',
      sha512: crypto.createHash('sha512').update(bytes).digest('hex'),
    }
    const path = join(
      cache,
      stagedInstallerName(candidate.version, candidate.build_number, 'darwin', true)
    )
    const damaged = Buffer.from(bytes)
    damaged[0] ^= 1
    let selected = candidate
    let publications = 0
    let componentResult: 'unused' | 'success' | 'failure' | 'abort' = 'unused'
    const componentFallbacks: object[] = []
    let fullDownloads = 0
    let expiredUrls: 'none' | 'first' | 'both' | 'changed' = 'none'
    let refreshes = 0
    let rejectMetadata: 'initial' | 'renewal' | undefined
    let budgetChecks = 0
    let diskFull = false
    let reclaimed = 0
    const controller = new AbortController()
    // A complete cached file is reused by the downloader until verification removes it.
    writeFileSync(path, damaged)
    const hashes = t.mock.method(crypto, 'createHash')
    syncBuiltinESMExports()
    t.after(() => {
      hashes.mock.restore()
      syncBuiltinESMExports()
    })
    const stage = runInNewContext(
      updaterFunctions([
        'stageUpdate',
        'beginUpdateStep',
        'ensureMacUpdateSpace',
        'downloadResumable',
        'sha512OfFile',
        'removeStaleInstaller',
      ]) + '\nstageUpdate',
      {
        PreparedArchive,
        PublishedZipDigestMismatch,
        exports: {},
        app: { getVersion: () => '0.4.1' },
        process,
        MACOS_PLATFORM: 'darwin',
        MACOS_UPDATE_ZIP,
        macPrepared: null,
        activeReadyAlternate: undefined,
        readReadyState: () => null,
        observeRetainedMacPreparation: () => retained,
        macHandoffCommitted: () => false,
        getDownloadInfo: (
          id: string,
          _log: unknown,
          _signal: unknown,
          expected: typeof candidate,
          forDownload: boolean = false
        ) => {
          assert.equal(id, selected.id)
          assert.equal(expected, selected)
          if (rejectMetadata === (forDownload ? 'initial' : 'renewal'))
            throw new ActivationCandidateChanged('Withdrawn preview candidate')
          if (!forDownload) refreshes++
          return {
            ...selected,
            ...(!forDownload && expiredUrls === 'changed'
              ? { file_size: selected.file_size + 1 }
              : {}),
            download_url: `data:application/zip;base64,${bytes.toString('base64')}`,
            ...(componentResult === 'unused'
              ? {}
              : { macos_zip_components: { signed: 'ephemeral' } }),
          }
        },
        samePreviewArtifact,
        assertSquirrelArchiveSize,
        UpdateArchiveLimitError,
        UpdateVerifyError: class extends Error {},
        stagedInstallerPath: () => path,
        preparedApplicationDirectory: () => path + '.prepared',
        basename,
        dirname,
        join,
        desktopDirectoryNative: () => ({}),
        updateCacheDir: () => cache,
        inactiveMacCache: () => null,
        updateArtifactKind,
        mkdirSync,
        rmSync,
        statSync,
        existsSync,
        removeUpdateArtifact: (workspace: string) =>
          rmSync(workspace, { recursive: true, force: true }),
        discardPreparedApplications() {},
        pruneInactiveMacCache() {},
        pruneUpdateArtifacts() {},
        assertDownloadSpace: (...args: Parameters<typeof assertDownloadSpace>) => {
          budgetChecks++
          if (diskFull)
            throw Object.assign(new Error('cache occupies download space'), { code: 'ENOSPC' })
          assertDownloadSpace(...args)
        },
        reclaimMacComponentCache(_native: unknown, directory: string) {
          assert.equal(directory, join(cache, 'mac-components'))
          reclaimed++
          diskFull = false
        },
        retryUpdate,
        UpdateTransportError,
        ActivationCandidateChanged,
        downloadWithProgress: (...args: Parameters<typeof downloadWithProgress>) => {
          fullDownloads++
          if (expiredUrls !== 'none' && (expiredUrls === 'both' || refreshes === 0))
            throw new UpdateTransportError(403)
          return downloadWithProgress(...args)
        },
        async rebuildMacUpdateZip({
          destination,
          expected,
        }: {
          destination: string
          expected: typeof candidate
        }) {
          assert.equal(expected.sha512, selected.sha512)
          if (componentResult === 'abort') controller.abort()
          if (componentResult !== 'success') {
            await componentStep('download', () => {
              throw new TypeError(
                'fetch failed for https://updates.example/object?signature=secret'
              )
            })
          }
          writeFileSync(destination, bytes)
          return { downloadedBytes: bytes.length, reusedBytes: 0 }
        },
        createHash: hashes,
        createReadStream,
        InstallationProgress,
        writeReadyState() {
          publications++
        },
        persistUpdateLog() {},
        macComponentDiagnostic,
        logUpdateEvent(_log: unknown, fields: { event: string }) {
          if (fields.event === 'zip-components-fallback')
            componentFallbacks.push(JSON.parse(JSON.stringify(fields)))
        },
        logTiming() {},
      }
    )
    const corrupt = await stage(
      candidate,
      () => {},
      () => {}
    )
    assert.equal(corrupt.errorOrigin, 'download')
    assert.equal(corrupt.resumable, false)
    assert.equal(existsSync(path), false)
    hashes.mock.resetCalls()
    const fresh = await stage(
      candidate,
      () => {},
      () => {}
    )
    assert.equal(fresh.ok, true, fresh.error)
    assert.equal(fresh.ready.archive.sha512, candidate.sha512)
    assert.deepEqual(readFileSync(path), bytes)
    assert.equal(
      hashes.mock.calls.filter(({ arguments: [algorithm] }) => algorithm === 'sha512').length,
      1
    )

    const retained = { meta: { id: 'previous' }, path: join(cache, 'previous.zip') }
    writeFileSync(retained.path, 'previous')
    const standby = await stage(
      candidate,
      () => {},
      () => {},
      undefined,
      retained
    )
    assert.equal(standby.ok, true, standby.error)
    assert.equal(standby.ready.archive.path, path)
    assert.deepEqual(readdirSync(standby.prepared.workspace), [])
    assert.equal(publications, 1)
    assert.equal(readFileSync(retained.path, 'utf8'), 'previous')

    writeFileSync(path, damaged)
    selected = { ...candidate, sha512: crypto.createHash('sha512').update(damaged).digest('hex') }
    const malformed = await stage(
      selected,
      () => {},
      () => {}
    )
    assert.equal(malformed.errorOrigin, 'preparation')
    assert.match(malformed.error, /ZIP structure/)

    selected = candidate
    for (componentResult of ['success', 'failure', 'abort'] as const) {
      rmSync(path, { force: true })
      const before = fullDownloads
      const priorChecks = budgetChecks
      diskFull = true
      const result = await stage(
        candidate,
        () => {},
        () => {},
        controller.signal
      )
      assert.equal(fullDownloads - before, componentResult === 'failure' ? 1 : 0)
      assert.equal(budgetChecks - priorChecks, componentResult === 'failure' ? 2 : 0)
      if (componentResult === 'abort') {
        assert.equal(result.ok, false)
        assert.equal(existsSync(path), false)
      } else {
        assert.equal(result.ok, true, result.error)
        assert.equal(result.ready.archive.sha512, candidate.sha512)
        assert.equal('macos_zip_components' in result.ready.meta, false)
        assert.equal('download_url' in result.ready.meta, false)
      }
    }
    assert.equal(reclaimed, 1)
    assert.deepEqual(componentFallbacks, [
      {
        phase: 'download',
        event: 'zip-components-fallback',
        updateId: candidate.id,
        stage: 'download',
        errorCode: 'transfer-failed',
      },
    ])
    componentResult = 'failure'
    diskFull = false
    for (expiredUrls of ['first', 'both', 'changed'] as const) {
      rmSync(path, { force: true })
      refreshes = 0
      const before = fullDownloads
      const result = await stage(
        candidate,
        () => {},
        () => {},
        new AbortController().signal
      )
      assert.equal(result.ok, expiredUrls === 'first', String(result.error))
      assert.equal(refreshes, 1)
      assert.equal(fullDownloads - before, expiredUrls === 'changed' ? 1 : 2)
    }
    for (rejectMetadata of ['initial', 'renewal'] as const) {
      rmSync(path, { force: true })
      refreshes = 0
      expiredUrls = 'first'
      await assert.rejects(
        stage(
          candidate,
          () => {},
          () => {}
        ),
        ActivationCandidateChanged
      )
    }
  }
)

function fixture(
  failHelper: boolean | Error = false,
  failFinalGrant = false,
  writable: boolean | 'read-only' = true,
  zip: boolean | ((installation: InstallationProgress) => Promise<void>) = false,
  withHandoffLock: (guard: () => void) => void = (guard) => guard()
) {
  const events: string[] = []
  const nativeSpaceChecks: boolean[] = []
  let ready = false
  let committed = false
  const handoff: { current?: SquirrelHandoff } = {}
  const controller = new AbortController()
  const exports: Record<string, Function> = {}
  const prepared = {
    receipt: {
      get archive() {
        return staged.archive
      },
      matches: () => true,
      revalidate: async () => {
        events.push('revalidate')
        return staged.archive
      },
    },
  }
  let grants = 0
  let pendingVerification = false
  const authorize = async () => {
    events.push('grant')
    if (++grants === 2 && failFinalGrant) throw new Error('offline')
    return () => events.push('grant-guard')
  }
  const owner = {
    preparedCandidate: () => undefined,
    preparationProof(
      archive: unknown,
      identity: { candidate: string; buildNumber: string; version: string }
    ) {
      return this.matches(archive, identity)
    },
    matches: (
      _archive: unknown,
      identity: { candidate: string; buildNumber: string; version: string }
    ) =>
      ready &&
      identity.candidate === staged.meta.id &&
      identity.buildNumber === staged.meta.build_number &&
      identity.version === staged.meta.version,
    get committed() {
      return committed
    },
    get ready() {
      return ready
    },
    dispose: () => {},
    canRetrySourceVerification: () => pendingVerification,
    prepare: async (
      _archive: unknown,
      _identity: unknown,
      authorize: Function,
      allowInteraction: boolean,
      mayReplace?: (current: SquirrelHandoff) => boolean,
      verifySource?: (source: string) => Promise<void>
    ) => {
      if (ready) return
      if (!committed) {
        events.push('helper')
        const guard = await authorize()
        if (handoff.current && !mayReplace?.(handoff.current)) throw new Error('handoff exists')
        withHandoffLock(guard)
        committed = true
      }
      if (failHelper) throw failHelper instanceof Error ? failHelper : new Error('native refused')
      try {
        await verifySource?.('/native/unpacked')
      } catch (error) {
        pendingVerification = error instanceof SquirrelSourceVerificationRetry
        throw error
      }
      pendingVerification = false
      ready = true
      events.push('ready')
    },
  }
  const staged = {
    meta: {
      id: 'candidate',
      version: '0.3.1',
      build_number: '202611100001',
      sha512: 'a'.repeat(128),
      ...(zip ? { artifact_kind: MACOS_UPDATE_ZIP } : {}),
    },
    archive: {},
  }
  const progress: { phase: string; installation?: { step: string } }[] = []
  class UpdateVerifyError extends Error {
    readonly kind = 'notarization-indeterminate'
  }
  let checks = 0
  const environment = {
    exports,
    process: { platform: 'darwin' },
    MACOS_PLATFORM: 'darwin',
    MACOS_UPDATE_ZIP,
    NO_STAGED_UPDATE: 'No staged update',
    macLaunchObserver: { supportsInstallAdmission: () => true },
    InstallationProgress,
    commitWithActivation,
    retryUpdate,
    assertSquirrelPreparationSpace: () => {
      nativeSpaceChecks.push(false)
      if (failFinalGrant && ready) throw new Error('ENOSPC')
    },
    assertSquirrelInstallSpace: () => nativeSpaceChecks.push(true),
    readReadyState: () => staged,
    readStagedRecord: () => staged,
    updateCandidateEligible: () => true,
    previewCandidateAllowed: () => true,
    rejectedUpdatePath: () => '/unused-rejections.json',
    unpublishedRejections: new rejections.UnpublishedRejections(),
    readRecord,
    rejections: { load: () => ({ state: [] }), rejectedRevision: rejections.rejectedRevision },
    preparedIdentity: (meta: { id: string }) => meta.id,
    authorizeActivation: authorize,
    macInstallationWritability: () => writable,
    app: { getVersion: () => '0.3.1' },
    Date,
    macPrepared: prepared,
    squirrel: owner,
    macLaunchCleanup: undefined,
    macHandoffCommitted: () => committed,
    macHandoffReady: () => ready,
    logTiming: () => {},
    logUpdateLine: () => {},
    logUpdateEvent: () => {},
    persistUpdateLog: () => {},
    updateLog: undefined,
    discardOnTerminalSquirrelFailure: () => {},
    ActivationCandidateChanged,
    ActivationPolicyChanged,
    SquirrelPreparationChanged,
    SquirrelPreparationProbeRetry,
    SquirrelPreparationRequiresUser,
    SquirrelAuthorizationCancelled,
    SquirrelHandoffConflict,
    retryableSquirrelObservation,
    transientUpdateFailure,
    PreparedArtifactChangedError: class extends Error {},
    UpdateVerifyError,
    SquirrelSourceVerificationRetry,
    resolveDesktopConfig: () => ({}),
    verifyUpdateApplication: async (
      source: string,
      _meta: unknown,
      _config: unknown,
      _log: unknown,
      installation: InstallationProgress
    ) => {
      assert.equal(source, '/native/unpacked')
      events.push('verify-zip')
      if (typeof zip === 'function') return zip(installation)
      if (++checks === 1) throw new UpdateVerifyError('notarization timed out')
    },
    UpdateArchiveLimitError: class extends Error {},
  }
  runInNewContext(
    updaterFunctions([
      'prepareMacUpdate',
      'mutateMacRecord',
      'macHandoffReplacement',
      'macZipSourceVerifier',
      'revalidateMacArchive',
      'installStagedUpdate',
      'macArchiveReady',
      'macPreparationReady',
      'macNativePreparationProof',
      'macRestartReadiness',
    ]),
    environment
  )
  const prepare = (allowInteraction = false, startup?: unknown, signal = controller.signal) =>
    exports.prepareMacUpdate(
      staged.meta.id,
      (value: (typeof progress)[number]) => progress.push(value),
      () => {},
      signal,
      startup,
      allowInteraction
    )
  const install = () =>
    exports.installStagedUpdate(
      (value: (typeof progress)[number]) => progress.push(value),
      () => {},
      undefined,
      authorize,
      async () => {
        assert.equal(ready, true)
        events.push('quiesce-and-context')
        return () => events.push('discard-context')
      }
    )
  return { prepare, install, events, progress, nativeSpaceChecks, handoff, environment }
}

for (const journal of ['legacy', 'pending', 'memory', 'superseded'] as const)
  for (const withdrawn of ['other', 'candidate'] as const)
    test(
      `primary preparation observes ${journal} revocation of ${withdrawn} under the native handoff lock`,
      { skip: !process.env.SCHOLARSEED_LEASE_LIBRARY },
      async (t) => {
        const native = createRequire(import.meta.url)(process.env.SCHOLARSEED_LEASE_LIBRARY!)
        const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'primary-preparation-')))
        t.after(() => rmSync(home, { recursive: true, force: true }))
        const registry = join(home, REGISTRY_DIRECTORY)
        const updates = join(home, 'updates')
        const rejected = join(updates, 'preview', 'rejected.json')
        const history = rejections.historyPath(rejected)
        const pending = rejections.pendingPath(rejected)
        const unpublishedRejections = new rejections.UnpublishedRejections()
        const writer = (directory: string, mode?: typeof SERIALIZED_WRITE) =>
          acquireDirectoryWriter(native, registry, directory, mode)
        const current = fixture(false, false, true, false, (guard) => {
          const handoff = writer(updates)
          try {
            handoff.withRecordLock('squirrel-handoff.lock', guard)
          } finally {
            handoff.close()
            assert.equal(existsSync(history), false)
            assert.equal(existsSync(pending), journal === 'pending')
          }
        })
        const staged = current.environment.readStagedRecord().meta
        const denied = { ...staged, id: withdrawn } as LatestVersionMeta
        Object.assign(current.environment, {
          readRecord,
          writeJson,
          rmSync,
          dirname,
          rejections,
          unpublishedRejections,
          validatedPreviewCandidates: new Map(),
          SERIALIZED_WRITE,
          REJECTED_STATE_LOCK: 'rejected.lock',
          previewUpdatesEnabled: () => true,
          previewCandidateAllowed: () => true,
          updateStateDirectory: () => updates,
          rejectedUpdatePath: () => rejected,
          desktopDirectoryWriter: writer,
          authorizeActivation: async () => {
            // The other publication arrives after the initial ready check, while the grant is in flight.
            if (journal === 'legacy')
              writeJson(rejected, { id: withdrawn, revision: crypto.randomUUID() })
            else if (journal === 'pending') {
              const publication = rejections.publication(
                rejected,
                rejections.reject([], denied),
                denied,
                readRecord
              )
              writeJson(pending, { ...publication.history, marker: publication.marker })
            } else unpublishedRejections.add(rejected, denied, () => journal === 'memory')
            return () => {}
          },
        })
        runInNewContext(
          updaterFunctions([
            'readReadyState',
            'isUpdateRejected',
            'readRejectedUpdate',
            'withRejectedRecordLock',
            'updateCandidateEligible',
            'revokeMacCandidate',
            'discardRejectedUpdate',
            'readAdmissionRejections',
            'writeRejectedUpdates',
            'persistRejectedUpdate',
            'publishUnrecordedRejections',
          ]),
          current.environment
        )
        const result = await current.prepare()
        assert.equal(result.ok, withdrawn === 'other', result.error)
        assert.equal(current.events.includes('ready'), withdrawn === 'other')
        if (withdrawn === 'candidate') {
          assert.equal(result.errorFallback, 'activation_candidate_changed')
          assert.equal(existsSync(history), journal === 'memory')
          assert.equal(existsSync(pending), journal === 'pending')
          assert.equal(unpublishedRejections.has(rejected, denied), false)
        }
      }
    )

test('a changed preview grant retains its policy conflict during primary preparation', async () => {
  const current = fixture()
  const conflict = new ActivationPolicyChanged()
  Object.assign(current.environment, {
    updateCandidateEligible: () => false,
    authorizeActivation: async () => () => {
      throw conflict
    },
    discardRejectedUpdate: (_meta: unknown, _log: unknown, error: ActivationCandidateChanged) => {
      assert.equal(error, conflict)
      assert.equal(error.evidence?.recorded, undefined)
    },
  })
  runInNewContext(updaterFunctions(['revokeMacCandidate']), current.environment)
  const result = await current.prepare()
  assert.equal(result.errorFallback, 'activation_candidate_changed')
  assert.equal(current.events.includes('ready'), false)
})

test('a primary preparation excluded by scope does not record an artifact refusal', async () => {
  const current = fixture()
  Object.assign(current.environment, {
    previewCandidateAllowed: () => false,
    discardRejectedUpdate: (_meta: unknown, _log: unknown, error: ActivationCandidateChanged) => {
      assert.equal(error.evidence?.policyChanged, true)
      assert.equal(error.evidence?.recorded, undefined)
    },
  })
  runInNewContext(updaterFunctions(['revokeMacCandidate']), current.environment)
  assert.equal((await current.prepare()).errorFallback, 'activation_candidate_changed')
  assert.equal(current.events.includes('ready'), false)
})

test('an older Squirrel framework stops primary preparation before starting a native request', async () => {
  const current = fixture()
  const logs: string[] = []
  Object.assign(current.environment, {
    macLaunchObserver: {},
    logUpdateLine: (_log: unknown, message: string) => logs.push(message),
  })
  assert.deepEqual(
    { ...(await current.prepare(true)) },
    { ok: false, errorFallback: 'preparation_failed' }
  )
  assert.ok(logs.some((message) => message.includes('native installation admission unavailable')))
  assert.deepEqual(current.events, [])
})

test('manual and background preparation both require current restoration evidence', async () => {
  const prior: SquirrelHandoff = {
    version: '0.3.1',
    buildNumber: '202611100001',
    candidate: 'candidate',
    state: 'installing',
    at: 1,
  }
  const evidence = { home: '/home', record: { bytes: Buffer.from(JSON.stringify(prior)) } }
  for (const [outcome, expectedChecks] of [
    ['restored', ['inspect', 'recheck']],
    ['background', ['inspect', 'recheck']],
    ['wrong-home', ['inspect']],
    ['withdrawn', ['inspect', 'recheck']],
    ['record-changed', ['inspect']],
  ] as const) {
    const current = fixture()
    current.handoff.current = prior
    const inspected: string[] = []
    let nativeProof = true
    let recordMatches = true
    const grant = current.environment.authorizeActivation
    const owner = current.environment.squirrel
    Object.assign(current.environment, {
      squirrel: null,
      autoUpdater: {},
      SquirrelInstallation: class {
        constructor(...args: unknown[]) {
          const replace = args[7] as (prior: SquirrelHandoff) => boolean
          return {
            ...owner,
            prepare: (...input: Parameters<typeof owner.prepare>) => {
              input[4] = replace
              return owner.prepare(...input)
            },
          }
        }
      },
      process: {
        platform: 'darwin',
        execPath: '/App.app/Contents/MacOS/ScholarSeed',
        getuid: () => 501,
      },
      decodeSquirrelHandoff,
      abandonedSquirrelRequest,
      dirname,
      resolve,
      realpathSync: (path: string) => path,
      systemCacheDir: () => '/cache',
      resolveDesktopConfig: () => ({ bundleId: 'fixture.bundle' }),
      desktopHome: () => '/home',
      squirrelHandoffPath: () => '/home/updates/squirrel.json',
      TERMINAL_RECORD_LIMITS: { handoff: 4096 },
      inspectFinishedSquirrelRequest: async (
        cache: string,
        bundle: string,
        app: string,
        captured: SquirrelHandoff
      ) => {
        assert.deepEqual(
          [cache, bundle, app, captured],
          ['/cache', 'fixture.bundle', '/App.app', prior]
        )
        inspected.push('inspect')
        return { request: {}, recheck: () => nativeProof }
      },
      qualifyMacRetry: (_: unknown, check: () => boolean) => {
        inspected.push('recheck')
        return check() ? { close() {} } : undefined
      },
      sameRecord: (_path: string, record: unknown) => record === evidence.record && recordMatches,
      authorizeActivation: async () => {
        if (outcome === 'withdrawn') nativeProof = false
        if (outcome === 'record-changed') recordMatches = false
        return grant()
      },
    })
    const startup = {
      admission: 'failed',
      evidence: { ...evidence, home: outcome === 'wrong-home' ? '/other' : evidence.home },
    }
    const result = await current.prepare(outcome !== 'background', startup)
    const permitted = outcome === 'restored' || outcome === 'background'
    assert.equal(result.ok, permitted, `${outcome}: ${result.error ?? ''}`)
    assert.equal(current.events.includes('grant'), true, outcome)
    assert.equal(current.events.includes('ready'), permitted, outcome)
    assert.deepEqual(inspected, expectedChecks, outcome)
  }
})

test('background preparation proves native readiness before activation can quiesce writers', async () => {
  const current = fixture()
  assert.equal((await current.install()).ok, false)
  assert.deepEqual(current.events, [])
  assert.equal((await current.prepare()).ok, true)
  assert.deepEqual(current.events, ['revalidate', 'helper', 'grant', 'grant-guard', 'ready'])
  assert.equal((await current.install()).ok, true)
  assert.deepEqual(current.events, [
    'revalidate',
    'helper',
    'grant',
    'grant-guard',
    'ready',
    'quiesce-and-context',
    'grant',
    'grant-guard',
  ])
  assert.equal(
    current.progress.find((value) => value.installation?.step === 'helper')?.phase,
    'preparing'
  )
  assert.equal(
    current.progress.find((value) => value.installation?.step === 'saving')?.phase,
    'installing'
  )
  assert.ok(current.progress.every((value) => value.installation?.step !== 'restarting'))
})

test('a ZIP ticket timeout permits retry without restarting native preparation or releasing the install gate', async () => {
  const current = fixture(false, false, true, true)
  const first = await current.prepare()
  assert.equal(first.errorFallback, 'install_notarization_indeterminate')
  assert.deepEqual(current.events, ['revalidate', 'helper', 'grant', 'grant-guard', 'verify-zip'])
  assert.equal((await current.install()).ok, false)
  assert.equal((await current.prepare()).ok, true)
  assert.deepEqual(current.events, [
    'revalidate',
    'helper',
    'grant',
    'grant-guard',
    'verify-zip',
    'verify-zip',
    'ready',
  ])
  assert.equal((await current.install()).ok, true)
  assert.deepEqual(current.events.slice(-3), ['quiesce-and-context', 'grant', 'grant-guard'])
})

test('pausing ZIP source verification keeps the bound request for manual retry and final authorization', async () => {
  const pause = new AbortController()
  let entered!: () => void
  const verifying = new Promise<void>((resolve) => {
    entered = resolve
  })
  const verifyApplication = runInNewContext(
    updaterFunctions(['verifyUpdateApplication']) + '\nverifyUpdateApplication',
    {
      UpdateVerifyError: class extends Error {},
      plistValue: () => {
        entered()
        // An interrupted command probe rejects with its own Error.
        return new Promise((_, reject) =>
          pause.signal.addEventListener(
            'abort',
            () => reject(new Error('command aborted: /usr/bin/plutil')),
            { once: true }
          )
        )
      },
    }
  )
  const current = fixture(false, false, true, async (installation) => {
    if (installation.signal !== pause.signal) return
    await verifyApplication('/native/unpacked', {}, {}, () => {}, installation, 'staged')
  })
  const background = current.prepare(false, undefined, pause.signal)
  await verifying
  pause.abort()
  const interrupted = await background
  assert.equal(interrupted.cancelled, true)
  assert.equal((await current.install()).ok, false)
  assert.equal((await current.prepare(true)).ok, true)
  assert.equal((await current.install()).ok, true)
  assert.deepEqual(current.events, [
    'revalidate',
    'helper',
    'grant',
    'grant-guard',
    'verify-zip',
    'verify-zip',
    'ready',
    'quiesce-and-context',
    'grant',
    'grant-guard',
  ])
})

test('native preparation refusal never quiesces product writers or persists a launch context', async () => {
  const current = fixture(true)
  const result = await current.prepare()
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.errorFallback, 'activation_recovery_required')
  assert.equal(current.events.includes('quiesce-and-context'), false)
  assert.equal(current.events.includes('discard-context'), false)
  assert.ok(current.progress.every((value) => value.phase === 'preparing'))
})

test('a denied private preparation keeps the original request until normal quit', async () => {
  const current = fixture(new SquirrelPreparationChanged('original private copy disappeared'))
  const result = await current.prepare(true)
  assert.equal(result.errorFallback, 'preparation_restart_required')
  assert.equal(current.events.includes('quiesce-and-context'), false)
})

test('a staged macOS update waits for explicit preparation when silent writability cannot be confirmed', async () => {
  for (const writable of [false, undefined]) {
    const current = fixture()
    Object.assign(current.environment, { macInstallationWritability: () => writable })
    const waiting = await current.prepare()
    assert.equal(waiting.ok, false)
    if (writable === undefined) {
      assert.equal(waiting.awaitingUser, undefined)
      assert.equal(waiting.errorFallback, 'preparation_probe_unavailable')
      Object.assign(current.environment, { macInstallationWritability: () => true })
      assert.equal((await current.prepare()).ok, true)
      continue
    }
    assert.equal(waiting.awaitingUser, true)
    assert.equal(waiting.errorFallback, undefined)
    assert.equal((await current.install()).ok, false)
    assert.deepEqual(current.events, [])

    assert.equal((await current.prepare(true)).ok, true)
    assert.deepEqual(current.events, ['revalidate', 'helper', 'grant', 'grant-guard', 'ready'])
  }
})

test('manual preparation on a read-only volume leaves the handoff untouched', async () => {
  const current = fixture(false, false, 'read-only')
  assert.equal((await current.prepare()).errorFallback, 'preparation_read_only_volume')
  assert.equal((await current.prepare(true)).errorFallback, 'preparation_read_only_volume')
  assert.deepEqual(current.events, [])
  assert.equal(current.handoff.current, undefined)
})

test('macOS reports native authorization cancellation as waiting and revalidates on manual retry', async () => {
  const current = fixture(new SquirrelAuthorizationCancelled())
  const waiting = await current.prepare(true)
  assert.equal(waiting.awaitingUser, true)
  assert.equal(waiting.errorFallback, undefined)
  assert.equal((await current.install()).ok, false)
  const owner = current.environment.squirrel!
  let probeFailed = true
  const readStagedRecord = current.environment.readStagedRecord
  Object.assign(current.environment, {
    readStagedRecord: (strict?: boolean) => {
      assert.equal(strict, true)
      if (probeFailed) throw Object.assign(new Error('temporarily unreadable'), { code: 'EIO' })
      return readStagedRecord()
    },
  })
  Object.assign(owner, {
    authorizationCancelled: true,
    canRetryAuthorization: () => true,
    prepare: async (
      _archive: unknown,
      _identity: unknown,
      authorize: () => Promise<() => void>
    ) => {
      const guard = await authorize()
      guard()
      throw new SquirrelAuthorizationCancelled()
    },
  })
  const automatic = await current.prepare()
  assert.equal(automatic.errorFallback, 'activation_recovery_required')
  const manual = await current.prepare(true)
  assert.equal(manual.awaitingUser, true)
  probeFailed = false
  assert.equal((await current.prepare(true)).awaitingUser, true)
  assert.equal(current.events.filter((event) => event === 'revalidate').length, 3)
})

test('the primary publication checks writability again before committing the native request', async () => {
  for (const writable of [undefined, false]) {
    const current = fixture()
    const owner = current.environment.squirrel
    let probes = 0
    Object.assign(current.environment, {
      macInstallationWritability: () => (++probes === 2 ? writable : true),
    })

    const refused = await current.prepare()
    assert.equal(refused.ok, false)
    if (writable === undefined) {
      assert.equal(refused.errorFallback, 'preparation_probe_unavailable')
    } else {
      assert.equal(refused.awaitingUser, true)
      assert.equal(refused.errorFallback, undefined)
    }
    assert.equal(current.environment.macHandoffCommitted(), false)
    assert.deepEqual(current.events, ['revalidate', 'helper', 'grant'])
    assert.equal((await current.install()).ok, false)

    Object.assign(current.environment, { squirrel: owner })
    assert.equal((await current.prepare()).ok, true)
    assert.deepEqual(current.events.slice(3), [
      'revalidate',
      'helper',
      'grant',
      'grant-guard',
      'ready',
    ])
  }
})

test('silent preparation checks the canonical application and its containing directory', () => {
  const writes: string[] = []
  let denied: string | undefined
  let code = 'EACCES'
  const writable = runInNewContext(
    updaterFunctions(['macInstallationWritability']) + '\nmacInstallationWritability',
    {
      process: { execPath: '/Alias.app/Contents/MacOS/ScholarSeed' },
      fsConstants: { W_OK: 2 },
      dirname,
      resolve,
      retryableSquirrelCopyObservation,
      realpathSync: (path: string) => {
        assert.equal(path, '/Alias.app')
        return '/Applications/ScholarSeed.app'
      },
      accessSync: (path: string, mode: number) => {
        assert.equal(mode, 2)
        writes.push(path)
        if (path === denied) throw Object.assign(new Error('Access check failed'), { code })
      },
    }
  )
  assert.equal(writable(), true)
  assert.deepEqual(writes, ['/Applications/ScholarSeed.app', '/Applications'])
  for (const path of writes.slice()) {
    denied = path
    for (code of ['EACCES', 'EPERM']) assert.equal(writable(), false)
    code = 'EROFS'
    assert.equal(writable(), 'read-only')
    code = 'EINTR'
    assert.equal(writable(), undefined)
  }
  denied = undefined
  assert.equal(writable(), true)
})

test('failed final authorization consumes no launch context and cannot report handoff success', async () => {
  const current = fixture(false, true)
  assert.equal((await current.prepare()).ok, true)
  assert.equal((await current.install()).ok, false)
  assert.equal(current.events.at(-1), 'discard-context')
})

test('retry after authorization failure budgets only remaining space for a matching native preparation', async () => {
  const current = fixture(false, true)
  assert.equal((await current.prepare()).ok, true)
  assert.equal((await current.install()).ok, false)
  assert.equal((await current.install()).ok, true)
  assert.deepEqual(current.nativeSpaceChecks, [false, true, true])
  assert.equal(current.events.filter((event) => event === 'helper').length, 1)
})

test('macOS preparation budgets cache, candidate and installation on their respective volumes', async () => {
  const requirements: Array<[string, bigint]> = []
  const devices: Record<string, number> = { '/cache': 1, '/support': 1, '/Applications': 1 }
  const { prepare, install } = runInNewContext(
    updaterFunctions([
      'assertSquirrelPreparationSpace',
      'assertSquirrelInstallSpace',
      'ensureMacUpdateSpace',
    ]) + '\n({ prepare: assertSquirrelPreparationSpace, install: assertSquirrelInstallSpace })',
    {
      process: { execPath: '/Applications/ScholarSeed.app/Contents/MacOS/ScholarSeed' },
      app: { getPath: () => '/support' },
      dirname,
      resolve,
      systemCacheDir: () => '/cache',
      statSync: (path: string) => ({ dev: devices[path] }),
      squirrelPreparedDevice: (candidate?: { dev: number }) => candidate?.dev,
      assertUpdateSpace: (path: string, bytes: bigint) => requirements.push([path, bytes]),
    }
  )
  await prepare({ size: 40 }, 100, false, '/cache/download.zip')
  install(100, { dev: 1 })
  assert.deepEqual(requirements.splice(0), [['/cache', 240n]])
  devices['/Applications'] = 2
  await prepare({ size: 40 }, 100, false, '/cache/download.zip')
  assert.deepEqual(requirements.splice(0), [
    ['/cache', 240n],
    ['/Applications', 100n],
  ])
  devices['/support'] = 3
  await prepare({ size: 40 }, 100, false, '/cache/download.zip')
  assert.deepEqual(requirements.splice(0), [
    ['/cache', 140n],
    ['/support', 100n],
    ['/Applications', 100n],
  ])
  await prepare({ size: 40 }, 100, true, '/cache/download.zip')
  assert.deepEqual(requirements.splice(0), [
    ['/cache', 140n],
    ['/Applications', 100n],
  ])
  install(100, { dev: 3 })
  install(100)
  assert.deepEqual(requirements, [
    ['/Applications', 100n],
    ['/Applications', 100n],
  ])
})

test('native preparation under disk pressure reclaims only a cache on the affected volume', async () => {
  const devices: Record<string, number> = { '/cache': 1, '/support': 1, '/Applications': 2 }
  let full = '/cache'
  const checks: string[] = []
  const prepare = runInNewContext(
    updaterFunctions(['assertSquirrelPreparationSpace', 'ensureMacUpdateSpace']) +
      '\nassertSquirrelPreparationSpace',
    {
      process: { execPath: '/Applications/ScholarSeed.app/Contents/MacOS/ScholarSeed' },
      app: { getPath: () => '/support' },
      dirname,
      resolve,
      join,
      desktopDirectoryNative: () => ({}),
      inactiveMacCache: () => null,
      AbortController,
      systemCacheDir: () => '/cache',
      statSync: (path: string) => ({ dev: devices[path] }),
      assertUpdateSpace(path: string) {
        checks.push(path)
        if (path === full) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
      },
      reclaimMacComponentCache(_native: unknown, directory: string) {
        assert.equal(directory, '/cache/mac-components')
        checks.push('reclaim')
        full = ''
      },
    }
  )
  await prepare({ size: 100 }, 100, false, '/cache/download.zip')
  assert.deepEqual(checks.splice(0), ['/cache', 'reclaim', '/cache', '/Applications'])
  full = '/Applications'
  await assert.rejects(() => prepare({ size: 100 }, 100, false, '/cache/download.zip'), {
    code: 'ENOSPC',
  })
  assert.deepEqual(checks, ['/cache', '/Applications'])
})

test('normal quit cancels pre-handoff preparation and waits for its cleanup', async () => {
  const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
  const index = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true)
  let callback: ts.Expression | undefined
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(index) === 'app.on' &&
      node.arguments[0]?.getText(index) === "'before-quit'"
    )
      callback = node.arguments[1]
    else ts.forEachChild(node, visit)
  }
  visit(index)
  assert.ok(callback)
  let finishPreparation!: () => void
  const preparation = new Promise<void>((resolve) => {
    finishPreparation = resolve
  })
  let finishQuit!: () => void
  const quit = new Promise<void>((resolve) => {
    finishQuit = resolve
  })
  const abort = new AbortController()
  const events: string[] = []
  abort.signal.addEventListener('abort', () => events.push('abort'), { once: true })
  const beforeQuit = runInNewContext(
    ts.transpileModule(`(${callback.getText(index)})`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText,
    {
      runtimePreparation: undefined,
      macInstallCommit: preparation,
      updateInstallAbort: abort,
      updater: { macHandoffCommitted: () => false },
      updateRestartRequested: false,
      updateInstallBlockingSince: null,
      updateInstallationInProgress: true,
      browserVaultIpc: undefined,
      browserVault: undefined,
      logWindowLifecycle: () => {},
      backendQuitFinished: false,
      backendQuitPending: false,
      backgroundUpdateTimerStopped: false,
      preferenceQuiescence: { prepare: () => events.push('preferences') },
      updatePreparation: { running: false },
      finishApplicationShutdown: () => events.push('shutdown'),
      setImmediate,
      app: { quit: finishQuit },
    }
  )
  beforeQuit({ preventDefault: () => events.push('prevent') })
  assert.deepEqual(events, ['abort', 'prevent'])
  events.push('cleanup')
  finishPreparation()
  await quit
  assert.deepEqual(events, ['abort', 'prevent', 'cleanup', 'preferences', 'shutdown'])
})

test('a newer independently opened App cannot acknowledge another or unbound installation transaction', async () => {
  const entry = parsed.statements.find(
    (statement) =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === 'macStartupAdmission'
  )!
  for (const target of [undefined, '/Applications/Other.app', '/Applications/ScholarSeed.app']) {
    const exports: Record<string, Function> = {}
    const handoff = { nativeRequest: target ? { target: { path: target } } : undefined }
    runInNewContext(
      ts.transpileModule(entry.getText(parsed), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText,
      {
        exports,
        process: {
          platform: 'darwin',
          getuid: () => 501,
          execPath: '/Applications/Alias.app/Contents/MacOS/ScholarSeed',
        },
        MACOS_PLATFORM: 'darwin',
        app: { isPackaged: true, getVersion: () => '0.3.1' },
        resolve,
        dirname,
        realpathSync: (path: string) => {
          assert.equal(path, '/Applications/Alias.app')
          return '/Applications/ScholarSeed.app'
        },
        readSquirrelHandoff: () => handoff,
        TERMINAL_RECORD_LIMITS: { handoff: 4096 },
        captureRecord: () => ({ bytes: JSON.stringify(handoff) }),
        decodeSquirrelHandoff: JSON.parse,
        squirrelHandoffPath: () => '/home/squirrel.json',
        retainedMacCancellation: undefined,
        resolveDesktopConfig: () => ({ buildNumber: '202611100001' }),
        squirrelAdmission: () => 'allow',
        JSON,
      }
    )
    const result = await exports.macStartupAdmission('/home', () => {})
    assert.equal(result.admission, target === '/Applications/ScholarSeed.app' ? 'allow' : 'exit')
  }
})

test('native installation authorization is fresh after shutdown and rechecks exact candidate synchronously', async () => {
  for (const failure of [
    'none',
    'transport',
    'expired',
    'binding',
    'backend',
    'disk',
    'conflict',
    'superseded',
    'refusal-disk',
    'refusal-lock',
    'recorded',
    'read-interrupted',
    'read-changed',
    'final-proof-unavailable',
    'final-handoff-read',
    'final-volume-read',
    'final-locked-read',
    'native-before-admission',
    'native-uncertain',
    'rejected-before-grant',
    'different-artifact',
  ] as const) {
    const exports: Record<string, Function> = {}
    const events: string[] = []
    let attempts = 0
    let readError =
      failure === 'read-interrupted'
        ? 'EINTR'
        : failure === 'read-changed'
          ? 'ERR_RECORD_CHANGED'
          : undefined
    let diskFull = failure === 'disk'
    let eligible = true
    let privateCopyPresent = true
    let pendingObservation = failure.startsWith('final-')
    const candidate = {
      id: 'candidate',
      version: '0.3.1',
      build_number: '202611100001',
      sha512: 'a'.repeat(128),
    }
    const archive = { sha512: 'digest', size: 1 }
    runInNewContext(
      updaterFunctions([
        'quitMacUpdate',
        'readReadyState',
        'macHandoffFailure',
        'macRestartReadiness',
        'macArchiveReady',
        'macNativePreparationProof',
        'commitInstallableCandidate',
        'readRejectedUpdate',
      ]),
      {
        exports,
        unpublishedRejections: new rejections.UnpublishedRejections(),
        commitWithActivation,
        ActivationCandidateChanged,
        ActivationPolicyChanged,
        ActivationExpired,
        transientUpdateFailure,
        retryableSquirrelObservation,
        SquirrelPreparationProbeRetry,
        macRestartFailure,
        macHandoffReady: () => true,
        preparedIdentity,
        PreviewPolicyReadError,
        readStagedRecord: () => ({ meta: candidate, archive }),
        updateCandidateEligible: () => eligible,
        persistRejectedUpdate: async () => {
          events.push('persist-rejection')
          if (failure === 'refusal-disk')
            throw Object.assign(new Error('disk full during refusal'), { code: 'ENOSPC' })
          if (failure === 'refusal-lock')
            throw Object.assign(new Error('rejection lock still busy'), { code: 'EBUSY' })
          return failure === 'superseded' ? 'superseded' : 'recorded'
        },
        process: { platform: 'darwin' },
        MACOS_PLATFORM: 'darwin',
        rejectedUpdatePath: () => '/fixture/rejected.json',
        readRecord,
        rejections: {
          load: () => {
            if (pendingObservation && failure === 'final-locked-read') {
              pendingObservation = false
              throw Object.assign(new Error('rejection record changed'), {
                code: 'ERR_RECORD_CHANGED',
              })
            }
            return {
              state: failure === 'recorded' ? [{ id: candidate.id, revision: 'revoked' }] : [],
            }
          },
          rejectedRevision: rejections.rejectedRevision,
        },
        withRejectedRecordLock: (_path: string, commit: () => void) => {
          events.push('admission')
          commit()
        },
        retryUpdate,
        AbortController,
        macPrepared: { receipt: { matches: () => true, expandedBytes: 100 } },
        assertSquirrelInstallSpace: (expanded: number) => {
          assert.equal(expanded, 100)
          events.push('disk-check')
          if (diskFull) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
          if (pendingObservation && failure === 'final-volume-read') {
            pendingObservation = false
            throw Object.assign(new Error('interrupted stat'), { code: 'EINTR' })
          }
        },
        isUpdateRejected: () => {
          if (readError) {
            const code = readError
            readError = undefined
            throw Object.assign(new Error('temporary rejection read'), { code })
          }
          return failure === 'rejected-before-grant'
        },
        authorizeActivation: async () => {
          attempts++
          events.push('grant')
          if (
            failure === 'conflict' ||
            failure.startsWith('refusal-') ||
            (failure === 'superseded' && attempts === 1)
          )
            throw new ActivationCandidateChanged('withdrawn')
          if (failure === 'transport' && attempts === 1) throw new UpdateTransportError(503)
          return () => {
            events.push('guard')
            if (failure === 'expired' && attempts === 1) throw new ActivationExpired()
          }
        },
        squirrel: {
          ready: true,
          preparedCandidate: () => undefined,
          matches: SquirrelInstallation.prototype.matches,
          preparationProof: (selected: unknown, identity: { candidate: string }) => {
            assert.equal(selected, archive)
            assert.equal(identity.candidate, 'candidate')
            if (events.at(-1) === 'shutdown-barrier') events.push('binding')
            if (pendingObservation && failure === 'final-proof-unavailable') {
              pendingObservation = false
              return undefined
            }
            if (pendingObservation && failure === 'final-handoff-read') {
              pendingObservation = false
              throw Object.assign(new Error('handoff I/O'), { code: 'EIO' })
            }
            return privateCopyPresent && failure !== 'binding'
          },
          quitAndInstall: (guard: () => void) => {
            if (failure === 'native-before-admission' && attempts === 1)
              throw Object.assign(new Error('native read interrupted before admission'), {
                code: 'ERR_UPDATE_GRANT_UNAVAILABLE',
              })
            guard()
            if (failure === 'native-uncertain')
              throw Object.assign(new Error('native grant result unknown'), { code: 'EIO' })
            events.push('install')
          },
        },
      }
    )
    const run = () =>
      exports.quitMacUpdate(
        failure === 'different-artifact' ? { ...candidate, sha512: 'b'.repeat(128) } : candidate,
        () => {},
        () => {
          events.push('shutdown-barrier')
          if (failure === 'backend') throw new Error('backend still active')
        }
      )
    if (failure.startsWith('final-')) {
      await assert.rejects(run(), (error: unknown) => {
        assert.ok(error instanceof SquirrelPreparationProbeRetry)
        assert.equal(exports.macHandoffFailure(error, candidate), 'activation_unavailable')
        eligible = false
        assert.equal(exports.macHandoffFailure(error, candidate), 'activation_recovery_required')
        eligible = true
        return true
      })
      assert.equal(attempts, 1)
      assert.equal(events.includes('install'), false)
      await run()
      assert.equal(attempts, 2)
      assert.equal(events.at(-1), 'install')
    } else if (failure === 'native-before-admission') {
      await assert.rejects(run(), (error: unknown) => {
        assert.equal(exports.macHandoffFailure(error, candidate), 'activation_unavailable')
        privateCopyPresent = false
        assert.equal(exports.macHandoffFailure(error, candidate), 'activation_recovery_required')
        privateCopyPresent = true
        return true
      })
      assert.equal(attempts, 1)
      assert.ok(!events.includes('guard') && !events.includes('install'))
      await run()
      assert.equal(attempts, 2)
      assert.deepEqual(events.slice(-2), ['guard', 'install'])
    } else if (failure === 'native-uncertain') {
      await assert.rejects(run(), (error: unknown) => {
        assert.equal((error as NodeJS.ErrnoException).code, 'EIO')
        assert.equal(exports.macHandoffFailure(error, candidate), 'activation_recovery_required')
        return true
      })
    } else if (failure === 'read-interrupted' || failure === 'read-changed') {
      await assert.rejects(run(), (error: unknown) => {
        assert.equal(exports.macHandoffFailure(error, candidate), 'activation_unavailable')
        assert.equal(
          (error as Error & { cause?: NodeJS.ErrnoException }).cause?.code,
          failure === 'read-interrupted' ? 'EINTR' : 'ERR_RECORD_CHANGED'
        )
        eligible = false
        assert.equal(exports.macHandoffFailure(error, candidate), 'activation_recovery_required')
        eligible = true
        privateCopyPresent = false
        assert.equal(exports.macHandoffFailure(error, candidate), 'activation_recovery_required')
        privateCopyPresent = true
        return true
      })
      assert.equal(attempts, 0)
      assert.deepEqual(events, [])
      await run()
      assert.equal(attempts, 1)
      assert.equal(events.at(-1), 'install')
    } else if (failure === 'rejected-before-grant' || failure === 'different-artifact') {
      await assert.rejects(run())
      assert.deepEqual(events, [])
    } else if (failure === 'superseded' || failure.startsWith('refusal-')) {
      await assert.rejects(run(), (error: unknown) => {
        assert.equal(
          exports.macHandoffFailure(error, candidate),
          failure === 'superseded' ? 'activation_unavailable' : 'activation_recovery_required'
        )
        eligible = false
        assert.equal(
          exports.macHandoffFailure(error, candidate),
          failure === 'superseded' ? 'preparation_restart_required' : 'activation_recovery_required'
        )
        privateCopyPresent = false
        assert.equal(exports.macHandoffFailure(error, candidate), 'activation_recovery_required')
        eligible = true
        privateCopyPresent = true
        return true
      })
      assert.deepEqual(events, ['grant', 'persist-rejection'])
      if (failure === 'superseded') {
        await run()
        assert.equal(attempts, 2)
        assert.equal(events.at(-1), 'install')
      }
    } else if (failure === 'conflict') {
      await assert.rejects(run(), ActivationCandidateChanged)
      assert.deepEqual(events, ['grant', 'persist-rejection'])
    } else if (failure === 'backend' || failure === 'binding' || failure === 'recorded') {
      await assert.rejects(run())
      assert.equal(events.includes('install'), false)
      assert.equal(events.includes('persist-rejection'), false)
    } else {
      if (failure === 'disk') {
        await assert.rejects(run(), { code: 'ENOSPC' })
        assert.equal(events.includes('install'), false)
        diskFull = false
      }
      await run()
      assert.deepEqual(events.slice(-6), [
        'shutdown-barrier',
        'binding',
        'disk-check',
        'admission',
        'guard',
        'install',
      ])
      assert.equal(attempts, failure === 'none' ? 1 : 2)
    }
  }
})
