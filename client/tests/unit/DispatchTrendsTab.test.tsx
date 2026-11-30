import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DispatchTrendsTab } from '@/features/dispatch/components/DispatchTrendsTab'
import { formatDispatchTrendsLocalInput } from '@/features/dispatch/model/trends'
import type { DispatchWorkspaceContextSnapshot } from '@/features/dispatch/model/types'
import { getEdgeServerCatalog } from '@/shared/api/edgeServers'
import { getTelemetryHistory, type TelemetryHistoryResponse } from '@/shared/api/telemetryHistory'
import { createMockAssignedEdgeServer } from '../fixtures/factories'

vi.mock('@/shared/api/edgeServers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/edgeServers')>()
  return {
    ...actual,
    getEdgeServerCatalog: vi.fn(),
  }
})

vi.mock('@/shared/api/telemetryHistory', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/telemetryHistory')>()
  return {
    ...actual,
    getTelemetryHistory: vi.fn(),
  }
})

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve
    reject = promiseReject
  })

  return { promise, resolve, reject }
}

function createWorkspaceContext(edgeId: string): DispatchWorkspaceContextSnapshot {
  return {
    status: 'ready',
    routeState: {
      tabId: 'trends',
      diagramId: 'diagram-1',
      edgeId,
      selectionSource: 'route-prefill',
    },
    diagramOptions: [],
    edgeOptions: [],
    bindingProfiles: [],
    selection: {
      diagramId: 'diagram-1',
      edgeId,
      selectedDiagram: {
        _id: 'diagram-1',
        name: 'Dispatch diagram',
        layout: {},
        updatedAt: '2026-05-13T09:00:00.000Z',
      },
      selectedEdge: createMockAssignedEdgeServer({
        _id: edgeId,
        name: edgeId === 'edge-1' ? 'Primary Edge' : 'Backup Edge',
      }),
      selectedBindingProfile: null,
    },
    dashboardRuntime: {
      savedDiagram: null,
      edgeCatalog: null,
      edgeCatalogStatus: 'idle',
      edgeCatalogError: null,
    },
    recoveryState: 'ready',
    errorMessage: null,
  }
}

function createHistoryResponse(
  edgeId: string,
  deviceId: string,
  metric: string,
  nowMs: number = Date.now(),
): TelemetryHistoryResponse {
  const bucketStartIso = new Date(nowMs - 30 * 60 * 1_000).toISOString()
  const bucketEndIso = new Date(nowMs - 25 * 60 * 1_000).toISOString()
  const pointTimeIso = new Date(nowMs - 27.5 * 60 * 1_000).toISOString()

  return {
    edgeId,
    deviceId,
    metric,
    dateStart: new Date(nowMs - 60 * 60 * 1_000).toISOString(),
    dateEnd: new Date(nowMs).toISOString(),
    maxPoints: 300,
    series: [
      {
        timeStart: bucketStartIso,
        timeEnd: bucketEndIso,
        pointTime: pointTimeIso,
        min: 10,
        max: 20,
        avg: 15,
        last: 19,
        count: 60,
      },
    ],
  }
}

