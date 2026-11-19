const PREFIX = 'perception-outbox-v1:'
const MAX_PENDING = 64
const MAX_STORED_CHARS = 256000
type StoragePort = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** Only bounded reader metadata is queued here; canonical observations belong to SQLite. */
export class Outbox<T extends { event_id: string }> {
  private events: T[] = []
  private key: string
  constructor(
    private storage: StoragePort,
    scope: string,
    private limit = MAX_PENDING
  ) {
    this.key = PREFIX + scope
    const stored = storage.getItem(this.key)
    if (!stored) return
    if (stored.length > MAX_STORED_CHARS) throw new Error('perception_outbox_invalid')
    const parsed: unknown = JSON.parse(stored)
    if (
      !Array.isArray(parsed) ||
      parsed.length > limit ||
      parsed.some((e) => !e || typeof e.event_id !== 'string')
    )
      throw new Error('perception_outbox_invalid')
    this.events = parsed as T[]
  }
  peek(): T | undefined {
    return this.events[0]
  }
  append(event: T): boolean {
    if (this.events.some((e) => e.event_id === event.event_id)) return true
    if (this.events.length >= this.limit) return false
    this.save([...this.events, event])
    return true
  }
  acknowledge(id: string): void {
    this.save(this.events.filter((e) => e.event_id !== id))
  }
  clear(): void {
    this.storage.removeItem(this.key)
    this.events = []
  }
  private save(events: T[]): void {
    const value = JSON.stringify(events)
    if (value.length > MAX_STORED_CHARS) throw new Error('perception_outbox_full')
    this.storage.setItem(this.key, value)
    this.events = JSON.parse(value) as T[]
  }
}
