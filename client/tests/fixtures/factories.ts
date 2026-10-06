import type { DashboardBindingProfile } from '@/features/dashboard/model/types'
import type { AssignedEdgeServer } from '@/shared/api/edgeServersCanonical'

export function createMockAssignedEdgeServer(
  overrides?: Partial<AssignedEdgeServer>,
): AssignedEdgeServer {
  return {
    _id: 'edge-1',
    name: 'Primary Edge',
    lifecycleState: 'Active',
    availability: { online: true, lastSeenAt: '2026-05-13T09:00:00.000Z' },
    pollingEnabled: true,
    ...overrides,
  }
}

export function createMockDashboardBindingProfile(
  overrides?: Partial<DashboardBindingProfile>,
): DashboardBindingProfile {
  return {
    _id: 'binding-1',
    diagramId: 'diagram-1',
    edgeServerId: 'edge-1',
    widgetBindings: [],
    commandBindings: [],
    ...overrides,
  }
}
