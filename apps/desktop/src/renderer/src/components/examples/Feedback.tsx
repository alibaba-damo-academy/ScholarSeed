import { useContext, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Copy,
  File,
  Folder,
  Highlighter,
  Image,
  Languages,
  MessageSquare,
  MoreHorizontal,
  Plus,
  Underline,
  X,
} from 'lucide-react'
import * as UI from '../ui'
import { Working } from '../business/Stream'
import portrait from '../../assets/portrait.jpg'
import { AtomicInstanceContext } from './context'
import {
  bilingualTitle,
  ExampleCategories,
  ExampleChoice,
  ExampleCompositions,
  ExampleControls,
  ExampleGrid,
} from './Example'
import { instanceCode, type SceneReference } from './Scene'
import { Specimen } from './Specimen'

const MESSAGE_KEYS = {
  scenes: {
    info: 'feedbackTemplate.scenes.info',
    warning: 'feedbackTemplate.scenes.warning',
    danger: 'feedbackTemplate.scenes.danger',
    linear: 'feedbackTemplate.scenes.linear',
    ring: 'feedbackTemplate.scenes.ring',
    indeterminate: 'feedbackTemplate.scenes.indeterminate',
    success: 'feedbackTemplate.scenes.success',
    portrait: 'feedbackTemplate.scenes.portrait',
    fallback: 'feedbackTemplate.scenes.fallback',
    full: 'feedbackTemplate.scenes.full',
    simple: 'feedbackTemplate.scenes.simple',
    minimal: 'feedbackTemplate.scenes.minimal',
    textActions: 'feedbackTemplate.scenes.text',
    icons: 'feedbackTemplate.scenes.icons',
    mixed: 'feedbackTemplate.scenes.mixed',
    basic: 'feedbackTemplate.scenes.basic',
    form: 'feedbackTemplate.scenes.form',
    detail: 'feedbackTemplate.scenes.detail',
    welcome: 'feedbackTemplate.scenes.welcome',
    feature: 'feedbackTemplate.scenes.feature',
    hover: 'feedbackTemplate.scenes.hover',
    popover: 'feedbackTemplate.scenes.popover',
    tooltip: 'feedbackTemplate.scenes.tooltip',
    horizontal: 'feedbackTemplate.scenes.horizontal',
    vertical: 'feedbackTemplate.scenes.vertical',
    icon: 'feedbackTemplate.scenes.icon',
    conversation: 'feedbackTemplate.scenes.conversation',
    skeleton: 'feedbackTemplate.scenes.skeleton',
    pdfSelection: 'feedbackTemplate.scenes.pdfSelection',
    chatSelection: 'feedbackTemplate.scenes.chatSelection',
  },
  controls: {
    withTitle: 'feedbackTemplate.controls.withTitle',
    withAction: 'feedbackTemplate.controls.withAction',
    closable: 'feedbackTemplate.controls.closable',
    withImage: 'feedbackTemplate.controls.withImage',
    withSteps: 'feedbackTemplate.controls.withSteps',
    arrow: 'feedbackTemplate.controls.arrow',
  },
  sizes: {
    sm: 'feedbackTemplate.sizes.sm',
    md: 'feedbackTemplate.sizes.md',
    lg: 'feedbackTemplate.sizes.lg',
    max: 'feedbackTemplate.sizes.max',
  },
  avatarSizes: {
    xs: 'feedbackTemplate.avatarSizes.xs',
    sm: 'feedbackTemplate.avatarSizes.sm',
    md: 'feedbackTemplate.avatarSizes.md',
    lg: 'feedbackTemplate.avatarSizes.lg',
    xl: 'feedbackTemplate.avatarSizes.xl',
  },
  avatarHints: {
    xs: 'feedbackTemplate.avatarHints.xs',
    sm: 'feedbackTemplate.avatarHints.sm',
    md: 'feedbackTemplate.avatarHints.md',
    lg: 'feedbackTemplate.avatarHints.lg',
    xl: 'feedbackTemplate.avatarHints.xl',
  },
  arrows: {
    none: 'feedbackTemplate.arrows.none',
    topLeft: 'feedbackTemplate.arrows.topLeft',
    topRight: 'feedbackTemplate.arrows.topRight',
    bottomLeft: 'feedbackTemplate.arrows.bottomLeft',
    bottomRight: 'feedbackTemplate.arrows.bottomRight',
    leftTop: 'feedbackTemplate.arrows.leftTop',
    leftBottom: 'feedbackTemplate.arrows.leftBottom',
    rightTop: 'feedbackTemplate.arrows.rightTop',
    rightBottom: 'feedbackTemplate.arrows.rightBottom',
  },
  descriptions: {
    alert: 'feedbackTemplate.descriptions.alert',
    'alert-dialog': 'feedbackTemplate.descriptions.alert-dialog',
    'progress-avatar': 'feedbackTemplate.descriptions.progress-avatar',
    avatar: 'feedbackTemplate.descriptions.avatar',
    'empty-copy': 'feedbackTemplate.descriptions.empty-copy',
    'floating-toolbar': 'feedbackTemplate.descriptions.floating-toolbar',
    dialog: 'feedbackTemplate.descriptions.dialog',
    'onboarding-dialog': 'feedbackTemplate.descriptions.onboarding-dialog',
    'hover-card': 'feedbackTemplate.descriptions.hover-card',
    popover: 'feedbackTemplate.descriptions.popover',
    tooltip: 'feedbackTemplate.descriptions.tooltip',
    loading: 'feedbackTemplate.descriptions.loading',
  },
  compositions: {
    pdfSelection: 'feedbackTemplate.compositions.pdfSelection',
    chatSelection: 'feedbackTemplate.compositions.chatSelection',
    translation: 'feedbackTemplate.compositions.translation',
    overlay: 'feedbackTemplate.compositions.overlay',
  },
  categories: {
    standard: 'feedbackTemplate.categories.standard',
    conversation: 'feedbackTemplate.categories.conversation',
    skeleton: 'feedbackTemplate.categories.skeleton',
    pdfSelection: 'feedbackTemplate.categories.pdfSelection',
    chatSelection: 'feedbackTemplate.categories.chatSelection',
  },
  elements: {
    interpret: 'elements.interpret',
    translate: 'elements.translate',
    addToChat: 'elements.addToChat',
  },
} as const

