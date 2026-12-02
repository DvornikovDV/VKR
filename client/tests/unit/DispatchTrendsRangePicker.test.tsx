import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DispatchTrendsTab } from '@/features/dispatch/components/DispatchTrendsTab'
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
        updatedAt: '2026-12-01T09:00:00.000Z',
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
  nowMs: number,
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

function mockNumericCatalog() {
  vi.mocked(getEdgeServerCatalog).mockImplementation(async (edgeId: string) => ({
    edgeServerId: edgeId,
    telemetry: [
      {
        deviceId: 'pump-1',
        metric: 'temperature',
        valueType: 'number',
        label: 'Pump temperature',
      },
    ],
    commands: [],
  }))
}

async function loadInitialSeries(nowMs: number) {
  vi.mocked(getTelemetryHistory).mockResolvedValue(
    createHistoryResponse('edge-1', 'pump-1', 'temperature', nowMs),
  )
  const metricSelect = await screen.findByRole('combobox', {
    name: 'Числовая метрика телеметрии',
  })
  await userEvent.selectOptions(metricSelect, 'pump-1:temperature')
  await userEvent.click(screen.getByRole('button', { name: 'Обновить тренды' }))
  expect(await screen.findByTestId('dispatch-trends-chart')).toBeInTheDocument()
}

