import { del, get, keys, set, type UseStore } from 'idb-keyval';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';
import { canWriteGraph } from './canvas-graph-transaction.ts';
import type { DiskWriteCommitTarget } from './workspace-binding-coordinator.ts';
import { defaultMaterialsHost } from './host-bridge.ts';
import { pendingExcerptsStore } from './local-material-storage.ts';
import type { MaterialsHost } from './materials/host.ts';
import {
  deleteStagingMaterial,
  listStagingMaterials,
  readStagingMaterial,
  saveStagingMaterial,
} from './materials/staging-materials.ts';
import type { WorkbenchNode } from './model.ts';

export interface PendingExcerptRecord {
  excerptId: string;
  projectId: string;
  sourceNodeId: string;
  kind: 'text' | 'image';
  content?: string;
  pngDataUrl?: string;
  provenance: Record<string, unknown>;
  createdAt: string;
}

export interface ExcerptPersistenceResponse {
  relativePath: string;
  filename: string;
  workspaceId: string;
}

export async function persistExcerptToHost(
  workspaceId: string,
  record: PendingExcerptRecord,
  host: MaterialsHost = defaultMaterialsHost,
): Promise<{ ok: true; relativePath: string } | { ok: false; rejected: boolean; error: string }> {
  const res = await host.persistExcerpt(workspaceId, {
    excerptId: record.excerptId,
    sourceNodeId: record.sourceNodeId,
    kind: record.kind,
    ...(record.content !== undefined ? { content: record.content } : {}),
    ...(record.pngDataUrl !== undefined ? { pngDataUrl: record.pngDataUrl } : {}),
    provenance: record.provenance,
    createdAt: record.createdAt,
  });
  if (res.ok) {
    return { ok: true, relativePath: res.relativePath };
  }
  return { ok: false, rejected: res.rejected, error: res.error };
}

function canUseHostStaging(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined' && typeof fetch === 'function';
}

export async function queuePendingExcerpt(
  record: PendingExcerptRecord,
  store: UseStore = pendingExcerptsStore,
  host?: MaterialsHost,
): Promise<void> {
  await set(record.excerptId, record, store);
  if (host || canUseHostStaging()) {
    void saveStagingMaterial({
      id: record.excerptId,
      projectId: record.projectId,
      sourceNodeId: record.sourceNodeId,
      kind: record.kind === 'image' ? 'png' : 'markdown',
      content: record.content,
      pngDataUrl: record.pngDataUrl,
      provenance: record.provenance,
      createdAt: record.createdAt,
    }, host).catch(() => {});
  }
}

export async function listPendingExcerpts(
  projectId: string,
  store: UseStore = pendingExcerptsStore,
  host?: MaterialsHost,
): Promise<PendingExcerptRecord[]> {
  const byId = new Map<string, PendingExcerptRecord>();
  if (store !== pendingExcerptsStore || typeof globalThis.indexedDB !== 'undefined') {
    const allKeys = await keys<string>(store);
    for (const key of allKeys) {
      const item = await get<PendingExcerptRecord>(key, store);
      if (item && item.projectId === projectId) byId.set(item.excerptId, item);
    }
  }
  if (host || (canUseHostStaging() && store === pendingExcerptsStore)) {
    const hostItems = await listStagingMaterials(projectId, host).catch(() => []);
    for (const meta of hostItems) {
      if (byId.has(meta.id)) continue;
      const full = await readStagingMaterial(meta.id, host).catch(() => null);
      if (!full) continue;
      byId.set(full.id, {
        excerptId: full.id,
        projectId: full.projectId,
        sourceNodeId: full.sourceNodeId,
        kind: full.kind,
        ...(full.content !== undefined ? { content: full.content } : {}),
        ...(full.pngDataUrl !== undefined ? { pngDataUrl: full.pngDataUrl } : {}),
        provenance: full.provenance,
        createdAt: full.createdAt,
      });
    }
  }
  return [...byId.values()];
}

export async function removePendingExcerpt(
  excerptId: string,
  store: UseStore = pendingExcerptsStore,
  host?: MaterialsHost,
): Promise<void> {
  if (store !== pendingExcerptsStore || typeof globalThis.indexedDB !== 'undefined') {
    await del(excerptId, store);
  }
  if (host || (canUseHostStaging() && store === pendingExcerptsStore)) {
    void deleteStagingMaterial(excerptId, host).catch(() => {});
  }
}

export function buildPendingRecordFromNode(
  projectId: string,
  node: WorkbenchNode,
): PendingExcerptRecord | null {
  const raw = node.data.researchExcerpt;
  if (!raw || typeof raw !== 'object') return null;
  const excerpt = raw as Record<string, unknown>;
  const kind = String(excerpt.kind ?? '');
  if (kind === 'answer-text' || kind === 'pdf-text' || kind === 'source-text'
    || kind === 'md-text' || kind === 'txt-text' || kind === 'html-text'
    || kind === 'docx-text' || kind === 'pptx-text') {
    const content = node.data.question?.trim() || String(excerpt.snapshotText ?? excerpt.text ?? '').trim();
    if (!content) return null;
    return {
      excerptId: node.id,
      projectId,
      sourceNodeId: typeof excerpt.sourceNodeId === 'string' ? excerpt.sourceNodeId : '',
      kind: 'text',
      content,
      provenance: { ...excerpt },
      createdAt: node.data.createdAt ?? new Date().toISOString(),
    };
  }
  if ((kind === 'pdf-image' || kind === 'answer-image') && typeof excerpt.image === 'string') {
    return {
      excerptId: node.id,
      projectId,
      sourceNodeId: typeof excerpt.sourceNodeId === 'string' ? excerpt.sourceNodeId : '',
      kind: 'image',
      pngDataUrl: excerpt.image,
      provenance: { ...excerpt, image: undefined },
      createdAt: node.data.createdAt ?? new Date().toISOString(),
    };
  }
  return null;
}

