import { registeredProjects } from '../../project'
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Pencil } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  Alert,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  EllipsisText,
  IconButton,
  Switch,
  Tooltip,
  useToast,
} from '../../components/ui'
import { OverviewSection, OVERVIEW_CARD_CLASS } from '../../components/business/SessionArtifacts'
import { activeThread, useApp } from '../../store'
import { deleteSchedule, loadScheduleConversation, loadScheduleGroups, saveSchedule } from './api'
import { useScheduleCreation, useScheduleExecution } from './Creation'
import { ScheduleMenu } from './Menu'
import { Editor } from './Editor'
import { Batches } from './Batches'
import {
  REFRESH_INTERVAL,
  SCHEDULE_CHANGED,
  type ScheduleConversation,
  type ScheduledTask,
} from './model'

const SECONDARY =
  'text-[length:var(--vds-font-body-lv1)] font-[var(--vds-fw-regular)] text-[var(--vds-text-secondary)]'

type ConversationSnapshot = {
  result: {
    sessionId: string
    sessionIds: string[]
    id: string
    value: ScheduleConversation
  } | null
  failed: boolean
}

// Only mounted consumers retain a snapshot; late overview mounts join their active observation.
const conversations = new Map<string, ReturnType<typeof observeConversation>>()
function observeConversation(
  projectId: string | undefined,
  sessionId: string | null,
  scope: string,
  initialResult: ConversationSnapshot['result'] = null
) {
  let snapshot: ConversationSnapshot = { result: initialResult, failed: false }
  let sequence = 0
  let catalogRevision: number | undefined
  const listeners = new Set<() => void>()
  const publish = (next: ConversationSnapshot): void => {
    snapshot = next
    listeners.forEach((listener) => listener())
  }
  const refresh = async (): Promise<void> => {
    if (!projectId || !sessionId || !listeners.size) return
    const current = ++sequence
    try {
      const groups = await loadScheduleGroups(projectId)
      const group = groups.find((item) => item.sessionIds.includes(sessionId))
      const value = group ? await loadScheduleConversation(projectId, group.id) : null
      if (current !== sequence || !listeners.size) return
      publish({
        result:
          group && value ? { sessionId, sessionIds: group.sessionIds, id: group.id, value } : null,
        failed: false,
      })
    } catch {
      if (current === sequence && listeners.size) publish({ ...snapshot, failed: true })
    }
  }
  let timer: number | undefined
  const changed = (): void => {
    void refresh()
  }
  return {
    scope,
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener)
      if (listeners.size === 1) {
        void refresh()
        timer = window.setInterval(() => {
          if (!document.hidden) void refresh()
        }, REFRESH_INTERVAL)
        window.addEventListener(SCHEDULE_CHANGED, changed)
      }
      return () => {
        listeners.delete(listener)
        if (!listeners.size) {
          sequence++
          window.clearInterval(timer)
          window.removeEventListener(SCHEDULE_CHANGED, changed)
        }
      }
    },
    get observed() {
      return listeners.size > 0
    },
    refresh: changed,
    invalidate(revision: number | undefined) {
      const previous = catalogRevision
      catalogRevision = revision
      if (previous !== undefined && previous !== revision) void refresh()
    },
    acceptTask(task: ScheduledTask) {
      const current = snapshot.result
      if (
        !current ||
        current.id !== task.id ||
        (current.value.task && current.value.task.revision > task.revision)
      )
        return
      sequence++
      publish({ ...snapshot, result: { ...current, value: { ...current.value, task } } })
    },
  }
}

