import { useSyncExternalStore } from 'react'
import type { DocumentPanelContext } from '../../contracts/features'
import { LITERATURE_ATTACHMENT_OWNER } from './note'
import type { LiteratureAttachmentSummary } from '../../contracts/literature'
import {
  DOCUMENT_PANEL_REQUEST_KEY,
  type DocumentPanelRequest,
  type DocumentWorkspace,
} from '../workbench/workspace'
import type {
  LiteratureMigrationEntry,
  LiteratureMigrationPreview,
  LiteratureVersionChoice,
  LiteratureVersionSearches,
  LiteratureVersionPreview,
} from './api'

export const MIGRATION_REVIEW_PANEL = 'literature-migration-review'
export const VERSION_COMPARISON_PANEL = 'literature-version-comparison'

export interface VersionComparison {
  literatureId: string
  origin: LiteratureAttachmentSummary
  destination: LiteratureAttachmentSummary
  originalTab: string
  revisedTab: string
  summary: LiteratureVersionPreview
  selected?: number
}

export interface MigrationReview {
  literatureId: string
  origin: LiteratureAttachmentSummary
  destination: LiteratureAttachmentSummary
  preview: LiteratureMigrationPreview
  choices: Record<string, LiteratureVersionChoice>
  searches: LiteratureVersionSearches
  drafts: Record<string, { text: string; page: string }>
  entry: LiteratureMigrationEntry
  returnTabId: string
  phase: 'reading' | 'returning'
}

let review: MigrationReview | undefined
let comparison: VersionComparison | undefined
const listeners = new Set<() => void>()

export function setMigrationReview(next?: MigrationReview): void {
  review = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useMigrationReview(): MigrationReview | undefined {
  return useSyncExternalStore(subscribe, () => review)
}

export function setVersionComparison(next: VersionComparison): void {
  comparison = next
  for (const listener of listeners) listener()
}

export function useVersionComparison(): VersionComparison | undefined {
  return useSyncExternalStore(subscribe, () => comparison)
}

export function showVersionReaderPanel(
  workspace: DocumentWorkspace,
  tabId: string,
  id: typeof MIGRATION_REVIEW_PANEL | typeof VERSION_COMPARISON_PANEL,
  page?: number
): boolean {
  const tab = workspace.getSnapshot().tabs[tabId]
  if (!tab) return false
  const previous = tab.viewState?.[DOCUMENT_PANEL_REQUEST_KEY] as DocumentPanelRequest | undefined
  workspace.setTabViewState(tabId, {
    ...tab.viewState,
    [DOCUMENT_PANEL_REQUEST_KEY]: { id, page, sequence: (previous?.sequence ?? 0) + 1 },
  })
  workspace.focusTab(tabId)
  return true
}

export function matchesVersionComparison(context: DocumentPanelContext): boolean {
  return context.viewer === 'pdf' && context.tabId === comparison?.revisedTab
}

export function matchesMigrationReview(context: DocumentPanelContext): boolean {
  return review?.phase === 'reading'
    && context.tabId === review.returnTabId
    && context.viewer === 'pdf'
    && context.recordTarget?.owner === LITERATURE_ATTACHMENT_OWNER
    && context.recordTarget.scope_id === review.literatureId
    && context.recordTarget.subject_id === review.destination.id
}
