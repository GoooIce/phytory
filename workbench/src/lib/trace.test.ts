import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSessionJsonl } from './session-turns.ts';
import { traceRowsFromJsonl, traceSummary } from './trace.ts';

const LOG = [
  JSON.stringify({ type: 'session', id: 's1', cwd: '/tmp' }),
  JSON.stringify({ type: 'turn/start', seq: 1, data: { turn: 1 } }),
  JSON.stringify({ type: 'user/message', seq: 2, data: { content: [{ type: 'text', text: 'Norbergenin 的邻域？' }] } }),
  JSON.stringify({ type: 'tool/call', seq: 3, data: { name: 'query_neighborhood', input: { q: 'Norbergenin' } } }),
  JSON.stringify({ type: 'tool/result', seq: 4, data: { name: 'query_neighborhood', content: '{"relations":[]}' } }),
  JSON.stringify({ type: 'assistant/message', seq: 5, data: { content: '未找到关系。' } }),
  JSON.stringify({ type: 'turn/end', seq: 6, data: { turn: 1 } }),
  JSON.stringify({ type: 'runtime/error', seq: 7, data: { message: 'boom' } }),
  'not json',
].join('\n');

test('trace rows keep user, assistant, tool, turn and error events in order', () => {
  const rows = traceRowsFromJsonl(LOG);
  assert.deepEqual(rows.map((row) => row.role), ['turn', 'user', 'tool', 'tool', 'assistant', 'turn', 'event']);
  assert.equal(rows[1].text, 'Norbergenin 的邻域？');
  assert.equal(rows[2].tool, 'query_neighborhood');
  assert.equal(rows[3].status, 'ok');
  assert.equal(rows[6].status, 'error');
  const summary = traceSummary(rows);
  assert.deepEqual(summary, { turns: 1, user: 1, assistant: 1, tools: 2, errors: 1 });
});

test('a malformed log yields no rows rather than throwing', () => {
  assert.deepEqual(traceRowsFromJsonl('not json\n{"type":"session"}'), []);
});

test('native assistant/message exposes the controlled answer nested in data.message', () => {
  const log = [
    { type: 'turn/start', seq: 30, data: { turn: 2 } },
    { type: 'user/message', seq: 33, data: { content: [{ type: 'text', text: '#111 受控验收：记录筛选条件' }] } },
    { type: 'assistant/message', seq: 35, data: { turn: 2, step: 1, message: { role: 'assistant', content: [
      { type: 'text', text: 'TICKET111_CONDITION：低氮组；受控界面验收文本，无科学结论。' },
    ] } } },
  ].map(event => JSON.stringify(event)).join('\n');
  const rows = traceRowsFromJsonl(log);
  assert.equal(rows.find(row => row.role === 'assistant')?.text, 'TICKET111_CONDITION：低氮组；受控界面验收文本，无科学结论。');
});

test('parseSessionJsonl({ includeTrace: true }) matches traceRowsFromJsonl including snake_case aliases and caps traceRows at 400 without truncating turns', () => {
  const aliasLog = [
    JSON.stringify({ type: 'turn_start', seq: 1, data: { turn: 1 } }),
    JSON.stringify({ type: 'user_message', seq: 2, text: 'fallback event data' }),
    JSON.stringify({ type: 'tool_use', seq: 3, data: { name: 'read', input: { path: 'a.md' } } }),
    JSON.stringify({ type: 'tool_result', seq: 4, data: { name: 'read', output: 'ok' } }),
    JSON.stringify({ type: 'assistant_message', seq: 5, data: { text: 'done' } }),
    JSON.stringify({ type: 'turn_end', seq: 6, data: { turn: 1 } }),
  ].join('\n');

  const parsedAlias = parseSessionJsonl(aliasLog, { includeTrace: true });
  assert.deepEqual(parsedAlias.traceRows, traceRowsFromJsonl(aliasLog));
  assert.equal(parsedAlias.traceRows?.length, 6);
  assert.equal(parsedAlias.traceRows?.[1].text, 'fallback event data');

  // > 400 events: traceRows caps at 400, while turn 2 at line 403+ is still fully decoded
  const manyLines: string[] = [
    JSON.stringify({ type: 'session', id: 'sess-400', cwd: '/tmp' }),
    JSON.stringify({ type: 'turn/start', seq: 1, data: { turn: 1 } }),
    JSON.stringify({ type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: 'rpc-1' }, content: 'Turn 1' } }),
  ];
  for (let i = 0; i < 400; i += 1) {
    manyLines.push(JSON.stringify({ type: 'step/start', seq: 10 + i, data: {} }));
  }
  manyLines.push(
    JSON.stringify({ type: 'turn/end', seq: 500, data: { turn: 1, reason: { kind: 'completed' } } }),
    JSON.stringify({ type: 'turn/start', seq: 501, data: { turn: 2 } }),
    JSON.stringify({ type: 'user/message', seq: 502, data: { id: 'u2', source: { kind: 'user', rpcId: 'rpc-2' }, content: 'Turn 2 after 400' } }),
    JSON.stringify({ type: 'assistant/message', seq: 503, data: { message: { id: 'a2', content: 'Answer 2' } } }),
    JSON.stringify({ type: 'turn/end', seq: 504, data: { turn: 2, reason: { kind: 'completed' } } }),
  );
  const fullLog = manyLines.join('\n');
  const parsedMany = parseSessionJsonl(fullLog, { includeTrace: true });
  assert.equal(parsedMany.traceRows?.length, 400);
  assert.equal(parsedMany.turns.length, 2);
  assert.equal(parsedMany.turns[1].question, 'Turn 2 after 400');
  assert.equal(parsedMany.turns[1].response, 'Answer 2');
});
