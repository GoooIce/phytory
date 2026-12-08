import {
  assertRedactionGateConfirmed,
  evaluateLocalRedactionGate,
} from '../../../../packages/workbench-protocols/src/local-redaction-gate.mjs';
import { placeCanvasNodes, updateCanvasProject, useWorkbench } from '../../store.ts';
import { showBranchCompletion } from '../branch-notification.ts';
import { readCanvasViewReceipts } from '../canvas-composed-view.ts';
import { canvasDraftVersionIssue, hasWaitingBranchSource, inspectCanvasDraft, type CanvasQuestionDraft } from '../canvas-drafts.ts';
import { assertExampleReadyForDispatch } from '../canvas-example-guard.ts';
import type {
  CanvasAssociationRepairIdentity,
  CanvasExecution,
  ResearchQuestionAnswer,
} from '../canvas-execution-state.ts';
import { readCanvasPredictions } from '../canvas-view-prediction.ts';
import { quickTaskRequiresRedactionGate } from '../host-turn-runtime.ts';
import { observeExecution } from '../execution-observation.ts';
import type { CanvasHostObserver } from '../host-bridge.ts';
import { projectResearchInvestigation } from '../research-investigation.ts';
import { researchRevisionIssue } from '../research-revision.ts';
import { reconcileResearchTaskStatus } from '../research-task-status.ts';
import { recordCanvasSession, sameRepairIdentity } from '../session-associations.ts';
import { publicCriterionReplayIssue } from '../verification-criterion.ts';
import {
  createDefaultTurnLifecyclePorts,
  readSessionExecutionLog,
  snapshotWorkbenchContext,
} from './adapters.ts';
import { finalizeStructuredTurnCompletion } from './finalize.ts';
import {
  canvasQuestionCard,
  prepareApprovalDecision,
  prepareQuestionAnswer,
  reconcileApprovalDecision,
  reconcileQuestionReplies,
  upsertExecutionQuestionReply,
} from './interactions.ts';
import {
  applyPreparedMaterialPatches,
  applyPreparedUsedEdgePlan,
  assertMaterialSelectionUnchanged,
  collectCanvasWiredRedactionSources,
  prepareThoughtTurnInternal,
} from './prepare.ts';
import {
  executionKey,
  listCanvasExecutions,
  useCanvasExecutions,
} from './state.ts';
import {
  DEFAULT_DSH_PRESET,
  isTurnContextWritable,
  isTurnTargetWritable,
  type CanvasExecutionView,
  type DispatchCanvasRequestOptions,
  type PreparedThoughtTurn,
  type ReconciledReferencesSnapshot,
  type TurnLifecyclePorts,
} from './types.ts';

interface Job extends CanvasExecutionView {
  completionHandled?: boolean;
  observer?: CanvasHostObserver;
  liveTimer?: ReturnType<typeof setTimeout>;
  timer?: ReturnType<typeof setTimeout>;
  reading?: boolean;
  failures: number;
  ports?: TurnLifecyclePorts;
}

const jobs = new Map<string, Job>();

/** The final turn is usable only after its graph projection has committed. */
export function canvasExecutionReading(projectId: string, nodeId: string): boolean {
  return jobs.get(executionKey(projectId, nodeId))?.reading === true;
}

const formatErrorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 400);

function publishJob(job: Job) {
  const { execution, host, observation, log, readError, orphaned, approval, investigation } = job;
  useCanvasExecutions.setState(state => ({
    views: {
      ...state.views,
      [executionKey(execution.projectId, execution.nodeId)]: {
        execution: { ...execution },
        host,
        observation,
        log,
        readError,
        orphaned,
        approval,
        investigation,
      },
    },
  }));
}

function getJobPorts(job?: Pick<Job, 'ports'>): TurnLifecyclePorts {
  return job?.ports ?? createDefaultTurnLifecyclePorts();
}

async function saveJob(job: Job) {
  job.orphaned = !(await getJobPorts(job).graph.persistExecution(job.execution));
  publishJob(job);
  return !job.orphaned;
}

function canRecoverAssociation(): boolean {
  return isTurnContextWritable(snapshotWorkbenchContext(), { requireProjectId: false });
}

