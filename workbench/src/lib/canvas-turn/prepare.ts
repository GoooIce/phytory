import type { WorkbenchStoreInstance } from '../../store.ts';
import { canWriteGraph } from '../canvas-graph-transaction.ts';
import {
  isCarryableThoughtNode,
  inspectCanvasDraft,
} from '../canvas-drafts.ts';
import { inheritedCanvasWorkspace } from '../canvas-workspace-selection.ts';
import {
  toDynamicSkillMountRecord,
  type DynamicSkillMountRecord,
} from '../domain-mode-mounting.ts';
import { toCanvasModelId } from '../dsh-model-id.ts';
import { localizePresetLabel } from '../execution-channel.ts';
import { compileExecutionContext } from '../execution-context.ts';
import { runDynamicSkillMountForTurn } from '../host-turn-runtime.ts';
import { appendShortCodeLegendToPrompt } from '../inline-citations.ts';
import { markUsedReferenceEdges } from '../materials/context-summary.ts';
import {
  diffReferenceSourceNodePatch,
  reconcileWorkspaceReferences,
} from '../materials/reference-lifecycle.ts';
import {
  collectWiredReferenceNodeIds,
  inspectReferenceSourcesForSubmission,
  ReferenceSourceGateError,
} from '../materials/reference-submission-gate.ts';
import { flushPendingImportedCopiesForProject } from '../materials/workspace-reference.ts';
import {
  isCompletedThoughtNode,
  isContextEdge,
  resolveEdgeContextPassMode,
  type ContextPassMode,
  type WorkbenchEdge,
  type WorkbenchGraph,
  type WorkbenchNode,
} from '../model.ts';
import { flushPendingExcerptsForProject } from '../pending-excerpts.ts';
import {
  prepareResearchSubmission,
  type ResearchSubmissionAttachment,
  type ResearchSubmissionSnapshot,
} from '../structured-research/index.ts';
import {
  buildTurnProvenanceSnapshot,
  type DispatchableTurnStrategy,
} from '../turn-provenance.ts';
import { readWorkspaceConvention } from '../workspace-conventions.ts';
import { collectCanvasStageRoutingSummary } from './finalize.ts';
import {
  DEFAULT_DSH_PRESET,
  isTurnContextWritable,
  isTurnTargetWritable,
  SessionCarryBlockedError,
  type CanvasTurnDeps,
  type InternalPrepareThoughtTurnInput,
  type PreparedThoughtTurn,
  type PreparedUsedEdgePlan,
  type ReconciledReferencesSnapshot,
  type TurnSessionStrategy,
} from './types.ts';

/**
 * Pure explicit dual-track routing law (ADR-0012 §1):
 * - Root node (no sources) -> `create` (`passMode: 'root'`, `compileContext: false`).
 * - Explicit `output-citation` draft, multi-source peer fan-in, cross-branch wire, or content/excerpt parent ->
 *   `create` (`passMode: 'output-citation'`, `compileContext: true`) using strict single-node Output Citation.
 * - Single carry-eligible thought parent in `session-carry` mode:
 *   - Additional attached Reference Sources or cross-node Output Citations are kept in `extraSourceIds`
 *     and injected incrementally instead of silently dropping parent session history.
 *   - Missing parent host session or incompatible preset switch -> `blocked` (never silently degrades to `create`).
 *   - Sibling occupation counts ONLY siblings that actually carried the parent session (never `output-citation` siblings).
 *   - First child -> `continue`; subsequent siblings or `forceFork` -> native `fork`.
 */
