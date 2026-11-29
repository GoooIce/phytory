import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BRAKE1_MAX_REPAIR_ROUNDS,
  DEFAULT_EXECUTION_CONCURRENCY,
  EXECUTION_API_BASE,
  buildIntegrationBranchName,
  buildSingleSliceBranchName,
  classifySliceDispatchMode,
  detectTargetPathCollisions,
  evaluateBrake1Decision,
  normalizeSandboxRelativePath,
  resolveExecutionTrack,
  validateBrake1ValidatorResult,
} from '../src/phytory-execution-contract.mjs';

test('resolveExecutionTrack selects git-worktree for Git repos and non-git-sandbox for non-Git or manual override', () => {
  assert.equal(EXECUTION_API_BASE, '/thoughtdag/api/phytory/execution');
  assert.equal(DEFAULT_EXECUTION_CONCURRENCY, 3);
  assert.equal(BRAKE1_MAX_REPAIR_ROUNDS, 2);

  const gitAuto = resolveExecutionTrack({ isGitRepo: true, requestedTrack: 'auto', platform: 'darwin' });
  assert.equal(gitAuto.track, 'git-worktree');
  assert.equal(gitAuto.windowsSandboxBoundary.showWarning, false);

  const nonGitAuto = resolveExecutionTrack({ isGitRepo: false, requestedTrack: 'auto', platform: 'darwin' });
  assert.equal(nonGitAuto.track, 'non-git-sandbox');
  assert.equal(nonGitAuto.windowsSandboxBoundary.showWarning, false);

  const manualNonGitOnWin = resolveExecutionTrack({ isGitRepo: true, requestedTrack: 'non-git-sandbox', platform: 'win32' });
  assert.equal(manualNonGitOnWin.track, 'non-git-sandbox');
  assert.equal(manualNonGitOnWin.windowsSandboxBoundary.showWarning, true);
  assert.equal(manualNonGitOnWin.windowsSandboxBoundary.aclIsolationLevel, 'partial');
  assert.match(manualNonGitOnWin.windowsSandboxBoundary.notice ?? '', /dsh-sandbox-local/);
  assert.match(manualNonGitOnWin.windowsSandboxBoundary.notice ?? '', /partial/);

  assert.throws(
    () => resolveExecutionTrack({ isGitRepo: false, requestedTrack: 'git-worktree', platform: 'linux' }),
    /Git/,
  );
});

test('branch name builders produce canonical phytory/spec-<slug> and phytory/slice-<id> names', () => {
  assert.equal(buildIntegrationBranchName('batch-cal-spec'), 'phytory/spec-batch-cal-spec');
  assert.equal(buildIntegrationBranchName('  My Feature / V2  '), 'phytory/spec-my-feature-v2');
  assert.equal(buildSingleSliceBranchName('slc-abc123', 'plot-step'), 'phytory/slice-slc-abc123');
});

test('classifySliceDispatchMode separates interactive top-level vs AFK subagent and enforces user-only hard pause', () => {
  // Single-ticket /implement always runs in top-level Fresh session
  const single = classifySliceDispatchMode(
    { id: 'slc-01', verificationSeam: 'API seam', boundSkill: 'flint-charts' },
    { entrypoint: 'implement', specHasConfirmedSeam: true },
  );
  assert.equal(single.dispatchMode, 'top-level-fresh');
  assert.equal(single.hardPause, false);
  assert.equal(single.boundSkillAllowedInAuto, true);

  // AFK slice with composable skill (flint-charts) dispatches as afk-subagent
  const afkComposable = classifySliceDispatchMode(
    { id: 'slc-02', verificationSeam: 'Chart seam', boundSkill: 'flint-charts' },
    { entrypoint: 'implement-spec', specHasConfirmedSeam: true },
  );
  assert.equal(afkComposable.dispatchMode, 'afk-subagent');
  assert.equal(afkComposable.hardPause, false);
  assert.equal(afkComposable.boundSkillAllowedInAuto, true);

  // Slice bound to user-only research skills MUST hard-pause in manual click-to-start state
  for (const userOnlySkill of ['lit-review', 'paper-plot', 'paper-draft', 'paper-review']) {
    const gated = classifySliceDispatchMode(
      { id: `slc-${userOnlySkill}`, verificationSeam: 'Research seam', boundSkill: userOnlySkill },
      { entrypoint: 'implement-spec', specHasConfirmedSeam: true },
    );
    assert.equal(gated.hardPause, true, `${userOnlySkill} must hard pause`);
    assert.equal(gated.pauseReason, 'awaiting_user_skill');
    assert.equal(gated.awaitingUserSkill, userOnlySkill);
    assert.equal(gated.dispatchMode, 'top-level-fresh');
    assert.equal(gated.boundSkillAllowedInAuto, false);
  }

  // Missing verification seam or requiring runtime approval forces top-level Fresh session
  const unconfirmedSeam = classifySliceDispatchMode(
    { id: 'slc-03', verificationSeam: '' },
    { entrypoint: 'implement-spec', specHasConfirmedSeam: false },
  );
  assert.equal(unconfirmedSeam.dispatchMode, 'top-level-fresh');
  assert.equal(unconfirmedSeam.hardPause, false);

  const needsApproval = classifySliceDispatchMode(
    { id: 'slc-04', verificationSeam: 'Confirmed seam', requiresRuntimeApproval: true },
    { entrypoint: 'implement-spec', specHasConfirmedSeam: true },
  );
  assert.equal(needsApproval.dispatchMode, 'top-level-fresh');
});

