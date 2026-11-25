import assert from 'node:assert/strict'
import test from 'node:test'
import { Server } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { acceptCdpClient, authorizedUpgrade, createCdpBroker } from './cdp.ts'
import type { BrowserRegistry } from './browser.ts'
import { connect } from 'node:net'
import { EventEmitter, once } from 'node:events'
import { WebSocket, WebSocketServer } from 'ws'
import type { WebContents } from 'electron'
import { setImmediate as nextTurn } from 'node:timers/promises'

for (const nested of [false, true])
  for (const lifecycle of [
    'live',
    'closed',
    'revoked',
    'disconnected',
    'destroyed',
    'detached',
    'parent-closed',
  ])
    test(`worker detach leaves native callback before dispatch (${nested ? 'iframe' : 'root'}, ${lifecycle})`, async () => {
      const messages: {
        id?: number
        method?: string
        result?: { targetInfos: { targetId: string }[] }
        params?: { targetInfo?: { type?: string } }
      }[] = []
      const calls: { method: string; params: unknown; sessionId: unknown; reentrant: boolean }[] =
        []
      let inCallback = false
      let revoked = false
      let destroyed = false
      let attached = true
      const debuggerSession = Object.assign(new EventEmitter(), {
        isAttached: () => attached,
        detach() {
          attached = false
        },
        async sendCommand(method: string, params?: unknown, sessionId?: unknown) {
          calls.push({ method, params, sessionId, reentrant: inCallback })
          return method === 'Page.getFrameTree'
            ? { frameTree: { frame: { id: 'root-frame' } } }
            : {}
        },
      })
      const contents = {
        debugger: debuggerSession,
        isDestroyed: () => destroyed,
        getTitle: () => 'fixture',
        getURL: () => 'about:blank',
      } as unknown as WebContents
      const registry = {
        externalTabIds: () => ['owned'],
        externalTarget: () => {
          if (revoked) throw new Error('revoked')
          return contents
        },
        attachExternal: () => contents,
        onDebuggerDetach: () => () => {},
      } as unknown as BrowserRegistry
      const socket = Object.assign(new EventEmitter(), {
        readyState: WebSocket.OPEN as number,
        send(data: string) {
          messages.push(JSON.parse(data))
        },
        close() {
          this.readyState = WebSocket.CLOSED
        },
      })
      const broker = acceptCdpClient(socket as unknown as WebSocket, registry)
      const command = async (id: number, method: string, params: object = {}) => {
        socket.emit('message', Buffer.from(JSON.stringify({ id, method, params })))
        await nextTurn()
        return messages.find((message) => message.id === id)!
      }
      const targets = await command(1, 'Target.getTargets')
      await command(2, 'Target.attachToTarget', {
        targetId: targets.result!.targetInfos[0].targetId,
        flatten: true,
      })
      if (nested) {
        debuggerSession.emit(
          'message',
          {},
          'Target.attachedToTarget',
          {
            sessionId: 'native-frame',
            targetInfo: { targetId: 'child-frame', type: 'iframe' },
            waitingForDebugger: true,
          },
          ''
        )
        assert.equal(
          messages.filter((message) => message.method === 'Target.attachedToTarget').length,
          2
        )
      }
      calls.length = 0
      inCallback = true
      debuggerSession.emit(
        'message',
        {},
        'Target.attachedToTarget',
        {
          sessionId: 'native-worker',
          targetInfo: { targetId: 'worker', type: 'worker' },
          waitingForDebugger: true,
        },
        nested ? 'native-frame' : ''
      )
      inCallback = false
      assert.deepEqual(calls, [], 'destructive command ran inside native attachment callback')
      if (lifecycle === 'closed') socket.readyState = WebSocket.CLOSED
      if (lifecycle === 'revoked') revoked = true
      if (lifecycle === 'disconnected') broker.disconnectTab('owned', 'closed')
      if (lifecycle === 'destroyed') destroyed = true
      if (lifecycle === 'detached') attached = false
      if (lifecycle === 'parent-closed') {
        if (nested)
          debuggerSession.emit(
            'message',
            {},
            'Target.detachedFromTarget',
            { sessionId: 'native-frame' },
            ''
          )
        else broker.disconnectTab('owned', 'closed')
      }
      await nextTurn()
      assert.deepEqual(
        calls,
        lifecycle === 'live'
          ? [
              {
                method: 'Target.detachFromTarget',
                params: { sessionId: 'native-worker' },
                sessionId: nested ? 'native-frame' : undefined,
                reentrant: false,
              },
            ]
          : []
      )
      assert.equal(
        messages.some((message) => message.params?.targetInfo?.type === 'worker'),
        false
      )
      socket.emit('close')
    })