export function resolveTurnSessionStrategy(input: {
  nodeId: string;
  targetPreset: string;
  sourceNodeIds: readonly string[];
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
  forceFork?: boolean;
  branchParentNodeId?: string;
  contextPassMode?: ContextPassMode;
}): TurnSessionStrategy {
  const { nodeId, targetPreset, sourceNodeIds, nodes, edges, forceFork } = input;
  const preset = targetPreset.trim() || DEFAULT_DSH_PRESET;
  const uniqueSources = [...new Set(sourceNodeIds)].filter(id => id !== nodeId);
  if (uniqueSources.length === 0) {
    return { kind: 'create', preset, compileContext: false, passMode: 'root' };
  }

  const targetNode = nodes.find(node => node.id === nodeId);
  const draft = targetNode?.data.questionDraft;
  const draftPassMode = input.contextPassMode ?? draft?.contextPassMode;
  const branchParentId = input.branchParentNodeId ?? draft?.branchParentNodeId;

  if (draftPassMode === 'output-citation') {
    return { kind: 'create', preset, compileContext: true, passMode: 'output-citation' };
  }

  const incomingContextEdges = edges.filter(edge => edge.target === nodeId && isContextEdge(edge));
  const explicitCarryEdges = incomingContextEdges.filter(
    edge => edge.data.contextPassMode === 'session-carry' && uniqueSources.includes(edge.source),
  );

  let carryParentId: string | undefined;
  if (explicitCarryEdges.length === 1) {
    carryParentId = explicitCarryEdges[0].source;
  } else if (explicitCarryEdges.length > 1) {
    return { kind: 'create', preset, compileContext: true, passMode: 'output-citation' };
  } else if (branchParentId && uniqueSources.includes(branchParentId)) {
    const parentEdge = incomingContextEdges.find(edge => edge.source === branchParentId);
    if (parentEdge?.data.contextPassMode === 'output-citation' || parentEdge?.data.isCrossLink === true) {
      return { kind: 'create', preset, compileContext: true, passMode: 'output-citation' };
    }
    carryParentId = branchParentId;
  } else if (uniqueSources.length === 1) {
    const soleSource = uniqueSources[0];
    const soleEdge = incomingContextEdges.find(edge => edge.source === soleSource);
    const resolvedSoleMode = soleEdge
      ? resolveEdgeContextPassMode(soleEdge, nodes, edges)
      : 'session-carry';
    if (resolvedSoleMode === 'output-citation') {
      return { kind: 'create', preset, compileContext: true, passMode: 'output-citation' };
    }
    carryParentId = soleSource;
  } else {
    return { kind: 'create', preset, compileContext: true, passMode: 'output-citation' };
  }

  const parent = nodes.find(node => node.id === carryParentId);
  if (!isCarryableThoughtNode(parent)) {
    return { kind: 'create', preset, compileContext: true, passMode: 'output-citation' };
  }

  const parentSessionId = parent.data.dshSessionId
    ?? parent.data.canvasExecution?.sessionId
    ?? parent.data.importSessionId
    ?? parent.data.researchSessionId;
  if (!parentSessionId) {
    return {
      kind: 'blocked',
      preset,
      compileContext: false,
      reasonCode: 'parent-session-missing',
      reason: '父节点缺少可延续的宿主会话，无法以「会话延续」发送；请改用「仅引输出」发送。',
      carryParentId: parent.id,
      canFallbackToOutputCitation: true,
    };
  }

  const parentPreset = parent.data.dshPreset ?? DEFAULT_DSH_PRESET;
  if (parentPreset !== preset) {
    return {
      kind: 'blocked',
      preset,
      compileContext: false,
      reasonCode: 'preset-mismatch',
      reason: `当前执行模式（${localizePresetLabel(preset)}）与父节点会话模式（${localizePresetLabel(parentPreset)}）不兼容，无法原生延续会话；请切回原模式或改用「仅引输出」发送。`,
      carryParentId: parent.id,
      canFallbackToOutputCitation: true,
    };
  }

  const extraSourceIds: string[] = [];
  const extraSeen = new Set<string>([nodeId, parent.id]);
  for (const id of uniqueSources) {
    if (extraSeen.has(id)) continue;
    extraSeen.add(id);
    extraSourceIds.push(id);
  }
  for (const edge of incomingContextEdges) {
    if (extraSeen.has(edge.source)) continue;
    extraSeen.add(edge.source);
    extraSourceIds.push(edge.source);
  }

  const otherChildUsingSession = nodes.some(candidate => {
    if (candidate.id === nodeId || candidate.id === parent.id || candidate.data.archived) return false;
    if (candidate.data.dshSessionId === parentSessionId) return true;
    const hasExecuted = Boolean(candidate.data.dshSessionId || candidate.data.canvasExecution || candidate.data.response);
    if (!hasExecuted) return false;
    return edges.some(edge => (
      edge.source === parent.id
      && edge.target === candidate.id
      && resolveEdgeContextPassMode(edge, nodes, edges) === 'session-carry'
    ));
  });

  if (forceFork === true || otherChildUsingSession) {
    const atSeq = parent.data.dshTurnSeq ?? parent.data.canvasExecution?.endSeq;
    return {
      kind: 'fork',
      parentSessionId,
      ...(typeof atSeq === 'number' ? { atSeq } : {}),
      preset,
      carryParentId: parent.id,
      compileContext: false,
      extraSourceIds,
    };
  }
  return {
    kind: 'continue',
    sessionId: parentSessionId,
    preset,
    carryParentId: parent.id,
    compileContext: false,
    extraSourceIds,
  };
}

// ---------------------------------------------------------------------------
// Guarded in-memory live node patch on an injected WorkbenchStoreInstance
// ---------------------------------------------------------------------------

export function patchTurnNodeLive(
  store: WorkbenchStoreInstance,
  projectId: string,
  nodeId: string,
  patch: Partial<WorkbenchNode['data']>,
): boolean {
  const tx = store.store.getState().transactGraph(
    'graph-edit',
    {
      projectId,
      requireReady: true,
      requireProject: true,
      targetNodeIds: [nodeId],
    },
    (current) => {
      const target = current.nodes.find(item => item.id === nodeId);
      if (!target || target.data.archived) return null;
      return {
        nodes: current.nodes.map(item => (item.id === nodeId
          ? { ...item, data: { ...item.data, ...patch, modifiedAt: new Date().toISOString() } }
          : item)),
        markDirty: false,
        bumpRevision: true,
      };
    },
  );
  return tx.ok && tx.changed;
}

