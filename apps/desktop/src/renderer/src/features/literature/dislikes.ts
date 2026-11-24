const HOT_DISLIKE_STORAGE_KEY = 'hot_papers_i_dislike'
const HOT_DISLIKE_TTL_MS = 30 * 24 * 60 * 60 * 1000

interface HotDislikeEntry {
  id: string
  storedAt: number
}

function isEntry(value: unknown): value is HotDislikeEntry {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as HotDislikeEntry).id === 'string' &&
    typeof (value as HotDislikeEntry).storedAt === 'number'
  )
}

function readEntries(): HotDislikeEntry[] {
  const raw = window.localStorage.getItem(HOT_DISLIKE_STORAGE_KEY)
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter(isEntry) : []
  } catch {
    return []
  }
}

function writeEntries(entries: HotDislikeEntry[]): void {
  window.localStorage.setItem(HOT_DISLIKE_STORAGE_KEY, JSON.stringify(entries))
}

function activeEntries(entries: HotDislikeEntry[], now: number): HotDislikeEntry[] {
  return entries.filter((entry) => now - entry.storedAt <= HOT_DISLIKE_TTL_MS)
}

/** Active disliked paper ids; entries older than the TTL are pruned and persisted. */
export function hotDislikeIds(): string[] {
  const entries = readEntries()
  const active = activeEntries(entries, Date.now())
  if (active.length !== entries.length) writeEntries(active)
  return active.map((entry) => entry.id)
}

/** Record a dislike with its store time, refreshing any prior entry for the same id. */
export function addHotDislike(id: string): void {
  const now = Date.now()
  const entries = activeEntries(readEntries(), now).filter((entry) => entry.id !== id)
  writeEntries([...entries, { id, storedAt: now }])
}
