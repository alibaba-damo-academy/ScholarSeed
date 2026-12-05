import assert from 'node:assert/strict'
import test from 'node:test'

import { enabledSnapshot, refreshEnabled, setPerceptionAccess } from '../api.ts'

test('anonymous capture makes no requests and a late settings response cannot reenable it', async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const originalFetch = globalThis.fetch
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      scholarseed: { getApiBase: () => '' },
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    },
  })
  const responses: Array<(response: Response) => void> = []
  globalThis.fetch = () => new Promise((resolve) => responses.push(resolve))
  try {
    setPerceptionAccess(false)
    await refreshEnabled()
    assert.equal(responses.length, 0)
    setPerceptionAccess(true)
    const old = refreshEnabled()
    setPerceptionAccess(false)
    setPerceptionAccess(true)
    const current = refreshEnabled()
    assert.equal(responses.length, 2)
    responses[0](new Response(JSON.stringify({ enabled: true, delivery_scope: 'old' })))
    await old
    assert.equal(enabledSnapshot(), false)
    responses[1](new Response(JSON.stringify({ enabled: true, delivery_scope: 'current' })))
    await current
    assert.equal(enabledSnapshot(), true)
    setPerceptionAccess(false)
    assert.equal(enabledSnapshot(), false)
  } finally {
    setPerceptionAccess(false)
    globalThis.fetch = originalFetch
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})
