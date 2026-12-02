import type { CanvasQuestionDraft } from './canvas-drafts.ts';
import { isContentKind, type ContextPassMode, type WorkbenchEdge, type WorkbenchNode } from './model.ts';

export type DraftWireSyncInput = {
  projectId: string;
  node: WorkbenchNode;
  sourceNodeIds: string[];
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
  now: string;
  branchParentNodeId?: string;
  contextPassMode?: ContextPassMode;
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

/** True when a node can serve as a native Session Carry parent (non-archived thought node, not content/excerpt). */
export function isCarryableThoughtNode<T extends Pick<WorkbenchNode, 'data'>>(
  node: T | undefined,
): node is T {
  return Boolean(
    node
    && !node.data.archived
    && !isContentKind(node.data.kind)
    && !node.data.researchExcerpt,
  );
}

export interface DraftPassModeState<T extends Pick<WorkbenchNode, 'id' | 'data'> = WorkbenchNode> {
  isPeerFanIn: boolean;
  primaryParentId: string | undefined;
  primaryParent: T | undefined;
  canSessionCarry: boolean;
  effectivePassMode: ContextPassMode | null;
}

/**
 * Single source of truth for deriving an unsent draft's carryable parent and effective
 * dual-track context pass mode across cards, draft input, wire sync, and reference editing.
 */
export function resolveDraftPassModeState<T extends Pick<WorkbenchNode, 'id' | 'data'>>(
  draft: Pick<CanvasQuestionDraft, 'intent' | 'sourceNodeIds' | 'branchParentNodeId' | 'contextPassMode'>,
  nodes: readonly T[],
): DraftPassModeState<T> {
  const uniqueSources = [...new Set(draft.sourceNodeIds)];
  const isPeerFanIn = draft.intent === 'fan-in' && !draft.branchParentNodeId;
  const primaryParentId = isPeerFanIn
    ? undefined
    : (draft.branchParentNodeId ?? (uniqueSources.length === 1 ? uniqueSources[0] : undefined));
  const primaryParent = primaryParentId ? nodes.find(node => node.id === primaryParentId) : undefined;
  const canSessionCarry = isCarryableThoughtNode(primaryParent);
  const effectivePassMode: ContextPassMode | null = uniqueSources.length === 0
    ? null
    : !canSessionCarry
      ? 'output-citation'
      : (draft.contextPassMode ?? 'session-carry');
  return {
    isPeerFanIn,
    primaryParentId,
    primaryParent,
    canSessionCarry,
    effectivePassMode,
  };
}

/**
 * Derive canonical per-source `contextPassMode` for all incoming context edges of an unsent draft:
 * - Single carry-eligible thought parent follows `draft.contextPassMode ?? 'session-carry'`.
 * - Extra attached Reference Sources / cross-node Output Citations, content/excerpt parents, and
 *   multi-source peer fan-ins always receive `'output-citation'`.
 */
export function computeDraftEdgePassModes(
  draft: Pick<CanvasQuestionDraft, 'intent' | 'sourceNodeIds' | 'branchParentNodeId' | 'contextPassMode'>,
  nodes: readonly Pick<WorkbenchNode, 'id' | 'data'>[],
): Map<string, ContextPassMode> {
  const uniqueSources = [...new Set(draft.sourceNodeIds)];
  const passModes = new Map<string, ContextPassMode>();
  if (uniqueSources.length === 0) return passModes;
  const { primaryParentId, canSessionCarry, effectivePassMode } = resolveDraftPassModeState(draft, nodes);
  const primaryMode: ContextPassMode = effectivePassMode ?? 'output-citation';
  for (const sourceId of uniqueSources) {
    passModes.set(
      sourceId,
      sourceId === primaryParentId && canSessionCarry ? primaryMode : 'output-citation',
    );
  }
  return passModes;
}

/**
 * Losslessly reconcile incoming context edges for an unsent draft node.
 * Preserves each surviving non-cross-link incoming edge in place (retaining original `id`,
 * `data.createdAt`, `data.contextDepth`, and any unknown top-level/data fields mapped by
 * `encodeGraph` via `decoded.rawEdges.get(edge.id)`), updating `contextOrder` and optional `contextPassMode`.
 * Creates canonical `${requestId}:context:${source}` edges solely for genuinely new sources.
 */
export function reconcileDraftContextEdges(
  edges: readonly WorkbenchEdge[],
  requestId: string,
  sourceNodeIds: readonly string[],
  now: string,
  passModes?: ReadonlyMap<string, ContextPassMode>,
): WorkbenchEdge[] {
  const uniqueSources = [...new Set(sourceNodeIds)];
  const sourceOrder = new Map(uniqueSources.map((sourceId, index) => [sourceId, index]));
  const matchedSources = new Set<string>();
  const nextEdges: WorkbenchEdge[] = [];
  for (const edge of edges) {
    if (edge.target !== requestId || !isDraftContextEdge(edge)) {
      nextEdges.push(edge);
      continue;
    }
    const order = sourceOrder.get(edge.source);
    if (order === undefined || edge.data.isCrossLink === true || matchedSources.has(edge.source)) {
      continue;
    }
    matchedSources.add(edge.source);
    const nextPassMode = passModes?.get(edge.source);
    nextEdges.push({
      ...edge,
      data: {
        ...edge.data,
        contextOrder: order,
        ...(nextPassMode ? { contextPassMode: nextPassMode } : {}),
      },
    });
  }
  const edgePrefix = `${requestId}:context:`;
  for (const [index, source] of uniqueSources.entries()) {
    if (matchedSources.has(source)) continue;
    const nextPassMode = passModes?.get(source);
    nextEdges.push({
      id: edgePrefix + source,
      source,
      target: requestId,
      data: {
        contextOrder: index,
        createdAt: now,
        ...(nextPassMode ? { contextPassMode: nextPassMode } : {}),
      },
    });
  }
  return nextEdges;
}

/** Reasons a draft node refuses ad-hoc incoming context wires. */
export function draftWireRejectionReason(draft: CanvasQuestionDraft): string | null {
  if ('branchSendIntent' in draft && draft.branchSendIntent) return '请先修改并取消等待发送';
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
  const nextEdges = reconcileDraftContextEdges(input.edges, draft.requestId, uniqueSources, input.now);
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
