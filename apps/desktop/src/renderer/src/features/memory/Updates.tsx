import React from 'react'
import { FileText, UserRound, Handshake, ClipboardPen, Focus, CalendarClock } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Alert, Button } from '../../components/ui'
import {
  OverviewGroup,
  OverviewSection,
  OVERVIEW_ROW_CLASS,
  OVERVIEW_CARD_CLASS,
} from '../../components/business/SessionArtifacts'
import { MEMORY_DIMENSIONS, useMemory, type MemoryGroup } from './context'
import { memoryFiles } from './files'
import { MemoryPreview } from './Preview'
import { MEMORY_POLL_INTERVAL_MS } from './memories'

const DIMENSION_ICONS = {
  background: UserRound,
  collaboration: Handshake,
  expression: ClipboardPen,
  focus: Focus,
  progress: CalendarClock,
}

function SessionMemory({ sessionId }: { sessionId?: string | null }): React.JSX.Element | null {
  const memory = useMemory()
  const { t } = useTranslation('memory')
  const [selectedPath, setSelectedPath] = React.useState<string | null>(null)
  const [groups, setGroups] = React.useState<MemoryGroup[]>([])
  const [error, setError] = React.useState(false)
  const [retry, setRetry] = React.useState(0)
  const load = memory?.sessionChanges
  const authenticated = memory?.authenticated !== false
  const accountRevision = memory?.accountRevision
  React.useEffect(() => {
    setGroups([])
    setError(false)
    if (!load || !sessionId || !authenticated) return
    let current = true
    let timer: ReturnType<typeof setTimeout>
    const controller = new AbortController()
    const refresh = async (): Promise<void> => {
      try {
        const next = await load(sessionId, controller.signal)
        if (current) {
          setGroups(next)
          setError(false)
        }
      } catch {
        if (current) setError(true)
      } finally {
        if (current) timer = setTimeout(() => void refresh(), MEMORY_POLL_INTERVAL_MS)
      }
    }
    void refresh()
    return () => {
      current = false
      controller.abort()
      clearTimeout(timer)
    }
  }, [load, sessionId, authenticated, accountRevision, retry])
  if (!memory || !sessionId || !authenticated) return null
  const files = (load ? groups : memory.groups).flatMap((group) => memoryFiles(group, sessionId))
  const selectedFile = files.find((file) => file.path === selectedPath) ?? null
  if (!files.length && !error) return null
  return (
    <>
      <section className={OVERVIEW_CARD_CLASS} data-testid="task-overview-memory">
        <OverviewSection title={t('title')} testId="session-memory">
          {error && (
            <Alert
              tone="warning"
              title={t('changesFailed')}
              layout="stacked"
              action={
                <Button variant="ghost" size="sm" onClick={() => setRetry((value) => value + 1)}>
                  {t('retry')}
                </Button>
              }
            />
          )}
          <div className="grid gap-[var(--vds-space-2)]">
            {MEMORY_DIMENSIONS.map((dimension) => {
              const updatedFiles = files.filter((file) => file.dimension === dimension)
              if (!updatedFiles.length) return null
              const Icon = DIMENSION_ICONS[dimension]
              return (
                <OverviewGroup
                  key={dimension}
                  title={t(dimension)}
                  icon={<Icon aria-hidden />}
                  testId={`memory-dimension-${dimension}`}
                  items={updatedFiles.map((file) => (
                    <Button
                      key={file.path}
                      unstyled
                      className={OVERVIEW_ROW_CLASS}
                      onClick={() => setSelectedPath(file.path)}
                      title={file.name}
                      data-testid={`memory-session-file-${dimension}`}
                    >
                      <FileText aria-hidden />
                      <span className="min-w-0 truncate">{file.name}</span>
                    </Button>
                  ))}
                />
              )
            })}
          </div>
        </OverviewSection>
      </section>
      <MemoryPreview file={selectedFile} changes onClose={() => setSelectedPath(null)} />
    </>
  )
}
export function MemoryUpdates({ sessionId }: { sessionId?: string | null }): React.JSX.Element {
  return <SessionMemory key={sessionId ?? 'empty'} sessionId={sessionId} />
}
