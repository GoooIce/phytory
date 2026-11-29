import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_FACTORY_MAX_RETRY_ROUNDS,
  FACTORY_ACTIVATION_STAGES,
  FACTORY_ARTIFACTS_DIR,
  FACTORY_EXTERNAL_EXECUTORS,
  FACTORY_FIVE_QUESTION_KEYS,
  FACTORY_LIFECYCLE_STATUSES,
  PHYTORY_FACTORY_API_BASE,
  buildDefaultLocalFactorySlots,
  buildFactoryActivationBoundarySummary,
  buildFactoryPipelineGraph,
  evaluateFactoryFiveQuestionsGate,
  evaluateFactoryRunWriteGate,
  evaluateStartSlowTransition,
  factoryBlueprintNodeId,
  instantiateDomainPackFactoryTemplate,
  isFactoryBlueprintNodeId,
  normalizeFactoryBlueprint,
  renderExternalExecutorTemplate,
  validateDomainPackFactoryTemplate,
  validateFactoryFrontmatter,
} from '../src/phytory-factory-contract.mjs';
import { validateWizardDefinition } from '../src/phytory-wizard-contract.mjs';

function makeCompleteBlueprintInput(overrides = {}) {
  return {
    title: '单细胞质控批跑工厂',
    slug: 'sc-qc-factory',
    five_questions: {
      trigger_source: '新批次 FASTQ/计数矩阵进入 data/incoming/ 且触发校验事件',
      read_write_boundary: '只读 data/raw/，临时计算写入 .phytory/runtime/runs/<runId>/，仅草案分支输出报告',
      downstream_outputs: '输出质控汇总表与可视化图表指针至草案分支，不直接改写主干与原始数据',
      human_reentry_point: '刹车 3 决策简报处由研究者人工签收后再决定是否合入主干',
      idempotency_key: 'batch_id+input_sha256',
    },
    entry_sources: [
      {
        id: 'incoming-watch',
        kind: 'event',
        source: 'data/incoming/manifest.json',
        dedup_key: 'batch_id+input_sha256',
        duplicate_prevention: '按 batch_id+input_sha256 检查已有运行记录，命中则跳过建单',
      },
    ],
    three_brakes: {
      brake1: {
        enabled: true,
        profile: 'research',
        checks: ['data_sha256 校验', '产物非空且零 MOCK_PLACEHOLDER'],
      },
      brake2: {
        enabled: true,
        dual_axis_review: true,
      },
      brake3: {
        enabled: true,
        human_reentry_brief: true,
      },
    },
    retry_limit: 2,
    ...overrides,
  };
}

test('default factory blueprint pre-fills local single-machine slots, defaults to draft, and preserves extensions losslessly', () => {
  assert.equal(PHYTORY_FACTORY_API_BASE, '/thoughtdag/api/phytory-factory');
  assert.equal(FACTORY_ARTIFACTS_DIR, '.phytory/artifacts/factories');
  assert.equal(DEFAULT_FACTORY_MAX_RETRY_ROUNDS, 2);
  assert.deepEqual(FACTORY_LIFECYCLE_STATUSES, ['draft', 'validated', 'active', 'paused']);
  assert.deepEqual(FACTORY_ACTIVATION_STAGES, ['draft', 'readonly_or_draft_branch', 'gated_write_brake3']);
  assert.equal(FACTORY_FIVE_QUESTION_KEYS.length, 5);

  const slots = buildDefaultLocalFactorySlots();
  assert.equal(slots.tracker, '.phytory/work/');
  assert.equal(slots.repository, 'local-git-or-sandbox');
  assert.equal(slots.runner, 'dsh-fresh-sandbox');
  assert.equal(slots.observability, '.phytory/runtime/runs/');

  const bp = normalizeFactoryBlueprint({
    title: '夜间回归测试工厂',
    status: 'active',
    activation_stage: 'gated_write_brake3',
    custom_note: 'keep-me',
    extensions: {
      'bio-pack': { cohort: 'panel-a', minDepth: 30 },
    },
  }, { forceDraft: true });

  assert.equal(bp.status, 'draft');
  assert.equal(bp.activation_stage, 'draft');
  assert.equal(bp.local_slots.tracker, '.phytory/work/');
  assert.equal(bp.local_slots.runner, 'dsh-fresh-sandbox');
  assert.equal(bp.local_slots.observability, '.phytory/runtime/runs/');
  assert.equal(bp.custom_note, 'keep-me');
  assert.deepEqual(bp.extensions['bio-pack'], { cohort: 'panel-a', minDepth: 30 });
  assert.equal(validateFactoryFrontmatter(bp).ok, true);

  const nodeId = factoryBlueprintNodeId('ws-1', bp.slug);
  assert.equal(isFactoryBlueprintNodeId(nodeId), true);
  assert.equal(isFactoryBlueprintNodeId('work:slice-1'), false);

  const graph = buildFactoryPipelineGraph(bp);
  assert.equal(graph.nodes.length, 5);
  assert.deepEqual(
    graph.nodes.map((n) => n.id),
    ['trigger', 'stateless_run', 'brake1', 'brake2', 'brake3'],
  );
  assert.equal(graph.edges.length, 4);
  assert.equal(graph.isolatedFromWorkItemDag, true);
});

