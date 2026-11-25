// Build only the pinned Electron ShipIt helper; reuse Electron's dependency frameworks.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFileSync, spawnSync } = require('node:child_process')
const { performance } = require('node:perf_hooks')
const { setTimeout: delay } = require('node:timers/promises')
const { sha256 } = require('../shared/digest.cjs')
const { fingerprint } = require('../../native/shipit/fingerprint.cjs')
const { ensureArtifact } = require('../../../../scripts/shared/artifacts.cjs')
const { SHIPIT_OVERLAYS } = require('../../native/shipit/overlays.cjs')
const { SUPPORT_UNITS } = require('../../native/shipit/compilation.cjs')

const OWNER = path.resolve(__dirname, '../../native/shipit')
const SOURCE_MANIFEST = path.join(OWNER, 'sources.json')
const DOWNLOAD_TIMEOUT_MS = 30_000
const DOWNLOAD_CONCURRENCY = 6
const MINIMUM_MACOS_VERSION = '13.0'
const ARCHITECTURES = { arm64: 'arm64', x64: 'x86_64' }
const NATIVE_CONTRACT_COMPILER = ['clang', '-arch', ARCHITECTURES[process.arch]]
const COMPILE_UNITS = [
  'NSBundle+SQRLVersionExtensions', 'NSError+SQRLVerbosityExtensions',
  'NSProcessInfo+SQRLVersionExtensions', 'RACSignal+SQRLTransactionExtensions',
  'SQRLCodeSignature', 'SQRLInstaller', 'SQRLInstallerOwnedBundle',
  'SQRLShipItRequest', 'SQRLTerminationListener',
]
const FRAMEWORKS = ['Mantle', 'ReactiveObjC', 'Foundation', 'AppKit', 'IOKit', 'Security']
const RPATHS = ['@executable_path/../..', '@executable_path/../../../..']
const TIMING_TEST_SPANS = 7
const CONTRACT_RESULT_SCHEMA = 1
const CONTRACT_TIMEOUT_MS = 60_000
const SEALED_CONTRACT_TIMEOUT_MS = 30_000
const WORKSPACE_LAUNCH_TIMEOUT_MS = 10_000
const WORKSPACE_LAUNCH_POLL_MS = 100
const VOLUME_COMMAND_TIMEOUT_MS = 60_000
// The second volume holds only the preparation test's tiny Contents/data bundles and HFS+ metadata.
const PREPARATION_VOLUME_SIZE = '16m'
const PREPARATION_CONTRACTS = {
  preparation: { units: SUPPORT_UNITS, separateVolume: true },
  readiness: { units: ['readiness.m'] },
  terminal: { units: SUPPORT_UNITS },
  publication: { units: ['cleanup.m', 'readiness.m'] },
  readonly: { units: SUPPORT_UNITS, flags: ['-DCFPreferencesSetValue=SSReadOnlyPreferenceSet', '-DCFPreferencesSynchronize=SSReadOnlyPreferenceSync'] },
  preflight: { units: SUPPORT_UNITS, external: true },
  succession: { units: SUPPORT_UNITS, flags: ['-framework', 'Security'] },
  parking: { units: SUPPORT_UNITS, external: true, flags: ['-Wno-deprecated-declarations', '-framework', 'Security', '-framework', 'ServiceManagement'], sources: ['../directory.c'] },
  retirement: { units: SUPPORT_UNITS },
}

function describeResult(result) {
  return `status=${JSON.stringify(result.status)} signal=${JSON.stringify(result.signal)} pid=${JSON.stringify(result.pid > 0 ? result.pid : null)} error=${result.error?.code || 'none'}: ${result.error?.message || ''} ${result.stderr || ''}`
}

function recordContract(directory, name, result) {
  fs.writeFileSync(
    path.join(directory, `${name}-test.log`),
    (result.stdout || '') + (result.stderr || '')
  )
  fs.writeFileSync(
    path.join(directory, `${name}-test.result.json`),
    `${JSON.stringify(
      {
        schema: CONTRACT_RESULT_SCHEMA,
        pid: result.pid > 0 ? result.pid : null,
        status: result.status,
        signal: result.signal,
        error: result.error ? { code: result.error.code, message: result.error.message } : null,
      },
      null,
      2
    )}\n`
  )
}

