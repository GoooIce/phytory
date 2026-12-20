/**
 * ADR-0021 standalone Forma CLI Base Managed Runtime resolver.
 *
 * Packaged mode (`allowDevFallback: false`, `verifyChecksums: true`) fails closed on
 * `runtime/forma/runtime.json`, verifying schema, aggregate distribution boundary
 * (see ADR-0021 and THIRD_PARTY_NOTICES.md), single-binary invariants (zero symlinks,
 * zero `forma-mcp`), and SHA-256 digests of the executable and `LICENSE`.
 *
 * Development mode (`allowDevFallback: true`) falls back across:
 *   1. Local assembled runtime (`runtimeDir/forma/runtime.json` or `repoRoot/.build/runtime/forma/runtime.json`)
 *   2. Explicit `PHYTORY_FORMA_BIN` file path
 *   3. System `PATH` (`forma` / `forma.exe`)
 *   4. Non-throwing `{ available: false, mode: 'unavailable', executable: null, ... }` descriptor
 */
import { createHash } from 'node:crypto';
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';

export const FORMA_RUNTIME_SUBDIR = 'forma';
export const FORMA_DISTRIBUTION_BOUNDARY = 'aggregate-standalone-binary';
export const FORMA_ASSEMBLY_HINT = 'node scripts/build_forma_runtime.mjs';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const FORBIDDEN_MCP_RE = /forma-mcp/i;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sha256FileSync(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function assertSafeRuntimeRelPath(rootAbs, relPath, label) {
  if (typeof relPath !== 'string' || !relPath.trim()) {
    throw new Error(`Forma runtime.json missing ${label} relative path`);
  }
  if (
    relPath.includes('\0')
    || relPath.includes('\\')
    || relPath.startsWith('/')
    || /^[A-Za-z]:/.test(relPath)
  ) {
    throw new Error(`Forma runtime.json ${label} is invalid: ${relPath}`);
  }
  const segments = relPath.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new Error(`Forma runtime.json ${label} escapes runtime root: ${relPath}`);
  }
  const abs = resolve(rootAbs, relPath);
  if (!abs.startsWith(rootAbs + sep)) {
    throw new Error(`Forma runtime.json ${label} escapes runtime root: ${relPath}`);
  }
  return abs;
}

function scanFormaDirectoryTree(rootAbs, currentAbs = rootAbs, prefix = '') {
  const entries = readdirSync(currentAbs, { withFileTypes: true });
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) {
      throw new Error(`Unexpected symbolic link in Forma runtime: ${rel}`);
    }
    if (FORBIDDEN_MCP_RE.test(entry.name)) {
      throw new Error(`Forbidden forma-mcp artifact found in Forma runtime: ${rel}`);
    }
    if (entry.isDirectory()) {
      scanFormaDirectoryTree(rootAbs, join(currentAbs, entry.name), rel);
    }
  }
}

function assertRegularFileInsideRoot(filePath, realRoot, label) {
  let st;
  try {
    st = lstatSync(filePath);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw new Error(`Missing Forma runtime file (${label}): ${filePath}`);
    }
    throw err;
  }
  if (st.isSymbolicLink()) {
    throw new Error(`Forma runtime file (${label}) must not be a symbolic link: ${filePath}`);
  }
  if (!st.isFile() || st.size <= 0) {
    throw new Error(`Forma runtime file (${label}) must be a non-empty regular file: ${filePath}`);
  }
  const realTarget = realpathSync(filePath);
  if (!realTarget.startsWith(realRoot + sep)) {
    throw new Error(`Forma runtime file (${label}) escapes runtime root via realpath: ${filePath}`);
  }
}

