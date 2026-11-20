import { flushSync } from 'react-dom'
import {
  toolFailure,
  waitForVisibleResult,
  type WorkbenchExecution,
  type WorkbenchTool,
  type WorkbenchToolContribution,
} from '../../contracts/operationtools.ts'

import { waitForFrames } from '../../frames.ts'
import { navigateWorkbenchPdf } from '../workbench/pdf/operationtools.ts'
import { documentWorkspaces } from '../workbench/workspace.ts'
import type { PdfFilter } from './state.ts'

const LITERATURE_PDF_FILTERS = ['all', 'pdf', 'meta'] as const satisfies readonly PdfFilter[]
const MAX_LITERATURE_QUERY_LENGTH = 512
const MAX_LITERATURE_ID_LENGTH = 256
const LITERATURE_REF_PREFIX = 'literature:'

// Canonical descriptions sent to the model as part of the tool definition.
const LITERATURE_TOOL_DESCRIPTIONS = {
  open_literature: "Open the current project's Literature Center in the workbench.",
  filter_literature:
    'Show filtered Literature Center results for the current workspace. Filter by search text and attachment availability (all, pdf, meta).',
  open_literature_item:
    'Show an exact PDF attachment from literature/list or literature/detail, optionally at a one-based page. Supply the returned literature ref_id and attachment_id.',
  open_global_literature: 'Open the global Literature Center across projects.',
} as const

interface LiteraturePdfTarget {
  literatureId: string
  attachmentId: string
  page: number | undefined
}

export function literatureTools(
  openLiterature: (projectId: string | null) => Promise<boolean>,
  applyFilters: (searchText: string, pdfFilter: PdfFilter) => Promise<number | undefined>,
  openPdf: (
    target: LiteraturePdfTarget,
    execution: WorkbenchExecution
  ) => Promise<string | undefined>
): WorkbenchTool[] {
  return [
    {
      name: 'open_literature',
      description: LITERATURE_TOOL_DESCRIPTIONS.open_literature,
      capability: 'literature',
      scope: 'project',
      page: true,
      defaultDiscovery: true,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async execute(_input, { context }) {
        if (!(await openLiterature(context.projectId))) return toolFailure('tool_unavailable')
        return { status: 'completed', view: 'literature', projectId: context.projectId }
      },
    },
    {
      name: 'filter_literature',
      description: LITERATURE_TOOL_DESCRIPTIONS.filter_literature,
      capability: 'literature',
      scope: 'workspace',
      page: true,
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', maxLength: MAX_LITERATURE_QUERY_LENGTH },
          pdf: { type: 'string', enum: LITERATURE_PDF_FILTERS },
        },
        additionalProperties: false,
      },
      async execute({ query, pdf }, execution) {
        if (!(await openLiterature(execution.context.projectId))) {
          return toolFailure('tool_unavailable')
        }
        const stale = execution.check()
        if (stale) return toolFailure(stale)
        const count = await applyFilters(
          typeof query === 'string' ? query.trim() : '',
          (pdf ?? 'all') as PdfFilter
        )
        if (count === undefined) return toolFailure('outcome_unconfirmed')
        return { status: 'completed', view: 'literature', count }
      },
    },
    {
      name: 'open_literature_item',
      description: LITERATURE_TOOL_DESCRIPTIONS.open_literature_item,
      capability: 'literature',
      scope: 'project',
      page: true,
      inputSchema: {
        type: 'object',
        properties: {
          ref_id: {
            type: 'string',
            pattern: '^literature:.+$',
            minLength: LITERATURE_REF_PREFIX.length + 1,
            maxLength: MAX_LITERATURE_ID_LENGTH,
          },
          attachment_id: { type: 'string', minLength: 1, maxLength: MAX_LITERATURE_ID_LENGTH },
          page: { type: 'integer', minimum: 1 },
        },
        required: ['ref_id', 'attachment_id'],
        additionalProperties: false,
      },
      async execute({ ref_id, attachment_id, page }, execution) {
        const reference = ref_id as string
        if (!reference.startsWith(LITERATURE_REF_PREFIX)) return toolFailure('invalid_arguments')
        const error = await openPdf(
          {
            literatureId: reference.slice(LITERATURE_REF_PREFIX.length),
            attachmentId: attachment_id as string,
            page: page as number | undefined,
          },
          execution
        )
        if (error) return toolFailure(error)
        return {
          status: 'completed',
          view: 'pdf',
          projectId: execution.context.projectId,
          ref_id,
          attachment_id,
          ...(page === undefined ? {} : { page }),
        }
      },
    },
    {
      name: 'open_global_literature',
      description: LITERATURE_TOOL_DESCRIPTIONS.open_global_literature,
      capability: 'literature',
      scope: 'window',
      page: true,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      async execute() {
        if (!(await openLiterature(null))) return toolFailure('tool_unavailable')
        return { status: 'completed', view: 'literature', scope: 'global' }
      },
    },
  ]
}

