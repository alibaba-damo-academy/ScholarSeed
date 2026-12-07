const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const { install, verify, metadata, EXECUTABLE, FRAMEWORK, EVIDENCE } = require('./artifact.cjs')
const { SHIPIT_OVERLAYS, SHIPIT_PATCH_ORDER, SHIPIT_RECEIPT_SCHEMA,
  SQUIRREL_OVERLAYS, SQUIRREL_PATCH_ORDER, SQUIRREL_RECEIPT_SCHEMA, validateSquirrelInputs } = require('./overlays.cjs')
const hash = value => crypto.createHash('sha256').update(value).digest('hex')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shipit-artifact-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const app = path.join(root, '应用.app')
  const target = path.join(app, EXECUTABLE)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.mkdir(path.join(app, 'Contents/Resources'), { recursive: true })
  await fs.writeFile(target, 'original')
  await fs.mkdir(path.dirname(path.join(app, FRAMEWORK)), { recursive: true })
  await fs.writeFile(path.join(app, FRAMEWORK), 'original framework')
  const executable = path.join(root, 'ShipIt')
  await fs.writeFile(executable, 'diagnostic', { mode: 0o755 })
  const license = path.join(root, 'Squirrel-LICENSE')
  await fs.writeFile(license, 'license')
  const binary = {
    electronVersion: '44.3.0', arch: 'arm64', executable,
    sha256: hash('diagnostic'), executableDigest: hash('diagnostic'),
    patchSha256: hash('patch'), headerSha256: hash('header'),
    sources: [{ name: 'Squirrel', commit: 'a'.repeat(40), sha256: hash('source') }],
    licenses: [{ path: license, sha256: hash('license') }],
  }
  const frozen = { platform: 'darwin', arch: 'arm64',
    shipit: { ...binary, schema: SHIPIT_RECEIPT_SCHEMA, patchOrder: SHIPIT_PATCH_ORDER,
      overlays: Object.fromEntries(SHIPIT_OVERLAYS.map(name => [name, hash(name)])) },
    squirrel: { ...binary, schema: SQUIRREL_RECEIPT_SCHEMA, patchOrder: SQUIRREL_PATCH_ORDER,
      overlays: Object.fromEntries(SQUIRREL_OVERLAYS.map(name => [name, hash(name)])) },
  }
  return { root, app, target, frozen }
}

test('stages exact executable, bounded evidence and licenses; catches post-pack mutation', async t => {
  const fx = await fixture(t)
  await install(fx.app, fx.frozen)
  await verify(fx.app, fx.frozen, false)
  const receipt = await fs.readFile(path.join(fx.app, EVIDENCE, 'build.json'), 'utf8')
  assert.deepEqual(JSON.parse(receipt).patchOrder, SHIPIT_PATCH_ORDER)
  assert.deepEqual(JSON.parse(receipt).squirrel.patchOrder, SQUIRREL_PATCH_ORDER)
  assert.ok(!receipt.includes(fx.root))
  await fs.writeFile(fx.target, 'changed')
  await assert.rejects(verify(fx.app, fx.frozen, false), /differs/)
  await assert.rejects(verify(fx.app, fx.frozen, true), /Mach-O/)
})

test('rejects changed input and architecture before replacing Electron helper', async t => {
  const fx = await fixture(t)
  fx.frozen.shipit.arch = 'x64'
  await assert.rejects(install(fx.app, fx.frozen), /frozen ShipIt evidence/)
  fx.frozen.shipit.arch = fx.frozen.arch
  fx.frozen.squirrel.arch = 'x64'
  await assert.rejects(install(fx.app, fx.frozen), /frozen Squirrel evidence/)
  fx.frozen.squirrel.arch = fx.frozen.arch
  await fs.writeFile(fx.frozen.shipit.executable, 'changed')
  await assert.rejects(install(fx.app, fx.frozen), /changed before/)
  assert.equal(await fs.readFile(fx.target, 'utf8'), 'original')
})

