/**
 * Settings Domain Slice 3: Workspace Conventions Controller (ADR-0010 / ADR-0024).
 *
 * Manages local workspace list sync, bound workspace resolution, draft persistence
 * via `HostEnvironmentPort.runtime.storage`, generation-guarded async convention I/O,
 * and cross-view event synchronization via `HostEnvironmentPort.events`.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  readHostWorkspacesState,
  resolveCanvasWorkspaceBinding,
  type HostWorkspaceSummary,
} from '../canvas-workspace-selection.ts';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
  type StorageLike,
} from '../host-environment-port.ts';
import type { WorkbenchLocale } from '../settings.ts';
import {
  clearConventionDraft,
  readConventionDraft,
  readWorkspaceConvention,
  saveWorkspaceConvention,
  writeConventionDraft,
  type WorkspaceConvention,
} from '../workspace-conventions.ts';

export interface WorkspaceConventionsSnapshot {
  readonly workspaces: readonly HostWorkspaceSummary[];
  readonly boundWorkspaceId: string | undefined;
  readonly selectedWorkspaceId: string;
  readonly activeWorkspaceId: string;
  readonly text: string;
  readonly version: number | null;
  readonly loadedWorkspaceId: string | null;
  readonly ready: boolean;
  readonly busy: boolean;
  readonly error: string;
}

export interface WorkspaceConventionsController {
  getSnapshot(): WorkspaceConventionsSnapshot;
  subscribe(listener: () => void): () => void;
  start(): () => void;
  setProjectId(projectId: string | null): void;
  setLocale(locale: WorkbenchLocale): void;
  refreshWorkspaces(): void;
  selectWorkspace(workspaceId: string): void;
  updateText(nextText: string): void;
  save(): Promise<void>;
}

export interface WorkspaceConventionsControllerOptions {
  projectId: string | null;
  locale?: WorkbenchLocale;
  env?: HostEnvironmentPort;
  readConvention?: (workspaceId: string) => Promise<WorkspaceConvention | null>;
  saveConvention?: (workspaceId: string, text: string) => Promise<WorkspaceConvention>;
}

function safeReadDraft(storage: StorageLike | null, scope: string, workspaceId: string): string | null {
  if (!storage) return null;
  try {
    return readConventionDraft(storage, scope, workspaceId);
  } catch {
    return null;
  }
}

function safeWriteDraft(storage: StorageLike | null, scope: string, workspaceId: string, text: string): boolean {
  if (!storage) return false;
  try {
    writeConventionDraft(storage, scope, workspaceId, text);
    return true;
  } catch {
    return false;
  }
}

function safeClearDraft(storage: StorageLike | null, scope: string, workspaceId: string): void {
  if (!storage) return;
  try {
    clearConventionDraft(storage, scope, workspaceId);
  } catch {
    /* ignore storage errors */
  }
}

function resolvePreferredWorkspaceId(
  workspaces: readonly HostWorkspaceSummary[],
  boundWorkspaceId: string | undefined,
): string {
  if (workspaces.length === 0) return '';
  if (boundWorkspaceId && workspaces.some((ws) => ws.workspaceId === boundWorkspaceId)) {
    return boundWorkspaceId;
  }
  return workspaces[0]?.workspaceId ?? '';
}

function resolveActiveWorkspaceId(
  workspaces: readonly HostWorkspaceSummary[],
  selectedWorkspaceId: string,
  boundWorkspaceId: string | undefined,
): string {
  if (selectedWorkspaceId && workspaces.some((ws) => ws.workspaceId === selectedWorkspaceId)) {
    return selectedWorkspaceId;
  }
  return resolvePreferredWorkspaceId(workspaces, boundWorkspaceId);
}

