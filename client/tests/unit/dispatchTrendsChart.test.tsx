import { createRef } from 'react'
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DispatchTrendsChart } from '@/features/dispatch/components/DispatchTrendsChart'
import { useTrendsCanvasGestures } from '@/features/dispatch/hooks/useTrendsCanvasGestures'
import type { DispatchTrendsProjection } from '@/features/dispatch/model/trends'
import {
  normalizeWheelDeltas,
  PINCH_ZOOM_MULTIPLIER,
  resolveWheelGestureIntent,
} from '@/features/dispatch/model/trendsGestures'
import {
  renderTrendsCanvas,
  syncTrendsCanvasBackingSize,
} from '@/features/dispatch/model/trendsCanvasRenderer'
import {
  computeAdaptiveXTicks,
  computeNiceYTicks,
} from '@/features/dispatch/model/trendsScales'
import type { TelemetryHistoryPoint } from '@/shared/api/telemetryHistory'

function makePoint(
  timestampMs: number,
  values: Partial<Pick<TelemetryHistoryPoint, 'min' | 'max' | 'avg' | 'last' | 'count'>> = {},
): TelemetryHistoryPoint {
  const avg = values.avg ?? 20
  return {
    timeStart: new Date(timestampMs - 500).toISOString(),
    timeEnd: new Date(timestampMs + 500).toISOString(),
    pointTime: new Date(timestampMs).toISOString(),
    min: values.min ?? avg - 2,
    max: values.max ?? avg + 2,
    avg,
    last: values.last ?? avg + 1,
    count: values.count ?? 10,
  }
}

function createMock2dContext() {
  const operations: string[] = []
  const ctx = {
    save: vi.fn(() => operations.push('save')),
    restore: vi.fn(() => operations.push('restore')),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(() => operations.push('beginPath')),
    closePath: vi.fn(() => operations.push('closePath')),
    rect: vi.fn(),
    clip: vi.fn(),
    moveTo: vi.fn((x: number, y: number) =>
      operations.push(`moveTo:${Math.round(x)},${Math.round(y)}`),
    ),
    lineTo: vi.fn((x: number, y: number) =>
      operations.push(`lineTo:${Math.round(x)},${Math.round(y)}`),
    ),
    stroke: vi.fn(() => operations.push(`stroke:${ctx.strokeStyle}`)),
    fill: vi.fn(() => operations.push(`fill:${ctx.fillStyle}`)),
    arc: vi.fn(() => operations.push('arc')),
    setLineDash: vi.fn(),
    fillRect: vi.fn(),
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
  }

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    mock: ctx,
    operations,
  }
}