const SCENES = {
  alert: ['info', 'warning', 'danger'],
  'alert-dialog': ['info', 'warning', 'danger'],
  'progress-avatar': ['linear', 'ring', 'indeterminate', 'success'],
  avatar: ['portrait', 'fallback'],
  'empty-copy': ['full', 'simple', 'minimal'],
  'floating-toolbar': ['textActions', 'icons', 'mixed'],
  dialog: ['basic', 'form', 'detail'],
  'onboarding-dialog': ['welcome', 'feature'],
  'hover-card': ['hover'],
  popover: ['popover'],
  tooltip: ['tooltip'],
  loading: ['horizontal', 'vertical', 'icon', 'conversation', 'skeleton'],
} as const
export type FeedbackKind = keyof typeof SCENES
type FeedbackScene = (typeof SCENES)[FeedbackKind][number] | 'pdfSelection' | 'chatSelection'
export const isFeedbackKind = (id: string): id is FeedbackKind => Object.hasOwn(SCENES, id)
type Arrow =
  | 'none'
  | 'topLeft'
  | 'topRight'
  | 'bottomLeft'
  | 'bottomRight'
  | 'leftTop'
  | 'leftBottom'
  | 'rightTop'
  | 'rightBottom'
const ARROWS: readonly Arrow[] = [
  'none',
  'topLeft',
  'topRight',
  'bottomLeft',
  'bottomRight',
  'leftTop',
  'leftBottom',
  'rightTop',
  'rightBottom',
]
const PLACEMENTS = {
  none: { side: 'bottom', align: 'start' },
  topLeft: { side: 'bottom', align: 'start' },
  topRight: { side: 'bottom', align: 'end' },
  bottomLeft: { side: 'top', align: 'start' },
  bottomRight: { side: 'top', align: 'end' },
  leftTop: { side: 'right', align: 'start' },
  leftBottom: { side: 'right', align: 'end' },
  rightTop: { side: 'left', align: 'start' },
  rightBottom: { side: 'left', align: 'end' },
} as const
interface Configuration {
  withTitle?: boolean
  withAction?: boolean
  closable?: boolean
  withImage?: boolean
  withSteps?: boolean
  size?: 'sm' | 'md' | 'lg' | 'max'
  avatarSize?: UI.AvatarSize
  arrow?: Arrow
}

