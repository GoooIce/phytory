import assert from 'node:assert/strict';
import test from 'node:test';
import { canvasQuestionCard, prepareQuestionAnswer, reconcileQuestionReplies, reconcileQuestionReply, upsertExecutionQuestionReply } from './canvas-question.ts';
import type { CanvasExecutionView } from './canvas-execution.ts';

const questions = [{ id: 'condition', question: '选择哪种条件？', options: [{ label: 'ln' }, { label: 'nn' }] }];
const view: CanvasExecutionView = {
  execution: { version: 1, projectId: 'p', nodeId: 'q', attemptId: 'a', startedAt: 'today', delivery: 'accepted',
    observation: 'running', sessionId: 's', requestId: 'rpc', userMessageId: 'u' },
  host: { openState: 'open', running: true, removed: false, error: null, interaction: {
    key: 'question:s:c', kind: 'question', sessionId: 's', callId: 'c', toolName: null, reason: null,
    answerable: true, questions, questionState: 'open',
  } },
  observation: { sessionId: 's', status: 'running', userMessageId: 'u', approvals: [], turn: {
    index: 0, turn: 1, startSeq: 1, question: 'Q', response: '', tools: [], itemIds: ['u'], requestId: 'rpc', userMessageId: 'u',
  } },
  log: JSON.stringify({ type: 'tool/call', seq: 3, data: { callId: 'c', name: 'ask_user_question', arguments: JSON.stringify({ questions }) } }),
};

test('a native clarification requires the exact durable request and call before answering', () => {
  assert.equal(canvasQuestionCard(view)?.answerable, true);
  assert.deepEqual(prepareQuestionAnswer(view, 'question:s:c', [{ id: 'condition', selected: ['ln'] }]).answers,
    [{ id: 'condition', selected: ['ln'] }]);
  for (const patch of [{ sessionId: 'other' }, { callId: 'other' }, { kind: 'plan-review' }, { answerable: false }, { questionState: 'continued' }]) {
    const changed = { ...view, host: { ...view.host!, interaction: { ...view.host!.interaction!, ...patch } } };
    assert.equal(canvasQuestionCard(changed)?.answerable ?? false, false);
    assert.throws(() => prepareQuestionAnswer(changed, 'question:s:c', [{ id: 'condition', selected: ['ln'] }]));
  }
  for (const patch of [{ log: '' }, { readError: 'disconnected' }, { observation: undefined },
    { execution: { ...view.execution, requestId: 'other' } }, { orphaned: true }]) {
    assert.equal(canvasQuestionCard({ ...view, ...patch })?.answerable ?? false, false);
  }
});

test('scope confirmation and explanation reasons fail locally before an unusable native reply is sent', () => {
  const withQuestion = (id: string, labels: string[]) => {
    const qs = [{ id, question: '核对选择', options: labels.map(label => ({ label })) }];
    return { ...view, host: { ...view.host!, interaction: { ...view.host!.interaction!, questions: qs } },
      log: JSON.stringify({ type: 'tool/call', seq: 3, data: { callId: 'c', name: 'ask_user_question', arguments: JSON.stringify({ questions: qs }) } }) };
  };
  const scope = withQuestion('scope-confirm:proposal', ['确认此范围', '停止并修改']);
  assert.throws(() => prepareQuestionAnswer(scope, 'question:s:c', [{ id: 'scope-confirm:proposal', selected: ['确认此范围'], custom: '改变范围' }]), /范围/);
  assert.equal(canvasQuestionCard(scope)?.answerable, true);
  const choice = withQuestion('explanation-choice:proposal', ['关注调整稳健']);
  const reply = { id: 'explanation-choice:proposal', selected: ['关注调整稳健'], custom: '理'.repeat(1000) };
  assert.equal(prepareQuestionAnswer(choice, 'question:s:c', [reply]).answers[0].custom, reply.custom);
  assert.throws(() => prepareQuestionAnswer(choice, 'question:s:c', [{ ...reply, custom: '理'.repeat(1001) }]), /无效|内容/);
});

