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
  DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
  DISPATCH_TRENDS_OVERSCAN_RATIO,
  DISPATCH_TRENDS_PRESETS,
  DISPATCH_TRENDS_RETENTION_MS,
  filterAvailableDispatchTrendsPresets,
  isDispatchTrendsRequestCurrent,
  projectDispatchTrendsHistoryResponse,
  type DispatchTrendsFilter,
  type DispatchTrendsLoadState,
  type DispatchTrendsNumericMetricOption,
  type DispatchTrendsPreset,
  type DispatchTrendsProjection,
  type DispatchTrendsRequestDescriptor,
  type DispatchTrendsRequestGuard,
  type DispatchTrendsRetentionConfig,
  type DispatchTrendsViewportWindow,
} from '@/features/dispatch/model/trends'
import {
  createTrendsCalendarShortcutRange,
  getTrendsStepAvailability,
  stepTrendsWindow,
  type TrendsCalendarShortcut,
  type TrendsStepDirection,
} from '@/features/dispatch/model/trendsRangePicker'
import {
  isViewportAnchoredToLiveEdge,
  resolveFollowLiveIntervalMs,
  shouldReloadTrendsWindow,
  sliceSeriesToVisibleWindow,
  type DispatchTrendsYBounds,
  type DispatchTrendsYScaleMode,
} from '@/features/dispatch/model/trendsViewport'
import type { DispatchWorkspaceContextSnapshot } from '@/features/dispatch/model/types'

export type DispatchTrendsCatalogLoadState = 'idle' | 'loading' | 'ready' | 'error'
export type DispatchTrendsQuickInterval = DispatchTrendsPreset | TrendsCalendarShortcut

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
  retention?: DispatchTrendsRetentionConfig
  now?: () => number
}

