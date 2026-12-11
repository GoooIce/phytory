import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { describe } from 'node:test';
import { promisify } from 'node:util';
import { createDraftSpec, confirmSpecVerificationSeamAndLock, commitTicketsTwoPhase } from './phytory-spec-tickets.mjs';
import { initPhytoryWorkspace, scanPhytoryTruth, updateWorkItem } from './phytory-store.mjs';
import {
  cleanupSpecExecutionRun,
  createPhytoryExecutionHandler,
  getExecutionRunState,
  listExecutionRuns,
  resolveSliceConflict,
  resumePausedSlice,
  rollbackNonGitSliceMerge,
  startSingleSliceExecution,
  startSpecExecution,
  triggerUserOnlySliceSkill,
} from './phytory-execution.mjs';
import { buildCleanGitEnv, createInMemoryHost, createWorkspaceCtx } from './test-host.mjs';

const execFileAsync = promisify(execFile);

const mockCommandExecFile = async (cmd, args) => {
  if (cmd === 'mock-check') {
    const code = Number(args?.[0] ?? 0);
    if (code === 0) return { stdout: 'ok\n', stderr: '' };
    const err = new Error(`mock-check exited with ${code}`);
    err.code = code;
    err.stderr = `exit ${code}`;
    throw err;
  }
  return execFileAsync(cmd, args);
};

// Models dsh's admission acknowledgement separately from the completed turn.
function sessionHost({ report, reason = { kind: 'completed' }, failAt, defer = false } = {}) {
  const listeners = new Map();
  const addListener = (name, listener) => {
    assert.ok(['session/event', 'agent/disposed', 'session/disposed'].includes(name), `unexpected event name: ${name}`);
    let set = listeners.get(name);
    if (!set) {
      set = new Set();
      listeners.set(name, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) listeners.delete(name);
    };
  };
  const listenerCount = () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0);
  const admitted = Promise.withResolvers();
  let finish;
  const calls = [];
  const ctx = {
    on(name, listener) {
      return addListener(name, listener);
    },
    sessionController: {
      async create(request) {
        calls.push(request);
        assert.ok(request.cwd);
        assert.equal(Object.hasOwn(request, 'workspaceId'), false, 'dsh rejects cwd plus workspaceId');
        if (failAt === 'create') throw new Error('create failed');
        return { sessionId: 'real-session' };
      },
      async prompt(request, signal) {
        assert.equal(request.sessionId, 'real-session');
        assert.equal(request.mode, 'queue');
        assert.ok(request.requestId);
        assert.ok(Array.isArray(request.content));
        signal.throwIfAborted();
        if (failAt === 'prompt') throw new Error('prompt failed');
        const emit = (type, data) => {
          for (const listener of listeners.get('session/event') ?? []) {
            listener({ id: 'real-session' }, { type, data });
          }
        };
        emit('turn/start', { turn: 1 });
        emit('user/message', { source: { kind: 'user', rpcId: request.requestId } });
        finish = () => {
          emit('assistant/message', { turn: 1, message: { content: [{ type: 'text', text: JSON.stringify(report) }] } });
          emit('turn/end', { turn: 1, reason });
        };
        admitted.resolve();
        if (!defer) finish();
        return { accepted: true };
      },
    },
  };
  const emitDisposed = (eventName, payload) => {
    for (const listener of listeners.get(eventName) ?? []) {
      listener(payload);
    }
  };
  return { ctx, admitted: admitted.promise, finish: () => finish(), emitDisposed, calls, listeners: { get size() { return listenerCount(); } } };
}

const commandReport = (exitCode = 0) => ({
  ok: true,
  codeChecks: [{ id: 'seam', command: process.execPath, args: ['-e', `process.exit(${exitCode})`] }],
});

const mockCommandReport = (exitCode = 0) => ({
  ok: true,
  codeChecks: [{ id: 'seam', command: 'mock-check', args: [String(exitCode)] }],
});

