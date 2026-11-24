import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import test from 'node:test'
import type { DownloadLoginChoice } from '../browser.ts'
import { createDownloadBrowserTransport, downloadSessionScope } from './paperdownload.ts'

test('download reveals require a live signature from the local Serve', () => {
  const key = randomBytes(32)
  const scope = {
    sessionId: 'own-session',
    runId: 'download-run',
    workspace: 'runs/download-run',
    expires: Math.floor(Date.now() / 1000) + 120,
  }
  const encode = (body: typeof scope) => Buffer.from(JSON.stringify(body)).toString('base64url')
  const signature = (payload: string) => createHmac('sha256', key).update(payload).digest('hex')
  const valid = encode(scope)
  assert.equal(downloadSessionScope(`${valid}.${signature(valid)}`, key), scope.sessionId)
  const other = encode({ ...scope, sessionId: 'other-session' })
  assert.equal(downloadSessionScope(`${other}.${signature(valid)}`, key), null)
  const expired = encode({ ...scope, expires: 0 })
  assert.equal(downloadSessionScope(`${expired}.${signature(expired)}`, key), null)
})

test('a scoped browser opens before downloading, updates intervention and releases its page', async () => {
  const events: string[] = []
  const decisions = new Map<string, (choice: DownloadLoginChoice) => void>()
  let hasPage = false
  const transport = await createDownloadBrowserTransport({
    registry: () => ({
      async createDownloadContext(slot) {
        assert.equal(slot, 1)
        return {
          get session(): never {
            throw new Error('Unexpected cookie access')
          },
          tabIds: () => (hasPage ? ['download-tab'] : []),
          target() {
            throw new Error('Unexpected debugger access')
          },
          attach() {
            throw new Error('Unexpected debugger access')
          },
          async createTarget(url) {
            assert.equal(url, 'about:blank')
            hasPage = true
            return 'download-tab'
          },
          async closeTarget() {},
          async navigate() {},
          setInteractionRequired(required) {
            events.push(`interaction:${required}`)
          },
          setLoginPrompt(prompt, respond) {
            if (prompt) decisions.set(prompt.id, respond)
          },
          async dispose() {
            hasPage = false
            events.push('closed')
          },
        }
      },
      onDebuggerDetach: () => () => {},
      snapshot: () => ({ tabs: [], activeTabId: null, automation: { enabled: false, port: null } }),
    }),
    reveal: (tabId, sessionId) => events.push(`reveal:${sessionId}:${tabId}`),
    log() {},
    handoff() {
      throw new Error('Unexpected file handoff')
    },
  })
  try {
    const connection = JSON.parse(transport.environment)
    assert.equal(isAbsolute(connection.workRoot), true)
    assert.equal((await stat(connection.workRoot)).isDirectory(), true)
    const id = 'ab'.repeat(16)
    const encoded = Buffer.from(
      JSON.stringify({
        sessionId: 'origin',
        runId: 'download',
        workspace: 'runs/download',
        expires: Math.floor(Date.now() / 1000) + 120,
      })
    ).toString('base64url')
    const signed = createHmac('sha256', Buffer.from(transport.scopeKey, 'hex'))
      .update(encoded)
      .digest('hex')
    const request = async (payload: object) => {
      const response = await fetch(`http://127.0.0.1:${connection.port}/download-browser`, {
        method: 'POST',
        headers: { 'x-scholarseed-download-key': connection.key },
        body: JSON.stringify({ id, ...payload }),
      })
      const body: unknown = await response.json()
      assert.ok(body && typeof body === 'object' && 'ok' in body)
      return body
    }
    const post = async (payload: object) => (await request(payload)).ok
    assert.equal(await post({ action: 'acquire', slot: 1 }), false)
    assert.equal(await post({ action: 'acquire', slot: 1, scope: `${encoded}.${signed}` }), true)
    assert.equal(await post({ action: 'ping', interaction: true }), true)
    assert.equal(await post({ action: 'ping', interaction: true }), true)
    const first = { id: '12'.repeat(16), papers: 2 }
    const second = { id: '23'.repeat(16), papers: 1 }
    assert.deepEqual(await request({ action: 'ping', interaction: true, prompt: first }), {
      ok: true,
    })
    decisions.get(first.id)?.('retry')
    decisions.get(first.id)?.('skip')
    assert.deepEqual(await request({ action: 'ping', interaction: true, prompt: first }), {
      ok: true,
      decision: { id: first.id, choice: 'retry' },
    })
    assert.deepEqual(await request({ action: 'ping', interaction: true, prompt: second }), {
      ok: true,
    })
    decisions.get(first.id)?.('retry')
    assert.deepEqual(await request({ action: 'ping', interaction: true, prompt: second }), {
      ok: true,
    })
    decisions.get(second.id)?.('skip')
    assert.deepEqual(await request({ action: 'ping', interaction: true, prompt: second }), {
      ok: true,
      decision: { id: second.id, choice: 'skip' },
    })
    assert.equal(await post({ action: 'ping', interaction: false, prompt: null }), true)
    assert.equal(await post({ action: 'release' }), true)
    assert.deepEqual(events, [
      'reveal:origin:download-tab',
      'interaction:true',
      'reveal:origin:download-tab',
      'reveal:origin:download-tab',
      'reveal:origin:download-tab',
      'interaction:false',
      'closed',
    ])
  } finally {
    await transport.close()
  }
})
