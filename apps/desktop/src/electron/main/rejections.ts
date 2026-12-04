import { createHash, randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { readRecord } from './journal.ts'
import { recordVersion } from './journal.ts'
import type { LatestVersionMeta } from '../../common/contracts/updates.ts'

const MAX_RECORDS = 32
export const MAX_BYTES = 16 * 1024
const LEGACY_MAX_BYTES = 1024 * 1024
const LEGACY_READER_LIMIT = 4096
const HISTORY_FILE = 'rejections.json'
const PENDING_FILE = 'rejections.pending.json'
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

class InvalidRejectionRecord extends Error {}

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
    throw new InvalidRejectionRecord('Invalid rejected update record')
  }
  const records = decodeLegacy(value)
  if (records.length > MAX_RECORDS) return requireRevalidation(fingerprint(records))
  const scopes = new Map<string, Rejection>()
  for (const record of records) {
    const key = JSON.stringify([record.id, record.sha512])
    const previous = scopes.get(key)
    // Older lists can repeat a scope. Keep only shared exceptions and fence both old revisions.
    if (previous && !isDeepStrictEqual(previous, record)) {
      scopes.set(key, {
        ...record,
        revision: fingerprint([previous, record]),
        allowed: previous.allowed?.filter((digest) => record.allowed?.includes(digest)),
      })
    } else scopes.set(key, record)
  }
  return [...scopes.values()]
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
    throw new InvalidRejectionRecord('Invalid rejected update record')
  return records
}

// A read-only gate may run repeatedly before the next successful check can migrate the file.
// Keep only a verified deny-by-default snapshot; never cache positive authorization.
let legacySnapshot: { path: string; stamp: string; state: Revalidation } | undefined

function readOversizedLegacy(path: string, read: typeof readRecord): Revalidation {
  const { size, stamp } = recordVersion(path)
  if (size <= MAX_BYTES) throw new Error('Rejected update record changed during migration')
  if (legacySnapshot?.path === path && legacySnapshot.stamp === stamp) return legacySnapshot.state
  const hash = createHash('sha256').update(stamp)
  // Beyond the legacy writer's own ceiling, deny everything without allocating the file.
  if (size <= LEGACY_MAX_BYTES) {
    const bytes = read(path, LEGACY_MAX_BYTES, true)
    const value = JSON.parse(bytes.toString('utf8'))
    if (value?.schema !== undefined) throw new Error('Invalid legacy update rejection record')
    if (!Array.isArray(value) || value.length) decodeLegacy(value)
    hash.update(bytes)
  }
  if (recordVersion(path).stamp !== stamp)
    throw new Error('Rejected update record changed during migration')
  const state = requireRevalidation(hash.digest('hex'))
  legacySnapshot = { path, stamp, state }
  return state
}

type Artifact = Pick<LatestVersionMeta, 'id' | 'sha512'>

function matches(record: Rejection, candidate: Artifact): boolean {
  return (
    record.id === candidate.id &&
    (!record.sha512 || record.sha512 === candidate.sha512.toLowerCase()) &&
    !record.allowed?.includes(candidate.sha512.toLowerCase())
  )
}

export function artifactKey(candidate: Artifact): string {
  return createHash('sha256')
    .update(JSON.stringify([candidate.id, candidate.sha512.toLowerCase()]))
    .digest('hex')
}

export function rejectedRevision(state: State, candidate: Artifact): string | undefined {
  if (Array.isArray(state)) return state.find((record) => matches(record, candidate))?.revision
  return state.allowed.includes(artifactKey(candidate)) ? undefined : state.revision
}

export function reject(state: State, candidate: LatestVersionMeta, revision = randomUUID()): State {
  return addRejection(state, {
    id: candidate.id,
    sha512: candidate.sha512.toLowerCase(),
    revision,
  })
}

interface UnpublishedRejection {
  revision: ReturnType<typeof randomUUID>
  isCurrent?: () => boolean | undefined
  disposition?: 'recorded' | 'superseded'
}

export class UnpublishedRejections {
  private readonly claims = new Map<string, Set<UnpublishedRejection>>()

  private key(path: string, candidate: Artifact): string {
    return JSON.stringify([path, candidate.id, candidate.sha512.toLowerCase()])
  }

  has(path: string, candidate: Artifact): boolean {
    return this.claims.size > 0 && this.claims.has(this.key(path, candidate))
  }

  add(
    path: string,
    candidate: Artifact,
    isCurrent?: () => boolean | undefined
  ): UnpublishedRejection {
    const key = this.key(path, candidate)
    const claims = this.claims.get(key) ?? new Set<UnpublishedRejection>()
    const claim = { revision: randomUUID(), isCurrent }
    claims.add(claim)
    this.claims.set(key, claims)
    return claim
  }

