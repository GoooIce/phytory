import { create } from 'zustand';
import { subscribeCanvasProjectWrites, useWorkbench } from '../store.ts';
import {
  applyCanvasDraftCommand,
  canvasDraftVersionIssue,
  classifySourceStatus as classifySourceStatusPure,
  inspectCanvasDraft,
  prepareCanvasDraft,
  supportsBranchFollowUp,
  type BranchDispatchMode,
  type BranchSendIntent,
  type CanvasQuestionDraft,
  type SourceRunStatus,
} from './canvas-drafts.ts';
import { canvasExecutionReading, dispatchCanvasRequest, executionKey, useCanvasExecutions } from './canvas-execution.ts';
import { assertExampleReadyForDispatch } from './canvas-example-guard.ts';
import { QUEUE_REVERT_REASONS } from './canvas-delete-protection.ts';
import { inheritedCanvasWorkspace } from './canvas-workspace-selection.ts';
import { sendDshTurn } from './dsh-canvas-session.ts';
import type { MaterialsHost } from './materials/host.ts';
import { ReferenceSourceGateError } from './materials/reference-submission-gate.ts';
import { type WorkbenchNode } from './model.ts';
import { createDefaultTurnLifecyclePorts } from './thought-turn-adapters.ts';
import {
  isTurnTargetWritable,
  prepareThoughtTurnDispatch,
  reconcileAndGateReferenceSources,
  type PreparedThoughtTurn,
  type TurnLifecyclePorts,
} from './thought-turn-lifecycle.ts';
export { QUEUE_REVERT_REASONS } from './canvas-delete-protection.ts';

type BranchDraft = CanvasQuestionDraft & { branchParentNodeId?: string; branchSendIntent?: BranchSendIntent };
export type { SourceRunStatus } from './canvas-drafts.ts';
export type BranchSendView = { state: 'waiting' | 'sending' | 'error'; error?: string };
export const useBranchSendState = create<{ views: Record<string, BranchSendView> }>(() => ({ views: {} }));

