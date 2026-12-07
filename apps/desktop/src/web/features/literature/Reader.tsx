import React, { useId, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronDown,
  Quote,
  MessageCircle,
  Tags,
  Play,
  ChevronLeft,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  Badge,
  Button,
  Card,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  EmptyState,
  IconButton,
  EllipsisText,
  Link,
  Divider,
  PageBody,
  Tooltip,
} from '../../components/ui'
import {
  paperIdentifier,
  paperText,
  paperOriginalUrl,
  referencePaper,
  relatedEntries,
  TOPIC_LABELS,
  type CuratedPaper,
  type CitationStatistics,
} from './recommendations'
import type { LiteratureSearchPaper } from '../../contracts/literature'

// Interpretation and section navigation are deferred from this iteration.
const SHOW_EXTENDED_READING = false

const META =
  'text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] font-[var(--fw-regular)] text-[var(--text-tertiary)]'
const SECONDARY = 'text-[var(--text-secondary)]'
const MODULE =
  'flex flex-col gap-[var(--space-3)] !border-0 !bg-transparent !p-0 !shadow-none scroll-mt-[var(--space-4)]'
const HEADING =
  'm-0 flex min-h-[var(--space-8)] items-center gap-[var(--space-2)] !font-[family-name:var(--font-serif)] !text-[length:var(--font-subhead)] !leading-[var(--lh-subhead)] !font-[var(--fw-medium)] !text-[var(--text-primary)]'
const CITATION_ACTION =
  'col-start-2 row-start-1 -my-[var(--space-half)] hidden shrink-0 items-start group-hover/citation:flex group-focus-within/citation:flex has-[[aria-expanded=true]]:flex [@media(hover:none)]:flex'

export function CitationCount({
  statistics,
}: {
  statistics?: CitationStatistics
}): React.JSX.Element | null {
  const { t } = useTranslation('literature')
  if (!statistics) return null
  return (
    <p className={`pointer-events-auto relative col-span-2 m-0 ${META}`}>
      <Tooltip
        portalled
        side="top"
        content={
          t('discovery.prototype.citationDetails', { ...statistics }) +
          (statistics.simulated ? ` (${t('discovery.prototype.simulated')})` : '')
        }
      >
        <span
          tabIndex={0}
          aria-label={t('discovery.prototype.citationStatistics', { count: statistics.count })}
          className="inline-flex items-center gap-[var(--space-1)]"
        >
          <Quote className="size-[var(--icon-6)]" aria-hidden="true" />
          {t('discovery.prototype.citationStatistics', { count: statistics.count })}
        </span>
      </Tooltip>
    </p>
  )
}

