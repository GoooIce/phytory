import {
  LocalRedactionGateError,
  assertRedactionGateConfirmed,
  evaluateLocalRedactionGate,
} from '../../../../packages/workbench-protocols/src/local-redaction-gate.mjs';
import { subscribeCanvasProjectWrites, useWorkbench } from '../../store.ts';
import { QUEUE_REVERT_REASONS } from '../canvas-delete-protection.ts';
import {
  applyCanvasDraftCommand,
  canvasDraftVersionIssue,
  classifySourceStatus as classifySourceStatusPure,
  computeConfirmedRedactionTextHash,
  inspectCanvasDraft,
  prepareCanvasDraft,
  supportsBranchFollowUp,
  type BranchDispatchMode,
  type BranchSendIntent,
  type CanvasQuestionDraft,
  type PersistedBranchRedactionGate,
  type SourceRunStatus,
} from '../canvas-drafts.ts';
import { assertExampleReadyForDispatch } from '../canvas-example-guard.ts';
import { inheritedCanvasWorkspace } from '../canvas-workspace-selection.ts';
import { quickTaskRequiresRedactionGate } from '../host-turn-runtime.ts';
import { ReferenceSourceGateError } from '../materials/reference-submission-gate.ts';
import type { WorkbenchNode } from '../model.ts';
import { createDefaultTurnLifecyclePorts, snapshotWorkbenchContext } from './adapters.ts';
import { executeDshTurnInternal } from './dsh-track.ts';
import {
  collectCanvasWiredRedactionSources,
  prepareThoughtTurnInternal,
  reconcileAndGateReferenceSources,
} from './prepare.ts';
import {
  evictStaleBranchSendWaitingViews,
  executionKey,
  publishBranchSendView,
  useBranchSendState,
  useCanvasExecutions,
} from './state.ts';
import {
  canvasExecutionReading,
  executeStructuredTurnInternal,
} from './structured-track.ts';
import {
  DEFAULT_DSH_PRESET,
  isTurnContextWritable,
  isTurnTargetWritable,
  type CanvasRedactionGateOptions,
  type PreparedThoughtTurn,
  type QueueSourceEvaluation,
  type RequestBranchSendOptions,
  type TurnLifecyclePorts,
} from './types.ts';

export { QUEUE_REVERT_REASONS };
export type { SourceRunStatus };

