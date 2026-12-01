// T008 — AppShell: base layout with top nav bar + responsive sidebar
// Used by both Admin Hub and User Hub as their root layout wrapper.

import { useState, type CSSProperties } from 'react'
import { NavLink, Outlet, useNavigate } from 'react-router-dom'
import {
    ChevronDown,
    ChevronRight,
    ChevronUp,
    LayoutDashboard,
    LogOut,
    Menu,
    PanelLeftClose,
    PanelLeftOpen,
    X,
} from 'lucide-react'
import { clsx } from 'clsx'
import { useAuthStore } from '@/shared/store/useAuthStore'
import { ruUiText } from '@/shared/i18n'

/** Flat sidebar navigation link item. */
export interface NavLinkItem {
    kind?: 'link'
    label: string
    to: string
    icon: React.ReactNode
}

/** Nested child navigation link inside a sidebar group. */
export interface NavSubItem {
    label: string
    to: string
    icon: React.ReactNode
}

/** Controlled disclosure group item for expandable sidebar navigation. */
export interface NavGroupItem {
    kind: 'group'
    id: string
    label: string
    icon: React.ReactNode
    isExpanded: boolean
    isActive: boolean
    onToggle: () => void
    children: NavSubItem[]
}

/** Route-agnostic sidebar navigation item union. */
export type NavItem = NavLinkItem | NavGroupItem

export interface DesktopSidebarCollapse {
    isCollapsed: boolean
    onToggle: () => void
}

interface AppShellProps {
    /** Hub title shown in sidebar header */
    hubTitle: string
    /** Navigation items for the sidebar */
    navItems: NavItem[]
    /** Whether to show the workspace header above page content */
    showWorkspaceHeader?: boolean
    /** Opt-in desktop sidebar collapse state and toggle callback */
    desktopCollapse?: DesktopSidebarCollapse
}

