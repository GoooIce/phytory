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
import { defaultMaterialsHost, hasMaterialsHostBridge } from './host-bridge.ts';
import {
  HostApiError,
  hostRequestJson,
  type HostJsonTransport,
  type HostTransportOption,
} from './host-json-transport.ts';
import type { MaterialsHost } from './materials/host.ts';

export { HostApiError as PhytoryApiError };

export async function initPhytoryWorkspaceApi(
  workspaceId: string,
  options?: HostTransportOption,
): Promise<PhytoryWorkspaceSnapshot> {
  return hostRequestJson<PhytoryWorkspaceSnapshot>(`${PHYTORY_WORK_API_BASE}/init`, {
    method: 'POST',
    json: { workspaceId },
    transport: options?.transport,
  });
}

export async function fetchPhytorySnapshot(
  workspaceId: string,
  options?: { rebuild?: boolean } & HostTransportOption,
): Promise<PhytoryWorkspaceSnapshot> {
  const params = new URLSearchParams({ workspaceId });
  if (options?.rebuild) params.set('rebuild', '1');
  return hostRequestJson<PhytoryWorkspaceSnapshot>(
    `${PHYTORY_WORK_API_BASE}/snapshot?${params.toString()}`,
    { transport: options?.transport },
  );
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
  options?: HostTransportOption,
): Promise<{ item: WorkItemRecord; snapshot: PhytoryWorkspaceSnapshot }> {
  return hostRequestJson<{ item: WorkItemRecord; snapshot: PhytoryWorkspaceSnapshot }>(
    `${PHYTORY_WORK_API_BASE}/work-items`,
    {
      method: 'POST',
      json: { workspaceId, ...input },
      transport: options?.transport,
    },
  );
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
  options?: HostTransportOption,
): Promise<{ artifact: CollaborationArtifactRecord; snapshot: PhytoryWorkspaceSnapshot }> {
  return hostRequestJson<{ artifact: CollaborationArtifactRecord; snapshot: PhytoryWorkspaceSnapshot }>(
    `${PHYTORY_WORK_API_BASE}/context-pointers`,
    {
      method: 'POST',
      json: { workspaceId, ...input },
      transport: options?.transport,
    },
  );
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
  host?: MaterialsHost;
  transport?: HostJsonTransport;
}

/**
 * Open a workspace-relative file in the user's external editor.
 * Priority chain:
 * 1. Electron desktop IPC (`window.phytoryDesktop.workspace.openPath`)
 * 2. MaterialsHost adapter (`options.host` or `defaultMaterialsHost` when DSH host bridge is mounted)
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
  if (options?.host || hasMaterialsHostBridge()) {
    const host = options?.host ?? defaultMaterialsHost;
    const res = await host.openWorkspacePath({
      workspaceId,
      path: relativePath,
    });
    return {
      ok: res.ok,
      relativePath,
      absolutePath: res.resolvedPath,
      opened: res.ok,
      via: 'desktop',
    };
  }

  const res = await hostRequestJson<{
    ok: boolean;
    relativePath: string;
    absolutePath: string;
    opened: boolean;
  }>(`${PHYTORY_WORK_API_BASE}/open-file`, {
    method: 'POST',
    json: { workspaceId, relativePath },
    transport: options?.transport,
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
  options?: HostTransportOption,
): Promise<{ item: WorkItemRecord; snapshot: PhytoryWorkspaceSnapshot }> {
  return hostRequestJson<{ item: WorkItemRecord; snapshot: PhytoryWorkspaceSnapshot }>(
    `${PHYTORY_WORK_API_BASE}/work-items/${encodeURIComponent(workItemId)}`,
    {
      method: 'PATCH',
      json: { workspaceId, ...patch },
      transport: options?.transport,
    },
  );
}

export async function deletePhytoryWorkItem(
  workspaceId: string,
  workItemId: string,
  expectedEtag?: string,
  options?: HostTransportOption,
): Promise<{ deletedId: string; relativePath: string; snapshot: PhytoryWorkspaceSnapshot }> {
  return hostRequestJson<{ deletedId: string; relativePath: string; snapshot: PhytoryWorkspaceSnapshot }>(
    `${PHYTORY_WORK_API_BASE}/work-items/${encodeURIComponent(workItemId)}`,
    {
      method: 'DELETE',
      json: { workspaceId, ...(expectedEtag ? { expectedEtag } : {}) },
      transport: options?.transport,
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
