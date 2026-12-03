import React, { type CSSProperties, useLayoutEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import aiAssistantIcon from '../assets/ai_assistant.webp'
import {
  Button,
  NavigationButton,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
} from '../components/ui'
import { IconFont } from '../components/primitive'
import { hasHorizontalSplit } from '../features/workbench/layout'
import { useDocumentWorkspace } from '../features/workbench/workspace'
import { selectedProject, useApp } from '../store'
import { PROJECT_POPOVER_CONTENT_CLASS, ProjectMenu } from './ProjectMenu'
import { TabBar } from './TabBar'
import type { RouteShellLayout } from '../contracts/features'

const TOPBAR_LEFT_GROUP_CLASS_NAME =
  'vds-topbar-left-group relative flex h-[var(--workbench-header-height)] w-full flex-none items-center gap-[var(--space-2)] border-y border-l border-[var(--divider-default)] bg-[var(--bg-gray-default)] [padding-left:var(--window-controls-left-space)] pr-[var(--space-1)]'
const TOPBAR_RIGHT_DIVIDER_CLASS_NAME =
  ' after:pointer-events-none after:absolute after:right-0 after:top-0 after:h-full after:w-[var(--border-width-1)] after:bg-[var(--divider-default)] after:content-[""]'
const TOPBAR_ICON_BUTTON_CLASS_NAME =
  '!flex !size-[var(--control-height-sm)] !items-center !justify-center !p-0 !leading-none'
const TOPBAR_ACTIONS_WIDTH_PROPERTY = '--top-bar-actions-width'
const AI_ENTRY_CLASS_NAME =
  'rounded-[var(--radius-4)] !border-0 ![background:var(--bg-gray-default-transparent)] enabled:hover:![background:var(--bg-gray-hover-transparent)] enabled:active:![background:var(--bg-gray-active-transparent)] !text-[var(--brand-bg-default)]'

/**
 * 顶栏（对齐原型截图）：左上项目切换 / 搜索 / 侧栏折叠，右侧 AI 助手。
 *
 * 项目切换复用 0.1 既有状态（homeProjectMenuOpen），不另起一套。
 * 账号入口不在这里 —— PRD 把它定在左侧活动栏最下方，见 `ActivityRail`。
 */
export function TopBarLeft({
  showRightBorder = true,
  layout,
  hasModulePanel,
}: {
  showRightBorder?: boolean
  layout?: RouteShellLayout
  hasModulePanel: boolean
}): React.JSX.Element {
  const { state, set, act } = useApp()
  const { t, i18n } = useTranslation('shell')
  const { t: layoutText } = useTranslation('layout')
  const useOverviewHeader = Boolean(layout?.header && !state.homeSelectedProjectId)
  const overviewTitle = useOverviewHeader ? layout?.title?.(i18n) : undefined
  const compactOverviewHeader =
    useOverviewHeader && (layout?.header === 'window-controls' || !state.modulePanelOpen)
  const projectLabel =
    (state.mainView === 'home' ? t('chrome.projectOverview') : overviewTitle) ??
    selectedProject(state)?.name ??
    t('chrome.selectProject')
  const showGlobalSearch = !useOverviewHeader
  const projectNavigationLabel =
    state.mainView !== 'home' && selectedProject(state)
      ? `${layoutText('projects')} / ${projectLabel}`
      : projectLabel

  return (
    <div
      className={`${TOPBAR_LEFT_GROUP_CLASS_NAME}${showRightBorder && !compactOverviewHeader ? TOPBAR_RIGHT_DIVIDER_CLASS_NAME : ''}${compactOverviewHeader ? ' !border-t-0 !border-l-0' : ''}`}
    >
      {useOverviewHeader ? (
        state.modulePanelOpen &&
        overviewTitle && (
          <h1
            className={`min-w-0 flex-1 truncate text-[length:var(--font-body-lv2)] font-[var(--fw-medium)]${window.scholarseed?.platform === 'darwin' ? ' pl-[calc(var(--layout-window-controls-end)+var(--space-3)-var(--window-controls-left-space))]' : ''}`}
            data-testid="topbar-literature-title"
          >
            {overviewTitle}
          </h1>
        )
      ) : (
        <Popover
          open={state.homeProjectMenuOpen}
          onOpenChange={(open) => set({ homeProjectMenuOpen: open })}
        >
          <div className="vds-project-switch min-w-0 flex-1">
            <PopoverTrigger asChild>
              <NavigationButton
                label={projectNavigationLabel}
                icon={null}
                contentSized
                disclosureOnHover
                data-testid="topbar-project"
                data-ob="project-switcher"
                aria-haspopup="menu"
              />
            </PopoverTrigger>
            <PopoverContent className={PROJECT_POPOVER_CONTENT_CLASS}>
              <ProjectMenu onClose={() => set({ homeProjectMenuOpen: false })} />
            </PopoverContent>
          </div>
        </Popover>
      )}

      <div
        className={`flex h-[var(--control-height-md)] shrink-0 items-center gap-[var(--space-1)]${compactLiteratureHeader ? '' : ' ml-auto'}`}
      >
        {showGlobalSearch ? (
          <Tooltip content={t('chrome.search')} side="bottom">
            <Button
              variant="ghostIcon"
              size="sm"
              className={TOPBAR_ICON_BUTTON_CLASS_NAME}
              aria-label={t('chrome.search')}
              data-testid="topbar-search"
              onClick={() => set({ globalSearchOpen: true, globalSearchMode: 'all' })}
            >
              <IconFont type="line-operation-search" />
            </Button>
          </Tooltip>
        ) : null}

        {hasModulePanel && (
          <Tooltip
            content={
              state.modulePanelOpen ? t('chrome.collapseSidebar') : t('chrome.expandSidebar')
            }
            side="bottom"
            portalled
          >
            <IconButton
              variant="ghostIcon"
              size="md"
              label={
                state.modulePanelOpen ? t('chrome.collapseSidebar') : t('chrome.expandSidebar')
              }
              title={undefined}
              icon={
                <IconFont
                  type={state.modulePanelOpen ? 'panel-left-close' : 'panel-left-open'}
                  className="inline-flex items-center justify-center !leading-none"
                />
              }
              data-testid="topbar-panel-toggle"
              onClick={act.toggleModulePanel}
            />
          </Tooltip>
        )}
      </div>
    </div>
  )
}

function TopBarRight({ assistantAvailable }: { assistantAvailable: boolean }): React.JSX.Element {
  const { state, act } = useApp()
  const documents = useDocumentWorkspace()
  const { t } = useTranslation('shell')
  const rootRef = useRef<HTMLDivElement>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const root = rootRef.current
    const actions = actionsRef.current
    if (!root || !actions) return
    const updateActionsWidth = (): void => {
      root.style.setProperty(
        TOPBAR_ACTIONS_WIDTH_PROPERTY,
        `${actions.getBoundingClientRect().width}px`
      )
    }
    updateActionsWidth()
    const observer = new ResizeObserver(updateActionsWidth)
    observer.observe(actions)
    return () => observer.disconnect()
  }, [])
  const compactAiEntry =
    (state.mainView === 'resource' || state.mainView === 'literature') &&
    hasHorizontalSplit(documents.layout)
  const aiIcon = (
    <img
      alt=""
      className="size-[var(--icon-7)] [filter:var(--ai-assistant-icon-filter)]"
      draggable={false}
      height={14}
      src={aiAssistantIcon}
      width={14}
    />
  )
  return (
    <div
      ref={rootRef}
      className="vds-top-bar vds-top-bar-right relative flex w-0 min-w-0 !flex-1 !items-stretch !gap-0 !pr-0 !h-[var(--workbench-header-height)]"
    >
      <TabBar />
      <div
        ref={actionsRef}
        className="vds-top-bar-actions no-drag absolute end-0 top-0 z-[var(--z-elevated)] flex h-[var(--workbench-header-height)] flex-none items-center gap-[var(--space-3)] border-0 border-b border-solid border-[var(--divider-default)] bg-[var(--bg-gray-default)] pe-[var(--top-bar-inline-end)]"
      >
        {assistantAvailable &&
          !state.aiPanel.open &&
          (compactAiEntry ? (
            <Tooltip content={t('chrome.aiAssistant')} side="bottom" portalled>
              <IconButton
                className={`${AI_ENTRY_CLASS_NAME} !size-[var(--control-height-sm)] !min-h-[var(--control-height-sm)] !min-w-[var(--control-height-sm)] !p-0 [&_.vds-icon-button__content]:!size-[var(--control-height-sm)]`}
                data-testid="topbar-ai"
                data-ob="ai-entry"
                icon={aiIcon}
                label={t('chrome.aiAssistant')}
                onClick={act.toggleAiPanel}
                size="sm"
                title={undefined}
                variant="tertiary"
              />
            </Tooltip>
          ) : (
            <Button
              variant="tertiary"
              size="sm"
              className={`${AI_ENTRY_CLASS_NAME} !gap-[calc(var(--space-1)+var(--space-half))] !px-[var(--space-3)] !py-0 !text-[length:var(--font-body-lv1)] !leading-[var(--lh-body-lv1)]`}
              aria-label={t('chrome.aiAssistant')}
              data-testid="topbar-ai"
              data-ob="ai-entry"
              onClick={act.toggleAiPanel}
              icon={aiIcon}
            >
              {t('chrome.scholarseedAi')}
            </Button>
          ))}
      </div>
    </div>
  )
}

