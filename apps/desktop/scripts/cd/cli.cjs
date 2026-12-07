const fs = require('node:fs')
const path = require('node:path')
const { performance } = require('node:perf_hooks')
const { setTimeout: delay } = require('node:timers/promises')
const { withCompiler, run } = require('./compiler.cjs')
const { cliExecutablePath, developmentBin } = require('../../distribution/runtime/cli.cjs')
const { goModules } = require('./go-cache.cjs')
const state = require('../shared/build-state.cjs')

const COMMAND_PACKAGE = './cmd/scholarseed-cli'
const DEFAULT_MODULE_PROXY = 'https://proxy.golang.org,direct'
const MODULE_CHECKSUM_DATABASE = 'sum.golang.org'
const MODULE_FLAGS = '-mod=readonly -modcacherw'
const MODULE_FILES = Object.freeze(['go.mod', 'go.sum'])
const CHECK_DIRECTORY = 'cli-check'
const CHECK_DIRECTORY_MODE = 0o700
const CHECK_WAIT_MS = 30_000
const CHECK_RETRY_MS = 100
const CLEANUP_OPTIONS = {recursive: true, force: true, maxRetries: 6, retryDelay: 200}

async function reserveCheckDirectory(directory) {
  const deadline = performance.now() + CHECK_WAIT_MS
  for (;;) {
    try {
      // Exclusive creation keeps a concurrent build from replacing the CLI under verification.
      fs.mkdirSync(directory, {mode: CHECK_DIRECTORY_MODE})
      return
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (performance.now() >= deadline) {
        throw new Error(`CLI verification directory is still in use: ${directory}`, {cause: error})
      }
      await delay(CHECK_RETRY_MS)
    }
  }
}

async function prepareCLI({repo, bin, runDirectory, checkDirectory, goArchive, environment = process.env, check = false}) {
  const moduleDirectory = path.join(repo, 'apps', 'cli')
  fs.mkdirSync(bin, {recursive: true})
  return withCompiler({runDirectory, goArchive, environment, hostSDK: true}, async ({go, env, temporary, selected}) => {
    const executable = cliExecutablePath(bin)
    const staged = cliExecutablePath(temporary)
    // The committed go.sum and module declaration bind the external modules.
    const locks = Object.fromEntries(MODULE_FILES.map(name => [name, state.hashFile(path.join(moduleDirectory, name))]))
    const dependencyEnvironment = {...env,
      GOPROXY: environment.GOPROXY || DEFAULT_MODULE_PROXY,
      GOSUMDB: MODULE_CHECKSUM_DATABASE,
      GOFLAGS: MODULE_FLAGS,
      GOMODCACHE: goModules(environment, {sdk: selected.sha256, os: env.GOOS, arch: env.GOARCH, locks}),
    }
    console.log(`[cli] Verifying locked Go modules; cache=${dependencyEnvironment.GOMODCACHE}`)
    run(go, ['mod', 'verify'], dependencyEnvironment, moduleDirectory)
    if (check) {
      console.log(run(go, ['test', './...'], dependencyEnvironment, moduleDirectory))
      run(go, ['vet', './...'], dependencyEnvironment, moduleDirectory)
    }
    console.log('[cli] Building native CLI; missing modules may require network access')
    run(go, ['build', '-buildvcs=false', '-trimpath', '-o', staged, COMMAND_PACKAGE],
      dependencyEnvironment, moduleDirectory)
    run(go, ['mod', 'verify'], dependencyEnvironment, moduleDirectory)
    if (MODULE_FILES.some(name => state.hashFile(path.join(moduleDirectory, name)) !== locks[name]))
      throw new Error('Go dependency declarations changed during CLI preparation')
    const candidate = checkDirectory ? cliExecutablePath(checkDirectory) : staged
    if (checkDirectory) await reserveCheckDirectory(checkDirectory)
    try {
      // Windows can retain a handle to the executable used by the self-test.
      if (checkDirectory) fs.copyFileSync(staged, candidate, fs.constants.COPYFILE_EXCL)
      console.log(`[cli] Verifying native CLI at ${candidate}`)
      run(candidate, ['history', 'list', '--help'], env, moduleDirectory)
      const verified = fs.readFileSync(candidate)
      if (checkDirectory && !verified.equals(fs.readFileSync(staged))) {
        throw new Error('Native CLI staging differs from the verified executable')
      }
      if (!fs.existsSync(executable) || !verified.equals(fs.readFileSync(executable))) {
        fs.renameSync(staged, executable)
      }
      return executable
    } finally {
      if (checkDirectory) await fs.promises.rm(checkDirectory, CLEANUP_OPTIONS)
    }
  })
}

async function prepareDevelopmentCLI(repo, environment = process.env, check = false) {
  const bin = developmentBin(repo)
  fs.mkdirSync(bin, {recursive: true})
  const output = path.dirname(bin)
  const runDirectory = fs.mkdtempSync(path.join(output, 'cli-build-'))
  try {
    return await prepareCLI({repo, bin, runDirectory, checkDirectory: path.join(output, CHECK_DIRECTORY), environment, check})
  } finally {
    await fs.promises.rm(runDirectory, CLEANUP_OPTIONS)
  }
}

module.exports = {prepareCLI, prepareDevelopmentCLI}
if (require.main === module) {
  prepareDevelopmentCLI(path.resolve(__dirname, '../../../..'), process.env, process.argv.includes('--check'))
    .then(executable => console.log(`[cli] ${executable}`))
    .catch(error => { console.error(error); process.exitCode = 1 })
}