test('does not overwrite a helper symlink outside the output app', async t => {
  const fx = await fixture(t)
  await fs.unlink(fx.target)
  await fs.symlink(fx.frozen.shipit.executable, fx.target)
  await assert.rejects(install(fx.app, fx.frozen), /regular file/)
  assert.equal(await fs.readFile(fx.frozen.shipit.executable, 'utf8'), 'diagnostic')
})

test('rejects modified receipt and missing license', async t => {
  const fx = await fixture(t)
  await install(fx.app, fx.frozen)
  const receipt = path.join(fx.app, EVIDENCE, 'build.json')
  const original = await fs.readFile(receipt)
  await fs.writeFile(receipt, '{}')
  await assert.rejects(verify(fx.app, fx.frozen, false), /evidence changed/)
  await fs.writeFile(receipt, original)
  await fs.unlink(path.join(fx.app, EVIDENCE, 'Squirrel-LICENSE'))
  await assert.rejects(verify(fx.app, fx.frozen, false), /ENOENT/)
})

test('packaging requires the frozen patch sequence even when all input hashes match', async t => {
  const fx = await fixture(t)
  for (const [binary, expected] of [['shipit', SHIPIT_PATCH_ORDER], ['squirrel', SQUIRREL_PATCH_ORDER]]) {
    for (const order of [undefined, [...expected].reverse()]) {
      fx.frozen[binary].patchOrder = order
      await assert.rejects(install(fx.app, fx.frozen), /patch order/)
      assert.equal(await fs.readFile(fx.target, 'utf8'), 'original')
    }
    fx.frozen[binary].patchOrder = expected
  }
  await install(fx.app, fx.frozen)
  const receipt = path.join(fx.app, EVIDENCE, 'build.json')
  const packaged = JSON.parse(await fs.readFile(receipt, 'utf8'))
  packaged.patchOrder.reverse()
  await fs.writeFile(receipt, JSON.stringify(packaged))
  await assert.rejects(verify(fx.app, fx.frozen, false), /evidence changed/)
  packaged.patchOrder.reverse()
  packaged.squirrel.patchOrder.reverse()
  await fs.writeFile(receipt, JSON.stringify(packaged))
  await assert.rejects(verify(fx.app, fx.frozen, false), /evidence changed/)
})

test('receipt inputs retain the validated snapshot and require an identified helper', async t => {
  const { frozen } = await fixture(t)
  const sequence = [...SQUIRREL_PATCH_ORDER]
  frozen.squirrel.patchOrder = sequence
  const receipt = metadata(frozen)
  sequence.reverse()
  delete frozen.squirrel.overlays['interaction.patch']
  assert.deepEqual(receipt.squirrel.patchOrder, SQUIRREL_PATCH_ORDER)
  assert.equal(receipt.squirrel.overlays['interaction.patch'], hash('interaction.patch'))
  for (const inputs of [SHIPIT_OVERLAYS, SHIPIT_PATCH_ORDER, SQUIRREL_OVERLAYS, SQUIRREL_PATCH_ORDER])
    assert.ok(Object.isFrozen(inputs))
  for (const helper of [null, { schema: 1 }, ...[null, [], 'bad', 42].map(overlays => ({ schema: 1, overlays }))])
    assert.throws(() => validateSquirrelInputs(frozen.squirrel, helper, true), /frozen ShipIt evidence/)
})

test('malformed overlay evidence identifies the affected binary', async t => {
  const { frozen } = await fixture(t)
  for (const [key, binary] of [['shipit', 'ShipIt'], ['squirrel', 'Squirrel']]) {
    const original = frozen[key]
    for (const overlays of [undefined, [], 'bad', 42]) {
      frozen[key] = { ...original, overlays }
      assert.throws(() => metadata(frozen), new RegExp(`frozen ${binary} overlays`))
    }
    frozen[key] = original
  }
  frozen.shipit = { ...frozen.shipit, schema: 1, overlays: true }
  assert.throws(() => metadata(frozen, { allowLegacy: true }), /frozen ShipIt overlays/)
})