test('five-question completeness, entry-source duplicate prevention, Three Brakes, retry cap <= 2, and user-only gate', () => {
  // Incomplete blueprint fails gate and cannot be marked validated
  const emptyBp = normalizeFactoryBlueprint({ title: '未填完蓝图' }, { forceDraft: true });
  const emptyGate = evaluateFactoryFiveQuestionsGate(emptyBp);
  assert.equal(emptyGate.passed, false);
  assert.equal(emptyGate.canMarkValidated, false);
  assert.equal(emptyGate.missingQuestions.length, 5);

  // Missing duplicate-ticket prevention on one entry source is blocked
  const missingDedupBp = normalizeFactoryBlueprint(
    makeCompleteBlueprintInput({
      entry_sources: [
        { id: 'src-a', kind: 'event', source: 'git-tag', dedup_key: '', duplicate_prevention: '' },
      ],
    }),
    { forceDraft: true },
  );
  const missingDedupGate = evaluateFactoryFiveQuestionsGate(missingDedupBp);
  assert.equal(missingDedupGate.passed, false);
  assert.deepEqual(missingDedupGate.missingEntryDedup, ['src-a']);

  // Missing Brake 2 is blocked
  const missingBrake2Bp = normalizeFactoryBlueprint(
    makeCompleteBlueprintInput({
      three_brakes: {
        brake1: { enabled: true, profile: 'code', checks: ['npm test'] },
        brake2: { enabled: false, dual_axis_review: false },
        brake3: { enabled: true, human_reentry_brief: true },
      },
    }),
    { forceDraft: true },
  );
  const missingBrake2Gate = evaluateFactoryFiveQuestionsGate(missingBrake2Bp);
  assert.equal(missingBrake2Gate.passed, false);
  assert.equal(missingBrake2Gate.missingBrakes.includes('brake2'), true);

  // Retry limit > 2 is blocked
  const badRetryBp = normalizeFactoryBlueprint(
    makeCompleteBlueprintInput({ retry_limit: 4 }),
    { forceDraft: true },
  );
  const badRetryGate = evaluateFactoryFiveQuestionsGate(badRetryBp);
  assert.equal(badRetryGate.passed, false);
  assert.equal(badRetryGate.retryLimitViolation, true);

  // Unattended user-only research skill (`paper-draft`) is blocked
  const userOnlyBp = normalizeFactoryBlueprint(
    makeCompleteBlueprintInput({ target_skills: ['paper-draft'] }),
    { forceDraft: true },
  );
  const userOnlyGate = evaluateFactoryFiveQuestionsGate(userOnlyBp);
  assert.equal(userOnlyGate.passed, false);
  assert.deepEqual(userOnlyGate.userOnlyViolations, ['paper-draft']);

  // Complete blueprint passes gate and can become validated
  const completeBp = normalizeFactoryBlueprint(makeCompleteBlueprintInput(), { forceDraft: true });
  const okGate = evaluateFactoryFiveQuestionsGate(completeBp);
  assert.equal(okGate.passed, true);
  assert.equal(okGate.canMarkValidated, true);
  assert.equal(okGate.reasons.length, 0);
});

