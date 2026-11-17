import React, { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlarmClock,
  ChevronDown,
  Ellipsis,
  Filter,
  History,
  LoaderCircle,
  CirclePause,
  MessageCircle,
  Pencil,
  Play,
  Plus,
  Search,
  Timer,
  Trash2,
} from 'lucide-react'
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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyState,
  EllipsisText,
  Input,
  IconButton,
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
} from '../../components/ui'
import { IconFont } from '../../components/primitive/Iconfont'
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
  SECONDS_PER_MINUTE,
  filterRuns,
  historyTasks,
  newestTasks,
  runActions,
  runSeconds,
  runStatus,
  type StatusFilter,
} from './history'
import { scheduleCadence, scheduleLabels } from './labels'
import {
  REFRESH_INTERVAL,
  newSchedule,
  type Schedule,
  type ScheduledRun,
  type ScheduledTask,
  type ScheduleSnapshot,
} from './model'

const GRID = 'grid grid-cols-1 gap-[var(--vds-space-4)] @[480px]:grid-cols-2 @[640px]:grid-cols-3'
const HISTORY_FILTER_TRIGGER =
  '!h-[var(--vds-control-height-md)] !px-[var(--vds-space-2)] !leading-[var(--vds-control-label-line-height)]'
const TASK_FILTER_MENU_WIDTH = 180
const TASK_FILTER_TRIGGER_MAX_WIDTH = 160
const CARD_TITLE =
  'text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] font-[var(--vds-fw-medium)] text-[var(--vds-text-primary)]'
const CARD_DESCRIPTION =
  'text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] font-[var(--vds-fw-regular)] text-[var(--vds-text-tertiary)]'
const CARD_METADATA =
  'text-[length:var(--vds-font-caption)] leading-[var(--vds-lh-caption)] font-[var(--vds-fw-regular)] text-[var(--vds-text-tertiary)]'