/** Exact pending-link repair only. Does not create, submit, stop, or open a native session. */
export async function repairCanvasSessionAssociation(identity: CanvasAssociationRepairIdentity): Promise<void> {
  if (!canRecoverAssociation()) throw new Error('请先打开可编辑画布，再修复原会话关联');
  const execution = listCanvasExecutions().find(entry => sameRepairIdentity(entry, identity));
  if (!execution || !execution.associationIntent) throw new Error('待修复关联身份已变化或未记录修复意图；请重新读取');
  const recorded = recordCanvasSession(execution);
  const job = jobs.get(executionKey(execution.projectId, execution.nodeId));
  if (job && sameRepairIdentity(job.execution, identity)) {
    job.execution = { ...job.execution, associationIntent: recorded.associationIntent };
    publishJob(job);
  }
  // The receipt journal is authoritative for repair. A graph projection must
  // preserve diagnostics/unknown fields and may not recreate a deleted canvas.
  try {
    await updateCanvasProject(execution.projectId, graph => {
      if (!graph.nodes.some(node => node.data.canvasExecution && sameRepairIdentity(node.data.canvasExecution, identity))) return null;
      return {
        ...graph,
        nodes: graph.nodes.map(node => {
          const previous = node.data.canvasExecution;
          return previous && sameRepairIdentity(previous, identity)
            ? { ...node, data: { ...node.data, canvasExecution: { ...previous, associationIntent: recorded.associationIntent } } }
            : node;
        }),
      };
    });
  } catch (error) {
    if (job) {
      job.readError = formatErrorMessage(error);
      publishJob(job);
    }
  }
}

export const readCanvasExecutionLog = readSessionExecutionLog;

async function readJob(job: Job) {
  if (job.reading || !job.execution.sessionId || !job.execution.requestId) return;
  if (job.timer) clearTimeout(job.timer);
  job.reading = true;
  const ports = getJobPorts(job);
  try {
    job.log = await ports.host.readSessionLog(job.execution.sessionId);
    job.observation = observeExecution(job.log, job.execution.requestId);
    let taskStatus = job.execution.taskStatus;
    if (job.execution.task && ports.host.readResearchTaskStatus) {
      const status = await ports.host.readResearchTaskStatus(job.execution.task.taskId, job.execution.sessionId);
      if (status.taskId !== job.execution.task.taskId || status.sessionId !== job.execution.sessionId
        || (status.status !== 'unknown' && status.requestId !== job.execution.requestId)) {
        throw new Error('研究任务回执身份不匹配');
      }
      taskStatus = reconcileResearchTaskStatus(job.execution.taskStatus, status);
    }
    if (job.observation.sessionId !== job.execution.sessionId) {
      job.observation = undefined;
      throw new Error('宿主日志的会话身份不匹配，无法归属回答');
    }
    job.readError = undefined;
    job.failures = 0;
    const observed = job.observation;
    const turn = observed.turn;
    const reconciledReplies = reconcileQuestionReplies(job);
    const latestReconciledReply = reconciledReplies.at(-1);
    const next: CanvasExecution = {
      ...job.execution,
      observation: observed.status,
      ...(latestReconciledReply ? { questionReply: latestReconciledReply, questionReplies: reconciledReplies } : {}),
      ...(taskStatus ? { taskStatus } : {}),
      ...(turn
        ? {
          delivery: 'accepted' as const,
          userMessageId: observed.userMessageId,
          turn: turn.turn ?? undefined,
          turnSeq: observed.turnSeq,
          endSeq: turn.endSeq,
          endReason: turn.endReason,
        }
        : {}),
    };
    if (JSON.stringify(next) !== JSON.stringify(job.execution)) {
      job.execution = next;
      await saveJob(job);
    }
    job.approval = reconcileApprovalDecision(job.approval, observed, job.host);
    if (job.execution.task?.protocol === 'investigation.v1') job.investigation = await projectResearchInvestigation(job);
    if (turn && !job.orphaned) {
      const declarations = readCanvasViewReceipts(job.log, job.execution, observed);
      const predictions = readCanvasPredictions(job.log, job.execution, observed);
      const finalized = await finalizeStructuredTurnCompletion(
        {
          execution: job.execution,
          observed,
          log: job.log,
          liveAnswers: job.host?.liveAnswers,
          investigation: job.investigation,
          declarations,
          predictions,
          completionHandled: job.completionHandled,
          placeNodes: placeCanvasNodes,
        },
        ports,
      );
      if (finalized.notice) {
        job.completionHandled = true;
        showBranchCompletion(finalized.notice);
      }
      if (finalized.projectionConflict) job.readError = '产物身份与原画布记录不一致；保留原记录，可读取原生执行轨迹核对。';
    }
    publishJob(job);
    if (observed.status === 'completed' || observed.status === 'ended' || job.orphaned) {
      if (job.liveTimer) clearTimeout(job.liveTimer);
      job.liveTimer = undefined;
      job.observer?.release();
      job.observer = undefined;
      return;
    }
  } catch (error) {
    job.readError = formatErrorMessage(error);
    job.failures += 1;
    publishJob(job);
  } finally {
    job.reading = false;
    publishJob(job);
  }
  if (job.failures < 5) job.timer = setTimeout(() => void readJob(job), job.failures ? 3_000 : 1_000);
}

