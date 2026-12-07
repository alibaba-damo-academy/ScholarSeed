import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useApp } from '../../store'
import { CANVAS_TAB_PREFIX, canvasTabId, openCanvasWorkbench } from './session'

interface CanvasEntry {
  id: string
  title: string
  content: React.ReactNode
  sessionId: string | null
  node: HTMLDivElement
  inline?: HTMLElement
  inlineVisible: boolean
  target?: HTMLElement
  full: boolean
  parked: boolean
  lastSize: { width: number; height: number } | null
}
interface CanvasRegistry {
  entries: Map<string, CanvasEntry>
  subscribe: (listener: () => void) => () => void
  attach: (id: string, title: string, content: React.ReactNode, inline: HTMLElement) => void
  detach: (id: string, inline: HTMLElement) => void
  setInlineVisible: (id: string, visible: boolean) => void
  measure: (id: string, width: number, height: number) => void
  target: (id: string, element: HTMLElement | null) => void
  open: (id: string) => void
  close: (id: string) => void
}
const CanvasContext = createContext<CanvasRegistry | null>(null)
const CanvasLocation = createContext<{ full: boolean; parked?: boolean; open?: () => void }>({
  full: false,
})

export const useCanvasLocation = () => useContext(CanvasLocation)

function recordElementSize(entry: CanvasEntry, element: HTMLElement | undefined): void {
  if (!element) return
  const rect = element.getBoundingClientRect()
  if (rect.width > 0 && rect.height > 0) {
    entry.lastSize = { width: Math.ceil(rect.width), height: Math.ceil(rect.height) }
  }
}

function applyParkedGeometry(entry: CanvasEntry, parked: boolean): void {
  // Dynamic geometry comes from the last measured live workbench/inline bounds so a
  // parked iframe keeps its layout tree instead of collapsing to 0x0 while hidden.
  if (parked && entry.lastSize) {
    entry.node.style.width = `${entry.lastSize.width}px`
    entry.node.style.height = `${entry.lastSize.height}px`
    return
  }
  entry.node.style.removeProperty('width')
  entry.node.style.removeProperty('height')
}

function move(entry: CanvasEntry, target: HTMLElement): void {
  if (entry.node.parentElement === target) return
  if (!entry.node.isConnected) target.appendChild(entry.node)
  else {
    const container = target as HTMLElement & {
      moveBefore: (node: Node, child: Node | null) => void
    }
    if (typeof container.moveBefore !== 'function')
      throw new Error('canvas_state_preserving_move_unavailable')
    container.moveBefore(entry.node, null)
  }
}

export function CanvasProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const { state, set, act } = useApp()
  const stateRef = useRef(state)
  stateRef.current = state
  const actions = useRef(act)
  actions.current = act
  const parking = useRef<HTMLDivElement>(null)
  const [, changed] = useState(0)
  const registry = useMemo<CanvasRegistry>(() => {
    const entries = new Map<string, CanvasEntry>()
    const targets = new Map<string, HTMLElement>()
    const listeners = new Set<() => void>()
    const emit = (): void => {
      changed((version) => version + 1)
      listeners.forEach((listener) => listener())
    }
    const hasTab = (id: string): boolean =>
      stateRef.current.tabs.some((tab) => tab.id === canvasTabId(id))
    const inCurrentSession = (entry: CanvasEntry): boolean =>
      Boolean(entry.sessionId && entry.sessionId === stateRef.current.activeSession)
    const place = (entry: CanvasEntry): boolean => {
      const previousFull = entry.full
      const previousParked = entry.parked
      const previousParent = entry.node.parentElement
      if (entry.target) {
        recordElementSize(entry, entry.target)
        entry.full = true
        entry.parked = false
        applyParkedGeometry(entry, false)
        move(entry, entry.target)
      } else if (entry.inline && entry.inlineVisible) {
        entry.full = false
        entry.parked = false
        applyParkedGeometry(entry, false)
        move(entry, entry.inline)
        recordElementSize(entry, entry.inline)
      } else {
        recordElementSize(entry, entry.node)
        entry.full = false
        entry.parked = true
        applyParkedGeometry(entry, true)
        if (parking.current) move(entry, parking.current)
      }
      return (
        previousFull !== entry.full ||
        previousParked !== entry.parked ||
        previousParent !== entry.node.parentElement
      )
    }
    return {
      entries,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      attach(id, title, content, inline) {
        let entry = entries.get(id)
        if (!entry) {
          const node = document.createElement('div')
          node.className = 'h-full min-h-0 min-w-0'
          parking.current?.appendChild(node)
          entry = {
            id,
            title,
            content,
            node,
            inlineVisible: true,
            full: false,
            parked: false,
            lastSize: null,
            sessionId: stateRef.current.activeSession,
          }
          entries.set(id, entry)
        }
        entry.inline = inline
        entry.content = content
        entry.target = targets.get(id)
        place(entry)
        emit()
      },
      detach(id, inline) {
        const entry = entries.get(id)
        if (!entry || entry.inline !== inline) return
        recordElementSize(entry, entry.node)
        entry.inline = undefined
        if (!entry.target && !hasTab(id) && !inCurrentSession(entry)) {
          entry.node.remove()
          entries.delete(id)
        } else {
          place(entry)
        }
        emit()
      },
      setInlineVisible(id, visible) {
        const entry = entries.get(id)
        if (!entry || entry.inlineVisible === visible) return
        if (!visible) recordElementSize(entry, entry.inline ?? entry.node)
        entry.inlineVisible = visible
        if (place(entry)) emit()
      },
      measure(id, width, height) {
        const entry = entries.get(id)
        if (!entry || width <= 0 || height <= 0) return
        entry.lastSize = { width: Math.ceil(width), height: Math.ceil(height) }
      },
      target(id, element) {
        if (element) targets.set(id, element)
        else targets.delete(id)
        const entry = entries.get(id)
        if (!entry) return
        if (!element) recordElementSize(entry, entry.target ?? entry.node)
        entry.target = element ?? undefined
        place(entry)
        emit()
      },
      close: (id) => actions.current.closeWorkbenchTab(canvasTabId(id)),
      open(id) {
        const entry = entries.get(id)
        const sessionId = entry?.sessionId
        if (!sessionId) return
        set((current) =>
          current.activeSession === sessionId
            ? openCanvasWorkbench(current, sessionId, id, entry.title)
            : {}
        )
      },
    }
  }, [set])
  useEffect(() => {
    for (const entry of registry.entries.values()) {
      const id = canvasTabId(entry.id)
      if (
        !entry.inline &&
        !entry.target &&
        !state.tabs.some((tab) => tab.id === id) &&
        (!entry.sessionId || entry.sessionId !== state.activeSession)
      ) {
        entry.node.remove()
        registry.entries.delete(entry.id)
        changed((version) => version + 1)
      }
    }
  }, [registry, state.tabs, state.activeSession])
  return (
    <CanvasContext.Provider value={registry}>
      <div
        ref={parking}
        inert
        aria-hidden="true"
        className="pointer-events-none invisible fixed top-0 left-0 h-0 w-0 overflow-hidden"
      />
      {children}
      {[...registry.entries.values()].map((entry) =>
        createPortal(
          <CanvasLocation.Provider
            value={{
              full: entry.full,
              parked: entry.parked,
              open: () => registry.open(entry.id),
            }}
          >
            {entry.content}
          </CanvasLocation.Provider>,
          entry.node,
          entry.id
        )
      )}
    </CanvasContext.Provider>
  )
}