export function PaperSignal({
  paper,
  compact = false,
}: {
  paper: CuratedPaper
  compact?: boolean
}): React.JSX.Element {
  const { i18n } = useTranslation('literature')
  const language = i18n.resolvedLanguage?.startsWith('zh') ? 'zh' : 'en'
  const metric = paper.metrics[0]
  return metric ? (
    <div
      className={
        compact
          ? 'flex items-baseline gap-[var(--discovery-tight-gap)] rounded-[var(--radius-4)] border border-[var(--divider-default)] bg-[var(--bg-gray-default)] px-[var(--space-3)] py-[var(--discovery-tight-gap)]'
          : 'flex flex-col gap-[var(--space-2)]'
      }
    >
      <strong
        className={
          compact
            ? 'whitespace-nowrap text-[length:var(--discovery-compact-metric)] font-[var(--fw-medium)] text-[var(--brand-text-primary)]'
            : 'text-[length:var(--discovery-metric)] leading-[var(--discovery-metric-line)] font-[var(--fw-medium)]'
        }
      >
        {language === 'en' ? metric.valueEn || metric.value : metric.value}
      </strong>
      <span
        className={
          compact
            ? 'text-[length:var(--discovery-caption)] leading-[var(--discovery-hero-line)] text-[var(--text-secondary)]'
            : 'text-[length:var(--discovery-abstract-size)] text-[var(--text-secondary)]'
        }
      >
        {metric[language]}
      </span>
      {!compact && (
        <>
          <span className="text-[length:var(--discovery-caption)] text-[var(--text-tertiary)]">
            {language === 'en' ? metric.sourceEn : metric.source}
          </span>
          {paper.metrics.length > 1 && (
            <dl className="mt-[var(--space-3)] mb-0 grid grid-cols-2 gap-[var(--space-4)] border-t border-[var(--divider-default)] pt-[var(--space-4)]">
              {paper.metrics.slice(1, 3).map((extra) => (
                <div key={extra.value}>
                  <dt className="text-[length:var(--discovery-stat-value)] font-[var(--fw-medium)]">
                    {language === 'en' ? extra.valueEn || extra.value : extra.value}
                  </dt>
                  <dd className="mx-0 mt-[var(--space-1)] text-[length:var(--discovery-small)] text-[var(--text-secondary)]">
                    {extra[language]}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </>
      )}
    </div>
  ) : (
    <ol
      className={
        compact
          ? 'm-0 flex list-none flex-wrap items-center gap-[var(--space-2)] rounded-[var(--radius-4)] border border-[var(--divider-default)] bg-[var(--bg-gray-default)] p-[var(--space-3)] text-[length:var(--discovery-caption)]'
          : 'm-0 grid list-none gap-[var(--space-3)] p-0'
      }
    >
      {paper.reading[language].flow.map((step, index) => (
        <li key={step.stage} className="flex items-center gap-[var(--space-2)]">
          {compact ? (
            index > 0 && (
              <ArrowRight className="size-[var(--icon-6)] shrink-0 text-[var(--text-tertiary)]" />
            )
          ) : (
            <span className="flex size-[var(--space-6)] shrink-0 items-center justify-center rounded-[var(--radius-3)] bg-[var(--bg-white-default)] text-[length:var(--discovery-caption)]">
              {index + 1}
            </span>
          )}
          <span>
            <span className={compact ? '' : 'font-[var(--fw-medium)]'}>{step.title}</span>
            {!compact && (
              <span className={`block text-[length:var(--discovery-small)] ${SECONDARY}`}>
                {step.description}
              </span>
            )}
          </span>
        </li>
      ))}
    </ol>
  )
}

export function Reader({
  paper,
  admission,
  onBack,
  onOriginal,
  onDiscuss,
  admissionReference,
  scroll,
  onScroll,
  onLibrary,
  joined = false,
  continuing = false,
  continueError = false,
  onFulltext,
  fetchingFulltext = false,
  fulltextReady = false,
  fulltextError = null,
}: {
  paper: CuratedPaper
  onLibrary: () => void
  joined?: boolean
  continuing?: boolean
  continueError?: boolean
  onFulltext: () => void
  fetchingFulltext?: boolean
  fulltextReady?: boolean
  fulltextError?: string | null
  admission: (paper: CuratedPaper, iconOnly?: boolean, primary?: boolean) => React.ReactNode
  copyAction: (paper: CuratedPaper) => React.ReactNode
  feedback?: React.ReactNode
  onBack: () => void
  onOriginal: (url: string) => void
  onDiscuss: () => void
  admissionReference: (paper: LiteratureSearchPaper, iconOnly?: boolean) => React.ReactNode
  scroll: number
  onScroll: (position: number) => void
}): React.JSX.Element {
  const { t, i18n } = useTranslation('literature')
  const language = i18n.resolvedLanguage?.startsWith('zh') ? 'zh' : 'en'
  const systemText = paperText(paper, language)
  const abstractText = paperText(paper, language, true)
  const [referencesOpen, setReferencesOpen] = useState(true)
  const [relatedOpen, setRelatedOpen] = useState(true)
  const navigationId = useId()
  const [activeSection, setActiveSection] = useState('summary')
  const navigation = [
    { key: 'summary', label: t('discovery.reader.overviewSummary') },
    { key: 'interpretation', label: t('discovery.prototype.overview') },
    { key: 'references', label: t('discovery.prototype.references') },
    { key: 'similar', label: t('discovery.reader.similar') },
  ]
  const scrollRef = useRef<HTMLDivElement>(null)
  const initialScroll = useRef(scroll)
  function updateActiveSection() {
    if (!SHOW_EXTENDED_READING) return
    const container = scrollRef.current
    if (!container) return
    const containerTop = container.getBoundingClientRect().top
    let current = 'summary'
    for (const section of container.querySelectorAll<HTMLElement>('[data-reader-section]')) {
      if (section.getBoundingClientRect().top <= containerTop + 1) {
        current = section.dataset.readerSection ?? current
      }
    }
    if (
      container.scrollTop > 0 &&
      container.scrollHeight - container.scrollTop - container.clientHeight <= 1
    ) {
      current = 'similar'
    }
    setActiveSection(current)
  }
  function navigateToSection(key: string) {
    if (key === 'summary') {
      scrollRef.current?.scrollTo({ top: 0 })
      setActiveSection(key)
      return
    }
    if (key === 'references') setReferencesOpen(true)
    if (key === 'similar') setRelatedOpen(true)
    requestAnimationFrame(() => {
      const container = scrollRef.current
      const section = document.getElementById(`${navigationId}-${key}`)
      if (container && section) {
        container.scrollTo({
          top:
            container.scrollTop +
            section.getBoundingClientRect().top -
            container.getBoundingClientRect().top,
        })
      }
      setActiveSection(key)
    })
  }
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = initialScroll.current
    updateActiveSection()
  }, [])
  const reading = paper.reading[language]
  const related = relatedEntries(paper)
  const identifier = paperIdentifier(paper.metadata)

  return (
    <PageBody
      scroll="content"
      data-testid="discovery-reading"
      className="!block"
      ref={scrollRef}
      onScroll={(event) => {
        onScroll(event.currentTarget.scrollTop)
        updateActiveSection()
      }}
    >
      <div className="mx-auto flex w-full max-w-[calc(var(--discovery-reader-width)+var(--space-8)*2)] flex-col gap-[var(--space-4)] px-[var(--space-5)] pt-[var(--space-5)] pb-[var(--space-8)] @[900px]:px-[var(--space-8)] font-[var(--fw-regular)]">
        <header
          data-testid="discovery-reading-toolbar"
          className="flex shrink-0 flex-wrap items-center justify-between gap-[var(--space-4)]"
        >
          <Button
            variant="ghost"
            size="md"
            className="!gap-[calc(var(--space-3)/2)] !pl-0 !pr-[var(--space-2)] !leading-[var(--lh-body-lv2)] !font-[var(--fw-medium)] !text-[var(--text-primary)]"
            icon={<ArrowLeft className="size-[var(--icon-8)]" />}
            onClick={onBack}
          >
            {t('discovery.curated.back')}
          </Button>
          <div className="flex flex-wrap items-center gap-[var(--space-2)]">
            <Tooltip content={t('discovery.discussPaper')} portalled side="top">
              <IconButton
                variant="icon"
                size="md"
                label={t('discovery.discussPaper')}
                title={undefined}
                icon={<MessageCircle className="size-[var(--icon-8)]" />}
                onClick={onDiscuss}
              />
            </Tooltip>
            {admission(paper, false, true)}
          </div>
        </header>
        <article className="flex min-w-0 w-full flex-col gap-[var(--space-4)]">
          <header className="flex flex-col gap-[var(--space-2)] border-b border-[var(--border-default)] pb-[var(--space-4)]">
            <h1 className="m-0 break-words !font-[family-name:var(--font-serif)] !text-[length:var(--font-display-lv1)] !leading-[var(--lh-display-lv1)] !font-[var(--fw-medium)] !text-[var(--brand-text-primary)]">
              {systemText.title || paper.metadata.title}
            </h1>
            <p className="m-0 text-[length:var(--font-body-lv2)] leading-[var(--lh-body-lv2)] font-[var(--fw-regular)] text-[var(--brand-text-primary)]">
              {systemText.title !== paper.metadata.title ? paper.metadata.title : reading.headline}
            </p>
            <p
              data-testid="discovery-paper-summary"
              className="m-0 text-[length:var(--font-body-lv2)] leading-[var(--lh-body-lv2)] text-[var(--text-secondary)]"
            >
              {reading.summary}
            </p>
            <div className={`flex flex-wrap items-center gap-[var(--space-2)] ${META}`}>
              <span>{paper.metadata.venue}</span>
              <Divider
                aria-hidden="true"
                orientation="vertical"
                className="!m-0 !min-h-0 !h-[var(--space-2)] !self-center [--divider-color:var(--border-default)]"
              />
              <span>{paper.published.slice(0, 4)}</span>
              <Divider
                aria-hidden="true"
                orientation="vertical"
                className="!m-0 !min-h-0 !h-[var(--space-2)] !self-center [--divider-color:var(--border-default)]"
              />
              <span className="min-w-0">{paper.metadata.authors.join(', ')}</span>
              {identifier && (
                <>
                  <Divider
                    aria-hidden="true"
                    orientation="vertical"
                    className="!m-0 !min-h-0 !h-[var(--space-2)] !self-center [--divider-color:var(--border-default)]"
                  />
                  <Link
                    href={identifier.url}
                    icon={identifier.kind === 'doi'}
                    className="max-w-full !text-[var(--link)] !no-underline hover:!underline"
                    onClick={(event) => {
                      event.preventDefault()
                      onOriginal(identifier.url)
                    }}
                  >
                    {identifier.kind === 'doi'
                      ? t('columns.doi')
                      : t('discovery.curated.arxiv', { value: identifier.value })}
                  </Link>
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-[var(--space-2)]">
              <div className="flex flex-wrap gap-[var(--space-2)]">
                {paper.topics.length > 0 && (
                  <span className={`inline-flex items-center gap-[var(--space-1)] ${META}`}>
                    <Tags
                      className="size-[var(--icon-6)] text-[var(--icon-outline-default)]"
                      aria-hidden="true"
                    />
                    {paper.topics.map((topic) => t(TOPIC_LABELS[topic])).join(', ')}
                  </span>
                )}
              </div>
            </div>
          </header>
          <div
            className={
              SHOW_EXTENDED_READING
                ? 'grid min-w-0 items-start gap-[var(--space-4)] @[900px]:grid-cols-[minmax(0,1fr)_calc(var(--space-7)*8)]'
                : 'min-w-0'
            }
          >
            <div className="flex min-w-0 flex-col gap-[var(--space-4)]">
              <section
                id={`${navigationId}-summary`}
                data-reader-section="summary"
                className="flex flex-col gap-[var(--space-3)] scroll-mt-[var(--space-8)]"
              >
                <div className="flex items-center justify-between gap-[var(--space-3)]">
                  <h2 className={HEADING}>{t('discovery.reader.paperAbstract')}</h2>
                  {!fulltextReady && (
                    <div className="min-w-0 shrink-0">
                      <Button
                        variant="link"
                        className="!no-underline"
                        onClick={onLibrary}
                        loading={continuing}
                        disabled={fetchingFulltext}
                      >
                        {t(
                          continueError
                            ? 'discovery.guide.retry'
                            : joined
                              ? 'discovery.guide.continue'
                              : 'discovery.guide.joinContinue'
                        )}
                        <ArrowRight className="size-[var(--icon-8)]" aria-hidden="true" />
                      </Button>
                    </div>
                  )}
                </div>
                <Card
                  data-testid="discovery-original-abstract"
                  className={`flex flex-col gap-[var(--space-4)] !rounded-[var(--radius-6)] !border-[var(--divider-default)] !bg-[var(--bg-component)] !shadow-none ${abstractText.abstract ? '!px-[var(--space-5)] !py-[var(--space-4)]' : '!p-0'}`}
                >
                  {abstractText.abstract ? (
                    <>
                      <p
                        lang={abstractText.language}
                        className="m-0 text-[length:var(--font-body-lv2)] leading-[var(--lh-body-lv2)] font-[var(--fw-regular)] text-[var(--text-primary)]"
                      >
                        {abstractText.abstract}
                      </p>
                      <div
                        data-testid="discovery-reading-guide"
                        className="flex flex-wrap items-center justify-between gap-[var(--space-3)] border-t border-[var(--divider-default)] pt-[var(--space-4)]"
                      >
                        <div className="flex flex-wrap items-center gap-[var(--space-3)]">
                          <span className="flex items-center gap-[var(--space-2)] text-[length:var(--discovery-abstract-size)] font-[var(--fw-medium)] text-[var(--brand-text-primary)]">
                            <BookOpen
                              className="size-[var(--icon-8)] shrink-0"
                              aria-hidden="true"
                            />
                            {t('discovery.guide.hint')}
                          </span>
                          {admission(paper)}
                          {fulltextReady ? (
                            <Badge variant="success">{t('discovery.guide.fulltextReady')}</Badge>
                          ) : (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={onFulltext}
                              loading={fetchingFulltext}
                              disabled={continuing}
                            >
                              {t(
                                fetchingFulltext
                                  ? 'detail.fetching'
                                  : fulltextError
                                    ? 'detail.retry'
                                    : 'detail.fetchFulltext'
                              )}
                            </Button>
                          )}
                        </div>
                        <Button
                          variant="link"
                          loading={continuing}
                          disabled={fetchingFulltext}
                          onClick={onLibrary}
                        >
                          {t(
                            continueError
                              ? 'discovery.guide.retry'
                              : joined
                                ? 'discovery.guide.continue'
                                : 'discovery.guide.joinContinue'
                          )}
                          <ArrowRight className="size-[var(--icon-8)]" aria-hidden="true" />
                        </Button>
                        {continueError && (
                          <p role="alert" className={`m-0 w-full ${SECONDARY}`}>
                            {t('discovery.guide.failed')}
                          </p>
                        )}
                        {fulltextError && (
                          <p role="alert" className={`m-0 w-full ${SECONDARY}`}>
                            {fulltextError}
                          </p>
                        )}
                      </div>
                    </>
                  ) : (
                    <EmptyState
                      variant="panel"
                      className="!p-[var(--space-5)]"
                      title={t('discovery.prototype.abstractUnavailable')}
                      description={
                        <span
                          role={fulltextError || continueError ? 'alert' : undefined}
                          className="text-[var(--text-tertiary)]"
                        >
                          {fulltextError ||
                            t(
                              continueError ? 'discovery.guide.failed' : 'discovery.guide.emptyHint'
                            )}
                        </span>
                      }
                      action={
                        fulltextReady ? (
                          <Button variant="link" size="sm" onClick={onLibrary} loading={continuing}>
                            {t(
                              continueError ? 'discovery.guide.retry' : 'discovery.guide.continue'
                            )}
                          </Button>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={onFulltext}
                            loading={fetchingFulltext}
                            disabled={continuing}
                          >
                            {t(
                              fetchingFulltext
                                ? 'detail.fetching'
                                : fulltextError
                                  ? 'detail.retry'
                                  : 'detail.fetchFulltext'
                            )}
                          </Button>
                        )
                      }
                    />
                  )}
                </Card>
              </section>
              {SHOW_EXTENDED_READING && (
                <section
                  id={`${navigationId}-interpretation`}
                  data-reader-section="interpretation"
                  className="flex scroll-mt-[var(--space-8)] flex-col gap-[var(--space-3)]"
                  data-testid="discovery-interpretation"
                >
                  <h2 className={HEADING}>{t('discovery.prototype.overview')}</h2>
                  <Card className="flex flex-col gap-[var(--space-3)] !rounded-[var(--radius-6)] !border-[var(--divider-default)] !bg-[var(--bg-component)] !px-[var(--space-5)] !py-[var(--space-4)] !shadow-none">
                    {[
                      {
                        id: 'background',
                        title: t('discovery.reader.background'),
                        text: reading.question,
                        items: [],
                      },
                      {
                        id: 'method',
                        title: t('discovery.reader.method'),
                        text: reading.approach,
                        items: reading.steps,
                      },
                      {
                        id: 'findings',
                        title: t('discovery.reader.findings'),
                        text: reading.finding,
                        items: [],
                      },
                      {
                        id: 'limitations',
                        title: t('discovery.reader.limitations'),
                        text: reading.caution,
                        items: reading.limitations.filter(
                          (item) => !reading.caution.includes(item)
                        ),
                      },
                    ].map((section) => (
                      <Collapsible
                        key={section.id}
                        defaultOpen
                        className="!gap-[var(--space-2)]"
                        data-testid={`discovery-interpretation-${section.id}`}
                      >
                        <CollapsibleTrigger asChild>
                          <Button
                            variant="ghost"
                            className="group !h-auto w-full justify-start !gap-[var(--space-2)] !rounded-[var(--radius-2)] !p-0 !text-left !text-[length:var(--font-body-lv2)] !leading-[var(--space-5)] !font-[var(--fw-medium)] !text-[var(--text-primary)]"
                          >
                            <Play
                              aria-hidden="true"
                              fill="currentColor"
                              strokeWidth={0}
                              className="!size-[var(--icon-6)] shrink-0 text-[var(--icon-fill-default)] group-data-[state=open]:rotate-90"
                            />
                            {section.title}
                          </Button>
                        </CollapsibleTrigger>
                        <CollapsibleContent className="!flex !flex-col !gap-[var(--space-2)] !border-0 !bg-transparent !p-0 !text-[length:var(--font-body-lv2)] !leading-[var(--lh-subhead)] !font-[var(--fw-regular)] !text-[var(--text-primary)]">
                          <p className="m-0">{section.text}</p>
                          {section.items.length > 0 && (
                            <ul className="m-0 flex list-disc flex-col gap-[var(--space-2)] pl-[var(--space-7)] marker:text-[var(--static-black)]">
                              {section.items.map((item) => (
                                <li key={item}>{item}</li>
                              ))}
                            </ul>
                          )}
                        </CollapsibleContent>
                      </Collapsible>
                    ))}
                  </Card>
                </section>
              )}
              <Card
                className={MODULE}
                id={`${navigationId}-references`}
                data-reader-section="references"
              >
                <Collapsible
                  className="flex flex-col gap-[var(--space-3)]"
                  open={referencesOpen}
                  onOpenChange={setReferencesOpen}
                >
                  <h2 className={HEADING}>
                    <CollapsibleTrigger asChild>
                      <Button
                        unstyled
                        className="group/heading flex min-h-[var(--space-8)] w-full items-center gap-[var(--space-2)] rounded-[var(--radius-4)] !border-0 !bg-transparent hover:!bg-[var(--bg-white-hover-transparent)] !p-0 !font-[family-name:var(--font-serif)] !text-[length:var(--font-subhead)] !font-[var(--fw-medium)] text-left"
                      >
                        <span className="inline-flex items-baseline gap-[var(--space-1)]">
                          {t('discovery.prototype.references')}
                          <span className={`relative -top-[calc(var(--space-half)/2)] ${META}`}>
                            {paper.references.length}
                          </span>
                        </span>
                        <ChevronDown
                          aria-hidden="true"
                          className={`invisible ml-auto size-[var(--icon-8)] shrink-0 group-hover/heading:visible group-focus-visible/heading:visible ${referencesOpen ? '' : '-rotate-90'}`}
                        />
                      </Button>
                    </CollapsibleTrigger>
                  </h2>
                  <CollapsibleContent className="!border-0 !bg-transparent !p-0">
                    {paper.references.length > 0 ? (
                      <ol className="m-0 list-none overflow-hidden rounded-[var(--radius-6)] border border-[var(--divider-default)] divide-y divide-[var(--divider-default)] p-0">
                        {paper.references.map((reference, index) => {
                          const metadata = referencePaper(paper, index)
                          return (
                            <li
                              key={index}
                              className="group/citation grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-[var(--space-3)] px-[var(--space-3)] py-[var(--space-3)] hover:bg-[var(--bg-gray-default-transparent)]"
                            >
                              <div className="contents [&_a]:min-w-0">
                                <Link
                                  href={metadata.url ?? ''}
                                  className="!font-[family-name:var(--font-main)] !text-[length:var(--font-body-lv2)] !text-[var(--link)] leading-[var(--lh-body-lv2)] !no-underline hover:!underline hover:!text-[var(--brand-text-primary)]"
                                  onClick={(event) => {
                                    event.preventDefault()
                                    if (metadata.url) onOriginal(metadata.url)
                                  }}
                                >
                                  <EllipsisText tooltipPortalled wrapperClassName="!flex !w-full">
                                    {reference.title}
                                  </EllipsisText>
                                </Link>
                                {(reference.authors || reference.year || reference.venue) && (
                                  <p className={`col-span-2 mt-[var(--space-1)] mb-0 ${META}`}>
                                    <EllipsisText tooltipPortalled>
                                      {[reference.authors, reference.year, reference.venue]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </EllipsisText>
                                  </p>
                                )}
                                <CitationCount statistics={reference.citations} />
                              </div>
                              <div className={CITATION_ACTION}>
                                {admissionReference(metadata, false)}
                              </div>
                            </li>
                          )
                        })}
                      </ol>
                    ) : (
                      <p className={`m-0 ${META}`}>{t('discovery.prototype.noReferences')}</p>
                    )}
                    {paper.references.length > 0 && !paper.referenceComplete && (
                      <p className={`m-0 ${META}`}>
                        {t('discovery.prototype.partialReferences', {
                          count: paper.references.length,
                        })}
                      </p>
                    )}
                  </CollapsibleContent>
                </Collapsible>
              </Card>
              <Card className={MODULE} id={`${navigationId}-similar`} data-reader-section="similar">
                <Collapsible
                  className="flex flex-col gap-[var(--space-3)]"
                  open={relatedOpen}
                  onOpenChange={setRelatedOpen}
                >
                  <h2 className={HEADING}>
                    <CollapsibleTrigger asChild>
                      <Button
                        unstyled
                        className="group/heading flex min-h-[var(--space-8)] w-full items-center gap-[var(--space-2)] rounded-[var(--radius-4)] !border-0 !bg-transparent hover:!bg-[var(--bg-white-hover-transparent)] !p-0 !font-[family-name:var(--font-serif)] !text-[length:var(--font-subhead)] !font-[var(--fw-medium)] text-left"
                      >
                        <span className="inline-flex items-baseline gap-[var(--space-1)]">
                          {t('discovery.reader.similar')}
                          <span className={`relative -top-[calc(var(--space-half)/2)] ${META}`}>
                            {related.length}
                          </span>
                        </span>
                        <ChevronDown
                          aria-hidden="true"
                          className={`invisible ml-auto size-[var(--icon-8)] shrink-0 group-hover/heading:visible group-focus-visible/heading:visible ${relatedOpen ? '' : '-rotate-90'}`}
                        />
                      </Button>
                    </CollapsibleTrigger>
                  </h2>
                  <CollapsibleContent className="!border-0 !bg-transparent !p-0">
                    {related.length === 0 && (
                      <p className={`m-0 ${META}`}>{t('discovery.prototype.noRelated')}</p>
                    )}
                    <div className="overflow-hidden rounded-[var(--radius-6)] border border-[var(--divider-default)] px-[var(--space-3)] divide-y divide-[var(--divider-default)]">
                      {related.map((item) => (
                        <div
                          key={item.metadata.paper_id}
                          className="group/citation -mx-[var(--space-3)] grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-[var(--space-3)] gap-y-[var(--space-1)] px-[var(--space-3)] py-[var(--space-3)] hover:bg-[var(--bg-gray-default-transparent)]"
                        >
                          <div className="contents text-left [&_a]:min-w-0 [&_[data-slot=ellipsis-text]]:w-full">
                            <Link
                              href={paperOriginalUrl(item.metadata) ?? ''}
                              className="!font-[family-name:var(--font-main)] !text-[length:var(--font-body-lv2)] !leading-[var(--lh-body-lv2)] !text-[var(--link)] !no-underline hover:!underline hover:!text-[var(--brand-text-primary)]"
                              onClick={(event) => {
                                event.preventDefault()
                                const url = paperOriginalUrl(item.metadata)
                                if (url) onOriginal(url)
                              }}
                            >
                              <EllipsisText tooltipPortalled wrapperClassName="!flex !w-full">
                                {item.metadata.title}
                              </EllipsisText>
                            </Link>
                            <span
                              className={`col-span-2 min-w-0 text-[length:var(--font-body-lv1)] ${SECONDARY}`}
                            >
                              <EllipsisText tooltipPortalled>
                                {item.curated
                                  ? paperText(item.curated, language).title || item.metadata.title
                                  : t('discovery.prototype.fromReferences')}
                              </EllipsisText>
                            </span>
                            <span
                              className={`col-span-2 flex min-w-0 items-center gap-[var(--space-2)] ${META}`}
                            >
                              {[
                                item.metadata.venue,
                                item.curated?.published.slice(0, 4) ?? item.metadata.year,
                                item.metadata.authors.join(', '),
                              ]
                                .filter(Boolean)
                                .map((value, index) => (
                                  <React.Fragment key={index}>
                                    {index > 0 && (
                                      <Divider
                                        aria-hidden="true"
                                        orientation="vertical"
                                        className="!m-0 !min-h-0 !h-[var(--space-2)] !self-center [--divider-color:var(--border-default)]"
                                      />
                                    )}
                                    <EllipsisText
                                      tooltipPortalled
                                      wrapperClassName={index < 2 ? 'shrink-0' : 'min-w-0'}
                                    >
                                      {value}
                                    </EllipsisText>
                                  </React.Fragment>
                                ))}
                            </span>
                          </div>
                          <div className={CITATION_ACTION}>
                            {admissionReference(item.metadata, false)}
                          </div>
                        </div>
                      ))}
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              </Card>
            </div>
            {SHOW_EXTENDED_READING && (
              <nav
                aria-label={t('discovery.reader.navigation')}
                className="sticky top-[var(--space-8)] hidden min-w-0 flex-col rounded-[var(--radius-6)] @[900px]:flex"
              >
                {navigation.map((section) => (
                  <Button
                    key={section.key}
                    variant="ghost"
                    aria-controls={`${navigationId}-${section.key}`}
                    aria-current={activeSection === section.key ? 'location' : undefined}
                    onClick={() => navigateToSection(section.key)}
                    className="!h-auto w-full !justify-start !gap-[calc(var(--space-3)/2)] !border-0 !rounded-[var(--radius-6)] !px-[var(--space-3)] !py-0 !text-[length:var(--font-body-lv2)] !leading-[var(--space-5)] !font-[var(--fw-regular)] !text-[var(--text-tertiary)] aria-[current=location]:!text-[var(--text-primary)]"
                  >
                    <span className="flex h-[calc(var(--space-5)+var(--space-6))] w-full items-center gap-[calc(var(--space-3)/2)] border-b border-[var(--divider-default)]">
                      <ChevronLeft
                        aria-hidden="true"
                        className={
                          activeSection === section.key
                            ? '!size-[var(--icon-6)] shrink-0 text-[var(--icon-fill-default)]'
                            : '!size-[var(--icon-6)] shrink-0 invisible'
                        }
                      />
                      <span className="truncate">{section.label}</span>
                    </span>
                  </Button>
                ))}
              </nav>
            )}
          </div>
        </article>
      </div>
    </PageBody>
  )
}
