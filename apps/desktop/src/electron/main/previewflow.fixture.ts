import { SERIALIZED_WRITE } from '../../../distribution/native/domains.cjs'
import { randomUUID } from 'node:crypto'
import * as rejections from './rejections.ts'
import assert from 'node:assert/strict'
import { readFileSync, type rmSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as preview from './preview.ts'
import { isPreviewUpdateChannel } from '../../common/contracts/updates.ts'
import {
  appendMacUpdateFormat,
  buildUpdateCheckUrl,
  parseDownloadInfo,
  parseUpdateCheckResult,
  UPDATE_PATH_PREFIX,
} from './release.ts'
import { isNewerRelease } from './version.ts'
import type { LatestVersionMeta, PreviewUpdatePolicy } from '../../common/contracts/updates.ts'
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
import { macRestartFailure, type MacRestartReadiness } from './recovery.ts'
import type { readRecord, writeJson } from './journal.ts'

type PreviewFixtureExports = Pick<
  typeof Updater,
  | 'commitInstallableCandidate'
  | 'authorizeActivation'
  | 'checkForUpdate'
  | 'discardRejectedUpdate'
  | 'getDownloadInfo'
  | 'getPreviewUpdatePolicy'
  | 'isUpdateRejected'
  | 'isCurrentPreviewResult'
  | 'listPreviewUpdateLines'
  | 'previewCandidateAllowed'
  | 'previewUpdatesEnabled'
  | 'refreshPreviewPolicyRevision'
  | 'previewCandidateValidated'
  | 'previewPolicyRevision'
  | 'validateListedCandidate'
  | 'validatePreviewCandidate'
  | 'updateCandidateEligible'
  | 'writePreviewUpdatePolicy'
> & { rejectedUpdatePath: () => string }
type PreviewHandoffFixtureExports = Pick<typeof Updater, 'quitMacUpdate' | 'macHandoffFailure'>
type PreviewFixtureStorage = {
  directory: string
  readRecord: typeof readRecord
  writeJson: typeof writeJson
  rmSync: typeof rmSync
}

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
  'discardRejectedUpdate',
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

export function artifact(version = '0.2.1', channel = 'preview'): LatestVersionMeta {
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
export function previewFlow(channel = 'preview', stored?: unknown, disk?: PreviewFixtureStorage) {
  const requests: URL[] = []
  const requestOptions: (RequestInit | undefined)[] = []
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
  const directory = disk?.directory ?? '/owned/updates'
  const exports = {} as PreviewFixtureExports & PreviewHandoffFixtureExports
  const files = new Map<string, Buffer>()
  const missing = (path: string) => Object.assign(new Error(`Missing ${path}`), { code: 'ENOENT' })
  if (stored !== undefined && disk) throw new Error('Seed disk fixtures through their storage')
  const policyPath = () => join(context.updateStateDirectory(), preview.PREVIEW_STATE_FILE)
  const storage = {
    writeJson(path: string, value: unknown) {
      if (disk) disk.writeJson(path, value)
      else files.set(path, Buffer.from(`${JSON.stringify(value)}\n`))
      if (path === policyPath()) writes.push(value)
    },
    readRecord(...args: Parameters<typeof readRecord>): Buffer {
      const [path, limit] = args
      if (path === policyPath()) reads++
      if (path === exports.rejectedUpdatePath()) rejectedReads++
      if (disk) return disk.readRecord(...args)
      const bytes = files.get(path)
      if (!bytes) throw missing(path)
      if (bytes.length > limit)
        throw Object.assign(new Error('Invalid or oversized record'), {
          code: 'ERR_RECORD_TOO_LARGE',
        })
      return Buffer.from(bytes)
    },
    rmSync(path: string, { force = false } = {}) {
      if (disk) return disk.rmSync(path, { force })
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
    exports,
    previewPolicy: null as PreviewUpdatePolicy | null,
    previewRevision: 0,
    previewLines: [],
    validatedPreviewCandidates: new Map(),
    unpublishedRejections: new rejections.UnpublishedRejections(),
    rejections,
    resolveDesktopConfig: () => config,
    resolveProductConfig: () => ({ updateActivationKeys: {}, updateBaseUrl: config.baseUrl }),
    archType: () => 'darwin-arm64',
    app: { getVersion: () => '0.2.0' },
    updateStateDirectory: () => directory,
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
    requestActivationGrant,
    transientUpdateFailure,
    SquirrelPreparationProbeRetry,
    retryableSquirrelObservation,
    UpdateTransportError,
    macComponentDiagnostic,
    macRestartFailure,
    logUpdateLine: (_log: (line: string) => void, line: string) => persisted.push(line),
    persistUpdateLog: (line: string) => persisted.push(line),
    fetch: async (url: string, init?: RequestInit): Promise<Response> => {
      requests.push(new URL(url))
      requestOptions.push(init)
      const signal = init?.signal
      signal?.throwIfAborted()
      let onAbort: (() => void) | undefined
      try {
        const value = await new Promise<unknown>((resolve, reject) => {
          if (signal) {
            onAbort = () => reject(signal.reason)
            signal.addEventListener('abort', onAbort, { once: true })
          }
          if (responder) void responder().then(resolve, reject)
          else resolve(response)
        })
        signal?.throwIfAborted()
        return value instanceof Response ? value : Response.json(value)
      } finally {
        if (onAbort) signal?.removeEventListener('abort', onAbort)
      }
    },
  }
  if (stored !== undefined) files.set(policyPath(), Buffer.from(`${JSON.stringify(stored)}\n`))
  runInNewContext(`${code}\nexports.rejectedUpdatePath = rejectedUpdatePath;`, context)
  const api: PreviewFixtureExports = exports
  return {
    context,
    storage,
    requests,
    requestOptions,
    persisted,
    writes,
    reads: () => reads,
    rejectedReads: () => rejectedReads,
    reject: (value: unknown) => context.writeJson(exports.rejectedUpdatePath(), value),
    api,
    configureHandoff(dependencies: {
      readStagedRecord: (strict?: boolean) => ReturnType<typeof Updater.readReadyState>
      preparedIdentity: (meta: LatestVersionMeta) => string
      macPrepared: { receipt: { expandedBytes: number; matches: () => boolean } }
      squirrel: {
        ready: boolean
        preparationProof: () => boolean
        preparedCandidate: () => undefined
        quitAndInstall: (guard: () => void) => void
      }
      macHandoffReady: () => boolean
      macRestartReadiness: () => MacRestartReadiness
      assertSquirrelInstallSpace: () => void
      mutateMacRecord: () => never
    }): PreviewHandoffFixtureExports {
      Object.assign(context, dependencies)
      return exports
    },
    response: (value: unknown) => {
      response = value
    },
    responder: (value: () => Promise<unknown>) => {
      responder = value
    },
  }
}
