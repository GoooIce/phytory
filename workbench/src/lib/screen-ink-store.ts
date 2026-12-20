/**
 * Independent Screen Ink Overlay & Pending Snapshot Attachment Store
 * (ADR-0040 §4 / ADR-0041 / #313).
 *
 * Uses `useSyncExternalStore` with ZERO external `useWorkbench.setState` calls.
 * Receives composite Screen Ink snapshots captured by Electron Main over
 * `DesktopOverlaysBridge.onScreenInkEvent`, exposes removable pending attachments
 * for both Session Mode and Canvas Mode composers, and dispatches capture/clear/theme
 * updates back to Electron Main.
 */
import { useSyncExternalStore } from 'react';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
} from './host-environment-port.ts';
import { subscribePerceptionEmergencyStop } from './perception-emergency-stop.ts';
import type { WorkbenchLocale, WorkbenchTheme } from './settings.ts';

export type ScreenInkActiveMode = 'idle' | 'annotate' | 'capture';

export interface PendingScreenInkSnapshot {
  readonly kind: 'screen-ink-snapshot';
  readonly snapshotId: string;
  readonly source: string;
  readonly apps: readonly string[];
  readonly capturedAt: string;
  readonly displayId?: string;
  readonly scaleFactor?: number;
  readonly mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
  readonly strokeCount: number;
  readonly dataBase64: string;
  readonly keyframeId?: string;
}

export interface ScreenInkStoreSnapshot {
  readonly activeMode: ScreenInkActiveMode;
  readonly pendingSnapshots: readonly PendingScreenInkSnapshot[];
  readonly lastError: string | null;
  readonly lastNotice: string | null;
}

export interface ScreenInkStore {
  getSnapshot(): ScreenInkStoreSnapshot;
  subscribe(listener: () => void): () => void;
  startDesktopBridgeSubscription(env?: HostEnvironmentPort): () => void;
  startCapture(
    options?: {
      source?: string;
      theme?: WorkbenchTheme;
      locale?: WorkbenchLocale;
      sessionId?: string | null;
    },
    env?: HostEnvironmentPort,
  ): Promise<boolean>;
  clearOverlay(reason?: string, env?: HostEnvironmentPort): Promise<boolean>;
  commitActiveCaptureAndWait(
    options?: { timeoutMs?: number; reason?: string },
    env?: HostEnvironmentPort,
  ): Promise<boolean>;
  syncPresentation(
    options: { theme?: WorkbenchTheme; locale?: WorkbenchLocale },
    env?: HostEnvironmentPort,
  ): Promise<boolean>;
  addPendingSnapshot(snapshot: PendingScreenInkSnapshot): void;
  removePendingSnapshot(snapshotId: string): void;
  consumePendingSnapshots(): readonly PendingScreenInkSnapshot[];
  restorePendingSnapshots(snapshots: readonly PendingScreenInkSnapshot[]): void;
  clearPendingSnapshots(): void;
  dismissError(): void;
  reset(): void;
}

const MAX_PENDING_SNAPSHOTS = 4;
const ALLOWED_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function normalizePendingSnapshot(raw: unknown): PendingScreenInkSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const snapshotId = typeof rec.snapshotId === 'string' && rec.snapshotId.trim()
    ? rec.snapshotId.trim()
    : '';
  const dataBase64 = typeof rec.dataBase64 === 'string' && rec.dataBase64.trim()
    ? rec.dataBase64.trim()
    : '';
  if (!snapshotId || !dataBase64) return null;
  const rawMedia = typeof rec.mediaType === 'string' ? rec.mediaType.trim().toLowerCase() : 'image/png';
  const mediaType = (ALLOWED_MEDIA_TYPES.has(rawMedia) ? rawMedia : 'image/png') as PendingScreenInkSnapshot['mediaType'];
  const apps = Array.isArray(rec.apps)
    ? Object.freeze(rec.apps.filter((a): a is string => typeof a === 'string' && a.trim().length > 0).map((a) => a.trim()))
    : Object.freeze([]);
  return Object.freeze({
    kind: 'screen-ink-snapshot',
    snapshotId,
    source: typeof rec.source === 'string' && rec.source.trim() ? rec.source.trim() : 'user-capture',
    apps,
    capturedAt: typeof rec.capturedAt === 'string' && rec.capturedAt.trim()
      ? rec.capturedAt.trim()
      : new Date().toISOString(),
    ...(typeof rec.displayId === 'string' && rec.displayId.trim() ? { displayId: rec.displayId.trim() } : {}),
    ...(typeof rec.scaleFactor === 'number' && Number.isFinite(rec.scaleFactor) ? { scaleFactor: rec.scaleFactor } : {}),
    mediaType,
    width: typeof rec.width === 'number' && Number.isFinite(rec.width) ? Math.max(1, Math.trunc(rec.width)) : 1,
    height: typeof rec.height === 'number' && Number.isFinite(rec.height) ? Math.max(1, Math.trunc(rec.height)) : 1,
    bytes: typeof rec.bytes === 'number' && Number.isFinite(rec.bytes) ? Math.max(0, Math.trunc(rec.bytes)) : 0,
    strokeCount: typeof rec.strokeCount === 'number' && Number.isFinite(rec.strokeCount)
      ? Math.max(0, Math.trunc(rec.strokeCount))
      : 0,
    dataBase64,
    ...(typeof rec.keyframeId === 'string' && rec.keyframeId.trim() ? { keyframeId: rec.keyframeId.trim() } : {}),
  });
}

