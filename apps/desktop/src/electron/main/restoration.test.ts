import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  existsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { constants } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import fingerprints from '../../../distribution/native/shipit/fingerprint.cjs'
import overlays from '../../../distribution/native/shipit/overlays.cjs'
import { retirementOperation, verifyRetirementCapability } from './terminal.ts'
import {
  applyTerminalRecovery,
  TerminalRestorationError,
  type TerminalRestorationRuntime,
  pendingOrphanRecovery,
} from './restoration.ts'
import {
  repairInstalledUpdate,
  failedImageRequest,
  planInstalledUpdate,
  updateRepairTarget,
  updateRepairSelection,
  UPDATE_REPAIR_ARGUMENT,
  UPDATE_REPAIR_SELECTION,
  updateRepairMode,
  UPDATE_REPAIR_MODE,
} from './repair.ts'
import { updateLaunchContextPath } from './relaunch.ts'
import { squirrelHandoffRecordPath } from './squirrel.ts'

const macosTest = process.platform === 'darwin' ? test : test.skip
const { metadata } = createRequire(import.meta.url)(
  '../../../distribution/native/shipit/artifact.cjs'
)

function retirementReceipt(
  helper: string,
  schema = overlays.SHIPIT_RECEIPT_SCHEMA,
  absentInputs: readonly string[] = []
) {
  const digest = createHash('sha256').update(readFileSync(helper)).digest('hex')
  const hashes = (names: readonly string[]) =>
    Object.fromEntries(
      names.filter((name) => !absentInputs.includes(name)).map((name) => [name, digest])
    )
  const helperInputs = schema === 3 ? overlays.SHIPIT_OVERLAYS : overlays.LEGACY_SHIPIT_OVERLAYS
  const binary = {
    schema: 1,
    arch: process.arch,
    electronVersion: '44.3.0',
    sha256: digest,
    executableDigest: fingerprints.fingerprint(helper),
    patchSha256: digest,
    headerSha256: digest,
    sources: [{ name: 'squirrel', commit: 'a'.repeat(40) }],
    licenses: [{ path: 'LICENSE', sha256: digest }],
  }
  return metadata(
    {
      arch: process.arch,
      shipit: {
        ...binary,
        schema,
        overlays: hashes(helperInputs),
        ...(schema === 1
          ? {}
          : {
              patchOrder:
                schema === 2 ? overlays.LEGACY_SHIPIT_PATCH_ORDER : overlays.SHIPIT_PATCH_ORDER,
            }),
      },
      squirrel: { ...binary, overlays: hashes(overlays.SQUIRREL_OVERLAYS) },
    },
    { allowLegacy: true }
  )
}

function fixture(context: test.TestContext) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'terminal-restoration-'))
  context.after(() => rmSync(root, { recursive: true, force: true }))
  const application = join(root, 'ScholarSeed.app')
  const home = join(root, 'home')
  const userData = join(root, 'profile')
  const workspace = join(root, 'projects')
  const coordinator = join(root, 'coordinator')
  for (const directory of [
    join(application, 'Contents', 'Resources'),
    home,
    userData,
    workspace,
    coordinator,
  ])
    mkdirSync(directory, { recursive: true, mode: 0o700 })
  const contextPath = updateLaunchContextPath(coordinator, application)
  const handoff = squirrelHandoffRecordPath(home)
  for (const directory of [dirname(contextPath), dirname(handoff)])
    mkdirSync(directory, { recursive: true, mode: 0o700 })
  const requestId = 'a'.repeat(64)
  const binding = {
    schema: 1,
    requestId,
    candidate: 'failed-candidate',
    sha512: 'b'.repeat(128),
    size: 100,
  }
  const selection = {
    schema: 2,
    uid: process.getuid!(),
    application,
    bundleId: 'com.scholarseed.desktop',
    sourceBuild: '202611031043',
    targetBuild: '202611031329',
    candidate: binding.candidate,
    at: 1,
    home,
    userData,
    workspace,
    identities: Array(3).fill(
      `darwin:${'a'.repeat(32)}:${'b'.repeat(16)}:${'c'.repeat(16)}:${'d'.repeat(8)}`
    ),
  }
  const capture = (filename: string) => {
    const identity = (value: string) => {
      const info = statSync(value)
      return { dev: info.dev, ino: info.ino, uid: info.uid }
    }
    return { path: filename, parent: identity(dirname(filename)), item: identity(filename) }
  }
  const source = join(root, 'candidate', 'ScholarSeed.app')
  mkdirSync(join(source, 'Contents'), { recursive: true })
  const nativeRequest = { source: capture(source), target: capture(application), binding }
  const record = {
    version: '0.3.1',
    buildNumber: selection.targetBuild,
    candidate: binding.candidate,
    at: 1,
    state: 'installing',
    binding,
    nativeRequest,
  }
  writeFileSync(contextPath, JSON.stringify(selection), { mode: 0o600 })
  writeFileSync(handoff, JSON.stringify(record), { mode: 0o600 })
  writeFileSync(
    join(application, 'Contents', 'Resources', 'product.json'),
    JSON.stringify({
      bundle_id: selection.bundleId,
      expected_team_id: 'KYG3VP6NVH',
      build_number: selection.sourceBuild,
      release_lane: 'distribution',
    }),
    { mode: 0o600 }
  )
  const proof = {
    kind: 'terminal-failure-observation',
    bundleIdentifier: selection.bundleId,
    binding,
    code: 60,
    source: { ...nativeRequest.source, contents: capture(join(source, 'Contents')).item },
    target: { ...nativeRequest.target, contents: capture(join(application, 'Contents')).item },
    selection: { schema: selection.schema, sha256: 'c'.repeat(64) },
    journal: { sha256: 'd'.repeat(64) },
    ack: { sha256: 'e'.repeat(64) },
    state: { sha256: 'f'.repeat(64) },
  }
  const events: string[] = []
  let reserved = false
  let failAfterContext = false
  let failQualification = false
  let qualificationCode: string | undefined
  let qualificationAfter = 1
  let observations = 0
  let afterConsume: (() => void) | undefined
  const native = {
    persistentIdentity: () => selection.identities[0],
    pin: (filename: string) => {
      if (!statSync(filename).isDirectory()) throw new Error('not a directory')
      return filename
    },
    release: () => {
      events.push('release')
    },
    acquireAt: () => {
      events.push('context-lock')
      return 'context-lock'
    },
    createChild: (parent: unknown, name: string) => {
      mkdirSync(join(String(parent), name), { mode: 0o700 })
      return ''
    },
    readAt: (parent: unknown, name: string) => {
      try {
        return readFileSync(join(String(parent), name))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
    },
    createAt: (parent: unknown, name: string, bytes: Buffer) => {
      events.push(`create:${name.split('.').at(-1)}`)
      writeFileSync(join(String(parent), name), bytes, { mode: 0o600, flag: 'wx' })
    },
    consumeAt: (parent: unknown, name: string, expected: Buffer, device: string, inode: string) => {
      const filename = join(String(parent), name)
      const info = statSync(filename, { bigint: true })
      assert.equal(String(info.dev), device)
      assert.equal(String(info.ino), inode)
      assert.deepEqual(readFileSync(filename), expected)
      events.push(`consume:${name}`)
      unlinkSync(filename)
      afterConsume?.()
      if (name === 'context.json' && failAfterContext)
        throw new Error('injected interruption after unlink')
    },
  }
  const runtime = {
    platform: 'darwin',
    uid: process.getuid!(),
    load: () => ({
      native,
      open: () => {
        events.push('native-open')
        return {
          observe: () => {
            events.push('observe')
            observations++
            if (failQualification && observations >= qualificationAfter)
              throw Object.assign(new Error('unknown'), { code: qualificationCode })
            return JSON.stringify({ schema: 1, mode: 'inspect', proof })
          },
          close: () => {
            events.push('native-close')
          },
        }
      },
    }),
    ensureLaunchDirectory: (_native: unknown, coordinator: string, directory: string) => {
      mkdirSync(coordinator, { recursive: true, mode: 0o700 })
      mkdirSync(directory, { recursive: true, mode: 0o700 })
    },
    begin: () => ({
      occupy: () => {
        events.push('occupy')
      },
      check: () => {},
      checkWritable: () => {},
      reserveMutation: () => {
        events.push('reserve')
        reserved = true
        return {
          finish: () => {
            events.push('finish')
            reserved = false
          },
        }
      },
      close: () => {
        events.push('domains-close')
      },
    }),
    verifyApplication: async () => {
      events.push('signature')
    },
  } as unknown as TerminalRestorationRuntime
  const options = {
    application,
    coordinator,
    handoff,
    nativeState: join(root, 'ShipItState.plist'),
    preparation: join(root, 'CandidatePreparation'),
    cleanup: join(root, 'DeferredCleanup'),
    toolDirectory: join(root, 'tool'),
    expectedTeam: 'KYG3VP6NVH',
    requestId,
  }
  const recoveryDirectory = join(dirname(contextPath), 'terminal-recovery')
  return {
    root,
    options,
    runtime,
    events,
    contextPath,
    handoff,
    proof,
    recoveryDirectory,
    reserved: () => reserved,
    interrupt: () => {
      failAfterContext = true
    },
    resume: () => {
      failAfterContext = false
    },
    refuse: (code?: string, after = 1) => {
      failQualification = true
      qualificationCode = code
      qualificationAfter = after
    },
    afterConsume: (callback: () => void) => {
      afterConsume = callback
    },
  }
}

