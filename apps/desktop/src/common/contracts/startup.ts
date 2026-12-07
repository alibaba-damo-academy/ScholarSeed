export const SCHEMA_UPGRADE_REQUIRED = 'schemaUpgradeRequired'
export const STARTUP_CHANNEL = 'scholarseed:startup'
export const STARTUP_RETRY_CHANNEL = 'scholarseed:startup-retry'
export const STARTUP_PHASE = {
  preparing: 'preparing',
  connecting: 'connecting',
  ready: 'ready',
  failed: 'failed',
} as const

export interface StartupSnapshot {
  generation: number
  revision: number
  phase: (typeof STARTUP_PHASE)[keyof typeof STARTUP_PHASE]
  apiBase: string | null
  error: string | null
  retryable: boolean
}

export const INITIAL_STARTUP: StartupSnapshot = {
  generation: 0,
  revision: 0,
  phase: STARTUP_PHASE.preparing,
  apiBase: null,
  error: null,
  retryable: false,
}
