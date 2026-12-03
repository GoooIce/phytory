import { useWorkbench } from '../store.ts';

/** Hide this copy while preserving the source anchor and its context edges. */
export function removeSessionCopyTurn(nodeId: string): void {
  const state = useWorkbench.getState();
  const node = state.nodes.find(item => item.id === nodeId);
  if (state.readOnly || state.presentation || state.switchingProject || state.source !== 'project'
    || !node?.data.importSessionId || node.data.archived || node.data.sessionCopyRemoved) return;
  state.record();
  useWorkbench.setState({ nodes: state.nodes.map(item => item.id === nodeId
    ? { ...item, data: { ...item.data, sessionCopyRemoved: true } } : item),
    selectedIds: state.selectedIds.filter(id => id !== nodeId), selectedId: state.selectedId === nodeId ? null : state.selectedId,
    revision: state.revision + 1, dirty: true });
}
