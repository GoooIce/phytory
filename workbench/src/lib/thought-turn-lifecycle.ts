import { extractPhytoryRouteCardsFromToolCalls } from '../../../packages/workbench-protocols/src/phytory-route-contract.mjs';
import { extractAcademicCardsFromTurn, mergeAcademicArtifacts } from './academic/contracts.ts';
import { compareRevisionInvariance } from './academic/revision-invariance.ts';
import { completedBranchAnswer, type BranchAnswerNotice } from './branch-notification.ts';
import { attachCanvasAnswer } from './canvas-answer.ts';
import { attachCanvasViews, type CanvasViewReceipt } from './canvas-composed-view.ts';
import {
  isCarryableThoughtNode,
  inspectCanvasDraft,
  type CanvasDraftCommand,
  type CanvasQuestionDraft,
  type DraftTransitionResult,
} from './canvas-drafts.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import { attachInvestigationArtifacts } from './canvas-investigation.ts';
import type { ResearchQuestionAnswer, ResearchQuestionReply } from './canvas-question.ts';
import { attachCanvasPredictions, type CanvasPredictionReceipt } from './canvas-view-prediction.ts';
import { inheritedCanvasWorkspace } from './canvas-workspace-selection.ts';
import { getDomainPresets, isScientificPreset } from './domain-extensions.ts';
import { extractDomainReceiptsFromLog, mergeDomainReceipts } from './domain-model-session.ts';
import { toCanvasModelId } from './dsh-model-id.ts';
import { classifyModelError, recordModelOutcome } from './dsh-model-health.ts';
import { localizePresetLabel } from './execution-channel.ts';
import { compileExecutionContext } from './execution-context.ts';
import type { ExecutionObservation } from './execution-observation.ts';
import { extractAnalysisChartsFromTurn } from './figures/analysis-chart.ts';
import { detectChartExtractionIntent, projectAnswerChartsToGraph } from './figures/chart-node-projection.ts';
import type {
  CanvasHostObserver,
  CanvasHostSnapshot,
  IncrementalSessionEventsResult,
  ResearchTaskStatus,
} from './host-bridge.ts';
import { appendShortCodeLegendToPrompt } from './inline-citations.ts';
import { markUsedReferenceEdges } from './materials/context-summary.ts';
import type { MaterialsHost } from './materials/host.ts';
import { resolveArtifactWorkspaceId } from './materials/mount-workspace-artifact.ts';
import { diffReferenceSourceNodePatch, reconcileWorkspaceReferences } from './materials/reference-lifecycle.ts';
import {
  collectWiredReferenceNodeIds,
  inspectReferenceSourcesForSubmission,
  ReferenceSourceGateError,
} from './materials/reference-submission-gate.ts';
import {
  isCompletedThoughtNode,
  isContextEdge,
  resolveEdgeContextPassMode,
  type ContextPassMode,
  type WorkbenchEdge,
  type WorkbenchGraph,
  type WorkbenchNode,
} from './model.ts';
import type { ResearchInvestigationProjection } from './research-investigation.ts';
import {
  prepareResearchSubmission,
  type ResearchSubmissionAttachment,
  type ResearchSubmissionSnapshot,
} from './research-submission.ts';
import type { AgentRoleChoice } from './settings.ts';
import {
  evidenceForTurn,
  identityForTurn,
  type ParsedSession,
  type SessionTurn,
} from './session-turns.ts';
import { extractSessionQaRounds, type SessionQaRound } from './session-qa-rounds.ts';
import { estimateSessionTokensFromLog } from './smart-zone.ts';
import { extractToolReadReceiptFromLog } from './tool-read-receipt.ts';
import {
  buildTurnProvenanceSnapshot,
  type DispatchableTurnStrategy,
  type TurnProvenanceSnapshot,
} from './turn-provenance.ts';
import type { WorkspaceConvention } from './workspace-conventions.ts';

export const DEFAULT_DSH_PRESET = 'standard';

export type SessionCarryBlockReasonCode =
  | 'preset-mismatch'
  | 'parent-session-missing'
  | 'parent-session-unreadable'
  | 'fork-failed';

export interface SessionCarryBlockedInfo {
  reasonCode: SessionCarryBlockReasonCode;
  reason: string;
  carryParentId: string;
  canFallbackToOutputCitation: true;
}

export class SessionCarryBlockedError extends Error {
  readonly code = 'SESSION_CARRY_BLOCKED' as const;
  readonly info: SessionCarryBlockedInfo;

  constructor(info: SessionCarryBlockedInfo) {
    super(info.reason);
    this.name = 'SessionCarryBlockedError';
    this.info = info;
  }
}

export type TurnSessionStrategy =
  | {
      kind: 'continue';
      sessionId: string;
      preset: string;
      carryParentId: string;
      compileContext: false;
      extraSourceIds: string[];
    }
  | {
      kind: 'fork';
      parentSessionId: string;
      atSeq?: number;
      preset: string;
      carryParentId: string;
      compileContext: false;
      extraSourceIds: string[];
    }
  | {
      kind: 'create';
      preset: string;
      compileContext: boolean;
      passMode: 'output-citation' | 'root';
    }
  | {
      kind: 'blocked';
      preset: string;
      compileContext: false;
      reasonCode: SessionCarryBlockReasonCode;
      reason: string;
      carryParentId: string;
      canFallbackToOutputCitation: true;
    };