type BranchDraft = CanvasQuestionDraft & { branchParentNodeId?: string; branchSendIntent?: BranchSendIntent };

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

  const failedExtra = extraEntries.find(
    entry => entry.status === 'deleted' || entry.status === 'cancelled' || entry.status === 'failed',
  );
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
  if (!isTurnContextWritable(state) || !projectId || !draft
    || node?.data.archived || node?.data.canvasExecution
    || node?.data.dshTurnState === 'running' || node?.data.dshTurnState === 'waiting') {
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

  const effectivePreset = (
    options.preset
    ?? node?.data.dshPreset
    ?? state.agentPreset
    ?? DEFAULT_DSH_PRESET
  ).trim() || DEFAULT_DSH_PRESET;
  const effectiveRedactionRequired = Boolean(
    options.redactionGate?.required
    || quickTaskRequiresRedactionGate(effectivePreset, options.quickTaskId),
  );
  // Fail closed BEFORE gating reference sources or persisting a waiting intent (ADR-0022).
  assertRedactionGateConfirmed({
    required: effectiveRedactionRequired,
    confirmed: options.redactionGate?.confirmed === true,
    attachments: [],
  });

  const confirmedDraftText = (draft.branchDraftText ?? draft.question).trim();
  let blockedSourceNodeIds: string[] = [];
  if (effectiveRedactionRequired) {
    const wiredSources = collectCanvasWiredRedactionSources(state.nodes, state.edges, draft.sourceNodeIds, nodeId);
    const detected = evaluateLocalRedactionGate({
      text: confirmedDraftText,
      workspacePath: options.redactionGate?.workspacePath,
      wiredSources,
      extraTerms: options.redactionGate?.extraTerms,
    });
    blockedSourceNodeIds = [
      ...new Set([
        ...(options.redactionGate?.blockedSourceNodeIds ?? []),
        ...detected.blockedSourceNodeIds,
      ]),
    ];
  }
  const blockedSourceSet = new Set(blockedSourceNodeIds);
  const confirmedTextHash = effectiveRedactionRequired
    ? computeConfirmedRedactionTextHash(confirmedDraftText)
    : undefined;
  const persistedRedactionGate: PersistedBranchRedactionGate | undefined = effectiveRedactionRequired && confirmedTextHash
    ? {
      required: true,
      confirmed: true,
      confirmedTextHash,
      ...(blockedSourceNodeIds.length > 0 ? { blockedSourceNodeIds } : {}),
    }
    : undefined;
  const normalizedInMemoryRedactionGate: CanvasRedactionGateOptions | undefined = effectiveRedactionRequired
    ? {
      required: true,
      confirmed: true,
      ...(confirmedTextHash ? { confirmedTextHash } : {}),
      ...(blockedSourceNodeIds.length > 0 ? { blockedSourceNodeIds } : {}),
      ...(options.redactionGate?.extraTerms?.length ? { extraTerms: [...options.redactionGate.extraTerms] } : {}),
      ...(options.redactionGate?.workspacePath ? { workspacePath: options.redactionGate.workspacePath } : {}),
    }
    : undefined;

  const waiting = evaluation.status === 'waiting';
  if (waiting) {
    const gatedSourceNodeIds = blockedSourceSet.size > 0
      ? draft.sourceNodeIds.filter(sid => !blockedSourceSet.has(sid))
      : draft.sourceNodeIds;
    const gatedEdges = blockedSourceSet.size > 0
      ? state.edges.filter(edge => !(edge.target === nodeId && blockedSourceSet.has(edge.source)))
      : state.edges;
    const effectiveWorkspaceId = draft.workspaceId
      ?? inheritedCanvasWorkspace(projectId, draft.sourceNodeIds, state.nodes)
      ?? (state.phytoryWorkspaceId || undefined);
    await reconcileAndGateReferenceSources(
      {
        projectId,
        nodeId,
        sourceNodeIds: gatedSourceNodeIds,
        nodes: state.nodes,
        edges: gatedEdges,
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
    : (normalizedQuickTaskId || normalizedWorkspaceSignals.length > 0)
      ? {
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
      ...(persistedRedactionGate ? { redactionGate: persistedRedactionGate } : {}),
    };
    stored = true;
    return {
      ...graph,
      nodes: graph.nodes.map(item => (item.id !== nodeId ? item : {
        ...item,
        data: { ...item.data, questionDraft: { ...cleanDraft, branchSendIntent: nextIntent } },
      })),
    };
  });
  if (!stored) throw new Error('草稿已变化，请重新发送');
  publishBranchSendView(projectId, nodeId, { state: 'waiting' });
  pending.set(executionKey(projectId, nodeId), {
    projectId,
    nodeId,
    ...((options.ports || options.materialsHost) ? { ports } : {}),
    ...(normalizedInMemoryRedactionGate ? { redactionGate: normalizedInMemoryRedactionGate } : {}),
  });
  if (waiting) {
    schedule();
    return 'waiting';
  }
  const outcome = await runOne(projectId, nodeId, ports);
  if (outcome?.redactionError) throw outcome.redactionError;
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
  if (!isTurnContextWritable(state) || !projectId || targetNode?.data.archived) {
    throw new Error('请回到原画布修改');
  }
  let removed = false;
  await ports.graph.updateProjectGraph(projectId, graph => {
    const node = graph.nodes.find(item => item.id === nodeId);
    const draft = node?.data.questionDraft as BranchDraft | undefined;
    if (!node || node.data.archived || !draft?.branchSendIntent || draft.branchSendIntent.state !== 'waiting' || node.data.canvasExecution) {
      return null;
    }
    const { branchSendIntent: _intent, ...rest } = draft;
    removed = true;
    return {
      ...graph,
      nodes: graph.nodes.map(item => (item.id === nodeId ? { ...item, data: { ...item.data, questionDraft: rest } } : item)),
    };
  });
  if (!removed) throw new Error('发送已开始或等待已取消，无法修改这次发送');
  pending.delete(executionKey(projectId, nodeId));
  publishBranchSendView(projectId, nodeId);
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
  publishBranchSendView(projectId, nodeId);
}

async function releaseDispatchingClaim(
  projectId: string,
  nodeId: string,
  intentId: string,
  ports: TurnLifecyclePorts,
  requireNoExecution: boolean,
): Promise<void> {
  await ports.graph.updateProjectGraph(projectId, current => {
    const anchor = current.nodes.find(item => item.id === nodeId);
    const currentDraft = anchor?.data.questionDraft as BranchDraft | undefined;
    if (!anchor || (requireNoExecution && anchor.data.canvasExecution)
      || currentDraft?.branchSendIntent?.id !== intentId
      || currentDraft.branchSendIntent.state !== 'dispatching') {
      return null;
    }
    const { branchSendIntent: _claimed, ...rest } = currentDraft;
    return {
      ...current,
      nodes: current.nodes.map(item => (item.id === nodeId
        ? { ...item, data: { ...item.data, questionDraft: rest } }
        : item)),
    };
  });
}

type RunOutcome = { gateError?: ReferenceSourceGateError; redactionError?: LocalRedactionGateError };
const pending = new Map<string, {
  projectId: string;
  nodeId: string;
  ports?: TurnLifecyclePorts;
  redactionGate?: CanvasRedactionGateOptions;
}>();

function restoreRedactionGateFromIntent(
  intent: BranchSendIntent | undefined,
  existingInMemory?: CanvasRedactionGateOptions,
): CanvasRedactionGateOptions | undefined {
  const persisted = intent?.redactionGate;
  if (!persisted) return existingInMemory;
  const blockedSourceNodeIds = Array.from(
    new Set([
      ...(persisted.blockedSourceNodeIds ?? []),
      ...(existingInMemory?.blockedSourceNodeIds ?? []),
    ]),
  );
  return {
    required: persisted.required,
    confirmed: persisted.confirmed && existingInMemory?.confirmed !== false,
    confirmedTextHash: persisted.confirmedTextHash,
    ...(blockedSourceNodeIds.length > 0 ? { blockedSourceNodeIds } : {}),
    ...(existingInMemory?.extraTerms?.length ? { extraTerms: [...existingInMemory.extraTerms] } : {}),
    ...(existingInMemory?.workspacePath ? { workspacePath: existingInMemory.workspacePath } : {}),
  };
}

function resolveQueuedRedactionGate({
  intent,
  pendingRedactionGate,
  draftText,
  effectivePreset,
}: {
  intent: BranchSendIntent;
  pendingRedactionGate?: CanvasRedactionGateOptions;
  draftText: string;
  effectivePreset: string;
}): { required: false } | { required: true; valid: false } | { required: true; valid: true; gate: CanvasRedactionGateOptions; expectedHash?: string } {
  const merged = restoreRedactionGateFromIntent(intent, pendingRedactionGate);
  const required = Boolean(
    merged?.required
    || quickTaskRequiresRedactionGate(effectivePreset, intent.dshOptions?.quickTaskId),
  );
  if (!required) {
    return { required: false };
  }
  if (!merged || merged.confirmed !== true) {
    return { required: true, valid: false };
  }
  const expectedHash = intent.redactionGate?.confirmedTextHash ?? merged.confirmedTextHash;
  if (expectedHash && computeConfirmedRedactionTextHash(draftText) !== expectedHash) {
    return { required: true, valid: false };
  }
  if (intent.redactionGate && intent.redactionGate.confirmed !== true) {
    return { required: true, valid: false };
  }
  return {
    required: true,
    valid: true,
    gate: {
      required: true,
      confirmed: true,
      ...(expectedHash ? { confirmedTextHash: expectedHash } : {}),
      ...(merged.blockedSourceNodeIds?.length ? { blockedSourceNodeIds: [...merged.blockedSourceNodeIds] } : {}),
      ...(merged.extraTerms?.length ? { extraTerms: [...merged.extraTerms] } : {}),
      ...(merged.workspacePath ? { workspacePath: merged.workspacePath } : {}),
    },
    ...(expectedHash ? { expectedHash } : {}),
  };
}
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

/**
 * Unified prepare -> claim -> dispatch -> guarded rollback pipeline shared by
 * both `dsh` and `branch` (structured) queued follow-ups.
 */
async function claimAndDispatchQueuedTurn<TClaim>(config: {
  projectId: string;
  nodeId: string;
  key: string;
  intent: BranchSendIntent;
  ports: TurnLifecyclePorts;
  prepare: () => Promise<PreparedThoughtTurn>;
  claim: () => Promise<TClaim | null>;
  dispatch: (claimed: TClaim, prepared: PreparedThoughtTurn) => Promise<void>;
  canRollbackClaim: () => boolean;
  requireNoExecutionOnRollback: boolean;
  afterSuccess: () => void;
}): Promise<RunOutcome> {
  const { projectId, nodeId, key, intent, ports } = config;
  let prepared: PreparedThoughtTurn;
  try {
    prepared = await config.prepare();
  } catch (prepErr) {
    if (prepErr instanceof ReferenceSourceGateError) {
      await revertQueuedDraft(projectId, nodeId, intent.id, prepErr.message, [], ports);
      return { gateError: prepErr };
    }
    throw prepErr;
  }

  const claimed = await config.claim();
  if (!claimed) return {};

  pending.delete(key);
  publishBranchSendView(projectId, nodeId, { state: 'sending' });
  try {
    await config.dispatch(claimed, prepared);
  } catch (error) {
    if (config.canRollbackClaim()) {
      await releaseDispatchingClaim(projectId, nodeId, intent.id, ports, config.requireNoExecutionOnRollback);
    }
    throw error;
  }
  config.afterSuccess();
  return {};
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
      ? active
      : (await ports.graph.loadProjectGraph(projectId)).graph;
    const node = graph.nodes.find(item => item.id === nodeId);
    const draft = node?.data.questionDraft as BranchDraft | undefined;
    const intent = draft?.branchSendIntent;
    if (!draft || !intent || intent.state !== 'waiting' || node?.data.archived || node?.data.canvasExecution
      || node?.data.dshTurnState === 'running' || node?.data.dshTurnState === 'waiting') {
      pending.delete(key);
      if (intent?.state === 'dispatching' && !node?.data.archived && !node?.data.canvasExecution && !node?.data.dshSessionId) {
        publishBranchSendView(projectId, nodeId, { state: 'error', error: '发送结果未确认，请核对原请求；不会自动重发。' });
      } else {
        publishBranchSendView(projectId, nodeId);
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
      publishBranchSendView(projectId, nodeId, { state: 'waiting' });
      return {};
    }

    // All upstream sources are ready. Guard against an empty draft edited while waiting.
    const draftText = (draft.branchDraftText ?? draft.question).trim();
    if (!draftText) {
      await revertQueuedDraft(projectId, nodeId, intent.id, QUEUE_REVERT_REASONS.emptyDraft, [], ports);
      return {};
    }

    const pendingEntry = pending.get(key);
    const effectivePreset = (
      node!.data.dshPreset
      ?? intent.dshOptions?.preset
      ?? active.agentPreset
      ?? DEFAULT_DSH_PRESET
    ).trim() || DEFAULT_DSH_PRESET;
    const redactionCheck = resolveQueuedRedactionGate({
      intent,
      pendingRedactionGate: pendingEntry?.redactionGate,
      draftText,
      effectivePreset,
    });
    if (redactionCheck.required && !redactionCheck.valid) {
      await revertQueuedDraft(projectId, nodeId, intent.id, QUEUE_REVERT_REASONS.redactionReconfirmRequired, [], ports);
      return {
        redactionError: new LocalRedactionGateError(
          'LOCAL_REDACTION_GATE_UNCONFIRMED',
          QUEUE_REVERT_REASONS.redactionReconfirmRequired,
        ),
      };
    }
    const queuedRedactionGate = redactionCheck.required ? redactionCheck.gate : undefined;
    const queuedExpectedTextHash = redactionCheck.required ? redactionCheck.expectedHash : undefined;

    if (dispatchMode === 'dsh') {
      // Native dsh turns execute on the active workbench project.
      if (!isActiveProject || !isTurnTargetWritable(active, projectId, nodeId)) {
        publishBranchSendView(projectId, nodeId, { state: 'waiting' });
        return {};
      }
      const excludeSourceNodeIds = queuedRedactionGate?.confirmed && queuedRedactionGate.blockedSourceNodeIds?.length
        ? queuedRedactionGate.blockedSourceNodeIds
        : undefined;
      return await claimAndDispatchQueuedTurn<{
        text: string;
        preset?: string;
        model?: string;
        reasoningEffort?: string;
      }>({
        projectId,
        nodeId,
        key,
        intent,
        ports,
        prepare: () => prepareThoughtTurnInternal(
          {
            track: 'dsh',
            projectId,
            nodeId,
            rawQuestion: draftText,
            sourceNodeIds: draft.sourceNodeIds,
            ...(excludeSourceNodeIds ? { excludeSourceNodeIds } : {}),
            nodes: graph.nodes,
            edges: graph.edges,
            draft,
            workspaceId: draft.workspaceId,
            preset: node!.data.dshPreset ?? intent.dshOptions?.preset,
            model: node!.data.dshModel ?? intent.dshOptions?.model,
            reasoningEffort: node!.data.dshReasoningEffort ?? intent.dshOptions?.reasoningEffort,
          },
          ports,
        ),
        claim: async () => {
          let claimed: { text: string; preset?: string; model?: string; reasoningEffort?: string } | null = null;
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
            if (queuedExpectedTextHash && computeConfirmedRedactionTextHash(currentText) !== queuedExpectedTextHash) {
              throw new LocalRedactionGateError(
                'LOCAL_REDACTION_GATE_UNCONFIRMED',
                QUEUE_REVERT_REASONS.redactionReconfirmRequired,
              );
            }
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
            claimed = {
              text: currentText,
              preset: anchor.data.dshPreset ?? intent.dshOptions?.preset,
              model: anchor.data.dshModel ?? intent.dshOptions?.model,
              reasoningEffort: anchor.data.dshReasoningEffort ?? intent.dshOptions?.reasoningEffort,
            };
            return {
              ...current,
              nodes: current.nodes.map(item => (item.id === nodeId
                ? { ...item, data: { ...item.data, question: next.question, questionDraft: next } }
                : item)),
            };
          });
          return written ? claimed : null;
        },
        dispatch: (claimed, prepared) => executeDshTurnInternal(
          nodeId,
          claimed.text,
          {
            ...(claimed.preset ? { preset: claimed.preset } : {}),
            ...(claimed.model ? { model: claimed.model } : {}),
            ...(claimed.reasoningEffort ? { reasoningEffort: claimed.reasoningEffort } : {}),
            ...(intent.dshOptions?.quickTaskId ? { quickTaskId: intent.dshOptions.quickTaskId } : {}),
            ...(intent.dshOptions?.workspaceSignals?.length ? { workspaceSignals: intent.dshOptions.workspaceSignals } : {}),
            ...(queuedRedactionGate ? { redactionGate: queuedRedactionGate } : {}),
            ports,
          },
          claimed.text === draftText
            ? { prepared }
            : { reconciledReferences: prepared.reconciledReferences },
        ),
        canRollbackClaim: () => {
          const latestCtx = ports.graph.getActiveContext();
          const latestNode = latestCtx.projectId === projectId
            ? latestCtx.nodes.find(item => item.id === nodeId)
            : undefined;
          return Boolean(
            latestNode?.data.questionDraft
            && latestNode.data.dshTurnState !== 'running'
            && latestNode.data.dshTurnState !== 'waiting',
          );
        },
        requireNoExecutionOnRollback: false,
        afterSuccess: () => {
          publishBranchSendView(projectId, nodeId);
        },
      });
    }

    if (active.presentation || active.projectRecovery !== null || (isActiveProject && (!active.ready || active.readOnly || active.switchingProject))) {
      publishBranchSendView(projectId, nodeId, { state: 'waiting' });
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
    const branchExcludeIds = queuedRedactionGate?.confirmed && queuedRedactionGate.blockedSourceNodeIds?.length
      ? queuedRedactionGate.blockedSourceNodeIds
      : [];
    const branchExcludeSet = new Set(branchExcludeIds);
    const candidateMaterialIds = preInspection.compilation.sources
      .filter(src => src.layer === 'material' && !branchExcludeSet.has(src.nodeId))
      .map(src => src.nodeId);
    const candidateMaterialNodes = graph.nodes.filter(item => candidateMaterialIds.includes(item.id));

    return await claimAndDispatchQueuedTurn<BranchDraft>({
      projectId,
      nodeId,
      key,
      intent,
      ports,
      prepare: () => prepareThoughtTurnInternal(
        {
          track: 'structured',
          projectId,
          nodeId,
          rawQuestion: candidateDraft.contextText,
          sourceNodeIds: candidateDraft.sourceNodeIds,
          ...(branchExcludeIds.length > 0 ? { excludeSourceNodeIds: branchExcludeIds } : {}),
          nodes: graph.nodes,
          edges: graph.edges,
          otherProject: !isActiveProject,
          draft: candidateDraft,
          workspaceId: candidateDraft.workspaceId,
          compiledSourceIds: preInspection.compilation.sources
            .map(src => src.nodeId)
            .filter(id => !branchExcludeSet.has(id)),
          initialMaterialSnapshot: candidateMaterialNodes,
        },
        ports,
      ),
      claim: async () => {
        let preparedDraft: BranchDraft | null = null;
        const written = await ports.graph.updateProjectGraph(projectId, current => {
          const anchor = current.nodes.find(item => item.id === nodeId);
          const currentDraft = anchor?.data.questionDraft as BranchDraft | undefined;
          if (!anchor || anchor.data.archived || !currentDraft || currentDraft.branchSendIntent?.id !== intent.id
            || currentDraft.branchSendIntent.state !== 'waiting' || anchor.data.canvasExecution) return null;
          assertExampleReadyForDispatch(anchor, currentDraft);
          if (!basisMatches(currentDraft, intent.basis)) throw new Error('等待期间草稿已变化，请取消等待并重新核对。');
          const recheck = evaluateQueueSources(currentDraft, current.nodes, 'branch');
          if (recheck.status !== 'ready') return null;
          const currentText = (currentDraft.branchDraftText ?? currentDraft.question).trim();
          if (queuedExpectedTextHash && computeConfirmedRedactionTextHash(currentText) !== queuedExpectedTextHash) {
            throw new LocalRedactionGateError(
              'LOCAL_REDACTION_GATE_UNCONFIRMED',
              QUEUE_REVERT_REASONS.redactionReconfirmRequired,
            );
          }
          const clean = stripTransientQueueFields(currentDraft);
          const next = prepareCanvasDraft({
            ...clean,
            nodes: current.nodes,
            edges: current.edges,
            now: new Date().toISOString(),
            baseDraft: clean,
          }) as BranchDraft;
          if (currentDraft.branchDraftText !== undefined) {
            next.branchDraftText = currentDraft.branchDraftText;
          }
          next.branchSendIntent = { ...intent, state: 'dispatching' };
          const inspection = inspectCanvasDraft(next, { projectId, requestId: nodeId, nodes: current.nodes, edges: current.edges });
          if (inspection.reconciliation.length) throw new Error(inspection.reconciliation.join('\n'));
          preparedDraft = next;
          return {
            ...current,
            nodes: current.nodes.map(item => (item.id === nodeId
              ? { ...item, data: { ...item.data, question: next.question, questionDraft: next } }
              : item)),
          };
        });
        return written ? preparedDraft : null;
      },
      dispatch: (claimedDraft, prepared) => executeStructuredTurnInternal(
        nodeId,
        claimedDraft.contextText,
        claimedDraft,
        projectId,
        {
          ports,
          ...(intent.dshOptions?.quickTaskId ? { quickTaskId: intent.dshOptions.quickTaskId } : {}),
          ...(queuedRedactionGate ? { redactionGate: queuedRedactionGate } : {}),
        },
        claimedDraft.contextText === candidateDraft.contextText
          ? { prepared }
          : { reconciledReferences: prepared.reconciledReferences },
      ),
      canRollbackClaim: () => {
        // A thrown preflight may also report an existing in-memory job. Only
        // release the claim when both live and durable receipts prove no attempt.
        try {
          return !useCanvasExecutions.getState().views[key]?.execution
            && !ports.graph.listExecutionJournal().some(entry => entry.projectId === projectId && entry.nodeId === nodeId);
        } catch {
          // An unreadable journal is ambiguous, never permission to resend.
          return false;
        }
      },
      requireNoExecutionOnRollback: true,
      afterSuccess: () => {
        const execution = useCanvasExecutions.getState().views[key]?.execution;
        if (!execution || execution.delivery === 'unknown' || execution.delivery === 'rejected') {
          publishBranchSendView(projectId, nodeId, {
            state: 'error',
            error: execution?.error ?? '送达未确认，请核对原请求；不会自动重发。',
          });
        } else {
          publishBranchSendView(projectId, nodeId);
        }
      },
    });
  } catch (error) {
    pending.delete(key);
    publishBranchSendView(projectId, nodeId, { state: 'error', error: error instanceof Error ? error.message : String(error) });
  }
  return {};
}

