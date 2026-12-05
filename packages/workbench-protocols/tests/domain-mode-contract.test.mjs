import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DOMAIN_MODE_BASE_PRESETS,
  DOMAIN_MODE_MAX_ENVIRONMENT_NOTE_CHARS,
  DOMAIN_MODE_SKILL_MOUNTING,
  DOMAIN_QUICK_TASK_INPUT_MODES,
  DOMAIN_SKILL_MAX_ROUTE_SUMMARY_CHARS,
  DOMAIN_SKILL_NAME_RE,
  computeDomainModeStaticCapabilities,
  evaluateSkillDatasetReadiness,
  validateDomainPackQuickTasksIndex,
  validateDomainPackSkillsIndex,
  validateSkillFrontmatterConsistency,
} from '../src/domain-mode-contract.mjs';
import {
  RETIRED_SKILL_NAMES,
  buildEffectiveSkillsCatalog,
} from '../src/phytory-skills-catalog.mjs';

test('domain-mode contract exports expected canonical enums and bounds', () => {
  assert.deepEqual(DOMAIN_MODE_BASE_PRESETS, ['standard', 'ptc']);
  assert.deepEqual(DOMAIN_MODE_SKILL_MOUNTING, ['dynamic', 'static']);
  assert.deepEqual(DOMAIN_QUICK_TASK_INPUT_MODES, ['topic', 'data']);
  assert.equal(DOMAIN_MODE_MAX_ENVIRONMENT_NOTE_CHARS, 2000);
  assert.equal(DOMAIN_SKILL_MAX_ROUTE_SUMMARY_CHARS, 240);
  assert.equal(DOMAIN_SKILL_NAME_RE.test('smoke-check-1'), true);
  assert.equal(DOMAIN_SKILL_NAME_RE.test('Bad_Name'), false);
  assert.equal(DOMAIN_SKILL_NAME_RE.test('bad:name'), false);
  assert.ok(RETIRED_SKILL_NAMES.includes('loop-me'));
  assert.ok(RETIRED_SKILL_NAMES.includes('software-factory'));
});