test('Start slow staged activation enforces draft -> readonly_or_draft_branch -> gated_write_brake3 and always pauses sensitive writes at Brake 3', () => {
  const validatedBp = normalizeFactoryBlueprint(
    makeCompleteBlueprintInput({ status: 'validated', activation_stage: 'draft' }),
  );

  // Cannot jump directly from draft to gated_write_brake3
  const jumpCheck = evaluateStartSlowTransition(validatedBp, 'gated_write_brake3', {
    boundaryConfirmed: true,
    humanConfirmed: true,
    completedReadonlyRuns: 0,
  });
  assert.equal(jumpCheck.allowed, false);
  assert.equal(jumpCheck.code, 'START_SLOW_STAGE_REQUIRED');

  // Stage 1 requires explicit Boundary Confirmation
  const noConfirm = evaluateStartSlowTransition(validatedBp, 'readonly_or_draft_branch', {
    boundaryConfirmed: false,
    humanConfirmed: true,
  });
  assert.equal(noConfirm.allowed, false);
  assert.equal(noConfirm.code, 'BOUNDARY_CONFIRMATION_REQUIRED');

  // Stage 1 allowed with Boundary Confirmation
  const stage1Ok = evaluateStartSlowTransition(validatedBp, 'readonly_or_draft_branch', {
    boundaryConfirmed: true,
    humanConfirmed: true,
  });
  assert.equal(stage1Ok.allowed, true);
  assert.equal(stage1Ok.nextStage, 'readonly_or_draft_branch');

  // Stage 2 blocked until at least 1 Stage 1 trial run has completed
  const stage1Bp = { ...validatedBp, status: 'active', activation_stage: 'readonly_or_draft_branch' };
  const noTrial = evaluateStartSlowTransition(stage1Bp, 'gated_write_brake3', {
    boundaryConfirmed: true,
    humanConfirmed: true,
    completedReadonlyRuns: 0,
  });
  assert.equal(noTrial.allowed, false);
  assert.equal(noTrial.code, 'START_SLOW_TRIAL_REQUIRED');

  // Stage 2 allowed after Stage 1 trial + human confirmation
  const stage2Ok = evaluateStartSlowTransition(stage1Bp, 'gated_write_brake3', {
    boundaryConfirmed: true,
    humanConfirmed: true,
    completedReadonlyRuns: 1,
  });
  assert.equal(stage2Ok.allowed, true);
  assert.equal(stage2Ok.nextStage, 'gated_write_brake3');

  // Write gate: brakeless direct write is ALWAYS forbidden
  const brakeless = evaluateFactoryRunWriteGate(
    { ...stage1Bp, activation_stage: 'gated_write_brake3' },
    { writeTarget: 'base_branch', skipBrakes: true },
  );
  assert.equal(brakeless.allowed, false);
  assert.equal(brakeless.code, 'BRAKELESS_WRITE_FORBIDDEN');

  // Write gate: base_branch / raw_data / external_submission ALWAYS pause at Brake 3
  for (const target of ['base_branch', 'raw_data', 'external_submission']) {
    const gated = evaluateFactoryRunWriteGate(
      { ...stage1Bp, activation_stage: 'gated_write_brake3' },
      { writeTarget: target },
    );
    assert.equal(gated.allowed, true);
    assert.equal(gated.mustPauseAtBrake3, true);
    assert.equal(gated.directWritePermitted, false);

    // Even in readonly_or_draft_branch, sensitive write cannot execute directly
    const stage1Write = evaluateFactoryRunWriteGate(stage1Bp, { writeTarget: target });
    assert.equal(stage1Write.allowed, false);
    assert.equal(stage1Write.code, 'START_SLOW_READONLY_STAGE_BLOCKED');
  }

  // Readonly or draft_branch output runs cleanly in Stage 1
  const draftBranch = evaluateFactoryRunWriteGate(stage1Bp, { writeTarget: 'draft_branch' });
  assert.equal(draftBranch.allowed, true);
  assert.equal(draftBranch.mustPauseAtBrake3, false);

  const summary = buildFactoryActivationBoundarySummary(validatedBp, 'readonly_or_draft_branch');
  assert.equal(summary.targetStage, 'readonly_or_draft_branch');
  assert.equal(summary.items.length >= 4, true);
});