async function connectJob(job: Job) {
  if (!job.execution.sessionId || job.observer) return;
  const ports = getJobPorts(job);
  if (ports.host.isAvailable && !ports.host.isAvailable()) {
    job.readError = '原生执行观察不可用；可读取已记录的会话';
    publishJob(job);
    return;
  }
  try {
    const observer = await ports.host.observeSession(job.execution.sessionId, snapshot => {
      const changed = JSON.stringify(job.host?.liveAnswers ?? []) !== JSON.stringify(snapshot.liveAnswers ?? []);
      job.host = snapshot;
      publishJob(job);
      if (changed && snapshot.liveAnswers?.length && job.execution.requestId && !job.liveTimer) {
        // Coalesce token bursts while preserving the independent log identity gate.
        job.liveTimer = setTimeout(() => { job.liveTimer = undefined; void readJob(job); }, 150);
      }
    });
    job.observer = observer;
  } catch (error) {
    job.readError = formatErrorMessage(error);
    publishJob(job);
  }
}

export interface InternalStructuredDispatchCache {
  prepared?: PreparedThoughtTurn;
  reconciledReferences?: ReconciledReferencesSnapshot;
}

/** Internal structured dispatch entry allowing `queue.ts` to share single-pass preparation. */
export async function executeStructuredTurnInternal(
  nodeId: string,
  confirmedText: string,
  confirmedDraft?: CanvasQuestionDraft,
  ownerProjectId?: string,
  options?: DispatchCanvasRequestOptions,
  internalCache?: InternalStructuredDispatchCache,
): Promise<void> {
  const basePorts = options?.ports ?? createDefaultTurnLifecyclePorts();
  const ports: TurnLifecyclePorts = options?.materialsHost
    ? { ...basePorts, materials: options.materialsHost }
    : basePorts;
  const active = ports.graph.getActiveContext();
  const otherProject = Boolean(ownerProjectId && (active.source !== 'project' || active.projectId !== ownerProjectId));
  const projectName = otherProject
    ? (await ports.graph.readProjectCatalog({ strict: true })).projects.find(project => project.id === ownerProjectId)?.name
    : undefined;
  const offscreen = otherProject ? (await ports.graph.loadProjectGraph(ownerProjectId!, projectName)).graph : undefined;
  const state = offscreen
    ? { ...active, ...offscreen, projectName: offscreen.projectName ?? null, readOnly: false, switchingProject: false, projectRecovery: null }
    : active;
  const executionProjectName = state.projectName ?? '未命名画布';
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!draft || !state.projectId || state.source !== 'project' || state.readOnly || (!otherProject && state.presentation)
    || state.switchingProject || state.projectRecovery !== null || node?.data.archived) {
    throw new Error('请在原画布中保存并选择问题草稿');
  }
  assertExampleReadyForDispatch(node!, draft);
  if (hasWaitingBranchSource(draft, state.nodes)) throw new Error('来源轮尚未完成，请等待完整回答后再发送追问');
  if (draft.intent === 'branch' || draft.intent === 'continue') {
    const source = state.nodes.find(item => item.id === draft.sourceNodeIds[0]);
    const parentId = source?.data.canvasAnswer?.requestNodeId ?? source?.id;
    // The receipt can become completed before the last answer projection is
    // committed. Do not compile an earlier streamed fragment in that window.
    if (parentId && jobs.get(executionKey(state.projectId, parentId))?.reading) {
      throw new Error('来源轮正在保存完整回答，请稍后再发送追问');
    }
  }
  const effectivePreset = (node?.data.dshPreset ?? state.agentPreset ?? DEFAULT_DSH_PRESET).trim()
    || DEFAULT_DSH_PRESET;
  const effectiveRedactionRequired = Boolean(
    options?.redactionGate?.required
    || quickTaskRequiresRedactionGate(effectivePreset, options?.quickTaskId),
  );
  // Defense-in-depth fail-closed guard symmetrically matching dsh-track.ts (ADR-0022).
  assertRedactionGateConfirmed({
    required: effectiveRedactionRequired,
    confirmed: options?.redactionGate?.confirmed === true,
    attachments: [],
  });

  const key = executionKey(state.projectId, nodeId);
  if (jobs.has(key) || node?.data.canvasExecution) throw new Error('此请求已有执行记录；不会重复发送');
  const checked = inspectCanvasDraft(draft, { projectId: state.projectId, requestId: nodeId, nodes: state.nodes, edges: state.edges });
  if (checked.reconciliation.length) throw new Error(`问题或来源已变化；请重新编辑并核对完整预览。\n${checked.reconciliation.join('\n')}`);
  if (checked.compilation.text !== confirmedText) throw new Error('问题或来源已变化；请重新编辑并核对完整预览');
  const versionIssue = canvasDraftVersionIssue(draft);
  if (versionIssue) throw new Error(versionIssue);
  // The native input contains the question and version. Its budget and preset
  // are sent separately and also belong to this specific confirmation.
  if (confirmedDraft && (confirmedDraft.projectId !== state.projectId || confirmedDraft.requestId !== nodeId
    || confirmedDraft.researchGoal?.maxCalls !== draft.researchGoal?.maxCalls
    || confirmedDraft.researchGoal?.deadlineMs !== draft.researchGoal?.deadlineMs
    || confirmedDraft.researchGoal?.protocol !== draft.researchGoal?.protocol
    || confirmedDraft.workspaceId !== draft.workspaceId
    || confirmedDraft.researchGoal?.compareExplanations !== draft.researchGoal?.compareExplanations)) {
    throw new Error('本次研究范围或预算已变化，请重新核对并执行。');
  }
  if (draft.researchRevision) {
    const r = draft.researchRevision;
    const priorView = useCanvasExecutions.getState().views[executionKey(r.projectId, r.nodeId)];
    const prior = priorView?.execution
      ?? (state.projectId === r.projectId ? state.nodes.find(item => item.id === r.nodeId)?.data.canvasExecution : undefined);
    const issue = researchRevisionIssue(r, prior) ?? publicCriterionReplayIssue(r, priorView);
    if (issue) throw new Error(issue);
  }

  let excludeSourceNodeIds: string[] = [];
  if (effectiveRedactionRequired) {
    const wiredSources = collectCanvasWiredRedactionSources(state.nodes, state.edges, draft.sourceNodeIds, nodeId);
    const detected = evaluateLocalRedactionGate({
      text: confirmedText,
      workspacePath: options?.redactionGate?.workspacePath,
      wiredSources,
      extraTerms: options?.redactionGate?.extraTerms,
    });
    excludeSourceNodeIds = [
      ...new Set([
        ...(options?.redactionGate?.blockedSourceNodeIds ?? []),
        ...detected.blockedSourceNodeIds,
      ]),
    ];
  }
  const excludeSourceSet = new Set(excludeSourceNodeIds);

  const materialIds = checked.compilation.sources
    .filter(source => source.layer === 'material' && !excludeSourceSet.has(source.nodeId))
    .map(source => source.nodeId);
  const materialNodes = state.nodes.filter(item => materialIds.includes(item.id));
  const compiledSourceIds = checked.compilation.sources
    .map(src => src.nodeId)
    .filter(id => !excludeSourceSet.has(id));

  const preparedTurn = internalCache?.prepared ?? await prepareThoughtTurnInternal(
    {
      track: 'structured',
      projectId: state.projectId,
      nodeId,
      rawQuestion: confirmedText,
      sourceNodeIds: draft.sourceNodeIds,
      ...(excludeSourceNodeIds.length > 0 ? { excludeSourceNodeIds } : {}),
      nodes: state.nodes,
      edges: state.edges,
      otherProject,
      draft,
      workspaceId: draft.workspaceId,
      compiledSourceIds,
      initialMaterialSnapshot: materialNodes,
    },
    ports,
    internalCache?.reconciledReferences,
  );

  if (ports.host.isAvailable && !ports.host.isAvailable()) {
    throw new Error('当前宿主不支持画布执行，请刷新已更新的工作台');
  }

  const job: Job = {
    execution: {
      version: 1,
      projectId: state.projectId,
      nodeId,
      attemptId: crypto.randomUUID(),
      startedAt: new Date().toISOString(),
      delivery: 'preparing',
      observation: 'unobserved',
      associationIntent: { version: 1, projectName: executionProjectName, state: 'pending' },
    },
    failures: 0,
    ports,
  };
  jobs.set(key, job);
  publishJob(job);
  let hostStarted = false;
  try {
    if (!(await saveJob(job))) throw new Error('原画布或请求已删除；未发送');
    if (draft.researchGoal) {
      job.execution = {
        ...job.execution,
        task: {
          taskId: job.execution.attemptId,
          maxCalls: draft.researchGoal.maxCalls,
          deadlineMs: draft.researchGoal.deadlineMs,
          ...(draft.researchGoal.protocol
            ? {
              protocol: draft.researchGoal.protocol,
              datasetVersion: draft.composition.datasetVersion!,
              ...(draft.researchGoal.compareExplanations ? { compareExplanations: true } : {}),
            }
            : {}),
        },
      };
    }
    hostStarted = true;
    job.execution = {
      ...job.execution,
      sessionId: await ports.host.createSession({
        track: 'structured',
        researchTask: Boolean(draft.researchGoal),
        ...(draft.researchGoal?.protocol ? { protocol: draft.researchGoal.protocol } : {}),
        ...(draft.workspaceId ? { workspaceId: draft.workspaceId } : {}),
        ...(draft.researchGoal?.compareExplanations ? { compareExplanations: true } : {}),
      }),
    };
    const owned = await saveJob(job);
    job.execution = ports.graph.recordCanvasSession(job.execution);
    if (!owned || !(await saveJob(job))) throw new Error('原请求已删除；新会话未收到问题');
    await connectJob(job);
    if (!job.observer) throw new Error(job.readError ?? '无法建立执行观察；问题未发送');

    const hasMaterialsOrConvention = Boolean(
      preparedTurn.researchSendSnapshot?.materials.length || preparedTurn.researchSendSnapshot?.convention,
    );
    const snapshotById = new Map(preparedTurn.snapshotNodes.map(item => [item.id, item]));
    const written = await ports.graph.updateProjectGraph(job.execution.projectId, graph => {
      const anchor = graph.nodes.find(item => item.id === nodeId);
      if (!anchor || anchor.data.archived || anchor.data.canvasExecution?.attemptId !== job.execution.attemptId) return null;
      if (hasMaterialsOrConvention) {
        assertMaterialSelectionUnchanged(graph.nodes, materialNodes, otherProject ? null : snapshotById);
      }
      let nextNodes = applyPreparedMaterialPatches(graph.nodes, preparedTurn.materialNodePatches);
      nextNodes = nextNodes.map(item => (
        item.id === nodeId
          ? {
            ...item,
            data: {
              ...item.data,
              ...(preparedTurn.researchSendSnapshot ? { researchSendSnapshot: preparedTurn.researchSendSnapshot } : {}),
              turnProvenance: preparedTurn.turnProvenance,
              toolReadReceipt: undefined,
            },
          }
          : item
      ));
      const nextEdges = applyPreparedUsedEdgePlan(graph.edges, nextNodes, nodeId, preparedTurn.usedEdgePlan);
      return {
        ...graph,
        nodes: nextNodes,
        edges: nextEdges,
      };
    });
    if (!written) {
      throw new Error(hasMaterialsOrConvention ? '原请求不可用；引用资料未发送' : '原请求不可用；问题未发送');
    }

    // Final deterministic idempotent scrub on composed promptText and strict attachments=[] enforcement (ADR-0022).
    const submitPromptText = effectiveRedactionRequired
      ? evaluateLocalRedactionGate({
        text: preparedTurn.promptText,
        workspacePath: options?.redactionGate?.workspacePath,
        extraTerms: options?.redactionGate?.extraTerms,
      }).redactedText
      : preparedTurn.promptText;
    const submitAttachments = effectiveRedactionRequired ? [] : preparedTurn.attachments;
    assertRedactionGateConfirmed({
      required: effectiveRedactionRequired,
      confirmed: options?.redactionGate?.confirmed === true,
      attachments: submitAttachments,
    });

    const result = await job.observer.submit(submitPromptText, async requestId => {
      job.execution = {
        ...job.execution,
        requestId,
        delivery: 'submitting',
        associationIntent: { version: 1, projectName: executionProjectName, state: 'pending' },
      };
      const ownedReq = await saveJob(job);
      job.execution = ports.graph.recordCanvasSession(job.execution);
      if (!ownedReq || !(await saveJob(job))) throw new Error('原请求已删除；问题未发送');
    }, job.execution.task, submitAttachments);
    // An observed user/message outranks an ambiguous admission reply.
    job.execution = {
      ...job.execution,
      delivery: result.accepted ? 'accepted' : result.rejected ? 'rejected' : 'unknown',
      error: result.error,
    };
    await saveJob(job);
    void readJob(job);
  } catch (error) {
    // Only an absent journal and a still-local job prove this attempt never
    // reached the host or durable storage. Preserve all ambiguous attempts.
    let noReceipt = false;
    if (!hostStarted) {
      try {
        noReceipt = !ports.graph.listExecutionJournal().some(
          entry => entry.projectId === state.projectId && entry.nodeId === nodeId,
        );
      } catch { /* An unreadable journal cannot prove that no attempt exists. */ }
    }
    if (noReceipt && jobs.get(key) === job) {
      jobs.delete(key);
      useCanvasExecutions.setState(current => {
        if (current.views[key]?.execution.attemptId !== job.execution.attemptId) return current;
        const views = { ...current.views };
        delete views[key];
        return { views };
      });
      throw error;
    }
    job.execution = { ...job.execution, delivery: 'unknown', error: formatErrorMessage(error) };
    try { await saveJob(job); } catch { publishJob(job); }
    if (job.execution.requestId) void readJob(job);
  }
}

