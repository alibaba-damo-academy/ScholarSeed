import type { ConversationLayout } from '../../../../../packages/ui/document'

export const PLUGIN_SCHEME = 'scholarseed-plugin'
export const PLUGIN_SCHEME_PRIVILEGES = {
  standard: true,
  secure: true,
  supportFetchAPI: false,
  corsEnabled: true,
} as const
export const PLUGIN_MESSAGE_CHANNEL = 'scholarseed:component'
export const PLUGIN_REVOKED_CHANNEL = 'scholarseed:component-revoked'
export const PLUGIN_NAVIGATION_CHANNEL = 'scholarseed:plugin-navigation'
export const PLUGIN_FRAME_DIAGNOSTIC_PREFIX = '[plugin-frame]'
export const PLUGIN_DIAGNOSTIC_MESSAGE_LIMIT = 512
export const PLUGIN_DIAGNOSTIC_SOURCE_LIMIT = 256
export const PLUGIN_DIAGNOSTIC_STACK_LIMIT = 2048
export const PLUGIN_RUNTIME_DIAGNOSTIC_LIMIT = 16
export const PLUGIN_GESTURE_SECRET_BYTES = 32
export const PLUGIN_GESTURE_TTL_MS = 1000
export const PLUGIN_MAX_PLOT_BYTES = 4 * 1024 * 1024
export const PLUGIN_FRAME_HEIGHT = 320
export const PLUGIN_FRAME_START_TIMEOUT_MS = 15000
export const PLUGIN_FRAME_PHASES = {
  document: 'document',
  ready: 'ready',
  resource: 'resource',
  script: 'script',
} as const
export const PLUGIN_MAX_FRAME_HEIGHT = 1600
export const PLUGIN_REQUEST_TIMEOUT_MS = 60000
export const PLUGIN_MAX_PENDING_REQUESTS = 32
export const PLUGIN_MAX_REQUESTS = 4096
export const PLUGIN_MAX_FRAMES = 64
export const PLUGIN_UI_RESOURCE_PREFIX = '__ui__/'
export const PLUGIN_ANSWER_CAPABILITY = 'interaction.answer'
export const PUBLIC_COMPONENT_PLUGIN = 'host'
export const PUBLIC_QUESTION_SLOT = 'interaction.question'
export const PUBLIC_COMPONENT_FINGERPRINT = 'host-v3-results'
const LEGACY_PUBLIC_COMPONENT_FINGERPRINT = 'host-v3'
export function isPublicComponentFingerprint(fingerprint: string): boolean {
  return (
    fingerprint === PUBLIC_COMPONENT_FINGERPRINT ||
    fingerprint === LEGACY_PUBLIC_COMPONENT_FINGERPRINT
  )
}
export const RETIRED_PUBLIC_COMPONENT_FINGERPRINT = 'host-v1'
export const PUBLIC_COMPONENT_PENDING = 'pending'
export const PLUGIN_DISPLAY_TYPE = 'plugin-component'
export const PLUGIN_RPC_ERRORS = {
  draftUnavailable: 'plugin_draft_unavailable',
  draftFailed: 'plugin_draft_failed',
  copyUnavailable: 'plugin_copy_unavailable',
  copyFailed: 'plugin_copy_failed',
  copyGestureRequired: 'plugin_copy_gesture_required',
  requestLimit: 'plugin_request_limit',
  capabilityUndeclared: 'plugin_capability_undeclared',
  requestFailed: 'plugin_request_failed',
  validationUnavailable: 'component_validation_unavailable',
  plotGestureRequired: 'plot_export_gesture_required',
  plotSaveFailed: 'plot_export_save_failed',
  readOnly: 'plugin_card_read_only',
  plotFailed: 'plot_export_failed',
} as const
export interface PluginComponent {
  id: string
  slot?: string | null
  entry?: string
  openui?: ConversationLayout
  public?: boolean
  workbench?: boolean
  preview: string
  actions: { id: string; capability: string; input_schema?: Record<string, unknown> }[]
  input_schema?: Record<string, unknown>
  output_schema?: Record<string, unknown>
}
export interface PluginRequest {
  requestId: string
  action: string
  values: Record<string, unknown>
}
export interface PluginCopyContent {
  text: string
  markdown?: string
}
export interface PluginFrameDiagnostic {
  kind: 'error' | 'unhandledrejection'
  stage: 'startup' | 'runtime'
  name?: string
  message: string
  source?: string
  line?: number
  column?: number
  stack?: string
}
const BENIGN_PLUGIN_ERROR = /^ResizeObserver loop\b/i
const DIAGNOSTIC_SECRET =
  /(["']?\b(?:authorization|cookie|set-cookie|access[_-]?token|refresh[_-]?token|api[_-]?key|password|secret|nonce)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|[^\s,;}]+)/gi
const DIAGNOSTIC_BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi
const DIAGNOSTIC_USER_PATH =
  /(?:[A-Z]:[\\/]+Users[\\/]+[^\\/\r\n"']+|\/(?:Users|home)\/[^/\r\n"']+)/gi
const DIAGNOSTIC_HTTP_URL = /https?:\/\/[^\s<>"')]+/gi

export function isBenignPluginErrorMessage(message: unknown, hasErrorObject: boolean): boolean {
  return !hasErrorObject && typeof message === 'string' && BENIGN_PLUGIN_ERROR.test(message.trim())
}

export function sanitizePluginDiagnosticText(value: string, lease: string, limit: number): string {
  const pluginOrigin = `${PLUGIN_SCHEME}://${lease}/`
  const cleaned = value
    .replaceAll(pluginOrigin, 'plugin:///')
    .replace(new RegExp(`${PLUGIN_SCHEME}://[a-zA-Z0-9-]+/`, 'g'), 'plugin:///')
    .replace(DIAGNOSTIC_HTTP_URL, '<URL>')
    .replace(DIAGNOSTIC_BEARER, '$1 <REDACTED>')
    .replace(DIAGNOSTIC_SECRET, '$1"<REDACTED>"')
    .replace(DIAGNOSTIC_USER_PATH, '<HOME>')
    .trim()
  return cleaned.length <= limit ? cleaned : `${cleaned.slice(0, limit)}…`
}

export function componentDiagnostic(value: unknown, lease: string): PluginFrameDiagnostic | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const message = value as Record<string, unknown>
  if (
    message.channel !== PLUGIN_MESSAGE_CHANNEL ||
    message.lease !== lease ||
    Object.keys(message).some(
      (key) => !['channel', 'lease', 'phase', 'diagnostic'].includes(key)
    ) ||
    (message.phase !== undefined && message.phase !== PLUGIN_FRAME_PHASES.script) ||
    !message.diagnostic ||
    typeof message.diagnostic !== 'object' ||
    Array.isArray(message.diagnostic)
  )
    return null
  const raw = message.diagnostic as Record<string, unknown>
  if (
    Object.keys(raw).some(
      (key) =>
        !['kind', 'stage', 'name', 'message', 'source', 'line', 'column', 'stack'].includes(key)
    ) ||
    (raw.kind !== 'error' && raw.kind !== 'unhandledrejection') ||
    (raw.stage !== 'startup' && raw.stage !== 'runtime') ||
    typeof raw.message !== 'string'
  )
    return null
  const result: PluginFrameDiagnostic = {
    kind: raw.kind,
    stage: raw.stage,
    message: sanitizePluginDiagnosticText(raw.message, lease, PLUGIN_DIAGNOSTIC_MESSAGE_LIMIT),
  }
  if (typeof raw.name === 'string' && raw.name.trim()) {
    result.name = sanitizePluginDiagnosticText(raw.name, lease, 64)
  }
  if (typeof raw.source === 'string' && raw.source.trim()) {
    result.source = sanitizePluginDiagnosticText(raw.source, lease, PLUGIN_DIAGNOSTIC_SOURCE_LIMIT)
  }
  if (typeof raw.line === 'number' && Number.isSafeInteger(raw.line) && raw.line >= 0) {
    result.line = raw.line
  }
  if (typeof raw.column === 'number' && Number.isSafeInteger(raw.column) && raw.column >= 0) {
    result.column = raw.column
  }
  if (typeof raw.stack === 'string' && raw.stack.trim()) {
    result.stack = sanitizePluginDiagnosticText(raw.stack, lease, PLUGIN_DIAGNOSTIC_STACK_LIMIT)
  }
  return result
}
export function componentPlotExport(
  value: unknown,
  lease: string
): { requestId: string; revision: number; plot: unknown; copy?: true } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const message = value as Record<string, unknown>
  const copy = 'copyPlot' in message
  const plot = copy ? message.copyPlot : message.exportPlot
  if (
    Object.keys(message).some(
      (key) =>
        !['channel', 'lease', 'requestId', 'revision', copy ? 'copyPlot' : 'exportPlot'].includes(
          key
        )
    ) ||
    message.channel !== PLUGIN_MESSAGE_CHANNEL ||
    message.lease !== lease ||
    typeof message.requestId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(message.requestId) ||
    !Number.isSafeInteger(message.revision) ||
    Number(message.revision) < 0 ||
    !plot ||
    typeof plot !== 'object' ||
    Array.isArray(plot)
  )
    return null
  try {
    if (new TextEncoder().encode(JSON.stringify(message)).length > PLUGIN_MAX_PLOT_BYTES)
      return null
  } catch {
    return null
  }
  return {
    requestId: message.requestId,
    revision: Number(message.revision),
    plot,
    ...(copy ? { copy: true } : {}),
  }
}
export function createComponentGesture(now: () => number = () => Date.now()): {
  receive: (value: unknown, lease: string, revision: number) => boolean
  consume: (revision: number) => boolean
} {
  let secret: string | undefined
  let sequence = 0
  let grant: { expires: number; revision: number } | undefined
  return {
    receive(value, lease, revision) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false
      const message = value as Record<string, unknown>
      if (message.channel !== PLUGIN_MESSAGE_CHANNEL || message.lease !== lease) return false
      if (message.gesture === 'init') {
        if (
          secret ||
          Object.keys(message).some(
            (key) => !['channel', 'lease', 'gesture', 'secret'].includes(key)
          ) ||
          typeof message.secret !== 'string' ||
          !new RegExp(`^[a-f0-9]{${PLUGIN_GESTURE_SECRET_BYTES * 2}}$`).test(message.secret)
        )
          return false
        secret = message.secret
        return true
      }
      if (
        message.gesture !== 'proof' ||
        !secret ||
        message.secret !== secret ||
        Object.keys(message).some(
          (key) => !['channel', 'lease', 'gesture', 'secret', 'sequence', 'issued'].includes(key)
        ) ||
        !Number.isSafeInteger(message.sequence) ||
        Number(message.sequence) <= sequence ||
        !Number.isSafeInteger(message.issued) ||
        Number(message.issued) > now() ||
        Number(message.issued) + PLUGIN_GESTURE_TTL_MS < now()
      )
        return false
      sequence = Number(message.sequence)
      grant = { expires: Number(message.issued) + PLUGIN_GESTURE_TTL_MS, revision }
      return true
    },
    consume(revision) {
      const current = grant
      grant = undefined
      return Boolean(current && current.revision === revision && current.expires >= now())
    },
  }
}
export function componentCopyText(
  value: unknown,
  lease: string
): { requestId: string; revision: number; text: string } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { copyText, ...message } = value as Record<string, unknown>
  if (typeof copyText !== 'string' || 'copy' in message) return null
  const copy = componentCopy({ ...message, copy: { text: copyText } }, lease)
  return copy ? { requestId: copy.requestId, revision: copy.revision, text: copyText } : null
}

export function componentRPC(value: unknown, lease: string): PluginRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { requestId, ...message } = value as Record<string, unknown>
  if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(requestId)) return null
  if (typeof message.action !== 'string') return null
  const action = componentActionValue(message, lease)
  return action ? { requestId, ...action } : null
}
export function componentCopy(
  value: unknown,
  lease: string
): { requestId: string; revision: number; content: PluginCopyContent } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const message = value as Record<string, unknown>
  if (
    Object.keys(message).some(
      (key) => !['channel', 'lease', 'requestId', 'revision', 'copy'].includes(key)
    ) ||
    message.channel !== PLUGIN_MESSAGE_CHANNEL ||
    message.lease !== lease ||
    typeof message.requestId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(message.requestId) ||
    typeof message.revision !== 'number' ||
    !Number.isSafeInteger(message.revision) ||
    message.revision < 0 ||
    !message.copy ||
    typeof message.copy !== 'object' ||
    Array.isArray(message.copy)
  )
    return null
  const content = message.copy as Record<string, unknown>
  if (
    Object.keys(content).some((key) => !['text', 'markdown'].includes(key)) ||
    typeof content.text !== 'string' ||
    !content.text.trim() ||
    (content.markdown !== undefined && typeof content.markdown !== 'string')
  )
    return null
  try {
    JSON.stringify(message)
  } catch {
    return null
  }
  return {
    requestId: message.requestId,
    revision: message.revision,
    content: content as unknown as PluginCopyContent,
  }
}
export type PluginRequestHandler = (
  action: string,
  values: Record<string, unknown>,
  capability: string,
  authorize: () => Promise<void>
) => Promise<unknown>