test('validateDomainPackSkillsIndex validates canonical object & array envelopes and rejects invalid role, name, routeSummary, and undeclared dataset slots', () => {
  const okObj = validateDomainPackSkillsIndex(
    {
      schemaVersion: 1,
      skills: [
        {
          name: 'smoke-check',
          path: 'skills/smoke-check/SKILL.md',
          role: 'research-action',
          description: 'Neutral check skill.',
          invocationPolicy: 'composable',
          disableModelInvocation: false,
          group: 'diagnostics',
          groupLabel: '诊断核查',
          routeSummary: '运行中性基线核查',
          requiredDatasetSlots: ['smoke-knowledge'],
          requiresWorkspaceSignals: ['git'],
        },
      ],
    },
    { declaredDatasetSlots: ['smoke-knowledge'] },
  );
  assert.equal(okObj.ok, true);
  assert.equal(okObj.skills.length, 1);
  assert.equal(okObj.skills[0].role, 'research-action');
  assert.deepEqual(okObj.skills[0].requiredDatasetSlots, ['smoke-knowledge']);

  // Also accepts bare array envelope for inline manifest.skills[]
  const okArr = validateDomainPackSkillsIndex([
    {
      name: 'smoke-brief',
      path: 'skills/smoke-brief/SKILL.md',
      role: 'research-action',
      description: 'Brief synthesis skill.',
      invocationPolicy: 'user-only',
      disableModelInvocation: true,
    },
  ]);
  assert.equal(okArr.ok, true);
  assert.equal(okArr.skills[0].invocationPolicy, 'user-only');
  assert.equal(okArr.skills[0].disableModelInvocation, true);

  // Rejects role !== 'research-action'
  const badRole = validateDomainPackSkillsIndex([
    {
      name: 'bad-role-skill',
      path: 'skills/bad-role-skill/SKILL.md',
      role: 'methodology',
      description: 'Forbidden role.',
    },
  ]);
  assert.equal(badRole.ok, false);
  assert.match(badRole.error, /research-action/);

  // Rejects missing role
  const missingRole = validateDomainPackSkillsIndex([
    {
      name: 'no-role-skill',
      path: 'skills/no-role-skill/SKILL.md',
      description: 'Missing role.',
    },
  ]);
  assert.equal(missingRole.ok, false);
  assert.match(missingRole.error, /role/i);

  // Rejects non-kebab name
  const badName = validateDomainPackSkillsIndex([
    {
      name: 'Smoke_Check',
      path: 'skills/Smoke_Check/SKILL.md',
      role: 'research-action',
      description: 'Bad name.',
    },
  ]);
  assert.equal(badName.ok, false);
  assert.match(badName.error, /name/i);

  // Rejects mismatched path
  const badPath = validateDomainPackSkillsIndex([
    {
      name: 'smoke-check',
      path: 'skills/other-name/SKILL.md',
      role: 'research-action',
      description: 'Bad path.',
    },
  ]);
  assert.equal(badPath.ok, false);
  assert.match(badPath.error, /skills\/smoke-check\/SKILL\.md/);

  // Rejects routeSummary > 240 chars
  const longRoute = validateDomainPackSkillsIndex([
    {
      name: 'smoke-check',
      path: 'skills/smoke-check/SKILL.md',
      role: 'research-action',
      description: 'Valid description.',
      routeSummary: 'x'.repeat(241),
    },
  ]);
  assert.equal(longRoute.ok, false);
  assert.match(longRoute.error, /240/);

  // Rejects undeclared requiredDatasetSlots
  const badSlot = validateDomainPackSkillsIndex(
    [
      {
        name: 'smoke-check',
        path: 'skills/smoke-check/SKILL.md',
        role: 'research-action',
        description: 'Needs missing slot.',
        requiredDatasetSlots: ['undeclared-slot'],
      },
    ],
    { declaredDatasetSlots: ['smoke-knowledge'] },
  );
  assert.equal(badSlot.ok, false);
  assert.match(badSlot.error, /undeclared-slot/);

  // Rejects conflicting invocationPolicy vs disableModelInvocation
  const conflictPolicy = validateDomainPackSkillsIndex([
    {
      name: 'smoke-check',
      path: 'skills/smoke-check/SKILL.md',
      role: 'research-action',
      description: 'Policy clash.',
      invocationPolicy: 'composable',
      disableModelInvocation: true,
    },
  ]);
  assert.equal(conflictPolicy.ok, false);
  assert.match(conflictPolicy.error, /invocationPolicy|disable-model-invocation/i);
});

