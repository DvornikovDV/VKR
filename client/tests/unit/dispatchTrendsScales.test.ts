import { describe, expect, it } from 'vitest'
import {
  computeAdaptiveXTicks,
  computeNiceYTicks,
  createLinearScale,
  createTrendsXScale,
  createTrendsYScale,
  findNearestHistoryPoint,
  findNearestHistoryPointIndex,
  GAP_THRESHOLD_MULTIPLIER,
  resolveExpectedGapIntervalMs,
  segmentSeriesByGaps,
} from '@/features/dispatch/model/trendsScales'
import type { TelemetryHistoryPoint } from '@/shared/api/telemetryHistory'

function makePoint(
  timestampMs: number,
  value = 10,
  bucketDurationMs = 1_000,
): TelemetryHistoryPoint {
  return {
    timeStart: new Date(timestampMs - bucketDurationMs / 2).toISOString(),
    timeEnd: new Date(timestampMs + bucketDurationMs / 2).toISOString(),
    pointTime: new Date(timestampMs).toISOString(),
    min: value - 1,
    max: value + 1,
    avg: value,
    last: value,
    count: 1,
  }
}

describe('dispatch trends scales, ticks, gap detection, and hover lookup', () => {
  it('maps X and Y values linearly to pixels and back without NaN on degenerate domains', () => {
    const baseMs = Date.parse('2026-05-13T10:00:00.000Z')
    const xScale = createTrendsXScale(baseMs, baseMs + 10_000, 500)
    expect(xScale.toPixel(baseMs)).toBe(0)
    expect(xScale.toPixel(baseMs + 5_000)).toBe(250)
    expect(xScale.toPixel(baseMs + 10_000)).toBe(500)
    expect(xScale.toValue(250)).toBe(baseMs + 5_000)

    const yScale = createTrendsYScale(10, 50, 200)
    expect(yScale.toPixel(10)).toBe(200)
    expect(yScale.toPixel(30)).toBe(100)
    expect(yScale.toPixel(50)).toBe(0)
    expect(yScale.toValue(100)).toBe(30)

    const flatScale = createLinearScale([42, 42], [0, 100])
    expect(flatScale.toPixel(42)).toBe(50)
    expect(flatScale.toValue(50)).toBe(42)
  })

  it('computes nice monotonic numeric Y ticks across positive, negative, and flat ranges', () => {
    const ticks = computeNiceYTicks(12.3, 48.7, 5)
    expect(ticks.length).toBeGreaterThanOrEqual(2)
    for (let i = 0; i < ticks.length; i += 1) {
      expect(ticks[i].value).toBeGreaterThanOrEqual(12.3)
      expect(ticks[i].value).toBeLessThanOrEqual(48.7)
      expect(ticks[i].label.length).toBeGreaterThan(0)
      if (i > 0) {
        expect(ticks[i].value).toBeGreaterThan(ticks[i - 1].value)
      }
    }

    const negTicks = computeNiceYTicks(-12, 8, 5)
    expect(negTicks.some((tick) => tick.value === 0)).toBe(true)

    const flatTicks = computeNiceYTicks(25, 25, 5)
    expect(flatTicks).toEqual([{ value: 25, label: '25' }])
  })

  it('computes adaptive 24-hour local X ticks across 1s, 1h, and 7d spans without AM/PM', () => {
    const anchor = new Date(2026, 4, 13, 14, 30, 0, 0).getTime()

    const shortTicks = computeAdaptiveXTicks(anchor, anchor + 15_000, 6)
    expect(shortTicks.length).toBeGreaterThanOrEqual(2)
    for (const tick of shortTicks) {
      expect(tick.timestampMs).toBeGreaterThanOrEqual(anchor)
      expect(tick.timestampMs).toBeLessThanOrEqual(anchor + 15_000)
      expect(tick.label).toMatch(/^\d{2}:\d{2}:\d{2}$/)
      expect(tick.label).not.toMatch(/AM|PM/i)
    }

    const hourTicks = computeAdaptiveXTicks(anchor - 60 * 60 * 1_000, anchor, 6)
    expect(hourTicks.length).toBeGreaterThanOrEqual(2)
    for (const tick of hourTicks) {
      expect(tick.label).toMatch(/^\d{2}:\d{2}$/)
      expect(tick.label).not.toMatch(/AM|PM/i)
    }

    const weekTicks = computeAdaptiveXTicks(anchor - 7 * 24 * 60 * 60 * 1_000, anchor, 7)
    expect(weekTicks.length).toBeGreaterThanOrEqual(3)
    for (const tick of weekTicks) {
      expect(tick.label).toMatch(/^\d{2}-\d{2}/)
      expect(tick.label).not.toMatch(/AM|PM/i)
    }
  })

  it('segments telemetry series across gaps exceeding 2.5x expected interval', () => {
    expect(GAP_THRESHOLD_MULTIPLIER).toBe(2.5)
    const baseMs = Date.parse('2026-05-13T10:00:00.000Z')

    // Bucketed mode: 10s buckets -> gap threshold is 25s
    const bucketedSeries = [
      makePoint(baseMs, 10, 10_000),
      makePoint(baseMs + 10_000, 11, 10_000),
      makePoint(baseMs + 30_000, 12, 10_000), // +20s <= 25s (not a gap)
      makePoint(baseMs + 60_000, 13, 10_000), // +30s > 25s (gap!)
      makePoint(baseMs + 70_000, 14, 10_000),
    ]

    expect(
      resolveExpectedGapIntervalMs({
        series: bucketedSeries,
        bucketStepMs: 10_000,
      }),
    ).toBe(10_000)

    const bucketedSegments = segmentSeriesByGaps(bucketedSeries, {
      bucketStepMs: 10_000,
    })
    expect(bucketedSegments).toHaveLength(2)
    expect(bucketedSegments[0]).toHaveLength(3)
    expect(bucketedSegments[1]).toHaveLength(2)

    // Raw mode: 5s local polling cadence -> gap threshold is 12.5s
    const rawSeries = [
      makePoint(baseMs, 1, 1_000),
      makePoint(baseMs + 5_000, 2, 1_000),
      makePoint(baseMs + 10_000, 3, 1_000),
      makePoint(baseMs + 25_000, 4, 1_000), // +15s > 12.5s (gap!)
      makePoint(baseMs + 30_000, 5, 1_000),
    ]

    expect(resolveExpectedGapIntervalMs({ series: rawSeries })).toBe(5_000)
    const rawSegments = segmentSeriesByGaps(rawSeries)
    expect(rawSegments).toHaveLength(2)
    expect(rawSegments[0]).toHaveLength(3)
    expect(rawSegments[1]).toHaveLength(2)
  })

  it('finds the nearest bucket in O(log N) and respects optional maxDistanceMs', () => {
    const baseMs = Date.parse('2026-05-13T10:00:00.000Z')
    const largeSeries = Array.from({ length: 10_000 }, (_, index) =>
      makePoint(baseMs + index * 1_000, index),
    )

    expect(findNearestHistoryPointIndex([], baseMs)).toBe(-1)
    expect(findNearestHistoryPoint([], baseMs)).toBeNull()

    expect(findNearestHistoryPointIndex(largeSeries, baseMs - 5_000)).toBe(0)
    expect(findNearestHistoryPointIndex(largeSeries, baseMs + 20_000_000)).toBe(9_999)
    expect(findNearestHistoryPointIndex(largeSeries, baseMs + 4_321_400)).toBe(4_321)
    expect(findNearestHistoryPointIndex(largeSeries, baseMs + 4_321_600)).toBe(4_322)

    const match = findNearestHistoryPoint(largeSeries, baseMs + 4_321_400, 500)
    expect(match?.index).toBe(4_321)
    expect(match?.point.avg).toBe(4_321)
    expect(match?.distanceMs).toBe(400)

    expect(findNearestHistoryPoint(largeSeries, baseMs + 4_321_400, 300)).toBeNull()
  })
})