const METADATA_ICON = 'size-[var(--vds-icon-8)] shrink-0'
const STATUS_COLOR = {
  running: 'text-[var(--vds-text-tertiary)]',
  failed: 'text-[var(--vds-error-text-primary)]',
  interrupted: 'text-[var(--vds-warning-text-primary)]',
}
const STATUS_ICON = {
  failed: 'a-line-status-error',
  interrupted: 'a-line-status-warning',
}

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
  const creation = useScheduleCreation()
  const runAndOpen = useScheduleExecution()
  useEffect(() => {
    if (creation.pending?.projectId !== projectId) return
    setEditor({
      id: creation.pending.task?.id ?? crypto.randomUUID(),
      schedule: creation.pending.schedule,
      task: creation.pending.task,
    })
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
  const mutate = async (id: string, operation: () => Promise<unknown>): Promise<boolean> => {
    if (pending.current) return false
    pending.current = true
    setBusy(id)
    setError(false)
    generation.current++
    try {
      await operation()
      await refresh()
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
  const runTime = (timestamp: number): string =>
    new Intl.DateTimeFormat(i18n.language, {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(timestamp * 1000)
  const completedRunTime = (run: ScheduledRun): string =>
    new Intl.DateTimeFormat(i18n.language, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format((run.finished_at ?? run.started_at) * 1000)
  const completedRunDuration = (run: ScheduledRun): string | null => {
    const seconds = runSeconds(run, 0)
    if (seconds === null) return null
    const duration =
      seconds < SECONDS_PER_MINUTE
        ? t('durationSeconds', { seconds })
        : t('durationMinutes', {
            minutes: Math.floor(seconds / SECONDS_PER_MINUTE),
            seconds: seconds % SECONDS_PER_MINUTE,
          })
    return t('completedRunDuration', { duration })
  }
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
        className={`max-w-[1040px] !gap-[var(--vds-space-8)] !p-[var(--vds-space-5)] ${tab === 'runs' ? 'h-full' : '!min-h-full'}`}
      >
        <PageHeader
          title={t('title')}
          description={t('description')}
          className="[&_h1]:[font-family:var(--vds-font-serif)] [&_h1]:text-[length:var(--vds-font-display-lv1)] [&_h1]:leading-[var(--vds-space-8)] [&_h1]:!font-[var(--vds-fw-semibold)] [&_p]:text-[length:var(--vds-font-body-lv1)] [&_p]:leading-[var(--vds-lh-body-lv1)] [&_p]:text-[var(--vds-text-tertiary)]"
          actions={
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button icon={<Plus aria-hidden="true" />}>
                  {t('create')}
                  <ChevronDown aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem className="h-auto" onSelect={() => create()}>
                  <Plus aria-hidden="true" />
                  <span className="flex flex-col">
                    <span>{t('manualCreate')}</span>
                    <span className="text-[length:var(--vds-font-caption)] text-[var(--vds-text-tertiary)]">
                      {t('manualCreateDescription')}
                    </span>
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="h-auto"
                  onSelect={() =>
                    act.startDraft({
                      projectId,
                      projectLocked: true,
                      composerText: t('chatPrompt'),
                    })
                  }
                >
                  <MessageCircle aria-hidden="true" />
                  <span className="flex flex-col">
                    <span>{t('throughChat')}</span>
                    <span className="text-[length:var(--vds-font-caption)] text-[var(--vds-text-tertiary)]">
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
                    className={HISTORY_FILTER_TRIGGER}
                    style={{ maxWidth: TASK_FILTER_TRIGGER_MAX_WIDTH }}
                  >
                    <span className="flex min-w-0 items-center text-[var(--vds-text-tertiary)] gap-[calc(var(--vds-space-1)+var(--vds-space-half))]">
                      <Filter aria-hidden="true" className="size-[var(--vds-icon-7)] shrink-0" />
                      <SelectValue className="min-w-0 truncate" />
                    </span>
                  </SelectTrigger>
                  <SelectContent
                    align="end"
                    minWidth={TASK_FILTER_MENU_WIDTH}
                    maxWidth={TASK_FILTER_MENU_WIDTH}
                  >
                    <SelectItem value={ALL_FILTER}>{t('allTasks')}</SelectItem>
                    {taskOptions.map((task) => (
                      <SelectItem
                        key={task.id}
                        value={task.id}
                        className="min-w-0 whitespace-nowrap"
                      >
                        <EllipsisText
                          tooltipPortalled
                          tooltipContentClassName="!z-[var(--vds-z-modal-nested-flyout)]"
                        >
                          {task.name}
                        </EllipsisText>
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
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <IconButton
                                  variant="ghostIcon"
                                  size="mini"
                                  label={t('actions')}
                                  icon={<Ellipsis />}
                                  disabled={busy !== null}
                                />
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                <DropdownMenuItem onSelect={() => showHistory(task)}>
                                  <History aria-hidden="true" className={METADATA_ICON} />
                                  {t('viewHistory')}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  disabled={busy !== null || running(task)}
                                  onSelect={() =>
                                    void mutate(task.id, () => runAndOpen(projectId, task))
                                  }
                                >
                                  <Play aria-hidden="true" className={METADATA_ICON} />
                                  {t('runNow')}
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  disabled={busy !== null}
                                  onSelect={() => edit(task)}
                                >
                                  <Pencil aria-hidden="true" className={METADATA_ICON} />
                                  {t('edit')}
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  destructive
                                  disabled={busy !== null || running(task)}
                                  onSelect={() => setDeleting(task)}
                                >
                                  <Trash2 aria-hidden="true" className={METADATA_ICON} />
                                  {t('delete')}
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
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
                                  void mutate(task.id, () =>
                                    saveSchedule(projectId, task.id, task, task.revision, enabled)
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
                  className="flex-1 !content-center"
                  icon={<AlarmClock />}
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
                  <ul>
                    {runs.map((run) => {
                      const task = snapshot?.tasks.find((task) => task.id === run.task_id)
                      const actions = runActions(run, Boolean(task))
                      const status = runStatus(run)
                      return (
                        <li
                          key={run.id}
                          data-testid="schedule-run-row"
                          tabIndex={run.session_id ? 0 : undefined}
                          className={`flex min-h-[calc(var(--vds-space-6)+var(--vds-space-7))] items-center gap-[var(--vds-space-2)] rounded-[var(--vds-radius-3)] px-[var(--vds-space-3)] py-[var(--vds-space-2)] ${run.session_id ? 'cursor-pointer hover:bg-[var(--vds-other-overlay-1)] focus-visible:bg-[var(--vds-other-overlay-1)]' : ''}`}
                          onClick={() => {
                            if (run.session_id) openRun(run.session_id)
                          }}
                          onKeyDown={(event) => {
                            if (
                              event.target === event.currentTarget &&
                              run.session_id &&
                              (event.key === 'Enter' || event.key === ' ')
                            ) {
                              event.preventDefault()
                              openRun(run.session_id)
                            }
                          }}
                        >
                          <span
                            aria-hidden="true"
                            className={`flex items-center justify-center ${METADATA_ICON}`}
                          >
                            {status === 'completed' ? (
                              <span className="size-[calc(var(--vds-space-1)+var(--vds-space-half))] rounded-full bg-[var(--vds-success-bg-default)]" />
                            ) : status === 'running' ? (
                              <LoaderCircle
                                className={`size-full animate-spin ${STATUS_COLOR.running}`}
                              />
                            ) : (
                              <IconFont
                                type={STATUS_ICON[status]}
                                className={`!text-[length:var(--vds-icon-8)] ${STATUS_COLOR[status]}`}
                              />
                            )}
                          </span>
                          <div className="min-w-0 flex-1">
                            <span className="sr-only">{labels.statuses[status]}</span>
                            <strong className={`block break-words ${CARD_TITLE}`}>
                              {runTime(run.started_at)} {run.name}
                            </strong>
                          </div>
                          {status === 'completed' && (
                            <span className="min-w-0 shrink-0 text-right text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-tertiary)] tabular-nums">
                              {completedRunTime(run)} {completedRunDuration(run)}
                            </span>
                          )}
                          {actions.map((action) => (
                            <Button
                              key={action}
                              variant={action === 'stopRun' ? 'danger' : 'tertiary'}
                              size="sm"
                              icon={
                                action === 'retryRun' ? (
                                  <IconFont type="line-operation-refresh" aria-hidden="true" />
                                ) : (
                                  <CirclePause aria-hidden="true" />
                                )
                              }
                              disabled={
                                busy !== null ||
                                (action === 'retryRun' && Boolean(task && running(task)))
                              }
                              onClick={(event) => {
                                event.stopPropagation()
                                if (action === 'retryRun') {
                                  if (task) void execute(task)
                                } else if (action === 'stopRun') {
                                  void mutate(run.id, async () => {
                                    const result = await interruptSession(run.session_id!)
                                    if (!result.ok) throw new Error(result.error)
                                  })
                                }
                              }}
                            >
                              {t(action)}
                            </Button>
                          ))}
                        </li>
                      )
                    })}
                  </ul>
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
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('deleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('deleteDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          {error && <Alert tone="error" description={t('actionFailed')} />}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy !== null}>{t('cancel')}</AlertDialogCancel>
            <AlertDialogAction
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
    </div>
  )
}
