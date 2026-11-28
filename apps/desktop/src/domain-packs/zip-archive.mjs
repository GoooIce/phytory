/**
 * Central-directory ZIP parser and deterministic pack archive builder for D6.
 * Rejects path traversal, absolute/backslash/NUL paths, Unix symlinks,
 * compiled native binaries, duplicate entries, and CRC32 mismatches.
 */
import { deflateRawSync, inflateRawSync } from 'node:zlib';

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

const NATIVE_BINARY_EXT_RE = /\.(?:so|dylib|pyd|dll|exe|node)$|\.so(?:\.\d+)+$/i;
const DEFAULT_MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 256 * 1024 * 1024;

export class ZipArchiveError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ZipArchiveError';
    this.code = code;
  }
}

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

export function computeCrc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function isNativeBinaryPath(entryPath) {
  return NATIVE_BINARY_EXT_RE.test(String(entryPath || ''));
}

export function validateArchiveEntryPath(rawPath, { allowDirectory = false } = {}) {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    throw new ZipArchiveError('ERR_ZIP_UNSAFE_PATH', 'Archive entry path must be a non-empty string');
  }
  if (rawPath.includes('\0')) {
    throw new ZipArchiveError('ERR_ZIP_UNSAFE_PATH', `Archive entry contains NUL byte: ${JSON.stringify(rawPath)}`);
  }
  if (rawPath.includes('\\')) {
    throw new ZipArchiveError('ERR_ZIP_UNSAFE_PATH', `Archive entry contains backslash: ${rawPath}`);
  }
  if (rawPath.startsWith('/') || /^[A-Za-z]:/.test(rawPath)) {
    throw new ZipArchiveError('ERR_ZIP_UNSAFE_PATH', `Archive entry must be relative: ${rawPath}`);
  }

  const isDir = rawPath.endsWith('/');
  const trimmed = isDir && allowDirectory ? rawPath.slice(0, -1) : rawPath;
  if (!trimmed) {
    throw new ZipArchiveError('ERR_ZIP_UNSAFE_PATH', `Invalid archive entry path: ${rawPath}`);
  }

  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new ZipArchiveError('ERR_ZIP_TRAVERSAL', `Path traversal or empty segment rejected: ${rawPath}`);
    }
  }

  if (!isDir && isNativeBinaryPath(trimmed)) {
    throw new ZipArchiveError(
      'ERR_NATIVE_BINARY',
      `Compiled native binary is forbidden in pure-asset domain packs: ${trimmed}`,
    );
  }

  return { path: trimmed, isDir };
}

function findEocdOffset(buf) {
  if (buf.length < 22) {
    throw new ZipArchiveError('ERR_ZIP_MALFORMED', 'Archive is smaller than minimum ZIP EOCD header');
  }
  const minOffset = Math.max(0, buf.length - 65557);
  for (let pos = buf.length - 22; pos >= minOffset; pos -= 1) {
    if (buf.readUInt32LE(pos) === EOCD_SIG) {
      const commentLen = buf.readUInt16LE(pos + 20);
      if (pos + 22 + commentLen === buf.length) {
        return pos;
      }
    }
  }
  throw new ZipArchiveError('ERR_ZIP_MALFORMED', 'ZIP End of Central Directory record not found');
}

/**
 * Parse a standard ZIP buffer from its Central Directory, enforcing strict path,
 * symlink, native binary, duplicate, and CRC32 checks.
 *
 * @returns {Array<{ path: string, content: Buffer, mode: number, crc32: number }>}
 */
