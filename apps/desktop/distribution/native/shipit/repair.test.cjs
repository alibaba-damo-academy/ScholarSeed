const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { execFileSync, spawn, spawnSync } = require('node:child_process')
const { once } = require('node:events')
const test = require('node:test')

const { EBUSY, ESTALE } = os.constants.errno
const ORPHAN_OBSERVATION_ATTEMPTS = 5
const library = process.env.SCHOLARSEED_REPAIR_LIBRARY
const fixtureLibrary = process.env.SCHOLARSEED_REPAIR_FIXTURE_LIBRARY
if (process.platform !== 'darwin' || !library || !fixtureLibrary)
  throw new Error('Native repair tests require both the shipped Darwin repair.node and isolated fixture')
const production = require(library)
const repair = require(fixtureLibrary)
const runMappingsIntegration = process.env.SCHOLARSEED_REPAIR_MAPPINGS_INTEGRATION === '1'
const contract = runMappingsIntegration ? () => {} : test
const integration = runMappingsIntegration ? test : () => {}

function qualify(config, implementation = repair) {
  try {
    return implementation.open(JSON.stringify(config))
  } catch (error) {
    error.message = `${error.code} systemCode=${error.systemCode}`
    throw error
  }
}

function observeInactiveOrphan(config, inspect = (proof) => proof) {
  for (let attempt = 1; ; attempt++) {
    let holder
    let proof
    try {
      holder = qualify(config)
      proof = JSON.parse(holder.observe()).proof
    } catch (error) {
      holder?.close()
      if (
        attempt === ORPHAN_OBSERVATION_ATTEMPTS ||
        error.code !== 'ERR_TERMINAL_OBSERVATION' ||
        error.systemCode !== EBUSY
      )
        throw error
      continue
    }
    try {
      return inspect(proof, holder)
    } finally {
      holder.close()
    }
  }
}

function fixture(context, bundleId = 'com.scholarseed.desktop') {
  repair.processScope([], 0)
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'native-repair-'))
  context.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const directory = (value) => {
    fs.mkdirSync(value, { recursive: true, mode: 0o700 })
    return value
  }
  const bundle = (value) => {
    directory(path.join(value, 'Contents'))
    return value
  }
  const identity = (value) => {
    const metadata = fs.lstatSync(value)
    return { dev: metadata.dev, ino: metadata.ino, uid: metadata.uid }
  }
  const capture = (value, contents = true) => ({
    path: value,
    parent: identity(path.dirname(value)),
    item: identity(value),
    ...(contents ? { contents: identity(path.join(value, 'Contents')) } : {}),
  })
  const cache = path.join(root, 'cache', `${bundleId}.ShipIt`)
  const source = bundle(path.join(cache, 'update.new', 'ScholarSeed.app'))
  const oldSource = bundle(path.join(cache, 'update.old', 'ScholarSeed.app'))
  const target = bundle(path.join(root, 'installed', 'ScholarSeed.app'))
  const owned = directory(path.join(root, 'shipit-candidate.fixture'))
  const candidate = bundle(path.join(owned, 'ScholarSeed.app'))
  const preparation = directory(path.join(root, 'preparation'))
  const cleanup = directory(path.join(root, 'cleanup'))
  const roots = ['home', 'profile', 'workspace'].map((name) => directory(path.join(root, name)))
  const binding = (character) => ({
    schema: 1,
    requestId: character.repeat(64),
    sha512: 'b'.repeat(128),
    size: 1,
    candidate: character,
  })
  const targetCapture = capture(target)
  const journal = {
    schema: '1',
    record: {
      source: capture(oldSource),
      target: targetCapture,
      directory: capture(owned, false),
      candidate: capture(candidate),
      attempts: 1,
      state: 'ready',
      binding: binding('a'),
      failure: { code: 60, target: targetCapture },
    },
  }
  fs.rmSync(path.dirname(oldSource), { recursive: true })
  fs.rmSync(owned, { recursive: true })
  fs.renameSync(target, `${target}.old`)
  bundle(target)
  const journalPath = path.join(preparation, 'journal.plist')
  execFileSync('/usr/bin/plutil', ['-convert', 'binary1', '-o', journalPath, '-'], {
    input: JSON.stringify(journal),
  })
  fs.chmodSync(journalPath, 0o600)
  const cleanupJournal = path.join(cleanup, 'journal.plist')
  execFileSync('/usr/bin/plutil', ['-convert', 'binary1', '-o', cleanupJournal, '-'], {
    input: JSON.stringify({ schema: '1', records: [] }),
  })
  fs.chmodSync(cleanupJournal, 0o600)
  for (const owner of [preparation, cleanup])
    fs.writeFileSync(path.join(owner, 'lock'), '', { mode: 0o600 })
  const state = path.join(cache, 'ShipItState.plist')
  fs.writeFileSync(
    state,
    JSON.stringify({
      binding: binding('c'),
      bundleIdentifier: bundleId,
      updateBundleURL: pathToFileURL(source).href,
      targetBundleURL: pathToFileURL(target).href,
      installationAuthorized: false,
      launchAfterInstallation: false,
      useUpdateBundleName: true,
    }),
    { mode: 0o600 }
  )
  const config = {
    schema: 1,
    mode: 'orphan',
    preparation,
    cleanup,
    source,
    target,
    state,
    binding: binding('c'),
    selection: {
      schema: 1,
      paths: roots,
      identities: roots.map((value) => {
        const metadata = fs.statSync(value, { bigint: true })
        return `posix:${metadata.dev.toString(16).padStart(16, '0')}:${metadata.ino.toString(16).padStart(16, '0')}`
      }),
    },
  }
  return { config, journalPath, state, preparation, journal, capture }
}

