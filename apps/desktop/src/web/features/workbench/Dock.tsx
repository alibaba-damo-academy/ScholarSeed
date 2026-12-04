import { documentDisplayTitle } from '../../delivery'
import { useDocumentFailureText } from './failure'
import { openSystemPath } from '../../api'
import React, { useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { History, Save } from 'lucide-react'

import { DocumentContributionsContext, useViewerQuery } from '../../contracts/viewers'
import {
  Alert,
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  BadgeDot,
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Button,
  EllipsisText,
  IconButton,
  Tooltip,
  useToast,
  type NavigationTabItem,
} from '../../components/ui'
import type { DocumentPanelContext, DocumentPanelContribution } from '../../contracts/features'
import { perception } from '../../contracts/perception'

import { Pending } from '../../shell/Pending'
import { resourceFileIcon } from '../resources/icons'
import { selectedProject, useApp } from '../../store'
import { subscribeFileEvents } from '../project/events'
import {
  DOCK_AREA_DIVIDER_SIZE,
  DOCK_DIVIDER_SIZE,
  clampRatio,
  canPlaceTab,
  nodeTabCount,
  type DockArea,
  type DockLeaf,
  type DockNode,
  type DockSplit,
  type DropEdge,
} from './layout'
import {
  DOCUMENT_TAB_MIME,
  DocumentNavigationTabs,
  type DocumentDropPreview,
  useDocumentDrag,
} from './Dragging'
import { shouldMountDocumentView } from './residency'
import { DocumentPanelActions, DocumentPanelHost } from './Inspector'
import { DocumentTabMenu, WorkbenchTabMenu } from './Menu'
import { NewTabButton } from './Pages'
import { workbenchTabTitle } from './tabs'
import { documentPanelContext } from './panel'
import { SelectionActionHost } from './Selection'
import { DocumentExternalOpen, DocumentFallbackActions } from './External'
import { isHtmlDocument } from './html'
import { preserveTextSelectionForContextMenu, retainsDocumentSelection } from './focus'
import { isMissingDocumentFailure } from './api'
import { VersionHistory } from './VersionHistory'
import { showUnsavedIndicator } from './utils'
import {
  DOCUMENT_PANEL_REQUEST_KEY,
  useDocumentWorkspace,
  useWorkspaceController,
  documentWorkspaces,
  type DocumentSession,
  type DocumentTab,
  type DocumentPanelRequest,
} from './workspace'

const EDGE_RATIO = 0.24
const PATH_SEPARATOR = '/'
const MANAGEMENT_LABEL: Record<
  string,
  | 'dock.ignored'
  | 'dock.oversized'
  | 'dock.unsupported'
  | 'dock.unavailable'
  | 'dock.migrationRequired'
> = {
  migration_required: 'dock.migrationRequired',
  ignored: 'dock.ignored',
  oversized: 'dock.oversized',
  unsupported: 'dock.unsupported',
  unavailable: 'dock.unavailable',
}

function dropEdge(event: React.DragEvent, element: HTMLElement): DropEdge {
  const rect = element.getBoundingClientRect()
  const x = (event.clientX - rect.left) / rect.width
  const y = (event.clientY - rect.top) / rect.height
  if (x < EDGE_RATIO) return 'left'
  if (x > 1 - EDGE_RATIO) return 'right'
  if (y < EDGE_RATIO) return 'top'
  if (y > 1 - EDGE_RATIO) return 'bottom'
  return 'center'
}

function TabStrip({ leaf }: { leaf: DockLeaf }): React.JSX.Element {
  const { t } = useTranslation('workbench')
  const { t: conversation } = useTranslation('conversation')
  const { t: shellText } = useTranslation('shell')
  const state = useDocumentWorkspace()
  const workspace = useWorkspaceController()
  const { state: appState, act } = useApp()
  const { t: literature } = useTranslation('literature')
  const tabs: NavigationTabItem[] = leaf.tabIds.flatMap<NavigationTabItem>((tabId) => {
    const tab = state.tabs[tabId]
    if (tab?.embedded) return []
    const session = tab ? state.sessions[tab.sessionId] : null
    if (!tab || !session) {
      const page = appState.tabs.find((entry) => entry.id === tabId)
      return page
        ? [{ id: page.id, label: workbenchTabTitle(page, literature, t), closable: page.closable }]
        : []
    }
    const ResourceIcon = resourceFileIcon(tab.title)
    return [
      {
        dirty: session.dirty,
        icon: <ResourceIcon size={13} strokeWidth={1.8} />,
        id: tab.id,
        label: documentDisplayTitle(tab, conversation, t),
      },
    ]
  })
  return (
    <DocumentNavigationTabs
      aria-label={shellText('tabs.opened')}
      leaf={leaf}
      onClose={(tabId) =>
        state.tabs[tabId] ? workspace.requestClose(tabId) : act.closeWorkbenchTab(tabId)
      }
      onContextMenuOpen={(tabId) => act.activateTab(tabId)}
      onValueChange={(tabId) => act.activateTab(tabId)}
      renderContextMenu={(tab) =>
        state.tabs[tab.id] ? (
          <DocumentTabMenu tabId={tab.id} tabIds={leaf.tabIds} />
        ) : (
          <WorkbenchTabMenu tabId={tab.id} tabIds={leaf.tabIds} />
        )
      }
      showOverview={false}
      tabs={tabs}
      value={leaf.activeTabId ?? tabs[0]?.id}
      trailing={<NewTabButton leafId={leaf.id} />}
    />
  )
}

function DocumentToolbarActions({ session }: { session: DocumentSession }): React.JSX.Element {
  const { toolbarItems } = useContext(DocumentContributionsContext)
  const projectId = session.source.kind === 'project' ? (session.source.project ?? null) : null
  return (
    <>
      {toolbarItems.map((item) => (
        <React.Fragment key={item.id}>
          {item.render({
            path: session.source.path,
            projectId,
            selection: session.selection,
            sourceKind: session.source.kind,
          })}
        </React.Fragment>
      ))}
    </>
  )
}

function DocumentVersionActions({
  session,
}: {
  session: DocumentSession
}): React.JSX.Element | null {
  const { t } = useTranslation('workbench')
  const [historyOpen, setHistoryOpen] = useState(false)
  if (
    session.source.kind !== 'project' ||
    (session.versioning?.management_state !== 'managed' &&
      session.versioning?.management_state !== 'git')
  )
    return null
  return (
    <>
      <Tooltip portalled content={t('history.trigger')}>
        <IconButton
          data-testid="document-version-history"
          icon={<History />}
          label={t('history.trigger')}
          size="sm"
          title={undefined}
          variant="ghostIcon"
          onClick={() => setHistoryOpen(true)}
        />
      </Tooltip>
      <VersionHistory session={session} open={historyOpen} onOpenChange={setHistoryOpen} />
    </>
  )
}

function DocumentToolbar({
  activePanelId,
  panels,
  session,
  showBreadcrumb = true,
  onPanelToggle,
}: {
  activePanelId: string | null
  panels: DocumentPanelContribution[]
  session: DocumentSession
  showBreadcrumb?: boolean
  onPanelToggle: (panelId: string) => void
}): React.JSX.Element {
  const { t } = useTranslation('workbench')
  const { t: uiText } = useTranslation('ui')
  const { state } = useApp()
  const workspace = useWorkspaceController()
  const pathParts = session.source.path.split(PATH_SEPARATOR).filter(Boolean)
  const fileName = pathParts.pop() ?? session.source.path
  const parentPath =
    session.source.kind === 'literature'
      ? t('dock.literatureRoot')
      : pathParts.join(` ${PATH_SEPARATOR} `) || t('dock.resourceRoot')
  return (
    <div className="vds-document-toolbar [&:not(:has(>:not(.vds-document-toolbar-spacer)))]:!hidden">
      {showBreadcrumb && session.source.kind !== 'literature' && (
        <Breadcrumb
          className="min-w-0 max-w-[var(--dock-result-max-width)] text-[14px] leading-5"
          label={t('dock.filePath')}
        >
          <BreadcrumbList className="flex-nowrap gap-2 overflow-hidden">
            <BreadcrumbItem className="min-w-0 max-w-[var(--dock-breadcrumb-max-width)] shrink overflow-hidden font-normal text-[var(--text-placeholder)]">
              <EllipsisText
                tooltip={parentPath}
                tooltipPortalled
                tooltipSide="bottom"
                wrapperClassName="max-w-full"
              >
                {parentPath}
              </EllipsisText>
            </BreadcrumbItem>
            <BreadcrumbSeparator className="shrink-0 text-[var(--text-placeholder)]" />
            <BreadcrumbItem className="min-w-0 shrink overflow-hidden">
              <BreadcrumbPage className="min-w-0 overflow-hidden font-normal text-[var(--text-primary)]">
                <EllipsisText
                  tooltip={fileName}
                  tooltipPortalled
                  tooltipSide="bottom"
                  wrapperClassName="max-w-full"
                >
                  {fileName}
                </EllipsisText>
              </BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      )}
      {(session.saveState === 'saving' ||
        session.saveState === 'conflict' ||
        session.saveState === 'error') && (
        <span className={`is-${session.saveState}`}>
          {session.saveState === 'saving' && t('dock.saving')}
          {session.saveState === 'conflict' && t('dock.externalChange')}
          {session.saveState === 'error' && t('dock.saveFailed')}
        </span>
      )}
      {session.capabilities.can_preview &&
        session.versioning &&
        session.versioning.management_state !== 'managed' &&
        session.versioning.management_state !== 'git' && (
          <Badge tone="neutral">
            {Object.prototype.hasOwnProperty.call(
              MANAGEMENT_LABEL,
              session.versioning.management_state
            )
              ? t(MANAGEMENT_LABEL[session.versioning.management_state])
              : t('dock.unavailable')}
          </Badge>
        )}
      <div className="vds-document-toolbar-spacer flex-1" />
      <DocumentToolbarActions session={session} />
      <DocumentPanelActions
        activePanelId={activePanelId}
        panels={panels}
        onToggle={onPanelToggle}
      />
      <DocumentExternalOpen session={session} />
      <DocumentVersionActions session={session} />
      {session.capabilities.can_save && (
        <Tooltip portalled content={uiText('save')}>
          <span className="relative inline-flex">
            <IconButton
              variant="ghostIcon"
              size="sm"
              title={undefined}
              label={uiText('save')}
              icon={<Save />}
              data-testid="document-save"
              disabled={
                !session.dirty ||
                session.saveState === 'saving' ||
                session.saveState === 'unconfirmed'
              }
              onClick={() => void workspace.save(session.id)}
            />
            {showUnsavedIndicator(session.dirty, state.autoSave) && (
              <BadgeDot
                className="pointer-events-none absolute right-0 top-0"
                data-testid="document-save-dirty"
              />
            )}
          </span>
        </Tooltip>
      )}
    </div>
  )
}

function useMissingDocumentNotice(tab: DocumentTab, title: string, missing: boolean): void {
  const { t } = useTranslation('workbench')
  const { toast } = useToast()
  const workspace = useWorkspaceController()
  const noticed = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!missing || noticed.current.has(tab.id)) return
    noticed.current.add(tab.id)
    toast({
      title: t('dock.missingTitle', { title }),
      description: t('dock.missingDescription'),
      tone: 'error',
    })
    workspace.requestClose(tab.id)
  }, [missing, tab.id, title, t, toast, workspace])
}