describe('DispatchTrendsRangePicker (T005 & T007)', () => {
  beforeEach(() => {
    vi.mocked(getEdgeServerCatalog).mockReset()
    vi.mocked(getTelemetryHistory).mockReset()
  })

  it('T005: renders [◀] [Trigger] [▶], replaces inline inputs/preset bar, and mounts z-40 dialog portal outside outer form', async () => {
    mockNumericCatalog()
    const fixedNowMs = new Date(2026, 11, 1, 14, 30, 0).getTime()

    render(
      <DispatchTrendsTab
        workspaceContext={createWorkspaceContext('edge-1')}
        now={() => fixedNowMs}
      />,
    )

    expect(screen.queryByRole('textbox', { name: 'Дата начала' })).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Дата окончания' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Быстрые интервалы' })).not.toBeInTheDocument()

    const backwardButton = screen.getByRole('button', { name: 'Предыдущий период' })
    const trigger = screen.getByRole('button', { name: 'Выбор диапазона времени' })
    const forwardButton = screen.getByRole('button', { name: 'Следующий период' })

    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).toHaveTextContent('1h')
    expect(trigger).toHaveTextContent('01.12 13:30:00 — 14:30:00')
    expect(trigger.querySelector('svg')).toBeInTheDocument()
    expect(backwardButton).toBeEnabled()
    expect(forwardButton).toBeDisabled()

    await loadInitialSeries(fixedNowMs)
    expect(getTelemetryHistory).toHaveBeenCalledTimes(1)

    const outerForm = screen.getByRole('form', { name: 'Фильтры трендов' })
    const outerSubmitSpy = vi.fn((event: Event) => event.preventDefault())
    outerForm.addEventListener('submit', outerSubmitSpy)

    await userEvent.click(trigger)
    const dialog = screen.getByRole('dialog')
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(dialog.parentElement).toBe(document.body)
    expect(dialog).toHaveClass('z-40')
    expect(outerForm.contains(dialog)).toBe(false)

    fireEvent.keyDown(dialog, { key: 'Enter' })
    fireEvent.submit(dialog)
    await userEvent.click(dialog)

    expect(screen.getByRole('dialog')).toBe(dialog)
    expect(outerSubmitSpy).not.toHaveBeenCalled()
    expect(getTelemetryHistory).toHaveBeenCalledTimes(1)
  })

  it('T005: cancels via Отмена, outside click (ignoring triggerRef and popoverRef), and Esc (returning focus) with zero API calls and Follow Live preserved', async () => {
    mockNumericCatalog()
    const fixedNowMs = new Date(2026, 11, 1, 14, 30, 0).getTime()

    render(
      <DispatchTrendsTab
        workspaceContext={createWorkspaceContext('edge-1')}
        now={() => fixedNowMs}
      />,
    )

    await loadInitialSeries(fixedNowMs)
    const followLiveButton = screen.getByRole('button', { name: 'Follow Live' })
    await userEvent.click(followLiveButton)
    expect(followLiveButton).toHaveAttribute('aria-pressed', 'true')
    expect(getTelemetryHistory).toHaveBeenCalledTimes(2)

    const trigger = screen.getByRole('button', { name: 'Выбор диапазона времени' })

    await userEvent.click(trigger)
    const cancelButton = within(screen.getByRole('dialog')).getByRole('button', { name: 'Отмена' })
    await userEvent.click(cancelButton)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(followLiveButton).toHaveAttribute('aria-pressed', 'true')
    expect(getTelemetryHistory).toHaveBeenCalledTimes(2)

    // Clicking trigger while open must close cleanly without a close-then-reopen race.
    await userEvent.click(trigger)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await userEvent.click(trigger)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')

    // Clicking inside dialog keeps it open; clicking outside closes it.
    await userEvent.click(trigger)
    const dialog = screen.getByRole('dialog')
    await userEvent.click(dialog)
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    await userEvent.click(screen.getByTestId('dispatch-trends-tab'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(followLiveButton).toHaveAttribute('aria-pressed', 'true')
    expect(getTelemetryHistory).toHaveBeenCalledTimes(2)

    // Pressing Esc closes the dialog and returns focus to the trigger.
    await userEvent.click(trigger)
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Отмена' }).focus()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
    expect(followLiveButton).toHaveAttribute('aria-pressed', 'true')
    expect(getTelemetryHistory).toHaveBeenCalledTimes(2)
  })

  it('T005: auto-closes open dialog on edgeId change and disposes window/document listeners on unmount', async () => {
    mockNumericCatalog()
    const fixedNowMs = new Date(2026, 11, 1, 14, 30, 0).getTime()
    const docAddSpy = vi.spyOn(document, 'addEventListener')
    const docRemoveSpy = vi.spyOn(document, 'removeEventListener')
    const winAddSpy = vi.spyOn(window, 'addEventListener')
    const winRemoveSpy = vi.spyOn(window, 'removeEventListener')

    try {
      const { rerender, unmount } = render(
        <DispatchTrendsTab
          workspaceContext={createWorkspaceContext('edge-1')}
          now={() => fixedNowMs}
        />,
      )

      const trigger = await screen.findByRole('button', { name: 'Выбор диапазона времени' })
      await screen.findByRole('option', { name: 'Pump temperature' })
      await userEvent.click(trigger)
      expect(screen.getByRole('dialog')).toBeInTheDocument()

      rerender(
        <DispatchTrendsTab
          workspaceContext={createWorkspaceContext('edge-2')}
          now={() => fixedNowMs}
        />,
      )
      await screen.findByRole('option', { name: 'Pump temperature' })
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(trigger).toHaveAttribute('aria-expanded', 'false')

      docAddSpy.mockClear()
      docRemoveSpy.mockClear()
      winAddSpy.mockClear()
      winRemoveSpy.mockClear()

      await userEvent.click(trigger)
      expect(screen.getByRole('dialog')).toBeInTheDocument()

      const addedKeydown = docAddSpy.mock.calls.filter(([type]) => type === 'keydown')
      const addedPointerDown = docAddSpy.mock.calls.filter(
        ([type]) => type === 'pointerdown' || type === 'mousedown',
      )
      const addedResize = winAddSpy.mock.calls.filter(([type]) => type === 'resize')
      const addedScroll = winAddSpy.mock.calls.filter(([type]) => type === 'scroll')

      expect(addedKeydown.length).toBeGreaterThan(0)
      expect(addedPointerDown.length).toBeGreaterThan(0)
      expect(addedResize.length).toBeGreaterThan(0)
      expect(addedScroll.some(([, , options]) => options === true)).toBe(true)

      unmount()

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      for (const [type, listener] of addedKeydown) {
        expect(docRemoveSpy).toHaveBeenCalledWith(type, listener)
      }
      for (const [type, listener] of addedPointerDown) {
        expect(docRemoveSpy).toHaveBeenCalledWith(type, listener)
      }
      for (const [type, listener] of addedResize) {
        expect(winRemoveSpy).toHaveBeenCalledWith(type, listener)
      }
      for (const [type, listener, options] of addedScroll) {
        expect(winRemoveSpy).toHaveBeenCalledWith(type, listener, options)
      }
    } finally {
      docAddSpy.mockRestore()
      docRemoveSpy.mockRestore()
      winAddSpy.mockRestore()
      winRemoveSpy.mockRestore()
    }
  })

  it('T007: steps locally with zero API calls before series load, clamps partial steps at retention and now boundaries via injected now, and preserves span', async () => {
    mockNumericCatalog()
    let currentNowMs = new Date(2026, 11, 1, 0, 45, 0).getTime()
    const tightRetention = { retentionMs: 90 * 60 * 1_000 }
    const workspaceContext = createWorkspaceContext('edge-1')

    const { rerender } = render(
      <DispatchTrendsTab
        workspaceContext={workspaceContext}
        retention={tightRetention}
        now={() => currentNowMs}
      />,
    )

    const metricSelect = await screen.findByRole('combobox', {
      name: 'Числовая метрика телеметрии',
    })
    await screen.findByRole('option', { name: 'Pump temperature' })
    const backwardButton = screen.getByRole('button', { name: 'Предыдущий период' })
    const trigger = screen.getByRole('button', { name: 'Выбор диапазона времени' })
    const forwardButton = screen.getByRole('button', { name: 'Следующий период' })

    expect(trigger).toHaveTextContent('1h')
    expect(trigger).toHaveTextContent('30.11 23:45:00 — 01.12 00:45:00')
    expect(backwardButton).toBeEnabled()
    expect(forwardButton).toBeDisabled()

    await userEvent.click(backwardButton)
    expect(trigger).toHaveTextContent('30.11 23:15:00 — 01.12 00:15:00')
    expect(trigger).not.toHaveTextContent('1h')
    expect(backwardButton).toBeDisabled()
    expect(forwardButton).toBeEnabled()
    expect(getTelemetryHistory).not.toHaveBeenCalled()

    await userEvent.selectOptions(metricSelect, 'pump-1:temperature')
    await userEvent.click(forwardButton)
    expect(trigger).toHaveTextContent('30.11 23:45:00 — 01.12 00:45:00')
    expect(forwardButton).toBeDisabled()
    expect(backwardButton).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Follow Live' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(getTelemetryHistory).not.toHaveBeenCalled()

    currentNowMs += 10_000
    rerender(
      <DispatchTrendsTab
        workspaceContext={workspaceContext}
        retention={tightRetention}
        now={() => currentNowMs}
      />,
    )
    expect(forwardButton).toBeEnabled()
  })

  it('T007: pauses Follow Live on ◀, delegates post-series steps to 180 ms debounced syncBackgroundReload with AbortController, and never enables Follow Live on ▶', async () => {
    vi.useFakeTimers()
    const baseNowMs = new Date(2026, 11, 1, 14, 30, 0).getTime()
    vi.setSystemTime(baseNowMs)

    try {
      mockNumericCatalog()
      const deferredStepTwo = createDeferred<TelemetryHistoryResponse>()
      const deferredStepThree = createDeferred<TelemetryHistoryResponse>()

      vi.mocked(getTelemetryHistory)
        .mockResolvedValueOnce(createHistoryResponse('edge-1', 'pump-1', 'temperature', baseNowMs))
        .mockResolvedValueOnce(createHistoryResponse('edge-1', 'pump-1', 'temperature', baseNowMs))
        .mockResolvedValueOnce(
          createHistoryResponse('edge-1', 'pump-1', 'temperature', baseNowMs - 60 * 60 * 1_000),
        )
        .mockImplementationOnce(() => deferredStepTwo.promise)
        .mockImplementationOnce(() => deferredStepThree.promise)
        .mockResolvedValue(createHistoryResponse('edge-1', 'pump-1', 'temperature', baseNowMs))

      render(<DispatchTrendsTab workspaceContext={createWorkspaceContext('edge-1')} />)

      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
      })

      fireEvent.change(screen.getByRole('combobox', { name: 'Числовая метрика телеметрии' }), {
        target: { value: 'pump-1:temperature' },
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Обновить тренды' }))
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(getTelemetryHistory).toHaveBeenCalledTimes(1)

      const followLiveButton = screen.getByRole('button', { name: 'Follow Live' })
      await act(async () => {
        fireEvent.click(followLiveButton)
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(getTelemetryHistory).toHaveBeenCalledTimes(2)
      expect(followLiveButton).toHaveAttribute('aria-pressed', 'true')

      const backwardButton = screen.getByRole('button', { name: 'Предыдущий период' })
      const trigger = screen.getByRole('button', { name: 'Выбор диапазона времени' })
      const forwardButton = screen.getByRole('button', { name: 'Следующий период' })

      expect(forwardButton).toBeDisabled()

      fireEvent.click(backwardButton)
      expect(followLiveButton).toHaveAttribute('aria-pressed', 'false')
      expect(trigger).toHaveTextContent('01.12 12:30:00 — 13:30:00')
      expect(forwardButton).toBeEnabled()

      await act(async () => {
        await vi.advanceTimersByTimeAsync(179)
      })
      expect(getTelemetryHistory).toHaveBeenCalledTimes(2)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(getTelemetryHistory).toHaveBeenCalledTimes(3)
      expect(vi.mocked(getTelemetryHistory).mock.calls[2][0]).toEqual(
        expect.objectContaining({
          date_start: new Date(baseNowMs - 135 * 60 * 1_000).toISOString(),
          date_end: new Date(baseNowMs - 45 * 60 * 1_000).toISOString(),
        }),
      )
      expect(vi.mocked(getTelemetryHistory).mock.calls[2][1]).toEqual(
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      )

      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000)
      })
      expect(getTelemetryHistory).toHaveBeenCalledTimes(3)

      // Coalesce rapid backward steps within 180 ms and abort superseded in-flight reload.
      fireEvent.click(backwardButton)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100)
      })
      fireEvent.click(backwardButton)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(180)
        await Promise.resolve()
      })
      expect(getTelemetryHistory).toHaveBeenCalledTimes(4)
      const supersededSignal = vi.mocked(getTelemetryHistory).mock.calls[3][1]?.signal
      expect(supersededSignal?.aborted).toBe(false)

      fireEvent.click(backwardButton)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(180)
        await Promise.resolve()
      })
      expect(getTelemetryHistory).toHaveBeenCalledTimes(5)
      expect(supersededSignal?.aborted).toBe(true)

      deferredStepTwo.reject(new DOMException('Aborted', 'AbortError'))
      deferredStepThree.resolve(
        createHistoryResponse('edge-1', 'pump-1', 'temperature', baseNowMs - 240 * 60 * 1_000),
      )
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
      })

      // Step forward back to [12:30, 13:30], advance clock by 20m, and verify partial step to now.
      fireEvent.click(forwardButton)
      fireEvent.click(forwardButton)
      fireEvent.click(forwardButton)
      expect(trigger).toHaveTextContent('01.12 12:30:00 — 13:30:00')

      const updatedNowMs = baseNowMs + 20 * 60 * 1_000
      vi.setSystemTime(updatedNowMs)
      fireEvent.click(forwardButton)
      expect(trigger).toHaveTextContent('01.12 13:30:00 — 14:30:00')
      expect(forwardButton).toBeEnabled()

      fireEvent.click(forwardButton)
      expect(trigger).toHaveTextContent('01.12 13:50:00 — 14:50:00')
      expect(forwardButton).toBeDisabled()
      expect(followLiveButton).toHaveAttribute('aria-pressed', 'false')

      await act(async () => {
        await vi.advanceTimersByTimeAsync(180)
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(getTelemetryHistory).toHaveBeenCalledTimes(6)
      expect(vi.mocked(getTelemetryHistory).mock.calls[5][0]).toEqual(
        expect.objectContaining({
          date_start: new Date(updatedNowMs - 75 * 60 * 1_000).toISOString(),
          date_end: new Date(updatedNowMs + 180).toISOString(),
        }),
      )
      expect(followLiveButton).toHaveAttribute('aria-pressed', 'false')
    } finally {
      vi.useRealTimers()
    }
  })
})
