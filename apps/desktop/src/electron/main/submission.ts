import { zipSync, strToU8 } from 'fflate/browser'
import {
  FEEDBACK_LIMITS,
  FEEDBACK_REQUEST_ID,
  FEEDBACK_SUBMIT_PATH,
  FEEDBACK_HTTP_RATE_LIMITED,
  FEEDBACK_HTTP_SERVER_ERROR,
  type FeedbackSubmissionRequest,
  type FeedbackSubmissionResult,
  type ConversationFeedbackReceipt,
} from '../../common/contracts/feedback.ts'
import { redactUpdateLog } from './redaction.ts'
import { SOURCE_BASELINE_ARCNAME } from '../../common/contracts/feedback.ts'

const MANAGED_KEY_PATH = '/api/account/api-keys/session'
const MANAGED_KEY_SLOT = 'scholarseed'
const MANAGED_KEY_NAME = '书深技能凭据'
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const REQUEST_FIELDS = new Set([
  'description',
  'email',
  'includeLogs',
  'includeTrace',
  'sessionId',
  'interactionId',
  'images',
  'recordingReport',
  'rendererDiagnostics',
])
const REPORT_VERSION = 1
const SANDBOX_DIAGNOSTICS_ARCNAME = 'host/sandbox-diagnostics.log'
const ZIP_STORE_LEVEL = 0
const JWT_SEGMENTS = 3
const PLATFORM_NAMES: Record<string, string> = { darwin: 'macos', win32: 'windows', linux: 'linux' }

type CollectionFailure =
  | 'timeout'
  | 'transport_error'
  | 'http_error'
  | 'unexpected_content_type'
  | 'bundle_too_large'
  | 'empty_bundle'

class FeedbackCollectionError extends Error {
  constructor(
    readonly category: CollectionFailure,
    readonly httpStatus?: number
  ) {
    super(category)
  }
}

export interface FeedbackSubmissionPorts {
  baseUrl: string
  accountBaseUrl: string
  version: string
  platform: string
  arch: string
  readToken(): Promise<string>
  isCurrent(): boolean
  collectBundle(request: FeedbackSubmissionRequest, token: string): Promise<Uint8Array>
  sourceBaseline?(): string | undefined
  hostDiagnostics(): string
  sandboxDiagnostics?(): Promise<string>
  updateDiagnostics?(): Promise<string>
  fetch: typeof fetch
}

function validReport(value: unknown): boolean {
  if (value === undefined) return true
  if (!(value instanceof Uint8Array) || value.byteLength > FEEDBACK_LIMITS.reportBytes) return false
  try {
    const report = JSON.parse(new TextDecoder().decode(value))
    return (
      report !== null &&
      typeof report === 'object' &&
      !Array.isArray(report) &&
      report.schemaVersion === REPORT_VERSION
    )
  } catch {
    return false
  }
}

export function feedbackSubmissionRequest(value: unknown): value is FeedbackSubmissionRequest {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const request = value as FeedbackSubmissionRequest
  if (
    Object.keys(request).some((key) => !REQUEST_FIELDS.has(key)) ||
    typeof request.description !== 'string' ||
    !request.description.trim() ||
    request.description.length > FEEDBACK_LIMITS.description ||
    typeof request.includeLogs !== 'boolean' ||
    typeof request.includeTrace !== 'boolean' ||
    (request.email !== undefined &&
      (typeof request.email !== 'string' || request.email.length > FEEDBACK_LIMITS.description)) ||
    (request.sessionId !== undefined &&
      request.sessionId !== null &&
      (typeof request.sessionId !== 'string' ||
        request.sessionId.length > FEEDBACK_LIMITS.description)) ||
    (request.interactionId !== undefined &&
      (typeof request.interactionId !== 'string' ||
        !FEEDBACK_REQUEST_ID.test(request.interactionId) ||
        !request.sessionId)) ||
    !Array.isArray(request.images) ||
    request.images.length > FEEDBACK_LIMITS.images ||
    !validReport(request.recordingReport) ||
    !validReport(request.rendererDiagnostics)
  )
    return false
  let total = 0
  for (const image of request.images) {
    if (
      !image ||
      typeof image.name !== 'string' ||
      !image.name ||
      image.name.length > FEEDBACK_LIMITS.filename ||
      /[\\/]/.test(image.name) ||
      Array.from(image.name).some((character) => character.charCodeAt(0) < 32) ||
      !IMAGE_TYPES.has(image.type) ||
      !(image.bytes instanceof Uint8Array) ||
      !image.bytes.byteLength ||
      image.bytes.byteLength > FEEDBACK_LIMITS.imageBytes
    )
      return false
    total += image.bytes.byteLength
  }
  return total <= FEEDBACK_LIMITS.imagesBytes
}

