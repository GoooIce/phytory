import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PROJECT_SKILL_WORKFLOW_ORDER,
  assertSkillInvocationAllowed,
  detectSlashQuery,
  groupAndFilterSlashSkills,
  shouldSubmitExactSlashOnEnter,
  slashSkillInvocationError,
} from './canvas-slash-skills.ts';
import {
  clearDomainExtensions,
  registerDomainExtension,
} from './domain-extensions.ts';
import { parseSessionJsonl } from './session-turns.ts';

test('retired slash drafts with arguments show the retirement message before dispatch', () => {
  for (const name of ['chief-of-staff', 'loop-me', 'software-factory']) {
    assert.match(slashSkillInvocationError(`  /${name.toUpperCase()} 继续处理\n后续内容`)!, /已移除，百科读写由 \/retro 保留/);
  }
  for (const name of ['writing-fragments', 'writing-beats', 'writing-shape']) {
    assert.match(slashSkillInvocationError(`  /${name.toUpperCase()} 继续处理\n后续内容`)!, /已移除，可直接用通用对话编辑你的 Markdown/);
  }
  for (const draft of ['/writing-for-agents', '正文提及 /writing-shape', '/writing-shape-custom', '/handoff', '/retro 总结经验', '/triage', '正文提及 /loop-me', '/loop-me-custom']) {
    assert.equal(slashSkillInvocationError(draft), null);
  }
});

test('PROJECT_SKILL_WORKFLOW_ORDER is derived from the full metadata catalog with zero HL or ask-hl entries', () => {
  assert.equal(PROJECT_SKILL_WORKFLOW_ORDER.length, 30);
  assert.equal(PROJECT_SKILL_WORKFLOW_ORDER.includes('ask-phytory'), true);
  assert.equal(PROJECT_SKILL_WORKFLOW_ORDER.includes('forma'), true);
  assert.equal(PROJECT_SKILL_WORKFLOW_ORDER.includes('ask-hl'), false);
  for (const name of PROJECT_SKILL_WORKFLOW_ORDER) {
    assert.doesNotMatch(name, /\bhl\b/i);
  }
});

test('groupAndFilterSlashSkills separates methodology and research-action skills, honors workspace signals, and includes domain packs', () => {
  clearDomainExtensions();
  registerDomainExtension({
    id: 'omics-pack',
    name: 'Omics Extension',
    slashSkills: [
      {
        name: 'omics-qc',
        role: 'research-action',
        invocationPolicy: 'user-only',
        description: '组学质控检查 (Omics QC)',
      },
    ],
  });

  try {
    const withoutTs = groupAndFilterSlashSkills([], '', {
      workspaceSignals: ['git'],
      includeCatalogDefaults: true,
    });
    assert.equal(withoutTs.methodologyGroup.label, '方法论编排技能');
    assert.equal(withoutTs.researchActionGroup.label, '科研专项技能');
    assert.equal(withoutTs.methodologyGroup.items.some((s) => s.name === 'ask-phytory'), true);
    assert.equal(withoutTs.researchActionGroup.items.some((s) => s.name === 'lit-review'), true);
    const formaItem = withoutTs.researchActionGroup.items.find((s) => s.name === 'forma');
    assert.ok(formaItem, 'expected /forma in researchActionGroup');
    assert.equal(formaItem.invocationPolicy, 'composable');
    assert.equal(withoutTs.researchActionGroup.items.some((s) => s.name === 'omics-qc'), true);

    const askHlMatch = groupAndFilterSlashSkills([], 'ask-hl', { includeCatalogDefaults: true });
    assert.equal(askHlMatch.totalCount, 0);
  } finally {
    clearDomainExtensions();
  }
});

