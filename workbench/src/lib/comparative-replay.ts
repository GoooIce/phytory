import { useWorkbench, placeCanvasNodes } from '../store.ts';
import {
  computeDraftEdgePassModes,
  inspectCanvasDraft,
  prepareCanvasDraft,
  reconcileDraftContextEdges,
  type CanvasQuestionDraft,
} from './canvas-drafts.ts';
import { isExecutionContextEdge } from './execution-context.ts';
import {
  decodeGraph,
  isCompletedThoughtNode,
  isContentKind,
  resolveEdgeContextPassMode,
  type ContextPassMode,
  type RejectedExplorationState,
  type WorkbenchEdge,
  type WorkbenchNode,
} from './model.ts';
import { resolveLatestReplayReplacement } from './premise-drift.ts';

export { isCompletedThoughtNode };

export interface ComparativeReplayOptions {
  position?: { x: number; y: number };
  questionOverride?: string;
  openChannelOverride?: boolean;
  contextPassMode?: ContextPassMode;
  /** When true, automatically rewire replayed upstream sources to their latest non-archived replay siblings. */
  useLatestPremises?: boolean;
  /** Optional explicit upstream node ID replacement map (`oldSourceId -> newSourceId`). */
  sourceReplacements?: Readonly<Record<string, string>>;
}

function adjacentRootReplayPosition(
  source: WorkbenchNode,
  nodes: readonly WorkbenchNode[],
): { x: number; y: number } {
  const baseWidth = source.width ?? 408;
  const baseHeight = source.height ?? 240;
  const targetX = Math.round(source.position.x);
  let targetY = Math.round(source.position.y + baseHeight + 36);
  const overlapping = nodes
    .filter((candidate) => candidate.id !== source.id && candidate.data.kind !== 'frame' && !candidate.data.archived)
    .filter((candidate) => (
      targetX < candidate.position.x + (candidate.width ?? 408) + 24
      && targetX + baseWidth + 24 > candidate.position.x
    ))
    .sort((a, b) => a.position.y - b.position.y);
  for (const other of overlapping) {
    const otherHeight = other.height ?? 240;
    if (targetY + baseHeight + 36 <= other.position.y) break;
    const candidateY = Math.round(other.position.y + otherHeight + 36);
    if (targetY < candidateY) targetY = candidateY;
  }
  return { x: targetX, y: targetY };
}

/**
 * Derive an independent, editable Comparative Replay sibling draft (`replayOf: sourceNodeId`)
 * without ever mutating the original baseline Thought Node or its downstream edges.
 *
 * - Inherits question text, upstream context source wiring + dual-track `contextPassMode`,
 *   and execution channel overrides (`dshPreset`, `dshModel`, `dshReasoningEffort`, `forceFork`).
 * - Persists a non-blocking provenance edge (`isEvidenceLineage: true`, `edgeRole: 'provenance'`,
 *   `supersedesNodeId: sourceNodeId`) linking original -> replay sibling, strictly excluded from
 *   `isExecutionContextEdge` so the old node's answer is never injected as context.
 */
