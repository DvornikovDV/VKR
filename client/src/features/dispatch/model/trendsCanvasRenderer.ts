import type { DispatchTrendsValueMode } from '@/features/dispatch/model/trends'
import {
  createTrendsXScale,
  createTrendsYScale,
  segmentSeriesByGaps,
  type NumericTick,
  type TimeTick,
} from '@/features/dispatch/model/trendsScales'
import type { DispatchTrendsYBounds } from '@/features/dispatch/model/trendsViewport'
import type { TelemetryHistoryPoint } from '@/shared/api/telemetryHistory'

export interface TrendsCanvasRenderParams {
  ctx: CanvasRenderingContext2D
  width: number
  height: number
  dpr?: number
  series: readonly TelemetryHistoryPoint[]
  viewStart: number
  viewEnd: number
  yBounds: DispatchTrendsYBounds
  valueMode: DispatchTrendsValueMode
  xTicks: readonly TimeTick[]
  yTicks: readonly NumericTick[]
  hoveredPoint?: TelemetryHistoryPoint | null
  expectedIntervalMs?: number
  bucketStepMs?: number
}

interface PlottedPoint {
  x: number
  y: number
  minY: number
  maxY: number
}

const GRID_HORIZONTAL_COLOR = 'rgba(148, 163, 184, 0.16)'
const GRID_VERTICAL_COLOR = 'rgba(148, 163, 184, 0.1)'
const ENVELOPE_FILL_COLOR = 'rgba(56, 189, 248, 0.16)'
const ENVELOPE_STROKE_COLOR = 'rgba(56, 189, 248, 0.32)'
const PRIMARY_LINE_COLOR = '#38bdf8'
const CROSSHAIR_X_COLOR = 'rgba(226, 232, 240, 0.45)'
const CROSSHAIR_Y_COLOR = 'rgba(226, 232, 240, 0.25)'
const HOVER_DOT_STROKE_COLOR = '#f8fafc'
const MAX_DOT_SERIES_LENGTH = 80

/**
 * Updates the canvas backing-store dimensions only when DPR-scaled pixel sizes
 * actually change, preventing redundant buffer reallocations during resize.
 */
export function syncTrendsCanvasBackingSize(
  canvas: HTMLCanvasElement,
  cssWidth: number,
  cssHeight: number,
  dpr = 1,
): boolean {
  if (!Number.isFinite(cssWidth) || !Number.isFinite(cssHeight) || cssWidth <= 0 || cssHeight <= 0) {
    return false
  }

  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1
  const pixelWidth = Math.max(1, Math.round(cssWidth * safeDpr))
  const pixelHeight = Math.max(1, Math.round(cssHeight * safeDpr))

  if (canvas.width === pixelWidth && canvas.height === pixelHeight) {
    return false
  }

  canvas.width = pixelWidth
  canvas.height = pixelHeight
  return true
}

function alignCrispPixel(coordinate: number): number {
  return Math.round(coordinate) + 0.5
}

function drawGrid(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  xTicks: readonly TimeTick[],
  yTicks: readonly NumericTick[],
  toX: (value: number) => number,
  toY: (value: number) => number,
): void {
  ctx.lineWidth = 1

  ctx.strokeStyle = GRID_HORIZONTAL_COLOR
  ctx.beginPath()
  for (const tick of yTicks) {
    const y = alignCrispPixel(toY(tick.value))
    if (y >= 0 && y <= height) {
      ctx.moveTo(0, y)
      ctx.lineTo(width, y)
    }
  }
  ctx.stroke()

  ctx.strokeStyle = GRID_VERTICAL_COLOR
  ctx.beginPath()
  for (const tick of xTicks) {
    const x = alignCrispPixel(toX(tick.timestampMs))
    if (x >= 0 && x <= width) {
      ctx.moveTo(x, 0)
      ctx.lineTo(x, height)
    }
  }
  ctx.stroke()
}

function toPlottedSegment(
  segment: readonly TelemetryHistoryPoint[],
  valueMode: DispatchTrendsValueMode,
  toX: (value: number) => number,
  toY: (value: number) => number,
): PlottedPoint[] {
  const plotted: PlottedPoint[] = []

  for (const point of segment) {
    const timestampMs = Date.parse(point.pointTime)
    const primaryValue = point[valueMode]
    if (!Number.isFinite(timestampMs) || !Number.isFinite(primaryValue)) {
      continue
    }

    const minVal = Number.isFinite(point.min) ? point.min : primaryValue
    const maxVal = Number.isFinite(point.max) ? point.max : primaryValue

    plotted.push({
      x: toX(timestampMs),
      y: toY(primaryValue),
      minY: toY(minVal),
      maxY: toY(maxVal),
    })
  }

  return plotted
}

