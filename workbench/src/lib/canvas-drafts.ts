import {
  DEFAULT_RESEARCH_LIMITS,
  composeQuestion,
  researchIdentityIssues,
  researchRevisionShape,
  validateResearchGoal,
  verificationContext,
  type ResearchCondition,
  type ResearchDirection,
  type ResearchEntity,
  type ResearchGoal,
  type ResearchMode,
  type ResearchRevision,
} from './structured-research/index.ts';
import {
  compileExecutionContext,
  canvasDraftSource,
  canvasCitedEntityDedupeKey,
  mergeCanvasCitedEntities,
  normalizeCanvasCitedEntity,
  normalizeCanvasCitedEntityList,
  type CanvasCitedEntity,
  type CanvasDraftSource,
  type ExecutionIntent,
  type ExecutionContextSource,
} from './execution-context.ts';
export type { CanvasCitedEntity, CanvasDraftSource } from './execution-context.ts';
export {
  canvasCitedEntityDedupeKey,
  formatCanvasCitedEntitiesContext,
  mergeCanvasCitedEntities,
  normalizeCanvasCitedEntity,
  normalizeCanvasCitedEntityList,
} from './execution-context.ts';
import { decodeGraph, isCompletedThoughtNode, isContentKind, isContextEdge, resolveEdgeContextPassMode, type ContextPassMode, type WorkbenchNode, type WorkbenchEdge } from './model.ts';
import { connectionProblem } from './graph.ts';
import { buildCanvasContextTopology } from './canvas-context-topology.ts';
import { hypothesisScopeReconciliation } from './hypothesis-goal-scope.ts';
import { inheritedCanvasWorkspace } from './canvas-workspace-selection.ts';
import type { TurnDispatchOptions } from './canvas-turn/types.ts';

export type CanvasDraftOrigin = 'thought' | 'branch' | 'fan-in' | 'panel-revision' | 'replay';

type DraftPassModeChangeListener = (projectId: string | undefined, nodeId: string) => void;
const draftPassModeChangeListeners = new Set<DraftPassModeChangeListener>();

/** Register an observer invoked when an unsent draft toggles its `contextPassMode`. */
export function registerDraftPassModeChangeListener(
  listener: DraftPassModeChangeListener,
): () => void {
  draftPassModeChangeListeners.add(listener);
  return () => {
    draftPassModeChangeListeners.delete(listener);
  };
}

