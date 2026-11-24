import React, { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check } from 'lucide-react'
import { IconFont } from '../../components/primitive/Iconfont'
import {
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ScrollArea,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui'
import { DAY_HOURS, HOUR_MINUTES, MONTH_DAYS, type Schedule } from './model'

const MINUTE_MENU_WIDTH = 110

export function Timing({
  value,
  disabled,
  onChange,
}: {
  value: Schedule
  disabled: boolean
  onChange: (patch: Partial<Schedule>) => void
}): React.JSX.Element | null {
  const { t } = useTranslation('schedules')
  const [open, setOpen] = useState(false)
  const [monthOpen, setMonthOpen] = useState(false)
  const content = useRef<HTMLDivElement>(null)
  const [hour, minute] = value.time.split(':')
  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => {
      content.current
        ?.querySelectorAll<HTMLElement>('[aria-pressed="true"]')
        .forEach((selected) => {
          selected.scrollIntoView({ block: 'center' })
        })
    })
    return () => cancelAnimationFrame(frame)
  }, [open])
  if (value.frequency === 'hourly')
    return (
      <div className="flex items-center gap-[var(--vds-space-2)]">
        <Select
          value={minute}
          onValueChange={(next) => onChange({ time: `00:${next}` })}
          disabled={disabled}
        >
          <SelectTrigger className="!h-[var(--vds-control-height-md)]" aria-label={t('hourMinute')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent
            overlayScroll
            aria-label={t('hourMinute')}
            minWidth={MINUTE_MENU_WIDTH}
            maxWidth={MINUTE_MENU_WIDTH}
          >
            {HOUR_MINUTES.map((entry) => (
              <SelectItem
                key={entry}
                value={String(entry).padStart(2, '0')}
                indicator={<Check className="block size-[var(--vds-icon-8)]" strokeWidth={1.8} />}
              >
                {String(entry).padStart(2, '0')}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-[var(--vds-text-secondary)]">{t('minutes')}</span>
      </div>
    )
  if (
    !(['once', 'daily', 'weekly', 'monthly'] as Schedule['frequency'][]).includes(value.frequency)
  )
    return null
  return (
    <>
      {value.frequency === 'monthly' && (
        <Popover open={monthOpen} onOpenChange={setMonthOpen} outsidePointerDownCapture>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" disabled={disabled} aria-label={t('monthDay')}>
              {t('repeatValue', { value: t('monthlyOn', { day: value.month_day }) })}
            </Button>
          </PopoverTrigger>
          <PopoverContent aria-label={t('monthDay')} className="!w-auto">
            <div className="grid grid-cols-7 gap-[var(--vds-space-1)]">
              {MONTH_DAYS.map((day) => (
                <Button
                  key={day}
                  type="button"
                  variant={day === value.month_day ? 'primary' : 'ghost'}
                  aria-pressed={day === value.month_day}
                  onClick={() => {
                    onChange({ month_day: day })
                    setMonthOpen(false)
                  }}
                >
                  {day}
                </Button>
              ))}
            </div>
          </PopoverContent>
        </Popover>
      )}
      <Popover open={open} onOpenChange={setOpen} outsidePointerDownCapture>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            aria-label={t('time')}
            className="group gap-[var(--vds-space-2)] tabular-nums"
            data-testid="schedule-time"
          >
            {t('timeValue', { time: value.time })}
            <IconFont
              type="a-line-switch-arrow-down-s"
              aria-hidden="true"
              className="inline-flex flex-none items-center justify-center !text-[length:var(--vds-icon-8)] !leading-none text-[var(--vds-icon-outline-muted)] transition-transform duration-[var(--vds-duration-fast)] ease-[var(--vds-ease-standard)] group-aria-expanded:rotate-180"
            />
          </Button>
        </PopoverTrigger>
        <PopoverContent aria-label={t('time')} className="!w-[var(--vds-popover-width-sm)]">
          <div ref={content} className="grid grid-cols-2 gap-[var(--vds-space-3)]">
            {(
              [
                { label: t('timeHours'), entries: DAY_HOURS, selected: hour, part: 'hour' },
                {
                  label: t('timeMinutes'),
                  entries: HOUR_MINUTES,
                  selected: minute,
                  part: 'minute',
                },
              ] as const
            ).map((column) => (
              <div key={column.part} className="grid min-h-0 gap-[var(--vds-space-2)]">
                <span className="px-[var(--vds-space-3)] text-[var(--vds-text-tertiary)]">
                  {column.label}
                </span>
                <ScrollArea
                  overlay
                  overlayScrollOnly
                  className="[&>[role=scrollbar]]:-right-[var(--vds-space-1)] [&:not(:hover)>[role=scrollbar]:not(:focus-within)]:invisible"
                  viewportClassName="max-h-[var(--vds-model-menu-list-max-height)] overscroll-contain"
                  viewportProps={{ role: 'group', 'aria-label': column.label, tabIndex: -1 }}
                  onKeyDown={(event) => {
                    const controls = Array.from(event.currentTarget.querySelectorAll('button'))
                    const current = controls.indexOf(document.activeElement as HTMLButtonElement)
                    if (current < 0) return
                    const next =
                      event.key === 'ArrowDown'
                        ? Math.min(current + 1, controls.length - 1)
                        : event.key === 'ArrowUp'
                          ? Math.max(current - 1, 0)
                          : event.key === 'Home'
                            ? 0
                            : event.key === 'End'
                              ? controls.length - 1
                              : null
                    if (next === null) return
                    event.preventDefault()
                    controls[next]?.focus()
                    controls[next]?.click()
                  }}
                >
                  {column.entries.map((entry) => {
                    const number = String(entry).padStart(2, '0')
                    const selected = number === column.selected
                    return (
                      <Button
                        type="button"
                        key={entry}
                        variant="ghost"
                        aria-pressed={selected}
                        tabIndex={selected ? 0 : -1}
                        className="w-full !justify-between !rounded-[var(--vds-radius-4)] !pl-[var(--vds-space-3)] !pr-[var(--vds-space-2)] tabular-nums aria-pressed:!bg-[var(--vds-brand-light-bg-default)]"
                        onClick={() =>
                          onChange({
                            time:
                              column.part === 'hour' ? `${number}:${minute}` : `${hour}:${number}`,
                          })
                        }
                      >
                        {number}
                        {selected && (
                          <Check
                            aria-hidden="true"
                            className="text-[var(--vds-brand-bg-default)]"
                          />
                        )}
                      </Button>
                    )
                  })}
                </ScrollArea>
              </div>
            ))}
          </div>
        </PopoverContent>
      </Popover>
    </>
  )
}
