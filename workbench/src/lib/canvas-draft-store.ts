import {
  commitCanvasDraftCommand,
  defaultWorkbench,
  type CommitCanvasDraftCommandOptions,
  type WorkbenchStoreInstance,
} from '../store.ts';
import { formatOrdinaryDeleteToastText } from './canvas-delete-protection.ts';
import {
  findReusableUnsentBranchDraft,
  findReusableUnsentComposedDraft,
  hasAncestorContext,
  isBranchReferenceEdge,
  isInlineThoughtDraft,
  laterBranchAnswers,
  notifyDraftPassModeChanged,
  submitsBranchKey,
  wireReferenceToFollowUpInGraph,
  type CanvasCitedEntity,
  type CanvasQuestionDraft,
} from './canvas-drafts.ts';
import { canWriteGraph } from './canvas-graph-transaction.ts';
import { datasetVersion } from './host-bridge.ts';
import { isCompletedThoughtNode, type ContextPassMode } from './model.ts';
import type { ResearchRevision } from './structured-research/index.ts';

export {
  commitCanvasDraftCommand,
  hasAncestorContext,
  isBranchReferenceEdge,
  isCompletedThoughtNode,
  isInlineThoughtDraft,
  laterBranchAnswers,
  submitsBranchKey,
  wireReferenceToFollowUpInGraph,
  type CommitCanvasDraftCommandOptions,
};

/** Save through the existing store/persistence owner. This never allocates a
 * host session. The caller has already shown contextText and reconciled changes. */
export function saveCanvasQuestionDraft(
  draft: CanvasQuestionDraft,
  options: { position?: { x: number; y: number }; focusDraftInput?: boolean; store?: WorkbenchStoreInstance } = {},
): void {
  const wb = options.store ?? defaultWorkbench;
  const state = wb.store.getState();
  if (!canWriteGraph(state, 'graph-edit', { requireProject: true, expect: { projectId: draft.projectId } }).ok) {
    throw new Error('请先打开或新建一个可保存的画布。');
  }
  commitCanvasDraftCommand(
    { type: 'save-draft', draft, position: options.position },
    { focusDraftInput: options.focusDraftInput, selectDraft: true, store: wb },
  );
}

/** Start an inline root thought card directly on the canvas. */
export function openThoughtDraft(
  options: {
    position?: { x: number; y: number };
    initialText?: string;
    citedEntities?: readonly CanvasCitedEntity[];
    selectDraft?: boolean;
    store?: WorkbenchStoreInstance;
  } = {},
): string {
  const wb = options.store ?? defaultWorkbench;
  const state = wb.store.getState();
  if (!canWriteGraph(state, 'graph-edit', { requireReady: true, requireProject: true }).ok) {
    throw new Error('请先打开或新建一个可编辑的画布');
  }
  const res = commitCanvasDraftCommand(
    {
      type: 'create-thought',
      position: options.position,
      initialText: options.initialText,
      citedEntities: options.citedEntities,
    },
    { focusDraftInput: true, selectDraft: options.selectDraft ?? true, store: wb },
  );
  return res.draftId!;
}

/** Ensure an editable project canvas exists (skipping workspace init prompt for starter templates) and open a Thought Node draft. */
export async function launchInlineThoughtOnCanvas(options: {
  position?: { x: number; y: number };
  initialText?: string;
  onCreatedDraft?: (draftId: string) => void;
  onFallback?: (position?: { x: number; y: number }) => void;
  store?: WorkbenchStoreInstance;
} = {}): Promise<string | null> {
  const { position, initialText, onCreatedDraft, onFallback } = options;
  const wb = options.store ?? defaultWorkbench;
  const hasInitialText = typeof initialText === 'string' && initialText.length > 0;
  const state = wb.store.getState();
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
      store: wb,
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
    citedEntities?: readonly CanvasCitedEntity[];
    selectDraft?: boolean;
    store?: WorkbenchStoreInstance;
  } = {},
): string {
  const wb = options.store ?? defaultWorkbench;
  const state = wb.store.getState();
  if (!canWriteGraph(state, 'graph-edit', { requireReady: true, requireProject: true }).ok) {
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
      citedEntities: options.citedEntities,
    },
    { focusDraftInput: true, selectDraft: options.selectDraft ?? true, store: wb },
  );
  return res.draftId!;
}

