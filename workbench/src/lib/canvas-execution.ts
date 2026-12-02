import { create } from 'zustand';
import { placeCanvasNodes, updateCanvasProject, useWorkbench } from '../store.ts';
import { attachCanvasAnswer } from './canvas-answer.ts';
import { completedBranchAnswer, showBranchCompletion, type BranchAnswerNotice } from './branch-notification.ts';
import { attachCanvasViews, readCanvasViewReceipts } from './canvas-composed-view.ts';
import { attachCanvasPredictions, readCanvasPredictions } from './canvas-view-prediction.ts';
import { canvasDraftVersionIssue, inspectCanvasDraft, type CanvasQuestionDraft } from './canvas-drafts.ts';
import { loadProjectById, readProjectCatalog } from './graph-storage.ts';
import type { CanvasAssociationRepairIdentity, CanvasExecution } from './canvas-execution-state.ts';
import { listCanvasExecutions, persistCanvasExecution } from './canvas-execution-store.ts';
import { observeExecution, type ExecutionObservation } from './execution-observation.ts';
import { hostJson, type ResearchTaskStatus, type CanvasHostObserver, type CanvasHostSnapshot } from './host-bridge.ts';
import { prepareApprovalDecision, reconcileApprovalDecision, type CanvasApprovalDecision } from './canvas-approval.ts';
import { canvasQuestionCard, prepareQuestionAnswer, reconcileQuestionReplies, upsertExecutionQuestionReply, type ResearchQuestionAnswer } from './canvas-question.ts';
import { projectResearchInvestigation, type ResearchInvestigationProjection } from './research-investigation.ts';
import { attachInvestigationArtifacts } from './canvas-investigation.ts';
import { researchRevisionIssue } from './research-revision.ts';
import { publicCriterionReplayIssue } from './verification-criterion.ts';
import { reconcileResearchTaskStatus } from './research-task-status.ts';
import { recordCanvasSession, sameRepairIdentity } from './session-associations.ts';
import { branchParentWaiting } from './canvas-branch-lifecycle.ts';
import { assertExampleReadyForDispatch } from './canvas-example-guard.ts';
import { markUsedReferenceEdges } from './materials/context-summary.ts';
import { prepareResearchSubmission } from './research-submission.ts';
import {
  inspectReferenceSourcesForSubmission,
  ReferenceSourceGateError,
} from './materials/reference-submission-gate.ts';
import { appendShortCodeLegendToPrompt } from './inline-citations.ts';
import { extractToolReadReceiptFromLog } from './tool-read-receipt.ts';
import { buildTurnProvenanceSnapshot, type DispatchableTurnStrategy } from './turn-provenance.ts';

export interface CanvasExecutionView {
  execution: CanvasExecution;
  host?: CanvasHostSnapshot;
  observation?: ExecutionObservation;
  log?: string;
  readError?: string;
  orphaned?: boolean;
  approval?: CanvasApprovalDecision;
  investigation?: ResearchInvestigationProjection;
}
interface Job extends CanvasExecutionView {
  completionHandled?: boolean;
  observer?: CanvasHostObserver;
  liveTimer?: ReturnType<typeof setTimeout>;
  timer?: ReturnType<typeof setTimeout>;
  reading?: boolean;
  failures: number;
}
export const executionKey = (projectId: string, nodeId: string) => JSON.stringify([projectId, nodeId]);
const jobs = new Map<string, Job>();
/** The final turn is usable only after its graph projection has committed. */
export function canvasExecutionReading(projectId: string, nodeId: string): boolean {
  return jobs.get(executionKey(projectId, nodeId))?.reading === true;
}
export const useCanvasExecutions = create<{ views: Record<string, CanvasExecutionView>; recoveryError: string | null }>(() => ({ views: {}, recoveryError: null }));
const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 400);

function publish(job: Job) {
  const { execution, host, observation, log, readError, orphaned, approval, investigation } = job;
  useCanvasExecutions.setState(state => ({ views: { ...state.views,
    [executionKey(execution.projectId, execution.nodeId)]: { execution: { ...execution }, host, observation, log, readError, orphaned, approval, investigation } } }));
}

