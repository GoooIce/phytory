import { del, get, keys, set, type UseStore } from 'idb-keyval';
import { useWorkbench } from '../store.ts';
import { pendingExcerptsStore } from './local-material-storage.ts';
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

export type PersistExcerptFn = (
  workspaceId: string,
  record: PendingExcerptRecord,
) => Promise<{ ok: true; relativePath: string } | { ok: false; rejected: boolean; error: string }>;

export async function persistExcerptToHost(
  workspaceId: string,
  record: PendingExcerptRecord,
): Promise<{ ok: true; relativePath: string } | { ok: false; rejected: boolean; error: string }> {
  try {
    const response = await fetch('/thoughtdag/api/materials/excerpts', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workspaceId,
        id: record.excerptId,
        kind: record.kind,
        ...(record.kind === 'text' ? { content: record.content ?? '' } : { pngDataUrl: record.pngDataUrl ?? '' }),
        provenance: {
          ...record.provenance,
          sourceNodeId: record.sourceNodeId,
          createdAt: record.createdAt,
        },
      }),
    });
    if (!response.ok) {
      let message = `HTTP ${response.status}`;
      try {
        const errBody = await response.json() as { error?: unknown };
        if (typeof errBody.error === 'string' && errBody.error) message = errBody.error;
      } catch { /* ignore */ }
      return {
        ok: false,
        rejected: response.status >= 400 && response.status < 500,
        error: message,
      };
    }
    const payload = await response.json() as ExcerptPersistenceResponse;
    return { ok: true, relativePath: payload.relativePath };
  } catch (error) {
    return {
      ok: false,
      rejected: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function canUseHostStaging(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined' && typeof fetch === 'function';
}

export async function queuePendingExcerpt(
  record: PendingExcerptRecord,
  store: UseStore = pendingExcerptsStore,
): Promise<void> {
  await set(record.excerptId, record, store);
  if (canUseHostStaging()) {
    void saveStagingMaterial({
      id: record.excerptId,
      projectId: record.projectId,
      sourceNodeId: record.sourceNodeId,
      kind: record.kind === 'image' ? 'png' : 'markdown',
      content: record.content,
      pngDataUrl: record.pngDataUrl,
      provenance: record.provenance,
      createdAt: record.createdAt,
    }).catch(() => {});
  }
}

export async function listPendingExcerpts(
  projectId: string,
  store: UseStore = pendingExcerptsStore,
): Promise<PendingExcerptRecord[]> {
  const allKeys = await keys<string>(store);
  const byId = new Map<string, PendingExcerptRecord>();
  for (const key of allKeys) {
    const item = await get<PendingExcerptRecord>(key, store);
    if (item && item.projectId === projectId) byId.set(item.excerptId, item);
  }
  if (canUseHostStaging() && store === pendingExcerptsStore) {
    const hostItems = await listStagingMaterials(projectId).catch(() => []);
    for (const meta of hostItems) {
      if (byId.has(meta.id)) continue;
      const full = await readStagingMaterial(meta.id).catch(() => null);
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
): Promise<void> {
  await del(excerptId, store);
  if (canUseHostStaging() && store === pendingExcerptsStore) {
    void deleteStagingMaterial(excerptId).catch(() => {});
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
  patch: { persistedPath?: string; workspaceId?: string; persistenceStatus: 'persisted' | 'unbound' | 'pending' },
): void {
  const state = useWorkbench.getState();
  const target = state.nodes.find(item => item.id === nodeId);
  if (
    state.readOnly
    || state.presentation
    || state.switchingProject
    || !target
    || target.data.archived
    || !target.data.researchExcerpt
    || typeof target.data.researchExcerpt !== 'object'
  ) {
    return;
  }
  const nextExcerpt = {
    ...(target.data.researchExcerpt as Record<string, unknown>),
    ...(patch.persistedPath ? { persistedPath: patch.persistedPath } : {}),
    ...(patch.workspaceId ? { workspaceId: patch.workspaceId } : {}),
    persistenceStatus: patch.persistenceStatus,
  };
  useWorkbench.setState({
    nodes: state.nodes.map(item => (item.id === nodeId ? { ...item, data: { ...item.data, researchExcerpt: nextExcerpt } } : item)),
    revision: state.revision + 1,
    dirty: true,
  });
}

export async function flushPendingExcerptsForProject(
  projectId: string,
  workspaceId: string,
  options: {
    store?: UseStore;
    persist?: PersistExcerptFn;
    nodes?: WorkbenchNode[];
  } = {},
): Promise<Map<string, string>> {
  const store = options.store ?? pendingExcerptsStore;
  const persist = options.persist ?? persistExcerptToHost;
  const flushed = new Map<string, string>();
  if (!projectId || !workspaceId) return flushed;
  const initialState = typeof useWorkbench?.getState === 'function' ? useWorkbench.getState() : null;
  if (initialState && (initialState.readOnly || initialState.presentation || initialState.switchingProject)) {
    return flushed;
  }

  const queued = await listPendingExcerpts(projectId, store).catch(() => [] as PendingExcerptRecord[]);
  const byId = new Map<string, PendingExcerptRecord>(queued.map(item => [item.excerptId, item]));
  const graphNodes = options.nodes ?? initialState?.nodes ?? [];
  for (const node of graphNodes) {
    if (node.data.archived) continue;
    const excerpt = node.data.researchExcerpt as Record<string, unknown> | undefined;
    if (!excerpt || typeof excerpt !== 'object') continue;
    if (typeof excerpt.persistedPath === 'string' && excerpt.persistedPath) continue;
    if (!byId.has(node.id)) {
      const built = buildPendingRecordFromNode(projectId, node);
      if (built) byId.set(node.id, built);
    }
  }

  for (const record of byId.values()) {
    const currentState = typeof useWorkbench?.getState === 'function' ? useWorkbench.getState() : null;
    if (currentState && (currentState.readOnly || currentState.presentation || currentState.switchingProject)) {
      break;
    }
    if (
      options.nodes?.some(n => n.id === record.excerptId && n.data.archived)
      || currentState?.nodes.some(n => n.id === record.excerptId && n.data.archived)
    ) {
      continue;
    }
    const res = await persist(workspaceId, record);
    if (res.ok) {
      flushed.set(record.excerptId, res.relativePath);
      await removePendingExcerpt(record.excerptId, store).catch(() => {});
      if (typeof useWorkbench?.getState === 'function') {
        patchExcerptNodePersistence(record.excerptId, {
          persistedPath: res.relativePath,
          workspaceId,
          persistenceStatus: 'persisted',
        });
      }
    }
  }
  return flushed;
}
