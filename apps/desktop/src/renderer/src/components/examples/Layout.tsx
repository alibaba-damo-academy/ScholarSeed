import { Fragment, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, BookOpen, ChevronDown, ChevronRight, FileText } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import * as UI from '../ui'
import { LibraryGridHeader, LibraryGridRow } from '../business/Library'
import { ExampleCategories, ExampleChoice, ExampleControls, ExampleGrid } from './Example'
import { instanceCode, type SceneReference } from './Scene'
import { MarkdownSample } from './Markdown'
import { markdownTypes } from './prose'

const PAPER_KEYS = [
  'displayRevision.paper1',
  'displayRevision.paper2',
  'displayRevision.paper3',
  'displayRevision.paper4',
  'displayRevision.paper5',
  'displayRevision.paper6',
  'displayRevision.paper7',
  'displayRevision.paper8',
] as const
const PAPERS = [
  {
    id: 'rna',
    title: PAPER_KEYS[0],
    authors: 'Chen et al.',
    year: 2024,
    journal: 'Nature Medicine',
    children: [{ id: 'rna-supplement', titleKey: 'displayRevision.attachment' }],
  },
  { id: 'spatial', title: PAPER_KEYS[1], authors: 'Williams et al.', year: 2025, journal: 'Cell' },
  { id: 'crispr', title: PAPER_KEYS[2], authors: 'García et al.', year: 2023, journal: 'Science' },
  {
    id: 'protein',
    title: PAPER_KEYS[3],
    authors: 'Suzuki et al.',
    year: 2024,
    journal: 'Cancer Cell',
  },
  {
    id: 'cohort',
    title: PAPER_KEYS[4],
    authors: 'Patel et al.',
    year: 2022,
    journal: 'Nature Communications',
  },
  {
    id: 'graph',
    title: PAPER_KEYS[5],
    authors: 'Müller et al.',
    year: 2025,
    journal: 'Nature Biotechnology',
  },
  {
    id: 'rna-long',
    title: PAPER_KEYS[6],
    authors: 'Kim et al.',
    year: 2024,
    journal: 'Genome Biology',
  },
  {
    id: 'liquid',
    title: PAPER_KEYS[7],
    authors: 'Okafor et al.',
    year: 2023,
    journal: 'The Lancet Oncology',
  },
] as const
const VARIANTS = {
  card: [
    { id: 'emphasis', labelKey: 'displayRevision.emphasis' },
    { id: 'plain', labelKey: 'displayRevision.plain' },
    { id: 'elevated', labelKey: 'displayRevision.elevated' },
  ],
  divider: [
    { id: 'horizontal', labelKey: 'displayRevision.horizontal' },
    { id: 'vertical', labelKey: 'displayRevision.vertical' },
  ],
  'table-pagination': [
    { id: 'checkbox', labelKey: 'displayRevision.checkbox' },
    { id: 'radio', labelKey: 'displayRevision.radio' },
    { id: 'tree', labelKey: 'displayRevision.tree' },
    { id: 'fixed', labelKey: 'displayRevision.fixed' },
  ],
  carousel: [
    { id: 'basic', labelKey: 'displayRevision.basic' },
    { id: 'multiple', labelKey: 'displayRevision.multiple' },
    { id: 'vertical', labelKey: 'displayRevision.verticalCarousel' },
    { id: 'loop', labelKey: 'displayRevision.loop' },
  ],
  'scroll-area': [
    { id: 'vertical', labelKey: 'displayRevision.scrollVertical' },
    { id: 'horizontal', labelKey: 'displayRevision.scrollHorizontal' },
    { id: 'both', labelKey: 'displayRevision.scrollBoth' },
  ],
  resizable: [
    { id: 'independent', labelKey: 'displayRevision.independent' },
    { id: 'split', labelKey: 'displayRevision.split' },
    { id: 'sidebar', labelKey: 'displayRevision.sidebar' },
  ],
} as const
export type LayoutKind = keyof typeof VARIANTS | 'chart'

