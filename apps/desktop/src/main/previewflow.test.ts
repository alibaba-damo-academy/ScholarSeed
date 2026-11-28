import { SERIALIZED_WRITE } from '../../native/domains.cjs'
import { randomUUID } from 'node:crypto'
import * as rejections from './rejections.ts'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import ts from 'typescript'
import * as preview from './preview.ts'
import { isPreviewUpdateChannel, MACOS_UPDATE_ZIP } from '../updates.ts'
import {
  appendMacUpdateFormat,
  buildUpdateCheckUrl,
  parseDownloadInfo,
  parseUpdateCheckResult,
  UPDATE_PATH_PREFIX,
} from './release.ts'
import { isNewerRelease } from './version.ts'
import type { LatestVersionMeta, PreviewUpdatePolicy } from '../updates.ts'
import type * as Updater from './updater.ts'
import { retryUpdate, transientUpdateFailure, UpdateTransportError } from './retry.ts'
import {
  ActivationCandidateChanged,
  ActivationExpired,
  ActivationPolicyChanged,
  commitWithActivation,
  discardUpdateErrorBody,
  requestActivationGrant,
} from './update-authorization.ts'
import { retryableSquirrelObservation, SquirrelPreparationProbeRetry } from './squirrel.ts'
import { macComponentDiagnostic } from './maccomponentfailure.ts'
import { acquireDirectoryWriter } from './writer.ts'
import { readRecord, writeJson } from './journal.ts'
import { REGISTRY_DIRECTORY } from '../../native/registry.cjs'
import { updaterFunctions } from './previewcache.fixture.ts'

type PreviewFixtureExports = Pick<
  typeof Updater,
  | 'commitInstallableCandidate'
  | 'authorizeActivation'
  | 'checkForUpdate'
  | 'getDownloadInfo'
  | 'getPreviewUpdatePolicy'
  | 'isUpdateRejected'
  | 'isCurrentPreviewResult'
  | 'listPreviewUpdateLines'
  | 'previewCandidateValidated'
  | 'previewPolicyRevision'
  | 'quitMacUpdate'
  | 'macHandoffFailure'
  | 'validateListedCandidate'
  | 'validatePreviewCandidate'
  | 'updateCandidateEligible'
  | 'writePreviewUpdatePolicy'
>