test('only the matching native tool result acknowledges a submitted clarification', () => {
  const reply = prepareQuestionAnswer(view, 'question:s:c', [{ id: 'condition', selected: ['ln'] }]);
  const result = (callId: string) => JSON.stringify({ type: 'tool/result', seq: 4, data: { message: { toolCallId: callId,
    source: { kind: 'tool', callId }, isError: false,
    content: [{ type: 'text', text: JSON.stringify({ answers: reply.answers }) }] } } });
  const pending = { ...view, execution: { ...view.execution, questionReply: reply }, log: `${view.log}\n${result('other')}` };
  assert.equal(reconcileQuestionReply(pending)?.state, 'submitting');
  assert.equal(reconcileQuestionReply({ ...pending, log: `${view.log}\n${result('c')}` })?.state, 'recorded');
  assert.equal(reconcileQuestionReply({ ...pending, observation: { ...view.observation!, sessionId: 'wrong' }, log: result('c') })?.state, 'submitting');
});

test('clarification acknowledgement rejects conflicting native identities and duplicate calls or results', () => {
  const reply = prepareQuestionAnswer(view, 'question:s:c', [{ id: 'condition', selected: ['ln'] }]);
  const message = { toolCallId: 'c', source: { kind: 'tool', callId: 'c' }, isError: false,
    content: [{ type: 'text', text: JSON.stringify({ answers: reply.answers }) }] };
  const result = (value: unknown, seq = 4) => JSON.stringify({ type: 'tool/result', seq, data: { message: value } });
  const state = (log: string) => reconcileQuestionReply({ ...view, execution: { ...view.execution, questionReply: reply }, log })?.state;
  for (const changed of [
    { ...message, source: { kind: 'tool', callId: 'OTHER' } },
    { ...message, source: { kind: 'user', callId: 'c' } },
    { ...message, source: undefined },
    { ...message, toolCallId: 'OTHER' },
    { ...message, isError: true },
    { ...message, content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'condition', selected: ['nn'] }] }) }] },
  ]) assert.equal(state(`${view.log}\n${result(changed)}`), 'unknown');
  assert.equal(state(result(message)), 'unknown', 'a result without its question call cannot acknowledge');
  assert.equal(state(`${view.log}\n${view.log}\n${result(message)}`), 'unknown');
  assert.equal(state(`${view.log}\n${result(message)}\n${result(message, 5)}`), 'unknown');
  assert.equal(state(`${view.log}\n${result(message)}\n${result({ ...message, isError: true }, 5)}`), 'unknown');
  assert.equal(state(`${view.log}\n${result(message, 2)}`), 'unknown', 'the result must follow the actual call');
  assert.equal(state(`${view.log}\n${result(message)}`), 'recorded');
});

test('a clarification result without an explicit native success flag remains unknown', () => {
  const reply = prepareQuestionAnswer(view, 'question:s:c', [{ id: 'condition', selected: ['ln'] }]);
  const message = { toolCallId: 'c', source: { kind: 'tool', callId: 'c' },
    content: [{ type: 'text', text: JSON.stringify({ answers: reply.answers }) }] };
  const log = `${view.log}\n${JSON.stringify({ type: 'tool/result', seq: 4, data: { message } })}`;
  for (const prior of [reply, { ...reply, state: 'recorded' as const }]) {
    assert.equal(reconcileQuestionReply({ ...view, execution: { ...view.execution, questionReply: prior }, log })?.state, 'unknown');
  }
});

