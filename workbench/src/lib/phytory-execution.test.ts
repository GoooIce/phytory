import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type {
  ExecutionRunRecord,
  ResolvedExecutionTrackResult,
} from '../../../packages/workbench-protocols/src/phytory-execution-contract.mjs';
import type { PhytoryWorkspaceSnapshot } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { HostApiError, createMemoryHostJsonTransport } from './host-json-transport.ts';
import {
  createPhytoryExecutionStore,
  deriveSliceExecutionViewModel,
  deriveSpecExecutionBannerModel,
  selectSliceExecutionState,
  selectSliceRun,
  selectSpecLatestRun,
} from './phytory-execution.ts';

function makeTrackInfo(overrides: Partial<ResolvedExecutionTrackResult> = {}): ResolvedExecutionTrackResult {
  return {
    track: 'git-worktree',
    requestedTrack: 'auto',
    isGitRepo: true,
    platform: 'darwin',
    windowsSandboxBoundary: {
      active: false,
      showWarning: false,
      aclIsolationLevel: 'full',
      notice: null,
    },
    ...overrides,
  };
}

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

function makeRun(overrides: Partial<ExecutionRunRecord> = {}): ExecutionRunRecord {
  return {
    runId: 'run-1',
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
    windowsSandboxBoundary: {
      active: false,
      showWarning: false,
      aclIsolationLevel: 'full',
      notice: null,
    },
    status: 'running',
    slices: {
      'slc-01': {
        sliceId: 'slc-01',
        title: '切片 01',
        status: 'paused',
        dispatchMode: 'top-level-fresh',
        track: 'git-worktree',
        pauseReason: 'merge_conflict',
        brakeStage: 'brake1',
        brake1Round: 1,
        brake1MaxRounds: 2,
        brake1History: [],
        latestBrake1: null,
        conflictFiles: ['src/a.ts'],
        conflictTrack: 'git-worktree',
        updatedAt: '2026-04-01T10:00:00Z',
      },
    },
    createdAt: '2026-04-01T10:00:00Z',
    updatedAt: '2026-04-01T10:00:00Z',
    ...overrides,
  };
}

test('createPhytoryExecutionStore refreshes runs, surfaces errors explicitly, and keeps selectors referentially stable', async () => {
  let failRefresh = true;
  const run1 = makeRun({ runId: 'run-01', createdAt: '2026-04-01T10:00:00Z' });
  const transport = createMemoryHostJsonTransport({
    'GET /thoughtdag/api/phytory/execution/runs': () => {
      if (failRefresh) {
        return {
          status: 503,
          body: { error: '宿主执行索引暂不可用', code: 'EXECUTION_INDEX_UNAVAILABLE' },
        };
      }
      return {
        body: {
          runs: [run1],
          trackInfo: makeTrackInfo(),
        },
      };
    },
  });

  const store = createPhytoryExecutionStore(transport);

  // Failed refresh must surface error and clear loading instead of swallowing silently
  const failed = await store.getState().refreshWorkspaceRuns('ws-1', 'spc-1');
  assert.equal(failed, null);
  assert.equal(store.getState().loading, false);
  assert.equal(store.getState().error, '宿主执行索引暂不可用');

  // Subsequent successful refresh clears error and populates stable references
  failRefresh = false;
  const ok = await store.getState().refreshWorkspaceRuns('ws-1', 'spc-1');
  assert.ok(ok);
  assert.equal(store.getState().loading, false);
  assert.equal(store.getState().error, null);
  assert.equal(store.getState().workspaceId, 'ws-1');

  const snapshotState = store.getState();
  const specRunA = selectSpecLatestRun(snapshotState, 'spc-1', 'batch-cal');
  const specRunB = selectSpecLatestRun(snapshotState, 'spc-1', 'batch-cal');
  assert.equal(specRunA, specRunB);
  assert.equal(specRunA?.runId, 'run-01');

  const sliceRunA = selectSliceRun(snapshotState, 'slc-01');
  const sliceRunB = selectSliceRun(snapshotState, 'slc-01');
  assert.equal(sliceRunA, sliceRunB);

  const sliceStateA = selectSliceExecutionState(snapshotState, 'slc-01');
  const sliceStateB = selectSliceExecutionState(snapshotState, 'slc-01');
  assert.equal(sliceStateA, sliceStateB);
  assert.equal(sliceStateA?.pauseReason, 'merge_conflict');
});

