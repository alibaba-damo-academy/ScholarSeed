export const PREVIEW_DEVELOPER = {
  keysPath: '/api/account/api-keys',
  ensurePath: '/api/serve/skill-credential',
  refreshPath: '/api/serve/skill-credential/refresh',
  delayMs: 2_000,
  maxName: 64,
  maxKeys: 100,
  identityPrefix: 'preview-key:',
  tokenPrefix: 'preview-only:',
  manualName: '模拟手动密钥（不可认证）',
  managedName: '模拟托管密钥（不可认证）',
  invalid: 'invalid_api_key_name',
  invalidRequest: 'preview_developer_invalid',
  unknown: 'preview_developer_key_not_found',
  forbidden: 'preview_developer_key_operation_forbidden',
  busy: 'preview_developer_write_pending',
  capacity: 'preview_developer_capacity',
  disposed: 'preview_developer_disposed',
  readFailure: 'preview_developer_read_failed',
  writeFailure: 'preview_developer_write_failed',
} as const

export interface PreviewDeveloperPolicy {
  read: 'sample' | 'empty' | 'delayed' | 'failed'
  write: 'normal' | 'delayed' | 'fail-once'
}
