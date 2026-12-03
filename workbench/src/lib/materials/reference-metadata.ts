import type { CanvasMaterialPreview } from '../canvas-material-import.ts';
import type { WorkbenchNode } from '../model.ts';
import { readLocalPdfReference, readResearchFileReference } from './reference-decoders.ts';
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
  Model3dSummaryMeta,
  TableColumnSelection,
  TableSheetProfile,
  WorkspacePathStatus,
} from './types.ts';
import { basenameOfWorkspacePath } from './host.ts';
import { resolveNodeWorkspacePath } from './workspace-match.ts';

export interface CanonicalReferenceMetadata {
  isFolder: boolean;
  kind: MaterialKind;
  title: string;
  mimeType?: string;
  size?: number;
  sourceOrigin: MaterialSourceOrigin;
  hasWorkspacePath: boolean;
  workspacePath?: string;
  workspacePathStatus: WorkspacePathStatus;
  workspacePathCandidates: string[];
  resolvedPath: string;
  handleId?: string;
  fileVersion?: string;
  encoding?: string;
  companionCachePath?: string;
  legacyFormat?: LegacyBinaryFormat;
  outline?: MaterialOutlineItem[];
  lineCount?: number;
  pageCount?: number;
  slideCount?: number;
  wordCount?: number;
  tableCount?: number;
  profile?: TableSheetProfile;
  sheets?: TableSheetProfile[];
  table?: CanvasMaterialPreview['table'];
  parseError?: string;
  staleColumns: MaterialStaleColumnNotice[];
  aggregatedStaleColumns: MaterialStaleColumnNotice[];
  columnSelections?: TableColumnSelection[];
  legacySelectedColumns: string[];
  dbSelections?: DatabaseTableSelection[];
  structuralRange?: WorkbenchNode['data']['structuralRange'];
  entries: MaterialEntry[];
  reader?: MaterialReaderState;
  model3d?: Model3dSummaryMeta;
  database?: DatabaseSummaryMeta;
  imageDataUrl?: string;
}

export function nonEmptyStr(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function readMaterialPreviewObject(value: unknown): CanvasMaterialPreview | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const candidate = value as Partial<CanvasMaterialPreview>;
  if (typeof candidate.kind !== 'string' || typeof candidate.title !== 'string') return undefined;
  return candidate as CanvasMaterialPreview;
}

export function readCanonicalFolderEntries(node: WorkbenchNode): MaterialEntry[] {
  if (Array.isArray(node.data.entries)) {
    return node.data.entries as MaterialEntry[];
  }
  const rf = node.data.researchFile as { kind?: unknown; entries?: unknown } | undefined;
  if (rf?.kind === 'local-folder' && Array.isArray(rf.entries)) {
    return rf.entries as MaterialEntry[];
  }
  const preview = readMaterialPreviewObject(node.data.materialPreview);
  if (preview?.kind === 'folder' && Array.isArray(preview.entries)) {
    return preview.entries.map((item, idx) => ({
      id: typeof item.id === 'string' && item.id ? item.id : `entry-${idx}`,
      name: typeof item.name === 'string' && item.name ? item.name : (item.path.split('/').pop() ?? item.path),
      path: item.path,
      kind: (typeof item.kind === 'string' ? item.kind : 'file') as MaterialEntry['kind'],
      size: typeof item.size === 'number' ? item.size : 0,
      ...(typeof item.mimeType === 'string' ? { mimeType: item.mimeType } : {}),
      ...(typeof item.handleId === 'string' ? { handleId: item.handleId } : {}),
      ...(typeof item.fileVersion === 'string' ? { fileVersion: item.fileVersion } : {}),
      ...(typeof item.encoding === 'string' ? { encoding: item.encoding } : {}),
      ...(typeof item.companionCachePath === 'string' ? { companionCachePath: item.companionCachePath } : {}),
      ...(Array.isArray(item.outline) ? { outline: item.outline } : {}),
      ...(typeof item.lineCount === 'number' ? { lineCount: item.lineCount } : {}),
      ...(typeof item.pageCount === 'number' ? { pageCount: item.pageCount } : {}),
      ...(typeof item.slideCount === 'number' ? { slideCount: item.slideCount } : {}),
      ...(typeof item.wordCount === 'number' ? { wordCount: item.wordCount } : {}),
      ...(typeof item.tableCount === 'number' ? { tableCount: item.tableCount } : {}),
      ...(item.structuralRange ? { structuralRange: item.structuralRange } : {}),
      ...(item.profile ? { profile: item.profile } : {}),
      ...(Array.isArray(item.sheets) ? { sheets: item.sheets } : {}),
      ...(Array.isArray(item.columnSelections) ? { columnSelections: item.columnSelections } : {}),
      ...(Array.isArray(item.staleColumns) ? { staleColumns: item.staleColumns } : {}),
      ...(item.legacyFormat ? { legacyFormat: item.legacyFormat } : {}),
      ...(typeof item.parseError === 'string' ? { parseError: item.parseError } : {}),
      ...(item.model3d ? { model3d: item.model3d } : {}),
      ...(item.database ? { database: item.database } : {}),
      ...(Array.isArray(item.dbSelections) ? { dbSelections: item.dbSelections } : {}),
    }));
  }
  return [];
}

