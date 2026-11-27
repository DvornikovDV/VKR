import type { TelemetryHistoryPoint } from '@/shared/api/telemetryHistory'
import {
  clampDispatchTrendsWindowToRetention,
  DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
  DISPATCH_TRENDS_RETENTION_MS,
  type DispatchTrendsValueMode,
} from '@/features/dispatch/model/trends'

export type DispatchTrendsYScaleMode = 'auto' | 'manual'

export interface DispatchTrendsYBounds {
  yMin: number
  yMax: number
}

export interface DispatchTrendsViewportX {
  viewStart: number
  viewEnd: number
}

export interface ZoomViewportXParams {
  viewStart: number
  viewEnd: number
  cursorRatio: number
  zoomFactor: number
  nowMs: number
  minSpanMs?: number
  maxSpanMs?: number
}

export interface PanViewportXParams {
  viewStart: number
  viewEnd: number
  deltaMs: number
  nowMs: number
  maxSpanMs?: number
}

export interface PanViewportYParams {
  yScaleMode: DispatchTrendsYScaleMode
  yBounds: DispatchTrendsYBounds | null
  deltaValue: number
}

export type DispatchTrendsYBoundsSample = Pick<TelemetryHistoryPoint, 'min' | 'max' | 'avg' | 'last'>

export interface ResolveViewportYBoundsParams {
  yScaleMode: DispatchTrendsYScaleMode
  manualYBounds: DispatchTrendsYBounds | null
  points: readonly DispatchTrendsYBoundsSample[]
  valueMode?: DispatchTrendsValueMode
  fallbackBounds?: DispatchTrendsYBounds | null
}

export interface DispatchTrendsWindowSummary {
  count: number
  min: number | null
  max: number | null
  avg: number | null
  last: number | null
}

export interface ShouldReloadTrendsWindowParams {
  viewStart: number
  viewEnd: number
  loadedStart: number | null
  loadedEnd: number | null
  loadedMaxPoints: number | null
  activeMaxPoints: number
  loadedSeries: readonly Pick<TelemetryHistoryPoint, 'pointTime'>[]
  visibleCount?: number
}

const DEFAULT_FALLBACK_Y_BOUNDS: DispatchTrendsYBounds = { yMin: 0, yMax: 1 }
const AUTO_Y_PADDING_RATIO = 0.05
const FLAT_NONZERO_PADDING_RATIO = 0.1
const MIN_Y_SPAN = 1e-6
const RELOAD_MIN_VISIBLE_RATIO = 0.4
const MIN_RELOAD_VISIBLE_POINTS = 2
const RAW_INTERVAL_MS = 1_000

function isValidYBounds(bounds: DispatchTrendsYBounds | null | undefined): bounds is DispatchTrendsYBounds {
  return (
    bounds !== null &&
    bounds !== undefined &&
    Number.isFinite(bounds.yMin) &&
    Number.isFinite(bounds.yMax) &&
    bounds.yMax > bounds.yMin
  )
}

function clampHorizontalWindow(
  nextStart: number,
  nextEnd: number,
  targetSpan: number,
  minAllowed: number,
  nowMs: number,
): DispatchTrendsViewportX {
  let start = nextStart
  let end = nextEnd

  if (start < minAllowed) {
    start = minAllowed
    end = Math.min(nowMs, minAllowed + targetSpan)
  }
  if (end > nowMs) {
    end = nowMs
    start = Math.max(minAllowed, nowMs - targetSpan)
  }

  return {
    viewStart: Math.round(start),
    viewEnd: Math.round(end),
  }
}

/**
 * Zooms the visible X time window around the cursor ratio while clamping span
 * to [minSpanMs, maxSpanMs] and bounds to [nowMs - maxSpanMs, nowMs].
 */
