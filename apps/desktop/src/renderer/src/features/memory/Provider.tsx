import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

import { useAccountAccess } from '../../components/business/access'

import { MemoryContext, type MemoryGroup, type MemoryScope } from './context'
import {
  clearMemoryLibrary,
  getMemoryLibraries,
  getSessionMemoryChanges,
  setMemoryPreferences,
  MEMORY_POLL_INTERVAL_MS,
  synchronizeMemoryChanges,
} from './memories'

import {
  configure,
  installPerception,
  memoryRequest,
  refreshEnabled,
  setPerceptionAccess,
} from './api'
import { mergeMemoryGroups, perceptionGroups, type PerceptionLibraries } from './files'
import { settleMemoryClear } from './errors'

interface Libraries {
  enabled: Record<MemoryScope, boolean>
  groups: readonly MemoryGroup[]
  perception: readonly MemoryGroup[]
  captureEnabled: boolean
}

export function MemoryProvider({
  ready,
  children,
}: {
  ready: boolean
  children: ReactNode
}): React.JSX.Element {
  const { authenticated, identity } = useAccountAccess(ready)
  const [data, setData] = useState<Libraries>({
    enabled: { global: true, project: true },
    groups: [],
    perception: [],
    captureEnabled: false,
  })
  const [captureReady, setCaptureReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [revision, setRevision] = useState(0)
  const pending = useRef(false)
  const generation = useRef(0)
  const refresh = useCallback(() => setRevision((value) => value + 1), [])

  useEffect(() => {
    generation.current += 1
    setLoaded(false)
    setCaptureReady(false)
    setPerceptionAccess(ready && authenticated)
    if (!ready || !authenticated) {
      setData({
        enabled: { global: true, project: true },
        groups: [],
        perception: [],
        captureEnabled: false,
      })
      return
    }
    installPerception()
    void refreshEnabled()
    let current = true
    let timer: ReturnType<typeof setTimeout>
    const controller = new AbortController()
    const load = async (): Promise<void> => {
      const version = generation.current
      try {
        const [conversation, perception] = await Promise.allSettled([
          getMemoryLibraries(controller.signal),
          memoryRequest<PerceptionLibraries>('groups', undefined, 'GET', controller.signal),
        ])
        if (current && version === generation.current && !pending.current) {
          setData((previous) => {
            const next = {
              ...previous,
              ...(conversation.status === 'fulfilled' ? conversation.value : {}),
              ...(perception.status === 'fulfilled'
                ? {
                    perception: perceptionGroups(perception.value),
                    captureEnabled: perception.value.captureEnabled,
                  }
                : {}),
            }
            return JSON.stringify(previous) === JSON.stringify(next) ? previous : next
          })
          setLoaded(conversation.status === 'fulfilled')
          setCaptureReady(perception.status === 'fulfilled')
        }
      } catch {
        if (current) {
          setLoaded(false)
          setCaptureReady(false)
        }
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
  }, [ready, authenticated, identity, revision])

  useEffect(() => {
    const changed = (): void => {
      if (document.visibilityState === 'visible') refresh()
    }
    window.addEventListener('focus', changed)
    return () => window.removeEventListener('focus', changed)
  }, [refresh])

  const perform = async (operation: () => Promise<unknown>): Promise<void> => {
    if (!authenticated || pending.current) return
    pending.current = true
    generation.current += 1
    setBusy(true)
    try {
      await operation()
    } finally {
      pending.current = false
      setBusy(false)
      refresh()
    }
  }

  return (
    <MemoryContext.Provider
      value={{
        authenticated,
        enabled: authenticated ? data.enabled : { global: false, project: false },
        groups: authenticated ? mergeMemoryGroups(data.groups, data.perception) : [],
        captureEnabled: authenticated && data.captureEnabled,
        setCaptureEnabled: (enabled) => perform(() => configure(enabled)),
        busy: busy || !ready,
        librariesReady: loaded && captureReady,
        captureReady,
        accountRevision: identity,
        sessionChanges: getSessionMemoryChanges,
        setEnabled: (scope, enabled) =>
          perform(async () => {
            await synchronizeMemoryChanges([
              setMemoryPreferences(scope, enabled),
              memoryRequest('modes', { scope, enabled }, 'PUT'),
            ])
            setData((previous) => ({
              ...previous,
              enabled: { ...previous.enabled, [scope]: enabled },
            }))
          }),
        clear: (id) =>
          perform(() =>
            settleMemoryClear(
              memoryRequest(`groups/${encodeURIComponent(id)}/clear`, {}),
              clearMemoryLibrary(
                id === 'global' ? null : { projectId: id },
                id === 'global' ? 'global' : 'project'
              )
            )
          ),
      }}
    >
      {children}
    </MemoryContext.Provider>
  )
}
