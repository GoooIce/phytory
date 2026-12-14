import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildStagePlan,
  discoverTestFiles,
  parseVerifyArgs,
  resolveDshNodeModules,
  resolveFormaBin,
  resolvePythonBin,
  resolveStageParallelism,
  resolveTestConcurrency,
  runStagePlan,
  VERIFY_TIERS,
} from './verify.mjs';

test('resolveTestConcurrency and resolveStageParallelism adapt to CPU count and honor env overrides', () => {
  assert.equal(resolveTestConcurrency({ env: {}, cpuCount: 2 }), 2);
  assert.equal(resolveTestConcurrency({ env: {}, cpuCount: 4 }), 2);
  assert.equal(resolveTestConcurrency({ env: {}, cpuCount: 8 }), 6);
  assert.equal(resolveTestConcurrency({ env: {}, cpuCount: 18 }), 16);
  assert.equal(resolveTestConcurrency({ env: { PHYTORY_TEST_CONCURRENCY: '7' }, cpuCount: 18 }), 7);
  assert.equal(resolveTestConcurrency({ env: { PHYTORY_TEST_CONCURRENCY: 'invalid' }, cpuCount: 12 }), 10);

  assert.equal(resolveStageParallelism({ env: {}, cpuCount: 4, stageCount: 9 }), 2);
  assert.equal(resolveStageParallelism({ env: {}, cpuCount: 18, stageCount: 9 }), 9);
  assert.equal(resolveStageParallelism({ env: { PHYTORY_STAGE_PARALLELISM: '3' }, cpuCount: 18, stageCount: 9 }), 3);
});

test('resolvePythonBin prefers PHYTORY_PYTHON_BIN, then local .venv, then shared main-worktree .venv', () => {
  assert.equal(
    resolvePythonBin({ repoRoot: '/repo', env: { PHYTORY_PYTHON_BIN: '/custom/python' } }),
    '/custom/python',
  );
  assert.equal(
    resolvePythonBin({
      repoRoot: '/repo',
      env: {},
      existsSyncFn: (p) => p === '/repo/.venv/bin/python',
    }),
    '/repo/.venv/bin/python',
  );
  assert.equal(
    resolvePythonBin({
      repoRoot: '/repo-wt',
      env: {},
      existsSyncFn: (p) => p === '/main-repo/.venv/bin/python',
      execGitFn: () => '/main-repo/.git',
    }),
    '/main-repo/.venv/bin/python',
  );
  assert.equal(
    resolvePythonBin({
      repoRoot: '/repo',
      env: {},
      platform: 'win32',
      existsSyncFn: (p) => p === join('/repo', '.venv', 'Scripts', 'python.exe'),
      execGitFn: () => null,
    }),
    join('/repo', '.venv', 'Scripts', 'python.exe'),
  );
});

test('resolveDshNodeModules prefers PHYTORY_DSH_NODE_MODULES, then local .build/dsh-runtime, then main-worktree shared copy', () => {
  assert.equal(
    resolveDshNodeModules({ repoRoot: '/repo', env: { PHYTORY_DSH_NODE_MODULES: '/custom/dsh/node_modules' } }),
    '/custom/dsh/node_modules',
  );
  assert.equal(
    resolveDshNodeModules({
      repoRoot: '/repo',
      env: {},
      existsSyncFn: (p) => p === '/repo/.build/dsh-runtime/node_modules',
    }),
    '/repo/.build/dsh-runtime/node_modules',
  );
  assert.equal(
    resolveDshNodeModules({
      repoRoot: '/repo-wt',
      env: {},
      existsSyncFn: (p) => p === '/main-repo/.build/dsh-runtime/node_modules',
      execGitFn: () => '/main-repo/.git',
    }),
    '/main-repo/.build/dsh-runtime/node_modules',
  );
  assert.equal(
    resolveDshNodeModules({
      repoRoot: '/repo',
      env: {},
      existsSyncFn: () => false,
      execGitFn: () => { throw new Error('no git'); },
    }),
    null,
  );
});

test('resolveFormaBin prefers PHYTORY_FORMA_BIN, then local .build/runtime/forma, then main-worktree copy, and returns null when absent', () => {
  assert.equal(
    resolveFormaBin({ repoRoot: '/repo', env: { PHYTORY_FORMA_BIN: '/custom/forma' } }),
    '/custom/forma',
  );
  assert.equal(
    resolveFormaBin({
      repoRoot: '/repo',
      env: {},
      platform: 'darwin',
      existsSyncFn: (p) => p === '/repo/.build/runtime/forma/forma',
    }),
    '/repo/.build/runtime/forma/forma',
  );
  assert.equal(
    resolveFormaBin({
      repoRoot: '/repo',
      env: {},
      platform: 'win32',
      existsSyncFn: (p) => p === '/repo/.build/runtime/forma/forma.exe',
    }),
    '/repo/.build/runtime/forma/forma.exe',
  );
  assert.equal(
    resolveFormaBin({
      repoRoot: '/repo-wt',
      env: {},
      platform: 'darwin',
      existsSyncFn: (p) => p === '/main-repo/.build/runtime/forma/forma',
      execGitFn: () => '/main-repo/.git',
    }),
    '/main-repo/.build/runtime/forma/forma',
  );
  assert.equal(
    resolveFormaBin({
      repoRoot: '/repo',
      env: {},
      platform: 'linux',
      existsSyncFn: () => false,
      execGitFn: () => { throw new Error('no git'); },
    }),
    null,
  );
});