describe('phytory-execution', { concurrency: 2 }, () => {
test('F-C5: default executor creates an isolated cwd-only session and awaits its real turn and checks', async () => {
  await withTempWorkspace({}, async (wsDir) => {
    const { slices } = await createLockedSpecWithSlices(wsDir, {
      sliceDefs: [{ number: 1, title: '真实会话验证', blockedByNumbers: [] }],
    });
    const host = sessionHost({ report: commandReport(), defer: true });
    let settled = false;
    const pending = startSingleSliceExecution(wsDir, slices[0].id, {
      ctx: host.ctx, workspaceId: 'registered-parent', workspaceChecksEnabled: false,
    }).then((run) => { settled = true; return run; });
    // Old code rejects create's mutually exclusive arguments before admission.
    await Promise.race([host.admitted, pending]);
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
    assert.equal(settled, false, 'must wait for the accepted turn to finish');
    host.finish();
    const run = await pending;
    assert.equal(run.slices[slices[0].id].status, 'merged');
    assert.equal(run.slices[slices[0].id].sessionId, 'real-session');
    assert.equal(run.slices[slices[0].id].latestBrake1.checks[0].status, 'pass');
    assert.equal(host.calls.length, 1);
    assert.equal(host.listeners.size, 0);
  });
});

test('F-C5: missing session service fails closed instead of synthesizing success', async () => {
  await withTempWorkspace({}, async (wsDir) => {
    const { slices } = await createLockedSpecWithSlices(wsDir, {
      sliceDefs: [{ number: 1, title: '缺失会话', blockedByNumbers: [] }],
    });
    const run = await startSingleSliceExecution(wsDir, slices[0].id, { workspaceChecksEnabled: false });
    assert.equal(run.slices[slices[0].id].status, 'failed');
    assert.match(run.slices[slices[0].id].latestBrake1.summary, /sessionController|会话/);
  });
});

test('F-C5: failed sessions, invalid reports and failing executable checks never merge', async (t) => {
  const cases = [
    { failAt: 'create' },
    { failAt: 'prompt' },
    { reason: { kind: 'error', error: { message: 'model failed' } } },
    { reason: { kind: 'aborted', reason: { kind: 'user' } } },
    { report: { ok: false, error: 'implementation failed' } },
    { report: { ok: true } },
    { report: mockCommandReport(1), expectedStatus: 'paused' },
    { report: { ok: true, codeChecks: [{ id: 'seam', status: 'pass' }] } },
  ];
  await withTempWorkspace({}, async (wsDir) => {
    const { slices } = await createLockedSpecWithSlices(wsDir, {
      sliceDefs: cases.map((_, index) => ({ number: index + 1, title: `失败不能变绿 ${index + 1}`, blockedByNumbers: [] })),
    });
    for (const [index, entry] of cases.entries()) await t.test(`failure ${index + 1}`, async () => {
      const host = sessionHost({ report: mockCommandReport(), ...entry });
      const run = await startSingleSliceExecution(wsDir, slices[index].id, {
        ctx: host.ctx, workspaceChecksEnabled: false, execFileFn: mockCommandExecFile,
      });
      const state = run.slices[slices[index].id];
      assert.equal(state.status, entry.expectedStatus ?? 'failed');
      assert.equal(state.latestBrake1.passed, false);
      assert.equal(host.listeners.size, 0);
    });
  });
});

async function git(cwd, args) {
  return execFileAsync('git', args, { cwd, timeout: 10_000, env: buildCleanGitEnv() });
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
      draftKey: String(def.number),
      blockedByDraftKeys: (def.blockedByNumbers ?? []).map(String),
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

const passSeam = () => ({ ok: true, codeChecks: [{ id: 'seam', run: async () => ({ status: 'pass', summary: 'seam verified' }) }] });
const threeSlices = (chain = true) => [1, 2, 3].map((number) => ({
  number, title: `顺序切片 ${number}`, blockedByNumbers: chain && number > 1 ? [number - 1] : [],
}));

test('Sequential: chain and independent frontiers execute exactly once with at most one active slice', async (t) => {
  for (const chain of [true, false]) await t.test(chain ? 'dependency chain' : 'independent frontier', async () => {
    await withTempWorkspace({}, async (wsDir) => {
      const { spec, slices } = await createLockedSpecWithSlices(wsDir, { sliceDefs: threeSlices(chain) });
      const calls = [];
      const claimedBy = [];
      let active = 0;
      let maximum = 0;
      const run = await startSpecExecution(wsDir, spec.id, {
        autoTriggerBrake2: false,
        sliceExecutor: async ({ slice, dispatchMode }) => {
          active += 1;
          maximum = Math.max(maximum, active);
          calls.push({ id: slice.id, dispatchMode });
          const truth = await scanPhytoryTruth(wsDir);
          claimedBy.push(truth.workItems.find((item) => item.id === slice.id).claimedBy);
          await new Promise((resolveWait) => setTimeout(resolveWait, 10));
          active -= 1;
          return passSeam();
        },
      });
      assert.equal(run.status, 'completed');
      assert.deepEqual(calls.map((call) => call.id), chain ? slices.map((slice) => slice.id) : slices.map((slice) => slice.id).sort());
      assert.equal(run.concurrencyLimit, 1);
      assert.equal(maximum, 1);
      assert.ok(calls.every((call) => call.dispatchMode === 'top-level-fresh'));
      assert.ok(claimedBy.every((claim) => claim.startsWith('top-level:')));
      assert.ok(Object.values(run.slices).every((state) => state.status === 'merged'));
    });
  });
});

test('Sequential: non-Git successors can overwrite merged outputs and preserve rollback snapshots', async () => {
  await withTempWorkspace({}, async (wsDir) => {
    const { spec, slices } = await createLockedSpecWithSlices(wsDir, { sliceDefs: threeSlices() });
    let count = 0;
    const run = await startSpecExecution(wsDir, spec.id, {
      autoTriggerBrake2: false,
      sliceExecutor: async ({ cwd }) => {
        const previous = count ? await readFile(join(wsDir, 'result.txt'), 'utf8') : null;
        count += 1;
        await writeFile(join(cwd, 'result.txt'), `version ${count}`);
        return { ...passSeam(), declaredOutputs: [{ sandboxPath: 'result.txt', targetPath: 'result.txt',
          ...(previous ? { expectedBaseSha256: createHash('sha256').update(previous).digest('hex') } : {}),
        }] };
      },
    });
    assert.equal(run.status, 'completed');
    assert.equal(count, 3);
    assert.equal(await readFile(join(wsDir, 'result.txt'), 'utf8'), 'version 3');
    await rollbackNonGitSliceMerge(wsDir, run.runId, slices[2].id);
    assert.equal(await readFile(join(wsDir, 'result.txt'), 'utf8'), 'version 2');
  });
});

test('Sequential: external disk drift pauses the second slice and leaves the third queued', async () => {
  await withTempWorkspace({}, async (wsDir) => {
    const { spec, slices } = await createLockedSpecWithSlices(wsDir, { sliceDefs: threeSlices() });
    const calls = [];
    const run = await startSpecExecution(wsDir, spec.id, {
      sliceExecutor: async ({ slice, cwd }) => {
        calls.push(slice.id);
        if (slice.id === slices[0].id) return passSeam();
        await writeFile(join(wsDir, 'result.txt'), 'external edit');
        await writeFile(join(cwd, 'result.txt'), 'slice edit');
        return { ...passSeam(), declaredOutputs: [{ sandboxPath: 'result.txt', targetPath: 'result.txt',
          expectedBaseSha256: createHash('sha256').update('original').digest('hex'),
        }] };
      },
    });
    assert.deepEqual(calls, slices.slice(0, 2).map((slice) => slice.id));
    assert.equal(run.status, 'paused');
    assert.equal(run.slices[slices[0].id].status, 'merged');
    assert.equal(run.slices[slices[1].id].pauseReason, 'merge_conflict');
    assert.equal(run.slices[slices[1].id].conflictDetails[0].kind, 'disk_drift_conflict');
    assert.equal(run.slices[slices[2].id].status, 'queued');
    assert.equal(run.slices[slices[2].id].sandboxCwd, null);
    assert.equal(await readFile(join(wsDir, 'result.txt'), 'utf8'), 'external edit');
    const resolved = await resolveSliceConflict(wsDir, run.runId, slices[1].id, { action: 'top-level-session' });
    assert.equal(resolved.slices[slices[1].id].takeoverActive, true);
  });
});

test('Sequential: user-only gate preserves completed slices and requires an explicit click', async () => {
  await withTempWorkspace({}, async (wsDir) => {
    const defs = threeSlices();
    defs[1].boundSkill = 'paper-plot';
    const { spec, slices } = await createLockedSpecWithSlices(wsDir, { sliceDefs: defs });
    const calls = [];
    const run = await startSpecExecution(wsDir, spec.id, {
      sliceExecutor: async ({ slice }) => { calls.push(slice.id); return passSeam(); },
    });
    assert.deepEqual(calls, [slices[0].id]);
    assert.equal(run.status, 'paused');
    assert.equal(run.slices[slices[0].id].status, 'merged');
    assert.equal(run.slices[slices[1].id].pauseReason, 'awaiting_user_skill');
    assert.equal(run.slices[slices[1].id].manualStartReady, true);
    assert.equal(run.slices[slices[2].id].status, 'queued');
    await assert.rejects(() => triggerUserOnlySliceSkill(wsDir, run.runId, slices[1].id, { userConfirmed: false }), /人工点击/);
    const clicked = await triggerUserOnlySliceSkill(wsDir, run.runId, slices[1].id, {
      userConfirmed: true, sliceExecutor: async () => passSeam(),
    });
    assert.equal(clicked.slices[slices[0].id].status, 'merged');
    assert.equal(clicked.slices[slices[1].id].status, 'merged');
  });
});

test('Sequential: all three merged dependencies trigger Brake 2 exactly once for the spec', async () => {
  await withTempWorkspace({}, async (wsDir) => {
    const { spec } = await createLockedSpecWithSlices(wsDir, { sliceDefs: threeSlices() });
    const reviews = [];
    const run = await startSpecExecution(wsDir, spec.id, {
      sliceExecutor: async () => passSeam(),
      brake2Runner: async (_root, options) => {
        const persisted = await getExecutionRunState(wsDir, options.runId);
        assert.equal(Object.values(persisted.slices).filter((state) => state.status === 'merged').length, 3);
        reviews.push(options);
        return { reviewId: 'review-sequential', status: 'pass', brakeStage: 'brake3' };
      },
    });
    assert.equal(reviews.length, 1);
    assert.equal(reviews[0].targetKind, 'spec');
    assert.equal(reviews[0].targetId, spec.id);
    assert.equal(run.entrypoint, 'implement-spec');
    assert.equal(run.brake2ReviewId, 'review-sequential');
  });
});

test('Legacy run JSON remains readable without rewriting persisted fields', async () => {
  await withTempWorkspace({}, async (wsDir) => {
    const raw = await readFile(new URL('../../fixtures/phytory-execution-legacy-run.json', import.meta.url), 'utf8');
    const legacy = JSON.parse(raw);
    const dir = join(wsDir, '.phytory/runtime/runs', legacy.runId);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'state.json'), raw);
    assert.deepEqual(await getExecutionRunState(wsDir, legacy.runId), legacy);
    assert.deepEqual(await listExecutionRuns(wsDir), [legacy]);
    assert.equal(await readFile(join(dir, 'state.json'), 'utf8'), raw);
  });
});

test('Git spec keeps the base branch intact and starts each isolated worktree from the latest integration branch', async () => {
  await withTempWorkspace({ initGit: true }, async (wsDir) => {
    const { spec, slices } = await createLockedSpecWithSlices(wsDir, { slug: 'git-track', sliceDefs: threeSlices() });
    const observed = [];
    let count = 0;
    const run = await startSpecExecution(wsDir, spec.id, {
      workspaceId: 'ws-git', autoTriggerBrake2: false,
      sliceExecutor: async ({ cwd, parentWorkspaceRoot, dispatchMode }) => {
        observed.push({ cwd, dispatchMode, copied: existsSync(join(cwd, 'raw-data/huge-seq.bin')),
          parentReadable: existsSync(join(parentWorkspaceRoot, 'raw-data/huge-seq.bin')) });
        if (count) assert.equal(await readFile(join(cwd, 'module.txt'), 'utf8'), 'version ' + count);
        count += 1;
        await writeFile(join(cwd, 'module.txt'), 'version ' + count);
        return passSeam();
      },
    });
    assert.equal(run.status, 'completed');
    assert.equal(run.integrationBranch, 'phytory/spec-git-track');
    assert.equal(run.baseBranch, 'main');
    assert.equal(count, 3);
    for (const item of observed) {
      assert.notEqual(item.cwd, wsDir);
      assert.equal(item.copied, false);
      assert.equal(item.parentReadable, true);
      assert.equal(item.dispatchMode, 'top-level-fresh');
    }
    assert.ok(slices.every((slice) => run.slices[slice.id].mergedCommit));
    const { stdout } = await git(wsDir, ['show', 'phytory/spec-git-track:module.txt']);
    assert.equal(stdout, 'version 3');
    const { stdout: mainFiles } = await git(wsDir, ['ls-tree', '-r', '--name-only', 'main']);
    assert.doesNotMatch(mainFiles, /module.txt/);
    const cleaned = await cleanupSpecExecutionRun(wsDir, run.runId);
    assert.equal(cleaned.status, 'cleaned_up');
    assert.ok(observed.every((item) => !existsSync(item.cwd)));
    const { stdout: branch } = await git(wsDir, ['rev-parse', '--verify', run.integrationBranch]);
    assert.ok(branch.trim());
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
        return passSeam();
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
        return passSeam();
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
        { number: 2, title: '无 Git 后续切片 B1', deliverable: 'results/shared.csv', blockedByNumbers: [], slicePattern: 'vertical', sliceProfile: 'research' },
        { number: 3, title: '无 Git 后续切片 B2', deliverable: 'results/shared.csv', blockedByNumbers: [], slicePattern: 'vertical', sliceProfile: 'research' },
      ],
    });

    const run = await startSpecExecution(wsDir, spec.id, {
      workspaceId: 'ws-nongit',
      platform: 'win32',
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

        // Sequential slices may both write results/shared.csv.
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

    assert.ok(Object.values(run.slices).every((state) => state.status === 'merged'));
  });
});

