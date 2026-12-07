import React, { useState } from 'react'
import {
  Archive,
  CircleX,
  EllipsisVertical,
  ListChecks,
  LoaderCircle,
  Pencil,
  Trash2,
  X,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { markdownSummary } from '../../../common/markdown/summary.ts'
import { deleteSession, setSessionArchived } from '../../api'
import { useApp } from '../../store'
import { IconFont } from '../../components/primitive/Iconfont'
import {
  Alert,
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Tooltip,
} from '../../components/ui'
import {
  ALL_FILTER,
  archivableRuns,
  filterRuns,
  HISTORY_PREVIEW_LIMIT,
  previewRuns,
  overviewRunTitle,
  runStatus,
  remainingSession,
} from './history'
import { SCHEDULE_CHANGED, SCHEDULE_ROUTE, type ScheduledRun } from './model'
import { ExecutionDeleteDescription } from './Archive'
import { stopScheduleSession } from './api'
import { scheduleLabels } from './labels'

const RUN_INDICATORS = {
  running: <LoaderCircle className="motion-safe:animate-spin" />,
  completed: <span className="size-[var(--space-1)] rounded-full bg-[var(--success-bg-default)]" />,
  failed: <CircleX className="text-[var(--error-text-primary)]" />,
  interrupted: (
    <IconFont
      type="a-line-status-warning"
      className="!text-[length:var(--icon-6)] !leading-none text-[var(--warning-bg-default)]"
    />
  ),
}

export function Batches({
  projectId,
  runs,
  sessionId,
}: {
  projectId: string
  runs: ScheduledRun[]
  sessionId: string | null
}): React.JSX.Element {
  const { act, set } = useApp()
  const { t, i18n } = useTranslation('schedules')
  const { t: componentText } = useTranslation('components')
  const descriptions = {
    running: t('overviewDescriptions.running'),
    completed: t('overviewDescriptions.completed'),
    failed: t('overviewDescriptions.failed'),
    interrupted: t('overviewDescriptions.interrupted'),
    missed: t('overviewDescriptions.missed'),
  } satisfies Record<ScheduledRun['status'], string>
  const [expanded, setExpanded] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [deleting, setDeleting] = useState<ScheduledRun | null>(null)
  const visible = filterRuns(runs, ALL_FILTER, ALL_FILTER)
  const displayed = selecting ? visible : previewRuns(visible, sessionId, expanded)
  const eligible = archivableRuns(visible)
  const chosen = eligible.filter((run) => selected.includes(run.id))
  const label = (run: ScheduledRun): string => overviewRunTitle(run, i18n.language)
  const navigateAfterRemoval = (removed: string[]): void => {
    const next = remainingSession(runs, removed)
    if (next) act.openSession(next, undefined, 'task')
    else act.openWorkbenchView(SCHEDULE_ROUTE, { preserveProject: true })
  }
  const changed = (): void => {
    set((current) => ({ sessionCatalogRevision: current.sessionCatalogRevision + 1 }))
    window.dispatchEvent(new Event(SCHEDULE_CHANGED))
    window.dispatchEvent(new Event('scholarseed:refresh-session-list'))
  }
  const archive = async (): Promise<void> => {
    if (busy || !chosen.length) return
    setBusy(true)
    setFailed(false)
    const completed: ScheduledRun[] = []
    const ordered = [
      ...chosen.filter((run) => run.session_id !== sessionId),
      ...chosen.filter((run) => run.session_id === sessionId),
    ]
    for (const [index, run] of ordered.entries()) {
      if (run.session_id === sessionId && completed.length < index) break
      try {
        await stopScheduleSession(projectId, run.task_id, run.session_id!)
        if ((await setSessionArchived(run.session_id!, true)).ok) completed.push(run)
      } catch {
        setFailed(true)
      }
    }
    const remaining = chosen.filter((run) => !completed.includes(run))
    setSelected(remaining.map((run) => run.id))
    setFailed(Boolean(remaining.length))
    setBusy(false)
    setConfirming(Boolean(remaining.length))
    setSelecting(Boolean(remaining.length))
    changed()
    for (const run of completed) act.removeSession(run.session_id!, 'assistant')
    if (completed.some((run) => run.session_id === sessionId))
      navigateAfterRemoval(completed.map((run) => run.session_id!))
  }
  const remove = async (): Promise<void> => {
    if (!deleting?.session_id || busy) return
    setBusy(true)
    setFailed(false)
    try {
      await stopScheduleSession(projectId, deleting.task_id, deleting.session_id)
      if (!(await deleteSession(deleting.session_id)).ok) throw new Error('schedule_delete_failed')
      act.removeSession(deleting.session_id, 'assistant')
      if (deleting.session_id === sessionId) navigateAfterRemoval([deleting.session_id])
      setDeleting(null)
      changed()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  if (!visible.length) {
    return (
      <div
        className="flex items-center justify-between gap-[var(--space-2)] px-[var(--space-2)] py-[calc(var(--space-1)+var(--space-half))] text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] text-[var(--text-secondary)]"
        data-testid="schedule-overview-history"
      >
        <span>{t('history')}</span>
        <span className="text-[var(--text-placeholder)]">{componentText('overview.empty')}</span>
      </div>
    )
  }
  return (
    <div className="grid min-w-0 gap-[var(--space-1)]" data-testid="schedule-overview-history">
      <div className="grid min-w-0" role="group" aria-label={t('history')}>
        {displayed.map((run, index) => (
          <div
            key={run.id}
            className="group/batch relative flex min-w-0 items-center rounded-[var(--radius-2)] after:pointer-events-none after:absolute after:inset-x-[calc(var(--space-1)+var(--space-half))] after:bottom-0 after:h-[var(--border-width-1)] after:bg-[var(--divider-menu)] data-[last=true]:after:hidden hover:bg-[var(--bg-white-hover-transparent)] aria-[current=true]:bg-[var(--other-overlay-1)]"
            aria-current={run.session_id === sessionId ? 'true' : undefined}
            data-testid="schedule-overview-run"
            data-last={index === displayed.length - 1}
          >
            {selecting && (
              <Checkbox
                size="small"
                className="self-start mt-[calc(var(--space-1)+var(--space-half)+(var(--lh-body-lv1)-var(--checkbox-size))/2)]"
                aria-label={t('selectBatch', { name: label(run) })}
                checked={chosen.includes(run)}
                disabled={busy || !eligible.includes(run)}
                onCheckedChange={(checked) =>
                  setSelected((ids) =>
                    checked ? [...ids, run.id] : ids.filter((id) => id !== run.id)
                  )
                }
              />
            )}
            <Button
              unstyled
              disabled={!run.session_id || busy}
              className="grid min-w-0 flex-1 gap-[var(--space-1)] rounded-[var(--radius-2)] px-[calc(var(--space-1)+var(--space-half))] py-[calc(var(--space-1)+var(--space-half))] text-left font-[family-name:var(--font-main)] focus-visible:shadow-[var(--focus-brand)]"
              onClick={() => {
                if (selecting) {
                  if (eligible.includes(run))
                    setSelected((ids) =>
                      ids.includes(run.id) ? ids.filter((id) => id !== run.id) : [...ids, run.id]
                    )
                } else if (run.session_id) act.openSession(run.session_id, undefined, 'task')
              }}
            >
              <span className="flex min-w-0 items-center justify-between gap-[var(--space-1)] text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] font-[var(--fw-regular)] text-[var(--text-secondary)]">
                <span className="min-w-0 truncate" data-testid="schedule-overview-run-time">
                  {label(run)}
                </span>
                <span
                  aria-hidden="true"
                  className={`flex size-[var(--icon-6)] -translate-x-[var(--space-half)] shrink-0 items-center justify-center [&_svg]:!size-full ${run.status === 'completed' ? 'invisible' : ''} ${!selecting && run.session_id ? 'group-hover/batch:invisible group-focus-within/batch:invisible' : ''}`}
                >
                  {RUN_INDICATORS[runStatus(run)]}
                </span>
              </span>
              <span className="sr-only">{scheduleLabels(t).statuses[runStatus(run)]}</span>
              <span
                className="block min-w-0 truncate text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] font-[var(--fw-regular)] text-[var(--text-placeholder)]"
                data-testid="schedule-overview-run-description"
              >
                {(run.summary && markdownSummary(run.summary)) || descriptions[run.status]}
              </span>
            </Button>
            {!selecting && run.session_id && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton
                    icon={<EllipsisVertical />}
                    size="xs"
                    variant="ghostIcon"
                    className="absolute top-[calc((var(--lh-body-lv1)-var(--icon-6))/2)] right-[var(--space-1)] opacity-0 group-hover/batch:opacity-[var(--opacity-full)] group-focus-within/batch:opacity-[var(--opacity-full)] data-[state=open]:opacity-[var(--opacity-full)] [&_svg]:!size-[var(--icon-6)]"
                    label={t('batchActions', { name: label(run) })}
                  />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    disabled={run.busy}
                    onSelect={() =>
                      set({
                        sessionRename: {
                          sessionId: run.session_id!,
                          originalTitle: label(run),
                          mode: 'dialog',
                        },
                      })
                    }
                  >
                    <Pencil />
                    {t('renameBatch')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      setSelecting(true)
                      setSelected(eligible.includes(run) ? [run.id] : [])
                    }}
                  >
                    <ListChecks />
                    {t('batchSelect')}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    disabled={!eligible.includes(run)}
                    onSelect={() => {
                      setSelected([run.id])
                      setConfirming(true)
                    }}
                  >
                    <Archive />
                    {t('archiveBatch')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    destructive
                    onSelect={() => {
                      setFailed(false)
                      setDeleting(run)
                    }}
                  >
                    <Trash2 />
                    {t('deleteBatch')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        ))}
        {selecting ? (
          <div className="flex items-center gap-[var(--space-2)] border-t border-[var(--divider-default)] pt-[var(--space-2)]">
            <Checkbox
              size="small"
              aria-label={t('selectAllBatches')}
              checked={
                chosen.length === eligible.length && eligible.length > 0
                  ? true
                  : chosen.length
                    ? 'mixed'
                    : false
              }
              disabled={busy || !eligible.length}
              onCheckedChange={(checked) =>
                setSelected(checked ? eligible.map((run) => run.id) : [])
              }
            />
            <span className="flex-1 text-[length:var(--font-body-lv1)] leading-[var(--lh-body-lv1)] font-[var(--fw-regular)] text-[var(--text-tertiary)]">
              {t('selectedBatches', { count: chosen.length })}
            </span>
            <Tooltip content={t('cancelSelection')}>
              <IconButton
                icon={<X />}
                size="xs"
                variant="ghostIcon"
                label={t('cancelSelection')}
                title={undefined}
                disabled={busy}
                onClick={() => {
                  setSelecting(false)
                  setSelected([])
                }}
              />
            </Tooltip>
            <Tooltip content={t('archiveSelected', { count: chosen.length })}>
              <IconButton
                icon={<Archive className="text-[var(--error-text-primary)]" />}
                size="xs"
                variant="ghostIcon"
                label={t('archiveSelected', { count: chosen.length })}
                title={undefined}
                disabled={busy || !chosen.length}
                onClick={() => setConfirming(true)}
              />
            </Tooltip>
          </div>
        ) : (
          visible.length > HISTORY_PREVIEW_LIMIT && (
            <Button
              variant="ghost"
              size="xs"
              className="!h-[var(--task-overview-row-height)] w-full !justify-start !px-[var(--space-2)] !font-[var(--fw-regular)] !text-[var(--text-tertiary)] hover:!bg-transparent"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded
                ? t('showLessHistory')
                : t('showMoreHistory', { count: visible.length - HISTORY_PREVIEW_LIMIT })}
            </Button>
          )
        )}
        {failed && !confirming && <Alert tone="error" description={t('actionFailed')} />}
      </div>
      <AlertDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!busy) setConfirming(open)
        }}
      >
        <AlertDialogContent showCloseButton={!busy}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('archiveSelected', { count: chosen.length })}</AlertDialogTitle>
            <AlertDialogDescription>{t('archiveBatchesDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          {failed && <Alert tone="error" description={t('archivePartialFailure')} />}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t('cancel')}</AlertDialogCancel>
            <Button
              variant="danger"
              loading={busy}
              disabled={!chosen.length}
              onClick={() => void archive()}
            >
              {t('archiveBatch')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open && !busy) setDeleting(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('deleteBatch')}</AlertDialogTitle>
            <AlertDialogDescription>
              <ExecutionDeleteDescription name={deleting ? label(deleting) : ''} />
            </AlertDialogDescription>
          </AlertDialogHeader>
          {failed && <Alert tone="error" description={t('groupOperationFailed')} />}
          <AlertDialogFooter>
            <AlertDialogCancel variant="ghost" disabled={busy}>
              {t('cancel')}
            </AlertDialogCancel>
            <Button loading={busy} disabled={busy} onClick={() => void remove()}>
              {t('confirmOperation')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
