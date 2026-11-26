import React from 'react'
import { CircleHelp, MessageCircleQuestion, PanelRightClose, PanelRightOpen, PanelRight, PanelsTopLeft, RefreshCw, RotateCw, Scan } from 'lucide-react'
import { DialogDescription, DialogHeader, DialogTitle, IconButton, Tooltip } from '../src/renderer/src/components/ui'
import { FEEDBACK_SHORTCUT } from '../src/feedback.ts'
import type { PdfeDock } from '../src/pdfe.ts'
import type zh from './locales/zh.json'

const ICON_CLASS = 'size-[var(--vds-icon-8)]'

export function PdfeHeader({ dock, pending, platform, translate, onFeedback, onHelp, onDock, onReload, onScreenshot, onRestart, navigationVisible, onNavigation, children }: {
  dock: PdfeDock
  pending: boolean
  platform: string
  translate: (key: keyof typeof zh) => string
  onFeedback?: () => void
  onHelp: () => void
  onDock: () => void
  onReload: () => void
  onScreenshot?: () => void
  onRestart?: () => void
  navigationVisible?: boolean
  onNavigation?: () => void
  children?: React.ReactNode
}): React.JSX.Element {
  const feedbackShortcut = platform === 'darwin' ? FEEDBACK_SHORTCUT.macLabel : FEEDBACK_SHORTCUT.otherLabel
  return <div className="grid min-w-0 gap-[var(--vds-space-4)]">
    <div className="flex min-w-0 items-center justify-between gap-[var(--vds-space-2)]">
      <DialogHeader className="min-w-0">
        <DialogTitle className="truncate">{translate('title')}</DialogTitle>
        <DialogDescription className="sr-only">{translate('description')}</DialogDescription>
      </DialogHeader>
      <div role="group" aria-label={translate('workbenchActions')} className="ml-auto flex shrink-0 items-center gap-[var(--vds-space-1)] [-webkit-app-region:no-drag] [&_*]:[-webkit-app-region:no-drag]">
        {onFeedback && (
          <Tooltip content={translate('feedbackEntry') + ' · ' + feedbackShortcut} side="bottom" portalled={false}>
            <IconButton variant="ghost" size="sm" data-testid="preview-feedback-entry" label={translate('feedbackEntry')} icon={<MessageCircleQuestion className={ICON_CLASS} />} disabled={pending} onClick={onFeedback} />
          </Tooltip>
        )}
        {children}
        <IconButton variant="ghost" size="sm" label={translate('guide')} icon={<CircleHelp className={ICON_CLASS} />} onClick={onHelp} />
        {onScreenshot && <IconButton variant="ghost" size="sm" label={translate('screenshotMark')} icon={<Scan className={ICON_CLASS} />} disabled={pending} onClick={onScreenshot} />}
        <IconButton variant="ghost" size="sm" data-testid="preview-dock" label={translate(dock === 'docked' ? 'detachWorkbench' : 'dockWorkbench')} icon={dock === 'docked' ? <PanelsTopLeft className={ICON_CLASS} /> : <PanelRight className={ICON_CLASS} />} disabled={pending} onClick={onDock} />
        <IconButton variant="ghost" size="sm" label={translate('reload')} icon={<RefreshCw className={ICON_CLASS} />} disabled={pending} onClick={onReload} />
        {onRestart && <IconButton variant="ghost" size="sm" label={translate('restart')} icon={<RotateCw className={ICON_CLASS} />} disabled={pending} onClick={onRestart} />}
        {onNavigation && <IconButton data-testid="preview-navigation-toggle" variant="ghost" size="sm" label={translate(navigationVisible ? 'navigationCollapse' : 'navigationExpand')} aria-expanded={navigationVisible} icon={navigationVisible ? <PanelRightClose className={ICON_CLASS} /> : <PanelRightOpen className={ICON_CLASS} />} onClick={onNavigation} />}
      </div>
    </div>
  </div>
}
