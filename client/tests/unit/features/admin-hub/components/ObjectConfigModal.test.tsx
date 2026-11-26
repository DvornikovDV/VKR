import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'
import { ObjectConfigModal } from '@/features/admin-hub/components/ObjectConfigModal'
import { server } from '../../../../mocks/server'

const PURE_BUSINESS_YAML = `batch:
  intervalMs: 2000
  maxReadings: 50

sources:
  - sourceId: boiler_plc
    adapterKind: modbus_tcp
    enabled: true
    pollIntervalMs: 1000
    connection:
      host: "10.0.0.15"
      port: 502
      timeoutMs: 500
      slaveId: 2
    devices:
      - deviceId: boiler_1
        metrics:
          - metric: pressure
            valueType: number
            mapping:
              registerType: holding
              address: 10
              dataType: float32
              byteOrder: ABCD
              scale: 1`

describe('ObjectConfigModal', () => {
  it('renders pure business template on 404 active config and submits without runtime or cloud blocks', async () => {
    const user = userEvent.setup()
    let submittedYaml: string | null = null

    server.use(
      http.get('/api/admin/edge-servers/edge-1/config/active', () =>
        HttpResponse.json({ status: 'error', message: 'Not found' }, { status: 404 }),
      ),
      http.put('/api/admin/edge-servers/edge-1/config', async ({ request }) => {
        submittedYaml = await request.text()
        return HttpResponse.json({
          status: 'success',
          data: {
            operationId: 'op-1',
            edgeId: 'edge-1',
            revision: 1,
            status: 'applied',
          },
        })
      }),
    )

    render(
      <ObjectConfigModal
        edgeId="edge-1"
        edgeName="Boiler Node"
        isOpen={true}
        onClose={vi.fn()}
      />,
    )

    const textarea = (await screen.findByPlaceholderText(
      'Вставьте конфигурацию или выберите файл...',
    )) as HTMLTextAreaElement

    expect(textarea.value).toContain('batch:')
    expect(textarea.value).toContain('sources:')
    expect(textarea.value).not.toContain('runtime:')
    expect(textarea.value).not.toContain('cloud:')
    expect(textarea.value).not.toContain('127.0.0.1:4000')

    await user.click(screen.getByRole('button', { name: 'Применить' }))

    await waitFor(() => {
      expect(submittedYaml).not.toBeNull()
    })

    expect(submittedYaml).toContain('batch:')
    expect(submittedYaml).toContain('sources:')
    expect(submittedYaml).not.toContain('runtime:')
    expect(submittedYaml).not.toContain('cloud:')
    expect(submittedYaml).not.toContain('127.0.0.1:4000')
    expect(
      await screen.findByText('Конфигурация успешно применена (Ревизия: 1)'),
    ).toBeInTheDocument()
  })

  it('displays fetched active YAML verbatim without stripping prefix and submits edited business YAML verbatim', async () => {
    const user = userEvent.setup()
    let submittedYaml: string | null = null

    const verbatimPayload = `runtime:
  edgeId: "edge-2" # Подставляется программно
  stateDir: "./state"

cloud:
  url: "http://127.0.0.1:4000"
  namespace: "/edge"
  connectTimeoutMs: 10000
  reconnect:
    baseDelayMs: 1000
    maxDelayMs: 30000
    maxAttempts: 0

${PURE_BUSINESS_YAML}`

    server.use(
      http.get('/api/admin/edge-servers/edge-2/config/active', () =>
        HttpResponse.json({
          status: 'success',
          data: {
            payload: verbatimPayload,
            revision: 4,
          },
        }),
      ),
      http.put('/api/admin/edge-servers/edge-2/config', async ({ request }) => {
        submittedYaml = await request.text()
        return HttpResponse.json({
          status: 'success',
          data: {
            operationId: 'op-2',
            edgeId: 'edge-2',
            revision: 5,
            status: 'applied',
          },
        })
      }),
    )

    render(
      <ObjectConfigModal
        edgeId="edge-2"
        edgeName="Turbine Node"
        isOpen={true}
        onClose={vi.fn()}
      />,
    )

    const textarea = (await screen.findByPlaceholderText(
      'Вставьте конфигурацию или выберите файл...',
    )) as HTMLTextAreaElement

    expect(textarea.value).toBe(verbatimPayload)

    fireEvent.change(textarea, { target: { value: PURE_BUSINESS_YAML } })
    await user.click(screen.getByRole('button', { name: 'Применить' }))

    await waitFor(() => {
      expect(submittedYaml).toBe(PURE_BUSINESS_YAML)
    })

    expect(submittedYaml).not.toContain('runtime:')
    expect(submittedYaml).not.toContain('cloud:')
    expect(submittedYaml).not.toContain('127.0.0.1:4000')
  })

  it('resets to pure business template when fetching active configuration fails', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    server.use(
      http.get('/api/admin/edge-servers/edge-3/config/active', () =>
        HttpResponse.json({ status: 'error', message: 'Internal error' }, { status: 500 }),
      ),
    )

    render(
      <ObjectConfigModal
        edgeId="edge-3"
        edgeName="Compressor Node"
        isOpen={true}
        onClose={vi.fn()}
      />,
    )

    const textarea = (await screen.findByPlaceholderText(
      'Вставьте конфигурацию или выберите файл...',
    )) as HTMLTextAreaElement

    expect(textarea.value).toContain('batch:')
    expect(textarea.value).toContain('sources:')
    expect(textarea.value).not.toContain('runtime:')
    expect(textarea.value).not.toContain('cloud:')
    expect(textarea.value).not.toContain('127.0.0.1:4000')

    consoleErrorSpy.mockRestore()
  })
})