contract('Desktop can abandon an intact legacy request from inside its own app without allowing a missing copy', context => {
  const bundleId = 'com.scholarseed.contract.abandon'
  const { config, journalPath, journal, capture } = fixture(context, bundleId)
  const { target } = config
  const executable = path.join(target, 'Contents/MacOS/Desktop')
  fs.mkdirSync(path.dirname(executable), { recursive: true })
  fs.copyFileSync(process.execPath, executable)
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', path.join(target, 'Contents/Info.plist'), '-'], {
    input: JSON.stringify({ CFBundleIdentifier: bundleId, CFBundleExecutable: 'Desktop', CFBundlePackageType: 'APPL' }),
  })
  const { selection: _selection, ...abandon } = config
  abandon.mode = 'abandon'
  const publisher = spawnSync('/usr/bin/true')
  assert.equal(publisher.status, 0)
  abandon.publisher = publisher.pid
  const record = journal.record
  fs.mkdirSync(record.directory.path, { mode: 0o700 })
  Object.assign(record, { source: capture(config.source), target: capture(target),
    binding: config.binding, terminalVersion: '1', directory: capture(record.directory.path, false) })
  fs.mkdirSync(path.join(record.candidate.path, 'Contents'), { recursive: true, mode: 0o700 })
  record.candidate = capture(record.candidate.path)
  delete record.failure
  execFileSync('/usr/bin/plutil', ['-convert', 'binary1', '-o', journalPath, '-'], { input: JSON.stringify(journal) })
  fs.chmodSync(journalPath, 0o600)
  const moved = record.candidate.path + '.moved'
  fs.renameSync(record.candidate.path, moved)
  // Exercise the exported bridge with a real bundle and kernel-reported caller image.
  const invoke = (missing) => execFileSync(executable, ['-e', `
    const assert = require('node:assert/strict')
    const repair = require(process.argv[1])
    repair.processScope([], 0)
    const abandon = () => repair.abandonPreparation(process.argv[2])
    const { ESTALE, EBUSY } = require('node:os').constants.errno
    if (process.argv[3] === 'missing') {
      assert.throws(abandon, { code: 'ERR_TERMINAL_ABANDON', systemCode: ESTALE })
    } else {
      // A second launch of the same main executable must still block recovery.
      const other = require('node:child_process').spawn(process.execPath,
        ['-e', 'process.send(true); setTimeout(() => process.exit(1), 5000)'],
        { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
      other.once('message', () => {
        try {
          repair.processScope([other.pid], 0)
          assert.throws(abandon, { code: 'ERR_TERMINAL_ABANDON', systemCode: EBUSY })
        } finally { other.kill() }
      })
      other.once('exit', (_code, signal) => {
        assert.equal(signal, 'SIGTERM')
        repair.processScope([], 0)
        assert.equal(abandon(), true)
      })
    }
  `, fixtureLibrary, JSON.stringify(abandon), missing ? 'missing' : 'intact'], { timeout: 15000 })
  invoke(true)
  fs.renameSync(moved, record.candidate.path)
  invoke(false)
  const ack = path.join(path.dirname(config.source), '.scholarseed-prepare.plist')
  const cancelled = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', ack]))
  assert.equal(cancelled.code, os.constants.errno.ECANCELED)
  assert.deepEqual(cancelled.binding, config.binding)
})

