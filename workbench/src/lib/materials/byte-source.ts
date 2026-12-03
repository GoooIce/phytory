import { sha256 } from '@noble/hashes/sha2.js';
import type { MaterialExtractSource } from './types.ts';

export function sha256Hex(bytes: Uint8Array): string {
  return [...sha256(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export interface MaterialByteSource {
  bytes: Uint8Array;
  name: string;
  mimeType?: string;
  size: number;
  truncated: boolean;
}

export interface BoundedFileReadOptions {
  maxBytes?: number;
}

export interface MaterialSourceMetadata {
  name: string;
  mimeType?: string;
  size?: number;
}

/** Resolve name/mime/size from any MaterialExtractSource (File, byte buffer, or entry). */
export function resolveExtractSourceMetadata(
  source: MaterialExtractSource,
  fallbackName = 'file',
): MaterialSourceMetadata {
  const name = source.fileName ?? source.file?.name ?? source.entry?.name ?? fallbackName;
  const mimeType = source.mimeType ?? source.file?.type ?? source.entry?.mimeType;
  const size = source.size ?? source.file?.size ?? source.entry?.size ?? source.bytes?.byteLength;
  return {
    name,
    ...(mimeType ? { mimeType } : {}),
    ...(typeof size === 'number' ? { size } : {}),
  };
}

/** Shared browser File -> bounded Uint8Array reader (never reads beyond maxBytes when specified). */
export async function readBoundedFileBytes(
  file: File,
  options?: BoundedFileReadOptions,
): Promise<MaterialByteSource> {
  const maxBytes = typeof options?.maxBytes === 'number' && Number.isFinite(options.maxBytes) && options.maxBytes > 0
    ? Math.floor(options.maxBytes)
    : undefined;
  const truncated = maxBytes !== undefined && file.size > maxBytes;
  const slice = truncated ? file.slice(0, maxBytes) : file;
  const bytes = new Uint8Array(await slice.arrayBuffer());
  return {
    bytes,
    name: file.name,
    ...(file.type ? { mimeType: file.type } : {}),
    size: file.size,
    truncated,
  };
}

/** Resolve MaterialExtractSource into MaterialByteSource without double-reading if bytes are already provided. */
export async function resolveExtractByteSource(
  source: MaterialExtractSource,
  maxBytes?: number,
): Promise<MaterialByteSource | null> {
  if (source.bytes) {
    const cap = typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0
      ? Math.floor(maxBytes)
      : undefined;
    const sliced = cap !== undefined && source.bytes.byteLength > cap;
    const bytes = sliced ? source.bytes.subarray(0, cap) : source.bytes;
    const meta = resolveExtractSourceMetadata(source);
    return {
      bytes,
      name: meta.name,
      ...(meta.mimeType ? { mimeType: meta.mimeType } : {}),
      size: meta.size ?? source.bytes.byteLength,
      truncated: Boolean(source.truncated || sliced),
    };
  }
  if (source.file) {
    return readBoundedFileBytes(source.file, { maxBytes });
  }
  return null;
}
