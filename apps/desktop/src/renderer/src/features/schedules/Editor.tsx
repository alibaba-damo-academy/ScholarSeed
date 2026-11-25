import React, { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check } from 'lucide-react'
import type { Project } from '../../api'
import { useApp, type AppState } from '../../store'
import { effectiveSessionModelKey, selectableActionModelKey } from '../../catalog'
import { modelDefaultEffort } from '../../reasoning'
import { scheduleLabels } from './labels'
import { Timing } from './Timing'
import { ScheduleDate } from './Date'
import { Configuration } from './Configuration'
import {
  Alert,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  Form,
  Input,
  Label,
  ScrollArea,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from '../../components/ui'
import {
  CRON_LIMIT,
  FREQUENCIES,
  NAME_LIMIT,
  PROMPT_LIMIT,
  WEEKDAYS,
  INTERVAL_LIMIT,
  editorTimezone,
  newSchedule,
  scheduleValid,
  validCron,
  type Schedule,
  type ScheduleExecution,
} from './model'

/** Default form execution configuration: current conversation model, no references. */
export function defaultExecution(state: AppState): ScheduleExecution {
  const preferred = effectiveSessionModelKey(
    state.catalog.models,
    state.model,
    state.activeSession,
    state.threads,
    state.draftModelId
  )
  const modelKey = selectableActionModelKey(preferred, state.catalog.models, state.model)
  const model = state.catalog.models.find((entry) => entry.key === modelKey)
  return {
    model_key: modelKey,
    reasoning_effort: modelDefaultEffort(model),
    references: [],
    contexts: [],
  }
}

export function Editor({
  initial,
  project,
  editing = false,
  onSave,
  onClose,
}: {
  initial: Schedule
  project: Pick<Project, 'id' | 'path' | 'name'>
  editing?: boolean
  onSave: (value: Schedule) => Promise<void>
  onClose: () => void
}): React.JSX.Element {
  const { t } = useTranslation('schedules')
  const { state } = useApp()
  const labels = scheduleLabels(t)
  const [value, setValue] = useState(() => {
    return {
      ...newSchedule(),
      ...initial,
      timezone: editorTimezone(initial.timezone),
      execution: structuredClone(
        initial.execution ??
          (editing
            ? { model_key: '', reasoning_effort: '', references: [], contexts: [] }
            : defaultExecution(state))
      ),
    }
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [discard, setDiscard] = useState(false)
  const pending = useRef(false)
  const id = useId()
  const original = useRef(value)
  const dirty = JSON.stringify(value) !== JSON.stringify(original.current)
  const close = (): void => {
    if (!pending.current && !discard) {
      if (dirty) setDiscard(true)
      else onClose()
    }
  }
  const update = (patch: Partial<Schedule>): void => {
    setValue((current) => ({
      ...current,
      ...patch,
      execution: patch.execution ?? current.execution,
    }))
    setError(null)
  }
  const modelAvailable = state.catalog.models.some(
    (entry) => entry.key === value.execution.model_key && !entry.disabled
  )
  const canSave = modelAvailable && scheduleValid(value)
  const intervalError =
    value.interval_minutes === undefined
      ? t('intervalRequired')
      : value.interval_minutes < 1
        ? t('intervalMinimum', { min: 1 })
        : value.interval_minutes > INTERVAL_LIMIT
          ? t('intervalMaximum', { max: INTERVAL_LIMIT })
          : !Number.isInteger(value.interval_minutes)
            ? t('intervalInteger')
            : null
  const submit = async (): Promise<void> => {
    if (pending.current || !canSave) return
    pending.current = true
    setBusy(true)
    setError(null)
    try {
      await onSave(value)
      onClose()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) close()
        }}
      >
        <DialogContent
          aria-describedby={undefined}
          data-testid="schedule-editor"
          inert={discard}
          headerLayout="aligned"
          className="!flex max-h-[calc(100dvh-var(--vds-space-8))] !w-[var(--vds-schedule-editor-width)] flex-col !gap-[var(--vds-space-3)]"
        >
          <DialogHeader className="shrink-0">
            <DialogTitle>{t(editing ? 'edit' : 'create')}</DialogTitle>
          </DialogHeader>
          <Form
            key={discard ? 'confirming-discard' : 'editing'}
            className="flex min-h-0 flex-col gap-[var(--vds-space-3)]"
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
            <ScrollArea
              className="flex flex-col"
              viewportProps={{ 'data-testid': 'schedule-editor-body' }}
            >
              <div className="grid gap-[var(--vds-space-3)] p-[var(--vds-space-half)]">
                <div className="grid gap-[var(--vds-space-2)]">
                  <Label htmlFor={`${id}-name`} required>
                    {t('name')}
                  </Label>
                  <Input
                    autoFocus
                    className="[font-weight:var(--vds-fw-regular)]"
                    id={`${id}-name`}
                    aria-label={t('name')}
                    placeholder={t('namePlaceholder')}
                    value={value.name}
                    onChange={(event) => update({ name: event.target.value })}
                    required
                    maxLength={NAME_LIMIT}
                    disabled={busy}
                  />
                </div>
                <div className="grid gap-[var(--vds-space-2)]">
                  <Label required>{t('plan')}</Label>
                  <div className="flex flex-wrap gap-[var(--vds-space-2)]">
                    <Select
                      value={value.frequency}
                      onValueChange={(frequency) =>
                        update({ frequency: frequency as Schedule['frequency'] })
                      }
                      disabled={busy}
                    >
                      <SelectTrigger
                        className="!h-[var(--vds-control-height-md)]"
                        aria-label={t('frequency')}
                      >
                        <SelectValue>
                          {t('repeatValue', { value: labels.frequencies[value.frequency] })}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent overlayScroll aria-label={t('frequency')}>
                        {FREQUENCIES.map((frequency) => (
                          <SelectItem
                            key={frequency}
                            value={frequency}
                            indicator={
                              <Check className="block size-[var(--vds-icon-8)]" strokeWidth={1.8} />
                            }
                          >
                            {labels.frequencies[frequency]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {value.frequency === 'once' && (
                      <ScheduleDate
                        value={value.once_date ?? ''}
                        onChange={(once_date) => update({ once_date })}
                        disabled={busy}
                      />
                    )}
                    {value.frequency === 'interval' && (
                      <div className="flex min-w-0 items-center gap-[var(--vds-space-2)]">
                        <Input
                          type="number"
                          aria-label={t('interval')}
                          aria-describedby={intervalError ? `${id}-interval-error` : undefined}
                          min={1}
                          max={INTERVAL_LIMIT}
                          step={1}
                          value={value.interval_minutes ?? ''}
                          onChange={(event) =>
                            update({
                              interval_minutes:
                                event.target.value === '' ? undefined : Number(event.target.value),
                            })
                          }
                          invalid={Boolean(intervalError)}
                          required
                          disabled={busy}
                        />
                        <span className="shrink-0 text-[var(--vds-text-secondary)]">
                          {t('minutes')}
                        </span>
                        {intervalError && (
                          <span
                            id={`${id}-interval-error`}
                            role="alert"
                            className="text-[var(--vds-error-text-primary)]"
                          >
                            {intervalError}
                          </span>
                        )}
                      </div>
                    )}
                    <Timing value={value} disabled={busy} onChange={update} />
                  </div>
                  {value.frequency === 'weekly' && (
                    <div
                      className="flex flex-wrap gap-[var(--vds-space-2)]"
                      role="group"
                      aria-label={t('weekdays')}
                    >
                      {WEEKDAYS.map((day) => (
                        <Button
                          type="button"
                          key={day}
                          variant={value.weekdays.includes(day) ? 'primary' : 'ghost'}
                          className="!h-auto !rounded-[var(--vds-radius-4)] !px-[var(--vds-space-3)] !py-[var(--vds-space-1)] aria-[pressed=false]:enabled:!border-[var(--vds-border-default)]"
                          aria-pressed={value.weekdays.includes(day)}
                          disabled={busy}
                          onClick={() =>
                            update({
                              weekdays: value.weekdays.includes(day)
                                ? value.weekdays.filter((current) => current !== day)
                                : [...value.weekdays, day].sort(),
                            })
                          }
                        >
                          {labels.days[day]}
                        </Button>
                      ))}
                    </div>
                  )}
                  {value.frequency === 'monthly' && value.month_day > 28 && (
                    <p className="text-[var(--vds-text-secondary)]">{t('shortMonth')}</p>
                  )}
                  {value.frequency === 'custom' && (
                    <div className="grid w-full gap-[var(--vds-space-2)]">
                      <Label required htmlFor={`${id}-cron`}>
                        {t('cron')}
                      </Label>
                      <Input
                        id={`${id}-cron`}
                        value={value.cron ?? ''}
                        onChange={(event) => update({ cron: event.target.value })}
                        placeholder={t('cronPlaceholder')}
                        maxLength={CRON_LIMIT}
                        required
                        disabled={busy}
                        aria-describedby={`${id}-cron-help`}
                      />
                      <p
                        id={`${id}-cron-help`}
                        className="text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] font-[var(--vds-fw-regular)] text-[var(--vds-text-secondary)]"
                      >
                        {t('cronHelp')}
                      </p>
                      {Boolean(value.cron?.trim()) && !validCron(value.cron) && (
                        <p
                          role="alert"
                          className="text-[length:var(--vds-font-body-lv1)] leading-[var(--vds-lh-body-lv1)] font-[var(--vds-fw-regular)] text-[var(--vds-error-text-primary)]"
                        >
                          {t('invalidCron')}
                        </p>
                      )}
                    </div>
                  )}
                </div>
                <div className="grid gap-[var(--vds-space-2)]">
                  <Label htmlFor={`${id}-prompt`} required>
                    {t('prompt')}
                  </Label>
                  <Configuration
                    promptId={`${id}-prompt`}
                    prompt={value.prompt}
                    maxLength={PROMPT_LIMIT}
                    onPromptChange={(prompt) => update({ prompt })}
                    project={project}
                    value={value.execution}
                    disabled={busy}
                    onChange={(execution) => update({ execution })}
                  />
                </div>
                {(!modelAvailable || error === 'schedule_model_unavailable') && (
                  <Alert
                    tone="error"
                    description={t(
                      value.execution.model_key ? 'failureReasons.model' : 'modelRequired'
                    )}
                  />
                )}
                {error !== null && error !== 'schedule_model_unavailable' && (
                  <Alert
                    tone="error"
                    description={t(
                      error === 'schedule_time_unavailable' ? 'invalidPlan' : 'saveFailed'
                    )}
                  />
                )}
              </div>
            </ScrollArea>
            <DialogFooter className="shrink-0">
              <DialogClose variant="outline" disabled={busy}>
                {t('cancel')}
              </DialogClose>
              <Button type="submit" disabled={busy || !canSave}>
                {t(busy ? 'saving' : editing ? 'save' : 'createTask')}
              </Button>
            </DialogFooter>
          </Form>
        </DialogContent>
      </Dialog>
      <AlertDialog open={discard} onOpenChange={setDiscard}>
        <AlertDialogContent
          className="!z-[var(--vds-z-dialog-nested)]"
          overlayClassName="!z-[var(--vds-z-dialog-nested-overlay)]"
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t('discardTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('discardDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel variant="outline">{t('keepEditing')}</AlertDialogCancel>
            <AlertDialogAction onClick={onClose}>{t('discard')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
