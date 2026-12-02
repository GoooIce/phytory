export type DetectedTextEncoding =
  | 'utf-8'
  | 'utf-8-bom'
  | 'utf-16le'
  | 'utf-16be'
  | 'gb18030'
  | 'gbk';

export interface EncodingDetectionResult {
  encoding: DetectedTextEncoding;
  hasBom: boolean;
  isUtf8: boolean;
  bomLength: number;
}

export interface DecodeTextOptions {
  /** Optional byte cap when decoding from the leading portion of a buffer. */
  maxBytes?: number;
  /** True when the caller already sliced a larger file (trims split trailing code points). */
  sourceTruncated?: boolean;
  /** Optional explicit encoding hint. */
  hint?: DetectedTextEncoding;
}

export interface DecodedTextResult {
  text: string;
  encoding: DetectedTextEncoding;
  isUtf8: boolean;
  hasBom: boolean;
  truncated: boolean;
  bytesDecoded: number;
}

function expectedUtf8Length(leadByte: number): number {
  if (leadByte < 0x80) return 1;
  if (leadByte >= 0xc2 && leadByte <= 0xdf) return 2;
  if (leadByte >= 0xe0 && leadByte <= 0xef) return 3;
  if (leadByte >= 0xf0 && leadByte <= 0xf4) return 4;
  return 0;
}

/** Trim an incomplete trailing UTF-8 multibyte sequence when reading a truncated byte chunk. */
function trimIncompleteTrailingUtf8(bytes: Uint8Array): Uint8Array {
  const len = bytes.length;
  if (len === 0) return bytes;
  const minCheck = Math.max(0, len - 4);
  for (let i = len - 1; i >= minCheck; i -= 1) {
    const b = bytes[i];
    // Continuation byte (10xxxxxx)
    if ((b & 0xc0) === 0x80) continue;
    const expected = expectedUtf8Length(b);
    if (expected === 0) return bytes;
    const available = len - i;
    return available < expected ? bytes.subarray(0, i) : bytes;
  }
  return bytes;
}

function isValidUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

function detectBomLessUtf16(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  const sampleLen = Math.min(bytes.length, 4096);
  if (sampleLen < 4) return null;
  const pairs = Math.floor(sampleLen / 2);
  let evenZero = 0;
  let oddZero = 0;
  let evenPrintable = 0;
  let oddPrintable = 0;

  for (let i = 0; i < pairs * 2; i += 2) {
    const even = bytes[i];
    const odd = bytes[i + 1];
    if (even === 0) evenZero += 1;
    else if (even === 0x09 || even === 0x0a || even === 0x0d || (even >= 0x20 && even <= 0x7e)) evenPrintable += 1;

    if (odd === 0) oddZero += 1;
    else if (odd === 0x09 || odd === 0x0a || odd === 0x0d || (odd >= 0x20 && odd <= 0x7e)) oddPrintable += 1;
  }

  const oddZeroRatio = oddZero / pairs;
  const evenZeroRatio = evenZero / pairs;
  if (oddZeroRatio >= 0.25 && evenZeroRatio < 0.05 && evenPrintable / pairs >= 0.25) {
    return 'utf-16le';
  }
  if (evenZeroRatio >= 0.25 && oddZeroRatio < 0.05 && oddPrintable / pairs >= 0.25) {
    return 'utf-16be';
  }
  return null;
}

interface GbScanStats {
  validBytes: number;
  invalidBytes: number;
  twoByteCount: number;
  fourByteCount: number;
  safeBoundary: number;
}

