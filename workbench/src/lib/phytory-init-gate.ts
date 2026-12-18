/**
 * Unified on-demand `.phytory/` initialization gate (ADR-0038 Clause 4, Ticket #297).
 *
 * Guarantees:
 * - Exploratory chat and read-only browsing never trigger `.phytory/` creation.
 * - Already initialized workspaces proceed immediately.
 * - `dsh` `default-workspace` initializes `.phytory/` silently on first explicit write.
 * - Adopted external directories without `.phytory/` present one lightweight native `<dialog>`
 *   confirmation naming the target directory; confirming initializes `.phytory/`, adopts the
 *   snapshot, and completes the action, while canceling aborts only that action with zero
 *   disk writes and zero disruption to chat or browsing.
 */
import { create } from 'zustand';
import { isSessionArtifactScopeId } from '../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import type { PhytoryWorkspaceSnapshot } from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import {
  UNBOUND_WORKSPACE_SENTINEL,
  isDefaultWorkspaceSummary,
  readHostWorkspacesState,
} from './canvas-workspace-selection.ts';
import { getWorkspaceDialogCopy } from './canvas-i18n/workspace-dialogs.ts';
import { defaultMaterialsHost } from './host-bridge.ts';
import type { MaterialsHost } from './materials/host.ts';
import { fetchPhytorySnapshot, initPhytoryWorkspaceApi } from './phytory-work-client.ts';
import type { WorkbenchLocale } from './settings.ts';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';

export type PhytoryInitActionKind =
  | 'save-view'
  | 'work-item'
  | 'promote'
  | 'triage'
  | 'to-spec'
  | 'handoff'
  | 'import-copy'
  | 'source-excerpt'
  | 'init-workspace';

export interface PhytoryInitConfirmRequest {
  workspaceId: string;
  workspaceTitle: string;
  workspacePath: string;
  action: PhytoryInitActionKind;
  actionLabel: string;
  reason: string;
}

export interface PhytoryInitConfirmDialogState extends PhytoryInitConfirmRequest {
  busy: boolean;
  error: string | null;
}

type ConfirmResolution =
  | { confirmed: true; snapshot: PhytoryWorkspaceSnapshot }
  | { confirmed: false };

interface ActiveConfirmSession {
  request: PhytoryInitConfirmRequest;
  performInit: () => Promise<PhytoryWorkspaceSnapshot>;
  resolve: (result: ConfirmResolution) => void;
}

interface PhytoryInitConfirmStoreState {
  pending: PhytoryInitConfirmDialogState | null;
  confirmPending: () => Promise<void>;
  cancelPending: () => void;
  reset: () => void;
}

let activeConfirmSession: ActiveConfirmSession | null = null;

export const usePhytoryInitConfirmStore = create<PhytoryInitConfirmStoreState>((set) => ({
  pending: null,

  async confirmPending() {
    const session = activeConfirmSession;
    if (!session) return;
    set((state) => (state.pending ? { pending: { ...state.pending, busy: true, error: null } } : state));
    try {
      const snapshot = await session.performInit();
      if (activeConfirmSession === session) {
        activeConfirmSession = null;
      }
      set({ pending: null });
      session.resolve({ confirmed: true, snapshot });
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      set((state) => (state.pending ? { pending: { ...state.pending, busy: false, error: message } } : state));
    }
  },

  cancelPending() {
    const session = activeConfirmSession;
    activeConfirmSession = null;
    set({ pending: null });
    session?.resolve({ confirmed: false });
  },

  reset() {
    const session = activeConfirmSession;
    activeConfirmSession = null;
    set({ pending: null });
    session?.resolve({ confirmed: false });
  },
}));

function requestDialogConfirmation(
  request: PhytoryInitConfirmRequest,
  performInit: () => Promise<PhytoryWorkspaceSnapshot>,
): Promise<ConfirmResolution> {
  if (activeConfirmSession) {
    const prev = activeConfirmSession;
    activeConfirmSession = null;
    prev.resolve({ confirmed: false });
  }
  return new Promise<ConfirmResolution>((resolve) => {
    activeConfirmSession = { request, performInit, resolve };
    usePhytoryInitConfirmStore.setState({
      pending: {
        ...request,
        busy: false,
        error: null,
      },
    });
  });
}

export interface EnsureWorkspacePhytoryInitializedOptions {
  workspaceId: string | null | undefined;
  action: PhytoryInitActionKind;
  actionLabel?: string;
  reason?: string;
  locale?: WorkbenchLocale;
  host?: MaterialsHost;
  getCachedSnapshot?: () => PhytoryWorkspaceSnapshot | null;
  fetchSnapshot?: (workspaceId: string) => Promise<PhytoryWorkspaceSnapshot>;
  initWorkspace?: (workspaceId: string) => Promise<PhytoryWorkspaceSnapshot>;
  adoptSnapshot?: (workspaceId: string, snapshot: PhytoryWorkspaceSnapshot) => void;
  requestConfirmation?: (prompt: PhytoryInitConfirmRequest) => Promise<boolean>;
}

export type EnsureWorkspacePhytoryInitializedResult =
  | {
      ok: true;
      status: 'already-initialized' | 'initialized-silently' | 'initialized-confirmed';
      workspaceId: string;
      snapshot?: PhytoryWorkspaceSnapshot;
    }
  | {
      ok: false;
      status: 'no-workspace' | 'cancelled' | 'error';
      error?: string;
    };

