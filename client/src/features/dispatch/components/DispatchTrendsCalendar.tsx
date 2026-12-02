import { ChevronLeft, ChevronRight } from 'lucide-react'
import {
  resolveDispatchTrendsRetentionMinMs,
  type DispatchTrendsRetentionConfig,
} from '@/features/dispatch/model/trends'
import {
  buildTrendsCalendarMonthGrid,
  DISPATCH_TRENDS_MONTH_LABELS,
  type TrendsCalendarDayCell,
} from '@/features/dispatch/model/trendsRangePicker'

export interface DispatchTrendsCalendarProps {
  displayYear: number
  displayMonth: number
  selectedStartMs: number | null
  selectedEndMs: number | null
  nowMs: number
  retention?: DispatchTrendsRetentionConfig
  onNavigateMonth: (year: number, month: number) => void
  onSelectDay: (dateKey: string) => void
}

const DEFAULT_UNBOUNDED_YEAR_SPAN = 10

function padTwoDigits(value: number): string {
  return String(value).padStart(2, '0')
}

function formatAccessibleDayLabel(cell: TrendsCalendarDayCell): string {
  return `${padTwoDigits(cell.day)}.${padTwoDigits(cell.month + 1)}.${cell.year}`
}

function buildYearOptions(
  displayYear: number,
  minYear: number | null,
  maxYear: number,
): number[] {
  const lowerBound =
    minYear === null
      ? Math.min(displayYear, maxYear - DEFAULT_UNBOUNDED_YEAR_SPAN)
      : Math.min(displayYear, minYear)
  const upperBound = Math.max(displayYear, maxYear)
  const years: number[] = []
  for (let year = lowerBound; year <= upperBound; year += 1) {
    years.push(year)
  }
  return years
}

function isMonthDisabledForYear(
  year: number,
  month: number,
  minAllowedMs: number | null,
  nowMs: number,
): boolean {
  const monthStartMs = new Date(year, month, 1, 0, 0, 0, 0).getTime()
  const monthEndMs = new Date(year, month + 1, 1, 0, 0, 0, 0).getTime() - 1
  if (monthStartMs > nowMs) {
    return true
  }
  return minAllowedMs !== null && monthEndMs < minAllowedMs
}

function clampMonthIntoAvailableBounds(
  year: number,
  targetMonth: number,
  minAllowedMs: number | null,
  nowMs: number,
): number {
  const todayDate = new Date(nowMs)
  let nextMonth = targetMonth

  if (minAllowedMs !== null) {
    const minDate = new Date(minAllowedMs)
    if (year === minDate.getFullYear() && nextMonth < minDate.getMonth()) {
      nextMonth = minDate.getMonth()
    }
  }

  if (year === todayDate.getFullYear() && nextMonth > todayDate.getMonth()) {
    nextMonth = todayDate.getMonth()
  }

  return nextMonth
}

function resolveDayCellClassName(cell: TrendsCalendarDayCell): string {
  const baseClassName =
    'inline-flex h-7 w-full items-center justify-center rounded border text-xs tabular-nums transition'
  const todayRingClassName = cell.isToday ? ' ring-1 ring-inset ring-[#38bdf8]/75' : ''

  if (cell.isDisabled) {
    return `${baseClassName} cursor-not-allowed border-transparent text-[#475569] opacity-40${todayRingClassName}`
  }

  if (cell.isStart || cell.isEnd) {
    return `${baseClassName} border-[#38bdf8] bg-[#0284c7] font-semibold text-white${todayRingClassName}`
  }

  if (cell.isInRange) {
    return `${baseClassName} border-[#164e63] bg-[#164e63]/65 text-[#e0f2fe] hover:border-[#38bdf8]${todayRingClassName}`
  }

  if (!cell.isCurrentMonth) {
    return `${baseClassName} border-transparent text-[#64748b] hover:border-[#38bdf8] hover:bg-[#132238] hover:text-[#e2e8f0]${todayRingClassName}`
  }

  return `${baseClassName} border-transparent text-[#e2e8f0] hover:border-[#38bdf8] hover:bg-[#132238]${todayRingClassName}`
}

/**
 * Renders the localized Russian Monday-first calendar grid with month/year navigation,
 * retention/future day gating, and start/end/in-range/today states.
 */