/** Deterministically drain one queued follow-up turn (used by behavioral tests and explicit triggers). */
export async function drainQueuedCanvasTurn(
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
      ? { graph: active, error: null }
      : await ports.graph.loadProjectGraph(project.id, project.name);
    if (loaded.error || loaded.graph.source !== 'project') continue;
    for (const node of loaded.graph.nodes) {
      const intent = (node.data.questionDraft as BranchDraft | undefined)?.branchSendIntent;
      const key = executionKey(project.id, node.id);
      if (intent?.state === 'waiting' && !node.data.canvasExecution) {
        const existingPending = pending.get(key);
        const restoredRedactionGate = restoreRedactionGateFromIntent(intent, existingPending?.redactionGate);
        pending.set(key, {
          projectId: project.id,
          nodeId: node.id,
          ports,
          ...(restoredRedactionGate ? { redactionGate: restoredRedactionGate } : {}),
        });
        publishBranchSendView(project.id, node.id, { state: 'waiting' });
      } else if (intent?.state === 'dispatching' && !node.data.canvasExecution && !node.data.dshSessionId && !running.has(key)) {
        publishBranchSendView(project.id, node.id, { state: 'error', error: '发送结果未确认，请核对原请求；不会自动重发。' });
      }
    }
  }
  schedule();
}