export function DocumentView({
  active,
  tab,
  showBreadcrumb = true,
  modeControlHost,
}: {
  active: boolean
  tab: DocumentTab
  showBreadcrumb?: boolean
  modeControlHost?: HTMLElement | null
}): React.JSX.Element {
  const findViewer = useViewerQuery()
  const { panels: documentPanels } = useContext(DocumentContributionsContext)
  const { t } = useTranslation('workbench')
  const { t: conversation } = useTranslation('conversation')
  const { t: uiText } = useTranslation('ui')
  const state = useDocumentWorkspace()
  const workspace = useWorkspaceController()
  const { toast } = useToast()
  const documentFailureText = useDocumentFailureText()
  const [activePanelId, setActivePanelId] = useState<string | null>(null)
  const panelRequest = tab.viewState?.[DOCUMENT_PANEL_REQUEST_KEY] as
    DocumentPanelRequest | undefined
  useEffect(() => {
    if (panelRequest) setActivePanelId(panelRequest.id)
  }, [panelRequest])
  const session = state.sessions[tab.sessionId]
  const perceptionElement = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (active && session?.loadState === 'ready' && perceptionElement.current)
      return perception.current?.watch(
        { ...session.source, project_id: workspace.projectId ?? '' },
        perceptionElement.current
      )
  }, [active, session?.id, session?.source, session?.loadState, workspace])
  const missing = Boolean(
    session?.loadState === 'error' &&
    session.loadFailure &&
    isMissingDocumentFailure(session.loadFailure)
  )
  useMissingDocumentNotice(tab, documentDisplayTitle(tab, conversation, t), missing)
  if (!session || session.loadState === 'loading') {
    return (
      <div className="vds-viewer-empty">
        {t('dock.loading', { title: documentDisplayTitle(tab, conversation, t) })}
      </div>
    )
  }
  if (session.loadState === 'error') {
    const failure = session.loadFailure
    const oversizedArtifact =
      failure?.code === 'session_artifact_too_large' && session.source.kind === 'session-artifact'
    const externalPath =
      session.source.kind === 'session-artifact' ? session.source.absolutePath : undefined
    if (missing) {
      return (
        <div className="vds-viewer-empty" data-testid="document-missing">
          {t('dock.missingTitle', { title: documentDisplayTitle(tab, conversation, t) })}
        </div>
      )
    }
    return (
      <div className="vds-viewer-empty" data-testid="document-load-error">
        <Alert
          layout="stacked"
          action={
            oversizedArtifact && externalPath ? (
              <Button
                variant="outline"
                onClick={() =>
                  void openSystemPath(externalPath).then((result) => {
                    if (!result.ok)
                      toast({
                        title: t('dock.openFailed'),
                        description: result.error,
                        tone: 'error',
                      })
                  })
                }
              >
                {t('dock.openExternal')}
              </Button>
            ) : failure?.retryable ? (
              <Button
                data-testid="document-load-retry"
                variant="outline"
                onClick={() => void workspace.retryLoad(session.id)}
              >
                {uiText('retry')}
              </Button>
            ) : undefined
          }
          description={
            oversizedArtifact
              ? t('dock.artifactTooLarge')
              : failure
                ? documentFailureText(failure)
                : t('dock.loadFailureUnknown')
          }
          title={t('dock.loadFailed', { title: documentDisplayTitle(tab, conversation, t) })}
          tone="error"
        />
        <DocumentFallbackActions session={session} />
      </div>
    )
  }
  const viewer = findViewer(session.viewer)
  const panelContext: DocumentPanelContext = documentPanelContext(session, tab, workspace.projectId)
  const panels = documentPanels.filter((panel) => panel.matches(panelContext))
  const activePanel = panels.find((panel) => panel.id === activePanelId) ?? null
  const toolbarPanels = panels.filter((panel) => panel.placement !== 'viewer')
  const viewerPanels = panels.filter((panel) => panel.placement === 'viewer')
  const togglePanel = (panelId: string): void => {
    const next = activePanelId === panelId ? null : panelId
    perception.current?.action({
      project_id: workspace.projectId ?? '',
      context_project_id: workspace.projectId ?? '',
      subject_type: 'panel',
      subject_id: 'reader.panel',
      action: 'change',
      before: { panel: activePanelId },
      after: { panel: next },
    })
    setActivePanelId(next)
  }
  return (
    <div
      ref={perceptionElement}
      className={`has-[>.vds-document-toolbar>.vds-document-toolbar-spacer:only-child]:!grid-rows-[minmax(0,1fr)] vds-document-view${viewer?.toolbar === 'viewer' ? ' is-viewer-toolbar' : !showBreadcrumb ? ' !grid-rows-[auto_minmax(0,1fr)]' : ''}`}
    >
      {viewer?.toolbar !== 'viewer' && (
        <DocumentToolbar
          activePanelId={activePanel?.id ?? null}
          panels={toolbarPanels}
          session={session}
          showBreadcrumb={showBreadcrumb}
          onPanelToggle={togglePanel}
        />
      )}
      <div className="vds-document-view-body flex">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {session.saveState === 'unconfirmed' && (
            <Alert
              className="shrink-0"
              tone="warning"
              data-testid="document-save-unconfirmed"
              description={t('dock.saveUnconfirmed')}
              action={
                <Button
                  size="sm"
                  variant="outline"
                  data-testid="document-save-check"
                  onClick={() => void workspace.save(session.id)}
                >
                  {t('dock.checkSave')}
                </Button>
              }
            />
          )}
          {session.saveState === 'conflict' && (
            <Alert
              className="shrink-0"
              action={
                <div className="vds-version-actions">
                  <Button
                    size="sm"
                    variant="danger"
                    data-testid="document-conflict-overwrite"
                    onClick={() => void workspace.overwriteDisk(session.id)}
                  >
                    {t('dock.overwrite')}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="document-conflict-discard"
                    onClick={() => void workspace.discardMemory(session.id)}
                  >
                    {t('dock.discard')}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="document-conflict-copy"
                    onClick={() => void workspace.saveManagedCopy(session.id)}
                  >
                    {t('dock.saveAs')}
                  </Button>
                </div>
              }
              data-testid="document-save-conflict"
              description={t('dock.conflictDescription')}
              layout="stacked"
              title={t('dock.conflictTitle')}
              tone="warning"
            />
          )}
          <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
            {session.deleted ? (
              <div className="vds-viewer-empty">{t('dock.deleted')}</div>
            ) : viewer ? (
              viewer.render({
                active,
                path: session.source.path,
                documentSessionId: session.id,
                tabId: tab.id,
                viewKind: tab.viewKind,
                modeControlHost,
                toolbarActions: (
                  <>
                    <DocumentToolbarActions session={session} />
                    {isHtmlDocument(session) && <DocumentExternalOpen session={session} />}
                    <DocumentVersionActions session={session} />
                  </>
                ),
                documentPanels: {
                  activePanelId: activePanel?.id ?? null,
                  context: panelContext,
                  panels: viewerPanels,
                  toggle: togglePanel,
                },
                contentKind: session.contentKind,
              })
            ) : (
              <Pending
                feature={t('viewer.unsupported')}
                owner={t('unavailable.workspace')}
                detail={session.viewer}
              />
            )}
          </div>
        </div>
        {activePanel && activePanel.placement !== 'viewer' && (
          <DocumentPanelHost
            context={panelContext}
            panel={activePanel}
            onClose={() => {
              perception.current?.action({
                project_id: workspace.projectId ?? '',
                context_project_id: workspace.projectId ?? '',
                subject_type: 'panel',
                subject_id: 'reader.panel',
                action: 'change',
                before: { panel: activePanelId },
                after: { panel: null },
              })
              setActivePanelId(null)
            }}
          />
        )}
      </div>
    </div>
  )
}

