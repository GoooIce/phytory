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
} from '../host-bridge.ts';
import { handlesStore, readStoredMaterialFile } from '../local-material-storage.ts';
import { decodeGraph, type WorkbenchNode } from '../model.ts';
import { readResearchFileReference } from '../research-file.ts';
import { readLocalPdfReference } from '../research-pdf.ts';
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
  options?: { layout?: 'cascade' | 'spread' },
): Promise<{ count: number; firstId: string | null; label: string; nodeIds: string[] }> {
  if (!projectId || !workspaceId || targets.length === 0) {
    return { count: 0, firstId: null, label: '', nodeIds: [] };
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

  const statMap = new Map<string, { size?: number; sha256?: string; fingerprint?: string; kind?: 'file' | 'directory' }>();
  const statRes = await statWorkspacePaths(workspaceId, normalizedTargets.map(item => item.path)).catch(() => null);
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
      const tree = await listWorkspaceTree(workspaceId, { path: target.path, depth: 3, limit: 500 }).catch(() => null);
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
    const size = statInfo?.size ?? target.size;
    const fileVersion = statInfo?.sha256 ?? statInfo?.fingerprint;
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
  } = {},
): Promise<Map<string, string>> {
  const flushed = new Map<string, string>();
  if (!projectId || !workspaceId) return flushed;

  const store = options.store ?? handlesStore;
  const doImport = options.importFile ?? importExternalFile;
  const sourceNodes = options.nodes ?? useWorkbench.getState().nodes;
  const targets = sourceNodes.filter(isUnboundLocalPreviewNode);

  for (const node of targets) {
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
        const bytes = new Uint8Array(await stored.arrayBuffer());
        const res = await doImport({
          workspaceId,
          filename: stored.name || pdf?.name || localFile?.name || node.data.question || 'file',
          bytes,
        });
        if (!res.ok || !res.relativePath) continue;
        flushed.set(node.id, res.relativePath);
        if (typeof useWorkbench?.getState === 'function') {
          const state = useWorkbench.getState();
          if (state.projectId === projectId || options.nodes !== undefined) {
            state.updateNodeData(node.id, {
              sourceOrigin: 'imported-copy',
              workspacePath: res.relativePath,
              workspacePathStatus: 'matched',
              workspacePathCandidates: [res.relativePath],
              ...(res.sha256 ? { fileVersion: res.sha256 } : {}),
            });
          }
        }
        continue;
      }

      if (Array.isArray(node.data.entries) && node.data.entries.length > 0) {
        const entries = node.data.entries as MaterialEntry[];
        const loaded: Array<{ entry: MaterialEntry; relWithinFolder: string; bytes: Uint8Array; digest: string }> = [];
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
          loaded.push({ entry, relWithinFolder, bytes, digest: sha256Hex(bytes) });
        }
        if (loaded.length === 0) continue;

        const manifestText = loaded
          .map(item => `${item.relWithinFolder}:${item.digest}`)
          .sort()
          .join('\n');
        const bundleDir = sanitizeBundleDirSegment(folderTitle, sha256Hex(new TextEncoder().encode(manifestText)));

        let allOk = true;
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
        }
        if (!allOk) continue;

        const bundleRelPath = `.phytory/runtime/imports/${bundleDir}`;
        flushed.set(node.id, bundleRelPath);
        if (typeof useWorkbench?.getState === 'function') {
          const state = useWorkbench.getState();
          if (state.projectId === projectId || options.nodes !== undefined) {
            state.updateNodeData(node.id, {
              sourceOrigin: 'imported-copy',
              workspacePath: bundleRelPath,
              workspacePathStatus: 'matched',
              workspacePathCandidates: [bundleRelPath],
            });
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

  const statFn = options.statFn ?? statWorkspacePaths;
  const targetSet = options.targetNodeIds ? new Set(options.targetNodeIds) : null;
  const sourceNodes = options.nodes ?? useWorkbench.getState().nodes;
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
    const res = await statFn(workspaceId, chunk, { includeHash: options.includeHash ?? false }).catch(() => null);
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

  const canPatchStore = typeof useWorkbench?.getState === 'function'
    && (options.nodes !== undefined || useWorkbench.getState().projectId === projectId);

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
    const nextVersion = stat.sha256 ?? stat.fingerprint;
    if (nextVersion && nextVersion !== node.data.fileVersion) {
      patch.fileVersion = nextVersion;
    }
    const preview = node.data.materialPreview as CanvasMaterialPreview | undefined;
    if (preview && ((typeof stat.size === 'number' && stat.size !== preview.size) || (nextVersion && nextVersion !== preview.fileVersion))) {
      patch.materialPreview = {
        ...preview,
        ...(typeof stat.size === 'number' ? { size: stat.size } : {}),
        ...(nextVersion ? { fileVersion: nextVersion } : {}),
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
  const checked = validateWorkspacePathDraft(rawNextPath);
  if (!checked.valid || !checked.normalized) {
    return {
      ok: false,
      error: checked.valid ? '请输入有效的工作区相对路径。' : checked.error,
    };
  }
  const normalized = checked.normalized;
  const state = useWorkbench.getState();
  const node = state.nodes.find(item => item.id === nodeId);
  if (!node || node.data.kind !== 'file') {
    return { ok: false, error: '目标引用资料卡已不存在。' };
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

  const patch: Partial<WorkbenchNode['data']> = {
    question: nextName,
    workspacePath: normalized,
    workspacePathStatus: 'matched',
    workspacePathCandidates: [normalized],
    ...(node.data.sourceOrigin === 'local-preview' ? { sourceOrigin: 'workspace-ref' } : {}),
    ...(fileVersion ? { fileVersion } : {}),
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

  state.updateNodeData(nodeId, patch);
  return {
    ok: true,
    nodeId,
    workspacePath: normalized,
    ...(fileVersion ? { fileVersion } : {}),
    ...(typeof size === 'number' ? { size } : {}),
    isDirectory,
  };
}