test('Git merge conflict on the second slice stops the spec and retains resolution actions', async () => {
  await withTempWorkspace({ initGit: true }, async (wsDir) => {
    const { spec, slices } = await createLockedSpecWithSlices(wsDir, { slug: 'git-conflict', sliceDefs: threeSlices() });
    const calls = [];
    const run = await startSpecExecution(wsDir, spec.id, {
      sliceExecutor: async ({ slice, cwd }) => {
        calls.push(slice.id);
        if (slice.id === slices[1].id) {
          // Simulate an external writer advancing integration after this slice branched.
          const other = join(wsDir, '.phytory/runtime/external-writer');
          await git(wsDir, ['worktree', 'add', other, 'phytory/spec-git-conflict']);
          try {
            await writeFile(join(other, 'shared.txt'), 'external change\n');
            await git(other, ['add', 'shared.txt']);
            await git(other, ['commit', '-m', 'external integration change']);
          } finally {
            await git(wsDir, ['worktree', 'remove', '--force', other]);
          }
          await writeFile(join(cwd, 'shared.txt'), 'slice change\n');
        }
        return passSeam();
      },
    });
    assert.deepEqual(calls, slices.slice(0, 2).map((slice) => slice.id));
    assert.equal(run.status, 'paused');
    const conflicted = run.slices[slices[1].id];
    assert.equal(conflicted.pauseReason, 'merge_conflict');
    assert.deepEqual(conflicted.conflictFiles, ['shared.txt']);
    assert.deepEqual(conflicted.conflictResolutionOptions, ['top-level-session', 'external-editor-reverify', 'rerun']);
    assert.equal(run.slices[slices[2].id].status, 'queued');
    assert.equal(run.slices[slices[2].id].worktreePath, null);
    const resolved = await resolveSliceConflict(wsDir, run.runId, slices[1].id, { action: 'top-level-session' });
    assert.equal(resolved.slices[slices[1].id].takeoverActive, true);
  });
});