function scanGb18030(bytes: Uint8Array, truncated: boolean): GbScanStats {
  let i = 0;
  let validBytes = 0;
  let invalidBytes = 0;
  let twoByteCount = 0;
  let fourByteCount = 0;
  let safeBoundary = bytes.length;

  while (i < bytes.length) {
    const b1 = bytes[i];
    if (b1 < 0x80) {
      validBytes += 1;
      i += 1;
      continue;
    }
    if (b1 >= 0x81 && b1 <= 0xfe) {
      if (i + 1 >= bytes.length) {
        if (truncated) {
          safeBoundary = i;
        } else {
          invalidBytes += 1;
        }
        break;
      }
      const b2 = bytes[i + 1];
      if ((b2 >= 0x40 && b2 <= 0x7e) || (b2 >= 0x80 && b2 <= 0xfe)) {
        twoByteCount += 1;
        validBytes += 2;
        i += 2;
        continue;
      }
      if (b2 >= 0x30 && b2 <= 0x39) {
        if (i + 3 >= bytes.length) {
          if (truncated) {
            safeBoundary = i;
          } else {
            invalidBytes += bytes.length - i;
          }
          break;
        }
        const b3 = bytes[i + 2];
        const b4 = bytes[i + 3];
        if (b3 >= 0x81 && b3 <= 0xfe && b4 >= 0x30 && b4 <= 0x39) {
          fourByteCount += 1;
          validBytes += 4;
          i += 4;
          continue;
        }
      }
    }
    invalidBytes += 1;
    i += 1;
  }

  return { validBytes, invalidBytes, twoByteCount, fourByteCount, safeBoundary };
}

/**
 * Detect text encoding over a byte slice using BOM checks + deterministic heuristics.
 * Recognizes UTF-8 (with/without BOM), UTF-16LE, UTF-16BE, GBK, and GB18030.
 */
export function detectTextEncoding(
  bytes: Uint8Array,
  options: { truncated?: boolean } = {},
): EncodingDetectionResult {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { encoding: 'utf-8-bom', hasBom: true, isUtf8: true, bomLength: 3 };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { encoding: 'utf-16le', hasBom: true, isUtf8: false, bomLength: 2 };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { encoding: 'utf-16be', hasBom: true, isUtf8: false, bomLength: 2 };
  }

  const bomLessUtf16 = detectBomLessUtf16(bytes);
  if (bomLessUtf16) {
    return { encoding: bomLessUtf16, hasBom: false, isUtf8: false, bomLength: 0 };
  }

  const utf8Sample = options.truncated ? trimIncompleteTrailingUtf8(bytes) : bytes;
  if (isValidUtf8(utf8Sample)) {
    return { encoding: 'utf-8', hasBom: false, isUtf8: true, bomLength: 0 };
  }

  const gbStats = scanGb18030(bytes, Boolean(options.truncated));
  if (gbStats.fourByteCount > 0 && gbStats.invalidBytes <= Math.max(2, gbStats.validBytes * 0.05)) {
    return { encoding: 'gb18030', hasBom: false, isUtf8: false, bomLength: 0 };
  }
  if (gbStats.twoByteCount > 0 && gbStats.invalidBytes <= Math.max(2, gbStats.validBytes * 0.05)) {
    return { encoding: 'gbk', hasBom: false, isUtf8: false, bomLength: 0 };
  }

  return { encoding: 'utf-8', hasBom: false, isUtf8: true, bomLength: 0 };
}

