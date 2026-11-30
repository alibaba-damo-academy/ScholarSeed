import React, { useContext, useEffect, useMemo, useState } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  EyeOff,
  Globe,
  MessageCircle,
  MoreVertical,
  Plus,
  Tags,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  Avatar,
  Button,
  Card,
  Divider,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  EllipsisText,
  EmptyState,
  IconButton,
  Link,
  PageBody,
  ScrollArea,
  SearchBox,
  Skeleton,
  Spinner,
  Tooltip,
} from '../../components/ui'
import { useApp } from '../../store'
import { WebNavigationContext } from '../../contracts/navigation'
import { webSearchSiteIconUrl } from '../resources/api'
import type { LiteratureErrorMessage } from './error'
import { JoinLibraryMenu } from './JoinMenu'
import { JoinedIcon, JoinedLabel } from './Joining'
import { PaperThumbnail } from './Thumbnail'
import { loadSearchLibraryStatus } from './api'
import {
  HOT_ALL,
  categoryLabel,
  hotPaperDate,
  hotPaperInterpretation,
  hotSearchPaper,
  isPrimaryCategory,
  paperCategories,
  primaryCategory,
  relatedSearchPaper,
  useHotDetail,
  type HotLanguage,
  type HotPaper,
} from './hotpapers'

const ICON = 'size-[var(--icon-8)] shrink-0'
const META =
  'text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] text-[var(--text-tertiary)]'
const HEADING =
  'm-0 flex min-h-[var(--space-8)] items-center gap-[var(--space-2)] !font-[family-name:var(--font-serif)] !text-[length:var(--font-subhead)] !leading-[var(--lh-subhead)] !font-[var(--fw-medium)] !text-[var(--text-primary)]'

