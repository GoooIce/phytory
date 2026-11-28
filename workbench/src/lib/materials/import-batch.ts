import {
  classifyImportedFile,
  groupImportedEntries,
  type CanvasMaterialPreview,
  type DropMaterialBatch,
} from '../canvas-material-import.ts';
import { inheritedCanvasWorkspace } from '../canvas-workspace-selection.ts';
import { deleteStoredMaterialHandles, storeMaterialBatch } from '../local-material-storage.ts';
import { decodeGraph, type WorkbenchNode } from '../model.ts';
import { useWorkbench } from '../../store.ts';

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
import { databaseMaterialPlugin } from './plugins/database.ts';
import { model3dMaterialPlugin } from './plugins/model3d.ts';
import { defaultMaterialRegistry } from './registry.ts';
import type { MaterialEntry } from './types.ts';
import { resolveWorkspaceMatch } from './workspace-match.ts';

function isDropBatchArray(input: File[] | DropMaterialBatch[]): input is DropMaterialBatch[] {
  return input.length > 0 && 'items' in input[0];
}

export function normalizeImportBatches(input: File[] | DropMaterialBatch[]): DropMaterialBatch[] {
  if (input.length === 0) return [];
  if (isDropBatchArray(input)) return input;
  const entries = input.map(file => ({
    file,
    name: file.name,
    relativePath: (file as File & { webkitRelativePath?: string }).webkitRelativePath || undefined,
  }));
  return groupImportedEntries(entries).map(batch => ({
    kind: batch.kind,
    title: batch.title,
    items: batch.items.map(item => ({
      file: item.file,
      name: item.name,
      relativePath: item.relativePath || item.name,
      kind: classifyImportedFile(item.file.name, item.file.type),
    })),
  }));
}