function DialogSample({
  scene,
  closable = true,
  size = 'md',
}: { scene: FeedbackScene } & Configuration): ReactNode {
  const { t } = useTranslation('examples')
  const [open, setOpen] = useState(true)
  const [name, setName] = useState('')
  const [saved, setSaved] = useState(false)
  const width = {
    sm: 'w-[min(var(--vds-dialog-width-sm),calc(100vw-var(--vds-dialog-viewport-inset)*2))]',
    md: 'w-[min(var(--vds-dialog-width-md),calc(100vw-var(--vds-dialog-viewport-inset)*2))]',
    lg: 'w-[min(var(--vds-dialog-width-lg),calc(100vw-var(--vds-dialog-viewport-inset)*2))]',
    max: 'w-[min(var(--vds-dialog-width-max),calc(100vw-var(--vds-dialog-viewport-inset)*2))]',
  }[size]
  return (
    <Specimen centered title={t(MESSAGE_KEYS.scenes[scene])}>
      <UI.Dialog open={open} onOpenChange={setOpen}>
        <UI.DialogTrigger asChild>
          <UI.Button>
            {t(
              scene === 'form'
                ? 'feedbackTemplate.project'
                : scene === 'detail'
                  ? 'feedbackTemplate.openDetails'
                  : 'feedbackTemplate.openDialog'
            )}
          </UI.Button>
        </UI.DialogTrigger>
        <UI.DialogContent hideCloseButton={!closable} headerLayout="aligned" className={width}>
          <UI.DialogHeader>
            <UI.DialogTitle>
              {t(
                scene === 'form'
                  ? 'feedbackTemplate.project'
                  : scene === 'detail'
                    ? 'feedbackTemplate.skill'
                    : 'menus.projectSettings'
              )}
            </UI.DialogTitle>
            <UI.DialogDescription>
              {t(scene === 'detail' ? 'feedbackTemplate.metadata' : 'menus.dialogDescription')}
            </UI.DialogDescription>
          </UI.DialogHeader>
          {scene === 'form' && (
            <div className="grid gap-[var(--vds-space-4)]">
              <UI.Input
                required
                label={t('feedbackTemplate.projectName')}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              <UI.Textarea label={t('feedbackTemplate.projectDescription')} />
            </div>
          )}
          {scene === 'detail' && (
            <UI.ScrollArea className="max-h-[var(--vds-dialog-list-max-height)]">
              <UI.Card>
                <h3>{t('feedbackTemplate.skill')}</h3>
                <p>{t('feedbackTemplate.skillDescription')}</p>
                <p>{t('feedbackTemplate.evidence')}</p>
              </UI.Card>
            </UI.ScrollArea>
          )}
          <UI.DialogFooter>
            <UI.DialogClose asChild>
              <UI.Button variant="ghost">{t('delete.cancel')}</UI.Button>
            </UI.DialogClose>
            <UI.Button
              disabled={scene === 'form' && !name.trim()}
              onClick={() => {
                setSaved(true)
                setOpen(false)
              }}
            >
              {t(
                scene === 'form'
                  ? 'empty.new'
                  : scene === 'detail'
                    ? 'feedbackTemplate.install'
                    : 'menus.confirm'
              )}
            </UI.Button>
          </UI.DialogFooter>
        </UI.DialogContent>
      </UI.Dialog>
      {saved && <p role="status">{t('feedbackTemplate.saved')}</p>}
    </Specimen>
  )
}

function OnboardingSample({
  scene,
  withImage = true,
  withSteps = false,
  closable = true,
}: { scene: FeedbackScene } & Configuration): ReactNode {
  const { t } = useTranslation('examples')
  const [open, setOpen] = useState(true)
  const [step, setStep] = useState(1)
  const welcome = scene === 'welcome'
  const total = welcome ? 3 : 4
  return (
    <Specimen centered title={t(MESSAGE_KEYS.scenes[scene])}>
      <UI.Button
        onClick={() => {
          setStep(1)
          setOpen(true)
        }}
      >
        {t('feedbackTemplate.restartGuidance')}
      </UI.Button>
      <UI.OnboardingDialog
        open={open}
        closable={closable}
        onOpenChange={setOpen}
        kind={welcome ? 'welcome' : 'feature'}
        title={t(welcome ? 'feedbackTemplate.welcomeTitle' : 'feedbackTemplate.featureTitle')}
        description={t(
          welcome ? 'feedbackTemplate.welcomeDescription' : 'feedbackTemplate.featureDescription'
        )}
        visual={
          withImage ? (
            <div className="grid min-h-[var(--vds-component-preview-height)] place-content-center justify-items-center gap-[var(--vds-space-2)] rounded-[var(--vds-radius-4)] border border-dashed border-[var(--vds-divider-default)] bg-[var(--vds-other-overlay-1)] p-[var(--vds-space-5)] text-[var(--vds-text-tertiary)]">
              <Image aria-hidden />
              <span>{t('feedbackTemplate.visual')}</span>
            </div>
          ) : undefined
        }
        step={withSteps ? { current: step, total } : undefined}
        actionLabel={t(
          withSteps && step < total
            ? 'feedbackTemplate.next'
            : welcome
              ? 'feedbackTemplate.start'
              : 'feedbackTemplate.done'
        )}
        skipLabel={withSteps || !welcome ? t('feedbackTemplate.skip') : undefined}
        onSkip={() => setOpen(false)}
        onAction={() => {
          if (withSteps && step < total) setStep((value) => value + 1)
          else setOpen(false)
        }}
      />
    </Specimen>
  )
}

