import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DELIVERY_BRIEF_CATALOG_ID,
  DeliveryBriefPayloadSchema,
  buildDeliveryBriefFallbackMarkdown,
  validateDeliveryBriefZod,
} from './phytory-delivery-brief-schema.ts';
import {
  deriveBrake2DisplayModel,
  deriveBrake3SignoffOptions,
} from './phytory-review-delivery-flow.ts';

function validBrief(overrides: Record<string, unknown> = {}) {
  return {
    schema_version: 'delivery-brief/1',
    slug: 'demo-brief',
    title: '双轴复核与交付摘要',
    target_kind: 'spec',
    target_id: 'SP-01',
    domain_mode: 'hybrid',
    summary: {
      view_kind: 'component_tree',
      headline: '补齐无头 Show-Me 交付视图与刹车 3 签收',
      content: 'DeliveryBriefCopilotSurface\n├── DeliverySummarySection\n├── DeliveryEvidenceSection\n└── DeliveryMergeDangerSection',
      key_points: ['零外部 CopilotKit Runtime', '畸形载荷 fail-closed 回退原始 Markdown'],
    },
    evidence: {
      grade_s: [
        {
          id: 's1',
          label: '1440x900 Chrome CDP 实测截图',
          detail: '验证三态 Show-Me 与边界确认弹窗',
          workspace_path: '.phytory/artifacts/deliveries/shot.png',
        },
      ],
      grade_a: [
        {
          id: 'a1',
          label: 'make check',
          detail: 'all checks passed',
          command: 'make check',
        },
      ],
      research_comparison: {
        metric_changes: [{ metric: 'AUC', before: '0.81', after: '0.88', delta: '+0.07' }],
        chart_before_after: [{ label: 'ROC 对比', before_ref: 'chart:before', after_ref: 'chart:after' }],
      },
      pointers: [
        {
          kind: 'evidence_record',
          id: 'rec-001',
          label: '冻结主实验记录',
          ref: 'evidence:rec-001',
          read_only: true,
          frozen: true,
        },
        {
          kind: 'analysis_chart',
          id: 'chart-001',
          label: 'analysis-chart/1 主图',
          ref: 'analysis-chart/1:chart-001',
          read_only: true,
          sha256: 'b'.repeat(64),
        },
      ],
    },
    merge_danger: {
      door_type: 'one-way',
      rationale: '涉及对外协议版本号冻结，合入后需保持向后兼容。',
      rollback_plan: '回退合入提交并发布补丁版本。',
      blast_radius: {
        scope: 'hybrid',
        engineering_consumers: ['workbench/dsh/index.mjs'],
        downstream_claims: ['Results §2.3'],
        downstream_charts: ['Figure 4'],
        analysis_scripts: ['pipeline/stat_charts.py'],
        summary: '影响 1 个宿主入口与 1 组论文图表主张。',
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
      integration_branch: 'phytory/spec-demo-brief',
      slice_branch: null,
      head_sha: 'deadbeef',
      base_branch_untouched: true,
    },
    ...overrides,
  };
}

test('DeliveryBriefPayloadSchema strictly validates delivery-brief/1 via Zod and rejects malformed payloads fail-closed', () => {
  assert.equal(DELIVERY_BRIEF_CATALOG_ID, 'urn:phytory:delivery-brief:1');
  const ok = validateDeliveryBriefZod(validBrief());
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.data.merge_danger.door_type, 'one-way');
    assert.equal(ok.data.evidence.pointers.length, 2);
  }

  // Strict mode rejects unknown top-level keys
  const extraKey = validateDeliveryBriefZod({ ...validBrief(), unexpectedField: 123 });
  assert.equal(extraKey.ok, false);

  // Rejects bad door_type
  const badDoor = validateDeliveryBriefZod(validBrief({
    merge_danger: { ...validBrief().merge_danger, door_type: 'three-way' },
  }));
  assert.equal(badDoor.ok, false);

  // Rejects path traversal in evidence workspace_path
  const badPath = validateDeliveryBriefZod(validBrief({
    evidence: {
      ...validBrief().evidence,
      grade_s: [{ id: 's1', label: 'bad', detail: 'bad', workspace_path: '../secret.png' }],
    },
  }));
  assert.equal(badPath.ok, false);

  // Rejects brake2_rounds > 2
  const badRounds = validateDeliveryBriefZod(validBrief({
    brake_status: { brake1: 'pass', brake2: 'pass', brake2_rounds: 3, paper_review_mode: 'off' },
  }));
  assert.equal(badRounds.ok, false);

  // Ensure schema is real Zod
  assert.equal(typeof DeliveryBriefPayloadSchema.safeParse, 'function');
});