function command(executable, args, directory, cwd = directory) {
  const result = spawnSync(executable, args, {
    cwd, env: { ...process.env, TMPDIR: directory }, encoding: 'utf8',
  })
  if (result.error || result.status !== 0)
    throw new Error(`ShipIt command failed: ${executable}: ${describeResult(result)}`)
  return result.stdout.trim()
}

function validateTarget(platform, arch, electronVersion, expectedVersion) {
  if (platform !== 'darwin' || !Object.hasOwn(ARCHITECTURES, arch))
    throw new Error('ShipIt compilation requires a supported native macOS architecture')
  if (electronVersion !== expectedVersion)
    throw new Error('ShipIt source does not match the Electron distribution version')
}

function copyHeaders(source, destination) {
  fs.mkdirSync(destination, { recursive: true })
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const filename = path.join(source, entry.name)
    if (entry.isDirectory()) copyHeaders(filename, destination)
    else if (entry.isFile() && entry.name.endsWith('.h')) {
      const target = path.join(destination, entry.name)
      if (fs.existsSync(target) && !fs.readFileSync(target).equals(fs.readFileSync(filename)))
        throw new Error(`Conflicting ShipIt dependency header: ${entry.name}`)
      fs.copyFileSync(filename, target)
    }
  }
}

function verifyNativeTiming(directory, frameworks, headers) {
  const fixture = path.join(directory, 'timing.test.m')
  fs.copyFileSync(path.join(OWNER, 'timing.test.m'), fixture)
  const executable = path.join(directory, 'timing-test')
  command('/usr/bin/xcrun', [
    ...NATIVE_CONTRACT_COMPILER, '-fobjc-arc', '-fobjc-weak', '-Wno-deprecated-declarations',
    `-I${headers}`, `-F${frameworks}`, '-framework', 'Foundation',
    '-framework', 'ReactiveObjC', '-framework', 'AppKit',
    `-Wl,-rpath,${frameworks}`, '-o', executable, fixture,
  ], directory)
  const result = spawnSync(executable, [], { encoding: 'utf8', env: { ...process.env, TMPDIR: directory } })
  recordContract(directory, 'timing', result)
  if (result.error || result.status !== 0) throw new Error(`ShipIt native timing contract failed: ${describeResult(result)}`)
  const events = [...result.stderr.matchAll(/id=(\d+) stage=([\w-]+) event=(start|end)(?: result=(\w+))?/g)]
  const starts = events.filter(event => event[3] === 'start')
  const ends = events.filter(event => event[3] === 'end')
  if (starts.length !== TIMING_TEST_SPANS || ends.length !== starts.length ||
      new Set(starts.map(event => event[1])).size !== starts.length ||
      starts.some(start => ends.filter(end => end[1] === start[1]).length !== 1) ||
      ends.find(event => event[2] === 'error')?.[4] !== 'error' ||
      ends.find(event => event[2] === 'dispose')?.[4] !== 'disposed')
    throw new Error('ShipIt native timing events violate subscription/terminal contracts')
  for (const [stage, marker] of [['terminal', 'DOWNSTREAM_TERMINAL'], ['value', 'DOWNSTREAM_NEXT']]) {
    const end = result.stderr.indexOf(`stage=${stage} event=end`)
    const downstream = result.stderr.indexOf(marker)
    if (end < 0 || downstream < 0 || end >= downstream)
      throw new Error('ShipIt timing includes synchronous downstream work')
  }
}

function verifyAdmission(directory, frameworks, headers) {
  const executable = path.join(directory, 'admission-test')
  command('/usr/bin/xcrun', [
    ...NATIVE_CONTRACT_COMPILER, '-fobjc-arc', '-fobjc-weak', '-Werror', '-Wno-deprecated-declarations',
    `-I${headers}`, `-I${OWNER}`, `-F${frameworks}`, '-framework', 'Foundation',
    '-framework', 'ReactiveObjC', `-Wl,-rpath,${frameworks}`,
    '-o', executable, path.join(OWNER, 'admission.test.m'),
  ], directory)
  const result = spawnSync(executable, [], {
    cwd: directory, encoding: 'utf8', env: { ...process.env, TMPDIR: directory },
  })
  recordContract(directory, 'admission', result)
  if (result.error || result.status !== 0) throw new Error(`ShipIt admission contract failed: ${describeResult(result)}`)
}

