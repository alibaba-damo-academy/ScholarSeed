import { createContext, useContext } from 'react'

export const MEMORY_DIMENSIONS = [
  'background',
  'collaboration',
  'expression',
  'focus',
  'progress',
] as const
export type MemoryDimension = (typeof MEMORY_DIMENSIONS)[number]
export type MemoryScope = 'global' | 'project'
export const MEMORY_DIMENSION_SCOPE: Record<MemoryDimension, MemoryScope> = {
  background: 'global',
  collaboration: 'project',
  expression: 'project',
  focus: 'project',
  progress: 'project',
}
export interface MemoryEntry {
  id: string
  dimension: MemoryDimension
  content: string
  previous?: string | null
  revision?: number
  change: 'added' | 'updated'
  sessionId: string
  sessionIds?: readonly string[]
  source: string
  updatedAt: string
}
export interface MemoryGroup {
  unavailable?: boolean
  id: string
  scope: MemoryScope
  name: string
  path: string
  entries: readonly MemoryEntry[]
  files?: readonly MemoryDocument[]
  documents?: readonly {
    name: string
    path: string
    content: string
    dimension: MemoryDimension
    updatedAt?: string
  }[]
}
export interface MemoryDocument {
  name: string
  path: string
  dimension?: MemoryDimension
  entries: readonly MemoryEntry[]
  updatedAt: string
  text?: string
  status?: 'ok' | 'unreadable'
}
export interface MemoryState {
  authenticated: boolean
  accountRevision?: number
  enabled: Record<MemoryScope, boolean>
  groups: readonly MemoryGroup[]
  setEnabled(scope: MemoryScope, enabled: boolean): void | Promise<void>
  clear(id: string): void | Promise<void>
  captureEnabled?: boolean
  setCaptureEnabled?(enabled: boolean): void | Promise<void>
  busy?: boolean
  captureReady: boolean
  librariesReady: boolean
  sessionChanges?(sessionId: string, signal?: AbortSignal): Promise<MemoryGroup[]>
}
// A missing provider keeps unconnected production surfaces hidden.
export const MemoryContext = createContext<MemoryState | null>(null)
export const useMemory = (): MemoryState | null => useContext(MemoryContext)
