/**
 * ADR 0040 single read-only CPython 3.13.x validation, managed subprocess spawning,
 * secret stripping, and BLAS thread capping.
 *
 * Delegates authoritative runtime discovery and subprocess environment scrubbing to
 * `packages/workbench-protocols/src/host-runtime-env.mjs`.
 */
import {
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