/** Confirmed intent only. No route switch, hidden history, retry, or provider call. */
export async function dispatchCanvasRequest(
  nodeId: string,
  confirmedText: string,
  confirmedDraft?: CanvasQuestionDraft,
  ownerProjectId?: string,
  options?: DispatchCanvasRequestOptions,
): Promise<void> {
  return executeStructuredTurnInternal(nodeId, confirmedText, confirmedDraft, ownerProjectId, options);
}

function assertWritableCanvasExecutionTarget(
  ports: TurnLifecyclePorts,
  projectId: string,
  nodeId: string,
  options?: { allowArchived?: boolean; allowOffscreenProject?: boolean },
): void {
  const ctx = ports.graph.getActiveContext();
  if (!ctx.ready || ctx.readOnly || (!options?.allowOffscreenProject && ctx.presentation)
    || ctx.switchingProject || ctx.projectRecovery !== null || ctx.source !== 'project' || !ctx.projectId) {
    throw new Error('当前画布为只读或正在切换，无法执行此操作');
  }
  if (ctx.projectId !== projectId) {
    if (options?.allowOffscreenProject) return;
    throw new Error('请先切回原画布后再操作');
  }
  if (!isTurnTargetWritable(ctx, projectId, nodeId, options)) {
    throw new Error('当前节点不存在或已归档，无法执行此操作');
  }
}