contract('retry needs terminal publication and an idle ShipIt while the restored app can run', async (context) => {
  const { config, journalPath, journal, capture } = fixture(context, 'com.scholarseed.contract.restored')
  const { selection: _selection, ...retry } = { ...config, mode: 'retry' }
  const record = journal.record
  fs.mkdirSync(path.join(record.candidate.path, 'Contents'), { recursive: true, mode: 0o700 })
  Object.assign(record, {
    source: capture(retry.source),
    target: capture(retry.target),
    directory: capture(record.directory.path, false),
    candidate: capture(record.candidate.path),
    binding: retry.binding,
    terminalVersion: '1',
    failure: { target: capture(retry.target), code: 60 },
  })
  const request = JSON.parse(fs.readFileSync(retry.state))
  request.installationAuthorized = true
  request.launchAfterInstallation = true
  fs.writeFileSync(retry.state, JSON.stringify(request))
  const acknowledgement = path.join(path.dirname(retry.source), '.scholarseed-prepare.plist')
  const plist = (filename, value) => {
    execFileSync('/usr/bin/plutil', ['-convert', 'binary1', '-o', filename, '-'], {
      input: JSON.stringify(value),
    })
    fs.chmodSync(filename, 0o600)
  }
  plist(acknowledgement, {
    schema: 1,
    ready: false,
    code: 60,
    source: capture(retry.source, false),
    target: capture(retry.target, false),
    binding: retry.binding,
  })
  record.binding = { ...retry.binding, requestId: 'e'.repeat(64) }
  plist(journalPath, journal)
  assert.throws(() => qualify(retry), { code: 'ERR_TERMINAL_OTHER_REQUEST' })
  record.binding = retry.binding
  plist(journalPath, journal)
  assert.throws(() => qualify(retry), { code: 'ERR_TERMINAL_MISSING_PUBLICATION' })
  record.failure.publication = {
    schema: '1',
    source: record.source,
    target: record.target,
    failureTarget: record.failure.target,
    binding: record.binding,
    code: record.failure.code,
    candidate: record.candidate,
    directory: record.directory,
  }
  plist(journalPath, journal)
  const restored = { ...config, mode: 'restored' }
  const original = [retry.state, journalPath, acknowledgement].map(filename => fs.readFileSync(filename))
  const repairHolder = qualify(restored)
  try {
    assert.equal(JSON.parse(repairHolder.observe()).proof.kind, 'terminal-failure-observation')
    assert.equal(Object.hasOwn(repairHolder, 'repair'), false)
    request.installationAuthorized = false
    request.launchAfterInstallation = false
    fs.writeFileSync(retry.state, JSON.stringify(request))
    assert.throws(() => repairHolder.observe(), { code: 'ERR_TERMINAL_OBSERVATION' })
  } finally {
    repairHolder.close()
  }
  assert.throws(() => qualify(restored), { code: 'ERR_TERMINAL_OBSERVATION' })
  fs.writeFileSync(retry.state, original[0])
  const automaticHolder = qualify({ ...restored, automatic: true })
  automaticHolder.close()
  assert.deepEqual([retry.state, journalPath, acknowledgement].map(filename => fs.readFileSync(filename)), original)
  fs.renameSync(acknowledgement, acknowledgement + '.retained')
  assert.throws(() => qualify(restored), { code: 'ERR_TERMINAL_OBSERVATION' })
  fs.renameSync(acknowledgement + '.retained', acknowledgement)
  await withNodeImage(path.join(retry.target, 'Contents', 'MacOS'), 'ScholarSeed', async (application) => {
    repair.processScope([application.pid], 0)
    assert.throws(() => qualify(restored), { code: 'ERR_TERMINAL_OBSERVATION' })
    const holder = qualify(retry)
    try {
      const { proof } = JSON.parse(holder.observe())
      assert.equal(proof.kind, 'terminal-failure-observation')
      assert.deepEqual(proof.binding, retry.binding)
      assert.equal(Object.hasOwn(holder, 'repair'), false)
      assert.throws(() => qualify(retry), { code: 'ERR_TERMINAL_BUSY' })
    } finally {
      holder.close()
    }
    await withNodeImage(path.join(record.candidate.path, 'Contents', 'MacOS'), 'ShipIt', (helper) => {
      repair.processScope([application.pid, helper.pid], 0)
      assert.throws(() => qualify(retry), { code: 'ERR_TERMINAL_OBSERVATION' })
    })
  })
  assert.throws(() => qualify(restored, production), { code: 'ERR_TERMINAL_OBSERVATION' })
})