function orphanFixture(
  context: test.TestContext,
  retirement = false,
  legacy = false,
  alternate = false
) {
  const current = fixture(context)
  const selection = JSON.parse(readFileSync(current.contextPath, 'utf8'))
  const handoff = JSON.parse(readFileSync(current.handoff, 'utf8'))
  handoff.state = 'failed'
  if (alternate) handoff.alternate = true
  delete handoff.nativeRequest
  if (legacy) delete handoff.binding
  writeFileSync(current.handoff, JSON.stringify(handoff), { mode: 0o600 })
  const policy = JSON.parse(
    readFileSync(join(current.options.application, 'Contents', 'Resources', 'product.json'), 'utf8')
  )
  const source = current.proof.source.path
  mkdirSync(join(source, 'Contents', 'Resources'), { recursive: true, mode: 0o700 })
  writeFileSync(
    join(source, 'Contents', 'Resources', 'product.json'),
    JSON.stringify({ ...policy, build_number: selection.targetBuild }),
    { mode: 0o600 }
  )
  const repairApplication = join(current.root, 'Repair.app')
  writeFileSync(
    join(current.options.application, 'Contents', 'Info.plist'),
    '<?xml version="1.0"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleExecutable</key><string>ScholarSeed</string></dict></plist>'
  )
  const applicationSupport = join(current.root, 'support')
  const cache = join(current.root, 'cache')
  const owner = alternate ? `${selection.bundleId}.ShipIt.next` : `${selection.bundleId}.ShipIt`
  for (const path of [repairApplication, join(applicationSupport, owner), join(cache, owner)])
    mkdirSync(path, { recursive: true, mode: 0o700 })
  const repairProduct = join(repairApplication, 'Contents/Resources/product.json')
  mkdirSync(dirname(repairProduct), { recursive: true, mode: 0o700 })
  writeFileSync(repairProduct, JSON.stringify({ ...policy, update_repair_protocol: 1 }), {
    mode: 0o600,
  })
  const nativeState = join(cache, owner, 'ShipItState.plist')
  const state = Buffer.from(
    JSON.stringify({
      binding: handoff.binding,
      bundleIdentifier: selection.bundleId,
      updateBundleURL: pathToFileURL(source + '/').href,
      targetBundleURL: pathToFileURL(current.options.application).href,
      installationAuthorized: false,
      launchAfterInstallation: false,
      useUpdateBundleName: true,
    })
  )
  writeFileSync(nativeState, state, { mode: 0o600 })
  if (retirement) {
    const helper = join(
      current.options.application,
      'Contents/Frameworks/Squirrel.framework/Resources/ShipIt'
    )
    const receipt = join(current.options.application, 'Contents/Resources/shipit/build.json')
    mkdirSync(dirname(helper), { recursive: true, mode: 0o700 })
    mkdirSync(dirname(receipt), { recursive: true, mode: 0o700 })
    // Mach-O structure fixture only; the explicit signature dependency is mocked.
    const bytes = Buffer.alloc(144)
    bytes.writeUInt32LE(0xfeedfacf, 0)
    bytes.writeUInt32LE(2, 16)
    bytes.writeUInt32LE(88, 20)
    bytes.writeUInt32LE(0x19, 32)
    bytes.writeUInt32LE(72, 36)
    bytes.write('__LINKEDIT', 40)
    bytes.writeBigUInt64LE(120n, 72)
    bytes.writeBigUInt64LE(24n, 80)
    bytes.writeUInt32LE(0x1d, 104)
    bytes.writeUInt32LE(16, 108)
    bytes.writeUInt32LE(128, 112)
    bytes.writeUInt32LE(16, 116)
    writeFileSync(helper, bytes, { mode: 0o700 })
    writeFileSync(receipt, JSON.stringify(retirementReceipt(helper)), { mode: 0o600 })
    writeFileSync(
      join(current.options.application, 'Contents/Resources/product.json'),
      JSON.stringify({ ...policy, build_number: '202611091703' }),
      { mode: 0o600 }
    )
    rmSync(source, { recursive: true })
  }
  const proof = {
    ...current.proof,
    kind: retirement ? 'retired-preparation-observation' : 'orphan-preparation-observation',
    state: { sha256: createHash('sha256').update(state).digest('hex') },
    ...(retirement ? { binding: retirementOperation(readFileSync(current.handoff)) } : {}),
    stateBytes: state.toString('base64'),
    journalBytes: Buffer.from('legacy native journal').toString('base64'),
  }
  let interruptNative = false
  const load = current.runtime.load
  const runtime: TerminalRestorationRuntime = {
    ...current.runtime,
    load: (directory) => {
      const tools = load(directory)
      return {
        ...tools,
        open: (configuration) => {
          const config = JSON.parse(configuration)
          assert.equal(config.mode, retirement ? 'retire' : 'orphan')
          if (config.expected) assert.deepEqual(config.expected, proof)
          const qualified = tools.open(configuration)
          return {
            ...qualified,
            observe: () => JSON.stringify({ schema: 1, mode: 'inspect', proof }),
            repair: () => {
              current.events.push('native-repair')
              if (existsSync(nativeState)) unlinkSync(nativeState)
              if (interruptNative) throw new Error('interrupted after native retirement')
            },
          }
        },
      }
    },
  }
  const scope = {
    ...(retirement ? { recovery: 'retire' as const } : {}),
    application: current.options.application,
    repairApplication,
    coordinator: current.options.coordinator,
    applicationSupport,
    cache,
    bundleId: selection.bundleId,
    expectedTeam: current.options.expectedTeam,
  }
  return {
    ...current,
    scope,
    runtime,
    nativeState,
    repairProduct,
    selection,
    interruptNative: () => {
      interruptNative = true
    },
    resumeNative: () => {
      interruptNative = false
    },
  }
}

