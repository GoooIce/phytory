#!/usr/bin/env node
/**
 * Cross-platform builder for Phytory's standalone Forma CLI Base Managed Runtime (ADR-0021).
 *
 * Downloads & SHA-256 verifies the pinned platform archive and corresponding source tarball
 * from `packaging/forma-runtime/forma-standalone.json`, extracts ONLY the single `forma` /
 * `forma.exe` CLI executable (discarding `forma-mcp`) and verbatim `LICENSE`, asserts zero
 * symlinks and macOS arm64 thin Mach-O (`machOCount === 1`, `fatCount === 0`), writes
 * `runtime.json` with SHA-256 integrity checksums, and locks the runtime directory read-only.
 */
import {
  chmodSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { gunzipSync, inflateRawSync } from 'node:zlib';
import {
  REPO_ROOT,
  scanMachOBinaries,
  setTreeReadOnly,
  setTreeWritable,
  sha256File,
  walkTreeEntries,
} from './build_python_runtime.mjs';

export { REPO_ROOT };

export const FORMA_RUNTIME_SUBDIR = 'forma';
export const DEFAULT_FORMA_MANIFEST = join(
  REPO_ROOT,
  'packaging',
  'forma-runtime',
  'forma-standalone.json',
);

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function normalizeArchiveEntryPath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.length === 0) return null;
  if (rawPath.includes('\0') || rawPath.includes('\\')) return null;
  let cleaned = rawPath;
  while (cleaned.startsWith('./')) cleaned = cleaned.slice(2);
  if (!cleaned || cleaned.startsWith('/') || /^[A-Za-z]:/.test(cleaned)) return null;
  const trimmed = cleaned.endsWith('/') ? cleaned.slice(0, -1) : cleaned;
  const segments = trimmed.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return null;
  return trimmed;
}

function readTarString(buf, start, length) {
  let end = start;
  const max = start + length;
  while (end < max && buf[end] !== 0) end += 1;
  return buf.subarray(start, end).toString('utf8');
}

