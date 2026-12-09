import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { execFile, spawn } from 'node:child_process'
import {
  activationCommitGuard,
  ActivationExpired,
  commitWithActivation,
} from './update-authorization.ts'
import { EventEmitter, once } from 'node:events'
import { createHash } from 'node:crypto'
import fs, { readFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { runInNewContext } from 'node:vm'
import { InstallationProgress } from './installation.ts'
import { preparedFixturePath } from '../../../tests/helpers/squirrel.ts'
import {
  mkdtemp,
  mkdir,
  chmod,
  rm,
  writeFile,
  symlink,
  truncate,
  access,
  realpath,
  rename,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual, promisify } from 'node:util'
import { writeJson, writeRecord } from './journal.ts'
import {
  captureDirectory,
  capturePreparedDirectory,
  retryableSquirrelCopyObservation,
  retryableSquirrelObservation,
  squirrelCaptureMatches,
  SquirrelInstallation,
  SquirrelPreparationProbeRetry,
  SquirrelPreparationRequiresUser,
  SquirrelAuthorizationCancelled,
  SquirrelSourceVerificationRetry,
  discardOnTerminalSquirrelFailure,
  readSquirrelHandoff,
  abandonedSquirrelRequest,
  squirrelFeed,
  shipItDiagnostics,
  squirrelJobLabel,
  squirrelCancelledAuthorization,
  SQUIRREL_HANDOFF_FAILED_EVENT,
  type SquirrelHandoff,
  type SquirrelArchive,
  type SquirrelBinding,
  type SquirrelNativeRequest,
  type SquirrelRecordMutation,
  type SquirrelSourceVerifier,
  validSquirrelBinding,
} from './squirrel.ts'
import { assertSquirrelArchiveSize, MAX_SQUIRREL_ARCHIVE_BYTES } from './archive.ts'
import { updaterFunctions } from './previewcache.fixture.ts'
import { macRestartFailure } from './recovery.ts'
import { updateHandoffAction } from '../../common/contracts/updates.ts'
import {
  inspectSquirrelIdle,
  inspectSquirrelAuthorizationCancellation,
  inspectSquirrelStartup,
  squirrelNativeRequestAbsent,
} from './squirrelstartup.ts'

const identity: SquirrelHandoff = {
  version: '0.2.0',
  buildNumber: '2026100902',
  candidate: 'build-two',
  at: 1,
  state: 'requested',
}
const validGrant = () => {}
const run = promisify(execFile)
const FEED_ASSERTION_TIMEOUT_MS = 10_000

async function expectFeedRejection(t: Pick<TestContext, 'after'>, archive: SquirrelArchive) {
  await assert.rejects(async () => {
    const feed = await squirrelFeed(archive)
    t.after(() => feed.close())
  })
}
async function fixture(t: { after: (callback: () => Promise<void>) => void }): Promise<{
  directory: string
  record: string
  archive: SquirrelArchive
  bytes: Buffer
}> {
  const directory = await mkdtemp(join(tmpdir(), 'squirrel-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await mkdir(join(directory, 'Contents'))
  const bytes = Buffer.alloc(200_000, 'a')
  const path = join(directory, 'application.zip')
  await writeFile(path, bytes)
  return {
    directory,
    record: join(directory, 'handoff.json'),
    bytes,
    archive: { path, size: bytes.length, sha512: createHash('sha512').update(bytes).digest('hex') },
  }
}
class Updater extends EventEmitter {
  url = ''
  headers?: Record<string, string>
  checks = 0
  quits = 0
  grant = {
    commit: (_binding: SquirrelBinding, admit: () => void) => admit(),
    quit: () => this.quitAndInstall(),
  }
  initializeError = false
  check = (): void => {}
  setFeedURL({ url, headers }: { url: string; headers?: Record<string, string> }): void {
    this.url = url
    this.headers = headers
    if (this.initializeError) this.emit('error', new Error('unsigned application'))
  }
  checkForUpdates(): void {
    this.checks++
    this.check()
  }
  quitAndInstall(): void {
    this.quits++
  }
}

test(
  'a publisher crash before the native request permits a qualified replacement',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const f = await fixture(t)
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'])
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill()
    })
    await once(child, 'spawn')
    const prior: SquirrelHandoff = {
      ...identity,
      candidate: 'crashed',
      sourcePid: child.pid,
      binding: {
        schema: 1,
        requestId: 'c'.repeat(64),
        candidate: 'crashed',
        size: f.archive.size,
        sha512: f.archive.sha512,
      },
    }
    assert.equal(abandonedSquirrelRequest(prior), false)
    const stopped = once(child, 'exit')
    child.kill('SIGKILL')
    await stopped
    assert.equal(abandonedSquirrelRequest(prior), true)
    await writeFile(f.record, JSON.stringify(prior))
    const bundle = 'org.scholarseed.fixture'
    const cache = await realpath(f.directory)
    const application = join(cache, 'Fixture.app')
    const helper = join(application, 'Contents/Frameworks/Squirrel.framework/Resources/ShipIt')
    await mkdir(dirname(helper), { recursive: true })
    await writeFile(helper, 'fixture')
    const directory = join(f.directory, `${bundle}.ShipIt`)
    await mkdir(directory)
    const state = join(directory, 'ShipItState.plist')
    await writeFile(state, 'native request present')
    assert.equal(await inspectSquirrelIdle(cache, bundle, application, prior), false)
    const updater = new Updater()
    const installation = new SquirrelInstallation(updater, f.record, () => {}, 2_000)
    const authorize = async () => () => {}
    const prepare = () =>
      installation.prepare(f.archive, identity, authorize, false, () =>
        squirrelNativeRequestAbsent(f.directory, bundle)
      )
    await assert.rejects(prepare(), /already exists/)
    assert.deepEqual(readSquirrelHandoff(f.record), prior)
    await rm(state)
    assert.equal(await inspectSquirrelIdle(cache, bundle, application, prior), true)
    updater.check = () => updater.emit('error', new Error('fixture ends after publication'))
    await assert.rejects(prepare())
    assert.equal(updater.checks, 1)
    assert.equal(readSquirrelHandoff(f.record)?.candidate, identity.candidate)
  }
)

test('a legacy request without a PID can be replaced only after publisher and native checks', async (t) => {
  const f = await fixture(t)
  const prior: SquirrelHandoff = {
    ...identity,
    binding: {
      schema: 1,
      requestId: 'c'.repeat(64),
      candidate: identity.candidate,
      size: f.archive.size,
      sha512: f.archive.sha512,
    },
  }
  await writeFile(f.record, JSON.stringify(prior))
  const bundle = 'org.scholarseed.fixture'
  const directory = join(f.directory, `${bundle}.ShipIt`)
  await mkdir(directory)
  const state = join(directory, 'ShipItState.plist')
  const updater = new Updater()
  let publisherAbsent = false
  const installation = new SquirrelInstallation(updater, f.record, () => {}, 2_000)
  const authorize = async () => () => {}
  const prepare = () =>
    installation.prepare(
      f.archive,
      identity,
      authorize,
      false,
      (current) =>
        abandonedSquirrelRequest(current, () => publisherAbsent) &&
        squirrelNativeRequestAbsent(f.directory, bundle)
    )
  assert.equal(abandonedSquirrelRequest(prior), false)
  await assert.rejects(prepare(), /already exists/)
  publisherAbsent = true
  await writeFile(state, 'original native state survived')
  await assert.rejects(prepare(), /already exists/)
  assert.deepEqual(readSquirrelHandoff(f.record), prior)
  assert.equal(updater.checks, 0)
  await rm(state)
  updater.check = () => updater.emit('error', new Error('fixture ends after publication'))
  await assert.rejects(prepare())
  assert.equal(updater.checks, 1)
  assert.equal(readSquirrelHandoff(f.record)?.sourcePid, process.pid)
})

test('two publishers sharing one record can begin only one native request', async (t) => {
  const f = await fixture(t)
  const first = new Updater()
  const second = new Updater()
  let entered!: () => void
  const published = new Promise<void>((resolve) => {
    entered = resolve
  })
  first.check = entered
  const current = new SquirrelInstallation(first, f.record, () => {}, 2_000)
  const competing = new SquirrelInstallation(second, f.record, () => {}, 2_000)
  const authorize = async () => () => {}
  const firstResult = assert.rejects(current.prepare(f.archive, identity, authorize))
  await published
  try {
    await assert.rejects(
      competing.prepare(f.archive, { ...identity, candidate: 'competing' }, authorize),
      /already exists/
    )
    assert.equal(readSquirrelHandoff(f.record)?.candidate, identity.candidate)
    assert.equal(second.checks, 0)
  } finally {
    first.emit('error', new Error('fixture finished'))
    await firstResult
  }
})

test('a second installation cannot replace an active handoff, even with replacement approval', async (t) => {
  const f = await fixture(t)
  const live = { ...identity, state: 'requested' }
  await writeFile(f.record, JSON.stringify(live))
  const updater = new Updater()
  const installation = new SquirrelInstallation(updater, f.record, () => {})
  await assert.rejects(
    installation.prepare(
      f.archive,
      identity,
      async () => () => {},
      true,
      () => true
    ),
    /already exists/
  )
  assert.equal(updater.checks, 0)
  assert.deepEqual(readSquirrelHandoff(f.record), live)
})

test(
  'a downloaded handoff requires a dead publisher and independent replacement proof',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const f = await fixture(t)
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'])
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill()
    })
    await once(child, 'spawn')
    const prior = { ...identity, state: 'downloaded', sourcePid: child.pid }
    await writeFile(f.record, JSON.stringify(prior))
    const updater = new Updater()
    let approved = true
    const installation = new SquirrelInstallation(updater, f.record, () => {})
    const authorize = async () => () => {}
    const prepare = () =>
      installation.prepare(f.archive, identity, authorize, false, () => approved)
    await assert.rejects(prepare(), /already exists/)
    assert.equal(updater.checks, 0)
    const exited = once(child, 'exit')
    child.kill()
    await exited
    approved = false
    await assert.rejects(prepare(), /already exists/)
    assert.deepEqual(readSquirrelHandoff(f.record), prior)
    approved = true
    updater.check = () => updater.emit('error', new Error('fixture stopped after publication'))
    await assert.rejects(prepare(), /installation error/)
    assert.equal(updater.checks, 1)
    assert.equal(readSquirrelHandoff(f.record)?.sourcePid, process.pid)
  }
)

for (const approved of [false, true]) {
  test(`first publication respects failed handoff replacement approval: ${approved}`, async (t) => {
    const f = await fixture(t)
    const failed = { ...identity, candidate: 'previous', state: 'failed' }
    await writeFile(f.record, JSON.stringify(failed))
    const updater = new Updater()
    updater.check = () => {
      const pending = readSquirrelHandoff(f.record)
      assert.equal(pending?.state, 'requested')
      assert.equal(pending?.candidate, identity.candidate)
      updater.emit('error', new Error('fixture stopped after publication'))
    }
    const installation = new SquirrelInstallation(updater, f.record, () => {})
    await assert.rejects(
      installation.prepare(
        f.archive,
        identity,
        async () => () => {},
        false,
        () => approved
      )
    )
    assert.equal(updater.checks, approved ? 1 : 0)
    if (!approved) assert.deepEqual(readSquirrelHandoff(f.record), failed)
  })
}

