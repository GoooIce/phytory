import { sha256 } from '@noble/hashes/sha2.js';
import {
  classifyImportedFile,
  parseDelimitedPreview,
  parseDelimitedProfile,
  type CanvasMaterialPreview,
} from '../canvas-material-import.ts';
import {
  readSourceCache,
  readWorkspaceBytes,
  writeSourceCache,
} from '../host-bridge.ts';
import type { WorkbenchNode } from '../model.ts';
import { readResearchFileReference } from '../research-file.ts';
import { readLocalPdfReference } from '../research-pdf.ts';
import { parseDocx, renderDocxToMarkdown } from './docx-parser.ts';
import { extractHtmlSkeleton } from './html-sanitizer.ts';
import { isValidSha256Hex, syncCompanionMarkdownCache } from './ooxml-cache.ts';
import { classifyOoxmlError } from './ooxml-zip.ts';
import { decodeHtmlBytesWithHint } from './plugins/html.ts';
import { extractMarkdownOutline } from './plugins/markdown.ts';
import {
  detectTableHeaderDrift,
  isLegacyXlsFile,
  isXlsxFile,
  MAX_TABLE_SAMPLE_BYTES,
  mergeStaleColumnNotices,
} from './plugins/table.ts';
import { parsePptx, renderPptxToMarkdown } from './pptx-parser.ts';
import {
  countLinesInText,
  decodeTextBytes,
  isProbablyBinaryBytes,
} from './text-encoding.ts';
import type { MaterialKind, MaterialOutlineItem, TableSheetProfile } from './types.ts';
import { parseXlsxSummary } from './xlsx-parser.ts';

const MAX_TEXT_SKELETON_BYTES = 256 * 1024;
const MAX_PDF_SKELETON_BYTES = 512 * 1024;
const MAX_OOXML_HYDRATION_BYTES = 16 * 1024 * 1024;

function computeSha256Hex(bytes: Uint8Array): string {
  return [...sha256(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function isLegacyDocName(name: string, mime = ''): boolean {
  const lower = name.toLowerCase();
  if (lower.endsWith('.docx')) return false;
  return lower.endsWith('.doc') || mime === 'application/msword';
}

function isLegacyPptName(name: string, mime = ''): boolean {
  const lower = name.toLowerCase();
  if (lower.endsWith('.pptx')) return false;
  return lower.endsWith('.ppt') || mime === 'application/vnd.ms-powerpoint';
}

function isDocxName(name: string, mime = ''): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith('.docx')
    || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
}

function isPptxName(name: string, mime = ''): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith('.pptx')
    || mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
}

/**
 * Lightweight, zero-dependency PDF page-count reader for uncompressed `/Type /Pages` trees.
 * Returns `undefined` if encrypted, object-stream compressed, or not unambiguously present
 * (honoring "Missing is not zero" — never guesses or returns 0).
 */
export function extractLightweightPdfPageCount(bytes: Uint8Array): number | undefined {
  if (bytes.byteLength < 8) return undefined;
  const header = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.byteLength, 32)));
  if (!header.includes('%PDF-')) return undefined;
  const text = new TextDecoder('latin1').decode(bytes);
  const dictRe = /<<(?:(?!<<|>>).){1,600}>>/gs;
  let maxCount = 0;
  let match: RegExpExecArray | null;
  while ((match = dictRe.exec(text)) !== null) {
    const dict = match[0];
    if (!/\/Type\s*\/Pages(?![A-Za-z0-9_])/.test(dict)) continue;
    const countMatch = /\/Count\s+(\d+)(?!\d)/.exec(dict);
    if (!countMatch) continue;
    const parsed = Number.parseInt(countMatch[1], 10);
    if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 100_000 && parsed > maxCount) {
      maxCount = parsed;
    }
  }
  return maxCount > 0 ? maxCount : undefined;
}

export function resolveAvailableWorkspaceBytesReader(
  injected?: typeof readWorkspaceBytes,
): typeof readWorkspaceBytes | undefined {
  if (typeof injected === 'function') return injected;
  if (typeof window === 'undefined') return undefined;
  if (typeof window.__dshThoughtDagHost?.researchMaterials?.readWorkspaceBytes === 'function') {
    return window.__dshThoughtDagHost.researchMaterials.readWorkspaceBytes;
  }
  if (typeof window.location?.origin === 'string' && /^https?:/i.test(window.location.origin)) {
    return readWorkspaceBytes;
  }
  return undefined;
}

