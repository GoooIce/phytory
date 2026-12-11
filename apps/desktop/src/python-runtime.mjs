/**
 * ADR 0040 single read-only CPython 3.13.x validation, managed subprocess spawning,
 * secret stripping, and BLAS thread capping.
 *
 * Delegates authoritative runtime discovery and subprocess environment scrubbing to
 * `packages/workbench-protocols/src/host-runtime-env.mjs`.
 */
import { spawn } from 'node:child_process';
import {
  PYTHON_DEV_FLAGS,
  buildManagedPythonEnv as buildSharedManagedPythonEnv,
  isSecretEnvKey,
  resolveManagedPythonRuntime as resolveSharedManagedPythonRuntime,
} from '../../../packages/workbench-protocols/src/host-runtime-env.mjs';

export function isSecretEnvVariable(name) {
  return isSecretEnvKey(name);
}

/**
 * Strip model/provider secrets, enforce non-writing Python bytecode, and cap BLAS threads.
 */
export function buildManagedPythonEnv({
  baseEnv = process.env,
  extraEnv = {},
  explicitCredentials = null,
  allowlistedKeys = null,
  stripDshEnv = false,
} = {}) {
  return buildSharedManagedPythonEnv({
    baseEnv,
    extraEnv,
    explicitCredentials,
    allowlistedKeys,
    stripDshEnv,
    minimal: false,
  });
}

/**
 * Resolve & validate bundled read-only CPython 3.13.x runtime (`runtime.json`),
 * with clean dev fallback (`PHYTORY_PYTHON_BIN`, local or worktree `.venv`, or system Python)
 * when unpackaged.
 */
export function resolveManagedPythonRuntime({
  runtimeDir,
  resourcesPath,
  repoRoot,
  explicitBin,
  env = process.env,
  platform = process.platform,
  allowDevFallback = true,
  verifyChecksums = false,
  existsSyncFn,
  readFileSyncFn,
  gitCommonDirResolver,
  execGitFn,
} = {}) {
  return resolveSharedManagedPythonRuntime({
    runtimeDir,
    resourcesPath,
    repoRoot,
    explicitBin,
    env,
    platform,
    allowDevFallback,
    verifyChecksums,
    ...(existsSyncFn ? { existsSyncFn } : {}),
    ...(readFileSyncFn ? { readFileSyncFn } : {}),
    ...(gitCommonDirResolver !== undefined ? { gitCommonDirResolver } : {}),
    ...(execGitFn !== undefined ? { execGitFn } : {}),
  });
}

/**
 * Spawn a short-lived or sidecar Python subprocess using read-only interpreter flags,
 * sanitized environment (no model keys), BLAS limits, and optional active-task tracking.
 */
export function spawnManagedPython({
  pythonBin,
  flags = [...PYTHON_DEV_FLAGS],
  args = [],
  cwd,
  env = process.env,
  extraEnv = {},
  stdio = ['pipe', 'pipe', 'pipe'],
  taskTracker = null,
  taskLabel = 'python',
  taskKind = 'python_tool',
}) {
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
