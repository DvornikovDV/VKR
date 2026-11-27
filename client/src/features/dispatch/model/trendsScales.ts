import {
  formatDispatchTrendsNumber,
} from '@/features/dispatch/model/trends'
import type { TelemetryHistoryPoint } from '@/shared/api/telemetryHistory'

export const GAP_THRESHOLD_MULTIPLIER = 2.5
export const DEFAULT_RAW_INTERVAL_MS = 1_000

export interface LinearScale {
  domain: readonly [number, number]
  range: readonly [number, number]
  toPixel: (value: number) => number
  toValue: (pixel: number) => number
}

export interface NumericTick {
  value: number
  label: string
}

export interface TimeTick {
  timestampMs: number
  label: string
}

export interface GapDetectionOptions {
  expectedIntervalMs?: number
  bucketStepMs?: number
}

export interface NearestHistoryPointMatch<T> {
  index: number
  point: T
  timestampMs: number
  distanceMs: number
}

type HistoryTimePoint = Pick<TelemetryHistoryPoint, 'pointTime'>
type HistoryGapPoint = Pick<TelemetryHistoryPoint, 'pointTime' | 'timeStart' | 'timeEnd'>

const ADAPTIVE_X_STEP_MS: readonly number[] = [
  1_000,
  2_000,
  5_000,
  10_000,
  15_000,
  30_000,
  60_000,
  120_000,
  300_000,
  600_000,
  900_000,
  1_800_000,
  3_600_000,
  7_200_000,
  10_800_000,
  21_600_000,
  43_200_000,
  86_400_000,
  172_800_000,
]

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
const MINUTE_MS = 60_000

function padTwoDigits(value: number): string {
  return String(value).padStart(2, '0')
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value
}

function cleanTickFloat(value: number, step: number): number {
  if (step <= 0 || !Number.isFinite(step)) {
    return normalizeZero(value)
  }
  const decimals = Math.max(0, Math.min(12, Math.ceil(-Math.log10(step)) + 2))
  return normalizeZero(Number(value.toFixed(decimals)))
}

function formatAdaptiveXTickLabel(timestampMs: number, stepMs: number, spanMs: number): string {
  const date = new Date(timestampMs)
  const hh = padTwoDigits(date.getHours())
  const mm = padTwoDigits(date.getMinutes())
  const ss = padTwoDigits(date.getSeconds())

  if (stepMs < MINUTE_MS) {
    return `${hh}:${mm}:${ss}`
  }

  const mmDd = `${padTwoDigits(date.getMonth() + 1)}-${padTwoDigits(date.getDate())}`
  if (stepMs < DAY_MS) {
    return spanMs > DAY_MS ? `${mmDd} ${hh}:${mm}` : `${hh}:${mm}`
  }

  return mmDd
}

function getPointTimeMs(point: HistoryTimePoint): number {
  return Date.parse(point.pointTime)
}

/**
 * Creates a pure TypeScript linear scale mapping domain values to pixel coordinates
 * and inverting pixels back to domain values without external d3 dependencies.
 */
export function createLinearScale(
  domain: readonly [number, number],
  range: readonly [number, number],
): LinearScale {
  const [d0, d1] = domain
  const [r0, r1] = range
  const dSpan = d1 - d0
  const rSpan = r1 - r0

  return {
    domain,
    range,
    toPixel(value: number): number {
      if (!Number.isFinite(dSpan) || dSpan === 0) {
        return (r0 + r1) / 2
      }
      return r0 + ((value - d0) / dSpan) * rSpan
    },
    toValue(pixel: number): number {
      if (!Number.isFinite(rSpan) || rSpan === 0) {
        return (d0 + d1) / 2
      }
      return d0 + ((pixel - r0) / rSpan) * dSpan
    },
  }
}

/**
 * Creates a horizontal linear scale mapping [viewStart, viewEnd] to [0, plotWidth].
 */
export function createTrendsXScale(
  viewStart: number,
  viewEnd: number,
  plotWidth: number,
): LinearScale {
  return createLinearScale([viewStart, viewEnd], [0, Math.max(0, plotWidth)])
}

/**
 * Creates an inverted vertical linear scale mapping [yMin, yMax] to [plotHeight, 0].
 */
export function createTrendsYScale(
  yMin: number,
  yMax: number,
  plotHeight: number,
): LinearScale {
  return createLinearScale([yMin, yMax], [Math.max(0, plotHeight), 0])
}

/**
 * Computes nice human-readable numeric Y ticks contained within [yMin, yMax].
 */