export interface HydratedSkeletonPatch {
  fileVersion?: string;
  size?: number;
  encoding?: string;
  encodingResolved?: boolean;
  outline?: MaterialOutlineItem[];
  lineCount?: number;
  pageCount?: number;
  slideCount?: number;
  wordCount?: number;
  tableCount?: number;
  companionCachePath?: string;
  profile?: TableSheetProfile;
  sheets?: TableSheetProfile[];
  table?: CanvasMaterialPreview['table'];
  parseError?: string;
  clearedParseError?: boolean;
}

export interface HydrateOoxmlBytesInput {
  workspaceId?: string | null;
  sourcePath?: string;
  name: string;
  mimeType?: string;
  bytes: Uint8Array;
  fileVersion?: string;
  readCacheFn?: typeof readSourceCache;
  writeCacheFn?: typeof writeSourceCache;
}

/**
 * Parse in-memory `.docx`/`.pptx` bytes into a lightweight skeleton (zero body text) and
 * sync read-only companion Markdown to `.phytory/runtime/source-cache/<sha256>.md`.
 * Strictly non-throwing.
 */
export async function hydrateOoxmlCompanionFromBytes(
  input: HydrateOoxmlBytesInput,
): Promise<HydratedSkeletonPatch | null> {
  const mime = input.mimeType ?? '';
  const isDocx = isDocxName(input.name, mime);
  const isPptx = isPptxName(input.name, mime);
  if (!isDocx && !isPptx) return null;

  const sha = isValidSha256Hex(input.fileVersion)
    ? input.fileVersion.trim().toLowerCase()
    : computeSha256Hex(input.bytes);

  try {
    if (isDocx) {
      const parsed = await parseDocx(input.bytes);
      const cacheRes = input.workspaceId
        ? await syncCompanionMarkdownCache({
            workspaceId: input.workspaceId,
            sourceSha256: sha,
            ...(input.sourcePath ? { sourcePath: input.sourcePath } : {}),
            format: 'docx',
            markdown: renderDocxToMarkdown(parsed, input.name),
            ...(input.readCacheFn ? { readCacheFn: input.readCacheFn } : {}),
            ...(input.writeCacheFn ? { writeCacheFn: input.writeCacheFn } : {}),
          })
        : null;
      return {
        fileVersion: sha,
        size: input.bytes.byteLength,
        wordCount: parsed.wordCount,
        tableCount: parsed.tableCount,
        ...(parsed.outline.length > 0 ? { outline: parsed.outline } : {}),
        ...(cacheRes?.synced && cacheRes.relativePath ? { companionCachePath: cacheRes.relativePath } : {}),
        clearedParseError: true,
      };
    }

    const parsed = await parsePptx(input.bytes);
    const cacheRes = input.workspaceId
      ? await syncCompanionMarkdownCache({
          workspaceId: input.workspaceId,
          sourceSha256: sha,
          ...(input.sourcePath ? { sourcePath: input.sourcePath } : {}),
          format: 'pptx',
          markdown: renderPptxToMarkdown(parsed, input.name),
          ...(input.readCacheFn ? { readCacheFn: input.readCacheFn } : {}),
          ...(input.writeCacheFn ? { writeCacheFn: input.writeCacheFn } : {}),
        })
      : null;
    return {
      fileVersion: sha,
      size: input.bytes.byteLength,
      slideCount: parsed.slideCount,
      ...(parsed.outline.length > 0 ? { outline: parsed.outline } : {}),
      ...(cacheRes?.synced && cacheRes.relativePath ? { companionCachePath: cacheRes.relativePath } : {}),
      clearedParseError: true,
    };
  } catch (caught) {
    const { message } = classifyOoxmlError(caught);
    return {
      fileVersion: sha,
      size: input.bytes.byteLength,
      parseError: message,
    };
  }
}

export interface HydrateWorkspaceFileSkeletonOptions {
  workspaceId: string;
  workspacePath: string;
  name: string;
  mimeType?: string;
  kind?: MaterialKind;
  size?: number;
  fileVersion?: string;
  readWorkspaceBytesFn?: typeof readWorkspaceBytes;
  readCacheFn?: typeof readSourceCache;
  writeCacheFn?: typeof writeSourceCache;
}

/**
 * Bounded, resilient lightweight skeleton hydration for a workspace-backed Reference Source.
 * Extracts zero body text (only outline/headers/encoding/lineCount/pageCount/slideCount/wordCount
 * + `.docx`/`.pptx` read-only companion Markdown cache). Never throws.
 */