test('validateSkillFrontmatterConsistency enforces exact match on name, description, disable-model-invocation, and invocationPolicy', () => {
  const validMd = [
    '---',
    'name: smoke-gate',
    'description: User-only neutral release gate.',
    'disable-model-invocation: true',
    '---',
    '',
    '# Smoke Gate',
  ].join('\n');

  const ok = validateSkillFrontmatterConsistency(
    {
      name: 'smoke-gate',
      path: 'skills/smoke-gate/SKILL.md',
      role: 'research-action',
      description: 'User-only neutral release gate.',
      invocationPolicy: 'user-only',
      disableModelInvocation: true,
    },
    validMd,
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.skill.invocationPolicy, 'user-only');
  assert.equal(ok.skill.disableModelInvocation, true);

  // Name mismatch
  const badName = validateSkillFrontmatterConsistency(
    {
      name: 'smoke-gate',
      path: 'skills/smoke-gate/SKILL.md',
      role: 'research-action',
      description: 'User-only neutral release gate.',
    },
    validMd.replace('name: smoke-gate', 'name: other-skill'),
  );
  assert.equal(badName.ok, false);
  assert.match(badName.error, /name/i);

  // Description mismatch
  const badDesc = validateSkillFrontmatterConsistency(
    {
      name: 'smoke-gate',
      path: 'skills/smoke-gate/SKILL.md',
      role: 'research-action',
      description: 'Different description.',
      invocationPolicy: 'user-only',
    },
    validMd,
  );
  assert.equal(badDesc.ok, false);
  assert.match(badDesc.error, /description/i);

  // Policy mismatch (SKILL.md has disable-model-invocation: true, index says composable)
  const badPolicy = validateSkillFrontmatterConsistency(
    {
      name: 'smoke-gate',
      path: 'skills/smoke-gate/SKILL.md',
      role: 'research-action',
      description: 'User-only neutral release gate.',
      invocationPolicy: 'composable',
    },
    validMd,
  );
  assert.equal(badPolicy.ok, false);
  assert.match(badPolicy.error, /invocationPolicy|disable-model-invocation/i);

  // Reverse policy mismatch (SKILL.md omits disable-model-invocation, index says user-only)
  const composableMd = [
    '---',
    'name: smoke-check',
    'description: Composable check skill.',
    '---',
    '',
    '# Body',
  ].join('\n');
  const badReverse = validateSkillFrontmatterConsistency(
    {
      name: 'smoke-check',
      path: 'skills/smoke-check/SKILL.md',
      role: 'research-action',
      description: 'Composable check skill.',
      invocationPolicy: 'user-only',
    },
    composableMd,
  );
  assert.equal(badReverse.ok, false);
  assert.match(badReverse.error, /invocationPolicy|disable-model-invocation/i);
});

test('validateDomainPackQuickTasksIndex validates structure and blocks dangling entrySkill, conditionalSkills, and dataRequirements', () => {
  const valid = validateDomainPackQuickTasksIndex(
    {
      schemaVersion: 1,
      quickTasks: [
        {
          id: 'smoke-baseline',
          group: 'diagnostics',
          groupLabel: '诊断核查',
          title: '基线核查',
          displayPrompt: '请运行基线核查',
          inputMode: 'topic',
          entrySkill: 'smoke-check',
          conditionalSkills: [
            { skill: 'smoke-audit', when: '当需要核对知识目录时' },
          ],
          dataRequirements: ['smoke-knowledge'],
          deliverables: ['核查清单'],
          stopConditions: ['核查完成即停止'],
        },
      ],
    },
    {
      declaredSkillNames: ['smoke-check', 'smoke-audit'],
      declaredDatasetSlots: ['smoke-knowledge'],
    },
  );
  assert.equal(valid.ok, true);
  assert.equal(valid.quickTasks.length, 1);
  assert.equal(valid.quickTasks[0].entrySkill, 'smoke-check');

  // Dangling entrySkill
  const badEntry = validateDomainPackQuickTasksIndex(
    [
      {
        id: 'qt-1',
        group: 'diagnostics',
        groupLabel: '诊断核查',
        title: 'Bad Entry',
        displayPrompt: 'Prompt',
        inputMode: 'topic',
        entrySkill: 'ghost-skill',
      },
    ],
    { declaredSkillNames: ['smoke-check'] },
  );
  assert.equal(badEntry.ok, false);
  assert.match(badEntry.error, /ghost-skill/);

  // Dangling conditionalSkills[].skill
  const badCond = validateDomainPackQuickTasksIndex(
    [
      {
        id: 'qt-2',
        group: 'diagnostics',
        groupLabel: '诊断核查',
        title: 'Bad Cond',
        displayPrompt: 'Prompt',
        inputMode: 'data',
        entrySkill: 'smoke-check',
        conditionalSkills: [{ skill: 'missing-cond', when: 'when needed' }],
      },
    ],
    { declaredSkillNames: ['smoke-check'] },
  );
  assert.equal(badCond.ok, false);
  assert.match(badCond.error, /missing-cond/);

  // Duplicate id
  const dupId = validateDomainPackQuickTasksIndex(
    [
      {
        id: 'dup-qt',
        group: 'g1',
        groupLabel: 'G1',
        title: 'A',
        displayPrompt: 'A',
        inputMode: 'topic',
      },
      {
        id: 'dup-qt',
        group: 'g1',
        groupLabel: 'G1',
        title: 'B',
        displayPrompt: 'B',
        inputMode: 'data',
      },
    ],
    { declaredSkillNames: [] },
  );
  assert.equal(dupId.ok, false);
  assert.match(dupId.error, /duplicate/i);
});

