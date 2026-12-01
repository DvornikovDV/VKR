import type { ReactNode } from 'react'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'

import { AdminHubLayout } from '@/features/admin-hub/AdminHubLayout'
import { UserHubLayout } from '@/features/user-hub/UserHubLayout'
import { useAuthStore, type Session } from '@/shared/store/useAuthStore'

const FLAT_NAV_LABELS = ['Мнемосхемы', 'Объекты', 'Профиль'] as const
const DISPATCH_LABEL = 'Диспетчеризация'
const DISPATCH_DASHBOARD_LABEL = 'Дашборд'
const ACTIVE_CHECK_LABELS = [...FLAT_NAV_LABELS, DISPATCH_DASHBOARD_LABEL] as const
const ADMIN_NAV_LABELS = ['Обзор', 'Объекты', 'Пользователи', 'Мнемосхемы'] as const
const COLLAPSE_LABEL = 'Свернуть панель навигации'
const EXPAND_LABEL = 'Развернуть панель навигации'

const userSession: Session = {
  id: 'user-1',
  email: 'user@example.com',
  role: 'USER',
  tier: 'FREE',
  accessToken: 'token',
}

const adminSession: Session = {
  id: 'admin-1',
  email: 'admin@example.com',
  role: 'ADMIN',
  tier: 'PRO',
  accessToken: 'admin-token',
}

function mountHub(
  basePath: '/hub' | '/admin',
  element: ReactNode,
  childPaths: string[],
  initialEntry: string = basePath,
) {
  const router = createMemoryRouter(
    [
      {
        path: '/login',
        element: <div data-testid="login-page">login</div>,
      },
      {
        path: basePath,
        element,
        children: [
          { index: true, element: <div data-testid="hub-page">index</div> },
          ...childPaths.map((path) => ({
            path,
            element: <div data-testid="hub-page">{path}</div>,
          })),
        ],
      },
    ],
    { initialEntries: [initialEntry] },
  )

  const renderResult = render(<RouterProvider router={router} />)
  return { router, ...renderResult }
}

function mountUserHub(initialEntry = '/hub') {
  return mountHub(
    '/hub',
    <UserHubLayout />,
    ['dispatch/*', 'edge', 'profile', 'editor/:id', '*'],
    initialEntry,
  )
}

function mountAdminHub(initialEntry = '/admin') {
  return mountHub('/admin', <AdminHubLayout />, ['edge', 'users', 'diagrams'], initialEntry)
}

