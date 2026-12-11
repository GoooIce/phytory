import { placeCanvasNodes, useWorkbench } from '../store.ts';
import { isCompletedThoughtNode, isContentKind, type ContextPassMode, type RejectedExplorationState } from './model.ts';
import type { ResearchRevision } from './structured-research/index.ts';
import {
  applyCanvasDraftCommand,
  draftWireRejectionReason,
  hasAncestorContext,
  isBranchReferenceEdge,
  isInlineThoughtDraft,
  laterBranchAnswers,
  submitsBranchKey,
  wireReferenceToFollowUpInGraph,
  type CanvasDraftCommand,
  type CanvasQuestionDraft,
  type DraftTransitionResult,
} from './canvas-drafts.ts';
import { formatOrdinaryDeleteToastText } from './canvas-delete-protection.ts';
import { clearSessionCarryBlock } from './canvas-turn/index.ts';
import { connectionProblem } from './graph.ts';
import { datasetVersion } from './host-bridge.ts';
import type { TurnLifecyclePorts } from './canvas-turn/index.ts';

export {
  hasAncestorContext,
  isBranchReferenceEdge,
  isCompletedThoughtNode,
  isInlineThoughtDraft,
  laterBranchAnswers,
  submitsBranchKey,
};

export function commitCanvasDraftCommand(
  command: CanvasDraftCommand,
  options: {
    recordHistory?: boolean;
    focusDraftInput?: boolean;
    selectDraft?: boolean;
    now?: string;
  } = {},
): DraftTransitionResult {
  const state = useWorkbench.getState();
  if (state.readOnly || state.presentation || state.switchingProject || state.source !== 'project' || !state.projectId) {
    throw new Error('请先打开或新建一个可保存的画布。');
  }
  const result = applyCanvasDraftCommand(
    { projectId: state.projectId, nodes: state.nodes, edges: state.edges },
    command,
    {
      now: options.now,
      defaultLimits: state.executionBudget,
      placeNodes: placeCanvasNodes,
    },
  );
  if (result.noOp) return result;
  if (options.recordHistory !== false) {
    state.record();
  }
  const selectId = (options.selectDraft ?? true) ? result.draftId : undefined;
  useWorkbench.setState({
    nodes: [...result.graph.nodes],
    edges: [...result.graph.edges],
    dirty: true,
    revision: state.revision + 1,
    ...(selectId ? { selectedId: selectId, selectedIds: [selectId], selectedEdgeId: null } : {}),
    ...(result.selectedEdgeId !== undefined && !selectId ? { selectedEdgeId: result.selectedEdgeId } : {}),
  });
  if (result.draftId && (options.focusDraftInput ?? result.focusDraftInput)) {
    useWorkbench.getState().focusNode(result.draftId, { draftInput: true });
  }
  return result;
}

/** Save through the existing store/persistence owner. This never allocates a
 * host session. The caller has already shown contextText and reconciled changes. */
export function saveCanvasQuestionDraft(
  draft: CanvasQuestionDraft,
  options: { position?: { x: number; y: number }; focusDraftInput?: boolean } = {},
): void {
  const state = useWorkbench.getState();
  if (state.readOnly || state.presentation || state.switchingProject || state.source !== 'project' || !state.projectId || state.projectId !== draft.projectId) {
    throw new Error('请先打开或新建一个可保存的画布。');
  }
  commitCanvasDraftCommand(
    { type: 'save-draft', draft, position: options.position },
    { focusDraftInput: options.focusDraftInput, selectDraft: true },
  );
}

