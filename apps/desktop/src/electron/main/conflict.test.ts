import { SERIALIZED_WRITE } from '../../../distribution/native/domains.cjs'
import { REGISTRY_DIRECTORY } from '../../../distribution/native/registry.cjs'
import * as rejections from './rejections.ts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { readRecord, writeJson } from './journal.ts'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import ts from 'typescript'
import { ActivationCandidateChanged } from './update-authorization.ts'
import { retryUpdate } from './retry.ts'
import { retryableSquirrelObservation } from './squirrel.ts'
import { decideUpdateRecovery, macRestartFailure } from './recovery.ts'
import { redactDiagnosticError } from './redaction.ts'
import { samePreviewArtifact } from './preview.ts'
import { UpdatePreparation } from './preparation.ts'
import { acquireDirectoryWriter } from './writer.ts'
import {
  updateHandoffAction,
  type LatestVersionMeta,
  type UpdateSnapshot,
} from '../../common/contracts/updates.ts'
import type * as Updater from './updater.ts'

interface RejectedFixtureExports {
  read: () => { id: string; revision: string } | null
  commitInstallableCandidate: typeof Updater.commitInstallableCandidate
  discardRejectedUpdate: typeof Updater.discardRejectedUpdate
  checkForUpdate: typeof Updater.checkForUpdate
  validateListedCandidate: typeof Updater.validateListedCandidate
  isUpdateRejected: typeof Updater.isUpdateRejected
}

