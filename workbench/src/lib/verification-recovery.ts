import type { WorkbenchState } from '../store.ts';
import { executionKey, type CanvasExecutionView } from './canvas-turn/index.ts';
import { investigationVerification, isVerificationCondition } from './research-verification.ts';
import { matchesVerificationPair, researchRevisionShape } from './research-revision.ts';
import { validateResearchGoal } from './research-task.ts';
import { verificationSources, type VerificationVisit } from './verification-sources.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
import type { ResearchTaskStatus } from './host-bridge.ts';
import { observeExecution, type ExecutionObservation } from './execution-observation.ts';
import { projectResearchInvestigation } from './research-investigation.ts';
import { reconcileResearchTaskStatus } from './research-task-status.ts';

type RecoveryCanvas = Pick<WorkbenchState, 'source' | 'projectId' | 'readOnly' | 'switchingProject' | 'nodes'>;
type Views = Record<string, CanvasExecutionView>;
const nativeQuestions = new WeakMap<ExecutionObservation, { log: string; owner: string; question: string | null }>();

/** parseSessionJsonl trims display questions. Recovery instead compares the
 * exact native user message belonging to this admitted RPC/user-message pair. */
function nativeQuestion(run: CanvasExecution, view: CanvasExecutionView) {
  if (!view.observation || typeof view.log !== 'string') return null;
  const owner = JSON.stringify([run.sessionId, run.requestId, run.userMessageId, run.turnSeq, run.endSeq]);
  const cached = nativeQuestions.get(view.observation);
  if (cached?.log === view.log && cached.owner === owner) return cached.question;
  const matches: string[] = [];
  for (const line of view.log.split('\n')) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    const data = event?.data;
    if (event?.type !== 'user/message' || data?.id !== run.userMessageId || data.source?.kind !== 'user'
      || data.source.rpcId !== run.requestId || !Number.isSafeInteger(event.seq)
      || event.seq <= (run.turnSeq ?? -1) || event.seq >= (run.endSeq ?? -1)) continue;
    const content = data.content;
    if (typeof content === 'string') matches.push(content);
    else if (Array.isArray(content) && content.every(item => item?.type === 'text' && typeof item.text === 'string')) {
      matches.push(content.map(item => item.text).join('\n'));
    }
  }
  const question = matches.length === 1 ? matches[0] : null;
  nativeQuestions.set(view.observation, { log: view.log, owner, question });
  return question;
}

function receiptIdentity(run: CanvasExecution) {
  return [run.projectId, run.nodeId, run.attemptId, run.sessionId, run.requestId, run.userMessageId,
    run.turn, run.turnSeq, run.endSeq, run.delivery, run.observation,
    run.task?.taskId, run.task?.protocol, run.task?.maxCalls, run.task?.deadlineMs];
}

/** Resolve only the saved addresses before any I/O. There is no search by
 * similar goal, nearby node, session title or latest task. */
export function verificationRecoveryReadTarget(canvas: RecoveryCanvas, branchId: string) {
  const { projectId, nodes } = canvas;
  if (canvas.source !== 'project' || !projectId || canvas.readOnly || canvas.switchingProject) return null;
  const matches = nodes.filter(node => node.id === branchId && !node.data.archived);
  const branch = matches.length === 1 ? matches[0] : undefined;
  const draft = branch?.data.questionDraft, revision = draft?.researchRevision, goal = draft?.researchGoal;
  if (!branch || !draft || !goal || !researchRevisionShape(revision) || !revision.verification
    || draft.requestId !== branchId || draft.projectId !== projectId || revision.projectId !== projectId
    || goal.protocol || !isVerificationCondition(draft.composition.condition)) return null;
  try { validateResearchGoal(goal); } catch { return null; }
  const saved = branch.data.canvasExecution;
  if (!saved || saved.projectId !== projectId || saved.nodeId !== branchId || !saved.sessionId || !saved.requestId || !saved.userMessageId
    || saved.delivery !== 'accepted' || saved.observation !== 'ended' || saved.endReason !== 'error'
    || saved.endSeq === undefined || saved.taskStatus?.status !== 'no_result' || branch.data.answeredByNodeId
    || !saved.task || saved.task.protocol !== goal.protocol || saved.task.maxCalls !== goal.maxCalls || saved.task.deadlineMs !== goal.deadlineMs
    || (saved.task.goal !== undefined && saved.task.goal !== goal.text)
    || (saved.task.datasetVersion !== undefined && saved.task.datasetVersion !== draft.composition.datasetVersion)
    || saved.taskStatus.taskId !== saved.task.taskId || saved.taskStatus.sessionId !== saved.sessionId
    || (saved.taskStatus.requestId !== undefined && saved.taskStatus.requestId !== saved.requestId)) return null;
  const sources = verificationSources(canvas, branchId);
  if (!sources?.investigation || !sources.evidence) return null;
  const origins = nodes.filter(node => node.id === revision.nodeId && !node.data.archived);
  const originNode = origins.length === 1 ? origins[0] : undefined;
  const originRun = originNode?.data.canvasExecution;
  if (!originRun?.sessionId || !originRun.requestId || !originRun.task || !originNode?.data.questionDraft) return null;
  const ownerKey = JSON.stringify([projectId, branchId, draft, receiptIdentity(saved),
    receiptIdentity(originRun), originNode.data.questionDraft, sources.key]);
  return { ownerKey, projectId, branchId, branch, draft, revision, goal, saved, sources, originNode, originRun,
    verification: revision.verification, evidence: sources.evidence };
}

