import type { i18n } from 'i18next'
import type { ReactNode } from 'react'
import type { AccountSettingsPage, BrowserSettingsSection } from '../../common/contracts/navigation'
import type { AccountLogoutResult } from '../account'

export interface SettingsActions {
  browserSettingsSection?: BrowserSettingsSection | null
  isBrowserSettingsCurrent?: () => boolean
  onPage: (page: AccountSettingsPage, browserSection?: BrowserSettingsSection) => void
  onClose: () => void
  onLogin: () => void
  onLogout: () => Promise<AccountLogoutResult>
}

export interface SettingsPageContribution {
  id: AccountSettingsPage
  title?: (localization: i18n) => string
  icon?: (size: number) => ReactNode
  order: number
  available?: (capabilities: { memory: boolean }) => boolean
  layout?: 'compact' | 'padded'
  render: (actions: SettingsActions) => ReactNode
}

export function canonicalSettingsPage(page: AccountSettingsPage): AccountSettingsPage {
  return page === 'model-settings' ? 'models' : page
}