export const literatureWorkbenchTools: WorkbenchToolContribution = ({
  getSnapshot,
  actions,
  currentContext,
}) =>
  literatureTools(
    async (projectId) => {
      flushSync(() =>
        actions.openWorkbenchView('literature', { preserveProject: Boolean(projectId) })
      )
      const { activeTab, homeSelectedProjectId, mainView, tabs, workbenchLayout } = getSnapshot()
      if (!projectId) {
        return (
          homeSelectedProjectId === null &&
          mainView === 'literature' &&
          tabs.some((tab) => tab.id === activeTab && tab.kind === 'literature')
        )
      }
      return (
        mainView === 'resource' &&
        workbenchLayout.open &&
        tabs.some(
          (tab) =>
            tab.id === activeTab &&
            tab.kind === 'library' &&
            tab.projectId === projectId &&
            tab.libraryCategory === 'literature'
        )
      )
    },
    async (searchText, pdfFilter) => {
      const patch = {
        searchText,
        pdfFilter,
        scope: { kind: 'all' } as const,
        selected: {},
        detailId: null,
      }
      flushSync(() => actions.patchLiterature(patch))
      await actions.reloadLiterature(patch)
      await waitForFrames(1)
      const { literature } = getSnapshot()
      if (
        literature.loadState !== 'ready' ||
        literature.searchText !== searchText ||
        literature.pdfFilter !== pdfFilter ||
        literature.scope.kind !== 'all'
      )
        return undefined
      return literature.items.length
    },
    async ({ literatureId, attachmentId, page }, execution) => {
      const projectId = execution.context.projectId
      if (!projectId) return 'project_required'
      const maximumDocumentRevision = (execution.context.documentRevision ?? 0) + 1
      const stillCurrent = (openedTabId?: string) => {
        if (execution.check()) return false
        const current = currentContext()
        if (openedTabId && current.documentId === openedTabId) {
          return (current.documentRevision ?? 0) <= maximumDocumentRevision
        }
        return (
          current.documentRevision === execution.context.documentRevision &&
          current.documentVersion === execution.context.documentVersion
        )
      }
      if (!stillCurrent()) return 'context_changed'
      const opened = await actions.openLiteratureAttachment(literatureId, attachmentId, undefined, {
        projectId,
        authorizedProject: projectId,
        stillCurrent,
      })
      if (!opened) return stillCurrent() ? 'attachment_unavailable' : 'context_changed'
      const workspace = documentWorkspaces.forProject(projectId)
      const tabId = await waitForVisibleResult(
        () => {
          const { activeTab } = getSnapshot()
          const snapshot = workspace.getSnapshot()
          const tab = snapshot.tabs[activeTab]
          const source = tab && snapshot.sessions[tab.sessionId]?.source
          if (
            source?.kind === 'literature' &&
            source.literatureId === literatureId &&
            source.attachmentId === attachmentId
          )
            return activeTab
        },
        execution,
        () => (currentContext().documentRevision ?? 0) <= maximumDocumentRevision
      )
      if (!tabId) {
        return (currentContext().documentRevision ?? 0) > maximumDocumentRevision
          ? 'context_changed'
          : 'outcome_unconfirmed'
      }
      const target = currentContext()
      return navigateWorkbenchPdf(
        tabId,
        page,
        {
          ...execution,
          check() {
            const failure = execution.check()
            if (failure) return failure
            const current = currentContext()
            if (
              current.documentId !== tabId ||
              current.documentRevision !== target.documentRevision ||
              current.documentVersion !== target.documentVersion
            )
              return 'context_changed'
          },
        },
        () => getSnapshot().activeTab
      )
    }
  )
