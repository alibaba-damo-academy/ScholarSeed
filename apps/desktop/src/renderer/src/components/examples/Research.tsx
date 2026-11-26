import { useMemo, useState, type JSX } from 'react'
import { useTranslation } from 'react-i18next'
import { Bound } from '../../../../../../../packages/ui/preview/bindings.jsx'
import { contracts } from '../../../../../../../packages/ui/preview/catalog.mjs'
import { researchExamples } from '../../../../../../../packages/ui/preview/samples/research.mjs'
import type { ConversationSearchResult } from '../../contracts/literature'
import { Alert, Button, Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui'
import { instanceCode, type SceneReference } from './Scene'
import { ExampleCategories, ExampleChoice, ExampleControls, ExampleGrid } from './Example'

import { PROCESS_LABELS } from './tools'
const KIND_LABELS = {
  results: 'workbenchPreview.results',
  review: 'workbenchPreview.review',
} as const
const SURFACE_LABELS = {
  conversation: 'researchPreview.conversation',
  sidebar: 'researchPreview.sidebar',
} as const

type ResearchKind = 'results' | 'review'
type ResearchSurface = 'conversation' | 'sidebar'
type ResearchState = 'twenty' | 'five' | 'empty' | 'error'
const kinds = ['results', 'review'] as const
const surfaces = ['conversation', 'sidebar'] as const
const ignoreAction = (): void => undefined
const paperKeys = [
  {
    titleKey: 'processTemplate.paperTitles.item0',
    noteKey: 'processTemplate.paperNotes.item0',
  },
  {
    titleKey: 'processTemplate.paperTitles.item1',
    noteKey: 'processTemplate.paperNotes.item1',
  },
  {
    titleKey: 'processTemplate.paperTitles.item2',
    noteKey: 'processTemplate.paperNotes.item2',
  },
  {
    titleKey: 'processTemplate.paperTitles.item3',
    noteKey: 'processTemplate.paperNotes.item3',
  },
  {
    titleKey: 'processTemplate.paperTitles.item4',
    noteKey: 'processTemplate.paperNotes.item4',
  },
  {
    titleKey: 'processTemplate.paperTitles.item5',
    noteKey: 'processTemplate.paperNotes.item5',
  },
  {
    titleKey: 'processTemplate.paperTitles.item6',
    noteKey: 'processTemplate.paperNotes.item6',
  },
  {
    titleKey: 'processTemplate.paperTitles.item7',
    noteKey: 'processTemplate.paperNotes.item7',
  },
  {
    titleKey: 'processTemplate.paperTitles.item8',
    noteKey: 'processTemplate.paperNotes.item8',
  },
  {
    titleKey: 'processTemplate.paperTitles.item9',
    noteKey: 'processTemplate.paperNotes.item9',
  },
  {
    titleKey: 'processTemplate.paperTitles.item10',
    noteKey: 'processTemplate.paperNotes.item10',
  },
  {
    titleKey: 'processTemplate.paperTitles.item11',
    noteKey: 'processTemplate.paperNotes.item11',
  },
  {
    titleKey: 'processTemplate.paperTitles.item12',
    noteKey: 'processTemplate.paperNotes.item12',
  },
  {
    titleKey: 'processTemplate.paperTitles.item13',
    noteKey: 'processTemplate.paperNotes.item13',
  },
  {
    titleKey: 'processTemplate.paperTitles.item14',
    noteKey: 'processTemplate.paperNotes.item14',
  },
  {
    titleKey: 'processTemplate.paperTitles.item15',
    noteKey: 'processTemplate.paperNotes.item15',
  },
  {
    titleKey: 'processTemplate.paperTitles.item16',
    noteKey: 'processTemplate.paperNotes.item16',
  },
  {
    titleKey: 'processTemplate.paperTitles.item17',
    noteKey: 'processTemplate.paperNotes.item17',
  },
  {
    titleKey: 'processTemplate.paperTitles.item18',
    noteKey: 'processTemplate.paperNotes.item18',
  },
  {
    titleKey: 'processTemplate.paperTitles.item19',
    noteKey: 'processTemplate.paperNotes.item19',
  },
] as const
const sectionKeys = [
  {
    titleKey: 'processTemplate.reviewHeadings.item0',
    descriptionKey: 'processTemplate.reviewSummaries.item0',
  },
  {
    titleKey: 'processTemplate.reviewHeadings.item1',
    descriptionKey: 'processTemplate.reviewSummaries.item1',
  },
  {
    titleKey: 'processTemplate.reviewHeadings.item2',
    descriptionKey: 'processTemplate.reviewSummaries.item2',
  },
  {
    titleKey: 'processTemplate.reviewHeadings.item3',
    descriptionKey: 'processTemplate.reviewSummaries.item3',
  },
  {
    titleKey: 'processTemplate.reviewHeadings.item4',
    descriptionKey: 'processTemplate.reviewSummaries.item4',
  },
] as const

export function ResearchSample({
  kind,
  surface = 'conversation',
  state = 'twenty',
  onOpen,
}: {
  kind: ResearchKind
  surface?: ResearchSurface
  state?: ResearchState
  onOpen?: () => void
}): JSX.Element {
  const { t } = useTranslation('examples')
  const [opened, setOpened] = useState(false)
  const name = kind === 'results' ? 'Results' : 'Review'
  const data = useMemo(() => {
    const count = state === 'twenty' ? 20 : state === 'five' ? 5 : 0
    const titles = paperKeys.map((item) => t(item.titleKey))
    const notes = paperKeys.map((item) => t(item.noteKey))
    const papers = titles.slice(0, count).map((title, index) => ({
      id: `oncology-preview-${index}`,
      title,
      authors: [`Research team ${String.fromCharCode(65 + index)} (illustrative)`],
      year: 2022 + (index % 5),
      venue: t('processTemplate.sampleNotice'),
      url: `https://example.org/research/oncology/${index + 1}`,
      reasons: [notes[index]],
      doi: null,
      abstract: notes[index],
      access: index % 3 === 0 ? 'yes' : 'unknown',
      sources: [index % 2 === 0 ? 'PubMed (illustrative)' : 'bioRxiv (illustrative)'],
    }))
    if (kind === 'results') {
      const base = (
        researchExamples.Results.find((item) => item.id === 'success')!.data as {
          content: ConversationSearchResult
        }
      ).content
      return {
        content: {
          ...base,
          status: state === 'error' ? 'source_failed' : count ? 'success' : 'no_confident_match',
          query: t('processTemplate.researchTitle'),
          title: t('processTemplate.researchTitle'),
          criteria: [t('processTemplate.sampleNotice')],
          candidates: count,
          deduplicated: count,
          retained: count,
          papers,
          warnings: state === 'error' ? [t('processTemplate.researchError')] : [],
        },
      }
    }
    const base = (
      researchExamples.Review[0].data as {
        content: Record<string, unknown> & { scope: Record<string, unknown> }
      }
    ).content
    const rows = papers.map((paper, index) => ({
      citation_key: paper.id,
      paper_id: paper.id,
      citation: {
        number: index + 1,
        title: paper.title,
        authors: paper.authors.join(', '),
        year: paper.year,
        venue: paper.venue,
      },
      evidence: { basis: 'abstract', reason: notes[index], extracted_chars: null },
      target: { kind: 'web', url: paper.url },
    }))
    const headings = sectionKeys.map((item) => t(item.titleKey))
    const summaries = sectionKeys.map((item) => t(item.descriptionKey))
    const sections = count
      ? headings.map((title, index) => ({
          id: String(index),
          title,
          description: summaries[index],
          children: [],
          papers: papers.filter((_, i) => i % headings.length === index).length,
          comparison_tables: [],
        }))
      : []
    return {
      content: {
        ...base,
        title: t(
          state === 'empty' ? 'processTemplate.reviewEmptyTitle' : 'processTemplate.researchTitle'
        ),
        intent: t(
          state === 'empty'
            ? 'processTemplate.reviewEmptyDescription'
            : 'processTemplate.researchIntent'
        ),
        scope: {
          ...base.scope,
          topic: t('processTemplate.researchTitle'),
          time_range: '2022–2026',
          focus: headings,
          external_materials: count,
        },
        sections,
        section_count: sections.length,
        included: count,
        fulltext: 0,
        abstract_only: count,
        references: {
          cited_count: count,
          fulltext_cited_count: 0,
          abstract_cited_count: count,
          rows,
        },
        verification: {
          issue_count: count || state === 'error' ? 1 : 0,
          rows:
            count || state === 'error'
              ? [
                  {
                    check: {
                      id: state === 'error' ? 'source' : 'fulltext',
                      title: t('processTemplate.reviewHeadings.item4'),
                      verdict: state === 'error' ? 'FAIL' : 'NOT_CHECKED',
                      reason: t(
                        state === 'error'
                          ? 'processTemplate.researchError'
                          : 'processTemplate.sampleNotice'
                      ),
                    },
                    issue: {
                      title: t('processTemplate.reviewHeadings.item4'),
                      detail: t(
                        state === 'error'
                          ? 'processTemplate.researchError'
                          : 'processTemplate.reviewSummaries.item4'
                      ),
                      paper_ids: papers.map((paper) => paper.id),
                      affected_content: t('processTemplate.researchTitle'),
                      priority: 'attention',
                    },
                  },
                ]
              : [],
        },
        warnings: [
          t(state === 'error' ? 'processTemplate.researchError' : 'processTemplate.sampleNotice'),
        ],
        status: state === 'error' ? 'failed' : count ? 'partial' : 'incomplete',
        generation_status: state === 'error' ? 'FAILED' : 'PARTIAL_SUCCESS',
        artifacts: [],
        source_hashes: {},
      },
    }
  }, [kind, state, t])
  const detail = (
    <Bound
      key={`${kind}-${state}-sidebar`}
      name={name}
      contract={contracts[name]}
      data={data}
      surface="sidebar"
      onAction={ignoreAction}
      onOpenWebSource={ignoreAction}
    />
  )
  return (
    <div
      className="grid min-w-0 gap-[var(--vds-space-3)]"
      data-testid="research-sample"
      data-surface={surface}
      data-state={state}
      data-kind={kind}
    >
      {state === 'error' && (
        <Alert
          tone="error"
          layout="stacked"
          data-testid="research-error"
          title={t('processTemplate.researchErrorTitle')}
          description={t('processTemplate.researchError')}
          action={
            surface === 'conversation' ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => (onOpen ? onOpen() : setOpened(true))}
              >
                {t('researchPreview.sidebar')}
              </Button>
            ) : undefined
          }
        />
      )}
      {surface === 'sidebar' ? (
        <div
          className="h-[calc(var(--vds-component-preview-height)*2)] min-w-0 overflow-auto"
          data-testid="research-sidebar"
        >
          {detail}
        </div>
      ) : state !== 'error' ? (
        <Bound
          key={`${kind}-${state}-conversation`}
          name={name}
          contract={contracts[name]}
          data={data}
          surface="conversation"
          onAction={ignoreAction}
          onOpenWebSource={ignoreAction}
          onOpenSidebar={() => (onOpen ? onOpen() : setOpened(true))}
        />
      ) : null}
      <Dialog open={opened} onOpenChange={setOpened}>
        <DialogContent className="!flex h-[calc(100dvh-var(--vds-space-8))] max-h-[calc(100dvh-var(--vds-space-8))] !w-[calc(100vw-var(--vds-space-8))] max-w-[calc(100vw-var(--vds-space-8))] flex-col">
          <DialogHeader>
            <DialogTitle>{t(KIND_LABELS[kind])}</DialogTitle>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-auto">{detail}</div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export function ResearchScenes({
  kind: initialKind = 'results',
  reference,
}: {
  kind?: ResearchKind
  reference?: SceneReference
}): JSX.Element {
  const { t } = useTranslation('examples')
  const [kind, setKind] = useState<ResearchKind>(initialKind)
  const [state, setState] = useState<ResearchState>('twenty')
  const [revision, setRevision] = useState(0)
  return (
    <ExampleCategories
      label={t('contextExamples.categories')}
      value={kind}
      options={kinds.map((value) => ({ value, label: t(KIND_LABELS[value]) }))}
      onChange={(value) => setKind(value as ResearchKind)}
    >
      <ExampleControls
        onReset={() => {
          setState('twenty')
          setRevision((v) => v + 1)
        }}
      >
        <ExampleChoice
          label={t('processTemplate.count')}
          value={state}
          options={(['twenty', 'five', 'empty', 'error'] as const).map((value) => ({
            value,
            label: t(PROCESS_LABELS[value].labelKey),
          }))}
          onChange={(value) => setState(value as ResearchState)}
        />
      </ExampleControls>
      <ExampleGrid
        examples={surfaces.map((surface) => {
          const title = t(SURFACE_LABELS[surface])
          const code = instanceCode('ResearchSample', './Research', { kind, surface, state })
          return {
            id: surface,
            title,
            code,
            fullWidth: true,
            reference: reference?.(() => [title], code),
            preview: (
              <ResearchSample
                key={`${kind}-${surface}-${state}-${revision}`}
                kind={kind}
                surface={surface}
                state={state}
              />
            ),
          }
        })}
      />
    </ExampleCategories>
  )
}