test('computeDomainModeStaticCapabilities aggregates zero-process counts and evaluateSkillDatasetReadiness computes dual-tier status', () => {
  const caps = computeDomainModeStaticCapabilities({
    skillMounting: 'dynamic',
    skills: [
      { name: 's1', group: 'diagnostics', groupLabel: '诊断核查' },
      { name: 's2', group: 'diagnostics', groupLabel: '诊断核查' },
      { name: 's3', group: 'synthesis', groupLabel: '综合汇总' },
    ],
    quickTasks: [{ id: 'q1', group: 'diagnostics', groupLabel: '诊断核查' }],
    mcpServers: [
      {
        serverName: 'srv_a',
        declaredTools: [
          { name: 'tool_ro_1', readOnly: true },
          { name: 'tool_rw_1', readOnly: false },
          { name: 'tool_ro_2', readOnly: true },
        ],
      },
    ],
  });
  assert.equal(caps.subdomainCount, 2);
  assert.equal(caps.dynamicSkillCount, 3);
  assert.equal(caps.totalSkillCount, 3);
  assert.equal(caps.quickTaskCount, 1);
  assert.equal(caps.readOnlyToolCount, 2);
  assert.deepEqual(caps.subdomains, [
    { group: 'diagnostics', groupLabel: '诊断核查', skillCount: 2 },
    { group: 'synthesis', groupLabel: '综合汇总', skillCount: 1 },
  ]);

  const unready = evaluateSkillDatasetReadiness(
    { requiredDatasetSlots: ['slot-a', 'slot-b'] },
    { 'slot-a': { path: '/data/a', schemaVersion: '1.0', required: false } },
  );
  assert.equal(unready.datasetReady, false);
  assert.deepEqual(unready.missingDatasetSlots, ['slot-b']);
  assert.equal(unready.guidanceRoute, 'settings');

  const ready = evaluateSkillDatasetReadiness(
    { requiredDatasetSlots: ['slot-a'] },
    { 'slot-a': { path: '/data/a', schemaVersion: '1.0', required: false } },
  );
  assert.equal(ready.datasetReady, true);
  assert.deepEqual(ready.missingDatasetSlots, []);
  assert.equal(ready.guidanceRoute, null);

  // buildEffectiveSkillsCatalog preserves domain-mode skill metadata & dual-tier flags
  const catalog = buildEffectiveSkillsCatalog({
    workspaceSignals: ['git'],
    domainSkills: [
      {
        name: 'smoke-knowledge-audit',
        role: 'research-action',
        invocationPolicy: 'composable',
        description: 'Audits knowledge slot',
        domainPackId: 'smoke-fixture-pack',
        group: 'diagnostics',
        groupLabel: '诊断核查',
        routeSummary: '核对知识目录',
        requiredDatasetSlots: ['smoke-knowledge'],
        datasetReady: false,
        missingDatasetSlots: ['smoke-knowledge'],
        guidanceRoute: 'settings',
      },
    ],
  });
  const found = catalog.find((s) => s.name === 'smoke-knowledge-audit');
  assert.ok(found);
  assert.equal(found.group, 'diagnostics');
  assert.equal(found.groupLabel, '诊断核查');
  assert.equal(found.datasetReady, false);
  assert.deepEqual(found.missingDatasetSlots, ['smoke-knowledge']);
  assert.equal(found.guidanceRoute, 'settings');
});