function matchesAcceptedTurn(run: CanvasExecution, view: CanvasExecutionView | undefined, question: string) {
  const observation = view?.observation, turn = observation?.turn;
  return !!view && !view.readError && !view.orphaned && !!turn
    && JSON.stringify(receiptIdentity(view.execution)) === JSON.stringify(receiptIdentity(run))
    && observation?.sessionId === run.sessionId && turn.requestId === run.requestId
    && turn.userMessageId === run.userMessageId && turn.turn === run.turn && turn.startSeq === run.turnSeq
    && turn.endSeq === run.endSeq && (run.endReason === undefined || turn.endReason === run.endReason) && observation.status === run.observation
    && nativeQuestion(run, view) === question;
}

/** Read-only recovery of one failed native attempt. No criterion is inferred
 * from legacy prose, and no draft, receipt or earlier attempt is rewritten. */
export function verificationRecovery(canvas: RecoveryCanvas, views: Views, branchId: string) {
  const target = verificationRecoveryReadTarget(canvas, branchId);
  if (!target) return null;
  const { projectId, draft, revision, goal, saved, sources, verification, evidence } = target;
  const nodes = canvas.nodes;
  const live = views[executionKey(projectId, branchId)];
  if (!matchesAcceptedTurn(saved, live, draft.contextText) || !live?.execution.task
    || live.execution.taskStatus?.status !== 'no_result'
    || (live.execution.task.datasetVersion !== undefined && live.execution.task.datasetVersion !== draft.composition.datasetVersion)
    || (live.execution.task.goal !== undefined && live.execution.task.goal !== goal.text)) return null;
  // The real legacy scientific admission stored only task/session/RPC
  // and budget. Missing version metadata is accepted solely when the exact
  // native user input is the saved prompt with this frozen compiler header.
  if (saved.task?.datasetVersion === undefined || live.execution.task.datasetVersion === undefined) {
    const prefix = `[调查修订：来源任务 ${revision.taskId}；原请求 ${revision.requestId}；本次仅使用下方明示来源]\n\n`
      + `[dataset ${draft.composition.datasetVersion}；若当前数据集不匹配，须明确报告，不能静默替换]\n\n`;
    if (!draft.composition.datasetVersion || !draft.contextText.startsWith(prefix)) return null;
  }
  const originView = views[executionKey(projectId, revision.nodeId)];
  if (!matchesAcceptedTurn(target.originRun, originView, target.originNode.data.questionDraft!.contextText)) return null;
  const origin = investigationVerification(originView, { projectId, selectedId: revision.nodeId, nodes });
  if (!origin || JSON.stringify(origin.origin) !== JSON.stringify({ projectId: revision.projectId, nodeId: revision.nodeId,
    attemptId: revision.attemptId, taskId: revision.taskId, sessionId: revision.sessionId, requestId: revision.requestId })) return null;
  const pair = origin.pairs.find(item => item.nodeId === verification.sourceNodeId);
  const gap = verification.gap;
  if (!pair || pair.nodeId !== evidence.id || !origin.gaps.includes(gap)
    || !matchesVerificationPair(pair, draft.composition) || pair.datasetVersion !== draft.composition.datasetVersion) return null;
  const sourceNode = nodes.find(node => node.id === pair.nodeId);
  const key = JSON.stringify([projectId, branchId, receiptIdentity(saved), sources.key, goal,
    origin.origin, pair, gap, sourceNode?.data.record?.id, sourceNode?.data.record?.provenance,
    sourceNode?.data.researchArtifact, origin.publicStatement, origin.publications]);
  const visit: VerificationVisit = { projectId, branchId, targetId: revision.nodeId,
    source: 'investigation', key: sources.key, recoveryKey: key };
  const bufferScope = JSON.stringify(['verification-recovery', projectId, branchId, saved.attemptId,
    revision.attemptId, pair.nodeId, draft.composition.condition, gap, goal]);
  return { key, visit, branchId, origin: origin.origin, pair, condition: draft.composition.condition, gap,
    goal: goal.text, limits: { maxCalls: goal.maxCalls, deadlineMs: goal.deadlineMs }, revision, bufferScope };
}

