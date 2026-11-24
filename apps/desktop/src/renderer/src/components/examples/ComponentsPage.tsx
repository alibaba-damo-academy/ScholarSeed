import type * as React from 'react'
import { useTranslation } from 'react-i18next'
import { ImageStrip, PortalProvider, usePortalDocument } from '../ui'
import {
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Copy, EllipsisVertical, File, Hammer, MessageCircle, TextSelect } from 'lucide-react'
import { Icon } from '../../icons'

import componentsPageSource from './ComponentsPage.tsx?raw'
import confirmationExampleSource from './Confirmation.tsx?raw'
import artifactExampleSource from './Artifacts.tsx?raw'
import { ArtifactSample, ArtifactScenes } from './Artifacts'
import citationExampleSource from './Citations.tsx?raw'
import { CitationSample, CitationScenes } from './Citations'
import inlineAlertExampleSource from './Alert.tsx?raw'
import { ProcessingSample, ProcessingScenes } from './Processing'
import processingExampleSource from './Processing.tsx?raw'
import { MarkdownSample, MarkdownScenes } from './Markdown'
import { markdownTypes } from './prose'
import markdownExampleSource from './Markdown.tsx?raw'
import { ResearchSample, ResearchScenes } from './Research'
import researchExampleSource from './Research.tsx?raw'
import { ConfirmationExample } from './Confirmation'
import { ButtonScenes } from './Buttons'
import { GeneralSample, GeneralScenes, GENERAL_SCENES, type GeneralKind } from './General'
import { AnnotationDetails, type AnnotationDisplay } from '../../features/assistant/Notes'
import { ConversationDirectory } from './Directory'
import { conversationEntries } from './navigation'
import {
  businessMenuItems,
  componentMenuGroups,
  exampleMenuItems,
  primitiveMenuItems,
  type ComponentMenuGroupId,
} from './catalog'
import { ExampleNavigationContext } from './context'
import { CoreExample, coreCode } from './Core'
import { AtomicScenes } from './Atomic'
import { BusinessScenes } from './Business'
import { Specimen } from './Specimen'
import { MarkScenes } from './Marks'
import { Showcase } from './Showcase'
import { Scene, instanceCode, type SceneReference } from './Scene'
import { OfficialCore, officialCoreData, OfficialPreview, officialEntries } from './Official'
import { OpenUIPreview, openUIEntries } from './OpenUI'
import { exampleSectionCode, materialSessionRead } from './utils'
import aiThinking from '../../assets/ai-thinking.gif'
import { accountBase, setAccountBase } from '../../account'
import type { ConvItem, MessageReference, SessionNode, Theme, Thread } from '../../model'
import { NextSteps } from '../../features/assistant/NextSteps'
import { FILE_REF_KIND } from '../../reference'
import {
  StoreProvider,
  activeThread,
  useApp,
  type AccountSettingsPage,
  type ComposerReference,
  type ModelCatalog,
} from '../../store'
import { useThemeEffect } from '../../theme'
import { AccountPanel } from '../business/AccountPanel'
import { Chrome } from '../business/Chrome'
import { Composer } from '../business/Composer'
import { Message } from '../primitive/Message'
import {
  ReferenceAttachment,
  SentReferenceAttachment,
  SelectionPreview,
  SelectionQuote,
} from '../primitive'
import { Feedback } from '../business/Feedback'
import { FileContextMenu } from '../business/FileContextMenu'
import { ModelMenu } from '../business/ModelMenu'
import { ProjectForm } from '../business/ProjectForm'
import { ResearchContext } from '../business/ResearchContext'
import { SessionArtifacts } from '../business/SessionArtifacts'
import { SessionContextMenu, SessionDropdownMenu } from '../business/SessionContextMenu'
import { SessionTitleEditor } from '../business/SessionTitle'
import { Sidebar } from '../business/Sidebar'
import { PluginInstallationCard } from '../business/Skills'
import { ComposerSkillRefs } from '../business/SkillRefs'
import { StatusStrip } from '../business/StatusStrip'
import { ConversationControls, PendingHilDock, Stream } from '../business/Stream'
import { TOOL_MATERIAL_STATES, toolMaterial } from './tools'
import { TaskMonitor } from '../business/TaskMonitor'
import { TodoPanel } from '../business/TodoPanel'
import { WorkspaceFiles } from '../business/WorkspaceFiles'
import { ComposerAttachments } from '../primitive/Attachments'
import {
  IconFont,
  ImageAttachments,
  ImagePreview,
  Markdown,
  Progress as TransitionProgress,
} from '../primitive'
import previewFirst from '../../assets/banner2.webp'
import previewSecond from '../../assets/banner3.webp'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Alert,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AspectRatio,
  Avatar,
  AvatarFallback,
  AvatarImage,
  Badge,
  Breadcrumb,
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Button,
  Calendar,
  Page,
  PageHeader,
  PageBody,
  PageSection,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Carousel,
  CarouselContent,
  CarouselIndicators,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
  ChartContainer,
  Checkbox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  CopyButton,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Divider,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerOverlay,
  DrawerTitle,
  DrawerTrigger,
  EllipsisText,
  EmptyState,
  FormControl,
  FormDescription,
  FormField,
  FormLabel,
  FormMessage,
  FloatingToolbar,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  IconButton,
  Input,
  PasswordInput,
  SearchBox,
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
  Label,
  LoadingFallback,
  LoadingOverlay,
  Menubar,
  MenubarCheckboxItem,
  MenubarContent,
  MenubarItem,
  MenubarLabel,
  MenubarMenu,
  MenubarRadioGroup,
  MenubarRadioItem,
  MenubarSeparator,
  MenubarShortcut,
  MenubarTrigger,
  NavigationMenu,
  NavigationMenuContent,
  NavigationMenuItem,
  NavigationMenuLink,
  NavigationMenuList,
  NavigationMenuTrigger,
  NavigationTabs,
  NavigationTabsMenu,
  navigationMenuTriggerStyle,
  Pagination,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Progress,
  ProgressBar,
  Radio,
  RadioGroup,
  ResizableHandle,
  ResizablePanel,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetOverlay,
  SheetTitle,
  SheetTrigger,
  ScrollArea,
  Slider,
  Skeleton,
  Spinner,
  Switch,
  Tag,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  Toast,
  Toggle,
  ToggleGroup,
  ToggleGroupItem,
} from '../ui'

const examplesPageClassName =
  'box-border grid h-screen min-h-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-[var(--vds-bg-gray-default)] p-[var(--vds-space-6)] font-[var(--vds-font-main)] text-[var(--vds-text-primary)] max-[860px]:p-[var(--vds-space-4)] [&_*]:scroll-mt-[var(--vds-space-6)]'

const refreshIcon = '↻'

const commandIconPaths = {
  bell: (
    <path d="M12 4a4 4 0 0 0-4 4v3.2L6.6 14h10.8L16 11.2V8a4 4 0 0 0-4-4Zm-1.7 12a1.8 1.8 0 0 0 3.4 0" />
  ),
  archive: <path d="M5 8h14M7 8v11h10V8M9 5h6l1 3H8zM10 12h4" />,
  alignCenter: <path d="M7 6h10M5 10h14M7 14h10M5 18h14" />,
  alignJustify: <path d="M5 6h14M5 10h14M5 14h14M5 18h14" />,
  alignLeft: <path d="M5 6h14M5 10h10M5 14h14M5 18h10" />,
  alignRight: <path d="M5 6h14M9 10h10M5 14h14M9 18h10" />,
  bookmark: <path d="M7 5h10v15l-5-3-5 3z" />,
  bold: <path d="M8 5h5.5a3 3 0 0 1 0 6H8zM8 11h6.2a3.5 3.5 0 0 1 0 7H8zM8 5v13" />,
  calculator: (
    <path d="M7 4h10v16H7zM9 7h6M9 11h1M12 11h1M15 11h1M9 14h1M12 14h1M15 14h1M9 17h1M12 17h4" />
  ),
  calendar: <path d="M7 4v3M17 4v3M5 9h14M6 6h12v14H6z" />,
  card: <path d="M5 7h14v10H5zM5 10h14M8 14h3" />,
  clipboard: <path d="M9 5h6M9 5a3 3 0 0 1 6 0M8 7H6v13h12V7h-2" />,
  copy: <path d="M8 8h10v10H8zM6 16H5V5h11v1" />,
  download: <path d="M12 4v10M8 10l4 4 4-4M5 19h14" />,
  edit: <path d="m5 16-.8 3.8L8 19l10-10-3-3L5 16ZM14 6l3 3" />,
  eye: <path d="M3 12s3.2-6 9-6 9 6 9 6-3.2 6-9 6-9-6-9-6ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" />,
  file: <path d="M8 4h6l4 4v12H8zM14 4v5h5" />,
  folder: <path d="M4 7h7l2 2h7v10H4z" />,
  home: <path d="M4 11 12 5l8 6v8h-5v-5H9v5H4z" />,
  help: (
    <path d="M9.1 9a3 3 0 1 1 4.8 2.4c-1.2.8-1.9 1.4-1.9 2.6M12 18h.01M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z" />
  ),
  italic: <path d="M11 5h7M6 19h7M14 5l-4 14" />,
  mail: <path d="M4 7h16v11H4zM5 8l7 5 7-5" />,
  mapPin: (
    <path d="M12 21s7-5.3 7-11a7 7 0 0 0-14 0c0 5.7 7 11 7 11ZM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z" />
  ),
  package: <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3ZM4.5 7.7 12 12l7.5-4.3M12 12v8.5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  search: <path d="m16 16 4 4M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14Z" />,
  settings: (
    <path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7ZM5 12h2M17 12h2M12 5v2M12 17v2M7.8 7.8l1.4 1.4M14.8 14.8l1.4 1.4M16.2 7.8l-1.4 1.4M9.2 14.8l-1.4 1.4" />
  ),
  scissors: (
    <path d="M4 7a2 2 0 1 0 4 0 2 2 0 0 0-4 0ZM4 17a2 2 0 1 0 4 0 2 2 0 0 0-4 0ZM8 8l12 8M8 16 20 8" />
  ),
  share: <path d="M8 12h8M16 8l4 4-4 4M4 5v14" />,
  star: <path d="m12 4 2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.5-4.8 2.5.9-5.4-3.9-3.8 5.4-.8z" />,
  trash: <path d="M5 7h14M10 11v6M14 11v6M8 7l1-3h6l1 3M7 7l1 13h8l1-13" />,
  type: <path d="M5 6V4h14v2M12 4v16M9 20h6" />,
  underline: <path d="M7 5v6a5 5 0 0 0 10 0V5M5 20h14" />,
  user: <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM5 20a7 7 0 0 1 14 0" />,
  users: (
    <path d="M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM3.5 20a5.5 5.5 0 0 1 11 0M17 11a3 3 0 1 0-1.5-5.6M15.5 14.2A5 5 0 0 1 20.5 19" />
  ),
  link: (
    <path d="M10 13a5 5 0 0 0 7.1 0l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1M14 11a5 5 0 0 0-7.1 0l-2 2A5 5 0 0 0 12 20.1l1.1-1.1" />
  ),
  zap: <path d="m13 2-8 12h6l-1 8 9-13h-6z" />,
} as const

type CommandIconName = keyof typeof commandIconPaths

function CommandDemoIcon({ name }: { name: CommandIconName }): ReactNode {
  return (
    <svg
      aria-hidden="true"
      className="flex-none [height:16px] [width:16px] text-[var(--vds-text-tertiary)]"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      viewBox="0 0 24 24"
    >
      {commandIconPaths[name]}
    </svg>
  )
}

function NavigationListItem({
  children,
  href,
  title,
}: {
  children: ReactNode
  href: string
  title: string
}): React.JSX.Element {
  return (
    <NavigationMenuLink asChild>
      <a
        className="block min-h-0 rounded-[var(--vds-radius-3)] p-[var(--vds-space-3)] text-[var(--vds-text-primary)] no-underline hover:bg-[var(--vds-bg-white-hover)] hover:outline-none focus-visible:bg-[var(--vds-bg-white-hover)] focus-visible:outline-none"
        href={href}
      >
        <div className="mb-[var(--vds-space-1)] text-[length:var(--vds-font-body-lv1)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-body-lv1)]">
          {title}
        </div>
        <p className="m-0 text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-secondary)]">
          {children}
        </p>
      </a>
    </NavigationMenuLink>
  )
}

const navigationTabSeedItems = [
  { id: 'plan', labelKey: 'business.seed.tabs.plan', sizing: 'content' as const },
  { id: 'library', labelKey: 'business.seed.tabs.library' },
  { id: 'experiment', labelKey: 'business.seed.tabs.experiment' },
  { id: 'review', labelKey: 'business.seed.tabs.review' },
  { id: 'notes', labelKey: 'business.seed.tabs.notes' },
]

const carouselContentItems = [
  {
    contentKey: 'carousel.slide1.content',
    tone: 'info',
    titleKey: 'carousel.slide1.title',
  },
  {
    contentKey: 'carousel.slide2.content',
    tone: 'success',
    titleKey: 'carousel.slide2.title',
  },
  {
    contentKey: 'carousel.slide3.content',
    tone: 'help',
    titleKey: 'carousel.slide3.title',
  },
  {
    contentKey: 'carousel.slide4.content',
    tone: 'warning',
    titleKey: 'carousel.slide4.title',
  },
] as const

const monthlyChartData = [
  { expenses: 2400, month: 'Jan', profit: 1800, revenue: 4200 },
  { expenses: 2800, month: 'Feb', profit: 3000, revenue: 5800 },
  { expenses: 3200, month: 'Mar', profit: 2000, revenue: 5200 },
  { expenses: 3500, month: 'Apr', profit: 3600, revenue: 7100 },
  { expenses: 3100, month: 'May', profit: 3300, revenue: 6400 },
  { expenses: 3800, month: 'Jun', profit: 4400, revenue: 8200 },
] as const

const chartTicks = [0, 2500, 5000, 7500, 10000] as const
const areaChartTicks = [0, 3000, 6000, 9000, 12000] as const
const chartViewBoxWidth = 430
const chartBaselineY = 212
const chartTopY = 24
const chartPlotLeftX = 92
const chartPlotRightX = 404
const chartAxisLabelX = 76
const chartPointStep = (chartPlotRightX - chartPlotLeftX) / (monthlyChartData.length - 1)

const collapsibleSettingsItems = [
  { contentKey: 'disclosure.accountBody', titleKey: 'disclosure.account' },
  { contentKey: 'disclosure.privacyBody', titleKey: 'disclosure.privacy' },
  { contentKey: 'disclosure.notificationsBody', titleKey: 'disclosure.notifications' },
] as const

function ImagePreviewExample(): React.JSX.Element {
  const { t } = useTranslation('examples')
  const [open, setOpen] = useState(false)
  const [index, setIndex] = useState(0)
  return (
    <div className="grid gap-[var(--vds-space-3)]">
      <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)]">
        {t('imagePreview.title')}
      </h2>
      <p className="text-[var(--vds-text-secondary)]">{t('imagePreview.description')}</p>
      <div>
        <Button
          onClick={() => {
            setIndex(0)
            setOpen(true)
          }}
        >
          {t('imagePreview.open')}
        </Button>
      </div>
      <ImagePreview
        images={[
          { id: 'first', name: 'banner2.webp', src: previewFirst },
          { id: 'second', name: 'banner3.webp', src: previewSecond },
          { id: 'failed', name: 'unavailable.webp', error: true },
        ]}
        open={open}
        index={index}
        onOpenChange={setOpen}
        onIndexChange={setIndex}
      />
    </div>
  )
}

function exampleSectionClass(id: string, activeId: string): string {
  const baseClassName =
    'min-h-0 content-start gap-[var(--vds-space-4)] rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)] bg-[var(--vds-bg-white-default)] p-[var(--vds-space-4)] shadow-[var(--vds-shadow-1-center)]'
  return id === activeId ? `grid ${baseClassName}` : `hidden ${baseClassName}`
}

function exampleMenuItemClass(id: string, activeId: string): string {
  const baseClassName =
    'block w-full min-w-0 cursor-pointer rounded-[var(--vds-radius-3)] border-0 bg-transparent p-[var(--vds-space-2)] text-left font-[inherit] text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] text-[var(--vds-text-secondary)] no-underline [overflow-wrap:anywhere] hover:bg-[var(--vds-surface-muted)] hover:text-[var(--vds-text-primary)] focus-visible:bg-[var(--vds-surface-muted)] focus-visible:text-[var(--vds-text-primary)] focus-visible:outline-none max-[860px]:w-auto max-[860px]:flex-none'
  const activeClassName =
    '[background:var(--vds-surface-muted)] font-[var(--vds-fw-medium)] text-[var(--vds-text-primary)] shadow-[inset_3px_0_0_var(--vds-brand-6)] max-[860px]:shadow-[inset_0_-3px_0_var(--vds-brand-6)]'
  return id === activeId ? `${baseClassName} ${activeClassName}` : baseClassName
}

