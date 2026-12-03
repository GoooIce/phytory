import type { UseStore } from 'idb-keyval';
import { useWorkbench } from '../../store.ts';
import type { CanvasMaterialPreview } from '../canvas-material-import.ts';
import { inheritedCanvasWorkspace } from '../canvas-workspace-selection.ts';
import {
  defaultMaterialsHost,
  type WorkspaceBytesReadResult,
} from '../host-bridge.ts';
import {
  deleteStoredMaterialHandles,
  handlesStore,
  readStoredMaterialFile,
  retrieveOriginalFile,
  storeMaterialBatch,
} from '../local-material-storage.ts';
import { decodeGraph, type WorkbenchNode } from '../model.ts';
import { openPhytoryWorkspaceFile } from '../phytory-work-client.ts';
import { readResearchFileReference } from '../research-file.ts';
import { readLocalPdfReference } from '../research-pdf.ts';
import type { MaterialsHost } from './host.ts';
import { defaultMaterialRegistry } from './registry.ts';
import {
  classifyTableError,
  detectTableHeaderDrift,
  mergeStaleColumnNotices,
  type TableHeaderDriftResult,
} from './plugins/table.ts';
import {
  decodeTextBytes,
  type DecodedTextResult,
  type DetectedTextEncoding,
} from './text-encoding.ts';
import type {
  MaterialEntry,
  MaterialKind,
  MaterialSourceOrigin,
  TableColumnSelection,
  TableSheetProfile,
} from './types.ts';
import { resolveNodeWorkspacePath } from './workspace-match.ts';
import {
  getBoundWorkspaceRootPath,
  sha256Hex,
} from './workspace-reference.ts';

export type SourceLoadErrorCode =
  | 'missing'
  | 'unreadable'
  | 'truncated'
  | 'encrypted'
  | 'corrupted'
  | 'legacy-binary'
  | 'unbound'
  | 'oversized'
  | 'unsupported';

export interface SourceLoadTarget {
  node: WorkbenchNode;
  entry?: MaterialEntry;
  workspaceId?: string | null;
}

export interface SourceLoadOptions {
  /** Byte offset for bounded slice reads (default 0). */
  offset?: number;
  /** Maximum bytes to read (omit for full read within host bounds). */
  length?: number;
  /** Optional IndexedDB store override (primarily for tests). */
  idbStore?: UseStore;
  /** Optional MaterialsHost override (defaults to defaultMaterialsHost). */
  host?: MaterialsHost;
}

export interface LoadedSourceBytes {
  ok: true;
  bytes: Uint8Array;
  size: number;
  offset: number;
  bytesRead: number;
  truncated: boolean;
  /** Live content version fingerprint (preferred sha256 hex, or mtime+size fallback). */
  fileVersion: string;
  sha256?: string;
  mtimeMs?: number;
  channel: 'workspace' | 'indexeddb';
  resolvedPath: string;
  name: string;
  mimeType?: string;
}

export interface SourceLoadFailure {
  ok: false;
  code: SourceLoadErrorCode;
  message: string;
  status?: number;
  resolvedPath?: string;
  name: string;
  size?: number;
  mimeType?: string;
}

export type SourceLoadResult = LoadedSourceBytes | SourceLoadFailure;

export interface SourceTargetDescriptor {
  name: string;
  mimeType?: string;
  size?: number;
  resolvedPath: string;
  hasWorkspacePath: boolean;
  sourceOrigin: MaterialSourceOrigin;
  handleId?: string;
  isFolder: boolean;
  fileVersion?: string;
}

export function resolveSourceTargetDescriptor(target: SourceLoadTarget): SourceTargetDescriptor {
  const { node, entry } = target;
  const pdf = readLocalPdfReference(node.data.researchFile);
  const rf = readResearchFileReference(node.data.researchFile);
  const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
  const isFolder = !entry && (
    preview?.kind === 'folder'
    || (node.data.researchFile as { kind?: unknown } | undefined)?.kind === 'local-folder'
    || Array.isArray(node.data.entries)
  );
  const name = entry?.name
    ?? preview?.title
    ?? pdf?.name
    ?? rf?.name
    ?? node.data.attachmentNames[0]
    ?? node.data.question.split('\n')[0]
    ?? '未命名引用资料';
  const mimeType = entry?.mimeType ?? rf?.mimeType ?? preview?.mimeType ?? (pdf ? 'application/pdf' : undefined);
  const size = entry?.size ?? pdf?.size ?? rf?.size ?? preview?.size;
  const handleId = entry ? entry.handleId : (pdf?.handleId ?? rf?.handleId);
  const hasWorkspacePath = typeof node.data.workspacePath === 'string' && node.data.workspacePath.trim().length > 0;
  const { resolvedPath } = resolveNodeWorkspacePath(node, name, entry);
  const sourceOrigin: MaterialSourceOrigin = node.data.sourceOrigin
    ?? (hasWorkspacePath && !handleId ? 'workspace-ref' : hasWorkspacePath ? 'imported-copy' : 'local-preview');
  const fileVersion = entry?.fileVersion ?? node.data.fileVersion ?? preview?.fileVersion;

  return {
    name,
    ...(mimeType ? { mimeType } : {}),
    ...(typeof size === 'number' ? { size } : {}),
    resolvedPath,
    hasWorkspacePath,
    sourceOrigin,
    ...(handleId ? { handleId } : {}),
    isFolder,
    ...(fileVersion ? { fileVersion } : {}),
  };
}

