import assert from 'node:assert/strict';
import test from 'node:test';
import { canvasApprovalCard, prepareApprovalDecision, reconcileApprovalDecision } from './canvas-approval.ts';
import type { CanvasExecutionView } from './canvas-execution.ts';

const view: CanvasExecutionView = {
  execution: { version: 1, projectId: 'p', nodeId: 'q', attemptId: 'a', startedAt: 'today',
    delivery: 'accepted', observation: 'running', sessionId: 's', requestId: 'rpc', userMessageId: 'u' },
  host: { openState: 'open', running: true, removed: false, error: null,
    interaction: { key: 'native-1', kind: 'approval', sessionId: 's', toolName: 'write_file', callId: 'call-1', reason: 'Write a report', answerable: true } },
  observation: { sessionId: 's', status: 'running', userMessageId: 'u', turn: {
    index: 0, turn: 1, question: 'Q', response: '', tools: [], itemIds: ['u'], requestId: 'rpc', userMessageId: 'u' },
    approvals: [{ id: 'audit-1', toolName: 'write_file', callId: 'call-1', arguments: '{"path":"report.txt","content":"fixture"}', outcome: null }] },
};

test('submitted approval retains its complete action and decision after native pending disappears until the exact durable ACK', () => {
  const approval = prepareApprovalDecision(view, 'native-1', 'audit-1', 'rejected');
  const waiting: CanvasExecutionView = { ...view, host: { ...view.host!, interaction: null }, approval: { ...approval, state: 'waiting' } };
  const card = canvasApprovalCard(waiting)!;
  assert.equal(card.toolName, 'write_file');
  assert.equal(card.reason, 'Write a report');
  assert.equal(card.sessionId, 's');
  assert.equal(card.callId, 'call-1');
  assert.equal(card.arguments, '{"path":"report.txt","content":"fixture"}');
  assert.equal(card.decision, 'rejected');
  assert.equal(card.answerable, false);
  const ack = { ...view.observation!, approvals: [{ ...view.observation!.approvals[0], outcome: 'rejected' }] };
  for (const observation of [
    { ...ack, sessionId: 'other' }, { ...ack, turn: { ...ack.turn!, requestId: 'other' } },
    { ...ack, userMessageId: 'other' },
    ...[{ id: 'other' }, { callId: 'other' }, { outcome: 'allowed-once' }].map(patch => ({ ...ack, approvals: [{ ...ack.approvals[0], ...patch }] })),
  ]) assert.equal(canvasApprovalCard({ ...waiting, observation })?.decision, 'rejected');
  assert.equal(canvasApprovalCard({ ...waiting, observation: ack }), null);
  assert.equal(canvasApprovalCard({ ...waiting, host: view.host, observation: ack }), null,
    'a stale native presentation cannot keep an acknowledged card alive');
});

test('a freshly read unresolved approval re-presented under a new native key permits an explicit retry of the retained decision', () => {
  const submission = { ...prepareApprovalDecision(view, 'native-1', 'audit-1', 'allowed-once'), state: 'waiting' as const };
  const host = { ...view.host!, interaction: { ...view.host!.interaction!, key: 'native-2' } };
  const approval = reconcileApprovalDecision(submission, view.observation, host);
  const retry = { ...view, host, approval };
  const card = canvasApprovalCard(retry)!;
  assert.equal(card.key, 'native-2');
  assert.equal(card.answerable, true);
  assert.equal(card.decision, 'allowed-once');
  assert.equal(card.arguments, '{"path":"report.txt","content":"fixture"}');
  assert.equal(prepareApprovalDecision(retry, 'native-2', 'audit-1', 'allowed-once').state, 'submitting');
  assert.equal(canvasApprovalCard({ ...retry, readError: 'Disconnected' })!.answerable, false);
  for (const patch of [{ sessionId: 'other' }, { callId: 'other' }, { kind: 'unknown' }, { answerable: false }]) {
    assert.strictEqual(reconcileApprovalDecision(submission, view.observation,
      { ...host, interaction: { ...host.interaction, ...patch } }), submission);
  }
});

test('a retained failed decision cannot authorize a different action that reuses a presentation key', () => {
  const approval = { ...prepareApprovalDecision(view, 'native-1', 'audit-1', 'allowed-once'), state: 'failed' as const };
  for (const patch of [{ sessionId: 'other' }, { callId: 'other' }, { toolName: 'other' }, { kind: 'unknown' }, { answerable: false }]) {
    const changed = { ...view, approval, host: { ...view.host!, interaction: { ...view.host!.interaction!, ...patch } } };
    assert.equal(canvasApprovalCard(changed)!.answerable, false);
    assert.throws(() => prepareApprovalDecision(changed, 'native-1', 'audit-1', 'allowed-once'));
  }
  for (const observation of [undefined, { ...view.observation!, sessionId: 'other' },
    { ...view.observation!, approvals: [{ ...view.observation!.approvals[0], outcome: 'rejected' }] }]) {
    assert.equal(canvasApprovalCard({ ...view, approval, observation })!.answerable, false);
  }
});