/** Category filter driven by the upstream bilingual category_list (raw value is the cat param). */
export function HotSubjects({
  categories,
  value,
  onChange,
  language,
}: {
  categories: Record<string, number>
  value: string
  onChange: (value: string) => void
  language: HotLanguage
}): React.JSX.Element {
  const { t } = useTranslation('literature')
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [primary, setPrimary] = useState('')
  const entries = useMemo(
    () =>
      Object.keys(categories)
        .filter((raw) => raw !== HOT_ALL)
        .map((raw) => {
          const label = categoryLabel(raw, language)
          const separator = label.indexOf('/')
          return {
            raw,
            label,
            parent: separator < 0 ? label : label.slice(0, separator).trim(),
            child: separator < 0 ? '' : label.slice(separator + 1).trim(),
          }
        })
        .sort((left, right) => left.label.localeCompare(right.label)),
    [categories, language]
  )
  const search = query.trim().toLocaleLowerCase()
  const visible = entries.filter((entry) => entry.label.toLocaleLowerCase().includes(search))
  const groups = [...new Set(visible.map((entry) => entry.parent))].map((parent) => ({
    parent,
    entries: visible.filter((entry) => entry.parent === parent),
  }))
  const selected = entries.find((entry) => entry.raw === value)
  const selectedLabel = selected
    ? selected.label
    : isPrimaryCategory(value)
      ? categoryLabel(value, language)
      : t('discovery.hot.allCategories')
  const choose = (raw: string): void => {
    onChange(raw)
    setOpen(false)
  }
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setQuery('')
          setPrimary('')
        }
        setOpen(next)
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="md"
          className={`!gap-[calc(var(--space-3)/2)] !px-[var(--space-2)] !py-[calc(var(--space-3)/2)] ${value === HOT_ALL ? '!text-[var(--text-tertiary)]' : '!text-[var(--brand-text-primary)]'}`}
          icon={<Tags className={`${ICON} text-[var(--icon-outline-default)]`} />}
          aria-label={t('discovery.hot.filter')}
        >
          {selectedLabel}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" autoFocus={false} className="w-[var(--popover-width-md)]">
        <div className="border-b border-[var(--divider-default)] p-[var(--space-2)]">
          <SearchBox
            autoFocus
            size="sm"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setPrimary('')
            }}
            placeholder={t('discovery.hot.search')}
            aria-label={t('discovery.hot.search')}
          />
        </div>
        <ScrollArea
          className="max-h-[var(--command-list-max-height)] [&>[role=scrollbar]]:opacity-0 hover:[&>[role=scrollbar]]:opacity-[var(--opacity-full)]"
          overlay
        >
          <DropdownMenuRadioItem
            variant="select"
            className="aria-checked:!bg-transparent aria-checked:!text-[var(--text-primary)] [&>svg]:!text-[var(--brand-text-primary)]"
            checked={value === HOT_ALL}
            onSelect={() => choose(HOT_ALL)}
          >
            {t('discovery.hot.allCategories')}
          </DropdownMenuRadioItem>
          {groups.map((group) => {
            const primaryRaw = primaryCategory(group.entries[0].raw)
            return (
              <DropdownMenuSub
                key={group.parent}
                open={primary === group.parent}
                onOpenChange={(next) =>
                  setPrimary((current) =>
                    next ? group.parent : current === group.parent ? '' : current
                  )
                }
              >
                <DropdownMenuSubTrigger openOnHover showArrow={false}>
                  <ChevronLeft className="size-[var(--icon-6)] shrink-0" />
                  <span className="min-w-0 flex-1 whitespace-normal">{group.parent}</span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent
                  side="left"
                  align="start"
                  autoFocus={false}
                  className="w-[var(--popover-width-md)]"
                  aria-label={group.parent}
                >
                  <ScrollArea
                    overlay
                    className="max-h-[var(--command-list-max-height)]"
                    aria-label={group.parent}
                  >
                    <DropdownMenuRadioItem
                      key={primaryRaw}
                      variant="select"
                      className="aria-checked:!bg-transparent aria-checked:!text-[var(--text-primary)] [&>svg]:!text-[var(--brand-text-primary)]"
                      checked={value === primaryRaw}
                      onSelect={() => choose(primaryRaw)}
                    >
                      <span className="min-w-0 flex-1 whitespace-normal">
                        {t('discovery.hot.allSubcategories')}
                      </span>
                    </DropdownMenuRadioItem>
                    {group.entries
                      .filter((entry) => entry.child)
                      .map((entry) => (
                        <DropdownMenuRadioItem
                          key={entry.raw}
                          variant="select"
                          className="aria-checked:!bg-transparent aria-checked:!text-[var(--text-primary)] [&>svg]:!text-[var(--brand-text-primary)]"
                          checked={value === entry.raw}
                          onSelect={() => choose(entry.raw)}
                        >
                          <span className="min-w-0 flex-1 whitespace-normal">{entry.child}</span>
                        </DropdownMenuRadioItem>
                      ))}
                  </ScrollArea>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )
          })}
          {!visible.length && (
            <p className={`m-0 px-[var(--space-3)] py-[var(--space-2)] ${META}`}>
              {t('discovery.hot.noMatches')}
            </p>
          )}
        </ScrollArea>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function VenueIcon({ url }: { url: string }): React.JSX.Element {
  return (
    <Avatar
      aria-hidden
      image={webSearchSiteIconUrl(url)}
      fallback={<Globe className="size-[var(--icon-6)]" />}
      className="!size-[var(--icon-7)] shrink-0 border border-solid border-[var(--border-default)] !bg-[var(--surface-raised)] text-[var(--text-tertiary)]"
    />
  )
}

