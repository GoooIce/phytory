import type { UseStore } from 'idb-keyval';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../../store.ts';
import { canWriteGraph } from '../canvas-graph-transaction.ts';
import type { DiskWriteCommitTarget } from '../workspace-binding-coordinator.ts';
import {
  IMPORT_MAX_BYTES_THRESHOLD,
  IMPORT_MAX_FILE_COUNT_THRESHOLD,
  isIgnoredImportPath,
  type DropMaterialBatch,
} from '../canvas-material-import.ts';
import { defaultMaterialsHost } from '../host-bridge.ts';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
} from '../host-environment-port.ts';
import { handlesStore, readStoredMaterialFile } from '../local-material-storage.ts';
import type { WorkbenchNode } from '../model.ts';
import { readLocalPdfReference, readResearchFileReference } from './reference-decoders.ts';
import { sha256Hex } from './byte-source.ts';
import type { MaterialsHost } from './host.ts';
import { isValidSha256Hex } from './ooxml-cache.ts';
import { defaultMaterialRegistry } from './registry.ts';
import {
  applyReferenceSourcePatch,
  buildReferenceSourceNode,
  diffReferenceSourceNodePatch,
  prepareRelocatedReferenceNode,
  readReferenceSourceMetadata,
  reconcileWorkspaceReferences,
  refreshFolderEntriesFromWorkspace,
  resolveReferenceCardPosition,
} from './reference-lifecycle.ts';
import {
  hydrateOoxmlCompanionFromBytes,
  hydrateWorkspaceFileSkeleton,
} from './skeleton-hydration.ts';
import type { MaterialEntry, MaterialKind } from './types.ts';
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

function basenameOf(normalizedPath: string): string {
  const idx = normalizedPath.lastIndexOf('/');
  return idx >= 0 ? normalizedPath.slice(idx + 1) : normalizedPath;
}

export { sha256Hex };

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

export function getBoundWorkspaceRootPath(
  workspaceId: string,
  host: MaterialsHost = defaultMaterialsHost,
): string | undefined {
  if (!workspaceId) return undefined;
  try {
    const items = host.listWorkspaces();
    const matched = items.find(item => item.workspaceId === workspaceId);
    return typeof matched?.path === 'string' && matched.path.trim() ? matched.path.trim() : undefined;
  } catch {
    return undefined;
  }
}

export function hasDesktopDropPathBridge(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): boolean {
  return typeof env.getDesktopBridge()?.workspace?.resolveDroppedPath === 'function';
}

