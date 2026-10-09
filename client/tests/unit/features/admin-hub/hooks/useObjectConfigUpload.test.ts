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

  it('handles polling until success', async () => {
    vi.mocked(submitEdgeConfiguration).mockResolvedValueOnce({
      operationId: 'op1',
      edgeId: 'edge1',
      revision: 1,
      status: 'validating',
    })

    vi.mocked(getEdgeConfigurationOperation)
      .mockResolvedValueOnce({
        operationId: 'op1',
        edgeId: 'edge1',
        revision: 1,
        status: 'validating',
      })
      .mockResolvedValueOnce({
        operationId: 'op1',
        edgeId: 'edge1',
        revision: 1,
        status: 'applied',
      })

    const { result } = renderHook(() => useObjectConfigUpload('edge1'))

    await act(async () => {
      const promise = result.current.submit('test: true')
      // Wait for the first tick to allow submit to process the 'validating' state
      await vi.advanceTimersByTimeAsync(0)
      return promise
    })

    expect(result.current.state).toEqual({ status: 'polling', operationId: 'op1' })
    expect(submitEdgeConfiguration).toHaveBeenCalledTimes(1)

    // Advance first poll
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    
    // Still polling
    expect(result.current.state).toEqual({ status: 'polling', operationId: 'op1' })

    // Advance second poll
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })

    expect(result.current.state).toEqual({ status: 'success', revision: 1 })
    expect(getEdgeConfigurationOperation).toHaveBeenCalledTimes(2)
  })

  it('handles 400 validation failure on submit', async () => {
    const errorMetadata = { message: 'Invalid field' }
    vi.mocked(submitEdgeConfiguration).mockRejectedValueOnce(
      createApiError(400, 'HTTP 400', { errorMetadata })
    )

    const { result } = renderHook(() => useObjectConfigUpload('edge1'))

    await act(async () => {
      await result.current.submit('test: true')
    })

    expect(result.current.state).toEqual({
      status: 'error',
      message: 'Invalid field',
      errorMetadata,
    })
  })
})