contract('shipped repair library exposes no process-scope or fault-injection controls', (context) => {
  assert.deepEqual(Object.getOwnPropertyNames(production), [
    'open', 'observedLaunch', 'rootFailureReceipt', 'privilegedPreparation', 'preparationJobAbsent', 'abandonPreparation', 'supportsInstallAdmission', 'commitPrimary', 'commitSuccessor', 'prepareSuccessor', 'prepareInteractiveSuccessor', 'installSuccessor', 'disposeSuccessor',
  ])
  assert.throws(() => production.abandonPreparation('{}'), { code: 'ERR_TERMINAL_ARGUMENT' })
  assert.equal(production.privilegedPreparation('{}'), false)
  assert.equal(production.preparationJobAbsent('{}'), false)
  const unusedBundle = `org.scholarseed.contract-cancel-${process.pid}`
  assert.equal(production.preparationJobAbsent(JSON.stringify({
    bundle: unusedBundle, state: `/fixture/${unusedBundle}.ShipIt/ShipItState.plist`,
  })), true)
  assert.equal(production.supportsInstallAdmission(), false)
  assert.equal(production.rootFailureReceipt(-1), false)
  assert.equal(production.rootFailureReceipt(1.5), false)
  assert.notEqual(fs.realpathSync(library), fs.realpathSync(fixtureLibrary))
  assert.notEqual(path.dirname(fs.realpathSync(library)), path.dirname(fs.realpathSync(fixtureLibrary)))
  const current = fixture(context)
  for (const extra of [{ processScope: [] }, { mappingDenials: 0 }]) {
    assert.throws(() => qualify({ ...current.config, ...extra }, production),
      (error) => error.code === 'ERR_TERMINAL_ARGUMENT')
  }
})

contract('interactive successor requires its own framework selector and stays unready until completion', () => {
  const url = `http://127.0.0.1:1/${'a'.repeat(64)}/feed`
  const callback = () => assert.fail('Unexpected completion')
  const legacy = process.env.SCHOLARSEED_FIXTURE_LEGACY_SUCCESSOR
  try {
    process.env.SCHOLARSEED_FIXTURE_LEGACY_SUCCESSOR = '1'
    assert.equal(repair.supportsInstallAdmission(), false)
    assert.throws(() => repair.prepareInteractiveSuccessor(url, true, callback), {
      code: 'ERR_UPDATE_SUCCESSOR', message: 'The running Squirrel framework does not support another update candidate',
    })
    delete process.env.SCHOLARSEED_FIXTURE_LEGACY_SUCCESSOR
    assert.equal(repair.supportsInstallAdmission(), true)
    const binding = JSON.stringify({ schema: 1, requestId: 'a'.repeat(64), sha512: 'b'.repeat(128), size: 1, candidate: 'contract' })
    const expired = new Error('grant expired')
    assert.throws(() => repair.commitPrimary(binding, () => { throw expired }), (error) => error === expired)
    let granted = 0
    repair.commitPrimary(binding, () => granted++)
    assert.equal(granted, 1)
    for (const alternate of [false, true]) {
      const handle = repair.prepareInteractiveSuccessor(url, alternate, callback)
      try {
        assert.throws(() => repair.installSuccessor(handle), {
          code: 'ERR_UPDATE_SUCCESSOR', message: 'Update candidate is not ready',
        })
      } finally {
        repair.disposeSuccessor(handle)
      }
    }
  } finally {
    if (legacy === undefined) delete process.env.SCHOLARSEED_FIXTURE_LEGACY_SUCCESSOR
    else process.env.SCHOLARSEED_FIXTURE_LEGACY_SUCCESSOR = legacy
  }
})

contract('the grant bridge distinguishes interruptions before admission from refusals and uncertain publication', () => {
  let admissions = 0
  const commit = (candidate) => repair.commitPrimary(JSON.stringify({
    schema: 1, requestId: 'a'.repeat(64), sha512: 'b'.repeat(128), size: 1, candidate,
  }), () => { admissions++ })
  assert.throws(() => commit('disk-full-before-admission'), { code: 'ENOSPC' })
  assert.throws(() => commit('interrupted-before-admission'), {
    code: 'ERR_UPDATE_GRANT_UNAVAILABLE', systemCode: os.constants.errno.EINTR,
  })
  for (const candidate of ['changed-before-admission', 'denied-before-admission']) {
    assert.throws(() => commit(candidate), { code: 'ERR_UPDATE_SUCCESSOR' })
  }
  assert.equal(admissions, 0)
  assert.throws(() => commit('disk-full-after-admission'), { code: 'ERR_UPDATE_SUCCESSOR' })
  assert.throws(() => commit('interrupted-after-admission'), { code: 'ERR_UPDATE_SUCCESSOR' })
  assert.equal(admissions, 2)
})