/** Start an inline root thought card directly on the canvas. */
export function openThoughtDraft(options: { position?: { x: number; y: number }; initialText?: string } = {}): string {
  const state = useWorkbench.getState();
  if (!state.ready || state.source !== 'project' || !state.projectId || state.readOnly || state.presentation || state.switchingProject) {
    throw new Error('请先打开或新建一个可编辑的画布');
  }
  const res = commitCanvasDraftCommand(
    { type: 'create-thought', position: options.position, initialText: options.initialText },
    { focusDraftInput: true, selectDraft: true },
  );
  return res.draftId!;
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
  if (!state.ready || state.source !== 'project' || !state.projectId || state.readOnly || state.presentation || state.switchingProject) {
    throw new Error('请先选择可用的回答或引用资料');
  }
  const res = commitCanvasDraftCommand(
    {
      type: 'create-branch',
      sourceId,
      position: options.position,
      initialGoal: options.initialGoal,
      researchMode: options.researchMode,
      limits: options.limits,
      contextPassMode: options.contextPassMode,
    },
    { focusDraftInput: true, selectDraft: true },
  );
  return res.draftId!;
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
  const res = commitCanvasDraftCommand(
    {
      type: 'create-panel-revision',
      sourceId,
      researchRevision: options.researchRevision,
      initialGoal: options.initialGoal,
      limits: options.limits,
    },
    { focusDraftInput: true, selectDraft: true },
  );
  return res.draftId!;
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
  const res = commitCanvasDraftCommand(
    {
      type: 'create-fan-in',
      sourceIds,
      position: options.position,
      initialGoal: options.initialGoal,
    },
    { focusDraftInput: true, selectDraft: true },
  );
  return res.draftId!;
}

/** G3: Refresh upstream context snapshots & compiled prompt text in place on an
 * unsent draft while preserving the user's handwritten question verbatim. */
export function syncCanvasDraftContext(nodeId: string): CanvasQuestionDraft | null {
  const state = useWorkbench.getState();
  if (state.readOnly || state.presentation || state.switchingProject || state.source !== 'project' || !state.projectId) {
    return null;
  }
  const res = commitCanvasDraftCommand(
    { type: 'sync-context', nodeId },
    { recordHistory: false, selectDraft: false, focusDraftInput: false },
  );
  if (res.noOp || !res.draftId) return null;
  return res.graph.nodes.find(item => item.id === nodeId)?.data.questionDraft ?? null;
}

/** G5: Fetch the current dataset version and apply it in place on an unsent
 * research draft (also refreshing upstream context), never wiping draft config on failure. */
export async function fetchAndApplyDraftDatasetVersion(
  nodeId: string,
  fetchVersion: () => Promise<string | null> = datasetVersion,
  options?: { ports?: TurnLifecyclePorts },
): Promise<{ ok: true; datasetVersion: string; draft: CanvasQuestionDraft } | { ok: false; error: string }> {
  const graphPort = options?.ports?.graph;
  const initial = graphPort ? graphPort.getActiveContext() : useWorkbench.getState();
  if (initial.readOnly || initial.presentation || initial.switchingProject || initial.projectRecovery !== null || initial.source !== 'project' || !initial.projectId) {
    return { ok: false, error: '当前画布不可编辑，无法更新数据版本。' };
  }
  const initialProjectId = initial.projectId;
  const initialNode = initial.nodes.find(item => item.id === nodeId);
  const initialDraft = initialNode?.data.questionDraft;
  if (!initialNode || initialNode.data.archived || !initialDraft || initialDraft.projectId !== initialProjectId
    || initialNode.data.canvasExecution || initialNode.data.researchDelivery) {
    return { ok: false, error: '当前草稿已进入执行或不存在，无法读取数据版本。' };
  }
  if ('branchSendIntent' in initialDraft && initialDraft.branchSendIntent) {
    return { ok: false, error: '请先取消等待发送，再读取数据版本。' };
  }
  if (Object.hasOwn(initialDraft.composition, 'hypothesisScope')) {
    return { ok: false, error: '账本研究草稿固定沿用原冻结数据版本，不会自动替换。' };
  }
  if (initialDraft.researchRevision?.verification) {
    return { ok: false, error: '核验分支固定绑定原配对证据的数据版本，不会自动替换。' };
  }

  let fetched: string | null = null;
  try {
    fetched = await fetchVersion();
  } catch (caught) {
    const detail = caught instanceof Error ? caught.message : String(caught);
    return { ok: false, error: `读取当前数据版本失败（${detail}），原草稿配置已保留，请重试。` };
  }

  const liveVersion = typeof fetched === 'string' ? fetched.trim() : '';
  if (!liveVersion || liveVersion === 'not_recorded') {
    return { ok: false, error: '未能读取到当前数据版本，原草稿配置已保留，请重试。' };
  }

  const latest = graphPort ? graphPort.getActiveContext() : useWorkbench.getState();
  if (latest.readOnly || latest.presentation || latest.switchingProject || latest.projectRecovery !== null || latest.source !== 'project' || latest.projectId !== initialProjectId) {
    return { ok: false, error: '画布已切换，未修改原草稿。' };
  }
  const node = latest.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!node || node.data.archived || !draft || draft.projectId !== initialProjectId || node.data.canvasExecution || node.data.researchDelivery) {
    return { ok: false, error: '草稿状态已变化，请重新检查。' };
  }
  if ('branchSendIntent' in draft && draft.branchSendIntent) {
    return { ok: false, error: '请先取消等待发送，再读取数据版本。' };
  }

  const cmd = { type: 'apply-dataset-version' as const, nodeId, datasetVersion: liveVersion };
  const cmdOptions = { recordHistory: false, selectDraft: false, focusDraftInput: false };
  const res = graphPort
    ? graphPort.applyDraftCommand(cmd, cmdOptions)
    : commitCanvasDraftCommand(cmd, cmdOptions);
  const updated = res.graph.nodes.find(item => item.id === nodeId)?.data.questionDraft;
  if (!updated) {
    return { ok: false, error: '草稿状态已变化，请重新检查。' };
  }
  return { ok: true, datasetVersion: liveVersion, draft: updated };
}