function ToolbarSample({
  scene,
  composition = false,
}: {
  scene: FeedbackScene
  composition?: boolean
}): ReactNode {
  const { t } = useTranslation('examples')
  const [result, setResult] = useState('')
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const text = (key: 'interpret' | 'translate' | 'addToChat') => (
    <UI.Button size="sm" variant="ghost" onClick={() => setResult(t(MESSAGE_KEYS.elements[key]))}>
      {t(MESSAGE_KEYS.elements[key])}
    </UI.Button>
  )
  const icon = (Icon: typeof Copy, label: string) => (
    <UI.IconButton
      size="xs"
      variant="ghost"
      label={label}
      icon={<Icon />}
      onClick={() => setResult(label)}
    />
  )
  const divider = (
    <UI.Divider
      orientation="vertical"
      className="!min-h-0 !self-center h-[var(--vds-icon-8)] !mx-[var(--vds-space-1)]"
    />
  )
  return (
    <div className="grid min-w-0 justify-items-center gap-[var(--vds-space-4)]">
      {composition && (
        <p>
          {t('feedbackTemplate.selectionLead')}{' '}
          <mark className="bg-[var(--vds-notice-light-bg-active)] text-[var(--vds-text-primary)]">
            {t('feedbackTemplate.selection')}
          </mark>
        </p>
      )}
      <UI.FloatingToolbar
        label={t('elements.selectionActions')}
        moveHandle="surface"
        onMove={(delta) =>
          setOffset((current) => ({ x: current.x + delta.x, y: current.y + delta.y }))
        }
        style={{ transform: `translate(${offset.x}px, ${offset.y}px)` }}
        actions={
          <>
            {scene === 'pdfSelection' && (
              <>
                {icon(Underline, t('feedbackTemplate.underline'))}
                {icon(Highlighter, t('feedbackTemplate.highlight'))}
                {divider}
              </>
            )}
            {scene === 'icons' ? (
              <>
                {icon(Highlighter, t('feedbackTemplate.highlight'))}
                {icon(MessageSquare, t('feedbackTemplate.comment'))}
                {icon(Copy, t('interaction.copy'))}
                {divider}
                {icon(MoreHorizontal, t('toast.action'))}
              </>
            ) : scene === 'chatSelection' ? (
              <>
                {text('addToChat')}
                {icon(Plus, t('feedbackTemplate.import'))}
                {divider}
                {icon(Copy, t('interaction.copy'))}
              </>
            ) : (
              <>
                {text('interpret')}
                {scene !== 'mixed' && text('translate')}
                {divider}
                {text('addToChat')}
                {(scene === 'mixed' || scene === 'pdfSelection') && (
                  <>
                    {divider}
                    {icon(Copy, t('interaction.copy'))}
                    {icon(MoreHorizontal, t('toast.action'))}
                  </>
                )}
              </>
            )}
          </>
        }
      />
      {result && <span role="status">{result}</span>}
    </div>
  )
}