export function pluginErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const candidate = error as { code?: unknown; failure?: { code?: unknown } }
  const code = candidate.failure?.code ?? candidate.code
  return typeof code === 'string' && /^[A-Za-z0-9_]{1,128}$/.test(code) ? code : undefined
}

export function componentRequest(
  value: unknown,
  lease: string,
  component: PluginComponent
): PluginRequest | null {
  const request = componentRPC(value, lease)
  return request && component.actions.some((action) => action.id === request.action)
    ? request
    : null
}

export function componentDraft(
  value: unknown,
  lease: string
): { requestId: string; values: Record<string, unknown> } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const message = value as Record<string, unknown>
  if (
    Object.keys(message).some((key) => !['channel', 'lease', 'requestId', 'draft'].includes(key)) ||
    message.channel !== PLUGIN_MESSAGE_CHANNEL ||
    message.lease !== lease ||
    typeof message.requestId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(message.requestId) ||
    !message.draft ||
    typeof message.draft !== 'object' ||
    Array.isArray(message.draft)
  )
    return null
  try {
    JSON.stringify(message)
  } catch {
    return null
  }
  return { requestId: message.requestId, values: message.draft as Record<string, unknown> }
}

export function componentHeight(value: unknown, lease: string): number | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const message = value as Record<string, unknown>
  if (
    Object.keys(message).some((key) => !['channel', 'lease', 'height'].includes(key)) ||
    message.channel !== PLUGIN_MESSAGE_CHANNEL ||
    message.lease !== lease ||
    typeof message.height !== 'number' ||
    !Number.isFinite(message.height) ||
    message.height <= 0
  )
    return null
  return Math.min(Math.ceil(message.height), PLUGIN_MAX_FRAME_HEIGHT)
}
export interface PluginDescriptor {
  id: string
  version: string
  capabilities: string[]
  components: PluginComponent[]
}
export interface PluginInstallationReceipt {
  name: string
  version: string
  enabled: boolean
  sha256: string
}
export interface PluginReport {
  kind?: 'ui'
  valid: boolean
  update?: boolean
  installed_version?: string
  candidate?: string
  sha256: string
  descriptor: PluginDescriptor | null
  issues: { code: string; path: string; message: string; severity: string }[]
  dependencies: Record<string, unknown>
}
export interface PreviewResponse {
  state: 'resolved' | 'failed' | 'cancelled'
  data: Record<string, unknown>
  set?: Record<string, unknown>
  append?: Record<string, unknown>
}
export interface PluginScenario {
  submissions?: Record<string, Record<string, unknown>[]>
  cases?: {
    label: string
    data?: Record<string, unknown>
    state?: Record<string, unknown>
    responses?: PluginScenario['responses']
    interaction?: PluginScenario['interaction']
  }[]
  data: Record<string, unknown>
  state?: Record<string, unknown>
  responses: Record<string, PreviewResponse & { steps?: PreviewResponse[] }>
  interaction?: {
    respond?: PreviewResponse[]
    interrupt?: PreviewResponse[]
    questions: {
      id: string
      header: string
      question: string
      options: { label: string; description?: string | null }[]
      papers?: { id: string; label: string; description?: string | null }[] | null
      multiSelect?: boolean
    }[]
  } | null
}
export interface PluginSnapshot {
  descriptor: PluginDescriptor
  fingerprint: string
  scenarios: Record<string, PluginScenario>
  files: Record<string, string>
  ui?: PluginUIResource
  interaction?: PluginInteractionState
}
export interface PluginUIIdentity {
  fingerprint: string
  version: string
  compatibility: string
}
export interface PluginUIResource extends PluginUIIdentity {
  runtime: string
  files: Record<string, string>
  exports: string[]
}
export interface PluginInteractionState {
  data: Record<string, unknown>
  state: Record<string, unknown>
  revision: number
  content_revision?: number
  status: string
  session_id: string
  turn_id: string
}
export interface PluginMount {
  descriptor: PluginDescriptor
  fingerprint: string
  scenarios: Record<string, PluginScenario>
  frames: Record<string, { url: string; lease: string }>
  ui?: PluginUIIdentity
  interaction?: PluginInteractionState
}
export interface PluginReference {
  plugin: string
  component: string
  fingerprint: string
  binding?: string
  workbench?: boolean
}
export const COMPONENT_CHECK_STAGE = {
  request: 'request',
  mount: 'mount',
  resource: 'resource',
  script: 'script',
  readySelector: 'ready_selector',
  alignment: 'alignment',
  paint: 'paint',
  render: 'render',
} as const
export type ComponentCheckStage = (typeof COMPONENT_CHECK_STAGE)[keyof typeof COMPONENT_CHECK_STAGE]

