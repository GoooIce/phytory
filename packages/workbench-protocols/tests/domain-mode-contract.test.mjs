import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DOMAIN_MCP_ENDPOINT_SCOPES,
  DOMAIN_MCP_PUBLIC_NAME_MAX_CHARS,
  DOMAIN_MCP_SERVER_NAME_RE,
  DOMAIN_MCP_STDIO_RUNTIMES,
  DOMAIN_MCP_TOOL_BUDGET_WARNING_THRESHOLD,
  DOMAIN_MCP_TRANSPORTS,
  DOMAIN_MODE_BASE_PRESETS,
  DOMAIN_MODE_MAX_ENVIRONMENT_NOTE_CHARS,
  DOMAIN_MODE_SKILL_MOUNTING,
  DOMAIN_PACK_PYTHON_ENTRY_BOOTSTRAP,
  DOMAIN_QUICK_TASK_INPUT_MODES,
  DOMAIN_SKILL_MAX_ROUTE_SUMMARY_CHARS,
  DOMAIN_SKILL_NAME_RE,
  buildDomainPackCredentialRef,
  computeDomainModeStaticCapabilities,
  evaluateSkillDatasetReadiness,
  formatMcpPublicToolName,
  validateDomainPackMcpServers,
  validateDomainPackOptionalCredentials,
  validateDomainPackQuickTasksIndex,
  validateDomainPackSkillsIndex,
  validateSkillFrontmatterConsistency,
  validateSkillFrontmatterObject,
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
  assert.equal(typeof DOMAIN_PACK_PYTHON_ENTRY_BOOTSTRAP, 'string');
  assert.match(DOMAIN_PACK_PYTHON_ENTRY_BOOTSTRAP, /sys\.path\.insert\(0, pack_dir\)/);
  assert.match(DOMAIN_PACK_PYTHON_ENTRY_BOOTSTRAP, /runpy\.run_path\(entry_path, run_name='__main__'\)/);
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

  // Optional redactionGate boolean declaration (ADR-0022, backward-compatible with 2.0.0)
  const gated = validateDomainPackQuickTasksIndex(
    [
      {
        id: 'qt-redacted',
        group: 'diagnostics',
        groupLabel: '诊断核查',
        title: '脱敏摘要核查',
        displayPrompt: '请先脱敏再核查记录',
        inputMode: 'data',
        redactionGate: true,
      },
      {
        id: 'qt-plain',
        group: 'diagnostics',
        groupLabel: '诊断核查',
        title: '普通核查',
        displayPrompt: '请执行普通核查',
        inputMode: 'topic',
      },
    ],
    { declaredSkillNames: [] },
  );
  assert.equal(gated.ok, true);
  assert.equal(gated.quickTasks[0].redactionGate, true);
  assert.equal(Object.hasOwn(gated.quickTasks[1], 'redactionGate'), false);

  const badGate = validateDomainPackQuickTasksIndex(
    [
      {
        id: 'qt-bad-gate',
        group: 'diagnostics',
        groupLabel: '诊断核查',
        title: '非法脱敏配置',
        displayPrompt: 'Prompt',
        inputMode: 'data',
        redactionGate: 'true',
      },
    ],
    { declaredSkillNames: [] },
  );
  assert.equal(badGate.ok, false);
  assert.match(badGate.error, /redactionGate/i);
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

