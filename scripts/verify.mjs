#!/usr/bin/env node
/**
 * Unified verification orchestration module for Phytory (shared by Makefile,
 * `.githooks/pre-push`, and `.github/workflows/ci.yml`).
 *
 * Eliminates command/file-list drift, propagates `PHYTORY_PYTHON_BIN` consistently
 * to both `dsh` and `desktop` suites, scales `--test-concurrency` to available CPU
 * cores, and runs independent verification stages in parallel across three tiers:
 *   - `fast`: compliance + protocols + desktop unit + ruff + tsc typecheck
 *   - `full`: all 9 independent verification/build stages in parallel
 *   - `live`: explicit real-runtime integration smoke tests (Electron / FastAPI)
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = resolve(__dirname, '..');

export function resolveTestConcurrency({
  env = process.env,
  cpuCount = availableParallelism(),
  cap = 16,
} = {}) {
  const raw = env.PHYTORY_TEST_CONCURRENCY;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (Number.isInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  const normalizedCpu = Number.isInteger(cpuCount) && cpuCount > 0 ? cpuCount : 4;
  return Math.max(2, Math.min(cap, Math.max(1, normalizedCpu - 2)));
}

export function resolveStageParallelism({
  env = process.env,
  cpuCount = availableParallelism(),
  stageCount = 1,
} = {}) {
  const raw = env.PHYTORY_STAGE_PARALLELISM;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (Number.isInteger(parsed) && parsed > 0) {
      return Math.min(stageCount, parsed);
    }
  }
  const normalizedCpu = Number.isInteger(cpuCount) && cpuCount > 0 ? cpuCount : 4;
  return Math.max(1, Math.min(stageCount, Math.max(2, Math.floor(normalizedCpu / 2))));
}

export function resolvePythonBin({
  repoRoot = DEFAULT_REPO_ROOT,
  env = process.env,
  existsSyncFn = existsSync,
  execGitFn = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(),
} = {}) {
  if (typeof env.PHYTORY_PYTHON_BIN === 'string' && env.PHYTORY_PYTHON_BIN.trim() !== '') {
    return resolve(env.PHYTORY_PYTHON_BIN.trim());
  }
  if (typeof env.PYTHON === 'string' && env.PYTHON.trim() !== '') {
    return resolve(repoRoot, env.PYTHON.trim());
  }
  const localVenv = join(repoRoot, '.venv', 'bin', 'python');
  if (existsSyncFn(localVenv)) return localVenv;

  try {
    const commonDir = execGitFn(['rev-parse', '--git-common-dir'], repoRoot);
    if (commonDir) {
      const mainWorktree = resolve(repoRoot, commonDir, '..');
      const sharedVenv = join(mainWorktree, '.venv', 'bin', 'python');
      if (existsSyncFn(sharedVenv)) return sharedVenv;
    }
  } catch {
    /* non-git directory or git unavailable */
  }
  return 'python3';
}

export function resolveDshNodeModules({
  repoRoot = DEFAULT_REPO_ROOT,
  env = process.env,
  existsSyncFn = existsSync,
  execGitFn = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(),
} = {}) {
  if (typeof env.PHYTORY_DSH_NODE_MODULES === 'string' && env.PHYTORY_DSH_NODE_MODULES.trim() !== '') {
    return resolve(env.PHYTORY_DSH_NODE_MODULES.trim());
  }
  const localDir = join(repoRoot, '.build', 'dsh-runtime', 'node_modules');
  if (existsSyncFn(localDir)) return localDir;

  try {
    const commonDir = execGitFn(['rev-parse', '--git-common-dir'], repoRoot);
    if (commonDir) {
      const mainWorktree = resolve(repoRoot, commonDir, '..');
      const sharedDir = join(mainWorktree, '.build', 'dsh-runtime', 'node_modules');
      if (existsSyncFn(sharedDir)) return sharedDir;
    }
  } catch {
    /* non-git directory or git unavailable */
  }
  return null;
}

