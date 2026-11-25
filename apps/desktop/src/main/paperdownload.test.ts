import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import test from 'node:test'
import type { DownloadItem, WebContents } from 'electron'
import { WebSocket } from 'ws'
import type { DownloadLoginChoice } from '../browser.ts'
import type { BrowserDownloadHandler } from './browser.ts'
import {
  createDownloadBrowserTransport,
  downloadSessionScope,
  nativeCookie,
} from './paperdownload.ts'

test('download cookie import requires a valid publisher hostname and secure SameSite=None', () => {
  const base = { name: 'login', value: 'fixture', domain: 'publisher.example' }
  for (const domain of [
    '',
    '.com',
    '..example.org',
    'example.org:443',
    'example.org?part',
    'example.org#part',
    'example.org\\path',
    '127.0.0.1',
    '[::1]',
    'bad..example',
    '-bad.example',
    'A B.example',
  ]) {
    assert.throws(() => nativeCookie({ ...base, domain }), /^Error: invalid_cookie$/)
  }
  assert.throws(() => nativeCookie({ ...base, sameSite: 'None' }), /^Error: invalid_cookie$/)
  assert.equal(nativeCookie({ ...base, secure: true, sameSite: 'None' }).sameSite, 'no_restriction')
})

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

test('a live qualified transport alone attests its pool; restart retains only stable state', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'profile-download-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  let held = false
  let qualified = true
  const start = () =>
    createDownloadBrowserTransport({
      claimPool() {
        if (held) throw new Error('busy')
        held = true
        return {
          root,
          check() {
            if (!qualified) throw new Error('changed')
          },
          close() {
            held = false
          },
        }
      },
      registry: () => null,
      handoff() {
        throw new Error('unexpected download')
      },
      reveal() {},
      log() {},
    })
  const first = await start()
  context.after(() => first.close())
  const original = JSON.parse(first.environment)
  const attest = async (env: typeof original, payload: object) =>
    (
      await fetch(`http://127.0.0.1:${env.port}/download-browser`, {
        method: 'POST',
        headers: { 'x-scholarseed-download-key': env.key },
        body: JSON.stringify({ action: 'owner', id: env.poolOwner, ...payload }),
      })
    ).json() as Promise<{ ok: boolean; poolOwner?: string; poolRoot?: string }>
  const scope = Buffer.from(
    JSON.stringify({
      sessionId: 'conversation',
      runId: 'run',
      workspace: 'runs/run',
      expires: Math.floor(Date.now() / 1000) + 120,
    })
  ).toString('base64url')
  const signedScope = `${scope}.${createHmac('sha256', Buffer.from(first.scopeKey, 'hex')).update(scope).digest('hex')}`
  assert.match(original.poolOwner, /^[0-9a-f]{32}$/)
  const expected = { ok: true, poolRoot: root, poolOwner: original.poolOwner }
  assert.deepEqual(await attest(original, {}), expected)
  assert.deepEqual(await attest(original, { scope: signedScope }), expected)
  assert.equal((await attest(original, { scope: 'invalid' })).ok, false)
  assert.equal((await attest(original, { slot: 1 })).ok, false)
  qualified = false
  assert.equal((await attest(original, {})).ok, false)
  qualified = true
  await writeFile(join(root, 'receipt'), 'retained')
  await assert.rejects(start(), /busy/)
  await first.close()
  await assert.rejects(stat(original.workRoot), { code: 'ENOENT' })
  assert.equal(await readFile(join(root, 'receipt'), 'utf8'), 'retained')
  const second = await start()
  context.after(() => second.close())
  const current = JSON.parse(second.environment)
  assert.equal(current.poolRoot, root)
  assert.notEqual(current.poolOwner, original.poolOwner)
  assert.notEqual(current.workRoot, original.workRoot)
  assert.notEqual(current.key, original.key)
  assert.equal((await attest(current, { id: original.poolOwner })).ok, false)
  assert.equal((await attest(current, { scope: signedScope })).ok, false)
})