// Execute the real updater functions with controlled HTTP/storage boundaries.
// These are protocol integration tests, not signed installation acceptance.
const file = ts.createSourceFile(
  'updater.ts',
  readFileSync(new URL('./updater.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest,
  true
)
const names = new Set([
  'previewUpdatesEnabled',
  'previewSource',
  'readPreviewPolicy',
  'savePreviewPolicy',
  'getPreviewUpdatePolicy',
  'writePreviewUpdatePolicy',
  'previewCandidateAllowed',
  'observePreviewRefusal',
  'previewPolicyRevision',
  'refreshPreviewPolicyRevision',
  'isCurrentPreviewResult',
  'currentPreviewContext',
  'listPreviewUpdateLines',
  'previewTarget',
  'validatePreviewCandidate',
  'updateCandidateEligible',
  'previewCandidateValidated',
  'monotonicUpdateResult',
  'checkForUpdate',
  'validateListedCandidate',
  'packageDownloadUrl',
  'getJson',
  'getDownloadInfo',
  'logUpdateEvent',
  'readRejectedUpdate',
  'writeRejectedUpdates',
  'publishUnrecordedRejections',
  'readAdmissionRejections',
  'persistRejectedUpdate',
  'rejectedUpdatePath',
  'candidateStateDirectory',
  'authorizeActivation',
  'commitInstallableCandidate',
  'isUpdateRejected',
  'quitMacUpdate',
  'macHandoffFailure',
  'readReadyState',
])
const constants = new Set([
  'PREVIEW_CANDIDATE_DIRNAME',
  'REJECTED_STATE_FILE',
  'UPDATE_EVENT_SCHEMA_VERSION',
])
const declarations = file.statements
  .filter(
    (statement) =>
      (ts.isFunctionDeclaration(statement) && names.has(statement.name?.text || '')) ||
      (ts.isVariableStatement(statement) &&
        statement.declarationList.declarations.some((declaration) =>
          constants.has(declaration.name.getText(file))
        ))
  )
  .map((statement) => statement.getText(file))
assert.equal(declarations.length, names.size + constants.size)
const code = ts.transpileModule(declarations.join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText

function artifact(version = '0.2.1', channel = 'preview'): LatestVersionMeta {
  return {
    id: `${channel}-${version}`,
    version,
    build_number: '202610201001',
    channel,
    product_id: 'scholarseed',
    bundle_id: 'com.scholarseed.desktop',
    arch_type: 'darwin-arm64',
    team_id: 'TEAM',
    file_size: 100,
    sha512: 'a'.repeat(128),
  }
}
function harness(channel = 'preview', stored?: unknown) {
  const requests: URL[] = []
  const persisted: string[] = []
  const writes: unknown[] = []
  let response: unknown = { has_update: false, latest: null }
  let responder: (() => Promise<unknown>) | undefined
  const config = {
    baseUrl: 'https://updates.example',
    channel,
    buildNumber: '202610201000',
    productId: 'scholarseed',
    bundleId: 'com.scholarseed.desktop',
    expectedTeamId: 'TEAM',
    expectedWindowsPublisher: '',
    releaseLane: 'distribution',
  }
  let reads = 0
  let rejectedReads = 0
  const policyPath = join('/owned/updates', preview.PREVIEW_STATE_FILE)
  const rejectedPath = join(
    '/owned/updates',
    channel === 'preview' ? 'preview' : '',
    'rejected.json'
  )
  const files = new Map<string, Buffer>()
  const missing = (path: string) => Object.assign(new Error(`Missing ${path}`), { code: 'ENOENT' })
  if (stored !== undefined) files.set(policyPath, Buffer.from(`${JSON.stringify(stored)}\n`))
  const storage = {
    writeJson(path: string, value: unknown) {
      files.set(path, Buffer.from(`${JSON.stringify(value)}\n`))
      if (path === policyPath) writes.push(value)
    },
    readRecord(path: string, limit: number): Buffer {
      if (path === policyPath) reads++
      if (path === rejectedPath) rejectedReads++
      const bytes = files.get(path)
      if (!bytes) throw missing(path)
      if (bytes.length > limit)
        throw Object.assign(new Error('Invalid or oversized record'), {
          code: 'ERR_RECORD_TOO_LARGE',
        })
      return Buffer.from(bytes)
    },
    rmSync(path: string, { force = false } = {}) {
      if (!files.delete(path) && !force) throw missing(path)
    },
  }
  const context = {
    ...preview,
    randomUUID,
    process: { platform: 'darwin', pid: process.pid },
    MACOS_PLATFORM: 'darwin',
    UPDATE_CACHE_PROFILE_DIRNAME: 'profiles',
    updateProfileKey: () => 'profile',
    structuredClone,
    AbortController,
    AbortSignal,
    REQUEST_TIMEOUT_MS: 1000,
    isPreviewUpdateChannel,
    isNewerRelease,
    URL,
    join,
    parseDownloadInfo,
    parseUpdateCheckResult,
    buildUpdateCheckUrl,
    appendMacUpdateFormat,
    UPDATE_PATH_PREFIX,
    exports: {} as PreviewFixtureExports,
    previewPolicy: null as PreviewUpdatePolicy | null,
    previewRevision: 0,
    previewLines: [],
    validatedPreviewCandidates: new Map(),
    unpublishedRejections: new rejections.UnpublishedRejections(),
    rejections,
    resolveDesktopConfig: () => config,
    resolveProductConfig: () => ({ updateActivationKeys: {} }),
    archType: () => 'darwin-arm64',
    app: { getVersion: () => '0.2.0' },
    updateStateDirectory: () => '/owned/updates',
    SERIALIZED_WRITE,
    desktopDirectoryWriter: () => ({ close() {} }),
    withRejectedRecordLock: (_path: string, operation: () => void) => operation(),
    ...storage,
    retryUpdate,
    ActivationCandidateChanged,
    ActivationPolicyChanged,
    ActivationExpired,
    commitWithActivation,
    discardUpdateErrorBody,
    transientUpdateFailure,
    SquirrelPreparationProbeRetry,
    retryableSquirrelObservation,
    UpdateTransportError,
    macComponentDiagnostic,
    persistUpdateLog: (line: string) => persisted.push(line),
    fetch: async (url: string) => {
      requests.push(new URL(url))
      const value = responder ? await responder() : response
      return value instanceof Response ? value : Response.json(value)
    },
  }
  runInNewContext(code, context)
  return {
    context,
    storage,
    requests,
    persisted,
    writes,
    reads: () => reads,
    rejectedReads: () => rejectedReads,
    reject: (value: unknown) => context.writeJson(rejectedPath, value),
    api: context.exports,
    response: (value: unknown) => {
      response = value
    },
    responder: (value: () => Promise<unknown>) => {
      responder = value
    },
  }
}
const log = () => {}

test(
  'preview mutations and native submission exclude the previous directory writer',
  {
    skip: !process.env.SCHOLARSEED_LEASE_LIBRARY,
  },
  (t) => {
    const library = process.env.SCHOLARSEED_LEASE_LIBRARY!
    const native = createRequire(import.meta.url)(library)
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'preview-writer-')))
    const registry = join(root, REGISTRY_DIRECTORY)
    const home = join(root, 'home')
    const updates = join(home, 'updates')
    const family = acquireDirectoryWriter(native, registry, home)
    t.after(() => {
      family.close()
      rmSync(root, { recursive: true, force: true })
    })
    const h = harness()
    const peer = () =>
      execFileSync(
        process.execPath,
        [
          '--experimental-transform-types',
          '--input-type=module',
          '-e',
          `
    import { createRequire } from 'node:module'
    import { acquireDirectoryWriter } from ${JSON.stringify(new URL('./writer.ts', import.meta.url).href)}
    import { writeJson } from ${JSON.stringify(new URL('./journal.ts', import.meta.url).href)}
    const [library, registry, updates] = process.argv.slice(1)
    try {
      const writer = acquireDirectoryWriter(createRequire(import.meta.url)(library), registry, updates)
      try {
        writeJson(updates + '/preview.json', {schema: 1, scope: 'current-version', source: 'old'})
      } finally {
        writer.close()
      }
      process.stdout.write('saved')
    } catch (error) {
      if (error.code !== 'ERR_LEASE_BUSY') throw error
      process.stdout.write('busy')
    }`,
          library,
          registry,
          updates,
        ],
        { encoding: 'utf8', timeout: 15000 }
      )
    let checked = 0
    Object.assign(h.context, {
      dirname,
      REJECTED_STATE_LOCK: 'rejected.lock',
      updateStateDirectory: () => updates,
      desktopDirectoryWriter: (path: string, mode?: typeof SERIALIZED_WRITE) =>
        acquireDirectoryWriter(native, registry, path, mode),
      readRecord,
      writeJson: (path: string, value: unknown) => {
        assert.equal(peer(), 'busy')
        checked++
        writeJson(path, value)
      },
    })
    runInNewContext(updaterFunctions(['withRejectedRecordLock']), h.context)
    assert.equal(peer(), 'saved')
    assert.equal(
      h.api.writePreviewUpdatePolicy({ cancel: true }, log).policy.scope,
      'current-version'
    )
    assert.equal(checked, 1)
    const old = acquireDirectoryWriter(native, registry, updates)
    try {
      assert.throws(() => h.api.writePreviewUpdatePolicy({ cancel: true }, log), {
        code: 'ERR_LEASE_BUSY',
      })
      assert.throws(() => h.api.commitInstallableCandidate(artifact(), () => assert.fail(), log), {
        code: 'EBUSY',
      })
    } finally {
      old.close()
    }
    h.api.commitInstallableCandidate(
      artifact(),
      (writer) => {
        assert.ok(writer)
        writer.withRecordLock('handoff.lock', () => assert.equal(peer(), 'busy'))
      },
      log
    )
    assert.equal(peer(), 'saved')
  }
)

test('candidate rejection records fail closed before an update response can restore admission', async () => {
  const h = harness()
  const candidate = artifact()
  h.response({ has_update: true, latest: candidate })
  for (const record of [{}, { id: candidate.id, revision: '' }, { id: '', revision: 'revision' }]) {
    h.reject(record)
    await assert.rejects(h.api.checkForUpdate(log), /Invalid rejected update record/)
  }
  h.reject({ id: candidate.id, revision: 'revision' })
  await assert.rejects(h.api.checkForUpdate(log), /activation trust roots are not configured/)
  assert.equal(h.rejectedReads(), 5)
  assert.equal(h.requests.length, 4)
  assert.equal(h.writes.length, 0)
})

test('an empty update listing does not open or lock rejection history', async () => {
  for (const channel of ['release', 'preview']) {
    const h = harness(channel)
    h.context.readRecord = (path, limit) => {
      assert.equal(path, join('/owned/updates', preview.PREVIEW_STATE_FILE))
      return h.storage.readRecord(path, limit)
    }
    h.context.withRejectedRecordLock = () =>
      assert.fail('empty listing acquired the rejection lock')
    assert.equal((await h.api.checkForUpdate(log)).latest, null)
    assert.equal(h.rejectedReads(), 0)
  }
})

