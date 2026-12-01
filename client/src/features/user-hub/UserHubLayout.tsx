import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Activity,
  GalleryVerticalEnd,
  Gauge,
  Monitor,
  Server,
  Terminal,
  TrendingUp,
  TriangleAlert,
  UserCircle2,
} from 'lucide-react'
import { useLocation } from 'react-router-dom'
import {
  createDispatchSearchParams,
  parseDispatchRouteState,
} from '@/features/dispatch/hooks/useDispatchRouteState'
import {
  DISPATCH_ALARMS_TAB,
  DISPATCH_COMMANDS_TAB,
  DISPATCH_DASHBOARD_TAB,
  DISPATCH_TAB_ROUTES,
  DISPATCH_TELEMETRY_TAB,
  DISPATCH_TRENDS_TAB,
  type DispatchTabId,
  isDispatchEntryPath,
  isDispatchWorkspacePath,
} from '@/features/dispatch/model/routes'
import { AppShell, type NavItem, type NavSubItem } from '@/shared/components/AppShell'
import { ruUiText } from '@/shared/i18n'

const DISPATCH_CHILD_ICONS: Record<DispatchTabId, ReactNode> = {
  [DISPATCH_DASHBOARD_TAB]: <Monitor size={14} aria-hidden="true" />,
  [DISPATCH_TELEMETRY_TAB]: <Gauge size={14} aria-hidden="true" />,
  [DISPATCH_COMMANDS_TAB]: <Terminal size={14} aria-hidden="true" />,
  [DISPATCH_TRENDS_TAB]: <TrendingUp size={14} aria-hidden="true" />,
  [DISPATCH_ALARMS_TAB]: <TriangleAlert size={14} aria-hidden="true" />,
}

export function UserHubLayout() {
  const location = useLocation()
  const [isDesktopSidebarCollapsed, setIsDesktopSidebarCollapsed] = useState(false)
  const isOnDispatchEntry = isDispatchEntryPath(location.pathname)
  const isOnDispatchWorkspace = isDispatchWorkspacePath(location.pathname)
  const [isDispatchSubmenuOpen, setIsDispatchSubmenuOpen] = useState(() =>
    isDispatchEntryPath(location.pathname),
  )
  const wasOnDispatchRouteRef = useRef(isOnDispatchEntry)

  useEffect(() => {
    if (!wasOnDispatchRouteRef.current && isOnDispatchEntry) {
      setIsDispatchSubmenuOpen(true)
    }
    wasOnDispatchRouteRef.current = isOnDispatchEntry
  }, [isOnDispatchEntry])

  const dispatchSearch = isOnDispatchWorkspace
    ? createDispatchSearchParams(
        parseDispatchRouteState(new URLSearchParams(location.search)),
      ).toString()
    : ''
  const dispatchSearchSuffix = dispatchSearch ? `?${dispatchSearch}` : ''
  const dispatchSubmenuItems: NavSubItem[] = DISPATCH_TAB_ROUTES.map((route) => ({
    label: route.label,
    to: `${route.path}${dispatchSearchSuffix}`,
    icon: DISPATCH_CHILD_ICONS[route.id],
  }))

  const userHubNavItems: NavItem[] = [
    {
      label: ruUiText.navigation.diagrams,
      to: '/hub',
      icon: <GalleryVerticalEnd size={16} aria-hidden="true" />,
    },
    {
      kind: 'group',
      id: 'dispatch',
      label: ruUiText.navigation.dispatch,
      icon: <Activity size={16} aria-hidden="true" />,
      isExpanded: isDispatchSubmenuOpen,
      isActive: isOnDispatchWorkspace,
      onToggle: () => setIsDispatchSubmenuOpen((isOpen) => !isOpen),
      children: dispatchSubmenuItems,
    },
    {
      label: ruUiText.navigation.equipment,
      to: '/hub/edge',
      icon: <Server size={16} aria-hidden="true" />,
    },
    {
      label: ruUiText.navigation.profile,
      to: '/hub/profile',
      icon: <UserCircle2 size={16} aria-hidden="true" />,
    },
  ]

  return (
    <AppShell
      hubTitle={ruUiText.navigation.userHub}
      navItems={userHubNavItems}
      showWorkspaceHeader={false}
      desktopCollapse={{
        isCollapsed: isDesktopSidebarCollapsed,
        onToggle: () => setIsDesktopSidebarCollapsed((isCollapsed) => !isCollapsed),
      }}
    />
  )
}
