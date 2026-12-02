import {
  DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
  DISPATCH_TRENDS_PRESET_DURATIONS_MS,
  formatDispatchTrendsLocalInput,
  parseDispatchTrendsLocalInput,
  resolveDispatchTrendsRetentionMinMs,
  type DispatchTrendsRetentionConfig,
  type DispatchTrendsViewportWindow,
} from '@/features/dispatch/model/trends'

export interface ClampTrendsDraftParams {
  startMs: number
  endMs: number
  nowMs?: number
  retention?: DispatchTrendsRetentionConfig
}

export interface ValidateTrendsDraftParams {
  startText: string
  endText: string
  nowMs?: number
  retention?: DispatchTrendsRetentionConfig
}

export type TrendsDraftValidationErrorReason =
  | 'invalid-format'
  | 'inverted-range'
  | 'min-span'
  | 'future-end'
  | 'before-retention'

export type TrendsDraftValidationResult =
  | {
      ok: true
      viewStart: number
      viewEnd: number
      normalizedStartText: string
      normalizedEndText: string
    }
  | {
      ok: false
      reason: TrendsDraftValidationErrorReason
      message: string
      canClamp: boolean
      earliestAvailableMs: number | null
      earliestAvailableText: string | null
      clampedWindow: DispatchTrendsViewportWindow | null
    }

export type TrendsCalendarShortcut = 'today' | 'yesterday'

export interface CreateTrendsCalendarShortcutParams {
  shortcut: TrendsCalendarShortcut
  nowMs?: number
  retention?: DispatchTrendsRetentionConfig
}

export type TrendsCalendarShortcutResult =
  | {
      available: true
      viewStart: number
      viewEnd: number
    }
  | {
      available: false
      viewStart: null
      viewEnd: null
    }

export type TrendsStepDirection = 'backward' | 'forward'

export interface TrendsStepParams {
  viewStart: number
  viewEnd: number
  nowMs?: number
  retention?: DispatchTrendsRetentionConfig
  followLive?: boolean
}

export interface TrendsStepAvailability {
  canStepBackward: boolean
  canStepForward: boolean
  minAllowedMs: number | null
  edgeToleranceMs: number
}

export interface StepTrendsWindowParams extends TrendsStepParams {
  direction: TrendsStepDirection
}

export interface BuildTrendsCalendarMonthGridParams {
  year: number
  month: number
  selectedStartMs?: number | null
  selectedEndMs?: number | null
  nowMs?: number
  retention?: DispatchTrendsRetentionConfig
}

export interface TrendsCalendarDayCell {
  dateKey: string
  year: number
  month: number
  day: number
  weekdayIndex: number
  isCurrentMonth: boolean
  isToday: boolean
  isFuture: boolean
  isBeforeRetention: boolean
  isDisabled: boolean
  isStart: boolean
  isEnd: boolean
  isInRange: boolean
}

export interface TrendsCalendarMonthGrid {
  year: number
  month: number
  weekdayLabels: readonly string[]
  days: TrendsCalendarDayCell[]
  weeks: TrendsCalendarDayCell[][]
  canGoPrevMonth: boolean
  canGoNextMonth: boolean
  minYear: number | null
  maxYear: number
}

export interface ApplyTrendsCalendarDayClickParams {
  clickedDateKey: string
  startText: string
  endText: string
  pendingStartDateKey: string | null
}

export interface ApplyTrendsCalendarDayClickResult {
  startText: string
  endText: string
  pendingStartDateKey: string | null
  startDateKey: string
  endDateKey: string
}

export const DISPATCH_TRENDS_WEEKDAY_LABELS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'] as const

export const DISPATCH_TRENDS_MONTH_LABELS = [
  'Январь',
  'Февраль',
  'Март',
  'Апрель',
  'Май',
  'Июнь',
  'Июль',
  'Август',
  'Сентябрь',
  'Октябрь',
  'Ноябрь',
  'Декабрь',
] as const