macosTest(
  'automatic repair requires the signed distribution repair capability',
  async (context) => {
    const current = orphanFixture(context)
    const policy = JSON.parse(readFileSync(current.repairProduct, 'utf8'))
    const scope = { ...current.scope, automatic: true as const }
    for (const wrong of [
      { update_repair_protocol: 2 },
      { release_lane: 'development' },
      { bundle_id: 'another.product' },
      { expected_team_id: 'OTHERTEAM1' },
    ]) {
      writeFileSync(current.repairProduct, JSON.stringify({ ...policy, ...wrong }))
      await assert.rejects(
        repairInstalledUpdate(scope, current.runtime),
        /ERR_UPDATE_REPAIR_CAPABILITY/
      )
    }
    writeFileSync(current.repairProduct, JSON.stringify(policy))
    await assert.rejects(
      repairInstalledUpdate(scope, {
        ...current.runtime,
        verifyApplication: async (path) => {
          assert.equal(path, scope.repairApplication)
          throw new Error('untrusted image')
        },
      }),
      /untrusted image/
    )
    await assert.rejects(
      repairInstalledUpdate(scope, {
        ...current.runtime,
        verifyApplication: async () => {
          renameSync(current.repairProduct, current.repairProduct + '.previous')
          writeFileSync(current.repairProduct, JSON.stringify(policy))
        },
      }),
      /ERR_UPDATE_REPAIR_CAPABILITY/
    )
    assert.equal(current.events.includes('native-open'), false)
    assert.equal(existsSync(current.contextPath), true)
  }
)

macosTest(
  'automatic repair requalifies a manual orphan intent without changing its identity',
  async (context) => {
    const current = orphanFixture(context)
    const configurations: Record<string, unknown>[] = []
    let refuse = false
    const runtime: TerminalRestorationRuntime = {
      ...current.runtime,
      load: (directory) => {
        const tools = current.runtime.load(directory)
        return {
          ...tools,
          open: (configuration) => {
            const config = JSON.parse(configuration)
            configurations.push(config)
            if (refuse)
              throw Object.assign(new Error('automatic inspection refused'), {
                code: 'ERR_TERMINAL_OPEN',
              })
            return tools.open(configuration)
          },
        }
      },
    }
    current.interruptNative()
    await assert.rejects(repairInstalledUpdate(current.scope, runtime))
    current.resumeNative()
    assert.equal(Object.hasOwn(configurations[0], 'automatic'), false)
    const path = join(current.recoveryDirectory, current.options.requestId + '.intent')
    const intent = readFileSync(path)
    const config = {
      ...current.scope,
      automatic: true as const,
      resumeRequestId: current.options.requestId,
    }
    refuse = true
    await assert.rejects(repairInstalledUpdate(config, runtime))
    assert.equal(configurations.at(-1)?.automatic, true)
    assert.deepEqual(readFileSync(path), intent)
    assert.equal(existsSync(current.contextPath), true)
    refuse = false
    const result = await repairInstalledUpdate(config, runtime)
    assert.equal(result.requestId, config.resumeRequestId)
    assert.equal(configurations.at(-1)?.automatic, true)
    assert.equal(configurations.at(-1)?.park, true)
    assert.equal(configurations.at(-1)?.mode, 'orphan')
    assert.deepEqual(readFileSync(path), intent)
    assert.equal(Object.hasOwn(JSON.parse(intent.toString()).options, 'automatic'), false)
  }
)

macosTest('automatic repair cannot start or resume retirement', async (context) => {
  const current = orphanFixture(context, true)
  const scope = { ...current.scope, automatic: true as const }
  await assert.rejects(repairInstalledUpdate(scope, current.runtime), /ERR_UPDATE_REPAIR_SCOPE/)
  assert.equal(current.events.includes('native-open'), false)
  current.interruptNative()
  await assert.rejects(repairInstalledUpdate(current.scope, current.runtime))
  current.resumeNative()
  const opened = current.events.filter((event) => event === 'native-open').length
  for (const recovery of ['retire', 'orphan'] as const) {
    await assert.rejects(
      repairInstalledUpdate(
        {
          ...scope,
          recovery,
          resumeRequestId: current.options.requestId,
        },
        current.runtime
      ),
      /ERR_UPDATE_REPAIR_SCOPE/
    )
  }
  assert.equal(current.events.filter((event) => event === 'native-open').length, opened)
  assert.equal(existsSync(current.contextPath), true)
})

macosTest(
  'external repair entry preserves the original profile and reopens the old source for a normal update',
  async (context) => {
    const current = orphanFixture(context)
    const preferences = join(current.selection.userData, 'preferences.json')
    writeFileSync(preferences, '{"language":"zh-CN","preserved":true}')
    const before = readFileSync(preferences)
    const result = await repairInstalledUpdate(current.scope, current.runtime)
    assert.equal(result.outcome, 'recovered')
    assert.equal(result.installationPerformed, false)
    assert.equal(result.startup.home, current.selection.home)
    assert.equal(result.startup.workspace, current.selection.workspace)
    assert.deepEqual(result.arguments, [`--user-data-dir=${current.selection.userData}`])
    assert.deepEqual(readFileSync(preferences), before)
    assert.equal(existsSync(current.contextPath), false)
    assert.equal(existsSync(current.handoff), false)
    assert.equal(existsSync(current.nativeState), false)
    assert.ok(
      current.events.indexOf('native-repair') < current.events.indexOf('consume:context.json')
    )
    assert.ok(
      current.events.indexOf('native-repair') < current.events.indexOf('consume:squirrel.json')
    )
  }
)

macosTest(
  'automatic repair opens a fresh context-only orphan under stricter native checks',
  async (context) => {
    const current = orphanFixture(context)
    unlinkSync(current.handoff)
    let qualified = false
    const result = await repairInstalledUpdate(
      { ...current.scope, automatic: true },
      {
        ...current.runtime,
        load: (directory) => {
          const tools = current.runtime.load(directory)
          return {
            ...tools,
            open: (configuration) => {
              const { mode, park, automatic, expected } = JSON.parse(configuration)
              assert.deepEqual(
                { mode, park, automatic, expected },
                {
                  mode: 'orphan',
                  park: true,
                  automatic: true,
                  expected: undefined,
                }
              )
              qualified = true
              return tools.open(configuration)
            },
          }
        },
      }
    )
    assert.equal(qualified, true)
    assert.equal(result.requestId, current.options.requestId)
    const intent = JSON.parse(
      readFileSync(join(current.recoveryDirectory, result.requestId + '.intent'), 'utf8')
    )
    assert.equal(Object.hasOwn(intent.options, 'automatic'), false)
  }
)