/** Append a structured Citation Item to an existing unsent Canvas draft, deduping by `key + value`. */
export function addDraftCitedEntity(
  nodeId: string,
  entity: CanvasCitedEntity,
  options: {
    selectDraft?: boolean;
    focusDraftInput?: boolean;
    store?: WorkbenchStoreInstance;
  } = {},
): { draftId: string; deduplicated: boolean } {
  const wb = options.store ?? defaultWorkbench;
  const state = wb.store.getState();
  if (!canWriteGraph(state, 'graph-edit', { requireProject: true }).ok) {
    throw new Error('只能修改当前画布中尚未发送的草稿');
  }
  const selectDraft = options.selectDraft ?? false;
  const focusDraftInput = options.focusDraftInput ?? true;
  const res = commitCanvasDraftCommand(
    { type: 'add-cited-entity', nodeId, entity },
    { recordHistory: true, selectDraft, focusDraftInput, store: wb },
  );
  if (res.noOp && focusDraftInput) {
    wb.store.getState().focusNode(nodeId, {
      draftInput: true,
      ...(selectDraft ? {} : { preserveSelection: true }),
    });
  }
  return { draftId: res.draftId ?? nodeId, deduplicated: Boolean(res.noOp) };
}

/** Remove one structured Citation Item from an unsent Canvas draft by `key + value`. */
export function removeDraftCitedEntity(
  nodeId: string,
  key: string,
  value: string,
  options: { store?: WorkbenchStoreInstance } = {},
): void {
  const wb = options.store ?? defaultWorkbench;
  const state = wb.store.getState();
  if (!canWriteGraph(state, 'graph-edit', { requireProject: true }).ok) {
    throw new Error('只能修改当前画布中尚未发送的草稿');
  }
  commitCanvasDraftCommand(
    { type: 'remove-cited-entity', nodeId, key, value },
    { recordHistory: true, selectDraft: false, focusDraftInput: false, store: wb },
  );
}

/**
 * Attach a structured Citation Item to an existing unsent draft for `sourceNodeId` (reusing & deduping),
 * or spawn a new empty-body draft with the Citation Item attached without hijacking drawer focus (#281).
 */
export function citeEntityToCanvasDraft(
  sourceNodeId: string,
  entity: CanvasCitedEntity,
  options: {
    selectDraft?: boolean;
    position?: { x: number; y: number };
    store?: WorkbenchStoreInstance;
  } = {},
): { draftId: string; reused: boolean; deduplicated: boolean } {
  const wb = options.store ?? defaultWorkbench;
  const state = wb.store.getState();
  if (!canWriteGraph(state, 'graph-edit', { requireReady: true, requireProject: true }).ok || !state.projectId) {
    throw new Error('请先打开或新建一个可编辑的画布');
  }
  const sourceNode = state.nodes.find((item) => item.id === sourceNodeId && !item.data.archived);
  if (!sourceNode) {
    throw new Error('来源节点已不存在');
  }
  const selectDraft = options.selectDraft ?? false;

  if (sourceNode.data.canvasResearchView === undefined) {
    const existing = findReusableUnsentBranchDraft(sourceNodeId, state.nodes, state.projectId);
    if (existing) {
      const added = addDraftCitedEntity(existing.id, entity, {
        selectDraft,
        focusDraftInput: true,
        store: wb,
      });
      return { draftId: added.draftId, reused: true, deduplicated: added.deduplicated };
    }
    const draftId = openBranchDraft(sourceNodeId, {
      initialGoal: '',
      researchMode: 'thought',
      citedEntities: [entity],
      position: options.position,
      selectDraft,
      store: wb,
    });
    return { draftId, reused: false, deduplicated: false };
  }

  const existingComposedDraft = findReusableUnsentComposedDraft(
    sourceNodeId,
    state.nodes,
    state.edges,
    state.projectId,
  );
  if (existingComposedDraft) {
    const added = addDraftCitedEntity(existingComposedDraft.id, entity, {
      selectDraft,
      focusDraftInput: true,
      store: wb,
    });
    return { draftId: added.draftId, reused: true, deduplicated: added.deduplicated };
  }
  const draftId = openThoughtDraft({
    initialText: '',
    citedEntities: [entity],
    position: options.position ?? {
      x: Math.round(sourceNode.position.x + 480),
      y: Math.round(sourceNode.position.y),
    },
    selectDraft,
    store: wb,
  });
  wb.store.getState().addProvenanceEdge(sourceNodeId, draftId);
  return { draftId, reused: false, deduplicated: false };
}