// ---------------------------------------------------------------------------
// Single canonical excerpt normalizer & material TOCTOU guard
// ---------------------------------------------------------------------------

export function normalizeExcerptForCompare(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  const copy = { ...(value as Record<string, unknown>) };
  delete copy.persistedPath;
  delete copy.persistenceStatus;
  delete copy.workspaceId;
  return copy;
}

export function assertMaterialSelectionUnchanged(
  currentNodes: readonly WorkbenchNode[],
  initialMaterials: readonly WorkbenchNode[],
  expectedById?: ReadonlyMap<string, WorkbenchNode> | null,
): void {
  for (const original of initialMaterials) {
    const baseline = expectedById?.get(original.id) ?? original;
    const current = currentNodes.find(item => item.id === original.id);
    if (
      !current
      || JSON.stringify(current.data.researchFile) !== JSON.stringify(baseline.data.researchFile)
      || JSON.stringify(normalizeExcerptForCompare(current.data.researchExcerpt))
        !== JSON.stringify(normalizeExcerptForCompare(baseline.data.researchExcerpt))
      || current.data.question !== baseline.data.question
    ) {
      throw new Error('引用资料选择已变化，请重新发送');
    }
  }
}

function isMaterialSourceNode(node: WorkbenchNode | undefined): boolean {
  if (!node || node.data.archived) return false;
  return node.data.kind === 'file'
    || node.data.kind === 'note'
    || node.data.kind === 'link'
    || Boolean(node.data.researchExcerpt);
}

export interface ReconcileAndGateReferenceSourcesInput {
  projectId: string;
  nodeId: string;
  sourceNodeIds: readonly string[];
  nodes: readonly WorkbenchNode[];
  edges: readonly WorkbenchEdge[];
  workspaceId?: string;
}

export async function reconcileAndGateReferenceSources(
  input: ReconcileAndGateReferenceSourcesInput,
  deps: Pick<CanvasTurnDeps, 'store' | 'materials'>,
): Promise<ReconciledReferencesSnapshot> {
  const wiredIds = collectWiredReferenceNodeIds(input.nodes, input.sourceNodeIds, input.edges, input.nodeId);
  const prepTargetIds = [...new Set([...input.sourceNodeIds, ...wiredIds])];
  const prepTargetSet = new Set(prepTargetIds);
  let effectiveNodes = [...input.nodes];
  const driftedNodeIds = new Set<string>();
  let didAsyncPrep = false;

  if (input.workspaceId && prepTargetIds.length > 0) {
    didAsyncPrep = true;
    const shouldContinue = () => canWriteGraph(deps.store.store.getState(), 'graph-edit').ok;
    const commitPatch = ({ projectId, nodeId, patch }: { projectId: string; nodeId: string; patch: Partial<WorkbenchNode['data']> }) => {
      patchTurnNodeLive(deps.store, projectId, nodeId, patch);
    };

    const flushedExcerpts = await flushPendingExcerptsForProject(
      input.projectId,
      input.workspaceId,
      {
        nodes: effectiveNodes,
        host: deps.materials,
        shouldContinue,
        commitPatch,
      },
    );
    if (flushedExcerpts.size > 0) {
      effectiveNodes = effectiveNodes.map(node => {
        const relativePath = flushedExcerpts.get(node.id);
        if (!relativePath || !node.data.researchExcerpt || typeof node.data.researchExcerpt !== 'object') return node;
        return {
          ...node,
          data: {
            ...node.data,
            researchExcerpt: {
              ...(node.data.researchExcerpt as Record<string, unknown>),
              persistedPath: relativePath,
              workspaceId: input.workspaceId,
              persistenceStatus: 'persisted',
            },
          },
        };
      });
    }

    const wiredNodes = effectiveNodes.filter(node => prepTargetSet.has(node.id));
    const flushedPatches = new Map<string, Partial<WorkbenchNode['data']>>();
    const flushedImports = await flushPendingImportedCopiesForProject(
      input.projectId,
      input.workspaceId,
      {
        nodes: wiredNodes,
        host: deps.materials,
        shouldContinue,
        onNodeUpdated: (updatedId, patch) => {
          flushedPatches.set(updatedId, patch);
        },
        commitPatch,
      },
    ).catch(() => new Map<string, string>());
    if (flushedImports.size > 0) {
      effectiveNodes = effectiveNodes.map(node => {
        const relativePath = flushedImports.get(node.id);
        if (!relativePath) return node;
        const fullPatch = flushedPatches.get(node.id);
        return {
          ...node,
          data: {
            ...node.data,
            sourceOrigin: 'imported-copy',
            workspacePath: relativePath,
            workspacePathStatus: 'matched',
            workspacePathCandidates: [relativePath],
            ...(fullPatch ?? {}),
          },
        };
      });
    }

    const reconciled = await reconcileWorkspaceReferences({
      nodes: effectiveNodes,
      workspaceId: input.workspaceId,
      targetNodeIds: prepTargetIds,
      includeHash: true,
      refreshFolders: false,
      host: deps.materials,
    });
    if (reconciled.ok) {
      effectiveNodes = reconciled.updatedNodes;
      for (const driftedId of reconciled.driftedNodeIds) {
        driftedNodeIds.add(driftedId);
      }
    }
  }

  if (didAsyncPrep) {
    const workingByIdPreGate = new Map(input.nodes.map(item => [item.id, item]));
    const activeAfterPrep = deps.store.store.getState();
    if (activeAfterPrep.source === 'project' && activeAfterPrep.projectId === input.projectId) {
      for (const updated of effectiveNodes) {
        const orig = workingByIdPreGate.get(updated.id);
        if (!orig) continue;
        const patch = diffReferenceSourceNodePatch(orig, updated);
        if (Object.keys(patch).length > 0) {
          patchTurnNodeLive(deps.store, input.projectId, updated.id, patch);
        }
      }
    }
  }

  // Fail-closed Reference Source gate (ADR-0011) BEFORE any host createSession / dispatching claim
  const gateReport = inspectReferenceSourcesForSubmission(effectiveNodes, input.sourceNodeIds, {
    edges: input.edges,
    requestId: input.nodeId,
    workspaceId: input.workspaceId,
  });
  if (gateReport.hasBlocking) {
    throw new ReferenceSourceGateError(gateReport.blocking);
  }

  return { effectiveNodes, driftedNodeIds, didAsyncPrep };
}