function replaceDraftSourcesInStore(nodeId: string, sourceIds: string[]): void {
  const res = commitCanvasDraftCommand(
    {
      type: 'reconcile-sources',
      nodeId,
      sourceNodeIds: sourceIds,
      allowRemovePinnedParent: false,
    },
    { recordHistory: true, selectDraft: true },
  );
  if (res.focusDraftInput) {
    useWorkbench.getState().focusNode(nodeId, { draftInput: true });
  }
}

/** Drop a wire onto an answered card's compact follow-up bar: deduplicate ancestor context or attach to follow-up draft. */
export function wireReferenceToFollowUp(
  targetCardId: string,
  sourceId: string,
): { status: 'duplicate' | 'attached'; draftId?: string } {
  const state = useWorkbench.getState();
  if (state.readOnly || state.presentation || state.switchingProject || state.source !== 'project' || !state.projectId) {
    throw new Error('请先打开或新建一个可保存的画布。');
  }
  const existing = state.nodes.find(node =>
    !node.data.archived
    && !node.data.canvasExecution
    && !node.data.researchDelivery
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

/** Pure graph preview/wire helper re-exported for callers. */
export { wireReferenceToFollowUpInGraph };

/** Toggle an unsent draft between Session Carry (`session-carry`) and Output Citation (`output-citation`), syncing its incoming edges losslessly. */
export function setDraftContextPassMode(nodeId: string, mode: ContextPassMode): void {
  const state = useWorkbench.getState();
  if (state.readOnly || state.presentation || state.switchingProject || state.source !== 'project' || !state.projectId) {
    throw new Error('只能修改当前画布中尚未发送的草稿');
  }
  const res = commitCanvasDraftCommand(
    { type: 'set-pass-mode', nodeId, mode },
    { recordHistory: true, selectDraft: false, focusDraftInput: false },
  );
  if (!res.noOp) {
    clearSessionCarryBlock(nodeId);
  }
}

export function addBranchReference(nodeId: string, sourceId: string): void {
  const state = useWorkbench.getState();
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!draft || !node) throw new Error('草稿已不存在');
  if (node.data.archived || node.data.canvasExecution || node.data.researchDelivery
    || state.readOnly || state.presentation || state.switchingProject) {
    throw new Error('只能修改当前画布中尚未发送的草稿');
  }
  const wireRejection = draftWireRejectionReason(draft);
  if (wireRejection) throw new Error(wireRejection);
  let source = state.nodes.find(item => item.id === sourceId);
  if (source?.data.canvasExecution && !source.data.canvasAnswer && !isContentKind(source.data.kind)) {
    const answer = state.nodes.find(item => item.id === source!.data.answeredByNodeId && item.data.canvasAnswer?.requestNodeId === sourceId);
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
  replaceDraftSourcesInStore(nodeId, [...draft.sourceNodeIds, sourceId]);
}

export function removeBranchReference(nodeId: string, sourceId: string): void {
  const state = useWorkbench.getState();
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!draft || !draft.sourceNodeIds.includes(sourceId)) throw new Error('待发送的引用已不存在');
  if (!node || node.data.archived || node.data.canvasExecution || node.data.researchDelivery
    || state.readOnly || state.presentation || state.switchingProject) {
    throw new Error('只能修改当前画布中尚未发送的草稿');
  }
  replaceDraftSourcesInStore(nodeId, draft.sourceNodeIds.filter(id => id !== sourceId));
  useWorkbench.getState().notify('info', formatOrdinaryDeleteToastText({ nodeCount: 0, edgeCount: 1 }), {
    undoable: true,
  });
}

export function chooseLaterBranchAnswer(nodeId: string, sourceId: string, laterId: string, choice: 'replace' | 'both'): void {
  const state = useWorkbench.getState();
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!node || node.data.archived || state.readOnly || state.presentation || state.switchingProject) {
    throw new Error('只能修改当前画布中尚未发送的草稿');
  }
  if (!draft || !draft.sourceNodeIds.slice(1).includes(sourceId)
    || !laterBranchAnswers(sourceId, state.nodes, state.edges).includes(laterId)) throw new Error('后续回答已不可用');
  const sources = choice === 'replace' ? draft.sourceNodeIds.map(id => id === sourceId ? laterId : id)
    : [...draft.sourceNodeIds, laterId];
  replaceDraftSourcesInStore(nodeId, [...new Set(sources)]);
}

