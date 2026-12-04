import { flushSync } from 'react-dom'
import { isAttachmentAvailable, type AttachmentFilter, type LiteratureSearchPaper } from '../../contracts/literature.ts'
import {
  toolFailure,
  waitForVisibleResult,
  type WorkbenchTool,
  type WorkbenchToolContribution,
} from '../../contracts/operationtools.ts'

import { navigateWorkbenchPdf } from '../workbench/pdf/operationtools.ts'
import { documentWorkspaces } from '../workbench/workspace.ts'
import { literatureSearchTab } from '../workbench/tabs.ts'
import { exportBibtex, fetchHotPapers, getLiteratureFacets, listLiteratureNotes, LiteratureApiError, MAX_EXPORT_RECORDS, updateLiteratureCollection, updateLiteratureNote } from './api.ts'
import { saveBibtex } from './export.ts'
import type { createLiteratureSearch, fetchArxivFulltext, getLiterature, linkLiteraturesToProject } from './api.ts'
import type { HotPaper } from './hotpapers.ts'
import { catalogue } from './catalog.ts'
import type { PdfFilter } from './state.ts'
import { literatureTasks } from './tasks.ts'
import {
  LITERATURE_REF_PREFIX,
  MAX_LITERATURE_ID_LENGTH,
  MAX_LITERATURE_QUERY_LENGTH,
  literatureTools,
} from './commands.ts'
import { metadataBatch } from './synchronization.ts'

const LITERATURE_ATTACHMENTS: Record<PdfFilter, AttachmentFilter> = {
  all: 'any',
  pdf: 'with_pdf',
  meta: 'without_pdf',
}
const MAX_COLLECTION_NAME_LENGTH = 256
const MAX_NOTE_TITLE_LENGTH = 512
const MAX_NOTE_TEXT_LENGTH = 20_000
const MAX_LITERATURE_SELECTION_LENGTH = 8192

interface HotFeedControl {
  serverCategory: string
  open(paper: HotPaper): boolean
  isOpen(id: string): boolean
}

interface DiscoveryControl {
  hotFeed?: HotFeedControl
  prepareTracking?: () => void
}

const LITERATURE_TOOL_PAGE_SIZE = 20
const HOT_FEED_CACHE_TTL_MS = 60_000
const hotFeedCache = new Map<string, { at: number; papers: HotPaper[] }>()
const discoveryControls = new Map<string, DiscoveryControl>()

export function registerDiscoveryControl(tabId: string, control: DiscoveryControl): () => void {
  discoveryControls.set(tabId, control)
  return () => {
    if (discoveryControls.get(tabId) === control) discoveryControls.delete(tabId)
  }
}

async function loadFullHotFeed(serverCategory: string): Promise<HotPaper[] | undefined> {
  const cached = hotFeedCache.get(serverCategory)
  if (cached && Date.now() - cached.at < HOT_FEED_CACHE_TTL_MS) return cached.papers
  try {
    const list = await fetchHotPapers(serverCategory)
    hotFeedCache.set(serverCategory, { at: Date.now(), papers: list.papers })
    return list.papers
  } catch {
    return undefined
  }
}

interface DiscoveryToolActions {
  submitSearch: typeof createLiteratureSearch
  readResults(searchId: string): Promise<readonly LiteratureSearchPaper[] | undefined>
  saveResult: (searchId: string, paperId: string, projectId: string, stillCurrent: () => boolean) => Promise<string | undefined>
}

