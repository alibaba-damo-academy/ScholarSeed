import { createPublicKey } from 'node:crypto'
import { Socket } from 'node:net'
import { once } from 'node:events'

import { LeaseNavigationError } from './handoff.ts'
import { parseLeaseBootstrap } from './lease-bootstrap.ts'
import { authenticateLeasePipe, deliverLeaseNavigation } from './lease-handshake.ts'

declare const __LEASE_LOGIN_PREVIEW_KEY__: string
const BOOTSTRAP_MODE = 'stdin-v1'
const HANDSHAKE_MS = 5000
const DELIVERY_MS = 10000
const MAX_BOOTSTRAP = 256

async function readBootstrap(): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  const timer = setTimeout(() => process.stdin.destroy(new LeaseNavigationError()), HANDSHAKE_MS)
  try {
    for await (const part of process.stdin) {
      const chunk = Buffer.from(part)
      size += chunk.length
      if (size > MAX_BOOTSTRAP) throw new LeaseNavigationError()
      chunks.push(chunk)
    }
    const raw = Buffer.concat(chunks)
    parseLeaseBootstrap(raw)
    return raw
  } finally {
    clearTimeout(timer)
  }
}

async function send(raw: Buffer, url: string): Promise<void> {
  const { pipeName } = parseLeaseBootstrap(raw)
  const issuer = createPublicKey({
    key: Buffer.from(__LEASE_LOGIN_PREVIEW_KEY__, 'base64'),
    format: 'der',
    type: 'spki',
  })
  const socket = new Socket()
  let timer = setTimeout(() => socket.destroy(new LeaseNavigationError()), HANDSHAKE_MS)
  try {
    const connected = once(socket, 'connect')
    socket.connect('\\\\.\\pipe\\' + pipeName)
    await connected
    const incoming = socket[Symbol.asyncIterator]()
    let buffered = Buffer.alloc(0)
    const pipe = {
      async readExactly(bytes: number) {
        while (buffered.length < bytes) {
          const next = await incoming.next()
          if (next.done) throw new LeaseNavigationError()
          buffered = Buffer.concat([buffered, next.value])
        }
        const part = buffered.subarray(0, bytes)
        buffered = buffered.subarray(bytes)
        return part
      },
      write(bytes: Buffer) {
        return new Promise<void>((resolve, reject) =>
          socket.write(bytes, (error) => (error ? reject(error) : resolve()))
        )
      },
    }
    const session = await authenticateLeasePipe(pipe, raw, issuer)
    clearTimeout(timer)
    timer = setTimeout(() => socket.destroy(new LeaseNavigationError()), DELIVERY_MS)
    await deliverLeaseNavigation(pipe, session, new URL(url))
  } finally {
    clearTimeout(timer)
    socket.destroy()
  }
}

export function loginNavigation(systemOpen: (url: string) => Promise<void>) {
  const mode = process.env.DEVICE_HUB_LOGIN_BOOTSTRAP
  if (process.platform !== 'win32' || mode === undefined) return systemOpen
  const supported = mode === BOOTSTRAP_MODE && Boolean(__LEASE_LOGIN_PREVIEW_KEY__)
  delete process.env.DEVICE_HUB_LOGIN_BOOTSTRAP
  const binding = supported ? readBootstrap().catch(() => null) : Promise.resolve(null)
  return async (url: string) => {
    try {
      const raw = await binding
      if (!raw) throw new LeaseNavigationError()
      await send(raw, url)
    } catch {
      throw new LeaseNavigationError()
    }
  }
}
