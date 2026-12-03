import type { CanvasMaterialPreview } from '../canvas-material-import.ts';
import { defaultMaterialsHost } from '../host-bridge.ts';
import { decodeGraph, type WorkbenchNode } from '../model.ts';
import type { MaterialsHost } from './host.ts';
import { isValidSha256Hex } from './ooxml-cache.ts';
import {
  readLocalPdfReference,
  readResearchFileReference,
  type ResearchLocalPdf,
} from './reference-decoders.ts';
import {
  nonEmptyStr,
  readCanonicalFolderEntries,
  readMaterialPreviewObject,
  readReferenceMetadataCore,
  type CanonicalReferenceMetadata,
} from './reference-metadata.ts';
import { defaultMaterialRegistry } from './registry.ts';
import { detectTableHeaderDrift, mergeStaleColumnNotices } from './plugins/table.ts';
import { hydrateWorkspaceFileSkeleton, type HydratedSkeletonPatch } from './skeleton-hydration.ts';
import type {
  DatabaseSummaryMeta,
  DatabaseTableSelection,
  LegacyBinaryFormat,
  MaterialEntry,
  MaterialKind,
  MaterialOutlineItem,
  MaterialReaderState,
  MaterialSourceOrigin,
  MaterialStaleColumnNotice,
  MaterialSummaryResult,
  Model3dSummaryMeta,
  TableColumnSelection,
  TableSheetProfile,
  WorkspacePathStatus,
} from './types.ts';
import { basenameOfWorkspacePath } from './host.ts';
import { validateWorkspacePathDraft } from './workspace-match.ts';

export type { CanonicalReferenceMetadata };
export { readCanonicalFolderEntries, readMaterialPreviewObject };

const MAX_PREVIEW_SAMPLE_ROWS = 5;

function capTableProfile(profile: TableSheetProfile): TableSheetProfile {
  if (!Array.isArray(profile.rows) || profile.rows.length <= MAX_PREVIEW_SAMPLE_ROWS) {
    return profile;
  }
  return {
    ...profile,
    rows: profile.rows.slice(0, MAX_PREVIEW_SAMPLE_ROWS),
  };
}

export function sanitizeMaterialPreview(preview: CanvasMaterialPreview): CanvasMaterialPreview {
  const next: CanvasMaterialPreview = { ...preview };
  if ('text' in next) {
    delete next.text;
  }
  if (next.table && Array.isArray(next.table.rows) && next.table.rows.length > MAX_PREVIEW_SAMPLE_ROWS) {
    next.table = {
      ...next.table,
      rows: next.table.rows.slice(0, MAX_PREVIEW_SAMPLE_ROWS),
      truncated: true,
    };
  }
  if (next.profile) {
    next.profile = capTableProfile(next.profile);
  }
  if (Array.isArray(next.sheets)) {
    next.sheets = next.sheets.map(capTableProfile);
  }
  if (Array.isArray(next.entries)) {
    next.entries = next.entries.map((entry) => sanitizeFolderEntry(entry as MaterialEntry));
  }
  return next;
}

export function sanitizeFolderEntry<T extends MaterialEntry>(entry: T): T {
  const hasBigProfile = Boolean(entry.profile && Array.isArray(entry.profile.rows) && entry.profile.rows.length > MAX_PREVIEW_SAMPLE_ROWS);
  const hasBigSheets = Array.isArray(entry.sheets)
    && entry.sheets.some((s) => Array.isArray(s.rows) && s.rows.length > MAX_PREVIEW_SAMPLE_ROWS);
  if (!hasBigProfile && !hasBigSheets) return entry;
  return {
    ...entry,
    ...(entry.profile ? { profile: capTableProfile(entry.profile) } : {}),
    ...(Array.isArray(entry.sheets) ? { sheets: entry.sheets.map(capTableProfile) } : {}),
  };
}

export function sanitizeFolderEntries(entries: readonly MaterialEntry[]): MaterialEntry[] {
  return entries.map((entry) => sanitizeFolderEntry(entry));
}

/**
 * Single canonical metadata reader for any Reference Source node (or folder child entry).
 * Replaces scattered fallback readers across loaders, gates, snapshots, plugins, and UI panels.
 */
export function readReferenceSourceMetadata(
  node: WorkbenchNode,
  entry?: MaterialEntry,
): CanonicalReferenceMetadata {
  const core = readReferenceMetadataCore(node, entry, (candidate) => defaultMaterialRegistry.classify(candidate));
  if (!core.legacyFormat && !core.isFolder) {
    const plugin = defaultMaterialRegistry.resolve({
      name: core.title,
      mimeType: core.mimeType,
      kindHint: core.kind,
      node: entry ? undefined : node,
      entry,
    });
    const detectedLegacy = plugin.detectLegacyFormat?.({
      name: core.title,
      mimeType: core.mimeType,
      node: entry ? undefined : node,
      entry,
    });
    if (detectedLegacy) {
      return { ...core, legacyFormat: detectedLegacy };
    }
  }
  return core;
}

export interface BuildReferenceSourceNodeInput {
  id?: string;
  position: { x: number; y: number };
  width?: number;
  name: string;
  kind: MaterialKind;
  sourceOrigin: MaterialSourceOrigin;
  workspacePath?: string;
  workspacePathStatus?: WorkspacePathStatus;
  workspacePathCandidates?: string[];
  handleId?: string;
  mimeType?: string;
  size?: number;
  fileVersion?: string;
  legacyFormat?: LegacyBinaryFormat;
  skeleton?: HydratedSkeletonPatch | MaterialSummaryResult;
  entries?: MaterialEntry[];
  columnSelections?: TableColumnSelection[];
  dbSelections?: DatabaseTableSelection[];
  selectedColumnsLegacy?: string[];
  legacyMode?: 'copy' | 'handle' | 'reference';
  reader?: MaterialReaderState;
  now?: string;
}

