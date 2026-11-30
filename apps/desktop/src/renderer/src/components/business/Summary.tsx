import React, { useState } from 'react'
import { apiFetch } from '../../api'
import { useTranslation } from 'react-i18next'
import { Markdown } from '../primitive/Markdown'
import { CitationMarker } from '../primitive/Citation'
import { readingCitations, readingOverview } from './provenance'
import { readingBlocks } from './prose'
import { Generation, GenerationDetails } from './Generation'
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Divider,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  IconButton,
} from '../ui'
import { Icon } from '../../icons'
import type {
  PdfAiContent,
  ReadingAsset,
  ReadingEvidence,
  ReadingSection,
  ReadingSummary,
} from '../../contracts/literature'

const PAPER_TYPES = ['method', 'benchmark', 'survey', 'theory'] as const
const SECTION_TITLE_KEYS = {
  default: {
    problem: 'summary.sections.problem',
    method: 'summary.sections.method',
    results: 'summary.sections.results',
    limitations: 'summary.sections.limitations',
  },
  method: {
    problem: 'summary.typeSections.method.problem',
    method: 'summary.typeSections.method.method',
    results: 'summary.typeSections.method.results',
    limitations: 'summary.typeSections.method.limitations',
  },
  benchmark: {
    problem: 'summary.typeSections.benchmark.problem',
    method: 'summary.typeSections.benchmark.method',
    results: 'summary.typeSections.benchmark.results',
    limitations: 'summary.typeSections.benchmark.limitations',
  },
  survey: {
    problem: 'summary.typeSections.survey.problem',
    method: 'summary.typeSections.survey.method',
    results: 'summary.typeSections.survey.results',
    limitations: 'summary.typeSections.survey.limitations',
  },
  theory: {
    problem: 'summary.typeSections.theory.problem',
    method: 'summary.typeSections.theory.method',
    results: 'summary.typeSections.theory.results',
    limitations: 'summary.typeSections.theory.limitations',
  },
} as const satisfies Record<
  (typeof PAPER_TYPES)[number] | 'default',
  Record<'problem' | 'method' | 'results' | 'limitations', string>
>
const SECTION_HEADING_CLASS =
  '!text-[length:var(--font-body-lv2)] !leading-[var(--lh-subhead)] ![font-weight:var(--fw-medium)] !text-[var(--text-primary)]'
const READING_TEXT_CLASS =
  '![font-family:var(--font-main)] !text-[length:var(--font-body-lv2)] !leading-[var(--lh-subhead)] !text-[var(--text-primary)] [&_strong]:!text-inherit [&_.md-h]:!text-[length:var(--font-body-lv2)] [&_.md-h]:!leading-[var(--lh-subhead)] [&_.md-h]:!text-inherit [&_.md-quote]:!text-inherit [&_.md-table]:![font-family:inherit] [&_.md-table]:!text-[length:var(--font-body-lv2)] [&_th]:!text-inherit [&_.katex-display]:max-w-full [&_.katex-display]:overflow-x-auto [&_.katex-display]:py-[var(--space-2)] [&_.katex-display]:text-left'
// Keep equation layout and mathematical typography intact while prose shares one text style.
const FORMULA_CLASS =
  '[&_.md-p:first-child>.katex:first-of-type]:block [&_.md-p:first-child>.katex:first-of-type]:max-w-full [&_.md-p:first-child>.katex:first-of-type]:overflow-x-auto [&_.md-p:first-child>.katex:first-of-type]:py-[var(--space-3)]'

function SummarySection({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Collapsible defaultOpen className="!gap-[var(--space-3)]">
      <h3 className={SECTION_HEADING_CLASS}>
        <CollapsibleTrigger asChild>
          <Button
            variant="ghost"
            size="content"
            className="group w-full !justify-start !gap-[var(--space-1)] !p-0 !text-left ![font:inherit] !text-inherit hover:!bg-transparent"
          >
            <span
              aria-hidden="true"
              className="inline-block shrink-0 group-aria-expanded:rotate-90"
            >
              ▶
            </span>
            <span>{title}</span>
          </Button>
        </CollapsibleTrigger>
      </h3>
      <CollapsibleContent className="!rounded-none !border-0 !bg-transparent !p-0 !text-inherit space-y-[var(--space-3)]">
        {children}
      </CollapsibleContent>
    </Collapsible>
  )
}

