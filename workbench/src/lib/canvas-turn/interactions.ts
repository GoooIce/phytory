import type {
  ResearchQuestion,
  ResearchQuestionAnswer,
  ResearchQuestionReply,
} from '../canvas-execution-state.ts';
import type { ExecutionObservation } from '../structured-research/index.ts';
import type { CanvasHostObserver, CanvasHostSnapshot } from '../host-bridge.ts';
import { parseSessionJsonl, type ParsedSession } from '../session-turns.ts';
import { resolveCanvasTurnDeps } from './adapters.ts';
import { patchTurnNodeLive } from './prepare.ts';
import { getLiveQaEntry, updateLiveQaForNode } from './state.ts';
import {
  isTurnTargetWritable,
  type CanvasApprovalCard,
  type CanvasApprovalDecision,
  type CanvasExecutionView,
  type CanvasTurnDeps,
} from './types.ts';

// ---------------------------------------------------------------------------
// Runtime Host Approval card & decision reconciliation (absorbed from canvas-approval.ts)
// ---------------------------------------------------------------------------

/** Native pending may settle before persistence; only this exact durable ACK
 * retires the locally chosen decision and its action snapshot. */
export function reconcileApprovalDecision(
  decision: CanvasApprovalDecision | undefined,
  observation: ExecutionObservation | undefined,
  host?: CanvasHostSnapshot,
): CanvasApprovalDecision | undefined {
  if (!decision || observation?.sessionId !== decision.sessionId
    || observation.turn?.requestId !== decision.requestId
    || observation.turn.userMessageId !== decision.userMessageId
    || observation.userMessageId !== decision.userMessageId) return decision;
  const audit = observation.approvals.find(
    item => item.id === decision.auditId && item.callId === decision.callId && item.toolName === decision.toolName,
  );
  if (audit?.outcome === decision.decision) return undefined;
  const pending = host?.interaction;
  if (audit?.outcome === null && pending?.kind === 'approval' && pending.answerable
    && pending.sessionId === decision.sessionId && pending.callId === decision.callId
    && pending.toolName === decision.toolName && pending.key !== decision.key) {
    // A new native presentation plus a fresh unresolved audit permits a user
    // retry after lost answer transport. It never sends the decision itself.
    return {
      ...decision,
      key: pending.key,
      state: 'failed',
      error: '宿主重新呈现此审批，尚无确认记录；可明确重试保留的决定。',
    };
  }
  return decision;
}

function currentApprovalCard(view: CanvasExecutionView): CanvasApprovalCard | null {
  const pending = view.host?.interaction;
  if (!pending || pending.kind !== 'approval') return null;
  const observed = view.observation;
  const audit = observed?.approvals.find(item => item.callId === pending.callId && item.toolName === pending.toolName);
  const exact = view.execution.sessionId && view.execution.requestId && view.execution.userMessageId
    && observed?.sessionId === view.execution.sessionId && pending.sessionId === view.execution.sessionId
    && observed?.turn?.requestId === view.execution.requestId && observed?.userMessageId === view.execution.userMessageId
    && observed?.turn?.userMessageId === view.execution.userMessageId;
  if (exact && audit && audit.outcome !== null) return null;
  return {
    key: pending.key,
    auditId: audit?.id,
    sessionId: pending.sessionId,
    callId: pending.callId,
    toolName: pending.toolName ?? pending.kind,
    reason: pending.reason,
    arguments: audit?.arguments ?? null,
    answerable: Boolean(exact && pending.kind === 'approval' && pending.answerable && audit?.arguments !== null
      && audit && audit.toolName === pending.toolName && pending.callId && !view.readError),
  };
}

/** The one approval card shared by command validation and the canvas renderer. */
export function canvasApprovalCard(view: CanvasExecutionView | undefined): CanvasApprovalCard | null {
  if (!view) return null;
  const retained = reconcileApprovalDecision(view.approval, view.observation);
  const current = currentApprovalCard(view);
  if (retained) {
    return {
      ...retained,
      answerable: Boolean(retained.state === 'failed' && current?.answerable
        && current.key === retained.key && current.auditId === retained.auditId && current.callId === retained.callId
        && current.sessionId === retained.sessionId && current.toolName === retained.toolName
        && current.arguments === retained.arguments && view.execution.requestId === retained.requestId
        && view.execution.userMessageId === retained.userMessageId),
    };
  }
  return current;
}

export function prepareApprovalDecision(
  view: CanvasExecutionView,
  key: string,
  auditId: string,
  decision: CanvasApprovalDecision['decision'],
): CanvasApprovalDecision {
  const card = canvasApprovalCard(view);
  const { requestId, userMessageId } = view.execution;
  if (!card?.answerable || card.key !== key || card.auditId !== auditId || !card.callId
    || card.arguments === null || !requestId || !userMessageId) {
    throw new Error('无法确认该审批仍可回答，请重新读取');
  }
  return {
    key,
    auditId,
    sessionId: card.sessionId,
    requestId,
    userMessageId,
    callId: card.callId,
    toolName: card.toolName,
    reason: card.reason,
    arguments: card.arguments,
    decision,
    state: 'submitting',
  };
}

