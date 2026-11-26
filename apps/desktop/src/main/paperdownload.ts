import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { domainToASCII } from 'node:url'
import type { Cookie, CookiesSetDetails, DownloadItem } from 'electron'
import { DOWNLOAD_PROMPT_ID } from '../browser.ts'
import type { DownloadLoginChoice, DownloadLoginPrompt } from '../browser.ts'
import type { BrowserDownloadContext, BrowserRegistry } from './browser.ts'
import { createCdpBroker } from './cdp.ts'
import type { CdpBroker, CdpOwnedContext } from './cdp.ts'
import { BLANK_PAGE } from './navigation.ts'
import type { DownloadPoolOwner, FileHandoff } from './writer.ts'

export const DOWNLOAD_BROWSER_ENV = 'SCHOLARSEED_DOWNLOAD_BROWSER'
export const DOWNLOAD_SCOPE_KEY_ENV = 'SCHOLARSEED_DOWNLOAD_SCOPE_KEY'
const DESKTOP_POOL_OWNER = randomBytes(16).toString('hex')
const HOST = '127.0.0.1'
const ROUTE = '/download-browser'
const KEY_HEADER = 'x-scholarseed-download-key'
const DOWNLOAD_SLOT = 1
const MAX_BYTES = 16_384
const ACTIVE_TTL = 60_000
const SWEEP_INTERVAL = 1_000
const DOWNLOAD_WORK_PREFIX = 'ss-pd-'
const LEASE_ID = /^[a-f0-9]{32}$/
const SCOPE_TOKEN = /^([A-Za-z0-9_-]{1,1024})\.([a-f0-9]{64})$/
const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024
const COOKIE_SAME_SITE = {
  strict: 'Strict',
  lax: 'Lax',
  no_restriction: 'None',
  unspecified: 'Lax',
} as const
const COOKIE_NATIVE_SAME_SITE = { Strict: 'strict', Lax: 'lax', None: 'no_restriction' } as const
const COOKIE_HOST_MAX = 253
const COOKIE_DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const DOMAIN_COOKIE_SOURCE_LABEL = 'cookie-source'

export type DownloadBrowserPort = Pick<
  BrowserRegistry,
  'createDownloadContext' | 'onDebuggerDetach' | 'snapshot'
>

export const DOWNLOAD_CLEANUP_PENDING = 'cleanup-pending'

export interface DownloadBrowserTransport {
  environment: string
  scopeKey: string
  revoke(): Promise<void>
  close(): Promise<void | typeof DOWNLOAD_CLEANUP_PENDING>
}

interface Lease {
  slot: number
  sessionId: string
  scope: string
  expires: number
  ready: Promise<void>
  draining?: Promise<void>
  closing?: Promise<void>
  drained?: true
  syncFailed?: boolean
  context?: BrowserDownloadContext
  broker?: CdpBroker
  scratch?: string
  staging?: string
  publications: Set<Promise<void>>
  operations: Set<Promise<unknown>>
  writer?: {
    directory: string
    handle: FileHandoff
    active: number
    closeFailure?: { cause: unknown }
  }
  interaction: boolean
  login?: { prompt: DownloadLoginPrompt; choice?: DownloadLoginChoice }
}

function downloadLoginPrompt(value: unknown): DownloadLoginPrompt | null {
  if (value === null) return null
  if (!value || typeof value !== 'object') throw new Error('invalid_request')
  const prompt = value as DownloadLoginPrompt
  if (
    Object.keys(value).length !== 2 ||
    typeof prompt.id !== 'string' ||
    !DOWNLOAD_PROMPT_ID.test(prompt.id) ||
    !Number.isSafeInteger(prompt.papers) ||
    prompt.papers < 1
  )
    throw new Error('invalid_request')
  return { id: prompt.id, papers: prompt.papers }
}

export function downloadSessionScope(token: unknown, key: Buffer): string | null {
  const match = typeof token === 'string' ? SCOPE_TOKEN.exec(token) : null
  if (!match) return null
  const [, encoded, signature] = match
  const expected = createHmac('sha256', key).update(encoded).digest()
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return null
  try {
    const scope = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    if (
      typeof scope?.sessionId !== 'string' ||
      !scope.sessionId ||
      typeof scope.runId !== 'string' ||
      !scope.runId ||
      typeof scope.workspace !== 'string' ||
      !scope.workspace ||
      !Number.isSafeInteger(scope.expires) ||
      scope.expires <= Math.floor(Date.now() / 1000)
    )
      return null
    return scope.sessionId
  } catch {
    return null
  }
}

