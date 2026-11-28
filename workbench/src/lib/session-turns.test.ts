import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evidenceForTurn, parseSessionJsonl } from './session-turns.ts';

function line(event: Record<string, unknown>): string {
  return JSON.stringify(event);
}

const answer = {
  answer_type: 'tool_result',
  tool: 'dataset_overview',
  data: { dataset_version: 'ds20261017.0', entity_types: 6 },
  summary: '数据集概览：6 个实体类型。',
};

function sessionLog(submitTools: Array<{ call: string; result: string }>): string {
  const events: string[] = [
    line({ type: 'session', id: 'sess-test', cwd: '/tmp/work' }),
    line({ type: 'turn/start', seq: 1, data: { turn: 1 } }),
    line({ type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'plugin' }, content: [{ type: 'text', text: 'runtime prompt' }] } }),
    line({ type: 'user/message', seq: 3, data: { id: 'u2', source: { kind: 'user' }, content: [{ type: 'text', text: '数据集概览？' }] } }),
    line({ type: 'assistant/message', seq: 4, data: { turn: 1, step: 1, message: { id: 'a1', content: [{ type: 'text', text: '先查一下。' }] } } }),
  ];
  submitTools.forEach((tool, index) => {
    const callId = `c${index + 1}`;
    events.push(line({ type: 'tool/call', seq: 5 + index * 2, data: { turn: 1, step: 1, callId, name: 'submit_answer', arguments: tool.call } }));
    events.push(line({ type: 'tool/result', seq: 6 + index * 2, data: { turn: 1, step: 1, message: { source: { callId }, content: [{ type: 'tool_result', content: [tool.result] }] } } }));
  });
  events.push(line({ type: 'turn/end', seq: 20, data: { turn: 1 } }));
  return events.join('\n');
}

test('a session turn recovers submit_answer into an EvidenceRecord', () => {
  const tools = [{ call: JSON.stringify({ answer }), result: JSON.stringify({ ok: true, answer }) }];
  const parsed = parseSessionJsonl(sessionLog(tools));
  assert.equal(parsed.sessionId, 'sess-test');
  assert.equal(parsed.turns.length, 1);
  const turn = parsed.turns[0];
  assert.equal(turn.question, '数据集概览？');
  assert.equal(turn.response, '先查一下。');
  assert.equal(turn.tools.length, 1);
  const { record, validation } = evidenceForTurn(turn, 'sess-test');
  assert.ok(record);
  assert.equal(record.kind, 'tool_result');
  assert.equal(record.summary.length > 0, true);
  assert.equal(record.provenance.sessionId, 'sess-test');
  assert.equal(validation?.state, 'validated');
  assert.equal(validation?.attempts.length, 1);
});

test('a failed then accepted submit becomes repaired with a diff', () => {
  const bad = { answer_type: 'tool_result', tool: 'dataset_overview', data: { dataset_version: 'v0' } };
  const tools = [
    { call: JSON.stringify({ answer: bad }), result: JSON.stringify({ ok: false, errors: [{ code: 'SCHEMA', message: 'dataset_version invalid' }] }) },
    { call: JSON.stringify({ answer }), result: JSON.stringify({ ok: true, answer }) },
  ];
  const turn = parseSessionJsonl(sessionLog(tools)).turns[0];
  const { record, validation } = evidenceForTurn(turn, 'sess-test');
  assert.ok(record);
  assert.equal(validation?.state, 'repaired');
  assert.equal(validation?.attempts.length, 2);
  assert.equal(validation?.attempts[0].ok, false);
  assert.equal(validation?.attempts[1].ok, true);
  assert.equal((validation?.attempts[0].diff ?? []).some((entry) => entry.path.includes('dataset_version')), true);
});

test('a failed-only turn yields validation without a record', () => {
  const bad = { answer_type: 'tool_result', tool: 'dataset_overview', data: {} };
  const tools = [{ call: JSON.stringify({ answer: bad }), result: JSON.stringify({ ok: false, errors: [{ code: 'SCHEMA', message: 'missing dataset_version' }] }) }];
  const turn = parseSessionJsonl(sessionLog(tools)).turns[0];
  const { record, validation } = evidenceForTurn(turn, 'sess-test');
  assert.equal(record, undefined);
  assert.equal(validation?.state, 'failed');
  assert.equal(validation?.attempts.length, 1);
});

test('plugin user messages do not open a turn; tool calls pair by callId', () => {
  const parsed = parseSessionJsonl(sessionLog([]));
  assert.equal(parsed.turns.length, 1);
  assert.equal(parsed.turns[0].question, '数据集概览？');
  assert.equal(parsed.turns[0].tools.length, 0);
});

test('tool projections preserve the native failure wrapper and exact call identity', () => {
  const message = { role: 'tool', toolCallId: 'lookup-1', source: { kind: 'tool', callId: 'lookup-1' }, isError: true,
    content: [{ type: 'text', text: '{"dataset_version":"frozen","items":[],"truncated":false}' }], id: 'result-1' };
  const log = [
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'u', source: { kind: 'user', rpcId: 'rpc' }, content: [{ type: 'text', text: 'Find Norbergenin' }] } },
    { type: 'tool/call', seq: 3, data: { callId: 'lookup-1', name: 'search_entities', arguments: '{"entity_type":"metabolite","query":"Norbergenin"}' } },
    { type: 'tool/result', seq: 4, data: { message } },
  ].map(line).join('\n');
  const tool = parseSessionJsonl(log).turns[0].tools[0];
  assert.equal(tool.callId, 'lookup-1');
  assert.deepEqual(tool.resultMessage, message);
  assert.equal(tool.result, '{"dataset_version":"frozen","items":[],"truncated":false}');
});
