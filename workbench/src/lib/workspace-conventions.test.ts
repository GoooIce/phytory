import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFakeStorage, installFakeIndexedDB } from './test-adapters.ts';
import {
  clearConventionDraft,
  readConventionDraft,
  readWorkspaceConvention,
  saveWorkspaceConvention,
  writeConventionDraft,
} from './workspace-conventions.ts';

test('未保存约定按画布与工作区保留，保存后只清理对应草稿', () => {
  const { storage } = createFakeStorage();
  writeConventionDraft(storage, '画布甲', '工作区甲', '未保存\n原文');
  writeConventionDraft(storage, '画布甲', '工作区乙', '另一份');
  assert.equal(readConventionDraft(storage, '画布甲', '工作区甲'), '未保存\n原文');
  assert.equal(readConventionDraft(storage, '画布乙', '工作区甲'), null);
  clearConventionDraft(storage, '画布甲', '工作区乙');
  assert.equal(readConventionDraft(storage, '画布甲', '工作区乙'), null);
  assert.equal(readConventionDraft(storage, '画布甲', '工作区甲'), '未保存\n原文');
});

test('工作区约定持久化递增版本号且无变更时不空增版本', async (t) => {
  const idb = installFakeIndexedDB();
  t.after(() => idb.restore());
  assert.equal(await readWorkspaceConvention('ws-1'), null);
  const v1 = await saveWorkspaceConvention('ws-1', '始终给出置信区间');
  assert.deepEqual(v1, { workspaceId: 'ws-1', version: 1, text: '始终给出置信区间' });
  const same = await saveWorkspaceConvention('ws-1', '始终给出置信区间');
  assert.equal(same.version, 1);
  const v2 = await saveWorkspaceConvention('ws-1', '补充样本量与 p 值');
  assert.equal(v2.version, 2);
  assert.deepEqual(await readWorkspaceConvention('ws-1'), v2);
});
