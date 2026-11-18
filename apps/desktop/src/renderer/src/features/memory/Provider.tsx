import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

import { MemoryContext, type MemoryGroup, type MemoryScope } from './context'
import {
  clearMemoryLibrary,
  getMemoryLibraries,
  setMemoryPreferences,
  MEMORY_POLL_INTERVAL_MS,
} from './memories'

interface Libraries {
  enabled: Record<MemoryScope, boolean>
  groups: readonly MemoryGroup[]
}

export function MemoryProvider({
  ready,
  children,
}: {
  ready: boolean
  children: ReactNode
}): React.JSX.Element {
  const [data, setData] = useState<Libraries>({
    enabled: { global: true, project: true },
    groups: [],
  })
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [revision, setRevision] = useState(0)
  const pending = useRef(false)
  const generation = useRef(0)
  const refresh = useCallback(() => setRevision((value) => value + 1), [])

  useEffect(() => {
    if (!ready) return
    let current = true
    let timer: ReturnType<typeof setTimeout>
    const controller = new AbortController()
    const load = async (): Promise<void> => {
      const version = generation.current
      try {
        const next = await getMemoryLibraries(controller.signal)
        if (current && version === generation.current && !pending.current) {
          setData((previous) =>
            JSON.stringify(previous) === JSON.stringify(next) ? previous : next
          )
          setLoaded(true)
          setError(false)
        }
      } catch {
        if (current) setError(true)
      } finally {
        if (current) timer = setTimeout(() => void load(), MEMORY_POLL_INTERVAL_MS)
      }
    }
    void load()
    return () => {
      current = false
      controller.abort()
      clearTimeout(timer)
    }
  }, [ready, revision])

  const perform = async (operation: () => Promise<unknown>): Promise<void> => {
    if (pending.current) return
    pending.current = true
    generation.current += 1
    setBusy(true)
    try {
      await operation()
      setError(false)
    } catch (failure) {
      setError(true)
      throw failure
    } finally {
      pending.current = false
      setBusy(false)
      refresh()
    }
  }

  return (
    <MemoryContext.Provider
      value={{
        ...data,
        busy: busy || !ready || !loaded,
        error,
        refresh,
        setEnabled: (scope, enabled) =>
          perform(async () => {
            const result = await setMemoryPreferences(scope, enabled)
            setData((previous) => ({ ...previous, enabled: result.enabled }))
          }),
        clear: (id) =>
          perform(() =>
            clearMemoryLibrary(
              id === 'global' ? null : { projectId: id },
              id === 'global' ? 'global' : 'project'
            )
          ),
      }}
    >
      {children}
    </MemoryContext.Provider>
  )
}
