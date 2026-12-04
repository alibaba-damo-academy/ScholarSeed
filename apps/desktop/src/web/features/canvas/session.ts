import { changeProjectLayout, type ProjectLayout } from '../../../common/contracts/layout.ts'
import { PLUGIN_DISPLAY_TYPE } from '../../../common/contracts/plugins.ts'
import { CANVAS_SLOT } from '../../../../../../packages/ui/canvas.ts'
import type { ProductEvent } from '../../api'
import type { Thread } from '../../model'
import { projectDisplayCardEvent } from '../../transcript.ts'
import {
  OVERVIEW_TAB,
  tabMatchesProject,
  workbenchTabVisible,
  type WorkbenchTab,
} from '../workbench/tabs.ts'

interface CanvasWorkbenchState<Panel extends { cover: boolean } = { cover: boolean }> {
  activeSession: string | null
  activeTab: string
  mainView: string
  homeSelectedProjectId: string | null
  tabs: WorkbenchTab[]
  workbenchLayout: ProjectLayout
  aiPanel: Panel
}

export const CANVAS_TAB_PREFIX = 'canvas/'

export function canvasTabId(binding: string): string {
  return `${CANVAS_TAB_PREFIX}${encodeURIComponent(binding)}`
}

export function pluginCanvasTitle(data: Record<string, unknown>, plugin: string): string {
  return (typeof data.title === 'string' && data.title.trim()) || plugin
}

export function openCanvasWorkbench<Panel extends CanvasWorkbenchState['aiPanel']>(
  current: CanvasWorkbenchState<Panel>,
  sessionId: string,
  binding: string,
  title: string
) {
  const id = canvasTabId(binding)
  const tabs = current.tabs.some((tab) => tab.id === id)
    ? current.tabs
    : [
        ...current.tabs,
        {
          id,
          kind: 'canvas' as const,
          title,
          closable: true,
          projectId: current.homeSelectedProjectId,
          canvasSessionId: sessionId,
        },
      ]
  return {
    tabs,
    activeTab: id,
    mainView: 'resource' as const,
    workbenchLayout: {
      ...current.workbenchLayout,
      open: true,
      full: false,
      taskTab: false,
      conversationFull: false,
    },
    aiPanel: { ...current.aiPanel, cover: false },
  }
}

export function projectLiveDisplayCard<Panel extends CanvasWorkbenchState['aiPanel']>(
  current: CanvasWorkbenchState<Panel> & { threads: Record<string, Thread> },
  threadId: string,
  event: Extract<ProductEvent, { type: 'display_card' }>,
  autoOpen?: { builtInTitle: string }
) {
  const thread = current.threads[threadId]
  if (!thread) return {}
  const conversation = projectDisplayCardEvent(thread.conversation, event, 'live')
  if (conversation === thread.conversation) return {}
  const threads = { ...current.threads, [threadId]: { ...thread, conversation } }
  const { component, content, card_id: cardId, type } = event.data
  if (
    !autoOpen ||
    threadId !== current.activeSession ||
    thread.readOnly ||
    thread.surface === 'workbench' ||
    (current.mainView !== 'resource' && current.mainView !== 'conversation') ||
    type !== PLUGIN_DISPLAY_TYPE ||
    !component?.binding ||
    (component.component !== CANVAS_SLOT && component.workbench !== true) ||
    thread.conversation.some((item) => item.kind === 'display_card' && item.card.cardId === cardId)
  )
    return { threads }
  const title =
    component.component === CANVAS_SLOT
      ? autoOpen.builtInTitle
      : pluginCanvasTitle(content, component.plugin)
  return { threads, ...openCanvasWorkbench(current, threadId, component.binding, title) }
}

export function followCanvasSession<State extends CanvasWorkbenchState>(
  current: State,
  next: State
): State {
  if (current.activeSession === next.activeSession) return next

  const leavingTab = current.tabs.find(
    (tab) =>
      tab.canvasSessionId === current.activeSession &&
      tab.id === current.activeTab &&
      tabMatchesProject(tab, current.homeSelectedProjectId) &&
      workbenchTabVisible(tab, current.mainView, current.activeSession)
  )
  const tabs = next.tabs.map((tab) => {
    if (!current.activeSession || tab.canvasSessionId !== current.activeSession) return tab
    const restoreCanvas = tab.id === leavingTab?.id && current.workbenchLayout.open
    return Boolean(tab.restoreCanvas) === restoreCanvas ? tab : { ...tab, restoreCanvas }
  })
  const followingTab =
    next.activeSession &&
    next.activeTab === current.activeTab &&
    (next.mainView === 'resource' || next.mainView === 'conversation')
      ? tabs.find(
          (tab) =>
            tab.canvasSessionId === next.activeSession &&
            tab.restoreCanvas &&
            tabMatchesProject(tab, next.homeSelectedProjectId)
        )
      : undefined
  if (followingTab) {
    return {
      ...next,
      tabs,
      activeTab: followingTab.id,
      mainView: 'resource',
      workbenchLayout: changeProjectLayout(
        { ...next.workbenchLayout, open: true },
        'revealConversation'
      ),
      aiPanel: { ...next.aiPanel, cover: false },
    }
  }
  if (!leavingTab || next.activeTab !== leavingTab.id) return { ...next, tabs }
  return {
    ...next,
    tabs,
    activeTab: OVERVIEW_TAB.id,
    workbenchLayout: next.workbenchLayout.open
      ? changeProjectLayout(next.workbenchLayout, 'toggleWorkspace')
      : next.workbenchLayout,
    aiPanel:
      next.activeSession && !next.homeSelectedProjectId
        ? { ...next.aiPanel, cover: true }
        : next.aiPanel,
  }
}
