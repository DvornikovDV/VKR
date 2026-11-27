import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getErrorDisplayMessage } from '@/shared/api/errorMessages'
import {
  getTelemetryHistory,
  TELEMETRY_HISTORY_MAX_POINTS,
  type TelemetryHistoryResponse,
} from '@/shared/api/telemetryHistory'
import {
  clampDispatchTrendsWindowToRetention,
  computeDispatchTrendsOverscanWindow,
  createDispatchTrendsDefaultFilter,
  createDispatchTrendsPresetRange,
  createDispatchTrendsRequestGuard,
  isDispatchTrendsRequestCurrent,
  parseDispatchTrendsLocalInput,
  projectDispatchTrendsHistoryResponse,
  type DispatchTrendsFilter,
  type DispatchTrendsLoadState,
  type DispatchTrendsNumericMetricOption,
  type DispatchTrendsPreset,
  type DispatchTrendsProjection,
  type DispatchTrendsRequestDescriptor,
  type DispatchTrendsRequestGuard,
  type DispatchTrendsViewportWindow,
} from '@/features/dispatch/model/trends'
import {
  shouldReloadTrendsWindow,
  sliceSeriesToVisibleWindow,
  type DispatchTrendsYBounds,
  type DispatchTrendsYScaleMode,
} from '@/features/dispatch/model/trendsViewport'
import type { DispatchWorkspaceContextSnapshot } from '@/features/dispatch/model/types'

export type DispatchTrendsCatalogLoadState = 'idle' | 'loading' | 'ready' | 'error'

export const DISPATCH_TRENDS_RELOAD_DEBOUNCE_MS = 180

interface LoadedHistoryBuffer {
  start: number
  end: number
  maxPoints: number
}

export interface UseDispatchTrendsViewportOptions {
  edgeId: string | null
  catalogStatus: DispatchTrendsCatalogLoadState
  metricOptions: readonly DispatchTrendsNumericMetricOption[]
  workspaceContext: DispatchWorkspaceContextSnapshot
  now?: () => number
}

export interface UseDispatchTrendsViewportResult {
  filter: DispatchTrendsFilter
  viewportWindow: DispatchTrendsViewportWindow
  activePreset: DispatchTrendsPreset | null
  yScaleMode: DispatchTrendsYScaleMode
  manualYBounds: DispatchTrendsYBounds | null
  historyState: DispatchTrendsLoadState
  isReloading: boolean
  historyError: string | null
  validationMessage: string | null
  displayProjection: DispatchTrendsProjection | null
  handleFilterChange: (patch: Partial<DispatchTrendsFilter>) => void
  handleSelectPreset: (preset: DispatchTrendsPreset) => void
  handleCommitRange: (startText: string, endText: string) => boolean
  handleClearRangeError: () => void
  handleViewportXChange: (next: DispatchTrendsViewportWindow) => void
  handleYScaleChange: (mode: DispatchTrendsYScaleMode, bounds: DispatchTrendsYBounds | null) => void
  handleRefresh: () => void
}

function parseIsoTime(value: string): number | null {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : null
}

function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') {
    return true
  }

  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  )
}

function toSeriesContextKey(
  edgeId: string | null,
  deviceId: string | null,
  metric: string | null,
): string | null {
  if (!edgeId || !deviceId || !metric) {
    return null
  }
  return `${edgeId}\u001f${deviceId}\u001f${metric}`
}

function resolveInitialWindow(filter: DispatchTrendsFilter): DispatchTrendsViewportWindow {
  const parsedStart = parseIsoTime(filter.dateStart)
  const parsedEnd = parseIsoTime(filter.dateEnd)

  if (parsedStart !== null && parsedEnd !== null && parsedEnd > parsedStart) {
    return { viewStart: parsedStart, viewEnd: parsedEnd }
  }

  return clampDispatchTrendsWindowToRetention(Number.NaN, Number.NaN)
}

