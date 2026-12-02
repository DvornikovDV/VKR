import {
  TELEMETRY_HISTORY_DEFAULT_MAX_POINTS,
  type TelemetryHistoryPoint,
  type TelemetryHistoryResponse,
} from '@/shared/api/telemetryHistory'
import type {
  EdgeCapabilitiesCatalogSnapshot,
  EdgeCatalogTelemetryMetric,
} from '@/shared/api/edgeServersCanonical'

export const DISPATCH_TRENDS_VALUE_MODES = ['min', 'max', 'avg', 'last'] as const

export type DispatchTrendsValueMode = (typeof DISPATCH_TRENDS_VALUE_MODES)[number]

export const DISPATCH_TRENDS_VIEW_MODES = ['chart', 'table', 'both'] as const

export type DispatchTrendsViewMode = (typeof DISPATCH_TRENDS_VIEW_MODES)[number]

export const DISPATCH_TRENDS_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000
export const DISPATCH_TRENDS_MIN_VIEW_SPAN_MS = 1_000
export const DISPATCH_TRENDS_OVERSCAN_RATIO = 0.25

export const DISPATCH_TRENDS_PRESETS = ['15m', '1h', '6h', '24h', '7d'] as const

export type DispatchTrendsPreset = (typeof DISPATCH_TRENDS_PRESETS)[number]

export const DISPATCH_TRENDS_PRESET_DURATIONS_MS: Record<DispatchTrendsPreset, number> = {
  '15m': 15 * 60 * 1_000,
  '1h': 60 * 60 * 1_000,
  '6h': 6 * 60 * 60 * 1_000,
  '24h': 24 * 60 * 60 * 1_000,
  '7d': DISPATCH_TRENDS_RETENTION_MS,
}

export interface DispatchTrendsViewportWindow {
  viewStart: number
  viewEnd: number
}

export interface DispatchTrendsRetentionConfig {
  retentionMs?: number | null
  minTimestampMs?: number | null
}

export interface DispatchTrendsOverscanWindow {
  fetchStart: number
  fetchEnd: number
  dateStart: string
  dateEnd: string
}

export type DispatchTrendsLoadState = 'idle' | 'loading' | 'ready' | 'empty' | 'error'

export interface DispatchTrendsRange {
  dateStart: string
  dateEnd: string
}

export interface DispatchTrendsFilter extends DispatchTrendsRange {
  edgeId: string | null
  deviceId: string | null
  metric: string | null
  valueMode: DispatchTrendsValueMode
  viewMode: DispatchTrendsViewMode
  maxPoints: number
}

export interface DispatchTrendsNumericMetricOption {
  id: string
  deviceId: string
  metric: string
  label: string
  valueType: 'number'
}

export interface DispatchTrendsRequestDescriptor {
  edgeId: string
  deviceId: string
  metric: string
  dateStart: string
  dateEnd: string
  maxPoints: number
}

export interface DispatchTrendsRequestGuard {
  requestId: number
  key: string
}

export interface DispatchTrendsChartPoint {
  timeStart: string
  timeEnd: string
  pointTime: string
  value: number
}

export interface DispatchTrendsTableRow {
  timeStart: string
  timeEnd: string
  pointTime: string
  min: number
  max: number
  avg: number
  last: number
  count: number
}

export interface DispatchTrendsProjection {
  response: TelemetryHistoryResponse
  valueMode: DispatchTrendsValueMode
  chartPoints: DispatchTrendsChartPoint[]
  tableRows: DispatchTrendsTableRow[]
}

type TelemetryHistoryPointWithOptionalPointTime = Omit<TelemetryHistoryPoint, 'pointTime'> & {
  pointTime?: string | null
}

type TelemetryHistoryResponseWithOptionalPointTime = Omit<TelemetryHistoryResponse, 'series'> & {
  series: TelemetryHistoryPointWithOptionalPointTime[]
}