contract('framework grant exceptions reach JavaScript and preserve pending admission errors', () => {
  const commit = (candidate, admit) => repair.commitPrimary(JSON.stringify({
    schema: 1, requestId: 'a'.repeat(64), sha512: 'b'.repeat(128), size: 1, candidate,
  }), admit)
  let admissions = 0
  const failure = { code: 'ERR_UPDATE_SUCCESSOR', message: 'grant fixture exception' }
  assert.throws(() => commit('exception-before-admission', () => admissions++), failure)
  assert.equal(admissions, 0)
  assert.throws(() => commit('exception-after-admission', () => admissions++), failure)
  assert.equal(admissions, 1)
  const expired = new Error('grant expired')
  assert.throws(() => commit('exception-after-admission', () => { throw expired }), error => error === expired)
})

contract('abandon accepts both JSON booleans and rejects malformed missing-copy options', async (context) => {
  const { config } = fixture(context)
  const publisher = spawn('/usr/bin/true')
  await once(publisher, 'exit')
  const { selection: _selection, ...abandon } = {
    ...config,
    mode: 'abandon',
    publisher: publisher.pid,
    target: path.dirname(fs.realpathSync(process.execPath)),
    state: path.join(path.dirname(config.state), 'missing-state.plist'),
  }
  for (const allowMissingCandidate of [undefined, false, true]) {
    assert.throws(() => production.abandonPreparation(JSON.stringify({ ...abandon, allowMissingCandidate })),
      { code: 'ERR_TERMINAL_ABANDON', systemCode: os.constants.errno.ENOENT })
  }
  for (const allowMissingCandidate of [0, 1, 'false', null]) {
    assert.throws(() => production.abandonPreparation(JSON.stringify({ ...abandon, allowMissingCandidate })),
      { code: 'ERR_TERMINAL_ARGUMENT' })
  }
  assert.throws(() => qualify({ ...config, allowMissingCandidate: false }, production),
    { code: 'ERR_TERMINAL_ARGUMENT' })
})

contract('update handles reject unknown requests and an unavailable Electron framework', () => {
  const refused = (error) => error.code === 'ERR_UPDATE_SUCCESSOR'
  const unknown = { code: 'ERR_UPDATE_SUCCESSOR', message: 'Unknown update candidate' }
  for (const handle of [0, 1, -1, 1.5, NaN, '1', 2 ** 32 + 1]) {
    assert.throws(() => production.installSuccessor(handle), unknown)
    assert.throws(() => production.disposeSuccessor(handle), unknown)
  }
  const url = `http://127.0.0.1:1/${'a'.repeat(64)}/feed`
  assert.throws(() => production.prepareSuccessor(url, 'next', () => {}), refused)
  assert.throws(() => production.prepareSuccessor(url, true, null), refused)
  assert.throws(() => production.prepareSuccessor(url, true, () => assert.fail()), refused)
  assert.throws(() => production.prepareInteractiveSuccessor(url, true, () => assert.fail()), refused)
  assert.throws(() => repair.prepareSuccessor(url, false, () => assert.fail()), {
    code: 'ERR_UPDATE_SUCCESSOR', message: 'Native update operation failed',
  })
  const pending = repair.prepareSuccessor(url, true, () => assert.fail())
  try {
    assert.throws(() => repair.installSuccessor(pending), {
      code: 'ERR_UPDATE_SUCCESSOR', message: 'Update candidate is not ready',
    })
  } finally {
    repair.disposeSuccessor(pending)
  }
  assert.throws(() => repair.installSuccessor(pending), unknown)
})

