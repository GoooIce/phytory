import { test } from 'node:test';
import assert from 'node:assert/strict';
import { observeExecution } from './execution-observation.ts';

const event = (type: string, seq: number, data: unknown) => JSON.stringify({ type, seq, data });
const start = (turn: number, rpcId: string, userId: string) => [
  event('turn/start', turn * 10, { turn }),
  event('user/message', turn * 10 + 1, { id: userId, source: { kind: 'user', rpcId }, content: [{ type: 'text', text: 'identical question' }] }),
];

test('execution reads the exact admitted request, never the identical session tail', () => {
  const log = [
    ...start(1, 'rpc-a', 'user-a'),
    event('assistant/message', 12, { turn: 1, message: { id: 'a', content: [{ type: 'text', text: 'answer A' }] } }),
    event('turn/end', 13, { turn: 1, reason: { kind: 'completed' } }),
    ...start(2, 'rpc-b', 'user-b'),
    event('assistant/message', 22, { turn: 2, message: { id: 'b', content: [{ type: 'text', text: 'answer B' }] } }),
  ].join('\n');
  const a = observeExecution(log, 'rpc-a');
  assert.equal(a.status, 'completed');
  assert.equal(a.turn?.response, 'answer A');
  assert.equal(a.userMessageId, 'user-a');
  assert.equal(a.turnSeq, 10);
  assert.equal(observeExecution(log, 'rpc-b').status, 'running');
  assert.equal(observeExecution(log, 'rpc-missing').status, 'unobserved');
});

test('a durable aborted or error end is not successful completion', () => {
  for (const kind of ['aborted', 'error', 'interrupted']) {
    const log = [...start(1, 'rpc', 'user'), event('turn/end', 19, { turn: 1, reason: { kind } })].join('\n');
    const observation = observeExecution(log, 'rpc');
    assert.equal(observation.status, 'ended');
    assert.equal(observation.turn?.endReason, kind);
  }
});

test('a partial log and an unrelated approval decision cannot imply completion or acknowledgement', () => {
  const lines = [
    ...start(1, 'rpc', 'user'),
    event('tool/call', 12, { turn: 1, callId: 'call', name: 'write', arguments: '{"target":"/tmp/a"}' }),
    event('approval/asked', 13, { id: 'ask', toolName: 'write', callId: 'call' }),
    event('approval/decided', 14, { id: 'other', outcome: 'allowed-once' }),
  ];
  const before = observeExecution(lines.join('\n') + '\n{"type":', 'rpc');
  assert.equal(before.status, 'running');
  assert.deepEqual(before.approvals, [{ id: 'ask', toolName: 'write', callId: 'call', arguments: '{"target":"/tmp/a"}', outcome: null }]);
  const after = observeExecution([...lines, event('approval/decided', 15, { id: 'ask', outcome: 'rejected' })].join('\n'), 'rpc');
  assert.equal(after.approvals[0].outcome, 'rejected');
});
