import { describe, expect, it } from 'vitest'
import {
  DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
  DISPATCH_TRENDS_RETENTION_MS,
} from '@/features/dispatch/model/trends'
import {
  computeAutoYBounds,
  panViewportX,
  panViewportY,
  resolveViewportYBounds,
  scaleYRangeAroundCenter,
  zoomViewportXAtCursor,
  type DispatchTrendsYBounds,
} from '@/features/dispatch/model/trendsViewport'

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
})
