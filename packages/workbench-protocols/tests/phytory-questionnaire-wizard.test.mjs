import assert from 'node:assert/strict';
import test from 'node:test';
import {
  QUESTIONNAIRE_API_BASE,
  QUESTIONNAIRE_STATUSES,
  buildQuestionnaireMarkdown,
  isValidQuestionnaireTransition,
  parseQuestionnaireResponse,
  validateQuestionnaireDraft,
} from '../src/phytory-questionnaire-contract.mjs';
import {
  WIZARD_API_BASE,
  WIZARD_SCHEMA_VERSION,
  WIZARD_SECRET_TARGETS,
  WIZARD_STEP_KINDS,
  buildExternalExecutorWizardPreset,
  buildRedactedWizardReceipt,
  renderWizardTemplateSh,
  sanitizeWizardResumeState,
  validateWizardDefinition,
} from '../src/phytory-wizard-contract.mjs';

test('questionnaire contract enforces drafted -> sent -> returned -> processed lifecycle and renders Markdown', () => {
  assert.equal(QUESTIONNAIRE_API_BASE, '/thoughtdag/api/phytory/questionnaires');
  assert.deepEqual(QUESTIONNAIRE_STATUSES, ['drafted', 'sent', 'returned', 'processed']);

  assert.equal(isValidQuestionnaireTransition('drafted', 'sent'), true);
  assert.equal(isValidQuestionnaireTransition('sent', 'returned'), true);
  assert.equal(isValidQuestionnaireTransition('returned', 'processed'), true);
  assert.equal(isValidQuestionnaireTransition('drafted', 'processed'), false);
  assert.equal(isValidQuestionnaireTransition('processed', 'drafted'), false);

  const valid = validateQuestionnaireDraft({
    title: '实验批次异常原因征询',
    recipient: '王老师（质谱平台）',
    goal: '确认 2026-09 批次漂移是否来自进样针更换',
    workItemId: 'tri-abc123',
    workItemKind: 'triage',
    questions: [
      { id: 'q1', prompt: '该批次进样针是否在 9 月 12 日前更换过？', required: true },
      { id: 'q2', prompt: '是否有同日 QC 样本可供对照？', required: false },
    ],
  });
  assert.equal(valid.ok, true);

  const md = buildQuestionnaireMarkdown(valid.value);
  assert.match(md, /status: drafted/);
  assert.match(md, /work_item_id: tri-abc123/);
  assert.match(md, /王老师（质谱平台）/);
  assert.match(md, /Q1\./);
  assert.match(md, /Q2\./);
});

test('parseQuestionnaireResponse extracts confirmed facts and unanswered gaps without mutating work items', () => {
  const questions = [
    { id: 'q1', prompt: '该批次进样针是否在 9 月 12 日前更换过？', required: true },
    { id: 'q2', prompt: '是否有同日 QC 样本可供对照？', required: true },
    { id: 'q3', prompt: '内标浓度是否调整过？', required: false },
  ];
  const rawReply = [
    'Q1: 是的，9 月 10 日更换了新批次进样针，编号 NJ-2026-09。',
    'Q2: 待确认',
    'Q3: 未调整，保持 10 uM。',
  ].join('\n');

  const parsed = parseQuestionnaireResponse({
    questions,
    responseText: rawReply,
    workItemId: 'dec-norm01',
    workItemKind: 'decision',
    recipient: '质谱平台负责人',
  });

  assert.equal(parsed.facts.length, 2);
  assert.equal(parsed.facts[0].questionId, 'q1');
  assert.match(parsed.facts[0].summary, /NJ-2026-09/);
  assert.equal(parsed.facts[1].questionId, 'q3');
  assert.equal(parsed.gaps.length, 1);
  assert.equal(parsed.gaps[0].questionId, 'q2');
  assert.ok(parsed.promotionProposals.some((p) => p.action === 'decision_backfill'));
  assert.ok(parsed.promotionProposals.some((p) => p.action === 'wiki_append'));
});

test('wizard contract rejects any plaintext secret fields in agent-authored step definitions', () => {
  assert.equal(WIZARD_SCHEMA_VERSION, 'phytory-wizard/1');
  assert.equal(WIZARD_API_BASE, '/thoughtdag/api/phytory/wizards');
  assert.ok(WIZARD_SECRET_TARGETS.includes('env'));
  assert.ok(WIZARD_SECRET_TARGETS.includes('credential-vault'));
  assert.ok(WIZARD_SECRET_TARGETS.includes('gh-secret'));
  assert.ok(WIZARD_STEP_KINDS.includes('secret'));
  assert.ok(WIZARD_STEP_KINDS.includes('irreversible'));

  const badDef = {
    slug: 'setup-api',
    title: '配置外部 API 密钥',
    steps: [
      {
        id: 'step-secret',
        title: '写入 API Key',
        kind: 'secret',
        secretTarget: {
          target: 'env',
          key: 'EXTERNAL_API_KEY',
          value: 'sk-leaked-from-agent',
        },
      },
    ],
  };
  const rejected = validateWizardDefinition(badDef);
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /明文|secret|value/i);
});

