// Small JSON records are replaced atomically; partial JSON is never published.
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fsyncSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  readSync,
  rmSync,
  writeFileSync,
  type BigIntStats,
} from 'node:fs'
import { basename, dirname } from 'node:path'

/** Create and flush a new private file under an admitted directory capability. */
export interface QualifiedRecordWriter {
  create(name: string, bytes: Buffer): void
}

const UNCERTAIN_RECORD_WRITE_CODES = new Set([
  'ERR_LEASE_SYNC',
  'ERR_LEASE_RELEASE',
  'ERR_DOMAIN_RELEASE',
])

export function uncertainRecordWriteCode(error: unknown): string | undefined {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code && UNCERTAIN_RECORD_WRITE_CODES.has(code) ? code : undefined
}

export interface QualifiedRecordConsumer {
  consume(path: string, expected: Buffer, device: string, inode: string): void
}

const RECORD_WRITE_OPERATION = {
  mkdir: 'mkdir',
  openTemporary: 'open-temporary',
  createTemporary: 'create-temporary',
  writeTemporary: 'write-temporary',
  syncTemporary: 'sync-temporary',
  closeTemporary: 'close-temporary',
  rename: 'rename',
  openDirectory: 'open-directory',
  syncDirectory: 'sync-directory',
  cleanupClose: 'cleanup-close',
  cleanupRemove: 'cleanup-remove',
  complete: 'complete',
} as const

export interface RecordWriteEvent {
  operation: (typeof RECORD_WRITE_OPERATION)[keyof typeof RECORD_WRITE_OPERATION]
  result: 'failed' | 'completed'
  elapsedMs: number
  published: boolean
  error?: unknown
}

export type RecordWriteObserver = (event: RecordWriteEvent) => void

function regularVersion(file: BigIntStats) {
  if (!file.isFile() || file.nlink !== 1n) throw new Error('Invalid linked or non-regular record')
  if (!file.ino) throw new Error('Record file identity is unavailable')
  return {
    size: file.size,
    stamp: `${file.dev}:${file.ino}:${file.size}:${file.ctimeNs}:${file.mtimeNs}`,
  }
}

export function recordVersion(path: string) {
  return regularVersion(lstatSync(path, { bigint: true }))
}

function recordChanged(cause?: unknown) {
  return Object.assign(new Error('Record changed during read', { cause }), {
    code: 'ERR_RECORD_CHANGED',
  })
}

/** A strict read reports the verified leaf stamp, including when the file exceeds the size limit. */
export function readRecord(
  path: string,
  maxBytes: number,
  strictLeaf = false,
  onVerified?: (stamp: string) => void
): Buffer {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError('Invalid record limit')
  if (onVerified && !strictLeaf) throw new TypeError('Verified record stamp requires a strict read')
  const expected = strictLeaf ? recordVersion(path) : undefined
  // Windows verifies the opened file against the named regular leaf. POSIX also refuses link traversal at open.
  const flags =
    strictLeaf && process.platform !== 'win32'
      ? constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
      : constants.O_RDONLY
  let descriptor: number | undefined
  try {
    const fd = openSync(path, flags)
    descriptor = fd
    const verifyLeaf = () => {
      if (!expected) return
      if (
        regularVersion(fstatSync(fd, { bigint: true })).stamp !== expected.stamp ||
        recordVersion(path).stamp !== expected.stamp
      )
        throw recordChanged()
      onVerified?.(expected.stamp)
    }
    const before = fstatSync(descriptor)
    if (!before.isFile()) throw new Error('Invalid or oversized record')
    if (before.size > maxBytes) {
      verifyLeaf()
      throw Object.assign(new Error('Invalid or oversized record'), {
        code: 'ERR_RECORD_TOO_LARGE',
      })
    }
    const bytes = Buffer.alloc(before.size + 1)
    let length = 0
    while (length < bytes.length) {
      const count = readSync(descriptor, bytes, length, bytes.length - length, null)
      if (count === 0) break
      length += count
    }
    const after = fstatSync(descriptor)
    if (
      length !== before.size ||
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      after.ctimeMs !== before.ctimeMs
    )
      throw recordChanged()
    verifyLeaf()
    return bytes.subarray(0, length)
  } catch (error) {
    if (expected && (error as NodeJS.ErrnoException).code === 'ENOENT') throw recordChanged(error)
    throw error
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
  }
}

export function writeJson(path: string, value: unknown, observe?: RecordWriteObserver): void {
  const serialized = JSON.stringify(value)
  if (serialized === undefined) throw new TypeError('A JSON record must have a serializable value')
  writeRecord(path, `${serialized}\n`, observe)
}

/** Publish exact saved bytes with the same durability and temporary-file ownership. */
export function writeRecord(
  path: string,
  bytes: string | Uint8Array,
  observe?: RecordWriteObserver,
  writer?: QualifiedRecordWriter
): void {
  const started = observe ? performance.now() : 0
  let published = false
  const report = (
    operation: RecordWriteEvent['operation'],
    result: RecordWriteEvent['result'],
    error?: unknown
  ): void => {
    if (!observe) return
    try {
      observe({ operation, result, elapsedMs: performance.now() - started, published, error })
    } catch {
      return
    }
  }
  const run = <Value>(operation: RecordWriteEvent['operation'], action: () => Value): Value => {
    if (!observe) return action()
    try {
      return action()
    } catch (error) {
      report(operation, 'failed', error)
      throw error
    }
  }
  const directory = dirname(path)
  run(RECORD_WRITE_OPERATION.mkdir, () => mkdirSync(directory, { recursive: true }))
  const temporary = `${path}.${randomUUID()}.tmp`
  let descriptor: number | undefined
  let created = false
  try {
    if (writer) {
      run(RECORD_WRITE_OPERATION.createTemporary, () =>
        writer.create(basename(temporary), Buffer.from(bytes))
      )
      created = true
    } else {
      descriptor = run(RECORD_WRITE_OPERATION.openTemporary, () => openSync(temporary, 'wx', 0o600))
      created = true
      const file = descriptor
      run(RECORD_WRITE_OPERATION.writeTemporary, () => writeFileSync(file, bytes))
      run(RECORD_WRITE_OPERATION.syncTemporary, () => fsyncSync(file))
      descriptor = undefined
      run(RECORD_WRITE_OPERATION.closeTemporary, () => closeSync(file))
    }
    run(RECORD_WRITE_OPERATION.rename, () => renameSync(temporary, path))
    published = true
    created = false
    // Windows cannot open a directory through this API. The file is flushed on
    // both platforms; macOS also flushes the rename's directory entry.
    if (process.platform !== 'win32') {
      descriptor = run(RECORD_WRITE_OPERATION.openDirectory, () => openSync(directory, 'r'))
      const directoryDescriptor = descriptor
      run(RECORD_WRITE_OPERATION.syncDirectory, () => fsyncSync(directoryDescriptor))
    }
  } finally {
    if (descriptor !== undefined) {
      const remainingDescriptor = descriptor
      run(RECORD_WRITE_OPERATION.cleanupClose, () => closeSync(remainingDescriptor))
    }
    if (created) run(RECORD_WRITE_OPERATION.cleanupRemove, () => rmSync(temporary, { force: true }))
  }
  report(RECORD_WRITE_OPERATION.complete, 'completed')
}
