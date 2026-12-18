import {
  groupImportedEntries,
  isIgnoredImportPath,
  type DropMaterialBatch,
} from '../canvas-material-import.ts';
import { inheritedCanvasWorkspace } from '../canvas-workspace-selection.ts';
import { defaultMaterialsHost } from '../host-bridge.ts';
import { deleteStoredMaterialHandles, storeMaterialBatch } from '../local-material-storage.ts';
import type { WorkbenchNode } from '../model.ts';
import { useWorkbench } from '../../store.ts';
import { canWriteGraph } from '../canvas-graph-transaction.ts';
import { ensureWorkspacePhytoryInitialized } from '../phytory-init-gate.ts';
import type { MaterialsHost } from './host.ts';
import {
  buildReferenceSourceNode,
  resolveReferenceCardPosition,
} from './reference-lifecycle.ts';
import { defaultMaterialRegistry } from './registry.ts';
import type {
  MaterialEntry,
  MaterialKind,
  MaterialSourceOrigin,
  MaterialSummaryResult,
  WorkspacePathStatus,
} from './types.ts';
import { resolveWorkspaceMatch } from './workspace-match.ts';
import {
  evaluateExternalImportThreshold,
  getBoundWorkspaceRootPath,
  hasDesktopDropPathBridge,
  mountWorkspaceReferences,
  resolveDesktopDroppedWorkspacePath,
  sanitizeBundleDirSegment,
  sha256Hex,
  type ExternalImportConfirmationNeed,
  type WorkspaceReferenceTarget,
} from './workspace-reference.ts';

export interface ImportBatchOptions {
  layout?: 'cascade' | 'spread';
  workspaceId?: string;
  byteThreshold?: number;
  countThreshold?: number;
  onConfirmBoundary?: (need: ExternalImportConfirmationNeed) => Promise<boolean> | boolean;
  ensurePhytoryInitialized?: (workspaceId: string) => Promise<{ ok: boolean; status?: string; error?: string }>;
  host?: MaterialsHost;
}

export interface ImportBatchResult {
  count: number;
  firstId: string | null;
  label: string;
  cancelled?: boolean;
  workspaceRefCount?: number;
  importedCopyCount?: number;
  localPreviewCount?: number;
}

function isDropBatchArray(input: File[] | DropMaterialBatch[]): input is DropMaterialBatch[] {
  return input.length > 0 && 'items' in input[0];
}

export function normalizeImportBatches(input: File[] | DropMaterialBatch[]): DropMaterialBatch[] {
  if (input.length === 0) return [];
  if (isDropBatchArray(input)) {
    return input
      .filter(batch => !isIgnoredImportPath(batch.title))
      .map(batch => ({
        ...batch,
        items: batch.items.filter(item => !isIgnoredImportPath(item.relativePath || item.name)),
      }))
      .filter(batch => batch.kind === 'folder' || batch.items.length > 0);
  }
  const entries = input
    .map(file => ({
      file,
      name: file.name,
      relativePath: (file as File & { webkitRelativePath?: string }).webkitRelativePath || undefined,
    }))
    .filter(entry => !isIgnoredImportPath(entry.relativePath || entry.name));
  return groupImportedEntries(entries).map(batch => ({
    kind: batch.kind,
    title: batch.title,
    items: batch.items.map(item => ({
      file: item.file,
      name: item.name,
      relativePath: item.relativePath || item.name,
      kind: defaultMaterialRegistry.classify({ name: item.file.name, mimeType: item.file.type }) as Exclude<MaterialKind, 'folder'>,
    })),
    ...(batch.kind === 'single' && batch.items[0] ? { sourceFile: batch.items[0].file } : {}),
  }));
}

async function resolveFolderWorkspaceRootFromFirstItem(
  batch: DropMaterialBatch,
  workspaceId: string,
  workspaceRoot: string | undefined,
): Promise<string | null> {
  if (batch.sourceFile) {
    const direct = await resolveDesktopDroppedWorkspacePath(batch.sourceFile, workspaceId, workspaceRoot);
    if (direct.insideWorkspace && direct.relativePath && direct.kind === 'directory') {
      return direct.relativePath;
    }
  }
  const firstItem = batch.items[0];
  if (!firstItem?.file) return null;
  const resolved = await resolveDesktopDroppedWorkspacePath(firstItem.file, workspaceId, workspaceRoot);
  if (!resolved.insideWorkspace || !resolved.relativePath) return null;
  const normalizedRel = (firstItem.relativePath || firstItem.name).replaceAll('\\', '/').replace(/^\/+/, '');
  const prefix = `${batch.title.replaceAll('\\', '/').replace(/\/+$/, '')}/`;
  const subPath = normalizedRel.startsWith(prefix) ? normalizedRel.slice(prefix.length) : firstItem.name;
  const suffix = `/${subPath}`;
  if (resolved.relativePath.endsWith(suffix)) {
    const dirRel = resolved.relativePath.slice(0, resolved.relativePath.length - suffix.length);
    return dirRel || null;
  }
  return null;
}

