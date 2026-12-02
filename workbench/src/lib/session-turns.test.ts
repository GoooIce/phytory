import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSessionLogDecoder,
  evidenceForTurn,
  extractToolResultCallId,
  parseSessionJsonl,
} from './session-turns.ts';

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

test('extractToolResultCallId prioritizes message.source.callId, then message.toolCallId, then data.callId', () => {
  assert.equal(
    extractToolResultCallId(
      { callId: 'from-data', message: { toolCallId: 'from-msg', source: { callId: 'from-src' } } },
      { toolCallId: 'from-msg', source: { callId: 'from-src' } },
    ),
    'from-src',
  );
  assert.equal(
    extractToolResultCallId(
      { callId: 'from-data', message: { toolCallId: 'from-msg' } },
      { toolCallId: 'from-msg' },
    ),
    'from-msg',
  );
  assert.equal(
    extractToolResultCallId({ callId: 'from-data' }, {}),
    'from-data',
  );
  assert.equal(
    extractToolResultCallId({ callId: 'from-data', message: { source: { callId: '' }, toolCallId: '' } }),
    'from-data',
  );
  assert.equal(extractToolResultCallId({}, null), null);
});

test('createSessionLogDecoder handles arbitrary chunk splits, CRLF, blank lines, malformed JSON, and non-destructive snapshot()', () => {
  const fullLog = [
    line({ type: 'session', id: 'sess-inc', cwd: '/repo/work' }),
    '',
    line({ type: 'session/title', data: { title: '增量测试' } }),
    line({ type: 'turn/start', seq: 1, data: { turn: 1 } }),
    line({ type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: 'rpc-1' }, content: [{ type: 'text', text: '第一步检查' }] } }),
    '{broken json line',
    line({ type: 'step/start', seq: 3, data: {} }),
    line({ type: 'tool/call', seq: 4, data: { callId: 'c1', name: 'read', arguments: JSON.stringify({ file_path: '/repo/work/data/a.csv' }) } }),
    line({ type: 'tool/result', seq: 5, data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: '1: x' }] }, meta: { path: '/repo/work/data/a.csv', lines: [{ number: 1, text: 'x' }] } } }),
    line({ type: 'tool/call', seq: 6, data: { callId: 'c2', name: 'bash', arguments: JSON.stringify({ command: 'echo ok' }) } }),
    line({ type: 'assistant/message', seq: 7, data: { message: { id: 'a1', content: [{ type: 'text', text: '进行中' }] }, usage: { total_tokens: 4200 } } }),
    line({ type: 'turn/end', seq: 8, data: { turn: 1, reason: { kind: 'completed' } } }),
  ].join('\r\n');

  const expected = parseSessionJsonl(fullLog);
  const decoder = createSessionLogDecoder();

  // Split into irregular tiny chunks (including mid-JSON-token, CRLF split, blank lines)
  const chunkSizes = [7, 13, 1, 29, 3, 41, 19, 64];
  let offset = 0;
  let midSnapshotChecked = false;
  let step = 0;
  while (offset < fullLog.length) {
    const size = chunkSizes[step % chunkSizes.length];
    decoder.appendChunk(fullLog.slice(offset, offset + size));
    offset += size;
    step += 1;
    const snap = decoder.snapshot();
    // Mutating returned snapshot must never corrupt decoder state
    snap.turns.forEach((t) => {
      t.tools.push({ name: 'mutated', call: '{}', result: '' });
    });
    if (!midSnapshotChecked && snap.turns.length === 1 && snap.turns[0].tools.length === 1 && !snap.turns[0].finished) {
      midSnapshotChecked = true;
      assert.equal(snap.turns[0].inFlightTools?.length ?? 0, 0);
    }
  }
  assert.equal(midSnapshotChecked, true);

  const finished = decoder.finish();
  assert.deepEqual(finished, expected);
  // snapshot() after finish() stays consistent and reset() clears state
  assert.deepEqual(decoder.snapshot(), expected);
  decoder.reset();
  assert.deepEqual(decoder.snapshot().turns, []);
  assert.equal(decoder.snapshot().sessionId, null);
});

