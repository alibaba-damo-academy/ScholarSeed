import { loadBuiltinDocument, type BuiltinDocumentSource } from './builtin.ts'
import {
  loadMemoryDocument,
  MemoryDocumentError,
  SessionMemoryError,
  type MemoryDocumentSource,
} from '../memory/memories.ts'
import { getSessionFiles } from '../../api.ts'
import { absoluteSessionFilePath } from '../../components/markdown/links.ts'
import { subscribeChanges } from '../../app/notifications.ts'
import { DirtyRefresh } from '../../../common/notifications.ts'
import { type NotificationTopic } from '../../../common/contracts/notifications.ts'
import type { AssistantContextCandidate } from '../../contracts/assistant'
import { relativeReferenceLink, savedCitationError } from './links.ts'
import { previewFormat } from './preview/routing.ts'
import {
  SAVED_CITATION_ROUTE,
  savedCitationUrl,
  artifactCitationUrl,
  type CitationResolution,
} from '../../contracts/citations.ts'
import type {
  DocumentCapabilities,
  LiteratureDocumentSource,
  OpenDocumentResult,
  PdfCommentRecord,
  PdfMarkRecord,
  PdfNoteRecord,
  PdfRecordSnapshot,
  PdfRecords,
  ProjectDocumentSource,
  RecordOwner,
  RecordTarget,
  SelectionAnchor,
  SessionFileSource,
} from '../../contracts/workbench'
import { fetchVersionCapability, type ResourceCapability } from '../../contracts/resources.ts'

const FAILURE_CODES = {
  networkError: 'network_error',
  unavailable: 'unavailable',
  failed: 'failed',
  unconfirmed: 'unconfirmed',
  http: (status: number) => `http_${status}`,
} as const

export type { ProjectDocumentSource } from '../../contracts/workbench'

export interface SessionArtifactSource {
  kind: 'session-artifact'
  sessionId: string
  artifactId: string
  memberPath?: string
  path: string
  absolutePath?: string
  revision?: string
  mediaType?: string
  renderKind?: string
}

export interface RuntimeFileSource {
  kind: 'runtime-file'
  path: string
  revision?: string
  mediaType?: string
  renderKind?: string
}

export interface VersionDocumentSource {
  kind: 'version'
  project: string
  versionId: string
  path: string
  revision: string
  mediaType?: string
  renderKind?: string
}

export interface ReviewBaselineSource {
  kind: 'review-base'
  project: string
  fileId: string
  reviewId: string
  path: string
  revision: string
  mediaType?: string
  renderKind?: string
}

export type DocumentSource =
  | BuiltinDocumentSource
  | MemoryDocumentSource
  | ProjectDocumentSource
  | LiteratureDocumentSource
  | SessionFileSource
  | SessionArtifactSource
  | RuntimeFileSource
  | VersionDocumentSource
  | ReviewBaselineSource

export type LocatedDocumentSource = ProjectDocumentSource | LiteratureDocumentSource

export function isLocatedDocumentSource(source: DocumentSource): source is LocatedDocumentSource {
  return source.kind === 'project' || source.kind === 'literature'
}

const PATH_AUTHORIZATION_FAILED = 'desktop_path_authorization_failed'

function isAbsoluteLocalPath(path: string): boolean {
  return /^(?:\/|[a-z]:[/\\]|\\\\)/i.test(path)
}

function isRelativeLocalPath(path: string): boolean {
  return !path.split(/[/\\]/).some((part) => !part || part === '.' || part === '..')
}

export async function resolveDocumentRevealPath(
  source: DocumentSource
): Promise<string | undefined> {
  if (isLocatedDocumentSource(source)) return (await resolveDocumentLocation(source)).absolute
  if (source.kind === 'runtime-file')
    return isAbsoluteLocalPath(source.path) ? source.path : undefined
  if (source.kind !== 'session-artifact' && source.kind !== 'session-file') return undefined
  if (
    source.kind === 'session-file' &&
    (source.artifactCitation || source.savedCitation || source.citation)
  )
    return undefined
  const listing = await getSessionFiles(source.sessionId)
  const artifact =
    source.kind === 'session-artifact'
      ? listing?.artifacts?.find((item) => item.artifact_id === source.artifactId)
      : undefined
  if (source.kind === 'session-artifact' && source.memberPath) {
    const parent = artifact?.kind === 'directory' ? artifact.absolute_path : undefined
    return parent && isAbsoluteLocalPath(parent) && isRelativeLocalPath(source.memberPath)
      ? absoluteSessionFilePath(parent, source.memberPath)
      : undefined
  }
  const path =
    artifact?.absolute_path ||
    (source.kind === 'session-artifact' && source.absolutePath) ||
    source.path
  if (isAbsoluteLocalPath(path)) return path
  if (!listing?.root || !isRelativeLocalPath(path)) return undefined
  return absoluteSessionFilePath(listing.root, path)
}