describe('trendsCanvasRenderer, useTrendsCanvasGestures, and DispatchTrendsChart', () => {
  const baseMs = Date.parse('2026-05-13T10:00:00.000Z')

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('draws min-max envelope only in avg/last modes, breaks lines across >2.5x gaps, and guards HiDPI sizing', () => {
    const canvas = document.createElement('canvas')
    expect(syncTrendsCanvasBackingSize(canvas, 400, 200, 2)).toBe(true)
    expect(canvas.width).toBe(800)
    expect(canvas.height).toBe(400)
    expect(syncTrendsCanvasBackingSize(canvas, 400, 200, 2)).toBe(false)

    // Gap between 2nd (1s) and 3rd (10s) point exceeds 2.5x * 1s = 2.5s
    const series = [
      makePoint(baseMs, { min: 8, max: 12, avg: 10, last: 11 }),
      makePoint(baseMs + 1_000, { min: 14, max: 18, avg: 16, last: 17 }),
      makePoint(baseMs + 10_000, { min: 22, max: 28, avg: 25, last: 26 }),
      makePoint(baseMs + 11_000, { min: 24, max: 30, avg: 27, last: 28 }),
    ]
    const viewStart = baseMs
    const viewEnd = baseMs + 12_000
    const yBounds = { yMin: 5, yMax: 35 }
    const xTicks = computeAdaptiveXTicks(viewStart, viewEnd, 4)
    const yTicks = computeNiceYTicks(yBounds.yMin, yBounds.yMax, 4)

    const avgSpy = createMock2dContext()
    renderTrendsCanvas({
      ctx: avgSpy.ctx,
      width: 400,
      height: 200,
      dpr: 2,
      series,
      viewStart,
      viewEnd,
      yBounds,
      valueMode: 'avg',
      xTicks,
      yTicks,
      hoveredPoint: series[1],
      expectedIntervalMs: 1_000,
    })

    expect(avgSpy.mock.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0)
    expect(avgSpy.operations.filter((op) => op === 'fill:rgba(56, 189, 248, 0.16)')).toHaveLength(2)
    expect(avgSpy.operations.filter((op) => op === 'stroke:#38bdf8')).toHaveLength(2)
    expect(avgSpy.mock.arc).toHaveBeenCalled()

    const lastSpy = createMock2dContext()
    renderTrendsCanvas({
      ctx: lastSpy.ctx,
      width: 400,
      height: 200,
      dpr: 1,
      series,
      viewStart,
      viewEnd,
      yBounds,
      valueMode: 'last',
      xTicks,
      yTicks,
      expectedIntervalMs: 1_000,
    })
    expect(lastSpy.operations.filter((op) => op === 'fill:rgba(56, 189, 248, 0.16)')).toHaveLength(2)

    for (const hiddenMode of ['min', 'max'] as const) {
      const hiddenSpy = createMock2dContext()
      renderTrendsCanvas({
        ctx: hiddenSpy.ctx,
        width: 400,
        height: 200,
        dpr: 1,
        series,
        viewStart,
        viewEnd,
        yBounds,
        valueMode: hiddenMode,
        xTicks,
        yTicks,
        expectedIntervalMs: 1_000,
      })

      expect(hiddenSpy.operations).not.toContain('fill:rgba(56, 189, 248, 0.16)')
      expect(hiddenSpy.operations.filter((op) => op === 'stroke:#38bdf8')).toHaveLength(2)
    }
  })

  it('coalesces wheel X zoom and drag pan in rAF, locks Y pan in auto mode, and cleans up on unmount', () => {
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    const cancelSpy = vi.fn()
    vi.stubGlobal('cancelAnimationFrame', cancelSpy)

    const container = document.createElement('div')
    container.tabIndex = 0
    document.body.appendChild(container)
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 400,
      height: 200,
      right: 400,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
    const containerRef = createRef<HTMLElement>()
    containerRef.current = container

    const onViewportXChange = vi.fn()
    const onPanYChange = vi.fn()
    const onHoverChange = vi.fn()
    const series = [makePoint(baseMs + 5_000), makePoint(baseMs + 15_000)]

    const { result, rerender, unmount } = renderHook(
      ({ yScaleMode }: { yScaleMode: 'auto' | 'manual' }) =>
        useTrendsCanvasGestures({
          containerRef,
          series,
          viewStart: baseMs,
          viewEnd: baseMs + 20_000,
          yScaleMode,
          yBounds: { yMin: 0, yMax: 100 },
          nowMs: baseMs + 30_000,
          onViewportXChange,
          onPanYChange,
          onHoverChange,
        }),
      { initialProps: { yScaleMode: 'auto' } },
    )

    try {
      container.dispatchEvent(
        new WheelEvent('wheel', { deltaY: -120, clientX: 200, ctrlKey: true, cancelable: true }),
      )
      expect(onViewportXChange).not.toHaveBeenCalled()
      expect(rafQueue.length).toBe(1)
      rafQueue.shift()!(16)
      expect(onViewportXChange).toHaveBeenCalledTimes(1)
      const zoomed = onViewportXChange.mock.calls[0][0]
      expect(zoomed.viewEnd - zoomed.viewStart).toBeLessThan(20_000)

      act(() => {
        result.current.handlers.onPointerDown({
          button: 0,
          pointerId: 1,
          clientX: 200,
          clientY: 100,
        } as unknown as React.PointerEvent<HTMLElement>)
      })
      result.current.handlers.onPointerMove({
        pointerId: 1,
        clientX: 160,
        clientY: 140,
      } as unknown as React.PointerEvent<HTMLElement>)
      rafQueue.shift()!(32)
      expect(onViewportXChange).toHaveBeenCalledTimes(2)
      expect(onPanYChange).not.toHaveBeenCalled()

      rerender({ yScaleMode: 'manual' })
      result.current.handlers.onPointerMove({
        pointerId: 1,
        clientX: 160,
        clientY: 180,
      } as unknown as React.PointerEvent<HTMLElement>)
      rafQueue.shift()!(48)
      expect(onPanYChange).toHaveBeenCalledTimes(1)

      container.dispatchEvent(
        new WheelEvent('wheel', { deltaY: -60, clientX: 100, ctrlKey: true, cancelable: true }),
      )
      unmount()
      expect(cancelSpy).toHaveBeenCalled()
    } finally {
      container.remove()
    }
  })

  it('renders HTML/Tailwind axes, weighted summary, 5-field hover tooltip, Y slider manual lock, Reset/Auto, and ResizeObserver cleanup', () => {
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())

    const disconnectSpy = vi.fn()
    let resizeCallback: ResizeObserverCallback | null = null
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeCallback = cb
      }
      observe = vi.fn()
      disconnect = disconnectSpy
      unobserve = vi.fn()
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver)

    const points: TelemetryHistoryPoint[] = [
      makePoint(baseMs + 10_000, { min: 10, max: 20, avg: 12, last: 15, count: 1 }),
      makePoint(baseMs + 20_000, { min: 18, max: 30, avg: 24, last: 28, count: 3 }),
      // Overscan point outside [baseMs, baseMs + 30_000] must be excluded from visible summary
      makePoint(baseMs + 45_000, { min: 90, max: 110, avg: 100, last: 100, count: 10 }),
    ]
    const projection: DispatchTrendsProjection = {
      valueMode: 'avg',
      response: {
        edgeId: 'edge-1',
        deviceId: 'pump-1',
        metric: 'pressure',
        dateStart: new Date(baseMs).toISOString(),
        dateEnd: new Date(baseMs + 30_000).toISOString(),
        maxPoints: 300,
        series: points,
      },
      chartPoints: [],
      tableRows: [],
    }

    const onYScaleChange = vi.fn()
    const { rerender, unmount } = render(
      <DispatchTrendsChart
        projection={projection}
        viewStart={baseMs}
        viewEnd={baseMs + 30_000}
        onYScaleChange={onYScaleChange}
      />,
    )

    expect(screen.getByTestId('dispatch-trends-chart')).toHaveAttribute('data-value-mode', 'avg')
    const summary = screen.getByTestId('dispatch-trends-history-summary')
    expect(summary).toHaveTextContent('edge-1 / pump-1 / pressure')
    expect(summary).toHaveTextContent('21')
    expect(summary).toHaveTextContent('4')

    const slider = screen.getByRole('slider', { name: /Y scale/i })
    fireEvent.change(slider, { target: { value: '40' } })
    expect(onYScaleChange).toHaveBeenCalledWith(
      'manual',
      expect.objectContaining({
        yMin: expect.any(Number),
        yMax: expect.any(Number),
      }),
    )

    fireEvent.click(screen.getByRole('button', { name: /Reset \/ Auto/i }))
    expect(onYScaleChange).toHaveBeenLastCalledWith('auto', null)

    const plotArea = screen.getByTestId('dispatch-trends-plot-area')
    vi.spyOn(plotArea, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 600,
      height: 240,
      right: 600,
      bottom: 240,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    expect(resizeCallback).not.toBeNull()
    act(() => {
      resizeCallback!(
        [
          {
            target: plotArea,
            contentRect: { width: 600, height: 240 } as DOMRectReadOnly,
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver,
      )
    })

    // Hover near second bucket (20_000ms out of 30_000ms -> x=400 of 600)
    fireEvent.pointerMove(plotArea, { clientX: 400, clientY: 120 })
    act(() => {
      while (rafQueue.length > 0) {
        rafQueue.shift()!(16)
      }
    })

    const tooltip = screen.getByTestId('dispatch-trends-tooltip')
    expect(tooltip).toHaveTextContent('avg24')
    expect(tooltip).toHaveTextContent('min18')
    expect(tooltip).toHaveTextContent('max30')
    expect(tooltip).toHaveTextContent('last28')
    expect(tooltip).toHaveTextContent('count3')

    // Empty visible window keeps chart mounted and shows overlay
    rerender(
      <DispatchTrendsChart
        projection={projection}
        viewStart={baseMs + 100_000}
        viewEnd={baseMs + 130_000}
      />,
    )
    expect(screen.getByTestId('dispatch-trends-chart')).toBeInTheDocument()
    expect(
      within(screen.getByTestId('dispatch-trends-chart')).getByTestId(
        'dispatch-trends-empty-overlay',
      ),
    ).toBeInTheDocument()

    unmount()
    expect(disconnectSpy).toHaveBeenCalled()
  })

  it('re-emits hover tooltip on the same point after zoom/pan changes viewport bounds (T027)', () => {
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())

    const points: TelemetryHistoryPoint[] = [
      makePoint(baseMs + 10_000, { avg: 12 }),
      makePoint(baseMs + 20_000, { avg: 24 }),
    ]
    const projection: DispatchTrendsProjection = {
      valueMode: 'avg',
      response: {
        edgeId: 'edge-1',
        deviceId: 'pump-1',
        metric: 'pressure',
        dateStart: new Date(baseMs).toISOString(),
        dateEnd: new Date(baseMs + 30_000).toISOString(),
        maxPoints: 300,
        series: points,
      },
      chartPoints: [],
      tableRows: [],
    }

    const { rerender } = render(
      <DispatchTrendsChart
        projection={projection}
        viewStart={baseMs}
        viewEnd={baseMs + 30_000}
      />,
    )

    const plotArea = screen.getByTestId('dispatch-trends-plot-area')
    vi.spyOn(plotArea, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 640,
      height: 260,
      right: 640,
      bottom: 260,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    // Hover near second bucket (20_000ms out of 30_000ms -> ~427px)
    fireEvent.pointerMove(plotArea, { clientX: 427, clientY: 120 })
    act(() => {
      while (rafQueue.length > 0) {
        rafQueue.shift()!(16)
      }
    })
    expect(screen.getByTestId('dispatch-trends-tooltip')).toHaveTextContent('avg24')

    // Zoom into [baseMs + 5_000, baseMs + 25_000]: tooltip clears, same bucket is now at 480px
    rerender(
      <DispatchTrendsChart
        projection={projection}
        viewStart={baseMs + 5_000}
        viewEnd={baseMs + 25_000}
      />,
    )
    expect(screen.queryByTestId('dispatch-trends-tooltip')).not.toBeInTheDocument()

    fireEvent.pointerMove(plotArea, { clientX: 480, clientY: 120 })
    act(() => {
      while (rafQueue.length > 0) {
        rafQueue.shift()!(32)
      }
    })
    expect(screen.getByTestId('dispatch-trends-tooltip')).toHaveTextContent('avg24')
  })

  it('breaks lines across telemetry gaps on sparse wide-window raw series and zoomed slices (T028)', () => {
    const canvasSpy = createMock2dContext()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(canvasSpy.ctx)

    // 4 raw 1s points inside a 24h query window (length 4 < maxPoints 300) with a 60s gap in the middle
    const series: TelemetryHistoryPoint[] = [
      makePoint(baseMs, { avg: 10 }),
      makePoint(baseMs + 1_000, { avg: 12 }),
      makePoint(baseMs + 61_000, { avg: 20 }),
      makePoint(baseMs + 62_000, { avg: 22 }),
    ]
    const projection: DispatchTrendsProjection = {
      valueMode: 'avg',
      response: {
        edgeId: 'edge-1',
        deviceId: 'pump-1',
        metric: 'pressure',
        dateStart: new Date(baseMs - 86_400_000 + 65_000).toISOString(),
        dateEnd: new Date(baseMs + 65_000).toISOString(),
        maxPoints: 300,
        series,
      },
      chartPoints: [],
      tableRows: [],
    }

    const { rerender } = render(
      <DispatchTrendsChart
        projection={projection}
        viewStart={baseMs}
        viewEnd={baseMs + 65_000}
      />,
    )

    expect(canvasSpy.operations.filter((op) => op === 'stroke:#38bdf8')).toHaveLength(2)
    expect(
      canvasSpy.operations.filter((op) => op === 'fill:rgba(56, 189, 248, 0.16)'),
    ).toHaveLength(2)

    // Zoom so only the 2 gap-boundary points (baseMs + 1_000 and baseMs + 61_000) remain visible
    canvasSpy.operations.length = 0
    rerender(
      <DispatchTrendsChart
        projection={projection}
        viewStart={baseMs + 1_000}
        viewEnd={baseMs + 61_000}
      />,
    )

    expect(canvasSpy.operations.filter((op) => op === 'stroke:#38bdf8')).toHaveLength(0)
  })

  it('supports Shift + Drag range selection preview, < 6 px / pointercancel no-op, and mid-drag anchor snapshot stability (T005)', () => {
    const container = document.createElement('div')
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 400,
      height: 200,
      right: 400,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
    const containerRef = createRef<HTMLElement>()
    containerRef.current = container

    const onViewportXChange = vi.fn()
    const onPanYChange = vi.fn()
    const onRangeSelectionChange = vi.fn()

    const { result, rerender, unmount } = renderHook(
      ({
        viewStart,
        viewEnd,
        nowMs,
      }: {
        viewStart: number
        viewEnd: number
        nowMs: number
      }) =>
        useTrendsCanvasGestures({
          containerRef,
          series: [],
          viewStart,
          viewEnd,
          yScaleMode: 'manual',
          yBounds: { yMin: 0, yMax: 100 },
          nowMs,
          onViewportXChange,
          onPanYChange,
          onRangeSelectionChange,
        }),
      {
        initialProps: {
          viewStart: baseMs,
          viewEnd: baseMs + 100_000,
          nowMs: baseMs + 100_000,
        },
      },
    )

    // < 6 px Shift + Drag must be a no-op (never zoom or trigger normal pan)
    act(() => {
      result.current.handlers.onPointerDown({
        button: 0,
        shiftKey: true,
        pointerId: 1,
        clientX: 100,
        clientY: 80,
      } as unknown as React.PointerEvent<HTMLElement>)
      result.current.handlers.onPointerMove({
        pointerId: 1,
        clientX: 105,
        clientY: 120,
      } as unknown as React.PointerEvent<HTMLElement>)
    })
    expect(result.current.isDragging).toBe(false)
    expect(onRangeSelectionChange).not.toHaveBeenCalledWith(expect.objectContaining({ widthPx: 5 }))

    act(() => {
      result.current.handlers.onPointerUp({
        pointerId: 1,
        clientX: 105,
        clientY: 120,
      } as unknown as React.PointerEvent<HTMLElement>)
    })
    expect(onViewportXChange).not.toHaveBeenCalled()
    expect(onPanYChange).not.toHaveBeenCalled()

    // >= 6 px right-to-left Shift + Drag with mid-drag prop shift must resolve against pointerdown anchor
    act(() => {
      result.current.handlers.onPointerDown({
        button: 0,
        shiftKey: true,
        pointerId: 2,
        clientX: 300,
        clientY: 80,
      } as unknown as React.PointerEvent<HTMLElement>)
    })
    rerender({
      viewStart: baseMs + 40_000,
      viewEnd: baseMs + 140_000,
      nowMs: baseMs + 140_000,
    })
    act(() => {
      result.current.handlers.onPointerMove({
        pointerId: 2,
        clientX: 100,
        clientY: 140,
      } as unknown as React.PointerEvent<HTMLElement>)
    })
    expect(onRangeSelectionChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ leftPx: 100, widthPx: 200 }),
    )
    act(() => {
      result.current.handlers.onPointerUp({
        pointerId: 2,
        clientX: 100,
        clientY: 140,
      } as unknown as React.PointerEvent<HTMLElement>)
    })
    expect(onViewportXChange).toHaveBeenCalledTimes(1)
    expect(onViewportXChange).toHaveBeenLastCalledWith({
      viewStart: baseMs + 25_000,
      viewEnd: baseMs + 75_000,
    })
    expect(onPanYChange).not.toHaveBeenCalled()
    expect(onRangeSelectionChange).toHaveBeenLastCalledWith(null)

    // pointercancel after >= 6 px drag must abort and clear preview without committing
    act(() => {
      result.current.handlers.onPointerDown({
        button: 0,
        shiftKey: true,
        pointerId: 3,
        clientX: 100,
        clientY: 80,
      } as unknown as React.PointerEvent<HTMLElement>)
      result.current.handlers.onPointerMove({
        pointerId: 3,
        clientX: 160,
        clientY: 80,
      } as unknown as React.PointerEvent<HTMLElement>)
      result.current.handlers.onPointerCancel({
        pointerId: 3,
      } as unknown as React.PointerEvent<HTMLElement>)
    })
    expect(onViewportXChange).toHaveBeenCalledTimes(1)
    expect(onRangeSelectionChange).toHaveBeenLastCalledWith(null)

    // Unmount during active Shift + Drag must clean up without committing
    act(() => {
      result.current.handlers.onPointerDown({
        button: 0,
        shiftKey: true,
        pointerId: 4,
        clientX: 100,
        clientY: 80,
      } as unknown as React.PointerEvent<HTMLElement>)
      result.current.handlers.onPointerMove({
        pointerId: 4,
        clientX: 200,
        clientY: 80,
      } as unknown as React.PointerEvent<HTMLElement>)
    })
    unmount()
    expect(onViewportXChange).toHaveBeenCalledTimes(1)
  })

  it('renders dispatch-trends-selection-box inside plot area during Shift + Drag, commits >= 6 px with anchor snapshot, and ignores < 6 px / pointercancel (T005)', () => {
    const projection: DispatchTrendsProjection = {
      valueMode: 'avg',
      response: {
        edgeId: 'edge-1',
        deviceId: 'pump-1',
        metric: 'pressure',
        dateStart: new Date(baseMs).toISOString(),
        dateEnd: new Date(baseMs + 100_000).toISOString(),
        maxPoints: 300,
        series: [makePoint(baseMs + 20_000), makePoint(baseMs + 80_000)],
      },
      chartPoints: [],
      tableRows: [],
    }
    const onViewportXChange = vi.fn()

    const { rerender } = render(
      <DispatchTrendsChart
        projection={projection}
        viewStart={baseMs}
        viewEnd={baseMs + 100_000}
        nowMs={baseMs + 100_000}
        onViewportXChange={onViewportXChange}
      />,
    )

    const plotArea = screen.getByTestId('dispatch-trends-plot-area')
    vi.spyOn(plotArea, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 400,
      height: 200,
      right: 400,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    // Exact 6 px threshold commit with mid-drag prop shift
    fireEvent.pointerDown(plotArea, {
      button: 0,
      shiftKey: true,
      pointerId: 10,
      clientX: 100,
      clientY: 80,
    })
    rerender(
      <DispatchTrendsChart
        projection={projection}
        viewStart={baseMs + 30_000}
        viewEnd={baseMs + 130_000}
        nowMs={baseMs + 130_000}
        onViewportXChange={onViewportXChange}
      />,
    )
    fireEvent.pointerMove(plotArea, { pointerId: 10, clientX: 106, clientY: 80 })

    const selectionBox = within(plotArea).getByTestId('dispatch-trends-selection-box')
    expect(selectionBox).toHaveStyle({ left: '100px', width: '6px' })

    fireEvent.pointerUp(plotArea, { pointerId: 10, clientX: 106, clientY: 80 })
    expect(within(plotArea).queryByTestId('dispatch-trends-selection-box')).not.toBeInTheDocument()
    expect(onViewportXChange).toHaveBeenCalledTimes(1)
    expect(onViewportXChange).toHaveBeenLastCalledWith({
      viewStart: baseMs + 25_000,
      viewEnd: baseMs + 26_500,
    })

    // pointercancel clears overlay without committing
    fireEvent.pointerDown(plotArea, {
      button: 0,
      shiftKey: true,
      pointerId: 11,
      clientX: 80,
      clientY: 80,
    })
    fireEvent.pointerMove(plotArea, { pointerId: 11, clientX: 200, clientY: 80 })
    expect(within(plotArea).getByTestId('dispatch-trends-selection-box')).toHaveStyle({
      left: '80px',
      width: '120px',
    })
    fireEvent.pointerCancel(plotArea, { pointerId: 11 })
    expect(within(plotArea).queryByTestId('dispatch-trends-selection-box')).not.toBeInTheDocument()
    expect(onViewportXChange).toHaveBeenCalledTimes(1)

    // < 6 px Shift + Click does not show box or commit
    fireEvent.pointerDown(plotArea, {
      button: 0,
      shiftKey: true,
      pointerId: 12,
      clientX: 150,
      clientY: 80,
    })
    fireEvent.pointerMove(plotArea, { pointerId: 12, clientX: 155, clientY: 80 })
    expect(within(plotArea).queryByTestId('dispatch-trends-selection-box')).not.toBeInTheDocument()
    fireEvent.pointerUp(plotArea, { pointerId: 12, clientX: 155, clientY: 80 })
    expect(onViewportXChange).toHaveBeenCalledTimes(1)
  })

  it('normalizes wheel deltas across deltaMode units, applies 4x pinch multiplier, ignores zero deltas, and resolves wheel intent (T003)', () => {
    expect(PINCH_ZOOM_MULTIPLIER).toBe(4)

    expect(
      normalizeWheelDeltas({
        deltaX: 12,
        deltaY: -24,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        containerHeight: 260,
      }),
    ).toEqual({ normX: 12, normY: -24, isZero: false })

    expect(
      normalizeWheelDeltas({
        deltaX: 2,
        deltaY: -3,
        deltaMode: WheelEvent.DOM_DELTA_LINE,
        containerHeight: 260,
      }),
    ).toEqual({ normX: 32, normY: -48, isZero: false })

    expect(
      normalizeWheelDeltas({
        deltaX: 0,
        deltaY: 1,
        deltaMode: WheelEvent.DOM_DELTA_PAGE,
        containerHeight: 120,
      }),
    ).toEqual({ normX: 0, normY: 200, isZero: false })

    expect(
      normalizeWheelDeltas({
        deltaX: 0,
        deltaY: -1,
        deltaMode: WheelEvent.DOM_DELTA_PAGE,
        containerHeight: 320,
      }),
    ).toEqual({ normX: 0, normY: -320, isZero: false })

    expect(
      normalizeWheelDeltas({
        deltaX: 0,
        deltaY: -10,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        containerHeight: 260,
        ctrlKey: true,
      }),
    ).toEqual({ normX: 0, normY: -40, isZero: false })

    expect(
      normalizeWheelDeltas({
        deltaX: 0,
        deltaY: 5,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        containerHeight: 260,
        metaKey: true,
      }),
    ).toEqual({ normX: 0, normY: 20, isZero: false })

    expect(
      normalizeWheelDeltas({
        deltaX: 0,
        deltaY: 0,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        containerHeight: 260,
        ctrlKey: true,
      }),
    ).toEqual({ normX: 0, normY: 0, isZero: true })

    expect(
      resolveWheelGestureIntent({
        deltaX: 0,
        deltaY: 0,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        containerHeight: 260,
        ctrlKey: true,
      }),
    ).toEqual({ type: 'noop', preventDefault: false })

    expect(
      resolveWheelGestureIntent({
        deltaX: 0,
        deltaY: 120,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        containerHeight: 260,
      }),
    ).toEqual({ type: 'passthrough', preventDefault: false })

    expect(
      resolveWheelGestureIntent({
        deltaX: 40,
        deltaY: -10,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        containerHeight: 260,
        ctrlKey: true,
      }),
    ).toEqual({ type: 'zoom', preventDefault: true, deltaY: -40 })

    expect(
      resolveWheelGestureIntent({
        deltaX: -60,
        deltaY: 20,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        containerHeight: 260,
      }),
    ).toEqual({ type: 'pan-x', preventDefault: true, deltaX: -60 })

    expect(
      resolveWheelGestureIntent({
        deltaX: 10,
        deltaY: -30,
        deltaMode: WheelEvent.DOM_DELTA_PIXEL,
        containerHeight: 260,
      }),
    ).toEqual({ type: 'passthrough', preventDefault: false })
  })

  it('requires ctrl/meta for vertical wheel zoom before and after drag, pans on deltaX, and does not focus on pointerdown', () => {
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())

    const container = document.createElement('div')
    container.tabIndex = 0
    document.body.appendChild(container)
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 400,
      height: 200,
      right: 400,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
    const containerRef = createRef<HTMLElement>()
    containerRef.current = container

    const onViewportXChange = vi.fn()
    const { result, unmount } = renderHook(() =>
      useTrendsCanvasGestures({
        containerRef,
        series: [],
        viewStart: baseMs,
        viewEnd: baseMs + 20_000,
        yScaleMode: 'auto',
        yBounds: { yMin: 0, yMax: 100 },
        nowMs: baseMs + 100_000,
        onViewportXChange,
      }),
    )

    try {
      // Unmodified vertical wheel passes through for page scroll without preventDefault
      const unmodifiedWheel = new WheelEvent('wheel', {
        deltaY: 120,
        clientX: 200,
        cancelable: true,
      })
      const dispatchAllowed = container.dispatchEvent(unmodifiedWheel)
      expect(dispatchAllowed).toBe(true)
      expect(unmodifiedWheel.defaultPrevented).toBe(false)
      expect(rafQueue).toHaveLength(0)
      expect(onViewportXChange).not.toHaveBeenCalled()

      // ctrlKey wheel zooms X and calls preventDefault
      const pinchWheel = new WheelEvent('wheel', {
        deltaY: -30,
        clientX: 200,
        ctrlKey: true,
        cancelable: true,
      })
      expect(container.dispatchEvent(pinchWheel)).toBe(false)
      expect(pinchWheel.defaultPrevented).toBe(true)
      expect(rafQueue).toHaveLength(1)
      rafQueue.shift()!(16)
      expect(onViewportXChange).toHaveBeenCalledTimes(1)
      const pinchedWindow = onViewportXChange.mock.calls[0][0]
      expect(pinchedWindow.viewEnd - pinchedWindow.viewStart).toBeLessThan(20_000)

      // pointerdown + drag does NOT focus container and does NOT enable unmodified wheel zoom
      const focusSpy = vi.spyOn(container, 'focus')
      act(() => {
        result.current.handlers.onPointerDown({
          button: 0,
          pointerId: 1,
          clientX: 200,
          clientY: 100,
        } as unknown as React.PointerEvent<HTMLElement>)
        result.current.handlers.onPointerMove({
          pointerId: 1,
          clientX: 240,
          clientY: 100,
        } as unknown as React.PointerEvent<HTMLElement>)
        result.current.handlers.onPointerUp({
          pointerId: 1,
          clientX: 240,
          clientY: 100,
        } as unknown as React.PointerEvent<HTMLElement>)
      })
      rafQueue.shift()!(24)
      expect(focusSpy).not.toHaveBeenCalled()
      expect(document.activeElement).not.toBe(container)
      expect(onViewportXChange).toHaveBeenCalledTimes(2)

      const postDragUnmodifiedWheel = new WheelEvent('wheel', {
        deltaY: -120,
        clientX: 200,
        cancelable: true,
      })
      expect(container.dispatchEvent(postDragUnmodifiedWheel)).toBe(true)
      expect(postDragUnmodifiedWheel.defaultPrevented).toBe(false)
      expect(onViewportXChange).toHaveBeenCalledTimes(2)

      // Horizontal trackpad deltaX still pans horizontally
      const panLeftWheel = new WheelEvent('wheel', {
        deltaX: -100,
        deltaY: 10,
        clientX: 200,
        cancelable: true,
      })
      expect(container.dispatchEvent(panLeftWheel)).toBe(false)
      expect(panLeftWheel.defaultPrevented).toBe(true)
      rafQueue.shift()!(32)
      expect(onViewportXChange).toHaveBeenCalledTimes(3)
      expect(onViewportXChange.mock.calls[2][0].viewEnd).toBeLessThan(
        onViewportXChange.mock.calls[1][0].viewEnd,
      )
    } finally {
      unmount()
      container.remove()
    }

    // Detached element lacking .focus() must not throw on pointerdown
    const noFocusElement = document.createElement('div')
    Object.defineProperty(noFocusElement, 'focus', {
      value: undefined,
      configurable: true,
    })
    vi.spyOn(noFocusElement, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 400,
      height: 200,
      right: 400,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
    const bareRef = createRef<HTMLElement>()
    bareRef.current = noFocusElement
    const { result: bareResult, unmount: unmountBare } = renderHook(() =>
      useTrendsCanvasGestures({
        containerRef: bareRef,
        series: [],
        viewStart: baseMs,
        viewEnd: baseMs + 20_000,
        yScaleMode: 'auto',
        yBounds: { yMin: 0, yMax: 100 },
        nowMs: baseMs + 100_000,
      }),
    )
    expect(() =>
      act(() => {
        bareResult.current.handlers.onPointerDown({
          button: 0,
          pointerId: 1,
          clientX: 100,
          clientY: 50,
        } as unknown as React.PointerEvent<HTMLElement>)
      }),
    ).not.toThrow()
    unmountBare()
  })

  it('adds tabIndex=0 and persistent wheel hint to plot area, keeps unmodified wheel unimpeded after drag, and zooms on Ctrl + wheel', () => {
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())

    const projection: DispatchTrendsProjection = {
      valueMode: 'avg',
      response: {
        edgeId: 'edge-1',
        deviceId: 'pump-1',
        metric: 'pressure',
        dateStart: new Date(baseMs).toISOString(),
        dateEnd: new Date(baseMs + 60_000).toISOString(),
        maxPoints: 300,
        series: [makePoint(baseMs + 10_000), makePoint(baseMs + 50_000)],
      },
      chartPoints: [],
      tableRows: [],
    }
    const onViewportXChange = vi.fn()

    render(
      <DispatchTrendsChart
        projection={projection}
        viewStart={baseMs}
        viewEnd={baseMs + 60_000}
        nowMs={baseMs + 120_000}
        onViewportXChange={onViewportXChange}
      />,
    )

    const plotArea = screen.getByTestId('dispatch-trends-plot-area')
    expect(plotArea).toHaveAttribute('tabindex', '0')
    expect(screen.getByTestId('dispatch-trends-wheel-hint')).toBeInTheDocument()

    vi.spyOn(plotArea, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 600,
      height: 240,
      right: 600,
      bottom: 240,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })

    // Unmodified vertical wheel does not call preventDefault before drag
    const initialWheel = new WheelEvent('wheel', {
      deltaY: 100,
      clientX: 300,
      cancelable: true,
    })
    expect(plotArea.dispatchEvent(initialWheel)).toBe(true)
    expect(initialWheel.defaultPrevented).toBe(false)
    expect(onViewportXChange).not.toHaveBeenCalled()

    // Drag does not focus plotArea, keeps hint visible, and keeps unmodified wheel unimpeded
    const focusSpy = vi.spyOn(plotArea, 'focus')
    fireEvent.pointerDown(plotArea, { button: 0, pointerId: 1, clientX: 300, clientY: 120 })
    fireEvent.pointerMove(plotArea, { pointerId: 1, clientX: 340, clientY: 120 })
    fireEvent.pointerUp(plotArea, { pointerId: 1, clientX: 340, clientY: 120 })
    act(() => {
      while (rafQueue.length > 0) {
        rafQueue.shift()!(16)
      }
    })
    expect(focusSpy).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(plotArea)
    expect(screen.getByTestId('dispatch-trends-wheel-hint')).toBeInTheDocument()
    expect(onViewportXChange).toHaveBeenCalledTimes(1)

    const postDragWheel = new WheelEvent('wheel', {
      deltaY: -120,
      clientX: 300,
      cancelable: true,
    })
    expect(plotArea.dispatchEvent(postDragWheel)).toBe(true)
    expect(postDragWheel.defaultPrevented).toBe(false)
    expect(onViewportXChange).toHaveBeenCalledTimes(1)

    // Ctrl + wheel zooms cleanly after drag and keeps hint visible
    const ctrlZoomWheel = new WheelEvent('wheel', {
      deltaY: -120,
      clientX: 300,
      ctrlKey: true,
      cancelable: true,
    })
    expect(plotArea.dispatchEvent(ctrlZoomWheel)).toBe(false)
    expect(ctrlZoomWheel.defaultPrevented).toBe(true)
    act(() => {
      while (rafQueue.length > 0) {
        rafQueue.shift()!(32)
      }
    })
    expect(onViewportXChange).toHaveBeenCalledTimes(2)
    expect(
      onViewportXChange.mock.calls[1][0].viewEnd - onViewportXChange.mock.calls[1][0].viewStart,
    ).toBeLessThan(60_000)
    expect(screen.getByTestId('dispatch-trends-wheel-hint')).toBeInTheDocument()
  })
})
