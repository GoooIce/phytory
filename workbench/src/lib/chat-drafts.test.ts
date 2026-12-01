import assert from 'node:assert/strict';
import test from 'node:test';
import { assignUnassignedChatDraft, chatDraftKey, queueChatHandoff, takeQueuedChatPromptForEmptyDraft } from './chat-drafts.ts';

test('the first explicit destination receives both an unassigned draft and its pending handoff', () => {
  const source = chatDraftKey('canvas-a', null), target = chatDraftKey('canvas-a', 'session-a');
  const state = { chatDrafts: { [source]: 'unsent draft' }, chatPrompts: { [source]: 'pending source' } };
  assert.deepEqual(assignUnassignedChatDraft(state, 'canvas-a', 'session-a'), {
    chatDrafts: { [target]: 'unsent draft' }, chatPrompts: { [target]: 'pending source' },
  });
  assert.equal(state.chatPrompts[source], 'pending source');
});

test('an occupied explicit destination retains all texts for review without overwriting its draft', () => {
  const source = chatDraftKey('canvas-a', null), target = chatDraftKey('canvas-a', 'session-a');
  const other = chatDraftKey('canvas-b', 'session-a');
  const result = assignUnassignedChatDraft({ chatDrafts: { [source]: 'unassigned draft', [target]: 'existing draft', [other]: 'other canvas' },
    chatPrompts: { [source]: 'unassigned handoff', [target]: 'earlier handoff', [other]: 'other handoff' } }, 'canvas-a', 'session-a');
  assert.deepEqual(result, { chatDrafts: { [target]: 'existing draft', [other]: 'other canvas' },
    chatPrompts: { [target]: 'earlier handoff\n\nunassigned draft\n\nunassigned handoff', [other]: 'other handoff' } });
});

test('a second handoff preserves the first and clearing one destination preserves the others', () => {
  const a = chatDraftKey('canvas-a', 'session-a'), b = chatDraftKey('canvas-b', 'session-a');
  const first = queueChatHandoff({ [b]: 'other canvas' }, a, 'first action');
  const second = queueChatHandoff(first, a, 'second action');
  assert.equal(second[a], 'first action\n\nsecond action');
  assert.equal(first[a], 'first action');
  assert.deepEqual(queueChatHandoff(second, a, null), { [b]: 'other canvas' });
});

test('takeQueuedChatPromptForEmptyDraft fills only when target draft is empty and does not clear occupied drafts', () => {
  const key = chatDraftKey('canvas-a', 'session-a');
  assert.equal(takeQueuedChatPromptForEmptyDraft({}, 'queued prompt', key), 'queued prompt');
  assert.equal(takeQueuedChatPromptForEmptyDraft({ [key]: '' }, 'queued prompt', key), 'queued prompt');
  assert.equal(takeQueuedChatPromptForEmptyDraft({ [key]: 'user typing' }, 'queued prompt', key), null);
  assert.equal(takeQueuedChatPromptForEmptyDraft({}, '', key), null);
  assert.equal(takeQueuedChatPromptForEmptyDraft({}, null, key), null);
});
