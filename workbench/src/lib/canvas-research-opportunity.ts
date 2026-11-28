import { decodeGraph, type WorkbenchGraph } from './model.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import { sameOpportunityValue, type ResearchOpportunityProjection } from './research-opportunity.ts';
import { opportunityCaptureId, researchOpportunityContext } from './research-opportunity-record.ts';

/** Additive control products belong only to their original captured canvas request. */
export function attachResearchOpportunity(graph: WorkbenchGraph, execution: CanvasExecution, projection: ResearchOpportunityProjection): WorkbenchGraph | null {
  const anchor = graph.nodes.find(node => node.id === execution.nodeId);
  const draft = anchor?.data.questionDraft, receipt = anchor?.data.canvasExecution;
  if (graph.source !== 'project' || graph.projectId !== execution.projectId || !anchor || !draft || !receipt
    || draft.projectId !== graph.projectId || draft.requestId !== anchor.id || draft.researchGoal?.protocol !== 'research-opportunity.v1'
    || draft.contextText !== projection.promptText || receipt.projectId !== graph.projectId || receipt.nodeId !== anchor.id
    || receipt.attemptId !== execution.attemptId || receipt.sessionId !== execution.sessionId || receipt.requestId !== execution.requestId
    || receipt.userMessageId !== execution.userMessageId || receipt.task?.protocol !== 'research-opportunity.v1'
    || receipt.task.taskId !== execution.task?.taskId) return null;
  const known = anchor.data.researchOpportunityIds;
  if (known !== undefined && (!Array.isArray(known) || known.some(id => typeof id !== 'string') || new Set(known).size !== known.length)) return null;
  const ids: string[] = known === undefined ? [] : [...known as string[]];
  const nodes = [...graph.nodes], edges = [...graph.edges];
  let changed = false;
  for (const product of projection.receipts) {
    const b = product.binding;
    if (b.taskId !== execution.task?.taskId || b.sessionId !== execution.sessionId || b.requestId !== execution.requestId
      || b.userMessageId !== execution.userMessageId || b.turn !== execution.turn || b.turnSeq !== execution.turnSeq) return null;
    const id = opportunityCaptureId(product);
    const capture = { version: 1 as const, identity: { projectId: graph.projectId!, requestNodeId: anchor.id, attemptId: execution.attemptId, sourceId: id }, receipt: product };
    const matches = nodes.filter(node => node.id === id || node.data.researchOpportunity?.identity.sourceId === id);
    if (matches.length > 1 || matches.some(node => node.id !== id || !sameOpportunityValue(node.data.researchOpportunity, capture))) return null;
    if (ids.includes(id)) continue; // An explicitly deleted child stays deleted.
    if (!matches.length) {
      nodes.push(decodeGraph({ nodes: [{ id, position: { x: anchor.position.x, y: anchor.position.y + (anchor.height ?? 240) + 100 },
        data: { question: draft.researchGoal.text, response: researchOpportunityContext(product), summary: product.product.goalRelevance.text, researchOpportunity: capture,
          createdAt: execution.startedAt, isBranch: true } }] })!.nodes[0]);
    }
    ids.push(id); changed = true;
    edges.push({ id: `${id}:request`, source: anchor.id, target: id, data: { isResearchOpportunityOrigin: true } });
  }
  return changed ? { ...graph, nodes: nodes.map(node => node.id === anchor.id ? { ...node, data: { ...node.data, researchOpportunityIds: ids } } : node), edges } : graph;
}
