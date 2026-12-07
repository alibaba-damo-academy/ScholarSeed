import { CITATION_VIEW_STATE_KEY, type CitationFocus } from '../../contracts/citations.ts'
import type { LiteratureDetail } from '../../contracts/literature.ts'
import {
  LITERATURE_EXCERPT_SOURCE_KIND,
  LITERATURE_EXCERPT_VIEW_STATE_KEY,
} from '../../contracts/resources.ts'
import {
  ANNOTATION_VIEW_STATE_KEY,
  type AnnotationFocus,
  type LiteratureDocumentSource,
  type SelectionReveal,
} from '../../contracts/workbench.ts'
import { resourceNameParts } from '../resources/lifecycle.ts'
import {
  DOCUMENT_PANEL_REQUEST_KEY,
  type DocumentPanelRequest,
  type DocumentWorkspace,
} from '../workbench/workspace.ts'

export interface LiteratureAttachmentOptions {
  projectId?: string | null
  authorizedProject?: string
  stillCurrent?: (openedTabId?: string) => boolean
  citation?: Omit<CitationFocus, 'sequence'>
  annotation?: Omit<AnnotationFocus, 'sequence'>
  selection?: SelectionReveal
  openReading?: boolean
  onOpenedTab?: (tabId: string) => void
}

export interface LiteratureComparisonOptions {
  documentPanel: string
  onOpenedTabs: (originalTab: string, revisedTab: string) => void
}

interface WorkspaceScope {
  projectId: string | null
  revision: number
}

interface AttachmentPorts {
  scope: () => WorkspaceScope
  readDetail: (
    id: string,
    projectId?: string
  ) => Promise<
    Pick<LiteratureDetail, 'title' | 'attachments'> &
      Partial<Pick<LiteratureDetail, 'primary_attachment'>>
  >
  workspace: (
    projectId: string | null
  ) => Pick<
    DocumentWorkspace,
    | 'open'
    | 'getSnapshot'
    | 'clearSelectionReveal'
    | 'revealSelection'
    | 'setTabViewState'
    | 'setTabNavigationView'
    | 'showSideBySide'
  >
  dismissMenu: () => void
  notice: (failure: 'metadata_unavailable' | 'attachment_unavailable' | 'open_failed') => void
  navigate: (
    projectId: string | null,
    tabId: string,
    authorized: boolean,
    current: () => boolean
  ) => void
}

const normalizeRevision = (revision: string) => revision.replace(/^sha256:/, '')

function validateRevision(revision: string, options?: LiteratureAttachmentOptions): void {
  const citation = options?.citation?.revision
  const annotation = options?.annotation?.revision
  const selection = options?.selection?.sourceRevision
  if (
    (citation !== undefined && normalizeRevision(citation) !== normalizeRevision(revision)) ||
    (annotation !== undefined && annotation !== revision) ||
    (selection && normalizeRevision(selection) !== normalizeRevision(revision))
  ) {
    throw new Error('source_revision_changed')
  }
}

