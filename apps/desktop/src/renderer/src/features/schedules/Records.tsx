import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CirclePause, LoaderCircle } from 'lucide-react'
import { Button, EllipsisText, Tooltip } from '../../components/ui'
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
    <ul aria-label={t('history')}>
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
        const time = new Intl.DateTimeFormat(i18n.language, {
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }).format(run.started_at * CLOCK_INTERVAL)
        return (
          <li
            key={run.id}
            data-testid="schedule-run-row"
            tabIndex={run.session_id ? 0 : undefined}
            className={`group/run flex min-h-[calc(var(--vds-space-6)+var(--vds-space-7))] items-center gap-[var(--vds-space-2)] border-b border-[var(--vds-divider-color)] last:border-b-0 px-[var(--vds-space-3)] py-[var(--vds-space-2)] ${run.session_id ? 'cursor-pointer hover:bg-[var(--vds-other-overlay-1)] focus-visible:bg-[var(--vds-other-overlay-1)]' : ''}`}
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
            <Tooltip content={reason} disabled={!reason} className="shrink-0">
              <span
                tabIndex={reason ? 0 : undefined}
                role="img"
                aria-label={
                  reason ? `${labels.statuses[status]}: ${reason}` : labels.statuses[status]
                }
                data-testid="schedule-run-status"
                className="flex size-[var(--vds-icon-8)] items-center justify-center"
              >
                {status === 'completed' ? (
                  <span className="size-[calc(var(--vds-space-1)+var(--vds-space-half))] rounded-full bg-[var(--vds-success-bg-default)]" />
                ) : status === 'running' ? (
                  <LoaderCircle className="size-full animate-spin text-[var(--vds-text-tertiary)]" />
                ) : (
                  <IconFont
                    type={STATUS_ICON[status]}
                    className={`!text-[length:var(--vds-icon-8)] ${STATUS_COLOR[status]}`}
                  />
                )}
              </span>
            </Tooltip>
            <div className="min-w-0 flex-1">
              <span className="sr-only">{labels.statuses[status]}</span>
              <EllipsisText
                tooltipPortalled
                className="block text-[length:var(--vds-font-body-lv2)] leading-[var(--vds-lh-body-lv2)] font-[var(--vds-fw-regular)] text-[var(--vds-text-primary)]"
              >
                {time} {run.name}
              </EllipsisText>
            </div>
            <div className="grid shrink-0 items-center justify-items-end">
              <span
                className={`col-start-1 row-start-1 min-w-0 text-right text-[length:var(--vds-font-body-lv1)] font-[var(--vds-fw-regular)] text-[var(--vds-text-tertiary)] tabular-nums ${actions.length ? 'group-hover/run:invisible group-focus-within/run:invisible' : ''}`}
              >
                {runDate(run.finished_at ?? run.started_at, i18n.language)}{' '}
                {run.status === 'missed' ? '-' : t('completedRunDuration', { duration })}
              </span>
              <div className="pointer-events-none col-start-1 row-start-1 flex items-center gap-[var(--vds-space-2)] opacity-0 group-hover/run:pointer-events-auto group-hover/run:opacity-[var(--vds-opacity-full)] group-focus-within/run:pointer-events-auto group-focus-within/run:opacity-[var(--vds-opacity-full)]">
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
            </div>
          </li>
        )
      })}
    </ul>
  )
}
