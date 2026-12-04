/** Optional renderer port; composition installs the memory feature implementation. */
export interface PerceptionObject {
  kind: 'literature' | 'artifact'
  object_id: string
  project_id?: string
}
export interface PerceptionSource {
  kind: string
  project_id?: string
  literatureId?: string
  sessionId?: string
  artifactId?: string
  recordTarget?: { owner: string; scope_id: string } | null
}
export interface ReadingObserver {
  change(
    action: 'page' | 'scroll' | 'zoom',
    before: Record<string, number>,
    after: Record<string, number>,
    user: boolean
  ): void
  flush(): void
}
export interface PerceptionAction {
  project_id: string
  context_project_id: string
  subject_type: 'setting' | 'panel' | 'document_view' | 'task'
  subject_id: string
  action: 'change' | 'pause' | 'resume' | 'confirm' | 'accept' | 'reject' | 'rewrite'
  before: Record<string, unknown>
  after: Record<string, unknown>
  file?: PerceptionObject
}
export interface PerceptionPort {
  action(input: PerceptionAction): void
  object(source: PerceptionSource): PerceptionObject | null
  reader(source: PerceptionSource): ReadingObserver
  watch(source: PerceptionSource, element: HTMLElement): () => void
}
export const perception: { current: PerceptionPort | null } = { current: null }

export const READING_INTENT_MS = 1000
