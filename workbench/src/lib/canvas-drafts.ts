import { composeQuestion, type ResearchMode, type ResearchEntity, type ResearchCondition, type ResearchDirection } from './research.ts';
import { compileExecutionContext, canvasDraftSource, isExecutionContextEdge, type CanvasDraftSource, type ExecutionIntent, type ExecutionContextSource } from './execution-context.ts';
export type { CanvasDraftSource } from './execution-context.ts';
import type { WorkbenchNode, WorkbenchEdge } from './model.ts';
import { hypothesisScopeReconciliation } from './hypothesis-goal-scope.ts';
import { researchIdentityIssues } from './research-identity.ts';
import { validateResearchGoal, type ResearchGoal } from './research-task.ts';
import { researchRevisionShape, verificationContext, type ResearchRevision } from './research-revision.ts';
import { buildOpportunityPrompt } from '../../../packages/workbench-protocols/src/research-opportunity-schema.mjs';
import { buildConsultationPrompt } from '../../../packages/workbench-protocols/src/research-consultation-schema.mjs';
import { inheritedCanvasWorkspace } from './canvas-workspace-selection.ts';

export interface ResearchComposition {
  mode: ResearchMode;
  src?: ResearchEntity;
  dst?: ResearchEntity;
  condition: ResearchCondition;
  direction: ResearchDirection;
  datasetVersion: string | null;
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
  /** Card editor's raw text, including an intentionally empty unsent draft. */
  branchDraftText?: string;
  branchQuestionText?: string;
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
  const protocol = draft.researchGoal?.protocol;
  if (protocol === 'research-consultation.v1' || protocol === 'research-opportunity.v1') return null;
  const stored = draft.composition.datasetVersion;
  const version = typeof stored === 'string' ? stored.trim() : '';
  if (draft.exampleVersionRequired && (!version || draft.exampleConfirmedDatasetVersion !== version)) {
    return '请重新读取并确认实际数据版本后发送。';
  }
  return version && version !== 'not_recorded' ? null : '执行前需要确定数据版本。请编辑草稿，重新读取并选用冻结版本。';
}
export interface PrepareCanvasDraftInput extends CanvasDraftGraph {
  requestId: string;
  composition: ResearchComposition;
  intent: ExecutionIntent;
  sourceNodeIds: string[];
  branchParentNodeId?: string;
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
  if (input.researchGoal?.protocol === 'research-consultation.v1') {
    const compilation = compileExecutionContext({ ...input, contextOnly: true, includeQuestion: false });
    return { ...compilation, text: buildConsultationPrompt({ goal: input.researchGoal.text, contextText: compilation.text }) };
  }
  if (input.researchGoal?.protocol === 'research-opportunity.v1') {
    return { text: buildOpportunityPrompt({ goal: input.researchGoal.text, sourceUrl: input.researchGoal.sourceUrl ?? '' }),
      sources: [] as ExecutionContextSource[],
      issues: input.intent !== 'root' || input.sourceNodeIds.length || input.researchRevision
        ? ['新成果／方法研究只使用明确输入的目标与 URL；请保存为独立请求。'] : [] };
  }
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
  const opportunity = input.researchGoal?.protocol === 'research-opportunity.v1';
  const consultation = input.researchGoal?.protocol === 'research-consultation.v1';
  const researchRevision = opportunity || consultation ? undefined : input.researchRevision ?? input.baseDraft?.researchRevision;
  const compilation = compileDraftContext({ ...input, researchRevision, question, datasetVersion: input.composition.datasetVersion });
  const parent = input.sourceNodeIds.length === 1 ? input.nodes.find(node => node.id === input.sourceNodeIds[0]) : undefined;
  const source = opportunity ? undefined : input.source ?? (parent ? canvasDraftSource(parent) : undefined);
  const previous = structuredClone(input.baseDraft ?? {}) as Partial<CanvasQuestionDraft>;
  const workspaceId = input.workspaceId === null ? undefined
    : input.workspaceId ?? input.baseDraft?.workspaceId ?? inheritedCanvasWorkspace(input.projectId, input.sourceNodeIds, input.nodes);
  delete previous.researchGoal;
  delete previous.source;
  if (input.workspaceId === null) delete previous.workspaceId;
  if (opportunity || consultation) delete previous.researchRevision;
  return {
    ...previous,
    version: 1, requestId: input.requestId, projectId: input.projectId,
    composition: { ...input.baseDraft?.composition, ...structuredClone(input.composition) }, question, intent: input.intent,
    sourceNodeIds: [...new Set(input.sourceNodeIds)], sourceSnapshots: compilation.sources,
    ...(input.branchParentNodeId ? { branchParentNodeId: input.branchParentNodeId } : {}),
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
  const reconciliation = (draft.researchGoal ? [] : researchIdentityIssues(draft.composition)).filter(issue => !compilation.issues.includes(issue));
  reconciliation.push(...hypothesisScopeReconciliation(draft));
  if (draft.researchGoal) {
    try { validateResearchGoal(draft.researchGoal); } catch (error) { reconciliation.push(String(error)); }
  }
  if (graph.requestId !== undefined && graph.requestId !== draft.requestId) reconciliation.push('副本的请求身份不匹配；请新建问题或分支。');
  if (draft.projectId !== graph.projectId) reconciliation.push('请求属于另一画布；不能在当前画布执行。');
  if (graph.nodes.some(node => node.id === draft.requestId)) {
    const incoming = graph.edges.filter(edge => edge.target === draft.requestId && isExecutionContextEdge(edge))
      .sort((a, b) => (a.data.contextOrder ?? Number.MAX_SAFE_INTEGER) - (b.data.contextOrder ?? Number.MAX_SAFE_INTEGER));
    if (incoming.some(edge => edge.data.isCrossLink)
      || JSON.stringify(incoming.map(edge => edge.source)) !== JSON.stringify(draft.sourceNodeIds)) {
      reconciliation.push('请求的上下文连线已变化；请重新选择来源、核对预览并保存草稿。');
    }
  }
  reconciliation.push(...compilation.issues);
  if (JSON.stringify(compilation.sources) !== JSON.stringify(draft.sourceSnapshots)) {
    reconciliation.push('所选上下文发生变化；请检查完整预览并明确确认更新。');
  }
  if (draft.branchDraftText !== undefined && !draft.branchDraftText.trim()) reconciliation.push('请先填写追问。');
  if (draft.question !== (draft.researchGoal?.text ?? draft.branchQuestionText ?? compositionQuestion(draft.composition)) || draft.contextText !== compilation.text) {
    reconciliation.push('保存的问题或上下文预览已变化；请重新核对。');
  }
  return { compilation, reconciliation };
}