function protocolCookie(cookie: Cookie) {
  return {
    ...cookie,
    expires: cookie.expirationDate ?? -1,
    size: Buffer.byteLength(cookie.name + cookie.value),
    priority: 'Medium',
    sameParty: false,
    sourceScheme: cookie.secure ? 'Secure' : 'NonSecure',
    sourcePort: cookie.secure ? 443 : 80,
    sameSite: COOKIE_SAME_SITE[cookie.sameSite ?? 'unspecified'],
  }
}

export function nativeCookie(value: unknown): CookiesSetDetails {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid_cookie')
  const cookie = value as Record<string, unknown>
  if (
    typeof cookie.name !== 'string' ||
    typeof cookie.value !== 'string' ||
    typeof cookie.domain !== 'string'
  )
    throw new Error('invalid_cookie')
  const secure = cookie.secure === true
  const domainCookie = cookie.domain.startsWith('.')
  const supplied = domainCookie ? cookie.domain.slice(1) : cookie.domain
  if (/[^\p{L}\p{M}\p{N}.-]/u.test(supplied)) throw new Error('invalid_cookie')
  const hostname = domainToASCII(supplied).toLowerCase()
  const labels = hostname.split('.')
  if (
    hostname.length > COOKIE_HOST_MAX ||
    isIP(hostname) ||
    labels.length < 2 ||
    !labels.every((label) => COOKIE_DNS_LABEL.test(label))
  )
    throw new Error('invalid_cookie')
  const originHost = domainCookie ? `${DOMAIN_COOKIE_SOURCE_LABEL}.${hostname}` : hostname
  const url = new URL(`${secure ? 'https' : 'http'}://${originHost}`)
  const sameSite = cookie.sameSite as keyof typeof COOKIE_NATIVE_SAME_SITE | undefined
  if (
    sameSite !== undefined &&
    (!Object.hasOwn(COOKIE_NATIVE_SAME_SITE, sameSite) || (sameSite === 'None' && !secure))
  )
    throw new Error('invalid_cookie')
  if (
    cookie.expires !== undefined &&
    (typeof cookie.expires !== 'number' || !Number.isFinite(cookie.expires))
  )
    throw new Error('invalid_cookie')
  return {
    url: url.href,
    name: cookie.name,
    value: cookie.value,
    ...(domainCookie ? { domain: `.${hostname}` } : {}),
    path: typeof cookie.path === 'string' ? cookie.path : '/',
    secure,
    httpOnly: cookie.httpOnly === true,
    ...(sameSite ? { sameSite: COOKIE_NATIVE_SAME_SITE[sameSite] } : {}),
    ...(typeof cookie.expires === 'number' && cookie.expires > 0
      ? { expirationDate: cookie.expires }
      : {}),
  }
}

