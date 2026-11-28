import assert from 'node:assert/strict';
import test from 'node:test';
import { sessionLabel } from './session-label.ts';

test('untitled sessions sharing a working directory keep distinct stable identities and recorded dates', () => {
  const first = Object.freeze({ id: 'session-a', title: null, cwd: '/Users/research/genieyumi', createdAt: 1793491200000 });
  const second = Object.freeze({ ...first, id: 'session-b' });
  assert.equal(sessionLabel(first), '未命名会话 · session-a · 创建 2026-11-01 UTC · genieyumi');
  assert.equal(sessionLabel(second), '未命名会话 · session-b · 创建 2026-11-01 UTC · genieyumi');
  assert.equal(first.title, null);
});

test('unavailable or invalid creation dates stay absent; a recorded update is labelled as an update', () => {
  assert.equal(sessionLabel({ id: 'disk-only', createdAt: Number.NaN, mtime: 1793491200000 }), '未命名会话 · disk-only · 更新 2026-11-01 UTC');
  assert.equal(sessionLabel({ id: 'unknown-date', createdAt: 9e20, updatedAt: Number.NaN }), '未命名会话 · unknown-date');
  assert.equal(sessionLabel({ id: 'epoch-placeholder', createdAt: 0 }), '未命名会话 · epoch-placeholder');
});

test('durable titles remain byte-for-byte unchanged, including a user-authored Untitled', () => {
  assert.equal(sessionLabel({ id: 'named', title: '  ln vs nn  ', cwd: '/tmp/project' }), '  ln vs nn  ');
  assert.equal(sessionLabel({ id: 'named-untitled', title: 'Untitled' }), 'Untitled');
});

test('empty names use the complete identity and only the last directory component', () => {
  assert.equal(sessionLabel({ id: 'session-with-a-long-stable-id', title: '  ', cwd: 'C:\\research\\maize\\' }, 'en'), 'Untitled session · session-with-a-long-stable-id · maize');
  assert.equal(sessionLabel({ id: 'no-context', title: null, cwd: '/' }, 'en'), 'Untitled session · no-context');
});