test('a revision snapshot is memory-only and publication observes peer changes with its log sink', async () => {
  const h = harness()
  const peer = harness()
  Object.assign(peer.context, h.storage)
  const result = await h.api.checkForUpdate(log)
  peer.api.writePreviewUpdatePolicy({ scope: 'current-version' }, log)
  const reads = h.reads()
  assert.equal(h.api.previewPolicyRevision(), result.previewRevision)
  assert.equal(h.reads(), reads)

  const config = h.context.resolveDesktopConfig()
  const diagnostics: string[] = []
  Object.assign(h.context, {
    resolveDesktopConfig: (sink: Updater.LogSink) => {
      sink('observed policy source')
      return config
    },
  })
  assert.equal(
    h.api.isCurrentPreviewResult(result, (line) => diagnostics.push(line)),
    false
  )
  assert.ok(diagnostics.includes('observed policy source'))
  assert.notEqual(h.api.previewPolicyRevision(), result.previewRevision)
  h.context.readRecord = () => assert.fail('an already stale result reopened the policy file')
  assert.equal(h.api.isCurrentPreviewResult(result, log), false)
})

test('a failed preview poll observes a peer revision before its error is reported', async () => {
  const h = harness()
  const peer = harness()
  Object.assign(peer.context, h.storage)
  h.api.getPreviewUpdatePolicy(log)
  const before = h.api.previewPolicyRevision()
  h.responder(async () => {
    peer.api.writePreviewUpdatePolicy({ scope: 'current-version' }, log)
    throw new Error('poll unavailable')
  })
  await assert.rejects(h.api.checkForUpdate(log), (error) => {
    assert.ok(error instanceof ActivationCandidateChanged && error.evidence?.policyChanged)
    assert.match(String(error.evidence.cause), /poll unavailable/)
    return true
  })
  h.context.readRecord = () => assert.fail('the error handler reopened the policy file')
  assert.notEqual(h.api.previewPolicyRevision(), before)
})

test('a refused listing leaves a different retained preview available for its own validation', async () => {
  const h = harness()
  const peer = harness()
  Object.assign(peer.context, h.storage)
  const retained = artifact()
  const listed = artifact('0.2.2')
  const info = (meta: LatestVersionMeta) => ({
    ...meta,
    download_url: 'https://cdn.example/package',
  })
  h.response(info(retained))
  await h.api.validatePreviewCandidate(retained, log)
  peer.api.writePreviewUpdatePolicy({ scope: 'current-line' }, log)
  h.reject({ id: listed.id, revision: 'withdrawn' })
  let denied = 0
  Object.assign(h.context, {
    resolveProductConfig: () => ({ updateActivationKeys: { fixture: 'key' } }),
    requestActivationGrant: async () => {
      denied++
      throw new ActivationCandidateChanged('successor authorization refused')
    },
  })
  h.responder(async () => {
    const path = h.requests.at(-1)!.pathname
    if (path.endsWith('/check')) return { has_update: true, latest: listed }
    return info(path.includes(listed.id) ? listed : retained)
  })
  const result = await h.api.checkForUpdate(log, undefined, () => retained)
  assert.equal(result.has_update, false)
  assert.equal(result.latest, null)
  assert.equal(h.api.isCurrentPreviewResult(result, log), true)
  assert.equal(h.api.isUpdateRejected(listed), true)
  assert.equal(h.api.previewCandidateValidated(retained, log), false)
  await h.api.validateListedCandidate(retained, 'selection', log)
  assert.equal(h.api.previewCandidateValidated(retained, log), true)
  await assert.rejects(
    h.api.checkForUpdate(log, undefined, () => listed),
    /authorization refused/
  )
  await assert.rejects(
    h.api.checkForUpdate(log, undefined, () => artifact('0.3.0')),
    /authorization refused/
  )
  assert.equal(denied, 3)
})

test('a listing authorization failure belongs to the check that started it', async () => {
  for (const policy of ['unchanged', 'changed', 'unreadable'] as const) {
    const h = harness()
    const peer = harness()
    Object.assign(peer.context, h.storage)
    const candidate = artifact()
    h.reject({ id: candidate.id, revision: 'withdrawn' })
    const unavailable = new Error('authorization unavailable')
    const unreadable = new Error('policy unreadable')
    h.responder(async () =>
      h.requests.at(-1)?.pathname.endsWith('/check')
        ? { has_update: true, latest: candidate }
        : { ...candidate, download_url: 'https://cdn.example/package' }
    )
    Object.assign(h.context, {
      resolveProductConfig: () => ({ updateActivationKeys: { fixture: 'key' } }),
      requestActivationGrant: async () => {
        if (policy === 'changed')
          peer.api.writePreviewUpdatePolicy({ scope: 'current-version' }, log)
        if (policy === 'unreadable')
          h.context.readRecord = () => {
            throw unreadable
          }
        throw unavailable
      },
    })
    await assert.rejects(h.api.checkForUpdate(log), (error) => {
      if (policy === 'changed') {
        assert.ok(error instanceof ActivationCandidateChanged && error.evidence?.policyChanged)
        assert.equal(error.evidence.cause, unavailable)
      } else assert.equal(error, policy === 'unreadable' ? unreadable : unavailable)
      return true
    })
    assert.ok(h.rejectedReads() > 0)
  }
})

test('a selection metadata 409 prevents the listing from restoring the artifact without a grant', async () => {
  const h = harness()
  const candidate = artifact()
  h.response(new Response(null, { status: 409 }))
  await assert.rejects(
    h.api.validateListedCandidate(candidate, 'selection', log),
    ActivationCandidateChanged
  )
  assert.equal(h.api.previewCandidateValidated(candidate, log), false)
  h.response({ has_update: true, latest: candidate })
  await assert.rejects(h.api.checkForUpdate(log), /activation trust roots are not configured/)
})

test('release request and cache behavior do not consume preview controls', async () => {
  const h = harness('release', { broken: true })
  h.response({ has_update: true, latest: artifact('0.3.0', 'release') })
  const result = await h.api.checkForUpdate(log)
  assert.equal(result.latest!.version, '0.3.0')
  assert.equal(result.previewRevision, undefined)
  assert.equal(h.requests[0].searchParams.has('preview_scope'), false)
  assert.equal(h.reads(), 0)
  assert.equal(h.rejectedReads(), 1)
  assert.throws(() => h.api.getPreviewUpdatePolicy(log), /unavailable/)
  h.response({ ...artifact('0.3.0', 'release'), download_url: 'https://cdn.example/package' })
  await h.api.getDownloadInfo('release-0.3.0', log)
  assert.deepEqual([...h.requests[1].searchParams], [['update_format', 'macos-zip']])
  assert.equal(h.reads(), 0)
})

