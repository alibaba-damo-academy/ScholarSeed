import React, { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, Filter, History, PencilLine, Plus, Search, Timer } from 'lucide-react'
import { IconFont } from '../../components/primitive/Iconfont'
import {
  Alert,
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
  Button,
  Card,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  EllipsisText,
  Input,
  Page,
  PageHeader,
  PageBody,
  Select,
  ScrollArea,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Switch,
  Tag,
  Tooltip,
  Tabs,
  TabsList,
  TabsTrigger,
  useToast,
} from '../../components/ui'
import { ScheduleMenu } from './Menu'
import { Records } from './Records'
import { selectedProject, useApp } from '../../store'
import { interruptSession, type Project } from '../../api'
import {
  deleteSchedule,
  loadSchedules,
  openScheduleConversation,
  runSchedule,
  saveSchedule,
} from './api'
import { Editor } from './Editor'
import { useScheduleCreation, useScheduleExecution } from './Creation'
import { Suggestions } from './Suggestions'
import {
  ALL_FILTER,
  RUN_STATUSES,
  filterRuns,
  historyTasks,
  newestTasks,
  taskFilterLabel,
  type StatusFilter,
} from './history'
import { scheduleCadence, scheduleLabels } from './labels'
import {
  REFRESH_INTERVAL,
  SCHEDULE_CHANGED,
  newSchedule,
  type Schedule,
  type ScheduledTask,
  type ScheduleSnapshot,
} from './model'

const GRID = 'grid grid-cols-1 gap-[var(--vds-space-4)] @[480px]:grid-cols-2 @[640px]:grid-cols-3'
const HISTORY_FILTER_TRIGGER =
  '!h-[var(--vds-control-height-md)] !px-[var(--vds-space-2)] !leading-[var(--vds-control-label-line-height)]'
// Reserve twenty full-width glyphs, an ellipsis, selection marker and menu padding.
const CARD_TITLE =
  'text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] font-[var(--vds-fw-medium)] text-[var(--vds-text-primary)]'
const CARD_DESCRIPTION =
  'text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] font-[var(--vds-fw-regular)] text-[var(--vds-text-tertiary)]'
const CARD_METADATA =
  'text-[length:var(--vds-font-caption)] leading-[var(--vds-lh-caption)] font-[var(--vds-fw-regular)] text-[var(--vds-text-tertiary)]'

export function SchedulesPage(): React.JSX.Element {
  const { state } = useApp()
  const project = selectedProject(state)
  const { t } = useTranslation('schedules')
  return project ? (
    <ProjectSchedules key={project.id} project={project} />
  ) : (
    <EmptyState title={t('selectProject')} />
  )
}