async function feedbackResponseBytes(response: Response, maximum: number): Promise<Uint8Array> {
  const reader = response.body?.getReader()
  if (!reader) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      length += next.value.byteLength
      if (length > maximum) throw new FeedbackCollectionError('bundle_too_large')
      chunks.push(next.value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

export async function collectServeFeedbackBundle(
  request: (signal: AbortSignal) => Promise<Response>
): Promise<Uint8Array> {
  const signal = AbortSignal.timeout(FEEDBACK_LIMITS.collectionTimeoutMs)
  try {
    const response = await request(signal)
    if (!response.ok) throw new FeedbackCollectionError('http_error', response.status)
    if (!response.headers.get('content-type')?.startsWith('application/zip'))
      throw new FeedbackCollectionError('unexpected_content_type')
    return await feedbackResponseBytes(response, FEEDBACK_LIMITS.bundleBytes)
  } catch (error) {
    if (error instanceof FeedbackCollectionError) throw error
    throw new FeedbackCollectionError(signal.aborted ? 'timeout' : 'transport_error')
  }
}

async function responseObject(response: Response): Promise<Record<string, unknown>> {
  const parsed: unknown = JSON.parse(
    new TextDecoder().decode(await feedbackResponseBytes(response, FEEDBACK_LIMITS.responseBytes))
  )
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {}
}

function blob(bytes: Uint8Array, type: string): Blob {
  return new Blob([new Uint8Array(bytes)], { type })
}

export function redactedHostDiagnostics(raw: string): Uint8Array {
  return strToU8(redactUpdateLog(raw)).slice(-FEEDBACK_LIMITS.hostBytes)
}

async function localBundle(
  request: FeedbackSubmissionRequest,
  ports: FeedbackSubmissionPorts,
  failure?: FeedbackCollectionError
): Promise<Uint8Array> {
  const entries: Record<string, Uint8Array> = {
    'feedback/collection.json': strToU8(
      JSON.stringify({
        schemaVersion: REPORT_VERSION,
        backend: failure ? 'unavailable' : 'not_requested',
        backendFailure: failure?.category,
        backendHttpStatus: failure?.httpStatus,
        conversationRequested:
          request.includeLogs && request.includeTrace && Boolean(request.sessionId),
        diagnosticsRequested: request.includeLogs,
      })
    ),
  }
  const source = ports.sourceBaseline?.()
  if (request.includeLogs && source) entries[SOURCE_BASELINE_ARCNAME] = strToU8(source)
  if (request.recordingReport) entries['feedback/recording-report.json'] = request.recordingReport
  if (request.rendererDiagnostics)
    entries['feedback/renderer-diagnostics.json'] = request.rendererDiagnostics
  if (request.includeLogs) {
    entries['host/desktop.log'] = redactedHostDiagnostics(ports.hostDiagnostics())
    const [updateLog, sandboxLog] = await Promise.all([
      ports.updateDiagnostics?.(),
      ports.platform === 'win32' ? ports.sandboxDiagnostics?.().catch(() => '') : undefined,
    ])
    if (updateLog)
      entries['update/update.log'] = strToU8(redactUpdateLog(updateLog)).slice(
        -FEEDBACK_LIMITS.updateLogBytes
      )
    if (sandboxLog)
      entries[SANDBOX_DIAGNOSTICS_ARCNAME] = strToU8(sandboxLog).slice(-FEEDBACK_LIMITS.hostBytes)
  }
  return zipSync(entries, { level: ZIP_STORE_LEVEL })
}

/** Submit feedback without requiring the workbench or an admitted storage profile. */
export async function sendFeedbackForm(
  baseUrl: string,
  body: FormData,
  send: typeof fetch,
  key?: string
): Promise<FeedbackSubmissionResult> {
  if (!baseUrl) return { ok: false, code: 'unavailable' }
  const response = await send(baseUrl + FEEDBACK_SUBMIT_PATH, {
    method: 'POST',
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(FEEDBACK_LIMITS.submitTimeoutMs),
    headers: key ? { authorization: `Bearer ${key}` } : {},
  })
  if (!response.ok)
    return {
      ok: false,
      code: 'failed',
      rateLimited: response.status === FEEDBACK_HTTP_RATE_LIMITED,
      ...(response.status >= FEEDBACK_HTTP_SERVER_ERROR ? { outcomeUnconfirmed: true } : {}),
    }
  const payload = await responseObject(response)
  if (payload.ok === false) return { ok: false, code: 'failed' }
  if (
    typeof payload.id !== 'string' ||
    !payload.id.trim() ||
    payload.id.length > FEEDBACK_LIMITS.receiptId
  )
    return { ok: false, code: 'failed', outcomeUnconfirmed: true }
  return { ok: true, id: payload.id }
}

export class FeedbackSubmissionService {
  private busy = false
  constructor(private readonly ports: FeedbackSubmissionPorts) {}

  async submit(
    value: unknown,
    isCurrent: () => boolean = this.ports.isCurrent
  ): Promise<FeedbackSubmissionResult> {
    if (!feedbackSubmissionRequest(value)) return { ok: false, code: 'invalid_request' }
    if (!isCurrent()) return { ok: false, code: 'invalid_sender' }
    if (this.busy) return { ok: false, code: 'busy' }
    if (!this.ports.baseUrl) return { ok: false, code: 'unavailable' }
    this.busy = true
    try {
      return await this.send(value, isCurrent)
    } catch {
      return { ok: false, code: 'failed' }
    } finally {
      this.busy = false
    }
  }

  private async send(
    request: FeedbackSubmissionRequest,
    isCurrent: () => boolean
  ): Promise<FeedbackSubmissionResult> {
    const ports = this.ports
    const token = await ports.readToken()
    const segments = token.split('.')
    const accountToken = segments.length === JWT_SEGMENTS && segments.every(Boolean) ? token : ''
    let key = ''
    if (accountToken && !ports.accountBaseUrl) return { ok: false, code: 'unavailable' }
    if (accountToken && ports.accountBaseUrl) {
      try {
        const response = await ports.fetch(ports.accountBaseUrl + MANAGED_KEY_PATH, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(FEEDBACK_LIMITS.credentialTimeoutMs),
          headers: { authorization: `Bearer ${accountToken}`, 'content-type': 'application/json' },
          body: JSON.stringify({ slot: MANAGED_KEY_SLOT, name: MANAGED_KEY_NAME }),
        })
        if (!response.ok) return { ok: false, code: 'unavailable' }
        const payload = await responseObject(response)
        if (typeof payload.token !== 'string' || !payload.token.startsWith('ssk-'))
          return { ok: false, code: 'unavailable' }
        key = payload.token
      } catch {
        return { ok: false, code: 'unavailable' }
      }
    }
    if (!isCurrent() || (await ports.readToken()) !== token)
      return { ok: false, code: 'identity_changed' }
    let bundle: Uint8Array | undefined
    let diagnostics: FeedbackSubmissionResult['diagnostics'] = 'not_requested'
    if (request.includeLogs) {
      try {
        bundle = await ports.collectBundle(request, token)
        if (!bundle.byteLength) throw new FeedbackCollectionError('empty_bundle')
        if (bundle.byteLength > FEEDBACK_LIMITS.bundleBytes)
          throw new FeedbackCollectionError('bundle_too_large')
        diagnostics = 'complete'
      } catch (error) {
        const failure =
          error instanceof FeedbackCollectionError
            ? error
            : new FeedbackCollectionError('transport_error')
        bundle = await localBundle(request, ports, failure)
        diagnostics = 'partial'
      }
    } else if (request.recordingReport || request.rendererDiagnostics)
      bundle = await localBundle(request, ports)
    if (bundle && bundle.byteLength > FEEDBACK_LIMITS.bundleBytes)
      return { ok: false, code: 'invalid_request' }
    if (!isCurrent() || (await ports.readToken()) !== token)
      return { ok: false, code: 'identity_changed' }
    const body = new FormData()
    body.set('description', request.description.trim())
    if (request.email?.trim()) body.set('email', request.email.trim())
    body.set('client_version', ports.version)
    body.set('client_platform', PLATFORM_NAMES[ports.platform] ?? ports.platform)
    body.set('client_arch', ports.arch)
    for (const image of request.images)
      body.append('images', blob(image.bytes, image.type), image.name)
    if (bundle) {
      body.set('attach_logs', 'true')
      body.set('logs_bundle', blob(bundle, 'application/zip'), `scholarseed-logs-${Date.now()}.zip`)
    }
    const submitted = await sendFeedbackForm(ports.baseUrl, body, ports.fetch, key).catch(
      (): FeedbackSubmissionResult => ({ ok: false, code: 'failed', outcomeUnconfirmed: true })
    )
    if (!submitted.ok) return submitted
    if (!isCurrent() || (await ports.readToken()) !== token)
      return { ok: false, code: 'identity_changed', outcomeUnconfirmed: true }
    return { ...submitted, diagnostics }
  }
}

export async function submitConversationFeedback(
  sessionId: string,
  requestId: string,
  post: (path: string, body: object) => Promise<Response>,
  submit: () => Promise<FeedbackSubmissionResult>
): Promise<FeedbackSubmissionResult> {
  const session = `/api/serve/sessions/${encodeURIComponent(sessionId)}`
  const request = encodeURIComponent(requestId)
  const claim = await post(`${session}/feedback/${request}/claim`, {}).catch(() => null)
  if (!claim?.ok)
    return { ok: false, code: 'unavailable', outcomeUnconfirmed: !claim || claim.status === 409 }

  const result = await submit()
  const receipt: ConversationFeedbackReceipt = {
    status: result.ok ? 'submitted' : result.outcomeUnconfirmed ? 'unconfirmed' : 'failed',
    id: result.id,
    diagnostics: result.diagnostics,
  }
  const path = `${session}/hil/${request}`
  const body = { answers: { [requestId]: JSON.stringify(receipt) } }
  // The HIL endpoint accepts an identical answer again if the first response was lost.
  const acknowledge = () => post(path, body).catch(() => null)
  const first = await acknowledge()
  const acknowledged = first ?? (await acknowledge())
  return acknowledged?.ok ? result : { ...result, outcomeUnconfirmed: !result.ok }
}
