/**
 * Desktop Perception & Controlled CUA Settings Slice (ADR-0040 / ADR-0041).
 *
 * Manages persisted opt-in experimental switches (`voiceListeningEnabled`,
 * `timelineMemoryEnabled`, `cuaEnabled`), read-only locked `blockSystemInput: true`
 * status, and emergency `pauseAll` over `HostEnvironmentPort` without adding any
 * external `useWorkbench.setState` calls.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  DEFAULT_DESKTOP_CAPABILITIES_PREFS,
  DESKTOP_CUA_BLOCK_SYSTEM_INPUT,
  resolveEffectiveDesktopCapabilities,
} from '../../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import type { CuaActivityStore } from '../cua-activity-slice.ts';
import {
  getDefaultHostEnvironmentPort,
  type DesktopCapabilitiesPrefsPatch,
  type DesktopCapabilitiesSnapshot,
  type HostEnvironmentPort,
} from '../host-environment-port.ts';
import type { WorkbenchLocale } from '../settings.ts';

export interface DesktopCapabilitiesSliceSnapshot {
  readonly hasDesktopBridge: boolean;
  readonly hasCapabilitiesBridge: boolean;
  readonly loading: boolean;
  readonly saving: boolean;
  readonly error: string | null;
  readonly capabilities: DesktopCapabilitiesSnapshot;
}

export interface DesktopCapabilitiesController {
  getSnapshot(): DesktopCapabilitiesSliceSnapshot;
  subscribe(listener: () => void): () => void;
  start(): () => void;
  load(): Promise<void>;
  update(patch: DesktopCapabilitiesPrefsPatch): Promise<void>;
  pauseAll(): Promise<void>;
  setLocale(locale: WorkbenchLocale): void;
}

export function createDefaultDesktopCapabilitiesSnapshot(): DesktopCapabilitiesSnapshot {
  return Object.freeze({
    prefs: DEFAULT_DESKTOP_CAPABILITIES_PREFS,
    effective: resolveEffectiveDesktopCapabilities(DEFAULT_DESKTOP_CAPABILITIES_PREFS),
    blockSystemInput: DESKTOP_CUA_BLOCK_SYSTEM_INPUT,
  });
}

export function createDesktopCapabilitiesController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
  options: {
    loadOnStart?: boolean;
    initialSnapshot?: DesktopCapabilitiesSnapshot;
    locale?: WorkbenchLocale;
  } = {},
): DesktopCapabilitiesController {
  const loadOnStart = options.loadOnStart !== false;
  let currentLocale: WorkbenchLocale = options.locale ?? 'zh';
  const isEn = () => currentLocale === 'en';
  const listeners = new Set<() => void>();
  let mounted = true;

  const readBridgeFlags = () => {
    const bridge = env.getDesktopBridge();
    return {
      hasDesktopBridge: bridge !== null,
      hasCapabilitiesBridge: Boolean(bridge?.capabilities),
    };
  };

  const initialFlags = readBridgeFlags();
  let snapshot: DesktopCapabilitiesSliceSnapshot = Object.freeze({
    hasDesktopBridge: initialFlags.hasDesktopBridge,
    hasCapabilitiesBridge: initialFlags.hasCapabilitiesBridge,
    loading: false,
    saving: false,
    error: null,
    capabilities: options.initialSnapshot ?? createDefaultDesktopCapabilitiesSnapshot(),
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

  const patchSnapshot = (patch: Partial<DesktopCapabilitiesSliceSnapshot>) => {
    const flags = readBridgeFlags();
    snapshot = Object.freeze({
      ...snapshot,
      ...patch,
      hasDesktopBridge: flags.hasDesktopBridge,
      hasCapabilitiesBridge: flags.hasCapabilitiesBridge,
    });
    emit();
  };

  const load = async (): Promise<void> => {
    const capBridge = env.getDesktopBridge()?.capabilities;
    if (!capBridge) return;
    patchSnapshot({ loading: true, error: null });
    try {
      const next = await capBridge.get();
      if (!mounted) return;
      patchSnapshot({
        loading: false,
        capabilities: next ?? createDefaultDesktopCapabilitiesSnapshot(),
      });
    } catch {
      if (!mounted) return;
      patchSnapshot({
        loading: false,
        error: isEn()
          ? 'Unable to load desktop capability preferences. Please try again.'
          : '无法读取桌面能力偏好，请稍后重试。',
      });
    }
  };

  const update = async (patch: DesktopCapabilitiesPrefsPatch): Promise<void> => {
    const capBridge = env.getDesktopBridge()?.capabilities;
    if (!capBridge) return;
    patchSnapshot({ saving: true, error: null });
    try {
      const next = await capBridge.update(patch);
      if (!mounted) return;
      patchSnapshot({
        saving: false,
        capabilities: next ?? snapshot.capabilities,
      });
    } catch {
      if (!mounted) return;
      patchSnapshot({
        saving: false,
        error: isEn()
          ? 'Failed to save desktop capability settings. Please try again.'
          : '保存桌面能力设置失败，请稍后重试。',
      });
    }
  };

  const pauseAll = async (): Promise<void> => {
    const capBridge = env.getDesktopBridge()?.capabilities;
    if (!capBridge) return;
    patchSnapshot({ saving: true, error: null });
    try {
      const next = await capBridge.pauseAll();
      if (!mounted) return;
      patchSnapshot({
        saving: false,
        capabilities: next ?? snapshot.capabilities,
      });
    } catch {
      if (!mounted) return;
      patchSnapshot({
        saving: false,
        error: isEn()
          ? 'Failed to pause desktop capabilities. Please try again.'
          : '暂停桌面能力失败，请稍后重试。',
      });
    }
  };

  const start = (): (() => void) => {
    mounted = true;
    const capBridge = env.getDesktopBridge()?.capabilities;
    const unsubscribeBridge = capBridge && typeof capBridge.onChange === 'function'
      ? capBridge.onChange((next) => {
          if (!mounted || !next) return;
          patchSnapshot({ capabilities: next });
        })
      : null;
    if (loadOnStart && capBridge) {
      void load();
    }
    return () => {
      mounted = false;
      try {
        unsubscribeBridge?.();
      } catch {
        /* ignore cleanup errors */
      }
    };
  };

  const getSnapshot = (): DesktopCapabilitiesSliceSnapshot => {
    const flags = readBridgeFlags();
    if (
      flags.hasDesktopBridge !== snapshot.hasDesktopBridge
      || flags.hasCapabilitiesBridge !== snapshot.hasCapabilitiesBridge
    ) {
      snapshot = Object.freeze({
        ...snapshot,
        hasDesktopBridge: flags.hasDesktopBridge,
        hasCapabilitiesBridge: flags.hasCapabilitiesBridge,
      });
    }
    return snapshot;
  };

  return {
    getSnapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start,
    load,
    update,
    pauseAll,
    setLocale(nextLocale) {
      currentLocale = nextLocale;
    },
  };
}