class InstallationFixture extends SquirrelInstallation {
  constructor(
    updater: Updater,
    record: string,
    diagnostic: (event: string, errorCode?: string) => void,
    timeout?: number,
    bind: (
      identity: SquirrelHandoff,
      verifySource?: SquirrelSourceVerifier
    ) => Promise<SquirrelNativeRequest> = async (candidate, verifySource) => {
      const source = {
        path: '/fixture/source',
        parent: { dev: 1, ino: 2, uid: 501 },
        item: { dev: 1, ino: 3, uid: 501 },
      }
      const request = {
        source,
        target: { ...source, path: '/fixture/target' },
        prepared: capturePreparedDirectory(preparedFixturePath(dirname(record))),
        binding: candidate.binding,
      }
      if (verifySource) await verifySource(source.path, request)
      return request
    },
    successor = false
  ) {
    super(updater, record, diagnostic, timeout, bind, undefined, successor)
  }
}

test('successor publication preserves the downloaded update until a guarded exact replacement', async (t) => {
  const { archive, record, directory } = await fixture(t)
  const sidecar = join(directory, 'successor.json')
  const source = new Updater(),
    next = new Updater()
  const previous = new InstallationFixture(source, record, () => {})
  const successor = new InstallationFixture(next, sidecar, () => {}, undefined, undefined, true)
  source.check = () => source.emit('update-downloaded')
  next.check = () => next.emit('update-downloaded')
  const authorize = async () => () => {}
  await previous.prepare(archive, identity, authorize)
  const first = readSquirrelHandoff(record)!
  const candidate = {
    ...identity,
    alternate: true as const,
    candidate: first.candidate,
    buildNumber: first.buildNumber,
  }
  const prepare = (verify: SquirrelSourceVerifier) =>
    successor.prepare(archive, candidate, authorize, false, undefined, verify)
  await assert.rejects(
    prepare(async () => {
      throw new SquirrelSourceVerificationRetry('ticket timeout')
    }),
    /ticket timeout/
  )
  assert.equal(previous.ready, true)
  assert.equal(successor.ready, false)
  assert.deepEqual(readSquirrelHandoff(record), first)
  await prepare(async (source, request) => {
    assert.equal(request.source.path, source)
    assert.equal(request.binding?.candidate, candidate.candidate)
  })
  assert.equal(next.checks, 1)
  assert.equal(successor.ready, false)
  assert.equal(successor.matches(archive, candidate), true)
  const second = readSquirrelHandoff(sidecar)!
  const mutate = (fn: (write: (value: SquirrelHandoff) => void) => void) =>
    fn((value) => writeJson(record, value))
  assert.throws(() => successor.quitAndInstall(validGrant), /not ready/)
  assert.equal(next.quits, 0)
  assert.throws(
    () =>
      successor.promoteTo(record, mutate, first, () => {
        throw new Error('activation expired')
      }),
    /activation expired/
  )
  writeJson(sidecar, { ...second, version: 'other' })
  assert.throws(() => successor.promoteTo(record, mutate, first, () => {}), /changed/)
  writeJson(sidecar, second)
  assert.throws(
    () => successor.promoteTo(record, mutate, { ...first, at: first.at + 1 }, () => {}),
    /changed/
  )
  assert.deepEqual(readSquirrelHandoff(record), first)
  successor.promoteTo(record, mutate, first, () => {})
  assert.equal(successor.ready, true)
  previous.detach()
  assert.equal(source.listenerCount('error'), 0)
  assert.deepEqual(readSquirrelHandoff(record), second)
  assert.throws(() => previous.quitAndInstall(validGrant), /not ready/)
  successor.quitAndInstall(validGrant)
  assert.equal(next.quits, 1)
  assert.equal(readSquirrelHandoff(record)?.state, 'installing')
  assert.deepEqual(readSquirrelHandoff(sidecar), second)
})

test('an interactive standby requires its own live root witness before promotion and final quit', async (t) => {
  const { archive, record, directory } = await fixture(t)
  const active = new Updater()
  const previous = new InstallationFixture(active, record, () => {})
  active.check = () => active.emit('update-downloaded')
  const authorize = async () => validGrant
  await previous.prepare(archive, identity, authorize)
  const original = readSquirrelHandoff(record)!
  const sidecar = join(directory, 'next.json')
  const next = new Updater()
  next.check = () => next.emit('update-downloaded')
  let live: boolean | undefined
  let binds = 0
  const successor = new SquirrelInstallation(
    next,
    sidecar,
    () => {},
    undefined,
    async (handoff, _verify, retain) => {
      assert.equal(handoff.alternate, true)
      binds++
      retain!(() => live)
      return {
        source: { ...original.nativeRequest!.source, path: '/fixture/standby/source' },
        target: original.nativeRequest!.target,
        binding: handoff.binding,
      }
    },
    undefined,
    true
  )
  const candidate = { ...identity, alternate: true as const }
  const prepare = () => successor.prepare(archive, candidate, authorize, true)
  await assert.rejects(prepare(), /could not be confirmed/)
  assert.equal(readSquirrelHandoff(sidecar)?.state, 'requested')
  live = true
  await prepare()
  assert.equal(binds, 1)
  assert.equal(next.checks, 1)
  assert.equal(successor.ready, false)
  assert.equal(successor.matches(archive, candidate), true)
  const mutate = (operation: (write: (value: SquirrelHandoff) => void) => void) =>
    operation((value) => writeJson(record, value))
  live = undefined
  assert.throws(
    () => successor.promoteTo(record, mutate, original, () => assert.fail()),
    SquirrelPreparationProbeRetry
  )
  assert.deepEqual(readSquirrelHandoff(record), original)
  live = false
  assert.throws(() => successor.promoteTo(record, mutate, original, () => {}), /changed/)
  assert.deepEqual(readSquirrelHandoff(record), original)
  live = true
  successor.promoteTo(record, mutate, original, () => {})
  const downloaded = readSquirrelHandoff(record)
  live = undefined
  assert.throws(() => successor.quitAndInstall(() => assert.fail()), SquirrelPreparationProbeRetry)
  assert.deepEqual(readSquirrelHandoff(record), downloaded)
  assert.equal(successor.installationRequested, false)
  live = false
  assert.throws(() => successor.quitAndInstall(validGrant), /prepared copy changed/)
  assert.equal(next.quits, 0)
  live = true
  successor.quitAndInstall(validGrant)
  assert.equal(next.quits, 1)
})

for (const fault of [
  'before-write',
  'before-rename',
  'after-rename',
  'interrupted-read',
  'unreadable',
  'release',
  'replaced',
  'reformatted',
  'unknown',
]) {
  test(`uncertain successor publication retains only the exact selected request: ${fault}`, async (t) => {
    const { archive, directory, record } = await fixture(t)
    const sidecar = join(directory, 'successor.json')
    const primary = new Updater(),
      next = new Updater()
    primary.check = () => primary.emit('update-downloaded')
    next.check = () => next.emit('update-downloaded')
    const original = new InstallationFixture(primary, record, () => {})
    const events: string[] = []
    const successor = new InstallationFixture(
      next,
      sidecar,
      (event) => events.push(event),
      undefined,
      undefined,
      true
    )
    const authorize = async () => () => {}
    await original.prepare(archive, identity, authorize)
    await successor.prepare(archive, { ...identity, candidate: 'next', alternate: true }, authorize)
    const prior = readSquirrelHandoff(record)!
    const published = readSquirrelHandoff(sidecar)!
    const verifiedBytes = Buffer.from(JSON.stringify(published, null, 2))
    const error = Object.assign(new Error(fault), {
      code:
        fault === 'unknown'
          ? 'OTHER'
          : fault === 'after-rename'
            ? 'ERR_LEASE_SYNC'
            : 'ERR_LEASE_RELEASE',
    })
    let fenced = false
    const mutate: SquirrelRecordMutation = (operation) => {
      if (fenced) throw new Error('Writer requires process exit')
      fenced = true
      if (fault === 'before-write') throw error
      operation((handoff, onAttempt) => {
        const bytes = Buffer.from(JSON.stringify(handoff, null, 2))
        onAttempt?.(bytes)
        if (fault === 'before-rename') throw error
        if (fault === 'reformatted') writeJson(record, published)
        else if (fault === 'replaced') writeJson(record, { ...handoff, at: handoff.at + 1 })
        else writeRecord(record, bytes)
        if (fault !== 'release') throw error
      })
      throw error
    }
    let reads = 0
    const readError = Object.assign(new Error('readback unavailable'), {
      code: fault === 'interrupted-read' ? 'EINTR' : 'EACCES',
    })
    const promote = () =>
      successor.promoteTo(
        record,
        mutate,
        prior,
        () => {},
        () => {
          reads++
          if ((fault === 'interrupted-read' && reads === 1) || fault === 'unreadable')
            throw readError
          return readFileSync(record)
        }
      )
    if (fault === 'after-rename' || fault === 'release' || fault === 'interrupted-read') {
      promote()
      assert.ok(events.includes('handoff-promotion-observed-after-writer-error'))
      assert.throws(() => successor.quitAndInstall(validGrant), /process exit/)
      assert.deepEqual(readSquirrelHandoff(record), published)
      assert.deepEqual(readFileSync(record), verifiedBytes)
    } else if (fault === 'unreadable') {
      assert.throws(
        promote,
        (actual) =>
          actual instanceof AggregateError && isDeepStrictEqual(actual.errors, [error, readError])
      )
      assert.ok(events.includes('handoff-promotion-requires-startup-reconciliation'))
      assert.equal(successor.ready, false)
      assert.equal(original.matches(archive, identity), false)
      assert.throws(() => successor.quitAndInstall(validGrant), /not ready/)
      assert.deepEqual(readFileSync(record), verifiedBytes)
    } else {
      assert.throws(promote, (actual) => actual === error)
      assert.throws(() => successor.quitAndInstall(validGrant), /not ready/)
      if (fault === 'before-write' || fault === 'before-rename')
        assert.deepEqual(readSquirrelHandoff(record), prior)
    }
    const expectedReads = fault === 'interrupted-read' ? 2 : 1
    assert.equal(reads, fault === 'before-write' || fault === 'unknown' ? 0 : expectedReads)
    assert.equal(next.quits, 0)
    assert.equal(primary.quits, 0)
    assert.deepEqual(readSquirrelHandoff(sidecar), published)
  })
}

