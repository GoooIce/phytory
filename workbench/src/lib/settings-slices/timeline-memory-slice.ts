/**
 * Desktop Timeline Memory Settings Slice (ADR-0040 §3 / ADR-0041).
 *
 * Manages application whitelist, retention days & hard storage cap, live storage
 * statistics, selectable apps catalog, and targeted/full cleanup over
 * `HostEnvironmentPort` (`desktop.capabilities` + `/thoughtdag/api/timeline-memory/*`)
 * without adding any external `useWorkbench.setState` calls.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  DEFAULT_TIMELINE_MAX_BYTES,
  DEFAULT_TIMELINE_RETENTION_DAYS,
  MAX_TIMELINE_MAX_BYTES,
  MAX_TIMELINE_RETENTION_DAYS,
  MIN_TIMELINE_MAX_BYTES,
  MIN_TIMELINE_RETENTION_DAYS,
  type TimelineMemoryStatusSnapshot,
  type TimelineSelectableApp,
} from '../../../../packages/workbench-protocols/src/timeline-memory-contract.mjs';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
} from '../host-environment-port.ts';
import type { WorkbenchLocale } from '../settings.ts';

export type { TimelineMemoryStatusSnapshot, TimelineSelectableApp };

const TIMELINE_API_BASE = '/thoughtdag/api/timeline-memory';

export interface TimelineMemorySliceSnapshot {
  readonly loading: boolean;
  readonly saving: boolean;
  readonly clearing: boolean;
  readonly error: string | null;
  readonly notice: string | null;
  readonly status: TimelineMemoryStatusSnapshot;
  readonly selectableApps: readonly TimelineSelectableApp[];
}

export interface TimelineMemoryController {
  getSnapshot(): TimelineMemorySliceSnapshot;
  subscribe(listener: () => void): () => void;
  start(): () => void;
  refresh(): Promise<void>;
  addWhitelistApp(appName: string): Promise<void>;
  removeWhitelistApp(appName: string): Promise<void>;
  updateQuota(input: { retentionDays?: number; maxBytes?: number }): Promise<void>;
  clearByApp(appName: string): Promise<void>;
  clearByTimeRange(input: { startTime?: string; endTime?: string }): Promise<void>;
  clearAll(): Promise<void>;
  setLocale(locale: WorkbenchLocale): void;
}

export function formatTimelineBytes(rawBytes: number): string {
  const bytes = Number.isFinite(rawBytes) && rawBytes > 0 ? rawBytes : 0;
  if (bytes === 0) return '0 B';
  const KB = 1024;
  const MB = KB * 1024;
  const GB = MB * 1024;
  if (bytes < KB) return `${Math.round(bytes)} B`;
  if (bytes < MB) {
    const val = bytes / KB;
    return Number.isInteger(val) ? `${val} KB` : `${val.toFixed(1)} KB`;
  }
  if (bytes < GB) {
    const val = bytes / MB;
    return Number.isInteger(val) ? `${val} MB` : `${val.toFixed(1)} MB`;
  }
  return `${(bytes / GB).toFixed(1)} GB`;
}

export function createDefaultTimelineMemoryStatus(): TimelineMemoryStatusSnapshot {
  return Object.freeze({
    enabled: false,
    paused: false,
    capturing: false,
    timelineMemoryDirConfigured: false,
    platform: 'unknown',
    whitelist: Object.freeze([]),
    retentionDays: DEFAULT_TIMELINE_RETENTION_DAYS,
    maxBytes: DEFAULT_TIMELINE_MAX_BYTES,
    stats: Object.freeze({
      entryCount: 0,
      keyframeCount: 0,
      dbBytes: 0,
      keyframeBytes: 0,
      totalBytes: 0,
      retentionDays: DEFAULT_TIMELINE_RETENTION_DAYS,
      maxBytes: DEFAULT_TIMELINE_MAX_BYTES,
      oldestCapturedAt: null,
      newestCapturedAt: null,
      apps: Object.freeze([]),
    }),
  });
}

function clampRetentionDays(raw: number): number {
  const n = Math.trunc(raw);
  if (!Number.isFinite(n)) return DEFAULT_TIMELINE_RETENTION_DAYS;
  return Math.max(MIN_TIMELINE_RETENTION_DAYS, Math.min(MAX_TIMELINE_RETENTION_DAYS, n));
}

function clampMaxBytes(raw: number): number {
  const n = Math.trunc(raw);
  if (!Number.isFinite(n)) return DEFAULT_TIMELINE_MAX_BYTES;
  return Math.max(MIN_TIMELINE_MAX_BYTES, Math.min(MAX_TIMELINE_MAX_BYTES, n));
}

export function createTimelineMemoryController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
  options: {
    loadOnStart?: boolean;
    initialStatus?: TimelineMemoryStatusSnapshot;
    initialSelectableApps?: readonly TimelineSelectableApp[];
    locale?: WorkbenchLocale;
  } = {},
): TimelineMemoryController {
  const loadOnStart = options.loadOnStart !== false;
  let currentLocale: WorkbenchLocale = options.locale ?? 'zh';
  const isEn = () => currentLocale === 'en';
  const listeners = new Set<() => void>();
  let mounted = true;

  let snapshot: TimelineMemorySliceSnapshot = Object.freeze({
    loading: false,
    saving: false,
    clearing: false,
    error: null,
    notice: null,
    status: options.initialStatus ?? createDefaultTimelineMemoryStatus(),
    selectableApps: Object.freeze([...(options.initialSelectableApps ?? [])]),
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

  const patchSnapshot = (patch: Partial<TimelineMemorySliceSnapshot>) => {
    snapshot = Object.freeze({
      ...snapshot,
      ...patch,
    });
    emit();
  };

  const fetchJson = async <T>(path: string, init?: RequestInit): Promise<T | null> => {
    const fetchFn = env.runtime.fetch;
    if (typeof fetchFn !== 'function') return null;
    const response = await fetchFn(`${TIMELINE_API_BASE}${path}`, {
      credentials: 'same-origin',
      ...init,
      headers: {
        ...(init?.body ? { 'content-type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
    });
    if (!response.ok) {
      const errBody = await response.json().catch(() => null) as { error?: string } | null;
      throw new Error(errBody?.error || `HTTP ${response.status}`);
    }
    return await response.json() as T;
  };

  const refresh = async (): Promise<void> => {
    const capBridge = env.getDesktopBridge()?.capabilities;
    if (!capBridge) return;
    patchSnapshot({ loading: true, error: null });
    try {
      const [statusRes, appsRes, capRes] = await Promise.allSettled([
        fetchJson<TimelineMemoryStatusSnapshot>('/status', { method: 'GET' }),
        fetchJson<{ apps?: TimelineSelectableApp[] }>('/apps', { method: 'GET' }),
        capBridge.get(),
      ]);
      if (!mounted) return;

      const hostStatus = statusRes.status === 'fulfilled' && statusRes.value ? statusRes.value : null;
      const capSnap = capRes.status === 'fulfilled' && capRes.value ? capRes.value : null;
      const nextStatus: TimelineMemoryStatusSnapshot = hostStatus ?? {
        ...snapshot.status,
        ...(capSnap
          ? {
              enabled: capSnap.effective.timelineMemoryEnabled,
              whitelist: [...capSnap.prefs.timelineAppWhitelist],
              retentionDays: capSnap.prefs.timelineRetentionDays,
              maxBytes: capSnap.prefs.timelineMaxBytes,
            }
          : {}),
      };
      const nextApps = appsRes.status === 'fulfilled' && Array.isArray(appsRes.value?.apps)
        ? appsRes.value.apps
        : snapshot.selectableApps;

      patchSnapshot({
        loading: false,
        status: nextStatus,
        selectableApps: Object.freeze([...nextApps]),
      });
    } catch (err) {
      if (!mounted) return;
      patchSnapshot({
        loading: false,
        error: err instanceof Error
          ? err.message
          : (isEn() ? 'Unable to load desktop timeline memory status' : '无法读取桌面时间轴记忆状态'),
      });
    }
  };

  const persistTimelineConfig = async (patch: {
    timelineAppWhitelist?: string[];
    timelineRetentionDays?: number;
    timelineMaxBytes?: number;
  }): Promise<void> => {
    patchSnapshot({ saving: true, error: null, notice: null });
    try {
      const capBridge = env.getDesktopBridge()?.capabilities;
      if (capBridge) {
        await capBridge.update(patch);
      }
      const nextHostStatus = await fetchJson<TimelineMemoryStatusSnapshot>('/config', {
        method: 'POST',
        body: JSON.stringify(patch),
      }).catch(() => null);
      if (!mounted) return;
      if (nextHostStatus) {
        patchSnapshot({ saving: false, status: nextHostStatus });
      } else {
        patchSnapshot({
          saving: false,
          status: {
            ...snapshot.status,
            ...(patch.timelineAppWhitelist ? { whitelist: [...patch.timelineAppWhitelist] } : {}),
            ...(patch.timelineRetentionDays !== undefined ? { retentionDays: patch.timelineRetentionDays } : {}),
            ...(patch.timelineMaxBytes !== undefined ? { maxBytes: patch.timelineMaxBytes } : {}),
          },
        });
      }
    } catch (err) {
      if (!mounted) return;
      patchSnapshot({
        saving: false,
        error: err instanceof Error
          ? err.message
          : (isEn() ? 'Failed to save timeline memory configuration' : '保存时间轴记忆配置失败'),
      });
    }
  };

  const addWhitelistApp = async (rawAppName: string): Promise<void> => {
    const clean = rawAppName.trim();
    if (!clean) return;
    const existing = snapshot.status.whitelist;
    if (existing.some((item) => item.toLowerCase() === clean.toLowerCase())) {
      return;
    }
    await persistTimelineConfig({
      timelineAppWhitelist: [...existing, clean],
    });
  };

  const removeWhitelistApp = async (rawAppName: string): Promise<void> => {
    const target = rawAppName.trim().toLowerCase();
    if (!target) return;
    const next = snapshot.status.whitelist.filter((item) => item.toLowerCase() !== target);
    await persistTimelineConfig({
      timelineAppWhitelist: next,
    });
  };

  const updateQuota = async (input: { retentionDays?: number; maxBytes?: number }): Promise<void> => {
    const patch: { timelineRetentionDays?: number; timelineMaxBytes?: number } = {};
    if (typeof input.retentionDays === 'number' && Number.isFinite(input.retentionDays)) {
      patch.timelineRetentionDays = clampRetentionDays(input.retentionDays);
    }
    if (typeof input.maxBytes === 'number' && Number.isFinite(input.maxBytes)) {
      patch.timelineMaxBytes = clampMaxBytes(input.maxBytes);
    }
    if (Object.keys(patch).length === 0) return;
    await persistTimelineConfig(patch);
  };

  const runClear = async (
    payload: { scope: 'all' } | { scope: 'app'; appName: string } | { scope: 'time-range'; startTime?: string; endTime?: string },
  ): Promise<void> => {
    patchSnapshot({ clearing: true, error: null, notice: null });
    try {
      const res = await fetchJson<{
        ok?: boolean;
        deletedEntries?: number;
        deletedKeyframes?: number;
        stats?: TimelineMemoryStatusSnapshot['stats'];
      }>('/clear', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!mounted) return;
      const deletedEntries = res?.deletedEntries ?? 0;
      const deletedKeyframes = res?.deletedKeyframes ?? 0;
      patchSnapshot({
        clearing: false,
        status: res?.stats ? { ...snapshot.status, stats: res.stats } : snapshot.status,
        notice: isEn()
          ? `Cleared ${deletedEntries} entries and ${deletedKeyframes} keyframes.`
          : `已清除 ${deletedEntries} 条索引与 ${deletedKeyframes} 张关键帧。`,
      });
    } catch (err) {
      if (!mounted) return;
      patchSnapshot({
        clearing: false,
        error: err instanceof Error
          ? err.message
          : (isEn() ? 'Failed to clear timeline memory' : '清除时间轴记忆失败'),
      });
    }
  };

  const clearByApp = async (appName: string): Promise<void> => {
    const clean = appName.trim();
    if (!clean) return;
    await runClear({ scope: 'app', appName: clean });
  };

  const clearByTimeRange = async (input: { startTime?: string; endTime?: string }): Promise<void> => {
    const startTime = input.startTime?.trim() || undefined;
    const endTime = input.endTime?.trim() || undefined;
    if (!startTime && !endTime) return;
    await runClear({
      scope: 'time-range',
      ...(startTime ? { startTime } : {}),
      ...(endTime ? { endTime } : {}),
    });
  };

  const clearAll = async (): Promise<void> => {
    await runClear({ scope: 'all' });
  };

  const start = (): (() => void) => {
    mounted = true;
    const capBridge = env.getDesktopBridge()?.capabilities;
    const offCap = capBridge && typeof capBridge.onChange === 'function'
      ? capBridge.onChange((nextCap) => {
          if (!mounted || !nextCap) return;
          patchSnapshot({
            status: {
              ...snapshot.status,
              enabled: nextCap.effective.timelineMemoryEnabled,
              whitelist: [...nextCap.prefs.timelineAppWhitelist],
              retentionDays: nextCap.prefs.timelineRetentionDays,
              maxBytes: nextCap.prefs.timelineMaxBytes,
            },
          });
        })
      : null;
    if (loadOnStart && capBridge) {
      void refresh();
    }
    return () => {
      mounted = false;
      try {
        offCap?.();
      } catch {
        /* ignore cleanup errors */
      }
    };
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
    addWhitelistApp,
    removeWhitelistApp,
    updateQuota,
    clearByApp,
    clearByTimeRange,
    clearAll,
    setLocale(nextLocale) {
      currentLocale = nextLocale;
    },
  };
}

export function useTimelineMemoryController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
  options: {
    loadOnStart?: boolean;
    initialStatus?: TimelineMemoryStatusSnapshot;
    initialSelectableApps?: readonly TimelineSelectableApp[];
    locale?: WorkbenchLocale;
  } = {},
): {
  snapshot: TimelineMemorySliceSnapshot;
  controller: TimelineMemoryController;
} {
  const loadOnStart = options.loadOnStart !== false;
  const initialStatus = options.initialStatus;
  const initialSelectableApps = options.initialSelectableApps;
  const locale = options.locale ?? 'zh';
  const controller = useMemo(
    () => createTimelineMemoryController(env, { loadOnStart, initialStatus, initialSelectableApps }),
    [env, loadOnStart, initialStatus, initialSelectableApps],
  );
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  useEffect(() => {
    controller.setLocale(locale);
  }, [controller, locale]);
  useEffect(() => controller.start(), [controller]);
  return { snapshot, controller };
}
