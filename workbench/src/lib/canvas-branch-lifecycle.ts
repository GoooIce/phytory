import type { CanvasQuestionDraft } from './canvas-drafts.ts';
import type { WorkbenchNode } from './model.ts';

/** Revisions, ledger-scoped research and source discovery keep their own authorization flow. */
export function supportsBranchFollowUp(draft: CanvasQuestionDraft): boolean {
  return draft.intent !== 'root' && !draft.researchRevision && !Object.hasOwn(draft.composition, 'hypothesisScope')
    && draft.researchGoal?.protocol !== 'research-opportunity.v1';
}

/** True when any upstream source (mainline parent or fan-in source) is still running. */
export function branchParentWaiting(draft: CanvasQuestionDraft, nodes: WorkbenchNode[]): boolean {
  if (!supportsBranchFollowUp(draft)) return false;
  const sourceIds = [
    ...(draft.branchParentNodeId ? [draft.branchParentNodeId] : []),
    ...draft.sourceNodeIds,
  ];
  if (sourceIds.length === 0) return false;
  const checked = new Set<string>();
  for (const id of sourceIds) {
    if (checked.has(id)) continue;
    checked.add(id);
    const source = nodes.find(node => node.id === id);
    if (!source) continue; // Existing reconciliation reports missing sources.
    const owner = source.data.canvasAnswer
      ? nodes.find(node => node.id === source.data.canvasAnswer?.requestNodeId)
      : source;
    if (owner?.data.dshTurnState === 'running' || owner?.data.dshTurnState === 'waiting') {
      return true;
    }
    const execution = owner?.data.canvasExecution;
    if (execution !== undefined && execution.observation !== 'completed') {
      return true;
    }
  }
  return false;
}