function assertPostAwaitTargetWritable(
  store: WorkbenchStoreInstance,
  input: InternalPrepareThoughtTurnInput,
  expectedNodes?: readonly WorkbenchNode[],
): void {
  const latestCtx = store.store.getState();
  const isTargetActive = latestCtx.source === 'project' && latestCtx.projectId === input.projectId;
  if (!isTurnContextWritable(latestCtx, {
    targetProjectId: input.projectId,
    allowOffscreenProject: Boolean(input.otherProject),
  })) {
    throw new Error(input.track === 'structured' ? '当前画布或节点不可编辑，未发送' : '当前画布或节点状态已变更，未发送');
  }
  if (isTargetActive) {
    const latestNode = latestCtx.nodes.find(item => item.id === input.nodeId);
    if (!latestNode || latestNode.data.archived) {
      throw new Error(latestNode?.data.archived ? '已归档节点不可继续运行' : '目标节点已不存在');
    }
    if (input.initialMaterialSnapshot && input.initialMaterialSnapshot.length > 0) {
      const expectedById = expectedNodes
        ? new Map(expectedNodes.map(item => [item.id, item]))
        : null;
      assertMaterialSelectionUnchanged(latestCtx.nodes, input.initialMaterialSnapshot, expectedById);
    }
  }
}