function decodeWithLabel(label: string, bytes: Uint8Array): string {
  try {
    return new TextDecoder(label, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

/**
 * Decode a bounded `Uint8Array` text slice with automatic BOM/encoding detection
 * across UTF-8, UTF-16LE, UTF-16BE, GBK, and GB18030.
 */
export function decodeTextBytes(
  bytes: Uint8Array,
  options: DecodeTextOptions = {},
): DecodedTextResult {
  const maxBytes = typeof options.maxBytes === 'number' && Number.isFinite(options.maxBytes) && options.maxBytes > 0
    ? Math.floor(options.maxBytes)
    : undefined;
  const slicedByLimit = maxBytes !== undefined && bytes.byteLength > maxBytes;
  const truncated = Boolean(options.sourceTruncated || slicedByLimit);
  const working = slicedByLimit ? bytes.subarray(0, maxBytes) : bytes;

  const detected = options.hint
    ? {
        encoding: options.hint,
        hasBom: (options.hint === 'utf-8-bom' && working.length >= 3 && working[0] === 0xef && working[1] === 0xbb && working[2] === 0xbf)
          || (options.hint === 'utf-16le' && working.length >= 2 && working[0] === 0xff && working[1] === 0xfe)
          || (options.hint === 'utf-16be' && working.length >= 2 && working[0] === 0xfe && working[1] === 0xff),
        isUtf8: options.hint === 'utf-8' || options.hint === 'utf-8-bom',
        bomLength: options.hint === 'utf-8-bom' && working.length >= 3 && working[0] === 0xef && working[1] === 0xbb && working[2] === 0xbf
          ? 3
          : ((options.hint === 'utf-16le' && working.length >= 2 && working[0] === 0xff && working[1] === 0xfe)
              || (options.hint === 'utf-16be' && working.length >= 2 && working[0] === 0xfe && working[1] === 0xff))
            ? 2
            : 0,
      }
    : detectTextEncoding(working, { truncated });

  let payload = detected.bomLength > 0 ? working.subarray(detected.bomLength) : working;

  if (truncated) {
    if (detected.encoding === 'utf-8' || detected.encoding === 'utf-8-bom') {
      payload = trimIncompleteTrailingUtf8(payload);
    } else if (detected.encoding === 'utf-16le' || detected.encoding === 'utf-16be') {
      const evenLen = payload.length - (payload.length % 2);
      payload = payload.subarray(0, evenLen);
    } else if (detected.encoding === 'gbk' || detected.encoding === 'gb18030') {
      const stats = scanGb18030(payload, true);
      payload = payload.subarray(0, stats.safeBoundary);
    }
  }

  const decoderLabel = detected.encoding === 'utf-8-bom'
    ? 'utf-8'
    : detected.encoding === 'gbk'
      ? 'gb18030'
      : detected.encoding;

  let text = decodeWithLabel(decoderLabel, payload);
  if (text.startsWith('\uFEFF')) {
    text = text.slice(1);
  }

  return {
    text,
    encoding: detected.encoding,
    isUtf8: detected.isUtf8,
    hasBom: detected.hasBom,
    truncated,
    bytesDecoded: detected.bomLength + payload.byteLength,
  };
}

/**
 * Heuristic check for binary payloads (respecting UTF-16 which legitimately contains NUL bytes).
 */
export function isProbablyBinaryBytes(
  bytes: Uint8Array,
  detected?: Pick<EncodingDetectionResult, 'encoding'>,
): boolean {
  if (bytes.length === 0) return false;
  const enc = detected?.encoding ?? detectTextEncoding(bytes).encoding;
  if (enc === 'utf-16le' || enc === 'utf-16be') return false;

  const sampleLen = Math.min(bytes.length, 4096);
  let controlCount = 0;
  for (let i = 0; i < sampleLen; i += 1) {
    const b = bytes[i];
    if (b === 0x00) return true;
    if ((b < 0x09) || (b > 0x0d && b < 0x20 && b !== 0x1b)) {
      controlCount += 1;
    }
  }
  return controlCount / sampleLen > 0.15;
}

export function countLinesInText(text: string): number {
  if (!text) return 0;
  const normalized = text.replace(/\r\n?/g, '\n');
  const trimmedTrailing = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  if (!trimmedTrailing) return 1;
  let lines = 1;
  for (let i = 0; i < trimmedTrailing.length; i += 1) {
    if (trimmedTrailing.charCodeAt(i) === 10) lines += 1;
  }
  return lines;
}

/**
 * Returns a human-readable badge label for non-UTF-8 encodings, or `undefined` for default UTF-8.
 */
export function formatEncodingDisplayLabel(encoding: string | undefined): string | undefined {
  if (!encoding) return undefined;
  const lower = encoding.toLowerCase();
  if (lower === 'utf-8' || lower === 'utf-8-bom' || lower === 'utf8') return undefined;
  if (lower === 'utf-16le') return 'UTF-16 LE';
  if (lower === 'utf-16be') return 'UTF-16 BE';
  if (lower === 'gb18030') return 'GB18030';
  if (lower === 'gbk') return 'GBK';
  return encoding.toUpperCase();
}