test('Fetch commands require an owned context and a live owned session without URL overrides', async () => {
  for (const owned of [false, true]) {
    const calls: string[] = []
    let present = true
    const debuggerSession = Object.assign(new EventEmitter(), {
      isAttached: () => true,
      detach() {},
      async sendCommand(method: string) {
        calls.push(method)
        return method === 'Page.getFrameTree'
          ? { frameTree: { frame: { id: 'frame', loaderId: 'loader' } } }
          : {}
      },
    })
    const contents = {
      debugger: debuggerSession,
      getTitle: () => 'owned',
      getURL: () => 'about:blank',
    } as unknown as WebContents
    const registry = {
      externalTabIds: () => (present ? ['owned'] : []),
      externalTarget: () => {
        if (!present) throw new Error('permission_denied')
        return contents
      },
      attachExternal: () => contents,
      snapshot: () => ({ tabs: [{ tabId: 'owned' }] }),
      onDebuggerDetach: () => () => {},
    } as unknown as BrowserRegistry
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await once(server, 'listening')
    server.on('connection', (socket) =>
      acceptCdpClient(
        socket,
        registry,
        () => {},
        owned
          ? {
              async createTarget() {
                return 'owned'
              },
              async closeTarget() {},
            }
          : undefined
      )
    )
    const client = new WebSocket(`ws://127.0.0.1:${(server.address() as { port: number }).port}`)
    let sequence = 0
    const command = (method: string, params: object = {}, sessionId?: string) => {
      const id = ++sequence
      return new Promise<{ result?: Record<string, unknown>; error?: { message: string } }>(
        (resolve) => {
          const receive = (data: Buffer) => {
            const response = JSON.parse(String(data))
            if (response.id !== id) return
            client.removeListener('message', receive)
            resolve(response)
          }
          client.on('message', receive)
          client.send(JSON.stringify({ id, method, params, sessionId }))
        }
      )
    }
    try {
      await once(client, 'open')
      const targets = await command('Target.getTargets')
      const targetId = (targets.result!.targetInfos as { targetId: string }[])[0].targetId
      const attached = await command('Target.attachToTarget', { targetId, flatten: true })
      const sessionId = attached.result!.sessionId as string
      for (const method of [
        'Fetch.enable',
        'Fetch.disable',
        'Fetch.continueRequest',
        'Fetch.getResponseBody',
        'Fetch.fulfillRequest',
        'Fetch.failRequest',
        'Fetch.continueWithAuth',
      ]) {
        const result = await command(method, {}, sessionId)
        if (owned) assert.deepEqual(result.result, {})
        else assert.equal(result.error?.message, 'unsupported_cdp_method')
        assert.equal(calls.includes(method), owned)
      }
      assert.equal((await command('Fetch.enable', {}, 'foreign')).error?.message, 'unknown_session')
      assert.equal((await command('Fetch.enable')).error?.message, 'unsupported_cdp_method')
      const prior = calls.length
      if (owned) {
        assert.equal(
          (await command('Fetch.continueRequest', { url: 'http://127.0.0.1' }, sessionId)).error
            ?.message,
          'navigation_denied'
        )
        present = false
        assert.equal(
          (await command('Fetch.enable', {}, sessionId)).error?.message,
          'permission_denied'
        )
      }
      assert.equal(calls.length, prior)
    } finally {
      client.terminate()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
})

test('revoked download context disconnects its client without throwing from native events', async () => {
  let notify!: (method: string, params: Record<string, unknown>, tabId: string) => void
  let unsubscribed = false
  let finishUnsubscribe!: () => void
  const unsubscribing = new Promise<void>((resolve) => {
    finishUnsubscribe = resolve
  })
  const registry = {
    externalTabIds() {
      throw new Error('browser_cdp_busy')
    },
    onDebuggerDetach: () => () => {},
  } as unknown as BrowserRegistry
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  server.on('connection', (socket) =>
    acceptCdpClient(socket, registry, () => {}, {
      async createTarget() {
        throw new Error('revoked')
      },
      async closeTarget() {},
      onDownload(listener) {
        notify = listener
        return () => {
          unsubscribed = true
          finishUnsubscribe()
        }
      },
    })
  )
  const client = new WebSocket(`ws://127.0.0.1:${(server.address() as { port: number }).port}`)
  try {
    await once(client, 'open')
    const closed = once(client, 'close')
    assert.doesNotThrow(() =>
      notify('Browser.downloadProgress', { guid: 'owned', state: 'completed' }, 'revoked')
    )
    await closed
    await unsubscribing
  } finally {
    client.terminate()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  assert.equal(unsubscribed, true)
})

test('an already-open download session stops forwarding native events after policy revocation', () => {
  let enabled = true
  let notify!: (method: string, params: Record<string, unknown>, tabId: string) => void
  const messages: { method: string }[] = []
  const client = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN as number,
    send(data: string) {
      messages.push(JSON.parse(data))
    },
    close() {
      this.readyState = WebSocket.CLOSED
    },
  })
  const registry = {
    externalTabIds: () => ['owned'],
    externalTarget: () => ({ getTitle: () => '', getURL: () => 'about:blank' }),
    onDebuggerDetach: () => () => {},
  } as unknown as BrowserRegistry
  acceptCdpClient(client as unknown as WebSocket, registry, () => {}, {
    requireCurrent() {
      if (!enabled) throw new Error('lease_closed')
    },
    async createTarget() {
      return 'owned'
    },
    async closeTarget() {},
    onDownload(listener) {
      notify = listener
      return () => {}
    },
  })
  notify('Browser.downloadProgress', { state: 'inProgress' }, 'owned')
  enabled = false
  notify('Browser.downloadProgress', { state: 'completed' }, 'owned')
  assert.equal(client.readyState, WebSocket.CLOSED)
  assert.equal(messages.length, 1)
})

test('owned target creation is opt-in and rejects unregistered targets', async () => {
  const created: string[] = []
  const closed: string[] = []
  const registry = {
    externalTabIds: () => [],
    onDebuggerDetach: () => () => {},
  } as unknown as BrowserRegistry
  const context = {
    createTarget: async (url: string) => {
      created.push(url)
      return 'unregistered'
    },
    closeTarget: async (tabId: string) => {
      closed.push(tabId)
    },
  }
  const cleanupFailure = {
    ...context,
    closeTarget: async (tabId: string) => {
      await context.closeTarget(tabId)
      throw new Error('cleanup failed')
    },
  }
  for (const owned of [undefined, context, cleanupFailure]) {
    const logs: string[] = []
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await once(server, 'listening')
    server.on('connection', (connection) =>
      acceptCdpClient(connection, registry, (line) => logs.push(line), owned)
    )
    const client = new WebSocket(`ws://127.0.0.1:${(server.address() as { port: number }).port}`)
    try {
      await once(client, 'open')
      const response = once(client, 'message')
      client.send(
        JSON.stringify({ id: 1, method: 'Target.createTarget', params: { url: 'about:blank' } })
      )
      const [data] = await response
      const result = JSON.parse(String(data))
      assert.equal(result.error.message, owned ? 'unknown_target' : 'unsupported_cdp_method')
      assert.equal(
        logs.includes('[browser-cdp] created target cleanup failed'),
        owned === cleanupFailure
      )
      if (!owned) {
        const attachment = once(client, 'message')
        client.send(JSON.stringify({ id: 2, method: 'Target.attachToBrowserTarget' }))
        const [message] = await attachment
        assert.equal(JSON.parse(String(message)).error.message, 'unsupported_cdp_method')
      }
    } finally {
      client.terminate()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
  assert.deepEqual(created, ['about:blank', 'about:blank'])
  assert.deepEqual(closed, ['unregistered', 'unregistered'])
})

test('owned browser sessions create only scoped targets and detach without closing pages', async () => {
  const pages = new Map<string, WebContents>()
  const calls: unknown[] = []
  const registry = {
    externalTabIds: () => [...pages.keys()],
    snapshot: () => ({ tabs: [...pages.keys()].map((tabId) => ({ tabId })) }),
    externalTarget: (tabId: string) => {
      const contents = pages.get(tabId)
      if (!contents) throw new Error('unknown_target')
      return contents
    },
    onDebuggerDetach: () => () => {},
  } as unknown as BrowserRegistry
  const ownedContext = {
    async createTarget(url: string, background: boolean) {
      calls.push({ url, background })
      pages.set('owned', { getTitle: () => 'owned', getURL: () => url } as WebContents)
      return 'owned'
    },
    async closeTarget(tabId: string) {
      calls.push(tabId)
      pages.delete(tabId)
    },
  }
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  server.on('connection', (connection) =>
    acceptCdpClient(connection, registry, () => {}, ownedContext)
  )
  const endpoint = `ws://127.0.0.1:${(server.address() as { port: number }).port}`
  const client = new WebSocket(endpoint)
  const otherClient = new WebSocket(endpoint)
  let sequence = 0
  const request = async (
    method: string,
    params: object = {},
    sessionId?: string,
    socket = client
  ) => {
    const id = ++sequence
    const response = new Promise<{
      result?: { targetId?: string; sessionId?: string }
      error?: { message: string }
      sessionId?: string
    }>((resolve) => {
      const receive = (data: Buffer) => {
        const message = JSON.parse(String(data))
        if (message.id !== id) return
        socket.removeListener('message', receive)
        resolve(message)
      }
      socket.on('message', receive)
    })
    socket.send(JSON.stringify({ id, method, params, sessionId }))
    return response
  }
  try {
    await Promise.all([once(client, 'open'), once(otherClient, 'open')])
    const attached = await request('Target.attachToBrowserTarget')
    const browserSession = attached.result?.sessionId
    assert.ok(browserSession, attached.error?.message)
    for (const params of [
      { url: 'about:blank', browserContextId: 'foreign' },
      { url: 'about:blank', newWindow: true },
      { url: 'about:blank', background: 'true' },
    ]) {
      assert.equal(
        (await request('Target.createTarget', params, browserSession)).error?.message,
        'invalid_target_parameters'
      )
    }
    const createParams = { url: 'about:blank', background: true }
    assert.equal(
      (await request('Target.createTarget', createParams, browserSession, otherClient)).error
        ?.message,
      'unknown_session'
    )
    assert.equal(
      (await request('Storage.getCookies', {}, browserSession)).error?.message,
      'unsupported_cdp_method'
    )
    assert.equal(
      (await request('Target.closeTarget', { targetId: 'foreign' })).error?.message,
      'unknown_target'
    )
    assert.deepEqual(calls, [])
    const created = await request('Target.createTarget', createParams, browserSession)
    assert.equal(typeof created.result?.targetId, 'string')
    assert.equal(created.sessionId, browserSession)
    assert.deepEqual(
      (await request('Target.detachFromTarget', { sessionId: browserSession })).result,
      {}
    )
    assert.equal(
      (await request('Target.createTarget', createParams, browserSession)).error?.message,
      'unknown_session'
    )
    assert.deepEqual(calls, [createParams])
    assert.deepEqual(
      (await request('Target.closeTarget', { targetId: created.result?.targetId })).result,
      { success: true }
    )
    assert.deepEqual(calls, [{ url: 'about:blank', background: true }, 'owned'])
    assert.equal(
      (await request('Target.closeTarget', { targetId: created.result?.targetId })).error?.message,
      'unknown_target'
    )
  } finally {
    client.terminate()
    otherClient.terminate()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('upgrade requires exact loopback Host, absent Origin and secret path', () => {
  const request = {
    url: '/devtools/browser/secret',
    headers: { host: '127.0.0.1:12345' },
    socket: { localPort: 12345, remoteAddress: '127.0.0.1' },
  } as IncomingMessage
  assert.equal(authorizedUpgrade(request, 'secret'), true)
  assert.equal(authorizedUpgrade(request, 'wrong'), false)
  request.headers.origin = 'https://evil.example'
  assert.equal(authorizedUpgrade(request, 'secret'), false)
  delete request.headers.origin
  request.headers.host = 'evil.example:12345'
  assert.equal(authorizedUpgrade(request, 'secret'), false)
})

test(
  'disconnect during owned target attachment closes the newly created page',
  { timeout: 3000 },
  async () => {
    let releaseTree!: (value: unknown) => void
    let attaching!: () => void
    let cleaned!: () => void
    const tree = new Promise((resolve) => {
      releaseTree = resolve
    })
    const attached = new Promise<void>((resolve) => {
      attaching = resolve
    })
    const cleanup = new Promise<void>((resolve) => {
      cleaned = resolve
    })
    const debuggerSession = Object.assign(new EventEmitter(), {
      sendCommand: () => {
        attaching()
        return tree
      },
      isAttached: () => true,
      detach() {},
    })
    const contents = {
      debugger: debuggerSession,
      getURL: () => 'about:blank',
      getTitle: () => '',
      isDestroyed: () => false,
    } as unknown as WebContents
    let present = false
    const registry = {
      externalTabIds: () => (present ? ['owned'] : []),
      externalTarget: () => contents,
      attachExternal: () => contents,
      snapshot: () => ({ tabs: [] }),
      onDebuggerDetach: () => () => {},
    } as unknown as BrowserRegistry
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await once(server, 'listening')
    let peer!: WebSocket
    server.on('connection', (connection) => {
      peer = connection
      acceptCdpClient(connection, registry, () => {}, {
        async createTarget() {
          present = true
          return 'owned'
        },
        async closeTarget(tabId) {
          assert.equal(tabId, 'owned')
          present = false
          cleaned()
        },
      })
    })
    const client = new WebSocket(`ws://127.0.0.1:${(server.address() as { port: number }).port}`)
    try {
      await once(client, 'open')
      const initialized = once(client, 'message')
      client.send(
        JSON.stringify({
          id: 1,
          method: 'Target.setAutoAttach',
          params: { flatten: true, autoAttach: true },
        })
      )
      await initialized
      client.send(
        JSON.stringify({ id: 2, method: 'Target.createTarget', params: { url: 'about:blank' } })
      )
      await attached
      const disconnected = once(peer, 'close')
      client.terminate()
      await disconnected
      releaseTree({ frameTree: { frame: { id: 'frame', loaderId: 'loader' } } })
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error('owned target was not cleaned after disconnect')),
          1000
        )
        void cleanup.then(() => {
          clearTimeout(timeout)
          resolve()
        })
      })
      assert.equal(present, false)
    } finally {
      releaseTree({ frameTree: { frame: { id: 'frame', loaderId: 'loader' } } })
      client.terminate()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
)

for (const stopBeforeRetry of [false, true])
  test(`failed listener initialization cleans resources and permits ${stopBeforeRetry ? 'stop before retry' : 'immediate retry'}`, async (context) => {
    const states: object[] = []
    const broker = createCdpBroker({} as BrowserRegistry, {
      publish: (state) => states.push(state),
      log() {},
    })
    const failure = new Error('listen failed')
    const serverClose = context.mock.method(Server.prototype, 'close')
    const socketClose = context.mock.method(WebSocketServer.prototype, 'close')
    const listen = context.mock.method(Server.prototype, 'listen', function (this: Server) {
      queueMicrotask(() => this.emit('error', failure))
      return this
    })
    await assert.rejects(broker.start(), failure)
    assert.equal(serverClose.mock.callCount(), 1)
    assert.equal(socketClose.mock.callCount(), 1)
    assert.throws(() => broker.copyEndpoint(), /cdp_disabled/)
    listen.mock.restore()
    if (stopBeforeRetry) await assert.doesNotReject(broker.stop())
    const { port } = await broker.start()
    const socket = connect(port, '127.0.0.1')
    await once(socket, 'connect')
    socket.destroy()
    await broker.stop()
    const rejected = connect(port, '127.0.0.1')
    await assert.rejects(once(rejected, 'connect'))
    assert.deepEqual(states.at(-1), { enabled: false, port: null })
  })

test('broker stays disabled until start, publishes no secret and closes listener', async () => {
  const states: object[] = []
  const broker = createCdpBroker({} as BrowserRegistry, {
    publish: (state) => states.push(state),
    log() {},
  })
  assert.deepEqual(states, [])
  assert.throws(() => broker.copyEndpoint(), /cdp_disabled/)
  const { port } = await broker.start()
  assert.deepEqual(await broker.start(), { port })
  assert.deepEqual(states, [{ enabled: true, port }])
  const socket = connect(port, '127.0.0.1')
  await once(socket, 'connect')
  assert.equal(socket.remoteAddress, '127.0.0.1')
  socket.destroy()
  await broker.stop()
  const rejected = connect(port, '127.0.0.1')
  await assert.rejects(once(rejected, 'connect'))
  assert.deepEqual(states.at(-1), { enabled: false, port: null })
})

test('late failure of an old attach cannot detach a new tab lease', async () => {
  let failOld!: (error: Error) => void
  let oldStarted!: () => void
  const started = new Promise<void>((resolve) => {
    oldStarted = resolve
  })
  const oldFrameTree = new Promise<never>((_resolve, reject) => {
    failOld = reject
  })
  const createContents = (url: string, initialTree: Promise<unknown> | null): WebContents => {
    const debuggerSession = new EventEmitter() as EventEmitter & {
      attached: boolean
      attach(): void
      detach(): void
      isAttached(): boolean
      sendCommand(method: string): Promise<unknown>
    }
    debuggerSession.attached = false
    debuggerSession.attach = () => {
      debuggerSession.attached = true
    }
    debuggerSession.detach = () => {
      debuggerSession.attached = false
    }
    debuggerSession.isAttached = () => debuggerSession.attached
    debuggerSession.sendCommand = (method) => {
      if (method === 'Page.getFrameTree' && initialTree) {
        oldStarted()
        return initialTree
      }
      if (method === 'Page.getFrameTree')
        return Promise.resolve({ frameTree: { frame: { id: 'frame', loaderId: 'loader' } } })
      return Promise.resolve({ result: { value: 2 } })
    }
    return {
      debugger: debuggerSession,
      getURL: () => url,
      getTitle: () => url,
      isDestroyed: () => false,
    } as unknown as WebContents
  }
  const oldContents = createContents('https://example.org/old', oldFrameTree)
  const newContents = createContents('https://example.org/new', null)
  let current: WebContents | null = oldContents
  const detachListeners = new Set<(tabId: string, reason: string) => void>()
  const registry = {
    externalTabIds: () => (current ? ['tab'] : []),
    externalTarget: () => {
      if (!current) throw new Error('permission_denied')
      return current
    },
    attachExternal: () => {
      if (!current) throw new Error('permission_denied')
      current.debugger.attach('1.3')
      return current
    },
    snapshot: () => ({
      tabs: current ? [{ tabId: 'tab', devtoolsOpen: false, cdpStatus: 'connected' }] : [],
    }),
    onDebuggerDetach: (listener: (tabId: string, reason: string) => void) => {
      detachListeners.add(listener)
      return () => {
        detachListeners.delete(listener)
      }
    },
  } as unknown as BrowserRegistry
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const port = (server.address() as { port: number }).port
  let controller!: ReturnType<typeof acceptCdpClient>
  server.on('connection', (connection) => {
    controller = acceptCdpClient(connection, registry)
  })
  const client = new WebSocket(`ws://127.0.0.1:${port}`)
  await once(client, 'open')
  let requestId = 0
  const command = (method: string, params: Record<string, unknown> = {}, sessionId?: string) => {
    const id = ++requestId
    return new Promise<{ result?: Record<string, unknown>; error?: { message: string } }>(
      (resolve) => {
        const receive = (data: Buffer) => {
          const message = JSON.parse(String(data))
          if (message.id !== id) return
          client.removeListener('message', receive)
          resolve(message)
        }
        client.on('message', receive)
        client.send(JSON.stringify({ id, method, params, sessionId }))
      }
    )
  }
  try {
    const first = await command('Target.getTargets')
    const oldTarget = (first.result!.targetInfos as { targetId: string }[])[0].targetId
    const pendingOld = command('Target.attachToTarget', { targetId: oldTarget, flatten: true })
    await started
    current = null
    for (const listener of detachListeners) listener('tab', 'target_closed')
    await controller.syncTargets()
    current = newContents
    await controller.syncTargets()
    const second = await command('Target.getTargets')
    const newTarget = (second.result!.targetInfos as { targetId: string }[])[0].targetId
    assert.notEqual(newTarget, oldTarget)
    const attached = await command('Target.attachToTarget', { targetId: newTarget, flatten: true })
    const newSession = attached.result!.sessionId as string
    failOld(new Error('old target failed'))
    assert.equal((await pendingOld).error?.message, 'old target failed')
    assert.equal(newContents.debugger.isAttached(), true)
    const evaluated = await command('Runtime.evaluate', { expression: '1 + 1' }, newSession)
    assert.deepEqual(evaluated.result, { result: { value: 2 } })
  } finally {
    client.close()
    await once(client, 'close')
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
