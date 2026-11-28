#!/usr/bin/env node
/**
 * Locks the assembled Python 3.13 runtime read-only, validates runtime.json integrity +
 * macOS fatCount === 0 + zero extra symlinks, runs `packaging/python-runtime/smoke.py` under `-I -B`,
 * and asserts zero `.pyc` / `__pycache__` writes in the runtime directory.
 */
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveManagedPythonRuntime } from '../apps/desktop/src/python-runtime.mjs';
import {
  findPycArtifacts,
  REPO_ROOT,
  scanMachOBinaries,
  setTreeReadOnly,
  setTreeWritable,
  walkTreeEntries,
} from './build_python_runtime.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SMOKE_PY = join(__dirname, '..', 'packaging', 'python-runtime', 'smoke.py');

export function runPythonRuntimeSmoke({
  runtimeDir = join(REPO_ROOT, '.build', 'runtime'),
  repoRoot = REPO_ROOT,
  restoreWritable = false,
} = {}) {
  const resolvedRuntimeDir = resolve(runtimeDir);
  const resolved = resolveManagedPythonRuntime({
    runtimeDir: resolvedRuntimeDir,
    allowDevFallback: false,
    verifyChecksums: true,
  });

  if (process.platform === 'darwin') {
    const machO = scanMachOBinaries(resolved.runtimeRoot);
    if (machO.fatCount !== 0) {
      throw new Error(`Expected fatCount === 0, found ${machO.fatCount}`);
    }
    const symlinks = walkTreeEntries(resolved.runtimeRoot)
      .filter((e) => e.kind === 'symlink')
      .map((e) => e.rel)
      .sort();
    if (JSON.stringify(symlinks) !== JSON.stringify(['bin/python', 'bin/python3'])) {
      throw new Error(`Unexpected macOS symlinks: ${JSON.stringify(symlinks)}`);
    }
  }

  const prePyc = findPycArtifacts(resolved.runtimeRoot);
  if (prePyc.length > 0) {
    throw new Error(`Found ${prePyc.length} pre-existing .pyc/__pycache__ entries before smoke`);
  }

  setTreeReadOnly(resolved.runtimeRoot);
  try {
    const cleanEnv = {
      ...(process.platform === 'win32'
        ? {
            SYSTEMROOT: process.env.SYSTEMROOT || 'C:\\Windows',
            COMSPEC: process.env.COMSPEC || 'C:\\Windows\\System32\\cmd.exe',
            TEMP: process.env.TEMP || tmpdir(),
            TMP: process.env.TMP || tmpdir(),
            PATH: process.env.SYSTEMROOT
              ? `${process.env.SYSTEMROOT}\\System32;${process.env.SYSTEMROOT}`
              : 'C:\\Windows\\System32;C:\\Windows',
          }
        : {
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            TMPDIR: tmpdir(),
          }),
      PYTHONNOUSERSITE: '1',
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
      OMP_NUM_THREADS: '2',
      OPENBLAS_NUM_THREADS: '2',
    };

    const stdout = execFileSync(
      resolved.executable,
      ['-I', '-B', SMOKE_PY, '--repo-root', resolve(repoRoot)],
      {
        cwd: tmpdir(),
        env: cleanEnv,
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
      },
    );
    const smokeReport = JSON.parse(stdout.trim());
    const postPyc = findPycArtifacts(resolved.runtimeRoot);
    if (postPyc.length > 0) {
      throw new Error(`Smoke run wrote ${postPyc.length} .pyc/__pycache__ entries into read-only runtime`);
    }
    return {
      ok: true,
      executable: resolved.executable,
      pythonVersion: resolved.pythonVersion,
      smokeReport,
      zeroPycWritten: true,
    };
  } finally {
    if (restoreWritable) {
      setTreeWritable(resolved.runtimeRoot);
    }
  }
}

function parseCliArgs(argv) {
  const opts = {
    runtimeDir: join(REPO_ROOT, '.build', 'runtime'),
    repoRoot: REPO_ROOT,
    restoreWritable: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--runtime-dir') opts.runtimeDir = resolve(argv[++i]);
    else if (arg === '--repo-root') opts.repoRoot = resolve(argv[++i]);
    else if (arg === '--restore-writable') opts.restoreWritable = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const result = runPythonRuntimeSmoke(opts);
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(`[python-runtime-smoke] failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
    process.exit(1);
  }
}