export function buildReferenceSourceNode(input: BuildReferenceSourceNodeInput): WorkbenchNode {
  const isFolder = input.kind === 'folder';
  const isPdf = input.kind === 'pdf';
  const id = input.id ?? (isFolder
    ? `folder-${crypto.randomUUID()}`
    : isPdf
      ? `pdf-${crypto.randomUUID()}`
      : `file-${crypto.randomUUID()}`);
  const width = input.width ?? (isFolder || isPdf || input.kind === 'table' || input.kind === 'excel' ? 408 : 360);
  const mode = input.legacyMode ?? (input.sourceOrigin === 'workspace-ref' ? 'reference' : 'copy');

  const skeleton = input.skeleton;
  const size = typeof input.size === 'number'
    ? input.size
    : typeof skeleton?.size === 'number'
      ? skeleton.size
      : undefined;
  const rawVersion = nonEmptyStr(input.fileVersion) ?? nonEmptyStr(skeleton?.fileVersion);
  const fileVersion = rawVersion && isValidSha256Hex(rawVersion)
    ? rawVersion.toLowerCase()
    : (rawVersion ?? (skeleton?.fileVersion ? skeleton.fileVersion : undefined));
  const summarySkeleton = skeleton as MaterialSummaryResult | undefined;
  const legacyFormat = input.legacyFormat ?? summarySkeleton?.legacyFormat;

  const entries = isFolder ? sanitizeFolderEntries(input.entries ?? summarySkeleton?.entries ?? []) : undefined;
  const attachmentNames = isFolder ? (entries ?? []).map((e) => e.path) : [input.name];

  const researchFile: Record<string, unknown> = isFolder
    ? {
        version: 1,
        kind: 'local-folder',
        name: input.name,
        ...(mode === 'reference' ? { mode: 'reference' } : {}),
        entries: entries ?? [],
        reader: input.reader ?? { entryId: null, pages: {} },
      }
    : isPdf
      ? {
          version: 1,
          kind: 'local-pdf',
          ...(input.handleId ? { handleId: input.handleId } : {}),
          name: input.name,
          ...(typeof size === 'number' ? { size } : {}),
          mode,
        }
      : {
          version: 1,
          kind: 'local-file',
          ...(input.handleId ? { handleId: input.handleId } : {}),
          name: input.name,
          ...(input.mimeType ?? summarySkeleton?.mimeType ? { mimeType: input.mimeType ?? summarySkeleton?.mimeType } : {}),
          ...(typeof size === 'number' ? { size } : {}),
          mode,
          selectedColumns: input.selectedColumnsLegacy ?? [],
        };

  let preview: CanvasMaterialPreview | undefined;
  if (isFolder) {
    preview = sanitizeMaterialPreview({
      kind: 'folder',
      title: input.name,
      entries: entries ?? [],
    });
  } else if (!isPdf) {
    const previewKind: Exclude<CanvasMaterialPreview['kind'], 'folder'> =
      summarySkeleton?.kind && summarySkeleton.kind !== 'folder' && summarySkeleton.kind !== 'pdf'
        ? summarySkeleton.kind
        : (input.kind as Exclude<CanvasMaterialPreview['kind'], 'folder'>);
    preview = sanitizeMaterialPreview({
      kind: previewKind,
      title: summarySkeleton?.title || input.name,
      ...(typeof size === 'number' ? { size } : {}),
      ...(input.mimeType ?? summarySkeleton?.mimeType ? { mimeType: input.mimeType ?? summarySkeleton?.mimeType } : {}),
      ...(fileVersion ? { fileVersion } : {}),
      ...(legacyFormat ? { legacyFormat } : {}),
      ...(skeleton?.encoding ? { encoding: skeleton.encoding } : {}),
      ...(skeleton?.companionCachePath ? { companionCachePath: skeleton.companionCachePath } : {}),
      ...(skeleton?.outline ? { outline: skeleton.outline } : {}),
      ...(typeof skeleton?.lineCount === 'number' ? { lineCount: skeleton.lineCount } : {}),
      ...(typeof skeleton?.pageCount === 'number' ? { pageCount: skeleton.pageCount } : {}),
      ...(typeof skeleton?.slideCount === 'number' ? { slideCount: skeleton.slideCount } : {}),
      ...(typeof skeleton?.wordCount === 'number' ? { wordCount: skeleton.wordCount } : {}),
      ...(typeof skeleton?.tableCount === 'number' ? { tableCount: skeleton.tableCount } : {}),
      ...(skeleton?.table ? { table: skeleton.table } : {}),
      ...(skeleton?.profile ? { profile: skeleton.profile } : {}),
      ...(skeleton?.sheets ? { sheets: skeleton.sheets } : {}),
      ...(skeleton?.parseError ? { parseError: skeleton.parseError } : {}),
      ...(summarySkeleton?.model3d ? { model3d: summarySkeleton.model3d } : {}),
      ...(summarySkeleton?.database ? { database: summarySkeleton.database } : {}),
      ...(summarySkeleton?.imageDataUrl ? { imageDataUrl: summarySkeleton.imageDataUrl } : {}),
    });
  }

  const wsPath = nonEmptyStr(input.workspacePath);
  const wsStatus: WorkspacePathStatus = input.workspacePathStatus ?? (wsPath ? 'matched' : 'unmatched');
  const wsCandidates = input.workspacePathCandidates ?? (wsPath ? [wsPath] : []);

  const decoded = decodeGraph({
    nodes: [{
      id,
      position: input.position,
      width,
      data: {
        kind: 'file',
        question: input.name,
        attachmentNames,
        attachments: attachmentNames.map((name) => ({ name })),
        sourceOrigin: input.sourceOrigin,
        ...(wsPath ? { workspacePath: wsPath } : {}),
        workspacePathStatus: wsStatus,
        ...(wsCandidates.length > 0 ? { workspacePathCandidates: wsCandidates } : {}),
        ...(fileVersion ? { fileVersion } : {}),
        ...(skeleton?.encoding ? { encoding: skeleton.encoding } : {}),
        ...(skeleton?.companionCachePath ? { companionCachePath: skeleton.companionCachePath } : {}),
        ...(skeleton?.outline ? { outline: skeleton.outline } : {}),
        ...(typeof skeleton?.lineCount === 'number' ? { lineCount: skeleton.lineCount } : {}),
        ...(typeof skeleton?.pageCount === 'number' ? { pageCount: skeleton.pageCount } : {}),
        ...(typeof skeleton?.slideCount === 'number' ? { slideCount: skeleton.slideCount } : {}),
        ...(isFolder ? { entries, reader: input.reader ?? { entryId: null, pages: {} } } : {}),
        ...(input.columnSelections ? { columnSelections: input.columnSelections } : {}),
        ...(input.dbSelections ? { dbSelections: input.dbSelections } : {}),
        researchFile,
        ...(preview ? { materialPreview: preview } : {}),
        ...(input.now ? { createdAt: input.now, modifiedAt: input.now } : {}),
      },
    }],
  })?.nodes[0];

  if (!decoded) {
    throw new Error(`Failed to construct Reference Source node: ${input.name}`);
  }
  return decoded;
}

export interface ReferenceMetadataUpdate {
  title?: string;
  mimeType?: string;
  size?: number;
  sourceOrigin?: MaterialSourceOrigin;
  workspacePath?: string | undefined;
  workspacePathStatus?: WorkspacePathStatus;
  workspacePathCandidates?: string[];
  fileVersion?: string | undefined;
  encoding?: string | undefined;
  encodingResolved?: boolean;
  companionCachePath?: string | undefined;
  outline?: MaterialOutlineItem[] | undefined;
  lineCount?: number | undefined;
  pageCount?: number | undefined;
  slideCount?: number | undefined;
  wordCount?: number | undefined;
  tableCount?: number | undefined;
  profile?: TableSheetProfile | undefined;
  sheets?: TableSheetProfile[] | undefined;
  table?: CanvasMaterialPreview['table'] | undefined;
  parseError?: string | undefined;
  clearedParseError?: boolean;
  legacyFormat?: LegacyBinaryFormat | undefined;
  model3d?: Model3dSummaryMeta | undefined;
  database?: DatabaseSummaryMeta | undefined;
  imageDataUrl?: string | undefined;
  columnSelections?: TableColumnSelection[] | undefined;
  staleColumns?: MaterialStaleColumnNotice[] | undefined;
  dbSelections?: DatabaseTableSelection[] | undefined;
  entries?: MaterialEntry[] | undefined;
  handleId?: string | undefined;
  selectedColumnsLegacy?: string[];
  legacyMode?: 'copy' | 'handle' | 'reference';
  reader?: MaterialReaderState | undefined;
  /** Clear all format-specific skeleton & cache fields before applying new target metadata. */
  resetSkeleton?: boolean;
  nextKind?: MaterialKind;
}

const SKELETON_NODE_KEYS = [
  'outline',
  'lineCount',
  'pageCount',
  'slideCount',
  'staleColumns',
  'columnSelections',
  'dbSelections',
  'encoding',
  'companionCachePath',
] as const;

const SKELETON_PREVIEW_KEYS = [
  'outline',
  'lineCount',
  'pageCount',
  'slideCount',
  'wordCount',
  'tableCount',
  'profile',
  'sheets',
  'table',
  'encoding',
  'companionCachePath',
  'legacyFormat',
  'parseError',
  'model3d',
  'database',
  'imageDataUrl',
] as const;

function resolveNonDowngradedVersion(
  prevVersion: string | undefined,
  nextVersion: string | undefined,
  allowReset: boolean,
): string | undefined {
  const cleanNext = nonEmptyStr(nextVersion);
  if (!cleanNext) return allowReset ? undefined : prevVersion;
  if (allowReset) return isValidSha256Hex(cleanNext) ? cleanNext.toLowerCase() : cleanNext;
  const cleanPrev = nonEmptyStr(prevVersion);
  if (isValidSha256Hex(cleanPrev) && !isValidSha256Hex(cleanNext)) {
    return cleanPrev;
  }
  return isValidSha256Hex(cleanNext) ? cleanNext.toLowerCase() : cleanNext;
}

/**
 * Immutably apply a mirrored metadata patch to a Reference Source node, synchronizing
 * `node.data.*`, `node.data.materialPreview.*`, and `node.data.researchFile.*`, preserving
 * all unknown fields losslessly, and enforcing ADR-0011 zero-body + 5-row table caps.
 */
