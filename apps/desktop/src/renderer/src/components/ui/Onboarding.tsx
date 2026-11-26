import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from './Button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './Dialog'

export interface OnboardingDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  closable?: boolean
  kind?: 'welcome' | 'feature'
  title: string
  description: string
  visual?: ReactNode
  step?: { current: number; total: number }
  actionLabel: string
  skipLabel?: string
  onAction: () => void
  onSkip?: () => void
}

/** Presentation only; the consumer owns progress, content and completion. */
export function OnboardingDialog({
  open,
  onOpenChange,
  closable = true,
  kind = 'welcome',
  title,
  description,
  visual,
  step,
  actionLabel,
  skipLabel,
  onAction,
  onSkip,
}: OnboardingDialogProps): ReactNode {
  const { t } = useTranslation('ui')
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next || closable) onOpenChange(next)
      }}
    >
      <DialogContent
        aria-label={title}
        hideCloseButton={!closable}
        className="w-[var(--vds-dialog-responsive-lg)]"
      >
        <div
          className={
            kind === 'feature' && visual
              ? 'grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-stretch gap-[var(--vds-space-5)] max-[640px]:grid-cols-1'
              : 'grid gap-[var(--vds-space-5)]'
          }
        >
          {visual}
          <div className="flex min-w-0 flex-col gap-[var(--vds-space-5)]">
            <DialogHeader className={kind === 'welcome' ? 'text-center' : undefined}>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>{description}</DialogDescription>
            </DialogHeader>
            <DialogFooter
              className={`mt-auto items-center ${kind === 'welcome' && !step && !skipLabel ? '!justify-center' : ''}`}
            >
              {step && (
                <span
                  role="status"
                  aria-label={t('onboarding.progress', {
                    current: step.current,
                    total: step.total,
                  })}
                  className="mr-auto text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-tertiary)]"
                >
                  {kind === 'welcome' ? (
                    <span aria-hidden className="flex gap-[var(--vds-space-1)]">
                      {Array.from({ length: step.total }, (_, index) => (
                        <span
                          key={index}
                          className={`h-[var(--vds-space-1)] rounded-[var(--vds-radius-circle)] ${index + 1 === step.current ? 'w-[var(--vds-space-4)] bg-[var(--vds-brand-bg-default)]' : 'w-[var(--vds-space-1)] bg-[var(--vds-divider-default)]'}`}
                        />
                      ))}
                    </span>
                  ) : (
                    `${step.current}/${step.total}`
                  )}
                </span>
              )}
              {skipLabel && onSkip && (
                <Button variant="ghost" onClick={onSkip}>
                  {skipLabel}
                </Button>
              )}
              <Button onClick={onAction}>{actionLabel}</Button>
            </DialogFooter>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