test('retry of a restored installation requires a manual attempt, live proof and fresh activation', async (t) => {
  const { archive, record } = await fixture(t)
  const previousUpdater = new Updater()
  previousUpdater.check = () => previousUpdater.emit('update-downloaded')
  const previous = new InstallationFixture(previousUpdater, record, () => {})
  const authorize = async () => () => {}
  await previous.prepare(archive, identity, authorize)
  previous.quitAndInstall(validGrant)
  const installing = readSquirrelHandoff(record)!
  assert.equal(installing.state, 'installing')

  const updater = new Updater()
  updater.check = () => updater.emit('update-downloaded')
  const retry = new InstallationFixture(updater, record, () => {})
  await assert.rejects(
    retry.prepare(archive, identity, authorize, true, () => true),
    /already exists/
  )
  assert.deepEqual(readSquirrelHandoff(record), installing)

  const exited = await run(process.execPath, ['-p', 'process.pid'])
  const restored = { ...installing, sourcePid: Number(exited.stdout.trim()) }
  const proof = (current: SquirrelHandoff) =>
    isDeepStrictEqual(current, restored) ? current.nativeRequest! : false
  const unbound = { ...restored, nativeRequest: undefined }
  await writeFile(record, JSON.stringify(unbound))
  await assert.rejects(
    retry.prepare(archive, identity, authorize, true, () => true),
    /already exists/
  )
  await writeFile(record, JSON.stringify(restored))
  await assert.rejects(retry.prepare(archive, identity, authorize, false, proof), /already exists/)
  await assert.rejects(retry.prepare(archive, identity, authorize, true), /already exists/)
  await assert.rejects(
    retry.prepare(archive, identity, authorize, true, () => false),
    /already exists/
  )
  const refused = async () => () => {
    throw new Error('activation refused')
  }
  await assert.rejects(retry.prepare(archive, identity, refused, true, proof), /activation refused/)
  assert.deepEqual(readSquirrelHandoff(record), restored)

  const competing = { ...restored, at: restored.at + 1 }
  const replaceDuringAuthorization = async () => {
    await writeFile(record, JSON.stringify(competing))
    return () => {}
  }
  await assert.rejects(
    retry.prepare(archive, identity, replaceDuringAuthorization, true, proof),
    /already exists/
  )
  assert.deepEqual(readSquirrelHandoff(record), competing)
  await rm(record)
  await assert.rejects(retry.prepare(archive, identity, authorize, true, proof), /disappeared/)
  assert.equal(readSquirrelHandoff(record), null)
  assert.equal(updater.checks, 0)

  await writeFile(record, JSON.stringify(restored))
  await retry.prepare(archive, identity, authorize, true, proof)
  assert.equal(updater.checks, 1)
  assert.equal(updater.quits, 0)
  assert.equal(retry.matches(archive, identity), true)
  const replacement = readSquirrelHandoff(record)!
  assert.equal(replacement.state, 'downloaded')
  assert.notEqual(replacement.binding?.requestId, restored.binding?.requestId)
  assert.deepEqual(replacement.nativeRequest?.binding, replacement.binding)
})

test('loopback feed pins the archive and rejects wrong capability and browser origins', async (t) => {
  const { archive, bytes } = await fixture(t)
  const feed = await squirrelFeed(archive)
  try {
    const response = await fetch(feed.url)
    const payload = (await response.json()) as { url: string }
    assert.deepEqual(Buffer.from(await (await fetch(payload.url)).arrayBuffer()), bytes)
    assert.equal((await fetch(new URL('/unknown', feed.url))).status, 404)
    assert.equal(
      (await fetch(feed.url, { headers: { Origin: 'https://example.com' } })).status,
      404
    )
    await writeFile(archive.path, Buffer.alloc(bytes.length, 'b'))
    await assert.rejects(async () => {
      await (await fetch(payload.url)).arrayBuffer()
    })
  } finally {
    await feed.close()
  }
})

test('feed refuses altered bytes before opening the server', async (t) => {
  const { archive } = await fixture(t)
  await expectFeedRejection(t, { ...archive, sha512: '0'.repeat(128) })
})

test(
  'native no-follow feed opening refuses archive symlinks',
  {
    skip:
      process.platform === 'win32' &&
      'O_NOFOLLOW is unavailable on Windows; its updater is Velopack, not Squirrel.Mac',
  },
  async (t) => {
    const { archive, directory } = await fixture(t)
    const link = join(directory, 'link.zip')
    await symlink(archive.path, link)
    await expectFeedRejection(t, { ...archive, path: link })
  }
)

test('unexpected feed success fails its assertion without retaining the test process', async (t) => {
  const { archive, directory } = await fixture(t)
  const entry = join(directory, 'assertion.test.mjs')
  await writeFile(
    entry,
    `
    import assert from 'node:assert/strict';
    import { test } from 'node:test';
    import { squirrelFeed } from ${JSON.stringify(new URL('./squirrel.ts', import.meta.url).href)};
    ${expectFeedRejection.toString()}
    test('expected assertion failure', async (context) => {
      await expectFeedRejection(context, ${JSON.stringify(archive)});
    });
  `
  )
  const environment = { ...process.env }
  delete environment.NODE_TEST_CONTEXT
  await assert.rejects(
    run(
      process.execPath,
      ['--experimental-transform-types', '--test', '--test-reporter=tap', entry],
      {
        timeout: FEED_ASSERTION_TIMEOUT_MS,
        env: environment,
      }
    ),
    (error: Error & { code?: number; signal?: string; stdout?: string }) => {
      assert.equal(error.code, 1)
      assert.equal(error.signal, null)
      assert.match(error.stdout ?? '', /Missing expected rejection/)
      return true
    }
  )
})

test('native archive size bounds reject CFData growth to 2 GiB', () => {
  assert.doesNotThrow(() => assertSquirrelArchiveSize(1))
  assert.doesNotThrow(() => assertSquirrelArchiveSize(MAX_SQUIRREL_ARCHIVE_BYTES))
  for (const size of [0, -1, 1.5, NaN, Infinity, MAX_SQUIRREL_ARCHIVE_BYTES + 1, 1742843921])
    assert.throws(() => assertSquirrelArchiveSize(size), /smaller than 1 GiB/)
})

test('oversized cached ZIP fails before authorization or native handoff', async (t) => {
  const { archive, record } = await fixture(t)
  const size = MAX_SQUIRREL_ARCHIVE_BYTES + 1
  await truncate(archive.path, size)
  const oversized = { ...archive, size }
  await assert.rejects(squirrelFeed(oversized), /smaller than 1 GiB/)
  const updater = new Updater()
  const installation = new InstallationFixture(updater, record, () => {})
  let authorizations = 0
  await assert.rejects(
    installation.prepare(oversized, identity, async () => {
      authorizations++
      return () => {}
    }),
    /smaller than 1 GiB/
  )
  assert.equal(authorizations, 0)
  assert.equal(updater.url, '')
  assert.equal(updater.checks, 0)
  assert.equal(updater.quits, 0)
  assert.equal(updater.headers, undefined)
  await assert.rejects(access(record))
})

test('authorization and native initialization failures do not consume a handoff', async (t) => {
  const { archive, record } = await fixture(t)
  const updater = new Updater()
  const owner = new InstallationFixture(updater, record, () => {})
  await assert.rejects(
    owner.prepare(archive, identity, async () => {
      throw new Error('revoked')
    }),
    /revoked/
  )
  assert.equal(owner.committed, false)
  assert.equal(updater.checks, 0)
  assert.equal(readSquirrelHandoff(record), null)
  updater.initializeError = true
  await assert.rejects(
    owner.prepare(archive, identity, async () => () => {}),
    /initialization failed/
  )
  assert.equal(owner.committed, false)
  assert.equal(updater.checks, 0)
  assert.equal(readSquirrelHandoff(record), null)
  owner.dispose()
  assert.equal(updater.listenerCount('error'), 0)
})

test('durable identity precedes official check; download completion alone never quits', async (t) => {
  const { archive, record, bytes } = await fixture(t)
  const updater = new Updater()
  const events: string[] = []
  const owner = new InstallationFixture(updater, record, (event) => events.push(event))
  let transfer: Promise<void> | undefined
  updater.check = () => {
    assert.equal(readSquirrelHandoff(record)?.candidate, identity.candidate)
    assert.equal(readSquirrelHandoff(record)?.sourcePid, process.pid)
    assert.equal(owner.committed, true)
    transfer = (async () => {
      const feed = (await (await fetch(updater.url)).json()) as { url: string }
      assert.deepEqual(Buffer.from(await (await fetch(feed.url)).arrayBuffer()), bytes)
      updater.emit('update-downloaded')
    })()
  }
  const first = owner.prepare(archive, identity, async () => () => {})
  assert.equal(
    owner.prepare(archive, { ...identity, candidate: 'newer' }, async () => () => {}),
    first
  )
  await first
  await transfer
  assert.equal(updater.checks, 1)
  assert.equal(updater.quits, 0)
  assert.equal(owner.ready, true)
  assert.equal(readSquirrelHandoff(record)?.state, 'downloaded')
  assert.equal(readSquirrelHandoff(record)?.sourcePid, process.pid)
  await assert.rejects(
    owner.prepare(archive, { ...identity, candidate: 'newer' }, async () => () => {}),
    /consumed/
  )
  const beforeQuit = Date.now()
  owner.quitAndInstall(validGrant)
  assert.equal(readSquirrelHandoff(record)?.state, 'installing')
  assert.ok(readSquirrelHandoff(record)!.at >= beforeQuit)
  updater.emit('error', new Error('late ShipIt failure'))
  assert.equal(updater.quits, 1)
  assert.equal(events.at(-1), 'native-outcome-unknown')
  assert.equal(readSquirrelHandoff(record)?.state, 'installing')
  assert.equal(owner.committed, true)
})

test('a ready native request can resume the same candidate without repeating native preparation', async (t) => {
  const { archive, record } = await fixture(t)
  const updater = new Updater()
  const owner = new InstallationFixture(updater, record, () => {})
  updater.check = () => updater.emit('update-downloaded')
  await owner.prepare(archive, identity, async () => () => {}, true)
  await owner.prepare(archive, identity, async () => () => {})
  assert.equal(updater.checks, 1)
  assert.deepEqual(updater.headers, { 'X-ScholarSeed-Update-Interaction': '1' })
  assert.equal(owner.ready, true)
  await assert.rejects(
    owner.prepare(archive, { ...identity, candidate: 'another' }, async () => () => {})
  )
  await assert.rejects(
    owner.prepare({ ...archive, size: archive.size + 1 }, identity, async () => () => {})
  )
  await assert.rejects(
    owner.prepare({ ...archive, sha512: '0'.repeat(128) }, identity, async () => () => {})
  )
  assert.equal(updater.checks, 1)
  assert.equal(readSquirrelHandoff(record)?.state, 'downloaded')
})