test('createSessionLogDecoder captures enriched tool metadata, approvals, retries, in-flight tools, and token usage in one pass', () => {
  const events: Record<string, unknown>[] = [
    { type: 'session', id: 'sess-rich', cwd: '/work' },
    { type: 'turn/start', seq: 10, data: { turn: 1 } },
    { type: 'user/message', seq: 11, data: { id: 'u1', source: { kind: 'user', rpcId: 'rpc-rich' }, content: '执行分析' } },
    { type: 'step/start', seq: 12, data: {} },
    { type: 'llm/retry', seq: 13, data: { retry: 2, error: 'HTTP 429 rate limit' } },
    { type: 'tool/call', seq: 14, data: { callId: 'c-ok', name: 'read', arguments: JSON.stringify({ file_path: '/work/data/input.csv' }) } },
    { type: 'tool/result', seq: 15, data: { message: { toolCallId: 'c-ok', isError: false, content: [{ type: 'text', text: 'ok' }] }, meta: { path: '/work/data/input.csv', lines: [{ number: 1, text: 'h' }] } } },
    { type: 'tool/call', seq: 16, data: { callId: 'c-deny', name: 'write', arguments: JSON.stringify({ file_path: '/work/out.md' }) } },
    { type: 'approval/asked', seq: 17, data: { id: 'apr-1', toolName: 'write', callId: 'c-deny', reason: 'write file' } },
    { type: 'approval/decided', seq: 18, data: { id: 'apr-1', outcome: 'rejected' } },
    { type: 'tool/result', seq: 19, data: { callId: 'c-deny', message: { source: { kind: 'tool' }, isError: false, content: [{ type: 'text', text: 'denied' }] } } },
    { type: 'tool/call', seq: 20, data: { callId: 'c-inflight', name: 'bash', arguments: JSON.stringify({ command: 'python3 run.py' }) } },
    { type: 'assistant/message', seq: 21, data: { message: { id: 'a1', content: '正在运行' }, usage: { input_tokens: 1000, output_tokens: 250, cache_read_input_tokens: 500 } } },
  ];

  const decoder = createSessionLogDecoder();
  decoder.appendEvents(events);
  const snap = decoder.snapshot();

  assert.equal(snap.latestTokens, 1750);
  assert.deepEqual(snap.deniedCallIds, ['c-deny']);
  assert.equal(snap.turns.length, 1);
  const turn = snap.turns[0];
  assert.equal(turn.stepCount, 1);
  assert.equal(turn.completedToolCount, 2);
  assert.equal(turn.activeRetry, null); // cleared by tool/call, tool/result, assistant/message
  assert.equal(turn.tools.length, 2);
  assert.equal(turn.tools[0].callId, 'c-ok');
  assert.deepEqual(turn.tools[0].resultMeta, { path: '/work/data/input.csv', lines: [{ number: 1, text: 'h' }] });
  assert.equal(turn.tools[0].resultIsError, false);
  assert.equal(turn.tools[1].denied, true);
  assert.equal(turn.inFlightTools?.length, 1);
  assert.equal(turn.inFlightTools?.[0].callId, 'c-inflight');
  assert.equal(turn.inFlightTools?.[0].name, 'bash');
  assert.deepEqual(turn.approvals, [
    { id: 'apr-1', toolName: 'write', callId: 'c-deny', reason: 'write file', arguments: '{"file_path":"/work/out.md"}', outcome: 'rejected' },
  ]);

  // Verify appendEvents matches string parseSessionJsonl
  const textParsed = parseSessionJsonl(events.map(line).join('\n'));
  assert.deepEqual(snap, textParsed);
});

test('mutating nested objects on intermediate snapshot() does not corrupt ongoing decoding or finish()', () => {
  const part1 = [
    line({ type: 'session', id: 'sess-iso', cwd: '/repo/work' }),
    line({ type: 'turn/start', seq: 1, data: { turn: 1 } }),
    line({ type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: 'rpc-iso' }, content: [{ type: 'text', text: '检查并询问' }] } }),
    line({ type: 'tool/call', seq: 3, data: { callId: 'c-read-1', name: 'read_file', arguments: JSON.stringify({ file_path: '/repo/work/a.md' }) } }),
    line({
      type: 'tool/result',
      seq: 4,
      data: {
        message: { toolCallId: 'c-read-1', isError: false, content: [{ type: 'text', text: '1: ok' }] },
        meta: { path: '/repo/work/a.md', lines: [{ number: 1, text: 'ok' }] },
        error: { detail: 'none' },
      },
    }),
    line({ type: 'tool/call', seq: 5, data: { callId: 'c-qa-1', name: 'ask_user_question', arguments: { question: '继续？', options: ['是', '否'] } } }),
    line({
      type: 'tool/result',
      seq: 6,
      data: {
        message: { toolCallId: 'c-qa-1', isError: false, content: [{ type: 'text', text: '是' }] },
      },
    }),
  ].join('\n') + '\n';

  const part2 = [
    line({ type: 'assistant/message', seq: 7, data: { message: { id: 'a1', content: [{ type: 'text', text: '已完成' }] } } }),
    line({ type: 'turn/end', seq: 8, data: { turn: 1, reason: { kind: 'completed' } } }),
  ].join('\n');

  const fullLog = part1 + part2;
  const expected = parseSessionJsonl(fullLog);

  const decoder = createSessionLogDecoder();
  decoder.appendChunk(part1);
  const snap = decoder.snapshot();

  // Mutate nested fields on the intermediate snapshot
  (snap.turns[0].tools[0].resultMessage as Record<string, unknown>).isError = true;
  (snap.turns[0].tools[0].resultMeta as { lines: Array<Record<string, unknown>> }).lines.push({ number: 999, text: 'corrupted' });
  (snap.turns[0].tools[0].resultError as Record<string, unknown>).detail = 'mutated';
  (snap.toolSupplementsByCallId?.['c-read-1']?.meta as { lines: Array<Record<string, unknown>> }).lines.push({ number: 888 });
  (snap.qaCalls?.[0]?.rawArguments as { options: string[] }).options.push('corrupted');
  (snap.qaCalls?.[0]?.resultMessage as Record<string, unknown>).isError = true;

  decoder.appendChunk(part2);
  const finished = decoder.finish();

  assert.deepEqual(finished, expected);
});