const successor = ['successor.h', 'successor.m', 'successor.patch']
for (const [name, schema, absentShipIt, absentSquirrel] of [
  ['initial retirement', 1, ['witness.h', 'persistent.h', 'metadata.patch'], ['interaction.patch', ...successor]],
  ['interactive', 1, ['witness.h', 'persistent.h'], successor],
  ['successor', 1, ['witness.h', 'persistent.h'], []],
  ['persistent preparation', 1, ['witness.h'], []],
  ['ordered ShipIt patches', 2, ['witness.h'], []],
  ['live witness', 3, [], []],
]) test(`legacy ${name} verifies against its original frozen inputs but cannot stage a new package`, async t => {
  const fx = await fixture(t)
  const receipt = path.join(fx.app, EVIDENCE, 'build.json')
  await install(fx.app, fx.frozen)
  const legacy = JSON.parse(await fs.readFile(receipt, 'utf8'))
  function originalInputs(helper, squirrel) {
    helper.schema = schema
    if (schema === 1) delete helper.patchOrder
    for (const overlay of absentShipIt) delete helper.overlays[overlay]
    squirrel.schema = 1
    delete squirrel.patchOrder
    for (const overlay of absentSquirrel) delete squirrel.overlays[overlay]
  }
  originalInputs(legacy, legacy.squirrel)
  await fs.writeFile(receipt, JSON.stringify(legacy))
  await assert.rejects(verify(fx.app, fx.frozen, false), /evidence changed/)
  originalInputs(fx.frozen.shipit, fx.frozen.squirrel)
  await assert.rejects(install(fx.app, fx.frozen), schema === 3 ? /frozen Squirrel evidence/ : /frozen ShipIt evidence/)
  await verify(fx.app, fx.frozen, false)
  fx.frozen.squirrel.patchOrder = SQUIRREL_PATCH_ORDER
  await assert.rejects(verify(fx.app, fx.frozen, false), /unexpected legacy Squirrel patch order/)
  delete fx.frozen.squirrel.patchOrder
  if (schema === 1 && absentSquirrel.length) {
    fx.frozen.squirrel.overlays['successor.h'] = hash('successor.h')
    await assert.rejects(verify(fx.app, fx.frozen, false), /overlays/)
    delete fx.frozen.squirrel.overlays['successor.h']
  }
  fx.frozen.shipit.patchOrder = [...SHIPIT_PATCH_ORDER].reverse()
  await assert.rejects(verify(fx.app, fx.frozen, false), /patch order/)
  if (schema === 2) {
    delete fx.frozen.shipit.overlays['persistent.h']
    await assert.rejects(verify(fx.app, fx.frozen, false), /overlays/)
  }
})

test('Windows has no ShipIt filesystem dependency', async () => {
  await install('absent', { platform: 'win32' })
  await verify('absent', { platform: 'win32' }, true)
  await assert.rejects(verify('absent', { platform: 'darwin' }, false), /evidence/)
})

test('rejects missing framework evidence and tampered packaged framework', async t => {
  const fx = await fixture(t)
  const squirrel = fx.frozen.squirrel
  delete fx.frozen.squirrel
  await assert.rejects(install(fx.app, fx.frozen), /evidence/)
  fx.frozen.squirrel = squirrel
  await install(fx.app, fx.frozen)
  await fs.writeFile(path.join(fx.app, FRAMEWORK), 'changed')
  await assert.rejects(verify(fx.app, fx.frozen, false), /squirrel differs/)
})

for (const [binary, names] of [['shipit', SHIPIT_OVERLAYS], ['squirrel', SQUIRREL_OVERLAYS]]) {
  test(`rejects missing ${binary} preparation inputs before replacing product binaries`, async t => {
    const fx = await fixture(t)
    for (const name of names) {
      const expected = fx.frozen[binary].overlays[name]
      delete fx.frozen[binary].overlays[name]
      await assert.rejects(install(fx.app, fx.frozen), /overlays/)
      assert.equal(await fs.readFile(fx.target, 'utf8'), 'original')
      fx.frozen[binary].overlays[name] = expected
    }
  })
}
