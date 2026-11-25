import { describe, expect, it } from 'vitest'
import {
  SUPPORTED_DASHBOARD_WIDGET_TYPES,
  createDashboardBindingKey,
  mergeTelemetryReadingsByBindingKey,
  projectDashboardWidgetValue,
  selectDashboardCommandRuntimeProjection,
  selectDashboardRuntimeProjection,
} from '@/features/dashboard/model/selectors'
import { normalizeDashboardBindingProfile } from '@/shared/api/bindings'
import type {
  DashboardBindingProfile,
  DashboardCommandCatalog,
  DashboardDiagramDocument,
  DashboardMetricValueByBindingKey,
} from '@/features/dashboard/model/types'

const diagramDocument: DashboardDiagramDocument = {
  _id: 'diagram-1',
  name: 'Boiler',
  layout: {
    widgets: [
      { id: 'widget-number', type: 'number-display' },
      { id: 'widget-text', type: 'text-display' },
      { id: 'widget-led', type: 'led' },
      { id: 'widget-unsupported', type: 'gauge' },
    ],
  },
}

const bindingProfile: DashboardBindingProfile = {
  _id: 'binding-1',
  diagramId: 'diagram-1',
  edgeServerId: 'edge-1',
  widgetBindings: [
    { widgetId: 'widget-number', deviceId: 'pump-1', metric: 'temperature' },
    { widgetId: 'widget-text', deviceId: 'pump-1', metric: 'status' },
    { widgetId: 'widget-led', deviceId: 'pump-1', metric: 'alarm' },
    { widgetId: 'widget-unsupported', deviceId: 'pump-1', metric: 'command' },
  ],
  commandBindings: [],
}

function buildMetricMap(): DashboardMetricValueByBindingKey {
  return mergeTelemetryReadingsByBindingKey(
    {},
    [
      {
        deviceId: 'pump-1',
        metric: 'temperature',
        last: '48.5',
        ts: 1763895000000,
      },
      {
        deviceId: 'pump-1',
        metric: 'status',
        last: 15,
        ts: 1763895000100,
      },
      {
        deviceId: 'pump-1',
        metric: 'alarm',
        last: 'false',
        ts: 1763895000200,
      },
      {
        deviceId: 'pump-1',
        metric: 'command',
        last: true,
        ts: 1763895000300,
      },
    ],
  )
}

describe('dashboard runtime projection (T021)', () => {
  it('projects number-display, text-display, and led values via saved binding pairs', () => {
    const metricMap = buildMetricMap()
    const projection = selectDashboardRuntimeProjection(diagramDocument, bindingProfile, metricMap)

    expect(
      projection.widgetValueById['widget-number'],
    ).toBe(metricMap[createDashboardBindingKey('pump-1', 'temperature')])
    expect(projection.widgetValueById['widget-text']).toBe(
      metricMap[createDashboardBindingKey('pump-1', 'status')],
    )
    expect(projection.widgetValueById['widget-led']).toBe(
      metricMap[createDashboardBindingKey('pump-1', 'alarm')],
    )

    const numberWidget = projection.widgets.find((item) => item.widgetId === 'widget-number')
    const textWidget = projection.widgets.find((item) => item.widgetId === 'widget-text')
    const ledWidget = projection.widgets.find((item) => item.widgetId === 'widget-led')

    expect(numberWidget?.value).toBe(48.5)
    expect(textWidget?.value).toBe('15')
    expect(ledWidget?.value).toBe(false)
  })

  it('keeps unsupported widget entries visible in projection', () => {
    const projection = selectDashboardRuntimeProjection(diagramDocument, bindingProfile, buildMetricMap())
    const unsupportedWidget = projection.widgets.find(
      (item) => item.widgetId === 'widget-unsupported',
    )

    expect(unsupportedWidget).toEqual(
      expect.objectContaining({
        widgetId: 'widget-unsupported',
        widgetType: 'gauge',
        isBound: true,
        isSupported: false,
      }),
    )
  })

  it('rounds numeric visual output to four decimals without padding trailing zeros', () => {
    const metricMap = mergeTelemetryReadingsByBindingKey(
      {},
      [
        {
          deviceId: 'pump-1',
          metric: 'temperature',
          last: 30.00000002,
          ts: 1763895000400,
        },
      ],
    )
    const projection = selectDashboardRuntimeProjection(diagramDocument, bindingProfile, metricMap)
    const numberWidget = projection.widgets.find((item) => item.widgetId === 'widget-number')

    expect(numberWidget?.value).toBe(30.00000002)
    expect(numberWidget?.visualValue).toBe('30')
  })

  it('formats numeric telemetry for text-display output without floating-point tails', () => {
    const metricMap = mergeTelemetryReadingsByBindingKey(
      {},
      [
        {
          deviceId: 'pump-1',
          metric: 'status',
          last: 28.700000000000003,
          ts: 1763895000500,
        },
      ],
    )
    const projection = selectDashboardRuntimeProjection(diagramDocument, bindingProfile, metricMap)
    const textWidget = projection.widgets.find((item) => item.widgetId === 'widget-text')

    expect(projection.widgetValueById['widget-text']).toBe(28.700000000000003)
    expect(textWidget?.value).toBe('28.7')
    expect(textWidget?.visualValue).toBe('28.7')
  })

  it('projects label widgets from saved text and ignores telemetry bindings', () => {
    const projection = selectDashboardRuntimeProjection(
      {
        _id: 'diagram-label',
        name: 'Label diagram',
        layout: {
          widgets: [{ id: 'widget-label', type: 'label', text: 'Pump A' }],
        },
      },
      {
        ...bindingProfile,
        widgetBindings: [
          { widgetId: 'widget-label', deviceId: 'pump-1', metric: 'status' },
        ],
      },
      buildMetricMap(),
    )
    const labelWidget = projection.widgets.find((item) => item.widgetId === 'widget-label')

    expect(labelWidget).toEqual(
      expect.objectContaining({
        widgetId: 'widget-label',
        widgetType: 'label',
        isBound: false,
        isSupported: true,
        value: 'Pump A',
        visualValue: 'Pump A',
      }),
    )
  })
})