for (const mode of ['interactive', 'automatic', 'missing-probe', 'refused'] as const) {
  test(`an inaccessible candidate requires the interactive helper's live proof: ${mode}`, async (t) => {
    const { record, directory, archive } = await fixture(t)
    const source = captureDirectory(preparedFixturePath(directory))
    const updater = new Updater()
    updater.check = () => updater.emit('update-downloaded')
    let available = mode !== 'refused'
    let observations = 0
    const owner = new SquirrelInstallation(
      updater,
      record,
      () => {},
      undefined,
      async (identity, _verify, retain) => {
        if (mode !== 'missing-probe')
          retain?.(() => {
            observations++
            return available
          })
        return { source, target: source, binding: identity.binding }
      }
    )
    const prepare = () =>
      owner.prepare(archive, identity, async () => () => {}, mode !== 'automatic')
    if (mode !== 'interactive') {
      await assert.rejects(prepare(), /missing or changed/)
      assert.equal(observations, mode === 'refused' ? 1 : 0)
      assert.equal(owner.ready, false)
      return
    }
    await prepare()
    const downloaded = readSquirrelHandoff(record)!
    assert.deepEqual(Object.keys(downloaded.nativeRequest!).sort(), ['binding', 'source', 'target'])
    assert.equal(
      new SquirrelInstallation(new Updater(), record, () => {}).matches(archive, identity),
      false
    )
    assert.equal(owner.matches(archive, identity), true)
    writeJson(record, {
      ...downloaded,
      nativeRequest: { ...downloaded.nativeRequest!, target: { ...source, path: '/changed' } },
    })
    assert.equal(owner.matches(archive, identity), false)
    writeJson(record, downloaded)
    available = false
    await assert.rejects(prepare(), /consumed/)
    assert.throws(() => owner.quitAndInstall(validGrant), /prepared copy changed/)
    assert.equal(updater.quits, 0)
    available = true
    owner.quitAndInstall(validGrant)
    assert.equal(updater.quits, 1)
    assert.equal(observations >= 5, true)
  })
}

for (const result of ['DMG ready', 'ZIP ready', 'scope changed'] as const) {
  test(`a delayed privileged helper retries only its original request: ${result}`, async (t) => {
    const { archive, record, directory } = await fixture(t)
    const source = captureDirectory(preparedFixturePath(directory))
    const updater = new Updater()
    updater.check = () => updater.emit('update-downloaded')
    let proof: boolean | undefined
    let binds = 0
    let grants = 0
    let verifications = 0
    const events: string[] = []
    const owner = new SquirrelInstallation(
      updater,
      record,
      (event) => events.push(event),
      undefined,
      async (identity, verify, retain) => {
        binds++
        const request = { source, target: source, binding: identity.binding }
        await verify?.(source.path, request)
        retain!(() => proof)
        return request
      }
    )
    const prepare = () =>
      owner.prepare(
        archive,
        identity,
        async () => {
          grants++
          return validGrant
        },
        true,
        undefined,
        result === 'ZIP ready'
          ? async () => {
              verifications++
            }
          : undefined
      )
    await assert.rejects(prepare(), /could not be confirmed/)
    const requested = readFileSync(record)
    assert.equal(readSquirrelHandoff(record)?.state, 'requested')
    assert.equal(owner.ready, false)
    assert.equal(owner.failedPreparation, false)
    assert.equal(owner.canRetrySourceVerification(archive, identity), true)
    assert.throws(() => owner.quitAndInstall(validGrant), /not ready/)
    await assert.rejects(
      owner.prepare(archive, { ...identity, candidate: 'other' }, async () => validGrant, true),
      /already consumed/
    )
    await assert.rejects(prepare(), /could not be confirmed/)
    assert.deepEqual(readFileSync(record), requested)
    assert.equal(events.includes(SQUIRREL_HANDOFF_FAILED_EVENT), false)
    proof = result !== 'scope changed'
    if (proof) {
      await prepare()
      assert.equal(owner.matches(archive, identity), true)
      proof = undefined
      assert.equal(owner.preparationProof(archive, identity), undefined)
      assert.equal(owner.matches(archive, identity), false)
      assert.equal(owner.preparationProof(archive, { ...identity, candidate: 'other' }), false)
      assert.throws(() => owner.quitAndInstall(validGrant), SquirrelPreparationProbeRetry)
      proof = false
      assert.equal(owner.preparationProof(archive, identity), false)
      proof = true
      assert.equal(owner.preparationProof(archive, identity), true)
      owner.quitAndInstall(validGrant)
      assert.equal(updater.quits, 1)
    } else {
      await assert.rejects(prepare(), /missing or changed/)
      proof = true
      await assert.rejects(prepare(), /already consumed/)
      assert.equal(readSquirrelHandoff(record)?.state, 'failed')
      assert.equal(updater.quits, 0)
    }
    assert.equal(binds, 1)
    assert.equal(updater.checks, 1)
    assert.equal(grants, 1)
    assert.equal(verifications, result === 'ZIP ready' ? 1 : 0)
  })
}

test('final authorization expiring during the helper check preserves the downloaded request for renewal', async (t) => {
  const { record, directory, archive } = await fixture(t)
  const source = captureDirectory(preparedFixturePath(directory))
  const updater = new Updater()
  updater.check = () => updater.emit('update-downloaded')
  let now = 0
  const clock = () => now
  const owner = new SquirrelInstallation(
    updater,
    record,
    () => {},
    undefined,
    async (identity, _verify, retain) => {
      retain!(() => {
        now += 100
        return true
      })
      return { source, target: source, binding: identity.binding }
    }
  )
  await owner.prepare(archive, identity, async () => validGrant, true)
  const downloaded = readFileSync(record)
  const install = (renewalBudget: number) => {
    let attempt = 0
    return commitWithActivation(
      async () => {
        assert.deepEqual(readFileSync(record), downloaded)
        assert.equal(updater.quits, 0)
        const budget = attempt++ === 0 ? 50 : renewalBudget
        return activationCommitGuard(now + budget, clock, clock)
      },
      (guard) => owner.quitAndInstall(guard)
    )
  }
  await assert.rejects(install(50), ActivationExpired)
  assert.deepEqual(readFileSync(record), downloaded)
  assert.equal(owner.ready, true)
  await install(200)
  assert.equal(updater.quits, 1)
  assert.equal(readSquirrelHandoff(record)?.state, 'installing')
})

test('native disk pressure before admission keeps the downloaded request available for retry', async (t) => {
  const { archive, record, directory } = await fixture(t)
  const prepared = capturePreparedDirectory(preparedFixturePath(directory))
  const updater = new Updater()
  updater.check = () => updater.emit('update-downloaded')
  const owner = new SquirrelInstallation(
    updater,
    record,
    () => {},
    undefined,
    async (handoff) => ({ source: prepared, target: prepared, prepared, binding: handoff.binding })
  )
  await owner.prepare(archive, identity, async () => validGrant)
  const downloaded = readFileSync(record)
  const commit = updater.grant.commit
  updater.grant.commit = () => {
    throw Object.assign(new Error('Cannot stage installation grant'), { code: 'ENOSPC' })
  }
  assert.throws(() => owner.quitAndInstall(validGrant), { code: 'ENOSPC' })
  assert.deepEqual(readFileSync(record), downloaded)
  assert.equal(owner.ready, true)
  assert.equal(updater.quits, 0)
  updater.grant.commit = commit
  owner.quitAndInstall(validGrant)
  assert.equal(readSquirrelHandoff(record)?.state, 'installing')
  assert.equal(updater.quits, 1)
})

test('expiration while persisting the install claim rolls back before native publication', async (t) => {
  const { archive, record, directory } = await fixture(t)
  const prepared = capturePreparedDirectory(preparedFixturePath(directory))
  const updater = new Updater()
  updater.check = () => updater.emit('update-downloaded')
  let now = 0
  let published = 0
  updater.grant.commit = (_binding, admit) => {
    admit()
    published++
  }
  const owner = new SquirrelInstallation(
    updater,
    record,
    () => {},
    undefined,
    async (handoff) => ({ source: prepared, target: prepared, prepared, binding: handoff.binding }),
    (operation) =>
      operation((handoff) => {
        writeRecord(record, Buffer.from(JSON.stringify(handoff, null, 2)))
        if (handoff.state === 'installing') now += 100
      })
  )
  await owner.prepare(archive, identity, async () => validGrant)
  const downloaded = readFileSync(record)
  const guard = (budget: number) =>
    activationCommitGuard(
      now + budget,
      () => now,
      () => now
    )
  let checks = 0
  assert.throws(
    () =>
      owner.quitAndInstall(() => {
        if (++checks === 2)
          throw Object.assign(new Error('policy read interrupted'), { code: 'EIO' })
      }),
    SquirrelPreparationProbeRetry
  )
  assert.deepEqual(readFileSync(record), downloaded)
  assert.equal(owner.ready, true)
  assert.equal(published, 0)
  assert.throws(() => owner.quitAndInstall(guard(50)), ActivationExpired)
  assert.deepEqual(readFileSync(record), downloaded)
  assert.equal(published, 0)
  assert.equal(updater.quits, 0)
  owner.quitAndInstall(guard(200))
  assert.equal(published, 1)
  assert.equal(updater.quits, 1)
  assert.throws(() => owner.quitAndInstall(guard(200)), /not ready/)
})

test('an unconfirmed restoration after a final policy read error keeps installation fenced', async (t) => {
  const { archive, record } = await fixture(t)
  const updater = new Updater()
  updater.check = () => updater.emit('update-downloaded')
  const owner = new InstallationFixture(updater, record, () => {})
  await owner.prepare(archive, identity, async () => validGrant)
  const readFailure = Object.assign(new Error('policy read interrupted'), { code: 'EIO' })
  const restoreFailure = Object.assign(new Error('restoration write interrupted'), { code: 'EIO' })
  const mutate = (operation: (write: (value: SquirrelHandoff) => void) => void) =>
    operation((handoff) => {
      if (handoff.state === 'downloaded') throw restoreFailure
      writeJson(record, handoff)
    })
  let checks = 0
  assert.throws(
    () =>
      owner.quitAndInstall(
        () => {
          if (++checks === 2) throw readFailure
        },
        () => mutate
      ),
    (error) => error === restoreFailure
  )
  assert.equal(readSquirrelHandoff(record)?.state, 'installing')
  assert.equal(owner.ready, false)
  assert.equal(updater.quits, 0)
})

