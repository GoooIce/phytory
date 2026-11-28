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

test('source research recovers incomplete raw input only for its owner and never accepts a corrupt URL field', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); } };
  const owner = { projectId: 'maize', intent: 'root' as const, sourceNodeIds: [] };
  const key = goalBufferKey(owner);
  const buffer = { version: 1 as const, goal: { text: ' \n 研究低氮的新方法\n', maxCalls: 12, deadlineMs: 180000 },
    intent: 'root' as const, sourceNodeIds: [], entryMode: 'opportunity' as const, sourceUrl: ' https://github. ' };
  writeGoalBuffer(storage, key, buffer);
  assert.deepEqual(readGoalBuffer(storage, key), buffer);
  assert.equal(readGoalBuffer(storage, goalBufferKey({ ...owner, projectId: 'other' })), null);
  const damaged = JSON.stringify({ ...buffer, sourceUrl: { url: 'https://example.org' } });
  values.set(key, damaged);
  assert.throws(() => readGoalBuffer(storage, key), /无法恢复/);
  assert.equal(values.get(key), damaged, 'reading corrupt recovery must not erase the original input');
});

test('a changed auxiliary goal drops old context while preserving an explicitly chosen source input', () => {
  const ordinary = { version: 1 as const, goal: { text: 'edited modal goal', maxCalls: 4, deadlineMs: 29000 },
    intent: 'continue' as const, sourceNodeIds: ['old-selected-request'] };
  const entry = { entryPoint: 'research' as const, initialGoal: 'new primary goal' };
  assert.equal(recoverGoalBufferForEntry(ordinary, entry), null);
  assert.equal(recoverGoalBufferForEntry(ordinary, { ...entry, initialGoal: ordinary.goal.text }), ordinary);
  assert.equal(recoverGoalBufferForEntry(ordinary, { ...entry, entryPoint: 'canvas' }), ordinary);
  const source = { ...ordinary, entryMode: 'opportunity' as const, sourceUrl: ' https://github. ' };
  assert.deepEqual(recoverGoalBufferForEntry(source, entry), { ...source,
    goal: { ...source.goal, text: entry.initialGoal }, intent: 'root', sourceNodeIds: [] });
  assert.equal(source.goal.text, 'edited modal goal');
  assert.deepEqual(source.sourceNodeIds, ['old-selected-request']);
});
