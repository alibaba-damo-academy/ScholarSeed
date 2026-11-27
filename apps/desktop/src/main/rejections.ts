import { createHash, randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { readRecord } from './journal.ts'
import type { LatestVersionMeta } from '../updates.ts'

const MAX_RECORDS = 32
export const MAX_BYTES = 16 * 1024
const LEGACY_MAX_BYTES = 1024 * 1024

interface Rejection {
  id: string
  sha512?: string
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

export function decode(bytes: Buffer): State {
  const value = JSON.parse(bytes.toString('utf8'))
  if (value?.schema !== undefined) {
    if (
      value.schema === 2 &&
      Object.keys(value).length === 3 &&
      typeof value.revision === 'string' &&
      value.revision.length > 0 &&
      value.revision.length <= 128 &&
      Array.isArray(value.allowed) &&
      value.allowed.length <= MAX_RECORDS &&
      value.allowed.every((key: unknown) => typeof key === 'string' && /^[0-9a-f]{64}$/.test(key))
    )
      return value
    throw new Error('Invalid rejected update record')
  }
  const records = decodeLegacy(value)
  if (records.length > MAX_RECORDS)
    return requireRevalidation(createHash('sha256').update(bytes).digest('hex'))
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
          (typeof record.sha512 === 'string' && /^[0-9a-f]{128}$/.test(record.sha512)))
    )
  )
    throw new Error('Invalid rejected update record')
  return records
}

// A read-only gate may run repeatedly before the next successful check can migrate the file.
// Keep only a verified deny-by-default snapshot; never cache positive authorization.
let legacySnapshot: { path: string; stamp: string; state: Revalidation } | undefined

export function readOversizedLegacy(path: string): Revalidation {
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
    (!record.sha512 || record.sha512 === candidate.sha512.toLowerCase())
  )
}

function artifactKey(candidate: LatestVersionMeta): string {
  return createHash('sha256')
    .update(JSON.stringify([candidate.id, candidate.sha512.toLowerCase()]))
    .digest('hex')
}

export function rejectedRevision(state: State, candidate: LatestVersionMeta): string | undefined {
  if (Array.isArray(state)) return state.find((record) => matches(record, candidate))?.revision
  return state.allowed.includes(artifactKey(candidate)) ? undefined : state.revision
}

export function reject(state: State, candidate: LatestVersionMeta): State {
  const revision = randomUUID()
  if (!Array.isArray(state)) {
    const key = artifactKey(candidate)
    return { ...state, revision, allowed: state.allowed.filter((allowed) => allowed !== key) }
  }
  const previous = state.find((record) => matches(record, candidate))
  const next = [
    ...state.filter((record) => record !== previous),
    // Preserve the scope of ID-only legacy rejections until online revalidation.
    { ...(previous ?? { id: candidate.id, sha512: candidate.sha512.toLowerCase() }), revision },
  ]
  if (next.length > MAX_RECORDS || Buffer.byteLength(JSON.stringify(next)) + 1 > MAX_BYTES)
    return requireRevalidation(revision)
  return next
}

export function admit(state: State, candidate: LatestVersionMeta): State {
  if (Array.isArray(state)) {
    // An ID-only rejection also covers other digests. The grant authorizes just this one.
    if (state.some((record) => !record.sha512 && matches(record, candidate)))
      return { ...requireRevalidation(randomUUID()), allowed: [artifactKey(candidate)] }
    return state.filter((record) => !matches(record, candidate))
  }
  return { ...state, allowed: [...state.allowed, artifactKey(candidate)].slice(-MAX_RECORDS) }
}
