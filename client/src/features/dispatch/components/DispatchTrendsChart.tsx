import { useEffect, useMemo, useRef, useState } from 'react'
import {
  useTrendsCanvasGestures,
  type TrendsCanvasHoverMatch,
} from '@/features/dispatch/hooks/useTrendsCanvasGestures'
import {
  clampDispatchTrendsWindowToRetention,
  formatDispatchTrendsLocalInput,
  formatDispatchTrendsNumber,
  type DispatchTrendsProjection,
  type DispatchTrendsViewportWindow,
} from '@/features/dispatch/model/trends'
import {
  renderTrendsCanvas,
  syncTrendsCanvasBackingSize,
} from '@/features/dispatch/model/trendsCanvasRenderer'
import {
  computeAdaptiveXTicks,
  computeNiceYTicks,
  createTrendsXScale,
  createTrendsYScale,
  resolveExpectedGapIntervalMs,
} from '@/features/dispatch/model/trendsScales'
import {
  computeVisibleWindowSummary,
  resolveViewportYBounds,
  scaleYRangeAroundCenter,
  sliceSeriesToVisibleWindow,
  type DispatchTrendsYBounds,
  type DispatchTrendsYScaleMode,
} from '@/features/dispatch/model/trendsViewport'

export interface DispatchTrendsChartProps {
  projection: DispatchTrendsProjection
  viewStart?: number
  viewEnd?: number
  yScaleMode?: DispatchTrendsYScaleMode
  manualYBounds?: DispatchTrendsYBounds | null
  isReloading?: boolean
  nowMs?: number
  expectedIntervalMs?: number
  bucketStepMs?: number
  onViewportXChange?: (next: DispatchTrendsViewportWindow) => void
  onYScaleChange?: (mode: DispatchTrendsYScaleMode, bounds: DispatchTrendsYBounds | null) => void
}

interface PlotSize {
  width: number
  height: number
}

const DEFAULT_PLOT_SIZE: PlotSize = { width: 640, height: 260 }
const Y_SLIDER_STEP_DIVISOR = 50

function resolveInitialWindow(dateStart: string, dateEnd: string): DispatchTrendsViewportWindow {
  const parsedStart = Date.parse(dateStart)
  const parsedEnd = Date.parse(dateEnd)

  if (Number.isFinite(parsedStart) && Number.isFinite(parsedEnd) && parsedEnd > parsedStart) {
    return { viewStart: parsedStart, viewEnd: parsedEnd }
  }

  return clampDispatchTrendsWindowToRetention(Number.NaN, Number.NaN)
}

function formatSummaryMetric(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '—' : formatDispatchTrendsNumber(value)
}

