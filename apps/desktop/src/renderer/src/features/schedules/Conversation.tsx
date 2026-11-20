import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Pencil, Timer } from 'lucide-react'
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
  IconButton,
  EllipsisText,
  Switch,
  Tooltip,
} from '../../components/ui'
import { OVERVIEW_CARD_CLASS, OverviewSection } from '../../components/business/SessionArtifacts'
import { activeThread, useApp } from '../../store'
import { deleteSchedule, loadScheduleConversation, loadScheduleGroups, saveSchedule } from './api'
import { useScheduleCreation, useScheduleExecution } from './Creation'
import { ScheduleMenu } from './Menu'
import { Editor } from './Editor'
import { scheduleCadence } from './labels'
import { Batches } from './Batches'
import {
  REFRESH_INTERVAL,
  SCHEDULE_CHANGED,
  type ScheduleConversation,
  type ScheduledTask,
} from './model'

const SECONDARY =
  'text-[length:var(--vds-font-body-lv1)] font-[var(--vds-fw-regular)] text-[var(--vds-text-secondary)]'
const METADATA =
  'text-[length:var(--vds-font-caption)] font-[var(--vds-fw-regular)] text-[var(--vds-text-tertiary)]'

type ConversationSnapshot = {
  result: { sessionId: string; id: string; value: ScheduleConversation } | null
  failed: boolean
}

// Only mounted consumers retain a snapshot; late overview mounts join their active observation.
const conversations = new Map<string, ReturnType<typeof observeConversation>>()
function observeConversation(projectId: string | undefined, sessionId: string | null) {
  let snapshot: ConversationSnapshot = { result: null, failed: false }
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
      publish({ result: group && value ? { sessionId, id: group.id, value } : null, failed: false })
    } catch {
      if (current === sequence && listeners.size) publish({ ...snapshot, failed: true })
    }
  }
  let timer: number | undefined
  const changed = (): void => {
    void refresh()
  }
  return {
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
  const project = state.projects.find((item) => item.path === projectPath)
  const projectId = project?.id
  const key = JSON.stringify([projectId, sessionId, state.serviceInstanceId])
  const observation = useMemo(() => {
    let value = conversations.get(key)
    if (!value) {
      value = observeConversation(projectId, sessionId)
      conversations.set(key, value)
    }
    return value
  }, [key, projectId, sessionId])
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
  requestOverviewOpen?: (sessionId: string) => void
}): React.JSX.Element {
  const { result, sessionId } = useConversation()
  const resolved = Boolean(result)
  useEffect(() => {
    if (resolved && sessionId) requestOverviewOpen?.(sessionId)
  }, [resolved, sessionId, requestOverviewOpen])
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
  actions,
}: {
  children?: React.ReactNode
  actions?: React.ReactNode
}): React.JSX.Element {
  const { result, project, acceptTask } = useConversation()
  const { t } = useTranslation('schedules')
  const [editing, setEditing] = useState(false)
  const task = result?.value.task
  if (!task || !project)
    return (
      <>
        {children}
        {actions}
      </>
    )
  return (
    <div className="group/schedule-title flex min-w-0 items-center gap-[var(--vds-ai-session-gap)]">
      <Button
        variant="ghost"
        className="!min-w-0 !px-[var(--vds-space-2)] !font-[var(--vds-fw-medium)] [-webkit-app-region:no-drag]"
        aria-label={t('editTaskTitle', { name: task.name })}
        onClick={() => setEditing(true)}
      >
        <Timer
          aria-hidden="true"
          data-testid="schedule-conversation-title-icon"
          strokeWidth={1.5}
          className="size-[var(--vds-icon-7)] shrink-0 text-[var(--vds-text-tertiary)]"
        />
        <span className="truncate">{task.name}</span>
      </Button>
      <div className="flex shrink-0 items-center gap-[var(--vds-ai-session-gap)] opacity-0 pointer-events-none group-hover/schedule-title:opacity-[var(--vds-opacity-full)] group-hover/schedule-title:pointer-events-auto group-focus-within/schedule-title:opacity-[var(--vds-opacity-full)] group-focus-within/schedule-title:pointer-events-auto">
        {actions}
        <IconButton
          variant="ghostIcon"
          size="md"
          label={t('editTaskTitle', { name: task.name })}
          data-testid="schedule-title-edit-icon"
          icon={<Pencil aria-hidden="true" />}
          onClick={() => setEditing(true)}
        />
      </div>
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
    </div>
  )
}