function LeafView({
  area,
  leaf,
  draggingTabId,
  onDragFinish,
  onDropTarget,
  showTabs,
}: {
  area: DockArea
  leaf: DockLeaf
  draggingTabId: string | null
  onDragFinish: () => void
  onDropTarget: (target: DocumentDropPreview | null) => void
  showTabs: boolean
}): React.JSX.Element {
  const { t } = useTranslation('workbench')
  const workspace = useWorkspaceController()
  const state = useDocumentWorkspace()
  const drag = useDocumentDrag()
  const { state: appState } = useApp()
  const findViewer = useViewerQuery()
  return (
    <section
      className={`vds-dock-leaf !bg-[var(--bg-gray-default)]${state.focusedLeaf?.area === area && state.focusedLeaf.leafId === leaf.id ? ' is-focused' : ''}${showTabs ? ' !grid-rows-[auto_minmax(0,1fr)]' : ' is-tabless'}`}
      data-dock-area={area}
      data-dock-leaf={leaf.id}
      onPointerDownCapture={() => workspace.focusLeaf(area, leaf.id)}
      onFocusCapture={() => workspace.focusLeaf(area, leaf.id)}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes(DOCUMENT_TAB_MIME)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        const edge = dropEdge(event, event.currentTarget)
        if (!draggingTabId || !canPlaceTab(state.layout, draggingTabId, area, leaf.id, edge)) {
          event.dataTransfer.dropEffect = 'none'
          onDropTarget(null)
          return
        }
        const rect = event.currentTarget.getBoundingClientRect()
        drag.setInsertionTarget(null)
        const tabList = showTabs
          ? event.currentTarget.querySelector<HTMLElement>(':scope > [role="tablist"]')
          : null
        const contentTop = tabList?.getBoundingClientRect().bottom ?? rect.top
        onDropTarget({
          edge,
          left: rect.left,
          top: contentTop,
          width: rect.width,
          height: Math.max(0, rect.bottom - contentTop),
        })
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        onDropTarget(null)
      }}
      onDrop={(event) => {
        event.preventDefault()
        const tabId = event.dataTransfer.getData(DOCUMENT_TAB_MIME)
        const edge = dropEdge(event, event.currentTarget)
        onDragFinish()
        if (tabId) void workspace.moveTab(tabId, area, leaf.id, edge)
      }}
    >
      {showTabs && <TabStrip leaf={leaf} />}
      {leaf.tabIds.length ? (
        leaf.tabIds.map((tabId) => {
          const page = appState.tabs.find((entry) => entry.id === tabId)
          const viewer = page ? findViewer(page.kind) : undefined
          const active = tabId === leaf.activeTabId
          const dockable = viewer?.dockable
          if (page && viewer && (typeof dockable === 'function' ? dockable(tabId) : dockable)) {
            return (
              <div
                key={`${page.id}:${page.kind}`}
                className="vds-document-view-slot"
                hidden={!active}
              >
                {viewer.render({ active, path: page.id, tabId: page.id })}
              </div>
            )
          }
          const candidate = state.tabs[tabId]
          if (!candidate || candidate.embedded) return null
          const session = state.sessions[candidate.sessionId]
          const keepMounted = session ? shouldMountDocumentView(active, candidate.viewKind) : false
          if (!keepMounted && !active) return null
          return (
            <div key={candidate.id} className="vds-document-view-slot" hidden={!active}>
              <DocumentView active={active} tab={candidate} />
            </div>
          )
        })
      ) : (
        <div className="vds-dock-empty">{t('dock.dropTab')}</div>
      )}
    </section>
  )
}

