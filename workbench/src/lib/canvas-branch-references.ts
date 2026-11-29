import { persistActiveCanvas, placeCanvasNodes, useWorkbench } from '../store.ts';
import { draftWireRejectionReason, prepareCanvasDraft, type CanvasQuestionDraft } from './canvas-drafts.ts';
import { saveCanvasQuestionDraft } from './canvas-draft-store.ts';
import { dispatchCanvasRequest } from './canvas-execution.ts';
import { requestBranchSend } from './canvas-branch-send.ts';
import { connectionProblem } from './graph.ts';
import { isContentKind, type WorkbenchNode, type WorkbenchEdge } from './model.ts';
import { DEFAULT_RESEARCH_LIMITS } from './research-task.ts';

export function isInlineConsultationDraft(draft: CanvasQuestionDraft | undefined): boolean {
  return !!draft && draft.researchGoal?.protocol === 'research-consultation.v1'
    && !draft.researchRevision && !Object.hasOwn(draft.composition, 'hypothesisScope');
}

export function isBranchReferenceEdge(edge: WorkbenchEdge, nodes: WorkbenchNode[]): boolean {
  const target = nodes.find(node => node.id === edge.target);
  const draft = target?.data.questionDraft;
  if (!draft || target?.data.canvasExecution || target?.data.researchDelivery) return false;
  const parentId = draft.branchParentNodeId ?? draft.sourceNodeIds[0];
  const parentNode = parentId ? nodes.find(node => node.id === parentId) : undefined;
  const branchFromTurn = edge.target.startsWith('branch-') && Boolean(parentNode && !isContentKind(parentNode.data.kind));
  if (edge.target.startsWith('consult-') || (!branchFromTurn && isInlineConsultationDraft(draft) && !target?.data.researchCanvasFollowUp)) {
    return draft.sourceNodeIds.includes(edge.source);
  }
  return (!!draft.branchParentNodeId || !!target?.data.researchCanvasFollowUp)
    && draft.sourceNodeIds.slice(1).includes(edge.source);
}

/** True when sourceId is already upstream of targetId via edges or excerpt origin. */
export function hasAncestorContext(
  sourceId: string,
  targetId: string,
  nodes: WorkbenchNode[],
  edges: WorkbenchEdge[],
): boolean {
  if (sourceId === targetId) return true;
  const seen = new Set<string>([targetId]);
  const queue = [targetId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const edge of edges) {
      if (edge.target === cur && !edge.data.isWatch && !seen.has(edge.source)) {
        if (edge.source === sourceId) return true;
        seen.add(edge.source);
        queue.push(edge.source);
      }
    }
    const node = nodes.find(item => item.id === cur);
    const excerptSrc = (node?.data.researchExcerpt as { sourceNodeId?: unknown } | undefined)?.sourceNodeId;
    if (typeof excerptSrc === 'string' && !seen.has(excerptSrc)) {
      if (excerptSrc === sourceId) return true;
      seen.add(excerptSrc);
      queue.push(excerptSrc);
    }
  }
  return false;
}

/** Drop a wire onto an answered card's compact follow-up bar: deduplicate ancestor context or attach to follow-up draft. */
export function wireReferenceToFollowUp(
  targetCardId: string,
  sourceId: string,
): { status: 'duplicate' | 'attached'; draftId?: string } {
  const state = useWorkbench.getState();
  if (hasAncestorContext(sourceId, targetCardId, state.nodes, state.edges)) {
    return { status: 'duplicate' };
  }
  const existing = state.nodes.find(node =>
    !node.data.archived && !node.data.canvasExecution && !node.data.researchDelivery
    && node.data.questionDraft?.branchParentNodeId === targetCardId,
  );
  const draftId = existing ? existing.id : openBranchDraft(targetCardId);
  addBranchReference(draftId, sourceId);
  return { status: 'attached', draftId };
}

