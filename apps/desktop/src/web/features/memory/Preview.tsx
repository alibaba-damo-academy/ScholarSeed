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
  ScrollArea,
} from '../../components/ui'
import { Markdown, MARKDOWN_DOCUMENT_CLASS_NAME } from '../../components/primitive/Markdown'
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
          headerLayout="aligned"
          className={`!flex !flex-col !gap-[var(--space-3)] ${nested ? '!z-[var(--z-modal-nested)]' : ''}`}
          overlayClassName={nested ? '!z-[var(--z-modal-nested-overlay)]' : undefined}
          data-testid="memory-file-preview"
        >
          <div className="flex min-w-0 shrink-0 flex-col gap-[var(--space-1)]">
            <DialogHeader className="!text-left">
              <DialogTitle className="[overflow-wrap:anywhere]">{file?.name}</DialogTitle>
            </DialogHeader>
            <DialogDescription className="!text-[length:var(--font-body-lv1)] !leading-[var(--lh-body-lv1)] !font-[var(--fw-regular)] !text-[var(--text-tertiary)]">
              {changes && <span className="block">{t('sessionDescription')}</span>}
              {file && (
                <span className="block break-all">
                  {t('filePath', { path: file.path, interpolation: { escapeValue: false } })}
                </span>
              )}
            </DialogDescription>
          </div>
          <ScrollArea
            overlay
            overlayScrollOnly
            className={`${MARKDOWN_DOCUMENT_CLASS_NAME} flex max-h-[var(--dialog-list-max-height)] flex-col !overflow-hidden !p-0`}
            viewportClassName="!min-h-0 flex-1 p-[var(--space-4)]"
            data-testid="memory-document-content"
          >
            {changes ? (
              <div className="grid gap-[var(--space-4)]">
                {file?.entries.map((entry) => (
                  <article
                    key={entry.id}
                    className="grid gap-[var(--space-2)] border-b border-[var(--divider-default)] pb-[var(--space-3)]"
                    data-testid="memory-change"
                  >
                    <div className="flex flex-wrap items-center gap-[var(--space-2)]">
                      <Badge size="sm" tone="neutral">
                        {t(entry.change)}
                      </Badge>
                      <time
                        dateTime={entry.updatedAt}
                        className="text-[length:var(--font-body-lv1)] text-[var(--text-tertiary)]"
                      >
                        {new Intl.DateTimeFormat(i18n.language, {
                          dateStyle: 'short',
                          timeStyle: 'short',
                        }).format(new Date(entry.updatedAt))}
                      </time>
                    </div>
                    {entry.change === 'updated' && (
                      <div data-testid="memory-change-before">
                        <p className="m-0 text-[length:var(--font-body-lv1)] text-[var(--text-tertiary)]">
                          {t('previousContent')}
                        </p>
                        <Markdown text={entry.previous ?? t('previousUnavailable')} />
                      </div>
                    )}
                    <div data-testid="memory-change-after">
                      <p className="m-0 text-[length:var(--font-body-lv1)] text-[var(--text-tertiary)]">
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
              <Markdown text={text} />
            )}
          </ScrollArea>
        </DialogContent>
      </DialogPortal>
    </Dialog>
  )
}