function mapWorkspaceReadFailure(
  res: WorkspaceBytesReadResult,
  desc: SourceTargetDescriptor,
): SourceLoadFailure {
  const status = res.status;
  if (status === 404) {
    return {
      ok: false,
      code: 'missing',
      status,
      resolvedPath: desc.resolvedPath,
      name: desc.name,
      ...(typeof desc.size === 'number' ? { size: desc.size } : {}),
      ...(desc.mimeType ? { mimeType: desc.mimeType } : {}),
      message: '原文件已移动、重命名或删除，路径已失效。',
    };
  }
  if (status === 413) {
    return {
      ok: false,
      code: 'oversized',
      status,
      resolvedPath: desc.resolvedPath,
      name: desc.name,
      ...(typeof desc.size === 'number' ? { size: desc.size } : {}),
      ...(desc.mimeType ? { mimeType: desc.mimeType } : {}),
      message: res.error || '文件超出在线读取上限，请使用系统默认应用打开。',
    };
  }
  return {
    ok: false,
    code: 'unreadable',
    status,
    resolvedPath: desc.resolvedPath,
    name: desc.name,
    ...(typeof desc.size === 'number' ? { size: desc.size } : {}),
    ...(desc.mimeType ? { mimeType: desc.mimeType } : {}),
    message: res.error || '未能读取工作区原文件。',
  };
}

async function loadFromIndexedDb(
  desc: SourceTargetDescriptor,
  options: SourceLoadOptions,
): Promise<SourceLoadResult> {
  if (!desc.handleId) {
    return {
      ok: false,
      code: 'missing',
      resolvedPath: desc.resolvedPath,
      name: desc.name,
      ...(typeof desc.size === 'number' ? { size: desc.size } : {}),
      ...(desc.mimeType ? { mimeType: desc.mimeType } : {}),
      message: '找不到可用的本地文件副本，请重新导入或替换为新版文件。',
    };
  }
  try {
    const file = await readStoredMaterialFile(desc.handleId, options.idbStore ?? handlesStore);
    if (!file) {
      return {
        ok: false,
        code: 'missing',
        resolvedPath: desc.resolvedPath,
        name: desc.name,
        ...(typeof desc.size === 'number' ? { size: desc.size } : {}),
        ...(desc.mimeType ? { mimeType: desc.mimeType } : {}),
        message: '本地预览副本不可用，请重新导入或替换为新版文件。',
      };
    }
    const offset = typeof options.offset === 'number' && Number.isFinite(options.offset) && options.offset > 0
      ? Math.min(Math.floor(options.offset), file.size)
      : 0;
    const requestedLength = typeof options.length === 'number' && Number.isFinite(options.length) && options.length > 0
      ? Math.floor(options.length)
      : undefined;
    const end = requestedLength !== undefined ? Math.min(file.size, offset + requestedLength) : file.size;
    const sliceBlob = offset === 0 && end === file.size ? file : file.slice(offset, end);
    const bytes = new Uint8Array(await sliceBlob.arrayBuffer());
    const truncated = end < file.size;
    const sha256 = !truncated && offset === 0 ? sha256Hex(bytes) : undefined;
    const fileVersion = sha256 ?? desc.fileVersion ?? `mtime:${Math.floor(file.lastModified || 0)}:${file.size}`;
    return {
      ok: true,
      bytes,
      size: file.size,
      offset,
      bytesRead: bytes.byteLength,
      truncated,
      fileVersion,
      ...(sha256 ? { sha256 } : {}),
      mtimeMs: Math.floor(file.lastModified || 0),
      channel: 'indexeddb',
      resolvedPath: desc.resolvedPath,
      name: file.name || desc.name,
      ...(file.type || desc.mimeType ? { mimeType: file.type || desc.mimeType } : {}),
    };
  } catch (caught) {
    return {
      ok: false,
      code: 'unreadable',
      resolvedPath: desc.resolvedPath,
      name: desc.name,
      ...(typeof desc.size === 'number' ? { size: desc.size } : {}),
      ...(desc.mimeType ? { mimeType: desc.mimeType } : {}),
      message: caught instanceof Error && caught.message ? caught.message : '读取本地文件失败。',
    };
  }
}

