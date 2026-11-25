import { useEffect, useMemo, useState } from 'react'
import { Circle, Group, Image as KonvaImage, Layer, Line, Rect, Stage, Text } from 'react-konva'
import type {
  DashboardAlarmVisualState,
  DashboardCanvasPoint,
  DashboardAlarmSeverity,
  DashboardAlarmVisualLifecycleMode,
  DashboardCommandLifecycleByWidgetId,
  DashboardCommandType,
  DashboardConnectionPoint,
  DashboardDiagramBounds,
  DashboardRuntimeProjection,
  DashboardRuntimeLayout,
  DashboardSavedImage,
  DashboardWidget,
} from '@/features/dashboard/model/types'
import type {
  DashboardViewportPanInput,
  DashboardViewportSize,
  DashboardViewportState,
} from '@/features/dashboard/model/viewport'

interface DashboardVisualSurfaceProps {
  runtimeLayout: DashboardRuntimeLayout
  runtimeProjection: DashboardRuntimeProjection | null
  alarmVisualState?: DashboardAlarmVisualState
  commandLifecycleByWidgetId?: DashboardCommandLifecycleByWidgetId
  onCommandCommit?: (command: DashboardVisualCommandCommit) => void
  viewport: DashboardViewportState
  viewportSize: DashboardViewportSize
  onPanViewport: (pan: DashboardViewportPanInput) => void
  onZoomAtCursor?: (anchor: DashboardCanvasPoint, factor: number) => void
}

interface DashboardVisualCommandCommit {
  widgetId: string
  deviceId: string
  commandType: DashboardCommandType
  value?: boolean | number
}

type KonvaDragEvent = {
  target: {
    x: () => number
    y: () => number
  }
}

type KonvaWheelEvent = {
  evt: WheelEvent
  target: {
    getStage: () => { getPointerPosition: () => { x: number; y: number } | null } | null
  }
}

const GRID_STEP = 40
const MIN_WORKSPACE_PADDING = 480
const WORKSPACE_VIEWPORT_PADDING_FACTOR = 2
const CONNECTION_POINT_RADIUS = 5
const COMMAND_STATE_BADGE_HEIGHT = 22
const COMMAND_STATE_BADGE_MARGIN = 4
const WORKSPACE_BACKGROUND = '#eaf4ff'
const WORKSPACE_GRID_LINE = '#cfe0f2'
export const DASHBOARD_ALARM_WIDGET_OUTLINE_TEST_ID_PREFIX = 'dashboard-visual-alarm-widget-outline'
export const DASHBOARD_ALARM_WIDGET_BADGE_TEST_ID_PREFIX = 'dashboard-visual-alarm-widget-badge'
export const DASHBOARD_ALARM_IMAGE_BADGE_TEST_ID_PREFIX = 'dashboard-visual-alarm-image-badge'
export const DASHBOARD_ALARM_BADGE_COUNT_TEST_ID_SUFFIX = 'count'
export const DASHBOARD_ALARM_VISUAL_BADGE_RADIUS = 11
export const DASHBOARD_ALARM_VISUAL_BADGE_MIN_WIDTH = 22
export const DASHBOARD_ALARM_VISUAL_OUTLINE_PADDING = 4
export const DASHBOARD_ALARM_VISUAL_OUTLINE_STROKE_WIDTH = 3
export const DASHBOARD_ALARM_VISUAL_IMAGE_BADGE_OFFSET = 8
export const DASHBOARD_ALARM_VISUAL_TEST_IDS = {
  widgetOutline: (widgetId: string) => `${DASHBOARD_ALARM_WIDGET_OUTLINE_TEST_ID_PREFIX}-${widgetId}`,
  widgetBadge: (widgetId: string) => `${DASHBOARD_ALARM_WIDGET_BADGE_TEST_ID_PREFIX}-${widgetId}`,
  widgetBadgeCount: (widgetId: string) =>
    `${DASHBOARD_ALARM_WIDGET_BADGE_TEST_ID_PREFIX}-${widgetId}-${DASHBOARD_ALARM_BADGE_COUNT_TEST_ID_SUFFIX}`,
  imageBadge: (imageId: string) => `${DASHBOARD_ALARM_IMAGE_BADGE_TEST_ID_PREFIX}-${imageId}`,
  imageBadgeCount: (imageId: string) =>
    `${DASHBOARD_ALARM_IMAGE_BADGE_TEST_ID_PREFIX}-${imageId}-${DASHBOARD_ALARM_BADGE_COUNT_TEST_ID_SUFFIX}`,
} as const
export const DASHBOARD_ALARM_VISUAL_COLORS = {
  warning: {
    outline: '#f59e0b',
    badge: '#f97316',
    text: '#111827',
  },
  danger: {
    outline: '#dc2626',
    badge: '#ef4444',
    text: '#ffffff',
  },
} as const satisfies Record<DashboardAlarmSeverity, { outline: string; badge: string; text: string }>
export const DASHBOARD_ALARM_VISUAL_LIFECYCLE_STYLES = {
  active_unacknowledged: {
    dash: undefined,
    opacity: 1,
    pulse: true,
  },
  active_acknowledged: {
    dash: undefined,
    opacity: 0.88,
    pulse: false,
  },
  cleared_unacknowledged: {
    dash: [8, 5],
    opacity: 0.72,
    pulse: false,
  },
} as const satisfies Record<
  DashboardAlarmVisualLifecycleMode,
  { dash: readonly number[] | undefined; opacity: number; pulse: boolean }
>
const EMPTY_DASHBOARD_ALARM_VISUAL_STATE: DashboardAlarmVisualState = {
  widgetById: {},
  imageById: {},
}
const DASHBOARD_ALARM_VISUAL_PULSE_INTERVAL_MS = 700
const DASHBOARD_ALARM_VISUAL_PULSE_DIM_OPACITY = 0.62

function toFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function resolveImageWidth(image: DashboardSavedImage): number {
  return Math.max(0, toFiniteNumber(image.width, 0) * toFiniteNumber(image.scaleX, 1))
}

function resolveImageHeight(image: DashboardSavedImage): number {
  return Math.max(0, toFiniteNumber(image.height, 0) * toFiniteNumber(image.scaleY, 1))
}

function resolveWidgetWidth(widget: DashboardWidget): number {
  return Math.max(0, toFiniteNumber(widget.width, 0))
}

function resolveWidgetHeight(widget: DashboardWidget): number {
  return Math.max(0, toFiniteNumber(widget.height, 0))
}

function selectWidgetCaption(widget: DashboardWidget): string {
  if (typeof widget.label === 'string' && widget.label.trim().length > 0) {
    return widget.label.trim()
  }

  if (typeof widget.text === 'string' && widget.text.trim().length > 0) {
    return widget.text.trim()
  }

  return widget.id
}

function formatAlarmBadgeCount(count: number): string {
  const safeCount = Math.max(0, Math.trunc(toFiniteNumber(count, 0)))
  return safeCount > 99 ? '99+' : String(safeCount)
}

function resolveAlarmBadgeWidth(countText: string): number {
  return Math.max(DASHBOARD_ALARM_VISUAL_BADGE_MIN_WIDTH, 14 + countText.length * 7)
}

