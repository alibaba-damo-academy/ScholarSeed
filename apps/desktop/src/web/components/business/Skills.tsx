import React from 'react'
import emptyImage from '../../assets/empty_img.webp'
import { createFormatters } from '../../localization/format'
import {
  ArrowLeft,
  Package,
  Ellipsis,
  ChevronDown,
  ChevronRight,
  Folders,
  Hammer,
  LockKeyhole,
  MessageCircle,
  RotateCw,
  Trash2,
  Upload,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import {
  SkillDocumentError,
  SkillCatalogError,
  deleteSkill,
  getSkillDocument,
  getSkills,
  setSkillActive,
  SKILL_ERROR_DUPLICATE,
  type SkillInfo,
  type SkillAttributionInfo,
  type MarketplaceSkill,
  uploadSkillFile,
  previewSkillFile,
  type SkillUploadPreview,
} from '../../api'
import { SKILL_SURFACE_SETTINGS } from '../../../common/contracts/skills'
import type { PluginReport, PluginInstallationReceipt } from '../../../common/contracts/plugins'
import { Icon } from '../../icons'
import {
  productSkillGroup,
  skillActivationControl,
  skillDescription,
  skillName,
  skillDocumentBody,
  SKILL_GROUPS,
  type SkillInstallNotice,
  skillMutationMessage,
  type SkillMutationMessage,
  skillUseFailureMessage,
  type TaskStarterSkillFailure,
} from '../../skill'
import { useApp } from '../../store'
import { resolveTaskStarterSkill } from '../../skill'
import { useAccountAccess } from './access'
import { LoginPrompt } from './LoginPrompt'
import { useMarketplace, useSkillUpdates } from './marketplace'
import { Classification } from './Classification'
import { droppedSkillFiles, packageSkillDirectory } from './skillupload'
import { Markdown, MarkdownContent, MARKDOWN_DOCUMENT_CLASS_NAME } from '../primitive/Markdown'
import { ConfirmationCard } from '../primitive/Confirmation'
import { IconFont } from '../primitive/Iconfont'
import { FileFormatIcon } from '../primitive/FileIcon'
import {
  Alert,
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogPortal,
  AlertDialogTitle,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPortal,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  EllipsisText,
  IconButton,
  Input,
  SearchBox,
  ScrollArea,
  Spinner,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  Label,
  Textarea,
  Switch,
  Tag,
  Tabs,
  TabsList,
  TabsTrigger,
  Tooltip,
  useToast,
} from '../ui'

const TAB_MARKETPLACE = 'marketplace'
const TAB_SYSTEM = 'scholarseed'
const TAB_USER = 'user'
const TAB_HUB = 'hub'
const PLUGIN_CREATOR_SKILL = 'plugin-create'
const SKILL_TABS = [
  { id: TAB_HUB, labelKey: 'groups.hub' },
  { id: TAB_USER, labelKey: 'groups.user' },
  { id: TAB_SYSTEM, labelKey: 'groups.scholarseed' },
] as const
const UPLOAD_ACCEPT = '.zip,.md'
const PAGE_CLASS = 'relative flex h-full min-h-0 w-full min-w-0 flex-col'
const LIST_SCROLL_CLASS = 'h-full min-h-0 flex-1 overflow-y-auto'
const LOADING_TEXT_CLASS =
  'text-[length:var(--font-body-lv2)] font-[var(--fw-regular)] text-[var(--text-tertiary)]'
const SEARCH_EMPTY_CLASS =
  'min-h-[var(--skills-empty-height)] w-full flex-1 content-center [&_.vds-empty-state\\_\\_title]:text-[length:var(--font-body-lv2)] [&_.vds-empty-state\\_\\_title]:text-[var(--text-secondary)]'
const GRID_CLASS =
  'grid grid-cols-1 gap-[var(--space-4)] md:grid-cols-2 lg:grid-cols-3 [@media(width>1600px)]:[&>*]:max-w-[var(--skills-card-max-width)] [@media(width>1600px)]:grid-cols-[repeat(auto-fill,minmax(var(--skills-card-min-width),1fr))]'
const ADD_SKILL_UPLOAD_STROKE = 1.8
const CARD_CLASS =
  'group relative isolate flex flex-col gap-[var(--space-3)] !rounded-[var(--radius-6)] !bg-transparent hover:!bg-[var(--bg-gray-default-transparent)] py-[var(--space-3)] !shadow-none'
const DIALOG_CLASS =
  '!w-[var(--skills-detail-viewport-width)] !max-w-none font-[var(--fw-regular)] [&_*]:!font-[var(--fw-regular)]'
const DETAIL_DIALOG_CLASS =
  '!w-[var(--skills-document-viewport-width)] !max-w-none h-[var(--skills-detail-viewport-height)] !flex flex-col !gap-[var(--space-3)] !px-[var(--space-5)] !pt-[var(--space-3)] !pb-[var(--space-5)] !z-[var(--z-modal-nested)]'
const DETAIL_META_CLASS =
  'flex flex-wrap items-center gap-[var(--space-2)] !text-[length:var(--font-body-lv1)] !leading-[var(--lh-body-lv1)] !font-[var(--fw-regular)] !text-[var(--text-tertiary)]'
const DETAIL_DESCRIPTION_CLASS =
  'text-[length:var(--font-body-lv1)] font-[var(--fw-regular)] leading-[var(--lh-body-lv1)] text-[var(--text-tertiary)] [overflow-wrap:anywhere]'

function SkillVersion({ version }: { version: string | undefined }): React.JSX.Element {
  const { t } = useTranslation('skills')
  return (
    <span className="inline-flex min-w-0 items-center gap-[var(--space-1)] [overflow-wrap:anywhere]">
      <Folders
        aria-hidden="true"
        className="size-[var(--icon-7)] shrink-0"
        data-testid="detail-version-icon"
      />
      <span>{version ? t('version', { version }) : t('noVersion')}</span>
    </span>
  )
}

function groupLabel(skill: SkillInfo, t: TFunction<'skills'>): string {
  const key = SKILL_GROUPS.find((group) => group.id === skill.group)?.labelKey
  return key ? t(key) : ''
}

function SkillUseFailure({
  failure,
  name,
}: {
  failure: TaskStarterSkillFailure
  name: string
}): React.JSX.Element {
  const { t: translate } = useTranslation('skills')
  return <>{skillUseFailureMessage(translate, failure, name)}</>
}

function SkillAttribution({ skill }: { skill: SkillAttributionInfo }): React.JSX.Element {
  const { t } = useTranslation('skills')
  const attribution = skill.attribution
  const url = attribution?.repository_url
  const unavailable =
    skill.attributionStatus === 'invalid' || skill.attributionStatus === 'unavailable'
  const repository = url ? null : (
    <span>{t(unavailable ? 'attribution.unavailable' : 'attribution.missing')}</span>
  )
  return (
    <span className="flex min-w-0 flex-1 items-center gap-[var(--space-2)] text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] font-[var(--fw-regular)] text-[var(--text-tertiary)]">
      {url && (
        <Badge
          size="sm"
          variant="secondary"
          className="!rounded-[var(--radius-2)] !bg-[var(--bg-gray-default-transparent)] !font-[var(--fw-regular)] !text-[var(--text-tertiary)]"
        >
          {t('marketplace.github')}
        </Badge>
      )}
      {repository}
    </span>
  )
}

function AddSkillButton({
  onUpload,
  onCreate,
  compact = false,
}: {
  onUpload: () => void
  onCreate: () => void
  compact?: boolean
}): React.JSX.Element {
  const { t } = useTranslation('skills')

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant={compact ? 'outline' : 'primary'}
          size={compact ? 'sm' : 'md'}
          icon={<Icon name="plus" size={14} color="currentColor" />}
          data-testid={compact ? 'skills-add-empty' : 'skills-add'}
        >
          {t('add')}
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset="--space-2">
        <DropdownMenuItem
          icon={<IconFont type="icon-shushen" />}
          description={t('createWithScholarSeedDescription')}
          data-testid={compact ? 'skills-create-empty' : 'skills-create'}
          onSelect={onCreate}
        >
          {t('createWithScholarSeed')}
        </DropdownMenuItem>
        <DropdownMenuItem
          icon={<Upload aria-hidden="true" style={{ strokeWidth: ADD_SKILL_UPLOAD_STROKE }} />}
          description={t('uploadSkillDescription')}
          onSelect={onUpload}
        >
          {t('uploadSkill')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** One device-wide settings surface; Composer reuses the same upload dialog. */
type SkillPageNotice =
  | {
      key: 'loadFailed' | 'toggleFailed' | 'documentFailed' | 'deleteFailed' | 'deleted'
      detail?: string
    }
  | { key: 'enabled' | 'disabled'; name: string }
  | SkillInstallNotice
  | SkillMutationMessage

function SkillNotice({ notice }: { notice: SkillPageNotice | string }): React.JSX.Element {
  const { t } = useTranslation('skills')
  if (typeof notice === 'string') return <>{notice}</>
  return (
    <>
      {'name' in notice ? (
        t(notice.key, { name: notice.name })
      ) : (
        <>
          {t(notice.key)}
          {'detail' in notice && notice.detail && <span> {notice.detail}</span>}
        </>
      )}
    </>
  )
}

function SkillLoading(): React.JSX.Element {
  const { t } = useTranslation('skills')
  return (
    <div className="flex flex-1 items-center justify-center">
      <div
        role="status"
        data-testid="skills-loading"
        className={`flex flex-col items-center gap-[var(--space-3)] ${LOADING_TEXT_CLASS}`}
      >
        <Spinner size="md" role="presentation" aria-hidden="true" />
        <span>{t('loading')}</span>
      </div>
    </div>
  )
}

export function Skills({
  navigation,
  target,
  detailContentClassName = '',
}: {
  navigation?: React.ReactNode
  target?: { name?: string } | null
  detailContentClassName?: string
} = {}): React.JSX.Element {
  const { state, act } = useApp()
  const { authenticated, revision } = useAccountAccess(state.backendReady)
  const { t, i18n } = useTranslation('skills')
  const language = i18n.resolvedLanguage || i18n.language
  const { t: ui } = useTranslation('ui')
  const { toast } = useToast()
  const [skills, setSkills] = React.useState<SkillInfo[]>([])
  const [tab, setTab] = React.useState(TAB_MARKETPLACE)
  const [queries, setQueries] = React.useState<Record<string, string>>({})
  const query = queries[tab] ?? ''
  const updateQuery = (value: string): void => {
    setQueries((current) => ({ ...current, [tab]: value }))
  }
  const searchRef = React.useRef<HTMLInputElement>(null)
  const listRef = React.useRef<HTMLDivElement>(null)
  const paginationRef = React.useRef<HTMLDivElement>(null)
  const [loading, setLoading] = React.useState(true)
  const [loaded, setLoaded] = React.useState(false)
  const [loadError, setLoadError] = React.useState<SkillPageNotice | null>(null)
  const [notice, setNotice] = React.useState<SkillPageNotice | string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [toggling, setToggling] = React.useState<ReadonlySet<string>>(new Set())
  const [detail, setDetail] = React.useState<{ skill: SkillInfo; document: string } | null>(null)
  const [adding, setAdding] = React.useState(false)
  const [using, setUsing] = React.useState<SkillInfo | 'create' | null>(null)
  const [enablingUse, setEnablingUse] = React.useState<SkillInfo | null>(null)
  const [useProject, setUseProject] = React.useState('')
  const [useDescription, setUseDescription] = React.useState('')
  const [removing, setRemoving] = React.useState<SkillInfo | null>(null)
  const [loginSkill, setLoginSkill] = React.useState<string | null>(null)
  const localGeneration = React.useRef(0)
  const loadedRef = React.useRef(false)
  const activationRevision = React.useRef(0)
  const activationChanges = React.useRef(
    new Map<string, { enabled: boolean; revision: number; pending: boolean }>()
  )

  const load = React.useCallback(async (): Promise<void> => {
    const request = ++localGeneration.current
    const activation = activationRevision.current
    setLoading(!loadedRef.current)
    try {
      const rows = await getSkills(SKILL_SURFACE_SETTINGS, language)
      if (request !== localGeneration.current) return
      const next = rows
        .filter((row) => productSkillGroup(row.group) !== null)
        .map((row) => {
          const change = activationChanges.current.get(row.name)
          return change && (change.pending || change.revision > activation)
            ? { ...row, enabled: change.enabled }
            : row
        })
      for (const [name, change] of activationChanges.current) {
        if (!change.pending && change.revision <= activation) activationChanges.current.delete(name)
      }
      loadedRef.current = true
      setLoaded(true)
      setLoadError(null)
      setSkills(next)
    } catch (error) {
      if (request !== localGeneration.current) return
      toast({ tone: 'error', title: t('loadFailed') })
      if (!loadedRef.current)
        setLoadError({
          key: 'loadFailed',
          detail:
            error instanceof SkillCatalogError
              ? undefined
              : error instanceof Error
                ? error.message
                : undefined,
        })
    } finally {
      if (request === localGeneration.current) setLoading(false)
    }
  }, [toast, t, language])
  const updates = useSkillUpdates(skills, load)
  React.useEffect(() => {
    if (tab === TAB_USER || tab === TAB_HUB) void load()
  }, [tab, load])
  const market = useMarketplace({
    enabled: tab === TAB_MARKETPLACE,
    query,
    skills,
    onInstalled: load,
  })
  const { catalogue, loadAttribution } = market
  React.useEffect(() => {
    const viewport = listRef.current
    if (tab !== TAB_MARKETPLACE || !viewport || !catalogue) return
    const cards = viewport.querySelectorAll<HTMLElement>('[data-marketplace-attribution]')
    if (!cards.length) return
    const items = new Map(catalogue.items.map((skill) => [skill.slug, skill]))
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          observer.unobserve(entry.target)
          const slug = entry.target.getAttribute('data-marketplace-attribution')
          const skill = slug ? items.get(slug) : undefined
          if (skill?.attributionDeferred) void loadAttribution(skill)
        }
      },
      { root: viewport }
    )
    cards.forEach((card) => observer.observe(card))
    return () => observer.disconnect()
  }, [tab, catalogue, loadAttribution])
  React.useEffect(() => {
    if (tab !== TAB_MARKETPLACE || market.loading || market.failed || !market.catalogue?.nextCursor)
      return
    const target = paginationRef.current
    if (!target || !listRef.current) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect()
          void market.more()
        }
      },
      { root: listRef.current }
    )
    observer.observe(target)
    return () => observer.disconnect()
  }, [tab, market])
  React.useEffect(() => {
    void load()
    return () => {
      localGeneration.current += 1
    }
  }, [load, revision])

  const toggle = async (skill: SkillInfo): Promise<void> => {
    if (!skill.toggleable || activationChanges.current.get(skill.name)?.pending) return
    const nextEnabled = !skill.enabled
    activationChanges.current.set(skill.name, {
      enabled: nextEnabled,
      revision: ++activationRevision.current,
      pending: true,
    })
    setToggling((current) => new Set(current).add(skill.name))
    let enabled = skill.enabled
    setSkills((current) =>
      current.map((item) => (item.name === skill.name ? { ...item, enabled: nextEnabled } : item))
    )
    try {
      if (!(await setSkillActive(skill.name, nextEnabled))) {
        setSkills((current) =>
          current.map((item) =>
            item.name === skill.name ? { ...item, enabled: skill.enabled } : item
          )
        )
        toast({ tone: 'error', title: t('toggleFailed') })
        return
      }
      enabled = nextEnabled
      setNotice(null)
      toast({
        tone: 'success',
        title: t(skill.enabled ? 'disabled' : 'enabled', { name: skillName(skill, language) }),
      })
    } catch (error) {
      setSkills((current) =>
        current.map((item) =>
          item.name === skill.name ? { ...item, enabled: skill.enabled } : item
        )
      )
      toast({
        tone: 'error',
        title: t('toggleFailed'),
        description: error instanceof Error ? error.message : undefined,
      })
    } finally {
      activationChanges.current.set(skill.name, {
        enabled,
        revision: ++activationRevision.current,
        pending: false,
      })
      setToggling((current) => {
        const next = new Set(current)
        next.delete(skill.name)
        return next
      })
    }
  }

  const view = async (skill: SkillInfo): Promise<void> => {
    setBusy(true)
    try {
      setDetail({ skill, document: await getSkillDocument(skill.name) })
    } catch (error) {
      toast({
        tone: 'error',
        title: (
          <SkillNotice
            notice={{
              key: 'documentFailed',
              detail:
                error instanceof SkillDocumentError
                  ? undefined
                  : error instanceof Error
                    ? error.message
                    : undefined,
            }}
          />
        ),
      })
    } finally {
      setBusy(false)
    }
  }

  const remove = async (): Promise<void> => {
    if (!removing) return
    setBusy(true)
    try {
      const result = await deleteSkill(removing.name)
      if (!result.ok) {
        toast({
          tone: 'error',
          title: (
            <SkillNotice notice={skillMutationMessage(result.code, result.error, 'deleteFailed')} />
          ),
        })
        return
      }
      setRemoving(null)
      setDetail(null)
      await load()
    } catch (error) {
      toast({
        tone: 'error',
        title: t('deleteFailed'),
        description: error instanceof Error ? error.message : undefined,
      })
    } finally {
      setBusy(false)
    }
  }

  const keyword = query.trim().toLocaleLowerCase()
  const selectedLabel = tab === TAB_MARKETPLACE ? market.label : ''
  const illustratedEmpty =
    !keyword && !selectedLabel && (tab === TAB_USER || tab === TAB_MARKETPLACE)
  const visible =
    tab === TAB_MARKETPLACE
      ? []
      : skills.filter(
          (skill) =>
            (tab === TAB_HUB
              ? skill.group === TAB_USER && Boolean(skill.hub)
              : skill.group === tab && (tab !== TAB_USER || !skill.hub)) &&
            (!selectedLabel || skill.labels?.some((label) => label.slug === selectedLabel)) &&
            (!keyword ||
              `${skill.name}\n${skillName(skill, language)}\n${skillDescription(skill, language)}`
                .toLocaleLowerCase()
                .includes(keyword))
        )
  const appliedTarget = React.useRef<typeof target>(null)
  React.useLayoutEffect(() => {
    if (!target?.name || appliedTarget.current === target) return
    const skill = skills.find((entry) => entry.name === target.name)
    if (!skill) return
    appliedTarget.current = target
    const targetTab = skill.group === TAB_SYSTEM ? TAB_SYSTEM : skill.hub ? TAB_HUB : TAB_USER
    setDetail(null)
    setQueries((current) => ({ ...current, [targetTab]: skill.name }))
    setTab(targetTab)
  }, [target, skills])
  const detailSkill = market.selected
    ? (market.installed(market.selected) ?? null)
    : detail
      ? (skills.find((skill) => skill.name === detail.skill.name) ?? detail.skill)
      : null
  const activeDetail = market.selected ?? detailSkill
  const detailTitle = market.selected?.name ?? (detailSkill ? skillName(detailSkill, language) : '')
  const detailEnabled = detailSkill?.enabled ?? false
  const detailUpdate = !market.selected
    ? updates.available.find((skill) => skill.name === detailSkill?.name)
    : undefined
  const detailVersion =
    market.selected?.version ?? detailSkill?.hub?.version ?? detailSkill?.version
  const detailAttribution = market.selected?.attribution ?? detailSkill?.attribution
  const detailAuthor = detailAttribution?.repository_name.split('/')[0]
  const closeDetail = (): void => {
    setDetail(null)
    market.select(null)
  }
  const openSkillUse = (skill: SkillInfo): void => {
    if (!skill.enabled) {
      closeDetail()
      setEnablingUse(skill)
      return
    }
    openUseDialog(skill)
  }
  const openUseDialog = (target: SkillInfo | 'create'): void => {
    closeDetail()
    setUseProject(state.homeSelectedProjectId ?? state.projects[0]?.id ?? '')
    setUseDescription('')
    setUsing(target)
  }
  const createSkill = (): void => openUseDialog('create')
  const marketInstall = (skill: MarketplaceSkill, compact = false): React.JSX.Element => {
    const local = market.installed(skill)
    if (compact && local) {
      return (
        <Tooltip content={t('marketplace.installedShort')}>
          <span
            role="img"
            aria-label={t('marketplace.installedShort')}
            tabIndex={0}
            className="inline-flex size-[var(--control-height-mini)] items-center justify-center text-[var(--brand-text-primary)]"
            data-testid={`marketplace-install-${skill.slug}`}
          >
            <IconFont
              type="line-operation-select"
              className="!text-[length:var(--icon-6)] font-[var(--fw-regular)]"
            />
          </span>
        </Tooltip>
      )
    }
    if (compact) {
      return (
        <Tooltip
          portalled
          content={t(
            market.installing === skill.slug ? 'upload.installing' : 'installation.install'
          )}
        >
          <IconButton
            variant="tertiary"
            size="mini"
            icon={<IconFont type="line-operation-add" />}
            label={t(market.installing === skill.slug ? 'upload.installing' : 'upload.install')}
            loading={market.installing === skill.slug}
            disabled={Boolean(
              market.installing || !skill.version || skill.moderation === 'blocked'
            )}
            onClick={() => void market.install(skill)}
            data-testid={`marketplace-install-${skill.slug}`}
          />
        </Tooltip>
      )
    }
    return (
      <Button
        variant="primary"
        size="md"
        disabled={Boolean(market.installing || !skill.version || skill.moderation === 'blocked')}
        onClick={() => (local ? openSkillUse(local) : void market.install(skill))}
        data-testid={`marketplace-install-${skill.slug}`}
      >
        {local
          ? t('marketplace.use')
          : market.installing === skill.slug
            ? t('upload.installing')
            : t('upload.install')}
      </Button>
    )
  }
  const actions = (
    <>
      <SearchBox
        ref={searchRef}
        containerClassName="w-[var(--skills-search-width)]"
        value={query}
        onChange={(event) => updateQuery(event.target.value)}
        placeholder={t('search')}
        aria-label={t('search')}
        data-testid="skills-search"
        trailing={
          query ? (
            <IconButton
              size="xs"
              variant="ghost"
              label={t('clearSearch')}
              icon={<Icon name="close" size={14} />}
              onClick={() => {
                updateQuery('')
                searchRef.current?.focus()
              }}
            />
          ) : undefined
        }
      />
      {tab === TAB_MARKETPLACE && (
        <Button variant="outline" data-testid="skills-installed" onClick={() => setTab(TAB_HUB)}>
          <Package aria-hidden="true" className="size-[var(--icon-6)]" />
          {t('marketplace.installedShort')} {skills.length}
        </Button>
      )}
      <AddSkillButton onUpload={() => setAdding(true)} onCreate={createSkill} />
    </>
  )

  return (
    <section className={PAGE_CLASS} data-testid="skills-page">
      <div className="shrink-0">
        <div className="catalog-content mb-[var(--space-4)] flex shrink-0 flex-wrap items-center gap-[var(--space-2)]">
          {tab === TAB_MARKETPLACE && navigation}
          {tab !== TAB_MARKETPLACE && (
            <Button
              variant="ghost"
              className="!pl-0 !text-[length:var(--font-body-lv2)] !font-[var(--fw-medium)] !text-[var(--text-primary)]"
              onClick={() => setTab(TAB_MARKETPLACE)}
            >
              <ArrowLeft
                aria-hidden="true"
                className="size-[var(--icon-6)] text-[var(--text-tertiary)]"
              />
              {t('groups.installed')}
            </Button>
          )}
          {tab !== TAB_MARKETPLACE && (
            <Tabs
              className="order-last w-full"
              value={tab}
              onValueChange={(value) => setTab(String(value))}
            >
              <TabsList aria-label={t('groups.label')} className="!w-fit">
                {SKILL_TABS.map((group) => (
                  <TabsTrigger
                    key={group.id}
                    value={group.id}
                    data-testid={`skills-tab-${group.id}`}
                  >
                    {t(group.labelKey)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-[var(--space-2)]">
            {tab === TAB_HUB && (
              <>
                {updates.available.length > 0 && (
                  <Button
                    variant="tertiary"
                    size="md"
                    data-testid="skills-update-all"
                    icon={
                      <RotateCw className="!size-[var(--icon-7)] text-[var(--icon-outline-default)]" />
                    }
                    loading={Boolean(updates.updating)}
                    disabled={loading || busy || toggling.size > 0 || !updates.available.length}
                    onClick={() => void updates.update(updates.available)}
                  >
                    {t('updates.all')}
                  </Button>
                )}
              </>
            )}
          </div>
          {actions}
        </div>
        {tab === TAB_MARKETPLACE && (
          <div className="catalog-content mb-[var(--space-4)] flex shrink-0 flex-col gap-[var(--space-2)]">
            <div className="flex min-w-0 items-center gap-[var(--space-3)]">
              <div className="min-w-0 flex-1">
                <Classification
                  labels={market.labels}
                  value={market.label}
                  disabled={market.labelsLoading}
                  onValueChange={market.setLabel}
                />
              </div>
              {market.labelsLoading && (
                <span role="status" className={`shrink-0 ${LOADING_TEXT_CLASS}`}>
                  {t('classification.loading')}
                </span>
              )}
            </div>
            {market.labelsFailed && (
              <Button variant="ghost" size="sm" onClick={market.refresh}>
                {t('retry')}
              </Button>
            )}
          </div>
        )}
      </div>
      {notice && (
        <div role="status" className="flex items-center gap-[var(--space-2)] text-sm">
          <SkillNotice notice={notice} />
          <Button variant="ghost" onClick={() => setNotice(null)} aria-label={t('dismiss')}>
            <Icon name="close" size={14} />
          </Button>
        </div>
      )}
      <ScrollArea
        overlay
        className="min-h-0 flex-1"
        viewportRef={listRef}
        viewportClassName={LIST_SCROLL_CLASS}
        viewportProps={{ 'data-testid': 'skills-list', 'aria-label': t('groups.label') }}
      >
        <div className="catalog-content flex min-h-full flex-1 flex-col">
          {tab === TAB_MARKETPLACE ? (
            market.loading && !market.catalogue ? (
              <SkillLoading />
            ) : (
              <>
                {market.failed && (
                  <div className="flex flex-1 items-center justify-center">
                    <EmptyState
                      data-testid="skills-load-error"
                      title={t('marketplace.loadFailed')}
                      action={
                        <Button
                          variant="outline"
                          onClick={() => (market.catalogue ? void market.more() : market.refresh())}
                        >
                          {t('retry')}
                        </Button>
                      }
                    />
                  </div>
                )}
                {!market.failed && market.catalogue?.items.length === 0 && (
                  <EmptyState
                    data-testid="skills-empty"
                    variant={keyword || selectedLabel ? 'default' : 'compact'}
                    className={
                      keyword || selectedLabel
                        ? SEARCH_EMPTY_CLASS
                        : 'min-h-[var(--skills-empty-height)] w-full rounded-[var(--radius-6)] bg-[var(--surface-hover)] [&>[aria-hidden]]:bg-[var(--surface-active)]'
                    }
                    image={keyword || selectedLabel ? { src: emptyImage, alt: '' } : undefined}
                    icon={keyword || selectedLabel ? undefined : <Hammer strokeWidth={1.45} />}
                    title={keyword || selectedLabel ? t('noMatch') : t('marketplaceEmpty')}
                  />
                )}
                <div className={GRID_CLASS}>
                  {market.catalogue?.items.map((skill) => (
                    <Card
                      key={skill.slug}
                      padding="none"
                      className={CARD_CLASS}
                      data-testid={`marketplace-card-${skill.slug}`}
                      data-marketplace-attribution={
                        skill.attributionDeferred ? skill.slug : undefined
                      }
                    >
                      <Button
                        unstyled
                        className="absolute inset-0 cursor-pointer rounded-[var(--radius-6)] border-0 bg-transparent p-0 focus-visible:shadow-[var(--focus-brand)]"
                        disabled={Boolean(market.installing)}
                        data-testid={`marketplace-open-${skill.slug}`}
                        onClick={() => market.select(skill)}
                        aria-label={t('open', { name: skill.name })}
                      />
                      <CardHeader className="pointer-events-none !mb-0 px-[var(--space-4)]">
                        <div className="flex min-h-[var(--control-height-sm)] min-w-0 items-center gap-[var(--space-2)]">
                          <CardTitle className="min-w-0 flex-1 !text-[length:var(--font-body-lv2)] !leading-[var(--lh-body-lv2)]">
                            <EllipsisText
                              tooltipPortalled
                              wrapperClassName="block"
                              className="pointer-events-auto relative z-[var(--z-local-raised)] cursor-pointer"
                              onClick={() => {
                                if (!market.installing) market.select(skill)
                              }}
                            >
                              {skill.name}
                            </EllipsisText>
                          </CardTitle>
                          <div className="pointer-events-auto relative z-[var(--z-local-raised)] shrink-0">
                            {marketInstall(skill, true)}
                          </div>
                        </div>
                      </CardHeader>
                      <CardContent className="pointer-events-none min-h-0 flex-1 px-[var(--space-4)]">
                        <CardDescription className="min-h-[calc(2*var(--lh-body-lv1))] !font-[var(--fw-regular)] !text-[var(--text-tertiary)]">
                          <EllipsisText
                            multiline
                            tooltipPortalled
                            wrapperClassName="block"
                            className="pointer-events-auto relative z-[var(--z-local-raised)] line-clamp-2 cursor-pointer"
                            onClick={() => {
                              if (!market.installing) market.select(skill)
                            }}
                          >
                            {skill.description || t('description')}
                          </EllipsisText>
                        </CardDescription>
                      </CardContent>
                      {skill.attribution?.repository_url && (
                        <CardFooter className="pointer-events-none !mt-0 mx-[var(--space-4)] !flex-nowrap !justify-start gap-[var(--space-1)]">
                          <span className="min-w-0 flex-1 truncate">
                            <SkillAttribution skill={skill} />
                          </span>
                        </CardFooter>
                      )}
                    </Card>
                  ))}
                </div>
                {market.catalogue?.nextCursor && (
                  <div
                    ref={paginationRef}
                    className="flex min-h-[var(--space-6)] items-center justify-center pt-[var(--space-3)] pb-[var(--space-2)]"
                    data-testid="marketplace-pagination"
                  >
                    {market.loading && <Spinner size="sm" />}
                  </div>
                )}
              </>
            )
          ) : loading && skills.length === 0 ? (
            <SkillLoading />
          ) : loadError && skills.length === 0 ? (
            <div className="flex flex-1 items-center justify-center">
              <EmptyState
                data-testid="skills-load-error"
                title={<SkillNotice notice={loadError} />}
                action={
                  <Button
                    variant="outline"
                    disabled={loading}
                    onClick={() => void load()}
                    data-testid="skills-load-retry"
                  >
                    {t('retry')}
                  </Button>
                }
              />
            </div>
          ) : (
            <>
              {loaded && !loadError && visible.length === 0 && (
                <div
                  className={
                    illustratedEmpty
                      ? ''
                      : keyword || selectedLabel
                        ? 'flex flex-1'
                        : 'flex flex-1 items-center justify-center'
                  }
                >
                  <EmptyState
                    data-testid="skills-empty"
                    variant={illustratedEmpty ? 'compact' : 'default'}
                    className={
                      illustratedEmpty
                        ? 'min-h-[var(--skills-empty-height)] w-full rounded-[var(--radius-6)] bg-[var(--surface-hover)] [&>[aria-hidden]]:bg-[var(--surface-active)]'
                        : keyword || selectedLabel
                          ? SEARCH_EMPTY_CLASS
                          : undefined
                    }
                    image={keyword || selectedLabel ? { src: emptyImage, alt: '' } : undefined}
                    icon={illustratedEmpty ? <Hammer strokeWidth={1.45} /> : undefined}
                    title={
                      keyword || selectedLabel ? (
                        t('noMatch')
                      ) : illustratedEmpty ? (
                        <span className="text-[var(--text-primary)]">{t('userEmpty')}</span>
                      ) : (
                        t(tab === TAB_MARKETPLACE ? 'marketplaceEmpty' : 'empty')
                      )
                    }
                    action={
                      tab === TAB_USER && !keyword && !selectedLabel ? (
                        <AddSkillButton
                          compact
                          onUpload={() => setAdding(true)}
                          onCreate={createSkill}
                        />
                      ) : undefined
                    }
                  />
                </div>
              )}
              {SKILL_GROUPS.filter(
                (group) =>
                  (tab === group.id || (tab === TAB_HUB && group.id === TAB_USER)) &&
                  visible.some((skill) => skill.group === group.id)
              ).map((group) => (
                <section key={group.id} className="mt-[var(--space-6)] first:mt-0">
                  <div className={GRID_CLASS}>
                    {visible
                      .filter((skill) => skill.group === group.id)
                      .map((skill) => {
                        const control = skillActivationControl(skill)
                        const loginRequired = !authenticated && skill.requires_login
                        const description = skillDescription(skill, language) || t('description')
                        return (
                          <Card
                            key={skill.name}
                            padding="none"
                            className={CARD_CLASS}
                            data-testid={`skill-card-${skill.name}`}
                            data-skill-group={skill.group}
                            data-skill-enabled={skill.enabled}
                            data-toggleable={skill.toggleable}
                          >
                            <Button
                              unstyled
                              className="absolute inset-0 cursor-pointer rounded-[var(--radius-6)] border-0 bg-transparent p-0 focus-visible:shadow-[var(--focus-brand)]"
                              disabled={busy}
                              onClick={() => void view(skill)}
                              aria-label={t('open', { name: skillName(skill, language) })}
                              data-testid={`skill-view-${skill.name}`}
                            />
                            <CardHeader className="pointer-events-none !mb-0 px-[var(--space-4)]">
                              <div className="flex min-h-[var(--control-height-sm)] min-w-0 items-center gap-[var(--space-2)]">
                                <div className="flex min-w-0 flex-1 items-center gap-[var(--space-2)]">
                                  <CardTitle className="min-w-0 !text-[length:var(--font-body-lv2)] !leading-[var(--lh-body-lv2)]">
                                    <EllipsisText
                                      tooltipPortalled
                                      wrapperClassName="block"
                                      className="pointer-events-auto relative z-[var(--z-local-raised)] cursor-pointer"
                                      onClick={() => {
                                        if (!busy) void view(skill)
                                      }}
                                    >
                                      {skillName(skill, language)}
                                    </EllipsisText>
                                  </CardTitle>
                                  {skill.updateStatus === 'available' &&
                                    skill.group === TAB_USER && (
                                      <Tag
                                        size="small"
                                        tone="success"
                                        className="shrink-0 font-[var(--fw-regular)]"
                                        data-testid={`skill-update-status-${skill.name}`}
                                      >
                                        {t('updates.available')}
                                      </Tag>
                                    )}
                                </div>
                                <div className="pointer-events-auto relative z-[var(--z-local-raised)] flex shrink-0 items-center">
                                  <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                      <IconButton
                                        size="xs"
                                        variant="ghost"
                                        label={t('more', { name: skillName(skill, language) })}
                                        icon={<Ellipsis className="size-[var(--icon-6)]" />}
                                        disabled={busy || Boolean(updates.updating)}
                                        className="hover:!bg-[var(--bg-gray-active)]"
                                        data-testid={`skill-more-${skill.name}`}
                                      />
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end">
                                      {skill.group === TAB_USER &&
                                        skill.updateStatus === 'available' && (
                                          <DropdownMenuItem
                                            disabled={
                                              Boolean(updates.updating) || busy || toggling.size > 0
                                            }
                                            onSelect={() => void updates.update([skill])}
                                            data-testid={`skill-update-${skill.name}`}
                                          >
                                            <RotateCw />
                                            {t('updates.single')}
                                          </DropdownMenuItem>
                                        )}
                                      <DropdownMenuItem
                                        disabled={busy || Boolean(updates.updating)}
                                        onSelect={() =>
                                          loginRequired
                                            ? setLoginSkill(skill.name)
                                            : openSkillUse(skill)
                                        }
                                        data-testid={`skill-use-${skill.name}`}
                                      >
                                        <MessageCircle />
                                        {t('use')}
                                      </DropdownMenuItem>
                                      {skill.group === TAB_USER && skill.removable && (
                                        <DropdownMenuItem
                                          destructive
                                          onSelect={() => setRemoving(skill)}
                                          data-testid={`skill-remove-${skill.name}`}
                                        >
                                          <Trash2 className="size-[var(--icon-6)]" />
                                          {t('delete')}
                                        </DropdownMenuItem>
                                      )}
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                </div>
                                <div className="pointer-events-auto relative z-[var(--z-local-raised)] flex shrink-0 items-center gap-[var(--space-2)]">
                                  {loginRequired ? (
                                    <Button
                                      variant="outline"
                                      size="xs"
                                      className="shrink-0 !border-[var(--brand-light-border)] !bg-[var(--brand-light-bg-default)] !text-[var(--brand-text-primary)] hover:!border-[var(--brand-bg-default)]"
                                      icon={<LockKeyhole className="size-[var(--icon-6)]" />}
                                      onClick={() => setLoginSkill(skill.name)}
                                      data-testid={`skill-login-${skill.name}`}
                                    >
                                      {t('loginAvailable')}
                                    </Button>
                                  ) : null}
                                  <Tooltip content={t('alwaysOnHint')} disabled={!control.disabled}>
                                    <span
                                      className="inline-flex"
                                      tabIndex={control.disabled ? 0 : undefined}
                                    >
                                      <Switch
                                        checked={control.checked}
                                        disabled={
                                          control.disabled ||
                                          toggling.has(skill.name) ||
                                          Boolean(updates.updating)
                                        }
                                        label={
                                          control.disabled
                                            ? t('alwaysOn', { name: skillName(skill, language) })
                                            : skill.enabled
                                              ? t('disable', { name: skillName(skill, language) })
                                              : t('enable', { name: skillName(skill, language) })
                                        }
                                        onCheckedChange={() => void toggle(skill)}
                                        data-testid={`skill-toggle-${skill.name}`}
                                      />
                                    </span>
                                  </Tooltip>
                                </div>
                              </div>
                            </CardHeader>
                            <CardContent className="pointer-events-none min-h-0 flex-1 px-[var(--space-4)]">
                              <CardDescription className="min-h-[calc(2*var(--lh-body-lv1))] !font-[var(--fw-regular)] !text-[var(--text-tertiary)]">
                                <EllipsisText
                                  multiline
                                  tooltipPortalled
                                  wrapperClassName="block"
                                  className="pointer-events-auto relative z-[var(--z-local-raised)] line-clamp-2 cursor-pointer"
                                  onClick={() => {
                                    if (!busy) void view(skill)
                                  }}
                                >
                                  {description}
                                </EllipsisText>
                              </CardDescription>
                            </CardContent>
                          </Card>
                        )
                      })}
                  </div>
                </section>
              ))}
            </>
          )}
        </div>
      </ScrollArea>
      <LoginPrompt
        open={loginSkill !== null}
        onOpenChange={(open) => {
          if (!open) setLoginSkill(null)
        }}
        skill={loginSkill ?? undefined}
      />
      <Dialog
        open={Boolean(activeDetail)}
        onOpenChange={(open) => {
          if (!open && !market.installing && !updates.updating) closeDetail()
        }}
      >
        <DialogPortal>
          <DialogContent
            className={`${DETAIL_DIALOG_CLASS} ${detailContentClassName}`}
            closeButtonClassName="!top-[var(--space-3)] !right-[var(--space-2)] !p-0"
            overlayClassName="!z-[var(--z-modal-nested-overlay)]"
            overlayProps={{
              onClick: () => {
                if (!market.installing && !updates.updating) closeDetail()
              },
            }}
            data-testid="skill-detail"
          >
            {activeDetail && (
              <>
                <DialogHeader className="shrink-0 !gap-[var(--space-1)] !text-left">
                  <div className="flex min-w-0 items-center justify-between gap-[var(--space-4)] pr-[calc(var(--control-height-md)+var(--space-1)+var(--space-2)-var(--space-5))]">
                    <DialogTitle className="flex min-h-[var(--control-height-md)] min-w-0 items-center !text-[length:var(--font-subhead)] !leading-[var(--lh-subhead)] [overflow-wrap:anywhere]">
                      {detailTitle}
                    </DialogTitle>
                    {detailSkill && (
                      <div
                        className="flex shrink-0 items-center gap-[var(--space-2)]"
                        data-testid="skill-detail-preference"
                      >
                        <span className="text-[length:var(--font-body-lv2)] font-[var(--fw-regular)] leading-[var(--lh-body-lv2)] text-[var(--text-secondary)]">
                          {t('taskPreference')}
                        </span>
                        <Switch
                          checked={detailEnabled}
                          disabled={
                            Boolean(market.installing) ||
                            Boolean(updates.updating) ||
                            (detailSkill !== null &&
                              (skillActivationControl(detailSkill).disabled ||
                                toggling.has(detailSkill.name)))
                          }
                          label={
                            detailEnabled
                              ? t('disable', { name: skillName(activeDetail, language) })
                              : t('enable', { name: skillName(activeDetail, language) })
                          }
                          onCheckedChange={() => void toggle(detailSkill)}
                          data-testid={`skill-detail-toggle-${detailSkill.name}`}
                        />
                      </div>
                    )}
                  </div>
                  <DialogDescription className={DETAIL_META_CLASS}>
                    <span>
                      {market.selected || detail?.skill.hub
                        ? t('marketplace.github')
                        : detail
                          ? groupLabel(detail.skill, t)
                          : ''}
                    </span>
                    <span
                      aria-hidden="true"
                      className="h-[var(--space-3)] w-[var(--border-width-1)] bg-[var(--divider-default)]"
                    />
                    {detailAuthor && (
                      <>
                        <span data-testid="skill-detail-author">@{detailAuthor}</span>
                        <span
                          aria-hidden="true"
                          className="h-[var(--space-3)] w-[var(--border-width-1)] bg-[var(--divider-default)]"
                        />
                      </>
                    )}
                    <SkillVersion version={detailVersion} />
                    {detailUpdate && (
                      <Tag
                        size="small"
                        tone="success"
                        className="font-[var(--fw-regular)]"
                        data-testid="skill-detail-update-status"
                      >
                        {t('updates.available')}
                      </Tag>
                    )}
                  </DialogDescription>
                  <p className={DETAIL_DESCRIPTION_CLASS}>
                    {market.selected
                      ? market.selected.description
                      : detail
                        ? skillDescription(detailSkill ?? detail.skill, i18n.language)
                        : ''}
                  </p>
                </DialogHeader>
                <div className={MARKDOWN_DOCUMENT_CLASS_NAME} data-testid="skill-document">
                  {market.selected ? (
                    <>
                      {market.detail?.moderation === 'blocked' && (
                        <p role="note">{t('marketplace.blocked')}</p>
                      )}
                      {market.detailFailed ? (
                        <EmptyState
                          title={t('documentFailed')}
                          action={
                            <Button variant="outline" onClick={market.retryDetail}>
                              {t('retry')}
                            </Button>
                          }
                        />
                      ) : market.detail ? (
                        <Markdown text={market.detail.document || t('marketplace.noDocument')} />
                      ) : (
                        <div
                          role="status"
                          className="flex h-full min-h-[var(--skills-empty-height)] flex-col items-center justify-center gap-[var(--space-3)] font-[var(--fw-regular)]"
                        >
                          <Spinner size="sm" role="presentation" aria-hidden="true" />
                          <span>{t('documentLoading')}</span>
                        </div>
                      )}
                    </>
                  ) : (
                    detail && <Markdown text={skillDocumentBody(detail.document)} />
                  )}
                </div>
                <DialogFooter>
                  <Button
                    variant="ghost"
                    disabled={Boolean(market.installing) || Boolean(updates.updating)}
                    onClick={closeDetail}
                  >
                    {ui('cancel')}
                  </Button>
                  {detailUpdate && (
                    <Button
                      variant="secondary"
                      loading={updates.updating === detailUpdate.name}
                      disabled={Boolean(updates.updating) || busy || toggling.size > 0}
                      onClick={() =>
                        void updates.update([detailUpdate]).then(() => view(detailUpdate))
                      }
                      data-testid="skill-detail-update"
                    >
                      {t('updates.action')}
                    </Button>
                  )}
                  {market.selected ? (
                    marketInstall(market.detail || market.selected)
                  ) : (
                    <Button
                      variant="primary"
                      disabled={!detailSkill || busy || Boolean(updates.updating)}
                      onClick={() => {
                        if (!detailSkill) return
                        openSkillUse(detailSkill)
                      }}
                    >
                      {t('use')}
                    </Button>
                  )}
                </DialogFooter>
              </>
            )}
          </DialogContent>
        </DialogPortal>
      </Dialog>
      <Dialog
        open={using !== null}
        onOpenChange={(open) => {
          if (!open) setUsing(null)
        }}
      >
        <DialogPortal>
          <DialogContent headerLayout="aligned" className={DIALOG_CLASS}>
            <DialogHeader>
              <DialogTitle>
                {using === 'create'
                  ? t('createWithScholarSeed')
                  : t('try.title', { name: using ? skillName(using, language) : '' })}
              </DialogTitle>
            </DialogHeader>
            <div className="flex flex-col gap-[var(--space-4)]">
              <div className="flex flex-col gap-[var(--space-2)]">
                <Label className="!font-[var(--fw-regular)]" htmlFor="skill-use-project">
                  {t('try.project')}
                </Label>
                <Select value={useProject} onValueChange={setUseProject}>
                  <SelectTrigger id="skill-use-project">
                    <SelectValue placeholder={t('try.selectProject')} />
                  </SelectTrigger>
                  <SelectContent>
                    {state.projects.map((project) => (
                      <SelectItem key={project.id} value={project.id}>
                        {project.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-[var(--space-2)]">
                <Label
                  className="!font-[var(--fw-regular)]"
                  htmlFor="skill-use-description"
                  required
                >
                  {t('try.description')}
                </Label>
                <Textarea
                  id="skill-use-description"
                  required
                  rows={5}
                  placeholder={t('try.placeholder')}
                  value={useDescription}
                  onChange={(event) => setUseDescription(event.target.value)}
                />
              </div>
              {!state.projects.length && (
                <DialogDescription>{t('try.noProjects')}</DialogDescription>
              )}
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setUsing(null)}>
                {ui('cancel')}
              </Button>
              <Button
                variant="primary"
                disabled={
                  !useDescription.trim() ||
                  !state.projects.some((project) => project.id === useProject)
                }
                onClick={() => {
                  if (!using || !state.projects.some((project) => project.id === useProject)) return
                  const name = using === 'create' ? PLUGIN_CREATOR_SKILL : using.name
                  const candidates =
                    using === 'create'
                      ? skills.filter((skill) => skill.group === TAB_SYSTEM)
                      : skills
                  const result = resolveTaskStarterSkill(candidates, name, language)
                  if (!result.reference) {
                    toast({
                      tone: 'error',
                      title: (
                        <SkillUseFailure
                          failure={result.failure}
                          name={using === 'create' ? t('createWithScholarSeed') : skillName(using)}
                        />
                      ),
                      dedupeKey: `skill-use:${name}:${result.failure}`,
                    })
                    return
                  }
                  act.startDraft({
                    submit: true,
                    projectId: useProject,
                    composerText: useDescription,
                    composerRefs: [result.reference],
                  })
                  setUsing(null)
                }}
              >
                {t('try.start')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </DialogPortal>
      </Dialog>
      <AlertDialog
        open={enablingUse !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setEnablingUse(null)
        }}
      >
        <AlertDialogPortal>
          <AlertDialogContent>
            <AlertDialogTitle>{t('enableUse.title')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('enableUse.description', {
                name: enablingUse ? skillName(enablingUse, language) : '',
              })}
            </AlertDialogDescription>
            <AlertDialogFooter>
              <Button variant="ghost" disabled={busy} onClick={() => setEnablingUse(null)}>
                {ui('cancel')}
              </Button>
              <Button
                disabled={busy}
                onClick={async () => {
                  if (!enablingUse || busy) return
                  setBusy(true)
                  try {
                    if (!(await setSkillActive(enablingUse.name, true))) {
                      toast({ tone: 'error', title: t('toggleFailed') })
                      return
                    }
                    await load()
                    const selected = enablingUse
                    setEnablingUse(null)
                    openSkillUse({ ...selected, enabled: true })
                  } catch {
                    toast({ tone: 'error', title: t('toggleFailed') })
                  } finally {
                    setBusy(false)
                  }
                }}
              >
                {t('enableUse.confirm')}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogPortal>
      </AlertDialog>
      {adding && (
        <SkillAdd
          onClose={() => setAdding(false)}
          onDone={async (message) => {
            setAdding(false)
            setNotice(null)
            toast({
              tone: 'success',
              title:
                message.key === 'plugin.uiUpdated'
                  ? t('plugin.uiUpdated')
                  : t(message.key, { name: message.name }),
            })
            await load()
          }}
        />
      )}
      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setRemoving(null)
        }}
      >
        <AlertDialogPortal>
          <AlertDialogContent
            className="!z-[var(--z-modal-nested)]"
            overlayClassName="!z-[var(--z-modal-nested-overlay)]"
            data-testid="skill-remove-confirm"
            showCloseButton={!busy}
          >
            <AlertDialogTitle>{t('deleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('deleteDescription', { name: removing ? skillName(removing, language) : '' })}
            </AlertDialogDescription>
            <AlertDialogFooter>
              <Button variant="outline" disabled={busy} onClick={() => setRemoving(null)}>
                {ui('cancel')}
              </Button>
              <Button
                variant="danger"
                disabled={busy}
                onClick={() => void remove()}
                data-testid="skill-remove-ok"
              >
                {busy ? t('deleting') : t('confirmDelete')}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialogPortal>
      </AlertDialog>
    </section>
  )
}

const INSTALLATION_STATUS_KEYS = {
  pending: 'installation.states.pending',
  upgrade_available: 'installation.states.upgrade_available',
  blocked: 'installation.states.blocked',
  skipped: 'installation.states.skipped',
  failed: 'installation.states.failed',
  installed: 'installation.states.installed',
  unknown: 'installation.states.unknown',
  installing: 'installation.states.installing',
} as const

interface InstallationState {
  status: keyof typeof INSTALLATION_STATUS_KEYS
  receipt?: PluginInstallationReceipt
  installed_version?: string
  target_version?: string
  error?: string
}

const INSTALLATION_CONFLICT_KEYS = {
  plugin_version_conflict: 'installation.conflicts.sameVersion',
  plugin_downgrade: 'installation.conflicts.downgrade',
  plugin_version_uncomparable: 'installation.conflicts.uncomparable',
  plugin_delivery_closed: 'installation.conflicts.closed',
} as const

export function PluginInstallationCard({
  report,
  status,
  done,
  busy,
  working,
  error,
  installedVersion,
  targetVersion,
  installed,
  onAction,
  onAnswer,
}: {
  report: PluginReport
  status: InstallationState['status']
  done: boolean
  busy: boolean
  working: boolean
  error?: string
  installedVersion?: string
  targetVersion?: string
  installed?: PluginInstallationReceipt
  onAction: (action: 'install' | 'skip' | 'directory') => void
  onAnswer?: () => void
}): React.JSX.Element {
  const { t } = useTranslation('skills')
  const version =
    installedVersion && targetVersion
      ? t('installation.versions', { installed: installedVersion, target: targetVersion })
      : report.descriptor?.version
  const identity = [report.descriptor?.id, version].filter(Boolean).join(' · ')
  const canReturnResult = Boolean(!done && installed && onAnswer)
  const upgrade = status === 'upgrade_available'
  const canReview =
    status !== 'blocked' &&
    status !== 'installing' &&
    !(upgrade && done) &&
    !(status === 'skipped' && installedVersion)
  const conflict =
    status === 'blocked' && error && Object.hasOwn(INSTALLATION_CONFLICT_KEYS, error)
      ? INSTALLATION_CONFLICT_KEYS[error as keyof typeof INSTALLATION_CONFLICT_KEYS]
      : undefined
  return (
    <div data-testid="plugin-installation-card" className="min-w-0">
      <ConfirmationCard
        compact
        wrapDescription
        title={t('installation.title')}
        icon={
          <Package
            aria-hidden="true"
            className="size-[var(--icon-8)] text-[var(--text-tertiary)]"
          />
        }
        description={
          <>
            {identity && `${identity} · `}
            <span role="status">{t(INSTALLATION_STATUS_KEYS[status])}</span>
          </>
        }
        descriptionAction={
          <Button
            unstyled
            disabled={busy || working}
            onClick={() => onAction('directory')}
            className="inline-flex min-w-0 max-w-full items-center gap-[var(--space-1)] text-start text-[var(--text-primary)] hover:underline focus-visible:shadow-[var(--focus-brand)] disabled:text-[var(--text-tertiary)]"
          >
            {t(installed ? 'installation.installedDirectory' : 'installation.generatedDirectory')}
            <ChevronRight
              aria-hidden="true"
              className="size-[var(--icon-7)] text-[var(--text-tertiary)]"
            />
          </Button>
        }
        disabled={busy || (!installed && working)}
        allowDisabled={!installed && !report.valid}
        allowVisible={(!installed && canReview) || canReturnResult}
        allowLabel={t(
          installed
            ? 'installation.returnResult'
            : status === 'failed'
              ? 'installation.retry'
              : status === 'unknown'
                ? 'installation.reconcile'
                : upgrade
                  ? 'installation.upgrade'
                  : 'installation.install'
        )}
        denyLabel={t(upgrade ? 'installation.deferUpgrade' : 'installation.defer')}
        onAllow={installed && onAnswer ? onAnswer : () => onAction('install')}
        onDeny={
          !done && !installed && status !== 'skipped' && error !== 'plugin_delivery_closed'
            ? () => onAction('skip')
            : undefined
        }
      >
        {error && (
          <p
            role="alert"
            className="m-0 [overflow-wrap:anywhere] text-[length:var(--font-body-lv1)]"
          >
            {conflict ? t(conflict) : error}
          </p>
        )}
      </ConfirmationCard>
    </div>
  )
}

export function PluginInstallation({
  report,
  done,
  busy,
  session,
  request,
  onAnswer,
  onHandled,
}: {
  report: PluginReport
  done: boolean
  busy: boolean
  session: string | null
  request: string
  answer?: string
  onAnswer?: (receipt: PluginInstallationReceipt | null) => Promise<void>
  onHandled?: () => void
}): React.JSX.Element | null {
  const [reviewing, setReviewing] = React.useState<{
    report: PluginReport
    preview?: SkillUploadPreview
  } | null>(null)
  const [working, setWorking] = React.useState(false)
  const [error, setError] = React.useState('')
  const [state, setState] = React.useState<InstallationState>({ status: 'unknown' })
  const delivery = React.useCallback(
    async (action: 'status' | 'check' | 'skip' | 'directory') => {
      if (!session) throw new Error('plugin_delivery_session_unavailable')
      const response = await window.scholarseed.deviceSkills({
        operation: 'plugin-delivery',
        session,
        request,
        action,
      })
      if (response.status >= 400) throw new Error(response.body)
      return JSON.parse(response.body) as typeof state & {
        report?: PluginReport
        preview?: SkillUploadPreview
      }
    },
    [session, request]
  )
  React.useEffect(() => {
    let active = true
    void delivery('status')
      .then((result) => {
        if (active) setState(result)
      })
      .catch((reason) => {
        if (active) {
          setState({ status: 'unknown' })
          setError(String(reason))
        }
      })
    return () => {
      active = false
    }
  }, [delivery])
  React.useEffect(() => {
    if (
      !reviewing &&
      (state.status === 'installed' ||
        state.status === 'skipped' ||
        state.error === 'plugin_delivery_closed' ||
        state.error === 'plugin_delivery_superseded')
    )
      onHandled?.()
  }, [onHandled, reviewing, state.status, state.error])
  const act = async (action: 'install' | 'skip' | 'directory'): Promise<void> => {
    if (working || busy) return
    setWorking(true)
    setError('')
    try {
      const result = await delivery(
        action === 'skip' ? 'skip' : action === 'directory' ? 'directory' : 'check'
      )
      setState(result)
      if (action === 'skip') {
        if (!done && (result.status === 'skipped' || result.status === 'installed'))
          await onAnswer?.(result.receipt ?? null)
        return
      }
      if (action === 'directory') return
      if (
        action === 'install' &&
        (result.status === 'pending' ||
          result.status === 'failed' ||
          result.status === 'skipped' ||
          (result.status === 'upgrade_available' && !done)) &&
        result.report
      )
        setReviewing({ report: result.report, preview: result.preview })
    } catch (reason) {
      setError(String(reason))
    } finally {
      setWorking(false)
    }
  }
  if (state.error === 'plugin_delivery_superseded') return null
  const installed = state.status === 'installed' ? state.receipt : undefined
  return (
    <>
      <PluginInstallationCard
        report={report}
        status={state.status}
        done={done}
        busy={busy}
        working={working}
        error={state.status === 'blocked' ? state.error : error || state.error}
        installedVersion={state.installed_version}
        targetVersion={state.target_version}
        installed={installed}
        onAction={(action) => void act(action)}
        onAnswer={installed && onAnswer ? () => void onAnswer(installed) : undefined}
      />
      {reviewing && !(done && reviewing.report.update) && (
        <SkillAdd
          initialReport={reviewing.report}
          initialPreview={reviewing.preview}
          onClose={() => {
            setReviewing(null)
            void delivery('status')
              .then(setState)
              .catch((reason) => setError(String(reason)))
          }}
          onDone={async () => undefined}
          onFailure={async (failure) => {
            setReviewing(null)
            setError(failure)
            try {
              const result = await delivery('status')
              setState(
                result.status === 'pending' || result.status === 'skipped'
                  ? { ...result, status: 'failed' }
                  : result
              )
            } catch (reason) {
              setState({ status: 'unknown' })
              setError(`${failure}; ${String(reason)}`)
            }
          }}
          onInstalled={async (result) => {
            setState({ status: 'installed', receipt: result })
            setReviewing(null)
            if (!done) await onAnswer?.(result)
          }}
        />
      )}
    </>
  )
}

export function SkillAdd({
  onClose,
  onDone,
  initialReport,
  initialPreview,
  onInstalled,
  onFailure,
}: {
  onClose: () => void
  onDone: (message: SkillInstallNotice) => Promise<void>
  initialReport?: PluginReport
  initialPreview?: SkillUploadPreview
  onInstalled?: (receipt: PluginInstallationReceipt) => Promise<void>
  onFailure?: (failure: string) => Promise<void>
}): React.JSX.Element {
  const { t } = useTranslation('skills')
  const { t: ui } = useTranslation('ui')
  const { state } = useApp()
  const { toast } = useToast()
  const inputRef = React.useRef<HTMLInputElement>(null)
  const directoryRef = React.useRef<HTMLInputElement>(null)
  const [file, setFile] = React.useState<File | null>(null)
  const [over, setOver] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [report, setReport] = React.useState<PluginReport | null>(initialReport ?? null)
  const [slotConflict, setSlotConflict] = React.useState(false)
  const [uploadPreview, setUploadPreview] = React.useState<SkillUploadPreview | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const preview = initialReport ? initialPreview : uploadPreview
  const upgradeVersions =
    initialReport?.update && initialReport.descriptor && initialReport.installed_version
      ? t('installation.versions', {
          installed: initialReport.installed_version,
          target: initialReport.descriptor.version,
        })
      : undefined
  const review =
    preview && (!preview.plugin || (report?.valid && report.candidate && report.kind !== 'ui'))
      ? preview
      : null
  const pick = async (source: readonly File[] | DataTransfer, directory = false): Promise<void> => {
    if ((Array.isArray(source) && !source.length) || busy) return
    setReport(null)
    setSlotConflict(false)
    setUploadPreview(null)
    setError(null)
    setFile(null)
    setBusy(true)
    try {
      const selection = 'items' in source ? await droppedSkillFiles(source) : source
      directory ||= selection.some((item) => Boolean(item.webkitRelativePath))
      const incoming = directory ? await packageSkillDirectory(selection) : selection[0]
      if (
        !incoming ||
        (selection.length !== 1 && !directory) ||
        !/^(SKILL\.md|.+\.zip)$/i.test(incoming.name)
      ) {
        setError(t('upload.rejected'))
        return
      }
      setFile(incoming)
      setUploadPreview(await previewSkillFile(incoming))
    } catch (failure) {
      setError(
        failure instanceof Error && failure.message !== 'invalid_directory'
          ? failure.message
          : t(directory ? 'upload.directoryFailed' : 'upload.failed')
      )
    } finally {
      setBusy(false)
    }
  }
  const install = async (): Promise<void> => {
    if (!file || !uploadPreview || uploadPreview.plugin || busy) return
    setBusy(true)
    try {
      const result = await uploadSkillFile(file)
      if (!result.ok) {
        setError(
          result.code === SKILL_ERROR_DUPLICATE
            ? t('upload.conflictHint')
            : result.error || t('upload.failed')
        )
        toast({
          tone: 'error',
          title: (
            <SkillNotice
              notice={skillMutationMessage(result.code, result.error, 'upload.failed')}
            />
          ),
          description:
            result.code === SKILL_ERROR_DUPLICATE
              ? t('upload.conflictHint')
              : t('upload.retryHint'),
        })
        return
      }
      await onDone({ namespace: 'skills', key: 'installed', name: result.name || file.name })
    } catch (error) {
      toast({
        tone: 'error',
        title: t('upload.failed'),
        description: error instanceof Error ? error.message : t('upload.retryHint'),
      })
    } finally {
      setBusy(false)
    }
  }
  const pluginOperation = async (operation: 'check' | 'confirm', enable = true): Promise<void> => {
    if (busy || (operation === 'check' ? !file : !report?.candidate)) return
    setBusy(true)
    try {
      const request =
        operation === 'check'
          ? {
              operation: 'plugin-check' as const,
              filename: file!.name,
              bytes: new Uint8Array(await file!.arrayBuffer()),
            }
          : {
              operation: 'plugin-confirm' as const,
              candidate: report!.candidate!,
              sha256: report!.sha256,
              confirmed: true as const,
              grants: report!.kind === 'ui' ? [] : report!.descriptor!.capabilities,
              enable,
              update: report!.update ?? false,
            }
      const response = await window.scholarseed.deviceSkills(request)
      if (operation === 'confirm') setSlotConflict(response.status === 409 && !report?.update)
      if (response.status >= 400) throw new Error(response.body)
      if (operation === 'check') setReport(JSON.parse(response.body) as PluginReport)
      if (operation === 'confirm') {
        if (report?.kind === 'ui') {
          await onDone({ namespace: 'skills', key: 'plugin.uiUpdated' })
          return
        }
        const result = JSON.parse(response.body) as {
          installed: { name: string }
          enabled: boolean
          receipt: PluginInstallationReceipt
        }
        if (enable && !result.enabled) throw new Error(t('plugin.enableFailed'))
        if (onInstalled) {
          await onInstalled(result.receipt)
          return
        }
        await onDone({
          namespace: 'skills',
          key: result.enabled ? 'installed' : 'plugin.installedDisabled',
          name: result.installed.name,
        })
      }
    } catch (error) {
      toast({
        tone: 'error',
        title: t('upload.failed'),
        description: error instanceof Error ? error.message : t('upload.retryHint'),
      })
      if (operation === 'confirm' && onFailure)
        await onFailure(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }
  const uploadPicker = (trigger: React.JSX.Element): React.JSX.Element => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="!z-[var(--z-modal-nested-flyout)]">
        <DropdownMenuItem onSelect={() => inputRef.current?.click()}>
          <Upload />
          {t('upload.select')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => directoryRef.current?.click()}>
          <Folders />
          {t('upload.selectDirectory')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogPortal>
        <DialogContent
          className={
            review
              ? DETAIL_DIALOG_CLASS
              : 'w-[var(--skills-detail-width)] max-h-[var(--skills-add-dialog-max-height)] overflow-y-auto !gap-[var(--space-3)] !px-[var(--space-5)] !pt-[var(--space-3)] !pb-[var(--space-5)] !z-[var(--z-modal-nested)]'
          }
          overlayClassName="!z-[var(--z-modal-nested-overlay)]"
          portalClassName="z-[var(--z-modal-interaction)]"
          data-testid="skill-add-modal"
          headerLayout="aligned"
          aria-busy={busy}
          hideCloseButton={busy}
        >
          {review ? (
            <>
              <DialogHeader className="shrink-0 max-h-[var(--dialog-list-max-height)] overflow-auto !text-left">
                <DialogTitle className="[overflow-wrap:anywhere]">{review.name}</DialogTitle>
                <DialogDescription className={DETAIL_META_CLASS}>
                  {upgradeVersions || (
                    <SkillVersion version={report?.descriptor?.version || review.version} />
                  )}
                </DialogDescription>
                <p className={DETAIL_DESCRIPTION_CLASS}>{review.description}</p>
              </DialogHeader>
              <div
                className={MARKDOWN_DOCUMENT_CLASS_NAME}
                role="region"
                aria-label={t('upload.document')}
                tabIndex={0}
                data-testid="skill-upload-preview"
              >
                <MarkdownContent text={skillDocumentBody(review.document)} />
              </div>
              {report?.update && (
                <p className={DETAIL_DESCRIPTION_CLASS} role="alert">
                  {t('installation.updateWarning')}
                </p>
              )}
            </>
          ) : (
            <DialogHeader className="min-h-[var(--control-height-md)] content-center">
              <DialogTitle>{t('add')}</DialogTitle>
            </DialogHeader>
          )}
          {!initialReport && !review && (
            <div
              className="grid gap-[var(--space-3)]"
              data-testid="skill-drop-zone"
              data-drag-over={over}
              onDragOver={(event) => {
                event.preventDefault()
                setOver(true)
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(event) => {
                event.preventDefault()
                setOver(false)
                void pick(event.dataTransfer)
              }}
            >
              {file ? (
                <div
                  className="flex items-center gap-[var(--space-3)] rounded-[var(--radius-4)] bg-[var(--bg-gray-default-transparent)] p-[var(--space-3)]"
                  data-testid="skill-upload-file"
                >
                  <FileFormatIcon
                    name={file.name}
                    className="!size-[var(--skills-upload-icon-size)]"
                  />
                  <span className="grid min-w-0 flex-1 gap-[var(--space-1)] break-words">
                    <span>{file.name}</span>
                    <span className="text-[length:var(--font-body-lv1)] text-[var(--text-tertiary)]">
                      {createFormatters(state.lang).bytes(file.size)}
                    </span>
                  </span>
                  {uploadPicker(
                    <Button variant="outline" disabled={busy}>
                      {t('upload.reselect')}
                    </Button>
                  )}
                </div>
              ) : (
                uploadPicker(
                  <Button
                    variant="dropzone"
                    disabled={busy}
                    aria-label={t('upload.select')}
                    data-drop-active={over}
                    className="!h-[var(--skills-upload-height)] min-h-[var(--skills-upload-height)] w-full flex-col gap-[var(--space-3)] !rounded-[var(--radius-4)] ![border-width:var(--border-width-1)] !bg-[var(--other-overlay-1)] !px-[var(--space-3)] !py-0 hover:!bg-[var(--other-overlay-2)] data-[drop-active=true]:!bg-[var(--other-overlay-2)]"
                  >
                    <span className="flex size-[var(--skills-upload-icon-size)] items-center justify-center rounded-[var(--radius-4)] bg-[var(--other-overlay-1)]">
                      <Upload className="size-[var(--icon-8)]" aria-hidden="true" />
                    </span>
                    <span className="grid gap-[var(--space-1)] text-center text-[var(--text-secondary)]">
                      <span>{over ? t('upload.drop') : t('upload.drag')}</span>
                      <span className="text-[var(--text-tertiary)]">{t('upload.formats')}</span>
                    </span>
                  </Button>
                )
              )}
              {file && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  aria-label={t('upload.remove')}
                  onClick={() => {
                    setFile(null)
                    setUploadPreview(null)
                    setReport(null)
                    setSlotConflict(false)
                    setError(null)
                    if (inputRef.current) inputRef.current.value = ''
                    if (directoryRef.current) directoryRef.current.value = ''
                  }}
                >
                  <Icon name="close" size={14} />
                </Button>
              )}
              <Input
                ref={inputRef}
                type="file"
                aria-label={t('upload.select')}
                accept={UPLOAD_ACCEPT}
                className="hidden"
                disabled={busy}
                data-testid="skill-upload-input"
                onChange={(event) => {
                  void pick(Array.from(event.target.files ?? []))
                  event.target.value = ''
                }}
              />
              <Input
                ref={directoryRef}
                type="file"
                {...{ webkitdirectory: '' }}
                aria-label={t('upload.selectDirectory')}
                className="hidden"
                disabled={busy}
                data-testid="skill-upload-directory"
                onChange={(event) => {
                  void pick(Array.from(event.target.files ?? []), true)
                  event.target.value = ''
                }}
              />
            </div>
          )}
          {report && !review && (
            <Card data-testid="plugin-report">
              <CardHeader>
                <CardTitle>
                  {report.kind === 'ui' ? t('plugin.updateUI') : t('plugin.report')}
                </CardTitle>
              </CardHeader>
              <CardContent className="max-h-[var(--dialog-list-max-height)] overflow-y-auto break-words">
                {report.kind === 'ui' && (
                  <>
                    <p>
                      {report.descriptor?.id} {report.descriptor?.version}
                    </p>
                    <p>{report.sha256}</p>
                    <p>{t('plugin.systemUI')}</p>
                  </>
                )}
                {upgradeVersions && <p>{upgradeVersions}</p>}
                {report.update && <p role="alert">{t('installation.updateWarning')}</p>}
                {report.issues.map((issue, index) => (
                  <p key={index}>
                    {issue.severity}: {issue.path} — {issue.message}
                  </p>
                ))}
              </CardContent>
            </Card>
          )}
          {error && <Alert tone="error" title={error} data-testid="skill-upload-error" />}
          <DialogFooter className="shrink-0">
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              {ui('cancel')}
            </Button>
            {report?.valid ? (
              <>
                <Button
                  disabled={busy || !report.valid || !report.candidate}
                  onClick={() => void pluginOperation('confirm')}
                >
                  {t(
                    report.kind === 'ui'
                      ? 'plugin.confirmUI'
                      : upgradeVersions
                        ? 'installation.confirmUpgrade'
                        : 'plugin.confirm'
                  )}
                </Button>
                {slotConflict && !report.update && (
                  <Button
                    variant="outline"
                    disabled={busy || !report.valid || !report.candidate}
                    onClick={() => void pluginOperation('confirm', false)}
                  >
                    {t('plugin.installDisabled')}
                  </Button>
                )}
              </>
            ) : (
              <Button
                disabled={!file || !uploadPreview || busy}
                data-testid="skill-install"
                onClick={() => void (uploadPreview?.plugin ? pluginOperation('check') : install())}
              >
                {busy ? t('upload.installing') : t('upload.install')}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </DialogPortal>
    </Dialog>
  )
}