export function applyReferenceSourcePatch(
  node: WorkbenchNode,
  update: ReferenceMetadataUpdate,
): WorkbenchNode {
  const prevMeta = readReferenceSourceMetadata(node);
  const nextKind = update.nextKind ?? prevMeta.kind;
  const nextIsFolder = nextKind === 'folder';
  const nextIsPdf = nextKind === 'pdf';
  const reset = Boolean(update.resetSkeleton);

  const nextData: WorkbenchNode['data'] = { ...node.data };
  const prevPreview = readMaterialPreviewObject(node.data.materialPreview);
  const prevRfObj = node.data.researchFile && typeof node.data.researchFile === 'object'
    ? { ...(node.data.researchFile as Record<string, unknown>) }
    : undefined;
  const prevRfFile = readResearchFileReference(node.data.researchFile);
  const prevRfPdf = readLocalPdfReference(node.data.researchFile);

  if (reset) {
    for (const key of SKELETON_NODE_KEYS) {
      delete nextData[key];
    }
    if (update.fileVersion === undefined) {
      delete nextData.fileVersion;
    }
    if (!nextIsFolder) {
      delete nextData.entries;
      delete nextData.reader;
    }
    if (nextKind !== prevMeta.kind) {
      delete nextData.structuralRange;
    }
  }

  if (update.title !== undefined) {
    nextData.question = update.title;
  }
  if (update.sourceOrigin !== undefined) {
    nextData.sourceOrigin = update.sourceOrigin;
  }
  if ('workspacePath' in update) {
    if (update.workspacePath) nextData.workspacePath = update.workspacePath;
    else delete nextData.workspacePath;
  }
  if (update.workspacePathStatus !== undefined) {
    nextData.workspacePathStatus = update.workspacePathStatus;
  }
  if (update.workspacePathCandidates !== undefined) {
    nextData.workspacePathCandidates = update.workspacePathCandidates;
  }

  let effectiveVersion = reset
    ? resolveNonDowngradedVersion(undefined, update.fileVersion, true)
    : prevMeta.fileVersion;
  if ('fileVersion' in update && !reset) {
    effectiveVersion = resolveNonDowngradedVersion(prevMeta.fileVersion, update.fileVersion, false);
  }
  if (effectiveVersion) {
    nextData.fileVersion = effectiveVersion;
  } else if (reset || ('fileVersion' in update && update.fileVersion === undefined)) {
    delete nextData.fileVersion;
  }

  if (update.encodingResolved) {
    if (update.encoding !== undefined) nextData.encoding = update.encoding;
    else delete nextData.encoding;
  } else if ('encoding' in update) {
    if (update.encoding !== undefined) nextData.encoding = update.encoding;
    else delete nextData.encoding;
  }

  if ('companionCachePath' in update) {
    if (update.companionCachePath !== undefined) nextData.companionCachePath = update.companionCachePath;
    else delete nextData.companionCachePath;
  }
  if ('outline' in update) {
    if (update.outline !== undefined) nextData.outline = update.outline;
    else delete nextData.outline;
  }
  if ('lineCount' in update) {
    if (typeof update.lineCount === 'number') nextData.lineCount = update.lineCount;
    else delete nextData.lineCount;
  }
  if ('pageCount' in update) {
    if (typeof update.pageCount === 'number') nextData.pageCount = update.pageCount;
    else delete nextData.pageCount;
  }
  if ('slideCount' in update) {
    if (typeof update.slideCount === 'number') nextData.slideCount = update.slideCount;
    else delete nextData.slideCount;
  }
  if ('columnSelections' in update) {
    if (update.columnSelections !== undefined) nextData.columnSelections = update.columnSelections;
    else delete nextData.columnSelections;
  }
  if ('staleColumns' in update) {
    if (update.staleColumns !== undefined) nextData.staleColumns = update.staleColumns;
    else delete nextData.staleColumns;
  }
  if ('dbSelections' in update) {
    if (update.dbSelections !== undefined) nextData.dbSelections = update.dbSelections;
    else delete nextData.dbSelections;
  }
  if ('reader' in update) {
    if (update.reader !== undefined) nextData.reader = update.reader;
    else delete nextData.reader;
  }

  const nextEntries = 'entries' in update
    ? (update.entries ? sanitizeFolderEntries(update.entries) : undefined)
    : (nextIsFolder ? prevMeta.entries : undefined);
  if (nextIsFolder && nextEntries) {
    nextData.entries = nextEntries;
    nextData.attachmentNames = nextEntries.map((e) => e.path);
  } else if (update.title !== undefined && !nextIsFolder) {
    nextData.attachmentNames = [update.title];
  } else if (reset && !nextIsFolder) {
    const title = update.title ?? prevMeta.title;
    nextData.attachmentNames = [title];
  }

  // Update mirrored materialPreview
  if (nextIsPdf) {
    if (reset) {
      delete nextData.materialPreview;
    } else if (prevPreview) {
      const nextPdfPreview: Record<string, unknown> = {
        ...prevPreview,
        kind: 'pdf',
        ...(update.title !== undefined ? { title: update.title } : {}),
        ...(typeof update.size === 'number' ? { size: update.size } : {}),
        ...(effectiveVersion ? { fileVersion: effectiveVersion } : {}),
        ...(typeof update.pageCount === 'number' ? { pageCount: update.pageCount } : {}),
      };
      delete nextPdfPreview.text;
      nextData.materialPreview = nextPdfPreview as unknown as WorkbenchNode['data']['materialPreview'];
    }
  } else {
    const baseTitle = update.title ?? prevPreview?.title ?? prevMeta.title;
    const baseKind = nextKind === 'folder'
      ? 'folder'
      : (nextKind as Exclude<CanvasMaterialPreview['kind'], 'folder'>);
    const nextPreviewObj: Record<string, unknown> = prevPreview
      ? { ...prevPreview, kind: baseKind, title: baseTitle }
      : { kind: baseKind, title: baseTitle };

    if (reset) {
      for (const key of SKELETON_PREVIEW_KEYS) {
        delete nextPreviewObj[key];
      }
      if (update.fileVersion === undefined) delete nextPreviewObj.fileVersion;
      if (!nextIsFolder) delete nextPreviewObj.entries;
      if (update.mimeType === undefined) delete nextPreviewObj.mimeType;
      if (update.size === undefined) delete nextPreviewObj.size;
    }

    if (typeof update.size === 'number') nextPreviewObj.size = update.size;
    if ('mimeType' in update) {
      if (update.mimeType) nextPreviewObj.mimeType = update.mimeType;
      else delete nextPreviewObj.mimeType;
    }
    if (effectiveVersion) {
      nextPreviewObj.fileVersion = effectiveVersion;
    } else if (reset || ('fileVersion' in update && update.fileVersion === undefined)) {
      delete nextPreviewObj.fileVersion;
    }
    if (update.encodingResolved) {
      if (update.encoding !== undefined) nextPreviewObj.encoding = update.encoding;
      else delete nextPreviewObj.encoding;
    } else if ('encoding' in update) {
      if (update.encoding !== undefined) nextPreviewObj.encoding = update.encoding;
      else delete nextPreviewObj.encoding;
    }
    if ('companionCachePath' in update) {
      if (update.companionCachePath !== undefined) nextPreviewObj.companionCachePath = update.companionCachePath;
      else delete nextPreviewObj.companionCachePath;
    }
    if ('outline' in update) {
      if (update.outline !== undefined) nextPreviewObj.outline = update.outline;
      else delete nextPreviewObj.outline;
    }
    if ('lineCount' in update) {
      if (typeof update.lineCount === 'number') nextPreviewObj.lineCount = update.lineCount;
      else delete nextPreviewObj.lineCount;
    }
    if ('pageCount' in update) {
      if (typeof update.pageCount === 'number') nextPreviewObj.pageCount = update.pageCount;
      else delete nextPreviewObj.pageCount;
    }
    if ('slideCount' in update) {
      if (typeof update.slideCount === 'number') nextPreviewObj.slideCount = update.slideCount;
      else delete nextPreviewObj.slideCount;
    }
    if ('wordCount' in update) {
      if (typeof update.wordCount === 'number') nextPreviewObj.wordCount = update.wordCount;
      else delete nextPreviewObj.wordCount;
    }
    if ('tableCount' in update) {
      if (typeof update.tableCount === 'number') nextPreviewObj.tableCount = update.tableCount;
      else delete nextPreviewObj.tableCount;
    }
    if ('profile' in update) {
      if (update.profile !== undefined) nextPreviewObj.profile = capTableProfile(update.profile);
      else delete nextPreviewObj.profile;
    }
    if ('sheets' in update) {
      if (update.sheets !== undefined) nextPreviewObj.sheets = update.sheets.map(capTableProfile);
      else delete nextPreviewObj.sheets;
    }
    if ('table' in update) {
      if (update.table !== undefined) nextPreviewObj.table = update.table;
      else delete nextPreviewObj.table;
    }
    if (update.clearedParseError) {
      delete nextPreviewObj.parseError;
    } else if ('parseError' in update) {
      if (update.parseError !== undefined) nextPreviewObj.parseError = update.parseError;
      else delete nextPreviewObj.parseError;
    }
    if ('legacyFormat' in update) {
      if (update.legacyFormat !== undefined) nextPreviewObj.legacyFormat = update.legacyFormat;
      else delete nextPreviewObj.legacyFormat;
    }
    if ('model3d' in update) {
      if (update.model3d !== undefined) nextPreviewObj.model3d = update.model3d;
      else delete nextPreviewObj.model3d;
    }
    if ('database' in update) {
      if (update.database !== undefined) nextPreviewObj.database = update.database;
      else delete nextPreviewObj.database;
    }
    if ('imageDataUrl' in update) {
      if (update.imageDataUrl !== undefined) nextPreviewObj.imageDataUrl = update.imageDataUrl;
      else delete nextPreviewObj.imageDataUrl;
    }
    if (nextIsFolder && nextEntries) {
      nextPreviewObj.entries = nextEntries;
    }

    nextData.materialPreview = sanitizeMaterialPreview(nextPreviewObj as unknown as CanvasMaterialPreview);
  }

  // Update mirrored researchFile (preserving unknown fields on existing researchFile object)
  if (prevRfObj || update.title !== undefined || update.size !== undefined || update.nextKind !== undefined || update.handleId !== undefined || nextIsFolder) {
    const nextRf: Record<string, unknown> = { ...(prevRfObj ?? { version: 1 }) };
    if (nextRf.version === undefined) nextRf.version = 1;
    if (nextIsFolder) {
      nextRf.kind = 'local-folder';
      delete nextRf.selectedColumns;
      if (nextEntries) nextRf.entries = nextEntries;
      if (update.reader !== undefined) nextRf.reader = update.reader;
    } else if (nextIsPdf) {
      nextRf.kind = 'local-pdf';
      delete nextRf.selectedColumns;
      delete nextRf.entries;
      delete nextRf.mimeType;
    } else {
      nextRf.kind = 'local-file';
      delete nextRf.entries;
      if (!Array.isArray(nextRf.selectedColumns)) {
        nextRf.selectedColumns = prevRfFile?.selectedColumns ?? [];
      }
    }
    if (update.title !== undefined) {
      nextRf.name = update.title;
    } else if (typeof nextRf.name !== 'string' || !nextRf.name) {
      nextRf.name = prevMeta.title;
    }
    if (typeof update.size === 'number') {
      nextRf.size = update.size;
    }
    if (!nextIsPdf && !nextIsFolder && 'mimeType' in update) {
      if (update.mimeType) nextRf.mimeType = update.mimeType;
      else delete nextRf.mimeType;
    }
    if ('handleId' in update) {
      if (update.handleId) nextRf.handleId = update.handleId;
      else delete nextRf.handleId;
    }
    if (update.legacyMode !== undefined) {
      nextRf.mode = update.legacyMode;
    } else if (nextRf.mode === undefined && !nextIsFolder) {
      const origin = update.sourceOrigin ?? prevMeta.sourceOrigin;
      nextRf.mode = origin === 'workspace-ref' ? 'reference' : 'copy';
    }
    if (!nextIsPdf && !nextIsFolder && update.selectedColumnsLegacy !== undefined) {
      nextRf.selectedColumns = update.selectedColumnsLegacy;
    } else if (reset && !nextIsPdf && !nextIsFolder && update.selectedColumnsLegacy === undefined) {
      nextRf.selectedColumns = [];
    }
    // Keep handleId intact for local-file / local-pdf when present
    if (!('handleId' in update) && prevRfPdf?.handleId && nextIsPdf) {
      nextRf.handleId = prevRfPdf.handleId;
    }
    nextData.researchFile = nextRf;
  }

  return {
    ...node,
    data: nextData,
  };
}

