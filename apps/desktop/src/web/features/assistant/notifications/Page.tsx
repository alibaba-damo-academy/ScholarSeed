import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  SETTINGS_ROW_CARD_CLASS_NAME,
  SettingsPage,
  SettingsRow,
} from '../../../components/business/Settings'
import { Button, Switch } from '../../../components/ui'
import { useApp } from '../../../store'
import { markAllAttentionRead } from '../attention'

export function NotificationsPage(): React.JSX.Element {
  const { t: accountText } = useTranslation('account')
  const { state, act } = useApp()
  const { t } = useTranslation('components')
  const [clearing, setClearing] = useState(false)
  const [failureCode, setFailureCode] = useState<'read' | 'settings' | null>(null)
  const markAllRead = (): void => {
    setClearing(true)
    setFailureCode(null)
    void markAllAttentionRead()
      .catch(() => setFailureCode('read'))
      .finally(() => setClearing(false))
  }
  return (
    <SettingsPage
      data-testid="account-settings-notifications"
      title={t('accountPanel.notificationsPage.title')}
      description={t('accountPanel.notificationsPage.description')}
    >
      <div className={SETTINGS_ROW_CARD_CLASS_NAME}>
        <SettingsRow
          title={t('accountPanel.notificationsPage.desktop')}
          description={t('accountPanel.notificationsPage.desktopDescription')}
        >
          <Button
            variant="outline"
            data-testid="notification-desktop"
            onClick={() => {
              setFailureCode(null)
              void window.scholarseed
                .openSystemPermission('notifications')
                .then((opened) => {
                  if (!opened) setFailureCode('settings')
                })
                .catch(() => setFailureCode('settings'))
            }}
          >
            {t('accountPanel.notificationsPage.systemSettings')}
          </Button>
        </SettingsRow>
        <SettingsRow
          title={t('accountPanel.notificationsPage.unread')}
          description={t('accountPanel.notificationsPage.unreadDescription')}
        >
          <Button
            type="button"
            variant="outline"
            data-testid="notification-mark-read"
            onClick={markAllRead}
            loading={clearing}
          >
            {accountText('actions.markAllRead')}
          </Button>
        </SettingsRow>
        <SettingsRow
          title={t('accountPanel.notificationsPage.sound')}
          description={t('accountPanel.notificationsPage.soundDescription')}
        >
          <Switch
            checked={state.soundAlerts}
            data-testid="notification-sound"
            label={t('accountPanel.notificationsPage.sound')}
            onCheckedChange={act.setSoundAlerts}
          />
        </SettingsRow>
      </div>
      {failureCode ? (
        <p role="alert">
          {failureCode === 'read'
            ? t('accountPanel.notificationsPage.readFailed')
            : t('accountPanel.notificationsPage.settingsFailed')}
        </p>
      ) : null}
    </SettingsPage>
  )
}
