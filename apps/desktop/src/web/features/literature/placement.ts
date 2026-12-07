import { useSyncExternalStore } from 'react'

import type { DocumentPanelContext } from '../../contracts/features'
import type { LiteratureVersionPreview } from './api'

export const VERSION_COMPARISON_PANEL = 'literature-version-comparison'

export interface VersionComparison {
  originalTab: string
  revisedTab: string
  summary: LiteratureVersionPreview
  selected?: number
}

let comparison: VersionComparison | undefined
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setVersionComparison(next: VersionComparison): void {
  comparison = next
  for (const listener of listeners) listener()
}

export function useVersionComparison(): VersionComparison | undefined {
  return useSyncExternalStore(subscribe, () => comparison)
}

export function matchesVersionComparison(context: DocumentPanelContext): boolean {
  return context.viewer === 'pdf' && context.tabId === comparison?.revisedTab
}
