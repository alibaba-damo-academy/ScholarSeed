import { Maximize2, Minimize2 } from 'lucide-react'
import React, { type ReactNode, type Ref } from 'react'
import { useTranslation } from 'react-i18next'

import { IconButton } from '../../../components/ui'
import { Icon } from '../../../icons'

interface PdfPanelProps {
  ariaLabel: string
  bodyClassName?: string
  bodyRef?: Ref<HTMLDivElement>
  bodyTestId?: string
  children: ReactNode
  closeLabel: string
  expanded: boolean
  floating?: boolean
  footer?: ReactNode
  headerAction?: ReactNode
  headerDivider?: boolean
  headerActionsRef?: Ref<HTMLDivElement>
  headerSeparator?: boolean
  inline?: boolean
  icon: ReactNode
  onClose: () => void
  onToggleExpanded?: () => void
  testId: string
  title: ReactNode
  toolbar?: ReactNode
}

export function PdfPanel({
  ariaLabel,
  bodyClassName = 'min-h-0 flex-1 overflow-auto',
  bodyRef,
  bodyTestId,
  children,
  closeLabel,
  expanded,
  floating = false,
  footer,
  headerAction,
  headerDivider = true,
  headerActionsRef,
  headerSeparator = true,
  icon,
  inline = false,
  onClose,
  onToggleExpanded,
  testId,
  title,
  toolbar,
}: PdfPanelProps): React.JSX.Element {
  const { t } = useTranslation('pdf')
  const floatingClass =
    'vds-pdf-panel absolute top-[var(--vds-space-3)] right-[calc(var(--vds-layout-pdf-rail-width)+var(--vds-space-3))] z-[var(--vds-z-surface-panel)] flex max-h-[var(--vds-layout-pdf-floating-panel-max-height)] w-[var(--vds-layout-pdf-panel-width)] max-w-[var(--vds-layout-pdf-floating-panel-max-width)] min-w-0 flex-col overflow-hidden rounded-[var(--vds-radius-4)] border border-[var(--vds-divider-default)] bg-[var(--vds-bg-white-default)] text-[var(--vds-text-primary)] shadow-[var(--vds-shadow-2-center)]'
  return (
    <aside
      aria-label={ariaLabel}
      className={
        floating ? floatingClass : inline
          ? 'vds-pdf-panel flex h-full min-w-0 flex-col overflow-hidden bg-[var(--vds-bg-white-default)] text-[var(--vds-text-primary)]'
          : `vds-pdf-panel absolute inset-y-0 right-[var(--vds-layout-pdf-rail-width)] z-[var(--vds-z-surface-panel)] flex h-full min-w-0 flex-col overflow-hidden border-l border-[var(--vds-divider-default)] bg-[var(--vds-bg-white-default)] text-[var(--vds-text-primary)] shadow-[var(--vds-shadow-2-left)]${expanded ? ' left-0 max-w-none' : ' w-[var(--vds-layout-pdf-panel-width)] max-w-[calc(100%-var(--vds-layout-pdf-rail-width))]'}`
      }
      data-testid={testId}
      data-pdf-floating-panel={floating || undefined}
    >
      <header
        className={`flex min-h-[var(--vds-workbench-header-height)] items-center justify-between gap-[var(--vds-space-2)] ${headerSeparator ? 'px-[var(--vds-space-3)]' : 'px-[var(--vds-space-4)]'} bg-[var(--vds-surface-muted)] py-[var(--vds-space-2)]${headerDivider && headerSeparator ? ' border-b border-[var(--vds-divider-default)]' : ''}`}
      >
        <div className="flex min-w-0 items-center gap-[var(--vds-space-2)]">
          <span aria-hidden="true" className="shrink-0">
            {icon}
          </span>
          <strong className="truncate">{title}</strong>
          {headerAction}
        </div>
        <div className="flex shrink-0 items-center gap-[var(--vds-space-1)]">
          {headerActionsRef ? <div className="flex items-center" ref={headerActionsRef} /> : null}
          {onToggleExpanded ? (
            <IconButton
              data-testid={`${testId}-toggle-size`}
              label={expanded ? t('reading.shrinkPanel') : t('reading.expandPanel')}
              icon={expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
              size="sm"
              variant="ghostIcon"
              onClick={onToggleExpanded}
            />
          ) : null}
          <IconButton
            label={closeLabel}
            icon={<Icon name="close" size={14} />}
            size="sm"
            variant="ghostIcon"
            onClick={onClose}
          />
        </div>
      </header>
      {toolbar}
      <div className={bodyClassName} data-testid={bodyTestId} ref={bodyRef}>
        {children}
      </div>
      {footer}
    </aside>
  )
}