// Real production functions at controlled native boundaries; not signed-package acceptance.
const source = ts.createSourceFile(
  'updater.ts',
  readFileSync(new URL('./updater.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest,
  true
)
function functions(names: string[]): string {
  if (names.includes('validateListedCandidate'))
    names = [...names, 'readAdmissionRejections', 'publishUnrecordedRejections']
  return ts.transpileModule(
    source.statements
      .filter((node) => ts.isFunctionDeclaration(node) && names.includes(node.name?.text ?? ''))
      .map((node) => node.getText(source))
      .join('\n'),
    {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }
  ).outputText
}
const candidate = {
  id: 'withdrawn',
  version: '0.2.0',
  build_number: '202610211636',
  sha512: 'a'.repeat(128),
} as LatestVersionMeta

for (const outcome of ['conflict', 'offline', 'cancelled'] as const)
  test(`macOS installation handles ${outcome} with a prepared native receipt`, async () => {
    const conflict = outcome === 'conflict'
    const controller = new AbortController()
    let authorizations = 0
    let discardedContext = false
    let ready: { meta: LatestVersionMeta; path: string; archive: object } | null = {
      meta: candidate,
      path: '/owned/update.dmg',
      archive: {},
    }
    let revoked = false
    const context = {
      retryUpdate,
      assertSquirrelInstallSpace: () => {},
      exports: {},
      process: { platform: 'darwin' },
      MACOS_PLATFORM: 'darwin',
      WINDOWS_PLATFORM: 'win32',
      readReadyState: () => ready,
      readStagedRecord: () => ready,
      updateCandidateEligible: () => true,
      macHandoffReady: () => true,
      commitWithActivation: async (
        authorize: () => Promise<() => void>,
        commit: (guard: () => void) => void
      ) => commit(await authorize()),
      preparedIdentity: () => 'candidate',
      macPrepared: {
        receipt: {
          matches: () => true,
        },
      },
      signal: controller.signal,
      InstallationProgress: class {
        step() {}
        finish() {}
        dispose() {}
      },
      app: { getVersion: () => '0.2.0' },
      logTiming: () => {},
      logUpdateEvent: () => {},
      persistUpdateLog: () => {},
      updateLog: null,
      squirrel: { preparationProof: () => true, preparedCandidate: () => undefined },
      macLaunchCleanup: undefined,
      ActivationCandidateChanged,
      discardRejectedUpdate: (selected: LatestVersionMeta) => {
        assert.equal(selected, candidate)
        revoked = true
        ready = null
      },
      authorize: async () => {
        authorizations++
        if (outcome === 'cancelled') {
          controller.abort()
          return () => {}
        }
        throw conflict ? new ActivationCandidateChanged('changed') : new Error('offline')
      },
      prepareLaunch: async () => () => {
        discardedContext = true
      },
    }
    runInNewContext(
      functions([
        'installStagedUpdate',
        'macPreparationReady',
        'macArchiveReady',
        'macNativePreparationProof',
        'macRestartReadiness',
        'revokeMacCandidate',
      ]),
      context
    )
    const result = await runInNewContext(
      'exports.installStagedUpdate(() => {}, () => {}, signal, authorize, prepareLaunch)',
      context
    )
    assert.equal(result.ok, false)
    assert.equal(revoked, conflict)
    assert.equal(discardedContext, true)
    assert.equal(authorizations, 1)
    if (outcome === 'cancelled') {
      assert.equal(result.cancelled, true)
      assert.notEqual(ready, null)
    } else if (conflict) {
      assert.equal(result.errorFallback, 'activation_candidate_changed')
      assert.equal(result.error, undefined)
      assert.equal(ready, null)
    } else assert.match(result.error, /offline/)
  })

test('restart does not promote a disk candidate to ready before a fresh online check', () => {
  const context = {
    exports: {},
    process: { platform: 'darwin' },
    MACOS_PLATFORM: 'darwin',
    readSquirrelHandoff: () => null,
    squirrelHandoffPath: () => '',
    app: { getVersion: () => '0.2.0' },
    readReadyState: () => ({ meta: candidate }),
    resolveDesktopConfig: () => ({ buildNumber: '202610142032' }),
    isNewerRelease: () => true,
  }
  runInNewContext(functions(['initialUpdateSnapshot']), context)
  const snapshot = runInNewContext('exports.initialUpdateSnapshot(() => {})', context)
  assert.equal(snapshot.phase, 'idle')
  assert.equal(snapshot.candidate, undefined)
})

function diskHarness(t: test.TestContext) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'conflict-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let locked = false
  const context = {
    exports: {} as RejectedFixtureExports,
    join,
    dirname,
    rmSync,
    writeJson,
    randomUUID,
    retryUpdate,
    retryableSquirrelObservation,
    ActivationCandidateChanged,
    AbortController,
    samePreviewArtifact,
    Buffer,
    process: { platform: 'darwin' },
    MACOS_PLATFORM: 'darwin',
    macHandoffCommitted: () => false,
    squirrelHandoffPath: () => 'unused',
    readSquirrelHandoff: (): { state: string } | null => null,
    readRecord,
    updateStateDirectory: () => root,
    previewUpdatesEnabled: () => false,
    candidateStateDirectory: () => root,
    REJECTED_STATE_FILE: 'rejected.json',
    rejections,
    unpublishedRejections: new rejections.UnpublishedRejections(),
    REJECTED_STATE_LOCK: 'rejected.lock',
    SERIALIZED_WRITE,
    desktopDirectoryWriter: () => ({
      withRecordLock: (name: string, action: () => void) => {
        assert.equal(name, 'rejected.lock')
        assert.equal(locked, false)
        locked = true
        try {
          action()
        } finally {
          locked = false
        }
      },
      close() {},
    }),
    PREPARATION_STATE_FILE: 'preparation.json',
    validatedPreviewCandidates: new Map([[rejections.artifactKey(candidate), candidate]]),
    readStagedRecord: () => ({ meta: candidate }),
    dropStagedUpdate: () => rmSync(join(root, 'ready.json')),
    readPreparationCheckpoint: () => ({ desiredRelease: candidate }),
    logUpdateEvent: () => {},
  }
  runInNewContext(
    functions([
      'discardRejectedUpdate',
      'validateListedCandidate',
      'persistRejectedUpdate',
      'writeRejectedUpdates',
      'isUpdateRejected',
      'commitInstallableCandidate',
      'readRejectedUpdate',
      'rejectedUpdatePath',
      'withRejectedRecordLock',
    ]) + '\nexports.read = () => readRejectedUpdate()[0];',
    context
  )
  writeFileSync(join(root, 'ready.json'), 'staged')
  writeFileSync(join(root, 'preparation.json'), 'checkpoint')
  writeFileSync(join(root, 'user-data'), 'keep')
  return { root, context, locked: () => locked }
}

test('handoff selection observes legacy denials without taking the rejection writer', (t) => {
  const { root, context } = diskHarness(t)
  const path = join(root, 'rejected.json')
  writeJson(path, { id: candidate.id, revision: randomUUID() })
  const writer = context.desktopDirectoryWriter
  Object.assign(context, {
    previewCandidateAllowed: () => true,
    desktopDirectoryWriter: () => assert.fail('rejection writer acquired under the handoff lock'),
  })
  const eligible = runInNewContext(
    functions(['updateCandidateEligible']) + '\nupdateCandidateEligible',
    context
  )
  assert.equal(
    eligible(candidate, () => {}, 'observe'),
    false
  )
  assert.equal(
    eligible({ ...candidate, id: 'next' }, () => {}, 'observe'),
    true
  )
  assert.equal(existsSync(rejections.historyPath(path)), false)
  context.desktopDirectoryWriter = writer
  assert.throws(
    () =>
      context.exports.commitInstallableCandidate(
        candidate,
        () => assert.fail(),
        () => {}
      ),
    ActivationCandidateChanged
  )
  assert.equal(existsSync(rejections.historyPath(path)), true)
})

test('final installation holds the shared rejection lock through the native command', async (t) => {
  const { root, context, locked } = diskHarness(t)
  const { commitInstallableCandidate, discardRejectedUpdate } = context.exports
  let commits = 0
  const commit = () => {
    assert.equal(locked(), true)
    commits++
  }
  commitInstallableCandidate(candidate, commit, () => {})
  await discardRejectedUpdate(candidate, () => {})
  const marker = join(root, 'rejected.json')
  const before = readFileSync(marker)
  let observed!: ActivationCandidateChanged
  assert.throws(
    () => commitInstallableCandidate(candidate, commit, () => {}),
    (error) => {
      assert.ok(error instanceof ActivationCandidateChanged)
      observed = error
      return true
    }
  )
  await discardRejectedUpdate(candidate, () => {}, observed)
  assert.deepEqual(readFileSync(marker), before)
  commitInstallableCandidate({ ...candidate, sha512: 'b'.repeat(128) }, commit, () => {})
  assert.equal(commits, 2)
})

test('a rejection lock release error after native commit preserves handoff ownership', (t) => {
  const { context, locked } = diskHarness(t)
  const writer = context.desktopDirectoryWriter
  context.desktopDirectoryWriter = () => ({
    ...writer(),
    close() {
      throw new Error('release failed')
    },
  })
  const logs: string[] = []
  context.exports.commitInstallableCandidate(
    candidate,
    () => assert.ok(locked()),
    (s) => logs.push(s)
  )
  assert.match(logs.join(''), /after native handoff/)
})

test('a preview rejection waiting for the shared writer rechecks its policy before writing', async (t) => {
  const { root, context, locked } = diskHarness(t)
  const writer = context.desktopDirectoryWriter
  let current = true
  context.desktopDirectoryWriter = () => {
    if (current) throw Object.assign(new Error('locked'), { code: 'ERR_LEASE_BUSY' })
    return writer()
  }
  const conflict = new ActivationCandidateChanged('preview refused', {
    isCurrent() {
      assert.equal(locked(), true)
      return current
    },
  })
  const revoke = runInNewContext(functions(['revokeMacCandidate']) + '\nrevokeMacCandidate', {
    discardRejectedUpdate: context.exports.discardRejectedUpdate,
  })
  const pending = revoke(candidate, () => {}, conflict)
  current = false
  assert.equal((await pending).errorFallback, 'activation_candidate_changed')
  assert.equal(existsSync(join(root, 'rejected.json')), false)
  assert.equal(existsSync(join(root, 'ready.json')), true)
  assert.equal(existsSync(join(root, 'preparation.json')), true)
  assert.equal(context.validatedPreviewCandidates.get(rejections.artifactKey(candidate)), candidate)
})

test('unreadable policy or an unconfirmed writer release keeps conflict recovery fenced', async (t) => {
  const { root, context } = diskHarness(t)
  const writer = context.desktopDirectoryWriter
  const revoke = runInNewContext(functions(['revokeMacCandidate']) + '\nrevokeMacCandidate', {
    discardRejectedUpdate: context.exports.discardRejectedUpdate,
  })
  for (const failure of ['policy', 'release']) {
    context.desktopDirectoryWriter = () => ({
      ...writer(),
      close() {
        if (failure === 'release') throw new Error('lock release failed')
      },
    })
    const conflict = new ActivationCandidateChanged('refused', {
      isCurrent() {
        if (failure === 'policy') throw new Error('policy read failed')
        return false
      },
    })
    assert.equal(
      (await revoke(candidate, () => {}, conflict)).errorFallback,
      'activation_recovery_required'
    )
    assert.equal(existsSync(join(root, 'rejected.json')), false)
    assert.equal(existsSync(join(root, 'ready.json')), true)
  }
})

test('a new rejection saved while a grant is in flight survives the old grant', async (t) => {
  const { root, context, locked } = diskHarness(t)
  const path = join(root, 'rejected.json')
  writeFileSync(path, JSON.stringify({ id: candidate.id, revision: 'old' }))
  const scope = {
    ...context,
    archType: () => 'darwin-arm64',
    resolveDesktopConfig: () => ({ baseUrl: 'https://update.example' }),
    app: { getVersion: () => '0.1.0' },
    previewRevision: 0,
    URL,
    buildUpdateCheckUrl: () => 'https://update.example/check',
    getJson: async () => ({}),
    parseUpdateCheckResult: () => ({ has_update: true, latest: candidate }),
    monotonicUpdateResult: (_version: unknown, _config: unknown, result: unknown) => result,
    AbortController,
    ActivationCandidateChanged,
    rmSync: (target: string) => {
      assert.equal(locked(), true)
      rmSync(target)
    },
    authorizeActivation: async () => {
      rmSync(join(root, 'preparation.json'), { force: true })
      await context.exports.discardRejectedUpdate(candidate, () => {})
      return () => assert.equal(locked(), true)
    },
  }
  const api = runInNewContext(
    functions([
      'checkForUpdate',
      'validateListedCandidate',
      'writeRejectedUpdates',
      'readRejectedUpdate',
      'rejectedUpdatePath',
      'withRejectedRecordLock',
    ]) + '\nexports.checkForUpdate',
    scope
  )
  await assert.rejects(
    api(() => {}),
    /rejection changed/
  )
  assert.notEqual(context.exports.read()?.revision, 'old')
  assert.equal(context.exports.read()?.id, candidate.id)
  scope.authorizeActivation = async () => () => assert.equal(locked(), true)
  await api(() => {})
  assert.equal(context.exports.isUpdateRejected(candidate), false)
  assert.equal(context.exports.isUpdateRejected({ ...candidate, sha512: 'b'.repeat(128) }), true)
})

test('a new rejection waits for an in-progress clear before cleaning up', async (t) => {
  const { root, context } = diskHarness(t)
  const writer = context.desktopDirectoryWriter
  const path = join(root, 'rejected.json')
  writeFileSync(path, JSON.stringify({ id: candidate.id, revision: 'old' }))
  let busy = true
  let attempts = 0
  context.desktopDirectoryWriter = () => ({
    ...writer(),
    withRecordLock: (name, action) => {
      attempts++
      if (busy) throw Object.assign(new Error('record busy'), { code: 'ERR_LEASE_BUSY' })
      writer().withRecordLock(name, action)
    },
  })
  const pending = context.exports.discardRejectedUpdate(candidate, () => {})
  assert.equal(attempts, 1)
  assert.equal(existsSync(join(root, 'ready.json')), true)
  rmSync(path)
  busy = false
  await pending
  assert.equal(attempts, 2)
  assert.equal(context.exports.read()?.id, candidate.id)
  assert.equal(existsSync(join(root, 'ready.json')), false)
})

test('rejection uses one lease and leaves a reauthorized ready file intact after release', async (t) => {
  const { root, context, locked } = diskHarness(t)
  const writer = context.desktopDirectoryWriter
  const drop = context.dropStagedUpdate
  const readyPath = join(root, 'ready.json')
  let lockedOnce = false
  context.dropStagedUpdate = () => {
    assert.equal(locked(), true)
    assert.equal(context.exports.isUpdateRejected(candidate), true)
    drop()
  }
  context.desktopDirectoryWriter = () => ({
    ...writer(),
    withRecordLock: (name, action) => {
      if (lockedOnce)
        throw Object.assign(new Error('another writer owns the lock'), { code: 'ERR_LEASE_BUSY' })
      lockedOnce = true
      writer().withRecordLock(name, action)
      // A competing reauthorization takes the released lock and prepares its own copy.
      rmSync(join(root, 'rejected.json'))
      writeFileSync(readyPath, 'reauthorized')
    },
  })
  await context.exports.discardRejectedUpdate(candidate, () => {})
  assert.equal(readFileSync(readyPath, 'utf8'), 'reauthorized')
})

test('a failed rejection write blocks recovery and leaves preparation untouched', async (t) => {
  const { root, context } = diskHarness(t)
  let writes = 0
  context.writeJson = () => {
    writes++
    throw Object.assign(new Error('rejection disk busy'), { code: 'EBUSY' })
  }
  const revoke = runInNewContext(functions(['revokeMacCandidate']) + '\nrevokeMacCandidate', {
    discardRejectedUpdate: context.exports.discardRejectedUpdate,
  })
  const result = await revoke(candidate, () => {})
  assert.equal(result.errorFallback, 'activation_recovery_required')
  assert.equal(writes, 1)
  assert.equal(existsSync(join(root, 'rejected.json')), false)
  assert.equal(readFileSync(join(root, 'ready.json'), 'utf8'), 'staged')
  assert.equal(readFileSync(join(root, 'preparation.json'), 'utf8'), 'checkpoint')
})

const nativeLibrary = process.env.SCHOLARSEED_LEASE_LIBRARY
test(
  'macOS rechecks the retained candidate after a legacy preview rejection writer releases its lock',
  { skip: !nativeLibrary },
  (t) => {
    const { root, context } = diskHarness(t)
    const native = createRequire(import.meta.url)(nativeLibrary!)
    const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'rejection-recheck-')))
    t.after(() => rmSync(scratch, { recursive: true, force: true }))
    const coordinator = join(scratch, REGISTRY_DIRECTORY)
    const preview = join(root, 'preview')
    Object.assign(context, {
      PREVIEW_CANDIDATE_DIRNAME: 'preview',
      desktopDirectoryWriter: (directory: string, mode?: typeof SERIALIZED_WRITE) =>
        acquireDirectoryWriter(native, coordinator, directory, mode),
      previewUpdatesEnabled: () => true,
      previewCandidateAllowed: () => true,
      macArchiveReady: () => true,
      macNativePreparationProof: () => true,
    })
    const readiness = runInNewContext(
      functions(['macRestartReadiness', 'updateCandidateEligible']) + '\nmacRestartReadiness',
      context
    ) as typeof Updater.macRestartReadiness
    for (const id of ['unrelated', candidate.id]) {
      const writer = acquireDirectoryWriter(native, coordinator, preview)
      try {
        writer.withRecordLock('rejected.lock', () => {
          writeJson(join(preview, 'rejected.json'), { id, revision: randomUUID() })
          assert.equal(readiness(candidate), 'probe-unavailable')
          assert.throws(
            () =>
              context.exports.commitInstallableCandidate(
                candidate,
                () => assert.fail(),
                () => {}
              ),
            { code: 'EBUSY' }
          )
        })
      } finally {
        writer.close()
      }
      assert.equal(readiness(candidate), id === candidate.id ? 'ineligible' : 'ready')
    }
  }
)

