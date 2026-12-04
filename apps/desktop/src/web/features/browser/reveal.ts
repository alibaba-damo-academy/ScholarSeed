import { samePageTarget } from '../../../common/contracts/browser.ts'
import type { BrowserBridge } from '../../../common/contracts/browser.ts'

export function subscribeBrowserReveal(
  bridge: Pick<BrowserBridge, 'subscribeReveal' | 'page'>,
  currentSession: () => string | null,
  reveal: (tabId: string, owned: boolean) => void
): () => void {
  let active = true
  let generation = 0
  const unsubscribe = bridge.subscribeReveal?.((request) => {
    const inScope = () => request.sessionId === currentSession()
    if (!bridge.page || !inScope()) return
    const captured = ++generation
    void bridge
      .page({ kind: 'target', tabId: request.target.tabId })
      .then((reply) => {
        if (
          active &&
          captured === generation &&
          inScope() &&
          reply.ok &&
          samePageTarget(reply.target, request.target)
        )
          reveal(request.target.tabId, request.source === 'download')
      })
      .catch((error) => console.error('Browser reveal failed', error))
  })
  return () => {
    active = false
    generation += 1
    unsubscribe?.()
  }
}
