import { useTaskCenter } from '../components/business/taskCenterContext'
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useTranslation } from 'react-i18next'

import scholarseedLogoMark from '../assets/logo.svg'
import { featureRegistry, viewRequiresProject } from '../app/composition'
import { ErrorBoundary } from '../app/Error'
import { ResizablePanel } from '../components/ui'
import { AssistantPanel } from '../features/assistant/Panel'
import {
  DeleteConfirm,
  LinkedCreateConfirm,
  LinkSupersedeConfirm,
  MoveDialog,
  UnlinkConfirm,
} from '../features/resources/Dialogs'
import { ImportDialog } from '../features/resources/ImportDialog'
import { NodeMenu } from '../features/resources/NodeMenu'
import { searchIsBlocked, searchShortcut } from '../features/search/keyboard'
import { HomeOverview } from '../features/home/HomeOverview'
import { useMemory } from '../features/memory/context'
import { Workbench } from '../features/workbench/Workbench'
import { DocumentDragProvider } from '../features/workbench/Dragging'
import { documentWorkspaces } from '../features/workbench/workspace'
import { hasProjectScope, useApp } from '../store'
import { ActivityRail } from './ActivityRail'
import { HomeHeader } from './Header'
import { ModulePanel } from './ModulePanel'
import { modulePanelForView } from './panels'
import { TopBar, TopBarLeft } from './TopBar'
import type { WorkbenchContext } from '../contracts/operationtools'
import { workbenchPageTools, composeWorkbenchTools } from './tools'
import { usePresentedModalDocument } from './Modal'
import { connectWorkbenchToolBridge } from './workbench-tools'
import { pageToolRegistry } from './webmcp'
import { Workspace } from './Workspace'
import { ModulePanelCollapseContext } from '../contracts/layout'
import { shouldCollapseModulePanel } from './layout'
import {
  MODULE_PANEL_DEFAULT_WIDTH,
  MODULE_PANEL_MAX_WIDTH,
  MODULE_PANEL_WIDTH_STEP,
  MODULE_PANEL_WIDTH_UNIT,
  modulePanelWidthCss,
  parseModulePanelWidth,
  topBarLeftWidth,
} from './geometry'

const MODULE_PANEL_WIDTH_STORAGE_KEY = 'scholarseed.modulePanel.width'
const ACTIVITY_RAIL_COLLAPSED_STORAGE_KEY = 'scholarseed.activityRail.collapsed'
const MODULE_PANEL_WIDTH_PROPERTY = '--workbench-module-width'
const AI_PANEL_WIDTH_STORAGE_KEY = 'scholarseed.aiPanel.width'
const AI_PANEL_DEFAULT_WIDTH = '26vw'
const AI_PANEL_MIN_WIDTH = 320
const AI_PANEL_MAX_WIDTH_PERCENT = 55
const MAIN_WORKBENCH_MIN_WIDTH = 160
const WORKBENCH_ROOT_CLASS_NAME =
  'vds-workbench flex h-full min-w-0 w-full flex-col bg-[var(--bg-gray-default)] text-[var(--wb-ink)] [--window-controls-left-space:var(--workbench-window-controls-left-space)] [--wb-surface:var(--workbench-light-surface)] [--wb-white:var(--workbench-light-paper)] [--wb-rail:var(--workbench-light-rail)] [--wb-rail-icon:var(--static-white)] [--wb-rail-on:var(--static-white)] [--wb-on-green:var(--workbench-light-foreground-on-rail)] [--wb-green:var(--workbench-light-primary)] [--wb-green-hover:var(--workbench-light-primary-hover)] [--wb-tint:var(--workbench-light-selection)] [--wb-ink:var(--workbench-light-text-primary)] [--wb-ink-2:var(--workbench-light-text-secondary)] [--wb-muted:var(--workbench-light-text-muted)] [--wb-line:var(--workbench-light-border)] [--wb-line-soft:var(--workbench-light-divider)] data-[platform=win32]:[--window-controls-left-space:var(--workbench-window-controls-left-space-win32)] [[data-theme=dark]_&]:[--wb-canvas:var(--bg-page)] [[data-theme=dark]_&]:[--wb-surface:var(--bg-gray-light-default)] [[data-theme=dark]_&]:[--wb-white:var(--bg-white-default)] [[data-theme=dark]_&]:[--wb-green:var(--brand-bg-default)] [[data-theme=dark]_&]:[--wb-green-hover:var(--brand-bg-hover)] [[data-theme=dark]_&]:[--wb-tint:var(--brand-light-bg-default)] [[data-theme=dark]_&]:[--wb-ink:var(--text-primary)] [[data-theme=dark]_&]:[--wb-ink-2:var(--text-secondary)] [[data-theme=dark]_&]:[--wb-muted:var(--text-tertiary)] [[data-theme=dark]_&]:[--wb-line:var(--divider-default)] [[data-theme=dark]_&]:[--wb-line-soft:var(--divider-default)]'
