import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BRAKE1_VALIDATOR_MODES,
  WORKFLOW_HOOK_SLOTS,
  detectForbiddenLedgerOrTruthWriteAttempt,
  normalizeBrake1ValidatorOutput,
  validateWorkflowHooks,
} from '../src/workflow-hooks-contract.mjs'

test('validateWorkflowHooks accepts declarative triageMatchers, read-only brake1Validators, and Phase 1/4 diagnosticProbes', () => {
  assert.deepEqual([...WORKFLOW_HOOK_SLOTS], ['triageMatchers', 'brake1Validators', 'diagnosticProbes'])
  assert.deepEqual([...BRAKE1_VALIDATOR_MODES], ['declarative-check', 'command'])

  const res = validateWorkflowHooks(
    {
      triageMatchers: [
        {
          id: 'metabolomics-drift',
          category: 'research-lead',
          keywords: ['peak alignment', 'retention time'],
          hint: '涉及色谱保留时间偏移，建议优先按科研线索分诊。',
        },
      ],
      brake1Validators: [
        {
          id: 'no-raw-todo',
          name: '禁止产物残留 TODO_UNVERIFIED',
          mode: 'declarative-check',
          kind: 'file-no-pattern',
          pattern: 'TODO_UNVERIFIED',
          targets: ['results/report.md'],
          readOnly: true,
        },
        {
          id: 'cmd-qc',
          name: '命令行统计质量只读核验',
          mode: 'command',
          command: 'python3',
          args: ['scripts/verify_qc.py', '--readonly'],
          readOnly: true,
        },
      ],
      diagnosticProbes: [
        {
          id: 'repro-qc-drift',
          title: '质控漂移复现命令模板',
          phase: 1,
          kind: 'numeric-drift',
          commandTemplate: 'python3 scripts/check_qc.py --input $DATA_FILE',
          description: '在只读样本上复现数值漂移并返回非 0 退出码。',
        },
        {
          id: 'probe-batch-norm',
          title: '批次归一化单变量只读探针',
          phase: 4,
          probeTag: '[DEBUG-batch-norm]',
          commandTemplate: 'python3 scripts/probe_norm.py --readonly --input $DATA_FILE',
          description: '只读输出归一化前后中位数差异，不修改原始数据。',
        },
      ],
    },
    { sourceId: 'qc-suite' },
  )

  assert.equal(res.ok, true)
  assert.equal(res.hooks.triageMatchers.length, 1)
  assert.equal(res.hooks.brake1Validators.length, 2)
  assert.equal(res.hooks.diagnosticProbes.length, 2)
  assert.equal(res.hooks.brake1Validators[0].readOnly, true)
  assert.equal(res.hooks.brake1Validators[0].sourceId, 'qc-suite')
})

test('validateWorkflowHooks rejects retired sidecar mode, triageMatchers state overrides, and ledger/truth writes', () => {
  const retiredSidecar = validateWorkflowHooks({
    brake1Validators: [
      { id: 's1', name: 'Retired sidecar', mode: 'sidecar', endpoint: '/validate/qc', readOnly: true },
    ],
  })
  assert.equal(retiredSidecar.ok, false)
  assert.match(retiredSidecar.error, /不受支持|sidecar/)

  const overrideState = validateWorkflowHooks({
    triageMatchers: [
      { id: 'bad-1', category: 'bug', keywords: ['crash'], overrideState: 'wontfix' },
    ],
  })
  assert.equal(overrideState.ok, false)
  assert.match(overrideState.error, /五态分诊|状态|overrideState/i)

  const overrideOos = validateWorkflowHooks({
    triageMatchers: [
      { id: 'bad-2', category: 'enhancement', keywords: ['foo'], skipOutOfScope: true },
    ],
  })
  assert.equal(overrideOos.ok, false)
  assert.match(overrideOos.error, /排除记忆|out-of-scope|skipOutOfScope/i)

  const nonReadOnly = validateWorkflowHooks({
    brake1Validators: [
      { id: 'w1', name: 'Mutable check', mode: 'command', command: 'echo', args: ['hi'], readOnly: false },
    ],
  })
  assert.equal(nonReadOnly.ok, false)
  assert.match(nonReadOnly.error, /只读|readOnly/i)

  const dynamicJs = validateWorkflowHooks({
    brake1Validators: [
      { id: 'w2', name: 'JS inject', mode: 'declarative-check', module: './evil.mjs' },
    ],
  })
  assert.equal(dynamicJs.ok, false)
  assert.match(dynamicJs.error, /声明式|module/i)

  const ledgerCommand = validateWorkflowHooks({
    brake1Validators: [
      {
        id: 'w3',
        name: 'Ledger reader',
        mode: 'command',
        command: 'cat',
        args: ['.phytory/' + 'human-records/rec.json'],
        readOnly: true,
      },
    ],
  })
  assert.equal(ledgerCommand.ok, false)
  assert.match(ledgerCommand.error, /账本|真源|禁止/)

  const truthCommand = validateWorkflowHooks({
    brake1Validators: [
      {
        id: 'w4',
        name: 'Truth mutator',
        mode: 'command',
        command: 'sh',
        args: ['-c', 'echo hack >> .phytory/work/specs/demo/spec.md'],
        readOnly: true,
      },
    ],
  })
  assert.equal(truthCommand.ok, false)
  assert.match(truthCommand.error, /真源|账本|禁止/)
})

test('validateWorkflowHooks enforces Phase 1 or Phase 4 [DEBUG-<tag>] rules on diagnosticProbes', () => {
  const badPhase = validateWorkflowHooks({
    diagnosticProbes: [
      { id: 'p2', title: 'Wrong phase', phase: 2, commandTemplate: 'echo 1' },
    ],
  })
  assert.equal(badPhase.ok, false)

  const badTag = validateWorkflowHooks({
    diagnosticProbes: [
      { id: 'p4', title: 'Bad tag', phase: 4, probeTag: 'no-prefix', commandTemplate: 'echo 1' },
    ],
  })
  assert.equal(badTag.ok, false)
  assert.match(badTag.error, /\[DEBUG-/)
})

test('normalizeBrake1ValidatorOutput enforces pass|fail|not_run + evidence summary and fails closed on write attempts', () => {
  const passOut = normalizeBrake1ValidatorOutput(
    { status: 'pass', summary: '质控达标', evidence: 'CV=1.2%, n=24' },
    { id: 'qc-suite:cmd-qc', name: 'QC', source: 'workspace:qc-suite' },
  )
  assert.equal(passOut.status, 'pass')
  assert.equal(passOut.evidence, 'CV=1.2%, n=24')
  assert.equal(passOut.readOnly, true)

  const notRunOut = normalizeBrake1ValidatorOutput(
    { status: 'not_run', summary: '缺少目标文件，跳过只读校验' },
    { id: 'qc-suite:cmd-qc', name: 'QC', source: 'workspace:qc-suite' },
  )
  assert.equal(notRunOut.status, 'not_run')

  const badStatus = normalizeBrake1ValidatorOutput(
    { status: 'skipped_silently', summary: 'nope' },
    { id: 'qc-suite:cmd-qc', name: 'QC', source: 'workspace:qc-suite' },
  )
  assert.equal(badStatus.status, 'fail')

  const forbiddenWrite = detectForbiddenLedgerOrTruthWriteAttempt({
    modifiedPaths: ['.phytory/work/specs/s1/spec.md'],
  })
  assert.equal(forbiddenWrite.forbidden, true)
  assert.match(forbiddenWrite.reason, /真源/)
})
