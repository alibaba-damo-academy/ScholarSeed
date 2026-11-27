import { realpathSync } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import {
  beginDomains,
  ensureDirectories,
  reserveWriterDomain,
  type DomainNative,
} from '../../native/domains.cjs'
import { downloadPoolLockName, REGISTRY_DIRECTORY } from '../../native/registry.cjs'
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

function prepareWriterRoots(
  native: DomainNative,
  coordinator: string,
  roots: string[],
  create: boolean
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
  if (create) ensureDirectories(native, coordinator, roots)
}

function checkAdmissionFailure(error: unknown): never {
  const code = (error as NodeJS.ErrnoException).code
  if (code === 'ERR_DOMAIN_RELEASE' || code === 'ERR_LEASE_RELEASE' || code === 'ERR_LEASE_SYNC')
    retainUncertainDirectoryOwnership(error)
  throw error
}

function acquireWriter(
  native: DomainNative,
  coordinator: string,
  roots: string[],
  { maintenance = false, create = false } = {}
) {
  let domains: ReturnType<typeof beginDomains>
  try {
    prepareWriterRoots(native, coordinator, roots, create)
    domains = beginDomains(native, coordinator, roots, maintenance)
  } catch (error) {
    checkAdmissionFailure(error)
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
    if (!maintenance) domains.admit()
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
  maintenance = false
): RecordWriter {
  const { domains, close, isClosed, retain } = acquireWriter(native, coordinator, [root], {
    maintenance,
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
export function desktopDirectoryWriter(root: string): RecordWriter {
  return acquireDirectoryWriter(
    desktopDirectoryNative(),
    join(userInfo().homedir, REGISTRY_DIRECTORY),
    root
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
  let domains: ReturnType<typeof reserveWriterDomain>
  let canonical: string
  try {
    prepareWriterRoots(native, coordinator, [root], true)
    canonical = realpathSync.native(root)
    domains = reserveWriterDomain(native, coordinator, root, downloadPoolLockName(canonical))
  } catch (error) {
    checkAdmissionFailure(error)
  }
  let closed = false
  const owner = {
    root: canonical,
    check() {
      if (closed) throw new Error('Download pool ownership has ended')
      assertDirectoryOwnership()
      try {
        domains.check()
      } catch (error) {
        checkAdmissionFailure(error)
      }
    },
    close() {
      if (closed) return
      closed = true
      try {
        domains.close()
        retainedPoolOwners.delete(owner)
      } catch (error) {
        retainUncertainDirectoryOwnership(owner, error)
        throw error
      }
    },
  }
  retainedPoolOwners.add(owner)
  return owner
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