/** Land an inline revision follow-up card directly on canvas from CanvasExecutionPanel 「准备新修订」. */
export function openPanelRevisionDraft(
  sourceId: string,
  options: {
    researchRevision?: ResearchRevision;
    initialGoal?: string;
    limits?: { maxCalls: number; deadlineMs: number };
    store?: WorkbenchStoreInstance;
  } = {},
): string {
  const wb = options.store ?? defaultWorkbench;
  const state = wb.store.getState();
  if (!canWriteGraph(state, 'graph-edit', { requireReady: true, requireProject: true }).ok) {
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
    { focusDraftInput: true, selectDraft: true, store: wb },
  );
  return res.draftId!;
}

/** Start an inline fan-in draft card directly on canvas from >= 2 selected nodes with upstream edges pre-wired. */
export function openFanInDraft(
  sourceIds: string[],
  options: { position?: { x: number; y: number }; initialGoal?: string; store?: WorkbenchStoreInstance } = {},
): string {
  const wb = options.store ?? defaultWorkbench;
  const state = wb.store.getState();
  if (!canWriteGraph(state, 'graph-edit', { requireReady: true, requireProject: true }).ok) {
    throw new Error('请先打开或新建一个可编辑的画布');
  }
  const res = commitCanvasDraftCommand(
    {
      type: 'create-fan-in',
      sourceIds,
      position: options.position,
      initialGoal: options.initialGoal,
    },
    { focusDraftInput: true, selectDraft: true, store: wb },
  );
  return res.draftId!;
}

/** G3: Refresh upstream context snapshots & compiled prompt text in place on an
 * unsent draft while preserving the user's handwritten question verbatim. */
export function syncCanvasDraftContext(
  nodeId: string,
  options?: { store?: WorkbenchStoreInstance },
): CanvasQuestionDraft | null {
  const wb = options?.store ?? defaultWorkbench;
  const state = wb.store.getState();
  if (!canWriteGraph(state, 'graph-edit', { requireProject: true }).ok) {
    return null;
  }
  const res = commitCanvasDraftCommand(
    { type: 'sync-context', nodeId },
    { recordHistory: false, selectDraft: false, focusDraftInput: false, store: wb },
  );
  if (res.noOp || !res.draftId) return null;
  return res.graph.nodes.find(item => item.id === nodeId)?.data.questionDraft ?? null;
}

/** G5: Fetch the current dataset version and apply it in place on an unsent
 * research draft (also refreshing upstream context), never wiping draft config on failure. */
