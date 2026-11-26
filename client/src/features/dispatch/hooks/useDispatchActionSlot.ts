import { createContext, useContext, useEffect } from 'react'
import type {
  DispatchActionSlotApi,
  DispatchActionSlotRegistration,
} from '@/features/dispatch/model/types'

export interface DispatchActionSlotRecord extends DispatchActionSlotRegistration {
  registrationId: number
}

export interface DispatchActionSlotContextValue extends DispatchActionSlotApi {
  registrations: DispatchActionSlotRecord[]
  api: DispatchActionSlotApi
}

export const DispatchActionSlotContext = createContext<DispatchActionSlotContextValue | null>(null)

export function useDispatchActionSlot(): DispatchActionSlotApi {
  const value = useContext(DispatchActionSlotContext)

  if (!value) {
    throw new Error('useDispatchActionSlot must be used inside DispatchActionSlotProvider.')
  }

  return value.api
}

export function useRegisterDispatchActionSlot(
  registration: DispatchActionSlotRegistration | null,
): void {
  const actionSlot = useDispatchActionSlot()

  useEffect(() => {
    if (!registration) {
      return undefined
    }

    return actionSlot.register(registration)
  }, [actionSlot, registration])
}
