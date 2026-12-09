/**
 * Deterministic Central-Directory ZIP writer and SHA-256 `integrity.sha256` builder
 * backed directly by MIT Base's canonical `zip-archive.mjs` contract (ADR-0024).
 *
 * Enforces:
 *   - UTF-16 code-point deterministic POSIX entry sorting & UTF-8 0x0800 flags
 *   - Strict relative path, traversal, backslash, NUL, directory, and native binary rejection
 *   - Duplicate entry rejection
 *   - Single-entry (64 MiB), total uncompressed (256 MiB), and non-ZIP64 (< 0xffff) entry caps
 */
import { createHash } from 'node:crypto';
import {
  ZipArchiveError,
  computeCrc32,
  createZipArchive,
  isNativeBinaryPath,
  parseZipArchive,
  validateArchiveEntryPath as validateRawArchiveEntryPath,
} from './zip-archive.mjs';

export const NATIVE_BINARY_EXT_RE = /\.(?:so|dylib|pyd|dll|exe|node)$|\.so(?:\.\d+)+$/i;
export const MAX_SINGLE_ENTRY_BYTES = 64 * 1024 * 1024;
export const MAX_TOTAL_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;
export const MAX_NON_ZIP64_ENTRIES = 0xfffe;

export {
  ZipArchiveError,
  computeCrc32,
  isNativeBinaryPath,
  parseZipArchive,
};

export class ZipWriterError extends ZipArchiveError {
  constructor(code, message) {
    super(code, message);
    this.name = 'ZipWriterError';
  }
}

export function sha256Hex(content) {
  const buf = Buffer.isBuffer(content)
    ? content
    : content instanceof Uint8Array
      ? Buffer.from(content.buffer, content.byteOffset, content.byteLength)
      : Buffer.from(String(content ?? ''), 'utf8');
  return createHash('sha256').update(buf).digest('hex');
}

export function comparePosixCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function validateArchiveEntryPath(rawPath) {
  if (typeof rawPath === 'string' && rawPath.endsWith('/')) {
    throw new ZipWriterError('ERR_ZIP_UNSAFE_PATH', `Archive file entry must not end with slash: ${rawPath}`);
  }
  try {
    return validateRawArchiveEntryPath(rawPath, { allowDirectory: false }).path;
  } catch (err) {
    if (err instanceof ZipArchiveError) {
      throw new ZipWriterError(err.code, err.message);
    }
    throw new ZipWriterError('ERR_ZIP_UNSAFE_PATH', err instanceof Error ? err.message : String(err));
  }
}

/**
 * Build deterministic `integrity.sha256` covering every non-integrity entry in
 * UTF-16 code-point sorted order (`<64-hex>  <posix-rel-path>\n`).
 */
export function buildIntegrityManifest(entries) {
  if (!Array.isArray(entries)) {
    throw new ZipWriterError('ERR_ZIP_INVALID_INPUT', 'Archive entries must be an array');
  }
  const seen = new Set();
  const normalized = [];
  for (const entry of entries) {
    const rawPath = String(entry?.path ?? '');
    if (rawPath === 'integrity.sha256') continue;
    const cleanPath = validateArchiveEntryPath(rawPath);
    if (seen.has(cleanPath)) {
      throw new ZipWriterError('ERR_ZIP_DUPLICATE_ENTRY', `Duplicate entry in integrity manifest: ${cleanPath}`);
    }
    seen.add(cleanPath);
    normalized.push({ path: cleanPath, hash: sha256Hex(entry.content) });
  }
  normalized.sort((a, b) => comparePosixCodePoint(a.path, b.path));
  return normalized.map((item) => `${item.hash}  ${item.path}\n`).join('');
}

/**
 * Create a deterministic standard non-ZIP64 `.phytorypack` ZIP buffer.
 */
export function createDeterministicZip(
  entries,
  {
    compress = true,
    maxEntryBytes = MAX_SINGLE_ENTRY_BYTES,
    maxTotalBytes = MAX_TOTAL_UNCOMPRESSED_BYTES,
    maxEntries = MAX_NON_ZIP64_ENTRIES,
  } = {},
) {
  if (!Array.isArray(entries)) {
    throw new ZipWriterError('ERR_ZIP_INVALID_INPUT', 'Archive entries must be an array');
  }
  const effectiveMaxEntries = Math.min(MAX_NON_ZIP64_ENTRIES, Math.max(0, Number(maxEntries) || 0));
  if (entries.length > effectiveMaxEntries || entries.length >= 0xffff) {
    throw new ZipWriterError(
      'ERR_ZIP_TOO_MANY_ENTRIES',
      `Archive entry count ${entries.length} exceeds standard non-ZIP64 limit (${effectiveMaxEntries})`,
    );
  }

  const sorted = [...entries].sort((a, b) => comparePosixCodePoint(String(a?.path ?? ''), String(b?.path ?? '')));
  const seen = new Set();
  const normalized = [];
  let totalUncompressed = 0;

  for (const item of sorted) {
    const cleanPath = validateArchiveEntryPath(String(item?.path ?? ''));
    if (seen.has(cleanPath)) {
      throw new ZipWriterError('ERR_ZIP_DUPLICATE_ENTRY', `Duplicate archive entry: ${cleanPath}`);
    }
    seen.add(cleanPath);

    const content = Buffer.isBuffer(item.content)
      ? item.content
      : item.content instanceof Uint8Array
        ? Buffer.from(item.content.buffer, item.content.byteOffset, item.content.byteLength)
        : Buffer.from(String(item.content ?? ''), 'utf8');

    if (content.length > maxEntryBytes) {
      throw new ZipWriterError(
        'ERR_ZIP_TOO_LARGE',
        `Archive entry exceeds max entry limit (${maxEntryBytes} bytes): ${cleanPath}`,
      );
    }
    totalUncompressed += content.length;
    if (totalUncompressed > maxTotalBytes) {
      throw new ZipWriterError(
        'ERR_ZIP_TOO_LARGE',
        `Archive uncompressed total exceeds max limit (${maxTotalBytes} bytes)`,
      );
    }

    normalized.push({
      path: cleanPath,
      content,
      mode: Number(item.mode ?? 0o644) & 0o777,
    });
  }

  return createZipArchive(normalized, { compress });
}
