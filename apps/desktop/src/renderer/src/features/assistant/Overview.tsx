import { MemoryUpdates } from '../memory/Updates'
import React from 'react'
import { ListTodo } from 'lucide-react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import {
  OverviewActionsContext,
  SessionArtifacts,
  OVERVIEW_CARD_CLASS,
} from '../../components/business/SessionArtifacts'
import {
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ScrollArea,
  Tooltip,
} from '../../components/ui'
import { activeThread, useApp } from '../../store'
import { OverviewReferences } from './References'
import { OverviewFileActions, OverviewLiteratureActions } from './Artifacts'
import type { SessionArtifact } from '../../model'
import { ArtifactDirectory } from './Directory'

const OverviewLayoutContext = React.createContext<{
  reserveSpace: boolean
  target: HTMLDivElement | null
  setTarget: React.Dispatch<React.SetStateAction<HTMLDivElement | null>>
  open: boolean
  setOpen: React.Dispatch<React.SetStateAction<boolean>>
} | null>(null)

export function TaskOverviewLayout({
  reserveSpace,
  children,
}: {
  reserveSpace: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const [target, setTarget] = React.useState<HTMLDivElement | null>(null)
  const [open, setOpen] = React.useState(false)
  return (
    <OverviewLayoutContext.Provider value={{ reserveSpace, target, setTarget, open, setOpen }}>
      {children}
    </OverviewLayoutContext.Provider>
  )
}

export function TaskOverviewBody({
  children,
  scrollbarRef,
}: {
  children: React.ReactNode
  scrollbarRef?: React.Ref<HTMLDivElement>
}): React.JSX.Element {
  const host = React.useContext(OverviewLayoutContext)
  const reserved = host?.reserveSpace ?? false
  const body = React.useRef<HTMLDivElement>(null)
  const [overlay, setOverlay] = React.useState(false)
  React.useLayoutEffect(() => {
    const element = body.current
    if (!reserved || !element) return
    const update = (): void => {
      const minimum = Number.parseFloat(
        getComputedStyle(element).getPropertyValue('--vds-task-overview-dock-min-width')
      )
      setOverlay(element.getBoundingClientRect().width < minimum)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [reserved])
  return (
    <div
      ref={body}
      className={`relative flex min-h-0 min-w-0 flex-1${reserved ? '' : ' flex-col'}`}
    >
      <div
        className={reserved ? 'flex min-h-0 min-w-0 flex-1 flex-col' : 'contents'}
        data-testid="task-overview-conversation"
      >
        {children}
      </div>
      {host?.reserveSpace && (
        <div
          ref={host.setTarget}
          hidden={!host.open}
          className={`h-full min-h-0 w-[calc(var(--vds-task-overview-width)+var(--vds-space-8))] max-w-full shrink-0 px-[var(--vds-space-4)] pb-[var(--vds-space-3)] pt-[var(--vds-space-2)]${overlay ? ' pointer-events-none absolute inset-y-0 right-0 z-[var(--vds-z-surface-panel)]' : ''}`}
          data-testid="task-overview-dock"
          data-layout={overlay ? 'overlay' : 'docked'}
        />
      )}
      <div ref={scrollbarRef} className="pointer-events-none absolute inset-0" />
    </div>
  )
}

export function TaskOverview({
  menuItem = false,
  children,
  icon = <ListTodo />,
  openForSessionId,
  openForSessionIds,
}: {
  menuItem?: boolean
  children?: React.ReactNode
  icon?: React.ReactNode
  openForSessionId?: string | null
  openForSessionIds?: readonly string[]
}): React.JSX.Element {
  return (
    <Overview
      menuItem={menuItem}
      icon={icon}
      openForSessionId={openForSessionId}
      openForSessionIds={openForSessionIds}
    >
      {children}
    </Overview>
  )
}

function Overview({
  menuItem,
  children,
  icon,
  openForSessionId,
  openForSessionIds,
}: {
  menuItem: boolean
  children?: React.ReactNode
  icon: React.ReactNode
  openForSessionId?: string | null
  openForSessionIds?: readonly string[]
}): React.JSX.Element {
  const { state, act } = useApp()
  const thread = activeThread(state)
  const [directory, setDirectory] = React.useState<SessionArtifact | null>(null)
  React.useEffect(() => setDirectory(null), [thread.sessionId])
  return (
    <>
      <OverviewPanel
        sessionId={thread.sessionId}
        openForSessionId={openForSessionId}
        openForSessionIds={openForSessionIds}
        menuItem={menuItem}
        icon={icon}
        onOpenDirectory={thread.sessionId ? setDirectory : undefined}
      >
        {children}
      </OverviewPanel>
      {directory && thread.sessionId && (
        <ArtifactDirectory
          artifact={directory}
          sessionId={thread.sessionId}
          onClose={() => setDirectory(null)}
          onOpen={act.openFilePreview}
        />
      )}
    </>
  )
}

function OverviewPanel({
  menuItem,
  onOpenDirectory,
  children,
  icon,
  sessionId,
  openForSessionId,
  openForSessionIds,
}: {
  menuItem: boolean
  onOpenDirectory?: (artifact: SessionArtifact) => void
  children?: React.ReactNode
  icon: React.ReactNode
  sessionId?: string | null
  openForSessionId?: string | null
  openForSessionIds?: readonly string[]
}): React.JSX.Element {
  const { act, set } = useApp()
  const { t } = useTranslation('components')
  const [open, setOpen] = React.useState(false)
  const requested = Boolean(
    sessionId && (sessionId === openForSessionId || openForSessionIds?.includes(sessionId))
  )
  React.useEffect(() => {
    setOpen(requested)
  }, [sessionId, requested])
  const host = React.useContext(OverviewLayoutContext)
  const reserved = Boolean(host?.reserveSpace && host.target && !menuItem)
  const setHostOpen = host?.setOpen
  const panelId = React.useId()
  React.useLayoutEffect(() => {
    setHostOpen?.(open)
    return () => setHostOpen?.(false)
  }, [open, setHostOpen])
  const boundaryRef = React.useRef<HTMLElement | null>(null)
  const horizontalAnchorRef = React.useRef<HTMLElement | null>(null)
  const toolbarRef = React.useRef<HTMLElement | null>(null)
  const [anchorBottom, setAnchorBottom] = React.useState<number | undefined>(undefined)
  const [rightOffset, setRightOffset] = React.useState(0)
  const [anchorPosition, setAnchorPosition] =
    React.useState<React.ComponentProps<typeof PopoverContent>['position']>()
  const bindTrigger = React.useCallback((element: HTMLButtonElement | null): void => {
    toolbarRef.current = element?.closest<HTMLElement>('.vds-ai-head-actions') ?? null
    horizontalAnchorRef.current =
      element?.closest<HTMLElement>('[data-testid="workspace-conversation"]') ?? toolbarRef.current
  }, [])
  const bindBoundary = React.useCallback((element: HTMLDivElement | null): void => {
    boundaryRef.current = element?.parentElement ?? null
  }, [])
  React.useLayoutEffect(() => {
    const anchor = toolbarRef.current
    if (!open || !anchor) return
    const update = (): void => {
      const rect = anchor.getBoundingClientRect()
      setAnchorBottom(rect.bottom)
      setRightOffset(
        Math.max(
          0,
          window.innerWidth -
            (horizontalAnchorRef.current?.getBoundingClientRect().right ?? rect.right)
        )
      )
      setAnchorPosition((previous) =>
        previous?.kind === 'anchor' &&
        previous.top === rect.top &&
        previous.bottom === rect.bottom &&
        previous.left === rect.left &&
        previous.width === rect.width
          ? previous
          : {
              kind: 'anchor',
              top: rect.top,
              bottom: rect.bottom,
              left: rect.left,
              width: rect.width,
            }
      )
    }
    // Pane transitions can move the toolbar without resizing it.
    let frame = 0
    const follow = (): void => {
      update()
      frame = requestAnimationFrame(follow)
    }
    const observer = new ResizeObserver(update)
    observer.observe(anchor)
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    update()
    if (!reserved) frame = requestAnimationFrame(follow)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open, reserved])
  const actionsOpen = React.useRef(false)
  const changeOpen = (next: boolean): void => {
    if (!actionsOpen.current) setOpen(next)
  }
  const contentClassName =
    'group/task-overview max-h-[var(--vds-task-overview-max-height)] w-[var(--vds-task-overview-width)] max-w-[var(--vds-popover-available-width)] gap-0 overflow-hidden !border-0 !bg-transparent !p-0 !shadow-none text-[var(--vds-text-primary)]'
  const content = (
    <OverviewActionsContext.Provider
      value={(next) => {
        actionsOpen.current = next
      }}
    >
      <ScrollArea
        shadow="auto"
        overlay
        overlayScrollOnly
        verticalControls={{
          previous: t('overview.scrollUp'),
          next: t('overview.scrollDown'),
          variant: 'disclosure',
        }}
        className={`[--vds-scroll-area-vertical-control-inset:var(--vds-space-2)] ${reserved ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : 'max-h-[inherit]'}`}
        viewportClassName={reserved ? 'min-h-0 max-h-none flex-1' : undefined}
        viewportProps={{
          className: '[--vds-scroll-area-track-inset:var(--vds-space-2)]',
          'data-testid': 'task-overview-scroll',
          'aria-label': t('overview.title'),
        }}
      >
        <div ref={bindBoundary} className="grid gap-[var(--vds-space-1)] py-[var(--vds-space-2)]">
          {children}
          <div className={OVERVIEW_CARD_CLASS}>
            <SessionArtifacts
              boundaryRef={boundaryRef}
              onOpenDirectory={onOpenDirectory}
              onOpened={menuItem ? () => setOpen(false) : undefined}
              renderActions={(file) => (
                <OverviewFileActions file={file} boundaryRef={boundaryRef} />
              )}
              renderLiteratureActions={(document) => (
                <OverviewLiteratureActions document={document} />
              )}
            />
          </div>
          <section className={OVERVIEW_CARD_CLASS} data-testid="task-overview-references">
            <OverviewReferences
              boundaryRef={boundaryRef}
              onOpened={() => {
                if (menuItem) setOpen(false)
              }}
            />
          </section>
          <MemoryUpdates
            sessionId={sessionId}
            onOpenFile={(file) => {
              set((current) => ({
                workbenchLayout: {
                  ...current.workbenchLayout,
                  open: true,
                  full: false,
                  taskTab: false,
                  conversationFull: false,
                  swapped: false,
                },
              }))
              act.openFilePreview({
                path: file.path,
                title: file.name,
                source: { kind: 'memory', path: file.path },
              })
              if (menuItem) setOpen(false)
            }}
          />
        </div>
      </ScrollArea>
    </OverviewActionsContext.Provider>
  )
  if (reserved)
    return (
      <>
        <Tooltip content={t('overview.title')} side="bottom">
          <IconButton
            ref={bindTrigger}
            variant="ghostIcon"
            size="md"
            label={t('overview.title')}
            title={undefined}
            icon={icon}
            aria-pressed={open}
            aria-expanded={open}
            aria-controls={panelId}
            data-testid="task-overview-toggle"
            onClick={() => setOpen((previous) => !previous)}
          />
        </Tooltip>
        {open &&
          createPortal(
            <section
              id={panelId}
              aria-label={t('overview.panel')}
              data-testid="task-overview"
              data-presentation="reserved"
              className={`pointer-events-auto flex !max-h-full flex-col rounded-[var(--vds-radius-6)] ${contentClassName}`}
            >
              {content}
            </section>,
            host!.target!
          )}
      </>
    )
  if (menuItem)
    return (
      <DropdownMenuSub open={open} onOpenChange={changeOpen}>
        <DropdownMenuSubTrigger data-testid="task-overview-toggle">
          {icon}
          {t('overview.title')}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent
          aria-label={t('overview.panel')}
          data-testid="task-overview"
          className={contentClassName}
        >
          {content}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    )
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      dismissOnEscape={false}
      dismissOnOutsidePointerDown={false}
    >
      <Tooltip content={t('overview.title')} side="bottom">
        <PopoverTrigger asChild>
          <IconButton
            ref={bindTrigger}
            variant="ghostIcon"
            size="md"
            title={undefined}
            label={t('overview.title')}
            icon={icon}
            aria-pressed={open}
            data-testid="task-overview-toggle"
          />
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent
        position={anchorPosition}
        horizontalAnchorRef={horizontalAnchorRef}
        align="end"
        side="bottom"
        aria-label={t('overview.panel')}
        data-testid="task-overview"
        // Measured toolbar geometry keeps the expanded panel below its trigger.
        style={
          {
            '--vds-task-overview-right-offset': `${rightOffset}px`,
            ...(anchorBottom === undefined
              ? {}
              : {
                  '--vds-task-overview-max-height': `calc(100dvh - ${anchorBottom}px - var(--vds-space-6) - var(--vds-space-2))`,
                }),
          } as React.CSSProperties
        }
        className={`!z-[var(--vds-z-inline-flyout)] !right-[calc(var(--vds-task-overview-right-offset)+var(--vds-space-4))] mt-[var(--vds-space-4)] ${contentClassName}`}
      >
        {content}
      </PopoverContent>
    </Popover>
  )
}
