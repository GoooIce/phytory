import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BRAKE2_MAX_REPAIR_ROUNDS,
  DELIVERY_BRIEF_SCHEMA_VERSION,
  DELIVERY_BRIEF_TOOL_NAME,
  DELIVERY_DOOR_TYPES,
  DELIVERY_SUMMARY_VIEW_KINDS,
  REVIEW_DELIVERY_API_BASE,
  evaluateBrake2Decision,
  parseDeliveryBriefMarkdown,
  renderDeliveryBriefMarkdown,
  renderExternalPrBodyMarkdown,
  shouldAutoTriggerBrake2,
  validateBrake2PaperReviewOption,
  validateDeliveryBriefPayload,
  validateDualAxisCodeReviewColumns,
} from '../src/phytory-review-delivery-contract.mjs';

function makeValidDeliveryBrief(overrides = {}) {
  return {
    schema_version: DELIVERY_BRIEF_SCHEMA_VERSION,
    slug: 'demo-spec',
    title: '双轨执行与三道刹车交付',
    target_kind: 'spec',
    target_id: 'SP-01',
    domain_mode: 'hybrid',
    summary: {
      view_kind: 'file_tree',
      headline: '补齐刹车 2 双轴复核与刹车 3 交付签收',
      content: 'workbench/\n├── dsh/phytory-review-delivery.mjs\n└── src/canvas/DeliveryBriefCopilotSurface.tsx',
      key_points: [
        '并行派发冷眼 Standards 轴与 Spec 轴子代理',
        '通过无头 CopilotSurface 渲染三态 Show-Me 视图',
      ],
    },
    evidence: {
      grade_s: [
        {
          id: 'ev-s1',
          label: '桌面端 1440x900 签收前截图',
          detail: '展示双轴分栏与 Show-Me 卡片',
          workspace_path: '.phytory/artifacts/deliveries/demo-before-after.png',
        },
      ],
      grade_a: [
        {
          id: 'ev-a1',
          label: '宿主与协议 node --test',
          detail: '42 passed, 0 failed',
          command: 'make check-dsh',
        },
      ],
      research_comparison: {
        metric_changes: [
          { metric: 'F1 Score', before: '0.842', after: '0.891', delta: '+0.049' },
        ],
        chart_before_after: [
          {
            label: '主模型消融对比图',
            before_ref: 'analysis-chart:baseline-v1',
            after_ref: 'analysis-chart:candidate-v2',
          },
        ],
      },
      pointers: [
        {
          kind: 'evidence_record',
          id: 'rec-frozen-001',
          label: '冻结证据记录 · 主实验对照',
          ref: 'evidence:rec-frozen-001',
          read_only: true,
          frozen: true,
        },
        {
          kind: 'analysis_chart',
          id: 'chart-ablation-01',
          label: 'analysis-chart/1 · 消融指标曲线',
          ref: 'analysis-chart/1:chart-ablation-01',
          read_only: true,
          sha256: 'a'.repeat(64),
        },
      ],
    },
    merge_danger: {
      door_type: 'two-way',
      rationale: '全部改动隔离在集成分支与独立交付目录，可随时回退。',
      rollback_plan: '保留原基础分支不变，异常时删除集成分支或回退交付文件。',
      blast_radius: {
        scope: 'hybrid',
        engineering_consumers: ['workbench/dsh/index.mjs', 'workbench/src/canvas/CanvasRightDrawer.tsx'],
        downstream_claims: ['Results §3.2 性能对比主张'],
        downstream_charts: ['Figure 2 消融实验图'],
        analysis_scripts: ['pipeline/stat_charts.py'],
        summary: '影响 2 个前端挂载点与 1 处论文图表引用，均具备回退路径。',
      },
    },
    brake_status: {
      brake1: 'pass',
      brake2: 'pass',
      brake2_rounds: 1,
      paper_review_mode: 'overlay',
    },
    git_delivery: {
      is_git_repo: true,
      base_branch: 'main',
      integration_branch: 'phytory/spec-demo-spec',
      slice_branch: null,
      head_sha: 'abc1234',
      base_branch_untouched: true,
    },
    ...overrides,
  };
}