export async function prepareThoughtTurnInternal(
  input: InternalPrepareThoughtTurnInput,
  deps: CanvasTurnDeps,
  internalReconciled?: ReconciledReferencesSnapshot,
): Promise<PreparedThoughtTurn> {
  const ctx = deps.store.store.getState();
  const allowOffscreen = Boolean(input.otherProject);
  if (!isTurnContextWritable(ctx, { targetProjectId: input.projectId, allowOffscreenProject: allowOffscreen })) {
    throw new Error(input.track === 'structured' ? '请在原画布中保存并选择问题草稿' : '请先打开可编辑画布');
  }

  const workingNodes = input.nodes ?? ctx.nodes;
  const workingEdges = input.edges ?? ctx.edges;
  const targetNode = workingNodes.find(item => item.id === input.nodeId);
  if (!targetNode || targetNode.data.archived) {
    throw new Error(
      input.track === 'structured'
        ? '请在原画布中保存并选择问题草稿'
        : (targetNode?.data.archived ? '已归档节点不可继续运行' : '目标节点已不存在'),
    );
  }

  const trimmedQuestion = input.rawQuestion.trim();
  if (input.track === 'dsh') {
    if (!trimmedQuestion) throw new Error('请输入问题内容');
    if (targetNode.data.dshTurnState === 'running' || targetNode.data.dshTurnState === 'waiting') {
      throw new Error('该节点正在执行中，请勿重复提交');
    }
    if (isCompletedThoughtNode(targetNode)) {
      throw new Error('已完成思维节点不可原地重跑，请使用「对照重跑」派生新节点');
    }
  } else if (!input.draft) {
    throw new Error('请在原画布中保存并选择问题草稿');
  }

  const effectiveSourceNodeIds = input.sourceNodeIds.length > 0
    ? [...new Set(input.sourceNodeIds)]
    : (targetNode.data.questionDraft?.sourceNodeIds
      ?? workingEdges
        .filter(edge => edge.target === input.nodeId && isContextEdge(edge))
        .map(edge => edge.source));
  const effectiveEdges = workingEdges;

  const preset = input.track === 'structured'
    ? (input.preset?.trim() || (input.draft?.researchGoal ? 'research' : DEFAULT_DSH_PRESET))
    : ((input.preset ?? targetNode.data.dshPreset ?? ctx.agentPreset ?? DEFAULT_DSH_PRESET).trim() || DEFAULT_DSH_PRESET);
  const model = toCanvasModelId(input.model ?? targetNode.data.dshModel ?? ctx.agentModel ?? 'harness/agent');
  const resolvedEffortRaw = input.reasoningEffort !== undefined
    ? input.reasoningEffort
    : (targetNode.data.dshReasoningEffort !== undefined
      ? targetNode.data.dshReasoningEffort
      : ctx.agentReasoningEffort);
  const reasoningEffort = typeof resolvedEffortRaw === 'string' && resolvedEffortRaw.trim() !== ''
    ? resolvedEffortRaw.trim()
    : undefined;

  const resumeSid = input.track === 'dsh' ? input.resumeSessionId?.trim() : undefined;
  const isResumingSession = Boolean(resumeSid);

  let strategy: DispatchableTurnStrategy | null = null;
  let structuredCompiledIds: string[] = [];
  let structuredMaterialIds: string[] = [];

  if (input.track === 'structured') {
    const draft = input.draft!;
    if (input.compiledSourceIds) {
      structuredCompiledIds = [...input.compiledSourceIds];
    } else {
      const checked = inspectCanvasDraft(draft, {
        projectId: input.projectId,
        requestId: input.nodeId,
        nodes: workingNodes,
        edges: effectiveEdges,
      });
      structuredCompiledIds = checked.compilation.sources.map(src => src.nodeId);
      structuredMaterialIds = checked.compilation.sources
        .filter(src => src.layer === 'material')
        .map(src => src.nodeId);
    }
    const allSourceIds = [...new Set([...effectiveSourceNodeIds, ...structuredCompiledIds])];
    if (input.compiledSourceIds) {
      const nodeById = new Map(workingNodes.map(item => [item.id, item]));
      structuredMaterialIds = allSourceIds.filter(
        id => isMaterialSourceNode(nodeById.get(id)),
      );
    }
    strategy = {
      kind: 'create',
      preset,
      compileContext: allSourceIds.length > 0,
      passMode: allSourceIds.length > 0 ? 'output-citation' : 'root',
    };
  } else if (!isResumingSession) {
    const resolved = resolveTurnSessionStrategy({
      nodeId: input.nodeId,
      targetPreset: preset,
      sourceNodeIds: effectiveSourceNodeIds,
      nodes: workingNodes,
      edges: effectiveEdges,
      forceFork: targetNode.data.forceFork,
      branchParentNodeId: targetNode.data.questionDraft?.branchParentNodeId,
      contextPassMode: targetNode.data.questionDraft?.contextPassMode,
    });
    if (resolved.kind === 'blocked') {
      throw new SessionCarryBlockedError({
        reasonCode: resolved.reasonCode,
        reason: resolved.reason,
        carryParentId: resolved.carryParentId,
        canFallbackToOutputCitation: true,
      });
    }
    strategy = resolved;
  }

  const workspaceId = input.workspaceId
    ?? input.draft?.workspaceId
    ?? targetNode.data.questionDraft?.workspaceId
    ?? inheritedCanvasWorkspace(input.projectId, effectiveSourceNodeIds, workingNodes)
    ?? (!allowOffscreen && ctx.phytoryWorkspaceId ? ctx.phytoryWorkspaceId : undefined);

  // Single-pass Reference Source flush + stat/drift reconciliation (internal reuse only)
  let reconciledNodes: WorkbenchNode[];
  let driftedNodeIds: Set<string>;
  let didAsyncPrep: boolean;
  if (internalReconciled) {
    const reconciledById = new Map(internalReconciled.effectiveNodes.map(item => [item.id, item]));
    reconciledNodes = workingNodes.map(item => reconciledById.get(item.id) ?? item);
    driftedNodeIds = internalReconciled.driftedNodeIds;
    didAsyncPrep = false;
    const gateReport = inspectReferenceSourcesForSubmission(reconciledNodes, effectiveSourceNodeIds, {
      edges: effectiveEdges,
      requestId: input.nodeId,
      workspaceId,
    });
    if (gateReport.hasBlocking) {
      throw new ReferenceSourceGateError(gateReport.blocking);
    }
  } else {
    const reconciled = await reconcileAndGateReferenceSources(
      {
        projectId: input.projectId,
        nodeId: input.nodeId,
        sourceNodeIds: effectiveSourceNodeIds,
        nodes: workingNodes,
        edges: effectiveEdges,
        workspaceId,
      },
      deps,
    );
    reconciledNodes = reconciled.effectiveNodes;
    driftedNodeIds = reconciled.driftedNodeIds;
    didAsyncPrep = reconciled.didAsyncPrep;
  }
  if (didAsyncPrep) {
    assertPostAwaitTargetWritable(deps.store, input, reconciledNodes);
  }
  let effectiveNodes = reconciledNodes;

  let promptText = input.track === 'structured' ? input.rawQuestion : trimmedQuestion;
  let researchSendSnapshot: ResearchSubmissionSnapshot | undefined;
  let attachments: ResearchSubmissionAttachment[] = [];
  let consumedSourceIds: string[] = [];

  const applyResearchPrep = async (
    basePrompt: string,
    materialNodes: WorkbenchNode[],
    materialIds: string[],
    protocol?: 'investigation.v1',
    includeConvention = true,
  ) => {
    const prepared = await prepareResearchSubmission(
      basePrompt,
      materialNodes,
      materialIds,
      workspaceId,
      protocol,
      {
        projectId: input.projectId,
        includeConvention,
        host: deps.materials,
        edges: effectiveEdges,
        requestId: input.nodeId,
        skipFlushAndReconcile: true,
        skipGate: true,
        driftedNodeIds,
        readConvention: readWorkspaceConvention,
      },
    );
    promptText = prepared.text;
    researchSendSnapshot = prepared.snapshot;
    attachments = prepared.attachments;
    if (prepared.updatedNodes.length > 0) {
      const byId = new Map(prepared.updatedNodes.map(item => [item.id, item]));
      effectiveNodes = effectiveNodes.map(item => byId.get(item.id) ?? item);
    }
    assertPostAwaitTargetWritable(deps.store, input, effectiveNodes);
  };

  if (input.track === 'structured') {
    const draft = input.draft!;
    const materialNodes = effectiveNodes.filter(item => structuredMaterialIds.includes(item.id));
    await applyResearchPrep(promptText, materialNodes, structuredMaterialIds, draft.researchGoal?.protocol, true);
    consumedSourceIds = [...new Set([...effectiveSourceNodeIds, ...structuredCompiledIds])];
  } else if (!isResumingSession && strategy) {
    if (strategy.kind === 'create' && strategy.compileContext && effectiveSourceNodeIds.length > 0) {
      const compiled = compileExecutionContext({
        projectId: input.projectId,
        requestId: input.nodeId,
        question: trimmedQuestion,
        intent: effectiveSourceNodeIds.length > 1 ? 'fan-in' : 'branch',
        sourceNodeIds: effectiveSourceNodeIds,
        nodes: effectiveNodes,
        edges: effectiveEdges,
        omitMaterials: true,
      });
      promptText = compiled.text || trimmedQuestion;
      consumedSourceIds = compiled.sources.map(src => src.nodeId);
      const materialIds = compiled.sources
        .filter(src => src.layer === 'material')
        .map(src => src.nodeId);
      const materialNodes = effectiveNodes.filter(item => materialIds.includes(item.id));
      if (materialNodes.length > 0 || workspaceId) {
        await applyResearchPrep(promptText, materialNodes, materialIds, undefined, true);
      }
    } else if ((strategy.kind === 'continue' || strategy.kind === 'fork') && strategy.extraSourceIds.length > 0) {
      const extraIds = [...strategy.extraSourceIds];
      const compiled = compileExecutionContext({
        projectId: input.projectId,
        requestId: input.nodeId,
        question: trimmedQuestion,
        intent: extraIds.length > 1 ? 'fan-in' : 'branch',
        sourceNodeIds: extraIds,
        nodes: effectiveNodes,
        edges: effectiveEdges,
        omitMaterials: true,
        incremental: true,
      });
      promptText = compiled.text || trimmedQuestion;
      consumedSourceIds = compiled.sources.map(src => src.nodeId);
      const materialIds = compiled.sources
        .filter(src => src.layer === 'material')
        .map(src => src.nodeId);
      const materialNodes = effectiveNodes.filter(item => materialIds.includes(item.id));
      if (materialNodes.length > 0) {
        await applyResearchPrep(promptText, materialNodes, materialIds, undefined, false);
      }
    } else if (workspaceId && strategy.kind === 'create') {
      await applyResearchPrep(promptText, [], [], undefined, true);
    }
  }

  const displayQuestion = input.track === 'structured'
    ? input.draft!.question
    : (input.preserveQuestion && targetNode.data.question.trim() ? targetNode.data.question : trimmedQuestion);

  // Freeze turnProvenance (preserving existing frozen provenance on resumeSessionId retries)
  let turnProvenance = isResumingSession ? targetNode.data.turnProvenance : undefined;
  if (!turnProvenance) {
    let provenanceStrategy: DispatchableTurnStrategy;
    if (strategy) {
      provenanceStrategy = strategy;
    } else {
      const incomingContextEdges = workingEdges.filter(
        edge => edge.target === input.nodeId && isContextEdge(edge),
      );
      const realCarryEdges = incomingContextEdges.filter(
        edge => resolveEdgeContextPassMode(edge, effectiveNodes, workingEdges) === 'session-carry',
      );
      const carryCandidate = realCarryEdges.length === 1
        ? effectiveNodes.find(item => item.id === realCarryEdges[0].source)
        : undefined;
      if (carryCandidate && isCarryableThoughtNode(carryCandidate) && resumeSid) {
        const extraSourceIds = effectiveSourceNodeIds.filter(id => id !== input.nodeId && id !== carryCandidate.id);
        provenanceStrategy = {
          kind: 'continue',
          sessionId: resumeSid,
          preset,
          carryParentId: carryCandidate.id,
          compileContext: false,
          extraSourceIds,
        };
      } else {
        provenanceStrategy = {
          kind: 'create',
          preset,
          compileContext: false,
          passMode: effectiveSourceNodeIds.length > 0 ? 'output-citation' : 'root',
        };
      }
    }
    turnProvenance = buildTurnProvenanceSnapshot({
      requestNodeId: input.nodeId,
      question: displayQuestion,
      strategy: provenanceStrategy,
      sourceNodeIds: input.track === 'structured' ? consumedSourceIds : effectiveSourceNodeIds,
      nodes: effectiveNodes,
      materials: researchSendSnapshot?.materials,
    });
  }

  // Short-code legend injection (skipped on resumeSessionId retries)
  if (!isResumingSession && turnProvenance.shortCodeIndex && turnProvenance.shortCodeIndex.length > 0) {
    if (input.track === 'structured') {
      const compiledNodeIds = new Set(structuredCompiledIds);
      const promptLegendIndex = turnProvenance.shortCodeIndex.map(entry => (
        entry.kind === 'node' && entry.nodeId && compiledNodeIds.has(entry.nodeId)
          ? { ...entry, label: entry.nodeId }
          : entry
      ));
      promptText = appendShortCodeLegendToPrompt(promptText, promptLegendIndex, turnProvenance.nodes);
    } else {
      promptText = appendShortCodeLegendToPrompt(promptText, turnProvenance.shortCodeIndex, turnProvenance.nodes);
    }
  }

  if (input.track === 'dsh' && ctx.agentRole && strategy?.kind === 'create') {
    promptText = `[角色设定：${ctx.agentRole.name}]\n${ctx.agentRole.prompt}\n\n${promptText}`;
  }

  // Compute canonical minimal patches for any updated Reference Source nodes (#124)
  const workingById = new Map(workingNodes.map(item => [item.id, item]));
  const materialNodePatches = new Map<string, Partial<WorkbenchNode['data']>>();
  for (const updated of effectiveNodes) {
    const orig = workingById.get(updated.id);
    if (!orig) continue;
    const patch = diffReferenceSourceNodePatch(orig, updated);
    if (Object.keys(patch).length > 0) {
      materialNodePatches.set(updated.id, patch);
    }
  }

  const finalConsumedSourceIds = input.track === 'structured'
    ? consumedSourceIds
    : [...new Set([...effectiveSourceNodeIds, ...consumedSourceIds])];

  const mainParentTurnId = input.track === 'structured'
    ? undefined
    : ((strategy?.kind === 'continue' || strategy?.kind === 'fork') ? strategy.carryParentId : undefined);

  const shouldMarkEdges = input.track === 'structured'
    ? input.draft!.sourceNodeIds.length > 0 || finalConsumedSourceIds.length > 0
    : !isResumingSession;

  return {
    track: input.track,
    projectId: input.projectId,
    nodeId: input.nodeId,
    otherProject: allowOffscreen,
    isResumingSession,
    ...(resumeSid ? { resumeSessionId: resumeSid } : {}),
    strategy,
    ...(workspaceId ? { workspaceId } : {}),
    preset,
    model,
    ...(reasoningEffort ? { reasoningEffort } : {}),
    promptText,
    displayQuestion,
    turnProvenance,
    ...(researchSendSnapshot ? { researchSendSnapshot } : {}),
    attachments,
    materialNodePatches,
    usedEdgePlan: {
      shouldMarkEdges,
      consumedSourceIds: finalConsumedSourceIds,
      mainParentTurnId,
    },
    snapshotNodes: effectiveNodes,
    reconciledReferences: {
      effectiveNodes: reconciledNodes,
      driftedNodeIds,
      didAsyncPrep,
    },
  };
}