/** Start an inline root consultation card directly on the canvas (prototype 新起点). */
export function openConsultationDraft(options: { position?: { x: number; y: number } } = {}): string {
  const state = useWorkbench.getState();
  if (!state.ready || state.source !== 'project' || !state.projectId || state.readOnly || state.presentation || state.switchingProject) {
    throw new Error('请先打开或新建一个可编辑的画布');
  }
  const id = `consult-${crypto.randomUUID()}`;
  const draft = prepareCanvasDraft({
    projectId: state.projectId,
    requestId: id,
    nodes: state.nodes,
    edges: state.edges,
    intent: 'root',
    sourceNodeIds: [],
    now: new Date().toISOString(),
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
    researchGoal: { protocol: 'research-consultation.v1', text: '请继续说明', ...DEFAULT_RESEARCH_LIMITS },
  });
  let position = options.position;
  if (!position) {
    const visible = state.nodes.filter(node => !node.data.archived && node.data.sessionCopyRemoved !== true);
    if (visible.length === 0) {
      position = { x: 120, y: 100 };
    } else {
      const maxRight = Math.max(...visible.map(node => node.position.x + (node.width ?? 420)));
      const minTop = Math.min(...visible.map(node => node.position.y));
      position = { x: Math.round(maxRight + 64), y: Math.round(minTop) };
    }
  }
  saveCanvasQuestionDraft(draft, { position, focusDraftInput: true });
  saveBranchQuestionText(id, '');
  return id;
}

/** Start an independent, unsent real follow-up at the selected answer or material card. */
export function openBranchDraft(sourceId: string, options: { position?: { x: number; y: number } } = {}): string {
  const state = useWorkbench.getState();
  const source = state.nodes.find(node => node.id === sourceId && !node.data.archived);
  const material = !!source && isContentKind(source.data.kind)
    && Boolean(source.data.question.trim() || source.data.researchFile || source.data.researchExcerpt || source.data.attachmentNames.length);
  const isRunningDshParent = source?.data.dshTurnState === 'running' || source?.data.dshTurnState === 'waiting';
  if (!state.ready || state.source !== 'project' || !state.projectId || state.readOnly || state.presentation
    || state.switchingProject || !source
    || (!source.data.response && !source.data.canvasExecution && !source.data.canvasAnswer && !material && !isRunningDshParent)) {
    throw new Error('请先选择可用的回答或材料');
  }
  const owner = source.data.canvasAnswer ? state.nodes.find(node => node.id === source.data.canvasAnswer?.requestNodeId) : source;
  const prior = owner?.data.questionDraft;
  const frozenVersion = typeof prior?.composition?.datasetVersion === 'string' && prior.composition.datasetVersion.trim() && prior.composition.datasetVersion !== 'not_recorded'
    ? prior.composition.datasetVersion.trim() : null;
  const useConsultation = prior?.researchGoal?.protocol === 'research-consultation.v1' || !frozenVersion;
  const id = `branch-${crypto.randomUUID()}`;
  const draft = prepareCanvasDraft({ projectId: state.projectId, requestId: id, nodes: state.nodes, edges: state.edges,
    intent: 'branch', sourceNodeIds: [sourceId], branchParentNodeId: sourceId, now: new Date().toISOString(),
    composition: prior?.composition ?? { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
    researchGoal: {
      ...(useConsultation ? { protocol: 'research-consultation.v1' as const } : {}),
      text: '请继续说明',
      ...DEFAULT_RESEARCH_LIMITS,
    } });
  saveCanvasQuestionDraft(draft, { position: options.position, focusDraftInput: true });
  if (!options.position) {
    useWorkbench.setState(current => ({ nodes: placeCanvasNodes(current.nodes, current.edges, [id]) }));
  }
  saveBranchQuestionText(id, '');
  return id;
}

/** Save inline question text and dispatch immediately (root consultation or wired branch). */
export async function sendInlineConsultation(nodeId: string, text: string): Promise<'waiting' | 'sent'> {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('请先填写咨询内容');
  saveBranchQuestionText(nodeId, text);
  const state = useWorkbench.getState();
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!draft) throw new Error('草稿已不存在');
  if (draft.sourceNodeIds.length > 0 || draft.branchParentNodeId) {
    return requestBranchSend(nodeId);
  }
  if (!isInlineConsultationDraft(draft)) throw new Error('请在执行详情中核对并授权这项研究任务');
  await persistActiveCanvas();
  await dispatchCanvasRequest(nodeId, draft.contextText, draft);
  return 'sent';
}

