import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Search } from 'lucide-react'

import { IconFont } from '../../components/primitive'
import { Button, Tooltip } from '../../components/ui'
import { currentShortcutPlatform, formatShortcut } from '../../shortcuts'
import { hasProjectScope, useApp } from '../../store'
import { GlobalSearch } from './GlobalSearch'
import { searchIsBlocked, searchShortcut } from './keyboard'

const OPEN_SEARCH = { globalSearchOpen: true, globalSearchMode: 'all' } as const

export function ProjectSearchAction() {
  const { state, set } = useApp()
  const { t } = useTranslation('shell')
  return (
    <Tooltip
      content={t('chrome.projectSearchShortcut', {
        shortcut: formatShortcut({ key: 'k', modifiers: ['primary'] }, currentShortcutPlatform()),
      })}
      side="right"
      portalled
      className="!w-full"
    >
      <Button
        variant="ghost"
        data-testid="project-search"
        aria-expanded={state.globalSearchOpen}
        className="w-full !h-[var(--project-navigation-action-height)] !justify-start !gap-[var(--navigation-button-gap)] !px-[var(--space-2)] !font-[var(--fw-regular)] !leading-[var(--control-label-line-height)]"
        onClick={() => set(OPEN_SEARCH)}
      >
        <Search className="text-[var(--icon-outline-default)]" />
        {t('chrome.search')}
      </Button>
    </Tooltip>
  )
}

export function TopBarSearchAction() {
  const { set } = useApp()
  const { t } = useTranslation('shell')
  return (
    <Tooltip content={t('chrome.search')} side="bottom">
      <Button
        variant="ghostIcon"
        size="sm"
        className="!flex !size-[var(--control-height-sm)] !items-center !justify-center !p-0 !leading-none"
        aria-label={t('chrome.search')}
        data-testid="topbar-search"
        onClick={() => set(OPEN_SEARCH)}
      >
        <IconFont type="line-operation-search" />
      </Button>
    </Tooltip>
  )
}

export function SearchSurface() {
  const { state, getSnapshot, set } = useApp()
  useEffect(() => {
    const handleSearch = (event: KeyboardEvent): void => {
      if (
        searchShortcut(event) !== 'project' ||
        !hasProjectScope(getSnapshot()) ||
        searchIsBlocked()
      )
        return
      event.preventDefault()
      set(OPEN_SEARCH)
    }
    window.addEventListener('keydown', handleSearch)
    return () => window.removeEventListener('keydown', handleSearch)
  }, [getSnapshot, set])
  return state.globalSearchOpen ? <GlobalSearch /> : null
}