export function ScheduleOverview(): React.JSX.Element | null {
  const { result, sessionId, project, failed, refresh, acceptTask } = useConversation()
  const { t, i18n } = useTranslation('schedules')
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
    <div data-testid="schedule-overview" className={OVERVIEW_CARD_CLASS}>
      <OverviewSection
        title={
          <span className="inline-flex items-center gap-[var(--vds-space-2)]">
            <Timer aria-hidden className="size-[var(--vds-icon-7)] shrink-0" />
            {t('title')}
          </span>
        }
        headerPadding="schedule"
      >
        <div className="grid min-w-0 gap-[var(--vds-space-1)]">
          {task ? (
            <div
              className={`group/schedule-card grid min-w-0 rounded-[var(--vds-radius-4)] px-[var(--vds-space-2)] py-[calc(var(--vds-space-1)+var(--vds-space-half))] hover:bg-[var(--vds-bg-white-hover-transparent)] focus-within:bg-[var(--vds-bg-white-hover-transparent)] ${menuOpen ? 'bg-[var(--vds-bg-white-hover-transparent)]' : ''}`}
              data-menu-open={menuOpen}
            >
              <div className="flex min-w-0 items-center gap-[var(--vds-space-2)]">
                <EllipsisText
                  tabIndex={0}
                  tooltipPortalled
                  tooltipSide="left"
                  tooltipContentClassName="[overflow-wrap:anywhere]"
                  wrapperClassName="flex-1"
                  data-testid="schedule-overview-title"
                  className="text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] font-[var(--vds-fw-regular)] text-[var(--vds-text-primary)]"
                >
                  {task.name}
                </EllipsisText>
                <ScheduleMenu
                  onOpenChange={setMenuOpen}
                  busy={busy}
                  running={running}
                  onHistory={() => showHistory(project.id, task)}
                  onRun={() => void mutate(() => runAndOpen(project.id, task))}
                  onEdit={() => setEditing(true)}
                  onDelete={() => setDeleting(true)}
                />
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
                    })
                  }
                />
              </div>
              <div
                data-testid="schedule-overview-details"
                className="grid min-w-0 grid-rows-[0fr] opacity-0 transition-[grid-template-rows,opacity] duration-[var(--vds-duration-normal)] ease-[var(--vds-ease-standard)] group-hover/schedule-card:grid-rows-[1fr] group-hover/schedule-card:opacity-[var(--vds-opacity-full)] group-focus-within/schedule-card:grid-rows-[1fr] group-focus-within/schedule-card:opacity-[var(--vds-opacity-full)] group-data-[menu-open=true]/schedule-card:grid-rows-[1fr] group-data-[menu-open=true]/schedule-card:opacity-[var(--vds-opacity-full)] motion-reduce:transition-none"
              >
                <div className="min-h-0 overflow-hidden">
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-[var(--vds-space-2)] pt-[var(--vds-space-2)]">
                    <EllipsisText
                      multiline
                      tooltipPortalled
                      tooltipSide="left"
                      tooltipContentClassName="whitespace-pre-wrap [overflow-wrap:anywhere]"
                      wrapperClassName="!w-full"
                      data-testid="schedule-overview-description"
                      tabIndex={0}
                      className={`${SECONDARY} line-clamp-2 w-full whitespace-pre-wrap [overflow-wrap:anywhere] !text-[var(--vds-text-tertiary)]`}
                    >
                      {task.prompt}
                    </EllipsisText>
                    <div
                      className={`${METADATA} flex flex-wrap items-center justify-between gap-x-[var(--vds-space-2)] gap-y-[var(--vds-space-1)]`}
                    >
                      <Tooltip
                        content={t('timezone', { zone: task.timezone })}
                        portalled
                        side="left"
                      >
                        <span
                          tabIndex={0}
                          className="flex items-center gap-[var(--vds-space-1)] rounded-[var(--vds-radius-2)] bg-[var(--vds-bg-white-hover-transparent)] px-[calc(var(--vds-icon-6)/2)] py-[var(--vds-space-half)] leading-[var(--vds-lh-caption)]"
                        >
                          <Timer strokeWidth={1.5} className="size-[var(--vds-icon-6)] shrink-0" />
                          <span className="text-[var(--vds-text-secondary)]">
                            {scheduleCadence(task, t)}
                          </span>
                        </span>
                      </Tooltip>
                      <span className={METADATA}>
                        {!task.enabled
                          ? t('paused')
                          : !task.next_at
                            ? t('ended')
                            : t('next', {
                                time: `${new Intl.DateTimeFormat('en-US', {
                                  month: 'numeric',
                                  day: 'numeric',
                                  timeZone: task.timezone,
                                })
                                  .format(task.next_at * 1000)
                                  .replace('/', '.')} ${new Intl.DateTimeFormat(i18n.language, {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  timeZone: task.timezone,
                                }).format(task.next_at * 1000)}`,
                              })}
                      </span>
                    </div>
                  </div>
                </div>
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
