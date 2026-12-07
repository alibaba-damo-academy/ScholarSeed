const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { createRequire } = require('node:module')
const { goModules } = require('../go-cache.cjs')
const { cliExecutablePath, developmentBin } = require('../../../distribution/runtime/cli.cjs')

// Compiler-boundary contracts; real Go builds and Windows startup are separate evidence.
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cli modules 中文 ')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const source = require.resolve('../cli.cjs'), realRequire = createRequire(source)
  const calls = [], cleanups = [], failure = { verify: false, help: false, lockCheckedImage: false, tamperStaged: false }
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(source, 'utf8'), { module, process, console,
    __dirname: path.dirname(source), require(name) {
      if (name === 'node:fs') return {
        ...fs,
        renameSync(from, to) {
          if (failure.lockCheckedImage && calls.some(call => call.args[0] === 'history' && call.command === from)) {
            throw Object.assign(new Error('executed image is still locked'), { code: 'EBUSY' })
          }
          return fs.renameSync(from, to)
        },
      }
      if (name === './compiler.cjs') {
        const actualCompiler = realRequire('./compiler.cjs')
        return {
          ...actualCompiler,
          async cleanup(directory) {
            cleanups.push(directory)
            return actualCompiler.cleanup(directory)
          },
          async withCompiler(options, operation) {
            const temporary = fs.mkdtempSync(path.join(root, 'compile-'))
            try { return await operation({ go: 'reviewed-go', temporary,
              selected: { sha256: '1'.repeat(64) }, env: { GOOS: 'windows', GOARCH: 'amd64' } }) }
            finally { fs.rmSync(temporary, { recursive: true, force: true }) }
          },
          run(command, args, env, cwd) {
            calls.push({ command, args: [...args], env, cwd })
            if (args[0] === 'mod' && failure.verify) throw new Error('cached module was modified')
            if (args[0] === 'build') fs.copyFileSync(path.join(cwd, 'go.sum'), args[args.indexOf('-o') + 1])
            if (args[0] === 'history') {
              if (failure.help) throw new Error('CLI help check failed')
              if (failure.tamperStaged) {
                const buildArgs = calls.findLast(call => call.args[0] === 'build').args
                fs.writeFileSync(buildArgs[buildArgs.indexOf('-o') + 1], 'tampered after copy')
              }
            }
            return ''
          },
        }
      }
      return realRequire(name)
    } })
  const environment = { SCHOLARSEED_BUILD_CACHE_ROOT: path.join(root, 'cache'), GOPROXY: 'https://approved.example' }
  const checkout = (name, lock = 'locked') => {
    const repo = path.join(root, name)
    fs.mkdirSync(path.join(repo, 'apps/cli'), { recursive: true })
    fs.writeFileSync(path.join(repo, 'apps/cli/go.mod'), 'module fixture\n')
    fs.writeFileSync(path.join(repo, 'apps/cli/go.sum'), lock)
    return repo
  }
  const prepare = (name, lock, extra = {}) => {
    const repo = checkout(name, lock)
    return module.exports.prepareCLI({ repo, bin: path.join(repo, 'bin'), runDirectory: root, environment: { ...environment, ...extra } })
  }
  const prepareDevelopment = (name, lock) => module.exports.prepareDevelopmentCLI(checkout(name, lock), environment)
  return { root, calls, cleanups, failure, environment, prepare, prepareDevelopment }
}

test('identical checkouts reuse a retained module cache and verify around compilation', async t => {
  const f = fixture(t)
  await f.prepare('first')
  await f.prepare('second')
  const builds = f.calls.filter(call => call.args[0] === 'build')
  assert.equal(builds.length, 2)
  assert.equal(builds[0].env.GOMODCACHE, builds[1].env.GOMODCACHE)
  assert.ok(fs.existsSync(builds[0].env.GOMODCACHE))
  assert.equal(builds[0].env.GOPROXY, 'https://approved.example')
  assert.equal(builds[0].env.GOSUMDB, 'sum.golang.org')
  assert.match(builds[0].env.GOFLAGS, /-mod=readonly/)
  assert.deepEqual(f.calls.slice(0, 4).map(call => call.args[0]), ['mod', 'build', 'mod', 'history'])
  await f.prepare('different-lock', 'new lock')
  assert.notEqual(f.calls.filter(call => call.args[0] === 'build').at(-1).env.GOMODCACHE, builds[0].env.GOMODCACHE)
})