test(
  'a second process cannot acquire the rejection writer during the installation command',
  { skip: !nativeLibrary },
  (t) => {
    const { root, context } = diskHarness(t)
    const native = createRequire(import.meta.url)(nativeLibrary!)
    const coordinator = realpathSync.native(mkdtempSync(join(tmpdir(), 'commit-coordinator-')))
    t.after(() => rmSync(coordinator, { recursive: true, force: true }))
    context.desktopDirectoryWriter = () => acquireDirectoryWriter(native, coordinator, root)
    function probe() {
      const result = spawnSync(
        process.execPath,
        [
          '-e',
          `
        const native = require(process.argv[1])
        const pin = native.pin(process.argv[2], false)
        try {
          native.release(native.acquireAt(pin, 'rejected.lock', true))
          process.stdout.write('available')
        } catch (error) {
          if (error.code !== 'ERR_LEASE_BUSY') throw error
          process.stdout.write('busy')
        } finally {
          native.release(pin)
        }
      `,
          nativeLibrary!,
          root,
        ],
        { encoding: 'utf8', timeout: 5000 }
      )
      assert.equal(result.status, 0, result.stderr)
      return result.stdout
    }
    context.exports.commitInstallableCandidate(
      candidate,
      () => assert.equal(probe(), 'busy'),
      () => {}
    )
    assert.equal(probe(), 'available')
  }
)

test(
  'rejection persists after a competing native writer clears the old record',
  { skip: !nativeLibrary },
  async (t) => {
    const { root, context } = diskHarness(t)
    const native = createRequire(import.meta.url)(nativeLibrary!)
    const coordinator = realpathSync.native(mkdtempSync(join(tmpdir(), 'rejection-coordinator-')))
    t.after(() => rmSync(coordinator, { recursive: true, force: true }))
    context.desktopDirectoryWriter = () => acquireDirectoryWriter(native, coordinator, root)
    const path = join(root, 'rejected.json')
    writeFileSync(path, JSON.stringify({ id: candidate.id, revision: 'old' }))
    const pin = native.pin(root, false)
    const lock = native.acquireAt(pin, 'rejected.lock', true)
    let pending: Promise<void>
    try {
      pending = context.exports.discardRejectedUpdate(candidate, () => {})
      assert.throws(context.exports.read, { code: 'ERR_LEASE_BUSY' })
      assert.equal(existsSync(join(root, 'ready.json')), true)
      rmSync(path)
    } finally {
      native.release(lock)
      native.release(pin)
    }
    await pending
    assert.equal(context.exports.read()?.id, candidate.id)
    assert.equal(existsSync(join(root, 'ready.json')), false)
  }
)

test('revocation persists before cleanup and survives a new process with unrelated files intact', async (t) => {
  const { root, context } = diskHarness(t)
  await context.exports.discardRejectedUpdate(candidate, () => {})
  assert.equal(existsSync(join(root, 'ready.json')), false)
  assert.equal(existsSync(join(root, 'preparation.json')), false)
  assert.equal(context.validatedPreviewCandidates.has(rejections.artifactKey(candidate)), false)
  assert.equal(readFileSync(join(root, 'user-data'), 'utf8'), 'keep')
  const restarted = { ...context, exports: {} as Record<string, () => { id: string }> }
  runInNewContext(
    functions(['readRejectedUpdate', 'rejectedUpdatePath']) +
      '\nexports.read = () => readRejectedUpdate()[0];',
    restarted
  )
  assert.equal(restarted.exports.read().id, candidate.id)
})

test('rejected owner and successor survive restart and reauthorize independently', async (t) => {
  const { root, context, locked } = diskHarness(t)
  const successor = { ...candidate, sha512: 'b'.repeat(128) }
  const unrelated = { ...candidate, id: 'different-release' }
  context.readSquirrelHandoff = () => ({ state: 'downloaded' })
  const diskRecord = () => JSON.parse(readFileSync(join(root, 'rejected.json'), 'utf8'))
  await context.exports.discardRejectedUpdate(successor, () => {})
  assert.equal(diskRecord().id, successor.id)
  assert.equal(diskRecord().sha512, successor.sha512)
  assert.equal(existsSync(join(root, 'preparation.json')), true)
  await context.exports.discardRejectedUpdate(candidate, () => {})
  assert.equal(diskRecord().id, candidate.id)
  assert.equal(diskRecord().sha512, candidate.sha512)
  assert.equal(
    JSON.parse(readFileSync(rejections.historyPath(join(root, 'rejected.json')), 'utf8')).state
      .length,
    2
  )
  assert.equal(existsSync(join(root, 'preparation.json')), false)
  assert.equal(existsSync(join(root, 'ready.json')), true)

  let permitted = false
  const restarted = {
    ...context,
    exports: {} as RejectedFixtureExports,
    validatedPreviewCandidates: new Map(),
    archType: () => 'darwin-arm64',
    resolveDesktopConfig: () => ({ baseUrl: 'https://example.test' }),
    app: { getVersion: () => '0.1.0' },
    previewRevision: 0,
    buildUpdateCheckUrl: () => 'https://example.test/check',
    URL,
    AbortController,
    ActivationCandidateChanged,
    getJson: async () => ({ has_update: true, latest: successor }),
    parseUpdateCheckResult: (value: unknown) => value,
    monotonicUpdateResult: (_version: unknown, _config: unknown, value: unknown) => value,
    authorizeActivation: async (selected: LatestVersionMeta) => {
      assert.equal(selected.sha512, successor.sha512)
      if (!permitted) throw new ActivationCandidateChanged('preview eligibility denied')
      return () => assert.equal(locked(), true)
    },
  }
  runInNewContext(
    functions([
      'checkForUpdate',
      'validateListedCandidate',
      'writeRejectedUpdates',
      'isUpdateRejected',
      'readRejectedUpdate',
      'rejectedUpdatePath',
      'withRejectedRecordLock',
    ]),
    restarted
  )
  assert.equal(restarted.exports.isUpdateRejected(unrelated), false)
  for (let retry = 0; retry < 4; retry++) {
    await assert.rejects(
      restarted.exports.checkForUpdate(() => {}),
      ActivationCandidateChanged
    )
    assert.equal(restarted.exports.isUpdateRejected(candidate), true)
    assert.equal(restarted.exports.isUpdateRejected(successor), true)
  }
  permitted = true
  assert.equal((await restarted.exports.checkForUpdate(() => {})).latest?.sha512, successor.sha512)
  assert.equal(restarted.exports.isUpdateRejected(successor), false)
  assert.equal(restarted.exports.isUpdateRejected(candidate), true)
  assert.equal(diskRecord().id, candidate.id)
  assert.equal(diskRecord().sha512, candidate.sha512)
  assert.equal(typeof diskRecord().revision, 'string')
})

test('cleanup failure retains durable rejection and damaged records fail closed', async (t) => {
  const { root, context } = diskHarness(t)
  context.dropStagedUpdate = () => {
    throw new Error('locked')
  }
  await assert.rejects(
    context.exports.discardRejectedUpdate(candidate, () => {}),
    /locked/
  )
  assert.equal(context.exports.read()!.id, candidate.id)
  writeFileSync(join(root, 'rejected.json'), '{broken')
  assert.throws(() => context.exports.read())
})