export function openComparativeReplayDraft(
  sourceNodeId: string,
  options: ComparativeReplayOptions = {},
): string {
  const state = useWorkbench.getState();
  if (!state.projectId || state.source !== 'project' || state.readOnly || state.presentation || state.switchingProject) {
    throw new Error('请先打开或新建一个可编辑的画布');
  }
  const source = state.nodes.find((node) => node.id === sourceNodeId && !node.data.archived);
  if (
    !source
    || source.data.kind !== 'thought'
    || source.data.workItemProjection
    || source.data.canvasResearchView !== undefined
  ) {
    throw new Error('请选择可对照重跑的思维节点');
  }

  const incomingEdges = state.edges
    .filter((edge) => edge.target === sourceNodeId && isExecutionContextEdge(edge))
    .sort((a, b) => (a.data.contextOrder ?? Number.MAX_SAFE_INTEGER) - (b.data.contextOrder ?? Number.MAX_SAFE_INTEGER));

  const validNodeIds = new Set(state.nodes.filter((n) => !n.data.archived).map((n) => n.id));
  const remapUpstreamId = (rawId: string): string => {
    const explicit = options.sourceReplacements?.[rawId];
    if (explicit && validNodeIds.has(explicit)) return explicit;
    if (options.useLatestPremises) {
      const latest = resolveLatestReplayReplacement(rawId, state.nodes);
      if (latest && latest !== sourceNodeId && validNodeIds.has(latest)) return latest;
    }
    return rawId;
  };

  const edgeSources = [...new Set(incomingEdges.map((edge) => remapUpstreamId(edge.source)))]
    .filter((id) => id !== sourceNodeId && validNodeIds.has(id));
  const draftSources = [...new Set((source.data.questionDraft?.sourceNodeIds ?? []).map(remapUpstreamId))]
    .filter((id) => id !== sourceNodeId && validNodeIds.has(id));
  const upstreamSourceIds = edgeSources.length > 0 ? edgeSources : draftSources;

  const explicitCarryEdge = incomingEdges.find(
    (edge) => resolveEdgeContextPassMode(edge, state.nodes, state.edges) === 'session-carry',
  );
  const remappedExplicitCarry = explicitCarryEdge ? remapUpstreamId(explicitCarryEdge.source) : undefined;
  const priorDraft = source.data.questionDraft;
  const remappedPriorBranchParent = priorDraft?.branchParentNodeId ? remapUpstreamId(priorDraft.branchParentNodeId) : undefined;
  const fallbackCarryParentId = remappedPriorBranchParent && upstreamSourceIds.includes(remappedPriorBranchParent)
    ? remappedPriorBranchParent
    : (upstreamSourceIds.length === 1 && priorDraft?.contextPassMode !== 'output-citation' ? upstreamSourceIds[0] : undefined);

  const rawInheritedCarryParentId = remappedExplicitCarry && upstreamSourceIds.includes(remappedExplicitCarry)
    ? remappedExplicitCarry
    : (
      incomingEdges.length === 0 && priorDraft?.contextPassMode !== 'output-citation'
        ? fallbackCarryParentId
        : undefined
    );
  const carryNode = rawInheritedCarryParentId ? state.nodes.find((n) => n.id === rawInheritedCarryParentId) : undefined;
  const inheritedCarryParentId = carryNode && !isContentKind(carryNode.data.kind) && !carryNode.data.researchExcerpt
    ? rawInheritedCarryParentId
    : undefined;

  const inheritedIntent: CanvasQuestionDraft['intent'] = upstreamSourceIds.length === 0
    ? 'root'
    : upstreamSourceIds.length > 1
      ? 'fan-in'
      : 'branch';

  const defaultPassMode: ContextPassMode | undefined = upstreamSourceIds.length === 0
    ? undefined
    : options.contextPassMode
      ?? (inheritedCarryParentId ? 'session-carry' : 'output-citation');

  const branchParentNodeId = upstreamSourceIds.length === 0
    ? undefined
    : defaultPassMode === 'session-carry'
      ? inheritedCarryParentId
      : (upstreamSourceIds.length === 1 ? upstreamSourceIds[0] : inheritedCarryParentId);

  const questionText = (options.questionOverride ?? source.data.question ?? '').trim() || source.data.question || '';
  const now = new Date().toISOString();
  const replayId = `replay-${crypto.randomUUID()}`;
  const composition = priorDraft?.composition
    ? structuredClone(priorDraft.composition)
    : { mode: 'entity' as const, condition: 'ln' as const, direction: 'both' as const, datasetVersion: null };

  const prepared = prepareCanvasDraft({
    projectId: state.projectId,
    requestId: replayId,
    nodes: state.nodes,
    edges: state.edges,
    intent: inheritedIntent,
    sourceNodeIds: upstreamSourceIds,
    ...(branchParentNodeId ? { branchParentNodeId } : {}),
    ...(defaultPassMode ? { contextPassMode: defaultPassMode } : {}),
    now,
    composition,
    ...(priorDraft?.researchGoal
      ? {
          researchGoal: {
            ...structuredClone(priorDraft.researchGoal),
            text: questionText || priorDraft.researchGoal.text,
          },
        }
      : {
          branchQuestionText: questionText.trim() || '请继续说明',
        }),
  });

  const draft: CanvasQuestionDraft = priorDraft?.researchGoal
    ? prepared
    : {
        ...prepared,
        question: questionText,
        branchDraftText: questionText,
      };

  const passModes = computeDraftEdgePassModes(draft, state.nodes);
  const wiredEdges = reconcileDraftContextEdges(state.edges, replayId, upstreamSourceIds, now, passModes);
  const provenanceEdge: WorkbenchEdge = {
    id: `replay-lineage-${source.id}-${replayId}`,
    source: source.id,
    target: replayId,
    data: {
      isCrossLink: true,
      isEvidenceLineage: true,
      edgeRole: 'provenance',
      supersedesNodeId: source.id,
      createdAt: now,
    },
  };
  const nextEdges = [...wiredEdges, provenanceEdge];

  // Validate draft integrity only when non-empty question or structured researchGoal is present;
  // allow opening an editable replay even if source question was empty.
  if (questionText.trim() !== '') {
    const inspection = inspectCanvasDraft(draft, { projectId: state.projectId, nodes: state.nodes, edges: nextEdges });
    if (inspection.reconciliation.length > 0) {
      throw new Error(inspection.reconciliation.join('\n'));
    }
  }

  const initialPos = options.position ?? (
    upstreamSourceIds.length === 0
      ? adjacentRootReplayPosition(source, state.nodes)
      : { x: source.position.x, y: source.position.y + (source.height ?? 240) + 36 }
  );

  const baseNode = decodeGraph({
    nodes: [{ id: replayId, position: initialPos, data: { question: draft.question } }],
  })!.nodes[0];

  const replayNode: WorkbenchNode = {
    ...baseNode,
    data: {
      ...baseNode.data,
      question: draft.question,
      questionDraft: draft,
      dshTurnState: 'draft',
      replayOf: source.id,
      researchPending: false,
      isRoot: inheritedIntent === 'root',
      isBranch: inheritedIntent !== 'root',
      createdAt: now,
      modifiedAt: now,
      ...(source.data.dshPreset !== undefined ? { dshPreset: source.data.dshPreset } : {}),
      ...(source.data.dshModel !== undefined ? { dshModel: source.data.dshModel } : {}),
      ...(source.data.dshReasoningEffort !== undefined ? { dshReasoningEffort: source.data.dshReasoningEffort } : {}),
      ...(source.data.forceFork !== undefined ? { forceFork: source.data.forceFork } : {}),
      ...(options.openChannelOverride ? { dshOverridePrompt: true } : {}),
    },
  };

  const combinedNodes = [...state.nodes, replayNode];
  const placedNodes = options.position || upstreamSourceIds.length === 0
    ? combinedNodes
    : placeCanvasNodes(combinedNodes, nextEdges, [replayId]);

  state.record();
  useWorkbench.setState({
    nodes: placedNodes,
    edges: nextEdges,
    dirty: true,
    revision: state.revision + 1,
    selectedId: replayId,
    selectedIds: [replayId],
    selectedEdgeId: null,
  });
  useWorkbench.getState().focusNode(replayId, { draftInput: true });
  return replayId;
}

/**
 * Pure canvas-only negative-result toggle for **探索否定（Rejected Exploration）**.
 * Strictly isolated to the Thought Node (`data.rejectedExploration`); never writes to
 * Hypothesis Ledger, Human Ledger, `/api/human-records`, or `.phytory/` work items.
 */
export function setNodeRejectedExploration(
  nodeId: string,
  rejected: boolean,
  reason?: string,
): RejectedExplorationState | undefined {
  useWorkbench.getState().setNodeRejectedExploration(nodeId, rejected, reason);
  return useWorkbench.getState().nodes.find((node) => node.id === nodeId)?.data.rejectedExploration;
}
