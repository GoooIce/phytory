import { create } from 'zustand';
import { persistActiveCanvas, subscribeCanvasProjectWrites, updateCanvasProject, useWorkbench } from '../store.ts';
import { canvasDraftVersionIssue, inspectCanvasDraft, prepareCanvasDraft, type CanvasQuestionDraft } from './canvas-drafts.ts';
import { canvasExecutionReading, dispatchCanvasRequest, executionKey, useCanvasExecutions } from './canvas-execution.ts';
import { listCanvasExecutions } from './canvas-execution-store.ts';
import { loadProjectById, readProjectCatalog } from './graph-storage.ts';
import { supportsBranchFollowUp } from './canvas-branch-lifecycle.ts';
import { assertExampleReadyForDispatch } from './canvas-example-guard.ts';
import { isContentKind, type WorkbenchNode } from './model.ts';

type BranchIntent = { version: 1; id: string; state: 'waiting' | 'dispatching'; basis: string };
type BranchDraft = CanvasQuestionDraft & { branchParentNodeId?: string; branchSendIntent?: BranchIntent };
export type BranchSendView = { state: 'waiting' | 'sending' | 'error'; error?: string };
export const useBranchSendState = create<{ views: Record<string, BranchSendView> }>(() => ({ views: {} }));

function publish(projectId: string, nodeId: string, view?: BranchSendView) {
  const key = executionKey(projectId, nodeId);
  useBranchSendState.setState(state => {
    const views = { ...state.views };
    if (view) views[key] = view; else delete views[key];
    return { views };
  });
}

/** A projected answer inherits the exact execution status of its request. */
function sourceStatus(id: string, nodes: WorkbenchNode[]): 'ready' | 'waiting' | 'unavailable' {
  const source = nodes.find(node => node.id === id);
  if (!source || source.data.archived) return 'unavailable';
  if (isContentKind(source.data.kind)) return 'ready';
  const identity = source.data.canvasAnswer;
  const owner = identity ? nodes.find(node => node.id === identity.requestNodeId) : source;
  if (identity && (!owner?.data.canvasExecution || owner.data.canvasExecution.sessionId !== identity.sessionId
    || owner.data.canvasExecution.requestId !== identity.requestId
    || owner.data.canvasExecution.userMessageId !== identity.userMessageId)) return 'unavailable';
  const execution = owner?.data.canvasExecution;
  if (!execution) return source.data.researchPending ? source.data.researchDelivery === 'sent' ? 'waiting' : 'unavailable' : 'ready';
  if (execution.observation === 'completed') return canvasExecutionReading(execution.projectId, execution.nodeId) ? 'waiting' : 'ready';
  if (execution.observation === 'ended' || execution.observation === 'ambiguous' || execution.delivery === 'rejected') return 'unavailable';
  return 'waiting';
}

function sources(draft: BranchDraft, nodes: WorkbenchNode[]) {
  if (!supportsBranchFollowUp(draft)) throw new Error('请在执行详情中核对并授权这项研究任务');
  const parent = draft.branchParentNodeId ?? draft.sourceNodeIds[0];
  if (!parent || draft.sourceNodeIds[0] !== parent) throw new Error('主来源身份已变化，请重新核对草稿');
  const parentStatus = sourceStatus(parent, nodes);
  if (parentStatus !== 'ready') throw new Error(parentStatus === 'waiting' ? '来源轮尚未完成，请等待完整回答后再发送追问' : '来源轮不可用，请核对后再发送');
  const statuses = draft.sourceNodeIds.slice(1).map(id => sourceStatus(id, nodes));
  if (statuses.includes('unavailable')) throw new Error('引用来源不可用，请核对后再发送');
  return statuses.includes('waiting');
}

export async function requestBranchSend(nodeId: string): Promise<'waiting' | 'sent'> {
  startBranchSendQueue();
  const state = useWorkbench.getState();
  const projectId = state.projectId;
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft as BranchDraft | undefined;
  if (!projectId || state.source !== 'project' || state.readOnly || state.switchingProject || !draft || node?.data.canvasExecution) {
    throw new Error('请在原画布中保存未发送的草稿');
  }
  if (draft.branchSendIntent) throw new Error('此追问已有待发送意图');
  assertExampleReadyForDispatch(node!, draft);
  if (draft.branchDraftText !== undefined && !draft.branchDraftText.trim()) throw new Error('请先填写追问');
  const versionIssue = canvasDraftVersionIssue(draft);
  if (versionIssue) throw new Error(versionIssue);
  const waiting = sources(draft, state.nodes);
  await persistActiveCanvas();
  const id = crypto.randomUUID();
  let stored = false;
  await updateCanvasProject(projectId, graph => {
    const current = graph.nodes.find(item => item.id === nodeId);
    const currentDraft = current?.data.questionDraft as BranchDraft | undefined;
    if (!currentDraft || current?.data.canvasExecution || currentDraft.branchSendIntent
      || JSON.stringify(currentDraft) !== JSON.stringify(draft)) return null;
    sources(currentDraft, graph.nodes);
    stored = true;
    return { ...graph, nodes: graph.nodes.map(item => item.id !== nodeId ? item : { ...item,
      data: { ...item.data, questionDraft: { ...currentDraft, branchSendIntent: { version: 1, id, state: 'waiting', basis: JSON.stringify(currentDraft) } } } }) };
  });
  if (!stored) throw new Error('草稿已变化，请重新发送');
  publish(projectId, nodeId, { state: 'waiting' });
  pending.set(executionKey(projectId, nodeId), { projectId, nodeId });
  if (waiting) { schedule(); return 'waiting'; }
  await runOne(projectId, nodeId);
  const view = useBranchSendState.getState().views[executionKey(projectId, nodeId)];
  if (view?.state === 'error') throw new Error(view.error ?? '发送失败');
  return view?.state === 'waiting' ? 'waiting' : 'sent';
}

