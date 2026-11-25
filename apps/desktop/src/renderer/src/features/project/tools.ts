import { flushSync } from 'react-dom'
import { listProjects as listActiveProjects, listSessionCatalog, sessionCatalogPages, setSessionArchived, setSessionPinned } from '../../api'
import { toolFailure, waitForVisibleResult, type WorkbenchTool, type WorkbenchToolContribution, type WorkbenchToolEnvironment, type WorkbenchExecution } from '../../contracts/operationtools.ts'
import { selectedProject } from '../../store'
import { findSessionNode, serveSessionNode } from '../../tree'
import { fetchResourceTree, fetchResourceVersions, fetchVersionCapability } from '../resources/api'
import { materializeResourcePath } from '../resources/lifecycle'
import { findResourceNode } from '../resources/state'
import { projectLibraryNavigation, versionDiffTab } from '../workbench/tabs.ts'
import { documentWorkspaces } from '../workbench/workspace'
import { listProjects, setProjectArchived } from './api.ts'

const MAX_PROJECT_ID_LENGTH = 256
const ARCHIVED_PROJECT_PAGE_SIZE = 20
const PROJECT_TASK_PAGE_SIZE = 20
const PROJECT_RESOURCE_PATH_LIMIT = 2048
const PROJECT_TASK_INPUT = { type: 'string', minLength: 1, maxLength: 256 } as const
const pendingProjectRestores = new Set<string>()
const PROJECT_FILE_CATEGORIES = ['materials', 'literature', 'outputs'] as const
type ProjectFileCategory = (typeof PROJECT_FILE_CATEGORIES)[number]

async function restoreArchivedProjects(
  ids: readonly string[],
  { getSnapshot, set }: Pick<WorkbenchToolEnvironment, 'getSnapshot' | 'set'>,
  execution: WorkbenchExecution
) {
  const instance = getSnapshot().serviceInstanceId
  if (!instance) return toolFailure('tool_unavailable')
  if (ids.some((id) => pendingProjectRestores.has(id))) return toolFailure('project_restore_pending')
  const contextChanged = () => execution.check() || getSnapshot().serviceInstanceId !== instance
  for (const id of ids) pendingProjectRestores.add(id)
  try {
    const listing = await listProjects(true)
    if (contextChanged()) return toolFailure('context_changed')
    if (!listing) return toolFailure('archived_projects_unavailable')
    const archived = new Set(listing.projects.filter((project) => project.archived_at != null)
      .map((project) => project.id))
    const missing = ids.filter((id) => !archived.has(id))
    if (missing.length) {
      return ids.length === 1
        ? toolFailure('archived_project_not_found')
        : { ...toolFailure('archived_project_not_found'), missing }
    }
    const restoredIds: string[] = []
    const failedIds: string[] = []
    for (const id of ids) {
      const result = await setProjectArchived(id, false)
      if (result.ok) restoredIds.push(id)
      else failedIds.push(id)
      if (contextChanged()) return { ...toolFailure('context_changed'), restoredIds, failedIds }
    }
    if (ids.length === 1 && failedIds.length) return toolFailure('project_restore_failed')
    const active = await listActiveProjects()
    if (contextChanged()) return toolFailure('context_changed')
    const activeIds = new Set(active?.projects.filter((project) => project.archived_at == null)
      .map((project) => project.id))
    if (!active || restoredIds.some((id) => !activeIds.has(id))) {
      return { ...toolFailure('outcome_unconfirmed'), restoredIds, failedIds }
    }
    flushSync(() => set({
      projects: active.projects,
      defaultWorkspacePath: active.default || getSnapshot().defaultWorkspacePath,
    }))
    if (ids.length === 1) return { status: 'completed', projectId: ids[0] }
    return failedIds.length
      ? { ...toolFailure('project_restore_failed'), restoredIds, failedIds }
      : { status: 'completed', restoredIds }
  } finally {
    for (const id of ids) pendingProjectRestores.delete(id)
  }
}

