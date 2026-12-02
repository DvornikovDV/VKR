import { RefreshCw } from 'lucide-react'
import { TELEMETRY_HISTORY_MAX_POINTS } from '@/shared/api/telemetryHistory'
import {
  DispatchTrendsRangePickerDialog,
  DispatchTrendsRangePickerTrigger,
  useTrendsRangePickerOpenState,
} from '@/features/dispatch/components/DispatchTrendsRangePicker'
import type { DispatchTrendsQuickInterval } from '@/features/dispatch/hooks/useDispatchTrendsViewport'
import {
  DISPATCH_TRENDS_VALUE_MODES,
  DISPATCH_TRENDS_VIEW_MODES,
  type DispatchTrendsFilter,
  type DispatchTrendsNumericMetricOption,
  type DispatchTrendsPreset,
  type DispatchTrendsRetentionConfig,
  type DispatchTrendsValueMode,
  type DispatchTrendsViewMode,
  type DispatchTrendsViewportWindow,
} from '@/features/dispatch/model/trends'
import type { TrendsStepDirection } from '@/features/dispatch/model/trendsRangePicker'

interface DispatchTrendsControlsProps {
  filter: DispatchTrendsFilter
  viewportWindow: DispatchTrendsViewportWindow
  metricOptions: DispatchTrendsNumericMetricOption[]
  activePreset: DispatchTrendsPreset | null
  availablePresets: readonly DispatchTrendsPreset[]
  retention: DispatchTrendsRetentionConfig
  canStepBackward: boolean
  canStepForward: boolean
  validationMessage: string | null
  isCatalogLoading: boolean
  isHistoryLoading: boolean
  onFilterChange: (patch: Partial<DispatchTrendsFilter>) => void
  onSelectQuickInterval: (interval: DispatchTrendsQuickInterval) => void
  onCommitCustomRange: (nextWindow: DispatchTrendsViewportWindow) => void
  onStepRange: (direction: TrendsStepDirection) => void
  onRefresh: () => void
  followLive: boolean
  canFollowLive: boolean
  onToggleFollowLive: () => void
  now?: () => number
}

const segmentedGroupClassName =
  'inline-flex min-h-8 overflow-hidden rounded border border-[#334155] bg-[#0f1929]'

const segmentedOptionClassName =
  'inline-flex cursor-pointer items-center justify-center px-2.5 text-[11px] font-semibold uppercase text-[#cbd5e1] has-[:checked]:bg-[#164e63] has-[:checked]:text-white'

function toMetricValue(filter: DispatchTrendsFilter): string {
  return filter.deviceId && filter.metric ? `${filter.deviceId}:${filter.metric}` : ''
}

function parseMaxPoints(value: string): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : 0
}