export async function resolveDocumentLocation(
  source: LocatedDocumentSource
): Promise<{ ok: boolean; error?: string; absolute?: string }> {
  try {
    const literature = source.kind === 'literature'
    const response = await fetch(
      literature
        ? `${base()}/api/v1/literatures/${encodeURIComponent(source.literatureId)}/attachments/${encodeURIComponent(source.attachmentId)}/location`
        : `${base()}/api/resource/reveal`,
      literature
        ? {
            credentials: 'include',
          }
        : {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: source.path, project: source.project ?? null }),
          }
    )
    const payload = (await response.json().catch(() => null)) as {
      detail?: string | { code?: string }
      absolute?: string
    } | null
    const detail = typeof payload?.detail === 'string' ? payload.detail : payload?.detail?.code
    if (!response.ok) return { ok: false, error: detail ?? FAILURE_CODES.http(response.status) }
    const absolute = payload?.absolute
    if (absolute && window.scholarseed?.addAuthorizedRoot) {
      const authorized = await window.scholarseed.addAuthorizedRoot('external', absolute)
      if (!authorized) return { ok: false, error: PATH_AUTHORIZATION_FAILED }
    }
    return { ok: true, absolute }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : FAILURE_CODES.networkError }
  }
}

export interface LoadedDocument {
  documentId: string
  source: DocumentSource
  viewer: OpenDocumentResult['viewer']
  processor: OpenDocumentResult['processor']
  capabilities: DocumentCapabilities
  revision: string
  mediaType: string
  contentKind?: OpenDocumentResult['content_kind']
  bytes: Uint8Array
  versioning?: ResourceCapability | null
  externalChange?: boolean
}

interface AttachmentProjection {
  viewer: OpenDocumentResult['viewer']
  processor: OpenDocumentResult['processor']
  content_kind: OpenDocumentResult['content_kind']
  capabilities: DocumentCapabilities
  media_type: string
  size: number
  revision: string
}

export const DOCUMENT_LOAD_FAILURE_KIND = 'document-load-failure' as const
const NETWORK_ERROR_CODE = 'document_network_error'
const HTTP_ERROR_CODE = 'document_http_error'
const NOT_FOUND_STATUS = 404
const REQUEST_TIMEOUT_STATUS = 408
const TOO_EARLY_STATUS = 425
const TOO_MANY_REQUESTS_STATUS = 429
const SERVER_ERROR_STATUS = 500

export interface DocumentLoadFailure {
  kind: typeof DOCUMENT_LOAD_FAILURE_KIND
  code: string
  message: string
  retryable: boolean
  status: number | null
}

export type DocumentLoadResult = LoadedDocument | DocumentLoadFailure

export function isDocumentLoadFailure(result: DocumentLoadResult): result is DocumentLoadFailure {
  return 'kind' in result && result.kind === DOCUMENT_LOAD_FAILURE_KIND
}

export function isMissingDocumentFailure(failure: DocumentLoadFailure): boolean {
  return failure.status === NOT_FOUND_STATUS
}

export const DOCUMENT_SAVE_TIMEOUT_MS = 15_000
export type CommitResult =
  | { ok: true; revision: string }
  | { ok: false; error: 'conflict' | 'unavailable' | 'failed' | 'unconfirmed' }

export type ManagedCopyResult =
  | { ok: true; project: string; path: string; revision: string }
  | { ok: false; error: 'unavailable' | 'failed' }

export type PdfMark = PdfMarkRecord
export type PdfComment = PdfCommentRecord

export interface PdfNoteExcerpt {
  id: string
  mark_id: string
  text: string
  page: number
}

export type PdfNote = Omit<PdfNoteRecord, 'excerpts'> & { excerpts: PdfNoteExcerpt[] }
export type { PdfRecordSnapshot, PdfRecords, RecordTarget }

const base = (): string => window.scholarseed?.getApiBase() ?? ''

export async function preparePdfComments(
  snapshot: PdfRecordSnapshot,
  markId: string
): Promise<AssistantContextCandidate[]> {
  const response = await fetch(`${base()}/api/workbench/pdf-comments/prepare`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      record_target: snapshot.record_target,
      mark_id: markId,
      record_revision: snapshot.record_revision,
      source_revision: snapshot.source_revision,
    }),
  })
  if (!response.ok) throw new Error('pdf_comment_prepare_failed')
  return ((await response.json()) as { refs: AssistantContextCandidate[] }).refs
}
const READ_ONLY_CAPABILITIES: DocumentCapabilities = {
  can_preview: true,
  can_edit: false,
  can_select: false,
  can_annotate: false,
  can_save: false,
  can_version: false,
  can_diff: false,
  pending: [],
}
const UTF8_PREVIEW_DECODER = new TextDecoder('utf-8', { fatal: true })
const NUL_BYTE = 0

function paramsFor(source: ProjectDocumentSource): URLSearchParams {
  const params = new URLSearchParams({ path: source.path })
  if (source.project) params.set('project', source.project)
  return params
}