function SplitView({
  area,
  split,
  draggingTabId,
  onDragFinish,
  onDropTarget,
  showTabs,
}: {
  area: DockArea
  showTabs: boolean
  split: DockSplit
  draggingTabId: string | null
  onDragFinish: () => void
  onDropTarget: (target: DocumentDropPreview | null) => void
}): React.JSX.Element {
  const workspace = useWorkspaceController()
  const axis = split.direction === 'horizontal' ? 'clientX' : 'clientY'
  const beginResize = (event: React.PointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    const host = event.currentTarget.parentElement
    if (!host) return
    const rect = host.getBoundingClientRect()
    const move = (next: PointerEvent): void => {
      const offset = axis === 'clientX' ? next.clientX - rect.left : next.clientY - rect.top
      const size = axis === 'clientX' ? rect.width : rect.height
      workspace.resizePane(area, split.id, offset / size)
    }
    const stop = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop, { once: true })
  }
  return (
    <div
      className={`vds-dock-split is-${split.direction}`}
      style={
        split.direction === 'horizontal'
          ? {
              gridTemplateColumns: `minmax(0, ${split.ratio}fr) ${DOCK_DIVIDER_SIZE}px minmax(0, ${1 - split.ratio}fr)`,
            }
          : {
              gridTemplateRows: `minmax(0, ${split.ratio}fr) ${DOCK_DIVIDER_SIZE}px minmax(0, ${1 - split.ratio}fr)`,
            }
      }
    >
      <NodeView
        area={area}
        node={split.first}
        draggingTabId={draggingTabId}
        onDragFinish={onDragFinish}
        onDropTarget={onDropTarget}
        showTabs={showTabs}
      />
      <div className="vds-dock-divider" onPointerDown={beginResize} />
      <NodeView
        area={area}
        node={split.second}
        draggingTabId={draggingTabId}
        onDragFinish={onDragFinish}
        onDropTarget={onDropTarget}
        showTabs={showTabs || split.direction === 'vertical'}
      />
    </div>
  )
}

