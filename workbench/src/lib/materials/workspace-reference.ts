import { sha256 } from '@noble/hashes/sha2.js';
import type { UseStore } from 'idb-keyval';
import { useWorkbench } from '../../store.ts';
import {
  classifyImportedFile,
  IMPORT_MAX_BYTES_THRESHOLD,
  IMPORT_MAX_FILE_COUNT_THRESHOLD,
  isIgnoredImportPath,
  type CanvasMaterialPreview,
  type DropMaterialBatch,
} from '../canvas-material-import.ts';
import {
  importExternalFile,
  listWorkspaceTree,
  statWorkspacePaths,
  type readSourceCache,
  type readWorkspaceBytes,
  type writeSourceCache,
} from '../host-bridge.ts';
import { handlesStore, readStoredMaterialFile } from '../local-material-storage.ts';
import { decodeGraph, type WorkbenchNode } from '../model.ts';
import { readResearchFileReference } from '../research-file.ts';
import { readLocalPdfReference } from '../research-pdf.ts';
import { isValidSha256Hex } from './ooxml-cache.ts';
import {
  hydrateOoxmlCompanionFromBytes,
  hydrateWorkspaceFileSkeleton,
} from './skeleton-hydration.ts';
import type { MaterialEntry } from './types.ts';
import { validateWorkspacePathDraft } from './workspace-match.ts';

export interface ExternalImportConfirmationNeed {
  required: boolean;
  reason: 'size' | 'count' | 'both' | null;
  totalBytes: number;
  fileCount: number;
  largestFileBytes: number;
  largestFileName: string;
  byteThreshold: number;
  countThreshold: number;
}

export interface DesktopDroppedPathResolution {
  ok: boolean;
  insideWorkspace: boolean;
  relativePath?: string;
  kind?: 'file' | 'directory';
  size?: number;
  mtimeMs?: number;
}

export interface WorkspaceReferenceTarget {
  path: string;
  kind: 'file' | 'directory';
  size?: number;
  name?: string;
}

interface DesktopWorkspaceBridge {
  resolveDroppedPath?: (
    file: File,
    scope?: { workspaceId?: string; workspaceRoot?: string },
  ) => Promise<DesktopDroppedPathResolution>;
}

