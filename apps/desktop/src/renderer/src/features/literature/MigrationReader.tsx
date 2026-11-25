import { lazy, Suspense, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Button, Spinner } from '../../components/ui'
import type { DocumentPanelContext } from '../../contracts/features'
import { documentSelectionInteractionProps } from '../workbench/focus'
import { useDocumentWorkspace, useWorkspaceController } from '../workbench/workspace'
import { literatureDocumentSource, type LiteratureVersionChoice } from './api'
import {
  matchesMigrationReview,
  setMigrationReview,
  showVersionReaderPanel,
  useMigrationReview,
  VERSION_COMPARISON_PANEL,
} from './placement'

const PdfExcerpt = lazy(() => import('../workbench/pdf/Excerpt'))

export function MigrationReviewTitle(): React.JSX.Element {
  const { t } = useTranslation('literature')
  return <>{t('versions.migration.reviewOriginal')}</>
}

export function MigrationReviewPanel({ context }: { context: DocumentPanelContext }): React.JSX.Element | null {
  const { t } = useTranslation('literature')
  const controller = useWorkspaceController()
  const review = useMigrationReview()
  const workspace = useDocumentWorkspace()
  const session = workspace.sessions[context.documentSessionId]
  const selection = session?.selection
  const oldSource = useMemo(
    () => review && literatureDocumentSource(review.literatureId, review.origin),
    [review]
  )
  if (!review || !oldSource || !matchesMigrationReview(context)) return null

  const locator = selection?.locator
  const canUse = selection?.status === 'exact'
    && locator?.kind === 'pdf'
    && selection.revision === session?.revision
    && Boolean(selection.text.trim() && locator.quads.length)

  function returnToList(choice?: LiteratureVersionChoice): void {
    if (!review || !showVersionReaderPanel(controller, review.returnTabId, VERSION_COMPARISON_PANEL))
      return
    setMigrationReview({
      ...review,
      choices: choice ? { ...review.choices, [review.entry.id]: choice } : review.choices,
      phase: 'returning',
    })
  }

  const original = review.entry.original
  return (
    <section
      {...documentSelectionInteractionProps}
      className="grid min-w-0 gap-[var(--vds-space-3)] p-[var(--vds-space-3)]"
      data-testid="literature-migration-reader"
    >
      <h3 className="font-[var(--vds-fw-medium)]">{t('versions.sourcePage', { page: original.page })}</h3>
      <Suspense fallback={<Spinner size="sm" />}>
        <PdfExcerpt
          source={oldSource}
          anchor={original}
          label={t('versions.sourcePage', { page: original.page })}
          unavailable={t('versions.migration.previewUnavailable')}
        />
      </Suspense>
      {original.text && <p className="wrap-anywhere">{original.text}</p>}
      {review.entry.comments.map((comment, index) => (
        <p className="whitespace-pre-wrap wrap-anywhere" key={index}>{comment}</p>
      ))}
      <p>{t('versions.migration.readerHelp')}</p>
      {canUse && selection && (
        <p className="wrap-anywhere text-[var(--vds-text-secondary)]">
          {t('versions.migration.readerSelection', { snippet: selection.text })}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-[var(--vds-space-2)]">
        <Button size="sm" variant="secondary" onClick={() => returnToList()}>
          {t('versions.migration.closeReader')}
        </Button>
        <Button
          size="sm"
          disabled={!canUse}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (canUse && selection && locator?.kind === 'pdf') {
              returnToList({ manual: true, text: selection.text, page: locator.page, quads: locator.quads })
            }
          }}
        >
          {t('versions.migration.useSelection')}
        </Button>
      </div>
    </section>
  )
}
