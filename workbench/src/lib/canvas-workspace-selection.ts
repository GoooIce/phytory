import type { WorkbenchNode } from './model.ts';
import './host-bridge.ts';
import {
  WORKBENCH_STATE_PATHS,
  WORKBENCH_STATE_SCHEMA_VERSION,
} from '../../../packages/workbench-protocols/src/workbench-state-contract.mjs';

const WORKSPACE_PREFIX = 'phytory.canvas-workspace.v1:';
const LEGACY_WORKSPACE_PREFIX = 'genieyumi.canvas-workspace.v1:';
const STATE_API_PATH = WORKBENCH_STATE_PATHS.workspaceBindings;

const key = (projectId: string) => `${WORKSPACE_PREFIX}${encodeURIComponent(projectId)}`;
const legacyKey = (projectId: string) => `${LEGACY_WORKSPACE_PREFIX}${encodeURIComponent(projectId)}`;

function canSyncHostState(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined' && typeof fetch === 'function';
}

function collectLocalWorkspaceBindings(): Record<string, string> {
  const bindings: Record<string, string> = {};
  const storage = globalThis.localStorage;
  if (!storage || typeof storage.length !== 'number' || typeof storage.key !== 'function') return bindings;
  for (let i = 0; i < storage.length; i += 1) {
    const k = storage.key(i);
    if (!k) continue;
    if (k.startsWith(WORKSPACE_PREFIX)) {
      const projectId = decodeURIComponent(k.slice(WORKSPACE_PREFIX.length));
      const val = storage.getItem(k);
      if (projectId && val) bindings[projectId] = val;
    } else if (k.startsWith(LEGACY_WORKSPACE_PREFIX)) {
      const projectId = decodeURIComponent(k.slice(LEGACY_WORKSPACE_PREFIX.length));
      const val = storage.getItem(k);
      if (projectId && val && !(projectId in bindings)) bindings[projectId] = val;
    }
  }
  return bindings;
}

function syncWorkspaceBindingsToHost(projectId: string, workspaceId: string): void {
  if (!canSyncHostState()) return;
  const bindings = collectLocalWorkspaceBindings();
  if (workspaceId) bindings[projectId] = workspaceId;
  else delete bindings[projectId];
  void fetch(STATE_API_PATH, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ schemaVersion: WORKBENCH_STATE_SCHEMA_VERSION, bindings }),
  }).catch(() => {});
}

/** Hydrate workspace bindings from the ADR 0039 host state store when available. */
export async function hydrateCanvasWorkspaceBindingsFromHost(): Promise<Record<string, string>> {
  const local = collectLocalWorkspaceBindings();
  if (typeof fetch !== 'function') return local;
  try {
    const response = await fetch(STATE_API_PATH, { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) return local;
    const payload = await response.json() as unknown;
    const raw = payload && typeof payload === 'object' && !Array.isArray(payload)
      ? ((payload as Record<string, unknown>).bindings ?? payload)
      : null;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return local;
    const next: Record<string, string> = { ...local };
    for (const [projectId, workspaceId] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof projectId === 'string' && projectId && typeof workspaceId === 'string' && workspaceId) {
        next[projectId] = workspaceId;
        try { globalThis.localStorage?.setItem(key(projectId), workspaceId); } catch { /* ignore */ }
      }
    }
    return next;
  } catch {
    return local;
  }
}

/** Only a researcher's explicit selection is remembered for a canvas. */
export function rememberCanvasWorkspace(projectId: string, workspaceId: string): void {
  if (!projectId) throw new Error('缺少画布身份');
  if (workspaceId) globalThis.localStorage.setItem(key(projectId), workspaceId);
  else globalThis.localStorage.removeItem(key(projectId));
  syncWorkspaceBindingsToHost(projectId, workspaceId);
  if (typeof globalThis.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    globalThis.dispatchEvent(new CustomEvent('wb-workspace-bound', { detail: { projectId, workspaceId } }));
  }
}

export function inheritedCanvasWorkspace(projectId: string, sourceIds: string[], nodes: WorkbenchNode[]): string | undefined {
  const source = nodes.find(node => node.id === sourceIds[0]);
  const owner = source?.data.canvasAnswer ? nodes.find(node => node.id === source.data.canvasAnswer?.requestNodeId) : source;
  const explicit = owner?.data.questionDraft?.workspaceId;
  if (typeof explicit === 'string' && explicit) return explicit;
  const snapshot = owner?.data.researchSendSnapshot as { convention?: { workspaceId?: unknown } } | undefined;
  if (typeof snapshot?.convention?.workspaceId === 'string' && snapshot.convention.workspaceId) return snapshot.convention.workspaceId;
  const sessionId = source?.data.canvasAnswer?.sessionId ?? source?.data.importSessionId ?? owner?.data.canvasExecution?.sessionId;
  if (sessionId && typeof window !== 'undefined') {
    try {
      const matches = window.__dshThoughtDagHost?.researchMaterials?.listWorkspaces().filter(item => item.sessionIds.includes(sessionId));
      if (matches?.length === 1) return matches[0].workspaceId;
    } catch { /* no authoritative source mapping; try the explicit canvas choice */ }
  }
  try {
    return globalThis.localStorage?.getItem(key(projectId))
      || globalThis.localStorage?.getItem(legacyKey(projectId))
      || undefined;
  } catch {
    return undefined;
  }
}
