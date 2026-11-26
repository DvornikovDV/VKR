import { useState, useCallback, useRef, useEffect } from 'react'
import {
  submitEdgeConfiguration,
  getEdgeConfigurationOperation,
  type EdgeConfigurationOperationResponse,
} from '@/shared/api/edgeServers'
import { isApiError, type ApiError } from '@/shared/api/client'

export type UploadState =
  | { status: 'idle' }
  | { status: 'submitting' }
  | { status: 'polling'; operationId: string }
  | { status: 'success'; revision: number }
  | { status: 'error'; message: string; errorMetadata?: Record<string, unknown> | null }

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function extractApiUploadError(
  error: ApiError,
): { message: string; errorMetadata: Record<string, unknown> | null } {
  const body = isRecord(error.body) ? error.body : null
  const errorMetadata = body && isRecord(body.errorMetadata) ? body.errorMetadata : null
  const metadataMessage = errorMetadata && typeof errorMetadata.message === 'string'
    ? errorMetadata.message
    : null
  const bodyError = body && typeof body.error === 'string' ? body.error : null

  return {
    message: metadataMessage ?? bodyError ?? error.message,
    errorMetadata,
  }
}

export function useObjectConfigUpload(edgeId: string) {
  const [state, setState] = useState<UploadState>({ status: 'idle' })
  const abortControllerRef = useRef<AbortController | null>(null)

  const pollRef = useRef<((operationId: string, signal: AbortSignal) => Promise<void>) | null>(null)

  const handleOperationResponse = useCallback(
    (response: EdgeConfigurationOperationResponse, signal: AbortSignal) => {
      if (
        response.status === 'applied' ||
        response.status === 'delivery_pending' 
      ) {
        setState({ status: 'success', revision: response.revision })
        return
      }

      if (response.status === 'validation_failed' || response.status === 'delivery_failed') {
        const msg = typeof response.errorMetadata?.message === 'string'
          ? response.errorMetadata.message
          : 'Validation or delivery failed'
        setState({
          status: 'error',
          message: msg,
          errorMetadata: response.errorMetadata,
        })
        return
      }

      if (response.status === 'validating') {
        setState({ status: 'polling', operationId: response.operationId })
        if (pollRef.current) {
          pollRef.current(response.operationId, signal)
        }
      }
    },
    [],
  )

  const handleOperationResponseRef = useRef(handleOperationResponse)
  handleOperationResponseRef.current = handleOperationResponse

  const stablePoll = useCallback(
    async function doPoll(operationId: string, signal: AbortSignal) {
      try {
        await new Promise((resolve) => setTimeout(resolve, 1000))
        if (signal.aborted) return

        const response = await getEdgeConfigurationOperation(edgeId, operationId)
        if (signal.aborted) return

        if (response.status === 'validating') {
          doPoll(operationId, signal)
        } else {
          handleOperationResponseRef.current(response, signal)
        }
      } catch (error) {
        if (signal.aborted) return

        if (isApiError(error)) {
          const { message, errorMetadata } = extractApiUploadError(error)

          setState({
            status: 'error',
            message,
            errorMetadata,
          })
        } else {
          setState({
            status: 'error',
            message: error instanceof Error ? error.message : 'Polling error occurred',
          })
        }
      }
    },
    [edgeId],
  )
  pollRef.current = stablePoll

    const submit = useCallback(
      async (yamlPayload: string) => {
        if (abortControllerRef.current) {
          abortControllerRef.current.abort()
        }
        const abortController = new AbortController()
        abortControllerRef.current = abortController

        setState({ status: 'submitting' })

        const idempotencyKey = crypto.randomUUID()

        try {
          const response = await submitEdgeConfiguration(edgeId, yamlPayload, idempotencyKey)

          if (abortController.signal.aborted) return

          handleOperationResponseRef.current(response, abortController.signal)
        } catch (error) {
          if (abortController.signal.aborted) return

          if (isApiError(error)) {
            const { message, errorMetadata } = extractApiUploadError(error)

            setState({
              status: 'error',
              message,
              errorMetadata,
            })
          } else {
            setState({
              status: 'error',
              message: error instanceof Error ? error.message : 'Unknown error occurred',
            })
          }
        }
      },
      [edgeId],
    )

    const reset = useCallback(() => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort()
        abortControllerRef.current = null
      }
      setState({ status: 'idle' })
    }, [])

    useEffect(() => {
      return () => {
        if (abortControllerRef.current) {
          abortControllerRef.current.abort()
        }
      }
    }, [])


    return { state, submit, reset }
  }
