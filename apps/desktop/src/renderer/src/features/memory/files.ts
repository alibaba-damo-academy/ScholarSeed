import {
  MEMORY_DIMENSIONS,
  type MemoryDimension,
  type MemoryEntry,
  type MemoryGroup,
} from './context.ts'

const FILE_NAMES: Record<MemoryDimension, string> = {
  background: 'background.md',
  collaboration: 'collaboration.md',
  expression: 'expression.md',
  focus: 'research-focus.md',
  progress: 'research-progress.md',
}
export interface MemoryFile {
  name: string
  path: string
  dimension?: MemoryDimension
  entries: readonly MemoryEntry[]
  updatedAt: string
  text?: string
  content?: string
  status?: 'ok' | 'unreadable'
}
export function memoryFiles(group: MemoryGroup, sessionId?: string): MemoryFile[] {
  if (group.files) {
    return group.files.filter(
      (file) =>
        sessionId === undefined ||
        Boolean(
          file.dimension &&
          file.entries.some(
            (entry) => entry.sessionIds?.includes(sessionId) || entry.sessionId === sessionId
          )
        )
    )
  }
  const entries = group.entries.filter(
    (entry) =>
      sessionId === undefined ||
      entry.sessionId === sessionId ||
      entry.sessionIds?.includes(sessionId)
  )
  if (group.documents !== undefined)
    return group.documents.flatMap((document) => {
      const items = entries.filter((entry) => entry.dimension === document.dimension)
      if (sessionId !== undefined && !items.length) return []
      return [
        {
          ...document,
          text: document.content,
          entries: items,
          updatedAt:
            items
              .map((entry) => entry.updatedAt)
              .sort()
              .at(-1) ??
            document.updatedAt ??
            new Date(0).toISOString(),
        },
      ]
    })
  if (!entries.length) return []
  const file = (
    name: string,
    items: readonly MemoryEntry[],
    dimension?: MemoryDimension
  ): MemoryFile => ({
    name,
    path: `${group.path}${name}`,
    dimension,
    entries: items,
    updatedAt: items
      .map((entry) => entry.updatedAt)
      .sort()
      .at(-1)!,
  })
  return [
    ...(sessionId === undefined ? [file('MEMORY.md', entries)] : []),
    ...MEMORY_DIMENSIONS.flatMap((dimension) => {
      const items = entries.filter((entry) => entry.dimension === dimension)
      return items.length ? [file(FILE_NAMES[dimension], items, dimension)] : []
    }),
  ]
}

function mergeEntries(
  previous: readonly MemoryEntry[],
  next: readonly MemoryEntry[]
): MemoryEntry[] {
  const entries = new Map<string, MemoryEntry>()
  for (const entry of [...previous, ...next]) {
    const key = JSON.stringify([entry.id, entry.dimension, entry.source])
    const existing = entries.get(key)
    entries.set(
      key,
      existing
        ? {
            ...existing,
            ...entry,
            sessionIds: [
              ...new Set(
                [
                  ...(existing.sessionIds ?? []),
                  existing.sessionId,
                  ...(entry.sessionIds ?? []),
                  entry.sessionId,
                ].filter(Boolean)
              ),
            ],
          }
        : entry
    )
  }
  return [...entries.values()]
}

function mergeFiles(previous: readonly MemoryFile[], next: readonly MemoryFile[]): MemoryFile[] {
  const files = new Map<string, MemoryFile>()
  for (const file of [...previous, ...next]) {
    const key = file.path || `dimension:${file.dimension ?? file.name}`
    const existing = files.get(key)
    files.set(
      key,
      existing
        ? {
            ...existing,
            ...file,
            dimension: file.dimension ?? existing.dimension,
            text: file.text ?? existing.text,
            content: file.content ?? existing.content,
            entries: mergeEntries(existing.entries, file.entries),
          }
        : file
    )
  }
  return [...files.values()]
}

/** Perception documents supply current disk bytes for shared physical files. */
export function mergeMemoryGroups(
  conversation: readonly MemoryGroup[],
  perception: readonly MemoryGroup[]
): MemoryGroup[] {
  const groups = new Map<string, MemoryGroup>()
  for (const group of [...conversation, ...perception]) {
    const key = `${group.scope}:${group.id}`
    const previous = groups.get(key)
    const files = memoryFiles(group)
    groups.set(
      key,
      previous
        ? {
            ...previous,
            path: previous.path || group.path,
            unavailable: previous.unavailable || group.unavailable,
            entries: mergeEntries(previous.entries, group.entries),
            files: mergeFiles(memoryFiles(previous), files),
          }
        : { ...group, files: mergeFiles([], files) }
    )
  }
  return [...groups.values()]
}

export interface PerceptionLibraries {
  enabled: Record<'global' | 'project', boolean>
  captureEnabled: boolean
  groups: (Omit<MemoryGroup, 'entries'> & {
    entries: (Omit<MemoryEntry, 'updatedAt' | 'source'> & {
      updatedAt: number
      source: { kind: string; object_id: string; project_id: string }
    })[]
  })[]
}

export function perceptionGroups(snapshot: PerceptionLibraries): MemoryGroup[] {
  return snapshot.groups.map((group) => ({
    ...group,
    entries: group.entries.map((entry) => ({
      ...entry,
      previous: entry.previous ?? undefined,
      updatedAt: new Date(entry.updatedAt * 1000).toISOString(),
      source: `${entry.source.kind}:${entry.source.object_id}`,
    })),
  }))
}
