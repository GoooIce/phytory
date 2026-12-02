import { composeQuestion, type ResearchMode, type ResearchEntity, type ResearchCondition, type ResearchDirection } from './research.ts';
import { compileExecutionContext, canvasDraftSource, isExecutionContextEdge, type CanvasDraftSource, type ExecutionIntent, type ExecutionContextSource } from './execution-context.ts';
export type { CanvasDraftSource } from './execution-context.ts';
import { isContentKind, type ContextPassMode, type WorkbenchNode, type WorkbenchEdge } from './model.ts';
import { hypothesisScopeReconciliation } from './hypothesis-goal-scope.ts';
import { researchIdentityIssues } from './research-identity.ts';
import { validateResearchGoal, type ResearchGoal } from './research-task.ts';
import { researchRevisionShape, verificationContext, type ResearchRevision } from './research-revision.ts';
import { inheritedCanvasWorkspace } from './canvas-workspace-selection.ts';
import { computeDraftEdgePassModes, draftWireRejectionReason, reconcileDraftContextEdges, registerDraftWireSync } from './draft-wire-sync.ts';
export { computeDraftEdgePassModes, draftWireRejectionReason, reconcileDraftContextEdges } from './draft-wire-sync.ts';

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
  /** Native dsh turn options captured when queuing an inline follow-up. */
  dshOptions?: { preset?: string; model?: string; reasoningEffort?: string };
}

export interface CanvasQuestionDraft {
  version: 1;
  requestId: string;
  projectId: string;
  composition: ResearchComposition;
  question: string;
  intent: ExecutionIntent;
  sourceNodeIds: string[];
  /** Stable mainline when a branch also cites other answered turns. */
  branchParentNodeId?: string;
  /** Spec #109 / ADR-0012: explicit dual-track context passing mode for this draft. */
  contextPassMode?: ContextPassMode;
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
  sourceNodeIds: string[];
  branchParentNodeId?: string;
  contextPassMode?: ContextPassMode;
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

/** Rebuild an unsent draft and its canonical incoming context edges for a new source list. */
export function syncDraftSourcesInGraph(input: {
  projectId: string;
  node: WorkbenchNode;
  sourceNodeIds: string[];
  nodes: WorkbenchNode[];
  edges: WorkbenchEdge[];
  now: string;
  branchParentNodeId?: string;
  contextPassMode?: ContextPassMode;
}): { draft: CanvasQuestionDraft; edges: WorkbenchEdge[] } | null {
  const { projectId, node, nodes, edges, now } = input;
  const draft = node.data.questionDraft;
  if (!draft || draft.projectId !== projectId || node.data.canvasExecution || node.data.researchDelivery) return null;
  if (draftWireRejectionReason(draft)) return null;
  const uniqueSources = [...new Set(input.sourceNodeIds)];
  const nextIntent: ExecutionIntent = uniqueSources.length === 0
    ? 'root'
    : uniqueSources.length > 1
      ? 'fan-in'
      : draft.intent === 'continue' ? 'continue' : 'branch';
  const nextBranchParent = uniqueSources.length === 0
    ? undefined
    : input.branchParentNodeId !== undefined
      ? (uniqueSources.includes(input.branchParentNodeId) ? input.branchParentNodeId : undefined)
      : (draft.branchParentNodeId && uniqueSources.includes(draft.branchParentNodeId) ? draft.branchParentNodeId : undefined);
  const wasRoot = draft.intent === 'root' && draft.sourceNodeIds.length === 0;
  const primaryNode = nextBranchParent ? nodes.find(item => item.id === nextBranchParent) : undefined;
  const primaryIsCarryableThought = Boolean(
    primaryNode
    && !primaryNode.data.archived
    && !isContentKind(primaryNode.data.kind)
    && !primaryNode.data.researchExcerpt,
  );
  const nextContextPassMode: ContextPassMode | undefined = uniqueSources.length === 0
    ? undefined
    : input.contextPassMode !== undefined
      ? input.contextPassMode
      : wasRoot
        ? 'output-citation'
        : nextBranchParent
          ? (primaryIsCarryableThought ? (draft.contextPassMode ?? 'session-carry') : 'output-citation')
          : 'output-citation';
  const passModes = computeDraftEdgePassModes(
    {
      intent: nextIntent,
      sourceNodeIds: uniqueSources,
      branchParentNodeId: nextBranchParent,
      contextPassMode: nextContextPassMode,
    },
    nodes,
  );
  const nextEdges = reconcileDraftContextEdges(edges, draft.requestId, uniqueSources, now, passModes);
  const baseDraft = { ...draft };
  if (!nextBranchParent) delete baseDraft.branchParentNodeId;
  if (!nextContextPassMode) delete baseDraft.contextPassMode;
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
  if (draft.branchDraftText !== undefined) updated.branchDraftText = draft.branchDraftText;
  return { draft: updated, edges: nextEdges };
}
registerDraftWireSync(syncDraftSourcesInGraph);

/** Pure local draft preparation. No host calls, session allocation or evidence. */
export function prepareCanvasDraft(input: PrepareCanvasDraftInput): CanvasQuestionDraft {
  if (input.researchGoal) validateResearchGoal(input.researchGoal);
  const question = input.researchGoal?.text ?? input.branchQuestionText ?? compositionQuestion(input.composition);
  const researchRevision = input.researchRevision ?? input.baseDraft?.researchRevision;
  const compilation = compileDraftContext({ ...input, researchRevision, question, datasetVersion: input.composition.datasetVersion });
  const parent = input.sourceNodeIds.length === 1 ? input.nodes.find(node => node.id === input.sourceNodeIds[0]) : undefined;
  const source = input.source ?? (parent ? canvasDraftSource(parent) : undefined);
  const previous = structuredClone(input.baseDraft ?? {}) as Partial<CanvasQuestionDraft>;
  const workspaceId = input.workspaceId === null ? undefined
    : input.workspaceId ?? input.baseDraft?.workspaceId ?? inheritedCanvasWorkspace(input.projectId, input.sourceNodeIds, input.nodes);
  const contextPassMode = input.sourceNodeIds.length === 0
    ? undefined
    : (input.contextPassMode ?? input.baseDraft?.contextPassMode);
  delete previous.researchGoal;
  delete previous.source;
  delete previous.contextPassMode;
  if (input.workspaceId === null) delete previous.workspaceId;
  return {
    ...previous,
    version: 1, requestId: input.requestId, projectId: input.projectId,
    composition: { ...input.baseDraft?.composition, ...structuredClone(input.composition) }, question, intent: input.intent,
    sourceNodeIds: [...new Set(input.sourceNodeIds)], sourceSnapshots: compilation.sources,
    ...(input.branchParentNodeId ? { branchParentNodeId: input.branchParentNodeId } : {}),
    ...(contextPassMode ? { contextPassMode } : {}),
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
    const incoming = graph.edges.filter(edge => edge.target === draft.requestId && isExecutionContextEdge(edge))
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