for (const outcome of [
  'ready DMG',
  'ready ZIP',
  'missing',
  'replaced',
  'rebound',
  'publication error',
  'release error',
] as const) {
  test(`the first ordinary preparation notification pins the interrupted copy: ${outcome}`, async (t) => {
    const { archive, record, directory } = await fixture(t)
    const bundle = preparedFixturePath(directory)
    const source = captureDirectory(bundle)
    const prepared = capturePreparedDirectory(bundle)
    const updater = new Updater()
    updater.check = () => updater.emit('update-downloaded')
    let binds = 0
    let grants = 0
    let verifications = 0
    let interrupted = false
    let failWriter = false
    const writerError = Object.assign(new Error(outcome), { code: 'EIO' })
    const owner = new SquirrelInstallation(
      updater,
      record,
      () => {},
      undefined,
      async (handoff, verify) => {
        binds++
        const request = { source, target: source, binding: handoff.binding }
        await verify?.(source.path, request)
        const current =
          outcome === 'rebound' && binds > 1 ? capturePreparedDirectory(bundle) : prepared
        return { ...request, prepared: current }
      },
      outcome === 'publication error' || outcome === 'release error'
        ? (operation) => {
            try {
              operation((handoff) => {
                writeJson(record, handoff)
                if (failWriter && outcome === 'publication error') {
                  failWriter = false
                  throw writerError
                }
              })
            } finally {
              if (failWriter && outcome === 'release error') {
                failWriter = false
                throw writerError
              }
            }
          }
        : undefined
    )
    const lstat = fs.lstatSync
    const read = t.mock.method(fs, 'lstatSync', (file: fs.PathLike, ...options: unknown[]) => {
      if (!interrupted && file === prepared.path + '/Contents') {
        interrupted = true
        throw Object.assign(new Error('interrupted ordinary preparation read'), { code: 'EINTR' })
      }
      return Reflect.apply(lstat, fs, [file, ...options])
    })
    syncBuiltinESMExports()
    t.after(() => {
      read.mock.restore()
      syncBuiltinESMExports()
    })
    const prepare = () =>
      owner.prepare(
        archive,
        identity,
        async () => {
          grants++
          return validGrant
        },
        false,
        undefined,
        outcome === 'ready ZIP'
          ? async () => {
              verifications++
            }
          : undefined
      )
    await assert.rejects(prepare(), SquirrelPreparationProbeRetry)
    const requested = readSquirrelHandoff(record)!
    assert.equal(interrupted, true)
    assert.equal(requested.state, 'requested')
    assert.equal(owner.failedPreparation, false)
    assert.equal(owner.canRetrySourceVerification(archive, identity), true)
    assert.throws(() => owner.quitAndInstall(validGrant), /not ready/)
    await assert.rejects(
      owner.prepare(archive, { ...identity, candidate: 'other' }, async () => validGrant),
      /already consumed/
    )
    if (outcome === 'ready ZIP') {
      const meta = {
        id: identity.candidate,
        version: identity.version,
        build_number: identity.buildNumber,
        sha512: archive.sha512,
      }
      const staged = { meta, archive }
      let handoff: typeof requested | null = requested
      let current: typeof staged | null = staged
      let eligible = true
      let writable: boolean | undefined = true
      let fault = ''
      const read = <T>(source: string, value: T): T => {
        if (fault === source) throw Object.assign(new Error(source), { code: 'EINTR' })
        return value
      }
      const { inspectMacPreparationHandoff: inspect, prepareMacUpdate: resume } = runInNewContext(
        updaterFunctions([
          'inspectMacPreparationHandoff',
          'beginUpdateStep',
          'macSourceVerificationPending',
          'observeMacSourceVerification',
          'prepareMacUpdate',
        ]) + '\n({ inspectMacPreparationHandoff, prepareMacUpdate })',
        {
          exports: {},
          process: { platform: 'darwin' },
          MACOS_PLATFORM: 'darwin',
          squirrel: owner,
          macLaunchObserver: { supportsInstallAdmission: () => true },
          updateLog: undefined,
          InstallationProgress,
          app: { getVersion: () => identity.version },
          logUpdateEvent: () => {},
          macPreparationReady: () => owner.matches(archive, identity),
          macRestartReadiness: () => (owner.matches(archive, identity) ? 'ready' : 'invalid'),
          macZipSourceVerifier: () => async () => {
            verifications++
          },
          authorizeActivation: () => assert.fail('verification must reuse its preparing grant'),
          desktopHome: () => directory,
          squirrelHandoffPath: () => record,
          macHandoffCommitted: () => owner.committed,
          macInstallationWritability: () => writable,
          logUpdateLine: () => {},
          readSquirrelHandoff: () => read('handoff', handoff),
          readStagedRecord: (strict: boolean) => {
            assert.equal(strict, true)
            return read('staged', current)
          },
          macArchiveReady: () => true,
          updateCandidateEligible: () => read('eligibility', eligible),
          macPrepared: {
            receipt: {
              archive,
              matches: (candidate: typeof meta) =>
                candidate.id === meta.id && candidate.sha512 === meta.sha512,
            },
          },
          forgetMacCancellation: () => {},
          SquirrelPreparationRequiresUser,
          SquirrelAuthorizationCancelled,
          retryableSquirrelCopyObservation,
        }
      )
      const observe = () => inspect(() => {}, 'observe', meta)
      const retry = (allowInteraction = true) =>
        resume(
          meta.id,
          () => {},
          () => {},
          new AbortController().signal,
          undefined,
          allowInteraction,
          staged
        )
      for (fault of ['handoff', 'staged', 'eligibility']) {
        assert.equal(await observe(), 'probe-unavailable')
        assert.equal((await retry()).errorFallback, 'preparation_probe_unavailable')
      }
      fault = ''
      handoff = null
      assert.equal(await observe(), null)
      handoff = { ...requested, binding: { ...requested.binding!, requestId: 'f'.repeat(64) } }
      assert.equal(await observe(), null)
      assert.equal((await retry()).errorFallback, 'activation_recovery_required')
      handoff = { ...requested, sourcePid: process.pid + 1 }
      assert.equal(await observe(), null)
      handoff = { ...requested, state: 'downloaded' }
      assert.equal(await observe(), null)
      handoff = requested
      current = null
      assert.equal(await observe(), null)
      current = staged
      eligible = false
      assert.equal(await observe(), 'probe-unavailable')
      assert.equal((await retry()).errorFallback, 'preparation_probe_unavailable')
      assert.equal(await inspect(() => {}, 'observe', { ...meta, sha512: '0'.repeat(128) }), null)
      eligible = true
      const resumed = await inspect(() => {}, 'verify', meta)
      assert.equal(resumed.verification, staged)
      assert.equal(
        resumed.publish(() => assert.fail('must not stage on a retained handle')),
        false
      )
      assert.deepEqual(readSquirrelHandoff(record), requested)
      writable = false
      const waiting = await retry(false)
      assert.equal(waiting.awaitingUser, true)
      assert.equal(waiting.errorFallback, undefined)
      writable = undefined
      assert.equal((await retry(false)).errorFallback, 'preparation_probe_unavailable')
      assert.deepEqual(readSquirrelHandoff(record), requested)
      writable = true
      assert.equal((await retry(false)).ok, true)
      assert.equal(await inspect(() => {}, 'verify', meta), null)
    }
    if (outcome.startsWith('ready')) {
      if (outcome === 'ready DMG') await prepare()
      const downloaded = readSquirrelHandoff(record)!
      assert.equal(downloaded.state, 'downloaded')
      assert.deepEqual(downloaded.binding, requested.binding)
      assert.deepEqual(downloaded.nativeRequest?.prepared, prepared)
      assert.equal(owner.matches(archive, identity), true)
      assert.equal(verifications, outcome === 'ready ZIP' ? 2 : 0)
    } else if (outcome === 'publication error' || outcome === 'release error') {
      failWriter = true
      // A failed unlock must supersede even a retryable observation inside its callback.
      if (outcome === 'release error') interrupted = false
      await assert.rejects(prepare(), (error) => error === writerError)
      assert.equal(readSquirrelHandoff(record)?.state, 'failed')
      assert.equal(owner.canRetrySourceVerification(archive, identity), false)
      await assert.rejects(prepare(), /already consumed/)
      assert.throws(() => owner.quitAndInstall(validGrant), /not ready/)
    } else {
      const contents = join(directory, 'Contents')
      await rename(contents, contents + '.original')
      if (outcome !== 'missing') await mkdir(contents)
      await assert.rejects(prepare(), /missing or changed|request changed/)
      assert.equal(readSquirrelHandoff(record)?.state, 'failed')
      assert.equal(owner.canRetrySourceVerification(archive, identity), false)
      assert.throws(() => owner.quitAndInstall(validGrant), /not ready/)
    }
    assert.equal(binds, 2)
    assert.equal(grants, 1)
    assert.equal(updater.checks, 1)
    assert.equal(updater.quits, 0)
  })
}

test('a one-time interruption reading an ordinary prepared copy allows a readiness recheck', async (t) => {
  const { archive, record, directory } = await fixture(t)
  const prepared = capturePreparedDirectory(preparedFixturePath(directory))
  const port = new Updater()
  port.check = () => port.emit('update-downloaded')
  const owner = new SquirrelInstallation(
    port,
    record,
    () => {},
    undefined,
    async (handoff) => ({
      source: prepared,
      target: prepared,
      prepared,
      binding: handoff.binding,
    })
  )
  await owner.prepare(archive, identity, async () => validGrant)
  const meta = {
    id: identity.candidate,
    version: identity.version,
    build_number: identity.buildNumber,
  }
  const readiness = runInNewContext(
    updaterFunctions(['macRestartReadiness', 'macNativePreparationProof']) +
      '\nmacRestartReadiness',
    {
      exports: {},
      squirrel: owner,
      readStagedRecord: () => ({ meta, archive }),
      macArchiveReady: () => true,
      updateCandidateEligible: () => true,
      retryableSquirrelObservation,
    }
  )
  const downloaded = readFileSync(record)
  const lstat = fs.lstatSync
  let interrupt = true
  const read = t.mock.method(fs, 'lstatSync', (file: fs.PathLike, ...options: unknown[]) => {
    if (interrupt && file === prepared.path + '/Contents') {
      interrupt = false
      throw Object.assign(new Error('interrupted directory read'), { code: 'EINTR' })
    }
    return Reflect.apply(lstat, fs, [file, ...options])
  })
  syncBuiltinESMExports()
  try {
    const status = readiness(meta)
    assert.equal(interrupt, false)
    assert.equal(status, 'probe-unavailable')
    assert.equal(
      updateHandoffAction(macRestartFailure(status, { committed: true, shutdown: false })),
      'check'
    )
    assert.equal(readiness(meta), 'ready')
    assert.deepEqual(readFileSync(record), downloaded)
    assert.equal(port.quits, 0)
  } finally {
    read.mock.restore()
    syncBuiltinESMExports()
  }
})