/**
 * Unified source byte loader:
 * - Reads live bytes + `sha256` from the host workspace for `workspace-ref` and disk-backed `imported-copy`.
 * - Never falls back to stale IndexedDB when a `workspace-ref` is missing on disk.
 * - Falls back to IndexedDB for unbound `local-preview` copies (or offline `imported-copy` when host is unreachable).
 */
export async function loadSourceBytes(
  target: SourceLoadTarget,
  options: SourceLoadOptions = {},
): Promise<SourceLoadResult> {
  const desc = resolveSourceTargetDescriptor(target);
  const workspaceId = typeof target.workspaceId === 'string' && target.workspaceId.trim()
    ? target.workspaceId.trim()
    : null;
  const host = options.host ?? defaultMaterialsHost;

  const shouldTryWorkspace = desc.hasWorkspacePath && (
    desc.sourceOrigin === 'workspace-ref'
    || desc.sourceOrigin === 'imported-copy'
    || !desc.handleId
  );

  if (shouldTryWorkspace) {
    if (!workspaceId) {
      if (desc.sourceOrigin === 'workspace-ref' || !desc.handleId) {
        return {
          ok: false,
          code: 'unbound',
          resolvedPath: desc.resolvedPath,
          name: desc.name,
          ...(typeof desc.size === 'number' ? { size: desc.size } : {}),
          ...(desc.mimeType ? { mimeType: desc.mimeType } : {}),
          message: '当前画布尚未绑定工作区，绑定后即可直接读取工作区原件。',
        };
      }
      return loadFromIndexedDb(desc, options);
    }

    const res = await host.readWorkspaceBytes({
      workspaceId,
      path: desc.resolvedPath,
      ...(typeof options.offset === 'number' ? { offset: options.offset } : {}),
      ...(typeof options.length === 'number' ? { length: options.length } : {}),
    });

    if (res.ok && res.bytes) {
      const offset = res.offset ?? options.offset ?? 0;
      const truncated = res.truncated === true;
      const computedSha = !res.sha256 && !truncated && offset === 0 ? sha256Hex(res.bytes) : undefined;
      const sha256 = res.sha256 ?? computedSha;
      const size = res.size ?? res.bytes.byteLength;
      const fileVersion = sha256 ?? res.fingerprint ?? `mtime:${res.mtimeMs ?? 0}:${size}`;
      return {
        ok: true,
        bytes: res.bytes,
        size,
        offset,
        bytesRead: res.bytesRead ?? res.bytes.byteLength,
        truncated,
        fileVersion,
        ...(sha256 ? { sha256 } : {}),
        ...(typeof res.mtimeMs === 'number' ? { mtimeMs: res.mtimeMs } : {}),
        channel: 'workspace',
        resolvedPath: res.path || desc.resolvedPath,
        name: desc.name,
        ...(desc.mimeType ? { mimeType: desc.mimeType } : {}),
      };
    }

    // For imported copies, allow IndexedDB fallback ONLY when the host transport is offline (status === 0).
    if (desc.sourceOrigin === 'imported-copy' && desc.handleId && (res.status === 0 || res.status === undefined)) {
      return loadFromIndexedDb(desc, options);
    }

    return mapWorkspaceReadFailure(res, desc);
  }

  return loadFromIndexedDb(desc, options);
}

/** Alias for bounded slice reads via the unified source loader. */
export async function loadSourceSlice(
  target: SourceLoadTarget,
  options: SourceLoadOptions & { length?: number } = {},
): Promise<SourceLoadResult> {
  return loadSourceBytes(target, options);
}

export interface TableSourceLoadOptions extends SourceLoadOptions {
  previousSheets?: readonly TableSheetProfile[];
  columnSelections?: readonly TableColumnSelection[];
  legacySelectedColumns?: readonly string[];
  maxCsvBytes?: number;
}