test('wizard contract generates single-source template.sh, redacted receipts, zero-secret resume state, and #51 presets', () => {
  const valid = validateWizardDefinition({
    slug: 'setup-slurm-runner',
    title: '接入 HPC Slurm 执行槽位',
    description: '配置集群凭证与作业提交参数',
    workItemId: 'spc-pipe01',
    reusable: false,
    steps: [
      {
        id: 'open-console',
        title: '在集群门户签发只读令牌',
        kind: 'manual',
        description: '登录机构 HPC 门户并生成项目专用访问令牌。',
        externalUrl: 'https://hpc.example.edu/tokens',
      },
      {
        id: 'set-env-key',
        title: '写入集群访问令牌到 .env',
        kind: 'secret',
        description: '通过宿主掩码输入框写入，不进入模型上下文。',
        secretTarget: {
          target: 'env',
          key: 'SLURM_API_TOKEN',
          envFile: '.env',
        },
      },
      {
        id: 'set-vault-key',
        title: '将备份密钥存入桌面凭证保险库',
        kind: 'secret',
        secretTarget: {
          target: 'credential-vault',
          key: 'PHYTORY_BACKUP_TOKEN',
        },
      },
      {
        id: 'set-gh-secret',
        title: '同步触发密钥到 GitHub Secret',
        kind: 'secret',
        secretTarget: {
          target: 'gh-secret',
          key: 'FACTORY_TRIGGER_TOKEN',
        },
      },
      {
        id: 'set-partition',
        title: '设置默认队列名',
        kind: 'param',
        paramField: {
          key: 'SLURM_PARTITION',
          label: '计算队列',
          defaultValue: 'cpu-normal',
          required: true,
        },
      },
      {
        id: 'submit-cutover',
        title: '切换到正式作业队列',
        kind: 'irreversible',
        irreversible: true,
        boundaryConfirmNote: '切换后新批次会提交到正式计费队列，请确认配额无误。',
      },
    ],
  });

  assert.equal(valid.ok, true);

  const script = renderWizardTemplateSh(valid.value);
  assert.match(script, /^#!\/usr\/bin\/env bash/m);
  assert.match(script, /set -euo pipefail/);
  assert.match(script, /git check-ignore/);
  assert.match(script, /read -r -s/);
  assert.match(script, /SLURM_API_TOKEN/);
  assert.match(script, /gh secret set/);
  assert.match(script, /SLURM_PARTITION/);

  const receipt = buildRedactedWizardReceipt({
    stepId: 'set-env-key',
    key: 'SLURM_API_TOKEN',
    target: 'env',
    configured: true,
    value: 'SHOULD_NEVER_APPEAR_IN_RECEIPT',
  });
  assert.equal(receipt.configured, true);
  assert.equal(receipt.key, 'SLURM_API_TOKEN');
  assert.equal('value' in receipt, false);
  assert.ok(!JSON.stringify(receipt).includes('SHOULD_NEVER_APPEAR_IN_RECEIPT'));

  const sanitized = sanitizeWizardResumeState({
    slug: 'setup-slurm-runner',
    completedStepIds: ['open-console'],
    nonSensitiveParams: { SLURM_PARTITION: 'cpu-normal', secretValue: 'BAD', api_token: 'BAD2' },
    secretKeyNames: ['SLURM_API_TOKEN'],
    secrets: { SLURM_API_TOKEN: 'LEAK' },
  });
  assert.deepEqual(sanitized.completedStepIds, ['open-console']);
  assert.deepEqual(sanitized.secretKeyNames, ['SLURM_API_TOKEN']);
  assert.equal(sanitized.nonSensitiveParams.SLURM_PARTITION, 'cpu-normal');
  assert.equal('secretValue' in sanitized.nonSensitiveParams, false);
  assert.equal('api_token' in sanitized.nonSensitiveParams, false);
  assert.equal('secrets' in sanitized, false);

  for (const executor of ['docker', 'snakemake', 'nextflow', 'slurm', 'github-actions']) {
    const preset = buildExternalExecutorWizardPreset(executor, {
      factorySlug: 'rna-seq-batch',
      idempotencyKey: 'sample_id+commit_sha',
    });
    const checked = validateWizardDefinition(preset);
    assert.equal(checked.ok, true, `preset ${executor} must pass wizard validation`);
  }
});