export function parseZipArchive(
  buffer,
  {
    maxEntryBytes = DEFAULT_MAX_ENTRY_BYTES,
    maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES,
  } = {},
) {
  if (!Buffer.isBuffer(buffer)) {
    throw new ZipArchiveError('ERR_ZIP_MALFORMED', 'Archive input must be a Buffer');
  }

  const eocdOffset = findEocdOffset(buffer);
  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const cdDisk = buffer.readUInt16LE(eocdOffset + 6);
  const diskEntries = buffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (diskNumber !== 0 || cdDisk !== 0 || diskEntries !== totalEntries) {
    throw new ZipArchiveError('ERR_ZIP_MALFORMED', 'Multi-disk ZIP archives are not supported');
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ZipArchiveError('ERR_ZIP_MALFORMED', 'ZIP64 archives are not supported');
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new ZipArchiveError('ERR_ZIP_MALFORMED', 'Central Directory bounds exceed archive');
  }

  const entries = [];
  const seenPaths = new Set();
  let totalUncompressed = 0;
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > cdOffset + cdSize) {
      throw new ZipArchiveError('ERR_ZIP_MALFORMED', 'Truncated Central Directory entry');
    }
    if (buffer.readUInt32LE(pos) !== CD_SIG) {
      throw new ZipArchiveError('ERR_ZIP_MALFORMED', 'Invalid Central Directory signature');
    }

    const flags = buffer.readUInt16LE(pos + 8);
    const method = buffer.readUInt16LE(pos + 10);
    const expectedCrc = buffer.readUInt32LE(pos + 16);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const uncompressedSize = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const externalAttrs = buffer.readUInt32LE(pos + 38);
    const localHeaderOffset = buffer.readUInt32LE(pos + 42);

    const recordEnd = pos + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdOffset + cdSize) {
      throw new ZipArchiveError('ERR_ZIP_MALFORMED', 'Central Directory record overruns directory bounds');
    }

    if ((flags & 0x0001) !== 0) {
      throw new ZipArchiveError('ERR_ZIP_MALFORMED', 'Encrypted ZIP entries are not supported');
    }

    const rawName = buffer.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    const unixMode = (externalAttrs >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new ZipArchiveError('ERR_ZIP_SYMLINK', `Symlink entry rejected in domain pack: ${rawName}`);
    }

    const { path: cleanPath, isDir } = validateArchiveEntryPath(rawName, { allowDirectory: true });
    pos = recordEnd;

    if (isDir) {
      if (uncompressedSize !== 0) {
        throw new ZipArchiveError('ERR_ZIP_MALFORMED', `Directory entry has non-zero payload: ${rawName}`);
      }
      continue;
    }

    if (seenPaths.has(cleanPath)) {
      throw new ZipArchiveError('ERR_ZIP_DUPLICATE_ENTRY', `Duplicate archive entry rejected: ${cleanPath}`);
    }
    seenPaths.add(cleanPath);

    if (uncompressedSize > maxEntryBytes) {
      throw new ZipArchiveError('ERR_ZIP_TOO_LARGE', `Archive entry exceeds size limit: ${cleanPath}`);
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > maxTotalBytes) {
      throw new ZipArchiveError('ERR_ZIP_TOO_LARGE', 'Archive uncompressed total exceeds size limit');
    }

    if (localHeaderOffset + 30 > cdOffset || buffer.readUInt32LE(localHeaderOffset) !== LFH_SIG) {
      throw new ZipArchiveError('ERR_ZIP_MALFORMED', `Invalid Local File Header for ${cleanPath}`);
    }
    const lfhNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const lfhExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > cdOffset) {
      throw new ZipArchiveError('ERR_ZIP_MALFORMED', `Compressed payload out of bounds for ${cleanPath}`);
    }

    const compressed = buffer.subarray(dataStart, dataEnd);
    let content;
    if (method === 0) {
      content = Buffer.from(compressed);
    } else if (method === 8) {
      try {
        content = inflateRawSync(compressed, { maxOutputLength: maxEntryBytes });
      } catch (err) {
        throw new ZipArchiveError('ERR_ZIP_MALFORMED', `Failed to inflate ${cleanPath}: ${err.message}`);
      }
    } else {
      throw new ZipArchiveError('ERR_ZIP_MALFORMED', `Unsupported ZIP compression method ${method} on ${cleanPath}`);
    }

    if (content.length !== uncompressedSize) {
      throw new ZipArchiveError('ERR_ZIP_MALFORMED', `Uncompressed size mismatch for ${cleanPath}`);
    }
    const actualCrc = computeCrc32(content);
    if (actualCrc !== expectedCrc) {
      throw new ZipArchiveError('ERR_ZIP_CRC_MISMATCH', `CRC32 mismatch on archive entry ${cleanPath}`);
    }

    entries.push({
      path: cleanPath,
      content,
      mode: (externalAttrs >>> 16) & 0o777 || 0o644,
      crc32: actualCrc,
    });
  }

  if (pos !== cdOffset + cdSize) {
    throw new ZipArchiveError('ERR_ZIP_MALFORMED', 'Central Directory trailing garbage detected');
  }

  return entries;
}

/**
 * Create a deterministic standard ZIP buffer (DEFLATE or STORE) with Unix file mode
 * attributes recorded in Central Directory external attributes.
 */
export function createZipArchive(
  entries,
  {
    compress = true,
    unsafeAllowRawNames = false,
    unsafeAllowRawMode = false,
    unsafeAllowDuplicates = false,
  } = {},
) {
  const localParts = [];
  const cdParts = [];
  const seen = new Set();
  let offset = 0;

  for (const item of entries) {
    const rawName = String(item.path);
    if (!unsafeAllowRawNames) {
      validateArchiveEntryPath(rawName, { allowDirectory: false });
    }
    if (!unsafeAllowDuplicates && seen.has(rawName)) {
      throw new ZipArchiveError('ERR_ZIP_DUPLICATE_ENTRY', `Duplicate entry: ${rawName}`);
    }
    seen.add(rawName);

    const content = Buffer.isBuffer(item.content) ? item.content : Buffer.from(String(item.content ?? ''), 'utf8');
    const nameBuf = Buffer.from(rawName, 'utf8');
    const crc = computeCrc32(content);

    let method = 0;
    let payload = content;
    if (compress && content.length > 0) {
      const deflated = deflateRawSync(content);
      if (deflated.length < content.length) {
        method = 8;
        payload = deflated;
      }
    }

    const mode = unsafeAllowRawMode
      ? Number(item.mode ?? 0o100644)
      : (0o100000 | (Number(item.mode ?? 0o644) & 0o777));
    const externalAttrs = (mode << 16) >>> 0;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(LFH_SIG, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10); // mod time
    lfh.writeUInt16LE(0x5421, 12); // deterministic mod date
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(content.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28); // extra len

    localParts.push(lfh, nameBuf, payload);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(CD_SIG, 0);
    cd.writeUInt16LE((3 << 8) | 20, 4); // Unix + spec 2.0
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x5421, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(content.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(externalAttrs, 38);
    cd.writeUInt32LE(offset, 42);

    cdParts.push(cd, nameBuf);
    offset += lfh.length + nameBuf.length + payload.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}