describe('dashboard command runtime projection (T006-T010)', () => {
  const commandDiagram: DashboardDiagramDocument = {
    _id: 'diagram-command-1',
    name: 'Command Runtime',
    layout: {
      widgets: [
        { id: 'toggle-running', type: 'toggle', label: 'Pump label must not bind commands' },
        { id: 'slider-flow', type: 'slider' },
        { id: 'toggle-metric-mismatch', type: 'toggle' },
        { id: 'toggle-device-mismatch', type: 'toggle' },
        { id: 'display-running', type: 'number-display' },
      ],
    },
  }

  const commandProfile: DashboardBindingProfile = {
    _id: 'binding-command-1',
    diagramId: commandDiagram._id,
    edgeServerId: 'edge-1',
    widgetBindings: [
      { widgetId: 'toggle-running', deviceId: 'pump-1', metric: 'running' },
      { widgetId: 'slider-flow', deviceId: 'pump-1', metric: 'flowRate' },
      { widgetId: 'toggle-metric-mismatch', deviceId: 'pump-1', metric: 'notRunning' },
      { widgetId: 'toggle-device-mismatch', deviceId: 'pump-2', metric: 'running' },
      { widgetId: 'display-running', deviceId: 'pump-1', metric: 'running' },
    ],
    commandBindings: [
      { widgetId: 'toggle-running', deviceId: 'pump-1', commandType: 'set_bool' },
      { widgetId: 'slider-flow', deviceId: 'pump-1', commandType: 'set_number' },
      { widgetId: 'toggle-metric-mismatch', deviceId: 'pump-1', commandType: 'set_bool' },
      { widgetId: 'toggle-device-mismatch', deviceId: 'pump-1', commandType: 'set_bool' },
      { widgetId: 'display-running', deviceId: 'pump-1', commandType: 'set_bool' },
      { widgetId: 'stale-widget', deviceId: 'pump-1', commandType: 'set_bool' },
    ],
  }

  const commandCatalog: DashboardCommandCatalog = {
    edgeServerId: 'edge-1',
    telemetry: [
      { deviceId: 'pump-1', metric: 'running', valueType: 'boolean', label: 'catalog label ignored' },
      { deviceId: 'pump-1', metric: 'flowRate', valueType: 'number', label: 'catalog flow label' },
    ],
    commands: [
      {
        deviceId: 'pump-1',
        commandType: 'set_bool',
        valueType: 'boolean',
        reportedMetric: 'running',
        label: 'Start pump',
      },
      {
        deviceId: 'pump-1',
        commandType: 'set_number',
        valueType: 'number',
        min: 0,
        max: 100,
        reportedMetric: 'flowRate',
        label: 'Set flow',
      },
    ],
  }

  const commandMetricMap = mergeTelemetryReadingsByBindingKey(
    {},
    [
      { deviceId: 'pump-1', metric: 'running', last: false, ts: 1763895000000 },
      { deviceId: 'pump-1', metric: 'flowRate', last: 42, ts: 1763895000100 },
      { deviceId: 'pump-1', metric: 'notRunning', last: true, ts: 1763895000200 },
      { deviceId: 'pump-2', metric: 'running', last: true, ts: 1763895000300 },
    ],
  )

  it('normalizes legacy dashboard binding profiles to commandBindings: []', () => {
    const normalized = normalizeDashboardBindingProfile({
      _id: 'legacy-binding',
      diagramId: commandDiagram._id,
      edgeServerId: 'edge-1',
      widgetBindings: [{ widgetId: 'toggle-running', deviceId: 'pump-1', metric: 'running' }],
    })

    expect(normalized.commandBindings).toEqual([])
    expect(normalized.widgetBindings).toEqual([
      { widgetId: 'toggle-running', deviceId: 'pump-1', metric: 'running' },
    ])
  })

  it('keeps telemetry and command projection separated without mutating widgetValueById', () => {
    const widgetValueBefore = {
      'toggle-running': false,
      'slider-flow': 42,
      'toggle-metric-mismatch': true,
      'toggle-device-mismatch': true,
      'display-running': false,
    }

    const projection = selectDashboardRuntimeProjection(
      commandDiagram,
      commandProfile,
      commandMetricMap,
      commandCatalog,
    )

    expect(projection.widgetValueById).toEqual(widgetValueBefore)
    expect(projection.widgetValueById['toggle-running']).toBe(false)
    expect(projection.commandAvailabilityByWidgetId['toggle-running']).toMatchObject({
      widgetId: 'toggle-running',
      isExecutable: true,
      commandType: 'set_bool',
    })
    expect(projection.commandAvailabilityByWidgetId['slider-flow']).toMatchObject({
      widgetId: 'slider-flow',
      isExecutable: true,
      commandType: 'set_number',
    })
  })

  it('projects toggle and slider actual state from reported telemetry bindings, not command wiring', () => {
    const projection = selectDashboardRuntimeProjection(
      commandDiagram,
      commandProfile,
      commandMetricMap,
      {
        ...commandCatalog,
        commands: [
          {
            deviceId: 'pump-1',
            commandType: 'set_bool',
            valueType: 'boolean',
            reportedMetric: 'running',
            label: 'Desired toggle command must not provide actual state',
          },
          {
            deviceId: 'pump-1',
            commandType: 'set_number',
            valueType: 'number',
            min: 0,
            max: 100,
            reportedMetric: 'flowRate',
            label: 'Desired slider command must not provide actual state',
          },
        ],
      },
    )

    const toggleWidget = projection.widgets.find((item) => item.widgetId === 'toggle-running')
    const sliderWidget = projection.widgets.find((item) => item.widgetId === 'slider-flow')

    expect(projection.widgetValueById['toggle-running']).toBe(false)
    expect(projection.widgetValueById['slider-flow']).toBe(42)
    expect(toggleWidget).toMatchObject({
      widgetId: 'toggle-running',
      widgetType: 'toggle',
      isBound: true,
      isSupported: true,
      value: false,
    })
    expect(sliderWidget).toMatchObject({
      widgetId: 'slider-flow',
      widgetType: 'slider',
      isBound: true,
      isSupported: true,
      value: 42,
    })
    expect(projection.commandAvailabilityByWidgetId['toggle-running'].catalogCommand?.label).toContain(
      'Desired toggle command',
    )
    expect(projection.commandAvailabilityByWidgetId['slider-flow'].catalogCommand?.label).toContain(
      'Desired slider command',
    )
  })

  it('suppresses stale and incompatible commands unless exact reported telemetry binding matches', () => {
    const projection = selectDashboardRuntimeProjection(
      commandDiagram,
      commandProfile,
      commandMetricMap,
      commandCatalog,
    )

    expect(projection.commandAvailabilityByWidgetId['toggle-metric-mismatch']).toMatchObject({
      isExecutable: false,
      reason: 'missing-reported-widget-binding',
    })
    expect(projection.commandAvailabilityByWidgetId['toggle-device-mismatch']).toMatchObject({
      isExecutable: false,
      reason: 'missing-reported-widget-binding',
    })
    expect(projection.commandAvailabilityByWidgetId['display-running']).toMatchObject({
      isExecutable: false,
      reason: 'unsupported-widget-type',
    })
    expect(projection.commandAvailabilityByWidgetId['stale-widget']).toBeUndefined()
  })

  it('suppresses command execution when the current catalog lacks the command capability', () => {
    const projection = selectDashboardRuntimeProjection(
      commandDiagram,
      commandProfile,
      commandMetricMap,
      { ...commandCatalog, commands: [] },
    )

    expect(projection.commandAvailabilityByWidgetId['toggle-running']).toMatchObject({
      isExecutable: false,
      reason: 'missing-catalog-command',
    })
    expect(projection.widgetValueById['toggle-running']).toBe(false)
  })

  it('selects a catalog command by the exact reported telemetry binding, not by first partial match', () => {
    const projection = selectDashboardRuntimeProjection(
      commandDiagram,
      commandProfile,
      commandMetricMap,
      {
        ...commandCatalog,
        commands: [
          {
            deviceId: 'pump-1',
            commandType: 'set_bool',
            valueType: 'boolean',
            reportedMetric: 'maintenanceMode',
            label: 'Unrelated set_bool command',
          },
          {
            deviceId: 'pump-1',
            commandType: 'set_bool',
            valueType: 'boolean',
            reportedMetric: 'running',
            label: 'Start pump',
          },
          ...commandCatalog.commands.filter((command) => command.commandType !== 'set_bool'),
        ],
      },
    )

    expect(projection.commandAvailabilityByWidgetId['toggle-running']).toMatchObject({
      isExecutable: true,
      reason: 'available',
      commandType: 'set_bool',
      catalogCommand: expect.objectContaining({
        reportedMetric: 'running',
      }),
    })
    expect(projection.widgetValueById['toggle-running']).toBe(false)
  })

  it('does not enable commands from command bindings alone without matching reported telemetry binding', () => {
    const commandOnlyProfile: DashboardBindingProfile = {
      ...commandProfile,
      widgetBindings: [],
      commandBindings: [{ widgetId: 'toggle-running', deviceId: 'pump-1', commandType: 'set_bool' }],
    }

    const projection = selectDashboardRuntimeProjection(
      commandDiagram,
      commandOnlyProfile,
      commandMetricMap,
      commandCatalog,
    )

    expect(projection.commandAvailabilityByWidgetId['toggle-running']).toMatchObject({
      isExecutable: false,
      reason: 'missing-reported-widget-binding',
    })
    expect(projection.widgetValueById).toEqual({})
  })

  it('keeps invalid widgets and bindings non-executable while preserving telemetry projection', () => {
    const suppressionDiagram: DashboardDiagramDocument = {
      _id: 'diagram-command-suppression',
      name: 'Command Suppression',
      layout: {
        widgets: [
          { id: 'toggle-valid', type: 'toggle' },
          { id: 'slider-valid', type: 'slider' },
          { id: 'number-command', type: 'number-display' },
          { id: 'text-command', type: 'text-display' },
          { id: 'led-command', type: 'led' },
          { id: 'button-command', type: 'button' },
          { id: 'toggle-missing-command-binding', type: 'toggle' },
          { id: 'toggle-missing-reported-binding', type: 'toggle' },
          { id: 'toggle-device-mismatch', type: 'toggle' },
          { id: 'toggle-widget-mismatch', type: 'toggle' },
          { id: 'toggle-stale-catalog', type: 'toggle' },
        ],
      },
    }
    const suppressionProfile: DashboardBindingProfile = {
      _id: 'binding-command-suppression',
      diagramId: suppressionDiagram._id,
      edgeServerId: 'edge-1',
      widgetBindings: [
        { widgetId: 'toggle-valid', deviceId: 'pump-1', metric: 'running' },
        { widgetId: 'slider-valid', deviceId: 'pump-1', metric: 'flowRate' },
        { widgetId: 'number-command', deviceId: 'pump-1', metric: 'running' },
        { widgetId: 'text-command', deviceId: 'pump-1', metric: 'running' },
        { widgetId: 'led-command', deviceId: 'pump-1', metric: 'running' },
        { widgetId: 'button-command', deviceId: 'pump-1', metric: 'running' },
        { widgetId: 'toggle-missing-command-binding', deviceId: 'pump-1', metric: 'running' },
        { widgetId: 'toggle-device-mismatch', deviceId: 'pump-2', metric: 'running' },
        { widgetId: 'reported-widget-for-widget-mismatch', deviceId: 'pump-1', metric: 'running' },
        { widgetId: 'toggle-stale-catalog', deviceId: 'pump-3', metric: 'running' },
      ],
      commandBindings: [
        { widgetId: 'toggle-valid', deviceId: 'pump-1', commandType: 'set_bool' },
        { widgetId: 'slider-valid', deviceId: 'pump-1', commandType: 'set_number' },
        { widgetId: 'number-command', deviceId: 'pump-1', commandType: 'set_bool' },
        { widgetId: 'text-command', deviceId: 'pump-1', commandType: 'set_bool' },
        { widgetId: 'led-command', deviceId: 'pump-1', commandType: 'set_bool' },
        { widgetId: 'button-command', deviceId: 'pump-1', commandType: 'set_bool' },
        { widgetId: 'toggle-missing-reported-binding', deviceId: 'pump-1', commandType: 'set_bool' },
        { widgetId: 'toggle-device-mismatch', deviceId: 'pump-1', commandType: 'set_bool' },
        { widgetId: 'toggle-widget-mismatch', deviceId: 'pump-1', commandType: 'set_bool' },
        { widgetId: 'toggle-stale-catalog', deviceId: 'pump-3', commandType: 'set_bool' },
        { widgetId: 'stale-command-widget', deviceId: 'pump-1', commandType: 'set_bool' },
      ],
    }
    const suppressionCatalog: DashboardCommandCatalog = {
      edgeServerId: 'edge-1',
      telemetry: [
        { deviceId: 'pump-1', metric: 'running', valueType: 'boolean', label: 'running' },
        { deviceId: 'pump-1', metric: 'flowRate', valueType: 'number', label: 'flowRate' },
      ],
      commands: [
        {
          deviceId: 'pump-1',
          commandType: 'set_bool',
          valueType: 'boolean',
          reportedMetric: 'running',
          label: 'set running',
        },
        {
          deviceId: 'pump-1',
          commandType: 'set_number',
          valueType: 'number',
          reportedMetric: 'flowRate',
          label: 'set flow',
        },
      ],
    }
    const metricMap = mergeTelemetryReadingsByBindingKey(
      {},
      [
        { deviceId: 'pump-1', metric: 'running', last: true, ts: 1763895000000 },
        { deviceId: 'pump-1', metric: 'flowRate', last: 45, ts: 1763895000001 },
        { deviceId: 'pump-2', metric: 'running', last: false, ts: 1763895000002 },
        { deviceId: 'pump-3', metric: 'running', last: true, ts: 1763895000003 },
      ],
    )

    const projection = selectDashboardRuntimeProjection(
      suppressionDiagram,
      suppressionProfile,
      metricMap,
      suppressionCatalog,
    )

    expect(projection.commandAvailabilityByWidgetId['toggle-valid']).toMatchObject({
      isExecutable: true,
      reason: 'available',
    })
    expect(projection.commandAvailabilityByWidgetId['slider-valid']).toMatchObject({
      isExecutable: true,
      reason: 'available',
    })
    expect(projection.commandAvailabilityByWidgetId['number-command']).toMatchObject({
      isExecutable: false,
      reason: 'unsupported-widget-type',
    })
    expect(projection.commandAvailabilityByWidgetId['text-command']).toMatchObject({
      isExecutable: false,
      reason: 'unsupported-widget-type',
    })
    expect(projection.commandAvailabilityByWidgetId['led-command']).toMatchObject({
      isExecutable: false,
      reason: 'unsupported-widget-type',
    })
    expect(projection.commandAvailabilityByWidgetId['button-command']).toMatchObject({
      isExecutable: false,
      reason: 'invalid-button-command-preset',
    })
    expect(projection.commandAvailabilityByWidgetId['toggle-missing-command-binding']).toMatchObject({
      isExecutable: false,
      reason: 'missing-command-binding',
    })
    expect(projection.commandAvailabilityByWidgetId['toggle-missing-reported-binding']).toMatchObject({
      isExecutable: false,
      reason: 'missing-reported-widget-binding',
    })
    expect(projection.commandAvailabilityByWidgetId['toggle-device-mismatch']).toMatchObject({
      isExecutable: false,
      reason: 'missing-reported-widget-binding',
    })
    expect(projection.commandAvailabilityByWidgetId['toggle-widget-mismatch']).toMatchObject({
      isExecutable: false,
      reason: 'missing-reported-widget-binding',
    })
    expect(projection.commandAvailabilityByWidgetId['toggle-stale-catalog']).toMatchObject({
      isExecutable: false,
      reason: 'missing-catalog-command',
    })
    expect(projection.commandAvailabilityByWidgetId['stale-command-widget']).toBeUndefined()
    expect(projection.widgetValueById).toMatchObject({
      'toggle-valid': true,
      'slider-valid': 45,
      'number-command': true,
      'text-command': true,
      'led-command': true,
      'button-command': true,
      'toggle-missing-command-binding': true,
      'toggle-device-mismatch': false,
      'toggle-stale-catalog': true,
    })
  })

  it('marks button presets executable only from saved preset value, compatible command binding, catalog, and matching reported telemetry binding', () => {
    const buttonDiagram: DashboardDiagramDocument = {
      _id: 'diagram-command-button-preset',
      name: 'Command Button Preset',
      layout: {
        widgets: [
          { id: 'button-bool', type: 'button', commandValue: false, text: 'Ignored text value' },
          { id: 'button-number', type: 'button', commandValue: 55, text: 'Ignored text value' },
        ],
      },
    }
    const buttonProfile: DashboardBindingProfile = {
      _id: 'binding-command-button-preset',
      diagramId: buttonDiagram._id,
      edgeServerId: 'edge-1',
      widgetBindings: [
        { widgetId: 'button-bool', deviceId: 'pump-1', metric: 'running' },
        { widgetId: 'button-number', deviceId: 'pump-1', metric: 'flowRate' },
      ],
      commandBindings: [
        { widgetId: 'button-bool', deviceId: 'pump-1', commandType: 'set_bool' },
        { widgetId: 'button-number', deviceId: 'pump-1', commandType: 'set_number' },
      ],
    }
    const buttonCatalog: DashboardCommandCatalog = {
      edgeServerId: 'edge-1',
      telemetry: [
        { deviceId: 'pump-1', metric: 'running', valueType: 'boolean', label: 'running' },
        { deviceId: 'pump-1', metric: 'flowRate', valueType: 'number', label: 'flowRate' },
      ],
      commands: [
        {
          deviceId: 'pump-1',
          commandType: 'set_bool',
          valueType: 'boolean',
          reportedMetric: 'running',
          label: 'Silence siren',
        },
        {
          deviceId: 'pump-1',
          commandType: 'set_number',
          valueType: 'number',
          min: 0,
          max: 100,
          reportedMetric: 'flowRate',
          label: 'Valve 50%',
        },
      ],
    }
    const buttonMetricMap = mergeTelemetryReadingsByBindingKey(
      {},
      [
        { deviceId: 'pump-1', metric: 'running', last: true, ts: 1763895001000 },
        { deviceId: 'pump-1', metric: 'flowRate', last: 10, ts: 1763895001001 },
      ],
    )

    const projection = selectDashboardRuntimeProjection(
      buttonDiagram,
      buttonProfile,
      buttonMetricMap,
      buttonCatalog,
    )

    expect(projection.commandAvailabilityByWidgetId['button-bool']).toMatchObject({
      isExecutable: true,
      reason: 'available',
      commandType: 'set_bool',
      validatedSavedPresetValue: false,
      buttonPayloadAuthority: 'saved-button-command-value',
      reportedWidgetBinding: expect.objectContaining({
        widgetId: 'button-bool',
        deviceId: 'pump-1',
        metric: 'running',
      }),
      catalogCommand: expect.objectContaining({
        commandType: 'set_bool',
        valueType: 'boolean',
        reportedMetric: 'running',
      }),
    })
    expect(projection.commandAvailabilityByWidgetId['button-number']).toMatchObject({
      isExecutable: true,
      reason: 'available',
      commandType: 'set_number',
      validatedSavedPresetValue: 55,
      buttonPayloadAuthority: 'saved-button-command-value',
      reportedWidgetBinding: expect.objectContaining({
        widgetId: 'button-number',
        deviceId: 'pump-1',
        metric: 'flowRate',
      }),
      catalogCommand: expect.objectContaining({
        commandType: 'set_number',
        valueType: 'number',
        min: 0,
        max: 100,
        reportedMetric: 'flowRate',
      }),
    })
    expect(projection.widgetValueById).toMatchObject({
      'button-bool': true,
      'button-number': 10,
    })
    expect(projection.widgets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          widgetId: 'button-bool',
          widgetType: 'button',
          isBound: true,
          isSupported: true,
          value: true,
        }),
        expect.objectContaining({
          widgetId: 'button-number',
          widgetType: 'button',
          isBound: true,
          isSupported: true,
          value: 10,
        }),
      ]),
    )
  })

  it('suppresses execution for an invalid button preset while keeping telemetry projection intact', () => {
    const buttonDiagram: DashboardDiagramDocument = {
      _id: 'diagram-command-button-invalid-preset',
      name: 'Command Button Invalid Preset',
      layout: {
        widgets: [{ id: 'button-invalid-number', type: 'button', commandValue: 101 }],
      },
    }
    const buttonProfile: DashboardBindingProfile = {
      _id: 'binding-command-button-invalid-preset',
      diagramId: buttonDiagram._id,
      edgeServerId: 'edge-1',
      widgetBindings: [{ widgetId: 'button-invalid-number', deviceId: 'pump-1', metric: 'flowRate' }],
      commandBindings: [
        { widgetId: 'button-invalid-number', deviceId: 'pump-1', commandType: 'set_number' },
      ],
    }
    const buttonCatalog: DashboardCommandCatalog = {
      edgeServerId: 'edge-1',
      telemetry: [{ deviceId: 'pump-1', metric: 'flowRate', valueType: 'number', label: 'flowRate' }],
      commands: [
        {
          deviceId: 'pump-1',
          commandType: 'set_number',
          valueType: 'number',
          min: 0,
          max: 100,
          reportedMetric: 'flowRate',
          label: 'Valve 50%',
        },
      ],
    }
    const buttonMetricMap = mergeTelemetryReadingsByBindingKey(
      {},
      [{ deviceId: 'pump-1', metric: 'flowRate', last: 64, ts: 1763895002000 }],
    )

    const projection = selectDashboardRuntimeProjection(
      buttonDiagram,
      buttonProfile,
      buttonMetricMap,
      buttonCatalog,
    )

    expect(projection.commandAvailabilityByWidgetId['button-invalid-number']).toMatchObject({
      isExecutable: false,
      reason: 'invalid-button-command-preset',
      commandType: 'set_number',
      validatedSavedPresetValue: null,
      buttonPayloadAuthority: null,
      reportedWidgetBinding: expect.objectContaining({
        widgetId: 'button-invalid-number',
        deviceId: 'pump-1',
        metric: 'flowRate',
      }),
      catalogCommand: expect.objectContaining({
        commandType: 'set_number',
        min: 0,
        max: 100,
        reportedMetric: 'flowRate',
      }),
    })
    expect(projection.widgetValueById['button-invalid-number']).toBe(64)
    expect(
      projection.widgets.find((widgetProjection) => widgetProjection.widgetId === 'button-invalid-number'),
    ).toMatchObject({
      widgetId: 'button-invalid-number',
      widgetType: 'button',
      isBound: true,
      isSupported: true,
      value: 64,
    })
  })
})

