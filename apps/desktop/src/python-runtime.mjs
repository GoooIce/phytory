/**
 * ADR 0040 single read-only CPython 3.13.x validation, managed subprocess spawning,
 * secret stripping, and BLAS thread capping.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { DESKTOP_PYTHON_MINOR } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';

const SECRET_ENV_EXACT = new Set([
  'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
]);
const SECRET_ENV_PATTERN = /(?:_API_KEY|_SECRET(?:_KEY)?|_ACCESS_TOKEN|_AUTH_TOKEN|_TOKEN)$/i;

export function isSecretEnvVariable(name) {
  return SECRET_ENV_EXACT.has(name) || SECRET_ENV_PATTERN.test(name);
}

/**
 * Strip model/provider secrets, enforce non-writing Python bytecode, and cap BLAS threads.
 */
export function buildManagedPythonEnv({
  baseEnv = process.env,
  extraEnv = {},
} = {}) {
  const clean = {};
  for (const [key, val] of Object.entries(baseEnv)) {
    if (val === undefined || isSecretEnvVariable(key)) continue;
    clean[key] = String(val);
  }
  for (const [key, val] of Object.entries(extraEnv)) {
    if (isSecretEnvVariable(key)) continue;
    if (val === undefined) delete clean[key];
    else clean[key] = String(val);
  }
  clean.PYTHONDONTWRITEBYTECODE = '1';
  clean.OMP_NUM_THREADS = '2';
  clean.OPENBLAS_NUM_THREADS = '2';
  clean.MKL_NUM_THREADS = '2';
  clean.VECLIB_MAXIMUM_THREADS = '2';
  clean.NUMEXPR_NUM_THREADS = '2';
  return clean;
}

function sha256FileSync(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

/**
 * Resolve & validate bundled read-only CPython 3.13.x runtime (`runtime.json`),
 * with clean dev fallback (`PHYTORY_PYTHON_BIN` or `.venv/bin/python`) when unpackaged.
 */
export function resolveManagedPythonRuntime({
  runtimeDir,
  repoRoot,
  env = process.env,
  allowDevFallback = true,
  verifyChecksums = false,
} = {}) {
  const pyDir = runtimeDir ? join(resolve(runtimeDir), 'python') : null;
  const manifestPath = pyDir ? join(pyDir, 'runtime.json') : null;

  if (manifestPath && existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (manifest.pythonMinor !== DESKTOP_PYTHON_MINOR) {
      throw new Error(
        `Managed Python runtimeMinor mismatch: expected ${DESKTOP_PYTHON_MINOR}, got ${String(manifest.pythonMinor)}`,
      );
    }
    if (typeof manifest.executable !== 'string' || !manifest.executable.trim()) {
      throw new Error('runtime.json missing executable relative path');
    }
    const exePath = resolve(pyDir, manifest.executable);
    if (!exePath.startsWith(resolve(pyDir) + sep) && exePath !== resolve(pyDir)) {
      throw new Error(`runtime.json executable escapes runtime root: ${manifest.executable}`);
    }
    if (!existsSync(exePath)) {
      throw new Error(`Managed Python executable missing: ${exePath}`);
    }
    if (verifyChecksums && manifest.files && typeof manifest.files === 'object') {
      for (const [relFile, expectedSha] of Object.entries(manifest.files)) {
        const target = resolve(pyDir, relFile);
        if (!target.startsWith(resolve(pyDir) + sep) || !existsSync(target)) {
          throw new Error(`Missing runtime file for integrity check: ${relFile}`);
        }
        const actualSha = sha256FileSync(target);
        if (actualSha !== expectedSha) {
          throw new Error(`Python runtime integrity mismatch for ${relFile}`);
        }
      }
    }
    return {
      mode: 'bundled',
      pythonMinor: manifest.pythonMinor,
      pythonVersion: manifest.pythonVersion || manifest.pythonMinor,
      executable: exePath,
      runtimeRoot: resolve(pyDir),
      flags: ['-I', '-B'],
      manifest,
    };
  }

  if (!allowDevFallback) {
    throw new Error(`Bundled Python runtime.json missing at ${String(manifestPath)}`);
  }

  if (typeof env.PHYTORY_PYTHON_BIN === 'string' && env.PHYTORY_PYTHON_BIN.trim()) {
    const candidate = env.PHYTORY_PYTHON_BIN.trim();
    return {
      mode: 'dev-env',
      pythonMinor: DESKTOP_PYTHON_MINOR,
      pythonVersion: DESKTOP_PYTHON_MINOR,
      executable: candidate,
      runtimeRoot: null,
      flags: ['-s', '-B', '-E'],
      manifest: null,
    };
  }

  if (repoRoot) {
    const venvBin = process.platform === 'win32'
      ? join(resolve(repoRoot), '.venv', 'Scripts', 'python.exe')
      : join(resolve(repoRoot), '.venv', 'bin', 'python');
    if (existsSync(venvBin)) {
      return {
        mode: 'dev-venv',
        pythonMinor: DESKTOP_PYTHON_MINOR,
        pythonVersion: DESKTOP_PYTHON_MINOR,
        executable: venvBin,
        runtimeRoot: null,
        flags: ['-s', '-B', '-E'],
        manifest: null,
      };
    }
  }

  return {
    mode: 'system-fallback',
    pythonMinor: DESKTOP_PYTHON_MINOR,
    pythonVersion: DESKTOP_PYTHON_MINOR,
    executable: process.platform === 'win32' ? 'python' : 'python3',
    runtimeRoot: null,
    flags: ['-s', '-B', '-E'],
    manifest: null,
  };
}

/**
 * Spawn a short-lived or sidecar Python subprocess using read-only interpreter flags,
 * sanitized environment (no model keys), BLAS limits, and optional active-task tracking.
 */
export function spawnManagedPython({
  pythonBin,
  flags = ['-s', '-B', '-E'],
  args = [],
  cwd,
  env = process.env,
  extraEnv = {},
  stdio = ['pipe', 'pipe', 'pipe'],
  taskTracker = null,
  taskLabel = 'python',
  taskKind = 'python_tool',
}) {
  if (taskTracker?.isLocked?.()) {
    const err = new Error('Desktop tasks are locked for update safe window');
    err.code = 'ERR_UPDATE_TASKS_LOCKED';
    throw err;
  }
  const child = spawn(pythonBin, [...flags, ...args], {
    cwd,
    env: buildManagedPythonEnv({ baseEnv: env, extraEnv }),
    stdio,
    shell: false,
    windowsHide: true,
  });

  if (taskTracker && typeof taskTracker.begin === 'function') {
    const taskId = `py-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    taskTracker.begin({ id: taskId, kind: taskKind, label: taskLabel });
    child.once('close', (code) => {
      taskTracker.finish(taskId, code === 0 ? 'completed' : 'failed');
    });
    child.once('error', () => {
      taskTracker.finish(taskId, 'failed');
    });
  }

  return child;
}