export async function hydrateWorkspaceFileSkeleton(
  options: HydrateWorkspaceFileSkeletonOptions,
): Promise<HydratedSkeletonPatch | null> {
  const { workspaceId, workspacePath, name } = options;
  const mime = options.mimeType ?? '';
  if (!workspaceId || !workspacePath) return null;

  if (isLegacyXlsFile(name, mime) || isLegacyDocName(name, mime) || isLegacyPptName(name, mime)) {
    return null;
  }

  const kind = options.kind ?? classifyImportedFile(name, mime);
  const supportedKinds = new Set<MaterialKind>(['table', 'excel', 'markdown', 'text', 'html', 'docx', 'pptx', 'pdf']);
  if (!supportedKinds.has(kind)) return null;

  const reader = resolveAvailableWorkspaceBytesReader(options.readWorkspaceBytesFn);
  if (!reader) return null;

  const isOoxmlOrWorkbook = kind === 'docx' || kind === 'pptx' || kind === 'excel' || isXlsxFile(name, mime);
  const maxLength = isOoxmlOrWorkbook
    ? MAX_OOXML_HYDRATION_BYTES
    : kind === 'pdf'
      ? MAX_PDF_SKELETON_BYTES
      : kind === 'table'
        ? MAX_TABLE_SAMPLE_BYTES
        : MAX_TEXT_SKELETON_BYTES;

  try {
    const loaded = await reader({
      workspaceId,
      path: workspacePath,
      offset: 0,
      length: maxLength,
    });
    if (!loaded.ok || !loaded.bytes) return null;

    const bytes = loaded.bytes;
    const totalSize = typeof loaded.size === 'number' ? loaded.size : (options.size ?? bytes.byteLength);
    const truncated = loaded.truncated === true;
    const realSha = isValidSha256Hex(loaded.sha256)
      ? loaded.sha256.trim().toLowerCase()
      : (!truncated ? computeSha256Hex(bytes) : undefined);
    const resolvedVersion = realSha
      ?? (isValidSha256Hex(options.fileVersion) ? options.fileVersion.trim().toLowerCase() : undefined)
      ?? loaded.fingerprint;

    if (kind === 'docx' || kind === 'pptx') {
      if (truncated) {
        return {
          ...(resolvedVersion ? { fileVersion: resolvedVersion } : {}),
          size: totalSize,
        };
      }
      return hydrateOoxmlCompanionFromBytes({
        workspaceId,
        sourcePath: workspacePath,
        name,
        mimeType: mime,
        bytes,
        fileVersion: realSha,
        readCacheFn: options.readCacheFn,
        writeCacheFn: options.writeCacheFn,
      });
    }

    if (kind === 'excel' || isXlsxFile(name, mime)) {
      if (truncated) {
        return {
          ...(resolvedVersion ? { fileVersion: resolvedVersion } : {}),
          size: totalSize,
        };
      }
      try {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const { sheets, profile } = await parseXlsxSummary(copy.buffer);
        return {
          ...(resolvedVersion ? { fileVersion: resolvedVersion } : {}),
          size: totalSize,
          profile: { ...profile, rows: profile.rows.slice(0, 5) },
          sheets: sheets.map((s) => ({ ...s, rows: s.rows.slice(0, 5) })),
          clearedParseError: true,
        };
      } catch (caught) {
        const message = caught instanceof Error && caught.message
          ? caught.message
          : '未能解析这份表格，请检查文件格式或密码。';
        return {
          ...(resolvedVersion ? { fileVersion: resolvedVersion } : {}),
          size: totalSize,
          parseError: message,
        };
      }
    }

    if (kind === 'table') {
      const decoded = decodeTextBytes(bytes, { sourceTruncated: truncated });
      if (isProbablyBinaryBytes(bytes, decoded)) {
        return {
          ...(resolvedVersion ? { fileVersion: resolvedVersion } : {}),
          size: totalSize,
          parseError: '文件内容包含二进制字节，无法作为分隔符表格安全解析，请使用系统默认应用打开。',
        };
      }
      const profile = parseDelimitedProfile(decoded.text, name, {
        sourceTruncated: decoded.truncated,
        totalBytes: totalSize,
        bytesDecoded: decoded.bytesDecoded,
      });
      const table = parseDelimitedPreview(decoded.text, name, 5, { sourceTruncated: decoded.truncated });
      const lightProfile = { ...profile, rows: profile.rows.slice(0, 5) };
      return {
        ...(resolvedVersion ? { fileVersion: resolvedVersion } : {}),
        size: totalSize,
        encoding: decoded.isUtf8 ? undefined : decoded.encoding,
        encodingResolved: true,
        profile: lightProfile,
        sheets: [lightProfile],
        table: { ...table, rows: table.rows.slice(0, 5) },
        clearedParseError: true,
      };
    }

    if (kind === 'markdown') {
      const decoded = decodeTextBytes(bytes, { sourceTruncated: truncated });
      if (isProbablyBinaryBytes(bytes, decoded)) {
        return { ...(resolvedVersion ? { fileVersion: resolvedVersion } : {}), size: totalSize };
      }
      const outline = extractMarkdownOutline(decoded.text);
      const lineCount = countLinesInText(decoded.text);
      return {
        ...(resolvedVersion ? { fileVersion: resolvedVersion } : {}),
        size: totalSize,
        encoding: decoded.isUtf8 ? undefined : decoded.encoding,
        encodingResolved: true,
        ...(outline.length > 0 ? { outline } : {}),
        lineCount,
      };
    }

    if (kind === 'html') {
      const decoded = decodeHtmlBytesWithHint(bytes, { sourceTruncated: truncated });
      if (isProbablyBinaryBytes(bytes, decoded)) {
        return { ...(resolvedVersion ? { fileVersion: resolvedVersion } : {}), size: totalSize };
      }
      const skeleton = extractHtmlSkeleton(decoded.text);
      return {
        ...(resolvedVersion ? { fileVersion: resolvedVersion } : {}),
        size: totalSize,
        encoding: decoded.isUtf8 ? undefined : decoded.encoding,
        encodingResolved: true,
        ...(skeleton.outline.length > 0 ? { outline: skeleton.outline } : {}),
        lineCount: skeleton.lineCount,
      };
    }

    if (kind === 'text') {
      const decoded = decodeTextBytes(bytes, { sourceTruncated: truncated });
      if (isProbablyBinaryBytes(bytes, decoded)) {
        return { ...(resolvedVersion ? { fileVersion: resolvedVersion } : {}), size: totalSize };
      }
      const lineCount = countLinesInText(decoded.text);
      return {
        ...(resolvedVersion ? { fileVersion: resolvedVersion } : {}),
        size: totalSize,
        encoding: decoded.isUtf8 ? undefined : decoded.encoding,
        encodingResolved: true,
        lineCount,
      };
    }

    if (kind === 'pdf') {
      const pageCount = extractLightweightPdfPageCount(bytes);
      return {
        ...(resolvedVersion ? { fileVersion: resolvedVersion } : {}),
        size: totalSize,
        ...(typeof pageCount === 'number' ? { pageCount } : {}),
      };
    }

    return null;
  } catch {
    return null;
  }
}

