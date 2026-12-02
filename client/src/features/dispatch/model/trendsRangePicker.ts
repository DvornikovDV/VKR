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

const SPACE_YMD_PATTERN = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})(?::(\d{2}))?$/
const ISO_YMD_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,3}))?(?:([Zz])|([+-])(\d{2}):(\d{2}))?$/
const DOT_DMY_PATTERN = /^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?$/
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