function verifyCleanup(directory) {
  for (const name of ['cleanup', 'path']) {
    const fixture = path.join(directory, `${name}.test.m`)
    fs.copyFileSync(path.join(OWNER, `${name}.test.m`), fixture)
    const executable = path.join(directory, `${name}-test`)
    command('/usr/bin/xcrun', [...NATIVE_CONTRACT_COMPILER, '-fobjc-arc', '-fblocks', '-framework', 'Foundation',
      path.join(directory, 'cleanup.m'), path.join(directory, 'preparation.m'), path.join(directory, 'readiness.m'), fixture, '-o', executable], directory)
    const result = spawnSync(executable, [path.join(directory, `${name}-fixture`)], {
      encoding: 'utf8', env: { ...process.env, TMPDIR: directory },
    })
    recordContract(directory, name, result)
    if (result.error || result.status !== 0) throw new Error(`ShipIt ${name} contract failed: ${describeResult(result)}`)
  }
}

function verifyBinding(directory, frameworks, headers, source) {
  const executable = path.join(directory, 'binding-test')
  command('/usr/bin/xcrun', [...NATIVE_CONTRACT_COMPILER, '-fobjc-arc', '-fblocks', '-Wno-deprecated-declarations',
    `-I${headers}`, `-I${OWNER}`, `-I${path.join(source, 'Squirrel')}`, `-F${frameworks}`,
    '-framework', 'Foundation', '-framework', 'Mantle', '-framework', 'ReactiveObjC',
    `-Wl,-rpath,${frameworks}`, path.join(source, 'Squirrel', 'SQRLShipItRequest.m'),
    path.join(OWNER, 'cleanup.m'), path.join(OWNER, 'preparation.m'), path.join(OWNER, 'readiness.m'), path.join(OWNER, 'binding.test.m'), '-o', executable], directory)
  const result = spawnSync(executable, [path.join(directory, 'binding-fixture')], {
    cwd: directory, encoding: 'utf8', env: { ...process.env, TMPDIR: directory },
  })
  recordContract(directory, 'binding', result)
  if (result.error || result.status !== 0) throw new Error(`ShipIt binding contract failed: ${describeResult(result)}`)
}

function compileContractTest(directory, compiler, sources, squirrel, frameworks, name, extraFlags = []) {
  const executable = path.join(directory, `${name}-test`)
  command('/usr/bin/xcrun', [...compiler, ...extraFlags, '-UNDEBUG', `-I${path.join(squirrel, 'Squirrel')}`,
    `-Wl,-rpath,${frameworks}`, '-o', executable, ...sources, path.join(OWNER, `${name}.test.m`)], directory)
  return executable
}

function verifyRelaunch(directory, compiler, sources, squirrel, frameworks) {
  const executable = compileContractTest(directory, compiler, sources, squirrel, frameworks, 'relaunch')
  const fixtures = path.join(directory, 'relaunch-fixture')
  const run = (mode, root) => {
    const result = spawnSync(executable, [mode, root], {
      cwd: directory, encoding: 'utf8', timeout: CONTRACT_TIMEOUT_MS, env: { ...process.env, TMPDIR: directory },
    })
    recordContract(directory, `relaunch-${mode}`, result)
    const launched = mode === 'authorized' || mode === 'replay'
    const expectedStatus = mode === 'mismatch' ? 1 : 0
    const expectedTerminalFailure = mode !== 'mismatch'
    if (result.error || result.status !== expectedStatus ||
        fs.existsSync(path.join(root, 'launched')) !== launched ||
        result.stderr.includes('[shipit-admission] event=terminal-failure') !== expectedTerminalFailure)
      throw new Error(`ShipIt relaunch ${mode} contract failed: ${describeResult(result)}`)
  }
  // Replay the consumed authorization against the same helper, journal and launch marker.
  const authorized = path.join(fixtures, 'authorized')
  run('authorized', authorized)
  run('replay', authorized)
  for (const mode of ['cancel', 'mismatch']) run(mode, path.join(fixtures, mode))
}

