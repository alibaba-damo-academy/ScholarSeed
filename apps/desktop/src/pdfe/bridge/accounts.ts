export type PreviewAccountMode = 'ready' | 'delayed' | 'failed' | 'anonymous' | 'no-base'
export type PreviewLoginMode = 'ready' | 'anonymous'
export const PREVIEW_LOGIN = { path: '/__preview/account', modes: ['ready', 'anonymous'] } as const
export const PREVIEW_CREDITS = {
  path: '/api/account/credits',
  unavailableCode: 'preview_credits_unavailable',
} as const

export function isPreviewLoginMode(value: unknown): value is PreviewLoginMode {
  return typeof value === 'string' && (PREVIEW_LOGIN.modes as readonly string[]).includes(value)
}

export function previewAccountMode(
  value: unknown,
  declared: PreviewAccountMode | undefined,
  controllable: boolean
): PreviewAccountMode | undefined {
  if (!controllable) return declared
  if (!value || typeof value !== 'object' || !('mode' in value) || !isPreviewLoginMode(value.mode))
    throw new Error('Invalid preview login control state')
  return value.mode
}

export interface PreviewAccountBootstrap {
  instance: string
  mode: PreviewAccountMode
  capability: string | null
}

const ACCOUNT_CAPABILITY =
  /^preview-account:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

export function readPreviewAccountBootstrap(
  value: unknown,
  instance: string,
  mode: PreviewAccountMode | undefined
): PreviewAccountBootstrap | undefined {
  if (value === undefined && mode === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid preview account bootstrap')
  const record = value as Record<string, unknown>
  const hasCapability = mode === 'ready' || mode === 'delayed' || mode === 'failed'
  if (
    mode === undefined ||
    Object.keys(record).length !== 3 ||
    record.instance !== instance ||
    record.mode !== mode ||
    (hasCapability
      ? typeof record.capability !== 'string' || !ACCOUNT_CAPABILITY.test(record.capability)
      : record.capability !== null)
  ) {
    throw new Error('Invalid preview account bootstrap')
  }
  return { instance, mode, capability: record.capability as string | null }
}

export function previewAccountBase(
  origin: string,
  bootstrap: PreviewAccountBootstrap | undefined
): string {
  if (!bootstrap || bootstrap.mode === 'no-base') return ''
  const url = new URL(origin)
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname) || url.origin !== origin)
    throw new Error('Preview account requires its same-origin loopback renderer')
  return url.origin
}
