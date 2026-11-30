export interface MemoryObject {
  kind: 'literature' | 'artifact'
  object_id: string
  project_id?: string
}
export type ReadingAction = 'page' | 'scroll' | 'zoom'
export type Position = Record<string, number>
export interface ReadingEvent extends MemoryObject {
  event_id: string
  action: ReadingAction
  before: Position
  after: Position
}
export const READING_SETTLE_MS = 500

export function memoryObject(source: {
  kind: string
  project_id?: string
  literatureId?: string
  sessionId?: string
  artifactId?: string
  recordTarget?: { owner: string; scope_id: string } | null
  path?: string
}): MemoryObject | null {
  if (source.kind === 'literature' && source.literatureId)
    return {
      kind: 'literature',
      object_id: source.literatureId,
      ...(source.project_id === undefined ? {} : { project_id: source.project_id }),
    }
  if (source.kind === 'session-artifact' && source.sessionId && source.artifactId)
    return {
      kind: 'artifact',
      object_id: `${source.sessionId}:${source.artifactId}`,
      ...(source.project_id === undefined ? {} : { project_id: source.project_id }),
    }
  if (source.recordTarget?.owner === 'literature_attachment')
    return {
      kind: 'literature',
      object_id: source.recordTarget.scope_id,
      ...(source.project_id === undefined ? {} : { project_id: source.project_id }),
    }
  return null
}

export class ReadingCollector {
  private pending: ReadingEvent | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private emit: (event: ReadingEvent) => void
  private delay: number
  constructor(emit: (event: ReadingEvent) => void, delay = READING_SETTLE_MS) {
    this.emit = emit
    this.delay = delay
  }
  change(
    object: MemoryObject | null,
    action: ReadingAction,
    before: Position,
    after: Position,
    user: boolean
  ): void {
    if (!object || !user || JSON.stringify(before) === JSON.stringify(after)) return
    if (
      this.pending &&
      (this.pending.object_id !== object.object_id ||
        this.pending.kind !== object.kind ||
        this.pending.project_id !== object.project_id ||
        this.pending.action !== action)
    )
      this.flush()
    const event = { ...object, event_id: crypto.randomUUID(), action, before, after }
    this.pending = this.pending ? { ...this.pending, after } : event
    if (this.timer) clearTimeout(this.timer)
    if (action === 'page') this.flush()
    else this.timer = setTimeout(() => this.flush(), this.delay)
  }
  discard(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    this.pending = null
  }
  flush(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    const event = this.pending
    this.pending = null
    if (event && JSON.stringify(event.before) !== JSON.stringify(event.after)) this.emit(event)
  }
}