async function save(job: Job) {
  job.orphaned = !(await persistCanvasExecution(job.execution));
  publish(job);
  return !job.orphaned;
}

function writableAssociationRecovery(): boolean {
  const state = useWorkbench.getState();
  return state.ready && state.source === 'project' && !state.readOnly && !state.presentation
    && state.projectRecovery === null && !state.switchingProject;
}

/** Exact pending-link repair only. Does not create, submit, stop, or open a native session. */
export async function repairCanvasSessionAssociation(identity: CanvasAssociationRepairIdentity): Promise<void> {
  if (!writableAssociationRecovery()) throw new Error('请先打开可编辑画布，再修复原会话关联');
  const execution = listCanvasExecutions().find(entry => sameRepairIdentity(entry, identity));
  if (!execution || !execution.associationIntent) throw new Error('待修复关联身份已变化或未记录修复意图；请重新读取');
  const recorded = recordCanvasSession(execution);
  const job = jobs.get(executionKey(execution.projectId, execution.nodeId));
  if (job && sameRepairIdentity(job.execution, identity)) {
    job.execution = { ...job.execution, associationIntent: recorded.associationIntent };
    publish(job);
  }
  // The receipt journal is authoritative for repair. A graph projection must
  // preserve diagnostics/unknown fields and may not recreate a deleted canvas.
  try {
    await updateCanvasProject(execution.projectId, graph => {
      if (!graph.nodes.some(node => node.data.canvasExecution && sameRepairIdentity(node.data.canvasExecution, identity))) return null;
      return { ...graph, nodes: graph.nodes.map(node => {
        const previous = node.data.canvasExecution;
        return previous && sameRepairIdentity(previous, identity)
          ? { ...node, data: { ...node.data, canvasExecution: { ...previous, associationIntent: recorded.associationIntent } } } : node;
      }) };
    });
  } catch (error) {
    if (job) { job.readError = message(error); publish(job); }
  }
}

export async function readCanvasExecutionLog(sessionId: string): Promise<string> {
  for (const namespace of ['sessions', 'disksessions']) {
    const response = await fetch(`/thoughtdag/api/${namespace}/${encodeURIComponent(sessionId)}/log`, { signal: AbortSignal.timeout(12_000) });
    if (response.ok) return response.text();
    if (response.status !== 404) throw new Error(`执行记录读取失败：HTTP ${response.status}`);
  }
  throw new Error('执行会话不存在或已不可读');
}