export type OpenDesktopPermissionSettingsOutcome =
  | 'cua-request-guide'
  | 'cua-open-settings'
  | 'desktop-bridge'
  | 'unavailable';

/**
 * Open macOS/Windows system permission settings via native `dsh-cua` RPC when available:
 * - When CUA runtime is available & permission is NOT yet granted: calls `cuaStore.requestSystemPermission`
 *   so `dsh-cua-macos` opens System Settings alongside its native floating drag guide for `Phytory Computer Use.app`.
 * - When CUA runtime is available & permission IS already granted: calls `cuaStore.openSystemPermissionSettings`
 *   without spawning an unnecessary drag guide.
 * - Otherwise (or if CUA fails): falls back to Electron `permissions.openSystemSettings(target)` to open the OS pane directly.
 */
export async function openDesktopPermissionSettings({
  target,
  alreadyGranted = false,
  cuaAvailable = false,
  locale = 'zh',
  env = getDefaultHostEnvironmentPort(),
  cuaStore,
}: {
  target: 'accessibility' | 'screen';
  alreadyGranted?: boolean;
  cuaAvailable?: boolean;
  locale?: WorkbenchLocale;
  env?: HostEnvironmentPort;
  cuaStore?: Pick<CuaActivityStore, 'openSystemPermissionSettings' | 'requestSystemPermission'>;
}): Promise<OpenDesktopPermissionSettingsOutcome> {
  const cuaPerm = target === 'accessibility' ? 'accessibility' : 'screenRecording';

  if (cuaAvailable && cuaStore) {
    if (alreadyGranted) {
      const opened = await cuaStore.openSystemPermissionSettings(cuaPerm, locale);
      if (opened) return 'cua-open-settings';
    } else {
      const nextStatus = await cuaStore.requestSystemPermission(cuaPerm, locale);
      if (nextStatus !== null) return 'cua-request-guide';
    }
  }

  const permBridge = env.getDesktopBridge()?.permissions;
  if (permBridge && typeof permBridge.openSystemSettings === 'function') {
    const opened = await permBridge.openSystemSettings(target);
    if (opened) return 'desktop-bridge';
  }
  return 'unavailable';
}

export function useDesktopCapabilitiesController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
  options: {
    loadOnStart?: boolean;
    initialSnapshot?: DesktopCapabilitiesSnapshot;
    locale?: WorkbenchLocale;
  } = {},
): {
  snapshot: DesktopCapabilitiesSliceSnapshot;
  controller: DesktopCapabilitiesController;
} {
  const loadOnStart = options.loadOnStart !== false;
  const initialSnapshot = options.initialSnapshot;
  const locale = options.locale ?? 'zh';
  const controller = useMemo(
    () => createDesktopCapabilitiesController(env, { loadOnStart, initialSnapshot }),
    [env, loadOnStart, initialSnapshot],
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