function useConversation() {
  const { state, act } = useApp()
  const sessionId = activeThread(state).sessionId
  const projectPath = activeThread(state).projectPath
  const project = registeredProjects(state).find((item) => item.path === projectPath)
  const projectId = project?.id
  const scope = JSON.stringify([projectId, state.serviceInstanceId])
  const key = JSON.stringify([projectId, sessionId, state.serviceInstanceId])
  const observation = useMemo(() => {
    let value = conversations.get(key)
    if (!value) {
      const previous = [...conversations.values()]
        .filter((observation) => observation.scope === scope)
        .map((observation) => observation.getSnapshot().result)
        .find((result) => sessionId && result?.sessionIds.includes(sessionId))
      value = observeConversation(
        projectId,
        sessionId,
        scope,
        previous && sessionId ? { ...previous, sessionId } : null
      )
      conversations.set(key, value)
    }
    return value
  }, [key, projectId, sessionId, scope])
  const subscribe = useMemo(
    () => (listener: () => void) => {
      conversations.set(key, observation)
      const unsubscribe = observation.subscribe(listener)
      return () => {
        unsubscribe()
        if (!observation.observed && conversations.get(key) === observation)
          conversations.delete(key)
      }
    },
    [key, observation]
  )
  const { result, failed } = useSyncExternalStore(subscribe, observation.getSnapshot)
  useEffect(
    () => observation.invalidate(state.sessionCatalogRevision),
    [observation, state.sessionCatalogRevision]
  )
  return {
    project,
    sessionId,
    act,
    failed,
    result: state.archivedSession?.session_id !== sessionId ? result : null,
    refresh: observation.refresh,
    acceptTask: observation.acceptTask,
  }
}

export function ScheduleOverviewAnchor({
  children,
  requestOverviewOpen,
}: {
  children?: React.ReactNode
  requestOverviewOpen?: (sessionId: string, sessionIds?: readonly string[]) => void
}): React.JSX.Element {
  const { result, sessionId } = useConversation()
  useEffect(() => {
    if (result && sessionId) requestOverviewOpen?.(sessionId, result.sessionIds)
  }, [result, sessionId, requestOverviewOpen])
  return <>{children}</>
}

export function ScheduleArchiveNotice({
  children,
}: {
  children?: React.ReactNode
}): React.JSX.Element {
  const { result } = useConversation()
  const { t } = useTranslation('schedules')
  return <>{result ? t('archivedExecutionNotice') : children}</>
}

export function ScheduleConversationTitle({
  children,
}: {
  children?: React.ReactNode
}): React.JSX.Element {
  const { result } = useConversation()
  return <>{result?.value.task?.name ?? children}</>
}

export function ScheduleConversationEdit(): React.JSX.Element | null {
  const { result, project, acceptTask } = useConversation()
  const { t } = useTranslation('schedules')
  const [editing, setEditing] = useState(false)
  const task = result?.value.task
  if (!task || !project) return null
  return (
    <>
      <Tooltip content={t('editTaskTitle', { name: task.name })} side="bottom">
        <IconButton
          variant="ghostIcon"
          size="md"
          label={t('editTaskTitle', { name: task.name })}
          title={undefined}
          icon={<Pencil />}
          data-testid="schedule-toolbar-edit"
          onClick={() => setEditing(true)}
        />
      </Tooltip>
      {editing && (
        <Editor
          editing
          initial={task}
          project={project}
          onClose={() => setEditing(false)}
          onSave={async (value) => {
            acceptTask(await saveSchedule(project.id, task.id, value, task.revision, task.enabled))
            window.dispatchEvent(new Event(SCHEDULE_CHANGED))
            window.dispatchEvent(new Event('scholarseed:refresh-session-list'))
          }}
        />
      )}
    </>
  )
}