function NodeView({
  area,
  node,
  draggingTabId,
  onDragFinish,
  onDropTarget,
  showTabs,
}: {
  area: DockArea
  node: DockNode
  draggingTabId: string | null
  onDragFinish: () => void
  onDropTarget: (target: DocumentDropPreview | null) => void
  showTabs: boolean
}): React.JSX.Element {
  return node.kind === 'leaf' ? (
    <LeafView
      area={area}
      leaf={node}
      draggingTabId={draggingTabId}
      onDragFinish={onDragFinish}
      onDropTarget={onDropTarget}
      showTabs={showTabs}
    />
  ) : (
    <SplitView
      area={area}
      split={node}
      showTabs={showTabs}
      draggingTabId={draggingTabId}
      onDragFinish={onDragFinish}
      onDropTarget={onDropTarget}
    />
  )
}

function dropPreviewStyle(target: DocumentDropPreview): React.CSSProperties {
  if (target.edge === 'left')
    return { left: target.left, top: target.top, width: target.width / 2, height: target.height }
  if (target.edge === 'right')
    return {
      left: target.left + target.width / 2,
      top: target.top,
      width: target.width / 2,
      height: target.height,
    }
  if (target.edge === 'top')
    return { left: target.left, top: target.top, width: target.width, height: target.height / 2 }
  if (target.edge === 'bottom')
    return {
      left: target.left,
      top: target.top + target.height / 2,
      width: target.width,
      height: target.height / 2,
    }
  return { left: target.left, top: target.top, width: target.width, height: target.height }
}