export function applyPreparedMaterialPatches(
  nodes: WorkbenchNode[],
  patches: ReadonlyMap<string, Partial<WorkbenchNode['data']>>,
): WorkbenchNode[] {
  if (patches.size === 0) return nodes;
  let changed = false;
  const next = nodes.map(item => {
    const patch = patches.get(item.id);
    if (!patch || item.data.archived || Object.keys(patch).length === 0) return item;
    changed = true;
    return {
      ...item,
      data: {
        ...item.data,
        ...patch,
      },
    };
  });
  return changed ? next : nodes;
}

export function applyPreparedUsedEdgePlan(
  edges: WorkbenchEdge[],
  nodes: WorkbenchNode[],
  nodeId: string,
  plan: PreparedUsedEdgePlan,
): WorkbenchEdge[] {
  if (!plan.shouldMarkEdges) return edges;
  return markUsedReferenceEdges(
    edges,
    nodes,
    nodeId,
    plan.consumedSourceIds,
    plan.mainParentTurnId,
  );
}

// ---------------------------------------------------------------------------
// Unified pre-submit graph mutation & Dynamic Skill Mounting pipeline
// (shared by `dsh-track.ts` and `structured-track.ts`)
// ---------------------------------------------------------------------------

export async function commitPreparedTurnGraphPatch(
  deps: Pick<CanvasTurnDeps, 'store'>,
  params: {
    projectId: string;
    nodeId: string;
    prepared: PreparedThoughtTurn;
    nodePatch: Partial<WorkbenchNode['data']>;
    applyMaterialPatches?: boolean;
    markEdges?: boolean;
    stampModifiedAt?: boolean;
    guardAnchor?: (anchor: WorkbenchNode) => boolean;
    beforeCommit?: (graph: WorkbenchGraph) => void;
  },
): Promise<boolean> {
  return deps.store.updateCanvasProject(params.projectId, graph => {
    const target = graph.nodes.find(item => item.id === params.nodeId);
    if (!target || target.data.archived) return null;
    if (params.guardAnchor && !params.guardAnchor(target)) return null;
    params.beforeCommit?.(graph);
    let nextNodes = params.applyMaterialPatches && params.prepared.materialNodePatches.size > 0
      ? applyPreparedMaterialPatches(graph.nodes, params.prepared.materialNodePatches)
      : graph.nodes;
    const stamp = params.stampModifiedAt ? { modifiedAt: new Date().toISOString() } : {};
    nextNodes = nextNodes.map(item => (item.id === params.nodeId
      ? { ...item, data: { ...item.data, ...params.nodePatch, ...stamp } }
      : item));
    const nextEdges = params.markEdges
      ? applyPreparedUsedEdgePlan(graph.edges, nextNodes, params.nodeId, params.prepared.usedEdgePlan)
      : graph.edges;
    return {
      ...graph,
      nodes: nextNodes,
      edges: nextEdges,
    };
  });
}