  /** The caller holds the shared rejection writer throughout observation and publication. */
  publish(
    path: string,
    candidate: Artifact,
    write: (revision: UnpublishedRejection['revision'], published: () => void) => void
  ): void {
    const key = this.key(path, candidate)
    const claims = this.claims.get(key)
    if (!claims) return
    const finish = (claim: UnpublishedRejection, disposition: 'recorded' | 'superseded') => {
      claim.disposition = disposition
      claims.delete(claim)
      if (!claims.size) this.claims.delete(key)
    }
    for (const claim of claims) {
      if (claim.isCurrent?.() === false) finish(claim, 'superseded')
      else {
        // A refusal accepted under the writer outlives a later policy change or failed write.
        claim.isCurrent = undefined
        write(claim.revision, () => finish(claim, 'recorded'))
      }
    }
  }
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

function optionalBytes(
  path: string,
  limit: number,
  read: typeof readRecord,
  onVerified?: (stamp: string) => void
): Buffer | null {
  try {
    return read(path, limit, true, onVerified)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

function legacyState(path: string, read: typeof readRecord): State {
  try {
    const bytes = optionalBytes(path, MAX_BYTES, read)
    if (!bytes) return []
    const value = JSON.parse(bytes.toString('utf8'))
    // The legacy writer removed an empty list. An on-disk [] cannot clear revocations.
    if (Array.isArray(value) && !value.length)
      return requireRevalidation(fingerprint(recordVersion(path).stamp))
    return decode(value)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_RECORD_TOO_LARGE')
      return readOversizedLegacy(path, read)
    throw error
  }
}

export function historyPath(path: string): string {
  return join(dirname(path), HISTORY_FILE)
}

export function pendingPath(path: string): string {
  return join(dirname(path), PENDING_FILE)
}

type Marker = Rejection | Revalidation

function markerState(marker?: Marker): State {
  if (!marker) return []
  return 'id' in marker ? [marker] : marker
}

function compatibilityMarker(record: Rejection): Marker {
  const { id, revision, sha512 } = record
  const marker = { id, revision, ...(sha512 ? { sha512 } : {}) }
  // The old reader refuses a compact denial if the release ID cannot fit in its slot.
  if (Buffer.byteLength(JSON.stringify(marker)) + 1 > LEGACY_READER_LIMIT)
    return requireRevalidation(fingerprint(revision))
  return marker
}

function projectsRevocation(state: State, marker: Marker): boolean {
  if (Array.isArray(state)) {
    const last = state.at(-1)
    return !!last && fingerprint(compatibilityMarker(last)) === fingerprint(marker)
  }
  if (!('id' in marker)) return marker.revision === fingerprint(state.revision)
  return (
    marker.revision === state.revision &&
    !!marker.sha512 &&
    !state.allowed.includes(artifactKey({ id: marker.id, sha512: marker.sha512 }))
  )
}

// The old updater owns one {id, revision} slot. Its writes and removals must
// never erase the modern updater's independent candidate history. The two
// fingerprints recognize either side of an interrupted compatibility write.
interface History {
  schema: 1
  previous: string
  projected: string
  state: State
  marker?: Marker
}

interface Snapshot {
  state: State
  imported?: History
  pending?: boolean
  restoreMarker?: Marker
}

function imported(state: State, identity: string): Snapshot {
  return { state, imported: { schema: 1, previous: identity, projected: identity, state } }
}

// A compatibility slot can convey revocations, but only the modern history retains grants.
function initialImport(legacy: State): Snapshot {
  if (Array.isArray(legacy) && !legacy.length) return { state: [] }
  const identity = fingerprint(legacy)
  const state = Array.isArray(legacy)
    ? legacy.map(({ id, revision, sha512 }) => ({ id, revision, sha512 }))
    : requireRevalidation(identity)
  return imported(state, identity)
}

function readHistory(
  path: string,
  read: typeof readRecord,
  pending = false
): History | Revalidation | undefined {
  let bytes: Buffer | null
  let stamp: string | undefined
  // Use the observed file identity even if the name is replaced after the read.
  // Without verified identity a fresh denial must never match a previous online grant.
  const damaged = (contents?: Buffer) => {
    const hash = createHash('sha256').update(stamp ?? randomUUID())
    if (contents) hash.update(contents)
    return requireRevalidation(hash.digest('hex'))
  }
  try {
    const limit = pending ? HISTORY_LIMIT + LEGACY_READER_LIMIT : HISTORY_LIMIT
    bytes = optionalBytes(path, limit, read, (verified) => {
      stamp = verified
    })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ERR_RECORD_TOO_LARGE') throw error
    return damaged()
  }
  if (!bytes) return undefined
  try {
    const disk = JSON.parse(bytes.toString('utf8'))
    if (
      disk?.schema !== 1 ||
      typeof disk.previous !== 'string' ||
      !HASH.test(disk.previous) ||
      typeof disk.projected !== 'string' ||
      !HASH.test(disk.projected)
    )
      throw new InvalidRejectionRecord('Invalid rejection history')
    const state = Array.isArray(disk.state) && !disk.state.length ? [] : decode(disk.state)
    if (pending) {
      const marker = disk.marker
      const projected = decode(marker)
      if (
        Array.isArray(marker) ||
        marker.allowed?.length ||
        fingerprint(projected) !== disk.projected ||
        !projectsRevocation(state, marker)
      )
        throw new InvalidRejectionRecord('Invalid pending rejection marker')
      return { schema: 1, previous: disk.previous, projected: disk.projected, state, marker }
    }
    return { schema: 1, previous: disk.previous, projected: disk.projected, state }
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof InvalidRejectionRecord)) throw error
    return damaged(bytes)
  }
}

function mergePendingRejections(state: State, records: Rejection[], revision: string): State {
  if (!Array.isArray(state)) {
    // Compact grants store hashes. A wildcard can only retain exceptions whose
    // original ID and digest we can recover from the explicit records.
    const known = new Map<string, Artifact>()
    const wildcard = records.some((record) => !record.sha512)
    for (const record of records) {
      for (const sha512 of record.sha512 ? [record.sha512] : (record.allowed ?? [])) {
        const artifact = { id: record.id, sha512 }
        known.set(artifactKey(artifact), artifact)
      }
    }
    const allowed = state.allowed.filter((key) => {
      const artifact = known.get(key)
      return artifact ? !rejectedRevision(records, artifact) : !wildcard
    })
    return { ...state, revision, allowed }
  }
  for (const record of records) {
    // Replaying the same durable entry must retain its revision and its verified exceptions.
    if (Array.isArray(state) && state.some((entry) => isDeepStrictEqual(entry, record))) continue
    // An exception to a wildcard is valid only when the other history also permits that digest.
    const allowed = record.allowed?.filter(
      (sha512) => !rejectedRevision(state, { id: record.id, sha512 })
    )
    state = addRejection(state, { ...record, revision, allowed })
  }
  return state
}

function replayHistory(pending: History | Revalidation, committed: History | Revalidation) {
  // A prior replay may have committed additional legacy denials before pending-file removal.
  // Both snapshots bound eligibility until the shared writer has finished the transaction.
  if (pending.schema === 2 || committed.schema === 2)
    return requireRevalidation(fingerprint([pending, committed]))
  const intent = pending.state
  const saved = committed.state
  if (isDeepStrictEqual(intent, saved)) return pending

  // A fresh revision fences responses issued before this interrupted revocation. Derive it
  // from the unchanged intent so retrying recovery does not manufacture successive revisions.
  const revision = fingerprint(pending)
  let state: State
  if (Array.isArray(intent)) state = mergePendingRejections(saved, intent, revision)
  else if (Array.isArray(saved)) state = mergePendingRejections(intent, saved, revision)
  else
    state = {
      ...intent,
      revision,
      allowed: intent.allowed.filter((key) => saved.allowed.includes(key)),
    }
  return { ...pending, state }
}

export function load(path: string, read: typeof readRecord): Snapshot {
  const pending = readHistory(pendingPath(path), read, true)
  const committed = readHistory(historyPath(path), read)
  const disk = pending && committed ? replayHistory(pending, committed) : (pending ?? committed)
  const legacy = legacyState(path, read)
  if (!disk) return initialImport(legacy)
  const identity = fingerprint(legacy)
  // Leave damaged history untouched during probes. Either file changing fences an in-flight grant.
  if (disk.schema === 2) {
    const state = requireRevalidation(fingerprint([disk.revision, identity]))
    if (!pending) return { state }
    return {
      state,
      imported: { schema: 1, state, previous: identity, projected: fingerprint(state) },
      restoreMarker: state,
      pending: true,
    }
  }
  const state = disk.state
  if (
    identity === disk.previous ||
    identity === disk.projected ||
    (Array.isArray(legacy) && !legacy.length)
  ) {
    if (!pending) return { state }
    // Roll forward an interrupted revocation, including when the old client removed its slot.
    const { marker, ...history } = disk
    return {
      state,
      imported: history,
      pending: true,
      restoreMarker: identity !== disk.projected ? marker : undefined,
    }
  }
  // Another version published a rejection since the last compatibility write.
  const merged = Array.isArray(legacy)
    ? legacy.reduce<State>(
        (current, { id, revision, sha512 }) => addRejection(current, { id, revision, sha512 }),
        state
      )
    : requireRevalidation(identity)
  return { ...imported(merged, identity), pending: !!pending }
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
  let marker: Marker | undefined
  if (selected) marker = compatibilityMarker(selected)
  else if (!Array.isArray(state) && !Array.isArray(legacy)) {
    marker = requireRevalidation(state.revision)
  }
  return {
    history: {
      schema: 1,
      state,
      previous: fingerprint(legacy),
      projected: fingerprint(markerState(marker)),
    },
    marker,
  }
}