export function createWorkspaceConventionsController(
  options: WorkspaceConventionsControllerOptions,
): WorkspaceConventionsController {
  const env = options.env ?? getDefaultHostEnvironmentPort();
  let currentLocale: WorkbenchLocale = options.locale ?? 'zh';
  const isEn = () => currentLocale === 'en';
  const readConvention = options.readConvention ?? readWorkspaceConvention;
  const saveConvention = options.saveConvention ?? saveWorkspaceConvention;
  const listeners = new Set<() => void>();

  let projectId = options.projectId;
  let started = false;
  let generation = 0;

  const draftScopeOf = () => (projectId && projectId.trim() ? projectId : 'global');
  const readWorkspacesList = (): readonly HostWorkspaceSummary[] => {
    const state = readHostWorkspacesState(env.runtime.materialsHost);
    return Object.freeze(state?.items ? [...state.items] : []);
  };
  const computeBoundId = (): string | undefined => (
    projectId ? resolveCanvasWorkspaceBinding(projectId, [], []).workspaceId : undefined
  );

  const initialWorkspaces = readWorkspacesList();
  const initialBound = computeBoundId();
  const initialActive = resolveActiveWorkspaceId(initialWorkspaces, '', initialBound);

  let snapshot: WorkspaceConventionsSnapshot = Object.freeze({
    workspaces: initialWorkspaces,
    boundWorkspaceId: initialBound,
    selectedWorkspaceId: '',
    activeWorkspaceId: initialActive,
    text: '',
    version: null,
    loadedWorkspaceId: null,
    ready: false,
    busy: false,
    error: '',
  });

  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* subscriber owns errors */
      }
    }
  };

  const setSnapshot = (next: WorkspaceConventionsSnapshot) => {
    snapshot = Object.freeze(next);
    emit();
  };

  const loadActiveConvention = () => {
    generation += 1;
    const currentGen = generation;
    const targetWorkspaceId = snapshot.activeWorkspaceId;
    const scope = draftScopeOf();

    setSnapshot({
      ...snapshot,
      loadedWorkspaceId: null,
      ready: false,
      text: '',
      version: null,
      error: '',
      busy: false,
    });

    if (!targetWorkspaceId) return;

    void readConvention(targetWorkspaceId)
      .then((value) => {
        if (currentGen !== generation) return;
        const draft = safeReadDraft(env.runtime.storage, scope, targetWorkspaceId);
        setSnapshot({
          ...snapshot,
          text: draft ?? value?.text ?? '',
          version: value?.version ?? null,
          loadedWorkspaceId: targetWorkspaceId,
          ready: snapshot.activeWorkspaceId === targetWorkspaceId,
          error: '',
        });
      })
      .catch((caught: unknown) => {
        if (currentGen !== generation) return;
        setSnapshot({
          ...snapshot,
          error: caught instanceof Error ? caught.message : String(caught),
        });
      });
  };

  const refreshWorkspaces = () => {
    try {
      const state = readHostWorkspacesState(env.runtime.materialsHost);
      const nextWorkspaces = state ? Object.freeze([...state.items]) : snapshot.workspaces;
      const nextBound = computeBoundId();
      const prevActive = snapshot.activeWorkspaceId;
      const nextActive = resolveActiveWorkspaceId(nextWorkspaces, snapshot.selectedWorkspaceId, nextBound);
      setSnapshot({
        ...snapshot,
        workspaces: nextWorkspaces,
        boundWorkspaceId: nextBound,
        activeWorkspaceId: nextActive,
        ready: Boolean(nextActive) && snapshot.loadedWorkspaceId === nextActive,
        error: state ? '' : snapshot.error,
      });
      if (started && nextActive !== prevActive) {
        loadActiveConvention();
      }
    } catch (caught: unknown) {
      setSnapshot({
        ...snapshot,
        error: caught instanceof Error ? caught.message : String(caught),
      });
    }
  };

  const setProjectId = (nextProjectId: string | null) => {
    if (nextProjectId === projectId) return;
    projectId = nextProjectId;
    const nextBound = computeBoundId();
    const nextActive = resolveActiveWorkspaceId(snapshot.workspaces, snapshot.selectedWorkspaceId, nextBound);
    setSnapshot({
      ...snapshot,
      boundWorkspaceId: nextBound,
      activeWorkspaceId: nextActive,
      ready: Boolean(nextActive) && snapshot.loadedWorkspaceId === nextActive,
    });
    if (started) {
      loadActiveConvention();
    }
  };

  const selectWorkspace = (workspaceId: string) => {
    const prevActive = snapshot.activeWorkspaceId;
    const nextActive = resolveActiveWorkspaceId(snapshot.workspaces, workspaceId, snapshot.boundWorkspaceId);
    setSnapshot({
      ...snapshot,
      selectedWorkspaceId: workspaceId,
      activeWorkspaceId: nextActive,
      ready: Boolean(nextActive) && snapshot.loadedWorkspaceId === nextActive,
    });
    if (started && nextActive !== prevActive) {
      loadActiveConvention();
    }
  };

  const updateText = (nextText: string) => {
    const ok = snapshot.activeWorkspaceId
      ? safeWriteDraft(env.runtime.storage, draftScopeOf(), snapshot.activeWorkspaceId, nextText)
      : false;
    setSnapshot({
      ...snapshot,
      text: nextText,
      error: ok
        ? ''
        : (isEn()
            ? 'Draft could not be saved in this browser. Save conventions before leaving.'
            : '草稿无法保存在本浏览器，请先保存约定再离开'),
    });
  };

  const save = async (): Promise<void> => {
    if (!snapshot.ready || snapshot.busy || !snapshot.activeWorkspaceId) return;
    const currentGen = generation;
    const targetWorkspaceId = snapshot.activeWorkspaceId;
    const draftText = snapshot.text;
    const scope = draftScopeOf();

    setSnapshot({ ...snapshot, busy: true });
    try {
      const result = await saveConvention(targetWorkspaceId, draftText);
      if (currentGen !== generation) return;
      safeClearDraft(env.runtime.storage, scope, targetWorkspaceId);
      setSnapshot({
        ...snapshot,
        version: result.version,
        error: '',
        busy: false,
      });
      env.events.emitWorkspaceConventionSaved({
        workspaceId: targetWorkspaceId,
        version: result.version,
        source: 'settings',
      });
    } catch (caught: unknown) {
      if (currentGen === generation) {
        setSnapshot({
          ...snapshot,
          busy: false,
          error: caught instanceof Error ? caught.message : String(caught),
        });
      }
    }
  };

  const start = (): (() => void) => {
    started = true;
    refreshWorkspaces();
    loadActiveConvention();

    const unsubHost = env.runtime.materialsHost.subscribeWorkspaces(() => {
      refreshWorkspaces();
    });
    const onBindingChanged = () => {
      refreshWorkspaces();
    };
    const offBound = env.events.onWorkspaceBound(onBindingChanged);
    const offDefault = env.events.onDefaultWorkspaceChanged(onBindingChanged);
    const offSaved = env.events.onWorkspaceConventionSaved((detail) => {
      if (detail.source !== 'settings') {
        loadActiveConvention();
      }
    });

    return () => {
      started = false;
      generation += 1;
      unsubHost?.();
      offBound();
      offDefault();
      offSaved();
    };
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start,
    setProjectId,
    setLocale(nextLocale) {
      currentLocale = nextLocale;
    },
    refreshWorkspaces,
    selectWorkspace,
    updateText,
    save,
  };
}

export function useWorkspaceConventionsController(input: {
  projectId: string | null;
  locale?: WorkbenchLocale;
  env?: HostEnvironmentPort;
}): {
  snapshot: WorkspaceConventionsSnapshot;
  controller: WorkspaceConventionsController;
} {
  const env = input.env ?? getDefaultHostEnvironmentPort();
  const locale = input.locale ?? 'zh';
  const controller = useMemo(
    () => createWorkspaceConventionsController({ projectId: input.projectId, env }),
    // Re-create only on env change; projectId/locale updates flow via setters
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [env],
  );
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  useEffect(() => {
    controller.setLocale(locale);
  }, [controller, locale]);
  useEffect(() => {
    controller.setProjectId(input.projectId);
  }, [controller, input.projectId]);
  useEffect(() => controller.start(), [controller]);
  return { snapshot, controller };
}
