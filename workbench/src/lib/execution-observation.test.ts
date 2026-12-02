import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSessionLogDecoder } from './session-turns.ts';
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

test('observeExecution projects directly from ParsedSession, gates approvals on turn.startSeq, and isolates call arguments per turn', () => {
  const decoder = createSessionLogDecoder();
  const events = [
    { type: 'session', seq: 1, id: 'sess-obs' },
    // Turn 1 has callId 'shared-call' with earlier arguments
    { type: 'turn/start', seq: 2, data: { turn: 1 } },
    { type: 'user/message', seq: 3, data: { id: 'u1', source: { kind: 'user', rpcId: 'rpc-1' }, content: 'Turn 1' } },
    { type: 'tool/call', seq: 4, data: { turn: 1, callId: 'shared-call', name: 'write', arguments: '{"target":"/old"}' } },
    { type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } },
    // Turn 2 asks approval for 'shared-call' without a Turn 2 tool/call -> arguments must be null (no Turn 1 leak!)
    { type: 'turn/start', seq: 6, data: { turn: 2 } },
    { type: 'user/message', seq: 7, data: { id: 'u2', source: { kind: 'user', rpcId: 'rpc-2' }, content: 'Turn 2' } },
    { type: 'approval/asked', seq: 8, data: { id: 'ask-2', toolName: 'write', callId: 'shared-call', reason: 'confirm' } },
  ];
  decoder.appendEvents(events);
  const snapshot = decoder.snapshot();

  const fromParsed = observeExecution(snapshot, 'rpc-2');
  const fromRaw = observeExecution(events.map((e) => JSON.stringify(e)).join('\n'), 'rpc-2');
  assert.equal(fromParsed.status, 'running');
  assert.equal(fromParsed.sessionId, 'sess-obs');
  assert.equal(fromParsed.session, snapshot);
  assert.deepEqual(fromParsed.approvals, [
    { id: 'ask-2', toolName: 'write', callId: 'shared-call', reason: 'confirm', arguments: null, outcome: null },
  ]);
  assert.deepEqual(fromParsed.approvals, fromRaw.approvals);

  // When turn.startSeq is undefined, approvals must be []
  const noStartLog = [
    event('user/message', 1, { id: 'u-ns', source: { kind: 'user', rpcId: 'rpc-ns' }, content: 'No start' }),
    event('approval/asked', 2, { id: 'ask-ns', toolName: 'bash', callId: 'c-ns' }),
  ].join('\n');
  const noStartObs = observeExecution(noStartLog, 'rpc-ns');
  assert.deepEqual(noStartObs.approvals, []);
});

test('turn/end resets startSeq and turnNumber so a subsequent turn without turn/start does not inherit prior approvals or turn metadata', () => {
  const log = [
    event('turn/start', 1, { turn: 1 }),
    event('user/message', 2, { id: 'u1', source: { kind: 'user', rpcId: 'rpc-1' }, content: [{ type: 'text', text: 'Turn 1' }] }),
    event('turn/end', 3, { turn: 1, reason: { kind: 'completed' } }),
    // Turn 2 omits turn/start
    event('user/message', 4, { id: 'u2', source: { kind: 'user', rpcId: 'rpc-2' }, content: [{ type: 'text', text: 'Turn 2 without start' }] }),
    event('approval/asked', 5, { id: 'ask-2', toolName: 'bash', callId: 'c-2' }),
  ].join('\n');

  const obs = observeExecution(log, 'rpc-2');
  assert.equal(obs.status, 'running');
  assert.equal(obs.turnSeq, undefined);
  assert.equal(obs.turn?.startSeq, undefined);
  assert.equal(obs.turn?.turn, null);
  assert.deepEqual(obs.approvals, []);
  assert.deepEqual(obs.turn?.approvals, []);

  // Back-to-back turn/start -> user/message without turn/end must still use the new turn/start's seq
  const backToBackLog = [
    event('turn/start', 10, { turn: 1 }),
    event('user/message', 11, { id: 'u1', source: { kind: 'user', rpcId: 'rpc-a' }, content: [{ type: 'text', text: 'A' }] }),
    event('turn/start', 20, { turn: 2 }),
    event('user/message', 21, { id: 'u2', source: { kind: 'user', rpcId: 'rpc-b' }, content: [{ type: 'text', text: 'B' }] }),
    event('approval/asked', 22, { id: 'ask-b', toolName: 'write', callId: 'c-b' }),
  ].join('\n');

  const backToBackObs = observeExecution(backToBackLog, 'rpc-b');
  assert.equal(backToBackObs.turnSeq, 20);
  assert.equal(backToBackObs.turn?.turn, 2);
  assert.equal(backToBackObs.approvals.length, 1);
  assert.equal(backToBackObs.approvals[0].id, 'ask-b');
});
