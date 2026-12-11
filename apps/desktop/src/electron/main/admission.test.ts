import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { squirrelLaunchSuperseded, settleSquirrelStartup } from './squirrelstartup.ts'
import { updateRepairMode, updateRepairTarget } from './repair.ts'

test('startup refusal reports unresolved native state before exiting', async () => {
  const source = readFileSync(new URL('./admission.ts', import.meta.url), 'utf8')
  const parsed = ts.createSourceFile('admission.ts', source, ts.ScriptTarget.Latest, true)
  const declaration = parsed.statements.find(
    (statement) =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === 'recoverStartupAdmission'
  )!
  const events: string[] = []
  class Refusal extends Error {
    readonly status = 'unconfirmed'
  }
  const exports = {} as {
    recoverStartupAdmission: (
      error: Error,
      headless: boolean,
      log: () => void,
      pending: boolean
    ) => Promise<void>
  }
  runInNewContext(
    ts.transpileModule(declaration.getText(parsed), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText,
    {
      exports,
      process: { platform: 'darwin' },
      MACOS_PLATFORM: 'darwin',
      REFUSAL_EXIT_CODE: 1,
      MacStartupAdmissionError: Refusal,
      logMacRefusal: async () => {
        events.push('system-log')
      },
      notifyMacRefusal: async () => {
        events.push('notify')
      },
      app: { exit: () => events.push('exit') },
    }
  )
  await exports.recoverStartupAdmission(new Refusal(), false, () => {}, true)
  assert.deepEqual(events, ['system-log', 'notify', 'exit'])
})

const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
const parsed = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true)
function declaration(name: string): string {
  return (
    parsed.statements
      .find((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === name)
      ?.getText(parsed) ?? ''
  )
}
const entry = declaration('startDesktop')
const componentCheck = parsed.statements.find(
  (statement): statement is ts.IfStatement =>
    ts.isIfStatement(statement) &&
    statement.elseStatement?.getText(parsed).startsWith('void startDesktop().catch') === true
)!
const terminal = componentCheck.elseStatement!.getText(parsed)

async function launch(
  options: {
    imageTarget?: string
    imageMode?: 'orphan' | 'retire'
    failedSelection?: boolean
    hasInstalledContext?: boolean
    unreadableIntent?: boolean
    confirmRetirement?: boolean
    observed?: boolean
    error?: string
    admission?: string | string[]
    status?: string
    platform?: string
    selectedHome?: string
  } = {}
) {
  const actions: string[] = []
  let admissionCall = 0
  const platform = options.platform ?? 'darwin'
  const context = {
    home: '/custom',
    userData: '/profile',
    workspace: '/projects',
    candidate: 'candidate',
    targetBuild: '202610220002',
  }
  const fail = (stage: string) => {
    actions.push(stage)
    if (options.error === stage) throw new Error(stage)
  }
  const scope = {
    updateRepairMode,
    updateRepairTarget,
    installationFromImage: () => options.imageTarget ?? null,
    repairBaseScope: () => ({ expectedTeam: 'team' }),
    pendingOrphanRecovery: () => {
      if (options.unreadableIntent) throw new Error('unreadable intent')
      return options.imageMode ? { recovery: options.imageMode, requestId: 'original' } : null
    },
    updateLaunchContextPath: () => '/context.json',
    existsSync: () => options.hasInstalledContext === true,
    failedImageRequest: () => (options.failedSelection ? 'selected' : undefined),
    confirmImageSelection: async () => {
      actions.push('confirm-folders')
      return options.confirmRetirement === true
    },
    confirmImageRetirement: async (target: string) => {
      actions.push(`confirm-retirement:${target}`)
      return options.confirmRetirement === true
    },
    performUpdateRepair: async (
      target: string,
      mode: string,
      _selection: unknown,
      requestId?: string,
      automatic?: boolean
    ) => {
      actions.push(
        [`repair:${target}`, mode, requestId, automatic ? 'automatic' : undefined]
          .filter(Boolean)
          .join(':')
      )
      if (options.error === 'repair') throw new Error('uncertain')
    },
    reportImageRepairFailure: async () => {
      actions.push('offer-report')
    },
    clientVersion: () => '0.4.0',
    process: {
      platform,
      resourcesPath: '/fixture.app/Contents/Resources',
      argv: [],
      env: {} as Record<string, string>,
    },
    app: {
      isPackaged: true,
      getVersion: () => '0.4.0',
      commandLine: {},
      getPath: () => '/fixture.app/Contents/MacOS/App',
      once: () => undefined,
      exit: (code: number) => {
        actions.push(`exit:${code}`)
      },
      setPath: () => {
        actions.push('restore-profile')
      },
    },
    startupAdmissionResolved: platform !== 'darwin',
    pendingUpdateLaunch: null,
    MacStartupAdmissionError: class extends Error {
      constructor(
        readonly status: string,
        cause?: unknown
      ) {
        super('Mac update startup admission is unresolved', { cause })
      }
    },
    recoveryErrors: [] as { status?: string }[],
    headless: false,
    recoverStartupAdmission: async (error: { status?: string }) => {
      scope.recoveryErrors.push(error)
      actions.push('recovery-surface')
    },
    MACOS_PLATFORM: 'darwin',
    pushLog: () => undefined,
    watchResourceDirectory: () => () => undefined,
    resolveProductConfig: () => ({
      bundleId: 'fixture',
      buildNumber: '202610220001',
      credentialProfile: { sessionNamespace: 'local' },
    }),
    observeUpdateLaunch: () => {
      fail('observe')
      return options.observed ? { context } : null
    },
    restoreUpdateLaunch: (...args: unknown[]) => {
      if (args[5] === 'superseded') actions.push('restore-superseded')
      fail('restore')
      return { context, complete: () => undefined }
    },
    restoreUpdateDebugPort: () => {
      actions.push('debug-port')
    },
    storageNative: {},
    coordinationRoot: () => '/coordination',
    userInfo: () => ({ uid: 501 }),
    applicationBundle: () => '/fixture.app',
    explicitUpdateProfile: () => undefined,
    SCHOLARSEED_HOME_ENV: 'HOME',
    SCHOLARSEED_DEFAULT_WORKSPACE_ENV: 'WORKSPACE',
    completeUpdateLaunch: undefined,
    updater: {
      macStartupAdmission: async (home: string, _log: unknown, expected: unknown) => {
        actions.push(`admission:${home}:${Boolean(expected)}`)
        return {
          admission: Array.isArray(options.admission)
            ? options.admission[admissionCall++]
            : (options.admission ?? 'allow'),
          status: options.status,
        }
      },
    },
    selectStorage: () => {
      fail('select')
      return { home: options.selectedHome ?? scope.process.env.HOME ?? '/default' }
    },
    coordinationReclamation: {
      run: () => {
        fail('reclamation')
        throw new Error('stop after admission')
      },
    },
    reportStartupFailure: () => {
      actions.push('failure-surface')
    },
    startupFailureTitle: () => 'failure',
    StorageConfigError: class extends Error {},
    storageFailureMessage: () => 'storage failure',
    Date,
  }
  runInNewContext(
    ts.transpileModule(declaration('pendingImageRepair') + '\n' + entry + '\n' + terminal, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    scope
  )
  await new Promise<void>((resolve) => setImmediate(resolve))
  return { actions, scope }
}

test('opening the image automatically repairs a leftover installed context before profile startup', async () => {
  const imageTarget = '/Applications/ScholarSeed.app'
  const current = await launch({ imageTarget, hasInstalledContext: true })
  assert.deepEqual(current.actions, [`repair:${imageTarget}:orphan:automatic`])
  assert.equal(current.scope.startupAdmissionResolved, false)
})

test('image recovery resumes the original orphan request even after its context was detached', async () => {
  const imageTarget = '/Applications/ScholarSeed.app'
  const current = await launch({ imageTarget, imageMode: 'orphan' })
  assert.deepEqual(current.actions, [`repair:${imageTarget}:orphan:original:automatic`])
})

test('an existing retirement requires confirmation and resumes only its original request', async () => {
  const imageTarget = '/Applications/ScholarSeed.app'
  const resumed = await launch({
    imageTarget,
    imageMode: 'retire',
    confirmRetirement: true,
  })
  assert.deepEqual(resumed.actions, [
    `confirm-retirement:${imageTarget}`,
    `repair:${imageTarget}:retire:original`,
  ])
  const declined = await launch({ imageTarget, imageMode: 'retire' })
  assert.deepEqual(declined.actions, [`confirm-retirement:${imageTarget}`, 'exit:0'])
})

test('an image with only a failed handoff confirms the selected folders before maintenance', async () => {
  const imageTarget = '/Applications/ScholarSeed.app'
  const declined = await launch({ imageTarget, failedSelection: true })
  assert.deepEqual(declined.actions, ['select', 'confirm-folders', 'exit:0'])
  const confirmed = await launch({ imageTarget, failedSelection: true, confirmRetirement: true })
  assert.deepEqual(confirmed.actions, [
    'select',
    'confirm-folders',
    `repair:${imageTarget}:orphan:automatic`,
  ])
})

test('a refused orphan resume offers a report and exits before profile startup', async () => {
  const imageTarget = '/Applications/ScholarSeed.app'
  const failed = await launch({ imageTarget, imageMode: 'orphan', error: 'repair' })
  assert.deepEqual(failed.actions, [
    `repair:${imageTarget}:orphan:original:automatic`,
    'offer-report',
    'exit:1',
  ])
  assert.equal(failed.scope.startupAdmissionResolved, false)
})

test('an unreadable recovery intent goes directly to the report even when an installed context exists', async () => {
  const imageTarget = '/Applications/ScholarSeed.app'
  const failed = await launch({ imageTarget, unreadableIntent: true, hasInstalledContext: true })
  assert.deepEqual(failed.actions, ['offer-report', 'exit:1'])
  assert.equal(failed.scope.startupAdmissionResolved, false)
})

test('an ordinary installed launch and an image with no pending recovery use standard admission', async () => {
  for (const options of [
    { hasInstalledContext: true },
    { imageTarget: '/Applications/ScholarSeed.app' },
  ]) {
    const current = await launch(options)
    assert.deepEqual(
      current.actions.slice(options.imageTarget ? 1 : 0, options.imageTarget ? 5 : 4),
      ['observe', 'select', 'admission:/default:false', 'reclamation']
    )
    assert.equal(current.scope.startupAdmissionResolved, true)
  }
})

for (const error of ['observe', 'restore', 'select']) {
  test(`actual entry shows isolated recovery when ${error} fails before admission completes`, async () => {
    const current = await launch({ error, observed: error === 'restore' })
    assert.equal(current.actions.at(-1), 'recovery-surface')
    assert.equal(current.actions.includes('failure-surface'), false)
    assert.equal(current.actions.includes('reclamation'), false)
    assert.equal(current.scope.startupAdmissionResolved, false)
  })
}

test('an unresolved custom transaction shows recovery before restore, default selection and product writes', async () => {
  const current = await launch({ observed: true, admission: 'exit' })
  assert.deepEqual(current.actions, ['observe', 'admission:/custom:true', 'recovery-surface'])
  assert.deepEqual(Object.keys(current.scope.process.env), [])
})

test('default-profile unresolved handoff shows recovery before product writes', async () => {
  const current = await launch({ admission: 'exit' })
  assert.deepEqual(current.actions, [
    'observe',
    'select',
    'admission:/default:false',
    'recovery-surface',
  ])
})

for (const observed of [false, true]) {
  for (const status of ['installing', 'restoring', 'unconfirmed']) {
    test(`actual ${observed ? 'custom' : 'default'} entry preserves ${status} refusal for nonblocking recovery`, async () => {
      const current = await launch({ observed, admission: 'exit', status })
      assert.equal(current.scope.recoveryErrors[0].status, status)
      assert.equal(current.actions.includes('restore-profile'), false)
      assert.equal(current.actions.includes('reclamation'), false)
      assert.equal(current.scope.startupAdmissionResolved, false)
    })
  }
}

test('a terminal custom transaction restores only after its context-bound admission and rechecks the selected home', async () => {
  const current = await launch({ observed: true, admission: 'failed' })
  assert.deepEqual(current.actions.slice(0, 7), [
    'observe',
    'admission:/custom:true',
    'restore',
    'debug-port',
    'restore-profile',
    'select',
    'admission:/custom:true',
  ])
  assert.equal(current.scope.startupAdmissionResolved, true)
})

test('Windows keeps ordinary storage selection without the macOS observation protocol', async () => {
  const current = await launch({ platform: 'win32' })
  assert.deepEqual(current.actions.slice(0, 3), [
    'select',
    'admission:/default:false',
    'reclamation',
  ])
  assert.equal(current.scope.startupAdmissionResolved, true)
})

test('the final context-bound check rejects changed handoffs with isolated recovery and without publishing storage', async () => {
  const current = await launch({ observed: true, admission: ['allow', 'exit'] })
  assert.equal(current.actions.at(-1), 'recovery-surface')
  assert.equal(current.actions.includes('admission:/custom:true'), true)
  assert.equal(current.actions.includes('reclamation'), false)
  assert.equal(current.actions.includes('failure-surface'), false)
})

test('selected storage cannot escape the observed custom profile between admission checks', async () => {
  const current = await launch({ observed: true, selectedHome: '/different' })
  assert.equal(current.actions.at(-1), 'recovery-surface')
  assert.equal(current.actions.includes('reclamation'), false)
  assert.equal(current.actions.includes('failure-surface'), false)
})

const updaterSource = readFileSync(new URL('./updater.ts', import.meta.url), 'utf8')
const updaterParsed = ts.createSourceFile('updater.ts', updaterSource, ts.ScriptTarget.Latest, true)
const admission = updaterParsed.statements
  .find(
    (statement) =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === 'macStartupAdmission'
  )!
  .getText(updaterParsed)
  .replace(/^export /, '')

async function probe(
  options: {
    initial?: Record<string, unknown> | null
    changed?: Record<string, unknown> | null
    superseded?: boolean
    idle?: boolean
  } = {}
) {
  const expected = {
    candidate: 'candidate',
    sourceBuild: '202610220001',
    targetBuild: '202610220002',
  }
  const record = {
    candidate: expected.candidate,
    buildNumber: expected.targetBuild,
    state: 'installing',
  }
  const initial = options.initial === undefined ? record : options.initial
  let reads = 0
  let inspected = false
  const scope = {
    process: { platform: 'darwin', execPath: '/fixture.app/Contents/MacOS/App', getuid: () => 501 },
    retainedMacCancellation: undefined,
    MACOS_PLATFORM: 'darwin',
    app: { isPackaged: true, getVersion: () => '0.2.0' },
    readSquirrelHandoff: () =>
      ++reads === 1 ? initial : options.changed === undefined ? initial : options.changed,
    squirrelHandoffPath: (home: string) => home,
    TERMINAL_RECORD_LIMITS: { handoff: 4096 },
    captureRecord: () => ({ bytes: JSON.stringify(initial) }),
    decodeSquirrelHandoff: JSON.parse,
    resolveDesktopConfig: () => ({
      buildNumber: options.superseded ? '202610230001' : '202610220001',
      bundleId: 'fixture',
    }),
    squirrelAdmission: (_current: unknown, _handoff: unknown, status: string) =>
      options.superseded ? 'allow' : status === 'failed' ? 'failed' : 'exit',
    squirrelLaunchSuperseded,
    settleSquirrelStartup,
    inspectSquirrelIdle: async () => {
      inspected = true
      return options.idle !== false
    },
    inspectSquirrelStartup: async () => {
      inspected = true
      return 'failed'
    },
    systemCacheDir: () => '/cache',
    resolve: () => '/fixture.app',
    realpathSync: () => '/fixture.app',
    dirname: () => '/',
    JSON,
  }
  runInNewContext(
    ts.transpileModule(admission + '\nthis.admit = macStartupAdmission;', {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    scope
  )
  const result = await (
    scope as typeof scope & {
      admit(home: string, log: () => void, expected: unknown): Promise<{ admission: string }>
    }
  ).admit('/custom', () => undefined, expected)
  return { result: result.admission, inspected }
}

test('superseded admission requires idle native state and unchanged matching handoff', async () => {
  assert.deepEqual(await probe({ superseded: true }), { result: 'superseded', inspected: true })
  for (const options of [
    { idle: false },
    { changed: null },
    { changed: { candidate: 'other', buildNumber: '202610220002' } },
  ]) {
    assert.equal((await probe({ superseded: true, ...options })).result, 'exit')
  }
  assert.equal((await probe({ superseded: true, initial: null })).result, 'exit')
})

test('superseded launch restores the original profile and repeats admission before publication', async () => {
  const current = await launch({ observed: true, admission: ['superseded', 'superseded'] })
  assert.equal(current.actions.includes('restore-superseded'), true)
  assert.equal(current.actions.filter((action) => action === 'admission:/custom:true').length, 2)
  assert.equal(current.scope.process.env.HOME, '/custom')
  assert.equal(current.scope.startupAdmissionResolved, true)
  const changed = await launch({ observed: true, admission: ['superseded', 'exit'] })
  assert.equal(changed.actions.includes('reclamation'), false)
  assert.equal(changed.scope.startupAdmissionResolved, false)
})

test('the actual updater gate refuses missing, replaced candidate and changed target-build evidence', async () => {
  for (const initial of [
    null,
    { candidate: 'other', buildNumber: '202610220002' },
    { candidate: 'candidate', buildNumber: 'older' },
  ]) {
    assert.deepEqual(await probe({ initial }), { result: 'exit', inspected: false })
  }
})

test('native probe completion cannot authorize a handoff replaced or changed while awaiting evidence', async () => {
  for (const changed of [
    null,
    { candidate: 'other', buildNumber: '202610220002', state: 'installing' },
    { candidate: 'candidate', buildNumber: '202610220002', state: 'downloaded' },
  ])
    assert.deepEqual(await probe({ changed }), { result: 'exit', inspected: true })
  assert.deepEqual(await probe(), { result: 'failed', inspected: true })
})