export async function cancelBranchSend(nodeId: string): Promise<void> {
  const state = useWorkbench.getState();
  const projectId = state.projectId;
  if (!projectId || state.source !== 'project' || state.readOnly) throw new Error('请回到原画布修改');
  let removed = false;
  await updateCanvasProject(projectId, graph => {
    const node = graph.nodes.find(item => item.id === nodeId);
    const draft = node?.data.questionDraft as BranchDraft | undefined;
    if (!draft?.branchSendIntent || draft.branchSendIntent.state !== 'waiting' || node?.data.canvasExecution) return null;
    const { branchSendIntent: _intent, ...rest } = draft;
    removed = true;
    return { ...graph, nodes: graph.nodes.map(item => item.id === nodeId ? { ...item, data: { ...item.data, questionDraft: rest } } : item) };
  });
  if (!removed) throw new Error('发送已开始或等待已取消，无法修改这次发送');
  pending.delete(executionKey(projectId, nodeId));
  publish(projectId, nodeId);
}

const pending = new Map<string, { projectId: string; nodeId: string }>();
const running = new Map<string, Promise<void>>();
const rerun = new Set<string>();
let started = false;
let scheduled = false;
let restoring = false;
let restored = false;

function schedule() {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    for (const { projectId, nodeId } of pending.values()) void runOne(projectId, nodeId);
  });
}

function runOne(projectId: string, nodeId: string): Promise<void> {
  const key = executionKey(projectId, nodeId);
  const existing = running.get(key);
  if (existing) { rerun.add(key); return existing; }
  const operation = executeWaiting(projectId, nodeId).finally(() => {
    running.delete(key);
    if (rerun.delete(key) && pending.has(key)) schedule();
  });
  running.set(key, operation);
  return operation;
}