export type TableSourceLoadResult =
  | {
      ok: true;
      isWorkbook: boolean;
      profile: TableSheetProfile;
      sheets: TableSheetProfile[];
      encoding?: string;
      fileVersion: string;
      drift: TableHeaderDriftResult;
    }
  | {
      ok: false;
      legacyFormat?: 'xls';
      errorCode: SourceLoadErrorCode;
      message: string;
    };

/**
 * Load and parse a table source (CSV/TSV via bounded-prefix streaming + encoding detection, or XLSX),
 * detecting header drift against previously frozen column selections.
 */
export async function loadAndAnalyzeTableSource(
  target: SourceLoadTarget,
  options: TableSourceLoadOptions = {},
): Promise<TableSourceLoadResult> {
  const desc = resolveSourceTargetDescriptor(target);
  const mime = desc.mimeType ?? '';
  const initialPlugin = defaultMaterialRegistry.resolve({ name: desc.name, mimeType: mime });
  if (initialPlugin.detectLegacyFormat?.({ name: desc.name, mimeType: mime }) === 'xls') {
    return {
      ok: false,
      legacyFormat: 'xls',
      errorCode: 'legacy-binary',
      message: '旧版二进制 .xls 暂不支持在线预览，请使用系统默认应用打开。',
    };
  }

  const initialKind = defaultMaterialRegistry.classify({ name: desc.name, mimeType: mime });
  const isWorkbookInitial = initialKind === 'excel';
  const initialSpec = initialPlugin.getSkeletonReadSpec?.({
    name: desc.name,
    mimeType: mime,
    kindHint: initialKind,
  });
  const csvMaxBytes = options.maxCsvBytes ?? initialSpec?.maxBytes;
  const loaded = await loadSourceBytes(target, {
    ...(options.idbStore ? { idbStore: options.idbStore } : {}),
    ...(options.host ? { host: options.host } : {}),
    ...(isWorkbookInitial ? {} : typeof csvMaxBytes === 'number' && csvMaxBytes > 0 ? { length: csvMaxBytes } : {}),
  });

  if (!loaded.ok) {
    return {
      ok: false,
      errorCode: loaded.code,
      message: loaded.message,
    };
  }

  const loadedMime = loaded.mimeType ?? mime;
  const plugin = defaultMaterialRegistry.resolve({ name: loaded.name, mimeType: loadedMime });
  if (plugin.detectLegacyFormat?.({ name: loaded.name, mimeType: loadedMime }) === 'xls') {
    return {
      ok: false,
      legacyFormat: 'xls',
      errorCode: 'legacy-binary',
      message: '旧版二进制 .xls 暂不支持在线预览，请使用系统默认应用打开。',
    };
  }

  const isWorkbook = defaultMaterialRegistry.classify({ name: loaded.name, mimeType: loadedMime }) === 'excel';
  if (isWorkbook && loaded.truncated) {
    return {
      ok: false,
      errorCode: 'oversized',
      message: '表格文件体积超出在线预览上限，请使用系统默认应用打开。',
    };
  }

  const summary = await plugin.extractSummary(
    {
      bytes: loaded.bytes,
      fileName: loaded.name,
      ...(loadedMime ? { mimeType: loadedMime } : {}),
      size: loaded.size,
      truncated: loaded.truncated,
    },
    isWorkbook ? undefined : { maxPreviewBytes: csvMaxBytes },
  );

  if (summary.parseError) {
    return {
      ok: false,
      errorCode: isWorkbook ? classifyTableError(summary.parseError) : 'corrupted',
      message: summary.parseError,
    };
  }

  if (!summary.profile) {
    return {
      ok: false,
      errorCode: 'corrupted',
      message: '未能解析这份表格，请检查文件格式或密码。',
    };
  }

  const nextSheets = Array.isArray(summary.sheets) && summary.sheets.length > 0
    ? summary.sheets
    : [summary.profile];
  const drift = detectTableHeaderDrift({
    previousSheets: options.previousSheets ?? [],
    nextSheets,
    columnSelections: options.columnSelections,
    legacySelectedColumns: options.legacySelectedColumns,
  });

  return {
    ok: true,
    isWorkbook,
    profile: summary.profile,
    sheets: nextSheets,
    ...(summary.encoding ? { encoding: summary.encoding } : {}),
    fileVersion: loaded.fileVersion,
    drift,
  };
}

export type LoadedSourceTextSlice = (LoadedSourceBytes & { decoded: DecodedTextResult }) | SourceLoadFailure;

/**
 * Load a bounded byte slice from the unified source loader and decode it with BOM/heuristic encoding detection.
 */
