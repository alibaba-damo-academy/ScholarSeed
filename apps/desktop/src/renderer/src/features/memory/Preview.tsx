import { useTranslation } from 'react-i18next'
import {
  Alert,
  Badge,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogPortal,
  DialogTitle,
} from '../../components/ui'
import { Markdown } from '../../components/primitive/Markdown'
import { MEMORY_DIMENSIONS } from './context'
import type { MemoryFile } from './files'

export function MemoryPreview({
  file,
  onClose,
  nested = false,
  changes = false,
}: {
  file: MemoryFile | null
  onClose(): void
  nested?: boolean
  changes?: boolean
}): React.JSX.Element {
  const { t, i18n } = useTranslation('memory')
  const text =
    file?.text ??
    (file
      ? MEMORY_DIMENSIONS.flatMap((dimension) => {
          const entries = file.entries.filter((entry) => entry.dimension === dimension)
          if (!entries.length) return []
          return [`## ${t(dimension)}`, ...entries.map((entry) => `- ${entry.content}`)]
        }).join('\n\n')
      : '')
  return (
    <Dialog
      open={Boolean(file)}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogPortal>
        <DialogContent
          className={nested ? '!flex !flex-col !z-[var(--vds-z-modal-nested)]' : '!flex !flex-col'}
          overlayClassName={nested ? '!z-[var(--vds-z-modal-nested-overlay)]' : undefined}
          data-testid="memory-file-preview"
        >
          <DialogHeader>
            <DialogTitle>{file?.name}</DialogTitle>
            <DialogDescription className="!text-[length:var(--vds-font-body-lv1)] !leading-[var(--vds-lh-body-lv1)] !font-[var(--vds-fw-regular)]">
              {changes && <span className="block">{t('sessionDescription')}</span>}
              <span className="block break-all">{file?.path}</span>
            </DialogDescription>
          </DialogHeader>
          <div
            className="min-h-0 max-h-[var(--vds-dialog-list-max-height)] overflow-y-auto"
            data-testid="memory-document-content"
          >
            {changes ? (
              <div className="grid gap-[var(--vds-space-4)]">
                {file?.entries.map((entry) => (
                  <article
                    key={entry.id}
                    className="grid gap-[var(--vds-space-2)] border-b border-[var(--vds-divider-default)] pb-[var(--vds-space-3)]"
                    data-testid="memory-change"
                  >
                    <div className="flex flex-wrap items-center gap-[var(--vds-space-2)]">
                      <Badge size="sm" tone="neutral">
                        {t(entry.change)}
                      </Badge>
                      <time
                        dateTime={entry.updatedAt}
                        className="text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-tertiary)]"
                      >
                        {new Intl.DateTimeFormat(i18n.language, {
                          dateStyle: 'short',
                          timeStyle: 'short',
                        }).format(new Date(entry.updatedAt))}
                      </time>
                    </div>
                    {entry.change === 'updated' && (
                      <div data-testid="memory-change-before">
                        <p className="m-0 text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-tertiary)]">
                          {t('previousContent')}
                        </p>
                        <Markdown text={entry.previous ?? t('previousUnavailable')} />
                      </div>
                    )}
                    <div data-testid="memory-change-after">
                      <p className="m-0 text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-tertiary)]">
                        {t('currentContent')}
                      </p>
                      <Markdown text={entry.content} />
                    </div>
                  </article>
                ))}
              </div>
            ) : file?.status === 'unreadable' ? (
              <Alert tone="warning" title={t('fileUnreadable')} />
            ) : (
              <Markdown
                text={text}
                className="![font-family:var(--vds-font-main)] !text-[length:var(--vds-font-body-lv2)] !leading-[var(--vds-lh-body-lv2)] !font-[var(--vds-fw-regular)] [&_.md-h]:!text-[length:var(--vds-font-subhead)] [&_.md-h]:!leading-[var(--vds-lh-subhead)] [&_.md-h]:!font-[var(--vds-fw-medium)] [&_strong]:!font-[var(--vds-fw-medium)]"
              />
            )}
          </div>
        </DialogContent>
      </DialogPortal>
    </Dialog>
  )
}