/**
 * Immutably patch a single child `MaterialEntry` inside a folder Reference Source card,
 * keeping `node.data.entries`, `materialPreview.entries`, and `researchFile.entries` synchronized.
 */
export function applyFolderEntryPatch(
  node: WorkbenchNode,
  entryId: string,
  update: ReferenceMetadataUpdate,
): WorkbenchNode {
  const entries = readCanonicalFolderEntries(node);
  let found = false;
  const nextEntries = entries.map((entry) => {
    if (entry.id !== entryId) return entry;
    found = true;
    const next: MaterialEntry = { ...entry };
    if (update.title !== undefined) next.name = update.title;
    if (typeof update.size === 'number') next.size = update.size;
    if ('mimeType' in update) {
      if (update.mimeType) next.mimeType = update.mimeType;
      else delete next.mimeType;
    }
    const nextVersion = resolveNonDowngradedVersion(entry.fileVersion, update.fileVersion, Boolean(update.resetSkeleton));
    if (nextVersion) next.fileVersion = nextVersion;
    else if (update.resetSkeleton || ('fileVersion' in update && update.fileVersion === undefined)) delete next.fileVersion;

    if (update.encodingResolved) {
      if (update.encoding !== undefined) next.encoding = update.encoding;
      else delete next.encoding;
    } else if ('encoding' in update) {
      if (update.encoding !== undefined) next.encoding = update.encoding;
      else delete next.encoding;
    }
    if ('companionCachePath' in update) {
      if (update.companionCachePath !== undefined) next.companionCachePath = update.companionCachePath;
      else delete next.companionCachePath;
    }
    if ('outline' in update) {
      if (update.outline !== undefined) next.outline = update.outline;
      else delete next.outline;
    }
    if ('lineCount' in update) {
      if (typeof update.lineCount === 'number') next.lineCount = update.lineCount;
      else delete next.lineCount;
    }
    if ('pageCount' in update) {
      if (typeof update.pageCount === 'number') next.pageCount = update.pageCount;
      else delete next.pageCount;
    }
    if ('slideCount' in update) {
      if (typeof update.slideCount === 'number') next.slideCount = update.slideCount;
      else delete next.slideCount;
    }
    if ('wordCount' in update) {
      if (typeof update.wordCount === 'number') next.wordCount = update.wordCount;
      else delete next.wordCount;
    }
    if ('tableCount' in update) {
      if (typeof update.tableCount === 'number') next.tableCount = update.tableCount;
      else delete next.tableCount;
    }
    if ('profile' in update) {
      if (update.profile !== undefined) next.profile = capTableProfile(update.profile);
      else delete next.profile;
    }
    if ('sheets' in update) {
      if (update.sheets !== undefined) next.sheets = update.sheets.map(capTableProfile);
      else delete next.sheets;
    }
    if (update.clearedParseError) {
      delete next.parseError;
    } else if ('parseError' in update) {
      if (update.parseError !== undefined) next.parseError = update.parseError;
      else delete next.parseError;
    }
    if ('legacyFormat' in update) {
      if (update.legacyFormat !== undefined) next.legacyFormat = update.legacyFormat;
      else delete next.legacyFormat;
    }
    if ('model3d' in update) {
      if (update.model3d !== undefined) next.model3d = update.model3d;
      else delete next.model3d;
    }
    if ('database' in update) {
      if (update.database !== undefined) next.database = update.database;
      else delete next.database;
    }
    if ('columnSelections' in update) {
      if (update.columnSelections !== undefined) next.columnSelections = update.columnSelections;
      else delete next.columnSelections;
    }
    if ('staleColumns' in update) {
      if (update.staleColumns !== undefined) next.staleColumns = update.staleColumns;
      else delete next.staleColumns;
    }
    if ('dbSelections' in update) {
      if (update.dbSelections !== undefined) next.dbSelections = update.dbSelections;
      else delete next.dbSelections;
    }
    return sanitizeFolderEntry(next);
  });

  if (!found) return node;
  return applyReferenceSourcePatch(node, { entries: nextEntries, nextKind: 'folder' });
}

