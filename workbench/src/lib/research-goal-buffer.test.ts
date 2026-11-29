import test from 'node:test';
import assert from 'node:assert/strict';
import { goalBufferKey, readGoalBuffer, writeGoalBuffer, clearGoalBuffer, recoverGoalBufferForEntry } from './research-goal-buffer.ts';

test('an unsent goal and explicit sources restore only for their original entry and project', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
  const owner = { projectId: 'p', intent: 'continue' as const, sourceNodeIds: ['evidence-a'] };
  const key = goalBufferKey(owner);
  const buffer = { version: 1 as const, goal: { text: '比较这张证据的已知与未知', maxCalls: 12, deadlineMs: 180000 },
    intent: 'continue' as const, sourceNodeIds: ['evidence-a'] };
  writeGoalBuffer(storage, key, buffer);
  assert.deepEqual(readGoalBuffer(storage, key), buffer);
  assert.equal(readGoalBuffer(storage, goalBufferKey({ ...owner, projectId: 'other' })), null);
  assert.equal(readGoalBuffer(storage, goalBufferKey({ projectId: 'p', intent: 'root', sourceNodeIds: [] })), null);
  assert.equal(readGoalBuffer(storage, goalBufferKey({ ...owner, draftId: 'already-saved' })), null);
  assert.equal(readGoalBuffer(storage, goalBufferKey({ ...owner, entryPoint: 'research' })), null);
  clearGoalBuffer(storage, key);
  assert.equal(readGoalBuffer(storage, key), null);
  assert.equal(values.size, 0);
});

test('corrupt or unsupported buffers are preserved and never become an apparently restored goal', () => {
  const values = new Map([['bad', '{unreadable'], ['future', JSON.stringify({ version: 9 })]]);
  const storage = { getItem: (key: string) => values.get(key) ?? null };
  assert.throws(() => readGoalBuffer(storage, 'bad'));
  assert.throws(() => readGoalBuffer(storage, 'future'));
  assert.equal(values.get('bad'), '{unreadable');
});

test('retired entry modes are rejected and preserve the raw stored buffer', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); } };
  const owner = { projectId: 'maize', intent: 'root' as const, sourceNodeIds: [] };
  const key = goalBufferKey(owner);
  const valid = { version: 1 as const, goal: { text: '研究低氮的新方法', maxCalls: 12, deadlineMs: 180000 },
    intent: 'root' as const, sourceNodeIds: [], entryMode: 'evidence' as const };
  writeGoalBuffer(storage, key, valid);
  assert.deepEqual(readGoalBuffer(storage, key), valid);
  assert.equal(readGoalBuffer(storage, goalBufferKey({ ...owner, projectId: 'other' })), null);
  for (const retiredMode of ['consultation', 'opportunity']) {
    const retired = JSON.stringify({ ...valid, entryMode: retiredMode });
    values.set(key, retired);
    assert.throws(() => readGoalBuffer(storage, key), /无法恢复/);
    assert.equal(values.get(key), retired, 'reading retired mode must not erase the original input');
  }
});

test('a changed auxiliary goal drops old context unless the entry goal matches or comes from canvas', () => {
  const ordinary = { version: 1 as const, goal: { text: 'edited modal goal', maxCalls: 4, deadlineMs: 29000 },
    intent: 'continue' as const, sourceNodeIds: ['old-selected-request'] };
  const entry = { entryPoint: 'research' as const, initialGoal: 'new primary goal' };
  assert.equal(recoverGoalBufferForEntry(ordinary, entry), null);
  assert.equal(recoverGoalBufferForEntry(ordinary, { ...entry, initialGoal: ordinary.goal.text }), ordinary);
  assert.equal(recoverGoalBufferForEntry(ordinary, { ...entry, entryPoint: 'canvas' }), ordinary);
});