export const projectWorkbenchTools: WorkbenchToolContribution = ({
  actions,
  getSnapshot,
  set,
}): WorkbenchTool[] => [
  {
    name: 'find_project_tasks',
    description: 'Find tasks in the current project by title or message. Searches active tasks unless archived is requested.',
    capability: 'project',
    scope: 'project',
    page: true,
    inputSchema: {
      type: 'object',
      properties: { query: PROJECT_TASK_INPUT, archived: { type: 'boolean' } },
      required: ['query'],
      additionalProperties: false,
    },
    async execute({ query, archived = false }, execution) {
      const project = selectedProject(getSnapshot())
      if (!project?.path) return toolFailure('project_required')
      const term = String(query).trim()
      if (!term) return toolFailure('invalid_arguments')
      const catalog = await listSessionCatalog({
        scope: 'project', projectPath: project.path, query: term, limit: PROJECT_TASK_PAGE_SIZE,
        archived: archived === true,
      })
      if (execution.check() || selectedProject(getSnapshot())?.id !== project.id) {
        return toolFailure('context_changed')
      }
      if (!catalog) return toolFailure('project_tasks_unavailable')
      return {
        status: 'completed',
        projectId: project.id,
        tasks: catalog.sessions.filter((row) => (row.archived === true) === archived).map((row) => ({
          id: row.session_id,
          title: row.title,
          pinned: row.pinned === true,
        })),
        hasMore: Boolean(catalog.next_cursor),
      }
    },
  },
  {
    name: 'set_project_task_pinned',
    description: 'Pin or unpin a non-archived task in the current project using its observed pin state.',
    capability: 'project',
    scope: 'project',
    page: true,
    inputSchema: {
      type: 'object',
      properties: {
        task_id: PROJECT_TASK_INPUT,
        pinned: { type: 'boolean' },
        expected_pinned: { type: 'boolean' },
      },
      required: ['task_id', 'pinned', 'expected_pinned'],
      additionalProperties: false,
    },
    async execute({ task_id, pinned, expected_pinned }, execution) {
      const project = selectedProject(getSnapshot())
      if (!project?.path) return toolFailure('project_required')
      const taskId = String(task_id)
      const unchanged = () => !execution.check() && selectedProject(getSnapshot())?.id === project.id
      try {
        const pages = sessionCatalogPages(
          { scope: 'project', projectPath: project.path, archived: false, limit: PROJECT_TASK_PAGE_SIZE },
          unchanged,
          { synchronizeRoots: false }
        )
        for await (const { rows } of pages) {
          const row = rows.get(taskId)
          if (!row || row.archived) continue
          if (!unchanged()) return toolFailure('context_changed')
          if ((row.pinned === true) !== expected_pinned) return toolFailure('pin_state_changed')
          const result = await setSessionPinned(taskId, pinned === true)
          if (!result.ok || result.pinned !== pinned) return toolFailure('task_pin_not_confirmed')
          window.dispatchEvent(new Event('scholarseed:refresh-session-list'))
          return { status: 'completed', projectId: project.id, taskId, pinned: result.pinned }
        }
      } catch (error) {
        console.warn('Unable to read project tasks before changing pin state', error)
        return toolFailure('project_tasks_unavailable')
      }
      return toolFailure(unchanged() ? 'project_task_not_found' : 'context_changed')
    },
  },
  {
    name: 'prepare_project_task_archive',
    description: 'Open the native archive confirmation for a non-archived task in the current project. The user confirms whether to archive or stop a running task.',
    capability: 'project',
    scope: 'project',
    page: true,
    inputSchema: {
      type: 'object',
      properties: { task_id: PROJECT_TASK_INPUT },
      required: ['task_id'],
      additionalProperties: false,
    },
    async execute({ task_id }, execution) {
      const project = selectedProject(getSnapshot())
      if (!project?.path) return toolFailure('project_required')
      if (getSnapshot().sessionArchive) return toolFailure('archive_confirmation_open')
      const taskId = String(task_id)
      const unchanged = () => !execution.check() && selectedProject(getSnapshot())?.id === project.id
      try {
        const pages = sessionCatalogPages(
          { scope: 'project', projectPath: project.path, archived: false, limit: PROJECT_TASK_PAGE_SIZE },
          unchanged,
          { synchronizeRoots: false }
        )
        for await (const { rows } of pages) {
          const row = rows.get(taskId)
          if (!row || row.archived) continue
          if (!unchanged()) return toolFailure('context_changed')
          const current = getSnapshot()
          if (current.sessionArchive) return toolFailure('archive_confirmation_open')
          const liveTitle = findSessionNode(current.sessions, taskId)?.title
          flushSync(() => set({ sessionArchive: { sessionId: taskId, title: liveTitle || row.title || taskId } }))
          return getSnapshot().sessionArchive?.sessionId === taskId
            ? { status: 'completed', view: 'task_archive_confirmation', projectId: project.id, taskId }
            : toolFailure('outcome_unconfirmed')
        }
      } catch (error) {
        console.warn('Unable to read project tasks before opening archive confirmation', error)
        return toolFailure('project_tasks_unavailable')
      }
      return toolFailure(unchanged() ? 'project_task_not_found' : 'context_changed')
    },
  },
  {
    name: 'restore_project_task',
    description: 'Restore an archived task by ID in the current project. Find its ID with find_project_tasks using archived=true.',
    capability: 'project',
    scope: 'project',
    page: true,
    inputSchema: {
      type: 'object',
      properties: { task_id: PROJECT_TASK_INPUT },
      required: ['task_id'],
      additionalProperties: false,
    },
    async execute({ task_id }, execution) {
      const project = selectedProject(getSnapshot())
      if (!project?.path) return toolFailure('project_required')
      const taskId = String(task_id)
      const unchanged = () => !execution.check() && selectedProject(getSnapshot())?.id === project.id
      try {
        const pages = sessionCatalogPages(
          { scope: 'project', projectPath: project.path, archived: true, limit: PROJECT_TASK_PAGE_SIZE },
          unchanged,
          { synchronizeRoots: false }
        )
        for await (const { rows } of pages) {
          if (!rows.get(taskId)?.archived) continue
          if (!unchanged()) return toolFailure('context_changed')
          const result = await setSessionArchived(taskId, false)
          if (!result.ok) return toolFailure('task_restore_not_confirmed')
          set({ sessionCatalogRevision: getSnapshot().sessionCatalogRevision + 1 })
          window.dispatchEvent(new Event('scholarseed:refresh-session-list'))
          return { status: 'completed', projectId: project.id, taskId }
        }
      } catch (error) {
        console.warn('Unable to read archived project tasks before restoring', error)
        return toolFailure('project_tasks_unavailable')
      }
      return toolFailure(unchanged() ? 'archived_task_not_found' : 'context_changed')
    },
  },
  {
    name: 'open_project_task',
    description: 'Open a non-archived task by ID within the current project and wait for conversation history.',
    capability: 'project',
    scope: 'project',
    page: true,
    inputSchema: {
      type: 'object',
      properties: { task_id: PROJECT_TASK_INPUT },
      required: ['task_id'],
      additionalProperties: false,
    },
    async execute({ task_id }, execution) {
      const initial = getSnapshot()
      const project = selectedProject(initial)
      if (!project?.path) return toolFailure('project_required')
      const unchanged = () =>
        !execution.check() &&
        getSnapshot().activeSession === initial.activeSession &&
        getSnapshot().draftGeneration === initial.draftGeneration
      try {
        const pages = sessionCatalogPages(
          { scope: 'project', projectPath: project.path, archived: false, limit: PROJECT_TASK_PAGE_SIZE },
          unchanged,
          { synchronizeRoots: false }
        )
        for await (const { rows } of pages) {
          const row = rows.get(String(task_id))
          if (!row || row.archived) continue
          if (!unchanged()) return toolFailure('context_changed')
          const current = getSnapshot()
          flushSync(() => actions.openSession(
            serveSessionNode(row, current.sessionActivitySeen, current.activeSession),
            undefined,
            'task'
          ))
          const opened = () => getSnapshot().activeSession === row.session_id
          const restored = await waitForVisibleResult(() => {
            const thread = getSnapshot().threads[row.session_id]
            if (thread?.resumeState === 'ready') return true
          }, execution, opened)
          return restored
            ? { status: 'completed', projectId: project.id, taskId: row.session_id, view: 'task' }
            : toolFailure(execution.check() ?? 'outcome_unconfirmed')
        }
      } catch (error) {
        console.warn('Unable to open project task', error)
        return toolFailure('project_tasks_unavailable')
      }
      return toolFailure(unchanged() ? 'project_task_not_found' : 'context_changed')
    },
  },
  {
    name: 'open_project_center',
    description: 'Open the Project Center overview with the visible project list.',
    capability: 'project',
    scope: 'window',
    page: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute() {
      flushSync(() => actions.openProjectCenter({ overview: true }))
      const { mainView, homeSelectedProjectId } = getSnapshot()
      return mainView === 'home' && !homeSelectedProjectId
        ? { status: 'completed', view: 'home' }
        : toolFailure('outcome_unconfirmed')
    },
  },
  {
    name: 'list_archived_projects',
    description: 'List archived project names and IDs without returning local folder paths.',
    capability: 'project',
    scope: 'window',
    page: true,
    inputSchema: {
      type: 'object',
      properties: { offset: { type: 'integer', minimum: 0 } },
      additionalProperties: false,
    },
    async execute({ offset = 0 }, execution) {
      const instance = getSnapshot().serviceInstanceId
      if (!instance) return toolFailure('tool_unavailable')
      const listing = await listProjects(true)
      if (execution.check() || getSnapshot().serviceInstanceId !== instance) {
        return toolFailure('context_changed')
      }
      if (!listing) return toolFailure('archived_projects_unavailable')
      const archived = listing.projects.filter((project) => project.archived_at != null)
      const start = offset as number
      return {
        status: 'completed',
        total: archived.length,
        projects: archived.slice(start, start + ARCHIVED_PROJECT_PAGE_SIZE)
          .map(({ id, name }) => ({ id, name })),
      }
    },
  },
  {
    name: 'restore_archived_project',
    description: 'Restore one explicitly requested archived project by its exact project ID.',
    capability: 'project',
    scope: 'window',
    page: true,
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'string', minLength: 1, maxLength: MAX_PROJECT_ID_LENGTH } },
      required: ['project_id'],
      additionalProperties: false,
    },
    async execute({ project_id }, execution) {
      return restoreArchivedProjects([project_id as string], { getSnapshot, set }, execution)
    },
  },
  {
    name: 'restore_archived_projects',
    description: 'Restore an explicitly requested batch of archived projects by exact project IDs.',
    capability: 'project',
    scope: 'window',
    page: true,
    inputSchema: {
      type: 'object',
      properties: {
        project_ids: {
          type: 'array',
          items: { type: 'string', minLength: 1, maxLength: MAX_PROJECT_ID_LENGTH },
          minItems: 2,
          maxItems: ARCHIVED_PROJECT_PAGE_SIZE,
          uniqueItems: true,
        },
      },
      required: ['project_ids'],
      additionalProperties: false,
    },
    async execute({ project_ids }, execution) {
      return restoreArchivedProjects(project_ids as string[], { getSnapshot, set }, execution)
    },
  },
  {
    name: 'prepare_project_creation',
    description: 'Open the normal new-project form so the user can review the name and location before creating it.',
    capability: 'project',
    scope: 'window',
    page: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async execute() {
      if (getSnapshot().projectForm) return toolFailure('project_form_already_open')
      flushSync(() => set({ projectForm: { mode: 'create' } }))
      return getSnapshot().projectForm?.mode === 'create'
        ? { status: 'confirmation_required', view: 'project_creation' }
        : toolFailure('outcome_unconfirmed')
    },
  },
  {
    name: 'open_project',
    description: 'Open an existing project by its exact ID from the Project Center.',
    capability: 'project',
    scope: 'window',
    page: true,
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'string', minLength: 1, maxLength: MAX_PROJECT_ID_LENGTH } },
      required: ['project_id'],
      additionalProperties: false,
    },
    async execute({ project_id }) {
      const projectId = project_id as string
      if (!getSnapshot().projects.some(project => project.id === projectId)) {
        return toolFailure('project_unavailable')
      }
      flushSync(() => {
        actions.selectProject(projectId)
        actions.openWorkbenchView('resource')
      })
      const { mainView, homeSelectedProjectId } = getSnapshot()
      return mainView === 'resource' && homeSelectedProjectId === projectId
        ? { status: 'completed', view: 'resource', projectId }
        : toolFailure('outcome_unconfirmed')
    },
  },
  {
    name: 'compare_project_resource_version',
    description: 'Compare one saved historical version with the latest saved version of the active project resource.',
    capability: 'project',
    scope: 'project',
    page: true,
    inputSchema: {
      type: 'object',
      properties: { sequence: { type: 'integer', minimum: 1 } },
      required: ['sequence'],
      additionalProperties: false,
    },
    async execute({ sequence }, execution) {
      const projectId = execution.context.projectId
      if (!projectId) return toolFailure('project_required')
      const initialTab = getSnapshot().activeTab
      const workspace = documentWorkspaces.forProject(projectId)
      const documents = workspace.getSnapshot()
      const tab = documents.tabs[initialTab]
      const session = tab && documents.sessions[tab.sessionId]
      if (session?.source.kind !== 'project' || session.source.project !== projectId) {
        return toolFailure('project_resource_required')
      }
      const path = session.source.path
      const unchanged = () => !execution.check() && getSnapshot().activeTab === initialTab
      const capability = await fetchVersionCapability(projectId, path)
      if (!unchanged()) return toolFailure('context_changed')
      if (!capability?.file_id || !capability.version_id || !capability.can_diff) {
        return toolFailure('version_comparison_unavailable')
      }
      let cursor: number | undefined
      do {
        const page = await fetchResourceVersions(projectId, capability.file_id, cursor)
        if (!unchanged()) return toolFailure('context_changed')
        if (!page) return toolFailure('project_resource_versions_unavailable')
        const historical = page.versions.find(
          version => version.sequence === sequence && version.file_id === capability.file_id
        )
        if (historical) {
          if (historical.state !== 'present' || historical.id === capability.version_id) {
            return toolFailure('historical_version_required')
          }
          const latest = await fetchVersionCapability(projectId, path)
          if (
            !unchanged() ||
            latest?.file_id !== capability.file_id ||
            latest.version_id !== capability.version_id
          ) return toolFailure('context_changed')
          const reference = {
            project: projectId,
            path,
            fileId: capability.file_id,
            historicalVersionId: historical.id,
            currentVersionId: capability.version_id,
            historicalSequence: historical.sequence,
            processor: session.processor,
          }
          const comparison = versionDiffTab(reference)
          flushSync(() => actions.openVersionDiff(reference))
          const visible = await waitForVisibleResult(() => {
            const panel = document.querySelector('[data-testid="version-diff-view"]')
            if (panel?.getClientRects().length) return true
          }, execution, () => getSnapshot().activeTab === comparison.id)
          return visible
            ? { status: 'completed', projectId, path, sequence, currentVersionId: capability.version_id }
            : toolFailure(execution.check() ?? 'outcome_unconfirmed')
        }
        if (page.next_cursor === null || page.next_cursor === cursor) break
        cursor = page.next_cursor
      } while (cursor !== undefined)
      return toolFailure('historical_version_not_found')
    },
  },
  {
    name: 'open_project_resource',
    description: 'Open an existing file from the current project materials using its exact project-relative path.',
    capability: 'project',
    scope: 'project',
    page: true,
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: PROJECT_RESOURCE_PATH_LIMIT },
      },
      required: ['path'],
      additionalProperties: false,
    },
    async execute({ path }, execution) {
      const projectId = execution.context.projectId
      if (!projectId) return toolFailure('project_required')
      const target = String(path)
      const segments = target.split('/')
      if (/[\\:\x00-\x1f]/.test(target) || segments.some(part => !part || part === '.' || part === '..')) {
        return toolFailure('invalid_arguments')
      }
      const root = await fetchResourceTree(projectId)
      if (execution.check()) return toolFailure('context_changed')
      if (!root) return toolFailure('project_resources_unavailable')
      const projection = await materializeResourcePath(root.nodes, root.total, target, async (parent, offset) =>
        execution.check() ? null : fetchResourceTree(projectId, parent, offset)
      )
      if (execution.check()) return toolFailure('context_changed')
      if (!projection.found || findResourceNode(projection.tree, target)?.kind !== 'file') {
        return toolFailure('project_resource_not_found')
      }
      const workspace = documentWorkspaces.forProject(projectId)
      flushSync(() => {
        const state = getSnapshot()
        set({
          workbenchLayout: {
            ...state.workbenchLayout,
            open: true,
            full: true,
            conversationFull: false,
            taskTab: false,
          },
        })
        actions.openResourceFile(target, projectId)
      })
      const viewer = await waitForVisibleResult(() => {
        const view = workspace.getSnapshot()
        const tab = view.tabs[getSnapshot().activeTab]
        const session = tab && view.sessions[tab.sessionId]
        if (
          session?.source.kind === 'project' &&
          session.source.project === projectId &&
          session.source.path === target &&
          session.loadState === 'ready' &&
          document.querySelector('[data-testid="document-dock"]')?.getClientRects().length
        ) return session.viewer
      }, execution, () => getSnapshot().resource.selected === target)
      return viewer
        ? { status: 'completed', projectId, path: target, viewer }
        : toolFailure(execution.check() ?? 'outcome_unconfirmed')
    },
  },
  {
    name: 'open_project_files',
    description: 'Open materials, literature, or outputs in the current project file workbench.',
    capability: 'project',
    scope: 'project',
    page: true,
    inputSchema: {
      type: 'object',
      properties: { category: { type: 'string', enum: PROJECT_FILE_CATEGORIES } },
      required: ['category'],
      additionalProperties: false,
    },
    async execute({ category }, execution) {
      const projectId = execution.context.projectId
      const requested = category as ProjectFileCategory
      if (!projectId) return toolFailure('project_required')
      const navigation = projectLibraryNavigation(getSnapshot().tabs, projectId, requested)
      flushSync(() => set({
        ...navigation,
        workbenchLayout: {
          ...getSnapshot().workbenchLayout,
          open: true,
          full: true,
          conversationFull: false,
          taskTab: false,
        },
      }))
      const current = () => {
        const state = getSnapshot()
        return state.activeTab === navigation.activeTab &&
          state.tabs.some(tab => tab.id === navigation.activeTab && tab.libraryCategory === requested)
      }
      const visible = await waitForVisibleResult(() => {
        const panel = document.querySelector(`[data-testid="project-library-content"] [role="tabpanel"]:not([hidden])`)
        if (panel?.getClientRects().length) return true
      }, execution, current)
      return visible
        ? { status: 'completed', view: 'project_files', projectId, category: requested }
        : toolFailure(execution.check() ?? 'outcome_unconfirmed')
    },
  },
]
