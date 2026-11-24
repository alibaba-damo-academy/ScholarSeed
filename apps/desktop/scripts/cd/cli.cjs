const fs = require('node:fs')
const path = require('node:path')
const { withCompiler, run } = require('./compiler.cjs')
const { cliExecutablePath, developmentBin } = require('../../runtime/cli.cjs')

const COMMAND_PACKAGE = './cmd/scholarseed-cli'

async function prepareCLI({repo, bin, runDirectory, goArchive, environment = process.env, check = false}) {
  const moduleDirectory = path.join(repo, 'apps', 'cli')
  fs.mkdirSync(bin, {recursive: true})
  return withCompiler({runDirectory, goArchive, environment, hostSDK: true}, ({go, env, temporary}) => {
    const executable = cliExecutablePath(bin)
    const staged = cliExecutablePath(temporary)
    // The committed go.sum and module declaration bind the external modules.
    const dependencyEnvironment = {...env,
      GOPROXY: environment.GOPROXY || 'https://proxy.golang.org,direct',
      GOSUMDB: 'sum.golang.org',
      GOFLAGS: '-mod=readonly -modcacherw',
    }
    if (check) {
      console.log(run(go, ['test', './...'], dependencyEnvironment, moduleDirectory))
      run(go, ['vet', './...'], dependencyEnvironment, moduleDirectory)
    }
    run(go, ['build', '-buildvcs=false', '-trimpath', '-o', staged, COMMAND_PACKAGE],
      dependencyEnvironment, moduleDirectory)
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