// ---------------------------------------------------------------------------
// Native ask_user_question card & reconciliation (structured ParsedSession)
// ---------------------------------------------------------------------------

function resolveObservedSession(view: CanvasExecutionView): ParsedSession | null {
  if (typeof view.log === 'string') {
    if (view.log.trim() === '') return null;
    if (view.observation?.session && view.observation.rawLog === view.log) {
      return view.observation.session;
    }
    return parseSessionJsonl(view.log);
  }
  return view.observation?.session ?? null;
}

function isSeqWithinTurn(seq: number | undefined, startSeq: number, endSeq?: number): seq is number {
  return typeof seq === 'number' && seq >= startSeq && (endSeq === undefined || seq <= endSeq);
}

function canonicalAnswersEqual(
  left: readonly ResearchQuestionAnswer[],
  right: readonly ResearchQuestionAnswer[],
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];
    if (!a || !b || a.id !== b.id || !Array.isArray(a.selected) || !Array.isArray(b.selected)) return false;
    if (a.selected.length !== b.selected.length) return false;
    for (let j = 0; j < a.selected.length; j += 1) {
      if (a.selected[j] !== b.selected[j]) return false;
    }
    const customA = a.custom?.trim() ? a.custom : undefined;
    const customB = b.custom?.trim() ? b.custom : undefined;
    if (customA !== customB) return false;
  }
  return true;
}

function questionListsMatch(
  logged: readonly ResearchQuestion[],
  pending: readonly ResearchQuestion[],
): boolean {
  if (logged.length !== pending.length) return false;
  for (let i = 0; i < logged.length; i += 1) {
    const a = logged[i];
    const b = pending[i];
    if (!a || !b || a.id !== b.id || a.question !== b.question) return false;
    if (Boolean(a.multiSelect) !== Boolean(b.multiSelect)) return false;
    if ((a.options === undefined) !== (b.options === undefined)) return false;
    if (a.options && b.options) {
      if (a.options.length !== b.options.length) return false;
      for (let j = 0; j < a.options.length; j += 1) {
        const optA = a.options[j];
        const optB = b.options[j];
        if (!optA || !optB || optA.label !== optB.label || optA.description !== optB.description) {
          return false;
        }
      }
    }
  }
  return true;
}

export function listExecutionQuestionReplies(execution: CanvasExecutionView['execution']): ResearchQuestionReply[] {
  const list = Array.isArray(execution.questionReplies) ? [...execution.questionReplies] : [];
  if (execution.questionReply && !list.some(item => item.callId === execution.questionReply!.callId)) {
    list.push(execution.questionReply);
  }
  return list;
}

export function upsertExecutionQuestionReply(
  execution: CanvasExecutionView['execution'],
  reply: ResearchQuestionReply,
): Pick<CanvasExecutionView['execution'], 'questionReply' | 'questionReplies'> {
  const list = listExecutionQuestionReplies(execution);
  const idx = list.findIndex(item => item.callId === reply.callId);
  if (idx >= 0) list[idx] = reply;
  else list.push(reply);
  return {
    questionReply: reply,
    questionReplies: list,
  };
}

function reconcileSingleReply(view: CanvasExecutionView, reply: ResearchQuestionReply): ResearchQuestionReply {
  const turn = view.observation?.turn;
  if (view.observation?.sessionId !== reply.sessionId || turn?.requestId !== reply.requestId || turn.startSeq === undefined) {
    return reply;
  }
  const parsed = resolveObservedSession(view);
  if (!parsed) return reply;

  const calls = (parsed.toolCallRecords ?? []).filter(
    rec => rec.callId === reply.callId && isSeqWithinTurn(rec.seq, turn.startSeq!, turn.endSeq),
  );
  const results = (parsed.toolResultRecords ?? []).filter(
    rec => rec.callIds.includes(reply.callId) && isSeqWithinTurn(rec.seq, turn.startSeq!, turn.endSeq),
  );
  if (!results.length) return reply;

  const unknown = { ...reply, state: 'unknown' as const };
  if (calls.length !== 1 || calls[0].name !== 'ask_user_question' || results.length !== 1) return unknown;
  const callSeq = calls[0].seq!;
  const { seq: resultSeq, message, payload } = results[0];
  const source = message.source as { kind?: unknown; callId?: unknown } | undefined;
  if (
    resultSeq === undefined
    || resultSeq <= callSeq
    || message.toolCallId !== reply.callId
    || source?.kind !== 'tool'
    || source.callId !== reply.callId
    || message.isError !== false
    || !payload
  ) {
    return unknown;
  }
  if (reply.state === 'cancelled' && payload.cancelled === true) {
    return { ...reply, state: 'cancelled', error: undefined };
  }
  if (Array.isArray(payload.answers) && canonicalAnswersEqual(payload.answers, reply.answers)) {
    return { ...reply, state: 'recorded', error: undefined };
  }
  return unknown;
}