test('groupAndFilterSlashSkills preserves compatibility with explicit skill list input and invocation policy metadata', () => {
  const catalog = [
    { name: 'ask-phytory', description: '禾络技能纯路由', source: 'project-dsh' },
    { name: 'lit-review', description: '开放文献检索与审计', source: 'project-dsh' },
    { name: 'flint-charts', description: '探索与统计图表', source: 'project-dsh' },
    { name: 'paper-draft', description: '论文草稿起草', source: 'project-dsh' },
  ];
  const all = groupAndFilterSlashSkills(catalog, '');
  assert.equal(all.projectGroup.label, '禾络技能');
  assert.deepEqual(
    all.projectGroup.items.map((item) => item.name),
    ['ask-phytory', 'lit-review', 'flint-charts', 'paper-draft'],
  );
  assert.equal(all.methodologyGroup.items[0].invocationPolicy, 'user-only');
  assert.equal(all.researchActionGroup.items.find((s) => s.name === 'flint-charts')?.invocationPolicy, 'composable');
  assert.equal(all.researchActionGroup.items.find((s) => s.name === 'paper-draft')?.invocationPolicy, 'user-only');

  assert.equal(
    assertSkillInvocationAllowed({ targetSkill: 'paper-draft', callerSkill: 'implement-spec', invokedBy: 'skill' }).allowed,
    false,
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
      draftText: '/ask-phytory',
      slashMatch: detectSlashQuery('/ask-phytory', 12),
      activeSkillName: 'ask-phytory',
    }),
    true,
  );
});

test('groupAndFilterSlashSkills preserves disabled flag and preset scoping for registered research-action skills', () => {
  clearDomainExtensions();
  registerDomainExtension({
    id: 'workspace-ext',
    name: 'Workspace Extension',
    slashSkills: [
      {
        name: 'smoke-check',
        role: 'research-action',
        invocationPolicy: 'composable',
        description: '基线核查',
      },
      {
        name: 'cordis-only-audit',
        role: 'research-action',
        invocationPolicy: 'composable',
        description: '仅创造模式可见',
        presetId: 'cordis',
      },
    ],
  });

  try {
    const stdGrouped = groupAndFilterSlashSkills([], '', {
      workspaceSignals: ['git'],
      includeCatalogDefaults: true,
      agentPreset: 'standard',
    });
    assert.equal(stdGrouped.researchActionGroup.items.some((s) => s.name === 'smoke-check'), true);
    assert.equal(stdGrouped.researchActionGroup.items.some((s) => s.name === 'cordis-only-audit'), false);

    const cordisGrouped = groupAndFilterSlashSkills(
      [
        {
          name: 'cordis-only-audit',
          description: '仅创造模式可见',
          source: 'project-dsh',
          modelInvocable: false,
          role: 'research-action',
          invocationPolicy: 'composable',
          presetId: 'cordis',
          disabled: true,
          guidanceRoute: 'settings',
        },
      ],
      '',
      {
        workspaceSignals: ['git'],
        includeCatalogDefaults: true,
        agentPreset: 'cordis',
      },
    );
    const audit = cordisGrouped.researchActionGroup.items.find((s) => s.name === 'cordis-only-audit');
    assert.ok(audit);
    assert.equal(audit.disabled, true);
    assert.equal(audit.guidanceRoute, 'settings');
  } finally {
    clearDomainExtensions();
  }
});

test('parseSessionJsonl tracks agentPreset from session header and agent-preset/selected events for post-first-turn lock', () => {
  const jsonl = [
    JSON.stringify({ type: 'session', id: 'sess-1', cwd: '/ws', agentPreset: 'standard' }),
    JSON.stringify({ type: 'agent-preset/selected', seq: 1, data: { agentPreset: 'ptc' } }),
    JSON.stringify({ type: 'turn/start', seq: 2, data: { turn: 1 } }),
    JSON.stringify({ type: 'user/message', seq: 3, data: { id: 'u1', content: [{ type: 'text', text: 'hello' }] } }),
  ].join('\n');

  const parsed = parseSessionJsonl(jsonl);
  assert.equal(parsed.agentPreset, 'ptc');
  assert.equal(parsed.turns.length, 1);
});