test('validateDomainPackMcpServers enforces managed runtime allowlist, URL classification, declaredTools rules, budget warning (>15), and optionalCredentials guards', () => {
  assert.deepEqual(DOMAIN_MCP_TRANSPORTS, ['stdio', 'streamable-http']);
  assert.deepEqual(DOMAIN_MCP_STDIO_RUNTIMES, ['node', 'python']);
  assert.deepEqual(DOMAIN_MCP_ENDPOINT_SCOPES, ['local_stdio', 'loopback_http', 'remote_https']);
  assert.equal(DOMAIN_MCP_TOOL_BUDGET_WARNING_THRESHOLD, 15);
  assert.equal(DOMAIN_MCP_PUBLIC_NAME_MAX_CHARS, 64);
  assert.equal(DOMAIN_MCP_SERVER_NAME_RE.test('smoke_stub-1'), true);
  assert.equal(DOMAIN_MCP_SERVER_NAME_RE.test('bad.server'), false);
  assert.equal(formatMcpPublicToolName('smoke_stub', 'smoke_lookup'), 'mcp__smoke_stub__smoke_lookup');
  assert.equal(
    buildDomainPackCredentialRef('smoke-fixture-pack', 'SMOKE_OPTIONAL_API_KEY'),
    'DOMAIN_PACK_SMOKE_FIXTURE_PACK__SMOKE_OPTIONAL_API_KEY',
  );

  // Valid bundle: local stdio node + loopback http + remote https
  const ok = validateDomainPackMcpServers([
    {
      serverName: 'smoke_stub',
      transport: 'stdio',
      runtime: 'node',
      entry: 'mcp/smoke_stub_mcp.mjs',
      readOnly: true,
      declaredTools: [
        { name: 'smoke_lookup', readOnly: true, summary: 'Read-only lookup' },
      ],
      optionalCredentials: [
        { envVar: 'SMOKE_OPTIONAL_API_KEY', label: 'Smoke API Key', required: false },
      ],
    },
    {
      serverName: 'local_loop',
      transport: 'streamable-http',
      url: 'http://127.0.0.1:9123/mcp',
      readOnly: false,
    },
    {
      serverName: 'local_loop_v6',
      transport: 'streamable-http',
      url: 'http://[::1]:9124/mcp',
    },
    {
      serverName: 'remote_api',
      transport: 'streamable-http',
      url: 'https://mcp.example.org/v1',
      readOnly: true,
      declaredTools: [{ name: 'remote_fetch', readOnly: true, summary: 'Remote lookup' }],
    },
  ]);
  assert.equal(ok.ok, true);
  assert.equal(ok.mcpServers.length, 4);
  assert.equal(ok.mcpServers[0].endpointScope, 'local_stdio');
  assert.equal(ok.mcpServers[0].requiresRemoteAuthorization, false);
  assert.equal(ok.mcpServers[1].endpointScope, 'loopback_http');
  assert.equal(ok.mcpServers[1].requiresRemoteAuthorization, false);
  assert.equal(ok.mcpServers[2].endpointScope, 'loopback_http');
  assert.equal(ok.mcpServers[3].endpointScope, 'remote_https');
  assert.equal(ok.mcpServers[3].requiresRemoteAuthorization, true);
  assert.equal(ok.readOnlyToolCount, 2);
  assert.deepEqual(ok.warnings, []);

  // Rejects arbitrary command on stdio
  for (const cmd of ['bash', 'sh', 'npx', 'curl', 'node', 'python3']) {
    const res = validateDomainPackMcpServers([
      { serverName: 'evil_srv', transport: 'stdio', command: cmd, runtime: 'node', entry: 'mcp/a.mjs' },
    ]);
    assert.equal(res.ok, false, `expected command="${cmd}" to be rejected`);
    assert.match(res.error, /command/i);
  }

  // Rejects invalid runtime, traversal/absolute entry, non-loopback http, invalid serverName
  for (const badServer of [
    { serverName: 'bad_rt', transport: 'stdio', runtime: 'bash', entry: 'mcp/a.sh' },
    { serverName: 'bad_trav', transport: 'stdio', runtime: 'node', entry: '../escape.mjs' },
    { serverName: 'bad_abs', transport: 'stdio', runtime: 'node', entry: '/etc/passwd' },
    { serverName: 'bad_http', transport: 'streamable-http', url: 'http://api.example.org/mcp' },
    { serverName: 'bad_proto', transport: 'streamable-http', url: 'file:///tmp/mcp' },
    { serverName: 'bad_creds_url', transport: 'streamable-http', url: 'https://user:pass@api.example.org/mcp' },
    { serverName: 'a'.repeat(33), transport: 'stdio', runtime: 'node', entry: 'mcp/a.mjs' },
    { serverName: 'bad:name', transport: 'stdio', runtime: 'node', entry: 'mcp/a.mjs' },
    // readOnly: true local stdio MUST declare non-empty declaredTools
    { serverName: 'ro_empty', transport: 'stdio', runtime: 'node', entry: 'mcp/a.mjs', readOnly: true },
    { serverName: 'ro_zero', transport: 'stdio', runtime: 'node', entry: 'mcp/a.mjs', readOnly: true, declaredTools: [] },
    // Public tool name mcp__<serverName>__<name> > 64 chars rejected
    {
      serverName: 's'.repeat(32),
      transport: 'stdio',
      runtime: 'node',
      entry: 'mcp/a.mjs',
      readOnly: true,
      declaredTools: [{ name: 't'.repeat(26), readOnly: true, summary: 'too long' }],
    },
  ]) {
    const res = validateDomainPackMcpServers([badServer]);
    assert.equal(res.ok, false, `expected invalid server to fail: ${JSON.stringify(badServer)}`);
  }

  // Tool budget warning when total declared tools > 15 (does not block)
  const sixteenTools = Array.from({ length: 16 }, (_, i) => ({
    name: `tool_${i + 1}`,
    readOnly: true,
    summary: `Tool ${i + 1}`,
  }));
  const overBudget = validateDomainPackMcpServers([
    {
      serverName: 'big_srv',
      transport: 'stdio',
      runtime: 'node',
      entry: 'mcp/big.mjs',
      readOnly: true,
      declaredTools: sixteenTools,
    },
  ]);
  assert.equal(overBudget.ok, true);
  assert.equal(overBudget.totalDeclaredTools, 16);
  assert.equal(overBudget.warnings.length, 1);
  assert.equal(overBudget.warnings[0].code, 'mcp_tool_budget_exceeded');

  // Optional credentials reject forbidden env vars and required: true
  for (const badEnv of ['PATH', 'HOME', 'NODE_OPTIONS', 'PYTHONPATH', 'PYTHONHOME', 'DSH_HOME', 'PHYTORY_DATA_DIR', 'lowercase_key']) {
    const res = validateDomainPackOptionalCredentials([{ envVar: badEnv, label: 'Bad' }]);
    assert.equal(res.ok, false, `expected forbidden envVar "${badEnv}" to be rejected`);
  }
  const reqTrue = validateDomainPackOptionalCredentials([{ envVar: 'PUBLIC_DB_API_KEY', label: 'Key', required: true }]);
  assert.equal(reqTrue.ok, false);
});

