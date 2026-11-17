import { cloneElement, isValidElement, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { File, MoreHorizontal } from 'lucide-react'
import * as UI from '../ui'
import { Markdown, Progress as TransitionProgress } from '../primitive'
import { ToolExecution } from '../business/Execution'
import { ConfirmationCard } from '../primitive/Confirmation'
import { Message } from '../primitive/Message'
import { AttachmentList } from '../primitive/AttachmentList'
import source from './Core.tsx?raw'

export function coreCode(id: string): string {
  const start = source.indexOf(`case '${id}':`)
  if (start < 0) return ''
  const end = source.indexOf('\n    case ', start + 1)
  return source
    .slice(start, end < 0 ? source.indexOf('\n    default:', start) : end)
    .replace(/^case '[^']+': return /, '')
    .trim()
}

export function CoreExample({ id, fallback }: { id: string; fallback?: ReactNode }): ReactNode {
  const { t } = useTranslation('examples')
  const [value, setValue] = useState(false)
  const [tab, setTab] = useState('first')
  switch (id) {
    case 'conversation-messages':
      return <Message text={t('conversation.sampleText')} />
    case 'conversation-context':
      return (
        <AttachmentList
          refs={[
            {
              type: 'file',
              id: 'sample-paper',
              title: t('coreAttachmentTitle'),
              path: '/preview/research.pdf',
              mediaType: 'application/pdf',
              size: 2480128,
            },
          ]}
        />
      )
    case 'attachments':
      return (
        <AttachmentList
          refs={[
            {
              type: 'file',
              id: 'sample-paper',
              title: t('coreAttachmentTitle'),
              path: '/preview/research.pdf',
              mediaType: 'application/pdf',
              size: 2480128,
            },
          ]}
        />
      )
    case 'account-panel':
      return (
        <>
          <UI.Button variant="secondary" onClick={() => setValue(!value)}>
            {t('menu.account-panel')}
          </UI.Button>
          {value && fallback}
        </>
      )
    case 'feedback':
      return (
        <>
          <UI.Button variant="secondary" onClick={() => setValue(!value)}>
            {t('menu.feedback')}
          </UI.Button>
          {value &&
            isValidElement<{ onClose: () => void }>(fallback) &&
            cloneElement(fallback, { onClose: () => setValue(false) })}
        </>
      )
    case 'project-form':
      return (
        <>
          <UI.Button variant="secondary" onClick={() => setValue(!value)}>
            {t('menu.project-form')}
          </UI.Button>
          {value &&
            isValidElement<{ onClose: () => void }>(fallback) &&
            cloneElement(fallback, { onClose: () => setValue(false) })}
        </>
      )
    case 'conversation-confirmation':
      return (
        <ConfirmationCard
          title={t('authorization.title')}
          description={t('authorization.command', { command: 'echo preview' })}
          allowLabel={t('authorization.allow')}
          denyLabel={t('authorization.deny')}
          onAllow={() => setValue(true)}
          onDeny={() => setValue(true)}
          readOnly={value}
        />
      )
    case 'button':
      return <UI.Button>{t('theme.primary')}</UI.Button>
    case 'icon-button':
      return <UI.IconButton label={t('toast.action')} icon={<MoreHorizontal />} />
    case 'input':
      return (
        <UI.Input
          aria-label={t('elements.messagePlaceholder')}
          placeholder={t('elements.messagePlaceholder')}
        />
      )
    case 'textarea':
      return (
        <UI.Textarea
          aria-label={t('elements.messagePlaceholder')}
          placeholder={t('elements.messagePlaceholder')}
        />
      )
    case 'checkbox':
      return (
        <UI.Checkbox
          checked={value}
          onCheckedChange={(checked) => setValue(checked === true)}
          label={t('elements.terms')}
        />
      )
    case 'switch':
      return (
        <div className="flex items-center gap-[var(--vds-space-3)]">
          <UI.Switch checked={value} onCheckedChange={setValue} aria-label={t('elements.push')} />
          <span>{t('elements.push')}</span>
        </div>
      )
    case 'radio':
      return (
        <UI.RadioGroup value={tab} onValueChange={setTab}>
          <UI.Radio value="first" label={t('elements.manual')} />
          <UI.Radio value="second" label={t('elements.auto')} />
        </UI.RadioGroup>
      )
    case 'select':
      return (
        <UI.Select size="standard" label={t('elements.standardSelect')} defaultValue="first">
          <option value="first">{t('elements.firstOption')}</option>
          <option value="second">{t('elements.secondOption')}</option>
        </UI.Select>
      )
    case 'tabs':
      return (
        <UI.Tabs defaultValue="first">
          <UI.TabsList aria-label={t('elements.mode')}>
            <UI.TabsTrigger value="first">{t('elements.firstOption')}</UI.TabsTrigger>
            <UI.TabsTrigger value="second">{t('elements.secondOption')}</UI.TabsTrigger>
          </UI.TabsList>
          <UI.TabsContent value="first">{t('elements.above')}</UI.TabsContent>
          <UI.TabsContent value="second">{t('elements.below')}</UI.TabsContent>
        </UI.Tabs>
      )
    case 'badge':
      return <UI.Badge variant="success">{t('theme.healthy')}</UI.Badge>
    case 'tag':
      return <UI.Tag>{t('theme.semantic')}</UI.Tag>
    case 'card':
      return (
        <UI.Card>
          <UI.CardHeader>
            <UI.CardTitle>{t('theme.workspace')}</UI.CardTitle>
            <UI.CardDescription>{t('theme.description')}</UI.CardDescription>
          </UI.CardHeader>
          <UI.CardFooter>
            <UI.Button>{t('theme.primary')}</UI.Button>
          </UI.CardFooter>
        </UI.Card>
      )
    case 'divider':
      return (
        <div className="grid w-full gap-[var(--vds-space-4)]">
          <span>{t('elements.above')}</span>
          <UI.Divider />
          <span>{t('elements.below')}</span>
        </div>
      )
    case 'alert':
      return <UI.Alert tone="success" title={t('theme.healthy')} description={t('theme.applied')} />
    case 'loading':
      return <UI.Spinner />
    case 'progress-avatar':
      return <UI.ProgressBar value={68} label={t('theme.sync')} />
    case 'empty-copy':
      return <UI.EmptyState title={t('prototype.unbuilt')} />
    case 'link':
      return <UI.Link href="https://example.com">{t('menus.support')}</UI.Link>
    case 'ellipsis-text':
      return <UI.EllipsisText>{t('theme.description')}</UI.EllipsisText>
    case 'label-form':
      return (
        <div className="grid w-full gap-[var(--vds-space-2)]">
          <UI.Label htmlFor="core-name">{t('elements.bio')}</UI.Label>
          <UI.Input id="core-name" placeholder={t('elements.bioPlaceholder')} />
        </div>
      )
    case 'markdown':
      return <Markdown text={t('conversation.messageAnswer')} />
    case 'page':
      return (
        <UI.Page padding="none">
          <UI.PageHeader title={t('theme.workspace')} description={t('theme.description')} />
          <UI.PageBody>{t('elements.above')}</UI.PageBody>
        </UI.Page>
      )
    case 'slider':
      return <UI.Slider defaultValue={[34]} aria-label={t('elements.mode')} />
    case 'calendar':
      return <UI.Calendar />
    case 'accordion':
      return (
        <UI.Accordion mode="single">
          <UI.AccordionItem value="first">
            <UI.AccordionTrigger>{t('theme.workspace')}</UI.AccordionTrigger>
            <UI.AccordionContent>{t('theme.description')}</UI.AccordionContent>
          </UI.AccordionItem>
        </UI.Accordion>
      )
    case 'collapsible':
      return (
        <UI.Collapsible>
          <UI.CollapsibleTrigger>{t('theme.workspace')}</UI.CollapsibleTrigger>
          <UI.CollapsibleContent>{t('theme.description')}</UI.CollapsibleContent>
        </UI.Collapsible>
      )
    case 'dialog':
      return (
        <UI.Dialog>
          <UI.DialogTrigger asChild>
            <UI.Button>{t('sheet.open')}</UI.Button>
          </UI.DialogTrigger>
          <UI.DialogContent>
            <UI.DialogHeader>
              <UI.DialogTitle>{t('sheet.detail')}</UI.DialogTitle>
              <UI.DialogDescription>{t('sheet.description')}</UI.DialogDescription>
            </UI.DialogHeader>
          </UI.DialogContent>
        </UI.Dialog>
      )
    case 'popover':
      return (
        <UI.Popover>
          <UI.PopoverTrigger asChild>
            <UI.Button variant="secondary">{t('sheet.open')}</UI.Button>
          </UI.PopoverTrigger>
          <UI.PopoverContent>{t('sheet.content')}</UI.PopoverContent>
        </UI.Popover>
      )
    case 'tooltip':
      return (
        <UI.TooltipProvider>
          <UI.Tooltip>
            <UI.TooltipTrigger asChild>
              <UI.Button variant="secondary">{t('toast.action')}</UI.Button>
            </UI.TooltipTrigger>
            <UI.TooltipContent>{t('theme.description')}</UI.TooltipContent>
          </UI.Tooltip>
        </UI.TooltipProvider>
      )
    case 'hover-card':
      return (
        <UI.HoverCard>
          <UI.HoverCardTrigger asChild>
            <UI.Button variant="secondary">{t('theme.workspace')}</UI.Button>
          </UI.HoverCardTrigger>
          <UI.HoverCardContent>{t('theme.description')}</UI.HoverCardContent>
        </UI.HoverCard>
      )
    case 'dropdown-menu':
      return (
        <UI.DropdownMenu>
          <UI.DropdownMenuTrigger asChild>
            <UI.Button variant="secondary">{t('toast.action')}</UI.Button>
          </UI.DropdownMenuTrigger>
          <UI.DropdownMenuContent>
            <UI.DropdownMenuItem>{t('toast.undo')}</UI.DropdownMenuItem>
          </UI.DropdownMenuContent>
        </UI.DropdownMenu>
      )
    case 'context-menu':
      return (
        <UI.ContextMenu>
          <UI.ContextMenuTrigger>
            <UI.Card>
              <UI.CardContent>{t('theme.workspace')}</UI.CardContent>
            </UI.Card>
          </UI.ContextMenuTrigger>
          <UI.ContextMenuContent>
            <UI.ContextMenuItem>{t('toast.action')}</UI.ContextMenuItem>
          </UI.ContextMenuContent>
        </UI.ContextMenu>
      )
    case 'scroll-area':
      return (
        <UI.ScrollArea className="h-32">
          <p>{t('theme.description')}</p>
        </UI.ScrollArea>
      )
    case 'aspect-breadcrumb':
      return (
        <UI.Breadcrumb>
          <UI.BreadcrumbList>
            <UI.BreadcrumbItem>
              <UI.BreadcrumbPage>{t('theme.workspace')}</UI.BreadcrumbPage>
            </UI.BreadcrumbItem>
          </UI.BreadcrumbList>
        </UI.Breadcrumb>
      )
    case 'toggle-group':
      return (
        <UI.ToggleGroup
          type="single"
          value={tab}
          onValueChange={(value) => {
            if (typeof value === 'string') setTab(value)
          }}
        >
          <UI.ToggleGroupItem value="first">{t('elements.firstOption')}</UI.ToggleGroupItem>
          <UI.ToggleGroupItem value="second">{t('elements.secondOption')}</UI.ToggleGroupItem>
        </UI.ToggleGroup>
      )
    case 'navigation-tabs':
      return (
        <UI.NavigationTabs
          tabs={[
            { id: 'first', label: t('elements.firstOption') },
            { id: 'second', label: t('elements.secondOption') },
          ]}
          value={tab}
          onValueChange={setTab}
        />
      )
    case 'loading-overlay':
      return (
        <div className="relative h-32 w-full">
          <UI.LoadingOverlay visible />
        </div>
      )
    case 'input-otp':
      return (
        <UI.InputOTP maxLength={4}>
          <UI.InputOTPGroup>
            <UI.InputOTPSlot index={0} />
            <UI.InputOTPSlot index={1} />
            <UI.InputOTPSlot index={2} />
            <UI.InputOTPSlot index={3} />
          </UI.InputOTPGroup>
        </UI.InputOTP>
      )
    case 'icon-font':
      return <File className="size-[var(--vds-icon-10)]" aria-hidden />
    case 'theme':
      return (
        <UI.Card>
          <UI.CardHeader>
            <UI.CardTitle>{t('theme.workspace')}</UI.CardTitle>
          </UI.CardHeader>
          <UI.CardContent>
            <UI.Button>{t('theme.primary')}</UI.Button>
          </UI.CardContent>
        </UI.Card>
      )
    case 'token-swatches':
      return (
        <div className="flex gap-[var(--vds-space-2)]">
          <span className="size-12 rounded-[var(--vds-radius-3)] bg-[var(--vds-brand-bg-default)]" />
          <span className="size-12 rounded-[var(--vds-radius-3)] bg-[var(--vds-bg-gray-default)]" />
          <span className="size-12 rounded-[var(--vds-radius-3)] border border-[var(--vds-border-default)] bg-[var(--vds-bg-white-default)]" />
        </div>
      )
    case 'alert-dialog':
      return (
        <UI.AlertDialog>
          <UI.AlertDialogTrigger asChild>
            <UI.Button variant="secondary">{t('toast.action')}</UI.Button>
          </UI.AlertDialogTrigger>
          <UI.AlertDialogContent>
            <UI.AlertDialogHeader>
              <UI.AlertDialogTitle>{t('sheet.detail')}</UI.AlertDialogTitle>
              <UI.AlertDialogDescription>{t('sheet.description')}</UI.AlertDialogDescription>
            </UI.AlertDialogHeader>
            <UI.AlertDialogFooter>
              <UI.AlertDialogCancel>{t('sheet.close')}</UI.AlertDialogCancel>
              <UI.AlertDialogAction>{t('theme.primary')}</UI.AlertDialogAction>
            </UI.AlertDialogFooter>
          </UI.AlertDialogContent>
        </UI.AlertDialog>
      )
    case 'carousel':
      return (
        <UI.Carousel>
          <UI.CarouselContent>
            <UI.CarouselItem>
              <UI.Card>
                <UI.CardContent>{t('elements.firstOption')}</UI.CardContent>
              </UI.Card>
            </UI.CarouselItem>
            <UI.CarouselItem>
              <UI.Card>
                <UI.CardContent>{t('elements.secondOption')}</UI.CardContent>
              </UI.Card>
            </UI.CarouselItem>
          </UI.CarouselContent>
          <UI.CarouselIndicators />
        </UI.Carousel>
      )
    case 'command':
      return (
        <UI.Command>
          <UI.CommandInput placeholder={t('elements.messagePlaceholder')} />
          <UI.CommandList>
            <UI.CommandItem>{t('theme.workspace')}</UI.CommandItem>
          </UI.CommandList>
        </UI.Command>
      )
    case 'menubar':
      return (
        <UI.Menubar>
          <UI.MenubarMenu>
            <UI.MenubarTrigger>{t('menus.settings')}</UI.MenubarTrigger>
            <UI.MenubarContent>
              <UI.MenubarItem>{t('theme.primary')}</UI.MenubarItem>
            </UI.MenubarContent>
          </UI.MenubarMenu>
        </UI.Menubar>
      )
    case 'navigation-menu':
      return (
        <UI.NavigationMenu>
          <UI.NavigationMenuList>
            <UI.NavigationMenuItem>
              <UI.NavigationMenuLink href="#core">{t('theme.workspace')}</UI.NavigationMenuLink>
            </UI.NavigationMenuItem>
          </UI.NavigationMenuList>
        </UI.NavigationMenu>
      )
    case 'resizable':
      return (
        <div className="h-32 w-full">
          <UI.ResizablePanel
            leftWidth="50%"
            leftPanel={<span>{t('elements.left')}</span>}
            rightPanel={<span>{t('elements.right')}</span>}
          />
        </div>
      )
    case 'table-pagination':
      return (
        <UI.Table>
          <UI.TableHeader>
            <UI.TableRow>
              <UI.TableHead>{t('theme.workspace')}</UI.TableHead>
              <UI.TableHead>{t('theme.semantic')}</UI.TableHead>
            </UI.TableRow>
          </UI.TableHeader>
          <UI.TableBody>
            <UI.TableRow>
              <UI.TableCell>{t('elements.firstOption')}</UI.TableCell>
              <UI.TableCell>
                <UI.Badge variant="success">{t('theme.healthy')}</UI.Badge>
              </UI.TableCell>
            </UI.TableRow>
          </UI.TableBody>
        </UI.Table>
      )
    case 'floating-toolbar':
      return (
        <UI.FloatingToolbar
          label={t('toast.action')}
          actions={<UI.Button size="sm">{t('theme.primary')}</UI.Button>}
        />
      )
    case 'transition-progress':
      return <TransitionProgress title={t('theme.sync')} detail={t('theme.description')} />
    case 'conversation-processing':
      return (
        <ToolExecution
          data={{
            name: 'shell',
            label: t('conversation.tools'),
            status: 'done',
            statusLabel: t('theme.healthy'),
            input: 'echo preview',
            output: 'preview',
          }}
        />
      )
    default:
      return fallback ?? null
  }
}