export function CardSample({
  variant = 'emphasis',
  shadow = false,
}: {
  variant?: 'emphasis' | 'plain' | 'elevated'
  shadow?: boolean
}): ReactNode {
  const { t } = useTranslation('examples')
  const title = t(
    variant === 'emphasis'
      ? 'displayRevision.recommend'
      : variant === 'plain'
        ? 'displayRevision.taskTitle'
        : 'displayRevision.citationTitle'
  )
  return (
    <UI.Card
      variant={variant}
      className={UI.cx('w-full', shadow ? '!shadow-[var(--vds-shadow-2-center)]' : '!shadow-none')}
    >
      <UI.CardHeader>
        <UI.CardTitle>{title}</UI.CardTitle>
      </UI.CardHeader>
      <UI.CardContent>
        {t(
          variant === 'emphasis'
            ? 'displayRevision.recommendBody'
            : variant === 'plain'
              ? 'displayRevision.taskBody'
              : 'displayRevision.citationBody'
        )}
      </UI.CardContent>
    </UI.Card>
  )
}

export function DividerSample({ vertical = false }: { vertical?: boolean }): ReactNode {
  const { t } = useTranslation('examples')
  return vertical ? (
    <div className="grid gap-[var(--vds-space-5)]">
      {[
        'text-[length:var(--vds-font-body-lv1)]',
        'text-[length:var(--vds-font-body-lv2)]',
        'text-[length:var(--vds-font-subhead)]',
        'text-[length:var(--vds-font-title)]',
      ].map((font) => (
        <div key={font} className={UI.cx('flex items-center gap-[var(--vds-space-3)]', font)}>
          <span>{t('displayRevision.research')}</span>
          <UI.Divider
            orientation="vertical"
            className="!h-[calc(1em-var(--vds-space-1))] !min-h-0 !self-auto"
          />
          <span>{t('displayRevision.methods')}</span>
        </div>
      ))}
    </div>
  ) : (
    <div className="grid gap-[var(--vds-space-4)]">
      <span>{t('displayRevision.methods')}</span>
      <UI.Divider />
      <span>{t('displayRevision.results')}</span>
    </div>
  )
}