export async function loadSourceTextSlice(
  target: SourceLoadTarget,
  options: SourceLoadOptions & { maxBytes?: number; hint?: DetectedTextEncoding } = {},
): Promise<LoadedSourceTextSlice> {
  const length = options.length ?? options.maxBytes;
  const loaded = await loadSourceBytes(target, {
    ...options,
    ...(typeof length === 'number' ? { length } : {}),
  });
  if (!loaded.ok) return loaded;
  const decoded = decodeTextBytes(loaded.bytes, {
    ...(typeof options.maxBytes === 'number' ? { maxBytes: options.maxBytes } : {}),
    sourceTruncated: loaded.truncated,
    ...(options.hint ? { hint: options.hint } : {}),
  });
  return {
    ...loaded,
    decoded,
  };
}

/**
 * Open a Reference Source file (or folder child) using the system default application
 * (Electron `shell.openPath` -> DSH host `openWorkspacePath` -> browser file download fallback).
 */
export async function openSourceWithSystemApp(
  target: SourceLoadTarget,
  options: { workspaceRoot?: string; idbStore?: UseStore; host?: MaterialsHost } = {},
): Promise<{ ok: boolean; error?: string; via?: 'desktop' | 'host' | 'download' }> {
  const desc = resolveSourceTargetDescriptor(target);
  const workspaceId = typeof target.workspaceId === 'string' && target.workspaceId.trim()
    ? target.workspaceId.trim()
    : null;

  if (workspaceId && desc.hasWorkspacePath) {
    try {
      const root = options.workspaceRoot ?? getBoundWorkspaceRootPath(workspaceId, options.host);
      const res = await openPhytoryWorkspaceFile(workspaceId, desc.resolvedPath, {
        ...(root ? { workspaceRoot: root } : {}),
        ...(options.host ? { host: options.host } : {}),
      });
      if (res.ok && res.opened) {
        return { ok: true, via: res.via === 'desktop' ? 'desktop' : 'host' };
      }
      return { ok: false, error: '系统未能打开该文件，请检查原文件是否存在。' };
    } catch (caught) {
      return { ok: false, error: caught instanceof Error ? caught.message : '打开系统默认应用失败。' };
    }
  }

  if (desc.handleId) {
    try {
      await retrieveOriginalFile(desc.handleId, desc.name, options.idbStore ?? handlesStore);
      return { ok: true, via: 'download' };
    } catch (caught) {
      return { ok: false, error: caught instanceof Error ? caught.message : '未能导出本地文件副本。' };
    }
  }

  return { ok: false, error: '当前引用资料没有可打开的本地路径或副本。' };
}

function resolveAdjacentDetachedPosition(
  folderNode: WorkbenchNode,
  occupied: readonly WorkbenchNode[],
): { x: number; y: number } {
  const cardW = 360;
  const cardH = 220;
  const gap = 36;
  const startX = Math.round(folderNode.position.x + (folderNode.width ?? 408) + gap);
  const startY = Math.round(folderNode.position.y);

  const overlaps = (x: number, y: number) => occupied.some(existing => {
    if (existing.data.archived) return false;
    const ew = existing.width ?? 360;
    const eh = existing.height ?? 220;
    return x < existing.position.x + ew + 16
      && x + cardW + 16 > existing.position.x
      && y < existing.position.y + eh + 16
      && y + cardH + 16 > existing.position.y;
  });

  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      const cx = startX + col * (cardW + 24);
      const cy = startY + row * (cardH + 24);
      if (!overlaps(cx, cy)) return { x: cx, y: cy };
    }
  }
  return { x: startX, y: startY };
}

/**
 * Promote a child file inside a folder Reference Source card into its own independent
 * Reference Source card on the canvas ("拆出为独立引用资料卡"), preserving source origin & zero body text.
 */