test('constants match Spec #33 / Ticket #42 contract', () => {
  assert.equal(REVIEW_DELIVERY_API_BASE, '/thoughtdag/api/phytory/review-delivery');
  assert.equal(DELIVERY_BRIEF_SCHEMA_VERSION, 'delivery-brief/1');
  assert.equal(DELIVERY_BRIEF_TOOL_NAME, 'emit_delivery_brief');
  assert.equal(BRAKE2_MAX_REPAIR_ROUNDS, 2);
  assert.deepEqual(DELIVERY_DOOR_TYPES, ['one-way', 'two-way']);
  assert.deepEqual(DELIVERY_SUMMARY_VIEW_KINDS, [
    'file_tree',
    'call_tree',
    'component_tree',
    'mermaid',
    'diff',
    'pseudocode',
  ]);
});

test('validateDualAxisCodeReviewColumns enforces strictly separate Standards & Spec columns and forbids merge or reorder', () => {
  const valid = validateDualAxisCodeReviewColumns({
    columnOrder: ['standards', 'spec'],
    merged: false,
    standardsAxis: {
      axis: 'standards',
      freshContext: true,
      inheritedImplementationContext: false,
      status: 'pass',
      summary: '编码规范与架构边界检查通过。',
      findings: [],
    },
    specAxis: {
      axis: 'spec',
      freshContext: true,
      inheritedImplementationContext: false,
      status: 'fail',
      summary: '发现 1 项切片验收偏差。',
      findings: [
        {
          id: 'SP-F1',
          severity: 'blocking',
          location: 'workbench/dsh/phytory-review-delivery.mjs:42',
          title: '缺少两轮熔断状态同步',
          detail: '第 2 轮复核仍失败时未把 workItem pauseReason 写成 retry_fuse。',
        },
      ],
    },
  });
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.value.columnOrder, ['standards', 'spec']);
  assert.equal(valid.value.merged, false);

  // Reject merged columns
  const merged = validateDualAxisCodeReviewColumns({
    columnOrder: ['standards', 'spec'],
    merged: true,
    standardsAxis: valid.value.standardsAxis,
    specAxis: valid.value.specAxis,
  });
  assert.equal(merged.ok, false);
  assert.match(merged.error, /禁止合并/);

  // Reject reordered columns
  const reordered = validateDualAxisCodeReviewColumns({
    columnOrder: ['spec', 'standards'],
    merged: false,
    standardsAxis: valid.value.standardsAxis,
    specAxis: valid.value.specAxis,
  });
  assert.equal(reordered.ok, false);
  assert.match(reordered.error, /顺序/);

  // Reject non-fresh review inheriting implementation context
  const polluted = validateDualAxisCodeReviewColumns({
    columnOrder: ['standards', 'spec'],
    merged: false,
    standardsAxis: { ...valid.value.standardsAxis, inheritedImplementationContext: true },
    specAxis: valid.value.specAxis,
  });
  assert.equal(polluted.ok, false);
  assert.match(polluted.error, /冷眼|上下文/);
});

