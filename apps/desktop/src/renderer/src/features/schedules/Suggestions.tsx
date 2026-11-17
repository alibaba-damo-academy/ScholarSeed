import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  BookOpenCheck,
  ChevronLeft,
  ChevronRight,
  Clock,
  FolderArchive,
  FolderClock,
  MessageCircleHeart,
  Newspaper,
  RefreshCw,
} from 'lucide-react'
import {
  Alert,
  Button,
  Card,
  IconButton,
  PageSection,
  Spinner,
  Tag,
  Tooltip,
} from '../../components/ui'
import type { Project } from '../../api'
import { useApp } from '../../store'
import { listProjectFiles } from '../project/api'
import { listLiteratures } from '../literature/api'
import { scheduleCadence, scheduleLabels } from './labels'
import type { Schedule } from './model'
import {
  RECOMMENDATION_PAPER_LIMIT,
  RECOMMENDATION_PAGE_SIZE,
  RECOMMENDATION_WIDE_WIDTH,
  FIXED_RECOMMENDATIONS,
  recommendationDraft,
  recommendationPage,
  recommendationSources,
  type RecommendationEvidence,
} from './recommendations'

const ICON = 'size-[var(--vds-icon-8)] shrink-0'

export function Suggestions({
  project,
  excludedSessions,
  onChoose,
}: {
  project: Project
  excludedSessions: ReadonlySet<string>
  onChoose: (draft: Schedule) => void
}): React.JSX.Element {
  const { t } = useTranslation('schedules')
  const { state } = useApp()
  const [evidence, setEvidence] = useState<Omit<RecommendationEvidence, 'sessions'> | null>(null)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const [page, setPage] = useState(0)
  const refresh = (): void => {
    setEvidence(null)
    setFailed(false)
    setPage(0)
    setRefreshing(true)
    setRefreshVersion((current) => current + 1)
    setRetry((current) => current + 1)
  }
  const heading = useRef<HTMLSpanElement>(null)
  const [pageSize, setPageSize] = useState(RECOMMENDATION_PAGE_SIZE)
  useEffect(() => {
    const element = heading.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      setPageSize(
        entry.contentRect.width >= RECOMMENDATION_WIDE_WIDTH ? RECOMMENDATION_PAGE_SIZE : 1
      )
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    setEvidence(null)
    setFailed(false)
    void Promise.all([
      listProjectFiles(project.id, controller.signal),
      listLiteratures(
        {
          project_id: project.id,
          sort: 'updated_at',
          order: 'desc',
          page: 1,
          page_size: RECOMMENDATION_PAPER_LIMIT,
        },
        controller.signal
      ),
    ])
      .then(([files, papers]) => {
        if (controller.signal.aborted) return
        if (!files) {
          setFailed(true)
          setRefreshing(false)
          return
        }
        setEvidence({ files, papers: papers.items })
        setRefreshing(false)
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setFailed(true)
          setRefreshing(false)
        }
      })
    return () => controller.abort()
  }, [project.id, state.resourceRevision, retry])
  const sources = useMemo(() => {
    const items = evidence
      ? recommendationSources(project, { ...evidence, sessions: state.sessions }, excludedSessions)
      : []
    if (!items.length) return items
    const offset = refreshVersion % items.length
    return [...items.slice(offset), ...items.slice(0, offset)]
  }, [
    project.path,
    project.description,
    evidence,
    state.sessions,
    excludedSessions,
    refreshVersion,
  ])
  const fingerprint = sources.map((source) => `${source.id}:${source.title}`).join('\n')
  useEffect(() => setPage(0), [fingerprint, pageSize])
  const examples = scheduleLabels(t).examples
  const copy = {
    paper: {
      name: t('recommendations.paper.name'),
      description: t('recommendations.paper.description'),
    },
    file: {
      name: t('recommendations.file.name'),
      description: t('recommendations.file.description'),
    },
    session: {
      name: t('recommendations.session.name'),
      description: t('recommendations.session.description'),
    },
    project: {
      name: t('recommendations.project.name'),
      description: t('recommendations.project.description'),
    },
  }
  const sourceIcons = {
    paper: BookOpenCheck,
    file: FolderClock,
    session: MessageCircleHeart,
    project: Newspaper,
  } as const
  const fixedIcons = {
    papers: BookOpenCheck,
    report: Newspaper,
    files: FolderArchive,
  } as const
  const cards: {
    id: string
    name: string
    description: string
    draft: Schedule
    Icon: (typeof sourceIcons)[keyof typeof sourceIcons]
  }[] = [
    ...sources.map((source) => {
      const details = copy[source.kind]
      const reference = source.reference
      const prompts = {
        paper: () => t('recommendations.paper.prompt', { reference }),
        file: () => t('recommendations.file.prompt', { reference }),
        session: () => t('recommendations.session.prompt', { reference }),
        project: () => t('recommendations.project.prompt', { reference }),
      }
      return {
        id: source.id,
        name: t('recommendations.named', { action: details.name, topic: source.title }),
        description: details.description,
        Icon: sourceIcons[source.kind],
        draft: recommendationDraft(source.kind, {
          name: t('recommendations.named', { action: details.name, topic: source.title }),
          prompt: prompts[source.kind](),
        }),
      }
    }),
    ...FIXED_RECOMMENDATIONS.map(({ example, kind }) => ({
      id: example,
      ...examples[example],
      Icon: fixedIcons[example],
      draft: recommendationDraft(kind, examples[example]),
    })),
  ]
  const visible = recommendationPage(cards, page, pageSize)
  return (
    <PageSection
      className="shrink-0 !gap-[var(--vds-space-4)]"
      title={
        <span ref={heading} className="flex items-center justify-between gap-[var(--vds-space-3)]">
          <span>{t('examplesTitle')}</span>
          {evidence && visible.total > 1 && (
            <span className="flex items-center gap-[var(--vds-space-2)]">
              <span aria-live="polite" className="sr-only">
                {t('recommendations.page', { current: visible.index + 1, total: visible.total })}
              </span>
              <IconButton
                size="sm"
                variant="outline"
                label={t('recommendations.previous')}
                icon={<ChevronLeft />}
                disabled={visible.index === 0}
                onClick={() => setPage(visible.index - 1)}
              />
              <IconButton
                size="sm"
                variant="outline"
                label={t('recommendations.next')}
                icon={<ChevronRight />}
                disabled={visible.index === visible.total - 1}
                onClick={() => setPage(visible.index + 1)}
              />
            </span>
          )}
        </span>
      }
    >
      {failed ? (
        <Alert
          tone="error"
          action={
            <Button variant="ghost" size="sm" onClick={refresh}>
              {t('retry')}
            </Button>
          }
        >
          {t('recommendations.failed')}
        </Alert>
      ) : !evidence ? (
        <div
          role="status"
          className="flex items-center gap-[var(--vds-space-2)] text-[var(--vds-text-secondary)]"
        >
          <Spinner />
          {t('recommendations.loading')}
        </div>
      ) : (
        <>
          <div
            className={
              pageSize === 1
                ? 'grid grid-cols-1 gap-[var(--vds-space-4)]'
                : 'grid grid-cols-3 gap-[var(--vds-space-4)]'
            }
          >
            {visible.items.map((card) => (
              <Card
                key={card.id}
                className="min-w-0 !border-dashed !bg-transparent !px-[var(--vds-space-4)] !py-[var(--vds-space-3)] !shadow-none"
                data-testid="schedule-recommendation"
                data-recommendation-id={card.id}
              >
                <Button
                  variant="ghost"
                  className="!h-auto h-full w-full !justify-start !whitespace-normal !p-0 !text-start"
                  onClick={() => onChoose(card.draft)}
                >
                  <span className="flex h-full min-w-0 flex-col gap-[var(--vds-space-2)]">
                    <card.Icon
                      aria-hidden="true"
                      className="my-[var(--vds-space-1)] size-[var(--vds-icon-8)] shrink-0 text-[var(--vds-text-secondary)]"
                    />
                    <strong className="line-clamp-1 text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] font-[var(--vds-fw-medium)] text-[var(--vds-text-primary)]">
                      {card.name}
                    </strong>
                    <span className="line-clamp-2 text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] font-[var(--vds-fw-regular)] text-[var(--vds-text-secondary)]">
                      {card.description}
                    </span>
                    <span className="mt-auto grid min-w-0 gap-[var(--vds-space-2)] text-[length:var(--vds-font-caption)] leading-[var(--vds-lh-caption)] font-[var(--vds-fw-regular)] text-[var(--vds-text-tertiary)]">
                      <Tag variant="secondary" size="small" className="w-fit">
                        <span className="flex items-center gap-[var(--vds-space-1)]">
                          <Clock aria-hidden="true" className={ICON} />
                          {scheduleCadence(card.draft, t)}
                        </span>
                      </Tag>
                    </span>
                  </span>
                </Button>
              </Card>
            ))}
          </div>
          <div className="mt-[var(--vds-space-3)] flex justify-end">
            <Tooltip content={t('recommendations.refresh')} side="top">
              <Button
                variant="ghost"
                size="sm"
                icon={<RefreshCw />}
                loading={refreshing}
                disabled={refreshing}
                onClick={refresh}
              >
                {t('recommendations.refresh')}
              </Button>
            </Tooltip>
          </div>
        </>
      )}
    </PageSection>
  )
}