export async function answerCanvasApproval(
  projectId: string,
  nodeId: string,
  key: string,
  auditId: string,
  decision: 'allowed-once' | 'rejected',
) {
  const job = jobs.get(executionKey(projectId, nodeId));
  const ports = getJobPorts(job);
  assertWritableCanvasExecutionTarget(ports, projectId, nodeId);
  if (!job?.observer) throw new Error('无法确认该审批仍可回答，请重新读取');
  if (job.approval && job.approval.state !== 'failed') return;
  const submission = prepareApprovalDecision(job, key, auditId, decision);
  job.approval = submission;
  publishJob(job);
  try {
    await job.observer.answerApproval(key, submission.callId, decision);
    if (!isTurnTargetWritable(ports.graph.getActiveContext(), projectId, nodeId)) {
      return;
    }
    if (job.approval === submission) job.approval = { ...submission, state: 'waiting' };
  } catch (error) {
    if (!isTurnTargetWritable(ports.graph.getActiveContext(), projectId, nodeId)) {
      return;
    }
    if (job.approval === submission) job.approval = { ...submission, state: 'failed', error: formatErrorMessage(error) };
  }
  publishJob(job);
  void readJob(job);
}

export async function refreshCanvasExecution(projectId: string, nodeId: string) {
  const job = jobs.get(executionKey(projectId, nodeId));
  if (!job) return;
  if (canRecoverAssociation() && job.execution.associationIntent?.state === 'pending' && job.execution.sessionId) {
    const { attemptId, sessionId, requestId } = job.execution;
    try {
      await repairCanvasSessionAssociation({
        version: 1,
        projectId,
        nodeId,
        attemptId,
        sessionId,
        ...(requestId === undefined ? {} : { requestId }),
      });
    } catch (error) {
      job.readError = formatErrorMessage(error);
      publishJob(job);
    }
  }
  job.failures = 0;
  await connectJob(job);
  await readJob(job);
}

