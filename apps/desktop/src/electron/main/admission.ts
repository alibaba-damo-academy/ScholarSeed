// Before storage admission, use only OS reporting and bundled messages. A
// BrowserWindow/session, preferences or backend could touch an unadmitted root.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { app, clipboard, dialog, Notification } from 'electron'
import { startupAdmissionText } from './localization'
import { redactDiagnosticError } from './redaction'
import { repairFailureEvidence } from './restoration.ts'
import { sendFeedbackForm } from './submission.ts'
import type { RepairStepEvent } from './repair.ts'
import type { SquirrelStartupStatus } from './squirrelstartup'

const ACTION = { retry: 0, copy: 1, quit: 2 } as const
const MACOS_PLATFORM = 'darwin'
const SYSTEM_LOGGER = '/usr/bin/logger'
const SYSTEM_LOG_TAG = 'ScholarSeedStartup'
const REFUSAL_POLICY = {
  installing: { messageKey: 'installing', priority: 'user.notice' },
  restoring: { messageKey: 'restoring', priority: 'user.notice' },
  failed: { messageKey: 'unconfirmed', priority: 'user.err' },
  unconfirmed: { messageKey: 'unconfirmed', priority: 'user.err' },
} satisfies Record<
  SquirrelStartupStatus,
  { messageKey: keyof ReturnType<typeof startupAdmissionText>; priority: string }
>
const REPORT_TIMEOUT_MS = 2000
const REPORT_MAX_BYTES = 4096
const REFUSAL_EXIT_CODE = 1
const run = promisify(execFile)
const activeNotifications = new Set<Notification>()
const REPAIR_ENTRY_CODES = new Set([
  'ERR_UPDATE_REPAIR_ARGUMENT',
  'ERR_UPDATE_REPAIR_CAPABILITY',
  'ERR_UPDATE_REPAIR_EXECUTABLE',
  'ERR_UPDATE_REPAIR_PLATFORM',
  'ERR_UPDATE_REPAIR_SCOPE',
  'ERR_UPDATE_REPAIR_SELECTION_REQUIRED',
  'ERR_UPDATE_REPAIR_STATE',
])
// The feedback service returns a Unix timestamp and eight hexadecimal UUID characters.
const FEEDBACK_RECEIPT = /^[0-9]{1,12}_[a-f0-9]{8}$/

function imageRepairEvidence(error: unknown) {
  const reason =
    error instanceof Error && REPAIR_ENTRY_CODES.has(error.message) ? error.message : undefined
  return { reason, ...repairFailureEvidence(error) }
}

export async function confirmImageRetirement(target: string): Promise<boolean> {
  await app.whenReady()
  const text = startupAdmissionText()
  const answer = await dialog.showMessageBox({
    type: 'question',
    title: text.title,
    message: text.resumeRetirement,
    detail: target,
    buttons: [text.resumeRepair, text.quit],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  })
  return answer.response === 0
}

export async function confirmImageSelection(
  target: string,
  selection: { home: string; userData: string; workspace: string }
): Promise<boolean> {
  await app.whenReady()
  const text = startupAdmissionText()
  const answer = await dialog.showMessageBox({
    type: 'question',
    title: text.title,
    message: text.confirmRepairFolders,
    detail: [target, selection.home, selection.userData, selection.workspace].join('\n'),
    buttons: [text.repairUpdate, text.quit],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  })
  return answer.response === 0
}

export async function reportImageRepairFailure(
  error: unknown,
  baseUrl: string,
  version: string
): Promise<void> {
  await app.whenReady()
  const text = startupAdmissionText()
  const choice = await dialog.showMessageBox({
    type: 'warning',
    title: text.title,
    message: text.repairStopped,
    detail: text.repairReportDetail,
    buttons: [text.repairSend, text.quit],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  })
  if (choice.response !== 0) return
  // An image repair can run before a profile is admitted. Send only bounded
  // machine-readable failure fields, without reading that profile or its credentials.
  const body = new FormData()
  body.set(
    'description',
    JSON.stringify({ event: 'mac-update-repair', ...imageRepairEvidence(error) })
  )
  body.set('client_version', version)
  body.set('client_platform', 'macos')
  body.set('client_arch', process.arch)
  const report = await sendFeedbackForm(baseUrl, body, fetch).catch(() => null)
  const receipt =
    report?.ok && report.id && FEEDBACK_RECEIPT.test(report.id) ? report.id : undefined
  await dialog.showMessageBox({
    type: receipt ? 'info' : 'warning',
    title: text.title,
    message: receipt ? text.repairSent : text.repairUnsent,
    detail: receipt,
    buttons: [text.quit],
    noLink: true,
  })
}

export class MacStartupAdmissionError extends Error {
  constructor(
    readonly status: SquirrelStartupStatus,
    cause?: unknown
  ) {
    super('Mac update startup admission is unresolved', { cause })
    this.name = 'MacStartupAdmissionError'
  }
}