describe('DispatchTrendsTab', () => {
  beforeEach(() => {
    vi.mocked(getEdgeServerCatalog).mockReset()
    vi.mocked(getTelemetryHistory).mockReset()
  })

  it('loads selected Edge catalog and requests typed telemetry history from selected numeric controls', async () => {
    vi.mocked(getEdgeServerCatalog).mockResolvedValue({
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
      ],
      commands: [],
    })
    const initialHistory = createHistoryResponse('edge-1', 'pump-1', 'temperature')
    vi.mocked(getTelemetryHistory).mockResolvedValue(initialHistory)

    render(<DispatchTrendsTab workspaceContext={createWorkspaceContext('edge-1')} />)

    const metricSelect = await screen.findByRole('combobox', {
      name: 'Числовая метрика телеметрии',
    })
    expect(getEdgeServerCatalog).toHaveBeenCalledWith('edge-1')
    expect(within(metricSelect).getByRole('option', { name: 'Pump temperature' })).toBeInTheDocument()
    expect(within(metricSelect).queryByRole('option', { name: 'Pump running' })).not.toBeInTheDocument()

    await userEvent.selectOptions(metricSelect, 'pump-1:temperature')
    await userEvent.click(screen.getByRole('button', { name: 'Обновить тренды' }))

    await waitFor(() => {
      expect(getTelemetryHistory).toHaveBeenCalledWith(
        expect.objectContaining({
          edgeId: 'edge-1',
          deviceId: 'pump-1',
          metric: 'temperature',
          maxPoints: 300,
        }),
        expect.objectContaining({
          signal: expect.any(AbortSignal),
        }),
      )
    })
    expect(await screen.findByTestId('dispatch-trends-history-summary')).toHaveTextContent(
      'edge-1 / pump-1 / temperature',
    )
    expect(screen.getByTestId('dispatch-trends-chart')).toHaveAttribute('data-value-mode', 'avg')

    await userEvent.click(screen.getByRole('radio', { name: 'max' }))
    expect(screen.getByTestId('dispatch-trends-chart')).toHaveAttribute('data-value-mode', 'max')
    expect(getTelemetryHistory).toHaveBeenCalledTimes(1)

    const table = screen.getByTestId('dispatch-trends-table')
    expect(within(table).getByRole('columnheader', { name: 'Начало' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: 'Конец' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: 'min' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: 'max' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: 'Среднее' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: 'Последнее' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: 'Количество' })).toBeInTheDocument()
    expect(table.querySelector(`time[datetime="${initialHistory.series[0].timeStart}"]`)).toBeInTheDocument()
    expect(table.querySelector(`time[datetime="${initialHistory.series[0].timeEnd}"]`)).toBeInTheDocument()
    expect(within(table).getByText('10')).toBeInTheDocument()
    expect(within(table).getByText('20')).toBeInTheDocument()
    expect(within(table).getByText('15')).toBeInTheDocument()
    expect(within(table).getByText('19')).toBeInTheDocument()
    expect(within(table).getByText('60')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('radio', { name: 'table' }))
    expect(screen.queryByTestId('dispatch-trends-chart')).not.toBeInTheDocument()
    expect(screen.getByTestId('dispatch-trends-table')).toBeInTheDocument()
    expect(getTelemetryHistory).toHaveBeenCalledTimes(1)

    await userEvent.click(screen.getByRole('radio', { name: 'chart' }))
    expect(screen.getByTestId('dispatch-trends-chart')).toBeInTheDocument()
    expect(screen.queryByTestId('dispatch-trends-table')).not.toBeInTheDocument()
    expect(getTelemetryHistory).toHaveBeenCalledTimes(1)
  })

  it('ignores stale history when the selected Edge changes before the old request resolves', async () => {
    const edgeOneHistory = createDeferred<TelemetryHistoryResponse>()
    const edgeTwoHistory = createDeferred<TelemetryHistoryResponse>()

    vi.mocked(getEdgeServerCatalog).mockImplementation(async (edgeId: string) => ({
      edgeServerId: edgeId,
      telemetry: [
        {
          deviceId: edgeId === 'edge-1' ? 'pump-1' : 'pump-2',
          metric: edgeId === 'edge-1' ? 'temperature' : 'pressure',
          valueType: 'number',
          label: edgeId === 'edge-1' ? 'Pump temperature' : 'Pump pressure',
        },
      ],
      commands: [],
    }))
    vi.mocked(getTelemetryHistory).mockImplementation((params) => {
      return params.edgeId === 'edge-1' ? edgeOneHistory.promise : edgeTwoHistory.promise
    })

    const { rerender } = render(
      <DispatchTrendsTab workspaceContext={createWorkspaceContext('edge-1')} />,
    )
    await userEvent.selectOptions(
      await screen.findByRole('combobox', { name: 'Числовая метрика телеметрии' }),
      'pump-1:temperature',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Обновить тренды' }))

    rerender(<DispatchTrendsTab workspaceContext={createWorkspaceContext('edge-2')} />)
    await userEvent.selectOptions(
      await screen.findByRole('combobox', { name: 'Числовая метрика телеметрии' }),
      'pump-2:pressure',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Обновить тренды' }))

    edgeTwoHistory.resolve(createHistoryResponse('edge-2', 'pump-2', 'pressure'))
    expect(await screen.findByTestId('dispatch-trends-history-summary')).toHaveTextContent(
      'edge-2 / pump-2 / pressure',
    )

    edgeOneHistory.resolve(createHistoryResponse('edge-1', 'pump-1', 'temperature'))
    await waitFor(() => {
      expect(screen.getByTestId('dispatch-trends-history-summary')).toHaveTextContent(
        'edge-2 / pump-2 / pressure',
      )
    })
  })

  it('supports interval presets (15m..7d), explicit-commit 24h Start/End (Enter/blur), and invalid input guard', async () => {
    vi.mocked(getEdgeServerCatalog).mockResolvedValue({
      edgeServerId: 'edge-1',
      telemetry: [
        {
          deviceId: 'pump-1',
          metric: 'temperature',
          valueType: 'number',
          label: 'Pump temperature',
        },
      ],
      commands: [],
    })
    const initialHistory = createHistoryResponse('edge-1', 'pump-1', 'temperature')
    vi.mocked(getTelemetryHistory).mockResolvedValue(initialHistory)

    render(<DispatchTrendsTab workspaceContext={createWorkspaceContext('edge-1')} />)

    const metricSelect = await screen.findByRole('combobox', {
      name: 'Числовая метрика телеметрии',
    })
    await userEvent.selectOptions(metricSelect, 'pump-1:temperature')
    await userEvent.click(screen.getByRole('button', { name: 'Обновить тренды' }))

    await waitFor(() => {
      expect(getTelemetryHistory).toHaveBeenCalledTimes(1)
    })

    for (const preset of ['15m', '1h', '6h', '24h', '7d']) {
      expect(screen.getByRole('button', { name: preset })).toBeInTheDocument()
    }

    const startInput = screen.getByRole('textbox', { name: 'Дата начала' }) as HTMLInputElement
    const endInput = screen.getByRole('textbox', { name: 'Дата окончания' }) as HTMLInputElement
    expect(startInput.value).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
    expect(endInput.value).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)

    await userEvent.click(screen.getByRole('button', { name: '6h' }))
    await waitFor(() => {
      expect(getTelemetryHistory).toHaveBeenCalledTimes(2)
    })
    const presetCall = vi.mocked(getTelemetryHistory).mock.calls[1]
    expect(presetCall[1]).toEqual(expect.objectContaining({ signal: expect.any(AbortSignal) }))
    const presetSpanMs = Date.parse(presetCall[0].date_end) - Date.parse(presetCall[0].date_start)
    expect(presetSpanMs).toBeGreaterThanOrEqual(6 * 60 * 60 * 1_000)

    const nowMs = Math.floor(Date.now() / 1_000) * 1_000
    const customStartMs = nowMs - 2 * 60 * 60 * 1_000
    const customEndMs = nowMs - 60 * 60 * 1_000
    const customStartText = formatDispatchTrendsLocalInput(customStartMs)
    const customEndText = formatDispatchTrendsLocalInput(customEndMs)

    await userEvent.clear(startInput)
    await userEvent.type(startInput, customStartText)
    await userEvent.clear(endInput)
    await userEvent.type(endInput, customEndText.slice(0, -1))
    expect(getTelemetryHistory).toHaveBeenCalledTimes(2)

    await userEvent.type(endInput, `${customEndText.slice(-1)}{Enter}`)
    await waitFor(() => {
      expect(getTelemetryHistory).toHaveBeenCalledTimes(3)
    })
    const enterCall = vi.mocked(getTelemetryHistory).mock.calls[2]
    expect(enterCall[0]).toEqual(
      expect.objectContaining({
        date_start: new Date(customStartMs - 15 * 60 * 1_000).toISOString(),
        date_end: new Date(customEndMs + 15 * 60 * 1_000).toISOString(),
      }),
    )
    expect(enterCall[1]).toEqual(expect.objectContaining({ signal: expect.any(AbortSignal) }))

    const blurStartMs = nowMs - 3 * 60 * 60 * 1_000
    await userEvent.clear(startInput)
    await userEvent.type(startInput, formatDispatchTrendsLocalInput(blurStartMs))
    expect(getTelemetryHistory).toHaveBeenCalledTimes(3)
    fireEvent.blur(startInput)

    await waitFor(() => {
      expect(getTelemetryHistory).toHaveBeenCalledTimes(4)
    })
    const blurCall = vi.mocked(getTelemetryHistory).mock.calls[3]
    expect(blurCall[0]).toEqual(
      expect.objectContaining({
        date_start: new Date(blurStartMs - 30 * 60 * 1_000).toISOString(),
        date_end: new Date(customEndMs + 30 * 60 * 1_000).toISOString(),
      }),
    )

    await userEvent.clear(startInput)
    await userEvent.type(startInput, 'not-a-valid-date{Enter}')
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(getTelemetryHistory).toHaveBeenCalledTimes(4)
  })

  it('reloads active metric on valid maxPoints change without blanking chart and blocks invalid maxPoints', async () => {
    vi.mocked(getEdgeServerCatalog).mockResolvedValue({
      edgeServerId: 'edge-1',
      telemetry: [
        {
          deviceId: 'pump-1',
          metric: 'temperature',
          valueType: 'number',
          label: 'Pump temperature',
        },
      ],
      commands: [],
    })
    const initialHistory = createHistoryResponse('edge-1', 'pump-1', 'temperature')
    vi.mocked(getTelemetryHistory).mockResolvedValue(initialHistory)

    render(<DispatchTrendsTab workspaceContext={createWorkspaceContext('edge-1')} />)

    const metricSelect = await screen.findByRole('combobox', {
      name: 'Числовая метрика телеметрии',
    })
    await userEvent.selectOptions(metricSelect, 'pump-1:temperature')
    await userEvent.click(screen.getByRole('button', { name: 'Обновить тренды' }))
    expect(await screen.findByTestId('dispatch-trends-chart')).toBeInTheDocument()

    const maxPointsInput = screen.getByRole('spinbutton', { name: 'Максимум точек' })
    fireEvent.change(maxPointsInput, { target: { value: '500' } })
    expect(screen.getByTestId('dispatch-trends-chart')).toBeInTheDocument()

    await waitFor(() => {
      expect(getTelemetryHistory).toHaveBeenCalledTimes(2)
    })
    expect(vi.mocked(getTelemetryHistory).mock.calls[1][0]).toEqual(
      expect.objectContaining({ maxPoints: 500 }),
    )
    expect(vi.mocked(getTelemetryHistory).mock.calls[1][1]).toEqual(
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(screen.getByTestId('dispatch-trends-chart')).toBeInTheDocument()

    fireEvent.change(maxPointsInput, { target: { value: '0' } })
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(getTelemetryHistory).toHaveBeenCalledTimes(2)
  })

  it('restores idle state on initial AbortError without surfacing an alert', async () => {
    vi.mocked(getEdgeServerCatalog).mockResolvedValue({
      edgeServerId: 'edge-1',
      telemetry: [
        {
          deviceId: 'pump-1',
          metric: 'temperature',
          valueType: 'number',
          label: 'Pump temperature',
        },
      ],
      commands: [],
    })
    vi.mocked(getTelemetryHistory).mockRejectedValueOnce(new DOMException('Aborted', 'AbortError'))

    render(<DispatchTrendsTab workspaceContext={createWorkspaceContext('edge-1')} />)

    const metricSelect = await screen.findByRole('combobox', {
      name: 'Числовая метрика телеметрии',
    })
    await userEvent.selectOptions(metricSelect, 'pump-1:temperature')
    await userEvent.click(screen.getByRole('button', { name: 'Обновить тренды' }))

    await waitFor(() => {
      expect(getTelemetryHistory).toHaveBeenCalledTimes(1)
    })
    expect(
      await screen.findByText(
        'Выберите числовую метрику и обновите тренды, чтобы загрузить историю телеметрии.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Обновить тренды' })).toBeEnabled()
  })

  it('cancels pending debounce and aborts stale in-flight reload when maxPoints reverts to loaded value', async () => {
    const deferredReload = createDeferred<TelemetryHistoryResponse>()
    const nowMs = Date.now()
    const recentStartIso = new Date(nowMs - 15 * 60 * 1_000).toISOString()
    const recentMidIso = new Date(nowMs - 12 * 60 * 1_000).toISOString()
    const recentEndIso = new Date(nowMs - 10 * 60 * 1_000).toISOString()

    vi.mocked(getEdgeServerCatalog).mockResolvedValue({
      edgeServerId: 'edge-1',
      telemetry: [
        {
          deviceId: 'pump-1',
          metric: 'temperature',
          valueType: 'number',
          label: 'Pump temperature',
        },
      ],
      commands: [],
    })
    vi.mocked(getTelemetryHistory)
      .mockResolvedValueOnce({
        edgeId: 'edge-1',
        deviceId: 'pump-1',
        metric: 'temperature',
        dateStart: new Date(nowMs - 60 * 60 * 1_000).toISOString(),
        dateEnd: new Date(nowMs).toISOString(),
        maxPoints: 300,
        series: [
          {
            timeStart: recentStartIso,
            timeEnd: recentEndIso,
            pointTime: recentMidIso,
            min: 10,
            max: 20,
            avg: 15,
            last: 19,
            count: 60,
          },
        ],
      })
      .mockImplementationOnce(() => deferredReload.promise)

    render(<DispatchTrendsTab workspaceContext={createWorkspaceContext('edge-1')} />)

    const metricSelect = await screen.findByRole('combobox', {
      name: 'Числовая метрика телеметрии',
    })
    await userEvent.selectOptions(metricSelect, 'pump-1:temperature')
    await userEvent.click(screen.getByRole('button', { name: 'Обновить тренды' }))
    expect(await screen.findByTestId('dispatch-trends-chart')).toBeInTheDocument()
    expect(screen.queryByTestId('dispatch-trends-empty-overlay')).not.toBeInTheDocument()

    const maxPointsInput = screen.getByRole('spinbutton', { name: 'Максимум точек' })
    fireEvent.change(maxPointsInput, { target: { value: '500' } })
    fireEvent.change(maxPointsInput, { target: { value: '300' } })

    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(getTelemetryHistory).toHaveBeenCalledTimes(1)

    fireEvent.change(maxPointsInput, { target: { value: '500' } })
    await waitFor(() => {
      expect(getTelemetryHistory).toHaveBeenCalledTimes(2)
    })

    const inFlightSignal = vi.mocked(getTelemetryHistory).mock.calls[1][1]?.signal
    expect(inFlightSignal?.aborted).toBe(false)
    expect(screen.getByTestId('dispatch-trends-reloading-badge')).toBeInTheDocument()

    fireEvent.change(maxPointsInput, { target: { value: '300' } })
    expect(inFlightSignal?.aborted).toBe(true)
    expect(screen.queryByTestId('dispatch-trends-reloading-badge')).not.toBeInTheDocument()

    deferredReload.resolve({
      ...createHistoryResponse('edge-1', 'pump-1', 'temperature'),
      maxPoints: 500,
      series: [],
    })
    await Promise.resolve()
    expect(screen.queryByTestId('dispatch-trends-empty-overlay')).not.toBeInTheDocument()
    expect(screen.getByTestId('dispatch-trends-history-summary')).toHaveTextContent('Count: 60')
  })

  it('normalizes HH:mm range commits without duplicate blur fetch and resets stale draft on preset click', async () => {
    vi.mocked(getEdgeServerCatalog).mockResolvedValue({
      edgeServerId: 'edge-1',
      telemetry: [
        {
          deviceId: 'pump-1',
          metric: 'temperature',
          valueType: 'number',
          label: 'Pump temperature',
        },
      ],
      commands: [],
    })
    const initialHistory = createHistoryResponse('edge-1', 'pump-1', 'temperature')
    vi.mocked(getTelemetryHistory).mockResolvedValue(initialHistory)

    render(<DispatchTrendsTab workspaceContext={createWorkspaceContext('edge-1')} />)

    const metricSelect = await screen.findByRole('combobox', {
      name: 'Числовая метрика телеметрии',
    })
    await userEvent.selectOptions(metricSelect, 'pump-1:temperature')
    await userEvent.click(screen.getByRole('button', { name: 'Обновить тренды' }))
    expect(await screen.findByTestId('dispatch-trends-chart')).toBeInTheDocument()

    const startInput = screen.getByRole('textbox', { name: 'Дата начала' }) as HTMLInputElement
    const endInput = screen.getByRole('textbox', { name: 'Дата окончания' }) as HTMLInputElement
    const minuteNowMs = Math.floor(Date.now() / 60_000) * 60_000
    const fullStart = formatDispatchTrendsLocalInput(minuteNowMs - 2 * 60 * 60 * 1_000)
    const fullEnd = formatDispatchTrendsLocalInput(minuteNowMs - 60 * 60 * 1_000)

    await userEvent.clear(startInput)
    await userEvent.type(startInput, fullStart)
    await userEvent.clear(endInput)
    await userEvent.type(endInput, `${fullEnd}{Enter}`)
    await waitFor(() => {
      expect(getTelemetryHistory).toHaveBeenCalledTimes(2)
    })

    await userEvent.clear(startInput)
    await userEvent.type(startInput, `${fullStart.slice(0, 16)}{Enter}`)
    await waitFor(() => {
      expect(getTelemetryHistory).toHaveBeenCalledTimes(3)
    })
    expect(startInput.value).toBe(fullStart)

    fireEvent.blur(startInput)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(getTelemetryHistory).toHaveBeenCalledTimes(3)

    await userEvent.clear(startInput)
    await userEvent.type(startInput, formatDispatchTrendsLocalInput(minuteNowMs - 4 * 60 * 60 * 1_000))
    await userEvent.click(screen.getByRole('button', { name: '6h' }))
    await waitFor(() => {
      expect(getTelemetryHistory).toHaveBeenCalledTimes(4)
    })

    await userEvent.click(screen.getByRole('button', { name: '1h' }))
    await waitFor(() => {
      expect(getTelemetryHistory).toHaveBeenCalledTimes(5)
    })
    await userEvent.clear(startInput)
    await userEvent.type(startInput, 'not-a-valid-date{Enter}')
    expect(await screen.findByRole('alert')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '1h' }))
    await waitFor(() => {
      expect(getTelemetryHistory).toHaveBeenCalledTimes(6)
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(startInput.value).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  })

  it('excludes overscan points from table and summary, keeps chart mounted on empty window, and cancels superseded background reload via AbortSignal', async () => {
    const nowMs = Date.now()
    const overscanPoint = {
      timeStart: new Date(nowMs - 70 * 60 * 1_000).toISOString(),
      timeEnd: new Date(nowMs - 65 * 60 * 1_000).toISOString(),
      pointTime: new Date(nowMs - 67.5 * 60 * 1_000).toISOString(),
      min: 900,
      max: 920,
      avg: 910,
      last: 915,
      count: 50,
    }
    const visiblePointOne = {
      timeStart: new Date(nowMs - 40 * 60 * 1_000).toISOString(),
      timeEnd: new Date(nowMs - 35 * 60 * 1_000).toISOString(),
      pointTime: new Date(nowMs - 37.5 * 60 * 1_000).toISOString(),
      min: 10,
      max: 20,
      avg: 12,
      last: 14,
      count: 1,
    }
    const visiblePointTwo = {
      timeStart: new Date(nowMs - 20 * 60 * 1_000).toISOString(),
      timeEnd: new Date(nowMs - 15 * 60 * 1_000).toISOString(),
      pointTime: new Date(nowMs - 17.5 * 60 * 1_000).toISOString(),
      min: 18,
      max: 30,
      avg: 24,
      last: 28,
      count: 3,
    }
    const reloadTwoPoint = {
      timeStart: new Date(nowMs - 120 * 60 * 1_000).toISOString(),
      timeEnd: new Date(nowMs - 115 * 60 * 1_000).toISOString(),
      pointTime: new Date(nowMs - 117.5 * 60 * 1_000).toISOString(),
      min: 50,
      max: 60,
      avg: 55,
      last: 58,
      count: 10,
    }
    const deferredReloadOne = createDeferred<TelemetryHistoryResponse>()
    const deferredReloadTwo = createDeferred<TelemetryHistoryResponse>()

    vi.mocked(getEdgeServerCatalog).mockResolvedValue({
      edgeServerId: 'edge-1',
      telemetry: [
        {
          deviceId: 'pump-1',
          metric: 'temperature',
          valueType: 'number',
          label: 'Pump temperature',
        },
      ],
      commands: [],
    })
    vi.mocked(getTelemetryHistory)
      .mockResolvedValueOnce({
        edgeId: 'edge-1',
        deviceId: 'pump-1',
        metric: 'temperature',
        dateStart: new Date(nowMs - 75 * 60 * 1_000).toISOString(),
        dateEnd: new Date(nowMs).toISOString(),
        maxPoints: 300,
        series: [overscanPoint, visiblePointOne, visiblePointTwo],
      })
      .mockImplementationOnce(() => deferredReloadOne.promise)
      .mockImplementationOnce(() => deferredReloadTwo.promise)

    render(<DispatchTrendsTab workspaceContext={createWorkspaceContext('edge-1')} />)

    const metricSelect = await screen.findByRole('combobox', {
      name: 'Числовая метрика телеметрии',
    })
    await userEvent.selectOptions(metricSelect, 'pump-1:temperature')
    await userEvent.click(screen.getByRole('button', { name: 'Обновить тренды' }))

    expect(await screen.findByTestId('dispatch-trends-chart')).toBeInTheDocument()
    const summary = screen.getByTestId('dispatch-trends-history-summary')
    expect(summary).toHaveTextContent('Count: 4')
    expect(summary).toHaveTextContent('Avg: 21')

    const table = screen.getByTestId('dispatch-trends-table')
    expect(table.querySelector(`time[datetime="${visiblePointOne.timeStart}"]`)).toBeInTheDocument()
    expect(table.querySelector(`time[datetime="${visiblePointTwo.timeStart}"]`)).toBeInTheDocument()
    expect(table.querySelector(`time[datetime="${overscanPoint.timeStart}"]`)).not.toBeInTheDocument()
    expect(within(table).queryByText('910')).not.toBeInTheDocument()
    expect(within(table).queryByText('50')).not.toBeInTheDocument()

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

    // Pan left twice (-54m each) to escape the 15m overscan and enter an empty interval
    fireEvent.pointerDown(plotArea, { button: 0, clientX: 20, clientY: 100 })
    fireEvent.pointerMove(plotArea, { clientX: 380, clientY: 100 })
    fireEvent.pointerUp(plotArea, { clientX: 380, clientY: 100 })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 35))
    })

    fireEvent.pointerDown(plotArea, { button: 0, clientX: 20, clientY: 100 })
    fireEvent.pointerMove(plotArea, { clientX: 380, clientY: 100 })
    fireEvent.pointerUp(plotArea, { clientX: 380, clientY: 100 })

    expect(await screen.findByTestId('dispatch-trends-empty-overlay')).toBeInTheDocument()
    expect(screen.getByTestId('dispatch-trends-chart')).toBeInTheDocument()
    expect(screen.getByTestId('dispatch-trends-history-summary')).toHaveTextContent('Count: 0')
    expect(screen.getByTestId('dispatch-trends-history-summary')).toHaveTextContent('Avg: —')
    expect(within(screen.getByTestId('dispatch-trends-table')).getByTestId('dispatch-trends-table-empty')).toBeInTheDocument()
    expect(screen.getByTestId('dispatch-trends-table').querySelectorAll('time')).toHaveLength(0)

    await waitFor(() => {
      expect(getTelemetryHistory).toHaveBeenCalledTimes(2)
    })
    expect(screen.getByTestId('dispatch-trends-chart')).toBeInTheDocument()
    expect(screen.getByTestId('dispatch-trends-reloading-badge')).toBeInTheDocument()
    const firstReloadSignal = vi.mocked(getTelemetryHistory).mock.calls[1][1]?.signal
    expect(firstReloadSignal?.aborted).toBe(false)

    await userEvent.click(screen.getByRole('button', { name: '24h' }))
    await waitFor(() => {
      expect(getTelemetryHistory).toHaveBeenCalledTimes(3)
    })
    expect(firstReloadSignal?.aborted).toBe(true)

    await act(async () => {
      deferredReloadOne.reject(new DOMException('Aborted', 'AbortError'))
      await Promise.resolve()
    })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByTestId('dispatch-trends-chart')).toBeInTheDocument()

    await act(async () => {
      deferredReloadTwo.resolve({
        edgeId: 'edge-1',
        deviceId: 'pump-1',
        metric: 'temperature',
        dateStart: new Date(nowMs - 24 * 60 * 60 * 1_000).toISOString(),
        dateEnd: new Date(nowMs).toISOString(),
        maxPoints: 300,
        series: [reloadTwoPoint],
      })
    })

    await waitFor(() => {
      expect(screen.queryByTestId('dispatch-trends-reloading-badge')).not.toBeInTheDocument()
    })
    expect(screen.queryByTestId('dispatch-trends-empty-overlay')).not.toBeInTheDocument()
    expect(screen.getByTestId('dispatch-trends-history-summary')).toHaveTextContent('Count: 10')
    expect(
      screen.getByTestId('dispatch-trends-table').querySelector(`time[datetime="${reloadTwoPoint.timeStart}"]`),
    ).toBeInTheDocument()
  })

  it('locks manual Y scale bounds from Y slider across X pan and background reload until Reset / Auto', async () => {
    const nowMs = Date.now()
    const initialPoint = {
      timeStart: new Date(nowMs - 25 * 60 * 1_000).toISOString(),
      timeEnd: new Date(nowMs - 20 * 60 * 1_000).toISOString(),
      pointTime: new Date(nowMs - 22.5 * 60 * 1_000).toISOString(),
      min: 10,
      max: 20,
      avg: 15,
      last: 19,
      count: 10,
    }
    const reloadedPoint = {
      timeStart: new Date(nowMs - 95 * 60 * 1_000).toISOString(),
      timeEnd: new Date(nowMs - 90 * 60 * 1_000).toISOString(),
      pointTime: new Date(nowMs - 92.5 * 60 * 1_000).toISOString(),
      min: 500,
      max: 600,
      avg: 550,
      last: 580,
      count: 10,
    }

    vi.mocked(getEdgeServerCatalog).mockResolvedValue({
      edgeServerId: 'edge-1',
      telemetry: [
        {
          deviceId: 'pump-1',
          metric: 'temperature',
          valueType: 'number',
          label: 'Pump temperature',
        },
      ],
      commands: [],
    })
    vi.mocked(getTelemetryHistory)
      .mockResolvedValueOnce({
        edgeId: 'edge-1',
        deviceId: 'pump-1',
        metric: 'temperature',
        dateStart: new Date(nowMs - 75 * 60 * 1_000).toISOString(),
        dateEnd: new Date(nowMs).toISOString(),
        maxPoints: 300,
        series: [initialPoint],
      })
      .mockResolvedValueOnce({
        edgeId: 'edge-1',
        deviceId: 'pump-1',
        metric: 'temperature',
        dateStart: new Date(nowMs - 135 * 60 * 1_000).toISOString(),
        dateEnd: new Date(nowMs - 45 * 60 * 1_000).toISOString(),
        maxPoints: 300,
        series: [reloadedPoint],
      })

    render(<DispatchTrendsTab workspaceContext={createWorkspaceContext('edge-1')} />)

    const metricSelect = await screen.findByRole('combobox', {
      name: 'Числовая метрика телеметрии',
    })
    await userEvent.selectOptions(metricSelect, 'pump-1:temperature')
    await userEvent.click(screen.getByRole('button', { name: 'Обновить тренды' }))

    const chart = await screen.findByTestId('dispatch-trends-chart')
    expect(within(chart).getByText('Auto')).toBeInTheDocument()

    const ySlider = within(chart).getByRole('slider', { name: /Y scale/i })
    fireEvent.change(ySlider, { target: { value: '40' } })
    expect(within(chart).getByText('Manual')).toBeInTheDocument()

    const yAxis = within(chart).getByTestId('dispatch-trends-y-axis')
    const lockedYAxisText = yAxis.textContent
    expect(lockedYAxisText).toBeTruthy()

    const plotArea = within(chart).getByTestId('dispatch-trends-plot-area')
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

    fireEvent.pointerDown(plotArea, { button: 0, clientX: 20, clientY: 100 })
    fireEvent.pointerMove(plotArea, { clientX: 380, clientY: 100 })
    fireEvent.pointerUp(plotArea, { clientX: 380, clientY: 100 })

    await waitFor(() => {
      expect(getTelemetryHistory).toHaveBeenCalledTimes(2)
    })
    await waitFor(() => {
      expect(screen.getByTestId('dispatch-trends-history-summary')).toHaveTextContent('Avg: 550')
    })

    expect(within(chart).getByText('Manual')).toBeInTheDocument()
    expect(yAxis.textContent).toBe(lockedYAxisText)

    await userEvent.click(within(chart).getByRole('button', { name: /Reset \/ Auto/i }))
    expect(within(chart).getByText('Auto')).toBeInTheDocument()
    expect(yAxis.textContent).not.toBe(lockedYAxisText)
    expect(yAxis).toHaveTextContent('500')
    expect(yAxis).toHaveTextContent('600')
  })
})