function createNumericMetricOption(entry: EdgeCatalogTelemetryMetric): DispatchTrendsNumericMetricOption | null {
  if (entry.valueType !== 'number') {
    return null
  }

  return {
    id: `${entry.deviceId}:${entry.metric}`,
    deviceId: entry.deviceId,
    metric: entry.metric,
    label: entry.label || `${entry.deviceId} / ${entry.metric}`,
    valueType: 'number',
  }
}

function parseTime(value: string): number | null {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : null
}

function computeMidpointIso(timeStart: string, timeEnd: string): string {
  const start = parseTime(timeStart)
  const end = parseTime(timeEnd)

  if (start === null || end === null) {
    return timeStart
  }

  return new Date(start + (end - start) / 2).toISOString()
}

function normalizeHistoryPoint(point: TelemetryHistoryPointWithOptionalPointTime): TelemetryHistoryPoint {
  return {
    ...point,
    pointTime: point.pointTime || computeMidpointIso(point.timeStart, point.timeEnd),
  }
}

function padDateTimeLocalPart(value: number): string {
  return String(value).padStart(2, '0')
}

function resolveTimestampMs(value: string | number | Date): number | null {
  if (value instanceof Date) {
    const ms = value.getTime()
    return Number.isFinite(ms) ? ms : null
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  return parseTime(value)
}

export function formatDispatchTrendsLocalInput(value: string | number | Date): string {
  const timestamp = resolveTimestampMs(value)
  if (timestamp === null) {
    return ''
  }

  const date = new Date(timestamp)
  return [
    date.getFullYear(),
    '-',
    padDateTimeLocalPart(date.getMonth() + 1),
    '-',
    padDateTimeLocalPart(date.getDate()),
    ' ',
    padDateTimeLocalPart(date.getHours()),
    ':',
    padDateTimeLocalPart(date.getMinutes()),
    ':',
    padDateTimeLocalPart(date.getSeconds()),
  ].join('')
}

const LOCAL_INPUT_PATTERN = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?$/

export function parseDispatchTrendsLocalInput(value: string): number | null {
  const match = LOCAL_INPUT_PATTERN.exec(value.trim())
  if (!match) {
    return null
  }

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = match[6] === undefined ? 0 : Number(match[6])

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null
  }

  const parsed = new Date(year, month - 1, day, hour, minute, second, 0)
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day ||
    parsed.getHours() !== hour ||
    parsed.getMinutes() !== minute ||
    parsed.getSeconds() !== second
  ) {
    return null
  }

  return parsed.getTime()
}

export function createDispatchTrendsPresetRange(
  preset: DispatchTrendsPreset,
  now: Date | number = Date.now(),
): DispatchTrendsRange {
  const endMs = typeof now === 'number' ? now : now.getTime()
  const safeEndMs = Number.isFinite(endMs) ? endMs : Date.now()
  const startMs = safeEndMs - DISPATCH_TRENDS_PRESET_DURATIONS_MS[preset]

  return {
    dateStart: new Date(startMs).toISOString(),
    dateEnd: new Date(safeEndMs).toISOString(),
  }
}

/**
 * Resolves the earliest permitted timestamp (ms) from optional retention bounds.
 * `retentionMs === undefined` defaults to DISPATCH_TRENDS_RETENTION_MS (7d),
 * `retentionMs === null` removes the sliding age limit, and when both
 * `retentionMs` and `minTimestampMs` are active the stricter floor wins.
 */
export function resolveDispatchTrendsRetentionMinMs(
  nowMs: number = Date.now(),
  retention?: DispatchTrendsRetentionConfig,
): number | null {
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now()
  const rawRetentionMs = retention?.retentionMs
  let retentionFloor: number | null = null

  if (rawRetentionMs === undefined) {
    retentionFloor = safeNowMs - DISPATCH_TRENDS_RETENTION_MS
  } else if (rawRetentionMs !== null) {
    const effectiveRetentionMs = Number.isFinite(rawRetentionMs)
      ? Math.max(0, rawRetentionMs)
      : DISPATCH_TRENDS_RETENTION_MS
    retentionFloor = safeNowMs - effectiveRetentionMs
  }

  const rawMinTimestampMs = retention?.minTimestampMs
  const minTimestampFloor =
    typeof rawMinTimestampMs === 'number' && Number.isFinite(rawMinTimestampMs)
      ? rawMinTimestampMs
      : null

  if (retentionFloor !== null && minTimestampFloor !== null) {
    return Math.max(retentionFloor, minTimestampFloor)
  }

  return retentionFloor ?? minTimestampFloor
}