test('evaluateBrake1Decision enforces 2-round auto-repair ceiling and never silently skips failures', () => {
  const passRes = evaluateBrake1Decision({
    round: 1,
    checks: [
      { id: 'tdd-seam', status: 'pass', summary: 'All seam tests green' },
      { id: 'lint', status: 'pass', summary: 'Clean' },
    ],
  });
  assert.equal(passRes.passed, true);
  assert.equal(passRes.status, 'pass');
  assert.equal(passRes.fused, false);

  // Round 1 fail -> retry allowed (round 2)
  const failR1 = evaluateBrake1Decision({
    round: 1,
    checks: [
      { id: 'tdd-seam', status: 'fail', summary: 'Expected 200 got 500' },
    ],
  });
  assert.equal(failR1.passed, false);
  assert.equal(failR1.status, 'retry_available');
  assert.equal(failR1.nextRound, 2);
  assert.equal(failR1.fused, false);

  // Round 2 fail -> hard fuse to human intervention
  const failR2 = evaluateBrake1Decision({
    round: 2,
    checks: [
      { id: 'tdd-seam', status: 'fail', summary: 'Still failing on round 2' },
    ],
  });
  assert.equal(failR2.passed, false);
  assert.equal(failR2.status, 'fused_human_intervention');
  assert.equal(failR2.pauseReason, 'retry_fuse');
  assert.equal(failR2.fused, true);

  // Timeout on round 2 also fuses
  const timeoutR2 = evaluateBrake1Decision({
    round: 2,
    timedOut: true,
    checks: [{ id: 'tdd-seam', status: 'not_run', summary: 'Timed out' }],
  });
  assert.equal(timeoutR2.passed, false);
  assert.equal(timeoutR2.fused, true);
  assert.equal(timeoutR2.pauseReason, 'retry_fuse');
});

test('normalizeSandboxRelativePath and detectTargetPathCollisions guard path escapes and cross-slice collisions', () => {
  assert.equal(normalizeSandboxRelativePath('results/fig1.svg'), 'results/fig1.svg');
  assert.equal(normalizeSandboxRelativePath('./results/table.csv'), 'results/table.csv');
  assert.throws(() => normalizeSandboxRelativePath('../outside.txt'), /越界|非法/);
  assert.throws(() => normalizeSandboxRelativePath('/etc/passwd'), /绝对路径|非法/);
  assert.throws(() => normalizeSandboxRelativePath('.git/hooks/pre-commit'), /\.git/);

  const collisions = detectTargetPathCollisions({
    sliceId: 'slc-a',
    declaredTargets: ['outputs/summary.csv', 'outputs/plot.svg'],
    otherSliceTargets: [
      { sliceId: 'slc-b', targetPath: 'outputs/summary.csv' },
      { sliceId: 'slc-c', targetPath: 'outputs/other.csv' },
    ],
    diskMismatches: [
      { targetPath: 'outputs/plot.svg', expectedSha256: 'aaa', actualSha256: 'bbb' },
    ],
  });
  assert.equal(collisions.hasConflict, true);
  assert.equal(collisions.conflicts.length, 2);
  assert.equal(collisions.conflicts[0].kind, 'cross_slice_collision');
  assert.equal(collisions.conflicts[0].targetPath, 'outputs/summary.csv');
  assert.equal(collisions.conflicts[1].kind, 'disk_drift_conflict');
  assert.equal(collisions.conflicts[1].targetPath, 'outputs/plot.svg');
});

test('validateBrake1ValidatorResult enforces read-only pass|fail|not_run contract for #44/#51 plugins', () => {
  const valid = validateBrake1ValidatorResult({
    id: 'pack-check-1',
    name: 'Schema integrity',
    source: 'domain-pack:genomics',
    status: 'pass',
    summary: 'Verified 3 files',
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.result.status, 'pass');

  const invalid = validateBrake1ValidatorResult({
    id: 'bad-check',
    status: 'skipped-silently',
    summary: 'nope',
  });
  assert.equal(invalid.ok, false);
});