test('a vanished native presentation keeps its actual question readable without an answer action', () => {
  const ended = { ...view, host: { ...view.host!, interaction: null }, observation: { ...view.observation!,
    status: 'ended' as const, turn: { ...view.observation!.turn!, endSeq: 5 } } };
  assert.equal(canvasQuestionCard(ended)?.questions[0].question, '选择哪种条件？');
  assert.equal(canvasQuestionCard(ended)?.answerable, false);
  assert.throws(() => prepareQuestionAnswer(ended, 'question:s:c', [{ id: 'condition', selected: ['ln'] }]));
  assert.equal(canvasQuestionCard({ ...ended, observation: { ...ended.observation, sessionId: 'other' } }), null);
});

test('skip is explicit, malformed or duplicate answers never reach the native answer channel', () => {
  assert.deepEqual(prepareQuestionAnswer(view, 'question:s:c', [{ id: 'condition', selected: [] }]).answers,
    [{ id: 'condition', selected: [] }]);
  for (const answers of [[], [{ id: 'wrong', selected: [] }], [{ id: 'condition', selected: ['invented'] }],
    [{ id: 'condition', selected: ['ln', 'nn'] }], [{ id: 'condition', selected: ['ln', 'ln'] }]]) {
    assert.throws(() => prepareQuestionAnswer(view, 'question:s:c', answers));
  }
  const submission = prepareQuestionAnswer(view, 'question:s:c', [{ id: 'condition', selected: ['nn'] }]);
  assert.equal(canvasQuestionCard({ ...view, execution: { ...view.execution, questionReply: submission } })?.answerable, false);
  assert.throws(() => prepareQuestionAnswer(view, 'stale-key', [{ id: 'condition', selected: ['ln'] }]));
});

test('multi-turn ask_user_question allows unlimited sequential callIds on one continuous session', () => {
  const q1Reply = prepareQuestionAnswer(view, 'question:s:c', [{ id: 'condition', selected: ['ln'] }]);
  const q2 = [{ id: 'depth', question: '第 2 轮：是否同时验证边界？', options: [{ label: '是' }, { label: '否' }] }];
  const round2Log = [
    view.log,
    JSON.stringify({ type: 'tool/result', seq: 4, data: { message: { toolCallId: 'c', source: { kind: 'tool', callId: 'c' }, isError: false, content: [{ type: 'text', text: JSON.stringify({ answers: q1Reply.answers }) }] } } }),
    JSON.stringify({ type: 'tool/call', seq: 5, data: { callId: 'c2', name: 'ask_user_question', arguments: JSON.stringify({ questions: q2 }) } }),
  ].join('\n');

  const round2View: CanvasExecutionView = {
    ...view,
    execution: {
      ...view.execution,
      ...upsertExecutionQuestionReply(view.execution, { ...q1Reply, state: 'recorded' }),
    },
    host: {
      ...view.host!,
      interaction: {
        key: 'question:s:c2',
        kind: 'question',
        sessionId: 's',
        callId: 'c2',
        toolName: 'ask_user_question',
        reason: null,
        answerable: true,
        questions: q2,
        questionState: 'open',
      },
    },
    log: round2Log,
  };

  // Round 2 with a new callId must be answerable even though Round 1 was already recorded!
  assert.equal(canvasQuestionCard(round2View)?.answerable, true);
  const q2Reply = prepareQuestionAnswer(round2View, 'question:s:c2', [{ id: 'depth', selected: ['是'] }]);
  const withTwo = {
    ...round2View,
    execution: {
      ...round2View.execution,
      ...upsertExecutionQuestionReply(round2View.execution, q2Reply),
    },
    log: `${round2Log}\n${JSON.stringify({ type: 'tool/result', seq: 6, data: { message: { toolCallId: 'c2', source: { kind: 'tool', callId: 'c2' }, isError: false, content: [{ type: 'text', text: JSON.stringify({ answers: q2Reply.answers }) }] } } })}`,
  };
  const reconciled = reconcileQuestionReplies(withTwo);
  assert.equal(reconciled.length, 2);
  assert.equal(reconciled[0].state, 'recorded');
  assert.equal(reconciled[1].state, 'recorded');
});