test('preview defaults to current line and rejects a server cross-line response', async () => {
  const h = harness()
  h.response({ has_update: true, latest: artifact() })
  const result = await h.api.checkForUpdate(log)
  assert.equal(h.requests[0].searchParams.get('preview_scope'), 'current-line')
  assert.equal(result.latest!.version, '0.2.1')
  assert.equal(h.writes.length, 0)
  h.response({ has_update: true, latest: artifact('0.3.0') })
  await assert.rejects(h.api.checkForUpdate(log), /outside/)
  h.api.writePreviewUpdatePolicy({ scope: 'current-version' }, log)
  h.response({ has_update: true, latest: artifact() })
  await assert.rejects(h.api.checkForUpdate(log), /outside/)
})

test('only the selected macOS ZIP download requests component URLs', async () => {
  const h = harness('release')
  const dmg = artifact('0.3.2', 'release')
  const zip = { ...dmg, artifact_kind: MACOS_UPDATE_ZIP } as const
  const components = { version: 1 }
  for (const selected of [zip, dmg]) {
    h.response({
      ...selected,
      download_url: 'https://cdn.example/package',
      macos_zip_components: components,
    })
    for (const forDownload of [true, false]) {
      const info = await h.api.getDownloadInfo(selected.id, log, undefined, selected, forDownload)
      const negotiated = selected === zip && forDownload
      assert.equal(h.requests.at(-1)!.searchParams.get('macos_components'), negotiated ? '1' : null)
      assert.deepEqual(info.macos_zip_components, negotiated ? components : undefined)
      assert.deepEqual(h.persisted, [])
    }
  }
})

test('manifest negotiation logs one sanitized fallback for a confirmed full ZIP retry', async () => {
  const selected = { ...artifact(), artifact_kind: MACOS_UPDATE_ZIP } as const
  const expectedFailure = {
    http: { errorCode: 'http-status', httpStatus: 503 },
    timeout: { errorCode: 'timeout' },
    network: { errorCode: 'transfer-failed' },
  }
  for (const outcome of [
    'timeout',
    'http',
    'network',
    'revoked',
    'cancelled',
    'cancelled-retry',
  ] as const) {
    const h = harness()
    const controller = new AbortController()
    h.responder(async () => {
      if (outcome === 'revoked') throw new UpdateTransportError(409)
      if (outcome === 'cancelled') controller.abort()
      if (h.requests.length === 1) {
        if (outcome === 'http') throw new UpdateTransportError(503)
        if (outcome === 'network')
          throw new TypeError('request failed ?signature=secret', { cause: { code: 'ECONNRESET' } })
        throw new DOMException('late sidecar ?signature=secret', 'TimeoutError')
      }
      if (outcome === 'cancelled-retry') controller.abort()
      if (outcome === 'http' && h.requests.length === 2) throw new UpdateTransportError(503)
      return {
        ...selected,
        download_url: 'https://cdn.example/zip?signature=secret',
        macos_zip_components: {},
      }
    })
    const result = h.api.getDownloadInfo(selected.id, log, controller.signal, selected, true)
    if (outcome === 'timeout' || outcome === 'http' || outcome === 'network') {
      assert.equal((await result).macos_zip_components, undefined)
      assert.equal(h.requests.length, outcome === 'http' ? 3 : 2)
      const original = new URL(h.requests[0])
      assert.equal(original.searchParams.get('macos_components'), '1')
      original.searchParams.delete('macos_components')
      assert.equal(h.requests[1].href, original.href)
      assert.equal(h.persisted.length, 1)
      const { timestampUtc, processId, schemaVersion, ...fields } = JSON.parse(h.persisted[0])
      assert.equal(typeof timestampUtc, 'string')
      assert.equal(schemaVersion, 1)
      assert.equal(processId, process.pid)
      assert.deepEqual(fields, {
        phase: 'download',
        event: 'zip-components-fallback',
        updateId: selected.id,
        stage: 'manifest-request',
        ...expectedFailure[outcome],
      })
    } else {
      if (outcome === 'revoked') {
        await assert.rejects(
          result,
          (error) =>
            error instanceof ActivationCandidateChanged &&
            error.cause instanceof UpdateTransportError &&
            error.cause.status === 409
        )
      } else {
        await assert.rejects(result, /aborted/i)
      }
      assert.equal(h.requests.length, outcome === 'cancelled-retry' ? 2 : 1)
      assert.deepEqual(h.persisted, [])
    }
  }
})

test('manual preview discovery and selection bind the exact published artifact', async () => {
  const h = harness()
  const target = artifact('0.3.0')
  h.api.writePreviewUpdatePolicy({ scope: 'current-version' }, log)
  h.response({ lines: [{ line: '0.3', latest: target }] })
  await h.api.listPreviewUpdateLines(log)
  const selected = h.api.writePreviewUpdatePolicy({ targetId: target.id }, log).policy.target!
  h.response({ has_update: true, latest: target })
  assert.equal((await h.api.checkForUpdate(log)).latest!.id, target.id)
  assert.equal(h.requests.at(-1)!.searchParams.get('target_id'), target.id)
  assert.equal(h.requests.at(-1)!.searchParams.get('target_line'), '0.3')
  h.response({ ...target, download_url: 'https://cdn.example/fixed' })
  await h.api.validatePreviewCandidate(selected, log)
  assert.equal(h.requests.at(-1)!.searchParams.has('update_format'), false)
  assert.equal(h.api.previewCandidateValidated(selected, log), true)
  h.response({ ...target, sha512: 'b'.repeat(128), download_url: 'https://cdn.example/fixed' })
  await assert.rejects(h.api.validatePreviewCandidate(selected, log), /outside|changed/)
  h.api.writePreviewUpdatePolicy({ scope: 'current-version' }, log)
  assert.equal(h.api.previewCandidateValidated(selected, log), false)
  assert.throws(
    () => h.api.writePreviewUpdatePolicy({ targetId: target.id }, log),
    /no longer listed/
  )
})

test('target changes observe the scope and listings at the time the policy lock is acquired', async () => {
  const active = harness()
  const peer = harness()
  Object.assign(peer.context, active.storage)
  const target = artifact('0.3.0')
  active.response({ lines: [{ line: '0.3', latest: target }] })
  const narrowBeforeNextWrite = () => {
    const acquire = active.context.withRejectedRecordLock
    active.context.withRejectedRecordLock = (path, operation) => {
      active.context.withRejectedRecordLock = acquire
      peer.api.writePreviewUpdatePolicy({ scope: 'current-version' }, log)
      acquire(path, operation)
    }
  }

  // Selection must not reuse a listing obtained before the peer changed policy.
  await active.api.listPreviewUpdateLines(log)
  narrowBeforeNextWrite()
  assert.throws(
    () => active.api.writePreviewUpdatePolicy({ targetId: target.id }, log),
    /no longer listed/
  )
  assert.deepEqual(active.api.getPreviewUpdatePolicy(log), { scope: 'current-version' })

  active.api.writePreviewUpdatePolicy({ scope: 'current-line' }, log)
  await active.api.listPreviewUpdateLines(log)
  active.api.writePreviewUpdatePolicy({ targetId: target.id }, log)
  narrowBeforeNextWrite()
  const { policy } = active.api.writePreviewUpdatePolicy({ cancel: true }, log)
  assert.equal(policy.scope, 'current-version')
  assert.deepEqual(peer.api.getPreviewUpdatePolicy(log), { scope: 'current-version' })
})