export interface TurnExecutionHostPort {
  isAvailable?(): boolean;
  supportsFork?(): boolean;
  createSession(input: {
    track: 'dsh' | 'structured';
    agentPreset?: string;
    workspaceId?: string;
    cwd?: string;
    researchTask?: boolean;
    protocol?: 'investigation.v1';
    compareExplanations?: boolean;
  }): Promise<string>;
  forkSession?(input: { sessionId: string; atSeq?: number }): Promise<string>;
  observeSession(sessionId: string, listener: (snapshot: CanvasHostSnapshot) => void): Promise<CanvasHostObserver>;
  cancelSession?(sessionId: string): Promise<{ ok: boolean; error?: string }>;
  readSessionEventsSince?(sessionId: string, sinceSeq: number): Promise<IncrementalSessionEventsResult>;
  readSessionLog(sessionId: string): Promise<string>;
  fetchDatasetVersion?(): Promise<string | null>;
  readResearchTaskStatus?(taskId: string, sessionId: string): Promise<ResearchTaskStatus>;
  cancelResearchTask?(taskId: string, body: { sessionId: string; requestId: string }): Promise<ResearchTaskStatus>;
}

export interface TurnGraphContextSnapshot {
  ready: boolean;
  source: 'project' | 'corpus' | 'share' | null;
  projectId: string | null;
  projectName: string | null;
  readOnly: boolean;
  presentation: boolean;
  switchingProject: boolean;
  projectRecovery: 'missing' | 'unreadable' | null;
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
  phytoryWorkspaceId: string | null;
  agentPreset: string;
  agentModel: string;
  agentReasoningEffort: string;
  agentRole: AgentRoleChoice | null;
}

export interface TurnGraphPersistencePort {
  getActiveContext(): TurnGraphContextSnapshot;
  readProjectCatalog(options?: { strict?: boolean }): Promise<{ projects: Array<{ id: string; name?: string }> }>;
  loadProjectGraph(projectId: string, projectName?: string): Promise<{ graph: WorkbenchGraph; error: string | null }>;
  updateProjectGraph(
    projectId: string,
    transform: (graph: WorkbenchGraph) => WorkbenchGraph | null,
  ): Promise<boolean>;
  patchNodeDataLive(
    projectId: string,
    nodeId: string,
    patch: Partial<WorkbenchNode['data']>,
  ): boolean;
  persistActiveCanvas(): Promise<void>;
  flushPendingExcerpts(
    projectId: string,
    workspaceId: string,
    nodes: WorkbenchNode[],
    host: MaterialsHost,
  ): Promise<Map<string, string>>;
  flushPendingImportedCopies(
    projectId: string,
    workspaceId: string,
    nodes: WorkbenchNode[],
    host: MaterialsHost,
  ): Promise<{ flushed: Map<string, string>; patches: Map<string, Partial<WorkbenchNode['data']>> }>;
  readWorkspaceConvention(workspaceId: string): Promise<WorkspaceConvention | null>;
  listExecutionJournal(): CanvasExecution[];
  persistExecution(execution: CanvasExecution): Promise<boolean>;
  recordCanvasSession(execution: CanvasExecution): CanvasExecution;
  applyDraftCommand(
    command: CanvasDraftCommand,
    options?: { recordHistory?: boolean; focusDraftInput?: boolean; selectDraft?: boolean; now?: string },
  ): DraftTransitionResult;
  createRequestNode(
    question: string,
    options?: { fromNodeId?: string | null; replayOf?: string | null; hypothesisId?: string | null },
  ): string;
  focusNode(nodeId: string, options?: { draftInput?: boolean }): void;
}

export interface TurnLifecyclePorts {
  host: TurnExecutionHostPort;
  materials: MaterialsHost;
  graph: TurnGraphPersistencePort;
}

export interface PrepareThoughtTurnInput {
  track: 'dsh' | 'structured';
  projectId: string;
  nodeId: string;
  rawQuestion: string;
  sourceNodeIds: string[];
  /** Override graph snapshot (e.g. offscreen project in structured dispatch). */
  nodes?: WorkbenchNode[];
  edges?: WorkbenchEdge[];
  otherProject?: boolean;
  draft?: CanvasQuestionDraft;
  workspaceId?: string;
  preset?: string;
  model?: string;
  reasoningEffort?: string;
  resumeSessionId?: string;
  preserveQuestion?: boolean;
  cwd?: string;
  /** Optional explicit structured compiled source IDs (for legend nodeId deduplication). */
  compiledSourceIds?: string[];
  /** Optional structured material-selection TOCTOU comparator. */
  initialMaterialSnapshot?: WorkbenchNode[];
  /** Optional pre-reconciled Reference Source state (e.g. from replay pre-gate) to avoid duplicate flush/stat. */
  preReconciledReferences?: {
    effectiveNodes: WorkbenchNode[];
    driftedNodeIds: Set<string>;
    didAsyncPrep: boolean;
  };
}

export interface PreparedUsedEdgePlan {
  shouldMarkEdges: boolean;
  consumedSourceIds: string[];
  mainParentTurnId: string | undefined;
}

