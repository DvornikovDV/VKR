import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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

function createHistoryResponse(edgeId: string, deviceId: string, metric: string): TelemetryHistoryResponse {
  return {
    edgeId,
    deviceId,
    metric,
    dateStart: '2026-05-13T08:00:00.000Z',
    dateEnd: '2026-05-13T09:00:00.000Z',
    maxPoints: 300,
    series: [
      {
        timeStart: '2026-05-13T08:00:00.000Z',
        timeEnd: '2026-05-13T08:05:00.000Z',
        pointTime: '2026-05-13T08:02:30.000Z',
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
    vi.mocked(getTelemetryHistory).mockResolvedValue(
      createHistoryResponse('edge-1', 'pump-1', 'temperature'),
    )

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
    expect(table.querySelector('time[datetime="2026-05-13T08:00:00.000Z"]')).toBeInTheDocument()
    expect(table.querySelector('time[datetime="2026-05-13T08:05:00.000Z"]')).toBeInTheDocument()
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
    vi.mocked(getTelemetryHistory).mockResolvedValue(
      createHistoryResponse('edge-1', 'pump-1', 'temperature'),
    )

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
    vi.mocked(getTelemetryHistory).mockResolvedValue(
      createHistoryResponse('edge-1', 'pump-1', 'temperature'),
    )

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
})
