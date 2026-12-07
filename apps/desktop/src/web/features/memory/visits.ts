import type { MemoryObject } from './collector'

export const VISIT_IDLE_MS = 60000
const MILLISECONDS_PER_SECOND = 1000
export type VisitReason = 'visible' | 'hidden' | 'background' | 'disposed' | 'enabled'
export interface VisitEvent extends MemoryObject {
  event_id: string
  action: 'open' | 'close'
  visit_id: string
  reason: VisitReason
  started_at: number
  ended_at: number
  visible_ms: number
  active_ms: number
  interaction_count: number
}

/** Event-driven estimate; visible time and recent interaction never prove comprehension. */
export class VisitCollector {
  private visit: VisitEvent | null = null
  private sampled = 0
  private activeUntil = 0
  constructor(
    private object: MemoryObject,
    private emit: (event: VisitEvent) => void,
    private now: () => number = Date.now
  ) {}
  private accrue(now: number): void {
    if (!this.visit) return
    this.visit.visible_ms += Math.max(0, now - this.sampled)
    this.visit.active_ms += Math.max(0, Math.min(now, this.activeUntil) - this.sampled)
    this.sampled = Math.max(now, this.sampled)
  }
  visibility(visible: boolean, reason: VisitReason): void {
    const now = this.now()
    if (visible && !this.visit) {
      this.sampled = now
      this.activeUntil = now + VISIT_IDLE_MS
      this.visit = {
        ...this.object,
        event_id: crypto.randomUUID(),
        visit_id: crypto.randomUUID(),
        action: 'open',
        reason,
        started_at: now / MILLISECONDS_PER_SECOND,
        ended_at: now / MILLISECONDS_PER_SECOND,
        visible_ms: 0,
        active_ms: 0,
        interaction_count: 0,
      }
      this.emit({ ...this.visit })
    } else if (!visible && this.visit) {
      this.accrue(now)
      this.emit({
        ...this.visit,
        event_id: crypto.randomUUID(),
        action: 'close',
        reason,
        ended_at: Math.max(now / MILLISECONDS_PER_SECOND, this.visit.started_at),
      })
      this.visit = null
    }
  }
  activity(): void {
    if (!this.visit) return
    const now = this.now()
    this.accrue(now)
    this.activeUntil = now + VISIT_IDLE_MS
    this.visit.interaction_count++
  }
  discard(): void {
    this.visit = null
  }
}

/** Observe only the supplied reader, without recording raw keys or global mouse movement. */
export function watchVisit(
  element: HTMLElement,
  collector: VisitCollector,
  enabled: () => boolean,
  subscribe: (listener: () => void) => () => void
): () => void {
  let intersecting = false
  const document = element.ownerDocument
  const window = document.defaultView!
  const visible = (): boolean => intersecting && element.getClientRects().length > 0
  const update = (reason: VisitReason): void => {
    if (!enabled()) {
      collector.discard()
      return
    }
    const foreground = document.visibilityState === 'visible' && document.hasFocus()
    collector.visibility(visible() && foreground, foreground ? reason : 'background')
  }
  const visibility = (): void => update('visible')
  let focusCheck: ReturnType<typeof setTimeout> | undefined
  const blur = (): void => {
    if (focusCheck) clearTimeout(focusCheck)
    // A child frame taking focus also blurs the host window. Check the whole document.
    focusCheck = setTimeout(() => update('visible'), 0)
  }
  const pagehide = (): void => {
    if (enabled()) collector.visibility(false, 'disposed')
    else collector.discard()
  }
  const activity = (event: Event): void => {
    if (event.isTrusted && enabled() && visible() && document.hasFocus()) collector.activity()
  }
  const observer = new IntersectionObserver((entries) => {
    intersecting = entries.some((entry) => entry.isIntersecting)
    update(intersecting ? 'visible' : 'hidden')
  })
  const frames = new Map<HTMLIFrameElement, () => void>()
  const connectFrames = (): void => {
    for (const [frame, dispose] of frames) {
      if (!frame.isConnected) {
        dispose()
        frames.delete(frame)
      }
    }
    for (const frame of element.querySelectorAll<HTMLIFrameElement>('iframe')) {
      if (frames.has(frame)) continue
      let releaseDocument = (): void => {}
      const bind = (): void => {
        releaseDocument()
        // Cross-origin frames expose no document; never bypass their access boundary.
        const child = frame.contentDocument
        if (!child) return
        child.addEventListener('pointerdown', activity, { passive: true })
        child.addEventListener('wheel', activity, { passive: true })
        child.addEventListener('keydown', activity)
        child.addEventListener('focusin', visibility)
        releaseDocument = () => {
          child.removeEventListener('pointerdown', activity)
          child.removeEventListener('wheel', activity)
          child.removeEventListener('keydown', activity)
          child.removeEventListener('focusin', visibility)
        }
      }
      bind()
      frame.addEventListener('load', bind)
      frames.set(frame, () => {
        releaseDocument()
        frame.removeEventListener('load', bind)
      })
    }
  }
  const frameChanges = new MutationObserver(connectFrames)
  frameChanges.observe(element, { childList: true, subtree: true })
  connectFrames()
  observer.observe(element)
  const unsubscribe = subscribe(() => update('enabled'))
  document.addEventListener('visibilitychange', visibility)
  window.addEventListener('focus', visibility)
  window.addEventListener('blur', blur)
  window.addEventListener('pagehide', pagehide)
  element.addEventListener('pointerdown', activity, { passive: true })
  element.addEventListener('wheel', activity, { passive: true })
  element.addEventListener('keydown', activity)
  return () => {
    if (enabled()) collector.visibility(false, 'disposed')
    else collector.discard()
    observer.disconnect()
    frameChanges.disconnect()
    for (const dispose of frames.values()) dispose()
    if (focusCheck) clearTimeout(focusCheck)
    unsubscribe()
    document.removeEventListener('visibilitychange', visibility)
    window.removeEventListener('focus', visibility)
    window.removeEventListener('blur', blur)
    window.removeEventListener('pagehide', pagehide)
    element.removeEventListener('pointerdown', activity)
    element.removeEventListener('wheel', activity)
    element.removeEventListener('keydown', activity)
  }
}
