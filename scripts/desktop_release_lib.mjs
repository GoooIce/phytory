#!/usr/bin/env node
/**
 * Shared pure helpers for desktop artifacts, final hashes, and manifests (ADR-0007).
 */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTreeReadOnly, setTreeWritable, sha256File } from './build_python_runtime.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(__dirname, '..');
export const GITHUB_REPO_SLUG = 'GoooIce/phytory';

export function parseReleaseTag(rawTag) {
  const tag = String(rawTag || '').trim();
  const match = /^v(\d+\.\d+\.\d+)(?:-(beta|rc)\.(\d+))?$/.exec(tag);
  if (!match) {
    throw new Error(`Invalid release tag "${tag}": expected vX.Y.Z or vX.Y.Z-beta.N`);
  }
  const baseVersion = match[1];
  const preKind = match[2] || null;
  const preNum = match[3] || null;
  const version = preKind ? `${baseVersion}-${preKind}.${preNum}` : baseVersion;
  const prerelease = Boolean(preKind);
  const channel = prerelease ? 'beta' : 'stable';
  return {
    tag,
    version,
    channel,
    prerelease,
  };
}

export function normalizeBuildVersion(rawVersionOrTag) {
  const s = String(rawVersionOrTag || '').trim();
  if (!s) {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'apps', 'desktop', 'package.json'), 'utf8'));
    return pkg.version;
  }
  return s.startsWith('v') ? s.slice(1) : s;
}

export function getArtifactNames(version, { unsigned = false } = {}) {
  const suffix = unsigned ? '-unsigned' : '';
  const winExe = `Phytory-${version}-win-x64-setup${suffix}.exe`;
  return {
    macZip: `Phytory-${version}-mac-arm64${suffix}.zip`,
    macDmg: `Phytory-${version}-mac-arm64${suffix}.dmg`,
    winExe,
  };
}

export function computeFileHashes(filePath) {
  const buf = readFileSync(filePath);
  return {
    size: buf.length,
    sha512: createHash('sha512').update(buf).digest('base64'),
    sha256: createHash('sha256').update(buf).digest('hex'),
  };
}

export function renderSha256Sums(fileEntries) {
  return (
    fileEntries
      .map((entry) => `${entry.sha256}  ${basename(entry.fileName || entry.path)}`)
      .join('\n') + '\n'
  );
}

/**
 * Classify a GitHub Release asset filename by platform/role so corresponding source
 * archives (e.g. `forma-v0.4.6-source.tar.gz`) are labeled `'source'` rather than `'win32-x64'`.
 */
export function classifyReleaseArtifactPlatform(fileName) {
  const name = basename(String(fileName || '').trim());
  if (!name) {
    throw new Error('Unable to classify release artifact platform for empty filename');
  }
  if (/-source\.(?:tar\.gz|tgz|zip)$/i.test(name)) {
    return 'source';
  }
  if (/-mac(?:[-.]|$)/i.test(name) || /\.(?:dmg|pkg)$/i.test(name)) {
    return 'darwin-arm64';
  }
  if (/-win(?:[-.]|$)/i.test(name) || /\.exe$/i.test(name)) {
    return 'win32-x64';
  }
  throw new Error(`Unable to classify release artifact platform for "${name}"`);
}

/**
 * Recompute SHA-256 `files` digests and `codesignedAt` in `<subRoot>/runtime.json`.
 * Returns `{ manifestPath, updatedFiles }` if `runtime.json` exists, or `null` otherwise.
 */
export function rehashSingleRuntimeManifest(subRoot, { manageReadOnly = true } = {}) {
  const resolvedRoot = resolve(subRoot);
  const manifestPath = join(resolvedRoot, 'runtime.json');
  if (!existsSync(manifestPath)) return null;

  const startedReadOnly =
    manageReadOnly
    && process.platform !== 'win32'
    && ((statSync(resolvedRoot).mode & 0o200) === 0 || (statSync(manifestPath).mode & 0o200) === 0);
  if (startedReadOnly) {
    setTreeWritable(resolvedRoot);
  } else {
    try {
      chmodSync(manifestPath, (statSync(manifestPath).mode & 0o777) | 0o200);
    } catch {
      /* best effort */
    }
  }

  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const updatedFiles = [];
    if (manifest.files && typeof manifest.files === 'object') {
      for (const rel of Object.keys(manifest.files)) {
        const targetFile = resolve(resolvedRoot, rel);
        if (existsSync(targetFile) && statSync(targetFile).isFile()) {
          manifest.files[rel] = sha256File(targetFile);
          updatedFiles.push(rel);
        }
      }
      manifest.codesignedAt = new Date().toISOString();
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    }
    return { manifestPath, updatedFiles };
  } finally {
    if (startedReadOnly) {
      setTreeReadOnly(resolvedRoot);
    }
  }
}

/**
 * Recompute SHA-256 `files` digests and `codesignedAt` in `python/runtime.json` and
 * `forma/runtime.json` after Windows SignPath overlays signed core PEs.
 */
export function rehashRuntimeManifests(runtimeDir, { subdirs = ['python', 'forma'] } = {}) {
  const updated = [];
  for (const subdir of subdirs) {
    const result = rehashSingleRuntimeManifest(resolve(runtimeDir, subdir));
    if (result) {
      updated.push({ subdir, ...result });
    }
  }
  return updated;
}

export function buildReleaseManifest({
  tag,
  version,
  channel,
  commit,
  signingModeWin,
  signingModeMac,
  artifacts,
  standaloneTag,
  pythonVersion,
  formaVersion,
  formaTag,
  formaCommit,
  formaLicense,
  formaSourceArchive,
}) {
  const toolchain = {
    standaloneTag,
    pythonVersion,
    ...(formaVersion ? { formaVersion } : {}),
    ...(formaTag ? { formaTag } : {}),
    ...(formaCommit ? { formaCommit } : {}),
    ...(formaLicense ? { formaLicense } : {}),
    ...(formaSourceArchive ? { formaSourceArchive } : {}),
  };
  return {
    schemaVersion: 1,
    repository: GITHUB_REPO_SLUG,
    tag,
    version,
    channel,
    commit,
    signing: {
      mac: signingModeMac,
      win: signingModeWin,
    },
    toolchain,
    builtAt: new Date().toISOString(),
    artifacts: artifacts.map((item) => ({
      name: basename(item.fileName || item.path),
      platform: item.platform,
      size: item.size,
      sha256: item.sha256,
      sha512: item.sha512,
    })),
  };
}