export function detachFolderEntryToCard(
  projectId: string,
  folderNodeId: string,
  entryId: string,
): { nodeId: string; title: string; resolvedPath: string } {
  const state = useWorkbench.getState();
  if (!state.ready || state.readOnly || state.presentation || state.switchingProject
    || state.source !== 'project' || state.projectId !== projectId) {
    throw new Error('请先打开可编辑的画布');
  }

  const folderNode = state.nodes.find(item => item.id === folderNodeId && !item.data.archived);
  if (!folderNode || folderNode.data.kind !== 'file') {
    throw new Error('来源文件夹引用资料已不存在');
  }

  const entries = Array.isArray(folderNode.data.entries) ? (folderNode.data.entries as MaterialEntry[]) : [];
  const entry = entries.find(item => item.id === entryId);
  if (!entry) {
    throw new Error('未找到对应的子文件条目');
  }

  const hasFolderWorkspacePath = typeof folderNode.data.workspacePath === 'string' && folderNode.data.workspacePath.trim().length > 0;
  const resolved = resolveNodeWorkspacePath(folderNode, entry.path, entry);
  const childWorkspacePath = hasFolderWorkspacePath ? resolved.resolvedPath : undefined;
  const sourceOrigin: MaterialSourceOrigin = folderNode.data.sourceOrigin
    ?? (childWorkspacePath && !entry.handleId ? 'workspace-ref' : childWorkspacePath ? 'imported-copy' : 'local-preview');
  const classified = entry.kind || (defaultMaterialRegistry.classify({
    name: entry.name,
    mimeType: entry.mimeType ?? '',
  }) as Exclude<MaterialKind, 'folder'>);
  const id = classified === 'pdf' ? `pdf-${crypto.randomUUID()}` : `file-${crypto.randomUUID()}`;
  const pos = resolveAdjacentDetachedPosition(folderNode, state.nodes);

  const researchFile: Record<string, unknown> = {
    version: 1,
    kind: classified === 'pdf' ? 'local-pdf' : 'local-file',
    name: entry.name,
    mode: sourceOrigin === 'workspace-ref' ? 'reference' : 'copy',
    ...(entry.handleId ? { handleId: entry.handleId } : {}),
    ...(entry.mimeType ? { mimeType: entry.mimeType } : {}),
    size: entry.size,
    ...(classified === 'pdf' ? {} : { selectedColumns: [] }),
  };

  const preview: CanvasMaterialPreview | undefined = classified === 'pdf'
    ? undefined
    : {
        kind: classified,
        title: entry.name,
        size: entry.size,
        ...(entry.mimeType ? { mimeType: entry.mimeType } : {}),
        ...(entry.fileVersion ? { fileVersion: entry.fileVersion } : {}),
        ...(entry.encoding ? { encoding: entry.encoding } : {}),
        ...(entry.companionCachePath ? { companionCachePath: entry.companionCachePath } : {}),
        ...(entry.outline ? { outline: entry.outline } : {}),
        ...(typeof entry.lineCount === 'number' ? { lineCount: entry.lineCount } : {}),
        ...(typeof entry.pageCount === 'number' ? { pageCount: entry.pageCount } : {}),
        ...(typeof entry.slideCount === 'number' ? { slideCount: entry.slideCount } : {}),
        ...(entry.profile ? { profile: { ...entry.profile, rows: entry.profile.rows.slice(0, 5) } } : {}),
        ...(Array.isArray(entry.sheets)
          ? { sheets: entry.sheets.map(s => ({ ...s, rows: s.rows.slice(0, 5) })) }
          : {}),
        ...(entry.legacyFormat ? { legacyFormat: entry.legacyFormat } : {}),
        ...(entry.parseError ? { parseError: entry.parseError } : {}),
        ...(entry.model3d ? { model3d: entry.model3d } : {}),
        ...(entry.database ? { database: entry.database } : {}),
      };

  const newNode = decodeGraph({
    nodes: [{
      id,
      position: pos,
      width: classified === 'pdf' || classified === 'table' || classified === 'excel' ? 408 : 360,
      data: {
        kind: 'file',
        question: entry.name,
        attachments: [{ name: entry.name }],
        sourceOrigin,
        ...(childWorkspacePath ? { workspacePath: childWorkspacePath } : {}),
        workspacePathStatus: childWorkspacePath ? (folderNode.data.workspacePathStatus ?? 'matched') : 'unmatched',
        ...(childWorkspacePath ? { workspacePathCandidates: [childWorkspacePath] } : {}),
        ...(entry.fileVersion ? { fileVersion: entry.fileVersion } : {}),
        ...(entry.encoding ? { encoding: entry.encoding } : {}),
        ...(entry.companionCachePath ? { companionCachePath: entry.companionCachePath } : {}),
        ...(entry.outline ? { outline: entry.outline } : {}),
        ...(typeof entry.lineCount === 'number' ? { lineCount: entry.lineCount } : {}),
        ...(typeof entry.pageCount === 'number' ? { pageCount: entry.pageCount } : {}),
        ...(typeof entry.slideCount === 'number' ? { slideCount: entry.slideCount } : {}),
        ...(entry.columnSelections ? { columnSelections: entry.columnSelections } : {}),
        ...(entry.dbSelections ? { dbSelections: entry.dbSelections } : {}),
        researchFile,
        ...(preview ? { materialPreview: preview } : {}),
      },
    }],
  })?.nodes[0];

  if (!newNode) {
    throw new Error('创建独立引用资料卡失败');
  }

  state.record();
  useWorkbench.setState({
    nodes: [...state.nodes, newNode],
    selectedId: newNode.id,
    selectedIds: [newNode.id],
    dirty: true,
    revision: state.revision + 1,
  });

  return {
    nodeId: newNode.id,
    title: entry.name,
    resolvedPath: childWorkspacePath ?? entry.name,
  };
}

