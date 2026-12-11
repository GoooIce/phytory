/**
 * Unified Node-only Host Runtime Discovery & Subprocess Environment Scrubbing
 * protocol module (`dsh` runtime & CLI locator, Electron/Node binary locator,
 * managed CPython resolver, and authoritative secret scrubbing + BLAS/bytecode caps).
 *
 * Single source of truth shared across:
 *   - Desktop supervisor & managed Python runtime (`apps/desktop/src/`)
 *   - `dsh` host workers, active-task env builder & Domain Pack MCP (`workbench/dsh/`)
 *   - Verification orchestrator, preview runner & test harnesses (`scripts/`, `tests/`)
 *
 * All functions are `local-substitutable`: callers and unit tests may inject `env`,
 * `platform`, `existsSyncFn`, `readFileSyncFn`, `readdirSyncFn`, `gitCommonDirResolver`,
 * `execGitFn`, and `execFileSyncFn` so tests never rely on ambient host state.
 *
 * IMPORTANT: Node-only module (`node:child_process`, `node:crypto`, `node:fs`,
 * `node:os`, `node:path`). Do NOT import from browser-bundled `workbench/src/` UI code.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { DESKTOP_PYTHON_MINOR } from './desktop-ipc-contract.mjs';

export const DEFAULT_DSH_PACKAGE_FALLBACK = '@deepseek-ai/dsh@0.2.1-rc.2';

/**
 * Authoritative exact secret env keys scrubbed from spawned host, Python, and tool
 * subprocesses unless explicitly injected via `explicitCredentials` or `allowlistedKeys`
 * (ADR-0014 / ADR-0019).
 */
export const SECRET_ENV_EXACT_KEYS = Object.freeze([
  'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'MAGPIE_API_KEY',
  'MAGPIE_GATEWAY_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
]);

const SECRET_ENV_EXACT_SET = new Set(SECRET_ENV_EXACT_KEYS);

/**
 * Authoritative suffix pattern for credential/token/private-key environment variables.
 */
export const SECRET_ENV_KEY_PATTERN =
  /(?:_API_KEY|_SECRET(?:_KEY)?|_ACCESS_TOKEN|_AUTH_TOKEN|_TOKEN|_PRIVATE_KEY)$/i;

/**
 * Centralized Python bytecode suppression and BLAS/OpenMP thread cap defaults.
 */
export const PYTHON_SUBPROCESS_ENV_DEFAULTS = Object.freeze({
  PYTHONDONTWRITEBYTECODE: '1',
  OMP_NUM_THREADS: '2',
  OPENBLAS_NUM_THREADS: '2',
  MKL_NUM_THREADS: '2',
  VECLIB_MAXIMUM_THREADS: '2',
  NUMEXPR_NUM_THREADS: '2',
});

/**
 * Essential cross-platform OS, locale, temp, TLS CA, and proxy environment keys
 * preserved when building minimal sanitized subprocess environments.
 */
export const ESSENTIAL_SUBPROCESS_ENV_KEYS = Object.freeze([
  'PATH',
  'PATHEXT',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'TMPDIR',
  'TEMP',
  'TMP',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'REQUESTS_CA_BUNDLE',
  'CURL_CA_BUNDLE',
  'NODE_EXTRA_CA_CERTS',
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy',
]);

export const PYTHON_BUNDLED_FLAGS = Object.freeze(['-I', '-B']);
export const PYTHON_DEV_FLAGS = Object.freeze(['-s', '-B', '-E']);
export const PYTHON_READONLY_WORKER_FLAGS = Object.freeze(['-E', '-s']);

const WINDOWS_DRIVE_PATH_RE = /^[A-Za-z]:[\\/]/;
const DSH_ENV_PREFIX_RE = /^DSH_/i;

function normalizeNonEmptyString(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.includes('\0')) return null;
  return trimmed;
}

function normalizePathSpec(value, baseDir = null) {
  const trimmed = normalizeNonEmptyString(value);
  if (!trimmed) return null;
  if (WINDOWS_DRIVE_PATH_RE.test(trimmed)) return trimmed;
  if (trimmed.startsWith('\\')) return trimmed;
  if (isAbsolute(trimmed)) return resolve(trimmed);
  return baseDir ? resolve(baseDir, trimmed) : resolve(trimmed);
}

