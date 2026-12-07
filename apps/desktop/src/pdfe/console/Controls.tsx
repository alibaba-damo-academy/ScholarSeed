import React, { useState } from 'react'
import { Settings2 } from 'lucide-react'
import {
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../web/components/ui'
import {
  PREFERENCE_LANGUAGES,
  PREFERENCE_THEMES,
  type PreferenceLanguage,
  type PreferenceTheme,
} from '../../common/contracts/preferences.ts'
import { isPreviewLoginMode, PREVIEW_LOGIN, type PreviewLoginMode } from '../bridge/accounts.ts'
import type zh from './locales/zh.json'

const SETTINGS_ICON_CLASS = 'size-[var(--icon-8)] shrink-0'

function ControlSelect({
  id,
  label,
  value,
  choices,
  disabled,
  onChange,
}: {
  id: string
  label: string
  value: string
  choices: readonly { id: string; title: string }[]
  disabled: boolean
  onChange: (value: string) => void
}): React.JSX.Element {
  return (
    <div className="grid min-w-0 gap-[var(--space-1)]">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange} disabled={disabled} size="standard">
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="!z-[var(--z-modal-nested-flyout)]">
          {choices.map((choice) => (
            <SelectItem key={choice.id} value={choice.id}>
              {choice.title}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

export function PdfeControls({
  theme,
  language,
  login,
  accountControl,
  pending,
  overlayReady = true,
  translate,
  onTheme,
  onLanguage,
  onLogin,
}: {
  theme: PreferenceTheme
  language: PreferenceLanguage
  login?: PreviewLoginMode
  accountControl: boolean
  pending: boolean
  overlayReady?: boolean
  translate: (key: keyof typeof zh) => string
  onTheme: (value: PreferenceTheme) => void
  onLanguage: (value: PreferenceLanguage) => void
  onLogin: (value: PreviewLoginMode) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const loginTitle = (mode: PreviewLoginMode) =>
    translate(mode === 'ready' ? 'mockLoggedIn' : 'mockLoggedOut')
  const languageTitle = (value: PreferenceLanguage) =>
    translate(value === 'zh' ? 'chinese' : 'english')
  return (
    <Popover open={open} onOpenChange={setOpen} outsidePointerDownCapture>
      <PopoverTrigger asChild>
        <IconButton
          variant="ghost"
          size="sm"
          data-pdfe-overlay={open ? '' : undefined}
          data-testid="preview-settings-toggle"
          label={translate('previewSettings')}
          aria-expanded={open}
          className="shrink-0"
          disabled={pending}
          icon={<Settings2 aria-hidden="true" className={SETTINGS_ICON_CLASS} />}
        />
      </PopoverTrigger>
      {overlayReady && (
        <PopoverContent
          side="bottom"
          align="end"
          data-testid="preview-settings-menu"
          aria-label={translate('previewSettings')}
          className="w-[var(--popover-width-md)] !p-[var(--space-4)] !gap-[var(--space-3)]"
        >
          <h3 className="m-0 text-[length:var(--font-body-lv2)] font-[var(--fw-medium)]">
            {translate('previewSettings')}
          </h3>
          <div
            role="group"
            aria-label={translate('publicControls')}
            className="grid min-w-0 grid-cols-2 gap-[var(--space-2)]"
          >
            {accountControl && (
              <div className="col-span-2 min-w-0">
                <ControlSelect
                  id="preview-login"
                  label={translate('loginState')}
                  value={login ?? ''}
                  choices={PREVIEW_LOGIN.modes.map((id) => ({ id, title: loginTitle(id) }))}
                  disabled={pending || login === undefined}
                  onChange={(value) => {
                    if (isPreviewLoginMode(value)) onLogin(value)
                  }}
                />
              </div>
            )}
            <ControlSelect
              id="preview-theme"
              label={translate('theme')}
              value={theme}
              choices={PREFERENCE_THEMES.map((id) => ({ id, title: translate(id) }))}
              disabled={pending}
              onChange={(value) => {
                if (PREFERENCE_THEMES.includes(value as PreferenceTheme))
                  onTheme(value as PreferenceTheme)
              }}
            />
            <ControlSelect
              id="preview-language"
              label={translate('language')}
              value={language}
              choices={PREFERENCE_LANGUAGES.map((id) => ({ id, title: languageTitle(id) }))}
              disabled={pending}
              onChange={(value) => {
                if (PREFERENCE_LANGUAGES.includes(value as PreferenceLanguage))
                  onLanguage(value as PreferenceLanguage)
              }}
            />
          </div>
        </PopoverContent>
      )}
    </Popover>
  )
}