export function DocumentDock({ hidden = false }: { hidden?: boolean }): React.JSX.Element {
  const { t } = useTranslation('workbench')
  const { t: uiText } = useTranslation('ui')
  const { state: appState } = useApp()
  const state = useDocumentWorkspace()
  const workspace = useWorkspaceController()
  const drag = useDocumentDrag()
  const project = selectedProject(appState)?.id ?? ''
  const dockRef = useRef<HTMLDivElement>(null)
  const pendingSaveState = state.pendingClose
    ? state.sessions[state.pendingClose.sessionId]?.saveState
    : undefined
  const closeWithOverwrite = pendingSaveState === 'conflict'
  const closeAfterSaveCheck = pendingSaveState === 'unconfirmed'
  let saveCloseLabel: string = t('dock.saveClose')
  if (closeWithOverwrite) saveCloseLabel = t('dock.overwriteClose')
  else if (closeAfterSaveCheck) saveCloseLabel = t('dock.checkSave')

  useEffect(() => {
    workspace.setAutoSave(appState.autoSave)
  }, [appState.autoSave, workspace])

  useEffect(() => {
    if (!project) return undefined
    return subscribeFileEvents(project, (event) => {
      if (event.source !== 'external') return
      if (event.kind === 'rescan') void workspace.reconcileProject(project)
      else if (event.path) void workspace.observeExternal(project, event.path)
    })
  }, [project, workspace])
  useEffect(() => {
    documentWorkspaces.reclaimResources()
  }, [state.sessions, state.tabs])

  useEffect(() => {
    if (hidden) return undefined
    const dismissSelection = (): void => {
      const snapshot = workspace.getSnapshot()
      const focusedTabId = snapshot.focusedTabId
      const focusedTab = focusedTabId ? snapshot.tabs[focusedTabId] : null
      if (focusedTab && snapshot.sessions[focusedTab.sessionId]?.selection?.locator.kind === 'pdf')
        return
      if (focusedTabId && focusedTab && snapshot.sessions[focusedTab.sessionId]?.selection) {
        workspace.setSelection(focusedTabId, null)
      }
      window.getSelection()?.removeAllRanges()
    }
    const saveOutsideDock = (event: Event): void => {
      if (!appState.autoSave) return
      const host = dockRef.current
      if (
        !host ||
        (event.target instanceof Node && host.contains(event.target)) ||
        retainsDocumentSelection(null, event.target)
      )
        return
      void workspace.saveFocused()
    }
    const handleOutsideFocus = (event: FocusEvent): void => {
      if (retainsDocumentSelection(null, event.target)) return
      dismissSelection()
      saveOutsideDock(event)
    }
    const handleOutsidePointer = (event: PointerEvent): void => {
      if (!preserveTextSelectionForContextMenu(event)) {
        if (!retainsDocumentSelection(null, event.target)) dismissSelection()
      }
      saveOutsideDock(event)
    }
    const handleWindowBlur = (event: FocusEvent): void => {
      dismissSelection()
      saveOutsideDock(event)
    }
    document.addEventListener('focusin', handleOutsideFocus, true)
    document.addEventListener('pointerdown', handleOutsidePointer, true)
    window.addEventListener('blur', handleWindowBlur)
    return () => {
      document.removeEventListener('focusin', handleOutsideFocus, true)
      document.removeEventListener('pointerdown', handleOutsidePointer, true)
      window.removeEventListener('blur', handleWindowBlur)
    }
  }, [appState.autoSave, hidden, workspace])

  const beginAreaResize = (event: React.PointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    const host = event.currentTarget.parentElement
    if (!host) return
    const rect = host.getBoundingClientRect()
    const move = (next: PointerEvent): void => {
      workspace.resizeArea(clampRatio((next.clientX - rect.left) / rect.width))
    }
    const stop = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop, { once: true })
  }

  const visibleAreas = (['primary', 'secondary'] as const).filter(
    (area) => nodeTabCount(state.layout.areas[area]) > 0
  )
  if (visibleAreas.length === 0) visibleAreas.push('primary')

  return (
    <div
      className="vds-document-dock !bg-[var(--bg-gray-default)]"
      data-testid="document-dock"
      ref={dockRef}
      hidden={hidden}
    >
      {!hidden && <SelectionActionHost />}
      <div
        className="vds-document-areas"
        style={
          visibleAreas.length === 2
            ? {
                gridTemplateColumns: `minmax(0, ${state.layout.areaRatio}fr) ${DOCK_AREA_DIVIDER_SIZE}px minmax(0, ${1 - state.layout.areaRatio}fr)`,
              }
            : { gridTemplateColumns: 'minmax(0, 1fr)' }
        }
      >
        {/* Top navigation owns these tabs; the old conditional was:
            showTabs={visibleAreas.length > 1 || state.layout.areas[visibleAreas[0]].kind !== 'leaf'} */}
        <NodeView
          area={visibleAreas[0]}
          node={state.layout.areas[visibleAreas[0]]}
          draggingTabId={drag.draggingTabId}
          onDragFinish={drag.finish}
          onDropTarget={drag.setPreview}
          showTabs={false}
        />
        {visibleAreas.length === 2 && (
          <>
            <div className="vds-area-divider" onPointerDown={beginAreaResize} />
            <NodeView
              area={visibleAreas[1]}
              node={state.layout.areas[visibleAreas[1]]}
              draggingTabId={drag.draggingTabId}
              onDragFinish={drag.finish}
              onDropTarget={drag.setPreview}
              showTabs={false}
            />
          </>
        )}
      </div>
      <AlertDialog
        open={Boolean(state.pendingClose)}
        onOpenChange={(open) => {
          if (!open && state.pendingClose) void workspace.resolveClose('cancel')
        }}
      >
        <AlertDialogContent aria-label={t('dock.closeLabel')} data-testid="document-close-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('dock.closeTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {closeAfterSaveCheck ? t('dock.saveUnconfirmed') : t('dock.closeDescription')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              variant="ghost"
              data-testid="document-close-cancel"
              onClick={() => void workspace.resolveClose('cancel')}
            >
              {uiText('cancel')}
            </Button>
            <Button
              variant="danger"
              data-testid="document-close-discard"
              onClick={() => void workspace.resolveClose('discard')}
            >
              {t('dock.discard')}
            </Button>
            <Button
              variant="primary"
              data-testid="document-close-save"
              disabled={pendingSaveState === 'saving'}
              onClick={() => void workspace.resolveClose(closeWithOverwrite ? 'overwrite' : 'save')}
            >
              {saveCloseLabel}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {drag.preview &&
        createPortal(
          <div className="vds-dock-drop-preview" style={dropPreviewStyle(drag.preview)} />,
          document.body
        )}
    </div>
  )
}