async function executeWaiting(projectId: string, nodeId: string): Promise<void> {
  const key = executionKey(projectId, nodeId);
  try {
    const active = useWorkbench.getState();
    const graph = active.projectId === projectId && active.source === 'project'
      ? active : (await loadProjectById(projectId)).graph;
    const node = graph.nodes.find(item => item.id === nodeId);
    const draft = node?.data.questionDraft as BranchDraft | undefined;
    const intent = draft?.branchSendIntent;
    if (!draft || !intent || intent.state !== 'waiting' || node?.data.canvasExecution) {
      pending.delete(key);
      if (intent?.state === 'dispatching' && !node?.data.canvasExecution) publish(projectId, nodeId, { state: 'error', error: '发送结果未确认，请核对原请求；不会自动重发。' });
      else publish(projectId, nodeId);
      return;
    }
    const { branchSendIntent: _savedIntent, ...basis } = draft;
    if (intent.version !== 1 || typeof intent.id !== 'string' || !intent.id || typeof intent.basis !== 'string'
      || JSON.stringify(basis) !== intent.basis) throw new Error('等待期间草稿已变化，请取消等待并重新核对。');
    assertExampleReadyForDispatch(node!, draft);
    if (sources(draft, graph.nodes)) { publish(projectId, nodeId, { state: 'waiting' }); return; }
    let prepared: BranchDraft | undefined;
    const written = await updateCanvasProject(projectId, current => {
      const anchor = current.nodes.find(item => item.id === nodeId);
      const currentDraft = anchor?.data.questionDraft as BranchDraft | undefined;
      if (!currentDraft || currentDraft.branchSendIntent?.id !== intent.id
        || currentDraft.branchSendIntent.state !== 'waiting' || anchor?.data.canvasExecution) return null;
      assertExampleReadyForDispatch(anchor!, currentDraft);
      const { branchSendIntent: _currentIntent, ...currentBasis } = currentDraft;
      if (JSON.stringify(currentBasis) !== intent.basis) throw new Error('等待期间草稿已变化，请取消等待并重新核对。');
      if (sources(currentDraft, current.nodes)) return null;
      const next = prepareCanvasDraft({ ...currentDraft, nodes: current.nodes, edges: current.edges,
        now: new Date().toISOString(), baseDraft: currentDraft }) as BranchDraft;
      next.branchSendIntent = { ...intent, state: 'dispatching' };
      const inspection = inspectCanvasDraft(next, { projectId, requestId: nodeId, nodes: current.nodes, edges: current.edges });
      if (inspection.reconciliation.length) throw new Error(inspection.reconciliation.join('\n'));
      prepared = next;
      return { ...current, nodes: current.nodes.map(item => item.id === nodeId
        ? { ...item, data: { ...item.data, questionDraft: next } } : item) };
    });
    if (!written || !prepared) return;
    pending.delete(key);
    publish(projectId, nodeId, { state: 'sending' });
    try {
      await dispatchCanvasRequest(nodeId, prepared.contextText, prepared, projectId);
    } catch (error) {
      // A thrown preflight may also report an existing in-memory job. Only
      // release the claim when both live and durable receipts prove no attempt.
      let noAttempt = false;
      try { noAttempt = !useCanvasExecutions.getState().views[key]?.execution
        && !listCanvasExecutions().some(entry => entry.projectId === projectId && entry.nodeId === nodeId); }
      catch { /* An unreadable journal is ambiguous, never permission to resend. */ }
      if (noAttempt) await updateCanvasProject(projectId, current => {
        const anchor = current.nodes.find(item => item.id === nodeId);
        const currentDraft = anchor?.data.questionDraft as BranchDraft | undefined;
        if (anchor?.data.canvasExecution || currentDraft?.branchSendIntent?.id !== intent.id
          || currentDraft.branchSendIntent.state !== 'dispatching') return null;
        const { branchSendIntent: _intent, ...rest } = currentDraft;
        return { ...current, nodes: current.nodes.map(item => item.id === nodeId
          ? { ...item, data: { ...item.data, questionDraft: rest } } : item) };
      });
      throw error;
    }
    const execution = useCanvasExecutions.getState().views[key]?.execution;
    if (!execution || execution.delivery === 'unknown' || execution.delivery === 'rejected') {
      publish(projectId, nodeId, { state: 'error', error: execution?.error ?? '送达未确认，请核对原请求；不会自动重发。' });
    } else publish(projectId, nodeId);
  } catch (error) {
    pending.delete(key);
    publish(projectId, nodeId, { state: 'error', error: error instanceof Error ? error.message : String(error) });
  }
}

/** Restore only explicit waiting intents. A claimed intent is never replayed. */
export async function restoreBranchSendQueue(): Promise<void> {
  const { projects } = await readProjectCatalog({ strict: true });
  for (const project of projects) {
    const active = useWorkbench.getState();
    const loaded = active.source === 'project' && active.projectId === project.id
      ? { graph: active, error: null } : await loadProjectById(project.id, project.name);
    if (loaded.error || loaded.graph.source !== 'project') continue;
    for (const node of loaded.graph.nodes) {
      const intent = (node.data.questionDraft as BranchDraft | undefined)?.branchSendIntent;
      const key = executionKey(project.id, node.id);
      if (intent?.state === 'waiting' && !node.data.canvasExecution) {
        pending.set(key, { projectId: project.id, nodeId: node.id });
        publish(project.id, node.id, { state: 'waiting' });
      } else if (intent?.state === 'dispatching' && !node.data.canvasExecution && !running.has(key)) {
        publish(project.id, node.id, { state: 'error', error: '发送结果未确认，请核对原请求；不会自动重发。' });
      }
    }
  }
  schedule();
}

export function startBranchSendQueue(): void {
  if (started) return;
  started = true;
  const observe = () => {
    const state = useWorkbench.getState();
    if (!state.ready || state.source !== 'project' || !state.projectId || state.readOnly || state.switchingProject) return;
    if (!restored && !restoring) {
      restoring = true;
      void restoreBranchSendQueue().then(() => { restored = true; }).catch(() => { /* Active drafts remain visible; retry on the next state change. */ })
        .finally(() => { restoring = false; });
    }
    for (const node of state.nodes) {
      const intent = (node.data.questionDraft as BranchDraft | undefined)?.branchSendIntent;
      const key = executionKey(state.projectId, node.id);
      if (intent?.state === 'waiting' && !node.data.canvasExecution) {
        pending.set(key, { projectId: state.projectId, nodeId: node.id });
        publish(state.projectId, node.id, { state: 'waiting' });
      } else if (intent?.state === 'dispatching' && !node.data.canvasExecution && !running.has(key)) {
        publish(state.projectId, node.id, { state: 'error', error: '发送结果未确认，请核对原请求；不会自动重发。' });
      }
    }
    schedule();
  };
  useWorkbench.subscribe(observe);
  useCanvasExecutions.subscribe(schedule);
  subscribeCanvasProjectWrites(schedule);
  observe();
}
