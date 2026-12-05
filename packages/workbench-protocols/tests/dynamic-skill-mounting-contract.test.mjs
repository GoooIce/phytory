import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DYNAMIC_SKILL_BUILTIN_PRESETS,
  DYNAMIC_SKILL_DRIVERS,
  DYNAMIC_SKILL_MAX_MOUNTED,
  DYNAMIC_SKILL_MOUNT_PHASES,
  DYNAMIC_SKILL_QUICK_TASK_TIMEOUT_MS,
  DYNAMIC_SKILL_ROUTE_KINDS,
  DYNAMIC_SKILL_STAGE1_BATCH_SIZE,
  DYNAMIC_SKILL_STAGE1_TIMEOUT_MS,
  DYNAMIC_SKILL_STAGE1_TOP_K,
  DYNAMIC_SKILL_STAGE2_TIMEOUT_MS,
  DYNAMIC_SKILL_TOTAL_TIMEOUT_MS,
  aggregateStage1Candidates,
  buildQuickTaskDecisionsRequest,
  buildQuickTaskLlmPrompt,
  buildQuickTaskSystemOneRequest,
  buildStage1DecisionsRequest,
  buildStage1LlmPrompt,
  buildStage1SystemOneRequest,
  buildStage2DecisionsRequest,
  buildStage2LlmPrompt,
  buildStage2SystemOneRequest,
  extractExplicitSlashSkillNames,
  formatStage1SkillLine,
  isBuiltinGeneralPreset,
  isGreetingOrUltraShortAck,
  parseQuickTaskConditionalResponse,
  parseQuickTaskLlmResponse,
  parseStage1DecisionResponse,
  parseStage1LlmResponse,
  parseStage2DecisionResponse,
  parseStage2LlmResponse,
  partitionSkillCatalogIntoBatches,
  renderDynamicSkillContent,
  renderQuickTaskGuidance,
  sanitizeDynamicSkillAuditEntry,
} from '../src/dynamic-skill-mounting-contract.mjs';

test('contract constants match ADR-0018/0019 budgets and #165 UI state enums', () => {
  assert.deepEqual(DYNAMIC_SKILL_MOUNT_PHASES, ['idle', 'deciding', 'mounted', 'none', 'skipped', 'fail_open']);
  assert.deepEqual(DYNAMIC_SKILL_ROUTE_KINDS, ['none', 'explicit_slash', 'local_skip', 'quick_task_narrow', 'two_stage']);
  assert.deepEqual(DYNAMIC_SKILL_DRIVERS, ['local', 'decisions', 'systemone', 'llm', 'fallback']);
  assert.deepEqual(DYNAMIC_SKILL_BUILTIN_PRESETS, ['standard', 'ptc', 'minimal', 'cordis']);
  assert.equal(DYNAMIC_SKILL_MAX_MOUNTED, 3);
  assert.equal(DYNAMIC_SKILL_STAGE1_BATCH_SIZE, 120);
  assert.equal(DYNAMIC_SKILL_STAGE1_TOP_K, 5);
  assert.equal(DYNAMIC_SKILL_STAGE1_TIMEOUT_MS, 2500);
  assert.equal(DYNAMIC_SKILL_STAGE2_TIMEOUT_MS, 2000);
  assert.equal(DYNAMIC_SKILL_TOTAL_TIMEOUT_MS, 4500);
  assert.equal(DYNAMIC_SKILL_QUICK_TASK_TIMEOUT_MS, 2500);
});

test('isBuiltinGeneralPreset identifies all four builtin modes and excludes custom domain presets', () => {
  for (const preset of ['standard', 'ptc', 'minimal', 'cordis', ' STANDARD ', '', null, undefined]) {
    assert.equal(isBuiltinGeneralPreset(preset), true, `expected builtin for ${String(preset)}`);
  }
  assert.equal(isBuiltinGeneralPreset('neutral-mode'), false);
  assert.equal(isBuiltinGeneralPreset('smoke-neutral'), false);
});

test('extractExplicitSlashSkillNames parses whitespace-bounded kebab-case slash commands without false positives on paths', () => {
  assert.deepEqual(extractExplicitSlashSkillNames('/neutral-check inspect table'), ['neutral-check']);
  assert.deepEqual(extractExplicitSlashSkillNames('please run /alpha-one and /beta-2 twice /alpha-one'), ['alpha-one', 'beta-2']);
  assert.deepEqual(extractExplicitSlashSkillNames('check /usr/local/bin/python and ratio 5/8'), []);
  assert.deepEqual(extractExplicitSlashSkillNames('https://example.com/some-skill is a link'), []);
  assert.deepEqual(extractExplicitSlashSkillNames(''), []);
});

