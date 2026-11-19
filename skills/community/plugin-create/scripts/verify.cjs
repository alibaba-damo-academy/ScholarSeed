const { spawnSync } = require('node:child_process')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { isAbsolute, join, resolve } = require('node:path')

const timeout = 30_000
const maxOutput = 64 * 1024 * 1024
const authoringArgs = ['-m', 'service.cli.plugins', 'render-input']

function verify() {
  if (process.argv.length !== 4) {
    throw new Error('Usage: node verify.cjs <request.json> <new-output-directory>')
  }
  const launch = JSON.parse(process.env.SCHOLARSEED_COMPONENT_CHECK_LAUNCH || 'null')
  if (!Array.isArray(launch) || launch.length < 1 || launch.length > 2 ||
      launch.some(path => typeof path !== 'string' || !isAbsolute(path))) {
    throw new Error('Desktop component verification is unavailable in this session')
  }
  const [executable, ...prefix] = launch
  const request = JSON.parse(readFileSync(process.argv[2], 'utf8'))
  const input = JSON.stringify({
    package: resolve(request.package), component: request.component, data: request.data,
  })
  const options = {
    input, encoding: 'utf8', maxBuffer: maxOutput, timeout, windowsHide: true,
    env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
  }
  // The Windows command line is fixed. The package path and request data travel on stdin.
  const prepared = process.platform === 'win32'
    ? spawnSync(process.env.ComSpec || 'cmd.exe', [
        '/d', '/c', 'scholarseed-skill-python', ...authoringArgs,
      ], options)
    : spawnSync('scholarseed-skill-python', authoringArgs, options)
  if (prepared.error) throw prepared.error
  const candidate = JSON.parse(prepared.stdout || '{}')
  if (prepared.status !== 0 || !candidate.valid) {
    throw new Error(JSON.stringify(candidate.issues || prepared.stderr || 'Candidate validation failed'))
  }

  const directory = resolve(process.argv[3])
  mkdirSync(directory, { mode: 0o700 })
  writeFileSync(join(directory, 'input.json'), JSON.stringify({
    snapshot: candidate.snapshot, component: request.component,
    data: request.data, readySelector: request.readySelector, checks: request.checks || [],
    viewport: request.viewport,
  }), { flag: 'wx', mode: 0o600 })
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  const run = spawnSync(executable, [...prefix, '--component-check', directory], {
    env, encoding: 'utf8', timeout, windowsHide: true,
  })
  if (run.error) throw run.error
  if (run.status !== 0 && run.status !== 1) {
    throw new Error(run.stderr?.trim() || 'Desktop component verification failed')
  }
  const result = JSON.parse(readFileSync(join(directory, 'result.json'), 'utf8'))
  if (request.viewport !== undefined && result.viewport?.width !== request.viewport.width) {
    throw new Error(`Requested viewport width ${request.viewport.width} CSS px, rendered ${result.viewport?.width ?? 'an unknown width'}`)
  }
  console.log(JSON.stringify({
    ...result, sha256: candidate.sha256, screenshot: join(directory, 'component.png'),
  }))
  process.exitCode = run.status
}

try {
  verify()
} catch (error) {
  console.error(error.message)
  process.exitCode = 2
}
