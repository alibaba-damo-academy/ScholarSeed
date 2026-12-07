import { documentDisplayTitle } from '../../delivery'
import React from 'react'
import { useTranslation } from 'react-i18next'
import { MessageCirclePlus } from 'lucide-react'

import { useViewerQuery } from '../../contracts/viewers'
import { ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from '../../components/ui'
import { PRODUCT_MENU_CONTENT_CLASS } from '../../components/primitive/menu'
import { useApp } from '../../store'
import { newProjectTab } from './tabs'
import { revealLabelKey } from '../../fileOpen'
import type { AdjacentPosition } from './layout'
import {
  tabIdsForClose,
  useDocumentWorkspace,
  useWorkspaceController,
  type TabCloseScope,
} from './workspace'

const TAB_CLOSE_ITEMS: ReadonlyArray<{
  labelKey:
    | 'navigation.close'
    | 'navigation.closeOthers'
    | 'navigation.closeLeft'
    | 'navigation.closeRight'
    | 'navigation.closeAll'
  scope: TabCloseScope
  testId: string
}> = [
  { labelKey: 'navigation.close', scope: 'current', testId: 'tab-close' },
  { labelKey: 'navigation.closeOthers', scope: 'others', testId: 'tab-close-others' },
  { labelKey: 'navigation.closeLeft', scope: 'left', testId: 'tab-close-left' },
  { labelKey: 'navigation.closeRight', scope: 'right', testId: 'tab-close-right' },
  { labelKey: 'navigation.closeAll', scope: 'all', testId: 'tab-close-all' },
]

const MOVE_LABELS = {
  left: 'navigation.moveLeft',
  right: 'navigation.moveRight',
  top: 'navigation.moveUp',
  bottom: 'navigation.moveDown',
  leftTop: 'navigation.moveLeftTop',
  leftBottom: 'navigation.moveLeftBottom',
  rightTop: 'navigation.moveRightTop',
  rightBottom: 'navigation.moveRightBottom',
  topLeft: 'navigation.moveTopLeft',
  topRight: 'navigation.moveTopRight',
  bottomLeft: 'navigation.moveBottomLeft',
  bottomRight: 'navigation.moveBottomRight',
} as const satisfies Record<AdjacentPosition, string>

const MOVE_TEST_IDS: Record<AdjacentPosition, string> = {
  left: 'tab-move-left',
  right: 'tab-move-right',
  top: 'tab-move-up',
  bottom: 'tab-move-down',
  leftTop: 'tab-move-left-top',
  leftBottom: 'tab-move-left-bottom',
  rightTop: 'tab-move-right-top',
  rightBottom: 'tab-move-right-bottom',
  topLeft: 'tab-move-top-left',
  topRight: 'tab-move-top-right',
  bottomLeft: 'tab-move-bottom-left',
  bottomRight: 'tab-move-bottom-right',
}

export function WorkbenchTabMenu({
  tabId,
  tabIds,
}: {
  tabId: string
  tabIds: readonly string[]
}): React.JSX.Element {
  const { state, set, act } = useApp()
  const { t } = useTranslation('ui')
  const documents = useDocumentWorkspace()
  const workspace = useWorkspaceController()
  const page = state.tabs.find((tab) => tab.id === tabId)
  const findViewer = useViewerQuery()
  const viewer = page ? findViewer(page.kind) : undefined
  const splitActions = (['right', 'bottom'] as const).filter(
    (direction) => viewer?.duplicable !== false && workspace.canSplitTab(tabId, direction, false)
  )
  const moveTargets = workspace.moveTargetsForTab(tabId)

  const closeTabs = (ids: readonly string[]): void => {
    workspace.requestCloseTabs(ids.filter((id) => Boolean(documents.tabs[id])))
    ids.filter((id) => !documents.tabs[id]).forEach(act.closeWorkbenchTab)
  }

  return (
    <ContextMenuContent className={PRODUCT_MENU_CONTENT_CLASS} data-testid="workbench-tab-menu">
      {TAB_CLOSE_ITEMS.map((item) => {
        const ids = tabIdsForClose(tabIds, tabId, item.scope)
        return (
          <ContextMenuItem
            key={item.scope}
            data-testid={item.testId}
            disabled={ids.length === 0}
            onSelect={() => closeTabs(ids)}
          >
            {t(item.labelKey)}
          </ContextMenuItem>
        )
      })}
      {(splitActions.length > 0 || moveTargets.length > 0) && <ContextMenuSeparator />}
      {splitActions.map((direction) => (
        <ContextMenuItem
          key={direction}
          data-testid={direction === 'right' ? 'tab-split-right' : 'tab-split-down'}
          onSelect={() => {
            if (!page) return
            const copy = { ...page, id: newProjectTab(page.projectId ?? null).id }
            if (!workspace.splitPageTab(page.id, copy.id, direction)) return
            set((current) => ({ tabs: [...current.tabs, copy], activeTab: copy.id }))
          }}
        >
          {t(direction === 'right' ? 'navigation.splitRight' : 'navigation.splitDown')}
        </ContextMenuItem>
      ))}
      {moveTargets.map((target) => (
        <ContextMenuItem
          key={`${target.area}:${target.leaf.id}`}
          data-testid={MOVE_TEST_IDS[target.position]}
          onSelect={() => void workspace.moveTab(tabId, target.area, target.leaf.id, 'center')}
        >
          {t(MOVE_LABELS[target.position])}
        </ContextMenuItem>
      ))}
    </ContextMenuContent>
  )
}

export function DocumentTabMenu({
  tabId,
  tabIds,
}: {
  tabId: string
  tabIds: readonly string[]
}): React.JSX.Element | null {
  const { act } = useApp()
  const { t } = useTranslation('ui')
  const { t: conversation } = useTranslation('conversation')
  const { t: workbench } = useTranslation('workbench')
  const { t: resourceText } = useTranslation(['resources'])
  const state = useDocumentWorkspace()
  const workspace = useWorkspaceController()
  const tab = state.tabs[tabId]
  const session = tab ? state.sessions[tab.sessionId] : null
  if (!tab || !session) return null
  const fileLocation = session.source.kind === 'project' || session.source.kind === 'literature'
  const split = (direction: 'right' | 'bottom'): void => {
    void workspace.splitTab(tab.id, direction, false)
  }
  const splitActions = (['right', 'bottom'] as const).filter((direction) =>
    workspace.canSplitTab(tab.id, direction, false)
  )
  const moveTargets = workspace.moveTargetsForTab(tab.id)
  const hasLayoutActions = splitActions.length > 0 || moveTargets.length > 0
  const closeTabs = (ids: readonly string[]): void => {
    workspace.requestCloseTabs(ids.filter((id) => Boolean(state.tabs[id])))
    ids.filter((id) => !state.tabs[id]).forEach(act.closeWorkbenchTab)
  }

  return (
    <ContextMenuContent className={PRODUCT_MENU_CONTENT_CLASS} data-testid="document-tab-menu">
      <ContextMenuItem
        data-testid="tab-add-to-conversation"
        disabled={!fileLocation}
        onSelect={() => void act.attachActiveFileToAi()}
      >
        <MessageCirclePlus />
        {resourceText('menu.addToConversation')}
      </ContextMenuItem>
      <ContextMenuItem
        data-testid="tab-copy-name"
        onSelect={() =>
          void act.copyResourceName(documentDisplayTitle(tab, conversation, workbench))
        }
      >
        {resourceText('menu.copyName')}
      </ContextMenuItem>
      <ContextMenuItem
        data-testid="tab-copy-absolute-path"
        disabled={!fileLocation}
        onSelect={() => void act.copyActiveDocumentPath()}
      >
        {resourceText('menu.copyAbsolutePath')}
      </ContextMenuItem>
      <ContextMenuItem
        data-testid="tab-reveal-in-finder"
        onSelect={() => void act.revealDocument(session.source)}
      >
        {resourceText(revealLabelKey())}
      </ContextMenuItem>
      <ContextMenuSeparator />
      {TAB_CLOSE_ITEMS.map((item) => (
        <ContextMenuItem
          key={item.scope}
          data-testid={item.testId}
          disabled={tabIdsForClose(tabIds, tab.id, item.scope).length === 0}
          onSelect={() => closeTabs(tabIdsForClose(tabIds, tab.id, item.scope))}
        >
          {t(item.labelKey)}
        </ContextMenuItem>
      ))}
      {hasLayoutActions && <ContextMenuSeparator />}
      {splitActions.map((direction) => (
        <ContextMenuItem
          key={direction}
          data-testid={direction === 'right' ? 'tab-split-right' : 'tab-split-down'}
          onSelect={() => split(direction)}
        >
          {t(direction === 'right' ? 'navigation.splitRight' : 'navigation.splitDown')}
        </ContextMenuItem>
      ))}
      {moveTargets.map((target) => (
        <ContextMenuItem
          key={`${target.area}:${target.leaf.id}`}
          data-testid={MOVE_TEST_IDS[target.position]}
          onSelect={() => void workspace.moveTab(tab.id, target.area, target.leaf.id, 'center')}
        >
          {t(MOVE_LABELS[target.position])}
        </ContextMenuItem>
      ))}
    </ContextMenuContent>
  )
}
