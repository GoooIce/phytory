import {
  loadSourceTextSlice,
  type SourceLoadFailure,
  type SourceLoadOptions,
  type SourceLoadTarget,
} from './source-loader.ts';
import {
  countLinesInText,
  isProbablyBinaryBytes,
  type DetectedTextEncoding,
} from './text-encoding.ts';

export const DEFAULT_TEXT_CHUNK_BYTES = 256 * 1024;
export const DEFAULT_MAX_AUTO_JUMP_CHUNKS = 16;

export interface TextChunkState {
  text: string;
  encoding: DetectedTextEncoding;
  isUtf8: boolean;
  totalSize: number;
  bytesLoaded: number;
  nextOffset: number;
  hasMoreBytes: boolean;
  fileVersion: string;
  name: string;
  mimeType?: string;
}

export type TextChunkLoadResult =
  | { ok: true; state: TextChunkState }
  | SourceLoadFailure;

function continuationHint(encoding: DetectedTextEncoding): DetectedTextEncoding {
  return encoding === 'utf-8-bom' ? 'utf-8' : encoding;
}

/**
 * Load the leading bounded byte chunk of a text or Markdown Reference Source,
 * tracking exact decoded byte offset so follow-up chunks never split multibyte characters.
 */
export async function loadInitialTextChunk(
  target: SourceLoadTarget,
  options: SourceLoadOptions & { chunkBytes?: number } = {},
): Promise<TextChunkLoadResult> {
  const chunkBytes = Math.max(8, Math.floor(options.chunkBytes ?? DEFAULT_TEXT_CHUNK_BYTES));
  const res = await loadSourceTextSlice(target, {
    ...options,
    offset: 0,
    length: chunkBytes,
  });
  if (!res.ok) return res;
  if (isProbablyBinaryBytes(res.bytes, res.decoded)) {
    return {
      ok: false,
      code: 'corrupted',
      resolvedPath: res.resolvedPath,
      name: res.name,
      size: res.size,
      ...(res.mimeType ? { mimeType: res.mimeType } : {}),
      message: '文件内容包含二进制字节，无法按纯文本安全预览，请使用系统默认应用打开。',
    };
  }
  const advanced = res.decoded.bytesDecoded > 0 ? res.decoded.bytesDecoded : res.bytesRead;
  const nextOffset = res.offset + advanced;
  const hasMoreBytes = res.truncated && nextOffset < res.size;
  return {
    ok: true,
    state: {
      text: res.decoded.text,
      encoding: res.decoded.encoding,
      isUtf8: res.decoded.isUtf8,
      totalSize: res.size,
      bytesLoaded: nextOffset,
      nextOffset,
      hasMoreBytes,
      fileVersion: res.fileVersion,
      name: res.name,
      ...(res.mimeType ? { mimeType: res.mimeType } : {}),
    },
  };
}

/**
 * Append the next bounded byte chunk starting at `prev.nextOffset` using the established encoding.
 */
export async function loadNextTextChunk(
  target: SourceLoadTarget,
  prev: TextChunkState,
  options: SourceLoadOptions & { chunkBytes?: number } = {},
): Promise<TextChunkLoadResult> {
  if (!prev.hasMoreBytes) {
    return { ok: true, state: prev };
  }
  const chunkBytes = Math.max(8, Math.floor(options.chunkBytes ?? DEFAULT_TEXT_CHUNK_BYTES));
  const res = await loadSourceTextSlice(target, {
    ...options,
    offset: prev.nextOffset,
    length: chunkBytes,
    hint: continuationHint(prev.encoding),
  });
  if (!res.ok) return res;
  if (res.bytesRead === 0) {
    return {
      ok: true,
      state: { ...prev, hasMoreBytes: false },
    };
  }
  const advanced = res.decoded.bytesDecoded > 0 ? res.decoded.bytesDecoded : res.bytesRead;
  const nextOffset = res.offset + advanced;
  const hasMoreBytes = res.truncated && nextOffset < res.size;
  return {
    ok: true,
    state: {
      ...prev,
      text: prev.text + res.decoded.text,
      bytesLoaded: nextOffset,
      nextOffset,
      hasMoreBytes,
      fileVersion: res.fileVersion || prev.fileVersion,
    },
  };
}

/**
 * Progressively fetch bounded chunks until `targetLine` is available or the bounded ceiling is reached.
 */
export async function loadChunksUntilLine(
  target: SourceLoadTarget,
  initial: TextChunkState,
  targetLine: number,
  options: SourceLoadOptions & { chunkBytes?: number; maxAutoChunks?: number } = {},
): Promise<TextChunkLoadResult> {
  const maxAutoChunks = Math.max(1, Math.floor(options.maxAutoChunks ?? DEFAULT_MAX_AUTO_JUMP_CHUNKS));
  let current = initial;
  let fetched = 0;
  while (current.hasMoreBytes && countLinesInText(current.text) < targetLine && fetched < maxAutoChunks) {
    fetched += 1;
    const next = await loadNextTextChunk(target, current, options);
    if (!next.ok) return next;
    if (next.state.nextOffset <= current.nextOffset) break;
    current = next.state;
  }
  return { ok: true, state: current };
}
