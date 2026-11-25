import { lazy, Suspense, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPortal,
  AlertDialogTitle,
  AlertDialogTrigger,
  Badge,
  Button,
  Checkbox,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
} from '../../components/ui'
import type { LiteratureAttachmentSummary } from '../../contracts/literature'
import {
  literatureDocumentSource,
  type LiteratureMigrationEntry,
  type LiteratureMigrationPreview,
  type LiteratureVersionChoice,
  type LiteratureVersionLocation,
} from './api'

const PdfExcerpt = lazy(() => import('../workbench/pdf/Excerpt'))
const STACK = 'grid min-w-0 gap-[var(--vds-space-2)]'
const ACTIONS = 'flex flex-wrap items-center gap-[var(--vds-space-2)]'
const MUTED = 'text-[var(--vds-text-secondary)]'
const HEADING = 'font-[var(--vds-fw-medium)]'
const FILTERS = ['all', 'ready', 'review', 'migrated'] as const
type Filter = (typeof FILTERS)[number]
type Choice = LiteratureVersionChoice
type SearchDraft = { text: string; page: string }
const EMPTY_DRAFT = { text: '', page: '' }

const STATUS_LABEL = {
  ready: 'versions.migration.ready',
  review: 'versions.migration.review',
  migrated: 'versions.migration.migrated',
} as const

function sameLocation(location: LiteratureVersionLocation, choice: Choice | undefined): boolean {
  return choice !== undefined && !choice.manual && location.page === choice.page && location.start === choice.start
}