function resolveNodeFormatInfo(node: WorkbenchNode): {
  isFolder: boolean;
  name: string;
  mimeType: string;
  kind: MaterialKind;
  isLegacy: boolean;
} {
  const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
  const pdf = readLocalPdfReference(node.data.researchFile);
  const rf = readResearchFileReference(node.data.researchFile);
  const isFolder = Boolean(
    preview?.kind === 'folder'
    || (node.data.researchFile as { kind?: unknown } | undefined)?.kind === 'local-folder'
    || Array.isArray(node.data.entries),
  );
  const name = preview?.title
    ?? pdf?.name
    ?? rf?.name
    ?? node.data.attachmentNames[0]
    ?? node.data.question.split('\n')[0]
    ?? '';
  const mimeType = rf?.mimeType ?? preview?.mimeType ?? (pdf ? 'application/pdf' : '');
  const kind: MaterialKind = isFolder
    ? 'folder'
    : (preview?.kind as MaterialKind | undefined) ?? (pdf ? 'pdf' : classifyImportedFile(name, mimeType));
  const isLegacy = Boolean(
    preview?.legacyFormat
    || isLegacyXlsFile(name, mimeType)
    || isLegacyDocName(name, mimeType)
    || isLegacyPptName(name, mimeType),
  );
  return { isFolder, name, mimeType, kind, isLegacy };
}