function PopoverSample({
  closable = true,
  arrow = 'none',
  translation = false,
}: Configuration & { translation?: boolean }): ReactNode {
  const { t } = useTranslation('examples')
  const [open, setOpen] = useState(true)
  const [enabled, setEnabled] = useState(true)
  const [automatic, setAutomatic] = useState(true)
  return (
    <Specimen
      title={t('feedbackTemplate.scenes.popover')}
      size={translation ? 'expanded' : 'compact'}
    >
      <div
        className={`grid h-screen justify-items-center ${!open ? 'place-items-center' : PLACEMENTS[arrow].side === 'top' ? 'content-end pb-[var(--vds-space-2)]' : PLACEMENTS[arrow].side === 'left' || PLACEMENTS[arrow].side === 'right' ? 'content-center' : 'content-start pt-[var(--vds-space-2)]'}`}
      >
        <UI.Popover open={open} onOpenChange={setOpen}>
          <UI.PopoverTrigger asChild>
            <UI.Button variant="secondary" icon={translation ? <Languages /> : undefined}>
              {t(translation ? 'feedbackTemplate.openTranslation' : 'feedbackTemplate.openPopover')}
            </UI.Button>
          </UI.PopoverTrigger>
          <UI.PopoverContent
            {...PLACEMENTS[arrow]}
            arrow={arrow !== 'none'}
            className="w-[var(--vds-dialog-width-sm)] max-w-[calc(100vw-var(--vds-space-4))] !px-[var(--vds-space-4)] !py-[var(--vds-space-3)] font-[var(--vds-fw-regular)]"
          >
            <div className="grid gap-[var(--vds-space-3)]">
              <div className="flex items-center justify-between gap-[var(--vds-space-3)]">
                <span>
                  {t(
                    translation ? 'feedbackTemplate.translation' : 'feedbackTemplate.scenes.popover'
                  )}
                </span>
                {closable && (
                  <UI.IconButton
                    size="xs"
                    variant="ghost"
                    icon={<X />}
                    label={t('sheet.close')}
                    onClick={() => setOpen(false)}
                  />
                )}
              </div>
              {translation ? (
                <>
                  <UI.Divider className="!m-0" />
                  <div className="flex items-center gap-[var(--vds-space-4)]">
                    <UI.Label htmlFor="feedback-translation">
                      {t('feedbackTemplate.fullTranslation')}
                    </UI.Label>
                    <UI.Switch
                      id="feedback-translation"
                      checked={enabled}
                      onCheckedChange={setEnabled}
                    />
                  </div>
                  <div className="flex items-center gap-[var(--vds-space-4)]">
                    <UI.Label htmlFor="feedback-automatic">
                      {t('feedbackTemplate.automatic')}
                    </UI.Label>
                    <UI.Switch
                      id="feedback-automatic"
                      disabled={!enabled}
                      checked={automatic}
                      onCheckedChange={setAutomatic}
                    />
                  </div>
                  <div className="flex items-center gap-[var(--vds-space-2)]">
                    <UI.Label>{t('feedbackTemplate.language')}</UI.Label>
                    <UI.Select disabled={!enabled} defaultValue="zh">
                      <UI.SelectTrigger aria-label={t('feedbackTemplate.language')}>
                        <UI.SelectValue />
                      </UI.SelectTrigger>
                      <UI.SelectContent>
                        <UI.SelectItem value="zh">{t('feedbackTemplate.chinese')}</UI.SelectItem>
                        <UI.SelectItem value="en">{t('feedbackTemplate.english')}</UI.SelectItem>
                      </UI.SelectContent>
                    </UI.Select>
                  </div>
                </>
              ) : (
                <p className="m-0 text-[var(--vds-text-secondary)]">{t('sheet.content')}</p>
              )}
            </div>
          </UI.PopoverContent>
        </UI.Popover>
      </div>
    </Specimen>
  )
}