const MAX_FORWARD_EDGE_TOLERANCE_MS = 1_000
const CALENDAR_WEEK_COUNT = 6
const CALENDAR_DAYS_PER_WEEK = 7
const SPACE_YMD_PATTERN = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})(?::(\d{2}))?$/
const ISO_YMD_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,3}))?(?:([Zz])|([+-])(\d{2}):(\d{2}))?$/
const DOT_DMY_PATTERN = /^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?$/
const DATE_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const TRAILING_HMS_PATTERN = /(?:^|[\sT])(\d{2}):(\d{2})(?::(\d{2}))?$/
const MERIDIEM_PATTERN = /\b(?:am|pm)\b/i

function padTwoDigits(value: number): string {
  return String(value).padStart(2, '0')
}

function formatTimeHms(date: Date): string {
  return [
    padTwoDigits(date.getHours()),
    padTwoDigits(date.getMinutes()),
    padTwoDigits(date.getSeconds()),
  ].join(':')
}

function formatDayMonth(date: Date, includeYear: boolean): string {
  const base = `${padTwoDigits(date.getDate())}.${padTwoDigits(date.getMonth() + 1)}`
  return includeYear ? `${base}.${date.getFullYear()}` : base
}

/**
 * Formats a compact 24-hour local interval label for the range trigger button,
 * omitting the repeated date on same-day spans and showing years across years.
 */
export function formatDispatchTrendsRangeLabel(startMs: number, endMs: number): string {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return ''
  }

  const low = Math.min(startMs, endMs)
  const high = Math.max(startMs, endMs)
  const startDate = new Date(low)
  const endDate = new Date(high)

  const sameYear = startDate.getFullYear() === endDate.getFullYear()
  const sameMonth = sameYear && startDate.getMonth() === endDate.getMonth()
  const sameDay = sameMonth && startDate.getDate() === endDate.getDate()

  if (sameDay) {
    return `${formatDayMonth(startDate, false)} ${formatTimeHms(startDate)} — ${formatTimeHms(endDate)}`
  }

  const includeYear = !sameYear
  return `${formatDayMonth(startDate, includeYear)} ${formatTimeHms(startDate)} — ${formatDayMonth(endDate, includeYear)} ${formatTimeHms(endDate)}`
}

function buildValidatedUtcTimestamp(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  millis: number,
  offsetMinutes: number,
): number | null {
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null
  }

  const utcProbe = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millis))
  if (
    utcProbe.getUTCFullYear() !== year ||
    utcProbe.getUTCMonth() !== month - 1 ||
    utcProbe.getUTCDate() !== day ||
    utcProbe.getUTCHours() !== hour ||
    utcProbe.getUTCMinutes() !== minute ||
    utcProbe.getUTCSeconds() !== second
  ) {
    return null
  }

  return utcProbe.getTime() - offsetMinutes * 60 * 1_000
}

/**
 * Parses `YYYY-MM-DD HH:mm[:ss]`, ISO `YYYY-MM-DDTHH:mm[:ss]`, or `DD.MM.YYYY HH:mm[:ss]`
 * while strictly rejecting AM/PM markers and invalid calendar dates or clock times.
 */