function HotCard({
  paper,
  language,
  saved,
  onOpen,
  onJoined,
  dismissing,
  onDismiss,
}: {
  paper: HotPaper
  language: HotLanguage
  saved: boolean
  onOpen: (paper: HotPaper) => void
  onJoined: (paper: HotPaper) => void
  dismissing: boolean
  onDismiss: (id: string) => void
}): React.JSX.Element {
  const { t } = useTranslation('literature')
  const categories = paperCategories(paper, language)
  const metadata = hotSearchPaper(paper)
  const date = hotPaperDate(paper.pubdate)
  const interpretation = hotPaperInterpretation(paper, language)
  return (
    <Card
      data-testid={`hot-paper-${paper.id}`}
      inert={dismissing || undefined}
      data-dismissing={dismissing}
      className="group/hot-card relative isolate flex min-w-0 flex-row overflow-hidden !rounded-[var(--radius-6)] !border-[var(--divider-default)] !bg-transparent !p-0 !shadow-none transition-[opacity,transform] duration-[var(--discovery-dismiss-duration)] ease-[var(--ease-standard)] data-[dismissing=true]:opacity-0 data-[dismissing=true]:-translate-y-[var(--space-4)] motion-reduce:transition-none"
    >
      <Button
        unstyled
        aria-label={t('discovery.hot.openPaper', { name: paper.title })}
        className="absolute inset-0 rounded-[var(--radius-6)] focus-visible:shadow-[var(--discovery-focus-shadow)]"
        onClick={() => onOpen(paper)}
      />
      <PaperThumbnail paper={metadata} compact />
      <div
        data-testid="hot-card-actions"
        data-joined={saved}
        className="data-[joined=true]:opacity-[var(--opacity-full)] pointer-events-none absolute right-[var(--space-4)] top-[calc(var(--space-3)+var(--lh-body-lv2)/2)] -translate-y-1/2 z-[var(--z-local-control)] flex gap-[var(--space-1)] opacity-0 group-hover/hot-card:pointer-events-auto group-hover/hot-card:opacity-[var(--opacity-full)] group-has-[:focus-visible]/hot-card:pointer-events-auto group-has-[:focus-visible]/hot-card:opacity-[var(--opacity-full)] has-[[aria-expanded=true]]:pointer-events-auto has-[[aria-expanded=true]]:opacity-[var(--opacity-full)]"
      >
        {saved ? (
          <JoinedIcon />
        ) : (
          <JoinLibraryMenu
            papers={[metadata]}
            label={t('discovery.prototype.joinLibrary')}
            icon={<Plus className={ICON} />}
            variant="secondary"
            size="sm"
            align="end"
            iconOnly
            className="!size-[var(--control-height-sm)] !min-w-[var(--control-height-sm)] !p-0 [&_svg]:!size-[var(--icon-8)] !border !border-[var(--divider-default)] !rounded-[var(--radius-4)] !text-[var(--text-tertiary)] !bg-[var(--bg-white-default)] hover:!bg-[var(--bg-gray-hover)]"
            showChevron={false}
            onJoined={() => onJoined(paper)}
          />
        )}
      </div>
      <div
        onClick={() => onOpen(paper)}
        className="relative flex min-w-0 flex-1 cursor-pointer flex-col gap-[var(--space-2)] px-[var(--space-4)] py-[var(--space-3)] font-[var(--fw-regular)]"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[var(--z-local-raised)] bg-[var(--bg-white-hover-transparent)] opacity-0 group-hover/hot-card:opacity-[var(--opacity-full)]"
        />
        <h2
          data-joined={saved}
          className="relative m-0 group-hover/hot-card:pr-[calc(var(--space-8)+var(--space-4))] group-has-[:focus-visible]/hot-card:pr-[calc(var(--space-8)+var(--space-4))] group-has-[[aria-expanded=true]]/hot-card:pr-[calc(var(--space-8)+var(--space-4))] data-[joined=true]:pr-[calc(var(--space-8)+var(--space-4))] !text-[length:var(--font-body-lv2)] !leading-[var(--lh-body-lv2)] !font-[var(--fw-medium)] !text-[var(--brand-text-primary)]"
        >
          <EllipsisText tooltipPortalled wrapperClassName="pointer-events-auto !block !w-full">
            {paper.title}
          </EllipsisText>
        </h2>
        <p className="relative m-0 h-[var(--lh-body-lv1)] shrink-0 text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] text-[var(--text-secondary)]">
          {interpretation ? (
            <EllipsisText tooltipPortalled wrapperClassName="pointer-events-auto !block !w-full">
              {interpretation}
            </EllipsisText>
          ) : (
            <span className="text-[var(--text-placeholder)]">
              {t('discovery.hot.interpretationPlaceholder')}
            </span>
          )}
        </p>
        <div className="relative flex min-w-0 items-center gap-[var(--space-2)] text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] text-[var(--text-secondary)]">
          {paper.venue_name && (
            <>
              <span className="flex shrink-0 items-center gap-[var(--space-1)]">
                <VenueIcon url={paper.url} />
                <span>{paper.venue_name}</span>
              </span>
              <Divider
                aria-hidden="true"
                orientation="vertical"
                className="!m-0 !min-h-0 !h-[calc(var(--font-body-lv1)-var(--space-1))] !self-center"
              />
            </>
          )}
          {date && (
            <>
              <span className="shrink-0">{date}</span>
              <Divider
                aria-hidden="true"
                orientation="vertical"
                className="!m-0 !min-h-0 !h-[calc(var(--font-body-lv1)-var(--space-1))] !self-center"
              />
            </>
          )}
          {paper.authors.length > 0 && (
            <EllipsisText tooltipPortalled wrapperClassName="pointer-events-auto min-w-0">
              {paper.authors.length > 1
                ? t('discovery.hot.authorSummary', { author: paper.authors[0] })
                : paper.authors[0]}
            </EllipsisText>
          )}
        </div>
        {categories.length > 0 && (
          <span className="pointer-events-auto relative flex min-w-0 items-center gap-[var(--space-1)] pr-[var(--space-8)] text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] text-[var(--text-placeholder)]">
            <Tags className="size-[var(--icon-6)] shrink-0" aria-hidden />
            {categories.join(', ')}
          </span>
        )}
      </div>
      <div className="absolute bottom-[var(--space-3)] right-[var(--space-4)] z-[var(--z-local-control)] opacity-0 group-hover/hot-card:opacity-[var(--opacity-full)] group-focus-within/hot-card:opacity-[var(--opacity-full)] has-[[aria-expanded=true]]:opacity-[var(--opacity-full)]">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton
              variant="ghost"
              size="xs"
              label={t('discovery.prototype.more')}
              icon={<MoreVertical />}
              disabled={dismissing}
              className="!text-[var(--icon-outline-default)]"
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => onDismiss(paper.id)}>
              <EyeOff className={ICON} />
              {t('discovery.prototype.hide')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </Card>
  )
}

