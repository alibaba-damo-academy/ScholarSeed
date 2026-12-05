import assert from 'node:assert/strict'
import test from 'node:test'
import type { BrowserReveal, PageReply } from '../../../../common/contracts/browser'
import { subscribeBrowserReveal } from '../reveal.ts'

const TARGET = { tabId: 'tab', instanceId: 'instance', navigationId: 1 }

test('download reveal only opens the newest target in its own conversation', async () => {
  for (const reverse of [false, true]) {
    let listener!: (request: BrowserReveal) => void
    const pending: Array<() => void> = []
    const revealed: string[] = []
    const dispose = subscribeBrowserReveal(
      {
        subscribeReveal(callback) {
          listener = callback
          return () => {}
        },
        page: (request) =>
          new Promise((resolve) => {
            if (request.kind !== 'target') throw new Error('Unexpected page request')
            pending.push(() => resolve({ ok: true, target: { ...TARGET, tabId: request.tabId } }))
          }),
      },
      () => 'session',
      (tabId, owned) => {
        assert.equal(owned, true)
        revealed.push(tabId)
      }
    )
    listener({ source: 'download', sessionId: 'other', target: TARGET })
    for (const tabId of ['first', 'second'])
      listener({ source: 'download', sessionId: 'session', target: { ...TARGET, tabId } })
    for (const resolve of reverse ? pending.reverse() : pending) resolve()
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(revealed, ['second'])
    dispose()
  }
})

test('download pages revalidate the page and the originating conversation', async () => {
  let listener!: (request: BrowserReveal) => void
  const revealed: string[] = []
  let result: PageReply = { ok: true, target: TARGET }
  let sessionId = 'session'
  const dispose = subscribeBrowserReveal(
    {
      subscribeReveal(callback) {
        listener = callback
        return () => {}
      },
      page: async () => result,
    },
    () => sessionId,
    (tabId, owned) => {
      assert.equal(owned, true)
      revealed.push(tabId)
    }
  )
  listener({ source: 'download', sessionId, target: TARGET })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(revealed, ['tab'])
  result = { ok: true, target: { ...TARGET, navigationId: 2 } }
  listener({ source: 'download', sessionId, target: TARGET })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(revealed, ['tab'])
  result = { ok: true, target: TARGET }
  listener({ source: 'download', sessionId, target: TARGET })
  sessionId = 'other'
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(revealed, ['tab'])
  dispose()
})

test('browser reveal requires the foreground conversation and exact current target', async () => {
  let listener!: (request: BrowserReveal) => void
  let reveals = 0
  let current = 'session'
  let result: PageReply = { ok: true, target: TARGET }
  const dispose = subscribeBrowserReveal(
    {
      subscribeReveal(callback) {
        listener = callback
        return () => {}
      },
      page: async () => result,
    },
    () => current,
    () => {
      reveals += 1
    }
  )
  const settle = () => new Promise((resolve) => setImmediate(resolve))
  listener({ sessionId: 'other', target: TARGET })
  await settle()
  assert.equal(reveals, 0)
  listener({ sessionId: 'session', target: TARGET })
  await settle()
  assert.equal(reveals, 1)
  result = { ok: true, target: { ...TARGET, navigationId: 2 } }
  listener({ sessionId: 'session', target: TARGET })
  await settle()
  assert.equal(reveals, 1)
  result = { ok: true, target: TARGET }
  listener({ sessionId: 'session', target: TARGET })
  current = 'other'
  await settle()
  assert.equal(reveals, 1)
  current = 'session'
  listener({ sessionId: 'session', target: TARGET })
  dispose()
  await settle()
  assert.equal(reveals, 1)
})
