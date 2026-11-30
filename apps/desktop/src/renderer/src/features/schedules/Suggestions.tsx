import React, { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpenCheck, FolderArchive, NotebookPen, Plus, Timer } from 'lucide-react'
import { Card, EllipsisText, IconButton, PageSection, Tag, Tooltip } from '../../components/ui'
import { scheduleCadence, scheduleLabels } from './labels'
import type { Schedule } from './model'
import {
  FIXED_RECOMMENDATIONS,
  RECOMMENDATION_WIDE_WIDTH,
  recommendationDraft,
} from './recommendations'

export function Suggestions({
  onChoose,
}: {
  onChoose: (draft: Schedule) => void
}): React.JSX.Element {
  const { t } = useTranslation('schedules')
  const section = useRef<HTMLElement>(null)
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const element = section.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      setWide(entry.contentRect.width >= RECOMMENDATION_WIDE_WIDTH)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const examples = scheduleLabels(t).examples
  const icons = { papers: BookOpenCheck, report: NotebookPen, files: FolderArchive } as const
  const cards = FIXED_RECOMMENDATIONS.map(({ example, kind }) => ({
    id: example,
    ...examples[example],
    Icon: icons[example],
    draft: recommendationDraft(kind, examples[example]),
  }))
  return (
    <PageSection
      ref={section}
      aria-label={t('examplesTitle')}
      className="shrink-0 !gap-[var(--space-3)]"
    >
      <div
        className={
          wide ? 'grid grid-cols-3 gap-[var(--space-4)]' : 'grid grid-cols-1 gap-[var(--space-4)]'
        }
      >
        {cards.map((card) => (
          <Card
            key={card.id}
            className="group relative flex cursor-pointer min-w-0 flex-col gap-[var(--space-3)] !rounded-[var(--radius-6)] !border-dashed !bg-transparent !px-[var(--space-4)] !py-[var(--space-3)] !shadow-none hover:!bg-[var(--other-overlay-1)] focus-within:!bg-[var(--other-overlay-1)]"
            data-testid="schedule-recommendation"
            data-recommendation-id={card.id}
            onClick={(event) => {
              if (event.target instanceof Element && !event.target.closest('button')) {
                onChoose(card.draft)
              }
            }}
          >
            <div className="flex min-w-0 flex-col gap-[var(--space-2)]">
              <div className="flex h-[var(--control-height-xs)] items-center justify-between">
                <card.Icon
                  aria-hidden="true"
                  className="size-[var(--icon-8)] shrink-0 text-[var(--icon-outline-default)] [stroke-width:var(--schedule-recommendation-icon-stroke)]!"
                />
                <Tooltip
                  content={t('createTooltip')}
                  portalled
                  side="top"
                  className="!absolute top-[var(--space-3)] right-[var(--space-4)]"
                >
                  <IconButton
                    variant="outline"
                    size="sm"
                    icon={<Plus aria-hidden="true" />}
                    label={`${t('createTooltip')} · ${card.name}`}
                    title={undefined}
                    className="!text-[var(--icon-outline-default)] group-[:not(:hover):not(:focus-within)]:opacity-0"
                    onClick={() => onChoose(card.draft)}
                  />
                </Tooltip>
              </div>
              <strong className="text-[length:var(--font-body-lv2)] leading-[var(--lh-body-lv2)] font-[var(--fw-medium)] text-[var(--text-primary)]">
                <EllipsisText tooltipPortalled>{card.name}</EllipsisText>
              </strong>
              <EllipsisText
                multiline
                tooltipPortalled
                wrapperClassName="!w-full"
                className="line-clamp-2 min-h-[calc(2*var(--lh-body-lv1))] break-words text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] font-[var(--fw-regular)] text-[var(--text-tertiary)]"
              >
                {card.description}
              </EllipsisText>
            </div>
            <div className="mt-auto flex min-h-[var(--lh-body-lv2)] items-center">
              <Tag
                tone="neutral"
                size="small"
                className="!border-transparent !bg-[var(--bg-gray-default-transparent)] !font-[var(--fw-regular)]"
              >
                <span className="flex items-center gap-[var(--space-1)]">
                  <Timer
                    strokeWidth={1.5}
                    aria-hidden="true"
                    className="size-[length:var(--font-caption)] shrink-0"
                  />
                  <EllipsisText tooltipPortalled>{scheduleCadence(card.draft, t)}</EllipsisText>
                </span>
              </Tag>
            </div>
          </Card>
        ))}
      </div>
    </PageSection>
  )
}
