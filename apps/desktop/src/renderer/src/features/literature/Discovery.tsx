import { registerDiscoveryControl } from './tools'
import React, { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Link,
  Check,
  Heart,
  EyeOff,
  MoreVertical,
  Tags,
  Search,
  RefreshCw,
  HandHelping,
  Compass,
  SlidersHorizontal,
  Plus,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { IconFont } from '../../components/primitive'
import {
  Badge,
  Button,
  Card,
  Divider,
  EmptyState,
  EllipsisText,
  Page,
  ScrollArea,
  Spinner,
  Tooltip,
  Tabs,
  TabsList,
  TabsTrigger,
  useToast,
  Input,
  Tag,
  IconButton,
  Popover,
  PopoverTrigger,
  PopoverContent,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '../../components/ui'
import { useApp } from '../../store'
import { PaperThumbnail } from './Thumbnail'
import {
  DiscoveryFeedContext,
  visibleFeedMode,
  recommendationBatch,
  createInterest,
  mergeInterests,
  INTEREST_TEXT_LIMIT,
  type DiscoveryInterest,
} from './feed'
import { writeClipboard } from '../../components/primitive/clipboard'
import { Reader } from './Reader'
import { HotDetail, HotGrid, HotSubjects } from './Hot'
import { hotSearchPaper, hotServerCategory, useHotPapers, type HotPaper } from './hotpapers'
import { addHotDislike, hotDislikeIds } from './dislikes'
import { Interests } from './Interests'
import { ScheduleCreationContext, WebNavigationContext } from '../../contracts/navigation'
import { catalogue, useCatalogue } from './catalog'
import type { LiteratureSearchPaper } from '../../contracts/literature'
import { isAttachmentAvailable } from '../../contracts/literature'
import { JoinLibraryMenu } from './JoinMenu'
import { JoinedIcon } from './Joining'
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
import { CURATED_PAPERS, TOPIC_LABELS, type CuratedPaper } from './recommendations'

const ICON = 'size-[var(--icon-8)] shrink-0'
const SECONDARY = 'text-[var(--text-secondary)]'
const META =
  'text-[length:var(--discovery-meta)] leading-[var(--discovery-small-line)] text-[var(--text-tertiary)]'
const FEED_TAB =
  '!h-[var(--space-8)] !gap-[calc(var(--space-3)/2)] !py-[calc(var(--space-3)/2)] !ps-[var(--space-2)] !pe-[var(--space-3)] !rounded-[var(--radius-4)] !shadow-none [font-family:var(--font-serif)] !text-[length:var(--font-subhead)] !font-[var(--fw-medium)] !leading-[var(--space-5)] !text-[var(--text-tertiary)] data-[state=active]:!bg-[var(--brand-light-bg-default)] data-[state=active]:!text-[var(--brand-text-primary)]'

// Personal recommendations are deferred from this release.
const SHOW_PERSONAL_RECOMMENDATIONS = false

const DISMISS_ANIMATION_MS = 300
const DISMISS_FEEDBACK_MS = 3000
const HOT_LOAD_MORE_AHEAD_PX = 800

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
  const [pendingInterests, setPendingInterests] = useState<DiscoveryInterest[]>([])
  const [interestInvalid, setInterestInvalid] = useState(false)
  const [preferencesOpen, setPreferencesOpen] = useState(false)
  const [addingInterest, setAddingInterest] = useState(false)
  useEffect(() => {
    if (state.onboarding.discoveryPreferencesSeen) return
    setPreferencesOpen(true)
    act.markDiscoveryPreferencesSeen()
  }, [state.onboarding.discoveryPreferencesSeen, act])
  const [customInterests, setCustomInterests] = useState<DiscoveryInterest[]>([])
  const interestInput = useRef<HTMLInputElement>(null)
  const stageInterest = (): void => {
    const interest = createInterest(interestDraft, [...customInterests, ...pendingInterests])
    if (!interest) {
      setInterestInvalid(true)
      return
    }
    if (![...customInterests, ...pendingInterests].some((item) => item.id === interest.id)) {
      setPendingInterests((current) => [...current, interest])
    }
    setInterestInvalid(false)
    setInterestDraft('')
    interestInput.current?.focus()
  }
  const addInterests = (): void => {
    const values = pendingInterests.map((item) => item.label.zh)
    if (interestDraft.trim()) values.push(interestDraft)
    const merged = mergeInterests(values, customInterests)
    if (!merged) {
      setInterestInvalid(true)
      return
    }
    setCustomInterests(merged)
    setAddingInterest(false)
  }
  const openInterestDialog = (): void => {
    setPreferencesOpen(false)
    setInterestDraft('')
    setPendingInterests([])
    setInterestInvalid(false)
    setAddingInterest(true)
  }
  const mode = visibleFeedMode(SHOW_PERSONAL_RECOMMENDATIONS ? requestedMode : 'hot', feed)
  const { toast } = useToast()
  const search = async (): Promise<void> => {
    if (!query.trim() || searchPending.current) return
    searchPending.current = true
    setSearching(true)
    try {
      act.openLiteratureSearch(await createLiteratureSearch(query.trim(), 'discovery'))
    } catch {
      toast({ title: t('panel.error.searchFailed'), tone: 'error' })
    } finally {
      searchPending.current = false
      setSearching(false)
    }
  }
  const createSchedule = useContext(ScheduleCreationContext)
  const prepareTracking = () =>
    createSchedule?.({
      name: t('discovery.prototype.scheduleName'),
      prompt: t('discovery.prototype.schedulePrompt'),
    })
  const [hidden, setHidden] = useState<string[]>([])
  const [disliked, setDisliked] = useState<string[]>(() => hotDislikeIds())
  const [dismissals, setDismissals] = useState<Record<string, 'leaving' | 'feedback' | 'closing'>>(
    {}
  )
  const dismissalTimers = useRef<ReturnType<typeof setTimeout>[]>([])
  useEffect(() => () => dismissalTimers.current.forEach(clearTimeout), [])
  const dismissPaper = (id: string): void => {
    if (dismissals[id] || hidden.includes(id)) return
    setDismissals((current) => ({ ...current, [id]: 'leaving' }))
    dismissalTimers.current.push(
      setTimeout(() => {
        setDismissals((current) => ({ ...current, [id]: 'feedback' }))
        dismissalTimers.current.push(
          setTimeout(() => {
            setDismissals((current) => ({ ...current, [id]: 'closing' }))
            dismissalTimers.current.push(
              setTimeout(() => {
                setHidden((current) => [...current, id])
                setDismissals((current) => {
                  const next = { ...current }
                  delete next[id]
                  return next
                })
              }, DISMISS_ANIMATION_MS)
            )
          }, DISMISS_FEEDBACK_MS)
        )
      }, DISMISS_ANIMATION_MS)
    )
  }
  const dismissHotPaper = (id: string): void => {
    addHotDislike(id)
    dismissPaper(id)
  }
  const [votes, setVotes] = useState<Record<string, 'like' | undefined>>({})
  const navigateWeb = useContext(WebNavigationContext)
  const { reload, discovery } = useCatalogue()
  const { topic } = discovery
  const setTopic = (topic: string): void => catalogue.discovery({ topic })
  const paper = CURATED_PAPERS.find((item) => item.id === discovery.paperId) ?? null
  const setPaper = (paper: CuratedPaper | null): void =>
    catalogue.discovery({ paperId: paper?.id ?? null, scroll: 0 })
  const hotFeed = useHotPapers(topic, mode === 'hot')
  const hotPaper = discovery.hotPaper
  const setHotPaper = (paper: HotPaper | null): void => catalogue.discovery({ hotPaper: paper })
  const [hotSaved, setHotSaved] = useState<string[]>([])
  const hotStatusChecked = useRef<Set<string>>(new Set())
  const hotPapers = (hotFeed.data?.papers ?? []).filter(
    (item) => !hidden.includes(item.id) && !disliked.includes(item.id)
  )
  const hotPagingRef = useRef({ hasMore: false, loadingMore: false, loadMore: () => {} })
  hotPagingRef.current = {
    hasMore: hotFeed.hasMore,
    loadingMore: hotFeed.loadingMore,
    loadMore: hotFeed.loadMore,
  }
  const discoveryPage = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (
      state.mainView !== 'discovery' ||
      !state.tabs.some((tab) => tab.id === state.activeTab && tab.kind === 'discovery')
    )
      return
    return registerDiscoveryControl(state.activeTab, {
      prepareTracking: createSchedule && !hotPaper && !paper ? prepareTracking : undefined,
      hotFeed:
        mode === 'hot' && hotFeed.data && !hotFeed.loading && !hotFeed.error
          ? {
              serverCategory: hotServerCategory(topic),
              open(paper) {
                setHotPaper(paper)
                return true
              },
              isOpen: (id) =>
                hotPaper?.id === id &&
                Boolean(
                  discoveryPage.current
                    ?.querySelector('[data-testid="hot-paper-detail"]')
                    ?.getClientRects().length
                ),
            }
          : undefined,
    })
  })
  useEffect(() => {
    setDisliked(hotDislikeIds())
  }, [hotFeed.data])
  useEffect(() => {
    if (mode !== 'hot') setHotPaper(null)
  }, [mode])
  const previousTopic = useRef(topic)
  useEffect(() => {
    if (previousTopic.current === topic) return
    previousTopic.current = topic
    setHotPaper(null)
    hotStatusChecked.current = new Set()
  }, [topic])
  useEffect(() => {
    const papers = hotFeed.data?.papers
    if (!papers?.length) return
    const pending = papers.filter((paper) => !hotStatusChecked.current.has(paper.id))
    if (!pending.length) return
    let active = true
    void loadSearchLibraryStatus(pending.map(hotSearchPaper))
      .then((ids) => {
        if (!active) return
        pending.forEach((paper) => hotStatusChecked.current.add(paper.id))
        setHotSaved((current) => [...new Set([...current, ...ids])])
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [hotFeed.data])
  const listRef = useRef<HTMLDivElement>(null)
  const scrollCleanup = useRef<(() => void) | null>(null)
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
  const ensureFulltext = async (id: string): Promise<void> => {
    const existing = await getLiterature(id)
    const detail = isAttachmentAvailable(existing.primary_attachment)
      ? existing
      : await literatureTasks.run(id, 'fulltext', () => fetchArxivFulltext(id))
    if (!isAttachmentAvailable(detail.primary_attachment)) throw new Error('fulltext_unavailable')
  }
  const acquireFulltext = async (item: CuratedPaper): Promise<void> => {
    if (continuePending.current) return
    continuePending.current = true
    setFetchingPaper(item.id)
    setFulltextError(null)
    try {
      const id = await ensureReadingRecord(item)
      await ensureFulltext(id)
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
    setFulltextError(null)
    try {
      const id = await ensureReadingRecord(item)
      await ensureFulltext(id)
      setFulltextReady((current) => [...new Set([...current, item.id])])
      catalogue.reload()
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
  const visible = personalBatch.entries.flatMap((entry) => {
    const match = CURATED_PAPERS.find(
      (item) => item.id === entry.paperId && !hidden.includes(item.id)
    )
    return match ? [match] : []
  })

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
    scrollCleanup.current?.()
    scrollCleanup.current = null
    if (viewport) {
      viewport.scrollTop = scrollPosition.current
      lastCard.current?.focus({ preventScroll: true })
      const onScroll = (): void => {
        const { hasMore, loadingMore, loadMore } = hotPagingRef.current
        if (!hasMore || loadingMore) return
        if (
          viewport.scrollTop + viewport.clientHeight >=
          viewport.scrollHeight - HOT_LOAD_MORE_AHEAD_PX
        ) {
          loadMore()
        }
      }
      viewport.addEventListener('scroll', onScroll, { passive: true })
      scrollCleanup.current = () => viewport.removeEventListener('scroll', onScroll)
    }
  }, [])
  const admissionMetadata = (
    metadata: LiteratureSearchPaper,
    iconOnly = false,
    inline = false,
    primary = false
  ): React.JSX.Element =>
    saved.includes(metadata.paper_id) ? (
      iconOnly ? (
        <JoinedIcon />
      ) : primary ? (
        <Button variant="primary" size="md" disabled icon={<Check />}>
          {t('discovery.prototype.joinedLibrary')}
        </Button>
      ) : (
        <Badge tone="success">{t('join.added')}</Badge>
      )
    ) : (
      <JoinLibraryMenu
        papers={[metadata]}
        label={t('discovery.prototype.joinLibrary')}
        icon={<Plus className={ICON} />}
        variant={primary ? 'primary' : inline ? 'ghost' : 'secondary'}
        size={primary ? 'md' : 'sm'}
        align={primary ? 'end' : 'start'}
        iconOnly={iconOnly}
        showChevron={false}
        className={
          primary
            ? undefined
            : inline
              ? '!h-auto !min-h-0 !gap-[var(--space-1)] !bg-transparent hover:!bg-[var(--bg-white-hover-transparent)] !text-[var(--brand-text-primary)] !border-0 !px-[var(--space-2)] !py-[var(--space-half)] !leading-[var(--lh-body-lv2)]'
              : iconOnly
                ? '!size-[var(--control-height-md)] !min-w-[var(--control-height-md)] !p-0 [&_svg]:!size-[var(--icon-8)] !border !border-[var(--divider-default)] !rounded-[var(--radius-4)] !text-[var(--text-tertiary)] !bg-[var(--bg-white-default)] hover:!bg-[var(--bg-gray-hover)]'
                : '!bg-[var(--bg-white-default)] hover:!bg-[var(--bg-gray-default)]'
        }
        onJoined={() => setSaved((current) => [...current, metadata.paper_id])}
      />
    )
  const admission = (item: CuratedPaper, iconOnly = false, primary = false): React.JSX.Element =>
    admissionMetadata(item.metadata, iconOnly, false, primary)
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
      icon={<IconFont type="icon-line-operation-add" className="!text-[length:var(--icon-7)]" />}
      className="min-w-[var(--discovery-schedule-min-width)] shrink-0"
      disabled={!createSchedule}
      onClick={prepareTracking}
    >
      {t('discovery.prototype.configure')}
    </Button>
  )
  const paperActions = (item: CuratedPaper): React.JSX.Element => (
    <div className="flex items-center gap-[var(--space-1)]">
      <Tooltip content={t('discovery.prototype.similar')} portalled side="top">
        <IconButton
          variant="ghost"
          className="!text-[var(--icon-outline-default)] aria-[pressed=true]:!text-[var(--brand-text-primary)] aria-[pressed=true]:!bg-transparent aria-[pressed=true]:hover:!bg-[var(--surface-hover)] aria-[pressed=true]:!border-transparent"
          size="xs"
          label={t('discovery.prototype.similar')}
          aria-pressed={votes[item.id] === 'like'}
          title={undefined}
          icon={<Heart fill={votes[item.id] === 'like' ? 'currentColor' : 'none'} />}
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
        icon={<Link />}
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
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          variant="ghost"
          size="xs"
          label={t('discovery.prototype.more')}
          className="!text-[var(--icon-outline-default)]"
          icon={<MoreVertical />}
          disabled={!!dismissals[item.id]}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem
          onSelect={() => {
            dismissPaper(item.id)
            if (paper?.id === item.id) setPaper(null)
          }}
        >
          <EyeOff className={ICON} />
          {t('discovery.prototype.hide')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )

  return (
    <Page
      padding="none"
      className="h-full @container/discovery !gap-0 [[data-theme=dark]_&]:bg-[var(--bg-page)]"
      ref={discoveryPage}
      data-testid="literature-discovery-page"
    >
      {mode === 'hot' && hotPaper ? (
        <HotDetail
          paper={hotPaper}
          language={language}
          saved={hotSaved.includes(hotPaper.id)}
          onBack={() => setHotPaper(null)}
          onJoined={(item) => setHotSaved((current) => [...new Set([...current, item.id])])}
        />
      ) : mode !== 'hot' && paper ? (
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
          copyAction={copyAction}
          feedback={
            <>
              {paperActions(paper)}
              {hideAction(paper)}
            </>
          }
          admissionReference={(metadata, iconOnly) =>
            admissionMetadata(metadata, iconOnly, !iconOnly)
          }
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
          <div className="catalog-content flex min-h-full min-w-0 flex-col gap-[var(--space-8)] pt-[var(--space-6)] pb-[var(--space-8)] [--catalog-inset:var(--space-6)]">
            <header className="flex flex-wrap items-start gap-[var(--space-3)]">
              <div className="grid min-w-0 grow gap-[var(--space-2)]">
                <h1 className="m-0 [font-family:var(--font-serif)] text-[length:var(--font-display-lv1)] leading-[var(--control-height-md)] font-[var(--fw-medium)]">
                  {t('discovery.title')}
                </h1>
                <p className="m-0 text-[length:var(--font-body-lv1)] font-[var(--fw-regular)] leading-[var(--lh-body-lv1)] text-[var(--text-secondary)]">
                  {t('discovery.prototype.subtitle')}
                </p>
              </div>
              {scheduleEntry()}
            </header>
            <section
              className="flex h-[var(--discovery-search-height)] items-center gap-[var(--space-1)] rounded-[var(--radius-6)] border border-[var(--border-default)] bg-[var(--bg-white-default)] pe-[calc(var(--space-3)-var(--border-width-1))] ps-[calc(var(--space-2)-var(--border-width-1))] focus-within:border-[var(--border-brand)]"
              aria-label={t('discovery.searchLabel')}
            >
              <IconButton
                label={t('discovery.searchLabel')}
                icon={<Search aria-hidden />}
                size="mini"
                variant="ghost"
                className="!size-[var(--space-6)] !min-w-[var(--space-6)] ![--icon-button-glyph:var(--icon-8)] !text-[var(--icon-outline-default)]"
                disabled={!query.trim() || searching}
                loading={searching}
                onClick={() => void search()}
              />
              <div className="min-w-0 flex-1">
                <Input
                  unstyled
                  className="h-auto w-full min-w-0 border-0 bg-transparent p-0 text-[length:var(--font-body-lv2)] font-[var(--fw-regular)] leading-[var(--space-5)] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-placeholder)]"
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
            </section>
            <div className="-mb-[var(--space-4)] flex flex-wrap items-center justify-between gap-[var(--space-3)]">
              <Tabs value={mode} onValueChange={setMode}>
                <TabsList
                  aria-label={t('discovery.feed.label')}
                  className="!gap-[var(--space-2)] !bg-transparent !p-0 [&>.vds-tabs\_\_indicator]:hidden"
                >
                  {SHOW_PERSONAL_RECOMMENDATIONS && (
                    <TabsTrigger value="personal" className={FEED_TAB}>
                      <HandHelping className={ICON} />
                      {t('discovery.feed.personal')}
                    </TabsTrigger>
                  )}
                  <TabsTrigger value="hot" className={FEED_TAB}>
                    <Compass className={ICON} />
                    {t('discovery.feed.hot')}
                  </TabsTrigger>
                </TabsList>
              </Tabs>
              <div className="flex items-center gap-[var(--space-2)]">
                {mode === 'personal' && (
                  <Tooltip content={t('discovery.feed.refresh')} portalled side="top">
                    <span className="inline-flex">
                      <IconButton
                        variant="ghost"
                        label={t('discovery.feed.refresh')}
                        title={undefined}
                        icon={<RefreshCw className={ICON} />}
                        disabled={!personalBatch.canRefresh}
                        onClick={() => {
                          setBatch((current) => current + 1)
                          toast({ title: t('discovery.feed.refreshed') })
                        }}
                      />
                    </span>
                  </Tooltip>
                )}
                {mode === 'personal' && (
                  <Popover
                    open={preferencesOpen}
                    onOpenChange={(open) => {
                      if (open) openInterestDialog()
                      else setPreferencesOpen(false)
                    }}
                  >
                    <Tooltip content={t('discovery.feed.interests')} portalled side="top">
                      <span className="inline-flex">
                        <PopoverTrigger asChild>
                          <IconButton
                            variant="ghost"
                            label={t('discovery.feed.interests')}
                            title={undefined}
                            icon={<SlidersHorizontal className={ICON} />}
                          />
                        </PopoverTrigger>
                      </span>
                    </Tooltip>
                    <PopoverContent
                      arrow
                      align="end"
                      side="bottom"
                      className="!w-[var(--discovery-preferences-width)] !gap-[var(--space-4)] !rounded-[var(--radius-4)] !p-[var(--space-4)]"
                    >
                      <div className="grid gap-[var(--space-1)]">
                        <h2 className="m-0 text-[length:var(--font-subhead)] font-[var(--fw-medium)] leading-[var(--lh-subhead)]">
                          {t('discovery.feed.preferencesTitle')}
                        </h2>
                        <p className="m-0 text-[length:var(--font-body-lv2)] font-[var(--fw-regular)] leading-[var(--space-5)] text-[var(--text-placeholder)]">
                          {t('discovery.feed.coldStart')}
                        </p>
                      </div>
                      <div className="flex items-center justify-between gap-[var(--space-3)]">
                        <Button
                          size="sm"
                          variant="ghost"
                          className="!px-0 !font-[var(--fw-regular)] !text-[var(--text-tertiary)]"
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
                )}
                {mode === 'hot' && (
                  <HotSubjects
                    categories={hotFeed.data?.category_list ?? {}}
                    value={topic}
                    onChange={setTopic}
                    language={language}
                  />
                )}
              </div>
            </div>
            {mode === 'personal' && customInterests.length > 0 && (
              <Interests
                items={customInterests}
                language={language}
                onRemove={(id) =>
                  setCustomInterests((current) => current.filter((item) => item.id !== id))
                }
                onAdd={openInterestDialog}
              />
            )}
            {mode === 'hot' && (
              <HotGrid
                papers={hotPapers}
                loading={hotFeed.loading}
                error={hotFeed.error}
                hasData={!!hotFeed.data}
                language={language}
                saved={hotSaved}
                onOpen={setHotPaper}
                onJoined={(item) => setHotSaved((current) => [...new Set([...current, item.id])])}
                onRetry={hotFeed.reload}
                dismissals={dismissals}
                onDismiss={dismissHotPaper}
              />
            )}
            {mode === 'hot' && hotFeed.loadingMore && (
              <div role="status" className="flex justify-center py-[var(--space-4)]">
                <Spinner size="sm" />
              </div>
            )}
            {mode !== 'hot' && !visible.length && (
              <div className="flex min-h-0 flex-1 items-center justify-center">
                <EmptyState
                  title={t('discovery.feed.empty')}
                  description={
                    <span className="font-[var(--fw-regular)] text-[var(--text-tertiary)]">
                      {t('discovery.feed.emptyHint')}
                    </span>
                  }
                  action={
                    <div className="flex flex-wrap justify-center gap-[var(--space-3)]">
                      <Button variant="primary" onClick={() => setMode('hot')}>
                        {t('discovery.feed.hot')}
                      </Button>
                    </div>
                  }
                />
              </div>
            )}
            {mode !== 'hot' && (
              <div
                data-testid="discovery-paper-grid"
                className="grid grid-cols-1 gap-x-[var(--space-4)] discovery-wide:grid-cols-[repeat(2,minmax(var(--discovery-wide-card-min-width),1fr))]"
              >
                {visible.map((item) => {
                  const copy = item.reading[language]
                  return (
                    <div
                      key={item.id}
                      data-testid={`discovery-dismissal-${item.id}`}
                      data-phase={dismissals[item.id] ?? 'visible'}
                      className="min-w-0 pb-[var(--space-4)] transition-[padding-bottom] duration-[var(--discovery-dismiss-duration)] ease-[var(--ease-standard)] data-[phase=closing]:pb-0 motion-reduce:transition-none"
                    >
                      <div
                        data-collapsed={!!dismissals[item.id]}
                        className="grid grid-rows-[1fr] transition-[grid-template-rows] duration-[var(--discovery-dismiss-duration)] ease-[var(--ease-standard)] data-[collapsed=true]:grid-rows-[0fr] motion-reduce:transition-none"
                      >
                        <div className="min-h-0 overflow-hidden">
                          <Card
                            inert={!!dismissals[item.id] || undefined}
                            data-dismissing={!!dismissals[item.id]}
                            data-testid={`discovery-paper-${item.id}`}
                            onClick={(event) => {
                              if (
                                event.target instanceof Element &&
                                event.target.closest('[data-slot="ellipsis-text"]')
                              ) {
                                openPaper(
                                  item,
                                  event.currentTarget.querySelector<HTMLButtonElement>('button') ??
                                    undefined
                                )
                              }
                            }}
                            className="group/discovery-card relative isolate flex min-w-0 flex-row overflow-hidden !rounded-[var(--radius-6)] !border-[var(--card-border)] !bg-transparent !p-0 !shadow-none transition-[opacity,transform] duration-[var(--discovery-dismiss-duration)] ease-[var(--ease-standard)] data-[dismissing=true]:opacity-0 data-[dismissing=true]:-translate-y-[var(--space-4)] motion-reduce:transition-none"
                          >
                            <Button
                              unstyled
                              aria-label={t('discovery.curated.openReading', { name: item.label })}
                              ref={(node) => {
                                if (lastCardId.current === item.id) lastCard.current = node
                              }}
                              className="absolute inset-0 rounded-[var(--radius-6)] focus-visible:shadow-[var(--discovery-focus-shadow)]"
                              onClick={(event) => openPaper(item, event.currentTarget)}
                            />
                            <PaperThumbnail paper={item.metadata} compact />
                            <div
                              data-testid="discovery-card-actions"
                              className="pointer-events-none absolute right-[var(--space-4)] top-[var(--space-3)] z-[var(--z-local-control)] flex gap-[var(--space-1)] opacity-0 group-hover/discovery-card:pointer-events-auto group-hover/discovery-card:opacity-[var(--opacity-full)] group-has-[:focus-visible]/discovery-card:pointer-events-auto group-has-[:focus-visible]/discovery-card:opacity-[var(--opacity-full)] has-[[aria-expanded=true]]:pointer-events-auto has-[[aria-expanded=true]]:opacity-[var(--opacity-full)]"
                            >
                              {admissionMetadata(item.metadata, true)}
                            </div>
                            <div className="pointer-events-none relative flex min-w-0 flex-1 flex-col gap-[var(--space-2)] px-[var(--space-4)] py-[var(--space-3)] font-[var(--fw-regular)]">
                              <div
                                aria-hidden="true"
                                data-testid="discovery-card-hover-mask"
                                className="pointer-events-none absolute inset-0 z-[var(--z-local-raised)] bg-[var(--bg-white-hover-transparent)] opacity-0 group-hover/discovery-card:opacity-[var(--opacity-full)]"
                              />
                              {mode === 'personal' && (
                                <p className={`m-0 ${META} !text-[var(--brand-text-primary)]`}>
                                  {
                                    feed.recommendations.find((entry) => entry.paperId === item.id)
                                      ?.reason[language]
                                  }
                                </p>
                              )}
                              <div
                                data-joined={saved.includes(item.metadata.paper_id)}
                                className="relative flex flex-col gap-[var(--space-half)] text-[var(--brand-text-primary)] group-hover/discovery-card:pr-[calc(var(--space-8)+var(--space-4))] group-has-[:focus-visible]/discovery-card:pr-[calc(var(--space-8)+var(--space-4))] group-has-[[aria-expanded=true]]/discovery-card:pr-[calc(var(--space-8)+var(--space-4))] data-[joined=true]:pr-[calc(var(--space-8)+var(--space-4))]"
                              >
                                <div
                                  data-testid="discovery-card-actions"
                                  data-joined={saved.includes(item.metadata.paper_id)}
                                  className="pointer-events-none absolute right-0 top-0 z-[var(--z-local-control)] flex gap-[var(--space-1)] opacity-0 data-[joined=true]:opacity-[var(--opacity-full)] group-hover/discovery-card:pointer-events-auto group-hover/discovery-card:opacity-[var(--opacity-full)] group-has-[:focus-visible]/discovery-card:pointer-events-auto group-has-[:focus-visible]/discovery-card:opacity-[var(--opacity-full)] has-[[aria-expanded=true]]:pointer-events-auto has-[[aria-expanded=true]]:opacity-[var(--opacity-full)]"
                                >
                                  {admissionMetadata(item.metadata, true)}
                                </div>
                                <h2 className="m-0 !text-[var(--brand-text-primary)] !text-[length:var(--font-body-lv2)] !leading-[var(--lh-body-lv2)] !font-[var(--fw-medium)]">
                                  <EllipsisText
                                    tooltipPortalled
                                    wrapperClassName="pointer-events-auto !block !w-full"
                                  >
                                    {copy.headline}
                                  </EllipsisText>
                                </h2>
                                <p className="m-0 text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)]">
                                  <EllipsisText
                                    tooltipPortalled
                                    wrapperClassName="pointer-events-auto !block !w-full"
                                  >
                                    {item.metadata.title}
                                  </EllipsisText>
                                </p>
                              </div>
                              <p
                                className={`m-0 h-[var(--lh-body-lv1)] shrink-0 text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] ${SECONDARY}`}
                              >
                                <EllipsisText
                                  tooltipPortalled
                                  wrapperClassName="pointer-events-auto !block !w-full"
                                >
                                  {copy.summary}
                                </EllipsisText>
                              </p>
                              <div className="flex min-w-0 items-center gap-[var(--space-2)] text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] text-[var(--text-tertiary)]">
                                {item.metadata.venue && (
                                  <>
                                    <span className="shrink-0">{item.metadata.venue}</span>
                                    <Divider
                                      aria-hidden="true"
                                      orientation="vertical"
                                      className="!m-0 !min-h-0 !h-[var(--space-2)] !self-center [--divider-color:var(--border-default)]"
                                    />
                                  </>
                                )}
                                <span className="shrink-0">
                                  {item.published.replaceAll('-', '.')}
                                </span>
                                {item.metadata.authors.length > 0 && (
                                  <>
                                    <Divider
                                      aria-hidden="true"
                                      orientation="vertical"
                                      className="!m-0 !min-h-0 !h-[var(--space-2)] !self-center [--divider-color:var(--border-default)]"
                                    />
                                    <EllipsisText
                                      tooltipPortalled
                                      wrapperClassName="pointer-events-auto min-w-0"
                                    >
                                      {item.metadata.authors.join(', ')}
                                    </EllipsisText>
                                  </>
                                )}
                              </div>
                              <div className="pointer-events-auto relative flex flex-wrap items-center justify-between gap-[var(--space-2)]">
                                <span className="flex min-w-0 items-center gap-[var(--space-1)] text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] text-[var(--text-placeholder)]">
                                  <Tags className="size-[var(--icon-6)] shrink-0" aria-hidden />
                                  {t(TOPIC_LABELS[item.topic])}
                                </span>
                                <div className="flex flex-wrap items-center gap-[var(--space-2)]">
                                  {paperActions(item)}
                                  {hideAction(item)}
                                </div>
                              </div>
                            </div>
                          </Card>
                        </div>
                      </div>
                      <div
                        aria-hidden={dismissals[item.id] !== 'feedback'}
                        data-expanded={
                          dismissals[item.id] === 'leaving' || dismissals[item.id] === 'feedback'
                        }
                        data-visible={dismissals[item.id] === 'feedback'}
                        className="grid grid-rows-[0fr] opacity-0 transition-[grid-template-rows,opacity] duration-[var(--discovery-dismiss-duration)] ease-[var(--ease-standard)] data-[expanded=true]:grid-rows-[1fr] data-[visible=true]:opacity-[var(--opacity-full)] motion-reduce:transition-none"
                      >
                        <div className="min-h-0 overflow-hidden">
                          {dismissals[item.id] && (
                            <p
                              role="status"
                              data-testid={`discovery-feedback-${item.id}`}
                              className={`m-0 py-[var(--space-1)] text-center font-[var(--fw-regular)] ${META}`}
                            >
                              {t('discovery.prototype.hidden')}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </ScrollArea>
      )}
      <Dialog open={addingInterest} onOpenChange={setAddingInterest}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('discovery.feed.addKeywordTitle')}</DialogTitle>
            <DialogDescription className="!text-[var(--text-6)]">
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
            helperText={t('discovery.feed.keywordHint')}
            error={
              interestInvalid
                ? t('discovery.feed.keywordInvalid', { count: INTEREST_TEXT_LIMIT })
                : undefined
            }
            startContent={pendingInterests.map((interest) => (
              <Tag
                key={interest.id}
                tone="neutral"
                closeLabel={t('discovery.feed.removeInterest', { topic: interest.label.zh })}
                onClose={() => {
                  setPendingInterests((current) =>
                    current.filter((item) => item.id !== interest.id)
                  )
                  interestInput.current?.focus()
                }}
              >
                {interest.label.zh}
              </Tag>
            ))}
            onChange={(event) => {
              setInterestDraft(event.target.value)
              setInterestInvalid(false)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && interestDraft.trim()) {
                event.preventDefault()
                stageInterest()
              }
            }}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddingInterest(false)}>
              {t('discovery.feed.cancel')}
            </Button>
            <Button
              disabled={!pendingInterests.length && !interestDraft.trim()}
              onClick={addInterests}
            >
              {t('discovery.feed.addInterest')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  )
}
