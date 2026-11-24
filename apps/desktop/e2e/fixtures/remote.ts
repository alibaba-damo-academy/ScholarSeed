import { readFileSync } from 'node:fs'
import { chromium, expect } from '@playwright/test'

// The controller supplies a short-lived, lease-scoped CDP connection. Never pass
// the connection headers to the model process or include them in test evidence.
export async function bindRemoteRenderer(binding: string) {
  const { url, headers, renderer } = JSON.parse(binding)
  const browser = await chromium.connectOverCDP(url, { headers })
  try {
    const matches = browser.contexts().flatMap(context => context.pages()).filter(page => page.url() === renderer)
    expect(matches, 'Expected exactly one bound candidate renderer').toHaveLength(1)
    const page = matches[0]
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const script = await page.locator('script[type="module"][src]').first().evaluate(async element => {
      const url = new URL((element as HTMLScriptElement).src)
      if (url.origin !== location.origin) throw new Error('Candidate script origin differs')
      const response = await fetch(url, { cache: 'no-store', redirect: 'error' })
      if (!response.ok) throw new Error('Candidate script unavailable')
      const digest = await crypto.subtle.digest('SHA-256', await response.arrayBuffer())
      return { relativeScript: url.pathname.slice(1), scriptSha256: Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('') }
    })
    const targetId = process.env.SCHOLARSEED_SOURCE_TARGET
    if (targetId) {
      const session = await page.context().newCDPSession(page)
      try {
        const { targetInfo } = await session.send('Target.getTargetInfo')
        expect(targetInfo.targetId).toBe(targetId)
      } finally { await session.detach() }
    } else {
      const manifest = JSON.parse(readFileSync(process.env.SCHOLARSEED_RENDERER_MANIFEST!, 'utf8'))
      expect(script.scriptSha256).toBe(manifest['out/renderer/' + script.relativeScript])
    }
    return { page, script: { ...script, targetId }, errors, disconnect: () => browser.close() }
  } catch (error) {
    await browser.close()
    throw error
  }
}