export async function importBatchToCanvas(
  input: File[] | DropMaterialBatch[],
  projectId: string,
  origin: { x: number; y: number },
  options?: ImportBatchOptions,
): Promise<ImportBatchResult> {
  const initialState = useWorkbench.getState();
  if (!canWriteGraph(initialState, 'graph-edit', { requireReady: true, requireProject: true, expect: { projectId } }).ok) {
    throw new Error('请先打开可编辑的画布');
  }
  const batches = normalizeImportBatches(input);
  if (batches.length === 0) {
    return { count: 0, firstId: null, label: '', workspaceRefCount: 0, importedCopyCount: 0, localPreviewCount: 0 };
  }

  const host = options?.host ?? defaultMaterialsHost;
  const workspaceId = options?.workspaceId ?? inheritedCanvasWorkspace(projectId, [], initialState.nodes);

  // 1. Desktop auto-downgrade: files/folders already inside the bound workspace become zero-copy workspace references.
  const workspaceRefTargets: WorkspaceReferenceTarget[] = [];
  let externalBatches: DropMaterialBatch[] = [];
  if (workspaceId && hasDesktopDropPathBridge()) {
    const workspaceRoot = getBoundWorkspaceRootPath(workspaceId, host);
    for (const batch of batches) {
      if (batch.kind === 'folder') {
        const dirRel = await resolveFolderWorkspaceRootFromFirstItem(batch, workspaceId, workspaceRoot);
        if (dirRel) {
          workspaceRefTargets.push({ path: dirRel, kind: 'directory', name: batch.title });
          continue;
        }
        externalBatches.push(batch);
        continue;
      }
      const item = batch.items[0];
      const resolved = await resolveDesktopDroppedWorkspacePath(batch.sourceFile ?? item?.file, workspaceId, workspaceRoot);
      if (resolved.insideWorkspace && resolved.relativePath) {
        workspaceRefTargets.push({
          path: resolved.relativePath,
          kind: resolved.kind ?? 'file',
          size: resolved.size ?? item?.file.size,
          name: item?.name || batch.title,
        });
      } else {
        externalBatches.push(batch);
      }
    }
  } else {
    externalBatches = batches;
  }

  // 2. Boundary confirmation on external copy volume/count BEFORE touching IDB or disk.
  if (externalBatches.length > 0 && typeof options?.onConfirmBoundary === 'function') {
    const need = evaluateExternalImportThreshold(externalBatches, {
      byteThreshold: options.byteThreshold,
      countThreshold: options.countThreshold,
    });
    if (need.required) {
      const confirmed = await options.onConfirmBoundary(need);
      if (!confirmed) {
        if (workspaceRefTargets.length === 0) {
          return {
            count: 0,
            firstId: null,
            label: '',
            cancelled: true,
            workspaceRefCount: 0,
            importedCopyCount: 0,
            localPreviewCount: 0,
          };
        }
        externalBatches = [];
      }
    }
  }

  let firstId: string | null = null;
  let lastLabel = '';
  let workspaceRefCount = 0;
  let importedCopyCount = 0;
  let localPreviewCount = 0;

  // 3. Mount zero-copy workspace references first (zero IDB writes, zero .phytory/runtime/imports/ writes).
  if (workspaceId && workspaceRefTargets.length > 0) {
    const refRes = await mountWorkspaceReferences(projectId, workspaceId, workspaceRefTargets, origin, {
      layout: options?.layout,
      host,
    });
    workspaceRefCount = refRes.count;
    if (refRes.firstId && !firstId) firstId = refRes.firstId;
    if (refRes.label) lastLabel = refRes.label;
  }

  if (externalBatches.length === 0) {
    return {
      count: workspaceRefCount,
      firstId,
      label: lastLabel,
      workspaceRefCount,
      importedCopyCount: 0,
      localPreviewCount: 0,
    };
  }

  // 4. Unified on-demand `.phytory/` gate before writing external copies under `.phytory/runtime/imports/`.
  const canHostImport = Boolean(
    workspaceId
    && (options?.host || (typeof window !== 'undefined' && typeof document !== 'undefined')),
  );
  const shouldGatePhytory = Boolean(
    canHostImport
    && workspaceId
    && (options?.ensurePhytoryInitialized || (!options?.host && typeof window !== 'undefined' && typeof document !== 'undefined')),
  );
  if (shouldGatePhytory && workspaceId) {
    const gate = options?.ensurePhytoryInitialized
      ? await options.ensurePhytoryInitialized(workspaceId)
      : await ensureWorkspacePhytoryInitialized({
          workspaceId,
          action: 'import-copy',
          host,
        });
    if (!gate.ok) {
      if (gate.status === 'error' && gate.error) {
        throw new Error(gate.error);
      }
      return {
        count: workspaceRefCount,
        firstId,
        label: lastLabel,
        cancelled: workspaceRefCount === 0,
        workspaceRefCount,
        importedCopyCount: 0,
        localPreviewCount: 0,
      };
    }
  }

  // 5. Persist external files atomically to local IDB (rolled back on any failure).
  if (!canWriteGraph(useWorkbench.getState(), 'graph-edit', { requireReady: true, requireProject: true, expect: { projectId } }).ok) {
    throw new Error('请先打开可编辑的画布');
  }
  const allFiles: File[] = [];
  for (const batch of externalBatches) {
    for (const item of batch.items) {
      allFiles.push(item.file);
    }
  }
  const handleIds = allFiles.length > 0 ? await storeMaterialBatch(allFiles) : [];
  let handleCursor = 0;

  try {
    const stateBeforeExternal = useWorkbench.getState();
    const spreadLayout = options?.layout === 'spread';
    const baseOrigin = resolveReferenceCardPosition({
      mode: 'non-overlapping',
      desired: origin,
      width: 360,
      occupied: stateBeforeExternal.nodes,
    });
    let offset = 0;
    const createdNodes: WorkbenchNode[] = [];

    for (const batch of externalBatches) {
      const pos = resolveReferenceCardPosition({
        mode: spreadLayout ? 'spread' : 'cascade',
        origin: baseOrigin,
        index: offset,
        width: 360,
        occupied: [...stateBeforeExternal.nodes, ...createdNodes],
      });
      offset++;

      if (batch.kind === 'folder') {
        const folderEntries: MaterialEntry[] = [];
        const folderPrefix = `${batch.title.replaceAll('\\', '/').replace(/\/+$/, '')}/`;
        const preparedChildren: Array<{
          item: DropMaterialBatch['items'][number];
          handleId: string;
          relWithinFolder: string;
          bytes?: Uint8Array;
          digest?: string;
          sourcePath?: string;
        }> = [];

        for (const item of batch.items) {
          const handleId = handleIds[handleCursor++];
          const rawRel = (item.relativePath || item.name).replaceAll('\\', '/').replace(/^\/+/, '');
          const relWithinFolder = rawRel.startsWith(folderPrefix) ? rawRel.slice(folderPrefix.length) : rawRel;
          let preloadedChildBytes: Uint8Array | undefined;
          let childDigest: string | undefined;
          if (canHostImport) {
            preloadedChildBytes = new Uint8Array(await item.file.arrayBuffer());
            childDigest = sha256Hex(preloadedChildBytes);
          }
          preparedChildren.push({
            item,
            handleId,
            relWithinFolder,
            bytes: preloadedChildBytes,
            digest: childDigest,
          });
        }

        let sourceOrigin: MaterialSourceOrigin = 'local-preview';
        let workspacePath: string | undefined;
        let workspacePathStatus: WorkspacePathStatus = 'unmatched';
        let workspacePathCandidates: string[] = [];

        if (canHostImport && workspaceId && preparedChildren.some(child => Boolean(child.bytes))) {
          const manifestText = preparedChildren
            .filter((child): child is typeof child & { bytes: Uint8Array; digest: string } => Boolean(child.bytes && child.digest))
            .map(child => `${child.relWithinFolder}:${child.digest}`)
            .sort()
            .join('\n');
          const bundleDir = sanitizeBundleDirSegment(batch.title, sha256Hex(new TextEncoder().encode(manifestText)));
          for (const child of preparedChildren) {
            if (!child.bytes) continue;
            const res = await host.importExternalFile({
              workspaceId,
              filename: child.item.name,
              bundleDir,
              relativePath: child.relWithinFolder,
              bytes: child.bytes,
            });
            if (!res.ok) {
              throw new Error(res.error || `写入文件夹导入副本失败：${child.item.name}`);
            }
            child.sourcePath = res.relativePath ?? `.phytory/runtime/imports/${bundleDir}/${child.relWithinFolder}`;
            if (res.sha256) {
              child.digest = res.sha256;
            }
          }
          sourceOrigin = 'imported-copy';
          workspacePath = `.phytory/runtime/imports/${bundleDir}`;
          workspacePathStatus = 'matched';
          workspacePathCandidates = [workspacePath];
          importedCopyCount += 1;
        } else if (workspaceId && !canHostImport) {
          const match = await resolveWorkspaceMatch(workspaceId, batch.title, true, host);
          workspacePath = match.workspacePath;
          workspacePathStatus = match.workspacePathStatus;
          workspacePathCandidates = match.workspacePathCandidates;
          sourceOrigin = workspacePath ? 'workspace-ref' : 'local-preview';
          if (sourceOrigin === 'local-preview') localPreviewCount += 1;
          if (workspacePath) {
            for (const child of preparedChildren) {
              child.sourcePath = `${workspacePath}/${child.relWithinFolder}`;
            }
          }
        } else {
          sourceOrigin = 'local-preview';
          localPreviewCount += 1;
        }

        for (const prepared of preparedChildren) {
          const { item, handleId, bytes: preloadedChildBytes, digest: childDigest, sourcePath: childSourcePath } = prepared;
          let summary: MaterialSummaryResult | undefined;
          const childPlugin = defaultMaterialRegistry.resolve({
            name: item.name,
            mimeType: item.file.type,
            kindHint: item.kind,
          });
          const extractContext = {
            ...(workspaceId ? { workspaceId } : {}),
            ...(childSourcePath ? { sourcePath: childSourcePath } : {}),
            ...(childDigest ? { fileVersion: childDigest } : {}),
            host,
          };
          try {
            if (preloadedChildBytes) {
              summary = await childPlugin.extractSummary(
                {
                  bytes: preloadedChildBytes,
                  fileName: item.name,
                  ...(item.file.type ? { mimeType: item.file.type } : {}),
                  size: item.file.size,
                  truncated: false,
                },
                extractContext,
              );
            } else if (childPlugin.id !== 'image') {
              summary = await defaultMaterialRegistry.extractSummaryFromFile(item.file, {
                kindHint: item.kind,
                ...extractContext,
              });
            }
          } catch {
            // Keep folder import resilient if individual child inspection fails.
          }

          folderEntries.push({
            id: crypto.randomUUID(),
            name: item.name,
            path: item.relativePath || item.name,
            kind: item.kind,
            size: item.file.size,
            ...(item.file.type ? { mimeType: item.file.type } : {}),
            handleId,
            ...(childDigest ?? summary?.fileVersion ? { fileVersion: childDigest ?? summary?.fileVersion } : {}),
            ...(summary?.encoding ? { encoding: summary.encoding } : {}),
            ...(summary?.companionCachePath ? { companionCachePath: summary.companionCachePath } : {}),
            ...(summary?.outline ? { outline: summary.outline } : {}),
            ...(typeof summary?.lineCount === 'number' ? { lineCount: summary.lineCount } : {}),
            ...(typeof summary?.pageCount === 'number' ? { pageCount: summary.pageCount } : {}),
            ...(typeof summary?.slideCount === 'number' ? { slideCount: summary.slideCount } : {}),
            ...(typeof summary?.wordCount === 'number' ? { wordCount: summary.wordCount } : {}),
            ...(typeof summary?.tableCount === 'number' ? { tableCount: summary.tableCount } : {}),
            ...(summary?.profile ? { profile: { ...summary.profile, rows: summary.profile.rows.slice(0, 5) } } : {}),
            ...(Array.isArray(summary?.sheets)
              ? { sheets: summary.sheets.map(s => ({ ...s, rows: s.rows.slice(0, 5) })) }
              : {}),
            ...(summary?.legacyFormat ? { legacyFormat: summary.legacyFormat } : {}),
            ...(summary?.model3d ? { model3d: summary.model3d } : {}),
            ...(summary?.database ? { database: summary.database } : {}),
            ...(summary?.parseError ? { parseError: summary.parseError } : {}),
          });
        }

        const node = buildReferenceSourceNode({
          position: pos,
          width: 408,
          name: batch.title,
          kind: 'folder',
          sourceOrigin,
          ...(workspacePath ? { workspacePath } : {}),
          workspacePathStatus,
          workspacePathCandidates,
          entries: folderEntries,
        });
        createdNodes.push(node);
        if (!firstId) firstId = node.id;
        lastLabel = batch.title;
        continue;
      }

      const item = batch.items[0];
      const file = item.file;
      const storedHandleId = handleIds[handleCursor++];
      const kind = defaultMaterialRegistry.classify({ name: file.name, mimeType: file.type }) as Exclude<MaterialKind, 'folder'>;

      let sourceOrigin: MaterialSourceOrigin = 'local-preview';
      let workspacePath: string | undefined;
      let workspacePathStatus: WorkspacePathStatus = 'unmatched';
      let workspacePathCandidates: string[] = [];
      let fileVersion: string | undefined;
      let preloadedBytes: Uint8Array | undefined;

      if (canHostImport && workspaceId) {
        preloadedBytes = new Uint8Array(await file.arrayBuffer());
        const impRes = await host.importExternalFile({
          workspaceId,
          filename: file.name,
          bytes: preloadedBytes,
        });
        if (!impRes.ok || !impRes.relativePath) {
          throw new Error(impRes.error || `写入导入副本失败：${file.name}`);
        }
        sourceOrigin = 'imported-copy';
        workspacePath = impRes.relativePath;
        workspacePathStatus = 'matched';
        workspacePathCandidates = [impRes.relativePath];
        fileVersion = impRes.sha256 ?? sha256Hex(preloadedBytes);
        importedCopyCount += 1;
      } else if (workspaceId && !canHostImport) {
        const match = await resolveWorkspaceMatch(workspaceId, file.name, false, host);
        workspacePath = match.workspacePath;
        workspacePathStatus = match.workspacePathStatus;
        workspacePathCandidates = match.workspacePathCandidates;
        sourceOrigin = workspacePath ? 'workspace-ref' : 'local-preview';
        if (sourceOrigin === 'local-preview') localPreviewCount += 1;
      } else {
        sourceOrigin = 'local-preview';
        preloadedBytes = new Uint8Array(await file.arrayBuffer());
        fileVersion = sha256Hex(preloadedBytes);
        localPreviewCount += 1;
      }

      if (kind === 'pdf') {
        const node = buildReferenceSourceNode({
          position: pos,
          width: 408,
          name: file.name,
          kind: 'pdf',
          sourceOrigin,
          ...(workspacePath ? { workspacePath } : {}),
          workspacePathStatus,
          workspacePathCandidates,
          handleId: storedHandleId,
          size: file.size,
          ...(fileVersion ? { fileVersion } : {}),
          legacyMode: 'copy',
        });
        createdNodes.push(node);
        if (!firstId) firstId = node.id;
        lastLabel = file.name;
        continue;
      }

      const plugin = defaultMaterialRegistry.resolve({
        name: file.name,
        mimeType: file.type,
        kindHint: kind,
      });
      const extractContext = {
        ...(workspaceId ? { workspaceId } : {}),
        ...(workspacePath ? { sourcePath: workspacePath } : {}),
        ...(fileVersion ? { fileVersion } : {}),
        host,
      };
      const summary = preloadedBytes
        ? await plugin.extractSummary({
            bytes: preloadedBytes,
            ...(plugin.kind === 'image' ? { file } : {}),
            fileName: file.name,
            ...(file.type ? { mimeType: file.type } : {}),
            size: file.size,
            truncated: false,
          }, extractContext)
        : await defaultMaterialRegistry.extractSummaryFromFile(file, {
            kindHint: kind,
            ...extractContext,
          });

      const node = buildReferenceSourceNode({
        position: pos,
        width: kind === 'table' || kind === 'excel' ? 408 : 360,
        name: file.name,
        kind,
        sourceOrigin,
        ...(workspacePath ? { workspacePath } : {}),
        workspacePathStatus,
        workspacePathCandidates,
        handleId: storedHandleId,
        ...(file.type ? { mimeType: file.type } : {}),
        size: file.size,
        ...(fileVersion ? { fileVersion } : {}),
        skeleton: summary,
        legacyMode: 'copy',
      });
      createdNodes.push(node);
      if (!firstId) firstId = node.id;
      lastLabel = file.name;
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
      count: workspaceRefCount + externalBatches.length,
      firstId,
      label: lastLabel,
      workspaceRefCount,
      importedCopyCount,
      localPreviewCount,
    };
  } catch (error) {
    await deleteStoredMaterialHandles(handleIds);
    throw error;
  }
}