export async function mountPreparedTurnDynamicSkills(
  deps: Pick<CanvasTurnDeps, 'store' | 'host'>,
  params: {
    prepared: PreparedThoughtTurn;
    sessionId: string;
    contextNodes: readonly WorkbenchNode[];
    sourceNodeIds: readonly string[];
    workspaceSignals?: readonly string[];
    preserveOnFailOpen?: DynamicSkillMountRecord;
    allowOffscreenProject?: boolean;
    guardAnchor?: (anchor: WorkbenchNode) => boolean;
    onUnwritableAbort: () => Promise<never>;
    onPatchRejected?: () => Promise<never>;
  },
): Promise<void> {
  const { prepared } = params;
  const stageSummary = collectCanvasStageRoutingSummary({
    nodes: params.contextNodes,
    candidateNodeIds: [
      ...(prepared.isResumingSession ? [prepared.nodeId] : []),
      ...params.sourceNodeIds,
    ],
    workspaceId: prepared.workspaceId,
  });

  await runDynamicSkillMountForTurn({
    agentPreset: prepared.preset,
    displayPrompt: prepared.displayQuestion,
    mountPrompt: prepared.promptText,
    sessionId: params.sessionId,
    workspaceId: prepared.workspaceId,
    workspaceSignals: params.workspaceSignals,
    activeStageViews: stageSummary.activeStageViews,
    focusedStageViewId: stageSummary.focusedStageViewId,
    preserveOnFailOpen: params.preserveOnFailOpen,
    host: deps.host,
    checkAbort: async () => {
      if (
        !isTurnTargetWritable(deps.store.store.getState(), prepared.projectId, prepared.nodeId, {
          allowOffscreenProject: params.allowOffscreenProject,
        })
      ) {
        await params.onUnwritableAbort();
      }
    },
    onStateChange: async (mountState, { stage }) => {
      const record = toDynamicSkillMountRecord(mountState);
      if (stage === 'deciding') {
        patchTurnNodeLive(deps.store, prepared.projectId, prepared.nodeId, { dynamicSkillMount: record });
        return;
      }
      const patched = await commitPreparedTurnGraphPatch(deps, {
        projectId: prepared.projectId,
        nodeId: prepared.nodeId,
        prepared,
        nodePatch: { dynamicSkillMount: record },
        stampModifiedAt: prepared.track === 'dsh',
        guardAnchor: params.guardAnchor,
      });
      if (!patched) {
        if (params.onPatchRejected) {
          await params.onPatchRejected();
        }
        await params.onUnwritableAbort();
      }
    },
  });
}