for (const alternate of [false, true]) {
  macosTest(
    `repair resumes a context without a Desktop handoff using its exact native slot (alternate=${alternate})`,
    async (context) => {
      const current = orphanFixture(context, false, false, alternate)
      unlinkSync(current.handoff)
      if (alternate) rmSync(dirname(current.handoff), { recursive: true })
      current.interruptNative()
      await assert.rejects(
        repairInstalledUpdate(current.scope, current.runtime),
        TerminalRestorationError
      )
      assert.equal(existsSync(current.nativeState), false)
      assert.equal(existsSync(current.contextPath), true)
      current.resumeNative()
      const result = await repairInstalledUpdate(current.scope, current.runtime)
      assert.equal(result.requestId, current.options.requestId)
      assert.equal(result.startup.home, current.selection.home)
      assert.equal(result.startup.workspace, current.selection.workspace)
      assert.deepEqual(result.arguments, [`--user-data-dir=${current.selection.userData}`])
      assert.equal(existsSync(current.contextPath), false)
      assert.equal(existsSync(current.handoff), false)
      if (alternate) assert.equal(existsSync(dirname(current.handoff)), false)
      assert.equal(current.events.includes('consume:squirrel.json'), false)
    }
  )
}

macosTest(
  'context-only repair preserves ambiguous slots and unrelated candidates',
  async (context) => {
    const current = orphanFixture(context)
    unlinkSync(current.handoff)
    const state = readFileSync(current.nativeState)
    const other = join(
      current.scope.cache,
      current.scope.bundleId + '.ShipIt.next',
      'ShipItState.plist'
    )
    mkdirSync(dirname(other))
    writeFileSync(other, state, { mode: 0o600 })
    await assert.rejects(repairInstalledUpdate(current.scope, current.runtime))
    unlinkSync(other)
    const unrelated = JSON.parse(state.toString())
    unrelated.binding.candidate = 'unrelated'
    writeFileSync(current.nativeState, JSON.stringify(unrelated))
    await assert.rejects(repairInstalledUpdate(current.scope, current.runtime))
    assert.equal(current.events.includes('native-repair'), false)
    assert.equal(existsSync(current.contextPath), true)
  }
)

macosTest(
  'a restored authorized request keeps the failed native transaction and resumes the original profile',
  async (context) => {
    const current = orphanFixture(context)
    unlinkSync(current.handoff)
    const state = JSON.parse(readFileSync(current.nativeState, 'utf8'))
    state.installationAuthorized = true
    state.launchAfterInstallation = true
    const bytes = Buffer.from(JSON.stringify(state))
    writeFileSync(current.nativeState, bytes)
    const proof = {
      ...current.proof,
      state: { sha256: createHash('sha256').update(bytes).digest('hex') },
    }
    let automatic: true | undefined
    const runtime = {
      ...current.runtime,
      load: (directory: string) => ({
        ...current.runtime.load(directory),
        open: (configuration: string) => {
          const config = JSON.parse(configuration)
          assert.equal(config.mode, 'restored')
          assert.equal(config.automatic, automatic)
          assert.deepEqual(config.binding, state.binding)
          assert.equal(config.target, current.scope.application)
          assert.deepEqual(config.selection.paths, [
            current.selection.home,
            current.selection.userData,
            current.selection.workspace,
          ])
          return {
            observe: () => JSON.stringify({ schema: 1, mode: 'inspect', proof }),
            close() {},
          }
        },
      }),
    }
    // A parked service alone cannot establish terminal restoration.
    const terminalCode = proof.code
    proof.code = 0
    await assert.rejects(repairInstalledUpdate(current.scope, runtime))
    assert.equal(existsSync(current.contextPath), true)
    proof.code = terminalCode
    current.interrupt()
    await assert.rejects(repairInstalledUpdate(current.scope, runtime))
    assert.equal(existsSync(current.contextPath), false)
    current.resume()
    automatic = true
    const result = await repairInstalledUpdate({ ...current.scope, automatic }, runtime)
    assert.equal(result.startup.workspace, current.selection.workspace)
    assert.deepEqual(readFileSync(current.nativeState), bytes)
    assert.equal(existsSync(current.handoff), false)
    assert.equal(current.events.includes('native-repair'), false)
    assert.equal(
      (await repairInstalledUpdate({ ...current.scope, automatic }, runtime)).requestId,
      result.requestId
    )
  }
)

macosTest(
  'a new Desktop handoff or native slot during repair preserves the original context',
  async (context) => {
    for (const newRecord of ['handoff', 'slot', 'same-bytes-state']) {
      const current = orphanFixture(context)
      unlinkSync(current.handoff)
      const original = readFileSync(current.contextPath)
      const runtime = {
        ...current.runtime,
        load: (directory: string) => {
          const tools = current.runtime.load(directory)
          return {
            ...tools,
            open: (configuration: string) => {
              const holder = tools.open(configuration)
              if (newRecord === 'handoff')
                writeFileSync(current.handoff, '{"later":true}', { mode: 0o600 })
              else if (newRecord === 'slot') {
                const sibling = join(current.scope.cache, current.scope.bundleId + '.ShipIt.next')
                mkdirSync(sibling)
                writeFileSync(join(sibling, 'ShipItState.plist'), readFileSync(current.nativeState))
              } else {
                const old = readFileSync(current.nativeState)
                renameSync(current.nativeState, current.nativeState + '.fixture-backup')
                writeFileSync(current.nativeState, old, { mode: 0o600 })
              }
              return holder
            },
          }
        },
      }
      await assert.rejects(repairInstalledUpdate(current.scope, runtime))
      assert.deepEqual(readFileSync(current.contextPath), original)
      assert.equal(current.events.includes('native-repair'), false)
    }
  }
)

macosTest(
  'context-only repair verifies the signed installed and candidate builds before parking a job',
  async (context) => {
    const current = orphanFixture(context)
    unlinkSync(current.handoff)
    for (const bundle of [current.scope.application, current.proof.source.path]) {
      const product = join(bundle, 'Contents', 'Resources', 'product.json')
      const original = readFileSync(product)
      const metadata = JSON.parse(original.toString())
      metadata.build_number = '202611010001'
      writeFileSync(product, JSON.stringify(metadata))
      await assert.rejects(repairInstalledUpdate(current.scope, current.runtime))
      writeFileSync(product, original)
      await assert.rejects(
        repairInstalledUpdate(current.scope, {
          ...current.runtime,
          verifyApplication: async (path) => {
            if (path === bundle) throw new Error('signature refused')
          },
        })
      )
      assert.equal(current.events.includes('native-open'), false)
      assert.equal(existsSync(current.contextPath), true)
    }
  }
)