test('Sequential: a two-round Brake 1 fuse or unexpected block stops later slices', async (t) => {
  for (const kind of ['fuse', 'unexpected', 'failure']) await t.test(kind, async () => {
    await withTempWorkspace({}, async (wsDir) => {
      const { spec, slices } = await createLockedSpecWithSlices(wsDir, { sliceDefs: threeSlices() });
      const attempts = [];
      const run = await startSpecExecution(wsDir, spec.id, {
        sliceExecutor: async ({ slice, attempt }) => {
          attempts.push([slice.id, attempt]);
          if (kind === 'unexpected') return { unexpectedBlock: true, blockReason: '需要人工提供实验参数' };
          if (kind === 'failure') return { ok: false, error: 'execution failed' };
          return { ok: true, codeChecks: [{ id: 'seam', run: async () => ({ status: 'fail', summary: 'seam failed' }) }] };
        },
      });
      const first = run.slices[slices[0].id];
      assert.equal(run.status, 'paused');
      assert.equal(first.status, kind === 'failure' ? 'failed' : 'paused');
      assert.equal(run.slices[slices[1].id].status, 'queued');
      assert.equal(run.slices[slices[2].id].status, 'queued');
      assert.equal(attempts.length, kind === 'fuse' ? 2 : 1);
      if (kind === 'fuse') {
        assert.deepEqual(attempts.map((entry) => entry[1]), [1, 2]);
        assert.equal(first.latestBrake1.fused, true);
        assert.match(first.latestBrake1.failureLogs.join('\n'), /seam failed/);
      } else if (kind === 'unexpected') {
        assert.equal(first.pauseReason, 'unexpected_block');
        assert.equal(first.takeoverActive, true);
        assert.equal(first.dispatchMode, 'top-level-fresh');
        // A pre-Tier2-C paused run still resumes in a new top-level session.
        const legacy = await getExecutionRunState(wsDir, run.runId);
        legacy.slices[first.sliceId].dispatchMode = 'afk-subagent';
        await writeFile(join(wsDir, '.phytory/runtime/runs', run.runId, 'state.json'), JSON.stringify(legacy));
        const resumed = await resumePausedSlice(wsDir, run.runId, first.sliceId, {
          sliceExecutor: async () => passSeam(),
        });
        assert.equal(resumed.slices[first.sliceId].status, 'merged');
        assert.equal(resumed.slices[first.sliceId].dispatchMode, 'top-level-fresh');
      }
    });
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
    const ctx = createWorkspaceCtx(['ws-http', wsDir]);
    const { handler, dispose } = createPhytoryExecutionHandler(ctx, {
      mountPrefix: '/thoughtdag',
      platform: 'win32',
    });
    const host = createInMemoryHost(handler, { dispose });

    try {
      const listRes = await host.get(`/thoughtdag/api/phytory/execution/runs?workspaceId=ws-http&specId=${spec.id}`);
      assert.equal(listRes.status, 200);
      assert.equal(listRes.json.trackInfo.track, 'non-git-sandbox');
      assert.equal(listRes.json.trackInfo.windowsSandboxBoundary.showWarning, true);
    } finally {
      await host.close();
    }
  });
});

