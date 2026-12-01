import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'

import { UserHubLayout } from '@/features/user-hub/UserHubLayout'
import { useAuthStore, type Session } from '@/shared/store/useAuthStore'

const NAV_LABELS = ['Мнемосхемы', 'Диспетчеризация', 'Объекты', 'Профиль'] as const
const COLLAPSE_LABEL = 'Свернуть панель навигации'
const EXPAND_LABEL = 'Развернуть панель навигации'

const userSession: Session = {
  id: 'user-1',
  email: 'user@example.com',
  role: 'USER',
  tier: 'FREE',
  accessToken: 'token',
}

function mountUserHub(initialEntry = '/hub') {
  const router = createMemoryRouter(
    [
      {
        path: '/hub',
        element: <UserHubLayout />,
        children: [
          { index: true, element: <div data-testid="hub-page">diagrams</div> },
          { path: 'dispatch', element: <div data-testid="hub-page">dispatch</div> },
          { path: 'edge', element: <div data-testid="hub-page">edge</div> },
          { path: 'profile', element: <div data-testid="hub-page">profile</div> },
        ],
      },
    ],
    { initialEntries: [initialEntry] },
  )

  render(<RouterProvider router={router} />)
  return router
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

    for (const label of NAV_LABELS) {
      expect(screen.getByRole('link', { name: label })).toBeInTheDocument()
      expect(screen.getByText(label)).toBeInTheDocument()
    }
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
    for (const label of NAV_LABELS) {
      expect(screen.queryByText(label)).not.toBeInTheDocument()
      const link = screen.getByRole('link', { name: label })
      expect(link).toHaveAttribute('aria-label', label)
      expect(link).toHaveAttribute('title', label)
    }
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
    for (const label of NAV_LABELS) {
      expect(screen.getByRole('link', { name: label })).toBeInTheDocument()
      expect(screen.getByText(label)).toBeInTheDocument()
    }
    expect(screen.getByText(userSession.email)).toBeInTheDocument()
    expect(screen.getByText('Пользователь · Бесплатный')).toBeInTheDocument()
    expect(screen.getByText('Выйти')).toBeInTheDocument()
  })
})