/**
 * Filters relative presets so options wider than active retention bounds are excluded.
 */
export function filterAvailableDispatchTrendsPresets(
  retention?: DispatchTrendsRetentionConfig,
  nowMs: number = Date.now(),
  presets: readonly DispatchTrendsPreset[] = DISPATCH_TRENDS_PRESETS,
): DispatchTrendsPreset[] {
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now()
  const minAllowed = resolveDispatchTrendsRetentionMinMs(safeNowMs, retention)

  if (minAllowed === null) {
    return [...presets]
  }

  const availableSpanMs = safeNowMs - minAllowed
  return presets.filter((preset) => DISPATCH_TRENDS_PRESET_DURATIONS_MS[preset] <= availableSpanMs)
}

export function clampDispatchTrendsWindowToRetention(
  viewStart: number,
  viewEnd: number,
  nowMs: number = Date.now(),
  minSpanMs: number = DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
  retention?: DispatchTrendsRetentionConfig,
): DispatchTrendsViewportWindow {
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now()
  const minAllowed = resolveDispatchTrendsRetentionMinMs(safeNowMs, retention)
  const requestedMinSpan = Number.isFinite(minSpanMs)
    ? Math.max(1, minSpanMs)
    : DISPATCH_TRENDS_MIN_VIEW_SPAN_MS
  const safeMinSpan =
    minAllowed === null
      ? requestedMinSpan
      : Math.min(Math.max(0, safeNowMs - minAllowed), requestedMinSpan)

  if (!Number.isFinite(viewStart) || !Number.isFinite(viewEnd)) {
    const fallbackStart = safeNowMs - DISPATCH_TRENDS_PRESET_DURATIONS_MS['1h']
    return {
      viewStart:
        minAllowed === null
          ? fallbackStart
          : Math.min(safeNowMs, Math.max(minAllowed, fallbackStart)),
      viewEnd: safeNowMs,
    }
  }

  const orderedStart = Math.min(viewStart, viewEnd)
  const orderedEnd = Math.max(viewStart, viewEnd)
  let start = Math.min(
    safeNowMs,
    minAllowed === null ? orderedStart : Math.max(minAllowed, orderedStart),
  )
  let end = Math.min(
    safeNowMs,
    minAllowed === null ? orderedEnd : Math.max(minAllowed, orderedEnd),
  )

  if (end - start < safeMinSpan) {
    end = Math.min(safeNowMs, start + safeMinSpan)
    if (end - start < safeMinSpan) {
      const candidateStart = end - safeMinSpan
      start = minAllowed === null ? candidateStart : Math.max(minAllowed, candidateStart)
    }
  }

  return {
    viewStart: Math.round(start),
    viewEnd: Math.round(end),
  }
}

export function computeDispatchTrendsOverscanWindow(
  viewStart: number,
  viewEnd: number,
  nowMs: number = Date.now(),
  overscanRatio: number = DISPATCH_TRENDS_OVERSCAN_RATIO,
  retention?: DispatchTrendsRetentionConfig,
): DispatchTrendsOverscanWindow {
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now()
  const clamped = clampDispatchTrendsWindowToRetention(
    viewStart,
    viewEnd,
    safeNowMs,
    DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
    retention,
  )
  const minAllowed = resolveDispatchTrendsRetentionMinMs(safeNowMs, retention)
  const viewSpan = Math.max(DISPATCH_TRENDS_MIN_VIEW_SPAN_MS, clamped.viewEnd - clamped.viewStart)
  const safeRatio = Number.isFinite(overscanRatio) && overscanRatio >= 0 ? overscanRatio : 0
  const overscanMs = Math.round(viewSpan * safeRatio)
  const rawFetchStart = clamped.viewStart - overscanMs
  const fetchStart = minAllowed === null ? rawFetchStart : Math.max(minAllowed, rawFetchStart)
  const fetchEnd = Math.min(safeNowMs, clamped.viewEnd + overscanMs)

  return {
    fetchStart,
    fetchEnd,
    dateStart: new Date(fetchStart).toISOString(),
    dateEnd: new Date(fetchEnd).toISOString(),
  }
}

