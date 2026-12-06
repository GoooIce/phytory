import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  Brake2ReviewRecord,
  PersistedDeliveryBriefRecord,
} from '../../../packages/workbench-protocols/src/phytory-review-delivery-contract.mjs';
import type { PhytoryWorkspaceSnapshot } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { HostApiError, createMemoryHostJsonTransport } from './host-json-transport.ts';
import {
  createPhytoryReviewDeliveryStore,
  deriveBrake2DisplayModel,
  deriveBrake3SignoffOptions,
  selectBriefBySlug,
  selectBriefError,
  selectBriefForTarget,
  selectReviewForTarget,
  selectTargetError,
} from './phytory-review-delivery.ts';

function makeSnapshot(workspaceId = 'ws-1'): PhytoryWorkspaceSnapshot {
  return {
    initialized: true,
    workspaceId,
    workItems: [],
    edges: [],
    regions: [],
    artifacts: [],
    frontierIds: [],
  } as unknown as PhytoryWorkspaceSnapshot;
}

function makeReview(overrides: Partial<Brake2ReviewRecord> = {}): Brake2ReviewRecord {
  return {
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
    ...overrides,
  };
}

function makeBrief(overrides: Partial<PersistedDeliveryBriefRecord> = {}): PersistedDeliveryBriefRecord {
  return {
    slug: 'demo-brief',
    relativePath: '.phytory/artifacts/deliveries/demo-brief.md',
    frontmatter: { target_id: 'SP-01' },
    rawMarkdown: '# Delivery Brief',
    payload: {
      schema_version: 'delivery-brief/1',
      slug: 'demo-brief',
      title: '双轴复核与交付摘要',
      target_kind: 'spec',
      target_id: 'SP-01',
      domain_mode: 'engineering',
      summary: {
        view_kind: 'diff',
        headline: '收口垂直模块',
        content: 'diff',
        key_points: [],
      },
      evidence: { grade_s: [], grade_a: [], pointers: [] },
      merge_danger: {
        door_type: 'two-way',
        rationale: '可回退',
        rollback_plan: 'git revert',
        blast_radius: {
          scope: 'engineering',
          engineering_consumers: [],
          downstream_claims: [],
          downstream_charts: [],
          analysis_scripts: [],
          summary: '低风险',
        },
      },
      brake_status: {
        brake1: 'pass',
        brake2: 'pass',
        brake2_rounds: 1,
        paper_review_mode: 'off',
      },
      git_delivery: {
        is_git_repo: true,
        base_branch: 'main',
        integration_branch: 'phytory/spec-demo',
        slice_branch: null,
        head_sha: 'deadbeef',
        base_branch_untouched: true,
      },
    },
    rawPayload: null,
    parseError: null,
    signedOff: false,
    signoffAction: null,
    signedOffAt: null,
    ...overrides,
  };
}

test('createPhytoryReviewDeliveryStore surfaces refresh/brief GET errors explicitly and clears them on recovery', async () => {
  let failStatus = true;
  let failBrief = true;
  const review = makeReview({ status: 'pass', fused: false, pauseReason: null });
  const brief = makeBrief();

  const transport = createMemoryHostJsonTransport({
    'GET /thoughtdag/api/phytory/review-delivery/status': () => {
      if (failStatus) {
        return {
          status: 500,
          body: { error: '无法读取复核状态', code: 'REVIEW_STATUS_FAILED' },
        };
      }
      return {
        body: {
          reviews: [review],
          latestReview: review,
          briefs: [brief],
          latestBrief: brief,
          git: { isGitRepo: true, currentBranch: 'main' },
        },
      };
    },
    'GET /thoughtdag/api/phytory/review-delivery/briefs/demo-brief': () => {
      if (failBrief) {
        return {
          status: 404,
          body: { error: '交付摘要不存在', code: 'BRIEF_NOT_FOUND' },
        };
      }
      return { body: { brief } };
    },
  });

  const store = createPhytoryReviewDeliveryStore(transport);

  // refreshTarget failure surfaces target error instead of swallowing
  const failedStatus = await store.getState().refreshTarget('ws-1', 'SP-01', 'run-1');
  assert.equal(failedStatus, null);
  assert.equal(store.getState().loadingTargets['SP-01'], false);
  assert.equal(selectTargetError(store.getState(), 'SP-01'), '无法读取复核状态');
  assert.equal(store.getState().lastError, '无法读取复核状态');

  // loadBriefBySlug failure surfaces brief error instead of silently returning null
  const failedBrief = await store.getState().loadBriefBySlug('ws-1', 'demo-brief');
  assert.equal(failedBrief, null);
  assert.equal(selectBriefError(store.getState(), 'demo-brief'), '交付摘要不存在');

  // Recovery clears both errors and keeps selectors referentially stable
  failStatus = false;
  failBrief = false;
  const okStatus = await store.getState().refreshTarget('ws-1', 'SP-01', 'run-1');
  assert.ok(okStatus);
  assert.equal(selectTargetError(store.getState(), 'SP-01'), null);

  const loadedBrief = await store.getState().loadBriefBySlug('ws-1', 'demo-brief');
  assert.equal(loadedBrief?.slug, 'demo-brief');
  assert.equal(selectBriefError(store.getState(), 'demo-brief'), null);

  const state = store.getState();
  assert.equal(selectReviewForTarget(state, 'SP-01'), selectReviewForTarget(state, 'SP-01'));
  assert.equal(selectBriefForTarget(state, 'SP-01'), selectBriefForTarget(state, 'SP-01'));
  assert.equal(selectBriefBySlug(state, 'demo-brief'), selectBriefBySlug(state, 'demo-brief'));
});

