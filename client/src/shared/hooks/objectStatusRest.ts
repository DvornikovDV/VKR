import {
  getAssignedEdgeServers,
  getEdgeServerPingSnapshot,
} from '@/shared/api/edgeServers'

export type ObjectStatusScope = 'auto' | 'admin' | 'trusted'

export interface ObjectStatusRestSnapshot {
  online: boolean
  lastSeenAt: string | null
  pollingEnabled?: boolean
}

function toSnapshot(value: {
  availability: {
    online: boolean
    lastSeenAt: string | null
  }
  pollingEnabled?: boolean
}): ObjectStatusRestSnapshot {
  return {
    online: value.availability.online,
    lastSeenAt: value.availability.lastSeenAt,
    pollingEnabled: value.pollingEnabled,
  }
}

async function loadAdminPingSnapshots(edgeIds: string[] | undefined): Promise<Record<string, ObjectStatusRestSnapshot>> {
  if (!edgeIds || edgeIds.length === 0) {
    return {}
  }

  const snapshots = await Promise.all(
    edgeIds.map(async (edgeId) => [edgeId, await getEdgeServerPingSnapshot(edgeId)] as const),
  )

  return Object.fromEntries(
    snapshots.map(([edgeId, snapshot]) => [edgeId, toSnapshot(snapshot)]),
  )
}

async function loadAssignedObjectSnapshots(): Promise<Record<string, ObjectStatusRestSnapshot>> {
  const rows = await getAssignedEdgeServers()
  return Object.fromEntries(rows.map((row) => [row._id, toSnapshot(row)]))
}

export async function loadCanonicalObjectStatusRestSnapshots(options: {
  edgeIds?: string[]
  scope: ObjectStatusScope
}): Promise<Record<string, ObjectStatusRestSnapshot>> {
  const { edgeIds, scope } = options

  if (scope === 'admin') {
    return loadAdminPingSnapshots(edgeIds)
  }

  if (scope === 'trusted') {
    return loadAssignedObjectSnapshots()
  }

  if (!edgeIds || edgeIds.length === 0) {
    return loadAssignedObjectSnapshots()
  }

  try {
    return await loadAdminPingSnapshots(edgeIds)
  } catch {
    return loadAssignedObjectSnapshots()
  }
}
