import { create } from 'zustand';
import { persistActiveCanvas, subscribeCanvasProjectWrites, updateCanvasProject, useWorkbench } from '../store.ts';
import {
  canvasDraftVersionIssue,
  computeDraftEdgePassModes,
  inspectCanvasDraft,
  prepareCanvasDraft,
  reconcileDraftContextEdges,
  type BranchDispatchMode,
  type BranchSendIntent,
  type CanvasQuestionDraft,
} from './canvas-drafts.ts';
import { canvasExecutionReading, dispatchCanvasRequest, executionKey, useCanvasExecutions } from './canvas-execution.ts';
import { listCanvasExecutions } from './canvas-execution-store.ts';
import { loadProjectById, readProjectCatalog } from './graph-storage.ts';
import { supportsBranchFollowUp } from './canvas-branch-lifecycle.ts';
import { assertExampleReadyForDispatch } from './canvas-example-guard.ts';
import { QUEUE_REVERT_REASONS } from './canvas-delete-protection.ts';
import { sendDshTurn } from './dsh-canvas-session.ts';
import { isContentKind, type WorkbenchNode } from './model.ts';
export { QUEUE_REVERT_REASONS } from './canvas-delete-protection.ts';

type BranchDraft = CanvasQuestionDraft & { branchParentNodeId?: string; branchSendIntent?: BranchSendIntent };
export type SourceRunStatus = 'ready' | 'waiting' | 'failed' | 'cancelled' | 'deleted';
export type BranchSendView = { state: 'waiting' | 'sending' | 'error'; error?: string };
export const useBranchSendState = create<{ views: Record<string, BranchSendView> }>(() => ({ views: {} }));

export interface RequestBranchSendOptions {
  dispatchMode?: BranchDispatchMode;
  preset?: string;
  model?: string;
  reasoningEffort?: string;
}

function publish(projectId: string, nodeId: string, view?: BranchSendView) {
  const key = executionKey(projectId, nodeId);
  useBranchSendState.setState(state => {
    const views = { ...state.views };
    if (view) views[key] = view; else delete views[key];
    return { views };
  });
}

function stripTransientQueueFields(draft: BranchDraft): Omit<BranchDraft, 'branchSendIntent' | 'queueRevertReason'> {
  const { branchSendIntent: _intent, queueRevertReason: _reason, ...rest } = draft;
  return rest;
}

function basisMatches(draft: BranchDraft, savedBasis: string): boolean {
  const { branchSendIntent: _intent, ...withoutIntent } = draft;
  if (JSON.stringify(withoutIntent) === savedBasis) return true;
  return JSON.stringify(stripTransientQueueFields(draft)) === savedBasis;
}

/** A projected answer inherits the exact execution status of its request. */
export function classifySourceStatus(id: string, nodes: readonly WorkbenchNode[]): SourceRunStatus {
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
    return canvasExecutionReading(execution.projectId, execution.nodeId) ? 'waiting' : 'ready';
  }
  if (execution.observation === 'ended') {
    return execution.endReason === 'cancelled' || execution.taskStatus?.status === 'cancelled' ? 'cancelled' : 'failed';
  }
  if (execution.observation === 'ambiguous' || execution.delivery === 'rejected') return 'failed';
  return 'waiting';
}

export interface QueueSourceEvaluation {
  status: 'ready' | 'waiting' | 'revert';
  revertReason?: string;
  deletedSourceIds: string[];
}