export function patchExcerptNodePersistence(
  nodeId: string,
  patch: { persistedPath?: string; workspaceId?: string; persistenceStatus: 'persisted' | 'unbound' | 'pending' | 'cancelled' },
  options?: { projectId?: string },
): void {
  useWorkbench.getState().transactGraph(
    'graph-edit',
    {
      ...(options?.projectId ? { projectId: options.projectId } : {}),
      targetNodeIds: [nodeId],
    },
    (state) => {
      const target = state.nodes.find(item => item.id === nodeId);
      if (
        !target
        || target.data.archived
        || !target.data.researchExcerpt
        || typeof target.data.researchExcerpt !== 'object'
      ) {
        return null;
      }
      const nextExcerpt = {
        ...(target.data.researchExcerpt as Record<string, unknown>),
        ...(patch.persistedPath ? { persistedPath: patch.persistedPath } : {}),
        ...(patch.workspaceId ? { workspaceId: patch.workspaceId } : {}),
        persistenceStatus: patch.persistenceStatus,
      };
      return {
        nodes: state.nodes.map(item => (item.id === nodeId ? { ...item, data: { ...item.data, researchExcerpt: nextExcerpt } } : item)),
        bumpRevision: true,
        markDirty: true,
      };
    },
  );
}

export async function flushPendingExcerptsForProject(
  projectId: string,
  workspaceId: string,
  options: {
    store?: UseStore;
    host?: MaterialsHost;
    nodes?: WorkbenchNode[];
    shouldContinue?: () => boolean;
    commitPatch?: (target: DiskWriteCommitTarget) => Promise<void> | void;
  } = {},
): Promise<Map<string, string>> {
  const store = options.store ?? pendingExcerptsStore;
  const host = options.host ?? defaultMaterialsHost;
  const flushed = new Map<string, string>();
  if (!projectId || !workspaceId) return flushed;
  const initialState = typeof useWorkbench?.getState === 'function' ? useWorkbench.getState() : null;
  if (options.shouldContinue) {
    if (!options.shouldContinue()) return flushed;
  } else if (initialState && !canWriteGraph(initialState, 'graph-edit').ok) {
    return flushed;
  }

  const queued = await listPendingExcerpts(projectId, store, options.host).catch(() => [] as PendingExcerptRecord[]);
  const byId = new Map<string, PendingExcerptRecord>(queued.map(item => [item.excerptId, item]));
  const graphNodes = options.nodes ?? initialState?.nodes ?? [];
  const nodeById = new Map(graphNodes.map(node => [node.id, node]));
  for (const node of graphNodes) {
    if (node.data.archived) continue;
    const excerpt = node.data.researchExcerpt as Record<string, unknown> | undefined;
    if (!excerpt || typeof excerpt !== 'object') continue;
    if (typeof excerpt.persistedPath === 'string' && excerpt.persistedPath) continue;
    if (excerpt.persistenceStatus === 'cancelled') continue;
    if (!byId.has(node.id)) {
      const built = buildPendingRecordFromNode(projectId, node);
      if (built) byId.set(node.id, built);
    }
  }

  for (const record of byId.values()) {
    const currentState = typeof useWorkbench?.getState === 'function' ? useWorkbench.getState() : null;
    if (options.shouldContinue) {
      if (!options.shouldContinue()) break;
    } else if (currentState && !canWriteGraph(currentState, 'graph-edit').ok) {
      break;
    }
    if (
      options.nodes?.some(n => n.id === record.excerptId && n.data.archived)
      || currentState?.nodes.some(n => n.id === record.excerptId && n.data.archived)
    ) {
      continue;
    }
    const res = await persistExcerptToHost(workspaceId, record, host);
    if (res.ok) {
      flushed.set(record.excerptId, res.relativePath);
      await removePendingExcerpt(record.excerptId, store, options.host).catch(() => {});
      const baseNode = (typeof useWorkbench?.getState === 'function'
        ? useWorkbench.getState().nodes.find(n => n.id === record.excerptId)
        : undefined) ?? nodeById.get(record.excerptId);
      const baseExcerpt = (baseNode?.data.researchExcerpt && typeof baseNode.data.researchExcerpt === 'object')
        ? (baseNode.data.researchExcerpt as Record<string, unknown>)
        : record.provenance;
      const nextExcerpt = {
        ...baseExcerpt,
        persistedPath: res.relativePath,
        workspaceId,
        persistenceStatus: 'persisted' as const,
      };
      if (options.commitPatch) {
        await options.commitPatch({
          projectId,
          nodeId: record.excerptId,
          patch: { researchExcerpt: nextExcerpt },
        });
      } else if (typeof useWorkbench?.getState === 'function') {
        const latest = useWorkbench.getState();
        if (options.nodes !== undefined || latest.projectId === projectId) {
          patchExcerptNodePersistence(
            record.excerptId,
            {
              persistedPath: res.relativePath,
              workspaceId,
              persistenceStatus: 'persisted',
            },
            options.nodes !== undefined ? undefined : { projectId },
          );
        } else {
          await defaultWorkspaceBindingCoordinator.commitDiskWriteBack({
            projectId,
            nodeId: record.excerptId,
            patch: { researchExcerpt: nextExcerpt },
          });
        }
      }
    }
  }
  return flushed;
}
