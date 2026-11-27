import assert from 'node:assert/strict'
import { createHmac, randomBytes } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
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

test('Serve restart in one Desktop retains the pool owner but rotates transport credentials', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'profile-download-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  let held = false
  let qualified = true
  let checks = 0
  const diagnostics: string[] = []
  const start = () =>
    createDownloadBrowserTransport({
      claimPool() {
        if (held) throw new Error('busy')
        held = true
        return {
          root,
          check() {
            checks += 1
            if (!qualified) throw new Error('not-for-logs')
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
      log: (line) => diagnostics.push(line),
    })
  const first = await start()
  context.after(() => first.close())
  const original = JSON.parse(first.environment)
  const requestOwner = (env: typeof original, payload: object) =>
    fetch(`http://127.0.0.1:${env.port}/download-browser`, {
      method: 'POST',
      headers: { 'x-scholarseed-download-key': env.key },
      body: JSON.stringify({ action: 'owner', id: env.poolOwner, ...payload }),
    })
  const attest = async (env: typeof original, payload: object) =>
    (await requestOwner(env, payload)).json() as Promise<{
      ok: boolean
      poolOwner?: string
      poolRoot?: string
    }>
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
  assert.equal((await attest(original, { scope: 'invalid' })).ok, false)
  assert.equal(checks, 0)
  assert.deepEqual(await attest(original, {}), expected)
  assert.deepEqual(await attest(original, { scope: signedScope }), expected)
  assert.equal((await attest(original, { slot: 1 })).ok, false)
  qualified = false
  assert.equal((await attest(original, {})).ok, false)
  assert.deepEqual(diagnostics, ['[download-browser] request failed: operation_failed'])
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
  assert.equal(current.poolOwner, original.poolOwner)
  assert.notEqual(current.workRoot, original.workRoot)
  assert.notEqual(current.key, original.key)
  assert.deepEqual(await attest(current, {}), expected)
  assert.equal((await requestOwner({ ...current, key: original.key }, {})).status, 403)
  assert.equal((await attest(current, { id: randomBytes(16).toString('hex') })).ok, false)
  assert.notEqual(second.scopeKey, first.scopeKey)
  assert.equal((await attest(current, { scope: signedScope })).ok, false)
})

test('a failed file handoff does not prevent releasing the browser slot', async (context) => {
  let onDownload: BrowserDownloadHandler | undefined
  let staging: string | undefined
  let scratch: string | undefined
  let enabled = true
  let revokeOnHandoff = false
  let rejectHandoff = false
  let interruptBrowserDrain = false
  let poolCloses = 0
  const diagnostics: string[] = []
  const writers: { closed: boolean }[] = []
  const transport = await createDownloadBrowserTransport({
    claimPool: () => ({
      root: join(tmpdir(), 'handoff-pool'),
      check() {},
      close() {
        poolCloses += 1
      },
    }),
    registry: () =>
      enabled
        ? {
            async createDownloadContext(_slot, handler) {
              onDownload = handler
              return {
                get session(): never {
                  throw new Error('unexpected cookie access')
                },
                requireCurrent() {},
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
                async dispose() {
                  if (interruptBrowserDrain) throw new Error('browser drain interrupted')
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
    log: (message) => diagnostics.push(message),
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
  const next = await request({ action: 'acquire', id: nextId, scope, slot: 1 })
  assert.ok(next.ok && 'scratch' in next && typeof next.scratch === 'string')
  const afterExpiry = Date.now() + 61_000
  context.mock.method(Date, 'now', () => afterExpiry)
  const replacement = await request({ action: 'acquire', id, scope, slot: 1 })
  assert.ok(replacement.ok && 'scratch' in replacement && typeof replacement.scratch === 'string')
  await assert.rejects(stat(next.scratch), { code: 'ENOENT' })
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const directory = replacement.scratch
    await writeFile(join(directory, 'held'), 'fixture')
    await chmod(directory, 0o500)
    interruptBrowserDrain = true
    try {
      assert.equal((await request({ action: 'release', id })).ok, false)
      assert.equal((await request({ action: 'ping', id })).ok, false)
      assert.equal((await request({ action: 'acquire', id: nextId, scope, slot: 1 })).ok, false)
      await assert.rejects(transport.close())
      assert.equal(poolCloses, 0)
      interruptBrowserDrain = false
      assert.equal(await transport.close(), 'cleanup-pending')
      assert.equal(poolCloses, 1)
      assert.ok(
        diagnostics.includes('[download-browser] pool released; temporary file cleanup pending')
      )
    } finally {
      await chmod(directory, 0o700)
    }
    await transport.close()
    await assert.rejects(stat(directory), { code: 'ENOENT' })
    assert.equal(poolCloses, 1)
  } else assert.equal((await request({ action: 'release', id })).ok, true)
})

test('transport close never retries an unconfirmed pool release', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'browser-download-unconfirmed-pool-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const failure = new Error('pool owner close unconfirmed')
  let closeAttempts = 0
  const transport = await createDownloadBrowserTransport({
    claimPool: () => ({
      root,
      check() {},
      close() {
        closeAttempts += 1
        if (closeAttempts === 1) throw failure
      },
    }),
    registry: () => null,
    reveal() {},
    log() {},
    handoff() {
      throw new Error('Unexpected file handoff')
    },
  })
  await assert.rejects(transport.close(), (error) => error === failure)
  await assert.rejects(transport.close(), (error) => error === failure)
  assert.equal(closeAttempts, 1)
})

test('a scoped browser opens before downloading, updates intervention and releases its page', async (context) => {
  context.mock.timers.enable({ apis: ['setInterval'] })
  const events: string[] = []
  const logs: string[] = []
  const decisions = new Map<string, (choice: DownloadLoginChoice) => void>()
  let current = true
  let readingStarted!: () => void
  let finishRead!: () => void
  const reading = new Promise<void>((resolve) => {
    readingStarted = resolve
  })
  const finished = new Promise<void>((resolve) => {
    finishRead = resolve
  })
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
                get session() {
                  return {
                    cookies: {
                      get: async () => {
                        readingStarted()
                        await finished
                        return [{ name: 'fixture', value: 'not-for-delivery' }]
                      },
                    },
                  } as unknown as WebContents['session']
                },
                requireCurrent() {
                  if (!current) throw new Error('target_closed')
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
    log: (line) => logs.push(line),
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
    const sweep = async () => {
      context.mock.timers.tick(1_000)
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    await sweep()
    await sweep()
    assert.deepEqual(logs, ['[download-browser] target sync failed'])
    hasPage = false
    await sweep()
    hasPage = true
    await sweep()
    assert.deepEqual(logs, Array(2).fill('[download-browser] target sync failed'))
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
    const inFlight = once(socket, 'message')
    socket.send(JSON.stringify({ id: 2, method: 'Storage.getCookies' }))
    await reading
    current = false
    finishRead()
    const deniedRead = JSON.parse((await inFlight)[0].toString())
    assert.equal(deniedRead.error.message, 'target_closed')
    assert.ok(!('result' in deniedRead))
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