function drawSpreadEnvelope(ctx: CanvasRenderingContext2D, segment: readonly PlottedPoint[]): void {
  if (segment.length === 0) {
    return
  }

  if (segment.length === 1) {
    const single = segment[0]
    ctx.strokeStyle = ENVELOPE_STROKE_COLOR
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.moveTo(single.x, single.maxY)
    ctx.lineTo(single.x, single.minY)
    ctx.stroke()
    return
  }

  ctx.fillStyle = ENVELOPE_FILL_COLOR
  ctx.beginPath()
  ctx.moveTo(segment[0].x, segment[0].maxY)
  for (let index = 1; index < segment.length; index += 1) {
    ctx.lineTo(segment[index].x, segment[index].maxY)
  }
  for (let index = segment.length - 1; index >= 0; index -= 1) {
    ctx.lineTo(segment[index].x, segment[index].minY)
  }
  ctx.closePath()
  ctx.fill()
}

function drawPrimaryCurve(
  ctx: CanvasRenderingContext2D,
  segment: readonly PlottedPoint[],
  showDots: boolean,
): void {
  if (segment.length === 0) {
    return
  }

  if (segment.length >= 2) {
    ctx.strokeStyle = PRIMARY_LINE_COLOR
    ctx.lineWidth = 2
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(segment[0].x, segment[0].y)
    for (let index = 1; index < segment.length; index += 1) {
      ctx.lineTo(segment[index].x, segment[index].y)
    }
    ctx.stroke()
  }

  if (showDots || segment.length === 1) {
    ctx.fillStyle = PRIMARY_LINE_COLOR
    for (const point of segment) {
      ctx.beginPath()
      ctx.arc(point.x, point.y, 2.5, 0, Math.PI * 2)
      ctx.fill()
    }
  }
}

function drawHoverCrosshair(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  hoveredPoint: TelemetryHistoryPoint,
  valueMode: DispatchTrendsValueMode,
  toX: (value: number) => number,
  toY: (value: number) => number,
): void {
  const timestampMs = Date.parse(hoveredPoint.pointTime)
  const value = hoveredPoint[valueMode]
  if (!Number.isFinite(timestampMs) || !Number.isFinite(value)) {
    return
  }

  const hx = toX(timestampMs)
  const hy = toY(value)

  ctx.save()
  ctx.setLineDash([4, 4])
  ctx.lineWidth = 1

  ctx.strokeStyle = CROSSHAIR_X_COLOR
  ctx.beginPath()
  ctx.moveTo(alignCrispPixel(hx), 0)
  ctx.lineTo(alignCrispPixel(hx), height)
  ctx.stroke()

  if (hy >= 0 && hy <= height) {
    ctx.strokeStyle = CROSSHAIR_Y_COLOR
    ctx.beginPath()
    ctx.moveTo(0, alignCrispPixel(hy))
    ctx.lineTo(width, alignCrispPixel(hy))
    ctx.stroke()
  }

  ctx.setLineDash([])
  ctx.fillStyle = PRIMARY_LINE_COLOR
  ctx.strokeStyle = HOVER_DOT_STROKE_COLOR
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.arc(hx, hy, 4.5, 0, Math.PI * 2)
  ctx.fill()
  ctx.stroke()
  ctx.restore()
}

/**
 * Pure Canvas 2D renderer for Dispatch Trends: draws adaptive grid, min-max
 * spread envelope (in avg/last modes), gap-broken primary line, and hover crosshair.
 */
export function renderTrendsCanvas({
  ctx,
  width,
  height,
  dpr = 1,
  series,
  viewStart,
  viewEnd,
  yBounds,
  valueMode,
  xTicks,
  yTicks,
  hoveredPoint = null,
  expectedIntervalMs,
  bucketStepMs,
}: TrendsCanvasRenderParams): void {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    !Number.isFinite(viewStart) ||
    !Number.isFinite(viewEnd) ||
    viewEnd <= viewStart ||
    !Number.isFinite(yBounds.yMin) ||
    !Number.isFinite(yBounds.yMax) ||
    yBounds.yMax <= yBounds.yMin
  ) {
    return
  }

  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1
  const xScale = createTrendsXScale(viewStart, viewEnd, width)
  const yScale = createTrendsYScale(yBounds.yMin, yBounds.yMax, height)

  ctx.save()
  ctx.setTransform(safeDpr, 0, 0, safeDpr, 0, 0)
  ctx.clearRect(0, 0, width, height)

  drawGrid(ctx, width, height, xTicks, yTicks, xScale.toPixel, yScale.toPixel)

  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, width, height)
  ctx.clip()

  const segments = segmentSeriesByGaps(series, { expectedIntervalMs, bucketStepMs })
  const shouldDrawEnvelope = valueMode === 'avg' || valueMode === 'last'
  const showDots = series.length <= MAX_DOT_SERIES_LENGTH

  for (const segment of segments) {
    const plotted = toPlottedSegment(segment, valueMode, xScale.toPixel, yScale.toPixel)
    if (shouldDrawEnvelope) {
      drawSpreadEnvelope(ctx, plotted)
    }
    drawPrimaryCurve(ctx, plotted, showDots)
  }

  if (hoveredPoint) {
    drawHoverCrosshair(ctx, width, height, hoveredPoint, valueMode, xScale.toPixel, yScale.toPixel)
  }

  ctx.restore()
  ctx.restore()
}
