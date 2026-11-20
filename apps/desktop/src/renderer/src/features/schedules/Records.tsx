import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CirclePause, LoaderCircle } from 'lucide-react'
import {
  Button,
  EllipsisText,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui'
import { IconFont } from '../../components/primitive/Iconfont'
import { runActions, runDate, runSeconds, runStatus, SECONDS_PER_MINUTE } from './history'
import { scheduleLabels } from './labels'
import type { ScheduledRun, ScheduledTask } from './model'

const CLOCK_INTERVAL = 1000
const FAILURE_REASONS = {
  schedule_missed: 'failureReasons.missed',
  schedule_missed_offline: 'failureReasons.offline',
  schedule_interrupted: 'failureReasons.interrupted',
  schedule_execution_failed: 'failureReasons.execution',
  schedule_session_unavailable: 'failureReasons.session',
  schedule_model_unavailable: 'failureReasons.model',
  schedule_turn_unavailable: 'failureReasons.turn',
  schedule_reference_unavailable: 'failureReasons.reference',
} as const
const STATUS_COLOR = {
  failed: 'text-[var(--vds-error-text-primary)]',
  interrupted: 'text-[var(--vds-warning-text-primary)]',
}
const STATUS_ICON = {
  failed: 'a-line-status-error',
  interrupted: 'a-line-status-warning',
}

export function Records({
  runs,
  tasks,
  busy,
  isTaskRunning,
  onOpen,
  onRetry,
  onStop,
}: {
  runs: ScheduledRun[]
  tasks: ScheduledTask[]
  busy: boolean
  isTaskRunning: (task: ScheduledTask) => boolean
  onOpen: (session: string) => void
  onRetry: (task: ScheduledTask) => void
  onStop: (run: ScheduledRun) => void
}): React.JSX.Element {
  const { t, i18n } = useTranslation('schedules')
  const labels = scheduleLabels(t)
  const [now, setNow] = useState(() => Date.now() / CLOCK_INTERVAL)
  const running = runs.some((run) => run.status === 'running')
  useEffect(() => {
    if (!running) return
    setNow(Date.now() / CLOCK_INTERVAL)
    const timer = window.setInterval(() => setNow(Date.now() / CLOCK_INTERVAL), CLOCK_INTERVAL)
    return () => window.clearInterval(timer)
  }, [running])
  return (
    <Table aria-label={t('history')} className="table-fixed">
      <TableHeader>
        <TableRow>
          <TableHead>{t('name')}</TableHead>
          <TableHead>{t('statusColumn')}</TableHead>
          <TableHead>{t('runTime')}</TableHead>
          <TableHead>{t('duration')}</TableHead>
          <TableHead>{t('actions')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {runs.map((run) => {
          const task = tasks.find((item) => item.id === run.task_id)
          const status = runStatus(run)
          const actions = runActions(run, Boolean(task))
          const seconds = runSeconds(run, now)
          const duration =
            seconds === null
              ? '—'
              : seconds < SECONDS_PER_MINUTE
                ? t('durationSeconds', { seconds })
                : t('durationMinutes', {
                    minutes: Math.floor(seconds / SECONDS_PER_MINUTE),
                    seconds: seconds % SECONDS_PER_MINUTE,
                  })
          const reason = run.error
            ? t(
                FAILURE_REASONS[run.error as keyof typeof FAILURE_REASONS] ??
                  'failureReasons.unknown',
                { reason: run.error }
              )
            : status === 'failed'
              ? t('failureReasons.unavailable')
              : null
          return (
            <TableRow
              key={run.id}
              data-testid="schedule-run-row"
              tabIndex={run.session_id ? 0 : undefined}
              className={run.session_id ? 'cursor-pointer' : undefined}
              onClick={() => {
                if (run.session_id) onOpen(run.session_id)
              }}
              onKeyDown={(event) => {
                if (
                  event.target === event.currentTarget &&
                  run.session_id &&
                  (event.key === 'Enter' || event.key === ' ')
                ) {
                  event.preventDefault()
                  onOpen(run.session_id)
                }
              }}
            >
              <TableCell>
                <EllipsisText
                  tooltipPortalled
                  wrapperClassName="block min-w-0"
                  className="block truncate"
                >
                  {run.name}
                </EllipsisText>
              </TableCell>
              <TableCell>
                <span className="flex items-center gap-[var(--vds-space-2)]">
                  {status === 'running' ? (
                    <LoaderCircle aria-hidden className="size-[var(--vds-icon-8)] animate-spin" />
                  ) : status === 'failed' || status === 'interrupted' ? (
                    <IconFont type={STATUS_ICON[status]} className={STATUS_COLOR[status]} />
                  ) : null}
                  {labels.statuses[status]}
                </span>
                {reason && (
                  <p className="mt-[var(--vds-space-1)] whitespace-normal break-words text-[length:var(--vds-font-body-lv1)] text-[var(--vds-text-secondary)]">
                    {reason}
                  </p>
                )}
              </TableCell>
              <TableCell className="whitespace-nowrap tabular-nums">
                {runDate(run.started_at, i18n.language)}
              </TableCell>
              <TableCell className="whitespace-nowrap tabular-nums">{duration}</TableCell>
              <TableCell>
                <div className="flex items-center gap-[var(--vds-space-2)]">
                  {actions.map((action) => (
                    <Button
                      key={action}
                      variant={action === 'stopRun' ? 'danger' : 'tertiary'}
                      size="sm"
                      icon={
                        action === 'stopRun' ? (
                          <CirclePause aria-hidden="true" />
                        ) : (
                          <IconFont type="line-operation-refresh" aria-hidden="true" />
                        )
                      }
                      disabled={
                        busy || (action === 'retryRun' && Boolean(task && isTaskRunning(task)))
                      }
                      onClick={(event) => {
                        event.stopPropagation()
                        if (action === 'stopRun') onStop(run)
                        else if (task) onRetry(task)
                      }}
                    >
                      {t(action)}
                    </Button>
                  ))}
                </div>
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}