export async function answerCanvasQuestion(
  projectId: string,
  nodeId: string,
  key: string,
  answers: ResearchQuestionAnswer[],
) {
  const job = jobs.get(executionKey(projectId, nodeId));
  const ports = getJobPorts(job);
  assertWritableCanvasExecutionTarget(ports, projectId, nodeId);
  if (!job?.observer?.answerQuestion) throw new Error('当前宿主不支持在此回复');
  const previousExecution = job.execution;
  const submission = prepareQuestionAnswer(job, key, answers);
  job.execution = { ...job.execution, ...upsertExecutionQuestionReply(job.execution, submission) };
  if (!(await saveJob(job))) {
    job.execution = previousExecution;
    publishJob(job);
    throw new Error('原请求已删除；回复未发送');
  }
  if (job.execution.task && ports.host.readResearchTaskStatus) {
    const status = await ports.host.readResearchTaskStatus(job.execution.task.taskId, submission.sessionId);
    if (reconcileResearchTaskStatus(job.execution.taskStatus, status).status !== 'active' || status.requestId !== submission.requestId) {
      throw new Error('研究任务已结束或状态未知；未回复');
    }
  }
  assertWritableCanvasExecutionTarget(ports, projectId, nodeId);
  let nextExecution: CanvasExecution;
  try {
    await job.observer.answerQuestion(key, submission.callId, submission.answers);
    if (!isTurnTargetWritable(ports.graph.getActiveContext(), projectId, nodeId)) {
      return;
    }
    nextExecution = { ...job.execution, ...upsertExecutionQuestionReply(job.execution, { ...submission, state: 'submitted' }) };
  } catch (error) {
    if (!isTurnTargetWritable(ports.graph.getActiveContext(), projectId, nodeId)) {
      return;
    }
    nextExecution = {
      ...job.execution,
      ...upsertExecutionQuestionReply(job.execution, { ...submission, state: 'unknown', error: formatErrorMessage(error) }),
    };
  }
  job.execution = nextExecution;
  await saveJob(job);
  void readJob(job);
}

