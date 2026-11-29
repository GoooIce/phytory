import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DIAGNOSTIC_PHASES,
  DIAGNOSTIC_REPRO_KINDS,
  canAdvanceDiagnosticPhase,
  canCompleteDiagnosticLoop,
  createInitialDiagnosticState,
  hasRecordedRedRepro,
  normalizeDiagnosticState,
  recordMissingSeamFinding,
  recordRedRepro,
  recordRegressionVerification,
  recordSingleVariableProbe,
  redactDiagnosticState,
  reorderHypotheses,
  setHypotheses,
  toggleCleanupItem,
  toggleHypothesisExcluded,
  validateDebugProbeTag,
} from '../src/phytory-diagnostics-contract.mjs'

test('blocks advancing to Phase 2 or Phase 3 until at least 1 real failing red repro is recorded', () => {
  const initial = createInitialDiagnosticState()
  assert.equal(DIAGNOSTIC_PHASES.length, 6)
  assert.equal(initial.phase, 1)
  assert.equal(hasRecordedRedRepro(initial), false)

  const blockP2 = canAdvanceDiagnosticPhase(initial, 2)
  assert.equal(blockP2.ok, false)
  assert.equal(blockP2.code, 'DIAGNOSTIC_PHASE1_RED_GATE')

  const blockP3 = canAdvanceDiagnosticPhase(initial, 3)
  assert.equal(blockP3.ok, false)
  assert.equal(blockP3.code, 'DIAGNOSTIC_PHASE1_RED_GATE')

  // Reject passing (exitCode 0) or empty output commands as red repros
  const invalidZero = recordRedRepro(initial, {
    kind: 'unit-test',
    command: 'pytest -k test_nan',
    exitCode: 0,
    output: '1 passed',
  })
  assert.equal(invalidZero.ok, false)

  // Valid failing red repro unlocks Phase 2 and Phase 3
  assert.ok(DIAGNOSTIC_REPRO_KINDS.includes('numeric-drift'))
  const recorded = recordRedRepro(initial, {
    kind: 'numeric-drift',
    command: 'python scripts/diff_log2fc.py --input data.tsv',
    exitCode: 1,
    output: 'AssertionError: max abs drift NaN > 1e-6 on sample S04',
  })
  assert.equal(recorded.ok, true)
  assert.equal(hasRecordedRedRepro(recorded.state), true)
  assert.equal(canAdvanceDiagnosticPhase(recorded.state, 2).ok, true)
  assert.equal(canAdvanceDiagnosticPhase(recorded.state, 3).ok, true)
})

test('supports Phase 3 3-5 falsifiable hypotheses reordering and exclusion', () => {
  let state = createInitialDiagnosticState()
  const added = setHypotheses(state, [
    { statement: 'H1: 零计数伪计数在低深度样本触发 log(0)', falsificationTest: '打印最小计数与 log 输入' },
    { statement: 'H2: 样本权重向量含未过滤 NA', falsificationTest: '检查权重数组 isna().sum()' },
    { statement: 'H3: BLAS 多线程归约顺序差异', falsificationTest: '设 OPENBLAS_NUM_THREADS=1 重跑' },
  ])
  assert.equal(added.ok, true)
  state = added.state
  assert.equal(state.hypotheses.length, 3)
  assert.deepEqual(state.hypotheses.map(h => h.rank), [1, 2, 3])

  const reordered = reorderHypotheses(state, 2, 0)
  assert.equal(reordered.ok, true)
  assert.match(reordered.state.hypotheses[0].statement, /^H3:/)
  assert.deepEqual(reordered.state.hypotheses.map(h => h.rank), [1, 2, 3])

  const excludedId = reordered.state.hypotheses[1].id
  const excluded = toggleHypothesisExcluded(reordered.state, excludedId, true)
  assert.equal(excluded.ok, true)
  const item = excluded.state.hypotheses.find(h => h.id === excludedId)
  assert.equal(item.excluded, true)
  assert.equal(item.status, 'excluded')
})

