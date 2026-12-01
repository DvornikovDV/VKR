import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { createMemoryRouter, Navigate, RouterProvider, useLocation } from 'react-router-dom'

import { LegacyDashboardRedirect } from '@/app/LegacyDashboardRedirect'
import { DISPATCH_DEFAULT_PATH, DISPATCH_TAB_ROUTES } from '@/features/dispatch/model/routes'
import { UserHubLayout } from '@/features/user-hub/UserHubLayout'
import { useAuthStore, type Session } from '@/shared/store/useAuthStore'

const COLLAPSE_LABEL = 'Свернуть панель навигации'
const EXPAND_LABEL = 'Развернуть панель навигации'
const DISPATCH_LABEL = 'Диспетчеризация'
const EXPECTED_CHILD_LABELS = DISPATCH_TAB_ROUTES.map((route) => route.label)

const userSession: Session = {
  id: 'user-1',
  email: 'user@example.com',
  role: 'USER',
  tier: 'FREE',
  accessToken: 'token',
}

function DispatchIndexRedirect() {
  const location = useLocation()

  return (
    <Navigate
      to={{
        pathname: DISPATCH_DEFAULT_PATH,
        search: location.search,
      }}
      replace
    />
  )
}

function mountUserHub(initialEntry = '/hub') {
  const router = createMemoryRouter(
    [
      {
        path: '/login',
        element: <div data-testid="login-page">login</div>,
      },
      {
        path: '/hub',
        element: <UserHubLayout />,
        children: [
          { index: true, element: <div data-testid="hub-index">index</div> },
          { path: 'editor/:id', element: <div data-testid="hub-editor">editor</div> },
          { path: 'edge', element: <div data-testid="hub-edge">edge</div> },
          { path: 'profile', element: <div data-testid="hub-profile">profile</div> },
          { path: 'dashboard', element: <LegacyDashboardRedirect /> },
          {
            path: 'dispatch',
            children: [
              { index: true, element: <DispatchIndexRedirect /> },
              { path: ':tab', element: <div data-testid="hub-dispatch">dispatch</div> },
            ],
          },
          { path: '*', element: <div data-testid="hub-fallback">fallback</div> },
        ],
      },
    ],
    { initialEntries: [initialEntry] },
  )

  const renderResult = render(<RouterProvider router={router} />)
  return { router, ...renderResult }
}

function getControlledSubmenu(button: HTMLElement): HTMLElement | null {
  const controlsId = button.getAttribute('aria-controls')
  expect(controlsId).toBeTruthy()
  return controlsId ? document.getElementById(controlsId) : null
}

function expectChildLinksUnmounted(button: HTMLElement) {
  expect(getControlledSubmenu(button)).toBeNull()
  for (const label of EXPECTED_CHILD_LABELS) {
    expect(screen.queryByRole('link', { name: label })).not.toBeInTheDocument()
  }
}

function expectCanonicalChildLinks(button: HTMLElement, isRailCollapsed: boolean) {
  const submenu = getControlledSubmenu(button)
  expect(submenu).not.toBeNull()

  const links = within(submenu!).getAllByRole('link')
  expect(links).toHaveLength(DISPATCH_TAB_ROUTES.length)

  DISPATCH_TAB_ROUTES.forEach((route, index) => {
    const link = links[index]
    expect(link).toHaveAccessibleName(route.label)
    if (isRailCollapsed) {
      expect(screen.queryByText(route.label)).not.toBeInTheDocument()
      expect(link).toHaveAttribute('aria-label', route.label)
      expect(link).toHaveAttribute('title', route.label)
    } else {
      expect(within(link).getByText(route.label)).toBeInTheDocument()
    }
  })
}

