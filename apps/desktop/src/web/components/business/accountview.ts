import { createLocalization } from '../../../common/localization/engine.ts'
import english from '../../../common/localization/locales/en/components.json' with { type: 'json' }
import chinese from '../../../common/localization/locales/zh/components.json' with { type: 'json' }
import englishShell from '../../../common/localization/locales/en/shell.json' with { type: 'json' }
import chineseShell from '../../../common/localization/locales/zh/shell.json' with { type: 'json' }
import { LOCALES } from '../../../common/localization/catalog.ts'
import {
  SYSTEM_LANGUAGE_MODE,
  PREFERENCE_THEMES,
  DEFAULT_RENDERER_PREFERENCES,
} from '../../../common/contracts/preferences.ts'
import {
  MENU_ACTION,
  type AccountMenuAction,
  type AccountMenuView,
  type MenuItem,
} from '../../../common/contracts/menu.ts'

const localizations = {
  en: createLocalization('en', {
    en: { components: english, shell: englishShell },
    zh: { components: chinese, shell: chineseShell },
  }),
  'zh-CN': createLocalization('zh', {
    en: { components: english, shell: englishShell },
    zh: { components: chinese, shell: chineseShell },
  }),
}
export const accountMenuText = (locale: AccountMenuView['locale']) =>
  localizations[locale].getFixedT(null, 'components')

export function accountAppearanceText(
  view: AccountMenuView,
  appliedTheme: 'light' | 'dark'
): string {
  const translate = accountMenuText(view.locale)
  const theme = view.theme ?? DEFAULT_RENDERER_PREFERENCES.theme
  if (theme !== 'system') return translate(`preferences.${theme}`)
  return localizations[view.locale].getFixedT(null, 'shell')('accountMenu.systemAppearance', {
    appearance: translate(`preferences.${appliedTheme}`),
  })
}
export interface AccountMenuLease {
  identityRevision: number
  menuRevision: number
}
export function accountActionAllowed(
  expected: AccountMenuLease,
  current: AccountMenuLease & {
    open: boolean
    busy: boolean
    availableActions: readonly AccountMenuAction[]
  },
  action: AccountMenuAction
): boolean {
  return (
    expected.identityRevision === current.identityRevision &&
    expected.menuRevision === current.menuRevision &&
    current.open &&
    !current.busy &&
    current.availableActions.includes(action)
  )
}
export function accountAlias(value: string): string {
  return value
    .replace(/\d{8,}/g, (phone) => `${phone.slice(0, 3)}****${phone.slice(-4)}`)
    .replace(/\S+@\S+/g, (email) => `${email.slice(0, 1)}…`)
}
export function accountMenuItems(view: AccountMenuView): Exclude<MenuItem, { kind: 'zoom' }>[] {
  const translate = accountMenuText(view.locale)
  const action = (
    actionId: AccountMenuAction,
    label: string
  ): Extract<MenuItem, { kind: 'action' }> => ({
    kind: 'action',
    id: actionId,
    actionId,
    label,
    disabled: !view.availableActions.includes(actionId) || view.logoutBusy,
    checked: false,
    value: { kind: 'none' },
  })
  const items: Exclude<MenuItem, { kind: 'zoom' }>[] = [
    view.alias
      ? action(MENU_ACTION.profile, view.alias)
      : action(MENU_ACTION.login, translate('accountMenu.login')),
  ]
  if (view.availableActions.includes(MENU_ACTION.credits))
    items.push(action(MENU_ACTION.credits, translate('accountMenu.credits')))
  if (view.availableActions.includes(MENU_ACTION.creditsMore))
    items.push(action(MENU_ACTION.creditsMore, translate('accountMenu.creditsMore')))
  items.push({ kind: 'separator', id: 'account.preferences.separator' })
  if (view.availableActions.includes(MENU_ACTION.appearance)) {
    items.push({
      kind: 'submenu',
      id: MENU_ACTION.appearance,
      label: translate('preferences.appearance'),
      items: PREFERENCE_THEMES.map((theme) => ({
        kind: 'action',
        id: `${MENU_ACTION.appearance}.${theme}`,
        actionId: MENU_ACTION.appearance,
        label: translate(theme === 'system' ? 'accountMenu.system' : `preferences.${theme}`),
        disabled: view.logoutBusy,
        checked: theme === (view.theme ?? DEFAULT_RENDERER_PREFERENCES.theme),
        value: { kind: 'choice', value: theme },
      })),
    })
  }
  if (view.availableActions.includes(MENU_ACTION.language)) {
    const system = view.languageMode === SYSTEM_LANGUAGE_MODE
    const systemLabel = translate('preferences.followSystemLanguage')
    const option = (
      mode: string,
      label: string,
      checked: boolean
    ): Extract<MenuItem, { kind: 'action' }> => ({
      kind: 'action',
      id: `${MENU_ACTION.language}.${mode === 'zh-CN' ? 'zh' : mode}`,
      actionId: MENU_ACTION.language,
      label,
      disabled: view.logoutBusy,
      checked,
      value: { kind: 'choice', value: mode },
    })
    items.push({
      kind: 'submenu',
      id: MENU_ACTION.language,
      label: `${translate('preferences.language')} ${system ? systemLabel : LOCALES[view.locale === 'en' ? 'en' : 'zh'].label}`,
      items: [
        option('zh-CN', LOCALES.zh.label, !system && view.locale === 'zh-CN'),
        option('en', LOCALES.en.label, !system && view.locale === 'en'),
        option(SYSTEM_LANGUAGE_MODE, systemLabel, system),
      ],
    })
  }
  const labels = {
    [MENU_ACTION.guide]: 'accountMenu.guide',
    [MENU_ACTION.feedback]: 'accountMenu.feedback',
    [MENU_ACTION.settings]: 'accountMenu.settings',
  } as const
  for (const [actionId, label] of Object.entries(labels))
    if (view.availableActions.includes(actionId as AccountMenuAction))
      items.push(action(actionId as AccountMenuAction, translate(label)))
  if (view.alias && view.availableActions.includes(MENU_ACTION.logout))
    items.push(
      { kind: 'separator', id: 'account.logout.separator' },
      action(
        MENU_ACTION.logout,
        translate(view.logoutBusy ? 'accountMenu.loggingOut' : 'accountMenu.logout')
      )
    )
  return items
}