function rawUrl(source: Exclude<DocumentSource, ProjectDocumentSource>): string {
  if (source.kind === 'literature')
    return `/api/v1/literatures/${encodeURIComponent(source.literatureId)}/attachments/${encodeURIComponent(source.attachmentId)}/content`
  if (source.kind === 'review-base') {
    const params = new URLSearchParams({ project: source.project })
    return `/api/resource/files/${encodeURIComponent(source.fileId)}/review/${encodeURIComponent(source.reviewId)}/base?${params.toString()}`
  }
  if (source.kind === 'version') {
    const params = new URLSearchParams({ project: source.project })
    return `/api/resource/versions/${encodeURIComponent(source.versionId)}/content?${params.toString()}`
  }
  if (source.kind === 'session-artifact') {
    const member = source.memberPath ? `?${new URLSearchParams({ member: source.memberPath })}` : ''
    return `/api/serve/sessions/${encodeURIComponent(source.sessionId)}/artifacts/${encodeURIComponent(source.artifactId)}/raw${member}`
  }
  if (source.kind === 'session-file') {
    if (source.artifactCitation) return artifactCitationUrl(source.artifactCitation, 'raw')
    if (source.savedCitation) return savedCitationUrl(source.savedCitation, 'raw')
    if (source.citation)
      return `/api/assistant/sessions/${encodeURIComponent(source.sessionId)}/answers/${encodeURIComponent(source.citation.answerId)}/citations/${encodeURIComponent(source.citation.handle)}/raw?answer_revision=${encodeURIComponent(source.citation.answerRevision)}`
    return `/api/serve/sessions/${encodeURIComponent(source.sessionId)}/files/raw?path=${encodeURIComponent(source.path)}`
  }
  return `/api/research/workspace/file/raw?path=${encodeURIComponent(source.path)}`
}

function literatureOpenUrl(source: LiteratureDocumentSource): string {
  return `/api/v1/literatures/${encodeURIComponent(source.literatureId)}/attachments/${encodeURIComponent(source.attachmentId)}/open`
}

function artifactOpenUrl(source: SessionArtifactSource): string {
  const member = source.memberPath ? `?${new URLSearchParams({ member: source.memberPath })}` : ''
  return `/api/serve/sessions/${encodeURIComponent(source.sessionId)}/artifacts/${encodeURIComponent(source.artifactId)}/open${member}`
}

export function viewerFromProjection(
  source: Exclude<DocumentSource, ProjectDocumentSource>
): OpenDocumentResult['viewer'] {
  const kind = source.renderKind
  const mediaType = (source.mediaType ?? '').split(';', 1)[0].trim().toLocaleLowerCase()
  if (kind === 'markdown' || mediaType === 'text/markdown' || mediaType === 'text/x-markdown')
    return 'markdown'
  if (kind === 'image' || mediaType.startsWith('image/')) return 'image'
  if (mediaType === 'application/pdf') return 'pdf'
  if (mediaType.includes('wordprocessingml')) return 'office'
  if (mediaType.includes('spreadsheetml') || mediaType === 'text/csv') return 'spreadsheet'
  if (mediaType.includes('presentationml')) return 'office'
  if (kind === 'code' || kind === 'json' || kind === 'html' || kind === 'text') return 'code'
  if (mediaType.startsWith('text/') || mediaType === 'application/json') return 'code'
  return 'unsupported'
}

async function digest(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes)
  const hashed = await crypto.subtle.digest('SHA-256', copy.buffer)
  return `sha256:${Array.from(new Uint8Array(hashed), (value) => value.toString(16).padStart(2, '0')).join('')}`
}

export async function digestText(text: string): Promise<string> {
  return digest(new TextEncoder().encode(text))
}

const SELECTION_SNAPSHOT_ROUTE = '/api/workbench/selection/snapshot'
const ATTACHMENT_SELECTION_SNAPSHOT_PATH = '/selection-snapshot'

