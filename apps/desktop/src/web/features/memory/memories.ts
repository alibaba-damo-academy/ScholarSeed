import { apiFetch } from '../../app/api/client.ts'
import { openSystemPath, type SystemPathResult } from '../../api.ts'

import type { MemoryGroup, MemoryScope } from './context'
import { memoryFiles, type MemoryFile } from './files.ts'
import { MemoryRequestError as SessionMemoryError } from './errors.ts'

/** Open a path supplied by the memory library, including roots outside a project. */
export async function openMemoryPath(path: string): Promise<SystemPathResult> {
  if (!window.scholarseed?.addAuthorizedRoot)
    return {
      ok: false,
      error: 'desktop bridge unavailable',
      applicationFailure: { code: 'desktop_bridge_unavailable' },
    }
  try {
    const authorized = await window.scholarseed.addAuthorizedRoot('external', path)
    if (!authorized) return { ok: false, error: 'memory_path_authorization_failed' }
    return await openSystemPath(path)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export interface MemoryDocumentSource {
  kind: 'memory'
  path: string
  revision?: string
  mediaType?: string
  renderKind?: string
}

export class MemoryDocumentError extends Error {
  constructor(
    readonly code:
      | 'memory_document_not_found'
      | 'memory_document_unreadable'
      | 'memory_document_content_unavailable'
  ) {
    super(code)
  }
}

function windowsMemoryPath(path: string): string | undefined {
  if (/^(?:[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/i.test(path)) return path.replaceAll('\\', '/')
}

export async function loadMemoryDocument(source: MemoryDocumentSource): Promise<MemoryFile> {
  const libraries = await getMemoryLibraries()
  const files = libraries.groups.flatMap((group) => memoryFiles(group))
  let file = files.find((candidate) => candidate.path === source.path)
  const windowsPath = windowsMemoryPath(source.path)
  if (!file && windowsPath) {
    const matches = files.filter((candidate) => windowsMemoryPath(candidate.path) === windowsPath)
    if (matches.length === 1) file = matches[0]
  }
  if (!file) throw new MemoryDocumentError('memory_document_not_found')
  if (file.status === 'unreadable') throw new MemoryDocumentError('memory_document_unreadable')
  const text = file.text ?? file.content
  if (text === undefined) throw new MemoryDocumentError('memory_document_content_unavailable')
  return { ...file, text }
}

export interface SessionMemoryJob {
  job_id: string
  state: 'queued' | 'running' | 'completed' | 'partial' | 'failed' | 'interrupted'
  stage: string
  error?: string | null
  metrics?: {
    input_tokens: number | null
    output_tokens: number | null
    elapsed_seconds: number | null
    usage_complete: boolean
    model_calls: number | null
  }
}

export interface SessionMemoryState {
  ok: boolean
  global_enabled: boolean
  project_enabled: boolean
  model_configured: boolean
  published_revision: number
  project_id: string | null
  can_clear: boolean
  has_data: boolean
  job: SessionMemoryJob | null
  can_generate: boolean
  busy: boolean
}

const MEMORY_REQUEST_TIMEOUT_MS = 15000
export const MEMORY_POLL_INTERVAL_MS = 3000

export function getMemoryLibraries(
  signal?: AbortSignal
): Promise<{ enabled: Record<MemoryScope, boolean>; groups: MemoryGroup[] }> {
  return memoryRequest('/api/serve/memory/libraries', 'GET', undefined, signal)
}

export function setMemoryPreferences(
  scope: MemoryScope,
  enabled: boolean
): Promise<{ enabled: Record<MemoryScope, boolean> }> {
  return memoryRequest('/api/serve/memory/settings', 'PUT', { [`${scope}_enabled`]: enabled })
}

export { SessionMemoryError }

function sessionMemoryPath(sessionId: string): string {
  return `/api/serve/memory/sessions/${encodeURIComponent(sessionId)}`
}

export async function getSessionMemoryChanges(
  sessionId: string,
  signal?: AbortSignal
): Promise<MemoryGroup[]> {
  const result = await memoryRequest<{ groups: MemoryGroup[] }>(
    `${sessionMemoryPath(sessionId)}/changes`,
    'GET',
    undefined,
    signal
  )
  return result.groups
}

async function memoryRequest<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal
): Promise<T> {
  const response = await apiFetch(path, {
    method,
    cache: 'no-store',
    timeoutMs: MEMORY_REQUEST_TIMEOUT_MS,
    signal,
    ...(body === undefined
      ? {}
      : {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
  })
  if (response.status === 401) {
    window.dispatchEvent(new CustomEvent('scholarseed:auth-required'))
  }
  if (!response.ok) throw await SessionMemoryError.fromResponse(response)
  const result = await response.json()
  if (result.ok === false) {
    throw new SessionMemoryError(
      typeof result.error === 'string' ? result.error : 'memory_request_failed',
      response.status
    )
  }
  return result as T
}

export function getSessionMemory(
  sessionId: string,
  signal?: AbortSignal
): Promise<SessionMemoryState> {
  return memoryRequest(sessionMemoryPath(sessionId), 'GET', undefined, signal)
}

export function setSessionMemory(
  sessionId: string,
  scope: MemoryScope,
  enabled: boolean
): Promise<SessionMemoryState> {
  return memoryRequest(sessionMemoryPath(sessionId), 'PUT', {
    [scope === 'global' ? 'global_enabled' : 'project_enabled']: enabled,
  })
}

export function generateSessionMemory(
  sessionId: string
): Promise<{ ok: boolean; job_id: string; state: string; replayed: boolean }> {
  return memoryRequest(`${sessionMemoryPath(sessionId)}/generate`, 'POST', {})
}

export function memoryJobRunning(job: SessionMemoryJob | null | undefined): boolean {
  return job?.state === 'queued' || job?.state === 'running'
}

export function memoryStatusKey(state: SessionMemoryState) {
  const job = state.job
  if (job?.state === 'failed' || job?.state === 'interrupted' || job?.state === 'partial')
    return 'memory.failed'
  if (job?.state === 'completed') return 'memory.completed'
  if (memoryJobRunning(job)) {
    switch (job?.stage) {
      case 'extraction':
        return 'memory.extracting'
      case 'consolidation':
        return 'memory.consolidating'
      case 'overview':
        return 'memory.overview'
      default:
        return 'memory.queued'
    }
  }
  if (!state.project_id) return 'memory.noProject'
  if (!state.model_configured) return 'memory.unconfigured'
  if (state.busy) return 'memory.waitForReply'
  if (!state.global_enabled && !state.project_enabled) return 'memory.noScope'
  if (!state.can_generate) return 'memory.noHistory'
  return ''
}

export function memoryErrorKey(error: unknown) {
  if (error instanceof SessionMemoryError) {
    switch (error.code) {
      case 'memory_session_busy':
        return 'memory.waitForReply'
      case 'memory_credential_unavailable':
      case 'memory_model_unavailable':
      case 'memory_model_unconfigured':
        return 'memory.unconfigured'
      case 'memory_generation_disabled':
        return 'memory.noScope'
      case 'memory_history_empty':
        return 'memory.noHistory'
      case 'memory_project_required':
        return 'memory.noProject'
      case 'memory_library_busy':
        return 'memory.libraryBusy'
    }
  }
  return 'memory.requestFailed'
}

export type { MemoryScope } from './context'

export type MemoryLibraryTarget = { sessionId: string } | { projectId: string }

export interface MemoryOverview {
  ok: boolean
  project_id: string | null
  published_revision: number
  overview: string
  overview_format?: 'markdown'
  overview_filename?: string
  overview_groups: Array<{ dimension: string; title: string | null; texts: string[] }>
  empty: boolean
  has_data: boolean
  busy: boolean
  can_clear: boolean
}

function memoryLibraryPath(target: MemoryLibraryTarget): string {
  return 'sessionId' in target
    ? sessionMemoryPath(target.sessionId)
    : `/api/serve/memory/projects/${encodeURIComponent(target.projectId)}`
}

export function getMemoryOverview(
  target: MemoryLibraryTarget | null,
  scope: MemoryScope = 'project'
): Promise<MemoryOverview> {
  if (scope === 'global') return memoryRequest('/api/serve/memory/global/overview')
  if (!target) throw new SessionMemoryError('memory_project_required')
  return memoryRequest(`${memoryLibraryPath(target)}/overview`)
}

export function clearMemoryLibrary(
  target: MemoryLibraryTarget | null,
  scope: MemoryScope = 'project'
): Promise<SessionMemoryState | MemoryOverview> {
  if (scope === 'global') return memoryRequest('/api/serve/memory/global/library', 'DELETE')
  if (!target) throw new SessionMemoryError('memory_project_required')
  return memoryRequest(`${memoryLibraryPath(target)}/library`, 'DELETE')
}

/** Wait for both owners before refreshing, including when one rejects early. */
export async function synchronizeMemoryChanges(operations: Promise<unknown>[]): Promise<void> {
  const results = await Promise.allSettled(operations)
  const failed = results.find((result) => result.status === 'rejected')
  if (failed?.status === 'rejected') throw failed.reason
}