test('evaluateBrake2Decision enforces 2-round single-Fresh repair fuse and pauses for human intervention on round 2 failure', () => {
  const cleanAxis = {
    axis: 'standards',
    freshContext: true,
    inheritedImplementationContext: false,
    status: 'pass',
    summary: '通过',
    findings: [],
  };
  const blockingSpecAxis = {
    axis: 'spec',
    freshContext: true,
    inheritedImplementationContext: false,
    status: 'fail',
    summary: '存在阻塞缺陷',
    findings: [
      { id: 'S-1', severity: 'blocking', location: 'a.mjs:10', title: '缺契约字段', detail: '未返回 door_type' },
    ],
  };

  const r1 = evaluateBrake2Decision({ round: 1, standardsAxis: cleanAxis, specAxis: blockingSpecAxis });
  assert.equal(r1.passed, false);
  assert.equal(r1.status, 'repair_available');
  assert.equal(r1.nextRound, 2);
  assert.equal(r1.repairAgentMode, 'single-fresh-repair');
  assert.equal(r1.fused, false);

  const r2 = evaluateBrake2Decision({ round: 2, standardsAxis: cleanAxis, specAxis: blockingSpecAxis });
  assert.equal(r2.passed, false);
  assert.equal(r2.status, 'fused_human_intervention');
  assert.equal(r2.nextRound, null);
  assert.equal(r2.fused, true);
  assert.equal(r2.pauseReason, 'retry_fuse');
  assert.match(r2.summary, /待人工介入/);

  const pass = evaluateBrake2Decision({
    round: 2,
    standardsAxis: cleanAxis,
    specAxis: { ...blockingSpecAxis, status: 'pass', findings: [] },
  });
  assert.equal(pass.passed, true);
  assert.equal(pass.status, 'pass');
  assert.equal(pass.readyForBrake3, true);
  assert.equal(pass.fused, false);
});

test('validateBrake2PaperReviewOption enforces user-only explicit opt-in redline for read-only /paper-review', () => {
  assert.equal(validateBrake2PaperReviewOption({ mode: 'off', userExplicitlyEnabled: false }).allowed, true);
  const blocked = validateBrake2PaperReviewOption({ mode: 'overlay', userExplicitlyEnabled: false });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, 'USER_ONLY_PAPER_REVIEW_REQUIRED');
  const allowed = validateBrake2PaperReviewOption({ mode: 'overlay', userExplicitlyEnabled: true });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.readOnly, true);
});

test('validateDeliveryBriefPayload validates delivery-brief/1 and rejects malformed payloads fail-closed', () => {
  const valid = validateDeliveryBriefPayload(makeValidDeliveryBrief());
  assert.equal(valid.ok, true);
  assert.equal(valid.value.merge_danger.door_type, 'two-way');
  assert.equal(valid.value.evidence.pointers.length, 2);

  // Wrong schema version
  assert.equal(
    validateDeliveryBriefPayload(makeValidDeliveryBrief({ schema_version: 'delivery-brief/99' })).ok,
    false,
  );
  // Invalid summary view_kind
  assert.equal(
    validateDeliveryBriefPayload(makeValidDeliveryBrief({
      summary: { view_kind: 'raw_html', headline: 'x', content: 'y', key_points: [] },
    })).ok,
    false,
  );
  // Mutable pointer (read_only !== true)
  const badPtr = makeValidDeliveryBrief();
  badPtr.evidence.pointers[0].read_only = false;
  assert.equal(validateDeliveryBriefPayload(badPtr).ok, false);

  // Unknown top-level & nested keys rejected strictly (host/browser parity)
  assert.equal(validateDeliveryBriefPayload({ ...makeValidDeliveryBrief(), unexpectedField: 123 }).ok, false);
  const extraInSummary = makeValidDeliveryBrief();
  extraInSummary.summary.extra = 'no';
  assert.equal(validateDeliveryBriefPayload(extraInSummary).ok, false);

  // Path safety: backslashes, traversal, control characters rejected
  for (const badPath of ['../secret.png', '/abs/shot.png', 'a\\b.png', 'dir/\nshot.png']) {
    const badEvidence = makeValidDeliveryBrief();
    badEvidence.evidence.grade_s[0].workspace_path = badPath;
    assert.equal(validateDeliveryBriefPayload(badEvidence).ok, false, `Expected unsafe path rejected: ${badPath}`);
  }

  // Prototype pollution rejected
  const protoRaw = JSON.parse(`{"__proto__":{"polluted":true},"schema_version":"delivery-brief/1"}`);
  assert.equal(validateDeliveryBriefPayload(protoRaw).ok, false);

  // Optional fields normalize cleanly to canonical shape
  const omittedOptionals = makeValidDeliveryBrief({
    summary: { view_kind: 'diff', headline: 'Headline', content: '+ ok' },
    evidence: { grade_s: [], grade_a: [], research_comparison: null },
    merge_danger: {
      door_type: 'two-way',
      rationale: 'safe',
      rollback_plan: 'revert',
      blast_radius: { scope: 'engineering', summary: 'narrow' },
    },
    brake_status: { brake1: 'pass', brake2: 'pass', brake2_rounds: 0 },
    git_delivery: { is_git_repo: false },
  });
  const normalized = validateDeliveryBriefPayload(omittedOptionals);
  assert.equal(normalized.ok, true, normalized.ok ? '' : normalized.errors.join('; '));
  assert.deepEqual(normalized.value.summary.key_points, []);
  assert.deepEqual(normalized.value.evidence.pointers, []);
  assert.equal(normalized.value.evidence.research_comparison, undefined);
  assert.equal(normalized.value.brake_status.paper_review_mode, 'off');
  assert.equal(normalized.value.git_delivery.base_branch, null);
  assert.equal(normalized.value.git_delivery.base_branch_untouched, true);
});

