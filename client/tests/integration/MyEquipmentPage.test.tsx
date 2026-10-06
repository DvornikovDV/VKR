import { act, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { http, HttpResponse } from 'msw'
import { userHubRouteChildren } from '@/app/userHubRoutes'
import { ProtectedRoute } from '@/shared/components/ProtectedRoute'
import { useAuthStore, type Session } from '@/shared/store/useAuthStore'
import { useTelemetryStore } from '@/shared/store/useTelemetryStore'
import { server } from '../mocks/server'
import {
  createUserEdgeConsumerFixtures,
  createUserEdgeConsumerHandlers,
} from '../mocks/handlers'

const userSession: Session = {
  id: 'user-1',
  email: 'user@example.com',
  role: 'USER',
  tier: 'PRO',
  accessToken: 'user-token',
}

function mount(path: string) {
  const router = createMemoryRouter(
    [
      {
        path: '/login',
        element: <div data-testid="login-page">Login</div>,
      },
      {
        path: '/hub',
        element: <ProtectedRoute requiredRole="USER" />,
        children: userHubRouteChildren,
      },
    ],
    { initialEntries: [path] },
  )

  render(<RouterProvider router={router} />)
  return router
}

beforeEach(() => {
  act(() => {
    useAuthStore.setState({ session: null, isAuthenticated: false })
    useAuthStore.getState().setSession(userSession)
    useTelemetryStore.setState({
      isConnected: false,
      edgeStatusById: {},
      latestValues: {},
      subscribedEdgeId: null,
      subscribedDiagramId: null,
      reconnectAttempt: 0,
      nextRetryDelayMs: null,
    })
  })
})

describe('MyEquipmentPage route wiring (T034)', () => {
  it('resolves /hub/edge to equipment page content instead of placeholder fallback', async () => {
    server.use(
      http.get('/api/edge-servers', () =>
        HttpResponse.json({
          status: 'success',
          data: [
            {
              _id: 'edge-a',
              name: 'Boiler Edge A',
              lifecycleState: 'Active',
              availability: { online: true, lastSeenAt: '2026-03-29T08:00:00.000Z' },
            },
          ],
        }),
      ),
    )

    mount('/hub/edge')

    expect(await screen.findByRole('heading', { name: 'Объекты' })).toBeInTheDocument()
    expect(screen.queryByText('User Hub - Page (Phase 4-8)')).not.toBeInTheDocument()
  })
})

describe('MyEquipmentPage assigned-edge readiness view (T033/T047)', () => {
  it('renders assigned edges with canonical lifecycle, availability, and last-seen values including blocked assignments', async () => {
    const fixtures = createUserEdgeConsumerFixtures({
      assignedEdges: [
        {
          _id: 'edge-online',
          name: 'Pump Edge B',
          lifecycleState: 'Active',
          availability: { online: true, lastSeenAt: '2026-03-29T10:15:00.000Z' },
        },
        {
          _id: 'edge-offline',
          name: 'Valve Edge C',
          lifecycleState: 'Active',
          availability: { online: false, lastSeenAt: '2026-03-28T22:05:00.000Z' },
        },
        {
          _id: 'edge-blocked',
          name: 'Blocked Edge D',
          lifecycleState: 'Blocked',
          availability: { online: false, lastSeenAt: '2026-03-28T21:45:00.000Z' },
        },
      ],
    })
    server.use(...createUserEdgeConsumerHandlers(fixtures))

    mount('/hub/edge')

    expect(await screen.findByText('Pump Edge B')).toBeInTheDocument()
    expect(screen.getByText('Valve Edge C')).toBeInTheDocument()
    expect(screen.getByText('Blocked Edge D')).toBeInTheDocument()
    expect(screen.getAllByText('Активен').length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText('Заблокирован').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('В сети').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('Не в сети').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('2026-03-29 10:15 UTC')).toBeInTheDocument()
    expect(screen.getByText('2026-03-28 22:05 UTC')).toBeInTheDocument()
    expect(screen.getByText('2026-03-28 21:45 UTC')).toBeInTheDocument()
  })

  it('renders canonical lifecycle and availability rows for assigned blocked edges on /hub/edge', async () => {
    server.use(
      http.get('/api/edge-servers', () =>
        HttpResponse.json({
          status: 'success',
          data: [
            {
              _id: 'edge-active',
              name: 'Active Edge',
              lifecycleState: 'Active',
              availability: { online: true, lastSeenAt: '2026-04-19T10:00:00.000Z' },
            },
            {
              _id: 'edge-blocked',
              name: 'Blocked Edge',
              lifecycleState: 'Blocked',
              availability: { online: false, lastSeenAt: '2026-04-19T09:30:00.000Z' },
            },
          ],
        }),
      ),
    )

    mount('/hub/edge')

    const blockedCard = (await screen.findByText('Blocked Edge')).closest('article')
    expect(blockedCard).not.toBeNull()

    const card = within(blockedCard as HTMLElement)
    expect(card.getByText('Состояние')).toBeInTheDocument()
    expect(card.getAllByText('Заблокирован')).toHaveLength(2)
    expect(card.getByText('Доступность')).toBeInTheDocument()
    expect(card.getAllByText('Не в сети')).toHaveLength(2)
    expect(card.getByText('Последний сигнал')).toBeInTheDocument()
    expect(card.getByText('2026-04-19 09:30 UTC')).toBeInTheDocument()
  })
})
