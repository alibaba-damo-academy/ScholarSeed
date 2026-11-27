import { createHash, randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readRecord } from './journal.ts'
import type { LatestVersionMeta } from '../updates.ts'

const MAX_RECORDS = 32
export const MAX_BYTES = 16 * 1024
const LEGACY_MAX_BYTES = 1024 * 1024
const LEGACY_READER_LIMIT = 4096
const HISTORY_FILE = 'rejections.json'
export const HISTORY_LIMIT = MAX_BYTES + 1024
const DIGEST = /^[0-9a-f]{128}$/
const HASH = /^[0-9a-f]{64}$/

interface Rejection {
  id: string
  sha512?: string
  allowed?: string[]
  revision: string
}

// Once full, every identity requires a fresh grant except these exact revalidated artifacts.
interface Revalidation {
  schema: 2
  revision: string
  allowed: string[]
}

export type State = Rejection[] | Revalidation

function requireRevalidation(revision: string): Revalidation {
  return { schema: 2, revision, allowed: [] }
}

function decode(value: unknown): State {
  const stored = value as Partial<Revalidation> | null
  if (stored?.schema !== undefined) {
    if (
      stored.schema === 2 &&
      Object.keys(stored).length === 3 &&
      typeof stored.revision === 'string' &&
      stored.revision.length > 0 &&
      stored.revision.length <= 128 &&
      Array.isArray(stored.allowed) &&
      stored.allowed.length <= MAX_RECORDS &&
      stored.allowed.every((key: unknown) => typeof key === 'string' && HASH.test(key))
    )
      return stored as Revalidation
    throw new Error('Invalid rejected update record')
  }
  const records = decodeLegacy(value)
  if (records.length > MAX_RECORDS) return requireRevalidation(fingerprint(records))
  return records
}

function decodeLegacy(value: unknown): Rejection[] {
  // Older clients wrote a single ID, optionally qualified by its archive digest, or a list.
  const records = Array.isArray(value) ? value : [value]
  if (
    !records.length ||
    !records.every(
      (record) =>
        record &&
        typeof record.id === 'string' &&
        record.id &&
        typeof record.revision === 'string' &&
        record.revision &&
        (record.sha512 === undefined ||
          (typeof record.sha512 === 'string' && DIGEST.test(record.sha512))) &&
        (record.allowed === undefined ||
          (record.sha512 === undefined &&
            Array.isArray(record.allowed) &&
            record.allowed.length <= MAX_RECORDS &&
            record.allowed.every((key: unknown) => typeof key === 'string' && DIGEST.test(key))))
    )
  )
    throw new Error('Invalid rejected update record')
  return records
}

// A read-only gate may run repeatedly before the next successful check can migrate the file.
// Keep only a verified deny-by-default snapshot; never cache positive authorization.
let legacySnapshot: { path: string; stamp: string; state: Revalidation } | undefined

function readOversizedLegacy(path: string): Revalidation {
  const stamp = () => {
    const file = statSync(path, { bigint: true })
    if (!file.isFile() || file.size <= MAX_BYTES || file.size > LEGACY_MAX_BYTES)
      throw new Error('Invalid or oversized rejected update record')
    return `${file.dev}:${file.ino}:${file.size}:${file.ctimeNs}:${file.mtimeNs}`
  }
  const before = stamp()
  if (legacySnapshot?.path === path && legacySnapshot.stamp === before) return legacySnapshot.state
  const bytes = readRecord(path, LEGACY_MAX_BYTES)
  const value = JSON.parse(bytes.toString('utf8'))
  if (value?.schema !== undefined) throw new Error('Invalid legacy update rejection record')
  decodeLegacy(value)
  if (stamp() !== before) throw new Error('Rejected update record changed during migration')
  const state = requireRevalidation(createHash('sha256').update(before).update(bytes).digest('hex'))
  legacySnapshot = { path, stamp: before, state }
  return state
}

function matches(record: Rejection, candidate: LatestVersionMeta): boolean {
  return (
    record.id === candidate.id &&
    (!record.sha512 || record.sha512 === candidate.sha512.toLowerCase()) &&
    !record.allowed?.includes(candidate.sha512.toLowerCase())
  )
}

function artifactKey(candidate: Pick<LatestVersionMeta, 'id' | 'sha512'>): string {
  return createHash('sha256')
    .update(JSON.stringify([candidate.id, candidate.sha512.toLowerCase()]))
    .digest('hex')
}

export function rejectedRevision(state: State, candidate: LatestVersionMeta): string | undefined {
  if (Array.isArray(state)) return state.find((record) => matches(record, candidate))?.revision
  return state.allowed.includes(artifactKey(candidate)) ? undefined : state.revision
}

export function reject(state: State, candidate: LatestVersionMeta): State {
  return addRejection(state, {
    id: candidate.id,
    sha512: candidate.sha512.toLowerCase(),
    revision: randomUUID(),
  })
}

