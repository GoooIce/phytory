import { useLayoutEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useWorkbench } from '../store.ts';
import { matchesVerificationVisit, verificationSources, type VerificationSource } from '../lib/verification-sources.ts';
import { CanvasResearchSurface, VerificationSourceActions } from './CanvasResearchSurface.tsx';
import { useCanvasExecutions } from '../lib/canvas-turn/index.ts';
import { matchesVerificationRecovery, verificationRecovery } from '../lib/verification-recovery.ts';

function useSourceCanvas() {
  return useWorkbench(useShallow(state => ({
    projectId: state.projectId, source: state.source, nodes: state.nodes, switchingProject: state.switchingProject, readOnly: state.readOnly,
    selectedId: state.selectedIds.length === 1 ? state.selectedId : null, focus: state.focusRequest,
  })));
}

export function VerificationSourceLinks({ branchId }: { branchId: string }) {
  const canvas = useSourceCanvas();
  const sources = verificationSources(canvas, branchId);
  if (!sources || canvas.selectedId !== branchId) return null;
  const open = (source: VerificationSource) => {
    const now = useWorkbench.getState();
    const latest = verificationSources(now, branchId);
    const target = latest?.[source];
    if (now.selectedId !== branchId || now.selectedIds.length !== 1 || !latest || !target
      || latest.projectId !== sources.projectId || latest.key !== sources.key || target.id !== sources[source]?.id) {
      now.notify('info', '核验来源已变化，请在当前节点重新选择。');
      return;
    }
    now.focusNode(target.id, { savedEvidence: source === 'evidence',
      verificationVisit: { projectId: latest.projectId, branchId, targetId: target.id, source, key: latest.key } });
  };
  const visit = canvas.focus?.verificationVisit;
  const restore = canvas.focus?.id === branchId && visit?.branchId === branchId && !visit.recoveryKey && matchesVerificationVisit(visit, sources)
    ? { source: visit.source, nonce: canvas.focus.nonce } : undefined;
  return <VerificationSourceActions.Provider value={{ open, restore }}>
    <CanvasResearchSurface owner={JSON.stringify([sources.projectId, branchId])}
      value={{ kind: 'verificationSources', investigation: sources.investigation?.label ?? null, evidence: sources.evidence?.label ?? null }} />
  </VerificationSourceActions.Provider>;
}

export function ReturnToVerification() {
  const canvas = useSourceCanvas();
  const views = useCanvasExecutions(state => state.views);
  const button = useRef<HTMLButtonElement>(null);
  const visit = canvas.focus?.verificationVisit;
  const atSource = !!visit && canvas.focus?.id === visit.targetId && canvas.selectedId === visit.targetId
    && canvas.projectId === visit.projectId && canvas.source === 'project' && !canvas.switchingProject;
  const sources = atSource ? verificationSources(canvas, visit.branchId) : null;
  const valid = !!visit && matchesVerificationVisit(visit, sources)
    && (!visit.recoveryKey || matchesVerificationRecovery(visit, verificationRecovery(canvas, views, visit.branchId)));
  useLayoutEffect(() => {
    if (atSource && valid && !visit?.recoveryKey) button.current?.focus();
  }, [atSource, valid, canvas.focus?.nonce, visit?.recoveryKey]);
  if (!atSource || !visit) return null;
  if (!valid) return <p role="status">核验节点或来时的来源已变化，可从时间线重新选择。</p>;
  return <button ref={button} type="button" className="wb-toolbar-btn wb-verification-return" data-verification-return={visit.branchId}
    onClick={() => {
      const now = useWorkbench.getState();
      if (now.selectedId !== visit.targetId || now.focusRequest?.nonce !== canvas.focus?.nonce
        || !matchesVerificationVisit(visit, verificationSources(now, visit.branchId))
        || (visit.recoveryKey && !matchesVerificationRecovery(visit, verificationRecovery(now, useCanvasExecutions.getState().views, visit.branchId)))) {
        now.notify('info', '来时的核验节点已变化，请从时间线重新选择。');
        return;
      }
      now.focusNode(visit.branchId, { verificationVisit: visit });
    }}>{visit.recoveryKey ? '回到中断的核验请求' : sources?.sent ? '回到刚才的核验请求' : '回到刚才的核验草稿'}</button>;
}