macosTest(
  'external repair resumes native retirement before consuming the still-original context',
  async (context) => {
    const current = orphanFixture(context, false, false, true)
    current.interruptNative()
    await assert.rejects(
      repairInstalledUpdate(current.scope, current.runtime),
      TerminalRestorationError
    )
    assert.equal(existsSync(current.contextPath), true)
    assert.equal(existsSync(current.nativeState), false)
    assert.equal(existsSync(current.handoff), true)
    assert.equal(current.reserved(), true)
    const pending = pendingOrphanRecovery(
      { ...current.scope, toolDirectory: current.scope.repairApplication },
      current.runtime.uid
    )
    assert.equal(pending?.requestId, current.options.requestId)
    current.resumeNative()
    const result = await repairInstalledUpdate(current.scope, current.runtime)
    assert.equal(result.outcome, 'recovered')
    assert.equal(existsSync(current.handoff), false)
    assert.equal(current.reserved(), false)
  }
)

macosTest(
  'external repair does not consume an in-flight authorized handoff or bypass signature refusal',
  async (context) => {
    const current = orphanFixture(context)
    const before = readFileSync(current.contextPath)
    const handoff = JSON.parse(readFileSync(current.handoff, 'utf8'))
    writeFileSync(current.handoff, JSON.stringify({ ...handoff, state: 'installing' }), {
      mode: 0o600,
    })
    await assert.rejects(repairInstalledUpdate(current.scope, current.runtime))
    assert.deepEqual(readFileSync(current.contextPath), before)
    writeFileSync(current.handoff, JSON.stringify(handoff), { mode: 0o600 })
    await assert.rejects(
      repairInstalledUpdate(current.scope, {
        ...current.runtime,
        verifyApplication: async () => {
          throw new Error('signature refused')
        },
      })
    )
    assert.deepEqual(readFileSync(current.contextPath), before)
    assert.equal(existsSync(current.nativeState), true)
    assert.equal(current.events.includes('native-repair'), false)
  }
)

macosTest(
  'repair routing is explicit and refuses Windows, development, duplicate and self repair',
  async (context) => {
    const current = orphanFixture(context)
    const argument = `${UPDATE_REPAIR_ARGUMENT}${current.scope.application}`
    assert.equal(updateRepairTarget([], 'darwin', true), null)
    assert.equal(updateRepairTarget([argument], 'darwin', true), current.scope.application)
    assert.throws(() => updateRepairTarget([argument], 'win32', true))
    assert.throws(() => updateRepairTarget([argument], 'darwin', false))
    assert.throws(() => updateRepairTarget([argument, argument], 'darwin', true))
    await assert.rejects(
      repairInstalledUpdate(
        { ...current.scope, repairApplication: current.scope.application },
        current.runtime
      )
    )
    assert.equal(current.events.includes('native-open'), false)
  }
)

macosTest(
  'handoff-only repair requires explicit directories and never reconstructs a deleted launch context',
  async (context) => {
    const current = orphanFixture(context)
    unlinkSync(current.contextPath)
    await assert.rejects(
      repairInstalledUpdate(current.scope, current.runtime),
      /ERR_UPDATE_REPAIR_SELECTION_REQUIRED/
    )
    const selection = {
      home: current.selection.home,
      userData: current.selection.userData,
      workspace: current.selection.workspace,
    }
    const args = Object.entries(UPDATE_REPAIR_SELECTION).map(
      ([key, prefix]) => `${prefix}${selection[key as keyof typeof selection]}`
    )
    assert.deepEqual(updateRepairSelection(args), selection)
    assert.throws(() => updateRepairSelection(args.slice(0, 1)), /SELECTION_REQUIRED/)
    const scope = { ...current.scope, selection }
    current.interruptNative()
    await assert.rejects(repairInstalledUpdate(scope, current.runtime), TerminalRestorationError)
    assert.equal(existsSync(current.contextPath), false)
    const intent = JSON.parse(
      readFileSync(join(current.recoveryDirectory, `${current.options.requestId}.intent`), 'utf8')
    )
    assert.equal(intent.context, null)
    assert.equal(intent.schema, 2)
    assert.equal(intent.kind, 'mac-orphan-selection-recovery')
    current.resumeNative()
    const result = await repairInstalledUpdate(current.scope, current.runtime)
    assert.equal(result.outcome, 'recovered')
    assert.equal(result.startup.userData, selection.userData)
    assert.equal(existsSync(current.contextPath), false)
    assert.equal(existsSync(current.handoff), false)
    assert.equal(
      current.events.some((event) => event === 'consume:context.json'),
      false
    )
  }
)

macosTest(
  'a manually installed newer app recovers an unbound failed handoff with no coordination or launch directory',
  async (context) => {
    const current = orphanFixture(context)
    const original = readFileSync(current.handoff)
    const product = join(current.scope.application, 'Contents', 'Resources', 'product.json')
    writeFileSync(
      product,
      JSON.stringify({
        ...JSON.parse(readFileSync(product, 'utf8')),
        build_number: '202611230951',
      }),
      { mode: 0o600 }
    )
    rmSync(dirname(current.contextPath), { recursive: true })
    rmSync(current.scope.coordinator, { recursive: true })
    const { home, userData, workspace } = current.selection
    const project = join(workspace, 'existing-project')
    writeFileSync(project, 'existing research data')
    const scope = { ...current.scope, selection: { home, userData, workspace } }
    current.interruptNative()
    await assert.rejects(
      repairInstalledUpdate(scope, current.runtime),
      (error) =>
        error instanceof TerminalRestorationError &&
        error.phase === 'native-retirement' &&
        error.mutationPerformed
    )
    assert.deepEqual(readFileSync(current.handoff), original)
    assert.equal(existsSync(current.contextPath), false)
    current.resumeNative()
    const result = await repairInstalledUpdate(scope, current.runtime)
    assert.equal(result.outcome, 'recovered')
    assert.equal(result.sourceBuild, '202611230951')
    assert.deepEqual(result.startup, { application: scope.application, home, userData, workspace })
    assert.equal(readFileSync(project, 'utf8'), 'existing research data')
    assert.equal(existsSync(current.handoff), false)
    assert.equal(existsSync(current.contextPath), false)
  }
)