export function parseDispatchTrendsFlexibleInput(value: string): number | null {
  const trimmed = value.trim()
  if (!trimmed || MERIDIEM_PATTERN.test(trimmed)) {
    return null
  }

  const spaceMatch = SPACE_YMD_PATTERN.exec(trimmed)
  if (spaceMatch) {
    return parseDispatchTrendsLocalInput(
      `${spaceMatch[1]}-${spaceMatch[2]}-${spaceMatch[3]} ${spaceMatch[4]}:${spaceMatch[5]}:${spaceMatch[6] ?? '00'}`,
    )
  }

  const dotMatch = DOT_DMY_PATTERN.exec(trimmed)
  if (dotMatch) {
    return parseDispatchTrendsLocalInput(
      `${dotMatch[3]}-${dotMatch[2]}-${dotMatch[1]} ${dotMatch[4]}:${dotMatch[5]}:${dotMatch[6] ?? '00'}`,
    )
  }

  const isoMatch = ISO_YMD_PATTERN.exec(trimmed)
  if (!isoMatch) {
    return null
  }

  const hasZone = Boolean(isoMatch[8] || isoMatch[9])
  if (!hasZone) {
    const baseMs = parseDispatchTrendsLocalInput(
      `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]} ${isoMatch[4]}:${isoMatch[5]}:${isoMatch[6] ?? '00'}`,
    )
    if (baseMs === null) {
      return null
    }
    const millis = isoMatch[7] ? Number(isoMatch[7].padEnd(3, '0')) : 0
    return baseMs + millis
  }

  let offsetMinutes = 0
  if (isoMatch[9]) {
    const offsetHours = Number(isoMatch[10])
    const offsetMins = Number(isoMatch[11])
    if (offsetHours > 23 || offsetMins > 59) {
      return null
    }
    const sign = isoMatch[9] === '-' ? -1 : 1
    offsetMinutes = sign * (offsetHours * 60 + offsetMins)
  }

  const millis = isoMatch[7] ? Number(isoMatch[7].padEnd(3, '0')) : 0
  return buildValidatedUtcTimestamp(
    Number(isoMatch[1]),
    Number(isoMatch[2]),
    Number(isoMatch[3]),
    Number(isoMatch[4]),
    Number(isoMatch[5]),
    isoMatch[6] === undefined ? 0 : Number(isoMatch[6]),
    millis,
    offsetMinutes,
  )
}

function resolveEffectiveClampMinMs(safeNowMs: number, minAllowed: number | null): number | null {
  if (minAllowed === null) {
    return null
  }

  // Round up to the next whole second so displayed HH:mm:ss bounds cannot fail re-submission
  // unless rounding would leave less than DISPATCH_TRENDS_MIN_VIEW_SPAN_MS before nowMs.
  const roundedMinMs = Math.ceil(minAllowed / 1_000) * 1_000
  return safeNowMs - roundedMinMs >= DISPATCH_TRENDS_MIN_VIEW_SPAN_MS ? roundedMinMs : minAllowed
}

/**
 * Clamps draft bounds into `[effectiveMinMs, nowMs]` while preserving span up to available
 * retention, rounding the lower bound to a sub-second-safe whole second, and enforcing
 * DISPATCH_TRENDS_MIN_VIEW_SPAN_MS.
 */
export function clampDraftToRetentionAtNow({
  startMs,
  endMs,
  nowMs = Date.now(),
  retention,
}: ClampTrendsDraftParams): DispatchTrendsViewportWindow {
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now()
  const minAllowed = resolveDispatchTrendsRetentionMinMs(safeNowMs, retention)
  const effectiveMinMs = resolveEffectiveClampMinMs(safeNowMs, minAllowed)

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    const fallbackStart = safeNowMs - DISPATCH_TRENDS_PRESET_DURATIONS_MS['1h']
    return {
      viewStart:
        effectiveMinMs === null
          ? fallbackStart
          : Math.min(safeNowMs, Math.max(effectiveMinMs, fallbackStart)),
      viewEnd: safeNowMs,
    }
  }

  const orderedStart = Math.min(startMs, endMs)
  const orderedEnd = Math.max(startMs, endMs)
  const maxAvailableSpan =
    effectiveMinMs === null ? Infinity : Math.max(0, safeNowMs - effectiveMinMs)
  const minSpan =
    effectiveMinMs === null
      ? DISPATCH_TRENDS_MIN_VIEW_SPAN_MS
      : Math.min(maxAvailableSpan, DISPATCH_TRENDS_MIN_VIEW_SPAN_MS)
  const targetSpan = Math.min(maxAvailableSpan, Math.max(minSpan, orderedEnd - orderedStart))

  let start = orderedStart
  let end = orderedStart + targetSpan

  if (effectiveMinMs !== null && start < effectiveMinMs) {
    start = effectiveMinMs
    end = Math.min(safeNowMs, effectiveMinMs + targetSpan)
  }

  if (end > safeNowMs) {
    end = safeNowMs
    const candidateStart = safeNowMs - targetSpan
    start = effectiveMinMs === null ? candidateStart : Math.max(effectiveMinMs, candidateStart)
  }

  return {
    viewStart: Math.round(start),
    viewEnd: Math.round(end),
  }
}

