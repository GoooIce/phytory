import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTriageExitThoughtDraft,
  buildTriageIntakeThoughtDraft,
  evaluateManualTriageStateOverride,
  parseTriageNotesFromBody,
} from './phytory-triage-flow.ts';
import { getTriageAndPromotionCopy } from './canvas-i18n/work-items.ts';

test('triage and promotion user-facing copy uses unified convert-to-work-item phrasing without residual 升格 jargon', () => {
  const zh = getTriageAndPromotionCopy('zh');
  const en = getTriageAndPromotionCopy('en');

  assert.equal(zh.panel.exitLabels.wayfinder, '已转为探索地图');
  assert.equal(en.panel.exitLabels.wayfinder, 'Converted to Wayfinder Map');
  assert.equal(zh.panel.exitWayfinder, '转为探索地图');
  assert.equal(en.panel.exitWayfinder, 'Convert to Wayfinder Map');
  assert.equal(zh.panel.exitWayfinderBusy, '转换中…');
  assert.equal(en.panel.exitWayfinderBusy, 'Converting…');
  assert.match(zh.panel.briefNextPlaceholder, /转为探索地图/);
  assert.doesNotMatch(zh.panel.briefNextPlaceholder, /升格/);
  assert.match(en.panel.briefNextPlaceholder, /convert to Wayfinder Map/i);
});

test('evaluateManualTriageStateOverride is always non-blocking and prompts only when Brief is missing on ready states', () => {
  const missingBrief = evaluateManualTriageStateOverride(
    { kind: 'triage', state: 'needs-triage', body: '仅有一句原始描述', triageMeta: null },
    'ready-for-agent',
  );
  assert.equal(missingBrief.allowImmediate, true);
  assert.equal(missingBrief.showMissingBriefHint, true);
  assert.match(missingBrief.message ?? '', /Brief/);

  const withBrief = evaluateManualTriageStateOverride(
    {
      kind: 'triage',
      state: 'needs-triage',
      body: '## Brief\n\n- **分类**：bug\n- **背景与范围**：已确认复现。',
      triageMeta: { briefComplete: true },
    },
    'ready-for-agent',
  );
  assert.equal(withBrief.allowImmediate, true);
  assert.equal(withBrief.showMissingBriefHint, false);

  const toNeedsTriage = evaluateManualTriageStateOverride(
    { kind: 'triage', state: 'needs-info', body: '简短描述', triageMeta: null },
    'needs-triage',
  );
  assert.equal(toNeedsTriage.allowImmediate, true);
  assert.equal(toNeedsTriage.showMissingBriefHint, false);

  const nonTriage = evaluateManualTriageStateOverride(
    { kind: 'slice', state: 'open', body: '切片内容', triageMeta: null },
    'in_progress',
  );
  assert.equal(nonTriage.allowImmediate, true);
  assert.equal(nonTriage.showMissingBriefHint, false);
});

test('parseTriageNotesFromBody extracts confirmed facts and open questions from structured Triage Notes', () => {
  const body = [
    '原始背景描述。',
    '',
    '## Triage Notes',
    '',
    '> 更新日期：2026-11-30',
    '',
    '### 已确认事实',
    '- 输入表位于 data/cohort.csv',
    '- 当前阈值设为 0.05',
    '',
    '### 待补充问题',
    '- 是否剔除缺失率大于 10% 的样本？',
    '- 合作者期望采用哪一版对照表？',
    '',
    '## 结案说明',
    '- 后续补充',
  ].join('\n');

  const parsed = parseTriageNotesFromBody(body);
  assert.deepEqual(parsed.confirmedFacts, ['输入表位于 data/cohort.csv', '当前阈值设为 0.05']);
  assert.deepEqual(parsed.openQuestions, ['是否剔除缺失率大于 10% 的样本？', '合作者期望采用哪一版对照表？']);
});

test('buildTriageExitThoughtDraft and buildTriageIntakeThoughtDraft build prefilled skill prompts without mutating source', () => {
  const exitDraft = buildTriageExitThoughtDraft({
    skill: 'implement',
    triageItemId: 'tri-1001',
    triageTitle: '修复 CSV BOM 报错',
    triagePath: '.phytory/work/triage/01-csv-bom.md',
    prefillPrompt: '/implement 直接执行修复并补回归测试',
    rationale: '范围单一、结论清楚，不套空壳规格。',
  });
  assert.equal(exitDraft.skill, 'implement');
  assert.match(exitDraft.question, /^\/implement\b/);
  assert.match(exitDraft.question, /tri-1001/);
  assert.match(exitDraft.question, /\.phytory\/work\/triage\/01-csv-bom\.md/);

  const intakeDraft = buildTriageIntakeThoughtDraft({
    triageItemId: 'tri-1002',
    triageTitle: '审稿人补充实验请求',
    triagePath: '.phytory/work/triage/02-reviewer-req.md',
  });
  assert.equal(intakeDraft.skill, 'triage');
  assert.match(intakeDraft.question, /^\/triage\b/);
  assert.match(intakeDraft.question, /tri-1002/);
});
