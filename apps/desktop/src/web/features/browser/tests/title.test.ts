import assert from 'node:assert/strict'
import test from 'node:test'
import type { BrowserSnapshot } from '../../../../common/contracts/browser'
import { browserPageTitle, subscribeBrowserPages, subscribeBrowserTitle } from '../title.ts'

const snapshot = {
  tabs: [{ tabId: 'page', title: 'Research', url: 'https://example.org/' }],
  activeTabId: 'page',
  automation: { enabled: false, port: null },
} as BrowserSnapshot

test('active page title falls back to URL and blank pages use the localized host fallback', () => {
  assert.equal(browserPageTitle(snapshot), 'Research')
  assert.equal(
    browserPageTitle({ ...snapshot, tabs: [{ ...snapshot.tabs[0], title: '' }] }),
    'https://example.org/'
  )
  assert.equal(
    browserPageTitle({ ...snapshot, tabs: [{ ...snapshot.tabs[0], url: 'about:blank' }] }),
    ''
  )
})

test('workspace title lookup uses the bound page rather than the globally active page', () => {
  const pages = {
    ...snapshot,
    tabs: [...snapshot.tabs, { ...snapshot.tabs[0], tabId: 'other', title: 'Other research' }],
    activeTabId: 'other',
  }
  assert.equal(browserPageTitle(pages, 'page'), 'Research')
  assert.equal(browserPageTitle(pages, 'other'), 'Other research')
  assert.equal(browserPageTitle(pages, 'missing'), '')
})

test('title subscription rejects a stale seed and late results after unmount', async () => {
  let listener!: (snapshot: BrowserSnapshot) => void
  let seed!: (reply: { ok: true; snapshot: BrowserSnapshot }) => void
  const titles: string[] = []
  const dispose = subscribeBrowserTitle(
    {
      subscribe: (callback) => {
        listener = callback
        return () => undefined
      },
      snapshot: () =>
        new Promise((resolve) => {
          seed = resolve
        }),
    },
    (title) => titles.push(title)
  )
  listener(snapshot)
  seed({ ok: true, snapshot: { ...snapshot, activeTabId: null } })
  await Promise.resolve()
  assert.deepEqual(titles, ['Research'])
  dispose()
  listener(snapshot)
  assert.deepEqual(titles, ['Research'])
})

test('download page cleanup can confirm absence without relying on a queued page update', async () => {
  let listener!: (value: BrowserSnapshot) => void
  const requests: ((reply: { ok: true; snapshot: BrowserSnapshot }) => void)[] = []
  const updates: BrowserSnapshot[] = []
  const confirmed: BrowserSnapshot[] = []
  const missing = { ...snapshot, tabs: [], activeTabId: null }
  const bridge = {
    subscribe: (callback: typeof listener) => {
      listener = callback
      return () => undefined
    },
    snapshot: () =>
      new Promise<{ ok: true; snapshot: BrowserSnapshot }>((resolve) => {
        requests.push(resolve)
      }),
  }
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
  const dispose = subscribeBrowserPages(bridge, (value) => updates.push(value), {
    needed: (value) => !value.tabs.some((page) => page.tabId === 'page'),
    receive: (value) => confirmed.push(value),
  })
  listener(missing)
  listener(missing)
  assert.equal(requests.length, 1)
  requests.shift()!({ ok: true, snapshot })
  await flush()
  assert.deepEqual(updates, [missing, missing])
  assert.deepEqual(confirmed, [snapshot])
  assert.equal(requests.length, 1)

  listener(snapshot)
  requests.shift()!({ ok: true, snapshot: missing })
  await flush()
  assert.deepEqual(updates, [missing, missing, snapshot])
  assert.deepEqual(confirmed, [snapshot, missing])
  assert.equal(requests.length, 0)
  dispose()
})
