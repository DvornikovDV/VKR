import { renderHook, act } from '@testing-library/react'
import { vi, describe, it, expect, beforeEach } from 'vitest'
import { useObjectConfigUpload } from '@/features/admin-hub/hooks/useObjectConfigUpload'
import { submitEdgeConfiguration, getEdgeConfigurationOperation } from '@/shared/api/edgeServers'
import { createApiError } from '@/shared/api/client'

vi.mock('@/shared/api/edgeServers', () => ({
  submitEdgeConfiguration: vi.fn(),
  getEdgeConfigurationOperation: vi.fn(),
}))

describe('useObjectConfigUpload', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('handles immediate success', async () => {
    vi.mocked(submitEdgeConfiguration).mockResolvedValueOnce({
      operationId: 'op1',
      edgeId: 'edge1',
      revision: 1,
      status: 'applied',
    })

    const { result } = renderHook(() => useObjectConfigUpload('edge1'))

    expect(result.current.state.status).toBe('idle')

    await act(async () => {
      await result.current.submit('test: true')
    })

    expect(submitEdgeConfiguration).toHaveBeenCalledWith(
      'edge1',
      'test: true',
      expect.any(String) // idempotencyKey
    )

    expect(result.current.state).toEqual({ status: 'success', revision: 1 })
  })

  it('completes synchronously without polling even if response status is non-terminal validating', async () => {
    vi.mocked(submitEdgeConfiguration).mockResolvedValueOnce({
      operationId: 'op1',
      edgeId: 'edge1',
      revision: 1,
      status: 'validating',
    })

    const { result } = renderHook(() => useObjectConfigUpload('edge1'))

    await act(async () => {
      await result.current.submit('test: true')
    })

    expect(result.current.state.status).not.toBe('polling')
    expect(getEdgeConfigurationOperation).not.toHaveBeenCalled()
  })

  it('maps 400 config_validation_failed, 409 idempotency_conflict, 503 supervisor_unavailable, and network errors via errorMessages', async () => {
    vi.mocked(submitEdgeConfiguration).mockRejectedValueOnce(
      createApiError(400, 'invalid yaml syntax', {
        status: 'error',
        code: 'config_validation_failed',
        message: 'invalid yaml syntax',
      }),
    )

    const { result } = renderHook(() => useObjectConfigUpload('edge1'))

    await act(async () => {
      await result.current.submit('invalid: [yaml')
    })

    expect(result.current.state).toEqual({
      status: 'error',
      message: 'Ошибка валидации конфигурации YAML. Проверьте структуру и параметры файла.',
      errorMetadata: null,
    })

    vi.mocked(submitEdgeConfiguration).mockRejectedValueOnce(
      createApiError(409, 'Idempotency key reused with a different payload', {
        status: 'error',
        code: 'idempotency_conflict',
        message: 'Idempotency key reused with a different payload',
      }),
    )

    await act(async () => {
      await result.current.submit('test: true')
    })

    expect(result.current.state).toEqual({
      status: 'error',
      message: 'Конфликт идемпотентности: ключ операции уже использован для другой конфигурации. Повторите отправку.',
      errorMetadata: null,
    })

    vi.mocked(submitEdgeConfiguration).mockRejectedValueOnce(
      createApiError(503, 'Edge Supervisor is unreachable', {
        status: 'error',
        code: 'supervisor_unavailable',
        message: 'Edge Supervisor is unreachable',
      }),
    )

    await act(async () => {
      await result.current.submit('test: true')
    })

    expect(result.current.state).toEqual({
      status: 'error',
      message: 'Сервис Edge Supervisor временно недоступен. Повторите попытку позже.',
      errorMetadata: null,
    })

    vi.mocked(submitEdgeConfiguration).mockRejectedValueOnce(new TypeError('Failed to fetch'))

    await act(async () => {
      await result.current.submit('test: true')
    })

    expect(result.current.state).toEqual({
      status: 'error',
      message: 'Ошибка соединения. Проверьте сеть.',
    })
  })
})