function collectValidStaleColumns(list: unknown): MaterialStaleColumnNotice[] {
  if (!Array.isArray(list)) return [];
  const out: MaterialStaleColumnNotice[] = [];
  for (const item of list) {
    if (
      item
      && typeof item === 'object'
      && Array.isArray((item as MaterialStaleColumnNotice).missingColumns)
      && (item as MaterialStaleColumnNotice).missingColumns.length > 0
    ) {
      out.push(item as MaterialStaleColumnNotice);
    }
  }
  return out;
}

export function readReferenceMetadataCore(
  node: WorkbenchNode,
  entry?: MaterialEntry,
  classifyFn?: (candidate: {
    name: string;
    mimeType?: string;
    isDirectory?: boolean;
    kindHint?: MaterialKind;
    node?: WorkbenchNode;
    entry?: MaterialEntry;
  }) => MaterialKind,
): CanonicalReferenceMetadata {
  const preview = readMaterialPreviewObject(node.data.materialPreview);
  const pdf = readLocalPdfReference(node.data.researchFile);
  const rf = readResearchFileReference(node.data.researchFile);
  const rawRf = node.data.researchFile && typeof node.data.researchFile === 'object'
    ? (node.data.researchFile as { kind?: unknown; name?: unknown; size?: unknown; mimeType?: unknown })
    : undefined;
  const isFolder = !entry && (
    preview?.kind === 'folder'
    || rawRf?.kind === 'local-folder'
    || Array.isArray(node.data.entries)
  );

  const rawWsPath = nonEmptyStr(node.data.workspacePath);
  const hasWorkspacePath = Boolean(rawWsPath);
  const firstQuestionLine = typeof node.data.question === 'string'
    ? node.data.question.split('\n').map((line) => line.trim()).find(Boolean)
    : undefined;
  const folderRfName = rawRf?.kind === 'local-folder' ? nonEmptyStr(rawRf.name) : undefined;
  const nodeTitle = nonEmptyStr(preview?.title)
    ?? nonEmptyStr(pdf?.name)
    ?? nonEmptyStr(rf?.name)
    ?? folderRfName
    ?? nonEmptyStr(node.data.attachmentNames?.[0])
    ?? firstQuestionLine
    ?? (rawWsPath ? nonEmptyStr(basenameOfWorkspacePath(rawWsPath)) : undefined)
    ?? '未命名引用资料';

  const title = entry ? (nonEmptyStr(entry.name) ?? nodeTitle) : nodeTitle;
  const mimeType = entry
    ? (nonEmptyStr(entry.mimeType) ?? (entry.kind === 'pdf' ? 'application/pdf' : undefined))
    : (nonEmptyStr(rf?.mimeType) ?? nonEmptyStr(preview?.mimeType) ?? (pdf ? 'application/pdf' : undefined));
  const size = entry
    ? entry.size
    : (typeof preview?.size === 'number'
        ? preview.size
        : typeof pdf?.size === 'number'
          ? pdf.size
          : typeof rf?.size === 'number'
            ? rf.size
            : undefined);

  const handleId = entry ? nonEmptyStr(entry.handleId) : (nonEmptyStr(pdf?.handleId) ?? nonEmptyStr(rf?.handleId));
  const { resolvedPath } = resolveNodeWorkspacePath(node, entry?.path ?? title, entry);
  const sourceOrigin: MaterialSourceOrigin = node.data.sourceOrigin
    ?? (hasWorkspacePath && !handleId ? 'workspace-ref' : hasWorkspacePath ? 'imported-copy' : 'local-preview');
  const workspacePathStatus: WorkspacePathStatus = node.data.workspacePathStatus
    ?? (hasWorkspacePath ? 'matched' : 'unmatched');
  const workspacePathCandidates = Array.isArray(node.data.workspacePathCandidates)
    ? node.data.workspacePathCandidates
    : [];

  const entries = isFolder ? readCanonicalFolderEntries(node) : [];
  const kindHint: MaterialKind | undefined = entry
    ? entry.kind
    : isFolder
      ? 'folder'
      : ((preview?.kind as MaterialKind | undefined) ?? (pdf ? 'pdf' : undefined));
  const kind: MaterialKind = entry
    ? (entry.kind || (classifyFn ? classifyFn({ name: title, mimeType, entry }) : 'file'))
    : isFolder
      ? 'folder'
      : (kindHint ?? (classifyFn ? classifyFn({ name: title, mimeType, isDirectory: false, node }) : 'file'));

  const nodeStale = collectValidStaleColumns(node.data.staleColumns);
  const entryStale = entry ? collectValidStaleColumns(entry.staleColumns) : [];
  const aggregatedStaleColumns: MaterialStaleColumnNotice[] = [...nodeStale];
  if (isFolder) {
    for (const child of entries) {
      aggregatedStaleColumns.push(...collectValidStaleColumns(child.staleColumns));
    }
  }

  return {
    isFolder,
    kind,
    title,
    ...(mimeType ? { mimeType } : {}),
    ...(typeof size === 'number' ? { size } : {}),
    sourceOrigin,
    hasWorkspacePath,
    ...(rawWsPath ? { workspacePath: rawWsPath } : {}),
    workspacePathStatus,
    workspacePathCandidates,
    resolvedPath,
    ...(handleId ? { handleId } : {}),
    fileVersion: entry ? nonEmptyStr(entry.fileVersion) : (nonEmptyStr(node.data.fileVersion) ?? nonEmptyStr(preview?.fileVersion)),
    encoding: entry ? nonEmptyStr(entry.encoding) : (nonEmptyStr(node.data.encoding) ?? nonEmptyStr(preview?.encoding)),
    companionCachePath: entry
      ? nonEmptyStr(entry.companionCachePath)
      : (nonEmptyStr(node.data.companionCachePath) ?? nonEmptyStr(preview?.companionCachePath)),
    legacyFormat: entry ? entry.legacyFormat : preview?.legacyFormat,
    outline: entry ? entry.outline : (node.data.outline ?? preview?.outline),
    lineCount: entry ? entry.lineCount : (node.data.lineCount ?? preview?.lineCount),
    pageCount: entry ? entry.pageCount : (node.data.pageCount ?? preview?.pageCount),
    slideCount: entry ? entry.slideCount : (node.data.slideCount ?? preview?.slideCount),
    wordCount: entry ? entry.wordCount : preview?.wordCount,
    tableCount: entry ? entry.tableCount : preview?.tableCount,
    profile: entry ? entry.profile : preview?.profile,
    sheets: entry ? entry.sheets : preview?.sheets,
    table: entry ? undefined : preview?.table,
    parseError: entry ? entry.parseError : preview?.parseError,
    staleColumns: entry ? entryStale : nodeStale,
    aggregatedStaleColumns,
    columnSelections: entry ? entry.columnSelections : node.data.columnSelections,
    legacySelectedColumns: entry ? [] : (rf?.selectedColumns ?? []),
    dbSelections: entry ? entry.dbSelections : node.data.dbSelections,
    structuralRange: entry ? entry.structuralRange : node.data.structuralRange,
    entries,
    reader: node.data.reader,
    model3d: entry ? entry.model3d : preview?.model3d,
    database: entry ? entry.database : preview?.database,
    imageDataUrl: entry ? undefined : preview?.imageDataUrl,
  };
}
