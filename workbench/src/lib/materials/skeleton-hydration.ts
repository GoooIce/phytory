import type { CanvasMaterialPreview } from '../canvas-material-import.ts';
import { defaultMaterialsHost } from '../host-bridge.ts';
import type { WorkbenchNode } from '../model.ts';
import { readResearchFileReference } from '../research-file.ts';
import { readLocalPdfReference } from '../research-pdf.ts';
import { sha256Hex } from './byte-source.ts';
import type { MaterialsHost } from './host.ts';
import { isValidSha256Hex } from './ooxml-cache.ts';
import { extractLightweightPdfPageCount } from './plugins/pdf.ts';
import { detectTableHeaderDrift, mergeStaleColumnNotices } from './plugins/table.ts';
import { defaultMaterialRegistry } from './registry.ts';
import type {
  MaterialKind,
  MaterialOutlineItem,
  MaterialPlugin,
  MaterialSummaryResult,
  TableSheetProfile,
} from './types.ts';

export { extractLightweightPdfPageCount };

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
  host?: MaterialsHost;
}

function summaryToHydratedPatch(
  summary: MaterialSummaryResult,
  resolvedVersion: string | undefined,
  totalSize: number,
): HydratedSkeletonPatch {
  const fileVersion = summary.fileVersion ?? resolvedVersion;
  return {
    ...(fileVersion ? { fileVersion } : {}),
    size: typeof summary.size === 'number' ? summary.size : totalSize,
    ...(summary.encodingResolved === true
      ? { encoding: summary.encoding, encodingResolved: true }
      : summary.encoding !== undefined
        ? { encoding: summary.encoding }
        : {}),
    ...(summary.outline !== undefined ? { outline: summary.outline } : {}),
    ...(typeof summary.lineCount === 'number' ? { lineCount: summary.lineCount } : {}),
    ...(typeof summary.pageCount === 'number' ? { pageCount: summary.pageCount } : {}),
    ...(typeof summary.slideCount === 'number' ? { slideCount: summary.slideCount } : {}),
    ...(typeof summary.wordCount === 'number' ? { wordCount: summary.wordCount } : {}),
    ...(typeof summary.tableCount === 'number' ? { tableCount: summary.tableCount } : {}),
    ...(summary.companionCachePath !== undefined ? { companionCachePath: summary.companionCachePath } : {}),
    ...(summary.profile ? { profile: { ...summary.profile, rows: summary.profile.rows.slice(0, 5) } } : {}),
    ...(Array.isArray(summary.sheets)
      ? { sheets: summary.sheets.map((s) => ({ ...s, rows: s.rows.slice(0, 5) })) }
      : {}),
    ...(summary.table ? { table: { ...summary.table, rows: summary.table.rows.slice(0, 5) } } : {}),
    ...(summary.parseError ? { parseError: summary.parseError } : {}),
    ...(summary.clearedParseError ? { clearedParseError: true } : {}),
  };
}

/**
 * Parse in-memory `.docx`/`.pptx` bytes into a lightweight skeleton (zero body text) and
 * sync read-only companion Markdown to `.phytory/runtime/source-cache/<sha256>.md`.
 * Strictly non-throwing.
 */
export async function hydrateOoxmlCompanionFromBytes(
  input: HydrateOoxmlBytesInput,
): Promise<HydratedSkeletonPatch | null> {
  const plugin = defaultMaterialRegistry.resolve({ name: input.name, mimeType: input.mimeType });
  if ((plugin.kind !== 'docx' && plugin.kind !== 'pptx') || plugin.detectLegacyFormat?.({ name: input.name, mimeType: input.mimeType })) {
    return null;
  }

  const sha = isValidSha256Hex(input.fileVersion)
    ? input.fileVersion.trim().toLowerCase()
    : sha256Hex(input.bytes);

  const summary = await plugin.extractSummary(
    {
      bytes: input.bytes,
      fileName: input.name,
      ...(input.mimeType ? { mimeType: input.mimeType } : {}),
      size: input.bytes.byteLength,
      truncated: false,
    },
    {
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      ...(input.sourcePath ? { sourcePath: input.sourcePath } : {}),
      fileVersion: sha,
      ...(input.host ? { host: input.host } : {}),
    },
  );
  return summaryToHydratedPatch(summary, sha, input.bytes.byteLength);
}