test('createPhytoryExecutionStore automatically upserts runs across mutations and rethrows HostApiError on failure', async () => {
  const startedRun = makeRun({
    runId: 'run-start-1',
    status: 'paused',
    slices: {
      'slc-01': {
        sliceId: 'slc-01',
        title: '切片 01',
        status: 'paused',
        dispatchMode: 'top-level-fresh',
        track: 'git-worktree',
        pauseReason: 'awaiting_user_skill',
        awaitingUserSkill: 'paper-plot',
        boundSkill: 'paper-plot',
        brakeStage: 'brake1',
        brake1Round: 0,
        brake1MaxRounds: 2,
        brake1History: [],
        latestBrake1: null,
        conflictFiles: [],
        updatedAt: '2026-04-02T09:00:00Z',
      },
    },
    createdAt: '2026-04-02T09:00:00Z',
  });
  const triggeredRun = makeRun({
    ...startedRun,
    status: 'paused',
    slices: {
      'slc-01': {
        ...startedRun.slices['slc-01'],
        pauseReason: 'merge_conflict',
        awaitingUserSkill: null,
        conflictFiles: ['src/plot.ts'],
      },
    },
  });
  const resolvedRun = makeRun({
    ...startedRun,
    status: 'completed',
    slices: {
      'slc-01': {
        ...startedRun.slices['slc-01'],
        status: 'merged',
        pauseReason: null,
        conflictFiles: [],
        mergedCommit: 'abc1234',
      },
    },
  });
  const cleanedRun = makeRun({ ...resolvedRun, status: 'cleaned_up' });

  const transport = createMemoryHostJsonTransport({
    'POST /thoughtdag/api/phytory/execution/spec/spc-1/start': {
      body: { run: startedRun, snapshot: makeSnapshot('ws-1') },
    },
    'POST /thoughtdag/api/phytory/execution/runs/run-start-1/slices/slc-01/trigger-user-skill': {
      body: { run: triggeredRun, snapshot: makeSnapshot('ws-1') },
    },
    'POST /thoughtdag/api/phytory/execution/runs/run-start-1/slices/slc-01/resolve-conflict': {
      body: { run: resolvedRun, snapshot: makeSnapshot('ws-1') },
    },
    'POST /thoughtdag/api/phytory/execution/runs/run-start-1/slices/slc-01/resume': {
      status: 409,
      body: { error: '当前切片未处于暂停态', code: 'SLICE_NOT_PAUSED' },
    },
    'POST /thoughtdag/api/phytory/execution/runs/run-start-1/slices/slc-01/rollback': {
      body: { ok: true, restoredCount: 2, removedCount: 1, snapshot: makeSnapshot('ws-1') },
    },
    'POST /thoughtdag/api/phytory/execution/runs/run-start-1/cleanup': {
      body: { run: cleanedRun, snapshot: makeSnapshot('ws-1') },
    },
  });

  const store = createPhytoryExecutionStore(transport);

  // startSpecExecution automatically upserts into store without manual upsertRun
  await store.getState().startSpecExecution('ws-1', 'spc-1', { trackMode: 'git-worktree' });
  assert.equal(selectSpecLatestRun(store.getState(), 'spc-1')?.runId, 'run-start-1');
  assert.equal(selectSliceExecutionState(store.getState(), 'slc-01')?.pauseReason, 'awaiting_user_skill');

  // triggerUserOnlySkill automatically updates slice state
  await store.getState().triggerUserOnlySkill('ws-1', 'run-start-1', 'slc-01');
  assert.equal(selectSliceExecutionState(store.getState(), 'slc-01')?.pauseReason, 'merge_conflict');

  // resolveSliceConflict automatically updates merged state
  await store.getState().resolveSliceConflict('ws-1', 'run-start-1', 'slc-01', 'rerun');
  assert.equal(selectSliceExecutionState(store.getState(), 'slc-01')?.status, 'merged');
  assert.equal(selectSliceExecutionState(store.getState(), 'slc-01')?.mergedCommit, 'abc1234');

  // Mutation failure records store.error AND rethrows HostApiError with status/code
  await assert.rejects(
    () => store.getState().resumePausedSlice('ws-1', 'run-start-1', 'slc-01'),
    (error: unknown) => {
      assert.ok(error instanceof HostApiError);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'SLICE_NOT_PAUSED');
      return true;
    },
  );
  assert.equal(store.getState().error, '当前切片未处于暂停态');

  // Rollback and cleanup clear previous error and update run status
  const rollback = await store.getState().rollbackNonGitSlice('ws-1', 'run-start-1', 'slc-01');
  assert.equal(rollback.restoredCount, 2);
  assert.equal(store.getState().error, null);

  await store.getState().cleanupExecutionRun('ws-1', 'run-start-1');
  assert.equal(selectSpecLatestRun(store.getState(), 'spc-1')?.status, 'cleaned_up');
});