export function zoomViewportXAtCursor({
  viewStart,
  viewEnd,
  cursorRatio,
  zoomFactor,
  nowMs,
  minSpanMs = DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
  maxSpanMs = DISPATCH_TRENDS_RETENTION_MS,
}: ZoomViewportXParams): DispatchTrendsViewportX {
  const safeMaxSpan = Math.max(1, maxSpanMs)
  const safeMinSpan = Math.min(safeMaxSpan, Math.max(1, minSpanMs))
  const minAllowed = nowMs - safeMaxSpan

  if (!Number.isFinite(zoomFactor) || zoomFactor <= 0) {
    return clampDispatchTrendsWindowToRetention(viewStart, viewEnd, nowMs, safeMinSpan)
  }

  const ratio = Number.isFinite(cursorRatio) ? Math.min(1, Math.max(0, cursorRatio)) : 0.5
  const currentSpan = Math.min(safeMaxSpan, Math.max(safeMinSpan, viewEnd - viewStart))
  const anchorTime = viewStart + currentSpan * ratio
  const targetSpan = Math.min(safeMaxSpan, Math.max(safeMinSpan, Math.round(currentSpan * zoomFactor)))

  const nextStart = anchorTime - targetSpan * ratio
  const nextEnd = nextStart + targetSpan

  return clampHorizontalWindow(nextStart, nextEnd, targetSpan, minAllowed, nowMs)
}

/**
 * Shifts the visible X time window by deltaMs within [nowMs - maxSpanMs, nowMs]
 * without shrinking the active window span at retention edges.
 */
export function panViewportX({
  viewStart,
  viewEnd,
  deltaMs,
  nowMs,
  maxSpanMs = DISPATCH_TRENDS_RETENTION_MS,
}: PanViewportXParams): DispatchTrendsViewportX {
  const safeMaxSpan = Math.max(DISPATCH_TRENDS_MIN_VIEW_SPAN_MS, maxSpanMs)
  const minAllowed = nowMs - safeMaxSpan
  const span = Math.min(
    safeMaxSpan,
    Math.max(DISPATCH_TRENDS_MIN_VIEW_SPAN_MS, viewEnd - viewStart),
  )

  if (!Number.isFinite(deltaMs)) {
    return clampDispatchTrendsWindowToRetention(viewStart, viewEnd, nowMs)
  }

  const nextStart = viewStart + deltaMs
  const nextEnd = nextStart + span

  return clampHorizontalWindow(nextStart, nextEnd, span, minAllowed, nowMs)
}

/**
 * Pans vertical metric bounds only when Y scale mode is 'manual'; returns the
 * existing bounds unchanged as a strict no-op in 'auto' mode.
 */
export function panViewportY({
  yScaleMode,
  yBounds,
  deltaValue,
}: PanViewportYParams): DispatchTrendsYBounds | null {
  if (yScaleMode !== 'manual' || yBounds === null) {
    return yBounds
  }

  if (
    !Number.isFinite(deltaValue) ||
    !Number.isFinite(yBounds.yMin) ||
    !Number.isFinite(yBounds.yMax)
  ) {
    return yBounds
  }

  return {
    yMin: yBounds.yMin + deltaValue,
    yMax: yBounds.yMax + deltaValue,
  }
}

/**
 * Scales a Y metric interval around its midpoint to produce absolute [yMin, yMax]
 * bounds suitable for locking in 'manual' mode.
 */
export function scaleYRangeAroundCenter(
  bounds: DispatchTrendsYBounds,
  scaleFactor: number,
  minSpan: number = MIN_Y_SPAN,
): DispatchTrendsYBounds {
  if (!Number.isFinite(bounds.yMin) || !Number.isFinite(bounds.yMax)) {
    return DEFAULT_FALLBACK_Y_BOUNDS
  }

  const low = Math.min(bounds.yMin, bounds.yMax)
  const high = Math.max(bounds.yMin, bounds.yMax)

  if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) {
    return { yMin: low, yMax: high }
  }

  const center = (low + high) / 2
  const baseSpan = Math.max(minSpan, high - low)
  const halfSpan = Math.max(minSpan, baseSpan * scaleFactor) / 2

  return {
    yMin: center - halfSpan,
    yMax: center + halfSpan,
  }
}