export function DispatchTrendsChart({
  projection,
  viewStart,
  viewEnd,
  yScaleMode: controlledYScaleMode,
  manualYBounds: controlledManualYBounds,
  isReloading = false,
  nowMs,
  expectedIntervalMs,
  bucketStepMs,
  onViewportXChange,
  onYScaleChange,
}: DispatchTrendsChartProps) {
  const isControlledX =
    typeof viewStart === 'number' &&
    Number.isFinite(viewStart) &&
    typeof viewEnd === 'number' &&
    Number.isFinite(viewEnd) &&
    viewEnd > viewStart

  const [localWindow, setLocalWindow] = useState<DispatchTrendsViewportWindow>(() =>
    resolveInitialWindow(projection.response.dateStart, projection.response.dateEnd),
  )

  useEffect(() => {
    if (!isControlledX) {
      setLocalWindow(resolveInitialWindow(projection.response.dateStart, projection.response.dateEnd))
    }
  }, [isControlledX, projection.response.dateStart, projection.response.dateEnd])

  const effectiveViewStart = isControlledX ? viewStart : localWindow.viewStart
  const effectiveViewEnd = isControlledX ? viewEnd : localWindow.viewEnd

  const isControlledY = controlledYScaleMode !== undefined
  const [localYScaleMode, setLocalYScaleMode] = useState<DispatchTrendsYScaleMode>('auto')
  const [localManualYBounds, setLocalManualYBounds] = useState<DispatchTrendsYBounds | null>(null)
  const [ySliderValue, setYSliderValue] = useState(0)

  const activeYScaleMode = isControlledY ? controlledYScaleMode : localYScaleMode
  const activeManualYBounds = isControlledY
    ? (controlledManualYBounds ?? null)
    : localManualYBounds

  useEffect(() => {
    if (activeYScaleMode === 'auto') {
      setYSliderValue(0)
    }
  }, [activeYScaleMode])

  const lastValidAutoYBoundsRef = useRef<DispatchTrendsYBounds | null>(null)
  const plotContainerRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [plotSize, setPlotSize] = useState<PlotSize>(DEFAULT_PLOT_SIZE)
  const [hoveredMatch, setHoveredMatch] = useState<TrendsCanvasHoverMatch | null>(null)
  const [isPlotFocused, setIsPlotFocused] = useState(false)

  const visibleSeries = useMemo(
    () =>
      sliceSeriesToVisibleWindow(
        projection.response.series,
        effectiveViewStart,
        effectiveViewEnd,
      ),
    [projection.response.series, effectiveViewStart, effectiveViewEnd],
  )

  const windowSummary = useMemo(
    () => computeVisibleWindowSummary(visibleSeries),
    [visibleSeries],
  )

  const activeYBounds = useMemo(() => {
    const resolved = resolveViewportYBounds({
      yScaleMode: activeYScaleMode,
      manualYBounds: activeManualYBounds,
      points: visibleSeries,
      valueMode: projection.valueMode,
      fallbackBounds: lastValidAutoYBoundsRef.current,
    })

    if (visibleSeries.length > 0 && activeYScaleMode === 'auto') {
      lastValidAutoYBoundsRef.current = resolved
    }

    return resolved
  }, [activeManualYBounds, activeYScaleMode, projection.valueMode, visibleSeries])

  const resolvedBucketStepMs = useMemo(() => {
    if (bucketStepMs !== undefined) {
      return bucketStepMs
    }
    const maxPoints = Math.max(1, projection.response.maxPoints || 1)
    if (projection.response.series.length < maxPoints) {
      return undefined
    }
    const responseStart = Date.parse(projection.response.dateStart)
    const responseEnd = Date.parse(projection.response.dateEnd)
    if (Number.isFinite(responseStart) && Number.isFinite(responseEnd) && responseEnd > responseStart) {
      const candidate = (responseEnd - responseStart) / maxPoints
      return candidate > 1_000 ? candidate : undefined
    }
    return undefined
  }, [
    bucketStepMs,
    projection.response.dateEnd,
    projection.response.dateStart,
    projection.response.maxPoints,
    projection.response.series.length,
  ])

  const resolvedExpectedIntervalMs = useMemo(
    () =>
      resolveExpectedGapIntervalMs({
        series: projection.response.series,
        expectedIntervalMs,
        bucketStepMs: resolvedBucketStepMs,
      }),
    [expectedIntervalMs, projection.response.series, resolvedBucketStepMs],
  )

  const xTicks = useMemo(
    () => computeAdaptiveXTicks(effectiveViewStart, effectiveViewEnd, 6),
    [effectiveViewEnd, effectiveViewStart],
  )

  const yTicks = useMemo(
    () => computeNiceYTicks(activeYBounds.yMin, activeYBounds.yMax, 5),
    [activeYBounds.yMax, activeYBounds.yMin],
  )

  const xScale = useMemo(
    () => createTrendsXScale(effectiveViewStart, effectiveViewEnd, plotSize.width),
    [effectiveViewEnd, effectiveViewStart, plotSize.width],
  )

  const yScale = useMemo(
    () => createTrendsYScale(activeYBounds.yMin, activeYBounds.yMax, plotSize.height),
    [activeYBounds.yMax, activeYBounds.yMin, plotSize.height],
  )

  useEffect(() => {
    const container = plotContainerRef.current
    if (!container) {
      return
    }

    const updateSize = (width: number, height: number) => {
      const nextWidth = Math.round(width)
      const nextHeight = Math.round(height)
      if (nextWidth <= 0 || nextHeight <= 0) {
        return
      }
      setPlotSize((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight },
      )
    }

    if (container.clientWidth > 0 && container.clientHeight > 0) {
      updateSize(container.clientWidth, container.clientHeight)
    }

    if (typeof ResizeObserver === 'undefined') {
      return
    }

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) {
        return
      }
      updateSize(entry.contentRect.width, entry.contentRect.height)
    })

    observer.observe(container)
    return () => {
      observer.disconnect()
    }
  }, [])

  function handleViewportXUpdate(next: DispatchTrendsViewportWindow) {
    if (!isControlledX) {
      setLocalWindow(next)
    }
    onViewportXChange?.(next)
  }

  function handleManualYUpdate(nextBounds: DispatchTrendsYBounds) {
    if (!isControlledY) {
      setLocalYScaleMode('manual')
      setLocalManualYBounds(nextBounds)
    }
    onYScaleChange?.('manual', nextBounds)
  }

  const {
    isDragging,
    rangeSelection,
    handlers: gestureHandlers,
  } = useTrendsCanvasGestures({
    containerRef: plotContainerRef,
    series: visibleSeries,
    viewStart: effectiveViewStart,
    viewEnd: effectiveViewEnd,
    yScaleMode: activeYScaleMode,
    yBounds: activeYBounds,
    valueMode: projection.valueMode,
    nowMs,
    onViewportXChange: handleViewportXUpdate,
    onPanYChange: handleManualYUpdate,
    onHoverChange: setHoveredMatch,
  })

  useEffect(() => {
    setHoveredMatch(null)
  }, [
    projection.response.edgeId,
    projection.response.deviceId,
    projection.response.metric,
    projection.valueMode,
    effectiveViewStart,
    effectiveViewEnd,
    activeYBounds.yMin,
    activeYBounds.yMax,
  ])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) {
      return
    }

    const ctx = canvas.getContext('2d')
    if (!ctx) {
      return
    }

    const dpr = typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1
    syncTrendsCanvasBackingSize(canvas, plotSize.width, plotSize.height, dpr)

    renderTrendsCanvas({
      ctx,
      width: plotSize.width,
      height: plotSize.height,
      dpr,
      series: visibleSeries,
      viewStart: effectiveViewStart,
      viewEnd: effectiveViewEnd,
      yBounds: activeYBounds,
      valueMode: projection.valueMode,
      xTicks,
      yTicks,
      hoveredPoint: hoveredMatch?.point ?? null,
      expectedIntervalMs: resolvedExpectedIntervalMs,
      bucketStepMs: resolvedBucketStepMs,
    })
  }, [
    activeYBounds,
    effectiveViewEnd,
    effectiveViewStart,
    hoveredMatch,
    plotSize.height,
    plotSize.width,
    projection.valueMode,
    resolvedBucketStepMs,
    resolvedExpectedIntervalMs,
    visibleSeries,
    xTicks,
    yTicks,
  ])

  function handleYSliderChange(nextRawValue: number) {
    const scaleFactor = Math.pow(2, (ySliderValue - nextRawValue) / Y_SLIDER_STEP_DIVISOR)
    const nextBounds = scaleYRangeAroundCenter(activeYBounds, scaleFactor)
    setYSliderValue(nextRawValue)
    handleManualYUpdate(nextBounds)
  }

  function handleResetYScale() {
    setYSliderValue(0)
    if (!isControlledY) {
      setLocalYScaleMode('auto')
      setLocalManualYBounds(null)
    }
    onYScaleChange?.('auto', null)
  }

  const tooltipLeftPct =
    hoveredMatch && plotSize.width > 0
      ? Math.min(82, Math.max(4, (hoveredMatch.x / plotSize.width) * 100))
      : 4
  const tooltipTopPct =
    hoveredMatch && plotSize.height > 0
      ? Math.min(72, Math.max(4, (hoveredMatch.y / plotSize.height) * 100))
      : 4

  return (
    <section
      aria-label="Trends history chart"
      data-testid="dispatch-trends-chart"
      data-value-mode={projection.valueMode}
      className="flex min-h-[22rem] min-w-0 flex-col rounded-md border border-[#1f2a3d] bg-[#0f172a] p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex min-h-6 items-center gap-2">
            <h3 className="text-sm font-semibold text-white">History chart</h3>
            {isReloading ? (
              <span
                data-testid="dispatch-trends-reloading-badge"
                className="inline-flex items-center rounded border border-[#1e3a5f] bg-[#0c1d33] px-1.5 py-0.5 text-[11px] leading-none text-[#38bdf8]"
              >
                Обновление…
              </span>
            ) : null}
          </div>
          <p
            data-testid="dispatch-trends-history-summary"
            className="text-xs text-[#94a3b8]"
          >
            {projection.response.edgeId} / {projection.response.deviceId} / {projection.response.metric}
            {' · '}
            Count: {windowSummary.count}
            {' · '}
            Avg: {formatSummaryMetric(windowSummary.avg)}
            {' · '}
            Min: {formatSummaryMetric(windowSummary.min)}
            {' · '}
            Max: {formatSummaryMetric(windowSummary.max)}
            {' · '}
            Last: {formatSummaryMetric(windowSummary.last)}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-[#cbd5e1]">
          <label className="flex items-center gap-2">
            <span className="text-[#94a3b8]">Y scale</span>
            <input
              type="range"
              aria-label="Y scale"
              min={-100}
              max={100}
              step={1}
              value={ySliderValue}
              onChange={(event) => handleYSliderChange(Number(event.target.value))}
              className="w-24 accent-[#38bdf8]"
            />
          </label>
          <span className="rounded border border-[#1f2a3d] bg-[#0a1220] px-1.5 py-0.5 text-[11px] text-[#cbd5e1]">
            {activeYScaleMode === 'manual' ? 'Manual' : 'Auto'}
          </span>
          <button
            type="button"
            onClick={handleResetYScale}
            className="rounded border border-[#334155] bg-[#162238] px-2 py-1 text-xs font-medium text-[#e2e8f0] hover:border-[#38bdf8] hover:text-white"
          >
            Reset / Auto
          </button>
        </div>
      </div>

      <div className="mt-4 grid min-h-[16rem] flex-1 grid-cols-[4rem_minmax(0,1fr)] grid-rows-[minmax(0,1fr)_1.75rem] gap-x-2 gap-y-1">
        <div
          aria-hidden="true"
          data-testid="dispatch-trends-y-axis"
          className="relative select-none border-r border-[#1f2a3d] pr-2 text-right text-[11px] text-[#94a3b8]"
        >
          {yTicks.map((tick) => {
            const topPct =
              plotSize.height > 0 ? (yScale.toPixel(tick.value) / plotSize.height) * 100 : 0
            return (
              <span
                key={tick.value}
                style={{ top: `${topPct}%` }}
                className="absolute right-2 -translate-y-1/2 whitespace-nowrap tabular-nums"
              >
                {tick.label}
              </span>
            )
          })}
        </div>

        <div
          ref={plotContainerRef}
          tabIndex={0}
          data-testid="dispatch-trends-plot-area"
          {...gestureHandlers}
          onFocus={() => setIsPlotFocused(true)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
              setIsPlotFocused(false)
            }
          }}
          className={`relative min-h-0 min-w-0 touch-none select-none overflow-hidden rounded border border-[#172033] bg-[#0a1220] focus:border-[#38bdf8]/60 focus:outline-none ${
            isDragging ? 'cursor-grabbing' : 'cursor-crosshair'
          }`}
        >
          <canvas
            ref={canvasRef}
            data-testid="dispatch-trends-canvas"
            className="block h-full w-full"
          />

          {!isPlotFocused ? (
            <div
              data-testid="dispatch-trends-wheel-hint"
              className="pointer-events-none absolute bottom-2 right-2 z-10 rounded border border-[#1f2a3d] bg-[#0a1220]/85 px-2 py-0.5 text-[11px] text-[#94a3b8]"
            >
              Клик по графику или Ctrl + колесо — масштаб по времени
            </div>
          ) : null}

          {rangeSelection ? (
            <div
              data-testid="dispatch-trends-selection-box"
              style={{
                left: `${rangeSelection.leftPx}px`,
                width: `${rangeSelection.widthPx}px`,
              }}
              className="pointer-events-none absolute inset-y-0 z-10 border border-[#38bdf8] bg-[#38bdf8]/20"
            />
          ) : null}

          {visibleSeries.length === 0 ? (
            <div
              data-testid="dispatch-trends-empty-overlay"
              className="pointer-events-none absolute inset-0 flex items-center justify-center p-4 text-center text-xs text-[#94a3b8]"
            >
              Нет данных в видимом интервале. Переместите окно или выберите пресет.
            </div>
          ) : null}

          {hoveredMatch ? (
            <div
              role="status"
              data-testid="dispatch-trends-tooltip"
              style={{ left: `${tooltipLeftPct}%`, top: `${tooltipTopPct}%` }}
              className="pointer-events-none absolute z-10 min-w-[11rem] rounded border border-[#334155] bg-[#0a1220]/95 p-2 text-[11px] text-[#e2e8f0] shadow-lg"
            >
              <div className="mb-1 border-b border-[#1f2a3d] pb-1 font-medium text-[#38bdf8]">
                {formatDispatchTrendsLocalInput(hoveredMatch.point.pointTime)}
              </div>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-0.5 tabular-nums">
                <dt className="text-[#94a3b8]">avg</dt>
                <dd className="text-right">{formatDispatchTrendsNumber(hoveredMatch.point.avg)}</dd>
                <dt className="text-[#94a3b8]">min</dt>
                <dd className="text-right">{formatDispatchTrendsNumber(hoveredMatch.point.min)}</dd>
                <dt className="text-[#94a3b8]">max</dt>
                <dd className="text-right">{formatDispatchTrendsNumber(hoveredMatch.point.max)}</dd>
                <dt className="text-[#94a3b8]">last</dt>
                <dd className="text-right">{formatDispatchTrendsNumber(hoveredMatch.point.last)}</dd>
                <dt className="text-[#94a3b8]">count</dt>
                <dd className="text-right">{hoveredMatch.point.count}</dd>
              </dl>
            </div>
          ) : null}
        </div>

        <div aria-hidden="true" />

        <div
          aria-hidden="true"
          data-testid="dispatch-trends-x-axis"
          className="relative select-none border-t border-[#1f2a3d] pt-1 text-[11px] text-[#94a3b8]"
        >
          {xTicks.map((tick) => {
            const leftPct =
              plotSize.width > 0 ? (xScale.toPixel(tick.timestampMs) / plotSize.width) * 100 : 0
            return (
              <span
                key={tick.timestampMs}
                style={{ left: `${leftPct}%` }}
                className="absolute top-1 -translate-x-1/2 whitespace-nowrap tabular-nums"
              >
                {tick.label}
              </span>
            )
          })}
        </div>
      </div>
    </section>
  )
}