/** Determine whether a wired workspace-backed node needs lazy skeleton or OOXML companion-cache hydration. */
export function needsWorkspaceSkeletonHydration(
  node: WorkbenchNode,
  options: { drifted?: boolean } = {},
): boolean {
  if (node.data.archived || node.data.kind !== 'file') return false;
  const wsPath = typeof node.data.workspacePath === 'string' ? node.data.workspacePath.trim() : '';
  if (!wsPath || node.data.workspacePathStatus === 'missing') return false;

  const { isFolder, kind, isLegacy } = resolveNodeFormatInfo(node);
  if (isFolder || isLegacy) return false;

  const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
  if (options.drifted) {
    return kind === 'docx'
      || kind === 'pptx'
      || kind === 'table'
      || kind === 'excel'
      || kind === 'markdown'
      || kind === 'html'
      || kind === 'text'
      || kind === 'pdf';
  }

  if (kind === 'docx') {
    if (preview?.parseError) return false;
    const hasCache = Boolean(node.data.companionCachePath ?? preview?.companionCachePath);
    const hasSkeleton = typeof preview?.wordCount === 'number'
      || (Array.isArray(node.data.outline) && node.data.outline.length > 0)
      || (Array.isArray(preview?.outline) && preview.outline.length > 0);
    return !hasCache || !hasSkeleton;
  }

  if (kind === 'pptx') {
    if (preview?.parseError) return false;
    const hasCache = Boolean(node.data.companionCachePath ?? preview?.companionCachePath);
    const hasSkeleton = typeof (node.data.slideCount ?? preview?.slideCount) === 'number'
      || (Array.isArray(node.data.outline) && node.data.outline.length > 0)
      || (Array.isArray(preview?.outline) && preview.outline.length > 0);
    return !hasCache || !hasSkeleton;
  }

  if (kind === 'table' || kind === 'excel') {
    if (preview?.parseError) return false;
    return !preview?.profile;
  }

  if (kind === 'markdown' || kind === 'html') {
    const hasLineCount = typeof (node.data.lineCount ?? preview?.lineCount) === 'number';
    const hasOutline = (Array.isArray(node.data.outline) && node.data.outline.length > 0)
      || (Array.isArray(preview?.outline) && preview.outline.length > 0);
    return !hasLineCount && !hasOutline;
  }

  if (kind === 'text') {
    return typeof (node.data.lineCount ?? preview?.lineCount) !== 'number';
  }

  if (kind === 'pdf') {
    return typeof (node.data.pageCount ?? preview?.pageCount) !== 'number';
  }

  return false;
}