function ProjectSchedules({ project }: { project: Project }): React.JSX.Element {
  const projectId = project.id
  const projectName = project.name
  const { t, i18n } = useTranslation('schedules')
  const labels = scheduleLabels(t)
  const { act } = useApp()
  const { toast } = useToast()
  const [snapshot, setSnapshot] = useState<ScheduleSnapshot | null>(null)
  const [failed, setFailed] = useState(false)
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [tab, setTab] = useState('tasks')
  const [query, setQuery] = useState('')
  const [taskFilter, setTaskFilter] = useState(ALL_FILTER)
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(ALL_FILTER)
  const [editor, setEditor] = useState<{
    id: string
    schedule: Schedule
    task?: ScheduledTask
  } | null>(null)
  const [deleting, setDeleting] = useState<ScheduledTask | null>(null)
  const [stopping, setStopping] = useState<{ id: string; sessionId: string } | null>(null)
  const creation = useScheduleCreation()
  const runAndOpen = useScheduleExecution()
  useEffect(() => {
    if (creation.pending?.projectId !== projectId) return
    if (creation.pending.history && creation.pending.task) {
      setTaskFilter(creation.pending.task.id)
      setStatusFilter(ALL_FILTER)
      setTab('runs')
    } else {
      setEditor({
        id: creation.pending.task?.id ?? crypto.randomUUID(),
        schedule: creation.pending.schedule,
        task: creation.pending.task,
      })
    }
    creation.clear()
  }, [creation, projectId])
  const pending = useRef(false)
  const generation = useRef(0)
  const mounted = useRef(true)
  const refresh = async (): Promise<void> => {
    const current = ++generation.current
    try {
      const result = await loadSchedules(projectId)
      if (mounted.current && current === generation.current) {
        setSnapshot(result)
        setFailed(false)
      }
    } catch {
      if (mounted.current && current === generation.current) setFailed(true)
    }
  }
  useEffect(() => {
    mounted.current = true
    void refresh()
    const timer = window.setInterval(() => {
      if (!document.hidden && !pending.current) void refresh()
    }, REFRESH_INTERVAL)
    return () => {
      mounted.current = false
      generation.current++
      window.clearInterval(timer)
    }
  }, [projectId])
  const date = (timestamp: number, zone?: string): string =>
    new Intl.DateTimeFormat(i18n.language, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      ...(zone ? { timeZone: zone } : {}),
    }).format(timestamp * 1000)
  const cadence = (task: Schedule): string => scheduleCadence(task, t)
  const mutate = async (
    id: string,
    operation: () => Promise<unknown>,
    refreshAfter = true
  ): Promise<boolean> => {
    if (pending.current) return false
    pending.current = true
    setBusy(id)
    setError(false)
    generation.current++
    try {
      await operation()
      if (refreshAfter) await refresh()
      return true
    } catch {
      if (mounted.current) setError(true)
      return false
    } finally {
      pending.current = false
      if (mounted.current) setBusy(null)
    }
  }
  const create = (schedule = newSchedule()): void => {
    setEditor({ id: crypto.randomUUID(), schedule })
  }
  const edit = (task: ScheduledTask): void => {
    setEditor({ id: task.id, schedule: task, task })
  }
  const openTask = (task: ScheduledTask): void => {
    void mutate(task.id, async () => {
      const conversation = await openScheduleConversation(projectId, task.id)
      if (!conversation.session_id) {
        edit(task)
        toast({ title: t('notExecuted'), tone: 'info' })
        return
      }
      act.openWorkbenchView('resource', { preserveProject: true })
      act.openSession(conversation.session_id, undefined, 'task')
    })
  }
  const filtered = newestTasks(
    snapshot?.tasks.filter((task) =>
      `${task.name} ${task.prompt}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())
    ) ?? []
  )
  const taskOptions = historyTasks(snapshot?.tasks ?? [], snapshot?.runs ?? [])
  const runs = filterRuns(snapshot?.runs ?? [], taskFilter, statusFilter)
  const filteringRuns = taskFilter !== ALL_FILTER || statusFilter !== ALL_FILTER
  const showTaskEmptyState = tab === 'tasks' && filtered.length === 0 && Boolean(snapshot || failed)
  const openRun = (sessionId: string): void => {
    act.openWorkbenchView('resource', { preserveProject: true })
    act.openSession(sessionId, undefined, 'task')
  }
  const showHistory = (task: ScheduledTask): void => {
    setTaskFilter(task.id)
    setStatusFilter(ALL_FILTER)
    setTab('runs')
  }
  const running = (task: ScheduledTask): boolean =>
    Boolean(snapshot?.runs.some((run) => run.task_id === task.id && run.status === 'running'))
  const execute = async (task: ScheduledTask): Promise<void> => {
    if (await mutate(task.id, () => runSchedule(projectId, task))) {
      showHistory(task)
    }
  }
  return (
    <div
      className={`@container h-full min-h-0 ${tab === 'runs' ? 'overflow-hidden' : 'overflow-auto'}`}
      data-testid="schedules-page"
    >
      <Page
        className={`max-w-[var(--vds-schedule-page-width)] !gap-[var(--vds-space-8)] !p-[var(--vds-space-5)] ${tab === 'runs' ? 'h-full' : '!min-h-full'}`}
      >
        <PageHeader
          title={t('title')}
          description={t('description')}
          className="[&_h1]:[font-family:var(--vds-font-serif)] [&_h1]:text-[length:var(--vds-font-display-lv1)] [&_h1]:leading-[var(--vds-space-8)] [&_h1]:!font-[var(--vds-fw-semibold)] [&_p]:text-[length:var(--vds-font-body-lv1)] [&_p]:leading-[var(--vds-lh-body-lv1)] [&_p]:text-[var(--vds-text-tertiary)]"
          actions={
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button className="group" icon={<Plus aria-hidden="true" />}>
                  {t('create')}
                  <ChevronDown aria-hidden="true" className="group-aria-expanded:rotate-180" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                sideOffset="--vds-space-2"
                className="!w-[var(--vds-schedule-create-menu-width)] max-w-[var(--vds-popover-available-width)] !min-w-0"
              >
                <DropdownMenuItem
                  className="h-auto gap-[var(--vds-space-2)] px-[var(--vds-space-2)] py-[calc(var(--vds-space-3)/2)]"
                  onSelect={() => create()}
                >
                  <span
                    aria-hidden="true"
                    className="grid size-[var(--vds-space-8)] shrink-0 place-items-center rounded-[var(--vds-radius-4)] border border-solid border-[var(--vds-divider-default)] bg-[var(--vds-surface-raised)]"
                  >
                    <PencilLine className="size-[var(--vds-icon-8)] !text-[var(--vds-icon-outline-default)]" />
                  </span>
                  <span className="flex min-w-0 flex-col text-[length:var(--vds-font-body-lv2)] font-[var(--vds-fw-regular)] leading-[var(--vds-space-5)]">
                    <span>{t('manualCreate')}</span>
                    <span className="text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-placeholder)]">
                      {t('manualCreateDescription')}
                    </span>
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="h-auto gap-[var(--vds-space-2)] px-[var(--vds-space-2)] py-[calc(var(--vds-space-3)/2)]"
                  onSelect={() =>
                    act.startDraft({
                      projectId,
                      projectLocked: true,
                      composerText: t('chatPrompt'),
                    })
                  }
                >
                  <span
                    aria-hidden="true"
                    className="grid size-[var(--vds-space-8)] shrink-0 place-items-center rounded-[var(--vds-radius-4)] border border-solid border-[var(--vds-divider-default)] bg-[var(--vds-surface-raised)]"
                  >
                    <IconFont
                      type="icon-shushen"
                      className="text-[length:var(--vds-icon-8)] leading-none text-[var(--vds-icon-outline-default)]"
                    />
                  </span>
                  <span className="flex min-w-0 flex-col text-[length:var(--vds-font-body-lv2)] font-[var(--vds-fw-regular)] leading-[var(--vds-space-5)]">
                    <span>{t('throughChat')}</span>
                    <span className="text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-placeholder)]">
                      {t('throughChatDescription')}
                    </span>
                  </span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          }
        />
        <PageBody
          className={
            tab === 'runs'
              ? '!flex flex-1 flex-col overflow-hidden'
              : showTaskEmptyState
                ? '!flex flex-1 flex-col'
                : undefined
          }
        >
          <Suggestions
            project={project}
            excludedSessions={
              new Set(
                snapshot?.runs.flatMap((run) => (run.session_id ? [run.session_id] : [])) ?? []
              )
            }
            onChoose={create}
          />
          <div className="mt-[var(--vds-space-4)] flex shrink-0 flex-wrap items-center justify-between gap-[var(--vds-space-3)]">
            <Tabs value={tab} onValueChange={(value) => setTab(String(value))}>
              <TabsList aria-label={t('sections')}>
                <TabsTrigger value="tasks">{t('myTasks')}</TabsTrigger>
                <TabsTrigger value="runs">{t('history')}</TabsTrigger>
              </TabsList>
            </Tabs>
            {tab === 'tasks' ? (
              <div className="relative min-w-0 max-w-full">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute start-[var(--vds-space-3)] top-1/2 size-[var(--vds-icon-7)] -translate-y-1/2 text-[var(--vds-text-tertiary)]"
                />
                <Input
                  aria-label={t('search')}
                  placeholder={t('search')}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="!w-auto max-w-full !ps-[var(--vds-space-8)] !text-[length:var(--vds-font-body-lv1)]"
                />
              </div>
            ) : (
              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-[var(--vds-space-2)]">
                <Select value={taskFilter} onValueChange={setTaskFilter}>
                  <SelectTrigger
                    aria-label={t('filterTask')}
                    hideIndicator
                    variant="ghost"
                    className={`${HISTORY_FILTER_TRIGGER} max-w-[var(--vds-schedule-filter-trigger-width)]`}
                  >
                    <span className="flex min-w-0 items-center text-[var(--vds-text-tertiary)] gap-[calc(var(--vds-space-1)+var(--vds-space-half))]">
                      <Filter aria-hidden="true" className="size-[var(--vds-icon-7)] shrink-0" />
                      <SelectValue className="min-w-0 truncate" />
                    </span>
                  </SelectTrigger>
                  <SelectContent align="end" sizing="content" minWidth={0}>
                    <SelectItem value={ALL_FILTER}>{t('allTasks')}</SelectItem>
                    {taskOptions.map((task) => (
                      <SelectItem
                        key={task.id}
                        value={task.id}
                        className="min-w-0 whitespace-nowrap"
                      >
                        <Tooltip
                          content={task.name}
                          portalled
                          className="min-w-0"
                          contentClassName="!z-[var(--vds-z-modal-nested-flyout)]"
                        >
                          <span className="block truncate">{taskFilterLabel(task.name)}</span>
                        </Tooltip>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  value={statusFilter}
                  onValueChange={(value) => setStatusFilter(value as StatusFilter)}
                >
                  <SelectTrigger
                    aria-label={t('filterStatus')}
                    className={HISTORY_FILTER_TRIGGER}
                    hideIndicator
                    variant="ghost"
                  >
                    <span className="flex items-center text-[var(--vds-text-tertiary)] gap-[calc(var(--vds-space-1)+var(--vds-space-half))]">
                      <Filter aria-hidden="true" className="size-[var(--vds-icon-7)] shrink-0" />
                      <SelectValue />
                    </span>
                  </SelectTrigger>
                  <SelectContent align="end">
                    <SelectItem value={ALL_FILTER}>{t('allStatuses')}</SelectItem>
                    {RUN_STATUSES.map((status) => (
                      <SelectItem key={status} value={status}>
                        {labels.statuses[status]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          {failed && (
            <Alert
              tone="error"
              layout="stacked"
              description={t('loadFailed')}
              action={
                <Button size="sm" variant="outline" onClick={() => void refresh()}>
                  {t('retry')}
                </Button>
              }
            />
          )}
          {error && <Alert tone="error" description={t('actionFailed')} />}
          {!snapshot && !failed ? (
            <Spinner />
          ) : tab === 'tasks' ? (
            <>
              {filtered.length ? (
                <div className={GRID}>
                  {filtered.map((task) => (
                    <Card
                      key={task.id}
                      padding="none"
                      data-testid="schedule-card"
                      className="group/schedule min-w-0 cursor-pointer overflow-hidden !rounded-[var(--vds-radius-6)] !bg-transparent !shadow-none hover:!bg-[var(--vds-other-overlay-1)]"
                      onClick={(event) => {
                        if (
                          !(event.target instanceof Element) ||
                          event.target.closest('button, input, [role="switch"]')
                        )
                          return
                        openTask(task)
                      }}
                    >
                      <div className="flex h-full flex-col gap-[var(--vds-space-2)] py-[var(--vds-space-3)]">
                        <div className="flex items-center justify-between gap-[var(--vds-space-2)] px-[var(--vds-space-4)]">
                          <Button
                            aria-label={task.name}
                            variant="ghost"
                            className="!h-auto min-w-0 !justify-start !whitespace-nowrap !p-0 !text-start !bg-transparent"
                            disabled={busy !== null}
                            onClick={() => openTask(task)}
                          >
                            <strong className={`min-w-0 ${CARD_TITLE}`}>
                              <EllipsisText tooltipPortalled>{task.name}</EllipsisText>
                            </strong>
                          </Button>
                          <div className="flex shrink-0 items-center gap-[var(--vds-space-2)]">
                            <ScheduleMenu
                              busy={busy !== null}
                              running={running(task)}
                              onHistory={() => showHistory(task)}
                              onRun={() => void mutate(task.id, () => runAndOpen(projectId, task))}
                              onEdit={() => edit(task)}
                              onDelete={() => setDeleting(task)}
                            />
                            <Tooltip
                              content={t(task.enabled ? 'turnOffTask' : 'turnOnTask')}
                              side="top"
                            >
                              <Switch
                                aria-label={t(task.enabled ? 'pauseTask' : 'enableTask', {
                                  name: task.name,
                                })}
                                checked={task.enabled}
                                disabled={
                                  busy !== null || (task.frequency === 'once' && task.next_at === 0)
                                }
                                onCheckedChange={(enabled) =>
                                  void mutate(
                                    task.id,
                                    async () => {
                                      const saved = await saveSchedule(
                                        projectId,
                                        task.id,
                                        task,
                                        task.revision,
                                        enabled
                                      )
                                      if (mounted.current)
                                        setSnapshot((current) =>
                                          current
                                            ? {
                                                ...current,
                                                tasks: current.tasks.map((entry) =>
                                                  entry.id === saved.id &&
                                                  entry.revision <= saved.revision
                                                    ? saved
                                                    : entry
                                                ),
                                              }
                                            : current
                                        )
                                      window.dispatchEvent(new Event(SCHEDULE_CHANGED))
                                    },
                                    false
                                  )
                                }
                              />
                            </Tooltip>
                          </div>
                        </div>
                        <EllipsisText
                          multiline
                          tooltipPortalled
                          wrapperClassName="!w-full px-[var(--vds-space-4)]"
                          className={`line-clamp-2 min-h-[calc(2*var(--vds-lh-body-lv1))] break-words ${CARD_DESCRIPTION}`}
                        >
                          {task.prompt}
                        </EllipsisText>
                        <div className="mx-[var(--vds-space-4)] mt-auto flex items-center justify-between gap-[var(--vds-space-2)] border-t border-[var(--vds-divider-default)] pt-[var(--vds-space-2)]">
                          <Tag
                            size="small"
                            tone="neutral"
                            className="min-w-0 !max-w-1/2 shrink-0 !border-transparent !bg-[var(--vds-bg-gray-default-transparent)]"
                          >
                            <span className="flex min-w-0 items-center gap-[var(--vds-space-1)]">
                              <Timer
                                strokeWidth={1.5}
                                aria-hidden="true"
                                className="size-[length:var(--vds-font-caption)] shrink-0"
                              />
                              <EllipsisText tooltipPortalled>{cadence(task)}</EllipsisText>
                            </span>
                          </Tag>
                          <EllipsisText tooltipPortalled className={`text-right ${CARD_METADATA}`}>
                            {task.enabled
                              ? t('next', { time: date(task.next_at, task.timezone) })
                              : t(
                                  task.frequency === 'once' && task.next_at === 0
                                    ? 'ended'
                                    : 'paused'
                                )}
                          </EllipsisText>
                        </div>
                      </div>
                    </Card>
                  ))}
                </div>
              ) : (
                <EmptyState
                  className="flex-1"
                  variant="compact"
                  iconTone="subtle"
                  icon={<Timer strokeWidth={1.5} />}
                  title={t(query ? 'noMatches' : 'empty')}
                  description={
                    <span className="text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] text-[var(--vds-text-placeholder)]">
                      {t(query ? 'changeSearch' : 'emptyDescription')}
                    </span>
                  }
                />
              )}
            </>
          ) : (
            <Card
              padding="none"
              className="min-h-0 flex-1 overflow-hidden !rounded-[var(--vds-radius-6)] !bg-transparent !shadow-none"
            >
              <ScrollArea
                overlay
                className="h-full"
                viewportClassName="h-full overscroll-contain"
                viewportProps={{ role: 'region', 'aria-label': t('history'), tabIndex: 0 }}
              >
                {runs.length ? (
                  <Records
                    runs={runs}
                    tasks={snapshot?.tasks ?? []}
                    busy={busy !== null}
                    isTaskRunning={running}
                    onOpen={openRun}
                    onRetry={(task) => void execute(task)}
                    onStop={(run) => {
                      if (!run.session_id) return
                      setError(false)
                      setStopping({ id: run.id, sessionId: run.session_id })
                    }}
                  />
                ) : (
                  <EmptyState
                    className="min-h-full !content-center"
                    icon={<History />}
                    title={t(filteringRuns ? 'noMatchingRuns' : 'noRuns')}
                    description={filteringRuns ? t('changeFilters') : undefined}
                  />
                )}
              </ScrollArea>
            </Card>
          )}
        </PageBody>
      </Page>
      {editor && (
        <Editor
          initial={editor.schedule}
          project={project}
          editing={Boolean(editor.task)}
          onClose={() => setEditor(null)}
          onSave={async (value) => {
            await saveSchedule(
              projectId,
              editor.id,
              value,
              editor.task?.revision,
              editor.task?.enabled ?? true
            )
            await refresh()
          }}
        />
      )}
      <AlertDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open && !pending.current) setDeleting(null)
        }}
      >
        <AlertDialogContent tone="danger">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('deleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('deleteDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          {error && <Alert tone="error" description={t('actionFailed')} />}
          <AlertDialogFooter>
            <AlertDialogCancel variant="ghost" disabled={busy !== null}>
              {t('cancel')}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="danger"
              disabled={busy !== null}
              onClick={async (event) => {
                event.preventDefault()
                if (
                  deleting &&
                  (await mutate(deleting.id, () => deleteSchedule(projectId, deleting)))
                )
                  setDeleting(null)
              }}
            >
              {t('delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={Boolean(stopping)}
        onOpenChange={(open) => {
          if (!open && !pending.current) setStopping(null)
        }}
      >
        <AlertDialogContent tone="danger">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('stopRunTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('stopRunDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          {error && <Alert tone="error" description={t('actionFailed')} />}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy !== null}>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              variant="danger"
              disabled={busy !== null}
              onClick={async (event) => {
                event.preventDefault()
                if (!stopping) return
                const stopped = await mutate(stopping.id, async () => {
                  const result = await interruptSession(stopping.sessionId)
                  if (!result.ok) throw new Error(result.error)
                })
                if (stopped) setStopping(null)
              }}
            >
              {t('stopRun')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
