import test from 'node:test';
import assert from 'node:assert/strict';
import type { ResearchTaskStatus } from './host-bridge.ts';
import { reconcileResearchTaskStatus } from './research-task-status.ts';
const active: ResearchTaskStatus = { taskId: 't', sessionId: 's', requestId: 'r', status: 'active', calls: 5, maxCalls: 12, deadlineMs: 180000 };
test('an earlier active GET cannot reopen a task after a matching cancellation response arrives', async () => {
  let release!: (status: ResearchTaskStatus) => void;
  const delayed = new Promise<ResearchTaskStatus>(resolve => { release = resolve; });
  let current: ResearchTaskStatus = active;
  const reading = delayed.then(status => { current = reconcileResearchTaskStatus(current, status); });
  current = reconcileResearchTaskStatus(current, { ...active, status: 'cancelled', reason: 'cancelled by user' });
  release(active); await reading;
  assert.equal(current.status, 'cancelled');
  assert.equal(reconcileResearchTaskStatus(active, current).status, 'cancelled');
  assert.throws(() => reconcileResearchTaskStatus(current, { ...active, sessionId: 'other' }), /identity/i);
});
