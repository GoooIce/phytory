import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createSubagentQueueCoordinator } from './subagents.mjs';
import { createDraftSpec, confirmSpecVerificationSeamAndLock, commitTicketsTwoPhase } from './phytory-spec-tickets.mjs';
import { initPhytoryWorkspace, scanPhytoryTruth, updateWorkItem } from './phytory-store.mjs';
import {
  cleanupSpecExecutionRun,
  createPhytoryExecutionHandler,
  getExecutionRunState,
  resolveSliceConflict,
  rollbackNonGitSliceMerge,
  startSingleSliceExecution,
  startSpecExecution,
  triggerUserOnlySliceSkill,
} from './phytory-execution.mjs';

const execFileAsync = promisify(execFile);

async function git(cwd, args) {
  return execFileAsync('git', args, { cwd, timeout: 10_000 });
}

async function withTempWorkspace({ initGit = false } = {}, fn) {
  const dir = await mkdtemp(join(tmpdir(), initGit ? 'phytory-exec-git-' : 'phytory-exec-nongit-'));
  try {
    if (initGit) {
      await git(dir, ['init', '-b', 'main']);
      await git(dir, ['config', 'user.email', 'test@phytory.local']);
      await git(dir, ['config', 'user.name', 'Phytory Test']);
      await writeFile(join(dir, '.gitignore'), 'raw-data/\n.phytory/runtime/\n', 'utf8');
      await writeFile(join(dir, 'README.md'), '# Demo Repo\n', 'utf8');
      await writeFile(join(dir, 'shared.txt'), 'line1\nline2\n', 'utf8');
      await mkdir(join(dir, 'raw-data'), { recursive: true });
      await writeFile(join(dir, 'raw-data', 'huge-seq.bin'), 'RAW_DATA_DO_NOT_COPY_1234567890', 'utf8');
      await git(dir, ['add', '.gitignore', 'README.md', 'shared.txt']);
      await git(dir, ['commit', '-m', 'init']);
    } else {
      await mkdir(join(dir, 'raw-data'), { recursive: true });
      await writeFile(join(dir, 'raw-data', 'counts.csv'), 'gene,val\nG1,10.5\nG2,20.1\n', 'utf8');
    }
    await initPhytoryWorkspace(dir);
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function createLockedSpecWithSlices(wsDir, { slug = 'demo-spec', sliceDefs }) {
  const { spec } = await createDraftSpec(wsDir, {
    sourceMode: 'session',
    title: '演示规格',
    slug,
    verificationSeam: '宿主路由与真实磁盘结果端到端验收',
  });
  await confirmSpecVerificationSeamAndLock(wsDir, spec.id, {
    verificationSeam: '宿主路由与真实磁盘结果端到端验收',
  });
  const committed = await commitTicketsTwoPhase(wsDir, spec.id, {
    quizConfirmed: true,
    planMode: 'vertical',
    slices: sliceDefs.map((def) => ({
      ...def,
      delivery: def.delivery ?? def.deliverable ?? `端到端验证 ${def.title}`,
    })),
  });
  for (let i = 0; i < sliceDefs.length; i += 1) {
    const def = sliceDefs[i];
    const slice = committed.slices[i];
    if (def.boundSkill || def.sliceProfile || def.requireHumanGate !== undefined) {
      await updateWorkItem(wsDir, slice.id, {
        ...(def.boundSkill ? { boundSkill: def.boundSkill } : {}),
        ...(def.sliceProfile ? { sliceProfile: def.sliceProfile } : {}),
        ...(def.requireHumanGate !== undefined ? { requireHumanGate: def.requireHumanGate } : {}),
      });
    }
  }
  const truth = await scanPhytoryTruth(wsDir);
  const slices = committed.slices.map((s) => truth.workItems.find((w) => w.id === s.id));
  return { spec, slices };
}

test('Git repo track: /implement-spec creates phytory/spec-<slug>, isolated worktrees without copying ignored data, Fresh merger, and shared exploration note cleanup', async () => {
  await withTempWorkspace({ initGit: true }, async (wsDir) => {
    const { spec, slices } = await createLockedSpecWithSlices(wsDir, {
      slug: 'git-track',
      sliceDefs: [
        { number: 1, title: '切片 A：产出模块 A', deliverable: 'a.txt', blockedByNumbers: [], slicePattern: 'vertical', boundSkill: 'flint-charts' },
        { number: 2, title: '切片 B：产出模块 B', deliverable: 'b.txt', blockedByNumbers: [], slicePattern: 'vertical' },
      ],
    });

    const observedWorktrees = [];
    let observedExplorationContent = '';
    const coordinator = createSubagentQueueCoordinator({ foregroundLimit: 3 });

    try {
      const run = await startSpecExecution(wsDir, spec.id, {
        workspaceId: 'ws-git',
        coordinator,
        enableSharedExploration: true,
        explorationRunner: async () => '# 共享探索笔记\n\n核心入口位于 shared.txt。\n',
        sliceExecutor: async (ctx) => {
          observedWorktrees.push({
            sliceId: ctx.slice.id,
            cwd: ctx.cwd,
            hasRawDataCopied: existsSync(join(ctx.cwd, 'raw-data', 'huge-seq.bin')),
            parentHasRawData: existsSync(join(ctx.parentWorkspaceRoot, 'raw-data', 'huge-seq.bin')),
            sharedExplorationPath: ctx.sharedExplorationPath,
          });
          if (ctx.sharedExplorationPath) {
            observedExplorationContent = await readFile(join(ctx.parentWorkspaceRoot, ctx.sharedExplorationPath), 'utf8');
          }
          const outFile = ctx.slice.id === slices[0].id ? 'module-a.txt' : 'module-b.txt';
          await writeFile(join(ctx.cwd, outFile), `from ${ctx.slice.id}\n`, 'utf8');
          return {
            ok: true,
            codeChecks: [
              { id: 'tdd-seam', name: 'TDD 验证接缝', command: process.execPath, args: ['-e', 'process.exit(0)'] },
            ],
          };
        },
      });

      assert.equal(run.track, 'git-worktree');
      assert.equal(run.integrationBranch, 'phytory/spec-git-track');
      assert.equal(run.baseBranch, 'main');
      assert.equal(run.sharedExplorationPath, '.phytory/runtime/runs/spec-git-track/exploration.md');
      assert.match(observedExplorationContent, /共享探索笔记/);

      // Both worktrees must be isolated and MUST NOT copy `.gitignore`-ignored `raw-data/`
      assert.equal(observedWorktrees.length, 2);
      for (const wt of observedWorktrees) {
        assert.notEqual(wt.cwd, wsDir);
        assert.equal(wt.hasRawDataCopied, false, 'ignored raw-data must NOT be copied into git worktree');
        assert.equal(wt.parentHasRawData, true, 'parent workspace raw-data remains readable zero-copy');
      }

      // Both slices merged cleanly into phytory/spec-git-track, leaving main untouched!
      assert.equal(run.slices[slices[0].id].status, 'merged');
      assert.equal(run.slices[slices[1].id].status, 'merged');
      assert.ok(run.slices[slices[0].id].mergedCommit);

      const { stdout: branchFiles } = await git(wsDir, ['ls-tree', '-r', '--name-only', 'phytory/spec-git-track']);
      assert.match(branchFiles, /module-a\.txt/);
      assert.match(branchFiles, /module-b\.txt/);

      // Main branch must NOT have been mutated silently!
      const { stdout: mainFiles } = await git(wsDir, ['ls-tree', '-r', '--name-only', 'main']);
      assert.doesNotMatch(mainFiles, /module-a\.txt/);

      // Closeout cleanup removes temporary worktrees and exploration.md while keeping integration branch
      const cleaned = await cleanupSpecExecutionRun(wsDir, run.runId);
      assert.equal(cleaned.sharedExplorationCleaned, true);
      assert.equal(existsSync(join(wsDir, '.phytory/runtime/runs/spec-git-track/exploration.md')), false);
      const { stdout: stillThere } = await git(wsDir, ['rev-parse', '--verify', 'phytory/spec-git-track']);
      assert.ok(stillThere.trim().length > 0);
    } finally {
      coordinator.dispose();
    }
  });
});

test('Git repo single-ticket /implement supports current branch default and optional per-ticket branch', async () => {
  await withTempWorkspace({ initGit: true }, async (wsDir) => {
    const { slices } = await createLockedSpecWithSlices(wsDir, {
      slug: 'single-slice-spec',
      sliceDefs: [
        { number: 1, title: '单票当前分支', deliverable: 'curr.txt', blockedByNumbers: [], slicePattern: 'vertical' },
        { number: 2, title: '单票独立分支', deliverable: 'iso.txt', blockedByNumbers: [], slicePattern: 'vertical' },
      ],
    });

    // 1. Default current branch
    const runCurr = await startSingleSliceExecution(wsDir, slices[0].id, {
      workspaceId: 'ws-git',
      branchMode: 'current',
      sliceExecutor: async (ctx) => {
        assert.equal(ctx.dispatchMode, 'top-level-fresh');
        await writeFile(join(ctx.cwd, 'curr.txt'), 'on-main\n', 'utf8');
        return {
          ok: true,
          codeChecks: [{ id: 'tdd-seam', name: 'TDD 测试', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        };
      },
    });
    assert.equal(runCurr.branchMode, 'current');
    assert.equal(runCurr.slices[slices[0].id].status, 'merged');
    assert.equal(existsSync(join(wsDir, 'curr.txt')), true);

    // 2. Optional single-ticket branch (`phytory/slice-<id>`)
    const runBranch = await startSingleSliceExecution(wsDir, slices[1].id, {
      workspaceId: 'ws-git',
      branchMode: 'slice-branch',
      sliceExecutor: async (ctx) => {
        await writeFile(join(ctx.cwd, 'iso.txt'), 'on-slice-branch\n', 'utf8');
        return {
          ok: true,
          codeChecks: [{ id: 'tdd-seam', name: 'TDD 测试', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
        };
      },
    });
    assert.equal(runBranch.branchMode, 'slice-branch');
    const sliceBranchName = runBranch.slices[slices[1].id].branchName;
    assert.match(sliceBranchName, /^phytory\/slice-/);
    const { stdout: branchFiles } = await git(wsDir, ['ls-tree', '-r', '--name-only', sliceBranchName]);
    assert.match(branchFiles, /iso\.txt/);
  });
});

test('Non-Git workspace track: sandbox cwd isolation, research Brake 1, collision check, atomic fsync+rename merge, rollback backup, and Windows ACL partial notice', async () => {
  await withTempWorkspace({ initGit: false }, async (wsDir) => {
    const rawCounts = await readFile(join(wsDir, 'raw-data', 'counts.csv'), 'utf8');
    const rawSha = createHash('sha256').update(rawCounts, 'utf8').digest('hex');
    await writeFile(join(wsDir, 'results-existing.csv'), 'old,1\n', 'utf8');

    const { spec, slices } = await createLockedSpecWithSlices(wsDir, {
      slug: 'nongit-bio',
      sliceDefs: [
        { number: 1, title: '无 Git 科研分析 A', deliverable: 'results/a.csv', blockedByNumbers: [], slicePattern: 'vertical', sliceProfile: 'research', boundSkill: 'flint-charts' },
        { number: 2, title: '无 Git 冲突切片 B1', deliverable: 'results/shared.csv', blockedByNumbers: [], slicePattern: 'vertical', sliceProfile: 'research' },
        { number: 3, title: '无 Git 冲突切片 B2', deliverable: 'results/shared.csv', blockedByNumbers: [], slicePattern: 'vertical', sliceProfile: 'research' },
      ],
    });

    const coordinator = createSubagentQueueCoordinator({ foregroundLimit: 3 });
    try {
      const run = await startSpecExecution(wsDir, spec.id, {
        workspaceId: 'ws-nongit',
        platform: 'win32',
        coordinator,
        sliceExecutor: async (ctx) => {
          assert.match(ctx.cwd, /\.phytory\/runtime\/runs\//);
          // Read parent raw-data zero-copy
          const parentRead = await readFile(join(ctx.parentWorkspaceRoot, 'raw-data', 'counts.csv'), 'utf8');
          assert.equal(parentRead, rawCounts);

          if (ctx.slice.id === slices[0].id) {
            await mkdir(join(ctx.cwd, 'results'), { recursive: true });
            await writeFile(join(ctx.cwd, 'results', 'a.csv'), 'gene,norm\nG1,1.0\n', 'utf8');
            await writeFile(join(ctx.cwd, 'results-existing.csv'), 'new,2\n', 'utf8');
            return {
              ok: true,
              profile: 'research',
              declaredOutputs: [
                { sandboxPath: 'results/a.csv', targetPath: 'results/a.csv' },
                { sandboxPath: 'results-existing.csv', targetPath: 'results-existing.csv' },
              ],
              researchChecks: {
                dataChecksums: [{ path: 'raw-data/counts.csv', expectedSha256: rawSha, base: 'workspace' }],
                outputPaths: ['results/a.csv', 'results-existing.csv'],
              },
            };
          }

          // Slices 2 & 3 both target `results/shared.csv` -> second to merge hits target path collision!
          await mkdir(join(ctx.cwd, 'results'), { recursive: true });
          await writeFile(join(ctx.cwd, 'results', 'shared.csv'), `slice,${ctx.slice.id}\n`, 'utf8');
          return {
            ok: true,
            profile: 'research',
            declaredOutputs: [
              { sandboxPath: 'results/shared.csv', targetPath: 'results/shared.csv' },
            ],
            researchChecks: {
              dataChecksums: [{ path: 'raw-data/counts.csv', expectedSha256: rawSha, base: 'workspace' }],
              outputPaths: ['results/shared.csv'],
            },
          };
        },
      });

      assert.equal(run.track, 'non-git-sandbox');
      assert.equal(run.windowsSandboxBoundary.showWarning, true);
      assert.equal(run.windowsSandboxBoundary.aclIsolationLevel, 'partial');
      assert.match(run.windowsSandboxBoundary.notice, /dsh-sandbox-local/);

      // Slice 0 merged atomically with backup snapshot
      assert.equal(run.slices[slices[0].id].status, 'merged');
      assert.ok(run.slices[slices[0].id].backupDir);
      assert.equal(await readFile(join(wsDir, 'results', 'a.csv'), 'utf8'), 'gene,norm\nG1,1.0\n');
      assert.equal(await readFile(join(wsDir, 'results-existing.csv'), 'utf8'), 'new,2\n');

      // Rollback restores pre-merge state cleanly!
      const rolled = await rollbackNonGitSliceMerge(wsDir, run.runId, slices[0].id);
      assert.equal(rolled.restoredCount >= 1, true);
      assert.equal(await readFile(join(wsDir, 'results-existing.csv'), 'utf8'), 'old,1\n');
      assert.equal(existsSync(join(wsDir, 'results', 'a.csv')), false);

      // Between slices 1 & 2, one succeeded and the colliding one is locally paused with conflictFiles
      const states12 = [run.slices[slices[1].id], run.slices[slices[2].id]];
      assert.equal(states12.filter((s) => s.status === 'merged').length, 1);
      const paused = states12.find((s) => s.pauseReason === 'merge_conflict');
      assert.ok(paused, 'colliding slice must pause locally');
      assert.deepEqual(paused.conflictFiles, ['results/shared.csv']);
    } finally {
      coordinator.dispose();
    }
  });
});

test('Isolated Git merge conflict, 2-round Brake 1 retry fuse, user-only manual gate, AFK concurrency <= 3, and unexpected block top-level takeover', async () => {
  await withTempWorkspace({ initGit: true }, async (wsDir) => {
    const { spec, slices } = await createLockedSpecWithSlices(wsDir, {
      slug: 'guardrails-spec',
      sliceDefs: [
        { number: 1, title: '冲突切片 1', deliverable: 'shared.txt', blockedByNumbers: [], slicePattern: 'vertical' },
        { number: 2, title: '冲突切片 2', deliverable: 'shared.txt', blockedByNumbers: [], slicePattern: 'vertical' },
        { number: 3, title: '刹车 1 两轮熔断切片', deliverable: 'broken.txt', blockedByNumbers: [], slicePattern: 'vertical' },
        { number: 4, title: 'user-only 科研绘图切片', deliverable: 'fig1.svg', blockedByNumbers: [], slicePattern: 'vertical', boundSkill: 'paper-plot' },
        { number: 5, title: 'AFK 遇阻切回顶层接管切片', deliverable: 'ask.txt', blockedByNumbers: [], slicePattern: 'vertical' },
        { number: 6, title: '无关前沿正常通过切片', deliverable: 'ok.txt', blockedByNumbers: [], slicePattern: 'vertical', boundSkill: 'flint-charts' },
      ],
    });

    let maxObservedConcurrency = 0;
    let currentConcurrency = 0;
    let userOnlyExecutorCalled = false;
    const brake1RoundsForSlice3 = [];
    const coordinator = createSubagentQueueCoordinator({ foregroundLimit: 3 });

    try {
      const run = await startSpecExecution(wsDir, spec.id, {
        workspaceId: 'ws-guardrails',
        coordinator,
        sliceExecutor: async (ctx) => {
          currentConcurrency += 1;
          maxObservedConcurrency = Math.max(maxObservedConcurrency, currentConcurrency);
          try {
            await new Promise((r) => setTimeout(r, 25));

            if (ctx.slice.id === slices[3].id) {
              userOnlyExecutorCalled = true;
              return { ok: true };
            }
            if (ctx.slice.id === slices[4].id) {
              return { unexpectedBlock: true, blockReason: '缺少外部实验参数确认，需要用户交互选择' };
            }
            if (ctx.slice.id === slices[2].id) {
              brake1RoundsForSlice3.push(ctx.attempt);
              await writeFile(join(ctx.cwd, 'broken.txt'), `attempt-${ctx.attempt}\n`, 'utf8');
              return {
                ok: true,
                codeChecks: [
                  { id: 'tdd-seam', name: 'TDD 验证接缝', command: process.execPath, args: ['-e', `console.error("fail round ${ctx.attempt}"); process.exit(1)`] },
                ],
              };
            }
            if (ctx.slice.id === slices[0].id) {
              await writeFile(join(ctx.cwd, 'shared.txt'), 'slice-1-change\nline2\n', 'utf8');
              return {
                ok: true,
                codeChecks: [{ id: 'tdd-seam', name: 'TDD', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
              };
            }
            if (ctx.slice.id === slices[1].id) {
              await writeFile(join(ctx.cwd, 'shared.txt'), 'slice-2-conflicting-change\nline2\n', 'utf8');
              return {
                ok: true,
                codeChecks: [{ id: 'tdd-seam', name: 'TDD', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
              };
            }
            // Slice 6 (unrelated frontier with composable `flint-charts`) succeeds!
            await writeFile(join(ctx.cwd, 'ok.txt'), 'unrelated frontier ok\n', 'utf8');
            return {
              ok: true,
              codeChecks: [{ id: 'tdd-seam', name: 'TDD', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
            };
          } finally {
            currentConcurrency -= 1;
          }
        },
      });

      // 1. AFK concurrency cap <= 3 strictly respected!
      assert.ok(maxObservedConcurrency <= 3, `expected max concurrency <= 3, got ${maxObservedConcurrency}`);

      // 2. Unrelated frontier slice 6 (with composable `flint-charts`) merged without being blocked!
      assert.equal(run.slices[slices[5].id].status, 'merged');

      // 3. Git merge conflict isolated strictly to one of slice 1/2 while the other merged
      const conflictPair = [run.slices[slices[0].id], run.slices[slices[1].id]];
      assert.equal(conflictPair.filter((s) => s.status === 'merged').length, 1);
      const conflicted = conflictPair.find((s) => s.pauseReason === 'merge_conflict');
      assert.ok(conflicted, 'conflicting Git slice must be locally paused');
      assert.deepEqual(conflicted.conflictFiles, ['shared.txt']);
      assert.deepEqual(conflicted.conflictResolutionOptions, ['top-level-session', 'external-editor-reverify', 'rerun']);

      // Conflict resolution via `top-level-session` transitions cleanly
      const resolvedView = await resolveSliceConflict(wsDir, run.runId, conflicted.sliceId, {
        action: 'top-level-session',
      });
      assert.equal(resolvedView.slices[conflicted.sliceId].dispatchMode, 'top-level-fresh');
      assert.equal(resolvedView.slices[conflicted.sliceId].takeoverActive, true);

      // 4. Brake 1 failed twice (rounds 1 and 2) and fused into human intervention!
      assert.deepEqual(brake1RoundsForSlice3, [1, 2]);
      assert.equal(run.slices[slices[2].id].pauseReason, 'retry_fuse');
      assert.equal(run.slices[slices[2].id].brake1Round, 2);
      assert.equal(run.slices[slices[2].id].latestBrake1?.fused, true);
      assert.match(run.slices[slices[2].id].latestBrake1?.failureLogs.join('\n') ?? '', /fail round 2/);

      // 5. `user-only` skill (`paper-plot`) hard paused in manual-start state and NEVER auto-executed!
      assert.equal(userOnlyExecutorCalled, false);
      assert.equal(run.slices[slices[3].id].pauseReason, 'awaiting_user_skill');
      assert.equal(run.slices[slices[3].id].awaitingUserSkill, 'paper-plot');
      assert.equal(run.slices[slices[3].id].manualStartReady, true);

      // Triggering without userConfirmed fails 403; explicit click launches top-level Fresh session
      await assert.rejects(
        () => triggerUserOnlySliceSkill(wsDir, run.runId, slices[3].id, { userConfirmed: false }),
        /人工点击/,
      );
      const afterClick = await triggerUserOnlySliceSkill(wsDir, run.runId, slices[3].id, {
        userConfirmed: true,
        sliceExecutor: async (ctx) => {
          assert.equal(ctx.dispatchMode, 'top-level-fresh');
          await writeFile(join(ctx.cwd, 'fig1.svg'), '<svg>real</svg>', 'utf8');
          return {
            ok: true,
            codeChecks: [{ id: 'tdd-seam', name: 'SVG Check', command: process.execPath, args: ['-e', 'process.exit(0)'] }],
          };
        },
      });
      assert.equal(afterClick.slices[slices[3].id].status, 'merged');

      // 6. AFK unexpected block released subagent and switched in-place to top-level takeover!
      assert.equal(run.slices[slices[4].id].pauseReason, 'unexpected_block');
      assert.equal(run.slices[slices[4].id].dispatchMode, 'top-level-fresh');
      assert.equal(run.slices[slices[4].id].takeoverActive, true);
      assert.match(run.slices[slices[4].id].takeoverReason ?? '', /外部实验参数/);
      assert.equal(coordinator.stats().activeForeground, 0);

      // Verify persisted run state is reloadable
      const persisted = await getExecutionRunState(wsDir, run.runId);
      assert.equal(persisted.runId, run.runId);
    } finally {
      coordinator.dispose();
    }
  });
});

test('HTTP handler exposes /thoughtdag/api/phytory/execution/* with workspace track & run management', async () => {
  await withTempWorkspace({ initGit: false }, async (wsDir) => {
    const { spec } = await createLockedSpecWithSlices(wsDir, {
      slug: 'http-exec',
      sliceDefs: [
        { number: 1, title: 'HTTP 切片', deliverable: 'out.txt', blockedByNumbers: [], slicePattern: 'vertical' },
      ],
    });
    const ctx = {
      get(name) {
        if (name === 'workspaceRegistry') {
          return { get: (id) => (id === 'ws-http' ? { id: 'ws-http', path: wsDir } : undefined) };
        }
        return undefined;
      },
    };
    const { handler, dispose } = createPhytoryExecutionHandler(ctx, {
      mountPrefix: '/thoughtdag',
      platform: 'win32',
    });

    const invoke = async (method, path, body) => {
      const chunks = body ? [Buffer.from(JSON.stringify(body), 'utf8')] : [];
      const req = {
        method,
        url: path,
        headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' },
        async *[Symbol.asyncIterator]() {
          for (const c of chunks) yield c;
        },
      };
      let statusCode = 200;
      let raw = '';
      const res = {
        writeHead(code) { statusCode = code; },
        end(data) { raw = data ? String(data) : ''; },
      };
      await handler(req, res);
      return { statusCode, json: raw ? JSON.parse(raw) : null };
    };

    try {
      const listRes = await invoke('GET', `/thoughtdag/api/phytory/execution/runs?workspaceId=ws-http&specId=${spec.id}`);
      assert.equal(listRes.statusCode, 200);
      assert.equal(listRes.json.trackInfo.track, 'non-git-sandbox');
      assert.equal(listRes.json.trackInfo.windowsSandboxBoundary.showWarning, true);
    } finally {
      dispose();
    }
  });
});

test('startSpecExecution automatically triggers Brake 2 dual-axis review once all spec slices merge cleanly', async () => {
  await withTempWorkspace({ initGit: true }, async (wsDir) => {
    const { spec } = await createLockedSpecWithSlices(wsDir, {
      slug: 'auto-brake2-spec',
      sliceDefs: [
        { number: 1, title: '自动刹车2切片 A', deliverable: 'alpha.txt', blockedByNumbers: [], slicePattern: 'vertical' },
        { number: 2, title: '自动刹车2切片 B', deliverable: 'beta.txt', blockedByNumbers: [], slicePattern: 'vertical' },
      ],
    });

    const run = await startSpecExecution(wsDir, spec.id, {
      workspaceId: 'ws-auto-b2',
      sliceExecutor: async (ctx) => {
        const out = `${ctx.slice.id}.txt`;
        await writeFile(join(ctx.cwd, out), `verified ${ctx.slice.id}\n`, 'utf8');
        return {
          ok: true,
          codeChecks: [
            { id: 'seam-pass', name: '验证接缝测试', command: process.execPath, args: ['-e', 'process.exit(0)'] },
          ],
        };
      },
    });

    assert.equal(run.status, 'completed');
    assert.ok(run.brake2ReviewId, 'expected startSpecExecution to record brake2ReviewId after spec integration completes');
    assert.equal(run.brake2Status, 'pass');
    assert.equal(run.brakeStage, 'brake3');

    const persisted = await getExecutionRunState(wsDir, run.runId);
    assert.equal(persisted.brake2ReviewId, run.brake2ReviewId);
    assert.equal(persisted.brake2Status, 'pass');
    assert.equal(persisted.brakeStage, 'brake3');
  });
});
