import type { BrowserBridge, BrowserSnapshot } from '../../../common/contracts/browser'

const BLANK_PAGE = 'about:blank'

export function browserPageTitle(snapshot: BrowserSnapshot, tabId = snapshot.activeTabId): string {
  const active = snapshot.tabs.find((tab) => tab.tabId === tabId)
  return !active || active.url === BLANK_PAGE ? '' : active.title.trim() || active.url
}

export function subscribeBrowserTitle(
  bridge: Pick<BrowserBridge, 'subscribe' | 'snapshot'>,
  publish: (title: string) => void
): () => void {
  return subscribeBrowserPages(bridge, (snapshot) => publish(browserPageTitle(snapshot)))
}

export function subscribeBrowserPages(
  bridge: Pick<BrowserBridge, 'subscribe' | 'snapshot'>,
  publish: (snapshot: BrowserSnapshot) => void,
  confirmation?: {
    needed(snapshot: BrowserSnapshot): boolean
    receive(snapshot: BrowserSnapshot): void
  }
): () => void {
  let active = true
  let revision = 0
  let pending = false
  let pendingRefresh = false
  const refresh = () => {
    if (pending) {
      pendingRefresh = true
      return
    }
    pending = true
    const captured = revision
    void bridge
      .snapshot()
      .then((reply) => {
        if (!active || !reply.ok) return
        confirmation?.receive(reply.snapshot)
        if (revision === captured) publish(reply.snapshot)
      })
      .catch((error) => console.error('Browser title snapshot failed', error))
      .finally(() => {
        pending = false
        if (active && pendingRefresh) {
          pendingRefresh = false
          refresh()
        }
      })
  }
  const unsubscribe = bridge.subscribe((snapshot) => {
    if (!active) return
    revision += 1
    publish(snapshot)
    if (confirmation?.needed(snapshot)) refresh()
  })
  refresh()
  return () => {
    active = false
    unsubscribe()
  }
}
