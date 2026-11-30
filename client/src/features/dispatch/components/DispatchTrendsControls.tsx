import { useEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react'
import { RefreshCw } from 'lucide-react'
import { TELEMETRY_HISTORY_MAX_POINTS } from '@/shared/api/telemetryHistory'
import {
  DISPATCH_TRENDS_PRESETS,
  DISPATCH_TRENDS_VALUE_MODES,
  DISPATCH_TRENDS_VIEW_MODES,
  formatDispatchTrendsLocalInput,
  type DispatchTrendsFilter,
  type DispatchTrendsNumericMetricOption,
  type DispatchTrendsPreset,
  type DispatchTrendsValueMode,
  type DispatchTrendsViewMode,
} from '@/features/dispatch/model/trends'

interface DispatchTrendsControlsProps {
  filter: DispatchTrendsFilter
  metricOptions: DispatchTrendsNumericMetricOption[]
  activePreset: DispatchTrendsPreset | null
  validationMessage: string | null
  isCatalogLoading: boolean
  isHistoryLoading: boolean
  onFilterChange: (patch: Partial<DispatchTrendsFilter>) => void
  onSelectPreset: (preset: DispatchTrendsPreset) => void
  onCommitRange: (startText: string, endText: string) => boolean
  onClearRangeError?: () => void
  onRefresh: () => void
  followLive: boolean
  canFollowLive: boolean
  onToggleFollowLive: () => void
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
  metricOptions,
  activePreset,
  validationMessage,
  isCatalogLoading,
  isHistoryLoading,
  onFilterChange,
  onSelectPreset,
  onCommitRange,
  onClearRangeError,
  onRefresh,
  followLive,
  canFollowLive,
  onToggleFollowLive,
}: DispatchTrendsControlsProps) {
  const metricValue = toMetricValue(filter)
  const committedStartText = useMemo(
    () => formatDispatchTrendsLocalInput(filter.dateStart),
    [filter.dateStart],
  )
  const committedEndText = useMemo(
    () => formatDispatchTrendsLocalInput(filter.dateEnd),
    [filter.dateEnd],
  )
  const [startDraft, setStartDraft] = useState(committedStartText)
  const [endDraft, setEndDraft] = useState(committedEndText)
  const [hasEditedRangeDraft, setHasEditedRangeDraft] = useState(false)
  const edgeIdRef = useRef(filter.edgeId)
  const startInputRef = useRef<HTMLInputElement | null>(null)
  const endInputRef = useRef<HTMLInputElement | null>(null)
  const presetsGroupRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!hasEditedRangeDraft) {
      setStartDraft(committedStartText)
      setEndDraft(committedEndText)
    }
  }, [committedEndText, committedStartText, hasEditedRangeDraft])

  useEffect(() => {
    if (edgeIdRef.current !== filter.edgeId) {
      edgeIdRef.current = filter.edgeId
      setHasEditedRangeDraft(false)
    }
  }, [filter.edgeId])

  const isRangeDraftDirty =
    startDraft.trim() !== committedStartText || endDraft.trim() !== committedEndText
  const refreshDisabled = Boolean(validationMessage) || isCatalogLoading || isHistoryLoading

  function commitRangeDraft() {
    if (onCommitRange(startDraft, endDraft)) {
      setHasEditedRangeDraft(false)
    }
  }

  function handlePresetSelect(preset: DispatchTrendsPreset) {
    onSelectPreset(preset)
    setHasEditedRangeDraft(false)
  }

  function handleFollowLiveToggle() {
    if (!followLive) {
      setHasEditedRangeDraft(false)
    }
    onToggleFollowLive()
  }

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

  function handleRangeKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') {
      return
    }
    event.preventDefault()
    commitRangeDraft()
  }

  function handleRangeBlur(event: FocusEvent<HTMLInputElement>) {
    const nextTarget = event.relatedTarget
    if (
      nextTarget === startInputRef.current ||
      nextTarget === endInputRef.current ||
      (nextTarget instanceof Node && presetsGroupRef.current?.contains(nextTarget))
    ) {
      return
    }
    if (!hasEditedRangeDraft || !isRangeDraftDirty) {
      return
    }
    commitRangeDraft()
  }

  return (
    <form
      aria-label="Фильтры трендов"
      className="grid flex-shrink-0 gap-2 border-b border-[#1f2a3d] bg-[#0a1220] p-3 text-sm text-[#cbd5e1] md:grid-cols-2 lg:grid-cols-[minmax(14rem,1.4fr)_repeat(3,minmax(8.5rem,1fr))] xl:grid-cols-[minmax(16rem,1.5fr)_repeat(3,minmax(9.5rem,1fr))_minmax(18rem,auto)_auto]"
      onSubmit={(event) => {
        event.preventDefault()
        if (isRangeDraftDirty) {
          commitRangeDraft()
          return
        }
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

      <label className="flex min-w-0 flex-col gap-1">
        <span className="text-xs font-medium uppercase tracking-wide text-[#94a3b8]">Начало</span>
        <input
          ref={startInputRef}
          aria-label="Дата начала"
          type="text"
          inputMode="numeric"
          placeholder="YYYY-MM-DD HH:mm:ss"
          value={startDraft}
          onChange={(event) => {
            setStartDraft(event.target.value)
            setHasEditedRangeDraft(true)
            onClearRangeError?.()
          }}
          onKeyDown={handleRangeKeyDown}
          onBlur={handleRangeBlur}
          className="min-h-9 rounded border border-[#334155] bg-[#0f1929] px-2 py-1 text-sm text-white tabular-nums"
        />
      </label>

      <label className="flex min-w-0 flex-col gap-1">
        <span className="text-xs font-medium uppercase tracking-wide text-[#94a3b8]">Конец</span>
        <input
          ref={endInputRef}
          aria-label="Дата окончания"
          type="text"
          inputMode="numeric"
          placeholder="YYYY-MM-DD HH:mm:ss"
          value={endDraft}
          onChange={(event) => {
            setEndDraft(event.target.value)
            setHasEditedRangeDraft(true)
            onClearRangeError?.()
          }}
          onKeyDown={handleRangeKeyDown}
          onBlur={handleRangeBlur}
          className="min-h-9 rounded border border-[#334155] bg-[#0f1929] px-2 py-1 text-sm text-white tabular-nums"
        />
      </label>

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
        onClick={handleFollowLiveToggle}
        className="min-h-9 rounded border border-[#334155] px-3 text-sm disabled:cursor-not-allowed disabled:opacity-50"
      >
        Follow Live
      </button>

      <div className="flex min-w-0 flex-col justify-end gap-1 lg:col-start-4 lg:row-start-2 xl:col-start-6 xl:row-start-1">
        <button
          type="submit"
          data-testid="dispatch-trends-refresh"
          disabled={refreshDisabled}
          className="inline-flex min-h-9 items-center justify-center gap-2 rounded border border-[#38bdf8] bg-[#0f172a] px-3 py-1.5 text-sm font-semibold text-[#e0f2fe] transition hover:bg-[#123049] disabled:cursor-not-allowed disabled:border-[#334155] disabled:text-[#64748b]"
        >
          <RefreshCw
            size={16}
            className={isHistoryLoading ? 'animate-spin' : undefined}
            aria-hidden="true"
          />
          <span>{isHistoryLoading ? 'Загрузка...' : 'Обновить тренды'}</span>
        </button>
      </div>

      <div
        ref={presetsGroupRef}
        role="group"
        aria-label="Быстрые интервалы"
        className="flex flex-wrap items-center gap-1.5 md:col-span-2 lg:col-span-4 xl:col-span-6"
      >
        <span className="text-xs font-medium uppercase tracking-wide text-[#94a3b8]">
          Интервал:
        </span>
        {DISPATCH_TRENDS_PRESETS.map((preset) => {
          const isSelected = activePreset === preset
          return (
            <button
              key={preset}
              type="button"
              data-testid={`dispatch-trends-preset-${preset}`}
              aria-pressed={isSelected}
              onClick={() => handlePresetSelect(preset)}
              className={`rounded border px-2 py-0.5 text-xs font-semibold transition ${
                isSelected
                  ? 'border-[#38bdf8] bg-[#164e63] text-white'
                  : 'border-[#334155] bg-[#0f1929] text-[#cbd5e1] hover:border-[#38bdf8] hover:text-white'
              }`}
            >
              {preset}
            </button>
          )
        })}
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
  )
}