function normalizeTargetWorkspaceId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === UNBOUND_WORKSPACE_SENTINEL || isSessionArtifactScopeId(trimmed)) {
    return null;
  }
  return trimmed;
}

export async function ensureWorkspacePhytoryInitialized(
  options: EnsureWorkspacePhytoryInitializedOptions,
): Promise<EnsureWorkspacePhytoryInitializedResult> {
  const wsId = normalizeTargetWorkspaceId(options.workspaceId);
  if (!wsId) {
    return {
      ok: false,
      status: 'no-workspace',
      error: '请先选择或归属具体本地工作区。',
    };
  }

  const host = options.host ?? defaultMaterialsHost;
  const fetchSnapshotFn = options.fetchSnapshot ?? fetchPhytorySnapshot;
  const initWorkspaceFn = options.initWorkspace ?? initPhytoryWorkspaceApi;
  const adoptSnapshotFn = options.adoptSnapshot ?? ((targetWsId, snapshot) => {
    defaultWorkspaceBindingCoordinator.adoptWorkItemSnapshot(targetWsId, snapshot);
  });

  // 1. Fast path: store already holds an initialized snapshot for this exact workspace.
  const cachedSnapshot = options.getCachedSnapshot
    ? options.getCachedSnapshot()
    : useWorkbench.getState().phytorySnapshot;
  if (cachedSnapshot?.initialized === true && cachedSnapshot.workspaceId === wsId) {
    return {
      ok: true,
      status: 'already-initialized',
      workspaceId: wsId,
      snapshot: cachedSnapshot,
    };
  }

  // 2. Live read-only probe when cache does not belong to `wsId` (e.g. Session Mode or after workspace switch).
  let liveSnapshot: PhytoryWorkspaceSnapshot | null = cachedSnapshot?.workspaceId === wsId ? cachedSnapshot : null;
  if (!liveSnapshot) {
    try {
      liveSnapshot = await fetchSnapshotFn(wsId);
      if (liveSnapshot?.initialized === true) {
        adoptSnapshotFn(wsId, liveSnapshot);
        return {
          ok: true,
          status: 'already-initialized',
          workspaceId: wsId,
          snapshot: liveSnapshot,
        };
      }
    } catch {
      // Fall through to workspace classification; if init itself fails it will surface cleanly.
    }
  }

  // 3. Classify workspace: dsh `default-workspace` initializes silently; adopted external dirs prompt once.
  const wsState = readHostWorkspacesState(host);
  const matchedWs = wsState?.items.find((item) => item.workspaceId === wsId) ?? null;
  const isDefaultWorkspace = Boolean(
    (wsState?.defaultWorkspaceId && wsState.defaultWorkspaceId === wsId)
    || isDefaultWorkspaceSummary(matchedWs),
  );

  if (isDefaultWorkspace) {
    try {
      const snapshot = await initWorkspaceFn(wsId);
      adoptSnapshotFn(wsId, snapshot);
      return {
        ok: true,
        status: 'initialized-silently',
        workspaceId: wsId,
        snapshot,
      };
    } catch (caught) {
      return {
        ok: false,
        status: 'error',
        error: caught instanceof Error ? caught.message : String(caught),
      };
    }
  }

  // 4. Adopted external directory without `.phytory/`: show lightweight native `<dialog>` confirmation once.
  const locale = options.locale ?? useWorkbench.getState().locale;
  const copy = getWorkspaceDialogCopy(locale).phytoryConfirm;
  const actionLabel = options.actionLabel?.trim() || copy.actionLabels[options.action] || copy.actionLabels['init-workspace'];
  const reason = options.reason?.trim() || copy.reasonForAction(actionLabel);
  const workspacePath = matchedWs?.path?.trim() || liveSnapshot?.workspacePath?.trim() || wsId;
  const workspaceTitle = matchedWs?.title?.trim() || '';

  const confirmRequest: PhytoryInitConfirmRequest = {
    workspaceId: wsId,
    workspaceTitle,
    workspacePath,
    action: options.action,
    actionLabel,
    reason,
  };

  if (typeof options.requestConfirmation === 'function') {
    const confirmed = await options.requestConfirmation(confirmRequest);
    if (!confirmed) {
      return { ok: false, status: 'cancelled' };
    }
    try {
      const snapshot = await initWorkspaceFn(wsId);
      adoptSnapshotFn(wsId, snapshot);
      return {
        ok: true,
        status: 'initialized-confirmed',
        workspaceId: wsId,
        snapshot,
      };
    } catch (caught) {
      return {
        ok: false,
        status: 'error',
        error: caught instanceof Error ? caught.message : String(caught),
      };
    }
  }

  const resolution = await requestDialogConfirmation(confirmRequest, async () => {
    const snapshot = await initWorkspaceFn(wsId);
    adoptSnapshotFn(wsId, snapshot);
    return snapshot;
  });

  if (!resolution.confirmed) {
    return { ok: false, status: 'cancelled' };
  }
  return {
    ok: true,
    status: 'initialized-confirmed',
    workspaceId: wsId,
    snapshot: resolution.snapshot,
  };
}
