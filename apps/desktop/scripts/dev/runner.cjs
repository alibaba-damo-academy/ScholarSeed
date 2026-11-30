const fs = require('node:fs')
const path = require('node:path')
const { fork, spawn } = require('node:child_process')
const leases = require('../../../../scripts/shared/lease.cjs')
const python = require('../../../../scripts/shared/python.cjs')
const toolchain = require('../../../../scripts/pre/toolchain.cjs')
const { waitForGroupExit, PROCESS_TREE_UNCONFIRMED_EXIT } = require('../../../../scripts/shared/execution.cjs')
const { DEVELOPMENT_SCOPE_ENV, debugPaths, waitForWindowsHost } = require('../../../../scripts/dev/desktop.cjs')
const { prepareDevelopmentCLI } = require('../cd/cli.cjs')

const DESKTOP = path.resolve(__dirname, '../..')
const ROOT = path.resolve(DESKTOP, '../..')
const DEVELOPMENT_STOP = 'development-stop'
const DEVELOPMENT_STOPPED = 'development-stopped'
const DEVELOPMENT_LEASE_REQUEST = 'development-lease-request'
const DEVELOPMENT_LEASE = 'development-lease'
const DEVELOPMENT_PROTOCOL_VERSION = 1
const MAX_EXIT_STATUS = 255
const WINDOWS_LEASE_HOLDER = '--development-lease-holder'

function desktopPythonPrefix(environment = process.env) {
  const repo = path.resolve(environment.SCHOLARSEED_REPO || ROOT)
  const executable = environment.SCHOLARSEED_PYTHON
    ? toolchain.executable(environment.SCHOLARSEED_PYTHON, environment, repo)
    : path.join(repo, '.venv', ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']))
  const prefix = python.inspectPython(executable).prefix
  if (!path.isAbsolute(prefix)) throw new Error('Desktop Python reported a non-absolute environment prefix')
  return { executable, prefix }
}

function command(binary, args) {
  if (binary === 'development') return path.join(__dirname, 'supervision.mjs')
  const packagePath = require.resolve(`${binary}/package.json`, { paths: [DESKTOP] })
  const manifest = JSON.parse(fs.readFileSync(packagePath, 'utf8'))
  const entry = manifest.bin?.[binary]
  if (!entry) throw new Error(`missing ${binary} executable entry`)
  return path.resolve(path.dirname(packagePath), entry)
}

function main(argv = process.argv.slice(2), acquire = leases.acquire, onHostAdmission) {
  const [kind, binary, ...args] = argv
  if (!['desktop', 'modules'].includes(kind) || !binary) throw new Error('invalid leased Desktop command')
  if (binary === 'development' && kind !== 'desktop') throw new Error('development requires the full Desktop environment lease')
  const resources = [path.join(DESKTOP, 'node_modules')]
  let python
  if (kind === 'desktop') {
    python = desktopPythonPrefix()
    resources.push(python.prefix)
  }
  const lease = acquire({ mode: 'read', resources,
    ...(process.env[DEVELOPMENT_SCOPE_ENV] ? { scope: process.env[DEVELOPMENT_SCOPE_ENV] } : {}) })
  try {
    if (python) {
      const current = desktopPythonPrefix()
      if (fs.realpathSync.native(current.prefix) !== fs.realpathSync.native(python.prefix)) {
        throw new Error('Desktop Python environment changed while acquiring its lease')
      }
    }
    return start(command(binary, args), args, lease, kind === 'desktop', onHostAdmission)
  }
  catch (error) { lease.release(); throw error }
}

async function start(entry, args, lease, prepareCLI = false, onHostAdmission) {
  let child
  const development = entry === path.join(__dirname, 'supervision.mjs')
  const controlled = development
  let developmentStopped = false
  let invalidReceipt = false
  let leaseSent = false
  let closed = false
  const forwarded = new Set()
  let interrupted = false
  let interruptCode = 130
  const forward = signal => {
    interrupted = true
    interruptCode = signal === 'SIGTERM' ? 143 : 130
    if (closed || forwarded.has(signal)) return
    forwarded.add(signal)
    try {
      if (!child) return
      if (controlled) {
        if (child.connected) child.send({ kind: DEVELOPMENT_STOP, version: DEVELOPMENT_PROTOCOL_VERSION, signal }, error => {
          if (error && !closed && !developmentStopped) invalidReceipt = true
        })
        else invalidReceipt = true
      } else if (process.platform === 'win32') child.kill(signal)
      else process.kill(-child.pid, signal)
    } catch (error) {
      if (controlled && !closed && !developmentStopped) invalidReceipt = true
      else if (error.code !== 'ESRCH') throw error
    }
  }
  const onInterrupt = () => forward('SIGINT')
  const onTerminate = () => forward('SIGTERM')
  process.on('SIGINT', onInterrupt)
  process.on('SIGTERM', onTerminate)
  try {
    if (prepareCLI) {
      await prepareDevelopmentCLI(path.resolve(process.env.SCHOLARSEED_REPO || ROOT))
    }
    if (interrupted) {
      lease.release()
      return interruptCode
    }
    child = spawn(process.execPath, [...(development ? ['--experimental-transform-types'] : []), entry, ...args], {
      cwd: DESKTOP, env: process.env, stdio: controlled ? ['ignore', 'inherit', 'inherit', 'ipc'] : 'inherit', windowsHide: true,
      detached: controlled || process.platform !== 'win32'
    })
    if (controlled) child.on('message', message => {
      if (!leaseSent && !developmentStopped && message && Object.keys(message).length === 2 &&
          message.kind === DEVELOPMENT_LEASE_REQUEST && message.version === DEVELOPMENT_PROTOCOL_VERSION) {
        leaseSent = true
        child.send({ kind: DEVELOPMENT_LEASE, version: DEVELOPMENT_PROTOCOL_VERSION, ticket: lease.completion() }, error => {
          if (error) invalidReceipt = true
          else onHostAdmission?.()
        })
        return
      }
      if (developmentStopped || !message || Array.isArray(message) ||
          Object.keys(message).length !== 2 || message.kind !== DEVELOPMENT_STOPPED || message.version !== DEVELOPMENT_PROTOCOL_VERSION) {
        invalidReceipt = true
        developmentStopped = false
      } else if (!invalidReceipt) developmentStopped = true
    })
    const result = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (status, signal) => { closed = true; resolve({ status, signal }) })
    })
    if (development && result.status === PROCESS_TREE_UNCONFIRMED_EXIT) {
      console.error(`[desktop] Development process-family shutdown unconfirmed; environment lease retained at ${lease.directory}`)
      return PROCESS_TREE_UNCONFIRMED_EXIT
    }
    if (process.platform !== 'win32' && !(await waitForGroupExit(child.pid, interrupted ? 5000 : 1000))) {
      process.kill(-child.pid, 'SIGTERM')
      if (!(await waitForGroupExit(child.pid, 2000))) process.kill(-child.pid, 'SIGKILL')
      if (!(await waitForGroupExit(child.pid, 1000))) {
        console.error(`[desktop] Process shutdown was not confirmed; environment lease retained at ${lease.directory}`)
        return 1
      }
    }
    if (controlled
      ? !developmentStopped || invalidReceipt || !windowsShutdownConfirmed(result, interrupted, true)
      : process.platform === 'win32' && !windowsShutdownConfirmed(result, interrupted)) {
      console.error(`[desktop] Process-tree shutdown was not confirmed; environment lease retained at ${lease.directory}`)
      return PROCESS_TREE_UNCONFIRMED_EXIT
    }
    // The Windows console or enclosing Job can disappear as the wrapper exits.
    // After the host attests cleanup, let the surviving launcher collect the
    // receipt instead of re-entering global admission from this dying process.
    if (!(process.platform === 'win32' && controlled && leaseSent && process.env[DEVELOPMENT_SCOPE_ENV])) {
      lease.release()
    }
    return interrupted ? interruptCode : result.signal ? 1 : result.status ?? 1
  } catch (error) {
    if (child?.pid && process.platform !== 'win32') {
      try { process.kill(-child.pid, 'SIGTERM') } catch (failure) { if (failure.code !== 'ESRCH') throw failure }
      if (!(await waitForGroupExit(child.pid, 3000))) {
        console.error(`[desktop] Process shutdown was not confirmed; environment lease retained at ${lease.directory}`)
        throw error
      }
    }
    if (child?.pid && (development || process.platform === 'win32')) {
      console.error(`[desktop] Process-tree shutdown was not confirmed; environment lease retained at ${lease.directory}`)
    } else lease.release()
    throw error
  } finally {
    process.removeListener('SIGINT', onInterrupt)
    process.removeListener('SIGTERM', onTerminate)
  }
}

