/**
 * Controlled Computer Use (CUA) Activity & Grant Store (ADR-0040 §4 / #311).
 *
 * Standalone `useSyncExternalStore`-compatible external store (zero `useWorkbench.setState`
 * calls) bridging `window.__dshThoughtDagHost?.cua` and `/thoughtdag/api/cua/*`.
 * Permanently clamps `blockSystemInput: true` and `systemInputWritable: false` and never
 * exposes any interface to unlock physical mouse/keyboard takeover.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { DESKTOP_CUA_BLOCK_SYSTEM_INPUT } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
} from './host-environment-port.ts';
import type {
  HostCuaActiveApp,
  HostCuaApplicationGrant,
  HostCuaBridge,
  HostCuaBridgeSnapshot,
  HostCuaPendingApproval,
  HostCuaSystemPermissionState,
  ThoughtDagHost,
} from './host-bridge.ts';
import type { WorkbenchLocale } from './settings.ts';

export type {
  HostCuaActiveApp as CuaActiveAppEntry,
  HostCuaApplicationGrant as CuaApplicationGrantEntry,
  HostCuaPendingApproval as CuaPendingApprovalEntry,
  HostCuaSystemPermissionState as CuaSystemPermissionStatus,
};

export interface CuaActivitySnapshot {
  readonly available: boolean;
  readonly blockSystemInput: true;
  readonly systemInputWritable: false;
  readonly activeApps: readonly HostCuaActiveApp[];
  readonly pendingApprovals: readonly HostCuaPendingApproval[];
  readonly allowedApps: readonly HostCuaApplicationGrant[];
  readonly blockedApps: readonly HostCuaApplicationGrant[];
  readonly persistentAvailable: boolean;
  readonly systemStatus: HostCuaSystemPermissionState | null;
  readonly loading: boolean;
  readonly revoking: boolean;
  readonly error: string | null;
}

export interface CuaRevokeResult {
  readonly ok: boolean;
  readonly revokedIds: readonly string[];
  readonly failedIds: readonly string[];
}

export interface CuaActivityStoreOptions {
  getHostCuaBridge?: () => HostCuaBridge | null;
  fetchImpl?: typeof fetch | null;
}

export interface CuaActivityStore {
  getSnapshot(): CuaActivitySnapshot;
  subscribe(listener: () => void): () => void;
  start(): () => void;
  refresh(): Promise<CuaActivitySnapshot>;
  revokeApp(appId: string): Promise<CuaRevokeResult>;
  revokeAllApps(): Promise<CuaRevokeResult>;
  openSystemPermissionSettings(
    permission: 'accessibility' | 'screenRecording',
    locale?: WorkbenchLocale,
  ): Promise<boolean>;
  requestSystemPermission(
    permission: 'accessibility' | 'screenRecording',
    locale?: WorkbenchLocale,
  ): Promise<HostCuaSystemPermissionState | null>;
  watchSessionApps(sessionId: string): () => void;
  seedSnapshot(patch: Partial<Omit<CuaActivitySnapshot, 'blockSystemInput' | 'systemInputWritable'>>): void;
  reset(): void;
}

const EMPTY_ACTIVE_APPS: readonly HostCuaActiveApp[] = Object.freeze([]);
const EMPTY_PENDING_APPROVALS: readonly HostCuaPendingApproval[] = Object.freeze([]);
const EMPTY_GRANTS: readonly HostCuaApplicationGrant[] = Object.freeze([]);

export function createEmptyCuaActivitySnapshot(): CuaActivitySnapshot {
  return Object.freeze({
    available: false,
    blockSystemInput: DESKTOP_CUA_BLOCK_SYSTEM_INPUT,
    systemInputWritable: false,
    activeApps: EMPTY_ACTIVE_APPS,
    pendingApprovals: EMPTY_PENDING_APPROVALS,
    allowedApps: EMPTY_GRANTS,
    blockedApps: EMPTY_GRANTS,
    persistentAvailable: false,
    systemStatus: null,
    loading: false,
    revoking: false,
    error: null,
  });
}

function readDefaultHostCuaBridge(): HostCuaBridge | null {
  if (typeof window === 'undefined') return null;
  const host = (window as unknown as { __dshThoughtDagHost?: ThoughtDagHost }).__dshThoughtDagHost;
  return host?.cua ?? null;
}

function readDefaultFetch(): typeof fetch | null {
  return typeof fetch === 'function' ? fetch : null;
}

function normalizeGrantList(raw: unknown): readonly HostCuaApplicationGrant[] {
  if (!Array.isArray(raw)) return EMPTY_GRANTS;
  const out: HostCuaApplicationGrant[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    if (!id || !name) continue;
    out.push(Object.freeze({
      id,
      name,
      ...(typeof rec.executablePath === 'string' && rec.executablePath.trim()
        ? { executablePath: rec.executablePath.trim() }
        : {}),
      ...(typeof rec.iconPath === 'string' && rec.iconPath.trim()
        ? { iconPath: rec.iconPath.trim() }
        : {}),
    }));
  }
  return Object.freeze(out);
}

function normalizeActiveApps(raw: unknown): readonly HostCuaActiveApp[] {
  if (!Array.isArray(raw)) return EMPTY_ACTIVE_APPS;
  const out: HostCuaActiveApp[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const sessionId = typeof rec.sessionId === 'string' ? rec.sessionId.trim() : '';
    const appId = typeof rec.appId === 'string' ? rec.appId.trim() : '';
    const appName = typeof rec.appName === 'string' ? rec.appName.trim() : '';
    if (!sessionId || !appId || !appName) continue;
    const status = rec.status === 'running' || rec.status === 'done' ? rec.status : 'inactive';
    out.push(Object.freeze({
      sessionId,
      appId,
      appName,
      status,
      ...(typeof rec.method === 'string' ? { method: rec.method } : {}),
      ...(typeof rec.windowId === 'string' ? { windowId: rec.windowId } : {}),
      lastUsedAt: typeof rec.lastUsedAt === 'number' && Number.isFinite(rec.lastUsedAt) ? rec.lastUsedAt : 0,
      ...(typeof rec.originWorkspaceId === 'string' || rec.originWorkspaceId === null
        ? { originWorkspaceId: rec.originWorkspaceId as string | null }
        : {}),
    }));
  }
  return Object.freeze(out);
}

function normalizePendingApprovals(raw: unknown): readonly HostCuaPendingApproval[] {
  if (!Array.isArray(raw)) return EMPTY_PENDING_APPROVALS;
  const out: HostCuaPendingApproval[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const key = typeof rec.key === 'string' ? rec.key.trim() : '';
    const sessionId = typeof rec.sessionId === 'string' ? rec.sessionId.trim() : '';
    if (!key || !sessionId) continue;
    const approvalType = rec.approvalType === 'cua-system-input'
      ? 'cua-system-input'
      : (rec.approvalType === 'cua-app-access' ? 'cua-app-access' : 'cua-approval');
    out.push(Object.freeze({
      key,
      kind: rec.kind === 'question' ? 'question' : 'approval',
      approvalType,
      sessionId,
      appName: typeof rec.appName === 'string' && rec.appName.trim() ? rec.appName.trim() : null,
      toolName: typeof rec.toolName === 'string' && rec.toolName.trim() ? rec.toolName.trim() : approvalType,
      callId: typeof rec.callId === 'string' ? rec.callId : null,
      reason: typeof rec.reason === 'string' && rec.reason.trim() ? rec.reason.trim() : null,
      createdAt: typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : 0,
      ...(typeof rec.originWorkspaceId === 'string' || rec.originWorkspaceId === null
        ? { originWorkspaceId: rec.originWorkspaceId as string | null }
        : {}),
    }));
  }
  return Object.freeze(out);
}

function clampCuaSnapshot(
  raw: Partial<HostCuaBridgeSnapshot> | null | undefined,
  extra: { revoking?: boolean; error?: string | null; loading?: boolean } = {},
): CuaActivitySnapshot {
  return Object.freeze({
    available: Boolean(raw?.available),
    // Permanently hard-locked read-only policy regardless of upstream payload (ADR-0040 §1)
    blockSystemInput: DESKTOP_CUA_BLOCK_SYSTEM_INPUT,
    systemInputWritable: false,
    activeApps: normalizeActiveApps(raw?.activeApps),
    pendingApprovals: normalizePendingApprovals(raw?.pendingApprovals),
    allowedApps: normalizeGrantList(raw?.allowedApps),
    blockedApps: normalizeGrantList(raw?.blockedApps),
    persistentAvailable: Boolean(raw?.persistentAvailable),
    systemStatus: raw?.systemStatus ?? null,
    loading: extra.loading ?? Boolean(raw?.loading),
    revoking: extra.revoking ?? false,
    error: extra.error !== undefined ? extra.error : (typeof raw?.error === 'string' ? raw.error : null),
  });
}

export function createCuaActivityStore(options: CuaActivityStoreOptions = {}): CuaActivityStore {
  const getHostCua = options.getHostCuaBridge ?? readDefaultHostCuaBridge;
  const getFetch = () => (options.fetchImpl !== undefined ? options.fetchImpl : readDefaultFetch());
  const listeners = new Set<() => void>();
  let snapshot: CuaActivitySnapshot = createEmptyCuaActivitySnapshot();
  let bridgeSub: (() => void) | null = null;
  let boundBridge: HostCuaBridge | null = null;
  let startedCount = 0;

  const emit = () => {
    for (const listener of [...listeners]) {
      try { listener(); } catch { /* subscriber owns errors */ }
    }
  };

  const setSnapshot = (next: CuaActivitySnapshot) => {
    snapshot = next;
    emit();
  };

  const syncFromHostBridge = () => {
    const bridge = getHostCua();
    if (!bridge) return;
    setSnapshot(clampCuaSnapshot(bridge.getSnapshot(), { revoking: snapshot.revoking }));
  };

  const ensureBridgeBound = () => {
    const bridge = getHostCua();
    if (bridge === boundBridge) return;
    try { bridgeSub?.(); } catch { /* ignore */ }
    bridgeSub = null;
    boundBridge = bridge;
    if (bridge && typeof bridge.subscribe === 'function') {
      bridgeSub = bridge.subscribe(() => {
        syncFromHostBridge();
      });
      syncFromHostBridge();
    }
  };

  const refresh = async (): Promise<CuaActivitySnapshot> => {
    ensureBridgeBound();
    const bridge = getHostCua();
    if (bridge && typeof bridge.refresh === 'function') {
      setSnapshot(Object.freeze({ ...snapshot, loading: true, error: null }));
      try {
        const refreshed = await bridge.refresh();
        const latest = typeof bridge.getSnapshot === 'function' ? bridge.getSnapshot() : refreshed;
        const clamped = clampCuaSnapshot(latest ?? refreshed, { loading: false, revoking: snapshot.revoking });
        setSnapshot(clamped);
        return clamped;
      } catch (error) {
        const failed = Object.freeze({
          ...snapshot,
          loading: false,
          error: error instanceof Error ? error.message : String(error),
        });
        setSnapshot(failed);
        return failed;
      }
    }

    const fetchImpl = getFetch();
    if (typeof fetchImpl !== 'function') {
      return snapshot;
    }

    setSnapshot(Object.freeze({ ...snapshot, loading: true, error: null }));
    try {
      const res = await fetchImpl('/thoughtdag/api/cua/status', { method: 'GET' });
      if (!res.ok) {
        const failed = Object.freeze({ ...snapshot, loading: false });
        setSnapshot(failed);
        return failed;
      }
      const data = await res.json() as Record<string, unknown>;
      const appsObj = (data.applications && typeof data.applications === 'object'
        ? data.applications
        : {}) as Record<string, unknown>;
      const clamped = clampCuaSnapshot({
        available: Boolean(data.available),
        activeApps: data.activeApps as HostCuaActiveApp[],
        pendingApprovals: snapshot.pendingApprovals,
        allowedApps: appsObj.allowedApps as HostCuaApplicationGrant[],
        blockedApps: appsObj.blockedApps as HostCuaApplicationGrant[],
        persistentAvailable: Boolean(appsObj.persistentAvailable),
        systemStatus: (data.systemStatus as HostCuaSystemPermissionState | null) ?? null,
      }, { loading: false, revoking: snapshot.revoking, error: null });
      setSnapshot(clamped);
      return clamped;
    } catch (error) {
      const failed = Object.freeze({
        ...snapshot,
        loading: false,
        error: error instanceof Error ? error.message : String(error),
      });
      setSnapshot(failed);
      return failed;
    }
  };

  const revokeApp = async (appId: string): Promise<CuaRevokeResult> => {
    const id = appId.trim();
    if (!id) return { ok: false, revokedIds: [], failedIds: [] };
    setSnapshot(Object.freeze({ ...snapshot, revoking: true, error: null }));
    try {
      const bridge = getHostCua();
      if (bridge && typeof bridge.revoke === 'function') {
        const res = await bridge.revoke(id);
        const nextSnap = clampCuaSnapshot(bridge.getSnapshot(), { revoking: false });
        setSnapshot(nextSnap);
        return { ok: Boolean(res?.ok), revokedIds: res?.revokedIds ?? [id], failedIds: [] };
      }
      const fetchImpl = getFetch();
      if (typeof fetchImpl === 'function') {
        const res = await fetchImpl('/thoughtdag/api/cua/revoke', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ appId: id }),
        });
        if (!res.ok) throw new Error(`revoke failed (${res.status})`);
      }
      setSnapshot(Object.freeze({
        ...snapshot,
        revoking: false,
        allowedApps: Object.freeze(snapshot.allowedApps.filter((a) => a.id !== id)),
        activeApps: Object.freeze(
          snapshot.activeApps.map((a) => (a.appId === id ? Object.freeze({ ...a, status: 'inactive' as const }) : a)),
        ),
      }));
      return { ok: true, revokedIds: [id], failedIds: [] };
    } catch (error) {
      setSnapshot(Object.freeze({
        ...snapshot,
        revoking: false,
        error: error instanceof Error ? error.message : String(error),
      }));
      return { ok: false, revokedIds: [], failedIds: [id] };
    }
  };

  const revokeAllApps = async (): Promise<CuaRevokeResult> => {
    setSnapshot(Object.freeze({ ...snapshot, revoking: true, error: null }));
    try {
      const bridge = getHostCua();
      if (bridge && typeof bridge.revokeAll === 'function') {
        const res = await bridge.revokeAll();
        const nextSnap = clampCuaSnapshot(bridge.getSnapshot(), { revoking: false });
        setSnapshot(nextSnap);
        return {
          ok: Boolean(res?.ok),
          revokedIds: res?.revokedIds ?? [],
          failedIds: res?.failedIds ?? [],
        };
      }
      const prevIds = [...new Set([
        ...snapshot.allowedApps.map((a) => a.id),
        ...snapshot.activeApps.filter((a) => a.status !== 'inactive').map((a) => a.appId),
      ])];
      const fetchImpl = getFetch();
      let revokedIds = prevIds;
      let failedIds: string[] = [];
      if (typeof fetchImpl === 'function') {
        const res = await fetchImpl('/thoughtdag/api/cua/revoke', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ all: true }),
        });
        if (res.ok) {
          const data = await res.json() as { revokedIds?: string[]; failedIds?: string[] };
          if (Array.isArray(data.revokedIds)) revokedIds = data.revokedIds;
          if (Array.isArray(data.failedIds)) failedIds = data.failedIds;
        }
      }
      setSnapshot(Object.freeze({
        ...snapshot,
        revoking: false,
        allowedApps: EMPTY_GRANTS,
        activeApps: Object.freeze(
          snapshot.activeApps.map((a) => Object.freeze({ ...a, status: 'inactive' as const })),
        ),
      }));
      return { ok: failedIds.length === 0, revokedIds, failedIds };
    } catch (error) {
      setSnapshot(Object.freeze({
        ...snapshot,
        revoking: false,
        error: error instanceof Error ? error.message : String(error),
      }));
      return { ok: false, revokedIds: [], failedIds: [] };
    }
  };

  const openSystemPermissionSettings = async (
    permission: 'accessibility' | 'screenRecording',
    locale: WorkbenchLocale = 'zh',
  ): Promise<boolean> => {
    const bridge = getHostCua();
    if (bridge && typeof bridge.openSettings === 'function') {
      return Boolean(await bridge.openSettings(permission, locale));
    }
    const fetchImpl = getFetch();
    if (typeof fetchImpl === 'function') {
      try {
        const res = await fetchImpl('/thoughtdag/api/cua/open-settings', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ permission, locale }),
        });
        return res.ok;
      } catch {
        return false;
      }
    }
    return false;
  };

  const requestSystemPermission = async (
    permission: 'accessibility' | 'screenRecording',
    locale: WorkbenchLocale = 'zh',
  ): Promise<HostCuaSystemPermissionState | null> => {
    const bridge = getHostCua();
    if (bridge && typeof bridge.requestPermission === 'function') {
      const next = await bridge.requestPermission(permission, locale);
      syncFromHostBridge();
      return next;
    }
    const fetchImpl = getFetch();
    if (typeof fetchImpl === 'function') {
      try {
        const res = await fetchImpl('/thoughtdag/api/cua/request-permission', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ permission, locale }),
        });
        if (res.ok) {
          const data = await res.json() as { systemStatus?: HostCuaSystemPermissionState | null };
          const next = data.systemStatus ?? null;
          setSnapshot(Object.freeze({ ...snapshot, systemStatus: next }));
          return next;
        }
      } catch {
        return null;
      }
    }
    return null;
  };

  const watchSessionApps = (sessionId: string): (() => void) => {
    ensureBridgeBound();
    const bridge = getHostCua();
    if (bridge && typeof bridge.watchSessionApps === 'function') {
      return bridge.watchSessionApps(sessionId);
    }
    return () => {};
  };

  const start = (): (() => void) => {
    startedCount += 1;
    ensureBridgeBound();
    return () => {
      startedCount = Math.max(0, startedCount - 1);
      if (startedCount === 0 && bridgeSub) {
        try { bridgeSub(); } catch { /* ignore */ }
        bridgeSub = null;
        boundBridge = null;
      }
    };
  };

  const seedSnapshot = (
    patch: Partial<Omit<CuaActivitySnapshot, 'blockSystemInput' | 'systemInputWritable'>>,
  ): void => {
    setSnapshot(clampCuaSnapshot({
      available: patch.available ?? snapshot.available,
      activeApps: patch.activeApps ?? snapshot.activeApps,
      pendingApprovals: patch.pendingApprovals ?? snapshot.pendingApprovals,
      allowedApps: patch.allowedApps ?? snapshot.allowedApps,
      blockedApps: patch.blockedApps ?? snapshot.blockedApps,
      persistentAvailable: patch.persistentAvailable ?? snapshot.persistentAvailable,
      systemStatus: patch.systemStatus !== undefined ? patch.systemStatus : snapshot.systemStatus,
      loading: patch.loading ?? snapshot.loading,
      error: patch.error !== undefined ? patch.error : snapshot.error,
    }, { revoking: patch.revoking ?? snapshot.revoking }));
  };

  const reset = (): void => {
    try { bridgeSub?.(); } catch { /* ignore */ }
    bridgeSub = null;
    boundBridge = null;
    startedCount = 0;
    setSnapshot(createEmptyCuaActivitySnapshot());
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start,
    refresh,
    revokeApp,
    revokeAllApps,
    openSystemPermissionSettings,
    requestSystemPermission,
    watchSessionApps,
    seedSnapshot,
    reset,
  };
}