export function FeedbackSample({
  kind,
  scene = SCENES[kind][0],
  withTitle = true,
  withAction = false,
  avatarSize = 'md',
  ...config
}: { kind: FeedbackKind; scene?: FeedbackScene } & Configuration): ReactNode {
  const { t } = useTranslation('examples')
  const [visible, setVisible] = useState(true)
  const [acted, setActed] = useState(false)
  if (kind === 'dialog') return <DialogSample scene={scene} {...config} />
  if (kind === 'onboarding-dialog') return <OnboardingSample scene={scene} {...config} />
  if (kind === 'floating-toolbar') return <ToolbarSample scene={scene} />
  if (kind === 'popover') return <PopoverSample {...config} />
  if (kind === 'alert')
    return visible ? (
      <UI.Alert
        tone={scene === 'danger' ? 'error' : scene === 'warning' ? 'warning' : 'info'}
        title={withTitle ? t(MESSAGE_KEYS.scenes[scene]) : undefined}
        description={t(acted ? 'alert.actionCompleted' : 'alert.description')}
        action={
          withAction ? (
            <UI.Button variant="outline" size="sm" onClick={() => setActed(true)}>
              {t('alert.exampleAction')}
            </UI.Button>
          ) : undefined
        }
        closable
        onClose={() => setVisible(false)}
      />
    ) : (
      <UI.Button onClick={() => setVisible(true)}>
        {t('feedbackTemplate.showAlert', { type: t(MESSAGE_KEYS.scenes[scene]) })}
      </UI.Button>
    )
  if (kind === 'alert-dialog')
    return (
      <Specimen centered title={t(MESSAGE_KEYS.scenes[scene])}>
        <UI.AlertDialog open={visible} onOpenChange={setVisible}>
          <UI.AlertDialogTrigger asChild>
            <UI.Button>{t('feedbackTemplate.openAlertDialog')}</UI.Button>
          </UI.AlertDialogTrigger>
          <UI.AlertDialogContent
            tone={scene === 'danger' ? 'danger' : scene === 'warning' ? 'warning' : 'info'}
            showCloseButton
          >
            <UI.AlertDialogHeader>
              <UI.AlertDialogTitle>{t(MESSAGE_KEYS.scenes[scene])}</UI.AlertDialogTitle>
              <UI.AlertDialogDescription>
                {t('menus.feedbackDescription')}
              </UI.AlertDialogDescription>
            </UI.AlertDialogHeader>
            <UI.AlertDialogFooter>
              <UI.AlertDialogCancel variant="ghost">{t('delete.cancel')}</UI.AlertDialogCancel>
              <UI.AlertDialogAction variant={scene === 'danger' ? 'danger' : 'primary'}>
                {t(scene === 'danger' ? 'delete.confirm' : 'menus.confirm')}
              </UI.AlertDialogAction>
            </UI.AlertDialogFooter>
          </UI.AlertDialogContent>
        </UI.AlertDialog>
      </Specimen>
    )
  if (kind === 'progress-avatar')
    return scene === 'success' ? (
      <UI.Progress
        value={100}
        color="success"
        title={t('progress.intent')}
        subtitle={t('progress.business')}
      />
    ) : (
      <UI.ProgressBar
        label={t('progress.upload')}
        value={64}
        shape={scene === 'ring' ? 'circle' : 'line'}
        indeterminate={scene === 'ring' || scene === 'indeterminate'}
        className={scene === 'ring' ? 'size-[var(--vds-icon-10)]' : undefined}
      />
    )
  if (kind === 'avatar')
    return (
      <div className="flex justify-center">
        <UI.Avatar
          size={avatarSize}
          image={scene === 'portrait' ? portrait : undefined}
          fallback="JD"
          alt={t('feedbackTemplate.portrait')}
        />
      </div>
    )
  if (kind === 'empty-copy')
    return (
      <>
        {scene === 'minimal' ? (
          <UI.EmptyState variant="compact" title={t('feedbackTemplate.noContent')} />
        ) : (
          <UI.EmptyState
            variant={scene === 'simple' ? 'compact' : 'default'}
            icon={scene === 'full' ? <Folder /> : <File />}
            iconTone="subtle"
            title={t(scene === 'full' ? 'empty.title' : 'feedbackTemplate.noFiles')}
            description={scene === 'full' ? t('empty.description') : undefined}
            action={
              scene === 'full' ? (
                <UI.Button variant="secondary" onClick={() => setActed(true)}>
                  {t('empty.new')}
                </UI.Button>
              ) : undefined
            }
          />
        )}
        {acted && <span role="status">{t('feedbackTemplate.saved')}</span>}
      </>
    )
  if (kind === 'hover-card')
    return (
      <Specimen title={t('feedbackTemplate.scenes.hover')} size="compact">
        <div className="grid min-h-[var(--vds-component-preview-height)] content-start justify-items-center pt-[var(--vds-space-2)]">
          <UI.HoverCard defaultOpen>
            <UI.HoverCardTrigger asChild>
              <UI.Button variant="link">{t('feedbackTemplate.profileHandle')}</UI.Button>
            </UI.HoverCardTrigger>
            <UI.HoverCardContent className="grid gap-[var(--vds-space-2)] !p-[var(--vds-space-4)] max-w-[calc(100vw-var(--vds-space-4))] font-[var(--vds-fw-regular)]">
              <span className="font-[var(--vds-fw-medium)]">
                {t('feedbackTemplate.profileHandle')}
              </span>
              <p className="m-0">{t('feedbackTemplate.welcomeDescription')}</p>
              <span className="text-[var(--vds-text-tertiary)]">
                {t('feedbackTemplate.metadata')}
              </span>
            </UI.HoverCardContent>
          </UI.HoverCard>
        </div>
      </Specimen>
    )
  if (kind === 'tooltip')
    return (
      <div className="grid min-h-[var(--vds-component-preview-height)] content-end justify-items-center pb-[var(--vds-space-3)]">
        <UI.TooltipProvider>
          <UI.Tooltip defaultOpen portalled={false}>
            <UI.TooltipTrigger asChild>
              <UI.Button variant="secondary">{t('interaction.help')}</UI.Button>
            </UI.TooltipTrigger>
            <UI.TooltipContent>{t('interaction.helpBody')}</UI.TooltipContent>
          </UI.Tooltip>
        </UI.TooltipProvider>
      </div>
    )
  return <LoadingSample scene={scene} size={config.size === 'sm' ? 'sm' : 'md'} />
}

