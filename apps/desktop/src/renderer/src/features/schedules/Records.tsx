import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui'
import { runActions, runDate, runSeconds, runStatus, SECONDS_PER_MINUTE } from './history'
import { scheduleLabels } from './labels'
import type { ScheduledRun, ScheduledTask } from './model'

const CLOCK_INTERVAL = 1000
const FAILURE_LABELS: Record<
  string,
  `failureReasons.${'missed' | 'interrupted' | 'session' | 'model' | 'turn' | 'reference'}`
> = {
  schedule_missed: 'failureReasons.missed',
  schedule_interrupted: 'failureReasons.interrupted',
  schedule_session_unavailable: 'failureReasons.session',
  schedule_model_unavailable: 'failureReasons.model',
  schedule_turn_unavailable: 'failureReasons.turn',
  schedule_reference_unavailable: 'failureReasons.reference',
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
    <Table aria-label={t('history')}>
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
          const reason = run.error || (run.status === 'missed' ? 'schedule_missed' : null)
          return (
            <TableRow
              key={run.id}
              data-testid="schedule-run-row"
              tabIndex={run.session_id ? 0 : undefined}
              className={
                run.session_id
                  ? 'cursor-pointer focus-visible:bg-[var(--vds-surface-hover)]'
                  : undefined
              }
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
              <TableCell className="break-words">
                {run.name}
                {reason && (
                  <p className="m-0 mt-[var(--vds-space-1)] text-[var(--vds-text-secondary)]">
                    {t(FAILURE_LABELS[reason] ?? 'failureReasons.execution')}
                  </p>
                )}
              </TableCell>
              <TableCell className="whitespace-nowrap">{labels.statuses[status]}</TableCell>
              <TableCell className="whitespace-nowrap tabular-nums">
                {runDate(run.started_at, i18n.language)}
              </TableCell>
              <TableCell className="whitespace-nowrap tabular-nums">{duration}</TableCell>
              <TableCell>
                {runActions(run, Boolean(task)).map((action) => (
                  <Button
                    key={action}
                    variant={action === 'stopRun' ? 'danger' : 'tertiary'}
                    size="sm"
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
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}