function Evidence({
  source,
  index,
  onSource,
}: {
  source: ReadingEvidence
  index: number
  onSource: (source: ReadingEvidence) => void
}): React.JSX.Element {
  const { t } = useTranslation('literature')
  const { t: citationText } = useTranslation('assistant')
  const [open, setOpen] = useState(false)
  return (
    <HoverCard open={open} onOpenChange={setOpen}>
      <HoverCardTrigger asChild>
        <CitationMarker
          label={`[${index}]`}
          className="inline-flex cursor-pointer items-center border-0 bg-transparent p-0 align-baseline text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] text-[var(--brand-text-primary)] [font-weight:var(--fw-regular)] hover:underline focus-visible:underline focus-visible:outline-none"
          aria-label={citationText('citations.view', { label: `[${index}]` })}
          onClick={() => {
            setOpen(false)
            onSource(source)
          }}
        />
      </HoverCardTrigger>
      <HoverCardContent
        aria-label={t('summary.source')}
        className="!flex flex-col !w-[var(--reading-source-width)] !max-w-[var(--popover-available-width)] max-h-[var(--dialog-list-max-height)] overflow-auto !gap-[var(--space-2)] !rounded-[var(--radius-6)] border-0 !bg-[var(--surface-raised)] !p-[var(--space-3)] !shadow-[var(--shadow-2-center)] [font-family:var(--font-main)] text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] !text-[var(--text-secondary)] [font-weight:var(--fw-regular)]"
      >
        <div className="flex items-center justify-between gap-[var(--space-3)]">
          <h4 className="text-inherit [font:inherit]">{t('summary.source')}</h4>
          <Button
            size="content"
            variant="ghost"
            className="shrink-0 !p-0 !text-inherit [font:inherit]"
            onClick={() => {
              setOpen(false)
              onSource(source)
            }}
          >
            {t('summary.locateSource')}
          </Button>
        </div>
        <Divider className="!my-0" />
        <p className="text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--text-placeholder)]">
          {t('summary.reference', { page: source.page, index })}
        </p>
        <blockquote className="whitespace-pre-wrap [overflow-wrap:anywhere] border-l-[length:var(--border-width-2)] border-[var(--divider-default)] pl-[calc(var(--space-1)+var(--space-half))] leading-[var(--lh-body-lv1)] text-[var(--text-secondary)]">
          {source.quote || source.label}
        </blockquote>
      </HoverCardContent>
    </HoverCard>
  )
}

function PaperFigure({ url, label }: { url: string; label: string }) {
  const [image, setImage] = useState('')
  React.useEffect(() => {
    const controller = new AbortController()
    let objectUrl = ''
    setImage('')
    void apiFetch(url, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return
        const blob = await response.blob()
        if (!controller.signal.aborted) {
          objectUrl = URL.createObjectURL(blob)
          setImage(objectUrl)
        }
      })
      .catch(() => {})
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [url])
  return image ? (
    <figure>
      <img src={image} alt={label} className="max-w-full" />
      <figcaption>{label}</figcaption>
    </figure>
  ) : null
}

