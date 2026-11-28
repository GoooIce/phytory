import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readConventionDraft, writeConventionDraft, clearConventionDraft } from './workspace-convention-draft.ts';

test('未保存约定按画布与工作区保留，保存后只清理对应草稿', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
  writeConventionDraft(storage, '画布甲', '工作区甲', '未保存\n原文');
  writeConventionDraft(storage, '画布甲', '工作区乙', '另一份');
  assert.equal(readConventionDraft(storage, '画布甲', '工作区甲'), '未保存\n原文');
  assert.equal(readConventionDraft(storage, '画布乙', '工作区甲'), null);
  clearConventionDraft(storage, '画布甲', '工作区乙');
  assert.equal(readConventionDraft(storage, '画布甲', '工作区乙'), null);
  assert.equal(readConventionDraft(storage, '画布甲', '工作区甲'), '未保存\n原文');
});
