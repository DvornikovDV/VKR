import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { getEdgeServerCatalog, type EdgeCapabilitiesCatalogSnapshot } from '@/shared/api/edgeServers'
import { DispatchTrendsChart } from '@/features/dispatch/components/DispatchTrendsChart'
import { DispatchTrendsControls } from '@/features/dispatch/components/DispatchTrendsControls'
import { DispatchTrendsTable } from '@/features/dispatch/components/DispatchTrendsTable'
import {
  useDispatchTrendsViewport,
  type DispatchTrendsCatalogLoadState,
} from '@/features/dispatch/hooks/useDispatchTrendsViewport'
import {
  selectDispatchTrendsNumericMetricOptions,
  type DispatchTrendsRetentionConfig,
} from '@/features/dispatch/model/trends'
import type { DispatchWorkspaceContextSnapshot } from '@/features/dispatch/model/types'
import { getErrorDisplayMessage } from '@/shared/api/errorMessages'

interface DispatchTrendsTabProps {
  workspaceContext: DispatchWorkspaceContextSnapshot
  className?: string
  retention?: DispatchTrendsRetentionConfig
  now?: () => number
}

function isCatalogForSelectedEdge(
  catalog: EdgeCapabilitiesCatalogSnapshot,
  edgeId: string,
): boolean {
  return catalog.edgeServerId === edgeId
}

export function DispatchTrendsTab({
  workspaceContext,
  className,
  retention,
  now,
}: DispatchTrendsTabProps) {
  const selectedEdgeId = workspaceContext.selection.edgeId
  const [catalog, setCatalog] = useState<EdgeCapabilitiesCatalogSnapshot | null>(null)
  const [catalogStatus, setCatalogStatus] = useState<DispatchTrendsCatalogLoadState>('idle')
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const catalogRequestIdRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!selectedEdgeId || !workspaceContext.selection.selectedEdge) {
      catalogRequestIdRef.current += 1
      setCatalog(null)
      setCatalogStatus('idle')
      setCatalogError(null)
      return
    }

    const edgeId = selectedEdgeId
    const requestId = ++catalogRequestIdRef.current
    let isCurrent = true

    setCatalog(null)
    setCatalogStatus('loading')
    setCatalogError(null)

    async function loadCatalog() {
      try {
        const loadedCatalog = await getEdgeServerCatalog(edgeId)

        if (
          !mountedRef.current ||
          !isCurrent ||
          requestId !== catalogRequestIdRef.current
        ) {
          return
        }

        if (!isCatalogForSelectedEdge(loadedCatalog, edgeId)) {
          setCatalog(null)
          setCatalogError(
            `Ответ каталога не соответствует выбранному объекту: ожидался ${edgeId}, получен ${loadedCatalog.edgeServerId}.`,
          )
          setCatalogStatus('error')
          return
        }

        setCatalog(loadedCatalog)
        setCatalogStatus('ready')
      } catch (error) {
        if (!mountedRef.current || !isCurrent || requestId !== catalogRequestIdRef.current) {
          return
        }

        setCatalog(null)
        setCatalogError(
          getErrorDisplayMessage(error, 'Не удалось загрузить каталог выбранного объекта.'),
        )
        setCatalogStatus('error')
      }
    }

    void loadCatalog()

    return () => {
      isCurrent = false
    }
  }, [selectedEdgeId, workspaceContext.selection.selectedEdge])

  const metricOptions = useMemo(
    () => selectDispatchTrendsNumericMetricOptions(catalog),
    [catalog],
  )

  const {
    filter,
    followLive,
    canFollowLive,
    handleFollowLiveToggle,
    viewportWindow,
    activePreset,
    availablePresets,
    retention: effectiveRetention,
    canStepBackward,
    canStepForward,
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
  } = useDispatchTrendsViewport({
    edgeId: selectedEdgeId,
    catalogStatus,
    metricOptions,
    workspaceContext,
    retention,
    now,
  })

  const boundedError = historyError ?? catalogError
  const shouldShowChart = filter.viewMode === 'chart' || filter.viewMode === 'both'
  const shouldShowTable = filter.viewMode === 'table' || filter.viewMode === 'both'
  const resultsLayoutClassName =
    filter.viewMode === 'both'
      ? 'grid min-h-0 flex-1 gap-3 overflow-auto p-3 xl:grid-cols-[minmax(0,1fr)_minmax(30rem,0.8fr)]'
      : 'grid min-h-0 flex-1 gap-3 overflow-auto p-3'

  return (
    <section
      aria-label="Тренды диспетчеризации"
      data-testid="dispatch-trends-tab"
      data-edge-id={selectedEdgeId ?? ''}
      className={className ?? 'flex min-h-0 flex-1 flex-col bg-[#08111f]'}
    >
      <DispatchTrendsControls
        filter={filter}
        viewportWindow={viewportWindow}
        metricOptions={metricOptions}
        activePreset={activePreset}
        availablePresets={availablePresets}
        retention={effectiveRetention}
        canStepBackward={canStepBackward}
        canStepForward={canStepForward}
        validationMessage={validationMessage}
        isCatalogLoading={catalogStatus === 'loading'}
        isHistoryLoading={historyState === 'loading' || isReloading}
        onFilterChange={handleFilterChange}
        onSelectQuickInterval={handleSelectQuickInterval}
        onCommitCustomRange={handleCommitCustomRange}
        onStepRange={handleStepRange}
        onRefresh={handleRefresh}
        followLive={followLive}
        canFollowLive={canFollowLive}
        onToggleFollowLive={handleFollowLiveToggle}
        now={now}
      />

      {boundedError ? (
        <div
          role="alert"
          className="mx-3 mt-3 flex items-center gap-2 rounded-md border border-[var(--color-danger)] bg-[#190f16] p-3 text-sm text-[#fecdd3]"
        >
          <AlertTriangle size={16} aria-hidden="true" />
          <span>{boundedError}</span>
        </div>
      ) : null}

      {displayProjection ? (
        <div className={resultsLayoutClassName}>
          {shouldShowChart ? (
            <DispatchTrendsChart
              projection={displayProjection}
              viewStart={viewportWindow.viewStart}
              viewEnd={viewportWindow.viewEnd}
              yScaleMode={yScaleMode}
              manualYBounds={manualYBounds}
              isReloading={isReloading}
              onViewportXChange={handleViewportXChange}
              onYScaleChange={handleYScaleChange}
            />
          ) : null}
          {shouldShowTable ? (
            <DispatchTrendsTable
              projection={displayProjection}
              viewStart={viewportWindow.viewStart}
              viewEnd={viewportWindow.viewEnd}
            />
          ) : null}
        </div>
      ) : historyState === 'loading' ? (
        <div className="flex min-h-[12rem] flex-1 items-center justify-center gap-2 text-sm text-[#cbd5e1]">
          <Loader2 className="animate-spin text-[#38bdf8]" size={18} aria-hidden="true" />
          <span>Загрузка истории телеметрии...</span>
        </div>
      ) : (
        <div className="flex min-h-[12rem] flex-1 items-center justify-center p-4 text-center text-sm text-[#94a3b8]">
          Выберите числовую метрику и обновите тренды, чтобы загрузить историю телеметрии.
        </div>
      )}
    </section>
  )
}