export interface RequestBranchSendOptions {
  dispatchMode?: BranchDispatchMode;
  preset?: string;
  model?: string;
  reasoningEffort?: string;
  quickTaskId?: string | null;
  workspaceSignals?: readonly string[];
  materialsHost?: MaterialsHost;
  ports?: TurnLifecyclePorts;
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
  return classifySourceStatusPure(id, nodes, { isExecutionReading: canvasExecutionReading });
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
  const basePorts = options.ports ?? createDefaultTurnLifecyclePorts();
  const ports: TurnLifecyclePorts = options.materialsHost
    ? { ...basePorts, materials: options.materialsHost }
    : basePorts;
  if (!options.ports) {
    startBranchSendQueue();
  }
  const dispatchMode: BranchDispatchMode = options.dispatchMode ?? 'branch';
  const state = ports.graph.getActiveContext();
  const projectId = state.projectId;
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft as BranchDraft | undefined;
  if (!state.ready || !projectId || state.source !== 'project' || state.readOnly || state.presentation || state.switchingProject || state.projectRecovery !== null || !draft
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
  if (waiting) {
    const effectiveWorkspaceId = draft.workspaceId
      ?? inheritedCanvasWorkspace(projectId, draft.sourceNodeIds, state.nodes)
      ?? (state.phytoryWorkspaceId || undefined);
    await reconcileAndGateReferenceSources(
      {
        projectId,
        nodeId,
        sourceNodeIds: draft.sourceNodeIds,
        nodes: state.nodes,
        edges: state.edges,
        workspaceId: effectiveWorkspaceId,
      },
      ports,
    );
  }
  await ports.graph.persistActiveCanvas();
  const id = crypto.randomUUID();
  const normalizedQuickTaskId = typeof options.quickTaskId === 'string' && options.quickTaskId.trim()
    ? options.quickTaskId.trim()
    : undefined;
  const normalizedWorkspaceSignals = Array.isArray(options.workspaceSignals)
    ? options.workspaceSignals.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : [];
  const dshOptions = dispatchMode === 'dsh'
    ? {
      ...(options.preset ? { preset: options.preset } : node?.data.dshPreset ? { preset: node.data.dshPreset } : {}),
      ...(options.model ? { model: options.model } : node?.data.dshModel ? { model: node.data.dshModel } : {}),
      ...(options.reasoningEffort
        ? { reasoningEffort: options.reasoningEffort }
        : node?.data.dshReasoningEffort
          ? { reasoningEffort: node.data.dshReasoningEffort }
          : {}),
      ...(normalizedQuickTaskId ? { quickTaskId: normalizedQuickTaskId } : {}),
      ...(normalizedWorkspaceSignals.length > 0 ? { workspaceSignals: normalizedWorkspaceSignals } : {}),
    }
    : undefined;
  let stored = false;
  await ports.graph.updateProjectGraph(projectId, graph => {
    const current = graph.nodes.find(item => item.id === nodeId);
    const currentDraft = current?.data.questionDraft as BranchDraft | undefined;
    if (!current || current.data.archived || !currentDraft || current.data.canvasExecution || currentDraft.branchSendIntent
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
  pending.set(executionKey(projectId, nodeId), {
    projectId,
    nodeId,
    ...((options.ports || options.materialsHost) ? { ports } : {}),
  });
  if (waiting) { schedule(); return 'waiting'; }
  const outcome = await runOne(projectId, nodeId, ports);
  if (outcome?.gateError) throw outcome.gateError;
  const view = useBranchSendState.getState().views[executionKey(projectId, nodeId)];
  if (view?.state === 'error') throw new Error(view.error ?? '发送失败');
  return view?.state === 'waiting' ? 'waiting' : 'sent';
}

export async function cancelBranchSend(
  nodeId: string,
  options: { ports?: TurnLifecyclePorts } = {},
): Promise<void> {
  const ports = options.ports ?? createDefaultTurnLifecyclePorts();
  const state = ports.graph.getActiveContext();
  const projectId = state.projectId;
  const targetNode = state.nodes.find(item => item.id === nodeId);
  if (!state.ready || !projectId || state.source !== 'project' || state.readOnly || state.presentation || state.switchingProject || state.projectRecovery !== null || targetNode?.data.archived) {
    throw new Error('请回到原画布修改');
  }
  let removed = false;
  await ports.graph.updateProjectGraph(projectId, graph => {
    const node = graph.nodes.find(item => item.id === nodeId);
    const draft = node?.data.questionDraft as BranchDraft | undefined;
    if (!node || node.data.archived || !draft?.branchSendIntent || draft.branchSendIntent.state !== 'waiting' || node.data.canvasExecution) return null;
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
  ports: TurnLifecyclePorts = createDefaultTurnLifecyclePorts(),
): Promise<void> {
  await ports.graph.updateProjectGraph(projectId, current => {
    const result = applyCanvasDraftCommand(
      { projectId, nodes: current.nodes, edges: current.edges },
      {
        type: 'revert-queued-draft',
        nodeId,
        revertReason,
        deletedSourceIds,
        expectedIntentId: intentId,
      },
      { now: new Date().toISOString() },
    );
    if (result.noOp) return null;
    return {
      ...current,
      nodes: [...result.graph.nodes],
      edges: [...result.graph.edges],
    };
  });
  pending.delete(executionKey(projectId, nodeId));
  publish(projectId, nodeId);
}

type RunOutcome = { gateError?: ReferenceSourceGateError };
const pending = new Map<string, { projectId: string; nodeId: string; ports?: TurnLifecyclePorts }>();
const running = new Map<string, Promise<RunOutcome>>();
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
    for (const { projectId, nodeId, ports } of pending.values()) void runOne(projectId, nodeId, ports);
  });
}

function runOne(projectId: string, nodeId: string, ports?: TurnLifecyclePorts): Promise<RunOutcome> {
  const key = executionKey(projectId, nodeId);
  const existing = running.get(key);
  if (existing) { rerun.add(key); return existing; }
  const operation = executeWaiting(projectId, nodeId, ports).finally(() => {
    running.delete(key);
    if (rerun.delete(key) && pending.has(key)) schedule();
  });
  running.set(key, operation);
  return operation;
}

async function executeWaiting(
  projectId: string,
  nodeId: string,
  ports: TurnLifecyclePorts = createDefaultTurnLifecyclePorts(),
): Promise<RunOutcome> {
  const key = executionKey(projectId, nodeId);
  try {
    const active = ports.graph.getActiveContext();
    const isActiveProject = active.projectId === projectId && active.source === 'project';
    const graph = isActiveProject
      ? active : (await ports.graph.loadProjectGraph(projectId)).graph;
    const node = graph.nodes.find(item => item.id === nodeId);
    const draft = node?.data.questionDraft as BranchDraft | undefined;
    const intent = draft?.branchSendIntent;
    if (!draft || !intent || intent.state !== 'waiting' || node?.data.archived || node?.data.canvasExecution
      || node?.data.dshTurnState === 'running' || node?.data.dshTurnState === 'waiting') {
      pending.delete(key);
      if (intent?.state === 'dispatching' && !node?.data.archived && !node?.data.canvasExecution && !node?.data.dshSessionId) {
        publish(projectId, nodeId, { state: 'error', error: '发送结果未确认，请核对原请求；不会自动重发。' });
      } else {
        publish(projectId, nodeId);
      }
      return {};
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
        ports,
      );
      return {};
    }
    if (evaluation.status === 'waiting') {
      publish(projectId, nodeId, { state: 'waiting' });
      return {};
    }

    // All upstream sources are ready. Guard against an empty draft edited while waiting.
    const draftText = (draft.branchDraftText ?? draft.question).trim();
    if (!draftText) {
      await revertQueuedDraft(projectId, nodeId, intent.id, QUEUE_REVERT_REASONS.emptyDraft, [], ports);
      return {};
    }

    if (dispatchMode === 'dsh') {
      // Native dsh turns execute on the active workbench project.
      if (!isActiveProject || !isTurnTargetWritable(active, projectId, nodeId)) {
        publish(projectId, nodeId, { state: 'waiting' });
        return {};
      }
      let preprepared: PreparedThoughtTurn;
      try {
        preprepared = await prepareThoughtTurnDispatch(
          {
            track: 'dsh',
            projectId,
            nodeId,
            rawQuestion: draftText,
            sourceNodeIds: draft.sourceNodeIds,
            nodes: graph.nodes,
            edges: graph.edges,
            draft,
            workspaceId: draft.workspaceId,
            preset: node!.data.dshPreset ?? intent.dshOptions?.preset,
            model: node!.data.dshModel ?? intent.dshOptions?.model,
            reasoningEffort: node!.data.dshReasoningEffort ?? intent.dshOptions?.reasoningEffort,
          },
          ports,
        );
      } catch (prepErr) {
        if (prepErr instanceof ReferenceSourceGateError) {
          await revertQueuedDraft(projectId, nodeId, intent.id, prepErr.message, [], ports);
          return { gateError: prepErr };
        }
        throw prepErr;
      }
      let claimedText = draftText;
      let claimedPreset: string | undefined;
      let claimedModel: string | undefined;
      let claimedReasoningEffort: string | undefined;
      const written = await ports.graph.updateProjectGraph(projectId, current => {
        const anchor = current.nodes.find(item => item.id === nodeId);
        const currentDraft = anchor?.data.questionDraft as BranchDraft | undefined;
        if (!anchor || anchor.data.archived || !currentDraft || currentDraft.branchSendIntent?.id !== intent.id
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
      if (!written) return {};
      pending.delete(key);
      publish(projectId, nodeId, { state: 'sending' });
      try {
        await sendDshTurn(nodeId, claimedText, {
          ...(claimedPreset ? { preset: claimedPreset } : {}),
          ...(claimedModel ? { model: claimedModel } : {}),
          ...(claimedReasoningEffort ? { reasoningEffort: claimedReasoningEffort } : {}),
          ...(intent.dshOptions?.quickTaskId ? { quickTaskId: intent.dshOptions.quickTaskId } : {}),
          ...(intent.dshOptions?.workspaceSignals?.length ? { workspaceSignals: intent.dshOptions.workspaceSignals } : {}),
          ports,
          ...(claimedText === draftText
            ? { preprepared }
            : { preReconciledReferences: preprepared.reconciledReferences }),
        });
        publish(projectId, nodeId);
      } catch (error) {
        const latestCtx = ports.graph.getActiveContext();
        const latestNode = latestCtx.projectId === projectId
          ? latestCtx.nodes.find(item => item.id === nodeId)
          : undefined;
        const stillDraft = latestNode?.data.questionDraft
          && latestNode.data.dshTurnState !== 'running'
          && latestNode.data.dshTurnState !== 'waiting';
        if (stillDraft) {
          await ports.graph.updateProjectGraph(projectId, current => {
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
      return {};
    }

    if (active.presentation || active.projectRecovery !== null || (isActiveProject && (!active.ready || active.readOnly || active.switchingProject))) {
      publish(projectId, nodeId, { state: 'waiting' });
      return {};
    }

    const preClean = stripTransientQueueFields(draft);
    const candidateDraft = prepareCanvasDraft({
      ...preClean,
      nodes: graph.nodes,
      edges: graph.edges,
      now: new Date().toISOString(),
      baseDraft: preClean,
    }) as BranchDraft;
    if (draft.branchDraftText !== undefined) {
      candidateDraft.branchDraftText = draft.branchDraftText;
    }
    const preInspection = inspectCanvasDraft(candidateDraft, { projectId, requestId: nodeId, nodes: graph.nodes, edges: graph.edges });
    if (preInspection.reconciliation.length) throw new Error(preInspection.reconciliation.join('\n'));
    const candidateMaterialIds = preInspection.compilation.sources.filter(src => src.layer === 'material').map(src => src.nodeId);
    const candidateMaterialNodes = graph.nodes.filter(item => candidateMaterialIds.includes(item.id));
    let prepreparedStructured: PreparedThoughtTurn;
    try {
      prepreparedStructured = await prepareThoughtTurnDispatch(
        {
          track: 'structured',
          projectId,
          nodeId,
          rawQuestion: candidateDraft.contextText,
          sourceNodeIds: candidateDraft.sourceNodeIds,
          nodes: graph.nodes,
          edges: graph.edges,
          otherProject: !isActiveProject,
          draft: candidateDraft,
          workspaceId: candidateDraft.workspaceId,
          compiledSourceIds: preInspection.compilation.sources.map(src => src.nodeId),
          initialMaterialSnapshot: candidateMaterialNodes,
        },
        ports,
      );
    } catch (prepErr) {
      if (prepErr instanceof ReferenceSourceGateError) {
        await revertQueuedDraft(projectId, nodeId, intent.id, prepErr.message, [], ports);
        return { gateError: prepErr };
      }
      throw prepErr;
    }

    let prepared: BranchDraft | undefined;
    const written = await ports.graph.updateProjectGraph(projectId, current => {
      const anchor = current.nodes.find(item => item.id === nodeId);
      const currentDraft = anchor?.data.questionDraft as BranchDraft | undefined;
      if (!anchor || anchor.data.archived || !currentDraft || currentDraft.branchSendIntent?.id !== intent.id
        || currentDraft.branchSendIntent.state !== 'waiting' || anchor.data.canvasExecution) return null;
      assertExampleReadyForDispatch(anchor, currentDraft);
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
    if (!written || !prepared) return {};
    pending.delete(key);
    publish(projectId, nodeId, { state: 'sending' });
    try {
      await dispatchCanvasRequest(nodeId, prepared.contextText, prepared, projectId, {
        ports,
        ...(prepared.contextText === candidateDraft.contextText
          ? { preprepared: prepreparedStructured }
          : { preReconciledReferences: prepreparedStructured.reconciledReferences }),
      });
    } catch (error) {
      // A thrown preflight may also report an existing in-memory job. Only
      // release the claim when both live and durable receipts prove no attempt.
      let noAttempt = false;
      try { noAttempt = !useCanvasExecutions.getState().views[key]?.execution
        && !ports.graph.listExecutionJournal().some(entry => entry.projectId === projectId && entry.nodeId === nodeId); }
      catch { /* An unreadable journal is ambiguous, never permission to resend. */ }
      if (noAttempt) await ports.graph.updateProjectGraph(projectId, current => {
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
  return {};
}

export async function runQueuedBranchSendForTest(
  projectId: string,
  nodeId: string,
  ports?: TurnLifecyclePorts,
): Promise<void> {
  await executeWaiting(projectId, nodeId, ports);
}

/** Restore only explicit waiting intents. A claimed intent is never replayed. */
export async function restoreBranchSendQueue(
  ports: TurnLifecyclePorts = createDefaultTurnLifecyclePorts(),
): Promise<void> {
  const { projects } = await ports.graph.readProjectCatalog({ strict: true });
  for (const project of projects) {
    const active = ports.graph.getActiveContext();
    const loaded = active.source === 'project' && active.projectId === project.id
      ? { graph: active, error: null } : await ports.graph.loadProjectGraph(project.id, project.name);
    if (loaded.error || loaded.graph.source !== 'project') continue;
    for (const node of loaded.graph.nodes) {
      const intent = (node.data.questionDraft as BranchDraft | undefined)?.branchSendIntent;
      const key = executionKey(project.id, node.id);
      if (intent?.state === 'waiting' && !node.data.canvasExecution) {
        pending.set(key, { projectId: project.id, nodeId: node.id, ports });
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
    if (!state.ready || state.source !== 'project' || !state.projectId || state.readOnly || state.presentation || state.switchingProject || state.projectRecovery !== null) return;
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