export async function createDownloadBrowserTransport(options: {
  registry(): DownloadBrowserPort | null
  reveal(tabId: string, sessionId: string): void
  log(message: string): void
  handoff(source: string, destination: string): FileHandoff
  claimPool(): DownloadPoolOwner
}): Promise<DownloadBrowserTransport> {
  const key = randomBytes(32).toString('hex')
  const scopeKey = randomBytes(32)
  const pool = options.claimPool()
  let workRoot: string
  try {
    workRoot = await mkdtemp(join(await realpath(tmpdir()), DOWNLOAD_WORK_PREFIX))
  } catch (error) {
    pool.close()
    throw error
  }
  const leases = new Map<string, Lease>()
  let closed = false
  let port = 0
  let stopping: ReturnType<DownloadBrowserTransport['close']> | null = null
  let poolRelease: Promise<void> | null = null
  const closeWriter = (lease: Lease) => {
    const writer = lease.writer
    if (!writer) return
    if (writer.closeFailure) throw writer.closeFailure.cause
    try {
      writer.handle.close()
      delete lease.writer
    } catch (cause) {
      writer.closeFailure = { cause }
      throw cause
    }
  }
  const release = (id: string): Promise<void> => {
    const lease = leases.get(id)
    if (!lease) return Promise.resolve()
    if (lease.closing) return lease.closing
    lease.draining ??= (async () => {
      await lease.ready.catch(() => undefined)
      try {
        await lease.broker?.stop()
      } finally {
        await Promise.allSettled([...lease.operations])
      }
    })()
    lease.closing = (async () => {
      const failures: unknown[] = []
      const clean = async (step: () => void | Promise<void> | undefined) => {
        try {
          await step()
        } catch (error) {
          failures.push(error)
        }
      }
      if (!lease.drained) {
        await clean(() => lease.draining)
        await clean(() => lease.context?.dispose())
        await Promise.allSettled([...lease.publications])
        await clean(() => closeWriter(lease))
        if (failures.length) throw new AggregateError(failures, 'Download cleanup unconfirmed')
        lease.drained = true
      }
      if (lease.staging) await rm(lease.staging, { recursive: true, force: true })
      if (lease.scratch) await rm(lease.scratch, { recursive: true, force: true })
      if (leases.get(id) === lease) leases.delete(id)
    })().catch((error) => {
      delete lease.closing
      throw error
    })
    return lease.closing
  }
  const revoke = async (): Promise<void> => {
    const results = await Promise.allSettled([...leases.keys()].map(release))
    const failure = results.find((result) => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
  }
  const allocate = async (id: string, slot: number, scope: string): Promise<Lease> => {
    const sessionId = downloadSessionScope(scope, scopeKey)
    if (slot !== DOWNLOAD_SLOT || !sessionId) throw new Error('invalid_request')
    const registry = options.registry()
    if (!registry || closed) throw new Error('browser_unavailable')
    let lease = leases.get(id)
    if (lease && lease.scope !== scope) throw new Error('invalid_request')
    if (lease && lease.expires <= Date.now()) {
      if (!lease.draining)
        void release(id).catch(() => options.log('[download-browser] cleanup failed'))
      throw new Error('invalid_request')
    }
    if (!lease) {
      const occupied = [...leases].find(([, value]) => value.slot === slot)
      if (occupied) {
        if (occupied[1].expires > Date.now() || occupied[1].draining)
          throw new Error('browser_busy')
        await release(occupied[0])
        pool.check()
        return allocate(id, slot, scope)
      }
      lease = {
        slot,
        sessionId,
        scope,
        expires: Date.now() + ACTIVE_TTL,
        ready: Promise.resolve(),
        publications: new Set(),
        operations: new Set(),
        interaction: false,
      }
      leases.set(id, lease)
      const owned = lease
      const requireCurrent = () => {
        if (owned.draining || owned.expires <= Date.now() || closed) throw new Error('lease_closed')
        if (!options.registry()) {
          void release(id).catch(() => options.log('[download-browser] cleanup failed'))
          throw new Error('lease_closed')
        }
        owned.context?.requireCurrent()
      }
      owned.ready = (async () => {
        const scratch = await mkdtemp(join(tmpdir(), 'scholarseed-paper-dl-'))
        owned.scratch = scratch
        owned.staging = await mkdtemp(join(tmpdir(), 'scholarseed-browser-stage-'))
        const stageRoot = await realpath(owned.staging)
        const scratchRoot = await realpath(scratch)
        const listeners = new Set<
          (method: string, params: Record<string, unknown>, tabId: string) => void
        >()
        const announce = (method: string, params: Record<string, unknown>, tabId: string) => {
          for (const listener of listeners) listener(method, params, tabId)
        }
        const handleDownload = (item: DownloadItem, tabId: string) => {
          requireCurrent()
          const writer = owned.writer
          if (!writer || writer.closeFailure) throw new Error('download_not_ready')
          const guid = randomUUID()
          const staged = join(owned.staging!, guid)
          item.setSavePath(staged)
          announce(
            'Browser.downloadWillBegin',
            {
              guid,
              url: item.getURL(),
              suggestedFilename: item.getFilename(),
            },
            tabId
          )
          const progress = (state: string) =>
            announce(
              'Browser.downloadProgress',
              {
                guid,
                totalBytes: item.getTotalBytes(),
                receivedBytes: item.getReceivedBytes(),
                state,
              },
              tabId
            )
          item.on('updated', () => progress('inProgress'))
          writer.active += 1
          item.once('done', (_event, state) => {
            const publication = (async () => {
              try {
                if (state !== 'completed') {
                  progress('canceled')
                  return
                }
                requireCurrent()
                writer.handle.copy(guid, MAX_DOWNLOAD_BYTES)
                await rm(staged)
                progress('completed')
              } finally {
                writer.active -= 1
              }
            })()
            owned.publications.add(publication)
            void publication.then(
              () => owned.publications.delete(publication),
              () => {
                owned.publications.delete(publication)
                progress('canceled')
                options.log('[download-browser] file handoff failed')
              }
            )
          })
        }
        requireCurrent()
        const context = await registry.createDownloadContext(slot, handleDownload)
        owned.context = context
        const operation = <Result>(action: () => Promise<Result>): Promise<Result> => {
          if (owned.draining || closed) return Promise.reject(new Error('lease_closed'))
          const pending = Promise.resolve().then(() => {
            requireCurrent()
            return action()
          })
          owned.operations.add(pending)
          void pending.then(
            () => owned.operations.delete(pending),
            () => owned.operations.delete(pending)
          )
          return pending
        }
        const commands: CdpOwnedContext = {
          requireCurrent,
          async createBackgroundTarget(url) {
            requireCurrent()
            const tabId = await context.createTarget(url, true)
            requireCurrent()
            options.reveal(tabId, owned.sessionId)
            return tabId
          },
          closeTarget: (tabId) => context.closeTarget(tabId),
          cookies: () =>
            operation(async () => {
              return (await context.session.cookies.get({})).map(protocolCookie)
            }),
          setCookies: (cookies) =>
            operation(async () => {
              const converted = cookies.map(nativeCookie)
              for (const cookie of converted) {
                requireCurrent()
                try {
                  await context.session.cookies.set(cookie)
                } catch (error) {
                  throw new Error('invalid_cookie', { cause: error })
                }
              }
            }),
          setDownloadBehavior: (params) =>
            operation(async () => {
              if (
                params.behavior !== 'allowAndName' ||
                params.eventsEnabled !== true ||
                typeof params.downloadPath !== 'string'
              )
                throw new Error('download_policy_denied')
              const directory = await realpath(params.downloadPath)
              const suffix = relative(scratchRoot, directory)
              if (!suffix || suffix === '..' || suffix.startsWith(`..${sep}`) || isAbsolute(suffix))
                throw new Error('download_path_denied')
              requireCurrent()
              if (owned.writer?.directory === directory) return
              if (owned.writer?.active) throw new Error('download_in_progress')
              const handle = options.handoff(stageRoot, directory)
              try {
                closeWriter(owned)
              } catch (error) {
                void release(id).catch(() => options.log('[download-browser] cleanup failed'))
                handle.close()
                throw error
              }
              owned.writer = { directory, handle, active: 0 }
            }),
          onDownload(listener) {
            listeners.add(listener)
            return () => {
              listeners.delete(listener)
            }
          },
        }
        owned.broker = createCdpBroker(
          {
            externalTabIds: () => context.tabIds(),
            externalTarget: (tabId) => context.target(tabId),
            attachExternal: (tabId) => context.attach(tabId),
            navigate: (tabId, url) => context.navigate(tabId, url),
            onDebuggerDetach: (listener) => registry.onDebuggerDetach(listener),
            snapshot: () => registry.snapshot(),
          },
          { publish() {}, log: options.log, ownedContext: commands }
        )
        await owned.broker.start()
        requireCurrent()
        const initialTab = await context.createTarget(BLANK_PAGE, true)
        requireCurrent()
        options.reveal(initialTab, owned.sessionId)
      })()
    }
    try {
      await lease.ready
    } catch (error) {
      await release(id)
      throw error
    }
    if (closed || lease.draining || !options.registry()) throw new Error('lease_closed')
    lease.expires = Date.now() + ACTIVE_TTL
    return lease
  }
  const server = createServer(async (request, response) => {
    const supplied = Buffer.from(
      typeof request.headers[KEY_HEADER] === 'string' ? request.headers[KEY_HEADER] : ''
    )
    const expected = Buffer.from(key)
    if (
      closed ||
      request.socket.remoteAddress !== HOST ||
      request.headers.host !== `${HOST}:${port}` ||
      request.headers.origin !== undefined ||
      request.method !== 'POST' ||
      request.url !== ROUTE ||
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    ) {
      response.writeHead(403).end()
      return
    }
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of request) {
        size += chunk.length
        if (size > MAX_BYTES) throw new Error('request_too_large')
        chunks.push(chunk)
      }
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (
        !payload ||
        typeof payload.id !== 'string' ||
        !LEASE_ID.test(payload.id) ||
        Object.keys(payload).some(
          (name) => !['id', 'action', 'slot', 'scope', 'interaction', 'prompt'].includes(name)
        )
      )
        throw new Error('invalid_request')
      let result: object = {}
      if (closed) throw new Error('lease_closed')
      if (payload.action !== 'release') pool.check()
      if (payload.action === 'owner') {
        if (
          payload.id !== DESKTOP_POOL_OWNER ||
          Object.keys(payload).some((name) => !['id', 'action', 'scope'].includes(name)) ||
          (payload.scope !== undefined && !downloadSessionScope(payload.scope, scopeKey))
        )
          throw new Error('invalid_request')
        result = { poolOwner: DESKTOP_POOL_OWNER, poolRoot: pool.root }
      } else if (payload.action === 'acquire') {
        const lease = await allocate(payload.id, payload.slot, payload.scope)
        result = {
          endpoint: lease.broker!.connectionEndpoint(),
          scratch: lease.scratch,
          slot: lease.slot,
        }
      } else if (payload.action === 'release') await release(payload.id)
      else {
        const lease = leases.get(payload.id)
        if (!lease || lease.draining || lease.expires <= Date.now()) throw new Error('lease_closed')
        await lease.ready
        if (lease.draining || lease.expires <= Date.now() || !options.registry())
          throw new Error('lease_closed')
        if (payload.action !== 'ping') throw new Error('invalid_request')
        lease.expires = Date.now() + ACTIVE_TTL
        if (payload.interaction !== undefined && typeof payload.interaction !== 'boolean')
          throw new Error('invalid_request')
        if (typeof payload.interaction === 'boolean' && lease.interaction !== payload.interaction) {
          lease.interaction = payload.interaction
          const context = lease.context!
          context.setInteractionRequired(lease.interaction)
          const tabId = context.tabIds().at(-1)
          if (lease.interaction && tabId && !payload.prompt) options.reveal(tabId, lease.sessionId)
        }
        if (payload.prompt !== undefined) {
          const prompt = downloadLoginPrompt(payload.prompt)
          if (prompt?.id !== lease.login?.prompt.id) {
            const pending = prompt ? ({ prompt } as NonNullable<Lease['login']>) : undefined
            lease.login = pending
            lease.context!.setLoginPrompt(prompt, (choice) => {
              if (pending && !lease.draining && lease.login === pending && !pending.choice)
                pending.choice = choice
            })
            const tabId = lease.context!.tabIds().at(-1)
            if (prompt && tabId) options.reveal(tabId, lease.sessionId)
          }
          if (lease.login?.choice)
            result = {
              decision: { id: lease.login.prompt.id, choice: lease.login.choice },
            }
        }
      }
      response
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ ok: true, ...result }))
    } catch (error) {
      const message =
        error instanceof Error &&
        ['browser_busy', 'browser_unavailable', 'lease_closed', 'invalid_request'].includes(
          error.message
        )
          ? error.message
          : 'browser_operation_failed'
      if (message === 'browser_operation_failed') {
        let category = 'operation_failed'
        if (error instanceof SyntaxError) category = 'malformed_json'
        if (error instanceof Error && error.message === 'request_too_large')
          category = 'request_too_large'
        options.log(`[download-browser] request failed: ${category}`)
      }
      response
        .writeHead(400, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ ok: false, error: message }))
    }
  })
  server.maxConnections = 16
  server.requestTimeout = 10_000
  server.headersTimeout = 10_000
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, HOST, resolve)
    })
  } catch (error) {
    await rm(workRoot, { recursive: true, force: true })
    pool.close()
    throw error
  }
  port = (server.address() as { port: number }).port
  const timer = setInterval(() => {
    for (const [id, lease] of leases) {
      if (lease.draining) continue
      if (lease.expires <= Date.now())
        void release(id).catch(() => options.log('[download-browser] cleanup failed'))
      else
        void lease.broker?.syncTargets().then(
          () => {
            lease.syncFailed = false
          },
          () => {
            if (!lease.syncFailed && !lease.draining)
              options.log('[download-browser] target sync failed')
            lease.syncFailed = true
          }
        )
    }
  }, SWEEP_INTERVAL)
  timer.unref()
  return {
    environment: JSON.stringify({
      port,
      key,
      workRoot,
      poolRoot: pool.root,
      poolOwner: DESKTOP_POOL_OWNER,
    }),
    scopeKey: scopeKey.toString('hex'),
    revoke,
    close() {
      if (stopping) return stopping
      let listenerClosed: Promise<void> | undefined
      if (!closed) {
        closed = true
        clearInterval(timer)
        server.closeAllConnections()
        listenerClosed = new Promise<void>((resolve) => server.close(() => resolve()))
      }
      stopping = (async () => {
        await listenerClosed
        let cleanupFailure: { cause: unknown } | undefined
        try {
          await revoke()
          await rm(workRoot, { recursive: true, force: true })
        } catch (cause) {
          cleanupFailure = { cause }
        }
        if ([...leases.values()].every((lease) => lease.drained)) {
          try {
            poolRelease ??= Promise.resolve().then(() => pool.close())
            await poolRelease
          } catch (error) {
            if (cleanupFailure)
              throw new AggregateError([cleanupFailure.cause, error], 'Download shutdown failed')
            throw error
          }
          if (cleanupFailure) {
            options.log('[download-browser] pool released; temporary file cleanup pending')
            stopping = null
            return DOWNLOAD_CLEANUP_PENDING
          }
        }
        if (cleanupFailure) throw cleanupFailure.cause
      })().catch((error) => {
        stopping = null
        throw error
      })
      return stopping
    },
  }
}
