import assert from 'node:assert/strict';
import { test } from 'node:test';
import { beginSessionCopyVisit, returnFromSessionCopyVisit, takeSessionCopyReturn, queueCardDraftReturn, takeCardDraftReturn } from './session-copy-navigation.ts';

test('卡内草稿查原会话往返保留画布、草稿身份和选区', () => {
  beginSessionCopyVisit({ projectId: '画布甲', sessionId: '会话', turn: 2,
    draftId: '草稿甲', caret: { start: 3, end: 7 } });
  returnFromSessionCopyVisit();
  assert.deepEqual(takeSessionCopyReturn(), { projectId: '画布甲', sessionId: '会话', turn: 2,
    draftId: '草稿甲', caret: { start: 3, end: 7 } });
  assert.equal(takeSessionCopyReturn(), null);
  queueCardDraftReturn({ projectId: '画布甲', draftId: '草稿甲', caret: { start: 3, end: 7 } });
  assert.equal(takeCardDraftReturn('画布乙', '草稿甲'), null);
  assert.equal(takeCardDraftReturn('画布甲', '草稿乙'), null);
  assert.deepEqual(takeCardDraftReturn('画布甲', '草稿甲'), { start: 3, end: 7 });
});