test('final authorization preserves a ready DMG or ZIP after both are published under one release id', async () => {
  const h = harness()
  const dmg = artifact()
  const zip: LatestVersionMeta = {
    ...dmg,
    artifact_kind: MACOS_UPDATE_ZIP,
    sha512: 'b'.repeat(128),
  }
  const grants: LatestVersionMeta[] = []
  Object.assign(h.context, {
    REQUEST_TIMEOUT_MS: 1000,
    logUpdateLine() {},
    resolveProductConfig: () => ({
      updateActivationKeys: { fixture: 'key' },
      updateBaseUrl: 'https://updates.example',
    }),
    requestActivationGrant: async (_url: string, _keys: unknown, selected: LatestVersionMeta) => {
      grants.push(selected)
      return { revision: 'fixture', assertValid() {} }
    },
  })
  h.responder(async () => {
    const query = h.requests.at(-1)!.searchParams
    assert.equal(query.get('preview_scope'), 'current-line')
    assert.equal(query.has('target_id'), false)
    return {
      ...(query.get('update_format') === MACOS_UPDATE_ZIP ? zip : dmg),
      download_url: 'https://cdn.example/fixed',
    }
  })
  for (const selected of [dmg, zip]) {
    const authorize = await h.api.authorizeActivation(selected, log, new AbortController().signal)
    authorize()
    assert.equal(
      h.requests.at(-1)!.searchParams.get('update_format'),
      selected.artifact_kind ?? null
    )
    assert.equal(grants.at(-1), selected)
  }
  assert.ok(h.api.previewCandidateValidated(dmg, log))
  assert.ok(h.api.previewCandidateValidated(zip, log))
  assert.equal(
    h.api.previewCandidateValidated({ ...dmg, file_size: dmg.file_size + 1 }, log),
    false
  )
  h.responder(async () => ({ ...zip, download_url: 'https://cdn.example/fixed' }))
  await assert.rejects(h.api.authorizeActivation(dmg, log, new AbortController().signal), /changed/)
  assert.equal(grants.length, 2)
  h.responder(async () => new Response(null, { status: 409 }))
  await assert.rejects(h.api.validatePreviewCandidate(zip, log), ActivationCandidateChanged)
  assert.ok(h.api.previewCandidateValidated(dmg, log))
  assert.equal(h.api.previewCandidateValidated(zip, log), false)
  h.responder(async () => ({ ...zip, download_url: 'https://cdn.example/fixed' }))
  await h.api.validatePreviewCandidate(zip, log)
  h.api.writePreviewUpdatePolicy({ scope: 'current-line' }, log)
  assert.equal(h.api.previewCandidateValidated(dmg, log), false)
  assert.equal(h.api.previewCandidateValidated(zip, log), false)
})

function finalPreviewHandoff(t: test.TestContext) {
  const h = harness()
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'final-preview-grant-')))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const candidate = artifact()
  const staged = {
    meta: candidate,
    archive: { size: candidate.file_size, sha512: candidate.sha512 },
  }
  let grants = 0
  let installs = 0
  Object.assign(h.context, {
    updateStateDirectory: () => directory,
    readRecord,
    writeJson,
    rmSync,
    readStagedRecord: () => staged,
    preparedIdentity: (meta: LatestVersionMeta) => meta.sha512,
    macPrepared: { receipt: { matches: () => true } },
    squirrel: {
      ready: true,
      preparationProof: () => true,
      preparedCandidate: () => undefined,
      quitAndInstall(guard: () => void) {
        guard()
        installs++
      },
    },
    macHandoffReady: () => true,
    macRestartReadiness: () => 'ready',
    assertSquirrelInstallSpace() {},
    logUpdateLine() {},
    resolveProductConfig: () => ({ updateActivationKeys: { fixture: 'key' } }),
    requestActivationGrant: async () => {
      grants++
      return { revision: 'online', assertValid() {} }
    },
  })
  h.response({ ...candidate, download_url: 'https://cdn.example/package' })
  const confirm = () => h.api.quitMacUpdate(candidate, log, () => {})
  return {
    ...h,
    rejectedPath: join(directory, 'preview', 'rejected.json'),
    candidate,
    confirm,
    grants: () => grants,
    installs: () => installs,
  }
}

test('a staged DMG can restart while the ordinary check reauthorizes its rejected sibling ZIP', async (t) => {
  const h = finalPreviewHandoff(t)
  const dmg = h.candidate
  const zip: LatestVersionMeta = {
    ...dmg,
    artifact_kind: MACOS_UPDATE_ZIP,
    sha512: 'b'.repeat(128),
  }
  writeJson(h.rejectedPath, { id: zip.id, sha512: zip.sha512, revision: 'zip-only' })
  h.responder(async () => {
    const url = h.requests.at(-1)!
    if (url.pathname.endsWith('/check')) return { has_update: true, latest: zip }
    const selected = url.searchParams.get('update_format') === MACOS_UPDATE_ZIP ? zip : dmg
    return { ...selected, download_url: 'https://cdn.example/package' }
  })
  let issued!: () => void
  let release!: () => void
  const requested = new Promise<void>((resolve) => {
    issued = resolve
  })
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  const grants: string[] = []
  Object.assign(h.context, {
    requestActivationGrant: async (_url: string, _keys: unknown, selected: LatestVersionMeta) => {
      grants.push(selected.sha512)
      if (selected.sha512 === zip.sha512) {
        issued()
        await pending
        throw new ActivationCandidateChanged('ZIP was refused')
      }
      return { revision: 'fresh-dmg', assertValid() {} }
    },
  })
  await h.api.validatePreviewCandidate(dmg, log)
  const check = h.api.checkForUpdate(log, undefined, () => dmg)
  await requested
  try {
    assert.ok(h.api.previewCandidateValidated(dmg, log))
    assert.ok(h.api.updateCandidateEligible(dmg, log))
    await h.confirm()
    assert.equal(h.installs(), 1)
  } finally {
    release()
    await check
  }
  assert.deepEqual(grants, [zip.sha512, dmg.sha512])
  assert.ok(h.api.isUpdateRejected(zip))
  assert.equal(h.api.previewCandidateValidated(zip, log), false)
  assert.equal(h.api.isUpdateRejected(dmg), false)
  assert.ok(h.api.previewCandidateValidated(dmg, log))
})

