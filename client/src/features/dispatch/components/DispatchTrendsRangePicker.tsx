import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react'
import { DispatchTrendsCalendar } from '@/features/dispatch/components/DispatchTrendsCalendar'
import type { DispatchTrendsQuickInterval } from '@/features/dispatch/hooks/useDispatchTrendsViewport'
import {
  DISPATCH_TRENDS_MIN_VIEW_SPAN_MS,
  filterAvailableDispatchTrendsPresets,
  formatDispatchTrendsLocalInput,
  type DispatchTrendsPreset,
  type DispatchTrendsRetentionConfig,
  type DispatchTrendsViewportWindow,
} from '@/features/dispatch/model/trends'
import {
  applyTrendsCalendarDayClick,
  clampDraftToRetentionAtNow,
  createTrendsCalendarShortcutRange,
  formatDispatchTrendsRangeLabel,
  parseDispatchTrendsFlexibleInput,
  validateAndClampTrendsDraft,
  type TrendsDraftValidationResult,
  type TrendsStepDirection,
} from '@/features/dispatch/model/trendsRangePicker'

const VIEWPORT_EDGE_PADDING_PX = 8
const POPOVER_ANCHOR_GAP_PX = 6

interface PopoverPosition {
  top: number
  left: number
}

export interface DispatchTrendsRangePickerTriggerProps {
  isOpen: boolean
  dialogId: string
  triggerRef: RefObject<HTMLButtonElement | null>
  viewStart: number
  viewEnd: number
  activePreset: DispatchTrendsPreset | null
  canStepBackward: boolean
  canStepForward: boolean
  onToggleOpen: () => void
  onStepRange: (direction: TrendsStepDirection) => void
}

export interface DispatchTrendsRangePickerDialogProps {
  isOpen: boolean
  dialogId: string
  triggerRef: RefObject<HTMLButtonElement | null>
  edgeId: string | null
  viewStart: number
  viewEnd: number
  activePreset?: DispatchTrendsPreset | null
  availablePresets?: readonly DispatchTrendsPreset[]
  retention?: DispatchTrendsRetentionConfig
  followLive?: boolean
  onClose: () => void
  onSelectQuickInterval?: (interval: DispatchTrendsQuickInterval) => void
  onCommitCustomRange?: (nextWindow: DispatchTrendsViewportWindow) => void
  now?: () => number
}

export interface DispatchTrendsRangePickerProps {
  edgeId: string | null
  viewStart: number
  viewEnd: number
  activePreset: DispatchTrendsPreset | null
  availablePresets?: readonly DispatchTrendsPreset[]
  retention?: DispatchTrendsRetentionConfig
  followLive?: boolean
  canStepBackward: boolean
  canStepForward: boolean
  onStepRange: (direction: TrendsStepDirection) => void
  onSelectQuickInterval?: (interval: DispatchTrendsQuickInterval) => void
  onCommitCustomRange?: (nextWindow: DispatchTrendsViewportWindow) => void
  now?: () => number
}

function computeAnchoredPopoverPosition(
  triggerRect: DOMRect,
  popoverRect: DOMRect,
  viewportWidth: number,
  viewportHeight: number,
): PopoverPosition {
  const popoverWidth = popoverRect.width
  const popoverHeight = popoverRect.height

  const spaceBelow = viewportHeight - triggerRect.bottom - POPOVER_ANCHOR_GAP_PX - VIEWPORT_EDGE_PADDING_PX
  const spaceAbove = triggerRect.top - POPOVER_ANCHOR_GAP_PX - VIEWPORT_EDGE_PADDING_PX
  const shouldFlipAbove = popoverHeight > spaceBelow && spaceAbove > spaceBelow

  const rawTop = shouldFlipAbove
    ? triggerRect.top - POPOVER_ANCHOR_GAP_PX - popoverHeight
    : triggerRect.bottom + POPOVER_ANCHOR_GAP_PX
  const maxTop = Math.max(
    VIEWPORT_EDGE_PADDING_PX,
    viewportHeight - popoverHeight - VIEWPORT_EDGE_PADDING_PX,
  )
  const top = Math.min(maxTop, Math.max(VIEWPORT_EDGE_PADDING_PX, Math.round(rawTop)))

  const maxLeft = Math.max(
    VIEWPORT_EDGE_PADDING_PX,
    viewportWidth - popoverWidth - VIEWPORT_EDGE_PADDING_PX,
  )
  const left = Math.min(maxLeft, Math.max(VIEWPORT_EDGE_PADDING_PX, Math.round(triggerRect.left)))

  return { top, left }
}

