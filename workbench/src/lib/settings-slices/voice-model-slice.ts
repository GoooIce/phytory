/**
 * Voice Model Preparation, Offline Import, ASR Engine & macOS Microphone Permission
 * Settings Slice (ADR-0040 §2 / #309).
 *
 * Independent `useSyncExternalStore` controller with zero external `useWorkbench.setState` calls.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type {
  DesktopMediaAccessStatus,
  DesktopVoiceAsrProvider,
  DesktopVoiceSubmitMode,
} from '../../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { VOICE_DEFAULT_MODEL_ORIGINS } from '../../../../packages/workbench-protocols/src/voice-runtime-contract.mjs';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
} from '../host-environment-port.ts';
import type { WorkbenchLocale } from '../settings.ts';
import {
  createVoiceHostClient,
  type VoiceHostClient,
  type VoiceRuntimeStatusSnapshot,
} from '../voice-stream-client.ts';
import { voiceOrchestrator } from '../voice-orchestrator-store.ts';

export interface VoiceModelSliceSnapshot {
  readonly loading: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly micStatus: DesktopMediaAccessStatus;
  readonly canOpenMicSettings: boolean;
  readonly hasCapabilitiesBridge: boolean;
  readonly voiceListeningEnabled: boolean;
  readonly provider: DesktopVoiceAsrProvider;
  readonly submitMode: DesktopVoiceSubmitMode;
  readonly downloadSource: string | null;
  readonly offlineModelDirectory: string;
  readonly offlineVadModelPath: string;
  readonly runtimeStatus: VoiceRuntimeStatusSnapshot | null;
}

export interface VoiceModelController {
  getSnapshot(): VoiceModelSliceSnapshot;
  subscribe(listener: () => void): () => void;
  start(): () => void;
  load(): Promise<void>;
  refreshPermissionStatus(): Promise<void>;
  openMicrophoneSystemSettings(): Promise<boolean>;
  startPrepare(downloadSourceOverride?: string | null): Promise<void>;
  cancelPrepare(): Promise<void>;
  applyOfflineImport(input: { modelDirectory: string; vadModelPath: string }): Promise<void>;
  clearOfflineImport(): Promise<void>;
  setProvider(provider: DesktopVoiceAsrProvider): Promise<void>;
  setSubmitMode(mode: DesktopVoiceSubmitMode): Promise<void>;
  setPreferredDownloadSource(origin: string | null): void;
  setLocale(locale: WorkbenchLocale): void;
}

export interface VoiceModelControllerOptions {
  loadOnStart?: boolean;
  hostClient?: VoiceHostClient;
  locale?: WorkbenchLocale;
  initialState?: {
    micStatus?: DesktopMediaAccessStatus;
    runtimeStatus?: VoiceRuntimeStatusSnapshot | null;
  };
}

export function createVoiceModelController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
  options: VoiceModelControllerOptions = {},
): VoiceModelController {
  const loadOnStart = options.loadOnStart !== false;
  let currentLocale: WorkbenchLocale = options.locale ?? 'zh';
  const isEn = () => currentLocale === 'en';
  const hostClient = options.hostClient ?? createVoiceHostClient({
    fetchImpl: env.runtime.fetch ?? globalThis.fetch,
  });

  const listeners = new Set<() => void>();
  let mounted = true;
  let pollTimer: ReturnType<typeof setInterval> | null = null;

  const initialRuntime = options.initialState?.runtimeStatus ?? null;
  const bridge = env.getDesktopBridge();

  let snapshot: VoiceModelSliceSnapshot = Object.freeze({
    loading: false,
    busy: false,
    error: null,
    micStatus: options.initialState?.micStatus ?? 'not-determined',
    canOpenMicSettings: Boolean(bridge?.permissions?.openSystemSettings),
    hasCapabilitiesBridge: Boolean(bridge?.capabilities),
    voiceListeningEnabled: Boolean(initialRuntime?.enabled),
    provider: initialRuntime?.configuredProvider ?? 'auto',
    submitMode: 'auto-countdown',
    downloadSource: initialRuntime?.preferredDownloadSource ?? null,
    offlineModelDirectory: initialRuntime?.offlinePaths?.modelDirectory ?? '',
    offlineVadModelPath: initialRuntime?.offlinePaths?.vadModelPath ?? '',
    runtimeStatus: initialRuntime,
  });

  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* isolate subscriber errors */
      }
    }
  };

  const patchSnapshot = (patch: Partial<VoiceModelSliceSnapshot>) => {
    const liveBridge = env.getDesktopBridge();
    snapshot = Object.freeze({
      ...snapshot,
      ...patch,
      canOpenMicSettings: Boolean(liveBridge?.permissions?.openSystemSettings),
      hasCapabilitiesBridge: Boolean(liveBridge?.capabilities),
    });
    emit();
  };

  const stopPolling = () => {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const ensurePollingIfActive = (status: VoiceRuntimeStatusSnapshot | null) => {
    const phase = status?.preparation?.phase;
    const active = phase === 'downloading' || phase === 'checking' || phase === 'cancelling';
    if (!active) {
      stopPolling();
      return;
    }
    if (pollTimer !== null || !mounted) return;
    pollTimer = setInterval(() => {
      if (!mounted) {
        stopPolling();
        return;
      }
      void hostClient.fetchStatus().then((next) => {
        if (!mounted) return;
        patchSnapshot({ runtimeStatus: next });
        ensurePollingIfActive(next);
      }).catch(() => {});
    }, 350);
  };

  const refreshPermissionStatus = async (): Promise<void> => {
    const permBridge = env.getDesktopBridge()?.permissions;
    if (!permBridge || typeof permBridge.getMediaStatus !== 'function') return;
    try {
      const media = await permBridge.getMediaStatus();
      if (!mounted || !media) return;
      patchSnapshot({ micStatus: media.microphone ?? 'unknown' });
    } catch {
      /* ignore permission probe errors */
    }
  };

  const load = async (): Promise<void> => {
    const capBridge = env.getDesktopBridge()?.capabilities;
    if (!capBridge) return;
    patchSnapshot({ loading: true, error: null });
    try {
      const [capSnap, statusSnap] = await Promise.all([
        capBridge.get().catch(() => null),
        hostClient.fetchStatus().catch(() => null),
        refreshPermissionStatus(),
      ]);
      if (!mounted) return;

      const prefs = capSnap?.prefs;
      patchSnapshot({
        loading: false,
        ...(prefs
          ? {
              voiceListeningEnabled: Boolean(capSnap?.effective?.voiceListeningEnabled),
              provider: prefs.voiceAsrProvider,
              submitMode: prefs.voiceSubmitMode,
              offlineModelDirectory: prefs.voiceModelDirectory ?? '',
              offlineVadModelPath: prefs.voiceVadModelPath ?? '',
            }
          : {}),
        ...(statusSnap
          ? {
              runtimeStatus: statusSnap,
              downloadSource: statusSnap.preferredDownloadSource ?? snapshot.downloadSource,
              ...(!prefs
                ? {
                    provider: statusSnap.configuredProvider,
                    offlineModelDirectory: statusSnap.offlinePaths.modelDirectory ?? '',
                    offlineVadModelPath: statusSnap.offlinePaths.vadModelPath ?? '',
                  }
                : {}),
            }
          : {}),
      });
      ensurePollingIfActive(statusSnap);
    } catch (error) {
      if (!mounted) return;
      patchSnapshot({
        loading: false,
        error: error instanceof Error
          ? error.message
          : (isEn() ? 'Failed to load voice model status' : '读取语音模型状态失败'),
      });
    }
  };

  const startPrepare = async (downloadSourceOverride?: string | null): Promise<void> => {
    const source = downloadSourceOverride !== undefined ? downloadSourceOverride : snapshot.downloadSource;
    patchSnapshot({ busy: true, error: null });
    try {
      const res = await hostClient.startPreparation({
        downloadSource: source || null,
        modelDirectory: snapshot.offlineModelDirectory.trim() || null,
        vadModelPath: snapshot.offlineVadModelPath.trim() || null,
      });
      if (!mounted) return;
      const nextStatus = res.status ?? (await hostClient.fetchStatus().catch(() => snapshot.runtimeStatus));
      patchSnapshot({
        busy: false,
        runtimeStatus: nextStatus,
        downloadSource: source || null,
      });
      ensurePollingIfActive(nextStatus);
    } catch (error) {
      if (!mounted) return;
      patchSnapshot({
        busy: false,
        error: error instanceof Error
          ? error.message
          : (isEn() ? 'Failed to start voice model preparation' : '启动语音模型准备失败'),
      });
    }
  };

  const cancelPrepare = async (): Promise<void> => {
    patchSnapshot({ busy: true, error: null });
    try {
      const res = await hostClient.cancelPreparation();
      stopPolling();
      if (!mounted) return;
      const nextStatus = res.status ?? (await hostClient.fetchStatus().catch(() => snapshot.runtimeStatus));
      patchSnapshot({
        busy: false,
        runtimeStatus: nextStatus,
      });
    } catch (error) {
      if (!mounted) return;
      patchSnapshot({
        busy: false,
        error: error instanceof Error
          ? error.message
          : (isEn() ? 'Failed to cancel model preparation' : '取消模型准备失败'),
      });
    }
  };

  const applyOfflineImport = async ({
    modelDirectory,
    vadModelPath,
  }: {
    modelDirectory: string;
    vadModelPath: string;
  }): Promise<void> => {
    const cleanModelDir = modelDirectory.trim() || null;
    const cleanVadPath = vadModelPath.trim() || null;
    patchSnapshot({ busy: true, error: null });
    try {
      const capBridge = env.getDesktopBridge()?.capabilities;
      if (capBridge) {
        await capBridge.update({
          voiceModelDirectory: cleanModelDir,
          voiceVadModelPath: cleanVadPath,
        });
      }
      const nextStatus = cleanModelDir && cleanVadPath
        ? (await hostClient.startPreparation({
            modelDirectory: cleanModelDir,
            vadModelPath: cleanVadPath,
            wait: true,
          })).status ?? null
        : (await hostClient.configure({
            modelDirectory: cleanModelDir,
            vadModelPath: cleanVadPath,
          })).status ?? null;
      if (!mounted) return;
      patchSnapshot({
        busy: false,
        offlineModelDirectory: cleanModelDir ?? '',
        offlineVadModelPath: cleanVadPath ?? '',
        runtimeStatus: nextStatus ?? snapshot.runtimeStatus,
      });
    } catch (error) {
      if (!mounted) return;
      patchSnapshot({
        busy: false,
        error: error instanceof Error
          ? error.message
          : (isEn() ? 'Offline model import validation failed' : '离线模型导入校验失败'),
      });
    }
  };

  const clearOfflineImport = async (): Promise<void> => {
    await applyOfflineImport({ modelDirectory: '', vadModelPath: '' });
  };

  const setProvider = async (provider: DesktopVoiceAsrProvider): Promise<void> => {
    patchSnapshot({ busy: true, error: null });
    try {
      const capBridge = env.getDesktopBridge()?.capabilities;
      if (capBridge) {
        await capBridge.update({ voiceAsrProvider: provider });
      }
      const res = await hostClient.configure({ provider }).catch(() => null);
      if (!mounted) return;
      patchSnapshot({
        busy: false,
        provider,
        ...(res?.status ? { runtimeStatus: res.status } : {}),
      });
    } catch (error) {
      if (!mounted) return;
      patchSnapshot({
        busy: false,
        error: error instanceof Error
          ? error.message
          : (isEn() ? 'Failed to switch speech recognition engine' : '切换语音识别引擎失败'),
      });
    }
  };

  const setSubmitMode = async (mode: DesktopVoiceSubmitMode): Promise<void> => {
    patchSnapshot({ busy: true, error: null });
    try {
      voiceOrchestrator.setSubmitMode(mode);
      const capBridge = env.getDesktopBridge()?.capabilities;
      if (capBridge) {
        await capBridge.update({ voiceSubmitMode: mode });
      }
      if (!mounted) return;
      patchSnapshot({
        busy: false,
        submitMode: mode,
      });
    } catch (error) {
      if (!mounted) return;
      patchSnapshot({
        busy: false,
        error: error instanceof Error
          ? error.message
          : (isEn() ? 'Failed to update submission mode' : '更新提交模式失败'),
      });
    }
  };

  const openMicrophoneSystemSettings = async (): Promise<boolean> => {
    const permBridge = env.getDesktopBridge()?.permissions;
    if (!permBridge || typeof permBridge.openSystemSettings !== 'function') {
      return false;
    }
    try {
      return await permBridge.openSystemSettings('microphone');
    } catch {
      return false;
    }
  };

  return {
    getSnapshot() {
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      mounted = true;
      const capBridge = env.getDesktopBridge()?.capabilities;
      const unsubscribeCap = capBridge && typeof capBridge.onChange === 'function'
        ? capBridge.onChange((next) => {
            if (!mounted || !next) return;
            patchSnapshot({
              voiceListeningEnabled: Boolean(next.effective?.voiceListeningEnabled),
              provider: next.prefs.voiceAsrProvider,
              submitMode: next.prefs.voiceSubmitMode,
              offlineModelDirectory: next.prefs.voiceModelDirectory ?? '',
              offlineVadModelPath: next.prefs.voiceVadModelPath ?? '',
            });
          })
        : null;
      if (loadOnStart && capBridge) {
        void load();
      }
      return () => {
        mounted = false;
        stopPolling();
        unsubscribeCap?.();
      };
    },
    load,
    refreshPermissionStatus,
    openMicrophoneSystemSettings,
    startPrepare,
    cancelPrepare,
    applyOfflineImport,
    clearOfflineImport,
    setProvider,
    setSubmitMode,
    setPreferredDownloadSource(origin) {
      patchSnapshot({ downloadSource: origin });
    },
    setLocale(nextLocale) {
      currentLocale = nextLocale;
    },
  };
}

export function useVoiceModelController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
  options: VoiceModelControllerOptions = {},
): {
  snapshot: VoiceModelSliceSnapshot;
  controller: VoiceModelController;
  downloadSources: readonly string[];
} {
  const loadOnStart = options.loadOnStart !== false;
  const initialState = options.initialState;
  const hostClient = options.hostClient;
  const locale = options.locale ?? 'zh';
  const controller = useMemo(
    () => createVoiceModelController(env, { loadOnStart, initialState, hostClient }),
    [env, loadOnStart, initialState, hostClient],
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
  const downloadSources = snapshot.runtimeStatus?.downloadSources ?? VOICE_DEFAULT_MODEL_ORIGINS;
  return { snapshot, controller, downloadSources };
}