export interface ReplaceImportedCopyResult {
  nodeId: string;
  fileVersion: string;
  workspacePath?: string;
  sourceOrigin: MaterialSourceOrigin;
  name: string;
}

/**
 * Replace an Imported Copy (or Local Preview) Reference Source card with a newer file version
 * ("替换为新版文件"). Writes a new content-hashed copy under `.phytory/runtime/imports/` when bound,
 * refreshes lightweight skeleton metadata and fingerprint, and leaves all existing Source Excerpt
 * snapshots untouched so jump-back drift detection triggers cleanly.
 */
export async function replaceImportedCopySource(
  projectId: string,
  nodeId: string,
  file: File,
  options: {
    workspaceId?: string | null;
    idbStore?: UseStore;
    host?: MaterialsHost;
  } = {},
): Promise<ReplaceImportedCopyResult> {
  const before = useWorkbench.getState();
  if (!before.ready || before.readOnly || before.presentation || before.switchingProject
    || before.source !== 'project' || before.projectId !== projectId) {
    throw new Error('原画布当前不可编辑');
  }
  const existing = before.nodes.find(item => item.id === nodeId && !item.data.archived);
  if (!existing || existing.data.kind !== 'file') {
    throw new Error('原引用资料节点已不存在');
  }
  if (existing.data.sourceOrigin === 'workspace-ref') {
    throw new Error('工作区引用直接读取磁盘原件，无需替换导入副本');
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const fileVersion = sha256Hex(bytes);
  const store = options.idbStore ?? handlesStore;
  const [newHandleId] = await storeMaterialBatch([file], store);

  try {
    const host = options.host ?? defaultMaterialsHost;
    const workspaceId = options.workspaceId !== undefined
      ? (options.workspaceId || undefined)
      : (before.phytoryWorkspaceId ?? inheritedCanvasWorkspace(projectId, [], before.nodes));
    const canHostImport = Boolean(
      workspaceId
      && (options.host || (typeof window !== 'undefined' && typeof document !== 'undefined')),
    );

    let sourceOrigin: MaterialSourceOrigin = 'local-preview';
    let workspacePath: string | undefined;
    let resolvedSha = fileVersion;

    if (canHostImport && workspaceId) {
      const impRes = await host.importExternalFile({
        workspaceId,
        filename: file.name,
        bytes,
      });
      if (!impRes.ok || !impRes.relativePath) {
        throw new Error(impRes.error || `写入新版导入副本失败：${file.name}`);
      }
      sourceOrigin = 'imported-copy';
      workspacePath = impRes.relativePath;
      resolvedSha = impRes.sha256 ?? fileVersion;
    }

    const kind = defaultMaterialRegistry.classify({ name: file.name, mimeType: file.type }) as Exclude<MaterialKind, 'folder'>;
    const plugin = defaultMaterialRegistry.resolve({
      name: file.name,
      mimeType: file.type,
      kindHint: kind,
    });
    const summary = await plugin.extractSummary({
      bytes,
      ...(plugin.kind === 'image' ? { file } : {}),
      fileName: file.name,
      ...(file.type ? { mimeType: file.type } : {}),
      size: file.size,
      truncated: false,
    }, {
      ...(workspaceId ? { workspaceId } : {}),
      ...(workspacePath ? { sourcePath: workspacePath } : {}),
      fileVersion: resolvedSha,
      host,
    });

    const current = useWorkbench.getState();
    if (current.projectId !== projectId || current.readOnly || current.presentation || current.switchingProject
      || !current.nodes.some(item => item.id === nodeId && !item.data.archived)) {
      throw new Error('画布状态已变化，请重试替换文件');
    }

    const prevPreview = existing.data.materialPreview as CanvasMaterialPreview | undefined;
    const prevSheets = Array.isArray(prevPreview?.sheets) && prevPreview.sheets.length > 0
      ? prevPreview.sheets
      : (prevPreview?.profile ? [prevPreview.profile] : []);
    const nextSheets = Array.isArray(summary.sheets) && summary.sheets.length > 0
      ? summary.sheets
      : (summary.profile ? [summary.profile] : []);
    const prevRf = readResearchFileReference(existing.data.researchFile);
    const isTableReplacement = (summary.kind === 'table' || summary.kind === 'excel') && nextSheets.length > 0;
    const drift = isTableReplacement
      ? detectTableHeaderDrift({
          previousSheets: prevSheets,
          nextSheets,
          columnSelections: existing.data.columnSelections,
          legacySelectedColumns: prevRf?.selectedColumns,
        })
      : null;
    const nextColumnSelections = drift
      ? (drift.drifted ? drift.cleanedSelections : existing.data.columnSelections)
      : undefined;
    const nextStaleColumns = drift?.drifted
      ? mergeStaleColumnNotices(existing.data.staleColumns, drift.staleColumns)
      : undefined;
    const nextSelectedCols = drift?.cleanedLegacyColumns ?? prevRf?.selectedColumns ?? [];

    const researchFile: Record<string, unknown> = kind === 'pdf'
      ? {
          version: 1,
          kind: 'local-pdf',
          handleId: newHandleId,
          name: file.name,
          size: file.size,
          mode: 'copy',
        }
      : {
          version: 1,
          kind: 'local-file',
          handleId: newHandleId,
          name: file.name,
          ...(file.type ? { mimeType: file.type } : {}),
          size: file.size,
          mode: 'copy',
          selectedColumns: isTableReplacement ? nextSelectedCols : [],
        };

    const preview: CanvasMaterialPreview | undefined = kind === 'pdf'
      ? undefined
      : {
          kind: summary.kind === 'folder' || summary.kind === 'pdf'
            ? 'file'
            : (summary.kind as Exclude<CanvasMaterialPreview['kind'], 'folder'>),
          title: summary.title || file.name,
          size: typeof summary.size === 'number' ? summary.size : file.size,
          ...(summary.mimeType ? { mimeType: summary.mimeType } : file.type ? { mimeType: file.type } : {}),
          fileVersion: resolvedSha,
          ...(summary.encoding ? { encoding: summary.encoding } : {}),
          ...(summary.companionCachePath ? { companionCachePath: summary.companionCachePath } : {}),
          ...(summary.outline ? { outline: summary.outline } : {}),
          ...(typeof summary.lineCount === 'number' ? { lineCount: summary.lineCount } : {}),
          ...(typeof summary.pageCount === 'number' ? { pageCount: summary.pageCount } : {}),
          ...(typeof summary.slideCount === 'number' ? { slideCount: summary.slideCount } : {}),
          ...(typeof summary.wordCount === 'number' ? { wordCount: summary.wordCount } : {}),
          ...(typeof summary.tableCount === 'number' ? { tableCount: summary.tableCount } : {}),
          ...(summary.table ? { table: { ...summary.table, rows: summary.table.rows.slice(0, 5) } } : {}),
          ...(summary.profile ? { profile: { ...summary.profile, rows: summary.profile.rows.slice(0, 5) } } : {}),
          ...(Array.isArray(summary.sheets)
            ? { sheets: summary.sheets.map(s => ({ ...s, rows: s.rows.slice(0, 5) })) }
            : {}),
          ...(summary.legacyFormat ? { legacyFormat: summary.legacyFormat } : {}),
          ...(summary.parseError ? { parseError: summary.parseError } : {}),
          ...(summary.model3d ? { model3d: summary.model3d } : {}),
          ...(summary.database ? { database: summary.database } : {}),
          ...(summary.imageDataUrl ? { imageDataUrl: summary.imageDataUrl } : {}),
        };

    current.updateNodeData(nodeId, {
      question: file.name,
      attachmentNames: [file.name],
      sourceOrigin,
      workspacePath,
      workspacePathStatus: workspacePath ? 'matched' : 'unmatched',
      workspacePathCandidates: workspacePath ? [workspacePath] : [],
      fileVersion: resolvedSha,
      encoding: summary.encoding,
      companionCachePath: summary.companionCachePath,
      outline: summary.outline,
      lineCount: summary.lineCount,
      pageCount: summary.pageCount,
      slideCount: summary.slideCount,
      columnSelections: nextColumnSelections,
      staleColumns: nextStaleColumns,
      researchFile,
      materialPreview: preview,
    });

    return {
      nodeId,
      fileVersion: resolvedSha,
      ...(workspacePath ? { workspacePath } : {}),
      sourceOrigin,
      name: file.name,
    };
  } catch (error) {
    await deleteStoredMaterialHandles([newHandleId], store).catch(() => {});
    throw error;
  }
}