/**
 * Manages dialog disclosure state, trigger ref, accessible dialog ID, and automatic closure
 * when the active Edge context changes.
 */
export function useTrendsRangePickerOpenState(edgeId: string | null) {
  const [isOpen, setIsOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const prevEdgeIdRef = useRef<string | null>(edgeId)
  const dialogId = useId()

  useEffect(() => {
    if (prevEdgeIdRef.current !== edgeId) {
      prevEdgeIdRef.current = edgeId
      setIsOpen(false)
    }
  }, [edgeId])

  const close = useCallback(() => {
    setIsOpen(false)
  }, [])

  const toggle = useCallback(() => {
    setIsOpen((current) => !current)
  }, [])

  return {
    isOpen,
    dialogId,
    triggerRef,
    close,
    toggle,
  }
}

/**
 * Renders the `[◀] [Trigger] [▶]` range stepper and popover trigger group inside the toolbar form.
 */
export function DispatchTrendsRangePickerTrigger({
  isOpen,
  dialogId,
  triggerRef,
  viewStart,
  viewEnd,
  activePreset,
  canStepBackward,
  canStepForward,
  onToggleOpen,
  onStepRange,
}: DispatchTrendsRangePickerTriggerProps) {
  const rangeLabel = formatDispatchTrendsRangeLabel(viewStart, viewEnd)

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-xs font-medium uppercase tracking-wide text-[#94a3b8]">
        Диапазон времени
      </span>
      <div
        role="group"
        aria-label="Диапазон времени"
        className="flex min-w-0 items-center gap-1"
      >
        <button
          type="button"
          data-testid="dispatch-trends-step-backward"
          aria-label="Предыдущий период"
          disabled={!canStepBackward}
          onClick={() => onStepRange('backward')}
          className="inline-flex min-h-9 w-8 shrink-0 items-center justify-center rounded border border-[#334155] bg-[#0f1929] text-[#cbd5e1] transition hover:border-[#38bdf8] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronLeft size={16} aria-hidden="true" />
        </button>
        <button
          ref={triggerRef}
          type="button"
          data-testid="dispatch-trends-range-trigger"
          aria-label="Выбор диапазона времени"
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          aria-controls={isOpen ? dialogId : undefined}
          onClick={onToggleOpen}
          className="inline-flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded border border-[#334155] bg-[#0f1929] px-2.5 py-1 text-left text-sm text-white transition hover:border-[#38bdf8] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#38bdf8]"
        >
          <Calendar size={15} className="shrink-0 text-[#38bdf8]" aria-hidden="true" />
          {activePreset ? (
            <span
              data-testid="dispatch-trends-active-preset-badge"
              className="shrink-0 rounded bg-[#164e63] px-1.5 py-0.5 text-[11px] font-semibold text-[#e0f2fe]"
            >
              {activePreset}
            </span>
          ) : null}
          <span data-testid="dispatch-trends-range-label" className="truncate tabular-nums">
            {rangeLabel}
          </span>
        </button>
        <button
          type="button"
          data-testid="dispatch-trends-step-forward"
          aria-label="Следующий период"
          disabled={!canStepForward}
          onClick={() => onStepRange('forward')}
          className="inline-flex min-h-9 w-8 shrink-0 items-center justify-center rounded border border-[#334155] bg-[#0f1929] text-[#cbd5e1] transition hover:border-[#38bdf8] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}

interface DispatchTrendsRangePickerBodyProps {
  viewStart: number
  viewEnd: number
  activePreset?: DispatchTrendsPreset | null
  availablePresets?: readonly DispatchTrendsPreset[]
  retention?: DispatchTrendsRetentionConfig
  onClose: () => void
  onSelectQuickInterval?: (interval: DispatchTrendsQuickInterval) => void
  onCommitCustomRange?: (nextWindow: DispatchTrendsViewportWindow) => void
  now?: () => number
}

type DraftValidationError = Extract<TrendsDraftValidationResult, { ok: false }>

function resolveInitialCalendarCursor(viewEnd: number, nowMs: number): { year: number; month: number } {
  const anchorMs = Number.isFinite(viewEnd) ? viewEnd : nowMs
  const anchorDate = new Date(anchorMs)
  return {
    year: anchorDate.getFullYear(),
    month: anchorDate.getMonth(),
  }
}

function DispatchTrendsRangePickerBody({
  viewStart,
  viewEnd,
  activePreset = null,
  availablePresets,
  retention,
  onClose,
  onSelectQuickInterval,
  onCommitCustomRange,
  now = Date.now,
}: DispatchTrendsRangePickerBodyProps) {
  const endInputId = useId()
  const [startText, setStartText] = useState(() => formatDispatchTrendsLocalInput(viewStart))
  const [endText, setEndText] = useState(() => formatDispatchTrendsLocalInput(viewEnd))
  const [pendingStartDateKey, setPendingStartDateKey] = useState<string | null>(null)
  const [draftError, setDraftError] = useState<DraftValidationError | null>(null)
  const [calendarCursor, setCalendarCursor] = useState(() =>
    resolveInitialCalendarCursor(viewEnd, now()),
  )

  const currentNowMs = now()
  const resolvedPresets =
    availablePresets ?? filterAvailableDispatchTrendsPresets(retention, currentNowMs)
  const todayShortcut = createTrendsCalendarShortcutRange({
    shortcut: 'today',
    nowMs: currentNowMs,
    retention,
  })
  const yesterdayShortcut = createTrendsCalendarShortcutRange({
    shortcut: 'yesterday',
    nowMs: currentNowMs,
    retention,
  })
  const parsedDraftStartMs = parseDispatchTrendsFlexibleInput(startText)
  const parsedDraftEndMs = parseDispatchTrendsFlexibleInput(endText)

  function handleQuickSelect(interval: DispatchTrendsQuickInterval) {
    setDraftError(null)
    onSelectQuickInterval?.(interval)
    onClose()
  }

  function handleCalendarDaySelect(clickedDateKey: string) {
    const nextSelection = applyTrendsCalendarDayClick({
      clickedDateKey,
      startText,
      endText,
      pendingStartDateKey,
    })
    setStartText(nextSelection.startText)
    setEndText(nextSelection.endText)
    setPendingStartDateKey(nextSelection.pendingStartDateKey)
    setDraftError(null)
  }

  function handleSnapEndToNow() {
    const freshNowMs = now()
    setEndText(formatDispatchTrendsLocalInput(freshNowMs))
    setPendingStartDateKey(null)
    setDraftError(null)
  }

  function commitValidatedWindow(windowToCommit: DispatchTrendsViewportWindow) {
    setDraftError(null)
    setStartText(formatDispatchTrendsLocalInput(windowToCommit.viewStart))
    setEndText(formatDispatchTrendsLocalInput(windowToCommit.viewEnd))
    onCommitCustomRange?.(windowToCommit)
    onClose()
  }

  function handleApplyCustomRange() {
    const freshNowMs = now()
    const validation = validateAndClampTrendsDraft({
      startText,
      endText,
      nowMs: freshNowMs,
      retention,
    })

    if (!validation.ok) {
      setDraftError(validation)
      return
    }

    commitValidatedWindow({
      viewStart: validation.viewStart,
      viewEnd: validation.viewEnd,
    })
  }

  function handleClampAndApply() {
    const freshNowMs = now()
    const startMs = parseDispatchTrendsFlexibleInput(startText)
    const endMs = parseDispatchTrendsFlexibleInput(endText)

    if (startMs === null || endMs === null) {
      handleApplyCustomRange()
      return
    }

    const clamped = clampDraftToRetentionAtNow({
      startMs,
      endMs,
      nowMs: freshNowMs,
      retention,
    })

    if (clamped.viewEnd - clamped.viewStart < DISPATCH_TRENDS_MIN_VIEW_SPAN_MS) {
      handleApplyCustomRange()
      return
    }

    commitValidatedWindow(clamped)
  }

  function handleInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    handleApplyCustomRange()
  }

  return (
    <>
      <div className="mt-3 grid gap-3 md:grid-cols-[minmax(10rem,0.85fr)_minmax(0,1.65fr)]">
        <section
          aria-label="Быстрые интервалы"
          className="flex flex-col gap-2 border-b border-[#1f2a3d] pb-3 md:border-b-0 md:border-r md:pb-0 md:pr-3"
        >
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#94a3b8]">
            Быстрые интервалы
          </p>
          <div className="flex flex-wrap gap-1.5 md:flex-col">
            {resolvedPresets.map((preset) => {
              const isActive = activePreset === preset
              return (
                <button
                  key={preset}
                  type="button"
                  data-testid={`dispatch-trends-quick-preset-${preset}`}
                  aria-pressed={isActive}
                  onClick={() => handleQuickSelect(preset)}
                  className={
                    isActive
                      ? 'min-h-8 rounded border border-[#38bdf8] bg-[#164e63] px-2.5 py-1 text-left text-xs font-semibold text-white transition'
                      : 'min-h-8 rounded border border-[#334155] bg-[#0f1929] px-2.5 py-1 text-left text-xs font-medium text-[#cbd5e1] transition hover:border-[#38bdf8] hover:text-white'
                  }
                >
                  {preset}
                </button>
              )
            })}
          </div>
          <div className="flex flex-wrap gap-1.5 border-t border-[#1f2a3d] pt-2 md:flex-col">
            <button
              type="button"
              data-testid="dispatch-trends-quick-today"
              disabled={!todayShortcut.available}
              onClick={() => handleQuickSelect('today')}
              className="min-h-8 rounded border border-[#334155] bg-[#0f1929] px-2.5 py-1 text-left text-xs font-medium text-[#cbd5e1] transition hover:border-[#38bdf8] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
            >
              Сегодня
            </button>
            <button
              type="button"
              data-testid="dispatch-trends-quick-yesterday"
              disabled={!yesterdayShortcut.available}
              onClick={() => handleQuickSelect('yesterday')}
              className="min-h-8 rounded border border-[#334155] bg-[#0f1929] px-2.5 py-1 text-left text-xs font-medium text-[#cbd5e1] transition hover:border-[#38bdf8] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
            >
              Вчера
            </button>
          </div>
        </section>

        <section aria-label="Произвольный интервал" className="flex min-w-0 flex-col gap-2.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#94a3b8]">
            Произвольный интервал
          </p>

          <DispatchTrendsCalendar
            displayYear={calendarCursor.year}
            displayMonth={calendarCursor.month}
            selectedStartMs={parsedDraftStartMs}
            selectedEndMs={parsedDraftEndMs}
            nowMs={currentNowMs}
            retention={retention}
            onNavigateMonth={(year, month) => setCalendarCursor({ year, month })}
            onSelectDay={handleCalendarDaySelect}
          />

          <div className="grid gap-2 sm:grid-cols-2">
            <label className="flex min-w-0 flex-col gap-1">
              <span className="text-[11px] font-medium uppercase tracking-wide text-[#94a3b8]">
                Начало
              </span>
              <input
                type="text"
                aria-label="Начало"
                data-testid="dispatch-trends-range-start-input"
                value={startText}
                placeholder="YYYY-MM-DD HH:mm:ss"
                onChange={(event) => {
                  setStartText(event.target.value)
                  setPendingStartDateKey(null)
                  setDraftError(null)
                }}
                onKeyDown={handleInputKeyDown}
                className="min-h-8 w-full rounded border border-[#334155] bg-[#0f1929] px-2 py-1 text-xs text-white tabular-nums focus:border-[#38bdf8] focus:outline-none"
              />
            </label>

            <div className="flex min-w-0 flex-col gap-1">
              <label
                htmlFor={endInputId}
                className="text-[11px] font-medium uppercase tracking-wide text-[#94a3b8]"
              >
                Конец
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  id={endInputId}
                  type="text"
                  aria-label="Конец"
                  data-testid="dispatch-trends-range-end-input"
                  value={endText}
                  placeholder="YYYY-MM-DD HH:mm:ss"
                  onChange={(event) => {
                    setEndText(event.target.value)
                    setPendingStartDateKey(null)
                    setDraftError(null)
                  }}
                  onKeyDown={handleInputKeyDown}
                  className="min-h-8 min-w-0 flex-1 rounded border border-[#334155] bg-[#0f1929] px-2 py-1 text-xs text-white tabular-nums focus:border-[#38bdf8] focus:outline-none"
                />
                <button
                  type="button"
                  data-testid="dispatch-trends-range-now"
                  onClick={handleSnapEndToNow}
                  className="min-h-8 shrink-0 rounded border border-[#334155] bg-[#0f1929] px-2.5 py-1 text-xs font-medium text-[#cbd5e1] transition hover:border-[#38bdf8] hover:text-white"
                >
                  Сейчас
                </button>
              </div>
            </div>
          </div>

          {draftError ? (
            <div
              role="alert"
              data-testid="dispatch-trends-range-error"
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--color-danger)] bg-[#190f16] px-2.5 py-2 text-xs text-[#fecdd3]"
            >
              <span>{draftError.message}</span>
              {draftError.reason === 'before-retention' && draftError.canClamp ? (
                <button
                  type="button"
                  data-testid="dispatch-trends-range-clamp-apply"
                  onClick={handleClampAndApply}
                  className="rounded border border-[#fb7185]/60 bg-[#2a121d] px-2 py-1 text-xs font-medium text-[#ffe4e6] transition hover:border-[#fda4af] hover:bg-[#3b1828]"
                >
                  Ограничить и применить
                </button>
              ) : null}
            </div>
          ) : null}
        </section>
      </div>

      <div className="mt-3 flex items-center justify-end gap-2 border-t border-[#1f2a3d] pt-2">
        <button
          type="button"
          data-testid="dispatch-trends-range-cancel"
          onClick={onClose}
          className="min-h-8 rounded border border-[#334155] bg-[#0f1929] px-3 py-1 text-xs font-medium text-[#cbd5e1] transition hover:border-[#38bdf8] hover:text-white"
        >
          Отмена
        </button>
        <button
          type="button"
          data-testid="dispatch-trends-range-apply"
          onClick={handleApplyCustomRange}
          className="min-h-8 rounded border border-[#38bdf8] bg-[#0f172a] px-3 py-1 text-xs font-semibold text-[#e0f2fe] transition hover:bg-[#123049]"
        >
          Применить
        </button>
      </div>
    </>
  )
}

/**
 * Renders the portaled `document.body` range dialog shell with fixed anchor positioning,
 * Esc focus return, outside-click filtering, Edge-change auto-close, listener cleanup,
 * draft isolation, Quick Intervals, and Custom Range calendar/validation controls.
 */
export function DispatchTrendsRangePickerDialog({
  isOpen,
  dialogId,
  triggerRef,
  edgeId,
  viewStart,
  viewEnd,
  activePreset = null,
  availablePresets,
  retention,
  onClose,
  onSelectQuickInterval,
  onCommitCustomRange,
  now,
}: DispatchTrendsRangePickerDialogProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const prevEdgeIdRef = useRef<string | null>(edgeId)
  const [position, setPosition] = useState<PopoverPosition>({
    top: VIEWPORT_EDGE_PADDING_PX,
    left: VIEWPORT_EDGE_PADDING_PX,
  })

  useEffect(() => {
    if (prevEdgeIdRef.current !== edgeId) {
      prevEdgeIdRef.current = edgeId
      if (isOpen) {
        onClose()
      }
    }
  }, [edgeId, isOpen, onClose])

  useLayoutEffect(() => {
    if (!isOpen) {
      return
    }

    function updatePosition() {
      const triggerEl = triggerRef.current
      const popoverEl = popoverRef.current
      if (!triggerEl || !popoverEl) {
        return
      }

      const nextPosition = computeAnchoredPopoverPosition(
        triggerEl.getBoundingClientRect(),
        popoverEl.getBoundingClientRect(),
        window.innerWidth,
        window.innerHeight,
      )
      setPosition((current) =>
        current.top === nextPosition.top && current.left === nextPosition.left
          ? current
          : nextPosition,
      )
    }

    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [isOpen, triggerRef])

  useEffect(() => {
    if (!isOpen) {
      return
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      onClose()
      triggerRef.current?.focus()
    }

    function handleOutsidePointerDown(event: PointerEvent | MouseEvent) {
      const target = event.target
      if (!(target instanceof Node)) {
        return
      }
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) {
        return
      }
      onClose()
    }

    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('pointerdown', handleOutsidePointerDown)
    document.addEventListener('mousedown', handleOutsidePointerDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('pointerdown', handleOutsidePointerDown)
      document.removeEventListener('mousedown', handleOutsidePointerDown)
    }
  }, [isOpen, onClose, triggerRef])

  if (!isOpen || typeof document === 'undefined') {
    return null
  }

  const rangeLabel = formatDispatchTrendsRangeLabel(viewStart, viewEnd)

  return createPortal(
    <div
      ref={popoverRef}
      id={dialogId}
      role="dialog"
      aria-modal="false"
      aria-label="Выбор диапазона времени"
      data-testid="dispatch-trends-range-dialog"
      style={{
        top: `${position.top}px`,
        left: `${position.left}px`,
        maxWidth: 'calc(100vw - 16px)',
      }}
      className="fixed z-40 max-h-[calc(100vh-16px)] w-[min(42rem,calc(100vw-16px))] overflow-y-auto rounded-lg border border-[#334155] bg-[#0a1220] p-3 text-sm text-[#e2e8f0] shadow-2xl"
    >
      <div className="flex items-center justify-between gap-3 border-b border-[#1f2a3d] pb-2">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-[#94a3b8]">
            Выбор диапазона времени
          </p>
          <p className="truncate text-xs text-[#cbd5e1] tabular-nums">{rangeLabel}</p>
        </div>
      </div>

      <DispatchTrendsRangePickerBody
        key={edgeId ?? 'no-edge'}
        viewStart={viewStart}
        viewEnd={viewEnd}
        activePreset={activePreset}
        availablePresets={availablePresets}
        retention={retention}
        onClose={onClose}
        onSelectQuickInterval={onSelectQuickInterval}
        onCommitCustomRange={onCommitCustomRange}
        now={now}
      />
    </div>,
    document.body,
  )
}

/**
 * Self-contained Time Range Picker combining toolbar trigger/steppers and portaled dialog.
 */
export function DispatchTrendsRangePicker(props: DispatchTrendsRangePickerProps) {
  const { isOpen, dialogId, triggerRef, close, toggle } = useTrendsRangePickerOpenState(
    props.edgeId,
  )

  return (
    <>
      <DispatchTrendsRangePickerTrigger
        isOpen={isOpen}
        dialogId={dialogId}
        triggerRef={triggerRef}
        viewStart={props.viewStart}
        viewEnd={props.viewEnd}
        activePreset={props.activePreset}
        canStepBackward={props.canStepBackward}
        canStepForward={props.canStepForward}
        onToggleOpen={toggle}
        onStepRange={props.onStepRange}
      />
      <DispatchTrendsRangePickerDialog
        isOpen={isOpen}
        dialogId={dialogId}
        triggerRef={triggerRef}
        edgeId={props.edgeId}
        viewStart={props.viewStart}
        viewEnd={props.viewEnd}
        activePreset={props.activePreset}
        availablePresets={props.availablePresets}
        retention={props.retention}
        followLive={props.followLive}
        onClose={close}
        onSelectQuickInterval={props.onSelectQuickInterval}
        onCommitCustomRange={props.onCommitCustomRange}
        now={props.now}
      />
    </>
  )
}