function normalizeBinarySpec(value, baseDir = null) {
  const trimmed = normalizeNonEmptyString(value);
  if (!trimmed) return null;
  if (WINDOWS_DRIVE_PATH_RE.test(trimmed)) return trimmed;
  if (trimmed.includes('/') || trimmed.includes('\\')) {
    return normalizePathSpec(trimmed, baseDir);
  }
  return trimmed;
}

function toKeySet(keys) {
  if (!keys) return null;
  if (keys instanceof Set) {
    const normalized = new Set();
    for (const k of keys) {
      if (typeof k === 'string' && k) normalized.add(k);
    }
    return normalized.size > 0 ? normalized : null;
  }
  if (Array.isArray(keys)) {
    const normalized = new Set();
    for (const k of keys) {
      if (typeof k === 'string' && k) normalized.add(k);
    }
    return normalized.size > 0 ? normalized : null;
  }
  return null;
}

/**
 * Determine whether an environment variable name is a sensitive model/provider secret
 * or credential token that must be scrubbed from child processes.
 */
export function isSecretEnvKey(name) {
  if (typeof name !== 'string' || !name || name.includes('\0')) return false;
  const upper = name.toUpperCase();
  return SECRET_ENV_EXACT_SET.has(upper) || SECRET_ENV_KEY_PATTERN.test(name);
}

/**
 * Scrub secret environment variables (and optionally ambient `DSH_*` variables) from
 * `baseEnv`, merge non-secret `extraEnv`, and finally apply trusted write-only
 * `explicitCredentials` (such as ADR-0019 Domain Pack MCP `optionalCredentials`).
 */
export function scrubSubprocessEnv({
  baseEnv = process.env,
  extraEnv = null,
  explicitCredentials = null,
  allowlistedKeys = null,
  stripDshEnv = false,
  scrubExtraEnv = true,
} = {}) {
  const allowSet = toKeySet(allowlistedKeys);
  const clean = {};

  if (baseEnv && typeof baseEnv === 'object') {
    for (const [key, val] of Object.entries(baseEnv)) {
      if (val === undefined || key.includes('\0')) continue;
      if (stripDshEnv && DSH_ENV_PREFIX_RE.test(key) && !allowSet?.has(key)) continue;
      if (isSecretEnvKey(key) && !allowSet?.has(key)) continue;
      clean[key] = String(val);
    }
  }

  if (extraEnv && typeof extraEnv === 'object') {
    for (const [key, val] of Object.entries(extraEnv)) {
      if (key.includes('\0')) continue;
      if (val === undefined) {
        delete clean[key];
        continue;
      }
      if (scrubExtraEnv && isSecretEnvKey(key) && !allowSet?.has(key)) {
        delete clean[key];
        continue;
      }
      clean[key] = String(val);
    }
  }

  if (explicitCredentials && typeof explicitCredentials === 'object') {
    for (const [key, val] of Object.entries(explicitCredentials)) {
      if (key.includes('\0')) continue;
      if (typeof val !== 'string' || val.length === 0 || val.includes('\0')) continue;
      clean[key] = val;
    }
  }

  return clean;
}

/**
 * Build a sanitized Python subprocess environment with secret scrubbing and
 * centralized `PYTHONDONTWRITEBYTECODE=1` + BLAS thread caps (`= '2'`).
 *
 * - `minimal: false` (default): starts from scrubbed `baseEnv` (preserving OS, TLS,
 *   proxy, and non-secret custom env vars), applies `extraEnv`, enforces Python/BLAS
 *   defaults, and applies `explicitCredentials` if provided.
 * - `minimal: true`: starts from `ESSENTIAL_SUBPROCESS_ENV_KEYS` only (preserving
 *   cross-platform OS, locale, temp, TLS CA, and HTTP/HTTPS proxy vars), applies
 *   `extraEnv` (with secret scrubbing), enforces Python/BLAS defaults, and applies
 *   `explicitCredentials` if provided.
 */