/** Only GETs and deterministic native-log projection. This deliberately does
 * not call refreshCanvasExecution: that path may repair associations or attach
 * artifacts. No observer, admission, submit, model call or canvas write here. */
export async function readVerificationRecoveryRecords(target: NonNullable<ReturnType<typeof verificationRecoveryReadTarget>>,
  options: { signal: AbortSignal; isCurrent: () => boolean; onProgress: (message: string) => void }): Promise<Views> {
  const current = () => {
    options.signal.throwIfAborted();
    if (!options.isCurrent()) throw new DOMException('恢复来源已切换', 'AbortError');
  };
  const get = async (path: string) => {
    current();
    let response: Response;
    try {
      response = await fetch(path, { method: 'GET', credentials: 'same-origin', cache: 'no-store',
        signal: AbortSignal.any([options.signal, AbortSignal.timeout(12000)]) });
    } catch {
      current();
      throw new Error('绑定的原生记录读取超时或连接不可用；可在同一恢复入口重试，未重新发送。');
    }
    current();
    return response;
  };
  const read = async (run: CanvasExecution, question: string, label: string): Promise<CanvasExecutionView> => {
    if (!run.sessionId || !run.requestId || !run.task) throw new Error(`${label}缺少已保存的原生接收身份。`);
    let log: string | undefined;
    for (const namespace of ['sessions', 'disksessions']) {
      const response = await get(`/thoughtdag/api/${namespace}/${encodeURIComponent(run.sessionId)}/log`);
      if (response.ok) { log = await response.text(); break; }
      if (response.status !== 404) throw new Error(`${label}读取失败：HTTP ${response.status}。可在同一入口重试。`);
    }
    current();
    if (log === undefined) throw new Error(`${label}的绑定会话已不存在或不可读；未查找替代会话。`);
    const observation = observeExecution(log, run.requestId);
    const view: CanvasExecutionView = { execution: { ...run }, log, observation };
    if (!matchesAcceptedTurn(run, view, question)) throw new Error(`${label}的会话、请求、原生回合或实际接收输入与保存记录不符。`);
    const response = await get(`/thoughtdag/api/research-tasks/${encodeURIComponent(run.task.taskId)}?sessionId=${encodeURIComponent(run.sessionId)}`);
    if (!response.ok) throw new Error(`${label}的任务回执读取失败：HTTP ${response.status}。`);
    let payload: unknown;
    try { payload = await response.json(); }
    catch { throw new Error(`${label}的原生任务回执无法解析；保存记录保持不变。`); }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error(`${label}的原生任务回执格式无效。`);
    const status = payload as ResearchTaskStatus;
    current();
    if (!['active', 'finished', 'partial', 'no_result', 'cancelled', 'exhausted', 'disposed', 'unknown'].includes(status.status)
      || status.taskId !== run.task.taskId || status.sessionId !== run.sessionId
      || (status.requestId !== undefined && status.requestId !== run.requestId)
      || (status.maxCalls !== undefined && status.maxCalls !== run.task.maxCalls)
      || (status.deadlineMs !== undefined && status.deadlineMs !== run.task.deadlineMs)) {
      throw new Error(`${label}的任务身份或已接收预算与保存记录不符。`);
    }
    // A restarted host can return unknown. Keep only an already acknowledged
    // closed status for this exact task, corroborated by its native end event.
    view.execution.taskStatus = reconcileResearchTaskStatus(run.taskStatus, status);
    if (run.task.protocol === 'investigation.v1') view.investigation = await projectResearchInvestigation(view);
    current();
    options.onProgress(`${label}已读回；正在核对另一份绑定记录与恢复范围。`);
    return view;
  };
  options.onProgress('正在只读加载中断记录与绑定的原调查；不会重新发送请求。');
  const [branch, origin] = await Promise.all([
    read(target.saved, target.draft.contextText, '中断请求'),
    read(target.originRun, target.originNode.data.questionDraft!.contextText, '原调查'),
  ]);
  current();
  return { [executionKey(target.projectId, target.branchId)]: branch,
    [executionKey(target.projectId, target.revision.nodeId)]: origin };
}

export function matchesVerificationRecovery(visit: VerificationVisit, recovery: ReturnType<typeof verificationRecovery>) {
  return !!recovery && visit.recoveryKey === recovery.key && visit.projectId === recovery.visit.projectId
    && visit.branchId === recovery.branchId && visit.targetId === recovery.visit.targetId
    && visit.source === 'investigation' && visit.key === recovery.visit.key;
}