async function verifySealedInstallation(directory, compiler, sources, squirrel, frameworks, workspace) {
  const preferences = ['CopyValue', 'SetValue', 'Synchronize', 'GetAppIntegerValue']
    .map(name => `-DCFPreferences${name}=SSFixture${name}`)
  const executable = compileContractTest(directory, compiler, sources, squirrel, frameworks, 'sealed', preferences)
  const template = path.join(directory, 'sealed-template', 'Fixture.app')
  const contents = path.join(template, 'Contents')
  for (const child of ['MacOS', 'Resources', 'Frameworks']) fs.mkdirSync(path.join(contents, child), { recursive: true })
  const framework = path.join(contents, 'Frameworks', 'Squirrel.framework')
  const copy = (from, to) => fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true })
  copy(path.join(frameworks, 'Squirrel.framework'), framework)
  fs.copyFileSync(executable, path.join(framework, 'Resources', 'ShipIt'))
  fs.copyFileSync(executable, path.join(contents, 'MacOS', 'Fixture'))
  fs.writeFileSync(path.join(contents, 'Resources', 'sealed.txt'), '')
  fs.writeFileSync(path.join(contents, 'Resources', 'other.txt'), 'original')
  const plist = path.join(contents, 'Info.plist')
  fs.writeFileSync(plist, JSON.stringify({
    CFBundleName: 'Fixture', CFBundleExecutable: 'Fixture', CFBundlePackageType: 'APPL',
    CFBundleIdentifier: 'org.scholarseed.test.sealed', CFBundleVersion: '1',
    CFBundleShortVersionString: '1.0', LSBackgroundOnly: true,
  }))
  // plutil preserves the JSON boolean type for Launch Services' LSBackgroundOnly key.
  command('/usr/bin/plutil', ['-convert', 'xml1', plist], directory)
  // Seal the modified framework first so the app signature covers the final nested signature.
  for (const item of [framework, template])
    command('/usr/bin/codesign', ['--force', '--sign', '-', item], directory)
  const verify = application => command('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--all-architectures', application], directory)
  verify(template)
  for (const scenario of ['rebuild', 'busy-cleanup', 'damaged-source', 'mixed', 'added', 'altered', 'cancel']) {
    const root = path.join(directory, `sealed-${scenario}`)
    for (const child of ['download', 'CandidatePreparation', 'DeferredCleanup'])
      fs.mkdirSync(path.join(root, child), { recursive: true, mode: 0o700 })
    const target = path.join(root, 'Fixture.app')
    copy(template, target)
    copy(template, path.join(root, 'download', 'Fixture.app'))
    const previous = fs.statSync(target).ino
    const modes = scenario === 'damaged-source' ? [scenario, 'replay', 'replay'] : [scenario]
    for (const [attempt, mode] of modes.entries()) {
      const result = spawnSync(executable, [mode, root], {
        cwd: directory, env: { ...process.env, TMPDIR: root, SHIPIT_TEST_WORKSPACE: workspace ? '1' : '0' },
        encoding: 'utf8', timeout: SEALED_CONTRACT_TIMEOUT_MS,
      })
      const receipt = `sealed-${scenario}-${attempt + 1}`
      try {
        recordContract(directory, receipt, result)
        if (result.error || result.status !== 0) throw new Error(describeResult(result))
        // Only a missing sealed resource permits one rebuild and a second full signature check.
        const rebuilt = [...result.stderr.matchAll(/\[shipit-preparation\] event=candidate-rebuilt/g)].length
        const expectReplacement = mode === 'rebuild' || mode === 'busy-cleanup'
        const expectedRebuilds = expectReplacement || mode === 'damaged-source' ? 1 : 0
        if (rebuilt !== expectedRebuilds) throw new Error(`Expected ${expectedRebuilds} rebuilds, observed ${rebuilt}`)
        const signatures = [...result.stderr.matchAll(/stage=verify-signature event=end result=(\w+)/g)].map(match => match[1])
        const expected = mode === 'replay' || mode === 'cancel' ? [] : ['error']
        if (expectedRebuilds) expected.push(expectReplacement ? 'success' : 'error')
        if (signatures.join(',') !== expected.join(',')) throw new Error(`Unexpected signature results: ${signatures.join(',')}`)
        const current = fs.statSync(target).ino
        const targetReplaced = current !== previous
        if (targetReplaced !== expectReplacement) throw new Error('Unexpected installed target')
        if (mode === 'busy-cleanup' &&
            (!result.stderr.includes('event=superseded-directory-retained') ||
             !result.stderr.includes('event=retired'))) throw new Error('Superseded directory cleanup was not deferred and retired')
        await verifySealedLaunch(root, mode, target, current, workspace ? result.stderr : undefined)
        verify(target)
      } catch (error) {
        throw new Error(`ShipIt ${receipt} (${mode}) failed: ${error.message}`, { cause: error })
      }
    }
  }
}