function resolveNonOverlappingPosition(
  desired: { x: number; y: number },
  width: number,
  occupied: readonly WorkbenchNode[],
): { x: number; y: number } {
  const height = 280;
  const gap = 44;
  const pos = { x: Math.round(desired.x), y: Math.round(desired.y) };
  for (let attempt = 0; attempt < 16; attempt++) {
    const collider = occupied.find(existing => {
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

function basenameOf(normalizedPath: string): string {
  const idx = normalizedPath.lastIndexOf('/');
  return idx >= 0 ? normalizedPath.slice(idx + 1) : normalizedPath;
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function sha256Hex(bytes: Uint8Array): string {
  return toHex(sha256(bytes));
}

export function sanitizeBundleDirSegment(title: string, digestHex: string): string {
  const cleaned = title
    .replace(/[^\p{L}\p{N}._-]+/gu, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^[_.-]+|[_.-]+$/g, '')
    .slice(0, 64);
  return `${cleaned || 'folder'}-${digestHex.slice(0, 12)}`;
}

/** Evaluate whether external import batches exceed size (50 MB) or file-count boundary confirmation thresholds. */
export function evaluateExternalImportThreshold(
  batches: readonly DropMaterialBatch[],
  options?: { byteThreshold?: number; countThreshold?: number },
): ExternalImportConfirmationNeed {
  const byteThreshold = options?.byteThreshold ?? IMPORT_MAX_BYTES_THRESHOLD;
  const countThreshold = options?.countThreshold ?? IMPORT_MAX_FILE_COUNT_THRESHOLD;
  let totalBytes = 0;
  let fileCount = 0;
  let largestFileBytes = 0;
  let largestFileName = '';

  for (const batch of batches) {
    for (const item of batch.items) {
      if (isIgnoredImportPath(item.relativePath || item.name)) continue;
      fileCount += 1;
      const size = typeof item.file?.size === 'number' && Number.isFinite(item.file.size) ? Math.max(0, item.file.size) : 0;
      totalBytes += size;
      if (size >= largestFileBytes) {
        largestFileBytes = size;
        largestFileName = item.name || item.file?.name || '';
      }
    }
  }

  const overSize = largestFileBytes > byteThreshold || totalBytes > byteThreshold;
  const overCount = fileCount > countThreshold;
  const required = overSize || overCount;
  const reason: ExternalImportConfirmationNeed['reason'] = overSize && overCount
    ? 'both'
    : overSize
      ? 'size'
      : overCount
        ? 'count'
        : null;

  return {
    required,
    reason,
    totalBytes,
    fileCount,
    largestFileBytes,
    largestFileName,
    byteThreshold,
    countThreshold,
  };
}

export function getBoundWorkspaceRootPath(workspaceId: string): string | undefined {
  if (!workspaceId || typeof window === 'undefined') return undefined;
  try {
    const items = window.__dshThoughtDagHost?.researchMaterials?.listWorkspaces?.();
    const matched = items?.find(item => item.workspaceId === workspaceId);
    return typeof matched?.path === 'string' && matched.path.trim() ? matched.path.trim() : undefined;
  } catch {
    return undefined;
  }
}

export function hasDesktopDropPathBridge(): boolean {
  if (typeof window === 'undefined') return false;
  const bridge = (window as unknown as { phytoryDesktop?: { workspace?: DesktopWorkspaceBridge } }).phytoryDesktop;
  return typeof bridge?.workspace?.resolveDroppedPath === 'function';
}

export async function resolveDesktopDroppedWorkspacePath(
  file: File | undefined,
  workspaceId: string,
  workspaceRoot?: string,
): Promise<DesktopDroppedPathResolution> {
  if (!file || !workspaceId || typeof window === 'undefined') {
    return { ok: false, insideWorkspace: false };
  }
  const bridge = (window as unknown as { phytoryDesktop?: { workspace?: DesktopWorkspaceBridge } }).phytoryDesktop;
  const resolver = bridge?.workspace?.resolveDroppedPath;
  if (typeof resolver !== 'function') {
    return { ok: false, insideWorkspace: false };
  }
  try {
    const res = await resolver(file, {
      workspaceId,
      ...(workspaceRoot ? { workspaceRoot } : {}),
    });
    if (!res || typeof res !== 'object') return { ok: false, insideWorkspace: false };
    return res;
  } catch {
    return { ok: false, insideWorkspace: false };
  }
}

function isWritableProjectCanvas(
  state: ReturnType<typeof useWorkbench.getState>,
  projectId: string,
): boolean {
  return state.ready
    && state.source === 'project'
    && Boolean(state.projectId)
    && state.projectId === projectId
    && !state.readOnly
    && !state.presentation
    && !state.switchingProject
    && state.projectRecovery === null;
}

/**
 * Mount one or more bound-workspace files or directories onto the canvas as zero-copy
 * Workspace References (`sourceOrigin: 'workspace-ref'`).
 * Never writes to browser IndexedDB or `.phytory/runtime/imports/`.
 */
export async function mountWorkspaceReferences(
  projectId: string,
  workspaceId: string,
  targets: readonly WorkspaceReferenceTarget[],
  origin: { x: number; y: number },
  options?: {
    layout?: 'cascade' | 'spread';
    statFn?: typeof statWorkspacePaths;
    listTreeFn?: typeof listWorkspaceTree;
    readWorkspaceBytesFn?: typeof readWorkspaceBytes;
    readCacheFn?: typeof readSourceCache;
    writeCacheFn?: typeof writeSourceCache;
  },
): Promise<{ count: number; firstId: string | null; label: string; nodeIds: string[] }> {
  if (!projectId || !workspaceId || targets.length === 0) {
    return { count: 0, firstId: null, label: '', nodeIds: [] };
  }
  if (!isWritableProjectCanvas(useWorkbench.getState(), projectId)) {
    throw new Error('请先打开可编辑的画布');
  }

  const normalizedTargets: Array<{ path: string; kind: 'file' | 'directory'; size?: number; name: string }> = [];
  const seen = new Set<string>();
  for (const target of targets) {
    const checked = validateWorkspacePathDraft(target.path);
    if (!checked.valid || !checked.normalized) continue;
    const key = `${target.kind}:${checked.normalized}`;
    if (seen.has(key)) continue;
    seen.add(key);
    normalizedTargets.push({
      path: checked.normalized,
      kind: target.kind,
      ...(typeof target.size === 'number' && Number.isFinite(target.size) ? { size: target.size } : {}),
      name: target.name?.trim() || basenameOf(checked.normalized),
    });
  }
  if (normalizedTargets.length === 0) {
    return { count: 0, firstId: null, label: '', nodeIds: [] };
  }

  const statFn = options?.statFn ?? statWorkspacePaths;
  const listTreeFn = options?.listTreeFn ?? listWorkspaceTree;
  const statMap = new Map<string, { size?: number; sha256?: string; fingerprint?: string; kind?: 'file' | 'directory' }>();
  const statRes = await statFn(workspaceId, normalizedTargets.map(item => item.path), { includeHash: true }).catch(() => null);
  if (statRes?.ok) {
    for (const item of statRes.items) {
      if (item.exists) {
        statMap.set(item.path, {
          size: item.size,
          sha256: item.sha256,
          fingerprint: item.fingerprint,
          kind: item.kind,
        });
      }
    }
  }

  const initialState = useWorkbench.getState();
  const spreadLayout = options?.layout === 'spread';
  const baseOrigin = resolveNonOverlappingPosition(origin, 360, initialState.nodes);
  const createdNodes: WorkbenchNode[] = [];
  let offset = 0;
  let firstId: string | null = null;
  let lastLabel = '';

  for (const target of normalizedTargets) {
    const statInfo = statMap.get(target.path);
    const effectiveKind = statInfo?.kind ?? target.kind;
    const pos = spreadLayout
      ? resolveNonOverlappingPosition(
        {
          x: Math.round(baseOrigin.x + Math.floor(offset / 2) * 408),
          y: Math.round(baseOrigin.y + (offset % 2) * 420),
        },
        360,
        [...initialState.nodes, ...createdNodes],
      )
      : { x: Math.round(baseOrigin.x + offset * 36), y: Math.round(baseOrigin.y + offset * 28) };
    offset += 1;

    if (effectiveKind === 'directory') {
      const id = `folder-${crypto.randomUUID()}`;
      const tree = await listTreeFn(workspaceId, { path: target.path, depth: 3, limit: 500 }).catch(() => null);
      const prefix = `${target.path}/`;
      const folderEntries: MaterialEntry[] = (tree?.ok ? tree.entries : [])
        .filter(entry => entry.kind === 'file')
        .map(entry => {
          const relInFolder = entry.path.startsWith(prefix) ? entry.path.slice(prefix.length) : entry.name;
          return {
            id: crypto.randomUUID(),
            name: entry.name,
            path: `${target.name}/${relInFolder}`,
            kind: classifyImportedFile(entry.name, ''),
            size: entry.size,
          };
        });
      const preview: CanvasMaterialPreview = {
        kind: 'folder',
        title: target.name,
        entries: folderEntries,
      };
      const node = decodeGraph({
        nodes: [{
          id,
          position: pos,
          width: 408,
          data: {
            kind: 'file',
            question: target.name,
            attachments: folderEntries.map(entry => ({ name: entry.path })),
            entries: folderEntries,
            reader: { entryId: null, pages: {} },
            materialPreview: preview,
            sourceOrigin: 'workspace-ref',
            workspacePath: target.path,
            workspacePathStatus: 'matched',
            workspacePathCandidates: [target.path],
            researchFile: {
              version: 1,
              kind: 'local-folder',
              name: target.name,
              mode: 'reference',
              entries: folderEntries,
              reader: { entryId: null, pages: {} },
            },
          },
        }],
      })?.nodes[0];
      if (node) {
        createdNodes.push(node);
        if (!firstId) firstId = id;
        lastLabel = target.name;
      }
      continue;
    }

    const classified = classifyImportedFile(target.name, '');
    const lowerTargetName = target.name.toLowerCase();
    const legacyFormat: 'xls' | 'doc' | 'ppt' | undefined = lowerTargetName.endsWith('.xls')
      ? 'xls'
      : lowerTargetName.endsWith('.doc')
        ? 'doc'
        : lowerTargetName.endsWith('.ppt')
          ? 'ppt'
          : undefined;
    const baseSize = statInfo?.size ?? target.size;
    const baseFileVersion = statInfo?.sha256 ?? statInfo?.fingerprint;

    // Best-effort bounded skeleton + OOXML companion .md cache hydration (zero body text; never fails mount).
    const skeleton = !legacyFormat
      ? await hydrateWorkspaceFileSkeleton({
          workspaceId,
          workspacePath: target.path,
          name: target.name,
          kind: classified,
          size: baseSize,
          fileVersion: baseFileVersion,
          readWorkspaceBytesFn: options?.readWorkspaceBytesFn,
          readCacheFn: options?.readCacheFn,
          writeCacheFn: options?.writeCacheFn,
        }).catch(() => null)
      : null;

    const size = skeleton?.size ?? baseSize;
    const fileVersion = (skeleton?.fileVersion && isValidSha256Hex(skeleton.fileVersion))
      ? skeleton.fileVersion
      : (baseFileVersion ?? skeleton?.fileVersion);
    const id = classified === 'pdf' ? `pdf-${crypto.randomUUID()}` : `file-${crypto.randomUUID()}`;
    const researchFile: Record<string, unknown> = {
      version: 1,
      kind: classified === 'pdf' ? 'local-pdf' : 'local-file',
      name: target.name,
      mode: 'reference',
      ...(typeof size === 'number' ? { size } : {}),
      ...(classified === 'pdf' ? {} : { selectedColumns: [] }),
    };
    const preview: CanvasMaterialPreview | undefined = classified === 'pdf'
      ? undefined
      : {
          kind: classified,
          title: target.name,
          ...(typeof size === 'number' ? { size } : {}),
          ...(fileVersion ? { fileVersion } : {}),
          ...(legacyFormat ? { legacyFormat } : {}),
          ...(skeleton?.encoding ? { encoding: skeleton.encoding } : {}),
          ...(skeleton?.companionCachePath ? { companionCachePath: skeleton.companionCachePath } : {}),
          ...(skeleton?.outline ? { outline: skeleton.outline } : {}),
          ...(typeof skeleton?.lineCount === 'number' ? { lineCount: skeleton.lineCount } : {}),
          ...(typeof skeleton?.slideCount === 'number' ? { slideCount: skeleton.slideCount } : {}),
          ...(typeof skeleton?.wordCount === 'number' ? { wordCount: skeleton.wordCount } : {}),
          ...(typeof skeleton?.tableCount === 'number' ? { tableCount: skeleton.tableCount } : {}),
          ...(skeleton?.profile ? { profile: skeleton.profile } : {}),
          ...(skeleton?.sheets ? { sheets: skeleton.sheets } : {}),
          ...(skeleton?.table ? { table: skeleton.table } : {}),
          ...(skeleton?.parseError ? { parseError: skeleton.parseError } : {}),
        };

    const node = decodeGraph({
      nodes: [{
        id,
        position: pos,
        width: classified === 'pdf' || classified === 'table' || classified === 'excel' ? 408 : 360,
        data: {
          kind: 'file',
          question: target.name,
          attachments: [{ name: target.name }],
          sourceOrigin: 'workspace-ref',
          workspacePath: target.path,
          workspacePathStatus: 'matched',
          workspacePathCandidates: [target.path],
          ...(fileVersion ? { fileVersion } : {}),
          ...(skeleton?.encoding ? { encoding: skeleton.encoding } : {}),
          ...(skeleton?.companionCachePath ? { companionCachePath: skeleton.companionCachePath } : {}),
          ...(skeleton?.outline ? { outline: skeleton.outline } : {}),
          ...(typeof skeleton?.lineCount === 'number' ? { lineCount: skeleton.lineCount } : {}),
          ...(typeof skeleton?.pageCount === 'number' ? { pageCount: skeleton.pageCount } : {}),
          ...(typeof skeleton?.slideCount === 'number' ? { slideCount: skeleton.slideCount } : {}),
          researchFile,
          ...(preview ? { materialPreview: preview } : {}),
        },
      }],
    })?.nodes[0];

    if (node) {
      createdNodes.push(node);
      if (!firstId) firstId = id;
      lastLabel = target.name;
    }
  }

  if (createdNodes.length > 0) {
    const state = useWorkbench.getState();
    if (!isWritableProjectCanvas(state, projectId)) {
      throw new Error('请先打开可编辑的画布');
    }
    const lastId = createdNodes[createdNodes.length - 1].id;
    state.record();
    useWorkbench.setState({
      nodes: [...state.nodes, ...createdNodes],
      selectedId: lastId,
      selectedIds: [lastId],
      dirty: true,
      revision: state.revision + 1,
    });
  }

  return {
    count: createdNodes.length,
    firstId,
    label: lastLabel,
    nodeIds: createdNodes.map(n => n.id),
  };
}

const inFlightImportedFlushes = new Set<string>();

function isUnboundLocalPreviewNode(node: WorkbenchNode): boolean {
  if (node.data.kind !== 'file' || node.data.archived) return false;
  if (node.data.sourceOrigin === 'workspace-ref') return false;
  if (typeof node.data.workspacePath === 'string' && node.data.workspacePath.trim()) return false;
  if (node.data.sourceOrigin === 'local-preview') return true;
  // Backward-compatible upgrade for pre-ADR-0011 unbound imported file/folder cards with local IDB handles
  const pdf = readLocalPdfReference(node.data.researchFile);
  const file = readResearchFileReference(node.data.researchFile);
  if (pdf?.handleId || file?.handleId) return true;
  if (Array.isArray(node.data.entries) && node.data.entries.some(e => typeof e.handleId === 'string' && e.handleId)) {
    return true;
  }
  return false;
}

/**
 * Flush unbound `local-preview` imported copies on a canvas to `.phytory/runtime/imports/`
 * when the canvas binds to a local workspace, activating their `@path`.
 */
export async function flushPendingImportedCopiesForProject(
  projectId: string,
  workspaceId: string,
  options: {
    store?: UseStore;
    nodes?: WorkbenchNode[];
    importFile?: typeof importExternalFile;
    readCacheFn?: typeof readSourceCache;
    writeCacheFn?: typeof writeSourceCache;
    onNodeUpdated?: (nodeId: string, patch: Partial<WorkbenchNode['data']>) => void;
  } = {},
): Promise<Map<string, string>> {
  const flushed = new Map<string, string>();
  if (!projectId || !workspaceId) return flushed;
  const initialState = typeof useWorkbench?.getState === 'function' ? useWorkbench.getState() : null;
  if (initialState && (initialState.readOnly || initialState.presentation || initialState.switchingProject)) {
    return flushed;
  }

  const store = options.store ?? handlesStore;
  const doImport = options.importFile ?? importExternalFile;
  const sourceNodes = options.nodes ?? initialState?.nodes ?? [];
  const targets = sourceNodes.filter(isUnboundLocalPreviewNode);

  for (const node of targets) {
    const currentState = typeof useWorkbench?.getState === 'function' ? useWorkbench.getState() : null;
    if (currentState && (currentState.readOnly || currentState.presentation || currentState.switchingProject)) {
      break;
    }
    const lockKey = `${projectId}:${workspaceId}:${node.id}`;
    if (inFlightImportedFlushes.has(lockKey)) continue;
    inFlightImportedFlushes.add(lockKey);
    try {
      const pdf = readLocalPdfReference(node.data.researchFile);
      const localFile = readResearchFileReference(node.data.researchFile);
      const handleId = pdf?.handleId ?? localFile?.handleId;

      if (handleId) {
        const stored = await readStoredMaterialFile(handleId, store).catch(() => null);
        if (!stored) continue;
        const filename = stored.name || pdf?.name || localFile?.name || node.data.question || 'file';
        const bytes = new Uint8Array(await stored.arrayBuffer());
        const res = await doImport({
          workspaceId,
          filename,
          bytes,
        });
        if (!res.ok || !res.relativePath) continue;
        const effectiveSha = res.sha256 && isValidSha256Hex(res.sha256)
          ? res.sha256.trim().toLowerCase()
          : sha256Hex(bytes);

        // After flushing .docx/.pptx copies, sync read-only companion Markdown cache to .phytory/runtime/source-cache/.
        const ooxmlSync = await hydrateOoxmlCompanionFromBytes({
          workspaceId,
          sourcePath: res.relativePath,
          name: filename,
          mimeType: stored.type || localFile?.mimeType,
          bytes,
          fileVersion: effectiveSha,
          readCacheFn: options.readCacheFn,
          writeCacheFn: options.writeCacheFn,
        }).catch(() => null);

        const prevPreview = node.data.materialPreview as CanvasMaterialPreview | undefined;
        const nextPreview: CanvasMaterialPreview | undefined = prevPreview
          ? {
              ...prevPreview,
              fileVersion: ooxmlSync?.fileVersion ?? effectiveSha,
              ...(ooxmlSync?.companionCachePath ? { companionCachePath: ooxmlSync.companionCachePath } : {}),
              ...(ooxmlSync?.outline ? { outline: ooxmlSync.outline } : {}),
              ...(typeof ooxmlSync?.wordCount === 'number' ? { wordCount: ooxmlSync.wordCount } : {}),
              ...(typeof ooxmlSync?.tableCount === 'number' ? { tableCount: ooxmlSync.tableCount } : {}),
              ...(typeof ooxmlSync?.slideCount === 'number' ? { slideCount: ooxmlSync.slideCount } : {}),
              ...(ooxmlSync?.parseError ? { parseError: ooxmlSync.parseError } : ooxmlSync?.clearedParseError ? { parseError: undefined } : {}),
            }
          : undefined;

        const patch: Partial<WorkbenchNode['data']> = {
          sourceOrigin: 'imported-copy',
          workspacePath: res.relativePath,
          workspacePathStatus: 'matched',
          workspacePathCandidates: [res.relativePath],
          fileVersion: ooxmlSync?.fileVersion ?? effectiveSha,
          ...(ooxmlSync?.companionCachePath ? { companionCachePath: ooxmlSync.companionCachePath } : {}),
          ...(ooxmlSync?.outline ? { outline: ooxmlSync.outline } : {}),
          ...(typeof ooxmlSync?.slideCount === 'number' ? { slideCount: ooxmlSync.slideCount } : {}),
          ...(nextPreview ? { materialPreview: nextPreview } : {}),
        };

        flushed.set(node.id, res.relativePath);
        options.onNodeUpdated?.(node.id, patch);
        if (typeof useWorkbench?.getState === 'function') {
          const state = useWorkbench.getState();
          if (state.projectId === projectId || options.nodes !== undefined) {
            state.updateNodeData(node.id, patch);
          }
        }
        continue;
      }

      if (Array.isArray(node.data.entries) && node.data.entries.length > 0) {
        const entries = node.data.entries as MaterialEntry[];
        const loaded: Array<{ entry: MaterialEntry; relWithinFolder: string; bytes: Uint8Array; digest: string; mimeType?: string }> = [];
        const folderTitle = (node.data.materialPreview as { title?: string } | undefined)?.title
          ?? node.data.question
          ?? 'folder';
        const prefix = `${folderTitle.replaceAll('\\', '/').replace(/\/+$/, '')}/`;

        for (const entry of entries) {
          if (!entry.handleId) continue;
          const stored = await readStoredMaterialFile(entry.handleId, store).catch(() => null);
          if (!stored) continue;
          const rawPath = entry.path.replaceAll('\\', '/').replace(/^\/+/, '');
          const relWithinFolder = rawPath.startsWith(prefix) ? rawPath.slice(prefix.length) : rawPath;
          if (!relWithinFolder || isIgnoredImportPath(relWithinFolder)) continue;
          const bytes = new Uint8Array(await stored.arrayBuffer());
          loaded.push({ entry, relWithinFolder, bytes, digest: sha256Hex(bytes), mimeType: stored.type || entry.mimeType });
        }
        if (loaded.length === 0) continue;

        const manifestText = loaded
          .map(item => `${item.relWithinFolder}:${item.digest}`)
          .sort()
          .join('\n');
        const bundleDir = sanitizeBundleDirSegment(folderTitle, sha256Hex(new TextEncoder().encode(manifestText)));

        let allOk = true;
        const entryUpdates = new Map<string, Partial<MaterialEntry>>();
        for (const item of loaded) {
          const res = await doImport({
            workspaceId,
            filename: item.entry.name,
            bundleDir,
            relativePath: item.relWithinFolder,
            bytes: item.bytes,
          });
          if (!res.ok) {
            allOk = false;
            break;
          }
          const childCache = await hydrateOoxmlCompanionFromBytes({
            workspaceId,
            sourcePath: res.relativePath ?? `.phytory/runtime/imports/${bundleDir}/${item.relWithinFolder}`,
            name: item.entry.name,
            mimeType: item.mimeType,
            bytes: item.bytes,
            fileVersion: item.digest,
            readCacheFn: options.readCacheFn,
            writeCacheFn: options.writeCacheFn,
          }).catch(() => null);
          entryUpdates.set(item.entry.id, {
            fileVersion: childCache?.fileVersion ?? item.digest,
            ...(childCache?.companionCachePath ? { companionCachePath: childCache.companionCachePath } : {}),
            ...(childCache?.outline ? { outline: childCache.outline } : {}),
            ...(typeof childCache?.wordCount === 'number' ? { wordCount: childCache.wordCount } : {}),
            ...(typeof childCache?.tableCount === 'number' ? { tableCount: childCache.tableCount } : {}),
            ...(typeof childCache?.slideCount === 'number' ? { slideCount: childCache.slideCount } : {}),
          });
        }
        if (!allOk) continue;

        const bundleRelPath = `.phytory/runtime/imports/${bundleDir}`;
        const nextEntries = entries.map((entry) => {
          const upd = entryUpdates.get(entry.id);
          return upd ? { ...entry, ...upd } : entry;
        });
        const prevPreview = node.data.materialPreview as CanvasMaterialPreview | undefined;
        const patch: Partial<WorkbenchNode['data']> = {
          sourceOrigin: 'imported-copy',
          workspacePath: bundleRelPath,
          workspacePathStatus: 'matched',
          workspacePathCandidates: [bundleRelPath],
          entries: nextEntries,
          ...(prevPreview ? { materialPreview: { ...prevPreview, entries: nextEntries } } : {}),
        };
        flushed.set(node.id, bundleRelPath);
        options.onNodeUpdated?.(node.id, patch);
        if (typeof useWorkbench?.getState === 'function') {
          const state = useWorkbench.getState();
          if (state.projectId === projectId || options.nodes !== undefined) {
            state.updateNodeData(node.id, patch);
          }
        }
      }
    } finally {
      inFlightImportedFlushes.delete(lockKey);
    }
  }

  return flushed;
}

export interface ProbeWorkspacePathsResult {
  ok: boolean;
  checkedCount: number;
  missingNodeIds: string[];
  restoredNodeIds: string[];
  updatedNodeIds: string[];
}

const STAT_BATCH_SIZE = 50;

/**
 * Batch-probe all bound-workspace Reference Source paths on the canvas via `statWorkspacePaths`.
 * Marks absent paths `workspacePathStatus: 'missing'` and restores re-appearing paths to `'matched'`
 * while refreshing lightweight fingerprint/size metadata.
 */
export async function probeWorkspaceReferencePaths(
  projectId: string,
  workspaceId: string,
  options: {
    nodes?: WorkbenchNode[];
    targetNodeIds?: readonly string[];
    includeHash?: boolean;
    statFn?: typeof statWorkspacePaths;
  } = {},
): Promise<ProbeWorkspacePathsResult> {
  if (!projectId || !workspaceId) {
    return { ok: false, checkedCount: 0, missingNodeIds: [], restoredNodeIds: [], updatedNodeIds: [] };
  }
  const initialState = typeof useWorkbench?.getState === 'function' ? useWorkbench.getState() : null;
  if (initialState && (initialState.readOnly || initialState.presentation || initialState.switchingProject)) {
    return { ok: false, checkedCount: 0, missingNodeIds: [], restoredNodeIds: [], updatedNodeIds: [] };
  }

  const statFn = options.statFn ?? statWorkspacePaths;
  const targetSet = options.targetNodeIds ? new Set(options.targetNodeIds) : null;
  const sourceNodes = options.nodes ?? initialState?.nodes ?? [];
  const candidateNodes = sourceNodes.filter(node => {
    if (node.data.archived || node.data.kind !== 'file') return false;
    if (targetSet && !targetSet.has(node.id)) return false;
    return typeof node.data.workspacePath === 'string' && node.data.workspacePath.trim().length > 0;
  });

  if (candidateNodes.length === 0) {
    return { ok: true, checkedCount: 0, missingNodeIds: [], restoredNodeIds: [], updatedNodeIds: [] };
  }

  const uniquePaths = [...new Set(candidateNodes.map(node => node.data.workspacePath!.trim()))];
  const statByPath = new Map<string, { exists: boolean; kind?: 'file' | 'directory'; size?: number; sha256?: string; fingerprint?: string }>();
  let anyOk = false;

  for (let i = 0; i < uniquePaths.length; i += STAT_BATCH_SIZE) {
    const chunk = uniquePaths.slice(i, i + STAT_BATCH_SIZE);
    const res = await statFn(workspaceId, chunk, { includeHash: options.includeHash ?? true }).catch(() => null);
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
    return { ok: false, checkedCount: 0, missingNodeIds: [], restoredNodeIds: [], updatedNodeIds: [] };
  }

  const missingNodeIds: string[] = [];
  const restoredNodeIds: string[] = [];
  const updatedNodeIds: string[] = [];

  const latestState = typeof useWorkbench?.getState === 'function' ? useWorkbench.getState() : null;
  const canPatchStore = Boolean(
    latestState
    && !latestState.readOnly
    && !latestState.presentation
    && !latestState.switchingProject
    && (options.nodes !== undefined || latestState.projectId === projectId),
  );

  for (const node of candidateNodes) {
    const wsPath = node.data.workspacePath!.trim();
    const stat = statByPath.get(wsPath);
    if (!stat) continue;

    if (!stat.exists) {
      missingNodeIds.push(node.id);
      if (canPatchStore && node.data.workspacePathStatus !== 'missing') {
        useWorkbench.getState().updateNodeData(node.id, { workspacePathStatus: 'missing' }, false);
        updatedNodeIds.push(node.id);
      }
      continue;
    }

    const patch: Partial<WorkbenchNode['data']> = {};
    if (node.data.workspacePathStatus !== 'matched') {
      patch.workspacePathStatus = 'matched';
      restoredNodeIds.push(node.id);
    }

    const prevVersion = typeof node.data.fileVersion === 'string' ? node.data.fileVersion.trim() : undefined;
    const prevIsSha256 = isValidSha256Hex(prevVersion);
    const statSha = typeof stat.sha256 === 'string' && stat.sha256.trim() ? stat.sha256.trim() : undefined;
    const statFingerprint = typeof stat.fingerprint === 'string' && stat.fingerprint.trim() ? stat.fingerprint.trim() : undefined;
    // Never downgrade an existing 64-hex sha256 fileVersion to an mtime:... fallback string.
    const nextVersion = statSha ?? (!prevIsSha256 ? statFingerprint : undefined);

    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    const rf = readResearchFileReference(node.data.researchFile);
    const pdf = readLocalPdfReference(node.data.researchFile);
    const prevSize = preview?.size ?? rf?.size ?? pdf?.size;
    const sizeChanged = typeof stat.size === 'number' && typeof prevSize === 'number' && stat.size !== prevSize;
    const versionChanged = Boolean(nextVersion && prevVersion && nextVersion !== prevVersion);
    const existingCache = node.data.companionCachePath ?? preview?.companionCachePath;
    const cacheShaMismatch = Boolean(
      statSha
      && isValidSha256Hex(statSha)
      && existingCache
      && !existingCache.toLowerCase().includes(statSha.toLowerCase()),
    );
    const contentChanged = versionChanged || sizeChanged || cacheShaMismatch;

    if (nextVersion && nextVersion !== prevVersion) {
      patch.fileVersion = nextVersion;
    }
    if (contentChanged && node.data.companionCachePath !== undefined) {
      patch.companionCachePath = undefined;
    }

    const previewVersionToWrite = nextVersion ?? (prevIsSha256 ? prevVersion : undefined);
    const needsPreviewUpdate = Boolean(
      preview
      && (
        (typeof stat.size === 'number' && stat.size !== preview.size)
        || (previewVersionToWrite && previewVersionToWrite !== preview.fileVersion)
        || (contentChanged && preview.companionCachePath !== undefined)
      ),
    );
    if (preview && needsPreviewUpdate) {
      patch.materialPreview = {
        ...preview,
        ...(typeof stat.size === 'number' ? { size: stat.size } : {}),
        ...(previewVersionToWrite ? { fileVersion: previewVersionToWrite } : {}),
        ...(contentChanged ? { companionCachePath: undefined } : {}),
      };
    }

    if (canPatchStore && Object.keys(patch).length > 0) {
      useWorkbench.getState().updateNodeData(node.id, patch, false);
      updatedNodeIds.push(node.id);
    }
  }

  return {
    ok: true,
    checkedCount: candidateNodes.length,
    missingNodeIds,
    restoredNodeIds,
    updatedNodeIds,
  };
}

export type RelocateWorkspacePathResult =
  | {
      ok: true;
      nodeId: string;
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
 * Validate and relocate a missing/unmatched Reference Source card to a live bound workspace path,
 * restoring `workspacePathStatus: 'matched'` and refreshing lightweight metadata/fingerprint.
 */
export async function relocateWorkspaceReferencePath(
  nodeId: string,
  rawNextPath: string,
  workspaceId: string | null | undefined,
  options: {
    statFn?: typeof statWorkspacePaths;
    listTreeFn?: typeof listWorkspaceTree;
  } = {},
): Promise<RelocateWorkspacePathResult> {
  const state = useWorkbench.getState();
  if (state.readOnly || state.presentation || state.switchingProject) {
    return { ok: false, error: '当前画布不可编辑，无法重新定位引用资料。' };
  }
  const checked = validateWorkspacePathDraft(rawNextPath);
  if (!checked.valid || !checked.normalized) {
    return {
      ok: false,
      error: checked.valid ? '请输入有效的工作区相对路径。' : checked.error,
    };
  }
  const normalized = checked.normalized;
  const node = state.nodes.find(item => item.id === nodeId);
  if (!node || node.data.kind !== 'file' || node.data.archived) {
    return {
      ok: false,
      error: node?.data.archived ? '已归档引用资料不可重新定位。' : '目标引用资料卡已不存在。',
    };
  }

  let size: number | undefined;
  let fileVersion: string | undefined;
  let isDirectory = (node.data.materialPreview as { kind?: string } | undefined)?.kind === 'folder'
    || (node.data.researchFile as { kind?: string } | undefined)?.kind === 'local-folder'
    || Array.isArray(node.data.entries);
  let refreshedEntries: MaterialEntry[] | undefined;

  if (workspaceId) {
    const statFn = options.statFn ?? statWorkspacePaths;
    const statRes = await statFn(workspaceId, [normalized], { includeHash: true }).catch(() => null);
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
      const listTreeFn = options.listTreeFn ?? listWorkspaceTree;
      const tree = await listTreeFn(workspaceId, { path: normalized, depth: 3, limit: 500 }).catch(() => null);
      if (tree?.ok) {
        const folderName = basenameOf(normalized);
        const prefix = `${normalized}/`;
        refreshedEntries = tree.entries
          .filter(entry => entry.kind === 'file')
          .map(entry => {
            const relInFolder = entry.path.startsWith(prefix) ? entry.path.slice(prefix.length) : entry.name;
            return {
              id: crypto.randomUUID(),
              name: entry.name,
              path: `${folderName}/${relInFolder}`,
              kind: classifyImportedFile(entry.name, ''),
              size: entry.size,
            };
          });
      }
    }
  }

  const nextName = basenameOf(normalized);
  const nextClassified = isDirectory ? 'folder' : classifyImportedFile(nextName, '');
  const lowerName = nextName.toLowerCase();
  const nextLegacyFormat: 'xls' | 'doc' | 'ppt' | undefined = lowerName.endsWith('.xls')
    ? 'xls'
    : lowerName.endsWith('.doc')
      ? 'doc'
      : lowerName.endsWith('.ppt')
        ? 'ppt'
        : undefined;

  const prevPreview = node.data.materialPreview as CanvasMaterialPreview | undefined;
  const prevRf = node.data.researchFile && typeof node.data.researchFile === 'object'
    ? node.data.researchFile as Record<string, unknown>
    : undefined;

  const pathOrVersionChanged = normalized !== node.data.workspacePath
    || Boolean(fileVersion && node.data.fileVersion && fileVersion !== node.data.fileVersion);
  const patch: Partial<WorkbenchNode['data']> = {
    question: nextName,
    workspacePath: normalized,
    workspacePathStatus: 'matched',
    workspacePathCandidates: [normalized],
    ...(node.data.sourceOrigin === 'local-preview' ? { sourceOrigin: 'workspace-ref' } : {}),
    ...(fileVersion ? { fileVersion } : {}),
    ...(pathOrVersionChanged && node.data.companionCachePath !== undefined ? { companionCachePath: undefined } : {}),
  };

  if (isDirectory) {
    const entries = refreshedEntries ?? (Array.isArray(node.data.entries) ? node.data.entries as MaterialEntry[] : []);
    patch.entries = entries;
    patch.attachmentNames = entries.map(entry => entry.path);
    patch.materialPreview = {
      ...(prevPreview ?? {}),
      kind: 'folder',
      title: nextName,
      entries,
    };
    patch.researchFile = {
      ...(prevRf ?? { version: 1, mode: 'reference' }),
      kind: 'local-folder',
      name: nextName,
      entries,
    };
  } else {
    patch.attachmentNames = [nextName];
    if (nextClassified !== 'pdf') {
      patch.materialPreview = {
        ...(prevPreview && prevPreview.kind === nextClassified ? prevPreview : {}),
        kind: nextClassified,
        title: nextName,
        ...(typeof size === 'number' ? { size } : {}),
        ...(fileVersion ? { fileVersion } : {}),
        ...(nextLegacyFormat ? { legacyFormat: nextLegacyFormat } : { legacyFormat: undefined }),
        ...(pathOrVersionChanged ? { companionCachePath: undefined } : {}),
      };
    } else if (prevPreview) {
      patch.materialPreview = {
        ...prevPreview,
        kind: 'pdf',
        title: nextName,
        ...(typeof size === 'number' ? { size } : {}),
        ...(fileVersion ? { fileVersion } : {}),
      };
    }
    if (prevRf) {
      patch.researchFile = {
        ...prevRf,
        kind: nextClassified === 'pdf' ? 'local-pdf' : 'local-file',
        name: nextName,
        ...(typeof size === 'number' ? { size } : {}),
      };
    } else {
      patch.researchFile = {
        version: 1,
        kind: nextClassified === 'pdf' ? 'local-pdf' : 'local-file',
        name: nextName,
        mode: node.data.sourceOrigin === 'imported-copy' ? 'copy' : 'reference',
        ...(typeof size === 'number' ? { size } : {}),
        ...(nextClassified === 'pdf' ? {} : { selectedColumns: [] }),
      };
    }
  }

  const latestState = useWorkbench.getState();
  const latestNode = latestState.nodes.find(item => item.id === nodeId);
  if (latestState.readOnly || latestState.presentation || latestState.switchingProject
    || !latestNode || latestNode.data.kind !== 'file' || latestNode.data.archived) {
    return { ok: false, error: '当前画布或引用资料状态已不可编辑。' };
  }
  latestState.updateNodeData(nodeId, patch);
  return {
    ok: true,
    nodeId,
    workspacePath: normalized,
    ...(fileVersion ? { fileVersion } : {}),
    ...(typeof size === 'number' ? { size } : {}),
    isDirectory,
  };
}