function addRejection(state: State, record: Rejection): State {
  const { id, sha512, revision } = record
  if (!Array.isArray(state)) {
    if (!sha512) return requireRevalidation(revision)
    const key = artifactKey({ id, sha512 })
    return { ...state, revision, allowed: state.allowed.filter((allowed) => allowed !== key) }
  }
  const wildcard = state.find((item) => item.id === id && !item.sha512)
  const next = [
    ...state.filter((item) => item.id !== id || (sha512 && item.sha512 && item.sha512 !== sha512)),
    wildcard && sha512
      ? { ...wildcard, revision, allowed: wildcard.allowed?.filter((digest) => digest !== sha512) }
      : record,
  ]
  if (next.length > MAX_RECORDS || Buffer.byteLength(JSON.stringify(next)) + 1 > MAX_BYTES)
    return requireRevalidation(revision)
  return next
}

export function admit(state: State, candidate: LatestVersionMeta): State {
  if (Array.isArray(state)) {
    const remaining = state.filter((record) => !matches(record, candidate))
    const wildcard = state.find((record) => !record.sha512 && matches(record, candidate))
    if (!wildcard) return remaining
    const allowed = [...(wildcard.allowed ?? []), candidate.sha512.toLowerCase()].slice(
      -MAX_RECORDS
    )
    const next = [...remaining, { ...wildcard, allowed }]
    if (Buffer.byteLength(JSON.stringify(next)) + 1 > MAX_BYTES)
      return { ...requireRevalidation(randomUUID()), allowed: [artifactKey(candidate)] }
    return next
  }
  return { ...state, allowed: [...state.allowed, artifactKey(candidate)].slice(-MAX_RECORDS) }
}

function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function optionalBytes(path: string, limit: number, read: typeof readRecord): Buffer | null {
  try {
    return read(path, limit)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

function legacyState(path: string, read: typeof readRecord): State {
  try {
    const bytes = optionalBytes(path, MAX_BYTES, read)
    return bytes ? decode(JSON.parse(bytes.toString('utf8'))) : []
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_RECORD_TOO_LARGE')
      return readOversizedLegacy(path)
    throw error
  }
}

export function historyPath(path: string): string {
  return join(dirname(path), HISTORY_FILE)
}

// The old updater owns one {id, revision} slot. Its writes and removals must
// never erase the modern updater's independent candidate history. The two
// fingerprints recognize either side of an interrupted compatibility write.
interface Snapshot {
  state: State
  imported?: { schema: 1; previous: string; projected: string; state: State }
}

function imported(state: State, identity: string): Snapshot {
  return { state, imported: { schema: 1, previous: identity, projected: identity, state } }
}

export function load(path: string, read: typeof readRecord): Snapshot {
  const bytes = optionalBytes(historyPath(path), HISTORY_LIMIT, read)
  const legacy = legacyState(path, read)
  if (!bytes)
    return Array.isArray(legacy) && !legacy.length
      ? { state: legacy }
      : imported(legacy, fingerprint(legacy))
  const disk = JSON.parse(bytes.toString('utf8'))
  if (
    disk?.schema !== 1 ||
    typeof disk.previous !== 'string' ||
    !HASH.test(disk.previous) ||
    typeof disk.projected !== 'string' ||
    !HASH.test(disk.projected)
  )
    throw new Error('Invalid rejection history')
  const state: State = Array.isArray(disk.state) && !disk.state.length ? [] : decode(disk.state)
  const identity = fingerprint(legacy)
  if (
    identity === disk.previous ||
    identity === disk.projected ||
    (Array.isArray(legacy) && !legacy.length)
  )
    return { state }
  // Another version published a rejection since the last compatibility write.
  const merged = Array.isArray(legacy)
    ? legacy.reduce<State>(
        (current, { id, revision, sha512 }) => addRejection(current, { id, revision, sha512 }),
        state
      )
    : requireRevalidation(identity)
  return imported(merged, identity)
}

export function publication(
  path: string,
  state: State,
  rejected: LatestVersionMeta | undefined,
  read: typeof readRecord
) {
  const legacy = legacyState(path, read)
  // A compact history can only project its most recent known rejection.
  let selected = Array.isArray(state) ? state.at(-1) : undefined
  if (!Array.isArray(state)) {
    if (rejected)
      selected = {
        id: rejected.id,
        sha512: rejected.sha512.toLowerCase(),
        revision: state.revision,
      }
    else if (Array.isArray(legacy)) {
      const last = legacy.at(-1)
      if (
        last &&
        (!last.sha512 || !state.allowed.includes(artifactKey({ id: last.id, sha512: last.sha512 })))
      )
        selected = last
    }
  }
  let marker: Rejection | undefined
  if (selected) {
    const { id, revision, sha512 } = selected
    marker = { id, revision, ...(sha512 ? { sha512 } : {}) }
    if (Buffer.byteLength(JSON.stringify(marker)) + 1 > LEGACY_READER_LIMIT) marker = undefined
  }
  return {
    history: {
      schema: 1,
      state,
      previous: fingerprint(legacy),
      projected: fingerprint(marker ? [marker] : []),
    },
    marker,
  }
}