const WORKBENCH_SPLIT_CLASS_NAME = String.raw`min-h-0 flex-1 [--resizable-handle-active-guide-color:var(--divider-default)] [--resizable-handle-active-guide-edge-color:var(--divider-default)] [--resizable-handle-current-guide-color:var(--divider-default)] [--resizable-handle-current-guide-edge-color:var(--divider-default)] [&:has(.lit-page)>.vds-resizable-split\_\_handle]:bg-[var(--bg-gray-default)] [&:has([data-workbench-divider])>.vds-resizable-split\_\_handle]:[background-image:linear-gradient(to_bottom,transparent_calc(var(--workbench-content-toolbar-height)_-_var(--border-width-1)),var(--divider-default)_0_var(--workbench-content-toolbar-height),transparent_0)] [&:has([data-workbench-divider])>.vds-resizable-split\_\_handle]:[background-position:right_top] [&:has([data-workbench-divider])>.vds-resizable-split\_\_handle]:[background-repeat:no-repeat] [&:has([data-workbench-divider])>.vds-resizable-split\_\_handle]:[background-size:50%_100%] [&:has([data-workbench-divider])>.vds-resizable-split\_\_handle]:before:left-1/2 [&:has([data-workbench-divider])>.vds-resizable-split\_\_handle]:before:translate-x-0 [&>.vds-resizable-split\_\_panel]:flex [&>.vds-resizable-split\_\_panel]:min-h-0 [&>.vds-resizable-split\_\_panel]:overflow-hidden [&>.vds-resizable-split\_\_panel--left]:shrink-0`

function readStoredModulePanelWidth(): number {
  const raw = window.localStorage.getItem(MODULE_PANEL_WIDTH_STORAGE_KEY)
  return raw ? parseModulePanelWidth(raw) : MODULE_PANEL_DEFAULT_WIDTH
}

function readStoredAiPanelWidth(): string {
  const raw = window.localStorage.getItem(AI_PANEL_WIDTH_STORAGE_KEY)
  const parsed = raw ? Number.parseFloat(raw) : Number.NaN
  return Number.isFinite(parsed)
    ? modulePanelWidthCss(Math.max(parsed, AI_PANEL_MIN_WIDTH))
    : AI_PANEL_DEFAULT_WIDTH
}

function parseAiPanelWidth(width: string): number {
  const parsed = Number.parseFloat(width.replace(MODULE_PANEL_WIDTH_UNIT, ''))
  return Number.isFinite(parsed) ? Math.max(parsed, AI_PANEL_MIN_WIDTH) : AI_PANEL_MIN_WIDTH
}

function renderMainWorkbench(): React.JSX.Element {
  return (
    <main className="vds-workbench-main h-full min-h-0" id="main-content">
      <div className="vds-workbench-pane flex-1 min-h-0 overflow-hidden bg-[var(--bg-gray-default)] [[data-theme=dark]_&]:bg-[var(--bg-page)]">
        <ErrorBoundary embedded>
          <Workbench />
        </ErrorBoundary>
      </div>
    </main>
  )
}

