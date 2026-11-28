#!/usr/bin/env node
/**
 * Shared pure helpers for Phytory D8 desktop builds, manifests, feeds, and policy (#335 / ADR 0043).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(__dirname, '..');
const require = createRequire(join(REPO_ROOT, 'apps', 'desktop', 'package.json'));

function getJsYaml() {
  return require('js-yaml');
}

export const GITHUB_REPO_SLUG = 'GoooIce/phytory';
export const RELEASE_PAGES_BASE = 'https://goooice.github.io/phytory/feeds';
export const RELEASE_DOWNLOAD_BASE = 'https://github.com/GoooIce/phytory/releases/download';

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
  const feedChannel = prerelease ? 'beta' : 'latest';
  return {
    tag,
    version,
    channel,
    feedChannel,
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
    winBlockmap: `${winExe}.blockmap`,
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

export function targetFeedSubdir(platform) {
  if (platform === 'darwin' || platform === 'mac-arm64') return 'mac-arm64';
  if (platform === 'win32' || platform === 'win-x64') return 'win-x64';
  throw new Error(`Unsupported target platform for feed: ${platform}`);
}

export function feedFileName(feedChannel, platform) {
  const base = feedChannel === 'beta' ? 'beta' : 'latest';
  return platform === 'darwin' || platform === 'mac-arm64' ? `${base}-mac.yml` : `${base}.yml`;
}

export function renderAppUpdateYml({
  platform,
  channel = 'beta',
  signingMode,
  pagesBase = RELEASE_PAGES_BASE,
} = {}) {
  const yaml = getJsYaml();
  const subdir = targetFeedSubdir(platform);
  const feedChan = channel === 'stable' ? 'latest' : 'beta';
  const doc = {
    provider: 'generic',
    url: `${pagesBase.replace(/\/+$/, '')}/${subdir}/`,
    channel: feedChan,
    updaterCacheDirName: 'phytory-updater',
  };
  if ((platform === 'win32' || platform === 'win-x64') && signingMode === 'win-signpath') {
    doc.publisherName = ['SignPath Foundation'];
  }
  return yaml.dump(doc, { lineWidth: -1, noRefs: true });
}

export function renderGenericUpdateFeed({
  tag,
  version,
  files,
  releaseDate = new Date().toISOString(),
  downloadBase = RELEASE_DOWNLOAD_BASE,
} = {}) {
  const yaml = getJsYaml();
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('renderGenericUpdateFeed requires at least one file entry');
  }
  const normalizedBase = `${downloadBase.replace(/\/+$/, '')}/${tag}/`;
  const yamlFiles = files.map((entry) => {
    const fileUrl = entry.url || `${normalizedBase}${basename(entry.path)}`;
    const out = {
      url: fileUrl,
      sha512: entry.sha512,
      size: entry.size,
    };
    if (Number.isFinite(entry.blockMapSize)) {
      out.blockMapSize = entry.blockMapSize;
    }
    return out;
  });
  const primary = yamlFiles[0];
  const doc = {
    version,
    files: yamlFiles,
    path: primary.url,
    sha512: primary.sha512,
    releaseDate,
  };
  return yaml.dump(doc, { indent: 2, lineWidth: -1, noRefs: true });
}

export function validatePolicyPayload(payload, allowedPageOrigins) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Policy payload must be a JSON object');
  }
  if (payload.downloadUrl) {
    const parsed = new URL(payload.downloadUrl);
    if (parsed.protocol !== 'https:') {
      throw new Error(`Policy downloadUrl must use HTTPS: ${payload.downloadUrl}`);
    }
    if (!allowedPageOrigins.includes(parsed.origin)) {
      throw new Error(`Policy downloadUrl origin ${parsed.origin} not in allowedPageOrigins`);
    }
  }
  return payload;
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
