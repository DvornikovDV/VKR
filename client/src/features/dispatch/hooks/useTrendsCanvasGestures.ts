import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { resolveWheelGestureIntent } from '@/features/dispatch/model/trendsGestures'
import {
  createTrendsXScale,
  createTrendsYScale,
  findNearestHistoryPoint,
} from '@/features/dispatch/model/trendsScales'
import {
  computeRangeSelectionWindow,
  panViewportX,
  panViewportY,
  zoomViewportXAtCursor,
  type DispatchTrendsViewportX,
  type DispatchTrendsYBounds,
  type DispatchTrendsYScaleMode,
} from '@/features/dispatch/model/trendsViewport'
import type { TelemetryHistoryPoint } from '@/shared/api/telemetryHistory'

export interface TrendsCanvasHoverMatch {
  point: TelemetryHistoryPoint
  x: number
  y: number
  timestampMs: number
}

export interface TrendsCanvasRangeSelection {
  leftPx: number
  widthPx: number
  startRatio: number
  endRatio: number
}

export interface UseTrendsCanvasGesturesOptions {
  containerRef: RefObject<HTMLElement | null>
  series: readonly TelemetryHistoryPoint[]
  viewStart: number
  viewEnd: number
  yScaleMode: DispatchTrendsYScaleMode
  yBounds: DispatchTrendsYBounds
  valueMode?: 'min' | 'max' | 'avg' | 'last'
  nowMs?: number | (() => number)
  onViewportXChange?: (next: DispatchTrendsViewportX) => void
  onPanYChange?: (next: DispatchTrendsYBounds) => void
  onHoverChange?: (hover: TrendsCanvasHoverMatch | null) => void
  onRangeSelectionChange?: (selection: TrendsCanvasRangeSelection | null) => void
  disabled?: boolean
}

export interface TrendsCanvasPointerHandlers {
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerLeave: () => void
}

export interface UseTrendsCanvasGesturesResult {
  isDragging: boolean
  rangeSelection: TrendsCanvasRangeSelection | null
  handlers: TrendsCanvasPointerHandlers
}

interface DragSession {
  pointerId: number
  lastClientX: number
  lastClientY: number
}

interface RangeSelectSession {
  pointerId: number
  startX: number
  currentX: number
  boundsLeft: number
  boundsWidth: number
  anchorViewStart: number
  anchorViewEnd: number
}

interface HoverEmissionState {
  pointTime: string
  valueMode: 'min' | 'max' | 'avg' | 'last'
  viewStart: number
  viewEnd: number
  yMin: number
  yMax: number
  series: readonly TelemetryHistoryPoint[]
}

export const MIN_RANGE_SELECT_PX = 6

const WHEEL_ZOOM_SENSITIVITY = 0.0015
const MIN_WHEEL_FACTOR_PER_FRAME = 0.5
const MAX_WHEEL_FACTOR_PER_FRAME = 2
const HOVER_SNAP_RADIUS_PX = 32
const MIN_HOVER_DISTANCE_MS = 1_000

function clampLocalX(clientX: number, boundsLeft: number, boundsWidth: number): number {
  return Math.min(boundsWidth, Math.max(0, clientX - boundsLeft))
}

function buildRangeSelectionPreview(
  session: RangeSelectSession,
): TrendsCanvasRangeSelection | null {
  const widthPx = Math.abs(session.currentX - session.startX)
  if (widthPx < MIN_RANGE_SELECT_PX || session.boundsWidth <= 0) {
    return null
  }

  const leftPx = Math.min(session.startX, session.currentX)
  return {
    leftPx,
    widthPx,
    startRatio: leftPx / session.boundsWidth,
    endRatio: (leftPx + widthPx) / session.boundsWidth,
  }
}

function setPointerCaptureSafe(target: HTMLElement | null | undefined, pointerId: number) {
  if (target && typeof target.setPointerCapture === 'function') {
    try {
      target.setPointerCapture(pointerId)
    } catch {
      // Ignore synthetic test events without native pointer capture.
    }
  }
}