export function buildManagedPythonEnv({
  baseEnv = process.env,
  extraEnv = null,
  explicitCredentials = null,
  allowlistedKeys = null,
  stripDshEnv = false,
  minimal = false,
  localeFallback = 'C.UTF-8',
} = {}) {
  const sourceEnv = baseEnv && typeof baseEnv === 'object' ? baseEnv : {};
  let clean;

  if (minimal) {
    const essentialBase = {
      PATH: sourceEnv.PATH !== undefined ? String(sourceEnv.PATH) : '',
      HOME: sourceEnv.HOME !== undefined ? String(sourceEnv.HOME) : '',
      LANG: sourceEnv.LANG !== undefined ? String(sourceEnv.LANG) : localeFallback,
      LC_ALL: sourceEnv.LC_ALL !== undefined ? String(sourceEnv.LC_ALL) : localeFallback,
    };
    for (const key of ESSENTIAL_SUBPROCESS_ENV_KEYS) {
      if (Object.hasOwn(essentialBase, key)) continue;
      const val = sourceEnv[key];
      if (typeof val === 'string' && val.length > 0) {
        essentialBase[key] = val;
      }
    }
    const formaBin = normalizeNonEmptyString(sourceEnv.PHYTORY_FORMA_BIN);
    if (formaBin) {
      essentialBase.PHYTORY_FORMA_BIN = formaBin;
    }
    clean = scrubSubprocessEnv({
      baseEnv: essentialBase,
      extraEnv,
      explicitCredentials,
      allowlistedKeys,
      stripDshEnv,
      scrubExtraEnv: true,
    });
  } else {
    clean = scrubSubprocessEnv({
      baseEnv: sourceEnv,
      extraEnv,
      explicitCredentials,
      allowlistedKeys,
      stripDshEnv,
      scrubExtraEnv: true,
    });
  }

  Object.assign(clean, PYTHON_SUBPROCESS_ENV_DEFAULTS);
  return clean;
}

/**
 * Minimal-allowlist sanitized Python environment helper preserving cross-platform
 * OS/TLS/proxy keys, scrubbing all authoritative secrets, and enforcing BLAS/bytecode caps.
 */
export function buildSanitizedPythonEnv(envOverride = null, options = {}) {
  const {
    baseEnv = process.env,
    explicitCredentials = null,
    allowlistedKeys = null,
    stripDshEnv = false,
    localeFallback = 'C.UTF-8',
  } = options && typeof options === 'object' ? options : {};

  return buildManagedPythonEnv({
    baseEnv,
    extraEnv: envOverride && typeof envOverride === 'object' ? envOverride : null,
    explicitCredentials,
    allowlistedKeys,
    stripDshEnv,
    minimal: true,
    localeFallback,
  });
}

function resolveGitCommonDirFromDotGitFile(repoRoot, existsSyncFn, readFileSyncFn) {
  const dotGit = join(repoRoot, '.git');
  if (!existsSyncFn(dotGit)) return null;
  let content;
  try {
    content = readFileSyncFn(dotGit, 'utf8');
  } catch {
    return null;
  }
  if (typeof content !== 'string') return null;
  const match = /^gitdir:\s*(.+)$/m.exec(content);
  if (!match) return null;
  const gitDir = resolve(repoRoot, match[1].trim());
  const commonDirFile = join(gitDir, 'commondir');
  if (!existsSyncFn(commonDirFile)) return null;
  try {
    const relCommon = String(readFileSyncFn(commonDirFile, 'utf8')).trim();
    return relCommon ? resolve(gitDir, relCommon) : null;
  } catch {
    return null;
  }
}

/**
 * Resolve the primary git worktree root for `repoRoot` using `git rev-parse --git-common-dir`
 * (or injected `gitCommonDirResolver` / `execGitFn`), enabling secondary git worktrees
 * to locate shared `.build/dsh-runtime`, `.venv`, and `apps/desktop/node_modules`.
 */