export const discoveryWorkbenchTools = ({
  submitSearch,
  readResults,
  saveResult,
}: DiscoveryToolActions): WorkbenchToolContribution => ({ actions, getSnapshot }): WorkbenchTool[] => [
  {
    name: 'open_paper_discovery',
    description: 'Open Paper Discovery. Set preserve_project to keep the selected project for a project-bound search and save workflow.',
    capability: 'discovery',
    scope: 'window',
    page: true,
    inputSchema: {
      type: 'object',
      properties: { preserve_project: { type: 'boolean' } },
      additionalProperties: false,
    },
    async execute({ preserve_project = false }) {
      const projectId = getSnapshot().homeSelectedProjectId
      if (preserve_project && !projectId) return toolFailure('project_required')
      flushSync(() => actions.openWorkbenchView('discovery', { preserveProject: preserve_project === true }))
      if (preserve_project && getSnapshot().homeSelectedProjectId !== projectId) {
        return toolFailure('context_changed')
      }
      const { mainView, activeTab, tabs } = getSnapshot()
      if (mainView !== 'discovery' || !tabs.some(tab => tab.id === activeTab && tab.kind === 'discovery')) {
        return toolFailure('tool_unavailable')
      }
      return { status: 'completed', view: 'discovery' }
    },
  },
  {
    name: 'prepare_paper_topic_tracking',
    description: 'Open the paper-topic tracking setup. The user selects a project and confirms any task creation in the UI.',
    capability: 'discovery',
    scope: 'workspace',
    page: true,
    available: () => {
      const { mainView, activeTab, tabs } = getSnapshot()
      return mainView === 'discovery' && tabs.some(tab => tab.id === activeTab && tab.kind === 'discovery')
    },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute(_input, execution) {
      const tabId = getSnapshot().activeTab
      const prepare = discoveryControls.get(tabId)?.prepareTracking
      if (!prepare) return toolFailure('tool_unavailable')
      const dialog = () => document.querySelector('[data-testid="schedule-creation-dialog"]')
      if (dialog()?.getClientRects().length) return toolFailure('form_already_open')
      flushSync(prepare)
      const visible = await waitForVisibleResult(
        () => Boolean(dialog()?.getClientRects().length) || undefined,
        execution,
        () => getSnapshot().activeTab === tabId && getSnapshot().mainView === 'discovery'
      )
      return visible
        ? { status: 'confirmation_required', view: 'paper_topic_tracking' }
        : toolFailure(execution.check() ?? 'outcome_unconfirmed')
    },
  },
  {
    name: 'list_hot_papers',
    description: 'List IDs, titles and DOIs from the current Paper Discovery hot-topic feed.',
    capability: 'discovery',
    scope: 'workspace',
    page: true,
    available: () => {
      const { mainView, activeTab, tabs } = getSnapshot()
      return mainView === 'discovery' && tabs.some(tab => tab.id === activeTab && tab.kind === 'discovery')
    },
    inputSchema: {
      type: 'object',
      properties: { offset: { type: 'integer', minimum: 0 } },
      additionalProperties: false,
    },
    async execute({ offset = 0 }, execution) {
      const control = discoveryControls.get(getSnapshot().activeTab)?.hotFeed
      if (!control) return toolFailure('tool_unavailable')
      const feed = await loadFullHotFeed(control.serverCategory)
      const stale = execution.check()
      if (stale) return toolFailure(stale)
      if (!feed) return toolFailure('feed_unavailable')
      const start = offset as number
      const papers = feed.slice(start, start + LITERATURE_TOOL_PAGE_SIZE)
        .map(({ id, title, doi }) => ({ id, title, doi }))
      return { status: 'completed', papers, total: feed.length }
    },
  },
  {
    name: 'open_hot_paper',
    description: 'Open the details of a paper from the current hot-topic feed using its exact ID from list_hot_papers.',
    capability: 'discovery',
    scope: 'workspace',
    page: true,
    available: () => {
      const { mainView, activeTab, tabs } = getSnapshot()
      return mainView === 'discovery' && tabs.some(tab => tab.id === activeTab && tab.kind === 'discovery')
    },
    inputSchema: {
      type: 'object',
      properties: { paper_id: { type: 'string', minLength: 1, maxLength: MAX_LITERATURE_ID_LENGTH } },
      required: ['paper_id'],
      additionalProperties: false,
    },
    async execute({ paper_id }, execution) {
      const tabId = getSnapshot().activeTab
      const control = discoveryControls.get(tabId)?.hotFeed
      if (!control) return toolFailure('tool_unavailable')
      const id = paper_id as string
      const feed = await loadFullHotFeed(control.serverCategory)
      const paper = feed?.find(item => item.id === id)
      if (!paper) return toolFailure('paper_unavailable')
      if (!flushSync(() => control.open(paper))) return toolFailure('tool_unavailable')
      const current = () => getSnapshot().mainView === 'discovery' && getSnapshot().activeTab === tabId
      const visible = await waitForVisibleResult(
        () => discoveryControls.get(tabId)?.hotFeed?.isOpen(id) || undefined,
        execution,
        current
      )
      if (!visible) return toolFailure(execution.check() ?? 'outcome_unconfirmed')
      return { status: 'completed', view: 'discovery', paper_id: id, doi: paper.doi }
    },
  },
  {
    name: 'search_papers',
    description: 'Submit a query in Paper Discovery and open its search task. Results may still be loading.',
    capability: 'discovery',
    scope: 'workspace',
    page: true,
    available: () => getSnapshot().mainView === 'discovery',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', minLength: 1, maxLength: MAX_LITERATURE_QUERY_LENGTH } },
      required: ['query'],
      additionalProperties: false,
    },
    async execute({ query }, execution) {
      const text = (query as string).trim()
      if (!text) return toolFailure('invalid_arguments')
      const initialTab = getSnapshot().activeTab
      let task: Awaited<ReturnType<typeof createLiteratureSearch>>
      try {
        task = await submitSearch(text, 'discovery')
      } catch {
        return toolFailure('search_submission_failed')
      }
      const stale = execution.check()
      if (stale || getSnapshot().mainView !== 'discovery' || getSnapshot().activeTab !== initialTab) {
        return { ...toolFailure(stale ?? 'context_changed'), searchId: task.id }
      }
      flushSync(() => actions.openLiteratureSearch(task, { preserveProject: true }))
      const { activeTab, tabs } = getSnapshot()
      const expected = literatureSearchTab(task.id, task.query, null, task.origin)
      if (activeTab !== expected.id || !tabs.some(tab => tab.id === expected.id)) {
        return { ...toolFailure('outcome_unconfirmed'), searchId: task.id }
      }
      return { status: 'completed', view: 'discovery', searchId: task.id, query: task.query }
    },
  },
  {
    name: 'list_paper_search_results',
    description: 'List IDs, titles, DOIs and arXiv identifiers from the active, completed Paper Discovery search.',
    capability: 'discovery',
    scope: 'workspace',
    page: true,
    available: () => {
      const { mainView, activeTab, tabs } = getSnapshot()
      return mainView === 'discovery' && tabs.some(tab => tab.id === activeTab && tab.kind === 'literature_search')
    },
    inputSchema: {
      type: 'object',
      properties: {
        search_id: { type: 'string', minLength: 1, maxLength: MAX_LITERATURE_ID_LENGTH },
        offset: { type: 'integer', minimum: 0 },
      },
      required: ['search_id'],
      additionalProperties: false,
    },
    async execute({ search_id, offset = 0 }, execution) {
      const searchId = search_id as string
      const expected = literatureSearchTab(searchId, '').id
      const stillCurrent = () =>
        !execution.check() && getSnapshot().mainView === 'discovery' && getSnapshot().activeTab === expected
      if (!stillCurrent()) return toolFailure('context_changed')
      try {
        const results = await readResults(searchId)
        if (!stillCurrent()) return toolFailure('context_changed')
        if (!results) return toolFailure('search_results_unavailable')
        const start = offset as number
        const papers = results.slice(start, start + LITERATURE_TOOL_PAGE_SIZE)
          .map(({ paper_id, title, doi, arxiv_id }) => ({ paper_id, title, doi, arxiv_id }))
        return { status: 'completed', search_id: searchId, papers, total: results.length }
      } catch {
        return toolFailure('search_results_unavailable')
      }
    },
  },
  {
    name: 'save_paper_search_result',
    description: 'Save a paper from the active, completed Paper Discovery search to an explicitly requested project.',
    capability: 'discovery',
    scope: 'workspace',
    page: true,
    available: () => {
      const { mainView, activeTab, tabs } = getSnapshot()
      return mainView === 'discovery' && tabs.some(tab => tab.id === activeTab && tab.kind === 'literature_search')
    },
    inputSchema: {
      type: 'object',
      properties: {
        search_id: { type: 'string', minLength: 1, maxLength: MAX_LITERATURE_ID_LENGTH },
        paper_id: { type: 'string', minLength: 1, maxLength: MAX_LITERATURE_ID_LENGTH },
        project_id: { type: 'string', minLength: 1, maxLength: MAX_LITERATURE_ID_LENGTH },
      },
      required: ['search_id', 'paper_id', 'project_id'],
      additionalProperties: false,
    },
    async execute({ search_id, paper_id, project_id }, execution) {
      const searchId = search_id as string
      const expected = literatureSearchTab(searchId, '').id
      const stillCurrent = () =>
        !execution.check() && getSnapshot().mainView === 'discovery' && getSnapshot().activeTab === expected
      if (!stillCurrent()) return toolFailure('context_changed')
      try {
        const id = await saveResult(searchId, paper_id as string, project_id as string, stillCurrent)
        if (!id) return toolFailure(stillCurrent() ? 'paper_unavailable' : 'context_changed')
        return {
          ...(stillCurrent() ? { status: 'completed' } : toolFailure('context_changed')),
          search_id,
          paper_id,
          project_id,
          ref_id: LITERATURE_REF_PREFIX + id,
        }
      } catch {
        return toolFailure('save_outcome_unconfirmed')
      }
    },
  },
]

