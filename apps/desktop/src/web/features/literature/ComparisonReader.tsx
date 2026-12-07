import React, { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '../../components/ui'
import type { DocumentPanelContext } from '../../contracts/features'
import { useWorkspaceController } from '../workbench/workspace'
import { setVersionComparison, useVersionComparison } from './placement'
import { PreviewPointTitle } from './Preview'

export function VersionComparisonTitle(): React.JSX.Element {
  const { t } = useTranslation('literature')
  return <>{t('versions.comparison.points')}</>
}

export function VersionComparisonPanel({ context }: { context: DocumentPanelContext }) {
  const { t } = useTranslation('literature')
  const workspace = useWorkspaceController()
  const comparison = useVersionComparison()
  const [locationStatus, setLocationStatus] = useState<'noPassages' | 'unavailable' | null>(null)
  if (!comparison || context.tabId !== comparison.revisedTab) return null

  const { originalTab, revisedTab, selected, summary } = comparison
  const points = summary.sections ?? []
  return (
    <section
      className="grid min-w-0 gap-[var(--space-3)] p-[var(--space-3)]"
      data-testid="literature-comparison-points"
    >
      {points.length === 0 && (
        <p>
          {t(
            summary.state === 'changed'
              ? 'versions.summary.generationFailed'
              : summary.state === 'unchanged'
                ? 'versions.summary.unchanged'
                : 'versions.summary.unavailable'
          )}
        </p>
      )}
      <ol className="grid min-w-0 list-decimal gap-[var(--space-2)] pl-[var(--space-5)]">
        {points.map(({ title, sentences, category, sources }, index) => {
          const active = selected === index
          return (
            <li key={title} className="min-w-0">
              <Button
                variant={active ? 'secondary' : 'ghost'}
                size="sm"
                className="h-auto w-full min-w-0 justify-start text-left wrap-anywhere whitespace-normal! [&_span]:whitespace-normal!"
                aria-pressed={active}
                onClick={() => {
                  setVersionComparison({ ...comparison, selected: index })
                  const original = sources?.original
                  const updated = sources?.updated
                  if (!original && !updated) {
                    setLocationStatus('noPassages')
                    return
                  }
                  const oldOk =
                    !original ||
                    workspace.revealPdfPassage(originalTab, {
                      ...original,
                      sourceRevision: summary.revisions?.original,
                    })
                  const newOk =
                    !updated ||
                    workspace.revealPdfPassage(revisedTab, {
                      ...updated,
                      sourceRevision: summary.revisions?.updated,
                    })
                  setLocationStatus(oldOk && newOk ? null : 'unavailable')
                }}
              >
                <span className="grid min-w-0 gap-[var(--space-1)]">
                  <PreviewPointTitle title={title} category={category} />
                  <span className="text-[var(--text-secondary)]">{sentences[0]}</span>
                </span>
              </Button>
            </li>
          )
        })}
      </ol>
      {locationStatus && (
        <p role="status">
          {locationStatus === 'noPassages'
            ? t('versions.comparison.noPassages')
            : t('versions.comparison.unavailable')}
        </p>
      )}
    </section>
  )
}
