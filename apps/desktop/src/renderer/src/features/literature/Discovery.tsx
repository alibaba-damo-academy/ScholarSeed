import React, { useCallback, useContext, useEffect, useRef, useState } from 'react'
import {
  Link2,
  ThumbsUp,
  ThumbsDown,
  BookmarkCheck,
  Search,
  RefreshCw,
  HandHelping,
  Newspaper,
  SlidersHorizontal,
  Plus,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { IconFont } from '../../components/primitive'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Page,
  ScrollArea,
  Tooltip,
  Tabs,
  TabsList,
  TabsTrigger,
  useToast,
  Input,
  IconButton,
  Tag,
  Popover,
  PopoverTrigger,
  PopoverContent,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '../../components/ui'
import { useApp } from '../../store'
import { PaperThumbnail } from './Thumbnail'
import {
  DiscoveryFeedContext,
  visibleFeedMode,
  recommendationBatch,
  createInterest,
  INTEREST_TEXT_LIMIT,
  type DiscoveryInterest,
} from './feed'
import { writeClipboard } from '../../components/primitive/clipboard'
import { Reader } from './Reader'
import { Subjects } from './Subjects'
import { DISCIPLINES, DISCIPLINE_GROUPS, filterHotPapers } from './disciplines'
import { ScheduleCreationContext, WebNavigationContext } from '../../contracts/navigation'
import { catalogue, useCatalogue } from './catalog'
import type { LiteratureSearchPaper } from '../../contracts/literature'
import { isAttachmentAvailable } from '../../contracts/literature'
import { JoinLibraryMenu } from './JoinMenu'
import {
  createLiteratureSearch,
  loadSearchLibraryStatus,
  listAllLiteratures,
  getLiterature,
  fetchArxivFulltext,
  LiteratureApiError,
} from './api'
import { literatureTasks } from './tasks'
import { fulltextFailureMessageKey } from './error'
import { pushLibItem } from './join'
import { resolveReadingRecord } from './continuation'
import {
  CURATED_PAPERS,
  TOPIC_LABELS,
  DISCOVERY_EDITION,
  type CuratedPaper,
} from './recommendations'

const ICON = 'size-[var(--vds-icon-8)] shrink-0'
const SECONDARY = 'text-[var(--vds-text-secondary)]'
const META =
  'text-[length:var(--vds-discovery-meta)] leading-[var(--vds-discovery-small-line)] text-[var(--vds-text-tertiary)]'
const FEED_TAB =
  '!h-[var(--vds-space-8)] !gap-[calc(var(--vds-space-3)/2)] !py-[calc(var(--vds-space-3)/2)] !ps-[var(--vds-space-2)] !pe-[var(--vds-space-3)] !rounded-[var(--vds-radius-4)] !shadow-none [font-family:var(--vds-font-serif)] !text-[length:var(--vds-font-subhead)] !font-[var(--vds-fw-semibold)] !leading-[var(--vds-space-5)] !text-[var(--vds-text-tertiary)] data-[state=active]:!bg-[var(--vds-brand-light-bg-default)] data-[state=active]:!text-[var(--vds-brand-text-primary)]'

export function Discovery(): React.JSX.Element {
  const { state, act } = useApp()
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const searchPending = useRef(false)
  const { t, i18n } = useTranslation('literature')
  const feed = useContext(DiscoveryFeedContext)
  const [requestedMode, setMode] = useState('hot')
  const [batch, setBatch] = useState(0)
  const [interestDraft, setInterestDraft] = useState('')
  const [preferencesOpen, setPreferencesOpen] = useState(false)
  const [addingInterest, setAddingInterest] = useState(false)
  useEffect(() => {
    if (state.onboarding.discoveryPreferencesSeen) return
    setPreferencesOpen(true)
    act.markDiscoveryPreferencesSeen()
  }, [state.onboarding.discoveryPreferencesSeen, act])
  const [customInterests, setCustomInterests] = useState<DiscoveryInterest[]>([])
  const interestInput = useRef<HTMLInputElement>(null)
  const addInterest = (): void => {
    const interest = createInterest(interestDraft, customInterests)
    if (!interest) return
    if (!customInterests.some((item) => item.id === interest.id)) {
      setCustomInterests((current) => [...current, interest])
    }
    setInterestDraft('')
    setAddingInterest(false)
  }
  const openInterestDialog = (): void => {
    setPreferencesOpen(false)
    setInterestDraft('')
    setAddingInterest(true)
  }
  const mode = visibleFeedMode(requestedMode, feed)
  const { toast } = useToast()
  const search = async (): Promise<void> => {
    if (!query.trim() || searchPending.current) return
    searchPending.current = true
    setSearching(true)
    try {
      act.openLiteratureSearch(await createLiteratureSearch(query.trim()))
    } catch {
      toast({ title: t('panel.error.searchFailed'), tone: 'error' })
    } finally {
      searchPending.current = false
      setSearching(false)
    }
  }
  const createSchedule = useContext(ScheduleCreationContext)
  const [hidden, setHidden] = useState<string[]>([])
  const [votes, setVotes] = useState<Record<string, 'like' | 'dislike' | undefined>>({})
  const navigateWeb = useContext(WebNavigationContext)
  const { reload, discovery } = useCatalogue()
  const { topic } = discovery
  const topicGroup = DISCIPLINE_GROUPS.find((item) => item.id === topic)
  const setTopic = (topic: string): void => catalogue.discovery({ topic })
  const paper = CURATED_PAPERS.find((item) => item.id === discovery.paperId) ?? null
  const setPaper = (paper: CuratedPaper | null): void =>
    catalogue.discovery({ paperId: paper?.id ?? null, scroll: 0 })
  const listRef = useRef<HTMLDivElement>(null)
  const scrollPosition = useRef(0)
  const lastCard = useRef<HTMLButtonElement | null>(null)
  const lastCardId = useRef('')
  const [saved, setSaved] = useState<string[]>([])
  const [continuing, setContinuing] = useState(false)
  const [continueError, setContinueError] = useState<string | null>(null)
  const continuePending = useRef(false)
  const readingRecords = useRef(new Map<string, string>())
  const [fetchingPaper, setFetchingPaper] = useState<string | null>(null)
  const [fulltextReady, setFulltextReady] = useState<string[]>([])
  const [fulltextError, setFulltextError] = useState<{ id: string; message: string } | null>(null)
  const ensureReadingRecord = async (item: CuratedPaper): Promise<string> => {
    const id =
      readingRecords.current.get(item.id) ??
      (await resolveReadingRecord(item.metadata, saved.includes(item.metadata.paper_id), {
        find: (q) => listAllLiteratures({ q }),
        join: () => pushLibItem([item.metadata], { path: [] }),
      }))
    readingRecords.current.set(item.id, id)
    setSaved((current) =>
      current.includes(item.metadata.paper_id) ? current : [...current, item.metadata.paper_id]
    )
    catalogue.reload()
    return id
  }
  const acquireFulltext = async (item: CuratedPaper): Promise<void> => {
    if (continuePending.current) return
    continuePending.current = true
    setFetchingPaper(item.id)
    setFulltextError(null)
    try {
      const id = await ensureReadingRecord(item)
      const existing = await getLiterature(id)
      const detail = isAttachmentAvailable(existing.primary_attachment)
        ? existing
        : await literatureTasks.run(id, 'fulltext', () => fetchArxivFulltext(id))
      if (!isAttachmentAvailable(detail.primary_attachment)) throw new Error('fulltext_unavailable')
      setFulltextReady((current) => [...new Set([...current, item.id])])
      catalogue.reload()
    } catch (error) {
      setFulltextError({
        id: item.id,
        message: t(
          fulltextFailureMessageKey(
            error instanceof LiteratureApiError ? error.failure.code : undefined
          )
        ),
      })
    } finally {
      continuePending.current = false
      setFetchingPaper(null)
    }
  }
  const continueReading = async (item: CuratedPaper): Promise<void> => {
    if (continuePending.current) return
    continuePending.current = true
    setContinuing(true)
    setContinueError(null)
    try {
      const id = await ensureReadingRecord(item)
      if (catalogue.getSnapshot().discovery.paperId !== item.id) return
      if (!(await act.openLiteratureItem(id, '', { assistantOpen: false, detailView: 'reading' })))
        throw new Error('reading_open_failed')
    } catch {
      setContinueError(item.id)
    } finally {
      continuePending.current = false
      setContinuing(false)
    }
  }
  const language = i18n.resolvedLanguage?.startsWith('zh') ? 'zh' : 'en'
  const personalBatch = recommendationBatch(feed, batch, hidden)
  const visible =
    mode === 'personal'
      ? personalBatch.entries.flatMap((entry) => {
          const match = CURATED_PAPERS.find(
            (item) => item.id === entry.paperId && !hidden.includes(item.id)
          )
          return match ? [match] : []
        })
      : filterHotPapers(
          CURATED_PAPERS.filter((item) => !hidden.includes(item.id)),
          topic
        )

  const openPaper = (item: CuratedPaper, trigger?: HTMLButtonElement): void => {
    scrollPosition.current = listRef.current?.scrollTop ?? scrollPosition.current
    lastCard.current = trigger ?? null
    lastCardId.current = item.id
    setPaper(item)
  }
  useEffect(() => {
    let active = true
    void loadSearchLibraryStatus(CURATED_PAPERS.map((item) => item.metadata))
      .then((ids) => {
        if (active) setSaved(ids)
      })
      .catch(() => {
        if (active) toast({ title: t('discovery.prototype.libraryFailed'), tone: 'error' })
      })
    return () => {
      active = false
    }
  }, [reload, t, toast])
  const attachListViewport = useCallback((viewport: HTMLDivElement | null) => {
    listRef.current = viewport
    if (viewport) {
      viewport.scrollTop = scrollPosition.current
      lastCard.current?.focus({ preventScroll: true })
    }
  }, [])
  const admissionMetadata = (
    metadata: LiteratureSearchPaper,
    iconOnly = false
  ): React.JSX.Element =>
    saved.includes(metadata.paper_id) ? (
      iconOnly ? (
        <Tooltip content={t('join.added')} portalled side="top">
          <IconButton
            label={t('join.added')}
            title={undefined}
            icon={<BookmarkCheck />}
            className="!text-[var(--vds-brand-text-primary)] !bg-[var(--vds-brand-light-bg-default)]"
            variant="ghost"
            size="xs"
            aria-disabled="true"
          />
        </Tooltip>
      ) : (
        <Badge tone="success">{t('join.added')}</Badge>
      )
    ) : (
      <JoinLibraryMenu
        papers={[metadata]}
        label={t('discovery.prototype.joinLibrary')}
        icon={iconOnly ? <Plus className={ICON} /> : undefined}
        iconOnly={iconOnly}
        showChevron={false}
        className={
          iconOnly
            ? '!size-[var(--vds-control-height-md)] !min-w-[var(--vds-control-height-md)] !p-0 [&_svg]:!size-[var(--vds-icon-8)] !border !border-[var(--vds-divider-default)] !rounded-[var(--vds-radius-4)] !text-[var(--vds-text-tertiary)] !bg-[var(--vds-bg-white-default)] hover:!bg-[var(--vds-bg-gray-hover)]'
            : '!bg-[var(--vds-bg-white-default)] hover:!bg-[var(--vds-bg-gray-default)]'
        }
        onJoined={() => setSaved((current) => [...current, metadata.paper_id])}
      />
    )
  const admission = (item: CuratedPaper): React.JSX.Element => admissionMetadata(item.metadata)
  const openOriginal = async (url: string): Promise<void> => {
    try {
      navigateWeb(url)
    } catch {
      toast({ title: t('discovery.curated.openFailed'), tone: 'error' })
    }
  }

  const scheduleEntry = (): React.JSX.Element => (
    <Button
      variant="primary"
      size="md"
      icon={
        <IconFont type="icon-line-operation-add" className="!text-[length:var(--vds-icon-7)]" />
      }
      className="min-w-[var(--vds-discovery-schedule-min-width)] shrink-0"
      disabled={!createSchedule}
      onClick={() =>
        createSchedule?.({
          name: t('discovery.prototype.scheduleName'),
          prompt: t('discovery.prototype.schedulePrompt'),
        })
      }
    >
      {t('discovery.prototype.configure')}
    </Button>
  )
  const paperActions = (item: CuratedPaper): React.JSX.Element => (
    <div className="flex items-center gap-[var(--vds-space-1)]">
      <Tooltip content={t('discovery.prototype.similar')} portalled side="top">
        <IconButton
          variant={votes[item.id] === 'like' ? 'secondary' : 'ghost'}
          size="xs"
          label={t('discovery.prototype.similar')}
          aria-pressed={votes[item.id] === 'like'}
          title={undefined}
          icon={<ThumbsUp />}
          onClick={() => {
            setVotes((current) => ({
              ...current,
              [item.id]: current[item.id] === 'like' ? undefined : 'like',
            }))
          }}
        />
      </Tooltip>
    </div>
  )
  const copyAction = (item: CuratedPaper): React.JSX.Element => (
    <Tooltip content={t('discovery.prototype.copyLink')} portalled side="top">
      <IconButton
        variant="ghost"
        size="md"
        label={t('discovery.prototype.copyLink')}
        title={undefined}
        icon={<Link2 />}
        onClick={() => {
          if (item.metadata.url)
            void writeClipboard(item.metadata.url)
              .then(() => toast({ title: t('discovery.prototype.copied') }))
              .catch(() => toast({ title: t('discovery.curated.openFailed'), tone: 'error' }))
        }}
      />
    </Tooltip>
  )
  const hideAction = (item: CuratedPaper): React.JSX.Element => (
    <Tooltip content={t('discovery.prototype.hide')} portalled side="top">
      <IconButton
        variant="ghost"
        size="xs"
        label={t('discovery.prototype.hide')}
        title={undefined}
        icon={<ThumbsDown />}
        onClick={() => {
          setVotes((current) => ({
            ...current,
            [item.id]: 'dislike',
          }))
          setHidden((current) => (current.includes(item.id) ? current : [...current, item.id]))
          toast({ title: t('discovery.prototype.hidden') })
        }}
      />
    </Tooltip>
  )

  return (
    <Page
      padding="none"
      className="h-full @container !gap-0"
      data-testid="literature-discovery-page"
    >
      {paper ? (
        <Reader
          key={paper.id}
          paper={paper}
          joined={saved.includes(paper.metadata.paper_id)}
          continuing={continuing}
          continueError={continueError === paper.id}
          onLibrary={() => void continueReading(paper)}
          onFulltext={() => void acquireFulltext(paper)}
          fetchingFulltext={fetchingPaper !== null}
          fulltextReady={fulltextReady.includes(paper.id)}
          fulltextError={fulltextError?.id === paper.id ? fulltextError.message : null}
          admission={admission}
          admissionReference={admissionMetadata}
          scroll={discovery.scroll}
          onScroll={(scroll) => catalogue.discovery({ scroll })}
          onBack={() => setPaper(null)}
          onOriginal={(url) => void openOriginal(url)}
          onDiscuss={() =>
            act.startPanelDraft({
              composerText: t('discovery.discussPrompt', {
                question: paper.reading[language].question,
                title: paper.metadata.title,
                authors: paper.metadata.authors.join(', '),
                url: paper.metadata.doi
                  ? `https://doi.org/${paper.metadata.doi}`
                  : paper.metadata.url || paper.pdf,
              }),
            })
          }
        />
      ) : (
        <ScrollArea
          overlay
          overlayScrollOnly
          className="flex min-h-0 min-w-0 flex-1 flex-col"
          viewportClassName="min-h-0 flex-1"
          viewportRef={attachListViewport}
        >
          <div className="mx-auto flex min-h-full w-full min-w-0 max-w-[var(--vds-discovery-width)] flex-col gap-[var(--vds-space-8)] px-[var(--vds-space-5)] pt-[var(--vds-space-8)] pb-[var(--vds-space-8)] @[900px]:px-[var(--vds-discovery-page-x)]">
            <header className="flex flex-wrap items-start gap-[var(--vds-space-3)]">
              <div className="grid min-w-0 grow gap-[var(--vds-space-2)]">
                <h1 className="m-0 [font-family:var(--vds-font-serif)] text-[length:var(--vds-font-display-lv1)] leading-[var(--vds-control-height-md)] font-[var(--vds-fw-semibold)]">
                  {t('discovery.title')}
                </h1>
                <p className="m-0 text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-tertiary)]">
                  {t('discovery.prototype.subtitle', { date: DISCOVERY_EDITION })}
                </p>
              </div>
              {scheduleEntry()}
            </header>
            <section
              className="flex h-[var(--vds-discovery-search-height)] items-center gap-[var(--vds-space-2)] rounded-[var(--vds-radius-6)] border border-[var(--vds-border-default)] bg-[var(--vds-bg-white-default)] p-[var(--vds-space-2)]"
              aria-label={t('discovery.searchLabel')}
            >
              <IconButton
                label={t('discovery.feed.attach')}
                variant="ghost"
                disabled
                icon={<Plus className={ICON} />}
              />
              <div className="min-w-0 flex-1">
                <Input
                  unstyled
                  className="h-auto w-full min-w-0 border-0 bg-transparent p-0 text-[length:var(--vds-font-body-lv2)] font-[var(--vds-fw-regular)] leading-[var(--vds-space-5)] text-[var(--vds-text-primary)] outline-none placeholder:text-[var(--vds-text-placeholder)]"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  aria-label={t('discovery.searchLabel')}
                  placeholder={t('discovery.searchPlaceholder')}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                      event.preventDefault()
                      void search()
                    }
                  }}
                />
              </div>
              <IconButton
                label={t('discovery.searchLabel')}
                icon={<Search aria-hidden />}
                variant="ghost"
                className="!text-[var(--vds-icon-outline-default)]"
                disabled={!query.trim() || searching}
                loading={searching}
                onClick={() => void search()}
              />
            </section>
            <div className="-mb-[var(--vds-space-4)] flex flex-wrap items-center justify-between gap-[var(--vds-space-3)]">
              <Tabs value={mode} onValueChange={setMode}>
                <TabsList
                  aria-label={t('discovery.feed.label')}
                  className="!gap-[var(--vds-space-2)] !bg-transparent !p-0"
                >
                  <TabsTrigger value="personal" className={FEED_TAB}>
                    <HandHelping className={ICON} />
                    {t('discovery.feed.personal')}
                  </TabsTrigger>
                  <TabsTrigger value="hot" className={FEED_TAB}>
                    <Newspaper className={ICON} />
                    {t('discovery.feed.hot')}
                  </TabsTrigger>
                </TabsList>
              </Tabs>
              <div className="flex items-center gap-[var(--vds-space-2)]">
                {mode === 'personal' && (
                  <IconButton
                    variant="ghost"
                    label={t('discovery.feed.refresh')}
                    icon={<RefreshCw className={ICON} />}
                    disabled={!personalBatch.canRefresh}
                    onClick={() => {
                      setBatch((current) => current + 1)
                      toast({ title: t('discovery.feed.refreshed') })
                    }}
                  />
                )}
                <Popover
                  open={preferencesOpen}
                  onOpenChange={(open) => {
                    if (open) openInterestDialog()
                    else setPreferencesOpen(false)
                  }}
                >
                  <PopoverTrigger asChild>
                    <IconButton
                      variant="ghost"
                      label={t('discovery.feed.interests')}
                      icon={<SlidersHorizontal className={ICON} />}
                    />
                  </PopoverTrigger>
                  <PopoverContent
                    arrow
                    align="end"
                    side="bottom"
                    className="!w-[var(--vds-discovery-preferences-width)] !gap-[var(--vds-space-4)] !rounded-[var(--vds-radius-4)] !p-[var(--vds-space-4)]"
                  >
                    <div className="grid gap-[var(--vds-space-1)]">
                      <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)]">
                        {t('discovery.feed.preferencesTitle')}
                      </h2>
                      <p className="m-0 text-[length:var(--vds-font-body-lv2)] font-[var(--vds-fw-regular)] leading-[var(--vds-space-5)] text-[var(--vds-text-placeholder)]">
                        {t('discovery.feed.coldStart')}
                      </p>
                    </div>
                    <div className="flex items-center justify-between gap-[var(--vds-space-3)]">
                      <Button
                        size="sm"
                        variant="ghost"
                        className="!px-0 !font-[var(--vds-fw-regular)] !text-[var(--vds-text-tertiary)]"
                        onClick={() => setPreferencesOpen(false)}
                      >
                        {t('discovery.feed.dismiss')}
                      </Button>
                      <Button size="sm" onClick={openInterestDialog}>
                        {t('discovery.feed.addNow')}
                      </Button>
                    </div>
                  </PopoverContent>
                </Popover>
                {mode === 'hot' && <Subjects value={topic} onChange={setTopic} />}
              </div>
            </div>
            {mode === 'personal' && customInterests.length > 0 && (
              <section
                className="flex flex-wrap items-center gap-[var(--vds-space-2)]"
                aria-label={t('discovery.feed.interests')}
              >
                {customInterests.length > 0 && (
                  <div
                    className="flex min-w-0 max-w-full flex-wrap gap-[var(--vds-space-2)]"
                    role="group"
                    aria-label={t('discovery.feed.interests')}
                  >
                    {customInterests.map((interest) => (
                      <Tag
                        key={interest.id}
                        className="relative !inline-grid max-w-full grid-cols-[minmax(0,1fr)] !border-0 !rounded-[var(--vds-radius-4)] !bg-[var(--vds-bg-gray-default-transparent)] [--vds-tag-color:var(--vds-text-secondary)] [&>span]:w-full [&:hover>span]:!w-[calc(100%-var(--vds-space-4))] [&:focus-within>span]:!w-[calc(100%-var(--vds-space-4))] [&_button]:!absolute [&_button]:right-[var(--vds-space-2)] [&_button]:top-1/2 [&_button]:-translate-y-1/2 [&_button]:!m-0 [&_button]:!text-[var(--vds-tag-color)] [&_button]:!opacity-0 [&:hover_button]:!opacity-[var(--vds-opacity-full)] [&_button:focus-visible]:!opacity-[var(--vds-opacity-full)]"
                        closeLabel={t('discovery.feed.removeInterest', {
                          topic: interest.label[language],
                        })}
                        onClose={() => {
                          setCustomInterests((current) =>
                            current.filter((item) => item.id !== interest.id)
                          )
                        }}
                      >
                        {interest.label[language]}
                      </Tag>
                    ))}
                  </div>
                )}
                <IconButton
                  variant="ghost"
                  size="sm"
                  label={t('discovery.feed.customInterest')}
                  icon={<Plus className={ICON} />}
                  className="!bg-[var(--vds-bg-gray-default-transparent)]"
                  onClick={openInterestDialog}
                />
              </section>
            )}
            {!visible.length && (
              <div className="flex min-h-0 flex-1 items-center justify-center">
                <EmptyState
                  title={
                    mode === 'personal'
                      ? t('discovery.feed.empty')
                      : t('discovery.subjects.empty', {
                          topic:
                            topic === 'all'
                              ? t('discovery.prototype.allTopics')
                              : topicGroup
                                ? t(topicGroup.labelKey)
                                : (DISCIPLINES.find((item) => item.code === topic)?.name ?? topic),
                        })
                  }
                  description={
                    mode === 'personal' ? (
                      <span className="font-[var(--vds-fw-regular)] text-[var(--vds-text-tertiary)]">
                        {t('discovery.feed.emptyHint')}
                      </span>
                    ) : (
                      t('discovery.subjects.emptyHint')
                    )
                  }
                  action={
                    <div className="flex flex-wrap justify-center gap-[var(--vds-space-3)]">
                      {mode === 'personal' && (
                        <Button variant="primary" onClick={() => setMode('hot')}>
                          {t('discovery.feed.hot')}
                        </Button>
                      )}
                      {mode === 'hot' && topic !== 'all' && (
                        <Button variant="secondary" onClick={() => setTopic('all')}>
                          {t('discovery.curated.viewAllTopics')}
                        </Button>
                      )}
                    </div>
                  }
                />
              </div>
            )}
            <div className="flex flex-col gap-[var(--vds-space-4)]">
              {visible.map((item) => {
                const copy = item.reading[language]
                return (
                  <Card
                    key={item.id}
                    data-testid={`discovery-paper-${item.id}`}
                    className="group/discovery-card relative isolate flex min-w-0 min-h-[var(--vds-discovery-card-height)] flex-row overflow-hidden !rounded-[var(--vds-radius-6)] !border-[var(--vds-divider-default)] !bg-transparent !p-0 !shadow-none"
                  >
                    <Button
                      unstyled
                      aria-label={t('discovery.curated.openReading', { name: item.label })}
                      ref={(node) => {
                        if (lastCardId.current === item.id) lastCard.current = node
                      }}
                      className="absolute inset-0 rounded-[var(--vds-radius-6)] focus-visible:shadow-[var(--vds-discovery-focus-shadow)]"
                      onClick={(event) => openPaper(item, event.currentTarget)}
                    />
                    <PaperThumbnail paper={item.metadata} compact />
                    <div
                      aria-hidden="true"
                      data-testid="discovery-card-hover-mask"
                      className="pointer-events-none absolute inset-0 z-[var(--vds-z-local-raised)] bg-[var(--vds-bg-white-hover-transparent)] opacity-0 group-hover/discovery-card:opacity-100"
                    />
                    <div
                      data-testid="discovery-card-actions"
                      className="pointer-events-none absolute right-[var(--vds-space-4)] top-[var(--vds-space-3)] z-[var(--vds-z-local-control)] flex gap-[var(--vds-space-1)] opacity-0 group-hover/discovery-card:pointer-events-auto group-hover/discovery-card:opacity-100 group-has-[:focus-visible]/discovery-card:pointer-events-auto group-has-[:focus-visible]/discovery-card:opacity-100 has-[[aria-expanded=true]]:pointer-events-auto has-[[aria-expanded=true]]:opacity-100"
                    >
                      {copyAction(item)}
                      {admissionMetadata(item.metadata, true)}
                    </div>
                    <div className="pointer-events-none flex min-w-0 flex-1 flex-col gap-[var(--vds-space-2)] px-[var(--vds-space-4)] py-[var(--vds-space-3)] font-[var(--vds-fw-regular)]">
                      {mode === 'personal' && (
                        <p className={`m-0 ${META} !text-[var(--vds-brand-text-primary)]`}>
                          {
                            feed.recommendations.find((entry) => entry.paperId === item.id)?.reason[
                              language
                            ]
                          }
                        </p>
                      )}
                      <div className="flex flex-col gap-[var(--vds-space-half)] pr-[calc(var(--vds-space-8)*2+var(--vds-space-1))] text-[var(--vds-brand-text-primary)]">
                        <h2 className="m-0 !text-[var(--vds-brand-text-primary)] !text-[length:var(--vds-font-body-lv2)] !leading-[var(--vds-lh-body-lv2)] !font-[var(--vds-fw-medium)]">
                          {copy.headline}
                        </h2>
                        <p className="m-0 line-clamp-1 text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)]">
                          {item.metadata.title}
                        </p>
                      </div>
                      <p
                        className={`m-0 line-clamp-2 text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] ${SECONDARY}`}
                      >
                        {copy.summary}
                      </p>
                      <div className="flex min-w-0 flex-wrap items-center gap-[var(--vds-space-2)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-tertiary)]">
                        <span>{item.metadata.venue}</span>
                        <span aria-hidden="true">·</span>
                        <span>{item.published.slice(0, 4)}</span>
                        {item.metadata.authors.length > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="min-w-0 truncate">
                              {item.metadata.authors.join(', ')}
                            </span>
                          </>
                        )}
                      </div>
                      <div className="pointer-events-auto relative mt-auto flex flex-wrap items-center justify-between gap-[var(--vds-space-2)]">
                        <Badge className="!rounded-[var(--vds-radius-2)] !bg-[var(--vds-bg-gray-default-transparent)] !text-[var(--vds-text-secondary)]">
                          {t(TOPIC_LABELS[item.topic])}
                        </Badge>
                        <div className="flex flex-wrap items-center gap-[var(--vds-space-2)]">
                          {paperActions(item)}
                          {hideAction(item)}
                        </div>
                      </div>
                    </div>
                  </Card>
                )
              })}
            </div>
          </div>
        </ScrollArea>
      )}
      <Dialog open={addingInterest} onOpenChange={setAddingInterest}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('discovery.feed.addKeywordTitle')}</DialogTitle>
            <DialogDescription className="!text-[var(--vds-text-6)]">
              {t('discovery.feed.coldStart')}
            </DialogDescription>
          </DialogHeader>
          <Input
            ref={interestInput}
            autoFocus
            label={t('discovery.feed.keywordName')}
            aria-label={t('discovery.feed.keywordName')}
            placeholder={t('discovery.feed.customPlaceholder')}
            value={interestDraft}
            maxLength={INTEREST_TEXT_LIMIT}
            onChange={(event) => setInterestDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && interestDraft.trim()) {
                event.preventDefault()
                addInterest()
              }
            }}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddingInterest(false)}>
              {t('discovery.feed.cancel')}
            </Button>
            <Button disabled={!interestDraft.trim()} onClick={addInterest}>
              {t('discovery.feed.addInterest')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  )
}