async function verifySealedLaunch(root, mode, target, inode, workspaceLog) {
  const launchFile = path.join(root, 'launches.jsonl')
  if (workspaceLog !== undefined) {
    const expected = mode === 'cancel' || mode === 'replay' ? 0 : 1
    const launches = [...workspaceLog.matchAll(/Successfully launched application at/g)].length
    if (launches !== expected) throw new Error(`Expected ${expected} successful NSWorkspace launches, observed ${launches}`)
    if (expected) {
      // Launch Services may return before the application has written its receipt.
      const deadline = performance.now() + WORKSPACE_LAUNCH_TIMEOUT_MS
      while (!fs.statSync(launchFile, { throwIfNoEntry: false })?.size && performance.now() < deadline)
        await delay(WORKSPACE_LAUNCH_POLL_MS)
    }
  }
  let contents
  try {
    contents = fs.readFileSync(launchFile, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    if (mode === 'cancel') return
    throw new Error(`ShipIt sealed ${mode} has no application launch record at ${launchFile}`, { cause: error })
  }
  if (mode === 'cancel') throw new Error('ShipIt reopened the application without authorization')
  const launched = contents.trim().split('\n').map(line => JSON.parse(line))
  if (launched.length !== 1 || launched[0].inode !== inode || launched[0].application !== target ||
      !launched[0].pid || launched[0].version !== '1.0')
    throw new Error(`ShipIt sealed ${mode} launched an unexpected application`)
}

function withPreparationVolume(directory, run) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(directory), 'preparation-volume-'))
  const image = path.join(root, 'fixture.dmg')
  const mount = path.join(root, 'mount')
  fs.mkdirSync(mount, { mode: 0o700 })
  const sourceDevice = fs.statSync(root).dev
  const hdiutil = args => execFileSync('/usr/bin/hdiutil', args, { timeout: VOLUME_COMMAND_TIMEOUT_MS, stdio: 'pipe' })
  const mounted = () => {
    const entry = fs.statSync(mount, { throwIfNoEntry: false })
    return entry && entry.dev !== sourceDevice
  }
  const errors = []
  let attachAttempted = false
  try {
    hdiutil(['create', '-size', PREPARATION_VOLUME_SIZE, '-fs', 'HFS+', '-volname', 'ShipIt Preparation', image])
    attachAttempted = true
    hdiutil(['attach', '-nobrowse', '-owners', 'on', '-mountpoint', mount, image])
    if (fs.statSync(mount).dev === sourceDevice) throw new Error('ShipIt preparation requires a separate test volume')
    run(mount)
  } catch (error) {
    errors.push(error)
  }
  let detached = false
  try {
    if (mounted()) {
      hdiutil(['detach', mount])
      detached = true
    }
  } catch (error) {
    errors.push(error)
  }
  let removable = false
  try {
    // A failed attach or detach can leave a disk image attached without a mount point.
    if (mounted()) throw new Error(`Test volume is still mounted at ${mount}`)
    if (attachAttempted && !detached) {
      const inventory = hdiutil(['info', '-plist'])
      const extract = (key, type) => execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-expect', type, '-n', '-'], {
        input: inventory, timeout: VOLUME_COMMAND_TIMEOUT_MS, encoding: 'utf8',
      })
      // Other images may contain plist data fields that cannot be converted to JSON.
      const count = extract('images', 'array')
      if (!/^\d+$/.test(count)) throw new Error('Invalid disk image count in hdiutil inventory')
      const target = fs.statSync(image)
      for (let index = 0; index < Number(count); index++) {
        const name = extract(`images.${index}.image-path`, 'string')
        if (!name) throw new Error('Missing disk image path in hdiutil inventory')
        const other = fs.statSync(name, { throwIfNoEntry: false })
        if (name === image || (other && other.dev === target.dev && other.ino === target.ino))
          throw new Error('Test image is still attached')
      }
    }
    removable = true
  } catch (error) {
    errors.push(new Error(`Retained ${image}. Verify the disk with hdiutil info and detach it before removing ${root}: ${error.message}`, { cause: error }))
  }
  if (removable) {
    // The mount directory and image can be removed independently once detached.
    for (const item of [mount, image, root]) {
      try {
        if (item === image) fs.rmSync(item, { force: true })
        else fs.rmdirSync(item)
      } catch (error) {
        if (error.code !== 'ENOENT') errors.push(error)
      }
    }
  }
  if (errors.length === 1) throw errors[0]
  if (errors.length > 1)
    throw new AggregateError(errors, `ShipIt preparation volume ${root}: ${errors.map(error => error.message).join('\n')}`)
}