export async function cancelCanvasQuestion(projectId: string, nodeId: string, key: string) {
  const job = jobs.get(executionKey(projectId, nodeId));
  const ports = getJobPorts(job);
  assertWritableCanvasExecutionTarget(ports, projectId, nodeId);
  if (!job?.observer) throw new Error('当前宿主不支持取消提问');
  const card = canvasQuestionCard(job);
  if (!card?.answerable || card.key !== key || !job.execution.requestId) {
    throw new Error('此提问已失效或归属未确认；请重新读取');
  }
  const previousExecution = job.execution;
  const cancellation = {
    key,
    sessionId: card.sessionId,
    requestId: job.execution.requestId,
    callId: card.callId,
    answers: card.questions.map(q => ({ id: q.id, selected: [] })),
    state: 'submitting' as const,
  };
  job.execution = { ...job.execution, ...upsertExecutionQuestionReply(job.execution, cancellation) };
  if (!(await saveJob(job))) {
    job.execution = previousExecution;
    publishJob(job);
    throw new Error('原请求已删除；未取消');
  }
  assertWritableCanvasExecutionTarget(ports, projectId, nodeId);
  let nextExecution: CanvasExecution;
  try {
    if (typeof job.observer.cancelQuestion === 'function') {
      await job.observer.cancelQuestion(key, card.callId);
    } else if (typeof job.observer.answerQuestion === 'function') {
      await job.observer.answerQuestion(key, card.callId, cancellation.answers);
    }
    if (!isTurnTargetWritable(ports.graph.getActiveContext(), projectId, nodeId)) {
      return;
    }
    nextExecution = { ...job.execution, ...upsertExecutionQuestionReply(job.execution, { ...cancellation, state: 'cancelled' }) };
  } catch (error) {
    if (!isTurnTargetWritable(ports.graph.getActiveContext(), projectId, nodeId)) {
      return;
    }
    nextExecution = {
      ...job.execution,
      ...upsertExecutionQuestionReply(job.execution, { ...cancellation, state: 'unknown', error: formatErrorMessage(error) }),
    };
  }
  job.execution = nextExecution;
  await saveJob(job);
  void readJob(job);
}