function shouldRenderImageAlarmBadge(imageAlarmState: {
  widgetIds: readonly string[]
  bindingKeys: readonly string[]
}): boolean {
  return imageAlarmState.widgetIds.length > 1 || imageAlarmState.bindingKeys.length > 1
}

function hasPulsingAlarmVisualState(alarmVisualState: DashboardAlarmVisualState): boolean {
  return [...Object.values(alarmVisualState.widgetById), ...Object.values(alarmVisualState.imageById)]
    .some((state) => state.count > 0 && DASHBOARD_ALARM_VISUAL_LIFECYCLE_STYLES[state.lifecycleMode].pulse)
}

function resolveAlarmVisualOpacity(
  lifecycleMode: DashboardAlarmVisualLifecycleMode,
  pulsePhase: boolean,
): number {
  const lifecycleStyle = DASHBOARD_ALARM_VISUAL_LIFECYCLE_STYLES[lifecycleMode]

  if (!lifecycleStyle.pulse) {
    return lifecycleStyle.opacity
  }

  return pulsePhase ? lifecycleStyle.opacity : DASHBOARD_ALARM_VISUAL_PULSE_DIM_OPACITY
}

function isConnectionPointOffset(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
}

function resolveConnectionPointPosition(
  point: DashboardConnectionPoint,
  image: DashboardSavedImage,
): DashboardCanvasPoint | null {
  if (!isConnectionPointOffset(point.offset)) {
    return null
  }

  const x = toFiniteNumber(image.x, 0)
  const y = toFiniteNumber(image.y, 0)
  const width = resolveImageWidth(image)
  const height = resolveImageHeight(image)
  const offset = point.offset

  switch (point.side) {
    case 'top':
      return { x: x + width * offset, y }
    case 'right':
      return { x: x + width, y: y + height * offset }
    case 'bottom':
      return { x: x + width * offset, y: y + height }
    case 'left':
      return { x, y: y + height * offset }
    default:
      return null
  }
}

