const fs = require('node:fs')
const path = require('node:path')
const { withCompiler, run } = require('./compiler.cjs')
const { cliExecutablePath, developmentBin } = require('../../runtime/cli.cjs')
const { goModules } = require('./go-cache.cjs')
const state = require('../shared/build-state.cjs')

const COMMAND_PACKAGE = './cmd/scholarseed-cli'
const DEFAULT_MODULE_PROXY = 'https://proxy.golang.org,direct'
const MODULE_CHECKSUM_DATABASE = 'sum.golang.org'
const MODULE_FLAGS = '-mod=readonly -modcacherw'
const MODULE_FILES = Object.freeze(['go.mod', 'go.sum'])

async function prepareCLI({repo, bin, runDirectory, goArchive, environment = process.env, check = false}) {
  const moduleDirectory = path.join(repo, 'apps', 'cli')
  fs.mkdirSync(bin, {recursive: true})
  return withCompiler({runDirectory, goArchive, environment, hostSDK: true}, ({go, env, temporary, selected}) => {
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
    run(staged, ['history', 'list', '--help'], env, moduleDirectory)
    if (!fs.existsSync(executable) || !fs.readFileSync(executable).equals(fs.readFileSync(staged))) {
      fs.renameSync(staged, executable)
    }
    return executable
  })
}

async function prepareDevelopmentCLI(repo, environment = process.env, check = false) {
  const bin = developmentBin(repo)
  fs.mkdirSync(bin, {recursive: true})
  const runDirectory = fs.mkdtempSync(path.join(path.dirname(bin), 'cli-build-'))
  try {
    return await prepareCLI({repo, bin, runDirectory, environment, check})
  } finally {
    await fs.promises.rm(runDirectory, {recursive: true, force: true, maxRetries: 6, retryDelay: 200})
  }
}

module.exports = {prepareCLI, prepareDevelopmentCLI}
if (require.main === module) {
  prepareDevelopmentCLI(path.resolve(__dirname, '../../../..'), process.env, process.argv.includes('--check'))
    .then(executable => console.log(`[cli] ${executable}`))
    .catch(error => { console.error(error); process.exitCode = 1 })
}