export interface PreparedThoughtTurn {
  track: 'dsh' | 'structured';
  projectId: string;
  nodeId: string;
  otherProject: boolean;
  isResumingSession: boolean;
  resumeSessionId?: string;
  strategy: DispatchableTurnStrategy | null;
  workspaceId?: string;
  preset: string;
  model: string;
  reasoningEffort?: string;
  promptText: string;
  displayQuestion: string;
  turnProvenance: TurnProvenanceSnapshot;
  researchSendSnapshot?: ResearchSubmissionSnapshot;
  attachments: ResearchSubmissionAttachment[];
  materialNodePatches: ReadonlyMap<string, Partial<WorkbenchNode['data']>>;
  usedEdgePlan: PreparedUsedEdgePlan;
  snapshotNodes: WorkbenchNode[];
  reconciledReferences: NonNullable<PrepareThoughtTurnInput['preReconciledReferences']>;
}

export function isTurnContextWritable(
  ctx: TurnGraphContextSnapshot,
  options: { targetProjectId?: string; allowOffscreenProject?: boolean } = {},
): boolean {
  if (!ctx.ready) return false;
  const isTargetActive = !options.targetProjectId || (ctx.source === 'project' && ctx.projectId === options.targetProjectId);
  if (isTargetActive) {
    return ctx.source === 'project'
      && Boolean(ctx.projectId)
      && !ctx.readOnly
      && !ctx.presentation
      && !ctx.switchingProject
      && ctx.projectRecovery === null;
  }
  if (!options.allowOffscreenProject || ctx.source === 'share') return false;
  return !ctx.readOnly && !ctx.switchingProject && ctx.projectRecovery === null;
}

export function isTurnTargetWritable(
  ctx: TurnGraphContextSnapshot,
  projectId: string,
  nodeId: string,
  options: { allowOffscreenProject?: boolean; allowArchived?: boolean } = {},
): boolean {
  if (!isTurnContextWritable(ctx, { targetProjectId: projectId, allowOffscreenProject: options.allowOffscreenProject })) {
    return false;
  }
  if (ctx.projectId !== projectId) return Boolean(options.allowOffscreenProject);
  const node = ctx.nodes.find(item => item.id === nodeId);
  if (!node) return false;
  if (!options.allowArchived && node.data.archived) return false;
  return true;
}

/**
 * Pure explicit dual-track routing law (ADR-0012 §1):
 * - Root node (no sources) -> `create` (`passMode: 'root'`, `compileContext: false`).
 * - Explicit `output-citation` draft, multi-source peer fan-in, cross-branch wire, or content/excerpt parent ->
 *   `create` (`passMode: 'output-citation'`, `compileContext: true`) using strict single-node Output Citation.
 * - Single carry-eligible thought parent in `session-carry` mode:
 *   - Additional attached Reference Sources or cross-node Output Citations are kept in `extraSourceIds`
 *     and injected incrementally instead of silently dropping parent session history!
 *   - Missing parent host session or incompatible preset switch -> `blocked` (never silently degrades to `create`).
 *   - Sibling occupation counts ONLY siblings that actually carried the parent session (never `output-citation` siblings).
 *   - First child -> `continue`; subsequent siblings or `forceFork` -> native `fork`.
 */