test('renderDeliveryBriefMarkdown & parseDeliveryBriefMarkdown round-trip cleanly and renderExternalPrBodyMarkdown excludes internal frontmatter', () => {
  const brief = validateDeliveryBriefPayload(makeValidDeliveryBrief()).value;
  const md = renderDeliveryBriefMarkdown(brief, { signedOff: false });
  assert.match(md, /^---\n/);
  assert.match(md, /door_type: two-way/);
  assert.match(md, /## Summary/);
  assert.match(md, /## Evidence/);
  assert.match(md, /## Merge Danger/);
  assert.match(md, /rec-frozen-001/);

  const parsed = parseDeliveryBriefMarkdown(md);
  assert.equal(parsed.parseError, null);
  assert.equal(parsed.payload.slug, 'demo-spec');
  assert.equal(parsed.payload.merge_danger.door_type, 'two-way');
  assert.ok(parsed.rawMarkdown.includes('## Summary'));

  const prBody = renderExternalPrBodyMarkdown(brief);
  assert.doesNotMatch(prBody, /^---\n/);
  assert.match(prBody, /## Summary/);
  assert.match(prBody, /## Evidence/);
  assert.match(prBody, /## Merge Danger/);
  assert.match(prBody, /two-way/);
});

test('shouldAutoTriggerBrake2 handles single-ticket /implement, whole-spec /implement-spec, and require_human_gate early Brake 3 pause', () => {
  // Single-ticket passes Brake 1 -> immediate Brake 2
  const single = shouldAutoTriggerBrake2({
    entrypoint: 'implement',
    slice: { id: 'SL-1', status: 'merged', requireHumanGate: false },
  });
  assert.equal(single.triggerBrake2, true);
  assert.equal(single.earlyBrake3HumanGate, false);

  // High-risk slice with require_human_gate: true -> early Brake 3 pause!
  const gated = shouldAutoTriggerBrake2({
    entrypoint: 'implement-spec',
    slice: { id: 'SL-RISK', status: 'merged', requireHumanGate: true },
    allSlicesIntegrated: false,
  });
  assert.equal(gated.earlyBrake3HumanGate, true);
  assert.equal(gated.brakeStage, 'brake3');

  // Whole-spec waits until all slices integrated
  const partialSpec = shouldAutoTriggerBrake2({
    entrypoint: 'implement-spec',
    allSlicesIntegrated: false,
  });
  assert.equal(partialSpec.triggerBrake2, false);

  const readySpec = shouldAutoTriggerBrake2({
    entrypoint: 'implement-spec',
    allSlicesIntegrated: true,
  });
  assert.equal(readySpec.triggerBrake2, true);
});
