import { MEMORY_REVIEW_ENTRIES } from '../../renderer/src/features/memory/scenarios/memories'
import { SAMPLE_ENTRIES } from '../../renderer/src/features/memory/scenarios/entries'
import React, { useState } from 'react'
import { useApp } from '../../renderer/src/store'
import {
  MemoryContext,
  MEMORY_DIMENSION_SCOPE,
  type MemoryScope,
} from '../../renderer/src/features/memory/context'
import { PREVIEW_PROJECT_ID } from '../constants'

const MEMORY_SAMPLE_GLOBAL = 'global'

const GLOBAL_ENTRIES = SAMPLE_ENTRIES.filter(
  (entry) => MEMORY_DIMENSION_SCOPE[entry.dimension] === 'global'
)
const PROJECT_ENTRIES = SAMPLE_ENTRIES.filter(
  (entry) => MEMORY_DIMENSION_SCOPE[entry.dimension] === 'project'
)

export function PreviewMemoryProvider({
  children,
  empty = false,
  review = false,
}: {
  children: React.ReactNode
  empty?: boolean
  review?: boolean
}): React.JSX.Element {
  const { state } = useApp()
  const [enabled, setEnabled] = useState<Record<MemoryScope, boolean>>({
    global: true,
    project: true,
  })
  const [cleared, setCleared] = useState<readonly string[]>([])
  const groups = [
    {
      id: MEMORY_SAMPLE_GLOBAL,
      scope: 'global' as const,
      name: '',
      path: '~/.scholarseed/memory/',
      entries: empty || cleared.includes(MEMORY_SAMPLE_GLOBAL) ? [] : GLOBAL_ENTRIES,
    },
    ...state.projects.map((project) => ({
      id: project.id,
      scope: 'project' as const,
      name: project.name,
      path: `${project.path}/.scholarseed/service/memory/`,
      entries:
        !empty && project.id === PREVIEW_PROJECT_ID && !cleared.includes(project.id)
          ? [...PROJECT_ENTRIES, ...(review ? MEMORY_REVIEW_ENTRIES : [])]
          : [],
    })),
  ]
  return (
    <MemoryContext.Provider
      value={{
        authenticated: true,
        captureReady: true,
        librariesReady: true,
        enabled,
        groups,
        setEnabled: (scope, value) => setEnabled((current) => ({ ...current, [scope]: value })),
        clear: (id) => setCleared((current) => (current.includes(id) ? current : [...current, id])),
      }}
    >
      {children}
    </MemoryContext.Provider>
  )
}