function renderMainSurface(
  resizeAssistantLabel: string,
  topBar: React.ReactNode,
  body: React.ReactNode,
  aiPanelOpen: boolean,
  aiPanelDocked: boolean,
  aiPanelCover: boolean,
  aiPanelWidth: string,
  onAiPanelWidthChange: (width: string) => void,
  onAiPanelWidthChangeEnd: (width: string) => void
): React.JSX.Element {
  const mainColumn = (
    <div className="vds-workbench-main-column relative flex min-h-0 min-w-0 flex-1 flex-col">
      {topBar}
      {body}
    </div>
  )
  const dockedAiPanel = aiPanelOpen && aiPanelDocked && !aiPanelCover

  return (
    <div className="vds-workbench-surface">
      <ResizablePanel
        animated
        aria-label={resizeAssistantLabel}
        className={`vds-ai-panel-resizable min-h-0 flex-1 [--resizable-handle-z-index:var(--z-inline-flyout)] [&>.vds-resizable-split__panel--left_.vds-workbench-body]:overflow-x-auto [&>.vds-resizable-split__panel--left_.vds-workbench-body]:overflow-y-hidden${dockedAiPanel ? ' [background-image:linear-gradient(to_bottom,transparent_calc(var(--workbench-header-height)_-_var(--border-width-1)),var(--divider-default)_0_var(--workbench-header-height),transparent_0)]' : ''}`}
        defaultRightWidth={aiPanelWidth}
        isCollapsed={!dockedAiPanel}
        leftPanel={mainColumn}
        minLeftWidth={MAIN_WORKBENCH_MIN_WIDTH}
        maxRightWidth={AI_PANEL_MAX_WIDTH_PERCENT}
        minRightWidth={AI_PANEL_MIN_WIDTH}
        onRightWidthChange={onAiPanelWidthChange}
        onRightWidthChangeEnd={onAiPanelWidthChangeEnd}
        rightPanel={aiPanelDocked && !aiPanelCover ? <AssistantPanel /> : null}
      />
      {aiPanelOpen && !aiPanelDocked && !aiPanelCover ? <AssistantPanel /> : null}
    </div>
  )
}

/**
 * 0.2 四区外壳：顶栏 + 活动栏 + 模块面板 + 中央工作区 + AI 面板。
 *
 * 该组件只做装配与快捷键，不承载任何模块业务；模块业务在
 * features/<domain>/ 下由各自负责人维护。
 */