export function CanvasMount({
  id,
  title,
  children,
  renderInline,
}: {
  id: string
  title: string
  children: React.ReactNode
  renderInline?: (
    location:
      | {
          full: boolean
          open: () => void
          close: () => void
          setInlineVisible: (visible: boolean) => void
        }
      | undefined,
    content: React.ReactNode
  ) => React.JSX.Element
}): React.JSX.Element {
  const registry = useContext(CanvasContext)
  const inline = useRef<HTMLDivElement>(null)
  const full = useSyncExternalStore(
    registry?.subscribe ?? (() => () => undefined),
    () => registry?.entries.get(id)?.full ?? false
  )
  useLayoutEffect(() => {
    if (!registry || !inline.current) return
    registry.attach(id, title, children, inline.current)
  }, [registry, id, title, children])
  useLayoutEffect(() => {
    const element = inline.current
    return () => {
      if (registry && element) registry.detach(id, element)
    }
  }, [registry, id])
  const content = registry ? <div ref={inline} className="min-h-0 min-w-0" /> : children
  if (!renderInline) return <>{content}</>
  const location = registry
    ? {
        full,
        open: () => registry.open(id),
        close: () => registry.close(id),
        setInlineVisible: (visible: boolean) => registry.setInlineVisible(id, visible),
      }
    : undefined
  return renderInline(location, content)
}

export function CanvasTarget({ tabId }: { tabId: string }): React.JSX.Element | null {
  const { state } = useApp()
  return state.workbenchLayout.open ? <CanvasSurface tabId={tabId} /> : null
}

function CanvasSurface({ tabId }: { tabId: string }): React.JSX.Element {
  const registry = useContext(CanvasContext)
  const target = useRef<HTMLDivElement>(null)
  const id = decodeURIComponent(tabId.slice(CANVAS_TAB_PREFIX.length))
  const { t } = useTranslation('conversation')
  const present = useSyncExternalStore(
    registry?.subscribe ?? (() => () => undefined),
    () => registry?.entries.has(id) ?? false
  )
  useLayoutEffect(() => {
    const element = target.current
    if (!element || !registry) return
    registry.target(id, element)
    const updateSize = (): void => {
      const rect = element.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) registry.measure(id, rect.width, rect.height)
    }
    updateSize()
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => updateSize())
    observer?.observe(element)
    return () => {
      observer?.disconnect()
      registry.target(id, null)
    }
  }, [registry, id])
  return (
    <div className="h-full min-h-0 min-w-0 p-[var(--space-3)]" ref={target}>
      {!present && <p role="status">{t('canvas.reopen')}</p>}
    </div>
  )
}