export function DispatchTrendsControls({
  filter,
  viewportWindow,
  metricOptions,
  activePreset,
  availablePresets,
  retention,
  canStepBackward,
  canStepForward,
  validationMessage,
  isCatalogLoading,
  isHistoryLoading,
  onFilterChange,
  onSelectQuickInterval,
  onCommitCustomRange,
  onStepRange,
  onRefresh,
  followLive,
  canFollowLive,
  onToggleFollowLive,
  now,
}: DispatchTrendsControlsProps) {
  const metricValue = toMetricValue(filter)
  const refreshDisabled = Boolean(validationMessage) || isCatalogLoading || isHistoryLoading
  const { isOpen, dialogId, triggerRef, close, toggle } = useTrendsRangePickerOpenState(
    filter.edgeId,
  )

  function handleMetricChange(value: string) {
    const selected = metricOptions.find((option) => option.id === value)
    onFilterChange({
      deviceId: selected?.deviceId ?? null,
      metric: selected?.metric ?? null,
    })
  }

  function handleValueModeChange(valueMode: DispatchTrendsValueMode) {
    onFilterChange({ valueMode })
  }

  function handleViewModeChange(viewMode: DispatchTrendsViewMode) {
    onFilterChange({ viewMode })
  }

  return (
    <>
      <form
        aria-label="Фильтры трендов"
        className="grid flex-shrink-0 gap-2 border-b border-[#1f2a3d] bg-[#0a1220] p-3 text-sm text-[#cbd5e1] md:grid-cols-2 lg:grid-cols-[minmax(13rem,1.3fr)_minmax(16rem,1.6fr)_minmax(6.5rem,0.6fr)_auto] xl:grid-cols-[minmax(13rem,1.3fr)_minmax(18rem,1.7fr)_minmax(6.5rem,0.55fr)_auto_auto_auto]"
        onSubmit={(event) => {
          event.preventDefault()
          onRefresh()
        }}
      >
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-xs font-medium uppercase tracking-wide text-[#94a3b8]">
            Числовая метрика телеметрии
          </span>
          <select
            aria-label="Числовая метрика телеметрии"
            value={metricValue}
            disabled={isCatalogLoading || metricOptions.length === 0}
            onChange={(event) => handleMetricChange(event.target.value)}
            className="min-h-9 rounded border border-[#334155] bg-[#0f1929] px-2 py-1 text-sm text-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            <option value="">
              {isCatalogLoading ? 'Загрузка метрик...' : 'Выберите метрику'}
            </option>
            {metricOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>

        <DispatchTrendsRangePickerTrigger
          isOpen={isOpen}
          dialogId={dialogId}
          triggerRef={triggerRef}
          viewStart={viewportWindow.viewStart}
          viewEnd={viewportWindow.viewEnd}
          activePreset={activePreset}
          canStepBackward={canStepBackward}
          canStepForward={canStepForward}
          onToggleOpen={toggle}
          onStepRange={onStepRange}
        />

        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-xs font-medium uppercase tracking-wide text-[#94a3b8]">
            Точек максимум
          </span>
          <input
            aria-label="Максимум точек"
            type="number"
            min={1}
            max={TELEMETRY_HISTORY_MAX_POINTS}
            step={1}
            value={filter.maxPoints}
            onChange={(event) => onFilterChange({ maxPoints: parseMaxPoints(event.target.value) })}
            className="min-h-9 rounded border border-[#334155] bg-[#0f1929] px-2 py-1 text-sm text-white"
          />
        </label>

        <div className="flex min-w-0 flex-wrap items-end gap-2 lg:col-span-3 xl:col-span-1">
          <fieldset className="flex min-w-0 flex-col gap-1">
            <legend className="text-xs font-medium uppercase tracking-wide text-[#94a3b8]">
              Значение
            </legend>
            <div className={segmentedGroupClassName}>
              {DISPATCH_TRENDS_VALUE_MODES.map((valueMode) => (
                <label key={valueMode} className={segmentedOptionClassName}>
                  <input
                    className="sr-only"
                    type="radio"
                    name="dispatch-trends-value-mode"
                    value={valueMode}
                    checked={filter.valueMode === valueMode}
                    onChange={() => handleValueModeChange(valueMode)}
                  />
                  {valueMode}
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className="flex min-w-0 flex-col gap-1">
            <legend className="text-xs font-medium uppercase tracking-wide text-[#94a3b8]">
              Вид
            </legend>
            <div className={segmentedGroupClassName}>
              {DISPATCH_TRENDS_VIEW_MODES.map((viewMode) => (
                <label key={viewMode} className={segmentedOptionClassName}>
                  <input
                    className="sr-only"
                    type="radio"
                    name="dispatch-trends-view-mode"
                    value={viewMode}
                    checked={filter.viewMode === viewMode}
                    onChange={() => handleViewModeChange(viewMode)}
                  />
                  {viewMode}
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        <button
          type="button"
          aria-pressed={followLive}
          disabled={!canFollowLive || isCatalogLoading}
          onClick={onToggleFollowLive}
          className={`inline-flex min-h-9 items-center justify-center gap-2 self-end whitespace-nowrap rounded border px-3 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
            followLive
              ? 'border-[#38bdf8] bg-[#164e63] text-white'
              : 'border-[#334155] bg-[#0f1929] text-[#cbd5e1] hover:border-[#38bdf8] hover:text-white'
          }`}
        >
          <span
            aria-hidden="true"
            className={`h-2 w-2 shrink-0 rounded-full ${
              followLive ? 'animate-pulse bg-emerald-400' : 'bg-[#475569]'
            }`}
          />
          <span>Follow Live</span>
        </button>

        <div className="flex min-w-0 flex-col justify-end gap-1">
          <button
            type="submit"
            data-testid="dispatch-trends-refresh"
            disabled={refreshDisabled}
            className="inline-flex min-h-9 items-center justify-center gap-2 whitespace-nowrap rounded border border-[#38bdf8] bg-[#0f172a] px-3 py-1.5 text-sm font-semibold text-[#e0f2fe] transition hover:bg-[#123049] disabled:cursor-not-allowed disabled:border-[#334155] disabled:text-[#64748b]"
          >
            <RefreshCw
              size={16}
              className={isHistoryLoading ? 'shrink-0 animate-spin' : 'shrink-0'}
              aria-hidden="true"
            />
            <span className="inline-grid place-items-center">
              <span aria-hidden="true" className="invisible col-start-1 row-start-1">
                Обновить тренды
              </span>
              <span aria-hidden="true" className="invisible col-start-1 row-start-1">
                Загрузка...
              </span>
              <span className="col-start-1 row-start-1">
                {isHistoryLoading ? 'Загрузка...' : 'Обновить тренды'}
              </span>
            </span>
          </button>
        </div>

        {validationMessage ? (
          <p
            role="alert"
            className="text-xs text-[var(--color-danger)] md:col-span-2 lg:col-span-4 xl:col-span-6"
          >
            {validationMessage}
          </p>
        ) : null}
      </form>

      <DispatchTrendsRangePickerDialog
        isOpen={isOpen}
        dialogId={dialogId}
        triggerRef={triggerRef}
        edgeId={filter.edgeId}
        viewStart={viewportWindow.viewStart}
        viewEnd={viewportWindow.viewEnd}
        activePreset={activePreset}
        availablePresets={availablePresets}
        retention={retention}
        followLive={followLive}
        onClose={close}
        onSelectQuickInterval={onSelectQuickInterval}
        onCommitCustomRange={onCommitCustomRange}
        now={now}
      />
    </>
  )
}