export function AppShell({
    hubTitle,
    navItems,
    showWorkspaceHeader = true,
    desktopCollapse,
}: AppShellProps) {
    const [sidebarOpen, setSidebarOpen] = useState(false)
    const { session, logout } = useAuthStore()
    const navigate = useNavigate()
    const isDesktopCollapsed = desktopCollapse?.isCollapsed ?? false
    const desktopToggleLabel = isDesktopCollapsed
        ? ruUiText.actions.expandSidebar
        : ruUiText.actions.collapseSidebar
    const workspaceShellStyle = {
        '--workspace-header-height': showWorkspaceHeader ? '3.5rem' : '0rem',
    } as CSSProperties

    function handleLogout() {
        logout()
        navigate('/login', { replace: true })
    }

    function getRoleLabel(role: string) {
        return role === 'ADMIN' ? ruUiText.terms.admin : ruUiText.terms.user
    }

    function getTierLabel(tier: string) {
        return tier === 'FREE' ? ruUiText.terms.freeTier : tier
    }

    return (
        <div
            data-desktop-sidebar={
                desktopCollapse ? (isDesktopCollapsed ? 'collapsed' : 'expanded') : undefined
            }
            className="flex min-h-svh bg-[var(--color-surface-0)]"
        >
            {/* ── Backdrop (mobile) ────────────────────────────────────────── */}
            {sidebarOpen && (
                <div
                    aria-hidden="true"
                    className="fixed inset-0 z-30 bg-black/50 lg:hidden"
                    onClick={() => setSidebarOpen(false)}
                />
            )}

            {/* ── Sidebar ──────────────────────────────────────────────────── */}
            <aside
                id="app-sidebar"
                className={clsx(
                    'fixed top-0 left-0 z-40 flex h-full w-[var(--spacing-sidebar,15rem)] flex-col',
                    'bg-[var(--color-surface-200)] border-r border-[var(--color-surface-border)]',
                    'transition-transform duration-300 lg:translate-x-0',
                    sidebarOpen ? 'translate-x-0' : '-translate-x-full',
                )}
            >
                {/* Sidebar header */}
                <div
                    className={clsx(
                        'flex h-14 items-center border-b border-[var(--color-surface-border)]',
                        isDesktopCollapsed ? 'justify-center px-2' : 'gap-2 px-4',
                    )}
                >
                    {!isDesktopCollapsed && (
                        <>
                            <LayoutDashboard
                                size={18}
                                aria-hidden="true"
                                className="shrink-0 text-[var(--color-brand-400)]"
                            />
                            <span className="text-sm font-semibold text-white truncate">{hubTitle}</span>
                        </>
                    )}

                    {desktopCollapse && (
                        <button
                            type="button"
                            aria-label={desktopToggleLabel}
                            aria-expanded={!isDesktopCollapsed}
                            aria-controls="app-sidebar"
                            title={desktopToggleLabel}
                            onClick={desktopCollapse.onToggle}
                            className={clsx(
                                'hidden lg:inline-flex items-center justify-center rounded p-1.5 text-[#94a3b8] hover:bg-[var(--color-surface-400)] hover:text-white transition-colors',
                                !isDesktopCollapsed && 'ml-auto',
                            )}
                        >
                            {isDesktopCollapsed ? (
                                <PanelLeftOpen size={16} aria-hidden="true" />
                            ) : (
                                <PanelLeftClose size={16} aria-hidden="true" />
                            )}
                        </button>
                    )}

                    {/* Close button (mobile) */}
                    <button
                        aria-label="Закрыть меню"
                        className="ml-auto p-1 rounded text-[#64748b] hover:text-white lg:hidden"
                        onClick={() => setSidebarOpen(false)}
                    >
                        <X size={16} />
                    </button>
                </div>

                {/* Nav items */}
                <nav className="flex-1 overflow-y-auto px-2 py-3 space-y-0.5">
                    {navItems.map((item) => {
                        if (item.kind === 'group') {
                            const submenuId = `nav-group-${item.id}`
                            const isCollapsedActive = item.isActive && !item.isExpanded

                            return (
                                <div key={item.id} className="space-y-0.5">
                                    <button
                                        type="button"
                                        aria-expanded={item.isExpanded}
                                        aria-controls={submenuId}
                                        aria-label={isDesktopCollapsed ? item.label : undefined}
                                        title={isDesktopCollapsed ? item.label : undefined}
                                        data-active={isCollapsedActive ? 'true' : undefined}
                                        onClick={item.onToggle}
                                        className={clsx(
                                            'flex w-full items-center rounded-md py-2 text-sm font-medium transition-colors',
                                            isDesktopCollapsed
                                                ? 'flex-col justify-center gap-0.5 px-2'
                                                : 'gap-2.5 px-3',
                                            isCollapsedActive
                                                ? 'bg-[var(--color-brand-600)] text-white'
                                                : item.isActive
                                                  ? 'bg-[var(--color-surface-300)]/60 text-white hover:bg-[var(--color-surface-400)]'
                                                  : 'text-[#94a3b8] hover:bg-[var(--color-surface-400)] hover:text-white',
                                        )}
                                    >
                                        <span aria-hidden="true" className="inline-flex shrink-0">
                                            {item.icon}
                                        </span>
                                        {!isDesktopCollapsed && (
                                            <>
                                                <span className="truncate">{item.label}</span>
                                                {item.isExpanded ? (
                                                    <ChevronDown
                                                        size={14}
                                                        aria-hidden="true"
                                                        className="ml-auto shrink-0"
                                                    />
                                                ) : (
                                                    <ChevronRight
                                                        size={14}
                                                        aria-hidden="true"
                                                        className="ml-auto shrink-0"
                                                    />
                                                )}
                                            </>
                                        )}
                                        {isDesktopCollapsed &&
                                            (item.isExpanded ? (
                                                <ChevronUp size={12} aria-hidden="true" className="shrink-0" />
                                            ) : (
                                                <ChevronDown size={12} aria-hidden="true" className="shrink-0" />
                                            ))}
                                    </button>

                                    {item.isExpanded && (
                                        <div
                                            id={submenuId}
                                            className={clsx(
                                                'space-y-0.5',
                                                isDesktopCollapsed ? 'pt-0.5' : 'pl-4 pt-0.5',
                                            )}
                                        >
                                            {item.children.map((child) => (
                                                <NavLink
                                                    key={child.label}
                                                    to={child.to}
                                                    aria-label={isDesktopCollapsed ? child.label : undefined}
                                                    title={isDesktopCollapsed ? child.label : undefined}
                                                    onClick={() => setSidebarOpen(false)}
                                                    className={({ isActive }) =>
                                                        clsx(
                                                            'flex items-center rounded-md py-1.5 text-sm font-medium transition-colors',
                                                            isDesktopCollapsed
                                                                ? 'justify-center px-2'
                                                                : 'gap-2.5 px-3',
                                                            isActive
                                                                ? 'bg-[var(--color-brand-600)] text-white'
                                                                : 'text-[#94a3b8] hover:bg-[var(--color-surface-400)] hover:text-white',
                                                        )
                                                    }
                                                >
                                                    <span aria-hidden="true" className="inline-flex shrink-0">
                                                        {child.icon}
                                                    </span>
                                                    {!isDesktopCollapsed && (
                                                        <span className="truncate">{child.label}</span>
                                                    )}
                                                </NavLink>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )
                        }

                        return (
                            <NavLink
                                key={item.to}
                                to={item.to}
                                end={item.to.split('/').length <= 2}
                                aria-label={isDesktopCollapsed ? item.label : undefined}
                                title={isDesktopCollapsed ? item.label : undefined}
                                onClick={() => setSidebarOpen(false)}
                                className={({ isActive }) =>
                                    clsx(
                                        'flex items-center rounded-md py-2 text-sm font-medium transition-colors',
                                        isDesktopCollapsed ? 'justify-center px-2' : 'gap-2.5 px-3',
                                        isActive
                                            ? 'bg-[var(--color-brand-600)] text-white'
                                            : 'text-[#94a3b8] hover:bg-[var(--color-surface-400)] hover:text-white',
                                    )
                                }
                            >
                                <span aria-hidden="true" className="inline-flex shrink-0">
                                    {item.icon}
                                </span>
                                {!isDesktopCollapsed && <span className="truncate">{item.label}</span>}
                            </NavLink>
                        )
                    })}
                </nav>

                {/* User info + logout */}
                <div
                    className={clsx(
                        'border-t border-[var(--color-surface-border)] py-3',
                        isDesktopCollapsed ? 'px-2' : 'px-3',
                    )}
                >
                    {session && (
                        <>
                            {!isDesktopCollapsed && (
                                <div className="mb-2 px-1">
                                    <p className="text-xs font-medium text-white truncate">{session.email}</p>
                                    <p className="text-[0.6875rem] text-[#64748b]">
                                        {getRoleLabel(session.role)} · {getTierLabel(session.tier)}
                                    </p>
                                </div>
                            )}

                            <button
                                id="btn-logout"
                                type="button"
                                aria-label={isDesktopCollapsed ? ruUiText.actions.signOut : undefined}
                                title={isDesktopCollapsed ? ruUiText.actions.signOut : undefined}
                                onClick={handleLogout}
                                className={clsx(
                                    'flex w-full items-center rounded-md py-2 text-sm',
                                    isDesktopCollapsed ? 'justify-center px-2' : 'gap-2 px-3',
                                    'text-[#94a3b8] hover:bg-[var(--color-danger)]/10 hover:text-[var(--color-danger)]',
                                    'transition-colors',
                                )}
                            >
                                <LogOut size={14} aria-hidden="true" className="shrink-0" />
                                {!isDesktopCollapsed && ruUiText.actions.signOut}
                            </button>
                        </>
                    )}
                </div>
            </aside>

            {/* ── Main content area ─────────────────────────────────────────── */}
            <div className="flex min-w-0 flex-1 flex-col lg:pl-[var(--spacing-sidebar,15rem)]" style={workspaceShellStyle}>
                {/* Top nav bar */}
                {showWorkspaceHeader && (
                    <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-[var(--color-surface-border)] bg-[var(--color-surface-100)]/80 px-4 backdrop-blur-sm">
                    {/* Hamburger (mobile) */}
                    <button
                        id="btn-sidebar-toggle"
                        aria-label="Открыть или закрыть меню"
                        aria-expanded={sidebarOpen}
                        aria-controls="app-sidebar"
                        className="rounded p-1.5 text-[#64748b] hover:text-white transition-colors lg:hidden"
                        onClick={() => setSidebarOpen((o) => !o)}
                    >
                        <Menu size={20} />
                    </button>

                    <span className="text-sm font-medium text-[#94a3b8]">{hubTitle}</span>

                    {/* Spacer */}
                    <div className="ml-auto" />

                    {/* Online badge placeholder — extended in later phases */}
                    <div className="h-2 w-2 rounded-full bg-[var(--color-online)] animate-pulse" title="Облако подключено" />
                    </header>
                )}

                {/* Page content */}
                <main className="min-w-0 flex-1 overflow-auto" style={{ overscrollBehaviorX: 'none' }}>
                    <Outlet />
                </main>
            </div>
        </div>
    )
}