export function computeNiceYTicks(
  yMin: number,
  yMax: number,
  targetTickCount = 5,
): NumericTick[] {
  if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) {
    return []
  }

  const low = Math.min(yMin, yMax)
  const high = Math.max(yMin, yMax)
  const span = high - low

  if (span <= 0) {
    const clean = normalizeZero(low)
    return [{ value: clean, label: formatDispatchTrendsNumber(clean) }]
  }

  const safeCount = Math.max(2, Math.round(targetTickCount))
  const rawStep = span / (safeCount - 1)
  const magnitude = 10 ** Math.floor(Math.log10(rawStep))
  const fraction = rawStep / magnitude

  let niceFraction = 10
  if (fraction < 1.5) {
    niceFraction = 1
  } else if (fraction < 3) {
    niceFraction = 2
  } else if (fraction < 7) {
    niceFraction = 5
  }

  const step = niceFraction * magnitude
  const tolerance = step * 1e-9
  const firstTick = Math.ceil((low - tolerance) / step) * step
  const lastTick = Math.floor((high + tolerance) / step) * step

  const ticks: NumericTick[] = []
  const maxIterations = safeCount * 4 + 16
  for (let index = 0; index < maxIterations; index += 1) {
    const rawValue = firstTick + index * step
    if (rawValue > lastTick + tolerance) {
      break
    }
    const cleanValue = cleanTickFloat(rawValue, step)
    if (cleanValue >= low - tolerance && cleanValue <= high + tolerance) {
      ticks.push({
        value: cleanValue,
        label: formatDispatchTrendsNumber(cleanValue),
      })
    }
  }

  return ticks
}

/**
 * Computes adaptive 24-hour local-time X ticks aligned to calendar boundaries
 * across zoom spans from 1 second up to 7 days.
 */
export function computeAdaptiveXTicks(
  viewStart: number,
  viewEnd: number,
  targetTickCount = 6,
): TimeTick[] {
  if (!Number.isFinite(viewStart) || !Number.isFinite(viewEnd)) {
    return []
  }

  const start = Math.min(viewStart, viewEnd)
  const end = Math.max(viewStart, viewEnd)
  const span = end - start

  if (span <= 0) {
    return []
  }

  const safeTarget = Math.max(2, Math.round(targetTickCount))
  const minStep = span / safeTarget
  const stepMs =
    ADAPTIVE_X_STEP_MS.find((candidate) => candidate >= minStep) ??
    ADAPTIVE_X_STEP_MS[ADAPTIVE_X_STEP_MS.length - 1]

  const startDate = new Date(start)
  const year = startDate.getFullYear()
  const month = startDate.getMonth()
  const day = startDate.getDate()
  const hour = startDate.getHours()
  const minute = startDate.getMinutes()

  const ticks: TimeTick[] = []
  const maxIterations = 256

  if (stepMs < MINUTE_MS) {
    const baseMs = new Date(year, month, day, hour, minute, 0, 0).getTime()
    const offset = Math.max(0, Math.ceil((start - baseMs) / stepMs))
    for (let index = 0; index < maxIterations; index += 1) {
      const ts = baseMs + (offset + index) * stepMs
      if (ts > end) {
        break
      }
      if (ts >= start) {
        ticks.push({ timestampMs: ts, label: formatAdaptiveXTickLabel(ts, stepMs, span) })
      }
    }
    return ticks
  }

  if (stepMs < HOUR_MS) {
    const baseMs = new Date(year, month, day, hour, 0, 0, 0).getTime()
    const offset = Math.max(0, Math.ceil((start - baseMs) / stepMs))
    for (let index = 0; index < maxIterations; index += 1) {
      const ts = baseMs + (offset + index) * stepMs
      if (ts > end) {
        break
      }
      if (ts >= start) {
        ticks.push({ timestampMs: ts, label: formatAdaptiveXTickLabel(ts, stepMs, span) })
      }
    }
    return ticks
  }

  if (stepMs < DAY_MS) {
    const stepHours = Math.max(1, Math.round(stepMs / HOUR_MS))
    for (let index = 0; index < maxIterations; index += 1) {
      const ts = new Date(year, month, day, index * stepHours, 0, 0, 0).getTime()
      if (ts > end) {
        break
      }
      if (ts >= start) {
        ticks.push({ timestampMs: ts, label: formatAdaptiveXTickLabel(ts, stepMs, span) })
      }
    }
    return ticks
  }

  const stepDays = Math.max(1, Math.round(stepMs / DAY_MS))
  for (let index = 0; index < maxIterations; index += 1) {
    const ts = new Date(year, month, day + index * stepDays, 0, 0, 0, 0).getTime()
    if (ts > end) {
      break
    }
    if (ts >= start) {
      ticks.push({ timestampMs: ts, label: formatAdaptiveXTickLabel(ts, stepMs, span) })
    }
  }

  return ticks
}

/**
 * Resolves the expected interval between points: max(1s, bucketStepMs) in
 * bucketed mode, or bounded local polling cadence in raw rollup mode.
 */