export function evaluateQueueSources(
  draft: BranchDraft,
  nodes: readonly WorkbenchNode[],
  dispatchMode: BranchDispatchMode = 'branch',
): QueueSourceEvaluation {
  const isPeerFanIn = draft.intent === 'fan-in' && !draft.branchParentNodeId;
  if (dispatchMode === 'branch') {
    if (!supportsBranchFollowUp(draft)) throw new Error('请在执行详情中核对并授权这项研究任务');
    if (isPeerFanIn) {
      if (draft.sourceNodeIds.length === 0) throw new Error('主来源身份已变化，请重新核对草稿');
    } else {
      const parent = draft.branchParentNodeId ?? draft.sourceNodeIds[0];
      if (!parent || draft.sourceNodeIds[0] !== parent) throw new Error('主来源身份已变化，请重新核对草稿');
    }
  }
  const parent = isPeerFanIn ? undefined : (draft.branchParentNodeId ?? draft.sourceNodeIds[0]);
  const parentStatus: SourceRunStatus = parent ? classifySourceStatus(parent, nodes) : 'ready';
  const extraIds = parent ? draft.sourceNodeIds.filter(id => id !== parent) : draft.sourceNodeIds;
  const extraEntries = extraIds.map(id => ({ id, status: classifySourceStatus(id, nodes) }));

  const deletedSourceIds: string[] = [];
  if (parent && parentStatus === 'deleted') deletedSourceIds.push(parent);
  for (const entry of extraEntries) {
    if (entry.status === 'deleted') deletedSourceIds.push(entry.id);
  }

  if (parentStatus === 'deleted') {
    return { status: 'revert', revertReason: QUEUE_REVERT_REASONS.parentDeleted, deletedSourceIds };
  }
  if (parentStatus === 'cancelled') {
    return { status: 'revert', revertReason: QUEUE_REVERT_REASONS.parentCancelled, deletedSourceIds };
  }
  if (parentStatus === 'failed') {
    return { status: 'revert', revertReason: QUEUE_REVERT_REASONS.parentFailed, deletedSourceIds };
  }

  const failedExtra = extraEntries.find(entry => entry.status === 'deleted' || entry.status === 'cancelled' || entry.status === 'failed');
  if (failedExtra) {
    const revertReason = failedExtra.status === 'deleted'
      ? QUEUE_REVERT_REASONS.sourceDeleted
      : failedExtra.status === 'cancelled'
        ? QUEUE_REVERT_REASONS.sourceCancelled
        : QUEUE_REVERT_REASONS.sourceFailed;
    return { status: 'revert', revertReason, deletedSourceIds };
  }

  if (parentStatus === 'waiting' || extraEntries.some(entry => entry.status === 'waiting')) {
    return { status: 'waiting', deletedSourceIds: [] };
  }
  return { status: 'ready', deletedSourceIds: [] };
}