function buildValidationMessage(
  filter: DispatchTrendsFilter,
  catalogStatus: DispatchTrendsCatalogLoadState,
  metricOptionsCount: number,
  workspaceContext: DispatchWorkspaceContextSnapshot,
  rangeInputError: string | null,
): string | null {
  if (workspaceContext.status === 'loading') {
    return 'Контекст диспетчеризации еще загружается.'
  }

  if (workspaceContext.errorMessage) {
    return workspaceContext.errorMessage
  }

  if (!filter.edgeId) {
    return 'Выберите объект перед загрузкой трендов.'
  }

  if (catalogStatus === 'loading') {
    return 'Каталог выбранного объекта еще загружается.'
  }

  if (catalogStatus === 'error') {
    return 'Не удалось загрузить каталог выбранного объекта.'
  }

  if (metricOptionsCount === 0) {
    return 'В каталоге выбранного объекта нет числовых метрик телеметрии.'
  }

  if (!filter.deviceId || !filter.metric) {
    return 'Выберите числовую метрику телеметрии.'
  }

  if (rangeInputError) {
    return rangeInputError
  }

  const dateStart = parseIsoTime(filter.dateStart)
  const dateEnd = parseIsoTime(filter.dateEnd)

  if (dateStart === null || dateEnd === null) {
    return 'Выберите корректный диапазон времени.'
  }

  if (dateStart >= dateEnd) {
    return 'Дата начала должна быть раньше даты окончания.'
  }

  if (
    !Number.isInteger(filter.maxPoints) ||
    filter.maxPoints < 1 ||
    filter.maxPoints > TELEMETRY_HISTORY_MAX_POINTS
  ) {
    return `Максимум точек должен быть от 1 до ${TELEMETRY_HISTORY_MAX_POINTS}.`
  }

  return null
}

function isValidMaxPoints(maxPoints: number): boolean {
  return (
    Number.isInteger(maxPoints) &&
    maxPoints >= 1 &&
    maxPoints <= TELEMETRY_HISTORY_MAX_POINTS
  )
}

/**
 * Manages interactive Trends viewport bounds, Y scale lock state, overscan
 * buffer tracking, and debounced AbortController history reloads locally.
 */
