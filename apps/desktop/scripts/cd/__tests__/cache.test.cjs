const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { execFileSync } = require('node:child_process')
const cache = require('../cache.cjs')
const wheels = require('../wheels.cjs')
const state = require('../../shared/build-state.cjs')
const vm = require('node:vm')
const crypto = require('node:crypto')
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'build-cache-')))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  return root
}
test('immutable tool/wheel cache verifies every byte on reuse and keys all inputs', t => {
  const root = fixture(t); let builds = 0
  const populate = directory => { builds++; fs.writeFileSync(path.join(directory, 'artifact'), 'valid') }
  const first = cache.materialize(root, 'tools', {sdk: 'a', target: 'windows'}, populate)
  assert.equal(cache.materialize(root, 'tools', {sdk: 'a', target: 'windows'}, populate), first)
  assert.equal(builds, 1)
  cache.materialize(root, 'tools', {sdk: 'b', target: 'windows'}, populate)
  assert.equal(builds, 2)
  fs.writeFileSync(path.join(first, 'artifact'), 'wrong')
  assert.throws(() => cache.materialize(root, 'tools', {sdk: 'a', target: 'windows'}, populate), /inventory mismatch/)
  assert.equal(builds, 2)
})
test('failed population cannot become a hit and incomplete receipts fail closed', t => {
  const root = fixture(t), input = {version: 1}
  assert.throws(() => cache.materialize(root, 'tools', input, directory => {
    fs.writeFileSync(path.join(directory, 'partial'), 'bytes'); throw new Error('interrupted')
  }), /interrupted/)
  assert.deepEqual(fs.readdirSync(path.join(root, 'tools')), [])
  fs.mkdirSync(path.join(root, 'tools', cache.key(input)), {mode: 0o700})
  assert.throws(() => cache.materialize(root, 'tools', input, () => assert.fail()), /incomplete/)
})
test('tool cache rejects archive changes before extracting or using cached tools', t => {
  const root = fixture(t), archive = path.join(root, 'sdk.zip')
  fs.writeFileSync(archive, 'official')
  const expected = {sha256: state.hashFile(archive), bytes: 8}
  fs.writeFileSync(archive, 'modified')
  assert.throws(() => cache.expanded(archive, expected, {SCHOLARSEED_ARTIFACT_CACHE: path.join(root, 'artifacts')}, () => assert.fail()), /differs from policy/)
})
test('wheel source binds package data and ignores only disposable build residue', t => {
  const root = fixture(t)
  fs.writeFileSync(path.join(root, 'pyproject.toml'), 'metadata')
  fs.writeFileSync(path.join(root, 'module.py'), 'source')
  const first = wheels.source(root)
  fs.mkdirSync(path.join(root, 'build')); fs.writeFileSync(path.join(root, 'build', 'old'), 'discarded')
  fs.mkdirSync(path.join(root, 'pkg.egg-info')); fs.writeFileSync(path.join(root, 'pkg.egg-info', 'old'), 'discarded')
  assert.equal(wheels.source(root), first)
  fs.mkdirSync(path.join(root, 'package')); fs.writeFileSync(path.join(root, 'package', 'data.json'), '{}')
  assert.notEqual(wheels.source(root), first)
  const second = wheels.source(root)
  fs.writeFileSync(path.join(root, 'package', 'data.json'), '{"changed":true}')
  assert.notEqual(wheels.source(root), second)
})
test('build cache refuses symlink or hardlink substitution', t => {
  const root = fixture(t)
  const data = cache.materialize(root, 'tools', {}, directory => fs.writeFileSync(path.join(directory, 'tool'), 'original'))
  fs.linkSync(path.join(data, 'tool'), path.join(root, 'alias'))
  assert.throws(() => cache.materialize(root, 'tools', {}, () => assert.fail()), /invalid build state/)
})
test('concurrent publishers converge without overwriting a completed entry', async t => {
  const root = fixture(t)
  state.ensurePrivateDirectory(path.join(root, 'tools'))
  const {spawn} = require('node:child_process')
  const program = 'const fs=require("node:fs"),path=require("node:path"),c=require(process.argv[1]);c.materialize(process.argv[2],"tools",{sdk:1},d=>fs.writeFileSync(path.join(d,"binary"),"same bytes"))'
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', program, require.resolve('../cache.cjs'), root], {stdio: 'ignore'})
    child.on('error', reject); child.on('close', code => code === 0 ? resolve() : reject(new Error(`publisher failed ${code}`)))
  })
  await Promise.all([run(), run()])
  assert.equal(fs.readdirSync(path.join(root, 'tools')).length, 1)
  const data = cache.materialize(root, 'tools', {sdk: 1}, () => assert.fail())
  assert.equal(fs.readFileSync(path.join(data, 'binary'), 'utf8'), 'same bytes')
})
test('Windows build state needs no ACL tools and retains link and object checks', t => {
  const root = fixture(t)
  const dependencies = { 'node:fs': fs, 'node:path': path, 'node:crypto': crypto }
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(require.resolve('../../shared/build-state.cjs'), 'utf8'), {
    require: name => { assert.ok(name in dependencies, `unexpected dependency: ${name}`); return dependencies[name] },
    module, process: { platform: 'win32' }
  })
  const windows = module.exports
  const directory = windows.ensurePrivateDirectory(path.join(root, 'python-sdists', 'policy'))
  const filename = path.join(directory, 'source-policy.json')
  fs.writeFileSync(filename, '{}')
  windows.assertPrivateDirectory(directory)
  windows.assertPrivateFile(filename)
  assert.throws(() => windows.assertPrivateFile(directory), /invalid build state/)
  fs.linkSync(filename, path.join(root, 'alias'))
  assert.throws(() => windows.assertPrivateFile(filename), /invalid build state/)
  const denied = Object.assign(new Error('filesystem access denied'), { code: 'EACCES' })
  t.mock.method(fs, 'mkdirSync', () => { throw denied })
  assert.throws(() => windows.ensurePrivateDirectory(path.join(root, 'denied')), error => error === denied)
})

test('Windows build caches accept inherited shared writes without rewriting ACLs', {
  skip: process.platform !== 'win32' ? 'Requires Windows ACL commands' : false,
}, t => {
  const root = fixture(t)
  const icacls = path.join(process.env.SystemRoot, 'System32', 'icacls.exe')
  execFileSync(icacls, [root, '/grant', '*S-1-1-0:(OI)(CI)(M)'], { stdio: 'pipe', windowsHide: true })
  const directory = state.ensurePrivateDirectory(path.join(root, 'python-sdists', "中文'[policy]"))
  const readAcl = filename => execFileSync(icacls, [filename], { encoding: 'utf8', windowsHide: true })
  const before = readAcl(directory)
  const populate = output => fs.writeFileSync(path.join(output, 'wheel'), 'valid')
  const entry = cache.materialize(directory, 'wheels', { source: 'locked' }, populate)
  assert.equal(cache.materialize(directory, 'wheels', { source: 'locked' }, () => assert.fail()), entry)
  assert.equal(readAcl(directory), before)
  const alias = path.join(root, 'cache-junction')
  fs.symlinkSync(directory, alias, 'junction')
  assert.throws(() => state.assertPrivateDirectory(alias), /invalid build state/)
  fs.writeFileSync(path.join(entry, 'wheel'), 'changed')
  assert.throws(() => cache.materialize(directory, 'wheels', { source: 'locked' }, () => assert.fail()), /inventory mismatch/)
})