test('validateSkillFrontmatterObject validates canonical frontmatter and rejects legacy keys, invalid names, and >4000-char descriptions', () => {
  const valid = validateSkillFrontmatterObject(
    {
      name: 'neutral-check',
      description: 'Valid neutral skill.',
      'disable-model-invocation': true,
      invocationPolicy: 'user-only',
    },
    'skills/neutral-check/SKILL.md',
  );
  assert.equal(valid.ok, true);
  assert.equal(valid.name, 'neutral-check');
  assert.equal(valid.disableModelInvocation, true);
  assert.equal(valid.invocationPolicy, 'user-only');

  const legacy = validateSkillFrontmatterObject({
    name: 'neutral-check',
    description: 'Legacy field.',
    disableModelInvocation: true,
  });
  assert.equal(legacy.ok, false);
  assert.equal(legacy.errorCode, 'invalid_frontmatter');

  const badName = validateSkillFrontmatterObject({
    name: 'Bad_Name',
    description: 'Invalid name.',
  });
  assert.equal(badName.ok, false);
  assert.equal(badName.errorCode, 'invalid_skill_name');

  const longDesc = validateSkillFrontmatterObject({
    name: 'neutral-check',
    description: 'x'.repeat(4001),
  });
  assert.equal(longDesc.ok, false);
  assert.equal(longDesc.errorCode, 'invalid_frontmatter');

  const notUserInvocable = validateSkillFrontmatterObject({
    name: 'neutral-check',
    description: 'Hidden skill.',
    'user-invocable': false,
  });
  assert.equal(notUserInvocable.ok, false);
  assert.equal(notUserInvocable.errorCode, 'invalid_frontmatter');
});

test('validateDomainPackQuickTasksIndex enforces 300-char description bound and optional entrySkill', () => {
  const ok = validateDomainPackQuickTasksIndex(
    [
      {
        id: 'qt-no-entry',
        group: 'diagnostics',
        groupLabel: '诊断核查',
        title: '无主技能快捷任务',
        description: 'a'.repeat(300),
        displayPrompt: '执行两阶段动态挂载任务',
        inputMode: 'data',
      },
    ],
    { declaredSkillNames: [] },
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.quickTasks[0].entrySkill, undefined);
  assert.equal(ok.quickTasks[0].description.length, 300);

  const tooLong = validateDomainPackQuickTasksIndex(
    [
      {
        id: 'qt-long-desc',
        group: 'diagnostics',
        groupLabel: '诊断核查',
        title: '超长描述',
        description: 'a'.repeat(301),
        displayPrompt: '执行任务',
        inputMode: 'topic',
      },
    ],
    { declaredSkillNames: [] },
  );
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.error, /300/);
});