function verifyPreparation(directory) {
  for (const [name, configuration] of Object.entries(PREPARATION_CONTRACTS)) {
    const external = configuration.external === true
    const fixture = path.join(external ? OWNER : directory, `${name}.test.m`)
    if (!external) fs.copyFileSync(path.join(OWNER, `${name}.test.m`), fixture)
    const executable = path.join(directory, `${name}-test`)
    command('/usr/bin/xcrun', [...NATIVE_CONTRACT_COMPILER, '-fobjc-arc', '-fblocks', '-Wall', '-Wextra', '-Werror',
      ...(configuration.flags || []), ...(configuration.sources || []).map(source => path.join(OWNER, source)),
      '-framework', 'Foundation', ...configuration.units.map(unit => path.join(directory, unit)), fixture, '-o', executable], directory)
    const run = (...volumes) => {
      const result = spawnSync(executable, [path.join(directory, `${name}-fixture`), ...volumes], {
        encoding: 'utf8', env: { ...process.env, TMPDIR: directory }, timeout: CONTRACT_TIMEOUT_MS,
      })
      recordContract(directory, name, result)
      if (result.error || result.status !== 0) throw new Error(`ShipIt ${name} contract failed: ${describeResult(result)}`)
    }
    if (configuration.separateVolume) withPreparationVolume(directory, run)
    else run()
  }
}

async function fetchSource(source, directory, sourceCache) {
  const extracted = path.join(directory, source.name)
  fs.mkdirSync(extracted)
  let next = 0
  const results = await Promise.allSettled(Array.from({ length: DOWNLOAD_CONCURRENCY }, async () => {
    while (next < source.files.length) {
      const entry = source.files[next++]
      if (!/^[a-f0-9]{64}$/.test(entry.sha256) || path.isAbsolute(entry.path) || entry.path.split('/').includes('..'))
        throw new Error('Invalid pinned ShipIt source entry')
      const target = path.join(extracted, entry.path)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      const cached = path.join(sourceCache, source.name, entry.path)
      if (!fs.existsSync(cached)) {
        await ensureArtifact(cached, {
          url: `https://raw.githubusercontent.com/${source.repository}/${source.commit}/${entry.path}`,
          sha256: entry.sha256, bytes: entry.bytes,
        }, { timeoutMs: DOWNLOAD_TIMEOUT_MS })
      }
      if (await sha256(cached) !== entry.sha256)
        throw new Error(`ShipIt source cache digest mismatch: ${source.name}/${entry.path}`)
      fs.copyFileSync(cached, target)
      if (await sha256(target) !== entry.sha256)
        throw new Error(`ShipIt source digest mismatch: ${source.name}/${entry.path}`)
    }
  }))
  const failures = results.filter(result => result.status === 'rejected').map(result => result.reason)
  if (failures.length) throw new AggregateError(failures, 'ShipIt source preparation failed')
  return extracted
}