export const COMPONENT_RENDER_STATUSES = [
  'pending',
  'submitting',
  'resolved',
  'cancelled',
  'stale',
  'unknown',
] as const
export type ComponentRenderStatus = (typeof COMPONENT_RENDER_STATUSES)[number]

const COMPONENT_CHECK_STAGES = new Set<string>(Object.values(COMPONENT_CHECK_STAGE))
const COMPONENT_RENDER_STATUS_SET = new Set<string>(COMPONENT_RENDER_STATUSES)
const HOST_ROOT_SELECTOR_PATTERN = /^(?:\*|div)?#root$/i
export const COMPONENT_CHECK_MAX_ERRORS = 8
export const COMPONENT_CHECK_HOST_ROOT_ERROR =
  'readySelector must target a visible element rendered inside #root, not #root itself'

export function isComponentRenderStatus(value: unknown): value is ComponentRenderStatus {
  return typeof value === 'string' && COMPONENT_RENDER_STATUS_SET.has(value)
}

export function isHostRootSelector(selector: string): boolean {
  return selector.split(',').some((part) => HOST_ROOT_SELECTOR_PATTERN.test(part.trim()))
}

export class ComponentCheckFailure extends Error {
  readonly stage: ComponentCheckStage
  readonly detail: string
  readonly renderErrors: string[]