for (const endpoint of ['metadata GET', 'activation POST'] as const) {
  test(`a final ${endpoint} 409 survives a connection reset while discarding its body`, async (t) => {
    const h = finalPreviewHandoff(t)
    let responses = 0
    let cancellations = 0
    const conflict = () => {
      if (responses++ > 0) return new Response(null, { status: 503 })
      return new Response(
        new ReadableStream({
          cancel() {
            cancellations++
            throw Object.assign(new Error('connection reset after response headers'), {
              code: 'ECONNRESET',
            })
          },
        }),
        { status: 409 }
      )
    }
    if (endpoint === 'metadata GET') h.responder(async () => conflict())
    else {
      Object.assign(h.context, { requestActivationGrant })
      t.mock.method(globalThis, 'fetch', async () => conflict())
    }
    await assert.rejects(h.confirm(), ActivationCandidateChanged)
    assert.equal(responses, 1)
    assert.equal(cancellations, 1)
    assert.equal(h.installs(), 0)
    assert.ok(h.api.isUpdateRejected(h.candidate))
  })

  test(`a final ${endpoint} 409 survives an interrupted preview policy read`, async (t) => {
    for (const policy of ['unchanged', 'unreadable', 'superseded'] as const) {
      const h = finalPreviewHandoff(t)
      let refusals = 0
      let interrupt = false
      h.context.readRecord = (path, limit) => {
        if (interrupt && path.endsWith(preview.PREVIEW_STATE_FILE)) {
          interrupt = policy === 'unreadable'
          throw Object.assign(new Error('preview policy read busy'), { code: 'EBUSY' })
        }
        return readRecord(path, limit)
      }
      const lock = h.context.withRejectedRecordLock
      h.context.withRejectedRecordLock = (path, operation) => {
        h.context.withRejectedRecordLock = lock
        if (policy === 'superseded')
          h.api.writePreviewUpdatePolicy({ scope: 'current-version' }, log)
        lock(path, operation)
      }
      const refuse = () => {
        if (refusals++ > 0) throw new UpdateTransportError(503)
        interrupt = true
      }
      if (endpoint === 'metadata GET') {
        h.responder(async () => {
          refuse()
          return new Response(null, { status: 409 })
        })
      } else {
        Object.assign(h.context, {
          requestActivationGrant: async () => {
            refuse()
            throw new ActivationCandidateChanged('activation refused')
          },
        })
      }
      await assert.rejects(h.confirm(), (error) => {
        assert.ok(error instanceof ActivationCandidateChanged)
        if (policy === 'superseded') assert.ok(error instanceof ActivationPolicyChanged)
        else
          assert.equal(h.api.macHandoffFailure(error, h.candidate), 'activation_recovery_required')
        return true
      })
      assert.equal(refusals, 1)
      assert.equal(h.installs(), 0)
      assert.equal(h.api.isUpdateRejected(h.candidate), policy !== 'superseded')
      assert.equal(
        rejections.rejectedRevision(
          rejections.load(h.rejectedPath, readRecord).state,
          h.candidate
        ) !== undefined,
        policy === 'unchanged'
      )
      if (policy === 'unreadable') {
        interrupt = false
        h.api.writePreviewUpdatePolicy({ scope: 'current-version' }, log)
        await h.api.validateListedCandidate(h.candidate, 'listing', log)
        assert.equal(h.api.isUpdateRejected(h.candidate), false)
        assert.equal(refusals, 1)
        assert.equal(h.installs(), 0)
      }
      if (policy === 'unchanged') {
        await assert.rejects(h.confirm(), /Squirrel installation unavailable/)
        assert.equal(refusals, 1)
        assert.equal(h.installs(), 0)
      }
    }
  })
}

test('a final preview policy read interrupted before authorization permits a freshly authorized retry', async (t) => {
  const h = finalPreviewHandoff(t)
  h.context.readRecord = (path, limit) => {
    if (path.endsWith(preview.PREVIEW_STATE_FILE)) {
      h.context.readRecord = readRecord
      throw Object.assign(new Error('interrupted preview policy read'), { code: 'EINTR' })
    }
    return readRecord(path, limit)
  }
  await assert.rejects(h.confirm(), (error) => {
    assert.equal(h.api.macHandoffFailure(error, h.candidate), 'activation_unavailable')
    return true
  })
  assert.equal(h.grants(), 0)
  assert.equal(h.installs(), 0)
  await h.confirm()
  assert.equal(h.grants(), 1)
  assert.equal(h.installs(), 1)
})

test('preview eligibility conflicts invalidate only the selected artifact before activation', async () => {
  const h = harness()
  const selected = artifact()
  const other = { ...selected, id: 'another-release' }
  for (const candidate of [other, selected]) {
    h.response({ ...candidate, download_url: 'https://cdn.example/package' })
    await h.api.validatePreviewCandidate(candidate, log)
  }
  const transportConflict = (error: unknown) =>
    error instanceof UpdateTransportError && error.status === 409
  const candidateConflict = (error: unknown) =>
    error instanceof ActivationCandidateChanged && transportConflict(error.cause)
  let grants = 0
  Object.assign(h.context, {
    resolveProductConfig: () => ({ updateActivationKeys: { fixture: 'key' } }),
    requestActivationGrant: async () => {
      grants++
    },
  })
  h.responder(async () => new Response(null, { status: 409 }))
  await assert.rejects(h.api.checkForUpdate(log), transportConflict)
  await assert.rejects(h.api.getDownloadInfo(selected.id, log), transportConflict)
  const outside = artifact('0.3.0')
  await assert.rejects(
    h.api.getDownloadInfo(outside.id, log, undefined, outside),
    transportConflict
  )
  assert.equal(h.api.previewCandidateValidated(selected, log), true)
  await assert.rejects(
    h.api.getDownloadInfo(selected.id, log, undefined, selected, true),
    candidateConflict
  )
  assert.equal(h.api.previewCandidateValidated(selected, log), false)
  for (let attempt = 0; attempt < 4; attempt++) {
    await assert.rejects(
      h.api.authorizeActivation(selected, log, new AbortController().signal),
      candidateConflict
    )
    assert.equal(h.api.previewCandidateValidated(selected, log), false)
  }
  assert.equal(h.api.previewCandidateValidated(other, log), true)
  assert.equal(grants, 0)
})

test('a late eligibility conflict cannot invalidate approval under a newer policy', async () => {
  const h = harness()
  const selected = artifact()
  let reject!: (error: unknown) => void
  h.responder(
    () =>
      new Promise((_resolve, rejected) => {
        reject = rejected
      })
  )
  const waiting = h.api.validatePreviewCandidate(selected, log)
  h.api.writePreviewUpdatePolicy({ scope: 'current-line' }, log)
  h.responder(async () => ({ ...selected, download_url: 'https://cdn.example/package' }))
  await h.api.validatePreviewCandidate(selected, log)
  const conflict = new UpdateTransportError(409)
  reject(conflict)
  await assert.rejects(waiting, ActivationPolicyChanged)
  assert.equal(h.api.previewCandidateValidated(selected, log), true)
})

