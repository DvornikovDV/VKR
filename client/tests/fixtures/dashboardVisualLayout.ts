import type {
  DashboardBindingProfile,
  DashboardDiagramDocument,
  DashboardLayoutDocument,
} from '@/features/dashboard/model/types'
import type { DashboardRestFixtures, UserEdgeCatalogFixture } from '../mocks/handlers'

const savedPngDataUrl =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='

export const dashboardVisualLayout = {
  images: [
    {
      imageId: 'image-boiler',
      base64: savedPngDataUrl,
      x: 40,
      y: 32,
      width: 360,
      height: 220,
      scaleX: 1,
      scaleY: 1,
    },
    {
      imageId: 'image-pump',
      base64: savedPngDataUrl,
      x: 520,
      y: 96,
      width: 180,
      height: 120,
      scaleX: 1.25,
      scaleY: 0.9,
    },
  ],
  connectionPoints: [
    { id: 'pin-boiler-out', imageId: 'image-boiler', side: 'right', offset: 0.45 },
    { id: 'pin-boiler-top', imageId: 'image-boiler', side: 'top', offset: 0.28 },
    { id: 'pin-pump-in', imageId: 'image-pump', side: 'left', offset: 0.5 },
    { id: 'pin-pump-out', imageId: 'image-pump', side: 'right', offset: 0.5 },
  ],
  connections: [
    {
      id: 'connection-main-line',
      fromPinId: 'pin-boiler-out',
      toPinId: 'pin-pump-in',
      segments: [
        { start: { x: 400, y: 131 }, end: { x: 470, y: 131 }, direction: 'horizontal', index: 0 },
        { start: { x: 470, y: 131 }, end: { x: 520, y: 156 }, direction: 'diagonal', index: 1 },
      ],
      userModified: true,
    },
    {
      id: 'connection-damaged-reference',
      fromPinId: 'pin-boiler-top',
      toPinId: 'pin-missing',
      segments: [{ start: { x: 141, y: 32 }, end: { x: 180, y: 8 }, direction: 'vertical', index: 0 }],
      userModified: false,
    },
  ],
  widgets: [
    {
      id: 'widget-temperature',
      type: 'number-display',
      imageId: 'image-boiler',
      x: 96,
      y: 92,
      width: 112,
      height: 52,
      relativeX: 0.16,
      relativeY: 0.27,
      fontSize: 24,
      color: '#f8fafc',
      backgroundColor: '#0f172a',
      borderColor: '#38bdf8',
      displayValue: 0,
      unit: 'C',
    },
    {
      id: 'widget-status',
      type: 'text-display',
      imageId: 'image-boiler',
      x: 232,
      y: 176,
      width: 136,
      height: 44,
      relativeX: 0.53,
      relativeY: 0.65,
      fontSize: 16,
      color: '#e2e8f0',
      backgroundColor: '#1e293b',
      borderColor: '#475569',
      text: 'Pending',
    },
    {
      id: 'widget-alarm',
      type: 'led',
      imageId: 'image-pump',
      x: 610,
      y: 128,
      width: 36,
      height: 36,
      relativeX: 0.5,
      relativeY: 0.3,
      radius: 18,
      colorOn: '#22c55e',
      colorOff: '#64748b',
    },
    {
      id: 'widget-command-toggle',
      type: 'toggle',
      imageId: 'image-pump',
      x: 560,
      y: 184,
      width: 120,
      height: 40,
      relativeX: 0.22,
      relativeY: 0.73,
      label: 'Start Pump',
    },
    {
      id: 'widget-command-slider',
      type: 'slider',
      imageId: 'image-boiler',
      x: 100,
      y: 200,
      width: 150,
      height: 40,
      relativeX: 0.2,
      relativeY: 0.8,
      label: 'Flow Rate',
    },
    {
      id: 'widget-command-button-bool',
      type: 'button',
      imageId: 'image-pump',
      x: 540,
      y: 36,
      width: 160,
      height: 40,
      relativeX: 0.15,
      relativeY: 0.1,
      label: 'Silence Siren',
      commandValue: false,
    },
    {
      id: 'widget-command-button-number',
      type: 'button',
      imageId: 'image-boiler',
      x: 262,
      y: 202,
      width: 142,
      height: 40,
      relativeX: 0.62,
      relativeY: 0.8,
      label: 'Valve 50%',
      commandValue: 50,
    },
    {
      id: 'widget-damaged-image',
      type: 'number-display',
      imageId: 'image-missing',
      x: 760,
      y: 340,
      width: 100,
      height: 48,
      relativeX: 0.1,
      relativeY: 0.1,
      fontSize: 18,
      color: '#ffffff',
      backgroundColor: '#111827',
      borderColor: '#ef4444',
    },
  ],
} satisfies DashboardLayoutDocument

