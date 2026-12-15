/**
 * Desktop Release Info Settings Slice (ADR-0007 / ADR-0034).
 *
 * Exposes read-only current version metadata and manual GitHub Releases link
 * opening over `HostEnvironmentPort` without background auto-update polling.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  getDefaultHostEnvironmentPort,
  type DesktopReleaseInfo,
  type HostEnvironmentPort,
} from '../host-environment-port.ts';
import type { WorkbenchLocale } from '../settings.ts';

export type { DesktopReleaseInfo };

export interface DesktopReleaseSnapshot {
  hasBridge: boolean;
  hasReleaseInfoBridge: boolean;
  releaseInfo: DesktopReleaseInfo | null;
  releaseError: string | null;
}

export interface DesktopReleaseController {
  getSnapshot(): DesktopReleaseSnapshot;
  subscribe(listener: () => void): () => void;
  start(): () => void;
  loadReleaseInfo(): Promise<void>;
  openReleasesPage(locale?: WorkbenchLocale): Promise<void>;
}

export function createDesktopReleaseController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
  options: {
    loadRelease?: boolean;
  } = {},
): DesktopReleaseController {
  const loadReleaseOnStart = options.loadRelease !== false;
  const listeners = new Set<() => void>();
  let mounted = true;

  const readBridgeFlags = () => {
    const bridge = env.getDesktopBridge();
    return {
      hasBridge: bridge !== null,
      hasReleaseInfoBridge: Boolean(bridge?.releaseInfo),
    };
  };

  const initialFlags = readBridgeFlags();
  let snapshot: DesktopReleaseSnapshot = Object.freeze({
    hasBridge: initialFlags.hasBridge,
    hasReleaseInfoBridge: initialFlags.hasReleaseInfoBridge,
    releaseInfo: null,
    releaseError: null,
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

  const patchSnapshot = (patch: Partial<DesktopReleaseSnapshot>) => {
    const flags = readBridgeFlags();
    snapshot = Object.freeze({
      ...snapshot,
      ...patch,
      hasBridge: flags.hasBridge,
      hasReleaseInfoBridge: flags.hasReleaseInfoBridge,
    });
    emit();
  };

  const loadReleaseInfo = async (): Promise<void> => {
    const bridge = env.getDesktopBridge();
    if (!bridge?.releaseInfo) return;
    try {
      const info = await bridge.releaseInfo.get();
      if (!mounted) return;
      patchSnapshot({ releaseInfo: info ?? null });
    } catch {
      /* ignore transient release-info failures */
    }
  };

  const start = (): (() => void) => {
    mounted = true;
    const bridge = env.getDesktopBridge();
    if (loadReleaseOnStart && bridge?.releaseInfo) {
      void loadReleaseInfo();
    }
    return () => {
      mounted = false;
    };
  };

  const openReleasesPage = async (locale: WorkbenchLocale = 'zh'): Promise<void> => {
    patchSnapshot({ releaseError: null });
    const fallbackError = locale === 'en'
      ? 'Could not open GitHub Releases. Please try again later.'
      : '无法打开 GitHub Releases，请稍后重试。';
    try {
      const opened = await env.getDesktopBridge()?.releaseInfo?.openReleasesPage();
      if (!opened) {
        patchSnapshot({ releaseError: fallbackError });
      }
    } catch {
      patchSnapshot({ releaseError: fallbackError });
    }
  };

  const getSnapshot = (): DesktopReleaseSnapshot => {
    const flags = readBridgeFlags();
    if (
      flags.hasBridge !== snapshot.hasBridge
      || flags.hasReleaseInfoBridge !== snapshot.hasReleaseInfoBridge
    ) {
      snapshot = Object.freeze({
        ...snapshot,
        hasBridge: flags.hasBridge,
        hasReleaseInfoBridge: flags.hasReleaseInfoBridge,
      });
    }
    return snapshot;
  };

  return {
    getSnapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start,
    loadReleaseInfo,
    openReleasesPage,
  };
}

export function useDesktopReleaseController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
  options: {
    loadRelease?: boolean;
  } = {},
): {
  snapshot: DesktopReleaseSnapshot;
  controller: DesktopReleaseController;
} {
  const loadRelease = options.loadRelease !== false;
  const controller = useMemo(
    () => createDesktopReleaseController(env, { loadRelease }),
    [env, loadRelease],
  );
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  useEffect(() => controller.start(), [controller]);
  return { snapshot, controller };
}
