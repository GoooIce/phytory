import type { WorkbenchStoreInstance } from '../../store.ts';
import { showBranchCompletion } from '../branch-notification.ts';
import { readCanvasViewReceipts } from '../canvas-composed-view.ts';
import { canvasDraftVersionIssue, hasWaitingBranchSource, inspectCanvasDraft, type CanvasQuestionDraft } from '../canvas-drafts.ts';
import { assertExampleReadyForDispatch } from '../research-canvas-examples.ts';
import type {
  CanvasAssociationRepairIdentity,
  CanvasExecution,
  ResearchQuestionAnswer,
} from '../canvas-execution-state.ts';
import {
  evaluateResearchRevision,
  observeExecution,
  projectStructuredTurnArtifacts,
  reconcileResearchTaskStatus,
} from '../structured-research/index.ts';
import type { CanvasHostObserver } from '../host-bridge.ts';
import { recordCanvasSession, sameRepairIdentity } from '../session-associations.ts';
import {
  readSessionExecutionLog,
  resolveCanvasTurnDeps,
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
  assertMaterialSelectionUnchanged,
  commitPreparedTurnGraphPatch,
  mountPreparedTurnDynamicSkills,
  prepareThoughtTurnInternal,
} from './prepare.ts';
import {
  executionKey,
  listCanvasExecutions,
  persistCanvasExecution,
  useCanvasExecutions,
} from './state.ts';
import {
  isTurnContextWritable,
  isTurnTargetWritable,
  type CanvasExecutionView,
  type CanvasTurnDeps,
  type PreparedThoughtTurn,
  type ReconciledReferencesSnapshot,
  type TurnExecutionOptions,
} from './types.ts';