async function cancelCanvasTaskInternal(
  projectId: string,
  nodeId: string,
  options?: { allowArchived?: boolean; allowOffscreenProject?: boolean },
) {
  const job = jobs.get(executionKey(projectId, nodeId));
  const ports = getJobPorts(job);
  assertWritableCanvasExecutionTarget(ports, projectId, nodeId, options);
  if (!job?.execution.task || !job.execution.sessionId || !job.execution.requestId || !ports.host.cancelResearchTask) {
    throw new Error('任务身份未确认；无法取消');
  }
  const status = await ports.host.cancelResearchTask(job.execution.task.taskId, {
    sessionId: job.execution.sessionId,
    requestId: job.execution.requestId,
  });
  if (!isTurnTargetWritable(ports.graph.getActiveContext(), projectId, nodeId, options)) {
    return;
  }
  if (status.taskId !== job.execution.task.taskId || status.sessionId !== job.execution.sessionId
    || status.requestId !== job.execution.requestId) throw new Error('取消回执身份不匹配');
  job.execution = { ...job.execution, taskStatus: reconcileResearchTaskStatus(job.execution.taskStatus, status) };
  const targetArchived = Boolean(
    ports.graph.getActiveContext().nodes.find(item => item.id === nodeId)?.data.archived,
  );
  if (options?.allowArchived && targetArchived) {
    publishJob(job);
  } else {
    await saveJob(job);
  }
  void readJob(job);
}

export async function cancelCanvasTask(projectId: string, nodeId: string) {
  return cancelCanvasTaskInternal(projectId, nodeId);
}

export async function stopCanvasTaskForDeletion(projectId: string, nodeId: string) {
  return cancelCanvasTaskInternal(projectId, nodeId, { allowArchived: true, allowOffscreenProject: true });
}

let started = false;

/** One coordinator per browser page, surviving route changes and panel unmount. */
export function startCanvasExecutions() {
  if (started) return;
  started = true;
  const restore = () => {
    const state = useWorkbench.getState();
    if (!state.ready || state.readOnly) return;
    try {
      const receipts = new Map<string, CanvasExecution>();
      for (const execution of [
        ...state.nodes.flatMap(node => node.data.canvasExecution ? [node.data.canvasExecution] : []),
        ...listCanvasExecutions(),
      ]) {
        const identity = JSON.stringify([execution.projectId, execution.nodeId, execution.attemptId]);
        // Journal identity/intent is newer than an optional graph projection;
        // diagnostic fields absent from the journal remain on the graph copy.
        receipts.set(identity, { ...receipts.get(identity), ...execution });
      }
      for (const execution of receipts.values()) {
        const key = executionKey(execution.projectId, execution.nodeId);
        if (jobs.has(key)) continue;
        const job: Job = { execution, failures: 0, completionHandled: execution.observation === 'completed' };
        jobs.set(key, job);
        publishJob(job);
        // Completed receipts already have a persisted answer. Only the active
        // canvas needs its optional trace read on entry; pending work is global.
        if (execution.sessionId && execution.requestId
          && (execution.endSeq === undefined || execution.projectId === state.projectId)) {
          void connectJob(job).then(() => readJob(job));
        }
      }
    } catch (error) {
      useCanvasExecutions.setState({ recoveryError: formatErrorMessage(error) });
    }
  };
  restore();
  useWorkbench.subscribe((state, previous) => {
    if (state.ready !== previous.ready || state.projectId !== previous.projectId) restore();
  });
}
