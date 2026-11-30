import assert from 'node:assert/strict';
import test from 'node:test';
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