export function Summary({
  value,
  result,
  onSource,
  figureBase,
  showSources = true,
}: {
  value: ReadingSummary
  result?: ReadingAsset
  onSource: (source: ReadingEvidence) => void
  figureBase?: { path: string; revision: string }
  showSources?: boolean
}): React.JSX.Element {
  const { t } = useTranslation('literature')
  const evidenceNumbers = new Map<string, number>()
  const content = (item: PdfAiContent & { path?: string }, body = false): React.JSX.Element => {
    const blocks = body ? readingBlocks(item.text, item.pending) : [{ start: 0, text: item.text }]
    return (
      <div
        className={
          body
            ? // Leave room for the table's existing copy control without covering a citation.
              'min-w-0 [&_tbody_tr:last-child>td:last-child]:!pr-[calc(var(--space-10)+var(--space-2))]'
            : 'min-w-0'
        }
      >
        {blocks.map((block) => {
          const { text, citations } = readingCitations(
            { ...item, text: block.text },
            evidenceNumbers,
            showSources
          )
          return (
            <Markdown
              key={block.start}
              math
              blockMath={body}
              text={text}
              renderCitation={(_range, _children, href) => {
                const citation = citations.find((item) => item.href === href)
                return citation ? (
                  <Evidence source={citation.source} index={citation.number} onSource={onSource} />
                ) : null
              }}
              className={`${READING_TEXT_CLASS} ${/(?:^|\.)key_formulas(?:\[|$)/.test(item.path ?? '') ? FORMULA_CLASS : ''}`}
            />
          )
        })}
        {item.figure && figureBase && (
          <PaperFigure
            label={item.figure.label}
            url={`${figureBase.path}/${encodeURIComponent(item.figure.region_id)}/image?${new URLSearchParams({ revision: figureBase.revision, page: String(item.figure.page) })}`}
          />
        )}
        {item.origin === 'l1' && <p className="text-inherit">{t('summary.fromL1')}</p>}
        {showSources && item.source_warning && (
          <p className="text-inherit">{t('summary.sourceUnavailable')}</p>
        )}
      </div>
    )
  }
  const overviewSource = value.overview?.text?.trim()
    ? value.overview
    : value.text?.trim()
      ? { text: value.text }
      : value.contribution
  const overview: PdfAiContent = {
    ...overviewSource,
    text: readingOverview(overviewSource.text),
    evidence: [],
    citations: [],
    source_warning: false,
  }
  const candidates: ReadingSection[] =
    value.organized || value.sections?.length
      ? (value.sections ?? [])
      : [
          { key: 'problem' as const, items: [value.contribution] },
          { key: 'method' as const, items: [value.method] },
          { key: 'results' as const, items: value.claims },
          { key: 'limitations' as const, items: [value.limitations] },
        ]
  const seen = new Map<string, PdfAiContent>(
    overview.text?.trim() ? [[overview.text.trim(), overview]] : []
  )
  const sections = candidates
    .map((section) => ({
      ...section,
      items: section.items.flatMap((item) => {
        const text = item.text?.trim()
        if (!text) return []
        const previous = seen.get(text)
        if (previous && !value.organized) {
          previous.evidence = [...(previous.evidence ?? []), ...(item.evidence ?? [])]
          return []
        }
        const entry = { ...item, evidence: [...(item.evidence ?? [])] }
        seen.set(text, entry)
        return [entry]
      }),
    }))
    .filter((section) => section.items.length)
  const paperType = PAPER_TYPES.find((type) => type === value.paper_type)
  const metadata = result?.metadata
  return (
    <article
      className="min-w-0 cursor-text select-text space-y-[var(--space-5)] p-[var(--space-4)] [font-family:var(--font-main)] text-[length:var(--font-body-lv2)] leading-[var(--lh-subhead)] text-[var(--text-primary)]"
      data-testid="reading-summary"
    >
      {value.organization === 'abstract' && (
        <p role="status" className="text-[var(--text-tertiary)]">
          {t('summary.abstractFallback')}
        </p>
      )}
      {overview.text?.trim() && (
        <section className="rounded-[var(--radius-3)] bg-[var(--brand-light-bg-default)] p-[var(--space-4)]">
          <SummarySection title={t('summary.overview')}>{content(overview)}</SummarySection>
        </section>
      )}
      {sections.map((section) => (
        <section
          key={section.key}
          className="space-y-[var(--space-5)]"
          data-testid={`reading-section-${section.key}`}
        >
          <Divider />
          <SummarySection
            title={
              section.title ||
              (section.key in SECTION_TITLE_KEYS.default
                ? t(
                    SECTION_TITLE_KEYS[paperType ?? 'default'][
                      section.key as keyof typeof SECTION_TITLE_KEYS.default
                    ]
                  )
                : section.key)
            }
          >
            {section.items.map((item, index) => (
              <div key={index}>{content(item, true)}</div>
            ))}
          </SummarySection>
        </section>
      ))}
      {result && (
        <div hidden data-testid="reading-diagnostics">
          {metadata ? (
            <Generation metadata={metadata} />
          ) : (
            <GenerationDetails label={t('summary.details')} testId="reading-details">
              <dl className="mt-[var(--space-3)]">
                <div>
                  <dt>{t('summary.generatedModel')}</dt>
                  <dd>{result.model_key}</dd>
                </div>
              </dl>
            </GenerationDetails>
          )}
        </div>
      )}
    </article>
  )
}