test('a late activation POST conflict preserves admission under the current preview policy', async () => {
  const h = harness()
  const candidate = artifact()
  h.reject({ id: candidate.id, revision: 'withdrawn' })
  h.response({ ...candidate, download_url: 'https://cdn.example/package' })
  let started!: () => void
  let reject!: (error: unknown) => void
  const posted = new Promise<void>((resolve) => {
    started = resolve
  })
  Object.assign(h.context, {
    resolveProductConfig: () => ({ updateActivationKeys: { fixture: 'key' } }),
    logUpdateLine() {},
    requestActivationGrant: () =>
      new Promise((_resolve, fail) => {
        reject = fail
        started()
      }),
  })
  const old = h.api.validateListedCandidate(candidate, 'listing', log)
  await posted
  h.api.writePreviewUpdatePolicy({ scope: 'current-line' }, log)
  Object.assign(h.context, {
    requestActivationGrant: async () => ({ revision: 'current', assertValid() {} }),
  })
  await h.api.validateListedCandidate(candidate, 'listing', log)
  reject(new ActivationCandidateChanged('old policy refused'))
  await assert.rejects(old, /policy changed/)
  assert.ok(h.api.previewCandidateValidated(candidate, log))
  const requests = h.requests.length
  await h.api.validateListedCandidate(candidate, 'listing', log)
  assert.equal(h.requests.length, requests)
})

