import { SERIALIZED_WRITE } from '../../../distribution/native/domains.cjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  lstatSync,
  readFileSync,
  readdirSync,
  rmSync,
  rmdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { runInNewContext } from 'node:vm'
import type test from 'node:test'
import ts from 'typescript'
import { MACOS_UPDATE_ZIP, type LatestVersionMeta } from '../../common/contracts/updates.ts'
import type {
  discardPreviewPreparation,
  readRetainedMacPreparation,
  refreshPreviewPolicyRevision,
} from './updater.ts'
import { readRecord, writeJson } from './journal.ts'
import { preparedIdentity } from './prepared.ts'
import { readSquirrelHandoff, retryableSquirrelObservation } from './squirrel.ts'
import {
  PREVIEW_STATE_FILE,
  PREVIEW_STATE_LIMIT,
  PreviewPolicyReadError,
  restorePreviewPolicy,
} from './preview.ts'
import { reclaimMacComponentCache, type MacCacheNative } from './maccomponentcache.ts'
import { planUpdatePrune, stagedInstallerName, updateArtifactKind } from './staging.ts'

// Exercise the production cleanup against real files, with the application and
// native handoff boundaries controlled. This is not signed installer acceptance.
const source = ts.createSourceFile(
  'updater.ts',
  readFileSync(new URL('./updater.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest,
  true
)
export function updaterFunctions(names: string[]): string {
  const declarations = source.statements.filter(
    (node): node is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(node) && names.includes(node.name?.text ?? '')
  )
  assert.equal(declarations.length, names.length)
  return ts.transpileModule(declarations.map((node) => node.getText(source)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
}

const code = updaterFunctions([
  'discardPreviewPreparation',
  'dropStagedUpdate',
  'removeStaleInstaller',
  'preparedApplicationDirectory',
  'clearReadyState',
  'readPreviewPolicy',
  'refreshPreviewPolicyRevision',
  'pruneUpdateArtifacts',
  'candidateStateDirectory',
  'updateCacheDir',
  'updateCacheRoot',
  'updateProfileKey',
  'pruneInactiveMacCache',
  'inactiveMacCache',
  'ensureMacUpdateSpace',
  'readyStatePath',
  'readRetainedMacPreparation',
  'observeRetainedMacPreparation',
  'readStagedRecord',
  'macArchiveReady',
  'stagedInstallerPath',
])

export function setupPreviewCache(
  t: test.TestContext,
  preview = true,
  handoff = false,
  profile = 'primary',
  base?: string,
  native?: MacCacheNative
) {
  const root = base ?? realpathSync(mkdtempSync(join(tmpdir(), 'preview-cache-')))
  if (!base) t.after(() => rmSync(root, { recursive: true, force: true }))
  const stateRoot = join(root, 'state')
  mkdirSync(stateRoot, { recursive: true })
  const retained: LatestVersionMeta = {
    id: 'withdrawn',
    version: '0.3.0',
    build_number: '202610200001',
    channel: 'preview',
    product_id: 'scholarseed',
    bundle_id: 'com.scholarseed.desktop',
    arch_type: 'darwin-arm64',
    artifact_kind: MACOS_UPDATE_ZIP,
    sha512: createHash('sha512').update('x').digest('hex'),
    file_size: 1,
  }
  let cleared = 0
  let policyWriter = false
  const policyReads: boolean[] = []
  const exports = {} as {
    cache: () => string
    cacheRoot: () => string
    pruneInactive: () => Promise<void>
    ensureSpace: (check: () => void) => Promise<void>
    state: () => string
    ready: () => string
    readRetainedMacPreparation: typeof readRetainedMacPreparation
    discardPreviewPreparation: typeof discardPreviewPreparation
    refreshPreviewPolicyRevision: typeof refreshPreviewPolicyRevision
  }
  runInNewContext(
    code +
      '\nexports.cache = updateCacheDir; exports.cacheRoot = updateCacheRoot; exports.pruneInactive = () => pruneInactiveMacCache(() => {}); exports.ensureSpace = (check) => ensureMacUpdateSpace(join(updateCacheDir(), "update.zip"), check); exports.state = candidateStateDirectory; exports.ready = readyStatePath;',
    {
      exports,
      AbortController,
      basename,
      dirname,
      join,
      createHash,
      process: { platform: 'darwin' },
      MACOS_PLATFORM: 'darwin',
      desktopStorage: () => ({ home: stateRoot, userData: join(root, profile) }),
      UPDATE_CACHE_PROFILE_DIRNAME: 'profiles',
      INACTIVE_UPDATE_CACHE_RETENTION_MS: 7 * 24 * 60 * 60_000,
      updateArtifactKind,
      lstatSync,
      statSync,
      reclaimMacComponentCache,
      desktopDirectoryNative: () => {
        assert.ok(native, 'this scenario requires the native component cache fixture')
        return native
      },
      realpathSync,
      existsSync,
      removeUpdateArtifact: async (path: string) => rmSync(path, { recursive: true, force: true }),
      readdirSync,
      rmSync: (...args: Parameters<typeof rmSync>) => {
        if (args[0] === exports.ready()) cleared++
        rmSync(...args)
      },
      rmdirSync,
      mkdirSync,
      planUpdatePrune,
      previewUpdatesEnabled: () => preview,
      PREVIEW_STATE_FILE,
      PREVIEW_STATE_LIMIT,
      PreviewPolicyReadError,
      restorePreviewPolicy,
      previewSource: () => 'fixture',
      resolveDesktopConfig: () => ({}),
      previewPolicy: null,
      previewRevision: 0,
      previewLines: [],
      readRecord: (...args: Parameters<typeof readRecord>) => {
        policyReads.push(policyWriter)
        return readRecord(...args)
      },
      macHandoffCommitted: () => handoff,
      macHandoffReady: () => handoff,
      macNativePreparationProof: () => handoff,
      retryableSquirrelObservation,
      macPrepared: { receipt: { matches: () => handoff } },
      macPreparationEpoch: 0,
      activeReadyAlternate: undefined,
      preparedIdentity,
      selectedReadyAlternate: () => false,
      MACOS_UPDATE_ZIP,
      stagedInstallerName,
      readFileSync,
      squirrelHandoffPath: () => join(stateRoot, 'native-handoff.json'),
      readSquirrelHandoff,
      validatedPreviewCandidates: new Map(),
      updateStateDirectory: () => stateRoot,
      systemCacheDir: () => join(root, 'cache'),
      UPDATE_CACHE_DIRNAME: 'scholarseed-update',
      PREVIEW_CANDIDATE_DIRNAME: 'preview',
      READY_STATE_FILE: 'ready.json',
      SERIALIZED_WRITE,
      desktopDirectoryWriter: (directory: string, mode?: string) => {
        if (mode !== SERIALIZED_WRITE) return { close() {} }
        assert.equal(directory, stateRoot)
        assert.equal(policyWriter, false)
        policyWriter = true
        return {
          close: () => {
            policyWriter = false
          },
        }
      },
      PREPARATION_STATE_FILE: 'preparation.json',
    }
  )
  const cache = exports.cache(),
    state = exports.state()
  mkdirSync(state, { recursive: true })
  const partial = join(cache, stagedInstallerName('0.3.0', '202610200001', 'darwin'))
  writeFileSync(partial, 'unfinished download')
  writeFileSync(join(cache, 'user-notes.txt'), 'keep')
  writeFileSync(join(cache, 'install-owned.sh'), 'keep')
  writeFileSync(join(state, 'preparation.json'), '{}')
  const stage = () => {
    const path = join(
      cache,
      stagedInstallerName(retained.version, retained.build_number, 'darwin', true)
    )
    writeFileSync(path, 'x')
    writeJson(exports.ready(), {
      at: 1,
      path,
      meta: retained,
      archive: { path, size: retained.file_size, sha512: retained.sha512 },
    } satisfies NonNullable<ReturnType<typeof readRetainedMacPreparation>>)
    return path
  }
  if (handoff) stage()
  return {
    root,
    cacheRoot: exports.cacheRoot(),
    cache,
    state,
    partial,
    stage,
    retained,
    readRetained: exports.readRetainedMacPreparation,
    ready: exports.ready(),
    cleared: () => cleared,
    policyReads,
    observe: () => exports.refreshPreviewPolicyRevision(() => {}),
    discard: (keep?: LatestVersionMeta, revision = 0) =>
      exports.discardPreviewPreparation(() => {}, keep, revision),
    pruneInactive: exports.pruneInactive,
    ensureSpace: exports.ensureSpace,
  }
}
