import type * as React from 'react'
import { useRef, useState, type ButtonHTMLAttributes, type HTMLAttributes } from 'react'
import { ChevronLeft, ChevronRight, ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from './Button'
import { cx } from './utils'

const WEEK_LENGTH = 7
const MONTH_COUNT = 12
const GRID_LENGTH = 42
const YEAR_PAGE_SIZE = 12
const PICKER_CLASS =
  'rounded-[var(--vds-radius-3)] border border-transparent bg-transparent text-[var(--vds-text-primary)] hover:bg-[var(--vds-surface-hover)] focus-visible:outline focus-visible:outline-[var(--vds-brand-bg-default)]'
type CalendarView = 'days' | 'months' | 'years'
const DAY_CLASS =
  'aspect-square min-w-0 rounded-[var(--vds-radius-3)] border-0 bg-transparent text-[var(--vds-text-primary)] hover:bg-[var(--vds-surface-hover)] focus-visible:outline focus-visible:outline-[var(--vds-brand-bg-default)]'

function dateAt(year: number, month: number, day: number): Date {
  const date = new Date(0)
  date.setFullYear(year, month, day)
  date.setHours(12, 0, 0, 0)
  return date
}
function sameDay(a: Date | null | undefined, b: Date): boolean {
  return (
    !!a &&
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}
function dateKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
}
export interface CalendarProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'defaultValue' | 'onChange'
> {
  value?: Date | null
  defaultValue?: Date | null
  onChange?: (date: Date | null) => void
  defaultMonth?: Date
  disabled?: boolean
  /** Legacy day-of-month selection; zero means cleared. Prefer value/onChange. */
  onSelectDay?: (day: number) => void
  selectedDay?: number
}
export function Calendar({
  className,
  value,
  defaultValue = null,
  onChange,
  defaultMonth,
  selectedDay,
  onSelectDay,
  disabled = false,
  ...props
}: CalendarProps): React.JSX.Element {
  const { t, i18n } = useTranslation('ui')
  const today = new Date()
  const [internal, setInternal] = useState<Date | null>(defaultValue)
  const selected = value === undefined ? internal : value
  const [month, setMonth] = useState(() => {
    const initial = defaultMonth ?? selected ?? today
    return dateAt(initial.getFullYear(), initial.getMonth(), 1)
  })
  const [view, setView] = useState<CalendarView>('days')
  const [yearPage, setYearPage] = useState(
    () => Math.floor(month.getFullYear() / YEAR_PAGE_SIZE) * YEAR_PAGE_SIZE
  )
  const titleRef = useRef<HTMLButtonElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const locale = i18n.resolvedLanguage || i18n.language
  const year = month.getFullYear()
  const monthIndex = month.getMonth()
  const format = (date: Date, options: Intl.DateTimeFormatOptions): string =>
    new Intl.DateTimeFormat(locale, options).format(date)
  const caption = format(month, { year: 'numeric', month: 'long' })
  const heading =
    view === 'days'
      ? caption
      : view === 'months'
        ? format(month, { year: 'numeric' })
        : `${yearPage} – ${yearPage + YEAR_PAGE_SIZE - 1}`
  const changeView = (next: CalendarView): void => {
    setView(next)
    requestAnimationFrame(() => titleRef.current?.focus())
  }
  const navigate = (direction: number): void => {
    if (view === 'years') setYearPage(yearPage + direction * YEAR_PAGE_SIZE)
    else
      setMonth(
        dateAt(
          year + (view === 'months' ? direction : 0),
          monthIndex + (view === 'days' ? direction : 0),
          1
        )
      )
  }
  const start = dateAt(year, monthIndex, 1 - month.getDay())
  const days = Array.from({ length: GRID_LENGTH }, (_, index) =>
    dateAt(start.getFullYear(), start.getMonth(), start.getDate() + index)
  )
  const select = (date: Date | null): void => {
    if (value === undefined) setInternal(date)
    onChange?.(date)
    onSelectDay?.(date?.getDate() ?? 0)
    if (date) setMonth(dateAt(date.getFullYear(), date.getMonth(), 1))
    changeView('days')
  }
  const active = (date: Date): boolean =>
    value === undefined && selectedDay !== undefined
      ? date.getFullYear() === year &&
        date.getMonth() === monthIndex &&
        date.getDate() === selectedDay
      : sameDay(selected, date)
  const moveFocus = (date: Date): void => {
    setMonth(dateAt(date.getFullYear(), date.getMonth(), 1))
    requestAnimationFrame(() =>
      grid.current?.querySelector<HTMLButtonElement>(`[data-date="${dateKey(date)}"]`)?.focus()
    )
  }
  return (
    <div
      className={cx(
        'vds-calendar grid w-[var(--vds-calendar-width)] max-w-full gap-[var(--vds-space-3)] rounded-[var(--vds-radius-4)] border border-solid border-[var(--vds-border-default)] bg-[var(--vds-surface-raised)] p-[var(--vds-space-3)] text-[var(--vds-text-primary)]',
        className
      )}
      {...props}
    >
      <div className="flex items-center justify-between">
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled}
          ref={titleRef}
          aria-expanded={view !== 'days'}
          onClick={() => {
            if (view === 'days') changeView('months')
            else if (view === 'months') {
              setYearPage(Math.floor(year / YEAR_PAGE_SIZE) * YEAR_PAGE_SIZE)
              changeView('years')
            } else changeView('days')
          }}
        >
          <span aria-live="polite">{heading}</span>
          <ChevronDown aria-hidden size={14} />
        </Button>
        <div className="flex">
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            aria-label={t(
              view === 'days'
                ? 'calendar.previousMonth'
                : view === 'months'
                  ? 'calendar.previousYear'
                  : 'calendar.previousYears'
            )}
            onClick={() => navigate(-1)}
          >
            <ChevronLeft aria-hidden size={16} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            aria-label={t(
              view === 'days'
                ? 'calendar.nextMonth'
                : view === 'months'
                  ? 'calendar.nextYear'
                  : 'calendar.nextYears'
            )}
            onClick={() => navigate(1)}
          >
            <ChevronRight aria-hidden size={16} />
          </Button>
        </div>
      </div>
      <div className="relative">
        <div
          className={cx('grid gap-[var(--vds-space-3)]', view !== 'days' && 'invisible')}
          aria-hidden={view !== 'days'}
          inert={view !== 'days'}
        >
          <div className="grid grid-cols-7 gap-[var(--vds-space-1)] text-center text-[var(--vds-text-secondary)]">
            {Array.from({ length: WEEK_LENGTH }, (_, index) => (
              <span key={index}>
                {format(dateAt(start.getFullYear(), start.getMonth(), start.getDate() + index), {
                  weekday: 'narrow',
                })}
              </span>
            ))}
          </div>
          <div
            ref={grid}
            role="group"
            aria-label={caption}
            className="grid grid-cols-7 gap-[var(--vds-space-1)]"
          >
            {days.map((date) => (
              <button
                key={dateKey(date)}
                data-date={dateKey(date)}
                type="button"
                disabled={disabled}
                aria-label={format(date, { dateStyle: 'full' })}
                aria-pressed={active(date)}
                aria-current={sameDay(today, date) ? 'date' : undefined}
                className={cx(
                  DAY_CLASS,
                  date.getMonth() !== monthIndex &&
                    !active(date) &&
                    '!text-[var(--vds-text-tertiary)]',
                  active(date) &&
                    '!bg-[var(--vds-brand-bg-default)] !text-[var(--vds-text-on-brand)]'
                )}
                onClick={() => select(date)}
                onKeyDown={(event) => {
                  const offsets: Record<string, number> = {
                    ArrowLeft: -1,
                    ArrowRight: 1,
                    ArrowUp: -WEEK_LENGTH,
                    ArrowDown: WEEK_LENGTH,
                    Home: -date.getDay(),
                    End: WEEK_LENGTH - 1 - date.getDay(),
                  }
                  if (event.key in offsets) {
                    event.preventDefault()
                    moveFocus(
                      dateAt(
                        date.getFullYear(),
                        date.getMonth(),
                        date.getDate() + offsets[event.key]
                      )
                    )
                  } else if (event.key === 'PageUp' || event.key === 'PageDown') {
                    event.preventDefault()
                    const target = dateAt(
                      date.getFullYear(),
                      date.getMonth() + (event.key === 'PageUp' ? -1 : 1),
                      1
                    )
                    const last = dateAt(target.getFullYear(), target.getMonth() + 1, 0).getDate()
                    moveFocus(
                      dateAt(
                        target.getFullYear(),
                        target.getMonth(),
                        Math.min(date.getDate(), last)
                      )
                    )
                  }
                }}
              >
                {date.getDate()}
              </button>
            ))}
          </div>
        </div>
        {view !== 'days' && (
          <div
            role="group"
            aria-label={view === 'months' ? t('calendar.month') : t('calendar.year')}
            className="absolute inset-0 grid grid-cols-3 grid-rows-4 gap-[var(--vds-space-2)]"
          >
            {Array.from(
              { length: view === 'months' ? MONTH_COUNT : YEAR_PAGE_SIZE },
              (_, index) => {
                const option = view === 'months' ? index : yearPage + index
                const isSelected =
                  !!selected &&
                  (view === 'months'
                    ? selected.getFullYear() === year && selected.getMonth() === option
                    : selected.getFullYear() === option)
                const isCurrent =
                  view === 'months'
                    ? today.getFullYear() === year && today.getMonth() === option
                    : today.getFullYear() === option
                return (
                  <button
                    key={option}
                    type="button"
                    disabled={disabled}
                    aria-pressed={isSelected}
                    data-calendar-option={option}
                    className={cx(
                      PICKER_CLASS,
                      isCurrent && '!border-[var(--vds-brand-bg-default)]',
                      isSelected &&
                        '!bg-[var(--vds-brand-bg-default)] !text-[var(--vds-text-on-brand)]'
                    )}
                    onClick={() => {
                      setMonth(
                        dateAt(
                          view === 'months' ? year : option,
                          view === 'months' ? option : monthIndex,
                          1
                        )
                      )
                      changeView(view === 'months' ? 'days' : 'months')
                    }}
                    onKeyDown={(event) => {
                      const offsets: Record<string, number> = {
                        ArrowLeft: -1,
                        ArrowRight: 1,
                        ArrowUp: -3,
                        ArrowDown: 3,
                      }
                      if (event.key in offsets) {
                        event.preventDefault()
                        const buttons =
                          event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                            'button'
                          )
                        buttons?.[(index + offsets[event.key] + MONTH_COUNT) % MONTH_COUNT]?.focus()
                      } else if (event.key === 'Escape') {
                        event.preventDefault()
                        event.stopPropagation()
                        changeView(view === 'years' ? 'months' : 'days')
                      }
                    }}
                  >
                    {view === 'months'
                      ? format(dateAt(year, option, 1), { month: 'short' })
                      : option}
                  </button>
                )
              }
            )}
          </div>
        )}
      </div>
      <div className="flex justify-between">
        <Button variant="ghost" size="sm" disabled={disabled} onClick={() => select(null)}>
          {t('calendar.clear')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled}
          onClick={() => select(dateAt(today.getFullYear(), today.getMonth(), today.getDate()))}
        >
          {t('calendar.today')}
        </Button>
      </div>
    </div>
  )
}
export type CalendarDayButtonProps = ButtonHTMLAttributes<HTMLButtonElement>
export const CalendarDayButton = (props: CalendarDayButtonProps): React.JSX.Element => (
  <button type="button" {...props} />
)