contract('shipped observer recognizes only the matching launched cleanup record', (context) => {
  const { config } = fixture(context)
  const selection = { cleanup: config.cleanup, source: config.source, target: config.target }
  const observe = (scope = selection) => production.observedLaunch(JSON.stringify(scope))
  assert.equal(observe(), false)
  const filename = path.join(config.cleanup, 'journal.plist')
  const contents = fs.statSync(path.join(config.target, 'Contents'))
  const identity = { dev: contents.dev, ino: contents.ino, uid: contents.uid }
  const record = {
    source: config.source,
    originalTarget: config.target,
    target: config.target,
    targetIdentity: identity,
    previous: config.target + '.previous',
    previousIdentity: identity,
    items: [],
    launched: false,
  }
  for (const launched of [false, true]) {
    execFileSync('/usr/bin/plutil', ['-convert', 'binary1', '-o', filename, '-'], {
      input: JSON.stringify({ schema: '1', records: [{ ...record, launched }] }),
    })
    fs.chmodSync(filename, 0o600)
    const before = fs.readFileSync(filename)
    assert.equal(observe(), launched)
    assert.equal(observe({ ...selection, source: config.source + '.other' }), false)
    assert.deepEqual(fs.readFileSync(filename), before)
  }
})

contract('test process scope accepts only live direct children and cannot change while locked', (context) => {
  const current = fixture(context)
  for (const scope of [[process.pid], [process.ppid], [-1]]) {
    assert.throws(() => repair.processScope(scope, 0), (error) => error.code === 'ERR_FIXTURE_SCOPE')
  }
  assert.throws(() => repair.processScope([], process.pid), (error) => error.code === 'ERR_FIXTURE_SCOPE')
  const holder = qualify(current.config)
  try {
    assert.throws(() => repair.processScope([], 0), (error) => error.code === 'ERR_FIXTURE_SCOPE')
  } finally { holder.close() }
  assert.doesNotThrow(() => repair.processScope([], 0))
})

contract('background repair planning never claims process absence or exposes mutation authority', (context) => {
  const current = fixture(context)
  const before = fs.readFileSync(current.journalPath)
  assert.throws(
    () => qualify({ ...current.config, mode: 'orphan-plan', park: true }, production),
    (error) => error.code === 'ERR_TERMINAL_ARGUMENT'
  )
  assert.throws(
    () =>
      qualify({
        ...current.config,
        mode: 'orphan-plan',
        expected: { kind: 'orphan-preparation-plan' },
      }, production),
    (error) => error.code === 'ERR_TERMINAL_ARGUMENT'
  )
  const holder = qualify({ ...current.config, mode: 'orphan-plan' }, production)
  try {
    assert.equal(JSON.parse(holder.observe()).proof.kind, 'orphan-preparation-plan')
    assert.equal(holder.repair, undefined)
    assert.deepEqual(fs.readFileSync(current.journalPath), before)
  } finally {
    holder.close()
  }
})

contract('native repair rejects malformed envelopes and non-explicit parking before opening records', (context) => {
  for (const value of ['[]', 'null', '1', '{}', 'invalid'])
    assert.throws(
      () => production.open(value),
      (error) => error.code === 'ERR_TERMINAL_ARGUMENT'
    )
  const current = fixture(context)
  assert.throws(
    () => production.open(JSON.stringify({ ...current.config, park: false })),
    (error) => error.code === 'ERR_TERMINAL_ARGUMENT'
  )
  assert.throws(
    () => production.open(JSON.stringify({ ...current.config, park: 1 })),
    (error) => error.code === 'ERR_TERMINAL_ARGUMENT'
  )
})

contract('native orphan qualification observes the machine failure shape under real locks without changing it', (context) => {
  const current = fixture(context)
  const before = fs.readFileSync(current.journalPath)
  const nativeState = fs.readFileSync(current.state)
  observeInactiveOrphan(current.config, (proof, holder) => {
    assert.equal(proof.kind, 'orphan-preparation-observation')
    assert.equal(proof.binding.requestId, current.config.binding.requestId)
    assert.deepEqual(Buffer.from(proof.journalBytes, 'base64'), before)
    assert.throws(
      () => repair.open(JSON.stringify(current.config)),
      (error) => error.code === 'ERR_TERMINAL_BUSY'
    )
    assert.throws(
      () => holder.repair(),
      (error) => error.code === 'ERR_TERMINAL_OBSERVATION'
    )
    assert.deepEqual(fs.readFileSync(current.journalPath), before)
    assert.deepEqual(fs.readFileSync(current.state), nativeState)
  })
})