function windowsShutdownConfirmed(result, interrupted, developmentStopped = false) {
  if (developmentStopped) return !result.signal && Number.isInteger(result.status) && result.status >= 0 &&
    result.status <= MAX_EXIT_STATUS && result.status !== PROCESS_TREE_UNCONFIRMED_EXIT
  return !interrupted && !result.signal && result.status === 0
}

module.exports = { command, desktopPythonPrefix, main, start, waitForGroupExit, windowsShutdownConfirmed,
  DEVELOPMENT_STOP, DEVELOPMENT_STOPPED, DEVELOPMENT_PROTOCOL_VERSION, DEVELOPMENT_LEASE_REQUEST, DEVELOPMENT_LEASE }

async function entry(argv) {
  const scope = process.env[DEVELOPMENT_SCOPE_ENV]
  if (process.platform !== 'win32' || !scope) return main(argv)
  if (argv[0] === WINDOWS_LEASE_HOLDER) {
    if (!process.send || argv[1] !== 'desktop' || argv[2] !== 'development')
      throw new Error('scoped development holder requires its package command')
    return main(argv.slice(1), leases.acquire, () => {
      if (process.connected) process.send(scope, error => {
        if (error) console.error(`[desktop] Could not notify the package command of host admission: ${error.message}`)
      })
    })
  }
  if (argv[0] !== 'desktop' || argv[1] !== 'development') return main(argv)

  // The package manager waits on this command. If the actual lease holder is
  // killed, keep its cleanup host alive until it attests that the Job drained.
  const child = fork(__filename, [WINDOWS_LEASE_HOLDER, ...argv], {
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true,
  })
  let admitted = false
  child.once('message', message => { admitted = message === scope })
  const status = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', code => resolve(code ?? 1))
  })
  if (admitted) await waitForWindowsHost(debugPaths(ROOT), child.pid, scope)
  return status
}

if (require.main === module) {
  entry(process.argv.slice(2)).then(code => { process.exitCode = code }).catch(error => {
    console.error(`[desktop] ${error.message}`)
    process.exitCode = 1
  })
}