export const dashboardVisualDiagram = {
  _id: 'diagram-visual-1',
  name: 'Visual Boiler Runtime',
  layout: dashboardVisualLayout,
  __v: 8,
  createdAt: '2026-04-24T08:00:00.000Z',
  updatedAt: '2026-04-24T08:15:00.000Z',
} satisfies DashboardDiagramDocument

export const dashboardVisualBindingProfile = {
  _id: 'binding-visual-1',
  diagramId: dashboardVisualDiagram._id,
  edgeServerId: 'edge-visual-1',
  widgetBindings: [
    { widgetId: 'widget-temperature', deviceId: 'boiler-1', metric: 'temperature' },
    { widgetId: 'widget-status', deviceId: 'boiler-1', metric: 'status' },
    { widgetId: 'widget-alarm', deviceId: 'pump-1', metric: 'alarm' },
    { widgetId: 'widget-command-toggle', deviceId: 'pump-1', metric: 'running' },
    { widgetId: 'widget-command-slider', deviceId: 'boiler-1', metric: 'flowRate' },
    { widgetId: 'widget-command-button-bool', deviceId: 'pump-1', metric: 'running' },
    { widgetId: 'widget-command-button-number', deviceId: 'boiler-1', metric: 'flowRate' },
  ],
  commandBindings: [
    { widgetId: 'widget-command-toggle', deviceId: 'pump-1', commandType: 'set_bool' },
    { widgetId: 'widget-command-slider', deviceId: 'boiler-1', commandType: 'set_number' },
    { widgetId: 'widget-command-button-bool', deviceId: 'pump-1', commandType: 'set_bool' },
    { widgetId: 'widget-command-button-number', deviceId: 'boiler-1', commandType: 'set_number' },
  ],
} satisfies DashboardBindingProfile

export const dashboardVisualAlarmFixtureAnchor = {
  edgeId: 'edge-visual-1',
  sharedImageId: 'image-boiler',
  warningWidgetId: 'widget-temperature',
  warningDeviceId: 'boiler-1',
  warningMetric: 'temperature',
  dangerWidgetId: 'widget-status',
  dangerDeviceId: 'boiler-1',
  dangerMetric: 'status',
} as const

export function createDashboardVisualRestFixtures(): DashboardRestFixtures {
  return {
    diagramsById: {
      [dashboardVisualDiagram._id]: dashboardVisualDiagram,
    },
    trustedEdges: [
      {
        _id: 'edge-visual-1',
        name: 'Visual Edge',
        lifecycleState: 'Active',
        availability: {
          online: true,
          lastSeenAt: '2026-04-24T08:14:30.000Z',
        },
        pollingEnabled: true,
      },
    ],
    bindingProfilesByDiagramId: {
      [dashboardVisualDiagram._id]: [dashboardVisualBindingProfile],
    },
  }
}

export const dashboardVisualCatalog: UserEdgeCatalogFixture = {
  edgeServerId: 'edge-visual-1',
  telemetry: [
    { deviceId: 'boiler-1', metric: 'temperature', label: 'boiler-1.temperature' },
    { deviceId: 'boiler-1', metric: 'status', label: 'boiler-1.status' },
    { deviceId: 'pump-1', metric: 'alarm', label: 'pump-1.alarm' },
    { deviceId: 'pump-1', metric: 'running', label: 'pump-1.running' },
    { deviceId: 'boiler-1', metric: 'flowRate', label: 'boiler-1.flowRate' },
  ],
  commands: [
    { deviceId: 'pump-1', commandType: 'set_bool', valueType: 'boolean', reportedMetric: 'running', label: 'pump-1.running' },
    { deviceId: 'boiler-1', commandType: 'set_number', valueType: 'number', min: 0, max: 100, reportedMetric: 'flowRate', label: 'boiler-1.flowRate' },
  ],
}
