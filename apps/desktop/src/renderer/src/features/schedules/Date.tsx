import React, { useRef, useState } from 'react'
import { CalendarDays } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  Calendar,
  IconButton,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '../../components/ui'
import { validDate } from './model'

function localDate(value: string): Date | null {
  if (!validDate(value)) return null
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(0)
  date.setFullYear(year, month - 1, day)
  date.setHours(12, 0, 0, 0)
  return date
}

function dateValue(date: Date | null): string {
  if (!date) return ''
  return [
    String(date.getFullYear()).padStart(4, '0'),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}

/** Keep the schedule's date-only string independent of its execution timezone. */
export function ScheduleDate({
  value,
  disabled,
  onChange,
}: {
  value: string
  disabled: boolean
  onChange: (value: string) => void
}): React.JSX.Element {
  const { t } = useTranslation('schedules')
  const [open, setOpen] = useState(false)
  const field = useRef<HTMLDivElement>(null)
  const selected = localDate(value)
  return (
    <Popover open={open && !disabled} onOpenChange={setOpen} outsidePointerDownCapture>
      <div ref={field} className="relative w-[var(--vds-schedule-date-width)] max-w-full">
        <Input
          aria-label={t('date')}
          placeholder={t('dateFormat')}
          value={value}
          required
          disabled={disabled}
          invalid={Boolean(value) && !validDate(value)}
          className="!h-[var(--vds-control-height-md)] pr-[var(--vds-space-8)] tabular-nums [font-weight:var(--vds-fw-regular)]"
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.altKey && event.key === 'ArrowDown') {
              event.preventDefault()
              setOpen(true)
            }
          }}
        />
        <PopoverTrigger asChild>
          <IconButton
            label={t('chooseDate')}
            icon={<CalendarDays />}
            variant="ghost"
            size="sm"
            disabled={disabled}
            className="absolute right-0 top-1/2 -translate-y-1/2"
          />
        </PopoverTrigger>
      </div>
      <PopoverContent
        aria-label={t('date')}
        horizontalAnchorRef={field}
        className="!w-[var(--vds-calendar-width)] !max-w-[var(--vds-popover-available-width)] !border-0 !p-0"
      >
        <Calendar
          value={selected}
          disabled={disabled}
          onChange={(date) => {
            onChange(dateValue(date))
            setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