function buildDraftError(
  reason: TrendsDraftValidationErrorReason,
  message: string,
  extra: Partial<Extract<TrendsDraftValidationResult, { ok: false }>> = {},
): Extract<TrendsDraftValidationResult, { ok: false }> {
  return {
    ok: false,
    reason,
    message,
    canClamp: false,
    earliestAvailableMs: null,
    earliestAvailableText: null,
    clampedWindow: null,
    ...extra,
  }
}

/**
 * Validates custom range draft inputs against format, ordering, future, and retention rules,
 * providing whole-second-rounded earliest timestamp hints and clamped fallback bounds.
 */
export function validateAndClampTrendsDraft({
  startText,
  endText,
  nowMs = Date.now(),
  retention,
}: ValidateTrendsDraftParams): TrendsDraftValidationResult {
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now()
  const startMs = parseDispatchTrendsFlexibleInput(startText)
  const endMs = parseDispatchTrendsFlexibleInput(endText)

  if (startMs === null || endMs === null) {
    return buildDraftError(
      'invalid-format',
      'Введите даты в формате YYYY-MM-DD HH:mm[:ss] или DD.MM.YYYY HH:mm[:ss].',
    )
  }

  if (startMs >= endMs) {
    return buildDraftError('inverted-range', 'Дата начала должна быть раньше даты окончания.')
  }

  if (endMs - startMs < DISPATCH_TRENDS_MIN_VIEW_SPAN_MS) {
    return buildDraftError('min-span', 'Минимальный интервал должен быть не менее 1 секунды.')
  }

  const minAllowed = resolveDispatchTrendsRetentionMinMs(safeNowMs, retention)
  if (minAllowed !== null && startMs < minAllowed) {
    const earliestAvailableMs = Math.ceil(minAllowed / 1_000) * 1_000
    const earliestAvailableText = formatDispatchTrendsLocalInput(earliestAvailableMs)
    const clampedWindow = clampDraftToRetentionAtNow({
      startMs,
      endMs,
      nowMs: safeNowMs,
      retention,
    })
    const canClamp =
      clampedWindow.viewEnd - clampedWindow.viewStart >= DISPATCH_TRENDS_MIN_VIEW_SPAN_MS

    return buildDraftError(
      'before-retention',
      `Данные доступны не ранее ${earliestAvailableText}.`,
      {
        canClamp,
        earliestAvailableMs,
        earliestAvailableText,
        clampedWindow,
      },
    )
  }

  if (endMs > safeNowMs) {
    return buildDraftError('future-end', 'Дата окончания не может быть позже текущего времени.')
  }

  return {
    ok: true,
    viewStart: startMs,
    viewEnd: endMs,
    normalizedStartText: formatDispatchTrendsLocalInput(startMs),
    normalizedEndText: formatDispatchTrendsLocalInput(endMs),
  }
}

/**
 * Computes `Сегодня` (`00:00:00..now`) or `Вчера` (`00:00:00..23:59:59`) bounds clipped to
 * active retention and marks the shortcut unavailable when clipped span < DISPATCH_TRENDS_MIN_VIEW_SPAN_MS.
 */