test('isGreetingOrUltraShortAck matches Chinese/English greetings & short acks without swallowing real tasks', () => {
  for (const ack of [
    '好的',
    '好的！',
    '继续',
    '请继续。',
    '谢谢',
    '收到',
    '明白',
    '嗯嗯',
    '你好',
    'ok',
    'OK!',
    'thanks',
    'Thank you.',
    'yes',
    'sure',
    'got it',
    'continue',
    'LGTM',
    '   ',
  ]) {
    assert.equal(isGreetingOrUltraShortAck(ack), true, `expected local_skip for ${JSON.stringify(ack)}`);
  }

  for (const realPrompt of [
    '请分析这份样本的差异指标并绘制火山图',
    'run quality check on dataset.csv',
    '检查数据',
    '画折线图',
    'compare model A and model B',
    '/neutral-check',
    'ok, now run cluster validation on table 2',
    '好的，顺便帮我核对一下目录里的版本清单',
  ]) {
    assert.equal(isGreetingOrUltraShortAck(realPrompt), false, `must not skip real prompt ${JSON.stringify(realPrompt)}`);
  }
});

test('partitionSkillCatalogIntoBatches splits 584 skills into 5 flat batches of <=120 with concise <=240 routeSummary lines', () => {
  const longSummary = 'S'.repeat(400);
  const catalog = Array.from({ length: 584 }, (_, idx) => ({
    name: `skill-${String(idx + 1).padStart(3, '0')}`,
    group: `group-${idx % 27}`,
    groupLabel: `子域 ${(idx % 27) + 1}`,
    routeSummary: idx === 0 ? longSummary : `Summary for skill ${idx + 1}`,
    description: `Full description for skill ${idx + 1}`,
  }));

  const batches = partitionSkillCatalogIntoBatches(catalog, 120);
  assert.equal(batches.length, 5);
  assert.deepEqual(batches.map((b) => b.length), [120, 120, 120, 120, 104]);

  const formatted = formatStage1SkillLine(catalog[0]);
  assert.ok(formatted.startsWith('[skill-001 | 子域 1 | '));
  assert.ok(formatted.endsWith(']'));
  const summaryPart = formatted.slice('[skill-001 | 子域 1 | '.length, -1);
  assert.ok(summaryPart.length <= 240);
});

test('Stage-1 builders, parsers, and Top-5 aggregator handle Decisions, SystemOne, and LLM payloads while filtering hallucinations', () => {
  const batch = [
    { name: 'skill-alpha', groupLabel: 'Diagnostics', routeSummary: 'Run alpha diagnostic' },
    { name: 'skill-beta', groupLabel: 'Synthesis', routeSummary: 'Run beta synthesis' },
    { name: 'skill-gamma', groupLabel: 'Quality', routeSummary: 'Run gamma qc' },
  ];

  const decReq = buildStage1DecisionsRequest({
    model: 'router-fast',
    prompt: 'run diagnostics and qc',
    batch,
    batchIndex: 0,
    batchCount: 2,
  });
  assert.equal(decReq.model, 'router-fast');
  assert.equal(Array.isArray(decReq.questions), true);
  assert.ok(decReq.input.includes('[skill-alpha | Diagnostics | Run alpha diagnostic]'));

  const s1Req = buildStage1SystemOneRequest({
    model: 'clef-flash',
    prompt: 'run diagnostics and qc',
    batch,
    batchIndex: 0,
    batchCount: 2,
  });
  assert.equal(s1Req.model, 'clef-flash');
  assert.equal(typeof s1Req.questions, 'object');

  const llmReq = buildStage1LlmPrompt({
    prompt: 'run diagnostics and qc',
    batch,
    batchIndex: 0,
    batchCount: 2,
  });
  assert.ok(llmReq.system.includes('UNTRUSTED DATA'));
  assert.ok(llmReq.userPrompt.includes('skill-alpha'));

  const allowed = new Set(batch.map((s) => s.name));
  const parsedDec = parseStage1DecisionResponse({
    answers: [
      { name: 'has_relevant_skill', probability: 0.92 },
      { name: 'candidate_1', choice: 'skill-alpha', probability: 0.91 },
      { name: 'candidate_2', choice: 'hallucinated-skill', probability: 0.88 },
      { name: 'candidate_3', choice: 'skill-gamma', probability: 0.72 },
    ],
  }, allowed);
  assert.equal(parsedDec.ok, true);
  assert.deepEqual(parsedDec.value.candidates.map((c) => c.name), ['skill-alpha', 'skill-gamma']);

  const parsedNone = parseStage1DecisionResponse({
    answers: {
      has_relevant_skill: { probability: 0.05 },
      candidate_1: { choice: 'skill-alpha' },
    },
  }, allowed);
  assert.equal(parsedNone.ok, true);
  assert.deepEqual(parsedNone.value.candidates, []);

  const parsedLlm = parseStage1LlmResponse({
    candidates: [
      { name: 'skill-beta', score: 0.85 },
      { name: 'fake-id', score: 0.99 },
      'skill-alpha',
    ],
  }, allowed);
  assert.equal(parsedLlm.ok, true);
  assert.deepEqual(parsedLlm.value.candidates.map((c) => c.name), ['skill-beta', 'skill-alpha']);

  const top5 = aggregateStage1Candidates([
    [{ name: 's1', score: 0.7 }, { name: 's2', score: 0.95 }],
    [{ name: 's2', score: 0.6 }, { name: 's3', score: 0.9 }, { name: 's4', score: 0.85 }, { name: 's5', score: 0.8 }, { name: 's6', score: 0.75 }, { name: 's7', score: 0.5 }],
  ], 5);
  assert.deepEqual(top5.map((c) => c.name), ['s2', 's3', 's4', 's5', 's6']);
});