describe('number-input runtime projection and set_number command projection (T004)', () => {
  const numberInputDiagram: DashboardDiagramDocument = {
    _id: 'diagram-number-input-1',
    name: 'Number Input Runtime',
    layout: {
      widgets: [
        {
          id: 'input-target',
          type: 'number-input',
          min: 0,
          max: 100,
          step: 0.5,
          currentValue: 12.5,
        },
        {
          id: 'input-legacy',
          type: 'number-input',
          min: 5,
          max: 50,
          step: 1,
        },
      ],
    },
  }

  const numberInputProfile: DashboardBindingProfile = {
    _id: 'binding-number-input-1',
    diagramId: numberInputDiagram._id,
    edgeServerId: 'edge-1',
    widgetBindings: [
      { widgetId: 'input-target', deviceId: 'pump-1', metric: 'targetSpeed' },
    ],
    commandBindings: [
      { widgetId: 'input-target', deviceId: 'pump-1', commandType: 'set_number' },
    ],
  }

  const numberInputCatalog: DashboardCommandCatalog = {
    edgeServerId: 'edge-1',
    telemetry: [
      { deviceId: 'pump-1', metric: 'targetSpeed', valueType: 'number', label: 'Speed target' },
    ],
    commands: [
      {
        deviceId: 'pump-1',
        commandType: 'set_number',
        valueType: 'number',
        min: 0,
        max: 100,
        reportedMetric: 'targetSpeed',
        label: 'Set speed target',
      },
    ],
  }

  it('includes number-input in SUPPORTED_DASHBOARD_WIDGET_TYPES', () => {
    expect(SUPPORTED_DASHBOARD_WIDGET_TYPES.has('number-input')).toBe(true)
  })

  it('projects finite numbers and parses numeric strings in projectDashboardWidgetValue, returning null for non-numeric values', () => {
    expect(projectDashboardWidgetValue('number-input', 42)).toBe(42)
    expect(projectDashboardWidgetValue('number-input', -10.5)).toBe(-10.5)
    expect(projectDashboardWidgetValue('number-input', 0)).toBe(0)
    expect(projectDashboardWidgetValue('number-input', '100')).toBe(100)
    expect(projectDashboardWidgetValue('number-input', ' -3.14 ')).toBe(-3.14)
    expect(projectDashboardWidgetValue('number-input', '0')).toBe(0)

    expect(projectDashboardWidgetValue('number-input', null)).toBe(null)
    expect(projectDashboardWidgetValue('number-input', true)).toBe(null)
    expect(projectDashboardWidgetValue('number-input', false)).toBe(null)
    expect(projectDashboardWidgetValue('number-input', 'invalid')).toBe(null)
    expect(projectDashboardWidgetValue('number-input', '   ')).toBe(null)
    expect(projectDashboardWidgetValue('number-input', NaN)).toBe(null)
    expect(projectDashboardWidgetValue('number-input', Infinity)).toBe(null)
  })

  it('projects number-input telemetry value from reported metrics when bound', () => {
    const metricMap = mergeTelemetryReadingsByBindingKey({}, [
      { deviceId: 'pump-1', metric: 'targetSpeed', last: 48.5, ts: 1763895000000 },
    ])

    const projection = selectDashboardRuntimeProjection(
      numberInputDiagram,
      numberInputProfile,
      metricMap,
      numberInputCatalog,
    )

    const targetWidget = projection.widgets.find((item) => item.widgetId === 'input-target')
    expect(projection.widgetValueById['input-target']).toBe(48.5)
    expect(targetWidget).toMatchObject({
      widgetId: 'input-target',
      widgetType: 'number-input',
      isBound: true,
      isSupported: true,
      value: 48.5,
      visualValue: '48.5',
      valueState: 'live',
    })
  })

  it('provides non-null pending fallback value in selectPendingWidgetValue from currentValue or min', () => {
    const projection = selectDashboardRuntimeProjection(
      numberInputDiagram,
      { ...numberInputProfile, widgetBindings: [] },
      {},
      numberInputCatalog,
    )

    const targetWidget = projection.widgets.find((item) => item.widgetId === 'input-target')
    const legacyWidget = projection.widgets.find((item) => item.widgetId === 'input-legacy')

    expect(targetWidget).toMatchObject({
      widgetId: 'input-target',
      widgetType: 'number-input',
      isBound: false,
      isSupported: true,
      value: 12.5,
      visualValue: '12.5',
      valueState: 'pending',
    })

    expect(legacyWidget).toMatchObject({
      widgetId: 'input-legacy',
      widgetType: 'number-input',
      isBound: false,
      isSupported: true,
      value: 5,
      visualValue: '5',
      valueState: 'pending',
    })
  })

  it('projects isExecutable: true for number-input with compatible set_number command binding and matching catalog command', () => {
    const projection = selectDashboardRuntimeProjection(
      numberInputDiagram,
      numberInputProfile,
      {},
      numberInputCatalog,
    )

    expect(projection.commandAvailabilityByWidgetId['input-target']).toMatchObject({
      widgetId: 'input-target',
      widgetType: 'number-input',
      isExecutable: true,
      reason: 'available',
      commandType: 'set_number',
      reportedWidgetBinding: expect.objectContaining({
        widgetId: 'input-target',
        deviceId: 'pump-1',
        metric: 'targetSpeed',
      }),
      catalogCommand: expect.objectContaining({
        commandType: 'set_number',
        reportedMetric: 'targetSpeed',
      }),
    })
  })

  it('suppresses number-input command when command type is incompatible with set_number', () => {
    const incompatibleProfile: DashboardBindingProfile = {
      ...numberInputProfile,
      commandBindings: [
        { widgetId: 'input-target', deviceId: 'pump-1', commandType: 'set_bool' },
      ],
    }

    const projection = selectDashboardRuntimeProjection(
      numberInputDiagram,
      incompatibleProfile,
      {},
      numberInputCatalog,
    )

    expect(projection.commandAvailabilityByWidgetId['input-target']).toMatchObject({
      isExecutable: false,
      reason: 'incompatible-widget-command',
      commandType: 'set_bool',
    })
  })

  it('suppresses number-input command when reported telemetry binding does not match catalog reportedMetric', () => {
    const mismatchProfile: DashboardBindingProfile = {
      ...numberInputProfile,
      widgetBindings: [
        { widgetId: 'input-target', deviceId: 'pump-1', metric: 'otherMetric' },
      ],
    }

    const projection = selectDashboardRuntimeProjection(
      numberInputDiagram,
      mismatchProfile,
      {},
      numberInputCatalog,
    )

    expect(projection.commandAvailabilityByWidgetId['input-target']).toMatchObject({
      isExecutable: false,
      reason: 'missing-reported-widget-binding',
      commandType: 'set_number',
    })
  })
})

