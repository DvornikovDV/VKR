import type { DispatchWorkspaceContextSelection } from '@/features/dispatch/model/types'

export function createDispatchActionSlotContextKey(
  selection: Pick<DispatchWorkspaceContextSelection, 'diagramId' | 'edgeId'>,
): string {
  return `${selection.diagramId ?? 'no-diagram'}:${selection.edgeId ?? 'no-edge'}`
}