export const projectLiteratureWorkbenchTools = (
  read: typeof getLiterature,
  link: typeof linkLiteraturesToProject
): WorkbenchToolContribution => ({ getSnapshot }) => [
  {
    name: 'link_literature_to_project',
    description: 'Add an exact paper from the global Literature Center to an explicitly requested project.',
    capability: 'literature',
    scope: 'workspace',
    page: true,
    available: (context) => !context.projectId && getSnapshot().mainView === 'literature',
    inputSchema: {
      type: 'object',
      properties: {
        ref_id: {
          type: 'string',
          pattern: '^literature:.+$',
          maxLength: MAX_LITERATURE_ID_LENGTH,
        },
        project_id: { type: 'string', minLength: 1, maxLength: MAX_LITERATURE_ID_LENGTH },
      },
      required: ['ref_id', 'project_id'],
      additionalProperties: false,
    },
    async execute({ ref_id, project_id }, execution) {
      const id = (ref_id as string).slice(LITERATURE_REF_PREFIX.length)
      const projectId = project_id as string
      try {
        const before = await read(id)
        if (before.id !== id) return toolFailure('literature_unavailable')
        const stale = execution.check()
        if (stale || getSnapshot().mainView !== 'literature') {
          return toolFailure(stale ?? 'context_changed')
        }
        const alreadyLinked = before.projects.some(project => project.id === projectId)
        if (!alreadyLinked) {
          const outcome = await link([id], projectId)
          if (!outcome.succeeded.includes(id) || outcome.failed.length) {
            return toolFailure('link_rejected')
          }
          catalogue.reload()
        }
        const linked = await read(id, projectId)
        if (linked.id !== id || !linked.projects.some(project => project.id === projectId)) {
          return toolFailure('outcome_unconfirmed')
        }
        const changed = execution.check()
        if (changed) return toolFailure(changed)
        return { status: 'completed', ref_id, project_id, already_linked: alreadyLinked }
      } catch {
        return toolFailure('link_outcome_unconfirmed')
      }
    },
  },
]