test('a delayed check cannot publish after scope changes', async () => {
  const h = harness()
  let finish!: (value: unknown) => void
  h.responder(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  const waiting = h.api.checkForUpdate(log)
  h.api.writePreviewUpdatePolicy({ scope: 'current-version' }, log)
  finish({ has_update: true, latest: artifact() })
  const old = await waiting
  assert.equal(h.api.isCurrentPreviewResult(old, log), false)
})

test('source identity changes durably consume consent and corrupt policy can be explicitly overwritten', () => {
  const h = harness('preview', {
    schema: preview.PREVIEW_STATE_SCHEMA,
    scope: 'current-version',
    source: 'previous-installation',
    target: artifact('0.3.0'),
  })
  assert.deepEqual(JSON.parse(JSON.stringify(h.api.getPreviewUpdatePolicy(log))), {
    scope: 'current-version',
  })
  assert.equal(h.writes.length, 1)
  assert.equal((h.writes[0] as { target?: unknown }).target, undefined)
  const broken = harness('preview', { schema: 99 })
  assert.throws(() => broken.api.getPreviewUpdatePolicy(log), /schema/)
  broken.api.writePreviewUpdatePolicy({ scope: 'current-line' }, log)
  assert.equal(broken.api.getPreviewUpdatePolicy(log).scope, 'current-line')
})

test('a refusal interrupted before its first durable write still needs a fresh activation grant', async () => {
  const h = harness()
  const candidate = artifact()
  const info = { ...candidate, download_url: 'https://cdn.example/package' }
  let refused = true
  let full = true
  let grants = 0
  let commits = 0
  const write = h.storage.writeJson
  Object.assign(h.context, {
    resolveProductConfig: () => ({ updateActivationKeys: { fixture: 'key' } }),
    logUpdateLine() {},
    writeJson: (path: string, value: unknown) => {
      if (full && path.endsWith('/rejections.pending.json'))
        throw Object.assign(new Error('volume full'), { code: 'ENOSPC' })
      write(path, value)
    },
    requestActivationGrant: async () => {
      grants++
      return { revision: 'admitted', assertValid() {} }
    },
  })
  h.responder(async () => (refused ? new Response('withdrawn', { status: 409 }) : info))
  await assert.rejects(h.api.validateListedCandidate(candidate, 'selection', log), /volume full/)
  assert.equal(h.api.isUpdateRejected(candidate), true)
  assert.equal(h.api.updateCandidateEligible(candidate, log, 'observe'), false)
  assert.equal(h.api.isUpdateRejected({ ...candidate, sha512: 'c'.repeat(128) }), false)
  assert.throws(() => h.api.commitInstallableCandidate(candidate, () => commits++, log))
  refused = false
  await h.api.validatePreviewCandidate(candidate, log)
  assert.equal(h.api.previewCandidateValidated(candidate, log), false)
  assert.equal(h.api.isUpdateRejected(candidate), true)
  assert.throws(() => h.api.commitInstallableCandidate(candidate, () => commits++, log))
  assert.equal(commits, 0)
  full = false
  await h.api.validateListedCandidate(candidate, 'listing', log)
  assert.equal(grants, 1)
  assert.equal(h.api.isUpdateRejected(candidate), false)
  h.api.commitInstallableCandidate(candidate, () => commits++, log)
  assert.equal(commits, 1)
})

test('a delayed grant cannot clear a newer refusal awaiting its first durable write', async () => {
  const h = harness()
  const candidate = artifact()
  h.reject({ id: candidate.id, sha512: candidate.sha512, revision: 'initial' })
  let start!: () => void
  const posted = new Promise<void>((resolve) => {
    start = resolve
  })
  let resume!: () => void
  const delayed = new Promise<void>((resolve) => {
    resume = resolve
  })
  let refused = false
  let full = false
  let grants = 0
  h.responder(async () =>
    refused
      ? new Response(null, { status: 409 })
      : { ...candidate, download_url: 'https://cdn.example/package' }
  )
  Object.assign(h.context, {
    resolveProductConfig: () => ({ updateActivationKeys: { fixture: 'key' } }),
    logUpdateLine() {},
    requestActivationGrant: async () => {
      if (++grants === 1) {
        start()
        await delayed
      }
      return { revision: 'admitted', assertValid() {} }
    },
    writeJson: (path: string, value: unknown) => {
      if (full && path.endsWith('/rejections.pending.json'))
        throw Object.assign(new Error('volume full'), { code: 'ENOSPC' })
      h.storage.writeJson(path, value)
    },
  })
  const old = h.api.validateListedCandidate(candidate, 'listing', log)
  await posted
  refused = full = true
  await assert.rejects(h.api.validateListedCandidate(candidate, 'selection', log), /volume full/)
  refused = full = false
  resume()
  await assert.rejects(old, /candidate rejection changed during revalidation/)
  assert.equal(grants, 1)
  assert.equal(h.api.isUpdateRejected(candidate), true)
  assert.throws(
    () => h.api.commitInstallableCandidate(candidate, () => assert.fail('obsolete grant'), log),
    ActivationCandidateChanged
  )
  await h.api.validateListedCandidate(candidate, 'listing', log)
  assert.equal(grants, 2)
  assert.equal(h.api.isUpdateRejected(candidate), false)
})

test('profiles share policy generations across cancellation, ABA, old denials and final installation', async () => {
  const active = harness()
  const peer = harness()
  let locked = false
  const withRecordLock = (path: string, operation: () => void) => {
    assert.equal(path, '/owned/updates/preview/rejected.json')
    if (locked) throw Object.assign(new Error('busy'), { code: 'ERR_LEASE_BUSY' })
    locked = true
    try {
      operation()
    } finally {
      locked = false
    }
  }
  for (const profile of [active, peer]) {
    Object.assign(profile.context, {
      ...active.storage,
      withRejectedRecordLock: withRecordLock,
      resolveProductConfig: () => ({ updateActivationKeys: { fixture: 'key' } }),
      logUpdateLine() {},
      requestActivationGrant: async () => ({ revision: 'granted', assertValid() {} }),
    })
  }
  const candidate = artifact()
  const info = { ...candidate, download_url: 'https://cdn.example/package' }
  active.response(info)
  peer.response(info)
  const authorize = () =>
    active.api.authorizeActivation(candidate, log, new AbortController().signal)
  const guard = await authorize()
  assert.equal(active.api.previewCandidateValidated(candidate, log), true)
  peer.api.writePreviewUpdatePolicy({ scope: 'current-version' }, log)
  assert.throws(
    () => active.api.commitInstallableCandidate(candidate, guard, log),
    /policy changed/i
  )
  assert.equal(active.api.previewCandidateValidated(candidate, log), false)
  peer.api.writePreviewUpdatePolicy({ scope: 'current-line' }, log)
  await authorize()
  assert.throws(guard, /policy changed/i)
  const renewed = await authorize()
  active.api.commitInstallableCandidate(
    candidate,
    () => {
      assert.equal(locked, true)
      assert.throws(
        () => peer.api.writePreviewUpdatePolicy({ scope: 'current-version' }, log),
        /busy/
      )
      renewed()
    },
    log
  )

  // A 409 received after another profile's complete policy round-trip cannot create a new rejection.
  active.reject({ id: candidate.id, sha512: candidate.sha512, revision: 'withdrawn' })
  let reject!: (error: Error) => void
  let started!: () => void
  const posted = new Promise<void>((resolve) => {
    started = resolve
  })
  Object.assign(active.context, {
    requestActivationGrant: () =>
      new Promise((_resolve, fail) => {
        reject = fail
        started()
      }),
  })
  const stale = active.api.validateListedCandidate(candidate, 'listing', log)
  await posted
  peer.api.writePreviewUpdatePolicy({ scope: 'current-version' }, log)
  peer.api.writePreviewUpdatePolicy({ scope: 'current-line' }, log)
  await peer.api.validateListedCandidate(candidate, 'listing', log)
  reject(new ActivationCandidateChanged('old 409'))
  await assert.rejects(stale, /policy changed/i)
  const requests = peer.requests.length
  await peer.api.validateListedCandidate(candidate, 'listing', log)
  assert.equal(peer.requests.length, requests)
})

test('a cold legacy fixed target gains a generation and remains fenced after an old writer replaces it', async () => {
  const original = harness()
  const candidate = artifact('0.3.0')
  original.api.writePreviewUpdatePolicy({ scope: 'current-line', target: candidate }, log)
  const legacy = { ...(original.writes[0] as Record<string, unknown>) }
  delete legacy.generation
  const reader = harness('preview', legacy)
  assert.equal(reader.api.getPreviewUpdatePolicy(log).target?.id, candidate.id)
  assert.equal(reader.writes.length, 1)
  const generation = (reader.writes[0] as { generation?: string }).generation
  assert.ok(generation)
  reader.response({ ...candidate, download_url: 'https://cdn.example/package' })
  Object.assign(reader.context, {
    resolveProductConfig: () => ({ updateActivationKeys: { fixture: 'key' } }),
    logUpdateLine() {},
    requestActivationGrant: async () => ({ revision: 'granted', assertValid() {} }),
  })
  const guard = await reader.api.authorizeActivation(candidate, log, new AbortController().signal)
  reader.context.writeJson('/owned/updates/preview.json', legacy)
  assert.throws(guard, /policy changed/i)
  reader.api.getPreviewUpdatePolicy(log)
  assert.notEqual((reader.writes.at(-1) as { generation?: string }).generation, generation)
})

test('a different installed source consumes a fixed target once and both sources retain the scope', () => {
  const previous = harness()
  const installed = harness()
  Object.assign(installed.context, {
    ...previous.storage,
    app: { getVersion: () => '0.2.1' },
  })
  previous.api.writePreviewUpdatePolicy(
    { scope: 'current-version', target: artifact('0.3.0') },
    log
  )
  assert.equal(installed.api.getPreviewUpdatePolicy(log).target, undefined)
  const writes = previous.writes.length
  assert.equal(writes, 2)
  for (const profile of [previous, installed, previous]) {
    const policy = profile.api.getPreviewUpdatePolicy(log)
    assert.equal(policy.scope, 'current-version')
    assert.equal(policy.target, undefined)
  }
  assert.equal(previous.writes.length, writes)
})

test('a peer grant survives a pending refusal published before directory sync failed', async () => {
  const active = harness()
  const peer = harness()
  const candidate = artifact()
  let grants = 0
  Object.assign(peer.context, {
    ...active.storage,
    resolveProductConfig: () => ({ updateActivationKeys: { fixture: 'key' } }),
    logUpdateLine() {},
    requestActivationGrant: async () => {
      grants++
      return { revision: 'granted', assertValid() {} }
    },
  })
  let interrupted = false
  const writeWithSyncFailure: typeof writeJson = (path, value, observe) => {
    active.storage.writeJson(path, value)
    if (!interrupted && path.endsWith('/rejections.pending.json')) {
      interrupted = true
      const error = Object.assign(new Error('directory sync after rename'), { code: 'EIO' })
      observe?.({
        operation: 'sync-directory',
        result: 'failed',
        elapsedMs: 1,
        published: true,
        error,
      })
      throw error
    }
  }
  active.context.writeJson = writeWithSyncFailure
  active.responder(async () => new Response('withdrawn', { status: 409 }))
  await assert.rejects(active.api.validateListedCandidate(candidate, 'selection', log), {
    code: 'EIO',
  })
  assert.equal(peer.api.isUpdateRejected(candidate), true)

  peer.response({ ...candidate, download_url: 'https://cdn.example/package' })
  await peer.api.validateListedCandidate(candidate, 'listing', log)
  assert.equal(grants, 1)
  assert.equal(peer.api.isUpdateRejected(candidate), false)

  let commits = 0
  active.api.commitInstallableCandidate(candidate, () => commits++, log)
  assert.equal(commits, 1)
  assert.equal(peer.api.isUpdateRejected(candidate), false)
})
