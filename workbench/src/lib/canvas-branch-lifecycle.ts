import type { CanvasQuestionDraft } from './canvas-drafts.ts';
import type { WorkbenchNode } from './model.ts';

/** Revisions, ledger-scoped research and source discovery keep their own authorization flow. */
export function supportsBranchFollowUp(draft: CanvasQuestionDraft): boolean {
  return draft.intent !== 'root' && !draft.researchRevision && !Object.hasOwn(draft.composition, 'hypothesisScope')
    && draft.researchGoal?.protocol !== 'research-opportunity.v1';
}

/** A partial answer is already visible, but is not yet a complete parent turn. */
export function branchParentWaiting(draft: CanvasQuestionDraft, nodes: WorkbenchNode[]): boolean {
  if (!supportsBranchFollowUp(draft)) return false;
  if (draft.intent !== 'branch' && draft.intent !== 'continue' && !draft.branchParentNodeId) return false;
  const source = nodes.find(node => node.id === (draft.branchParentNodeId ?? draft.sourceNodeIds[0]));
  if (!source) return false; // Existing reconciliation reports missing sources.
  const owner = source.data.canvasAnswer
    ? nodes.find(node => node.id === source.data.canvasAnswer?.requestNodeId)
    : source;
  if (owner?.data.dshTurnState === 'running' || owner?.data.dshTurnState === 'waiting') {
    return true;
  }
  const execution = owner?.data.canvasExecution;
  return execution !== undefined && execution.observation !== 'completed';
}