export interface UseDispatchTrendsViewportResult {
  followLive: boolean
  canFollowLive: boolean
  handleFollowLiveToggle: () => void
  filter: DispatchTrendsFilter
  viewportWindow: DispatchTrendsViewportWindow
  activePreset: DispatchTrendsPreset | null
  availablePresets: DispatchTrendsPreset[]
  retention: DispatchTrendsRetentionConfig
  canStepBackward: boolean
  canStepForward: boolean
  yScaleMode: DispatchTrendsYScaleMode
  manualYBounds: DispatchTrendsYBounds | null
  historyState: DispatchTrendsLoadState
  isReloading: boolean
  historyError: string | null
  validationMessage: string | null
  displayProjection: DispatchTrendsProjection | null
  handleFilterChange: (patch: Partial<DispatchTrendsFilter>) => void
  handleSelectQuickInterval: (interval: DispatchTrendsQuickInterval) => void
  handleCommitCustomRange: (nextWindow: DispatchTrendsViewportWindow) => void
  handleStepRange: (direction: TrendsStepDirection) => void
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

function resolveEffectiveRetention(
  retention?: DispatchTrendsRetentionConfig,
): DispatchTrendsRetentionConfig {
  if (retention === undefined) {
    return { retentionMs: DISPATCH_TRENDS_RETENTION_MS }
  }

  return {
    retentionMs:
      retention.retentionMs === undefined ? DISPATCH_TRENDS_RETENTION_MS : retention.retentionMs,
    ...(retention.minTimestampMs !== undefined ? { minTimestampMs: retention.minTimestampMs } : {}),
  }
}

function resolveInitialWindow(
  filter: DispatchTrendsFilter,
  nowMs: number,
  retention?: DispatchTrendsRetentionConfig,
): DispatchTrendsViewportWindow {
  const parsedStart = parseIsoTime(filter.dateStart)
  const parsedEnd = parseIsoTime(filter.dateEnd)

  if (parsedStart !== null && parsedEnd !== null && parsedEnd > parsedStart) {
    return clampDispatchTrendsWindowToRetention(
      parsedStart,
      parsedEnd,
      nowMs,
      DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
      retention,
    )
  }

  return clampDispatchTrendsWindowToRetention(
    Number.NaN,
    Number.NaN,
    nowMs,
    DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
    retention,
  )
}

function isPresetInterval(
  interval: DispatchTrendsQuickInterval,
): interval is DispatchTrendsPreset {
  return (DISPATCH_TRENDS_PRESETS as readonly string[]).includes(interval)
}

function buildValidationMessage(
  filter: DispatchTrendsFilter,
  catalogStatus: DispatchTrendsCatalogLoadState,
  metricOptionsCount: number,
  workspaceContext: DispatchWorkspaceContextSnapshot,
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
 * Manages interactive Trends viewport bounds, retention-aware stepping, Y scale lock state,
 * overscan buffer tracking, and debounced AbortController history reloads locally.
 */
export function useDispatchTrendsViewport({
  edgeId,
  catalogStatus,
  metricOptions,
  workspaceContext,
  retention,
  now = Date.now,
}: UseDispatchTrendsViewportOptions): UseDispatchTrendsViewportResult {
  const nowRef = useRef(now)
  nowRef.current = now

  const resolvedRetention = useMemo(
    () => resolveEffectiveRetention(retention),
    [retention?.minTimestampMs, retention?.retentionMs],
  )
  const resolvedRetentionRef = useRef(resolvedRetention)
  resolvedRetentionRef.current = resolvedRetention

  const [filter, setFilter] = useState<DispatchTrendsFilter>(() => {
    const initialNowMs = nowRef.current()
    const baseFilter = createDispatchTrendsDefaultFilter(edgeId, new Date(initialNowMs))
    const initialWindow = resolveInitialWindow(baseFilter, initialNowMs, resolvedRetention)
    return {
      ...baseFilter,
      dateStart: new Date(initialWindow.viewStart).toISOString(),
      dateEnd: new Date(initialWindow.viewEnd).toISOString(),
    }
  })
  const [viewportWindow, setViewportWindow] = useState<DispatchTrendsViewportWindow>(() =>
    resolveInitialWindow(filter, nowRef.current(), resolvedRetention),
  )
  const [activePreset, setActivePreset] = useState<DispatchTrendsPreset | null>('1h')
  const [yScaleMode, setYScaleMode] = useState<DispatchTrendsYScaleMode>('auto')
  const [manualYBounds, setManualYBounds] = useState<DispatchTrendsYBounds | null>(null)
  const [historyState, setHistoryState] = useState<DispatchTrendsLoadState>('idle')
  const [isReloading, setIsReloading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [projection, setProjection] = useState<DispatchTrendsProjection | null>(null)
  const [followLive, setFollowLive] = useState(false)

  const mountedRef = useRef(true)
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const liveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const followLiveRef = useRef(false)
  const executeFetchRef = useRef<
    | ((
        window: DispatchTrendsViewportWindow,
        max: number,
        filter: DispatchTrendsFilter,
        now?: number,
      ) => Promise<void>)
    | null
  >(null)
  const abortControllerRef = useRef<AbortController | null>(null)
  const inFlightMaxPointsRef = useRef<number | null>(null)
  const historyRequestIdRef = useRef(0)
  const activeGuardRef = useRef<DispatchTrendsRequestGuard | null>(null)
  const loadedBufferRef = useRef<LoadedHistoryBuffer | null>(null)
  const projectionRef = useRef<DispatchTrendsProjection | null>(null)
  const hasLoadedSeriesRef = useRef(false)
  const filterRef = useRef(filter)
  const viewportWindowRef = useRef(viewportWindow)
  const previousEdgeIdRef = useRef<string | null>(edgeId)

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
    if (liveTimerRef.current !== null) {
      clearTimeout(liveTimerRef.current)
      liveTimerRef.current = null
    }
    inFlightMaxPointsRef.current = null
  }, [])

  const pauseFollowLive = useCallback(() => {
    if (followLiveRef.current) {
      followLiveRef.current = false
      setFollowLive(false)
    }
    if (liveTimerRef.current !== null) {
      clearTimeout(liveTimerRef.current)
      liveTimerRef.current = null
    }
  }, [])

  const applyCommittedWindow = useCallback(
    (
      nextWindow: DispatchTrendsViewportWindow,
      nextPreset: DispatchTrendsPreset | null,
      shouldPauseFollowLive: boolean,
    ): DispatchTrendsFilter => {
      if (shouldPauseFollowLive) {
        pauseFollowLive()
      }

      const nextFilter: DispatchTrendsFilter = {
        ...filterRef.current,
        edgeId,
        dateStart: new Date(nextWindow.viewStart).toISOString(),
        dateEnd: new Date(nextWindow.viewEnd).toISOString(),
      }
      filterRef.current = nextFilter
      viewportWindowRef.current = nextWindow
      setActivePreset(nextPreset)
      setFilter(nextFilter)
      setViewportWindow(nextWindow)
      return nextFilter
    },
    [edgeId, pauseFollowLive],
  )

  const scheduleLiveTick = useCallback((spanMs: number) => {
    if (liveTimerRef.current !== null) clearTimeout(liveTimerRef.current)
    liveTimerRef.current = setTimeout(() => {
      liveTimerRef.current = null
      if (!followLiveRef.current || document.visibilityState === 'hidden') return
      const nowMs = nowRef.current()
      const nextWindow = clampDispatchTrendsWindowToRetention(
        nowMs - spanMs,
        nowMs,
        nowMs,
        DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
        resolvedRetentionRef.current,
      )
      viewportWindowRef.current = nextWindow
      setViewportWindow(nextWindow)
      const nextFilter = {
        ...filterRef.current,
        dateStart: new Date(nextWindow.viewStart).toISOString(),
        dateEnd: new Date(nextWindow.viewEnd).toISOString(),
      }
      filterRef.current = nextFilter
      setFilter(nextFilter)
      if (isValidMaxPoints(nextFilter.maxPoints)) {
        void executeFetchRef.current?.(nextWindow, nextFilter.maxPoints, nextFilter, nowMs)
      } else {
        scheduleLiveTick(spanMs)
      }
    }, resolveFollowLiveIntervalMs(spanMs))
  }, [])

  const resetSeriesSession = useCallback(() => {
    cancelPendingOperations()
    followLiveRef.current = false
    setFollowLive(false)
    historyRequestIdRef.current += 1
    activeGuardRef.current = null
    loadedBufferRef.current = null
    hasLoadedSeriesRef.current = false
    setProjection(null)
    setHistoryState('idle')
    setIsReloading(false)
    setHistoryError(null)
    setYScaleMode('auto')
    setManualYBounds(null)
  }, [cancelPendingOperations])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      followLiveRef.current = false
      cancelPendingOperations()
    }
  }, [cancelPendingOperations])

  useEffect(() => {
    if (!followLive || !seriesContextKey) {
      return
    }

    function handleVisibilityChange() {
      if (document.visibilityState === 'hidden') {
        if (liveTimerRef.current !== null) {
          clearTimeout(liveTimerRef.current)
          liveTimerRef.current = null
        }
        abortControllerRef.current?.abort()
        abortControllerRef.current = null
        return
      }

      if (document.visibilityState !== 'visible' || !followLiveRef.current) {
        return
      }

      const currentWindow = viewportWindowRef.current
      const spanMs = currentWindow.viewEnd - currentWindow.viewStart
      const nowMs = nowRef.current()
      const nextWindow = clampDispatchTrendsWindowToRetention(
        nowMs - spanMs,
        nowMs,
        nowMs,
        DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
        resolvedRetentionRef.current,
      )
      viewportWindowRef.current = nextWindow
      setViewportWindow(nextWindow)
      const nextFilter = {
        ...filterRef.current,
        dateStart: new Date(nextWindow.viewStart).toISOString(),
        dateEnd: new Date(nextWindow.viewEnd).toISOString(),
      }
      filterRef.current = nextFilter
      setFilter(nextFilter)

      if (isValidMaxPoints(nextFilter.maxPoints)) {
        void executeFetchRef.current?.(nextWindow, nextFilter.maxPoints, nextFilter, nowMs)
      } else {
        scheduleLiveTick(spanMs)
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      if (liveTimerRef.current !== null) {
        clearTimeout(liveTimerRef.current)
        liveTimerRef.current = null
      }
    }
  }, [followLive, scheduleLiveTick, seriesContextKey])

  useEffect(() => {
    if (previousEdgeIdRef.current === edgeId) {
      return
    }
    previousEdgeIdRef.current = edgeId
    resetSeriesSession()
    const nowMs = nowRef.current()
    const baseFilter = createDispatchTrendsDefaultFilter(edgeId, new Date(nowMs))
    const nextWindow = resolveInitialWindow(baseFilter, nowMs, resolvedRetentionRef.current)
    const syncedFilter: DispatchTrendsFilter = {
      ...baseFilter,
      dateStart: new Date(nextWindow.viewStart).toISOString(),
      dateEnd: new Date(nextWindow.viewEnd).toISOString(),
    }
    filterRef.current = syncedFilter
    viewportWindowRef.current = nextWindow
    setFilter(syncedFilter)
    setViewportWindow(nextWindow)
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
    () => buildValidationMessage(filter, catalogStatus, metricOptions.length, workspaceContext),
    [catalogStatus, filter, metricOptions.length, workspaceContext],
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
        DISPATCH_TRENDS_OVERSCAN_RATIO,
        resolvedRetentionRef.current,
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
      inFlightMaxPointsRef.current = descriptor.maxPoints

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
          inFlightMaxPointsRef.current = null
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
          inFlightMaxPointsRef.current = null
        }

        if (isAbortError(error) || controller.signal.aborted) {
          setIsReloading(false)
          if (projectionRef.current === null) {
            hasLoadedSeriesRef.current = false
            setHistoryState('idle')
          }
          return
        }

        setHistoryError(getErrorDisplayMessage(error, 'Не удалось загрузить историю телеметрии.'))
        setIsReloading(false)
        if (projectionRef.current === null) {
          setHistoryState('error')
        }
      } finally {
        if (
          mountedRef.current &&
          followLiveRef.current &&
          !controller.signal.aborted &&
          isDispatchTrendsRequestCurrent(activeGuardRef.current, requestGuard)
        ) {
          const activeSpan = viewportWindowRef.current.viewEnd - viewportWindowRef.current.viewStart
          scheduleLiveTick(activeSpan)
        }
      }
    },
    [cancelPendingOperations, scheduleLiveTick],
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

  executeFetchRef.current = executeFetch

  const syncBackgroundReload = useCallback(
    (targetWindow: DispatchTrendsViewportWindow, targetFilter: DispatchTrendsFilter) => {
      const dateStart = parseIsoTime(targetFilter.dateStart)
      const dateEnd = parseIsoTime(targetFilter.dateEnd)
      const hasValidRange = dateStart !== null && dateEnd !== null && dateStart < dateEnd

      if (
        !canQueryContext ||
        !targetFilter.deviceId ||
        !targetFilter.metric ||
        !hasValidRange ||
        !isValidMaxPoints(targetFilter.maxPoints) ||
        (projectionRef.current === null && !hasLoadedSeriesRef.current)
      ) {
        if (debounceTimerRef.current !== null) {
          clearTimeout(debounceTimerRef.current)
          debounceTimerRef.current = null
        }
        if (
          !isValidMaxPoints(targetFilter.maxPoints) &&
          abortControllerRef.current &&
          inFlightMaxPointsRef.current !== null &&
          loadedBufferRef.current !== null &&
          inFlightMaxPointsRef.current !== loadedBufferRef.current.maxPoints
        ) {
          cancelPendingOperations()
          historyRequestIdRef.current += 1
          activeGuardRef.current = null
          setIsReloading(false)
        }
        return
      }

      const loadedSeries = projectionRef.current?.response.series ?? []
      const visibleCount = sliceSeriesToVisibleWindow(
        loadedSeries,
        targetWindow.viewStart,
        targetWindow.viewEnd,
      ).length
      const needsReload = shouldReloadTrendsWindow({
        viewStart: targetWindow.viewStart,
        viewEnd: targetWindow.viewEnd,
        loadedStart: loadedBufferRef.current?.start ?? null,
        loadedEnd: loadedBufferRef.current?.end ?? null,
        loadedMaxPoints: loadedBufferRef.current?.maxPoints ?? null,
        activeMaxPoints: targetFilter.maxPoints,
        loadedSeries,
        visibleCount,
      })

      if (needsReload) {
        scheduleBackgroundReload(targetWindow, targetFilter.maxPoints)
        return
      }

      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }

      if (
        abortControllerRef.current &&
        inFlightMaxPointsRef.current !== null &&
        inFlightMaxPointsRef.current !== targetFilter.maxPoints
      ) {
        cancelPendingOperations()
        historyRequestIdRef.current += 1
        activeGuardRef.current = null
        setIsReloading(false)
      }
    },
    [canQueryContext, cancelPendingOperations, scheduleBackgroundReload],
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
        syncBackgroundReload(viewportWindowRef.current, nextFilter)
      }
    },
    [edgeId, resetSeriesSession, syncBackgroundReload],
  )

  const maybeFetchCommittedWindow = useCallback(
    (
      nextWindow: DispatchTrendsViewportWindow,
      nextFilter: DispatchTrendsFilter,
      nowMs: number,
    ) => {
      if (
        canQueryContext &&
        nextFilter.deviceId &&
        nextFilter.metric &&
        isValidMaxPoints(nextFilter.maxPoints) &&
        (projectionRef.current !== null || hasLoadedSeriesRef.current)
      ) {
        void executeFetch(nextWindow, nextFilter.maxPoints, nextFilter, nowMs)
      }
    },
    [canQueryContext, executeFetch],
  )

  const handleSelectQuickInterval = useCallback(
    (interval: DispatchTrendsQuickInterval) => {
      const nowMs = nowRef.current()
      const activeRetention = resolvedRetentionRef.current

      if (isPresetInterval(interval)) {
        const range = createDispatchTrendsPresetRange(interval, nowMs)
        const nextWindow = clampDispatchTrendsWindowToRetention(
          Date.parse(range.dateStart),
          Date.parse(range.dateEnd),
          nowMs,
          DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
          activeRetention,
        )
        const nextFilter = applyCommittedWindow(nextWindow, interval, false)
        maybeFetchCommittedWindow(nextWindow, nextFilter, nowMs)
        return
      }

      const shortcutRange = createTrendsCalendarShortcutRange({
        shortcut: interval,
        nowMs,
        retention: activeRetention,
      })
      if (!shortcutRange.available) {
        return
      }

      const nextWindow: DispatchTrendsViewportWindow = {
        viewStart: shortcutRange.viewStart,
        viewEnd: shortcutRange.viewEnd,
      }
      const nextFilter = applyCommittedWindow(nextWindow, null, true)
      maybeFetchCommittedWindow(nextWindow, nextFilter, nowMs)
    },
    [applyCommittedWindow, maybeFetchCommittedWindow],
  )

  const handleCommitCustomRange = useCallback(
    (nextWindow: DispatchTrendsViewportWindow) => {
      const nowMs = nowRef.current()
      const clamped = clampDispatchTrendsWindowToRetention(
        nextWindow.viewStart,
        nextWindow.viewEnd,
        nowMs,
        DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
        resolvedRetentionRef.current,
      )
      const nextFilter = applyCommittedWindow(clamped, null, true)
      maybeFetchCommittedWindow(clamped, nextFilter, nowMs)
    },
    [applyCommittedWindow, maybeFetchCommittedWindow],
  )

  const handleStepRange = useCallback(
    (direction: TrendsStepDirection) => {
      const nowMs = nowRef.current()
      const currentWindow = viewportWindowRef.current
      const activeRetention = resolvedRetentionRef.current
      const availability = getTrendsStepAvailability({
        viewStart: currentWindow.viewStart,
        viewEnd: currentWindow.viewEnd,
        nowMs,
        retention: activeRetention,
        followLive: followLiveRef.current,
      })

      if (
        (direction === 'backward' && !availability.canStepBackward) ||
        (direction === 'forward' && !availability.canStepForward)
      ) {
        return
      }

      const nextWindow = stepTrendsWindow({
        direction,
        viewStart: currentWindow.viewStart,
        viewEnd: currentWindow.viewEnd,
        nowMs,
        retention: activeRetention,
        followLive: followLiveRef.current,
      })
      const nextFilter = applyCommittedWindow(nextWindow, null, direction === 'backward')
      syncBackgroundReload(nextWindow, nextFilter)
    },
    [applyCommittedWindow, syncBackgroundReload],
  )

  const handleViewportXChange = useCallback(
    (nextWindow: DispatchTrendsViewportWindow) => {
      const currentWindow = viewportWindowRef.current
      const shouldPauseFollowLive =
        followLiveRef.current &&
        !isViewportAnchoredToLiveEdge({ nextWindow, currentWindow, nowMs: nowRef.current() })
      const nextFilter = applyCommittedWindow(nextWindow, null, shouldPauseFollowLive)

      syncBackgroundReload(nextWindow, nextFilter)
      if (followLiveRef.current) {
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
        if (!needsReload) {
          scheduleLiveTick(nextWindow.viewEnd - nextWindow.viewStart)
        }
      }
    },
    [applyCommittedWindow, scheduleLiveTick, syncBackgroundReload],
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

  const handleFollowLiveToggle = useCallback(() => {
    const next = !followLiveRef.current
    followLiveRef.current = next
    setFollowLive(next)
    if (liveTimerRef.current !== null) clearTimeout(liveTimerRef.current)
    liveTimerRef.current = null
    if (!next) return
    const current = viewportWindowRef.current
    const spanMs = current.viewEnd - current.viewStart
    const nowMs = nowRef.current()
    const nextWindow = clampDispatchTrendsWindowToRetention(
      nowMs - spanMs,
      nowMs,
      nowMs,
      DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
      resolvedRetentionRef.current,
    )
    viewportWindowRef.current = nextWindow
    setViewportWindow(nextWindow)
    const nextFilter = {
      ...filterRef.current,
      dateStart: new Date(nextWindow.viewStart).toISOString(),
      dateEnd: new Date(nextWindow.viewEnd).toISOString(),
    }
    filterRef.current = nextFilter
    setFilter(nextFilter)
    if (document.visibilityState !== 'hidden') {
      void executeFetch(nextWindow, nextFilter.maxPoints, nextFilter, nowMs)
    }
  }, [executeFetch])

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

  const renderNowMs = nowRef.current()
  const stepAvailability = getTrendsStepAvailability({
    viewStart: viewportWindow.viewStart,
    viewEnd: viewportWindow.viewEnd,
    nowMs: renderNowMs,
    retention: resolvedRetention,
    followLive,
  })
  const availablePresets = filterAvailableDispatchTrendsPresets(resolvedRetention, renderNowMs)

  return {
    followLive,
    canFollowLive: canQueryContext && Boolean(filter.deviceId && filter.metric),
    handleFollowLiveToggle,
    filter,
    viewportWindow,
    activePreset,
    availablePresets,
    retention: resolvedRetention,
    canStepBackward: stepAvailability.canStepBackward,
    canStepForward: stepAvailability.canStepForward,
    yScaleMode,
    manualYBounds,
    historyState,
    isReloading,
    historyError,
    validationMessage,
    displayProjection,
    handleFilterChange,
    handleSelectQuickInterval,
    handleCommitCustomRange,
    handleStepRange,
    handleViewportXChange,
    handleYScaleChange,
    handleRefresh,
  }
}