for (const change of ['missing', 'replaced', 'replaced Contents'] as const) {
  test(
    `a ${change} recorded prepared copy blocks reuse and install across retries`,
    {
      skip: process.platform !== 'darwin',
    },
    async (t) => {
      const { archive, record, directory } = await fixture(t)
      const path = join(await realpath(directory), 'Prepared.app')
      const changed = change === 'replaced Contents' ? join(path, 'Contents') : path
      const moved = `${changed}.original`
      await mkdir(join(path, 'Contents'), { recursive: true })
      const prepared = capturePreparedDirectory(path)
      const bundle = captureDirectory(path)
      const updater = new Updater()
      const owner = new InstallationFixture(
        updater,
        record,
        () => {},
        undefined,
        async (candidate) => ({
          source: { ...bundle, path: '/fixture/source' },
          target: { ...bundle, path: '/fixture/target' },
          prepared,
          binding: candidate.binding,
        })
      )
      updater.check = () => updater.emit('update-downloaded')
      const authorize = async () => () => {}
      await owner.prepare(archive, identity, authorize)
      const downloaded = readSquirrelHandoff(record)!
      assert.equal(owner.matches(archive, identity), true)
      await rename(changed, moved)
      if (change !== 'missing') await mkdir(changed)
      for (let attempt = 0; attempt < 3; attempt++) {
        assert.equal(owner.preparationProof(archive, identity), false)
        assert.equal(owner.matches(archive, identity), false)
        await assert.rejects(owner.prepare(archive, identity, authorize), /consumed/)
        assert.throws(() => owner.quitAndInstall(validGrant), /prepared copy changed/)
        assert.deepEqual(readSquirrelHandoff(record), downloaded)
      }
      assert.equal(updater.checks, 1)
      assert.equal(updater.quits, 0)
      assert.equal(owner.committed, true)
      assert.equal(owner.installationRequested, false)
      if (change !== 'missing') await rm(changed, { recursive: true })
      await rename(moved, changed)
      for (const legacy of [undefined, bundle]) {
        writeJson(record, {
          ...downloaded,
          nativeRequest: { ...downloaded.nativeRequest!, prepared: legacy },
        })
        assert.equal(readSquirrelHandoff(record)?.state, 'downloaded')
        assert.equal(owner.preparationProof(archive, identity), false)
        assert.equal(owner.matches(archive, identity), false)
        assert.throws(() => owner.quitAndInstall(validGrant), /prepared copy changed/)
      }
      writeJson(record, downloaded)
      assert.equal(owner.matches(archive, identity), true)
      owner.quitAndInstall(validGrant)
      assert.equal(readSquirrelHandoff(record)?.state, 'installing')
      assert.equal(owner.installationRequested, true)
      for (let attempt = 0; attempt < 3; attempt++) {
        assert.equal(owner.matches(archive, identity), false)
        await assert.rejects(owner.prepare(archive, identity, authorize), /consumed/)
        assert.throws(() => owner.quitAndInstall(validGrant), /not ready/)
      }
      assert.equal(updater.quits, 1)
      assert.equal(updater.checks, 1)
    }
  )
}

test('native request binding precedes readiness and survives the installing record', async (t) => {
  const { archive, record } = await fixture(t)
  const updater = new Updater()
  const capture = {
    path: '/fixture/source',
    parent: { dev: 1, ino: 2, uid: 501 },
    item: { dev: 1, ino: 3, uid: 501 },
  }
  const binding: SquirrelNativeRequest = {
    prepared: capturePreparedDirectory(preparedFixturePath(dirname(record))),
    source: capture,
    target: { ...capture, path: '/fixture/target' },
  }
  let release: (value: typeof binding) => void
  let bindingStarted: () => void
  const started = new Promise<void>((resolve) => {
    bindingStarted = resolve
  })
  const owner = new InstallationFixture(
    updater,
    record,
    () => {},
    undefined,
    async (candidate) => {
      assert.equal(candidate.candidate, identity.candidate)
      binding.binding = candidate.binding
      bindingStarted!()
      return new Promise<typeof binding>((resolve) => {
        release = resolve
      })
    }
  )
  updater.check = () => updater.emit('update-downloaded')
  const preparing = owner.prepare(archive, identity, async () => () => {})
  await started
  assert.equal(owner.ready, false)
  assert.equal(readSquirrelHandoff(record)?.state, 'requested')
  assert.throws(() => owner.quitAndInstall(validGrant), /not ready/)
  release!(binding)
  await preparing
  owner.quitAndInstall(validGrant)
  assert.deepEqual(readSquirrelHandoff(record)?.nativeRequest, binding)
  assert.equal(readSquirrelHandoff(record)?.state, 'installing')
})

test('ZIP ticket retry reuses the native request and rejects a replaced extraction', async (t) => {
  for (const outcome of ['verified', 'replaced', 'detached'] as const) {
    const { archive, record } = await fixture(t)
    const updater = new Updater()
    const source = {
      path: '/fixture/source',
      parent: { dev: 1, ino: 2, uid: 501 },
      item: { dev: 1, ino: 3, uid: 501 },
    }
    let bindingReads = 0
    let checks = 0
    let authorizations = 0
    const owner = new SquirrelInstallation(
      updater,
      record,
      () => {},
      40,
      async (candidate, verify) => {
        const actual =
          ++bindingReads > 1 && outcome === 'replaced'
            ? { ...source, item: { ...source.item, ino: 4 } }
            : source
        const request = {
          prepared: capturePreparedDirectory(preparedFixturePath(dirname(record))),
          source: actual,
          target: { ...source, path: '/fixture/target' },
          binding: candidate.binding,
        }
        await verify?.(actual.path, request)
        return request
      }
    )
    updater.check = () => updater.emit('update-downloaded')
    const authorize = async () => {
      authorizations++
      return () => {}
    }
    const verify = async () => {
      if (++checks === 1) {
        // The ticket has its own timeout after the native download event.
        await new Promise((resolve) => setTimeout(resolve, 60))
        throw new SquirrelSourceVerificationRetry('ticket timeout')
      }
      if (outcome === 'detached') owner.detach()
    }
    await assert.rejects(
      owner.prepare(archive, identity, authorize, false, undefined, verify),
      /ticket timeout/
    )
    assert.equal(owner.ready, false)
    assert.equal(readSquirrelHandoff(record)?.state, 'requested')
    assert.throws(() => owner.quitAndInstall(validGrant), /not ready/)
    await assert.rejects(
      owner.prepare(
        { ...archive, size: archive.size + 1 },
        identity,
        authorize,
        false,
        undefined,
        verify
      ),
      /already consumed/
    )
    const retry = owner.prepare(archive, identity, authorize, false, undefined, verify)
    if (outcome === 'detached') {
      await assert.rejects(retry, /detached/)
      assert.equal(readSquirrelHandoff(record)?.state, 'requested')
      assert.equal(owner.canRetrySourceVerification(archive, identity), false)
      assert.throws(() => owner.quitAndInstall(validGrant), /not ready/)
    } else if (outcome === 'replaced') {
      await assert.rejects(retry, /request changed/)
      assert.equal(checks, 1)
      assert.equal(readSquirrelHandoff(record)?.state, 'failed')
      assert.throws(() => owner.quitAndInstall(validGrant), /not ready/)
    } else {
      await retry
      assert.equal(checks, 2)
      assert.equal(readSquirrelHandoff(record)?.state, 'downloaded')
    }
    assert.equal(updater.checks, 1)
    assert.equal(authorizations, 1)
    assert.equal(updater.quits, 0)
  }
})

test('a native error while request binding is pending cannot publish a late downloaded success', async (t) => {
  const { archive, record } = await fixture(t)
  const updater = new Updater()
  let release: () => void
  let bindingStarted: () => void
  const started = new Promise<void>((resolve) => {
    bindingStarted = resolve
  })
  const owner = new InstallationFixture(
    updater,
    record,
    () => {},
    undefined,
    async () => {
      bindingStarted!()
      await new Promise<void>((resolve) => {
        release = resolve
      })
      throw new Error('old binding must not publish')
    }
  )
  updater.check = () => updater.emit('update-downloaded')
  const preparing = owner.prepare(archive, identity, async () => () => {})
  await started
  const rejected = assert.rejects(preparing, /reported an installation error/)
  updater.emit('error', new Error('native failed'))
  await rejected
  release!()
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(owner.ready, false)
  assert.equal(readSquirrelHandoff(record)?.state, 'failed')
})

test('request binding rejection and timeout persist pregrant failure without granting installation', async (t) => {
  for (const timeout of [false, true]) {
    const { archive, record } = await fixture(t)
    const updater = new Updater()
    let started: () => void
    const bindingStarted = new Promise<void>((resolve) => {
      started = resolve
    })
    let release: () => void
    const owner = new InstallationFixture(
      updater,
      record,
      () => {},
      100,
      async () => {
        started!()
        if (timeout)
          await new Promise<void>((resolve) => {
            release = resolve
          })
        throw new Error('binding unavailable')
      }
    )
    updater.check = () => updater.emit('update-downloaded')
    const rejection = assert.rejects(
      owner.prepare(archive, identity, async () => () => {}),
      /binding unavailable|outcome unknown/
    )
    await bindingStarted
    await rejection
    if (timeout) release!()
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(owner.committed, true)
    assert.equal(owner.ready, false)
    assert.equal(readSquirrelHandoff(record)?.state, 'failed')
    assert.equal(owner.failedPreparation, true)
    assert.equal(readSquirrelHandoff(record)?.nativeRequest, undefined)
    assert.equal(
      await inspectSquirrelStartup(readSquirrelHandoff(record)!, '/missing', 'fixture', '/missing'),
      'failed'
    )
    assert.throws(() => owner.quitAndInstall(validGrant), /not ready/)
  }
})

test('a successful binder arriving after timeout cannot restore ready or issue an install grant', async (t) => {
  const { archive, record } = await fixture(t)
  const updater = new Updater()
  let release: (value: SquirrelNativeRequest) => void
  let bound: SquirrelHandoff
  let started: () => void
  const entered = new Promise<void>((resolve) => {
    started = resolve
  })
  const owner = new InstallationFixture(
    updater,
    record,
    () => {},
    100,
    async (candidate) => {
      bound = candidate
      started!()
      return new Promise<SquirrelNativeRequest>((resolve) => {
        release = resolve
      })
    }
  )
  updater.check = () => updater.emit('update-downloaded')
  const rejected = assert.rejects(
    owner.prepare(archive, identity, async () => () => {}),
    /outcome unknown/
  )
  await entered
  await rejected
  const source = {
    path: '/fixture/source',
    parent: { dev: 1, ino: 2, uid: 501 },
    item: { dev: 1, ino: 3, uid: 501 },
  }
  release!({ source, target: { ...source, path: '/fixture/target' }, binding: bound!.binding })
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(readSquirrelHandoff(record)?.state, 'failed')
  assert.equal(owner.ready, false)
  assert.throws(() => owner.quitAndInstall(validGrant), /not ready/)
  assert.equal(updater.quits, 0)
})

test('feed binds the exact ZIP and candidate attempt before native handoff', async (t) => {
  const { archive, record } = await fixture(t)
  const updater = new Updater()
  let observed: SquirrelHandoff
  const owner = new InstallationFixture(
    updater,
    record,
    () => {},
    undefined,
    async (candidate) => {
      observed = candidate
      const feed = (await (await fetch(updater.url)).json()) as { name: string }
      assert.deepEqual(JSON.parse(feed.name), candidate.binding)
      assert.equal(candidate.binding?.candidate, identity.candidate)
      assert.equal(candidate.binding?.sha512, archive.sha512)
      assert.equal(candidate.binding?.size, archive.size)
      throw new Error('stop before permission')
    }
  )
  updater.check = () => updater.emit('update-downloaded')
  await assert.rejects(
    owner.prepare(archive, identity, async () => () => {}),
    /stop before permission/
  )
  const binding = observed!.binding!
  await assert.rejects(
    squirrelFeed(archive, { ...binding, sha512: '0'.repeat(128) }),
    /verified ZIP/
  )
  for (const invalid of [
    { requestId: [binding.requestId] },
    { sha512: [binding.sha512] },
    { requestId: {} },
    { schema: true },
    { size: 1.5 },
    { candidate: [] },
  ])
    assert.equal(validSquirrelBinding({ ...binding, ...invalid }), false)
  for (const state of ['requested', 'downloaded'] as const)
    assert.equal(
      await inspectSquirrelStartup({ ...observed!, state }, '/missing', 'fixture', '/missing'),
      'failed'
    )
  assert.equal(
    await inspectSquirrelStartup(
      { ...observed!, state: 'installing' },
      '/missing',
      'fixture',
      '/missing'
    ),
    'unconfirmed'
  )
})