function readTarSize(buf, offset) {
  const first = buf[offset];
  if ((first & 0x80) !== 0) {
    let value = 0;
    for (let i = 1; i < 12; i += 1) {
      value = value * 256 + buf[offset + i];
    }
    return value;
  }
  const raw = readTarString(buf, offset, 12).trim();
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 8);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid tar entry size field: ${JSON.stringify(raw)}`);
  }
  return parsed;
}

function parsePaxRecords(buf) {
  const attrs = {};
  const text = buf.toString('utf8');
  let pos = 0;
  while (pos < text.length) {
    const spaceIdx = text.indexOf(' ', pos);
    if (spaceIdx <= pos) break;
    const recLen = Number.parseInt(text.slice(pos, spaceIdx), 10);
    if (!Number.isInteger(recLen) || recLen <= 0) break;
    const record = text.slice(spaceIdx + 1, pos + recLen);
    const trimmed = record.endsWith('\n') ? record.slice(0, -1) : record;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx > 0) {
      attrs[trimmed.slice(0, eqIdx)] = trimmed.slice(eqIdx + 1);
    }
    pos += recLen;
  }
  return attrs;
}

function isZeroBlock(buf, offset) {
  for (let i = 0; i < 512; i += 1) {
    if (buf[offset + i] !== 0) return false;
  }
  return true;
}

/**
 * Pure-Node single-file extractor for `.tar.gz` archives (supports ustar, PAX, GNU LongName).
 * Never extracts non-matching entries or symlinks to disk.
 */
export function extractSingleFileFromTarGz({
  archivePath,
  matchEntry,
  destPath,
  mode = null,
}) {
  const tarBuf = gunzipSync(readFileSync(archivePath));
  let offset = 0;
  let nextPax = null;
  let nextLongName = null;
  let matched = null;

  while (offset + 512 <= tarBuf.length) {
    if (isZeroBlock(tarBuf, offset)) break;

    const rawName = readTarString(tarBuf, offset, 100);
    const rawPrefix = readTarString(tarBuf, offset + 345, 155);
    const typeByte = tarBuf[offset + 156];
    const typeflag = typeByte === 0 ? '0' : String.fromCharCode(typeByte);
    let size = readTarSize(tarBuf, offset + 124);

    let fullName = rawPrefix ? `${rawPrefix}/${rawName}` : rawName;
    if (nextLongName !== null) {
      fullName = nextLongName;
      nextLongName = null;
    }
    if (nextPax !== null) {
      if (typeof nextPax.path === 'string') fullName = nextPax.path;
      if (typeof nextPax.size === 'string') {
        const paxSize = Number.parseInt(nextPax.size, 10);
        if (Number.isInteger(paxSize) && paxSize >= 0) size = paxSize;
      }
      nextPax = null;
    }

    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > tarBuf.length) {
      throw new Error(`Truncated tar entry payload for ${fullName}`);
    }
    const payload = tarBuf.subarray(dataStart, dataEnd);
    const paddedSize = Math.ceil(size / 512) * 512;
    offset = dataStart + paddedSize;

    if (typeflag === 'x') {
      nextPax = parsePaxRecords(payload);
      continue;
    }
    if (typeflag === 'g') {
      continue;
    }
    if (typeflag === 'L') {
      nextLongName = payload.toString('utf8').replace(/\0+$/, '');
      continue;
    }
    if (typeflag === '5') {
      continue;
    }

    const normalized = normalizeArchiveEntryPath(fullName);
    if (!normalized) continue;
    if (!matchEntry(normalized)) continue;

    if (typeflag !== '0') {
      throw new Error(`Refusing non-regular tar entry (typeflag=${typeflag}) for matched path: ${normalized}`);
    }
    if (matched !== null) {
      throw new Error(`Multiple tar entries matched target extraction rule: ${matched.path}, ${normalized}`);
    }
    matched = { path: normalized, content: Buffer.from(payload) };
  }

  if (!matched) {
    throw new Error(`Expected entry not found in tar.gz archive: ${archivePath}`);
  }

  mkdirSync(dirname(destPath), { recursive: true });
  writeFileSync(destPath, matched.content);
  if (mode !== null && process.platform !== 'win32') {
    chmodSync(destPath, mode);
  }
  return { entryPath: matched.path, bytes: matched.content.length };
}

function findZipEocdOffset(buf) {
  if (buf.length < 22) {
    throw new Error('Archive is smaller than minimum ZIP EOCD header');
  }
  const minOffset = Math.max(0, buf.length - 65557);
  for (let pos = buf.length - 22; pos >= minOffset; pos -= 1) {
    if (buf.readUInt32LE(pos) === EOCD_SIG) {
      const commentLen = buf.readUInt16LE(pos + 20);
      if (pos + 22 + commentLen === buf.length) return pos;
    }
  }
  throw new Error('ZIP End of Central Directory record not found');
}

/**
 * Pure-Node single-file extractor for standard `.zip` archives (STORE & DEFLATE).
 * Validates Central Directory bounds, rejects symlinks and traversal, verifies CRC32,
 * and writes ONLY the exact matching entry.
 */
export function extractSingleFileFromZip({
  archivePath,
  entryName,
  destPath,
  mode = null,
}) {
  const buf = readFileSync(archivePath);
  const eocdOffset = findZipEocdOffset(buf);
  const diskNumber = buf.readUInt16LE(eocdOffset + 4);
  const cdDisk = buf.readUInt16LE(eocdOffset + 6);
  const diskEntries = buf.readUInt16LE(eocdOffset + 8);
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (diskNumber !== 0 || cdDisk !== 0 || diskEntries !== totalEntries) {
    throw new Error('Multi-disk ZIP archives are not supported');
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('ZIP64 archives are not supported');
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('ZIP Central Directory bounds exceed archive');
  }

  let pos = cdOffset;
  let matched = null;

  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > cdOffset + cdSize || buf.readUInt32LE(pos) !== CD_SIG) {
      throw new Error('Malformed ZIP Central Directory record');
    }
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const expectedCrc = buf.readUInt32LE(pos + 16);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const externalAttrs = buf.readUInt32LE(pos + 38);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);

    const recordEnd = pos + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdOffset + cdSize) {
      throw new Error('ZIP Central Directory record overruns directory bounds');
    }
    const rawName = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos = recordEnd;

    if (rawName.endsWith('/')) continue;
    const normalized = normalizeArchiveEntryPath(rawName);
    if (!normalized) {
      throw new Error(`Unsafe ZIP archive entry path rejected: ${rawName}`);
    }
    if (normalized !== entryName) continue;

    if ((flags & 0x0001) !== 0) {
      throw new Error(`Encrypted ZIP entry not supported: ${normalized}`);
    }
    const unixMode = (externalAttrs >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new Error(`Symlink ZIP entry rejected for ${normalized}`);
    }
    if (matched !== null) {
      throw new Error(`Duplicate ZIP entry rejected: ${normalized}`);
    }
    if (localHeaderOffset + 30 > cdOffset || buf.readUInt32LE(localHeaderOffset) !== LFH_SIG) {
      throw new Error(`Invalid ZIP Local File Header for ${normalized}`);
    }
    const lfhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lfhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > cdOffset) {
      throw new Error(`ZIP compressed payload out of bounds for ${normalized}`);
    }
    const compressed = buf.subarray(dataStart, dataEnd);
    let content;
    if (method === 0) {
      content = Buffer.from(compressed);
    } else if (method === 8) {
      content = inflateRawSync(compressed);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${normalized}`);
    }
    if (content.length !== uncompressedSize) {
      throw new Error(`ZIP uncompressed size mismatch for ${normalized}`);
    }
    const actualCrc = computeCrc32(content);
    if (actualCrc !== expectedCrc) {
      throw new Error(`ZIP CRC32 mismatch for ${normalized}`);
    }
    matched = { path: normalized, content };
  }

  if (!matched) {
    throw new Error(`Expected entry "${entryName}" not found in ZIP archive: ${archivePath}`);
  }

  mkdirSync(dirname(destPath), { recursive: true });
  writeFileSync(destPath, matched.content);
  if (mode !== null && process.platform !== 'win32') {
    chmodSync(destPath, mode);
  }
  return { entryPath: matched.path, bytes: matched.content.length };
}

