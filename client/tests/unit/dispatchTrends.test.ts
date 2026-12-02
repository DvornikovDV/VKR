import { describe, expect, it } from 'vitest'
import {
  clampDispatchTrendsWindowToRetention,
  computeDispatchTrendsOverscanWindow,
  createDispatchTrendsDefaultFilter,
  createDispatchTrendsPresetRange,
  DISPATCH_TRENDS_OVERSCAN_RATIO,
  DISPATCH_TRENDS_PRESETS,
  DISPATCH_TRENDS_RETENTION_MS,
  DISPATCH_TRENDS_VALUE_MODES,
  filterAvailableDispatchTrendsPresets,
  formatDispatchTrendsLocalInput,
  formatDispatchTrendsTimestamp,
  parseDispatchTrendsLocalInput,
  projectDispatchTrendsHistoryResponse,
  resolveDispatchTrendsRetentionMinMs,
  selectDispatchTrendsNumericMetricOptions,
  type DispatchTrendsRetentionConfig,
} from '@/features/dispatch/model/trends'
import { TELEMETRY_HISTORY_DEFAULT_MAX_POINTS } from '@/shared/api/telemetryHistory'
import type { EdgeCapabilitiesCatalogSnapshot } from '@/shared/api/edgeServersCanonical'

describe('dispatch trends helpers', () => {
  it('keeps metric choices limited to catalog telemetry entries with valueType number', () => {
    const catalog: EdgeCapabilitiesCatalogSnapshot = {
      edgeServerId: 'edge-1',
      telemetry: [
        {
          deviceId: 'pump-1',
          metric: 'temperature',
          valueType: 'number',
          label: 'Pump temperature',
        },
        {
          deviceId: 'pump-1',
          metric: 'running',
          valueType: 'boolean',
          label: 'Pump running',
        },
        {
          deviceId: 'pump-1',
          metric: 'legacyPressure',
          label: 'Legacy pressure without type',
        },
      ],
      commands: [],
    }

    expect(selectDispatchTrendsNumericMetricOptions(catalog)).toEqual([
      {
        id: 'pump-1:temperature',
        deviceId: 'pump-1',
        metric: 'temperature',
        valueType: 'number',
        label: 'Pump temperature',
      },
    ])
  })

  it('derives a bounded default range and default request controls for the selected edge', () => {
    const now = new Date('2026-05-13T10:15:30.000Z')

    expect(createDispatchTrendsDefaultFilter('edge-1', now)).toEqual({
      edgeId: 'edge-1',
      deviceId: null,
      metric: null,
      valueMode: 'avg',
      viewMode: 'both',
      maxPoints: TELEMETRY_HISTORY_DEFAULT_MAX_POINTS,
      dateStart: '2026-05-13T09:15:30.000Z',
      dateEnd: '2026-05-13T10:15:30.000Z',
    })
  })

  it('projects chart and table rows from the same history response with midpoint fallback', () => {
    const response = {
      edgeId: 'edge-1',
      deviceId: 'pump-1',
      metric: 'temperature',
      dateStart: '2026-05-13T10:00:00.000Z',
      dateEnd: '2026-05-13T10:10:00.000Z',
      maxPoints: 300,
      series: [
        {
          timeStart: '2026-05-13T10:00:00.000Z',
          timeEnd: '2026-05-13T10:10:00.000Z',
          min: 20,
          max: 30,
          avg: 25,
          last: 29,
          count: 600,
        },
      ],
    }

    const projection = projectDispatchTrendsHistoryResponse(response, 'last')

    expect(projection.response.series).toEqual([
      {
        ...response.series[0],
        pointTime: '2026-05-13T10:05:00.000Z',
      },
    ])
    expect(projection.chartPoints).toEqual([
      {
        timeStart: '2026-05-13T10:00:00.000Z',
        timeEnd: '2026-05-13T10:10:00.000Z',
        pointTime: '2026-05-13T10:05:00.000Z',
        value: 29,
      },
    ])
    expect(projection.tableRows).toEqual([
      {
        timeStart: '2026-05-13T10:00:00.000Z',
        timeEnd: '2026-05-13T10:10:00.000Z',
        pointTime: '2026-05-13T10:05:00.000Z',
        min: 20,
        max: 30,
        avg: 25,
        last: 29,
        count: 600,
      },
    ])
    expect(projection.chartPoints[0].pointTime).toBe(projection.tableRows[0].pointTime)
    expect(projection.response.series[0].pointTime).toBe(projection.chartPoints[0].pointTime)
  })

  it('projects every numeric aggregate as a chart value mode', () => {
    const response = {
      edgeId: 'edge-1',
      deviceId: 'pump-1',
      metric: 'temperature',
      dateStart: '2026-05-13T10:00:00.000Z',
      dateEnd: '2026-05-13T10:10:00.000Z',
      maxPoints: 300,
      series: [
        {
          timeStart: '2026-05-13T10:00:00.000Z',
          timeEnd: '2026-05-13T10:10:00.000Z',
          pointTime: '2026-05-13T10:05:00.000Z',
          min: 20,
          max: 30,
          avg: 25,
          last: 29,
          count: 600,
        },
      ],
    }

    expect(DISPATCH_TRENDS_VALUE_MODES).toEqual(['min', 'max', 'avg', 'last'])
    expect(
      DISPATCH_TRENDS_VALUE_MODES.map((valueMode) =>
        projectDispatchTrendsHistoryResponse(response, valueMode).chartPoints[0].value,
      ),
    ).toEqual([20, 30, 25, 29])
  })

  it('formats rendered timestamps with local 24-hour time', () => {
    const isoValue = '2026-05-13T10:15:30.000Z'
    const formatted = formatDispatchTrendsTimestamp(isoValue, 'en-US')

    expect(formatted).toBe(
      new Intl.DateTimeFormat('en-US', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(new Date(isoValue)),
    )
    expect(formatted).not.toMatch(/\bAM\b|\bPM\b/i)
    expect(formatDispatchTrendsTimestamp('not-a-date')).toBe('not-a-date')
  })

  it('formats and parses 24-hour local YYYY-MM-DD HH:mm[:ss] input values', () => {
    const localDate = new Date(2026, 4, 13, 15, 50, 9)
    const pad = (part: number) => String(part).padStart(2, '0')
    const expectedLocal = [
      localDate.getFullYear(),
      '-',
      pad(localDate.getMonth() + 1),
      '-',
      pad(localDate.getDate()),
      ' ',
      pad(localDate.getHours()),
      ':',
      pad(localDate.getMinutes()),
      ':',
      pad(localDate.getSeconds()),
    ].join('')

    expect(formatDispatchTrendsLocalInput(localDate.toISOString())).toBe(expectedLocal)
    expect(formatDispatchTrendsLocalInput('not-a-date')).toBe('')

    expect(parseDispatchTrendsLocalInput('2026-05-13 15:50')).toBe(
      new Date(2026, 4, 13, 15, 50, 0).getTime(),
    )
    expect(parseDispatchTrendsLocalInput('2026-05-13 15:50:09')).toBe(localDate.getTime())
    expect(parseDispatchTrendsLocalInput('2026-02-30 12:00')).toBeNull()
    expect(parseDispatchTrendsLocalInput('2026-05-13 25:00')).toBeNull()
    expect(parseDispatchTrendsLocalInput('2026-05-13 03:50 PM')).toBeNull()
    expect(parseDispatchTrendsLocalInput('not-a-date')).toBeNull()
  })

  it('creates interval presets anchored to now and clamps retention + 0.25 overscan windows', () => {
    const now = new Date('2026-05-13T12:00:00.000Z')
    const nowMs = now.getTime()

    expect(DISPATCH_TRENDS_PRESETS).toEqual(['15m', '1h', '6h', '24h', '7d'])
    expect(createDispatchTrendsPresetRange('15m', now)).toEqual({
      dateStart: new Date(nowMs - 15 * 60 * 1_000).toISOString(),
      dateEnd: now.toISOString(),
    })
    expect(createDispatchTrendsPresetRange('7d', now)).toEqual({
      dateStart: new Date(nowMs - DISPATCH_TRENDS_RETENTION_MS).toISOString(),
      dateEnd: now.toISOString(),
    })

    const clamped = clampDispatchTrendsWindowToRetention(
      nowMs - DISPATCH_TRENDS_RETENTION_MS - 30 * 60 * 1_000,
      nowMs + 10 * 60 * 1_000,
      nowMs,
    )
    expect(clamped).toEqual({
      viewStart: nowMs - DISPATCH_TRENDS_RETENTION_MS,
      viewEnd: nowMs,
    })

    expect(DISPATCH_TRENDS_OVERSCAN_RATIO).toBe(0.25)

    const midStart = nowMs - 3 * 60 * 60 * 1_000
    const midEnd = nowMs - 2 * 60 * 60 * 1_000
    const midOverscan = computeDispatchTrendsOverscanWindow(midStart, midEnd, nowMs)
    expect(midOverscan).toEqual({
      fetchStart: midStart - 15 * 60 * 1_000,
      fetchEnd: midEnd + 15 * 60 * 1_000,
      dateStart: new Date(midStart - 15 * 60 * 1_000).toISOString(),
      dateEnd: new Date(midEnd + 15 * 60 * 1_000).toISOString(),
    })

    const edgeOverscan = computeDispatchTrendsOverscanWindow(
      nowMs - 60 * 60 * 1_000,
      nowMs,
      nowMs,
    )
    expect(edgeOverscan.fetchStart).toBe(nowMs - 75 * 60 * 1_000)
    expect(edgeOverscan.fetchEnd).toBe(nowMs)
  })

  it('resolves retention lower bounds distinguishing undefined (7d), null (unbounded), and minTimestampMs', () => {
    const nowMs = Date.parse('2026-12-01T12:00:00.000Z')
    const ninetyDaysMs = 90 * 24 * 60 * 60 * 1_000

    expect(resolveDispatchTrendsRetentionMinMs(nowMs)).toBe(nowMs - DISPATCH_TRENDS_RETENTION_MS)
    expect(resolveDispatchTrendsRetentionMinMs(nowMs, {})).toBe(
      nowMs - DISPATCH_TRENDS_RETENTION_MS,
    )
    expect(resolveDispatchTrendsRetentionMinMs(nowMs, { retentionMs: null })).toBeNull()
    expect(
      resolveDispatchTrendsRetentionMinMs(nowMs, { retentionMs: null, minTimestampMs: null }),
    ).toBeNull()

    const strictFloorMs = nowMs - 10 * 24 * 60 * 60 * 1_000
    const olderFloorMs = nowMs - 120 * 24 * 60 * 60 * 1_000
    expect(
      resolveDispatchTrendsRetentionMinMs(nowMs, {
        retentionMs: null,
        minTimestampMs: strictFloorMs,
      }),
    ).toBe(strictFloorMs)
    expect(
      resolveDispatchTrendsRetentionMinMs(nowMs, { retentionMs: ninetyDaysMs }),
    ).toBe(nowMs - ninetyDaysMs)
    expect(
      resolveDispatchTrendsRetentionMinMs(nowMs, {
        retentionMs: ninetyDaysMs,
        minTimestampMs: strictFloorMs,
      }),
    ).toBe(strictFloorMs)
    expect(
      resolveDispatchTrendsRetentionMinMs(nowMs, {
        retentionMs: ninetyDaysMs,
        minTimestampMs: olderFloorMs,
      }),
    ).toBe(nowMs - ninetyDaysMs)
    expect(
      resolveDispatchTrendsRetentionMinMs(nowMs, { minTimestampMs: olderFloorMs }),
    ).toBe(nowMs - DISPATCH_TRENDS_RETENTION_MS)
  })

  it('parameterizes clampDispatchTrendsWindowToRetention and computeDispatchTrendsOverscanWindow across 7d, 90d, combined, and unbounded configs', () => {
    const nowMs = Date.parse('2026-12-01T12:00:00.000Z')
    const dayMs = 24 * 60 * 60 * 1_000
    const ninetyDaysConfig: DispatchTrendsRetentionConfig = { retentionMs: 90 * dayMs }
    const unboundedConfig: DispatchTrendsRetentionConfig = { retentionMs: null }
    const combinedConfig: DispatchTrendsRetentionConfig = {
      retentionMs: 90 * dayMs,
      minTimestampMs: nowMs - 10 * dayMs,
    }

    expect(
      clampDispatchTrendsWindowToRetention(nowMs - 31 * dayMs, nowMs - 30 * dayMs, nowMs, 1_000, ninetyDaysConfig),
    ).toEqual({
      viewStart: nowMs - 31 * dayMs,
      viewEnd: nowMs - 30 * dayMs,
    })

    expect(
      clampDispatchTrendsWindowToRetention(nowMs - 95 * dayMs, nowMs - 85 * dayMs, nowMs, 1_000, ninetyDaysConfig),
    ).toEqual({
      viewStart: nowMs - 90 * dayMs,
      viewEnd: nowMs - 85 * dayMs,
    })

    expect(
      clampDispatchTrendsWindowToRetention(
        nowMs - 365 * dayMs,
        nowMs + 5 * 60 * 1_000,
        nowMs,
        1_000,
        unboundedConfig,
      ),
    ).toEqual({
      viewStart: nowMs - 365 * dayMs,
      viewEnd: nowMs,
    })

    expect(
      clampDispatchTrendsWindowToRetention(nowMs - 20 * dayMs, nowMs - 5 * dayMs, nowMs, 1_000, combinedConfig),
    ).toEqual({
      viewStart: nowMs - 10 * dayMs,
      viewEnd: nowMs - 5 * dayMs,
    })

    const overscan90d = computeDispatchTrendsOverscanWindow(
      nowMs - 89 * dayMs,
      nowMs - 85 * dayMs,
      nowMs,
      0.25,
      ninetyDaysConfig,
    )
    expect(overscan90d.fetchStart).toBe(nowMs - 90 * dayMs)
    expect(overscan90d.fetchEnd).toBe(nowMs - 84 * dayMs)

    const overscanUnbounded = computeDispatchTrendsOverscanWindow(
      nowMs - 200 * dayMs,
      nowMs - 196 * dayMs,
      nowMs,
      0.25,
      unboundedConfig,
    )
    expect(overscanUnbounded.fetchStart).toBe(nowMs - 201 * dayMs)
    expect(overscanUnbounded.fetchEnd).toBe(nowMs - 195 * dayMs)
  })

  it('filters available presets against active retention and minTimestampMs bounds', () => {
    const nowMs = Date.parse('2026-12-01T12:00:00.000Z')
    const hourMs = 60 * 60 * 1_000
    const dayMs = 24 * hourMs

    expect(filterAvailableDispatchTrendsPresets(undefined, nowMs)).toEqual([
      '15m',
      '1h',
      '6h',
      '24h',
      '7d',
    ])
    expect(filterAvailableDispatchTrendsPresets({ retentionMs: null }, nowMs)).toEqual([
      '15m',
      '1h',
      '6h',
      '24h',
      '7d',
    ])
    expect(filterAvailableDispatchTrendsPresets({ retentionMs: 90 * dayMs }, nowMs)).toEqual([
      '15m',
      '1h',
      '6h',
      '24h',
      '7d',
    ])
    expect(filterAvailableDispatchTrendsPresets({ retentionMs: 6 * hourMs }, nowMs)).toEqual([
      '15m',
      '1h',
      '6h',
    ])
    expect(
      filterAvailableDispatchTrendsPresets(
        { retentionMs: 7 * dayMs, minTimestampMs: nowMs - 90 * 60 * 1_000 },
        nowMs,
      ),
    ).toEqual(['15m', '1h'])
    expect(filterAvailableDispatchTrendsPresets({ retentionMs: 5 * 60 * 1_000 }, nowMs)).toEqual(
      [],
    )
  })
})