/** Merge a hydrated lightweight skeleton patch into a node immutably without ever storing body text. */
export function applyHydratedSkeletonToNode(
  node: WorkbenchNode,
  skeleton: HydratedSkeletonPatch,
  options: { drifted?: boolean } = {},
): WorkbenchNode {
  const { name, kind } = resolveNodeFormatInfo(node);
  const prevPreview = node.data.materialPreview as CanvasMaterialPreview | undefined;
  const rf = readResearchFileReference(node.data.researchFile);

  const nextData: WorkbenchNode['data'] = { ...node.data };
  if (skeleton.fileVersion) {
    const prevIsSha = isValidSha256Hex(node.data.fileVersion);
    if (isValidSha256Hex(skeleton.fileVersion) || !prevIsSha) {
      nextData.fileVersion = skeleton.fileVersion;
    }
  }
  if (skeleton.encodingResolved) {
    nextData.encoding = skeleton.encoding;
  } else if (skeleton.encoding !== undefined) {
    nextData.encoding = skeleton.encoding;
  }
  if (skeleton.outline !== undefined) {
    nextData.outline = skeleton.outline;
  }
  if (typeof skeleton.lineCount === 'number') {
    nextData.lineCount = skeleton.lineCount;
  }
  if (typeof skeleton.pageCount === 'number') {
    nextData.pageCount = skeleton.pageCount;
  }
  if (typeof skeleton.slideCount === 'number') {
    nextData.slideCount = skeleton.slideCount;
  }
  if (skeleton.companionCachePath !== undefined) {
    nextData.companionCachePath = skeleton.companionCachePath;
  }

  // If a table drifted on disk and already has frozen column selections, verify headers safely.
  if (
    options.drifted
    && (kind === 'table' || kind === 'excel')
    && Array.isArray(skeleton.sheets)
    && skeleton.sheets.length > 0
  ) {
    const previousSheets = Array.isArray(prevPreview?.sheets) && prevPreview.sheets.length > 0
      ? prevPreview.sheets
      : (prevPreview?.profile ? [prevPreview.profile] : []);
    const hasSelections = (Array.isArray(node.data.columnSelections) && node.data.columnSelections.length > 0)
      || (Array.isArray(rf?.selectedColumns) && rf.selectedColumns.length > 0);
    if (hasSelections) {
      const drift = detectTableHeaderDrift({
        previousSheets,
        nextSheets: skeleton.sheets,
        columnSelections: node.data.columnSelections,
        legacySelectedColumns: node.data.columnSelections === undefined ? rf?.selectedColumns : undefined,
      });
      if (drift.drifted) {
        nextData.columnSelections = drift.cleanedSelections;
        nextData.staleColumns = mergeStaleColumnNotices(node.data.staleColumns, drift.staleColumns);
      }
    }
  }

  if (kind !== 'pdf') {
    const nextPreview: CanvasMaterialPreview = {
      ...(prevPreview ?? {
        kind: (kind === 'folder' ? 'file' : kind) as Exclude<CanvasMaterialPreview['kind'], 'folder'>,
        title: name || '引用资料',
      }),
      ...(typeof skeleton.size === 'number' ? { size: skeleton.size } : {}),
      ...(nextData.fileVersion ? { fileVersion: nextData.fileVersion } : {}),
      ...(skeleton.encodingResolved ? { encoding: skeleton.encoding } : skeleton.encoding !== undefined ? { encoding: skeleton.encoding } : {}),
      ...(skeleton.outline !== undefined ? { outline: skeleton.outline } : {}),
      ...(typeof skeleton.lineCount === 'number' ? { lineCount: skeleton.lineCount } : {}),
      ...(typeof skeleton.slideCount === 'number' ? { slideCount: skeleton.slideCount } : {}),
      ...(typeof skeleton.wordCount === 'number' ? { wordCount: skeleton.wordCount } : {}),
      ...(typeof skeleton.tableCount === 'number' ? { tableCount: skeleton.tableCount } : {}),
      ...(skeleton.companionCachePath !== undefined ? { companionCachePath: skeleton.companionCachePath } : {}),
      ...(skeleton.profile ? { profile: skeleton.profile } : {}),
      ...(skeleton.sheets ? { sheets: skeleton.sheets } : {}),
      ...(skeleton.table ? { table: skeleton.table } : {}),
      ...(skeleton.parseError ? { parseError: skeleton.parseError } : skeleton.clearedParseError ? { parseError: undefined } : {}),
    };
    delete nextPreview.text;
    nextData.materialPreview = nextPreview;
  } else if (prevPreview) {
    nextData.materialPreview = {
      ...prevPreview,
      ...(typeof skeleton.size === 'number' ? { size: skeleton.size } : {}),
      ...(nextData.fileVersion ? { fileVersion: nextData.fileVersion } : {}),
      ...(typeof skeleton.pageCount === 'number' ? { pageCount: skeleton.pageCount } : {}),
    };
  }

  return {
    ...node,
    data: nextData,
  };
}

/** Lazily hydrate a single workspace-backed node's lightweight skeleton + OOXML companion cache if missing or drifted. */
export async function hydrateNodeSkeletonForSubmission(
  node: WorkbenchNode,
  workspaceId: string,
  options: {
    drifted?: boolean;
    readWorkspaceBytesFn?: typeof readWorkspaceBytes;
    readCacheFn?: typeof readSourceCache;
    writeCacheFn?: typeof writeSourceCache;
  } = {},
): Promise<WorkbenchNode> {
  if (!needsWorkspaceSkeletonHydration(node, { drifted: options.drifted })) {
    return node;
  }
  const wsPath = typeof node.data.workspacePath === 'string' ? node.data.workspacePath.trim() : '';
  if (!wsPath) return node;
  const { name, mimeType, kind } = resolveNodeFormatInfo(node);
  const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;

  const skeleton = await hydrateWorkspaceFileSkeleton({
    workspaceId,
    workspacePath: wsPath,
    name: name || wsPath.split('/').pop() || 'file',
    mimeType,
    kind,
    size: preview?.size,
    fileVersion: node.data.fileVersion,
    readWorkspaceBytesFn: options.readWorkspaceBytesFn,
    readCacheFn: options.readCacheFn,
    writeCacheFn: options.writeCacheFn,
  });
  if (!skeleton) return node;
  return applyHydratedSkeletonToNode(node, skeleton, { drifted: options.drifted });
}
