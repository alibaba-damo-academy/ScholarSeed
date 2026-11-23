import type { MainView } from '../../../../navigation'
import type { BuiltinProjectRole } from '../../api'

export function pageProjectRole(
  view: MainView,
  selectedProjectId: string | null
): BuiltinProjectRole | undefined {
  if (selectedProjectId) return undefined
  if (view === 'discovery') return 'paper-discovery'
  if (view === 'literature') return 'literature-overview'
  return undefined
}

export function resolveDocumentWorkspaceProject(
  selectedProjectId: string | null | undefined,
  assistantProjectId: string | null | undefined,
  explicitProjectId?: string | null
): string | null {
  if (explicitProjectId !== undefined) return explicitProjectId
  return selectedProjectId ?? assistantProjectId ?? null
}