for (const outcome of [
  'conflict',
  'offline',
  'authorized',
  'already-cleared',
  'replacement',
  'withdrawn',
  'raced',
] as const)
  test(`fresh check of a rejected candidate: ${outcome}`, async (t) => {
    const { root, context } = diskHarness(t)
    await context.exports.discardRejectedUpdate(candidate, () => {})
    const next = { ...candidate, id: 'replacement' }
    let authorizations = 0
    const checks = {
      ...context,
      exports: {} as RejectedFixtureExports,
      AbortController,
      archType: () => 'darwin-arm64',
      resolveDesktopConfig: () => ({ baseUrl: 'https://example.test' }),
      app: { getVersion: () => '0.2.0' },
      previewUpdatesEnabled: () => false,
      previewRevision: 0,
      buildUpdateCheckUrl: () => 'https://example.test/check',
      URL,
      getJson: async () => ({
        has_update: outcome !== 'withdrawn',
        latest: outcome === 'withdrawn' ? null : outcome === 'replacement' ? next : candidate,
      }),
      rmSync: (path: string, options?: Parameters<typeof rmSync>[1]) => {
        if (outcome === 'already-cleared') rmSync(path)
        rmSync(path, options)
      },
      parseUpdateCheckResult: (v: unknown) => v,
      monotonicUpdateResult: (_v: unknown, _c: unknown, result: unknown) => result,
      authorizeActivation: async () => {
        authorizations++
        if (outcome === 'conflict') throw new ActivationCandidateChanged('changed')
        if (outcome === 'offline') throw new Error('offline')
        if (outcome === 'raced')
          writeJson(join(root, 'rejected.json'), { id: candidate.id, revision: randomUUID() })
        return () => {}
      },
    }
    runInNewContext(
      functions([
        'checkForUpdate',
        'validateListedCandidate',
        'writeRejectedUpdates',
        'readRejectedUpdate',
        'rejectedUpdatePath',
      ]),
      checks
    )
    if (outcome === 'conflict' || outcome === 'offline' || outcome === 'raced') {
      await assert.rejects(checks.exports.checkForUpdate(() => {}))
      assert.equal(existsSync(join(root, 'rejected.json')), true)
    } else {
      const result = await checks.exports.checkForUpdate(() => {})
      assert.equal(
        result.latest?.id,
        outcome === 'replacement' ? next.id : outcome === 'withdrawn' ? undefined : candidate.id
      )
      assert.equal(
        existsSync(join(root, 'rejected.json')),
        outcome !== 'authorized' && outcome !== 'already-cleared'
      )
    }
    assert.equal(authorizations, ['replacement', 'withdrawn'].includes(outcome) ? 0 : 1)
  })