test('external executor declarative bridge exports valid templates and wizard presets for all 5 executors without cluster scheduling', () => {
  const bp = normalizeFactoryBlueprint(makeCompleteBlueprintInput());
  assert.deepEqual(
    [...FACTORY_EXTERNAL_EXECUTORS],
    ['docker', 'snakemake', 'nextflow', 'slurm', 'github-actions'],
  );

  for (const kind of FACTORY_EXTERNAL_EXECUTORS) {
    const exported = renderExternalExecutorTemplate(kind, bp);
    assert.equal(exported.executorKind, kind);
    assert.equal(exported.declarativeOnly, true);
    assert.equal(exported.hostActsAsClusterScheduler, false);
    assert.equal(typeof exported.filename, 'string');
    assert.equal(exported.content.includes(bp.five_questions.idempotency_key), true);
    assert.equal(validateWizardDefinition(exported.wizardPreset).ok, true);
  }
});

test('domain-pack factoryTemplates reject silent auto-activation or user-only bypass and instantiate as draft with lossless extensions.<packId>', () => {
  const validTpl = {
    id: 'rnaseq-qc-pipeline',
    title: 'RNA-seq 质控批量工厂模板',
    executor_kind: 'snakemake',
    five_questions: {
      trigger_source: '新样本表导入',
      read_write_boundary: '只读原始 FASTQ，产出写草案分支',
      downstream_outputs: '质控报告与表达矩阵摘要',
      human_reentry_point: '刹车 3 人工签收',
      idempotency_key: 'cohort_id+fastq_sha256',
    },
    extensions: {
      'omics-pack': { aligner: 'star', threads: 8 },
    },
  };

  assert.equal(validateDomainPackFactoryTemplate(validTpl, 'omics-pack').ok, true);

  // Reject silent auto-activation
  assert.equal(
    validateDomainPackFactoryTemplate({ ...validTpl, autoActivate: true }, 'omics-pack').ok,
    false,
  );
  assert.equal(
    validateDomainPackFactoryTemplate({ ...validTpl, status: 'active' }, 'omics-pack').ok,
    false,
  );
  assert.equal(
    validateDomainPackFactoryTemplate({ ...validTpl, activation_stage: 'readonly_or_draft_branch' }, 'omics-pack').ok,
    false,
  );

  // Reject user-only research skill bypass
  const userOnlyCheck = validateDomainPackFactoryTemplate(
    { ...validTpl, target_skills: ['lit-review'] },
    'omics-pack',
  );
  assert.equal(userOnlyCheck.ok, false);
  assert.equal(userOnlyCheck.code, 'USER_ONLY_SKILL_FORBIDDEN');

  // Reject skipBrakes or retry_limit > 2
  assert.equal(
    validateDomainPackFactoryTemplate({ ...validTpl, skipBrakes: true }, 'omics-pack').ok,
    false,
  );
  assert.equal(
    validateDomainPackFactoryTemplate({ ...validTpl, retry_limit: 5 }, 'omics-pack').ok,
    false,
  );

  // Instantiation ALWAYS forces draft + preserves extensions.<packId>
  const inst = instantiateDomainPackFactoryTemplate(validTpl, 'omics-pack', {
    status: 'active',
    activation_stage: 'gated_write_brake3',
  });
  assert.equal(inst.status, 'draft');
  assert.equal(inst.activation_stage, 'draft');
  assert.equal(inst.source_pack_id, 'omics-pack');
  assert.deepEqual(inst.extensions['omics-pack'], { aligner: 'star', threads: 8 });
});