function LoadingSample({ scene, size }: { scene: FeedbackScene; size: 'sm' | 'md' }): ReactNode {
  const { t } = useTranslation('examples')
  if (scene === 'conversation')
    return (
      <div className="flex justify-center">
        <Working waiting={false} recovering={false} />
      </div>
    )
  if (scene === 'skeleton')
    return (
      <div
        className={`grid gap-[var(--vds-space-3)] ${size === 'sm' ? '[--vds-feedback-skeleton:var(--vds-loading-skeleton-sm)]' : '[--vds-feedback-skeleton:var(--vds-loading-skeleton-md)]'}`}
      >
        <UI.Skeleton height="var(--vds-feedback-skeleton)" width="80%" />
        <UI.Skeleton height="var(--vds-feedback-skeleton)" />
        <UI.Skeleton height="var(--vds-feedback-skeleton)" width="60%" />
      </div>
    )
  return (
    <div
      className={`flex items-center justify-center font-[var(--vds-fw-regular)] text-[var(--vds-text-secondary)] ${scene === 'vertical' ? 'flex-col gap-[var(--vds-loading-gap-vertical)]' : 'gap-[var(--vds-loading-gap-horizontal)]'} ${size === 'sm' ? 'text-[length:var(--vds-loading-font-sm)] leading-[var(--vds-loading-line-sm)]' : 'text-[length:var(--vds-loading-font-md)] leading-[var(--vds-loading-line-md)]'}`}
    >
      <UI.Spinner
        size={size}
        className={
          size === 'sm'
            ? '!size-[var(--vds-loading-icon-sm)]'
            : '!size-[var(--vds-loading-icon-md)]'
        }
      />
      {scene !== 'icon' && <span>{t('feedbackTemplate.loading')}</span>}
    </div>
  )
}