export function createTrendsCalendarShortcutRange({
  shortcut,
  nowMs = Date.now(),
  retention,
}: CreateTrendsCalendarShortcutParams): TrendsCalendarShortcutResult {
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now()
  const nowDate = new Date(safeNowMs)
  const minAllowed = resolveDispatchTrendsRetentionMinMs(safeNowMs, retention)

  const dayOffset = shortcut === 'today' ? 0 : -1
  const rawStart = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate() + dayOffset,
    0,
    0,
    0,
    0,
  ).getTime()
  const rawEnd =
    shortcut === 'today'
      ? safeNowMs
      : new Date(
          nowDate.getFullYear(),
          nowDate.getMonth(),
          nowDate.getDate() - 1,
          23,
          59,
          59,
          0,
        ).getTime()

  const clippedStart = minAllowed === null ? rawStart : Math.max(rawStart, minAllowed)
  const clippedEnd = Math.min(safeNowMs, rawEnd)

  if (clippedEnd - clippedStart < DISPATCH_TRENDS_MIN_VIEW_SPAN_MS) {
    return {
      available: false,
      viewStart: null,
      viewEnd: null,
    }
  }

  return {
    available: true,
    viewStart: clippedStart,
    viewEnd: clippedEnd,
  }
}

interface ResolvedStepContext {
  safeNowMs: number
  minAllowedMs: number | null
  rawStart: number
  rawEnd: number
  span: number
  edgeToleranceMs: number
  canStepBackward: boolean
  canStepForward: boolean
  isFiniteWindow: boolean
}

function resolveStepContext({
  viewStart,
  viewEnd,
  nowMs = Date.now(),
  retention,
  followLive = false,
}: TrendsStepParams): ResolvedStepContext {
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now()
  const minAllowedMs = resolveDispatchTrendsRetentionMinMs(safeNowMs, retention)

  if (!Number.isFinite(viewStart) || !Number.isFinite(viewEnd)) {
    return {
      safeNowMs,
      minAllowedMs,
      rawStart: safeNowMs,
      rawEnd: safeNowMs,
      span: 0,
      edgeToleranceMs: 1,
      canStepBackward: false,
      canStepForward: false,
      isFiniteWindow: false,
    }
  }

  const rawStart = Math.min(viewStart, viewEnd)
  const rawEnd = Math.max(viewStart, viewEnd)
  const rawSpan = rawEnd - rawStart
  const baseSpan = rawSpan > 0 ? rawSpan : DISPATCH_TRENDS_MIN_VIEW_SPAN_MS
  const maxAvailableSpan = minAllowedMs === null ? Infinity : Math.max(0, safeNowMs - minAllowedMs)
  const span = minAllowedMs === null ? baseSpan : Math.min(baseSpan, maxAvailableSpan)
  const edgeToleranceMs = Math.min(
    MAX_FORWARD_EDGE_TOLERANCE_MS,
    Math.max(1, Math.floor(span / 2)),
  )

  return {
    safeNowMs,
    minAllowedMs,
    rawStart,
    rawEnd,
    span,
    edgeToleranceMs,
    canStepBackward: span > 0 && (minAllowedMs === null || rawStart > minAllowedMs),
    canStepForward: span > 0 && !followLive && rawEnd < safeNowMs - edgeToleranceMs,
    isFiniteWindow: true,
  }
}

/**
 * Evaluates whether backward (`◀`) and forward (`▶`) window steppers are enabled at `nowMs`.
 */
export function getTrendsStepAvailability(params: TrendsStepParams): TrendsStepAvailability {
  const context = resolveStepContext(params)
  return {
    canStepBackward: context.canStepBackward,
    canStepForward: context.canStepForward,
    minAllowedMs: context.minAllowedMs,
    edgeToleranceMs: context.edgeToleranceMs,
  }
}