export const fulltextWorkbenchTools = (
  read: typeof getLiterature,
  fetchFulltext: typeof fetchArxivFulltext
): WorkbenchToolContribution => () => [
  {
    name: 'fetch_literature_fulltext',
    description: 'Retrieve and attach the primary PDF for an exact paper already in the current project.',
    capability: 'literature',
    scope: 'project',
    page: true,
    // Agent downloads use the approval-gated Literature Bridge operation.
    bridge: false,
    inputSchema: {
      type: 'object',
      properties: {
        ref_id: {
          type: 'string',
          pattern: '^literature:.+$',
          maxLength: MAX_LITERATURE_ID_LENGTH,
        },
      },
      required: ['ref_id'],
      additionalProperties: false,
    },
    async execute({ ref_id }, execution) {
      const { projectId } = execution.context
      if (!projectId) return toolFailure('project_required')
      const id = (ref_id as string).slice(LITERATURE_REF_PREFIX.length)
      try {
        const detail = await read(id, projectId)
        const stale = execution.check()
        if (stale) return toolFailure(stale)
        if (detail.id !== id || !detail.projects.some(project => project.id === projectId)) {
          return toolFailure('literature_unavailable')
        }
        const hasPdf = (item: typeof detail) =>
          item.primary_attachment?.media_type === 'application/pdf' &&
          isAttachmentAvailable(item.primary_attachment)
        const alreadyAttached = hasPdf(detail)
        const result = alreadyAttached
          ? detail
          : await literatureTasks.run(id, 'fulltext', () => fetchFulltext(id))
        if (result.id !== id || !hasPdf(result)) return toolFailure('outcome_unconfirmed')
        if (!alreadyAttached) catalogue.reload()
        const changed = execution.check()
        if (changed) return toolFailure(changed)
        return {
          status: 'completed',
          projectId,
          ref_id,
          attachment_id: result.primary_attachment?.id,
          already_attached: alreadyAttached,
        }
      } catch {
        return toolFailure('fulltext_unavailable')
      }
    },
  },
]