async function read(job: Job) {
  if (job.reading || !job.execution.sessionId || !job.execution.requestId) return;
  if (job.timer) clearTimeout(job.timer);
  job.reading = true;
  try {
    job.log = await readCanvasExecutionLog(job.execution.sessionId);
    job.observation = observeExecution(job.log, job.execution.requestId);
    let taskStatus = job.execution.taskStatus;
    if (job.execution.task) {
      const status = await hostJson<ResearchTaskStatus>(`/research-tasks/${encodeURIComponent(job.execution.task.taskId)}?sessionId=${encodeURIComponent(job.execution.sessionId)}`, { signal: AbortSignal.timeout(12000) });
      if (status.taskId !== job.execution.task.taskId || status.sessionId !== job.execution.sessionId
        || (status.status !== 'unknown' && status.requestId !== job.execution.requestId)) throw new Error('研究任务回执身份不匹配');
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
    const next: CanvasExecution = { ...job.execution, observation: observed.status,
      ...(latestReconciledReply ? { questionReply: latestReconciledReply, questionReplies: reconciledReplies } : {}),
      ...(taskStatus ? { taskStatus } : {}),
      ...(turn ? { delivery: 'accepted' as const, userMessageId: observed.userMessageId,
        turn: turn.turn ?? undefined, turnSeq: observed.turnSeq, endSeq: turn.endSeq, endReason: turn.endReason } : {}) };
    if (JSON.stringify(next) !== JSON.stringify(job.execution)) {
      job.execution = next;
      await save(job);
    }
    job.approval = reconcileApprovalDecision(job.approval, observed, job.host);
    if (job.execution.task?.protocol === 'investigation.v1') job.investigation = await projectResearchInvestigation(job);
    if (turn && !job.orphaned) {
      let projectionConflict = false;
      let notice: BranchAnswerNotice | null = null;
      const declarations = readCanvasViewReceipts(job.log, job.execution, observed);
      const predictions = readCanvasPredictions(job.log, job.execution, observed);
      const completedReceipt = (observed.status === 'completed' || observed.status === 'ended') && job.log
        ? extractToolReadReceiptFromLog(job.log, {
            parsed: observed.session,
            sessionId: job.execution.sessionId,
            turn,
            requestId: job.execution.requestId,
            turnNumber: turn.turn,
            endSeq: turn.endSeq,
          })
        : undefined;
      await updateCanvasProject(job.execution.projectId, graph => {
        let next = job.execution.task?.protocol === 'investigation.v1' && job.investigation
          ? attachInvestigationArtifacts(graph, job.execution, job.investigation) : attachCanvasAnswer(graph, job.execution, observed, job.host?.liveAnswers, placeCanvasNodes);
        if (next === null && job.investigation?.artifacts.length) projectionConflict = true;
        if (job.execution.task?.protocol === 'investigation.v1' && next !== null) {
          next = attachCanvasAnswer(next, job.execution, observed, job.host?.liveAnswers, placeCanvasNodes) ?? next;
        }
        const withPredictions = attachCanvasPredictions(next ?? graph, job.execution, predictions);
        let projected = attachCanvasViews(withPredictions, job.execution, declarations);
        if (completedReceipt) {
          const requestAnchor = projected.nodes.find(
            item => item.id === job.execution.nodeId
              && item.data.canvasExecution?.attemptId === job.execution.attemptId,
          );
          if (requestAnchor) {
            const answerNodeId = requestAnchor.data.answeredByNodeId;
            const matchesCompletedReceipt = (existing: typeof completedReceipt | undefined) => (
              existing?.sessionId === completedReceipt.sessionId
              && existing?.turn === completedReceipt.turn
              && JSON.stringify(existing.entries) === JSON.stringify(completedReceipt.entries)
            );
            let receiptChanged = false;
            const nextNodes = projected.nodes.map(item => {
              if (item.id === requestAnchor.id) {
                if (matchesCompletedReceipt(item.data.toolReadReceipt)) return item;
                receiptChanged = true;
                return { ...item, data: { ...item.data, toolReadReceipt: completedReceipt } };
              }
              const isProjectedAnswer = Boolean(
                answerNodeId
                && item.id === answerNodeId
                && item.data.canvasAnswer?.requestNodeId === requestAnchor.id
                && item.data.canvasAnswer?.requestId === job.execution.requestId,
              );
              if (isProjectedAnswer) {
                const needProv = Boolean(requestAnchor.data.turnProvenance && !item.data.turnProvenance);
                const sameReceipt = matchesCompletedReceipt(item.data.toolReadReceipt);
                if (!needProv && sameReceipt) return item;
                receiptChanged = true;
                return {
                  ...item,
                  data: {
                    ...item.data,
                    ...(needProv ? { turnProvenance: requestAnchor.data.turnProvenance } : {}),
                    toolReadReceipt: completedReceipt,
                  },
                };
              }
              return item;
            });
            if (receiptChanged) {
              projected = { ...projected, nodes: nextNodes };
            }
          }
        }
        if (!job.completionHandled && !projectionConflict && observed.status === 'completed') {
          notice = completedBranchAnswer(projected, job.execution);
        }
        return projected === graph ? null : projected;
      });
      if (notice) {
        job.completionHandled = true;
        showBranchCompletion(notice);
      }
      if (projectionConflict) job.readError = '产物身份与原画布记录不一致；保留原记录，可读取原生执行轨迹核对。';
    }
    publish(job);
    if (observed.status === 'completed' || observed.status === 'ended' || job.orphaned) {
      if (job.liveTimer) clearTimeout(job.liveTimer);
      job.liveTimer = undefined;
      job.observer?.release();
      job.observer = undefined;
      return;
    }
  } catch (error) {
    job.readError = message(error);
    job.failures += 1;
    publish(job);
  } finally { job.reading = false; publish(job); }
  if (job.failures < 5) job.timer = setTimeout(() => void read(job), job.failures ? 3_000 : 1_000);
}

async function connect(job: Job) {
  if (!job.execution.sessionId || job.observer) return;
  const adapter = window.__dshThoughtDagHost?.canvasExecution;
  if (!adapter) { job.readError = '原生执行观察不可用；可读取已记录的会话'; publish(job); return; }
  try {
    const observer = await adapter.observe(job.execution.sessionId, snapshot => {
      const changed = JSON.stringify(job.host?.liveAnswers ?? []) !== JSON.stringify(snapshot.liveAnswers ?? []);
      job.host = snapshot;
      publish(job);
      if (changed && snapshot.liveAnswers?.length && job.execution.requestId && !job.liveTimer) {
        // Coalesce token bursts while preserving the independent log identity gate.
        job.liveTimer = setTimeout(() => { job.liveTimer = undefined; void read(job); }, 150);
      }
    });
    job.observer = observer;
  } catch (error) { job.readError = message(error); publish(job); }
}

/** Confirmed intent only. No route switch, hidden history, retry, or provider call. */
export async function dispatchCanvasRequest(nodeId: string, confirmedText: string, confirmedDraft?: CanvasQuestionDraft, ownerProjectId?: string): Promise<void> {
  const active = useWorkbench.getState();
  const otherProject = ownerProjectId && (active.source !== 'project' || active.projectId !== ownerProjectId);
  const projectName = otherProject ? (await readProjectCatalog({ strict: true })).projects.find(project => project.id === ownerProjectId)?.name : undefined;
  const offscreen = otherProject ? (await loadProjectById(ownerProjectId, projectName)).graph : undefined;
  const state = offscreen ? { ...active, ...offscreen, projectName: offscreen.projectName ?? null, readOnly: false, switchingProject: false } : active;
  const executionProjectName = state.projectName ?? '未命名画布';
  const node = state.nodes.find(item => item.id === nodeId);
  const draft = node?.data.questionDraft;
  if (!draft || !state.projectId || state.source !== 'project' || state.readOnly || (!otherProject && state.presentation)
    || state.switchingProject || node?.data.archived) throw new Error('请在原画布中保存并选择问题草稿');
  assertExampleReadyForDispatch(node!, draft);
  if (branchParentWaiting(draft, state.nodes)) throw new Error('来源轮尚未完成，请等待完整回答后再发送追问');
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
  const preMaterialIds = checked.compilation.sources.filter(source => source.layer === 'material').map(source => source.nodeId);
  const preGate = inspectReferenceSourcesForSubmission(state.nodes, preMaterialIds, { workspaceId: draft.workspaceId });
  const preBlocking = preGate.blocking.filter(issue => !(issue.reason === 'local-preview' && Boolean(draft.workspaceId)));
  if (preBlocking.length > 0) {
    throw new ReferenceSourceGateError(preBlocking);
  }
  const adapter = window.__dshThoughtDagHost?.canvasExecution;
  if (!adapter) throw new Error('当前宿主不支持画布执行，请刷新已更新的工作台');
  const job: Job = { execution: { version: 1, projectId: state.projectId, nodeId,
    attemptId: crypto.randomUUID(), startedAt: new Date().toISOString(), delivery: 'preparing', observation: 'unobserved',
    associationIntent: { version: 1, projectName: executionProjectName, state: 'pending' } }, failures: 0 };
  jobs.set(key, job);
  publish(job);
  let hostStarted = false;
  try {
    if (!(await save(job))) throw new Error('原画布或请求已删除；未发送');
    if (draft.researchGoal) job.execution = { ...job.execution, task: { taskId: job.execution.attemptId,
      maxCalls: draft.researchGoal.maxCalls, deadlineMs: draft.researchGoal.deadlineMs,
      ...(draft.researchGoal.protocol ? { protocol: draft.researchGoal.protocol,
        datasetVersion: draft.composition.datasetVersion!,
        ...(draft.researchGoal.compareExplanations ? { compareExplanations: true } : {}) } : {}) } };
    hostStarted = true;
    job.execution = { ...job.execution, sessionId: await adapter.create({ researchTask: Boolean(draft.researchGoal), protocol: draft.researchGoal?.protocol,
      ...(draft.workspaceId ? { workspaceId: draft.workspaceId } : {}),
      ...(draft.researchGoal?.compareExplanations ? { compareExplanations: true } : {}) }) };
    const owned = await save(job);
    job.execution = recordCanvasSession(job.execution);
    if (!owned || !(await save(job))) throw new Error('原请求已删除；新会话未收到问题');
    await connect(job);
    if (!job.observer) throw new Error(job.readError ?? '无法建立执行观察；问题未发送');
    const materialIds = checked.compilation.sources.filter(source => source.layer === 'material').map(source => source.nodeId);
    const materialNodes = state.nodes.filter(item => materialIds.includes(item.id));
    const prepared = await prepareResearchSubmission(confirmedText, materialNodes, materialIds, draft.workspaceId, draft.researchGoal?.protocol, {
      projectId: job.execution.projectId,
    });
    const normalizeExcerptForCompare = (value: unknown) => {
      if (!value || typeof value !== 'object') return value;
      const copy = { ...(value as Record<string, unknown>) };
      delete copy.persistedPath;
      delete copy.persistenceStatus;
      delete copy.workspaceId;
      return copy;
    };
    const updatedById = new Map(prepared.updatedNodes.map(item => [item.id, item]));
    const snapshotNodes = state.nodes.map(item => updatedById.get(item.id) ?? item);
    const consumedSourceIds = checked.compilation.sources.map(src => src.nodeId);
    const allSourceIds = [...new Set([...draft.sourceNodeIds, ...consumedSourceIds])];
    const structuredStrategy: DispatchableTurnStrategy = {
      kind: 'create',
      preset: draft.researchGoal ? 'research' : 'standard',
      compileContext: allSourceIds.length > 0,
      passMode: allSourceIds.length > 0 ? 'output-citation' : 'root',
    };
    const turnProvenance = buildTurnProvenanceSnapshot({
      requestNodeId: nodeId,
      question: draft.question,
      strategy: structuredStrategy,
      sourceNodeIds: allSourceIds,
      nodes: snapshotNodes,
      materials: prepared.snapshot.materials,
    });
    // In structured dispatch, compiled output-citation blocks already include each node's question
    // under `[输出引用 <nodeId>]`; reference compiled node entries by `nodeId` in the legend so
    // the prompt never duplicates referenced question text while keeping full labels in turnProvenance.
    const compiledNodeIds = new Set(checked.compilation.sources.map(src => src.nodeId));
    const promptLegendIndex = turnProvenance.shortCodeIndex?.map(entry => (
      entry.kind === 'node' && entry.nodeId && compiledNodeIds.has(entry.nodeId)
        ? { ...entry, label: entry.nodeId }
        : entry
    ));
    const submitText = promptLegendIndex && promptLegendIndex.length > 0
      ? appendShortCodeLegendToPrompt(prepared.text, promptLegendIndex, turnProvenance.nodes)
      : prepared.text;

    if (prepared.snapshot.materials.length || prepared.snapshot.convention) {
      const written = await updateCanvasProject(job.execution.projectId, graph => {
        const anchor = graph.nodes.find(item => item.id === nodeId);
        if (!anchor || anchor.data.canvasExecution?.attemptId !== job.execution.attemptId) return null;
        for (const original of materialNodes) {
          const current = graph.nodes.find(item => item.id === original.id);
          if (!current || JSON.stringify(current.data.researchFile) !== JSON.stringify(original.data.researchFile)
            || JSON.stringify(normalizeExcerptForCompare(current.data.researchExcerpt)) !== JSON.stringify(normalizeExcerptForCompare(original.data.researchExcerpt))
            || current.data.question !== original.data.question) throw new Error('引用资料选择已变化，请重新发送');
        }
        return {
          ...graph,
          nodes: graph.nodes.map(item => {
            if (item.id === nodeId) {
              return {
                ...item,
                data: {
                  ...item.data,
                  researchSendSnapshot: prepared.snapshot,
                  turnProvenance,
                  toolReadReceipt: undefined,
                },
              };
            }
            const flushed = updatedById.get(item.id);
            if (flushed && flushed !== item) {
              return {
                ...item,
                data: {
                  ...item.data,
                  ...(flushed.data.researchExcerpt !== item.data.researchExcerpt ? { researchExcerpt: flushed.data.researchExcerpt } : {}),
                  ...(flushed.data.workspacePath !== item.data.workspacePath ? { workspacePath: flushed.data.workspacePath, workspacePathCandidates: flushed.data.workspacePathCandidates } : {}),
                  ...(flushed.data.sourceOrigin !== item.data.sourceOrigin ? { sourceOrigin: flushed.data.sourceOrigin } : {}),
                  ...(flushed.data.workspacePathStatus !== item.data.workspacePathStatus ? { workspacePathStatus: flushed.data.workspacePathStatus } : {}),
                  ...(flushed.data.fileVersion !== item.data.fileVersion ? { fileVersion: flushed.data.fileVersion } : {}),
                  ...(flushed.data.companionCachePath !== item.data.companionCachePath ? { companionCachePath: flushed.data.companionCachePath } : {}),
                  ...(flushed.data.outline !== item.data.outline ? { outline: flushed.data.outline } : {}),
                  ...(flushed.data.encoding !== item.data.encoding ? { encoding: flushed.data.encoding } : {}),
                  ...(flushed.data.lineCount !== item.data.lineCount ? { lineCount: flushed.data.lineCount } : {}),
                  ...(flushed.data.pageCount !== item.data.pageCount ? { pageCount: flushed.data.pageCount } : {}),
                  ...(flushed.data.slideCount !== item.data.slideCount ? { slideCount: flushed.data.slideCount } : {}),
                  ...(flushed.data.materialPreview !== item.data.materialPreview ? { materialPreview: flushed.data.materialPreview } : {}),
                  ...(flushed.data.columnSelections !== item.data.columnSelections ? { columnSelections: flushed.data.columnSelections } : {}),
                  ...(flushed.data.staleColumns !== item.data.staleColumns ? { staleColumns: flushed.data.staleColumns } : {}),
                  ...(flushed.data.entries !== item.data.entries ? { entries: flushed.data.entries } : {}),
                },
              };
            }
            return item;
          }),
          edges: markUsedReferenceEdges(
            graph.edges,
            graph.nodes,
            nodeId,
            allSourceIds,
            draft.contextPassMode === 'output-citation' ? undefined : (draft.branchParentNodeId ?? draft.sourceNodeIds[0]),
          ),
        };
      });
      if (!written) throw new Error('原请求不可用；引用资料未发送');
    } else {
      await updateCanvasProject(job.execution.projectId, graph => {
        const anchor = graph.nodes.find(item => item.id === nodeId);
        if (!anchor || anchor.data.canvasExecution?.attemptId !== job.execution.attemptId) return null;
        return {
          ...graph,
          nodes: graph.nodes.map(item => (
            item.id === nodeId
              ? { ...item, data: { ...item.data, turnProvenance, toolReadReceipt: undefined } }
              : item
          )),
          ...(draft.sourceNodeIds.length > 0 ? {
            edges: markUsedReferenceEdges(
              graph.edges,
              graph.nodes,
              nodeId,
              allSourceIds,
              draft.contextPassMode === 'output-citation' ? undefined : (draft.branchParentNodeId ?? draft.sourceNodeIds[0]),
            ),
          } : {}),
        };
      });
    }
    const result = await job.observer.submit(submitText, async requestId => {
      job.execution = { ...job.execution, requestId, delivery: 'submitting',
        associationIntent: { version: 1, projectName: executionProjectName, state: 'pending' } };
      const owned = await save(job);
      job.execution = recordCanvasSession(job.execution);
      if (!owned || !(await save(job))) throw new Error('原请求已删除；问题未发送');
    }, job.execution.task, prepared.attachments);
    // An observed user/message outranks an ambiguous admission reply.
    job.execution = { ...job.execution, delivery: result.accepted ? 'accepted' : result.rejected ? 'rejected' : 'unknown', error: result.error };
    await save(job);
    void read(job);
  } catch (error) {
    // Only an absent journal and a still-local job prove this attempt never
    // reached the host or durable storage. Preserve all ambiguous attempts.
    let noReceipt = false;
    if (!hostStarted) {
      try { noReceipt = !listCanvasExecutions().some(entry => entry.projectId === state.projectId && entry.nodeId === nodeId); }
      catch { /* An unreadable journal cannot prove that no attempt exists. */ }
    }
    if (noReceipt && jobs.get(key) === job) {
      jobs.delete(key);
      useCanvasExecutions.setState(current => {
        if (current.views[key]?.execution.attemptId !== job.execution.attemptId) return current;
        const views = { ...current.views }; delete views[key]; return { views };
      });
      throw error;
    }
    job.execution = { ...job.execution, delivery: 'unknown', error: message(error) };
    try { await save(job); } catch { publish(job); }
    if (job.execution.requestId) void read(job);
  }
}

function assertWritableCanvasExecutionTarget(
  projectId: string,
  nodeId: string,
  options?: { allowArchived?: boolean; allowOffscreenProject?: boolean },
): void {
  const wb = useWorkbench.getState();
  if (
    wb.readOnly
    || wb.presentation
    || wb.switchingProject
    || wb.source !== 'project'
    || !wb.projectId
  ) {
    throw new Error('当前画布为只读或正在切换，无法执行此操作');
  }
  if (wb.projectId !== projectId) {
    if (options?.allowOffscreenProject) return;
    throw new Error('请先切回原画布后再操作');
  }
  const target = wb.nodes.find(item => item.id === nodeId);
  if (!target || (!options?.allowArchived && target.data.archived)) {
    throw new Error('当前节点不存在或已归档，无法执行此操作');
  }
}

export async function answerCanvasApproval(projectId: string, nodeId: string, key: string, auditId: string, decision: 'allowed-once' | 'rejected') {
  assertWritableCanvasExecutionTarget(projectId, nodeId);
  const job = jobs.get(executionKey(projectId, nodeId));
  if (!job?.observer) throw new Error('无法确认该审批仍可回答，请重新读取');
  if (job.approval && job.approval.state !== 'failed') return;
  const submission = prepareApprovalDecision(job, key, auditId, decision);
  job.approval = submission;
  publish(job);
  try {
    await job.observer.answerApproval(key, submission.callId, decision);
    if (job.approval === submission) job.approval = { ...submission, state: 'waiting' };
  } catch (error) {
    if (job.approval === submission) job.approval = { ...submission, state: 'failed', error: message(error) };
  }
  publish(job);
  void read(job);
}

export async function refreshCanvasExecution(projectId: string, nodeId: string) {
  const job = jobs.get(executionKey(projectId, nodeId));
  if (!job) return;
  if (writableAssociationRecovery() && job.execution.associationIntent?.state === 'pending' && job.execution.sessionId) {
    const { attemptId, sessionId, requestId } = job.execution;
    try { await repairCanvasSessionAssociation({ version: 1, projectId, nodeId, attemptId, sessionId,
      ...(requestId === undefined ? {} : { requestId }) }); }
    catch (error) { job.readError = message(error); publish(job); }
  }
  job.failures = 0;
  await connect(job);
  await read(job);
}

export async function answerCanvasQuestion(projectId: string, nodeId: string, key: string, answers: ResearchQuestionAnswer[]) {
  assertWritableCanvasExecutionTarget(projectId, nodeId);
  const job = jobs.get(executionKey(projectId, nodeId));
  if (!job?.observer?.answerQuestion) throw new Error('当前宿主不支持在此回复');
  const submission = prepareQuestionAnswer(job, key, answers);
  job.execution = { ...job.execution, ...upsertExecutionQuestionReply(job.execution, submission) };
  if (!(await save(job))) throw new Error('原请求已删除；回复未发送');
  try {
    if (job.execution.task) {
      const status = await hostJson<ResearchTaskStatus>(`/research-tasks/${encodeURIComponent(job.execution.task.taskId)}?sessionId=${encodeURIComponent(submission.sessionId)}`);
      if (reconcileResearchTaskStatus(job.execution.taskStatus, status).status !== 'active' || status.requestId !== submission.requestId) throw new Error('研究任务已结束或状态未知；未回复');
    }
    await job.observer.answerQuestion(key, submission.callId, submission.answers);
    job.execution = { ...job.execution, ...upsertExecutionQuestionReply(job.execution, { ...submission, state: 'submitted' }) };
  } catch (error) {
    job.execution = { ...job.execution, ...upsertExecutionQuestionReply(job.execution, { ...submission, state: 'unknown', error: message(error) }) };
  }
  await save(job);
  void read(job);
}

export async function cancelCanvasQuestion(projectId: string, nodeId: string, key: string) {
  assertWritableCanvasExecutionTarget(projectId, nodeId);
  const job = jobs.get(executionKey(projectId, nodeId));
  if (!job?.observer) throw new Error('当前宿主不支持取消提问');
  const card = canvasQuestionCard(job);
  if (!card?.answerable || card.key !== key || !job.execution.requestId) {
    throw new Error('此提问已失效或归属未确认；请重新读取');
  }
  const cancellation = {
    key,
    sessionId: card.sessionId,
    requestId: job.execution.requestId,
    callId: card.callId,
    answers: card.questions.map(q => ({ id: q.id, selected: [] })),
    state: 'cancelled' as const,
  };
  job.execution = { ...job.execution, ...upsertExecutionQuestionReply(job.execution, cancellation) };
  if (!(await save(job))) throw new Error('原请求已删除；未取消');
  try {
    if (typeof job.observer.cancelQuestion === 'function') {
      await job.observer.cancelQuestion(key, card.callId);
    } else if (typeof job.observer.answerQuestion === 'function') {
      await job.observer.answerQuestion(key, card.callId, cancellation.answers);
    }
  } catch (error) {
    job.execution = { ...job.execution, ...upsertExecutionQuestionReply(job.execution, { ...cancellation, state: 'unknown', error: message(error) }) };
  }
  await save(job);
  void read(job);
}

async function cancelCanvasTaskInternal(
  projectId: string,
  nodeId: string,
  options?: { allowArchived?: boolean; allowOffscreenProject?: boolean },
) {
  assertWritableCanvasExecutionTarget(projectId, nodeId, options);
  const job = jobs.get(executionKey(projectId, nodeId));
  if (!job?.execution.task || !job.execution.sessionId || !job.execution.requestId) throw new Error('任务身份未确认；无法取消');
  const status = await hostJson<ResearchTaskStatus>(`/research-tasks/${encodeURIComponent(job.execution.task.taskId)}/cancel`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: job.execution.sessionId, requestId: job.execution.requestId }),
  });
  if (status.taskId !== job.execution.task.taskId || status.sessionId !== job.execution.sessionId
    || status.requestId !== job.execution.requestId) throw new Error('取消回执身份不匹配');
  job.execution = { ...job.execution, taskStatus: reconcileResearchTaskStatus(job.execution.taskStatus, status) };
  await save(job);
  void read(job);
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
      for (const execution of [...state.nodes.flatMap(node => node.data.canvasExecution ? [node.data.canvasExecution] : []), ...listCanvasExecutions()]) {
        const identity = JSON.stringify([execution.projectId, execution.nodeId, execution.attemptId]);
        // Journal identity/intent is newer than an optional graph projection;
        // diagnostic fields absent from the journal remain on the graph copy.
        receipts.set(identity, { ...receipts.get(identity), ...execution });
      }
      for (const execution of receipts.values()) {
        const key = executionKey(execution.projectId, execution.nodeId);
        if (jobs.has(key)) continue;
        const job: Job = { execution, failures: 0, completionHandled: execution.observation === 'completed' };
        jobs.set(key, job); publish(job);
        // Completed receipts already have a persisted answer. Only the active
        // canvas needs its optional trace read on entry; pending work is global.
        if (execution.sessionId && execution.requestId && (execution.endSeq === undefined || execution.projectId === state.projectId)) void connect(job).then(() => read(job));
      }
    } catch (error) { useCanvasExecutions.setState({ recoveryError: message(error) }); }
  };
  restore();
  useWorkbench.subscribe((state, previous) => {
    if (state.ready !== previous.ready || state.projectId !== previous.projectId) restore();
  });
}
