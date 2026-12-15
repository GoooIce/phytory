import { updateCanvasProject, useWorkbench } from '../store.ts';
import { listSessions } from './host-bridge.ts';
import { readSessionLog } from './host-turn-runtime.ts';
import { parseSessionJsonl } from './session-turns.ts';
import { createSessionCopyCoordinator, readSessionCopyTargets } from './session-copies.ts';

/** Hide this copy while preserving the source anchor and its context edges. */
export function removeSessionCopyTurn(nodeId: string): void {
  useWorkbench.getState().transactGraph(
    'graph-edit',
    { requireProject: true, targetNodeIds: [nodeId] },
    (state) => {
      const node = state.nodes.find(item => item.id === nodeId);
      if (!node?.data.importSessionId || node.data.archived || node.data.sessionCopyRemoved) return null;
      return {
        nodes: state.nodes.map(item => (item.id === nodeId
          ? { ...item, data: { ...item.data, sessionCopyRemoved: true } }
          : item)),
        selectedIds: state.selectedIds.filter(id => id !== nodeId),
        selectedId: state.selectedId === nodeId ? null : state.selectedId,
        recordHistory: true,
        bumpRevision: true,
        markDirty: true,
      };
    },
  );
}

let started = false;
let lastError: string | null = null;
const coordinator = createSessionCopyCoordinator({
  targets: () => readSessionCopyTargets(localStorage),
  read: async sessionId => {
    const result = await listSessions();
    const session = result.sessions.find(item => item.id === sessionId);
    if (!session) throw new Error(result.error ?? `会话 ${sessionId} 当前不可用`);
    const parsed = parseSessionJsonl(await readSessionLog(session));
    return parsed.turns.filter(turn => turn.finished === true);
  },
  write: async (projectId, transform) => {
    let visited = false;
    await updateCanvasProject(projectId, graph => { visited = true; return transform(graph); });
    if (!visited) throw new Error(`目标画布 ${projectId} 当前不可写或不存在`);
  },
});

export function settleSessionCopies(sessionId: string): Promise<void> {
  return coordinator.settle(sessionId);
}

export function startSessionCopies(): void {
  if (started) return;
  started = true;
  const refresh = () => {
    const state = useWorkbench.getState();
    if (!state.ready || state.readOnly || state.projectRecovery !== null) return;
    void coordinator.refresh().then(() => { lastError = null; }).catch(error => {
      const message = error instanceof Error ? error.message : String(error);
      if (message !== lastError) useWorkbench.getState().notify('error', `自动复制失败：${message}`);
      lastError = message;
    });
  };
  refresh();
  window.setInterval(refresh, 2_000);
}