export function createScreenInkStore(): ScreenInkStore {
  const listeners = new Set<() => void>();

  const makeInitial = (): ScreenInkStoreSnapshot => Object.freeze({
    activeMode: 'idle',
    pendingSnapshots: Object.freeze([]),
    lastError: null,
    lastNotice: null,
  });

  let snapshot: ScreenInkStoreSnapshot = makeInitial();

  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* isolate subscriber errors */
      }
    }
  };

  const patch = (next: Partial<ScreenInkStoreSnapshot>) => {
    snapshot = Object.freeze({
      ...snapshot,
      ...next,
    });
    emit();
  };

  const addPendingSnapshot = (raw: PendingScreenInkSnapshot) => {
    const normalized = normalizePendingSnapshot(raw);
    if (!normalized) return;
    const deduped = snapshot.pendingSnapshots.filter((item) => item.snapshotId !== normalized.snapshotId);
    const nextList = [...deduped, normalized].slice(-MAX_PENDING_SNAPSHOTS);
    patch({
      activeMode: 'idle',
      pendingSnapshots: Object.freeze(nextList),
      lastError: null,
      lastNotice: null,
    });
  };

  const removePendingSnapshot = (snapshotId: string) => {
    const nextList = snapshot.pendingSnapshots.filter((item) => item.snapshotId !== snapshotId);
    if (nextList.length === snapshot.pendingSnapshots.length) return;
    patch({ pendingSnapshots: Object.freeze(nextList) });
  };

  const consumePendingSnapshots = (): readonly PendingScreenInkSnapshot[] => {
    const taken = snapshot.pendingSnapshots;
    if (taken.length === 0) return Object.freeze([]);
    patch({ pendingSnapshots: Object.freeze([]), lastError: null });
    return taken;
  };

  const restorePendingSnapshots = (items: readonly PendingScreenInkSnapshot[]) => {
    if (!Array.isArray(items) || items.length === 0) return;
    const merged = [...items, ...snapshot.pendingSnapshots];
    const seen = new Set<string>();
    const deduped: PendingScreenInkSnapshot[] = [];
    for (const item of merged) {
      const normalized = normalizePendingSnapshot(item);
      if (!normalized || seen.has(normalized.snapshotId)) continue;
      seen.add(normalized.snapshotId);
      deduped.push(normalized);
      if (deduped.length >= MAX_PENDING_SNAPSHOTS) break;
    }
    patch({ pendingSnapshots: Object.freeze(deduped) });
  };

  const clearPendingSnapshots = () => {
    if (snapshot.pendingSnapshots.length === 0) return;
    patch({ pendingSnapshots: Object.freeze([]) });
  };

  const handleDesktopEvent = (event: Record<string, unknown>) => {
    if (!event || typeof event !== 'object') return;
    const type = typeof event.type === 'string' ? event.type : '';
    if (type === 'snapshot-captured') {
      const normalized = normalizePendingSnapshot(event.snapshot);
      if (normalized) {
        addPendingSnapshot(normalized);
      }
      return;
    }
    if (type === 'snapshot-blocked') {
      const reason = typeof event.reason === 'string' && event.reason.trim()
        ? event.reason.trim()
        : 'read_policy_denied';
      patch({
        activeMode: 'idle',
        lastError: `Screen Ink snapshot blocked by ReadPolicyHook (${reason})`,
      });
      return;
    }
    if (type === 'cancelled') {
      patch({ activeMode: 'idle' });
      return;
    }
    if (type === 'state-changed') {
      const mode = event.mode === 'annotate' || event.mode === 'capture' ? event.mode : 'idle';
      patch({ activeMode: mode });
    }
  };

  const startDesktopBridgeSubscription = (env: HostEnvironmentPort = getDefaultHostEnvironmentPort()): (() => void) => {
    const cleanups: Array<() => void> = [];
    const overlays = env.getDesktopBridge()?.overlays;
    if (overlays && typeof overlays.onScreenInkEvent === 'function') {
      cleanups.push(
        overlays.onScreenInkEvent((event) => {
          handleDesktopEvent(event);
        }),
      );
    }
    cleanups.push(
      subscribePerceptionEmergencyStop(() => {
        if (snapshot.activeMode !== 'idle') {
          patch({ activeMode: 'idle' });
        }
      }),
    );
    return () => {
      for (const off of cleanups) {
        try {
          off();
        } catch {
          /* ignore cleanup errors */
        }
      }
    };
  };

  const startCapture = async (
    options: {
      source?: string;
      theme?: WorkbenchTheme;
      locale?: WorkbenchLocale;
      sessionId?: string | null;
    } = {},
    env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
  ): Promise<boolean> => {
    const overlays = env.getDesktopBridge()?.overlays;
    if (!overlays || typeof overlays.dispatchScreenInk !== 'function') {
      return false;
    }
    patch({ lastError: null });
    return Boolean(await overlays.dispatchScreenInk({
      action: 'start-capture',
      source: options.source ?? 'workbench',
      ...(options.theme ? { theme: options.theme } : {}),
      ...(options.locale ? { locale: options.locale } : {}),
      ...(options.sessionId ? { sessionId: options.sessionId } : {}),
    }));
  };

  const clearOverlay = async (
    reason = 'clear',
    env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
  ): Promise<boolean> => {
    const overlays = env.getDesktopBridge()?.overlays;
    if (!overlays || typeof overlays.dispatchScreenInk !== 'function') {
      return false;
    }
    patch({ activeMode: 'idle' });
    return Boolean(await overlays.dispatchScreenInk({ action: 'clear', reason }));
  };

  const commitActiveCaptureAndWait = async (
    options: { timeoutMs?: number; reason?: string } = {},
    env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
  ): Promise<boolean> => {
    if (snapshot.activeMode !== 'capture') {
      return false;
    }
    const overlays = env.getDesktopBridge()?.overlays;
    if (!overlays || typeof overlays.dispatchScreenInk !== 'function') {
      return false;
    }
    const timeoutMs = Math.max(50, Math.min(5_000, Math.trunc(options.timeoutMs ?? 1_500)));
    const beforeCount = snapshot.pendingSnapshots.length;
    const beforeLastId = snapshot.pendingSnapshots.at(-1)?.snapshotId ?? null;

    return new Promise<boolean>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let offListener: (() => void) | null = null;

      const finish = (committed: boolean) => {
        if (settled) return;
        settled = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        if (offListener) {
          offListener();
          offListener = null;
        }
        resolve(committed);
      };

      const checkState = () => {
        const cur = snapshot;
        const curLastId = cur.pendingSnapshots.at(-1)?.snapshotId ?? null;
        if (cur.pendingSnapshots.length > beforeCount || (curLastId !== null && curLastId !== beforeLastId)) {
          finish(true);
          return;
        }
        if (cur.activeMode !== 'capture') {
          finish(false);
        }
      };

      offListener = () => {
        listeners.delete(checkState);
      };
      listeners.add(checkState);

      timer = setTimeout(() => {
        finish(false);
      }, timeoutMs);
      (timer as { unref?: () => void }).unref?.();

      void Promise.resolve(
        overlays.dispatchScreenInk({
          action: 'commit-active-capture',
          reason: options.reason ?? 'voice-final',
        }),
      )
        .then((dispatched) => {
          if (!dispatched) {
            finish(false);
          } else {
            checkState();
          }
        })
        .catch(() => {
          finish(false);
        });
    });
  };

  const syncPresentation = async (
    options: { theme?: WorkbenchTheme; locale?: WorkbenchLocale },
    env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
  ): Promise<boolean> => {
    const overlays = env.getDesktopBridge()?.overlays;
    if (!overlays || typeof overlays.dispatchScreenInk !== 'function') {
      return false;
    }
    return Boolean(await overlays.dispatchScreenInk({
      action: 'sync-presentation',
      ...(options.theme ? { theme: options.theme } : {}),
      ...(options.locale ? { locale: options.locale } : {}),
    }));
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    startDesktopBridgeSubscription,
    startCapture,
    clearOverlay,
    commitActiveCaptureAndWait,
    syncPresentation,
    addPendingSnapshot,
    removePendingSnapshot,
    consumePendingSnapshots,
    restorePendingSnapshots,
    clearPendingSnapshots,
    dismissError() {
      if (snapshot.lastError !== null) {
        patch({ lastError: null });
      }
    },
    reset() {
      snapshot = makeInitial();
      emit();
    },
  };
}

export function shouldRestorePendingScreenInk(result: {
  readonly status: string;
  readonly submitResult?: { readonly status?: string } | null;
}): boolean {
  return result.status !== 'dispatched' || result.submitResult?.status === 'version-error';
}

export const screenInkStore: ScreenInkStore = createScreenInkStore();

export function useScreenInkSnapshot(store: ScreenInkStore = screenInkStore): ScreenInkStoreSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
