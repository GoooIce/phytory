import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  deriveSliceExecutionViewModel,
  deriveSpecExecutionBannerModel,
} from './phytory-execution-flow.ts';

test('deriveSpecExecutionBannerModel formats Git worktree and Non-Git Windows ACL partial boundary accurately', () => {
  const gitModel = deriveSpecExecutionBannerModel(
    {
      track: 'git-worktree',
      requestedTrack: 'auto',
      isGitRepo: true,
      platform: 'darwin',
      windowsSandboxBoundary: { active: false, showWarning: false, aclIsolationLevel: 'full', notice: null },
    },
    {
      runId: 'run-git-01',
      entrypoint: 'implement-spec',
      workspaceId: 'ws-1',
      specId: 'spc-1',
      specSlug: 'batch-cal',
      specTitle: '批次校准',
      track: 'git-worktree',
      isGitRepo: true,
      baseBranch: 'main',
      integrationBranch: 'phytory/spec-batch-cal',
      concurrencyLimit: 3,
      windowsSandboxBoundary: { active: false, showWarning: false, aclIsolationLevel: 'full', notice: null },
      status: 'paused',
      slices: {},
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    },
  );
  assert.equal(gitModel.track, 'git-worktree');
  assert.match(gitModel.trackLabel, /Git Worktree/);
  assert.equal(gitModel.integrationBranch, 'phytory/spec-batch-cal');
  assert.equal(gitModel.showWindowsAclWarning, false);

  const winNonGitModel = deriveSpecExecutionBannerModel(
    {
      track: 'non-git-sandbox',
      requestedTrack: 'auto',
      isGitRepo: false,
      platform: 'win32',
      windowsSandboxBoundary: {
        active: true,
        showWarning: true,
        aclIsolationLevel: 'partial',
        notice: 'Windows dsh-sandbox-local ACL partial boundary',
      },
    },
    null,
  );
  assert.equal(winNonGitModel.track, 'non-git-sandbox');
  assert.equal(winNonGitModel.showWindowsAclWarning, true);
  assert.match(winNonGitModel.windowsAclNotice ?? '', /dsh-sandbox-local/);
});

test('deriveSliceExecutionViewModel surfaces user-only gate, Brake 1 2-round fuse, isolated conflict, and takeover state', () => {
  const baseSlice = {
    id: 'slc-01',
    schemaVersion: 1,
    kind: 'slice' as const,
    domain: 'execution' as const,
    title: '绘图切片',
    state: 'open' as const,
    relativePath: '.phytory/work/specs/demo/issues/01-plot.md',
    slug: '01-plot',
    parentSlug: 'demo',
    parentId: 'spc-1',
    blockedBy: [],
    claimedBy: null,
    claimedAt: null,
    boundSkill: 'paper-plot',
    extensions: {},
    body: '',
    etag: 'e1',
    mtimeMs: 1,
  };

  // Pre-run user-only bound skill is already flagged as manual click required
  const preUserOnly = deriveSliceExecutionViewModel(baseSlice, null, null);
  assert.equal(preUserOnly.isUserOnlySkill, true);
  assert.equal(preUserOnly.boundSkill, 'paper-plot');
  assert.equal(preUserOnly.showUserOnlyGate, true);

  // Brake 1 2-round fused state
  const fused = deriveSliceExecutionViewModel(
    { ...baseSlice, boundSkill: 'flint-charts', pauseReason: 'retry_fuse' },
    {
      sliceId: 'slc-01',
      title: '绘图切片',
      status: 'paused',
      dispatchMode: 'top-level-fresh',
      track: 'git-worktree',
      pauseReason: 'retry_fuse',
      brakeStage: 'brake1',
      brake1Round: 2,
      brake1MaxRounds: 2,
      brake1History: [],
      latestBrake1: {
        profile: 'code',
        round: 2,
        maxRounds: 2,
        passed: false,
        fused: true,
        timedOut: false,
        status: 'fused_human_intervention',
        summary: '已达 2 轮自动返修上限',
        checks: [{ id: 'tdd', name: 'TDD', source: 'brake1:code', status: 'fail', summary: '测试失败' }],
        failureLogs: ['AssertionError: boom'],
        finishedAt: '2026-01-01T00:00:00Z',
      },
      conflictFiles: [],
      updatedAt: '2026-01-01T00:00:00Z',
    },
    null,
  );
  assert.equal(fused.isUserOnlySkill, false);
  assert.equal(fused.showFuseAlert, true);
  assert.equal(fused.brake1RoundLabel, '第 2/2 轮');
  assert.deepEqual(fused.failureLogs, ['AssertionError: boom']);

  // Isolated merge conflict state
  const conflicted = deriveSliceExecutionViewModel(
    { ...baseSlice, boundSkill: null, pauseReason: 'merge_conflict' },
    {
      sliceId: 'slc-01',
      title: '冲突切片',
      status: 'paused',
      dispatchMode: 'top-level-fresh',
      track: 'git-worktree',
      pauseReason: 'merge_conflict',
      brakeStage: 'brake1',
      brake1Round: 1,
      brake1MaxRounds: 2,
      brake1History: [],
      latestBrake1: null,
      conflictFiles: ['shared.txt'],
      conflictTrack: 'git-worktree',
      conflictResolutionOptions: ['top-level-session', 'external-editor-reverify', 'rerun'],
      updatedAt: '2026-01-01T00:00:00Z',
    },
    null,
  );
  assert.equal(conflicted.showConflictAlert, true);
  assert.deepEqual(conflicted.conflictFiles, ['shared.txt']);
  assert.equal(conflicted.conflictTitle, 'Git 合并冲突（当前切片暂停，后续切片等待）');
});


test('legacy run JSON can be summarized without exposing retired controls', () => {
  const legacy = JSON.parse(readFileSync(new URL('../../../fixtures/phytory-execution-legacy-run.json', import.meta.url), 'utf8'));
  const banner = deriveSpecExecutionBannerModel(null, legacy);
  assert.equal(banner.integrationBranch, 'phytory/spec-legacy');
  assert.equal(banner.counts.pausedConflict, 1);
  assert.deepEqual(Object.keys(banner).sort(), [
    'track', 'trackLabel', 'integrationBranch', 'showWindowsAclWarning', 'windowsAclNotice',
    'runId', 'runStatus', 'counts',
  ].sort());
  const view = deriveSliceExecutionViewModel(legacy.slices['slc-legacy'], legacy.slices['slc-legacy'], legacy);
  assert.equal(view.showConflictAlert, true);
  assert.equal(view.dispatchLabel, null);
});
