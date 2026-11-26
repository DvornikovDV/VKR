import { useState, useCallback, useRef, useEffect } from 'react'
import {
  submitEdgeConfiguration,
  type EdgeConfigurationOperationResponse,
} from '@/shared/api/edgeServers'
import { createApiError, isApiError } from '@/shared/api/client'
import { getErrorDisplayMessage } from '@/shared/api/errorMessages'

const DEFAULT_UPLOAD_ERROR_MESSAGE = 'Не удалось применить конфигурацию.'

export type UploadState =
  | { status: 'idle' }
  | { status: 'submitting' }
  /** @deprecated Kept for compile-time compatibility with ObjectConfigModal; submit validates synchronously. */
  | { status: 'polling'; operationId: string }
  | { status: 'success'; revision: number }
  | { status: 'error'; message: string; errorMetadata?: Record<string, unknown> | null }

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readOptionalErrorMetadata(body: unknown): Record<string, unknown> | null {
  if (!isRecord(body)) {
    return null
  }
  return isRecord(body.errorMetadata) ? body.errorMetadata : null
}

function resolveOperationFailureMessage(response: EdgeConfigurationOperationResponse): string {
  const metadata = isRecord(response.errorMetadata) ? response.errorMetadata : null
  const code = metadata && typeof metadata.code === 'string' ? metadata.code : null
  if (code) {
    const mapped = getErrorDisplayMessage(createApiError(400, code, { code }), DEFAULT_UPLOAD_ERROR_MESSAGE)
    if (mapped) {
      return mapped
    }
  }
  return DEFAULT_UPLOAD_ERROR_MESSAGE
}

export function useObjectConfigUpload(edgeId: string) {
  const [state, setState] = useState<UploadState>({ status: 'idle' })
  const abortControllerRef = useRef<AbortController | null>(null)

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

        if (response.status === 'applied' || response.status === 'delivery_pending') {
          setState({ status: 'success', revision: response.revision })
          return
        }

        setState({
          status: 'error',
          message: resolveOperationFailureMessage(response),
          errorMetadata: response.errorMetadata ?? null,
        })
      } catch (error) {
        if (abortController.signal.aborted) return

        const message = getErrorDisplayMessage(error, DEFAULT_UPLOAD_ERROR_MESSAGE)
        if (isApiError(error)) {
          setState({
            status: 'error',
            message,
            errorMetadata: readOptionalErrorMetadata(error.body),
          })
          return
        }

        setState({
          status: 'error',
          message,
        })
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