function verifyBundledFormaRuntime({
  formaDir,
  mode = 'bundled',
  verifyChecksums = true,
  allowRootSymlink = false,
}) {
  const candidateRoot = resolve(formaDir);
  let rootStat;
  try {
    rootStat = lstatSync(candidateRoot);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw new Error(`Bundled Forma runtime.json missing at ${join(candidateRoot, 'runtime.json')}`);
    }
    throw err;
  }

  if (rootStat.isSymbolicLink()) {
    if (!allowRootSymlink) {
      throw new Error(`Bundled Forma runtime root must not be a symbolic link: ${candidateRoot}`);
    }
  } else if (!rootStat.isDirectory()) {
    throw new Error(`Bundled Forma runtime root is not a directory: ${candidateRoot}`);
  }

  const effectiveRoot = rootStat.isSymbolicLink() ? realpathSync(candidateRoot) : candidateRoot;
  if (!statSync(effectiveRoot).isDirectory()) {
    throw new Error(`Bundled Forma runtime root is not a directory: ${effectiveRoot}`);
  }
  const realRoot = realpathSync(effectiveRoot);

  scanFormaDirectoryTree(effectiveRoot);

  const manifestPath = join(effectiveRoot, 'runtime.json');
  assertRegularFileInsideRoot(manifestPath, realRoot, 'runtime.json');

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    throw new Error(`Invalid JSON in Forma runtime.json (${manifestPath}): ${err.message}`);
  }

  if (!isPlainObject(manifest)) {
    throw new Error(`Forma runtime.json must be a JSON object: ${manifestPath}`);
  }
  if (manifest.schemaVersion !== 1) {
    throw new Error(`Unsupported Forma runtime.json schemaVersion: ${String(manifest.schemaVersion)}`);
  }
  if (manifest.distributionBoundary !== FORMA_DISTRIBUTION_BOUNDARY) {
    throw new Error(
      `Unsupported Forma runtime.json distributionBoundary: ${String(manifest.distributionBoundary)}`,
    );
  }
  if (Array.isArray(manifest.symlinks) && manifest.symlinks.length > 0) {
    throw new Error(`Forma runtime.json declares forbidden symlinks: ${manifest.symlinks.join(', ')}`);
  }
  if (typeof manifest.executable !== 'string' || !manifest.executable.trim()) {
    throw new Error('Forma runtime.json missing executable relative path');
  }
  if (FORBIDDEN_MCP_RE.test(manifest.executable)) {
    throw new Error(`Forbidden executable in Forma runtime.json: ${manifest.executable}`);
  }

  const exePath = assertSafeRuntimeRelPath(effectiveRoot, manifest.executable, 'executable');
  assertRegularFileInsideRoot(exePath, realRoot, 'executable');

  if (!isPlainObject(manifest.files)) {
    throw new Error('Forma runtime.json missing files integrity map');
  }
  if (!manifest.files[manifest.executable]) {
    throw new Error(`Forma runtime.json files map missing executable digest: ${manifest.executable}`);
  }
  if (!manifest.files.LICENSE) {
    throw new Error('Forma runtime.json files map missing LICENSE digest');
  }

  for (const [relFile, expectedSha] of Object.entries(manifest.files)) {
    if (FORBIDDEN_MCP_RE.test(relFile)) {
      throw new Error(`Forbidden forma-mcp entry in Forma runtime.json files map: ${relFile}`);
    }
    const absTarget = assertSafeRuntimeRelPath(effectiveRoot, relFile, `files[${relFile}]`);
    assertRegularFileInsideRoot(absTarget, realRoot, relFile);
    if (typeof expectedSha !== 'string' || !SHA256_HEX_RE.test(expectedSha)) {
      throw new Error(`Invalid SHA-256 digest in Forma runtime.json for ${relFile}`);
    }
    if (verifyChecksums) {
      const actualSha = sha256FileSync(absTarget);
      if (actualSha !== expectedSha) {
        throw new Error(`Forma runtime integrity mismatch for ${relFile}`);
      }
    }
  }

  return {
    available: true,
    mode,
    executable: exePath,
    runtimeRoot: effectiveRoot,
    licensePath: join(effectiveRoot, 'LICENSE'),
    version: typeof manifest.version === 'string' ? manifest.version : null,
    commit: typeof manifest.commit === 'string' ? manifest.commit : null,
    manifest,
    hint: null,
  };
}