async function downloadFileVerified(url, destPath, expectedSha256, fetchFn = fetch) {
  if (typeof expectedSha256 !== 'string' || !SHA256_HEX_RE.test(expectedSha256)) {
    throw new Error(`Invalid expected SHA-256 digest for ${url}: ${String(expectedSha256)}`);
  }
  if (existsSync(destPath)) {
    const actual = sha256File(destPath);
    if (actual === expectedSha256) {
      return { cached: true, sha256: actual };
    }
    rmSync(destPath, { force: true });
  }
  mkdirSync(dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.part`;
  rmSync(tmpPath, { force: true });

  try {
    const response = await fetchFn(url, { redirect: 'follow' });
    if (!response.ok) {
      throw new Error(`Failed to download ${url}: HTTP ${response.status} ${response.statusText}`);
    }
    if (response.body) {
      await pipeline(Readable.fromWeb(response.body), createWriteStream(tmpPath));
    } else {
      const buf = Buffer.from(await response.arrayBuffer());
      writeFileSync(tmpPath, buf);
    }
    const actual = sha256File(tmpPath);
    if (actual !== expectedSha256) {
      throw new Error(`SHA-256 mismatch for ${url}: expected ${expectedSha256}, got ${actual}`);
    }
    renameSync(tmpPath, destPath);
    return { cached: false, sha256: actual };
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
}

export function verifyAssembledFormaRuntime({
  formaRoot,
  target,
  executable,
  coreIntegrityFiles = [executable, 'LICENSE'],
}) {
  const resolvedRoot = resolve(formaRoot);
  const entries = walkTreeEntries(resolvedRoot);
  const symlinks = entries.filter((entry) => entry.kind === 'symlink');
  if (symlinks.length > 0) {
    throw new Error(`Unexpected symlinks in Forma runtime: ${symlinks.map((s) => s.rel).join(', ')}`);
  }

  const allowedFiles = new Set([executable, ...coreIntegrityFiles, 'runtime.json']);
  for (const entry of entries) {
    if (/forma-mcp/i.test(entry.rel)) {
      throw new Error(`Forbidden forma-mcp artifact found in Forma runtime: ${entry.rel}`);
    }
    if (entry.kind === 'dir') {
      throw new Error(`Unexpected subdirectory in Forma runtime: ${entry.rel}`);
    }
    if (!allowedFiles.has(entry.rel)) {
      throw new Error(`Unexpected file in Forma runtime: ${entry.rel}`);
    }
  }

  for (const rel of [executable, ...coreIntegrityFiles]) {
    const abs = resolve(resolvedRoot, rel);
    if (!existsSync(abs) || !statSync(abs).isFile() || statSync(abs).size === 0) {
      throw new Error(`Required Forma runtime file missing or empty: ${rel}`);
    }
  }

  const machO = scanMachOBinaries(resolvedRoot);
  if (target === 'darwin-arm64') {
    if (machO.fatCount !== 0) {
      throw new Error(
        `Expected fatCount === 0 for darwin-arm64 thin Mach-O, found ${machO.fatCount}: ${machO.fatFiles.map((f) => f.rel).join(', ')}`,
      );
    }
    if (machO.machOCount !== 1 || machO.machOFiles[0]?.rel !== executable) {
      throw new Error(
        `Expected exactly 1 thin Mach-O executable (${executable}) for darwin-arm64, found machOCount=${machO.machOCount}`,
      );
    }
  }

  return {
    machOCount: machO.machOCount,
    fatCount: machO.fatCount,
    symlinks: [],
  };
}

export function buildFormaRuntimeManifest({
  formaRoot,
  target,
  version,
  tag,
  commit,
  license,
  distributionBoundary,
  executable,
  coreIntegrityFiles = [executable, 'LICENSE'],
  machOCount = 0,
  fatCount = 0,
}) {
  const files = {};
  for (const rel of [executable, ...coreIntegrityFiles]) {
    const normalized = rel.split('\\').join('/');
    if (files[normalized]) continue;
    const abs = resolve(formaRoot, normalized);
    if (!existsSync(abs) || !statSync(abs).isFile()) {
      throw new Error(`Required file missing when generating Forma runtime.json: ${normalized}`);
    }
    files[normalized] = sha256File(abs);
  }
  if (!files[executable.split('\\').join('/')]) {
    throw new Error(`Executable missing when generating Forma runtime.json: ${executable}`);
  }
  if (!files.LICENSE) {
    throw new Error('LICENSE missing when generating Forma runtime.json');
  }
  return {
    schemaVersion: 1,
    target,
    version,
    tag,
    commit,
    license,
    distributionBoundary,
    executable,
    machOCount,
    fatCount,
    symlinks: [],
    builtAt: new Date().toISOString(),
    files,
  };
}

function assertSafeRuntimeRelPath(rootAbs, relPath, label) {
  if (typeof relPath !== 'string' || !relPath.trim()) {
    throw new Error(`Forma runtime.json missing ${label} relative path`);
  }
  if (relPath.includes('\0') || relPath.includes('\\') || relPath.startsWith('/') || /^[A-Za-z]:/.test(relPath)) {
    throw new Error(`Forma runtime.json ${label} is invalid: ${relPath}`);
  }
  const abs = resolve(rootAbs, relPath);
  if (!abs.startsWith(rootAbs + sep)) {
    throw new Error(`Forma runtime.json ${label} escapes runtime root: ${relPath}`);
  }
  return abs;
}

/**
 * Strictly reads and verifies an assembled `runtime/forma/runtime.json` bundle.
 * Rejects path escapes, missing files, `forma-mcp`, missing `LICENSE`, and SHA-256 mismatches.
 */
export function readAndVerifyFormaRuntime({
  runtimeDir,
  verifyChecksums = true,
} = {}) {
  if (!runtimeDir) {
    throw new Error('runtimeDir is required to verify bundled Forma runtime');
  }
  const formaRoot = join(resolve(runtimeDir), FORMA_RUNTIME_SUBDIR);
  const manifestPath = join(formaRoot, 'runtime.json');
  if (!existsSync(manifestPath)) {
    throw new Error(`Bundled Forma runtime.json missing at ${manifestPath}`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (manifest.schemaVersion !== 1) {
    throw new Error(`Unsupported Forma runtime.json schemaVersion: ${String(manifest.schemaVersion)}`);
  }
  if (/forma-mcp/i.test(String(manifest.executable || ''))) {
    throw new Error(`Forbidden executable in Forma runtime.json: ${manifest.executable}`);
  }

  const exePath = assertSafeRuntimeRelPath(formaRoot, manifest.executable, 'executable');
  if (!existsSync(exePath) || !statSync(exePath).isFile()) {
    throw new Error(`Managed Forma executable missing: ${exePath}`);
  }

  if (!manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
    throw new Error('Forma runtime.json missing files integrity map');
  }
  if (!manifest.files[manifest.executable]) {
    throw new Error(`Forma runtime.json files map missing executable digest: ${manifest.executable}`);
  }
  if (!manifest.files.LICENSE) {
    throw new Error('Forma runtime.json files map missing LICENSE digest');
  }

  for (const [relFile, expectedSha] of Object.entries(manifest.files)) {
    const absTarget = assertSafeRuntimeRelPath(formaRoot, relFile, `files[${relFile}]`);
    if (!existsSync(absTarget) || !statSync(absTarget).isFile()) {
      throw new Error(`Missing Forma runtime file for integrity check: ${relFile}`);
    }
    if (verifyChecksums) {
      if (typeof expectedSha !== 'string' || !SHA256_HEX_RE.test(expectedSha)) {
        throw new Error(`Invalid SHA-256 digest in Forma runtime.json for ${relFile}`);
      }
      const actualSha = sha256File(absTarget);
      if (actualSha !== expectedSha) {
        throw new Error(`Forma runtime integrity mismatch for ${relFile}`);
      }
    }
  }

  return {
    mode: 'bundled',
    runtimeRoot: formaRoot,
    manifestPath,
    executable: exePath,
    licensePath: join(formaRoot, 'LICENSE'),
    version: manifest.version,
    commit: manifest.commit,
    manifest,
  };
}

export async function assembleFormaRuntime({
  target = `${process.platform}-${process.arch}`,
  outDir = join(REPO_ROOT, '.build', 'runtime'),
  cacheDir = join(REPO_ROOT, '.cache', 'forma-runtime'),
  standaloneManifestPath = DEFAULT_FORMA_MANIFEST,
  fetchFn = fetch,
  readOnly = true,
} = {}) {
  const standaloneManifest = JSON.parse(readFileSync(standaloneManifestPath, 'utf8'));
  const targetSpec = standaloneManifest.targets?.[target];
  if (!targetSpec) {
    throw new Error(`Unsupported Forma runtime target: ${target}`);
  }
  if (
    !Array.isArray(targetSpec.extractOnly)
    || targetSpec.extractOnly.length !== 1
    || targetSpec.extractOnly[0] !== targetSpec.executable
    || /forma-mcp/i.test(targetSpec.executable)
  ) {
    throw new Error(`Invalid extractOnly specification for Forma target ${target}`);
  }
  const sourceSpec = standaloneManifest.source;
  if (!sourceSpec?.url || !sourceSpec?.sha256) {
    throw new Error('Forma standalone manifest missing corresponding source url/sha256');
  }

  const resolvedOutDir = resolve(outDir);
  const resolvedCacheDir = resolve(cacheDir);
  const formaRoot = join(resolvedOutDir, FORMA_RUNTIME_SUBDIR);
  const stageDir = join(resolvedOutDir, '.forma-stage');

  const binArchiveFilename = decodeURIComponent(new URL(targetSpec.url).pathname.split('/').pop());
  const cachedBinArchive = join(resolvedCacheDir, binArchiveFilename);
  const sourceFilename = sourceSpec.filename || `forma-${standaloneManifest.tag}-source.tar.gz`;
  const cachedSourceArchive = join(resolvedCacheDir, sourceFilename);

  const binDl = await downloadFileVerified(targetSpec.url, cachedBinArchive, targetSpec.sha256, fetchFn);
  const srcDl = await downloadFileVerified(sourceSpec.url, cachedSourceArchive, sourceSpec.sha256, fetchFn);

  if (existsSync(stageDir)) {
    setTreeWritable(stageDir);
    rmSync(stageDir, { recursive: true, force: true });
  }
  mkdirSync(stageDir, { recursive: true });

  try {
    const exeDest = join(stageDir, targetSpec.executable);
    const exeMode = target === 'darwin-arm64' ? 0o755 : 0o644;
    if (targetSpec.archiveFormat === 'tar.gz') {
      extractSingleFileFromTarGz({
        archivePath: cachedBinArchive,
        matchEntry: (entryPath) => entryPath === targetSpec.executable,
        destPath: exeDest,
        mode: exeMode,
      });
    } else if (targetSpec.archiveFormat === 'zip') {
      extractSingleFileFromZip({
        archivePath: cachedBinArchive,
        entryName: targetSpec.executable,
        destPath: exeDest,
        mode: exeMode,
      });
    } else {
      throw new Error(`Unsupported Forma archiveFormat: ${String(targetSpec.archiveFormat)}`);
    }

    const licenseEntry = sourceSpec.licenseEntry || 'LICENSE';
    extractSingleFileFromTarGz({
      archivePath: cachedSourceArchive,
      matchEntry: (entryPath) => {
        if (entryPath === licenseEntry) return true;
        const parts = entryPath.split('/');
        return parts.length === 2 && parts[1] === licenseEntry;
      },
      destPath: join(stageDir, 'LICENSE'),
      mode: 0o644,
    });

    const coreIntegrityFiles = targetSpec.coreIntegrityFiles || [targetSpec.executable, 'LICENSE'];
    const machOStats = verifyAssembledFormaRuntime({
      formaRoot: stageDir,
      target,
      executable: targetSpec.executable,
      coreIntegrityFiles,
    });

    const manifest = buildFormaRuntimeManifest({
      formaRoot: stageDir,
      target,
      version: standaloneManifest.version,
      tag: standaloneManifest.tag,
      commit: standaloneManifest.commit,
      license: standaloneManifest.license,
      distributionBoundary: standaloneManifest.distributionBoundary,
      executable: targetSpec.executable,
      coreIntegrityFiles,
      machOCount: machOStats.machOCount,
      fatCount: machOStats.fatCount,
    });
    writeFileSync(join(stageDir, 'runtime.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    if (existsSync(formaRoot)) {
      setTreeWritable(formaRoot);
      rmSync(formaRoot, { recursive: true, force: true });
    }
    renameSync(stageDir, formaRoot);

    if (readOnly) {
      setTreeReadOnly(formaRoot);
    }

    return {
      ok: true,
      target,
      formaRoot,
      archiveCached: binDl.cached,
      sourceCached: srcDl.cached,
      machOStats,
      manifest,
    };
  } catch (err) {
    if (existsSync(stageDir)) {
      setTreeWritable(stageDir);
      rmSync(stageDir, { recursive: true, force: true });
    }
    throw err;
  }
}

/**
 * Download and SHA-256 verify the pinned Forma corresponding source archive (GPLv3 §6)
 * into `destDir/<source.filename>` for GitHub Release distribution.
 */
export async function downloadFormaSourceArchive({
  destDir,
  standaloneManifestPath = DEFAULT_FORMA_MANIFEST,
  fetchFn = fetch,
} = {}) {
  if (!destDir) {
    throw new Error('destDir is required to download Forma corresponding source archive');
  }
  const standaloneManifest = JSON.parse(readFileSync(standaloneManifestPath, 'utf8'));
  const sourceSpec = standaloneManifest.source;
  if (!sourceSpec?.url || !sourceSpec?.sha256) {
    throw new Error('Forma standalone manifest missing corresponding source url/sha256');
  }
  const filename = sourceSpec.filename || `forma-${standaloneManifest.tag}-source.tar.gz`;
  const destPath = join(resolve(destDir), filename);
  const dl = await downloadFileVerified(sourceSpec.url, destPath, sourceSpec.sha256, fetchFn);
  return {
    ok: true,
    filename,
    destPath,
    sha256: dl.sha256,
    cached: dl.cached,
    version: standaloneManifest.version,
    tag: standaloneManifest.tag,
    commit: standaloneManifest.commit,
    license: standaloneManifest.license,
  };
}

function parseCliArgs(argv) {
  const opts = {
    target: `${process.platform}-${process.arch}`,
    outDir: join(REPO_ROOT, '.build', 'runtime'),
    cacheDir: join(REPO_ROOT, '.cache', 'forma-runtime'),
    readOnly: true,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--target') opts.target = argv[++i];
    else if (arg === '--out-dir') opts.outDir = resolve(argv[++i]);
    else if (arg === '--cache-dir') opts.cacheDir = resolve(argv[++i]);
    else if (arg === '--writable') opts.readOnly = false;
    else if (arg === '--read-only') opts.readOnly = true;
    else if (arg === '--json') opts.json = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseCliArgs(process.argv.slice(2));
  assembleFormaRuntime(opts)
    .then((result) => {
      if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(
          `[forma-runtime] assembled target=${result.target} formaRoot=${result.formaRoot} version=${result.manifest.version} machO=${result.machOStats.machOCount} fat=${result.machOStats.fatCount}`,
        );
      }
    })
    .catch((err) => {
      console.error(`[forma-runtime] failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
      process.exit(1);
    });
}
