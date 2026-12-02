import { persistActiveCanvas, placeCanvasNodes, useWorkbench } from '../store.ts';
import { computeDraftEdgePassModes, draftWireRejectionReason, prepareCanvasDraft, reconcileDraftContextEdges, type CanvasQuestionDraft } from './canvas-drafts.ts';
import { saveCanvasQuestionDraft } from './canvas-draft-store.ts';
import { dispatchCanvasRequest } from './canvas-execution.ts';
import { requestBranchSend } from './canvas-branch-send.ts';
import { clearSessionCarryBlock } from './dsh-canvas-session.ts';
import { formatOrdinaryDeleteToastText } from './canvas-delete-protection.ts';
import { connectionProblem } from './graph.ts';
import { isContentKind, resolveEdgeContextPassMode, type ContextPassMode, type WorkbenchNode, type WorkbenchEdge } from './model.ts';
import type { ResearchRevision } from './research-revision.ts';
import { DEFAULT_RESEARCH_LIMITS } from './research-task.ts';

export function isInlineThoughtDraft(draft: CanvasQuestionDraft | undefined): boolean {
  return !!draft && !draft.researchGoal && !draft.researchRevision && !Object.hasOwn(draft.composition, 'hypothesisScope');
}

export function isBranchReferenceEdge(edge: WorkbenchEdge, nodes: WorkbenchNode[]): boolean {
  const target = nodes.find(node => node.id === edge.target);
  const draft = target?.data.questionDraft;
  if (!draft || target?.data.canvasExecution || target?.data.researchDelivery) return false;
  const parentId = draft.branchParentNodeId ?? draft.sourceNodeIds[0];
  const parentNode = parentId ? nodes.find(node => node.id === parentId) : undefined;
  const branchFromTurn = (edge.target.startsWith('branch-') || edge.target.startsWith('replay-'))
    && Boolean(parentNode && !isContentKind(parentNode.data.kind));
  if (edge.target.startsWith('thought-') || edge.target.startsWith('fanin-') || (!branchFromTurn && isInlineThoughtDraft(draft) && !target?.data.researchCanvasFollowUp)) {
    return draft.sourceNodeIds.includes(edge.source);
  }
  return (!!draft.branchParentNodeId || !!target?.data.researchCanvasFollowUp)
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
  nodes: WorkbenchNode[],
  edges: WorkbenchEdge[],
): boolean {
  if (sourceId === targetId) return true;
  const seen = new Set<string>([targetId]);
  const queue = [targetId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const edge of edges) {
      if (edge.target !== cur || seen.has(edge.source)) continue;
      if (resolveEdgeContextPassMode(edge, nodes, edges) !== 'session-carry') continue;
      if (edge.source === sourceId) return true;
      seen.add(edge.source);
      queue.push(edge.source);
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
  const existing = state.nodes.find(node =>
    !node.data.archived && !node.data.canvasExecution && !node.data.researchDelivery
    && node.data.questionDraft?.branchParentNodeId === targetCardId,
  );
  const existingIsOutputCitation = existing?.data.questionDraft?.contextPassMode === 'output-citation';
  if (!existingIsOutputCitation && hasAncestorContext(sourceId, targetCardId, state.nodes, state.edges)) {
    return { status: 'duplicate' };
  }
  const draftId = existing ? existing.id : openBranchDraft(targetCardId);
  addBranchReference(draftId, sourceId);
  return { status: 'attached', draftId };
}

/** Start an inline root thought card directly on the canvas. */
export function openThoughtDraft(options: { position?: { x: number; y: number }; initialText?: string } = {}): string {
  const state = useWorkbench.getState();
  if (!state.ready || state.source !== 'project' || !state.projectId || state.readOnly || state.presentation || state.switchingProject) {
    throw new Error('请先打开或新建一个可编辑的画布');
  }
  const initialText = options.initialText ?? '';
  const id = `thought-${crypto.randomUUID()}`;
  const draft = prepareCanvasDraft({
    projectId: state.projectId,
    requestId: id,
    nodes: state.nodes,
    edges: state.edges,
    intent: 'root',
    sourceNodeIds: [],
    now: new Date().toISOString(),
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
    branchQuestionText: initialText.trim() ? initialText : '请继续说明',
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
  saveBranchQuestionText(id, initialText);
  return id;
}

/** Ensure an editable project canvas exists (skipping workspace init prompt for starter templates) and open a Thought Node draft. */
export async function launchInlineThoughtOnCanvas(options: {
  position?: { x: number; y: number };
  initialText?: string;
  onCreatedDraft?: (draftId: string) => void;
  onFallback?: (position?: { x: number; y: number }) => void;
} = {}): Promise<string | null> {
  const { position, initialText, onCreatedDraft, onFallback } = options;
  const hasInitialText = typeof initialText === 'string' && initialText.length > 0;
  const state = useWorkbench.getState();
  if (state.source !== 'project' || !state.projectId) {
    const createdId = await state.createCanvas(
      undefined,
      hasInitialText ? { skipWorkspaceInitPrompt: true } : undefined,
    );
    if (!createdId) return null;
  }
  try {
    const draftId = openThoughtDraft({
      ...(position ? { position } : {}),
      ...(initialText !== undefined ? { initialText } : {}),
    });
    onCreatedDraft?.(draftId);
    return draftId;
  } catch {
    onFallback?.(position);
    return null;
  }
}

/** Start an independent, unsent real follow-up at the selected answer or material card. */
export function openBranchDraft(
  sourceId: string,
  options: {
    position?: { x: number; y: number };
    initialGoal?: string;
    researchMode?: 'thought' | 'evidence';
    limits?: { maxCalls: number; deadlineMs: number };
    contextPassMode?: ContextPassMode;
  } = {},
): string {
  const state = useWorkbench.getState();
  const source = state.nodes.find(node => node.id === sourceId && !node.data.archived);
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
  if (!state.ready || state.source !== 'project' || !state.projectId || state.readOnly || state.presentation
    || state.switchingProject || !source || source.data.kind === 'frame' || source.data.canvasResearchView !== undefined || !hasUsableContent) {
    throw new Error('请先选择可用的回答或引用资料');
  }
  const owner = source.data.canvasAnswer ? state.nodes.find(node => node.id === source.data.canvasAnswer?.requestNodeId) : source;
  const prior = owner?.data.questionDraft;
  const frozenVersion = typeof prior?.composition?.datasetVersion === 'string' && prior.composition.datasetVersion.trim() && prior.composition.datasetVersion !== 'not_recorded'
    ? prior.composition.datasetVersion.trim() : null;
  const useEvidenceGoal = options.researchMode === 'evidence'
    ? true
    : options.researchMode === 'thought'
      ? false
      : Boolean(prior?.researchGoal && frozenVersion);
  const limits = options.limits ?? state.executionBudget ?? DEFAULT_RESEARCH_LIMITS;
  const initialGoal = options.initialGoal ?? '';
  const sourceIsCarryableThought = !isContentKind(source.data.kind) && !source.data.researchExcerpt;
  const defaultContextPassMode: ContextPassMode = !sourceIsCarryableThought
    ? 'output-citation'
    : (options.contextPassMode ?? 'session-carry');
  const id = `branch-${crypto.randomUUID()}`;
  const draft = prepareCanvasDraft({
    projectId: state.projectId,
    requestId: id,
    nodes: state.nodes,
    edges: state.edges,
    intent: 'branch',
    sourceNodeIds: [sourceId],
    branchParentNodeId: sourceId,
    contextPassMode: defaultContextPassMode,
    now: new Date().toISOString(),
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
  saveCanvasQuestionDraft(draft, { position: options.position, focusDraftInput: true });
  if (!options.position) {
    useWorkbench.setState(current => ({ nodes: placeCanvasNodes(current.nodes, current.edges, [id]) }));
  }
  saveBranchQuestionText(id, initialGoal);
  return id;
}

/** Land an inline revision follow-up card directly on canvas from CanvasExecutionPanel 「准备新修订」. */
export function openPanelRevisionDraft(
  sourceId: string,
  options: {
    researchRevision?: ResearchRevision;
    initialGoal?: string;
    limits?: { maxCalls: number; deadlineMs: number };
  } = {},
): string {
  const state = useWorkbench.getState();
  if (!state.ready || state.source !== 'project' || !state.projectId || state.readOnly || state.presentation || state.switchingProject) {
    throw new Error('请先打开或新建一个可编辑的画布');
  }
  const source = state.nodes.find(node => node.id === sourceId && !node.data.archived);
  if (!source) throw new Error('来源节点已不存在');
  const prior = source.data.questionDraft;
  const initialGoal = options.initialGoal ?? prior?.researchGoal?.text ?? source.data.question ?? '';
  const limits = options.limits
    ?? (prior?.researchGoal ? { maxCalls: prior.researchGoal.maxCalls, deadlineMs: prior.researchGoal.deadlineMs } : (state.executionBudget ?? DEFAULT_RESEARCH_LIMITS));
  const id = `branch-${crypto.randomUUID()}`;
  const draft = prepareCanvasDraft({
    projectId: state.projectId,
    requestId: id,
    nodes: state.nodes,
    edges: state.edges,
    intent: 'branch',
    sourceNodeIds: [sourceId],
    branchParentNodeId: sourceId,
    now: new Date().toISOString(),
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
    researchRevision: options.researchRevision,
  });
  saveCanvasQuestionDraft(draft, { focusDraftInput: true });
  useWorkbench.setState(current => ({ nodes: placeCanvasNodes(current.nodes, current.edges, [id]) }));
  saveBranchQuestionText(id, initialGoal);
  return id;
}

/** Start an inline fan-in draft card directly on canvas from >= 2 selected nodes with upstream edges pre-wired. */
export function openFanInDraft(
  sourceIds: string[],
  options: { position?: { x: number; y: number }; initialGoal?: string } = {},
): string {
  const state = useWorkbench.getState();
  if (!state.ready || state.source !== 'project' || !state.projectId || state.readOnly || state.presentation || state.switchingProject) {
    throw new Error('请先打开或新建一个可编辑的画布');
  }
  const byId = new Map(state.nodes.map(node => [node.id, node]));
  const eligible: string[] = [];
  const seen = new Set<string>();
  for (const rawId of sourceIds) {
    if (seen.has(rawId)) continue;
    const node = byId.get(rawId);
    if (!node || node.data.archived || node.data.kind === 'frame'
      || node.data.sessionCopyRemoved === true || node.data.canvasResearchView !== undefined) {
      continue;
    }
    seen.add(rawId);
    eligible.push(rawId);
  }
  if (eligible.length < 2) {
    throw new Error('请先选择至少两个可合并的节点');
  }
  const id = `fanin-${crypto.randomUUID()}`;
  const initialGoal = options.initialGoal ?? '';
  const draft = prepareCanvasDraft({
    projectId: state.projectId,
    requestId: id,
    nodes: state.nodes,
    edges: state.edges,
    intent: 'fan-in',
    sourceNodeIds: eligible,
    contextPassMode: 'output-citation',
    now: new Date().toISOString(),
    composition: { mode: 'entity', condition: 'ln', direction: 'both', datasetVersion: null },
    branchQuestionText: initialGoal.trim() || '请综合以上来源进行分析',
  });
  saveCanvasQuestionDraft(draft, { position: options.position, focusDraftInput: true });
  if (!options.position) {
    useWorkbench.setState(current => ({ nodes: placeCanvasNodes(current.nodes, current.edges, [id]) }));
  }
  saveBranchQuestionText(id, initialGoal);
  return id;
}

/** Save inline question text and dispatch immediately (root thought or wired branch). */
export async function sendInlineThought(nodeId: string, text: string): Promise<'waiting' | 'sent'> {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('请先填写问题内容');
  saveBranchQuestionText(nodeId, text);
  const state = useWorkbench.getState();
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!draft) throw new Error('草稿已不存在');
  if (draft.sourceNodeIds.length > 0 || draft.branchParentNodeId) {
    return requestBranchSend(nodeId);
  }
  if (!isInlineThoughtDraft(draft)) throw new Error('请在执行详情中核对并授权这项研究任务');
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
  const allowEmptyThought = nodeId.startsWith('thought-')
    || nodeId.startsWith('fanin-')
    || (!branchFromTurn && isInlineThoughtDraft(draft) && !node.data.researchCanvasFollowUp);
  const allowEmptySources = allowEmptyThought || (!branchFromTurn && !draft.branchParentNodeId && !node.data.researchCanvasFollowUp);
  if (allowEmptySources && sourceIds.length === 0) {
    const emptyDraft = draft.branchDraftText !== undefined && !draft.branchDraftText.trim();
    const baseWithoutParent = { ...draft };
    delete baseWithoutParent.branchParentNodeId;
    delete baseWithoutParent.contextPassMode;
    const updated = prepareCanvasDraft({
      ...baseWithoutParent,
      nodes: state.nodes,
      edges: state.edges,
      baseDraft: baseWithoutParent,
      sourceNodeIds: [],
      branchParentNodeId: undefined,
      contextPassMode: undefined,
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
  const isPeerFanIn = nodeId.startsWith('fanin-') && !draft.branchParentNodeId;
  const parent = isPeerFanIn
    ? undefined
    : allowEmptySources
      ? sourceIds[0]
      : (existingParent ?? (rootDraft ? sourceIds[0] : undefined));
  if (!allowEmptySources && (!parent || sourceIds[0] !== parent)) throw new Error('不能移除追问的主来源');
  const nextIntent = sourceIds.length > 1
    ? 'fan-in'
    : (draft.intent === 'continue' ? 'continue' : 'branch');
  const parentNode = parent ? state.nodes.find(item => item.id === parent) : undefined;
  const parentCarryableThought = Boolean(
    parentNode && !parentNode.data.archived && !isContentKind(parentNode.data.kind) && !parentNode.data.researchExcerpt,
  );
  // Independent root thought drafts wired cross-branch and peer fan-in drafts default to output-citation;
  // existing single-parent follow-ups preserve their explicit mode (defaulting to session-carry).
  const nextContextPassMode: ContextPassMode = isPeerFanIn || !parentCarryableThought
    ? 'output-citation'
    : rootDraft
      ? 'output-citation'
      : (draft.contextPassMode ?? 'session-carry');
  const emptyDraft = draft.branchDraftText !== undefined && !draft.branchDraftText.trim();
  const baseDraft = { ...draft };
  if (!parent) delete baseDraft.branchParentNodeId;
  const updated = prepareCanvasDraft({ ...baseDraft, nodes: state.nodes, edges: state.edges, baseDraft,
    sourceNodeIds: sourceIds, branchParentNodeId: parent, contextPassMode: nextContextPassMode, intent: nextIntent, now: new Date().toISOString() });
  if (emptyDraft) {
    saveCanvasQuestionDraft({ ...updated, branchDraftText: undefined }, { focusDraftInput: true });
    saveBranchQuestionText(nodeId, '');
  } else {
    saveCanvasQuestionDraft(updated);
  }
}

/** Toggle an unsent draft between Session Carry (`session-carry`) and Output Citation (`output-citation`), syncing its incoming edges losslessly. */
export function setDraftContextPassMode(nodeId: string, mode: ContextPassMode): void {
  const state = useWorkbench.getState();
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!draft || !node || node.data.canvasExecution || node.data.researchDelivery
    || state.source !== 'project' || state.projectId !== draft.projectId || state.readOnly || state.presentation || state.switchingProject) {
    throw new Error('只能修改当前画布中尚未发送的草稿');
  }
  const wireRejection = draftWireRejectionReason(draft);
  if (wireRejection) throw new Error(wireRejection);
  const isPeerFanIn = draft.intent === 'fan-in' && !draft.branchParentNodeId;
  const primaryParentId = isPeerFanIn
    ? undefined
    : (draft.branchParentNodeId ?? (draft.sourceNodeIds.length === 1 ? draft.sourceNodeIds[0] : undefined));
  const primaryParent = primaryParentId ? state.nodes.find(item => item.id === primaryParentId) : undefined;
  const parentCarryableThought = Boolean(
    primaryParent
    && !primaryParent.data.archived
    && !isContentKind(primaryParent.data.kind)
    && !primaryParent.data.researchExcerpt,
  );
  if (mode === 'session-carry' && !parentCarryableThought) {
    throw new Error('当前草稿没有单一可延续会话的父思维节点，无法切至「会话延续」');
  }
  if (draft.contextPassMode === mode) {
    const expectedModes = computeDraftEdgePassModes(draft, state.nodes);
    const alreadySynced = draft.sourceNodeIds.every(sourceId => {
      const edge = state.edges.find(e => e.source === sourceId && e.target === nodeId && !e.data.isWatch && !e.data.isEvidenceLineage && !e.data.isRelationOverlay);
      return edge?.data.contextPassMode === expectedModes.get(sourceId);
    });
    if (alreadySynced) return;
  }
  const now = new Date().toISOString();
  const passModes = computeDraftEdgePassModes({ ...draft, contextPassMode: mode }, state.nodes);
  const nextEdges = reconcileDraftContextEdges(state.edges, draft.requestId, draft.sourceNodeIds, now, passModes);
  const updated = prepareCanvasDraft({
    ...draft,
    baseDraft: draft,
    nodes: state.nodes,
    edges: nextEdges,
    contextPassMode: mode,
    now,
  });
  if (draft.branchDraftText !== undefined) {
    updated.branchDraftText = draft.branchDraftText;
  }
  state.record();
  clearSessionCarryBlock(nodeId);
  useWorkbench.setState({
    nodes: state.nodes.map(item => item.id !== nodeId ? item : {
      ...item,
      data: {
        ...item.data,
        question: updated.question,
        questionDraft: updated,
        modifiedAt: updated.updatedAt,
      },
    }),
    edges: nextEdges,
    dirty: true,
    revision: state.revision + 1,
  });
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
  const material = !!source && isContentKind(source.data.kind)
    && Boolean(
      source.data.question.trim()
      || source.data.linkUrl?.trim()
      || source.data.researchFile
      || source.data.researchExcerpt
      || source.data.attachmentNames.length,
    );
  const isRunningDshSource = source?.data.dshTurnState === 'running' || source?.data.dshTurnState === 'waiting';
  const usable = !!source && !source.data.archived && (
    Boolean(source.data.response)
    || Boolean(source.data.canvasAnswer)
    || Boolean(source.data.record)
    || material
    || isRunningDshSource
  );
  if (!usable) {
    throw new Error('请选择可读引用资料或已有回答的来源');
  }
  const issue = connectionProblem({ source: sourceId, target: nodeId }, state.nodes, state.edges);
  if (issue) throw new Error(issue);
  replaceReferences(nodeId, [...draft.sourceNodeIds, sourceId]);
}

export function removeBranchReference(nodeId: string, sourceId: string): void {
  const draft = useWorkbench.getState().nodes.find(node => node.id === nodeId)?.data.questionDraft;
  if (!draft || !draft.sourceNodeIds.includes(sourceId)) throw new Error('待发送的引用已不存在');
  replaceReferences(nodeId, draft.sourceNodeIds.filter(id => id !== sourceId));
  useWorkbench.getState().notify('info', formatOrdinaryDeleteToastText({ nodeCount: 0, edgeCount: 1 }), {
    undoable: true,
  });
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