test('deriveSpecExecutionBannerModel formats Git worktree and Non-Git Windows ACL partial boundary accurately', () => {
  const gitModel = deriveSpecExecutionBannerModel(
    makeTrackInfo(),
    makeRun({
      runId: 'run-git-01',
      status: 'paused',
      slices: {},
    }),
  );
  assert.equal(gitModel.track, 'git-worktree');
  assert.match(gitModel.trackLabel, /Git Worktree/);
  assert.equal(gitModel.integrationBranch, 'phytory/spec-batch-cal');
  assert.equal(gitModel.showWindowsAclWarning, false);

  const winNonGitModel = deriveSpecExecutionBannerModel(
    makeTrackInfo({
      track: 'non-git-sandbox',
      isGitRepo: false,
      platform: 'win32',
      windowsSandboxBoundary: {
        active: true,
        showWarning: true,
        aclIsolationLevel: 'partial',
        notice: 'Windows dsh-sandbox-local ACL partial boundary',
      },
    }),
    null,
  );
  assert.equal(winNonGitModel.track, 'non-git-sandbox');
  assert.equal(winNonGitModel.showWindowsAclWarning, true);
  assert.match(winNonGitModel.windowsAclNotice ?? '', /dsh-sandbox-local/);
});

test('deriveSliceExecutionViewModel surfaces user-only gate, Brake 1 2-round fuse, isolated conflict, and legacy run JSON', () => {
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

  const preUserOnly = deriveSliceExecutionViewModel(baseSlice, null, null);
  assert.equal(preUserOnly.isUserOnlySkill, true);
  assert.equal(preUserOnly.boundSkill, 'paper-plot');
  assert.equal(preUserOnly.showUserOnlyGate, true);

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

  const legacy = JSON.parse(
    readFileSync(new URL('../../../fixtures/phytory-execution-legacy-run.json', import.meta.url), 'utf8'),
  );
  const banner = deriveSpecExecutionBannerModel(null, legacy);
  assert.equal(banner.integrationBranch, 'phytory/spec-legacy');
  assert.equal(banner.counts.pausedConflict, 1);
  assert.deepEqual(Object.keys(banner).sort(), [
    'track', 'trackLabel', 'integrationBranch', 'showWindowsAclWarning', 'windowsAclNotice',
    'runId', 'runStatus', 'counts',
  ].sort());
  const legacyView = deriveSliceExecutionViewModel(legacy.slices['slc-legacy'], legacy.slices['slc-legacy'], legacy);
  assert.equal(legacyView.showConflictAlert, true);
  assert.equal(legacyView.dispatchLabel, null);
});