describe('DispatchTrendsTab Follow Live polling', () => {
  beforeEach(() => {
    vi.mocked(getEdgeServerCatalog).mockReset()
    vi.mocked(getTelemetryHistory).mockReset()
  })

  it('waits for each live request to settle, preserves manual Y bounds, and retries a non-abort error', async () => {
    vi.mocked(getEdgeServerCatalog).mockResolvedValue({ edgeServerId: 'edge-1', telemetry: [{ deviceId: 'pump-1', metric: 'temperature', valueType: 'number', label: 'Pump temperature' }], commands: [] })
    const deferred = createDeferred<TelemetryHistoryResponse>()
    vi.mocked(getTelemetryHistory).mockResolvedValueOnce(createHistoryResponse('edge-1', 'pump-1', 'temperature'))
      .mockResolvedValueOnce(createHistoryResponse('edge-1', 'pump-1', 'temperature'))
      .mockImplementationOnce(() => deferred.promise)
      .mockRejectedValueOnce(new Error('temporary live failure'))
      .mockResolvedValue(createHistoryResponse('edge-1', 'pump-1', 'temperature'))
    render(<DispatchTrendsTab workspaceContext={createWorkspaceContext('edge-1')} />)
    const followLiveToggle = await screen.findByRole('button', { name: 'Follow Live' })
    expect(followLiveToggle).toHaveAttribute('aria-pressed', 'false')
    expect(followLiveToggle).toBeDisabled()
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Числовая метрика телеметрии' }), 'pump-1:temperature')
    await userEvent.click(screen.getByRole('button', { name: 'Обновить тренды' }))
    await waitFor(() => expect(getTelemetryHistory).toHaveBeenCalledTimes(1))
    const chart = screen.getByTestId('dispatch-trends-chart')
    fireEvent.change(within(chart).getByRole('slider', { name: 'Y scale' }), { target: { value: '1' } })
    await userEvent.click(screen.getByRole('button', { name: '15m' }))
    await waitFor(() => expect(getTelemetryHistory).toHaveBeenCalledTimes(2))
    expect(followLiveToggle).toBeEnabled()
    const yAxis = within(chart).getByTestId('dispatch-trends-y-axis')
    const manualYAxisText = yAxis.textContent
    expect(manualYAxisText).toBeTruthy()

    vi.useFakeTimers()
    try {
      fireEvent.click(screen.getByRole('button', { name: /Follow Live/i }))
      expect(getTelemetryHistory).toHaveBeenCalledTimes(3)
      expect(within(chart).getByText('Manual')).toBeInTheDocument()
      expect(yAxis.textContent).toBe(manualYAxisText)
      expect(screen.getByTestId('dispatch-trends-chart')).toBeInTheDocument()
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
      expect(getTelemetryHistory).toHaveBeenCalledTimes(3)
      const liveResponse = createHistoryResponse('edge-1', 'pump-1', 'temperature')
      liveResponse.series[0] = { ...liveResponse.series[0], min: 100, max: 200, avg: 150, last: 190 }
      deferred.resolve(liveResponse)
      await act(async () => { await Promise.resolve(); await Promise.resolve() })
      expect(yAxis.textContent).toBe(manualYAxisText)
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
      expect(getTelemetryHistory).toHaveBeenCalledTimes(4)
      expect(within(screen.getByTestId('dispatch-trends-chart')).getByText('Manual')).toBeInTheDocument()
      expect(yAxis.textContent).toBe(manualYAxisText)
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
      expect(getTelemetryHistory).toHaveBeenCalledTimes(5)
      expect(yAxis.textContent).toBe(manualYAxisText)
    } finally { vi.useRealTimers() }
  }, 20_000)
})