test('buildDeliveryBriefFallbackMarkdown preserves raw Markdown or safely serializes malformed payload', () => {
  const withMd = buildDeliveryBriefFallbackMarkdown({ bad: true }, '# 原始交付摘要\n\n完整内容');
  assert.match(withMd, /# 原始交付摘要/);

  const withoutMd = buildDeliveryBriefFallbackMarkdown({ bad: 'payload' }, '');
  assert.match(withoutMd, /```json/);
  assert.match(withoutMd, /"bad": "payload"/);
});

test('deriveBrake2DisplayModel keeps Standards and Spec columns strictly separate and surfaces 2-round fuse', () => {
  const vm = deriveBrake2DisplayModel({
    reviewId: 'b2-1',
    runId: 'run-1',
    targetKind: 'spec',
    targetId: 'SP-01',
    slug: 'demo',
    status: 'fused_human_intervention',
    round: 2,
    maxRounds: 2,
    fused: true,
    pauseReason: 'retry_fuse',
    paperReviewMode: 'off',
    paperReview: null,
    columns: {
      columnOrder: ['standards', 'spec'],
      merged: false,
      standardsAxis: {
        axis: 'standards',
        freshContext: true,
        inheritedImplementationContext: false,
        status: 'fail',
        summary: 'Standards 发现阻塞项',
        findings: [{ id: 'STD-1', severity: 'blocking', location: 'a.ts:1', title: '空指针风险', detail: '需判空' }],
      },
      specAxis: {
        axis: 'spec',
        freshContext: true,
        inheritedImplementationContext: false,
        status: 'pass',
        summary: 'Spec 契约符合',
        findings: [],
      },
    },
    rounds: [],
    deliveryBriefSlug: null,
    deliveryBriefPath: null,
    createdAt: '2026-11-30T00:00:00Z',
    updatedAt: '2026-11-30T00:00:00Z',
  });

  assert.equal(vm.isFused, true);
  assert.equal(vm.roundLabel, '第 2/2 轮');
  assert.equal(vm.standardsColumn?.axis, 'standards');
  assert.equal(vm.specColumn?.axis, 'spec');
  assert.equal(vm.standardsColumn?.findings.length, 1);
  assert.equal(vm.specColumn?.findings.length, 0);
});

test('deriveBrake3SignoffOptions differentiates Git (boundary-confirmed merge vs keep branch) from non-Git sign-off', () => {
  const gitOpts = deriveBrake3SignoffOptions({
    isGitRepo: true,
    baseBranch: 'main',
    integrationBranch: 'phytory/spec-demo',
    signedOff: false,
  });
  assert.equal(gitOpts.canMergeToBase, true);
  assert.equal(gitOpts.mergeRequiresBoundaryConfirm, true);
  assert.equal(gitOpts.canKeepBranchAndCopyPr, true);
  assert.equal(gitOpts.canSignoffNonGit, false);

  const nonGitOpts = deriveBrake3SignoffOptions({
    isGitRepo: false,
    baseBranch: null,
    integrationBranch: null,
    signedOff: false,
  });
  assert.equal(nonGitOpts.canMergeToBase, false);
  assert.equal(nonGitOpts.canKeepBranchAndCopyPr, false);
  assert.equal(nonGitOpts.canSignoffNonGit, true);
});