interface TopBarProps {
  leftWidth: string
  assistantAvailable: boolean
  layout?: RouteShellLayout
  hasModulePanel: boolean
}

export function TopBar({
  leftWidth,
  assistantAvailable,
  layout,
  hasModulePanel,
}: TopBarProps): React.JSX.Element {
  const { state } = useApp()
  const compactOverviewHeader =
    layout?.header === 'overview' && !state.homeSelectedProjectId && !state.modulePanelOpen
  const leftStyle = {
    '--collapsed-sidebar-width':
      layout?.header === 'window-controls'
        ? 'var(--window-controls-left-space)'
        : compactOverviewHeader
          ? 'calc(var(--window-controls-left-space) + var(--control-height-sm) + var(--space-1))'
          : leftWidth,
  } as CSSProperties
  return (
    <header className="vds-top-bar vds-top-bar-root w-full min-w-0 !gap-0 !pr-0" style={leftStyle}>
      <div className="vds-top-bar-collapsed-left transition-[width,flex-basis] duration-[var(--duration-normal)] ease-[var(--ease-standard)] motion-reduce:transition-none">
        <TopBarLeft layout={layout} hasModulePanel={hasModulePanel} />
      </div>
      <TopBarRight assistantAvailable={assistantAvailable} />
    </header>
  )
}