test('a failed file handoff does not prevent releasing the browser slot', async (context) => {
  let onDownload: BrowserDownloadHandler | undefined
  let staging: string | undefined
  let scratch: string | undefined
  let enabled = true
  let revokeOnHandoff = false
  let rejectHandoff = false
  const writers: { closed: boolean }[] = []
  const transport = await createDownloadBrowserTransport({
    claimPool: () => ({ root: join(tmpdir(), 'handoff-pool'), check() {}, close() {} }),
    registry: () =>
      enabled
        ? {
            async createDownloadContext(_slot, handler) {
              onDownload = handler
              return {
                get session(): never {
                  throw new Error('unexpected cookie access')
                },
                tabIds: () => ['download-tab'],
                target: () =>
                  ({ getTitle: () => 'download', getURL: () => 'about:blank' }) as WebContents,
                attach(): never {
                  throw new Error('unexpected debugger access')
                },
                createTarget: async () => 'download-tab',
                async closeTarget() {},
                async navigate() {},
                setInteractionRequired() {},
                setLoginPrompt() {},
                async dispose() {},
              }
            },
            onDebuggerDetach: () => () => {},
            snapshot: () => ({
              tabs: [],
              activeTabId: null,
              automation: { enabled: false, port: null },
            }),
          }
        : null,
    log() {},
    reveal() {},
    handoff() {
      if (rejectHandoff) throw new Error('writer_unavailable')
      if (revokeOnHandoff) enabled = false
      const writer = { closed: false }
      writers.push(writer)
      return {
        copy() {
          throw new Error('copy failed')
        },
        close() {
          writer.closed = true
        },
      }
    },
  })
  const connection = JSON.parse(transport.environment)
  let client: WebSocket | undefined
  context.after(async () => {
    client?.terminate()
    await transport.close().catch(() => undefined)
    for (const folder of [staging, scratch, connection.workRoot])
      if (folder) await rm(folder, { recursive: true, force: true })
  })
  const encoded = Buffer.from(
    JSON.stringify({
      sessionId: 'origin',
      runId: 'download',
      workspace: 'runs/download',
      expires: Math.floor(Date.now() / 1000) + 120,
    })
  ).toString('base64url')
  const signature = createHmac('sha256', Buffer.from(transport.scopeKey, 'hex'))
    .update(encoded)
    .digest('hex')
  const scope = `${encoded}.${signature}`
  const request = async (payload: object) => {
    const response = await fetch(`http://127.0.0.1:${connection.port}/download-browser`, {
      method: 'POST',
      headers: { 'x-scholarseed-download-key': connection.key },
      body: JSON.stringify(payload),
    })
    const body = await response.json()
    assert.ok(body && typeof body === 'object' && 'ok' in body)
    return body
  }
  const id = 'ab'.repeat(16)
  const nextId = 'cd'.repeat(16)
  const leased = await request({ action: 'acquire', id, scope, slot: 1 })
  assert.equal(leased.ok, true)
  assert.ok('scratch' in leased && typeof leased.scratch === 'string')
  assert.ok('endpoint' in leased && typeof leased.endpoint === 'string')
  scratch = leased.scratch
  assert.ok(scratch)
  const downloadPath = join(scratch, 'destination')
  await mkdir(downloadPath)
  client = new WebSocket(leased.endpoint)
  await once(client, 'open')
  const command = async (method: string, params: object) => {
    const reply = new Promise<Buffer>((resolve) => {
      const receive = (data: Buffer) => {
        if (JSON.parse(data.toString()).id !== 1) return
        client!.off('message', receive)
        resolve(data)
      }
      client!.on('message', receive)
    })
    client!.send(JSON.stringify({ id: 1, method, params }))
    return JSON.parse((await reply).toString())
  }
  const configure = (directory: string) =>
    command('Browser.setDownloadBehavior', {
      behavior: 'allowAndName',
      eventsEnabled: true,
      downloadPath: directory,
    })
  assert.deepEqual(await configure(downloadPath), { id: 1, result: {} })
  assert.deepEqual(await configure(downloadPath), { id: 1, result: {} })
  assert.equal(writers.length, 1)
  const anotherPath = join(scratch, 'second-worker')
  await mkdir(anotherPath)
  rejectHandoff = true
  assert.equal((await configure(anotherPath)).error.message, 'writer_unavailable')
  assert.deepEqual(writers, [{ closed: false }])
  assert.deepEqual(await configure(downloadPath), { id: 1, result: {} })
  rejectHandoff = false
  assert.deepEqual(await configure(anotherPath), { id: 1, result: {} })
  assert.deepEqual(writers, [{ closed: true }, { closed: false }])
  assert.equal(
    (
      await command('Storage.setCookies', {
        cookies: Array(257).fill({ name: 'test', value: 'x', domain: 'example.org' }),
      })
    ).error.message,
    'invalid_cookie'
  )
  const item = Object.assign(new EventEmitter(), {
    setSavePath(path: string) {
      staging = dirname(path)
    },
    getURL: () => 'https://example.invalid/paper.pdf',
    getFilename: () => 'paper.pdf',
    getTotalBytes: () => 1,
    getReceivedBytes: () => 1,
  })
  assert.ok(onDownload)
  onDownload(item as unknown as DownloadItem, 'download-tab')
  assert.equal((await configure(downloadPath)).error.message, 'download_in_progress')
  item.emit('done', null, 'completed')
  revokeOnHandoff = true
  assert.equal((await configure(downloadPath)).error.message, 'lease_closed')
  assert.equal((await request({ action: 'release', id })).ok, true)
  assert.deepEqual(writers, [{ closed: true }, { closed: true }, { closed: true }])
  enabled = true
  assert.equal((await request({ action: 'acquire', id: nextId, scope, slot: 1 })).ok, true)
  assert.equal((await request({ action: 'release', id: nextId })).ok, true)
})

test('a scoped browser opens before downloading, updates intervention and releases its page', async () => {
  const events: string[] = []
  const decisions = new Map<string, (choice: DownloadLoginChoice) => void>()
  let hasPage = false
  let enabled = true
  const transport = await createDownloadBrowserTransport({
    claimPool: () => ({ root: join(tmpdir(), 'browser-scope-pool'), check() {}, close() {} }),
    registry: () =>
      enabled
        ? {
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
            snapshot: () => ({
              tabs: [],
              activeTabId: null,
              automation: { enabled: false, port: null },
            }),
          }
        : null,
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
    const acquired = await request({ action: 'acquire', slot: 1, scope: `${encoded}.${signed}` })
    assert.equal(acquired.ok, true)
    assert.ok('endpoint' in acquired && typeof acquired.endpoint === 'string')
    const socket = new WebSocket(acquired.endpoint)
    await once(socket, 'open')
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
    enabled = false
    const denied = once(socket, 'message')
    socket.send(JSON.stringify({ id: 1, method: 'Storage.getCookies' }))
    assert.equal(JSON.parse((await denied)[0].toString()).error.message, 'lease_closed')
    assert.equal(await post({ action: 'ping' }), false)
    await transport.revoke()
    assert.equal(await post({ action: 'acquire', slot: 1, scope: `${encoded}.${signed}` }), false)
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
    await assert.rejects(stat(JSON.parse(transport.environment).workRoot), { code: 'ENOENT' })
  }
})
