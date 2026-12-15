import * as rejections from './rejections.ts'
import { preparedFixturePath } from '../../../tests/helpers/squirrel.ts'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  writeFileSync,
} from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { constants as osConstants, tmpdir, userInfo } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { assertUpdateSpace } from './download.ts'
import { InstallationProgress } from './installation.ts'
import { readRecord, writeJson } from './journal.ts'
import { decideUpdateRecovery, macPreparationBlock } from './recovery.ts'
import { ActivationCandidateChanged } from './update-authorization.ts'
import { retryUpdate } from './retry.ts'
import { repairNativePaths } from './repair.ts'
import {
  SquirrelInstallation,
  capturePreparedDirectory,
  SquirrelPreparationChanged,
  SquirrelPreparationProbeRetry,
  SquirrelPreparationRequiresUser,
  SquirrelAuthorizationCancelled,
  SquirrelHandoffConflict,
  SquirrelSourceVerificationRetry,
  squirrelRecordWriter,
  abandonedSquirrelRequest,
  validSquirrelBinding,
  discardOnTerminalSquirrelFailure,
  decodeSquirrelHandoff,
  readSquirrelHandoff,
  sameSquirrelBinding,
  squirrelPublisherExited,
  squirrelCancelledAuthorization,
  squirrelJobLabel,
  type SquirrelHandoff,
} from './squirrel.ts'
import { captureRecord, sameRecord, TERMINAL_RECORD_LIMITS } from './terminal.ts'
import {
  bindSquirrelRequest,
  inspectCancelledSquirrelPreparation,
  inspectSquirrelStartup,
  inspectSquirrelIdle,
  inspectFinishedSquirrelRequest,
  squirrelNativeRequestAbsent,
  settleSquirrelStartup,
  squirrelAdmission,
  squirrelLaunchSuperseded,
} from './squirrelstartup.ts'
import { isNewerRelease } from './version.ts'
import { parseDownloadInfo, UPDATE_PATH_PREFIX } from './release.ts'
import {
  isPreviewUpdateChannel,
  MACOS_UPDATE_ZIP,
  type UpdateSnapshot,
} from '../../common/contracts/updates.ts'
import type * as Updater from './updater.ts'
import type { DomainNative } from '../../../distribution/native/domains.cjs'
import {
  observeUpdateLaunch,
  persistUpdateLaunch,
  restoreUpdateLaunch,
  type ObservedUpdateLaunch,
  type UpdateLaunchContext,
} from './relaunch.ts'

