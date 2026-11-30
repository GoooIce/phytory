#!/usr/bin/env node
/**
 * Shared pure helpers for desktop artifacts, final hashes, and manifests (ADR-0007).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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
}) {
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
    toolchain: {
      standaloneTag,
      pythonVersion,
    },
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