  constructor(stage: ComponentCheckStage, message: string, renderErrors: string[] = []) {
    super(message)
    this.name = 'ComponentCheckFailure'
    this.stage = stage
    this.detail = message
    this.renderErrors = renderErrors
  }
}

export interface ComponentCheckFailureBody {
  stage: ComponentCheckStage
  message: string
  renderErrors?: string[]
}

export function componentCheckFailureBody(error: unknown): ComponentCheckFailureBody {
  if (error instanceof ComponentCheckFailure) {
    const message = sanitizePluginDiagnosticText(error.detail, '', PLUGIN_DIAGNOSTIC_MESSAGE_LIMIT)
    const renderErrors = error.renderErrors
      .filter((item) => typeof item === 'string' && item.trim())
      .slice(0, COMPONENT_CHECK_MAX_ERRORS)
      .map((item) => sanitizePluginDiagnosticText(item, '', PLUGIN_DIAGNOSTIC_MESSAGE_LIMIT))
    return {
      stage: error.stage,
      message: message || 'component verification failed',
      ...(renderErrors.length ? { renderErrors } : {}),
    }
  }
  if (error && typeof error === 'object') {
    const candidate = error as Record<string, unknown>
    const stage: ComponentCheckStage =
      typeof candidate.stage === 'string' && COMPONENT_CHECK_STAGES.has(candidate.stage)
        ? (candidate.stage as ComponentCheckStage)
        : COMPONENT_CHECK_STAGE.render
    const rawMessage =
      typeof candidate.detail === 'string'
        ? candidate.detail
        : typeof candidate.message === 'string'
          ? candidate.message
          : ''
    const message = rawMessage
      ? sanitizePluginDiagnosticText(rawMessage, '', PLUGIN_DIAGNOSTIC_MESSAGE_LIMIT)
      : 'component verification failed'
    const renderErrors = Array.isArray(candidate.renderErrors)
      ? candidate.renderErrors
          .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
          .slice(0, COMPONENT_CHECK_MAX_ERRORS)
          .map((item) => sanitizePluginDiagnosticText(item, '', PLUGIN_DIAGNOSTIC_MESSAGE_LIMIT))
      : []
    return {
      stage,
      message,
      ...(renderErrors.length ? { renderErrors } : {}),
    }
  }
  return {
    stage: COMPONENT_CHECK_STAGE.render,
    message: 'component verification failed',
  }
}

export function componentAction(
  value: unknown,
  lease: string,
  component: PluginComponent
): { action: string; values: Record<string, unknown> } | null {
  const action = componentActionValue(value, lease)
  return action && component.actions.some((candidate) => candidate.id === action.action)
    ? action
    : null
}

function componentActionValue(
  value: unknown,
  lease: string
): { action: string; values: Record<string, unknown> } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const message = value as Record<string, unknown>
  try {
    JSON.stringify(message)
  } catch {
    return null
  }
  if (
    Object.keys(message).some((key) => !['channel', 'lease', 'action', 'values'].includes(key)) ||
    message.channel !== PLUGIN_MESSAGE_CHANNEL ||
    message.lease !== lease ||
    typeof message.action !== 'string' ||
    !message.values ||
    typeof message.values !== 'object' ||
    Array.isArray(message.values)
  )
    return null
  return { action: message.action, values: message.values as Record<string, unknown> }
}