export async function fetchAndApplyDraftDatasetVersion(
  nodeId: string,
  fetchVersion: () => Promise<string | null> = datasetVersion,
  options?: { store?: WorkbenchStoreInstance },
): Promise<{ ok: true; datasetVersion: string; draft: CanvasQuestionDraft } | { ok: false; error: string }> {
  const wb = options?.store ?? defaultWorkbench;
  const initial = wb.store.getState();
  if (!canWriteGraph(initial, 'graph-edit', { requireProject: true }).ok || !initial.projectId) {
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

  const latest = wb.store.getState();
  if (!canWriteGraph(latest, 'graph-edit', { requireProject: true, expect: { projectId: initialProjectId } }).ok) {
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

  const res = commitCanvasDraftCommand(
    { type: 'apply-dataset-version', nodeId, datasetVersion: liveVersion },
    { recordHistory: false, selectDraft: false, focusDraftInput: false, store: wb },
  );
  const updated = res.graph.nodes.find(item => item.id === nodeId)?.data.questionDraft;
  if (!updated) {
    return { ok: false, error: '草稿状态已变化，请重新检查。' };
  }
  return { ok: true, datasetVersion: liveVersion, draft: updated };
}

/** Drop a wire onto an answered card's compact follow-up bar: deduplicate ancestor context or attach to follow-up draft in a single undoable transaction. */
export function wireReferenceToFollowUp(
  targetCardId: string,
  sourceId: string,
  options?: { store?: WorkbenchStoreInstance },
): { status: 'duplicate' | 'attached'; draftId?: string } {
  const wb = options?.store ?? defaultWorkbench;
  const state = wb.store.getState();
  if (!canWriteGraph(state, 'graph-edit', { requireReady: true, requireProject: true }).ok) {
    throw new Error('请先打开或新建一个可保存的画布。');
  }
  const res = commitCanvasDraftCommand(
    { type: 'wire-follow-up', targetCardId, sourceId },
    { recordHistory: true, selectDraft: true, store: wb },
  );
  if (res.wireStatus === 'duplicate') {
    return { status: 'duplicate' };
  }
  return {
    status: 'attached',
    ...(res.draftId ? { draftId: res.draftId } : {}),
  };
}

/** Toggle an unsent draft between Session Carry (`session-carry`) and Output Citation (`output-citation`), syncing its incoming edges losslessly. */
export function setDraftContextPassMode(
  nodeId: string,
  mode: ContextPassMode,
  options?: { store?: WorkbenchStoreInstance },
): void {
  const wb = options?.store ?? defaultWorkbench;
  const state = wb.store.getState();
  if (!canWriteGraph(state, 'graph-edit', { requireProject: true }).ok) {
    throw new Error('只能修改当前画布中尚未发送的草稿');
  }
  const res = commitCanvasDraftCommand(
    { type: 'set-pass-mode', nodeId, mode },
    { recordHistory: true, selectDraft: false, focusDraftInput: false, store: wb },
  );
  if (!res.noOp) {
    notifyDraftPassModeChanged(state.projectId ?? undefined, nodeId);
  }
}

export function addBranchReference(
  nodeId: string,
  sourceId: string,
  options?: { store?: WorkbenchStoreInstance },
): void {
  const wb = options?.store ?? defaultWorkbench;
  const state = wb.store.getState();
  const node = state.nodes.find(item => item.id === nodeId);
  if (!node?.data.questionDraft) throw new Error('草稿已不存在');
  if (!canWriteGraph(state, 'graph-edit', { requireProject: true }).ok) {
    throw new Error('只能修改当前画布中尚未发送的草稿');
  }
  commitCanvasDraftCommand(
    { type: 'add-reference', nodeId, sourceId },
    { recordHistory: true, selectDraft: true, store: wb },
  );
}

export function removeBranchReference(
  nodeId: string,
  sourceId: string,
  options?: { store?: WorkbenchStoreInstance },
): void {
  const wb = options?.store ?? defaultWorkbench;
  const state = wb.store.getState();
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!draft || !draft.sourceNodeIds.includes(sourceId)) throw new Error('待发送的引用已不存在');
  if (!canWriteGraph(state, 'graph-edit', { requireProject: true }).ok) {
    throw new Error('只能修改当前画布中尚未发送的草稿');
  }
  commitCanvasDraftCommand(
    { type: 'remove-reference', nodeId, sourceId },
    { recordHistory: true, selectDraft: true, store: wb },
  );
  wb.store.getState().notify('info', formatOrdinaryDeleteToastText({ nodeCount: 0, edgeCount: 1 }), {
    undoable: true,
  });
}

export function chooseLaterBranchAnswer(
  nodeId: string,
  sourceId: string,
  laterId: string,
  choice: 'replace' | 'both',
  options?: { store?: WorkbenchStoreInstance },
): void {
  const wb = options?.store ?? defaultWorkbench;
  const state = wb.store.getState();
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!node || node.data.archived || !canWriteGraph(state, 'graph-edit', { requireProject: true }).ok) {
    throw new Error('只能修改当前画布中尚未发送的草稿');
  }
  if (!draft || !draft.sourceNodeIds.slice(1).includes(sourceId)
    || !laterBranchAnswers(sourceId, state.nodes, state.edges).includes(laterId)) {
    throw new Error('后续回答已不可用');
  }
  const sources = choice === 'replace'
    ? draft.sourceNodeIds.map(id => (id === sourceId ? laterId : id))
    : [...draft.sourceNodeIds, laterId];
  commitCanvasDraftCommand(
    {
      type: 'reconcile-sources',
      nodeId,
      sourceNodeIds: [...new Set(sources)],
      allowRemovePinnedParent: false,
    },
    { recordHistory: true, selectDraft: true, store: wb },
  );
}

