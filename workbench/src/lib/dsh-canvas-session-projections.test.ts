import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractRunningTurnTrail,
  summarizeRunningTurnActivity,
} from './dsh-canvas-session.ts';
import { createSessionLogDecoder } from './session-turns.ts';

test('extractRunningTurnTrail resolves message.toolCallId-only tool/result and unmatched fallback across ParsedSession and raw log', () => {
  const events = [
    { type: 'session', id: 'sess-trail' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: 'rpc-t' }, content: '开始分析' } },
    { type: 'step/start', seq: 3, data: {} },
    { type: 'tool/call', seq: 4, data: { callId: 'c1', name: 'read', arguments: JSON.stringify({ file_path: '/repo/a.csv' }) } },
    { type: 'tool/call', seq: 5, data: { callId: 'c2', name: 'bash', arguments: JSON.stringify({ command: 'ls', description: '检查目录' }) } },
    // c1 finishes via message.toolCallId ONLY (no data.callId, no message.source.callId)
    { type: 'tool/result', seq: 6, data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'ok' }] } } },
  ];
  const decoder = createSessionLogDecoder();
  decoder.appendEvents(events);
  const parsed = decoder.snapshot();
  const turn = parsed.turns[0];
  const rawLog = events.map((e) => JSON.stringify(e)).join('\n');

  const expected = [
    { seq: 4, step: 1, tool: 'read', detail: 'a.csv', status: 'done' },
    { seq: 5, step: 1, tool: 'bash', detail: '检查目录', status: 'running' },
  ];
  assert.deepEqual(extractRunningTurnTrail(parsed, turn, 6), expected);
  assert.deepEqual(extractRunningTurnTrail(rawLog, turn, 6), expected);

  // Unmatched tool/result without callId marks last running entry done
  const unmatchedEvents = [
    ...events,
    { type: 'tool/result', seq: 7, data: { message: { content: [{ type: 'text', text: 'done' }] } } },
  ];
  const dec2 = createSessionLogDecoder();
  dec2.appendEvents(unmatchedEvents);
  const snap2 = dec2.snapshot();
  assert.deepEqual(extractRunningTurnTrail(snap2, snap2.turns[0], 6), [
    { seq: 4, step: 1, tool: 'read', detail: 'a.csv', status: 'done' },
    { seq: 5, step: 1, tool: 'bash', detail: '检查目录', status: 'done' },
  ]);
});

test('summarizeRunningTurnActivity projects step/start, llm/retry HTTP 429 hint, retry clearing, and zero-turn logs', () => {
  const retryEvents = [
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'step/start', seq: 2, data: {} },
    { type: 'llm/retry', seq: 3, data: { retry: 2, error: 'Server returned HTTP 429 Too Many Requests' } },
  ];
  const dec = createSessionLogDecoder();
  dec.appendEvents(retryEvents);
  const zeroTurnSnap = dec.snapshot();
  assert.equal(zeroTurnSnap.turns.length, 0);
  const rawRetry = retryEvents.map((e) => JSON.stringify(e)).join('\n');

  assert.equal(
    summarizeRunningTurnActivity(zeroTurnSnap, null),
    '第 1 步 · 模型请求波动（HTTP 429），正在第 2 次自动重试…',
  );
  assert.equal(
    summarizeRunningTurnActivity(rawRetry, null),
    '第 1 步 · 模型请求波动（HTTP 429），正在第 2 次自动重试…',
  );

  // Next step/start + tool/call clears activeRetry and reports pending tool
  dec.appendEvents([
    { type: 'user/message', seq: 4, data: { id: 'u1', source: { kind: 'user', rpcId: 'rpc-r' }, content: 'Q' } },
    { type: 'step/start', seq: 5, data: {} },
    { type: 'tool/call', seq: 6, data: { callId: 'c1', name: 'read', arguments: JSON.stringify({ file_path: '/w/data.csv' }) } },
  ]);
  const snapWithTool = dec.snapshot();
  assert.equal(
    summarizeRunningTurnActivity(snapWithTool, snapWithTool.turns[0]),
    '第 2 步 · 正在执行工具 read：data.csv（已完成 0 次工具调用）',
  );

  // tool/result clears pending tool and summarizes completed tool
  dec.appendEvent({
    type: 'tool/result',
    seq: 7,
    data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: 'ok' }] } },
  });
  const snapAfterTool = dec.snapshot();
  assert.equal(
    summarizeRunningTurnActivity(snapAfterTool, snapAfterTool.turns[0]),
    '第 2 步 · 模型正在综合 read（data.csv） 结果（已完成 1 次工具调用）',
  );
});