test('native signature rejection before download completion never permits restart', async (t) => {
  const { archive, record } = await fixture(t)
  const updater = new Updater()
  const owner = new InstallationFixture(updater, record, () => {})
  updater.check = () => updater.emit('error', new Error('native signature rejected'))
  await assert.rejects(
    owner.prepare(archive, identity, async () => () => {}),
    /reported an installation error/
  )
  assert.equal(owner.ready, false)
  assert.equal(owner.committed, true)
  assert.throws(() => owner.quitAndInstall(validGrant), /not ready/)
  assert.equal(updater.quits, 0)
})

test('authorization cancellation permits only an explicit retry of the same artifact', async (t) => {
  const { archive, record } = await fixture(t)
  const updater = new Updater()
  const events: string[] = []
  const owner = new InstallationFixture(updater, record, (event) => events.push(event))
  const authorize = async () => () => {}
  updater.check = () =>
    updater.emit(
      'error',
      Object.assign(new Error('cancelled'), {
        domain: 'NSOSStatusErrorDomain',
        code: -60006,
      })
    )
  await assert.rejects(owner.prepare(archive, identity, authorize, true), {
    name: 'SquirrelAuthorizationCancelled',
  })
  const cancelled = readSquirrelHandoff(record)!
  assert.equal(cancelled.state, 'failed')
  assert.equal(cancelled.authorizationCancelled, true)
  assert.equal(events.includes(SQUIRREL_HANDOFF_FAILED_EVENT), false)
  assert.equal(owner.ready, false)
  await assert.rejects(owner.prepare(archive, identity, authorize), /consumed/)
  await assert.rejects(
    owner.prepare(archive, { ...identity, candidate: 'newer' }, authorize, true),
    /consumed/
  )
  await assert.rejects(
    owner.prepare({ ...archive, sha512: 'a'.repeat(128) }, identity, authorize, true),
    /consumed/
  )
  assert.deepEqual(readSquirrelHandoff(record), cancelled)

  await writeFile(record, JSON.stringify({ ...cancelled, at: cancelled.at + 2 }))
  await assert.rejects(owner.prepare(archive, identity, authorize, true), /handoff changed/)
  assert.equal(updater.checks, 1)
  await writeFile(record, JSON.stringify(cancelled))

  updater.check = () => {
    const requested = readSquirrelHandoff(record)
    assert.equal(requested?.state, 'requested')
    assert.notEqual(requested?.binding?.requestId, cancelled.binding?.requestId)
    assert.deepEqual(
      requested?.previousAuthorizationCancellation,
      squirrelCancelledAuthorization(cancelled)
    )
    updater.emit('update-downloaded')
  }
  await owner.prepare(archive, { ...identity, at: identity.at + 1 }, authorize, true)
  assert.equal(owner.ready, true)
  assert.equal(readSquirrelHandoff(record)?.binding?.sha512, cancelled.binding?.sha512)
  assert.equal(readSquirrelHandoff(record)?.at, identity.at + 1)
  assert.equal(readSquirrelHandoff(record)?.authorizationCancelled, undefined)
  assert.equal(readSquirrelHandoff(record)?.previousAuthorizationCancellation, undefined)
})

test('a failed replacement keeps the previous authorization cancellation until native binding succeeds', async (t) => {
  const { archive, record } = await fixture(t)
  const previous: SquirrelHandoff = {
    ...identity,
    state: 'failed',
    sourcePid: 123,
    authorizationCancelled: true,
    binding: {
      schema: 1,
      requestId: 'b'.repeat(64),
      candidate: identity.candidate,
      sha512: archive.sha512,
      size: archive.size,
    },
  }
  await writeFile(record, JSON.stringify(previous))
  const updater = new Updater()
  const owner = new InstallationFixture(updater, record, () => {})
  updater.check = () => {
    const requested = readSquirrelHandoff(record)!
    assert.equal(requested.state, 'requested')
    assert.notEqual(requested.binding?.requestId, previous.binding?.requestId)
    assert.deepEqual(
      requested.previousAuthorizationCancellation,
      squirrelCancelledAuthorization(previous)
    )
    updater.emit('error', new Error('native did not publish its request'))
  }
  await assert.rejects(
    owner.prepare(
      archive,
      identity,
      async () => () => {},
      true,
      () => true
    ),
    /reported an installation error/
  )
  const failed = readSquirrelHandoff(record)!
  assert.equal(failed.state, 'failed')
  assert.equal(failed.authorizationCancelled, undefined)
  assert.deepEqual(
    failed.previousAuthorizationCancellation,
    squirrelCancelledAuthorization(previous)
  )
})

test(
  'cold recovery qualifies only an unchanged, ungranted cancelled request with no launchd job',
  {
    skip: process.platform !== 'darwin',
  },
  async (t) => {
    const { directory, archive } = await fixture(t)
    const cache = await realpath(directory)
    const application = join(cache, 'target.app')
    const bundle = 'org.scholarseed.cancelled-auth-test'
    const owner = join(cache, squirrelJobLabel(bundle))
    const helper = join(
      application,
      'Contents',
      'Frameworks',
      'Squirrel.framework',
      'Resources',
      'ShipIt'
    )
    await mkdir(dirname(helper), { recursive: true })
    await writeFile(helper, 'fixture')
    await mkdir(owner)
    const publisher = spawn('/usr/bin/true')
    await once(publisher, 'exit')
    assert.ok(publisher.pid)
    const binding: SquirrelBinding = {
      schema: 1,
      candidate: identity.candidate,
      requestId: 'b'.repeat(64),
      sha512: archive.sha512,
      size: archive.size,
    }
    const handoff: SquirrelHandoff = {
      ...identity,
      state: 'failed',
      authorizationCancelled: true,
      sourcePid: publisher.pid,
      binding,
    }
    const statePath = join(owner, 'ShipItState.plist')
    const state = {
      binding,
      bundleIdentifier: bundle,
      updateBundleURL: pathToFileURL(join(owner, 'retired', 'source.app')).href,
      targetBundleURL: pathToFileURL(application).href,
      installationAuthorized: false,
      launchAfterInstallation: false,
    }
    let absent = true
    const inspect = (candidate = handoff) => {
      const cancellation = squirrelCancelledAuthorization(candidate)
      if (!cancellation) return null
      return inspectSquirrelAuthorizationCancellation(
        cache,
        bundle,
        application,
        cancellation,
        (path) => {
          assert.equal(path, statePath)
          return absent
        }
      )
    }
    await writeFile(statePath, JSON.stringify(state))
    const observed = await inspect()
    assert.ok(observed)
    assert.equal(observed(), true)
    assert.equal(await inspect({ ...handoff, authorizationCancelled: undefined }), null)
    assert.equal(await inspect({ ...handoff, sourcePid: process.pid }), null)
    const other = join(cache, squirrelJobLabel(bundle, true))
    const inspectSuccessor = () =>
      inspectSquirrelAuthorizationCancellation(
        cache,
        bundle,
        application,
        squirrelCancelledAuthorization(handoff)!,
        () => true,
        { alternate: true }
      )
    const successor = await inspectSuccessor()
    assert.ok(successor)
    await mkdir(other)
    await writeFile(join(other, 'ShipItState.plist'), JSON.stringify(state))
    assert.equal(successor(), false)
    assert.equal(await inspectSuccessor(), null)
    absent = false
    assert.equal(observed(), false)
    assert.equal(await inspect(), null)
    absent = true
    await writeFile(statePath, JSON.stringify({ ...state, installationAuthorized: true }))
    assert.equal(observed(), false)
    assert.equal(await inspect(), null)
    await writeFile(
      statePath,
      JSON.stringify({ ...state, binding: { ...binding, requestId: 'c'.repeat(64) } })
    )
    assert.equal(await inspect(), null)
  }
)

test('errors after download completion revoke readiness without releasing the handoff', async (t) => {
  for (const timing of ['during-cleanup', 'after-prepare', 'check-throws'] as const) {
    const { archive, record } = await fixture(t)
    const updater = new Updater()
    const owner = new InstallationFixture(updater, record, () => {})
    updater.check = () => {
      updater.emit('update-downloaded')
      if (timing === 'during-cleanup')
        queueMicrotask(() => updater.emit('error', new Error('late native error')))
      if (timing === 'check-throws') throw new Error('native check failed after download')
    }
    const prepared = owner.prepare(archive, identity, async () => () => {})
    if (timing === 'after-prepare') {
      await prepared
      assert.equal(owner.ready, true)
      updater.emit('error', new Error('late native error'))
    } else {
      await assert.rejects(prepared, /outcome unknown|native check failed/)
    }
    assert.equal(owner.ready, false, timing)
    assert.equal(owner.committed, true, timing)
    assert.equal(readSquirrelHandoff(record)?.state, 'failed')
    assert.throws(() => owner.quitAndInstall(validGrant), /not ready/)
    assert.equal(updater.quits, 0)
    await assert.rejects(
      owner.prepare(archive, { ...identity, candidate: 'newer' }, async () => () => {}),
      /consumed/
    )
    assert.throws(() => owner.dispose(), /consumed/)
  }
})

test('native error and timeout retain the consumed handoff; neither authorizes a quit', async (t) => {
  for (const timeout of [false, true]) {
    const { archive, record } = await fixture(t)
    const updater = new Updater()
    if (!timeout)
      updater.check = () =>
        updater.emit('error', Object.assign(new Error('native failed'), { code: 7 }))
    const events: [string, string?][] = []
    const owner = new InstallationFixture(
      updater,
      record,
      (event, code) => {
        events.push([event, code])
      },
      20
    )
    await assert.rejects(
      owner.prepare(archive, identity, async () => () => {}),
      timeout ? /outcome unknown/ : /reported an installation error/
    )
    assert.deepEqual(events.slice(1), [
      [timeout ? 'handoff-timeout' : 'native-error', timeout ? undefined : '7'],
      [SQUIRREL_HANDOFF_FAILED_EVENT, undefined],
    ])
    assert.equal(owner.committed, true)
    assert.equal(readSquirrelHandoff(record)?.state, 'failed')
    await assert.rejects(
      owner.prepare(archive, { ...identity, candidate: 'replacement' }, async () => () => {}),
      /consumed/
    )
    updater.emit('update-downloaded')
    assert.equal(owner.ready, false)
    assert.throws(() => owner.quitAndInstall(validGrant), /not ready/)
    assert.throws(() => owner.dispose(), /consumed/)
  }
})