export function reconcileQuestionReplies(view: CanvasExecutionView): ResearchQuestionReply[] {
  return listExecutionQuestionReplies(view.execution).map(reply => reconcileSingleReply(view, reply));
}

/** An ended or disconnected presentation is readable from its real call,
 * without inventing an answer channel or pending state. */
function recordedQuestionCard(view: CanvasExecutionView) {
  const { execution, observation } = view;
  const turn = observation?.turn;
  if (!turn || observation?.sessionId !== execution.sessionId || turn.requestId !== execution.requestId
    || turn.userMessageId !== execution.userMessageId || turn.startSeq === undefined) return null;
  const parsed = resolveObservedSession(view);
  if (!parsed) return null;

  let latest: { callId: string; questions: ResearchQuestion[] } | null = null;
  for (const qa of parsed.qaCalls ?? []) {
    if (!isSeqWithinTurn(qa.seq, turn.startSeq, turn.endSeq) || !qa.questions?.length) continue;
    latest = {
      callId: qa.callId,
      questions: qa.questions,
    };
  }
  if (!latest || !execution.sessionId) return null;
  const reply = execution.questionReply;
  return {
    ...latest,
    key: reply?.callId === latest.callId ? reply.key : `recorded:${execution.sessionId}:${latest.callId}`,
    sessionId: execution.sessionId,
    kind: 'question',
    toolName: 'ask_user_question',
    reason: null,
    questionState: 'recorded',
    answerable: false,
  };
}

/** Native questions are control records. Only a logged call in this exact
 * request can expose an answer action, never a similar question's text. */
export function canvasQuestionCard(view: CanvasExecutionView | undefined) {
  const pending = view?.host?.interaction;
  if (view && !pending) return recordedQuestionCard(view);
  if (!view || !pending || pending.kind !== 'question' || !pending.questions || !pending.callId) return null;
  const { execution, observation } = view;
  const turn = observation?.turn;
  const parsed = turn?.startSeq !== undefined ? resolveObservedSession(view) : null;
  const logged = Boolean(
    turn?.startSeq !== undefined
    && (parsed?.qaCalls ?? []).some(
      qa => qa.callId === pending.callId
        && isSeqWithinTurn(qa.seq, turn.startSeq!, turn.endSeq)
        && Boolean(qa.questions && questionListsMatch(qa.questions, pending.questions!)),
    ),
  );
  const exact = execution.sessionId === pending.sessionId && execution.sessionId === observation?.sessionId
    && execution.requestId && execution.requestId === turn?.requestId && execution.userMessageId
    && execution.userMessageId === turn?.userMessageId && execution.userMessageId === observation?.userMessageId;
  const alreadyReplied = listExecutionQuestionReplies(execution).some(item => item.callId === pending.callId);
  return {
    ...pending,
    questions: pending.questions,
    callId: pending.callId,
    answerable: Boolean(exact && logged && pending.answerable && pending.questionState === 'open'
      && turn?.endSeq === undefined && !view.readError && !view.orphaned && !view.host?.removed && !view.host?.error
      && (!execution.task || execution.taskStatus?.status === 'active')
      && !alreadyReplied),
  };
}

export const researchQuestionReplyLimit = (question: Pick<ResearchQuestion, 'id'>) =>
  question.id.startsWith('explanation-choice:') ? 1000 : 12000;

export function prepareQuestionAnswer(
  view: CanvasExecutionView,
  key: string,
  answers: ResearchQuestionAnswer[],
): ResearchQuestionReply {
  const card = canvasQuestionCard(view);
  if (!card?.answerable || card.key !== key || !view.execution.requestId) {
    throw new Error('此提问已失效或归属未确认；请重新读取');
  }
  if (answers.length !== card.questions.length || new Set(answers.map(item => item.id)).size !== answers.length) {
    throw new Error('回复必须逐项对应原提问');
  }
  for (const question of card.questions) {
    const answer = answers.find(item => item.id === question.id);
    if (!answer || !Array.isArray(answer.selected)
      || answer.selected.some(label => !question.options?.some(option => option.label === label))
      || new Set(answer.selected).size !== answer.selected.length
      || (!question.multiSelect && answer.selected.length > 1)
      || (answer.custom !== undefined && (typeof answer.custom !== 'string' || answer.custom.length > researchQuestionReplyLimit(question)))) {
      throw new Error('回复包含无效选项或不支持的内容');
    }
    if (question.id.startsWith('scope-confirm:') && answer.selected.includes('确认此范围') && answer.custom) {
      throw new Error('确认范围时请清空补充说明；改变范围请选择“停止并修改”。');
    }
  }
  return {
    key,
    sessionId: card.sessionId,
    requestId: view.execution.requestId,
    callId: card.callId,
    answers: structuredClone(answers),
    state: 'submitting',
  };
}