export async function importBatchToCanvas(
  input: File[] | DropMaterialBatch[],
  projectId: string,
  origin: { x: number; y: number },
  options?: { layout?: 'cascade' | 'spread' },
): Promise<{ count: number; firstId: string | null; label: string }> {
  const batches = normalizeImportBatches(input);
  if (batches.length === 0) {
    return { count: 0, firstId: null, label: '' };
  }

  // Persist every file across all batches atomically; if any file fails completeness
  // or IndexedDB storage, storeMaterialBatch rolls back all written handles.
  const allFiles: File[] = [];
  for (const batch of batches) {
    for (const item of batch.items) {
      allFiles.push(item.file);
    }
  }
  const handleIds = allFiles.length > 0 ? await storeMaterialBatch(allFiles) : [];
  let handleCursor = 0;

  try {
    const initialState = useWorkbench.getState();
    const workspaceId = inheritedCanvasWorkspace(projectId, [], initialState.nodes);

    const spreadLayout = options?.layout === 'spread';
    const baseOrigin = resolveNonOverlappingPosition(origin, 360, initialState.nodes);
    let offset = 0;
    let firstId: string | null = null;
    let lastLabel = '';
    const createdNodes: WorkbenchNode[] = [];

    for (const batch of batches) {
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
      offset++;
      if (batch.kind === 'folder') {
        const id = `folder-${crypto.randomUUID()}`;
        const folderEntries: MaterialEntry[] = [];
        for (const item of batch.items) {
          const handleId = handleIds[handleCursor++];
          let model3dMeta: MaterialEntry['model3d'];
          let databaseMeta: MaterialEntry['database'];
          let parseError: string | undefined;
          if (item.kind === 'model3d') {
            try {
              const summary = await model3dMaterialPlugin.extractSummary({ file: item.file });
              model3dMeta = summary.model3d;
              parseError = summary.parseError;
            } catch {
              // Keep folder import resilient if individual 3D inspection fails.
            }
          } else if (item.kind === 'database') {
            try {
              const summary = await databaseMaterialPlugin.extractSummary({ file: item.file });
              databaseMeta = summary.database;
            } catch {
              // Keep folder import resilient if database metadata fails.
            }
          }
          folderEntries.push({
            id: crypto.randomUUID(),
            name: item.name,
            path: item.relativePath || item.name,
            kind: item.kind,
            size: item.file.size,
            ...(item.file.type ? { mimeType: item.file.type } : {}),
            handleId,
            ...(model3dMeta ? { model3d: model3dMeta } : {}),
            ...(databaseMeta ? { database: databaseMeta } : {}),
            ...(parseError ? { parseError } : {}),
          });
        }
        const preview: CanvasMaterialPreview = {
          kind: 'folder',
          title: batch.title,
          entries: folderEntries,
        };
        const match = await resolveWorkspaceMatch(workspaceId, batch.title, true);
        const node = decodeGraph({
          nodes: [{
            id,
            position: pos,
            width: 360,
            data: {
              kind: 'file',
              question: batch.title,
              attachments: folderEntries.map(entry => ({ name: entry.path })),
              entries: folderEntries,
              reader: { entryId: null, pages: {} },
              materialPreview: preview,
              researchFile: {
                version: 1,
                kind: 'local-folder',
                name: batch.title,
                entries: folderEntries,
                reader: { entryId: null, pages: {} },
              },
              ...(match.workspacePath ? { workspacePath: match.workspacePath } : {}),
              workspacePathStatus: match.workspacePathStatus,
              ...(match.workspacePathCandidates.length ? { workspacePathCandidates: match.workspacePathCandidates } : {}),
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
      const kind = classifyImportedFile(file.name, file.type);
      const match = await resolveWorkspaceMatch(workspaceId, file.name, false);

      if (kind === 'pdf') {
        const id = `pdf-${crypto.randomUUID()}`;
        const node = decodeGraph({
          nodes: [{
            id,
            position: pos,
            width: 360,
            data: {
              kind: 'file',
              question: file.name,
              attachments: [{ name: file.name }],
              researchFile: {
                version: 1,
                kind: 'local-pdf',
                handleId: storedHandleId,
                name: file.name,
                size: file.size,
                mode: 'copy',
              },
              ...(match.workspacePath ? { workspacePath: match.workspacePath } : {}),
              workspacePathStatus: match.workspacePathStatus,
              ...(match.workspacePathCandidates.length ? { workspacePathCandidates: match.workspacePathCandidates } : {}),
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
      const summary = await plugin.extractSummary({ file });
      const preview: CanvasMaterialPreview = {
        kind: summary.kind === 'folder' || summary.kind === 'pdf'
          ? 'file'
          : (summary.kind as Exclude<CanvasMaterialPreview['kind'], 'folder'>),
        title: summary.title || file.name,
        ...(typeof summary.size === 'number' ? { size: summary.size } : { size: file.size }),
        ...(summary.mimeType ? { mimeType: summary.mimeType } : file.type ? { mimeType: file.type } : {}),
        ...(summary.table ? { table: summary.table } : {}),
        ...(summary.profile ? { profile: summary.profile } : {}),
        ...(summary.sheets ? { sheets: summary.sheets } : {}),
        ...(summary.legacyFormat ? { legacyFormat: summary.legacyFormat } : {}),
        ...(summary.parseError ? { parseError: summary.parseError } : {}),
        ...(summary.model3d ? { model3d: summary.model3d } : {}),
        ...(summary.database ? { database: summary.database } : {}),
        ...(typeof summary.text === 'string' ? { text: summary.text } : {}),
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
            ...(match.workspacePath ? { workspacePath: match.workspacePath } : {}),
            workspacePathStatus: match.workspacePathStatus,
            ...(match.workspacePathCandidates.length ? { workspacePathCandidates: match.workspacePathCandidates } : {}),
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
    return { count: batches.length, firstId, label: lastLabel };
  } catch (error) {
    await deleteStoredMaterialHandles(handleIds);
    throw error;
  }
}
