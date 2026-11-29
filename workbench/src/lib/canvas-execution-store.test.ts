import assert from 'node:assert/strict';
import test from 'node:test';
import { journalCanvasExecution, listCanvasExecutions } from './canvas-execution-store.ts';
import type { CanvasExecution } from './canvas-execution-state.ts';

const receipt: CanvasExecution = {
  version: 1, projectId: 'project-a', nodeId: 'question-a', attemptId: 'attempt-a',
  startedAt: '2026-11-01T00:00:00Z', delivery: 'submitting', observation: 'unobserved',
  sessionId: 'session-a', requestId: 'request-a', userMessageId: 'message-a', turnSeq: 4,
};

test('receipt journal recovers exact identities with uncertain in-flight delivery and no prompt or diagnostic text', () => {
  // localStorage is the system boundary; the journal implementation is real.
  const values = new Map<string, string>();
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  } });
  try {
    journalCanvasExecution({ ...receipt, error: 'prompt and provider secret', endReason: 'arbitrary host text',
      prompt: 'full private question', credentials: 'secret' } as CanvasExecution);
    assert.deepEqual(listCanvasExecutions(), [{ ...receipt, delivery: 'unknown' }]);
    assert.equal(values.size, 1);
    assert.ok(values.has('phytory.canvas-executions.v1'));
    assert.doesNotMatch(values.values().next().value!, /private|secret|arbitrary|prompt|credentials/);
    // Legacy genieyumi.canvas-executions.v1 key is retired and must not be read.
    values.clear();
    values.set('genieyumi.canvas-executions.v1', JSON.stringify([{ ...receipt }]));
    assert.deepEqual(listCanvasExecutions(), []);
  } finally {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('journal updates one attempt without merging owners, and storage failure throws synchronously', () => {
  let raw: string | null = null;
  let fail = false;
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: () => raw,
    setItem: (_key: string, value: string) => {
      if (fail) throw new Error('storage unavailable');
      raw = value;
    },
  } });
  try {
    journalCanvasExecution(receipt);
    journalCanvasExecution({ ...receipt, projectId: 'project-b', sessionId: 'session-b' });
    journalCanvasExecution({ ...receipt, delivery: 'accepted', observation: 'completed', endSeq: 17 });
    assert.deepEqual(listCanvasExecutions(), [
      { ...receipt, delivery: 'accepted', observation: 'completed', endSeq: 17 },
      { ...receipt, projectId: 'project-b', sessionId: 'session-b', delivery: 'unknown' },
    ]);
    const saved = raw;
    fail = true;
    assert.throws(() => journalCanvasExecution({ ...receipt, attemptId: 'new-attempt' }), /storage unavailable/);
    assert.equal(raw, saved, 'failed receipt write leaves the recoverable index intact');
  } finally {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('private task options never leak through nested task fields into the identity journal', t => {
  let raw: string | null = null;
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: () => raw, setItem: (_key: string, value: string) => { raw = value; },
  } });
  t.after(() => { if (old) Object.defineProperty(globalThis, 'localStorage', old); else Reflect.deleteProperty(globalThis, 'localStorage'); });
  journalCanvasExecution({ ...receipt, task: { taskId: 'task', protocol: 'investigation.v1', maxCalls: 12, deadlineMs: 180000,
    goal: 'private research goal' } as CanvasExecution['task'] });
  assert.deepEqual(listCanvasExecutions()[0].task, { taskId: 'task', protocol: 'investigation.v1', maxCalls: 12, deadlineMs: 180000 });
  assert.doesNotMatch(raw!, /private|"goal"/);
});

test('only valid versioned association intents survive receipt reload and diagnostic text stays outside the journal', t => {
  let raw: string | null = null;
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: () => raw,
    setItem: (_key: string, value: string) => { raw = value; },
  } });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'localStorage', old);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  journalCanvasExecution({ ...receipt, error: 'sensitive diagnostic', associationIntent: {
    version: 1, projectName: 'Captured origin', state: 'pending', error: 'private diagnostic', prompt: 'private question',
  } } as CanvasExecution);
  assert.deepEqual(listCanvasExecutions()[0].associationIntent, { version: 1, projectName: 'Captured origin', state: 'pending' });
  assert.doesNotMatch(raw!, /private|diagnostic|prompt|error/);
  journalCanvasExecution({ ...receipt, associationIntent: { version: 1, projectName: 'Captured origin', state: 'recorded' } });
  assert.equal(listCanvasExecutions()[0].associationIntent?.state, 'recorded');
  const good = raw;
  for (const associationIntent of [null, [], { version: 2, projectName: 'p', state: 'pending' },
    { version: 1, projectName: '', state: 'pending' }, { version: 1, projectName: 'p', state: ['pending'] }]) {
    raw = JSON.stringify([{ ...receipt, associationIntent }]);
    assert.throws(() => listCanvasExecutions(), /无效记录/);
    assert.throws(() => journalCanvasExecution({ ...receipt, associationIntent } as CanvasExecution), /回执无效/);
  }
  raw = good;
  journalCanvasExecution({ ...receipt, projectId: 'legacy' });
  assert.equal(listCanvasExecutions()[1].associationIntent, undefined, 'historical receipts acquire no repair authorization');
});
