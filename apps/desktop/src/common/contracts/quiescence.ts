export const PREFERENCE_SHUTDOWN_CHANNEL = {
  request: 'scholarseed:preferences-shutdown',
  reply: 'scholarseed:preferences-shutdown-reply',
} as const
export const PREFERENCE_SHUTDOWN_ERROR = {
  unsaved: 'ERR_PREFERENCES_UNSAVED',
  frozen: 'ERR_PREFERENCES_FROZEN',
  timeout: 'ERR_PREFERENCES_TIMEOUT',
  receipt: 'ERR_PREFERENCES_RECEIPT',
} as const
export type PreferenceShutdownMode = 'shutdown' | 'maintenance'
export type PreferenceShutdownRequest = {
  requestId: number
  mode: PreferenceShutdownMode
} | null
export interface PreferenceShutdownReply {
  requestId: number
  ok: boolean
  writerId?: string
  acknowledgedRevision?: number
}