contract('automatic orphan recovery rechecks the other slot and never retires ambiguous state', (context) => {
  const current = fixture(context, 'com.scholarseed.contract.automatic')
  const automatic = { ...current.config, park: true, automatic: true }
  for (const invalid of [
    { ...automatic, automatic: false }, { ...automatic, automatic: 1 },
    { ...current.config, automatic: true }, { ...automatic, mode: 'retire' },
    { ...automatic, mode: 'orphan-plan' },
  ]) assert.throws(() => qualify(invalid), { code: 'ERR_TERMINAL_ARGUMENT' })
  const sibling = path.join(path.dirname(current.state) + '.next', 'ShipItState.plist')
  const holder = qualify(automatic)
  try {
    assert.equal(JSON.parse(holder.observe()).proof.kind, 'orphan-preparation-observation')
    fs.mkdirSync(path.dirname(sibling), { mode: 0o700 })
    fs.writeFileSync(sibling, 'occupied')
    assert.throws(() => holder.repair(), { code: 'ERR_TERMINAL_OBSERVATION' })
    assert.equal(fs.readFileSync(sibling, 'utf8'), 'occupied')
  } finally {
    holder.close()
  }
  assert.throws(() => qualify(automatic), { code: 'ERR_TERMINAL_PARK' })
})

contract('native orphan qualification resumes only its exact archived proof after both native records are retired', (context) => {
  const current = fixture(context)
  const proof = observeInactiveOrphan(current.config)
  fs.writeFileSync(
    path.join(current.preparation, `superseded-${proof.journal.sha256}.plist`),
    Buffer.from(proof.journalBytes, 'base64'),
    { mode: 0o600 }
  )
  fs.writeFileSync(
    path.join(current.preparation, `superseded-state-${proof.state.sha256}.plist`),
    Buffer.from(proof.stateBytes, 'base64'),
    { mode: 0o600 }
  )
  execFileSync('/usr/bin/plutil', ['-convert', 'binary1', '-o', current.journalPath, '-'], {
    input: JSON.stringify({ schema: '1', record: {} }),
  })
  fs.chmodSync(current.journalPath, 0o600)
  fs.unlinkSync(current.state)
  const archived = { ...current.config, expected: proof }
  assert.deepEqual(observeInactiveOrphan(archived), proof)
  fs.writeFileSync(current.state, Buffer.from(proof.stateBytes, 'base64'), { mode: 0o600 })
  assert.throws(
    () => observeInactiveOrphan(archived),
    { code: 'ERR_TERMINAL_OBSERVATION', systemCode: ESTALE }
  )
})

contract('native handoff-only selection uses real persistent directory identities without a launch context', (context) => {
  const current = fixture(context)
  const native = require(path.join(path.dirname(library), 'lease.node'))
  current.config.selection.schema = 2
  current.config.selection.identities = current.config.selection.paths.map((directory) => {
    const pin = native.pin(directory, false)
    try {
      return native.persistentIdentity(pin)
    } finally {
      native.release(pin)
    }
  })
  const proof = observeInactiveOrphan(current.config)
  assert.equal(proof.selection.schema, 2)
  assert.match(proof.selection.sha256, /^[a-f0-9]{64}$/)
})

function withNodeImage(directory, name, inspect) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const executable = path.join(directory, name)
  // Match the legacy repair fixture: the test runner's image is already executable on this host.
  fs.copyFileSync(process.execPath, executable)
  return withProbeProcess(executable, ['-e', 'process.stdin.resume(); console.log("ready")'], inspect)
}

function withProbeImage(directory, inspect, { anonymousExecutable = false } = {}) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const executable = path.join(directory, 'mapped-sleep')
  execFileSync('/usr/bin/xcrun', ['clang', '-arch', process.arch === 'x64' ? 'x86_64' : 'arm64', '-x', 'c', '-', '-o', executable], {
    input: '#include <stdio.h>\n#include <unistd.h>\n#include <sys/mman.h>\n' +
      `int main(void) { ${anonymousExecutable ? 'if (mmap(0, getpagesize(), PROT_READ | PROT_EXEC, MAP_PRIVATE | MAP_ANON, -1, 0) == MAP_FAILED) return 2;' : ''} puts("ready"); fflush(stdout); for (;;) pause(); }\n`,
  })
  // Local fixture only, following the native contract executable recipe.
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', executable])
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', executable])
  return withProbeProcess(executable, [], inspect, true)
}

async function withProbeProcess(executable, args, inspect, remove = false) {
  const child = spawn(executable, args, { stdio: ['pipe', 'pipe', 'pipe'] })
  const finished = once(child, 'exit')
  const ready = once(child.stdout, 'data')
  try {
    assert.equal((await Promise.race([ready.then(([data]) => data.toString()), finished.then(([code, signal]) => `exited:${code}:${signal}`)])).trim(), 'ready')
    if (remove) fs.unlinkSync(executable)
    await inspect(child)
    assert.equal(child.exitCode, null)
    assert.equal(child.signalCode, null)
  } finally {
    child.kill('SIGTERM')
    await finished
  }
}

