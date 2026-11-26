import React, { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Box, MessageSquare, FileText } from 'lucide-react'
import type { Project } from '../../api'
import { ProjectForm } from '../../components/business/ProjectForm'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../components/ui'

/** One welcome-to-project flow, sharing the normal project form and creation API. */
export function Welcome({
  onComplete,
  onSkip,
}: {
  onComplete: (project: Project, attemptId: string) => Promise<void>
  onSkip: () => void
}): React.JSX.Element {
  const { t } = useTranslation('onboarding')
  const [creating, setCreating] = useState(false)
  if (creating)
    return (
      <ProjectForm
        target={{ mode: 'create' }}
        heading={t('home.createTitle')}
        introduction={t('home.createDescription')}
        onClose={onSkip}
        onCancel={() => {
          setCreating(false)
        }}
        onDone={async (_message, project, attemptId) => {
          if (!project || !attemptId) throw new Error('onboarding_project_missing')
          await onComplete(project, attemptId)
        }}
        footerLeading={(formBusy) => (
          <Button variant="ghost" disabled={formBusy} onClick={onSkip}>
            {t('home.skipGuide')}
          </Button>
        )}
      />
    )
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onSkip()
      }}
    >
      <DialogContent
        hideCloseButton
        data-ob="guide-home"
        aria-label={t('home.title')}
        className="!z-[var(--z-modal)] !w-[var(--onboarding-welcome-width)] !max-w-none max-h-[var(--onboarding-card-height)] overflow-y-auto !rounded-[var(--radius-8)] !p-[var(--space-6)]"
        overlayClassName="!z-[var(--z-overlay)]"
      >
        <DialogHeader>
          <DialogTitle>{t('home.title')}</DialogTitle>
          <DialogDescription>{t('home.introduction')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-[var(--space-3)]">
          {(
            [
              { titleKey: 'home.projectTitle', bodyKey: 'home.projectBody', Icon: Box },
              { titleKey: 'home.taskTitle', bodyKey: 'home.taskBody', Icon: MessageSquare },
              { titleKey: 'home.outputTitle', bodyKey: 'home.outputBody', Icon: FileText },
            ] as const
          ).map(({ titleKey, bodyKey, Icon }) => (
            <div
              key={titleKey}
              className="flex items-start gap-[var(--space-3)] rounded-[var(--radius-4)] bg-[var(--surface-muted)] p-[var(--space-3)]"
            >
              <span
                aria-hidden
                className="grid size-[var(--space-8)] shrink-0 place-items-center rounded-[var(--radius-4)] bg-[var(--brand-light-bg-default)] text-[var(--brand-text-primary)]"
              >
                <Icon className="size-[var(--icon-8)]" />
              </span>
              <div className="grid gap-[var(--space-1)]">
                <strong>{t(titleKey)}</strong>
                <p className="m-0 text-[length:var(--font-body-lv2)] leading-[var(--lh-body-lv2)] text-[var(--text-secondary)]">
                  {t(bodyKey)}
                </p>
              </div>
            </div>
          ))}
        </div>
        <div className="mt-[var(--space-2)] flex flex-wrap items-center justify-between gap-[var(--space-3)]">
          <Button variant="ghost" onClick={onSkip}>
            {t('home.skipGuide')}
          </Button>
          <Button data-ob="guide-start-project" onClick={() => setCreating(true)}>
            {t('home.createTitle')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