test('Stage-2 builders and parsers send full description, enforce 0..3 cap, distinguish none vs hallucinated-only', () => {
  const top5 = [
    { name: 'skill-1', groupLabel: 'G1', description: 'FULL_DESCRIPTION_ONE detailed instructions.' },
    { name: 'skill-2', groupLabel: 'G2', description: 'FULL_DESCRIPTION_TWO detailed instructions.' },
    { name: 'skill-3', groupLabel: 'G3', description: 'FULL_DESCRIPTION_THREE detailed instructions.' },
    { name: 'skill-4', groupLabel: 'G4', description: 'FULL_DESCRIPTION_FOUR detailed instructions.' },
  ];
  const allowed = new Set(top5.map((s) => s.name));

  const decReq = buildStage2DecisionsRequest({ model: 'router-fast', prompt: 'help', candidates: top5 });
  assert.ok(decReq.input.includes('FULL_DESCRIPTION_ONE'));
  const s1Req = buildStage2SystemOneRequest({ model: 'clef-flash', prompt: 'help', candidates: top5 });
  assert.ok(s1Req.state.includes('FULL_DESCRIPTION_TWO'));
  const llmReq = buildStage2LlmPrompt({ prompt: 'help', candidates: top5 });
  assert.ok(llmReq.userPrompt.includes('FULL_DESCRIPTION_THREE'));

  const okDec = parseStage2DecisionResponse({
    answers: [
      { name: 'should_mount', probability: 0.95 },
      { name: 'skill_1', choice: 'skill-2' },
      { name: 'skill_2', choice: 'skill-4' },
      { name: 'skill_3', choice: 'skill-2' },
    ],
  }, allowed);
  assert.equal(okDec.ok, true);
  assert.equal(okDec.value.shouldMount, true);
  assert.deepEqual(okDec.value.skills, ['skill-2', 'skill-4']);

  const noneDec = parseStage2DecisionResponse({
    answers: { should_mount: { probability: 0.1 }, skill_1: { choice: 'skill-1' } },
  }, allowed);
  assert.equal(noneDec.ok, true);
  assert.equal(noneDec.value.shouldMount, false);
  assert.deepEqual(noneDec.value.skills, []);

  const hallucinatedOnly = parseStage2DecisionResponse({
    answers: {
      should_mount: { probability: 0.9 },
      skill_1: { choice: 'nonexistent-skill' },
      skill_2: { choice: 'none' },
      skill_3: { choice: 'none' },
    },
  }, allowed);
  assert.equal(hallucinatedOnly.ok, true);
  assert.equal(hallucinatedOnly.value.hadUnrecognizedSelection, true);
  assert.deepEqual(hallucinatedOnly.value.skills, []);

  const llmRes = parseStage2LlmResponse({
    shouldMount: true,
    skills: ['skill-1', 'skill-2', 'skill-3', 'skill-4'],
  }, allowed);
  assert.equal(llmRes.ok, true);
  assert.deepEqual(llmRes.value.skills, ['skill-1', 'skill-2', 'skill-3']);
});