const REFERENCE_DIFF_KEYS = [
  'researchExcerpt',
  'question',
  'attachmentNames',
  'sourceOrigin',
  'workspacePath',
  'workspacePathStatus',
  'workspacePathCandidates',
  'fileVersion',
  'encoding',
  'companionCachePath',
  'structuralRange',
  'outline',
  'lineCount',
  'pageCount',
  'slideCount',
  'staleColumns',
  'entries',
  'reader',
  'columnSelections',
  'dbSelections',
  'materialPreview',
  'researchFile',
] as const;

/**
 * Compute minimal `Partial<WorkbenchNode['data']>` diff between two immutable node snapshots.
 * Replaces duplicated 15-field write-back loops in `dsh-canvas-session.ts` and `canvas-execution.ts`.
 */
export function diffReferenceSourceNodePatch(
  before: WorkbenchNode,
  after: WorkbenchNode,
): Partial<WorkbenchNode['data']> {
  if (before === after || before.data === after.data) return {};
  const patch: Partial<WorkbenchNode['data']> = {};
  for (const key of REFERENCE_DIFF_KEYS) {
    const beforeVal = before.data[key];
    const afterVal = after.data[key];
    if (!Object.is(beforeVal, afterVal)) {
      (patch as Record<string, unknown>)[key] = afterVal;
    }
  }
  return patch;
}

const STAT_BATCH_SIZE = 50;

