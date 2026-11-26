import { Suspense, type ComponentType, type LazyExoticComponent } from 'react'
import { RoutePendingState } from '@/app/RoutePendingState'

export function renderLazyRoute(
  LazyComponent: LazyExoticComponent<ComponentType>,
  label = 'Loading page...',
) {
  return (
    <Suspense fallback={<RoutePendingState label={label} />}>
      <LazyComponent />
    </Suspense>
  )
}