export function resolveMainWorktreeRoot({
  repoRoot,
  gitCommonDirResolver = null,
  execGitFn = null,
  execFileSyncFn = execFileSync,
  existsSyncFn = existsSync,
  readFileSyncFn = readFileSync,
} = {}) {
  const normalizedRoot = normalizePathSpec(repoRoot);
  if (!normalizedRoot) return null;

  let commonDir = null;
  if (typeof gitCommonDirResolver === 'function') {
    try {
      commonDir = normalizeNonEmptyString(gitCommonDirResolver(normalizedRoot));
    } catch {
      return null;
    }
  } else if (typeof execGitFn === 'function') {
    try {
      commonDir = normalizeNonEmptyString(
        execGitFn(['rev-parse', '--git-common-dir'], normalizedRoot),
      );
    } catch {
      return null;
    }
  } else {
    try {
      const output = execFileSyncFn('git', ['rev-parse', '--git-common-dir'], {
        cwd: normalizedRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      commonDir = normalizeNonEmptyString(typeof output === 'string' ? output : String(output ?? ''));
    } catch {
      commonDir = resolveGitCommonDirFromDotGitFile(normalizedRoot, existsSyncFn, readFileSyncFn);
    }
  }

  if (!commonDir) return null;
  const resolvedCommon = WINDOWS_DRIVE_PATH_RE.test(commonDir)
    ? commonDir
    : resolve(normalizedRoot, commonDir);
  return dirname(resolvedCommon);
}

function isValidDshPackageJson(pkgPath, existsSyncFn, readFileSyncFn, verifyPackageName) {
  if (!existsSyncFn(pkgPath)) return false;
  if (!verifyPackageName) return true;
  try {
    const parsed = JSON.parse(readFileSyncFn(pkgPath, 'utf8'));
    return parsed?.name === '@deepseek-ai/dsh';
  } catch {
    return false;
  }
}

function matchesDshCandidate({
  dir,
  isNpxCandidate = false,
  requirePackageMarker,
  verifyPackageName,
  requiredSubpath,
  existsSyncFn,
  readFileSyncFn,
}) {
  if (requiredSubpath) {
    if (!existsSyncFn(join(dir, requiredSubpath))) return false;
  }
  if (!requirePackageMarker) {
    return requiredSubpath ? true : existsSyncFn(dir);
  }
  const pkgPath = join(dir, '@deepseek-ai', 'dsh', 'package.json');
  if (isValidDshPackageJson(pkgPath, existsSyncFn, readFileSyncFn, verifyPackageName)) {
    return true;
  }
  if (isNpxCandidate && !verifyPackageName) {
    return existsSyncFn(join(dir, '@deepseek-ai', 'dsh', 'lib', 'profile-boot.js'));
  }
  return false;
}

/**
 * Unified `@deepseek-ai/dsh` `node_modules` discovery with deterministic precedence:
 *   1. Explicit `explicitDir` override (when supplied by caller)
 *   2. Packaged `resourcesPath/dsh/node_modules` (when `isPackaged` and `resourcesPath`)
 *   3. Explicit `env.PHYTORY_DSH_NODE_MODULES` override
 *   4. Local `<repoRoot>/.build/dsh-runtime/node_modules`
 *   5. Secondary git worktree `<mainWorktree>/.build/dsh-runtime/node_modules`
 *   6. Optional `<homeDir>/.npm/_npx/<hash>/node_modules` cache scan (`includeNpxCache`)
 */
export function locateDshNodeModules({
  explicitDir = null,
  resourcesPath = null,
  isPackaged = false,
  repoRoot = null,
  homeDir = undefined,
  includeNpxCache = false,
  requirePackageMarker = true,
  verifyExplicitEnv = true,
  verifyPackageName = false,
  requiredSubpath = null,
  env = process.env,
  existsSyncFn = existsSync,
  readdirSyncFn = readdirSync,
  readFileSyncFn = readFileSync,
  gitCommonDirResolver = null,
  execGitFn = null,
  execFileSyncFn = execFileSync,
} = {}) {
  const normalizedSubpath = normalizeNonEmptyString(requiredSubpath);
  const check = (dir, { isNpxCandidate = false } = {}) =>
    matchesDshCandidate({
      dir,
      isNpxCandidate,
      requirePackageMarker,
      verifyPackageName,
      requiredSubpath: normalizedSubpath,
      existsSyncFn,
      readFileSyncFn,
    });

  // 1. Explicit caller override
  const normalizedExplicit = normalizePathSpec(explicitDir);
  if (normalizedExplicit) {
    if (!verifyExplicitEnv && !normalizedSubpath) {
      return normalizedExplicit;
    }
    if (check(normalizedExplicit)) {
      return normalizedExplicit;
    }
  }

  // 2. Packaged app resources
  const normalizedResources = isPackaged ? normalizePathSpec(resourcesPath) : null;
  if (normalizedResources) {
    const packaged = join(normalizedResources, 'dsh', 'node_modules');
    if (check(packaged)) {
      return packaged;
    }
  }

  // 3. Explicit PHYTORY_DSH_NODE_MODULES env override
  const envDir = normalizePathSpec(env?.PHYTORY_DSH_NODE_MODULES);
  if (envDir) {
    if (!verifyExplicitEnv && !normalizedSubpath) {
      return envDir;
    }
    if (check(envDir)) {
      return envDir;
    }
  }

  // 4. Local <repoRoot>/.build/dsh-runtime/node_modules
  const normalizedRepo = normalizePathSpec(repoRoot);
  if (normalizedRepo) {
    const localDir = join(normalizedRepo, '.build', 'dsh-runtime', 'node_modules');
    if (check(localDir)) {
      return localDir;
    }

    // 5. Secondary git worktree <mainWorktree>/.build/dsh-runtime/node_modules
    const mainWorktree = resolveMainWorktreeRoot({
      repoRoot: normalizedRepo,
      gitCommonDirResolver,
      execGitFn,
      execFileSyncFn,
      existsSyncFn,
      readFileSyncFn,
    });
    if (mainWorktree && mainWorktree !== normalizedRepo) {
      const sharedDir = join(mainWorktree, '.build', 'dsh-runtime', 'node_modules');
      if (check(sharedDir)) {
        return sharedDir;
      }
    }
  }

  // 6. Optional ~/.npm/_npx cache scan
  if (includeNpxCache) {
    const resolvedHome = normalizePathSpec(homeDir === undefined ? homedir() : homeDir);
    if (resolvedHome) {
      const npxRoot = join(resolvedHome, '.npm', '_npx');
      if (existsSyncFn(npxRoot)) {
        let entries = [];
        try {
          entries = readdirSyncFn(npxRoot);
        } catch {
          entries = [];
        }
        for (const hashDir of entries) {
          if (typeof hashDir !== 'string' || !hashDir) continue;
          const candidate = join(npxRoot, hashDir, 'node_modules');
          if (check(candidate, { isNpxCandidate: true })) {
            return candidate;
          }
        }
      }
    }
  }

  return null;
}

/**
 * Convenience helper locating `@deepseek-ai/dsh/package.json` for `createRequire`
 * harnesses (verifying `package.json` exists and names `@deepseek-ai/dsh`).
 */
export function locateDshPackageJson(options = {}) {
  const {
    homeDir = undefined,
    includeNpxCache = true,
    verifyPackageName = true,
    ...rest
  } = options && typeof options === 'object' ? options : {};

  const nodeModulesDir = locateDshNodeModules({
    ...rest,
    homeDir: homeDir === undefined ? homedir() : homeDir,
    includeNpxCache,
    requirePackageMarker: true,
    verifyExplicitEnv: true,
    verifyPackageName,
  });
  return nodeModulesDir ? join(nodeModulesDir, '@deepseek-ai', 'dsh', 'package.json') : null;
}

/**
 * Resolve the `dsh` CLI executable command & arguments for web/preview launchers:
 *   explicit `dshBin` > `<dshNodeModules>/.bin/dsh(.cmd)` > `npx --yes <fallbackPackage>`
 */
export function resolveDshCliCommand({
  repoRoot = null,
  dshBin = null,
  dshNodeModules = null,
  args = [],
  fallbackPackage = DEFAULT_DSH_PACKAGE_FALLBACK,
  platform = process.platform,
  env = process.env,
  existsSyncFn = existsSync,
  readdirSyncFn = readdirSync,
  readFileSyncFn = readFileSync,
  gitCommonDirResolver = null,
  execGitFn = null,
  execFileSyncFn = execFileSync,
} = {}) {
  const baseArgs = Array.isArray(args) ? args.map((item) => String(item)) : [];
  const resolvedModules = normalizePathSpec(dshNodeModules)
    ?? locateDshNodeModules({
      repoRoot,
      env,
      includeNpxCache: false,
      requirePackageMarker: false,
      verifyExplicitEnv: false,
      existsSyncFn,
      readdirSyncFn,
      readFileSyncFn,
      gitCommonDirResolver,
      execGitFn,
      execFileSyncFn,
    });

  const explicitDsh = normalizeBinarySpec(dshBin);
  if (explicitDsh) {
    return {
      command: explicitDsh,
      args: baseArgs,
      dshNodeModules: resolvedModules,
      source: 'explicit',
    };
  }

  const localBinName = platform === 'win32' ? 'dsh.cmd' : 'dsh';
  const localDshBin = resolvedModules ? join(resolvedModules, '.bin', localBinName) : null;
  if (localDshBin && existsSyncFn(localDshBin)) {
    return {
      command: localDshBin,
      args: baseArgs,
      dshNodeModules: resolvedModules,
      source: 'local-bin',
    };
  }

  const npxBin = platform === 'win32' ? 'npx.cmd' : 'npx';
  return {
    command: npxBin,
    args: ['--yes', fallbackPackage, ...baseArgs],
    dshNodeModules: resolvedModules,
    source: 'npx-fallback',
  };
}

function electronBinaryRelativeCandidates(platform) {
  if (platform === 'darwin') {
    return [join('node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron')];
  }
  if (platform === 'win32') {
    return [join('node_modules', 'electron', 'dist', 'electron.exe')];
  }
  return [join('node_modules', 'electron', 'dist', 'electron')];
}

/**
 * Locate the Electron executable cleanly across explicit override, `PHYTORY_ELECTRON_BIN`,
 * local `<appRoot>/node_modules/electron/dist/...`, and secondary git worktree
 * `<mainWorktree>/apps/desktop/node_modules/electron/dist/...`.
 */
export function locateElectronBinary({
  explicitBin = null,
  appRoot = null,
  repoRoot = null,
  platform = process.platform,
  env = process.env,
  existsSyncFn = existsSync,
  readFileSyncFn = readFileSync,
  gitCommonDirResolver = null,
  execGitFn = null,
  execFileSyncFn = execFileSync,
} = {}) {
  const explicit = normalizePathSpec(explicitBin);
  if (explicit && existsSyncFn(explicit)) {
    return explicit;
  }

  const envBin = normalizePathSpec(env?.PHYTORY_ELECTRON_BIN);
  if (envBin && existsSyncFn(envBin)) {
    return envBin;
  }

  const normalizedRepo = normalizePathSpec(repoRoot);
  const normalizedApp = normalizePathSpec(appRoot)
    ?? (normalizedRepo ? join(normalizedRepo, 'apps', 'desktop') : null);
  const relCandidates = electronBinaryRelativeCandidates(platform);

  if (normalizedApp) {
    for (const rel of relCandidates) {
      const candidate = join(normalizedApp, rel);
      if (existsSyncFn(candidate)) return candidate;
    }
  }

  const gitProbeRoot = normalizedRepo ?? normalizedApp;
  if (gitProbeRoot) {
    const mainWorktree = resolveMainWorktreeRoot({
      repoRoot: gitProbeRoot,
      gitCommonDirResolver,
      execGitFn,
      execFileSyncFn,
      existsSyncFn,
      readFileSyncFn,
    });
    if (mainWorktree) {
      const sharedApp = join(mainWorktree, 'apps', 'desktop');
      if (sharedApp !== normalizedApp) {
        for (const rel of relCandidates) {
          const candidate = join(sharedApp, rel);
          if (existsSyncFn(candidate)) return candidate;
        }
      }
    }
  }

  return null;
}

/**
 * Resolve the Node/Electron-as-Node runtime binary (`explicitBin` > `PHYTORY_NODE_BIN` > `execPath`).
 */
export function resolveNodeBinary({
  explicitBin = null,
  env = process.env,
  execPath = process.execPath,
} = {}) {
  return (
    normalizeBinarySpec(explicitBin)
    ?? normalizeBinarySpec(env?.PHYTORY_NODE_BIN)
    ?? normalizeBinarySpec(execPath)
    ?? process.execPath
  );
}

function resolveVenvCandidates(rootDir, platform) {
  if (platform === 'win32') {
    return [
      join(rootDir, '.venv', 'Scripts', 'python.exe'),
      join(rootDir, '.venv', 'bin', 'python'),
    ];
  }
  return [join(rootDir, '.venv', 'bin', 'python')];
}

function isConfinedUnderDir(rootDir, targetPath) {
  const normalizedRoot = resolve(rootDir);
  const normalizedTarget = resolve(targetPath);
  const prefix = normalizedRoot.endsWith(sep) ? normalizedRoot : normalizedRoot + sep;
  return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(prefix);
}

/**
 * Resolve & validate the managed Python runtime and interpreter flags with deterministic
 * precedence:
 *   1. Bundled `<runtimeDir|resourcesPath/runtime>/python/runtime.json` (`['-I', '-B']`)
 *   2. Explicit caller override `explicitBin` (`['-s', '-B', '-E']`)
 *   3. `env.PHYTORY_PYTHON_BIN` (and optional `env.PYTHON` when `allowGenericPythonEnv: true`)
 *   4. Local `<repoRoot>/.venv` (POSIX `bin/python` or Windows `Scripts/python.exe`)
 *   5. Secondary git worktree `<mainWorktree>/.venv` via `git rev-parse --git-common-dir`
 *   6. System `python3` (POSIX) / `python` (Windows) fallback
 */
export function resolveManagedPythonRuntime({
  runtimeDir = null,
  resourcesPath = null,
  repoRoot = null,
  explicitBin = null,
  env = process.env,
  platform = process.platform,
  allowDevFallback = true,
  allowGenericPythonEnv = false,
  verifyChecksums = false,
  expectedPythonMinor = DESKTOP_PYTHON_MINOR,
  existsSyncFn = existsSync,
  readFileSyncFn = readFileSync,
  gitCommonDirResolver = null,
  execGitFn = null,
  execFileSyncFn = execFileSync,
} = {}) {
  const normalizedRuntimeDir = normalizePathSpec(runtimeDir)
    ?? (normalizePathSpec(resourcesPath) ? join(normalizePathSpec(resourcesPath), 'runtime') : null);
  const pyDir = normalizedRuntimeDir ? join(normalizedRuntimeDir, 'python') : null;
  const manifestPath = pyDir ? join(pyDir, 'runtime.json') : null;

  if (manifestPath && existsSyncFn(manifestPath)) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSyncFn(manifestPath, 'utf8'));
    } catch (error) {
      throw new Error(
        `Invalid bundled Python runtime.json at ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      throw new Error(`Invalid bundled Python runtime.json at ${manifestPath}: expected JSON object`);
    }
    if (manifest.pythonMinor !== expectedPythonMinor) {
      throw new Error(
        `Managed Python runtimeMinor mismatch: expected ${expectedPythonMinor}, got ${String(manifest.pythonMinor)}`,
      );
    }
    const relExecutable = normalizeNonEmptyString(manifest.executable);
    if (!relExecutable || isAbsolute(relExecutable) || WINDOWS_DRIVE_PATH_RE.test(relExecutable)) {
      throw new Error('runtime.json missing executable relative path');
    }
    const resolvedPyDir = resolve(pyDir);
    const exePath = resolve(resolvedPyDir, relExecutable);
    if (!isConfinedUnderDir(resolvedPyDir, exePath)) {
      throw new Error(`runtime.json executable escapes runtime root: ${manifest.executable}`);
    }
    if (!existsSyncFn(exePath)) {
      throw new Error(`Managed Python executable missing: ${exePath}`);
    }
    if (verifyChecksums && manifest.files && typeof manifest.files === 'object') {
      for (const [relFile, expectedSha] of Object.entries(manifest.files)) {
        const cleanRel = normalizeNonEmptyString(relFile);
        if (!cleanRel || isAbsolute(cleanRel) || WINDOWS_DRIVE_PATH_RE.test(cleanRel)) {
          throw new Error(`Missing runtime file for integrity check: ${relFile}`);
        }
        const target = resolve(resolvedPyDir, cleanRel);
        if (!isConfinedUnderDir(resolvedPyDir, target) || target === resolvedPyDir || !existsSyncFn(target)) {
          throw new Error(`Missing runtime file for integrity check: ${relFile}`);
        }
        const actualSha = createHash('sha256').update(readFileSyncFn(target)).digest('hex');
        if (actualSha !== expectedSha) {
          throw new Error(`Python runtime integrity mismatch for ${relFile}`);
        }
      }
    }
    return {
      mode: 'bundled',
      source: 'bundled',
      pythonMinor: manifest.pythonMinor,
      pythonVersion: normalizeNonEmptyString(manifest.pythonVersion) ?? manifest.pythonMinor,
      executable: exePath,
      runtimeRoot: resolvedPyDir,
      flags: [...PYTHON_BUNDLED_FLAGS],
      manifest,
    };
  }

  if (!allowDevFallback) {
    throw new Error(`Bundled Python runtime.json missing at ${String(manifestPath)}`);
  }

  const normalizedRepo = normalizePathSpec(repoRoot);

  const directExplicit = normalizeBinarySpec(explicitBin, normalizedRepo);
  if (directExplicit) {
    return {
      mode: 'dev-env',
      source: 'explicit',
      pythonMinor: expectedPythonMinor,
      pythonVersion: expectedPythonMinor,
      executable: directExplicit,
      runtimeRoot: null,
      flags: [...PYTHON_DEV_FLAGS],
      manifest: null,
    };
  }

  const envPhytoryBin = normalizeBinarySpec(env?.PHYTORY_PYTHON_BIN);
  if (envPhytoryBin) {
    return {
      mode: 'dev-env',
      source: 'env:PHYTORY_PYTHON_BIN',
      pythonMinor: expectedPythonMinor,
      pythonVersion: expectedPythonMinor,
      executable: envPhytoryBin,
      runtimeRoot: null,
      flags: [...PYTHON_DEV_FLAGS],
      manifest: null,
    };
  }

  if (allowGenericPythonEnv) {
    const envGenericBin = normalizeBinarySpec(env?.PYTHON, normalizedRepo);
    if (envGenericBin) {
      return {
        mode: 'dev-env',
        source: 'env:PYTHON',
        pythonMinor: expectedPythonMinor,
        pythonVersion: expectedPythonMinor,
        executable: envGenericBin,
        runtimeRoot: null,
        flags: [...PYTHON_DEV_FLAGS],
        manifest: null,
      };
    }
  }

  if (normalizedRepo) {
    for (const candidate of resolveVenvCandidates(normalizedRepo, platform)) {
      if (existsSyncFn(candidate)) {
        return {
          mode: 'dev-venv',
          source: 'local-venv',
          pythonMinor: expectedPythonMinor,
          pythonVersion: expectedPythonMinor,
          executable: candidate,
          runtimeRoot: null,
          flags: [...PYTHON_DEV_FLAGS],
          manifest: null,
        };
      }
    }

    const mainWorktree = resolveMainWorktreeRoot({
      repoRoot: normalizedRepo,
      gitCommonDirResolver,
      execGitFn,
      execFileSyncFn,
      existsSyncFn,
      readFileSyncFn,
    });
    if (mainWorktree && mainWorktree !== normalizedRepo) {
      for (const candidate of resolveVenvCandidates(mainWorktree, platform)) {
        if (existsSyncFn(candidate)) {
          return {
            mode: 'dev-venv',
            source: 'worktree-venv',
            pythonMinor: expectedPythonMinor,
            pythonVersion: expectedPythonMinor,
            executable: candidate,
            runtimeRoot: null,
            flags: [...PYTHON_DEV_FLAGS],
            manifest: null,
          };
        }
      }
    }
  }

  return {
    mode: 'system-fallback',
    source: 'system-fallback',
    pythonMinor: expectedPythonMinor,
    pythonVersion: expectedPythonMinor,
    executable: platform === 'win32' ? 'python' : 'python3',
    runtimeRoot: null,
    flags: [...PYTHON_DEV_FLAGS],
    manifest: null,
  };
}

/**
 * Convenience helper returning only the resolved Python executable string from
 * `resolveManagedPythonRuntime`.
 */
export function resolveManagedPythonBin(options = {}) {
  return resolveManagedPythonRuntime(options).executable;
}
