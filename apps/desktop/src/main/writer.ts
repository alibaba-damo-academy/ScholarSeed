import { realpathSync } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import {
  beginDomains,
  ensureDirectories,
  type DomainAccessMode,
  type DomainNative,
} from '../../native/domains.cjs'
import { bindRegistry, downloadPoolLockName, REGISTRY_DIRECTORY } from '../../native/registry.cjs'
import { uncertainRecordWriteCode, writeRecord, type QualifiedRecordWriter } from './journal.ts'

export interface DirectoryWriter {
  close(): void
}

export interface DirectoryMaintenance extends DirectoryWriter {
  clearCache(aliases?: readonly (readonly [string, string])[]): void
  publishCache(staged: string, name: string): void
  consume(name: string, bytes: Buffer, device: string, inode: string): void
}

export interface RecordWriter extends DirectoryMaintenance, QualifiedRecordWriter {
  replace(name: string, bytes: Buffer): void
  withRecordLock(name: string, operation: () => void): void
}

export interface FileHandoff extends DirectoryWriter {
  copy(name: string, maxBytes: number): void
}

export interface DownloadPoolOwner extends DirectoryWriter {
  readonly root: string
  check(): void
}

const retainedPoolOwners = new Set<DownloadPoolOwner>()

// An uncertain release must not become a fresh writer capability. Keep the
// remaining native owners reachable and reject later admissions until exit.
const retained: unknown[] = []
let uncertain = false

export function assertDirectoryOwnership(): void {
  if (uncertain) throw new Error('Desktop directory ownership requires process exit')
}

export function retainUncertainDirectoryOwnership(...owners: unknown[]): void {
  retained.push(...owners)
  uncertain = true
}

function acquireWriter(
  native: DomainNative,
  coordinator: string,
  roots: string[],
  {
    mode = false,
    create = false,
    holdAdmission = false,
  }: { mode?: DomainAccessMode; create?: boolean; holdAdmission?: boolean } = {}
) {
  assertDirectoryOwnership()
  const coordinate = native.pin(coordinator, true)
  try {
    native.release(coordinate)
  } catch (error) {
    retainUncertainDirectoryOwnership(coordinate)
    throw error
  }
  // Creation holds the existing parent's namespace qualification. In native
  // launches the original application family also retains the encompassing
  // data-root membership; this is not a replacement for that guardian.
  let domains: ReturnType<typeof beginDomains>
  try {
    if (create) ensureDirectories(native, coordinator, roots)
    domains = beginDomains(native, coordinator, roots, mode)
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'ERR_DOMAIN_RELEASE' || code === 'ERR_LEASE_RELEASE') {
      retainUncertainDirectoryOwnership(error)
    }
    throw error
  }
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    try {
      domains.close()
    } catch (error) {
      retainUncertainDirectoryOwnership(domains)
      throw error
    }
  }
  try {
    domains.occupy()
    if (holdAdmission) domains.verifyReadBarriers()
    else if (mode !== true) domains.admit()
  } catch (error) {
    try {
      close()
    } catch (releaseError) {
      throw new AggregateError([error, releaseError], 'Desktop writer admission failed')
    }
    throw error
  }
  const retain = (...handles: unknown[]) => {
    closed = true
    retainUncertainDirectoryOwnership(...handles)
  }
  return { domains, close, isClosed: () => closed, retain }
}

export function acquireDirectoryWriter(
  native: DomainNative,
  coordinator: string,
  root: string,
  mode: DomainAccessMode = false
): RecordWriter {
  const maintenance = mode === true
  const { domains, close, isClosed, retain } = acquireWriter(native, coordinator, [root], {
    mode,
    create: true,
  })
  return {
    close,
    clearCache: (aliases) => domains.clearCache(root, aliases),
    publishCache: (staged, name) => domains.publishCache(root, staged, name),
    create: (name, bytes) => domains.create(root, name, bytes),
    replace: (name, bytes) => domains.replace(root, name, bytes),
    withRecordLock(name, operation) {
      if (isClosed() || maintenance) throw new Error('Record lock requires an admitted writer')
      const pin = native.pin(root, false)
      let lock: unknown
      try {
        lock = native.acquireAt(pin, name, true)
        operation()
      } catch (error) {
        if (uncertainRecordWriteCode(error)) {
          retain(lock, pin, domains)
        }
        throw error
      } finally {
        if (!isClosed()) {
          try {
            if (lock !== undefined) native.release(lock)
            native.release(pin)
          } catch (error) {
            retain(lock, pin, domains)
            throw error
          }
        }
      }
    },
    consume(name, bytes, device, inode) {
      if (isClosed() || !maintenance || !native.consumeAt)
        throw new Error('Record consumption requires directory maintenance')
      domains.checkWritable()
      const pin = native.pin(root, false)
      try {
        native.consumeAt(pin, name, bytes, device, inode)
      } catch (error) {
        if (
          ['ERR_LEASE_SYNC', 'ERR_LEASE_RELEASE'].includes(
            (error as NodeJS.ErrnoException).code ?? ''
          )
        ) {
          retain(pin, domains)
        }
        throw error
      } finally {
        if (!isClosed()) {
          try {
            native.release(pin)
          } catch (error) {
            retain(pin, domains)
            throw error
          }
        }
      }
    },
  }
}