macosTest(
  'image discovery pins a failed handoff before repairing the selected original folders',
  async (context) => {
    const current = orphanFixture(context)
    unlinkSync(current.contextPath)
    const { home, userData, workspace } = current.selection
    const handoff = JSON.parse(readFileSync(current.handoff, 'utf8'))
    handoff.state = 'failed'
    writeFileSync(current.handoff, JSON.stringify(handoff))
    const request = failedImageRequest(home, current.runtime.uid)
    assert.equal(request, handoff.binding.requestId)
    const scope = {
      ...current.scope,
      automatic: true as const,
      selection: { home, userData, workspace },
    }
    const refused: import('./repair.ts').RepairStepEvent[] = []
    await assert.rejects(
      repairInstalledUpdate(
        { ...scope, selectedRequestId: 'unrelated' },
        current.runtime,
        (event) => refused.push(event)
      ),
      /ERR_UPDATE_REPAIR_STATE/
    )
    const last = refused.at(-1)
    assert.ok(last?.event === 'step-end')
    assert.equal(last.result, 'failed')
    assert.equal(last.step, 'read-repair-records')
    assert.equal(last.requestId, undefined)
    assert.equal(current.events.includes('native-repair'), false)
    const trace: import('./repair.ts').RepairStepEvent[] = []
    const result = await repairInstalledUpdate(
      { ...scope, selectedRequestId: request },
      current.runtime,
      (event) => trace.push(event)
    )
    const starts = trace.filter((event) => event.event === 'step-start').map((event) => event.step)
    assert.ok(starts.includes('native-retirement'))
    assert.ok(starts.includes('desktop-retirement'))
    assert.deepEqual(
      trace.filter((event) => event.event === 'step-end').map((event) => event.step),
      starts
    )
    assert.ok(trace.every((event) => event.requestId === request))
    assert.ok(
      trace
        .filter((event) => event.event === 'step-end')
        .every((event) => event.result === 'ok' && event.elapsedMs >= 0)
    )
    assert.equal(result.outcome, 'recovered')
    assert.deepEqual(
      [result.startup.home, result.startup.userData, result.startup.workspace],
      [home, userData, workspace]
    )
    assert.equal(failedImageRequest(home, current.runtime.uid), undefined)
  }
)

macosTest(
  'handoff-only repair rejects nonnumeric target builds before native mutation',
  async (context) => {
    const current = orphanFixture(context)
    unlinkSync(current.contextPath)
    const handoff = JSON.parse(readFileSync(current.handoff, 'utf8'))
    handoff.buildNumber = 'ZZZ'
    writeFileSync(current.handoff, JSON.stringify(handoff), { mode: 0o600 })
    const selection = {
      home: current.selection.home,
      userData: current.selection.userData,
      workspace: current.selection.workspace,
    }
    await assert.rejects(
      repairInstalledUpdate({ ...current.scope, selection }, current.runtime),
      (error) => error instanceof TerminalRestorationError && error.code === 'invalid_scope'
    )
    assert.equal(current.events.includes('native-repair'), false)
  }
)

macosTest(
  'repair entry classifies missing Desktop and native requests and missing scope directories',
  async (context) => {
    const current = orphanFixture(context)
    unlinkSync(current.handoff)
    unlinkSync(current.nativeState)
    await assert.rejects(
      repairInstalledUpdate(current.scope, current.runtime),
      /ERR_UPDATE_REPAIR_STATE/
    )
    rmSync(current.scope.cache, { recursive: true })
    await assert.rejects(
      repairInstalledUpdate(current.scope, current.runtime),
      /ERR_UPDATE_REPAIR_SCOPE/
    )
    assert.equal(current.events.includes('native-repair'), false)
  }
)

macosTest('repair planning classifies an invalid native job label', async (context) => {
  const current = orphanFixture(context)
  const { home, userData, workspace } = current.selection
  await assert.rejects(
    planInstalledUpdate(
      { ...current.scope, bundleId: 'invalid/bundle', selection: { home, userData, workspace } },
      current.runtime
    ),
    (error) =>
      error instanceof Error &&
      error.message === 'ERR_UPDATE_REPAIR_STATE' &&
      error.cause instanceof Error &&
      error.cause.message === 'Invalid application identifier'
  )
  assert.equal(current.events.includes('native-repair'), false)
})

macosTest('pending repair rejects an invalid native bundle as out of scope', async (context) => {
  const current = orphanFixture(context)
  const { home, userData, workspace } = current.selection
  const scope = { ...current.scope, selection: { home, userData, workspace } }
  current.interruptNative()
  await assert.rejects(repairInstalledUpdate(scope, current.runtime), TerminalRestorationError)
  const handoff = readFileSync(current.handoff)
  const original = readFileSync(current.contextPath)
  current.events.length = 0
  const invalid = { ...scope, bundleId: 'invalid/bundle' }
  for (const entry of [planInstalledUpdate, repairInstalledUpdate])
    await assert.rejects(entry(invalid, current.runtime), { message: 'ERR_UPDATE_REPAIR_SCOPE' })
  assert.equal(current.events.includes('native-open'), false)
  assert.deepEqual(readFileSync(current.handoff), handoff)
  assert.deepEqual(readFileSync(current.contextPath), original)
})

macosTest(
  'handoff-only continuation refuses conflicting selection and a newly appeared context',
  async (context) => {
    const current = orphanFixture(context)
    unlinkSync(current.contextPath)
    const selection = {
      home: current.selection.home,
      userData: current.selection.userData,
      workspace: current.selection.workspace,
    }
    current.interruptNative()
    await assert.rejects(repairInstalledUpdate({ ...current.scope, selection }, current.runtime))
    const other = join(current.root, 'other-profile')
    mkdirSync(other, { mode: 0o700 })
    await assert.rejects(
      repairInstalledUpdate(
        { ...current.scope, selection: { ...selection, userData: other } },
        current.runtime
      )
    )
    writeFileSync(current.contextPath, JSON.stringify(current.selection), { mode: 0o600 })
    const replacement = readFileSync(current.contextPath)
    current.resumeNative()
    await assert.rejects(repairInstalledUpdate(current.scope, current.runtime))
    assert.deepEqual(readFileSync(current.contextPath), replacement)
    assert.equal(existsSync(current.handoff), true)
  }
)

macosTest(
  'a committed orphan transaction resumes startup after interruption without replaying a newer request',
  async (context) => {
    const current = orphanFixture(context)
    const result = await repairInstalledUpdate(current.scope, current.runtime)
    assert.equal(result.outcome, 'recovered')
    const continued = await repairInstalledUpdate(current.scope, current.runtime)
    assert.deepEqual(continued.startup, result.startup)
    assert.equal(existsSync(current.contextPath), false)
    assert.equal(existsSync(current.handoff), false)
    writeFileSync(current.handoff, '{"new":"request"}', { mode: 0o600 })
    assert.equal(
      pendingOrphanRecovery(
        {
          ...current.options,
          selection: {
            home: current.selection.home,
            userData: join(current.root, 'other-profile'),
            workspace: current.selection.workspace,
          },
        },
        current.runtime.uid
      ),
      null
    )
    await assert.rejects(repairInstalledUpdate(current.scope, current.runtime))
    assert.equal(readFileSync(current.handoff, 'utf8'), '{"new":"request"}')
  }
)

macosTest(
  'orphan entry retries only a released busy native qualification before acquiring domains',
  async (context) => {
    const current = orphanFixture(context)
    let opens = 0
    const runtime = {
      ...current.runtime,
      load: (directory: string) => {
        const tools = current.runtime.load(directory)
        return {
          ...tools,
          open: (configuration: string) => {
            if (++opens === 1)
              throw Object.assign(new Error('busy'), {
                code: 'ERR_TERMINAL_OPEN',
                systemCode: constants.errno.EWOULDBLOCK,
              })
            return tools.open(configuration)
          },
        }
      },
    }
    const result = await repairInstalledUpdate(current.scope, runtime)
    assert.equal(result.outcome, 'recovered')
    assert.equal(opens, 2)
    assert.equal(current.events.filter((event) => event === 'occupy').length, 1)
  }
)