async function buildShipIt({ directory, electronDist, arch, sourceCache }) {
  const manifestBytes = fs.readFileSync(SOURCE_MANIFEST)
  const manifest = JSON.parse(manifestBytes)
  const version = fs.readFileSync(path.join(electronDist, 'version'), 'utf8').trim()
  validateTarget(process.platform, arch, version, manifest.electronVersion)
  if (arch !== process.arch) throw new Error('ShipIt cross-architecture compilation is unsupported')
  fs.mkdirSync(directory, { recursive: true })
  const output = directory
  sourceCache = sourceCache || path.join(directory, 'sources')
  directory = fs.mkdtempSync(path.join(directory, 'build-'))
  const frameworks = path.join(electronDist, 'Electron.app', 'Contents', 'Frameworks')
  const dependencies = {}
  for (const source of manifest.sources)
    dependencies[source.name] = await fetchSource(source, directory, sourceCache)
  const headers = path.join(directory, 'headers')
  copyHeaders(path.join(dependencies.reactive, 'ReactiveObjC'), path.join(headers, 'ReactiveObjC'))
  copyHeaders(path.join(dependencies.mantle, 'Mantle'), path.join(headers, 'Mantle'))
  const patch = path.join(directory, 'timing.patch')
  const header = path.join(directory, 'timing.h')
  fs.copyFileSync(path.join(OWNER, 'timing.patch'), patch)
  fs.copyFileSync(path.join(OWNER, 'timing.h'), header)
  command('/usr/bin/patch', ['--batch', '--fuzz=0', '-p1', '-i', patch], directory, dependencies.squirrel)
  const overlays = {}
  for (const name of SHIPIT_OVERLAYS) {
    const filename = path.join(directory, name)
    fs.copyFileSync(path.join(OWNER, name), filename)
    overlays[name] = await sha256(filename)
  }
  command('/usr/bin/patch', ['--batch', '--fuzz=0', '-p1', '-i', path.join(directory, 'cleanup.patch')], directory, dependencies.squirrel)
  command('/usr/bin/patch', ['--batch', '--fuzz=0', '-p1', '-i', path.join(directory, 'preparation.patch')], directory, dependencies.squirrel)
  command('/usr/bin/patch', ['--batch', '--fuzz=0', '-p1', '-i', path.join(directory, 'admission.patch')], directory, dependencies.squirrel)
  for (const name of ['binding.patch', 'authorization.patch', 'recovery.patch', 'metadata.patch'])
    command('/usr/bin/patch', ['--batch', '--fuzz=0', '-p1', '-i', path.join(directory, name)], directory, dependencies.squirrel)
  const executable = path.join(directory, 'ShipIt')
  const compiler = [
    'clang', '-arch', ARCHITECTURES[arch], `-mmacosx-version-min=${MINIMUM_MACOS_VERSION}`,
    '-O2', '-DNDEBUG',
    '-fobjc-arc', '-fobjc-weak', '-Wno-deprecated-declarations', '-Wno-block-capture-autoreleasing',
    `-I${headers}`, `-I${path.join(dependencies.reactive, 'ReactiveObjC', 'extobjc')}`,
    `-I${directory}`, `-F${frameworks}`,
    ...FRAMEWORKS.flatMap(name => ['-framework', name]),
    ...RPATHS.map(value => `-Wl,-rpath,${value}`),
  ]
  const sources = [
    ...COMPILE_UNITS.map(name => path.join(dependencies.squirrel, 'Squirrel', `${name}.m`)),
    path.join(directory, 'cleanup.m'), path.join(directory, 'preparation.m'), path.join(directory, 'readiness.m'),
  ]
  command('/usr/bin/xcrun', [...compiler, '-o', executable, ...sources, path.join(dependencies.squirrel, 'Squirrel', 'ShipIt-main.m')], directory)
  command('/usr/bin/codesign', ['--force', '--sign', '-', executable], directory)
  verifyNativeTiming(directory, frameworks, headers)
  verifyAdmission(directory, frameworks, headers)
  verifyBinding(directory, frameworks, headers, dependencies.squirrel)
  verifyRelaunch(directory, compiler, sources, dependencies.squirrel, frameworks)
  await verifySealedInstallation(directory, compiler, sources, dependencies.squirrel, frameworks, process.env.SHIPIT_TEST_WORKSPACE === '1')
  verifyCleanup(directory)
  verifyPreparation(directory)
  const licenses = []
  for (const source of manifest.sources) {
    const filename = path.join(directory, `${source.name}-LICENSE`)
    fs.copyFileSync(path.join(dependencies[source.name], source.license), filename)
    licenses.push({ name: source.name, path: filename, sha256: await sha256(filename) })
  }
  const metadata = {
    schema: 1, electronVersion: version, arch, executable,
    sha256: await sha256(executable), executableDigest: fingerprint(executable),
    sources: manifest.sources.map(({ name, commit, files }) => ({
      name, commit, sha256: createHash('sha256').update(JSON.stringify(files)).digest('hex'),
    })),
    sourceManifestSha256: createHash('sha256').update(manifestBytes).digest('hex'),
    patchSha256: await sha256(patch), headerSha256: await sha256(header), licenses,
    overlays,
    compiler: command('/usr/bin/xcrun', ['clang', '--version'], directory),
    sdk: command('/usr/bin/xcrun', ['--show-sdk-version'], directory),
  }
  fs.writeFileSync(path.join(output, 'metadata.json'), `${JSON.stringify(metadata, null, 2)}\n`)
  return metadata
}

module.exports = { buildShipIt, validateTarget, command, copyHeaders, fetchSource, verifyAdmission, verifyBinding }