function releasePointerCaptureSafe(target: HTMLElement | null | undefined, pointerId: number) {
  if (target && typeof target.releasePointerCapture === 'function') {
    try {
      target.releasePointerCapture(pointerId)
    } catch {
      // Ignore synthetic test events without active pointer capture.
    }
  }
}

function resolveNowMs(nowMs: number | (() => number) | undefined): number {
  if (typeof nowMs === 'function') {
    return nowMs()
  }
  return typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now()
}

function measureContainer(element: HTMLElement): {
  left: number
  top: number
  width: number
  height: number
} {
  const rect = element.getBoundingClientRect()
  const width = rect.width > 0 ? rect.width : element.clientWidth
  const height = rect.height > 0 ? rect.height : element.clientHeight
  return {
    left: rect.left,
    top: rect.top,
    width,
    height,
  }
}

/**
 * Manages rAF-coalesced wheel X-zoom, horizontal X pointer pan, conditional
 * manual Y pointer pan, and O(log N) hover lookup locally without global state.
 */
export function useTrendsCanvasGestures(
  options: UseTrendsCanvasGesturesOptions,
): UseTrendsCanvasGesturesResult {
  const [isDragging, setIsDragging] = useState(false)
  const [rangeSelection, setRangeSelection] = useState<TrendsCanvasRangeSelection | null>(null)

  const propsRef = useRef(options)
  propsRef.current = options

  const optimisticXRef = useRef<DispatchTrendsViewportX>({
    viewStart: options.viewStart,
    viewEnd: options.viewEnd,
  })
  const optimisticYRef = useRef<DispatchTrendsYBounds>(options.yBounds)

  useEffect(() => {
    optimisticXRef.current = { viewStart: options.viewStart, viewEnd: options.viewEnd }
  }, [options.viewStart, options.viewEnd])

  useEffect(() => {
    optimisticYRef.current = options.yBounds
  }, [options.yBounds])

  const rafIdRef = useRef<number | null>(null)
  const dragSessionRef = useRef<DragSession | null>(null)
  const rangeSelectSessionRef = useRef<RangeSelectSession | null>(null)
  const rangeSelectionRef = useRef<TrendsCanvasRangeSelection | null>(null)
  const pendingWheelDeltaRef = useRef(0)
  const pendingWheelPanXRef = useRef(0)
  const pendingWheelRatioRef = useRef(0.5)
  const pendingPanDeltaRef = useRef<{ dx: number; dy: number } | null>(null)
  const pendingHoverClientRef = useRef<{ clientX: number; clientY: number } | null>(null)
  const lastHoverStateRef = useRef<HoverEmissionState | null>(null)

  function updateRangeSelection(next: TrendsCanvasRangeSelection | null) {
    const prev = rangeSelectionRef.current
    if (
      prev === next ||
      (prev !== null &&
        next !== null &&
        prev.leftPx === next.leftPx &&
        prev.widthPx === next.widthPx)
    ) {
      return
    }
    rangeSelectionRef.current = next
    setRangeSelection(next)
    propsRef.current.onRangeSelectionChange?.(next)
  }

  const scheduleFrameRef = useRef<() => void>(() => {})

  scheduleFrameRef.current = () => {
    if (rafIdRef.current !== null) {
      return
    }

    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null
      const current = propsRef.current
      if (current.disabled) {
        pendingWheelDeltaRef.current = 0
        pendingWheelPanXRef.current = 0
        pendingPanDeltaRef.current = null
        pendingHoverClientRef.current = null
        return
      }

      const container = current.containerRef.current
      const bounds = container ? measureContainer(container) : null
      const now = resolveNowMs(current.nowMs)

      const wheelDelta = pendingWheelDeltaRef.current
      if (wheelDelta !== 0) {
        pendingWheelDeltaRef.current = 0
        const zoomFactor = Math.min(
          MAX_WHEEL_FACTOR_PER_FRAME,
          Math.max(MIN_WHEEL_FACTOR_PER_FRAME, Math.exp(wheelDelta * WHEEL_ZOOM_SENSITIVITY)),
        )
        const nextX = zoomViewportXAtCursor({
          viewStart: optimisticXRef.current.viewStart,
          viewEnd: optimisticXRef.current.viewEnd,
          cursorRatio: pendingWheelRatioRef.current,
          zoomFactor,
          nowMs: now,
        })
        optimisticXRef.current = nextX
        current.onViewportXChange?.(nextX)
      }

      const wheelPanX = pendingWheelPanXRef.current
      if (wheelPanX !== 0) {
        pendingWheelPanXRef.current = 0
        if (bounds && bounds.width > 0) {
          const spanMs = optimisticXRef.current.viewEnd - optimisticXRef.current.viewStart
          const deltaMs = (wheelPanX / bounds.width) * spanMs
          const nextX = panViewportX({
            viewStart: optimisticXRef.current.viewStart,
            viewEnd: optimisticXRef.current.viewEnd,
            deltaMs,
            nowMs: now,
          })
          optimisticXRef.current = nextX
          current.onViewportXChange?.(nextX)
        }
      }

      const panDelta = pendingPanDeltaRef.current
      if (panDelta && bounds && bounds.width > 0) {
        pendingPanDeltaRef.current = null
        if (panDelta.dx !== 0) {
          const spanMs = optimisticXRef.current.viewEnd - optimisticXRef.current.viewStart
          const deltaMs = -(panDelta.dx / bounds.width) * spanMs
          const nextX = panViewportX({
            viewStart: optimisticXRef.current.viewStart,
            viewEnd: optimisticXRef.current.viewEnd,
            deltaMs,
            nowMs: now,
          })
          optimisticXRef.current = nextX
          current.onViewportXChange?.(nextX)
        }

        if (panDelta.dy !== 0 && bounds.height > 0 && current.yScaleMode === 'manual') {
          const ySpan = optimisticYRef.current.yMax - optimisticYRef.current.yMin
          const deltaValue = (panDelta.dy / bounds.height) * ySpan
          const nextY = panViewportY({
            yScaleMode: current.yScaleMode,
            yBounds: optimisticYRef.current,
            deltaValue,
          })
          if (
            nextY &&
            (nextY.yMin !== optimisticYRef.current.yMin ||
              nextY.yMax !== optimisticYRef.current.yMax)
          ) {
            optimisticYRef.current = nextY
            current.onPanYChange?.(nextY)
          }
        }
      }

      const hoverPos = pendingHoverClientRef.current
      if (
        hoverPos &&
        bounds &&
        bounds.width > 0 &&
        bounds.height > 0 &&
        !dragSessionRef.current &&
        !rangeSelectSessionRef.current
      ) {
        pendingHoverClientRef.current = null
        const localX = Math.min(bounds.width, Math.max(0, hoverPos.clientX - bounds.left))
        const activeX = optimisticXRef.current
        const activeY = optimisticYRef.current
        const xScale = createTrendsXScale(activeX.viewStart, activeX.viewEnd, bounds.width)
        const yScale = createTrendsYScale(activeY.yMin, activeY.yMax, bounds.height)
        const targetTimeMs = xScale.toValue(localX)
        const maxDistanceMs = Math.max(
          MIN_HOVER_DISTANCE_MS,
          ((activeX.viewEnd - activeX.viewStart) / bounds.width) * HOVER_SNAP_RADIUS_PX,
        )

        const match = findNearestHistoryPoint(current.series, targetTimeMs, maxDistanceMs)
        const valueMode = current.valueMode ?? 'avg'
        if (!match) {
          if (lastHoverStateRef.current !== null) {
            lastHoverStateRef.current = null
            current.onHoverChange?.(null)
          }
        } else {
          const prev = lastHoverStateRef.current
          const isSameHoverTarget =
            prev !== null &&
            prev.pointTime === match.point.pointTime &&
            prev.valueMode === valueMode &&
            prev.viewStart === activeX.viewStart &&
            prev.viewEnd === activeX.viewEnd &&
            prev.yMin === activeY.yMin &&
            prev.yMax === activeY.yMax &&
            prev.series === current.series
          if (!isSameHoverTarget) {
            lastHoverStateRef.current = {
              pointTime: match.point.pointTime,
              valueMode,
              viewStart: activeX.viewStart,
              viewEnd: activeX.viewEnd,
              yMin: activeY.yMin,
              yMax: activeY.yMax,
              series: current.series,
            }
            current.onHoverChange?.({
              point: match.point,
              timestampMs: match.timestampMs,
              x: xScale.toPixel(match.timestampMs),
              y: yScale.toPixel(match.point[valueMode]),
            })
          }
        }
      }
    })
  }

  useEffect(() => {
    const container = options.containerRef.current
    if (!container) {
      return
    }

    const handleWheel = (event: WheelEvent) => {
      const current = propsRef.current
      if (current.disabled) {
        return
      }

      const bounds = measureContainer(container)
      const intent = resolveWheelGestureIntent({
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        containerHeight: bounds.height,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        isFocused: document.activeElement === container,
        disabled: current.disabled,
      })

      if (!intent.preventDefault) {
        return
      }

      event.preventDefault()

      if (intent.type === 'pan-x') {
        pendingWheelPanXRef.current += intent.deltaX
        scheduleFrameRef.current()
        return
      }

      const ratio =
        bounds.width > 0
          ? Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width))
          : 0.5

      pendingWheelDeltaRef.current += intent.deltaY
      pendingWheelRatioRef.current = ratio
      scheduleFrameRef.current()
    }

    container.addEventListener('wheel', handleWheel, { passive: false })
    return () => {
      container.removeEventListener('wheel', handleWheel)
    }
  }, [options.containerRef])

  useEffect(() => {
    if (!options.disabled) {
      return
    }
    dragSessionRef.current = null
    rangeSelectSessionRef.current = null
    pendingWheelDeltaRef.current = 0
    pendingWheelPanXRef.current = 0
    pendingPanDeltaRef.current = null
    pendingHoverClientRef.current = null
    setIsDragging(false)
    if (rangeSelectionRef.current !== null) {
      rangeSelectionRef.current = null
      setRangeSelection(null)
      propsRef.current.onRangeSelectionChange?.(null)
    }
  }, [options.disabled])

  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current)
        rafIdRef.current = null
      }
      dragSessionRef.current = null
      rangeSelectSessionRef.current = null
      rangeSelectionRef.current = null
      pendingWheelDeltaRef.current = 0
      pendingWheelPanXRef.current = 0
      pendingPanDeltaRef.current = null
      pendingHoverClientRef.current = null
      lastHoverStateRef.current = null
    }
  }, [])

  function endDrag(event: ReactPointerEvent<HTMLElement>) {
    const activeDrag = dragSessionRef.current
    if (!activeDrag || activeDrag.pointerId !== event.pointerId) {
      return
    }

    dragSessionRef.current = null
    setIsDragging(false)
    releasePointerCaptureSafe(event.currentTarget, event.pointerId)
  }

  function endRangeSelection(event: ReactPointerEvent<HTMLElement>, shouldCommit: boolean): boolean {
    const activeRange = rangeSelectSessionRef.current
    if (!activeRange || activeRange.pointerId !== event.pointerId) {
      return false
    }

    rangeSelectSessionRef.current = null
    updateRangeSelection(null)
    releasePointerCaptureSafe(event.currentTarget, event.pointerId)

    if (
      shouldCommit &&
      !propsRef.current.disabled &&
      activeRange.boundsWidth > 0 &&
      Math.abs(activeRange.currentX - activeRange.startX) >= MIN_RANGE_SELECT_PX
    ) {
      const nextX = computeRangeSelectionWindow({
        viewStart: activeRange.anchorViewStart,
        viewEnd: activeRange.anchorViewEnd,
        startRatio: activeRange.startX / activeRange.boundsWidth,
        endRatio: activeRange.currentX / activeRange.boundsWidth,
        nowMs: resolveNowMs(propsRef.current.nowMs),
      })
      optimisticXRef.current = nextX
      propsRef.current.onViewportXChange?.(nextX)
    }

    return true
  }

  return {
    isDragging,
    rangeSelection,
    handlers: {
      onPointerDown(event) {
        if (propsRef.current.disabled || event.button !== 0) {
          return
        }
        if (dragSessionRef.current || rangeSelectSessionRef.current) {
          return
        }

        const container = propsRef.current.containerRef.current
        if (container && typeof container.focus === 'function') {
          container.focus({ preventScroll: true })
        }

        if (event.shiftKey) {
          if (!container) {
            return
          }
          const bounds = measureContainer(container)
          if (bounds.width <= 0) {
            return
          }
          const startX = clampLocalX(event.clientX, bounds.left, bounds.width)
          rangeSelectSessionRef.current = {
            pointerId: event.pointerId,
            startX,
            currentX: startX,
            boundsLeft: bounds.left,
            boundsWidth: bounds.width,
            anchorViewStart: optimisticXRef.current.viewStart,
            anchorViewEnd: optimisticXRef.current.viewEnd,
          }
          pendingHoverClientRef.current = null
          if (lastHoverStateRef.current !== null) {
            lastHoverStateRef.current = null
            propsRef.current.onHoverChange?.(null)
          }
          updateRangeSelection(null)
          setPointerCaptureSafe(event.currentTarget, event.pointerId)
          return
        }

        dragSessionRef.current = {
          pointerId: event.pointerId,
          lastClientX: event.clientX,
          lastClientY: event.clientY,
        }
        pendingHoverClientRef.current = null
        setIsDragging(true)
        setPointerCaptureSafe(event.currentTarget, event.pointerId)
      },

      onPointerMove(event) {
        if (propsRef.current.disabled) {
          return
        }

        const activeRange = rangeSelectSessionRef.current
        if (activeRange && activeRange.pointerId === event.pointerId) {
          activeRange.currentX = clampLocalX(
            event.clientX,
            activeRange.boundsLeft,
            activeRange.boundsWidth,
          )
          pendingHoverClientRef.current = null
          updateRangeSelection(buildRangeSelectionPreview(activeRange))
          return
        }

        const activeDrag = dragSessionRef.current
        if (activeDrag && activeDrag.pointerId === event.pointerId) {
          const dx = event.clientX - activeDrag.lastClientX
          const dy = event.clientY - activeDrag.lastClientY
          activeDrag.lastClientX = event.clientX
          activeDrag.lastClientY = event.clientY

          const prevPan = pendingPanDeltaRef.current
          pendingPanDeltaRef.current = prevPan
            ? { dx: prevPan.dx + dx, dy: prevPan.dy + dy }
            : { dx, dy }
          pendingHoverClientRef.current = null
          scheduleFrameRef.current()
          return
        }

        pendingHoverClientRef.current = {
          clientX: event.clientX,
          clientY: event.clientY,
        }
        scheduleFrameRef.current()
      },

      onPointerUp(event) {
        if (endRangeSelection(event, true)) {
          return
        }
        endDrag(event)
      },

      onPointerCancel(event) {
        if (endRangeSelection(event, false)) {
          return
        }
        endDrag(event)
      },

      onPointerLeave() {
        pendingHoverClientRef.current = null
        if (
          !dragSessionRef.current &&
          !rangeSelectSessionRef.current &&
          lastHoverStateRef.current !== null
        ) {
          lastHoverStateRef.current = null
          propsRef.current.onHoverChange?.(null)
        }
      },
    },
  }
}
