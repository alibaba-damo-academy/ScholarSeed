import React, { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Icon } from '../../icons'
import { WEB_SEARCH_PRESENTATION } from '../../activity'
import { Button, Collapsible, CollapsibleContent, CollapsibleTrigger, ScrollArea } from '../ui'
import {
  TOOL_ACTIVITY_DETAIL_INSET_CLASS,
  TOOL_ACTIVITY_LABEL_CLASS,
  TOOL_RUN_STEP_CARET_CLASS,
  TOOL_RUN_STEP_TRIGGER_CLASS,
} from './Execution'

export interface WebRecordResult {
  id: string
  title: string
  url?: string
  site?: string
  publishedDate?: string
  contentType?: string
}

export interface WebSearchRecordProps {
  title: React.ReactNode
  queries: string[]
  page?: string
  pattern?: string
  results: WebRecordResult[]
  showKeywordCount?: boolean
  statusIcon?: React.ReactNode
  statusLabel?: string
  groupOpen?: boolean
  onOpenResult?: (result: WebRecordResult) => Promise<unknown> | void
}

export function WebSearchRecord({
  title,
  queries,
  page,
  pattern,
  results,
  showKeywordCount = true,
  statusIcon,
  statusLabel,
  groupOpen = true,
  onOpenResult,
}: WebSearchRecordProps): React.JSX.Element {
  const { t } = useTranslation('components')
  const resultsId = useId()
  const [expanded, setExpanded] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(true)
  const [opening, setOpening] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const hiddenCount = Math.max(0, results.length - WEB_SEARCH_PRESENTATION.previewCount)
  const displayedResults = expanded
    ? results
    : results.slice(0, WEB_SEARCH_PRESENTATION.previewCount)
  const hasDetails = Boolean(queries.length || page || pattern || results.length)
  const resultCount = t('stream.search.results', { count: results.length })
  const summary = showKeywordCount
    ? t('stream.search.summary', {
        keywords: t('stream.search.keywords', { count: queries.length }),
        results: resultCount,
      })
    : resultCount
  const openResult = async (result: WebRecordResult): Promise<void> => {
    if (!onOpenResult || !result.url || opening !== null) return
    setOpening(result.id)
    setFailed(null)
    try {
      await onOpenResult(result)
    } catch {
      setFailed(result.id)
    } finally {
      setOpening(null)
    }
  }
  return (
    <Collapsible
      open={detailsOpen}
      onOpenChange={setDetailsOpen}
      className="min-w-0 !gap-0 font-[var(--fw-regular)] text-[var(--text-tertiary)]"
    >
      <CollapsibleTrigger asChild>
        <Button
          unstyled
          disabled={!hasDetails}
          tabIndex={groupOpen ? 0 : -1}
          className={`${TOOL_RUN_STEP_TRIGGER_CLASS} ${TOOL_ACTIVITY_LABEL_CLASS} ${
            showKeywordCount
              ? '!min-h-[var(--control-height-sm)] !py-[0px]'
              : '!py-[var(--space-half)]'
          }`}
          data-testid="web-search-node"
        >
          {statusIcon}
          <span className="min-w-0 flex-1 break-words text-[length:var(--font-body-lv1)]">
            {title}
          </span>
          {statusLabel ? <span className="sr-only">{statusLabel}</span> : null}
          {hasDetails ? (
            <span className={TOOL_RUN_STEP_CARET_CLASS}>
              <Icon name="chevron-right" size={12} sw={1.8} />
            </span>
          ) : null}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent
        className={`${TOOL_ACTIVITY_DETAIL_INSET_CLASS} group/record-card min-w-0 !p-0 !pb-[calc(var(--space-2)+var(--space-half))] !bg-transparent !rounded-[var(--radius-6)] !border-[var(--divider-default)] text-[length:var(--font-caption)] !text-[var(--text-tertiary)] leading-[var(--lh-caption)]`}
        data-testid="web-search-step"
      >
        <div
          className="grid min-h-[var(--control-height-lg)] min-w-0 content-center whitespace-normal px-[calc(var(--space-2)+var(--space-half))] py-[var(--space-2)] text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] [overflow-wrap:anywhere]"
          data-testid="web-search-summary"
        >
          {summary}
        </div>
        <ScrollArea
          overlay
          shadow="auto"
          className="!rounded-none before:!bg-[linear-gradient(to_bottom,var(--bg-gray-default),transparent)] after:!bg-[linear-gradient(to_top,var(--bg-gray-default),transparent)] [&>[role=scrollbar]]:pointer-events-none [&>[role=scrollbar]]:opacity-0 group-hover/record-card:[&>[role=scrollbar]]:pointer-events-auto group-hover/record-card:[&>[role=scrollbar]]:opacity-[var(--opacity-full)] [&>[role=scrollbar]:focus-visible]:opacity-[var(--opacity-full)]"
          viewportClassName="max-h-[var(--execution-detail-height)] px-[calc(var(--space-2)+var(--space-half))]"
          viewportProps={{ 'aria-label': summary, tabIndex: groupOpen ? 0 : -1 }}
        >
          <div className="grid min-w-0 gap-[var(--space-1)]">
            {queries.length ? (
              <ul
                className="m-0 grid list-none gap-[var(--space-1)] p-0"
                aria-label={t('stream.search.query')}
              >
                {queries.map((query, index) => (
                  <li
                    key={index}
                    className="flex min-w-0 items-center gap-[var(--space-1)] rounded-[var(--radius-2)] bg-[var(--other-overlay-1)] px-[var(--space-2)] py-[var(--space-1)]"
                  >
                    <Icon
                      name="search"
                      size={12}
                      className="shrink-0 !text-[var(--icon-outline-muted)]"
                    />
                    <span className="min-w-0 truncate">{query}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {page ? (
              <div>
                <span className="text-[var(--text-tertiary)]">{t('stream.search.page')}</span>
                <div className="whitespace-pre-wrap break-all">{page}</div>
              </div>
            ) : null}
            {pattern ? (
              <div>
                <span className="text-[var(--text-tertiary)]">{t('stream.search.pattern')}</span>
                <div className="whitespace-pre-wrap break-words">{pattern}</div>
              </div>
            ) : null}
            {results.length ? (
              <div
                id={resultsId}
                className="grid min-w-0 gap-[var(--space-1)]"
                data-testid="web-search-results"
              >
                {displayedResults.map((result) => (
                  <div key={result.id} className="grid min-w-0 gap-[var(--space-1)]">
                    <div className="flex min-w-0 items-center gap-[var(--space-1)] rounded-[var(--radius-2)] bg-[var(--other-overlay-1)] px-[var(--space-2)] py-[var(--space-1)]">
                      <Icon
                        name="globe"
                        size={12}
                        className="shrink-0 !text-[var(--icon-outline-muted)]"
                      />
                      <Button
                        unstyled
                        type="button"
                        tabIndex={groupOpen ? 0 : -1}
                        disabled={!result.url || !onOpenResult || opening !== null}
                        aria-label={result.title || result.url}
                        onClick={() => void openResult(result)}
                        className="block min-w-0 flex-1 truncate text-left !font-[var(--fw-regular)] text-[var(--text-tertiary)] hover:underline"
                      >
                        {result.title || result.url}
                      </Button>
                      {result.site ? (
                        <span className="max-w-[var(--retrieval-site-width)] shrink-0 truncate text-[var(--text-placeholder)]">
                          {result.site}
                        </span>
                      ) : null}
                    </div>
                    {(result.publishedDate || result.contentType) && (
                      <div className="min-w-0 break-words px-[var(--space-2)] text-[var(--text-secondary)]">
                        {[result.publishedDate, result.contentType].filter(Boolean).join(' · ')}
                      </div>
                    )}
                    {failed === result.id ? (
                      <div role="alert" className="text-[var(--error-text-primary)]">
                        {t('stream.search.openFailed')}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </ScrollArea>
        {hiddenCount > 0 ? (
          <Button
            unstyled
            type="button"
            tabIndex={groupOpen ? 0 : -1}
            aria-expanded={expanded}
            aria-controls={resultsId}
            onClick={() => setExpanded((previous) => !previous)}
            className="mx-[calc(var(--space-2)+var(--space-half))] mt-[var(--space-1)] text-[var(--text-tertiary)] hover:underline focus-visible:underline"
          >
            {expanded
              ? t('stream.search.collapse')
              : t('stream.search.more', { count: hiddenCount })}
          </Button>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  )
}