for (const parkBeforeBusy of [false, true])
  macosTest(
    `native lock exhaustion preserves repair mutation evidence after parking=${parkBeforeBusy}`,
    async (context) => {
      const current = orphanFixture(context)
      let opens = 0
      const runtime = {
        ...current.runtime,
        load: (directory: string) => ({
          ...current.runtime.load(directory),
          open: () => {
            const park = ++opens === 1 && parkBeforeBusy
            throw Object.assign(new Error('native qualification busy'), {
              code: park ? 'ERR_TERMINAL_PARK' : 'ERR_TERMINAL_OPEN',
              systemCode: park ? constants.errno.EBUSY : constants.errno.EWOULDBLOCK,
            })
          },
        }),
      }
      await assert.rejects(
        repairInstalledUpdate(current.scope, runtime),
        (error) =>
          error instanceof TerminalRestorationError &&
          error.phase === 'qualification' &&
          error.code === (parkBeforeBusy ? 'recovery_incomplete' : 'qualification_refused') &&
          error.nativeCode === 'ERR_TERMINAL_OPEN' &&
          error.systemCode === constants.errno.EWOULDBLOCK &&
          error.mutationPerformed === parkBeforeBusy
      )
      assert.equal(opens, 3)
      assert.equal(existsSync(current.handoff), true)
      assert.equal(current.events.includes('create:intent'), false)
    }
  )

for (const legacy of [false, true])
  macosTest(
    `explicit retirement resumes a newer installed app with missing source and legacy=${legacy}`,
    async (context) => {
      const current = orphanFixture(context, true, legacy)
      const original = readFileSync(current.handoff)
      current.interruptNative()
      await assert.rejects(repairInstalledUpdate(current.scope, current.runtime))
      assert.deepEqual(readFileSync(current.handoff), original)
      assert.equal(existsSync(current.contextPath), true)
      current.resumeNative()
      const result = await repairInstalledUpdate(current.scope, current.runtime)
      assert.equal(result.outcome, 'recovered')
      assert.equal(result.installationPerformed, false)
      assert.equal(existsSync(current.handoff), false)
      assert(current.events.indexOf('occupy') < current.events.indexOf('native-open'))
      assert(current.events.indexOf('create:intent') < current.events.indexOf('native-repair'))
      writeFileSync(current.handoff, original, { mode: 0o600 })
      await assert.rejects(repairInstalledUpdate(current.scope, current.runtime))
      assert.deepEqual(readFileSync(current.handoff), original)
    }
  )

macosTest(
  'retirement checks the packaged helper formats and rejects mismatched inventories, order or fingerprint',
  async (context) => {
    const current = orphanFixture(context, true)
    const { application } = current.options
    const receipt = join(application, 'Contents/Resources/shipit/build.json')
    const helper = join(application, 'Contents/Frameworks/Squirrel.framework/Resources/ShipIt')
    const verify = () => verifyRetirementCapability(application, process.getuid!())
    const successor = ['successor.h', 'successor.m', 'successor.patch']
    for (const [schema, absentInputs] of [
      [1, ['persistent.h', 'metadata.patch', 'interaction.patch', ...successor]],
      [1, ['persistent.h', ...successor]],
      [1, ['persistent.h']],
      [1, []],
      [2, []],
      [3, []],
    ] as const) {
      const valid = retirementReceipt(helper, schema, absentInputs)
      writeFileSync(receipt, JSON.stringify(valid))
      await verify()
      const invalid = [
        { ...valid, schema: 4 },
        { ...valid, executableDigest: '0'.repeat(64) },
        { ...valid, overlays: { ...valid.overlays, 'retirement.h': 'invalid' } },
        { ...valid, patchOrder: [...overlays.SHIPIT_PATCH_ORDER].reverse() },
      ]
      if (schema === 3) {
        const missing = { ...valid.overlays }
        delete missing['witness.h']
        invalid.push({ ...valid, overlays: missing })
      }
      for (const changed of invalid) {
        writeFileSync(receipt, JSON.stringify(changed))
        await assert.rejects(verify(), (error: Error) => {
          assert.equal(error.message, 'signature_refused')
          if (changed.executableDigest === valid.executableDigest)
            assert.ok(error.cause instanceof Error)
          return true
        })
      }
    }
  }
)

macosTest(
  'retirement refuses a helper without sealed ledger capability before native mutation',
  async (context) => {
    const current = orphanFixture(context, true)
    const receipt = join(current.options.application, 'Contents/Resources/shipit/build.json')
    writeFileSync(receipt, JSON.stringify({ schema: 1, overlays: {} }), { mode: 0o600 })
    await assert.rejects(repairInstalledUpdate(current.scope, current.runtime))
    assert.equal(current.events.includes('native-open'), false)
    assert.equal(existsSync(current.handoff), true)
    assert.equal(existsSync(current.contextPath), true)
  }
)

macosTest(
  'Finder resume cannot turn a disappeared or changed intent into a new retirement',
  async (context) => {
    const current = orphanFixture(context, true)
    const requestId = current.options.requestId
    const resume = (resumeRequestId: string) =>
      repairInstalledUpdate({ ...current.scope, resumeRequestId }, current.runtime)
    // A valid native transaction is present, but Finder obtained consent only for a prior intent.
    await assert.rejects(resume(requestId), /ERR_UPDATE_REPAIR_STATE/)
    assert.equal(current.events.includes('native-open'), false)
    current.interruptNative()
    await assert.rejects(repairInstalledUpdate(current.scope, current.runtime))
    const original = readFileSync(current.contextPath)
    const opened = current.events.filter((event) => event === 'native-open').length
    await assert.rejects(resume('f'.repeat(64)), /ERR_UPDATE_REPAIR_STATE/)
    assert.deepEqual(readFileSync(current.contextPath), original)
    assert.equal(current.events.filter((event) => event === 'native-open').length, opened)
    current.resumeNative()
    assert.equal((await resume(requestId)).requestId, requestId)
  }
)

test('retirement requires an explicit target and a unique mode', () => {
  assert.equal(updateRepairMode([]), 'orphan')
  assert.equal(
    updateRepairMode([UPDATE_REPAIR_MODE + 'retire', UPDATE_REPAIR_ARGUMENT + '/app']),
    'retire'
  )
  assert.throws(() => updateRepairMode([UPDATE_REPAIR_MODE + 'retire']))
  assert.throws(() =>
    updateRepairMode([UPDATE_REPAIR_MODE + 'force', UPDATE_REPAIR_ARGUMENT + '/app'])
  )
  assert.throws(() =>
    updateRepairMode([
      UPDATE_REPAIR_MODE + 'retire',
      UPDATE_REPAIR_MODE + 'retire',
      UPDATE_REPAIR_ARGUMENT + '/app',
    ])
  )
})

macosTest('retirement rejects a different frozen native source before parking', async (context) => {
  const current = orphanFixture(context, true)
  const handoff = JSON.parse(readFileSync(current.handoff, 'utf8'))
  handoff.nativeRequest = {
    binding: handoff.binding,
    source: { ...current.proof.source, path: current.proof.source.path + '.other' },
    target: current.proof.target,
  }
  writeFileSync(current.handoff, JSON.stringify(handoff), { mode: 0o600 })
  await assert.rejects(repairInstalledUpdate(current.scope, current.runtime))
  assert.equal(current.events.includes('native-open'), false)
  assert.equal(existsSync(current.contextPath), true)
})

