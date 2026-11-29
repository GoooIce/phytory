import type { CanvasQuestionDraft } from './canvas-drafts.ts';
import type { WorkbenchEdge, WorkbenchNode } from './model.ts';

export type DraftWireSyncInput = {
  projectId: string;
  node: WorkbenchNode;
  sourceNodeIds: string[];
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
  now: string;
  branchParentNodeId?: string;
};

export type DraftWireSyncHandler = (
  input: DraftWireSyncInput,
) => { draft: CanvasQuestionDraft; edges: WorkbenchEdge[] } | null;

let registeredSync: DraftWireSyncHandler | null = null;

/** Registered by canvas-drafts.ts on load so store.ts avoids circular imports with materials/registry.ts. */
export function registerDraftWireSync(handler: DraftWireSyncHandler): void {
  registeredSync = handler;
}

export function isDraftContextEdge(edge: WorkbenchEdge): boolean {
  return edge.data.isWatch !== true && edge.data.isEvidenceLineage !== true && edge.data.isRelationOverlay !== true;
}

/** Reasons a draft node refuses ad-hoc incoming context wires. */
export function draftWireRejectionReason(draft: CanvasQuestionDraft): string | null {
  if ('branchSendIntent' in draft && draft.branchSendIntent) return '请先修改并取消等待发送';
  if (draft.researchGoal?.protocol === 'research-opportunity.v1') {
    return '新成果／方法研究只使用明确输入的目标与 URL，为独立请求，不支持连入画布来源。';
  }
  if (draft.researchRevision?.verification) {
    return '核验分支固定引用原调查的配对证据卡，不支持新增连线来源。';
  }
  if (Object.hasOwn(draft.composition, 'hypothesisScope')) {
    return '账本研究草稿固定沿用原筛选范围，不支持新增连线来源。';
  }
  return null;
}

export function runDraftWireSync(
  input: DraftWireSyncInput,
): { draft: CanvasQuestionDraft; edges: WorkbenchEdge[] } | null {
  if (registeredSync) return registeredSync(input);
  const draft = input.node.data.questionDraft;
  if (!draft || draft.projectId !== input.projectId || input.node.data.canvasExecution || input.node.data.researchDelivery) {
    return null;
  }
  if (draftWireRejectionReason(draft)) return null;
  const uniqueSources = [...new Set(input.sourceNodeIds)];
  const nextIntent = uniqueSources.length === 0
    ? 'root'
    : uniqueSources.length > 1
      ? 'fan-in'
      : draft.intent === 'continue' ? 'continue' : 'branch';
  const edgePrefix = `${draft.requestId}:context:`;
  const nextEdges = input.edges.filter(edge => edge.target !== draft.requestId || !isDraftContextEdge(edge));
  for (const [index, source] of uniqueSources.entries()) {
    nextEdges.push({
      id: edgePrefix + source,
      source,
      target: draft.requestId,
      data: { contextOrder: index, createdAt: input.now },
    });
  }
  return {
    draft: {
      ...draft,
      intent: nextIntent,
      sourceNodeIds: uniqueSources,
      updatedAt: input.now,
    },
    edges: nextEdges,
  };
}