export function useDispatchTrendsViewport({
  edgeId,
  catalogStatus,
  metricOptions,
  workspaceContext,
  now = Date.now,
}: UseDispatchTrendsViewportOptions): UseDispatchTrendsViewportResult {
  const nowRef = useRef(now)
  nowRef.current = now

  const [filter, setFilter] = useState<DispatchTrendsFilter>(() =>
    createDispatchTrendsDefaultFilter(edgeId, new Date(nowRef.current())),
  )
  const [viewportWindow, setViewportWindow] = useState<DispatchTrendsViewportWindow>(() =>
    resolveInitialWindow(filter),
  )
  const [activePreset, setActivePreset] = useState<DispatchTrendsPreset | null>('1h')
  const [rangeInputError, setRangeInputError] = useState<string | null>(null)
  const [yScaleMode, setYScaleMode] = useState<DispatchTrendsYScaleMode>('auto')
  const [manualYBounds, setManualYBounds] = useState<DispatchTrendsYBounds | null>(null)
  const [historyState, setHistoryState] = useState<DispatchTrendsLoadState>('idle')
  const [isReloading, setIsReloading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [projection, setProjection] = useState<DispatchTrendsProjection | null>(null)

  const mountedRef = useRef(true)
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const abortControllerRef = useRef<AbortController | null>(null)
  const historyRequestIdRef = useRef(0)
  const activeGuardRef = useRef<DispatchTrendsRequestGuard | null>(null)
  const loadedBufferRef = useRef<LoadedHistoryBuffer | null>(null)
  const projectionRef = useRef<DispatchTrendsProjection | null>(null)
  const hasLoadedSeriesRef = useRef(false)
  const filterRef = useRef(filter)
  const viewportWindowRef = useRef(viewportWindow)

  projectionRef.current = projection
  filterRef.current = filter
  viewportWindowRef.current = viewportWindow

  const seriesContextKey = toSeriesContextKey(edgeId, filter.deviceId, filter.metric)
  const activeSeriesKeyRef = useRef<string | null>(seriesContextKey)
  activeSeriesKeyRef.current = seriesContextKey

  const cancelPendingOperations = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
  }, [])

  const resetSeriesSession = useCallback(() => {
    cancelPendingOperations()
    historyRequestIdRef.current += 1
    activeGuardRef.current = null
    loadedBufferRef.current = null
    hasLoadedSeriesRef.current = false
    setProjection(null)
    setHistoryState('idle')
    setIsReloading(false)
    setHistoryError(null)
    setRangeInputError(null)
    setYScaleMode('auto')
    setManualYBounds(null)
  }, [cancelPendingOperations])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      cancelPendingOperations()
    }
  }, [cancelPendingOperations])

  useEffect(() => {
    resetSeriesSession()
    const nextFilter = createDispatchTrendsDefaultFilter(edgeId, new Date(nowRef.current()))
    setFilter(nextFilter)
    setViewportWindow(resolveInitialWindow(nextFilter))
    setActivePreset('1h')
  }, [edgeId, resetSeriesSession])

  useEffect(() => {
    if (!filter.deviceId || !filter.metric) {
      return
    }

    const selectedMetricId = `${filter.deviceId}:${filter.metric}`
    if (metricOptions.some((option) => option.id === selectedMetricId)) {
      return
    }

    resetSeriesSession()
    setFilter((current) => ({
      ...current,
      deviceId: null,
      metric: null,
    }))
  }, [filter.deviceId, filter.metric, metricOptions, resetSeriesSession])

  const validationMessage = useMemo(
    () =>
      buildValidationMessage(
        filter,
        catalogStatus,
        metricOptions.length,
        workspaceContext,
        rangeInputError,
      ),
    [catalogStatus, filter, metricOptions.length, rangeInputError, workspaceContext],
  )

  const canQueryContext =
    workspaceContext.status !== 'loading' &&
    !workspaceContext.errorMessage &&
    Boolean(edgeId) &&
    catalogStatus !== 'loading' &&
    catalogStatus !== 'error' &&
    metricOptions.length > 0

  const executeFetch = useCallback(
    async (
      targetWindow: DispatchTrendsViewportWindow,
      targetMaxPoints: number,
      targetFilter: DispatchTrendsFilter,
      nowMsOverride?: number,
    ) => {
      if (!targetFilter.edgeId || !targetFilter.deviceId || !targetFilter.metric) {
        return
      }
      if (!isValidMaxPoints(targetMaxPoints)) {
        return
      }

      const fetchNowMs = nowMsOverride ?? nowRef.current()
      const overscan = computeDispatchTrendsOverscanWindow(
        targetWindow.viewStart,
        targetWindow.viewEnd,
        fetchNowMs,
      )
      const descriptor: DispatchTrendsRequestDescriptor = {
        edgeId: targetFilter.edgeId,
        deviceId: targetFilter.deviceId,
        metric: targetFilter.metric,
        dateStart: overscan.dateStart,
        dateEnd: overscan.dateEnd,
        maxPoints: targetMaxPoints,
      }
      const targetSeriesKey = toSeriesContextKey(
        descriptor.edgeId,
        descriptor.deviceId,
        descriptor.metric,
      )

      cancelPendingOperations()
      const controller = new AbortController()
      abortControllerRef.current = controller

      const requestId = ++historyRequestIdRef.current
      const requestGuard = createDispatchTrendsRequestGuard(requestId, descriptor)
      activeGuardRef.current = requestGuard
      hasLoadedSeriesRef.current = true
      setHistoryError(null)

      if (projectionRef.current === null) {
        setHistoryState('loading')
      } else {
        setIsReloading(true)
      }

      try {
        const response = await getTelemetryHistory(
          {
            edgeId: descriptor.edgeId,
            deviceId: descriptor.deviceId,
            metric: descriptor.metric,
            date_start: descriptor.dateStart,
            date_end: descriptor.dateEnd,
            maxPoints: descriptor.maxPoints,
          },
          { signal: controller.signal },
        )

        if (
          !mountedRef.current ||
          activeSeriesKeyRef.current !== targetSeriesKey ||
          !isDispatchTrendsRequestCurrent(activeGuardRef.current, requestGuard)
        ) {
          return
        }

        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null
        }

        const nextProjection = projectDispatchTrendsHistoryResponse(
          response,
          filterRef.current.valueMode,
        )
        loadedBufferRef.current = {
          start: overscan.fetchStart,
          end: overscan.fetchEnd,
          maxPoints: descriptor.maxPoints,
        }
        setProjection(nextProjection)
        setHistoryState(nextProjection.response.series.length > 0 ? 'ready' : 'empty')
        setIsReloading(false)
      } catch (error) {
        if (
          !mountedRef.current ||
          activeSeriesKeyRef.current !== targetSeriesKey ||
          !isDispatchTrendsRequestCurrent(activeGuardRef.current, requestGuard)
        ) {
          return
        }

        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null
        }

        if (isAbortError(error) || controller.signal.aborted) {
          setIsReloading(false)
          return
        }

        setHistoryError(getErrorDisplayMessage(error, 'Не удалось загрузить историю телеметрии.'))
        setIsReloading(false)
        if (projectionRef.current === null) {
          setHistoryState('error')
        }
      }
    },
    [cancelPendingOperations],
  )

  const scheduleBackgroundReload = useCallback(
    (targetWindow: DispatchTrendsViewportWindow, targetMaxPoints: number) => {
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current)
      }

      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null
        void executeFetch(targetWindow, targetMaxPoints, filterRef.current)
      }, DISPATCH_TRENDS_RELOAD_DEBOUNCE_MS)
    },
    [executeFetch],
  )

  const handleFilterChange = useCallback(
    (patch: Partial<DispatchTrendsFilter>) => {
      const current = filterRef.current
      const isMetricChange =
        (patch.deviceId !== undefined && patch.deviceId !== current.deviceId) ||
        (patch.metric !== undefined && patch.metric !== current.metric)

      const nextFilter: DispatchTrendsFilter = {
        ...current,
        ...patch,
        edgeId,
      }
      filterRef.current = nextFilter
      setFilter(nextFilter)

      if (isMetricChange) {
        resetSeriesSession()
        return
      }

      if (patch.maxPoints !== undefined) {
        if (!isValidMaxPoints(patch.maxPoints)) {
          if (debounceTimerRef.current !== null) {
            clearTimeout(debounceTimerRef.current)
            debounceTimerRef.current = null
          }
          return
        }

        if (
          canQueryContext &&
          nextFilter.deviceId &&
          nextFilter.metric &&
          (projectionRef.current !== null || hasLoadedSeriesRef.current) &&
          patch.maxPoints !== loadedBufferRef.current?.maxPoints
        ) {
          scheduleBackgroundReload(viewportWindowRef.current, patch.maxPoints)
        }
      }
    },
    [canQueryContext, edgeId, resetSeriesSession, scheduleBackgroundReload],
  )

  const handleSelectPreset = useCallback(
    (preset: DispatchTrendsPreset) => {
      const nowMs = nowRef.current()
      const range = createDispatchTrendsPresetRange(preset, nowMs)
      const nextWindow: DispatchTrendsViewportWindow = {
        viewStart: Date.parse(range.dateStart),
        viewEnd: Date.parse(range.dateEnd),
      }
      const nextFilter: DispatchTrendsFilter = {
        ...filterRef.current,
        edgeId,
        dateStart: range.dateStart,
        dateEnd: range.dateEnd,
      }

      filterRef.current = nextFilter
      viewportWindowRef.current = nextWindow
      setRangeInputError(null)
      setActivePreset(preset)
      setFilter(nextFilter)
      setViewportWindow(nextWindow)

      if (
        canQueryContext &&
        nextFilter.deviceId &&
        nextFilter.metric &&
        isValidMaxPoints(nextFilter.maxPoints)
      ) {
        void executeFetch(nextWindow, nextFilter.maxPoints, nextFilter, nowMs)
      }
    },
    [canQueryContext, edgeId, executeFetch],
  )

  const handleCommitRange = useCallback(
    (startText: string, endText: string): boolean => {
      const startMs = parseDispatchTrendsLocalInput(startText)
      const endMs = parseDispatchTrendsLocalInput(endText)

      if (startMs === null || endMs === null) {
        setRangeInputError('Введите даты в формате YYYY-MM-DD HH:mm[:ss].')
        return false
      }

      if (startMs >= endMs) {
        setRangeInputError('Дата начала должна быть раньше даты окончания.')
        return false
      }

      const nowMs = nowRef.current()
      const clamped = clampDispatchTrendsWindowToRetention(startMs, endMs, nowMs)
      const nextFilter: DispatchTrendsFilter = {
        ...filterRef.current,
        edgeId,
        dateStart: new Date(clamped.viewStart).toISOString(),
        dateEnd: new Date(clamped.viewEnd).toISOString(),
      }

      filterRef.current = nextFilter
      viewportWindowRef.current = clamped
      setRangeInputError(null)
      setActivePreset(null)
      setFilter(nextFilter)
      setViewportWindow(clamped)

      if (
        canQueryContext &&
        nextFilter.deviceId &&
        nextFilter.metric &&
        isValidMaxPoints(nextFilter.maxPoints)
      ) {
        void executeFetch(clamped, nextFilter.maxPoints, nextFilter, nowMs)
      }

      return true
    },
    [canQueryContext, edgeId, executeFetch],
  )

  const handleClearRangeError = useCallback(() => {
    setRangeInputError(null)
  }, [])

  const handleViewportXChange = useCallback(
    (nextWindow: DispatchTrendsViewportWindow) => {
      const nextFilter: DispatchTrendsFilter = {
        ...filterRef.current,
        edgeId,
        dateStart: new Date(nextWindow.viewStart).toISOString(),
        dateEnd: new Date(nextWindow.viewEnd).toISOString(),
      }

      filterRef.current = nextFilter
      viewportWindowRef.current = nextWindow
      setRangeInputError(null)
      setActivePreset(null)
      setFilter(nextFilter)
      setViewportWindow(nextWindow)

      if (
        !canQueryContext ||
        !nextFilter.deviceId ||
        !nextFilter.metric ||
        !isValidMaxPoints(nextFilter.maxPoints) ||
        (projectionRef.current === null && !hasLoadedSeriesRef.current)
      ) {
        return
      }

      const loadedSeries = projectionRef.current?.response.series ?? []
      const visibleCount = sliceSeriesToVisibleWindow(
        loadedSeries,
        nextWindow.viewStart,
        nextWindow.viewEnd,
      ).length
      const needsReload = shouldReloadTrendsWindow({
        viewStart: nextWindow.viewStart,
        viewEnd: nextWindow.viewEnd,
        loadedStart: loadedBufferRef.current?.start ?? null,
        loadedEnd: loadedBufferRef.current?.end ?? null,
        loadedMaxPoints: loadedBufferRef.current?.maxPoints ?? null,
        activeMaxPoints: nextFilter.maxPoints,
        loadedSeries,
        visibleCount,
      })

      if (needsReload) {
        scheduleBackgroundReload(nextWindow, nextFilter.maxPoints)
      } else if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }
    },
    [canQueryContext, edgeId, scheduleBackgroundReload],
  )

  const handleYScaleChange = useCallback(
    (mode: DispatchTrendsYScaleMode, bounds: DispatchTrendsYBounds | null) => {
      setYScaleMode(mode)
      setManualYBounds(mode === 'manual' ? bounds : null)
    },
    [],
  )

  const handleRefresh = useCallback(() => {
    if (validationMessage) {
      return
    }
    void executeFetch(viewportWindowRef.current, filterRef.current.maxPoints, filterRef.current)
  }, [executeFetch, validationMessage])

  const displayProjection = useMemo(
    () =>
      projection
        ? projectDispatchTrendsHistoryResponse(
            projection.response as TelemetryHistoryResponse,
            filter.valueMode,
          )
        : null,
    [filter.valueMode, projection],
  )

  return {
    filter,
    viewportWindow,
    activePreset,
    yScaleMode,
    manualYBounds,
    historyState,
    isReloading,
    historyError,
    validationMessage,
    displayProjection,
    handleFilterChange,
    handleSelectPreset,
    handleCommitRange,
    handleClearRangeError,
    handleViewportXChange,
    handleYScaleChange,
    handleRefresh,
  }
}
