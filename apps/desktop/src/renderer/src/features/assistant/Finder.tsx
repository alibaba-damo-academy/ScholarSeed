import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { FindPanel } from '../../components/primitive/FindPanel'
import { conversationMatches, nextOccurrence } from './find'

const MATCH_HIGHLIGHT = 'conversation-find-match'
const ACTIVE_HIGHLIGHT = 'conversation-find-active'

export function ConversationFinder({
  root,
  boundaryRef,
  headerTarget,
  focusRequest,
  onClose,
}: {
  root: React.RefObject<HTMLDivElement | null>
  boundaryRef?: React.RefObject<HTMLElement | null>
  headerTarget?: HTMLDivElement | null
  focusRequest: number
  onClose: () => void
}): React.JSX.Element {
  const { t } = useTranslation(['assistant', 'ui'])
  const inputRef = useRef<HTMLInputElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [anchor, setAnchor] = useState({ x: 0, y: 0, height: 0, width: 0 })
  const [ranges, setRanges] = useState<Range[]>([])
  const [active, setActive] = useState(0)
  const [inline, setInline] = useState(false)
  const inlineRef = useRef(false)
  const selection = useRef<{ start: number | null; end: number | null } | null>(null)

  useLayoutEffect(() => {
    if (!headerTarget) {
      inlineRef.current = false
      setInline(false)
      return
    }
    const update = () => {
      const required = Number.parseFloat(
        getComputedStyle(headerTarget).getPropertyValue('--vds-conversation-find-width')
      )
      const nextInline = headerTarget.getBoundingClientRect().width >= required
      if (inlineRef.current === nextInline) return
      const input = inputRef.current
      if (input && document.activeElement === input) {
        selection.current = { start: input.selectionStart, end: input.selectionEnd }
      }
      inlineRef.current = nextInline
      setInline(nextInline)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(headerTarget)
    return () => observer.disconnect()
  }, [headerTarget])

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current
      if (selection.current && input) {
        input.focus({ preventScroll: true })
        input.setSelectionRange(selection.current.start, selection.current.end)
        selection.current = null
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [inline])

  useLayoutEffect(() => {
    previousFocus.current = document.activeElement as HTMLElement | null
    return () => {
      if (previousFocus.current?.isConnected) previousFocus.current.focus({ preventScroll: true })
    }
  }, [])

  useLayoutEffect(() => {
    const content = root.current
    if (!content) return
    const boundary = boundaryRef?.current ?? content
    const updateAnchor = () => {
      const { y } = content.getBoundingClientRect()
      const { x, width } = boundary.getBoundingClientRect()
      const inset = Number.parseFloat(getComputedStyle(content).paddingRight) || 0
      setAnchor({ x, y, width: Math.max(0, width - inset), height: 0 })
    }
    updateAnchor()
    const observer = new ResizeObserver(updateAnchor)
    observer.observe(content)
    if (boundary !== content) observer.observe(boundary)
    window.addEventListener('resize', updateAnchor)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', updateAnchor)
    }
  }, [boundaryRef, root])

  useEffect(() => {
    // The positioned popover is hidden until its first layout has been measured.
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true })
      inputRef.current?.select()
    })
    return () => cancelAnimationFrame(frame)
  }, [focusRequest])

  useLayoutEffect(() => {
    const content = root.current
    if (!content) return
    const refresh = () => {
      const matches = conversationMatches(content, query)
      setRanges(matches)
      setActive((current) => Math.min(current, Math.max(0, matches.length - 1)))
    }
    refresh()
    const observer = new MutationObserver(refresh)
    observer.observe(content, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['hidden', 'aria-hidden'],
    })
    return () => observer.disconnect()
  }, [query, root])

  useLayoutEffect(() => {
    const highlights = CSS.highlights
    const all = new Highlight(...ranges)
    const selected = new Highlight(...(ranges[active] ? [ranges[active]] : []))
    selected.priority = 1
    highlights.set(MATCH_HIGHLIGHT, all)
    highlights.set(ACTIVE_HIGHLIGHT, selected)
    return () => {
      if (highlights.get(MATCH_HIGHLIGHT) === all) highlights.delete(MATCH_HIGHLIGHT)
      if (highlights.get(ACTIVE_HIGHLIGHT) === selected) highlights.delete(ACTIVE_HIGHLIGHT)
    }
  }, [ranges, active])

  useEffect(() => {
    const match = ranges[active]
    const content = root.current
    if (!match || !content) return
    const bounds = match.getBoundingClientRect()
    const viewport = content.getBoundingClientRect()
    if (bounds.top < viewport.top || bounds.bottom > viewport.bottom) {
      content.scrollTop += bounds.top - viewport.top - viewport.height / 2
    }
  }, [ranges, active, root])

  const panel = (
    <FindPanel
      inline={inline}
      showClose={false}
      actionsClassName="gap-[var(--vds-ai-header-actions-gap)]"
      className="w-[var(--vds-conversation-find-width)] max-w-full text-[length:var(--vds-font-body-lv1)] font-[var(--vds-fw-regular)] text-[var(--vds-text-primary)] [&_[role=status]]:translate-y-[var(--vds-space-half)]"
      anchor={anchor}
      input={inputRef}
      testId="conversation-find"
      text={text}
      trapFocus={false}
      dismissOnOutsidePointerDown={false}
      canNavigate={text === query && ranges.length > 0}
      labels={{
        title: t('find.label'),
        move: t('ui:floatingWindow.move', { title: t('find.label') }),
        previous: t('find.previous'),
        next: t('find.next'),
        close: t('find.close'),
        status:
          query && text === query
            ? ranges.length
              ? t('find.count', { current: active + 1, total: ranges.length })
              : t('find.empty')
            : '',
      }}
      onText={(value, composing) => {
        setText(value)
        if (composing || value === query) return
        setQuery(value)
        setActive(0)
      }}
      onSubmit={(direction) => {
        if (text !== query) return
        setActive((current) =>
          nextOccurrence(current, direction === 'forward' ? 1 : -1, ranges.length)
        )
      }}
      onClose={onClose}
    />
  )
  return inline && headerTarget ? createPortal(panel, headerTarget) : panel
}