function notifyMacRefusal(status: SquirrelStartupStatus): Promise<void> {
  return new Promise((resolve) => {
    let finished = false
    let notification: Notification | undefined
    const complete = () => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      if (notification) activeNotifications.delete(notification)
      resolve()
    }
    const timer = setTimeout(complete, REPORT_TIMEOUT_MS)
    void app.whenReady().then(() => {
      if (finished) return
      try {
        if (!Notification.isSupported()) return complete()
        const text = startupAdmissionText()
        const body = text[REFUSAL_POLICY[status].messageKey]
        notification = new Notification({ title: text.title, body, silent: true })
        activeNotifications.add(notification)
        notification.once('failed', complete)
        notification.show()
      } catch {
        complete()
      }
    }, complete)
  })
}

export async function reportMacRepair(
  progress: 'begin' | 'completed' | 'failed' | RepairStepEvent,
  hasSelection: boolean,
  result?: { requestId: string; targetBuild: string },
  failure?: unknown
): Promise<void> {
  if (process.platform !== MACOS_PLATFORM) return
  const step = typeof progress === 'object' ? progress : undefined
  const diagnostic = JSON.stringify({
    component: SYSTEM_LOG_TAG,
    event: 'update-repair',
    stage: step?.event ?? progress,
    timestamp: new Date().toISOString(),
    pid: process.pid,
    version: app.getVersion(),
    hasSelection,
    ...(step ? { step: step.step, sequence: step.sequence, requestId: step.requestId } : {}),
    ...(step?.event === 'step-end' ? { result: step.result, elapsedMs: step.elapsedMs } : {}),
    ...(result ? { requestId: result.requestId, targetBuild: result.targetBuild } : {}),
    ...(failure === undefined ? {} : { repair: imageRepairEvidence(failure) }),
  })
  try {
    await run(SYSTEM_LOGGER, ['-p', 'user.notice', '-t', SYSTEM_LOG_TAG, diagnostic], {
      timeout: REPORT_TIMEOUT_MS,
      maxBuffer: REPORT_MAX_BYTES,
      encoding: 'utf8',
    })
  } catch {
    process.stderr.write('[startup] system repair diagnostic unavailable\n')
  }
}

async function logMacRefusal(
  error: MacStartupAdmissionError,
  log: (message: string) => void
): Promise<void> {
  const diagnostic = JSON.stringify({
    component: SYSTEM_LOG_TAG,
    event: 'update-startup-refused',
    timestamp: new Date().toISOString(),
    pid: process.pid,
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    status: error.status,
    error: redactDiagnosticError(error),
  })
  let deadline: ReturnType<typeof setTimeout> | undefined
  const logging = run(
    SYSTEM_LOGGER,
    ['-p', REFUSAL_POLICY[error.status].priority, '-t', SYSTEM_LOG_TAG, diagnostic],
    {
      timeout: REPORT_TIMEOUT_MS,
      maxBuffer: REPORT_MAX_BYTES,
      encoding: 'utf8',
    }
  )
  try {
    await Promise.race([
      logging.catch(() => log('[startup] system admission diagnostic unavailable\n')),
      new Promise<void>((resolve) => {
        deadline = setTimeout(resolve, REPORT_TIMEOUT_MS)
      }),
    ])
  } finally {
    clearTimeout(deadline)
    logging.child?.kill()
  }
}

export async function recoverStartupAdmission(
  error: unknown,
  headless: boolean,
  log: (message: string) => void,
  updatePending = false
): Promise<void> {
  log(`[startup] admission refused; preserving storage and update records: ${String(error)}\n`)
  if (
    process.platform === MACOS_PLATFORM &&
    (error instanceof MacStartupAdmissionError || updatePending)
  ) {
    const refusal =
      error instanceof MacStartupAdmissionError
        ? error
        : new MacStartupAdmissionError('unconfirmed', error)
    const status = refusal.status
    try {
      await logMacRefusal(refusal, log)
    } catch {
      log('[startup] system admission diagnostic unavailable\n')
    }
    try {
      if (!headless) await notifyMacRefusal(status)
    } finally {
      app.exit(REFUSAL_EXIT_CODE)
    }
    return
  }
  if (headless) {
    app.exit(1)
    return
  }
  const text = startupAdmissionText()
  const diagnostic = `ScholarSeed ${app.getVersion()} (${process.platform}/${process.arch})\n${String(error)}`
  const detail = `${text.detail}\n\n${diagnostic}`
  try {
    await app.whenReady()
    for (;;) {
      const { response } = await dialog.showMessageBox({
        type: 'error',
        title: text.title,
        message: text.message,
        detail,
        buttons: [text.retry, text.copy, text.quit],
        defaultId: ACTION.retry,
        cancelId: ACTION.quit,
        noLink: true,
      })
      if (response === ACTION.copy) {
        clipboard.writeText(diagnostic)
        continue
      }
      if (response === ACTION.retry) {
        // Electron retains the exact launch arguments. The next process must
        // repeat the ordinary admission path; no record is acknowledged here.
        app.relaunch()
      }
      app.quit()
      return
    }
  } catch (failure) {
    log(`[startup] admission recovery dialog failed: ${String(failure)}\n`)
    // Keep an OS error surface even if the asynchronous dialog/relaunch fails.
    dialog.showErrorBox(text.title, `${text.message}\n\n${detail}\n\n${String(failure)}`)
    app.quit()
  }
}
