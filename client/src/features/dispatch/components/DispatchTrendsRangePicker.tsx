import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react'
import type { DispatchTrendsQuickInterval } from '@/features/dispatch/hooks/useDispatchTrendsViewport'
import type {
  DispatchTrendsPreset,
  DispatchTrendsRetentionConfig,
  DispatchTrendsViewportWindow,
} from '@/features/dispatch/model/trends'
import {
  formatDispatchTrendsRangeLabel,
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

/**
 * Renders the portaled `document.body` range dialog shell with fixed anchor positioning,
 * Esc focus return, outside-click filtering, Edge-change auto-close, and listener cleanup.
 */
export function DispatchTrendsRangePickerDialog({
  isOpen,
  dialogId,
  triggerRef,
  edgeId,
  viewStart,
  viewEnd,
  onClose,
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
      <div className="mt-3 flex items-center justify-end gap-2 border-t border-[#1f2a3d] pt-2">
        <button
          type="button"
          data-testid="dispatch-trends-range-cancel"
          onClick={onClose}
          className="min-h-8 rounded border border-[#334155] bg-[#0f1929] px-3 py-1 text-xs font-medium text-[#cbd5e1] transition hover:border-[#38bdf8] hover:text-white"
        >
          Отмена
        </button>
      </div>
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