export function resolveExpectedGapIntervalMs({
  series,
  expectedIntervalMs,
  bucketStepMs,
}: {
  series: readonly HistoryGapPoint[]
  expectedIntervalMs?: number
  bucketStepMs?: number
}): number {
  if (expectedIntervalMs !== undefined && Number.isFinite(expectedIntervalMs) && expectedIntervalMs > 0) {
    return Math.max(DEFAULT_RAW_INTERVAL_MS, expectedIntervalMs)
  }

  if (bucketStepMs !== undefined && Number.isFinite(bucketStepMs) && bucketStepMs > DEFAULT_RAW_INTERVAL_MS) {
    return Math.max(DEFAULT_RAW_INTERVAL_MS, bucketStepMs)
  }

  if (series.length > 0) {
    const firstStart = Date.parse(series[0].timeStart)
    const firstEnd = Date.parse(series[0].timeEnd)
    const bucketDuration = firstEnd - firstStart
    if (Number.isFinite(bucketDuration) && bucketDuration > DEFAULT_RAW_INTERVAL_MS) {
      return bucketDuration
    }
  }

  const positiveDeltas: number[] = []
  for (let index = 1; index < series.length; index += 1) {
    const delta = getPointTimeMs(series[index]) - getPointTimeMs(series[index - 1])
    if (Number.isFinite(delta) && delta > 0) {
      positiveDeltas.push(delta)
    }
  }

  if (positiveDeltas.length === 0) {
    return DEFAULT_RAW_INTERVAL_MS
  }

  positiveDeltas.sort((a, b) => a - b)
  const lowerMedian = positiveDeltas[Math.floor((positiveDeltas.length - 1) / 2)]
  return Math.max(DEFAULT_RAW_INTERVAL_MS, lowerMedian)
}

/**
 * Splits a sorted telemetry series into contiguous segments separated whenever
 * consecutive point timestamps exceed GAP_THRESHOLD_MULTIPLIER (2.5x) the expected interval.
 */
export function segmentSeriesByGaps<T extends HistoryGapPoint>(
  series: readonly T[],
  options: GapDetectionOptions = {},
): T[][] {
  if (series.length === 0) {
    return []
  }

  const expectedIntervalMs = resolveExpectedGapIntervalMs({
    series,
    expectedIntervalMs: options.expectedIntervalMs,
    bucketStepMs: options.bucketStepMs,
  })
  const maxContinuousStepMs = expectedIntervalMs * GAP_THRESHOLD_MULTIPLIER

  const segments: T[][] = [[series[0]]]
  let prevTimeMs = getPointTimeMs(series[0])

  for (let index = 1; index < series.length; index += 1) {
    const current = series[index]
    const currentTimeMs = getPointTimeMs(current)
    const deltaMs = currentTimeMs - prevTimeMs

    if (!Number.isFinite(deltaMs) || deltaMs > maxContinuousStepMs) {
      segments.push([current])
    } else {
      segments[segments.length - 1].push(current)
    }

    prevTimeMs = currentTimeMs
  }

  return segments
}

/**
 * Finds the index of the nearest point to targetTimeMs using O(log N) binary search,
 * returning -1 when the series is empty or exceeds maxDistanceMs.
 */
export function findNearestHistoryPointIndex<T extends HistoryTimePoint>(
  series: readonly T[],
  targetTimeMs: number,
  maxDistanceMs?: number,
): number {
  if (series.length === 0 || !Number.isFinite(targetTimeMs)) {
    return -1
  }

  let low = 0
  let high = series.length - 1

  while (low < high) {
    const mid = (low + high) >>> 1
    if (getPointTimeMs(series[mid]) < targetTimeMs) {
      low = mid + 1
    } else {
      high = mid
    }
  }

  let bestIndex = low
  let bestDistance = Math.abs(getPointTimeMs(series[low]) - targetTimeMs)

  if (low > 0) {
    const prevDistance = Math.abs(getPointTimeMs(series[low - 1]) - targetTimeMs)
    if (prevDistance <= bestDistance) {
      bestIndex = low - 1
      bestDistance = prevDistance
    }
  }

  if (maxDistanceMs !== undefined && Number.isFinite(maxDistanceMs) && bestDistance > maxDistanceMs) {
    return -1
  }

  return bestIndex
}

/**
 * Finds the nearest point and distance metadata using O(log N) binary search.
 */
export function findNearestHistoryPoint<T extends HistoryTimePoint>(
  series: readonly T[],
  targetTimeMs: number,
  maxDistanceMs?: number,
): NearestHistoryPointMatch<T> | null {
  const index = findNearestHistoryPointIndex(series, targetTimeMs, maxDistanceMs)
  if (index < 0) {
    return null
  }

  const point = series[index]
  const timestampMs = getPointTimeMs(point)
  return {
    index,
    point,
    timestampMs,
    distanceMs: Math.abs(timestampMs - targetTimeMs),
  }
}
