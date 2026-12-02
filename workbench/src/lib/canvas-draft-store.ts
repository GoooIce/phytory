import { useWorkbench } from '../store.ts';
import { decodeGraph, isCompletedThoughtNode } from './model.ts';
import { computeDraftEdgePassModes, inspectCanvasDraft, prepareCanvasDraft, reconcileDraftContextEdges, type CanvasQuestionDraft } from './canvas-drafts.ts';
import { datasetVersion } from './host-bridge.ts';

/** Save through the existing store/persistence owner. This never allocates a
 * host session. The caller has already shown contextText and reconciled changes. */
export function saveCanvasQuestionDraft(draft: CanvasQuestionDraft, options: { position?: { x: number; y: number }; focusDraftInput?: boolean } = {}): void {
  const state = useWorkbench.getState();
  if (state.readOnly || state.presentation || state.switchingProject || state.source !== 'project' || !state.projectId || state.projectId !== draft.projectId) {
    throw new Error('请先打开或新建一个可保存的画布。');
  }
  const existing = state.nodes.find(node => node.id === draft.requestId);
  if (existing?.data.archived) {
    throw new Error('已归档节点不可编辑');
  }
  if (existing && (isCompletedThoughtNode(existing) || !existing.data.questionDraft || existing.data.researchDelivery || existing.data.canvasExecution)) {
    throw new Error('这个请求已进入执行或已完成；请创建新的分支或对照重跑。');
  }
  if (existing?.data.questionDraft && 'branchSendIntent' in existing.data.questionDraft && existing.data.questionDraft.branchSendIntent) {
    throw new Error('请先取消等待发送，再修改草稿。');
  }
  // Saving is the explicit reconciliation action: update surviving incoming
  // context wires in place and add canonical edges for genuinely new sources.
  const passModes = computeDraftEdgePassModes(draft, state.nodes);
  const edges = reconcileDraftContextEdges(state.edges, draft.requestId, draft.sourceNodeIds, draft.updatedAt, passModes);
  const inspection = inspectCanvasDraft(draft, { projectId: state.projectId, nodes: state.nodes, edges });
  if (inspection.reconciliation.length > 0) throw new Error(inspection.reconciliation.join('\n'));
  if (options.position && (!Number.isFinite(options.position.x) || !Number.isFinite(options.position.y))) {
    throw new Error('落点无法识别；请重新在画布空白处准备问题。');
  }
  const position = existing?.position ?? options.position ?? { x: 40, y: state.nodes.length === 0 ? 40 : Math.max(...state.nodes.map(node => node.position.y + (node.height ?? 240))) + 80 };
  const node = existing ?? decodeGraph({ nodes: [{ id: draft.requestId, position, data: { question: draft.question } }] })!.nodes[0];
  const updated = { ...node, data: { ...node.data, question: draft.question, questionDraft: draft,
    researchPending: false, isRoot: draft.intent === 'root', isBranch: draft.intent === 'branch',
    createdAt: draft.createdAt, modifiedAt: draft.updatedAt,
    ...(draft.source?.hypothesisId ? { hypothesisId: draft.source.hypothesisId } : {}),
  } };
  state.record();
  useWorkbench.setState({
    nodes: existing ? state.nodes.map(node => node.id === updated.id ? updated : node) : [...state.nodes, updated],
    edges, dirty: true, revision: state.revision + 1,
    selectedId: updated.id, selectedIds: [updated.id], selectedEdgeId: null,
  });
  useWorkbench.getState().focusNode(updated.id, { draftInput: options.focusDraftInput });
}

/** G3: Refresh upstream context snapshots & compiled prompt text in place on an
 * unsent draft while preserving the user's handwritten question verbatim. */
export function syncCanvasDraftContext(nodeId: string): CanvasQuestionDraft | null {
  const state = useWorkbench.getState();
  if (state.readOnly || state.presentation || state.switchingProject || state.source !== 'project' || !state.projectId) {
    return null;
  }
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!node || node.data.archived || !draft || draft.projectId !== state.projectId || node.data.canvasExecution || node.data.researchDelivery) {
    return null;
  }
  if ('branchSendIntent' in draft && draft.branchSendIntent) return null;
  const now = new Date().toISOString();
  const refreshed = prepareCanvasDraft({
    ...draft,
    baseDraft: draft,
    nodes: state.nodes,
    edges: state.edges,
    now,
  });
  if (draft.branchDraftText !== undefined) {
    refreshed.branchDraftText = draft.branchDraftText;
  }
  useWorkbench.setState({
    nodes: state.nodes.map(item => item.id !== nodeId ? item : {
      ...item,
      data: {
        ...item.data,
        question: refreshed.question,
        questionDraft: refreshed,
        modifiedAt: refreshed.updatedAt,
      },
    }),
    dirty: true,
    revision: state.revision + 1,
  });
  return refreshed;
}

/** G5: Fetch the current dataset version and apply it in place on an unsent
 * research draft (also refreshing upstream context), never wiping draft config on failure. */
export async function fetchAndApplyDraftDatasetVersion(
  nodeId: string,
  fetchVersion: () => Promise<string | null> = datasetVersion,
): Promise<{ ok: true; datasetVersion: string; draft: CanvasQuestionDraft } | { ok: false; error: string }> {
  const initial = useWorkbench.getState();
  if (initial.readOnly || initial.presentation || initial.switchingProject || initial.source !== 'project' || !initial.projectId) {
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

  const latest = useWorkbench.getState();
  if (latest.readOnly || latest.presentation || latest.switchingProject || latest.source !== 'project' || latest.projectId !== initialProjectId) {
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

  const updated = prepareCanvasDraft({
    ...draft,
    baseDraft: draft,
    nodes: latest.nodes,
    edges: latest.edges,
    composition: { ...draft.composition, datasetVersion: liveVersion },
    now: new Date().toISOString(),
  });
  if (draft.branchDraftText !== undefined) {
    updated.branchDraftText = draft.branchDraftText;
  }
  const exampleRaw = node.data.researchCanvasExample as { fixture?: unknown; native?: unknown } | undefined;
  const isExample = exampleRaw?.fixture === true;
  if (isExample || draft.exampleVersionRequired) {
    updated.exampleVersionRequired = true;
    updated.exampleConfirmedDatasetVersion = liveVersion;
  }

  useWorkbench.setState({
    nodes: latest.nodes.map(item => item.id !== nodeId ? item : {
      ...item,
      data: {
        ...item.data,
        question: updated.question,
        questionDraft: updated,
        modifiedAt: updated.updatedAt,
        ...(isExample ? { researchCanvasExample: { ...exampleRaw, native: true } } : {}),
      },
    }),
    dirty: true,
    revision: latest.revision + 1,
  });
  return { ok: true, datasetVersion: liveVersion, draft: updated };
}