function clampStepWindowToBounds(
  rawStart: number,
  rawEnd: number,
  span: number,
  safeNowMs: number,
  minAllowedMs: number | null,
): DispatchTrendsViewportWindow {
  if (minAllowedMs !== null && rawStart < minAllowedMs) {
    const viewStart = Math.min(safeNowMs, minAllowedMs)
    return {
      viewStart,
      viewEnd: Math.min(safeNowMs, viewStart + span),
    }
  }

  if (rawEnd > safeNowMs) {
    const rawCandidateStart = safeNowMs - span
    const clampedStart =
      minAllowedMs === null ? rawCandidateStart : Math.max(minAllowedMs, rawCandidateStart)
    return {
      viewStart: Math.min(safeNowMs, clampedStart),
      viewEnd: safeNowMs,
    }
  }

  return {
    viewStart: rawStart,
    viewEnd: rawEnd,
  }
}

/**
 * Shifts `[viewStart, viewEnd]` backward or forward by its active span, executing partial steps
 * right up to `minAllowed` or `nowMs` while preserving window duration.
 */
export function stepTrendsWindow({
  direction,
  ...params
}: StepTrendsWindowParams): DispatchTrendsViewportWindow {
  const context = resolveStepContext(params)
  if (!context.isFiniteWindow) {
    return clampDraftToRetentionAtNow({
      startMs: params.viewStart,
      endMs: params.viewEnd,
      nowMs: context.safeNowMs,
      retention: params.retention,
    })
  }

  const { safeNowMs, minAllowedMs, rawStart, rawEnd, span, canStepBackward, canStepForward } =
    context

  if (direction === 'backward') {
    if (!canStepBackward) {
      return clampStepWindowToBounds(rawStart, rawEnd, span, safeNowMs, minAllowedMs)
    }

    const rawNextStart = rawStart - span
    const maxNextStart =
      minAllowedMs === null ? safeNowMs - span : Math.max(minAllowedMs, safeNowMs - span)
    const boundedStart = Math.min(maxNextStart, rawNextStart)
    const nextStart = minAllowedMs === null ? boundedStart : Math.max(minAllowedMs, boundedStart)
    const nextEnd = Math.min(safeNowMs, nextStart + span)
    return {
      viewStart: Math.min(nextEnd, nextStart),
      viewEnd: nextEnd,
    }
  }

  if (!canStepForward) {
    return clampStepWindowToBounds(rawStart, rawEnd, span, safeNowMs, minAllowedMs)
  }

  // Ensure stale windows that drifted before minAllowedMs still step into [minAllowedMs, safeNowMs]
  // with preserved span instead of inverting or shrinking.
  const minNextEnd =
    minAllowedMs === null ? rawEnd + span : Math.min(safeNowMs, minAllowedMs + span)
  const nextEnd = Math.min(safeNowMs, Math.max(minNextEnd, rawEnd + span))
  const rawNextStart = nextEnd - span
  const nextStart = minAllowedMs === null ? rawNextStart : Math.max(minAllowedMs, rawNextStart)
  return {
    viewStart: Math.min(nextEnd, nextStart),
    viewEnd: nextEnd,
  }
}