describe('UserHubLayout Dispatch sidebar submenu (T001, T002, T003)', () => {
  beforeEach(() => {
    act(() => {
      useAuthStore.setState({ session: null, isAuthenticated: false })
      useAuthStore.getState().setSession(userSession)
    })
  })

  // T001
  it('defaults to closed outside Dispatch, toggles without losing focus or route, and navigates all child links in expanded and rail modes', async () => {
    const user = userEvent.setup()
    const { router } = mountUserHub('/hub')

    expect(screen.queryByRole('link', { name: DISPATCH_LABEL })).not.toBeInTheDocument()

    const dispatchButton = screen.getByRole('button', { name: DISPATCH_LABEL })
    expect(dispatchButton).toHaveAttribute('type', 'button')
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'false')
    expect(dispatchButton).not.toHaveAttribute('data-active', 'true')
    expectChildLinksUnmounted(dispatchButton)

    // Toggle open without navigation and preserve keyboard focus
    await user.click(dispatchButton)
    expect(screen.getByRole('button', { name: DISPATCH_LABEL })).toBe(dispatchButton)
    expect(dispatchButton).toHaveFocus()
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'true')
    expect(dispatchButton).not.toHaveAttribute('data-active', 'true')
    expect(router.state.location.pathname).toBe('/hub')
    expect(router.state.location.search).toBe('')
    expectCanonicalChildLinks(dispatchButton, false)

    // Toggle closed again without navigation and preserve keyboard focus
    await user.click(dispatchButton)
    expect(screen.getByRole('button', { name: DISPATCH_LABEL })).toBe(dispatchButton)
    expect(dispatchButton).toHaveFocus()
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'false')
    expect(router.state.location.pathname).toBe('/hub')
    expectChildLinksUnmounted(dispatchButton)

    // Re-open and navigate through all five child links in expanded sidebar
    await user.click(dispatchButton)
    for (const route of [
      DISPATCH_TAB_ROUTES[1],
      DISPATCH_TAB_ROUTES[2],
      DISPATCH_TAB_ROUTES[3],
      DISPATCH_TAB_ROUTES[4],
      DISPATCH_TAB_ROUTES[0],
    ]) {
      await user.click(screen.getByRole('link', { name: route.label }))
      expect(router.state.location.pathname).toBe(route.path)
      expect(dispatchButton).toHaveAttribute('aria-expanded', 'true')
      expect(dispatchButton).not.toHaveAttribute('data-active', 'true')

      for (const candidate of DISPATCH_TAB_ROUTES) {
        const childLink = screen.getByRole('link', { name: candidate.label })
        if (candidate.id === route.id) {
          expect(childLink).toHaveAttribute('aria-current', 'page')
        } else {
          expect(childLink).not.toHaveAttribute('aria-current')
        }
      }
    }

    // Switch primary sidebar to collapsed icon rail and keep the exact same button element
    await user.click(screen.getByRole('button', { name: COLLAPSE_LABEL }))
    expect(screen.getByRole('button', { name: EXPAND_LABEL })).toHaveAttribute('aria-expanded', 'false')

    const railDispatchButton = screen.getByRole('button', { name: DISPATCH_LABEL })
    expect(railDispatchButton).toBe(dispatchButton)
    expect(railDispatchButton).toHaveAttribute('aria-label', DISPATCH_LABEL)
    expect(railDispatchButton).toHaveAttribute('title', DISPATCH_LABEL)
    expect(screen.queryByText(DISPATCH_LABEL)).not.toBeInTheDocument()
    expect(railDispatchButton).toHaveAttribute('aria-expanded', 'true')
    expectCanonicalChildLinks(railDispatchButton, true)

    // Navigate child links in collapsed icon rail
    for (const route of [
      DISPATCH_TAB_ROUTES[1],
      DISPATCH_TAB_ROUTES[2],
      DISPATCH_TAB_ROUTES[3],
      DISPATCH_TAB_ROUTES[4],
      DISPATCH_TAB_ROUTES[0],
    ]) {
      await user.click(screen.getByRole('link', { name: route.label }))
      expect(router.state.location.pathname).toBe(route.path)
      expect(screen.getByRole('link', { name: route.label })).toHaveAttribute('aria-current', 'page')
    }

    // Toggle disclosure inside collapsed icon rail while retaining focus and route
    await user.click(railDispatchButton)
    expect(screen.getByRole('button', { name: DISPATCH_LABEL })).toBe(dispatchButton)
    expect(railDispatchButton).toHaveFocus()
    expect(railDispatchButton).toHaveAttribute('aria-expanded', 'false')
    expect(railDispatchButton).toHaveAttribute('data-active', 'true')
    expect(router.state.location.pathname).toBe(DISPATCH_DEFAULT_PATH)
    expectChildLinksUnmounted(railDispatchButton)

    await user.click(railDispatchButton)
    expect(screen.getByRole('button', { name: DISPATCH_LABEL })).toBe(dispatchButton)
    expect(railDispatchButton).toHaveFocus()
    expect(railDispatchButton).toHaveAttribute('aria-expanded', 'true')
    expect(railDispatchButton).not.toHaveAttribute('data-active', 'true')
    expectCanonicalChildLinks(railDispatchButton, true)
  })

  // T002 (auto-expand on direct /hub/dispatch, /hub/dashboard, and external entry + Variant A retention)
  it('auto-expands on direct /hub/dispatch entry and selects Dashboard', () => {
    const { router } = mountUserHub('/hub/dispatch')

    expect(router.state.location.pathname).toBe(DISPATCH_DEFAULT_PATH)

    const dispatchButton = screen.getByRole('button', { name: DISPATCH_LABEL })
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'true')
    expect(dispatchButton).not.toHaveAttribute('data-active', 'true')
    expectCanonicalChildLinks(dispatchButton, false)
    expect(screen.getByRole('link', { name: 'Дашборд' })).toHaveAttribute('aria-current', 'page')
  })

  it('auto-expands on legacy /hub/dashboard entry and preserves search across redirect', () => {
    const { router } = mountUserHub('/hub/dashboard?diagramId=diag-9&edgeId=edge-9')

    expect(router.state.location.pathname).toBe(DISPATCH_DEFAULT_PATH)
    expect(router.state.location.search).toBe('?diagramId=diag-9&edgeId=edge-9')

    const dispatchButton = screen.getByRole('button', { name: DISPATCH_LABEL })
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'true')
    expect(dispatchButton).not.toHaveAttribute('data-active', 'true')
    expect(screen.getByRole('link', { name: 'Дашборд' })).toHaveAttribute('aria-current', 'page')
  })

  it('retains manual disclosure across non-Dispatch /hub/* routes and auto-expands on external Dispatch entry', async () => {
    const user = userEvent.setup()
    const { router } = mountUserHub('/hub')

    const dispatchButton = screen.getByRole('button', { name: DISPATCH_LABEL })
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'false')

    // Variant A: manually open outside Dispatch, navigate between non-Dispatch routes -> stays open
    await user.click(dispatchButton)
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'true')

    await user.click(screen.getByRole('link', { name: 'Объекты' }))
    expect(router.state.location.pathname).toBe('/hub/edge')
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'true')

    // Manually close on non-Dispatch route, navigate to another non-Dispatch route -> stays closed
    await user.click(dispatchButton)
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'false')

    await user.click(screen.getByRole('link', { name: 'Профиль' }))
    expect(router.state.location.pathname).toBe('/hub/profile')
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'false')

    // External entry into Dispatch from non-Dispatch route -> auto-expands
    await act(async () => {
      await router.navigate('/hub/dispatch')
    })
    expect(router.state.location.pathname).toBe(DISPATCH_DEFAULT_PATH)
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'true')
    expect(dispatchButton).not.toHaveAttribute('data-active', 'true')
    expect(screen.getByRole('link', { name: 'Дашборд' })).toHaveAttribute('aria-current', 'page')
  })

  // T002 (manual collapse persistence + data-active="true")
  it('marks manually collapsed Dispatch parent data-active="true" and keeps it collapsed across query, subroute, and primary sidebar toggles', async () => {
    const user = userEvent.setup()
    const { router } = mountUserHub('/hub/dispatch/dashboard?diagramId=diag-1&edgeId=edge-1')

    const dispatchButton = screen.getByRole('button', { name: DISPATCH_LABEL })
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'true')
    expect(dispatchButton).not.toHaveAttribute('data-active', 'true')

    // Manually collapse while active on Dispatch route
    await user.click(dispatchButton)
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'false')
    expect(dispatchButton).toHaveAttribute('data-active', 'true')
    expectChildLinksUnmounted(dispatchButton)

    // Query parameter update does not re-expand
    await act(async () => {
      await router.navigate('/hub/dispatch/dashboard?diagramId=diag-2&edgeId=edge-2')
    })
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'false')
    expect(dispatchButton).toHaveAttribute('data-active', 'true')
    expectChildLinksUnmounted(dispatchButton)

    // Intra-Dispatch subroute transitions and /hub/dispatch redirect do not re-expand
    await act(async () => {
      await router.navigate('/hub/dispatch/trends?diagramId=diag-2&edgeId=edge-2')
    })
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'false')
    expect(dispatchButton).toHaveAttribute('data-active', 'true')
    expectChildLinksUnmounted(dispatchButton)

    await act(async () => {
      await router.navigate('/hub/dispatch?diagramId=diag-2&edgeId=edge-2')
    })
    expect(router.state.location.pathname).toBe(DISPATCH_DEFAULT_PATH)
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'false')
    expect(dispatchButton).toHaveAttribute('data-active', 'true')
    expectChildLinksUnmounted(dispatchButton)

    // Primary sidebar collapse and expand toggles do not re-expand
    await user.click(screen.getByRole('button', { name: COLLAPSE_LABEL }))
    expect(screen.getByRole('button', { name: EXPAND_LABEL })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('button', { name: DISPATCH_LABEL })).toBe(dispatchButton)
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'false')
    expect(dispatchButton).toHaveAttribute('data-active', 'true')
    expectChildLinksUnmounted(dispatchButton)

    await user.click(screen.getByRole('button', { name: EXPAND_LABEL }))
    expect(screen.getByRole('button', { name: COLLAPSE_LABEL })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: DISPATCH_LABEL })).toBe(dispatchButton)
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'false')
    expect(dispatchButton).toHaveAttribute('data-active', 'true')
    expectChildLinksUnmounted(dispatchButton)

    // Leaving Dispatch retains collapsed state (Variant A) and clears data-active
    await user.click(screen.getByRole('link', { name: 'Объекты' }))
    expect(router.state.location.pathname).toBe('/hub/edge')
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'false')
    expect(dispatchButton).not.toHaveAttribute('data-active', 'true')
    expectChildLinksUnmounted(dispatchButton)

    // Re-entering Dispatch externally auto-expands again
    await act(async () => {
      await router.navigate('/hub/dispatch/alarms')
    })
    expect(router.state.location.pathname).toBe('/hub/dispatch/alarms')
    expect(dispatchButton).toHaveAttribute('aria-expanded', 'true')
    expect(dispatchButton).not.toHaveAttribute('data-active', 'true')
    expect(screen.getByRole('link', { name: 'Аварии' })).toHaveAttribute('aria-current', 'page')
  })

  // T003 (query preservation inside /hub/dispatch/* and non-leakage outside Dispatch)
  it('preserves diagramId and edgeId on Dispatch child links and navigation across expanded and rail modes', async () => {
    const user = userEvent.setup()
    const { router } = mountUserHub(
      '/hub/dispatch/dashboard?diagramId=diag-1&edgeId=edge-a&extra=ignored',
    )

    for (const route of DISPATCH_TAB_ROUTES) {
      expect(screen.getByRole('link', { name: route.label })).toHaveAttribute(
        'href',
        `${route.path}?diagramId=diag-1&edgeId=edge-a`,
      )
    }

    await user.click(screen.getByRole('link', { name: 'Телеметрия' }))
    expect(router.state.location.pathname).toBe('/hub/dispatch/telemetry')
    expect(router.state.location.search).toBe('?diagramId=diag-1&edgeId=edge-a')

    await user.click(screen.getByRole('button', { name: COLLAPSE_LABEL }))
    await user.click(screen.getByRole('link', { name: 'Тренды' }))
    expect(router.state.location.pathname).toBe('/hub/dispatch/trends')
    expect(router.state.location.search).toBe('?diagramId=diag-1&edgeId=edge-a')

    await act(async () => {
      await router.navigate('/hub/dispatch/commands?diagramId=diag-2')
    })
    for (const route of DISPATCH_TAB_ROUTES) {
      expect(screen.getByRole('link', { name: route.label })).toHaveAttribute(
        'href',
        `${route.path}?diagramId=diag-2`,
      )
    }

    await act(async () => {
      await router.navigate('/hub/dispatch/alarms')
    })
    for (const route of DISPATCH_TAB_ROUTES) {
      expect(screen.getByRole('link', { name: route.label })).toHaveAttribute('href', route.path)
    }
  })

  it('does not leak standalone edgeId or non-Dispatch query params into Dispatch child links', async () => {
    const user = userEvent.setup()
    const { router } = mountUserHub('/hub/editor/diagram-1?edgeId=edge-a')

    const dispatchButton = screen.getByRole('button', { name: DISPATCH_LABEL })
    await user.click(dispatchButton)

    for (const route of DISPATCH_TAB_ROUTES) {
      expect(screen.getByRole('link', { name: route.label })).toHaveAttribute('href', route.path)
    }

    await user.click(screen.getByRole('link', { name: 'Телеметрия' }))
    expect(router.state.location.pathname).toBe('/hub/dispatch/telemetry')
    expect(router.state.location.search).toBe('')

    await act(async () => {
      await router.navigate('/hub/dispatch-preview?diagramId=diag-9&edgeId=edge-9')
    })
    for (const route of DISPATCH_TAB_ROUTES) {
      expect(screen.getByRole('link', { name: route.label })).toHaveAttribute('href', route.path)
    }
  })
})