function createGridLinePositions(start: number, end: number): number[] {
  const first = Math.floor(start / GRID_STEP) * GRID_STEP
  const positions: number[] = []

  for (let position = first; position <= end; position += GRID_STEP) {
    positions.push(position)
  }

  return positions
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function resolveWorkspacePadding(viewport: DashboardViewportState, viewportSize: DashboardViewportSize): number {
  const safeScale = Math.max(0.01, viewport.scale)
  const visibleWorldSize = Math.max(viewportSize.width, viewportSize.height) / safeScale

  return Math.max(MIN_WORKSPACE_PADDING, visibleWorldSize * WORKSPACE_VIEWPORT_PADDING_FACTOR)
}

function resolveBoundedViewportOffset(
  requestedOffset: DashboardCanvasPoint,
  gridBounds: DashboardDiagramBounds,
  viewport: DashboardViewportState,
  viewportSize: DashboardViewportSize,
): DashboardCanvasPoint {
  const scale = Math.max(0.01, viewport.scale)
  const workspaceWidth = (gridBounds.maxX - gridBounds.minX) * scale
  const workspaceHeight = (gridBounds.maxY - gridBounds.minY) * scale

  const centerX = (viewportSize.width - workspaceWidth) / 2 - gridBounds.minX * scale
  const centerY = (viewportSize.height - workspaceHeight) / 2 - gridBounds.minY * scale

  const minX = viewportSize.width - gridBounds.maxX * scale
  const maxX = -gridBounds.minX * scale
  const minY = viewportSize.height - gridBounds.maxY * scale
  const maxY = -gridBounds.minY * scale

  return {
    x: workspaceWidth <= viewportSize.width ? centerX : clamp(requestedOffset.x, minX, maxX),
    y: workspaceHeight <= viewportSize.height ? centerY : clamp(requestedOffset.y, minY, maxY),
  }
}

function formatRenderIssueSummary(runtimeLayout: DashboardRuntimeLayout): string | null {
  if (runtimeLayout.renderIssues.length === 0) {
    return null
  }

  const blockingCount = runtimeLayout.renderIssues.filter((issue) => issue.severity === 'blocking').length
  const recoverableCount = runtimeLayout.renderIssues.length - blockingCount
  const parts = [
    blockingCount > 0 ? `${blockingCount} блокирующих` : null,
    recoverableCount > 0 ? `${recoverableCount} восстановимых` : null,
  ].filter(Boolean)

  return `Проблемы визуальной отрисовки: ${parts.join(', ')}`
}

function resolveLedRadius(widget: DashboardWidget, width: number, height: number): number {
  const savedRadius = toFiniteNumber(widget.radius, 0)
  if (savedRadius > 0) {
    return savedRadius
  }

  return Math.max(6, Math.min(width, height) / 2)
}

function resolveNumericWidgetBounds(widget: DashboardWidget): { min: number; max: number } {
  const min = toFiniteNumber(widget.min, 0)
  const max = toFiniteNumber(widget.max, 100)

  return max > min ? { min, max } : { min: 0, max: 100 }
}

function resolveCommandNumericBounds(
  widget: DashboardWidget,
  commandProjection: DashboardRuntimeProjection['commandAvailabilityByWidgetId'][string] | undefined,
): { min: number; max: number } {
  const commandMin = commandProjection?.catalogCommand?.min
  const commandMax = commandProjection?.catalogCommand?.max

  if (
    typeof commandMin === 'number' &&
    Number.isFinite(commandMin) &&
    typeof commandMax === 'number' &&
    Number.isFinite(commandMax) &&
    commandMax > commandMin
  ) {
    return { min: commandMin, max: commandMax }
  }

  return resolveNumericWidgetBounds(widget)
}

function resolveNumberInputStep(widget: DashboardWidget): number {
  return typeof widget.step === 'number' && Number.isFinite(widget.step) && widget.step > 0
    ? widget.step
    : 1
}

function selectCommandAvailabilityReason(
  commandProjection: DashboardRuntimeProjection['commandAvailabilityByWidgetId'][string] | undefined,
): string {
  return commandProjection?.reason ?? 'missing-command-binding'
}

function useImageElementsById(images: DashboardSavedImage[]): Map<string, HTMLImageElement> {
  const [imageElementsById, setImageElementsById] = useState<Map<string, HTMLImageElement>>(new Map())

  useEffect(() => {
    if (typeof window === 'undefined') {
      return
    }

    let isMounted = true
    const loadedImages = new Map<string, HTMLImageElement>()

    for (const image of images) {
      if (typeof image.base64 !== 'string' || image.base64.trim().length === 0) {
        continue
      }

      const imageElement = new window.Image()
      imageElement.onload = () => {
        if (!isMounted) {
          return
        }

        loadedImages.set(image.imageId, imageElement)
        setImageElementsById(new Map(loadedImages))
      }
      imageElement.src = image.base64
    }

    setImageElementsById(new Map(loadedImages))

    return () => {
      isMounted = false
    }
  }, [images])

  return imageElementsById
}

export function DashboardVisualSurface({
  runtimeLayout,
  runtimeProjection,
  alarmVisualState = EMPTY_DASHBOARD_ALARM_VISUAL_STATE,
  commandLifecycleByWidgetId = {},
  onCommandCommit,
  viewport,
  viewportSize,
  onPanViewport,
  onZoomAtCursor,
}: DashboardVisualSurfaceProps) {
  const imageElementsById = useImageElementsById(runtimeLayout.runtimeRenderableImages)
  const renderIssueSummary = formatRenderIssueSummary(runtimeLayout)
  const shouldPulseAlarmVisuals = hasPulsingAlarmVisualState(alarmVisualState)
  const [alarmPulsePhase, setAlarmPulsePhase] = useState(false)

  useEffect(() => {
    if (!shouldPulseAlarmVisuals || typeof window === 'undefined') {
      setAlarmPulsePhase(false)
      return undefined
    }

    const intervalId = window.setInterval(() => {
      setAlarmPulsePhase((current) => !current)
    }, DASHBOARD_ALARM_VISUAL_PULSE_INTERVAL_MS)

    return () => {
      window.clearInterval(intervalId)
    }
  }, [shouldPulseAlarmVisuals])

  const gridBounds = useMemo(
    () => {
      const workspacePadding = resolveWorkspacePadding(viewport, viewportSize)

      return {
        minX: runtimeLayout.diagramBounds.minX - workspacePadding,
        minY: runtimeLayout.diagramBounds.minY - workspacePadding,
        maxX: runtimeLayout.diagramBounds.maxX + workspacePadding,
        maxY: runtimeLayout.diagramBounds.maxY + workspacePadding,
        width: runtimeLayout.diagramBounds.width + workspacePadding * 2,
        height: runtimeLayout.diagramBounds.height + workspacePadding * 2,
      }
    },
    [runtimeLayout.diagramBounds, viewport, viewportSize],
  )
  const verticalGridLines = useMemo(
    () => createGridLinePositions(gridBounds.minX, gridBounds.maxX),
    [gridBounds.maxX, gridBounds.minX],
  )
  const horizontalGridLines = useMemo(
    () => createGridLinePositions(gridBounds.minY, gridBounds.maxY),
    [gridBounds.maxY, gridBounds.minY],
  )
  const widgetProjectionById = useMemo(
    () => new Map((runtimeProjection?.widgets ?? []).map((widget) => [widget.widgetId, widget])),
    [runtimeProjection],
  )
  const commandSliderAnchors = useMemo(
    () =>
      runtimeLayout.runtimeRenderableWidgets
        .map((widget) => {
          if (widget.type !== 'slider') {
            return null
          }

          const commandProjection = runtimeProjection?.commandAvailabilityByWidgetId[widget.id]
          const widgetProjection = widgetProjectionById.get(widget.id)
          const actualValue = widgetProjection?.value
          const bounds = resolveCommandNumericBounds(widget, commandProjection)
          const currentValue = clamp(
            typeof actualValue === 'number' && Number.isFinite(actualValue) ? actualValue : bounds.min,
            bounds.min,
            bounds.max,
          )
          const left = viewport.offsetX + toFiniteNumber(widget.x, 0) * viewport.scale
          const top = viewport.offsetY + toFiniteNumber(widget.y, 0) * viewport.scale
          const width = Math.max(1, resolveWidgetWidth(widget) * viewport.scale)
          const height = Math.max(1, resolveWidgetHeight(widget) * viewport.scale)
          const lifecycle = commandLifecycleByWidgetId[widget.id]
          const isPending = lifecycle?.status === 'pending'
          const canCommit =
            Boolean(commandProjection?.isExecutable) &&
            commandProjection?.commandType === 'set_number' &&
            Boolean(commandProjection.commandBinding)

          return {
            widgetId: widget.id,
            deviceId: commandProjection?.commandBinding?.deviceId ?? null,
            commandType: commandProjection?.commandType ?? null,
            availabilityReason: selectCommandAvailabilityReason(commandProjection),
            min: bounds.min,
            max: bounds.max,
            value: currentValue,
            left,
            top,
            width,
            height,
            disabled: isPending || !canCommit,
            canCommit,
          }
        })
        .filter((anchor): anchor is NonNullable<typeof anchor> => anchor !== null),
    [commandLifecycleByWidgetId, runtimeLayout.runtimeRenderableWidgets, runtimeProjection, viewport, widgetProjectionById],
  )
  const commandNumberInputAnchors = useMemo(
    () =>
      runtimeLayout.runtimeRenderableWidgets
        .map((widget) => {
          if (widget.type !== 'number-input') {
            return null
          }

          const commandProjection = runtimeProjection?.commandAvailabilityByWidgetId[widget.id]
          const widgetProjection = widgetProjectionById.get(widget.id)
          const actualValue = widgetProjection?.value
          const bounds = resolveCommandNumericBounds(widget, commandProjection)
          const step = resolveNumberInputStep(widget)
          const currentValue = clamp(
            typeof actualValue === 'number' && Number.isFinite(actualValue) ? actualValue : bounds.min,
            bounds.min,
            bounds.max,
          )
          const left = viewport.offsetX + toFiniteNumber(widget.x, 0) * viewport.scale
          const top = viewport.offsetY + toFiniteNumber(widget.y, 0) * viewport.scale
          const width = Math.max(1, resolveWidgetWidth(widget) * viewport.scale)
          const height = Math.max(1, resolveWidgetHeight(widget) * viewport.scale)
          const lifecycle = commandLifecycleByWidgetId[widget.id]
          const isPending = lifecycle?.status === 'pending'
          const canCommit =
            Boolean(commandProjection?.isExecutable) &&
            commandProjection?.commandType === 'set_number' &&
            Boolean(commandProjection.commandBinding)

          return {
            widgetId: widget.id,
            deviceId: commandProjection?.commandBinding?.deviceId ?? null,
            commandType: commandProjection?.commandType ?? null,
            availabilityReason: selectCommandAvailabilityReason(commandProjection),
            min: bounds.min,
            max: bounds.max,
            step,
            value: currentValue,
            left,
            top,
            width,
            height,
            disabled: isPending || !canCommit,
            canCommit,
          }
        })
        .filter((anchor): anchor is NonNullable<typeof anchor> => anchor !== null),
    [commandLifecycleByWidgetId, runtimeLayout.runtimeRenderableWidgets, runtimeProjection, viewport, widgetProjectionById],
  )
  const commandToggleAnchors = useMemo(
    () =>
      runtimeLayout.runtimeRenderableWidgets
        .map((widget) => {
          if (widget.type !== 'toggle') {
            return null
          }

          const commandProjection = runtimeProjection?.commandAvailabilityByWidgetId[widget.id]
          const widgetProjection = widgetProjectionById.get(widget.id)
          const actualValue = widgetProjection?.value
          const lifecycle = commandLifecycleByWidgetId[widget.id]
          const isPending = lifecycle?.status === 'pending'
          const left = viewport.offsetX + toFiniteNumber(widget.x, 0) * viewport.scale
          const top = viewport.offsetY + toFiniteNumber(widget.y, 0) * viewport.scale
          const width = Math.max(1, resolveWidgetWidth(widget) * viewport.scale)
          const height = Math.max(1, resolveWidgetHeight(widget) * viewport.scale)
          const canCommit =
            Boolean(commandProjection?.isExecutable) &&
            commandProjection?.commandType === 'set_bool' &&
            Boolean(commandProjection.commandBinding) &&
            typeof actualValue === 'boolean'

          return {
            widgetId: widget.id,
            deviceId: commandProjection?.commandBinding?.deviceId ?? null,
            commandType: commandProjection?.commandType ?? null,
            availabilityReason: selectCommandAvailabilityReason(commandProjection),
            value: typeof actualValue === 'boolean' ? !actualValue : null,
            pressed: actualValue === true,
            left,
            top,
            width,
            height,
            disabled: isPending || !canCommit,
            canCommit,
          }
        })
        .filter((anchor): anchor is NonNullable<typeof anchor> => anchor !== null),
    [commandLifecycleByWidgetId, runtimeLayout.runtimeRenderableWidgets, runtimeProjection, viewport, widgetProjectionById],
  )
  const commandButtonAnchors = useMemo(
    () =>
      runtimeLayout.runtimeRenderableWidgets
        .map((widget) => {
          if (widget.type !== 'button') {
            return null
          }

          const commandProjection = runtimeProjection?.commandAvailabilityByWidgetId[widget.id]
          const lifecycle = commandLifecycleByWidgetId[widget.id]
          const isPending = lifecycle?.status === 'pending'
          const left = viewport.offsetX + toFiniteNumber(widget.x, 0) * viewport.scale
          const top = viewport.offsetY + toFiniteNumber(widget.y, 0) * viewport.scale
          const width = Math.max(1, resolveWidgetWidth(widget) * viewport.scale)
          const height = Math.max(1, resolveWidgetHeight(widget) * viewport.scale)
          const presetValue = commandProjection?.validatedSavedPresetValue
          const hasProjectionPresetValue =
            (commandProjection?.commandType === 'set_bool' && typeof presetValue === 'boolean') ||
            (
              commandProjection?.commandType === 'set_number' &&
              typeof presetValue === 'number' &&
              Number.isFinite(presetValue)
            )
          const canCommit =
            Boolean(commandProjection?.isExecutable) &&
            Boolean(commandProjection?.commandBinding) &&
            commandProjection?.buttonPayloadAuthority === 'saved-button-command-value' &&
            hasProjectionPresetValue

          return {
            widgetId: widget.id,
            deviceId: commandProjection?.commandBinding?.deviceId ?? null,
            commandType: commandProjection?.commandType ?? null,
            availabilityReason: selectCommandAvailabilityReason(commandProjection),
            left,
            top,
            width,
            height,
            disabled: isPending || !canCommit,
            canCommit,
          }
        })
        .filter((anchor): anchor is NonNullable<typeof anchor> => anchor !== null),
    [commandLifecycleByWidgetId, runtimeLayout.runtimeRenderableWidgets, runtimeProjection, viewport],
  )
  const commandStateAnchors = useMemo(
    () =>
      runtimeLayout.runtimeRenderableWidgets
        .map((widget) => {
          const lifecycle = commandLifecycleByWidgetId[widget.id]
          if (!lifecycle) {
            return null
          }

          const left = viewport.offsetX + toFiniteNumber(widget.x, 0) * viewport.scale
          const top = viewport.offsetY + toFiniteNumber(widget.y, 0) * viewport.scale
          const width = Math.max(1, resolveWidgetWidth(widget) * viewport.scale)
          const badgeTop = clamp(
            top - COMMAND_STATE_BADGE_HEIGHT,
            COMMAND_STATE_BADGE_MARGIN,
            Math.max(COMMAND_STATE_BADGE_MARGIN, viewportSize.height - COMMAND_STATE_BADGE_HEIGHT),
          )

          return {
            widgetId: widget.id,
            status: lifecycle.status,
            left,
            top: badgeTop,
            width,
          }
        })
        .filter((anchor): anchor is NonNullable<typeof anchor> => anchor !== null),
    [commandLifecycleByWidgetId, runtimeLayout.runtimeRenderableWidgets, viewport, viewportSize.height],
  )

  const [draftSliderValuesByWidgetId, setDraftSliderValuesByWidgetId] = useState<Record<string, number>>({})
  const [draftNumberInputValuesByWidgetId, setDraftNumberInputValuesByWidgetId] = useState<
    Record<string, string>
  >({})

  useEffect(() => {
    setDraftNumberInputValuesByWidgetId((previous) => {
      let changed = false
      const next = { ...previous }
      const activeWidgetIds = new Set(
        commandNumberInputAnchors
          .filter((anchor) => anchor.canCommit && !anchor.disabled)
          .map((anchor) => anchor.widgetId),
      )

      for (const widgetId of Object.keys(next)) {
        if (!activeWidgetIds.has(widgetId)) {
          delete next[widgetId]
          changed = true
        }
      }

      return changed ? next : previous
    })
  }, [commandNumberInputAnchors])

  useEffect(() => {
    setDraftSliderValuesByWidgetId((previous) => {
      let changed = false
      const next = { ...previous }
      const activeWidgetIds = new Set(
        commandSliderAnchors
          .filter((anchor) => anchor.canCommit && !anchor.disabled)
          .map((anchor) => anchor.widgetId),
      )

      for (const widgetId of Object.keys(next)) {
        if (!activeWidgetIds.has(widgetId)) {
          delete next[widgetId]
          changed = true
        }
      }

      for (const anchor of commandSliderAnchors) {
        if (!Object.prototype.hasOwnProperty.call(next, anchor.widgetId)) {
          continue
        }

        if (!anchor.canCommit || anchor.disabled) {
          delete next[anchor.widgetId]
          changed = true
          continue
        }

        if (next[anchor.widgetId] < anchor.min || next[anchor.widgetId] > anchor.max) {
          next[anchor.widgetId] = anchor.value
          changed = true
        }
      }

      return changed ? next : previous
    })
  }, [commandSliderAnchors])

  const clearDraftSliderValue = (widgetId: string) => {
    setDraftSliderValuesByWidgetId((previous) => {
      if (!Object.prototype.hasOwnProperty.call(previous, widgetId)) {
        return previous
      }

      const next = { ...previous }
      delete next[widgetId]
      return next
    })
  }

  const commitSliderValue = (
    anchor: (typeof commandSliderAnchors)[number],
    committedValue?: number,
  ) => {
    if (
      anchor.disabled ||
      !anchor.canCommit ||
      !anchor.deviceId ||
      anchor.commandType !== 'set_number' ||
      !onCommandCommit
    ) {
      return
    }

    const hasDraftValue = Object.prototype.hasOwnProperty.call(
      draftSliderValuesByWidgetId,
      anchor.widgetId,
    )
    const eventValue =
      typeof committedValue === 'number' && Number.isFinite(committedValue) ? committedValue : null
    if (!hasDraftValue && (eventValue === null || eventValue === anchor.value)) {
      return
    }

    const draftValue = eventValue ?? draftSliderValuesByWidgetId[anchor.widgetId] ?? anchor.value
    onCommandCommit({
      widgetId: anchor.widgetId,
      deviceId: anchor.deviceId,
      commandType: anchor.commandType,
      value: clamp(draftValue, anchor.min, anchor.max),
    })
    clearDraftSliderValue(anchor.widgetId)
  }

  const clearDraftNumberInputValue = (widgetId: string) => {
    setDraftNumberInputValuesByWidgetId((previous) => {
      if (!Object.prototype.hasOwnProperty.call(previous, widgetId)) {
        return previous
      }

      const next = { ...previous }
      delete next[widgetId]
      return next
    })
  }

  const commitNumberInputValue = (
    anchor: (typeof commandNumberInputAnchors)[number],
    committedRawValue?: string,
  ) => {
    if (
      anchor.disabled ||
      !anchor.canCommit ||
      !anchor.deviceId ||
      anchor.commandType !== 'set_number' ||
      !onCommandCommit
    ) {
      return
    }

    const hasDraftValue = Object.prototype.hasOwnProperty.call(
      draftNumberInputValuesByWidgetId,
      anchor.widgetId,
    )
    const rawValue =
      committedRawValue ??
      (hasDraftValue ? draftNumberInputValuesByWidgetId[anchor.widgetId] : String(anchor.value))
    const trimmed = rawValue.trim()
    if (trimmed.length === 0) {
      clearDraftNumberInputValue(anchor.widgetId)
      return
    }

    const parsedValue = Number(trimmed)
    if (!Number.isFinite(parsedValue)) {
      clearDraftNumberInputValue(anchor.widgetId)
      return
    }

    onCommandCommit({
      widgetId: anchor.widgetId,
      deviceId: anchor.deviceId,
      commandType: anchor.commandType,
      value: clamp(parsedValue, anchor.min, anchor.max),
    })
    clearDraftNumberInputValue(anchor.widgetId)
  }

  return (
    <div
      data-testid="dashboard-visual-surface"
      className="absolute inset-0 overflow-hidden rounded-md border border-[#cbd5e1] bg-[#eaf4ff]"
    >
      <Stage
        data-testid="dashboard-visual-stage"
        width={viewportSize.width}
        height={viewportSize.height}
        className="block"
        onWheel={(e: KonvaWheelEvent) => {
          if (!onZoomAtCursor) return
          e.evt.preventDefault()
          const stage = e.target.getStage()
          const pointer = stage?.getPointerPosition()
          if (!pointer) return
          const factor = e.evt.deltaY > 0 ? 0.9 : 1.1
          onZoomAtCursor({ x: pointer.x, y: pointer.y }, factor)
        }}
      >
        <Layer data-testid="dashboard-visual-grid-layer">
          <Rect
            x={0}
            y={0}
            width={viewportSize.width}
            height={viewportSize.height}
            fill={WORKSPACE_BACKGROUND}
            listening={false}
          />
          <Group
            data-testid="dashboard-visual-workspace"
            x={viewport.offsetX}
            y={viewport.offsetY}
            scaleX={viewport.scale}
            scaleY={viewport.scale}
            draggable
            dragBoundFunc={(position) =>
              resolveBoundedViewportOffset(position, gridBounds, viewport, viewportSize)
            }
            onDragEnd={(event: KonvaDragEvent) =>
              onPanViewport({
                deltaX: event.target.x() - viewport.offsetX,
                deltaY: event.target.y() - viewport.offsetY,
              })
            }
          >
            <Rect
              data-testid="dashboard-visual-drag-hit-area"
              x={gridBounds.minX}
              y={gridBounds.minY}
              width={gridBounds.maxX - gridBounds.minX}
              height={gridBounds.maxY - gridBounds.minY}
              fill="#ffffff"
              opacity={0.01}
              listening={true}
            />
            {verticalGridLines.map((x) => (
              <Line
                key={`grid-x-${x}`}
                points={[x, gridBounds.minY, x, gridBounds.maxY]}
                stroke={WORKSPACE_GRID_LINE}
                strokeWidth={1}
                listening={false}
              />
            ))}
            {horizontalGridLines.map((y) => (
              <Line
                key={`grid-y-${y}`}
                points={[gridBounds.minX, y, gridBounds.maxX, y]}
                stroke={WORKSPACE_GRID_LINE}
                strokeWidth={1}
                listening={false}
              />
            ))}

            {runtimeLayout.runtimeRenderableImages.map((image) => (
              <Group key={image.imageId}>
                <Rect
                  x={toFiniteNumber(image.x, 0)}
                  y={toFiniteNumber(image.y, 0)}
                  width={resolveImageWidth(image)}
                  height={resolveImageHeight(image)}
                  stroke="#000000"
                  strokeWidth={2}
                  listening={false}
                />
                <KonvaImage
                  data-testid={`dashboard-visual-image-${image.imageId}`}
                  image={imageElementsById.get(image.imageId)}
                  x={toFiniteNumber(image.x, 0)}
                  y={toFiniteNumber(image.y, 0)}
                  width={resolveImageWidth(image)}
                  height={resolveImageHeight(image)}
                  opacity={0.95}
                  listening={false}
                />
                {(() => {
                  const imageAlarmState = alarmVisualState.imageById[image.imageId]
                  if (!imageAlarmState || !shouldRenderImageAlarmBadge(imageAlarmState)) {
                    return null
                  }

                  const countText = formatAlarmBadgeCount(imageAlarmState.count)
                  const badgeWidth = resolveAlarmBadgeWidth(countText)
                  const colors = DASHBOARD_ALARM_VISUAL_COLORS[imageAlarmState.severity]
                  const opacity = resolveAlarmVisualOpacity(imageAlarmState.lifecycleMode, alarmPulsePhase)
                  const badgeX =
                    toFiniteNumber(image.x, 0) +
                    resolveImageWidth(image) +
                    DASHBOARD_ALARM_VISUAL_IMAGE_BADGE_OFFSET
                  const badgeY = toFiniteNumber(image.y, 0) - DASHBOARD_ALARM_VISUAL_BADGE_RADIUS

                  return (
                    <Group
                      data-testid={DASHBOARD_ALARM_VISUAL_TEST_IDS.imageBadge(image.imageId)}
                      x={badgeX}
                      y={badgeY}
                      opacity={opacity}
                      listening={false}
                    >
                      <Rect
                        x={0}
                        y={0}
                        width={badgeWidth}
                        height={DASHBOARD_ALARM_VISUAL_BADGE_RADIUS * 2}
                        cornerRadius={DASHBOARD_ALARM_VISUAL_BADGE_RADIUS}
                        fill={colors.badge}
                        stroke={colors.outline}
                        strokeWidth={1}
                        listening={false}
                      />
                      <Text
                        data-testid={DASHBOARD_ALARM_VISUAL_TEST_IDS.imageBadgeCount(image.imageId)}
                        x={0}
                        y={3}
                        width={badgeWidth}
                        text={countText}
                        align="center"
                        fontSize={12}
                        fill={colors.text}
                        listening={false}
                      />
                    </Group>
                  )
                })()}
              </Group>
            ))}

            {runtimeLayout.connectionRenderSegments.map((segment, index) => (
              <Line
                key={`${segment.connectionId}-${index}`}
                data-testid={`dashboard-visual-connection-${segment.connectionId}-${index}`}
                data-source={segment.source}
                points={[segment.from.x, segment.from.y, segment.to.x, segment.to.y]}
                stroke="#1e293b"
                strokeWidth={4}
                lineCap="round"
                lineJoin="round"
                listening={false}
              />
            ))}

            {runtimeLayout.runtimeRenderableConnectionPoints.map((point) => {
              const image = runtimeLayout.runtimeRenderableImageById.get(point.imageId)
              if (!image) {
                return null
              }

              const position = resolveConnectionPointPosition(point, image)
              if (!position) {
                return null
              }

              return (
                <Circle
                  key={point.id}
                  data-testid={`dashboard-visual-point-${point.id}`}
                  x={position.x}
                  y={position.y}
                  radius={CONNECTION_POINT_RADIUS}
                  fill="#000000"
                  stroke="#ffffff"
                  strokeWidth={1}
                  listening={false}
                />
              )
            })}

            {runtimeLayout.runtimeRenderableWidgets.map((widget) => {
              const width = resolveWidgetWidth(widget)
              const height = resolveWidgetHeight(widget)
              const x = toFiniteNumber(widget.x, 0)
              const y = toFiniteNumber(widget.y, 0)
              const fill = typeof widget.backgroundColor === 'string' ? widget.backgroundColor : '#0f172a'
              const stroke = typeof widget.borderColor === 'string' ? widget.borderColor : '#475569'
              const textFill = typeof widget.color === 'string' ? widget.color : '#f8fafc'
              const fontSize = Math.max(10, toFiniteNumber(widget.fontSize, 13))
              const widgetProjection = widgetProjectionById.get(widget.id)
              const actualValue = widgetProjection?.value ?? null
              const actualText = widgetProjection ? widgetProjection.visualValue : 'Ожидание'
              const isLabelWidget = widget.type === 'label'
              const isVisualValueWidget = widget.type === 'number-display' || widget.type === 'text-display'
              const isToggleWidget = widget.type === 'toggle'
              const isSliderWidget = widget.type === 'slider'
              const isButtonWidget = widget.type === 'button'
              const isNumberInputWidget = widget.type === 'number-input'
              const isRuntimeValueWidget =
                isVisualValueWidget || isToggleWidget || isSliderWidget || isNumberInputWidget
              const widgetText = isVisualValueWidget && widgetProjection ? widgetProjection.visualValue : widget.id
              const isLedWidget = widget.type === 'led'
              const isUnsupportedVisualWidget = !isLedWidget && !isRuntimeValueWidget && !isButtonWidget
              const widgetCaption = selectWidgetCaption(widget)
              const readOnlyTextY = y + Math.max(20, height / 2)
              const isToggleOn = actualValue === true
              const ledOn = actualValue === true
              const sliderBounds = resolveNumericWidgetBounds(widget)
              const sliderValue = typeof actualValue === 'number' ? actualValue : null
              const sliderRatio =
                sliderValue === null
                  ? 0
                  : clamp((sliderValue - sliderBounds.min) / (sliderBounds.max - sliderBounds.min), 0, 1)
              const sliderTrackWidth = Math.max(0, width - 24)
              const sliderTrackX = x + 12
              const sliderTrackY = y + Math.max(18, height / 2)
              const widgetAlarmState = alarmVisualState.widgetById[widget.id]
              const widgetAlarmColors = widgetAlarmState
                ? DASHBOARD_ALARM_VISUAL_COLORS[widgetAlarmState.severity]
                : null
              const widgetAlarmLifecycleStyle = widgetAlarmState
                ? DASHBOARD_ALARM_VISUAL_LIFECYCLE_STYLES[widgetAlarmState.lifecycleMode]
                : null
              const widgetAlarmOpacity = widgetAlarmState
                ? resolveAlarmVisualOpacity(widgetAlarmState.lifecycleMode, alarmPulsePhase)
                : 1
              const widgetAlarmCountText = widgetAlarmState
                ? formatAlarmBadgeCount(widgetAlarmState.count)
                : null
              const widgetAlarmBadgeWidth = widgetAlarmCountText
                ? resolveAlarmBadgeWidth(widgetAlarmCountText)
                : DASHBOARD_ALARM_VISUAL_BADGE_MIN_WIDTH

              return (
                <Group key={widget.id} data-testid={`dashboard-visual-widget-${widget.id}`} listening={false}>
                  {isLabelWidget ? (
                    <Text
                      data-testid={`dashboard-visual-widget-value-${widget.id}`}
                      x={x}
                      y={y + Math.max(0, (height - fontSize) / 2)}
                      width={width}
                      height={height}
                      text={widgetCaption}
                      fontSize={fontSize}
                      fill={typeof widget.color === 'string' ? widget.color : '#0f172a'}
                      listening={false}
                    />
                  ) : isLedWidget ? (
                    <>
                      <Circle
                        data-testid={`dashboard-visual-led-indicator-${widget.id}`}
                        x={x + width / 2}
                        y={y + height / 2}
                        radius={resolveLedRadius(widget, width, height)}
                        fill={
                          ledOn
                            ? (typeof widget.colorOn === 'string' ? widget.colorOn : '#22c55e')
                            : (typeof widget.colorOff === 'string' ? widget.colorOff : '#64748b')
                        }
                        stroke={typeof widget.colorOn === 'string' ? widget.colorOn : '#cbd5e1'}
                        strokeWidth={2}
                        listening={false}
                      />
                      <Text
                        data-testid={`dashboard-visual-widget-value-${widget.id}`}
                        x={x - width / 2}
                        y={y + height + 6}
                        width={width * 2}
                        align="center"
                        text={actualText}
                        fontSize={12}
                        fill="#475569"
                        listening={false}
                      />
                    </>
                  ) : isToggleWidget ? (
                    <>
                      <Rect
                        data-testid={`dashboard-visual-widget-shell-${widget.id}`}
                        x={x}
                        y={y}
                        width={width}
                        height={height}
                        cornerRadius={4}
                        fill="#0f172a"
                        stroke={isToggleOn ? '#22c55e' : '#64748b'}
                        strokeWidth={2}
                        listening={false}
                      />
                      <Rect
                        data-testid={`dashboard-visual-toggle-track-${widget.id}`}
                        x={x + 8}
                        y={y + Math.max(6, (height - 20) / 2)}
                        width={46}
                        height={20}
                        cornerRadius={10}
                        fill={isToggleOn ? '#16a34a' : '#475569'}
                        listening={false}
                      />
                      <Circle
                        data-testid={`dashboard-visual-toggle-knob-${widget.id}`}
                        x={x + (isToggleOn ? 44 : 18)}
                        y={y + Math.max(16, height / 2)}
                        radius={8}
                        fill="#f8fafc"
                        listening={false}
                      />
                      <Text
                        data-testid={`dashboard-visual-widget-value-${widget.id}`}
                        x={x + 62}
                        y={y + Math.max(6, (height - fontSize) / 2)}
                        width={Math.max(0, width - 70)}
                        height={Math.max(0, height - 8)}
                        text={actualText}
                        fontSize={Math.min(fontSize, 14)}
                        fill="#e2e8f0"
                        listening={false}
                      />
                    </>
                  ) : isSliderWidget ? (
                    <>
                      <Rect
                        data-testid={`dashboard-visual-widget-shell-${widget.id}`}
                        x={x}
                        y={y}
                        width={width}
                        height={height}
                        cornerRadius={4}
                        fill="#0f172a"
                        stroke="#38bdf8"
                        strokeWidth={2}
                        listening={false}
                      />
                      <Rect
                        data-testid={`dashboard-visual-slider-track-${widget.id}`}
                        x={sliderTrackX}
                        y={sliderTrackY}
                        width={sliderTrackWidth}
                        height={6}
                        cornerRadius={3}
                        fill="#334155"
                        listening={false}
                      />
                      <Rect
                        data-testid={`dashboard-visual-slider-fill-${widget.id}`}
                        x={sliderTrackX}
                        y={sliderTrackY}
                        width={sliderTrackWidth * sliderRatio}
                        height={6}
                        cornerRadius={3}
                        fill="#38bdf8"
                        listening={false}
                      />
                      <Circle
                        data-testid={`dashboard-visual-slider-knob-${widget.id}`}
                        x={sliderTrackX + sliderTrackWidth * sliderRatio}
                        y={sliderTrackY + 3}
                        radius={8}
                        fill="#f8fafc"
                        stroke="#0ea5e9"
                        strokeWidth={2}
                        listening={false}
                      />
                      <Text
                        data-testid={`dashboard-visual-widget-value-${widget.id}`}
                        x={x + 8}
                        y={y + 4}
                        width={Math.max(0, width - 16)}
                        text={actualText}
                        fontSize={Math.min(fontSize, 13)}
                        fill="#e2e8f0"
                        listening={false}
                      />
                    </>
                  ) : isButtonWidget ? (
                    <>
                      <Rect
                        data-testid={`dashboard-visual-widget-shell-${widget.id}`}
                        x={x}
                        y={y}
                        width={width}
                        height={height}
                        cornerRadius={6}
                        fill={fill}
                        stroke={stroke}
                        strokeWidth={2}
                        listening={false}
                      />
                      <Text
                        data-testid={`dashboard-visual-widget-value-${widget.id}`}
                        x={x + 8}
                        y={y}
                        width={Math.max(0, width - 16)}
                        height={height}
                        align="center"
                        verticalAlign="middle"
                        text={widgetCaption}
                        fontSize={Math.min(fontSize, 14)}
                        fill={textFill}
                        listening={false}
                      />
                    </>
                  ) : isNumberInputWidget ? (
                    <>
                      <Rect
                        data-testid={`dashboard-visual-widget-shell-${widget.id}`}
                        x={x}
                        y={y}
                        width={width}
                        height={height}
                        cornerRadius={4}
                        fill={fill}
                        stroke={typeof widget.borderColor === 'string' ? widget.borderColor : '#38bdf8'}
                        strokeWidth={2}
                        listening={false}
                      />
                      <Text
                        data-testid={`dashboard-visual-widget-value-${widget.id}`}
                        x={x + 8}
                        y={y + Math.max(6, (height - fontSize) / 2)}
                        width={Math.max(0, width - 16)}
                        height={Math.max(0, height - 8)}
                        text={actualText}
                        fontSize={fontSize}
                        fill={textFill}
                        listening={false}
                      />
                    </>
                  ) : (
                    <>
                      <Rect
                        data-testid={`dashboard-visual-widget-shell-${widget.id}`}
                        x={x}
                        y={y}
                        width={width}
                        height={height}
                        cornerRadius={4}
                        fill={isUnsupportedVisualWidget ? '#0f172a' : fill}
                        stroke={isUnsupportedVisualWidget ? '#94a3b8' : stroke}
                        strokeWidth={2}
                        dash={isUnsupportedVisualWidget ? [8, 6] : undefined}
                        opacity={isUnsupportedVisualWidget ? 0.9 : 1}
                        listening={false}
                      />
                      <Text
                        data-testid={`dashboard-visual-widget-value-${widget.id}`}
                        x={x + 8}
                        y={isUnsupportedVisualWidget ? y + 6 : y + Math.max(6, (height - fontSize) / 2)}
                        width={Math.max(0, width - 16)}
                        height={Math.max(0, height - 8)}
                        text={isUnsupportedVisualWidget ? widgetCaption : widgetText}
                        fontSize={isUnsupportedVisualWidget ? Math.min(fontSize, 14) : fontSize}
                        fill={isUnsupportedVisualWidget ? '#e2e8f0' : textFill}
                        listening={false}
                      />
                      {isUnsupportedVisualWidget && (
                        <Text
                          data-testid={`dashboard-visual-widget-readonly-${widget.id}`}
                          x={x + 8}
                          y={readOnlyTextY}
                          width={Math.max(0, width - 16)}
                          text="Только чтение"
                          fontSize={12}
                          fill="#94a3b8"
                          listening={false}
                        />
                      )}
                    </>
                  )}
                  {widgetAlarmState && widgetAlarmState.count > 0 && widgetAlarmColors && widgetAlarmLifecycleStyle && (
                    <>
                      <Rect
                        data-testid={DASHBOARD_ALARM_VISUAL_TEST_IDS.widgetOutline(widget.id)}
                        x={x - DASHBOARD_ALARM_VISUAL_OUTLINE_PADDING}
                        y={y - DASHBOARD_ALARM_VISUAL_OUTLINE_PADDING}
                        width={width + DASHBOARD_ALARM_VISUAL_OUTLINE_PADDING * 2}
                        height={height + DASHBOARD_ALARM_VISUAL_OUTLINE_PADDING * 2}
                        cornerRadius={6}
                        stroke={widgetAlarmColors.outline}
                        strokeWidth={DASHBOARD_ALARM_VISUAL_OUTLINE_STROKE_WIDTH}
                        dash={widgetAlarmLifecycleStyle.dash ? [...widgetAlarmLifecycleStyle.dash] : undefined}
                        opacity={widgetAlarmOpacity}
                        listening={false}
                      />
                      <Group
                        data-testid={DASHBOARD_ALARM_VISUAL_TEST_IDS.widgetBadge(widget.id)}
                        x={x + width - DASHBOARD_ALARM_VISUAL_BADGE_RADIUS}
                        y={y - DASHBOARD_ALARM_VISUAL_BADGE_RADIUS}
                        opacity={widgetAlarmOpacity}
                        listening={false}
                      >
                        <Rect
                          x={-widgetAlarmBadgeWidth / 2}
                          y={0}
                          width={widgetAlarmBadgeWidth}
                          height={DASHBOARD_ALARM_VISUAL_BADGE_RADIUS * 2}
                          cornerRadius={DASHBOARD_ALARM_VISUAL_BADGE_RADIUS}
                          fill={widgetAlarmColors.badge}
                          stroke={widgetAlarmColors.outline}
                          strokeWidth={1}
                          listening={false}
                        />
                        <Text
                          data-testid={DASHBOARD_ALARM_VISUAL_TEST_IDS.widgetBadgeCount(widget.id)}
                          x={-widgetAlarmBadgeWidth / 2}
                          y={3}
                          width={widgetAlarmBadgeWidth}
                          text={widgetAlarmCountText ?? '0'}
                          align="center"
                          fontSize={12}
                          fill={widgetAlarmColors.text}
                          listening={false}
                        />
                      </Group>
                    </>
                  )}
                </Group>
              )
            })}
          </Group>
        </Layer>
      </Stage>

      {renderIssueSummary && (
        <p className="pointer-events-none absolute bottom-3 left-3 rounded border border-[#cbd5e1] bg-white/90 px-3 py-2 text-xs text-[#475569] shadow-sm">
          {renderIssueSummary}
        </p>
      )}

      <div className="pointer-events-none absolute inset-0">
        {commandToggleAnchors.map((anchor) => (
          <button
            key={anchor.widgetId}
            type="button"
            aria-label={`Команда-переключатель ${anchor.widgetId}`}
            aria-pressed={anchor.pressed}
            data-testid={`dashboard-command-toggle-${anchor.widgetId}`}
            data-command-availability={anchor.availabilityReason}
            data-command-executable={anchor.canCommit ? 'true' : 'false'}
            disabled={anchor.disabled}
            onClick={() => {
              if (
                anchor.disabled ||
                !anchor.canCommit ||
                !anchor.deviceId ||
                anchor.commandType !== 'set_bool' ||
                anchor.value === null ||
                !onCommandCommit
              ) {
                return
              }

              onCommandCommit({
                widgetId: anchor.widgetId,
                deviceId: anchor.deviceId,
                commandType: anchor.commandType,
                value: anchor.value,
              })
            }}
            className="pointer-events-auto absolute cursor-pointer opacity-0 disabled:cursor-not-allowed"
            style={{
              left: `${anchor.left}px`,
              top: `${anchor.top}px`,
              width: `${anchor.width}px`,
              height: `${anchor.height}px`,
            }}
          />
        ))}
        {commandButtonAnchors.map((anchor) => (
          <button
            key={anchor.widgetId}
            type="button"
            aria-label={`Command button ${anchor.widgetId}`}
            data-testid={`dashboard-command-button-${anchor.widgetId}`}
            data-command-availability={anchor.availabilityReason}
            data-command-executable={anchor.canCommit ? 'true' : 'false'}
            disabled={anchor.disabled}
            onClick={() => {
              if (
                anchor.disabled ||
                !anchor.canCommit ||
                !anchor.deviceId ||
                !anchor.commandType ||
                !onCommandCommit
              ) {
                return
              }

              onCommandCommit({
                widgetId: anchor.widgetId,
                deviceId: anchor.deviceId,
                commandType: anchor.commandType,
              })
            }}
            className="pointer-events-auto absolute cursor-pointer opacity-0 disabled:cursor-not-allowed"
            style={{
              left: `${anchor.left}px`,
              top: `${anchor.top}px`,
              width: `${anchor.width}px`,
              height: `${anchor.height}px`,
            }}
          />
        ))}
        {commandSliderAnchors.map((anchor) => {
          const value =
            anchor.canCommit && !anchor.disabled
              ? draftSliderValuesByWidgetId[anchor.widgetId] ?? anchor.value
              : anchor.value

          return (
            <input
              key={anchor.widgetId}
              type="range"
              aria-label={`Команда-слайдер ${anchor.widgetId}`}
              data-testid={`dashboard-command-slider-${anchor.widgetId}`}
              data-command-availability={anchor.availabilityReason}
              data-command-executable={anchor.canCommit ? 'true' : 'false'}
              min={anchor.min}
              max={anchor.max}
              step="1"
              value={value}
              disabled={anchor.disabled}
              onChange={(event) => {
                if (anchor.disabled || !anchor.canCommit) {
                  return
                }

                const nextValue = Number(event.currentTarget.value)
                if (!Number.isFinite(nextValue)) {
                  return
                }

                setDraftSliderValuesByWidgetId((previous) => ({
                  ...previous,
                  [anchor.widgetId]: nextValue,
                }))
              }}
              onPointerUp={(event) => commitSliderValue(anchor, Number(event.currentTarget.value))}
              onKeyUp={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  commitSliderValue(anchor, Number(event.currentTarget.value))
                }
              }}
              className="pointer-events-auto absolute cursor-pointer opacity-0 disabled:cursor-not-allowed"
              style={{
                left: `${anchor.left}px`,
                top: `${anchor.top}px`,
                width: `${anchor.width}px`,
                height: `${anchor.height}px`,
              }}
            />
          )
        })}
        {commandNumberInputAnchors.map((anchor) => {
          const hasDraft = Object.prototype.hasOwnProperty.call(
            draftNumberInputValuesByWidgetId,
            anchor.widgetId,
          )
          const value =
            anchor.canCommit && !anchor.disabled && hasDraft
              ? draftNumberInputValuesByWidgetId[anchor.widgetId]
              : String(anchor.value)

          return (
            <form
              key={anchor.widgetId}
              noValidate
              onSubmit={(event) => {
                event.preventDefault()
                commitNumberInputValue(anchor)
              }}
              className="pointer-events-auto absolute flex items-center gap-1"
              style={{
                left: `${anchor.left}px`,
                top: `${anchor.top}px`,
                width: `${anchor.width}px`,
                height: `${anchor.height}px`,
              }}
            >
              <input
                type="number"
                aria-label={`Команда-ввод ${anchor.widgetId}`}
                data-testid={`dashboard-command-number-input-${anchor.widgetId}`}
                data-command-availability={anchor.availabilityReason}
                data-command-executable={anchor.canCommit ? 'true' : 'false'}
                min={anchor.min}
                max={anchor.max}
                step={anchor.step}
                value={value}
                disabled={anchor.disabled}
                onChange={(event) => {
                  if (anchor.disabled || !anchor.canCommit) {
                    return
                  }

                  const nextValue = event.currentTarget.value
                  setDraftNumberInputValuesByWidgetId((previous) => ({
                    ...previous,
                    [anchor.widgetId]: nextValue,
                  }))
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    commitNumberInputValue(anchor, event.currentTarget.value)
                    return
                  }

                  if (event.key === 'Escape') {
                    clearDraftNumberInputValue(anchor.widgetId)
                  }
                }}
                className={`h-full min-w-0 flex-1 rounded px-2 text-xs outline-none transition-colors disabled:cursor-not-allowed ${
                  hasDraft
                    ? 'border border-[#38bdf8] bg-[#0f172a]/95 text-[#f8fafc]'
                    : 'bg-transparent text-transparent focus:border focus:border-[#38bdf8] focus:bg-[#0f172a]/95 focus:text-[#f8fafc]'
                }`}
              />
              {anchor.canCommit && (
                <button
                  type="submit"
                  aria-label={`Подтвердить ввод ${anchor.widgetId}`}
                  data-testid={`dashboard-command-number-submit-${anchor.widgetId}`}
                  disabled={anchor.disabled}
                  className={`h-full shrink-0 rounded border border-[#38bdf8]/70 bg-[#0284c7] px-2 text-xs font-medium text-white transition-opacity disabled:cursor-not-allowed disabled:opacity-50 ${
                    hasDraft ? 'opacity-100' : 'opacity-0 focus:opacity-100 hover:opacity-100'
                  }`}
                >
                  OK
                </button>
              )}
            </form>
          )
        })}
        {commandStateAnchors.map((anchor) => (
          <div
            key={anchor.widgetId}
            data-testid={`dashboard-command-state-${anchor.widgetId}`}
            className="absolute rounded border border-[#334155] bg-[#020617]/90 px-2 py-0.5 text-[10px] font-medium text-[#e2e8f0] shadow-sm"
            style={{
              left: `${anchor.left}px`,
              top: `${anchor.top}px`,
              width: `${anchor.width}px`,
            }}
          >
            {anchor.status}
          </div>
        ))}
      </div>
    </div>
  )
}