export interface HydrateWorkspaceFileSkeletonOptions {
  workspaceId: string;
  workspacePath: string;
  name: string;
  mimeType?: string;
  kind?: MaterialKind;
  size?: number;
  fileVersion?: string;
  host?: MaterialsHost;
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

  const plugin = defaultMaterialRegistry.resolve({
    name,
    mimeType: mime,
    ...(options.kind ? { kindHint: options.kind } : {}),
  });
  if (plugin.detectLegacyFormat?.({ name, mimeType: mime })) {
    return null;
  }

  const spec = plugin.getSkeletonReadSpec?.({
    name,
    mimeType: mime,
    ...(options.kind ? { kindHint: options.kind } : {}),
  });
  if (!spec?.supportsSkeleton) return null;

  const host = options.host ?? defaultMaterialsHost;

  try {
    const loaded = await host.readWorkspaceBytes({
      workspaceId,
      path: workspacePath,
      offset: 0,
      length: spec.maxBytes,
    });
    if (!loaded.ok || !loaded.bytes) return null;

    const bytes = loaded.bytes;
    const totalSize = typeof loaded.size === 'number' ? loaded.size : (options.size ?? bytes.byteLength);
    const truncated = loaded.truncated === true;
    const realSha = isValidSha256Hex(loaded.sha256)
      ? loaded.sha256.trim().toLowerCase()
      : (!truncated ? sha256Hex(bytes) : undefined);
    const resolvedVersion = realSha
      ?? (isValidSha256Hex(options.fileVersion) ? options.fileVersion.trim().toLowerCase() : undefined)
      ?? loaded.fingerprint;

    if (truncated && spec.requiresCompleteBytes) {
      return {
        ...(resolvedVersion ? { fileVersion: resolvedVersion } : {}),
        size: totalSize,
      };
    }

    const summary = await plugin.extractSummary(
      {
        bytes,
        fileName: name,
        ...(mime ? { mimeType: mime } : {}),
        size: totalSize,
        truncated,
      },
      {
        workspaceId,
        sourcePath: workspacePath,
        ...(resolvedVersion ? { fileVersion: resolvedVersion } : {}),
        maxPreviewBytes: spec.maxBytes,
        host,
      },
    );
    return summaryToHydratedPatch(summary, resolvedVersion, totalSize);
  } catch {
    return null;
  }
}

function resolveNodeFormatInfo(node: WorkbenchNode): {
  plugin: MaterialPlugin;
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
  const kindHint = isFolder
    ? 'folder' as const
    : ((preview?.kind as MaterialKind | undefined) ?? (pdf ? 'pdf' : undefined));
  const candidate = { name, mimeType, isDirectory: isFolder, ...(kindHint ? { kindHint } : {}), node };
  const plugin = defaultMaterialRegistry.resolve(candidate);
  const kind = isFolder ? 'folder' : (kindHint ?? defaultMaterialRegistry.classify(candidate));
  const isLegacy = Boolean(preview?.legacyFormat || plugin.detectLegacyFormat?.({ name, mimeType, node }));
  return { plugin, isFolder, name, mimeType, kind, isLegacy };
}

/** Determine whether a wired workspace-backed node needs lazy skeleton or OOXML companion-cache hydration. */
export function needsWorkspaceSkeletonHydration(
  node: WorkbenchNode,
  options: { drifted?: boolean } = {},
): boolean {
  if (node.data.archived || node.data.kind !== 'file') return false;
  const wsPath = typeof node.data.workspacePath === 'string' ? node.data.workspacePath.trim() : '';
  if (!wsPath || node.data.workspacePathStatus === 'missing') return false;

  const { plugin, isFolder, name, mimeType, kind, isLegacy } = resolveNodeFormatInfo(node);
  if (isFolder || isLegacy) return false;

  const spec = plugin.getSkeletonReadSpec?.({ name, mimeType, kindHint: kind, node });
  if (!spec?.supportsSkeleton) return false;
  if (options.drifted) return true;
  return !(plugin.isSkeletonComplete?.(node, options) ?? true);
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
    host?: MaterialsHost;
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
    host: options.host,
  });
  if (!skeleton) return node;
  return applyHydratedSkeletonToNode(node, skeleton, { drifted: options.drifted });
}