export async function captureSelectionSnapshot(
  source: ProjectDocumentSource | LiteratureDocumentSource,
  sourceRevision: string,
  selection: SelectionAnchor
): Promise<{ snapshot_text: string; source_revision: string }> {
  const route =
    source.kind === 'literature'
      ? `/api/v1/literatures/${encodeURIComponent(source.literatureId)}/attachments/${encodeURIComponent(source.attachmentId)}${ATTACHMENT_SELECTION_SNAPSHOT_PATH}`
      : SELECTION_SNAPSHOT_ROUTE
  const body =
    source.kind === 'literature' && selection.locator.kind === 'calc'
      ? {
          source_revision: sourceRevision,
          sheet: selection.locator.sheet,
          range: selection.locator.range,
        }
      : {
          project_id: source.kind === 'project' ? source.project : undefined,
          source_id: source.path,
          source_revision: sourceRevision,
          locator_kind: selection.locator.kind,
          locator: selection.locator,
          selected_text_hash: await digestText(selection.text),
        }
  const response = await fetch(`${base()}${route}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(await response.text())
  return response.json()
}

export function documentIdFor(source: DocumentSource): string {
  if (source.kind === 'memory') return `memory:${source.path}`
  if (source.kind === 'builtin') return `builtin:${source.id}`
  if (source.kind === 'literature')
    return `literature:${source.literatureId}:attachment:${source.attachmentId}`
  if (source.kind === 'project')
    return source.assetId
      ? `project:${source.project ?? 'current'}:asset:${source.assetId}`
      : `project:${source.project ?? 'current'}:${source.path}`
  if (source.kind === 'session-artifact')
    return `artifact:${source.sessionId}:${source.artifactId}${source.memberPath ? `:member:${encodeURIComponent(source.memberPath)}` : ''}`
  if (source.kind === 'session-file') return `session:${source.sessionId}:${source.path}`
  if (source.kind === 'version') return `version:${source.project}:${source.versionId}`
  if (source.kind === 'review-base')
    return `review-base:${source.project}:${source.fileId}:${source.reviewId}:${source.revision}`
  return `runtime:${source.path}`
}

export async function loadVersionCapability(
  source: DocumentSource
): Promise<ResourceCapability | null> {
  if (source.kind !== 'project') return null
  return fetchVersionCapability(source.project ?? 'current', source.path)
}

function statusRetryable(status: number): boolean {
  return (
    status === REQUEST_TIMEOUT_STATUS ||
    status === TOO_EARLY_STATUS ||
    status === TOO_MANY_REQUESTS_STATUS ||
    status >= SERVER_ERROR_STATUS
  )
}

async function responseFailure(response: Response): Promise<DocumentLoadFailure> {
  let code = HTTP_ERROR_CODE
  let message = `${HTTP_ERROR_CODE}:${response.status}`
  let retryable = statusRetryable(response.status)
  try {
    const payload = (await response.json()) as {
      detail?: string | { code?: string; message?: string; retryable?: boolean }
      error?: string
    }
    if (typeof payload.detail === 'string' && payload.detail) {
      code = payload.detail
      message = payload.detail
    } else if (payload.detail && typeof payload.detail === 'object') {
      code = payload.detail.code || code
      message = payload.detail.message || code
      retryable = payload.detail.retryable ?? retryable
    } else if (typeof payload.error === 'string' && payload.error) {
      code = payload.error
      message = payload.error
    }
  } catch {
    // Preserve the stable HTTP fallback when an upstream returns a non-JSON body.
  }
  return {
    kind: DOCUMENT_LOAD_FAILURE_KIND,
    code,
    message,
    retryable,
    status: response.status,
  }
}

export async function loadDocument(
  source: DocumentSource,
  signal?: AbortSignal
): Promise<DocumentLoadResult> {
  try {
    signal?.throwIfAborted()
    if (source.kind === 'builtin') return await loadBuiltinDocument(source)
    if (source.kind === 'memory') {
      const file = await loadMemoryDocument(source)
      return {
        documentId: documentIdFor(source),
        source,
        viewer: 'markdown',
        processor: null,
        capabilities: READ_ONLY_CAPABILITIES,
        revision: file.updatedAt,
        mediaType: 'text/markdown',
        bytes: new TextEncoder().encode(file.text),
      }
    }
    if (source.kind === 'project') {
      const params = paramsFor(source)
      const opened = await fetch(`${base()}/api/workbench/open?${params.toString()}`, {
        credentials: 'include',
        cache: 'no-store',
        signal,
      })
      if (!opened.ok) return responseFailure(opened)
      const projection = (await opened.json()) as OpenDocumentResult
      signal?.throwIfAborted()
      let bytes = new Uint8Array()
      if (projection.viewer !== 'unsupported') {
        if (
          projection.viewer === 'spreadsheet' &&
          !projection.capabilities.can_edit &&
          previewFormat(source.path) !== 'xlsx'
        ) {
          params.set('preview', 'true')
        }
        const content = await fetch(`${base()}/api/workbench/content?${params.toString()}`, {
          credentials: 'include',
          cache: 'no-store',
          signal,
        })
        if (!content.ok) return responseFailure(content)
        bytes = new Uint8Array(await content.arrayBuffer())
      }
      const resolvedSource = {
        ...source,
        project: projection.project_id,
        assetId: projection.asset_id,
        recordTarget: projection.asset_id
          ? {
              owner: 'project_asset' as const,
              scope_id: projection.project_id,
              subject_id: projection.asset_id,
            }
          : undefined,
      }
      const versionState = projection.versioning
      return {
        documentId: documentIdFor(resolvedSource),
        source: resolvedSource,
        viewer: projection.viewer,
        processor: projection.processor,
        capabilities: projection.capabilities,
        revision: projection.revision,
        mediaType: projection.media_type,
        contentKind: projection.content_kind,
        bytes,
        versioning: versionState ?? undefined,
        externalChange: Boolean(versionState?.drifted),
      }
    }
    if (source.kind === 'literature' || source.kind === 'session-artifact') {
      const opened = await fetch(
        `${base()}${source.kind === 'literature' ? literatureOpenUrl(source) : artifactOpenUrl(source)}`,
        {
          credentials: 'include',
          cache: 'no-store',
          signal,
        }
      )
      if (!opened.ok) return responseFailure(opened)
      const projection = (await opened.json()) as AttachmentProjection
      signal?.throwIfAborted()
      let bytes = new Uint8Array()
      // Legacy Office sources cannot be previewed in-app but their exact bytes
      // remain available for an explicit export.
      if (projection.capabilities.can_preview || projection.viewer === 'office') {
        let contentUrl = `${base()}${rawUrl(source)}`
        if (
          projection.viewer === 'spreadsheet' &&
          !projection.capabilities.can_edit &&
          previewFormat(source.path) !== 'xlsx'
        )
          contentUrl += `${contentUrl.includes('?') ? '&' : '?'}preview=true`
        const content = await fetch(contentUrl, {
          credentials: 'include',
          cache: 'no-store',
          signal,
        })
        if (!content.ok) return responseFailure(content)
        bytes = new Uint8Array(await content.arrayBuffer())
      }
      const resolvedSource = {
        ...source,
        revision: projection.revision,
        mediaType: projection.media_type,
      }
      return {
        documentId: documentIdFor(source),
        source: resolvedSource,
        viewer: projection.viewer,
        processor: projection.processor,
        capabilities: projection.capabilities,
        revision: projection.revision,
        mediaType: projection.media_type,
        contentKind: projection.content_kind,
        bytes,
        versioning: null,
      }
    }
    const response = await fetch(`${base()}${rawUrl(source)}`, { credentials: 'include', signal })
    if (!response.ok) return responseFailure(response)
    const bytes = new Uint8Array(await response.arrayBuffer())
    const mediaType =
      response.headers.get('content-type') || source.mediaType || 'application/octet-stream'
    let viewer = viewerFromProjection({ ...source, mediaType })
    if (viewer === 'unsupported' || viewer === 'code' || viewer === 'markdown') {
      let text = !bytes.includes(NUL_BYTE)
      if (text) {
        try {
          UTF8_PREVIEW_DECODER.decode(bytes)
        } catch {
          text = false
        }
      }
      if (!text) viewer = 'unsupported'
      else if (viewer === 'unsupported') viewer = 'code'
    }
    return {
      documentId: documentIdFor(source),
      source,
      viewer,
      processor: null,
      capabilities: recordTargetFor(source)
        ? {
            ...READ_ONLY_CAPABILITIES,
            can_preview: viewer !== 'unsupported',
            can_select: viewer === 'pdf',
            can_annotate: viewer === 'pdf',
          }
        : {
            ...READ_ONLY_CAPABILITIES,
            can_preview: viewer !== 'unsupported',
          },
      revision: source.revision || (await digest(bytes)),
      mediaType,
      contentKind: viewer === 'code' || viewer === 'markdown' ? 'text' : 'binary',
      bytes,
      versioning: null,
    }
  } catch (error) {
    if (error instanceof MemoryDocumentError || error instanceof SessionMemoryError) {
      const status = error instanceof SessionMemoryError ? (error.status ?? null) : null
      return {
        kind: DOCUMENT_LOAD_FAILURE_KIND,
        code: error.code,
        message: error.message,
        retryable: status !== null && statusRetryable(status),
        status,
      }
    }
    return {
      kind: DOCUMENT_LOAD_FAILURE_KIND,
      code: NETWORK_ERROR_CODE,
      message: error instanceof Error ? error.message : NETWORK_ERROR_CODE,
      retryable: true,
      status: null,
    }
  }
}

export async function commitDocument(
  source: DocumentSource,
  bytes: Uint8Array,
  revision: string,
  signal: AbortSignal = AbortSignal.timeout(DOCUMENT_SAVE_TIMEOUT_MS)
): Promise<CommitResult> {
  if (source.kind === 'session-artifact' && source.memberPath)
    return { ok: false, error: FAILURE_CODES.unavailable }
  if (
    source.kind !== 'project' &&
    source.kind !== 'literature' &&
    source.kind !== 'session-artifact'
  ) {
    return { ok: false, error: 'unavailable' }
  }
  let receipt: Promise<Response> | undefined
  try {
    signal.throwIfAborted()
    const target =
      source.kind === 'project'
        ? `/api/workbench/content?${paramsFor(source).toString()}`
        : rawUrl(source)
    const url = `${base()}${target}`
    const options: RequestInit = {
      method: 'PUT',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/octet-stream',
        'If-Match': `"${revision}"`,
      },
      body: new Uint8Array(bytes),
      signal,
    }
    signal.throwIfAborted()
    receipt = fetch(url, options)
    const response = await receipt
    signal.throwIfAborted()
    if (response.status === 412) return { ok: false, error: 'conflict' }
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined)
      console.warn('Document commit failed', {
        source: source.kind,
        path: source.path,
        status: response.status,
      })
      return {
        ok: false,
        error: response.status >= 500 ? FAILURE_CODES.unconfirmed : FAILURE_CODES.failed,
      }
    }
    const next = response.headers.get('etag')?.replace(/^"|"$/g, '')
    return next ? { ok: true, revision: next } : { ok: false, error: FAILURE_CODES.unconfirmed }
  } catch (error) {
    console.warn(
      receipt ? 'Document commit request failed' : 'Document commit preparation failed',
      {
        source: source.kind,
        path: source.path,
        error,
      }
    )
    return { ok: false, error: receipt ? FAILURE_CODES.unconfirmed : FAILURE_CODES.failed }
  }
}

export async function createManagedCopy(
  source: DocumentSource,
  bytes: Uint8Array,
  name: string
): Promise<ManagedCopyResult> {
  if (source.kind !== 'project') return { ok: false, error: 'unavailable' }
  try {
    const params = new URLSearchParams({ project: source.project ?? 'current', name })
    const response = await fetch(`${base()}/api/workbench/managed-copy?${params.toString()}`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/octet-stream',
        'Idempotency-Key': crypto.randomUUID(),
      },
      body: new Uint8Array(bytes),
    })
    if (!response.ok) return { ok: false, error: 'failed' }
    const payload = (await response.json()) as {
      project?: string
      path?: string
      revision?: string
    }
    return payload.project && payload.path && payload.revision
      ? { ok: true, project: payload.project, path: payload.path, revision: payload.revision }
      : { ok: false, error: 'failed' }
  } catch {
    return { ok: false, error: 'failed' }
  }
}

const PDF_RECORD_FOCUS_EVENT = 'focus'
interface PdfRecordSubscriber {
  receive: (records: PdfRecordSnapshot) => void
  unavailable: () => void
}
interface PdfRecordSubscription {
  subscribers: Set<PdfRecordSubscriber>
  // Undefined while waiting for a read, null after a failed read.
  result: PdfRecordSnapshot | null | undefined
  retry: () => void
  stop: () => void
}
const pdfRecordSubscriptions = new Map<string, PdfRecordSubscription>()
const pdfRecordSnapshots = new Map<string, PdfRecordSnapshot>()
let pdfRecordSaveGeneration = 0

function recordIdentity(target: RecordTarget): string {
  return JSON.stringify([target.owner, target.scope_id, target.subject_id])
}

function publishPdfRecords(snapshot: PdfRecordSnapshot): void {
  const canonical = recordIdentity(snapshot.record_target)
  for (const [document, subscription] of pdfRecordSubscriptions) {
    const current = pdfRecordSnapshots.get(document)
    if (!current || recordIdentity(current.record_target) !== canonical) continue
    pdfRecordSnapshots.set(document, snapshot)
    subscription.result = snapshot
    for (const listener of subscription.subscribers) listener.receive(snapshot)
  }
}

function startPdfRecordSubscription(key: string, source: DocumentSource): PdfRecordSubscription {
  const target = recordTargetFor(source)
  const reportUnavailable = (): void => {
    subscription.result = null
    for (const listener of subscription.subscribers) listener.unavailable()
  }
  const refresh = new DirtyRefresh(
    async (signal) => {
      subscription.result = undefined
      const generation = pdfRecordSaveGeneration
      const current = await requestPdfRecords(source, signal)
      return { current, generation }
    },
    ({ current, generation }) => {
      if (generation !== pdfRecordSaveGeneration) {
        refresh.invalidate()
        return
      }
      if (current) {
        pdfRecordSnapshots.set(key, current)
        publishPdfRecords(current)
      } else {
        reportUnavailable()
      }
    },
    (error) => {
      console.warn('[pdf-records] refresh unavailable', error)
      reportUnavailable()
    }
  )
  const invalidate = (): void => refresh.invalidate()
  const subscription: PdfRecordSubscription = {
    subscribers: new Set(),
    result: undefined,
    retry: invalidate,
    stop: () => {
      refresh.stop()
      unsubscribe()
      window.removeEventListener?.(PDF_RECORD_FOCUS_EVENT, invalidate)
    },
  }
  const topics: NotificationTopic[] = ['records', 'literature']
  if (target?.owner !== 'literature_attachment') topics.push('resources')
  const unsubscribe = subscribeChanges(topics, (reset, changes) => {
    if (reset) {
      subscription.result = undefined
      refresh.invalidate(true)
      return
    }
    const canonical = pdfRecordSnapshots.get(key)?.record_target
    const relevant = changes.some(({ topic, subject }) => {
      if (topic !== 'records') return topics.includes(topic)
      // Until a project asset resolves, its canonical attachment can have a different ID.
      if (!canonical && target?.owner === 'project_asset') return true
      return !subject || subject === target?.subject_id || subject === canonical?.subject_id
    })
    if (relevant) invalidate()
  })
  window.addEventListener?.(PDF_RECORD_FOCUS_EVENT, invalidate)
  refresh.invalidate()
  return subscription
}

export function subscribePdfRecords(
  source: DocumentSource,
  listener: (records: PdfRecordSnapshot) => void,
  unavailable: () => void = () => undefined
): () => void {
  const key = documentIdFor(source)
  let subscription = pdfRecordSubscriptions.get(key)
  if (!subscription) {
    subscription = startPdfRecordSubscription(key, source)
    pdfRecordSubscriptions.set(key, subscription)
  }
  const subscriber = { receive: listener, unavailable }
  subscription.subscribers.add(subscriber)
  if (subscription.result) listener(subscription.result)
  else if (subscription.result === null) subscription.retry()
  return () => {
    if (subscription.subscribers.delete(subscriber) && !subscription.subscribers.size) {
      subscription.stop()
      pdfRecordSubscriptions.delete(key)
      pdfRecordSnapshots.delete(key)
    }
  }
}

export async function loadPdfRecords(source: DocumentSource): Promise<PdfRecordSnapshot | null> {
  try {
    const generation = pdfRecordSaveGeneration
    const snapshot = await requestPdfRecords(source)
    if (snapshot && generation === pdfRecordSaveGeneration)
      pdfRecordSnapshots.set(documentIdFor(source), snapshot)
    return snapshot
  } catch {
    return null
  }
}

async function requestPdfRecords(
  source: DocumentSource,
  signal?: AbortSignal
): Promise<PdfRecordSnapshot | null> {
  const target = recordTargetFor(source)
  if (!target) return null
  const response = await fetch(`${base()}${recordEndpoint(target, source)}`, {
    credentials: 'include',
    signal,
  })
  if (response.status >= 500) throw new Error(`PDF records HTTP ${response.status}`)
  if (!response.ok) return null
  const snapshot = (await response.json()) as PdfRecordSnapshot
  return snapshot
}

export async function commitPdfRecords(
  source: DocumentSource,
  records: PdfRecords,
  recordRevision: string,
  sourceRevision: string,
  projectId?: string | null
): Promise<PdfRecordSnapshot | 'conflict' | null> {
  const target = recordTargetFor(source)
  if (!target) return null
  try {
    const response = await fetch(`${base()}${recordEndpoint(target, source)}`, {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'If-Match': `"${recordRevision}"` },
      body: JSON.stringify({
        records,
        expected_source_revision: sourceRevision,
        ...(projectId === undefined ? {} : { project_id: projectId ?? '' }),
      }),
    })
    if (response.status === 412) return 'conflict'
    if (!response.ok) return null
    const saved = (await response.json()) as PdfRecordSnapshot
    pdfRecordSaveGeneration++
    pdfRecordSnapshots.set(documentIdFor(source), saved)
    publishPdfRecords(saved)
    return saved
  } catch {
    return null
  }
}

const RECORD_ENDPOINTS: Record<RecordOwner, (target: RecordTarget, project: string) => string> = {
  project_asset: (target, project) =>
    `/api/workbench/assets/${encodeURIComponent(target.subject_id)}/pdf/records?${new URLSearchParams({ project })}`,
  literature_attachment: (target, _project) =>
    `/api/v1/literatures/${encodeURIComponent(target.scope_id)}/attachments/${encodeURIComponent(target.subject_id)}/records`,
}

export function recordTargetFor(source: DocumentSource): RecordTarget | null {
  if (source.kind === 'literature') return source.recordTarget
  if (source.kind === 'session-file') return source.recordTarget ?? null
  if (source.kind === 'project' && source.assetId) {
    return { owner: 'project_asset', scope_id: source.project ?? '', subject_id: source.assetId }
  }
  return null
}

function recordEndpoint(target: RecordTarget, source: DocumentSource): string {
  const project = source.kind === 'project' ? (source.project ?? '') : ''
  return RECORD_ENDPOINTS[target.owner](target, project)
}

export type ImageOperationCode =
  | 'stageUnsupported'
  | 'stageFailed'
  | 'releaseFailed'
  | 'saveUnsupported'
  | 'saveFailed'
  | 'readFailed'
export class ImageOperationError extends Error {
  constructor(
    readonly code: ImageOperationCode,
    readonly status?: number
  ) {
    super(code)
    this.name = 'ImageOperationError'
  }
}

/** Persist first; the editor stores only this portable, URI-encoded relative path. */
export async function persistMarkdownImage(source: DocumentSource, file: File): Promise<string> {
  if (source.kind !== 'project') throw new ImageOperationError('saveUnsupported')
  const response = await fetch(`${base()}/api/workbench/images?${paramsFor(source)}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': file.type },
    body: file,
  })
  if (!response.ok) throw new ImageOperationError('saveFailed', response.status)
  const result = (await response.json()) as { path: string }
  return result.path
    .split('/')
    .map((part) =>
      encodeURIComponent(part).replace(
        /[!'()*]/g,
        (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`
      )
    )
    .join('/')
}

/** Resolve display only; never replace the Markdown node's persisted src. */
export function markdownImageUrl(source: DocumentSource, url: string, revision?: string): string {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(url)) return url
  if (source.kind === 'session-artifact' && source.memberPath === undefined) {
    const params = new URLSearchParams({ revision: revision ?? source.revision ?? '', href: url })
    return `${base()}/api/serve/sessions/${encodeURIComponent(source.sessionId)}/artifacts/${encodeURIComponent(source.artifactId)}/image?${params}`
  }
  if (
    source.kind === 'session-file' &&
    !source.artifactCitation &&
    !source.savedCitation &&
    !source.citation
  ) {
    const params = new URLSearchParams({
      path: source.path,
      revision: revision ?? source.revision ?? '',
      href: url,
    })
    return `${base()}/api/serve/sessions/${encodeURIComponent(source.sessionId)}/files/image?${params}`
  }
  if (source.kind !== 'project') return url
  const parent = source.path.slice(0, source.path.lastIndexOf('/') + 1)
  try {
    return `${base()}/api/workbench/content?${paramsFor({ ...source, path: parent + decodeURIComponent(url) })}`
  } catch {
    return url
  }
}

/** Document-scoped display resources; serialized Markdown keeps its relative paths. */
export function createMarkdownImageResolver(
  source: DocumentSource,
  revision?: () => string
): {
  resolve: (url: string) => string | Promise<string>
  dispose: () => void
} {
  const requests = new Map<string, Promise<string>>()
  const objectUrls = new Set<string>()
  const controller = new AbortController()
  return {
    resolve: (url) => {
      const endpoint = markdownImageUrl(source, url, revision?.())
      if (endpoint === url) return url
      const cached = requests.get(endpoint)
      if (cached) return cached
      const pending = (async () => {
        const response = await fetch(endpoint, {
          credentials: 'include',
          signal: controller.signal,
          cache: 'no-store',
        })
        if (!response.ok) throw new ImageOperationError('readFailed', response.status)
        const blob = await response.blob()
        controller.signal.throwIfAborted()
        const objectUrl = URL.createObjectURL(blob)
        objectUrls.add(objectUrl)
        return objectUrl
      })().catch((error) => {
        requests.delete(endpoint)
        throw error
      })
      requests.set(endpoint, pending)
      return pending
    },
    dispose: () => {
      controller.abort()
      objectUrls.forEach((url) => URL.revokeObjectURL(url))
      objectUrls.clear()
      requests.clear()
    },
  }
}

/** Resolve only a citation retained by the resource's persisted import receipt. */
export async function resolveSavedCitation(
  source: ProjectDocumentSource,
  handle: string
): Promise<CitationResolution> {
  const params = new URLSearchParams({ project: source.project ?? '', path: source.path, handle })
  const response = await fetch(`${base()}${SAVED_CITATION_ROUTE}?${params}`, {
    credentials: 'include',
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw savedCitationError(body?.detail)
  }
  return response.json()
}

export async function resolveDocumentReference(
  source: DocumentSource,
  revision: string,
  href: string
): Promise<{ text: string; fragment: string; revision: string; source_revision: string }> {
  if (!relativeReferenceLink(href)) throw new Error('document_reference_invalid')
  const params = new URLSearchParams({ revision, href })
  let endpoint: string
  if (source.kind === 'project' && source.project) {
    params.set('project', source.project)
    params.set('path', source.path)
    endpoint = '/api/workbench/reference'
  } else if (source.kind === 'session-artifact' && !source.memberPath) {
    endpoint = `/api/assistant/sessions/${encodeURIComponent(source.sessionId)}/artifacts/${encodeURIComponent(source.artifactId)}/reference`
  } else throw new Error('document_reference_unavailable')
  const response = await fetch(`${base()}${endpoint}?${params}`, {
    credentials: 'include',
    cache: 'no-store',
  })
  if (!response.ok) throw new Error('document_reference_unavailable')
  const result = await response.json()
  if (
    result.source_revision !== revision ||
    typeof result.revision !== 'string' ||
    !result.revision ||
    typeof result.text !== 'string' ||
    typeof result.fragment !== 'string' ||
    !result.fragment.startsWith('#ref-')
  )
    throw new Error('document_reference_invalid')
  return result
}

export async function resolveArtifactCitation(
  source: SessionArtifactSource,
  revision: string,
  handle: string
): Promise<CitationResolution> {
  if (source.memberPath) throw new Error('document_reference_unavailable')
  const response = await fetch(
    `${base()}${artifactCitationUrl({
      session_id: source.sessionId,
      artifact_id: source.artifactId,
      revision,
      handle,
    })}`,
    { credentials: 'include' }
  )
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw savedCitationError(body?.detail)
  }
  return response.json()
}