export async function requestBranchSend(
  nodeId: string,
  options: RequestBranchSendOptions = {},
): Promise<'waiting' | 'sent'> {
  startBranchSendQueue();
  const dispatchMode: BranchDispatchMode = options.dispatchMode ?? 'branch';
  const state = useWorkbench.getState();
  const projectId = state.projectId;
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft as BranchDraft | undefined;
  if (!projectId || state.source !== 'project' || state.readOnly || state.presentation || state.switchingProject || !draft
    || node?.data.archived || node?.data.canvasExecution || node?.data.dshTurnState === 'running' || node?.data.dshTurnState === 'waiting') {
    throw new Error('请在原画布中保存未发送的草稿');
  }
  if (draft.branchSendIntent) throw new Error('此追问已有待发送意图');
  if (dispatchMode === 'branch') {
    assertExampleReadyForDispatch(node!, draft);
    if (draft.branchDraftText !== undefined && !draft.branchDraftText.trim()) throw new Error('请先填写追问');
    const versionIssue = canvasDraftVersionIssue(draft);
    if (versionIssue) throw new Error(versionIssue);
  } else {
    const draftText = (draft.branchDraftText ?? draft.question).trim();
    if (!draftText) throw new Error('请先填写追问');
  }
  const evaluation = evaluateQueueSources(draft, state.nodes, dispatchMode);
  if (evaluation.status === 'revert') {
    throw new Error(evaluation.revertReason ?? '来源轮不可用，请核对后再发送');
  }
  const waiting = evaluation.status === 'waiting';
  await persistActiveCanvas();
  const id = crypto.randomUUID();
  const dshOptions = dispatchMode === 'dsh'
    ? {
      ...(options.preset ? { preset: options.preset } : node?.data.dshPreset ? { preset: node.data.dshPreset } : {}),
      ...(options.model ? { model: options.model } : node?.data.dshModel ? { model: node.data.dshModel } : {}),
      ...(options.reasoningEffort
        ? { reasoningEffort: options.reasoningEffort }
        : node?.data.dshReasoningEffort
          ? { reasoningEffort: node.data.dshReasoningEffort }
          : {}),
    }
    : undefined;
  let stored = false;
  await updateCanvasProject(projectId, graph => {
    const current = graph.nodes.find(item => item.id === nodeId);
    const currentDraft = current?.data.questionDraft as BranchDraft | undefined;
    if (!currentDraft || current?.data.canvasExecution || currentDraft.branchSendIntent
      || JSON.stringify(currentDraft) !== JSON.stringify(draft)) return null;
    const recheck = evaluateQueueSources(currentDraft, graph.nodes, dispatchMode);
    if (recheck.status === 'revert') {
      throw new Error(recheck.revertReason ?? '来源轮不可用，请核对后再发送');
    }
    const cleanDraft = stripTransientQueueFields(currentDraft);
    const nextIntent: BranchSendIntent = {
      version: 1,
      id,
      state: 'waiting',
      basis: JSON.stringify(cleanDraft),
      dispatchMode,
      ...(dshOptions && Object.keys(dshOptions).length > 0 ? { dshOptions } : {}),
    };
    stored = true;
    return { ...graph, nodes: graph.nodes.map(item => item.id !== nodeId ? item : { ...item,
      data: { ...item.data, questionDraft: { ...cleanDraft, branchSendIntent: nextIntent } } }) };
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
  const targetNode = state.nodes.find(item => item.id === nodeId);
  if (!projectId || state.source !== 'project' || state.readOnly || state.presentation || state.switchingProject || targetNode?.data.archived) {
    throw new Error('请回到原画布修改');
  }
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

async function revertQueuedDraft(
  projectId: string,
  nodeId: string,
  intentId: string,
  revertReason: string,
  deletedSourceIds: readonly string[],
): Promise<void> {
  const deletedSet = new Set(deletedSourceIds);
  await updateCanvasProject(projectId, current => {
    const anchor = current.nodes.find(item => item.id === nodeId);
    const currentDraft = anchor?.data.questionDraft as BranchDraft | undefined;
    if (!anchor || !currentDraft || anchor.data.canvasExecution || currentDraft.branchSendIntent?.id !== intentId
      || currentDraft.branchSendIntent.state !== 'waiting') return null;
    const preservedText = currentDraft.branchDraftText ?? currentDraft.question;
    const clean = stripTransientQueueFields(currentDraft);
    const remainingSources = deletedSet.size > 0
      ? clean.sourceNodeIds.filter(sourceId => !deletedSet.has(sourceId) && current.nodes.some(n => n.id === sourceId && !n.data.archived))
      : clean.sourceNodeIds;
    let nextEdges = current.edges;
    let nextDraft: CanvasQuestionDraft;
    if (deletedSet.size > 0 && remainingSources.length !== clean.sourceNodeIds.length) {
      const nextIntent = remainingSources.length === 0
        ? 'root' as const
        : remainingSources.length > 1
          ? 'fan-in' as const
          : clean.intent === 'continue' ? 'continue' as const : 'branch' as const;
      const nextParent = clean.branchParentNodeId && remainingSources.includes(clean.branchParentNodeId)
        ? clean.branchParentNodeId
        : undefined;
      const now = new Date().toISOString();
      const nextPassMode = remainingSources.length === 0
        ? undefined
        : (nextParent ? clean.contextPassMode : 'output-citation');
      const passModes = computeDraftEdgePassModes(
        {
          intent: nextIntent,
          sourceNodeIds: remainingSources,
          branchParentNodeId: nextParent,
          contextPassMode: nextPassMode,
        },
        current.nodes,
      );
      nextEdges = reconcileDraftContextEdges(current.edges, clean.requestId, remainingSources, now, passModes);
      const base = { ...clean };
      if (!nextParent) delete base.branchParentNodeId;
      if (!nextPassMode) delete base.contextPassMode;
      const rebuilt = prepareCanvasDraft({
        ...base,
        baseDraft: base,
        nodes: current.nodes,
        edges: nextEdges,
        intent: nextIntent,
        sourceNodeIds: remainingSources,
        branchParentNodeId: nextParent,
        contextPassMode: nextPassMode,
        now,
      });
      nextDraft = {
        ...rebuilt,
        ...(currentDraft.branchDraftText !== undefined ? { branchDraftText: preservedText } : {}),
        queueRevertReason: revertReason,
      };
    } else {
      nextDraft = {
        ...clean,
        ...(currentDraft.branchDraftText !== undefined ? { branchDraftText: preservedText } : {}),
        queueRevertReason: revertReason,
      };
    }
    delete nextDraft.branchSendIntent;
    return {
      ...current,
      nodes: current.nodes.map(item => item.id === nodeId
        ? {
          ...item,
          data: {
            ...item.data,
            question: nextDraft.question,
            questionDraft: nextDraft,
            isRoot: nextDraft.intent === 'root',
            isBranch: nextDraft.intent === 'branch',
            modifiedAt: new Date().toISOString(),
          },
        }
        : item),
      edges: nextEdges,
    };
  });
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
    const isActiveProject = active.projectId === projectId && active.source === 'project';
    const graph = isActiveProject
      ? active : (await loadProjectById(projectId)).graph;
    const node = graph.nodes.find(item => item.id === nodeId);
    const draft = node?.data.questionDraft as BranchDraft | undefined;
    const intent = draft?.branchSendIntent;
    if (!draft || !intent || intent.state !== 'waiting' || node?.data.canvasExecution
      || node?.data.dshTurnState === 'running' || node?.data.dshTurnState === 'waiting') {
      pending.delete(key);
      if (intent?.state === 'dispatching' && !node?.data.canvasExecution && !node?.data.dshSessionId) {
        publish(projectId, nodeId, { state: 'error', error: '发送结果未确认，请核对原请求；不会自动重发。' });
      } else {
        publish(projectId, nodeId);
      }
      return;
    }
    const dispatchMode: BranchDispatchMode = intent.dispatchMode ?? 'branch';
    if (intent.version !== 1 || typeof intent.id !== 'string' || !intent.id || typeof intent.basis !== 'string'
      || !basisMatches(draft, intent.basis)) {
      throw new Error('等待期间草稿已变化，请取消等待并重新核对。');
    }
    if (dispatchMode === 'branch') {
      assertExampleReadyForDispatch(node!, draft);
    }
    const evaluation = evaluateQueueSources(draft, graph.nodes, dispatchMode);
    if (evaluation.status === 'revert') {
      await revertQueuedDraft(
        projectId,
        nodeId,
        intent.id,
        evaluation.revertReason ?? QUEUE_REVERT_REASONS.parentFailed,
        evaluation.deletedSourceIds,
      );
      return;
    }
    if (evaluation.status === 'waiting') {
      publish(projectId, nodeId, { state: 'waiting' });
      return;
    }

    // All upstream sources are ready. Guard against an empty draft edited while waiting.
    const draftText = (draft.branchDraftText ?? draft.question).trim();
    if (!draftText) {
      await revertQueuedDraft(projectId, nodeId, intent.id, QUEUE_REVERT_REASONS.emptyDraft, []);
      return;
    }

    if (dispatchMode === 'dsh') {
      // Native dsh turns execute on the active workbench project.
      if (!isActiveProject || active.readOnly || active.presentation || active.switchingProject) {
        publish(projectId, nodeId, { state: 'waiting' });
        return;
      }
      let claimedText = draftText;
      let claimedPreset: string | undefined;
      let claimedModel: string | undefined;
      let claimedReasoningEffort: string | undefined;
      const written = await updateCanvasProject(projectId, current => {
        const anchor = current.nodes.find(item => item.id === nodeId);
        const currentDraft = anchor?.data.questionDraft as BranchDraft | undefined;
        if (!anchor || !currentDraft || currentDraft.branchSendIntent?.id !== intent.id
          || currentDraft.branchSendIntent.state !== 'waiting' || anchor.data.canvasExecution
          || anchor.data.dshTurnState === 'running' || anchor.data.dshTurnState === 'waiting') return null;
        if (!basisMatches(currentDraft, intent.basis)) throw new Error('等待期间草稿已变化，请取消等待并重新核对。');
        const recheck = evaluateQueueSources(currentDraft, current.nodes, 'dsh');
        if (recheck.status !== 'ready') return null;
        const currentText = (currentDraft.branchDraftText ?? currentDraft.question).trim();
        if (!currentText) return null;
        const clean = stripTransientQueueFields(currentDraft);
        const next = prepareCanvasDraft({
          ...clean,
          nodes: current.nodes,
          edges: current.edges,
          now: new Date().toISOString(),
          baseDraft: clean,
          ...(clean.researchGoal ? { researchGoal: { ...clean.researchGoal, text: currentText } } : { branchQuestionText: currentText }),
        }) as BranchDraft;
        if (currentDraft.branchDraftText !== undefined) {
          next.branchDraftText = currentDraft.branchDraftText;
        }
        next.branchSendIntent = { ...intent, state: 'dispatching' };
        claimedText = currentText;
        claimedPreset = anchor.data.dshPreset ?? intent.dshOptions?.preset;
        claimedModel = anchor.data.dshModel ?? intent.dshOptions?.model;
        claimedReasoningEffort = anchor.data.dshReasoningEffort ?? intent.dshOptions?.reasoningEffort;
        return {
          ...current,
          nodes: current.nodes.map(item => item.id === nodeId
            ? { ...item, data: { ...item.data, question: next.question, questionDraft: next } }
            : item),
        };
      });
      if (!written) return;
      pending.delete(key);
      publish(projectId, nodeId, { state: 'sending' });
      try {
        await sendDshTurn(nodeId, claimedText, {
          ...(claimedPreset ? { preset: claimedPreset } : {}),
          ...(claimedModel ? { model: claimedModel } : {}),
          ...(claimedReasoningEffort ? { reasoningEffort: claimedReasoningEffort } : {}),
        });
        publish(projectId, nodeId);
      } catch (error) {
        const latestNode = useWorkbench.getState().nodes.find(item => item.id === nodeId);
        const stillDraft = latestNode?.data.questionDraft
          && latestNode.data.dshTurnState !== 'running'
          && latestNode.data.dshTurnState !== 'waiting';
        if (stillDraft) {
          await updateCanvasProject(projectId, current => {
            const anchor = current.nodes.find(item => item.id === nodeId);
            const currentDraft = anchor?.data.questionDraft as BranchDraft | undefined;
            if (!anchor || currentDraft?.branchSendIntent?.id !== intent.id
              || currentDraft.branchSendIntent.state !== 'dispatching') return null;
            const { branchSendIntent: _claimed, ...rest } = currentDraft;
            return {
              ...current,
              nodes: current.nodes.map(item => item.id === nodeId
                ? { ...item, data: { ...item.data, questionDraft: rest } }
                : item),
            };
          });
        }
        throw error;
      }
      return;
    }

    if (active.presentation || (isActiveProject && (active.readOnly || active.switchingProject))) {
      publish(projectId, nodeId, { state: 'waiting' });
      return;
    }

    let prepared: BranchDraft | undefined;
    const written = await updateCanvasProject(projectId, current => {
      const anchor = current.nodes.find(item => item.id === nodeId);
      const currentDraft = anchor?.data.questionDraft as BranchDraft | undefined;
      if (!currentDraft || currentDraft.branchSendIntent?.id !== intent.id
        || currentDraft.branchSendIntent.state !== 'waiting' || anchor?.data.canvasExecution) return null;
      assertExampleReadyForDispatch(anchor!, currentDraft);
      if (!basisMatches(currentDraft, intent.basis)) throw new Error('等待期间草稿已变化，请取消等待并重新核对。');
      const recheck = evaluateQueueSources(currentDraft, current.nodes, 'branch');
      if (recheck.status !== 'ready') return null;
      const clean = stripTransientQueueFields(currentDraft);
      const next = prepareCanvasDraft({ ...clean, nodes: current.nodes, edges: current.edges,
        now: new Date().toISOString(), baseDraft: clean }) as BranchDraft;
      if (currentDraft.branchDraftText !== undefined) {
        next.branchDraftText = currentDraft.branchDraftText;
      }
      next.branchSendIntent = { ...intent, state: 'dispatching' };
      const inspection = inspectCanvasDraft(next, { projectId, requestId: nodeId, nodes: current.nodes, edges: current.edges });
      if (inspection.reconciliation.length) throw new Error(inspection.reconciliation.join('\n'));
      prepared = next;
      return { ...current, nodes: current.nodes.map(item => item.id === nodeId
        ? { ...item, data: { ...item.data, question: next.question, questionDraft: next } } : item) };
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
      } else if (intent?.state === 'dispatching' && !node.data.canvasExecution && !node.data.dshSessionId && !running.has(key)) {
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
    if (!state.ready || state.source !== 'project' || !state.projectId || state.readOnly || state.presentation || state.switchingProject) return;
    if (!restored && !restoring) {
      restoring = true;
      void restoreBranchSendQueue().then(() => { restored = true; }).catch(() => { /* Active drafts remain visible; retry on the next state change. */ })
        .finally(() => { restoring = false; });
    }
    const activeWaitingKeys = new Set<string>();
    for (const node of state.nodes) {
      const intent = (node.data.questionDraft as BranchDraft | undefined)?.branchSendIntent;
      const key = executionKey(state.projectId, node.id);
      if (intent?.state === 'waiting' && !node.data.canvasExecution) {
        activeWaitingKeys.add(key);
        pending.set(key, { projectId: state.projectId, nodeId: node.id });
        publish(state.projectId, node.id, { state: 'waiting' });
      } else if (intent?.state === 'dispatching' && !node.data.canvasExecution && !node.data.dshSessionId && !running.has(key)) {
        publish(state.projectId, node.id, { state: 'error', error: '发送结果未确认，请核对原请求；不会自动重发。' });
      }
    }
    // Clear stale waiting state for nodes in the active project whose intent was reverted/removed or node deleted.
    const views = useBranchSendState.getState().views;
    for (const [key, entry] of [...pending.entries()]) {
      if (entry.projectId === state.projectId && !activeWaitingKeys.has(key)) {
        pending.delete(key);
        if (views[key]?.state === 'waiting') {
          publish(entry.projectId, entry.nodeId);
        }
      }
    }
    for (const [key, view] of Object.entries(views)) {
      if (view.state === 'waiting' && !activeWaitingKeys.has(key)) {
        const prefix = `${state.projectId}:`;
        if (key.startsWith(prefix)) {
          publish(state.projectId, key.slice(prefix.length));
        }
      }
    }
    schedule();
  };
  useWorkbench.subscribe(observe);
  useCanvasExecutions.subscribe(schedule);
  subscribeCanvasProjectWrites(schedule);
  observe();
}
