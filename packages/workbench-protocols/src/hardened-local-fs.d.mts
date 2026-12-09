import type { Stats } from 'node:fs';

export type SymlinkPolicy = 'reject-all' | 'allow-contained-symlinks';

export declare const SYMLINK_POLICIES: Readonly<{
  REJECT_ALL: 'reject-all';
  ALLOW_CONTAINED_SYMLINKS: 'allow-contained-symlinks';
}>;

export declare const DEFAULT_SYMLINK_POLICY: 'reject-all';

export declare class HardenedLocalFsError extends Error {
  code: string;
  status: number;
  reason: string;
  constructor(
    message: string,
    options?: {
      code?: string;
      status?: number;
      reason?: string;
    },
  );
}

export function isValidSymlinkPolicy(policy: unknown): policy is SymlinkPolicy;

export function isFilesystemRootPath(resolvedPath: string): boolean;

export interface NormalizeConfinedSegmentsOptions {
  allowEmpty?: boolean;
  allowLeadingSlash?: boolean;
  maxLength?: number;
}

export type NormalizeConfinedSegmentsResult =
  | {
      ok: true;
      segments: string[];
      normalizedPath: string;
    }
  | {
      ok: false;
      status: 400 | 403 | 404;
      reason: string;
      code: string;
    };

export function normalizeConfinedSegments(
  input: string | readonly string[],
  options?: NormalizeConfinedSegmentsOptions,
): NormalizeConfinedSegmentsResult;

export interface ResolveConfinedPathInput {
  rootDir: string;
  segments?: readonly string[];
  relativePath?: string;
  symlinkPolicy?: SymlinkPolicy;
  rejectFinalSymlink?: boolean;
  expect?: 'file' | 'directory' | 'any';
  allowRootSelf?: boolean;
  allowMissing?: boolean;
  allowMissingRoot?: boolean;
  allowLeadingSlash?: boolean;
}

export interface ResolveConfinedPathOk {
  ok: true;
  status: 200;
  rootReal: string;
  targetPath: string;
  targetReal: string;
  exists: boolean;
  stat: Stats | null;
  normalizedPath: string;
  segments: string[];
}

export interface ResolveConfinedPathError {
  ok: false;
  status: 400 | 403 | 404;
  reason: string;
  code: string;
}

export type ResolveConfinedPathResult =
  | ResolveConfinedPathOk
  | ResolveConfinedPathError;

export function resolveConfinedPath(
  input: ResolveConfinedPathInput,
): Promise<ResolveConfinedPathResult>;

export interface ReadConfinedFileInput {
  rootDir: string;
  segments?: readonly string[];
  relativePath?: string;
  symlinkPolicy?: SymlinkPolicy;
  maxBytes?: number | null;
  headOnly?: boolean;
  encoding?: BufferEncoding | null;
  signal?: AbortSignal | null;
  allowLeadingSlash?: boolean;
}

export interface ReadConfinedFileOk {
  ok: true;
  status: 200;
  body: Buffer | string | null;
  byteLength: number;
  target: string;
  rootReal: string;
  stat: Stats;
  normalizedPath: string;
}

export interface ReadConfinedFileError {
  ok: false;
  status: 400 | 403 | 404 | 413;
  reason: string;
  code: string;
}

export type ReadConfinedFileResult = ReadConfinedFileOk | ReadConfinedFileError;

export function readConfinedFile(
  input: ReadConfinedFileInput,
): Promise<ReadConfinedFileResult>;

export interface SerialPathLockOptions {
  normalizeAsPath?: boolean;
  normalizeKey?: ((key: string) => string) | null;
}

export interface SerialPathLock {
  readonly activeCount: number;
  withLock<T>(key: string, action: () => Promise<T> | T): Promise<T>;
}

export function createSerialPathLock(options?: SerialPathLockOptions): SerialPathLock;

export interface AssertNoSymlinkFileTargetInput {
  filePath?: string | null;
  rootDir?: string | null;
  segments?: readonly string[];
  relativePath?: string;
  allowMissingRoot?: boolean;
}

export interface AssertNoSymlinkFileTargetResult {
  targetPath: string;
  parentDir: string;
  rootReal: string | null;
  exists: boolean;
}

export function assertNoSymlinkFileTarget(
  input: string | AssertNoSymlinkFileTargetInput,
): Promise<AssertNoSymlinkFileTargetResult>;

export interface AtomicWriteBeforeRenameContext {
  target: string;
  temporary: string;
  parentDir: string;
}

export interface AtomicWriteFileInput {
  filePath?: string | null;
  rootDir?: string | null;
  segments?: readonly string[];
  relativePath?: string;
  content: string | Buffer | Uint8Array;
  mode?: number;
  dirMode?: number;
  syncDir?: boolean;
  allowMissingRoot?: boolean;
  beforeRename?: ((context: AtomicWriteBeforeRenameContext) => Promise<void> | void) | null;
}

export function atomicWriteFile(input: AtomicWriteFileInput): Promise<string>;

export interface AtomicWriteJsonFileInput extends Omit<AtomicWriteFileInput, 'content'> {
  value: unknown;
  indent?: number;
}

export function atomicWriteJsonFile(input: AtomicWriteJsonFileInput): Promise<string>;