export const literatureListWorkbenchTools: WorkbenchToolContribution = ({ getSnapshot }): WorkbenchTool[] => {
  const isActive = (projectId: string | null) => {
    const { activeTab, homeSelectedProjectId, mainView, tabs, workbenchLayout } = getSnapshot()
    const tab = tabs.find(item => item.id === activeTab)
    if (!projectId) {
      return homeSelectedProjectId === null && mainView === 'literature' && tab?.kind === 'literature'
    }
    return mainView === 'resource' && workbenchLayout.open && tab?.kind === 'library' &&
      tab.projectId === projectId && tab.libraryCategory === 'literature'
  }
  const selectionSchema = {
    type: 'object',
    properties: {
      literature_ids: { type: 'string', minLength: 1, maxLength: MAX_LITERATURE_SELECTION_LENGTH },
    },
    required: ['literature_ids'],
    additionalProperties: false,
  } as const satisfies WorkbenchTool['inputSchema']
  const selectedEntries = (input: string, projectId: string | null) => {
    const before = catalogue.getSnapshot()
    if (!isActive(projectId) || before.projectId !== projectId || !catalogue.itemsFresh()) {
      return { error: 'context_changed' } as const
    }
    const ids = input.split(',').map(id => id.trim())
    const unique = new Set(ids)
    if (ids.some(id => !id || id.length > MAX_LITERATURE_ID_LENGTH) || unique.size !== ids.length) {
      return { error: 'invalid_arguments' } as const
    }
    if (ids.length !== before.selected.length || before.selected.some(id => !unique.has(id))) {
      return { error: 'selection_changed' } as const
    }
    const entries = before.items.filter(item => unique.has(item.id))
    if (entries.length !== ids.length) return { error: 'selection_changed' } as const
    return { ids, entries }
  }
  const readCollections = async (projectId: string | null) => {
    const facets = await getLiteratureFacets({ project_id: projectId ?? undefined })
    return facets.collections.filter(collection => (collection.project_id ?? null) === projectId)
  }
  return [{
    name: 'list_literature_collections',
    description: 'List classifications and parent IDs in the active literature scope.',
    capability: 'literature',
    scope: 'workspace',
    page: true,
    available: ({ projectId }) => isActive(projectId),
    inputSchema: {
      type: 'object',
      properties: { offset: { type: 'integer', minimum: 0 } },
      additionalProperties: false,
    },
    async execute({ offset = 0 }, execution) {
      const { projectId } = execution.context
      const tabId = getSnapshot().activeTab
      try {
        const collections = await readCollections(projectId)
        if (execution.check() || !isActive(projectId) || getSnapshot().activeTab !== tabId) {
          return toolFailure('context_changed')
        }
        const start = offset as number
        return {
          status: 'completed',
          projectId,
          total: collections.length,
          collections: collections.slice(start, start + LITERATURE_TOOL_PAGE_SIZE)
            .map(({ id, name, parent_id }) => ({ id, name, parent_id: parent_id ?? null })),
        }
      } catch {
        return toolFailure('collections_unavailable')
      }
    },
  }, {
    name: 'open_literature_collection',
    description: 'Open the exact collection ID returned by list_literature_collections in the current literature scope.',
    capability: 'literature',
    scope: 'workspace',
    page: true,
    available: ({ projectId }) => isActive(projectId),
    inputSchema: {
      type: 'object',
      properties: { collection_id: { type: 'string', minLength: 1, maxLength: MAX_LITERATURE_ID_LENGTH } },
      required: ['collection_id'],
      additionalProperties: false,
    },
    async execute({ collection_id }, execution) {
      const { projectId } = execution.context
      const tabId = getSnapshot().activeTab
      const current = () => isActive(projectId) && getSnapshot().activeTab === tabId &&
        catalogue.getSnapshot().projectId === projectId
      try {
        const collections = await readCollections(projectId)
        if (execution.check() || !current()) return toolFailure('context_changed')
        if (!collections.some(collection => collection.id === collection_id)) {
          return toolFailure('collection_unavailable')
        }
        flushSync(() => {
          catalogue.navigate({
            project_id: projectId ?? undefined,
            collection_id: [collection_id as string],
            q: undefined,
            without_collection: undefined,
            without_project: undefined,
            is_unread: undefined,
            recent: undefined,
            attachment: 'any',
            tag_id: undefined,
          })
          catalogue.reload()
        })
        const requested = catalogue.getSnapshot().query
        const count = await waitForVisibleResult(
          () => catalogue.itemsFresh() ? catalogue.getSnapshot().items.length : undefined,
          execution,
          () => current() && catalogue.getSnapshot().query === requested
        )
        return count === undefined
          ? toolFailure(execution.check() ?? 'outcome_unconfirmed')
          : { status: 'completed', view: 'literature', projectId, collection_id, count }
      } catch {
        return toolFailure('collection_unavailable')
      }
    },
  }, {
    name: 'update_literature_collection',
    description: 'Rename or move an exact collection within the current literature scope. Pass a name, a parent ID, or both. An empty parent ID moves it to the root.',
    capability: 'literature',
    scope: 'workspace',
    page: true,
    available: ({ projectId }) => isActive(projectId),
    inputSchema: {
      type: 'object',
      properties: {
        collection_id: { type: 'string', minLength: 1, maxLength: MAX_LITERATURE_ID_LENGTH },
        name: { type: 'string', minLength: 1, maxLength: MAX_COLLECTION_NAME_LENGTH },
        parent_id: { type: 'string', maxLength: MAX_LITERATURE_ID_LENGTH },
      },
      required: ['collection_id'],
      additionalProperties: false,
    },
    async execute({ collection_id, name, parent_id }, execution) {
      const { projectId } = execution.context
      const tabId = getSnapshot().activeTab
      const current = () => !execution.check() && isActive(projectId) &&
        getSnapshot().activeTab === tabId && catalogue.getSnapshot().projectId === projectId
      const id = collection_id as string
      const nextName = typeof name === 'string' ? name.trim() : undefined
      const parentId = typeof parent_id === 'string' ? parent_id || null : undefined
      if (nextName === '' || (nextName === undefined && parentId === undefined)) {
        return toolFailure('invalid_arguments')
      }
      try {
        const collections = await readCollections(projectId)
        if (!current()) return toolFailure('context_changed')
        const byId = new Map(collections.map(collection => [collection.id, collection]))
        if (!byId.has(id) || (parentId && !byId.has(parentId))) {
          return toolFailure('collection_unavailable')
        }
        const visited = new Set([id])
        for (let ancestor = parentId; ancestor; ancestor = byId.get(ancestor)?.parent_id) {
          if (visited.has(ancestor)) return toolFailure('invalid_destination')
          visited.add(ancestor)
        }
        const result = await updateLiteratureCollection(id, {
          ...(nextName === undefined ? {} : { name: nextName }),
          ...(parentId === undefined ? {} : { parent_id: parentId }),
        }, projectId ?? undefined)
        if (current()) catalogue.reload()
        if (result.id !== id || (result.project_id ?? null) !== projectId ||
          (nextName !== undefined && result.name !== nextName) ||
          (parentId !== undefined && (result.parent_id ?? null) !== parentId)) {
          return toolFailure('outcome_unconfirmed')
        }
        return {
          status: 'completed', projectId, collection_id: id, name: result.name,
          parent_id: result.parent_id ?? null,
        }
      } catch {
        return toolFailure('collection_update_failed')
      }
    },
  }, {
    name: 'open_literature_details',
    description: 'Open the details drawer for an exact literature reference in the current list.',
    capability: 'literature',
    scope: 'workspace',
    page: true,
    available: ({ projectId }) => isActive(projectId),
    inputSchema: {
      type: 'object',
      properties: {
        ref_id: { type: 'string', pattern: '^literature:.+$', maxLength: MAX_LITERATURE_ID_LENGTH },
      },
      required: ['ref_id'],
      additionalProperties: false,
    },
    async execute({ ref_id }, execution) {
      const { projectId } = execution.context
      const tabId = getSnapshot().activeTab
      const id = (ref_id as string).slice(LITERATURE_REF_PREFIX.length)
      const active = () => isActive(projectId) && getSnapshot().activeTab === tabId &&
        catalogue.getSnapshot().projectId === projectId
      if (!active()) return toolFailure('context_changed')
      if (!catalogue.itemsFresh() || !catalogue.getSnapshot().items.some(item => item.id === id)) {
        return toolFailure('literature_unavailable')
      }
      flushSync(() => catalogue.focus(id))
      const visible = await waitForVisibleResult(
        () => {
          const drawer = document.querySelector(`[data-literature-detail-id="${CSS.escape(id)}"]`)
          return drawer?.getClientRects().length ? true : undefined
        },
        execution,
        () => active() && catalogue.getSnapshot().focusedId === id
      )
      return visible
        ? { status: 'completed', view: 'literature_details', projectId, ref_id }
        : toolFailure(execution.check() ?? 'outcome_unconfirmed')
    },
  }, {
    name: 'list_literature_notes',
    description: 'List note IDs, titles and source availability for an exact literature reference in the active list.',
    capability: 'literature',
    scope: 'workspace',
    page: true,
    available: ({ projectId }) => isActive(projectId),
    inputSchema: {
      type: 'object',
      properties: {
        ref_id: { type: 'string', pattern: '^literature:.+$', maxLength: MAX_LITERATURE_ID_LENGTH },
        offset: { type: 'integer', minimum: 0 },
      },
      required: ['ref_id'],
      additionalProperties: false,
    },
    async execute({ ref_id, offset = 0 }, execution) {
      const { projectId } = execution.context
      const tabId = getSnapshot().activeTab
      const initial = catalogue.getSnapshot()
      const id = (ref_id as string).slice(LITERATURE_REF_PREFIX.length)
      const active = () => {
        const current = catalogue.getSnapshot()
        return !execution.check() && isActive(projectId) && getSnapshot().activeTab === tabId &&
          current.projectId === projectId && current.query === initial.query
      }
      if (!active()) return toolFailure('context_changed')
      if (!catalogue.itemsFresh() || !initial.items.some(item => item.id === id)) {
        return toolFailure('literature_unavailable')
      }
      try {
        const notes = await listLiteratureNotes(id)
        if (!active()) return toolFailure('context_changed')
        if (!catalogue.getSnapshot().items.some(item => item.id === id)) {
          return toolFailure('literature_unavailable')
        }
        const start = offset as number
        return {
          status: 'completed',
          projectId,
          ref_id,
          total: notes.length,
          notes: notes.slice(start, start + LITERATURE_TOOL_PAGE_SIZE)
            .map(({ id, title, version, provenance }) => ({ id, title, version, has_source: Boolean(provenance) })),
        }
      } catch {
        return toolFailure('notes_unavailable')
      }
    },
  }, {
    name: 'prepare_literature_note',
    description: 'Open a new note editor on an exact literature reference in the active list. The user writes the note in the existing editor.',
    capability: 'literature',
    scope: 'workspace',
    page: true,
    available: ({ projectId }) => isActive(projectId),
    inputSchema: {
      type: 'object',
      properties: {
        ref_id: { type: 'string', pattern: '^literature:.+$', maxLength: MAX_LITERATURE_ID_LENGTH },
      },
      required: ['ref_id'],
      additionalProperties: false,
    },
    async execute({ ref_id }, execution) {
      const { projectId } = execution.context
      const tabId = getSnapshot().activeTab
      const id = (ref_id as string).slice(LITERATURE_REF_PREFIX.length)
      const before = catalogue.getSnapshot()
      const active = () => isActive(projectId) && getSnapshot().activeTab === tabId &&
        catalogue.getSnapshot().projectId === projectId
      if (!active() || execution.check()) return toolFailure('context_changed')
      if (!catalogue.itemsFresh() || !before.items.some(item => item.id === id)) {
        return toolFailure('literature_unavailable')
      }
      const editor = (itemId: string) => catalogue.noteEditorSnapshot(itemId, projectId ?? '')
      const openEditors = [id, before.focusedId].flatMap(itemId => itemId ? [editor(itemId)] : [])
      if (before.detailRequest?.action === 'note' ||
        openEditors.some(session => session?.isNew || session?.status === 'dirty' || session?.status === 'saving')) {
        return toolFailure('note_edit_in_progress')
      }
      flushSync(() => catalogue.focus(id, 'note'))
      const visible = await waitForVisibleResult(
        () => {
          const drawer = document.querySelector(`[data-literature-detail-id="${CSS.escape(id)}"]`)
          return editor(id)?.isNew && drawer?.getClientRects().length ? true : undefined
        },
        execution,
        () => active() && catalogue.getSnapshot().focusedId === id
      )
      return visible
        ? { status: 'confirmation_required', view: 'literature_note_editor', projectId, ref_id }
        : toolFailure(execution.check() ?? 'outcome_unconfirmed')
    },
  }, {
    name: 'update_literature_note',
    description: 'Update an exact note on the current list using its version from list_literature_notes. Supply the requested title and Markdown text.',
    capability: 'literature',
    scope: 'workspace',
    page: true,
    available: ({ projectId }) => isActive(projectId),
    inputSchema: {
      type: 'object',
      properties: {
        ref_id: { type: 'string', pattern: '^literature:.+$', maxLength: MAX_LITERATURE_ID_LENGTH },
        note_id: { type: 'string', minLength: 1, maxLength: MAX_LITERATURE_ID_LENGTH },
        expected_version: { type: 'integer', minimum: 1 },
        title: { type: 'string', maxLength: MAX_NOTE_TITLE_LENGTH },
        text: { type: 'string', maxLength: MAX_NOTE_TEXT_LENGTH },
      },
      required: ['ref_id', 'note_id', 'expected_version', 'title', 'text'],
      additionalProperties: false,
    },
    async execute({ ref_id, note_id, expected_version, title, text }, execution) {
      const { projectId } = execution.context
      const id = (ref_id as string).slice(LITERATURE_REF_PREFIX.length)
      const version = expected_version as number
      const before = catalogue.getSnapshot()
      if (!isActive(projectId) || before.projectId !== projectId || execution.check()) {
        return toolFailure('context_changed')
      }
      if (!catalogue.itemsFresh() || !before.items.some(item => item.id === id)) {
        return toolFailure('literature_unavailable')
      }
      const editing = catalogue.noteEditorSnapshot(id, projectId ?? '')
      if (editing?.status === 'dirty' || editing?.status === 'saving') {
        return toolFailure('note_edit_in_progress')
      }
      try {
        const result = await updateLiteratureNote(
          id,
          note_id as string,
          { title: title as string, text: text as string, version },
          projectId ?? ''
        )
        if (isActive(projectId) && catalogue.getSnapshot().projectId === projectId) catalogue.reload()
        if (result.id !== note_id || result.version <= version || result.title !== title || result.text !== text) {
          return toolFailure('outcome_unconfirmed')
        }
        return { status: 'completed', projectId, ref_id, note_id, version: result.version }
      } catch (error) {
        return toolFailure(
          error instanceof LiteratureApiError && error.failure.status === 409
            ? 'revision_conflict'
            : 'note_update_failed'
        )
      }
    },
  }, {
    name: 'prepare_literature_identifier_import',
    description: 'Open the arXiv ID or DOI import form in the active literature list. The user enters the identifier and confirms import.',
    capability: 'literature',
    scope: 'workspace',
    page: true,
    available: ({ projectId }) => isActive(projectId),
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute(_input, execution) {
      const { projectId } = execution.context
      const tabId = getSnapshot().activeTab
      const current = () => isActive(projectId) && getSnapshot().activeTab === tabId &&
        catalogue.getSnapshot().projectId === projectId
      if (!current()) return toolFailure('context_changed')
      const dialog = () => document.querySelector('[data-testid="identifier-import"]')
      if (dialog()?.getClientRects().length) return toolFailure('form_already_open')
      flushSync(() => catalogue.requestImport('identifier'))
      const visible = await waitForVisibleResult(
        () => Boolean(dialog()?.getClientRects().length) || undefined,
        execution,
        current
      )
      return visible
        ? { status: 'confirmation_required', view: 'literature_identifier_import', projectId }
        : toolFailure(execution.check() ?? 'outcome_unconfirmed')
    },
  }, {
    name: 'synchronize_selected_literature_metadata',
    description: 'Start metadata synchronization for the current selection only. Provide its exact comma-separated literature IDs as confirmation.',
    capability: 'literature',
    scope: 'workspace',
    page: true,
    available: ({ projectId }) => isActive(projectId),
    inputSchema: selectionSchema,
    async execute({ literature_ids }, execution) {
      const { projectId } = execution.context
      const selected = selectedEntries(literature_ids as string, projectId)
      if (selected.error) return toolFailure(selected.error)
      const { ids, entries } = selected
      if (metadataBatch.getSnapshot().running) return toolFailure('metadata_sync_in_progress')
      void metadataBatch.start(entries, projectId ?? undefined)
      return { status: 'started', view: 'literature_metadata_sync', projectId, literature_ids: ids }
    },
  }, {
    name: 'export_selected_literature_bibtex',
    description: 'Export the exact current selection to BibTeX. Supply its comma-separated literature IDs. The user chooses the destination in the native save dialog.',
    capability: 'literature',
    scope: 'workspace',
    page: true,
    available: ({ projectId }) => isActive(projectId),
    inputSchema: selectionSchema,
    async execute({ literature_ids }, execution) {
      const { projectId } = execution.context
      const selected = selectedEntries(literature_ids as string, projectId)
      if (selected.error) return toolFailure(selected.error)
      const { ids } = selected
      if (ids.length > MAX_EXPORT_RECORDS) return toolFailure('selection_limit_exceeded')
      const result = await exportBibtex(ids, projectId)
      if (!result.ok || typeof result.bibtex !== 'string') return toolFailure('export_failed')
      if (result.count !== ids.length) return toolFailure('export_outcome_unconfirmed')
      const stale = execution.check()
      if (stale) return toolFailure(stale)
      const current = selectedEntries(literature_ids as string, projectId)
      if (current.error) return toolFailure(current.error)
      const saved = await saveBibtex(result.bibtex, window.scholarseed)
      if (saved.kind === 'canceled') return { status: 'canceled', view: 'literature_export' }
      if (saved.kind === 'failed') return toolFailure('save_failed')
      return { status: 'completed', view: 'literature_export', projectId, count: result.count }
    },
  }]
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
    async (searchText, pdfFilter, execution) => {
      if (catalogue.getSnapshot().projectId !== execution.context.projectId) return undefined
      flushSync(() => {
        catalogue.navigate({
          q: searchText || undefined,
          attachment: LITERATURE_ATTACHMENTS[pdfFilter],
          collection_id: undefined,
          without_collection: undefined,
          recent: undefined,
          tag_id: undefined,
          without_project: undefined,
        })
        catalogue.reload()
      })
      const requested = catalogue.getSnapshot().query
      return waitForVisibleResult(
        () => catalogue.itemsFresh() ? catalogue.getSnapshot().items.length : undefined,
        execution,
        () => catalogue.getSnapshot().query === requested
      )
    },
    async ({ literatureId, attachmentId, page }, execution) => {
      const projectId = execution.context.projectId
      if (!projectId) return 'project_required'
      const initialDocument = currentContext()
      const maximumDocumentRevision = (initialDocument.documentRevision ?? 0) + 1
      const stillCurrent = (openedTabId?: string) => {
        if (execution.check()) return false
        const current = currentContext()
        if (openedTabId && current.documentId === openedTabId) {
          return (current.documentRevision ?? 0) <= maximumDocumentRevision
        }
        return (
          current.documentId === initialDocument.documentId &&
          current.documentRevision === initialDocument.documentRevision &&
          current.documentVersion === initialDocument.documentVersion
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