test('corrupt recovery state is not treated as no pending installation', async (t) => {
  const { record } = await fixture(t)
  assert.equal(readSquirrelHandoff(record), null)
  await writeFile(record, '{partial')
  assert.throws(() => readSquirrelHandoff(record))
  await writeFile(record, JSON.stringify({ ...identity, buildNumber: '../../escape' }))
  assert.throws(() => readSquirrelHandoff(record))
})

test('ShipIt diagnostics are bounded, deduplicated and never follow unrelated files', async (t) => {
  const { directory } = await fixture(t)
  const logs = join(directory, 'org.scholarseed.app.ShipIt')
  await mkdir(logs)
  await writeFile(join(logs, 'ShipIt_stdout.log'), 'a'.repeat(100_000))
  await writeFile(join(logs, 'ShipItState.plist'), 'private state')
  await symlink(join(logs, 'ShipItState.plist'), join(logs, 'ShipIt_stderr.log'))
  const result = await shipItDiagnostics(directory, 'org.scholarseed.app')
  assert.equal(result.length, 1)
  assert.ok('text' in result[0])
  assert.equal(result[0].text.length, 64 * 1024)
  assert.deepEqual(await shipItDiagnostics(directory, 'org.scholarseed.app'), [])
  await writeFile(join(logs, 'Squirrel_timing.log'), '[squirrel-timing] stage=unzip event=end')
  const timing = await shipItDiagnostics(directory, 'org.scholarseed.app')
  assert.deepEqual(
    timing.map((item) => item.name),
    ['Squirrel_timing.log']
  )
  assert.ok('text' in timing[0])
  assert.match(timing[0].text, /stage=unzip/)
  await mkdir(logs + '.next')
  await writeFile(join(logs + '.next', 'ShipIt_stderr.log'), 'successor')
  assert.deepEqual(await shipItDiagnostics(directory, 'org.scholarseed.app'), [
    { name: 'next/ShipIt_stderr.log', text: 'successor' },
  ])
  await rm(logs + '.next', { recursive: true })
  await symlink(logs, logs + '.next', 'dir')
  assert.deepEqual(await shipItDiagnostics(directory, 'org.scholarseed.app'), [])
  await assert.rejects(shipItDiagnostics(directory, '../escape'))
})

test(
  'ShipIt diagnostics report an unreadable slot and retain logs from the other slot',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 },
  async (t) => {
    const { directory } = await fixture(t)
    const bundle = 'org.scholarseed.app'
    const primary = join(directory, bundle + '.ShipIt')
    const next = primary + '.next'
    for (const slot of [primary, next]) {
      await mkdir(slot)
      await writeFile(join(slot, 'ShipIt_stdout.log'), 'healthy')
    }
    for (const blocked of [primary, next]) {
      await chmod(blocked, 0)
      try {
        const result = await shipItDiagnostics(directory, bundle)
        const log = blocked === primary ? 'next/ShipIt_stdout.log' : 'ShipIt_stdout.log'
        const diagnostic = blocked === primary ? 'primary/diagnostics' : 'next/diagnostics'
        assert.deepEqual(
          result.find((entry) => entry.name === log),
          { name: log, text: 'healthy' }
        )
        assert.deepEqual(
          result.find((entry) => entry.name === diagnostic),
          {
            name: diagnostic,
            error: 'EACCES',
          }
        )
      } finally {
        await chmod(blocked, 0o700)
      }
    }
  }
)

test('an unknown native outcome after admission cannot roll back or quit on the handoff', async (t) => {
  const { archive, record } = await fixture(t)
  const updater = new Updater()
  updater.check = () => updater.emit('update-downloaded')
  const owner = new InstallationFixture(updater, record, () => {})
  await owner.prepare(archive, identity, async () => validGrant)
  updater.grant.commit = (_binding, admit) => {
    admit()
    assert.equal(readSquirrelHandoff(record)?.state, 'installing')
    throw new Error('native publication outcome is unknown')
  }
  assert.throws(() => owner.quitAndInstall(validGrant), /publication outcome is unknown/)
  assert.equal(updater.quits, 0)
  assert.equal(readSquirrelHandoff(record)?.state, 'installing')
  assert.equal(owner.ready, false)
  assert.equal(owner.installationRequested, false)
  assert.throws(() => owner.quitAndInstall(validGrant), /not ready/)
})

test('native quit failure after a possible grant stays unresolved and cannot regain restart authority', async (t) => {
  const { archive, record } = await fixture(t)
  const updater = new Updater()
  updater.check = () => updater.emit('update-downloaded')
  updater.quitAndInstall = () => {
    throw new Error('quit failed')
  }
  const owner = new InstallationFixture(updater, record, () => {})
  await owner.prepare(archive, identity, async () => () => {})
  assert.throws(() => owner.quitAndInstall(validGrant), /quit failed/)
  assert.equal(owner.ready, false)
  assert.equal(owner.committed, true)
  assert.equal(readSquirrelHandoff(record)?.state, 'installing')
  assert.equal(owner.failedPreparation, false)
  assert.throws(() => owner.quitAndInstall(validGrant), /not ready/)
})

test('failure recording cannot throw out of the native error listener', async (t) => {
  const { archive, record } = await fixture(t)
  const updater = new Updater()
  updater.check = () => updater.emit('update-downloaded')
  const events: string[] = []
  const owner = new InstallationFixture(updater, record, (event) => events.push(event))
  await owner.prepare(archive, identity, async () => () => {})
  await rm(record)
  await mkdir(record)
  assert.doesNotThrow(() => updater.emit('error', new Error('native failed')))
  assert.equal(owner.ready, false)
  assert.equal(owner.committed, true)
  assert.ok(events.includes('handoff-failure-write-failed'))
})

test('terminal native failure consumes the launch context discard exactly once', () => {
  let calls = 0
  const discard = (outcome?: 'failed'): void => {
    assert.equal(outcome, 'failed')
    calls += 1
  }
  let remaining = discardOnTerminalSquirrelFailure('handoff-requested', discard)
  assert.equal(remaining, discard)
  assert.equal(calls, 0)
  remaining = discardOnTerminalSquirrelFailure(SQUIRREL_HANDOFF_FAILED_EVENT, remaining)
  assert.equal(remaining, undefined)
  assert.equal(calls, 1)
  assert.equal(
    discardOnTerminalSquirrelFailure(SQUIRREL_HANDOFF_FAILED_EVENT, remaining),
    undefined
  )
  assert.equal(calls, 1)
})

for (const outcome of [
  'success',
  'expired-once',
  'expired-twice',
  'offline',
  'cancelled',
  'native-error',
] as const) {
  test(`fresh Squirrel authorization after feed preparation: ${outcome}`, async (t) => {
    const { archive, record } = await fixture(t)
    const updater = new Updater()
    const owner = new InstallationFixture(updater, record, () => {})
    const controller = new AbortController()
    let now = 0
    let requests = 0
    let pending!: () => void
    let entered!: () => void
    const waiting = new Promise<void>((resolve) => {
      pending = resolve
    })
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    updater.setFeedURL = ({ url }) => {
      updater.url = url
      now += 183_000 // Expensive native preparation precedes issuance.
    }
    updater.check = () => updater.emit('update-downloaded')
    const work = owner.prepare(archive, identity, async () => {
      controller.signal.throwIfAborted()
      requests++
      assert.ok(updater.url)
      assert.equal(now >= 183_000, true)
      // The pinned feed is fully prepared and readable before the network request.
      assert.equal((await fetch(updater.url)).status, 200)
      entered()
      await waiting
      if (outcome === 'offline') throw new Error('offline')
      const guard = activationCommitGuard(
        now + 60_000,
        () => now,
        () => now
      )
      if (outcome === 'expired-twice' || (outcome === 'expired-once' && requests === 1))
        now += 60_001
      return () => {
        controller.signal.throwIfAborted()
        guard()
      }
    })
    await started
    assert.equal(owner.committed, false)
    assert.equal(updater.checks, 0)
    assert.equal(readSquirrelHandoff(record), null)
    if (outcome === 'cancelled') controller.abort(new Error('cancelled'))
    if (outcome === 'native-error') updater.emit('error', new Error('native failed while waiting'))
    pending()
    if (outcome === 'success' || outcome === 'expired-once') {
      await work
      assert.equal(owner.ready, true)
      assert.equal(updater.checks, 1)
      assert.equal(requests, outcome === 'expired-once' ? 2 : 1)
    } else {
      await assert.rejects(
        work,
        outcome === 'expired-twice' ? ActivationExpired : /offline|cancelled|initialization failed/
      )
      assert.equal(owner.committed, false)
      assert.equal(updater.checks, 0)
      assert.equal(readSquirrelHandoff(record), null)
      assert.equal(requests, outcome === 'expired-twice' ? 2 : 1)
      await assert.rejects(fetch(updater.url), /fetch failed/)
      // The same verified package can be retried without a new download.
      await owner.prepare(archive, identity, async () => () => {})
      assert.equal(owner.ready, true)
    }
  })
}

test('malformed directory captures fail identity comparison on either side', () => {
  const capture = {
    path: '/source',
    parent: { dev: 2, ino: 3, uid: 4 },
    item: { dev: 5, ino: 6, uid: 7 },
  }
  assert.equal(squirrelCaptureMatches(capture, capture), true)
  for (const incomplete of [
    null,
    {},
    { ...capture, parent: undefined },
    { ...capture, item: {} },
  ]) {
    const malformed = incomplete as typeof capture
    assert.equal(squirrelCaptureMatches(capture, malformed), false)
    assert.equal(squirrelCaptureMatches(malformed, capture), false)
    assert.equal(squirrelCaptureMatches(malformed, malformed), false)
  }
})

test('historical requests may omit the private copy but a live handle cannot publish one', async (t) => {
  const { archive, record } = await fixture(t)
  const native = new Updater()
  const directory = {
    path: '/fixture/source',
    parent: { dev: 1, ino: 2, uid: 3 },
    item: { dev: 1, ino: 4, uid: 3 },
  }
  const owner = new InstallationFixture(
    native,
    record,
    () => {},
    undefined,
    async (handoff) => ({
      source: directory,
      target: { ...directory, path: '/fixture/target' },
      binding: handoff.binding,
    })
  )
  native.check = () => native.emit('update-downloaded')
  await assert.rejects(
    owner.prepare(archive, identity, async () => () => {}),
    /prepared copy is missing/
  )
  const failed = readSquirrelHandoff(record)!
  assert.equal(failed.state, 'failed')
  writeJson(record, {
    ...failed,
    state: 'downloaded',
    nativeRequest: {
      source: directory,
      target: { ...directory, path: '/fixture/target' },
      binding: failed.binding,
    },
  })
  assert.equal(readSquirrelHandoff(record)?.state, 'downloaded')
  assert.equal(owner.matches(archive, identity), false)
  assert.throws(() => owner.quitAndInstall(validGrant), /not ready/)
  assert.equal(native.quits, 0)
})