macosTest(
  'retirement rejects a substituted helper despite a sealed capability declaration',
  async (context) => {
    const current = orphanFixture(context, true)
    const helper = join(
      current.options.application,
      'Contents/Frameworks/Squirrel.framework/Resources/ShipIt'
    )
    const bytes = readFileSync(helper)
    bytes[120] = 1
    writeFileSync(helper, bytes)
    await assert.rejects(repairInstalledUpdate(current.scope, current.runtime))
    assert.equal(current.events.includes('native-open'), false)
    assert.equal(existsSync(current.contextPath), true)
  }
)

test('terminal restoration refuses non-Darwin before loading tools or touching records', async () => {
  const runtime = {
    platform: 'win32',
    uid: -1,
    load: () => {
      throw new Error('must not load')
    },
  } as unknown as TerminalRestorationRuntime
  await assert.rejects(
    applyTerminalRecovery({} as never, runtime),
    (error) => error instanceof TerminalRestorationError && error.code === 'unsupported_platform'
  )
})

macosTest(
  'restoration holds qualifications and consumes only two bound records after durable intent',
  async (context) => {
    const current = fixture(context)
    const result = await applyTerminalRecovery(current.options, current.runtime)
    assert.equal(result.outcome, 'recovered')
    assert.equal(result.installationPerformed, false)
    assert.equal(result.executionAuthority, false)
    assert.equal(existsSync(current.contextPath), false)
    assert.equal(existsSync(current.handoff), false)
    assert.equal(current.reserved(), false)
    assert(current.events.indexOf('occupy') < current.events.indexOf('native-open'))
    assert(current.events.indexOf('reserve') < current.events.indexOf('consume:context.json'))
    assert(
      current.events.indexOf('consume:context.json') <
        current.events.indexOf('consume:squirrel.json')
    )
    assert(current.events.indexOf('create:committed') < current.events.indexOf('finish'))
    assert(current.events.indexOf('finish') < current.events.indexOf('domains-close'))
    assert(current.events.indexOf('domains-close') < current.events.indexOf('native-close'))
  }
)

macosTest(
  'uncertain native observation retains all remaining qualifications until process exit',
  async (context) => {
    const current = fixture(context)
    current.refuse('ERR_TERMINAL_RELEASE')
    await assert.rejects(
      applyTerminalRecovery(current.options, current.runtime),
      (error) => error instanceof TerminalRestorationError && error.code === 'release_uncertain'
    )
    assert.equal(current.events.includes('release'), false)
    assert.equal(current.events.includes('domains-close'), false)
    assert.equal(current.events.includes('native-close'), false)
    assert.equal(existsSync(current.contextPath), true)
    assert.equal(existsSync(current.handoff), true)
  }
)

macosTest(
  'uncertainty inside the reused inspector cannot be flattened into ordinary refusal',
  async (context) => {
    const current = fixture(context)
    current.refuse('ERR_TERMINAL_RELEASE', 2)
    await assert.rejects(
      applyTerminalRecovery(current.options, current.runtime),
      (error) => error instanceof TerminalRestorationError && error.code === 'release_uncertain'
    )
    assert.equal(current.events.includes('release'), false)
    assert.equal(current.events.includes('domains-close'), false)
    assert.equal(current.events.includes('native-close'), false)
  }
)

macosTest(
  'an interruption after the first unlink resumes forward without reconstructing the context',
  async (context) => {
    const current = fixture(context)
    current.interrupt()
    await assert.rejects(applyTerminalRecovery(current.options, current.runtime))
    assert.equal(existsSync(current.contextPath), false)
    assert.equal(existsSync(current.handoff), true)
    assert.equal(current.reserved(), true)
    current.resume()
    const result = await applyTerminalRecovery(current.options, current.runtime)
    assert.equal(result.outcome, 'recovered')
    assert.equal(current.events.filter((event) => event === 'consume:context.json').length, 1)
  }
)

macosTest(
  'a new same-byte handoff inode after interruption is preserved and refuses recovery',
  async (context) => {
    const current = fixture(context)
    current.interrupt()
    await assert.rejects(applyTerminalRecovery(current.options, current.runtime))
    const replacement = current.handoff + '.new'
    writeFileSync(replacement, readFileSync(current.handoff), { mode: 0o600 })
    renameSync(replacement, current.handoff)
    const before = readFileSync(current.handoff)
    current.resume()
    await assert.rejects(applyTerminalRecovery(current.options, current.runtime))
    assert.deepEqual(readFileSync(current.handoff), before)
    assert.equal(current.reserved(), true)
  }
)

macosTest('partial write-ahead intent cannot justify a missing record', async (context) => {
  const current = fixture(context)
  current.interrupt()
  await assert.rejects(applyTerminalRecovery(current.options, current.runtime))
  writeFileSync(join(current.recoveryDirectory, `${current.options.requestId}.context`), '{}', {
    mode: 0o600,
  })
  current.resume()
  await assert.rejects(applyTerminalRecovery(current.options, current.runtime))
  assert.equal(existsSync(current.handoff), true)
  assert.equal(current.reserved(), true)
})

macosTest(
  'qualification loss preserves the old records and cannot grant an install',
  async (context) => {
    const current = fixture(context)
    current.refuse()
    const before = createHash('sha256').update(readFileSync(current.contextPath)).digest('hex')
    await assert.rejects(applyTerminalRecovery(current.options, current.runtime))
    assert.equal(
      createHash('sha256').update(readFileSync(current.contextPath)).digest('hex'),
      before
    )
    assert.equal(
      current.events.some((event) => event.startsWith('consume:')),
      false
    )
  }
)

macosTest(
  'a late handoff replacement retains the barrier instead of deleting a newer transaction',
  async (context) => {
    const current = fixture(context)
    current.afterConsume(() => {
      if (!existsSync(current.contextPath) && existsSync(current.handoff))
        writeFileSync(current.handoff, '{"new":"transaction"}', { mode: 0o600 })
    })
    await assert.rejects(applyTerminalRecovery(current.options, current.runtime))
    assert.equal(readFileSync(current.handoff, 'utf8'), '{"new":"transaction"}')
    assert.equal(current.reserved(), true)
  }
)

macosTest(
  'reapplying a committed old intent cannot fence or consume a newer transaction',
  async (context) => {
    const current = fixture(context)
    const contextBytes = readFileSync(current.contextPath)
    const handoffBytes = readFileSync(current.handoff)
    await applyTerminalRecovery(current.options, current.runtime)
    writeFileSync(current.contextPath, contextBytes, { mode: 0o600 })
    writeFileSync(current.handoff, handoffBytes, { mode: 0o600 })
    await assert.rejects(applyTerminalRecovery(current.options, current.runtime))
    assert.equal(current.reserved(), false)
    assert.deepEqual(readFileSync(current.contextPath), contextBytes)
    assert.deepEqual(readFileSync(current.handoff), handoffBytes)
  }
)