test('startSpecExecution automatically triggers Brake 2 dual-axis review once all spec slices merge cleanly', async () => {
  await withTempWorkspace({ initGit: false }, async (wsDir) => {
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
        return passSeam();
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

test('F-C5: defaultProductionSliceExecutor exits immediately on agent/disposed, session/disposed, or configurable timeout', async (t) => {
  const modes = [
    { name: 'agent/disposed', trigger: (host) => host.emitDisposed('agent/disposed', { agent: { session: { id: 'real-session' } } }), pattern: /agent\/disposed|销毁/ },
    { name: 'session/disposed', trigger: (host) => host.emitDisposed('session/disposed', { id: 'real-session' }), pattern: /session\/disposed|销毁/ },
    { name: 'configurable timeout', trigger: null, timeoutMs: 40, pattern: /timeout/i },
  ];
  await withTempWorkspace({}, async (wsDir) => {
    const { slices } = await createLockedSpecWithSlices(wsDir, {
      sliceDefs: modes.map((_, index) => ({ number: index + 1, title: `早退超时测试 ${index + 1}`, blockedByNumbers: [] })),
    });
    for (const [index, mode] of modes.entries()) await t.test(mode.name, async () => {
      const host = sessionHost({ report: mockCommandReport(), defer: true });
      const pending = startSingleSliceExecution(wsDir, slices[index].id, {
        ctx: host.ctx,
        workspaceChecksEnabled: false,
        execFileFn: mockCommandExecFile,
        sessionTimeoutMs: mode.timeoutMs ?? 5_000,
      });
      await host.admitted;
      if (mode.trigger) mode.trigger(host);
      const startedAt = Date.now();
      const run = await pending;
      const elapsed = Date.now() - startedAt;
      assert.ok(elapsed < 2_000, `expected early failure, took ${elapsed}ms`);
      const state = run.slices[slices[index].id];
      assert.equal(state.status, 'failed');
      assert.match(state.latestBrake1.summary, mode.pattern);
      assert.equal(host.listeners.size, 0);
    });
  });
});

test('Sequential: triggering first user-only slice continues remaining frontier and triggers Brake 2 once all merge', async () => {
  await withTempWorkspace({}, async (wsDir) => {
    const defs = threeSlices();
    defs[0].boundSkill = 'paper-plot';
    const { spec, slices } = await createLockedSpecWithSlices(wsDir, { slug: 'resume-user-only', sliceDefs: defs });
    const initial = await startSpecExecution(wsDir, spec.id, {
      sliceExecutor: async () => passSeam(),
    });
    assert.equal(initial.status, 'paused');
    assert.equal(initial.slices[slices[0].id].pauseReason, 'awaiting_user_skill');
    assert.equal(initial.slices[slices[1].id].status, 'queued');
    assert.equal(initial.slices[slices[2].id].status, 'queued');

    const executed = [];
    const brake2Calls = [];
    const completed = await triggerUserOnlySliceSkill(wsDir, initial.runId, slices[0].id, {
      userConfirmed: true,
      sliceExecutor: async ({ slice }) => {
        executed.push(slice.id);
        return passSeam();
      },
      brake2Runner: async (_ws, opts) => {
        brake2Calls.push(opts);
        return { reviewId: 'review-after-user-only', status: 'pass', brakeStage: 'brake3' };
      },
    });
    assert.deepEqual(executed, slices.map((s) => s.id));
    assert.equal(completed.status, 'completed');
    assert.ok(slices.every((s) => completed.slices[s.id].status === 'merged'));
    assert.equal(brake2Calls.length, 1);
    assert.equal(brake2Calls[0].targetKind, 'spec');
    assert.equal(brake2Calls[0].targetId, spec.id);
    assert.equal(completed.brake2ReviewId, 'review-after-user-only');
    assert.equal(completed.brakeStage, 'brake3');
  });
});

test('Sequential: resuming fused or resolving conflict on final slice merges remaining frontier and triggers Brake 2', async (t) => {
  await t.test('resumePausedSlice after Brake 1 fuse on last slice triggers Brake 2', async () => {
    await withTempWorkspace({}, async (wsDir) => {
      const { spec, slices } = await createLockedSpecWithSlices(wsDir, { slug: 'resume-last-fuse', sliceDefs: threeSlices().slice(0, 2) });
      const initial = await startSpecExecution(wsDir, spec.id, {
        sliceExecutor: async ({ slice }) => (
          slice.id === slices[0].id
            ? passSeam()
            : { ok: true, codeChecks: [{ id: 'seam', run: async () => ({ status: 'fail', summary: 'last slice red' }) }] }
        ),
      });
      assert.equal(initial.status, 'paused');
      assert.equal(initial.slices[slices[0].id].status, 'merged');
      assert.equal(initial.slices[slices[1].id].pauseReason, 'retry_fuse');
      assert.equal(initial.brake2ReviewId, null);

      const brake2Calls = [];
      const resumed = await resumePausedSlice(wsDir, initial.runId, slices[1].id, {
        sliceExecutor: async () => passSeam(),
        brake2Runner: async (_ws, opts) => {
          brake2Calls.push(opts);
          return { reviewId: 'review-after-fuse-resume', status: 'pass', brakeStage: 'brake3' };
        },
      });
      assert.equal(resumed.status, 'completed');
      assert.equal(resumed.slices[slices[1].id].status, 'merged');
      assert.equal(brake2Calls.length, 1);
      assert.equal(resumed.brake2ReviewId, 'review-after-fuse-resume');
      assert.equal(resumed.brakeStage, 'brake3');
    });
  });

  await t.test('resolveSliceConflict external-editor-reverify fails closed without real checks and triggers Brake 2 when real checks pass', async () => {
    await withTempWorkspace({ initGit: false }, async (wsDir) => {
      const { spec, slices } = await createLockedSpecWithSlices(wsDir, { slug: 'conflict-reverify', sliceDefs: threeSlices().slice(0, 2) });
      const initial = await startSpecExecution(wsDir, spec.id, {
        sliceExecutor: async ({ slice, cwd }) => {
          if (slice.id === slices[0].id) return passSeam();
          await writeFile(join(wsDir, 'shared.txt'), 'external edit', 'utf8');
          await writeFile(join(cwd, 'shared.txt'), 'slice edit', 'utf8');
          return {
            ...passSeam(),
            declaredOutputs: [{
              sandboxPath: 'shared.txt',
              targetPath: 'shared.txt',
              expectedBaseSha256: createHash('sha256').update('stale-base').digest('hex'),
            }],
          };
        },
      });
      assert.equal(initial.status, 'paused');
      assert.equal(initial.slices[slices[1].id].pauseReason, 'merge_conflict');

      // Negative case: missing real executable checks must fail closed (never synthesize pass).
      await assert.rejects(
        () => resolveSliceConflict(wsDir, initial.runId, slices[1].id, { action: 'external-editor-reverify' }),
        /可执行|检查|验证执行器/,
      );
      await assert.rejects(
        () => resolveSliceConflict(wsDir, initial.runId, slices[1].id, {
          action: 'external-editor-reverify',
          codeChecks: [{ id: 'fake', status: 'pass' }],
        }),
        /可执行|检查|验证执行器/,
      );
      const stillPaused = await getExecutionRunState(wsDir, initial.runId);
      assert.equal(stillPaused.slices[slices[1].id].status, 'paused');

      // Positive case: real executable command + refreshed expectedBaseSha256 passes Brake 1, merges, and triggers Brake 2.
      const currentDisk = await readFile(join(wsDir, 'shared.txt'), 'utf8');
      const brake2Calls = [];
      const reverified = await resolveSliceConflict(wsDir, initial.runId, slices[1].id, {
        action: 'external-editor-reverify',
        codeChecks: [{ id: 'real-check', command: 'mock-check', args: ['0'] }],
        execFileFn: mockCommandExecFile,
        declaredOutputs: [{
          sandboxPath: 'shared.txt',
          targetPath: 'shared.txt',
          expectedBaseSha256: createHash('sha256').update(currentDisk).digest('hex'),
        }],
        brake2Runner: async (_ws, opts) => {
          brake2Calls.push(opts);
          return { reviewId: 'review-after-conflict', status: 'pass', brakeStage: 'brake3' };
        },
      });
      assert.equal(reverified.status, 'completed');
      assert.equal(reverified.slices[slices[1].id].status, 'merged');
      assert.equal(brake2Calls.length, 1);
      assert.equal(reverified.brake2ReviewId, 'review-after-conflict');
      assert.equal(reverified.brakeStage, 'brake3');
    });
  });
});

test('Q14=A: HTTP execution start routes enforce optional expectedEtag with 409 ETAG_CONFLICT on mismatch', async () => {
  await withTempWorkspace({ initGit: false }, async (wsDir) => {
    const { spec, slices } = await createLockedSpecWithSlices(wsDir, {
      slug: 'http-etag-exec',
      sliceDefs: [
        { number: 1, title: 'ETag 切片', deliverable: 'out.txt', blockedByNumbers: [], slicePattern: 'vertical' },
      ],
    });
    const ctx = createWorkspaceCtx(['ws-exec-etag', wsDir]);
    const { handler, dispose } = createPhytoryExecutionHandler(ctx, { mountPrefix: '/thoughtdag' });
    const host = createInMemoryHost(handler, { dispose });

    try {
      const truth = await scanPhytoryTruth(wsDir);
      const currentSpec = truth.workItems.find((item) => item.id === spec.id);
      const currentSlice = truth.workItems.find((item) => item.id === slices[0].id);

      const staleSpecRes = await host.post(`/thoughtdag/api/phytory/execution/spec/${spec.id}/start`, {
        workspaceId: 'ws-exec-etag',
        expectedEtag: 'stale-spec-etag',
      });
      assert.equal(staleSpecRes.status, 409);
      assert.equal(staleSpecRes.json.code, 'ETAG_CONFLICT');
      assert.equal(staleSpecRes.json.diskEtag, currentSpec.etag);

      const staleSliceRes = await host.post(`/thoughtdag/api/phytory/execution/slice/${slices[0].id}/start`, {
        workspaceId: 'ws-exec-etag',
        expectedEtag: 'stale-slice-etag',
      });
      assert.equal(staleSliceRes.status, 409);
      assert.equal(staleSliceRes.json.code, 'ETAG_CONFLICT');
      assert.equal(staleSliceRes.json.diskEtag, currentSlice.etag);
    } finally {
      await host.close();
    }
  });
});
});