function functions(file: string, names: readonly string[]): string {
  const parsed = ts.createSourceFile(
    file,
    readFileSync(new URL(file, import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest,
    true
  )
  const declarations = parsed.statements.filter(
    (statement) => ts.isFunctionDeclaration(statement) && names.includes(statement.name?.text ?? '')
  )
  assert.equal(declarations.length, names.length)
  return ts.transpileModule(declarations.map((statement) => statement.getText(parsed)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
}

const updaterCode = functions('./updater.ts', [
  'packageDownloadUrl',
  'confirmOrphanedRelease',
  'macStartupAdmission',
  'forgetMacCancellation',
  'readAdmittedMacHandoff',
  'completeMacStartupAdmission',
  'initialUpdateSnapshot',
  'readStagedRecord',
  'readRejectedUpdate',
  'withRejectedRecordLock',
  'isUpdateRejected',
  'abandonMacPreparation',
  'qualifyMacRetry',
  'revalidateMacArchive',
  'macZipSourceVerifier',
  'prepareMacUpdate',
  'macHandoffCommitted',
  'macPreparationRecoveryPending',
  'macSourceVerificationPending',
  'observeMacSourceVerification',
  'recoverMacPreparation',
  'beginUpdateStep',
  'recordRecoveryObservation',
  'inspectMacPreparationHandoff',
  'observeMacAuthorizationCancellation',
  'macHandoffReplacement',
  'sameDirectoryAcrossMounts',
  'mutateMacRecord',
  'previewUpdatesEnabled',
])
const bootstrapCode = functions('./index.ts', ['currentUpdateSnapshot', 'bootstrap'])
const MACOS_CONTEXT_FIXTURE_SKIP =
  process.platform !== 'darwin' &&
  'macOS persistent launch-context filesystem contract; not Windows product acceptance'

function indexExpression(select: (node: ts.CallExpression) => ts.Node | undefined): string {
  const parsed = ts.createSourceFile(
    'index.ts',
    readFileSync(new URL('./index.ts', import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest,
    true
  )
  const matches: ts.Node[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const selected = select(node)
      if (selected) matches.push(selected)
    }
    ts.forEachChild(node, visit)
  }
  visit(parsed)
  assert.equal(matches.length, 1)
  return matches[0].getText(parsed)
}

const readyCode = ts.transpileModule(
  indexExpression((node) =>
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'catch' &&
    node.getText().startsWith('app') &&
    node.getText().includes('.whenReady()') &&
    node.getText().includes('return bootstrap()')
      ? node
      : undefined
  ),
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } }
).outputText
const healthCode = ts.transpileModule(
  `exports.health = ${indexExpression((node) =>
    node.expression.getText() === 'ipcMain.handle' &&
    node.arguments[0]?.getText() === 'UPDATE_HEALTH_CHANNEL'
      ? node.arguments[1]
      : undefined
  )}`,
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } }
).outputText

async function records(context: test.TestContext) {
  const home = realpathSync(await mkdtemp(join(tmpdir(), 'mac-startup-')))
  context.after(() => rm(home, { recursive: true, force: true }))
  await mkdir(join(home, 'Contents'))
  const path = join(home, 'squirrel.json')
  const archive = join(home, 'application.zip')
  const bytes = Buffer.from('verified archive fixture')
  await writeFile(archive, bytes)
  let requested = ''
  const native = Object.assign(new EventEmitter(), {
    setFeedURL: () => undefined,
    checkForUpdates: () => {
      requested = readFileSync(path, 'utf8')
      native.emit('update-downloaded')
    },
  })
  const installation = new SquirrelInstallation(
    native,
    path,
    () => undefined,
    undefined,
    async (handoff) => {
      const capture = {
        path: '/fixture/source.app',
        parent: { dev: 1, ino: 2, uid: 501 },
        item: { dev: 1, ino: 3, uid: 501 },
      }
      const prepared = capturePreparedDirectory(preparedFixturePath(home))
      return {
        source: capture,
        target: { ...capture, path: `${prepared.path}/target.app` },
        prepared,
        binding: handoff.binding,
      }
    }
  )
  await installation.prepare(
    { path: archive, size: bytes.length, sha512: createHash('sha512').update(bytes).digest('hex') },
    {
      version: '0.3.2',
      buildNumber: '202611030002',
      candidate: 'candidate',
      at: Date.now(),
      state: 'requested',
    },
    async () => () => undefined
  )
  const downloaded = readFileSync(path, 'utf8')
  native.emit('error', new Error('native preparation failed'))
  const failed = readFileSync(path, 'utf8')
  return { home, path, states: { requested, downloaded, failed } }
}

function harness(home: string, recordPath: string, channel: string, platform = 'darwin') {
  const actions: string[] = []
  const failures: string[] = []
  const config = {
    buildNumber: '202611030001',
    bundleId: 'fixture',
    channel,
    baseUrl: 'https://update.example.test',
    productId: 'fixture',
    releaseLane: 'distribution',
    expectedTeamId: 'A1B2C3D4E5',
  }
  let selectedHome = home
  const app = {
    isPackaged: true,
    getVersion: () => '0.3.1',
    getPath: () => home,
    on: () => undefined,
    exit: () => actions.push('exit'),
    quit: () => actions.push('quit'),
    whenReady: async () => undefined,
    setAsDefaultProtocolClient: () => true,
    isDefaultProtocolClient: () => true,
  }
  const exports = {} as Pick<
    typeof Updater,
    | 'macStartupAdmission'
    | 'completeMacStartupAdmission'
    | 'initialUpdateSnapshot'
    | 'prepareMacUpdate'
    | 'macHandoffCommitted'
    | 'recoverMacPreparation'
    | 'inspectMacPreparationHandoff'
    | 'previewUpdatesEnabled'
  >
  const updaterScope = {
    exports,
    Buffer,
    URL,
    UPDATE_PATH_PREFIX,
    parseDownloadInfo,
    orphanedReleaseIdentities: new WeakMap(),
    archType: () => 'darwin-arm64',
    getJson: async (
      _url: string,
      _log: (message: string) => void,
      _signal?: AbortSignal,
      _redirect?: 'follow' | 'error'
    ): Promise<unknown> => {
      throw new Error('No authenticated release in this fixture')
    },
    process: {
      platform,
      pid: process.pid,
      execPath: join(home, 'target.app/Contents/MacOS/App'),
      getuid: () => userInfo().uid,
    },
    MACOS_PLATFORM: 'darwin',
    app,
    readSquirrelHandoff,
    SquirrelPreparationChanged,
    SquirrelPreparationProbeRetry,
    SquirrelPreparationRequiresUser,
    SquirrelAuthorizationCancelled,
    SquirrelHandoffConflict,
    activeMacFailure: undefined,
    decodeSquirrelHandoff,
    captureRecord,
    sameRecord,
    sameSquirrelBinding,
    retainedMacCancellation: undefined,
    lastRecoveryObservations: new Map(),
    isDeepStrictEqual,
    logUpdateLine: (log: (line: string) => void, line: string) => log(line),
    TERMINAL_RECORD_LIMITS,
    realpathSync: (path: string) => path,
    squirrelHandoffPath: () => recordPath,
    desktopHome: () => selectedHome,
    resolveDesktopConfig: () => config,
    squirrelAdmission,
    squirrelLaunchSuperseded,
    settleSquirrelStartup,
    inspectCancelledSquirrelPreparation,
    inspectSquirrelStartup,
    inspectSquirrelIdle,
    inspectFinishedSquirrelRequest,
    bindSquirrelRequest,
    squirrelPublisherExited,
    squirrelCancelledAuthorization,
    macLaunchObserver: undefined as
      { abandonPreparation(configuration: string): boolean } | undefined,
    macInstallationWritability: (): boolean | 'read-only' => true,
    verifySquirrelReplacement: async () => undefined,
    systemCacheDir: () => home,
    resolve,
    dirname,
    join,
    squirrelJobLabel,
    basename,
    isNewerRelease,
    isPreviewUpdateChannel,
    squirrel: null as { committed: boolean } | null,
    readReadyState: () => null,
    decideUpdateRecovery,
    macPreparationBlock,
    rejections,
    unpublishedRejections: new rejections.UnpublishedRejections(),
    previewCandidateAllowed: () => true,
    readRecord,
    writeJson,
    REJECTED_STATE_LOCK: 'rejected.lock',
    rejectedUpdatePath: () => join(home, 'rejected.json'),
    MACOS_UPDATE_ZIP,
    readFileSync,
    existsSync,
    statSync,
    selectedReadyAlternate: () => false,
    readyStatePath: () => join(home, 'ready.json'),
    stagedInstallerPath: () => join(home, 'application.zip'),
    logUpdateEvent: () => undefined,
    desktopDirectoryMaintenance: (directory: string) => {
      assert.equal(directory, dirname(recordPath))
      return {
        consume: (name: string, bytes: Buffer, device: string, inode: string) => {
          assert.equal(name, basename(recordPath))
          const current = captureRecord(recordPath, TERMINAL_RECORD_LIMITS.handoff, [
            userInfo().uid,
          ])
          if (
            !bytes.equals(current.bytes) ||
            device !== current.snapshot.device ||
            inode !== current.snapshot.inode
          )
            throw new Error('Handoff record identity changed')
          actions.push('remove-handoff')
          rmSync(recordPath)
        },
        close: () => {},
      }
    },
  }
  runInNewContext(updaterCode, updaterScope)
  const scope = {
    updateStartupVerification: undefined as UpdateSnapshot['startupVerification'],
    exports: {} as { bootstrap: () => Promise<void>; health: (event: unknown) => Promise<boolean> },
    app,
    process: { platform, env: {} },
    attachedServeUrl: '',
    WINDOWS_PLATFORM: 'win32',
    updater: {
      ...exports,
      readAnnouncedKey: () => null,
      updateLaneUnsupported: () => false,
      archType: () => 'darwin-arm64',
      syncMacUpdateDiagnostics: async () => undefined,
      macStartupStatus: async () =>
        inspectSquirrelStartup(readSquirrelHandoff(recordPath)!, home, 'fixture', home),
      startMacDeferredCleanup: () => undefined,
    },
    updateSnapshot: null as UpdateSnapshot | null,
    resolveProductConfig: () => config,
    publishUpdateSnapshot: (next: UpdateSnapshot) => {
      scope.updateSnapshot = next
      return next
    },
    updateAnnouncedKey: null,
    macStartupDecision: undefined as
      Awaited<ReturnType<typeof Updater.macStartupAdmission>> | undefined,
    withAnnouncedKey: (snapshot: UpdateSnapshot) => snapshot,
    pushLog: () => undefined,
    applyMainLanguage: async () => undefined,
    loadRendererPreferences: () => ({ language: 'en' }),
    mainLocalization: () => ({ getFixedT: () => (key: string) => key }),
    reportStartupFailure: (_title?: string, error?: string) => {
      actions.push('failure-surface')
      failures.push(error ?? '')
    },
    pendingUpdateLaunch: null as ObservedUpdateLaunch | null,
    completeUpdateLaunch: undefined as (() => void) | undefined,
    startupAdmissionResolved: true,
    headless: false,
    recoverStartupAdmission: async () => {
      actions.push('recovery-surface')
    },
    toastNative: undefined,
    installApplicationMenu: () => undefined,
    SCHOLARSEED_PROTOCOL: 'fixture',
    NOTIFICATION_PROTOCOL: 'fixture-notification',
    logWindowLifecycle: () => undefined,
    processIntegrityLevel: () => 'standard',
    startHandoffInboxDrain: () => actions.push('inbox'),
    connectDevelopmentControl: async () => {
      actions.push('development-control')
    },
    workbenchObservation: () => ({ currentBackend: {}, isCurrent: () => true }),
    workbenchHealth: {
      confirm: async (
        _backend: unknown,
        isCurrent: () => boolean,
        complete: (current: () => boolean) => Promise<void>
      ) => {
        await complete(isCurrent)
        return true
      },
    },
    coordinationReclamation: { run: () => undefined },
    ensureFreshAuth: () => undefined,
    backgroundUpdateCheckDeferred: false,
    pendingProtocolUrl: null,
    uncertainRelease: () => false,
    startupFailureTitle: () => 'failure',
    resolveStartupAccountBase: () => 'https://account.test',
    applicationRenderer: () => '/renderer',
    applicationExecutable: () => '/fixture.app/Contents/MacOS/App',
    serveAssets: async () => ({ url: 'http://fixture' }),
    appQuitting: false,
    openStartupScreen: () => actions.push('startup-screen'),
    startPreparedBackend: () => {
      actions.push('backend')
      throw new Error('stop after bootstrap admission')
    },
  }
  runInNewContext(bootstrapCode + '\nexports.bootstrap = bootstrap;\n' + healthCode, scope)
  return {
    actions,
    failures,
    config,
    scope,
    updaterScope,
    selectHome: (value: string) => {
      selectedHome = value
    },
    admit: async (expected?: Parameters<typeof Updater.macStartupAdmission>[2]) => {
      scope.macStartupDecision = await exports.macStartupAdmission(home, () => undefined, expected)
      return scope.macStartupDecision
    },
    snapshot: () => runInNewContext('currentUpdateSnapshot()', scope) as UpdateSnapshot,
    entry: async () => {
      await runInNewContext(readyCode, scope)
    },
    health: () => scope.exports.health({}),
    bootstrap: async () => {
      try {
        await scope.exports.bootstrap()
      } catch (error) {
        if ((error as Error).message !== 'stop after bootstrap admission') throw error
      }
    },
  }
}

async function restoredRecord(home: string, bytes: string) {
  const handoff = JSON.parse(bytes) as SquirrelHandoff
  const cache = join(home, 'fixture.ShipIt')
  const source = join(cache, 'update.fixture', 'source.app')
  const target = join(home, 'target.app')
  const executable = join(
    target,
    'Contents',
    'Frameworks',
    'Squirrel.framework',
    'Resources',
    'ShipIt'
  )
  await mkdir(source, { recursive: true, mode: 0o700 })
  await mkdir(dirname(executable), { recursive: true })
  await writeFile(executable, 'native probe path')
  const capture = (path: string) => {
    const identity = (value: string) => {
      const info = lstatSync(value)
      return { dev: info.dev, ino: info.ino, uid: info.uid }
    }
    return { path, parent: identity(dirname(path)), item: identity(path) }
  }
  const nativeRequest = {
    source: capture(source),
    target: capture(target),
    binding: handoff.binding,
  }
  const state = join(cache, 'ShipItState.plist')
  await writeFile(
    state,
    JSON.stringify({
      bundleIdentifier: 'fixture',
      binding: handoff.binding,
      targetBundleURL: pathToFileURL(target).href,
      updateBundleURL: pathToFileURL(source).href,
      installationAuthorized: true,
      launchAfterInstallation: true,
      useUpdateBundleName: true,
    })
  )
  const acknowledgement = join(dirname(source), '.scholarseed-prepare.plist')
  await writeFile(
    acknowledgement,
    JSON.stringify({
      schema: 1,
      ready: false,
      code: 9,
      ...nativeRequest,
    }),
    { mode: 0o600 }
  )
  return {
    handoff: { ...handoff, state: 'installing' as const, nativeRequest },
    acknowledgement,
    state,
  }
}

for (const [code, block, fallback] of [
  ['ERR_TERMINAL_OTHER_REQUEST', 'repair-required', 'preparation_repair_required'],
  ['ERR_TERMINAL_MISSING_PUBLICATION', 'repair-required', 'preparation_repair_required'],
  ['ERR_TERMINAL_OPEN', null, 'activation_recovery_required'],
  ['native-helper-running', 'pending', 'activation_pending'],
  ['native-helper-status-unconfirmed', null, 'activation_recovery_required'],
] as const) {
  test(
    `a reopened failed preparation preserves the native refusal: ${code}`,
    { skip: MACOS_CONTEXT_FIXTURE_SKIP },
    async (context) => {
      const { home, path, states } = await records(context)
      const { handoff, state, acknowledgement } = await restoredRecord(home, states.failed)
      const request = JSON.parse(readFileSync(state, 'utf8'))
      writeFileSync(
        state,
        JSON.stringify({
          ...request,
          installationAuthorized: false,
          launchAfterInstallation: false,
        })
      )
      const publisher = spawn('/usr/bin/true')
      await once(publisher, 'exit')
      const failed = JSON.stringify({ ...handoff, state: 'failed', sourcePid: publisher.pid })
      writeFileSync(path, failed)
      const receipt = readFileSync(acknowledgement)
      const { updaterScope } = harness(home, path, 'release')
      let closed = 0
      const helper = code.startsWith('native-helper-')
      if (helper) {
        updaterScope.inspectFinishedSquirrelRequest = async (...args) => {
          args[6]?.(code)
          return null
        }
      }
      Object.assign(updaterScope, {
        abandonedSquirrelRequest,
        repairNativePaths,
        macLaunchObserver: {
          open: () => ({
            observe: () => {
              throw Object.assign(new Error('native refusal'), { code })
            },
            close: () => closed++,
          }),
        },
      })
      for (const mode of ['prepare', 'observe'] as const) {
        const owner = await updaterScope.exports.inspectMacPreparationHandoff(() => {}, mode)
        assert.deepEqual(decideUpdateRecovery({ owner, successorEligibility: 'unrejected' }), {
          action: 'hold',
          errorFallback: fallback,
        })
        assert.equal(readFileSync(path, 'utf8'), failed)
        assert.deepEqual(readFileSync(acknowledgement), receipt)
      }
      if (code === 'ERR_TERMINAL_OTHER_REQUEST') {
        const inspection = context.mock.method(
          updaterScope,
          'inspectSquirrelStartup',
          async (...args: Parameters<typeof inspectSquirrelStartup>) => {
            if (args[4]) {
              writeFileSync(path + '.replacement', failed)
              renameSync(path + '.replacement', path)
            }
            return inspectSquirrelStartup(...args)
          }
        )
        assert.equal(
          await updaterScope.exports.inspectMacPreparationHandoff(() => {}, 'observe'),
          null
        )
        inspection.mock.restore()
      }
      const live = JSON.stringify({ ...handoff, state: 'failed', sourcePid: process.pid })
      writeFileSync(path, live)
      const installation = { committed: true, failedPreparation: true }
      Object.assign(updaterScope, {
        squirrel: installation,
        SQUIRREL_HANDOFF_LOCK: 'fixture',
        desktopDirectoryWriter: () => ({
          withRecordLock: (_lock: string, operation: () => void) => operation(),
          close() {},
        }),
      })
      assert.equal(await updaterScope.exports.recoverMacPreparation(() => {}), block)
      assert.equal(updaterScope.squirrel, installation)
      assert.equal(readFileSync(path, 'utf8'), live)
      assert.equal(closed, helper ? 0 : code === 'ERR_TERMINAL_OTHER_REQUEST' ? 4 : 3)
    }
  )
}

for (const [remounted, delayed] of [
  [false, false],
  [false, true],
  [true, false],
]) {
  test(
    `an interrupted install claim recovers a missing private copy, remounted=${remounted}, delayed=${delayed}`,
    { skip: MACOS_CONTEXT_FIXTURE_SKIP },
    async (context) => {
      const { home, path, states } = await records(context)
      const { handoff, state, acknowledgement } = await restoredRecord(home, states.downloaded)
      const { source, target } = handoff.nativeRequest
      const contents = join(source.path, 'Contents')
      mkdirSync(join(contents, 'Resources'), { recursive: true })
      writeFileSync(
        join(contents, 'Resources', 'product.json'),
        JSON.stringify({ build_number: handoff.buildNumber })
      )
      writeFileSync(
        join(contents, 'Info.plist'),
        JSON.stringify({ CFBundleShortVersionString: handoff.version })
      )
      const candidate = join(home, 'private', 'Candidate.app')
      mkdirSync(join(candidate, 'Contents'), { recursive: true })
      const nativeRequest = {
        ...handoff.nativeRequest,
        prepared: capturePreparedDirectory(candidate),
      }
      rmSync(remounted ? dirname(candidate) : candidate, { recursive: true })
      if (remounted) {
        for (const capture of [nativeRequest.source, nativeRequest.target]) {
          capture.parent.dev++
          capture.item.dev++
        }
      }
      const publisher = spawn('/usr/bin/true')
      await once(publisher, 'exit')
      const claim = JSON.stringify({ ...handoff, nativeRequest, sourcePid: publisher.pid })
      writeFileSync(path, claim)
      rmSync(acknowledgement)
      const granted = readFileSync(state)
      const ungranted = JSON.stringify({
        ...JSON.parse(granted.toString()),
        installationAuthorized: false,
        launchAfterInstallation: false,
      })
      let cancellations = 0
      let qualified = false
      let allowQualification = true
      let delayCancellationInspection = delayed
      const startup = harness(home, path, 'release')
      const services = {
        inspectFinishedSquirrelRequest: (
          ...args: Parameters<typeof inspectFinishedSquirrelRequest>
        ) => {
          if (args[4] === 'cancellation' && delayCancellationInspection) {
            delayCancellationInspection = false
            return Promise.resolve(null)
          }
          return inspectFinishedSquirrelRequest(...args)
        },
        repairNativePaths,
        abandonedSquirrelRequest,
        squirrelNativeRequestAbsent,
        squirrelRecordWriter,
        SQUIRREL_HANDOFF_LOCK: 'fixture',
        desktopDirectoryWriter: () => ({
          withRecordLock: (_name: string, run: () => void) => run(),
          close: () => {},
        }),
        macLaunchObserver: {
          abandonPreparation: (configuration: string) => {
            const options = JSON.parse(configuration)
            assert.deepEqual(options.binding, handoff.binding)
            assert.equal(options.publisher, publisher.pid)
            if (!options.allowMissingCandidate || readFileSync(state, 'utf8') !== ungranted)
              return false
            cancellations++
            const receipt = JSON.stringify({
              schema: 2,
              binding: handoff.binding,
              source: capturePreparedDirectory(source.path),
              target: capturePreparedDirectory(target.path),
              ready: false,
              code: osConstants.errno.ECANCELED,
            })
            if (existsSync(acknowledgement))
              return readFileSync(acknowledgement, 'utf8') === receipt
            writeFileSync(acknowledgement, receipt, { mode: 0o600 })
            return true
          },
          open: () => {
            if (!allowQualification || !cancellations)
              throw new Error('Native qualification unavailable')
            qualified = true
            return {
              observe: () =>
                JSON.stringify({
                  proof: {
                    kind: 'terminal-failure-observation',
                    bundleIdentifier: 'fixture',
                    state: {
                      sha256: createHash('sha256').update(readFileSync(state)).digest('hex'),
                    },
                  },
                }),
              close: () => {
                qualified = false
              },
            }
          },
        },
      }
      Object.assign(startup.updaterScope, services)
      assert.equal((await startup.admit()).admission, 'exit')
      assert.equal(cancellations, 0)
      assert.equal(existsSync(acknowledgement), false)
      writeFileSync(state, ungranted)
      writeFileSync(
        path,
        JSON.stringify({ ...handoff, nativeRequest: undefined, sourcePid: publisher.pid })
      )
      assert.equal((await startup.admit()).admission, 'exit')
      assert.equal(cancellations, 0)
      writeFileSync(path, claim)
      const decision = await startup.admit()
      assert.equal(decision.admission, 'failed', String(decision.cause ?? ''))
      assert.equal(delayCancellationInspection, false)
      assert.equal(!!decision.reboundPreparation, remounted)
      assert.equal(cancellations, 1)
      const observation = await startup.updaterScope.exports.inspectMacPreparationHandoff(
        () => {},
        'observe'
      )
      assert.ok(observation && typeof observation === 'object')
      allowQualification = false
      assert.equal(
        observation.publish(() => assert.fail('unqualified replacement')),
        false
      )
      allowQualification = true
      assert.equal(
        observation.publish(() => assert.equal(qualified, true)),
        true
      )
      assert.equal(qualified, false)
      assert.equal(cancellations, 1)
      if (remounted) {
        const reopened = harness(home, path, 'release')
        Object.assign(reopened.updaterScope, services)
        assert.equal(reopened.updaterScope.retainedMacCancellation, undefined)
        allowQualification = false
        assert.equal((await reopened.admit()).admission, 'exit')
        assert.equal(reopened.updaterScope.retainedMacCancellation, undefined)
        allowQualification = true
        const replay = await reopened.admit()
        assert.equal(replay.admission, 'failed')
        assert.ok(replay.reboundPreparation)
      }
      assert.equal(readFileSync(path, 'utf8'), claim)
    }
  )
}

for (const next of [
  'same',
  'newer',
  'low-disk-space',
  'after-preparation-failure',
  'without-cached-acknowledgement',
  'before-native-grant',
  'abandoned-before-native-grant',
  'abandoned-downloaded',
  'abandoned-after-device-change',
  'late-native-failure',
] as const) {
  test(
    `a restored source can prepare a candidate with ${next} recovery`,
    {
      skip: MACOS_CONTEXT_FIXTURE_SKIP,
    },
    async (context) => {
      const source = await sourceRecovery(context)
      const { fixture } = source
      let startup = source.startup
      const restored = await restoredRecord(fixture.home, fixture.states.downloaded)
      const deviceChanged = next === 'abandoned-after-device-change'
      const abandonedDownload = next === 'abandoned-downloaded' || deviceChanged
      const abandonment = next === 'abandoned-before-native-grant' || abandonedDownload
      const failedPreparation =
        next === 'after-preparation-failure' ||
        next === 'without-cached-acknowledgement' ||
        abandonedDownload ||
        next === 'late-native-failure'
      if (
        failedPreparation ||
        next === 'before-native-grant' ||
        next === 'abandoned-before-native-grant'
      ) {
        const publisher = spawn('/usr/bin/true')
        await once(publisher, 'exit')
        if (failedPreparation) {
          startup.scope.pendingUpdateLaunch = null
          startup.scope.completeUpdateLaunch = undefined
        }
        const request = JSON.parse(readFileSync(restored.state, 'utf8'))
        writeFileSync(
          restored.state,
          JSON.stringify({
            ...request,
            installationAuthorized: false,
            launchAfterInstallation: false,
          })
        )
        writeFileSync(
          fixture.path,
          JSON.stringify({
            ...restored.handoff,
            state: failedPreparation ? 'downloaded' : 'installing',
            sourcePid: publisher.pid,
          })
        )
        if (deviceChanged) {
          const { nativeRequest } = restored.handoff
          const oldCapture = (capture: typeof nativeRequest.source) => ({
            ...capture,
            parent: { ...capture.parent, dev: capture.parent.dev + 2 },
            item: { ...capture.item, dev: capture.item.dev + 2 },
          })
          writeFileSync(
            fixture.path,
            JSON.stringify({
              ...readSquirrelHandoff(fixture.path),
              nativeRequest: {
                ...nativeRequest,
                source: oldCapture(nativeRequest.source),
                target: oldCapture(nativeRequest.target),
              },
            })
          )
          const contents = join(nativeRequest.source.path, 'Contents')
          mkdirSync(join(contents, 'Resources'), { recursive: true })
          writeFileSync(
            join(contents, 'Resources', 'product.json'),
            JSON.stringify({ build_number: restored.handoff.buildNumber })
          )
          writeFileSync(
            join(contents, 'Info.plist'),
            JSON.stringify({ CFBundleShortVersionString: restored.handoff.version })
          )
        }
      } else {
        writeFileSync(fixture.path, JSON.stringify(restored.handoff))
      }
      let decision = await startup.admit(startup.scope.pendingUpdateLaunch?.context)
      assert.equal(decision.admission, 'failed')
      await startup.bootstrap()
      assert.equal(await startup.health(), true)
      assert.equal(
        readSquirrelHandoff(fixture.path)?.state,
        failedPreparation ? 'downloaded' : 'installing'
      )

      const original = readFileSync(fixture.path)
      const request = readFileSync(restored.state)
      const ack = readFileSync(restored.acknowledgement)
      const cancelledAck = Buffer.from(
        JSON.stringify({ ...JSON.parse(ack.toString()), code: osConstants.errno.ECANCELED })
      )
      const archivePath = join(fixture.home, 'application.zip')
      const bytes = readFileSync(archivePath)
      const archive = {
        path: archivePath,
        size: bytes.length,
        sha512: createHash('sha512').update(bytes).digest('hex'),
      }
      let requiredSpace = BigInt(archive.size)
      const meta = {
        id: next === 'same' ? restored.handoff.candidate : 'newer-candidate',
        version: next === 'same' ? restored.handoff.version : '0.3.3',
        build_number: next === 'same' ? restored.handoff.buildNumber : '202611030003',
        file_size: archive.size,
        sha512: archive.sha512,
      }
      let checks = 0
      let installs = 0
      let beforeWrite: (() => void) | undefined
      let published = false
      let abandoned = 0
      let rebound = 0
      let legacyCopyIntact = false
      let allowAbandonment = false
      let allowQualification = true
      let qualified = false
      let interrupted: SquirrelHandoff | undefined
      let interrupt = false
      const diagnostics: string[] = []
      const autoUpdater = Object.assign(new EventEmitter(), {
        setFeedURL: () => undefined,
        checkForUpdates: () => {
          assert.equal(qualified, false)
          checks++
          if (interrupt) {
            interrupted = readSquirrelHandoff(fixture.path)!
            autoUpdater.emit('error', new Error('interrupted before native request publication'))
            return
          }
          autoUpdater.emit('update-downloaded')
        },
      })
      const services = {
        InstallationProgress,
        ActivationCandidateChanged,
        retryUpdate,
        SquirrelInstallation,
        SquirrelSourceVerificationRetry,
        MACOS_UPDATE_ZIP,
        squirrelRecordWriter,
        abandonedSquirrelRequest,
        validSquirrelBinding,
        squirrelNativeRequestAbsent,
        repairNativePaths,
        macLaunchObserver: {
          supportsInstallAdmission: () => true,
          commitPrimary(binding: string, admit: () => void) {
            const selected = readSquirrelHandoff(fixture.path)!
            assert.equal(selected.state, 'downloaded')
            assert.deepEqual(JSON.parse(binding), selected.binding)
            admit()
            assert.equal(readSquirrelHandoff(fixture.path)?.state, 'installing')
            installs++
          },
          abandonPreparation: (configuration: string) => {
            if (!allowAbandonment) return false
            assert.equal(abandonment, true)
            const request = JSON.parse(configuration)
            assert.equal(request.mode, 'abandon')
            assert.equal(request.publisher, readSquirrelHandoff(fixture.path)?.sourcePid)
            assert.deepEqual(request.binding, restored.handoff.binding)
            const legacyDownload =
              abandonedDownload && !readSquirrelHandoff(fixture.path)?.nativeRequest
            if (legacyDownload) {
              assert.equal(request.allowMissingCandidate, undefined)
              if (!legacyCopyIntact) return false
            } else {
              assert.equal(request.allowMissingCandidate, true)
            }
            abandoned++
            published = true
            writeFileSync(restored.acknowledgement, cancelledAck, { mode: 0o600 })
            return true
          },
          open: (configuration: string) => {
            const config = JSON.parse(configuration)
            assert.equal(config.mode, 'retry')
            assert.deepEqual(config.binding, restored.handoff.binding)
            if (!published || !allowQualification)
              throw new Error('Native terminal publication missing')
            assert.equal(qualified, false)
            qualified = true
            return {
              observe: () =>
                JSON.stringify({
                  proof: {
                    kind: 'terminal-failure-observation',
                    bundleIdentifier: startup.config.bundleId,
                    state: { sha256: createHash('sha256').update(request).digest('hex') },
                  },
                }),
              close: () => {
                assert.equal(qualified, true)
                qualified = false
              },
            }
          },
        },
        discardOnTerminalSquirrelFailure,
        macLaunchCleanup: undefined,
        autoUpdater,
        SQUIRREL_HANDOFF_LOCK: 'fixture',
        macPrepared: { receipt: { matches: () => true, revalidate: async () => archive } },
        readReadyState: () => ({ archive, meta }),
        preparedApplicationDirectory: () => fixture.home,
        updateCandidateEligible: () => true,
        macArchiveReady: () => true,
        macPreparationReady: squirrelReady,
        macRestartReadiness: () => (squirrelReady() ? 'ready' : 'invalid'),
        macHandoffReady: squirrelReady,
        bindSquirrelRequest: async (
          cache: string,
          bundle: string,
          application: string,
          entry: SquirrelHandoff
        ) => {
          if (deviceChanged && entry.state === 'downloaded') {
            rebound++
            return bindSquirrelRequest(cache, bundle, application, entry)
          }
          return {
            ...restored.handoff.nativeRequest,
            binding: entry.binding,
            prepared: capturePreparedDirectory(preparedFixturePath(fixture.home)),
          }
        },
        desktopDirectoryWriter: () => ({
          withRecordLock: (_name: string, operation: () => void) => {
            beforeWrite?.()
            operation()
          },
          replace: (name: string, value: Buffer) => {
            if (
              decodeSquirrelHandoff(value).state === 'requested' &&
              !(next === 'abandoned-downloaded' && checks === 0)
            )
              assert.equal(qualified, true)
            writeFileSync(join(fixture.home, name), value)
          },
          close: () => undefined,
        }),
        authorizeActivation: async () => () => undefined,
        assertSquirrelInstallSpace: () => undefined,
        assertSquirrelPreparationSpace: () => assertUpdateSpace(fixture.home, requiredSpace),
        logTiming: () => undefined,
        persistUpdateLog: (message: string) => diagnostics.push(message),
        updateLog: undefined,
        PreparedArtifactChangedError: class extends Error {},
        UpdateVerifyError: class extends Error {},
        UpdateArchiveLimitError: class extends Error {},
      }
      let scope = Object.assign(startup.updaterScope, services)
      function squirrelReady(): boolean {
        return (startup.updaterScope.squirrel as SquirrelInstallation | null)?.ready ?? false
      }
      const prepare = () => {
        writeJson(join(fixture.home, 'ready.json'), { archive, meta, path: archivePath })
        return scope.exports.prepareMacUpdate(
          meta.id,
          () => {},
          () => {},
          new AbortController().signal,
          decision,
          true
        )
      }
      rmSync(restored.acknowledgement)
      assert.match((await prepare()).error ?? '', /Squirrel handoff already exists/)
      assert.deepEqual(readFileSync(fixture.path), original)
      assert.equal(checks, 0)

      const wrongAck = JSON.parse(ack.toString())
      wrongAck.binding.requestId = 'c'.repeat(64)
      writeFileSync(restored.acknowledgement, JSON.stringify(wrongAck), { mode: 0o600 })
      assert.match((await prepare()).error ?? '', /Squirrel handoff already exists/)
      assert.deepEqual(readFileSync(fixture.path), original)
      writeFileSync(restored.acknowledgement, ack, { mode: 0o600 })
      assert.match((await prepare()).error ?? '', /Squirrel handoff already exists/)
      assert.deepEqual(readFileSync(fixture.path), original)
      published = true

      beforeWrite = () => {
        beforeWrite = undefined
        const replacement = restored.acknowledgement + '.replacement'
        writeFileSync(replacement, ack, { mode: 0o600 })
        renameSync(replacement, restored.acknowledgement)
      }
      assert.match((await prepare()).error ?? '', /Squirrel handoff already exists/)
      assert.deepEqual(readFileSync(fixture.path), original)
      if (next === 'newer') {
        const replacement = fixture.path + '.replacement'
        writeFileSync(replacement, original, { mode: 0o600 })
        const inode = lstatSync(replacement).ino
        beforeWrite = () => {
          beforeWrite = undefined
          renameSync(replacement, fixture.path)
        }
        assert.match((await prepare()).error ?? '', /Squirrel handoff already exists/)
        assert.equal(lstatSync(fixture.path).ino, inode)
        assert.deepEqual(readFileSync(fixture.path), original)
        assert.equal(checks, 0)
        decision = await startup.admit()
      }
      if (abandonment) {
        rmSync(restored.acknowledgement)
        published = false
        allowAbandonment = true
        if (deviceChanged) {
          const inspect = (mode: 'observe' | 'prepare') =>
            scope.exports.inspectMacPreparationHandoff(() => {}, mode)
          assert.equal(await inspect('observe'), null)
          assert.equal(abandoned, 0)
          const handoff = await inspect('prepare')
          assert.ok(handoff && typeof handoff === 'object' && handoff.startup)
          decision = handoff.startup
          allowQualification = false
          assert.equal(
            handoff.publish(() => assert.fail('unqualified staging')),
            false
          )
          assert.equal(await inspect('observe'), null)
          allowQualification = true
          const observed = await inspect('observe')
          assert.ok(observed && typeof observed === 'object')
          assert.equal(
            observed.publish(() => assert.equal(qualified, true)),
            true
          )
          assert.equal(qualified, false)
        } else {
          decision = await startup.admit()
        }
        assert.equal(decision.admission, 'failed', String(decision.cause ?? ''))
        assert.equal(abandoned, 1)
        assert.equal(decision.preparationFinished, abandonedDownload)
        assert.equal(rebound, deviceChanged ? 1 : 0)
        assert.deepEqual(readFileSync(fixture.path), original)
      }
      if (deviceChanged) {
        await context.test(
          'only a preparation attempt can refresh an unqualified cancellation',
          async () => {
            const inspect = (mode: 'observe' | 'prepare') =>
              scope.exports.inspectMacPreparationHandoff(() => {}, mode)
            const before = abandoned
            allowQualification = false
            assert.equal(await inspect('observe'), null)
            assert.equal(abandoned, before)
            assert.equal(await inspect('prepare'), null)
            assert.equal(abandoned, before + 1)
            allowQualification = true
            const fresh = await inspect('prepare')
            assert.ok(fresh && typeof fresh === 'object' && fresh.startup?.preparationFinished)
            decision = fresh.startup

            const beforeRemoval = abandoned
            const parked = fixture.path + '.parked'
            renameSync(fixture.path, parked)
            try {
              assert.ok(await inspect('observe'))
              assert.equal(scope.retainedMacCancellation, undefined)
            } finally {
              renameSync(parked, fixture.path)
            }
            assert.equal(await inspect('observe'), null)
            assert.equal(abandoned, beforeRemoval)
            const unavailable = context.mock.method(scope, 'bindSquirrelRequest', async () => {
              throw new Error('EIO reading cancellation state')
            })
            try {
              const messages: string[] = []
              assert.equal(
                await scope.exports.inspectMacPreparationHandoff(
                  (line) => messages.push(line),
                  'prepare'
                ),
                null
              )
              assert.match(
                messages.join(''),
                /after cancellation: .*EIO reading cancellation state/
              )
              assert.deepEqual(readFileSync(fixture.path), original)
            } finally {
              unavailable.mock.restore()
            }
            const restored = await inspect('prepare')
            assert.ok(
              restored && typeof restored === 'object' && restored.startup?.preparationFinished
            )
            decision = restored.startup
          }
        )
      }
      if (next === 'abandoned-downloaded') {
        const rejected = {
          id: restored.handoff.candidate,
          version: restored.handoff.version,
          build_number: restored.handoff.buildNumber,
          artifact_kind: MACOS_UPDATE_ZIP,
          file_size: archive.size,
          sha512: archive.sha512,
        }
        writeJson(join(fixture.home, 'ready.json'), {
          meta: rejected,
          path: archivePath,
          archive,
          at: Date.now(),
        })
        const rejectionPath = join(fixture.home, 'rejected.json')
        writeJson(rejectionPath, [
          { id: rejected.id, sha512: rejected.sha512, revision: 'install-conflict' },
        ])
        // Reopen the persisted handoff in a fresh Desktop main process context.
        startup = harness(fixture.home, fixture.path, 'release')
        scope = Object.assign(startup.updaterScope, services)
        decision = await startup.admit()
        assert.equal(decision.preparationFinished, true)
        const snapshot = startup.snapshot()
        assert.equal(snapshot.phase, 'failed')
        assert.equal(snapshot.errorFallback, 'activation_candidate_changed', snapshot.error)
        assert.equal(rejections.load(rejectionPath, readRecord).imported, undefined)
        assert.equal(snapshot.candidate, undefined)
        assert.equal(abandoned, 1)
        assert.deepEqual(readFileSync(fixture.path), original)
      }
      if (deviceChanged) {
        allowQualification = false
        const before = rebound
        assert.match((await prepare()).error ?? '', /Squirrel handoff already exists/)
        assert.equal(checks, 0)
        assert.equal(rebound, before)
        assert.deepEqual(readFileSync(fixture.path), original)
        allowQualification = true

        await context.test(
          'a legacy downloaded handoff can only cancel an intact native preparation',
          async () => {
            const legacy = decodeSquirrelHandoff(original)
            delete legacy.nativeRequest
            const bytes = Buffer.from(JSON.stringify(legacy))
            writeFileSync(fixture.path, bytes)
            const before = abandoned
            const result = await startup.admit()
            assert.equal(abandoned, before)
            assert.equal(result.preparationFinished, false)
            assert.deepEqual(readFileSync(fixture.path), bytes)
            legacyCopyIntact = true
            try {
              const retry = await scope.exports.inspectMacPreparationHandoff(() => {}, 'prepare')
              assert.ok(retry && typeof retry === 'object' && retry.startup?.preparationFinished)
              assert.equal(abandoned, before + 1)
              assert.equal(
                retry.publish(() => assert.equal(qualified, true)),
                true
              )
              assert.deepEqual(readFileSync(fixture.path), bytes)
            } finally {
              legacyCopyIntact = false
            }
          }
        )
        for (const side of ['source', 'target'] as const) {
          for (const entry of ['parent', 'item'] as const) {
            for (const field of ['ino', 'uid'] as const) {
              await context.test(
                `a changed ${side} ${entry} ${field} refuses rebinding`,
                async () => {
                  const stale = decodeSquirrelHandoff(original)
                  stale.nativeRequest![side][entry][field]++
                  const bytes = Buffer.from(JSON.stringify(stale))
                  writeFileSync(fixture.path, bytes)
                  const result = await startup.admit()
                  assert.equal(result.preparationFinished, false)
                  assert.equal(result.reboundPreparation, undefined)
                  assert.deepEqual(readFileSync(fixture.path), bytes)
                }
              )
            }
          }
        }
        writeFileSync(fixture.path, original)
        decision = await startup.admit()
      }
      if (next === 'newer' || abandonedDownload) {
        interrupt = true
        assert.equal((await prepare()).ok, false)
        assert.ok(interrupted)
        if (deviceChanged) assert.equal(scope.retainedMacCancellation, undefined)
        assert.deepEqual(interrupted.previousFailure, restored.handoff.nativeRequest)
        writeFileSync(fixture.path, JSON.stringify(interrupted))
        scope.squirrel = null
        decision = await startup.admit()
        assert.match((await prepare()).error ?? '', /Squirrel handoff already exists/)
        assert.equal(checks, 1)
        assert.deepEqual(readSquirrelHandoff(fixture.path), interrupted)
        const publisher = spawn('/usr/bin/true')
        await once(publisher, 'exit')
        assert.ok(publisher.pid)
        // Restore the bytes that would survive a process exit before Squirrel
        // can publish the new native request or report a handled error.
        writeFileSync(fixture.path, JSON.stringify({ ...interrupted, sourcePid: publisher.pid }))
        decision = await startup.admit()
        assert.equal(decision.admission, 'failed')
        interrupt = false
      }
      if (next === 'late-native-failure') {
        const live = {
          ...decodeSquirrelHandoff(original),
          state: 'failed' as const,
          sourcePid: process.pid,
        }
        writeFileSync(fixture.path, JSON.stringify(live))
        const release = {
          committed: true,
          failedPreparation: true,
          releaseFailedPreparation: (handoff: SquirrelHandoff) => {
            assert.deepEqual(JSON.parse(JSON.stringify(handoff)), live)
            return true
          },
        }
        scope.squirrel = release
        published = false
        assert.equal(await scope.exports.recoverMacPreparation(() => {}), null)
        assert.equal(scope.squirrel, release)
        published = true
        const recovered = await scope.exports.recoverMacPreparation(() => {})
        assert.ok(recovered && typeof recovered === 'object')
        assert.equal(scope.squirrel, null)
        decision = recovered
      }
      if (next === 'without-cached-acknowledgement') {
        rmSync(restored.acknowledgement)
        writeFileSync(
          fixture.path,
          JSON.stringify({ ...decodeSquirrelHandoff(original), state: 'installing' })
        )
        decision = await startup.admit()
        assert.equal(decision.admission, 'failed')
      }
      if (next === 'low-disk-space') {
        const { blocks, bsize } = statfsSync(fixture.home, { bigint: true })
        requiredSpace = blocks * bsize + 1n
        const failed = await prepare()
        assert.equal(failed.ok, false)
        assert.equal(failed.errorFallback, 'storage_exhausted')
        assert.equal(checks, 0)
        assert.deepEqual(readFileSync(archivePath), bytes)
        requiredSpace = BigInt(archive.size)
      }
      const result = await prepare()
      assert.equal(result.ok, true, diagnostics.join(''))
      assert.equal(checks, next === 'newer' || abandonedDownload ? 2 : 1)
      const prepared = readSquirrelHandoff(fixture.path)
      assert.equal(prepared?.state, 'downloaded')
      assert.equal(prepared?.candidate, meta.id)
      assert.equal(prepared?.buildNumber, meta.build_number)
      assert.notEqual(prepared?.binding?.requestId, restored.handoff.binding?.requestId)
      assert.equal(prepared?.previousFailure, undefined)
      if (next === 'abandoned-downloaded') {
        await context.test(
          'repeated preparations after restart reuse the recovered request',
          async () => {
            const ready = readFileSync(fixture.path)
            const nativeChecks = checks
            for (let attempt = 0; attempt < 3; attempt++) {
              assert.equal((await prepare()).ok, true)
              assert.deepEqual(readFileSync(fixture.path), ready)
            }
            assert.equal(checks, nativeChecks)
            assert.equal(abandoned, 1)
            assert.equal(installs, 0)
            assert.deepEqual(readFileSync(restored.acknowledgement), cancelledAck)
            assert.deepEqual(readFileSync(archivePath), bytes)
          }
        )
      }
      const installation = scope.squirrel as SquirrelInstallation | null
      assert.ok(installation)
      installation.quitAndInstall(() => {})
      assert.equal(installs, 1)
      assert.equal(startup.actions.at(-1), 'quit')
      assert.equal(readSquirrelHandoff(fixture.path)?.state, 'installing')
      assert.deepEqual(readFileSync(restored.state), request)
      if (next === 'without-cached-acknowledgement') {
        assert.equal(existsSync(restored.acknowledgement), false)
      } else {
        assert.deepEqual(readFileSync(restored.acknowledgement), abandonment ? cancelledAck : ack)
      }
    }
  )
}

function launchNative(): DomainNative {
  const pathOf = (pin: unknown) => (pin as { path: string }).path
  const identity = (path: string) => {
    const info = lstatSync(path)
    return `posix:${info.dev.toString(16).padStart(16, '0')}:${info.ino.toString(16).padStart(16, '0')}`
  }
  return {
    pin: (path, create) => {
      if (!existsSync(path)) {
        if (!create)
          throw Object.assign(new Error('missing fixture directory'), { code: 'ERR_LEASE_MISSING' })
        mkdirSync(path)
      }
      return { path }
    },
    lineage: (pin) => [identity(pathOf(pin))],
    persistentIdentity: (pin) => {
      const info = lstatSync(pathOf(pin))
      return `darwin:${'1'.repeat(32)}:${info.ino.toString(16).padStart(16, '0')}:${Math.floor(info.birthtimeMs).toString(16).padStart(16, '0')}:00000000`
    },
    createAt: (pin, name, bytes) => writeFileSync(join(pathOf(pin), name), bytes),
    replaceAt: (pin, name, bytes) => writeFileSync(join(pathOf(pin), name), bytes),
    consumeAt: (pin, name, bytes, device, inode) => {
      const path = join(pathOf(pin), name)
      const info = lstatSync(path, { bigint: true })
      assert.equal(String(info.dev), device)
      assert.equal(String(info.ino), inode)
      assert.deepEqual(readFileSync(path), bytes)
      rmSync(path)
    },
    createChild: (pin, name) => {
      const path = join(pathOf(pin), name)
      mkdirSync(path)
      return identity(path)
    },
    acquireAt: (pin, name) => ({ pin, name }),
    readAt: (pin, name, limit) => {
      const path = join(pathOf(pin), name)
      if (!existsSync(path)) return null
      const bytes = readFileSync(path)
      if (bytes.length > limit) throw new Error('fixture record exceeds limit')
      return bytes
    },
    listAt: (pin) =>
      Object.fromEntries(
        readdirSync(pathOf(pin)).map((name) => [name, readFileSync(join(pathOf(pin), name))])
      ),
    release: () => undefined,
  }
}

test(
  'a running workbench qualifies the on-disk handoff before staging a candidate',
  { skip: MACOS_CONTEXT_FIXTURE_SKIP },
  async (context) => {
    const fixture = await records(context)
    const { updaterScope } = harness(fixture.home, fixture.path, 'release')
    Object.assign(updaterScope, {
      abandonedSquirrelRequest,
      squirrelNativeRequestAbsent,
      validSquirrelBinding,
      inspectSquirrelIdle: async () => true,
      mutateMacRecord: () => (operation: () => void) => operation(),
      desktopDirectoryWriter: () => ({
        withRecordLock: (_: string, operation: () => void) => operation(),
        close: () => undefined,
      }),
      SQUIRREL_HANDOFF_LOCK: 'fixture-lock',
    })
    const inspect = () => updaterScope.exports.inspectMacPreparationHandoff(() => {}, 'prepare')
    const active = JSON.parse(fixture.states.requested)
    writeFileSync(fixture.path, JSON.stringify({ ...active, sourcePid: process.pid }))
    assert.equal(await inspect(), null)
    assert.equal(readSquirrelHandoff(fixture.path)?.sourcePid, process.pid)

    const publisher = spawn(process.execPath, ['-e', ''])
    await once(publisher, 'exit')
    writeFileSync(fixture.path, JSON.stringify({ ...active, sourcePid: publisher.pid }))
    assert.equal(
      await updaterScope.exports.inspectMacPreparationHandoff(() => {}, 'preserve'),
      null
    )
    const recovered = await inspect()
    assert.ok(recovered && typeof recovered === 'object')
    assert.equal(recovered.startup?.admission, 'failed')
    let written = false
    assert.ok(
      recovered.publish(() => {
        written = true
      })
    )
    assert.equal(written, true)
    const failed = { ...active, state: 'failed', sourcePid: publisher.pid }
    writeFileSync(fixture.path, JSON.stringify(failed))
    const original = readFileSync(fixture.path)
    updaterScope.macInstallationWritability = () => 'read-only'
    assert.equal(await inspect(), 'read-only')
    assert.deepEqual(readFileSync(fixture.path), original)
    updaterScope.macInstallationWritability = () => true
    const nativeSlot = join(fixture.home, squirrelJobLabel('fixture', false))
    mkdirSync(nativeSlot, { recursive: true })
    const statePath = join(nativeSlot, 'ShipItState.plist')
    writeFileSync(statePath, 'unconfirmed request')
    assert.equal(await inspect(), null)
    assert.deepEqual(readFileSync(fixture.path), original)
    rmSync(statePath)
    const reopened = await inspect()
    assert.ok(reopened && typeof reopened === 'object')
    assert.equal(reopened.startup?.admission, 'failed')
    assert.equal(
      reopened.publish(() => {}),
      true
    )
    const sibling = fixture.path + '.replacement'
    writeFileSync(sibling, readFileSync(fixture.path), { mode: 0o600 })
    renameSync(sibling, fixture.path)
    assert.equal(
      reopened.publish(() => assert.fail('record was replaced while staging')),
      false
    )
    rmSync(fixture.path)
    const fresh = await inspect()
    assert.ok(fresh && typeof fresh === 'object')
    writeFileSync(fixture.path, fixture.states.downloaded, { mode: 0o600 })
    assert.equal(
      fresh.publish(() => assert.fail('new handoff appeared while staging')),
      false
    )
  }
)

test('actual ready entry sends only final admission failures to native recovery', async (context) => {
  const fixture = await records(context)
  const startup = harness(fixture.home, fixture.path, 'release')
  await startup.admit()
  startup.scope.updater.syncMacUpdateDiagnostics = async () => {
    writeFileSync(fixture.path, fixture.states.downloaded)
  }
  await startup.entry()
  assert.ok(startup.actions.includes('recovery-surface'), JSON.stringify(startup.actions))
  assert.equal(startup.actions.includes('failure-surface'), false)
  assert.equal(startup.actions.includes('backend'), false)
  assert.equal(startup.actions.includes('inbox'), false)
  assert.equal(startup.actions.includes('development-control'), false)
  assert.equal(startup.scope.startupAdmissionResolved, false)
})

test('actual ready entry keeps backend failures on the ordinary failure surface', async (context) => {
  const fixture = await records(context)
  const startup = harness(fixture.home, fixture.path, 'release')
  await startup.admit()
  await startup.entry()
  assert.ok(startup.actions.includes('backend'), startup.failures.join('\n'))
  assert.ok(startup.actions.includes('failure-surface'))
  assert.equal(startup.actions.includes('recovery-surface'), false)
  assert.equal(startup.scope.startupAdmissionResolved, true)
})

async function sourceRecovery(context: test.TestContext) {
  const fixture = await records(context)
  const native = launchNative()
  const coordinator = join(fixture.home, 'coordination')
  const selection = {
    home: fixture.home,
    userData: join(fixture.home, 'profile'),
    workspace: join(fixture.home, 'workspace'),
  }
  await mkdir(selection.userData)
  await mkdir(selection.workspace)
  const identity = {
    uid: userInfo().uid,
    application: join(fixture.home, 'target.app'),
    bundleId: 'fixture',
    build: '202611030001',
  }
  persistUpdateLaunch(native, coordinator, identity, selection, '202611030002', 'candidate')
  const observed = observeUpdateLaunch(native, coordinator, identity)!
  const restored = restoreUpdateLaunch(native, coordinator, identity, {}, observed)!
  restored.complete()
  assert.ok(observeUpdateLaunch(native, coordinator, identity))
  const startup = harness(fixture.home, fixture.path, 'release')
  startup.scope.pendingUpdateLaunch = observed
  startup.scope.completeUpdateLaunch = restored.complete
  const expected: NonNullable<Parameters<typeof Updater.macStartupAdmission>[2]> = observed.context
  const decision = await startup.admit(expected satisfies Readonly<UpdateLaunchContext>)
  assert.ok(decision?.evidence?.launch)
  assert.deepEqual(JSON.parse(decision.evidence.launch), observed.context)
  return { fixture, native, coordinator, identity, selection, observed, startup }
}

test(
  'failed source recovery retains its custom launch context until health, then permits a new candidate',
  { skip: MACOS_CONTEXT_FIXTURE_SKIP },
  async (context) => {
    const { fixture, native, coordinator, identity, selection, startup } =
      await sourceRecovery(context)
    await startup.bootstrap()
    assert.ok(observeUpdateLaunch(native, coordinator, identity))
    assert.throws(
      () =>
        persistUpdateLaunch(
          native,
          coordinator,
          identity,
          selection,
          '202611030003',
          'replacement'
        ),
      /already pending/
    )
    assert.equal(await startup.health(), true)
    assert.equal(startup.scope.updateStartupVerification, undefined)
    assert.equal(observeUpdateLaunch(native, coordinator, identity), null)
    persistUpdateLaunch(native, coordinator, identity, selection, '202611030003', 'replacement')
    assert.equal(
      observeUpdateLaunch(native, coordinator, identity)?.context.candidate,
      'replacement'
    )
    assert.equal(readFileSync(fixture.path, 'utf8'), fixture.states.failed)
  }
)

test(
  'superseding build revalidates native failure before consuming the old handoff',
  { skip: MACOS_CONTEXT_FIXTURE_SKIP },
  async (context) => {
    const { fixture, observed, startup } = await sourceRecovery(context)
    const restored = await restoredRecord(fixture.home, fixture.states.downloaded)
    writeFileSync(fixture.path, JSON.stringify(restored.handoff))
    const state = restored.state
    startup.config.buildNumber = '202611030003'
    startup.updaterScope.app.getVersion = () => '0.3.2'
    const target = join(fixture.home, 'target.app')
    renameSync(target, target + '.previous')
    mkdirSync(join(target, 'Contents/Frameworks/Squirrel.framework/Resources'), { recursive: true })
    writeFileSync(
      join(target, 'Contents/Frameworks/Squirrel.framework/Resources/ShipIt'),
      'fixture'
    )
    startup.updaterScope.inspectSquirrelIdle = inspectSquirrelIdle
    const decision = await startup.admit(observed.context)
    assert.equal(decision.admission, 'superseded')
    startup.updaterScope.verifySquirrelReplacement = async () => {
      throw new Error('replacement signature changed')
    }
    await assert.rejects(
      startup.updaterScope.exports.completeMacStartupAdmission(() => undefined, decision, observed),
      /installed update recovery evidence/
    )
    assert.equal(existsSync(fixture.path), true)
    startup.updaterScope.verifySquirrelReplacement = async () => undefined
    const ack = readFileSync(restored.acknowledgement)
    rmSync(restored.acknowledgement)
    await assert.rejects(
      startup.updaterScope.exports.completeMacStartupAdmission(() => undefined, decision, observed),
      /installed update recovery evidence/
    )
    assert.equal(existsSync(fixture.path), true)
    writeFileSync(restored.acknowledgement, ack, { mode: 0o600 })
    await startup.updaterScope.exports.completeMacStartupAdmission(
      () => undefined,
      decision,
      observed
    )
    assert.equal(existsSync(fixture.path), false)
    assert.equal(existsSync(state), true)
    assert.deepEqual(readFileSync(restored.acknowledgement), ack)
    assert.equal(startup.actions.filter((action) => action === 'remove-handoff').length, 1)
  }
)

for (const replaceHandle of [false, true]) {
  test(
    `final recovery rejects a replaced launch context with ${replaceHandle ? 'new' : 'original'} observation`,
    { skip: MACOS_CONTEXT_FIXTURE_SKIP },
    async (context) => {
      const { fixture, native, coordinator, identity, selection, observed, startup } =
        await sourceRecovery(context)
      observed.complete()
      persistUpdateLaunch(native, coordinator, identity, selection, '202611030003', 'replacement')
      if (replaceHandle)
        startup.scope.pendingUpdateLaunch = observeUpdateLaunch(native, coordinator, identity)
      await startup.entry()
      assert.ok(startup.actions.includes('recovery-surface'))
      assert.equal(startup.actions.includes('backend'), false)
      assert.equal(
        observeUpdateLaunch(native, coordinator, identity)?.context.candidate,
        'replacement'
      )
      assert.equal(readFileSync(fixture.path, 'utf8'), fixture.states.failed)
    }
  )
}

test(
  'a delayed readiness acknowledgement cannot consume a newer launch transaction',
  { skip: MACOS_CONTEXT_FIXTURE_SKIP },
  async (context) => {
    const { fixture, native, coordinator, identity, selection, observed, startup } =
      await sourceRecovery(context)
    await startup.bootstrap()
    observed.complete()
    persistUpdateLaunch(native, coordinator, identity, selection, '202611030003', 'replacement')
    assert.equal(await startup.health(), false)
    assert.equal(
      observeUpdateLaunch(native, coordinator, identity)?.context.candidate,
      'replacement'
    )
    assert.equal(readFileSync(fixture.path, 'utf8'), fixture.states.failed)
  }
)

test(
  'backend failure after safe source recovery preserves the custom context until real readiness',
  { skip: MACOS_CONTEXT_FIXTURE_SKIP },
  async (context) => {
    const { native, coordinator, identity, startup } = await sourceRecovery(context)
    await startup.entry()
    assert.ok(startup.actions.includes('backend'))
    assert.ok(startup.actions.includes('failure-surface'))
    assert.equal(startup.actions.includes('recovery-surface'), false)
    assert.equal(observeUpdateLaunch(native, coordinator, identity)?.context.candidate, 'candidate')
  }
)

for (const channel of ['release', 'preview']) {
  test(
    `${channel} admits an installing handoff only with native restored-target proof`,
    { skip: process.platform !== 'darwin' },
    async (context) => {
      const fixture = await records(context)
      const restored = await restoredRecord(fixture.home, fixture.states.downloaded)
      writeFileSync(fixture.path, JSON.stringify(restored.handoff))
      const startup = harness(fixture.home, fixture.path, channel)
      assert.equal((await startup.admit()).admission, 'failed')
      await startup.bootstrap()
      assert.ok(startup.actions.includes('backend'))
      assert.equal(startup.actions.includes('remove-handoff'), false)
    }
  )
}

test(
  'a relaunch resumes the same storage after an installed update fails before workbench readiness',
  { skip: MACOS_CONTEXT_FIXTURE_SKIP },
  async (context) => {
    const { fixture, native, coordinator, identity, observed, startup } =
      await sourceRecovery(context)
    startup.config.buildNumber = observed.context.targetBuild
    startup.updaterScope.app.getVersion = () => '0.3.2'
    assert.equal((await startup.admit(observed.context)).admission, 'allow')
    await startup.entry()
    assert.ok(startup.actions.includes('failure-surface'))
    assert.equal(existsSync(fixture.path), false)

    const retry = harness(fixture.home, fixture.path, 'release')
    retry.config.buildNumber = observed.context.targetBuild
    retry.updaterScope.app.getVersion = () => '0.3.2'
    const target = { ...identity, build: observed.context.targetBuild }
    const retained = observeUpdateLaunch(native, coordinator, target)!
    assert.equal(
      Buffer.from(retained.context.admittedHandoff!, 'base64').toString(),
      fixture.states.failed
    )
    const restored = restoreUpdateLaunch(native, coordinator, target, {}, retained)!
    retry.scope.pendingUpdateLaunch = retained
    retry.scope.completeUpdateLaunch = restored.complete
    assert.equal((await retry.admit(retained.context)).admission, 'allow')
    await retry.bootstrap()
    assert.equal(await retry.health(), true)
    assert.equal(observeUpdateLaunch(native, coordinator, target), null)
  }
)

test(
  'a context without a handoff requires a signed installed build and idle native updater',
  { skip: MACOS_CONTEXT_FIXTURE_SKIP },
  async (context) => {
    const { fixture, observed, startup } = await sourceRecovery(context)
    rmSync(fixture.path)
    startup.updaterScope.inspectSquirrelIdle = async (
      _cache,
      _bundle,
      application,
      handoff,
      verify
    ) => {
      assert.equal(handoff, null)
      await verify!(application)
      return true
    }
    assert.equal((await startup.admit(observed.context)).admission, 'exit')
    startup.config.buildNumber = '202611030003'
    assert.equal((await startup.admit(observed.context)).admission, 'exit')
    startup.updaterScope.getJson = async (url, _log, _signal, redirect) => {
      assert.equal(redirect, 'error')
      assert.equal(
        new URL(url).pathname,
        `${UPDATE_PATH_PREFIX}/packages/${observed.context.candidate}/download`
      )
      return {
        id: observed.context.candidate,
        version: '0.3.2',
        build_number: observed.context.targetBuild,
        product_id: startup.config.productId,
        bundle_id: startup.config.bundleId,
        arch_type: 'darwin-arm64',
        team_id: startup.config.expectedTeamId,
        channel: startup.config.channel,
        file_size: 1,
        sha512: 'a'.repeat(128),
        download_url: 'https://packages.example.test/unused',
      }
    }
    assert.equal((await startup.admit(observed.context)).admission, 'exit')
    startup.updaterScope.app.getVersion = () => '0.3.2'
    assert.equal((await startup.admit(observed.context)).admission, 'superseded')
    startup.config.buildNumber = observed.context.targetBuild
    assert.equal((await startup.admit(observed.context)).admission, 'allow')
    startup.updaterScope.inspectSquirrelIdle = async () => false
    await assert.rejects(startup.bootstrap(), /evidence changed/)
    assert.equal(startup.actions.includes('backend'), false)
  }
)

test(
  'only the context-bound installed build reports startup, then verified completion after workbench health',
  {
    skip: MACOS_CONTEXT_FIXTURE_SKIP,
  },
  async (context) => {
    const current = await sourceRecovery(context)
    current.startup.config.buildNumber = current.observed.context.targetBuild
    current.startup.updaterScope.app.getVersion = () => '0.3.2'
    const targetIdentity = { ...current.identity, build: current.observed.context.targetBuild }
    const observed = observeUpdateLaunch(current.native, current.coordinator, targetIdentity)!
    const restored = restoreUpdateLaunch(
      current.native,
      current.coordinator,
      targetIdentity,
      {},
      observed
    )!
    current.startup.scope.pendingUpdateLaunch = observed
    current.startup.scope.completeUpdateLaunch = restored.complete
    await current.startup.admit(observed.context)
    await current.startup.bootstrap()
    assert.equal(current.startup.scope.updateStartupVerification, 'starting')
    assert.ok(
      observeUpdateLaunch(current.native, current.coordinator, {
        ...current.identity,
        build: current.observed.context.targetBuild,
      })
    )
    assert.equal(await current.startup.health(), true)
    assert.equal(current.startup.scope.updateStartupVerification, 'verified')
    assert.equal(
      observeUpdateLaunch(current.native, current.coordinator, {
        ...current.identity,
        build: current.observed.context.targetBuild,
      }),
      null
    )
  }
)

test(
  'native restoration evidence revoked after admission cannot be reused by cached UI',
  { skip: process.platform !== 'darwin' },
  async (context) => {
    const fixture = await records(context)
    const restored = await restoredRecord(fixture.home, fixture.states.downloaded)
    writeFileSync(fixture.path, JSON.stringify(restored.handoff))
    const startup = harness(fixture.home, fixture.path, 'release')
    assert.equal((await startup.admit()).admission, 'failed')
    startup.snapshot()
    startup.scope.updater.syncMacUpdateDiagnostics = async () => {
      await rm(restored.acknowledgement)
    }
    await assert.rejects(startup.bootstrap(), /native restoration evidence/)
    assert.equal(startup.actions.includes('backend'), false)
  }
)

for (const mutation of ['handoff', 'missing', 'home', 'build', 'version'] as const) {
  test(`cached startup UI cannot hide ${mutation} changes during diagnostic synchronization`, async (context) => {
    const fixture = await records(context)
    const startup = harness(fixture.home, fixture.path, 'release')
    await startup.admit()
    startup.snapshot()
    startup.scope.updater.syncMacUpdateDiagnostics = async () => {
      if (mutation === 'handoff') writeFileSync(fixture.path, fixture.states.downloaded)
      if (mutation === 'missing') await rm(fixture.path)
      if (mutation === 'home') startup.selectHome(join(fixture.home, 'other'))
      if (mutation === 'build') startup.config.buildNumber = '202611030003'
      if (mutation === 'version') startup.updaterScope.app.getVersion = () => '0.3.2'
    }
    await assert.rejects(startup.bootstrap(), /admission evidence changed|launch context changed/)
    assert.equal(startup.actions.includes('backend'), false)
    assert.equal(startup.actions.includes('remove-handoff'), false)
  })
}

for (const channel of ['release', 'preview']) {
  for (const buildNumber of ['202611030002', '202611030003']) {
    test(`${channel} installed build ${buildNumber} reconciles only after cached UI and final admission`, async (context) => {
      const fixture = await records(context)
      const startup = harness(fixture.home, fixture.path, channel)
      startup.updaterScope.app.getVersion = () => '0.3.2'
      startup.config.buildNumber = buildNumber
      await startup.admit()
      assert.equal(startup.snapshot().phase, 'idle')
      assert.equal(startup.actions.includes('remove-handoff'), false)
      await startup.bootstrap()
      assert.ok(startup.actions.includes('backend'))
      assert.equal(startup.actions.filter((action) => action === 'remove-handoff').length, 1)
      assert.equal(existsSync(fixture.path), false)
    })
  }
}

test('an identical handoff replaced after admission is preserved by final consumption', async (context) => {
  const fixture = await records(context)
  const startup = harness(fixture.home, fixture.path, 'release')
  startup.updaterScope.app.getVersion = () => '0.3.2'
  startup.config.buildNumber = '202611030002'
  assert.equal((await startup.admit()).admission, 'allow')
  const bytes = readFileSync(fixture.path)
  const replacement = fixture.path + '.replacement'
  writeFileSync(replacement, bytes, { mode: 0o600 })
  renameSync(replacement, fixture.path)
  await assert.rejects(startup.bootstrap(), /Handoff record identity changed/)
  assert.deepEqual(readFileSync(fixture.path), bytes)
  assert.equal(startup.actions.includes('backend'), false)
})

for (const invalid of ['json', 'legacy', 'installing', 'version', 'build', 'binding'] as const) {
  test(`${invalid} evidence cannot reopen the source even with a failure-shaped record`, async (context) => {
    const fixture = await records(context)
    const handoff = JSON.parse(fixture.states.failed) as SquirrelHandoff
    if (invalid === 'legacy') delete handoff.binding
    if (invalid === 'installing') handoff.state = 'installing'
    if (invalid === 'version') handoff.version = 'unknown'
    if (invalid === 'build') handoff.buildNumber = 'unknown'
    if (invalid === 'binding') handoff.binding!.candidate = 'different'
    const bytes = invalid === 'json' ? '{' : JSON.stringify(handoff)
    writeFileSync(fixture.path, bytes)
    const startup = harness(fixture.home, fixture.path, 'release')
    assert.equal((await startup.admit()).admission, 'exit')
    await assert.rejects(startup.bootstrap())
    assert.equal(startup.actions.includes('backend'), false)
    assert.equal(startup.actions.includes('remove-handoff'), false)
    assert.equal(readFileSync(fixture.path, 'utf8'), bytes)
  })
}

test('packaged startup cannot reuse a snapshot without an admission receipt', async (context) => {
  const fixture = await records(context)
  const startup = harness(fixture.home, fixture.path, 'preview')
  await assert.rejects(startup.bootstrap(), /admission evidence changed or is unavailable/)
  assert.equal(startup.actions.includes('backend'), false)
})

test('only explicitly admitted outcomes can consume evidence or start the backend', async (context) => {
  const fixture = await records(context)
  for (const admission of ['exit', 'installing', 'restoring', 'unconfirmed']) {
    const startup = harness(fixture.home, fixture.path, 'release')
    const decision = await startup.admit()
    startup.scope.macStartupDecision = { ...decision, admission } as typeof decision
    await assert.rejects(startup.bootstrap(), /admission evidence changed or is unavailable/)
    assert.equal(startup.actions.includes('backend'), false)
    assert.equal(startup.actions.includes('remove-handoff'), false)
  }
})

test('snapshot errors never create or clear a live handoff commitment', async (context) => {
  const fixture = await records(context)
  for (const committed of [false, true]) {
    const startup = harness(fixture.home, fixture.path, 'release')
    startup.updaterScope.squirrel = committed ? { committed: true } : null
    assert.equal(startup.snapshot().errorFallback, 'activation_recovery_required')
    assert.equal(startup.scope.updater.macHandoffCommitted(), committed)
    await assert.rejects(startup.bootstrap(), /admission evidence changed or is unavailable/)
    assert.equal(startup.actions.includes('backend'), false)
  }
})

test('startup recovery never clears a live process handoff gate', async (context) => {
  const fixture = await records(context)
  const startup = harness(fixture.home, fixture.path, 'release')
  await startup.admit()
  startup.updaterScope.squirrel = { committed: true }
  await startup.bootstrap()
  assert.equal(startup.actions.includes('backend'), false)
  assert.equal(startup.actions.includes('failure-surface'), true)
  assert.equal(startup.updaterScope.squirrel.committed, true)
  assert.equal(readFileSync(fixture.path, 'utf8'), fixture.states.failed)
})

test('Windows bootstrap neither consumes nor interprets macOS recovery records', async (context) => {
  const fixture = await records(context)
  writeFileSync(fixture.path, '{')
  const startup = harness(fixture.home, fixture.path, 'release', 'win32')
  await startup.admit()
  await startup.bootstrap()
  assert.ok(startup.actions.includes('backend'))
  assert.equal(startup.scope.updateSnapshot?.phase, 'idle')
  assert.equal(readFileSync(fixture.path, 'utf8'), '{')
})

test('normal packaged startup admits an absent handoff without deleting other state', async (context) => {
  const fixture = await records(context)
  await rm(fixture.path)
  const startup = harness(fixture.home, fixture.path, 'release')
  await startup.admit()
  await startup.bootstrap()
  assert.ok(startup.actions.includes('backend'))
  assert.equal(startup.scope.updateSnapshot?.phase, 'idle')
  assert.equal(startup.actions.includes('remove-handoff'), false)
})

for (const channel of ['release', 'preview']) {
  for (const state of ['requested', 'downloaded', 'failed'] as const) {
    test(`${channel} boot consumes the admitted ${state} handoff without blocking the source`, async (context) => {
      const fixture = await records(context)
      writeFileSync(fixture.path, fixture.states[state])
      const startup = harness(fixture.home, fixture.path, channel)
      await startup.admit()
      await startup.bootstrap()
      assert.ok(startup.actions.includes('backend'), JSON.stringify(startup.actions))
      assert.equal(startup.scope.updateSnapshot?.errorFallback, 'install_failed')
      assert.equal(startup.actions.includes('remove-handoff'), false)
      assert.equal(readFileSync(fixture.path, 'utf8'), fixture.states[state])
    })
  }
}

test('publication qualifies a cached cancellation of the exact handoff', async (context) => {
  const fixture = await records(context)
  const restored = await restoredRecord(fixture.home, fixture.states.downloaded)
  const prior: SquirrelHandoff = { ...restored.handoff, state: 'downloaded' }
  const { updaterScope } = harness(fixture.home, fixture.path, 'release')
  Object.assign(updaterScope, {
    abandonedSquirrelRequest,
    squirrelPublisherExited: () => true,
    inspectFinishedSquirrelRequest: async () => null,
    qualifyMacRetry: () => ({ close() {} }),
  })
  const replacement = runInNewContext('macHandoffReplacement', updaterScope)
  const original = restored.handoff.nativeRequest
  const rebound = structuredClone(original)
  rebound.source.item.dev++
  const claim = async (
    handoff = prior,
    request = rebound,
    mismatch?: 'path' | 'snapshot' | 'receipt'
  ) => {
    writeFileSync(fixture.path, JSON.stringify(handoff))
    const record = captureRecord(fixture.path, TERMINAL_RECORD_LIMITS.handoff, [userInfo().uid])
    const outcome = { request, recheck: () => true }
    Object.assign(updaterScope, {
      retainedMacCancellation: {
        path: mismatch === 'path' ? fixture.home : fixture.path,
        snapshot:
          mismatch === 'snapshot' ? { ...record.snapshot, inode: 'other' } : record.snapshot,
        outcome: mismatch === 'receipt' ? { ...outcome } : outcome,
      },
    })
    const qualify = await replacement(record, () => {}, false, outcome)
    return qualify()
  }
  assert.equal((await claim())?.replacement, rebound)
  const installing = { ...prior, state: 'installing' as const }
  assert.equal((await claim(installing))?.replacement, rebound)
  assert.equal(await claim({ ...installing, nativeRequest: undefined }), undefined)
  for (const state of ['requested', 'failed'] as const)
    assert.equal(await claim({ ...prior, state }), undefined)
  assert.equal(
    await claim(prior, { ...rebound, binding: { ...rebound.binding!, candidate: 'other' } }),
    undefined
  )
  assert.equal(
    await claim(prior, { ...rebound, binding: { ...rebound.binding!, requestId: 'f'.repeat(64) } }),
    undefined
  )
  assert.equal(
    await claim(prior, { ...rebound, target: { ...rebound.target, path: fixture.home } }),
    undefined
  )
  const substitute = structuredClone(rebound)
  substitute.source.item.ino++
  assert.equal(await claim(prior, substitute), undefined)
  assert.equal(await claim(installing, substitute), undefined)
  const legacy = { ...prior, nativeRequest: undefined }
  assert.equal((await claim(legacy))?.replacement, rebound)
  for (const mismatch of ['path', 'snapshot', 'receipt'] as const)
    assert.equal(await claim(legacy, rebound, mismatch), undefined)
  assert.equal(
    await claim(legacy, {
      ...rebound,
      source: { ...rebound.source, path: join(fixture.home, 'other.ShipIt/update/source.app') },
    }),
    undefined
  )
})

test('a cold start and a new publication recheck the persisted pre-launch authorization cancellation', async (context) => {
  const fixture = await records(context)
  const cancelled: SquirrelHandoff = {
    ...decodeSquirrelHandoff(Buffer.from(fixture.states.failed)),
    nativeRequest: undefined,
    sourcePid: 123,
    authorizationCancelled: true,
  }
  writeFileSync(fixture.path, JSON.stringify(cancelled))
  const startup = harness(fixture.home, fixture.path, 'release')
  let valid = true
  Object.assign(startup.updaterScope, {
    squirrelPublisherExited: (pid: number) => [123, 124].includes(pid),
    inspectSquirrelAuthorizationCancellation: async (
      _cache: string,
      _bundle: string,
      _application: string,
      proof: ReturnType<typeof squirrelCancelledAuthorization>
    ) => {
      assert.equal(proof?.binding.requestId, cancelled.binding?.requestId)
      return valid ? () => valid : null
    },
  })
  const decision = await startup.admit()
  assert.equal(decision.admission, 'failed')
  assert.equal(decision.preparationFinished, true)
  assert.equal(startup.updaterScope.exports.initialUpdateSnapshot(() => {}, decision).phase, 'idle')
  const replacement = runInNewContext('macHandoffReplacement', startup.updaterScope)
  const record = captureRecord(fixture.path, TERMINAL_RECORD_LIMITS.handoff, [userInfo().uid])
  const confirm = await replacement(record, () => {}, false)
  assert.equal(confirm().replacement, true)
  const previousAuthorizationCancellation = squirrelCancelledAuthorization(cancelled)!
  for (const state of ['requested', 'failed'] as const) {
    const interrupted: SquirrelHandoff = {
      ...cancelled,
      state,
      sourcePid: 124,
      binding: { ...cancelled.binding!, requestId: 'f'.repeat(64) },
      authorizationCancelled: undefined,
      previousAuthorizationCancellation,
    }
    writeFileSync(fixture.path, JSON.stringify(interrupted))
    const reopened = await startup.admit()
    assert.equal(reopened.preparationFinished, true, state)
    const interruptedRecord = captureRecord(fixture.path, TERMINAL_RECORD_LIMITS.handoff, [
      userInfo().uid,
    ])
    const interruptedProof = await replacement(interruptedRecord, () => {}, false)
    assert.equal(interruptedProof()?.replacement, true, state)
  }
  const failedInSession: SquirrelHandoff = {
    ...decodeSquirrelHandoff(readFileSync(fixture.path)),
    sourcePid: process.pid,
  }
  writeFileSync(fixture.path, JSON.stringify(failedInSession))
  let released = false
  const diagnostics: Array<{ step: string; event: string; reason?: string; stage?: string }> = []
  Object.assign(startup.updaterScope, {
    logUpdateEvent: (_log: unknown, fields: (typeof diagnostics)[number]) =>
      diagnostics.push(fields),
    squirrel: {
      committed: true,
      failedPreparation: true,
      releaseFailedPreparation: (handoff: SquirrelHandoff) => {
        assert.equal(handoff.binding?.requestId, failedInSession.binding?.requestId)
        released = true
        return true
      },
    },
    SQUIRREL_HANDOFF_LOCK: 'handoff.lock',
    desktopDirectoryWriter: () => ({
      withRecordLock: (_lock: string, operation: () => void) => operation(),
      close() {},
    }),
  })
  assert.ok(await startup.updaterScope.exports.recoverMacPreparation(() => {}))
  assert.equal(released, true)
  const end = diagnostics.find(
    (entry) => entry.step === 'release-failed-handoff' && entry.event === 'step-end'
  )
  assert.equal(end?.stage, 'release-failed-preparation')
  assert.equal(end.reason, 'authorization-cancellation-confirmed')
  assert.equal(startup.updaterScope.squirrel, null)

  valid = false
  assert.equal(confirm(), undefined)

  Object.assign(startup.updaterScope, {
    squirrel: { committed: true, authorizationCancelled: true, canRetryAuthorization: () => true },
    readReadyState: (purpose?: string) => {
      assert.equal(purpose, 'handoff')
      throw new SquirrelPreparationProbeRetry('staged read temporarily unavailable')
    },
  })
  const candidate = {
    id: cancelled.candidate,
    version: cancelled.version,
    build_number: cancelled.buildNumber,
  } as Parameters<typeof Updater.inspectMacPreparationHandoff>[2]
  const inspect = () =>
    startup.updaterScope.exports.inspectMacPreparationHandoff(() => {}, 'prepare', candidate)
  assert.equal(await inspect(), 'probe-unavailable')
  const staged = { archive: {}, meta: candidate }
  Object.assign(startup.updaterScope, {
    readReadyState: () => staged,
    macArchiveReady: () => true,
  })
  const inspection = await inspect()
  assert.equal(typeof inspection === 'object' && inspection?.authorizationRetry, staged)
})
