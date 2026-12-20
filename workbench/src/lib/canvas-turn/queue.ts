import type { WorkbenchStoreInstance } from '../../store.ts';
import { QUEUE_REVERT_REASONS } from '../canvas-delete-protection.ts';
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
} from '../canvas-drafts.ts';
import { assertExampleReadyForDispatch } from '../research-canvas-examples.ts';
import { inheritedCanvasWorkspace } from '../canvas-workspace-selection.ts';
import { ReferenceSourceGateError } from '../materials/reference-submission-gate.ts';
import type { WorkbenchNode } from '../model.ts';
import { voiceOrchestrator } from '../voice-orchestrator-store.ts';
import { resolveCanvasTurnDeps } from './adapters.ts';
import { executeDshTurnInternal } from './dsh-track.ts';
import {
  prepareThoughtTurnInternal,
  reconcileAndGateReferenceSources,
} from './prepare.ts';
import {
  evictStaleBranchSendWaitingViews,
  executionKey,
  listCanvasExecutions,
  publishBranchSendView,
  useBranchSendState,
  useCanvasExecutions,
} from './state.ts';
import {
  canvasExecutionReading,
  executeStructuredTurnInternal,
} from './structured-track.ts';
import {
  extractTurnDispatchOptions,
  isTurnContextWritable,
  isTurnTargetWritable,
  type CanvasTurnDeps,
  type PreparedThoughtTurn,
  type QueueSourceEvaluation,
  type RequestBranchSendOptions,
  type TurnDispatchOptions,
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

function readIntentDispatchOptions(intent: BranchSendIntent): TurnDispatchOptions {
  const legacy = (intent as { dshOptions?: TurnDispatchOptions }).dshOptions;
  return extractTurnDispatchOptions(intent.dispatchOptions ?? legacy);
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
  const deps = resolveCanvasTurnDeps(options);
  startBranchSendQueue(deps);
  const dispatchMode: BranchDispatchMode = options.dispatchMode ?? 'branch';
  const state = deps.store.store.getState();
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
    if (draft.exampleVersionRequired) {
      const versionIssue = canvasDraftVersionIssue(draft);
      if (versionIssue) throw new Error(versionIssue);
    }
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
      deps,
    );
  }
  await deps.store.persistActiveCanvas();
  const id = crypto.randomUUID();
  const baseDispatch = extractTurnDispatchOptions(options);
  const dispatchOptions: TurnDispatchOptions = dispatchMode === 'dsh'
    ? {
      ...baseDispatch,
      ...(baseDispatch.preset ? {} : node?.data.dshPreset ? { preset: node.data.dshPreset } : {}),
      ...(baseDispatch.model ? {} : node?.data.dshModel ? { model: node.data.dshModel } : {}),
      ...(baseDispatch.reasoningEffort
        ? {}
        : node?.data.dshReasoningEffort
          ? { reasoningEffort: node.data.dshReasoningEffort }
          : {}),
    }
    : baseDispatch;

  let stored = false;
  await deps.store.updateCanvasProject(projectId, graph => {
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
      ...(Object.keys(dispatchOptions).length > 0 ? { dispatchOptions } : {}),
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
  const hasExplicitDeps = Boolean(options.store || options.host || options.materials || options.executionJournal);
  pending.set(executionKey(projectId, nodeId), {
    projectId,
    nodeId,
    ...(hasExplicitDeps ? { deps } : {}),
  });
  if (waiting) {
    schedule();
    return 'waiting';
  }
  const outcome = await runOne(projectId, nodeId, deps);
  if (outcome?.gateError) throw outcome.gateError;
  const view = useBranchSendState.getState().views[executionKey(projectId, nodeId)];
  if (view?.state === 'error') throw new Error(view.error ?? '发送失败');
  return view?.state === 'waiting' ? 'waiting' : 'sent';
}

export async function cancelBranchSend(
  nodeId: string,
  options: Partial<CanvasTurnDeps> = {},
): Promise<void> {
  const deps = resolveCanvasTurnDeps(options);
  const state = deps.store.store.getState();
  const projectId = state.projectId;
  const targetNode = state.nodes.find(item => item.id === nodeId);
  if (!isTurnContextWritable(state) || !projectId || targetNode?.data.archived) {
    throw new Error('请回到原画布修改');
  }
  let removed = false;
  await deps.store.updateCanvasProject(projectId, graph => {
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
  deps: CanvasTurnDeps = resolveCanvasTurnDeps(),
): Promise<void> {
  await deps.store.updateCanvasProject(projectId, current => {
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
  deps: CanvasTurnDeps,
  requireNoExecution: boolean,
): Promise<void> {
  await deps.store.updateCanvasProject(projectId, current => {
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

type RunOutcome = { gateError?: ReferenceSourceGateError };
const pending = new Map<string, {
  projectId: string;
  nodeId: string;
  deps?: CanvasTurnDeps;
}>();
const running = new Map<string, Promise<RunOutcome>>();
const rerun = new Set<string>();
const startedQueues = new WeakMap<WorkbenchStoreInstance, () => void>();
let scheduled = false;
let heldForSoftPause = false;

function flushPending() {
  for (const { projectId, nodeId, deps } of pending.values()) void runOne(projectId, nodeId, deps);
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    if (pending.size === 0) return;
    const voiceSnap = voiceOrchestrator.getSnapshot();
    if (!voiceSnap.softPaused || voiceSnap.heldClientStepsCount === 0) {
      heldForSoftPause = false;
    }
    if (heldForSoftPause) return;
    const ranImmediately = voiceOrchestrator.runOrHoldClientStep(() => {
      heldForSoftPause = false;
      flushPending();
    });
    if (!ranImmediately) {
      heldForSoftPause = true;
    }
  });
}

function runOne(projectId: string, nodeId: string, deps?: CanvasTurnDeps): Promise<RunOutcome> {
  const key = executionKey(projectId, nodeId);
  const existing = running.get(key);
  if (existing) { rerun.add(key); return existing; }
  const operation = executeWaiting(projectId, nodeId, deps).finally(() => {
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
  deps: CanvasTurnDeps;
  prepare: () => Promise<PreparedThoughtTurn>;
  claim: () => Promise<TClaim | null>;
  dispatch: (claimed: TClaim, prepared: PreparedThoughtTurn) => Promise<void>;
  canRollbackClaim: () => boolean;
  requireNoExecutionOnRollback: boolean;
  afterSuccess: () => void;
}): Promise<RunOutcome> {
  const { projectId, nodeId, key, intent, deps } = config;
  let prepared: PreparedThoughtTurn;
  try {
    prepared = await config.prepare();
  } catch (prepErr) {
    if (prepErr instanceof ReferenceSourceGateError) {
      await revertQueuedDraft(projectId, nodeId, intent.id, prepErr.message, [], deps);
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
      await releaseDispatchingClaim(projectId, nodeId, intent.id, deps, config.requireNoExecutionOnRollback);
    }
    throw error;
  }
  config.afterSuccess();
  return {};
}

async function executeWaiting(
  projectId: string,
  nodeId: string,
  deps: CanvasTurnDeps = resolveCanvasTurnDeps(),
): Promise<RunOutcome> {
  const key = executionKey(projectId, nodeId);
  try {
    const active = deps.store.store.getState();
    const isActiveProject = active.projectId === projectId && active.source === 'project';
    const graph = isActiveProject
      ? active
      : (await deps.store.persistence.loadProjectById(projectId)).graph;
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
        deps,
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
      await revertQueuedDraft(projectId, nodeId, intent.id, QUEUE_REVERT_REASONS.emptyDraft, [], deps);
      return {};
    }

    const intentDispatch = readIntentDispatchOptions(intent);

    if (dispatchMode === 'dsh') {
      // Native dsh turns execute on the active workbench project.
      if (!isActiveProject || !isTurnTargetWritable(active, projectId, nodeId)) {
        publishBranchSendView(projectId, nodeId, { state: 'waiting' });
        return {};
      }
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
        deps,
        prepare: () => prepareThoughtTurnInternal(
          {
            track: 'dsh',
            projectId,
            nodeId,
            rawQuestion: draftText,
            sourceNodeIds: intentDispatch.sourceNodeIds ?? draft.sourceNodeIds,
            nodes: graph.nodes,
            edges: graph.edges,
            draft,
            workspaceId: draft.workspaceId,
            preset: node!.data.dshPreset ?? intentDispatch.preset,
            model: node!.data.dshModel ?? intentDispatch.model,
            reasoningEffort: node!.data.dshReasoningEffort ?? intentDispatch.reasoningEffort,
            resumeSessionId: intentDispatch.resumeSessionId,
            preserveQuestion: intentDispatch.preserveQuestion,
            cwd: intentDispatch.cwd,
          },
          deps,
        ),
        claim: async () => {
          let claimed: { text: string; preset?: string; model?: string; reasoningEffort?: string } | null = null;
          const written = await deps.store.updateCanvasProject(projectId, current => {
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
            claimed = {
              text: currentText,
              preset: anchor.data.dshPreset ?? intentDispatch.preset,
              model: anchor.data.dshModel ?? intentDispatch.model,
              reasoningEffort: anchor.data.dshReasoningEffort ?? intentDispatch.reasoningEffort,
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
            ...intentDispatch,
            ...(claimed.preset ? { preset: claimed.preset } : {}),
            ...(claimed.model ? { model: claimed.model } : {}),
            ...(claimed.reasoningEffort ? { reasoningEffort: claimed.reasoningEffort } : {}),
            ...deps,
          },
          claimed.text === draftText
            ? { prepared }
            : { reconciledReferences: prepared.reconciledReferences },
        ),
        canRollbackClaim: () => {
          const latestCtx = deps.store.store.getState();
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

    if (active.projectRecovery !== null || (isActiveProject && (!active.ready || active.readOnly || active.switchingProject))) {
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
    const candidateMaterialIds = preInspection.compilation.sources
      .filter(src => src.layer === 'material')
      .map(src => src.nodeId);
    const candidateMaterialNodes = graph.nodes.filter(item => candidateMaterialIds.includes(item.id));

    return await claimAndDispatchQueuedTurn<BranchDraft>({
      projectId,
      nodeId,
      key,
      intent,
      deps,
      prepare: () => prepareThoughtTurnInternal(
        {
          track: 'structured',
          projectId,
          nodeId,
          rawQuestion: candidateDraft.contextText,
          sourceNodeIds: intentDispatch.sourceNodeIds ?? candidateDraft.sourceNodeIds,
          nodes: graph.nodes,
          edges: graph.edges,
          otherProject: !isActiveProject,
          draft: candidateDraft,
          workspaceId: candidateDraft.workspaceId,
          preset: intentDispatch.preset,
          model: intentDispatch.model,
          reasoningEffort: intentDispatch.reasoningEffort,
          cwd: intentDispatch.cwd,
          compiledSourceIds: preInspection.compilation.sources.map(src => src.nodeId),
          initialMaterialSnapshot: candidateMaterialNodes,
        },
        deps,
      ),
      claim: async () => {
        let preparedDraft: BranchDraft | null = null;
        const written = await deps.store.updateCanvasProject(projectId, current => {
          const anchor = current.nodes.find(item => item.id === nodeId);
          const currentDraft = anchor?.data.questionDraft as BranchDraft | undefined;
          if (!anchor || anchor.data.archived || !currentDraft || currentDraft.branchSendIntent?.id !== intent.id
            || currentDraft.branchSendIntent.state !== 'waiting' || anchor.data.canvasExecution) return null;
          assertExampleReadyForDispatch(anchor, currentDraft);
          if (!basisMatches(currentDraft, intent.basis)) throw new Error('等待期间草稿已变化，请取消等待并重新核对。');
          const recheck = evaluateQueueSources(currentDraft, current.nodes, 'branch');
          if (recheck.status !== 'ready') return null;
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
          ...intentDispatch,
          ...deps,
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
            && !listCanvasExecutions(deps.executionJournal).some(entry => entry.projectId === projectId && entry.nodeId === nodeId);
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
  options?: Partial<CanvasTurnDeps>,
): Promise<void> {
  await runOne(projectId, nodeId, resolveCanvasTurnDeps(options));
}

/** Restore only explicit waiting intents. A claimed intent is never replayed. */
export async function restoreBranchSendQueue(
  options?: Partial<CanvasTurnDeps>,
): Promise<void> {
  const deps = resolveCanvasTurnDeps(options);
  const { projects } = await deps.store.persistence.readProjectCatalog({ strict: true });
  for (const project of projects) {
    const active = deps.store.store.getState();
    const loaded = active.source === 'project' && active.projectId === project.id
      ? { graph: active, error: null }
      : await deps.store.persistence.loadProjectById(project.id, project.name);
    if (loaded.error || loaded.graph.source !== 'project') continue;
    for (const node of loaded.graph.nodes) {
      const intent = (node.data.questionDraft as BranchDraft | undefined)?.branchSendIntent;
      const key = executionKey(project.id, node.id);
      if (intent?.state === 'waiting' && !node.data.canvasExecution) {
        const existingPending = pending.get(key);
        pending.set(key, {
          projectId: project.id,
          nodeId: node.id,
          deps: existingPending?.deps ?? deps,
        });
        publishBranchSendView(project.id, node.id, { state: 'waiting' });
      } else if (intent?.state === 'dispatching' && !node.data.canvasExecution && !node.data.dshSessionId && !running.has(key)) {
        publishBranchSendView(project.id, node.id, { state: 'error', error: '发送结果未确认，请核对原请求；不会自动重发。' });
      }
    }
  }
  schedule();
}

export function startBranchSendQueue(options?: Partial<CanvasTurnDeps>): () => void {
  const deps = resolveCanvasTurnDeps(options);
  const existingDispose = startedQueues.get(deps.store);
  if (existingDispose) return existingDispose;

  let restoring = false;
  let restored = false;

  const observe = () => {
    const ctx = deps.store.store.getState();
    if (!isTurnContextWritable(ctx) || !ctx.projectId) return;
    if (!restored && !restoring) {
      restoring = true;
      void restoreBranchSendQueue(deps)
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
        pending.set(key, {
          projectId: ctx.projectId,
          nodeId: node.id,
          deps: existingPending?.deps ?? deps,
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

  const unsubStore = deps.store.store.subscribe(observe);
  const unsubExecutions = useCanvasExecutions.subscribe(schedule);
  const unsubWrites = deps.store.subscribeCanvasProjectWrites(schedule);
  const dispose = () => {
    unsubStore();
    unsubExecutions();
    unsubWrites();
    startedQueues.delete(deps.store);
  };
  startedQueues.set(deps.store, dispose);
  observe();
  return dispose;
}
