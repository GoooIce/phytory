import type {
  ResearchQuestion,
  ResearchQuestionAnswer,
  ResearchQuestionReply,
} from '../canvas-execution-state.ts';
import type { ExecutionObservation } from '../structured-research/index.ts';
import type { CanvasHostSnapshot } from '../host-bridge.ts';
import { extractSessionQaRounds, type SessionQaRound } from '../session-qa-rounds.ts';
import {
  isTurnTargetWritable,
  type CanvasApprovalCard,
  type CanvasApprovalDecision,
  type CanvasExecutionView,
  type LiveQuestionTarget,
  type TurnLifecyclePorts,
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
// Native ask_user_question card & reconciliation (absorbed from canvas-question.ts)
// ---------------------------------------------------------------------------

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
  const calls: { seq: number; name: string }[] = [];
  const results: { seq: number; message: any }[] = [];
  for (const line of (view.log ?? '').split('\n')) {
    try {
      const event = JSON.parse(line);
      if (typeof event.seq !== 'number' || event.seq < turn.startSeq
        || (turn.endSeq !== undefined && event.seq > turn.endSeq)) continue;
      if (event.type === 'tool/call' && event.data?.callId === reply.callId) {
        calls.push({ seq: event.seq, name: event.data.name });
      }
      const message = event.data?.message;
      if (event.type === 'tool/result' && (message?.toolCallId === reply.callId || message?.source?.callId === reply.callId)) {
        results.push({ seq: event.seq, message });
      }
    } catch { /* incomplete log tails cannot acknowledge delivery */ }
  }
  if (!results.length) return reply;
  const unknown = { ...reply, state: 'unknown' as const };
  if (calls.length !== 1 || calls[0].name !== 'ask_user_question' || results.length !== 1) return unknown;
  const { seq, message } = results[0];
  if (seq <= calls[0].seq || message.toolCallId !== reply.callId || message.source?.kind !== 'tool'
    || message.source.callId !== reply.callId || message.isError !== false) return unknown;
  try {
    const text = message.content?.filter((part: { type: string }) => part.type === 'text').map((part: { text: string }) => part.text).join('');
    const result = JSON.parse(text);
    if (reply.state === 'cancelled' && result.cancelled === true) {
      return { ...reply, state: 'cancelled', error: undefined };
    }
    // Native service strips blank custom text; compare the canonical batch.
    const canonical = (answers: ResearchQuestionAnswer[]) => answers.map(item => ({
      id: item.id,
      selected: item.selected,
      ...(item.custom?.trim() ? { custom: item.custom } : {}),
    }));
    if (Array.isArray(result.answers) && JSON.stringify(canonical(result.answers)) === JSON.stringify(canonical(reply.answers))) {
      return { ...reply, state: 'recorded', error: undefined };
    }
  } catch { /* only a complete matching native result acknowledges delivery */ }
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
  let latest: { callId: string; questions: ResearchQuestion[] } | null = null;
  for (const line of (view.log ?? '').split('\n')) {
    try {
      const event = JSON.parse(line);
      if (event.type !== 'tool/call' || event.data?.name !== 'ask_user_question' || typeof event.data.callId !== 'string'
        || typeof event.seq !== 'number' || event.seq < turn.startSeq || (turn.endSeq !== undefined && event.seq > turn.endSeq)) continue;
      const args = typeof event.data.arguments === 'string' ? JSON.parse(event.data.arguments) : event.data.arguments;
      if (!Array.isArray(args.questions) || !args.questions.length || args.questions.some((item: ResearchQuestion) =>
        !item || typeof item.id !== 'string' || typeof item.question !== 'string'
        || (item.options !== undefined && (!Array.isArray(item.options) || item.options.some(option => typeof option?.label !== 'string'))))) continue;
      latest = {
        callId: event.data.callId,
        questions: args.questions.map((item: ResearchQuestion & { multi_select?: boolean }) => ({
          ...item,
          multiSelect: item.multi_select === true,
        })),
      };
    } catch { /* malformed historical control text remains in the raw trace */ }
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
  let logged = false;
  for (const line of (view.log ?? '').split('\n')) {
    try {
      const event = JSON.parse(line);
      if (event?.type !== 'tool/call' || event.data?.callId !== pending.callId || event.data?.name !== 'ask_user_question'
        || typeof event.seq !== 'number' || turn?.startSeq === undefined || event.seq < turn.startSeq
        || (turn.endSeq !== undefined && event.seq > turn.endSeq)) continue;
      const args = typeof event.data.arguments === 'string' ? JSON.parse(event.data.arguments) : event.data.arguments;
      const normalized = args.questions?.map((item: ResearchQuestion & { multi_select?: boolean }) => ({
        id: item.id,
        question: item.question,
        options: item.options,
        multiSelect: item.multi_select ?? false,
      }));
      logged = JSON.stringify(normalized) === JSON.stringify(pending.questions.map(item => ({
        id: item.id,
        question: item.question,
        options: item.options,
        multiSelect: item.multiSelect ?? false,
      })));
    } catch { /* incomplete or invalid log tails cannot authorize a reply */ }
  }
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
// Live session Q&A turn interaction helpers (dsh track)
// ---------------------------------------------------------------------------

export async function answerTurnLiveQuestion(
  target: LiveQuestionTarget,
  answers: ResearchQuestionAnswer[],
  ports: Pick<TurnLifecyclePorts, 'graph'>,
): Promise<{ rounds: SessionQaRound[]; replies: ResearchQuestionReply[] }> {
  const initialCtx = ports.graph.getActiveContext();
  if (!isTurnTargetWritable(initialCtx, target.projectId, target.nodeId)) {
    throw new Error('当前画布或节点不可编辑，无法提交提问回复。');
  }
  if (!target.observer.answerQuestion) {
    throw new Error('当前会话未连接实时提问通道，请先刷新或打开宿主会话。');
  }

  const reply: ResearchQuestionReply = {
    key: target.key,
    sessionId: target.sessionId,
    requestId: target.nodeId,
    callId: target.callId,
    answers: structuredClone(answers),
    state: 'submitting',
  };
  const nextReplies = [...(target.existingReplies ?? []).filter(r => r.callId !== target.callId), reply];
  await target.observer.answerQuestion(target.key, target.callId, answers);
  const submittedReplies = nextReplies.map(r => (r.callId === target.callId ? { ...r, state: 'recorded' as const } : r));
  const rounds = extractSessionQaRounds({
    parsed: target.parsedSession ?? null,
    log: target.logText ?? '',
    activeInteraction: null,
    replies: submittedReplies,
    sessionId: target.sessionId,
  });

  const latestCtx = ports.graph.getActiveContext();
  if (isTurnTargetWritable(latestCtx, target.projectId, target.nodeId)) {
    ports.graph.patchNodeDataLive(target.projectId, target.nodeId, {
      sessionQaRounds: rounds,
      dshTurnState: 'running',
    });
  }
  return { rounds, replies: submittedReplies };
}

export async function cancelTurnLiveQuestion(
  target: LiveQuestionTarget,
  questions: ReadonlyArray<{ id: string }>,
  ports: Pick<TurnLifecyclePorts, 'graph'>,
): Promise<{ rounds: SessionQaRound[]; replies: ResearchQuestionReply[] }> {
  const initialCtx = ports.graph.getActiveContext();
  if (!isTurnTargetWritable(initialCtx, target.projectId, target.nodeId)) {
    throw new Error('当前画布或节点不可编辑，无法取消提问。');
  }

  const reply: ResearchQuestionReply = {
    key: target.key,
    sessionId: target.sessionId,
    requestId: target.nodeId,
    callId: target.callId,
    answers: [],
    state: 'cancelled',
  };
  const nextReplies = [...(target.existingReplies ?? []).filter(r => r.callId !== target.callId), reply];

  if (typeof target.observer.cancelQuestion === 'function') {
    await target.observer.cancelQuestion(target.key, target.callId);
  } else if (typeof target.observer.answerQuestion === 'function') {
    await target.observer.answerQuestion(target.key, target.callId, questions.map(q => ({ id: q.id, selected: [] })));
  }

  const rounds = extractSessionQaRounds({
    parsed: target.parsedSession ?? null,
    log: target.logText ?? '',
    activeInteraction: null,
    replies: nextReplies,
    sessionId: target.sessionId,
  });

  const latestCtx = ports.graph.getActiveContext();
  if (isTurnTargetWritable(latestCtx, target.projectId, target.nodeId)) {
    ports.graph.patchNodeDataLive(target.projectId, target.nodeId, {
      sessionQaRounds: rounds,
      dshTurnState: 'running',
    });
  }
  return { rounds, replies: nextReplies };
}
