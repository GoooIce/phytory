import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PROJECT_SKILL_WORKFLOW_ORDER,
  detectSlashQuery,
  groupAndFilterSlashSkills,
  shouldSubmitExactSlashOnEnter,
} from './canvas-slash-skills.ts';

test('PROJECT_SKILL_WORKFLOW_ORDER excludes retired ask-hl and has no HL abbreviations', () => {
  assert.equal(PROJECT_SKILL_WORKFLOW_ORDER.includes('ask-hl'), false);
  for (const name of PROJECT_SKILL_WORKFLOW_ORDER) {
    assert.doesNotMatch(name, /\bhl\b/i);
  }
});

test('groupAndFilterSlashSkills does not map /ask-hl as a compatibility alias and labels project group cleanly', () => {
  const catalog = [
    { name: 'lit-review', description: '开放文献检索与审计', source: 'project-dsh' },
    { name: 'flint-charts', description: '探索与统计图表', source: 'project-dsh' },
    { name: 'paper-draft', description: '论文草稿起草', source: 'project-dsh' },
  ];
  const askHlMatch = groupAndFilterSlashSkills(catalog, 'ask-hl');
  assert.equal(askHlMatch.totalCount, 0);
  assert.equal(askHlMatch.projectGroup.items.length, 0);
  assert.equal(askHlMatch.globalGroup.items.length, 0);

  const all = groupAndFilterSlashSkills(catalog, '');
  assert.equal(all.projectGroup.label, '禾络技能');
  assert.doesNotMatch(all.projectGroup.label, /\bHL\b/);
  assert.deepEqual(
    all.projectGroup.items.map((item) => item.name),
    ['lit-review', 'flint-charts', 'paper-draft'],
  );
});

test('shouldSubmitExactSlashOnEnter requires exact match and never aliases /ask-hl', () => {
  const match = detectSlashQuery('/ask-hl', 7);
  assert.deepEqual(match, { start: 0, end: 7, query: 'ask-hl' });
  assert.equal(
    shouldSubmitExactSlashOnEnter({
      draftText: '/ask-hl',
      slashMatch: match,
      activeSkillName: 'ask-phytory',
    }),
    false,
  );
  assert.equal(
    shouldSubmitExactSlashOnEnter({
      draftText: '/lit-review',
      slashMatch: detectSlashQuery('/lit-review', 11),
      activeSkillName: 'lit-review',
    }),
    true,
  );
});