export function ScheduleOverview(): React.JSX.Element | null {
  const { result, sessionId, project, failed, refresh, acceptTask } = useConversation()
  const { t } = useTranslation('schedules')
  const { toast } = useToast()
  const { showHistory } = useScheduleCreation()
  const runAndOpen = useScheduleExecution()
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const pending = useRef(false)
  const previousTask = useRef<string | null>(null)
  useEffect(() => {
    if (!result?.id || previousTask.current === result.id) return
    previousTask.current = result.id
    setEditing(false)
    setDeleting(false)
    setError(false)
  }, [result?.id])
  if (!result || !project) return null
  const { task, runs } = result.value
  const running = runs.some((run) => run.status === 'running')
  const changed = (): void => {
    window.dispatchEvent(new Event(SCHEDULE_CHANGED))
    window.dispatchEvent(new Event('scholarseed:refresh-session-list'))
  }
  const mutate = async (action: () => Promise<unknown>): Promise<boolean> => {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    setError(false)
    try {
      await action()
      changed()
      return true
    } catch {
      setError(true)
      return false
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return (
    <div
      data-testid="schedule-overview"
      className={`group/schedule-overview ${OVERVIEW_CARD_CLASS}`}
    >
      <OverviewSection title={t('title')} headerPadding="schedule">
        <div className="grid min-w-0 gap-[var(--vds-space-1)]">
          {task ? (
            <div
              className={`group/schedule-card grid min-w-0 rounded-[var(--vds-radius-4)] px-[var(--vds-space-2)] py-[calc(var(--vds-space-1)+var(--vds-space-half))] hover:bg-[var(--vds-bg-white-hover-transparent)] focus-within:bg-[var(--vds-bg-white-hover-transparent)] ${menuOpen ? 'bg-[var(--vds-bg-white-hover-transparent)]' : ''}`}
              data-menu-open={menuOpen}
            >
              <div className="flex min-h-[var(--vds-control-height-mini)] min-w-0 items-center gap-[var(--vds-space-2)]">
                <EllipsisText
                  tabIndex={0}
                  tooltipPortalled
                  tooltipSide="left"
                  tooltipContentClassName="[overflow-wrap:anywhere]"
                  wrapperClassName="flex-1"
                  data-testid="schedule-overview-title"
                  className="text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] font-[var(--vds-fw-medium)] text-[var(--vds-text-primary)]"
                >
                  {t('overviewTitle', { name: task.name })}
                </EllipsisText>
                <ScheduleMenu
                  className="pointer-events-none absolute opacity-0 group-hover/schedule-overview:relative group-hover/schedule-overview:pointer-events-auto group-hover/schedule-overview:opacity-[var(--vds-opacity-full)] group-focus-within/schedule-overview:relative group-focus-within/schedule-overview:pointer-events-auto group-focus-within/schedule-overview:opacity-[var(--vds-opacity-full)] aria-expanded:relative aria-expanded:pointer-events-auto aria-expanded:opacity-[var(--vds-opacity-full)]"
                  onOpenChange={setMenuOpen}
                  busy={busy}
                  running={running}
                  onHistory={() => showHistory(project.id, task)}
                  onRun={() => void mutate(() => runAndOpen(project.id, task))}
                  onEdit={() => setEditing(true)}
                  onDelete={() => setDeleting(true)}
                />
                <Tooltip
                  content={t(task.enabled ? 'turnOffTask' : 'turnOnTask')}
                  side="top"
                  portalled
                >
                  <Switch
                    className="[--vds-switch-width:var(--vds-space-8)] [--vds-switch-height:var(--vds-icon-9)] [--vds-switch-thumb-size:var(--vds-icon-7)]"
                    checked={task.enabled}
                    disabled={busy || (task.frequency === 'once' && !task.next_at)}
                    aria-label={t(task.enabled ? 'pauseTask' : 'enableTask', { name: task.name })}
                    onCheckedChange={(enabled) =>
                      void mutate(async () => {
                        acceptTask(
                          await saveSchedule(project.id, task.id, task, task.revision, enabled)
                        )
                        toast({
                          title: t(enabled ? 'taskEnabled' : 'taskDisabled'),
                          tone: 'success',
                        })
                      })
                    }
                  />
                </Tooltip>
              </div>
            </div>
          ) : (
            <p className={SECONDARY}>{t('taskDeleted')}</p>
          )}
          {(failed || error) && (
            <Alert
              tone="error"
              description={t(error ? 'actionFailed' : 'loadFailed')}
              action={
                <Button variant="ghost" onClick={refresh}>
                  {t('retry')}
                </Button>
              }
            />
          )}
          <Batches key={result.id} projectId={project.id} runs={runs} sessionId={sessionId} />
        </div>
      </OverviewSection>
      {editing && task && (
        <Editor
          initial={task}
          project={project}
          editing
          onClose={() => setEditing(false)}
          onSave={async (value) => {
            acceptTask(await saveSchedule(project.id, task.id, value, task.revision, task.enabled))
            changed()
          }}
        />
      )}
      <AlertDialog
        open={deleting && Boolean(task)}
        onOpenChange={(open) => {
          if (!pending.current) setDeleting(open)
        }}
      >
        <AlertDialogContent tone="danger">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('deleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('deleteDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          {error && <Alert tone="error" description={t('actionFailed')} />}
          <AlertDialogFooter>
            <AlertDialogCancel variant="ghost" disabled={busy}>
              {t('cancel')}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="danger"
              disabled={busy || running}
              onClick={async (event) => {
                event.preventDefault()
                if (task && (await mutate(() => deleteSchedule(project.id, task))))
                  setDeleting(false)
              }}
            >
              {t('delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
