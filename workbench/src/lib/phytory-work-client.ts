/**
 * Browser-side HTTP + SSE client for host `.phytory/` Markdown truth & recursive watcher routes.
 *
 * Strictly communicates only with `/thoughtdag/api/phytory/*` (isolated from append-only
 * human & hypothesis ledgers per ADR-0002, and never fabricates browser-side work-item truth).
 */
import {
  PHYTORY_WORK_API_BASE,
  type CollaborationArtifactRecord,
  type PhytoryWorkspaceSnapshot,
  type WorkItemKind,
  type WorkItemRecord,
  type WorkItemState,
} from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';

export interface PhytoryWorkspaceStatus {
  workspaceId: string;
  workspacePath: string;
  initialized: boolean;
  isGitRepo: boolean;
  gitHead: string | null;
  hasGlossary: boolean;
  hasAdrDir: boolean;
}

export class PhytoryApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, message: string, code?: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${PHYTORY_WORK_API_BASE}${path}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    const message = typeof payload?.error === 'string' ? payload.error : `请求失败（HTTP ${response.status}）`;
    const code = typeof payload?.code === 'string' ? payload.code : undefined;
    throw new PhytoryApiError(response.status, message, code, payload ?? undefined);
  }
  return payload as T;
}

export async function fetchPhytoryStatus(workspaceId: string): Promise<PhytoryWorkspaceStatus> {
  const qs = new URLSearchParams({ workspaceId }).toString();
  return requestJson<PhytoryWorkspaceStatus>(`/status?${qs}`);
}

export async function initPhytoryWorkspaceApi(workspaceId: string): Promise<PhytoryWorkspaceSnapshot> {
  return requestJson<PhytoryWorkspaceSnapshot>('/init', {
    method: 'POST',
    body: JSON.stringify({ workspaceId }),
  });
}

export async function fetchPhytorySnapshot(
  workspaceId: string,
  options?: { rebuild?: boolean },
): Promise<PhytoryWorkspaceSnapshot> {
  const params = new URLSearchParams({ workspaceId });
  if (options?.rebuild) params.set('rebuild', '1');
  return requestJson<PhytoryWorkspaceSnapshot>(`/snapshot?${params.toString()}`);
}

export interface CreateWorkItemInput {
  kind: WorkItemKind;
  title: string;
  slug?: string;
  parentSlug?: string | null;
  parentId?: string | null;
  state?: WorkItemState;
  blockedBy?: string[];
  claimedBy?: string | null;
  body?: string;
  destination?: string;
  verificationSeam?: string;
  extensions?: Record<string, unknown>;
}

export async function createPhytoryWorkItem(
  workspaceId: string,
  input: CreateWorkItemInput,
): Promise<{ item: WorkItemRecord; snapshot: PhytoryWorkspaceSnapshot }> {
  return requestJson<{ item: WorkItemRecord; snapshot: PhytoryWorkspaceSnapshot }>('/work-items', {
    method: 'POST',
    body: JSON.stringify({ workspaceId, ...input }),
  });
}

export interface UpdateWorkItemInput {
  expectedEtag?: string;
  title?: string;
  state?: WorkItemState;
  parentId?: string | null;
  parentSlug?: string | null;
  blockedBy?: string[];
  claimedBy?: string | null;
  body?: string;
  fogItems?: Array<{ id: string; text: string }>;
  outOfScopeItems?: Array<{ id: string; text: string }>;
  extensions?: Record<string, unknown>;
}

export interface CreateContextPointerInput {
  title: string;
  sourceNodeId?: string;
  summary?: string;
  body?: string;
  workItemIds?: string[];
}

export async function createPhytoryContextPointer(
  workspaceId: string,
  input: CreateContextPointerInput,
): Promise<{ artifact: CollaborationArtifactRecord; snapshot: PhytoryWorkspaceSnapshot }> {
  return requestJson<{ artifact: CollaborationArtifactRecord; snapshot: PhytoryWorkspaceSnapshot }>('/context-pointers', {
    method: 'POST',
    body: JSON.stringify({ workspaceId, ...input }),
  });
}

export interface OpenWorkspaceFileResult {
  ok: boolean;
  relativePath: string;
  absolutePath?: string;
  opened: boolean;
  via: 'desktop' | 'host';
}

export interface OpenWorkspaceFileOptions {
  workspaceRoot?: string;
}

/**
 * Open a workspace-relative file in the user's external editor.
 * Priority chain:
 * 1. Electron desktop IPC (`window.phytoryDesktop.workspace.openPath`)
 * 2. DSH host bridge (`window.__dshThoughtDagHost.researchMaterials.openWorkspacePath`)
 * 3. Safe host HTTP route (`POST /thoughtdag/api/phytory/open-file`)
 */