export function saveBranchQuestionText(nodeId: string, text: string): void {
  const state = useWorkbench.getState();
  if (state.readOnly || state.presentation || state.switchingProject || state.source !== 'project' || !state.projectId) {
    throw new Error('这张草稿不可编辑');
  }
  commitCanvasDraftCommand(
    { type: 'update-text', nodeId, text },
    { recordHistory: false, selectDraft: false, focusDraftInput: false },
  );
}

export function clearQueueRevertReason(nodeId: string): void {
  const state = useWorkbench.getState();
  if (state.readOnly || state.presentation || state.switchingProject || state.source !== 'project' || !state.projectId) return;
  commitCanvasDraftCommand(
    { type: 'clear-queue-revert-reason', nodeId },
    { recordHistory: false, selectDraft: false, focusDraftInput: false },
  );
}

export function saveDraftSkill(nodeId: string, skillId: string | undefined): void {
  const state = useWorkbench.getState();
  if (state.readOnly || state.presentation || state.switchingProject || state.source !== 'project' || !state.projectId) return;
  commitCanvasDraftCommand(
    { type: 'set-draft-skill', nodeId, skillId },
    { recordHistory: false, selectDraft: false, focusDraftInput: false },
  );
}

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

/**
 * Derive an independent, editable Comparative Replay sibling draft (`replayOf: sourceNodeId`)
 * without ever mutating the original baseline Thought Node or its downstream edges.
 */
export function openComparativeReplayDraft(
  sourceNodeId: string,
  options: ComparativeReplayOptions = {},
): string {
  const state = useWorkbench.getState();
  if (!state.projectId || state.source !== 'project' || state.readOnly || state.presentation || state.switchingProject) {
    throw new Error('请先打开或新建一个可编辑的画布');
  }
  const res = commitCanvasDraftCommand(
    {
      type: 'create-comparative-replay',
      sourceNodeId,
      position: options.position,
      questionOverride: options.questionOverride,
      openChannelOverride: options.openChannelOverride,
      contextPassMode: options.contextPassMode,
      useLatestPremises: options.useLatestPremises,
      sourceReplacements: options.sourceReplacements,
    },
    { recordHistory: true, selectDraft: true, focusDraftInput: true },
  );
  return res.draftId!;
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