export async function resolveDesktopDroppedWorkspacePath(
  file: File | undefined,
  workspaceId: string,
  workspaceRoot?: string,
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): Promise<DesktopDroppedPathResolution> {
  if (!file || !workspaceId) {
    return { ok: false, insideWorkspace: false };
  }
  const resolver = env.getDesktopBridge()?.workspace?.resolveDroppedPath;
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
  options?: {
    layout?: 'cascade' | 'spread';
    host?: MaterialsHost;
  },
): Promise<{ count: number; firstId: string | null; label: string; nodeIds: string[] }> {
  if (!projectId || !workspaceId || targets.length === 0) {
    return { count: 0, firstId: null, label: '', nodeIds: [] };
  }
  if (!canWriteGraph(useWorkbench.getState(), 'graph-edit', { requireReady: true, requireProject: true, expect: { projectId } }).ok) {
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

  const host = options?.host ?? defaultMaterialsHost;
  const statMap = new Map<string, { size?: number; sha256?: string; fingerprint?: string; kind?: 'file' | 'directory' }>();
  const statRes = await host.statWorkspacePaths(workspaceId, normalizedTargets.map(item => item.path), { includeHash: true }).catch(() => null);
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
  const baseOrigin = resolveReferenceCardPosition({
    mode: 'non-overlapping',
    desired: origin,
    width: 360,
    occupied: initialState.nodes,
  });
  const createdNodes: WorkbenchNode[] = [];
  let offset = 0;
  let firstId: string | null = null;
  let lastLabel = '';

  for (const target of normalizedTargets) {
    const statInfo = statMap.get(target.path);
    const effectiveKind = statInfo?.kind ?? target.kind;
    const pos = resolveReferenceCardPosition({
      mode: spreadLayout ? 'spread' : 'cascade',
      origin: baseOrigin,
      index: offset,
      width: 360,
      occupied: [...initialState.nodes, ...createdNodes],
    });
    offset += 1;

    if (effectiveKind === 'directory') {
      const folderEntries = await refreshFolderEntriesFromWorkspace(
        workspaceId,
        target.path,
        target.name,
        undefined,
        host,
      ) ?? [];
      const node = buildReferenceSourceNode({
        position: pos,
        width: 408,
        name: target.name,
        kind: 'folder',
        sourceOrigin: 'workspace-ref',
        workspacePath: target.path,
        workspacePathStatus: 'matched',
        workspacePathCandidates: [target.path],
        entries: folderEntries,
        legacyMode: 'reference',
      });
      createdNodes.push(node);
      if (!firstId) firstId = node.id;
      lastLabel = target.name;
      continue;
    }

    const targetPlugin = defaultMaterialRegistry.resolve({ name: target.name });
    const classified = (targetPlugin.classifyKind?.({ name: target.name }) ?? targetPlugin.kind) as Exclude<MaterialKind, 'folder'>;
    const legacyFormat = targetPlugin.detectLegacyFormat?.({ name: target.name });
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
          host,
        }).catch(() => null)
      : null;

    const size = skeleton?.size ?? baseSize;
    const fileVersion = (skeleton?.fileVersion && isValidSha256Hex(skeleton.fileVersion))
      ? skeleton.fileVersion
      : (baseFileVersion ?? skeleton?.fileVersion);
    const node = buildReferenceSourceNode({
      position: pos,
      width: classified === 'pdf' || classified === 'table' || classified === 'excel' ? 408 : 360,
      name: target.name,
      kind: classified,
      sourceOrigin: 'workspace-ref',
      workspacePath: target.path,
      workspacePathStatus: 'matched',
      workspacePathCandidates: [target.path],
      ...(typeof size === 'number' ? { size } : {}),
      ...(fileVersion ? { fileVersion } : {}),
      ...(legacyFormat ? { legacyFormat } : {}),
      ...(skeleton ? { skeleton } : {}),
      legacyMode: 'reference',
    });

    createdNodes.push(node);
    if (!firstId) firstId = node.id;
    lastLabel = target.name;
  }

  if (createdNodes.length > 0) {
    const lastId = createdNodes[createdNodes.length - 1].id;
    const tx = useWorkbench.getState().transactGraph(
      'graph-edit',
      { projectId, requireReady: true, requireProject: true },
      (state) => ({
        nodes: [...state.nodes, ...createdNodes],
        selectedId: lastId,
        selectedIds: [lastId],
        recordHistory: true,
        markDirty: true,
        bumpRevision: true,
      }),
    );
    if (!tx.ok) {
      throw new Error('请先打开可编辑的画布');
    }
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
    host?: MaterialsHost;
    onNodeUpdated?: (nodeId: string, patch: Partial<WorkbenchNode['data']>) => void;
    shouldContinue?: () => boolean;
    commitPatch?: (target: DiskWriteCommitTarget) => Promise<void> | void;
  } = {},
): Promise<Map<string, string>> {
  const flushed = new Map<string, string>();
  if (!projectId || !workspaceId) return flushed;
  const initialState = typeof useWorkbench?.getState === 'function' ? useWorkbench.getState() : null;
  if (options.shouldContinue) {
    if (!options.shouldContinue()) return flushed;
  } else if (initialState && !canWriteGraph(initialState, 'graph-edit').ok) {
    return flushed;
  }

  const store = options.store ?? handlesStore;
  const host = options.host ?? defaultMaterialsHost;
  const sourceNodes = options.nodes ?? initialState?.nodes ?? [];
  const targets = sourceNodes.filter(isUnboundLocalPreviewNode);

  for (const node of targets) {
    const currentState = typeof useWorkbench?.getState === 'function' ? useWorkbench.getState() : null;
    if (options.shouldContinue) {
      if (!options.shouldContinue()) break;
    } else if (currentState && !canWriteGraph(currentState, 'graph-edit').ok) {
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
        const res = await host.importExternalFile({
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
          host,
        }).catch(() => null);

        const nextNode = applyReferenceSourcePatch(node, {
          sourceOrigin: 'imported-copy',
          workspacePath: res.relativePath,
          workspacePathStatus: 'matched',
          workspacePathCandidates: [res.relativePath],
          fileVersion: ooxmlSync?.fileVersion ?? effectiveSha,
          ...(ooxmlSync?.companionCachePath ? { companionCachePath: ooxmlSync.companionCachePath } : {}),
          ...(ooxmlSync?.outline ? { outline: ooxmlSync.outline } : {}),
          ...(typeof ooxmlSync?.wordCount === 'number' ? { wordCount: ooxmlSync.wordCount } : {}),
          ...(typeof ooxmlSync?.tableCount === 'number' ? { tableCount: ooxmlSync.tableCount } : {}),
          ...(typeof ooxmlSync?.slideCount === 'number' ? { slideCount: ooxmlSync.slideCount } : {}),
          ...(ooxmlSync?.parseError ? { parseError: ooxmlSync.parseError } : {}),
          ...(ooxmlSync?.clearedParseError ? { clearedParseError: true } : {}),
        });
        const patch = diffReferenceSourceNodePatch(node, nextNode);

        flushed.set(node.id, res.relativePath);
        options.onNodeUpdated?.(node.id, patch);
        if (options.commitPatch) {
          await options.commitPatch({ projectId, nodeId: node.id, patch });
        } else if (typeof useWorkbench?.getState === 'function') {
          const state = useWorkbench.getState();
          if (state.projectId === projectId || options.nodes !== undefined) {
            state.updateNodeData(node.id, patch);
          } else {
            await defaultWorkspaceBindingCoordinator.commitDiskWriteBack({ projectId, nodeId: node.id, patch });
          }
        }
        continue;
      }

      if (Array.isArray(node.data.entries) && node.data.entries.length > 0) {
        const meta = readReferenceSourceMetadata(node);
        const entries = meta.entries;
        const loaded: Array<{ entry: MaterialEntry; relWithinFolder: string; bytes: Uint8Array; digest: string; mimeType?: string }> = [];
        const folderTitle = meta.title || 'folder';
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
          const res = await host.importExternalFile({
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
            host,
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
        const nextNode = applyReferenceSourcePatch(node, {
          sourceOrigin: 'imported-copy',
          workspacePath: bundleRelPath,
          workspacePathStatus: 'matched',
          workspacePathCandidates: [bundleRelPath],
          entries: nextEntries,
          nextKind: 'folder',
        });
        const patch = diffReferenceSourceNodePatch(node, nextNode);
        flushed.set(node.id, bundleRelPath);
        options.onNodeUpdated?.(node.id, patch);
        if (options.commitPatch) {
          await options.commitPatch({ projectId, nodeId: node.id, patch });
        } else if (typeof useWorkbench?.getState === 'function') {
          const state = useWorkbench.getState();
          if (state.projectId === projectId || options.nodes !== undefined) {
            state.updateNodeData(node.id, patch);
          } else {
            await defaultWorkspaceBindingCoordinator.commitDiskWriteBack({ projectId, nodeId: node.id, patch });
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

/**
 * Batch-probe all bound-workspace Reference Source paths on the canvas via `reconcileWorkspaceReferences`.
 * Marks absent paths `workspacePathStatus: 'missing'` and restores re-appearing paths to `'matched'`
 * while refreshing lightweight fingerprint/size metadata and folder trees.
 */
export async function probeWorkspaceReferencePaths(
  projectId: string,
  workspaceId: string,
  options: {
    nodes?: WorkbenchNode[];
    targetNodeIds?: readonly string[];
    includeHash?: boolean;
    host?: MaterialsHost;
    bindingEpoch?: number;
    commitPatches?: (items: ReadonlyArray<{ nodeId: string; patch: Partial<WorkbenchNode['data']> }>) => boolean;
  } = {},
): Promise<ProbeWorkspacePathsResult> {
  if (!projectId || !workspaceId) {
    return { ok: false, checkedCount: 0, missingNodeIds: [], restoredNodeIds: [], updatedNodeIds: [] };
  }
  const initialState = typeof useWorkbench?.getState === 'function' ? useWorkbench.getState() : null;
  if (initialState && !canWriteGraph(initialState, 'graph-edit').ok) {
    return { ok: false, checkedCount: 0, missingNodeIds: [], restoredNodeIds: [], updatedNodeIds: [] };
  }
  const capturedEpoch = options.bindingEpoch ?? initialState?.bindingEpoch;

  const host = options.host ?? defaultMaterialsHost;
  const sourceNodes = options.nodes ?? initialState?.nodes ?? [];
  const report = await reconcileWorkspaceReferences({
    nodes: sourceNodes,
    workspaceId,
    targetNodeIds: options.targetNodeIds,
    includeHash: options.includeHash ?? true,
    refreshFolders: true,
    host,
  });

  if (!report.ok) {
    return { ok: false, checkedCount: 0, missingNodeIds: [], restoredNodeIds: [], updatedNodeIds: [] };
  }

  const patchItems = report.results
    .filter(item => Object.keys(item.patch).length > 0)
    .map(item => ({ nodeId: item.nodeId, patch: item.patch }));

  if (options.commitPatches) {
    const committed = options.commitPatches(patchItems);
    return {
      ok: true,
      checkedCount: report.checkedCount,
      missingNodeIds: report.missingNodeIds,
      restoredNodeIds: report.restoredNodeIds,
      updatedNodeIds: committed ? patchItems.map(item => item.nodeId) : [],
    };
  }

  const latestState = typeof useWorkbench?.getState === 'function' ? useWorkbench.getState() : null;
  if (latestState && patchItems.length > 0) {
    const patchById = new Map(patchItems.map(item => [item.nodeId, item.patch]));
    const committedIds: string[] = [];
    const tx = latestState.transactGraph(
      'graph-edit',
      options.nodes === undefined
        ? {
            projectId,
            ...(capturedEpoch !== undefined ? { bindingEpoch: capturedEpoch } : {}),
          }
        : undefined,
      (state) => {
        let anyChanged = false;
        const nextNodes = state.nodes.map((node) => {
          const patch = patchById.get(node.id);
          if (!patch || node.data.archived) return node;
          anyChanged = true;
          committedIds.push(node.id);
          return { ...node, data: { ...node.data, ...patch } };
        });
        if (!anyChanged) return null;
        return { nodes: nextNodes, markDirty: true, bumpRevision: true };
      },
    );
    return {
      ok: true,
      checkedCount: report.checkedCount,
      missingNodeIds: report.missingNodeIds,
      restoredNodeIds: report.restoredNodeIds,
      updatedNodeIds: tx.ok ? committedIds : [],
    };
  }

  return {
    ok: true,
    checkedCount: report.checkedCount,
    missingNodeIds: report.missingNodeIds,
    restoredNodeIds: report.restoredNodeIds,
    updatedNodeIds: latestState ? [] : report.updatedNodeIds,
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
 * restoring `workspacePathStatus: 'matched'`, clearing stale skeleton fields, and re-hydrating.
 */
export async function relocateWorkspaceReferencePath(
  nodeId: string,
  rawNextPath: string,
  workspaceId: string | null | undefined,
  options: {
    host?: MaterialsHost;
  } = {},
): Promise<RelocateWorkspacePathResult> {
  const state = useWorkbench.getState();
  if (!canWriteGraph(state, 'graph-edit').ok) {
    return { ok: false, error: '当前画布不可编辑，无法重新定位引用资料。' };
  }
  const checked = validateWorkspacePathDraft(rawNextPath);
  if (!checked.valid || !checked.normalized) {
    return {
      ok: false,
      error: checked.valid ? '请输入有效的工作区相对路径。' : checked.error,
    };
  }
  const node = state.nodes.find(item => item.id === nodeId);
  if (!node || node.data.kind !== 'file' || node.data.archived) {
    return {
      ok: false,
      error: node?.data.archived ? '已归档引用资料不可重新定位。' : '目标引用资料卡已不存在。',
    };
  }
  const capturedProjectId = state.projectId;
  const capturedEpoch = state.bindingEpoch;

  const prepared = await prepareRelocatedReferenceNode(node, rawNextPath, workspaceId, options);
  if (!prepared.ok) {
    return prepared;
  }

  const tx = useWorkbench.getState().transactGraph(
    'graph-edit',
    {
      projectId: capturedProjectId,
      bindingEpoch: capturedEpoch,
      targetNodeIds: [nodeId],
    },
    (latestState) => {
      const latestNode = latestState.nodes.find(item => item.id === nodeId);
      if (!latestNode || latestNode.data.kind !== 'file' || latestNode.data.archived) return null;
      return {
        nodes: latestState.nodes.map(item => (
          item.id === nodeId ? { ...item, data: { ...item.data, ...prepared.patch } } : item
        )),
        recordHistory: true,
        markDirty: true,
        bumpRevision: true,
      };
    },
  );
  if (!tx.ok || !tx.changed) {
    return { ok: false, error: '当前画布或引用资料状态已不可编辑。' };
  }
  return {
    ok: true,
    nodeId,
    workspacePath: prepared.workspacePath,
    ...(prepared.fileVersion ? { fileVersion: prepared.fileVersion } : {}),
    ...(typeof prepared.size === 'number' ? { size: prepared.size } : {}),
    isDirectory: prepared.isDirectory,
  };
}