// ---------------------------------------------------------------------------
// Live session Q&A turn interaction handlers (dsh track, zero pass-through wrappers)
// ---------------------------------------------------------------------------

async function settleLiveSessionQuestion(params: {
  nodeId: string;
  key: string;
  callId: string;
  unwritableError: string;
  missingChannelError: string;
  requireAnswerHandler: boolean;
  initialState: 'submitting' | 'cancelled';
  finalState: 'recorded' | 'cancelled';
  answers: ResearchQuestionAnswer[];
  deliver: (observer: CanvasHostObserver, questions: ReadonlyArray<{ id: string }>) => Promise<void>;
  deps?: Partial<CanvasTurnDeps>;
}): Promise<void> {
  const fallbackEntry = getLiveQaEntry(params.nodeId);
  const { store } = resolveCanvasTurnDeps({
    ...(fallbackEntry?.store ? { store: fallbackEntry.store } : {}),
    ...params.deps,
  });
  const initialState = store.store.getState();
  if (!initialState.projectId || !isTurnTargetWritable(initialState, initialState.projectId, params.nodeId)) {
    throw new Error(params.unwritableError);
  }
  const projectId = initialState.projectId;
  const entry = getLiveQaEntry(params.nodeId, projectId) ?? fallbackEntry;
  if (!entry?.observer || (params.requireAnswerHandler && !entry.observer.answerQuestion)) {
    throw new Error(params.missingChannelError);
  }

  const pendingReply: ResearchQuestionReply = {
    key: params.key,
    sessionId: entry.state.sessionId,
    requestId: params.nodeId,
    callId: params.callId,
    answers: structuredClone(params.answers),
    state: params.initialState,
  };
  const priorReplies = entry.state.replies.filter(r => r.callId !== params.callId);
  const optimisticReplies = [...priorReplies, pendingReply];
  updateLiveQaForNode(params.nodeId, { projectId, replies: optimisticReplies });

  try {
    const questions = entry.state.interaction?.questions ?? [];
    await params.deliver(entry.observer, questions);
    const settledReplies = optimisticReplies.map(r => (
      r.callId === params.callId ? { ...r, state: params.finalState } : r
    ));
    const rounds = updateLiveQaForNode(params.nodeId, {
      projectId,
      replies: settledReplies,
      interaction: null,
    });
    const latestState = store.store.getState();
    if (isTurnTargetWritable(latestState, projectId, params.nodeId)) {
      patchTurnNodeLive(store, projectId, params.nodeId, {
        sessionQaRounds: rounds,
        dshTurnState: 'running',
      });
    }
  } catch (error) {
    updateLiveQaForNode(params.nodeId, { projectId, replies: priorReplies });
    throw error;
  }
}

export async function answerLiveSessionQuestion(
  nodeId: string,
  key: string,
  callId: string,
  answers: ResearchQuestionAnswer[],
  options?: Partial<CanvasTurnDeps>,
): Promise<void> {
  return settleLiveSessionQuestion({
    nodeId,
    key,
    callId,
    unwritableError: '当前画布或节点不可编辑，无法提交提问回复。',
    missingChannelError: '当前会话未连接实时提问通道，请先刷新或打开宿主会话。',
    requireAnswerHandler: true,
    initialState: 'submitting',
    finalState: 'recorded',
    answers,
    deliver: async (observer) => {
      await observer.answerQuestion!(key, callId, answers);
    },
    deps: options,
  });
}

export async function cancelLiveSessionQuestion(
  nodeId: string,
  key: string,
  callId: string,
  options?: Partial<CanvasTurnDeps>,
): Promise<void> {
  return settleLiveSessionQuestion({
    nodeId,
    key,
    callId,
    unwritableError: '当前画布或节点不可编辑，无法取消提问。',
    missingChannelError: '当前会话未连接实时提问通道，无法取消提问。',
    requireAnswerHandler: false,
    initialState: 'cancelled',
    finalState: 'cancelled',
    answers: [],
    deliver: async (observer, questions) => {
      if (typeof observer.cancelQuestion === 'function') {
        await observer.cancelQuestion(key, callId);
      } else if (typeof observer.answerQuestion === 'function') {
        await observer.answerQuestion(key, callId, questions.map(q => ({ id: q.id, selected: [] })));
      }
    },
    deps: options,
  });
}