export function DispatchTrendsCalendar({
  displayYear,
  displayMonth,
  selectedStartMs,
  selectedEndMs,
  nowMs,
  retention,
  onNavigateMonth,
  onSelectDay,
}: DispatchTrendsCalendarProps) {
  const grid = buildTrendsCalendarMonthGrid({
    year: displayYear,
    month: displayMonth,
    selectedStartMs,
    selectedEndMs,
    nowMs,
    retention,
  })
  const minAllowedMs = resolveDispatchTrendsRetentionMinMs(nowMs, retention)
  const yearOptions = buildYearOptions(grid.year, grid.minYear, grid.maxYear)

  function handlePrevMonth() {
    if (!grid.canGoPrevMonth) {
      return
    }
    if (grid.month === 0) {
      onNavigateMonth(grid.year - 1, 11)
      return
    }
    onNavigateMonth(grid.year, grid.month - 1)
  }

  function handleNextMonth() {
    if (!grid.canGoNextMonth) {
      return
    }
    if (grid.month === 11) {
      onNavigateMonth(grid.year + 1, 0)
      return
    }
    onNavigateMonth(grid.year, grid.month + 1)
  }

  function handleYearChange(nextYearValue: string) {
    const nextYear = Number(nextYearValue)
    if (!Number.isInteger(nextYear)) {
      return
    }
    const clampedMonth = clampMonthIntoAvailableBounds(nextYear, grid.month, minAllowedMs, nowMs)
    onNavigateMonth(nextYear, clampedMonth)
  }

  function handleMonthChange(nextMonthValue: string) {
    const nextMonth = Number(nextMonthValue)
    if (!Number.isInteger(nextMonth) || nextMonth < 0 || nextMonth > 11) {
      return
    }
    onNavigateMonth(grid.year, nextMonth)
  }

  return (
    <div
      data-testid="dispatch-trends-calendar"
      className="flex flex-col gap-2 rounded border border-[#1f2a3d] bg-[#08111f] p-2"
    >
      <div className="flex items-center justify-between gap-1.5">
        <button
          type="button"
          data-testid="dispatch-trends-calendar-prev-month"
          aria-label="Предыдущий месяц"
          disabled={!grid.canGoPrevMonth}
          onClick={handlePrevMonth}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded border border-[#334155] bg-[#0f1929] text-[#cbd5e1] transition hover:border-[#38bdf8] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronLeft size={14} aria-hidden="true" />
        </button>

        <div className="flex min-w-0 flex-1 items-center justify-center gap-1.5">
          <select
            aria-label="Месяц"
            data-testid="dispatch-trends-calendar-month-select"
            value={grid.month}
            onChange={(event) => handleMonthChange(event.target.value)}
            className="h-7 min-w-0 rounded border border-[#334155] bg-[#0f1929] px-1.5 text-xs text-white focus:border-[#38bdf8] focus:outline-none"
          >
            {DISPATCH_TRENDS_MONTH_LABELS.map((label, monthIndex) => (
              <option
                key={label}
                value={monthIndex}
                disabled={isMonthDisabledForYear(grid.year, monthIndex, minAllowedMs, nowMs)}
              >
                {label}
              </option>
            ))}
          </select>

          <select
            aria-label="Год"
            data-testid="dispatch-trends-calendar-year-select"
            value={grid.year}
            onChange={(event) => handleYearChange(event.target.value)}
            className="h-7 rounded border border-[#334155] bg-[#0f1929] px-1.5 text-xs text-white tabular-nums focus:border-[#38bdf8] focus:outline-none"
          >
            {yearOptions.map((yearOption) => (
              <option
                key={yearOption}
                value={yearOption}
                disabled={
                  yearOption > grid.maxYear ||
                  (grid.minYear !== null && yearOption < grid.minYear)
                }
              >
                {yearOption}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          data-testid="dispatch-trends-calendar-next-month"
          aria-label="Следующий месяц"
          disabled={!grid.canGoNextMonth}
          onClick={handleNextMonth}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded border border-[#334155] bg-[#0f1929] text-[#cbd5e1] transition hover:border-[#38bdf8] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </div>

      <div role="grid" aria-label="Календарь диапазона" className="flex flex-col gap-1">
        <div role="row" className="grid grid-cols-7 gap-1">
          {grid.weekdayLabels.map((weekday) => (
            <div
              key={weekday}
              role="columnheader"
              className="text-center text-[10px] font-semibold uppercase tracking-wide text-[#94a3b8]"
            >
              {weekday}
            </div>
          ))}
        </div>

        {grid.weeks.map((week, rowIndex) => (
          <div key={week[0]?.dateKey ?? rowIndex} role="row" className="grid grid-cols-7 gap-1">
            {week.map((cell) => (
              <div key={cell.dateKey} role="gridcell">
                <button
                  type="button"
                  data-testid={`dispatch-trends-calendar-day-${cell.dateKey}`}
                  data-date-key={cell.dateKey}
                  data-in-month={cell.isCurrentMonth ? 'true' : 'false'}
                  data-selected-start={cell.isStart ? 'true' : undefined}
                  data-selected-end={cell.isEnd ? 'true' : undefined}
                  data-in-range={cell.isInRange ? 'true' : undefined}
                  aria-label={formatAccessibleDayLabel(cell)}
                  aria-pressed={cell.isStart || cell.isEnd}
                  aria-current={cell.isToday ? 'date' : undefined}
                  disabled={cell.isDisabled}
                  onClick={() => onSelectDay(cell.dateKey)}
                  className={resolveDayCellClassName(cell)}
                >
                  {cell.day}
                </button>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