function folderEntriesEqual(a: readonly MaterialEntry[], b: readonly MaterialEntry[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id
      || x.name !== y.name
      || x.path !== y.path
      || x.kind !== y.kind
      || x.size !== y.size
      || x.fileVersion !== y.fileVersion
      || x.companionCachePath !== y.companionCachePath
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Single canonical folder-tree refresh helper shared by mount, relocate, and live disk probe.
 * Preserves matching entry IDs and per-entry user selections/ranges, invalidates stale cache/version
 * on child size change, and classifies entries via `defaultMaterialRegistry`.
 */
export async function refreshFolderEntriesFromWorkspace(
  workspaceId: string,
  workspacePath: string,
  folderTitle: string,
  previousEntries?: readonly MaterialEntry[],
  host: MaterialsHost = defaultMaterialsHost,
): Promise<MaterialEntry[] | null> {
  if (!workspaceId || !workspacePath) return null;
  const tree = await host.listWorkspaceTree(workspaceId, { path: workspacePath, depth: 3, limit: 500 }).catch(() => null);
  if (!tree?.ok || !Array.isArray(tree.entries)) return null;

  const cleanFolderTitle = folderTitle.replaceAll('\\', '/').replace(/\/+$/, '') || 'folder';
  const prefix = `${workspacePath.replaceAll('\\', '/').replace(/\/+$/, '')}/`;
  const existingByPath = new Map((previousEntries ?? []).map((entry) => [entry.path, entry]));

  return tree.entries
    .filter((entry) => entry.kind === 'file')
    .map((entry) => {
      const relInFolder = entry.path.startsWith(prefix) ? entry.path.slice(prefix.length) : entry.name;
      const displayPath = `${cleanFolderTitle}/${relInFolder}`;
      const prev = existingByPath.get(displayPath);
      const sizeChanged = Boolean(prev && prev.size !== entry.size);
      const nextKind = defaultMaterialRegistry.classify({
        name: entry.name,
        ...(prev?.mimeType ? { mimeType: prev.mimeType } : {}),
      }) as Exclude<MaterialKind, 'folder'>;

      if (!prev) {
        return {
          id: crypto.randomUUID(),
          name: entry.name,
          path: displayPath,
          kind: nextKind,
          size: entry.size,
        };
      }

      const nextEntry: MaterialEntry = {
        ...prev,
        id: prev.id || crypto.randomUUID(),
        name: entry.name,
        path: displayPath,
        kind: nextKind,
        size: entry.size,
      };
      if (sizeChanged) {
        delete nextEntry.fileVersion;
        delete nextEntry.companionCachePath;
        delete nextEntry.outline;
        delete nextEntry.lineCount;
        delete nextEntry.pageCount;
        delete nextEntry.slideCount;
        delete nextEntry.wordCount;
        delete nextEntry.tableCount;
        delete nextEntry.profile;
        delete nextEntry.sheets;
        delete nextEntry.parseError;
        delete nextEntry.model3d;
        delete nextEntry.database;
      }
      return sanitizeFolderEntry(nextEntry);
    });
}

export interface ReconcileWorkspaceReferenceOptions {
  nodes: readonly WorkbenchNode[];
  workspaceId: string;
  targetNodeIds?: readonly string[];
  includeHash?: boolean;
  refreshFolders?: boolean;
  host?: MaterialsHost;
}

export interface ReconciledReferenceNodeResult {
  nodeId: string;
  node: WorkbenchNode;
  patch: Partial<WorkbenchNode['data']>;
  exists: boolean;
  drifted: boolean;
  restored: boolean;
  liveFileVersion?: string;
}

export interface ReconcileWorkspaceReferencesReport {
  ok: boolean;
  checkedCount: number;
  results: ReconciledReferenceNodeResult[];
  updatedNodes: WorkbenchNode[];
  driftedNodeIds: string[];
  missingNodeIds: string[];
  restoredNodeIds: string[];
  updatedNodeIds: string[];
}

/**
 * Single canonical workspace disk-probe, SHA-256 non-downgrade, companionCachePath invalidation,
 * and folder-tree refresh reconciler (`MaterialsHost`-injected).
 */
export async function reconcileWorkspaceReferences(
  options: ReconcileWorkspaceReferenceOptions,
): Promise<ReconcileWorkspaceReferencesReport> {
  const { nodes, workspaceId } = options;
  if (!workspaceId) {
    return {
      ok: false,
      checkedCount: 0,
      results: [],
      updatedNodes: [...nodes],
      driftedNodeIds: [],
      missingNodeIds: [],
      restoredNodeIds: [],
      updatedNodeIds: [],
    };
  }

  const host = options.host ?? defaultMaterialsHost;
  const targetSet = options.targetNodeIds ? new Set(options.targetNodeIds) : null;
  const candidateNodes = nodes.filter((node) => {
    if (node.data.archived || node.data.kind !== 'file') return false;
    if (targetSet && !targetSet.has(node.id)) return false;
    return typeof node.data.workspacePath === 'string' && node.data.workspacePath.trim().length > 0;
  });

  if (candidateNodes.length === 0) {
    return {
      ok: true,
      checkedCount: 0,
      results: [],
      updatedNodes: [...nodes],
      driftedNodeIds: [],
      missingNodeIds: [],
      restoredNodeIds: [],
      updatedNodeIds: [],
    };
  }

  const uniquePaths = [...new Set(candidateNodes.map((node) => node.data.workspacePath!.trim()))];
  const statByPath = new Map<string, { exists: boolean; kind?: 'file' | 'directory'; size?: number; sha256?: string; fingerprint?: string }>();
  let anyOk = false;

  for (let i = 0; i < uniquePaths.length; i += STAT_BATCH_SIZE) {
    const chunk = uniquePaths.slice(i, i + STAT_BATCH_SIZE);
    const res = await host.statWorkspacePaths(workspaceId, chunk, { includeHash: options.includeHash ?? true }).catch(() => null);
    if (!res?.ok || !Array.isArray(res.items)) continue;
    anyOk = true;
    for (const item of res.items) {
      statByPath.set(item.path, {
        exists: item.exists,
        kind: item.kind,
        size: item.size,
        sha256: item.sha256,
        fingerprint: item.fingerprint,
      });
    }
  }

  if (!anyOk) {
    return {
      ok: false,
      checkedCount: 0,
      results: [],
      updatedNodes: [...nodes],
      driftedNodeIds: [],
      missingNodeIds: [],
      restoredNodeIds: [],
      updatedNodeIds: [],
    };
  }

  const results: ReconciledReferenceNodeResult[] = [];
  const driftedNodeIds: string[] = [];
  const missingNodeIds: string[] = [];
  const restoredNodeIds: string[] = [];
  const updatedNodeIds: string[] = [];
  const nextById = new Map<string, WorkbenchNode>();

  for (const node of candidateNodes) {
    const wsPath = node.data.workspacePath!.trim();
    const stat = statByPath.get(wsPath);
    if (!stat) continue;

    if (!stat.exists) {
      missingNodeIds.push(node.id);
      const nextNode = node.data.workspacePathStatus !== 'missing'
        ? applyReferenceSourcePatch(node, { workspacePathStatus: 'missing' })
        : node;
      const patch = diffReferenceSourceNodePatch(node, nextNode);
      if (Object.keys(patch).length > 0) {
        updatedNodeIds.push(node.id);
      }
      nextById.set(node.id, nextNode);
      results.push({
        nodeId: node.id,
        node: nextNode,
        patch,
        exists: false,
        drifted: false,
        restored: false,
      });
      continue;
    }

    const meta = readReferenceSourceMetadata(node);
    const restored = node.data.workspacePathStatus === 'missing';
    if (node.data.workspacePathStatus !== 'matched') {
      restoredNodeIds.push(node.id);
    }

    const prevVersion = nonEmptyStr(node.data.fileVersion) ?? meta.fileVersion;
    const prevIsSha256 = isValidSha256Hex(prevVersion);
    const statSha = nonEmptyStr(stat.sha256);
    const statFp = nonEmptyStr(stat.fingerprint);
    const nextVersion = statSha ?? (!prevIsSha256 ? statFp : undefined);
    const effectiveVersion = nextVersion ?? (prevIsSha256 ? prevVersion : undefined);

    const sizeChanged = typeof stat.size === 'number' && typeof meta.size === 'number' && stat.size !== meta.size;
    const versionChanged = Boolean(nextVersion && prevVersion && nextVersion !== prevVersion);
    const existingCache = meta.companionCachePath;
    const cacheShaMismatch = Boolean(
      statSha
      && isValidSha256Hex(statSha)
      && existingCache
      && !existingCache.toLowerCase().includes(statSha.toLowerCase()),
    );
    const contentChanged = versionChanged || sizeChanged || cacheShaMismatch;
    if (contentChanged) {
      driftedNodeIds.push(node.id);
    }

    const preview = readMaterialPreviewObject(node.data.materialPreview);
    const needsStatusUpdate = node.data.workspacePathStatus !== 'matched';
    const needsVersionUpdate = Boolean(nextVersion && nextVersion !== prevVersion);
    const needsSizeUpdate = typeof stat.size === 'number' && stat.size !== meta.size;
    const needsCacheClear = Boolean(contentChanged && (node.data.companionCachePath !== undefined || preview?.companionCachePath !== undefined));
    const needsPreviewSync = Boolean(
      preview && !meta.isFolder && meta.kind !== 'pdf' && (
        (typeof stat.size === 'number' && stat.size !== preview.size)
        || (effectiveVersion && effectiveVersion !== preview.fileVersion)
        || (contentChanged && preview.companionCachePath !== undefined)
      ),
    );

    const update: ReferenceMetadataUpdate = {};
    let hasUpdate = false;
    if (needsStatusUpdate) {
      update.workspacePathStatus = 'matched';
      hasUpdate = true;
    }
    if (needsVersionUpdate || needsPreviewSync) {
      if (effectiveVersion) {
        update.fileVersion = effectiveVersion;
        hasUpdate = true;
      }
    }
    if (needsSizeUpdate || needsPreviewSync) {
      if (typeof stat.size === 'number') {
        update.size = stat.size;
        hasUpdate = true;
      }
    }
    if (needsCacheClear) {
      update.companionCachePath = undefined;
      hasUpdate = true;
    }

    if (options.refreshFolders !== false && meta.isFolder && stat.kind === 'directory') {
      const refreshedEntries = await refreshFolderEntriesFromWorkspace(
        workspaceId,
        wsPath,
        meta.title,
        meta.entries,
        host,
      );
      if (refreshedEntries && !folderEntriesEqual(meta.entries, refreshedEntries)) {
        update.entries = refreshedEntries;
        update.nextKind = 'folder';
        hasUpdate = true;
      }
    }

    const nextNode = hasUpdate ? applyReferenceSourcePatch(node, update) : node;
    const patch = diffReferenceSourceNodePatch(node, nextNode);
    if (Object.keys(patch).length > 0) {
      updatedNodeIds.push(node.id);
    }
    nextById.set(node.id, nextNode);
    results.push({
      nodeId: node.id,
      node: nextNode,
      patch,
      exists: true,
      drifted: contentChanged,
      restored,
      ...(effectiveVersion ? { liveFileVersion: effectiveVersion } : {}),
    });
  }

  const updatedNodes = nodes.map((node) => nextById.get(node.id) ?? node);
  return {
    ok: true,
    checkedCount: candidateNodes.length,
    results,
    updatedNodes,
    driftedNodeIds,
    missingNodeIds,
    restoredNodeIds,
    updatedNodeIds,
  };
}

export interface ProbeFolderEntryResult {
  ok: boolean;
  exists: boolean;
  liveFileVersion?: string;
  size?: number;
  drifted: boolean;
  patch: Partial<WorkbenchNode['data']>;
}

/**
 * Probe a single child file entry inside a folder Reference Source card against the workspace host,
 * applying the same SHA-256 non-downgrade and stale `companionCachePath` invalidation rules.
 */
export async function probeFolderEntryInWorkspace(
  folderNode: WorkbenchNode,
  entry: MaterialEntry,
  workspaceId: string,
  host: MaterialsHost = defaultMaterialsHost,
): Promise<ProbeFolderEntryResult> {
  const meta = readReferenceSourceMetadata(folderNode, entry);
  if (!workspaceId || !meta.hasWorkspacePath) {
    return { ok: false, exists: true, drifted: false, patch: {} };
  }
  const res = await host.statWorkspacePaths(workspaceId, [meta.resolvedPath], { includeHash: true }).catch(() => null);
  if (!res?.ok || !Array.isArray(res.items)) {
    return { ok: false, exists: true, drifted: false, patch: {} };
  }
  const item = res.items[0];
  if (!item) {
    return { ok: false, exists: true, drifted: false, patch: {} };
  }
  if (!item.exists) {
    return { ok: true, exists: false, drifted: false, patch: {} };
  }

  const prevVersion = meta.fileVersion;
  const prevIsSha256 = isValidSha256Hex(prevVersion);
  const statSha = nonEmptyStr(item.sha256);
  const statFp = nonEmptyStr(item.fingerprint);
  const nextVersion = statSha ?? (!prevIsSha256 ? statFp : undefined);
  const effectiveVersion = nextVersion ?? (prevIsSha256 ? prevVersion : undefined);

  const sizeChanged = typeof item.size === 'number' && typeof entry.size === 'number' && item.size !== entry.size;
  const versionChanged = Boolean(nextVersion && prevVersion && nextVersion !== prevVersion);
  const cacheShaMismatch = Boolean(
    statSha
    && isValidSha256Hex(statSha)
    && entry.companionCachePath
    && !entry.companionCachePath.toLowerCase().includes(statSha.toLowerCase()),
  );
  const drifted = versionChanged || sizeChanged || cacheShaMismatch;

  const update: ReferenceMetadataUpdate = {};
  let hasUpdate = false;
  if (effectiveVersion && effectiveVersion !== prevVersion) {
    update.fileVersion = effectiveVersion;
    hasUpdate = true;
  }
  if (typeof item.size === 'number' && item.size !== entry.size) {
    update.size = item.size;
    hasUpdate = true;
  }
  if (drifted && entry.companionCachePath !== undefined) {
    update.companionCachePath = undefined;
    hasUpdate = true;
  }

  const patchedNode = hasUpdate ? applyFolderEntryPatch(folderNode, entry.id, update) : folderNode;
  const patch = diffReferenceSourceNodePatch(folderNode, patchedNode);
  return {
    ok: true,
    exists: true,
    ...(effectiveVersion ? { liveFileVersion: effectiveVersion } : {}),
    ...(typeof item.size === 'number' ? { size: item.size } : {}),
    drifted,
    patch,
  };
}

export type PrepareRelocateResult =
  | {
      ok: true;
      node: WorkbenchNode;
      patch: Partial<WorkbenchNode['data']>;
      workspacePath: string;
      fileVersion?: string;
      size?: number;
      isDirectory: boolean;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Pure/host-injected relocate transition for a Reference Source card:
 * validates path, stats target on workspace host, refreshes folder entries (preserving matching IDs/ranges),
 * clears all stale format skeleton fields (`resetSkeleton: true`), and re-hydrates the new target's skeleton.
 */
export async function prepareRelocatedReferenceNode(
  node: WorkbenchNode,
  rawNextPath: string,
  workspaceId: string | null | undefined,
  options: { host?: MaterialsHost } = {},
): Promise<PrepareRelocateResult> {
  const checked = validateWorkspacePathDraft(rawNextPath);
  if (!checked.valid || !checked.normalized) {
    return {
      ok: false,
      error: checked.valid ? '请输入有效的工作区相对路径。' : checked.error,
    };
  }
  const normalized = checked.normalized;
  if (node.data.kind !== 'file' || node.data.archived) {
    return {
      ok: false,
      error: node.data.archived ? '已归档引用资料不可重新定位。' : '目标引用资料卡已不存在。',
    };
  }

  const prevMeta = readReferenceSourceMetadata(node);
  const host = options.host ?? defaultMaterialsHost;
  let size: number | undefined;
  let fileVersion: string | undefined;
  let isDirectory = prevMeta.isFolder;
  let refreshedEntries: MaterialEntry[] | undefined;

  if (workspaceId) {
    const statRes = await host.statWorkspacePaths(workspaceId, [normalized], { includeHash: true }).catch(() => null);
    if (!statRes?.ok) {
      return { ok: false, error: statRes?.error || '无法校验工作区路径，请确认本地工作区服务已就绪。' };
    }
    const item = statRes.items[0];
    if (!item || !item.exists) {
      return { ok: false, error: `工作区中未找到「${normalized}」，请核对路径或从列表中选择文件。` };
    }
    size = item.size;
    fileVersion = item.sha256 ?? item.fingerprint;
    if (item.kind === 'directory' || item.kind === 'file') {
      isDirectory = item.kind === 'directory';
    }
    if (isDirectory) {
      const folderName = basenameOfWorkspacePath(normalized);
      refreshedEntries = await refreshFolderEntriesFromWorkspace(
        workspaceId,
        normalized,
        folderName,
        prevMeta.entries,
        host,
      ) ?? undefined;
    }
  }

  const nextName = basenameOfWorkspacePath(normalized);
  const nextPlugin = defaultMaterialRegistry.resolve({ name: nextName, isDirectory });
  const nextKind: MaterialKind = isDirectory
    ? 'folder'
    : (nextPlugin.classifyKind?.({ name: nextName }) ?? nextPlugin.kind);
  const nextLegacyFormat = isDirectory ? undefined : nextPlugin.detectLegacyFormat?.({ name: nextName });

  let relocatedNode = applyReferenceSourcePatch(node, {
    title: nextName,
    workspacePath: normalized,
    workspacePathStatus: 'matched',
    workspacePathCandidates: [normalized],
    ...(node.data.sourceOrigin === 'local-preview' ? { sourceOrigin: 'workspace-ref' as const } : {}),
    ...(typeof size === 'number' ? { size } : {}),
    ...(fileVersion ? { fileVersion } : {}),
    ...(nextLegacyFormat ? { legacyFormat: nextLegacyFormat } : {}),
    ...(isDirectory
      ? {
          entries: refreshedEntries ?? prevMeta.entries,
          reader: node.data.reader ?? { entryId: null, pages: {} },
        }
      : {}),
    legacyMode: node.data.sourceOrigin === 'imported-copy' ? 'copy' : 'reference',
    resetSkeleton: true,
    nextKind,
  });

  if (!isDirectory && !nextLegacyFormat && workspaceId) {
    const skeleton = await hydrateWorkspaceFileSkeleton({
      workspaceId,
      workspacePath: normalized,
      name: nextName,
      kind: nextKind,
      size,
      fileVersion,
      host,
    }).catch(() => null);
    if (skeleton) {
      relocatedNode = applyReferenceSourcePatch(relocatedNode, {
        ...(skeleton.fileVersion ? { fileVersion: skeleton.fileVersion } : {}),
        ...(typeof skeleton.size === 'number' ? { size: skeleton.size } : {}),
        ...(skeleton.encodingResolved
          ? { encoding: skeleton.encoding, encodingResolved: true }
          : skeleton.encoding !== undefined
            ? { encoding: skeleton.encoding }
            : {}),
        ...(skeleton.outline !== undefined ? { outline: skeleton.outline } : {}),
        ...(typeof skeleton.lineCount === 'number' ? { lineCount: skeleton.lineCount } : {}),
        ...(typeof skeleton.pageCount === 'number' ? { pageCount: skeleton.pageCount } : {}),
        ...(typeof skeleton.slideCount === 'number' ? { slideCount: skeleton.slideCount } : {}),
        ...(typeof skeleton.wordCount === 'number' ? { wordCount: skeleton.wordCount } : {}),
        ...(typeof skeleton.tableCount === 'number' ? { tableCount: skeleton.tableCount } : {}),
        ...(skeleton.companionCachePath !== undefined ? { companionCachePath: skeleton.companionCachePath } : {}),
        ...(skeleton.profile ? { profile: skeleton.profile } : {}),
        ...(skeleton.sheets ? { sheets: skeleton.sheets } : {}),
        ...(skeleton.table ? { table: skeleton.table } : {}),
        ...(skeleton.parseError ? { parseError: skeleton.parseError } : {}),
        ...(skeleton.clearedParseError ? { clearedParseError: true } : {}),
      });
    }
  }

  const finalMeta = readReferenceSourceMetadata(relocatedNode);
  const patch = diffReferenceSourceNodePatch(node, relocatedNode);
  return {
    ok: true,
    node: relocatedNode,
    patch,
    workspacePath: normalized,
    ...(finalMeta.fileVersion ? { fileVersion: finalMeta.fileVersion } : {}),
    ...(typeof finalMeta.size === 'number' ? { size: finalMeta.size } : {}),
    isDirectory,
  };
}

/**
 * Synthesize a canonical Reference Source node from a standalone `ResearchLocalPdf` descriptor
 * so `InlinePdfReader` (when mounted without a `node` prop) routes through unified `loadSourceBytes` / `loadFullPdfBytes`.
 */
export function synthesizePdfFallbackNode(sourceId: string, reference: ResearchLocalPdf): WorkbenchNode {
  return buildReferenceSourceNode({
    id: sourceId,
    position: { x: 0, y: 0 },
    name: reference.name,
    kind: 'pdf',
    sourceOrigin: reference.mode === 'reference' ? 'workspace-ref' : 'local-preview',
    ...(reference.handleId ? { handleId: reference.handleId } : {}),
    ...(typeof reference.size === 'number' ? { size: reference.size } : {}),
    legacyMode: reference.mode ?? 'copy',
  });
}

/**
 * Compute the updated Reference Source node & minimal patch for `replaceImportedCopySource`,
 * handling both PDF and non-PDF replacements, clearing stale skeleton fields (`resetSkeleton: true`),
 * detecting table header drift, and preserving existing unknown fields on `node.data` / `researchFile`.
 */
export function prepareReplacedImportedCopyNode(input: {
  existing: WorkbenchNode;
  fileName: string;
  fileType?: string;
  fileSize: number;
  handleId: string;
  sourceOrigin: MaterialSourceOrigin;
  workspacePath?: string;
  fileVersion: string;
  kind: Exclude<MaterialKind, 'folder'>;
  summary: MaterialSummaryResult;
}): { node: WorkbenchNode; patch: Partial<WorkbenchNode['data']> } {
  const { existing, fileName, fileType, fileSize, handleId, sourceOrigin, workspacePath, fileVersion, kind, summary } = input;
  const prevMeta = readReferenceSourceMetadata(existing);
  const prevSheets = Array.isArray(prevMeta.sheets) && prevMeta.sheets.length > 0
    ? prevMeta.sheets
    : (prevMeta.profile ? [prevMeta.profile] : []);
  const nextSheets = Array.isArray(summary.sheets) && summary.sheets.length > 0
    ? summary.sheets
    : (summary.profile ? [summary.profile] : []);
  const isTableReplacement = (summary.kind === 'table' || summary.kind === 'excel') && nextSheets.length > 0;
  const drift = isTableReplacement
    ? detectTableHeaderDrift({
        previousSheets: prevSheets,
        nextSheets,
        columnSelections: existing.data.columnSelections,
        legacySelectedColumns: prevMeta.legacySelectedColumns,
      })
    : null;
  const nextColumnSelections = drift
    ? (drift.drifted ? drift.cleanedSelections : existing.data.columnSelections)
    : undefined;
  const nextStaleColumns = drift?.drifted
    ? mergeStaleColumnNotices(existing.data.staleColumns, drift.staleColumns)
    : undefined;
  const nextSelectedCols = drift?.cleanedLegacyColumns ?? prevMeta.legacySelectedColumns ?? [];

  const nextNode = applyReferenceSourcePatch(existing, {
    title: summary.title || fileName,
    mimeType: summary.mimeType ?? (fileType || undefined),
    size: typeof summary.size === 'number' ? summary.size : fileSize,
    sourceOrigin,
    workspacePath,
    workspacePathStatus: workspacePath ? 'matched' : 'unmatched',
    workspacePathCandidates: workspacePath ? [workspacePath] : [],
    fileVersion,
    handleId,
    legacyMode: 'copy',
    ...(isTableReplacement ? { selectedColumnsLegacy: nextSelectedCols } : { selectedColumnsLegacy: [] }),
    ...(summary.encoding ? { encoding: summary.encoding } : {}),
    ...(summary.companionCachePath ? { companionCachePath: summary.companionCachePath } : {}),
    ...(summary.outline ? { outline: summary.outline } : {}),
    ...(typeof summary.lineCount === 'number' ? { lineCount: summary.lineCount } : {}),
    ...(typeof summary.pageCount === 'number' ? { pageCount: summary.pageCount } : {}),
    ...(typeof summary.slideCount === 'number' ? { slideCount: summary.slideCount } : {}),
    ...(typeof summary.wordCount === 'number' ? { wordCount: summary.wordCount } : {}),
    ...(typeof summary.tableCount === 'number' ? { tableCount: summary.tableCount } : {}),
    ...(summary.table ? { table: summary.table } : {}),
    ...(summary.profile ? { profile: summary.profile } : {}),
    ...(summary.sheets ? { sheets: summary.sheets } : {}),
    ...(summary.legacyFormat ? { legacyFormat: summary.legacyFormat } : {}),
    ...(summary.parseError ? { parseError: summary.parseError } : {}),
    ...(summary.model3d ? { model3d: summary.model3d } : {}),
    ...(summary.database ? { database: summary.database } : {}),
    ...(summary.imageDataUrl ? { imageDataUrl: summary.imageDataUrl } : {}),
    ...(nextColumnSelections !== undefined ? { columnSelections: nextColumnSelections } : {}),
    ...(nextStaleColumns !== undefined ? { staleColumns: nextStaleColumns } : {}),
    resetSkeleton: true,
    nextKind: kind,
  });

  // Note: title for `question` / `attachmentNames` must be `fileName` even if summary.title differs
  const normalizedTitleNode = nextNode.data.question === fileName
    ? nextNode
    : {
        ...nextNode,
        data: {
          ...nextNode.data,
          question: fileName,
          attachmentNames: [fileName],
        },
      };

  return {
    node: normalizedTitleNode,
    patch: diffReferenceSourceNodePatch(existing, normalizedTitleNode),
  };
}

export type ReferenceCardPositionOptions =
  | {
      mode: 'non-overlapping';
      desired: { x: number; y: number };
      occupied: readonly WorkbenchNode[];
      width?: number;
      height?: number;
    }
  | {
      mode: 'cascade' | 'spread';
      origin: { x: number; y: number };
      index: number;
      occupied: readonly WorkbenchNode[];
      width?: number;
      height?: number;
    }
  | {
      mode: 'adjacent-right' | 'adjacent-below';
      anchor: WorkbenchNode;
      occupied: readonly WorkbenchNode[];
      width?: number;
      height?: number;
    };

function resolveNonOverlappingDesired(
  desired: { x: number; y: number },
  width: number,
  height: number,
  occupied: readonly WorkbenchNode[],
): { x: number; y: number } {
  const gap = 44;
  const pos = { x: Math.round(desired.x), y: Math.round(desired.y) };
  for (let attempt = 0; attempt < 16; attempt++) {
    const collider = occupied.find((existing) => {
      const ew = existing.width ?? 408;
      const eh = existing.height ?? 280;
      return pos.x < existing.position.x + ew + gap
        && pos.x + width + gap > existing.position.x
        && pos.y < existing.position.y + eh + gap
        && pos.y + height + gap > existing.position.y;
    });
    if (!collider) break;
    pos.x = Math.round(collider.position.x + (collider.width ?? 408) + gap);
  }
  return pos;
}

/**
 * Single canonical card-placement helper for Reference Source cards (replaces 4 duplicated helpers
 * across `workspace-reference.ts`, `import-batch.ts`, `source-loader.ts`, and `mount-workspace-artifact.ts`).
 */
export function resolveReferenceCardPosition(
  options: ReferenceCardPositionOptions,
): { x: number; y: number } {
  const width = options.width ?? 360;
  const height = options.height ?? (options.mode === 'adjacent-right' || options.mode === 'adjacent-below' ? 220 : 280);

  if (options.mode === 'non-overlapping') {
    return resolveNonOverlappingDesired(options.desired, width, height, options.occupied);
  }

  if (options.mode === 'cascade' || options.mode === 'spread') {
    if (options.mode === 'cascade') {
      return {
        x: Math.round(options.origin.x + options.index * 36),
        y: Math.round(options.origin.y + options.index * 28),
      };
    }
    return resolveNonOverlappingDesired(
      {
        x: Math.round(options.origin.x + Math.floor(options.index / 2) * 408),
        y: Math.round(options.origin.y + (options.index % 2) * 420),
      },
      width,
      height,
      options.occupied,
    );
  }

  const overlaps = (x: number, y: number) => options.occupied.some((existing) => {
    if (existing.data.archived) return false;
    const ew = existing.width ?? 360;
    const eh = existing.height ?? 220;
    return x < existing.position.x + ew + 16
      && x + width + 16 > existing.position.x
      && y < existing.position.y + eh + 16
      && y + height + 16 > existing.position.y;
  });

  if (options.mode === 'adjacent-right') {
    const startX = Math.round(options.anchor.position.x + (options.anchor.width ?? 408) + 36);
    const startY = Math.round(options.anchor.position.y);
    for (let row = 0; row < 8; row += 1) {
      for (let col = 0; col < 3; col += 1) {
        const cx = startX + col * (width + 24);
        const cy = startY + row * (height + 24);
        if (!overlaps(cx, cy)) return { x: cx, y: cy };
      }
    }
    return { x: startX, y: startY };
  }

  const anchor = options.mode === 'adjacent-below' ? options.anchor : undefined;
  if (!anchor) {
    return { x: 0, y: 0 };
  }
  const sourceHeight = typeof anchor.height === 'number'
    && Number.isFinite(anchor.height)
    && anchor.height > 0
    ? anchor.height
    : 320;
  const baseX = Math.round(anchor.position.x);
  const baseY = Math.round(anchor.position.y + sourceHeight + 48);
  for (let row = 0; row < 6; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      const candidateX = baseX + col * (width + 24);
      const candidateY = baseY + row * (height + 24);
      if (!overlaps(candidateX, candidateY)) {
        return { x: candidateX, y: candidateY };
      }
    }
  }
  return { x: baseX, y: baseY };
}