export function resolveFormaBin({
  repoRoot = DEFAULT_REPO_ROOT,
  env = process.env,
  platform = process.platform,
  existsSyncFn = existsSync,
  execGitFn = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(),
} = {}) {
  if (typeof env.PHYTORY_FORMA_BIN === 'string' && env.PHYTORY_FORMA_BIN.trim() !== '') {
    return resolve(env.PHYTORY_FORMA_BIN.trim());
  }
  const exeName = platform === 'win32' ? 'forma.exe' : 'forma';
  const localBin = join(repoRoot, '.build', 'runtime', 'forma', exeName);
  if (existsSyncFn(localBin)) return localBin;

  try {
    const commonDir = execGitFn(['rev-parse', '--git-common-dir'], repoRoot);
    if (commonDir) {
      const mainWorktree = resolve(repoRoot, commonDir, '..');
      const sharedBin = join(mainWorktree, '.build', 'runtime', 'forma', exeName);
      if (existsSyncFn(sharedBin)) return sharedBin;
    }
  } catch {
    /* non-git directory or git unavailable */
  }
  return null;
}

export function discoverTestFiles(dirPath, { readdirSyncFn = readdirSync, existsSyncFn = existsSync } = {}) {
  if (!existsSyncFn(dirPath)) return [];
  return readdirSyncFn(dirPath)
    .filter((name) => name.endsWith('.test.mjs'))
    .sort()
    .map((name) => join(dirPath, name));
}

export function buildStageCatalog({
  repoRoot = DEFAULT_REPO_ROOT,
  env = process.env,
  cpuCount = availableParallelism(),
  pythonBin = resolvePythonBin({ repoRoot, env }),
  dshNodeModules = resolveDshNodeModules({ repoRoot, env }),
  formaBin = resolveFormaBin({ repoRoot, env }),
  nodeBin = process.execPath,
  discoverFn = discoverTestFiles,
  parallelStages = 1,
} = {}) {
  const baseConcurrency = resolveTestConcurrency({ env, cpuCount });
  const stageSlots = Math.max(1, parallelStages);
  const perStageConcurrency = env.PHYTORY_TEST_CONCURRENCY
    ? baseConcurrency
    : Math.max(2, Math.min(baseConcurrency, Math.floor(Math.max(2, cpuCount) / Math.min(stageSlots, 4))));
  const sharedEnv = {
    ...env,
    PHYTORY_PYTHON_BIN: pythonBin,
    ...(dshNodeModules ? { PHYTORY_DSH_NODE_MODULES: dshNodeModules } : {}),
    ...(formaBin ? { PHYTORY_FORMA_BIN: formaBin } : {}),
  };

  const scriptTests = discoverFn(join(repoRoot, 'scripts'));
  const protocolTests = discoverFn(join(repoRoot, 'packages', 'workbench-protocols', 'tests'));
  const dshTests = discoverFn(join(repoRoot, 'workbench', 'dsh'));
  const desktopTests = discoverFn(join(repoRoot, 'apps', 'desktop', 'tests'));
  const desktopLiveTests = discoverFn(join(repoRoot, 'apps', 'desktop', 'tests', 'live'));

  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const wbTestConcurrency = env.PHYTORY_TEST_CONCURRENCY
    ? baseConcurrency
    : Math.max(2, Math.min(12, Math.max(perStageConcurrency, Math.floor(Math.max(2, cpuCount) / 2))));
  const concurrency = perStageConcurrency;

  return {
    'check-compliance': {
      name: 'check-compliance',
      steps: [
        { command: nodeBin, args: ['scripts/check_base_compliance.mjs'], cwd: repoRoot, env: sharedEnv },
        { command: nodeBin, args: ['scripts/check_design_tokens.mjs'], cwd: repoRoot, env: sharedEnv },
        {
          command: nodeBin,
          args: ['--test', `--test-concurrency=${concurrency}`, '--test-timeout=30000', ...scriptTests],
          cwd: repoRoot,
          env: sharedEnv,
        },
      ],
    },
    'check-protocols': {
      name: 'check-protocols',
      steps: [
        {
          command: nodeBin,
          args: ['--test', `--test-concurrency=${concurrency}`, '--test-timeout=30000', ...protocolTests],
          cwd: repoRoot,
          env: sharedEnv,
        },
      ],
    },
    'check-dsh': {
      name: 'check-dsh',
      steps: [
        {
          command: nodeBin,
          args: ['--test', `--test-concurrency=${concurrency}`, '--test-timeout=30000', ...dshTests],
          cwd: repoRoot,
          env: sharedEnv,
        },
      ],
    },
    'workbench-lint': {
      name: 'workbench-lint',
      steps: [
        { command: npmBin, args: ['--prefix', 'workbench', 'run', 'lint'], cwd: repoRoot, env: sharedEnv },
      ],
    },
    'workbench-typecheck': {
      name: 'workbench-typecheck',
      steps: [
        { command: npmBin, args: ['--prefix', 'workbench', 'run', 'typecheck'], cwd: repoRoot, env: sharedEnv },
      ],
    },
    'workbench-bundle': {
      name: 'workbench-bundle',
      steps: [
        { command: npmBin, args: ['--prefix', 'workbench', 'run', 'build:bundle'], cwd: repoRoot, env: sharedEnv },
      ],
    },
    'workbench-test': {
      name: 'workbench-test',
      steps: [
        {
          command: nodeBin,
          args: [
            '--import',
            './src/lib/register-tsx-loader.mjs',
            '--test',
            `--test-concurrency=${wbTestConcurrency}`,
            '--test-timeout=30000',
            'src/**/*.test.ts',
          ],
          cwd: join(repoRoot, 'workbench'),
          env: sharedEnv,
        },
      ],
    },
    'check-python-ruff': {
      name: 'check-python-ruff',
      steps: [
        {
          command: pythonBin,
          args: ['-m', 'ruff', 'check', '--select', 'F', '--extend-exclude', 'vendor', '.'],
          cwd: repoRoot,
          env: sharedEnv,
        },
      ],
    },
    'check-python': {
      name: 'check-python',
      steps: [
        {
          command: pythonBin,
          args: ['-m', 'ruff', 'check', '--select', 'F', '--extend-exclude', 'vendor', '.'],
          cwd: repoRoot,
          env: sharedEnv,
        },
        {
          command: pythonBin,
          args: ['-m', 'pytest', 'tests/', '-q'],
          cwd: repoRoot,
          env: sharedEnv,
        },
      ],
    },
    'check-desktop': {
      name: 'check-desktop',
      steps: [
        {
          command: nodeBin,
          args: ['--test', `--test-concurrency=${concurrency}`, '--test-timeout=30000', ...desktopTests],
          cwd: repoRoot,
          env: sharedEnv,
        },
      ],
    },
    'check-live': {
      name: 'check-live',
      steps: [
        {
          command: nodeBin,
          args: ['--test', '--test-timeout=60000', ...desktopLiveTests],
          cwd: repoRoot,
          env: sharedEnv,
        },
      ],
    },
  };
}