export function createLiteratureAttachmentActions(ports: AttachmentPorts) {
  let generation = 0

  function begin(explicitProject?: string | null) {
    const initial = ports.scope()
    const projectId = explicitProject === undefined ? initial.projectId : explicitProject
    // A chained navigation can enqueue the destination project before React publishes it.
    const revision = initial.revision + (initial.projectId === projectId ? 0 : 1)
    const request = ++generation
    return {
      projectId,
      current: () => {
        const scope = ports.scope()
        return (
          request === generation && scope.projectId === projectId && scope.revision === revision
        )
      },
    }
  }

  async function open(
    request: ReturnType<typeof begin>,
    id: string,
    attachmentId?: string,
    page?: number,
    options?: LiteratureAttachmentOptions,
    showRetryableFailure = false
  ): Promise<string | undefined> {
    const current = (tabId?: string) =>
      request.current() && (options?.stillCurrent?.(tabId) ?? true)
    ports.dismissMenu()
    let detail: Awaited<ReturnType<AttachmentPorts['readDetail']>>
    try {
      detail = await ports.readDetail(id, options?.authorizedProject)
    } catch {
      if (current()) ports.notice('metadata_unavailable')
      return
    }
    if (!current()) return
    const attachment = attachmentId
      ? detail.attachments.find((candidate) => candidate.id === attachmentId)
      : detail.primary_attachment
    if (!attachment) {
      ports.notice('attachment_unavailable')
      return
    }
    if (options?.authorizedProject && attachment.media_type !== 'application/pdf') return

    const source: LiteratureDocumentSource = {
      kind: 'literature',
      literatureId: id,
      attachmentId: attachment.id,
      recordTarget: attachment.record_target,
      path: attachment.name,
      mediaType: attachment.media_type,
    }
    const workspace = ports.workspace(request.projectId)
    let tabId: string | undefined
    try {
      tabId = await workspace.open(
        source,
        'edit',
        resourceNameParts(attachment.name, 'file').basename,
        undefined,
        undefined,
        {},
        {
          isCurrent: current,
          validateRevision: (revision) => validateRevision(revision, options),
          showRetryableFailure,
        }
      )
      if (!current(tabId)) return
      const snapshot = workspace.getSnapshot()
      const tab = snapshot.tabs[tabId]
      const session = tab && snapshot.sessions[tab.sessionId]
      if (!session) return
      validateRevision(session.revision, options)
      const previousCitation = tab.viewState?.[CITATION_VIEW_STATE_KEY] as CitationFocus | undefined
      const previousAnnotation = tab.viewState?.[ANNOTATION_VIEW_STATE_KEY] as
        AnnotationFocus | undefined
      if (!options?.selection) workspace.clearSelectionReveal(tabId)
      workspace.setTabViewState(tabId, {
        ...workspace.getSnapshot().tabs[tabId]?.viewState,
        ...(options?.openReading ? { openReading: true } : {}),
        ...(page ? { page } : {}),
        ...(options?.annotation
          ? {
              [ANNOTATION_VIEW_STATE_KEY]: {
                ...options.annotation,
                sequence: (previousAnnotation?.sequence ?? 0) + 1,
              },
            }
          : {}),
        ...(options?.citation
          ? {
              [CITATION_VIEW_STATE_KEY]: {
                ...options.citation,
                revision: session.revision,
                sequence: (previousCitation?.sequence ?? 0) + 1,
              },
            }
          : {}),
        [LITERATURE_EXCERPT_VIEW_STATE_KEY]: {
          kind: LITERATURE_EXCERPT_SOURCE_KIND,
          literatureId: id,
          title: detail.title,
        },
      })
      if (options?.selection) workspace.revealSelection(tabId, options.selection)
      if (!current(tabId)) return
      ports.navigate(request.projectId, tabId, Boolean(options?.authorizedProject), request.current)
      if (current(tabId)) options?.onOpenedTab?.(tabId)
      return tabId
    } catch (error) {
      if (!current(tabId)) return
      ports.notice('open_failed')
      console.error('[literature] attachment open failed', {
        attachmentId: attachment.id,
        error,
        literatureId: id,
        projectId: request.projectId,
      })
    }
  }

  return {
    async openLiteratureAttachment(
      id: string,
      attachmentId?: string,
      page?: number,
      options?: LiteratureAttachmentOptions
    ): Promise<boolean> {
      if (options?.stillCurrent && !options.stillCurrent()) return false
      const showRetryableFailure =
        !options?.authorizedProject &&
        !options?.citation &&
        !options?.annotation &&
        !options?.selection &&
        !options?.onOpenedTab
      return Boolean(
        await open(begin(options?.projectId), id, attachmentId, page, options, showRetryableFailure)
      )
    },
    async openLiteratureComparison(
      id: string,
      original: string,
      revised: string,
      options?: LiteratureComparisonOptions
    ): Promise<boolean> {
      const request = begin()
      const left = await open(request, id, original)
      if (!left || !request.current()) return false
      const right = await open(request, id, revised)
      if (!right || !request.current()) return false

      const workspace = ports.workspace(request.projectId)
      if (!(await workspace.showSideBySide(left, right, request.current)) || !request.current())
        return false
      if (options) {
        options.onOpenedTabs(left, right)
        if (!request.current()) return false
        const tab = workspace.getSnapshot().tabs[right]
        if (!tab) return false
        const previous = tab.viewState?.[DOCUMENT_PANEL_REQUEST_KEY] as
          DocumentPanelRequest | undefined
        workspace.setTabViewState(right, {
          ...tab.viewState,
          [DOCUMENT_PANEL_REQUEST_KEY]: {
            id: options.documentPanel,
            sequence: (previous?.sequence ?? 0) + 1,
          },
        })
      }
      return true
    },
  }
}