test('discoverTestFiles finds only sorted *.test.mjs entries directly under the target directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'phytory-verify-discover-'));
  try {
    writeFileSync(join(dir, 'b.test.mjs'), '');
    writeFileSync(join(dir, 'a.test.mjs'), '');
    writeFileSync(join(dir, 'helper.mjs'), '');
    assert.deepEqual(discoverTestFiles(dir), [join(dir, 'a.test.mjs'), join(dir, 'b.test.mjs')]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildStagePlan wires fast, full, and live tiers with PHYTORY_PYTHON_BIN propagated to dsh and desktop', () => {
  const fullPlan = buildStagePlan({
    mode: 'full',
    catalogOptions: {
      repoRoot: '/repo',
      env: {},
      cpuCount: 12,
      pythonBin: '/repo/.venv/bin/python',
      discoverFn: (dir) => [`${dir}/sample.test.mjs`],
    },
  });
  assert.deepEqual(fullPlan.map((s) => s.name), VERIFY_TIERS.full);

  const complianceStage = fullPlan.find((s) => s.name === 'check-compliance');
  const dshStage = fullPlan.find((s) => s.name === 'check-dsh');
  const protocolsStage = fullPlan.find((s) => s.name === 'check-protocols');
  const desktopStage = fullPlan.find((s) => s.name === 'check-desktop');
  const wbTestStage = fullPlan.find((s) => s.name === 'workbench-test');
  assert.ok(complianceStage.steps.some((step) => step.args.includes('scripts/check_graph_write_seam.mjs')));
  assert.ok(protocolsStage.steps[0].args.includes('/repo/packages/workbench-protocols/tests/sample.test.mjs'));
  assert.deepEqual(dshStage.steps[0].args, ['workbench/scripts/build_dsh_client.mjs', '--check']);
  assert.equal(dshStage.steps[0].env.PHYTORY_PYTHON_BIN, '/repo/.venv/bin/python');
  assert.equal(dshStage.steps[1].env.PHYTORY_PYTHON_BIN, '/repo/.venv/bin/python');
  assert.equal(desktopStage.steps[0].env.PHYTORY_PYTHON_BIN, '/repo/.venv/bin/python');
  assert.ok(wbTestStage.steps[0].args.includes('--import'));
  assert.ok(wbTestStage.steps[0].args.includes('./src/lib/register-tsx-loader.mjs'));

  const fastPlan = buildStagePlan({
    mode: 'fast',
    catalogOptions: { repoRoot: '/repo', env: {}, pythonBin: '/repo/.venv/bin/python', discoverFn: () => [] },
  });
  assert.deepEqual(fastPlan.map((s) => s.name), VERIFY_TIERS.fast);

  const livePlan = buildStagePlan({
    mode: 'live',
    catalogOptions: {
      repoRoot: '/repo',
      env: {},
      pythonBin: '/repo/.venv/bin/python',
      dshNodeModules: '/main-repo/.build/dsh-runtime/node_modules',
      formaBin: '/main-repo/.build/runtime/forma/forma',
      discoverFn: () => [],
    },
  });
  assert.deepEqual(livePlan.map((s) => s.name), VERIFY_TIERS.live);
  assert.equal(livePlan[0].steps[0].env.PHYTORY_DSH_NODE_MODULES, '/main-repo/.build/dsh-runtime/node_modules');
  assert.equal(livePlan[0].steps[0].env.PHYTORY_FORMA_BIN, '/main-repo/.build/runtime/forma/forma');

  const noFormaPlan = buildStagePlan({
    mode: 'fast',
    catalogOptions: {
      repoRoot: '/repo',
      env: {},
      pythonBin: '/repo/.venv/bin/python',
      formaBin: null,
      discoverFn: () => [],
    },
  });
  assert.equal('PHYTORY_FORMA_BIN' in noFormaPlan[0].steps[0].env, false);
});

test('runStagePlan runs stages in parallel, stops a failing stage early, and aggregates status cleanly', async () => {
  const plan = [
    { name: 'ok-stage', steps: [{ command: 'a' }, { command: 'b' }] },
    { name: 'fail-stage', steps: [{ command: 'fail-step' }, { command: 'never-run' }] },
  ];
  const executed = [];
  const summary = await runStagePlan(plan, {
    parallel: true,
    runStep: async (step) => {
      executed.push(step.command);
      if (step.command === 'fail-step') {
        return { ok: false, code: 2, durationMs: 1, stdout: '', stderr: 'boom' };
      }
      return { ok: true, code: 0, durationMs: 1, stdout: 'ok', stderr: '' };
    },
  });

  assert.equal(summary.ok, false);
  assert.equal(executed.includes('never-run'), false);
  assert.equal(summary.results.find((r) => r.name === 'ok-stage')?.ok, true);
  assert.equal(summary.results.find((r) => r.name === 'fail-stage')?.code, 2);
});

test('parseVerifyArgs parses tier, --stage, --serial, --json, and rejects unknown flags', () => {
  assert.deepEqual(parseVerifyArgs(['fast', '--json']), {
    mode: 'fast', stages: null, serial: false, quiet: false, json: true,
  });
  assert.deepEqual(parseVerifyArgs(['--stage', 'check-dsh', '--stage=check-desktop', '--serial']), {
    mode: 'full', stages: ['check-dsh', 'check-desktop'], serial: true, quiet: false, json: false,
  });
  assert.throws(() => parseVerifyArgs(['--bogus']), /Unknown flag/);
});