/** Edit explicit sources through the same owner that saves the draft and wires. */
function replaceReferences(nodeId: string, sourceIds: string[]): void {
  const state = useWorkbench.getState();
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!draft || !node || node.data.canvasExecution || node.data.researchDelivery
    || state.source !== 'project' || state.projectId !== draft.projectId || state.readOnly || state.presentation || state.switchingProject) {
    throw new Error('只能修改当前画布中尚未发送的草稿');
  }
  const wireRejection = draftWireRejectionReason(draft);
  if (wireRejection) throw new Error(wireRejection);
  const existingParent = draft.branchParentNodeId ?? draft.sourceNodeIds[0];
  const existingParentNode = existingParent ? state.nodes.find(item => item.id === existingParent) : undefined;
  const branchFromTurn = nodeId.startsWith('branch-') && Boolean(existingParentNode && !isContentKind(existingParentNode.data.kind));
  const allowEmptyConsultation = nodeId.startsWith('consult-')
    || (!branchFromTurn && isInlineConsultationDraft(draft) && !node.data.researchCanvasFollowUp);
  const allowEmptySources = allowEmptyConsultation || (!branchFromTurn && !draft.branchParentNodeId && !node.data.researchCanvasFollowUp);
  if (allowEmptySources && sourceIds.length === 0) {
    const emptyDraft = draft.branchDraftText !== undefined && !draft.branchDraftText.trim();
    const baseWithoutParent = { ...draft };
    delete baseWithoutParent.branchParentNodeId;
    const updated = prepareCanvasDraft({
      ...baseWithoutParent,
      nodes: state.nodes,
      edges: state.edges,
      baseDraft: baseWithoutParent,
      sourceNodeIds: [],
      branchParentNodeId: undefined,
      intent: 'root',
      now: new Date().toISOString(),
    });
    if (emptyDraft) {
      saveCanvasQuestionDraft({ ...updated, branchDraftText: undefined }, { focusDraftInput: true });
      saveBranchQuestionText(nodeId, '');
    } else {
      saveCanvasQuestionDraft(updated);
    }
    return;
  }
  const rootDraft = draft.intent === 'root' && draft.sourceNodeIds.length === 0;
  const parent = allowEmptySources
    ? sourceIds[0]
    : (existingParent ?? (rootDraft ? sourceIds[0] : undefined));
  if (!allowEmptySources && (!parent || sourceIds[0] !== parent)) throw new Error('不能移除追问的主来源');
  const nextIntent = sourceIds.length > 1
    ? 'fan-in'
    : (draft.intent === 'continue' ? 'continue' : 'branch');
  const emptyDraft = draft.branchDraftText !== undefined && !draft.branchDraftText.trim();
  const updated = prepareCanvasDraft({ ...draft, nodes: state.nodes, edges: state.edges, baseDraft: draft,
    sourceNodeIds: sourceIds, branchParentNodeId: parent, intent: nextIntent, now: new Date().toISOString() });
  if (emptyDraft) {
    saveCanvasQuestionDraft({ ...updated, branchDraftText: undefined }, { focusDraftInput: true });
    saveBranchQuestionText(nodeId, '');
  } else {
    saveCanvasQuestionDraft(updated);
  }
}

export function addBranchReference(nodeId: string, sourceId: string): void {
  const state = useWorkbench.getState();
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!draft || !node) throw new Error('草稿已不存在');
  if (node.data.canvasExecution || node.data.researchDelivery) throw new Error('只能修改当前画布中尚未发送的草稿');
  const wireRejection = draftWireRejectionReason(draft);
  if (wireRejection) throw new Error(wireRejection);
  let source = state.nodes.find(node => node.id === sourceId);
  if (source?.data.canvasExecution && !source.data.canvasAnswer && !isContentKind(source.data.kind)) {
    const answer = state.nodes.find(node => node.id === source!.data.answeredByNodeId && node.data.canvasAnswer?.requestNodeId === sourceId);
    if (!answer) throw new Error('回答尚未出现，请在回答出现后引用');
    source = answer;
    sourceId = answer.id;
  }
  if (draft.sourceNodeIds.includes(sourceId)) return;
  const material = source && isContentKind(source.data.kind) && (source.data.question.trim() || source.data.researchFile || source.data.researchExcerpt);
  if (!source || source.data.archived || (!source.data.response && !source.data.canvasAnswer && !source.data.record && !material)) {
    throw new Error('请选择可读材料或已有回答的来源');
  }
  const issue = connectionProblem({ source: sourceId, target: nodeId }, state.nodes, state.edges);
  if (issue) throw new Error(issue);
  replaceReferences(nodeId, [...draft.sourceNodeIds, sourceId]);
}