export function WorkbenchShell(): React.JSX.Element {
  const [railCollapsed, setRailCollapsed] = useState(
    () => window.sessionStorage.getItem(ACTIVITY_RAIL_COLLAPSED_STORAGE_KEY) === 'true'
  )
  const toggleRail = (): void => {
    const collapsed = !railCollapsed
    window.sessionStorage.setItem(ACTIVITY_RAIL_COLLAPSED_STORAGE_KEY, String(collapsed))
    setRailCollapsed(collapsed)
  }
  const { state, act, set, getSnapshot, composerSubmission } = useApp()
  const memory = useMemory()
  const memoryPreferences = useRef(memory)
  useLayoutEffect(() => {
    memoryPreferences.current = memory
  }, [memory])
  const getMemoryPreferences = useCallback(() => memoryPreferences.current, [])
  const { setOpen: setMessageCenterOpen } = useTaskCenter()
  const { t, i18n } = useTranslation('shell')
  const presentedSettingsDocument = usePresentedModalDocument()
  const viewContext = useRef<WorkbenchContext>({
    projectId: state.homeSelectedProjectId,
    projectRevision: 0,
    documentId: state.activeTab,
    documentRevision: 0,
  })
  const currentContext = useCallback((): WorkbenchContext => {
    const current = viewContext.current
    const { tabs, sessions } = documentWorkspaces.forProject(current.projectId).getSnapshot()
    const tab = current.documentId ? tabs[current.documentId] : undefined
    const session = tab && sessions[tab.sessionId]
    return {
      ...current,
      documentVersion: session?.revision,
      pdf: session?.viewer === 'pdf' && session.loadState === 'ready',
    }
  }, [])
  const documentWorkspace = documentWorkspaces.forProject(state.homeSelectedProjectId)
  const currentPdfIsReady = useSyncExternalStore(documentWorkspace.subscribe, () => {
    const { tabs, sessions } = documentWorkspace.getSnapshot()
    const tab = tabs[state.activeTab]
    const session = tab && sessions[tab.sessionId]
    return session?.viewer === 'pdf' && session.loadState === 'ready'
  })
  const workbenchTools = useMemo(
    () =>
      composeWorkbenchTools({
        getSnapshot,
        actions: act,
        set,
        currentContext,
        presentedSettingsDocument,
        submitDraftQuestion: composerSubmission.submitDraftQuestion,
        setMessageCenterOpen,
        getMemoryPreferences,
      }),
    [
      act,
      getSnapshot,
      set,
      currentContext,
      presentedSettingsDocument,
      composerSubmission,
      setMessageCenterOpen,
      getMemoryPreferences,
    ]
  )
  const toolActions = useRef(workbenchTools)
  const registeredPageTools = useMemo(() => pageToolRegistry(document), [])
  useLayoutEffect(() => {
    const current = viewContext.current
    const projectChanged = current.projectId !== state.homeSelectedProjectId
    const documentChanged = projectChanged || current.documentId !== state.activeTab
    viewContext.current = {
      projectId: state.homeSelectedProjectId,
      projectRevision: current.projectRevision + Number(projectChanged),
      documentId: state.activeTab,
      documentRevision: (current.documentRevision ?? 0) + Number(documentChanged),
    }
  }, [state.homeSelectedProjectId, state.activeTab])
  useLayoutEffect(() => {
    toolActions.current = workbenchTools
  }, [workbenchTools])
  useEffect(() => {
    const bridge = window.scholarseed?.workbenchTools
    if (bridge) return connectWorkbenchToolBridge(bridge, () => toolActions.current)
  }, [])
  const activeLibraryCategory = state.tabs.find(
    (tab) => tab.id === state.activeTab
  )?.libraryCategory
  useLayoutEffect(() => () => registeredPageTools.dispose(), [registeredPageTools])
  useLayoutEffect(() => {
    registeredPageTools.update(workbenchPageTools(workbenchTools))
  }, [
    registeredPageTools,
    workbenchTools,
    state.homeSelectedProjectId,
    state.activeTab,
    state.activeSession,
    state.mainView,
    activeLibraryCategory,
    state.workbenchLayout.open,
    currentPdfIsReady,
  ])
  useEffect(() => {
    const handleSearch = (event: KeyboardEvent) => {
      if (searchShortcut(event) !== 'project' || !hasProjectScope(state) || searchIsBlocked())
        return
      event.preventDefault()
      set({ globalSearchOpen: true, globalSearchMode: 'all' })
    }
    window.addEventListener('keydown', handleSearch)
    return () => window.removeEventListener('keydown', handleSearch)
  }, [state, set])
  const page = featureRegistry.panels.find(
    (panel) => panel.slot === 'page' && panel.key === state.mainView
  )
  const [macFullscreen, setMacFullscreen] = useState(
    () => window.scholarseed?.platform === 'darwin' && Boolean(window.scholarseed.fullscreen)
  )
  useEffect(() => {
    if (window.scholarseed?.platform !== 'darwin') return
    return window.scholarseed.onFullscreenChange?.(setMacFullscreen)
  }, [])
  const [modulePanelWidth, setModulePanelWidth] = useState(readStoredModulePanelWidth)
  const shellRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    // Primary navigation commits its destination layout without animating the page switch.
    shellRef.current?.getAnimations({ subtree: true }).forEach((animation) => {
      if (animation.effect?.getComputedTiming().endTime !== Infinity) animation.finish()
    })
  }, [state.mainView])
  const aiPanelWidthRef = useRef(readStoredAiPanelWidth())

  const collapseModulePanel = useCallback(() => {
    set((current) => (current.modulePanelOpen ? { modulePanelOpen: false } : current))
  }, [set])
  const previousCollapseRequest = useRef(false)
  useLayoutEffect(() => {
    const requested = state.modulePanelCollapseRequested
    if (
      shouldCollapseModulePanel(previousCollapseRequest.current, requested, state.modulePanelOpen)
    )
      collapseModulePanel()
    previousCollapseRequest.current = requested
  }, [state.modulePanelCollapseRequested, state.modulePanelOpen, collapseModulePanel])

  // 未选项目时整条模块面板隐藏：面板内容全都以项目为参数，留着只会展示一棵
  // 报错的树。「展开侧栏」按钮一起收掉 —— 没有面板可展开时它是个死入口。
  const modulePanel = modulePanelForView(state.mainView)
  const panelBlocked =
    !modulePanel || (viewRequiresProject(state.mainView) && !hasProjectScope(state))
  const modulePanelVisible = state.modulePanelOpen && !panelBlocked
  const routeLayout = featureRegistry.activityItems.find(
    (item) => item.key === state.mainView
  )?.shell
  const activeTabKind = state.tabs.find((tab) => tab.id === state.activeTab)?.kind
  const assistantAvailable = routeLayout?.assistantAvailable?.(activeTabKind) ?? true
  const assistantOpen = state.aiPanel.open
  const assistantExpanded = assistantOpen && state.aiPanel.cover
  const modulePanelWidthValue = modulePanelVisible
    ? `calc(var(${MODULE_PANEL_WIDTH_PROPERTY}) + var(--layout-rail-width) + var(--resizable-handle-size) / 2 + var(--border-width-1))`
    : topBarLeftWidth(modulePanelWidth, false)
  const modulePanelResizeWidth = modulePanelWidthCss(modulePanelWidth)
  const updateModulePanelWidth = (width: string): void => {
    const nextWidth = parseModulePanelWidth(width)
    setModulePanelWidth(nextWidth)
    window.localStorage.setItem(MODULE_PANEL_WIDTH_STORAGE_KEY, String(nextWidth))
  }
  const previewModulePanelWidth = (width: string): void => {
    shellRef.current?.style.setProperty(MODULE_PANEL_WIDTH_PROPERTY, width)
  }
  const persistAiPanelWidth = (width: string): void => {
    const nextWidth = parseAiPanelWidth(width)
    aiPanelWidthRef.current = modulePanelWidthCss(nextWidth)
  }
  const commitAiPanelWidth = (width: string): void => {
    const nextWidth = parseAiPanelWidth(width)
    aiPanelWidthRef.current = modulePanelWidthCss(nextWidth)
    window.localStorage.setItem(AI_PANEL_WIDTH_STORAGE_KEY, String(nextWidth))
  }

  const shell = (
    <DocumentDragProvider>
      <div
        className={`${WORKBENCH_ROOT_CLASS_NAME}${railCollapsed ? ' [--layout-rail-width:var(--layout-rail-collapsed-width)]' : ''}`}
        ref={shellRef}
        style={{ [MODULE_PANEL_WIDTH_PROPERTY]: modulePanelResizeWidth } as React.CSSProperties}
        data-testid="workbench-shell"
        data-platform={window.scholarseed?.platform ?? 'web'}
      >
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-[var(--space-4)] focus:top-[var(--space-4)] focus:z-[var(--z-overlay)] focus:rounded-[var(--radius-3)] focus:bg-[var(--bg-brand)] focus:px-[var(--space-4)] focus:py-[var(--space-2)] focus:text-[var(--fg-on-brand)] focus:text-[length:var(--font-body-lv2)] focus:font-[var(--fw-medium)] focus:no-underline focus:outline-none focus:ring-2 focus:ring-[var(--focus-brand)]"
        >
          {t('navigation.skipToContent')}
        </a>
        {macFullscreen ? (
          <img
            alt=""
            aria-hidden="true"
            className="pointer-events-none fixed left-[var(--space-4)] top-[var(--space-2)] z-[var(--z-local-raised)] size-[var(--space-8)]"
            draggable={false}
            src={scholarseedLogoMark}
          />
        ) : null}
        {state.mainView === 'home' || page ? (
          /* 首页空间（原型 home space）：轻量标题栏 + 活动栏 + 全览内容；工作台标签 /
             模块面板 / AI 面板一律不挂 —— 首页是全局面，不携带任何项目上下文。 */
          <div
            className="vds-home-shell flex flex-[1_1_auto] min-h-0 flex-col bg-[var(--bg-gray-default)]"
            data-testid="workbench-home-space"
          >
            {page ? (
              <HomeHeader
                title={page.title(i18n)}
                avoidWindowControls={window.scholarseed?.platform === 'darwin' && !macFullscreen}
              />
            ) : null}
            <div className="vds-home-body flex flex-[1_1_auto] min-h-0">
              <div className="flex shrink-0 flex-col [&>nav]:flex-1">
                {!page ? (
                  <header className="h-[var(--workbench-header-height)] shrink-0 border-b border-[var(--divider-default)] [-webkit-app-region:drag]" />
                ) : null}
                <ActivityRail collapsed={railCollapsed} onToggle={toggleRail} headerAbove={!page} />
              </div>
              <main
                className={`vds-home-main relative min-w-0 flex-[1_1_auto] overflow-auto bg-[var(--bg-gray-default)]${!page && window.scholarseed?.platform === 'darwin' && !macFullscreen ? ' [&_header]:!pl-[var(--layout-overview-title-inset)]' : ''}`}
                id="main-content"
              >
                <ErrorBoundary embedded>{page ? page.render() : <HomeOverview />}</ErrorBoundary>
              </main>
            </div>
          </div>
        ) : state.homeSelectedProjectId ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div
              className={`flex min-h-0 flex-1${window.scholarseed?.platform === 'darwin' && !macFullscreen ? ' [&_[data-testid=project-navigation]>header]:!pl-[var(--layout-overview-title-inset)]' : ''}`}
            >
              <div className="flex shrink-0 flex-col [&>nav]:flex-1">
                <div className="h-[var(--workbench-header-height)] shrink-0 border-b border-[var(--divider-default)] [-webkit-app-region:drag]" />
                <ActivityRail collapsed={railCollapsed} onToggle={toggleRail} headerAbove />
              </div>
              <Workspace
                navigationWidth={modulePanelResizeWidth}
                onNavigationWidthChange={updateModulePanelWidth}
              />
            </div>
          </div>
        ) : (
          renderMainSurface(
            t('panels.resizeAssistant'),
            assistantExpanded ? null : (
              <TopBar
                leftWidth={modulePanelWidthValue}
                assistantAvailable={assistantAvailable}
                layout={routeLayout}
                hasModulePanel={Boolean(modulePanel)}
              />
            ),
            <div className="vds-workbench-body [.vds-ai-panel-resizable>.vds-resizable-split__panel--left_&]:overflow-x-auto [.vds-ai-panel-resizable>.vds-resizable-split__panel--left_&]:overflow-y-hidden">
              {assistantExpanded && modulePanelVisible ? (
                <div
                  className="absolute left-0 top-0 z-[var(--z-local-raised)]"
                  style={{ width: modulePanelWidthValue }}
                >
                  <TopBarLeft
                    showRightBorder={false}
                    layout={routeLayout}
                    hasModulePanel={Boolean(modulePanel)}
                  />
                </div>
              ) : null}
              <div
                className={`flex shrink-0${assistantExpanded ? ' pt-[var(--workbench-header-height)]' : ''}`}
              >
                <ActivityRail
                  collapsed={railCollapsed}
                  onToggle={toggleRail}
                  headerAbove={assistantExpanded}
                />
              </div>
              <ResizablePanel
                animated
                aria-label={t('panels.resizeModule')}
                className={WORKBENCH_SPLIT_CLASS_NAME}
                isLeftCollapsed={!modulePanelVisible}
                leftPanel={
                  modulePanel && !panelBlocked ? (
                    <div
                      className={`flex min-h-0 min-w-0 flex-1${assistantExpanded ? ' pt-[var(--workbench-header-height)]' : ''}`}
                    >
                      <ModulePanel panel={modulePanel} />
                    </div>
                  ) : null
                }
                leftWidth={modulePanelResizeWidth}
                leftWidthStep={MODULE_PANEL_WIDTH_STEP}
                maxLeftWidth={MODULE_PANEL_MAX_WIDTH}
                minLeftWidth={MODULE_PANEL_DEFAULT_WIDTH}
                onWidthChange={previewModulePanelWidth}
                onWidthChangeEnd={updateModulePanelWidth}
                rightPanel={
                  <div
                    className={`flex min-h-0 min-w-0 flex-1${assistantExpanded && !modulePanelVisible && window.scholarseed?.platform === 'darwin' && !macFullscreen ? ' [&_.vds-ai-head]:!pl-[var(--layout-overview-title-inset)]' : ''}`}
                  >
                    <div className={assistantExpanded ? 'hidden' : 'min-h-0 min-w-0 flex-1'}>
                      {renderMainWorkbench()}
                    </div>
                    {assistantExpanded ? (
                      <AssistantPanel sidebarVisible={modulePanelVisible} />
                    ) : null}
                  </div>
                }
              />
            </div>,
            assistantOpen,
            state.aiPanel.docked,
            state.aiPanel.cover,
            aiPanelWidthRef.current,
            persistAiPanelWidth,
            commitAiPanelWidth
          )
        )}

        {state.resource.importDialog && <ImportDialog />}
        {featureRegistry.globalSurfaces
          .filter((surface) => surface.scope === 'workbench')
          .map((surface) => (
            <React.Fragment key={surface.id}>{surface.render()}</React.Fragment>
          ))}
        {/* 资料树菜单与弹层，各自根据切片状态自行决定是否渲染。 */}
        <NodeMenu />
        <LinkedCreateConfirm />
        <DeleteConfirm />
        <UnlinkConfirm />
        <LinkSupersedeConfirm />
        <MoveDialog />
      </div>
    </DocumentDragProvider>
  )
  return (
    <ModulePanelCollapseContext.Provider value={collapseModulePanel}>
      {shell}
    </ModulePanelCollapseContext.Provider>
  )
}