export const VERIFY_TIERS = Object.freeze({
  fast: [
    'check-compliance',
    'check-protocols',
    'check-desktop',
    'check-python-ruff',
    'workbench-typecheck',
  ],
  full: [
    'check-compliance',
    'check-protocols',
    'check-dsh',
    'workbench-lint',
    'workbench-test',
    'workbench-typecheck',
    'workbench-bundle',
    'check-python',
    'check-desktop',
  ],
  live: [
    'check-live',
  ],
});

export function buildStagePlan({ mode = 'full', stages = null, catalogOptions = {}, parallel = true } = {}) {
  const selectedNames = Array.isArray(stages) && stages.length > 0
    ? stages
    : VERIFY_TIERS[mode];
  if (!selectedNames) {
    throw new Error(`Unknown verification tier "${mode}". Expected one of: ${Object.keys(VERIFY_TIERS).join(', ')}`);
  }
  const parallelStages = parallel && selectedNames.length > 1
    ? resolveStageParallelism({
      env: catalogOptions.env ?? process.env,
      cpuCount: catalogOptions.cpuCount ?? availableParallelism(),
      stageCount: selectedNames.length,
    })
    : 1;
  const catalog = buildStageCatalog({ ...catalogOptions, parallelStages });
  return selectedNames.map((name) => {
    const stage = catalog[name];
    if (!stage) {
      throw new Error(`Unknown verification stage "${name}". Known stages: ${Object.keys(catalog).join(', ')}`);
    }
    return stage;
  });
}

