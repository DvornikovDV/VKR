import { describe, expect, it } from 'vitest'
import {
  DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
  DISPATCH_TRENDS_RETENTION_MS,
  formatDispatchTrendsLocalInput,
} from '@/features/dispatch/model/trends'
import {
  clampDraftToRetentionAtNow,
  formatDispatchTrendsRangeLabel,
  parseDispatchTrendsFlexibleInput,
  validateAndClampTrendsDraft,
} from '@/features/dispatch/model/trendsRangePicker'

describe('dispatch trends range picker pure helpers', () => {
  it('formats compact 24-hour labels for same-day, cross-day, and cross-year intervals', () => {
    const sameDayStart = new Date(2026, 11, 1, 12, 0, 0).getTime()
    const sameDayEnd = new Date(2026, 11, 1, 14, 30, 0).getTime()
    expect(formatDispatchTrendsRangeLabel(sameDayStart, sameDayEnd)).toBe(
      '01.12 12:00:00 — 14:30:00',
    )

    const afternoonStart = new Date(2026, 11, 1, 13, 5, 9).getTime()
    const eveningEnd = new Date(2026, 11, 1, 23, 59, 59).getTime()
    const afternoonLabel = formatDispatchTrendsRangeLabel(afternoonStart, eveningEnd)
    expect(afternoonLabel).toBe('01.12 13:05:09 — 23:59:59')
    expect(afternoonLabel).not.toMatch(/\bAM\b|\bPM\b/i)

    const crossDayStart = new Date(2026, 10, 29, 10, 0, 0).getTime()
    const crossDayEnd = new Date(2026, 11, 1, 15, 48, 0).getTime()
    expect(formatDispatchTrendsRangeLabel(crossDayStart, crossDayEnd)).toBe(
      '29.11 10:00:00 — 01.12 15:48:00',
    )

    const crossYearStart = new Date(2025, 11, 31, 22, 0, 0).getTime()
    const crossYearEnd = new Date(2026, 0, 1, 2, 0, 0).getTime()
    expect(formatDispatchTrendsRangeLabel(crossYearStart, crossYearEnd)).toBe(
      '31.12.2025 22:00:00 — 01.01.2026 02:00:00',
    )

    expect(formatDispatchTrendsRangeLabel(Number.NaN, sameDayEnd)).toBe('')
  })

  it('parses YYYY-MM-DD HH:mm[:ss], ISO T, and DD.MM.YYYY HH:mm[:ss] while rejecting AM/PM and invalid calendar values', () => {
    const expectedNoSec = new Date(2026, 11, 1, 14, 30, 0).getTime()
    const expectedWithSec = new Date(2026, 11, 1, 14, 30, 5).getTime()

    expect(parseDispatchTrendsFlexibleInput(' 2026-12-01 14:30 ')).toBe(expectedNoSec)
    expect(parseDispatchTrendsFlexibleInput('2026-12-01 14:30:05')).toBe(expectedWithSec)
    expect(parseDispatchTrendsFlexibleInput('2026-12-01T14:30')).toBe(expectedNoSec)
    expect(parseDispatchTrendsFlexibleInput('2026-12-01T14:30:05')).toBe(expectedWithSec)
    expect(parseDispatchTrendsFlexibleInput('01.12.2026 14:30')).toBe(expectedNoSec)
    expect(parseDispatchTrendsFlexibleInput('01.12.2026 14:30:05')).toBe(expectedWithSec)
    expect(parseDispatchTrendsFlexibleInput('2026-12-01T14:30:05Z')).toBe(
      Date.UTC(2026, 11, 1, 14, 30, 5),
    )

    const parsedDot = parseDispatchTrendsFlexibleInput('01.12.2026 08:05')
    expect(parsedDot).not.toBeNull()
    expect(formatDispatchTrendsLocalInput(parsedDot!)).toBe('2026-12-01 08:05:00')

    expect(parseDispatchTrendsFlexibleInput('29.02.2024 12:00:00')).toBe(
      new Date(2024, 1, 29, 12, 0, 0).getTime(),
    )

    expect(parseDispatchTrendsFlexibleInput('2026-12-01 02:30 PM')).toBeNull()
    expect(parseDispatchTrendsFlexibleInput('2026-12-01 02:30:00 am')).toBeNull()
    expect(parseDispatchTrendsFlexibleInput('01.12.2026 02:30 PM')).toBeNull()
    expect(parseDispatchTrendsFlexibleInput('2026-02-30 12:00:00')).toBeNull()
    expect(parseDispatchTrendsFlexibleInput('2025-02-29 12:00:00')).toBeNull()
    expect(parseDispatchTrendsFlexibleInput('30.02.2026 12:00:00')).toBeNull()
    expect(parseDispatchTrendsFlexibleInput('2026-02-30T12:00:00Z')).toBeNull()
    expect(parseDispatchTrendsFlexibleInput('2026-04-31 12:00')).toBeNull()
    expect(parseDispatchTrendsFlexibleInput('2026-12-01 25:00')).toBeNull()
    expect(parseDispatchTrendsFlexibleInput('2026-12-01 12:60')).toBeNull()
    expect(parseDispatchTrendsFlexibleInput('2026-12-01 12:00:60')).toBeNull()
    expect(parseDispatchTrendsFlexibleInput('')).toBeNull()
    expect(parseDispatchTrendsFlexibleInput('invalid-date')).toBeNull()
  })

  it('validates drafts, rounds out-of-retention earliest hints via Math.ceil, and clamps safely without sub-second loops', () => {
    const nowMs = new Date(2026, 11, 1, 12, 0, 0, 450).getTime()
    const endMs = new Date(2026, 11, 1, 11, 30, 0).getTime()
    const endText = formatDispatchTrendsLocalInput(endMs)

    const valid = validateAndClampTrendsDraft({
      startText: '01.12.2026 10:15',
      endText: '2026-12-01T11:30:00',
      nowMs,
    })
    expect(valid).toEqual({
      ok: true,
      viewStart: new Date(2026, 11, 1, 10, 15, 0).getTime(),
      viewEnd: endMs,
      normalizedStartText: '2026-12-01 10:15:00',
      normalizedEndText: '2026-12-01 11:30:00',
    })

    const invalidSyntax = validateAndClampTrendsDraft({
      startText: '2026-02-30 12:00',
      endText,
      nowMs,
    })
    expect(invalidSyntax.ok).toBe(false)
    if (!invalidSyntax.ok) {
      expect(invalidSyntax.reason).toBe('invalid-format')
      expect(invalidSyntax.canClamp).toBe(false)
    }

    const inverted = validateAndClampTrendsDraft({
      startText: '2026-12-01 11:30:00',
      endText: '2026-12-01 11:00:00',
      nowMs,
    })
    expect(inverted.ok).toBe(false)
    if (!inverted.ok) {
      expect(inverted.reason).toBe('inverted-range')
      expect(inverted.canClamp).toBe(false)
    }

    const future = validateAndClampTrendsDraft({
      startText: '2026-12-01 11:00:00',
      endText: '2026-12-01 12:05:00',
      nowMs,
    })
    expect(future.ok).toBe(false)
    if (!future.ok) {
      expect(future.reason).toBe('future-end')
      expect(future.canClamp).toBe(false)
    }

    const minAllowed = nowMs - DISPATCH_TRENDS_RETENTION_MS
    const expectedWholeSecondMin = Math.ceil(minAllowed / 1_000) * 1_000
    const tooEarlyText = formatDispatchTrendsLocalInput(minAllowed - 60 * 60 * 1_000)

    const outOfRetention = validateAndClampTrendsDraft({
      startText: tooEarlyText,
      endText,
      nowMs,
    })
    expect(outOfRetention.ok).toBe(false)
    if (!outOfRetention.ok) {
      expect(outOfRetention.reason).toBe('before-retention')
      expect(outOfRetention.canClamp).toBe(true)
      expect(outOfRetention.earliestAvailableMs).toBe(expectedWholeSecondMin)
      expect(outOfRetention.earliestAvailableText).toBe(
        formatDispatchTrendsLocalInput(expectedWholeSecondMin),
      )
      expect(outOfRetention.message).toContain(outOfRetention.earliestAvailableText!)
      expect(outOfRetention.clampedWindow).not.toBeNull()

      const resubmittedHint = validateAndClampTrendsDraft({
        startText: outOfRetention.earliestAvailableText!,
        endText,
        nowMs,
      })
      expect(resubmittedHint.ok).toBe(true)

      const resubmittedClamped = validateAndClampTrendsDraft({
        startText: formatDispatchTrendsLocalInput(outOfRetention.clampedWindow!.viewStart),
        endText: formatDispatchTrendsLocalInput(outOfRetention.clampedWindow!.viewEnd),
        nowMs,
      })
      expect(resubmittedClamped.ok).toBe(true)
    }
  })

  it('clamps drafts in clampDraftToRetentionAtNow preserving span, enforcing DISPATCH_TRENDS_MIN_VIEW_SPAN_MS, and honoring retention configs', () => {
    const nowMs = new Date(2026, 11, 1, 12, 0, 0, 450).getTime()
    const dayMs = 24 * 60 * 60 * 1_000
    const minAllowed = nowMs - DISPATCH_TRENDS_RETENTION_MS
    const expectedWholeSecondMin = Math.ceil(minAllowed / 1_000) * 1_000

    const bothEarlier = clampDraftToRetentionAtNow({
      startMs: nowMs - 10 * dayMs,
      endMs: nowMs - 9 * dayMs,
      nowMs,
    })
    expect(bothEarlier).toEqual({
      viewStart: expectedWholeSecondMin,
      viewEnd: expectedWholeSecondMin + dayMs,
    })

    const widerThanRetention = clampDraftToRetentionAtNow({
      startMs: nowMs - 10 * dayMs,
      endMs: nowMs,
      nowMs,
    })
    expect(widerThanRetention).toEqual({
      viewStart: expectedWholeSecondMin,
      viewEnd: nowMs,
    })

    const tinySpan = clampDraftToRetentionAtNow({
      startMs: minAllowed - 100,
      endMs: minAllowed + 200,
      nowMs,
    })
    expect(tinySpan.viewStart).toBe(expectedWholeSecondMin)
    expect(tinySpan.viewEnd - tinySpan.viewStart).toBe(DISPATCH_TRENDS_MIN_VIEW_SPAN_MS)

    const tightRetentionNowMs = 10_200
    const tightClamped = clampDraftToRetentionAtNow({
      startMs: 8_000,
      endMs: 8_500,
      nowMs: tightRetentionNowMs,
      retention: { retentionMs: 1_000 },
    })
    expect(tightClamped.viewEnd - tightClamped.viewStart).toBe(DISPATCH_TRENDS_MIN_VIEW_SPAN_MS)
    expect(tightClamped.viewStart).toBeGreaterThanOrEqual(9_200)
    expect(tightClamped.viewEnd).toBeLessThanOrEqual(tightRetentionNowMs)

    const unboundedClamped = clampDraftToRetentionAtNow({
      startMs: nowMs - 120 * dayMs,
      endMs: nowMs - 119 * dayMs,
      nowMs,
      retention: { retentionMs: null },
    })
    expect(unboundedClamped).toEqual({
      viewStart: nowMs - 120 * dayMs,
      viewEnd: nowMs - 119 * dayMs,
    })
  })
})
