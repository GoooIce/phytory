export class ZipArchiveError extends Error {
  code: string;
  constructor(code: string, message: string);
}

export interface ParsedZipEntry {
  path: string;
  content: Buffer;
  mode: number;
  crc32: number;
}

export interface ZipArchiveInputEntry {
  path: string;
  content: Buffer | string;
  mode?: number;
}

export function computeCrc32(buf: Buffer): number;

export function isNativeBinaryPath(entryPath: string): boolean;

export function validateArchiveEntryPath(
  rawPath: string,
  options?: { allowDirectory?: boolean },
): { path: string; isDir: boolean };

export function parseZipArchive(
  buffer: Buffer,
  options?: {
    maxEntryBytes?: number;
    maxTotalBytes?: number;
  },
): ParsedZipEntry[];

export function createZipArchive(
  entries: readonly ZipArchiveInputEntry[],
  options?: {
    compress?: boolean;
    unsafeAllowRawNames?: boolean;
    unsafeAllowRawMode?: boolean;
    unsafeAllowDuplicates?: boolean;
  },
): Buffer;