export function resolveTurnSessionStrategy(input: {
  nodeId: string;
  targetPreset: string;
  sourceNodeIds: string[];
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

  const defaultScientificPreset = getDomainPresets().find((entry) => entry.scientific)?.id ?? DEFAULT_DSH_PRESET;
  const parentPreset = parent.data.dshPreset
    ?? (parent.data.questionDraft?.researchGoal
      ? defaultScientificPreset
      : DEFAULT_DSH_PRESET);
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
    return edges.some(edge =>
      edge.source === parent.id
      && edge.target === candidate.id
      && resolveEdgeContextPassMode(edge, nodes, edges) === 'session-carry',
    );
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

function normalizeExcerptForCompare(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  const copy = { ...(value as Record<string, unknown>) };
  delete copy.persistedPath;
  delete copy.persistenceStatus;
  delete copy.workspaceId;
  return copy;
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
  ports: Pick<TurnLifecyclePorts, 'materials' | 'graph'>,
): Promise<{ effectiveNodes: WorkbenchNode[]; driftedNodeIds: Set<string>; didAsyncPrep: boolean }> {
  const wiredIds = collectWiredReferenceNodeIds(input.nodes, input.sourceNodeIds, input.edges, input.nodeId);
  const prepTargetIds = [...new Set([...input.sourceNodeIds, ...wiredIds])];
  const prepTargetSet = new Set(prepTargetIds);
  let effectiveNodes = [...input.nodes];
  const driftedNodeIds = new Set<string>();
  let didAsyncPrep = false;

  if (input.workspaceId && prepTargetIds.length > 0) {
    didAsyncPrep = true;
    const flushedExcerpts = await ports.graph.flushPendingExcerpts(
      input.projectId,
      input.workspaceId,
      effectiveNodes,
      ports.materials,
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
    const { flushed: flushedImports, patches: flushedPatches } = await ports.graph
      .flushPendingImportedCopies(input.projectId, input.workspaceId, wiredNodes, ports.materials)
      .catch(() => ({ flushed: new Map<string, string>(), patches: new Map<string, Partial<WorkbenchNode['data']>>() }));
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
      host: ports.materials,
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
    const activeAfterPrep = ports.graph.getActiveContext();
    if (activeAfterPrep.source === 'project' && activeAfterPrep.projectId === input.projectId) {
      for (const updated of effectiveNodes) {
        const orig = workingByIdPreGate.get(updated.id);
        if (!orig) continue;
        const patch = diffReferenceSourceNodePatch(orig, updated);
        if (Object.keys(patch).length > 0) {
          ports.graph.patchNodeDataLive(input.projectId, updated.id, patch);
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
  ports: TurnLifecyclePorts,
  input: PrepareThoughtTurnInput,
  expectedNodes?: readonly WorkbenchNode[],
): void {
  const latestCtx = ports.graph.getActiveContext();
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
      for (const original of input.initialMaterialSnapshot) {
        const baseline = expectedById?.get(original.id) ?? original;
        const current = latestCtx.nodes.find(item => item.id === original.id);
        if (
          !current
          || JSON.stringify(current.data.researchFile) !== JSON.stringify(baseline.data.researchFile)
          || JSON.stringify(normalizeExcerptForCompare(current.data.researchExcerpt)) !== JSON.stringify(normalizeExcerptForCompare(baseline.data.researchExcerpt))
          || current.data.question !== baseline.data.question
        ) {
          throw new Error('引用资料选择已变化，请重新发送');
        }
      }
    }
  }
}

export async function prepareThoughtTurnDispatch(
  input: PrepareThoughtTurnInput,
  ports: TurnLifecyclePorts,
): Promise<PreparedThoughtTurn> {
  const ctx = ports.graph.getActiveContext();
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
        edges: workingEdges,
      });
      structuredCompiledIds = checked.compilation.sources.map(src => src.nodeId);
      structuredMaterialIds = checked.compilation.sources
        .filter(src => src.layer === 'material')
        .map(src => src.nodeId);
    }
    const allSourceIds = [...new Set([...effectiveSourceNodeIds, ...structuredCompiledIds])];
    if (!input.compiledSourceIds) {
      // already derived structuredMaterialIds
    } else {
      const nodeById = new Map(workingNodes.map(item => [item.id, item]));
      structuredMaterialIds = allSourceIds.filter(id => isMaterialSourceNode(nodeById.get(id)));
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
      edges: workingEdges,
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

  // Single-pass Reference Source flush + stat/drift reconciliation across wired + session-carry ancestors
  let reconciledNodes: WorkbenchNode[];
  let driftedNodeIds: Set<string>;
  let didAsyncPrep: boolean;
  if (input.preReconciledReferences) {
    const reconciledById = new Map(input.preReconciledReferences.effectiveNodes.map(item => [item.id, item]));
    reconciledNodes = workingNodes.map(item => reconciledById.get(item.id) ?? item);
    driftedNodeIds = input.preReconciledReferences.driftedNodeIds;
    didAsyncPrep = false;
    const gateReport = inspectReferenceSourcesForSubmission(reconciledNodes, effectiveSourceNodeIds, {
      edges: workingEdges,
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
        edges: workingEdges,
        workspaceId,
      },
      ports,
    );
    reconciledNodes = reconciled.effectiveNodes;
    driftedNodeIds = reconciled.driftedNodeIds;
    didAsyncPrep = reconciled.didAsyncPrep;
  }
  if (didAsyncPrep) {
    assertPostAwaitTargetWritable(ports, input, reconciledNodes);
  }
  let effectiveNodes = reconciledNodes;

  let promptText = input.track === 'structured' ? input.rawQuestion : trimmedQuestion;
  let researchSendSnapshot: ResearchSubmissionSnapshot | undefined;
  let attachments: ResearchSubmissionAttachment[] = [];
  let consumedSourceIds: string[] = [];

  if (input.track === 'structured') {
    const draft = input.draft!;
    const materialNodes = effectiveNodes.filter(item => structuredMaterialIds.includes(item.id));
    const prepared = await prepareResearchSubmission(
      promptText,
      materialNodes,
      structuredMaterialIds,
      workspaceId,
      draft.researchGoal?.protocol,
      {
        projectId: input.projectId,
        host: ports.materials,
        edges: workingEdges,
        requestId: input.nodeId,
        skipFlushAndReconcile: true,
        skipGate: true,
        driftedNodeIds,
        readConvention: id => ports.graph.readWorkspaceConvention(id),
      },
    );
    promptText = prepared.text;
    researchSendSnapshot = prepared.snapshot;
    attachments = prepared.attachments;
    if (prepared.updatedNodes.length > 0) {
      const byId = new Map(prepared.updatedNodes.map(item => [item.id, item]));
      effectiveNodes = effectiveNodes.map(item => byId.get(item.id) ?? item);
    }
    assertPostAwaitTargetWritable(ports, input, effectiveNodes);
    consumedSourceIds = [...new Set([...draft.sourceNodeIds, ...structuredCompiledIds])];
  } else if (!isResumingSession && strategy) {
    if (strategy.kind === 'create' && strategy.compileContext && effectiveSourceNodeIds.length > 0) {
      let datasetVersion: string | undefined;
      if (isScientificPreset(preset) && ports.host.fetchDatasetVersion) {
        datasetVersion = (await ports.host.fetchDatasetVersion()) ?? undefined;
        assertPostAwaitTargetWritable(ports, input, effectiveNodes);
      }
      const compiled = compileExecutionContext({
        projectId: input.projectId,
        requestId: input.nodeId,
        question: trimmedQuestion,
        datasetVersion,
        intent: effectiveSourceNodeIds.length > 1 ? 'fan-in' : 'branch',
        sourceNodeIds: effectiveSourceNodeIds,
        nodes: effectiveNodes,
        edges: workingEdges,
        omitMaterials: true,
      });
      promptText = compiled.text || trimmedQuestion;
      consumedSourceIds = compiled.sources.map(src => src.nodeId);
      const materialIds = compiled.sources.filter(src => src.layer === 'material').map(src => src.nodeId);
      const materialNodes = effectiveNodes.filter(item => materialIds.includes(item.id));
      if (materialNodes.length > 0 || workspaceId) {
        const prepared = await prepareResearchSubmission(promptText, materialNodes, materialIds, workspaceId, undefined, {
          projectId: input.projectId,
          host: ports.materials,
          edges: workingEdges,
          requestId: input.nodeId,
          skipFlushAndReconcile: true,
          skipGate: true,
          driftedNodeIds,
          readConvention: id => ports.graph.readWorkspaceConvention(id),
        });
        promptText = prepared.text;
        researchSendSnapshot = prepared.snapshot;
        attachments = prepared.attachments;
        if (prepared.updatedNodes.length > 0) {
          const byId = new Map(prepared.updatedNodes.map(item => [item.id, item]));
          effectiveNodes = effectiveNodes.map(item => byId.get(item.id) ?? item);
        }
        assertPostAwaitTargetWritable(ports, input, effectiveNodes);
      }
    } else if ((strategy.kind === 'continue' || strategy.kind === 'fork') && strategy.extraSourceIds.length > 0) {
      const extraIds = strategy.extraSourceIds;
      const compiled = compileExecutionContext({
        projectId: input.projectId,
        requestId: input.nodeId,
        question: trimmedQuestion,
        intent: extraIds.length > 1 ? 'fan-in' : 'branch',
        sourceNodeIds: extraIds,
        nodes: effectiveNodes,
        edges: workingEdges,
        omitMaterials: true,
        incremental: true,
      });
      promptText = compiled.text || trimmedQuestion;
      consumedSourceIds = compiled.sources.map(src => src.nodeId);
      const materialIds = compiled.sources.filter(src => src.layer === 'material').map(src => src.nodeId);
      const materialNodes = effectiveNodes.filter(item => materialIds.includes(item.id));
      if (materialNodes.length > 0) {
        const prepared = await prepareResearchSubmission(promptText, materialNodes, materialIds, workspaceId, undefined, {
          projectId: input.projectId,
          includeConvention: false,
          host: ports.materials,
          edges: workingEdges,
          requestId: input.nodeId,
          skipFlushAndReconcile: true,
          skipGate: true,
          driftedNodeIds,
          readConvention: id => ports.graph.readWorkspaceConvention(id),
        });
        promptText = prepared.text;
        researchSendSnapshot = prepared.snapshot;
        attachments = prepared.attachments;
        if (prepared.updatedNodes.length > 0) {
          const byId = new Map(prepared.updatedNodes.map(item => [item.id, item]));
          effectiveNodes = effectiveNodes.map(item => byId.get(item.id) ?? item);
        }
        assertPostAwaitTargetWritable(ports, input, effectiveNodes);
      }
    } else if (workspaceId && strategy.kind === 'create') {
      const prepared = await prepareResearchSubmission(promptText, [], [], workspaceId, undefined, {
        projectId: input.projectId,
        host: ports.materials,
        skipFlushAndReconcile: true,
        skipGate: true,
        readConvention: id => ports.graph.readWorkspaceConvention(id),
      });
      promptText = prepared.text;
      researchSendSnapshot = prepared.snapshot;
      attachments = prepared.attachments;
      assertPostAwaitTargetWritable(ports, input, effectiveNodes);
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

export interface FinalizeDshTurnInput {
  projectId: string;
  nodeId: string;
  sessionId: string;
  workspaceId?: string;
  requestId?: string;
  turn: SessionTurn | null;
  status: 'completed' | 'ended';
  latestLiveText?: string;
  logText?: string;
  parsedSession?: ParsedSession | null;
  tokenCount?: number;
  fallbackBaseline?: WorkbenchNode['data']['revisionBaseline'];
  replies?: ResearchQuestionReply[];
}

export async function finalizeDshTurnCompletion(
  input: FinalizeDshTurnInput,
  ports: TurnLifecyclePorts,
): Promise<boolean> {
  const {
    projectId,
    nodeId,
    sessionId,
    workspaceId,
    requestId,
    turn,
    status,
    latestLiveText = '',
    logText,
    parsedSession = null,
    tokenCount,
    fallbackBaseline,
    replies = [],
  } = input;

  const projected = turn ? evidenceForTurn(turn, sessionId) : null;
  const analysisCharts = turn ? extractAnalysisChartsFromTurn(turn) : [];
  const phytoryRouteCards = turn ? extractPhytoryRouteCardsFromToolCalls(turn.tools) : [];
  const effectiveParsed = parsedSession;
  const effectiveLogText = logText ?? '';
  const completedRounds = effectiveParsed || effectiveLogText || replies.length > 0
    ? extractSessionQaRounds({
      parsed: effectiveParsed,
      log: effectiveLogText,
      activeInteraction: null,
      replies,
      sessionId,
    })
    : [];
  const computedTokens = Math.max(
    tokenCount ?? 0,
    estimateSessionTokensFromLog(effectiveParsed ?? logText),
  );
  const academic = turn
    ? extractAcademicCardsFromTurn(turn)
    : { literatureAudits: [], paperReviews: [], academicArtifacts: [] };

  const activeCtx = ports.graph.getActiveContext();
  const isTargetActive = activeCtx.source === 'project' && activeCtx.projectId === projectId;
  const contextNodes = isTargetActive
    ? activeCtx.nodes
    : (await ports.graph.loadProjectGraph(projectId)).graph.nodes;
  const contextEdges = isTargetActive ? activeCtx.edges : [];
  const currentNodeData = contextNodes.find(item => item.id === nodeId)?.data;

  const existingArtifacts = currentNodeData?.academicArtifacts;
  const mergedArtifacts = mergeAcademicArtifacts(existingArtifacts, academic.academicArtifacts);
  const logDomainReceipts = extractDomainReceiptsFromLog(effectiveParsed ?? effectiveLogText);
  const mergedDomainReceipts = logDomainReceipts.length > 0
    ? mergeDomainReceipts(currentNodeData?.domainDocReceipts, logDomainReceipts)
    : currentNodeData?.domainDocReceipts;

  const toolReadReceipt = (turn !== null || effectiveParsed !== null || effectiveLogText.trim() !== '')
    ? extractToolReadReceiptFromLog(effectiveParsed ?? effectiveLogText, {
      parsed: effectiveParsed,
      sessionId,
      turn,
      requestId: requestId ?? turn?.requestId ?? currentNodeData?.importIdentity?.requestId,
      turnNumber: turn?.turn ?? currentNodeData?.importTurn,
      endSeq: turn?.endSeq ?? currentNodeData?.dshTurnSeq,
    })
    : undefined;

  const finalAnswerText = turn?.response || latestLiveText;
  const baseline = currentNodeData?.revisionBaseline ?? fallbackBaseline;
  let afterTextForInvariance = finalAnswerText;
  if (baseline?.draftPath) {
    try {
      const targetWorkspaceId = workspaceId
        ?? resolveArtifactWorkspaceId(projectId, nodeId, contextNodes);
      if (targetWorkspaceId) {
        const diskRes = await ports.materials.readWorkspaceText({
          workspaceId: targetWorkspaceId,
          path: baseline.draftPath,
        });
        if (diskRes?.ok && typeof diskRes.content === 'string' && diskRes.content.trim()) {
          afterTextForInvariance = diskRes.content;
        }
      }
    } catch {
      /* fall back to finalAnswerText when workspace read is unavailable */
    }
  }
  const revisionInvarianceCheck = baseline?.beforeText && afterTextForInvariance.trim()
    ? compareRevisionInvariance({
      beforeText: baseline.beforeText,
      afterText: afterTextForInvariance,
      auditText: baseline.auditText,
    })
    : undefined;

  const validation = projected?.validation;
  const record = validation?.state === 'validated' || validation?.state === 'repaired' ? projected?.record : undefined;
  const admission = turn ? identityForTurn(turn, sessionId) : null;
  const modelForHealth = currentNodeData?.dshModel;
  if (status === 'completed') {
    recordModelOutcome(modelForHealth, { status: 'ok' });
  } else {
    const errDetail = turn?.endError ?? turn?.endReason ?? '执行异常结束';
    recordModelOutcome(modelForHealth, classifyModelError(errDetail));
  }

  const parentEdge = contextEdges.find(
    edge => edge.target === nodeId && !edge.data.isCrossLink && !edge.data.isWatch,
  );
  const parentQuestion = parentEdge
    ? contextNodes.find(item => item.id === parentEdge.source)?.data.question
    : undefined;
  const chartIntent = status === 'completed' && analysisCharts.length > 0
    ? detectChartExtractionIntent({
      question: currentNodeData?.question,
      parentQuestion,
      response: finalAnswerText,
      draftSkill: typeof currentNodeData?.draftSkill === 'string' ? currentNodeData.draftSkill : undefined,
      charts: analysisCharts,
    })
    : null;
  const projectionSeq = turn?.endSeq ?? Date.now();
  const shouldAutoProjectCharts = Boolean(
    chartIntent?.shouldExtract
    && (turn?.endSeq === undefined || currentNodeData?.chartProjectionTurnSeq !== turn.endSeq),
  );

  // Post-await #118 TOCTOU check before graph persistence
  if (!isTurnContextWritable(ports.graph.getActiveContext(), { targetProjectId: projectId })) {
    return false;
  }

  const completionPatch: Partial<WorkbenchNode['data']> = {
    response: finalAnswerText,
    summary: record?.summary ?? '',
    record: record ?? null,
    evidence: record ? {
      kind: record.kind,
      finding: record.summary,
      validation: validation?.state ?? 'validated',
      fixture: false,
      staleness: 'current',
    } : null,
    validationRecord: validation ?? null,
    validation: validation?.state,
    ...(analysisCharts.length > 0 ? { analysisCharts: analysisCharts as Record<string, unknown>[] } : {}),
    ...(shouldAutoProjectCharts ? { chartProjectionTurnSeq: projectionSeq } : {}),
    ...(academic.literatureAudits.length > 0 ? { literatureAudits: academic.literatureAudits } : {}),
    ...(academic.paperReviews.length > 0 ? { paperReviews: academic.paperReviews } : {}),
    ...(revisionInvarianceCheck
      ? { revisionInvarianceCheck: revisionInvarianceCheck as unknown as Record<string, unknown> }
      : {}),
    ...(mergedArtifacts.length > 0 ? { academicArtifacts: mergedArtifacts } : {}),
    ...(phytoryRouteCards.length > 0 ? { phytoryRouteCards } : {}),
    ...(completedRounds.length > 0 ? { sessionQaRounds: completedRounds } : {}),
    ...(mergedDomainReceipts && mergedDomainReceipts.length > 0 ? { domainDocReceipts: mergedDomainReceipts } : {}),
    ...(toolReadReceipt ? { toolReadReceipt } : {}),
    ...(computedTokens > 0 ? { tokenCount: computedTokens } : {}),
    importIdentity: admission ?? undefined,
    importTurn: turn?.turn ?? undefined,
    dshTurnSeq: turn?.endSeq,
    dshTurnState: status === 'completed' ? 'completed' : 'error',
    dshTurnError: status === 'ended' ? (turn?.endError ?? turn?.endReason ?? '执行异常结束') : undefined,
    canvasAnswerLive: false,
    phaseBoundaryReady: status === 'completed',
    phaseBoundaryDismissed: false,
  };

  return ports.graph.updateProjectGraph(projectId, graph => {
    const target = graph.nodes.find(item => item.id === nodeId);
    if (!target || target.data.archived) return null;
    const now = new Date().toISOString();
    let nextGraph: WorkbenchGraph = {
      ...graph,
      nodes: graph.nodes.map(item => (item.id === nodeId
        ? { ...item, data: { ...item.data, ...completionPatch, modifiedAt: now } }
        : item)),
    };
    if (shouldAutoProjectCharts && chartIntent) {
      const projectedCharts = projectAnswerChartsToGraph(nextGraph, nodeId, {
        mode: 'viewer',
        origin: 'auto-intent',
        intentReason: chartIntent.reason,
        chartsOverride: analysisCharts as Record<string, unknown>[],
      });
      if (projectedCharts.nodeId) {
        nextGraph = {
          ...nextGraph,
          nodes: projectedCharts.nodes,
          edges: projectedCharts.edges,
        };
      }
    }
    return nextGraph;
  });
}

export interface FinalizeStructuredTurnInput {
  execution: CanvasExecution;
  observed: ExecutionObservation;
  log?: string;
  liveAnswers?: CanvasHostSnapshot['liveAnswers'];
  investigation?: ResearchInvestigationProjection;
  declarations: CanvasViewReceipt[];
  predictions: CanvasPredictionReceipt[];
  completionHandled?: boolean;
  placeNodes: (nodes: WorkbenchNode[], edges: WorkbenchEdge[], additions: string[]) => WorkbenchNode[];
}

export async function finalizeStructuredTurnCompletion(
  input: FinalizeStructuredTurnInput,
  ports: Pick<TurnLifecyclePorts, 'graph'>,
): Promise<{ committed: boolean; projectionConflict: boolean; notice: BranchAnswerNotice | null }> {
  const { execution, observed, log, liveAnswers, investigation, declarations, predictions, completionHandled, placeNodes } = input;
  const turn = observed.turn;
  if (!turn) {
    return { committed: false, projectionConflict: false, notice: null };
  }

  let projectionConflict = false;
  let notice: BranchAnswerNotice | null = null;
  const completedReceipt = (observed.status === 'completed' || observed.status === 'ended') && (observed.session || log)
    ? extractToolReadReceiptFromLog(observed.session ?? log, {
      parsed: observed.session,
      sessionId: execution.sessionId,
      turn,
      requestId: execution.requestId,
      turnNumber: turn.turn,
      endSeq: turn.endSeq,
    })
    : undefined;

  const committed = await ports.graph.updateProjectGraph(execution.projectId, graph => {
    const anchorBefore = graph.nodes.find(
      item => item.id === execution.nodeId && item.data.canvasExecution?.attemptId === execution.attemptId,
    );
    if (!anchorBefore || anchorBefore.data.archived) return null;

    let next = execution.task?.protocol === 'investigation.v1' && investigation
      ? attachInvestigationArtifacts(graph, execution, investigation)
      : attachCanvasAnswer(graph, execution, observed, liveAnswers, placeNodes);
    if (next === null && investigation?.artifacts.length) projectionConflict = true;
    if (execution.task?.protocol === 'investigation.v1' && next !== null) {
      next = attachCanvasAnswer(next, execution, observed, liveAnswers, placeNodes) ?? next;
    }
    const withPredictions = attachCanvasPredictions(next ?? graph, execution, predictions);
    let projected = attachCanvasViews(withPredictions, execution, declarations);

    if (completedReceipt) {
      const requestAnchor = projected.nodes.find(
        item => item.id === execution.nodeId
          && item.data.canvasExecution?.attemptId === execution.attemptId,
      );
      if (requestAnchor) {
        const answerNodeId = requestAnchor.data.answeredByNodeId;
        const matchesCompletedReceipt = (existing: typeof completedReceipt | undefined) => (
          existing?.sessionId === completedReceipt.sessionId
          && existing?.turn === completedReceipt.turn
          && JSON.stringify(existing.entries) === JSON.stringify(completedReceipt.entries)
        );
        let receiptChanged = false;
        const nextNodes = projected.nodes.map(item => {
          if (item.id === requestAnchor.id) {
            if (matchesCompletedReceipt(item.data.toolReadReceipt)) return item;
            receiptChanged = true;
            return { ...item, data: { ...item.data, toolReadReceipt: completedReceipt } };
          }
          const isProjectedAnswer = Boolean(
            answerNodeId
            && item.id === answerNodeId
            && !item.data.archived
            && item.data.canvasAnswer?.requestNodeId === requestAnchor.id
            && item.data.canvasAnswer?.requestId === execution.requestId,
          );
          if (isProjectedAnswer) {
            const needProv = Boolean(requestAnchor.data.turnProvenance && !item.data.turnProvenance);
            const sameReceipt = matchesCompletedReceipt(item.data.toolReadReceipt);
            if (!needProv && sameReceipt) return item;
            receiptChanged = true;
            return {
              ...item,
              data: {
                ...item.data,
                ...(needProv ? { turnProvenance: requestAnchor.data.turnProvenance } : {}),
                toolReadReceipt: completedReceipt,
              },
            };
          }
          return item;
        });
        if (receiptChanged) {
          projected = { ...projected, nodes: nextNodes };
        }
      }
    }

    if (!completionHandled && !projectionConflict && observed.status === 'completed') {
      notice = completedBranchAnswer(projected, execution);
    }
    return projected === graph ? null : projected;
  });

  return { committed, projectionConflict, notice };
}

export interface LiveQuestionTarget {
  projectId: string;
  nodeId: string;
  sessionId: string;
  key: string;
  callId: string;
  observer: CanvasHostObserver;
  existingReplies?: readonly ResearchQuestionReply[];
  parsedSession?: ParsedSession | null;
  logText?: string;
  activeInteraction?: CanvasHostSnapshot['interaction'] | null;
}

export async function answerTurnLiveQuestion(
  target: LiveQuestionTarget,
  answers: ResearchQuestionAnswer[],
  ports: Pick<TurnLifecyclePorts, 'graph'>,
): Promise<{ rounds: SessionQaRound[]; replies: ResearchQuestionReply[] }> {
  const initialCtx = ports.graph.getActiveContext();
  if (!isTurnTargetWritable(initialCtx, target.projectId, target.nodeId)) {
    throw new Error('当前画布或节点不可编辑，无法提交提问回复。');
  }
  if (!target.observer.answerQuestion) {
    throw new Error('当前会话未连接实时提问通道，请先刷新或打开宿主会话。');
  }

  const reply: ResearchQuestionReply = {
    key: target.key,
    sessionId: target.sessionId,
    requestId: target.nodeId,
    callId: target.callId,
    answers: structuredClone(answers),
    state: 'submitting',
  };
  const nextReplies = [...(target.existingReplies ?? []).filter(r => r.callId !== target.callId), reply];
  await target.observer.answerQuestion(target.key, target.callId, answers);
  const submittedReplies = nextReplies.map(r => (r.callId === target.callId ? { ...r, state: 'recorded' as const } : r));
  const rounds = extractSessionQaRounds({
    parsed: target.parsedSession ?? null,
    log: target.logText ?? '',
    activeInteraction: null,
    replies: submittedReplies,
    sessionId: target.sessionId,
  });

  const latestCtx = ports.graph.getActiveContext();
  if (isTurnTargetWritable(latestCtx, target.projectId, target.nodeId)) {
    ports.graph.patchNodeDataLive(target.projectId, target.nodeId, {
      sessionQaRounds: rounds,
      dshTurnState: 'running',
    });
  }
  return { rounds, replies: submittedReplies };
}

export async function cancelTurnLiveQuestion(
  target: LiveQuestionTarget,
  questions: ReadonlyArray<{ id: string }>,
  ports: Pick<TurnLifecyclePorts, 'graph'>,
): Promise<{ rounds: SessionQaRound[]; replies: ResearchQuestionReply[] }> {
  const initialCtx = ports.graph.getActiveContext();
  if (!isTurnTargetWritable(initialCtx, target.projectId, target.nodeId)) {
    throw new Error('当前画布或节点不可编辑，无法取消提问。');
  }

  const reply: ResearchQuestionReply = {
    key: target.key,
    sessionId: target.sessionId,
    requestId: target.nodeId,
    callId: target.callId,
    answers: [],
    state: 'cancelled',
  };
  const nextReplies = [...(target.existingReplies ?? []).filter(r => r.callId !== target.callId), reply];

  if (typeof target.observer.cancelQuestion === 'function') {
    await target.observer.cancelQuestion(target.key, target.callId);
  } else if (typeof target.observer.answerQuestion === 'function') {
    await target.observer.answerQuestion(target.key, target.callId, questions.map(q => ({ id: q.id, selected: [] })));
  }

  const rounds = extractSessionQaRounds({
    parsed: target.parsedSession ?? null,
    log: target.logText ?? '',
    activeInteraction: null,
    replies: nextReplies,
    sessionId: target.sessionId,
  });

  const latestCtx = ports.graph.getActiveContext();
  if (isTurnTargetWritable(latestCtx, target.projectId, target.nodeId)) {
    ports.graph.patchNodeDataLive(target.projectId, target.nodeId, {
      sessionQaRounds: rounds,
      dshTurnState: 'running',
    });
  }
  return { rounds, replies: nextReplies };
}