export const cuaActivityStore = createCuaActivityStore();

export function useCuaActivitySnapshot(
  store: CuaActivityStore = cuaActivityStore,
  options: { autoStart?: boolean } = {},
): CuaActivitySnapshot {
  const autoStart = options.autoStart !== false;
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  useEffect(() => {
    if (!autoStart) return undefined;
    return store.start();
  }, [store, autoStart]);
  return snapshot;
}

export interface CuaWorkbenchWatcher {
  start(): () => void;
  syncSessions(sessionIds: Iterable<string | null | undefined>): void;
}

/**
 * Coordinates `cuaActivityStore.refresh()` and `watchSessionApps(sid)` at the
 * main workbench root whenever Controlled Computer Use (CUA) is enabled so
 * top-bar `unified-agent-activity.ts` and emergency stop see live `activeApps`.
 */
export function createCuaWorkbenchWatcher({
  env = getDefaultHostEnvironmentPort(),
  cuaStore = cuaActivityStore,
}: {
  env?: HostEnvironmentPort;
  cuaStore?: CuaActivityStore;
} = {}): CuaWorkbenchWatcher {
  let active = false;
  let cuaEnabled = false;
  let desiredSessions = new Set<string>();
  const activeWatchers = new Map<string, () => void>();
  let stopStore: (() => void) | null = null;
  let stopCapSub: (() => void) | null = null;

  const disposeAllWatchers = () => {
    for (const stop of activeWatchers.values()) {
      try { stop(); } catch { /* ignore */ }
    }
    activeWatchers.clear();
  };

  const reconcileWatchers = () => {
    if (!active || !cuaEnabled) {
      disposeAllWatchers();
      return;
    }
    for (const [sid, stop] of [...activeWatchers.entries()]) {
      if (!desiredSessions.has(sid)) {
        activeWatchers.delete(sid);
        try { stop(); } catch { /* ignore */ }
      }
    }
    for (const sid of desiredSessions) {
      if (!activeWatchers.has(sid)) {
        activeWatchers.set(sid, cuaStore.watchSessionApps(sid));
      }
    }
  };

  const applyCuaEnabled = (nextEnabled: boolean) => {
    const changed = nextEnabled !== cuaEnabled;
    cuaEnabled = nextEnabled;
    if (!active) return;
    reconcileWatchers();
    if (cuaEnabled && changed) {
      void cuaStore.refresh();
    }
  };

  return {
    start() {
      if (active) return () => {};
      active = true;
      stopStore = cuaStore.start();
      const capBridge = env.getDesktopBridge()?.capabilities;
      if (capBridge && typeof capBridge.get === 'function') {
        void capBridge.get()
          .then((snap) => {
            if (!active || !snap) return;
            applyCuaEnabled(Boolean(snap.effective?.cuaEnabled));
          })
          .catch(() => {});
        if (typeof capBridge.onChange === 'function') {
          stopCapSub = capBridge.onChange((next) => {
            if (!active || !next) return;
            applyCuaEnabled(Boolean(next.effective?.cuaEnabled));
          });
        }
      } else if (cuaStore.getSnapshot().available) {
        applyCuaEnabled(true);
      }

      return () => {
        active = false;
        cuaEnabled = false;
        disposeAllWatchers();
        try { stopCapSub?.(); } catch { /* ignore */ }
        stopCapSub = null;
        try { stopStore?.(); } catch { /* ignore */ }
        stopStore = null;
      };
    },
    syncSessions(sessionIds) {
      const next = new Set<string>();
      for (const raw of sessionIds) {
        if (typeof raw === 'string' && raw.trim()) {
          next.add(raw.trim());
        }
      }
      desiredSessions = next;
      reconcileWatchers();
    },
  };
}

export function useCuaWorkbenchSync(
  sessionIds: readonly (string | null | undefined)[],
  options: { env?: HostEnvironmentPort; cuaStore?: CuaActivityStore } = {},
): void {
  const watcherRef = useRef<CuaWorkbenchWatcher | null>(null);
  const env = options.env;
  const cuaStore = options.cuaStore;

  useEffect(() => {
    const watcher = createCuaWorkbenchWatcher({ env, cuaStore });
    watcherRef.current = watcher;
    const stop = watcher.start();
    return () => {
      watcherRef.current = null;
      stop();
    };
  }, [env, cuaStore]);

  const sessionKey = [...new Set(
    sessionIds.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim()),
  )].sort().join('\0');

  useEffect(() => {
    watcherRef.current?.syncSessions(sessionKey ? sessionKey.split('\0') : []);
  }, [sessionKey]);
}