function defaultStepRunner(step) {
  return new Promise((resolveRun) => {
    const startedAt = performance.now();
    const child = spawn(step.command, step.args, {
      cwd: step.cwd,
      env: step.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr?.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (error) => {
      resolveRun({
        ok: false,
        code: 1,
        durationMs: performance.now() - startedAt,
        stdout,
        stderr: `${stderr}\n${error.message}`.trim(),
      });
    });
    child.on('close', (code) => {
      resolveRun({
        ok: code === 0,
        code: code ?? 1,
        durationMs: performance.now() - startedAt,
        stdout,
        stderr,
      });
    });
  });
}

export async function runStagePlan(plan, {
  runStep = defaultStepRunner,
  parallel = true,
  maxParallel = null,
  onStageComplete = null,
} = {}) {
  const startedAt = performance.now();

  const executeStage = async (stage) => {
    const stageStart = performance.now();
    let combinedStdout = '';
    let combinedStderr = '';
    let exitCode = 0;

    for (const step of stage.steps) {
      const res = await runStep(step);
      if (res.stdout) combinedStdout += (combinedStdout ? '\n' : '') + res.stdout;
      if (res.stderr) combinedStderr += (combinedStderr ? '\n' : '') + res.stderr;
      if (!res.ok) {
        exitCode = res.code || 1;
        break;
      }
    }

    const result = {
      name: stage.name,
      ok: exitCode === 0,
      code: exitCode,
      durationMs: performance.now() - stageStart,
      stdout: combinedStdout,
      stderr: combinedStderr,
    };
    onStageComplete?.(result);
    return result;
  };

  let results;
  if (parallel && plan.length > 1) {
    const workerLimit = Math.max(
      1,
      Math.min(
        plan.length,
        Number.isInteger(maxParallel) && maxParallel > 0
          ? maxParallel
          : resolveStageParallelism({ stageCount: plan.length }),
      ),
    );
    results = new Array(plan.length);
    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < plan.length) {
        const current = nextIndex;
        nextIndex += 1;
        results[current] = await executeStage(plan[current]);
      }
    };
    await Promise.all(Array.from({ length: workerLimit }, worker));
  } else {
    results = [];
    for (const stage of plan) {
      results.push(await executeStage(stage));
    }
  }

  return {
    ok: results.every((r) => r.ok),
    totalDurationMs: performance.now() - startedAt,
    results,
  };
}

export function parseVerifyArgs(argv) {
  let mode = 'full';
  const stages = [];
  let serial = false;
  let quiet = false;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--serial') {
      serial = true;
    } else if (arg === '--quiet') {
      quiet = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--stage') {
      const next = argv[i + 1];
      if (!next) throw new Error('--stage requires a stage name');
      stages.push(next);
      i += 1;
    } else if (arg.startsWith('--stage=')) {
      stages.push(arg.slice('--stage='.length));
    } else if (!arg.startsWith('-')) {
      mode = arg;
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }
  return { mode, stages: stages.length > 0 ? stages : null, serial, quiet, json };
}

function formatSeconds(ms) {
  return `${(ms / 1000).toFixed(2)}s`;
}

async function main() {
  const opts = parseVerifyArgs(process.argv.slice(2));
  const plan = buildStagePlan({ mode: opts.mode, stages: opts.stages, parallel: !opts.serial });
  const parallel = !opts.serial && plan.length > 1;
  const singleStage = plan.length === 1;

  const summary = await runStagePlan(plan, {
    parallel,
    onStageComplete: (res) => {
      if (opts.json || opts.quiet) return;
      const badge = res.ok ? 'PASS' : 'FAIL';
      console.log(`[verify] ${badge}  ${res.name.padEnd(20)} ${formatSeconds(res.durationMs)}`);
    },
  });

  if (opts.json) {
    console.log(JSON.stringify({
      ok: summary.ok,
      mode: opts.stages ? 'custom' : opts.mode,
      parallel,
      totalDurationMs: Math.round(summary.totalDurationMs),
      stages: summary.results.map((r) => ({
        name: r.name,
        ok: r.ok,
        code: r.code,
        durationMs: Math.round(r.durationMs),
      })),
    }, null, 2));
  } else {
    if (singleStage && summary.ok && !opts.quiet) {
      const out = summary.results[0].stdout.trim();
      if (out) console.log(out);
    }
    for (const res of summary.results) {
      if (!res.ok) {
        console.error(`\n=== FAILED STAGE: ${res.name} (exit=${res.code}) ===`);
        if (res.stdout.trim()) console.error(res.stdout.trim());
        if (res.stderr.trim()) console.error(res.stderr.trim());
      }
    }
    if (!opts.quiet) {
      const label = opts.stages ? opts.stages.join(',') : opts.mode;
      console.log(`[verify] ${summary.ok ? 'OK' : 'FAILED'} (${label}${parallel ? ', parallel' : ''}) in ${formatSeconds(summary.totalDurationMs)}`);
    }
  }

  process.exitCode = summary.ok ? 0 : 1;
}

const isDirectCli = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectCli) {
  await main();
}
