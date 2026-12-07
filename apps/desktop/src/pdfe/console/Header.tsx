import React, { useRef } from 'react'
import {
  CircleHelp,
  Grip,
  MessageCircleQuestion,
  PanelRightClose,
  PanelRightOpen,
  PanelRight,
  PanelsTopLeft,
  RefreshCw,
  RotateCw,
  Scan,
} from 'lucide-react'
import {
  DialogDescription,
  DialogHeader,
  DialogTitle,
  IconButton,
  Tooltip,
} from '../../web/components/ui'
import { FEEDBACK_SHORTCUT } from '../../common/contracts/feedback.ts'
import { PDFE_DOCK_STEP, type PdfeDock, type PdfeToolbarPosition } from '../../common/contracts/pdfe.ts'
import type zh from './locales/zh.json'

const ICON_CLASS = 'size-[var(--icon-8)]'
const TOOLBAR_KEY_OFFSETS: Partial<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-PDFE_DOCK_STEP, 0],
  ArrowRight: [PDFE_DOCK_STEP, 0],
  ArrowUp: [0, -PDFE_DOCK_STEP],
  ArrowDown: [0, PDFE_DOCK_STEP],
}

export function PdfeHeader({
  dock,
  pending,
  platform,
  translate,
  onFeedback,
  onHelp,
  onDock,
  onReload,
  onScreenshot,
  onRestart,
  navigationVisible,
  onNavigation,
  toolbar,
  onMove,
  children,
}: {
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
  toolbar?: PdfeToolbarPosition
  onMove?: (x: number, y: number) => void
  children?: React.ReactNode
}): React.JSX.Element {
  const feedbackShortcut =
    platform === 'darwin' ? FEEDBACK_SHORTCUT.macLabel : FEEDBACK_SHORTCUT.otherLabel
  const drag = useRef<{ id: number; x: number; y: number } | null>(null)
  const move = (event: React.PointerEvent<HTMLButtonElement>): void => {
    const start = drag.current
    if (start?.id === event.pointerId) onMove?.(start.x + event.screenX, start.y + event.screenY)
  }
  return (
    <div className="grid min-w-0 gap-[var(--space-4)]">
      <div className="flex min-w-0 items-center justify-between gap-[var(--space-2)]">
        {toolbar && onMove && (
          <IconButton
            data-testid="preview-toolbar-grip"
            variant="ghost"
            size="sm"
            label={translate('moveWorkbench')}
            icon={<Grip className={ICON_CLASS} />}
            className="shrink-0 !cursor-grab active:!cursor-grabbing touch-none select-none [-webkit-app-region:no-drag]"
            onPointerDown={(event) => {
              if (event.button !== 0 || !event.isPrimary) return
              event.currentTarget.setPointerCapture(event.pointerId)
              drag.current = {
                id: event.pointerId,
                x: toolbar.x - event.screenX,
                y: toolbar.y - event.screenY,
              }
            }}
            onPointerMove={move}
            onPointerUp={move}
            onLostPointerCapture={() => {
              drag.current = null
            }}
            onKeyDown={(event) => {
              const offset = TOOLBAR_KEY_OFFSETS[event.key]
              if (!offset) return
              event.preventDefault()
              onMove(toolbar.x + offset[0], toolbar.y + offset[1])
            }}
          />
        )}
        <DialogHeader className="min-w-0">
          <DialogTitle
            className={
              toolbar
                ? 'truncate !text-[length:var(--font-body-lv2)] !leading-[var(--lh-body-lv2)]'
                : 'truncate'
            }
          >
            {translate('title')}
          </DialogTitle>
          <DialogDescription className="sr-only">{translate('description')}</DialogDescription>
        </DialogHeader>
        <div
          role="group"
          aria-label={translate('workbenchActions')}
          className="ml-auto flex shrink-0 items-center gap-[var(--space-1)] [-webkit-app-region:no-drag] [&_*]:[-webkit-app-region:no-drag]"
        >
          {onFeedback && (
            <Tooltip
              content={translate('feedbackEntry') + ' · ' + feedbackShortcut}
              side="bottom"
              portalled={false}
            >
              <IconButton
                variant="ghost"
                size="sm"
                data-testid="preview-feedback-entry"
                label={translate('feedbackEntry')}
                icon={<MessageCircleQuestion className={ICON_CLASS} />}
                disabled={pending}
                onClick={onFeedback}
              />
            </Tooltip>
          )}
          {children}
          <IconButton
            variant="ghost"
            size="sm"
            label={translate('guide')}
            icon={<CircleHelp className={ICON_CLASS} />}
            onClick={onHelp}
          />
          {onScreenshot && (
            <IconButton
              variant="ghost"
              size="sm"
              label={translate('screenshotMark')}
              icon={<Scan className={ICON_CLASS} />}
              disabled={pending}
              onClick={onScreenshot}
            />
          )}
          <IconButton
            variant="ghost"
            size="sm"
            data-testid="preview-dock"
            label={translate(dock === 'docked' ? 'detachWorkbench' : 'dockWorkbench')}
            icon={
              dock === 'docked' ? (
                <PanelsTopLeft className={ICON_CLASS} />
              ) : (
                <PanelRight className={ICON_CLASS} />
              )
            }
            disabled={pending}
            onClick={onDock}
          />
          <IconButton
            variant="ghost"
            size="sm"
            label={translate('reload')}
            icon={<RefreshCw className={ICON_CLASS} />}
            disabled={pending}
            onClick={onReload}
          />
          {onRestart && (
            <IconButton
              variant="ghost"
              size="sm"
              label={translate('restart')}
              icon={<RotateCw className={ICON_CLASS} />}
              disabled={pending}
              onClick={onRestart}
            />
          )}
          {onNavigation && (
            <IconButton
              data-testid="preview-navigation-toggle"
              variant="ghost"
              size="sm"
              label={translate(navigationVisible ? 'navigationCollapse' : 'navigationExpand')}
              aria-expanded={navigationVisible}
              icon={
                navigationVisible ? (
                  <PanelRightClose className={ICON_CLASS} />
                ) : (
                  <PanelRightOpen className={ICON_CLASS} />
                )
              }
              onClick={onNavigation}
            />
          )}
        </div>
      </div>
    </div>
  )
}