export function HotDetail({
  paper,
  language,
  saved,
  onBack,
  onJoined,
}: {
  paper: HotPaper
  language: HotLanguage
  saved: boolean
  onBack: () => void
  onJoined: (paper: HotPaper) => void
}): React.JSX.Element {
  const { t } = useTranslation('literature')
  const { act } = useApp()
  const navigateWeb = useContext(WebNavigationContext)
  const { detail, loading } = useHotDetail(paper.id)
  const [joinedRelated, setJoinedRelated] = useState<string[]>([])
  const categories = paperCategories(paper, language)
  const metadata = hotSearchPaper(paper)
  const date = hotPaperDate(paper.pubdate)
  const related = detail?.related_papers ?? []
  useEffect(() => {
    const entries = detail?.related_papers ?? []
    if (!entries.length) return
    let active = true
    void loadSearchLibraryStatus(entries.map(relatedSearchPaper))
      .then((ids) => {
        if (active) setJoinedRelated((current) => [...new Set([...current, ...ids])])
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [detail])
  const originalUrl = paper.doi ? `https://doi.org/${paper.doi}` : paper.url
  const openOriginal = (url: string): void => {
    try {
      navigateWeb(url)
    } catch {
      void navigateWeb(url)
    }
  }
  return (
    <PageBody scroll="content" data-testid="hot-paper-detail" className="!block">
      <div className="mx-auto flex w-full max-w-[calc(var(--discovery-reader-width)+var(--space-8)*2)] flex-col gap-[var(--space-4)] px-[var(--space-5)] pt-[var(--space-5)] pb-[var(--space-8)] @[900px]:px-[var(--space-8)] font-[var(--fw-regular)]">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-[var(--space-4)]">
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
                onClick={() =>
                  act.startPanelDraft({
                    composerText: t('discovery.hot.discussPrompt', {
                      title: paper.title,
                      authors: paper.authors.join(', '),
                      url: originalUrl,
                    }),
                  })
                }
              />
            </Tooltip>
            {saved ? (
              <Button variant="primary" size="md" disabled icon={<Check />}>
                {t('discovery.prototype.joinedLibrary')}
              </Button>
            ) : (
              <JoinLibraryMenu
                papers={[metadata]}
                label={t('discovery.prototype.joinLibrary')}
                icon={<Plus className={ICON} />}
                variant="primary"
                size="md"
                align="end"
                showChevron={false}
                onJoined={() => onJoined(paper)}
              />
            )}
          </div>
        </header>
        <article className="flex w-full min-w-0 flex-col gap-[var(--space-4)]">
          <header className="flex flex-col gap-[var(--space-2)] border-b border-[var(--border-default)] pb-[var(--space-4)]">
            <h1 className="m-0 break-words !font-[family-name:var(--font-serif)] !text-[length:var(--font-display-lv1)] !leading-[var(--lh-display-lv1)] !font-[var(--fw-medium)] !text-[var(--brand-text-primary)]">
              {paper.title}
            </h1>
            {/* Future interpretation goes between the titles and bibliographic metadata.
                Reuse Reader's reading-summary body-lv2 typography and secondary text color;
                do not restyle the header or abstract. */}
            <div className={`flex flex-wrap items-center gap-[var(--space-2)] ${META}`}>
              {paper.venue_name && (
                <>
                  <span className="flex items-center gap-[var(--space-1)]">
                    <VenueIcon url={paper.url} />
                    <span>{paper.venue_name}</span>
                  </span>
                  <Divider
                    aria-hidden="true"
                    orientation="vertical"
                    className="!m-0 !min-h-0 !h-[var(--space-2)] !self-center [--divider-color:var(--border-default)]"
                  />
                </>
              )}
              {date && (
                <>
                  <span>{date}</span>
                  <Divider
                    aria-hidden="true"
                    orientation="vertical"
                    className="!m-0 !min-h-0 !h-[var(--space-2)] !self-center [--divider-color:var(--border-default)]"
                  />
                </>
              )}
              <span className="min-w-0">{paper.authors.join(', ')}</span>
              {originalUrl && (
                <>
                  <Divider
                    aria-hidden="true"
                    orientation="vertical"
                    className="!m-0 !min-h-0 !h-[var(--space-2)] !self-center [--divider-color:var(--border-default)]"
                  />
                  <Link
                    href={originalUrl}
                    className="max-w-full !text-[var(--link)] !no-underline hover:!underline"
                    onClick={(event) => {
                      event.preventDefault()
                      openOriginal(originalUrl)
                    }}
                  >
                    {t('discovery.hot.original')}
                  </Link>
                </>
              )}
            </div>
            {categories.length > 0 && (
              <span className={`inline-flex items-center gap-[var(--space-1)] ${META}`}>
                <Tags
                  className="size-[var(--icon-6)] text-[var(--icon-outline-default)]"
                  aria-hidden
                />
                {categories.join(', ')}
              </span>
            )}
          </header>
          <section className="flex flex-col gap-[var(--space-3)]">
            <h2 className={`${HEADING} gap-[var(--space-2)]`}>{t('discovery.hot.abstract')}</h2>
            <Card className="!rounded-[var(--radius-6)] !border-[var(--divider-default)] !bg-[var(--bg-component)] !px-[var(--space-5)] !py-[var(--space-4)] !shadow-none">
              <p className="m-0 text-[length:var(--font-body-lv2)] leading-[var(--lh-body-lv2)] font-[var(--fw-regular)] text-[var(--text-primary)]">
                {paper.abstract}
              </p>
            </Card>
          </section>
          <section className="flex flex-col gap-[var(--space-3)]">
            <h2 className={`${HEADING} gap-[var(--space-2)]`}>{t('discovery.hot.related')}</h2>
            {loading && (
              <div className="flex items-center gap-[var(--space-2)]">
                <Spinner size="sm" />
                <span className={META}>{t('discovery.hot.relatedLoading')}</span>
              </div>
            )}
            {!loading && !related.length && (
              <p className={`m-0 ${META}`}>{t('discovery.hot.relatedEmpty')}</p>
            )}
            <div className="overflow-hidden rounded-[var(--radius-6)] border border-[var(--divider-default)] px-[var(--space-3)] divide-y divide-[var(--divider-default)]">
              {related.map((item) => {
                const relatedKey = item.url || item.title
                const joined = joinedRelated.includes(relatedKey)
                return (
                  <div
                    key={relatedKey}
                    data-testid="hot-related-paper"
                    className="group/related-card -mx-[var(--space-3)] grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-[var(--space-3)] gap-y-[var(--space-1)] px-[var(--space-3)] py-[var(--space-3)] hover:bg-[var(--bg-gray-default-transparent)]"
                  >
                    <Link
                      href={item.url}
                      className="min-w-0 !font-[family-name:var(--font-main)] !text-[length:var(--font-body-lv2)] !leading-[var(--lh-body-lv2)] !text-[var(--link)] !no-underline hover:!underline hover:!text-[var(--brand-text-primary)]"
                      onClick={(event) => {
                        event.preventDefault()
                        if (item.url) openOriginal(item.url)
                      }}
                    >
                      <EllipsisText tooltipPortalled wrapperClassName="!flex !w-full">
                        {item.title}
                      </EllipsisText>
                    </Link>
                    <div className="col-start-2 row-start-1 -my-[var(--space-half)] hidden shrink-0 items-start group-hover/related-card:flex group-focus-within/related-card:flex has-[[aria-expanded=true]]:flex [@media(hover:none)]:flex">
                      {joined ? (
                        <JoinedLabel />
                      ) : (
                        <JoinLibraryMenu
                          papers={[relatedSearchPaper(item)]}
                          label={t('discovery.prototype.joinLibrary')}
                          variant="ghost"
                          icon={<Plus className={ICON} />}
                          className="!h-auto !min-h-0 !gap-[var(--space-1)] !bg-transparent hover:!bg-[var(--bg-white-hover-transparent)] !text-[var(--brand-text-primary)] !border-0 !px-[var(--space-2)] !py-[var(--space-half)] !leading-[var(--lh-body-lv2)]"
                          size="sm"
                          align="start"
                          showChevron={false}
                          onJoined={() =>
                            setJoinedRelated((current) => [...new Set([...current, relatedKey])])
                          }
                        />
                      )}
                    </div>
                    {item.abstract && (
                      <span className="col-span-2 min-w-0 text-[length:var(--font-body-lv1)] text-[var(--text-secondary)]">
                        <EllipsisText tooltipPortalled wrapperClassName="!block !w-full">
                          {item.abstract}
                        </EllipsisText>
                      </span>
                    )}
                    <span
                      className={`col-span-2 flex min-w-0 items-center gap-[var(--space-2)] ${META}`}
                    >
                      {[item.venue_name, hotPaperDate(item.pubdate), item.authors.join(', ')]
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
                            {index === 0 && item.venue_name ? (
                              <span className="flex shrink-0 items-center gap-[var(--space-1)]">
                                <VenueIcon url={item.url} />
                                <span>{value}</span>
                              </span>
                            ) : (
                              <EllipsisText
                                tooltipPortalled
                                wrapperClassName={index < 2 ? 'shrink-0' : 'min-w-0'}
                              >
                                {value}
                              </EllipsisText>
                            )}
                          </React.Fragment>
                        ))}
                    </span>
                  </div>
                )
              })}
            </div>
          </section>
        </article>
      </div>
    </PageBody>
  )
}

interface HotLayoutProps {
  ids: readonly string[]
  children: React.ReactNode
}

/** Capture positions before React removes a card, then animate surviving cards into place. */
class HotLayout extends React.Component<
  HotLayoutProps,
  Record<string, never>,
  Map<string, DOMRect> | null
> {
  private root = React.createRef<HTMLDivElement>()
  private animations = new Set<Animation>()

  getSnapshotBeforeUpdate(previous: HotLayoutProps): Map<string, DOMRect> | null {
    const removed = previous.ids.some((id) => !this.props.ids.includes(id))
    const onlyRemoved = this.props.ids.every((id) => previous.ids.includes(id))
    if (!removed || !onlyRemoved || window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      return null
    return new Map(
      Array.from(this.root.current?.children ?? []).flatMap((child) => {
        const id = child.getAttribute('data-layout-key')
        const rect = child.getBoundingClientRect()
        return id && rect.bottom > 0 && rect.top < window.innerHeight ? [[id, rect] as const] : []
      })
    )
  }

  componentDidUpdate(
    _previous: HotLayoutProps,
    _state: Record<string, never>,
    snapshot: Map<string, DOMRect> | null
  ): void {
    if (!snapshot || !this.root.current) return
    this.animations.forEach((animation) => animation.cancel())
    this.animations.clear()
    const style = getComputedStyle(this.root.current)
    const duration = parseFloat(style.getPropertyValue('--discovery-reflow-duration'))
    const easing = style.getPropertyValue('--ease-standard').trim()
    for (const child of Array.from(this.root.current.children)) {
      if (!(child instanceof HTMLElement)) continue
      const before = snapshot.get(child.dataset.layoutKey ?? '')
      if (!before) continue
      const after = child.getBoundingClientRect()
      const x = before.left - after.left
      const y = before.top - after.top
      if (!x && !y) continue
      const animation = child.animate(
        [{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }],
        { duration, easing }
      )
      this.animations.add(animation)
      animation.onfinish = () => this.animations.delete(animation)
    }
  }

  componentWillUnmount(): void {
    this.animations.forEach((animation) => animation.cancel())
  }

  render(): React.JSX.Element {
    return (
      <div
        ref={this.root}
        data-testid="hot-paper-grid"
        className="grid grid-cols-1 items-start gap-x-[var(--space-4)] discovery-wide:grid-cols-2"
      >
        {this.props.children}
      </div>
    )
  }
}

/** The hot-topics card grid (loading / error / empty / cards); detail is owned by the host. */
export function HotGrid({
  papers,
  loading,
  error,
  hasData,
  language,
  saved,
  onOpen,
  onJoined,
  onRetry,
  dismissals,
  onDismiss,
}: {
  papers: HotPaper[]
  loading: boolean
  error: LiteratureErrorMessage | null
  hasData: boolean
  language: HotLanguage
  saved: readonly string[]
  onOpen: (paper: HotPaper) => void
  onJoined: (paper: HotPaper) => void
  onRetry: () => void
  dismissals: Readonly<Record<string, 'leaving' | 'feedback' | 'closing'>>
  onDismiss: (id: string) => void
}): React.JSX.Element {
  const { t } = useTranslation('literature')
  if (loading && !hasData) {
    return (
      <div className="grid grid-cols-1 gap-[var(--space-4)] discovery-wide:grid-cols-2">
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className="h-[var(--discovery-card-height)] w-full" />
        ))}
      </div>
    )
  }
  if (error) {
    return (
      <EmptyState
        title={t(error.key)}
        action={
          <Button variant="primary" onClick={onRetry}>
            {t('discovery.hot.retry')}
          </Button>
        }
      />
    )
  }
  if (!papers.length) {
    return (
      <EmptyState title={t('discovery.hot.empty')} description={t('discovery.hot.emptyHint')} />
    )
  }
  return (
    <HotLayout ids={papers.map((paper) => paper.id)}>
      {papers.map((paper) => (
        <div
          key={paper.id}
          data-layout-key={paper.id}
          data-testid={`hot-dismissal-${paper.id}`}
          data-phase={dismissals[paper.id] ?? 'visible'}
          className="min-w-0 pb-[var(--space-4)] transition-[padding-bottom] duration-[var(--discovery-dismiss-duration)] ease-[var(--ease-standard)] data-[phase=closing]:pb-0 motion-reduce:transition-none"
        >
          <div
            data-collapsed={
              dismissals[paper.id] === 'feedback' || dismissals[paper.id] === 'closing'
            }
            className="grid grid-rows-[1fr] transition-[grid-template-rows] duration-[var(--discovery-dismiss-duration)] ease-[var(--ease-standard)] data-[collapsed=true]:grid-rows-[0fr] motion-reduce:transition-none"
          >
            <div className="min-h-0 overflow-hidden">
              <HotCard
                paper={paper}
                language={language}
                saved={saved.includes(paper.id)}
                onOpen={onOpen}
                onJoined={onJoined}
                dismissing={!!dismissals[paper.id]}
                onDismiss={onDismiss}
              />
            </div>
          </div>
          <div
            aria-hidden={dismissals[paper.id] !== 'feedback'}
            data-expanded={dismissals[paper.id] === 'feedback'}
            data-visible={dismissals[paper.id] === 'feedback'}
            className="grid grid-rows-[0fr] opacity-0 transition-[grid-template-rows,opacity] duration-[var(--discovery-dismiss-duration)] ease-[var(--ease-standard)] data-[expanded=true]:grid-rows-[1fr] data-[visible=true]:opacity-[var(--opacity-full)] motion-reduce:transition-none"
          >
            <div className="min-h-0 overflow-hidden">
              {dismissals[paper.id] && (
                <p
                  role="status"
                  className={`m-0 py-[var(--space-1)] text-center font-[var(--fw-regular)] ${META}`}
                >
                  {t('discovery.prototype.hidden')}
                </p>
              )}
            </div>
          </div>
        </div>
      ))}
    </HotLayout>
  )
}
