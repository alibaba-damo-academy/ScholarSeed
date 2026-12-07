export const PREVIEW_ARCHIVE = {
  delayMs: 2_000,
  writeFailure: 'preview_archive_write_unavailable',
  readFailure: 'preview_archive_read_unavailable',
  projectReadFailure: 'preview_archive_project_read_unavailable',
  recoveryPath: '/__preview/archives/recover',
  recoveryUnavailable: 'preview_archive_recovery_unavailable',
  historyFailure: 'preview_archive_history_unavailable',
  disposed: 'preview_archive_disposed',
} as const

export interface PreviewArchivePolicy {
  seed: 'sample' | 'empty'
  read: 'normal' | 'delayed' | 'failed'
  projectRead?: 'normal' | 'delayed' | 'failed' | 'fail-once'
  history: 'normal' | 'delayed' | 'failed' | 'empty'
  write: 'normal' | 'delayed' | 'fail-once'
}
