import type { BrowserWindow, WebContentsView } from 'electron'
import { PORTAL_LAYERS } from '../../common/contracts/portal.ts'

export const NATIVE_LAYERS = PORTAL_LAYERS
export type NativeLayer = (typeof NATIVE_LAYERS)[number]
const stacks = new WeakMap<BrowserWindow, Map<WebContentsView, NativeLayer>>()

export function liveNativeContents(view: WebContentsView | null | undefined) {
  // Electron clears the view's contents before delivering its destroyed event.
  const contents = view?.webContents
  return contents && !contents.isDestroyed() ? contents : undefined
}

export function registerNativeLayer(
  window: BrowserWindow,
  view: WebContentsView,
  layer: NativeLayer
): void {
  const stack = stacks.get(window) ?? new Map<WebContentsView, NativeLayer>()
  stacks.set(window, stack)
  const contents = liveNativeContents(view)
  if (stack.has(view) || !contents) return
  stack.set(view, layer)
  contents.once('destroyed', () => {
    stack.delete(view)
  })
}

export function raiseNativeLayers(window: BrowserWindow): void {
  if (window.isDestroyed()) return
  const stack = stacks.get(window)
  if (!stack) return
  const children = window.contentView.children
  const ordered = children
    .filter(
      (view): view is WebContentsView =>
        stack.has(view as WebContentsView) && Boolean(liveNativeContents(view as WebContentsView))
    )
    .sort(
      (left, right) =>
        NATIVE_LAYERS.indexOf(stack.get(left)!) - NATIVE_LAYERS.indexOf(stack.get(right)!)
    )
  if (ordered.every((view, index) => children[children.length - ordered.length + index] === view))
    return
  for (const view of ordered) window.contentView.addChildView(view)
}

export function isFrontmostNativeLayer(window: BrowserWindow, view: WebContentsView): boolean {
  if (window.isDestroyed()) return false
  const stack = stacks.get(window)
  return (
    window.contentView.children
      .slice()
      .reverse()
      .find(
        (candidate) =>
          stack?.has(candidate as WebContentsView) &&
          liveNativeContents(candidate as WebContentsView) &&
          (candidate as WebContentsView).getVisible()
      ) === view
  )
}