export async function openPhytoryWorkspaceFile(
  workspaceId: string,
  relativePath: string,
  options?: OpenWorkspaceFileOptions,
): Promise<OpenWorkspaceFileResult> {
  const win = typeof window !== 'undefined'
    ? (window as unknown as {
        phytoryDesktop?: {
          workspace?: {
            openPath?: (payload: {
              workspaceId: string;
              relativePath: string;
              workspaceRoot?: string;
            }) => Promise<{ ok?: boolean; opened?: boolean; path?: string; absolutePath?: string }>;
          };
        };
        __dshThoughtDagHost?: {
          researchMaterials?: {
            openWorkspacePath?: (input: { workspaceId: string; path: string }) => Promise<{
              ok?: boolean;
              opened?: boolean;
              resolvedPath?: string;
              absolutePath?: string;
            }>;
          };
        };
      })
    : undefined;

  if (typeof win?.phytoryDesktop?.workspace?.openPath === 'function') {
    const res = await win.phytoryDesktop.workspace.openPath({
      workspaceId,
      relativePath,
      ...(options?.workspaceRoot ? { workspaceRoot: options.workspaceRoot } : {}),
    });
    return {
      ok: res?.ok !== false,
      relativePath,
      absolutePath: res?.path ?? res?.absolutePath,
      opened: res?.ok !== false && res?.opened !== false,
      via: 'desktop',
    };
  }
  if (typeof win?.__dshThoughtDagHost?.researchMaterials?.openWorkspacePath === 'function') {
    const res = await win.__dshThoughtDagHost.researchMaterials.openWorkspacePath({
      workspaceId,
      path: relativePath,
    });
    return {
      ok: res?.ok !== false,
      relativePath,
      absolutePath: res?.resolvedPath ?? res?.absolutePath,
      opened: res?.ok !== false && res?.opened !== false,
      via: 'desktop',
    };
  }

  const res = await requestJson<{
    ok: boolean;
    relativePath: string;
    absolutePath: string;
    opened: boolean;
  }>('/open-file', {
    method: 'POST',
    body: JSON.stringify({ workspaceId, relativePath }),
  });
  return {
    ok: res.ok,
    relativePath: res.relativePath,
    absolutePath: res.absolutePath,
    opened: res.opened,
    via: 'host',
  };
}

export async function updatePhytoryWorkItem(
  workspaceId: string,
  workItemId: string,
  patch: UpdateWorkItemInput,
): Promise<{ item: WorkItemRecord; snapshot: PhytoryWorkspaceSnapshot }> {
  return requestJson<{ item: WorkItemRecord; snapshot: PhytoryWorkspaceSnapshot }>(
    `/work-items/${encodeURIComponent(workItemId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ workspaceId, ...patch }),
    },
  );
}

export async function deletePhytoryWorkItem(
  workspaceId: string,
  workItemId: string,
  expectedEtag?: string,
): Promise<{ deletedId: string; relativePath: string; snapshot: PhytoryWorkspaceSnapshot }> {
  return requestJson<{ deletedId: string; relativePath: string; snapshot: PhytoryWorkspaceSnapshot }>(
    `/work-items/${encodeURIComponent(workItemId)}`,
    {
      method: 'DELETE',
      body: JSON.stringify({ workspaceId, ...(expectedEtag ? { expectedEtag } : {}) }),
    },
  );
}

/**
 * Subscribe to live recursive-watcher updates from the host SSE stream.
 * Returns a cleanup function that closes the EventSource immediately.
 */
export function subscribePhytoryEvents(
  workspaceId: string,
  onSnapshot: (snapshot: PhytoryWorkspaceSnapshot) => void,
  onError?: (error: Event) => void,
): () => void {
  if (typeof EventSource === 'undefined' || !workspaceId) {
    return () => {};
  }
  const qs = new URLSearchParams({ workspaceId }).toString();
  const source = new EventSource(`${PHYTORY_WORK_API_BASE}/events?${qs}`, {
    withCredentials: true,
  });
  source.onmessage = (event) => {
    try {
      const parsed = JSON.parse(event.data) as { type?: string; snapshot?: PhytoryWorkspaceSnapshot };
      if (parsed?.type === 'snapshot' && parsed.snapshot) {
        onSnapshot(parsed.snapshot);
      }
    } catch {
      // Ignore malformed SSE frames.
    }
  };
  if (onError) {
    source.onerror = onError;
  }
  return () => {
    source.close();
  };
}