/**
 * Computes automatic Y bounds with 5% padding for ranged signals, flat-signal
 * padding when min === max, and a finite fallback when no visible samples exist.
 */
export function computeAutoYBounds(
  points: readonly DispatchTrendsYBoundsSample[],
  valueMode: DispatchTrendsValueMode = 'avg',
  fallbackBounds?: DispatchTrendsYBounds | null,
): DispatchTrendsYBounds {
  let dataMin = Infinity
  let dataMax = -Infinity

  for (const point of points) {
    if (valueMode === 'avg' || valueMode === 'last') {
      const modeVal = point[valueMode]
      const lowCandidate = Number.isFinite(point.min) ? Math.min(point.min, modeVal) : modeVal
      const highCandidate = Number.isFinite(point.max) ? Math.max(point.max, modeVal) : modeVal

      if (Number.isFinite(lowCandidate) && lowCandidate < dataMin) {
        dataMin = lowCandidate
      }
      if (Number.isFinite(highCandidate) && highCandidate > dataMax) {
        dataMax = highCandidate
      }
    } else {
      const candidate = point[valueMode]
      if (Number.isFinite(candidate)) {
        if (candidate < dataMin) {
          dataMin = candidate
        }
        if (candidate > dataMax) {
          dataMax = candidate
        }
      }
    }
  }

  if (!Number.isFinite(dataMin) || !Number.isFinite(dataMax)) {
    return isValidYBounds(fallbackBounds) ? fallbackBounds : DEFAULT_FALLBACK_Y_BOUNDS
  }

  if (dataMax > dataMin) {
    const padding = (dataMax - dataMin) * AUTO_Y_PADDING_RATIO
    return {
      yMin: dataMin - padding,
      yMax: dataMax + padding,
    }
  }

  const flatPadding =
    dataMin === 0 ? 1 : Math.max(Math.abs(dataMin) * FLAT_NONZERO_PADDING_RATIO, MIN_Y_SPAN)

  return {
    yMin: dataMin - flatPadding,
    yMax: dataMin + flatPadding,
  }
}

/**
 * Resolves active Y bounds, keeping manual absolute metric bounds locked across
 * X pans, zooms, and data reloads until Y mode returns to 'auto'.
 */
export function resolveViewportYBounds({
  yScaleMode,
  manualYBounds,
  points,
  valueMode = 'avg',
  fallbackBounds,
}: ResolveViewportYBoundsParams): DispatchTrendsYBounds {
  if (yScaleMode === 'manual' && isValidYBounds(manualYBounds)) {
    return manualYBounds
  }

  return computeAutoYBounds(points, valueMode, fallbackBounds)
}

function findVisibleLowerBound<T extends Pick<TelemetryHistoryPoint, 'pointTime'>>(
  series: readonly T[],
  startMs: number,
): number {
  let low = 0
  let high = series.length

  while (low < high) {
    const mid = (low + high) >>> 1
    if (Date.parse(series[mid].pointTime) < startMs) {
      low = mid + 1
    } else {
      high = mid
    }
  }

  return low
}

function findVisibleUpperBound<T extends Pick<TelemetryHistoryPoint, 'pointTime'>>(
  series: readonly T[],
  startIndex: number,
  endMs: number,
): number {
  let low = startIndex
  let high = series.length

  while (low < high) {
    const mid = (low + high) >>> 1
    if (Date.parse(series[mid].pointTime) <= endMs) {
      low = mid + 1
    } else {
      high = mid
    }
  }

  return low
}

/**
 * Slices a time-sorted telemetry series to points strictly inside [viewStart, viewEnd]
 * using O(log N) binary-search bounds lookup so overscan points stay excluded.
 */