export function startBranchSendQueue(): void {
  if (started) return;
  started = true;
  const observe = () => {
    const ctx = snapshotWorkbenchContext();
    if (!isTurnContextWritable(ctx) || !ctx.projectId) return;
    if (!restored && !restoring) {
      restoring = true;
      void restoreBranchSendQueue()
        .then(() => { restored = true; })
        .catch(() => { /* Active drafts remain visible; retry on the next state change. */ })
        .finally(() => { restoring = false; });
    }
    const activeWaitingKeys = new Set<string>();
    for (const node of ctx.nodes) {
      const intent = (node.data.questionDraft as BranchDraft | undefined)?.branchSendIntent;
      const key = executionKey(ctx.projectId, node.id);
      if (intent?.state === 'waiting' && !node.data.canvasExecution) {
        activeWaitingKeys.add(key);
        const existingPending = pending.get(key);
        const restoredRedactionGate = restoreRedactionGateFromIntent(intent, existingPending?.redactionGate);
        pending.set(key, {
          projectId: ctx.projectId,
          nodeId: node.id,
          ...(existingPending?.ports ? { ports: existingPending.ports } : {}),
          ...(restoredRedactionGate ? { redactionGate: restoredRedactionGate } : {}),
        });
        publishBranchSendView(ctx.projectId, node.id, { state: 'waiting' });
      } else if (intent?.state === 'dispatching' && !node.data.canvasExecution && !node.data.dshSessionId && !running.has(key)) {
        publishBranchSendView(ctx.projectId, node.id, { state: 'error', error: '发送结果未确认，请核对原请求；不会自动重发。' });
      }
    }
    // Clear stale waiting state for nodes in the active project whose intent was reverted/removed or node deleted.
    for (const [key, entry] of [...pending.entries()]) {
      if (entry.projectId === ctx.projectId && !activeWaitingKeys.has(key)) {
        pending.delete(key);
      }
    }
    evictStaleBranchSendWaitingViews(ctx.projectId, activeWaitingKeys);
    schedule();
  };
  useWorkbench.subscribe(observe);
  useCanvasExecutions.subscribe(schedule);
  subscribeCanvasProjectWrites(schedule);
  observe();
}
