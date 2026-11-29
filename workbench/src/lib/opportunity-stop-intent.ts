/** Task ownership and local pre-admission stop signals; never a native receipt. */
import type { CanvasExecution } from './canvas-execution-state.ts';

export interface OpportunityStopTarget { nodeId: string; attemptId?: string; execution?: CanvasExecution }
interface Registration { projectId: string; nodeId: string; attemptId: string; stop: () => void; current: () => CanvasExecution }
const live = new Map<string, Registration>();
const key = (projectId: string, nodeId: string, attemptId: string) => JSON.stringify([projectId, nodeId, attemptId]);

/** These native control tasks own their request through admission and deletion. */
export function isManagedControlTask(protocol: string | undefined): boolean {
  return protocol === 'research-opportunity.v1' || protocol === 'research-consultation.v1';
}

export function opportunityBindingsConflict(a: CanvasExecution, b: CanvasExecution): boolean {
  return a.attemptId === b.attemptId && Boolean(
    a.projectId !== b.projectId || a.nodeId !== b.nodeId
    || a.task?.taskId && b.task?.taskId && a.task.taskId !== b.task.taskId
    || a.sessionId && b.sessionId && a.sessionId !== b.sessionId
    || a.requestId && b.requestId && a.requestId !== b.requestId);
}

/** Identify the selected graph/journal owner without changing live task state. */
export function planOpportunityNodeStops(projectId: string, nodes: readonly OpportunityStopTarget[], receipts: readonly CanvasExecution[]): {
  targets: OpportunityStopTarget[]; tracked: boolean;
} {
  let tracked = false;
  const targets = nodes.map(node => {
    const known = receipts.filter(receipt => receipt.projectId === projectId && receipt.nodeId === node.nodeId
      && isManagedControlTask(receipt.task?.protocol));
    if (known.some(receipt => receipt.endSeq === undefined)) tracked = true;
    const selected = node.execution ? [...known].reverse().find(receipt => receipt.attemptId === node.execution!.attemptId) : known.at(-1);
    if (node.execution && selected && opportunityBindingsConflict(node.execution, selected)) {
      throw new Error('原生研究身份已变化；保留原请求。');
    }
    const execution = node.execution ?? selected;
    return { nodeId: node.nodeId, attemptId: execution?.attemptId, execution };
  });
  return { targets, tracked };
}

export function registerOpportunityStop(projectId: string, nodeId: string, attemptId: string, stop: () => void,
  current: () => CanvasExecution): () => void {
  const id = key(projectId, nodeId, attemptId);
  const entry = { projectId, nodeId, attemptId, stop, current };
  live.set(id, entry);
  return () => { if (live.get(id) === entry) live.delete(id); };
}

/** Validate the entire selected set without signaling any live attempt yet. */
export function validateOpportunityStop(projectId: string, targets?: readonly OpportunityStopTarget[]): Registration[] {
  const selected = [...live.values()].filter(entry => entry.projectId === projectId
    && (!targets || targets.some(target => target.nodeId === entry.nodeId)));
  if (targets && selected.some(entry => targets.some(target => target.nodeId === entry.nodeId
    && (target.attemptId !== undefined && target.attemptId !== entry.attemptId
      || target.execution && opportunityBindingsConflict(target.execution, entry.current()))))) {
    throw new Error('原生研究身份已变化；保留原请求。');
  }
  return selected;
}

/** Validate the entire selected set before signaling any live attempt. */
export function requestOpportunityStop(projectId: string, targets?: readonly OpportunityStopTarget[]): void {
  const selected = validateOpportunityStop(projectId, targets);
  for (const entry of selected) entry.stop();
}

const deletingProjects = new Map<string, number>();
/** Leases overlap safely: a project stays fenced until every deletion settles. */
export function acquireOpportunityDeletion(projectId: string): () => void {
  deletingProjects.set(projectId, (deletingProjects.get(projectId) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (deletingProjects.get(projectId) ?? 1) - 1;
    if (remaining > 0) deletingProjects.set(projectId, remaining);
    else deletingProjects.delete(projectId);
  };
}
export function opportunityDeletionPending(projectId: string): boolean { return deletingProjects.has(projectId); }
export function hasLiveOpportunity(projectId: string, nodeIds?: readonly string[]): boolean {
  return [...live.values()].some(entry => entry.projectId === projectId && (!nodeIds || nodeIds.includes(entry.nodeId)));
}