function isUsableBinaryFile(filePath, { requireExec = false, platform = process.platform } = {}) {
  try {
    if (!existsSync(filePath)) return false;
    const st = statSync(filePath);
    if (!st.isFile()) return false;
    if (requireExec && platform !== 'win32') {
      accessSync(filePath, fsConstants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function findFormaOnPath({ env = process.env, platform = process.platform, whichFn = null } = {}) {
  const defaultExeName = platform === 'win32' ? 'forma.exe' : 'forma';
  if (typeof whichFn === 'function') {
    const found = whichFn(defaultExeName, { env, platform });
    if (typeof found === 'string' && found.trim()) {
      const resolved = resolve(found.trim());
      const base = basename(resolved);
      if (!FORBIDDEN_MCP_RE.test(base) && !(platform === 'win32' && /\.(?:cmd|bat)$/i.test(base))) {
        return resolved;
      }
    }
    return null;
  }

  const rawPath = env?.PATH ?? env?.Path ?? '';
  if (typeof rawPath !== 'string' || !rawPath.trim()) return null;

  const pathDelimiter = platform === 'win32' ? ';' : ':';
  // On Windows, Node 22 `execFile(..., { shell: false })` rejects `.cmd`/`.bat` with EINVAL (CVE-2024-27980).
  const candidateNames = platform === 'win32' ? ['forma.exe'] : ['forma'];

  for (const rawDir of rawPath.split(pathDelimiter)) {
    const trimmed = platform === 'win32'
      ? rawDir.trim().replace(/^"(.*)"$/, '$1')
      : rawDir.trim();
    if (!trimmed) continue;
    for (const name of candidateNames) {
      const candidate = join(trimmed, name);
      if (isUsableBinaryFile(candidate, { requireExec: true, platform })) {
        return resolve(candidate);
      }
    }
  }
  return null;
}

function buildUnavailableFormaResult(hint) {
  return {
    available: false,
    mode: 'unavailable',
    executable: null,
    runtimeRoot: null,
    licensePath: null,
    version: null,
    commit: null,
    manifest: null,
    hint,
  };
}

/**
 * Resolve & validate Phytory's standalone Forma CLI Base Managed Runtime.
 *
 * Runtime callers default to graceful degradation (`strict: false`) and skip
 * synchronous main-thread SHA-256 hashing (`verifyChecksums: false`).
 * Build/packaging/smoke scripts pass `strict: true, verifyChecksums: true`.
 */
export function resolveManagedFormaRuntime({
  runtimeDir,
  repoRoot,
  env = process.env,
  allowDevFallback = true,
  verifyChecksums = false,
  strict = false,
  platform = process.platform,
  whichFn = null,
} = {}) {
  const bundledFormaDir = runtimeDir ? join(resolve(runtimeDir), FORMA_RUNTIME_SUBDIR) : null;

  if (!allowDevFallback) {
    try {
      if (!bundledFormaDir) {
        throw new Error('runtimeDir is required to resolve bundled Forma runtime');
      }
      return verifyBundledFormaRuntime({
        formaDir: bundledFormaDir,
        mode: 'bundled',
        verifyChecksums,
        allowRootSymlink: false,
      });
    } catch (error) {
      if (strict) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      return buildUnavailableFormaResult(`Optional Forma CLI runtime is unavailable: ${reason}`);
    }
  }

  // Dev Tier 1a: runtimeDir/forma/runtime.json (if present)
  if (bundledFormaDir && existsSync(join(bundledFormaDir, 'runtime.json'))) {
    try {
      return verifyBundledFormaRuntime({
        formaDir: bundledFormaDir,
        mode: 'bundled',
        verifyChecksums,
        allowRootSymlink: true,
      });
    } catch (error) {
      if (strict) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      return buildUnavailableFormaResult(`Optional Forma CLI runtime is unavailable: ${reason}`);
    }
  }

  // Dev Tier 1b: repoRoot/.build/runtime/forma/runtime.json (if present, including worktree symlinks)
  if (repoRoot) {
    const devBuildFormaDir = join(resolve(repoRoot), '.build', 'runtime', FORMA_RUNTIME_SUBDIR);
    if (existsSync(join(devBuildFormaDir, 'runtime.json'))) {
      try {
        return verifyBundledFormaRuntime({
          formaDir: devBuildFormaDir,
          mode: 'dev-bundled',
          verifyChecksums,
          allowRootSymlink: true,
        });
      } catch (error) {
        if (strict) throw error;
        const reason = error instanceof Error ? error.message : String(error);
        return buildUnavailableFormaResult(`Optional Forma CLI runtime is unavailable: ${reason}`);
      }
    }
  }

  // Dev Tier 2: explicit PHYTORY_FORMA_BIN environment variable
  const envBin = typeof env?.PHYTORY_FORMA_BIN === 'string' ? env.PHYTORY_FORMA_BIN.trim() : '';
  if (envBin) {
    const resolvedEnvBin = resolve(envBin);
    if (
      !FORBIDDEN_MCP_RE.test(basename(resolvedEnvBin))
      && isUsableBinaryFile(resolvedEnvBin, { requireExec: false, platform })
    ) {
      return {
        available: true,
        mode: 'dev-env',
        executable: resolvedEnvBin,
        runtimeRoot: null,
        licensePath: null,
        version: null,
        commit: null,
        manifest: null,
        hint: null,
      };
    }
  }

  // Dev Tier 3: system PATH (`forma` / `forma.exe`)
  const pathExe = findFormaOnPath({ env, platform, whichFn });
  if (pathExe) {
    return {
      available: true,
      mode: 'system-path',
      executable: pathExe,
      runtimeRoot: null,
      licensePath: null,
      version: null,
      commit: null,
      manifest: null,
      hint: null,
    };
  }

  // Dev Tier 4: offline soft fallback (non-throwing)
  return buildUnavailableFormaResult(
    `Forma CLI runtime is unavailable in development mode. Run \`${FORMA_ASSEMBLY_HINT}\` or set PHYTORY_FORMA_BIN to enable run_forma.`,
  );
}
