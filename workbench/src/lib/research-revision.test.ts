import assert from 'node:assert/strict';
import test from 'node:test';
import { researchRevisionIssue, type ResearchRevision } from './research-revision.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';
const revision: ResearchRevision = { version: 1, projectId: 'p', nodeId: 'n', taskId: 't', attemptId: 'a', sessionId: 's', requestId: 'r', at: 'today' };
const source: CanvasExecution = { version: 1, projectId: 'p', nodeId: 'n', attemptId: 'a', sessionId: 's', requestId: 'r', startedAt: 'before',
  delivery: 'accepted', observation: 'running', task: { taskId: 't', maxCalls: 12, deadlineMs: 180000 } };
test('a new revision waits for its exact source native end, not just cancellation intent or a different task', () => {
  assert.equal(researchRevisionIssue(undefined, undefined), null);
  assert.match(researchRevisionIssue(revision, undefined)!, /身份/);
  assert.match(researchRevisionIssue(revision, { ...source, taskStatus: { taskId: 't', sessionId: 's', status: 'cancelled' } })!, /停止回合/);
  assert.match(researchRevisionIssue(revision, { ...source, requestId: 'other', endSeq: 3 })!, /身份/);
  assert.equal(researchRevisionIssue(revision, { ...source, endSeq: 3, observation: 'ended' }), null);
});
