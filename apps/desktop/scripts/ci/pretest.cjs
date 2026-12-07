const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { childExitCode } = require('../../../../scripts/shared/execution.cjs')

const DESKTOP = path.resolve(__dirname, '../..')
const TOOLCHAIN = path.resolve(DESKTOP, '../../scripts/pre/toolchain.cjs')
const CONTRACT_FILES = Object.freeze([
  '../../scripts/shared/__tests__/artifacts.test.cjs',
  'distribution/runtime/codex.test.cjs',
  'distribution/runtime/browser.test.cjs',
  'distribution/runtime/python.test.cjs',
  'distribution/runtime/powershell.test.cjs',
  'distribution/runtime/texlive.test.cjs',
  'distribution/runtime/components.test.cjs',
  'scripts/cd/__tests__/closure.test.cjs',
  'scripts/shared/__tests__/python.test.cjs',
  'scripts/cd/__tests__/toolchain.test.cjs',
])

const STANDARDS_ARGS = Object.freeze([
  '--experimental-transform-types', '--test', 'scripts/ci/__tests__/standards.test.mjs',
])

function invocations(forwarded = []) {
  return [
    [TOOLCHAIN, 'check'],
    ['--test', ...CONTRACT_FILES],
    [...STANDARDS_ARGS],
    [TOOLCHAIN, 'run', 'i18n:test'],
    [TOOLCHAIN, 'run', 'i18n:check', ...forwarded],
  ].map((args) => ({ executable: process.execPath, args }))
}

function main({ launch = spawnSync, argv = process.argv.slice(2) } = {}) {
  for (const command of invocations(argv)) {
    const result = launch(command.executable, command.args, {
      cwd: DESKTOP,
      stdio: 'inherit',
      env: process.env,
      windowsHide: true,
    })
    if (result.error) throw result.error
    if (result.status !== 0) return childExitCode(result)
  }
  return 0
}

module.exports = { TOOLCHAIN, CONTRACT_FILES, STANDARDS_ARGS, invocations, main }
if (require.main === module) {
  try {
    process.exitCode = main()
  } catch (error) {
    console.error(`[desktop:pretest] ${error.message}`)
    process.exitCode = 1
  }
}