export function LiteratureMigration({
  literatureId,
  origin,
  destination,
  entries,
  initialEntryId,
  analysis,
  busy,
  choices,
  drafts,
  onChoose,
  onChooseReliable,
  onRetrySuggestions,
  onDraft,
  onFind,
  onCommit,
  onReset,
  onOpenPage,
  onOpenReader,
}: {
  literatureId: string
  origin: LiteratureAttachmentSummary
  destination: LiteratureAttachmentSummary
  entries: LiteratureMigrationEntry[]
  initialEntryId?: string
  analysis?: LiteratureMigrationPreview['analysis']
  busy: boolean
  choices: Record<string, Choice>
  drafts: Record<string, SearchDraft>
  onChoose: (id: string, location?: Choice) => void
  onChooseReliable: () => void
  onRetrySuggestions: () => void
  onDraft: (id: string, draft: SearchDraft) => void
  onFind: (id: string, draft: SearchDraft) => void
  onCommit: () => void
  onReset: () => void
  onOpenPage: (attachment: string, page: number) => void
  onOpenReader: (entry: LiteratureMigrationEntry, page: number) => void
}): React.JSX.Element {
  const { t } = useTranslation('literature')
  const { t: ui } = useTranslation('ui')
  const [filter, setFilter] = useState<Filter>('all')
  const [selectedId, setSelectedId] = useState(initialEntryId)
  const [viewed, setViewed] = useState<{ entryId: string; choice: LiteratureVersionLocation }>()
  const [retained, setRetained] = useState<Set<string>>(() => new Set())
  const originalSource = useMemo(
    () => literatureDocumentSource(literatureId, origin),
    [literatureId, origin]
  )
  const targetSource = useMemo(
    () => literatureDocumentSource(literatureId, destination),
    [literatureId, destination]
  )
  const sorted = entries.toSorted((first, second) => first.original.page - second.original.page)
  const visible = filter === 'all' ? sorted : sorted.filter((entry) => entry.state === filter)
  const selected = visible.find((entry) => entry.id === selectedId) ?? visible[0]
  const ready = entries.filter((entry) => entry.state === 'ready').length
  const bulkEntries = entries.filter((entry) => entry.state === 'ready' && !choices[entry.id]?.manual)
  const allReadySelected = bulkEntries.every((entry) => choices[entry.id])
  const review = entries.filter((entry) => entry.state === 'review').length
  const migrated = entries.length - ready - review
  const filterLabels = {
    all: t('versions.migration.allCount', { count: entries.length }),
    ready: t('versions.migration.readyCount', { count: ready }),
    review: t('versions.migration.reviewCount', { count: review }),
    migrated: t('versions.migration.migratedCount', { count: migrated }),
  }
  const chosen = selected && choices[selected.id]
  const viewedLocation = viewed?.entryId === selected?.id ? viewed?.choice : chosen
  const candidate =
    selected?.locations.find((location) => sameLocation(location, viewedLocation)) ??
    selected?.locations[0]
  const hint = selected?.hint
  const showingHint = Boolean(hint && viewed?.entryId !== selected?.id && !chosen)
  const targetAnchor = selected?.saved ?? (chosen?.manual ? chosen : showingHint ? undefined : candidate)
  const suggestedPage = targetAnchor?.page ?? hint?.page
  const draft = selected ? (drafts[selected.id] ?? EMPTY_DRAFT) : EMPTY_DRAFT
  const canCommit = Object.keys(choices).length > 0
  if (!entries.length)
    return <p data-testid="literature-version-migration">{t('versions.noMarks')}</p>

  return (
    <section
      className="grid min-w-0 gap-[var(--vds-space-3)] border-t border-[var(--vds-divider-default)] pt-[var(--vds-space-3)]"
      data-testid="literature-version-migration"
    >
      <div className="flex flex-wrap items-center justify-between gap-[var(--vds-space-2)]">
        <div className={ACTIONS}>
          <h3 className={HEADING}>{t('versions.migration.list')}</h3>
          <Select value={filter} onValueChange={(value) => setFilter(value as Filter)}>
            <SelectTrigger aria-label={t('versions.migration.filter')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FILTERS.map((option) => (
                <SelectItem key={option} value={option}>
                  {filterLabels[option]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className={ACTIONS}>
          {migrated > 0 && (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="secondary" size="sm" disabled={busy}>
                  {t('versions.migration.reset')}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogPortal>
                <AlertDialogContent
                  tone="danger"
                  className="!z-[var(--vds-z-dialog-nested)]"
                  overlayClassName="!z-[var(--vds-z-dialog-nested-overlay)]"
                >
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t('versions.migration.reset')}</AlertDialogTitle>
                    <AlertDialogDescription>
                      {t('versions.migration.resetDescription', {
                        count: migrated,
                        original: origin.name,
                        target: destination.name,
                      })}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{ui('cancel')}</AlertDialogCancel>
                    <AlertDialogAction variant="danger" disabled={busy} onClick={onReset}>
                      {t('versions.migration.resetConfirm')}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialogPortal>
            </AlertDialog>
          )}
          {bulkEntries.length > 0 && (
            <Button variant="secondary" size="sm" disabled={busy} onClick={onChooseReliable}>
              {t(allReadySelected ? 'versions.clearReliable' : 'versions.selectReliable')}
            </Button>
          )}
          {migrated < entries.length && (
            <Button size="sm" disabled={busy || !canCommit} onClick={onCommit}>
              {t('versions.confirm', { count: Object.keys(choices).length })}
            </Button>
          )}
        </div>
      </div>
      <div className={ACTIONS} data-testid="literature-migration-counts">
        <Badge>{filterLabels.ready}</Badge>
        <Badge>{filterLabels.review}</Badge>
        <Badge tone="brand">{filterLabels.migrated}</Badge>
      </div>
      {analysis && analysis.checked < analysis.total && (
        <div className={ACTIONS}>
          <p role="status">{t('versions.migration.analysisUnavailable')}</p>
          <Button size="sm" variant="secondary" disabled={busy} onClick={onRetrySuggestions}>
            {t('versions.migration.retrySuggestions')}
          </Button>
        </div>
      )}
      <div className="grid min-w-0 items-start gap-[var(--vds-space-4)] sm:grid-cols-[minmax(0,1fr)_minmax(0,3fr)]">
        <ul
          aria-label={t('versions.migration.list')}
          className="max-h-[var(--vds-library-migration-list-height)] min-w-0 overflow-y-auto rounded-[var(--vds-radius-4)] border border-[var(--vds-divider-default)]"
        >
          {visible.map((entry) => (
            <li
              key={entry.id}
              className="flex items-center border-b border-[var(--vds-divider-default)] last:border-b-0"
            >
              {entry.state === 'ready' && entry.locations[0]?.precise && (
                <div className="shrink-0 pl-[var(--vds-space-2)]">
                  <Checkbox
                    size="small"
                    checked={Boolean(choices[entry.id])}
                    aria-label={t('versions.selectLocation', {
                      page: entry.locations[0].page,
                      snippet: entry.original.text,
                    })}
                    disabled={busy}
                    onCheckedChange={(checked) => onChoose(entry.id, checked ? entry.locations[0] : undefined)}
                  />
                </div>
              )}
              <Button
                unstyled
                aria-pressed={entry.id === selected?.id}
                data-testid="literature-migration-row"
                data-mark-id={entry.id}
                data-state={entry.state}
                className="grid w-full min-w-0 gap-[var(--vds-space-1)] px-[var(--vds-space-2)] py-[var(--vds-space-2)] text-left hover:bg-[var(--vds-surface-muted)] aria-pressed:bg-[var(--vds-brand-light-bg-default)] focus-visible:outline focus-visible:outline-inset focus-visible:outline-[var(--vds-brand-6)]"
                onClick={() => {
                  setSelectedId(entry.id)
                  setViewed(undefined)
                }}
              >
                <span className={ACTIONS}>
                  {t('versions.migration.pageFlow', {
                    from: entry.original.page,
                    to:
                      entry.saved?.page ??
                      choices[entry.id]?.page ??
                      entry.hint?.page ??
                      entry.locations[0]?.page ??
                      '—',
                  })}
                  <Badge tone={entry.state === 'migrated' ? 'brand' : 'neutral'}>
                    {t(retained.has(entry.id) && !choices[entry.id]
                      ? 'versions.migration.retained'
                      : STATUS_LABEL[entry.state])}
                  </Badge>
                </span>
                <span className="truncate">
                  {entry.original.text || entry.comments[0] || t('versions.migration.annotation')}
                </span>
              </Button>
            </li>
          ))}
          {!visible.length && (
            <li className="p-[var(--vds-space-2)]">{t('versions.migration.noFilteredRows')}</li>
          )}
        </ul>

        {selected && (
          <section className={STACK} data-testid="literature-annotation-comparison">
            <div className="flex flex-wrap items-center justify-between gap-[var(--vds-space-2)]">
              <h3 className={HEADING}>{t('versions.migration.compare')}</h3>
              {candidate && (selected.locations.length > 1 || showingHint) && (
                <Select
                  value={showingHint ? 'hint' : String(selected.locations.indexOf(candidate))}
                  onValueChange={(index) => {
                    const choice = selected.locations[Number(index)]
                    setViewed(choice ? { entryId: selected.id, choice } : undefined)
                  }}
                >
                  <SelectTrigger aria-label={t('versions.migration.candidates')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {hint && <SelectItem value="hint">{t('versions.migration.weak')}</SelectItem>}
                    {selected.locations.map((location, index) => (
                      <SelectItem key={location.start + ':' + location.page} value={String(index)}>
                        {t('versions.migration.candidate', {
                          index: index + 1,
                          page: location.page,
                        })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            <div className="grid min-w-0 items-start gap-[var(--vds-space-2)] sm:grid-cols-2">
              <section className="grid min-w-0 gap-[var(--vds-space-2)] rounded-[var(--vds-radius-4)] border border-[var(--vds-divider-default)] bg-[var(--vds-surface-muted)] p-[var(--vds-space-2)]">
                <header className="flex flex-wrap items-center justify-between gap-[var(--vds-space-1)]">
                  <h4 className={HEADING}>
                    {t('versions.sourcePage', { page: selected.original.page })}
                  </h4>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => onOpenPage(origin.id, selected.original.page)}
                  >
                    {t('versions.openSource')}
                  </Button>
                </header>
                <Suspense fallback={<Spinner size="sm" />}>
                  <PdfExcerpt
                    source={originalSource}
                    anchor={selected.original}
                    label={t('versions.sourcePage', { page: selected.original.page })}
                    unavailable={t('versions.migration.previewUnavailable')}
                  />
                </Suspense>
                {selected.original.text && (
                  <p className="wrap-anywhere">{selected.original.text}</p>
                )}
                {selected.comments.length > 0 && (
                  <div className={STACK}>
                    <h4 className={HEADING}>{t('versions.migration.comments')}</h4>
                    {selected.comments.map((comment, index) => (
                      <p className="whitespace-pre-wrap wrap-anywhere" key={index}>{comment}</p>
                    ))}
                  </div>
                )}
              </section>
              <section className="grid min-w-0 gap-[var(--vds-space-2)] rounded-[var(--vds-radius-4)] border border-[var(--vds-divider-default)] bg-[var(--vds-surface-muted)] p-[var(--vds-space-2)]">
                <header className="flex flex-wrap items-center justify-between gap-[var(--vds-space-1)]">
                  <h4 className={HEADING}>
                    {targetAnchor
                      ? t(
                          selected.saved
                            ? 'versions.migration.savedPage'
                            : chosen?.manual
                            ? 'versions.migration.selectedPage'
                            : 'versions.migration.candidatePage',
                          { page: targetAnchor.page }
                        )
                      : suggestedPage
                        ? t('versions.migration.hintPage', { page: suggestedPage })
                        : t('versions.target')}
                  </h4>
                  {selected.state === 'review' && (
                    <Button variant="secondary" size="sm" disabled={busy}
                      onClick={() => onOpenReader(selected, suggestedPage ?? 1)}>
                      {t('versions.migration.openReader')}
                    </Button>
                  )}
                  {selected.state !== 'review' && targetAnchor && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => onOpenPage(destination.id, targetAnchor.page)}
                    >
                      {t('versions.openPage', { page: targetAnchor.page })}
                    </Button>
                  )}
                </header>
                {selected.state === 'review' && (
                  <div className={ACTIONS}>
                    <Badge>{t(showingHint || !targetAnchor ? 'versions.migration.weak' : 'versions.migration.likely')}</Badge>
                    {selected.meaning_changed && <Badge tone="brand">{t('versions.migration.meaningChanged')}</Badge>}
                  </div>
                )}
                {selected.reason && <p>{selected.reason}</p>}
                {targetAnchor && (
                  <Suspense fallback={<Spinner size="sm" />}>
                    <PdfExcerpt
                      source={targetSource}
                      anchor={targetAnchor}
                      candidate={!selected.saved}
                      label={t('versions.migration.targetPreview')}
                      unavailable={t('versions.migration.previewUnavailable')}
                    />
                  </Suspense>
                )}
                <p className={targetAnchor ? 'wrap-anywhere' : MUTED}>
                  {targetAnchor
                    ? (chosen?.manual || selected.saved ? targetAnchor.text : candidate?.context || targetAnchor.text)
                    : hint?.text || t('versions.migration.noCandidate')}
                </p>
                {selected.saved_comments?.length ? (
                  <div className={STACK}>
                    <h4 className={HEADING}>{t('versions.migration.savedComments')}</h4>
                    {selected.saved_comments.map((comment, index) => (
                      <p className="whitespace-pre-wrap wrap-anywhere" key={index}>{comment}</p>
                    ))}
                  </div>
                ) : null}
              </section>
            </div>
            {selected.state !== 'migrated' && (chosen?.manual || (candidate?.precise && !showingHint)) && (
              <Checkbox
                checked={chosen?.manual || Boolean(candidate && sameLocation(candidate, chosen))}
                disabled={busy}
                label={t('versions.selectLocation', {
                  page: targetAnchor?.page ?? 1,
                  snippet: chosen?.manual ? chosen.text : candidate?.context ?? '',
                })}
                onCheckedChange={(checked) =>
                  onChoose(selected.id, checked ? (chosen?.manual ? chosen : candidate) : undefined)
                }
              />
            )}
            {selected.state === 'review' && (
              <div className={ACTIONS}>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    onChoose(selected.id)
                    setRetained((current) => new Set(current).add(selected.id))
                  }}
                >
                  {t('versions.migration.keepOriginal')}
                </Button>
                <Input
                  value={draft.text}
                  disabled={busy}
                  maxLength={12000}
                  placeholder={t('versions.targetText')}
                  aria-label={t('versions.targetText')}
                  onChange={(event) => onDraft(selected.id, { ...draft, text: event.target.value })}
                  className="min-w-0 flex-1"
                />
                <Input
                  type="number"
                  min={1}
                  value={draft.page}
                  disabled={busy}
                  placeholder={t('versions.targetPage')}
                  aria-label={t('versions.targetPage')}
                  onChange={(event) => onDraft(selected.id, { ...draft, page: event.target.value })}
                  className="w-auto"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy || !draft.text.trim()}
                  onClick={() => {
                    setViewed(undefined)
                    onFind(selected.id, draft)
                  }}
                >
                  {t('versions.findLocation')}
                </Button>
              </div>
            )}
          </section>
        )}
      </div>
      <p className={MUTED}>{t('versions.migrationHelp')}</p>
    </section>
  )
}