export function saveBranchQuestionText(
  nodeId: string,
  text: string,
  options?: { store?: WorkbenchStoreInstance },
): void {
  const wb = options?.store ?? defaultWorkbench;
  const state = wb.store.getState();
  if (!canWriteGraph(state, 'graph-edit', { requireProject: true }).ok) {
    throw new Error('这张草稿不可编辑');
  }
  commitCanvasDraftCommand(
    { type: 'update-text', nodeId, text },
    { recordHistory: false, selectDraft: false, focusDraftInput: false, store: wb },
  );
}

export function clearQueueRevertReason(
  nodeId: string,
  options?: { store?: WorkbenchStoreInstance },
): void {
  const wb = options?.store ?? defaultWorkbench;
  const state = wb.store.getState();
  if (!canWriteGraph(state, 'graph-edit', { requireProject: true }).ok) return;
  commitCanvasDraftCommand(
    { type: 'clear-queue-revert-reason', nodeId },
    { recordHistory: false, selectDraft: false, focusDraftInput: false, store: wb },
  );
}

export function saveDraftSkill(
  nodeId: string,
  skillId: string | undefined,
  options?: { store?: WorkbenchStoreInstance },
): void {
  const wb = options?.store ?? defaultWorkbench;
  const state = wb.store.getState();
  if (!canWriteGraph(state, 'graph-edit', { requireProject: true }).ok) return;
  commitCanvasDraftCommand(
    { type: 'set-draft-skill', nodeId, skillId },
    { recordHistory: false, selectDraft: false, focusDraftInput: false, store: wb },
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
  store?: WorkbenchStoreInstance;
}

/**
 * Derive an independent, editable Comparative Replay sibling draft (`replayOf: sourceNodeId`)
 * without ever mutating the original baseline Thought Node or its downstream edges.
 */
export function openComparativeReplayDraft(
  sourceNodeId: string,
  options: ComparativeReplayOptions = {},
): string {
  const wb = options.store ?? defaultWorkbench;
  const state = wb.store.getState();
  if (!canWriteGraph(state, 'graph-edit', { requireProject: true }).ok) {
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
    { recordHistory: true, selectDraft: true, focusDraftInput: true, store: wb },
  );
  return res.draftId!;
}