export function createDispatchTrendsDefaultRange(now: Date = new Date()): DispatchTrendsRange {
  const dateEnd = now.toISOString()
  const dateStart = new Date(now.getTime() - 60 * 60 * 1_000).toISOString()

  return {
    dateStart,
    dateEnd,
  }
}

export function createDispatchTrendsDefaultFilter(
  edgeId: string | null,
  now: Date = new Date(),
): DispatchTrendsFilter {
  return {
    edgeId,
    deviceId: null,
    metric: null,
    valueMode: 'avg',
    viewMode: 'both',
    maxPoints: TELEMETRY_HISTORY_DEFAULT_MAX_POINTS,
    ...createDispatchTrendsDefaultRange(now),
  }
}

export function selectDispatchTrendsNumericMetricOptions(
  catalog: EdgeCapabilitiesCatalogSnapshot | null | undefined,
): DispatchTrendsNumericMetricOption[] {
  if (!catalog) {
    return []
  }

  return catalog.telemetry
    .map((entry) => createNumericMetricOption(entry))
    .filter((entry): entry is DispatchTrendsNumericMetricOption => entry !== null)
}

export function createDispatchTrendsRequestKey(descriptor: DispatchTrendsRequestDescriptor): string {
  return [
    descriptor.edgeId,
    descriptor.deviceId,
    descriptor.metric,
    descriptor.dateStart,
    descriptor.dateEnd,
    String(descriptor.maxPoints),
  ].join('\u001f')
}

export function createDispatchTrendsRequestGuard(
  requestId: number,
  descriptor: DispatchTrendsRequestDescriptor,
): DispatchTrendsRequestGuard {
  return {
    requestId,
    key: createDispatchTrendsRequestKey(descriptor),
  }
}

export function isDispatchTrendsRequestCurrent(
  activeGuard: DispatchTrendsRequestGuard | null,
  responseGuard: DispatchTrendsRequestGuard,
): boolean {
  return activeGuard?.requestId === responseGuard.requestId && activeGuard.key === responseGuard.key
}

export function projectDispatchTrendsHistoryResponse(
  response: TelemetryHistoryResponseWithOptionalPointTime,
  valueMode: DispatchTrendsValueMode,
): DispatchTrendsProjection {
  const normalizedSeries = response.series.map((point) => normalizeHistoryPoint(point))
  const normalizedResponse: TelemetryHistoryResponse = {
    ...response,
    series: normalizedSeries,
  }

  return {
    response: normalizedResponse,
    valueMode,
    chartPoints: normalizedSeries.map((point) => ({
      timeStart: point.timeStart,
      timeEnd: point.timeEnd,
      pointTime: point.pointTime,
      value: point[valueMode],
    })),
    tableRows: normalizedSeries.map((point) => ({
      timeStart: point.timeStart,
      timeEnd: point.timeEnd,
      pointTime: point.pointTime,
      min: point.min,
      max: point.max,
      avg: point.avg,
      last: point.last,
      count: point.count,
    })),
  }
}

export function formatDispatchTrendsTimestamp(value: string, locale?: string): string {
  const timestamp = parseTime(value)
  if (timestamp === null) {
    return value
  }

  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(timestamp))
}

export function formatDispatchTrendsNumber(value: number): string {
  return new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 3,
    useGrouping: false,
  }).format(value)
}