export function notifyDraftPassModeChanged(projectId: string | undefined, nodeId: string): void {
  for (const listener of draftPassModeChangeListeners) {
    try {
      listener(projectId, nodeId);
    } catch {
      /* listener owns its own errors */
    }
  }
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

/** Resolve any persisted host session ID on a node. */
export function resolveNodeHostSessionId<T extends Pick<WorkbenchNode, 'data'>>(
  node: T | undefined,
): string | undefined {
  if (!node) return undefined;
  const raw = node.data.dshSessionId
    ?? node.data.canvasExecution?.sessionId
    ?? node.data.importSessionId
    ?? node.data.researchSessionId;
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined;
}

/** True when a thought node is currently running or waiting and may produce a host session on completion. */
export function isNodeAwaitingHostSession<T extends Pick<WorkbenchNode, 'data'>>(
  node: T | undefined,
): boolean {
  if (!node) return false;
  if (node.data.dshTurnState === 'running' || node.data.dshTurnState === 'waiting') {
    return true;
  }
  const exec = node.data.canvasExecution;
  if (
    exec
    && exec.observation !== 'completed'
    && exec.observation !== 'ended'
    && exec.observation !== 'ambiguous'
    && exec.delivery !== 'rejected'
  ) {
    return true;
  }
  if (!exec && node.data.researchPending && node.data.researchDelivery === 'sent') {
    return true;
  }
  return false;
}

/**
 * True when a carry-eligible thought parent statically lacks any host session ID
 * and is NOT running/waiting to produce one (ADR-0012 §1 / #281).
 */
export function isParentStaticallyMissingHostSession<T extends Pick<WorkbenchNode, 'data'>>(
  parent: T | undefined,
): boolean {
  if (!isCarryableThoughtNode(parent)) return false;
  return !resolveNodeHostSessionId(parent) && !isNodeAwaitingHostSession(parent);
}

/**
 * True when a Canvas node is an unsent draft with no execution, delivery, response,
 * or recorded turn provenance yet (#281).
 */
export function isUnsentCanvasDraftNode<T extends Pick<WorkbenchNode, 'data'>>(
  node: T | undefined,
): boolean {
  if (!node) return false;
  const data = node.data;
  if (!data.questionDraft) return false;
  if (data.canvasExecution || data.researchDelivery) return false;
  if (data.dshTurnState && data.dshTurnState !== 'draft') return false;
  if (typeof data.response === 'string' && data.response.trim() !== '') return false;
  if (data.turnProvenance || data.toolReadReceipt || data.researchSendSnapshot) return false;
  if (data.canvasAnswer || data.record || data.validationRecord) return false;
  return true;
}

/** Find an existing open unsent branch draft belonging to `sourceId` (for Canvas citation reuse, #281). */
export function findReusableUnsentBranchDraft<T extends Pick<WorkbenchNode, 'id' | 'data'>>(
  sourceId: string,
  nodes: readonly T[],
  projectId?: string,
): T | undefined {
  const candidates = nodes.filter((node) => {
    if (node.data.archived || !isUnsentCanvasDraftNode(node)) return false;
    const draft = node.data.questionDraft!;
    if (projectId && draft.projectId !== projectId) return false;
    if (draft.branchSendIntent) return false;
    if (draft.researchRevision || Object.hasOwn(draft.composition, 'hypothesisScope')) return false;
    return draft.branchParentNodeId === sourceId
      || (draft.intent === 'branch' && draft.sourceNodeIds.length === 1 && draft.sourceNodeIds[0] === sourceId);
  });
  return candidates.length > 0 ? candidates[candidates.length - 1] : undefined;
}

/** Find an existing open unsent thought draft linked by provenance edge from a Composed View Node (#281). */
export function findReusableUnsentComposedDraft<T extends Pick<WorkbenchNode, 'id' | 'data'>>(
  composedNodeId: string,
  nodes: readonly T[],
  edges: readonly WorkbenchEdge[],
  projectId?: string,
): T | undefined {
  const linkedTargetIds = new Set(
    edges
      .filter((edge) => edge.source === composedNodeId && edge.data.edgeRole === 'provenance')
      .map((edge) => edge.target),
  );
  if (linkedTargetIds.size === 0) return undefined;
  const candidates = nodes.filter((node) => {
    if (!linkedTargetIds.has(node.id) || node.data.archived || !isUnsentCanvasDraftNode(node)) return false;
    const draft = node.data.questionDraft!;
    if (projectId && draft.projectId !== projectId) return false;
    if (draft.branchSendIntent) return false;
    if (draft.researchRevision || Object.hasOwn(draft.composition, 'hypothesisScope')) return false;
    return draft.intent === 'root' && draft.sourceNodeIds.length === 0;
  });
  return candidates.length > 0 ? candidates[candidates.length - 1] : undefined;
}

export interface DraftPassModeState<T extends Pick<WorkbenchNode, 'id' | 'data'> = WorkbenchNode> {
  isPeerFanIn: boolean;
  primaryParentId: string | undefined;
  primaryParent: T | undefined;
  canSessionCarry: boolean;
  parentStaticallyMissingSession: boolean;
  canSelectSessionCarry: boolean;
  effectivePassMode: ContextPassMode | null;
}

/**
 * Single source of truth for deriving an unsent draft's carryable parent and effective
 * dual-track context pass mode across cards, draft input, wire sync, and reference editing.
 */
export function resolveDraftPassModeState<T extends Pick<WorkbenchNode, 'id' | 'data'>>(
  draft: Pick<CanvasQuestionDraft, 'intent' | 'draftOrigin' | 'sourceNodeIds' | 'branchParentNodeId' | 'contextPassMode'>,
  nodes: readonly T[],
): DraftPassModeState<T> {
  const uniqueSources = [...new Set(draft.sourceNodeIds)];
  const isPeerFanIn = draft.draftOrigin === 'fan-in'
    || (draft.intent === 'fan-in'
      && !draft.branchParentNodeId
      && draft.draftOrigin !== 'branch'
      && draft.draftOrigin !== 'panel-revision'
      && draft.draftOrigin !== 'replay');
  const primaryParentId = isPeerFanIn
    ? undefined
    : (draft.branchParentNodeId ?? (uniqueSources.length === 1 ? uniqueSources[0] : undefined));
  const primaryParent = primaryParentId ? nodes.find(node => node.id === primaryParentId) : undefined;
  const canSessionCarry = isCarryableThoughtNode(primaryParent);
  const parentStaticallyMissingSession = isParentStaticallyMissingHostSession(primaryParent);
  const canSelectSessionCarry = canSessionCarry && !parentStaticallyMissingSession;
  const effectivePassMode: ContextPassMode | null = uniqueSources.length === 0
    ? null
    : !canSessionCarry
      ? 'output-citation'
      : (draft.contextPassMode ?? (parentStaticallyMissingSession ? 'output-citation' : 'session-carry'));
  return {
    isPeerFanIn,
    primaryParentId,
    primaryParent,
    canSessionCarry,
    parentStaticallyMissingSession,
    canSelectSessionCarry,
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
  draft: Pick<CanvasQuestionDraft, 'intent' | 'draftOrigin' | 'sourceNodeIds' | 'branchParentNodeId' | 'contextPassMode'>,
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
    if (edge.target !== requestId || !isContextEdge(edge)) {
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

export interface ResearchComposition {
  mode: ResearchMode;
  src?: ResearchEntity;
  dst?: ResearchEntity;
  condition: ResearchCondition;
  direction: ResearchDirection;
  datasetVersion: string | null;
}
export type BranchDispatchMode = 'branch' | 'dsh';

export interface BranchSendIntent {
  version: 1;
  id: string;
  state: 'waiting' | 'dispatching';
  basis: string;
  /** Execution path to invoke once upstream sources finish. Defaults to 'branch'. */
  dispatchMode?: BranchDispatchMode;
  /** Canonical per-turn dispatch options captured when queuing an inline or branch follow-up. */
  dispatchOptions?: TurnDispatchOptions;
}

export interface CanvasQuestionDraft {
  version: 1;
  requestId: string;
  projectId: string;
  composition: ResearchComposition;
  question: string;
  intent: ExecutionIntent;
  sourceNodeIds: string[];
  /** Semantic origin of this draft card, replacing node-ID prefix heuristics. */
  draftOrigin?: CanvasDraftOrigin;
  /** Stable mainline when a branch also cites other answered turns. */
  branchParentNodeId?: string;
  /** Spec #109 / ADR-0012: explicit dual-track context passing mode for this draft. */
  contextPassMode?: ContextPassMode;
  /** Structured Citation Items (引用项) attached to this draft (#281). */
  citedEntities?: CanvasCitedEntity[];
  /** Card editor's raw text, including an intentionally empty unsent draft. */
  branchDraftText?: string;
  branchQuestionText?: string;
  /** Queued follow-up / branch send intent (#21). */
  branchSendIntent?: BranchSendIntent;
  /** Inline reason shown when a queued follow-up automatically reverted to editable draft (#21). */
  queueRevertReason?: string;
  /** Example-to-native transition requires a dataset version confirmed in the editor. */
  exampleVersionRequired?: boolean;
  exampleConfirmedDatasetVersion?: string;
  sourceSnapshots: ExecutionContextSource[];
  contextText: string;
  source?: CanvasDraftSource;
  createdAt: string;
  updatedAt: string;
  workspaceId?: string;
  researchGoal?: ResearchGoal;
  researchRevision?: ResearchRevision;
}
export interface CanvasDraftGraph { projectId: string; requestId?: string; nodes: WorkbenchNode[]; edges: WorkbenchEdge[] }

export type SourceRunStatus = 'ready' | 'waiting' | 'failed' | 'cancelled' | 'deleted';

export const QUEUE_REVERT_REASONS = {
  parentFailed: '父轮执行失败，排队发送已自动取消，草稿正文已保留为可编辑态。',
  parentCancelled: '父轮已被手动取消，排队发送已自动取消，草稿正文已保留为可编辑态。',
  parentDeleted: '父节点已被删除，排队发送已自动取消，草稿正文已保留为可编辑态。',
  sourceFailed: '引用来源执行失败，排队发送已自动取消，草稿正文已保留为可编辑态。',
  sourceCancelled: '引用来源已被手动取消，排队发送已自动取消，草稿正文已保留为可编辑态。',
  sourceDeleted: '引用来源已被删除，排队发送已自动取消，草稿正文已保留为可编辑态。',
  emptyDraft: '排队期间问题正文为空，已自动取消排队并退回草稿态。',
} as const;

export interface SourceReadinessOptions {
  isExecutionReading?: (projectId: string, nodeId: string) => boolean;
}

/** Revisions and ledger-scoped research keep their own authorization flow. */
export function supportsBranchFollowUp(draft: CanvasQuestionDraft): boolean {
  return draft.intent !== 'root' && !draft.researchRevision && !Object.hasOwn(draft.composition, 'hypothesisScope');
}

/** A projected answer inherits the exact execution status of its request. */
export function classifySourceStatus(
  id: string,
  nodes: readonly WorkbenchNode[],
  options?: SourceReadinessOptions,
): SourceRunStatus {
  const source = nodes.find(node => node.id === id);
  if (!source || source.data.archived) return 'deleted';
  if (isContentKind(source.data.kind)) return 'ready';
  const identity = source.data.canvasAnswer;
  const owner = identity ? nodes.find(node => node.id === identity.requestNodeId) : source;
  if (identity) {
    if (!owner || owner.data.archived) return 'deleted';
    if (!owner.data.canvasExecution || owner.data.canvasExecution.sessionId !== identity.sessionId
      || owner.data.canvasExecution.requestId !== identity.requestId
      || owner.data.canvasExecution.userMessageId !== identity.userMessageId) return 'failed';
  }
  const dshState = owner?.data.dshTurnState;
  if (dshState === 'running' || dshState === 'waiting') return 'waiting';
  if (dshState === 'cancelled') return 'cancelled';
  if (dshState === 'error') {
    const err = owner?.data.dshTurnError ?? '';
    return err.includes('手动停止') || err.includes('已取消') ? 'cancelled' : 'failed';
  }
  if (dshState === 'completed') return 'ready';
  const execution = owner?.data.canvasExecution;
  if (!execution) return source.data.researchPending ? source.data.researchDelivery === 'sent' ? 'waiting' : 'failed' : 'ready';
  if (execution.observation === 'completed') {
    if (execution.taskStatus?.status === 'cancelled') return 'cancelled';
    return options?.isExecutionReading?.(execution.projectId, execution.nodeId) ? 'waiting' : 'ready';
  }
  if (execution.observation === 'ended') {
    return execution.endReason === 'cancelled' || execution.taskStatus?.status === 'cancelled' ? 'cancelled' : 'failed';
  }
  if (execution.observation === 'ambiguous' || execution.delivery === 'rejected') return 'failed';
  return 'waiting';
}

/** True when any upstream source (mainline parent or fan-in source) is still waiting/running. */
export function hasWaitingBranchSource(
  draft: CanvasQuestionDraft,
  nodes: readonly WorkbenchNode[],
  options?: SourceReadinessOptions,
): boolean {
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
    if (classifySourceStatus(id, nodes, options) === 'waiting') {
      return true;
    }
  }
  return false;
}

/** 草稿可以离线保存。冻结版本是授权本地证据读取时的前置条件。 */
export function canvasDraftVersionIssue(draft: CanvasQuestionDraft): string | null {
  if (!draft.researchGoal && !draft.composition.src && (draft.branchDraftText !== undefined || draft.branchQuestionText !== undefined)) {
    return null;
  }
  const stored = draft.composition.datasetVersion;
  const version = typeof stored === 'string' ? stored.trim() : '';
  if (draft.exampleVersionRequired && (!version || draft.exampleConfirmedDatasetVersion !== version)) {
    return '请重新读取并确认实际数据版本后发送。';
  }
  return version && version !== 'not_recorded' ? null : '执行前需要确定数据版本；可直接读取当前版本并继续发送。';
}
export interface PrepareCanvasDraftInput extends CanvasDraftGraph {
  requestId: string;
  composition: ResearchComposition;
  intent: ExecutionIntent;
  draftOrigin?: CanvasDraftOrigin;
  sourceNodeIds: string[];
  branchParentNodeId?: string;
  contextPassMode?: ContextPassMode;
  citedEntities?: readonly CanvasCitedEntity[];
  branchQuestionText?: string;
  source?: CanvasDraftSource;
  now: string;
  createdAt?: string;
  researchGoal?: ResearchGoal;
  researchRevision?: ResearchRevision;
  baseDraft?: CanvasQuestionDraft;
  workspaceId?: string | null;
}

/** The same scientific question generator used by both composer surfaces. */
export function compositionQuestion(composition: ResearchComposition): string {
  return composition.src ? composeQuestion({ ...composition, src: composition.src }) : '';
}
function compileDraftContext(input: Parameters<typeof compileExecutionContext>[0] & { composition: ResearchComposition; researchRevision?: ResearchRevision; researchGoal?: ResearchGoal }) {
  const compilation = compileExecutionContext(input);
  if (input.researchRevision === undefined) return compilation;
  if (!researchRevisionShape(input.researchRevision)) return { ...compilation, issues: [...compilation.issues, '修订来源记录无法识别；请保留原稿并核对。'] };
  const r = input.researchRevision;
  const header = `[调查修订：来源任务 ${r.taskId}；原请求 ${r.requestId}；本次仅使用下方明示来源]`;
  if (!r.verification) return { ...compilation, text: `${header}\n\n${compilation.text}` };
  if (r.projectId !== input.projectId || input.intent !== 'branch' || !input.researchGoal || input.researchGoal.protocol) {
    return { ...compilation, issues: [...compilation.issues, '请在原画布中准备独立预算的本地证据核验分支。'] };
  }
  const quote = verificationContext(r, input.composition, input.nodes, input.sourceNodeIds, { requireCriterion: true });
  return quote.issue ? { ...compilation, issues: [...compilation.issues, quote.issue] }
    : { ...compilation, text: [header, compilation.text, quote.text].join('\n\n') };
}

/** Pure local draft preparation. No host calls, session allocation or evidence. */
export function prepareCanvasDraft(input: PrepareCanvasDraftInput): CanvasQuestionDraft {
  if (input.researchGoal) validateResearchGoal(input.researchGoal);
  const question = input.researchGoal?.text ?? input.branchQuestionText ?? compositionQuestion(input.composition);
  const researchRevision = input.researchRevision ?? input.baseDraft?.researchRevision;
  const citedEntities = normalizeCanvasCitedEntityList(
    input.citedEntities !== undefined ? input.citedEntities : input.baseDraft?.citedEntities,
  );
  const compilation = compileDraftContext({
    ...input,
    citedEntities,
    researchRevision,
    question,
    datasetVersion: input.composition.datasetVersion,
  });
  const parent = input.sourceNodeIds.length === 1 ? input.nodes.find(node => node.id === input.sourceNodeIds[0]) : undefined;
  const source = input.source ?? (parent ? canvasDraftSource(parent) : undefined);
  const previous = structuredClone(input.baseDraft ?? {}) as Partial<CanvasQuestionDraft>;
  const workspaceId = input.workspaceId === null ? undefined
    : input.workspaceId ?? input.baseDraft?.workspaceId ?? inheritedCanvasWorkspace(input.projectId, input.sourceNodeIds, input.nodes);
  const contextPassMode = input.sourceNodeIds.length === 0
    ? undefined
    : (input.contextPassMode ?? input.baseDraft?.contextPassMode);
  const draftOrigin = input.draftOrigin ?? input.baseDraft?.draftOrigin;
  delete previous.researchGoal;
  delete previous.source;
  delete previous.contextPassMode;
  delete previous.draftOrigin;
  delete previous.citedEntities;
  if (input.workspaceId === null) delete previous.workspaceId;
  return {
    ...previous,
    version: 1, requestId: input.requestId, projectId: input.projectId,
    composition: { ...input.baseDraft?.composition, ...structuredClone(input.composition) }, question, intent: input.intent,
    ...(draftOrigin ? { draftOrigin } : {}),
    sourceNodeIds: [...new Set(input.sourceNodeIds)], sourceSnapshots: compilation.sources,
    ...(input.branchParentNodeId ? { branchParentNodeId: input.branchParentNodeId } : {}),
    ...(contextPassMode ? { contextPassMode } : {}),
    ...(citedEntities.length > 0 ? { citedEntities } : {}),
    ...(input.branchQuestionText !== undefined ? { branchQuestionText: input.branchQuestionText } : {}),
    contextText: compilation.text, ...(source ? { source: structuredClone(source) } : {}),
    createdAt: input.createdAt ?? input.baseDraft?.createdAt ?? input.now, updatedAt: input.now,
    ...(input.researchGoal ? { researchGoal: structuredClone(input.researchGoal) } : {}),
    ...(researchRevision ? { researchRevision: structuredClone(researchRevision) } : {}),
    ...(workspaceId ? { workspaceId } : {}),
  };
}

/** Dispatch must call this against the current graph and send compilation.text
 * unchanged only when reconciliation is empty and compilation.issues is empty. */
export function inspectCanvasDraft(draft: CanvasQuestionDraft, graph: CanvasDraftGraph) {
  const compilation = compileDraftContext({ ...draft, datasetVersion: draft.composition.datasetVersion, projectId: graph.projectId, nodes: graph.nodes, edges: graph.edges });
  const freeformInline = !draft.researchGoal && !draft.composition.src && (draft.branchDraftText !== undefined || draft.branchQuestionText !== undefined);
  const blockingIssues = (draft.researchGoal || freeformInline ? [] : researchIdentityIssues(draft.composition)).filter(issue => !compilation.issues.includes(issue));
  blockingIssues.push(...hypothesisScopeReconciliation(draft));
  if (draft.researchGoal) {
    try { validateResearchGoal(draft.researchGoal); } catch (error) { blockingIssues.push(String(error)); }
  }
  if (graph.requestId !== undefined && graph.requestId !== draft.requestId) blockingIssues.push('副本的请求身份不匹配；请新建问题或分支。');
  if (draft.projectId !== graph.projectId) blockingIssues.push('请求属于另一画布；不能在当前画布执行。');
  if (graph.nodes.some(node => node.id === draft.requestId)) {
    const incoming = graph.edges.filter(edge => edge.target === draft.requestId && isContextEdge(edge))
      .sort((a, b) => (a.data.contextOrder ?? Number.MAX_SAFE_INTEGER) - (b.data.contextOrder ?? Number.MAX_SAFE_INTEGER));
    if (incoming.some(edge => edge.data.isCrossLink)
      || JSON.stringify(incoming.map(edge => edge.source)) !== JSON.stringify(draft.sourceNodeIds)) {
      blockingIssues.push('请求的上下文连线已变化；请重新选择来源、核对预览并保存草稿。');
    }
  }
  blockingIssues.push(...compilation.issues);
  if (draft.branchDraftText !== undefined && !draft.branchDraftText.trim()) blockingIssues.push('请先填写追问。');

  const expectedQuestion = draft.researchGoal?.text ?? draft.branchQuestionText ?? compositionQuestion(draft.composition);
  const questionChanged = draft.question !== expectedQuestion;
  const sourcesChanged = JSON.stringify(compilation.sources) !== JSON.stringify(draft.sourceSnapshots);
  const contextTextChanged = draft.contextText !== compilation.text;
  if (questionChanged) blockingIssues.push('保存的问题或上下文预览已变化；请重新核对。');

  const reconciliation = [...blockingIssues];
  if (sourcesChanged) {
    reconciliation.push('所选上下文发生变化；请检查完整预览并明确确认更新。');
  }
  if (!questionChanged && contextTextChanged) {
    reconciliation.push('保存的问题或上下文预览已变化；请重新核对。');
  }
  const upstreamUpdated = blockingIssues.length === 0 && (sourcesChanged || contextTextChanged);
  return { compilation, reconciliation, upstreamUpdated, blockingIssues };
}

export function isInlineThoughtDraft(draft: CanvasQuestionDraft | undefined): boolean {
  return !!draft && !draft.researchGoal && !draft.researchRevision && !Object.hasOwn(draft.composition, 'hypothesisScope');
}

function classifyDraftWiringRole(
  draft: CanvasQuestionDraft,
  node: WorkbenchNode | undefined,
  nodes: readonly WorkbenchNode[],
): {
  isPeerFanIn: boolean;
  existingParent: string | undefined;
  branchFromTurn: boolean;
  allowEmptySources: boolean;
} {
  const existingParent = draft.branchParentNodeId ?? draft.sourceNodeIds[0];
  const existingParentNode = existingParent ? nodes.find(item => item.id === existingParent) : undefined;
  const isPeerFanIn = draft.draftOrigin === 'fan-in'
    || (draft.intent === 'fan-in'
      && !draft.branchParentNodeId
      && draft.draftOrigin !== 'branch'
      && draft.draftOrigin !== 'panel-revision'
      && draft.draftOrigin !== 'replay');
  const branchFromTurn = (
    draft.draftOrigin === 'branch'
    || draft.draftOrigin === 'panel-revision'
    || draft.draftOrigin === 'replay'
    || Boolean(node?.data.replayOf)
    || (!draft.draftOrigin && draft.intent !== 'root' && Boolean(draft.branchParentNodeId))
  ) && Boolean(existingParentNode && !isContentKind(existingParentNode.data.kind));
  const allowEmptyThought = draft.draftOrigin === 'thought'
    || isPeerFanIn
    || (!branchFromTurn && isInlineThoughtDraft(draft) && !node?.data.researchCanvasFollowUp);
  const allowEmptySources = allowEmptyThought
    || (!branchFromTurn && !draft.branchParentNodeId && !node?.data.researchCanvasFollowUp);
  return { isPeerFanIn, existingParent, branchFromTurn, allowEmptySources };
}

export function isBranchReferenceEdge(edge: WorkbenchEdge, nodes: readonly WorkbenchNode[]): boolean {
  const target = nodes.find(node => node.id === edge.target);
  const draft = target?.data.questionDraft;
  if (!draft || target?.data.canvasExecution || target?.data.researchDelivery) return false;
  if (!isContextEdge(edge)) return false;
  const { isPeerFanIn, branchFromTurn } = classifyDraftWiringRole(draft, target, nodes);
  if (draft.draftOrigin === 'thought' || isPeerFanIn || (!branchFromTurn && isInlineThoughtDraft(draft) && !target?.data.researchCanvasFollowUp)) {
    return draft.sourceNodeIds.includes(edge.source);
  }
  return (Boolean(draft.branchParentNodeId) || Boolean(target?.data.researchCanvasFollowUp))
    && draft.sourceNodeIds.slice(1).includes(edge.source);
}

/**
 * True when sourceId is already carried in targetId's uninterrupted Session Carry context.
 * Strictly stops traversing upward at `output-citation` boundaries (ADR-0012 §2) so users
 * may explicitly re-wire earlier ancestors after an Output Citation cut.
 */
export function hasAncestorContext(
  sourceId: string,
  targetId: string,
  nodes: readonly WorkbenchNode[],
  edges: readonly WorkbenchEdge[],
): boolean {
  return buildCanvasContextTopology([...nodes], [...edges]).hasAncestorContext(sourceId, targetId);
}

/** Follow only actual subsequent request → answer links; opening this list is read-only. */
export function laterBranchAnswers(sourceId: string, nodes: readonly WorkbenchNode[], edges: readonly WorkbenchEdge[]): string[] {
  const found: string[] = [];
  const seen = new Set([sourceId]);
  const visit = (id: string) => {
    for (const edge of edges.filter(item => item.source === id && !item.data.isCrossLink && !item.data.isWatch)) {
      const request = nodes.find(node => node.id === edge.target && !node.data.archived);
      const answerId = request?.data.answeredByNodeId;
      const answer = nodes.find(node => node.id === answerId && !node.data.archived && node.data.response.trim());
      if (!answer || seen.has(answer.id) || (request?.data.canvasExecution && request.data.canvasExecution.observation !== 'completed')) continue;
      seen.add(answer.id);
      found.push(answer.id);
      visit(answer.id);
    }
  };
  visit(sourceId);
  return found;
}

export function submitsBranchKey(event: { key: string; shiftKey: boolean; isComposing: boolean; keyCode: number }): boolean {
  return event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229;
}

export interface CanvasDraftGraphState {
  projectId: string;
  nodes: readonly WorkbenchNode[];
  edges: readonly WorkbenchEdge[];
}

export interface DraftTransitionOptions {
  now?: string;
  generateId?: () => string;
  defaultLimits?: { maxCalls: number; deadlineMs: number };
  placeNodes?: (nodes: WorkbenchNode[], edges: WorkbenchEdge[], newIds: string[]) => WorkbenchNode[];
}

export type CanvasDraftCommand =
  | {
      type: 'create-thought';
      draftId?: string;
      position?: { x: number; y: number };
      initialText?: string;
      citedEntities?: readonly CanvasCitedEntity[];
    }
  | {
      type: 'create-branch';
      sourceId: string;
      draftId?: string;
      position?: { x: number; y: number };
      initialGoal?: string;
      researchMode?: 'thought' | 'evidence';
      limits?: { maxCalls: number; deadlineMs: number };
      contextPassMode?: ContextPassMode;
      citedEntities?: readonly CanvasCitedEntity[];
    }
  | {
      type: 'create-panel-revision';
      sourceId: string;
      draftId?: string;
      position?: { x: number; y: number };
      researchRevision?: ResearchRevision;
      initialGoal?: string;
      limits?: { maxCalls: number; deadlineMs: number };
    }
  | {
      type: 'create-fan-in';
      sourceIds: readonly string[];
      draftId?: string;
      position?: { x: number; y: number };
      initialGoal?: string;
    }
  | {
      type: 'create-comparative-replay';
      sourceNodeId: string;
      draftId?: string;
      position?: { x: number; y: number };
      questionOverride?: string;
      openChannelOverride?: boolean;
      contextPassMode?: ContextPassMode;
      useLatestPremises?: boolean;
      sourceReplacements?: Readonly<Record<string, string>>;
    }
  | {
      type: 'save-draft';
      draft: CanvasQuestionDraft;
      position?: { x: number; y: number };
    }
  | {
      type: 'reconcile-sources';
      nodeId: string;
      sourceNodeIds: readonly string[];
      branchParentNodeId?: string;
      contextPassMode?: ContextPassMode;
      /** False for explicit chip/ref removal; true for store.connect / deleteEdges / queued reversion. */
      allowRemovePinnedParent?: boolean;
      /** True when invoked from wire connect/deleteEdges that silently no-ops on ineligible/rejected drafts. */
      silentOnRejected?: boolean;
    }
  | {
      type: 'set-pass-mode';
      nodeId: string;
      mode: ContextPassMode;
    }
  | {
      type: 'add-cited-entity';
      nodeId: string;
      entity: CanvasCitedEntity;
    }
  | {
      type: 'remove-cited-entity';
      nodeId: string;
      key: string;
      value: string;
    }
  | {
      type: 'add-reference';
      nodeId: string;
      sourceId: string;
      allowRemovePinnedParent?: boolean;
      silentOnRejected?: boolean;
    }
  | {
      type: 'remove-reference';
      nodeId: string;
      sourceId: string;
      allowRemovePinnedParent?: boolean;
      silentOnRejected?: boolean;
    }
  | {
      type: 'wire-follow-up';
      targetCardId: string;
      sourceId: string;
      draftId?: string;
    }
  | {
      type: 'update-text';
      nodeId: string;
      text: string;
    }
  | {
      type: 'sync-context';
      nodeId: string;
    }
  | {
      type: 'apply-dataset-version';
      nodeId: string;
      datasetVersion: string;
    }
  | {
      type: 'clear-queue-revert-reason';
      nodeId: string;
    }
  | {
      type: 'set-draft-skill';
      nodeId: string;
      skillId: string | undefined;
    }
  | {
      type: 'revert-queued-draft';
      nodeId: string;
      revertReason: string;
      deletedSourceIds?: readonly string[];
      expectedIntentId?: string;
    };

export interface DraftTransitionResult {
  graph: CanvasDraftGraphState;
  draftId: string | null;
  selectedEdgeId?: string | null;
  focusDraftInput?: boolean;
  noOp?: boolean;
  wireStatus?: 'duplicate' | 'attached';
}

function redirectRequestToAnswerSource(
  rawSourceId: string,
  nodes: readonly WorkbenchNode[],
): { ok: true; sourceId: string; source: WorkbenchNode | undefined } | { ok: false; error: string } {
  let source = nodes.find(item => item.id === rawSourceId);
  if (source?.data.canvasExecution && !source.data.canvasAnswer && !isContentKind(source.data.kind)) {
    const answer = nodes.find(
      item => item.id === source!.data.answeredByNodeId && item.data.canvasAnswer?.requestNodeId === rawSourceId,
    );
    if (!answer) {
      return { ok: false, error: '回答尚未出现，请在回答出现后引用' };
    }
    source = answer;
    return { ok: true, sourceId: answer.id, source };
  }
  return { ok: true, sourceId: rawSourceId, source };
}

function isUsableDraftReferenceSource(source: WorkbenchNode | undefined): source is WorkbenchNode {
  if (!source || source.data.archived || source.data.kind === 'frame' || source.data.canvasResearchView !== undefined) {
    return false;
  }
  const material = isContentKind(source.data.kind)
    && Boolean(
      source.data.question.trim()
      || source.data.linkUrl?.trim()
      || source.data.researchFile
      || source.data.researchExcerpt
      || source.data.attachmentNames.length,
    );
  const isRunningDshSource = source.data.dshTurnState === 'running' || source.data.dshTurnState === 'waiting';
  return Boolean(source.data.response)
    || Boolean(source.data.canvasAnswer)
    || Boolean(source.data.record)
    || material
    || isRunningDshSource;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/**
 * Resolve the latest completed, non-archived, non-rejected Comparative Replay descendant
 * for `upstreamId`, traversing `replayOf` chains safely without cycles.
 */
export function resolveLatestReplayReplacement(
  upstreamId: string,
  nodes: readonly WorkbenchNode[],
): string | undefined {
  const byReplayOf = new Map<string, Array<{ node: WorkbenchNode; index: number }>>();
  nodes.forEach((node, index) => {
    const parentReplay = nonEmptyString(node.data.replayOf);
    if (!parentReplay || node.id === parentReplay) return;
    const list = byReplayOf.get(parentReplay) ?? [];
    list.push({ node, index });
    byReplayOf.set(parentReplay, list);
  });

  const visited = new Set<string>([upstreamId]);
  const queue: Array<{ id: string; depth: number }> = [{ id: upstreamId, depth: 0 }];
  let best: { node: WorkbenchNode; depth: number; index: number } | null = null;

  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = byReplayOf.get(current.id) ?? [];
    for (const child of children) {
      const nextDepth = current.depth + 1;
      if (
        isCompletedThoughtNode(child.node)
        && !child.node.data.archived
        && !child.node.data.rejectedExploration
      ) {
        const candidateStamp = nonEmptyString(child.node.data.modifiedAt) ?? nonEmptyString(child.node.data.createdAt) ?? '';
        const bestStamp = best
          ? (nonEmptyString(best.node.data.modifiedAt) ?? nonEmptyString(best.node.data.createdAt) ?? '')
          : '';
        const isBetter = !best
          || nextDepth > best.depth
          || (nextDepth === best.depth && candidateStamp > bestStamp)
          || (nextDepth === best.depth && candidateStamp === bestStamp && child.index > best.index);
        if (isBetter) {
          best = { node: child.node, depth: nextDepth, index: child.index };
        }
      }
      if (!visited.has(child.node.id)) {
        visited.add(child.node.id);
        queue.push({ id: child.node.id, depth: nextDepth });
      }
    }
  }

  return best?.node.id;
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

function defaultId(): string {
  return crypto.randomUUID();
}

function commitPreparedDraftIntoGraph(
  graph: CanvasDraftGraphState,
  draft: CanvasQuestionDraft,
  options: {
    position?: { x: number; y: number };
    allowEmptyInitialText?: boolean;
    applyPlacement?: boolean;
    placeNodes?: (nodes: WorkbenchNode[], edges: WorkbenchEdge[], newIds: string[]) => WorkbenchNode[];
    focusDraftInput?: boolean;
  } = {},
): DraftTransitionResult {
  const existing = graph.nodes.find(node => node.id === draft.requestId);
  if (existing?.data.archived) {
    throw new Error('已归档节点不可编辑');
  }
  if (existing && (isCompletedThoughtNode(existing) || !existing.data.questionDraft || existing.data.researchDelivery || existing.data.canvasExecution)) {
    throw new Error('这个请求已进入执行或已完成；请创建新的分支或对照重跑。');
  }
  if (existing?.data.questionDraft && 'branchSendIntent' in existing.data.questionDraft && existing.data.questionDraft.branchSendIntent) {
    throw new Error('请先取消等待发送，再修改草稿。');
  }
  if (draft.projectId !== graph.projectId) {
    throw new Error('请求属于另一画布；不能在当前画布执行。');
  }
  const passModes = computeDraftEdgePassModes(draft, graph.nodes);
  const edges = reconcileDraftContextEdges(graph.edges, draft.requestId, draft.sourceNodeIds, draft.updatedAt, passModes);
  const draftToInspect = options.allowEmptyInitialText && draft.branchDraftText !== undefined && !draft.branchDraftText.trim()
    ? (() => {
        const copy = { ...draft };
        delete copy.branchDraftText;
        return copy;
      })()
    : draft;
  const inspection = inspectCanvasDraft(draftToInspect, {
    projectId: graph.projectId,
    nodes: [...graph.nodes],
    edges,
  });
  if (inspection.reconciliation.length > 0) {
    throw new Error(inspection.reconciliation.join('\n'));
  }
  if (options.position && (!Number.isFinite(options.position.x) || !Number.isFinite(options.position.y))) {
    throw new Error('落点无法识别；请重新在画布空白处准备问题。');
  }
  const position = existing?.position
    ?? options.position
    ?? {
      x: 40,
      y: graph.nodes.length === 0
        ? 40
        : Math.max(...graph.nodes.map(node => node.position.y + (node.height ?? 240))) + 80,
    };
  const baseNode = existing ?? decodeGraph({
    nodes: [{ id: draft.requestId, position, data: { question: draft.question } }],
  })!.nodes[0];
  const updatedNode: WorkbenchNode = {
    ...baseNode,
    data: {
      ...baseNode.data,
      question: draft.question,
      questionDraft: draft,
      researchPending: false,
      isRoot: draft.intent === 'root',
      isBranch: draft.intent === 'branch',
      createdAt: draft.createdAt,
      modifiedAt: draft.updatedAt,
      ...(draft.source?.hypothesisId ? { hypothesisId: draft.source.hypothesisId } : {}),
    },
  };
  let nextNodes = existing
    ? graph.nodes.map(node => (node.id === updatedNode.id ? updatedNode : node))
    : [...graph.nodes, updatedNode];
  if (!existing && options.applyPlacement && options.placeNodes) {
    nextNodes = options.placeNodes(nextNodes, edges, [updatedNode.id]);
  }
  return {
    graph: {
      projectId: graph.projectId,
      nodes: nextNodes,
      edges,
    },
    draftId: updatedNode.id,
    selectedEdgeId: null,
    focusDraftInput: options.focusDraftInput,
  };
}

export function applyCanvasDraftCommand(
  graph: CanvasDraftGraphState,
  command: CanvasDraftCommand,
  options: DraftTransitionOptions = {},
): DraftTransitionResult {
  const now = options.now ?? new Date().toISOString();
  const generateId = options.generateId ?? defaultId;
  const nodes = [...graph.nodes];
  const edges = [...graph.edges];

  switch (command.type) {
    case 'create-thought': {
      const initialText = command.initialText ?? '';
      const id = command.draftId ?? `thought-${generateId()}`;
      const prepared = prepareCanvasDraft({
        projectId: graph.projectId,
        requestId: id,
        nodes,
        edges,
        intent: 'root',
        draftOrigin: 'thought',
        sourceNodeIds: [],
        ...(command.citedEntities ? { citedEntities: command.citedEntities } : {}),
        now,
        composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
        branchQuestionText: initialText.trim() ? initialText : '请继续说明',
      });
      const draft: CanvasQuestionDraft = { ...prepared, branchDraftText: initialText };
      let position = command.position;
      if (!position) {
        const visible = graph.nodes.filter(node => !node.data.archived && node.data.sessionCopyRemoved !== true);
        if (visible.length === 0) {
          position = { x: 120, y: 100 };
        } else {
          const maxRight = Math.max(...visible.map(node => node.position.x + (node.width ?? 420)));
          const minTop = Math.min(...visible.map(node => node.position.y));
          position = { x: Math.round(maxRight + 64), y: Math.round(minTop) };
        }
      }
      return commitPreparedDraftIntoGraph(graph, draft, {
        position,
        allowEmptyInitialText: true,
        focusDraftInput: true,
      });
    }

    case 'create-branch': {
      const source = graph.nodes.find(node => node.id === command.sourceId && !node.data.archived);
      const material = !!source && isContentKind(source.data.kind)
        && Boolean(
          source.data.question.trim()
          || source.data.linkUrl?.trim()
          || source.data.researchFile
          || source.data.researchExcerpt
          || source.data.attachmentNames.length,
        );
      const isRunningDshParent = source?.data.dshTurnState === 'running' || source?.data.dshTurnState === 'waiting';
      const hasUsableContent = !!source && (
        Boolean(source.data.response)
        || Boolean(source.data.canvasExecution)
        || Boolean(source.data.canvasAnswer)
        || Boolean(source.data.record)
        || material
        || isRunningDshParent
        || (source.data.kind === 'thought' && !source.data.questionDraft && Boolean(source.data.question.trim()))
      );
      if (!source || source.data.kind === 'frame' || source.data.canvasResearchView !== undefined || !hasUsableContent) {
        throw new Error('请先选择可用的回答或引用资料');
      }
      const owner = source.data.canvasAnswer
        ? graph.nodes.find(node => node.id === source.data.canvasAnswer?.requestNodeId)
        : source;
      const prior = owner?.data.questionDraft;
      const frozenVersion = typeof prior?.composition?.datasetVersion === 'string'
        && prior.composition.datasetVersion.trim()
        && prior.composition.datasetVersion !== 'not_recorded'
        ? prior.composition.datasetVersion.trim()
        : null;
      const useEvidenceGoal = command.researchMode === 'evidence'
        ? true
        : command.researchMode === 'thought'
          ? false
          : Boolean(prior?.researchGoal && frozenVersion);
      const limits = command.limits ?? options.defaultLimits ?? DEFAULT_RESEARCH_LIMITS;
      const initialGoal = command.initialGoal ?? '';
      const parentStaticallyMissingSession = isParentStaticallyMissingHostSession(source);
      const defaultContextPassMode: ContextPassMode = !isCarryableThoughtNode(source) || parentStaticallyMissingSession
        ? 'output-citation'
        : (command.contextPassMode ?? 'session-carry');
      const id = command.draftId ?? `branch-${generateId()}`;
      const prepared = prepareCanvasDraft({
        projectId: graph.projectId,
        requestId: id,
        nodes,
        edges,
        intent: 'branch',
        draftOrigin: 'branch',
        sourceNodeIds: [command.sourceId],
        branchParentNodeId: command.sourceId,
        contextPassMode: defaultContextPassMode,
        ...(command.citedEntities ? { citedEntities: command.citedEntities } : {}),
        now,
        composition: prior?.composition ?? { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
        ...(useEvidenceGoal
          ? {
              researchGoal: {
                text: initialGoal.trim() || '请继续说明',
                maxCalls: limits.maxCalls,
                deadlineMs: limits.deadlineMs,
              },
            }
          : { branchQuestionText: initialGoal.trim() || '请继续说明' }),
      });
      const draft: CanvasQuestionDraft = { ...prepared, branchDraftText: initialGoal };
      return commitPreparedDraftIntoGraph(graph, draft, {
        position: command.position,
        allowEmptyInitialText: true,
        applyPlacement: !command.position,
        placeNodes: options.placeNodes,
        focusDraftInput: true,
      });
    }

    case 'create-panel-revision': {
      const source = graph.nodes.find(node => node.id === command.sourceId && !node.data.archived);
      if (!source) throw new Error('来源节点已不存在');
      const prior = source.data.questionDraft;
      const initialGoal = command.initialGoal ?? prior?.researchGoal?.text ?? source.data.question ?? '';
      const limits = command.limits
        ?? (prior?.researchGoal
          ? { maxCalls: prior.researchGoal.maxCalls, deadlineMs: prior.researchGoal.deadlineMs }
          : (options.defaultLimits ?? DEFAULT_RESEARCH_LIMITS));
      const id = command.draftId ?? `branch-${generateId()}`;
      const prepared = prepareCanvasDraft({
        projectId: graph.projectId,
        requestId: id,
        nodes,
        edges,
        intent: 'branch',
        draftOrigin: 'panel-revision',
        sourceNodeIds: [command.sourceId],
        branchParentNodeId: command.sourceId,
        now,
        composition: prior?.composition ?? { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
        researchGoal: {
          ...(prior?.researchGoal?.protocol === 'investigation.v1'
            ? {
                protocol: 'investigation.v1' as const,
                ...(prior.researchGoal.compareExplanations ? { compareExplanations: true } : {}),
              }
            : {}),
          text: initialGoal.trim() || '请继续说明',
          maxCalls: limits.maxCalls,
          deadlineMs: limits.deadlineMs,
        },
        researchRevision: command.researchRevision,
      });
      const draft: CanvasQuestionDraft = { ...prepared, branchDraftText: initialGoal };
      return commitPreparedDraftIntoGraph(graph, draft, {
        position: command.position,
        allowEmptyInitialText: true,
        applyPlacement: !command.position,
        placeNodes: options.placeNodes,
        focusDraftInput: true,
      });
    }

    case 'create-fan-in': {
      const byId = new Map(graph.nodes.map(node => [node.id, node]));
      const eligible: string[] = [];
      const seen = new Set<string>();
      for (const rawId of command.sourceIds) {
        if (seen.has(rawId)) continue;
        const node = byId.get(rawId);
        if (
          !node
          || node.data.archived
          || node.data.kind === 'frame'
          || node.data.sessionCopyRemoved === true
          || node.data.canvasResearchView !== undefined
        ) {
          continue;
        }
        seen.add(rawId);
        eligible.push(rawId);
      }
      if (eligible.length < 2) {
        throw new Error('请先选择至少两个可合并的节点');
      }
      const id = command.draftId ?? `fanin-${generateId()}`;
      const initialGoal = command.initialGoal ?? '';
      const prepared = prepareCanvasDraft({
        projectId: graph.projectId,
        requestId: id,
        nodes,
        edges,
        intent: 'fan-in',
        draftOrigin: 'fan-in',
        sourceNodeIds: eligible,
        contextPassMode: 'output-citation',
        now,
        composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
        branchQuestionText: initialGoal.trim() || '请综合以上来源进行分析',
      });
      const draft: CanvasQuestionDraft = { ...prepared, branchDraftText: initialGoal };
      return commitPreparedDraftIntoGraph(graph, draft, {
        position: command.position,
        allowEmptyInitialText: true,
        applyPlacement: !command.position,
        placeNodes: options.placeNodes,
        focusDraftInput: true,
      });
    }

    case 'create-comparative-replay': {
      const source = graph.nodes.find((node) => node.id === command.sourceNodeId && !node.data.archived);
      if (
        !source
        || source.data.kind !== 'thought'
        || source.data.workItemProjection
        || source.data.canvasResearchView !== undefined
      ) {
        throw new Error('请选择可对照重跑的思维节点');
      }

      const incomingEdges = graph.edges
        .filter((edge) => edge.target === command.sourceNodeId && isContextEdge(edge))
        .sort((a, b) => (a.data.contextOrder ?? Number.MAX_SAFE_INTEGER) - (b.data.contextOrder ?? Number.MAX_SAFE_INTEGER));

      const validNodeIds = new Set(graph.nodes.filter((n) => !n.data.archived).map((n) => n.id));
      const remapUpstreamId = (rawId: string): string => {
        const explicit = command.sourceReplacements?.[rawId];
        if (explicit && validNodeIds.has(explicit)) return explicit;
        if (command.useLatestPremises) {
          const latest = resolveLatestReplayReplacement(rawId, graph.nodes);
          if (latest && latest !== command.sourceNodeId && validNodeIds.has(latest)) return latest;
        }
        return rawId;
      };

      const edgeSources = [...new Set(incomingEdges.map((edge) => remapUpstreamId(edge.source)))]
        .filter((id) => id !== command.sourceNodeId && validNodeIds.has(id));
      const draftSources = [...new Set((source.data.questionDraft?.sourceNodeIds ?? []).map(remapUpstreamId))]
        .filter((id) => id !== command.sourceNodeId && validNodeIds.has(id));
      const upstreamSourceIds = edgeSources.length > 0 ? edgeSources : draftSources;

      const explicitCarryEdge = incomingEdges.find(
        (edge) => resolveEdgeContextPassMode(edge, nodes, edges) === 'session-carry',
      );
      const remappedExplicitCarry = explicitCarryEdge ? remapUpstreamId(explicitCarryEdge.source) : undefined;
      const priorDraft = source.data.questionDraft;
      const remappedPriorBranchParent = priorDraft?.branchParentNodeId
        ? remapUpstreamId(priorDraft.branchParentNodeId)
        : undefined;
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
      const carryNode = rawInheritedCarryParentId ? graph.nodes.find((n) => n.id === rawInheritedCarryParentId) : undefined;
      const inheritedCarryParentId = isCarryableThoughtNode(carryNode)
        ? rawInheritedCarryParentId
        : undefined;

      const inheritedIntent: ExecutionIntent = upstreamSourceIds.length === 0
        ? 'root'
        : upstreamSourceIds.length > 1
          ? 'fan-in'
          : 'branch';

      const defaultPassMode: ContextPassMode | undefined = upstreamSourceIds.length === 0
        ? undefined
        : command.contextPassMode
          ?? (inheritedCarryParentId ? 'session-carry' : 'output-citation');

      const branchParentNodeId = upstreamSourceIds.length === 0
        ? undefined
        : defaultPassMode === 'session-carry'
          ? inheritedCarryParentId
          : (upstreamSourceIds.length === 1 ? upstreamSourceIds[0] : inheritedCarryParentId);

      const questionText = (command.questionOverride ?? source.data.question ?? '').trim() || source.data.question || '';
      const replayId = command.draftId ?? `replay-${generateId()}`;
      const composition = priorDraft?.composition
        ? structuredClone(priorDraft.composition)
        : { mode: 'entity' as const, condition: 'ln' as const, direction: 'both' as const, datasetVersion: null };

      const prepared = prepareCanvasDraft({
        projectId: graph.projectId,
        requestId: replayId,
        nodes,
        edges,
        intent: inheritedIntent,
        draftOrigin: 'replay',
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

      const passModes = computeDraftEdgePassModes(draft, graph.nodes);
      const wiredEdges = reconcileDraftContextEdges(edges, replayId, upstreamSourceIds, now, passModes);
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

      if (questionText.trim() !== '') {
        const inspection = inspectCanvasDraft(draft, { projectId: graph.projectId, nodes, edges: nextEdges });
        if (inspection.reconciliation.length > 0) {
          throw new Error(inspection.reconciliation.join('\n'));
        }
      }

      const initialPos = command.position ?? (
        upstreamSourceIds.length === 0
          ? adjacentRootReplayPosition(source, graph.nodes)
          : { x: source.position.x, y: source.position.y + (source.height ?? 240) + 36 }
      );
      if (!Number.isFinite(initialPos.x) || !Number.isFinite(initialPos.y)) {
        throw new Error('落点无法识别；请重新在画布空白处准备问题。');
      }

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
          ...(command.openChannelOverride ? { dshOverridePrompt: true } : {}),
        },
      };

      const combinedNodes = [...graph.nodes, replayNode];
      const placedNodes = command.position || upstreamSourceIds.length === 0 || !options.placeNodes
        ? combinedNodes
        : options.placeNodes(combinedNodes, nextEdges, [replayId]);

      return {
        graph: {
          projectId: graph.projectId,
          nodes: placedNodes,
          edges: nextEdges,
        },
        draftId: replayId,
        selectedEdgeId: null,
        focusDraftInput: true,
      };
    }

    case 'save-draft': {
      return commitPreparedDraftIntoGraph(graph, command.draft, {
        position: command.position,
        focusDraftInput: false,
      });
    }

    case 'add-reference': {
      const node = graph.nodes.find(item => item.id === command.nodeId);
      const draft = node?.data.questionDraft;
      if (!draft || !node) {
        if (command.silentOnRejected) return { graph, draftId: null, noOp: true };
        throw new Error('草稿已不存在');
      }
      if (draft.projectId !== graph.projectId || node.data.archived || node.data.canvasExecution || node.data.researchDelivery) {
        if (command.silentOnRejected) return { graph, draftId: null, noOp: true };
        throw new Error('只能修改当前画布中尚未发送的草稿');
      }
      const wireRejection = draftWireRejectionReason(draft);
      if (wireRejection) {
        if (command.silentOnRejected) return { graph, draftId: null, noOp: true };
        throw new Error(wireRejection);
      }
      const redirected = redirectRequestToAnswerSource(command.sourceId, graph.nodes);
      if (!redirected.ok) {
        if (command.silentOnRejected) return { graph, draftId: null, noOp: true };
        throw new Error(redirected.error);
      }
      const resolvedSourceId = redirected.sourceId;
      if (draft.sourceNodeIds.includes(resolvedSourceId)) {
        return { graph, draftId: node.id, noOp: true };
      }
      if (!isUsableDraftReferenceSource(redirected.source)) {
        if (command.silentOnRejected) return { graph, draftId: null, noOp: true };
        throw new Error('请选择可读引用资料或已有回答的来源');
      }
      const issue = connectionProblem({ source: resolvedSourceId, target: node.id }, nodes, edges);
      if (issue) {
        if (command.silentOnRejected) return { graph, draftId: null, noOp: true };
        throw new Error(issue);
      }
      const reconciled = applyCanvasDraftCommand(
        graph,
        {
          type: 'reconcile-sources',
          nodeId: node.id,
          sourceNodeIds: [...draft.sourceNodeIds, resolvedSourceId],
          allowRemovePinnedParent: command.allowRemovePinnedParent ?? false,
          silentOnRejected: command.silentOnRejected,
        },
        options,
      );
      if (reconciled.noOp) return reconciled;
      const addedEdgeId = reconciled.graph.edges.find(
        edge => edge.target === draft.requestId && edge.source === resolvedSourceId && isContextEdge(edge),
      )?.id ?? `${draft.requestId}:context:${resolvedSourceId}`;
      return {
        ...reconciled,
        selectedEdgeId: addedEdgeId,
      };
    }

    case 'remove-reference': {
      const node = graph.nodes.find(item => item.id === command.nodeId);
      const draft = node?.data.questionDraft;
      if (!draft || !draft.sourceNodeIds.includes(command.sourceId)) {
        if (command.silentOnRejected) return { graph, draftId: null, noOp: true };
        throw new Error('待发送的引用已不存在');
      }
      if (!node || draft.projectId !== graph.projectId || node.data.archived || node.data.canvasExecution || node.data.researchDelivery) {
        if (command.silentOnRejected) return { graph, draftId: null, noOp: true };
        throw new Error('只能修改当前画布中尚未发送的草稿');
      }
      return applyCanvasDraftCommand(
        graph,
        {
          type: 'reconcile-sources',
          nodeId: command.nodeId,
          sourceNodeIds: draft.sourceNodeIds.filter(id => id !== command.sourceId),
          allowRemovePinnedParent: command.allowRemovePinnedParent ?? false,
          silentOnRejected: command.silentOnRejected,
        },
        options,
      );
    }

    case 'wire-follow-up': {
      const redirected = redirectRequestToAnswerSource(command.sourceId, graph.nodes);
      if (!redirected.ok) {
        throw new Error(redirected.error);
      }
      const resolvedSourceId = redirected.sourceId;
      const existing = graph.nodes.find(node =>
        !node.data.archived
        && !node.data.canvasExecution
        && !node.data.researchDelivery
        && node.data.questionDraft?.branchParentNodeId === command.targetCardId,
      );
      const existingIsOutputCitation = existing?.data.questionDraft?.contextPassMode === 'output-citation';
      if (!existingIsOutputCitation && hasAncestorContext(resolvedSourceId, command.targetCardId, graph.nodes, graph.edges)) {
        return { graph, draftId: existing?.id ?? null, noOp: true, wireStatus: 'duplicate' };
      }
      if (!isUsableDraftReferenceSource(redirected.source)) {
        throw new Error('请选择可读引用资料或已有回答的来源');
      }
      if (existing) {
        const attached = applyCanvasDraftCommand(
          graph,
          { type: 'add-reference', nodeId: existing.id, sourceId: resolvedSourceId },
          options,
        );
        return {
          ...attached,
          draftId: existing.id,
          wireStatus: 'attached',
        };
      }
      const created = applyCanvasDraftCommand(
        graph,
        { type: 'create-branch', sourceId: command.targetCardId, draftId: command.draftId },
        options,
      );
      const draftId = created.draftId!;
      const attached = applyCanvasDraftCommand(
        created.graph,
        { type: 'add-reference', nodeId: draftId, sourceId: resolvedSourceId },
        options,
      );
      return {
        graph: attached.graph,
        draftId,
        selectedEdgeId: attached.selectedEdgeId ?? created.selectedEdgeId ?? null,
        focusDraftInput: true,
        noOp: false,
        wireStatus: 'attached',
      };
    }

    case 'reconcile-sources': {
      const node = graph.nodes.find(item => item.id === command.nodeId);
      const draft = node?.data.questionDraft;
      if (!node || !draft || draft.projectId !== graph.projectId || node.data.archived || node.data.canvasExecution || node.data.researchDelivery) {
        if (command.silentOnRejected) {
          return { graph, draftId: null, noOp: true };
        }
        throw new Error('只能修改当前画布中尚未发送的草稿');
      }
      const wireRejection = draftWireRejectionReason(draft);
      if (wireRejection) {
        if (command.silentOnRejected) {
          return { graph, draftId: null, noOp: true };
        }
        throw new Error(wireRejection);
      }

      const uniqueSources = [...new Set(command.sourceNodeIds)];
      const { isPeerFanIn, existingParent, allowEmptySources } = classifyDraftWiringRole(draft, node, graph.nodes);

      if (uniqueSources.length === 0) {
        if (!command.allowRemovePinnedParent && !allowEmptySources) {
          throw new Error('不能移除追问的主来源');
        }
        const baseWithoutParent = { ...draft };
        delete baseWithoutParent.branchParentNodeId;
        delete baseWithoutParent.contextPassMode;
        const nextEdges = reconcileDraftContextEdges(edges, draft.requestId, [], now);
        const emptyDraft = draft.branchDraftText !== undefined && !draft.branchDraftText.trim();
        const updated = prepareCanvasDraft({
          ...baseWithoutParent,
          nodes,
          edges: nextEdges,
          baseDraft: baseWithoutParent,
          sourceNodeIds: [],
          branchParentNodeId: undefined,
          contextPassMode: undefined,
          intent: 'root',
          now,
        });
        if (draft.branchDraftText !== undefined) {
          updated.branchDraftText = draft.branchDraftText;
        }
        return {
          graph: {
            projectId: graph.projectId,
            nodes: graph.nodes.map(item => (item.id !== node.id ? item : {
              ...item,
              data: {
                ...item.data,
                question: updated.question,
                questionDraft: updated,
                isRoot: true,
                isBranch: false,
                modifiedAt: updated.updatedAt,
              },
            })),
            edges: nextEdges,
          },
          draftId: node.id,
          selectedEdgeId: null,
          focusDraftInput: emptyDraft,
        };
      }

      if (!command.allowRemovePinnedParent && !allowEmptySources) {
        if (!existingParent || uniqueSources[0] !== existingParent) {
          throw new Error('不能移除追问的主来源');
        }
      }

      const wasRoot = draft.intent === 'root' && draft.sourceNodeIds.length === 0;
      const nextIntent: ExecutionIntent = uniqueSources.length > 1
        ? 'fan-in'
        : (draft.intent === 'continue' ? 'continue' : 'branch');

      const nextBranchParent = isPeerFanIn
        ? (command.branchParentNodeId && uniqueSources.includes(command.branchParentNodeId) ? command.branchParentNodeId : undefined)
        : command.branchParentNodeId !== undefined
          ? (uniqueSources.includes(command.branchParentNodeId) ? command.branchParentNodeId : undefined)
          : (draft.branchParentNodeId && uniqueSources.includes(draft.branchParentNodeId)
              ? draft.branchParentNodeId
              : (wasRoot || (!command.allowRemovePinnedParent && allowEmptySources) ? uniqueSources[0] : undefined));

      const primaryNode = nextBranchParent ? graph.nodes.find(item => item.id === nextBranchParent) : undefined;
      const primaryIsCarryableThought = isCarryableThoughtNode(primaryNode);
      const primaryStaticallyMissingSession = isParentStaticallyMissingHostSession(primaryNode);
      const nextContextPassMode: ContextPassMode = command.contextPassMode !== undefined
        ? command.contextPassMode
        : isPeerFanIn || !primaryIsCarryableThought
          ? 'output-citation'
          : wasRoot
            ? 'output-citation'
            : nextBranchParent
              ? (draft.contextPassMode ?? (primaryStaticallyMissingSession ? 'output-citation' : 'session-carry'))
              : 'output-citation';

      const passModes = computeDraftEdgePassModes(
        {
          intent: nextIntent,
          draftOrigin: draft.draftOrigin,
          sourceNodeIds: uniqueSources,
          branchParentNodeId: nextBranchParent,
          contextPassMode: nextContextPassMode,
        },
        graph.nodes,
      );
      const nextEdges = reconcileDraftContextEdges(edges, draft.requestId, uniqueSources, now, passModes);
      const baseDraft = { ...draft };
      if (!nextBranchParent) delete baseDraft.branchParentNodeId;
      const emptyDraft = draft.branchDraftText !== undefined && !draft.branchDraftText.trim();
      const updated = prepareCanvasDraft({
        ...baseDraft,
        baseDraft,
        nodes,
        edges: nextEdges,
        intent: nextIntent,
        sourceNodeIds: uniqueSources,
        branchParentNodeId: nextBranchParent,
        contextPassMode: nextContextPassMode,
        now,
      });
      if (draft.branchDraftText !== undefined) {
        updated.branchDraftText = draft.branchDraftText;
      }
      const nextNodes = graph.nodes.map(item => (item.id !== node.id ? item : {
        ...item,
        data: {
          ...item.data,
          question: updated.question,
          questionDraft: updated,
          isRoot: updated.intent === 'root',
          isBranch: updated.intent === 'branch',
          modifiedAt: updated.updatedAt,
        },
      }));
      return {
        graph: {
          projectId: graph.projectId,
          nodes: nextNodes,
          edges: nextEdges,
        },
        draftId: node.id,
        selectedEdgeId: null,
        focusDraftInput: emptyDraft,
      };
    }

    case 'set-pass-mode': {
      const node = graph.nodes.find(item => item.id === command.nodeId);
      const draft = node?.data.questionDraft;
      if (!node || !draft || draft.projectId !== graph.projectId || node.data.archived || node.data.canvasExecution || node.data.researchDelivery) {
        throw new Error('只能修改当前画布中尚未发送的草稿');
      }
      const wireRejection = draftWireRejectionReason(draft);
      if (wireRejection) throw new Error(wireRejection);
      const { canSelectSessionCarry, parentStaticallyMissingSession } = resolveDraftPassModeState(draft, graph.nodes);
      if (command.mode === 'session-carry' && !canSelectSessionCarry) {
        throw new Error(
          parentStaticallyMissingSession
            ? '父节点无宿主会话，无法切至「会话延续」'
            : '当前草稿没有单一可延续会话的父思维节点，无法切至「会话延续」',
        );
      }
      if (draft.contextPassMode === command.mode) {
        const expectedModes = computeDraftEdgePassModes(draft, graph.nodes);
        const alreadySynced = draft.sourceNodeIds.every(sourceId => {
          const edge = graph.edges.find(e => e.source === sourceId && e.target === command.nodeId && isContextEdge(e));
          return edge?.data.contextPassMode === expectedModes.get(sourceId);
        });
        if (alreadySynced) {
          return { graph, draftId: node.id, noOp: true };
        }
      }
      const passModes = computeDraftEdgePassModes({ ...draft, contextPassMode: command.mode }, graph.nodes);
      const nextEdges = reconcileDraftContextEdges(edges, draft.requestId, draft.sourceNodeIds, now, passModes);
      const updated = prepareCanvasDraft({
        ...draft,
        baseDraft: draft,
        nodes,
        edges: nextEdges,
        contextPassMode: command.mode,
        now,
      });
      if (draft.branchDraftText !== undefined) {
        updated.branchDraftText = draft.branchDraftText;
      }
      return {
        graph: {
          projectId: graph.projectId,
          nodes: graph.nodes.map(item => (item.id !== command.nodeId ? item : {
            ...item,
            data: {
              ...item.data,
              question: updated.question,
              questionDraft: updated,
              modifiedAt: updated.updatedAt,
            },
          })),
          edges: nextEdges,
        },
        draftId: node.id,
      };
    }

    case 'add-cited-entity': {
      const node = graph.nodes.find(item => item.id === command.nodeId);
      const draft = node?.data.questionDraft;
      if (!node || !draft || draft.projectId !== graph.projectId || node.data.archived || !isUnsentCanvasDraftNode(node)) {
        throw new Error('只能修改当前画布中尚未发送的草稿');
      }
      if ('branchSendIntent' in draft && draft.branchSendIntent) {
        throw new Error('请先取消等待发送，再修改草稿。');
      }
      const normalized = normalizeCanvasCitedEntity(command.entity);
      if (!normalized) {
        return { graph, draftId: node.id, noOp: true, focusDraftInput: true };
      }
      const merged = mergeCanvasCitedEntities(draft.citedEntities, [normalized]);
      if (!merged.changed) {
        return { graph, draftId: node.id, noOp: true, focusDraftInput: true };
      }
      const updated = prepareCanvasDraft({
        ...draft,
        baseDraft: draft,
        nodes,
        edges,
        citedEntities: merged.entities,
        now,
      });
      if (draft.branchDraftText !== undefined) {
        updated.branchDraftText = draft.branchDraftText;
      }
      return {
        graph: {
          projectId: graph.projectId,
          nodes: graph.nodes.map(item => (item.id !== command.nodeId ? item : {
            ...item,
            data: {
              ...item.data,
              question: updated.question,
              questionDraft: updated,
              modifiedAt: updated.updatedAt,
            },
          })),
          edges,
        },
        draftId: node.id,
        focusDraftInput: true,
      };
    }

    case 'remove-cited-entity': {
      const node = graph.nodes.find(item => item.id === command.nodeId);
      const draft = node?.data.questionDraft;
      if (!node || !draft || draft.projectId !== graph.projectId || node.data.archived || !isUnsentCanvasDraftNode(node)) {
        throw new Error('只能修改当前画布中尚未发送的草稿');
      }
      if ('branchSendIntent' in draft && draft.branchSendIntent) {
        throw new Error('请先取消等待发送，再修改草稿。');
      }
      const targetDedupeKey = canvasCitedEntityDedupeKey({ key: command.key, value: command.value });
      const existing = draft.citedEntities ?? [];
      const nextEntities = existing.filter((item) => canvasCitedEntityDedupeKey(item) !== targetDedupeKey);
      if (nextEntities.length === existing.length) {
        return { graph, draftId: node.id, noOp: true };
      }
      const updated = prepareCanvasDraft({
        ...draft,
        baseDraft: draft,
        nodes,
        edges,
        citedEntities: nextEntities,
        now,
      });
      if (draft.branchDraftText !== undefined) {
        updated.branchDraftText = draft.branchDraftText;
      }
      return {
        graph: {
          projectId: graph.projectId,
          nodes: graph.nodes.map(item => (item.id !== command.nodeId ? item : {
            ...item,
            data: {
              ...item.data,
              question: updated.question,
              questionDraft: updated,
              modifiedAt: updated.updatedAt,
            },
          })),
          edges,
        },
        draftId: node.id,
        focusDraftInput: false,
      };
    }

    case 'update-text': {
      const node = graph.nodes.find(item => item.id === command.nodeId);
      const draft = node?.data.questionDraft;
      if (!node || !draft || draft.projectId !== graph.projectId || node.data.archived || node.data.canvasExecution || node.data.researchDelivery) {
        throw new Error('这张草稿不可编辑');
      }
      const existingIntent = draft.branchSendIntent;
      if (existingIntent && existingIntent.state !== 'waiting') {
        throw new Error('请先修改并取消等待发送');
      }
      if (command.text.length > 24000) {
        throw new Error('追问不能超过 24000 字');
      }
      const { branchSendIntent: _savedIntent, ...draftWithoutIntent } = draft;
      const updated = command.text.trim()
        ? prepareCanvasDraft({
            ...draftWithoutIntent,
            nodes,
            edges,
            baseDraft: draftWithoutIntent,
            now,
            ...(draftWithoutIntent.researchGoal
              ? { researchGoal: { ...draftWithoutIntent.researchGoal, text: command.text } }
              : { branchQuestionText: command.text }),
          })
        : draftWithoutIntent;
      const nextDraftWithoutIntent: CanvasQuestionDraft = { ...updated, branchDraftText: command.text };
      delete nextDraftWithoutIntent.branchSendIntent;
      const nextDraft: CanvasQuestionDraft = existingIntent?.state === 'waiting'
        ? {
            ...nextDraftWithoutIntent,
            branchSendIntent: {
              ...existingIntent,
              basis: JSON.stringify(nextDraftWithoutIntent),
            },
          }
        : nextDraftWithoutIntent;
      const follow = node.data.researchCanvasFollowUp;
      return {
        graph: {
          projectId: graph.projectId,
          nodes: graph.nodes.map(item => (item.id !== command.nodeId ? item : {
            ...item,
            data: {
              ...item.data,
              question: nextDraft.question,
              questionDraft: nextDraft,
              modifiedAt: nextDraft.updatedAt,
              ...(follow && typeof follow === 'object' ? { researchCanvasFollowUp: { ...follow, draftText: command.text } } : {}),
            },
          })),
          edges,
        },
        draftId: node.id,
      };
    }

    case 'sync-context': {
      const node = graph.nodes.find(item => item.id === command.nodeId);
      const draft = node?.data.questionDraft;
      if (!node || node.data.archived || !draft || draft.projectId !== graph.projectId || node.data.canvasExecution || node.data.researchDelivery) {
        return { graph, draftId: null, noOp: true };
      }
      if ('branchSendIntent' in draft && draft.branchSendIntent) {
        return { graph, draftId: null, noOp: true };
      }
      const refreshed = prepareCanvasDraft({
        ...draft,
        baseDraft: draft,
        nodes,
        edges,
        now,
      });
      if (draft.branchDraftText !== undefined) {
        refreshed.branchDraftText = draft.branchDraftText;
      }
      return {
        graph: {
          projectId: graph.projectId,
          nodes: graph.nodes.map(item => (item.id !== command.nodeId ? item : {
            ...item,
            data: {
              ...item.data,
              question: refreshed.question,
              questionDraft: refreshed,
              modifiedAt: refreshed.updatedAt,
            },
          })),
          edges,
        },
        draftId: node.id,
      };
    }

    case 'apply-dataset-version': {
      const node = graph.nodes.find(item => item.id === command.nodeId);
      const draft = node?.data.questionDraft;
      if (!node || node.data.archived || !draft || draft.projectId !== graph.projectId || node.data.canvasExecution || node.data.researchDelivery) {
        return { graph, draftId: null, noOp: true };
      }
      if ('branchSendIntent' in draft && draft.branchSendIntent) {
        return { graph, draftId: null, noOp: true };
      }
      const updated = prepareCanvasDraft({
        ...draft,
        baseDraft: draft,
        nodes,
        edges,
        composition: { ...draft.composition, datasetVersion: command.datasetVersion },
        now,
      });
      if (draft.branchDraftText !== undefined) {
        updated.branchDraftText = draft.branchDraftText;
      }
      const exampleRaw = node.data.researchCanvasExample as { fixture?: unknown; native?: unknown } | undefined;
      const isExample = exampleRaw?.fixture === true;
      if (isExample || draft.exampleVersionRequired) {
        updated.exampleVersionRequired = true;
        updated.exampleConfirmedDatasetVersion = command.datasetVersion;
      }
      return {
        graph: {
          projectId: graph.projectId,
          nodes: graph.nodes.map(item => (item.id !== command.nodeId ? item : {
            ...item,
            data: {
              ...item.data,
              question: updated.question,
              questionDraft: updated,
              modifiedAt: updated.updatedAt,
              ...(isExample ? { researchCanvasExample: { ...exampleRaw, native: true } } : {}),
            },
          })),
          edges,
        },
        draftId: node.id,
      };
    }

    case 'clear-queue-revert-reason': {
      const node = graph.nodes.find(item => item.id === command.nodeId);
      const draft = node?.data.questionDraft;
      if (!node || node.data.archived || !draft || !draft.queueRevertReason) {
        return { graph, draftId: null, noOp: true };
      }
      const { queueRevertReason: _removed, ...rest } = draft;
      return {
        graph: {
          projectId: graph.projectId,
          nodes: graph.nodes.map(item => (item.id !== command.nodeId ? item : {
            ...item,
            data: { ...item.data, questionDraft: rest },
          })),
          edges,
        },
        draftId: node.id,
      };
    }

    case 'set-draft-skill': {
      const node = graph.nodes.find(item => item.id === command.nodeId);
      if (!node || node.data.archived || !node.data.questionDraft || node.data.canvasExecution || node.data.researchDelivery) {
        return { graph, draftId: null, noOp: true };
      }
      return {
        graph: {
          projectId: graph.projectId,
          nodes: graph.nodes.map(item => (item.id !== command.nodeId ? item : {
            ...item,
            data: { ...item.data, draftSkill: command.skillId },
          })),
          edges,
        },
        draftId: node.id,
      };
    }

    case 'revert-queued-draft': {
      const node = graph.nodes.find(item => item.id === command.nodeId);
      const draft = node?.data.questionDraft;
      if (!node || !draft || node.data.archived || node.data.canvasExecution || node.data.researchDelivery) {
        return { graph, draftId: null, noOp: true };
      }
      if (graph.projectId && draft.projectId !== graph.projectId) {
        return { graph, draftId: null, noOp: true };
      }
      if (draft.branchSendIntent?.state !== 'waiting') {
        return { graph, draftId: null, noOp: true };
      }
      if (command.expectedIntentId !== undefined && draft.branchSendIntent.id !== command.expectedIntentId) {
        return { graph, draftId: null, noOp: true };
      }

      const preservedText = draft.branchDraftText ?? draft.question;
      const { branchSendIntent: _removedIntent, queueRevertReason: _removedReason, ...clean } = draft;
      const deletedSet = new Set(command.deletedSourceIds ?? []);
      const remainingSources = deletedSet.size > 0
        ? clean.sourceNodeIds.filter(sourceId => !deletedSet.has(sourceId) && graph.nodes.some(n => n.id === sourceId && !n.data.archived))
        : clean.sourceNodeIds;

      let nextEdges = edges;
      let nextDraft: CanvasQuestionDraft;
      if (deletedSet.size > 0 && remainingSources.length !== clean.sourceNodeIds.length) {
        const nextIntent: ExecutionIntent = remainingSources.length === 0
          ? 'root'
          : remainingSources.length > 1
            ? 'fan-in'
            : clean.intent === 'continue' ? 'continue' : 'branch';
        const nextParent = clean.branchParentNodeId && remainingSources.includes(clean.branchParentNodeId)
          ? clean.branchParentNodeId
          : undefined;
        const nextPassMode: ContextPassMode | undefined = remainingSources.length === 0
          ? undefined
          : (nextParent ? clean.contextPassMode : 'output-citation');
        const passModes = computeDraftEdgePassModes(
          {
            intent: nextIntent,
            draftOrigin: clean.draftOrigin,
            sourceNodeIds: remainingSources,
            branchParentNodeId: nextParent,
            contextPassMode: nextPassMode,
          },
          graph.nodes,
        );
        nextEdges = reconcileDraftContextEdges(edges, clean.requestId, remainingSources, now, passModes);
        const base = { ...clean };
        if (!nextParent) delete base.branchParentNodeId;
        if (!nextPassMode) delete base.contextPassMode;
        const rebuilt = prepareCanvasDraft({
          ...base,
          baseDraft: base,
          nodes,
          edges: nextEdges,
          intent: nextIntent,
          sourceNodeIds: remainingSources,
          branchParentNodeId: nextParent,
          contextPassMode: nextPassMode,
          now,
        });
        nextDraft = {
          ...rebuilt,
          ...(draft.branchDraftText !== undefined ? { branchDraftText: preservedText } : {}),
          queueRevertReason: command.revertReason,
        };
      } else {
        nextDraft = {
          ...clean,
          ...(draft.branchDraftText !== undefined ? { branchDraftText: preservedText } : {}),
          queueRevertReason: command.revertReason,
          updatedAt: now,
        };
      }
      delete nextDraft.branchSendIntent;
      return {
        graph: {
          projectId: graph.projectId,
          nodes: graph.nodes.map(item => (item.id !== command.nodeId ? item : {
            ...item,
            data: {
              ...item.data,
              question: nextDraft.question,
              questionDraft: nextDraft,
              isRoot: nextDraft.intent === 'root',
              isBranch: nextDraft.intent === 'branch',
              modifiedAt: now,
            },
          })),
          edges: nextEdges,
        },
        draftId: node.id,
      };
    }
  }
}

function sourceDependsOnDeletedTargets(
  sourceId: string,
  byId: ReadonlyMap<string, WorkbenchNode>,
  targetIds: ReadonlySet<string>,
): boolean {
  if (targetIds.has(sourceId)) return true;
  const source = byId.get(sourceId);
  const ownerId = source?.data.canvasAnswer?.requestNodeId;
  return Boolean(ownerId && targetIds.has(ownerId));
}

/** Pure batch helper for node deletion (`store.removeNodes` / `confirmDeleteBoundary`). */
export function revertQueuedDraftsForDeletedSources(
  remainingGraph: CanvasDraftGraphState,
  allNodesBeforeDelete: readonly WorkbenchNode[],
  deletedIds: ReadonlySet<string>,
  options: DraftTransitionOptions = {},
): CanvasDraftGraphState {
  if (deletedIds.size === 0) return remainingGraph;
  const byId = new Map(allNodesBeforeDelete.map(node => [node.id, node]));
  let workingGraph = remainingGraph;
  for (const node of remainingGraph.nodes) {
    if (node.data.archived || node.data.canvasExecution || node.data.researchDelivery) continue;
    const draft = node.data.questionDraft;
    if (!draft || draft.branchSendIntent?.state !== 'waiting') continue;
    const primaryParent = draft.branchParentNodeId ?? draft.sourceNodeIds[0];
    const primaryHit = Boolean(primaryParent && sourceDependsOnDeletedTargets(primaryParent, byId, deletedIds));
    const affectedSources = draft.sourceNodeIds.filter(id => sourceDependsOnDeletedTargets(id, byId, deletedIds));
    if (!primaryHit && affectedSources.length === 0) continue;
    const result = applyCanvasDraftCommand(
      { ...workingGraph, projectId: workingGraph.projectId || draft.projectId },
      {
        type: 'revert-queued-draft',
        nodeId: node.id,
        revertReason: primaryHit ? QUEUE_REVERT_REASONS.parentDeleted : QUEUE_REVERT_REASONS.sourceDeleted,
        deletedSourceIds: affectedSources,
        expectedIntentId: draft.branchSendIntent.id,
      },
      options,
    );
    if (!result.noOp) {
      workingGraph = {
        projectId: remainingGraph.projectId,
        nodes: result.graph.nodes,
        edges: result.graph.edges,
      };
    }
  }
  return workingGraph;
}

export function wireReferenceToFollowUpInGraph(
  graph: CanvasDraftGraphState,
  targetCardId: string,
  sourceId: string,
  options: DraftTransitionOptions = {},
): { graph: CanvasDraftGraphState; status: 'duplicate' | 'attached'; draftId?: string } {
  const result = applyCanvasDraftCommand(
    graph,
    { type: 'wire-follow-up', targetCardId, sourceId },
    options,
  );
  return {
    graph: result.graph,
    status: result.wireStatus ?? 'attached',
    ...(result.draftId ? { draftId: result.draftId } : {}),
  };
}
