import { Suspense, lazy } from 'react'
import { type RouteObject } from 'react-router-dom'
import { renderLazyRoute } from '@/app/lazyRoute'
import { AdminHubLayout } from '@/features/admin-hub/AdminHubLayout'
import { ruUiText } from '@/shared/i18n'

const DiagramGalleryPage = lazy(async () => {
  const module = await import('@/features/admin-hub/pages/DiagramGalleryPage')
  return { default: module.DiagramGalleryPage }
})

const ObjectFleetPage = lazy(async () => {
  const module = await import('@/features/admin-hub/pages/ObjectFleetPage')
  return { default: module.ObjectFleetPage }
})

const OverviewPage = lazy(async () => {
  const module = await import('@/features/admin-hub/pages/OverviewPage')
  return { default: module.OverviewPage }
})

const UserManagementPage = lazy(async () => {
  const module = await import('@/features/admin-hub/pages/UserManagementPage')
  return { default: module.UserManagementPage }
})

const ReducedConstructorPage = lazy(async () => {
  const module = await import('@/features/admin-hub/pages/ReducedConstructorPage')
  return { default: module.ReducedConstructorPage }
})

const adminHubPlaceholderElement = (
  <div
    style={{
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      height: '100svh',
      gap: '0.75rem',
      fontFamily: 'Inter, sans-serif',
    }}
  >
    <span style={{ fontSize: '2rem' }}>*</span>
    <h2 style={{ margin: 0, fontSize: '1rem', color: '#e2e8f0' }}>{ruUiText.navigation.adminHub}</h2>
    <p style={{ margin: 0, fontSize: '0.8125rem', color: '#64748b' }}>
      Раздел подключается на следующем этапе.
    </p>
  </div>
)

export const adminHubRouteChildren: RouteObject[] = [
  {
    element: <AdminHubLayout />,
    children: [
      {
        index: true,
        element: renderLazyRoute(OverviewPage, 'Загрузка обзора...'),
      },
      {
        path: 'objects',
        element: renderLazyRoute(ObjectFleetPage, 'Загрузка объектов...'),
      },
      {
        path: 'users',
        element: renderLazyRoute(UserManagementPage, 'Загрузка пользователей...'),
      },
      {
        path: 'diagrams',
        element: renderLazyRoute(DiagramGalleryPage, 'Загрузка мнемосхем...'),
      },
      {
        path: 'editor/:id',
        element: (
          <Suspense
            fallback={
              <div className="flex min-h-[18rem] flex-1 items-center justify-center rounded-lg border border-dashed border-[var(--color-surface-border)] text-sm text-[#94a3b8]">
                Загрузка конструктора...
              </div>
            }
          >
            <ReducedConstructorPage />
          </Suspense>
        ),
      },
      {
        path: '*',
        element: adminHubPlaceholderElement,
      },
    ],
  },
]