interface Job extends CanvasExecutionView {
  completionHandled?: boolean;
  observer?: CanvasHostObserver;
  liveTimer?: ReturnType<typeof setTimeout>;
  timer?: ReturnType<typeof setTimeout>;
  reading?: boolean;
  readingPromise?: Promise<void>;
  failures: number;
  deps?: CanvasTurnDeps;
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

function getJobDeps(job?: Pick<Job, 'deps'>, override?: Partial<CanvasTurnDeps>): CanvasTurnDeps {
  if (!override && job?.deps) return job.deps;
  return resolveCanvasTurnDeps({ ...(job?.deps ?? {}), ...(override ?? {}) });
}

async function saveJob(job: Job) {
  const deps = getJobDeps(job);
  job.orphaned = !(await persistCanvasExecution(job.execution, deps));
  publishJob(job);
  return !job.orphaned;
}

function canRecoverAssociation(store: WorkbenchStoreInstance): boolean {
  return isTurnContextWritable(store.store.getState(), { requireProjectId: false });
}

/** Exact pending-link repair only. Does not create, submit, stop, or open a native session. */
export async function repairCanvasSessionAssociation(
  identity: CanvasAssociationRepairIdentity,
  options?: Partial<Pick<CanvasTurnDeps, 'store' | 'executionJournal'>>,
): Promise<void> {
  const deps = resolveCanvasTurnDeps(options);
  if (!canRecoverAssociation(deps.store)) throw new Error('请先打开可编辑画布，再修复原会话关联');
  const execution = listCanvasExecutions(deps.executionJournal).find(entry => sameRepairIdentity(entry, identity));
  if (!execution || !execution.associationIntent) throw new Error('待修复关联身份已变化或未记录修复意图；请重新读取');
  const recorded = recordCanvasSession(execution, deps.executionJournal);
  const job = jobs.get(executionKey(execution.projectId, execution.nodeId));
  if (job && sameRepairIdentity(job.execution, identity)) {
    job.execution = { ...job.execution, associationIntent: recorded.associationIntent };
    publishJob(job);
  }
  // The receipt journal is authoritative for repair. A graph projection must
  // preserve diagnostics/unknown fields and may not recreate a deleted canvas.
  try {
    await deps.store.updateCanvasProject(execution.projectId, graph => {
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

function unrefTimer(timer: ReturnType<typeof setTimeout> | undefined): void {
  if (typeof timer === 'object' && timer && 'unref' in timer && typeof timer.unref === 'function') {
    timer.unref();
  }
}

async function readJob(job: Job): Promise<void> {
  if (job.readingPromise) return job.readingPromise;
  if (job.reading || !job.execution.sessionId || !job.execution.requestId) return;
  if (job.timer) clearTimeout(job.timer);
  job.reading = true;
  const run = (async () => {
    const deps = getJobDeps(job);
    try {
      job.log = await deps.host.readSessionLog(job.execution.sessionId!);
      job.observation = observeExecution(job.log, job.execution.requestId!);
      let taskStatus = job.execution.taskStatus;
      if (job.execution.task && deps.host.readResearchTaskStatus) {
        const status = await deps.host.readResearchTaskStatus(job.execution.task.taskId, job.execution.sessionId!);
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
      const { investigation, predictions } = await projectStructuredTurnArtifacts(job);
      if (job.execution.task?.protocol === 'investigation.v1') job.investigation = investigation;
      if (turn && !job.orphaned) {
        const declarations = readCanvasViewReceipts(job.log, job.execution, observed);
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
            placeNodes: deps.store.placeCanvasNodes,
          },
          deps,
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
    if (job.failures < 5) {
      job.timer = setTimeout(() => void readJob(job), job.failures ? 3_000 : 1_000);
      unrefTimer(job.timer);
    }
  })();
  job.readingPromise = run;
  try {
    await run;
  } finally {
    if (job.readingPromise === run) job.readingPromise = undefined;
  }
}

async function connectJob(job: Job) {
  if (!job.execution.sessionId || job.observer) return;
  const deps = getJobDeps(job);
  if (deps.host.isAvailable && !deps.host.isAvailable()) {
    job.readError = '原生执行观察不可用；可读取已记录的会话';
    publishJob(job);
    return;
  }
  try {
    const observer = await deps.host.observeSession(job.execution.sessionId, snapshot => {
      const changed = JSON.stringify(job.host?.liveAnswers ?? []) !== JSON.stringify(snapshot.liveAnswers ?? []);
      job.host = snapshot;
      publishJob(job);
      if (changed && snapshot.liveAnswers?.length && job.execution.requestId && !job.liveTimer) {
        // Coalesce token bursts while preserving the independent log identity gate.
        job.liveTimer = setTimeout(() => { job.liveTimer = undefined; void readJob(job); }, 150);
        unrefTimer(job.liveTimer);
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
  options?: TurnExecutionOptions,
  internalCache?: InternalStructuredDispatchCache,
): Promise<void> {
  const deps = resolveCanvasTurnDeps(options);
  const active = deps.store.store.getState();
  const otherProject = Boolean(ownerProjectId && (active.source !== 'project' || active.projectId !== ownerProjectId));
  const projectName = otherProject
    ? (await deps.store.persistence.readProjectCatalog({ strict: true })).projects.find(project => project.id === ownerProjectId)?.name
    : undefined;
  const offscreen = otherProject ? (await deps.store.persistence.loadProjectById(ownerProjectId!, projectName)).graph : undefined;
  const state = offscreen
    ? { ...active, ...offscreen, projectName: offscreen.projectName ?? null, readOnly: false, switchingProject: false, projectRecovery: null }
    : active;
  const executionProjectName = state.projectName ?? '未命名画布';
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (
    !draft
    || !state.projectId
    || state.source !== 'project'
    || node?.data.archived
    || !isTurnContextWritable(active, { targetProjectId: state.projectId, allowOffscreenProject: otherProject })
  ) {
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

  const key = executionKey(state.projectId, nodeId);
  if (jobs.has(key) || node?.data.canvasExecution) throw new Error('此请求已有执行记录；不会重复发送');
  const checked = inspectCanvasDraft(draft, { projectId: state.projectId, requestId: nodeId, nodes: state.nodes, edges: state.edges });
  if (checked.reconciliation.length) throw new Error(`问题或来源已变化；请重新编辑并核对完整预览。\n${checked.reconciliation.join('\n')}`);
  if (checked.compilation.text !== confirmedText) throw new Error('问题或来源已变化；请重新编辑并核对完整预览');
  if (draft.exampleVersionRequired) {
    const versionIssue = canvasDraftVersionIssue(draft);
    if (versionIssue) throw new Error(versionIssue);
  }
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
    const { issue } = evaluateResearchRevision(r, { priorExecution: prior, priorView });
    if (issue) throw new Error(issue);
  }

  const materialIds = checked.compilation.sources
    .filter(source => source.layer === 'material')
    .map(source => source.nodeId);
  const materialNodes = state.nodes.filter(item => materialIds.includes(item.id));
  const compiledSourceIds = checked.compilation.sources.map(src => src.nodeId);
  const effectiveSourceNodeIds = options?.sourceNodeIds ?? draft.sourceNodeIds;

  const preparedTurn = internalCache?.prepared ?? await prepareThoughtTurnInternal(
    {
      track: 'structured',
      projectId: state.projectId,
      nodeId,
      rawQuestion: confirmedText,
      sourceNodeIds: effectiveSourceNodeIds,
      nodes: state.nodes,
      edges: state.edges,
      otherProject,
      draft,
      workspaceId: draft.workspaceId,
      preset: options?.preset,
      model: options?.model,
      reasoningEffort: options?.reasoningEffort,
      cwd: options?.cwd,
      compiledSourceIds,
      initialMaterialSnapshot: materialNodes,
    },
    deps,
    internalCache?.reconciledReferences,
  );

  if (deps.host.isAvailable && !deps.host.isAvailable()) {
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
    deps,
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
              ...(draft.composition.datasetVersion ? { datasetVersion: draft.composition.datasetVersion } : {}),
              ...(draft.researchGoal.compareExplanations ? { compareExplanations: true } : {}),
            }
            : {}),
        },
      };
    }
    hostStarted = true;
    job.execution = {
      ...job.execution,
      sessionId: await deps.host.createSession({
        track: 'structured',
        researchTask: Boolean(draft.researchGoal),
        ...(draft.researchGoal?.protocol ? { protocol: draft.researchGoal.protocol } : {}),
        ...(draft.workspaceId ? { workspaceId: draft.workspaceId } : {}),
        ...(draft.researchGoal?.compareExplanations ? { compareExplanations: true } : {}),
      }),
    };
    const owned = await saveJob(job);
    job.execution = recordCanvasSession(job.execution, deps.executionJournal);
    if (!owned || !(await saveJob(job))) throw new Error('原请求已删除；新会话未收到问题');
    await connectJob(job);
    if (!job.observer) throw new Error(job.readError ?? '无法建立执行观察；问题未发送');

    const hasMaterialsOrConvention = Boolean(
      preparedTurn.researchSendSnapshot?.materials.length || preparedTurn.researchSendSnapshot?.convention,
    );
    const snapshotById = new Map(preparedTurn.snapshotNodes.map(item => [item.id, item]));
    const guardStructuredAnchor = (anchor: typeof state.nodes[number]) => (
      anchor.data.canvasExecution?.attemptId === job.execution.attemptId
    );
    const written = await commitPreparedTurnGraphPatch(deps, {
      projectId: job.execution.projectId,
      nodeId,
      prepared: preparedTurn,
      nodePatch: {
        ...(preparedTurn.researchSendSnapshot ? { researchSendSnapshot: preparedTurn.researchSendSnapshot } : {}),
        turnProvenance: preparedTurn.turnProvenance,
        toolReadReceipt: undefined,
      },
      applyMaterialPatches: true,
      markEdges: true,
      guardAnchor: guardStructuredAnchor,
      beforeCommit: graph => {
        if (hasMaterialsOrConvention) {
          assertMaterialSelectionUnchanged(graph.nodes, materialNodes, otherProject ? null : snapshotById);
        }
      },
    });
    if (!written) {
      throw new Error(hasMaterialsOrConvention ? '原请求不可用；引用资料未发送' : '原请求不可用；问题未发送');
    }

    // Unified pre-submit stage routing + Dynamic Skill Mounting + post-await canWriteGraph guard.
    await mountPreparedTurnDynamicSkills(deps, {
      prepared: preparedTurn,
      sessionId: job.execution.sessionId!,
      contextNodes: state.nodes,
      sourceNodeIds: effectiveSourceNodeIds,
      workspaceSignals: options?.workspaceSignals,
      allowOffscreenProject: true,
      guardAnchor: guardStructuredAnchor,
      onUnwritableAbort: async () => {
        throw new Error('原画布或节点状态已变更；问题未发送');
      },
      onPatchRejected: async () => {
        throw new Error('原请求已删除或已归档；问题未发送');
      },
    });

    const hasScreenInkAttachments = Array.isArray(options?.screenInkAttachments) && options.screenInkAttachments.length > 0;
    const submitOptions = options?.preset || options?.model || options?.reasoningEffort || hasScreenInkAttachments
      ? {
        ...(options?.preset ? { agentPreset: preparedTurn.preset } : {}),
        ...(options?.model ? { model: preparedTurn.model } : {}),
        ...(options?.reasoningEffort && preparedTurn.reasoningEffort
          ? { reasoningEffort: preparedTurn.reasoningEffort }
          : {}),
        ...(hasScreenInkAttachments
          ? { attachments: options!.screenInkAttachments }
          : {}),
      }
      : undefined;
    const result = await job.observer.submit(preparedTurn.promptText, async requestId => {
      job.execution = {
        ...job.execution,
        requestId,
        delivery: 'submitting',
        associationIntent: { version: 1, projectName: executionProjectName, state: 'pending' },
      };
      const ownedReq = await saveJob(job);
      job.execution = recordCanvasSession(job.execution, deps.executionJournal);
      if (!ownedReq || !(await saveJob(job))) throw new Error('原请求已删除；问题未发送');
    }, job.execution.task, preparedTurn.attachments as never[] | undefined, submitOptions);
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
        noReceipt = !listCanvasExecutions(deps.executionJournal).some(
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
  options?: TurnExecutionOptions,
): Promise<void> {
  return executeStructuredTurnInternal(nodeId, confirmedText, confirmedDraft, ownerProjectId, options);
}

function assertWritableCanvasExecutionTarget(
  deps: CanvasTurnDeps,
  projectId: string,
  nodeId: string,
  options?: { allowArchived?: boolean; allowOffscreenProject?: boolean },
): void {
  const ctx = deps.store.store.getState();
  if (!isTurnContextWritable(ctx, { targetProjectId: projectId, allowOffscreenProject: options?.allowOffscreenProject })) {
    if (ctx.ready && ctx.source === 'project' && ctx.projectId && ctx.projectId !== projectId && !options?.allowOffscreenProject) {
      throw new Error('请先切回原画布后再操作');
    }
    throw new Error('当前画布为只读或正在切换，无法执行此操作');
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
  options?: Partial<CanvasTurnDeps>,
) {
  const job = jobs.get(executionKey(projectId, nodeId));
  const deps = getJobDeps(job, options);
  assertWritableCanvasExecutionTarget(deps, projectId, nodeId);
  if (!job?.observer) throw new Error('无法确认该审批仍可回答，请重新读取');
  if (job.approval && job.approval.state !== 'failed') return;
  const submission = prepareApprovalDecision(job, key, auditId, decision);
  job.approval = submission;
  publishJob(job);
  try {
    await job.observer.answerApproval(key, submission.callId, decision);
    if (!isTurnTargetWritable(deps.store.store.getState(), projectId, nodeId)) {
      return;
    }
    if (job.approval === submission) job.approval = { ...submission, state: 'waiting' };
  } catch (error) {
    if (!isTurnTargetWritable(deps.store.store.getState(), projectId, nodeId)) {
      return;
    }
    if (job.approval === submission) job.approval = { ...submission, state: 'failed', error: formatErrorMessage(error) };
  }
  publishJob(job);
  void readJob(job);
}

export async function refreshCanvasExecution(
  projectId: string,
  nodeId: string,
  options?: Partial<CanvasTurnDeps>,
) {
  const job = jobs.get(executionKey(projectId, nodeId));
  if (!job) return;
  const deps = getJobDeps(job, options);
  if (canRecoverAssociation(deps.store) && job.execution.associationIntent?.state === 'pending' && job.execution.sessionId) {
    const { attemptId, sessionId, requestId } = job.execution;
    try {
      await repairCanvasSessionAssociation(
        {
          version: 1,
          projectId,
          nodeId,
          attemptId,
          sessionId,
          ...(requestId === undefined ? {} : { requestId }),
        },
        deps,
      );
    } catch (error) {
      job.readError = formatErrorMessage(error);
      publishJob(job);
    }
  }
  if (job.readingPromise) {
    await job.readingPromise;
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
  options?: Partial<CanvasTurnDeps>,
) {
  const job = jobs.get(executionKey(projectId, nodeId));
  const deps = getJobDeps(job, options);
  assertWritableCanvasExecutionTarget(deps, projectId, nodeId);
  if (!job?.observer?.answerQuestion) throw new Error('当前宿主不支持在此回复');
  const previousExecution = job.execution;
  const submission = prepareQuestionAnswer(job, key, answers);
  job.execution = { ...job.execution, ...upsertExecutionQuestionReply(job.execution, submission) };
  if (!(await saveJob(job))) {
    job.execution = previousExecution;
    publishJob(job);
    throw new Error('原请求已删除；回复未发送');
  }
  if (job.execution.task && deps.host.readResearchTaskStatus) {
    const status = await deps.host.readResearchTaskStatus(job.execution.task.taskId, submission.sessionId);
    if (reconcileResearchTaskStatus(job.execution.taskStatus, status).status !== 'active' || status.requestId !== submission.requestId) {
      throw new Error('研究任务已结束或状态未知；未回复');
    }
  }
  assertWritableCanvasExecutionTarget(deps, projectId, nodeId);
  let nextExecution: CanvasExecution;
  try {
    await job.observer.answerQuestion(key, submission.callId, submission.answers);
    if (!isTurnTargetWritable(deps.store.store.getState(), projectId, nodeId)) {
      return;
    }
    nextExecution = { ...job.execution, ...upsertExecutionQuestionReply(job.execution, { ...submission, state: 'submitted' }) };
  } catch (error) {
    if (!isTurnTargetWritable(deps.store.store.getState(), projectId, nodeId)) {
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

export async function cancelCanvasQuestion(
  projectId: string,
  nodeId: string,
  key: string,
  options?: Partial<CanvasTurnDeps>,
) {
  const job = jobs.get(executionKey(projectId, nodeId));
  const deps = getJobDeps(job, options);
  assertWritableCanvasExecutionTarget(deps, projectId, nodeId);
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
  assertWritableCanvasExecutionTarget(deps, projectId, nodeId);
  let nextExecution: CanvasExecution;
  try {
    if (typeof job.observer.cancelQuestion === 'function') {
      await job.observer.cancelQuestion(key, card.callId);
    } else if (typeof job.observer.answerQuestion === 'function') {
      await job.observer.answerQuestion(key, card.callId, cancellation.answers);
    }
    if (!isTurnTargetWritable(deps.store.store.getState(), projectId, nodeId)) {
      return;
    }
    nextExecution = { ...job.execution, ...upsertExecutionQuestionReply(job.execution, { ...cancellation, state: 'cancelled' }) };
  } catch (error) {
    if (!isTurnTargetWritable(deps.store.store.getState(), projectId, nodeId)) {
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
  options?: { allowArchived?: boolean; allowOffscreenProject?: boolean; deps?: Partial<CanvasTurnDeps> },
) {
  const job = jobs.get(executionKey(projectId, nodeId));
  const deps = getJobDeps(job, options?.deps);
  assertWritableCanvasExecutionTarget(deps, projectId, nodeId, options);
  if (!job?.execution.task || !job.execution.sessionId || !job.execution.requestId || !deps.host.cancelResearchTask) {
    throw new Error('任务身份未确认；无法取消');
  }
  const status = await deps.host.cancelResearchTask(job.execution.task.taskId, {
    sessionId: job.execution.sessionId,
    requestId: job.execution.requestId,
  });
  if (!isTurnTargetWritable(deps.store.store.getState(), projectId, nodeId, options)) {
    return;
  }
  if (status.taskId !== job.execution.task.taskId || status.sessionId !== job.execution.sessionId
    || status.requestId !== job.execution.requestId) throw new Error('取消回执身份不匹配');
  job.execution = { ...job.execution, taskStatus: reconcileResearchTaskStatus(job.execution.taskStatus, status) };
  const targetArchived = Boolean(
    deps.store.store.getState().nodes.find(item => item.id === nodeId)?.data.archived,
  );
  if (options?.allowArchived && targetArchived) {
    publishJob(job);
  } else {
    await saveJob(job);
  }
  void readJob(job);
}

export async function cancelCanvasTask(
  projectId: string,
  nodeId: string,
  options?: Partial<CanvasTurnDeps>,
) {
  return cancelCanvasTaskInternal(projectId, nodeId, { deps: options });
}

export async function stopCanvasTaskForDeletion(
  projectId: string,
  nodeId: string,
  options?: Partial<CanvasTurnDeps>,
) {
  return cancelCanvasTaskInternal(projectId, nodeId, {
    allowArchived: true,
    allowOffscreenProject: true,
    deps: options,
  });
}

const startedExecutionStores = new WeakSet<WorkbenchStoreInstance>();

/** One coordinator per store instance, surviving route changes and panel unmount. */
export function startCanvasExecutions(options?: Partial<CanvasTurnDeps>) {
  const deps = resolveCanvasTurnDeps(options);
  if (startedExecutionStores.has(deps.store)) return;
  startedExecutionStores.add(deps.store);
  const restore = () => {
    const state = deps.store.store.getState();
    if (!state.ready || state.readOnly) return;
    try {
      const receipts = new Map<string, CanvasExecution>();
      for (const execution of [
        ...state.nodes.flatMap(node => node.data.canvasExecution ? [node.data.canvasExecution] : []),
        ...listCanvasExecutions(deps.executionJournal),
      ]) {
        const identity = JSON.stringify([execution.projectId, execution.nodeId, execution.attemptId]);
        // Journal identity/intent is newer than an optional graph projection;
        // diagnostic fields absent from the journal remain on the graph copy.
        receipts.set(identity, { ...receipts.get(identity), ...execution });
      }
      for (const execution of receipts.values()) {
        const key = executionKey(execution.projectId, execution.nodeId);
        if (jobs.has(key)) continue;
        const job: Job = {
          execution,
          failures: 0,
          completionHandled: execution.observation === 'completed',
          deps,
        };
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
  deps.store.store.subscribe((state, previous) => {
    if (state.ready !== previous.ready || state.projectId !== previous.projectId) restore();
  });
}
