export const PREVIEW_BROWSER = {
  path: '/__preview/browser',
  delayMs: 2_000,
  sampleCount: 24,
  sampleOrigin: 'https://preview.example.org',
  visitIntervalMs: 60_000,
  disposed: 'preview_browser_disposed',
  recoveryPath: '/__preview/browser/recover',
  recoveryUnavailable: 'preview_browser_recovery_unavailable',
  blankPage: 'about:blank',
  surfaceSampleCount: 2,
  maxSurfaceTabs: 100,
  paperPdf: 'https://arxiv.org/pdf/2611.09061',
  paperPages: 28,
} as const

export interface PreviewBrowserPolicy {
  seed: 'sample' | 'empty'
  policyRead?: 'normal' | 'delayed' | 'failed' | 'fail-once'
  historyRead?: 'normal' | 'delayed' | 'failed'
  write?: 'normal' | 'delayed' | 'fail-once'
  surface?: {
    paperPdf?: boolean
    seed: 'empty' | 'sample'
    read?: 'normal' | 'delayed' | 'failed'
    write?: 'normal' | 'delayed' | 'fail-once'
  }
}

export function previewPaperPage(input: string): number | null {
  if (input === PREVIEW_BROWSER.paperPdf) return 1
  if (!input.startsWith(`${PREVIEW_BROWSER.paperPdf}#page=`)) return null
  const value = input.slice(`${PREVIEW_BROWSER.paperPdf}#page=`.length)
  const page = Number(value)
  return /^\d+$/.test(value) && page >= 1 && page <= PREVIEW_BROWSER.paperPages ? page : null
}
