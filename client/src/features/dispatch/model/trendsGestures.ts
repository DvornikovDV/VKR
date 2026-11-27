export const PINCH_ZOOM_MULTIPLIER = 4
export const WHEEL_LINE_HEIGHT_PX = 16
export const MIN_WHEEL_PAGE_HEIGHT_PX = 200

const DOM_DELTA_PIXEL = 0
const DOM_DELTA_LINE = 1
const DOM_DELTA_PAGE = 2

export interface NormalizeWheelDeltasParams {
  deltaX: number
  deltaY: number
  deltaMode: number
  containerHeight: number
  ctrlKey?: boolean
  metaKey?: boolean
}

export interface NormalizedWheelDeltas {
  normX: number
  normY: number
  isZero: boolean
}

export interface ResolveWheelGestureIntentParams extends NormalizeWheelDeltasParams {
  isFocused: boolean
  disabled?: boolean
}

export type WheelGestureIntent =
  | {
      type: 'noop'
      preventDefault: false
    }
  | {
      type: 'passthrough'
      preventDefault: false
    }
  | {
      type: 'zoom'
      preventDefault: true
      deltaY: number
    }
  | {
      type: 'pan-x'
      preventDefault: true
      deltaX: number
    }

function resolveWheelDeltaMultiplier(
  deltaMode: number,
  containerHeight: number,
  isPinchModifier: boolean,
): number {
  if (deltaMode === DOM_DELTA_LINE) {
    return WHEEL_LINE_HEIGHT_PX
  }

  if (deltaMode === DOM_DELTA_PAGE) {
    const safeHeight =
      Number.isFinite(containerHeight) && containerHeight > 0 ? containerHeight : 0
    return Math.max(MIN_WHEEL_PAGE_HEIGHT_PX, safeHeight)
  }

  if (deltaMode === DOM_DELTA_PIXEL && isPinchModifier) {
    return PINCH_ZOOM_MULTIPLIER
  }

  return 1
}

/**
 * Normalizes WheelEvent deltaX/deltaY into pixel-equivalent deltas across
 * pixel, line, and page deltaMode units, applying the pinch multiplier for
 * ctrl/meta pixel wheel events and flagging zero-delta events as no-ops.
 */
export function normalizeWheelDeltas({
  deltaX,
  deltaY,
  deltaMode,
  containerHeight,
  ctrlKey = false,
  metaKey = false,
}: NormalizeWheelDeltasParams): NormalizedWheelDeltas {
  const safeX = Number.isFinite(deltaX) ? deltaX : 0
  const safeY = Number.isFinite(deltaY) ? deltaY : 0

  if (safeX === 0 && safeY === 0) {
    return {
      normX: 0,
      normY: 0,
      isZero: true,
    }
  }

  const multiplier = resolveWheelDeltaMultiplier(
    deltaMode,
    containerHeight,
    ctrlKey || metaKey,
  )

  return {
    normX: safeX * multiplier,
    normY: safeY * multiplier,
    isZero: false,
  }
}

/**
 * Resolves whether a wheel event should pass through for vertical page
 * scrolling, zoom the X viewport, pan horizontally on trackpad deltaX,
 * or be ignored as a no-op.
 */
export function resolveWheelGestureIntent({
  deltaX,
  deltaY,
  deltaMode,
  containerHeight,
  ctrlKey = false,
  metaKey = false,
  isFocused,
  disabled = false,
}: ResolveWheelGestureIntentParams): WheelGestureIntent {
  if (disabled) {
    return {
      type: 'noop',
      preventDefault: false,
    }
  }

  const { normX, normY, isZero } = normalizeWheelDeltas({
    deltaX,
    deltaY,
    deltaMode,
    containerHeight,
    ctrlKey,
    metaKey,
  })

  if (isZero) {
    return {
      type: 'noop',
      preventDefault: false,
    }
  }

  if (ctrlKey || metaKey) {
    if (normY === 0) {
      return {
        type: 'noop',
        preventDefault: false,
      }
    }

    return {
      type: 'zoom',
      preventDefault: true,
      deltaY: normY,
    }
  }

  if (!isFocused) {
    return {
      type: 'passthrough',
      preventDefault: false,
    }
  }

  if (Math.abs(normX) > Math.abs(normY)) {
    return {
      type: 'pan-x',
      preventDefault: true,
      deltaX: normX,
    }
  }

  return {
    type: 'zoom',
    preventDefault: true,
    deltaY: normY,
  }
}