export function FeedbackScenes({
  kind,
  reference,
}: {
  kind: FeedbackKind
  reference?: SceneReference
}): ReactNode {
  const { t } = useTranslation('examples')
  const instance = useContext(AtomicInstanceContext)
  const [revision, setRevision] = useState(0)
  const [configuration, setConfiguration] = useState<Configuration>({
    withTitle: true,
    withAction: false,
    closable: true,
    withImage: true,
    withSteps: false,
    size: 'md',
    avatarSize: 'md',
    arrow: 'none',
  })
  const [category, setCategory] = useState(kind === 'loading' ? 'standard' : 'type')
  const choice = (key: 'withTitle' | 'withAction' | 'closable' | 'withImage' | 'withSteps') => (
    <ExampleChoice
      key={key}
      label={t(MESSAGE_KEYS.controls[key])}
      value={configuration[key] ? 'yes' : 'no'}
      options={[
        { value: 'yes', label: t('feedbackTemplate.yes') },
        { value: 'no', label: t('feedbackTemplate.no') },
      ]}
      onChange={(value) => setConfiguration((current) => ({ ...current, [key]: value === 'yes' }))}
    />
  )
  const controls = (
    <>
      {kind === 'alert' && (
        <>
          {choice('withAction')}
          {choice('withTitle')}
        </>
      )}
      {(kind === 'dialog' || kind === 'popover' || kind === 'onboarding-dialog') &&
        choice('closable')}
      {kind === 'onboarding-dialog' && (
        <>
          {choice('withImage')}
          {choice('withSteps')}
        </>
      )}
      {(kind === 'dialog' || (kind === 'loading' && category !== 'conversation')) && (
        <ExampleChoice
          label={t('buttonPreview.controls.size')}
          value={configuration.size ?? 'md'}
          options={(kind === 'loading'
            ? (['sm', 'md'] as const)
            : (['sm', 'md', 'lg', 'max'] as const)
          ).map((value) => ({ value, label: t(MESSAGE_KEYS.sizes[value]) }))}
          onChange={(value) =>
            setConfiguration((current) => ({ ...current, size: value as Configuration['size'] }))
          }
        />
      )}
      {kind === 'avatar' && (
        <ExampleChoice
          label={t('buttonPreview.controls.size')}
          value={configuration.avatarSize ?? 'md'}
          options={(['xs', 'sm', 'md', 'lg', 'xl'] as const).map((value) => ({
            value,
            label: t(MESSAGE_KEYS.avatarSizes[value]),
            hint: t(MESSAGE_KEYS.avatarHints[value]),
          }))}
          onChange={(value) =>
            setConfiguration((current) => ({ ...current, avatarSize: value as UI.AvatarSize }))
          }
        />
      )}
      {kind === 'popover' && (
        <div className="flex min-w-0 items-center gap-[var(--vds-space-2)]">
          <UI.Label>{t('feedbackTemplate.controls.arrow')}</UI.Label>
          <UI.Select
            size="sm"
            value={configuration.arrow}
            onValueChange={(value) =>
              setConfiguration((current) => ({ ...current, arrow: value as Arrow }))
            }
          >
            <UI.SelectTrigger aria-label={t('feedbackTemplate.controls.arrow')} className="w-auto">
              <UI.SelectValue />
            </UI.SelectTrigger>
            <UI.SelectContent>
              {ARROWS.map((value) => (
                <UI.SelectItem key={value} value={value}>
                  {t(MESSAGE_KEYS.arrows[value])}
                </UI.SelectItem>
              ))}
            </UI.SelectContent>
          </UI.Select>
        </div>
      )}
    </>
  )
  const variants = SCENES[kind].filter(
    (scene) =>
      kind !== 'loading' ||
      category === 'type' ||
      (category === 'standard'
        ? ['horizontal', 'vertical', 'icon'].includes(scene)
        : scene === category)
  )
  if (instance)
    return (
      <FeedbackSample
        kind={kind}
        scene={SCENES[kind][Number(instance.split(':')[1])] ?? SCENES[kind][0]}
      />
    )
  const examples = variants.map((scene) => {
    const title = bilingualTitle(
      t(MESSAGE_KEYS.scenes[scene]),
      t(MESSAGE_KEYS.scenes[scene], { lng: 'en' })
    )
    const code = instanceCode('FeedbackSample', './Feedback', { kind, scene, ...configuration })
    return {
      id: `${kind}:${scene}`,
      title,
      description: t(MESSAGE_KEYS.descriptions[kind]),
      fullWidth: kind === 'dialog' || kind === 'onboarding-dialog',
      code,
      reference: reference?.(() => [title], code),
      preview: (
        <FeedbackSample
          key={scene + revision + JSON.stringify(configuration)}
          kind={kind}
          scene={scene}
          {...configuration}
        />
      ),
    }
  })
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-5)]" data-testid="feedback-scenes">
      {kind === 'loading' || kind === 'alert' || kind === 'alert-dialog' ? (
        <>
          {' '}
          <ExampleCategories
            label={t('detail.classification')}
            value={category}
            options={(kind === 'loading' ? ['standard', 'conversation', 'skeleton'] : ['type']).map(
              (value) => ({
                value,
                label:
                  value === 'type'
                    ? t(
                        kind === 'alert' || kind === 'alert-dialog'
                          ? 'feedbackTemplate.informationType'
                          : 'feedbackTemplate.type'
                      )
                    : t(MESSAGE_KEYS.categories[value as 'standard' | 'conversation' | 'skeleton']),
              })
            )}
            onChange={setCategory}
          >
            <ExampleControls
              onReset={() => {
                setRevision((current) => current + 1)
                setConfiguration({
                  withTitle: true,
                  withAction: false,
                  closable: true,
                  withImage: true,
                  withSteps: false,
                  size: 'md',
                  avatarSize: 'md',
                  arrow: 'none',
                })
              }}
            >
              {controls}
            </ExampleControls>
            <ExampleGrid examples={examples} />
          </ExampleCategories>
        </>
      ) : (
        <div className="grid min-w-0 gap-[var(--vds-space-4)]">
          {' '}
          <ExampleControls
            onReset={() => {
              setRevision((current) => current + 1)
              setConfiguration({
                withTitle: true,
                withAction: false,
                closable: true,
                withImage: true,
                withSteps: false,
                size: 'md',
                avatarSize: 'md',
                arrow: 'none',
              })
            }}
          >
            {controls}
          </ExampleControls>
          <ExampleGrid examples={examples} />
        </div>
      )}
      {(kind === 'floating-toolbar' || kind === 'popover' || kind === 'loading') && (
        <ExampleCompositions
          examples={(kind === 'floating-toolbar'
            ? (['pdfSelection', 'chatSelection'] as const)
            : kind === 'loading'
              ? (['overlay'] as const)
              : (['translation'] as const)
          ).map((scene) => ({
            id: scene,
            title: t(MESSAGE_KEYS.compositions[scene]),
            description: t(MESSAGE_KEYS.descriptions[kind]),
            fullWidth: true,
            code: instanceCode('FeedbackComposition', './Feedback', { scene }),
            preview: <FeedbackComposition scene={scene} />,
          }))}
        />
      )}
    </div>
  )
}

export function FeedbackComposition({
  scene,
}: {
  scene: 'pdfSelection' | 'chatSelection' | 'translation' | 'overlay'
}): ReactNode {
  const { t } = useTranslation('examples')
  const [loading, setLoading] = useState(true)
  if (scene === 'overlay')
    return (
      <div className="grid gap-[var(--vds-space-3)]">
        <UI.Button
          className="justify-self-center"
          variant="outline"
          onClick={() => setLoading((value) => !value)}
        >
          {t(loading ? 'feedbackTemplate.hideOverlay' : 'feedbackTemplate.showOverlay')}
        </UI.Button>
        <div className="relative min-h-[var(--vds-component-preview-height)]">
          <UI.Card>{t('theme.workspace')}</UI.Card>
          <UI.LoadingOverlay visible={loading} label={t('feedbackTemplate.loading')} />
        </div>
      </div>
    )
  return scene === 'translation' ? (
    <PopoverSample translation />
  ) : (
    <ToolbarSample scene={scene} composition />
  )
}
