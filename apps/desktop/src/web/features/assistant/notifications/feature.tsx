import { Bell } from 'lucide-react'
import type { FeatureModule } from '../../../contracts/features'
import type { SettingsPageContribution } from '../../../contracts/settings'
import { NotificationsPage } from './Page'

const notificationSettingsPage: SettingsPageContribution = {
  id: 'notifications',
  order: 20,
  title: (i) => i.t('accountPanel.nav.notifications', { ns: 'components' }),
  icon: (size) => <Bell size={size} strokeWidth={1.75} />,
  render: () => <NotificationsPage />,
}

export function notificationSettingsFeature(): FeatureModule {
  return { id: 'notifications', settingsPages: [notificationSettingsPage] }
}