test('explicit module cache wins and relative overrides fail', async t => {
  const f = fixture(t), configured = path.join(f.root, 'configured-modules')
  await f.prepare('explicit', 'locked', { GOMODCACHE: configured })
  assert.equal(f.calls.find(call => call.args[0] === 'build').env.GOMODCACHE, configured)
  assert.throws(() => goModules({ GOMODCACHE: 'relative' }, {}), /absolute/)
})

test('module corruption prevents compilation and publication', async t => {
  const f = fixture(t)
  f.failure.verify = true
  await assert.rejects(f.prepare('corrupt'), /module was modified/)
  assert.equal(f.calls.some(call => call.args[0] === 'build'), false)
  assert.deepEqual(fs.readdirSync(path.join(f.root, 'corrupt/bin')), [])
})

test('development builds verify at the same path and publish only verified bytes', async t => {
  const f = fixture(t), repo = path.join(f.root, 'development')
  const bin = developmentBin(repo), checkDirectory = path.join(path.dirname(bin), 'cli-check')
  const candidate = cliExecutablePath(checkDirectory), executable = cliExecutablePath(bin)

  assert.equal(await f.prepareDevelopment('development', 'first build'), executable)
  assert.equal(await f.prepareDevelopment('development', 'second build'), executable)
  f.failure.help = true
  await assert.rejects(f.prepareDevelopment('development', 'failed build'), /CLI help check failed/)

  assert.deepEqual(f.calls.filter(call => call.args[0] === 'history').map(call => call.command),
    [candidate, candidate, candidate])
  assert.equal(fs.readFileSync(executable, 'utf8'), 'second build')
  assert.equal(fs.existsSync(checkDirectory), false)
})

test('development verification waits while another build owns the fixed path', async t => {
  const f = fixture(t), bin = developmentBin(path.join(f.root, 'development'))
  const checkDirectory = path.join(path.dirname(bin), 'cli-check')
  const candidate = cliExecutablePath(checkDirectory)
  fs.mkdirSync(checkDirectory, { recursive: true })
  fs.writeFileSync(candidate, 'other build')

  const build = f.prepareDevelopment('development', 'new build')
  assert.equal(fs.readFileSync(candidate, 'utf8'), 'other build')
  assert.equal(f.calls.some(call => call.args[0] === 'history'), false)
  fs.rmSync(checkDirectory, { recursive: true })

  const executable = cliExecutablePath(bin)
  assert.equal(await build, executable)
  assert.equal(fs.readFileSync(executable, 'utf8'), 'new build')
  assert.equal(f.calls.find(call => call.args[0] === 'history').command, candidate)
})

test('development publishes the verified CLI while Windows still holds the executed image', async t => {
  const f = fixture(t)
  f.failure.lockCheckedImage = true
  const executable = cliExecutablePath(developmentBin(path.join(f.root, 'development')))
  assert.equal(await f.prepareDevelopment('development', 'verified build'), executable)
  assert.equal(fs.readFileSync(executable, 'utf8'), 'verified build')
  const check = f.calls.find(call => call.args[0] === 'history')
  assert.equal(fs.existsSync(check.command), false)
})

test('release CLI preparation isolates self-test execution and survives locked checked image', async t => {
  const f = fixture(t)
  f.failure.lockCheckedImage = true
  const executable = cliExecutablePath(path.join(f.root, 'release/bin'))
  assert.equal(await f.prepare('release', 'verified release build'), executable)
  assert.equal(fs.readFileSync(executable, 'utf8'), 'verified release build')
  const built = f.calls.find(call => call.args[0] === 'build')
  const staged = built.args[built.args.indexOf('-o') + 1]
  const check = f.calls.find(call => call.args[0] === 'history')
  assert.notEqual(check.command, staged)
  assert.notEqual(check.command, executable)
  assert.deepEqual(f.cleanups, [path.dirname(check.command)])
  assert.equal(fs.existsSync(check.command), false)
})

test('release CLI preparation rejects staging divergence after isolated verification', async t => {
  const f = fixture(t)
  f.failure.tamperStaged = true
  await assert.rejects(f.prepare('tampered', 'verified release build'), /Native CLI staging differs from the verified executable/)
  assert.deepEqual(fs.readdirSync(path.join(f.root, 'tampered/bin')), [])
})