function formatDateKeyParts(year: number, monthIndex: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${padTwoDigits(monthIndex + 1)}-${padTwoDigits(day)}`
}

function formatLocalDateKey(date: Date): string {
  return formatDateKeyParts(date.getFullYear(), date.getMonth(), date.getDate())
}

function parseDateKey(dateKey: string): { year: number; month: number; day: number } | null {
  const match = DATE_KEY_PATTERN.exec(dateKey.trim())
  if (!match) {
    return null
  }

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const probe = new Date(year, month - 1, day, 0, 0, 0, 0)

  if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== day) {
    return null
  }

  return { year, month: month - 1, day }
}

function extractPreservedTimeHms(text: string, fallbackHms: string): string {
  const parsedMs = parseDispatchTrendsFlexibleInput(text)
  if (parsedMs !== null) {
    return formatTimeHms(new Date(parsedMs))
  }

  const trimmed = text.trim()
  if (!MERIDIEM_PATTERN.test(trimmed)) {
    const timeMatch = TRAILING_HMS_PATTERN.exec(trimmed)
    if (timeMatch) {
      const hour = Number(timeMatch[1])
      const minute = Number(timeMatch[2])
      const second = timeMatch[3] === undefined ? 0 : Number(timeMatch[3])
      if (hour <= 23 && minute <= 59 && second <= 59) {
        return `${padTwoDigits(hour)}:${padTwoDigits(minute)}:${padTwoDigits(second)}`
      }
    }
  }

  return fallbackHms
}

/**
 * Builds a 6x7 Monday-first local calendar grid for the requested month/year with retention,
 * future-date, today, and selected range states.
 */
export function buildTrendsCalendarMonthGrid({
  year,
  month,
  selectedStartMs = null,
  selectedEndMs = null,
  nowMs = Date.now(),
  retention,
}: BuildTrendsCalendarMonthGridParams): TrendsCalendarMonthGrid {
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now()
  const todayDate = new Date(safeNowMs)
  const safeYear = Number.isFinite(year) ? Math.trunc(year) : todayDate.getFullYear()
  const safeMonth = Number.isFinite(month) ? Math.trunc(month) : todayDate.getMonth()
  const monthAnchor = new Date(safeYear, safeMonth, 1, 0, 0, 0, 0)
  const normalizedYear = monthAnchor.getFullYear()
  const normalizedMonth = monthAnchor.getMonth()

  const minAllowedMs = resolveDispatchTrendsRetentionMinMs(safeNowMs, retention)
  const todayStartMs = new Date(
    todayDate.getFullYear(),
    todayDate.getMonth(),
    todayDate.getDate(),
    0,
    0,
    0,
    0,
  ).getTime()
  const todayKey = formatLocalDateKey(todayDate)

  const selectedStartKey =
    typeof selectedStartMs === 'number' && Number.isFinite(selectedStartMs)
      ? formatLocalDateKey(new Date(selectedStartMs))
      : null
  const selectedEndKey =
    typeof selectedEndMs === 'number' && Number.isFinite(selectedEndMs)
      ? formatLocalDateKey(new Date(selectedEndMs))
      : null

  const lowKey =
    selectedStartKey !== null && selectedEndKey !== null
      ? selectedStartKey <= selectedEndKey
        ? selectedStartKey
        : selectedEndKey
      : null
  const highKey =
    selectedStartKey !== null && selectedEndKey !== null
      ? selectedStartKey <= selectedEndKey
        ? selectedEndKey
        : selectedStartKey
      : null

  const mondayFirstOffset = (monthAnchor.getDay() + 6) % CALENDAR_DAYS_PER_WEEK
  const totalCells = CALENDAR_WEEK_COUNT * CALENDAR_DAYS_PER_WEEK
  const days: TrendsCalendarDayCell[] = []

  for (let index = 0; index < totalCells; index += 1) {
    const cellDate = new Date(
      normalizedYear,
      normalizedMonth,
      1 - mondayFirstOffset + index,
      0,
      0,
      0,
      0,
    )
    const cellYear = cellDate.getFullYear()
    const cellMonth = cellDate.getMonth()
    const cellDay = cellDate.getDate()
    const dayStartMs = cellDate.getTime()
    const dayEndMs = new Date(cellYear, cellMonth, cellDay + 1, 0, 0, 0, 0).getTime() - 1
    const dateKey = formatLocalDateKey(cellDate)
    const isFuture = dayStartMs > todayStartMs
    const isBeforeRetention = minAllowedMs !== null && dayEndMs < minAllowedMs

    days.push({
      dateKey,
      year: cellYear,
      month: cellMonth,
      day: cellDay,
      weekdayIndex: index % CALENDAR_DAYS_PER_WEEK,
      isCurrentMonth: cellYear === normalizedYear && cellMonth === normalizedMonth,
      isToday: dateKey === todayKey,
      isFuture,
      isBeforeRetention,
      isDisabled: isFuture || isBeforeRetention,
      isStart:
        lowKey !== null
          ? dateKey === lowKey
          : selectedStartKey !== null && dateKey === selectedStartKey,
      isEnd:
        highKey !== null
          ? dateKey === highKey
          : selectedEndKey !== null && dateKey === selectedEndKey,
      isInRange: lowKey !== null && highKey !== null && dateKey > lowKey && dateKey < highKey,
    })
  }

  const weeks: TrendsCalendarDayCell[][] = []
  for (let row = 0; row < CALENDAR_WEEK_COUNT; row += 1) {
    const offset = row * CALENDAR_DAYS_PER_WEEK
    weeks.push(days.slice(offset, offset + CALENDAR_DAYS_PER_WEEK))
  }

  const prevMonthEndMs = monthAnchor.getTime() - 1
  const nextMonthStartMs = new Date(normalizedYear, normalizedMonth + 1, 1, 0, 0, 0, 0).getTime()

  return {
    year: normalizedYear,
    month: normalizedMonth,
    weekdayLabels: DISPATCH_TRENDS_WEEKDAY_LABELS,
    days,
    weeks,
    canGoPrevMonth: minAllowedMs === null || prevMonthEndMs >= minAllowedMs,
    canGoNextMonth: nextMonthStartMs <= todayStartMs,
    minYear: minAllowedMs === null ? null : new Date(minAllowedMs).getFullYear(),
    maxYear: todayDate.getFullYear(),
  }
}

/**
 * Applies a two-click calendar day selection (supporting reversed clicks and single-day
 * double-clicks) while replacing only `YYYY-MM-DD` and preserving each bound's `HH:mm:ss`.
 */
export function applyTrendsCalendarDayClick({
  clickedDateKey,
  startText,
  endText,
  pendingStartDateKey,
}: ApplyTrendsCalendarDayClickParams): ApplyTrendsCalendarDayClickResult {
  const parsedClick = parseDateKey(clickedDateKey)
  if (!parsedClick) {
    const parsedStart = parseDispatchTrendsFlexibleInput(startText)
    const parsedEnd = parseDispatchTrendsFlexibleInput(endText)
    return {
      startText,
      endText,
      pendingStartDateKey,
      startDateKey: parsedStart === null ? '' : formatLocalDateKey(new Date(parsedStart)),
      endDateKey: parsedEnd === null ? '' : formatLocalDateKey(new Date(parsedEnd)),
    }
  }

  const canonicalClickedKey = formatDateKeyParts(
    parsedClick.year,
    parsedClick.month,
    parsedClick.day,
  )
  const startHms = extractPreservedTimeHms(startText, '00:00:00')
  const endHms = extractPreservedTimeHms(endText, '23:59:59')
  const parsedPending =
    pendingStartDateKey !== null ? parseDateKey(pendingStartDateKey) : null

  let startDateKey: string
  let endDateKey: string
  let nextPending: string | null

  if (!parsedPending) {
    startDateKey = canonicalClickedKey
    endDateKey = canonicalClickedKey
    nextPending = canonicalClickedKey
  } else {
    const canonicalPendingKey = formatDateKeyParts(
      parsedPending.year,
      parsedPending.month,
      parsedPending.day,
    )
    if (canonicalPendingKey <= canonicalClickedKey) {
      startDateKey = canonicalPendingKey
      endDateKey = canonicalClickedKey
    } else {
      startDateKey = canonicalClickedKey
      endDateKey = canonicalPendingKey
    }
    nextPending = null
  }

  return {
    startText: `${startDateKey} ${startHms}`,
    endText: `${endDateKey} ${endHms}`,
    pendingStartDateKey: nextPending,
    startDateKey,
    endDateKey,
  }
}
