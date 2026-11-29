import type { CanvasExecutionView } from './canvas-execution.ts';

export interface ResearchQuestion {
  id: string;
  question: string;
  header?: string;
  detail?: string;
  options?: { label: string; description?: string; recommended?: boolean }[];
  multiSelect?: boolean;
  recommendedOption?: string;
  recommendedOptions?: string[];
  recommendationRationale?: string;
}
export interface ResearchQuestionAnswer { id: string; selected: string[]; custom?: string }
export interface ResearchQuestionReply {
  key: string;
  sessionId: string;
  requestId: string;
  callId: string;
  answers: ResearchQuestionAnswer[];
  state: 'submitting' | 'submitted' | 'recorded' | 'cancelled' | 'unknown';
  error?: string;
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
  if (view.observation?.sessionId !== reply.sessionId || turn?.requestId !== reply.requestId || turn.startSeq === undefined) return reply;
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
    const canonical = (answers: ResearchQuestionAnswer[]) => answers.map(item => ({ id: item.id, selected: item.selected,
      ...(item.custom?.trim() ? { custom: item.custom } : {}) }));
    if (Array.isArray(result.answers) && JSON.stringify(canonical(result.answers)) === JSON.stringify(canonical(reply.answers))) {
      return { ...reply, state: 'recorded', error: undefined };
    }
  } catch { /* only a complete matching native result acknowledges delivery */ }
  return unknown;
}

export function reconcileQuestionReply(view: CanvasExecutionView): ResearchQuestionReply | undefined {
  const reply = view.execution.questionReply;
  if (!reply) return undefined;
  return reconcileSingleReply(view, reply);
}

export function reconcileQuestionReplies(view: CanvasExecutionView): ResearchQuestionReply[] {
  return listExecutionQuestionReplies(view.execution).map(reply => reconcileSingleReply(view, reply));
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
        id: item.id, question: item.question, options: item.options, multiSelect: item.multi_select ?? false,
      }));
      logged = JSON.stringify(normalized) === JSON.stringify(pending.questions.map(item => ({
        id: item.id, question: item.question, options: item.options, multiSelect: item.multiSelect ?? false,
      })));
    } catch { /* incomplete or invalid log tails cannot authorize a reply */ }
  }
  const exact = execution.sessionId === pending.sessionId && execution.sessionId === observation?.sessionId
    && execution.requestId && execution.requestId === turn?.requestId && execution.userMessageId
    && execution.userMessageId === turn?.userMessageId && execution.userMessageId === observation?.userMessageId;
  const alreadyReplied = listExecutionQuestionReplies(execution).some(item => item.callId === pending.callId);
  return { ...pending, questions: pending.questions, callId: pending.callId,
    answerable: Boolean(exact && logged && pending.answerable && pending.questionState === 'open'
      && turn?.endSeq === undefined && !view.readError && !view.orphaned && !view.host?.removed && !view.host?.error
      && (!execution.task || execution.taskStatus?.status === 'active')
      && !alreadyReplied),
  };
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
      latest = { callId: event.data.callId, questions: args.questions.map((item: ResearchQuestion & { multi_select?: boolean }) => ({
        ...item, multiSelect: item.multi_select === true,
      })) };
    } catch { /* malformed historical control text remains in the raw trace */ }
  }
  if (!latest || !execution.sessionId) return null;
  const reply = execution.questionReply;
  return { ...latest, key: reply?.callId === latest.callId ? reply.key : `recorded:${execution.sessionId}:${latest.callId}`,
    sessionId: execution.sessionId, kind: 'question', toolName: 'ask_user_question', reason: null,
    questionState: 'recorded', answerable: false,
  };
}

export const researchQuestionReplyLimit = (question: Pick<ResearchQuestion, 'id'>) => question.id.startsWith('explanation-choice:') ? 1000 : 12000;

export function prepareQuestionAnswer(view: CanvasExecutionView, key: string, answers: ResearchQuestionAnswer[]): ResearchQuestionReply {
  const card = canvasQuestionCard(view);
  if (!card?.answerable || card.key !== key || !view.execution.requestId) throw new Error('此提问已失效或归属未确认；请重新读取');
  if (answers.length !== card.questions.length || new Set(answers.map(item => item.id)).size !== answers.length) throw new Error('回复必须逐项对应原提问');
  for (const question of card.questions) {
    const answer = answers.find(item => item.id === question.id);
    if (!answer || !Array.isArray(answer.selected) || answer.selected.some(label => !question.options?.some(option => option.label === label))
      || new Set(answer.selected).size !== answer.selected.length || (!question.multiSelect && answer.selected.length > 1)
      || (answer.custom !== undefined && (typeof answer.custom !== 'string' || answer.custom.length > researchQuestionReplyLimit(question)))) {
      throw new Error('回复包含无效选项或不支持的内容');
    }
    if (question.id.startsWith('scope-confirm:') && answer.selected.includes('确认此范围') && answer.custom) {
      throw new Error('确认范围时请清空补充说明；改变范围请选择“停止并修改”。');
    }
  }
  return { key, sessionId: card.sessionId, requestId: view.execution.requestId, callId: card.callId,
    answers: structuredClone(answers), state: 'submitting' };
}