test('enforces [DEBUG-<tag>] single-variable probe discipline in Phase 4', () => {
  assert.equal(validateDebugProbeTag('[DEBUG-log2fc-zero]').ok, true)
  assert.equal(validateDebugProbeTag('debug-without-brackets').ok, false)
  assert.equal(validateDebugProbeTag('[LOG-only]').ok, false)

  const state = createInitialDiagnosticState()
  const bad = recordSingleVariableProbe(state, {
    tag: 'plain-log',
    variable: 'pseudo_count',
    observation: 'no tag',
    verdict: 'inconclusive',
  })
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'DIAGNOSTIC_INVALID_PROBE_TAG')

  const good = recordSingleVariableProbe(state, {
    tag: '[DEBUG-log2fc-zero]',
    variable: 'pseudo_count=1e-6 固定单变量对照',
    observation: '固定伪计数后 NaN 消失，证伪 NA 权重假说并支持 H1',
    verdict: 'supported',
  })
  assert.equal(good.ok, true)
  assert.equal(good.state.probes.length, 1)
  assert.equal(good.state.probes[0].tag, '[DEBUG-log2fc-zero]')
})

test('enforces Phase 5 red-to-green OR missing-seam finding and Phase 6 mandatory cleanup gate', () => {
  let state = recordRedRepro(createInitialDiagnosticState(), {
    kind: 'unit-test',
    command: 'node --test test/norm.test.mjs',
    exitCode: 1,
    output: 'Expected finite number, got NaN',
  }).state

  // Cannot advance to Phase 6 before regression pass or missing-seam finding
  const blockedP6 = canAdvanceDiagnosticPhase(state, 6)
  assert.equal(blockedP6.ok, false)
  assert.equal(blockedP6.code, 'DIAGNOSTIC_PHASE5_VERIFICATION_REQUIRED')

  // Recording a missing verification seam finding satisfies Phase 5 without fake shallow tests
  const seamRecorded = recordMissingSeamFinding(state, {
    summary: '归一化管线把文件 IO 与统计计算紧耦合在单一函数中，缺少可注入验证接缝。',
    targetPath: 'pipeline/norm.py',
  })
  assert.equal(seamRecorded.ok, true)
  state = seamRecorded.state
  assert.equal(canAdvanceDiagnosticPhase(state, 6).ok, true)

  // Also test regression verification path
  const reg = recordRegressionVerification(state, {
    command: 'node --test test/norm.test.mjs',
    exitCode: 0,
    output: 'pass 1 fail 0',
    summary: '修复零计数裁剪逻辑后红变绿通过',
  })
  assert.equal(reg.ok, true)

  // Phase 6 completion blocked until all required cleanup items are checked
  const incomplete = canCompleteDiagnosticLoop(state)
  assert.equal(incomplete.ok, false)
  assert.equal(incomplete.code, 'DIAGNOSTIC_CLEANUP_INCOMPLETE')
  assert.ok(incomplete.missingItems.length >= 4)

  for (const item of state.cleanupChecklist) {
    state = toggleCleanupItem(state, item.id, true).state
  }
  const complete = canCompleteDiagnosticLoop(state)
  assert.equal(complete.ok, true)
})

test('redactDiagnosticState masks secrets, auth headers, private IPs, and local paths across all phases', () => {
  const raw = normalizeDiagnosticState({
    phase: 1,
    redRepros: [{
      id: 'repro-1',
      kind: 'cli-http',
      command: 'curl -H "Authorization: Bearer sk-live-1234567890abcdef1234" http://192.168.1.20:8080/run',
      exitCode: 1,
      status: 'failed',
      output: 'Error reading /Users/alice/private-lab/secrets.env with key sk-proj-99999999999999999999',
      recordedAt: '2026-11-30T00:00:00Z',
    }],
  })
  const { state: redacted, redactedCount } = redactDiagnosticState(raw)
  const dump = JSON.stringify(redacted)
  assert.doesNotMatch(dump, /sk-live-1234567890/)
  assert.doesNotMatch(dump, /192\.168\.1\.20/)
  assert.doesNotMatch(dump, /\/Users\/alice/)
  assert.doesNotMatch(dump, /sk-proj-9999999999/)
  assert.ok(redactedCount >= 4)
  assert.ok(redacted.redactionCount >= 4)
})