function ComponentMenuGroup({
  activeExample,
  open,
  group,
  onOpenChange,
  onSelect,
}: {
  activeExample: string
  open: boolean
  group: (typeof componentMenuGroups)[number]
  onOpenChange: (open: boolean) => void
  onSelect: (id: string) => void
}): React.JSX.Element {
  const { t } = useTranslation('examples')
  const renderMenuItem = (
    item: (typeof exampleMenuItems | typeof primitiveMenuItems | typeof businessMenuItems)[number]
  ): React.JSX.Element => (
    <Button
      variant="ghost"
      size="content"
      aria-current={item.id === activeExample ? 'page' : undefined}
      className={exampleMenuItemClass(item.id, activeExample)}
      key={item.id}
      onClick={() => onSelect(item.id)}
      type="button"
    >
      {t(item.labelKey)}
    </Button>
  )
  return (
    <Collapsible
      className={`grid gap-[var(--vds-space-1)] ${group.id === 'conversation' ? 'max-[860px]:min-h-0 max-[860px]:grid-rows-[auto_minmax(0,1fr)]' : ''}`}
      onOpenChange={onOpenChange}
      open={open}
    >
      <CollapsibleTrigger className="group flex min-h-0 w-full items-center justify-between gap-[var(--vds-space-2)] rounded-[var(--vds-radius-3)] border-0 bg-transparent !px-[var(--vds-space-3)] !py-[var(--vds-space-2)] text-left shadow-none hover:bg-[var(--vds-surface-muted)] focus-visible:bg-[var(--vds-surface-muted)] focus-visible:outline-none">
        <span className="grid min-w-0 gap-0.5">
          <span className="text-[13px] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-caption)] text-[var(--vds-text-primary)]">
            {t(group.titleKey)}
          </span>
          <span className="truncate text-[11px] leading-[1.3] text-[var(--vds-text-tertiary)]">
            {group.subtitle}
          </span>
        </span>
        <span
          className="shrink-0 text-[12px] text-[var(--vds-text-tertiary)] transition-transform group-data-[state=open]:rotate-90"
          aria-hidden
        >
          ›
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent
        className={`grid min-h-0 gap-[var(--vds-space-1)] border-0 bg-transparent p-0 pl-[var(--vds-space-1)] shadow-none ${group.id === 'conversation' ? 'max-[860px]:overflow-y-auto' : ''}`}
      >
        {group.id === 'conversation' ? (
          <ConversationDirectory activeId={activeExample} onSelect={onSelect} />
        ) : (
          group.items.map(renderMenuItem)
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}

const carouselContentCardClassNames = {
  help: 'bg-[var(--vds-help-light-bg-default)]',
  info: 'bg-[var(--vds-notice-light-bg-default)]',
  success: 'bg-[var(--vds-success-light-bg-default)]',
  warning: 'bg-[var(--vds-warning-light-bg-default)]',
} as const

function carouselContentCardClass(tone: keyof typeof carouselContentCardClassNames): string {
  return `h-full min-h-[180px] w-full ${carouselContentCardClassNames[tone]}`
}

function extractSectionCode(source: string, id: string): string {
  if (id === 'conversation-plugin-installation') {
    const start = source.lastIndexOf(
      "            {activeExample === 'conversation-plugin-installation' && ("
    )
    const end = source.indexOf(
      "\n            {(activeExample === 'conversation-approval' || activeExample === 'conversation-confirmation') && (",
      start
    )
    return start >= 0 && end > start ? source.slice(start, end).trim() : ''
  }
  if (id === 'conversation-suggestions') {
    const start = source.indexOf('\nfunction NextStepsMaterialContent(')
    const end = source.indexOf('\nexport function ConversationMaterialExample(', start)
    return start >= 0 && end > start ? source.slice(start, end).trim() : ''
  }
  if (['conversation-images', 'conversation-files', 'conversation-context'].includes(id)) {
    const start = source.indexOf('\nexport function AttachmentsExample(')
    const end = source.indexOf('\nfunction AccountPanelExample(', start)
    return start >= 0 && end > start ? source.slice(start, end).trim() : ''
  }

  if (id.startsWith('conversation-')) {
    const start = source.indexOf('\nexport function ConversationMaterialExample(')
    const end = source.indexOf('\nfunction TaskMonitorExample(', start)
    return start >= 0 && end > start ? source.slice(start, end).trim() : ''
  }
  return exampleSectionCode(source, id)
}

function CodePreview({ code }: { code: string }): React.JSX.Element {
  const { t } = useTranslation('examples')
  return (
    <details className="min-w-0 pt-[var(--vds-space-1)]" open>
      <summary className="w-max max-w-full cursor-pointer list-outside text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] text-[var(--vds-text-secondary)] hover:text-[var(--vds-text-primary)] focus-visible:text-[var(--vds-text-primary)] focus-visible:outline-none">
        {t('shell.code')}
      </summary>
      <pre className="m-0 mt-5 max-h-[420px] max-w-full overflow-auto whitespace-pre rounded-[var(--vds-radius-3)] border border-[var(--vds-border-default)] bg-[var(--vds-surface-muted)] p-[var(--vds-space-3)] font-[var(--vds-font-mono)] text-[13px] leading-[1.7] text-[var(--vds-text-primary)] [tab-size:2] [&_code]:text-[13px]">
        <code>{code}</code>
      </pre>
    </details>
  )
}

const attachmentExampleRefs: ComposerReference[] = [
  {
    type: FILE_REF_KIND,
    id: 'literature-pdf',
    title: 'protein-folding-survey.pdf',
    path: '/tmp/scholarseed-preview/protein-folding-survey.pdf',
    mediaType: 'application/pdf',
    size: 2_480_128,
  },
  {
    type: FILE_REF_KIND,
    id: 'experiment-sheet',
    title: '实验数据.xlsx',
    path: '/tmp/scholarseed-preview/实验数据.xlsx',
    mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    size: 842_240,
  },
  {
    type: FILE_REF_KIND,
    id: 'figure-image',
    title: 'figure-3.png',
    path: '/tmp/scholarseed-preview/figure-3.png',
    mediaType: 'image/png',
    size: 318_920,
  },
  {
    type: FILE_REF_KIND,
    id: 'notes-md',
    title: '研究笔记.md',
    path: '/tmp/scholarseed-preview/研究笔记.md',
    mediaType: 'text/markdown',
    size: 12_864,
  },
]

const IMAGE_SOURCE_SAMPLES = ['local', 'resource', 'resource', 'literature', 'local'] as const

export function AttachmentsExample({
  initialRefs = attachmentExampleRefs,
  imagesOnly = false,
  filesOnly = false,
  referencesOnly = false,
  scene,
}: {
  initialRefs?: ComposerReference[]
  imagesOnly?: boolean
  filesOnly?: boolean
  referencesOnly?: boolean
  scene?: 'before' | 'after'
}): React.JSX.Element {
  const [refs, setRefs] = useState<ComposerReference[]>(initialRefs)
  const initialImages = Array.from({ length: 10 }, (_, index) => ({
    id: String(index),
    name: `banner${(index % 2) + 2}.webp`,
    src: index % 2 ? previewSecond : previewFirst,
    source: IMAGE_SOURCE_SAMPLES[index % IMAGE_SOURCE_SAMPLES.length],
  }))
  const [images, setImages] = useState(initialImages)
  const referenceKinds = ['annotation', 'selection', 'skill', 'session'] as const
  const [referenceTypes, setReferenceTypes] =
    useState<readonly (typeof referenceKinds)[number][]>(referenceKinds)
  const [selectedImage, setSelectedImage] = useState<number | null>(null)
  const { t } = useTranslation('examples')
  const { t: assistantText } = useTranslation('assistant')
  const [selectionSampleIds, setSelectionSampleIds] = useState([0, 1, 2])
  const [sentSelectionSampleIds, setSentSelectionSampleIds] = useState([0, 1, 2])
  const [annotationSampleIds, setAnnotationSampleIds] = useState([0, 1])
  const [annotationComments, setAnnotationComments] = useState<Record<string, string>>({})
  const annotationSamples: AnnotationDisplay[] = [0, 1].map((index) => ({
    id: String(index),
    previewText: t('attachments.annotationQuote'),
    comment: t('attachments.annotationComment'),
  }))
  const draftAnnotations = annotationSamples
    .filter((annotation) => annotationSampleIds.includes(Number(annotation.id)))
    .map((annotation) => ({
      ...annotation,
      comment: annotationComments[annotation.id] ?? annotation.comment,
    }))
  const selectionSample = {
    count: selectionSampleIds.length,
    source: attachmentExampleRefs[0].title,
  }
  const sentAttachmentExampleRefs: ComposerReference[] = [
    ...attachmentExampleRefs,
    {
      type: 'directory',
      id: 'experiment-folder',
      title: t('attachments.samples.experimentFolder'),
      path: '/tmp/scholarseed-preview/实验资料',
    },
    {
      type: 'directory',
      id: 'literature-folder',
      title: t('attachments.samples.literatureFolder'),
      path: '/tmp/scholarseed-preview/参考文献',
    },
    {
      type: FILE_REF_KIND,
      id: 'interview-notes',
      title: t('attachments.samples.interviewNotes'),
      path: '/tmp/scholarseed-preview/访谈记录.txt',
    },
    {
      type: FILE_REF_KIND,
      id: 'references-bib',
      title: t('attachments.samples.bibliography'),
      path: '/tmp/scholarseed-preview/references.bib',
    },
  ]
  const [message, setMessage] = useState<{
    kind: 'initial' | 'opened' | 'removed' | 'reset'
    title?: string
  }>({ kind: 'initial' })
  const messageText =
    message.kind === 'opened'
      ? t('attachments.opened', { title: message.title ?? '' })
      : message.kind === 'removed'
        ? t('attachments.removed', { title: message.title ?? t('attachments.file') })
        : t(message.kind === 'reset' ? 'attachments.resetDone' : 'attachments.help')
  const referenceLabels = {
    annotation: t('attachments.referenceSamples.annotation'),
    selection: t('attachments.referenceSamples.selection'),
    skill: t('attachments.referenceSamples.skill'),
    session: t('attachments.referenceSamples.session'),
  }
  const referenceDetails = {
    selection: t('attachments.sentDetails.selection'),
  }

  return (
    <div
      data-attachment-scene={scene}
      className={
        scene
          ? 'grid min-w-0 gap-[var(--vds-space-3)]'
          : 'grid min-w-0 gap-[var(--vds-space-3)] rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)] bg-[var(--vds-bg-white-default)] p-[var(--vds-space-4)]'
      }
    >
      {!filesOnly && !referencesOnly && (
        <>
          {scene !== 'after' && (
            <>
              {!scene && (
                <h3 className="m-0 text-[length:var(--vds-font-body-lv2)] font-[var(--vds-fw-medium)]">
                  {t(imagesOnly ? 'attachments.beforeSend' : 'attachments.imagesDraft')}
                </h3>
              )}
              <ScrollArea orientation="horizontal" className="min-w-0 max-w-full">
                <ImageAttachments
                  images={images}
                  onOpen={setSelectedImage}
                  onRemove={(index) => {
                    setImages((current) => current.filter((_, itemIndex) => itemIndex !== index))
                    setMessage({ kind: 'removed', title: images[index].name })
                  }}
                />
              </ScrollArea>
              {!scene && (
                <p className="m-0 text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-secondary)]">
                  {t('attachments.imagesHelp')}
                </p>
              )}
            </>
          )}
          {scene !== 'before' && (
            <>
              {!scene && (
                <h3 className="m-0 text-[length:var(--vds-font-body-lv2)] font-[var(--vds-fw-medium)]">
                  {t(imagesOnly ? 'attachments.afterSend' : 'attachments.imagesSent')}
                </h3>
              )}
              <ImageStrip
                images={images.map((image) => ({
                  ...image,
                  sourceLabel:
                    image.source === 'resource'
                      ? assistantText('queue.kinds.resource')
                      : image.source === 'literature'
                        ? assistantText('queue.kinds.literature')
                        : undefined,
                }))}
                onOpen={setSelectedImage}
              />
            </>
          )}
          <ImagePreview
            images={images}
            open={selectedImage !== null}
            index={selectedImage ?? 0}
            onOpenChange={(open) => {
              if (!open) setSelectedImage(null)
            }}
            onIndexChange={setSelectedImage}
          />
        </>
      )}
      {!imagesOnly && (
        <>
          {!referencesOnly && (
            <>
              {scene !== 'after' && (
                <>
                  {!scene && (
                    <h3 className="m-0 text-[length:var(--vds-font-body-lv2)] font-[var(--vds-fw-medium)]">
                      {t(filesOnly ? 'attachments.beforeSend' : 'attachments.filesTitle')}
                    </h3>
                  )}
                  <ScrollArea
                    orientation="horizontal"
                    className="min-w-0 max-w-full"
                    viewportClassName="![scrollbar-width:none] [&::-webkit-scrollbar]:!hidden"
                  >
                    <ComposerAttachments
                      refs={refs}
                      layout="row"
                      onOpen={(target) => setMessage({ kind: 'opened', title: target.title })}
                      onRemove={(index) => {
                        const removed = refs[index]
                        setRefs((current) => current.filter((_, itemIndex) => itemIndex !== index))
                        setMessage({ kind: 'removed', title: removed?.title })
                      }}
                    />
                  </ScrollArea>
                </>
              )}
              {scene !== 'before' && (
                <>
                  {!scene && (
                    <h3 className="m-0 text-[length:var(--vds-font-body-lv2)] font-[var(--vds-fw-medium)]">
                      {t(filesOnly ? 'attachments.afterSend' : 'attachments.filesSent')}
                    </h3>
                  )}
                  <ScrollArea
                    orientation="horizontal"
                    className="min-w-0 max-w-full"
                    viewportClassName="![scrollbar-width:none] [&::-webkit-scrollbar]:!hidden"
                    viewportProps={{
                      'aria-label': t('attachments.filesSent'),
                      'data-testid': 'sent-attachments-preview',
                    }}
                    horizontalControls={{
                      previous: assistantText('attachments.scrollPrevious'),
                      next: assistantText('attachments.scrollNext'),
                      hoverOnly: true,
                    }}
                  >
                    <ComposerAttachments
                      refs={sentAttachmentExampleRefs}
                      presentation="card"
                      layout="row"
                      renderActions={(ref) => (
                        <IconButton
                          size="xs"
                          variant="ghost"
                          className="!rounded-[var(--vds-radius-2)] hover:!bg-[var(--vds-bg-white-hover-transparent)]"
                          label={assistantText('attachments.actions', { title: ref.title })}
                          icon={<EllipsisVertical size={12} strokeWidth={1.5} />}
                          onClick={() => setMessage({ kind: 'opened', title: ref.title })}
                        />
                      )}
                      onOpen={(target) => setMessage({ kind: 'opened', title: target.title })}
                      onOpenDirectory={(ref) => setMessage({ kind: 'opened', title: ref.title })}
                    />
                  </ScrollArea>
                  {!scene && (
                    <p className="m-0 text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-secondary)]">
                      {t('attachments.filesSentHelp')}
                    </p>
                  )}
                </>
              )}
            </>
          )}
          {!filesOnly && (
            <>
              {scene !== 'after' && (
                <>
                  {!scene && (
                    <h3 className="m-0 text-[length:var(--vds-font-body-lv2)] font-[var(--vds-fw-medium)]">
                      {t(referencesOnly ? 'attachments.beforeSend' : 'attachments.referencesTitle')}
                    </h3>
                  )}
                  <div className="flex min-w-0 flex-nowrap gap-[var(--vds-space-2)] overflow-x-auto p-[var(--vds-space-1)]">
                    {referenceTypes.map((kind) => {
                      const label = referenceLabels[kind]
                      const ReferencePreview =
                        kind === 'annotation' ? HoverCardContent : SelectionPreview
                      const attachment = (
                        <ReferenceAttachment
                          key={kind}
                          variant={
                            kind === 'annotation'
                              ? 'annotation'
                              : kind === 'session' || kind === 'skill'
                                ? 'text'
                                : 'default'
                          }
                          data-testid={`reference-attachment-example-${kind}`}
                          previewTrigger={kind === 'annotation' || kind === 'selection'}
                          icon={
                            kind === 'selection' ? (
                              <TextSelect />
                            ) : kind === 'session' ? (
                              <MessageCircle size={12} strokeWidth={1.5} />
                            ) : kind === 'skill' ? (
                              <Hammer size={12} strokeWidth={1.5} />
                            ) : (
                              <Icon name="quote" size={12} />
                            )
                          }
                          description={
                            kind === 'selection'
                              ? selectionSample.source
                              : kind === 'annotation'
                                ? draftAnnotations[0]?.previewText
                                : undefined
                          }
                          label={
                            kind === 'annotation' ? (
                              assistantText('contextGroups.annotations', {
                                count: draftAnnotations.length,
                              })
                            ) : kind === 'selection' ? (
                              assistantText('contextGroups.selections', {
                                count: selectionSample.count,
                              })
                            ) : kind === 'skill' ? (
                              label
                            ) : (
                              <Button
                                unstyled
                                onClick={() => setMessage({ kind: 'opened', title: label })}
                              >
                                {label}
                              </Button>
                            )
                          }
                          closeLabel={t('conversation.contextRemove', { name: label })}
                          onClose={() => {
                            setReferenceTypes((current) =>
                              current.filter((reference) => reference !== kind)
                            )
                            setMessage({ kind: 'removed', title: label })
                          }}
                        />
                      )
                      return kind === 'selection' || kind === 'annotation' ? (
                        <HoverCard key={kind}>
                          {attachment}
                          <ReferencePreview
                            side="top"
                            className={
                              kind === 'annotation'
                                ? '!w-[var(--vds-assistant-notes-width)] !max-w-[var(--vds-assistant-notes-max-width)] overflow-hidden !rounded-[var(--vds-radius-6)] !border-0 !bg-[var(--vds-surface-raised)] !p-0 !shadow-[var(--vds-shadow-2-center)]'
                                : undefined
                            }
                          >
                            {kind === 'annotation' ? (
                              <AnnotationDetails
                                annotations={draftAnnotations}
                                onEdit={async (annotationId, comment) => {
                                  setAnnotationComments((current) => ({
                                    ...current,
                                    [annotationId]: comment,
                                  }))
                                  return true
                                }}
                                onRemove={(annotationId) => {
                                  setAnnotationSampleIds((current) =>
                                    current.filter((id) => String(id) !== annotationId)
                                  )
                                  if (draftAnnotations.length === 1)
                                    setReferenceTypes((current) =>
                                      current.filter((item) => item !== kind)
                                    )
                                }}
                              />
                            ) : (
                              <div className="grid gap-[var(--vds-space-1)]">
                                {selectionSampleIds.map((id) => (
                                  <SelectionQuote
                                    key={id}
                                    label={t('conversation.contextPreviewSample')}
                                    text={referenceDetails.selection}
                                    onOpen={() => setMessage({ kind: 'opened', title: label })}
                                    removeLabel={t('conversation.contextRemove', { name: label })}
                                    onRemove={() => {
                                      setSelectionSampleIds((current) =>
                                        current.filter((item) => item !== id)
                                      )
                                      if (selectionSampleIds.length === 1)
                                        setReferenceTypes((current) =>
                                          current.filter((item) => item !== kind)
                                        )
                                    }}
                                  />
                                ))}
                              </div>
                            )}
                          </ReferencePreview>
                        </HoverCard>
                      ) : (
                        attachment
                      )
                    })}
                  </div>
                </>
              )}
              {scene !== 'before' && (
                <>
                  {!scene && (
                    <h3 className="m-0 text-[length:var(--vds-font-body-lv2)] font-[var(--vds-fw-medium)]">
                      {t(referencesOnly ? 'attachments.afterSend' : 'attachments.referencesSent')}
                    </h3>
                  )}
                  <div className="flex min-w-0 flex-nowrap gap-[var(--vds-space-2)] overflow-x-auto p-[var(--vds-space-1)]">
                    {referenceKinds.map((kind) => (
                      <SentReferenceAttachment
                        key={kind}
                        variant={
                          kind === 'annotation'
                            ? 'annotation'
                            : kind === 'session' || kind === 'skill'
                              ? 'text'
                              : 'default'
                        }
                        data-testid={`sent-reference-attachment-example-${kind}`}
                        icon={
                          kind === 'selection' ? (
                            <TextSelect />
                          ) : kind === 'session' ? (
                            <MessageCircle size={12} strokeWidth={1.5} />
                          ) : kind === 'skill' ? (
                            <Hammer size={12} strokeWidth={1.5} />
                          ) : (
                            <Icon name="quote" size={12} />
                          )
                        }
                        label={
                          kind === 'selection'
                            ? assistantText('contextGroups.selections', {
                                count: sentSelectionSampleIds.length,
                              })
                            : kind === 'annotation'
                              ? assistantText('contextGroups.annotations', {
                                  count: annotationSamples.length,
                                })
                              : referenceLabels[kind]
                        }
                        description={
                          kind === 'selection'
                            ? selectionSample.source
                            : kind === 'annotation'
                              ? annotationSamples[0].previewText
                              : undefined
                        }
                        onOpen={
                          kind === 'session'
                            ? () => setMessage({ kind: 'opened', title: referenceLabels[kind] })
                            : undefined
                        }
                        details={
                          kind === 'selection' ? (
                            <div
                              data-testid="sent-reference-attachment-details-selection"
                              className="grid gap-[var(--vds-space-1)]"
                            >
                              {sentSelectionSampleIds.map((id) => (
                                <SelectionQuote
                                  key={id}
                                  text={referenceDetails.selection}
                                  label={t('conversation.contextPreviewSample')}
                                  onOpen={() =>
                                    setMessage({ kind: 'opened', title: referenceLabels.selection })
                                  }
                                />
                              ))}
                            </div>
                          ) : kind === 'annotation' ? (
                            <AnnotationDetails annotations={annotationSamples} />
                          ) : undefined
                        }
                      />
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </>
      )}
      {!scene && (
        <div className="flex min-w-0 items-center justify-between gap-[var(--vds-space-3)] text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] text-[var(--vds-text-secondary)]">
          <span className="min-w-0 truncate">{messageText}</span>
          <Button
            size="sm"
            type="button"
            variant="outline"
            onClick={() => {
              setRefs(initialRefs)
              setReferenceTypes(referenceKinds)
              setSelectionSampleIds([0, 1, 2])
              setSentSelectionSampleIds([0, 1, 2])
              setAnnotationSampleIds([0, 1])
              setAnnotationComments({})
              setImages(initialImages)
              setSelectedImage(null)
              setMessage({ kind: 'reset' })
            }}
          >
            {t('attachments.reset')}
          </Button>
        </div>
      )}
    </div>
  )
}

function AttachmentScenes({
  kind,
  reference,
}: {
  kind: 'images' | 'files' | 'context'
  reference?: SceneReference
}): React.JSX.Element {
  const { t } = useTranslation('examples')
  const descriptions = {
    images: {
      before: 'attachments.usage.images.before',
      after: 'attachments.usage.images.after',
    },
    files: {
      before: 'attachments.usage.files.before',
      after: 'attachments.usage.files.after',
    },
    context: {
      before: 'attachments.usage.context.before',
      after: 'attachments.usage.context.after',
    },
  } as const
  const [scene, setScene] = useState<'before' | 'after'>('before')
  const [revision, setRevision] = useState(0)
  const code = instanceCode('AttachmentsExample', './ComponentsPage', {
    imagesOnly: kind === 'images',
    filesOnly: kind === 'files',
    referencesOnly: kind === 'context',
    scene,
  })
  return (
    <Scene
      controls={
        <div
          role="group"
          aria-label={t('attachments.scenes')}
          className="flex flex-wrap items-center gap-[var(--vds-space-2)]"
        >
          {(['before', 'after'] as const).map((value) => (
            <Button
              key={value}
              size="sm"
              variant={scene === value ? 'primary' : 'outline'}
              aria-pressed={scene === value}
              onClick={() => setScene(value)}
            >
              {t(value === 'before' ? 'attachments.beforeSend' : 'attachments.afterSend')}
            </Button>
          ))}
        </div>
      }
      description={t(descriptions[kind][scene])}
      code={code}
      label={t(scene === 'before' ? 'attachments.beforeSend' : 'attachments.afterSend')}
      reference={reference}
      onReset={() => setRevision((value) => value + 1)}
    >
      <AttachmentsExample
        key={`${kind}-${scene}-${revision}`}
        imagesOnly={kind === 'images'}
        filesOnly={kind === 'files'}
        referencesOnly={kind === 'context'}
        scene={scene}
      />
    </Scene>
  )
}

function AccountPanelExample({
  initialPage = 'account',
}: {
  initialPage?: AccountSettingsPage
}): React.JSX.Element {
  const { t, i18n } = useTranslation('examples')
  const [page, setPage] = useState<AccountSettingsPage>(initialPage)

  useEffect(() => {
    const previousBaseUrl = accountBase()
    const previousFetch = window.fetch
    const baseUrl = 'https://account-preview.local'
    setAccountBase(baseUrl)
    // AccountPanel loads its profile on mount. Notify it after installing the
    // preview endpoint so the first no-base result does not remain visible.
    window.dispatchEvent(new Event('scholarseed:auth-restored'))

    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const pathname = url.startsWith(baseUrl) ? new URL(url).pathname : url
      const json = (payload: unknown, status = 200): Response =>
        new Response(JSON.stringify(payload), {
          headers: { 'content-type': 'application/json' },
          status,
        })

      if (pathname === '/api/account/me') {
        return json({
          nickname: t('business.seed.account.nickname'),
          phone: '13800008001',
          user_id: 'u-preview',
        })
      }
      if (pathname === '/api/account/api-keys') {
        return json({
          keys: [
            {
              created_at: 1_788_000_000,
              key_id: 'managed-preview',
              last_used_at: 1_788_086_400,
              managed: true,
              name: t('business.seed.account.managedKey'),
              prefix: 'ssk-managed',
            },
            {
              created_at: 1_787_500_000,
              key_id: 'user-preview',
              last_used_at: null,
              managed: false,
              name: t('business.seed.account.localScriptKey'),
              prefix: 'ssk-local8',
            },
          ],
        })
      }
      if (
        pathname === '/api/serve/skill-credential' ||
        pathname === '/api/serve/skill-credential/refresh'
      ) {
        return json({ ok: true })
      }
      if (pathname.includes('/rotate')) return json({ rotated: true })
      if (init?.method === 'DELETE') return json({ revoked: true })
      if (init?.method === 'POST' && pathname === '/api/account/api-keys') {
        return json({
          created_at: 1_788_100_000,
          key_id: 'fresh-preview',
          last_used_at: null,
          managed: false,
          name: t('business.seed.account.previewKey'),
          prefix: 'ssk-fresh8',
          token: 'ssk-fresh8_preview_only_abcdefghijklmnopqrstuvwxyz',
        })
      }
      return previousFetch(input, init)
    }

    return () => {
      window.fetch = previousFetch
      setAccountBase(previousBaseUrl)
    }
  }, [i18n.language, t])

  return (
    <div className="h-[620px] min-w-0 overflow-hidden rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)] bg-[var(--vds-bg-white-default)]">
      <AccountPanel
        page={page}
        onClose={() => undefined}
        onLogin={() => undefined}
        onLogout={async () => ({ ok: true, data: { local_cleared: true } })}
        onPage={(nextPage) => setPage(nextPage)}
      />
    </div>
  )
}

function ChromeExample(): React.JSX.Element {
  return (
    <div className="min-w-0">
      <div className="flex w-[260px] max-w-full min-w-0 flex-col justify-end">
        <Chrome />
      </div>
    </div>
  )
}

const conversationPreviewItems: ConvItem[] = [
  { kind: 'day', text: '今天', turnId: 'preview-day' },
  {
    kind: 'user',
    text: '帮我整理蛋白质折叠领域最近三年的研究进展，并把关键论文按方法分类。',
    turnId: 'preview-turn-1',
    itemId: 'preview-user-1',
  },
  {
    kind: 'thinking',
    text: '我会先拆成三条线：结构预测模型、实验验证数据、下游药物发现应用。',
    turnId: 'preview-turn-1',
    itemId: 'preview-thinking-1',
  },
  {
    kind: 'agent',
    text: '可以。当前建议先建立一个“方法演进”的框架：AlphaFold 系列作为基线，随后对比扩散模型、多序列比对弱依赖方案，以及复合物预测方向。下一步我会补充代表论文和实验指标。',
    turnId: 'preview-turn-1',
    itemId: 'preview-agent-1',
  },
  {
    kind: 'tool',
    toolId: 'preview-search',
    name: 'paper_search',
    status: 'running',
    input: { query: 'protein folding structure prediction 2024 survey' },
    turnId: 'preview-turn-1',
    itemId: 'preview-tool-1',
  },
]

function localizedBusinessPreviewCatalog(
  t: ReturnType<typeof useTranslation<'examples'>>['t']
): ModelCatalog {
  return {
    models: [
      {
        key: 'gpt-5.6-sol',
        label: t('businessPreview.model-menu.subscriptionModel'),
        billing: 'subscription',
        image_input: true,
        reasoning_effort: 'medium',
        reasoning_efforts: ['minimal', 'low', 'medium', 'high'],
      },
      {
        key: 'gpt-5.6-luna',
        label: t('businessPreview.model-menu.apiModel'),
        billing: 'api',
        image_input: false,
      },
    ],
    hiddenModels: [],
    subscriptionGroups: [
      {
        provider: 'codex',
        label: t('businessPreview.model-menu.provider'),
      },
    ],
    personalProfiles: null,
  }
}

function ComposerPreviewSeed({ empty = false }: { empty?: boolean }): React.JSX.Element {
  const { t, i18n } = useTranslation('examples')
  const { set } = useApp()

  useEffect(() => {
    set({
      activeSession: 'composer-preview',
      backendReady: true,
      mainView: 'home',
      model: 'gpt-5.6-sol',
      catalog: localizedBusinessPreviewCatalog(t),
      runtimeReadiness: {
        action: 'retry',
        code: 'ready',
        message: 'preview ready',
        ready: true,
      },
      sessions: [
        {
          id: 'composer-preview',
          title: '论文阅读助手',
          status: 'dormant',
          meta: 'Codex',
          timeLabel: '刚刚',
          current: true,
          activityAt: 1_788_100_000,
          createdAt: 1_788_100_000,
          projectPath: '/tmp/scholarseed-preview',
        },
      ],
      threads: {
        'composer-preview': {
          id: 'composer-preview',
          title: '论文阅读助手',
          conversation: [],
          sessionId: 'composer-preview',
          lastSeq: 0,
          running: false,
          status: 'dormant',
          projectPath: '/tmp/scholarseed-preview',
          transportState: 'live',
        },
      },
      workspacePath: '/tmp/scholarseed-preview',
      defaultWorkspacePath: '/tmp/scholarseed-preview',
      composerText: empty ? '' : t('businessPreview.composer.draftText'),
      composerRefs: empty ? [] : attachmentExampleRefs.slice(0, 2),
    })
  }, [empty, set, t])

  useEffect(() => {
    set({
      sessions: [
        {
          id: 'composer-preview',
          title: t('business.seed.composerTitle'),
          status: 'dormant',
          meta: 'Codex',
          timeLabel: t('business.seed.now'),
          current: true,
          activityAt: 1_788_100_000,
          createdAt: 1_788_100_000,
          projectPath: '/tmp/scholarseed-preview',
        },
      ],
      threads: {
        'composer-preview': {
          id: 'composer-preview',
          title: t('business.seed.composerTitle'),
          conversation: [],
          sessionId: 'composer-preview',
          lastSeq: 0,
          running: false,
          status: 'dormant',
          projectPath: '/tmp/scholarseed-preview',
          transportState: 'live',
        },
      },
    })
  }, [i18n.language, set, t])

  return <Composer surface="assistant" />
}

function ComposerExample({ empty = false }: { empty?: boolean }): React.JSX.Element {
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-3)] rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)] bg-[var(--vds-bg-white-default)] p-[var(--vds-space-4)]">
      <div className="flex min-w-0 flex-col justify-end rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)] bg-[var(--vds-bg-gray-default)]">
        <StoreProvider assistantSources={[]}>
          <ComposerPreviewSeed empty={empty} />
        </StoreProvider>
      </div>
    </div>
  )
}

const businessPreviewProject = {
  id: 'project-preview',
  name: '蛋白质折叠综述',
  path: '/tmp/scholarseed-preview',
  added_at: 1_788_000_000,
  file_count: 8,
  updated_at: 1_788_086_400,
  available: true,
}

function localizedBusinessPreviewProject(
  t: ReturnType<typeof useTranslation<'examples'>>['t']
): typeof businessPreviewProject {
  return { ...businessPreviewProject, name: t('business.seed.projectName') }
}

function localizedBusinessPreviewContentProject(
  t: ReturnType<typeof useTranslation<'examples'>>['t']
): {
  id: string
  name: string
  root: string
  layout: 'managed'
  available: boolean
} {
  const project = localizedBusinessPreviewProject(t)
  return {
    id: project.id,
    name: project.name,
    root: project.path,
    layout: 'managed',
    available: project.available,
  }
}

function navigationTabLabel(
  id: (typeof navigationTabSeedItems)[number]['id'],
  t: ReturnType<typeof useTranslation<'examples'>>['t']
): string {
  if (id === 'plan') return t('business.seed.tabs.plan')
  if (id === 'library') return t('business.seed.tabs.library')
  if (id === 'experiment') return t('business.seed.tabs.experiment')
  if (id === 'review') return t('business.seed.tabs.review')
  return t('business.seed.tabs.notes')
}

const businessPreviewAssistantContext = {
  session_id: 'business-preview',
  revision: 1,
  project_policy: 'explicit_only',
  search_scope: 'academic',
  refs: [
    {
      ref_id: 'preview-ref-summary',
      kind: 'file',
      source_id: 'outputs/protein-folding-summary.md',
      source_revision: null,
      label: 'protein-folding-summary.md',
      retention: 'session',
      origin: 'explicit',
    },
  ],
  updated_at: 1_788_100_000,
  capabilities: [
    { name: 'project_context', available: true, reason: '' },
    { name: 'academic_search', available: true, reason: '' },
    { name: 'web_search', available: true, reason: '' },
  ],
}

const businessPreviewSessionNode: SessionNode = {
  id: 'business-preview',
  title: '蛋白质折叠研究综述',
  status: 'running',
  meta: 'Codex',
  timeLabel: '刚刚',
  current: true,
  activityAt: 1_788_100_000,
  createdAt: 1_788_100_000,
  projectPath: businessPreviewProject.path,
  workdir: businessPreviewProject.path,
}

const businessPreviewThread: Thread = {
  id: 'business-preview',
  title: '蛋白质折叠研究综述',
  conversation: conversationPreviewItems,
  sessionId: 'business-preview',
  lastSeq: 5,
  running: true,
  status: 'running',
  projectPath: businessPreviewProject.path,
  workdir: businessPreviewProject.path,
  transportState: 'live',
  todos: [
    { id: 'scope', content: '确认综述范围与分类维度', status: 'completed' },
    {
      id: 'search',
      content: '检索 2024-2026 代表论文',
      activeForm: '正在检索代表论文',
      status: 'in_progress',
    },
    {
      id: 'compare',
      content: '提取模型指标并做方法对比',
      status: 'pending',
      dependsOn: ['search'],
    },
    { id: 'write', content: '输出结构化研究摘要', status: 'pending', dependsOn: ['compare'] },
  ],
  backgroundTasks: {
    'preview-search': {
      id: 'preview-search',
      kind: 'web_search',
      label: '检索代表论文',
      status: 'running',
      event: 'started',
      terminal: false,
      ts: Date.now(),
    },
    'preview-draft': {
      id: 'preview-draft',
      kind: 'subagent',
      label: '整理方法分类',
      status: 'succeeded',
      event: 'done',
      terminal: true,
      ts: Date.now() - 12_000,
    },
  },
  artifacts: [
    {
      artifact_id: 'summary-md',
      path: 'outputs/protein-folding-summary.md',
      absolute_path: '/tmp/scholarseed-preview/outputs/protein-folding-summary.md',
      name: 'protein-folding-summary.md',
      media_type: 'text/markdown',
      size: 18_432,
      role: 'final',
      change: 'add',
      status: 'available',
    },
    {
      artifact_id: 'papers-csv',
      path: 'data/papers.csv',
      absolute_path: '/tmp/scholarseed-preview/data/papers.csv',
      name: 'papers.csv',
      media_type: 'text/csv',
      size: 6_912,
      role: 'intermediate',
      change: 'update',
      status: 'available',
    },
  ],
  contextChannels: {
    research: {
      name: 'research',
      surface: {
        kind: 'list',
        label: '研究方向',
        editable: false,
        command: 'research',
        render_hint: 'research',
        priority: 1,
      },
      entries: [
        {
          id: 'research-1',
          text: '## Research context\n\n**Session research directions:**\n- 结构预测模型的误差来源\n- 扩散模型与 MSA 弱依赖方法对比\n- 复合物预测在药物发现中的应用边界',
          cls: 'fact',
          confidence: 0.92,
          provenance: 'preview',
          why: '预览研究方向折叠条。',
          entities: [],
          status: 'active',
        },
      ],
      lastDelta: null,
      changedAt: Date.now(),
    },
    memory: {
      name: 'memory',
      surface: {
        kind: 'list',
        label: '记忆',
        editable: false,
        command: 'recall',
        render_hint: 'memory',
        priority: 2,
      },
      entries: [
        {
          id: 'memory-1',
          text: '用户偏好先输出中文结构化摘要，再给英文术语对照。',
          cls: 'fact',
          confidence: 0.86,
          provenance: 'preview',
          why: '展示 StatusStrip 的记忆命中。',
          entities: [],
          status: 'active',
        },
      ],
      lastDelta: { added: ['memory-1'], superseded: [], evicted: [] },
      changedAt: Date.now(),
    },
    constraints: {
      name: 'constraints',
      surface: {
        kind: 'list',
        label: '约束',
        editable: false,
        command: 'constraints',
        render_hint: 'constraints',
        priority: 3,
      },
      entries: [
        {
          id: 'constraint-1',
          text: '优先覆盖近三年公开论文，避免只复述单一模型结论。',
          cls: 'fact',
          confidence: 0.9,
          provenance: 'preview',
          why: '展示约束计数。',
          entities: [],
          status: 'active',
        },
      ],
      lastDelta: null,
      changedAt: Date.now(),
    },
  },
}

type InteractionPreview = 'success' | 'failure'
const MATERIAL_NEXT_STEP_CARD = 'material-next-step'
const CONVERSATION_INTERACTION_DELAY_MS = 500
const CONVERSATION_INTERACTION_REQUESTS = {
  clarification: 'material-clarification',
} as const

function useBusinessPreviewFetch(
  isolatedConversation = false,
  interaction?: InteractionPreview,
  guardMaterialWrites = false
): void {
  const { t, i18n } = useTranslation('examples')
  useLayoutEffect(() => {
    const previousFetch = window.fetch
    const json = (payload: unknown, status = 200): Response =>
      new Response(JSON.stringify(payload), {
        headers: { 'content-type': 'application/json' },
        status,
      })

    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const parsedUrl = new URL(url, window.location.origin)
      const { pathname, searchParams } = parsedUrl
      const method = (
        init?.method ?? (input instanceof Request ? input.method : 'GET')
      ).toUpperCase()
      if (
        method === 'GET' &&
        conversationPreviewItems.some(
          (item) =>
            item.turnId &&
            pathname ===
              `/api/assistant/sessions/business-preview/turns/${encodeURIComponent(item.turnId)}/sources`
        )
      ) {
        return json({
          sources: [],
          markdown: conversationPreviewItems.find((item) => item.kind === 'agent')?.text ?? '',
          answer_id: 'preview-agent-1',
        })
      }
      if (isolatedConversation) {
        const response = materialSessionRead(
          parsedUrl,
          method,
          businessPreviewProject,
          businessPreviewThread.sessionId ?? ''
        )
        if (response) return response
      }
      if (guardMaterialWrites && pathname.startsWith('/api/') && method !== 'GET')
        return json({ ok: false }, 403)
      if (interaction && pathname === '/api/serve/attention') {
        return method === 'GET'
          ? json({
              epoch: 'material-interactions',
              revision: 0,
              unread_count: 0,
              by_session: {},
              items: [],
            })
          : json({ ok: false }, 403)
      }
      if (interaction && pathname.startsWith('/api/serve/attention/'))
        return json({ ok: false }, 403)
      if (
        interaction &&
        method !== 'GET' &&
        pathname.startsWith('/api/serve/sessions/business-preview/')
      ) {
        const requestId = Object.values(CONVERSATION_INTERACTION_REQUESTS).find(
          (id) => pathname === `/api/serve/sessions/business-preview/hil/${id}`
        )
        if (method !== 'POST' || !requestId) return json({ ok: false }, 403)
        await new Promise((resolve) =>
          window.setTimeout(resolve, CONVERSATION_INTERACTION_DELAY_MS)
        )
        return interaction === 'failure'
          ? json(
              {
                ok: false,
                error: {
                  code: 'preview_interaction_failed',
                  message: t('conversation.interactionFailure'),
                },
              },
              503
            )
          : json({ ok: true, request_id: requestId })
      }
      if (
        pathname === '/api/serve/skills' &&
        (!searchParams.has('force_reload') || searchParams.get('force_reload') === 'true')
      ) {
        return json({
          skills: [
            {
              name: 'literature-review',
              version: '1.2.0',
              description: t('business.seed.skills.literatureDescription'),
              blurb: t('business.seed.skills.literatureBlurb'),
              enabled: true,
              active: true,
              source: 'builtin',
              builtin: true,
              group: 'scholarseed',
              category: t('business.seed.skills.literatureCategory'),
              icon: 'search',
              updated_at: Date.now() / 1000 - 3600,
              removable: false,
              toggleable: false,
              dependency_status: 'ready',
            },
            {
              name: 'chart-maker',
              version: '0.4.1',
              description: t('business.seed.skills.chartDescription'),
              enabled: false,
              active: false,
              source: 'user',
              imported: true,
              group: 'user',
              category: t('business.seed.skills.chartCategory'),
              icon: 'doc',
              updated_at: Date.now() / 1000 - 172800,
              removable: true,
              toggleable: true,
              dependency_status: 'missing',
              unavailable_reason: t('business.seed.skills.missingMatplotlib'),
            },
          ],
        })
      }
      if (pathname.startsWith('/api/serve/skills/') && pathname.endsWith('/document')) {
        return json({
          body: t('business.seed.skills.literatureDocument'),
        })
      }
      if (
        pathname === '/api/research/workspace/files' ||
        pathname === '/api/session/business-preview/files'
      ) {
        return json({
          root: '/tmp/scholarseed-preview',
          path: '',
          crumbs: [],
          items: [
            { name: 'papers', dir: true, size: 0 },
            { name: 'protein-folding-summary.md', dir: false, size: 18432 },
            { name: 'experiment-data.csv', dir: false, size: 6912 },
          ],
        })
      }
      if (pathname === '/api/projects') {
        return json({
          default: '/tmp/scholarseed-preview',
          projects: [localizedBusinessPreviewProject(t)],
        })
      }
      if (method === 'GET' && pathname === '/api/content/projects') {
        const contentProject = localizedBusinessPreviewContentProject(t)
        return json({
          projects: [contentProject],
          current: contentProject.id,
          workspaceRoot: contentProject.root,
        })
      }
      if (method === 'GET' && pathname === '/api/assistant/sessions/business-preview/context') {
        return json(businessPreviewAssistantContext)
      }
      if (method === 'GET' && pathname === '/api/assistant/sessions/business-preview/annotations') {
        return json({ annotations: [] })
      }
      if (method === 'GET' && pathname === '/api/serve/sessions/business-preview/mode') {
        return json({
          mode: 'ask',
          modes: ['ask', 'agent'],
          active_mode: 'ask',
          deferred: false,
          backend: 'codex',
          pre_plan_mode: null,
        })
      }
      if (pathname === '/api/auth/me')
        return json({ auth: true, nickname: t('business.seed.account.nickname') })
      if (pathname === '/api/account/me')
        return json({
          nickname: t('business.seed.account.nickname'),
          phone: '13800008001',
          user_id: 'u-preview',
        })
      if (method === 'POST' && pathname === '/api/projects')
        return json({ ok: true, project: localizedBusinessPreviewProject(t) })
      if (method === 'POST' && pathname.startsWith('/api/serve/skills/')) return json({ ok: true })
      if (method === 'DELETE' && pathname.startsWith('/api/serve/skills/'))
        return json({ ok: true })
      return previousFetch(input, init)
    }

    return () => {
      window.fetch = previousFetch
    }
  }, [i18n.language, t, isolatedConversation, interaction, guardMaterialWrites])
}

function BusinessPreviewSeed({
  children,
  initialComposerText = '继续补充扩散模型方向的代表论文',
  preview,
  interaction,
  guardMaterialWrites,
}: {
  children: ReactNode
  initialComposerText?: string
  preview?: Partial<Thread>
  interaction?: InteractionPreview
  guardMaterialWrites?: boolean
}): React.JSX.Element {
  const { t, i18n } = useTranslation('examples')
  const { set } = useApp()
  useBusinessPreviewFetch(Boolean(preview), interaction, guardMaterialWrites)

  useEffect(() => {
    set({
      activeSession: 'business-preview',
      backendReady: true,
      mainView: 'home',
      sidebarOpen: true,
      model: 'gpt-5.6-sol',
      catalog: localizedBusinessPreviewCatalog(t),
      projects: [businessPreviewProject],
      homeSelectedProjectId: businessPreviewProject.id,
      collapsedProjects: { [businessPreviewProject.path]: false },
      sessions: [
        businessPreviewSessionNode,
        {
          id: 'recent-preview',
          title: '扩散模型资料整理',
          status: 'done',
          meta: 'Codex',
          timeLabel: '昨天',
          activityAt: 1_788_000_000,
          createdAt: 1_788_000_000,
          projectPath: null,
        },
      ],
      threads: {
        'business-preview': { ...businessPreviewThread, contextChannels: {} },
      },
      workspacePath: businessPreviewProject.path,
      defaultWorkspacePath: businessPreviewProject.path,
      workspaceFilesOpen: true,
      workspaceFilesSessionId: null,
      composerText: initialComposerText,
      composerRefs: attachmentExampleRefs.slice(0, 2),
    })
  }, [initialComposerText, set, t])

  useEffect(() => {
    const project = localizedBusinessPreviewProject(t)
    const conversation = businessPreviewThread.conversation.map((item) =>
      item.kind === 'day' ? { ...item, text: t('business.seed.today') } : item
    )
    set({
      projects: [project],
      sessions: [
        {
          ...businessPreviewSessionNode,
          title: t('business.seed.sessionTitle'),
          timeLabel: t('business.seed.now'),
        },
        {
          id: 'recent-preview',
          title: t('business.seed.recentTitle'),
          status: 'done',
          meta: 'Codex',
          timeLabel: t('business.seed.yesterday'),
          activityAt: 1_788_000_000,
          createdAt: 1_788_000_000,
          projectPath: null,
        },
      ],
      threads: {
        'business-preview': {
          ...businessPreviewThread,
          title: t('business.seed.sessionTitle'),
          conversation,
          todos: [
            { id: 'scope', content: t('business.seed.todo.scope'), status: 'completed' },
            {
              id: 'search',
              content: t('business.seed.todo.search'),
              activeForm: t('business.seed.todo.searchActive'),
              status: 'in_progress',
            },
            {
              id: 'compare',
              content: t('business.seed.todo.compare'),
              status: 'pending',
              dependsOn: ['search'],
            },
            {
              id: 'write',
              content: t('business.seed.todo.write'),
              status: 'pending',
              dependsOn: ['compare'],
            },
          ],
          backgroundTasks: {
            'preview-search': {
              id: 'preview-search',
              kind: 'web_search',
              label: t('business.seed.task.searchPapers'),
              status: 'running',
              event: 'started',
              terminal: false,
              ts: Date.now(),
            },
            'preview-draft': {
              id: 'preview-draft',
              kind: 'subagent',
              label: t('business.seed.task.methodCategories'),
              status: 'succeeded',
              event: 'done',
              terminal: true,
              ts: Date.now() - 12_000,
            },
          },
          contextChannels: {},
          ...preview,
        },
      },
    })
  }, [i18n.language, set, t, preview])

  return <>{children}</>
}

function BusinessPreviewFrame({
  children,
  className = '',
  initialComposerText,
  preview,
  interaction,
  guardMaterialWrites,
}: {
  children: ReactNode
  className?: string
  initialComposerText?: string
  preview?: Partial<Thread>
  interaction?: InteractionPreview
  guardMaterialWrites?: boolean
}): React.JSX.Element {
  return (
    <div
      className={`relative min-h-[360px] min-w-0 overflow-hidden rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)] bg-[var(--vds-bg-gray-default)] [&_.auth-legal-scrim]:absolute [&_.feedback-scrim]:absolute [&_.project-form-dialog]:absolute [&_.project-form-scrim]:absolute ${className}`}
    >
      <StoreProvider assistantSources={[]}>
        <BusinessPreviewSeed
          initialComposerText={initialComposerText}
          preview={preview}
          interaction={interaction}
          guardMaterialWrites={guardMaterialWrites}
        >
          {children}
        </BusinessPreviewSeed>
      </StoreProvider>
    </div>
  )
}

function FeedbackExample(): React.JSX.Element {
  const { t } = useTranslation('examples')
  return (
    <BusinessPreviewFrame className="!min-h-0">
      <Specimen title={t('businessPreview.feedback.form.label')}>
        <Feedback phone="13800008001" sessionId="business-preview" onClose={() => undefined} />
      </Specimen>
    </BusinessPreviewFrame>
  )
}

function FileContextMenuExample({ directory = false }: { directory?: boolean }): React.JSX.Element {
  const { t } = useTranslation('examples')
  const target = {
    relative: directory ? 'outputs' : 'protein-folding-summary.md',
    absolute: directory
      ? '/tmp/scholarseed-preview/outputs'
      : '/tmp/scholarseed-preview/protein-folding-summary.md',
    name: t(
      directory
        ? 'businessPreview.file-context-menu.directoryName'
        : 'businessPreview.file-context-menu.fileName'
    ),
    isDir: directory,
  }
  return (
    <BusinessPreviewFrame className="!min-h-0 !overflow-visible !border-0 !bg-transparent">
      <div className="relative min-w-0 text-[var(--vds-text-primary)]">
        <FileContextMenu target={target}>
          <div className="inline-flex cursor-context-menu items-center gap-[var(--vds-space-2)] rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)] bg-[var(--vds-bg-white-default)] px-[var(--vds-space-3)] py-[var(--vds-space-2)] text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] text-[var(--vds-text-primary)] shadow-[var(--vds-shadow-1-center)]">
            <span>{target.name}</span>
            <span className="text-[length:var(--vds-font-caption)] leading-[var(--vds-lh-caption)] text-[var(--vds-text-secondary)]">
              {t('attachments.context')}
            </span>
          </div>
        </FileContextMenu>
      </div>
    </BusinessPreviewFrame>
  )
}

function ModelMenuExample(): React.JSX.Element {
  return (
    <BusinessPreviewFrame className="!min-h-0 !overflow-visible !border-0 !bg-transparent">
      <div className="relative w-fit">
        <ModelMenu />
      </div>
    </BusinessPreviewFrame>
  )
}

function ProjectFormExample({ mode = 'edit' }: { mode?: 'create' | 'edit' }): React.JSX.Element {
  const { t } = useTranslation('examples')
  return (
    <BusinessPreviewFrame className="!min-h-0">
      <Specimen
        title={t(
          mode === 'edit'
            ? 'businessPreview.project-form.edit.label'
            : 'businessPreview.project-form.create.label'
        )}
      >
        <ProjectForm
          target={{
            mode,
            project: mode === 'edit' ? localizedBusinessPreviewProject(t) : undefined,
          }}
          onClose={() => undefined}
          onDone={async () => undefined}
        />
      </Specimen>
    </BusinessPreviewFrame>
  )
}

function ResearchContextExample(): React.JSX.Element {
  const { t } = useTranslation('examples')
  const preview = useMemo<Partial<Thread>>(
    () => ({
      contextChannels: {
        research: {
          ...businessPreviewThread.contextChannels!.research,
          entries: businessPreviewThread.contextChannels!.research.entries.map((entry) => ({
            ...entry,
            text: t('businessPreview.research-context.directionsText'),
          })),
        },
      },
    }),
    [t]
  )
  return (
    <BusinessPreviewFrame
      preview={preview}
      className="!min-h-0 !overflow-visible !border-0 !bg-transparent"
    >
      <div className="max-w-full">
        <ResearchContext />
      </div>
    </BusinessPreviewFrame>
  )
}

function SessionArtifactsExample(): React.JSX.Element {
  return (
    <BusinessPreviewFrame className="!min-h-0 !overflow-visible !border-0 !bg-transparent">
      <div className="w-[var(--vds-layout-reading-width)] max-w-full">
        <SessionArtifacts />
      </div>
    </BusinessPreviewFrame>
  )
}

function SessionContextMenuExample({
  inProject = false,
}: {
  inProject?: boolean
}): React.JSX.Element {
  const { t } = useTranslation('examples')
  const title = t('business.seed.recentTitle')
  return (
    <BusinessPreviewFrame className="!min-h-0 !overflow-visible !border-0 !bg-transparent">
      <div className="relative min-w-0 text-[var(--vds-text-primary)]">
        <SessionContextMenu
          target={{
            inProject,
            sessionId: 'recent-preview',
            title,
          }}
        >
          <div className="inline-flex cursor-context-menu items-center gap-[var(--vds-space-2)] rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)] bg-[var(--vds-bg-white-default)] px-[var(--vds-space-3)] py-[var(--vds-space-2)] text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] text-[var(--vds-text-primary)] shadow-[var(--vds-shadow-1-center)]">
            <span>{title}</span>
            <span className="text-[length:var(--vds-font-caption)] leading-[var(--vds-lh-caption)] text-[var(--vds-text-secondary)]">
              {t('attachments.context')}
            </span>
          </div>
        </SessionContextMenu>
      </div>
    </BusinessPreviewFrame>
  )
}

function SessionTitleExample({ long = false }: { long?: boolean }): React.JSX.Element {
  const { t } = useTranslation('examples')
  return (
    <BusinessPreviewFrame className="!min-h-0 !overflow-visible !border-0 !bg-transparent">
      <div className="w-[var(--vds-layout-reading-width)] max-w-full">
        <SessionTitleEditor
          node={{
            ...businessPreviewSessionNode,
            title: t(
              long ? 'businessPreview.session-title.longText' : 'business.seed.sessionTitle'
            ),
            timeLabel: t('business.seed.now'),
          }}
        />
      </div>
    </BusinessPreviewFrame>
  )
}

function SidebarExample(): React.JSX.Element {
  return (
    <BusinessPreviewFrame className="min-h-[640px]">
      <Sidebar />
    </BusinessPreviewFrame>
  )
}

function SkillRefsExample({
  variant = 'text',
}: {
  variant?: 'text' | 'default'
}): React.JSX.Element {
  const { t } = useTranslation('examples')
  const [removed, setRemoved] = useState(false)
  return (
    <BusinessPreviewFrame className="!min-h-0 !overflow-visible !border-0 !bg-transparent">
      <div className="min-w-0">
        {removed ? (
          <Button variant="outline" onClick={() => setRemoved(false)}>
            {t('businessPreview.skill-refs.restore')}
          </Button>
        ) : (
          <ComposerSkillRefs
            variant={variant}
            refs={[
              {
                type: 'skill',
                id: 'literature-review',
                title: 'literature-review',
                path: '/tmp/scholarseed-preview/skills/literature-review',
                status: 'ready',
                version: '1.2.0',
              },
            ]}
            onRemove={() => setRemoved(true)}
          />
        )}
      </div>
    </BusinessPreviewFrame>
  )
}

function StatusStripExample({ completed = false }: { completed?: boolean }): React.JSX.Element {
  const { t } = useTranslation('examples')
  const preview = useMemo<Partial<Thread>>(
    () => ({
      running: !completed,
      backgroundTasks: {
        'preview-task': {
          id: 'preview-task',
          kind: 'subagent',
          label: t('business.seed.task.searchPapers'),
          status: completed ? 'succeeded' : 'running',
          event: completed ? 'done' : 'started',
          terminal: completed,
          ts: Date.now(),
        },
      },
    }),
    [completed, t]
  )
  return (
    <BusinessPreviewFrame
      preview={preview}
      className="!min-h-0 !overflow-visible !border-0 !bg-transparent"
    >
      <div className="flex min-w-0 flex-col justify-end">
        <StatusStrip />
      </div>
    </BusinessPreviewFrame>
  )
}

function StreamExample(): React.JSX.Element {
  return (
    <BusinessPreviewFrame className="min-h-[640px]">
      <Stream />
    </BusinessPreviewFrame>
  )
}

const conversationStates = {
  messages: ['short', 'long', 'history'],
  tools: TOOL_MATERIAL_STATES,
  plan: ['running', 'completed', 'failed'],
  clarification: ['pending', 'answered', 'skipped', 'submitting', 'failed', 'unknown', 'stale'],
  context: ['draft', 'sent', 'unavailable'],
  suggestions: ['actionable', 'rejected', 'expired'],
} as const
type ConversationMaterial = keyof typeof conversationStates
const conversationMaterialAliases: Partial<Record<ConversationMaterial, string>> = {
  clarification: 'conversation-clarify',
}
type ConversationSampleState = (typeof conversationStates)[ConversationMaterial][number]
const conversationLabels = {
  messages: 'conversation.messages',
  tools: 'conversation.tools',
  plan: 'conversation.plan',
  clarification: 'conversation.clarification',
  context: 'conversation.context',
  suggestions: 'conversation.suggestions',
} as const
const conversationStateLabels = {
  short: 'conversation.statesLabel.short',
  long: 'conversation.statesLabel.long',
  history: 'conversation.statesLabel.history',
  running: 'conversation.statesLabel.running',
  completed: 'conversation.statesLabel.completed',
  failed: 'conversation.statesLabel.failed',
  streaming: 'conversation.statesLabel.streaming',
  paused: 'conversation.statesLabel.paused',
  search: 'conversation.statesLabel.search',
  answered: 'conversation.statesLabel.answered',
  skipped: 'conversation.statesLabel.skipped',
  pending: 'conversation.statesLabel.pending',
  submitting: 'conversation.statesLabel.submitting',
  unknown: 'conversation.statesLabel.unknown',
  stale: 'conversation.statesLabel.stale',
  draft: 'conversation.statesLabel.draft',
  sent: 'conversation.statesLabel.sent',
  unavailable: 'conversation.statesLabel.unavailable',
  actionable: 'conversation.statesLabel.actionable',
  rejected: 'conversation.statesLabel.rejected',
  expired: 'conversation.statesLabel.expired',
} as const
const CONVERSATION_SAMPLE_TURN = 'preview-turn-1'
const CONVERSATION_LONG_PARAGRAPHS = 12
const CONVERSATION_SAMPLE_SENT_AT = Date.parse('2026-10-30T06:30:00Z')

function NextStepsMaterialContent({
  mode,
}: {
  mode: 'actionable' | 'rejected' | 'expired'
}): React.JSX.Element {
  const { t } = useTranslation('examples')
  const { composerSubmission } = useApp()
  const [submitted, setSubmitted] = useState('')
  useEffect(() => {
    let current = true
    const unregister = composerSubmission.register({
      sessionId: 'business-preview',
      disabled: mode === 'expired',
      submit: async (message) => {
        await new Promise((resolve) =>
          window.setTimeout(resolve, CONVERSATION_INTERACTION_DELAY_MS)
        )
        if (!current || mode === 'rejected') return false
        setSubmitted(message)
        return true
      },
    })
    return () => {
      current = false
      unregister()
    }
  }, [composerSubmission, mode])
  return (
    <div className="grid gap-[var(--vds-space-3)] p-[var(--vds-space-3)]">
      <NextSteps
        cardId={MATERIAL_NEXT_STEP_CARD}
        turnId={CONVERSATION_SAMPLE_TURN}
        content={{
          title: t('conversation.nextTitle'),
          options: [
            {
              label: t('conversation.nextLiterature'),
              description: t('conversation.nextLiteratureDescription'),
            },
            {
              label: t('conversation.nextValidation'),
              description: t('conversation.nextValidationDescription'),
            },
          ],
          free_text_label: t('conversation.nextFreeText'),
          submit_label: t('conversation.nextSubmit'),
        }}
      />
      {submitted && (
        <div data-testid="next-step-local-result" className="flex justify-end">
          <Message text={submitted} />
        </div>
      )}
    </div>
  )
}

function NextStepsMaterialExample({
  mode,
}: {
  mode: 'actionable' | 'rejected' | 'expired'
}): React.JSX.Element {
  const preview = useMemo<Partial<Thread>>(
    () => ({
      readOnly: false,
      running: false,
      status: 'done',
      projectPath: null,
      turnOutcomes: { [CONVERSATION_SAMPLE_TURN]: 'completed' },
      conversation: [
        {
          kind: 'display_card',
          turnId: CONVERSATION_SAMPLE_TURN,
          card: { cardId: MATERIAL_NEXT_STEP_CARD, type: 'next-steps', content: {} },
        },
        ...(mode === 'expired'
          ? [{ kind: 'user' as const, text: '…', turnId: 'material-followup' }]
          : []),
      ],
      artifacts: [],
      backgroundTasks: {},
      queuedMessages: [],
    }),
    [mode]
  )
  return (
    <BusinessPreviewFrame initialComposerText="" preview={preview} guardMaterialWrites>
      <NextStepsMaterialContent mode={mode} />
    </BusinessPreviewFrame>
  )
}

function ConversationMaterialScenes({
  material,
  reference,
}: {
  material: 'messages' | 'clarification'
  reference?: SceneReference
}): ReactNode {
  const { t } = useTranslation('examples')
  const [scene, setScene] = useState<
    (typeof conversationStates)['messages' | 'clarification'][number]
  >(conversationStates[material][0])
  const [revision, setRevision] = useState(0)
  const descriptions = {
    short: 'conversation.sceneDescriptions.short',
    long: 'conversation.sceneDescriptions.long',
    history: 'conversation.sceneDescriptions.history',
    pending: 'conversation.sceneDescriptions.pending',
    answered: 'conversation.sceneDescriptions.answered',
    skipped: 'conversation.sceneDescriptions.skipped',
    submitting: 'conversation.sceneDescriptions.submitting',
    failed: 'conversation.sceneDescriptions.failed',
    unknown: 'conversation.sceneDescriptions.unknown',
    stale: 'conversation.sceneDescriptions.stale',
  } as const
  const label = (value: ConversationSampleState): string =>
    t(
      material === 'clarification' && value === 'pending'
        ? 'conversation.clarificationPending'
        : conversationStateLabels[value]
    )
  return (
    <Scene
      controls={
        <div
          role="group"
          aria-label={t('conversation.states')}
          className="flex flex-wrap gap-[var(--vds-space-2)]"
        >
          {conversationStates[material].map((value) => (
            <Button
              key={value}
              size="sm"
              variant={scene === value ? 'primary' : 'outline'}
              aria-pressed={scene === value}
              onClick={() => setScene(value)}
            >
              {label(value)}
            </Button>
          ))}
        </div>
      }
      description={t(descriptions[scene])}
      label={label(scene)}
      code={instanceCode('ConversationMaterialExample', './ComponentsPage', {
        material,
        compact: true,
        initialState: scene,
      })}
      reference={reference}
      onReset={() => setRevision((value) => value + 1)}
    >
      <ConversationMaterialExample
        key={`${scene}-${revision}`}
        material={material}
        compact
        initialState={scene}
      />
    </Scene>
  )
}

export function ConversationMaterialExample({
  material,
  compact = false,
  initialState,
}: {
  material: ConversationMaterial
  compact?: boolean
  initialState?: ConversationSampleState
}): React.JSX.Element {
  const { t, i18n } = useTranslation('examples')
  const [sampleState, setSampleState] = useState<ConversationSampleState>(
    initialState ?? conversationStates[material][0]
  )
  const [generation, setGeneration] = useState(0)
  const interactive = material === 'clarification'
  const resetInteraction = (): void => {
    setSampleState('pending')
    setGeneration((value) => value + 1)
  }
  const preview = useMemo<Partial<Thread>>(() => {
    if (material === 'tools')
      return toolMaterial(
        TOOL_MATERIAL_STATES.find((value) => value === sampleState) ?? TOOL_MATERIAL_STATES[0],
        t,
        Date.now()
      )
    const running = sampleState === 'running'
    const outcome = running ? 'running' : sampleState === 'failed' ? 'failed' : 'completed'
    const user: ConvItem = {
      kind: 'user',
      turnId: CONVERSATION_SAMPLE_TURN,
      itemId: 'material-user',
      ...(material === 'messages' ? { startedAt: CONVERSATION_SAMPLE_SENT_AT } : {}),
      text:
        sampleState === 'long'
          ? Array.from({ length: CONVERSATION_LONG_PARAGRAPHS }, () =>
              t(material === 'messages' ? 'conversation.messageText' : 'conversation.sampleText')
            ).join('\n\n')
          : t(material === 'messages' ? 'conversation.messageText' : 'conversation.sampleText'),
    }
    const answer: ConvItem = {
      kind: 'agent',
      turnId: CONVERSATION_SAMPLE_TURN,
      itemId: 'material-answer',
      text: t(material === 'messages' ? 'conversation.messageAnswer' : 'conversation.sampleAnswer'),
    }
    let conversation: ConvItem[] = [user, answer]
    if (sampleState === 'history')
      conversation = [
        ...conversation,
        {
          ...user,
          turnId: 'material-followup',
          itemId: 'material-followup-user',
          text: t('conversation.messageFollowup'),
        },
        {
          ...answer,
          turnId: 'material-followup',
          itemId: 'material-followup-answer',
          text: t('conversation.messageLatestAnswer'),
        },
      ]
    if (material === 'clarification') {
      const hilState =
        sampleState === 'submitting' ||
        sampleState === 'failed' ||
        sampleState === 'unknown' ||
        sampleState === 'stale'
          ? sampleState
          : 'pending'
      conversation = [
        user,
        {
          kind: 'hil',
          hilKind: 'question',
          requestId: CONVERSATION_INTERACTION_REQUESTS[material],
          turnId: CONVERSATION_SAMPLE_TURN,
          itemId: `material-${material}`,
          hilState,
          ...(hilState === 'stale'
            ? {
                resolvedMessage: { kind: 'stale' as const },
                resolved: t('conversation.statesLabel.stale'),
              }
            : {}),
          requestedAt: Date.now(),
          ...(hilState === 'failed'
            ? { submissionErrorMessage: 'answerUnconfirmed' as const }
            : {}),
          questions: [
            {
              id: 'priority',
              header: t('conversation.priorityHeader'),
              question: t('conversation.priorityQuestion'),
              options: [{ label: t('conversation.quality') }, { label: t('conversation.speed') }],
            },
            {
              id: 'output',
              header: t('conversation.outputHeader'),
              question: t('conversation.outputQuestion'),
              multiSelect: true,
              options: [
                { label: t('conversation.papers') },
                { label: t('conversation.comparison') },
              ],
            },
            {
              id: 'notes',
              header: t('conversation.notesHeader'),
              question: t('conversation.notesQuestion'),
              options: [],
            },
          ],
        },
      ]
    }
    if (material === 'clarification' && (sampleState === 'answered' || sampleState === 'skipped')) {
      const clarification = conversation.find((item) => item.kind === 'hil')
      if (clarification?.kind === 'hil')
        conversation = [
          user,
          {
            kind: 'interaction_reply',
            turnId: CONVERSATION_SAMPLE_TURN,
            itemId: 'material-clarification-reply',
            requestId: clarification.requestId ?? 'material-clarification',
            questions: clarification.questions ?? [],
            answers:
              sampleState === 'skipped'
                ? {}
                : {
                    priority: t('conversation.quality'),
                    output: t('conversation.papers'),
                    notes: t('conversation.answer'),
                  },
          },
        ]
    }
    const terminalInteraction =
      material === 'clarification' && (sampleState === 'answered' || sampleState === 'skipped')
    return {
      conversation,
      readOnly: !interactive,
      running: !terminalInteraction && (interactive || running),
      status:
        interactive && !terminalInteraction
          ? 'waiting'
          : running
            ? 'running'
            : sampleState === 'failed'
              ? 'failed'
              : 'done',
      turnOutcomes: {
        [CONVERSATION_SAMPLE_TURN]: interactive && !terminalInteraction ? 'running' : outcome,
        'material-followup': 'completed',
      },
      todoTurnId: CONVERSATION_SAMPLE_TURN,
      todos: [
        { id: 'scope', content: t('business.seed.todo.scope'), status: 'completed' },
        {
          id: 'search',
          content: t('business.seed.todo.search'),
          status: running ? 'in_progress' : sampleState === 'failed' ? 'failed' : 'completed',
        },
        {
          id: 'write',
          content: t('business.seed.todo.write'),
          status: sampleState === 'completed' ? 'completed' : 'pending',
        },
      ],
      backgroundTasks: {},
      artifacts: [],
    }
  }, [material, sampleState, t, interactive, generation])
  return (
    <div className="grid min-w-0 gap-[var(--vds-space-4)]" data-testid="conversation-material">
      {!compact && material !== 'context' && (
        <div
          role="group"
          aria-label={t('conversation.states')}
          className="flex flex-wrap gap-[var(--vds-space-2)]"
        >
          {conversationStates[material].map((value) => (
            <Button
              key={value}
              size="sm"
              variant={sampleState === value ? 'primary' : 'outline'}
              aria-pressed={sampleState === value}
              onClick={() => setSampleState(value)}
            >
              {t(
                material === 'clarification' && value === 'pending'
                  ? 'conversation.clarificationPending'
                  : material === 'tools' && value === 'failed'
                    ? 'conversation.statesLabel.toolFailed'
                    : conversationStateLabels[value]
              )}
            </Button>
          ))}
          {interactive && (
            <Button
              className="ml-auto w-fit shrink-0"
              size="sm"
              variant="outline"
              onClick={resetInteraction}
            >
              {t('conversation.resetInteraction')}
            </Button>
          )}
        </div>
      )}
      <div data-testid="conversation-preview" key={`${sampleState}:${generation}:${i18n.language}`}>
        {material === 'suggestions' ? (
          <NextStepsMaterialExample
            mode={
              sampleState === 'rejected'
                ? 'rejected'
                : sampleState === 'expired'
                  ? 'expired'
                  : 'actionable'
            }
          />
        ) : material === 'context' ? (
          <div
            className="grid min-w-0 gap-[var(--vds-space-3)]"
            data-testid="context-reference-examples"
          >
            <AttachmentsExample referencesOnly />
          </div>
        ) : (
          <BusinessPreviewFrame
            preview={preview}
            guardMaterialWrites={material === 'tools'}
            interaction={
              interactive ? (sampleState === 'failed' ? 'failure' : 'success') : undefined
            }
            className={
              material === 'clarification'
                ? '!min-h-0 [&_[data-testid=hil-dock]]:flex-none [&_[data-testid=hil-card]]:!flex-none [&_[data-testid=hil-question-scroll-area]]:!h-auto [&_[data-testid=hil-question-scroll-area]]:max-h-[var(--vds-reference-picker-max-height)]'
                : material === 'plan'
                  ? '!min-h-0 !overflow-visible !border-0 !bg-transparent'
                  : 'h-[560px]'
            }
          >
            {interactive ? (
              <div className="flex min-h-0 flex-col">
                <div className="min-h-0">
                  <Stream />
                </div>
                <PendingHilDock />
              </div>
            ) : material === 'tools' ? (
              <div className="flex h-full min-h-0 flex-col">
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <Stream />
                </div>
                <ConversationControls>
                  <Composer surface="assistant" />
                </ConversationControls>
              </div>
            ) : material === 'plan' ? (
              <TodoPanel compact currentTurnOnly continueDisabled />
            ) : (
              <div className="flex h-full min-h-0 flex-col">
                <Stream />
              </div>
            )}
          </BusinessPreviewFrame>
        )}
      </div>
    </div>
  )
}

function TaskMonitorExample(): React.JSX.Element {
  const { t } = useTranslation('examples')
  const [open, setOpen] = useState(true)
  return (
    <BusinessPreviewFrame className="!min-h-0 !overflow-visible !border-0 !bg-transparent">
      <div className="max-w-full">
        {open ? (
          <TaskMonitor onToggle={() => setOpen(false)} />
        ) : (
          <Button variant="outline" onClick={() => setOpen(true)}>
            {t('businessPreview.task-monitor.restore')}
          </Button>
        )}
      </div>
    </BusinessPreviewFrame>
  )
}

function WorkspaceFilesExample(): React.JSX.Element {
  return (
    <BusinessPreviewFrame className="min-h-[620px]">
      <WorkspaceFiles />
    </BusinessPreviewFrame>
  )
}

function businessExampleCode(name: string, attributes: string): string {
  const start = componentsPageSource.indexOf(`\nfunction ${name}(`)
  if (start < 0) throw new Error(`Business example source missing: ${name}`)
  const remaining = componentsPageSource.slice(start + 1)
  const next = remaining.search(/\n(?:function|const|export function) /)
  const definition = next < 0 ? remaining : remaining.slice(0, next)
  return `<${name}${attributes ? ' ' + attributes : ''} />\n\n${definition.trim()}`
}

function BusinessMaterialScenes({
  kind,
  reference,
}: {
  kind: (typeof businessMenuItems)[number]['id'] | 'session-artifacts' | 'stream'
  reference?: SceneReference
}): React.JSX.Element {
  const variants = {
    'account-panel': [
      {
        id: 'account-panel:account',
        labelKey: 'businessPreview.account-panel.account.label',
        descriptionKey: 'businessPreview.account-panel.account.description',
        sample: <AccountPanelExample />,
        code: businessExampleCode('AccountPanelExample', ''),
      },
      {
        id: 'account-panel:developer',
        labelKey: 'businessPreview.account-panel.developer.label',
        descriptionKey: 'businessPreview.account-panel.developer.description',
        sample: <AccountPanelExample initialPage="developer" />,
        code: businessExampleCode('AccountPanelExample', 'initialPage="developer"'),
      },
    ],
    chrome: [
      {
        id: 'chrome:navigation',
        labelKey: 'businessPreview.chrome.navigation.label',
        descriptionKey: 'businessPreview.chrome.navigation.description',
        sample: <ChromeExample />,
        code: businessExampleCode('ChromeExample', ''),
      },
    ],
    composer: [
      {
        id: 'composer:draft',
        labelKey: 'businessPreview.composer.draft.label',
        descriptionKey: 'businessPreview.composer.draft.description',
        sample: <ComposerExample />,
        code: businessExampleCode('ComposerExample', ''),
      },
      {
        id: 'composer:empty',
        labelKey: 'businessPreview.composer.empty.label',
        descriptionKey: 'businessPreview.composer.empty.description',
        sample: <ComposerExample empty />,
        code: businessExampleCode('ComposerExample', 'empty'),
      },
    ],
    feedback: [
      {
        id: 'feedback:form',
        labelKey: 'businessPreview.feedback.form.label',
        descriptionKey: 'businessPreview.feedback.form.description',
        sample: <FeedbackExample />,
        code: businessExampleCode('FeedbackExample', ''),
      },
    ],
    'file-context-menu': [
      {
        id: 'file-context-menu:file',
        labelKey: 'businessPreview.file-context-menu.file.label',
        descriptionKey: 'businessPreview.file-context-menu.file.description',
        sample: <FileContextMenuExample />,
        code: businessExampleCode('FileContextMenuExample', ''),
      },
      {
        id: 'file-context-menu:directory',
        labelKey: 'businessPreview.file-context-menu.directory.label',
        descriptionKey: 'businessPreview.file-context-menu.directory.description',
        sample: <FileContextMenuExample directory />,
        code: businessExampleCode('FileContextMenuExample', 'directory'),
      },
    ],
    'model-menu': [
      {
        id: 'model-menu:selection',
        labelKey: 'businessPreview.model-menu.selection.label',
        descriptionKey: 'businessPreview.model-menu.selection.description',
        sample: <ModelMenuExample />,
        code: businessExampleCode('ModelMenuExample', ''),
      },
    ],
    'project-form': [
      {
        id: 'project-form:edit',
        labelKey: 'businessPreview.project-form.edit.label',
        descriptionKey: 'businessPreview.project-form.edit.description',
        sample: <ProjectFormExample />,
        code: businessExampleCode('ProjectFormExample', ''),
      },
      {
        id: 'project-form:create',
        labelKey: 'businessPreview.project-form.create.label',
        descriptionKey: 'businessPreview.project-form.create.description',
        sample: <ProjectFormExample mode="create" />,
        code: businessExampleCode('ProjectFormExample', 'mode="create"'),
      },
    ],
    'research-context': [
      {
        id: 'research-context:directions',
        labelKey: 'businessPreview.research-context.directions.label',
        descriptionKey: 'businessPreview.research-context.directions.description',
        sample: <ResearchContextExample />,
        code: businessExampleCode('ResearchContextExample', ''),
      },
    ],
    'session-artifacts': [
      {
        id: 'session-artifacts:files',
        labelKey: 'businessPreview.session-artifacts.files.label',
        descriptionKey: 'businessPreview.session-artifacts.files.description',
        sample: <SessionArtifactsExample />,
        code: businessExampleCode('SessionArtifactsExample', ''),
      },
    ],
    'session-context-menu': [
      {
        id: 'session-context-menu:recent',
        labelKey: 'businessPreview.session-context-menu.recent.label',
        descriptionKey: 'businessPreview.session-context-menu.recent.description',
        sample: <SessionContextMenuExample />,
        code: businessExampleCode('SessionContextMenuExample', ''),
      },
      {
        id: 'session-context-menu:project',
        labelKey: 'businessPreview.session-context-menu.project.label',
        descriptionKey: 'businessPreview.session-context-menu.project.description',
        sample: <SessionContextMenuExample inProject />,
        code: businessExampleCode('SessionContextMenuExample', 'inProject'),
      },
    ],
    'session-title': [
      {
        id: 'session-title:standard',
        labelKey: 'businessPreview.session-title.standard.label',
        descriptionKey: 'businessPreview.session-title.standard.description',
        sample: <SessionTitleExample />,
        code: businessExampleCode('SessionTitleExample', ''),
      },
      {
        id: 'session-title:long',
        labelKey: 'businessPreview.session-title.long.label',
        descriptionKey: 'businessPreview.session-title.long.description',
        sample: <SessionTitleExample long />,
        code: businessExampleCode('SessionTitleExample', 'long'),
      },
    ],
    sidebar: [
      {
        id: 'sidebar:navigation',
        labelKey: 'businessPreview.sidebar.navigation.label',
        descriptionKey: 'businessPreview.sidebar.navigation.description',
        sample: <SidebarExample />,
        code: businessExampleCode('SidebarExample', ''),
      },
    ],
    'skill-refs': [
      {
        id: 'skill-refs:text',
        labelKey: 'businessPreview.skill-refs.text.label',
        descriptionKey: 'businessPreview.skill-refs.text.description',
        sample: <SkillRefsExample />,
        code: businessExampleCode('SkillRefsExample', ''),
      },
      {
        id: 'skill-refs:card',
        labelKey: 'businessPreview.skill-refs.card.label',
        descriptionKey: 'businessPreview.skill-refs.card.description',
        sample: <SkillRefsExample variant="default" />,
        code: businessExampleCode('SkillRefsExample', 'variant="default"'),
      },
    ],
    'status-strip': [
      {
        id: 'status-strip:running',
        labelKey: 'businessPreview.status-strip.running.label',
        descriptionKey: 'businessPreview.status-strip.running.description',
        sample: <StatusStripExample />,
        code: businessExampleCode('StatusStripExample', ''),
      },
      {
        id: 'status-strip:completed',
        labelKey: 'businessPreview.status-strip.completed.label',
        descriptionKey: 'businessPreview.status-strip.completed.description',
        sample: <StatusStripExample completed />,
        code: businessExampleCode('StatusStripExample', 'completed'),
      },
    ],
    stream: [
      {
        id: 'stream:history',
        labelKey: 'businessPreview.stream.history.label',
        descriptionKey: 'businessPreview.stream.history.description',
        sample: <StreamExample />,
        code: businessExampleCode('StreamExample', ''),
      },
    ],
    'task-monitor': [
      {
        id: 'task-monitor:panel',
        labelKey: 'businessPreview.task-monitor.panel.label',
        descriptionKey: 'businessPreview.task-monitor.panel.description',
        sample: <TaskMonitorExample />,
        code: businessExampleCode('TaskMonitorExample', ''),
      },
    ],
    'workspace-files': [
      {
        id: 'workspace-files:files',
        labelKey: 'businessPreview.workspace-files.files.label',
        descriptionKey: 'businessPreview.workspace-files.files.description',
        sample: <WorkspaceFilesExample />,
        code: businessExampleCode('WorkspaceFilesExample', ''),
      },
    ],
  } as const
  return <BusinessScenes variants={[...variants[kind]]} reference={reference} />
}

function chartY(value: number, max: number): number {
  return chartBaselineY - (value / max) * (chartBaselineY - chartTopY)
}

function chartPoints(key: 'expenses' | 'profit' | 'revenue', max: number): string {
  return monthlyChartData
    .map((item, index) => `${chartPlotLeftX + index * chartPointStep},${chartY(item[key], max)}`)
    .join(' ')
}

function ChartGrid({ ticks, max }: { max: number; ticks: readonly number[] }): React.JSX.Element {
  return (
    <g>
      {ticks.map((tick) => {
        const y = chartY(tick, max)
        return (
          <g key={tick}>
            <line
              className="stroke-[#e5e7eb] [stroke-width:1]"
              x1={chartPlotLeftX}
              x2={chartPlotRightX}
              y1={y}
              y2={y}
            />
            <text className="fill-[#737373] text-xs" textAnchor="end" x={chartAxisLabelX} y={y + 4}>
              {tick}
            </text>
          </g>
        )
      })}
      {monthlyChartData.map((item, index) => (
        <text
          className="fill-[#737373] text-xs"
          key={item.month}
          textAnchor="middle"
          x={chartPlotLeftX + index * chartPointStep}
          y="232"
        >
          {item.month}
        </text>
      ))}
    </g>
  )
}

function ExampleChartLegend({
  items,
}: {
  items: ReadonlyArray<{ color: string; label: string }>
}): React.JSX.Element {
  return (
    <div className="mt-[var(--vds-space-3)] flex justify-center gap-[var(--vds-space-4)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-secondary)]">
      {items.map((item) => (
        <span className="inline-flex items-center gap-[var(--vds-space-2)]" key={item.label}>
          <span className="h-2 w-2 rounded-sm" style={{ background: item.color }} />
          {item.label}
        </span>
      ))}
    </div>
  )
}

function ExampleBarChart(): React.JSX.Element {
  const { t } = useTranslation('examples')
  return (
    <svg
      aria-label={t('chart.barLabel')}
      className="block h-full w-full"
      role="img"
      viewBox={`0 0 ${chartViewBoxWidth} 260`}
    >
      <ChartGrid max={10000} ticks={chartTicks} />
      {monthlyChartData.map((item, index) => {
        const groupX = chartPlotLeftX + index * chartPointStep
        const revenueHeight = chartBaselineY - chartY(item.revenue, 10000)
        const expensesHeight = chartBaselineY - chartY(item.expenses, 10000)
        return (
          <g key={item.month}>
            <rect
              className="fill-[var(--vds-chart-purple)]"
              height={revenueHeight}
              rx="4"
              width="22"
              x={groupX - 18}
              y={chartBaselineY - revenueHeight}
            />
            <rect
              className="fill-[var(--vds-chart-blue)]"
              height={expensesHeight}
              rx="4"
              width="22"
              x={groupX + 8}
              y={chartBaselineY - expensesHeight}
            />
          </g>
        )
      })}
    </svg>
  )
}

function ExampleLineChart(): React.JSX.Element {
  const { t } = useTranslation('examples')
  return (
    <svg
      aria-label={t('chart.lineLabel')}
      className="block h-full w-full"
      role="img"
      viewBox={`0 0 ${chartViewBoxWidth} 260`}
    >
      <ChartGrid max={10000} ticks={chartTicks} />
      <polyline
        className="fill-none stroke-2 [stroke-linecap:round] [stroke-linejoin:round] stroke-[var(--vds-chart-purple)]"
        points={chartPoints('revenue', 10000)}
      />
      <polyline
        className="fill-none stroke-2 [stroke-linecap:round] [stroke-linejoin:round] stroke-[var(--vds-chart-green)]"
        points={chartPoints('profit', 10000)}
      />
    </svg>
  )
}

function ExampleAreaChart(): React.JSX.Element {
  const { t } = useTranslation('examples')
  const expensesPoints = chartPoints('expenses', 12000)
  const revenuePoints = monthlyChartData
    .map(
      (item, index) =>
        `${chartPlotLeftX + index * chartPointStep},${chartY(item.revenue + item.expenses, 12000)}`
    )
    .join(' ')
  return (
    <svg
      aria-label={t('chart.areaLabel')}
      className="block h-full w-full"
      role="img"
      viewBox={`0 0 ${chartViewBoxWidth} 260`}
    >
      <defs>
        <linearGradient id="vds-example-chart-expenses" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="var(--vds-chart-blue)" stopOpacity="0.42" />
          <stop offset="100%" stopColor="var(--vds-chart-blue)" stopOpacity="0.18" />
        </linearGradient>
        <linearGradient id="vds-example-chart-revenue" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="var(--vds-chart-purple)" stopOpacity="0.46" />
          <stop offset="100%" stopColor="var(--vds-chart-purple)" stopOpacity="0.16" />
        </linearGradient>
      </defs>
      <ChartGrid max={12000} ticks={areaChartTicks} />
      <polygon
        className="stroke-0"
        points={`${chartPlotLeftX},${chartBaselineY} ${expensesPoints} ${chartPlotRightX},${chartBaselineY}`}
        style={{ fill: 'url(#vds-example-chart-expenses)' }}
      />
      <polygon
        className="stroke-0"
        points={`${chartPlotLeftX},${chartBaselineY} ${revenuePoints} ${chartPlotRightX},${chartBaselineY}`}
        style={{ fill: 'url(#vds-example-chart-revenue)' }}
      />
      <polyline
        className="fill-none stroke-2 [stroke-linecap:round] [stroke-linejoin:round] stroke-[var(--vds-chart-blue)]"
        points={expensesPoints}
      />
      <polyline
        className="fill-none stroke-2 [stroke-linecap:round] [stroke-linejoin:round] stroke-[var(--vds-chart-purple)]"
        points={revenuePoints}
      />
    </svg>
  )
}

function ToastExampleMessage({
  kind,
}: {
  kind: 'description' | 'longDescription' | 'title' | 'success' | 'error' | 'warning' | 'action'
}): React.JSX.Element {
  const { t } = useTranslation('examples')
  const messages = {
    description: { messageKey: 'toast.description' },
    longDescription: { messageKey: 'toast.longDescription' },
    title: { messageKey: 'toast.title' },
    success: { messageKey: 'alert.success' },
    error: { messageKey: 'alert.error' },
    warning: { messageKey: 'alert.warning' },
    action: { messageKey: 'toast.action' },
  } as const
  return <>{t(messages[kind].messageKey)}</>
}

function FeedbackDialogExample({
  tone,
}: {
  tone: 'info' | 'danger' | 'warning'
}): React.JSX.Element {
  const { t } = useTranslation('examples')
  const labelKey =
    tone === 'info'
      ? 'menus.feedbackInfo'
      : tone === 'danger'
        ? 'menus.feedbackDanger'
        : 'menus.feedbackWarning'
  return (
    <Dialog key={tone} defaultOpen modal={false}>
      <DialogContent
        className="!relative !left-auto !top-auto !transform-none max-w-full"
        tone={tone}
        hideCloseButton
        aria-label={t(labelKey)}
      >
        <DialogHeader>
          <DialogTitle>{t(labelKey)}</DialogTitle>
          <DialogDescription>{t('menus.feedbackDescription')}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant={tone === 'danger' ? 'outline' : 'ghost'}>{t('delete.cancel')}</Button>
          </DialogClose>
          <DialogClose asChild>
            <Button variant={tone === 'danger' ? 'danger' : 'primary'}>
              {tone === 'danger' ? t('delete.confirm') : t('menus.confirm')}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function AlertDialogExample({ tone }: { tone: 'info' | 'warning' | 'danger' }): React.JSX.Element {
  const { t } = useTranslation('examples')
  const label = t(
    tone === 'info'
      ? 'menus.feedbackInfo'
      : tone === 'warning'
        ? 'menus.feedbackWarning'
        : 'menus.feedbackDanger'
  )
  return (
    <Specimen title={label}>
      <AlertDialog defaultOpen>
        <AlertDialogContent
          tone={tone}
          overlayClassName="hidden"
          aria-label={label}
          showCloseButton
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{label}</AlertDialogTitle>
            <AlertDialogDescription>{t('delete.description')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel variant="ghost">{t('delete.cancel')}</AlertDialogCancel>
            <AlertDialogAction>{t('delete.confirm')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Specimen>
  )
}

function ToastExampleControls({
  tone = 'info',
  withAction = false,
}: {
  tone?: 'info' | 'warning' | 'error'
  withAction?: boolean
}): React.JSX.Element | null {
  const { t } = useTranslation('examples')
  const [visible, setVisible] = useState(true)
  const [undone, setUndone] = useState(false)
  if (!visible) return null
  return (
    <ol className="m-0 list-none p-0">
      <Toast
        id="example-toast"
        duration={false}
        tone={tone}
        title={
          undone ? (
            t('toast.undo')
          ) : (
            <ToastExampleMessage
              kind={tone === 'error' ? 'error' : tone === 'warning' ? 'warning' : 'title'}
            />
          )
        }
        description={<ToastExampleMessage kind="description" />}
        closeLabel={t('interaction.closeToast')}
        onDismiss={() => setVisible(false)}
        action={
          withAction ? (
            <Button size="sm" variant="secondary" onClick={() => setUndone(true)}>
              {t('toast.undo')}
            </Button>
          ) : undefined
        }
      />
    </ol>
  )
}

function SheetDrawerExample(): React.JSX.Element {
  const { t } = useTranslation('examples')
  return (
    <div className="grid gap-[var(--vds-space-3)]">
      <Sheet>
        <SheetTrigger>{t('sheet.open')}</SheetTrigger>
        <SheetOverlay />
        <SheetContent modal side="right">
          <SheetHeader>
            <SheetTitle>{t('sheet.detail')}</SheetTitle>
            <SheetDescription>{t('sheet.description')}</SheetDescription>
          </SheetHeader>
          <div>{t('sheet.content')}</div>
          <SheetFooter>
            <SheetClose>{t('sheet.close')}</SheetClose>
          </SheetFooter>
        </SheetContent>
      </Sheet>
      <Drawer>
        <DrawerTrigger>{t('sheet.openDrawer')}</DrawerTrigger>
        <DrawerOverlay />
        <DrawerContent modal direction="bottom">
          <DrawerHeader>
            <DrawerTitle>{t('sheet.drawer')}</DrawerTitle>
            <DrawerDescription>{t('sheet.semantics')}</DrawerDescription>
          </DrawerHeader>
          <DrawerFooter>
            <DrawerClose>{t('sheet.close')}</DrawerClose>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>
    </div>
  )
}

export function ComponentsPage({
  onExitPreview,
}: { onExitPreview?: () => void } = {}): React.JSX.Element {
  const [resizeOffset, setResizeOffset] = useState(0)
  const portalDocument = usePortalDocument()
  const { state, act } = useApp()
  const { t } = useTranslation('examples')
  const externalNavigation = useContext(ExampleNavigationContext)
  const chartExampleConfig = {
    expenses: {
      color: 'var(--vds-chart-blue)',
      label: t('chart.expenses'),
    },
    profit: {
      color: 'var(--vds-chart-green)',
      label: t('chart.profit'),
    },
    desktop: {
      color: 'var(--vds-brand-6)',
      label: t('chart.desktop'),
    },
    revenue: {
      color: 'var(--vds-chart-purple)',
      label: t('chart.revenue'),
    },
  }
  const [activeExample, setActiveExample] = useState<string>(
    externalNavigation?.initialExample ?? 'conversation-messages'
  )
  const rememberedExamples = useRef<Record<string, string>>({})
  const category = externalNavigation?.category
  const initialExample = externalNavigation?.initialExample
  useEffect(() => {
    if (category && initialExample)
      setActiveExample(rememberedExamples.current[category] ?? initialExample)
  }, [category, initialExample])
  const selectExample = (id: string): void => {
    if (category) rememberedExamples.current[category] = id
    externalNavigation?.onSelect?.(id)
    setActiveExample(id)
  }
  const researchKind =
    activeExample === 'conversation-results'
      ? 'results'
      : activeExample === 'conversation-review'
        ? 'review'
        : undefined
  const selectedConversationEntry = conversationEntries.find((item) => item.id === activeExample)
  const officialPreview =
    selectedConversationEntry && 'preview' in selectedConversationEntry
      ? selectedConversationEntry.preview
      : undefined
  const selectedOfficialEntry = officialEntries.find(
    (item) => item.id === activeExample || (!researchKind && item.name === officialPreview)
  )
  const selectedOpenUIEntry =
    openUIEntries.find((item) => item.id === activeExample) ??
    (activeExample === 'conversation-openui' ? openUIEntries[0] : undefined)
  const [floatingToolbarOffset, setFloatingToolbarOffset] = useState({ x: 0, y: 0 })
  const [openMenuGroup, setOpenMenuGroup] = useState<ComponentMenuGroupId | null>('conversation')
  const [avatarSize, setAvatarSize] = useState<'sm' | 'md' | 'lg'>('md')
  const [checkboxSize, setCheckboxSize] = useState<'small' | 'medium'>('medium')
  const [navigationTabsValue, setNavigationTabsValue] = useState('library')
  const [navigationTabsItems, setNavigationTabsItems] = useState(navigationTabSeedItems)
  const reorderNavigationTabs = (ids: string[]): void => {
    setNavigationTabsItems((items) => ids.flatMap((id) => items.filter((item) => item.id === id)))
  }
  const [basicCollapsibleOpen, setBasicCollapsibleOpen] = useState(false)
  const [contextBookmarked, setContextBookmarked] = useState(false)
  const [contextStarred, setContextStarred] = useState(true)
  const [commandDialogOpen, setCommandDialogOpen] = useState(false)
  const [showBookmarks, setShowBookmarks] = useState(true)
  const [showUrls, setShowUrls] = useState(false)
  const [menubarTheme, setMenubarTheme] = useState('auto')
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [togglePressed, setTogglePressed] = useState(false)
  const [textFormatting, setTextFormatting] = useState<string[]>([])
  const [alignment, setAlignment] = useState('left')
  const [otpValue, setOtpValue] = useState('135')
  const [sliderVolume, setSliderVolume] = useState([34])
  const [sliderPrice, setSliderPrice] = useState([21, 75])
  const [themePreview, setThemePreview] = useState<Exclude<Theme, 'system'>>('light')
  const activeExampleCode = researchKind
    ? researchExampleSource
    : activeExample.startsWith('markdown-')
      ? markdownExampleSource
      : ['conversation-tools', 'conversation-plan', 'conversation-exceptions'].includes(
            activeExample
          )
        ? processingExampleSource
        : activeExample === 'conversation-approval' || activeExample === 'conversation-confirmation'
          ? confirmationExampleSource
          : activeExample === 'conversation-artifact-files' ||
              activeExample === 'conversation-artifact-images'
            ? artifactExampleSource
            : activeExample === 'conversation-citation-sources' ||
                activeExample === 'conversation-citation-markers'
              ? citationExampleSource
              : activeExample === 'alert'
                ? `${inlineAlertExampleSource}\n\n${extractSectionCode(componentsPageSource, activeExample)}`
                : extractSectionCode(componentsPageSource, activeExample)
  const sceneExample =
    ['attachments', 'image-preview', 'markdown', 'transition-progress'].includes(activeExample) ||
    [
      'alert',
      'carousel',
      'chart',
      'collapsible',
      'command',
      'context-menu',
      'dialog',
      'dropdown-menu',
      'hover-card',
      'menubar',
      'popover',
      'resizable',
      'toggle-group',
      'tooltip',
      'toast',
      'sheet-drawer',
      'badge',
      'tag',
      'page',
      'card',
    ].includes(activeExample) ||
    [
      'label-form',
      'alert-dialog',
      'progress-avatar',
      'calendar',
      'empty-copy',
      'ellipsis-text',
      'loading-overlay',
      'table-pagination',
      'aspect-breadcrumb',
      'tabs',
      'accordion',
      'scroll-area',
      'navigation-menu',
      'navigation-tabs',
      'floating-toolbar',
      'divider',
      'loading',
    ].includes(activeExample) ||
    ['input', 'slider', 'input-otp', 'switch', 'checkbox', 'radio', 'textarea', 'select'].includes(
      activeExample
    ) ||
    businessMenuItems.some((item) => item.id === activeExample) ||
    ['session-artifacts', 'stream'].includes(activeExample) ||
    Boolean(researchKind) ||
    activeExample.startsWith('markdown-') ||
    [
      'button',
      'icon-button',
      'link',
      'icon-font',
      'theme',
      'token-swatches',
      'conversation-messages',
      'conversation-clarify',
      'conversation-clarification',
      'conversation-tools',
      'conversation-plan',
      'conversation-exceptions',
      'conversation-images',
      'conversation-files',
      'conversation-context',
      'conversation-artifact-files',
      'conversation-artifact-images',
      'conversation-citation-sources',
      'conversation-citation-markers',
    ].includes(activeExample)
  const sceneReference: SceneReference | undefined = externalNavigation?.renderReference
    ? (selected, code) => externalNavigation.renderReference!(activeExample, selected, code)
    : undefined
  const closeNavigationTab = (id: string): void => {
    setNavigationTabsItems((items) => items.filter((item) => item.id !== id))
    if (navigationTabsValue === id) {
      setNavigationTabsValue('overview')
    }
  }
  const localizedNavigationTabsItems = navigationTabsItems.map((item) => ({
    id: item.id,
    sizing: item.sizing,
    label: navigationTabLabel(item.id, t),
  }))

  useThemeEffect(externalNavigation ? state.theme : themePreview)

  const sample = (id: string): ReactNode => {
    if (id === 'badge' || id === 'tag')
      return (
        <div className="flex min-w-0 items-center">
          <CoreExample id={id} />
        </div>
      )
    if (id === 'alert-dialog') return <AlertDialogExample tone="info" />
    if (id === 'dialog') return <FeedbackDialogExample tone="info" />
    if (Object.hasOwn(GENERAL_SCENES, id)) {
      const kind = id as GeneralKind
      return <GeneralSample kind={kind} scene={GENERAL_SCENES[kind][0]} />
    }
    if (id === 'button')
      return (
        <div className="flex">
          <Button>{t('buttonPreview.actions.save')}</Button>
        </div>
      )
    if (id === 'conversation-results' || id === 'conversation-review')
      return <ResearchSample kind={id === 'conversation-results' ? 'results' : 'review'} />
    const markdown = markdownTypes.find((item) => `markdown-${item.id}` === id)
    if (markdown) return <MarkdownSample kind={markdown.id} />
    const entry = conversationEntries.find((item) => item.id === id)
    const officialName =
      (entry && 'preview' in entry ? entry.preview : undefined) ??
      officialEntries.find((item) => item.id === id)?.name
    if (officialName) return <OfficialCore name={officialName} />
    const examples: Record<string, ReactNode> = {
      'account-panel': <AccountPanelExample />,
      chrome: <ChromeExample />,
      composer: <Composer surface="assistant" />,
      feedback: <Feedback phone="" sessionId="business-preview" onClose={() => undefined} />,
      'file-context-menu': <FileContextMenuExample />,
      'model-menu': <ModelMenu />,
      'project-form': (
        <ProjectForm
          target={{ mode: 'edit', project: localizedBusinessPreviewProject(t) }}
          onClose={() => undefined}
          onDone={async () => undefined}
        />
      ),
      'research-context': <ResearchContext />,
      'session-artifacts': <SessionArtifacts />,
      'session-context-menu': <SessionContextMenuExample />,
      'session-title': (
        <SessionTitleEditor
          node={{
            ...businessPreviewSessionNode,
            title: t('business.seed.sessionTitle'),
            timeLabel: t('business.seed.now'),
          }}
        />
      ),
      sidebar: <Sidebar />,
      'skill-refs': <ComposerSkillRefs refs={[]} onRemove={() => undefined} />,
      'status-strip': <StatusStrip />,
      stream: <Message text={t('conversation.messageAnswer')} />,
      'task-monitor': <TaskMonitor onToggle={() => undefined} />,
      'workspace-files': <WorkspaceFiles />,
      'image-preview': <ImagePreviewExample />,
      attachments: <AttachmentsExample filesOnly />,
      'conversation-messages': <Message text={t('conversation.sampleText')} />,
      'conversation-plan': <ConversationMaterialExample material="plan" compact />,
      'conversation-exceptions': <ProcessingSample kind="exceptions" scene="info" />,
      'conversation-citation-sources': <CitationSample kind="sources" />,
      'conversation-citation-markers': <CitationSample kind="markers" />,
      'conversation-artifact-files': <ArtifactSample kind="files" />,
      'conversation-artifact-images': <ArtifactSample kind="images" />,
      'conversation-images': <AttachmentsExample imagesOnly scene="before" />,
      'conversation-files': <AttachmentsExample filesOnly scene="before" />,
      'conversation-context': <AttachmentsExample referencesOnly scene="before" />,
      'conversation-clarify': <ConversationMaterialExample material="clarification" compact />,
      'conversation-openui': <OpenUIPreview name={openUIEntries[0].name} />,
      chart: <ExampleBarChart />,
      toast: <ToastExampleControls />,
      'sheet-drawer': <SheetDrawerExample />,
    }
    return (
      <CoreExample
        key={id}
        id={id}
        fallback={examples[id] ?? <EmptyState title={t('prototype.unbuilt')} />}
      />
    )
  }
  if (
    externalNavigation?.renderOverview &&
    (activeExample === 'category-overview' || activeExample === 'prototype-overview')
  )
    return <>{externalNavigation.renderOverview(selectExample, sample)}</>
  const selectedLabel = [
    ...conversationEntries,
    ...exampleMenuItems,
    ...primitiveMenuItems,
    ...businessMenuItems,
  ].find((item) => item.id === activeExample)?.labelKey
  const coreName = selectedOfficialEntry?.name
  const sampleCode = coreName
    ? `<${coreName}\n  {...${JSON.stringify(officialCoreData(coreName), null, 2)}}\n/>`
    : coreCode(activeExample) || activeExampleCode

  return (
    <main className={examplesPageClassName}>
      {externalNavigation?.renderToolbar ? (
        <div className="mb-[var(--vds-space-5)]">
          {externalNavigation.renderToolbar(activeExample, selectExample)}
        </div>
      ) : (
        <header className="mb-[var(--vds-space-6)] flex flex-wrap items-center justify-between gap-[var(--vds-space-4)]">
          <div className="grid gap-[var(--vds-space-2)]">
            <h1 className="m-0 text-[length:var(--vds-font-headline)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-headline)]">
              {externalNavigation?.heading ?? t('title')}
            </h1>
            <p className="m-0 text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] text-[var(--vds-text-secondary)]">
              {externalNavigation?.title ?? t('subtitle')}
            </p>
            {!externalNavigation && (
              <ToggleGroup
                aria-label={t('language')}
                allowEmpty={false}
                type="single"
                value={state.lang}
                onValueChange={(value) => {
                  if (value === 'zh' || value === 'en') act.setLang(value)
                }}
              >
                <ToggleGroupItem value="zh">{t('chinese')}</ToggleGroupItem>
                <ToggleGroupItem value="en">{t('english')}</ToggleGroupItem>
              </ToggleGroup>
            )}
          </div>
          {!externalNavigation && (
            <div className="grid w-full gap-[var(--vds-space-2)] sm:w-40">
              <Label htmlFor="theme-preview-mode">{t('theme.preview')}</Label>
              <Select
                value={themePreview}
                onValueChange={(value) => setThemePreview(value === 'dark' ? 'dark' : 'light')}
              >
                <SelectTrigger id="theme-preview-mode">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="light">{t('theme.light')}</SelectItem>
                  <SelectItem value="dark">{t('theme.dark')}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
        </header>
      )}

      <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_minmax(0,3fr)] items-start gap-[var(--vds-space-5)]">
        <aside
          className="sticky top-[var(--vds-space-6)] grid max-h-full min-h-0 min-w-0 grid-rows-[auto_minmax(0,1fr)] gap-[var(--vds-space-3)] self-stretch overflow-hidden rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)] bg-[var(--vds-bg-white-default)] p-[var(--vds-space-3)] shadow-[var(--vds-shadow-1-center)]"
          aria-label={t('shell.menu')}
        >
          <div className="px-[var(--vds-space-2)] text-[13px] font-[var(--vds-fw-medium)] uppercase leading-[var(--vds-lh-caption)] text-[var(--vds-text-secondary)]">
            {externalNavigation?.title ?? t('shell.menu')}
          </div>
          <nav className="grid min-h-0 content-start gap-[var(--vds-space-2)] overflow-auto pr-[var(--vds-space-1)]">
            {externalNavigation
              ? externalNavigation.renderDirectory(activeExample, selectExample)
              : componentMenuGroups.map((group) => (
                  <ComponentMenuGroup
                    activeExample={activeExample}
                    group={group}
                    key={group.id}
                    onOpenChange={(open) => setOpenMenuGroup(open ? group.id : null)}
                    onSelect={setActiveExample}
                    open={openMenuGroup === group.id}
                  />
                ))}
          </nav>
        </aside>

        <ScrollArea
          overlay
          className="h-full min-h-0 min-w-0"
          viewportClassName={
            !externalNavigation && (selectedOfficialEntry || selectedOpenUIEntry)
              ? 'h-full min-h-0 !overflow-hidden'
              : 'h-full min-h-0'
          }
          aria-label={t('shell.preview')}
        >
          <Showcase
            key={activeExample}
            previewOnly={
              sceneExample ||
              activeExample === 'conversation-approval' ||
              activeExample === 'conversation-confirmation'
            }
            title={selectedLabel ? t(selectedLabel) : activeExample}
            description={externalNavigation?.description?.(activeExample) ?? ''}
            descriptionClassName={
              activeExample === 'conversation-approval' ||
              activeExample === 'conversation-confirmation'
                ? '!text-[length:var(--vds-font-body-lv2)] !leading-[var(--vds-lh-body-lv2)] !text-[var(--vds-text-primary)]'
                : undefined
            }
            sample={sample(activeExample)}
            code={sampleCode}
            usageLabel={externalNavigation?.usageLabel ?? t('shell.preview')}
            reference={externalNavigation?.renderReference?.(activeExample, undefined, sampleCode)}
            usageReference={
              externalNavigation?.renderReference &&
              !sceneExample &&
              activeExample !== 'conversation-approval' &&
              activeExample !== 'conversation-confirmation'
                ? (selected) =>
                    externalNavigation.renderReference!(activeExample, selected, activeExampleCode)
                : undefined
            }
            writeCode={externalNavigation?.writeCode}
          >
            <div
              className={
                selectedOfficialEntry || selectedOpenUIEntry
                  ? 'flex h-[700px] min-h-0 min-w-0 flex-col'
                  : 'mb-[var(--vds-space-4)] grid min-h-0 grid-cols-[minmax(0,1fr)] gap-[var(--vds-space-4)]'
              }
            >
              {selectedOfficialEntry && (
                <OfficialPreview name={selectedOfficialEntry.name} onOpened={onExitPreview} />
              )}
              {selectedOpenUIEntry && (
                <OpenUIPreview key={selectedOpenUIEntry.name} name={selectedOpenUIEntry.name} />
              )}
              {selectedConversationEntry?.status === 'unbuilt' && (
                <section
                  className={exampleSectionClass(activeExample, activeExample)}
                  data-testid="conversation-unbuilt"
                >
                  <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] text-[var(--vds-text-primary)]">
                    {t(selectedConversationEntry.labelKey)}
                  </h2>
                  <EmptyState
                    title={t('prototype.unbuilt')}
                    description={t('prototype.unbuiltDescription')}
                  />
                </section>
              )}
              {activeExample === 'conversation-plugin-installation' && (
                <section
                  id="conversation-plugin-installation"
                  className={exampleSectionClass('conversation-plugin-installation', activeExample)}
                >
                  <h2>{t('conversation.pluginInstallation')}</h2>
                  <p>{t('conversation.pluginInstallationDescription')}</p>
                  <PluginInstallationCard
                    report={{
                      valid: true,
                      sha256: '',
                      descriptor: {
                        id: 'example-plugin',
                        version: '1.0.0',
                        capabilities: [],
                        components: [{ id: 'example', preview: 'preview.json', actions: [] }],
                      },
                      issues: [],
                      dependencies: {},
                    }}
                    status="pending"
                    done={false}
                    busy={false}
                    working={false}
                    onAction={() => undefined}
                  />
                </section>
              )}
              {(activeExample === 'conversation-approval' ||
                activeExample === 'conversation-confirmation') && (
                <section
                  id={activeExample}
                  className={exampleSectionClass(activeExample, activeExample)}
                >
                  <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] text-[var(--vds-text-primary)]">
                    {t('conversation.approval')}
                  </h2>
                  <ConfirmationExample
                    reference={
                      externalNavigation?.renderReference
                        ? (selected, code) =>
                            externalNavigation.renderReference!(
                              activeExample,
                              selected,
                              code ?? activeExampleCode
                            )
                        : undefined
                    }
                  />
                </section>
              )}
              {researchKind && (
                <section
                  id={activeExample}
                  className={exampleSectionClass(activeExample, activeExample)}
                >
                  <ResearchScenes kind={researchKind} reference={sceneReference} />
                </section>
              )}
              {markdownTypes.map((item) => {
                const id = `markdown-${item.id}`
                return activeExample === id ? (
                  <section key={id} id={id} className={exampleSectionClass(id, activeExample)}>
                    <MarkdownScenes kind={item.id} reference={sceneReference} />
                  </section>
                ) : null
              })}
              {(['tools', 'plan', 'exceptions'] as const).map((kind) => {
                const id = `conversation-${kind}`
                return activeExample === id ? (
                  <section key={id} id={id} className={exampleSectionClass(id, activeExample)}>
                    <ProcessingScenes
                      kind={kind}
                      reference={sceneReference}
                      renderMaterial={(material, scene) => (
                        <ConversationMaterialExample
                          material={material}
                          compact
                          initialState={scene}
                        />
                      )}
                    />
                  </section>
                ) : null
              })}
              {(['sources', 'markers'] as const).map((kind) => {
                const id = `conversation-citation-${kind}`
                return activeExample === id ? (
                  <section key={id} id={id} className={exampleSectionClass(id, activeExample)}>
                    <CitationScenes kind={kind} reference={sceneReference} />
                  </section>
                ) : null
              })}
              {(['files', 'images'] as const).map((kind) => {
                const id = `conversation-artifact-${kind}`
                return activeExample === id ? (
                  <section key={id} id={id} className={exampleSectionClass(id, activeExample)}>
                    <ArtifactScenes kind={kind} reference={sceneReference} />
                  </section>
                ) : null
              })}
              {(['images', 'files', 'context'] as const).map((kind) => {
                const id = `conversation-${kind}`
                return activeExample === id ? (
                  <section key={id} id={id} className={exampleSectionClass(id, activeExample)}>
                    <AttachmentScenes kind={kind} reference={sceneReference} />
                  </section>
                ) : null
              })}
              {(Object.keys(conversationStates) as ConversationMaterial[]).map((material) => {
                const id = `conversation-${material}`
                const selected =
                  activeExample === id || activeExample === conversationMaterialAliases[material]
                return material !== 'context' &&
                  material !== 'tools' &&
                  material !== 'plan' &&
                  selected ? (
                  <section
                    key={activeExample}
                    id={activeExample}
                    className={exampleSectionClass(activeExample, activeExample)}
                  >
                    <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] text-[var(--vds-text-primary)]">
                      {t(selectedConversationEntry?.labelKey ?? conversationLabels[material])}
                    </h2>
                    {material === 'messages' || material === 'clarification' ? (
                      <ConversationMaterialScenes material={material} reference={sceneReference} />
                    ) : (
                      <ConversationMaterialExample material={material} />
                    )}
                  </section>
                ) : null
              })}
              <section
                className={exampleSectionClass('account-panel', activeExample)}
                id="account-panel"
              >
                <h2>{t('menu.account-panel')}</h2>
                {activeExample === 'account-panel' && (
                  <BusinessMaterialScenes kind="account-panel" reference={sceneReference} />
                )}
              </section>

              <section className={exampleSectionClass('chrome', activeExample)} id="chrome">
                <h2>{t('menu.chrome')}</h2>
                {activeExample === 'chrome' && (
                  <BusinessMaterialScenes kind="chrome" reference={sceneReference} />
                )}
              </section>

              <section className={exampleSectionClass('composer', activeExample)} id="composer">
                <h2>{t('menu.composer')}</h2>
                {activeExample === 'composer' && (
                  <BusinessMaterialScenes kind="composer" reference={sceneReference} />
                )}
              </section>

              <section className={exampleSectionClass('feedback', activeExample)} id="feedback">
                <h2>{t('menu.feedback')}</h2>
                {activeExample === 'feedback' && (
                  <BusinessMaterialScenes kind="feedback" reference={sceneReference} />
                )}
              </section>

              <section
                className={exampleSectionClass('file-context-menu', activeExample)}
                id="file-context-menu"
              >
                <h2>{t('menu.file-context-menu')}</h2>
                {activeExample === 'file-context-menu' && (
                  <BusinessMaterialScenes kind="file-context-menu" reference={sceneReference} />
                )}
              </section>

              <section className={exampleSectionClass('model-menu', activeExample)} id="model-menu">
                <h2>{t('menu.model-menu')}</h2>
                {activeExample === 'model-menu' && (
                  <BusinessMaterialScenes kind="model-menu" reference={sceneReference} />
                )}
              </section>

              <section
                className={exampleSectionClass('project-form', activeExample)}
                id="project-form"
              >
                <h2>{t('menu.project-form')}</h2>
                {activeExample === 'project-form' && (
                  <BusinessMaterialScenes kind="project-form" reference={sceneReference} />
                )}
              </section>

              <section
                className={exampleSectionClass('research-context', activeExample)}
                id="research-context"
              >
                <h2>{t('menu.research-context')}</h2>
                {activeExample === 'research-context' && (
                  <BusinessMaterialScenes kind="research-context" reference={sceneReference} />
                )}
              </section>

              <section
                className={exampleSectionClass('session-artifacts', activeExample)}
                id="session-artifacts"
              >
                <h2>{t('menu.session-artifacts')}</h2>
                {activeExample === 'session-artifacts' && (
                  <BusinessMaterialScenes kind="session-artifacts" reference={sceneReference} />
                )}
              </section>

              <section
                className={exampleSectionClass('session-context-menu', activeExample)}
                id="session-context-menu"
              >
                <h2>{t('menu.session-context-menu')}</h2>
                {activeExample === 'session-context-menu' && (
                  <BusinessMaterialScenes kind="session-context-menu" reference={sceneReference} />
                )}
              </section>

              <section
                className={exampleSectionClass('session-title', activeExample)}
                id="session-title"
              >
                <h2>{t('menu.session-title')}</h2>
                {activeExample === 'session-title' && (
                  <BusinessMaterialScenes kind="session-title" reference={sceneReference} />
                )}
              </section>

              <section className={exampleSectionClass('sidebar', activeExample)} id="sidebar">
                <h2>{t('menu.sidebar')}</h2>
                {activeExample === 'sidebar' && (
                  <BusinessMaterialScenes kind="sidebar" reference={sceneReference} />
                )}
              </section>

              <section className={exampleSectionClass('skill-refs', activeExample)} id="skill-refs">
                <h2>{t('menu.skill-refs')}</h2>
                {activeExample === 'skill-refs' && (
                  <BusinessMaterialScenes kind="skill-refs" reference={sceneReference} />
                )}
              </section>

              <section
                className={exampleSectionClass('status-strip', activeExample)}
                id="status-strip"
              >
                <h2>{t('menu.status-strip')}</h2>
                {activeExample === 'status-strip' && (
                  <BusinessMaterialScenes kind="status-strip" reference={sceneReference} />
                )}
              </section>

              <section className={exampleSectionClass('stream', activeExample)} id="stream">
                <h2>{t('menu.stream')}</h2>
                {activeExample === 'stream' && (
                  <BusinessMaterialScenes kind="stream" reference={sceneReference} />
                )}
              </section>

              <section
                className={exampleSectionClass('task-monitor', activeExample)}
                id="task-monitor"
              >
                <h2>{t('menu.task-monitor')}</h2>
                {activeExample === 'task-monitor' && (
                  <BusinessMaterialScenes kind="task-monitor" reference={sceneReference} />
                )}
              </section>

              <section
                className={exampleSectionClass('workspace-files', activeExample)}
                id="workspace-files"
              >
                <h2>{t('menu.workspace-files')}</h2>
                {activeExample === 'workspace-files' && (
                  <BusinessMaterialScenes kind="workspace-files" reference={sceneReference} />
                )}
              </section>

              <section
                className={exampleSectionClass('attachments', activeExample)}
                id="attachments"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Attachments
                </h2>
                {activeExample === 'attachments' && (
                  <AtomicScenes
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'attachments:0',
                        labelKey: 'atomicPreview.attachments.v0.label',
                        descriptionKey: 'atomicPreview.attachments.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:attachments:0:start */}
                            <AttachmentsExample imagesOnly />
                            {/* atomic:attachments:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'attachments:1',
                        labelKey: 'atomicPreview.attachments.v1.label',
                        descriptionKey: 'atomicPreview.attachments.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:attachments:1:start */}
                            <AttachmentsExample filesOnly />
                            {/* atomic:attachments:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'attachments:2',
                        labelKey: 'atomicPreview.attachments.v2.label',
                        descriptionKey: 'atomicPreview.attachments.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:attachments:2:start */}
                            <AttachmentsExample referencesOnly />
                            {/* atomic:attachments:2:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('icon-font', activeExample)} id="icon-font">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  IconFont
                </h2>
                {activeExample === 'icon-font' && (
                  <GeneralScenes kind="icon-font" reference={sceneReference} />
                )}
              </section>

              <section
                className={exampleSectionClass('image-preview', activeExample)}
                id="image-preview"
              >
                {activeExample === 'image-preview' && (
                  <AtomicScenes
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'image-preview:0',
                        labelKey: 'atomicPreview.image-preview.v0.label',
                        descriptionKey: 'atomicPreview.image-preview.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:image-preview:0:start */}
                            <ImagePreviewExample />
                            {/* atomic:image-preview:0:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('markdown', activeExample)} id="markdown">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Markdown
                </h2>
                {activeExample === 'markdown' && (
                  <AtomicScenes
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'markdown:0',
                        labelKey: 'atomicPreview.markdown.v0.label',
                        descriptionKey: 'atomicPreview.markdown.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:markdown:0:start */}
                            <div className="grid gap-[var(--vds-space-3)]">
                              <Markdown
                                className="rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)] bg-[var(--vds-surface-muted)] p-[var(--vds-space-4)]"
                                orderedLists
                                texMath
                                text={t('business.seed.markdown')}
                              />
                            </div>
                            {/* atomic:markdown:0:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section
                className={exampleSectionClass('transition-progress', activeExample)}
                id="transition-progress"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Progress
                </h2>
                {activeExample === 'transition-progress' && (
                  <AtomicScenes
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'transition-progress:0',
                        labelKey: 'atomicPreview.transition-progress.v0.label',
                        descriptionKey: 'atomicPreview.transition-progress.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:transition-progress:0:start */}
                            <div className="grid min-h-[280px] min-w-0 overflow-hidden rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)]">
                              <TransitionProgress
                                detail={t('transition.connecting')}
                                surface="conversation"
                                title={t('transition.restoring')}
                              />
                            </div>
                            {/* atomic:transition-progress:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'transition-progress:1',
                        labelKey: 'atomicPreview.transition-progress.v1.label',
                        descriptionKey: 'atomicPreview.transition-progress.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:transition-progress:1:start */}
                            <div className="grid min-h-[280px] min-w-0 overflow-hidden rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)]">
                              <TransitionProgress
                                detail={t('transition.preparing')}
                                surface="workspace"
                                title={t('transition.creating')}
                              />
                            </div>
                            {/* atomic:transition-progress:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'transition-progress:2',
                        labelKey: 'atomicPreview.transition-progress.v2.label',
                        descriptionKey: 'atomicPreview.transition-progress.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:transition-progress:2:start */}
                            <div className="grid min-h-[280px] min-w-0 overflow-hidden rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)]">
                              <TransitionProgress
                                actionLabel={t('transition.reload')}
                                detail={t('transition.errorDescription')}
                                error
                                onAction={() => undefined}
                                surface="conversation"
                                title={t('transition.errorTitle')}
                              />
                            </div>
                            {/* atomic:transition-progress:2:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'transition-progress:3',
                        labelKey: 'atomicPreview.transition-progress.v3.label',
                        descriptionKey: 'atomicPreview.transition-progress.v3.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:transition-progress:3:start */}
                            <Button aria-busy="true" className="w-max" disabled loading size="sm">
                              {t('transition.sending')}
                            </Button>
                            {/* atomic:transition-progress:3:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('label-form', activeExample)} id="label-form">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Label and Form
                </h2>
                {activeExample === 'label-form' && (
                  <AtomicScenes
                    sampleClassName="grid gap-[var(--vds-space-3)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'label-form:0',
                        labelKey: 'atomicPreview.label-form.v0.label',
                        descriptionKey: 'atomicPreview.label-form.v0.description',
                        sample: (
                          <>
                            {/* atomic:label-form:0:start */}
                            <Label htmlFor="components-label-required" required>
                              {t('form.required')}
                            </Label>
                            {/* atomic:label-form:0:end */}
                          </>
                        ),
                      },
                      {
                        id: 'label-form:1',
                        labelKey: 'atomicPreview.label-form.v1.label',
                        descriptionKey: 'atomicPreview.label-form.v1.description',
                        sample: (
                          <>
                            {/* atomic:label-form:1:start */}
                            <Label disabled htmlFor="components-label-optional" optional>
                              {t('form.optionalDisabled')}
                            </Label>
                            {/* atomic:label-form:1:end */}
                          </>
                        ),
                      },
                      {
                        id: 'label-form:2',
                        labelKey: 'atomicPreview.label-form.v2.label',
                        descriptionKey: 'atomicPreview.label-form.v2.description',
                        sample: (
                          <>
                            {/* atomic:label-form:2:start */}
                            <FormField>
                              <FormLabel variant="display">{t('form.displayLabel')}</FormLabel>
                              <FormControl>
                                <Input defaultValue={t('form.displayValue')} readOnly />
                              </FormControl>
                            </FormField>
                            {/* atomic:label-form:2:end */}
                          </>
                        ),
                      },
                      {
                        id: 'label-form:3',
                        labelKey: 'atomicPreview.label-form.v3.label',
                        descriptionKey: 'atomicPreview.label-form.v3.description',
                        sample: (
                          <>
                            {/* atomic:label-form:3:start */}
                            <Input
                              label={t('form.simpleLabel')}
                              labelVariant="display"
                              placeholder={t('form.placeholder')}
                            />
                            {/* atomic:label-form:3:end */}
                          </>
                        ),
                      },
                      {
                        id: 'label-form:4',
                        labelKey: 'atomicPreview.label-form.v4.label',
                        descriptionKey: 'atomicPreview.label-form.v4.description',
                        sample: (
                          <>
                            {/* atomic:label-form:4:start */}
                            <Input
                              label={t('form.simpleLabel')}
                              placeholder={t('form.placeholder')}
                              startContent={<Tag>{t('form.displayValue')}</Tag>}
                            />
                            {/* atomic:label-form:4:end */}
                          </>
                        ),
                      },
                      {
                        id: 'label-form:5',
                        labelKey: 'atomicPreview.label-form.v5.label',
                        descriptionKey: 'atomicPreview.label-form.v5.description',
                        sample: (
                          <>
                            {/* atomic:label-form:5:start */}
                            <FormField>
                              <FormLabel required>{t('form.name')}</FormLabel>
                              <FormControl invalid>
                                <Input placeholder={t('form.placeholder')} />
                              </FormControl>
                              <FormDescription>{t('form.description')}</FormDescription>
                              <FormMessage>{t('form.error')}</FormMessage>
                            </FormField>
                            {/* atomic:label-form:5:end */}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('alert', activeExample)} id="alert">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Alert
                </h2>
                {activeExample === 'alert' && (
                  <AtomicScenes
                    sampleClassName="grid gap-[var(--vds-space-3)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'alert:0',
                        labelKey: 'atomicPreview.alert.v0.label',
                        descriptionKey: 'atomicPreview.alert.v0.description',
                        sample: (
                          <>
                            {/* atomic:alert:0:start */}
                            <Alert
                              tone="info"
                              title={t('atomicPreview.alert.v0.label')}
                              description={t('alert.description')}
                            />
                            {/* atomic:alert:0:end */}
                          </>
                        ),
                      },
                      {
                        id: 'alert:1',
                        labelKey: 'atomicPreview.alert.v1.label',
                        descriptionKey: 'atomicPreview.alert.v1.description',
                        sample: (
                          <>
                            {/* atomic:alert:1:start */}
                            <Alert
                              tone="warning"
                              title={t('atomicPreview.alert.v1.label')}
                              description={t('alert.description')}
                            />
                            {/* atomic:alert:1:end */}
                          </>
                        ),
                      },
                      {
                        id: 'alert:2',
                        labelKey: 'atomicPreview.alert.v2.label',
                        descriptionKey: 'atomicPreview.alert.v2.description',
                        sample: (
                          <>
                            {/* atomic:alert:2:start */}
                            <Alert
                              tone="error"
                              title={t('atomicPreview.alert.v2.label')}
                              description={t('alert.description')}
                            />
                            {/* atomic:alert:2:end */}
                          </>
                        ),
                      },
                      {
                        id: 'alert:3',
                        labelKey: 'atomicPreview.alert.v3.label',
                        descriptionKey: 'atomicPreview.alert.v3.description',
                        sample: (
                          <>
                            {/* atomic:alert:3:start */}
                            <Alert
                              tone="info"
                              title={t('alerts.recoverTitle')}
                              description={t('alerts.recoverDescription')}
                              action={
                                <>
                                  <Button size="sm" variant="ghost">
                                    {t('alerts.restore')}
                                  </Button>
                                  <Button size="sm" variant="outline">
                                    {t('alerts.ignore')}
                                  </Button>
                                </>
                              }
                            />
                            {/* atomic:alert:3:end */}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section
                className={exampleSectionClass('alert-dialog', activeExample)}
                id="alert-dialog"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  AlertDialog
                </h2>
                {activeExample === 'alert-dialog' && (
                  <AtomicScenes
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'alert-dialog:0',
                        labelKey: 'atomicPreview.alert-dialog.v0.label',
                        descriptionKey: 'atomicPreview.alert-dialog.v0.description',
                        sample: (
                          <>
                            {/* atomic:alert-dialog:0:start */}
                            <AlertDialogExample tone="info" />
                            {/* atomic:alert-dialog:0:end */}
                          </>
                        ),
                      },
                      {
                        id: 'alert-dialog:1',
                        labelKey: 'atomicPreview.alert-dialog.v1.label',
                        descriptionKey: 'atomicPreview.alert-dialog.v1.description',
                        sample: (
                          <>
                            {/* atomic:alert-dialog:1:start */}
                            <AlertDialogExample tone="warning" />
                            {/* atomic:alert-dialog:1:end */}
                          </>
                        ),
                      },
                      {
                        id: 'alert-dialog:2',
                        labelKey: 'atomicPreview.alert-dialog.v2.label',
                        descriptionKey: 'atomicPreview.alert-dialog.v2.description',
                        sample: (
                          <>
                            {/* atomic:alert-dialog:2:start */}
                            <AlertDialogExample tone="danger" />
                            {/* atomic:alert-dialog:2:end */}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section
                className={exampleSectionClass('progress-avatar', activeExample)}
                id="progress-avatar"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Progress and Avatar
                </h2>
                {activeExample === 'progress-avatar' && (
                  <AtomicScenes
                    reference={sceneReference}
                    onReset={() => setAvatarSize('md')}
                    variants={[
                      {
                        id: 'progress-avatar:0',
                        labelKey: 'atomicPreview.progress-avatar.v0.label',
                        descriptionKey: 'atomicPreview.progress-avatar.v0.description',
                        sample: (
                          <>
                            {/* atomic:progress-avatar:0:start */}
                            <ProgressBar label={t('progress.upload')} value={64} />
                            {/* atomic:progress-avatar:0:end */}
                          </>
                        ),
                      },
                      {
                        id: 'progress-avatar:1',
                        labelKey: 'atomicPreview.progress-avatar.v1.label',
                        descriptionKey: 'atomicPreview.progress-avatar.v1.description',
                        sample: (
                          <>
                            {/* atomic:progress-avatar:1:start */}
                            <ProgressBar
                              shape="circle"
                              className="size-[var(--vds-icon-10)]"
                              label={t('progress.upload')}
                              value={64}
                            />
                            {/* atomic:progress-avatar:1:end */}
                          </>
                        ),
                      },
                      {
                        id: 'progress-avatar:2',
                        labelKey: 'atomicPreview.progress-avatar.v2.label',
                        descriptionKey: 'atomicPreview.progress-avatar.v2.description',
                        sample: (
                          <>
                            {/* atomic:progress-avatar:2:start */}
                            <ProgressBar indeterminate label={t('progress.processing')} />
                            {/* atomic:progress-avatar:2:end */}
                          </>
                        ),
                      },
                      {
                        id: 'progress-avatar:3',
                        labelKey: 'atomicPreview.progress-avatar.v3.label',
                        descriptionKey: 'atomicPreview.progress-avatar.v3.description',
                        sample: (
                          <>
                            {/* atomic:progress-avatar:3:start */}
                            <Progress
                              color="success"
                              subtitle={t('progress.business')}
                              title={t('progress.intent')}
                              value={70}
                            />
                            {/* atomic:progress-avatar:3:end */}
                          </>
                        ),
                      },
                      {
                        id: 'progress-avatar:4',
                        labelKey: 'atomicPreview.progress-avatar.v4.label',
                        descriptionKey: 'atomicPreview.progress-avatar.v4.description',
                        sample: (
                          <>
                            {/* atomic:progress-avatar:4:start */}
                            <Progress
                              color="warning"
                              showPercentage={false}
                              subtitle={t('progress.hidden')}
                              title={t('progress.download')}
                              value={33}
                            />
                            {/* atomic:progress-avatar:4:end */}
                          </>
                        ),
                      },
                      {
                        id: 'progress-avatar:5',
                        labelKey: 'atomicPreview.progress-avatar.v5.label',
                        descriptionKey: 'atomicPreview.progress-avatar.v5.description',
                        options: (
                          <div className="grid w-fit gap-[var(--vds-space-2)]">
                            <Label>{t('buttonPreview.controls.size')}</Label>
                            <Select
                              value={avatarSize}
                              onValueChange={(value) =>
                                setAvatarSize(value === 'sm' || value === 'lg' ? value : 'md')
                              }
                            >
                              <SelectTrigger aria-label={t('buttonPreview.controls.size')}>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {(['sm', 'md', 'lg'] as const).map((size) => (
                                  <SelectItem key={size} value={size}>
                                    {t(
                                      size === 'sm'
                                        ? 'atomicPreview.dimensions.small'
                                        : size === 'lg'
                                          ? 'atomicPreview.dimensions.large'
                                          : 'atomicPreview.dimensions.standard'
                                    )}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        ),
                        sample: (
                          <>
                            {/* atomic:progress-avatar:5:start */}
                            <Avatar fallback="研" size={avatarSize} />
                            {/* atomic:progress-avatar:5:end */}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('calendar', activeExample)} id="calendar">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Calendar
                </h2>
                {activeExample === 'calendar' && (
                  <AtomicScenes
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'calendar:0',
                        labelKey: 'atomicPreview.calendar.v0.label',
                        descriptionKey: 'atomicPreview.calendar.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:calendar:0:start */}
                            <Calendar defaultValue={new Date()} />
                            {/* atomic:calendar:0:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('carousel', activeExample)} id="carousel">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Carousel
                </h2>
                {activeExample === 'carousel' && (
                  <AtomicScenes
                    sampleClassName="grid gap-[var(--vds-space-8)] bg-[repeating-linear-gradient(45deg,transparent,transparent_7px,var(--vds-other-overlay-1)_7px,var(--vds-other-overlay-1)_14px)] py-[var(--vds-space-2)] pb-[var(--vds-space-4)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'carousel:0',
                        labelKey: 'atomicPreview.carousel.v0.label',
                        descriptionKey: 'atomicPreview.carousel.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:carousel:0:start */}
                            <div className="mx-auto grid min-w-0 justify-items-center w-[min(320px,100%)]">
                              <Carousel autoPlay className="w-full">
                                <CarouselContent>
                                  {Array.from({ length: 5 }).map((_, index) => (
                                    <CarouselItem key={index}>
                                      <Card className="h-full w-full">
                                        <CardContent className="grid min-h-[240px] place-items-center">
                                          <span className="text-[length:var(--vds-font-display-lv4)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-display-lv4)] text-[var(--vds-text-primary)]">
                                            {index + 1}
                                          </span>
                                        </CardContent>
                                      </Card>
                                    </CarouselItem>
                                  ))}
                                </CarouselContent>
                                <CarouselIndicators />
                              </Carousel>
                            </div>
                            {/* atomic:carousel:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'carousel:1',
                        labelKey: 'atomicPreview.carousel.v1.label',
                        descriptionKey: 'atomicPreview.carousel.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:carousel:1:start */}
                            <div className="mx-auto grid min-w-0 justify-items-center w-[min(720px,100%)]">
                              <Carousel
                                className="w-full"
                                opts={{ align: 'start' }}
                                visibleItems={3}
                              >
                                <CarouselContent>
                                  {Array.from({ length: 10 }).map((_, index) => (
                                    <CarouselItem key={index}>
                                      <Card className="h-full w-full">
                                        <CardContent className="grid min-h-[180px] place-items-center text-center">
                                          <div className="mb-[var(--vds-space-2)] text-[length:var(--vds-font-display-lv1)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-display-lv1)]">
                                            {t('carousel.item', { position: index + 1 })}
                                          </div>
                                          <div className="text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-secondary)]">
                                            {t('carousel.description')}
                                          </div>
                                        </CardContent>
                                      </Card>
                                    </CarouselItem>
                                  ))}
                                </CarouselContent>
                                <CarouselPrevious />
                                <CarouselNext />
                              </Carousel>
                            </div>
                            {/* atomic:carousel:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'carousel:2',
                        labelKey: 'atomicPreview.carousel.v2.label',
                        descriptionKey: 'atomicPreview.carousel.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:carousel:2:start */}
                            <div className="mx-auto grid min-w-0 justify-items-center w-[min(420px,100%)]">
                              <Carousel className="w-full">
                                <CarouselContent>
                                  {carouselContentItems.map((item, index) => (
                                    <CarouselItem key={index}>
                                      <Card className={carouselContentCardClass(item.tone)}>
                                        <CardContent>
                                          <h4 className="m-0 mb-[var(--vds-space-3)] text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)]">
                                            {t(item.titleKey)}
                                          </h4>
                                          <p className="m-0 text-[var(--vds-text-secondary)]">
                                            {t(item.contentKey)}
                                          </p>
                                        </CardContent>
                                      </Card>
                                    </CarouselItem>
                                  ))}
                                </CarouselContent>
                                <CarouselPrevious />
                                <CarouselNext />
                              </Carousel>
                            </div>
                            {/* atomic:carousel:2:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'carousel:3',
                        labelKey: 'atomicPreview.carousel.v3.label',
                        descriptionKey: 'atomicPreview.carousel.v3.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:carousel:3:start */}
                            <div className="mx-auto grid min-w-0 justify-items-center w-[min(320px,100%)]">
                              <Carousel
                                className="w-full"
                                opts={{ align: 'start' }}
                                orientation="vertical"
                                visibleItems={3}
                              >
                                <CarouselContent>
                                  {Array.from({ length: 5 }).map((_, index) => (
                                    <CarouselItem key={index}>
                                      <Card className="h-full w-full">
                                        <CardContent className="grid min-h-[72px] place-items-center">
                                          <span className="text-[length:var(--vds-font-body-lv2)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-body-lv2)]">
                                            {t('carousel.verticalItem', { position: index + 1 })}
                                          </span>
                                        </CardContent>
                                      </Card>
                                    </CarouselItem>
                                  ))}
                                </CarouselContent>
                                <CarouselPrevious />
                                <CarouselNext />
                              </Carousel>
                            </div>
                            {/* atomic:carousel:3:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('chart', activeExample)} id="chart">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Chart
                </h2>
                {activeExample === 'chart' && (
                  <AtomicScenes
                    sampleClassName="grid w-[min(520px,100%)] gap-[var(--vds-space-8)] [--vds-chart-blue:#3478b9] [--vds-chart-green:#2f7d3d] [--vds-chart-purple:#6f3df4]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'chart:0',
                        labelKey: 'atomicPreview.chart.v0.label',
                        descriptionKey: 'atomicPreview.chart.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:chart:0:start */}
                            <div className="grid min-w-0">
                              <p className="m-0 mb-[var(--vds-space-4)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[#64748b]">
                                {t('chart.compare')}
                              </p>
                              <ChartContainer
                                className="h-[260px] w-full [aspect-ratio:auto]"
                                config={chartExampleConfig}
                              >
                                <ExampleBarChart />
                              </ChartContainer>
                              <ExampleChartLegend
                                items={[
                                  { color: 'var(--vds-chart-blue)', label: t('chart.expenses') },
                                  { color: 'var(--vds-chart-purple)', label: t('chart.revenue') },
                                ]}
                              />
                            </div>
                            {/* atomic:chart:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'chart:1',
                        labelKey: 'atomicPreview.chart.v1.label',
                        descriptionKey: 'atomicPreview.chart.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:chart:1:start */}
                            <div className="grid min-w-0">
                              <p className="m-0 mb-[var(--vds-space-4)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[#64748b]">
                                {t('chart.trend')}
                              </p>
                              <ChartContainer
                                className="h-[260px] w-full [aspect-ratio:auto]"
                                config={chartExampleConfig}
                              >
                                <ExampleLineChart />
                              </ChartContainer>
                              <ExampleChartLegend
                                items={[
                                  { color: 'var(--vds-chart-green)', label: t('chart.profit') },
                                  { color: 'var(--vds-chart-purple)', label: t('chart.revenue') },
                                ]}
                              />
                            </div>
                            {/* atomic:chart:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'chart:2',
                        labelKey: 'atomicPreview.chart.v2.label',
                        descriptionKey: 'atomicPreview.chart.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:chart:2:start */}
                            <div className="grid min-w-0">
                              <p className="m-0 mb-[var(--vds-space-4)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[#64748b]">
                                {t('chart.stacked')}
                              </p>
                              <ChartContainer
                                className="h-[260px] w-full [aspect-ratio:auto]"
                                config={chartExampleConfig}
                              >
                                <ExampleAreaChart />
                              </ChartContainer>
                              <ExampleChartLegend
                                items={[
                                  { color: 'var(--vds-chart-blue)', label: t('chart.expenses') },
                                  { color: 'var(--vds-chart-purple)', label: t('chart.revenue') },
                                ]}
                              />
                            </div>
                            {/* atomic:chart:2:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('link', activeExample)} id="link">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  {t('link.title')}
                </h2>
                {activeExample === 'link' && (
                  <GeneralScenes kind="link" reference={sceneReference} />
                )}
              </section>

              <section className={exampleSectionClass('empty-copy', activeExample)} id="empty-copy">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  EmptyState and CopyButton
                </h2>
                {activeExample === 'empty-copy' && (
                  <AtomicScenes
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'empty-copy:0',
                        labelKey: 'atomicPreview.empty-copy.v0.label',
                        descriptionKey: 'atomicPreview.empty-copy.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:empty-copy:0:start */}
                            <EmptyState
                              action={<Button variant="secondary">{t('empty.new')}</Button>}
                              description={t('empty.description')}
                              icon="∅"
                              title={t('empty.title')}
                            />
                            {/* atomic:empty-copy:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'empty-copy:1',
                        labelKey: 'atomicPreview.empty-copy.v1.label',
                        descriptionKey: 'atomicPreview.empty-copy.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:empty-copy:1:start */}
                            <EmptyState
                              variant="compact"
                              icon={<Copy />}
                              title={t('empty.title')}
                            />
                            {/* atomic:empty-copy:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'empty-copy:2',
                        labelKey: 'atomicPreview.empty-copy.v2.label',
                        descriptionKey: 'atomicPreview.empty-copy.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:empty-copy:2:start */}
                            <EmptyState
                              variant="panel"
                              iconTone="subtle"
                              icon={<File />}
                              title={t('empty.openFile')}
                              description={t('empty.chooseTreeFile')}
                            />
                            {/* atomic:empty-copy:2:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'empty-copy:3',
                        labelKey: 'atomicPreview.empty-copy.v3.label',
                        descriptionKey: 'atomicPreview.empty-copy.v3.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:empty-copy:3:start */}
                            <div className="flex min-w-0 flex-wrap items-center gap-[var(--vds-space-2)]">
                              <CopyButton value="DeepRD">{t('copy.name')}</CopyButton>
                              <CopyButton
                                iconOnly
                                icon={<Copy size={14} />}
                                size="xs"
                                className="![--vds-icon-button-glyph:var(--vds-icon-7)]"
                                variant="ghost"
                                value="DeepRD"
                              />
                              <CopyButton disabled value="DeepRD">
                                {t('copy.disabled')}
                              </CopyButton>
                            </div>
                            {/* atomic:empty-copy:3:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section
                className={exampleSectionClass('ellipsis-text', activeExample)}
                id="ellipsis-text"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  {t('ellipsis.title')}
                </h2>
                {activeExample === 'ellipsis-text' && (
                  <AtomicScenes
                    sampleClassName="grid w-[var(--vds-example-ellipsis-width)] max-w-full gap-[var(--vds-space-3)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'ellipsis-text:0',
                        labelKey: 'atomicPreview.ellipsis-text.v0.label',
                        descriptionKey: 'atomicPreview.ellipsis-text.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:ellipsis-text:0:start */}
                            <div className="grid min-w-0 gap-[var(--vds-space-1)]">
                              <EllipsisText wrapperClassName="!block !w-full">
                                {t('ellipsis.short')}
                              </EllipsisText>
                            </div>
                            {/* atomic:ellipsis-text:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'ellipsis-text:1',
                        labelKey: 'atomicPreview.ellipsis-text.v1.label',
                        descriptionKey: 'atomicPreview.ellipsis-text.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:ellipsis-text:1:start */}
                            <div className="grid min-w-0 gap-[var(--vds-space-1)]">
                              <EllipsisText
                                tooltipPortalled
                                tooltipSide="bottom"
                                wrapperClassName="!block !w-full"
                              >
                                {t('ellipsis.documentTitle')}
                              </EllipsisText>
                            </div>
                            {/* atomic:ellipsis-text:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'ellipsis-text:2',
                        labelKey: 'atomicPreview.ellipsis-text.v2.label',
                        descriptionKey: 'atomicPreview.ellipsis-text.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:ellipsis-text:2:start */}
                            <div className="grid min-w-0 gap-[var(--vds-space-1)]">
                              <EllipsisText
                                multiline
                                className="line-clamp-2 break-all"
                                tooltipAlign="start"
                                tooltipOffset={10}
                                tooltipPortalled
                                tooltipSide="bottom"
                                wrapperClassName="!block !w-full"
                              >
                                {t('atomicPreview.ellipsis-text.multilineSample')}
                              </EllipsisText>
                            </div>
                            {/* atomic:ellipsis-text:2:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section
                className={exampleSectionClass('loading-overlay', activeExample)}
                id="loading-overlay"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  LoadingOverlay
                </h2>
                {activeExample === 'loading-overlay' && (
                  <AtomicScenes
                    sampleClassName="min-w-0"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'loading-overlay:0',
                        labelKey: 'atomicPreview.loading-overlay.v0.label',
                        descriptionKey: 'atomicPreview.loading-overlay.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:loading-overlay:0:start */}
                            <div className="relative grid min-h-[var(--vds-loading-overlay-preview-height)] place-items-center rounded-[var(--vds-radius-4)] border border-dashed border-[var(--vds-border-default)] bg-[var(--vds-surface-muted)] p-[var(--vds-space-4)] text-[var(--vds-text-secondary)]">
                              <span>{t('loading.background')}</span>
                              <LoadingOverlay visible label={t('loading.syncing')} />
                            </div>
                            {/* atomic:loading-overlay:0:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section
                className={exampleSectionClass('table-pagination', activeExample)}
                id="table-pagination"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Table and Pagination
                </h2>
                {activeExample === 'table-pagination' && (
                  <AtomicScenes
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'table-pagination:0',
                        labelKey: 'atomicPreview.table-pagination.v0.label',
                        descriptionKey: 'atomicPreview.table-pagination.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:table-pagination:0:start */}
                            <Table>
                              <TableCaption>{t('table.recent')}</TableCaption>
                              <TableHeader>
                                <TableRow>
                                  <TableHead>{t('table.name')}</TableHead>
                                  <TableHead>{t('table.status')}</TableHead>
                                </TableRow>
                              </TableHeader>
                              <TableBody>
                                <TableRow>
                                  <TableCell>DeepRD</TableCell>
                                  <TableCell>{t('table.progress')}</TableCell>
                                </TableRow>
                                <TableRow>
                                  <TableCell>Veda</TableCell>
                                  <TableCell>{t('table.synced')}</TableCell>
                                </TableRow>
                              </TableBody>
                            </Table>
                            {/* atomic:table-pagination:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'table-pagination:1',
                        labelKey: 'atomicPreview.table-pagination.v1.label',
                        descriptionKey: 'atomicPreview.table-pagination.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:table-pagination:1:start */}
                            <Pagination page={4} pageCount={12} onPageChange={() => undefined} />
                            {/* atomic:table-pagination:1:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section
                className={exampleSectionClass('aspect-breadcrumb', activeExample)}
                id="aspect-breadcrumb"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  AspectRatio and Breadcrumb
                </h2>
                {activeExample === 'aspect-breadcrumb' && (
                  <AtomicScenes
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'aspect-breadcrumb:0',
                        labelKey: 'atomicPreview.aspect-breadcrumb.v0.label',
                        descriptionKey: 'atomicPreview.aspect-breadcrumb.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:aspect-breadcrumb:0:start */}
                            <AspectRatio
                              className="rounded-[var(--vds-radius-4)] bg-[var(--vds-brand-light-bg-default)]"
                              ratio={16 / 9}
                            >
                              <div className="grid place-items-center text-[length:var(--vds-font-title)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-title)] text-[var(--vds-brand-text-primary)]">
                                16:9
                              </div>
                            </AspectRatio>
                            {/* atomic:aspect-breadcrumb:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'aspect-breadcrumb:1',
                        labelKey: 'atomicPreview.aspect-breadcrumb.v1.label',
                        descriptionKey: 'atomicPreview.aspect-breadcrumb.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:aspect-breadcrumb:1:start */}
                            <Breadcrumb label={t('breadcrumb.path')}>
                              <BreadcrumbList>
                                <BreadcrumbItem>
                                  <BreadcrumbLink href="#workspace">
                                    {t('breadcrumb.workspace')}
                                  </BreadcrumbLink>
                                </BreadcrumbItem>
                                <BreadcrumbItem>
                                  <BreadcrumbSeparator />
                                  <BreadcrumbEllipsis />
                                </BreadcrumbItem>
                                <BreadcrumbItem>
                                  <BreadcrumbSeparator />
                                  <BreadcrumbLink href="#projects">
                                    {t('breadcrumb.projects')}
                                  </BreadcrumbLink>
                                </BreadcrumbItem>
                                <BreadcrumbItem>
                                  <BreadcrumbSeparator />
                                  <BreadcrumbPage>DeepRD</BreadcrumbPage>
                                </BreadcrumbItem>
                              </BreadcrumbList>
                            </Breadcrumb>
                            {/* atomic:aspect-breadcrumb:1:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section
                className={exampleSectionClass('collapsible', activeExample)}
                id="collapsible"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Collapsible
                </h2>
                {activeExample === 'collapsible' && (
                  <AtomicScenes
                    sampleClassName="grid w-[min(460px,100%)] gap-[var(--vds-space-4)]"
                    onReset={() => {
                      setBasicCollapsibleOpen(false)
                    }}
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'collapsible:0',
                        labelKey: 'atomicPreview.collapsible.v0.label',
                        descriptionKey: 'atomicPreview.collapsible.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:collapsible:0:start */}
                            <div className="w-[min(360px,100%)]">
                              <Collapsible
                                open={basicCollapsibleOpen}
                                onOpenChange={setBasicCollapsibleOpen}
                              >
                                <CollapsibleTrigger asChild>
                                  <Button className="w-full justify-start" variant="ghost">
                                    <span
                                      className="inline-grid h-4 w-4 flex-none place-items-center text-current transition-transform duration-150 before:h-[6px] before:w-[6px] before:rotate-45 before:border-b-[1.5px] before:border-r-[1.5px] before:border-current before:content-[''] data-[state=open]:rotate-180"
                                      data-state={basicCollapsibleOpen ? 'open' : 'closed'}
                                    />
                                    {t('disclosure.expand')}
                                  </Button>
                                </CollapsibleTrigger>
                                <CollapsibleContent className="mt-[var(--vds-space-2)] gap-[var(--vds-space-2)] bg-transparent p-[var(--vds-space-4)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-primary)] [&_p]:m-0">
                                  <p>{t('disclosure.area')}</p>
                                  <p>{t('disclosure.contents')}</p>
                                  <div className="mt-[var(--vds-space-1)] flex flex-wrap gap-[var(--vds-space-2)]">
                                    <Badge>{t('disclosure.badge1')}</Badge>
                                    <Badge variant="secondary">{t('disclosure.badge2')}</Badge>
                                  </div>
                                </CollapsibleContent>
                              </Collapsible>
                            </div>
                            {/* atomic:collapsible:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'collapsible:1',
                        labelKey: 'atomicPreview.collapsible.v1.label',
                        descriptionKey: 'atomicPreview.collapsible.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:collapsible:1:start */}
                            <div className="w-[min(420px,100%)]">
                              <Collapsible>
                                <CollapsibleTrigger asChild>
                                  <Button className="w-full justify-between" variant="outline">
                                    <span>{t('disclosure.faq')}</span>
                                    <span className="inline-grid h-4 w-4 flex-none place-items-center text-current transition-transform duration-150 before:h-[6px] before:w-[6px] before:rotate-45 before:border-b-[1.5px] before:border-r-[1.5px] before:border-current before:content-[''] data-[state=open]:rotate-180" />
                                  </Button>
                                </CollapsibleTrigger>
                                <CollapsibleContent className="mt-[var(--vds-space-2)] gap-[var(--vds-space-2)] bg-transparent p-[var(--vds-space-4)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-primary)] [&_p]:m-0">
                                  <p className="font-[var(--vds-fw-medium)]">
                                    {t('disclosure.steps')}
                                  </p>
                                  <ol className="m-0 grid gap-[var(--vds-space-1)] pl-[var(--vds-space-5)] text-[var(--vds-text-secondary)]">
                                    <li>{t('disclosure.import')}</li>
                                    <li>{t('disclosure.trigger')}</li>
                                    <li>{t('disclosure.content')}</li>
                                    <li>{t('disclosure.control')}</li>
                                  </ol>
                                </CollapsibleContent>
                              </Collapsible>
                            </div>
                            {/* atomic:collapsible:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'collapsible:2',
                        labelKey: 'atomicPreview.collapsible.v2.label',
                        descriptionKey: 'atomicPreview.collapsible.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:collapsible:2:start */}
                            <div className="grid w-[min(420px,100%)] gap-[var(--vds-space-2)]">
                              {collapsibleSettingsItems.map((item) => (
                                <Collapsible
                                  animated
                                  defaultOpen={item.titleKey === 'disclosure.account'}
                                  key={item.titleKey}
                                >
                                  <CollapsibleTrigger asChild>
                                    <Button
                                      className="h-auto w-full justify-between p-[var(--vds-space-3)]"
                                      variant="ghost"
                                    >
                                      <span className="font-[var(--vds-fw-medium)]">
                                        {t(item.titleKey)}
                                      </span>
                                      <span className="inline-grid h-4 w-4 flex-none place-items-center text-current transition-transform duration-150 before:h-[6px] before:w-[6px] before:rotate-45 before:border-b-[1.5px] before:border-r-[1.5px] before:border-current before:content-[''] data-[state=open]:rotate-180" />
                                    </Button>
                                  </CollapsibleTrigger>
                                  <CollapsibleContent className="mx-[var(--vds-space-3)] mb-[var(--vds-space-3)] mt-0 border-0 bg-transparent p-0 text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-secondary)]">
                                    {t(item.contentKey)}
                                  </CollapsibleContent>
                                </Collapsible>
                              ))}
                            </div>
                            {/* atomic:collapsible:2:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('tabs', activeExample)} id="tabs">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Tabs
                </h2>
                {activeExample === 'tabs' && (
                  <AtomicScenes
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'tabs:0',
                        labelKey: 'atomicPreview.tabs.v0.label',
                        descriptionKey: 'atomicPreview.tabs.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:tabs:0:start */}
                            <Tabs className="w-[min(448px,100%)]" defaultValue="account">
                              <TabsList
                                aria-label={t('disclosure.tabLabel')}
                                className="w-full [&_.vds-tabs__trigger]:flex-1"
                              >
                                <TabsTrigger value="account">
                                  {t('disclosure.accountTab')}
                                </TabsTrigger>
                                <TabsTrigger value="password">
                                  {t('disclosure.passwordTab')}
                                </TabsTrigger>
                                <TabsTrigger disabled value="disabled">
                                  {t('disclosure.disabled')}
                                </TabsTrigger>
                              </TabsList>
                              <TabsContent className="mt-[var(--vds-space-4)]" value="account">
                                <div className="grid gap-[var(--vds-space-2)] [&_h4]:m-0 [&_h4]:text-[length:var(--vds-font-body-lv1)] [&_h4]:font-[var(--vds-fw-medium)] [&_h4]:leading-[var(--vds-lh-body-lv1)] [&_h4]:text-[var(--vds-text-primary)] [&_p]:m-0 [&_p]:text-[length:var(--vds-font-body-lv1)] [&_p]:leading-[var(--vds-lh-body-lv1)] [&_p]:text-[var(--vds-text-secondary)]">
                                  <h4>{t('disclosure.account')}</h4>
                                  <p>{t('disclosure.manage')}</p>
                                </div>
                              </TabsContent>
                              <TabsContent className="mt-[var(--vds-space-4)]" value="password">
                                <div className="grid gap-[var(--vds-space-2)] [&_h4]:m-0 [&_h4]:text-[length:var(--vds-font-body-lv1)] [&_h4]:font-[var(--vds-fw-medium)] [&_h4]:leading-[var(--vds-lh-body-lv1)] [&_h4]:text-[var(--vds-text-primary)] [&_p]:m-0 [&_p]:text-[length:var(--vds-font-body-lv1)] [&_p]:leading-[var(--vds-lh-body-lv1)] [&_p]:text-[var(--vds-text-secondary)]">
                                  <h4>{t('disclosure.password')}</h4>
                                  <p>{t('disclosure.security')}</p>
                                </div>
                              </TabsContent>
                              <TabsContent className="mt-[var(--vds-space-4)]" value="disabled">
                                <div className="grid gap-[var(--vds-space-2)] [&_h4]:m-0 [&_h4]:text-[length:var(--vds-font-body-lv1)] [&_h4]:font-[var(--vds-fw-medium)] [&_h4]:leading-[var(--vds-lh-body-lv1)] [&_h4]:text-[var(--vds-text-primary)] [&_p]:m-0 [&_p]:text-[length:var(--vds-font-body-lv1)] [&_p]:leading-[var(--vds-lh-body-lv1)] [&_p]:text-[var(--vds-text-secondary)]">
                                  <h4>{t('disclosure.disabledTab')}</h4>
                                  <p>{t('disclosure.disabledBody')}</p>
                                </div>
                              </TabsContent>
                            </Tabs>
                            {/* atomic:tabs:0:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('accordion', activeExample)} id="accordion">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Accordion
                </h2>
                {activeExample === 'accordion' && (
                  <AtomicScenes
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'accordion:0',
                        labelKey: 'atomicPreview.accordion.v0.label',
                        descriptionKey: 'atomicPreview.accordion.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:accordion:0:start */}
                            <Accordion defaultValue="summary">
                              <AccordionItem value="summary">
                                <AccordionTrigger>{t('controls.summary')}</AccordionTrigger>
                                <AccordionContent>{t('controls.summaryBody')}</AccordionContent>
                              </AccordionItem>
                              <AccordionItem value="detail">
                                <AccordionTrigger>{t('controls.details')}</AccordionTrigger>
                                <AccordionContent>{t('controls.single')}</AccordionContent>
                              </AccordionItem>
                              <AccordionItem disabled value="disabled">
                                <AccordionTrigger>{t('controls.disabled')}</AccordionTrigger>
                                <AccordionContent>{t('controls.disabledBody')}</AccordionContent>
                              </AccordionItem>
                            </Accordion>
                            {/* atomic:accordion:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'accordion:1',
                        labelKey: 'atomicPreview.accordion.v1.label',
                        descriptionKey: 'atomicPreview.accordion.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:accordion:1:start */}
                            <Accordion defaultValue={['first']} mode="multiple">
                              <AccordionItem value="first">
                                <AccordionTrigger>{t('controls.first')}</AccordionTrigger>
                                <AccordionContent>{t('controls.multiple')}</AccordionContent>
                              </AccordionItem>
                              <AccordionItem value="second">
                                <AccordionTrigger>{t('controls.second')}</AccordionTrigger>
                                <AccordionContent>{t('controls.collapse')}</AccordionContent>
                              </AccordionItem>
                            </Accordion>
                            {/* atomic:accordion:1:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section
                className={exampleSectionClass('scroll-area', activeExample)}
                id="scroll-area"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  ScrollArea
                </h2>
                {activeExample === 'scroll-area' && (
                  <AtomicScenes
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'scroll-area:0',
                        labelKey: 'atomicPreview.scroll-area.v0.label',
                        descriptionKey: 'atomicPreview.scroll-area.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:scroll-area:0:start */}
                            <ScrollArea
                              className="max-h-[var(--vds-example-scroll-height)] max-w-[var(--vds-example-scroll-width)] border border-[var(--vds-border-default)] bg-[var(--vds-surface-raised)]"
                              orientation="both"
                              overlay
                              shadow="auto"
                              verticalControls={{
                                previous: t('overview.scrollUp', { ns: 'components' }),
                                next: t('overview.scrollDown', { ns: 'components' }),
                                variant: 'image',
                              }}
                              horizontalControls={{
                                previous: t('controls.scrollPrevious'),
                                next: t('controls.scrollNext'),
                                variant: 'image',
                                hoverOnly: true,
                              }}
                            >
                              <div className="w-[var(--vds-example-scroll-content-width)] p-[var(--vds-space-4)] text-[var(--vds-text-secondary)]">
                                {t('controls.scroll')}
                              </div>
                            </ScrollArea>
                            {/* atomic:scroll-area:0:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('slider', activeExample)} id="slider">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Slider
                </h2>
                {activeExample === 'slider' && (
                  <AtomicScenes
                    sampleClassName="grid w-[min(448px,100%)] gap-[var(--vds-space-6)]"
                    onReset={() => {
                      setSliderVolume([34])
                      setSliderPrice([21, 75])
                    }}
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'slider:0',
                        labelKey: 'atomicPreview.slider.v0.label',
                        descriptionKey: 'atomicPreview.slider.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:slider:0:start */}
                            <div className="grid gap-[var(--vds-space-3)]">
                              <Label>{t('controls.volume', { value: sliderVolume[0] })}</Label>
                              <Slider
                                className="w-full"
                                max={100}
                                step={1}
                                value={sliderVolume}
                                onValueChange={setSliderVolume}
                              />
                            </div>
                            {/* atomic:slider:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'slider:1',
                        labelKey: 'atomicPreview.slider.v1.label',
                        descriptionKey: 'atomicPreview.slider.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:slider:1:start */}
                            <div className="grid gap-[var(--vds-space-3)]">
                              <Label>
                                {t('controls.price', {
                                  minimum: sliderPrice[0],
                                  maximum: sliderPrice[1],
                                })}
                              </Label>
                              <Slider
                                className="w-full"
                                max={100}
                                step={1}
                                value={sliderPrice}
                                onValueChange={setSliderPrice}
                              />
                            </div>
                            {/* atomic:slider:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'slider:2',
                        labelKey: 'atomicPreview.slider.v2.label',
                        descriptionKey: 'atomicPreview.slider.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:slider:2:start */}
                            <div className="grid gap-[var(--vds-space-3)]">
                              <Label>{t('controls.opacity')}</Label>
                              <Slider className="w-full" defaultValue={[80]} max={100} step={5} />
                            </div>
                            {/* atomic:slider:2:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'slider:3',
                        labelKey: 'atomicPreview.slider.v3.label',
                        descriptionKey: 'atomicPreview.slider.v3.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:slider:3:start */}
                            <div className="grid gap-[var(--vds-space-3)]">
                              <Label>{t('controls.disabledState')}</Label>
                              <Slider
                                className="w-full"
                                defaultValue={[30]}
                                disabled
                                max={100}
                                step={1}
                              />
                            </div>
                            {/* atomic:slider:3:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('input-otp', activeExample)} id="input-otp">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  InputOTP
                </h2>
                {activeExample === 'input-otp' && (
                  <AtomicScenes
                    sampleClassName="grid gap-[var(--vds-space-3)]"
                    onReset={() => {
                      setOtpValue('135')
                    }}
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'input-otp:0',
                        labelKey: 'atomicPreview.input-otp.v0.label',
                        descriptionKey: 'atomicPreview.input-otp.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:input-otp:0:start */}
                            <InputOTP
                              defaultValue="123"
                              description={t('controls.otpHelp')}
                              label={t('controls.otp')}
                            />
                            {/* atomic:input-otp:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'input-otp:1',
                        labelKey: 'atomicPreview.input-otp.v1.label',
                        descriptionKey: 'atomicPreview.input-otp.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:input-otp:1:start */}
                            <InputOTP
                              defaultValue="AB"
                              inputMode="text"
                              label={t('controls.textCode')}
                              length={4}
                              separatorEvery={2}
                            />
                            {/* atomic:input-otp:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'input-otp:2',
                        labelKey: 'atomicPreview.input-otp.v2.label',
                        descriptionKey: 'atomicPreview.input-otp.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:input-otp:2:start */}
                            <InputOTP
                              error={t('controls.otpError')}
                              invalid
                              label={t('controls.errorState')}
                            />
                            {/* atomic:input-otp:2:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'input-otp:3',
                        labelKey: 'atomicPreview.input-otp.v3.label',
                        descriptionKey: 'atomicPreview.input-otp.v3.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:input-otp:3:start */}
                            <InputOTP
                              label={t('controls.controlled')}
                              maxLength={3}
                              value={otpValue}
                              onChange={setOtpValue}
                            >
                              <InputOTPGroup>
                                <InputOTPSlot index={0} />
                                <InputOTPSlot index={1} />
                                <InputOTPSlot index={2} />
                              </InputOTPGroup>
                              <InputOTPSeparator />
                            </InputOTP>
                            {/* atomic:input-otp:3:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('command', activeExample)} id="command">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Command
                </h2>
                {activeExample === 'command' && (
                  <AtomicScenes
                    sampleClassName="grid gap-[var(--vds-space-8)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'command:0',
                        labelKey: 'atomicPreview.command.v0.label',
                        descriptionKey: 'atomicPreview.command.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:command:0:start */}
                            <div className="grid gap-[var(--vds-space-4)] [&_.vds-examples__demo-title]:m-0 [&_.vds-examples__demo-title]:text-left">
                              <Command
                                className="w-[min(448px,100%)] border border-[var(--vds-border-default)] shadow-[var(--vds-shadow-1-center)]"
                                defaultValue="calendar"
                              >
                                <CommandInput placeholder={t('controls.search')} />
                                <CommandList>
                                  <CommandEmpty>{t('controls.noResults')}</CommandEmpty>
                                  <CommandGroup heading={t('controls.suggestions')}>
                                    <CommandItem keywords={['calendar']} value="calendar">
                                      {CommandDemoIcon({ name: 'calendar' })}
                                      <span>{t('controls.calendar')}</span>
                                    </CommandItem>
                                    <CommandItem keywords={['search emoji']} value="emoji">
                                      {CommandDemoIcon({ name: 'search' })}
                                      <span>{t('controls.emoji')}</span>
                                    </CommandItem>
                                    <CommandItem keywords={['calculator']} value="calculator">
                                      {CommandDemoIcon({ name: 'calculator' })}
                                      <span>{t('controls.calculator')}</span>
                                    </CommandItem>
                                  </CommandGroup>
                                  <CommandSeparator />
                                  <CommandGroup heading={t('controls.settings')}>
                                    <CommandItem keywords={['profile']} value="profile">
                                      {CommandDemoIcon({ name: 'user' })}
                                      <span>{t('controls.profile')}</span>
                                      <CommandShortcut>⌘P</CommandShortcut>
                                    </CommandItem>
                                    <CommandItem keywords={['billing']} value="billing">
                                      {CommandDemoIcon({ name: 'card' })}
                                      <span>{t('controls.billing')}</span>
                                      <CommandShortcut>⌘B</CommandShortcut>
                                    </CommandItem>
                                    <CommandItem keywords={['settings']} value="settings">
                                      {CommandDemoIcon({ name: 'settings' })}
                                      <span>{t('controls.settings')}</span>
                                      <CommandShortcut>⌘S</CommandShortcut>
                                    </CommandItem>
                                  </CommandGroup>
                                </CommandList>
                              </Command>
                            </div>
                            {/* atomic:command:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'command:1',
                        labelKey: 'atomicPreview.command.v1.label',
                        descriptionKey: 'atomicPreview.command.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:command:1:start */}
                            <div className="grid gap-[var(--vds-space-4)] [&_.vds-examples__demo-title]:m-0 [&_.vds-examples__demo-title]:text-left">
                              <Button
                                className="w-[min(256px,100%)] justify-start text-[var(--vds-text-tertiary)] [&_.vds-command__shortcut]:ml-auto"
                                variant="outline"
                                onClick={() => setCommandDialogOpen(true)}
                              >
                                {CommandDemoIcon({ name: 'search' })}
                                <span>{t('controls.searchCommands')}</span>
                                <CommandShortcut>⌘K</CommandShortcut>
                              </Button>
                              <CommandDialog
                                open={commandDialogOpen}
                                onOpenChange={setCommandDialogOpen}
                              >
                                <CommandInput placeholder={t('controls.search')} />
                                <CommandList>
                                  <CommandEmpty>{t('controls.noResults')}</CommandEmpty>
                                  <CommandGroup heading={t('controls.quick')}>
                                    <CommandItem keywords={['new document']} value="new-document">
                                      {CommandDemoIcon({ name: 'plus' })}
                                      <span>{t('controls.newDocument')}</span>
                                      <CommandShortcut>⌘N</CommandShortcut>
                                    </CommandItem>
                                    <CommandItem keywords={['open file']} value="open-file">
                                      {CommandDemoIcon({ name: 'file' })}
                                      <span>{t('controls.openFile')}</span>
                                      <CommandShortcut>⌘O</CommandShortcut>
                                    </CommandItem>
                                    <CommandItem keywords={['new folder']} value="new-folder">
                                      {CommandDemoIcon({ name: 'folder' })}
                                      <span>{t('controls.newFolder')}</span>
                                      <CommandShortcut>⇧⌘N</CommandShortcut>
                                    </CommandItem>
                                  </CommandGroup>
                                  <CommandSeparator />
                                  <CommandGroup heading={t('controls.navigation')}>
                                    <CommandItem keywords={['home']} value="home">
                                      {CommandDemoIcon({ name: 'home' })}
                                      <span>{t('controls.home')}</span>
                                      <CommandShortcut>⌘H</CommandShortcut>
                                    </CommandItem>
                                    <CommandItem keywords={['profile']} value="profile-dialog">
                                      {CommandDemoIcon({ name: 'user' })}
                                      <span>{t('controls.profile')}</span>
                                      <CommandShortcut>⌘P</CommandShortcut>
                                    </CommandItem>
                                    <CommandItem keywords={['messages']} value="messages">
                                      {CommandDemoIcon({ name: 'mail' })}
                                      <span>{t('controls.messages')}</span>
                                      <CommandShortcut>⌘M</CommandShortcut>
                                    </CommandItem>
                                    <CommandItem keywords={['notifications']} value="notifications">
                                      {CommandDemoIcon({ name: 'bell' })}
                                      <span>{t('controls.notifications')}</span>
                                    </CommandItem>
                                  </CommandGroup>
                                  <CommandSeparator />
                                  <CommandGroup heading={t('controls.settings')}>
                                    <CommandItem keywords={['preferences']} value="preferences">
                                      {CommandDemoIcon({ name: 'settings' })}
                                      <span>{t('controls.preferences')}</span>
                                      <CommandShortcut>⌘,</CommandShortcut>
                                    </CommandItem>
                                    <CommandItem
                                      keywords={['billing payments']}
                                      value="billing-payments"
                                    >
                                      {CommandDemoIcon({ name: 'card' })}
                                      <span>{t('controls.payments')}</span>
                                    </CommandItem>
                                  </CommandGroup>
                                </CommandList>
                              </CommandDialog>
                            </div>
                            {/* atomic:command:1:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section
                className={exampleSectionClass('context-menu', activeExample)}
                id="context-menu"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  ContextMenu
                </h2>
                {activeExample === 'context-menu' && (
                  <AtomicScenes
                    sampleClassName="grid gap-[var(--vds-space-8)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'context-menu:0',
                        labelKey: 'atomicPreview.context-menu.v0.label',
                        descriptionKey: 'atomicPreview.context-menu.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:context-menu:0:start */}
                            <div className="grid gap-[var(--vds-space-4)] [&_.vds-examples__demo-title]:m-0 [&_.vds-examples__demo-title]:text-left">
                              <ContextMenu>
                                <ContextMenuTrigger className="flex h-32 w-full cursor-context-menu flex-col items-center justify-center border-dashed bg-[var(--vds-bg-white-default)]">
                                  <span className="text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] text-[var(--vds-text-secondary)]">
                                    {t('menus.rightClick')}
                                  </span>
                                  <span className="mt-[var(--vds-space-1)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-tertiary)]">
                                    {t('menus.viewBasic')}
                                  </span>
                                </ContextMenuTrigger>
                                <ContextMenuContent className="![width:16rem]">
                                  <ContextMenuItem>
                                    {CommandDemoIcon({ name: 'copy' })}
                                    <span>{t('menus.copy')}</span>
                                    <ContextMenuShortcut>⌘C</ContextMenuShortcut>
                                  </ContextMenuItem>
                                  <ContextMenuItem>
                                    {CommandDemoIcon({ name: 'scissors' })}
                                    <span>{t('menus.cut')}</span>
                                    <ContextMenuShortcut>⌘X</ContextMenuShortcut>
                                  </ContextMenuItem>
                                  <ContextMenuItem>
                                    {CommandDemoIcon({ name: 'clipboard' })}
                                    <span>{t('menus.paste')}</span>
                                    <ContextMenuShortcut>⌘V</ContextMenuShortcut>
                                  </ContextMenuItem>
                                  <ContextMenuSeparator />
                                  <ContextMenuItem>
                                    {CommandDemoIcon({ name: 'settings' })}
                                    <span>{t('menus.settings')}</span>
                                  </ContextMenuItem>
                                </ContextMenuContent>
                              </ContextMenu>
                            </div>
                            {/* atomic:context-menu:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'context-menu:1',
                        labelKey: 'atomicPreview.context-menu.v1.label',
                        descriptionKey: 'atomicPreview.context-menu.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:context-menu:1:start */}
                            <div className="grid gap-[var(--vds-space-4)] [&_.vds-examples__demo-title]:m-0 [&_.vds-examples__demo-title]:text-left">
                              <div className="grid grid-cols-2 gap-[var(--vds-space-4)]">
                                <ContextMenu>
                                  <ContextMenuTrigger className="grid min-h-[136px] cursor-context-menu justify-items-center gap-[var(--vds-space-1)] rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)] bg-[var(--vds-bg-white-default)] p-[var(--vds-space-4)] hover:bg-[var(--vds-bg-white-hover)]">
                                    <span className="mb-[var(--vds-space-1)] inline-flex h-[42px] w-[42px] items-center justify-center rounded-[var(--vds-radius-3)] bg-[var(--vds-brand-light-bg-default)] text-[length:var(--vds-font-body-lv1)] font-[var(--vds-fw-medium)] text-[var(--vds-brand-text-primary)]">
                                      PDF
                                    </span>
                                    <span className="text-[length:var(--vds-font-body-lv2)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-body-lv2)] text-[var(--vds-text-primary)]">
                                      document.pdf
                                    </span>
                                    <span className="text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-tertiary)]">
                                      245 KB
                                    </span>
                                  </ContextMenuTrigger>
                                  <ContextMenuContent className="![width:16rem]">
                                    <ContextMenuItem>
                                      {CommandDemoIcon({ name: 'eye' })}
                                      <span>{t('menus.open')}</span>
                                    </ContextMenuItem>
                                    <ContextMenuItem>
                                      {CommandDemoIcon({ name: 'edit' })}
                                      <span>{t('menus.edit')}</span>
                                    </ContextMenuItem>
                                    <ContextMenuSeparator />
                                    <ContextMenuItem>
                                      {CommandDemoIcon({ name: 'copy' })}
                                      <span>{t('menus.copy')}</span>
                                      <ContextMenuShortcut>⌘C</ContextMenuShortcut>
                                    </ContextMenuItem>
                                    <ContextMenuItem>
                                      {CommandDemoIcon({ name: 'download' })}
                                      <span>{t('menus.download')}</span>
                                    </ContextMenuItem>
                                    <ContextMenuItem>
                                      {CommandDemoIcon({ name: 'share' })}
                                      <span>{t('menus.share')}</span>
                                    </ContextMenuItem>
                                    <ContextMenuSeparator />
                                    <ContextMenuCheckboxItem
                                      indicatorAlign="end"
                                      checked={contextBookmarked}
                                      onCheckedChange={setContextBookmarked}
                                    >
                                      {CommandDemoIcon({ name: 'bookmark' })}
                                      <span>{t('menus.bookmark')}</span>
                                    </ContextMenuCheckboxItem>
                                    <ContextMenuCheckboxItem
                                      checked={contextStarred}
                                      onCheckedChange={setContextStarred}
                                    >
                                      {CommandDemoIcon({ name: 'star' })}
                                      <span>{t('menus.star')}</span>
                                    </ContextMenuCheckboxItem>
                                    <ContextMenuSeparator />
                                    <ContextMenuItem
                                      destructive
                                      className="[&_.vds-examples__command-icon]:text-current [&_.vds-menu__shortcut]:text-current"
                                    >
                                      {CommandDemoIcon({ name: 'trash' })}
                                      <span>{t('delete.confirm')}</span>
                                      <ContextMenuShortcut>⌦</ContextMenuShortcut>
                                    </ContextMenuItem>
                                  </ContextMenuContent>
                                </ContextMenu>

                                <ContextMenu>
                                  <ContextMenuTrigger className="grid min-h-[136px] cursor-context-menu justify-items-center gap-[var(--vds-space-1)] rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)] bg-[var(--vds-bg-white-default)] p-[var(--vds-space-4)] hover:bg-[var(--vds-bg-white-hover)]">
                                    <span className="mb-[var(--vds-space-1)] inline-flex h-[42px] w-[42px] items-center justify-center rounded-[var(--vds-radius-3)] bg-[var(--vds-brand-light-bg-default)] text-[length:var(--vds-font-body-lv1)] font-[var(--vds-fw-medium)] text-[var(--vds-brand-text-primary)]">
                                      IMG
                                    </span>
                                    <span className="text-[length:var(--vds-font-body-lv2)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-body-lv2)] text-[var(--vds-text-primary)]">
                                      photo.jpg
                                    </span>
                                    <span className="text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-tertiary)]">
                                      1.2 MB
                                    </span>
                                  </ContextMenuTrigger>
                                  <ContextMenuContent className="![width:16rem]">
                                    <ContextMenuItem>
                                      {CommandDemoIcon({ name: 'eye' })}
                                      <span>{t('menus.preview')}</span>
                                    </ContextMenuItem>
                                    <ContextMenuItem>
                                      {CommandDemoIcon({ name: 'edit' })}
                                      <span>{t('menus.edit')}</span>
                                    </ContextMenuItem>
                                    <ContextMenuSeparator />
                                    <ContextMenuItem>
                                      {CommandDemoIcon({ name: 'copy' })}
                                      <span>{t('menus.copyImage')}</span>
                                    </ContextMenuItem>
                                    <ContextMenuItem>
                                      {CommandDemoIcon({ name: 'download' })}
                                      <span>{t('menus.saveLocal')}</span>
                                    </ContextMenuItem>
                                    <ContextMenuSub>
                                      <ContextMenuSubTrigger>
                                        {CommandDemoIcon({ name: 'share' })}
                                        <span>{t('menus.shareTo')}</span>
                                      </ContextMenuSubTrigger>
                                      <ContextMenuSubContent className="![width:12rem]">
                                        <ContextMenuItem>{t('menus.email')}</ContextMenuItem>
                                        <ContextMenuItem>{t('menus.wechat')}</ContextMenuItem>
                                        <ContextMenuItem>QQ</ContextMenuItem>
                                        <ContextMenuItem>{t('menus.weibo')}</ContextMenuItem>
                                      </ContextMenuSubContent>
                                    </ContextMenuSub>
                                    <ContextMenuSeparator />
                                    <ContextMenuItem>
                                      {CommandDemoIcon({ name: 'archive' })}
                                      <span>{t('menus.trash')}</span>
                                    </ContextMenuItem>
                                  </ContextMenuContent>
                                </ContextMenu>
                              </div>
                            </div>
                            {/* atomic:context-menu:1:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <PortalProvider document={portalDocument}>
                <section className={exampleSectionClass('dialog', activeExample)} id="dialog">
                  <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                    Dialog
                  </h2>
                  {activeExample === 'dialog' && (
                    <AtomicScenes
                      sampleClassName="flex min-w-0 flex-wrap items-center gap-[var(--vds-space-2)]"
                      reference={sceneReference}
                      variants={[
                        {
                          id: 'dialog:0',
                          labelKey: 'atomicPreview.dialog.v0.label',
                          descriptionKey: 'atomicPreview.dialog.v0.description',
                          sample: (
                            <>
                              {/* atomic:dialog:0:start */}
                              <Dialog defaultOpen modal={false}>
                                <DialogContent
                                  className="!relative !left-auto !top-auto !transform-none max-w-full"
                                  headerLayout="aligned"
                                  aria-label={t('menus.projectSettings')}
                                >
                                  <DialogHeader>
                                    <DialogTitle>{t('menus.projectSettings')}</DialogTitle>
                                    <DialogDescription>
                                      {t('menus.dialogDescription')}
                                    </DialogDescription>
                                  </DialogHeader>
                                  <DialogFooter>
                                    <DialogClose asChild>
                                      <Button variant="ghost">{t('delete.cancel')}</Button>
                                    </DialogClose>
                                    <DialogClose asChild>
                                      <Button>{t('menus.confirm')}</Button>
                                    </DialogClose>
                                  </DialogFooter>
                                </DialogContent>
                              </Dialog>
                              {/* atomic:dialog:0:end */}
                            </>
                          ),
                        },
                        {
                          id: 'dialog:1',
                          labelKey: 'atomicPreview.dialog.v1.label',
                          descriptionKey: 'atomicPreview.dialog.v1.description',
                          sample: (
                            <>
                              {/* atomic:dialog:1:start */}
                              <FeedbackDialogExample tone="info" />
                              {/* atomic:dialog:1:end */}
                            </>
                          ),
                        },
                        {
                          id: 'dialog:2',
                          labelKey: 'atomicPreview.dialog.v2.label',
                          descriptionKey: 'atomicPreview.dialog.v2.description',
                          sample: (
                            <>
                              {/* atomic:dialog:2:start */}
                              <FeedbackDialogExample tone="danger" />
                              {/* atomic:dialog:2:end */}
                            </>
                          ),
                        },
                        {
                          id: 'dialog:3',
                          labelKey: 'atomicPreview.dialog.v3.label',
                          descriptionKey: 'atomicPreview.dialog.v3.description',
                          sample: (
                            <>
                              {/* atomic:dialog:3:start */}
                              <FeedbackDialogExample tone="warning" />
                              {/* atomic:dialog:3:end */}
                            </>
                          ),
                        },
                        {
                          id: 'dialog:4',
                          labelKey: 'atomicPreview.dialog.v4.label',
                          descriptionKey: 'atomicPreview.dialog.v4.description',
                          sample: (
                            <>
                              {/* atomic:dialog:4:start */}
                              <Dialog defaultOpen modal={false}>
                                <DialogContent
                                  className="!relative !left-auto !top-auto !transform-none max-w-full"
                                  hideCloseButton
                                  overlayClassName="bg-black/40"
                                  aria-label={t('menus.compatibility')}
                                >
                                  <DialogHeader>
                                    <DialogTitle>{t('menus.compatibilityTitle')}</DialogTitle>
                                    <DialogDescription>
                                      {t('menus.compatibilityDescription')}
                                    </DialogDescription>
                                  </DialogHeader>
                                  <DialogFooter>
                                    <DialogClose asChild>
                                      <Button variant="secondary">{t('menus.customClose')}</Button>
                                    </DialogClose>
                                  </DialogFooter>
                                </DialogContent>
                              </Dialog>
                              {/* atomic:dialog:4:end */}
                            </>
                          ),
                        },
                      ]}
                    />
                  )}
                </section>
              </PortalProvider>
              <section
                className={exampleSectionClass('dropdown-menu', activeExample)}
                id="dropdown-menu"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  DropdownMenu
                </h2>
                {activeExample === 'dropdown-menu' && (
                  <AtomicScenes
                    sampleClassName="flex flex-wrap items-center gap-[var(--vds-space-4)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'dropdown-menu:0',
                        labelKey: 'atomicPreview.dropdown-menu.v0.label',
                        descriptionKey: 'atomicPreview.dropdown-menu.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:dropdown-menu:0:start */}
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button variant="outline">{t('menus.openMenu')}</Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="center" className="![width:14rem]">
                                <DropdownMenuLabel>{t('menus.myAccount')}</DropdownMenuLabel>
                                <DropdownMenuSeparator />
                                <DropdownMenuGroup>
                                  <DropdownMenuItem
                                    icon={<File />}
                                    description={t('menus.myAccount')}
                                  >
                                    {t('menus.profile')}
                                  </DropdownMenuItem>
                                  <DropdownMenuItem>
                                    <span>{t('disclosure.account')}</span>
                                    <DropdownMenuShortcut>⌘S</DropdownMenuShortcut>
                                  </DropdownMenuItem>
                                  <DropdownMenuItem>
                                    <span>{t('menus.shortcuts')}</span>
                                    <DropdownMenuShortcut>⌘K</DropdownMenuShortcut>
                                  </DropdownMenuItem>
                                </DropdownMenuGroup>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem>{t('menus.team')}</DropdownMenuItem>
                                <DropdownMenuItem>{t('menus.invite')}</DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem>
                                  <span>{t('menus.signOut')}</span>
                                  <DropdownMenuShortcut>⇧⌘Q</DropdownMenuShortcut>
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                            {/* atomic:dropdown-menu:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'dropdown-menu:1',
                        labelKey: 'atomicPreview.dropdown-menu.v1.label',
                        descriptionKey: 'atomicPreview.dropdown-menu.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:dropdown-menu:1:start */}
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button>{t('menus.actions')}</Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="center" className="![width:12rem]">
                                <DropdownMenuItem>{t('menus.details')}</DropdownMenuItem>
                                <DropdownMenuItem>{t('menus.edit')}</DropdownMenuItem>
                                <DropdownMenuItem>{t('menus.copy')}</DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem destructive>
                                  {t('delete.confirm')}
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                            {/* atomic:dropdown-menu:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'dropdown-menu:2',
                        labelKey: 'atomicPreview.dropdown-menu.v2.label',
                        descriptionKey: 'atomicPreview.dropdown-menu.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:dropdown-menu:2:start */}
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button size="sm" variant="ghost">
                                  ⋮
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="center" className="![width:10rem]">
                                <DropdownMenuItem>{t('menus.share')}</DropdownMenuItem>
                                <DropdownMenuItem>{t('menus.bookmark')}</DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem>{t('menus.report')}</DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                            {/* atomic:dropdown-menu:2:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('hover-card', activeExample)} id="hover-card">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  HoverCard
                </h2>
                {activeExample === 'hover-card' && (
                  <AtomicScenes
                    sampleClassName="grid gap-[var(--vds-space-8)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'hover-card:0',
                        labelKey: 'atomicPreview.hover-card.v0.label',
                        descriptionKey: 'atomicPreview.hover-card.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:hover-card:0:start */}
                            <div>
                              <HoverCard>
                                <HoverCardTrigger asChild>
                                  <Button variant="link">@shadcn</Button>
                                </HoverCardTrigger>
                                <HoverCardContent className="w-80 p-[var(--vds-space-4)] block [&_.vds-examples__hover-card-row]:items-start [&_.vds-examples__hover-card-row]:justify-between">
                                  <div className="flex items-center gap-[var(--vds-space-4)]">
                                    <Avatar>
                                      <AvatarImage
                                        alt="@shadcn"
                                        src="https://github.com/shadcn.png"
                                      />
                                      <AvatarFallback>SC</AvatarFallback>
                                    </Avatar>
                                    <div className="grid min-w-0 gap-[var(--vds-space-1)]">
                                      <h4 className="m-0 text-[length:var(--vds-font-body-lv1)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-primary)]">
                                        @shadcn
                                      </h4>
                                      <p className="m-0 mt-[var(--vds-space-1)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-primary)]">
                                        The React framework - created and maintained by @vercel.
                                      </p>
                                      <div className="inline-flex min-w-0 items-center gap-[var(--vds-space-1)] pt-[var(--vds-space-2)] text-[length:var(--vds-font-caption)] leading-[var(--vds-lh-caption)] text-[var(--vds-text-tertiary)] [&_.vds-examples__command-icon]:mr-0 [&_.vds-examples__command-icon]:h-4 [&_.vds-examples__command-icon]:w-4 [&_.vds-examples__command-icon]:opacity-70">
                                        <CommandDemoIcon name="calendar" />
                                        <span>Joined December 2021</span>
                                      </div>
                                    </div>
                                  </div>
                                </HoverCardContent>
                              </HoverCard>
                            </div>
                            {/* atomic:hover-card:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'hover-card:1',
                        labelKey: 'atomicPreview.hover-card.v1.label',
                        descriptionKey: 'atomicPreview.hover-card.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:hover-card:1:start */}
                            <div>
                              <div className="grid justify-items-center gap-[var(--vds-space-4)] text-center">
                                <p className="m-0 text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-secondary)]">
                                  {t('menus.hoverHelp')}
                                </p>
                                <HoverCard>
                                  <HoverCardTrigger asChild>
                                    <Avatar className="cursor-pointer">
                                      <AvatarImage
                                        alt="Vercel"
                                        src="https://github.com/vercel.png"
                                      />
                                      <AvatarFallback>VL</AvatarFallback>
                                    </Avatar>
                                  </HoverCardTrigger>
                                  <HoverCardContent className="w-80 p-[var(--vds-space-4)] block">
                                    <div className="grid min-w-0 gap-[var(--vds-space-1)]">
                                      <div className="flex items-center gap-[var(--vds-space-4)]">
                                        <Avatar>
                                          <AvatarImage
                                            alt="Vercel"
                                            src="https://github.com/vercel.png"
                                          />
                                          <AvatarFallback>VL</AvatarFallback>
                                        </Avatar>
                                        <div>
                                          <h4 className="m-0 text-[length:var(--vds-font-body-lv1)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-primary)]">
                                            Vercel
                                          </h4>
                                          <p className="m-0 mt-[var(--vds-space-1)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-tertiary)]">
                                            @vercel
                                          </p>
                                        </div>
                                      </div>
                                      <p className="m-0 mt-[var(--vds-space-1)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-primary)]">
                                        Vercel is the platform for frontend developers, providing
                                        the speed and reliability innovators need to create at the
                                        moment of inspiration.
                                      </p>
                                      <div className="mt-[var(--vds-space-1)] flex flex-wrap items-center gap-[var(--vds-space-4)] [&_.vds-examples__hover-card-meta-row]:pt-0 [&_.vds-examples__hover-card-meta-row]:text-[length:var(--vds-font-body-lv1)] [&_.vds-examples__hover-card-meta-row]:leading-[var(--vds-lh-body-lv1)]">
                                        <span className="inline-flex min-w-0 items-center gap-[var(--vds-space-1)] pt-[var(--vds-space-2)] text-[length:var(--vds-font-caption)] leading-[var(--vds-lh-caption)] text-[var(--vds-text-tertiary)] [&_.vds-examples__command-icon]:mr-0 [&_.vds-examples__command-icon]:h-4 [&_.vds-examples__command-icon]:w-4 [&_.vds-examples__command-icon]:opacity-70">
                                          <CommandDemoIcon name="users" />
                                          2.3k followers
                                        </span>
                                        <span className="inline-flex min-w-0 items-center gap-[var(--vds-space-1)] pt-[var(--vds-space-2)] text-[length:var(--vds-font-caption)] leading-[var(--vds-lh-caption)] text-[var(--vds-text-tertiary)] [&_.vds-examples__command-icon]:mr-0 [&_.vds-examples__command-icon]:h-4 [&_.vds-examples__command-icon]:w-4 [&_.vds-examples__command-icon]:opacity-70">
                                          <CommandDemoIcon name="star" />
                                          1.2k stars
                                        </span>
                                      </div>
                                      <div className="inline-flex min-w-0 items-center gap-[var(--vds-space-1)] pt-[var(--vds-space-2)] text-[length:var(--vds-font-caption)] leading-[var(--vds-lh-caption)] text-[var(--vds-text-tertiary)] [&_.vds-examples__command-icon]:mr-0 [&_.vds-examples__command-icon]:h-4 [&_.vds-examples__command-icon]:w-4 [&_.vds-examples__command-icon]:opacity-70">
                                        <CommandDemoIcon name="mapPin" />
                                        San Francisco, CA
                                      </div>
                                      <div className="inline-flex min-w-0 items-center gap-[var(--vds-space-1)] pt-[var(--vds-space-2)] text-[length:var(--vds-font-caption)] leading-[var(--vds-lh-caption)] text-[var(--vds-text-tertiary)] [&_.vds-examples__command-icon]:mr-0 [&_.vds-examples__command-icon]:h-4 [&_.vds-examples__command-icon]:w-4 [&_.vds-examples__command-icon]:opacity-70">
                                        <CommandDemoIcon name="link" />
                                        <span className="underline underline-offset-2">
                                          vercel.com
                                        </span>
                                      </div>
                                    </div>
                                  </HoverCardContent>
                                </HoverCard>
                              </div>
                            </div>
                            {/* atomic:hover-card:1:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('menubar', activeExample)} id="menubar">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Menubar
                </h2>
                {activeExample === 'menubar' && (
                  <AtomicScenes
                    sampleClassName="grid gap-[var(--vds-space-8)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'menubar:0',
                        labelKey: 'atomicPreview.menubar.v0.label',
                        descriptionKey: 'atomicPreview.menubar.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:menubar:0:start */}
                            <div>
                              <Menubar>
                                <MenubarMenu>
                                  <MenubarTrigger>{t('menus.file')}</MenubarTrigger>
                                  <MenubarContent>
                                    <MenubarItem>
                                      {t('menus.new')} <MenubarShortcut>⌘T</MenubarShortcut>
                                    </MenubarItem>
                                    <MenubarItem>
                                      {t('menus.open')} <MenubarShortcut>⌘O</MenubarShortcut>
                                    </MenubarItem>
                                    <MenubarSeparator />
                                    <MenubarItem>{t('menus.save')}</MenubarItem>
                                    <MenubarItem>{t('menus.saveAs')}</MenubarItem>
                                    <MenubarSeparator />
                                    <MenubarItem>{t('menus.quit')}</MenubarItem>
                                  </MenubarContent>
                                </MenubarMenu>
                                <MenubarMenu>
                                  <MenubarTrigger>{t('menus.edit')}</MenubarTrigger>
                                  <MenubarContent>
                                    <MenubarItem>
                                      {t('menus.undo')} <MenubarShortcut>⌘Z</MenubarShortcut>
                                    </MenubarItem>
                                    <MenubarItem>
                                      {t('menus.redo')} <MenubarShortcut>⇧⌘Z</MenubarShortcut>
                                    </MenubarItem>
                                    <MenubarSeparator />
                                    <MenubarItem>
                                      {t('menus.cut')} <MenubarShortcut>⌘X</MenubarShortcut>
                                    </MenubarItem>
                                    <MenubarItem>
                                      {t('menus.copy')} <MenubarShortcut>⌘C</MenubarShortcut>
                                    </MenubarItem>
                                    <MenubarItem>
                                      {t('menus.paste')} <MenubarShortcut>⌘V</MenubarShortcut>
                                    </MenubarItem>
                                  </MenubarContent>
                                </MenubarMenu>
                                <MenubarMenu>
                                  <MenubarTrigger>{t('menus.view')}</MenubarTrigger>
                                  <MenubarContent>
                                    <MenubarCheckboxItem
                                      checked={showBookmarks}
                                      onCheckedChange={setShowBookmarks}
                                    >
                                      {t('menus.showBookmarks')}
                                    </MenubarCheckboxItem>
                                    <MenubarCheckboxItem
                                      checked={showUrls}
                                      onCheckedChange={setShowUrls}
                                    >
                                      {t('menus.showUrls')}
                                    </MenubarCheckboxItem>
                                    <MenubarSeparator />
                                    <MenubarRadioGroup
                                      value={menubarTheme}
                                      onValueChange={setMenubarTheme}
                                    >
                                      <MenubarLabel>{t('menus.theme')}</MenubarLabel>
                                      <MenubarRadioItem value="light">
                                        {t('menus.light')}
                                      </MenubarRadioItem>
                                      <MenubarRadioItem value="dark">
                                        {t('menus.dark')}
                                      </MenubarRadioItem>
                                      <MenubarRadioItem value="auto">
                                        {t('menus.system')}
                                      </MenubarRadioItem>
                                    </MenubarRadioGroup>
                                  </MenubarContent>
                                </MenubarMenu>
                              </Menubar>
                            </div>
                            {/* atomic:menubar:0:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section
                className={exampleSectionClass('navigation-menu', activeExample)}
                id="navigation-menu"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  NavigationMenu
                </h2>
                {activeExample === 'navigation-menu' && (
                  <AtomicScenes
                    sampleClassName="min-w-0"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'navigation-menu:0',
                        labelKey: 'atomicPreview.navigation-menu.v0.label',
                        descriptionKey: 'atomicPreview.navigation-menu.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:navigation-menu:0:start */}
                            <div className="min-h-80">
                              <NavigationMenu>
                                <NavigationMenuList>
                                  <NavigationMenuItem>
                                    <NavigationMenuLink
                                      href="/"
                                      className={navigationMenuTriggerStyle()}
                                    >
                                      {t('menus.home')}
                                    </NavigationMenuLink>
                                  </NavigationMenuItem>

                                  <NavigationMenuItem>
                                    <NavigationMenuTrigger>
                                      <IconFont
                                        className="h-4 w-4 text-base leading-none"
                                        type="line-tool-box"
                                      />
                                      {t('menus.products')}
                                    </NavigationMenuTrigger>
                                    <NavigationMenuContent>
                                      <div className="grid w-[min(500px,calc(100vw-48px))] grid-cols-[0.75fr_1fr] gap-[var(--vds-space-3)] p-[var(--vds-space-6)]">
                                        <div className="row-span-3">
                                          <NavigationMenuLink asChild>
                                            <a
                                              className="flex h-full min-h-[180px] w-full flex-col justify-end rounded-[var(--vds-radius-3)] bg-[linear-gradient(180deg,var(--vds-bg-white-hover),var(--vds-bg-white-active))] p-[var(--vds-space-6)] text-[var(--vds-text-primary)] no-underline hover:shadow-[var(--vds-shadow-focus)] hover:outline-none focus-visible:shadow-[var(--vds-shadow-focus)] focus-visible:outline-none"
                                              href="/"
                                            >
                                              <IconFont
                                                className="h-6 w-6 text-2xl leading-none"
                                                type="line-tool-flash"
                                              />
                                              <div className="mb-[var(--vds-space-2)] mt-[var(--vds-space-4)] text-[length:var(--vds-font-body-lv2)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-body-lv2)]">
                                                DI-FEBase
                                              </div>
                                              <p className="m-0 text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-secondary)]">
                                                {t('menus.template')}
                                              </p>
                                            </a>
                                          </NavigationMenuLink>
                                        </div>
                                        <NavigationListItem href="/docs" title={t('menus.web')}>
                                          {t('menus.webDescription')}
                                        </NavigationListItem>
                                        <NavigationListItem
                                          href="/docs/installation"
                                          title={t('menus.mobile')}
                                        >
                                          {t('menus.mobileDescription')}
                                        </NavigationListItem>
                                        <NavigationListItem
                                          href="/docs/primitives/typography"
                                          title={t('menus.desktop')}
                                        >
                                          {t('menus.desktopDescription')}
                                        </NavigationListItem>
                                      </div>
                                    </NavigationMenuContent>
                                  </NavigationMenuItem>

                                  <NavigationMenuItem>
                                    <NavigationMenuLink
                                      href="/support"
                                      className={navigationMenuTriggerStyle()}
                                    >
                                      <IconFont
                                        className="h-4 w-4 text-base leading-none"
                                        type="a-line-status-help"
                                      />
                                      {t('menus.support')}
                                    </NavigationMenuLink>
                                  </NavigationMenuItem>

                                  <NavigationMenuItem>
                                    <NavigationMenuLink
                                      href="/settings"
                                      className={navigationMenuTriggerStyle()}
                                    >
                                      <IconFont
                                        className="h-4 w-4 text-base leading-none"
                                        type="line-tool-setting"
                                      />
                                      {t('menus.settings')}
                                    </NavigationMenuLink>
                                  </NavigationMenuItem>
                                </NavigationMenuList>
                              </NavigationMenu>
                            </div>
                            {/* atomic:navigation-menu:0:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section
                className={exampleSectionClass('navigation-tabs', activeExample)}
                id="navigation-tabs"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  NavigationTabs
                </h2>
                {activeExample === 'navigation-tabs' && (
                  <AtomicScenes
                    sampleClassName="grid gap-[var(--vds-space-6)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'navigation-tabs:0',
                        labelKey: 'atomicPreview.navigation-tabs.v0.label',
                        descriptionKey: 'atomicPreview.navigation-tabs.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:navigation-tabs:0:start */}
                            <NavigationTabs
                              className="w-full"
                              trailing={
                                <IconButton
                                  icon={<IconFont type="line-operation-add" />}
                                  label={t('elements.iconAction')}
                                  variant="ghost"
                                />
                              }
                              defaultIcon={<IconFont type="line-operation-addfile" />}
                              onClose={closeNavigationTab}
                              onValueChange={setNavigationTabsValue}
                              onReorder={reorderNavigationTabs}
                              overviewIcon={<IconFont type="line-tool-QRcode" />}
                              tabs={localizedNavigationTabsItems}
                              value={navigationTabsValue}
                            />
                            {/* atomic:navigation-tabs:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'navigation-tabs:1',
                        labelKey: 'atomicPreview.navigation-tabs.v1.label',
                        descriptionKey: 'atomicPreview.navigation-tabs.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:navigation-tabs:1:start */}
                            <NavigationTabsMenu
                              tabs={localizedNavigationTabsItems}
                              value={navigationTabsValue}
                              onValueChange={setNavigationTabsValue}
                            />
                            {/* atomic:navigation-tabs:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'navigation-tabs:2',
                        labelKey: 'atomicPreview.navigation-tabs.v2.label',
                        descriptionKey: 'atomicPreview.navigation-tabs.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:navigation-tabs:2:start */}
                            <div className="w-[420px] max-w-full">
                              <NavigationTabs
                                appearance="underline"
                                defaultIcon={<IconFont type="line-operation-addfile" />}
                                onClose={closeNavigationTab}
                                onValueChange={setNavigationTabsValue}
                                onReorder={reorderNavigationTabs}
                                overviewIcon={<IconFont type="line-tool-QRcode" />}
                                tabs={localizedNavigationTabsItems}
                                value={navigationTabsValue}
                              />
                            </div>
                            {/* atomic:navigation-tabs:2:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('popover', activeExample)} id="popover">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Popover
                </h2>
                {activeExample === 'popover' && (
                  <AtomicScenes
                    sampleClassName="grid gap-[var(--vds-space-8)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'popover:0',
                        labelKey: 'atomicPreview.popover.v0.label',
                        descriptionKey: 'atomicPreview.popover.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:popover:0:start */}
                            <div className="grid justify-items-center gap-[var(--vds-space-4)] text-center">
                              <Popover>
                                <PopoverTrigger asChild>
                                  <Button variant="outline">{t('interaction.open')}</Button>
                                </PopoverTrigger>
                                <PopoverContent arrow className="w-80 text-left">
                                  <div className="grid gap-[var(--vds-space-4)]">
                                    <div className="grid gap-[var(--vds-space-2)] [&_h4]:m-0 [&_h4]:text-[length:var(--vds-font-body-lv1)] [&_h4]:font-[var(--vds-fw-medium)] [&_h4]:leading-none [&_h4]:text-[var(--vds-text-primary)] [&_p]:m-0 [&_p]:text-[length:var(--vds-font-body-lv1)] [&_p]:leading-[var(--vds-lh-body-lv1)] [&_p]:text-[var(--vds-text-secondary)]">
                                      <h4>{t('interaction.dimensions')}</h4>
                                      <p>{t('interaction.dimensionsBody')}</p>
                                    </div>
                                    <div className="grid gap-[var(--vds-space-2)]">
                                      <div className="grid grid-cols-[1fr_2fr] items-center gap-[var(--vds-space-4)]">
                                        <Label htmlFor="popover-width">
                                          {t('interaction.width')}
                                        </Label>
                                        <Input
                                          id="popover-width"
                                          className="min-w-0"
                                          defaultValue="100%"
                                          size="sm"
                                        />
                                      </div>
                                      <div className="grid grid-cols-[1fr_2fr] items-center gap-[var(--vds-space-4)]">
                                        <Label htmlFor="popover-height">
                                          {t('interaction.height')}
                                        </Label>
                                        <Input
                                          id="popover-height"
                                          className="min-w-0"
                                          defaultValue="25px"
                                          size="sm"
                                        />
                                      </div>
                                    </div>
                                  </div>
                                </PopoverContent>
                              </Popover>
                            </div>
                            {/* atomic:popover:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'popover:1',
                        labelKey: 'atomicPreview.popover.v1.label',
                        descriptionKey: 'atomicPreview.popover.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:popover:1:start */}
                            <div className="grid justify-items-center gap-[var(--vds-space-4)] text-center">
                              <Popover>
                                <PopoverTrigger asChild>
                                  <Button
                                    variant="outline"
                                    icon={<IconFont type="line-tool-setting" />}
                                  >
                                    {t('interaction.settings')}
                                  </Button>
                                </PopoverTrigger>
                                <PopoverContent className="w-80 text-left">
                                  <div className="grid gap-[var(--vds-space-4)]">
                                    <div className="grid gap-[var(--vds-space-2)] [&_h4]:m-0 [&_h4]:text-[length:var(--vds-font-body-lv1)] [&_h4]:font-[var(--vds-fw-medium)] [&_h4]:leading-none [&_h4]:text-[var(--vds-text-primary)] [&_p]:m-0 [&_p]:text-[length:var(--vds-font-body-lv1)] [&_p]:leading-[var(--vds-lh-body-lv1)] [&_p]:text-[var(--vds-text-secondary)]">
                                      <h4>{t('interaction.display')}</h4>
                                      <p>{t('interaction.displayBody')}</p>
                                    </div>
                                    <div className="grid gap-[var(--vds-space-3)]">
                                      <label
                                        className="flex items-center justify-between gap-[var(--vds-space-4)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-primary)] [&_input[type=checkbox]]:h-4 [&_input[type=checkbox]]:w-4 [&_input[type=checkbox]]:accent-[var(--vds-brand-6)]"
                                        htmlFor="dark-mode"
                                      >
                                        <span>{t('interaction.dark')}</span>
                                        <input
                                          id="dark-mode"
                                          title={t('interaction.dark')}
                                          type="checkbox"
                                        />
                                      </label>
                                      <label
                                        className="flex items-center justify-between gap-[var(--vds-space-4)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-primary)] [&_input[type=checkbox]]:h-4 [&_input[type=checkbox]]:w-4 [&_input[type=checkbox]]:accent-[var(--vds-brand-6)]"
                                        htmlFor="notifications"
                                      >
                                        <span>{t('interaction.notifications')}</span>
                                        <input
                                          defaultChecked
                                          id="notifications"
                                          title={t('interaction.notifications')}
                                          type="checkbox"
                                        />
                                      </label>
                                    </div>
                                  </div>
                                </PopoverContent>
                              </Popover>
                            </div>
                            {/* atomic:popover:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'popover:2',
                        labelKey: 'atomicPreview.popover.v2.label',
                        descriptionKey: 'atomicPreview.popover.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:popover:2:start */}
                            <div className="grid justify-items-center gap-[var(--vds-space-4)] text-center">
                              <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
                                <PopoverTrigger asChild>
                                  <Button
                                    variant="outline"
                                    icon={<IconFont type="line-operation-filter-shape" />}
                                  >
                                    {t('interaction.options')}
                                  </Button>
                                </PopoverTrigger>
                                <PopoverContent trapFocus autoFocus className="w-80 text-left">
                                  <div className="grid gap-[var(--vds-space-4)]">
                                    <div className="grid gap-[var(--vds-space-2)] [&_h4]:m-0 [&_h4]:text-[length:var(--vds-font-body-lv1)] [&_h4]:font-[var(--vds-fw-medium)] [&_h4]:leading-none [&_h4]:text-[var(--vds-text-primary)] [&_p]:m-0 [&_p]:text-[length:var(--vds-font-body-lv1)] [&_p]:leading-[var(--vds-lh-body-lv1)] [&_p]:text-[var(--vds-text-secondary)]">
                                      <h4>{t('interaction.advanced')}</h4>
                                      <p>{t('interaction.controlledBody')}</p>
                                    </div>
                                    <div className="grid gap-[var(--vds-space-3)]">
                                      <label
                                        className="flex items-center justify-between gap-[var(--vds-space-4)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-primary)] [&_input[type=checkbox]]:h-4 [&_input[type=checkbox]]:w-4 [&_input[type=checkbox]]:accent-[var(--vds-brand-6)]"
                                        htmlFor="debug-mode"
                                      >
                                        <span>{t('interaction.debug')}</span>
                                        <input
                                          id="debug-mode"
                                          title={t('interaction.debug')}
                                          type="checkbox"
                                        />
                                      </label>
                                      <div className="grid grid-cols-[1fr_2fr] items-center gap-[var(--vds-space-4)]">
                                        <Label>{t('interaction.timeout')}</Label>
                                        <Input
                                          className="min-w-0"
                                          defaultValue="5000"
                                          placeholder={t('interaction.milliseconds')}
                                          size="sm"
                                        />
                                      </div>
                                    </div>
                                    <div className="flex justify-end gap-[var(--vds-space-2)]">
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() => setPopoverOpen(false)}
                                      >
                                        {t('interaction.close')}
                                      </Button>
                                      <Button size="sm" onClick={() => setPopoverOpen(false)}>
                                        {t('interaction.apply')}
                                      </Button>
                                    </div>
                                  </div>
                                </PopoverContent>
                              </Popover>
                            </div>
                            {/* atomic:popover:2:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('resizable', activeExample)} id="resizable">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Resizable
                </h2>
                {activeExample === 'resizable' && (
                  <AtomicScenes
                    sampleClassName="grid gap-[var(--vds-space-8)]"
                    onReset={() => {
                      setResizeOffset(0)
                    }}
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'resizable:0',
                        labelKey: 'atomicPreview.resizable.v0.label',
                        descriptionKey: 'atomicPreview.resizable.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:resizable:0:start */}
                            <div className="relative h-[var(--vds-space-10)]">
                              <output>{resizeOffset}</output>
                              <ResizableHandle
                                aria-label={t('interaction.columns')}
                                appearance="invisible"
                                className="!absolute inset-y-0 left-1/2 !h-auto !w-[var(--vds-space-3)]"
                                onOffsetChange={setResizeOffset}
                              />
                            </div>
                            {/* atomic:resizable:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'resizable:1',
                        labelKey: 'atomicPreview.resizable.v1.label',
                        descriptionKey: 'atomicPreview.resizable.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:resizable:1:start */}
                            <div>
                              <div className="h-[300px] overflow-hidden rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)]">
                                <ResizablePanel
                                  animated
                                  leftPanel={
                                    <div className="flex h-full w-full items-center justify-center p-[var(--vds-space-6)] [&_span]:font-[var(--vds-fw-medium)] [&_span]:text-[var(--vds-text-primary)] [&_div]:text-[length:var(--vds-font-body-lv1)] [&_div]:leading-[var(--vds-lh-body-lv1)] [&_div]:text-[var(--vds-text-secondary)] bg-[var(--vds-bg-white-hover)]">
                                      <span>{t('interaction.leftPanel')}</span>
                                    </div>
                                  }
                                  leftWidth="50%"
                                  rightPanel={
                                    <div className="flex h-full w-full items-center justify-center p-[var(--vds-space-6)] [&_span]:font-[var(--vds-fw-medium)] [&_span]:text-[var(--vds-text-primary)] [&_div]:text-[length:var(--vds-font-body-lv1)] [&_div]:leading-[var(--vds-lh-body-lv1)] [&_div]:text-[var(--vds-text-secondary)]">
                                      <span>{t('interaction.rightPanel')}</span>
                                    </div>
                                  }
                                />
                              </div>
                            </div>
                            {/* atomic:resizable:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'resizable:2',
                        labelKey: 'atomicPreview.resizable.v2.label',
                        descriptionKey: 'atomicPreview.resizable.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:resizable:2:start */}
                            <div>
                              <div className="h-[300px] overflow-hidden rounded-[var(--vds-radius-4)] border border-[var(--vds-border-default)]">
                                <ResizablePanel
                                  leftPanel={
                                    <div className="flex h-full w-full items-center justify-center p-[var(--vds-space-6)] [&_span]:font-[var(--vds-fw-medium)] [&_span]:text-[var(--vds-text-primary)] [&_div]:text-[length:var(--vds-font-body-lv1)] [&_div]:leading-[var(--vds-lh-body-lv1)] [&_div]:text-[var(--vds-text-secondary)] bg-[var(--vds-bg-white-hover)] flex-col gap-[var(--vds-space-2)] p-[var(--vds-space-4)] text-center">
                                      <span>{t('interaction.sidebar')}</span>
                                      <div>{t('interaction.initialWidth')}</div>
                                    </div>
                                  }
                                  leftWidth="250px"
                                  rightPanel={
                                    <div className="flex h-full w-full items-center justify-center p-[var(--vds-space-6)] [&_span]:font-[var(--vds-fw-medium)] [&_span]:text-[var(--vds-text-primary)] [&_div]:text-[length:var(--vds-font-body-lv1)] [&_div]:leading-[var(--vds-lh-body-lv1)] [&_div]:text-[var(--vds-text-secondary)]">
                                      <span>{t('interaction.mainContent')}</span>
                                    </div>
                                  }
                                />
                              </div>
                            </div>
                            {/* atomic:resizable:2:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section
                className={exampleSectionClass('toggle-group', activeExample)}
                id="toggle-group"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Toggle and ToggleGroup
                </h2>
                {activeExample === 'toggle-group' && (
                  <AtomicScenes
                    sampleClassName="grid gap-[var(--vds-space-8)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'toggle-group:0',
                        labelKey: 'atomicPreview.toggle-group.v0.label',
                        descriptionKey: 'atomicPreview.toggle-group.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:toggle-group:0:start */}
                            <div>
                              <div className="flex flex-wrap items-center gap-[var(--vds-space-2)] [&_.vds-examples__command-icon]:mr-0 [&_.vds-examples__command-icon]:h-4 [&_.vds-examples__command-icon]:w-4">
                                <Toggle
                                  aria-label={t('interaction.italic')}
                                  pressed={togglePressed}
                                  onPressedChange={setTogglePressed}
                                >
                                  <CommandDemoIcon name="italic" />
                                </Toggle>
                                <span className="m-0 mt-[var(--vds-space-2)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-secondary)]">
                                  {t(togglePressed ? 'interaction.active' : 'interaction.inactive')}
                                </span>
                              </div>
                            </div>
                            {/* atomic:toggle-group:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'toggle-group:1',
                        labelKey: 'atomicPreview.toggle-group.v1.label',
                        descriptionKey: 'atomicPreview.toggle-group.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:toggle-group:1:start */}
                            <div>
                              <div className="flex flex-wrap items-center gap-[var(--vds-space-2)] [&_.vds-examples__command-icon]:mr-0 [&_.vds-examples__command-icon]:h-4 [&_.vds-examples__command-icon]:w-4">
                                <Toggle
                                  aria-label={t('interaction.defaultToggle')}
                                  variant="secondary"
                                >
                                  <CommandDemoIcon name="bold" />
                                </Toggle>
                                <Toggle
                                  aria-label={t('interaction.outlineToggle')}
                                  variant="outline"
                                >
                                  <CommandDemoIcon name="italic" />
                                </Toggle>
                                <Toggle aria-label={t('interaction.smallToggle')} size="sm">
                                  <CommandDemoIcon name="underline" />
                                </Toggle>
                                <Toggle aria-label={t('interaction.largeToggle')} size="lg">
                                  <CommandDemoIcon name="type" />
                                </Toggle>
                              </div>
                            </div>
                            {/* atomic:toggle-group:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'toggle-group:2',
                        labelKey: 'atomicPreview.toggle-group.v2.label',
                        descriptionKey: 'atomicPreview.toggle-group.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:toggle-group:2:start */}
                            <div>
                              <ToggleGroup
                                type="multiple"
                                value={textFormatting}
                                onValueChange={(value) =>
                                  setTextFormatting(Array.isArray(value) ? value : [value])
                                }
                              >
                                <ToggleGroupItem aria-label={t('interaction.bold')} value="bold">
                                  <CommandDemoIcon name="bold" />
                                </ToggleGroupItem>
                                <ToggleGroupItem
                                  aria-label={t('interaction.italic')}
                                  value="italic"
                                >
                                  <CommandDemoIcon name="italic" />
                                </ToggleGroupItem>
                                <ToggleGroupItem
                                  aria-label={t('interaction.underline')}
                                  value="underline"
                                >
                                  <CommandDemoIcon name="underline" />
                                </ToggleGroupItem>
                              </ToggleGroup>
                              <p className="m-0 mt-[var(--vds-space-2)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-secondary)]">
                                {t('interaction.selected', {
                                  value: textFormatting.join(', ') || t('interaction.none'),
                                })}
                              </p>
                            </div>
                            {/* atomic:toggle-group:2:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'toggle-group:3',
                        labelKey: 'atomicPreview.toggle-group.v3.label',
                        descriptionKey: 'atomicPreview.toggle-group.v3.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:toggle-group:3:start */}
                            <div>
                              <ToggleGroup
                                type="single"
                                value={alignment}
                                onValueChange={(value) =>
                                  setAlignment(Array.isArray(value) ? (value[0] ?? '') : value)
                                }
                              >
                                <ToggleGroupItem aria-label={t('interaction.left')} value="left">
                                  <CommandDemoIcon name="alignLeft" />
                                </ToggleGroupItem>
                                <ToggleGroupItem
                                  aria-label={t('interaction.center')}
                                  value="center"
                                >
                                  <CommandDemoIcon name="alignCenter" />
                                </ToggleGroupItem>
                                <ToggleGroupItem aria-label={t('interaction.right')} value="right">
                                  <CommandDemoIcon name="alignRight" />
                                </ToggleGroupItem>
                                <ToggleGroupItem
                                  aria-label={t('interaction.justify')}
                                  value="justify"
                                >
                                  <CommandDemoIcon name="alignJustify" />
                                </ToggleGroupItem>
                              </ToggleGroup>
                              <p className="m-0 mt-[var(--vds-space-2)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-secondary)]">
                                {t('interaction.currentAlignment', {
                                  value: alignment || t('interaction.none'),
                                })}
                              </p>
                            </div>
                            {/* atomic:toggle-group:3:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'toggle-group:4',
                        labelKey: 'atomicPreview.toggle-group.v4.label',
                        descriptionKey: 'atomicPreview.toggle-group.v4.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:toggle-group:4:start */}
                            <div>
                              <div className="flex flex-wrap items-center gap-[var(--vds-space-2)] [&_.vds-examples__command-icon]:mr-0 [&_.vds-examples__command-icon]:h-4 [&_.vds-examples__command-icon]:w-4">
                                <Toggle aria-label={t('interaction.disabledToggle')} disabled>
                                  <CommandDemoIcon name="bold" />
                                </Toggle>
                                <Toggle
                                  aria-label={t('interaction.disabledPressed')}
                                  disabled
                                  pressed
                                >
                                  <CommandDemoIcon name="italic" />
                                </Toggle>
                                <span className="m-0 mt-[var(--vds-space-2)] text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-secondary)] text-[var(--vds-text-tertiary)]">
                                  {t('interaction.disabledBody')}
                                </span>
                              </div>
                            </div>
                            {/* atomic:toggle-group:4:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('tooltip', activeExample)} id="tooltip">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Tooltip
                </h2>
                {activeExample === 'tooltip' && (
                  <AtomicScenes
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'tooltip:0',
                        labelKey: 'atomicPreview.tooltip.v0.label',
                        descriptionKey: 'atomicPreview.tooltip.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:tooltip:0:start */}
                            <TooltipProvider>
                              <div className="flex flex-wrap items-center gap-[var(--vds-space-4)] [&_.vds-tooltip__content_p]:m-0 [&_.iconfont]:text-base [&_.iconfont]:leading-none">
                                <Tooltip consumeEscape={false}>
                                  <TooltipTrigger asChild>
                                    <Button variant="outline">{t('interaction.hover')}</Button>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    <p>{t('interaction.tooltip')}</p>
                                  </TooltipContent>
                                </Tooltip>

                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button>{t('interaction.primary')}</Button>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    <p>{t('interaction.primaryHelp')}</p>
                                  </TooltipContent>
                                </Tooltip>

                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button variant="destructive">{t('delete.confirm')}</Button>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    <p>{t('interaction.irreversible')}</p>
                                  </TooltipContent>
                                </Tooltip>

                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button
                                      aria-label={t('interaction.copy')}
                                      size="sm"
                                      variant="ghost"
                                    >
                                      <IconFont type="line-tool-appendix" />
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    <p>{t('interaction.copy')}</p>
                                  </TooltipContent>
                                </Tooltip>

                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <div
                                      tabIndex={0}
                                      className="inline-block cursor-help text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-secondary)] underline decoration-dotted underline-offset-[3px]"
                                    >
                                      {t('interaction.help')}
                                    </div>
                                  </TooltipTrigger>
                                  <TooltipContent className="max-w-xs">
                                    <p>{t('interaction.helpBody')}</p>
                                  </TooltipContent>
                                </Tooltip>
                              </div>
                            </TooltipProvider>
                            {/* atomic:tooltip:0:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('toast', activeExample)} id="toast">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Toast
                </h2>
                {activeExample === 'toast' && (
                  <AtomicScenes
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'toast:0',
                        labelKey: 'atomicPreview.toast.v0.label',
                        descriptionKey: 'atomicPreview.toast.v0.description',
                        sample: (
                          <>
                            {/* atomic:toast:0:start */}
                            <ToastExampleControls tone="info" />
                            {/* atomic:toast:0:end */}
                          </>
                        ),
                      },
                      {
                        id: 'toast:1',
                        labelKey: 'atomicPreview.toast.v1.label',
                        descriptionKey: 'atomicPreview.toast.v1.description',
                        sample: (
                          <>
                            {/* atomic:toast:1:start */}
                            <ToastExampleControls tone="warning" />
                            {/* atomic:toast:1:end */}
                          </>
                        ),
                      },
                      {
                        id: 'toast:2',
                        labelKey: 'atomicPreview.toast.v2.label',
                        descriptionKey: 'atomicPreview.toast.v2.description',
                        sample: (
                          <>
                            {/* atomic:toast:2:start */}
                            <ToastExampleControls tone="error" />
                            {/* atomic:toast:2:end */}
                          </>
                        ),
                      },
                      {
                        id: 'toast:3',
                        labelKey: 'atomicPreview.toast.v3.label',
                        descriptionKey: 'atomicPreview.toast.v3.description',
                        sample: (
                          <>
                            {/* atomic:toast:3:start */}
                            <ToastExampleControls tone="info" withAction />
                            {/* atomic:toast:3:end */}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section
                className={exampleSectionClass('sheet-drawer', activeExample)}
                id="sheet-drawer"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Sheet and Drawer
                </h2>
                {activeExample === 'sheet-drawer' && (
                  <AtomicScenes
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'sheet-drawer:0',
                        labelKey: 'atomicPreview.sheet-drawer.v0.label',
                        descriptionKey: 'atomicPreview.sheet-drawer.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:sheet-drawer:0:start */}
                            <SheetDrawerExample />
                            {/* atomic:sheet-drawer:0:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('button', activeExample)} id="button">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Button
                </h2>
                {activeExample === 'button' && <ButtonScenes reference={sceneReference} />}
              </section>

              <section
                className={exampleSectionClass('icon-button', activeExample)}
                id="icon-button"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  IconButton
                </h2>
                {activeExample === 'icon-button' && (
                  <GeneralScenes kind="icon-button" reference={sceneReference} />
                )}
              </section>

              <section className={exampleSectionClass('input', activeExample)} id="input">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Input
                </h2>
                {activeExample === 'input' && (
                  <AtomicScenes
                    sampleClassName="grid gap-[var(--vds-space-3)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'input:0',
                        labelKey: 'atomicPreview.input.v0.label',
                        descriptionKey: 'atomicPreview.input.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:input:0:start */}
                            <Input
                              size="standard"
                              label={t('elements.standardInput')}
                              placeholder={t('elements.designControl')}
                            />
                            {/* atomic:input:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'input:1',
                        labelKey: 'atomicPreview.input.v1.label',
                        descriptionKey: 'atomicPreview.input.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:input:1:start */}
                            <Input
                              label={t('elements.input')}
                              placeholder={t('elements.namePlaceholder')}
                            />
                            {/* atomic:input:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'input:2',
                        labelKey: 'atomicPreview.input.v2.label',
                        descriptionKey: 'atomicPreview.input.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:input:2:start */}
                            <Input
                              defaultValue={t('atomicPreview.samples.filled')}
                              label={t('elements.filled')}
                            />
                            {/* atomic:input:2:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'input:3',
                        labelKey: 'atomicPreview.input.v3.label',
                        descriptionKey: 'atomicPreview.input.v3.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:input:3:start */}
                            <PasswordInput
                              label={t('elements.password')}
                              placeholder={t('elements.passwordPlaceholder')}
                            />
                            {/* atomic:input:3:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'input:4',
                        labelKey: 'atomicPreview.input.v4.label',
                        descriptionKey: 'atomicPreview.input.v4.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:input:4:start */}
                            <Input
                              disabled
                              label={t('elements.disabledInput')}
                              placeholder={t('elements.readonly')}
                            />
                            {/* atomic:input:4:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'input:5',
                        labelKey: 'atomicPreview.input.v5.label',
                        descriptionKey: 'atomicPreview.input.v5.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:input:5:start */}
                            <Input
                              error={t('elements.invalidName')}
                              label={t('elements.errorState')}
                              placeholder={t('elements.namePlaceholder')}
                            />
                            {/* atomic:input:5:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'input:6',
                        labelKey: 'atomicPreview.input.v6.label',
                        descriptionKey: 'atomicPreview.input.v6.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:input:6:start */}
                            <SearchBox placeholder={t('elements.searchPlaceholder')} />
                            {/* atomic:input:6:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'input:7',
                        labelKey: 'atomicPreview.input.v7.label',
                        descriptionKey: 'atomicPreview.input.v7.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:input:7:start */}
                            <SearchBox
                              placeholder={t('elements.searchPlaceholder')}
                              trailing={
                                <IconButton
                                  icon={refreshIcon}
                                  label={t('elements.refresh')}
                                  size="xs"
                                  variant="ghost"
                                />
                              }
                            />
                            {/* atomic:input:7:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('badge', activeExample)} id="badge">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Badge
                </h2>
                {activeExample === 'badge' && (
                  <MarkScenes kind="badge" reference={sceneReference} />
                )}
              </section>

              <section
                className={exampleSectionClass('tag', activeExample)}
                data-registry-family="Tag classes"
                id="tag"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Tag
                </h2>
                {activeExample === 'tag' && <MarkScenes kind="tag" reference={sceneReference} />}
              </section>

              <section className={exampleSectionClass('page', activeExample)} id="page">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  {t('page.name')}
                </h2>
                {activeExample === 'page' && (
                  <AtomicScenes
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'page:0',
                        labelKey: 'atomicPreview.page.v0.label',
                        descriptionKey: 'atomicPreview.page.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:page:0:start */}
                            <Page width="reading">
                              <PageHeader
                                title={t('page.title')}
                                description={t('page.description')}
                                actions={
                                  <Button size="standard" disabled>
                                    {t('page.save')}
                                  </Button>
                                }
                              />
                              <PageBody>
                                <PageSection title={t('page.section')} description={t('page.hint')}>
                                  <Card>
                                    <Input
                                      label={t('page.name')}
                                      placeholder={t('page.placeholder')}
                                      size="standard"
                                    />
                                  </Card>
                                </PageSection>
                              </PageBody>
                            </Page>
                            {/* atomic:page:0:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('card', activeExample)} id="card">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Card
                </h2>
                {activeExample === 'card' && (
                  <AtomicScenes
                    sampleClassName="grid gap-[var(--vds-space-3)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'card:0',
                        labelKey: 'atomicPreview.card.v0.label',
                        descriptionKey: 'atomicPreview.card.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:card:0:start */}
                            <Card padding="sm">
                              <div>
                                <strong>Bordered</strong>
                              </div>
                              <div>{t('elements.container')}</div>
                            </Card>
                            {/* atomic:card:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'card:1',
                        labelKey: 'atomicPreview.card.v1.label',
                        descriptionKey: 'atomicPreview.card.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:card:1:start */}
                            <Card padding="md" variant="flat">
                              <div>
                                <strong>Flat</strong>
                              </div>
                              <div>{t('elements.muted')}</div>
                            </Card>
                            {/* atomic:card:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'card:2',
                        labelKey: 'atomicPreview.card.v2.label',
                        descriptionKey: 'atomicPreview.card.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:card:2:start */}
                            <Card padding="lg" variant="elevated">
                              <CardHeader>
                                <CardTitle>Elevated</CardTitle>
                                <CardDescription>CardHeader / Title / Description</CardDescription>
                              </CardHeader>
                              <CardContent>{t('elements.elevatedBody')}</CardContent>
                              <CardFooter>
                                <Button size="sm" variant="secondary">
                                  {t('elements.details')}
                                </Button>
                              </CardFooter>
                            </Card>
                            {/* atomic:card:2:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'card:3',
                        labelKey: 'atomicPreview.card.v3.label',
                        descriptionKey: 'atomicPreview.card.v3.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:card:3:start */}
                            <Card
                              aria-label={t('elements.designContainer')}
                              className="grid gap-[var(--vds-space-3)] [--vds-card-radius:var(--vds-radius-6)]"
                              padding="md"
                            >
                              <CardTitle>{t('elements.designContainerTitle')}</CardTitle>
                              <CardContent>{t('elements.designContainerBody')}</CardContent>
                            </Card>
                            {/* atomic:card:3:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section
                className={exampleSectionClass('floating-toolbar', activeExample)}
                id="floating-toolbar"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  FloatingToolbar
                </h2>
                {activeExample === 'floating-toolbar' && (
                  <AtomicScenes
                    sampleClassName="min-w-0"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'floating-toolbar:0',
                        labelKey: 'atomicPreview.floating-toolbar.v0.label',
                        descriptionKey: 'atomicPreview.floating-toolbar.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:floating-toolbar:0:start */}
                            <div className="grid min-h-32 place-items-center bg-[var(--vds-surface-muted)] p-[var(--vds-space-4)]">
                              <FloatingToolbar
                                moveHandle="surface"
                                style={{
                                  transform: `translate(${floatingToolbarOffset.x}px, ${floatingToolbarOffset.y}px)`,
                                }}
                                onMove={(delta) =>
                                  setFloatingToolbarOffset((previous) => ({
                                    x: previous.x + delta.x,
                                    y: previous.y + delta.y,
                                  }))
                                }
                                actions={
                                  <>
                                    <Button size="sm" variant="ghost">
                                      {t('elements.interpret')}
                                    </Button>
                                    <Button size="sm" variant="ghost">
                                      {t('elements.translate')}
                                    </Button>
                                    <Button size="sm" variant="ghost">
                                      {t('elements.addToChat')}
                                    </Button>
                                  </>
                                }
                                label={t('elements.selectionActions')}
                              />
                            </div>
                            {/* atomic:floating-toolbar:0:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('divider', activeExample)} id="divider">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Divider
                </h2>
                {activeExample === 'divider' && (
                  <AtomicScenes
                    sampleClassName="grid gap-[var(--vds-space-3)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'divider:0',
                        labelKey: 'atomicPreview.divider.v0.label',
                        descriptionKey: 'atomicPreview.divider.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:divider:0:start */}
                            <div className="grid gap-[var(--vds-space-3)]">
                              <span>{t('elements.above')}</span>
                              <Divider />
                              <span>{t('elements.below')}</span>
                            </div>
                            {/* atomic:divider:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'divider:1',
                        labelKey: 'atomicPreview.divider.v1.label',
                        descriptionKey: 'atomicPreview.divider.v1.description',
                        sample: (
                          <>
                            {/* atomic:divider:1:start */}
                            <div className="flex min-w-0 flex-wrap items-center gap-[var(--vds-space-2)]">
                              <span>{t('elements.left')}</span>
                              <Divider orientation="vertical" />
                              <span>{t('elements.right')}</span>
                            </div>
                            {/* atomic:divider:1:end */}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('switch', activeExample)} id="switch">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Switch
                </h2>
                {activeExample === 'switch' && (
                  <AtomicScenes
                    sampleClassName="grid gap-[var(--vds-space-4)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'switch:0',
                        labelKey: 'atomicPreview.switch.v0.label',
                        descriptionKey: 'atomicPreview.switch.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:switch:0:start */}
                            <div className="flex items-center gap-[var(--vds-space-2)]">
                              <Switch id="airplane-mode1" />
                              <Label htmlFor="airplane-mode1">{t('elements.airplane')}</Label>
                            </div>
                            {/* atomic:switch:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'switch:1',
                        labelKey: 'atomicPreview.switch.v1.label',
                        descriptionKey: 'atomicPreview.switch.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:switch:1:start */}
                            <div className="flex items-center gap-[var(--vds-space-2)]">
                              <Switch defaultChecked id="notifications1" />
                              <Label htmlFor="notifications1">{t('elements.push')}</Label>
                            </div>
                            {/* atomic:switch:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'switch:2',
                        labelKey: 'atomicPreview.switch.v2.label',
                        descriptionKey: 'atomicPreview.switch.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:switch:2:start */}
                            <div className="flex items-center gap-[var(--vds-space-2)]">
                              <Switch defaultChecked id="text-switch1" variant="text" />
                              <Label htmlFor="text-switch1">{t('elements.textSwitch')}</Label>
                            </div>
                            {/* atomic:switch:2:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'switch:3',
                        labelKey: 'atomicPreview.switch.v3.label',
                        descriptionKey: 'atomicPreview.switch.v3.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:switch:3:start */}
                            <div className="flex items-center gap-[var(--vds-space-2)]">
                              <Switch id="icon-switch1" variant="icon" />
                              <Label htmlFor="icon-switch1">{t('elements.iconSwitch')}</Label>
                            </div>
                            {/* atomic:switch:3:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'switch:4',
                        labelKey: 'atomicPreview.switch.v4.label',
                        descriptionKey: 'atomicPreview.switch.v4.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:switch:4:start */}
                            <div className="flex items-center gap-[var(--vds-space-2)]">
                              <Switch disabled id="disabled-switch1" />
                              <Label htmlFor="disabled-switch1">
                                {t('elements.disabledSwitch')}
                              </Label>
                            </div>
                            {/* atomic:switch:4:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'switch:5',
                        labelKey: 'atomicPreview.switch.v5.label',
                        descriptionKey: 'atomicPreview.switch.v5.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:switch:5:start */}
                            <div className="flex items-center gap-[var(--vds-space-2)]">
                              <Switch defaultChecked disabled id="disabled-checked1" />
                              <Label htmlFor="disabled-checked1">
                                {t('elements.disabledChecked')}
                              </Label>
                            </div>
                            {/* atomic:switch:5:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('checkbox', activeExample)} id="checkbox">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Checkbox
                </h2>
                {activeExample === 'checkbox' && (
                  <AtomicScenes
                    sampleClassName="grid gap-[var(--vds-space-4)]"
                    reference={sceneReference}
                    onReset={() => setCheckboxSize('medium')}
                    variants={[
                      {
                        id: 'checkbox:0',
                        labelKey: 'atomicPreview.checkbox.v0.label',
                        descriptionKey: 'atomicPreview.checkbox.v0.description',
                        options: (
                          <div className="grid w-fit gap-[var(--vds-space-2)]">
                            <Label>{t('buttonPreview.controls.size')}</Label>
                            <Select
                              value={checkboxSize}
                              onValueChange={(value) =>
                                setCheckboxSize(value === 'small' ? 'small' : 'medium')
                              }
                            >
                              <SelectTrigger
                                className="!w-auto !min-w-0"
                                aria-label={t('buttonPreview.controls.size')}
                              >
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent sizing="content">
                                <SelectItem value="medium">
                                  {t('atomicPreview.dimensions.standard')}
                                </SelectItem>
                                <SelectItem value="small">
                                  {t('atomicPreview.dimensions.small')}
                                </SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                        ),
                        sample: (
                          <>
                            {' '}
                            {/* atomic:checkbox:0:start */}
                            <div className="flex items-center gap-[var(--vds-space-2)]">
                              <Checkbox size={checkboxSize} id="terms1" />
                              <Label htmlFor="terms1">{t('elements.terms')}</Label>
                            </div>
                            {/* atomic:checkbox:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'checkbox:1',
                        labelKey: 'atomicPreview.checkbox.v1.label',
                        descriptionKey: 'atomicPreview.checkbox.v1.description',
                        options: (
                          <div className="grid w-fit gap-[var(--vds-space-2)]">
                            <Label>{t('buttonPreview.controls.size')}</Label>
                            <Select
                              value={checkboxSize}
                              onValueChange={(value) =>
                                setCheckboxSize(value === 'small' ? 'small' : 'medium')
                              }
                            >
                              <SelectTrigger
                                className="!w-auto !min-w-0"
                                aria-label={t('buttonPreview.controls.size')}
                              >
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent sizing="content">
                                <SelectItem value="medium">
                                  {t('atomicPreview.dimensions.standard')}
                                </SelectItem>
                                <SelectItem value="small">
                                  {t('atomicPreview.dimensions.small')}
                                </SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                        ),
                        sample: (
                          <>
                            {' '}
                            {/* atomic:checkbox:1:start */}
                            <div className="flex items-center gap-[var(--vds-space-2)]">
                              <Checkbox size={checkboxSize} defaultChecked id="marketing1" />
                              <Label htmlFor="marketing1">{t('elements.marketing')}</Label>
                            </div>
                            {/* atomic:checkbox:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'checkbox:2',
                        labelKey: 'atomicPreview.checkbox.v2.label',
                        descriptionKey: 'atomicPreview.checkbox.v2.description',
                        options: (
                          <div className="grid w-fit gap-[var(--vds-space-2)]">
                            <Label>{t('buttonPreview.controls.size')}</Label>
                            <Select
                              value={checkboxSize}
                              onValueChange={(value) =>
                                setCheckboxSize(value === 'small' ? 'small' : 'medium')
                              }
                            >
                              <SelectTrigger
                                className="!w-auto !min-w-0"
                                aria-label={t('buttonPreview.controls.size')}
                              >
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent sizing="content">
                                <SelectItem value="medium">
                                  {t('atomicPreview.dimensions.standard')}
                                </SelectItem>
                                <SelectItem value="small">
                                  {t('atomicPreview.dimensions.small')}
                                </SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                        ),
                        sample: (
                          <>
                            {' '}
                            {/* atomic:checkbox:2:start */}
                            <div className="flex items-center gap-[var(--vds-space-2)]">
                              <Checkbox size={checkboxSize} disabled id="disabled1" />
                              <Label disabled htmlFor="disabled1">
                                {t('elements.disabledOption')}
                              </Label>
                            </div>
                            {/* atomic:checkbox:2:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'checkbox:3',
                        labelKey: 'atomicPreview.checkbox.v3.label',
                        descriptionKey: 'atomicPreview.checkbox.v3.description',
                        options: (
                          <div className="grid w-fit gap-[var(--vds-space-2)]">
                            <Label>{t('buttonPreview.controls.size')}</Label>
                            <Select
                              value={checkboxSize}
                              onValueChange={(value) =>
                                setCheckboxSize(value === 'small' ? 'small' : 'medium')
                              }
                            >
                              <SelectTrigger
                                className="!w-auto !min-w-0"
                                aria-label={t('buttonPreview.controls.size')}
                              >
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent sizing="content">
                                <SelectItem value="medium">
                                  {t('atomicPreview.dimensions.standard')}
                                </SelectItem>
                                <SelectItem value="small">
                                  {t('atomicPreview.dimensions.small')}
                                </SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                        ),
                        sample: (
                          <>
                            {' '}
                            {/* atomic:checkbox:3:start */}
                            <Checkbox
                              size={checkboxSize}
                              align="first-line"
                              checked="mixed"
                              label={t('atomicPreview.samples.mixed')}
                            />
                            {/* atomic:checkbox:3:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('radio', activeExample)} id="radio">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Radio
                </h2>
                {activeExample === 'radio' && (
                  <AtomicScenes
                    sampleClassName="grid gap-[var(--vds-space-3)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'radio:0',
                        labelKey: 'atomicPreview.radio.v0.label',
                        descriptionKey: 'atomicPreview.radio.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:radio:0:start */}
                            <Radio
                              checked={false}
                              label={t('elements.compact')}
                              onCheckedChange={() => undefined}
                            />
                            {/* atomic:radio:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'radio:1',
                        labelKey: 'atomicPreview.radio.v1.label',
                        descriptionKey: 'atomicPreview.radio.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:radio:1:start */}
                            <Radio
                              checked
                              label={t('elements.comfortable')}
                              onCheckedChange={() => undefined}
                            />
                            {/* atomic:radio:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'radio:2',
                        labelKey: 'atomicPreview.radio.v2.label',
                        descriptionKey: 'atomicPreview.radio.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:radio:2:start */}
                            <Radio
                              align="first-line"
                              checked
                              label={t('elements.longRadio')}
                              onCheckedChange={() => undefined}
                            />
                            {/* atomic:radio:2:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'radio:3',
                        labelKey: 'atomicPreview.radio.v3.label',
                        descriptionKey: 'atomicPreview.radio.v3.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:radio:3:start */}
                            <Radio
                              checked={false}
                              disabled
                              label={t('elements.unselectedDisabled')}
                              onCheckedChange={() => undefined}
                            />
                            {/* atomic:radio:3:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'radio:4',
                        labelKey: 'atomicPreview.radio.v4.label',
                        descriptionKey: 'atomicPreview.radio.v4.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:radio:4:start */}
                            <Radio
                              checked
                              disabled
                              label={t('elements.selectedDisabled')}
                              onCheckedChange={() => undefined}
                            />
                            {/* atomic:radio:4:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'radio:5',
                        labelKey: 'atomicPreview.radio.v5.label',
                        descriptionKey: 'atomicPreview.radio.v5.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:radio:5:start */}
                            <RadioGroup
                              aria-label={t('elements.mode')}
                              defaultValue="manual"
                              name="example-mode"
                              orientation="horizontal"
                            >
                              <Radio label={t('elements.manual')} value="manual" />
                              <Radio label={t('elements.auto')} value="auto" />
                              <Radio disabled label={t('disclosure.disabled')} value="disabled" />
                            </RadioGroup>
                            {/* atomic:radio:5:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('textarea', activeExample)} id="textarea">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Textarea
                </h2>
                {activeExample === 'textarea' && (
                  <AtomicScenes
                    sampleClassName="grid max-w-md gap-[var(--vds-space-6)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'textarea:0',
                        labelKey: 'atomicPreview.textarea.v0.label',
                        descriptionKey: 'atomicPreview.textarea.v0.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:textarea:0:start */}
                            <div>
                              <Textarea placeholder={t('elements.messagePlaceholder')} />
                            </div>
                            {/* atomic:textarea:0:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'textarea:1',
                        labelKey: 'atomicPreview.textarea.v1.label',
                        descriptionKey: 'atomicPreview.textarea.v1.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:textarea:1:start */}
                            <div className="grid gap-[var(--vds-space-2)]">
                              <Label htmlFor="message1">{t('elements.feedback')}</Label>
                              <Textarea
                                className="min-h-20"
                                id="message1"
                                placeholder={t('elements.feedbackPlaceholder')}
                              />
                            </div>
                            {/* atomic:textarea:1:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'textarea:2',
                        labelKey: 'atomicPreview.textarea.v2.label',
                        descriptionKey: 'atomicPreview.textarea.v2.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:textarea:2:start */}
                            <div className="grid gap-[var(--vds-space-2)]">
                              <Label htmlFor="bio1">{t('elements.bio')}</Label>
                              <Textarea
                                className="min-h-[120px]"
                                defaultValue={t('atomicPreview.samples.biography')}
                                id="bio1"
                                placeholder={t('elements.bioPlaceholder')}
                              />
                            </div>
                            {/* atomic:textarea:2:end */}{' '}
                          </>
                        ),
                      },
                      {
                        id: 'textarea:3',
                        labelKey: 'atomicPreview.textarea.v3.label',
                        descriptionKey: 'atomicPreview.textarea.v3.description',
                        sample: (
                          <>
                            {' '}
                            {/* atomic:textarea:3:start */}
                            <div className="grid gap-[var(--vds-space-2)]">
                              <Label htmlFor="disabled1">{t('elements.disabledState')}</Label>
                              <Textarea
                                defaultValue={t('atomicPreview.samples.disabledText')}
                                disabled
                                id="disabled1"
                                placeholder={t('elements.disabledPlaceholder')}
                              />
                            </div>
                            {/* atomic:textarea:3:end */}{' '}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('select', activeExample)} id="select">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Select
                </h2>
                {activeExample === 'select' && (
                  <AtomicScenes
                    sampleClassName="grid max-w-sm gap-[var(--vds-space-6)]"
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'select:0',
                        labelKey: 'atomicPreview.select.v0.label',
                        descriptionKey: 'atomicPreview.select.v0.description',
                        sample: (
                          <>
                            {/* atomic:select:0:start */}
                            <Select
                              size="standard"
                              label={t('elements.standardSelect')}
                              defaultValue="first"
                            >
                              <option value="first">{t('elements.firstOption')}</option>
                              <option value="second">{t('elements.secondOption')}</option>
                            </Select>
                            {/* atomic:select:0:end */}
                          </>
                        ),
                      },
                      {
                        id: 'select:1',
                        labelKey: 'atomicPreview.select.v1.label',
                        descriptionKey: 'atomicPreview.select.v1.description',
                        sample: (
                          <>
                            {/* atomic:select:1:start */}
                            <Select>
                              <SelectTrigger className="w-full">
                                <SelectValue placeholder={t('elements.themePlaceholder')} />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="light">{t('elements.light')}</SelectItem>
                                <SelectItem value="dark">{t('elements.dark')}</SelectItem>
                                <SelectItem value="system">{t('elements.system')}</SelectItem>
                              </SelectContent>
                            </Select>
                            {/* atomic:select:1:end */}
                          </>
                        ),
                      },
                      {
                        id: 'select:2',
                        labelKey: 'atomicPreview.select.v2.label',
                        descriptionKey: 'atomicPreview.select.v2.description',
                        sample: (
                          <>
                            {/* atomic:select:2:start */}
                            <div className="grid gap-[var(--vds-space-2)]">
                              <Label htmlFor="framework1">{t('elements.framework')}</Label>
                              <Select>
                                <SelectTrigger id="framework1">
                                  <SelectValue placeholder={t('elements.frameworkPlaceholder')} />
                                </SelectTrigger>
                                <SelectContent sizing="content">
                                  <SelectItem value="react">React</SelectItem>
                                  <SelectItem value="vue">Vue.js</SelectItem>
                                  <SelectItem value="angular">Angular</SelectItem>
                                  <SelectItem value="svelte">Svelte</SelectItem>
                                  <SelectItem value="nextjs">Next.js</SelectItem>
                                  <SelectItem value="nuxtjs">Nuxt.js</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                            {/* atomic:select:2:end */}
                          </>
                        ),
                      },
                      {
                        id: 'select:3',
                        labelKey: 'atomicPreview.select.v3.label',
                        descriptionKey: 'atomicPreview.select.v3.description',
                        sample: (
                          <>
                            {/* atomic:select:3:start */}
                            <div className="grid gap-[var(--vds-space-2)]">
                              <Label htmlFor="language1">{t('elements.language')}</Label>
                              <Select defaultValue="typescript">
                                <SelectTrigger id="language1" variant="toolbar">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="javascript">JavaScript</SelectItem>
                                  <SelectItem value="typescript">TypeScript</SelectItem>
                                  <SelectItem value="python">Python</SelectItem>
                                  <SelectItem value="java">Java</SelectItem>
                                  <SelectItem value="go">Go</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                            {/* atomic:select:3:end */}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('loading', activeExample)} id="loading">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Loading
                </h2>
                {activeExample === 'loading' && (
                  <AtomicScenes
                    reference={sceneReference}
                    variants={[
                      {
                        id: 'loading:0',
                        labelKey: 'atomicPreview.loading.v0.label',
                        descriptionKey: 'atomicPreview.loading.v0.description',
                        sample: (
                          <>
                            {/* atomic:loading:0:start */}
                            <LoadingFallback className="py-[var(--vds-space-4)]" />
                            {/* atomic:loading:0:end */}
                          </>
                        ),
                      },
                      {
                        id: 'loading:1',
                        labelKey: 'atomicPreview.loading.v1.label',
                        descriptionKey: 'atomicPreview.loading.v1.description',
                        sample: (
                          <>
                            {/* atomic:loading:1:start */}
                            <Spinner size="sm" />
                            {/* atomic:loading:1:end */}
                          </>
                        ),
                      },
                      {
                        id: 'loading:2',
                        labelKey: 'atomicPreview.loading.v2.label',
                        descriptionKey: 'atomicPreview.loading.v2.description',
                        sample: (
                          <>
                            {/* atomic:loading:2:start */}
                            <Spinner />
                            {/* atomic:loading:2:end */}
                          </>
                        ),
                      },
                      {
                        id: 'loading:3',
                        labelKey: 'atomicPreview.loading.v3.label',
                        descriptionKey: 'atomicPreview.loading.v3.description',
                        sample: (
                          <>
                            {/* atomic:loading:3:start */}
                            <Spinner size="lg" />
                            {/* atomic:loading:3:end */}
                          </>
                        ),
                      },
                      {
                        id: 'loading:4',
                        labelKey: 'atomicPreview.loading.v4.label',
                        descriptionKey: 'atomicPreview.loading.v4.description',
                        sample: (
                          <>
                            {/* atomic:loading:4:start */}
                            <Spinner imageSrc={aiThinking} size="sm" />
                            {/* atomic:loading:4:end */}
                          </>
                        ),
                      },
                      {
                        id: 'loading:5',
                        labelKey: 'atomicPreview.loading.v5.label',
                        descriptionKey: 'atomicPreview.loading.v5.description',
                        sample: (
                          <>
                            {/* atomic:loading:5:start */}
                            <div className="grid gap-[var(--vds-space-3)]">
                              <Skeleton width="80%" />
                              <Skeleton height={24} />
                              <Skeleton height={48} width="60%" />
                            </div>
                            {/* atomic:loading:5:end */}
                          </>
                        ),
                      },
                    ]}
                  />
                )}
              </section>

              <section className={exampleSectionClass('theme', activeExample)} id="theme">
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Theme
                </h2>
                {activeExample === 'theme' && (
                  <GeneralScenes kind="theme" reference={sceneReference} />
                )}
              </section>

              <section
                className={exampleSectionClass('token-swatches', activeExample)}
                id="token-swatches"
              >
                <h2 className="m-0 text-[length:var(--vds-font-subhead)] font-[var(--vds-fw-medium)] leading-[var(--vds-lh-subhead)] text-[var(--vds-text-primary)]">
                  Token Swatches
                </h2>
                {activeExample === 'token-swatches' && (
                  <GeneralScenes kind="token-swatches" reference={sceneReference} />
                )}
              </section>
            </div>
            {!externalNavigation &&
              !selectedOfficialEntry &&
              !selectedOpenUIEntry &&
              selectedConversationEntry?.status !== 'unbuilt' && (
                <CodePreview code={activeExampleCode} />
              )}
          </Showcase>
        </ScrollArea>
      </div>
    </main>
  )
}
