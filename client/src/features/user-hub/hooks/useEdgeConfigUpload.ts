import { useState, useCallback, useRef, useEffect } from 'react'
import {
  submitEdgeConfiguration,
  getEdgeConfigurationOperation,
  type EdgeConfigurationOperationResponse,
} from '@/shared/api/edgeServers'
import { isApiError } from '@/shared/api/client'

export type UploadState =
  | { status: 'idle' }
  | { status: 'submitting' }
  | { status: 'polling'; operationId: string }
  | { status: 'success'; revision: number }
  | { status: 'error'; message: string; errorMetadata?: Record<string, unknown> | null }

export function useEdgeConfigUpload(edgeId: string) {
  const [state, setState] = useState<UploadState>({ status: 'idle' })
  const abortControllerRef = useRef<AbortController | null>(null)

    const poll = useCallback(
      async (operationId: string, signal: AbortSignal) => {
        try {
          await new Promise((resolve) => setTimeout(resolve, 1000))
          if (signal.aborted) return

          const response = await getEdgeConfigurationOperation(edgeId, operationId)
          if (signal.aborted) return

          if (response.status === 'validating') {
            poll(operationId, signal)
          } else {
            handleOperationResponse(response, signal)
          }
        } catch (error) {
          if (signal.aborted) return

          if (isApiError(error)) {
            const body = error.body as any
            const errorMetadata = body?.errorMetadata ?? null
            const message = errorMetadata?.message ?? body?.error ?? error.message
            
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
      [edgeId], // Note: we'll use a ref or just rely on the latest scope, but to be clean, let's just inline handleOperationResponse logic. Wait, better yet, define handleOperationResponse as a normal function inside the component render body, since we only need it for the current render.
    )

    // Using a ref to avoid stale closures in setTimeout, though signal prevents most issues
    const pollRef = useRef(poll)
    pollRef.current = poll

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
          const msg = (response.errorMetadata as any)?.message ?? 'Validation or delivery failed'
          setState({
            status: 'error',
            message: msg,
            errorMetadata: response.errorMetadata,
          })
          return
        }

        if (response.status === 'validating') {
          setState({ status: 'polling', operationId: response.operationId })
          pollRef.current(response.operationId, signal)
        }
      },
      [],
    )

    const handleOperationResponseRef = useRef(handleOperationResponse)
    handleOperationResponseRef.current = handleOperationResponse

    // Redefine poll to use the ref for handleOperationResponse to break circular dependency
    const stablePoll = useCallback(
      async (operationId: string, signal: AbortSignal) => {
        try {
          await new Promise((resolve) => setTimeout(resolve, 1000))
          if (signal.aborted) return

          const response = await getEdgeConfigurationOperation(edgeId, operationId)
          if (signal.aborted) return

          if (response.status === 'validating') {
            stablePoll(operationId, signal)
          } else {
            handleOperationResponseRef.current(response, signal)
          }
        } catch (error) {
          if (signal.aborted) return

          if (isApiError(error)) {
            const body = error.body as any
            const errorMetadata = body?.errorMetadata ?? null
            const message = errorMetadata?.message ?? body?.error ?? error.message
            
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
            const body = error.body as any
            const errorMetadata = body?.errorMetadata ?? null
            const message = errorMetadata?.message ?? body?.error ?? error.message
            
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