integration('real kernel mappings allow deleted third-party images, refuse owned images and unknown anonymous executable memory', async (context) => {
  const current = fixture(context)
  const probeRoot = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'ss-mappings-probe-'))
  context.after(() => fs.rmSync(probeRoot, { recursive: true, force: true }))
  const probe = path.join(probeRoot, 'probe')
  execFileSync('/usr/bin/xcrun', ['clang', '-arch', process.arch === 'x64' ? 'x86_64' : 'arm64',
    '-fobjc-arc', '-fblocks', '-Wall', '-Wextra', '-Werror', '-Wno-unused-function', '-Wno-deprecated-declarations',
    '-framework', 'Foundation', path.join(__dirname, 'preflight.test.m'), '-o', probe])
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', probe])
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', probe])
  // Includes boundary/permission/submap rejection contracts on both architectures.
  execFileSync(probe, [path.join(probeRoot, 'preflight-fixture')])
  for (const [owned, anonymousExecutable, expected] of [[false, false, 'absent'], [true, false, 'active'], [false, true, 'unknown']]) {
    const directory = owned ? path.join(current.config.target, 'Contents', 'MacOS') : path.join(path.dirname(current.config.source), 'third-party')
    await withProbeImage(directory, (child) => {
      const observed = JSON.parse(execFileSync(probe, ['--mappings', String(child.pid), `${current.config.target}/Contents/`], { encoding: 'utf8' }))
      context.diagnostic(JSON.stringify({ arch: process.arch, expected, ...observed }))
      assert.equal(observed.activity, expected)
      assert.equal(observed.live, expected !== 'unknown')
      assert.equal(observed.mappings > 0, expected !== 'unknown')
      assert.ok(observed.mappingReads >= 1 && observed.mappingReads <= 2)
      if (expected !== 'unknown') {
        assert.equal(observed.mappingReads, 2)
        assert.equal(observed.mappingError, 0)
      }
    }, { anonymousExecutable })
  }
})

integration('deleted third-party image does not hide a running owned image or block unrelated recovery', async (context) => {
  const current = fixture(context)
  const foreign = path.join(path.dirname(current.config.source), 'third-party')
  const owned = path.join(current.config.target, 'Contents', 'MacOS')
  await withProbeImage(foreign, async (thirdParty) => {
    repair.processScope([thirdParty.pid], 0)
    const holder = qualify(current.config)
    try { assert.equal(JSON.parse(holder.observe()).proof.kind, 'orphan-preparation-observation') }
    finally { holder.close() }
    await withProbeImage(owned, (application) => {
      // Both inventory orders must retain the owned process rejection.
      for (const scope of [[thirdParty.pid, application.pid], [application.pid, thirdParty.pid]]) {
        repair.processScope(scope, 0)
        assert.throws(() => qualify(current.config), (error) => error.code === 'ERR_TERMINAL_OBSERVATION')
      }
    })
  })
})

integration('denied mapped evidence fails closed without mutating native records', async (context) => {
  const current = fixture(context)
  const before = fs.readFileSync(current.journalPath)
  const state = fs.readFileSync(current.state)
  const entries = fs.readdirSync(current.preparation).sort()
  await withProbeImage(path.join(path.dirname(current.config.source), 'permission-denied'), (child) => {
    repair.processScope([child.pid], child.pid)
    assert.throws(() => qualify(current.config), (error) =>
      error.code === 'ERR_TERMINAL_OBSERVATION' && error.systemCode === os.constants.errno.EBUSY)
    assert.ok(repair.mappingDenials() > 0, 'the ENOENT fallback must reach the injected EPERM')
    assert.deepEqual(fs.readFileSync(current.journalPath), before)
    assert.deepEqual(fs.readFileSync(current.state), state)
    assert.deepEqual(fs.readdirSync(current.preparation).sort(), entries)
    repair.processScope([child.pid], 0)
    const holder = qualify(current.config)
    try { assert.equal(JSON.parse(holder.observe()).proof.kind, 'orphan-preparation-observation') }
    finally { holder.close() }
  })
})

integration('unknown anonymous executable memory rejects recovery through the real bridge', async (context) => {
  const current = fixture(context)
  await withProbeImage(path.join(path.dirname(current.config.source), 'anonymous-executable'), (child) => {
    repair.processScope([child.pid], 0)
    assert.throws(() => qualify(current.config), (error) => error.code === 'ERR_TERMINAL_OBSERVATION')
  }, { anonymousExecutable: true })
})
