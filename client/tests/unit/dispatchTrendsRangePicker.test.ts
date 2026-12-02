import { describe, expect, it } from 'vitest'
import {
  DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
  DISPATCH_TRENDS_RETENTION_MS,
  formatDispatchTrendsLocalInput,
} from '@/features/dispatch/model/trends'
import {
  applyTrendsCalendarDayClick,
  buildTrendsCalendarMonthGrid,
  clampDraftToRetentionAtNow,
  createTrendsCalendarShortcutRange,
  formatDispatchTrendsRangeLabel,
  getTrendsStepAvailability,
  parseDispatchTrendsFlexibleInput,
  stepTrendsWindow,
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

    const subSecondSpan = validateAndClampTrendsDraft({
      startText: '2026-12-01 11:00:00',
      endText: '2026-12-01T11:00:00.500',
      nowMs,
    })
    expect(subSecondSpan.ok).toBe(false)
    if (!subSecondSpan.ok) {
      expect(subSecondSpan.reason).toBe('min-span')
      expect(subSecondSpan.canClamp).toBe(false)
    }

    const impossibleTightClamp = validateAndClampTrendsDraft({
      startText: formatDispatchTrendsLocalInput(tightRetentionNowMs - 5_000),
      endText: formatDispatchTrendsLocalInput(tightRetentionNowMs),
      nowMs: tightRetentionNowMs,
      retention: { retentionMs: 500 },
    })
    expect(impossibleTightClamp.ok).toBe(false)
    if (!impossibleTightClamp.ok) {
      expect(impossibleTightClamp.reason).toBe('before-retention')
      expect(impossibleTightClamp.canClamp).toBe(false)
      expect(impossibleTightClamp.earliestAvailableMs).toBe(10_000)
    }
  })

  it('builds Сегодня and Вчера shortcuts honoring midnight boundaries and tight retention', () => {
    const midDayNowMs = new Date(2026, 11, 1, 14, 30, 15, 250).getTime()
    expect(
      createTrendsCalendarShortcutRange({
        shortcut: 'today',
        nowMs: midDayNowMs,
      }),
    ).toEqual({
      available: true,
      viewStart: new Date(2026, 11, 1, 0, 0, 0, 0).getTime(),
      viewEnd: midDayNowMs,
    })

    expect(
      createTrendsCalendarShortcutRange({
        shortcut: 'yesterday',
        nowMs: midDayNowMs,
      }),
    ).toEqual({
      available: true,
      viewStart: new Date(2026, 10, 30, 0, 0, 0, 0).getTime(),
      viewEnd: new Date(2026, 10, 30, 23, 59, 59, 0).getTime(),
    })

    const twoHoursMs = 2 * 60 * 60 * 1_000
    expect(
      createTrendsCalendarShortcutRange({
        shortcut: 'today',
        nowMs: new Date(2026, 11, 1, 14, 30, 0, 0).getTime(),
        retention: { retentionMs: twoHoursMs },
      }),
    ).toEqual({
      available: true,
      viewStart: new Date(2026, 11, 1, 12, 30, 0, 0).getTime(),
      viewEnd: new Date(2026, 11, 1, 14, 30, 0, 0).getTime(),
    })

    expect(
      createTrendsCalendarShortcutRange({
        shortcut: 'today',
        nowMs: new Date(2026, 11, 1, 0, 0, 0, 500).getTime(),
      }),
    ).toEqual({
      available: false,
      viewStart: null,
      viewEnd: null,
    })

    expect(
      createTrendsCalendarShortcutRange({
        shortcut: 'today',
        nowMs: new Date(2026, 11, 1, 0, 0, 1, 0).getTime(),
      }),
    ).toEqual({
      available: true,
      viewStart: new Date(2026, 11, 1, 0, 0, 0, 0).getTime(),
      viewEnd: new Date(2026, 11, 1, 0, 0, 1, 0).getTime(),
    })

    expect(
      createTrendsCalendarShortcutRange({
        shortcut: 'yesterday',
        nowMs: new Date(2026, 0, 1, 10, 0, 0, 0).getTime(),
      }),
    ).toEqual({
      available: true,
      viewStart: new Date(2025, 11, 31, 0, 0, 0, 0).getTime(),
      viewEnd: new Date(2025, 11, 31, 23, 59, 59, 0).getTime(),
    })

    const dayMs = 24 * 60 * 60 * 1_000
    expect(
      createTrendsCalendarShortcutRange({
        shortcut: 'yesterday',
        nowMs: new Date(2026, 11, 1, 12, 0, 0, 0).getTime(),
        retention: { retentionMs: dayMs },
      }),
    ).toEqual({
      available: true,
      viewStart: new Date(2026, 10, 30, 12, 0, 0, 0).getTime(),
      viewEnd: new Date(2026, 10, 30, 23, 59, 59, 0).getTime(),
    })

    expect(
      createTrendsCalendarShortcutRange({
        shortcut: 'yesterday',
        nowMs: new Date(2026, 11, 1, 23, 59, 58, 500).getTime(),
        retention: { retentionMs: dayMs },
      }),
    ).toEqual({
      available: false,
      viewStart: null,
      viewEnd: null,
    })

    expect(
      createTrendsCalendarShortcutRange({
        shortcut: 'yesterday',
        nowMs: new Date(2026, 11, 1, 23, 59, 58, 0).getTime(),
        retention: { retentionMs: dayMs },
      }),
    ).toEqual({
      available: true,
      viewStart: new Date(2026, 10, 30, 23, 59, 58, 0).getTime(),
      viewEnd: new Date(2026, 10, 30, 23, 59, 59, 0).getTime(),
    })
  })

  it('computes partial window steps and stepper boundary flags', () => {
    const hourMs = 60 * 60 * 1_000
    const nowMs = new Date(2026, 11, 1, 12, 0, 0, 0).getTime()
    const minTimestampMs = new Date(2026, 11, 1, 10, 0, 0, 0).getTime()
    const retention = { minTimestampMs }

    const middleWindow = {
      viewStart: new Date(2026, 11, 1, 10, 20, 0, 0).getTime(),
      viewEnd: new Date(2026, 11, 1, 11, 20, 0, 0).getTime(),
    }

    expect(
      getTrendsStepAvailability({
        ...middleWindow,
        nowMs,
        retention,
        followLive: false,
      }),
    ).toMatchObject({
      canStepBackward: true,
      canStepForward: true,
      minAllowedMs: minTimestampMs,
      edgeToleranceMs: 1_000,
    })

    // Partial backward step right up to minAllowed while preserving the 1h span
    const partialBackward = stepTrendsWindow({
      ...middleWindow,
      direction: 'backward',
      nowMs,
      retention,
    })
    expect(partialBackward).toEqual({
      viewStart: minTimestampMs,
      viewEnd: minTimestampMs + hourMs,
    })
    expect(partialBackward.viewEnd - partialBackward.viewStart).toBe(hourMs)

    // Pinned at minAllowed: backward disabled, forward enabled
    expect(
      getTrendsStepAvailability({
        ...partialBackward,
        nowMs,
        retention,
        followLive: false,
      }),
    ).toMatchObject({
      canStepBackward: false,
      canStepForward: true,
    })

    // Partial forward step right up to nowMs while preserving the 1h span
    const nearNowWindow = {
      viewStart: new Date(2026, 11, 1, 10, 45, 0, 0).getTime(),
      viewEnd: new Date(2026, 11, 1, 11, 45, 0, 0).getTime(),
    }
    const partialForward = stepTrendsWindow({
      ...nearNowWindow,
      direction: 'forward',
      nowMs,
      retention,
    })
    expect(partialForward).toEqual({
      viewStart: nowMs - hourMs,
      viewEnd: nowMs,
    })
    expect(partialForward.viewEnd - partialForward.viewStart).toBe(hourMs)

    // Edge tolerance for 1h span (1_000 ms) vs 1s span (500 ms)
    expect(
      getTrendsStepAvailability({
        viewStart: nowMs - hourMs - 1_000,
        viewEnd: nowMs - 1_000,
        nowMs,
        retention: { retentionMs: null },
      }).canStepForward,
    ).toBe(false)

    expect(
      getTrendsStepAvailability({
        viewStart: nowMs - hourMs - 1_001,
        viewEnd: nowMs - 1_001,
        nowMs,
        retention: { retentionMs: null },
      }).canStepForward,
    ).toBe(true)

    expect(
      getTrendsStepAvailability({
        viewStart: nowMs - DISPATCH_TRENDS_MIN_VIEW_SPAN_MS - 500,
        viewEnd: nowMs - 500,
        nowMs,
        retention: { retentionMs: null },
      }),
    ).toMatchObject({
      canStepForward: false,
      edgeToleranceMs: 500,
    })

    expect(
      getTrendsStepAvailability({
        viewStart: nowMs - DISPATCH_TRENDS_MIN_VIEW_SPAN_MS - 600,
        viewEnd: nowMs - 600,
        nowMs,
        retention: { retentionMs: null },
      }).canStepForward,
    ).toBe(true)

    // Follow Live disables forward stepping but allows backward stepping
    expect(
      getTrendsStepAvailability({
        viewStart: nowMs - hourMs,
        viewEnd: nowMs,
        nowMs,
        retention,
        followLive: true,
      }),
    ).toMatchObject({
      canStepBackward: true,
      canStepForward: false,
    })

    // Unbounded retention steps backward without lower clamping
    expect(
      getTrendsStepAvailability({
        viewStart: nowMs - 30 * 24 * hourMs,
        viewEnd: nowMs - 29 * 24 * hourMs,
        nowMs,
        retention: { retentionMs: null },
      }).canStepBackward,
    ).toBe(true)

    // Stale window completely earlier than retention must clamp into [minAllowedMs, nowMs] without inverting or shrinking
    const staleWindow = {
      viewStart: new Date(2026, 11, 1, 6, 0, 0, 0).getTime(),
      viewEnd: new Date(2026, 11, 1, 7, 0, 0, 0).getTime(),
    }
    expect(
      stepTrendsWindow({
        ...staleWindow,
        direction: 'forward',
        nowMs,
        retention,
      }),
    ).toEqual({
      viewStart: minTimestampMs,
      viewEnd: minTimestampMs + hourMs,
    })
    expect(
      stepTrendsWindow({
        ...staleWindow,
        direction: 'backward',
        nowMs,
        retention,
      }),
    ).toEqual({
      viewStart: minTimestampMs,
      viewEnd: minTimestampMs + hourMs,
    })
    expect(
      stepTrendsWindow({
        ...staleWindow,
        direction: 'forward',
        nowMs,
        retention,
        followLive: true,
      }),
    ).toEqual({
      viewStart: minTimestampMs,
      viewEnd: minTimestampMs + hourMs,
    })

    // Window partially earlier than retention preserves full span when stepping forward
    expect(
      stepTrendsWindow({
        viewStart: new Date(2026, 11, 1, 8, 30, 0, 0).getTime(),
        viewEnd: new Date(2026, 11, 1, 9, 30, 0, 0).getTime(),
        direction: 'forward',
        nowMs,
        retention,
      }),
    ).toEqual({
      viewStart: minTimestampMs,
      viewEnd: minTimestampMs + hourMs,
    })

    // Future-shifted window keeps valid bounds and preserved span on backward/disabled forward steps
    const futureWindow = {
      viewStart: new Date(2026, 11, 1, 14, 0, 0, 0).getTime(),
      viewEnd: new Date(2026, 11, 1, 15, 0, 0, 0).getTime(),
    }
    expect(
      stepTrendsWindow({
        ...futureWindow,
        direction: 'backward',
        nowMs,
        retention,
      }),
    ).toEqual({
      viewStart: nowMs - hourMs,
      viewEnd: nowMs,
    })
    expect(
      stepTrendsWindow({
        ...futureWindow,
        direction: 'forward',
        nowMs,
        retention,
      }),
    ).toEqual({
      viewStart: nowMs - hourMs,
      viewEnd: nowMs,
    })

    // Disabled edge calls within valid bounds remain unchanged
    const nearNowWithinTolerance = {
      viewStart: nowMs - hourMs - 500,
      viewEnd: nowMs - 500,
    }
    expect(
      stepTrendsWindow({
        ...nearNowWithinTolerance,
        direction: 'forward',
        nowMs,
        retention,
      }),
    ).toEqual(nearNowWithinTolerance)
  })

  it('builds Monday-first calendar month grids across boundaries and disables future/pre-retention dates', () => {
    const nowMs = new Date(2026, 11, 1, 12, 0, 0, 0).getTime()
    const minTimestampMs = new Date(2026, 10, 28, 15, 0, 0, 0).getTime()
    const selectedStartMs = new Date(2026, 10, 29, 8, 15, 30).getTime()
    const selectedEndMs = new Date(2026, 11, 1, 19, 45, 10).getTime()

    const decGrid = buildTrendsCalendarMonthGrid({
      year: 2026,
      month: 11,
      selectedStartMs,
      selectedEndMs,
      nowMs,
      retention: { retentionMs: null, minTimestampMs },
    })

    expect(decGrid.year).toBe(2026)
    expect(decGrid.month).toBe(11)
    expect(decGrid.weekdayLabels).toEqual(['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'])
    expect(decGrid.weeks).toHaveLength(6)
    expect(decGrid.days).toHaveLength(42)
    expect(decGrid.canGoPrevMonth).toBe(true)
    expect(decGrid.canGoNextMonth).toBe(false)

    // 2026-12-01 is Tuesday -> first cell is Monday 2026-11-30
    expect(decGrid.weeks[0][0]).toMatchObject({
      dateKey: '2026-11-30',
      weekdayIndex: 0,
      isCurrentMonth: false,
      isInRange: true,
      isDisabled: false,
    })
    expect(decGrid.weeks[0][1]).toMatchObject({
      dateKey: '2026-12-01',
      weekdayIndex: 1,
      isCurrentMonth: true,
      isToday: true,
      isFuture: false,
      isDisabled: false,
      isStart: false,
      isEnd: true,
      isInRange: false,
    })
    expect(decGrid.weeks[0][2]).toMatchObject({
      dateKey: '2026-12-02',
      isFuture: true,
      isDisabled: true,
    })

    const novGrid = buildTrendsCalendarMonthGrid({
      year: 2026,
      month: 10,
      selectedStartMs,
      selectedEndMs,
      nowMs,
      retention: { retentionMs: null, minTimestampMs },
    })
    expect(novGrid.canGoPrevMonth).toBe(false)
    expect(novGrid.canGoNextMonth).toBe(true)

    const nov27 = novGrid.days.find((cell) => cell.dateKey === '2026-11-27')
    const nov28 = novGrid.days.find((cell) => cell.dateKey === '2026-11-28')
    const nov29 = novGrid.days.find((cell) => cell.dateKey === '2026-11-29')
    expect(nov27).toMatchObject({ isBeforeRetention: true, isDisabled: true })
    expect(nov28).toMatchObject({ isBeforeRetention: false, isDisabled: false })
    expect(nov29).toMatchObject({ isStart: true, isEnd: false, isInRange: false })

    // Month overflow/underflow rolls cleanly across year boundaries
    const rolledPrev = buildTrendsCalendarMonthGrid({
      year: 2026,
      month: -1,
      nowMs,
      retention: { retentionMs: null },
    })
    expect(rolledPrev.year).toBe(2025)
    expect(rolledPrev.month).toBe(11)
    expect(rolledPrev.canGoPrevMonth).toBe(true)
    expect(rolledPrev.days.find((cell) => cell.dateKey === '2025-12-15')?.isDisabled).toBe(false)

    const rolledNext = buildTrendsCalendarMonthGrid({
      year: 2025,
      month: 12,
      nowMs,
      retention: { retentionMs: null },
    })
    expect(rolledNext.year).toBe(2026)
    expect(rolledNext.month).toBe(0)
    expect(rolledNext.weeks[0][0].dateKey).toBe('2025-12-29')
  })

  it('handles ordered, reversed, and single-day calendar clicks while preserving HH:mm:ss', () => {
    const firstClick = applyTrendsCalendarDayClick({
      clickedDateKey: '2026-12-01',
      startText: '28.11.2026 08:15:30',
      endText: '2026-11-30T19:45:10',
      pendingStartDateKey: null,
    })
    expect(firstClick).toEqual({
      startText: '2026-12-01 08:15:30',
      endText: '2026-12-01 19:45:10',
      pendingStartDateKey: '2026-12-01',
      startDateKey: '2026-12-01',
      endDateKey: '2026-12-01',
    })

    const orderedSecondClick = applyTrendsCalendarDayClick({
      clickedDateKey: '2026-12-05',
      startText: firstClick.startText,
      endText: firstClick.endText,
      pendingStartDateKey: firstClick.pendingStartDateKey,
    })
    expect(orderedSecondClick).toEqual({
      startText: '2026-12-01 08:15:30',
      endText: '2026-12-05 19:45:10',
      pendingStartDateKey: null,
      startDateKey: '2026-12-01',
      endDateKey: '2026-12-05',
    })

    // Reversed second click orders start <= end and preserves each bound's HH:mm:ss
    const reversedSecondClick = applyTrendsCalendarDayClick({
      clickedDateKey: '2026-11-26',
      startText: firstClick.startText,
      endText: firstClick.endText,
      pendingStartDateKey: firstClick.pendingStartDateKey,
    })
    expect(reversedSecondClick).toEqual({
      startText: '2026-11-26 08:15:30',
      endText: '2026-12-01 19:45:10',
      pendingStartDateKey: null,
      startDateKey: '2026-11-26',
      endDateKey: '2026-12-01',
    })

    // Single-day double-click completes selection on the same day
    const sameDaySecondClick = applyTrendsCalendarDayClick({
      clickedDateKey: '2026-12-01',
      startText: firstClick.startText,
      endText: firstClick.endText,
      pendingStartDateKey: firstClick.pendingStartDateKey,
    })
    expect(sameDaySecondClick).toEqual({
      startText: '2026-12-01 08:15:30',
      endText: '2026-12-01 19:45:10',
      pendingStartDateKey: null,
      startDateKey: '2026-12-01',
      endDateKey: '2026-12-01',
    })

    // Third click begins a new two-click sequence
    const thirdClick = applyTrendsCalendarDayClick({
      clickedDateKey: '2026-11-29',
      startText: sameDaySecondClick.startText,
      endText: sameDaySecondClick.endText,
      pendingStartDateKey: sameDaySecondClick.pendingStartDateKey,
    })
    expect(thirdClick).toEqual({
      startText: '2026-11-29 08:15:30',
      endText: '2026-11-29 19:45:10',
      pendingStartDateKey: '2026-11-29',
      startDateKey: '2026-11-29',
      endDateKey: '2026-11-29',
    })
  })
})
