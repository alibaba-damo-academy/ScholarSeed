import type { DocumentPanelContext } from '../../contracts/features'
import { perception } from '../../contracts/perception'
import { recordTargetFor } from './api.ts'
import type { DocumentSession, DocumentTab } from './workspace.ts'

export function documentPanelContext(
  session: DocumentSession,
  tab: DocumentTab,
  projectId?: string | null
): DocumentPanelContext {
  const object = perception.current?.object({
    ...session.source,
    ...(projectId === undefined ? {} : { project_id: projectId ?? '' }),
  })
  return {
    ...(object ? { memoryObject: object } : {}),
    path: session.source.path,
    viewer: session.viewer,
    sourceKind: session.source.kind,
    recordTarget: recordTargetFor(session.source),
    documentSessionId: session.id,
    tabId: tab.id,
  }
}
