import { useWorkbench } from '../store.ts';
import { decodeGraph } from './model.ts';
import { inspectCanvasDraft, type CanvasQuestionDraft } from './canvas-drafts.ts';
import { isExecutionContextEdge } from './execution-context.ts';

/** Save through the existing store/persistence owner. This never allocates a
 * host session. The caller has already shown contextText and reconciled changes. */
export function saveCanvasQuestionDraft(draft: CanvasQuestionDraft, options: { position?: { x: number; y: number }; focusDraftInput?: boolean } = {}): void {
  const state = useWorkbench.getState();
  if (state.readOnly || state.switchingProject || state.source !== 'project' || !state.projectId || state.projectId !== draft.projectId) {
    throw new Error('请先打开或新建一个可保存的画布。');
  }
  const existing = state.nodes.find(node => node.id === draft.requestId);
  if (existing && (!existing.data.questionDraft || existing.data.researchDelivery || existing.data.canvasExecution)) {
    throw new Error('这个请求已进入执行；请创建新的分支问题。');
  }
  if (existing?.data.questionDraft && 'branchSendIntent' in existing.data.questionDraft && existing.data.questionDraft.branchSendIntent) {
    throw new Error('请先取消等待发送，再修改草稿。');
  }
  // Saving is the explicit reconciliation action: replace incoming context
  // wires with the source selection the user just reviewed.
  const edgePrefix = `${draft.requestId}:context:`;
  const edges = state.edges.filter(edge => edge.target !== draft.requestId || !isExecutionContextEdge(edge));
  for (const [index, source] of draft.sourceNodeIds.entries()) edges.push({ id: edgePrefix + source, source,
    target: draft.requestId, data: { contextOrder: index, createdAt: draft.updatedAt } });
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