test('createPhytoryReviewDeliveryStore mutations automatically upsert reviews & briefs and rethrow HostApiError on failure', async () => {
  const fusedReview = makeReview();
  const passedReview = makeReview({
    status: 'pass',
    round: 2,
    fused: false,
    pauseReason: null,
    deliveryBriefSlug: 'demo-brief',
  });
  const unsignedBrief = makeBrief({ signedOff: false });
  const signedBrief = makeBrief({
    signedOff: true,
    signoffAction: 'keep_branch_copy_pr',
    signedOffAt: '2026-12-01T00:00:00Z',
  });

  const transport = createMemoryHostJsonTransport({
    'POST /thoughtdag/api/phytory/review-delivery/brake2/run': {
      body: { review: fusedReview, brief: null, snapshot: makeSnapshot('ws-1') },
    },
    'POST /thoughtdag/api/phytory/review-delivery/brake2/resume': {
      body: { review: passedReview, brief: unsignedBrief, snapshot: makeSnapshot('ws-1') },
    },
    'POST /thoughtdag/api/phytory/review-delivery/brake3/signoff': (req) => {
      const payload = req.body as { action?: string; boundaryConfirmed?: boolean };
      if (payload.action === 'merge_to_base' && !payload.boundaryConfirmed) {
        return {
          status: 409,
          body: { error: '合并至基础分支需先完成边界确认', code: 'BOUNDARY_CONFIRMATION_REQUIRED' },
        };
      }
      return {
        body: {
          signedOff: true,
          action: 'keep_branch_copy_pr',
          signedOffAt: '2026-12-01T00:00:00Z',
          cleanedUp: true,
          baseBranch: 'main',
          sourceBranch: 'phytory/spec-demo',
          baseBranchMutated: false,
          mergedCommit: null,
          closedWorkItemIds: ['SP-01'],
          prMarkdown: '## Summary',
          brief: signedBrief,
          snapshot: makeSnapshot('ws-1'),
        },
      };
    },
  });

  const store = createPhytoryReviewDeliveryStore(transport);

  // runBrake2Review automatically upserts review
  await store.getState().runBrake2Review('ws-1', {
    runId: 'run-1',
    targetKind: 'spec',
    targetId: 'SP-01',
    autoEmitBrief: true,
  });
  assert.equal(selectReviewForTarget(store.getState(), 'SP-01')?.fused, true);
  assert.equal(selectBriefForTarget(store.getState(), 'SP-01'), null);

  // resumeBrake2Review automatically upserts updated review AND emitted brief
  await store.getState().resumeBrake2Review('ws-1', {
    reviewId: 'b2-1',
    runId: 'run-1',
    targetKind: 'spec',
    targetId: 'SP-01',
  });
  assert.equal(selectReviewForTarget(store.getState(), 'SP-01')?.status, 'pass');
  assert.equal(selectBriefForTarget(store.getState(), 'SP-01')?.slug, 'demo-brief');
  assert.equal(selectBriefForTarget(store.getState(), 'SP-01')?.signedOff, false);

  // Unconfirmed merge_to_base surfaces target error and throws HostApiError
  await assert.rejects(
    () => store.getState().completeBrake3Signoff('ws-1', {
      slug: 'demo-brief',
      runId: 'run-1',
      targetKind: 'spec',
      targetId: 'SP-01',
      action: 'merge_to_base',
      boundaryConfirmed: false,
    }),
    (error: unknown) => {
      assert.ok(error instanceof HostApiError);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'BOUNDARY_CONFIRMATION_REQUIRED');
      return true;
    },
  );
  assert.equal(selectTargetError(store.getState(), 'SP-01'), '合并至基础分支需先完成边界确认');

  // Successful signoff clears error and automatically updates brief.signedOff
  await store.getState().completeBrake3Signoff('ws-1', {
    slug: 'demo-brief',
    runId: 'run-1',
    targetKind: 'spec',
    targetId: 'SP-01',
    action: 'keep_branch_copy_pr',
    boundaryConfirmed: false,
  });
  assert.equal(selectTargetError(store.getState(), 'SP-01'), null);
  assert.equal(selectBriefForTarget(store.getState(), 'SP-01')?.signedOff, true);
});

test('deriveBrake2DisplayModel keeps Standards and Spec columns strictly separate and surfaces 2-round fuse', () => {
  const vm = deriveBrake2DisplayModel(makeReview());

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