/** Publish without inheriting sandbox-only ACLs from an existing Windows directory. */
export function writePrivateRecord(path: string, bytes: string | Uint8Array): void {
  const writer = desktopDirectoryWriter(dirname(path))
  try {
    writeRecord(path, bytes, undefined, writer)
  } finally {
    writer.close()
  }
}

export function desktopDirectoryNative(): DomainNative {
  return require('./lease.node') as DomainNative
}

/** Scope to the actual persistence directory, never a broad home lease. */
export function desktopDirectoryWriter(root: string, mode?: 'serialized-write'): RecordWriter {
  return acquireDirectoryWriter(
    desktopDirectoryNative(),
    join(userInfo().homedir, REGISTRY_DIRECTORY),
    root,
    mode
  )
}

/** Exclusive maintenance refuses active ancestors, descendants and family owners. */
export function desktopDirectoryMaintenance(root: string): RecordWriter {
  return acquireDirectoryWriter(
    desktopDirectoryNative(),
    join(userInfo().homedir, REGISTRY_DIRECTORY),
    root,
    true
  )
}

export function acquireDownloadPool(
  native: DomainNative,
  coordinator: string,
  root: string
): DownloadPoolOwner {
  const qualified = acquireWriter(native, coordinator, [root], {
    create: true,
    holdAdmission: true,
  })
  let pin: unknown
  let lock: unknown
  let registry = native
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    try {
      qualified.close()
      if (lock !== undefined) registry.release(lock)
      if (pin !== undefined) native.release(pin)
    } catch (error) {
      retainUncertainDirectoryOwnership(qualified, pin, lock, error)
      throw error
    }
  }
  try {
    const canonical = realpathSync.native(root)
    pin = native.pin(coordinator, false)
    registry = bindRegistry(native, coordinator, pin)
    lock = registry.acquireAt(pin, downloadPoolLockName(canonical), true)
    const check = () => {
      if (closed) throw new Error('Download pool ownership has ended')
      assertDirectoryOwnership()
      qualified.domains.check()
    }
    check()
    const owner = {
      root: canonical,
      check,
      close() {
        close()
        retainedPoolOwners.delete(owner)
      },
    }
    retainedPoolOwners.add(owner)
    return owner
  } catch (error) {
    if (
      ['ERR_LEASE_RELEASE', 'ERR_DOMAIN_RELEASE', 'ERR_LEASE_SYNC'].includes(
        (error as NodeJS.ErrnoException).code ?? ''
      )
    )
      retainUncertainDirectoryOwnership(qualified, pin, lock, error)
    else {
      try {
        close()
      } catch (releaseError) {
        throw new AggregateError(
          [error, releaseError],
          'Download pool admission and cleanup failed'
        )
      }
    }
    throw error
  }
}

export function desktopDownloadPool(root: string): DownloadPoolOwner {
  return acquireDownloadPool(
    desktopDirectoryNative(),
    join(userInfo().homedir, REGISTRY_DIRECTORY),
    root
  )
}

/** Both roots must be existing, distinct private directories. Never creates a root. */
export function acquireFileHandoff(
  native: DomainNative,
  coordinator: string,
  source: string,
  destination: string
): FileHandoff {
  if (source === destination) throw new Error('File handoff requires distinct roots')
  if (typeof native.copyAt !== 'function') throw new Error('Native file handoff is unsupported')
  const { domains, close } = acquireWriter(native, coordinator, [source, destination])
  return { close, copy: (name, maxBytes) => domains.copy(source, destination, name, maxBytes) }
}

export function desktopFileHandoff(source: string, destination: string): FileHandoff {
  return acquireFileHandoff(
    desktopDirectoryNative(),
    join(userInfo().homedir, REGISTRY_DIRECTORY),
    source,
    destination
  )
}
