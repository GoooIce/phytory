import {
  groupImportedEntries,
  isIgnoredImportPath,
  type CanvasMaterialPreview,
  type DropMaterialBatch,
} from '../canvas-material-import.ts';
import { inheritedCanvasWorkspace } from '../canvas-workspace-selection.ts';
import { defaultMaterialsHost } from '../host-bridge.ts';
import { deleteStoredMaterialHandles, storeMaterialBatch } from '../local-material-storage.ts';
import { decodeGraph, type WorkbenchNode } from '../model.ts';
import { useWorkbench } from '../../store.ts';
import type { MaterialsHost } from './host.ts';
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

export async function importBatchToCanvas(
  input: File[] | DropMaterialBatch[],
  projectId: string,
  origin: { x: number; y: number },
  options?: ImportBatchOptions,
): Promise<ImportBatchResult> {
  const initialState = useWorkbench.getState();
  if (!isWritableProjectCanvas(initialState, projectId)) {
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

  // 4. Persist external files atomically to local IDB (rolled back on any failure).
  if (!isWritableProjectCanvas(useWorkbench.getState(), projectId)) {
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

  const canHostImport = Boolean(
    workspaceId
    && (options?.host || (typeof window !== 'undefined' && typeof document !== 'undefined')),
  );

  try {
    const stateBeforeExternal = useWorkbench.getState();
    const spreadLayout = options?.layout === 'spread';
    const baseOrigin = resolveNonOverlappingPosition(origin, 360, stateBeforeExternal.nodes);
    let offset = 0;
    const createdNodes: WorkbenchNode[] = [];

    for (const batch of externalBatches) {
      const pos = spreadLayout
        ? resolveNonOverlappingPosition(
          {
            x: Math.round(baseOrigin.x + Math.floor(offset / 2) * 408),
            y: Math.round(baseOrigin.y + (offset % 2) * 420),
          },
          360,
          [...stateBeforeExternal.nodes, ...createdNodes],
        )
        : { x: Math.round(baseOrigin.x + offset * 36), y: Math.round(baseOrigin.y + offset * 28) };
      offset++;

      if (batch.kind === 'folder') {
        const id = `folder-${crypto.randomUUID()}`;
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

        const preview: CanvasMaterialPreview = {
          kind: 'folder',
          title: batch.title,
          entries: folderEntries,
        };

        const node = decodeGraph({
          nodes: [{
            id,
            position: pos,
            width: 408,
            data: {
              kind: 'file',
              question: batch.title,
              attachments: folderEntries.map(entry => ({ name: entry.path })),
              entries: folderEntries,
              reader: { entryId: null, pages: {} },
              materialPreview: preview,
              sourceOrigin,
              researchFile: {
                version: 1,
                kind: 'local-folder',
                name: batch.title,
                entries: folderEntries,
                reader: { entryId: null, pages: {} },
              },
              ...(workspacePath ? { workspacePath } : {}),
              workspacePathStatus,
              ...(workspacePathCandidates.length ? { workspacePathCandidates } : {}),
            },
          }],
        })?.nodes[0];
        if (node) {
          createdNodes.push(node);
          if (!firstId) firstId = id;
          lastLabel = batch.title;
        }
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
        const id = `pdf-${crypto.randomUUID()}`;
        const node = decodeGraph({
          nodes: [{
            id,
            position: pos,
            width: 408,
            data: {
              kind: 'file',
              question: file.name,
              attachments: [{ name: file.name }],
              sourceOrigin,
              ...(fileVersion ? { fileVersion } : {}),
              researchFile: {
                version: 1,
                kind: 'local-pdf',
                handleId: storedHandleId,
                name: file.name,
                size: file.size,
                mode: 'copy',
              },
              ...(workspacePath ? { workspacePath } : {}),
              workspacePathStatus,
              ...(workspacePathCandidates.length ? { workspacePathCandidates } : {}),
            },
          }],
        })?.nodes[0];
        if (node) {
          createdNodes.push(node);
          if (!firstId) firstId = id;
          lastLabel = file.name;
        }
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
      const preview: CanvasMaterialPreview = {
        kind: summary.kind === 'folder' || summary.kind === 'pdf'
          ? 'file'
          : (summary.kind as Exclude<CanvasMaterialPreview['kind'], 'folder'>),
        title: summary.title || file.name,
        ...(typeof summary.size === 'number' ? { size: summary.size } : { size: file.size }),
        ...(summary.mimeType ? { mimeType: summary.mimeType } : file.type ? { mimeType: file.type } : {}),
        ...(fileVersion ? { fileVersion } : {}),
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
        ...(summary.sheets ? { sheets: summary.sheets.map(s => ({ ...s, rows: s.rows.slice(0, 5) })) } : {}),
        ...(summary.legacyFormat ? { legacyFormat: summary.legacyFormat } : {}),
        ...(summary.parseError ? { parseError: summary.parseError } : {}),
        ...(summary.model3d ? { model3d: summary.model3d } : {}),
        ...(summary.database ? { database: summary.database } : {}),
        ...(summary.imageDataUrl ? { imageDataUrl: summary.imageDataUrl } : {}),
      };

      const id = `file-${crypto.randomUUID()}`;
      const node = decodeGraph({
        nodes: [{
          id,
          position: pos,
          width: kind === 'table' || kind === 'excel' ? 408 : 360,
          data: {
            kind: 'file',
            question: file.name,
            attachments: [{ name: file.name }],
            sourceOrigin,
            ...(fileVersion ? { fileVersion } : {}),
            ...(summary.encoding ? { encoding: summary.encoding } : {}),
            ...(summary.companionCachePath ? { companionCachePath: summary.companionCachePath } : {}),
            ...(summary.outline ? { outline: summary.outline } : {}),
            ...(typeof summary.lineCount === 'number' ? { lineCount: summary.lineCount } : {}),
            ...(typeof summary.pageCount === 'number' ? { pageCount: summary.pageCount } : {}),
            ...(typeof summary.slideCount === 'number' ? { slideCount: summary.slideCount } : {}),
            materialPreview: preview,
            researchFile: {
              version: 1,
              kind: 'local-file',
              handleId: storedHandleId,
              name: file.name,
              mimeType: file.type,
              size: file.size,
              mode: 'copy',
              selectedColumns: [],
            },
            ...(workspacePath ? { workspacePath } : {}),
            workspacePathStatus,
            ...(workspacePathCandidates.length ? { workspacePathCandidates } : {}),
          },
        }],
      })?.nodes[0];
      if (node) {
        createdNodes.push(node);
        if (!firstId) firstId = id;
        lastLabel = file.name;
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