export function sliceSeriesToVisibleWindow<T extends Pick<TelemetryHistoryPoint, 'pointTime'>>(
  series: readonly T[],
  viewStart: number,
  viewEnd: number,
): T[] {
  if (series.length === 0 || !Number.isFinite(viewStart) || !Number.isFinite(viewEnd)) {
    return []
  }

  const startMs = Math.min(viewStart, viewEnd)
  const endMs = Math.max(viewStart, viewEnd)
  const startIndex = findVisibleLowerBound(series, startMs)
  const endIndex = findVisibleUpperBound(series, startIndex, endMs)

  return series.slice(startIndex, endIndex)
}

/**
 * Computes the visible-window weighted summary (sum(avg * count) / sum(count)),
 * returning count: 0 and null aggregates (never NaN) when the visible slice is empty.
 */
export function computeVisibleWindowSummary(
  visibleSeries: readonly TelemetryHistoryPoint[],
): DispatchTrendsWindowSummary {
  if (visibleSeries.length === 0) {
    return {
      count: 0,
      min: null,
      max: null,
      avg: null,
      last: null,
    }
  }

  let minValue = Infinity
  let maxValue = -Infinity
  let hasMin = false
  let hasMax = false
  let lastValue: number | null = null
  let totalCount = 0
  let weightedSum = 0
  let totalWeight = 0

  for (const point of visibleSeries) {
    if (Number.isFinite(point.min)) {
      hasMin = true
      if (point.min < minValue) {
        minValue = point.min
      }
    }

    if (Number.isFinite(point.max)) {
      hasMax = true
      if (point.max > maxValue) {
        maxValue = point.max
      }
    }

    if (Number.isFinite(point.last)) {
      lastValue = point.last
    }

    if (Number.isFinite(point.count) && point.count > 0) {
      totalCount += point.count
      if (Number.isFinite(point.avg)) {
        weightedSum += point.avg * point.count
        totalWeight += point.count
      }
    }
  }

  return {
    count: totalCount,
    min: hasMin ? minValue : null,
    max: hasMax ? maxValue : null,
    avg: totalWeight > 0 ? weightedSum / totalWeight : null,
    last: lastValue,
  }
}

/**
 * Determines whether a viewport change requires a background history reload
 * based on buffer bounds, active maxPoints changes, and maxPoints-parameterized bucket density.
 */
export function shouldReloadTrendsWindow({
  viewStart,
  viewEnd,
  loadedStart,
  loadedEnd,
  loadedMaxPoints,
  activeMaxPoints,
  loadedSeries,
  visibleCount,
}: ShouldReloadTrendsWindowParams): boolean {
  if (
    loadedStart === null ||
    loadedEnd === null ||
    loadedMaxPoints === null ||
    !Number.isFinite(loadedStart) ||
    !Number.isFinite(loadedEnd)
  ) {
    return true
  }

  if (viewStart < loadedStart || viewEnd > loadedEnd) {
    return true
  }

  if (activeMaxPoints !== loadedMaxPoints) {
    return true
  }

  const safeLoadedMaxPoints = Math.max(1, loadedMaxPoints)
  const maybeBucketed =
    loadedSeries.length >= safeLoadedMaxPoints &&
    (loadedEnd - loadedStart) / safeLoadedMaxPoints > RAW_INTERVAL_MS

  if (!maybeBucketed) {
    return false
  }

  const safeActiveMaxPoints = Math.max(1, activeMaxPoints)
  const countInView =
    visibleCount ?? sliceSeriesToVisibleWindow(loadedSeries, viewStart, viewEnd).length
  const minVisibleThreshold = Math.max(
    MIN_RELOAD_VISIBLE_POINTS,
    Math.floor(safeActiveMaxPoints * RELOAD_MIN_VISIBLE_RATIO),
  )

  return countInView < minVisibleThreshold
}