export function removeBranchReference(nodeId: string, sourceId: string): void {
  const draft = useWorkbench.getState().nodes.find(node => node.id === nodeId)?.data.questionDraft;
  if (!draft || !draft.sourceNodeIds.includes(sourceId)) throw new Error('待发送的引用已不存在');
  replaceReferences(nodeId, draft.sourceNodeIds.filter(id => id !== sourceId));
}

/** Follow only actual subsequent request → answer links; opening this list is read-only. */
export function laterBranchAnswers(sourceId: string, nodes: WorkbenchNode[], edges: WorkbenchEdge[]): string[] {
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

export function chooseLaterBranchAnswer(nodeId: string, sourceId: string, laterId: string, choice: 'replace' | 'both'): void {
  const state = useWorkbench.getState();
  const draft = state.nodes.find(node => node.id === nodeId)?.data.questionDraft;
  if (!draft || !draft.sourceNodeIds.slice(1).includes(sourceId)
    || !laterBranchAnswers(sourceId, state.nodes, state.edges).includes(laterId)) throw new Error('后续回答已不可用');
  const sources = choice === 'replace' ? draft.sourceNodeIds.map(id => id === sourceId ? laterId : id)
    : [...draft.sourceNodeIds, laterId];
  replaceReferences(nodeId, [...new Set(sources)]);
}

export function saveBranchQuestionText(nodeId: string, text: string): void {
  const state = useWorkbench.getState();
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!draft || !node || node.data.canvasExecution || node.data.researchDelivery || state.readOnly || state.presentation
    || state.switchingProject || state.source !== 'project' || state.projectId !== draft.projectId) throw new Error('这张草稿不可编辑');
  const existingIntent = draft.branchSendIntent;
  if (existingIntent && existingIntent.state !== 'waiting') throw new Error('请先修改并取消等待发送');
  if (text.length > 24000) throw new Error('追问不能超过 24000 字');
  const { branchSendIntent: _savedIntent, ...draftWithoutIntent } = draft;
  const updated = text.trim()
    ? prepareCanvasDraft({
      ...draftWithoutIntent,
      nodes: state.nodes,
      edges: state.edges,
      baseDraft: draftWithoutIntent,
      now: new Date().toISOString(),
      ...(draftWithoutIntent.researchGoal
        ? { researchGoal: { ...draftWithoutIntent.researchGoal, text } }
        : { branchQuestionText: text }),
    })
    : draftWithoutIntent;
  const nextDraftWithoutIntent: CanvasQuestionDraft = { ...updated, branchDraftText: text };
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
  useWorkbench.setState({ nodes: state.nodes.map(item => item.id !== nodeId ? item : { ...item, data: { ...item.data,
    question: nextDraft.question, questionDraft: nextDraft, modifiedAt: nextDraft.updatedAt,
    ...(follow && typeof follow === 'object' ? { researchCanvasFollowUp: { ...follow, draftText: text } } : {}),
  } }), dirty: true, revision: state.revision + 1 });
}

export function clearQueueRevertReason(nodeId: string): void {
  const state = useWorkbench.getState();
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!draft || !draft.queueRevertReason || state.readOnly || state.presentation || state.switchingProject) return;
  const { queueRevertReason: _removed, ...rest } = draft;
  useWorkbench.setState({
    nodes: state.nodes.map(item => item.id !== nodeId ? item : {
      ...item,
      data: { ...item.data, questionDraft: rest },
    }),
    dirty: true,
    revision: state.revision + 1,
  });
}

export function saveDraftSkill(nodeId: string, skillId: string | undefined): void {
  const state = useWorkbench.getState();
  const node = state.nodes.find(item => item.id === nodeId);
  if (!node || !node.data.questionDraft || node.data.canvasExecution || node.data.researchDelivery
    || state.readOnly || state.presentation || state.switchingProject) return;
  useWorkbench.setState({
    nodes: state.nodes.map(item => item.id !== nodeId ? item : {
      ...item,
      data: { ...item.data, draftSkill: skillId },
    }),
    dirty: true,
    revision: state.revision + 1,
  });
}

export function submitsBranchKey(event: { key: string; shiftKey: boolean; isComposing: boolean; keyCode: number }): boolean {
  return event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229;
}