function conflictRecovery(
  context: Record<string, unknown>
): (owner?: LatestVersionMeta) => Promise<void> {
  const index = ts.createSourceFile(
    'index.ts',
    readFileSync(new URL('./index.ts', import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest,
    true
  )
  const recovery = index.statements
    .filter(ts.isFunctionDeclaration)
    .filter((node) =>
      [
        'recoverUpdateConflict',
        'reconcileUpdateConflict',
        'checkMacRestartReadiness',
        'recheckMacPreviewCandidate',
      ].includes(node.name?.text ?? '')
    )
    .map((node) => node.getText(index))
    .join('\n')
  return runInNewContext(
    ts.transpileModule(recovery, { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
      .outputText + '\nrecoverUpdateConflict',
    Object.assign(context, {
      updateConflictRecovery: undefined,
      decideUpdateRecovery,
      macRestartFailure,
      retryableSquirrelObservation,
      samePreviewArtifact,
    })
  )
}

test('concurrent conflict recoveries share a reset and block rechecking until the preparation releases its claim', async () => {
  const prepared: string[] = []
  const preparation = new UpdatePreparation(async ({ candidate }) => {
    prepared.push(candidate.id)
    return true
  })
  preparation.offer(candidate)
  await preparation.settled()
  assert.equal(preparation.claim(candidate), true)
  let snapshot: UpdateSnapshot = { phase: 'ready', candidate, currentVersion: '0.2.0' }
  let checks = 0
  let invalidations = 0
  let closes = 0
  const logs: string[] = []
  const context = {
    updateChecks: { invalidate: () => invalidations++ },
    redactDiagnosticError,
    pushLog: (line: string) => logs.push(line),
    updatePreparation: preparation,
    updater: { macHandoffCommitted: () => false },
    currentUpdateSnapshot: () => snapshot,
    publishUpdateSnapshot: (next: UpdateSnapshot) => {
      snapshot = next
    },
    app: { getVersion: () => '0.2.0' },
    windowsPrepared: { update: { close: async () => closes++ } },
    latestUpdateCandidate: candidate,
    lastPreparationDeferral: 'old',
    nextPreparationRetryAt: 1,
    runBackgroundUpdateCheck: () => {
      checks++
      assert.equal(snapshot.candidate, undefined)
      assert.equal(preparation.candidate, null)
      assert.equal(preparation.latest, null)
    },
  }
  const recover = conflictRecovery(context)
  const blocked = recover()
  assert.equal(recover(), blocked)
  await blocked
  assert.equal(invalidations, 1)
  assert.equal(checks, 0)
  assert.equal(closes, 0)
  assert.equal(snapshot.errorOrigin, 'install')
  assert.equal(snapshot.errorFallback, 'activation_recovery_required')
  assert.equal(snapshot.candidate, undefined)
  assert.match(logs.join('\n'), /Preparation cannot change after handoff/)

  preparation.release()
  const retry = recover()
  assert.equal(recover(), retry)
  await retry
  assert.equal(invalidations, 2)
  assert.equal(checks, 1)
  assert.equal(closes, 1)
  assert.equal(snapshot.errorFallback, 'activation_candidate_changed')
  assert.equal(context.windowsPrepared, null)
  assert.deepEqual(prepared, [candidate.id])
  // The rejected candidate must not retain a version barrier against the newly selected release.
  preparation.offer({ ...candidate, id: 'available', build_number: '202610201636' })
  await preparation.settled()
  assert.deepEqual(prepared, [candidate.id, 'available'])
})

test('conflict recovery uses owner evidence supplied while preparation drains', async () => {
  for (const evidence of [
    'confirmed',
    'unvalidated',
    'ineligible',
    'missing',
    'conflicting',
    'conflicting-offline',
    'offline',
    'offline-after-shutdown',
    'probe-lost-before-publication',
    'revoked-before-publication',
    'policy-generation-changed-before-publication',
    'replaced',
    'lost',
    'released',
  ] as const) {
    let finish!: () => void
    const reset = new Promise<void>((resolve) => {
      finish = resolve
    })
    const snapshots: UpdateSnapshot[] = []
    const adopted: LatestVersionMeta[] = []
    let checks = 0
    let invalidations = 0
    let resets = 0
    let timers = 0
    let validated = false
    let revision = 1
    const replacement = { ...candidate, sha512: 'b'.repeat(128) }
    const recover = conflictRecovery({
      updateChecks: { invalidate: () => invalidations++ },
      updatePreparation: {
        reset() {
          resets++
          return reset
        },
        adopt: (owner: LatestVersionMeta) => adopted.push(owner),
      },
      app: { getVersion: () => '0.2.0' },
      currentUpdateSnapshot: () => snapshots.at(-1) ?? { phase: 'idle', currentVersion: '0.2.0' },
      macShutdownReady: evidence === 'offline-after-shutdown',
      armBackgroundUpdateCheck: () => timers++,
      updater: {
        macHandoffCommitted: () => evidence !== 'released',
        macRestartReadiness: (owner: LatestVersionMeta) => {
          if (validated && evidence === 'policy-generation-changed-before-publication') revision = 2
          if (validated && evidence === 'probe-lost-before-publication') return 'probe-unavailable'
          if (validated && evidence === 'revoked-before-publication') return 'ineligible'
          if (evidence === 'replaced' && owner === replacement) return 'ready'
          if (evidence === 'replaced' || evidence === 'lost') return 'invalid'
          if (evidence.includes('offline')) return 'probe-unavailable'
          return evidence === 'ineligible' ? 'ineligible' : 'ready'
        },
        readRetainedMacPreparation: () => (evidence === 'replaced' ? { meta: replacement } : null),
        macPreparationReady: () => evidence !== 'ineligible',
        previewCandidateValidated: () => {
          validated = true
          return evidence !== 'unvalidated' && revision === 1
        },
        previewPolicyRevision: () => revision,
      },
      pushLog: () => {},
      redactDiagnosticError,
      publishUpdateSnapshot: (next: UpdateSnapshot) => snapshots.push(next),
      runBackgroundUpdateCheck: () => {
        checks++
      },
      windowsPrepared: null,
      latestUpdateCandidate: null,
      lastPreparationDeferral: null,
    })
    const recovery = recover()
    assert.equal(invalidations, 1)
    assert.equal(resets, 1)
    assert.equal(checks, 0)
    assert.equal(snapshots.at(-1)?.errorFallback, 'activation_pending')
    if (evidence !== 'missing') assert.equal(recover(candidate), recovery)
    if (evidence.startsWith('conflicting') || evidence === 'released')
      assert.equal(recover(replacement), recovery)
    assert.equal(recover(), recovery)
    finish()
    await recovery
    assert.equal(resets, 1)
    if (evidence === 'offline' || evidence === 'probe-lost-before-publication') {
      const snapshot = snapshots.at(-1)
      assert.equal(snapshot?.candidate, candidate)
      assert.equal(snapshot?.phase, 'failed')
      assert.equal(snapshot?.errorOrigin, 'preparation')
      assert.equal(snapshot?.errorFallback, 'preparation_probe_unavailable')
      assert.equal(timers, 1)
      assert.equal(checks, 0)
      assert.deepEqual(adopted, [])
      continue
    }
    assert.equal(timers, 0)
    const blocked = [
      'missing',
      'conflicting',
      'conflicting-offline',
      'offline-after-shutdown',
      'lost',
    ].includes(evidence)
    assert.equal(checks, blocked ? 0 : 1)
    const expected =
      evidence === 'confirmed' ? candidate : evidence === 'replaced' ? replacement : undefined
    assert.deepEqual(adopted, expected ? [expected] : [])
    const snapshot = snapshots.at(-1)
    if (expected) assert.equal(snapshot?.candidate, expected)
    else
      assert.equal(
        snapshot?.errorFallback,
        blocked ? 'activation_recovery_required' : 'activation_candidate_changed'
      )
  }
})

for (const outcome of ['ready', 'withdrawn', 'native-changed', 'unsafe-policy'] as const) {
  test(`conflict recovery rechecks the retained candidate after an interrupted preview policy read: ${outcome}`, async () => {
    const rejected = { ...candidate, id: 'rejected-successor' }
    let snapshot: UpdateSnapshot = {
      phase: 'ready',
      currentVersion: '0.2.0',
      candidate,
      latestCandidate: rejected,
    }
    let timers = 0
    let searches = 0
    let interrupted = true
    let nativeChanged = false
    let policyWithdrawn = false
    const adopted: LatestVersionMeta[] = []
    const context = {
      app: { getVersion: () => '0.2.0' },
      macShutdownReady: false,
      windowsPrepared: null,
      updateChecks: { invalidate() {} },
      updatePreparation: {
        reset: async () => {},
        adopt: (owner: LatestVersionMeta) => adopted.push(owner),
      },
      currentUpdateSnapshot: () => snapshot,
      publishUpdateSnapshot: (next: UpdateSnapshot) => {
        snapshot = next
      },
      armBackgroundUpdateCheck: () => timers++,
      runBackgroundUpdateCheck: () => searches++,
      pushLog() {},
      redactDiagnosticError,
      updater: {
        macHandoffCommitted: () => true,
        macRestartReadiness: (owner: LatestVersionMeta) => {
          assert.equal(owner, candidate)
          return nativeChanged ? 'invalid' : policyWithdrawn ? 'ineligible' : 'ready'
        },
        previewCandidateValidated: (owner: LatestVersionMeta) => {
          assert.equal(owner, candidate)
          if (interrupted)
            throw Object.assign(new Error('Policy read interrupted'), { code: 'EINTR' })
          if (outcome === 'unsafe-policy')
            throw Object.assign(new Error('Uncertain writer release'), {
              code: 'ERR_DOMAIN_RELEASE',
            })
          if (outcome === 'native-changed') nativeChanged = true
          if (outcome === 'withdrawn') policyWithdrawn = true
          return !policyWithdrawn
        },
        previewPolicyRevision: () => 0,
      },
    }
    const recover = conflictRecovery(context)
    const recheck = runInNewContext('checkMacRestartReadiness', context)
    await recover(candidate)
    const assertPending = () => {
      assert.equal(snapshot.candidate, candidate)
      assert.equal(snapshot.phase, 'failed')
      assert.equal(snapshot.errorOrigin, 'preparation')
      assert.equal(updateHandoffAction(snapshot.errorFallback), 'check')
      assert.deepEqual(adopted, [])
      assert.equal(searches, 0)
    }
    assertPending()
    assert.equal(timers, 1)
    await recheck(candidate)
    assertPending()
    assert.equal(timers, 2)
    interrupted = false
    await recheck(candidate)
    assert.equal(timers, 2)
    if (outcome === 'ready') {
      assert.equal(snapshot.phase, 'ready')
      assert.equal(snapshot.candidate, candidate)
      assert.equal(snapshot.errorFallback, undefined)
      assert.equal(snapshot.readyOrigin, undefined)
      assert.deepEqual(adopted, [candidate])
    } else {
      assert.equal(snapshot.phase, 'failed')
      assert.deepEqual(adopted, [])
      if (outcome === 'withdrawn') {
        assert.equal(snapshot.errorFallback, 'activation_candidate_changed')
        assert.equal(snapshot.candidate, undefined)
      } else assert.equal(updateHandoffAction(snapshot.errorFallback), 'none')
    }
    assert.equal(searches, outcome === 'withdrawn' ? 1 : 0)
  })
}

test('a failed cold preparation cannot restore an unchecked disk candidate', () => {
  const index = ts.createSourceFile(
    'index.ts',
    readFileSync(new URL('./index.ts', import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest,
    true
  )
  const declaration = index.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'retainedUpdateReady'
  )!
  let warm = false
  const ready = { meta: candidate }
  const context = {
    process: { platform: 'darwin' },
    MACOS_PLATFORM: 'darwin',
    pushLog: () => {},
    updater: {
      readReadyState: () => ready,
      previewCandidateValidated: () => true,
      macPreparationReady: () => warm,
    },
  }
  runInNewContext(
    ts.transpileModule(declaration.getText(index), {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText,
    context
  )
  assert.equal(runInNewContext('retainedUpdateReady()', context), null)
  warm = true
  assert.equal(runInNewContext('retainedUpdateReady()', context), ready)
})

for (const prior of ['incremental', 'large legacy file'] as const) {
  test(`overflow never releases old candidates offline and admits a fresh online selection: ${prior}`, async (t) => {
    const { root, context, locked } = diskHarness(t)
    const path = join(root, 'rejected.json')
    context.macHandoffCommitted = () => true
    const artifact = (index: number) => ({ ...candidate, id: `release-${index}` })
    if (prior === 'incremental') {
      for (let index = 0; index < 100; index++) {
        await context.exports.discardRejectedUpdate(artifact(index), () => {})
        assert.ok(statSync(path).size <= rejections.MAX_BYTES)
      }
    } else {
      const old = Array.from({ length: 1200 }, (_, index) => ({
        id: artifact(index).id,
        revision: randomUUID(),
      }))
      writeJson(path, old)
      assert.ok(statSync(path).size > rejections.MAX_BYTES)
    }
    let selected = artifact(5000)
    let grant: () => Promise<void> = async () => {
      throw new Error('offline')
    }
    const restart = () => {
      const cold = {
        ...context,
        exports: {} as RejectedFixtureExports,
        archType: () => 'darwin-arm64',
        resolveDesktopConfig: () => ({ baseUrl: 'https://example.test' }),
        app: { getVersion: () => '0.1.0' },
        previewRevision: 0,
        URL,
        AbortController,
        ActivationCandidateChanged,
        buildUpdateCheckUrl: () => 'https://example.test/check',
        getJson: async () => ({ has_update: true, latest: selected }),
        parseUpdateCheckResult: (value: unknown) => value,
        monotonicUpdateResult: (_v: unknown, _c: unknown, value: unknown) => value,
        authorizeActivation: async (value: LatestVersionMeta) => {
          assert.deepEqual(value, selected)
          await grant()
          return () => assert.equal(locked(), true)
        },
      }
      runInNewContext(
        functions([
          'checkForUpdate',
          'validateListedCandidate',
          'writeRejectedUpdates',
          'readRejectedUpdate',
          'rejectedUpdatePath',
          'isUpdateRejected',
        ]),
        cold
      )
      return cold.exports
    }
    let api = restart()
    assert.equal(api.isUpdateRejected(artifact(0)), true)
    await assert.rejects(
      api.checkForUpdate(() => {}),
      /offline/
    )
    assert.equal(api.isUpdateRejected(selected), true)
    grant = async () => {}
    assert.equal((await api.checkForUpdate(() => {})).latest?.id, selected.id)
    const first = selected
    api = restart()
    assert.equal(api.isUpdateRejected(first), false)
    assert.equal(api.isUpdateRejected({ ...first, sha512: 'b'.repeat(128) }), true)
    assert.equal(api.isUpdateRejected(artifact(0)), true)
    assert.ok(statSync(rejections.historyPath(path)).size <= rejections.HISTORY_LIMIT)
    await context.exports.discardRejectedUpdate(first, () => {})
    assert.equal(api.isUpdateRejected(first), true)
    grant = () => context.exports.discardRejectedUpdate(first, () => {})
    await assert.rejects(
      api.checkForUpdate(() => {}),
      /rejection changed/
    )
    assert.equal(restart().isUpdateRejected(first), true)
    grant = async () => {}
    for (let index = 0; index < 100; index++) {
      selected = artifact(index + 5000)
      await api.checkForUpdate(() => {})
    }
    assert.equal(api.isUpdateRejected(first), true)
    assert.equal(api.isUpdateRejected(selected), false)
    assert.equal(api.isUpdateRejected(artifact(0)), true)
    assert.ok(statSync(rejections.historyPath(path)).size <= rejections.HISTORY_LIMIT)
  })
}

test('a legacy ID-only rejection never releases another digest on precise revalidation', async (t) => {
  const { root, context } = diskHarness(t)
  const path = join(root, 'rejected.json')
  writeJson(path, { id: candidate.id, revision: 'legacy' })
  const scope = {
    ...context,
    archType: () => 'darwin-arm64',
    resolveDesktopConfig: () => ({ baseUrl: 'https://example.test' }),
    app: { getVersion: () => '0.1.0' },
    previewRevision: 0,
    URL,
    AbortController,
    ActivationCandidateChanged,
    buildUpdateCheckUrl: () => 'https://example.test/check',
    getJson: async () => ({ has_update: true, latest: candidate }),
    parseUpdateCheckResult: (value: unknown) => value,
    monotonicUpdateResult: (_v: unknown, _c: unknown, value: unknown) => value,
    authorizeActivation: async () => () => {},
  }
  const check = runInNewContext(
    functions([
      'checkForUpdate',
      'validateListedCandidate',
      'readRejectedUpdate',
      'rejectedUpdatePath',
      'writeRejectedUpdates',
    ]) + '\nexports.checkForUpdate',
    scope
  )
  await Promise.all([check(() => {}), check(() => {})])
  assert.equal(context.exports.isUpdateRejected(candidate), false)
  assert.equal(context.exports.isUpdateRejected({ ...candidate, sha512: 'b'.repeat(128) }), true)
  const unrelated = { ...candidate, id: 'unrelated' }
  assert.equal(context.exports.isUpdateRejected(unrelated), false)
  const marker = JSON.parse(readRecord(path, 4096).toString('utf8'))
  assert.equal(marker.id, candidate.id)
  assert.equal(marker.revision, 'legacy')
  // An old client may revalidate the ID and delete its single record.
  rmSync(path)
  assert.equal(context.exports.isUpdateRejected(candidate), false)
  assert.equal(context.exports.isUpdateRejected({ ...candidate, sha512: 'b'.repeat(128) }), true)
  assert.equal(context.exports.isUpdateRejected(unrelated), false)
})

test('manual selection saves a 409 before another selection can prepare the same artifact', async (t) => {
  const { context } = diskHarness(t)
  const select = () => context.exports.validateListedCandidate(candidate, 'selection', () => {})
  let eligibility = 0
  let grants = 0
  Object.assign(context, {
    validatePreviewCandidate: async () => {
      eligibility++
      throw new ActivationCandidateChanged('preview withdrawn')
    },
    authorizeActivation: async () => {
      grants++
      throw new Error('offline')
    },
  })
  await assert.rejects(select, ActivationCandidateChanged)
  assert.equal(context.exports.isUpdateRejected(candidate), true)
  await assert.rejects(select, /offline/)
  assert.equal(eligibility, 1)
  assert.equal(grants, 1)
  assert.equal(context.exports.isUpdateRejected(candidate), true)
  Object.assign(context, { authorizeActivation: async () => () => {} })
  await select()
  assert.equal(context.exports.isUpdateRejected(candidate), false)
})

test('a 409 in an overlapping online revalidation fences out an earlier grant', async (t) => {
  const { context } = diskHarness(t)
  const check = () => context.exports.validateListedCandidate(candidate, 'listing', () => {})
  await context.exports.discardRejectedUpdate(candidate, () => {})
  const original = context.exports.read()!.revision
  let grant!: (guard: () => void) => void
  Object.assign(context, {
    authorizeActivation: () =>
      new Promise<() => void>((resolve) => {
        grant = resolve
      }),
  })
  const previous = check()
  Object.assign(context, {
    authorizeActivation: async () => {
      throw new ActivationCandidateChanged('withdrawn again')
    },
  })
  await assert.rejects(check, ActivationCandidateChanged)
  assert.notEqual(context.exports.read()!.revision, original)
  grant(() => {})
  await assert.rejects(previous, /rejection changed/)
  assert.equal(context.exports.isUpdateRejected(candidate), true)
})

test('each observed legacy rejection survives the next old writer without another modern mutation', (t) => {
  const { root, context, locked } = diskHarness(t)
  const path = join(root, 'rejected.json')
  const other = { ...candidate, id: 'other' }
  let imports = 0
  let locks = 0
  const writer = context.desktopDirectoryWriter
  context.desktopDirectoryWriter = () => {
    locks++
    return writer()
  }
  const write = context.writeJson
  context.writeJson = (target, value) => {
    assert.equal(locked(), true)
    assert.equal(target, rejections.historyPath(path))
    imports++
    write(target, value)
  }
  for (const item of [candidate, other]) {
    writeJson(path, { id: item.id, revision: randomUUID() })
    assert.equal(context.exports.isUpdateRejected(item), true)
    assert.equal(context.exports.isUpdateRejected(candidate), true)
  }
  rmSync(path)
  assert.equal(context.exports.isUpdateRejected(candidate), true)
  assert.equal(context.exports.isUpdateRejected(other), true)
  assert.equal(context.exports.isUpdateRejected({ ...candidate, id: 'unrelated' }), false)
  assert.equal(imports, 2)
  assert.equal(locks, 2)
})

test('a failed legacy import cannot publish an eligibility decision', (t) => {
  const { root, context } = diskHarness(t)
  writeJson(join(root, 'rejected.json'), { id: candidate.id, revision: 'old' })
  const write = context.writeJson
  context.writeJson = () => {
    throw new Error('history unavailable')
  }
  assert.throws(
    () => context.exports.isUpdateRejected({ ...candidate, id: 'other' }),
    /history unavailable/
  )
  context.writeJson = write
  assert.equal(context.exports.isUpdateRejected(candidate), true)
})

test('a concurrent grant and legacy replacement win over the unlocked import probe', async (t) => {
  const { root, context, locked } = diskHarness(t)
  const path = join(root, 'rejected.json')
  const history = rejections.historyPath(path)
  const other = { ...candidate, id: 'other' }
  writeJson(path, { id: candidate.id, revision: 'legacy' })
  Object.assign(context, { authorizeActivation: async () => () => assert.equal(locked(), true) })
  await context.exports.validateListedCandidate(candidate, 'listing', () => {})
  const admitted = readFileSync(history)
  // Replay that completed grant and an old writer replacing its slot between
  // the first reader's optimistic probe and its acquisition of the shared lock.
  rmSync(history)
  const writer = context.desktopDirectoryWriter
  context.desktopDirectoryWriter = () => {
    context.desktopDirectoryWriter = writer
    writer().withRecordLock('rejected.lock', () => {
      writeFileSync(history, admitted)
      writeJson(path, { id: other.id, revision: 'replacement' })
    })
    return writer()
  }
  assert.equal(context.exports.isUpdateRejected(candidate), false)
  assert.equal(context.exports.isUpdateRejected(other), true)
  rmSync(path)
  assert.equal(context.exports.isUpdateRejected(candidate), false)
  assert.equal(context.exports.isUpdateRejected({ ...candidate, sha512: 'b'.repeat(128) }), true)
  assert.equal(context.exports.isUpdateRejected(other), true)
})

test('mixed-version rejection writes and an interrupted compatibility write preserve history', async (t) => {
  const { root, context } = diskHarness(t)
  context.macHandoffCommitted = () => true
  const path = join(root, 'rejected.json')
  const newer = { ...candidate, id: 'newer' }
  const other = { ...candidate, id: 'other' }
  await context.exports.discardRejectedUpdate(candidate, () => {})
  writeJson(path, { id: other.id, revision: 'written-by-old-client' })
  assert.equal(context.exports.isUpdateRejected(candidate), true)
  assert.equal(context.exports.isUpdateRejected(other), true)
  const write = context.writeJson
  context.writeJson = (target, value) => {
    if (target === path) throw new Error('interrupted legacy publication')
    write(target, value)
  }
  await assert.rejects(
    context.exports.discardRejectedUpdate(newer, () => {}),
    /interrupted/
  )
  assert.equal(JSON.parse(readRecord(path, 4096).toString('utf8')).id, other.id)
  assert.throws(() => context.exports.isUpdateRejected(newer), /interrupted/)
  context.writeJson = write
  for (const item of [candidate, newer, other])
    assert.equal(context.exports.isUpdateRejected(item), true)
  assert.equal(existsSync(rejections.pendingPath(path)), false)
  const marker = JSON.parse(readRecord(path, 4096).toString('utf8'))
  assert.equal(marker.id, newer.id)
  assert.equal(typeof marker.revision, 'string')
  rmSync(path)
  for (const item of [candidate, newer, other])
    assert.equal(context.exports.isUpdateRejected(item), true)
})

for (const oldAction of ['keep', 'replace', 'remove'] as const) {
  test(`interrupted revocation is visible to the old reader and survives a legacy ${oldAction}`, async (t) => {
    const { root, context } = diskHarness(t)
    context.macHandoffCommitted = () => true
    const path = join(root, 'rejected.json')
    const history = rejections.historyPath(path)
    const pending = rejections.pendingPath(path)
    const earlier = { ...candidate, id: 'earlier' }
    const later = { ...candidate, id: 'later' }
    await context.exports.discardRejectedUpdate(earlier, () => {})
    const before = readFileSync(history)
    const write = context.writeJson
    context.writeJson = (target, value) => {
      if (target === history) {
        assert.equal(JSON.parse(readRecord(path, 4096).toString('utf8')).id, candidate.id)
        throw new Error('history commit interrupted')
      }
      write(target, value)
    }
    await assert.rejects(
      context.exports.discardRejectedUpdate(candidate, () => {}),
      /history commit interrupted/
    )
    assert.deepEqual(readFileSync(history), before)
    if (oldAction === 'replace') writeJson(path, { id: later.id, revision: 'legacy' })
    if (oldAction === 'remove') rmSync(path)
    context.writeJson = write
    for (const item of [earlier, candidate])
      assert.equal(context.exports.isUpdateRejected(item), true)
    assert.equal(context.exports.isUpdateRejected(later), oldAction === 'replace')
    assert.equal(existsSync(pending), false)
    assert.equal(
      JSON.parse(readRecord(path, 4096).toString('utf8')).id,
      oldAction === 'replace' ? later.id : candidate.id
    )
  })
}

for (const action of ['replaces', 'restores'] as const) {
  test(`repeated pending recovery preserves an observed legacy rejection after the old writer ${action} its marker`, async (t) => {
    const { root, context } = diskHarness(t)
    const path = join(root, 'rejected.json')
    const pending = rejections.pendingPath(path)
    const observed = { ...candidate, id: 'observed-by-recovery' }
    const later = { ...candidate, id: 'later' }
    context.rmSync = (...args) => {
      if (args[0] === pending) throw new Error('pending cleanup interrupted')
      rmSync(...args)
    }
    await assert.rejects(
      context.exports.discardRejectedUpdate(candidate, () => {}),
      /pending cleanup interrupted/
    )
    const original = JSON.parse(readRecord(path, 4096).toString('utf8'))
    writeJson(path, { id: observed.id, revision: 'observed' })
    for (let attempt = 0; attempt < 2; attempt++)
      assert.throws(() => context.exports.isUpdateRejected(observed), /pending cleanup interrupted/)

    writeJson(path, action === 'replaces' ? { id: later.id, revision: 'later' } : original)
    context.rmSync = rmSync
    assert.equal(
      context.exports.isUpdateRejected(observed),
      true,
      'the imported rejection survives'
    )
    assert.equal(context.exports.isUpdateRejected(candidate), true)
    assert.equal(context.exports.isUpdateRejected(later), action === 'replaces')
    assert.equal(context.exports.isUpdateRejected({ ...candidate, id: 'unrelated' }), false)
    assert.equal(existsSync(pending), false)
  })
}

function writePendingRejection(path: string, state: rejections.State, rejected: LatestVersionMeta) {
  const { history, marker } = rejections.publication(path, state, rejected, readRecord)
  assert.ok(marker)
  writeJson(rejections.pendingPath(path), { ...history, marker })
  writeJson(path, marker)
}

for (const [committedKind, pendingKind] of [
  ['wildcard', 'wildcard'],
  ['compact', 'compact'],
  ['wildcard', 'compact'],
  ['compact', 'wildcard'],
] as const) {
  test(`replaying ${committedKind} and ${pendingKind} rejection histories preserves only their shared digest grants`, (t) => {
    const { root, context } = diskHarness(t)
    const path = join(root, 'rejected.json')
    const committedOnly = { ...candidate, sha512: 'b'.repeat(128) }
    const pendingOnly = { ...candidate, sha512: 'c'.repeat(128) }
    const withdrawn = { ...candidate, sha512: 'd'.repeat(128) }
    const base = {
      wildcard: [{ id: candidate.id, revision: 'before' }],
      compact: { schema: 2, revision: 'before', allowed: [] },
    } satisfies Record<typeof committedKind, rejections.State>
    const committed = rejections.admit(
      rejections.admit(base[committedKind], candidate),
      committedOnly
    )
    const pending = rejections.admit(rejections.admit(base[pendingKind], candidate), pendingOnly)
    const intent = rejections.reject(pending, withdrawn)
    const history = rejections.publication(path, committed, undefined, readRecord).history
    writeJson(rejections.historyPath(path), history)
    writePendingRejection(path, intent, withdrawn)

    context.rmSync = (...args) => {
      if (args[0] === rejections.pendingPath(path)) throw new Error('pending cleanup interrupted')
      rmSync(...args)
    }
    const revision = () =>
      rejections.rejectedRevision(rejections.load(path, readRecord).state, withdrawn)
    const before = revision()
    assert.ok(before)
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.throws(
        () => context.exports.isUpdateRejected(withdrawn),
        /pending cleanup interrupted/
      )
      assert.equal(revision(), before)
    }
    context.rmSync = rmSync
    assert.equal(context.exports.isUpdateRejected(candidate), false)
    for (const item of [committedOnly, pendingOnly, withdrawn])
      assert.equal(context.exports.isUpdateRejected(item), true)
    assert.equal(
      context.exports.isUpdateRejected({ ...candidate, id: 'unrelated' }),
      committedKind === 'compact' || pendingKind === 'compact'
    )
    assert.equal(revision(), before)
    assert.equal(existsSync(rejections.pendingPath(path)), false)
  })
}

test('an exact pending rejection preserves only the shared exceptions of duplicate legacy scopes', (t) => {
  const { root, context } = diskHarness(t)
  const path = join(root, 'rejected.json')
  const leftOnly = { ...candidate, sha512: 'b'.repeat(128) }
  const rightOnly = { ...candidate, sha512: 'c'.repeat(128) }
  const withdrawn = { ...candidate, sha512: 'd'.repeat(128) }
  const repeated = { ...candidate, id: 'twice-revoked' }
  const exact = { id: repeated.id, sha512: repeated.sha512 }
  const committed = [
    { id: candidate.id, revision: 'left', allowed: [candidate.sha512, leftOnly.sha512] },
    { id: candidate.id, revision: 'right', allowed: [candidate.sha512, rightOnly.sha512] },
    { ...exact, revision: 'first' },
    { ...exact, revision: 'second' },
  ]
  const history = rejections.publication(path, committed, undefined, readRecord).history
  writeJson(rejections.historyPath(path), history)
  writePendingRejection(path, rejections.reject([], withdrawn), withdrawn)

  assert.equal(context.exports.isUpdateRejected(candidate), false)
  for (const item of [leftOnly, rightOnly, withdrawn, repeated])
    assert.equal(context.exports.isUpdateRejected(item), true, item.sha512)
  assert.equal(context.exports.isUpdateRejected({ ...candidate, id: 'unrelated' }), false)
  const revision = rejections.rejectedRevision(rejections.load(path, readRecord).state, repeated)
  assert.ok(revision)
  assert.notEqual(revision, 'first')
  assert.notEqual(revision, 'second')
})

test('a valid pending rejection cannot release artifacts from a damaged committed history', async (t) => {
  const { root, context } = diskHarness(t)
  const path = join(root, 'rejected.json')
  const unrelated = { ...candidate, id: 'unrelated' }
  writeFileSync(rejections.historyPath(path), '{')
  writePendingRejection(path, rejections.reject([], candidate), candidate)
  assert.equal(context.exports.isUpdateRejected(unrelated), true)
  assert.equal(context.exports.isUpdateRejected(candidate), true)
  Object.assign(context, { authorizeActivation: async () => () => {} })
  await context.exports.validateListedCandidate(unrelated, 'listing', () => {})
  assert.equal(context.exports.isUpdateRejected(unrelated), false)
  assert.equal(context.exports.isUpdateRejected({ ...unrelated, sha512: 'b'.repeat(128) }), true)
  assert.equal(context.exports.isUpdateRejected(candidate), true)
})

test('a pending marker inconsistent with its history requires fresh authorization', async (t) => {
  const { root, context } = diskHarness(t)
  const path = join(root, 'rejected.json')
  const { marker, history } = rejections.publication(
    path,
    rejections.reject([], candidate),
    candidate,
    readRecord
  )
  writeJson(rejections.pendingPath(path), { ...history, marker, state: [] })
  for (const item of [candidate, { ...candidate, id: 'other' }]) {
    assert.equal(context.exports.isUpdateRejected(item), true)
  }
  assert.equal(existsSync(rejections.pendingPath(path)), false)
  assert.deepEqual(JSON.parse(readRecord(path, 4096).toString('utf8')).allowed, [])
})

test('a grant keeps the old denial until its history has committed', async (t) => {
  const { root, context } = diskHarness(t)
  const path = join(root, 'rejected.json')
  await context.exports.discardRejectedUpdate(candidate, () => {})
  Object.assign(context, { authorizeActivation: async () => () => {} })
  const write = context.writeJson
  context.writeJson = (target, value) => {
    if (target === rejections.historyPath(path)) throw new Error('grant commit interrupted')
    write(target, value)
  }
  await assert.rejects(
    context.exports.validateListedCandidate(candidate, 'listing', () => {}),
    /grant commit interrupted/
  )
  assert.equal(context.exports.isUpdateRejected(candidate), true)
  assert.equal(JSON.parse(readRecord(path, 4096).toString('utf8')).id, candidate.id)
  assert.equal(existsSync(rejections.pendingPath(path)), false)
})

test('a release ID exceeding the old reader limit publishes a bounded denial', async (t) => {
  const { root, context } = diskHarness(t)
  context.macHandoffCommitted = () => true
  const long = { ...candidate, id: 'x'.repeat(5000) }
  await context.exports.discardRejectedUpdate(long, () => {})
  const marker = JSON.parse(readRecord(join(root, 'rejected.json'), 4096).toString('utf8'))
  assert.equal(marker.id, undefined)
  assert.deepEqual(marker.allowed, [])
  assert.equal(context.exports.isUpdateRejected(long), true)
  assert.equal(context.exports.isUpdateRejected(candidate), false)
})

test('corrupt and oversized legacy rejections never become an authorization record', async (t) => {
  for (const bytes of [
    'x'.repeat(rejections.MAX_BYTES + 1),
    JSON.stringify({ schema: 2, revision: 'scope', allowed: [], id: candidate.id }),
    JSON.stringify({
      schema: 2,
      revision: 'scope',
      allowed: [],
      padding: 'x'.repeat(rejections.MAX_BYTES),
    }),
    JSON.stringify([{ id: 'a'.repeat(rejections.MAX_BYTES) }]),
  ]) {
    const { root, context } = diskHarness(t)
    const path = join(root, 'rejected.json')
    writeFileSync(path, bytes)
    assert.throws(() => context.exports.isUpdateRejected(candidate))
    await assert.rejects(context.exports.discardRejectedUpdate(candidate, () => {}))
    assert.equal(readFileSync(path, 'utf8'), bytes)
    assert.equal(context.exports.isUpdateRejected(candidate), true)
  }
})

for (const [name, file, bytes] of [
  ['invalid history JSON', 'rejections.json', '{'],
  ['invalid history envelope', 'rejections.json', '{}'],
  [
    'invalid history state',
    'rejections.json',
    JSON.stringify({
      schema: 1,
      previous: 'a'.repeat(64),
      projected: 'b'.repeat(64),
      state: [null],
    }),
  ],
  ['oversized history', 'rejections.json', 'a'.repeat(rejections.HISTORY_LIMIT + 1)],
  ['oversized legacy file', 'rejected.json', 'a'.repeat(1024 * 1024 + 1)],
  ['empty legacy array', 'rejected.json', '[]'],
]) {
  test(`${name} preserves evidence and requires an online grant for the exact artifact`, async (t) => {
    const { root, context, locked } = diskHarness(t)
    const path = join(root, file)
    writeFileSync(path, bytes)
    context.readRecord = (...args) => {
      if (args[0] === path && file === 'rejected.json') assert.ok(args[1] <= rejections.MAX_BYTES)
      return readRecord(...args)
    }
    const { isUpdateRejected, validateListedCandidate, commitInstallableCandidate } =
      context.exports
    const check = () => validateListedCandidate(candidate, 'listing', () => {})
    Object.assign(context, {
      authorizeActivation: async () => {
        throw new Error('offline')
      },
    })
    assert.equal(isUpdateRejected(candidate), true)
    assert.throws(
      () =>
        commitInstallableCandidate(
          candidate,
          () => assert.fail(),
          () => {}
        ),
      ActivationCandidateChanged
    )
    await assert.rejects(check, /offline/)
    assert.equal(readFileSync(path, 'utf8'), bytes)

    // Even an identical replacement from another process invalidates the pending grant.
    Object.assign(context, {
      authorizeActivation: async () => {
        writeFileSync(path + '.replacement', bytes)
        renameSync(path + '.replacement', path)
        return () => assert.equal(locked(), true)
      },
    })
    await assert.rejects(check, /rejection changed/)
    assert.equal(isUpdateRejected(candidate), true)
    Object.assign(context, { authorizeActivation: async () => () => assert.equal(locked(), true) })
    await check()
    assert.equal(isUpdateRejected(candidate), false)
    assert.equal(isUpdateRejected({ ...candidate, sha512: 'b'.repeat(128) }), true)
  })
}

test('a damaged rejection history keeps the observed denial if its pathname disappears after reading', (t) => {
  const { root } = diskHarness(t)
  const path = join(root, 'rejected.json')
  const history = rejections.historyPath(path)
  for (const bytes of ['{', 'x'.repeat(rejections.HISTORY_LIMIT + 1)]) {
    writeFileSync(history, bytes)
    const before = rejections.rejectedRevision(rejections.load(path, readRecord).state, candidate)
    assert.ok(before)
    const observed = rejections.load(path, (...args) => {
      try {
        return readRecord(...args)
      } finally {
        if (args[0] === history) rmSync(history)
      }
    })
    assert.equal(rejections.rejectedRevision(observed.state, candidate), before)
    assert.equal(observed.imported, undefined)
  }
})

test('a new legacy rejection fences a grant obtained against damaged modern history', async (t) => {
  const { root, context } = diskHarness(t)
  const path = join(root, 'rejected.json')
  writeFileSync(rejections.historyPath(path), '{')
  Object.assign(context, {
    authorizeActivation: async () => {
      writeJson(path, { id: candidate.id, revision: 'new' })
      return () => {}
    },
  })
  await assert.rejects(
    context.exports.validateListedCandidate(candidate, 'listing', () => {}),
    /rejection changed/
  )
  assert.equal(context.exports.isUpdateRejected(candidate), true)
  assert.equal(readFileSync(rejections.historyPath(path), 'utf8'), '{')
})

test('history read failures propagate before granting authority', (t) => {
  const { root, context } = diskHarness(t)
  const history = rejections.historyPath(join(root, 'rejected.json'))
  const denied = Object.assign(new Error('access denied'), { code: 'EACCES' })
  context.readRecord = (path, limit) => {
    if (path === history) throw denied
    return readRecord(path, limit)
  }
  assert.throws(
    () => context.exports.isUpdateRejected(candidate),
    (error) => error === denied
  )
})

for (const [name, oldState] of [
  ['compacted', { schema: 2, revision: 'old', allowed: [] }],
  ['wildcard', [{ id: candidate.id, revision: 'old' }]],
] satisfies [string, rejections.State][]) {
  test(`first import of ${name} legacy history does not grant an old exception`, async (t) => {
    const { root, context } = diskHarness(t)
    const path = join(root, 'rejected.json')
    const old = rejections.admit(oldState, candidate)
    assert.equal(rejections.rejectedRevision(old, candidate), undefined)
    writeJson(path, old)
    assert.equal(context.exports.isUpdateRejected(candidate), true)
    Object.assign(context, { authorizeActivation: async () => () => {} })
    await context.exports.validateListedCandidate(candidate, 'listing', () => {})
    assert.equal(context.exports.isUpdateRejected(candidate), false)
    assert.equal(context.exports.isUpdateRejected({ ...candidate, sha512: 'b'.repeat(128) }), true)
  })
}

test('rejection readers refuse named directories and hardlinked regular files', (t) => {
  const { root, context } = diskHarness(t)
  const path = join(root, 'rejected.json')
  const external = join(root, 'external')
  writeJson(external, { id: 'external', revision: 'external' })
  for (const file of [path, rejections.historyPath(path)]) {
    mkdirSync(file)
    assert.throws(() => context.exports.isUpdateRejected(candidate), /non-regular/)
    rmSync(file, { recursive: true })
    linkSync(external, file)
    assert.throws(() => context.exports.isUpdateRejected(candidate), /linked/)
    rmSync(file)
  }
  assert.equal(JSON.parse(readFileSync(external, 'utf8')).id, 'external')
})

test('a rejection symlink cannot grant access or disguise a dangling record as missing', (t) => {
  const { root, context } = diskHarness(t)
  const path = join(root, 'rejected.json')
  const external = join(root, 'external')
  for (const file of [path, rejections.historyPath(path)]) {
    try {
      symlinkSync(external, file, 'file')
    } catch (error) {
      if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM')
        return t.skip('Windows symlink privilege unavailable')
      throw error
    }
    assert.throws(() => context.exports.isUpdateRejected(candidate), /linked/)
    writeJson(external, { id: 'external', revision: 'external' })
    assert.throws(() => context.exports.isUpdateRejected(candidate), /linked/)
    rmSync(file)
    rmSync(external)
  }
})
