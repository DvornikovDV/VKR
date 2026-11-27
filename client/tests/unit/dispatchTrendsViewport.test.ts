import { describe, expect, it } from 'vitest'
import {
  DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
  DISPATCH_TRENDS_RETENTION_MS,
} from '@/features/dispatch/model/trends'
import {
  computeAutoYBounds,
  computeRangeSelectionWindow,
  computeVisibleWindowSummary,
  DISPATCH_TRENDS_LIVE_EDGE_TOLERANCE_MS,
  isViewportAnchoredToLiveEdge,
  panViewportX,
  panViewportY,
  resolveFollowLiveIntervalMs,
  resolveViewportYBounds,
  scaleYRangeAroundCenter,
  shouldReloadTrendsWindow,
  sliceSeriesToVisibleWindow,
  zoomViewportXAtCursor,
  type DispatchTrendsYBounds,
} from '@/features/dispatch/model/trendsViewport'
import type { TelemetryHistoryPoint } from '@/shared/api/telemetryHistory'

describe('dispatch trends interactive viewport math', () => {
  const nowMs = Date.parse('2026-05-13T12:00:00.000Z')
  const minRetentionMs = nowMs - DISPATCH_TRENDS_RETENTION_MS

  it('zooms X around the cursor timestamp and clamps span to [1s, 7d] and [now - 7d, now]', () => {
    const viewStart = nowMs - 60 * 60 * 1_000
    const viewEnd = nowMs
    const cursorRatio = 0.25
    const anchorBefore = viewStart + (viewEnd - viewStart) * cursorRatio

    const zoomedIn = zoomViewportXAtCursor({
      viewStart,
      viewEnd,
      cursorRatio,
      zoomFactor: 0.5,
      nowMs,
    })

    expect(zoomedIn.viewEnd - zoomedIn.viewStart).toBe(30 * 60 * 1_000)
    const anchorAfter = zoomedIn.viewStart + (zoomedIn.viewEnd - zoomedIn.viewStart) * cursorRatio
    expect(anchorAfter).toBe(anchorBefore)

    const clampedMin = zoomViewportXAtCursor({
      viewStart: nowMs - 2_000,
      viewEnd: nowMs,
      cursorRatio: 0.5,
      zoomFactor: 0.1,
      nowMs,
    })
    expect(clampedMin.viewEnd - clampedMin.viewStart).toBe(DISPATCH_TRENDS_MIN_VIEW_SPAN_MS)
    expect(clampedMin.viewStart).toBeGreaterThanOrEqual(minRetentionMs)
    expect(clampedMin.viewEnd).toBeLessThanOrEqual(nowMs)

    const clampedMax = zoomViewportXAtCursor({
      viewStart: nowMs - 4 * 24 * 60 * 60 * 1_000,
      viewEnd: nowMs,
      cursorRatio: 0.5,
      zoomFactor: 3,
      nowMs,
    })
    expect(clampedMax.viewEnd - clampedMax.viewStart).toBe(DISPATCH_TRENDS_RETENTION_MS)
    expect(clampedMax.viewStart).toBe(minRetentionMs)
    expect(clampedMax.viewEnd).toBe(nowMs)
  })

  it('pans X within [now - 7d, now] while preserving the active window span', () => {
    const span = 60 * 60 * 1_000
    const viewStart = nowMs - 2 * span
    const viewEnd = nowMs - span

    const shiftedBack = panViewportX({
      viewStart,
      viewEnd,
      deltaMs: -15 * 60 * 1_000,
      nowMs,
    })
    expect(shiftedBack).toEqual({
      viewStart: viewStart - 15 * 60 * 1_000,
      viewEnd: viewEnd - 15 * 60 * 1_000,
    })

    const clampedRight = panViewportX({
      viewStart,
      viewEnd,
      deltaMs: 5 * span,
      nowMs,
    })
    expect(clampedRight).toEqual({
      viewStart: nowMs - span,
      viewEnd: nowMs,
    })

    const clampedLeft = panViewportX({
      viewStart: minRetentionMs + 10_000,
      viewEnd: minRetentionMs + 10_000 + span,
      deltaMs: -60_000,
      nowMs,
    })
    expect(clampedLeft).toEqual({
      viewStart: minRetentionMs,
      viewEnd: minRetentionMs + span,
    })
  })

  it('treats vertical Y pan as a no-op in auto mode and shifts absolute metric bounds in manual mode', () => {
    const initialBounds: DispatchTrendsYBounds = { yMin: 10, yMax: 50 }

    expect(
      panViewportY({
        yScaleMode: 'auto',
        yBounds: initialBounds,
        deltaValue: 12.5,
      }),
    ).toEqual(initialBounds)

    expect(
      panViewportY({
        yScaleMode: 'auto',
        yBounds: null,
        deltaValue: 12.5,
      }),
    ).toBeNull()

    expect(
      panViewportY({
        yScaleMode: 'manual',
        yBounds: initialBounds,
        deltaValue: -5,
      }),
    ).toEqual({ yMin: 5, yMax: 45 })
  })

  it('scales Y bounds around center and locks absolute manual Y bounds across X pan and zoom', () => {
    const autoBounds = computeAutoYBounds(
      [
        { min: 20, max: 40, avg: 30, last: 35 },
        { min: 25, max: 60, avg: 42, last: 55 },
      ],
      'avg',
    )
    expect(autoBounds).toEqual({ yMin: 18, yMax: 62 })

    const manualBounds = scaleYRangeAroundCenter(autoBounds, 2)
    expect(manualBounds).toEqual({ yMin: -4, yMax: 84 })

    const pannedX = panViewportX({
      viewStart: nowMs - 2 * 60 * 60 * 1_000,
      viewEnd: nowMs - 60 * 60 * 1_000,
      deltaMs: 30 * 60 * 1_000,
      nowMs,
    })
    const zoomedX = zoomViewportXAtCursor({
      viewStart: pannedX.viewStart,
      viewEnd: pannedX.viewEnd,
      cursorRatio: 0.5,
      zoomFactor: 0.25,
      nowMs,
    })

    expect(zoomedX.viewEnd - zoomedX.viewStart).toBe(15 * 60 * 1_000)

    const resolvedAfterXNavigation = resolveViewportYBounds({
      yScaleMode: 'manual',
      manualYBounds: manualBounds,
      points: [{ min: 200, max: 210, avg: 205, last: 208 }],
      valueMode: 'avg',
    })
    expect(resolvedAfterXNavigation).toEqual(manualBounds)
  })

  it('computes Auto Y bounds with 5% padding, flat-signal padding, and empty-slice finite fallback', () => {
    // 5% padding on [min..max] in avg/last vs valueMode-only in min/max
    expect(
      computeAutoYBounds(
        [
          { min: 10, max: 30, avg: 20, last: 22 },
          { min: 15, max: 50, avg: 35, last: 40 },
        ],
        'avg',
      ),
    ).toEqual({ yMin: 8, yMax: 52 })

    expect(
      computeAutoYBounds(
        [
          { min: 10, max: 30, avg: 20, last: 22 },
          { min: 15, max: 50, avg: 35, last: 40 },
        ],
        'min',
      ),
    ).toEqual({ yMin: 9.75, yMax: 15.25 })

    // Flat signal at zero -> ±1
    expect(computeAutoYBounds([{ min: 0, max: 0, avg: 0, last: 0 }], 'avg')).toEqual({
      yMin: -1,
      yMax: 1,
    })

    // Non-zero flat signal -> ±max(|v| * 0.1, 1e-6)
    expect(computeAutoYBounds([{ min: 20, max: 20, avg: 20, last: 20 }], 'avg')).toEqual({
      yMin: 18,
      yMax: 22,
    })
    const tinyFlat = computeAutoYBounds(
      [{ min: 1e-8, max: 1e-8, avg: 1e-8, last: 1e-8 }],
      'avg',
    )
    expect(tinyFlat.yMin).toBeCloseTo(1e-8 - 1e-6, 12)
    expect(tinyFlat.yMax).toBeCloseTo(1e-8 + 1e-6, 12)

    // Empty slice finite fallback: uses fallbackBounds when valid, otherwise [0, 1]
    expect(computeAutoYBounds([], 'avg', { yMin: 12, yMax: 34 })).toEqual({
      yMin: 12,
      yMax: 34,
    })
    expect(computeAutoYBounds([], 'avg')).toEqual({ yMin: 0, yMax: 1 })
  })

  it('slices series strictly to [viewStart, viewEnd] in O(log N) and computes weighted summary without NaN', () => {
    const makeSeriesPoint = (
      timestampMs: number,
      avg: number,
      count: number,
      min = avg - 1,
      max = avg + 1,
      last = avg,
    ): TelemetryHistoryPoint => ({
      timeStart: new Date(timestampMs - 500).toISOString(),
      timeEnd: new Date(timestampMs + 500).toISOString(),
      pointTime: new Date(timestampMs).toISOString(),
      min,
      max,
      avg,
      last,
      count,
    })

    const series: TelemetryHistoryPoint[] = Array.from({ length: 1_000 }, (_, index) =>
      makeSeriesPoint(nowMs - (999 - index) * 1_000, index, (index % 5) + 1),
    )

    const viewStart = nowMs - 20_000
    const viewEnd = nowMs - 18_000
    const visible = sliceSeriesToVisibleWindow(series, viewStart, viewEnd)

    expect(visible).toHaveLength(3)
    expect(Date.parse(visible[0].pointTime)).toBe(viewStart)
    expect(Date.parse(visible[visible.length - 1].pointTime)).toBe(viewEnd)

    // Weighted summary strictly from visible buckets (never overscan points)
    const sampleVisible: TelemetryHistoryPoint[] = [
      makeSeriesPoint(viewStart, 10, 1, 8, 12, 11),
      makeSeriesPoint(viewStart + 1_000, 20, 3, 18, 25, 21),
    ]
    const summary = computeVisibleWindowSummary(sampleVisible)
    expect(summary).toEqual({
      count: 4,
      min: 8,
      max: 25,
      avg: (10 * 1 + 20 * 3) / 4,
      last: 21,
    })

    // Empty visible slice -> count: 0 and null aggregates (never NaN)
    expect(computeVisibleWindowSummary([])).toEqual({
      count: 0,
      min: null,
      max: null,
      avg: null,
      last: null,
    })

    // Zero-count buckets -> avg is null (never 0/0 NaN)
    expect(computeVisibleWindowSummary([makeSeriesPoint(viewStart, 10, 0, 10, 10, 10)])).toEqual({
      count: 0,
      min: 10,
      max: 10,
      avg: null,
      last: 10,
    })
  })

  it('evaluates reload thresholds using active maxPoints rather than a hardcoded 300', () => {
    const loadedStart = nowMs - 10 * 60 * 60 * 1_000
    const loadedEnd = nowMs
    const buildPoints = (count: number): TelemetryHistoryPoint[] => {
      const step = Math.floor((loadedEnd - loadedStart) / count)
      return Array.from({ length: count }, (_, idx) => {
        const ts = loadedStart + idx * step
        return {
          timeStart: new Date(ts).toISOString(),
          timeEnd: new Date(ts + step).toISOString(),
          pointTime: new Date(ts + step / 2).toISOString(),
          min: 1,
          max: 2,
          avg: 1.5,
          last: 1.5,
          count: 10,
        }
      })
    }

    const bucketed50 = buildPoints(50)

    // Window escapes loaded buffer -> reload
    expect(
      shouldReloadTrendsWindow({
        viewStart: loadedStart - 1_000,
        viewEnd: loadedEnd,
        loadedStart,
        loadedEnd,
        loadedMaxPoints: 50,
        activeMaxPoints: 50,
        loadedSeries: bucketed50,
      }),
    ).toBe(true)

    // Active maxPoints changed -> reload
    expect(
      shouldReloadTrendsWindow({
        viewStart: loadedStart,
        viewEnd: loadedEnd,
        loadedStart,
        loadedEnd,
        loadedMaxPoints: 50,
        activeMaxPoints: 100,
        loadedSeries: bucketed50,
      }),
    ).toBe(true)

    // Bucketed with activeMaxPoints = 50 -> threshold = max(2, floor(50 * 0.4)) = 20
    expect(
      shouldReloadTrendsWindow({
        viewStart: loadedStart,
        viewEnd: loadedEnd,
        loadedStart,
        loadedEnd,
        loadedMaxPoints: 50,
        activeMaxPoints: 50,
        loadedSeries: bucketed50,
        visibleCount: 20,
      }),
    ).toBe(false)

    expect(
      shouldReloadTrendsWindow({
        viewStart: loadedStart,
        viewEnd: loadedEnd,
        loadedStart,
        loadedEnd,
        loadedMaxPoints: 50,
        activeMaxPoints: 50,
        loadedSeries: bucketed50,
        visibleCount: 19,
      }),
    ).toBe(true)

    // Bucketed with activeMaxPoints = 500 -> threshold = 200 (proves 300 is not hardcoded)
    const bucketed500 = buildPoints(500)
    expect(
      shouldReloadTrendsWindow({
        viewStart: loadedStart,
        viewEnd: loadedEnd,
        loadedStart,
        loadedEnd,
        loadedMaxPoints: 500,
        activeMaxPoints: 500,
        loadedSeries: bucketed500,
        visibleCount: 199,
      }),
    ).toBe(true)
    expect(
      shouldReloadTrendsWindow({
        viewStart: loadedStart,
        viewEnd: loadedEnd,
        loadedStart,
        loadedEnd,
        loadedMaxPoints: 500,
        activeMaxPoints: 500,
        loadedSeries: bucketed500,
        visibleCount: 200,
      }),
    ).toBe(false)

    // Raw/unbucketed response (loadedSeries.length < loadedMaxPoints) -> no sparse reload
    expect(
      shouldReloadTrendsWindow({
        viewStart: loadedStart,
        viewEnd: loadedEnd,
        loadedStart,
        loadedEnd,
        loadedMaxPoints: 300,
        activeMaxPoints: 300,
        loadedSeries: buildPoints(10),
        visibleCount: 5,
      }),
    ).toBe(false)
  })

  it('resolves Follow Live polling cadence across all 5 window-duration tiers and edge spans', () => {
    const minuteMs = 60 * 1_000
    const hourMs = 60 * minuteMs

    expect(resolveFollowLiveIntervalMs(DISPATCH_TRENDS_MIN_VIEW_SPAN_MS)).toBe(2_000)
    expect(resolveFollowLiveIntervalMs(minuteMs)).toBe(2_000)
    expect(resolveFollowLiveIntervalMs(5 * minuteMs)).toBe(2_000)

    expect(resolveFollowLiveIntervalMs(5 * minuteMs + 1)).toBe(5_000)
    expect(resolveFollowLiveIntervalMs(15 * minuteMs)).toBe(5_000)

    expect(resolveFollowLiveIntervalMs(15 * minuteMs + 1)).toBe(10_000)
    expect(resolveFollowLiveIntervalMs(hourMs)).toBe(10_000)

    expect(resolveFollowLiveIntervalMs(hourMs + 1)).toBe(30_000)
    expect(resolveFollowLiveIntervalMs(6 * hourMs)).toBe(30_000)

    expect(resolveFollowLiveIntervalMs(6 * hourMs + 1)).toBe(60_000)
    expect(resolveFollowLiveIntervalMs(24 * hourMs)).toBe(60_000)
    expect(resolveFollowLiveIntervalMs(DISPATCH_TRENDS_RETENTION_MS)).toBe(60_000)

    expect(resolveFollowLiveIntervalMs(Number.NaN)).toBe(60_000)
    expect(resolveFollowLiveIntervalMs(Number.POSITIVE_INFINITY)).toBe(60_000)
  })

  it('detects live-edge anchoring using 1_000 ms tolerance and backward viewEnd shifts', () => {
    expect(DISPATCH_TRENDS_LIVE_EDGE_TOLERANCE_MS).toBe(1_000)

    expect(
      isViewportAnchoredToLiveEdge({
        nextWindow: { viewStart: nowMs - 60_000, viewEnd: nowMs },
        currentWindow: { viewStart: nowMs - 60_000, viewEnd: nowMs },
        nowMs,
      }),
    ).toBe(true)

    expect(
      isViewportAnchoredToLiveEdge({
        nextWindow: {
          viewStart: nowMs - 60_000,
          viewEnd: nowMs - DISPATCH_TRENDS_LIVE_EDGE_TOLERANCE_MS,
        },
        nowMs,
      }),
    ).toBe(true)

    // Right-edge zoom stays anchored to live edge
    expect(
      isViewportAnchoredToLiveEdge({
        nextWindow: { viewStart: nowMs - 30_000, viewEnd: nowMs },
        currentWindow: { viewStart: nowMs - 60_000, viewEnd: nowMs },
        nowMs,
      }),
    ).toBe(true)

    // Small backward pan still within 1_000 ms of nowMs must auto-pause via viewEnd regression
    expect(
      isViewportAnchoredToLiveEdge({
        nextWindow: { viewStart: nowMs - 60_200, viewEnd: nowMs - 200 },
        currentWindow: { viewStart: nowMs - 60_000, viewEnd: nowMs },
        nowMs,
      }),
    ).toBe(false)

    // Exceeding live-edge tolerance triggers historical auto-pause even without currentWindow regression
    expect(
      isViewportAnchoredToLiveEdge({
        nextWindow: {
          viewStart: nowMs - 61_001,
          viewEnd: nowMs - DISPATCH_TRENDS_LIVE_EDGE_TOLERANCE_MS - 1,
        },
        currentWindow: {
          viewStart: nowMs - 121_001,
          viewEnd: nowMs - DISPATCH_TRENDS_LIVE_EDGE_TOLERANCE_MS - 1,
        },
        nowMs,
      }),
    ).toBe(false)
  })

  it('computes Shift + Drag range selection in both directions and clamps to [1s, 7d] and [now - 7d, now]', () => {
    const hourMs = 60 * 60 * 1_000
    const viewStart = nowMs - hourMs
    const viewEnd = nowMs

    const leftToRight = computeRangeSelectionWindow({
      viewStart,
      viewEnd,
      startRatio: 0.25,
      endRatio: 0.75,
      nowMs,
    })
    expect(leftToRight).toEqual({
      viewStart: nowMs - 45 * 60 * 1_000,
      viewEnd: nowMs - 15 * 60 * 1_000,
    })

    const rightToLeft = computeRangeSelectionWindow({
      viewStart,
      viewEnd,
      startRatio: 0.75,
      endRatio: 0.25,
      nowMs,
    })
    expect(rightToLeft).toEqual(leftToRight)
    expect(rightToLeft.viewStart).toBeLessThan(rightToLeft.viewEnd)

    // Minimum [1s] span clamp in center and against live edge
    const clampedMinCenter = computeRangeSelectionWindow({
      viewStart: nowMs - 10_000,
      viewEnd: nowMs,
      startRatio: 0.5,
      endRatio: 0.501,
      nowMs,
    })
    expect(clampedMinCenter.viewEnd - clampedMinCenter.viewStart).toBe(
      DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
    )
    expect(clampedMinCenter.viewStart).toBeGreaterThanOrEqual(minRetentionMs)
    expect(clampedMinCenter.viewEnd).toBeLessThanOrEqual(nowMs)

    const clampedMinRightEdge = computeRangeSelectionWindow({
      viewStart: nowMs - 10_000,
      viewEnd: nowMs,
      startRatio: 1,
      endRatio: 0.999,
      nowMs,
    })
    expect(clampedMinRightEdge).toEqual({
      viewStart: nowMs - DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
      viewEnd: nowMs,
    })

    // Out-of-bounds ratios clamp strictly to [now - 7d, now] and <= 7d span
    const clampedRetention = computeRangeSelectionWindow({
      viewStart: minRetentionMs,
      viewEnd: nowMs,
      startRatio: -0.2,
      endRatio: 1.3,
      nowMs,
    })
    expect(clampedRetention).toEqual({
      viewStart: minRetentionMs,
      viewEnd: nowMs,
    })

    // Snapshot anchored before retention boundary clamps cleanly into [now - 7d, now]
    const driftedBeforeRetention = computeRangeSelectionWindow({
      viewStart: minRetentionMs - 10_000,
      viewEnd: minRetentionMs - 2_000,
      startRatio: 0.5,
      endRatio: 0,
      nowMs,
    })
    expect(driftedBeforeRetention).toEqual({
      viewStart: minRetentionMs,
      viewEnd: minRetentionMs + DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
    })
  })
})