describe('UserHubLayout desktop sidebar collapse', () => {
  beforeEach(() => {
    act(() => {
      useAuthStore.setState({ session: null, isAuthenticated: false })
      useAuthStore.getState().setSession(userSession)
    })
  })

  it('toggles between expanded sidebar and collapsed icon rail while preserving focus and accessibility', async () => {
    const user = userEvent.setup()
    mountUserHub('/hub')

    // Default expanded presentation
    expect(screen.getByText('Кабинет')).toBeInTheDocument()

    const toggleButton = screen.getByRole('button', { name: COLLAPSE_LABEL })
    expect(toggleButton).toHaveAttribute('type', 'button')
    expect(toggleButton).toHaveAttribute('aria-expanded', 'true')
    expect(toggleButton).toHaveAttribute('aria-controls', 'app-sidebar')
    expect(toggleButton).toHaveAttribute('title', COLLAPSE_LABEL)

    for (const label of FLAT_NAV_LABELS) {
      expect(screen.getByRole('link', { name: label })).toBeInTheDocument()
      expect(screen.getByText(label)).toBeInTheDocument()
    }
    expect(screen.queryByRole('link', { name: DISPATCH_LABEL })).not.toBeInTheDocument()
    const expandedDispatchButton = screen.getByRole('button', { name: DISPATCH_LABEL })
    expect(expandedDispatchButton).toHaveAttribute('type', 'button')
    expect(expandedDispatchButton).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByText(DISPATCH_LABEL)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Мнемосхемы' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByText(userSession.email)).toBeInTheDocument()
    expect(screen.getByText('Пользователь · Бесплатный')).toBeInTheDocument()

    const expandedLogout = screen.getByRole('button', { name: 'Выйти' })
    expect(expandedLogout).toHaveAttribute('id', 'btn-logout')
    expect(screen.getByText('Выйти')).toBeInTheDocument()

    // Collapse to icon rail
    await user.click(toggleButton)

    const collapsedToggle = screen.getByRole('button', { name: EXPAND_LABEL })
    expect(collapsedToggle).toBe(toggleButton)
    expect(collapsedToggle).toHaveFocus()
    expect(collapsedToggle).toHaveAttribute('type', 'button')
    expect(collapsedToggle).toHaveAttribute('aria-expanded', 'false')
    expect(collapsedToggle).toHaveAttribute('aria-controls', 'app-sidebar')
    expect(collapsedToggle).toHaveAttribute('title', EXPAND_LABEL)

    expect(screen.queryByText('Кабинет')).not.toBeInTheDocument()
    for (const label of FLAT_NAV_LABELS) {
      expect(screen.queryByText(label)).not.toBeInTheDocument()
      const link = screen.getByRole('link', { name: label })
      expect(link).toHaveAttribute('aria-label', label)
      expect(link).toHaveAttribute('title', label)
    }
    expect(screen.queryByText(DISPATCH_LABEL)).not.toBeInTheDocument()
    const collapsedDispatchButton = screen.getByRole('button', { name: DISPATCH_LABEL })
    expect(collapsedDispatchButton).toHaveAttribute('aria-label', DISPATCH_LABEL)
    expect(collapsedDispatchButton).toHaveAttribute('title', DISPATCH_LABEL)
    expect(collapsedDispatchButton).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('link', { name: 'Мнемосхемы' })).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByText(userSession.email)).not.toBeInTheDocument()
    expect(screen.queryByText('Пользователь · Бесплатный')).not.toBeInTheDocument()

    expect(screen.queryByText('Выйти')).not.toBeInTheDocument()
    const collapsedLogout = screen.getByRole('button', { name: 'Выйти' })
    expect(collapsedLogout).toHaveAttribute('id', 'btn-logout')
    expect(collapsedLogout).toHaveAttribute('aria-label', 'Выйти')
    expect(collapsedLogout).toHaveAttribute('title', 'Выйти')
    expect(collapsedLogout).toHaveTextContent('')

    // Expand back to full sidebar
    await user.click(collapsedToggle)

    const reExpandedToggle = screen.getByRole('button', { name: COLLAPSE_LABEL })
    expect(reExpandedToggle).toBe(toggleButton)
    expect(reExpandedToggle).toHaveFocus()
    expect(reExpandedToggle).toHaveAttribute('aria-expanded', 'true')
    expect(reExpandedToggle).toHaveAttribute('title', COLLAPSE_LABEL)

    expect(screen.getByText('Кабинет')).toBeInTheDocument()
    for (const label of FLAT_NAV_LABELS) {
      expect(screen.getByRole('link', { name: label })).toBeInTheDocument()
      expect(screen.getByText(label)).toBeInTheDocument()
    }
    expect(screen.getByRole('button', { name: DISPATCH_LABEL })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByText(DISPATCH_LABEL)).toBeInTheDocument()
    expect(screen.getByText(userSession.email)).toBeInTheDocument()
    expect(screen.getByText('Пользователь · Бесплатный')).toBeInTheDocument()
    expect(screen.getByText('Выйти')).toBeInTheDocument()
  })

  // Post-implementation behavioral check (T007): route/query and mounted collapse-state retention
  it('preserves pathname and search on toggle and retains collapsed state and aria-current across /hub/* navigation', async () => {
    const user = userEvent.setup()
    const { router } = mountUserHub('/hub/dispatch/dashboard?diagramId=d1&edgeId=e1')

    const expectActiveHubLink = (activeLabel: (typeof ACTIVE_CHECK_LABELS)[number]) => {
      for (const label of ACTIVE_CHECK_LABELS) {
        const link = screen.getByRole('link', { name: label })
        if (label === activeLabel) {
          expect(link).toHaveAttribute('aria-current', 'page')
        } else {
          expect(link).not.toHaveAttribute('aria-current')
        }
      }
    }

    expect(router.state.location.pathname).toBe('/hub/dispatch/dashboard')
    expect(router.state.location.search).toBe('?diagramId=d1&edgeId=e1')
    expect(screen.getByRole('button', { name: DISPATCH_LABEL })).toHaveAttribute('aria-expanded', 'true')
    expectActiveHubLink(DISPATCH_DASHBOARD_LABEL)

    // Toggling collapse and expand on parameterized /hub/* route keeps pathname and search intact
    await user.click(screen.getByRole('button', { name: COLLAPSE_LABEL }))
    expect(screen.getByRole('button', { name: EXPAND_LABEL })).toHaveAttribute('aria-expanded', 'false')
    expect(router.state.location.pathname).toBe('/hub/dispatch/dashboard')
    expect(router.state.location.search).toBe('?diagramId=d1&edgeId=e1')
    const railDispatchButton = screen.getByRole('button', { name: DISPATCH_LABEL })
    expect(railDispatchButton).toHaveAttribute('aria-expanded', 'true')
    expect(railDispatchButton).toHaveAttribute('aria-label', DISPATCH_LABEL)
    expect(railDispatchButton).toHaveAttribute('title', DISPATCH_LABEL)
    const railDashboardLink = screen.getByRole('link', { name: DISPATCH_DASHBOARD_LABEL })
    expect(railDashboardLink).toHaveAttribute('aria-label', DISPATCH_DASHBOARD_LABEL)
    expect(railDashboardLink).toHaveAttribute('title', DISPATCH_DASHBOARD_LABEL)
    expect(screen.queryByText(DISPATCH_DASHBOARD_LABEL)).not.toBeInTheDocument()
    expectActiveHubLink(DISPATCH_DASHBOARD_LABEL)

    await user.click(screen.getByRole('button', { name: EXPAND_LABEL }))
    expect(screen.getByRole('button', { name: COLLAPSE_LABEL })).toHaveAttribute('aria-expanded', 'true')
    expect(router.state.location.pathname).toBe('/hub/dispatch/dashboard')
    expect(router.state.location.search).toBe('?diagramId=d1&edgeId=e1')
    expect(screen.getByRole('button', { name: DISPATCH_LABEL })).toHaveAttribute('aria-expanded', 'true')

    // Navigating across /hub/* routes while collapsed preserves mounted collapse state and updates aria-current
    await user.click(screen.getByRole('button', { name: COLLAPSE_LABEL }))

    for (const [label, expectedPath] of [
      ['Объекты', '/hub/edge'],
      ['Профиль', '/hub/profile'],
      ['Мнемосхемы', '/hub'],
    ] as const) {
      await user.click(screen.getByRole('link', { name: label }))
      expect(router.state.location.pathname).toBe(expectedPath)
      expect(screen.getByRole('button', { name: EXPAND_LABEL })).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByText('Кабинет')).not.toBeInTheDocument()
      expectActiveHubLink(label)
    }

    // Expanding and navigating back into Dispatch via child link preserves expanded state
    await user.click(screen.getByRole('button', { name: EXPAND_LABEL }))
    await user.click(screen.getByRole('link', { name: DISPATCH_DASHBOARD_LABEL }))
    expect(router.state.location.pathname).toBe('/hub/dispatch/dashboard')
    expect(screen.getByRole('button', { name: COLLAPSE_LABEL })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Кабинет')).toBeInTheDocument()
    expectActiveHubLink(DISPATCH_DASHBOARD_LABEL)
  })

  // Post-implementation behavioral check (T008): collapsed sign-out clears session and redirects to /login
  it('clears auth session and redirects to /login when activating #btn-logout while collapsed', async () => {
    const user = userEvent.setup()
    const { router } = mountUserHub('/hub')

    await user.click(screen.getByRole('button', { name: COLLAPSE_LABEL }))
    expect(screen.getByRole('button', { name: EXPAND_LABEL })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Выйти')).not.toBeInTheDocument()

    const collapsedLogout = screen.getByRole('button', { name: 'Выйти' })
    expect(collapsedLogout).toHaveAttribute('id', 'btn-logout')

    await user.click(collapsedLogout)

    expect(useAuthStore.getState().session).toBeNull()
    expect(useAuthStore.getState().isAuthenticated).toBe(false)
    expect(router.state.location.pathname).toBe('/login')
    expect(screen.getByTestId('login-page')).toBeInTheDocument()
  })
})

// Post-implementation non-regression isolation check (T009): AdminHubLayout opts out of desktop collapse
describe('AdminHubLayout desktop sidebar collapse isolation', () => {
  beforeEach(() => {
    act(() => {
      useAuthStore.setState({ session: null, isAuthenticated: false })
      useAuthStore.getState().setSession(adminSession)
    })
  })

  it('renders without desktop collapse/expand buttons while retaining Admin navigation', () => {
    const { container } = mountAdminHub('/admin')

    expect(screen.queryByRole('button', { name: COLLAPSE_LABEL })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: EXPAND_LABEL })).not.toBeInTheDocument()
    expect(container.querySelector('[data-desktop-sidebar]')).toBeNull()

    expect(screen.getAllByText('Администрирование').length).toBeGreaterThanOrEqual(1)
    for (const label of ADMIN_NAV_LABELS) {
      expect(screen.getByRole('link', { name: label })).toBeInTheDocument()
      expect(screen.getByText(label)).toBeInTheDocument()
    }
    expect(screen.getByRole('link', { name: 'Обзор' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByText(adminSession.email)).toBeInTheDocument()
    expect(screen.getByText('Администратор · PRO')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Выйти' })).toBeInTheDocument()
  })
})
