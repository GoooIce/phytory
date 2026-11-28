import { updateCanvasProject, useWorkbench } from '../store.ts';
import { listSessions, readSessionLog } from './host-bridge.ts';
import { parseSessionJsonl } from './session-turns.ts';
import { createSessionCopyCoordinator } from './session-copies.ts';
import { readSessionCopyTargets } from './session-copy-settings.ts';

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