const TABLE_PAGE_SIZE = 5
export function LibraryTableSample({
  variant = 'checkbox',
  pagination = true,
}: {
  variant?: string
  pagination?: boolean
}): ReactNode {
  const { t } = useTranslation('examples')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<string[]>([])
  const [expanded, setExpanded] = useState(false)
  const rows = pagination
    ? PAPERS.slice((page - 1) * TABLE_PAGE_SIZE, page * TABLE_PAGE_SIZE)
    : PAPERS
  const single = variant === 'radio'
  const toggle = (id: string, value: boolean) =>
    setSelected((current) =>
      single ? [id] : value ? [...new Set([...current, id])] : current.filter((item) => item !== id)
    )
  const grid =
    variant === 'fixed'
      ? 'var(--vds-space-10) minmax(0,var(--vds-library-output-search-width)) minmax(0,2fr) minmax(0,1fr) minmax(0,3fr)'
      : 'var(--vds-space-10) minmax(0,4fr) minmax(0,2fr) minmax(0,1fr) minmax(0,3fr)'
  const sticky =
    variant === 'fixed' ? 'sticky left-0 z-[var(--vds-z-local-decoration)] bg-inherit' : ''
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-3)]" data-testid="library-table-sample">
      <div
        role="table"
        aria-label={t('menu.table-pagination')}
        className={UI.cx(
          'min-w-0 overflow-x-auto rounded-[var(--vds-radius-6)] border border-[var(--vds-divider-default)]',
          variant === 'fixed' &&
            '[&_[role=row]>:nth-child(2)]:sticky [&_[role=row]>:nth-child(2)]:left-[var(--vds-space-10)] [&_[role=row]>:nth-child(2)]:z-[var(--vds-z-local-decoration)] [&_[role=row]>:nth-child(2)]:bg-inherit'
        )}
        style={
          {
            '--literature-grid-width':
              variant === 'fixed'
                ? 'calc(var(--vds-library-paper-width) + var(--vds-library-material-width))'
                : 'var(--vds-library-table-narrow-min-width)',
          } as CSSProperties
        }
      >
        <LibraryGridHeader role="row" style={{ gridTemplateColumns: grid }}>
          <div role="columnheader" className={UI.cx('grid h-full place-items-center', sticky)}>
            {!single && (
              <UI.Checkbox
                aria-label={t('displayRevision.all')}
                checked={
                  rows.every((row) => selected.includes(row.id))
                    ? true
                    : rows.some((row) => selected.includes(row.id))
                      ? 'mixed'
                      : false
                }
                onCheckedChange={(checked) =>
                  setSelected((current) =>
                    checked
                      ? [...new Set([...current, ...rows.map((row) => row.id)])]
                      : current.filter((id) => !rows.some((row) => row.id === id))
                  )
                }
              />
            )}
          </div>
          {[
            'displayRevision.title',
            'displayRevision.authors',
            'displayRevision.year',
            'displayRevision.journal',
          ].map((key) => (
            <span role="columnheader" key={key}>
              {t(key as 'displayRevision.title')}
            </span>
          ))}
        </LibraryGridHeader>
        {rows.map((row) => (
          <Fragment key={row.id}>
            <LibraryGridRow
              role="row"
              className={selected.includes(row.id) ? 'is-selected' : undefined}
              style={{ gridTemplateColumns: grid }}
            >
              <div role="cell" className={UI.cx('grid h-full place-items-center', sticky)}>
                {single ? (
                  <UI.Radio
                    name="example-paper"
                    value={row.id}
                    checked={selected.includes(row.id)}
                    onCheckedChange={() => toggle(row.id, true)}
                    aria-label={t('displayRevision.choose', { title: t(row.title) })}
                  />
                ) : (
                  <UI.Checkbox
                    aria-label={t('displayRevision.choose', { title: t(row.title) })}
                    checked={selected.includes(row.id)}
                    onCheckedChange={(checked) => toggle(row.id, checked === true)}
                  />
                )}
              </div>
              <span
                role="cell"
                className="flex items-center gap-[var(--vds-space-1)] text-[var(--vds-text-primary)]"
              >
                {variant === 'tree' && row.id === PAPERS[0].id && (
                  <UI.IconButton
                    size="xs"
                    variant="ghost"
                    icon={expanded ? <ChevronDown /> : <ChevronRight />}
                    label={t(expanded ? 'displayRevision.collapse' : 'displayRevision.expand')}
                    onClick={() => setExpanded((value) => !value)}
                  />
                )}
                <UI.EllipsisText tooltipPortalled>{t(row.title)}</UI.EllipsisText>
              </span>
              <span role="cell">{row.authors}</span>
              <span role="cell">{row.year}</span>
              <span role="cell">{row.journal}</span>
            </LibraryGridRow>
            {variant === 'tree' && row.id === PAPERS[0].id && expanded && (
              <LibraryGridRow role="row" style={{ gridTemplateColumns: grid }}>
                <span role="cell" />
                <span role="cell" className="flex items-center gap-[var(--vds-space-2)]">
                  <FileText className="size-[var(--vds-icon-7)]" />
                  {t(row.children[0].titleKey)}
                </span>
                <span role="cell" />
                <span role="cell" />
                <span role="cell" />
              </LibraryGridRow>
            )}
          </Fragment>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-[var(--vds-space-3)]">
        <span>{t('displayRevision.selected', { count: selected.length })}</span>
        {pagination && (
          <UI.Pagination
            page={page}
            pageCount={Math.ceil(PAPERS.length / TABLE_PAGE_SIZE)}
            onPageChange={setPage}
          />
        )}
      </div>
    </div>
  )
}

export function CarouselSample({ variant = 'basic' }: { variant?: string }): ReactNode {
  const { t } = useTranslation('examples')
  return (
    <div className="px-[var(--vds-space-10)] py-[var(--vds-space-10)]">
      <UI.Carousel
        className="!w-full"
        itemHeight="calc(var(--vds-component-preview-height) + var(--vds-space-6) * 2)"
        orientation={variant === 'vertical' ? 'vertical' : 'horizontal'}
        visibleItems={variant === 'multiple' ? 2 : 1}
        opts={{ loop: variant === 'loop' }}
      >
        <UI.CarouselContent>
          {PAPERS.slice(0, 5).map((paper, index) => (
            <UI.CarouselItem key={paper.id} className="bg-transparent p-[var(--vds-space-5)]">
              <div className="grid gap-[var(--vds-space-3)]">
                <BookOpen aria-hidden className="size-[var(--vds-icon-10)]" />
                <span className="text-[length:var(--vds-font-subhead)]">{t(paper.title)}</span>
                <span>
                  {paper.journal} · {paper.year}
                </span>
                <span>{t('atomicRevision.characterCount', { count: index + 1, limit: 5 })}</span>
              </div>
            </UI.CarouselItem>
          ))}
        </UI.CarouselContent>
        <UI.CarouselPrevious
          aria-label={t('displayRevision.previousSlide')}
          className={
            variant === 'vertical'
              ? '!top-[calc(var(--vds-space-10)*-1)]'
              : '!left-[calc(var(--vds-space-10)*-1)]'
          }
        >
          <ArrowLeft className="size-[var(--vds-icon-8)]" />
        </UI.CarouselPrevious>
        <UI.CarouselNext
          aria-label={t('displayRevision.nextSlide')}
          className={
            variant === 'vertical'
              ? '!bottom-[calc(var(--vds-space-10)*-1)]'
              : '!right-[calc(var(--vds-space-10)*-1)]'
          }
        >
          <ArrowRight className="size-[var(--vds-icon-8)]" />
        </UI.CarouselNext>
      </UI.Carousel>
    </div>
  )
}

export function ScrollSample({
  orientation = 'vertical',
}: {
  orientation?: 'vertical' | 'horizontal' | 'both'
}): ReactNode {
  const { t } = useTranslation('examples')
  return (
    <UI.ScrollArea
      orientation={orientation}
      viewportClassName="h-full !min-h-0"
      className="h-[var(--vds-component-preview-height)] w-full rounded-[var(--vds-radius-4)] border border-[var(--vds-divider-default)]"
    >
      <div
        className={
          orientation === 'horizontal'
            ? 'flex w-max gap-[var(--vds-space-4)] p-[var(--vds-space-4)]'
            : UI.cx(
                'grid gap-[var(--vds-space-3)] p-[var(--vds-space-4)]',
                orientation === 'both' && 'min-w-[calc(100%+var(--vds-component-preview-height))]'
              )
        }
      >
        {PAPERS.map((paper) => (
          <Fragment key={paper.id}>
            <div
              className={UI.cx(
                'grid gap-[var(--vds-space-2)] py-[var(--vds-space-2)]',
                orientation === 'horizontal' && 'w-[var(--vds-component-preview-height)]'
              )}
            >
              <span>{t(paper.title)}</span>
              <span className="text-[var(--vds-text-tertiary)]">
                {paper.authors} · {paper.journal} · {paper.year}
              </span>
            </div>
            {orientation !== 'horizontal' && <UI.Divider />}
          </Fragment>
        ))}
      </div>
    </UI.ScrollArea>
  )
}

function ResearchSkeleton({ reader = false }: { reader?: boolean }): ReactNode {
  const { t } = useTranslation('examples')
  return (
    <div className="grid h-full min-w-0 content-start gap-[var(--vds-space-4)] overflow-hidden p-[var(--vds-space-4)]">
      <span>{t(reader ? 'displayRevision.workbench' : 'displayRevision.conversation')}</span>
      {reader && (
        <UI.Tabs defaultValue="paper">
          <UI.TabsList appearance="navigation">
            <UI.TabsTrigger value="paper">{t('displayRevision.research')}</UI.TabsTrigger>
            <UI.TabsTrigger value="protocol">{t('displayRevision.protocol')}</UI.TabsTrigger>
          </UI.TabsList>
        </UI.Tabs>
      )}
      {[85, 60, 95, 72].map((width) => (
        <UI.Skeleton key={width} width={`${width}%`} />
      ))}
    </div>
  )
}

export function ResizableSample({ variant = 'independent' }: { variant?: string }): ReactNode {
  const { t } = useTranslation('examples')
  const [offset, setOffset] = useState(0)
  const base = useRef(0)
  const host = useRef<HTMLDivElement>(null)
  if (variant !== 'independent')
    return (
      <div className="h-[calc(var(--vds-component-preview-height)*1.5)] overflow-hidden rounded-[var(--vds-radius-4)] border border-[var(--vds-divider-default)]">
        <UI.ResizablePanel
          leftPanel={<ResearchSkeleton />}
          rightPanel={<ResearchSkeleton reader />}
          leftWidth={variant === 'sidebar' ? '30%' : '50%'}
        />
      </div>
    )
  return (
    <div className="grid gap-[var(--vds-space-3)]">
      <output>{t('displayRevision.offset', { count: offset })}</output>
      <div
        ref={host}
        data-testid="independent-resize"
        className="relative flex h-[var(--vds-component-preview-height)] overflow-hidden rounded-[var(--vds-radius-4)] border border-[var(--vds-divider-default)]"
        style={{ '--vds-example-resize-offset': `${offset}px` } as CSSProperties}
      >
        <div className="w-[calc(50%+var(--vds-example-resize-offset))] min-w-0 shrink-0">
          <ResearchSkeleton />
        </div>
        <div className="min-w-0 flex-1">
          <ResearchSkeleton reader />
        </div>
        <UI.ResizableHandle
          aria-label={t('displayRevision.drag')}
          className="!absolute inset-y-0 left-[calc(50%+var(--vds-example-resize-offset))] !h-full !w-[var(--vds-space-3)] -translate-x-1/2"
          onResizeStart={() => {
            base.current = offset
          }}
          onOffsetChange={(delta) => {
            const bound = (host.current?.clientWidth ?? 0) * 0.35
            setOffset(Math.round(Math.max(-bound, Math.min(bound, base.current + delta))))
          }}
        />
      </div>
    </div>
  )
}

export function LayoutSample({
  kind,
  variant,
  shadow,
  pagination,
}: {
  kind: LayoutKind
  variant?: string
  shadow?: boolean
  pagination?: boolean
}): ReactNode {
  if (kind === 'card')
    return <CardSample variant={variant as 'emphasis' | 'plain' | 'elevated'} shadow={shadow} />
  if (kind === 'divider') return <DividerSample vertical={variant === 'vertical'} />
  if (kind === 'table-pagination')
    return <LibraryTableSample variant={variant} pagination={pagination} />
  if (kind === 'carousel') return <CarouselSample variant={variant} />
  if (kind === 'scroll-area')
    return <ScrollSample orientation={variant as 'vertical' | 'horizontal' | 'both'} />
  if (kind === 'resizable') return <ResizableSample variant={variant} />
  return <MarkdownSample kind="charts" scene={variant} />
}

export function LayoutScenes({
  kind,
  reference,
}: {
  kind: LayoutKind
  reference?: SceneReference
}): ReactNode {
  const { t } = useTranslation('examples')
  const [shadow, setShadow] = useState(false)
  const [pagination, setPagination] = useState(true)
  const [revision, setRevision] = useState(0)
  const [category, setCategory] = useState('')
  const [barVariant, setBarVariant] = useState('bar')
  const choices =
    kind === 'chart'
      ? markdownTypes
          .find((item) => item.id === 'charts')!
          .scenes.filter((item) => item.id !== 'grouped' && item.id !== 'stacked')
          .map((item) => ({ id: item.id, labelKey: item.labelKey }))
      : VARIANTS[kind]
  const items = choices.map((item) => {
    const title = t(item.labelKey)
    const props = {
      kind,
      variant: kind === 'chart' && item.id === 'bar' ? barVariant : item.id,
      shadow,
      pagination,
    }
    const code = instanceCode('LayoutSample', './Layout', props)
    return {
      id: item.id,
      label: title,
      content: (
        <>
          <ExampleControls
            onReset={() => {
              setShadow(false)
              setPagination(true)
              setRevision((value) => value + 1)
              setBarVariant('bar')
            }}
          >
            {kind === 'chart' && item.id === 'bar' && (
              <ExampleChoice
                label={t('displayRevision.style')}
                value={barVariant}
                options={markdownTypes
                  .find((entry) => entry.id === 'charts')!
                  .scenes.filter((entry) => ['bar', 'grouped', 'stacked'].includes(entry.id))
                  .map((entry) => ({ value: entry.id, label: t(entry.labelKey) }))}
                onChange={setBarVariant}
              />
            )}
            {(kind === 'card' || kind === 'table-pagination') && (
              <ExampleChoice
                label={t(kind === 'card' ? 'displayRevision.shadow' : 'displayRevision.pagination')}
                value={(kind === 'card' ? shadow : pagination) ? 'yes' : 'no'}
                options={[
                  { value: 'yes', label: t('displayRevision.yes') },
                  { value: 'no', label: t('displayRevision.no') },
                ]}
                onChange={(value) =>
                  kind === 'card' ? setShadow(value === 'yes') : setPagination(value === 'yes')
                }
              />
            )}
          </ExampleControls>
          <ExampleGrid
            examples={[
              {
                id: `${kind}:${item.id}`,
                title,
                code,
                fullWidth: kind !== 'divider',
                reference: reference?.(() => [title], code),
                preview: <LayoutSample key={`${item.id}-${revision}-${pagination}`} {...props} />,
              },
            ]}
          />
        </>
      ),
    }
  })
  const current = items.find((item) => item.id === category) ?? items[0]
  return (
    <ExampleCategories
      label={t('contextExamples.categories')}
      value={current.id}
      options={items.map((item) => ({ value: item.id, label: item.label }))}
      onChange={setCategory}
    >
      {current.content}
    </ExampleCategories>
  )
}