test('Quick-task conditional builders and parsers enforce trigger predicates and maxAdditional cap', () => {
  const conditionalSkills = [
    { skill: 'cond-a', when: 'When checking data provenance', groupLabel: 'Diagnostics', description: 'Check provenance' },
    { skill: 'cond-b', when: 'When generating charts', groupLabel: 'Viz', description: 'Plot charts' },
    { skill: 'cond-c', when: 'When checking versions', groupLabel: 'Audit', description: 'Check versions' },
  ];

  const decReq = buildQuickTaskDecisionsRequest({
    model: 'router-fast',
    prompt: 'check provenance and plot charts and check versions',
    quickTask: { id: 'qt-1', title: 'Audit', entrySkill: 'entry-1' },
    conditionalSkills,
  });
  assert.ok(decReq.input.includes('When checking data provenance'));
  assert.equal(decReq.questions.length, 3);

  const s1Req = buildQuickTaskSystemOneRequest({
    model: 'clef-flash',
    prompt: 'check provenance',
    quickTask: { id: 'qt-1', title: 'Audit', entrySkill: 'entry-1' },
    conditionalSkills,
  });
  assert.ok(Object.hasOwn(s1Req.questions, 'mount_cond-a'));

  const llmReq = buildQuickTaskLlmPrompt({
    prompt: 'check provenance',
    quickTask: { id: 'qt-1', title: 'Audit', entrySkill: 'entry-1' },
    conditionalSkills,
  });
  assert.ok(llmReq.userPrompt.includes('When generating charts'));

  const parsed = parseQuickTaskConditionalResponse({
    answers: {
      'mount_cond-a': { probability: 0.91 },
      'mount_cond-b': { probability: 0.78 },
      'mount_cond-c': { probability: 0.85 },
    },
  }, conditionalSkills, 2);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.value.skills, ['cond-a', 'cond-c']);

  const parsedLlm = parseQuickTaskLlmResponse({
    skills: ['cond-b', 'ghost-skill', 'cond-a', 'cond-c'],
  }, conditionalSkills, 2);
  assert.equal(parsedLlm.ok, true);
  assert.deepEqual(parsedLlm.value.skills, ['cond-b', 'cond-a']);
});

test('renderDynamicSkillContent and renderQuickTaskGuidance format canonical tags with escaping', () => {
  const rendered = renderDynamicSkillContent({
    name: 'neutral-check',
    provider: 'domain-packs',
    resourceBase: { kind: 'directory', path: '/pack/skills/neutral-check' },
    content: '# Neutral Check\n\nFollow steps.',
  });
  assert.ok(rendered.includes('<skill_content name="neutral-check">'));
  assert.ok(rendered.includes('Base directory for this skill: /pack/skills/neutral-check'));
  assert.ok(rendered.includes('<skill_instructions>\n# Neutral Check\n\nFollow steps.\n</skill_instructions>'));

  const guidance = renderQuickTaskGuidance({
    quickTaskId: 'smoke-baseline-check',
    title: 'Baseline Check',
    deliverables: ['Checklist', 'Risk summary'],
    stopConditions: ['All checks resolved'],
  });
  assert.ok(guidance.includes('<quick_task_guidance id="smoke-baseline-check">'));
  assert.ok(guidance.includes('- Checklist'));
  assert.ok(guidance.includes('- All checks resolved'));
});

test('sanitizeDynamicSkillAuditEntry strips all unknown fields and bounds every value strictly', () => {
  const entry = sanitizeDynamicSkillAuditEntry({
    timestamp: '2026-12-05T10:00:00.000Z',
    agentPreset: 'neutral-mode',
    routeKind: 'two_stage',
    driver: 'decisions',
    durationMs: 312.7,
    mountedSkillIds: ['neutral-check', 'INVALID SKILL SECRET', 'smoke-summary-brief'],
    phase: 'mounted',
    reasonCode: 'OK! secret=sk-1234567890',
    prompt: 'CANARY_PROMPT_MUST_NEVER_BE_LOGGED',
    apiKey: 'sk-super-secret',
  });

  assert.deepEqual(Object.keys(entry).sort(), [
    'agentPreset',
    'driver',
    'durationMs',
    'mountedSkillIds',
    'phase',
    'reasonCode',
    'routeKind',
    'timestamp',
  ]);
  assert.deepEqual(entry.mountedSkillIds, ['neutral-check', 'smoke-summary-brief']);
  assert.equal(entry.durationMs, 312);
  assert.equal(entry.reasonCode, 'unknown');
  const serialized = JSON.stringify(entry);
  assert.equal(serialized.includes('CANARY_PROMPT'), false);
  assert.equal(serialized.includes('sk-super-secret'), false);
  assert.equal(serialized.includes('sk-1234567890'), false);
});
