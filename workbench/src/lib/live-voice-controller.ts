/**
 * Unified Workbench-Level Live Voice Lifecycle Controller (ADR-0040 §2 / #309).
 *
 * Independent `useSyncExternalStore` controller with ZERO external `useWorkbench.setState` calls.
 * - Owns the single `LiveVoiceCaptureSession` across the entire workbench so toggling voice
 *   from `PerceptionControlPopover`, `desktop-menu-controller`, `SessionChatPane`, `CanvasRoute`,
 *   or `FloatingSubtitleBar` starts/stops real microphone capture and survives route switches.
 * - Serializes start/stop operations with a monotonic epoch guard so `stop()` arriving during
 *   async `start()` aborts cleanly without leaking streams or microphone handles.
 * - Reads & passes configured `voiceAsrProvider` from desktop capabilities prefs into host
 *   stream startup and maintains bidirectional `voiceSubmitMode` synchronization across
 *   `voiceOrchestrator`, UI bars, popover, and persisted desktop prefs.
 * - Auto-commits active Screen Ink capture when a voice utterance finalizes for submission.
 */
import { useSyncExternalStore } from 'react';
import type {
  DesktopVoiceAsrProvider,
  DesktopVoiceSubmitMode,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { defaultWorkbench, type WorkbenchStoreInstance } from '../store.ts';
import {
  floatingSubtitleBridge,
  type FloatingSubtitleBridge,
} from './floating-subtitle-bridge.ts';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
} from './host-environment-port.ts';
import { subscribePerceptionEmergencyStop } from './perception-emergency-stop.ts';
import { screenInkStore, type ScreenInkStore } from './screen-ink-store.ts';
import {
  voiceOrchestrator,
  type VoiceListeningMode,
  type VoiceOrchestrator,
} from './voice-orchestrator-store.ts';
import {
  createLiveVoiceCaptureSession,
  type LiveVoiceCaptureSession,
  type LiveVoiceStartResult,
  type VoiceAudioCaptureFactory,
  type VoiceHostClient,
} from './voice-stream-client.ts';

export interface LiveVoiceControllerSnapshot {
  readonly capturing: boolean;
  readonly starting: boolean;
  readonly micPermissionDenied: boolean;
  readonly activeMode: VoiceListeningMode;
  readonly configuredProvider: DesktopVoiceAsrProvider;
  readonly submitMode: DesktopVoiceSubmitMode;
  readonly lastError: string | null;
}

export interface CreateLiveVoiceControllerOptions {
  orchestrator?: VoiceOrchestrator;
  inkStore?: ScreenInkStore;
  subtitleBridge?: FloatingSubtitleBridge;
  workbenchStore?: WorkbenchStoreInstance;
  hostClient?: VoiceHostClient;
  audioCaptureFactory?: VoiceAudioCaptureFactory;
}

export interface LiveVoiceControllerStartResult {
  readonly ok: boolean;
  readonly code?:
    | 'EXPERIMENTAL_DISABLED'
    | 'CAPABILITY_DISABLED'
    | 'MICROPHONE_PERMISSION_DENIED'
    | 'MODEL_NOT_PREPARED'
    | 'START_FAILED'
    | 'ABORTED';
  readonly message?: string;
}

export interface LiveVoiceController {
  getSnapshot(): LiveVoiceControllerSnapshot;
  subscribe(listener: () => void): () => void;
  start(env?: HostEnvironmentPort): () => void;
  isMounted(): boolean;
  isCapturing(): boolean;
  startCapture(options?: {
    mode?: VoiceListeningMode;
    sessionId?: string | null;
    workspaceId?: string | null;
    enablePrefIfNeeded?: boolean;
    env?: HostEnvironmentPort;
  }): Promise<LiveVoiceControllerStartResult>;
  stopCapture(options?: {
    disablePref?: boolean;
    env?: HostEnvironmentPort;
  }): Promise<void>;
  toggleCapture(options?: {
    mode?: VoiceListeningMode;
    sessionId?: string | null;
    workspaceId?: string | null;
    env?: HostEnvironmentPort;
  }): Promise<LiveVoiceControllerStartResult | { ok: true }>;
  setVoiceListeningEnabled(
    enabled: boolean,
    options?: { env?: HostEnvironmentPort },
  ): Promise<LiveVoiceControllerStartResult | { ok: true }>;
  setSubmitMode(
    mode: DesktopVoiceSubmitMode,
    options?: { env?: HostEnvironmentPort },
  ): Promise<void>;
  clearMicPermissionDenied(): void;
  reset(): void;
}

function resolveRouteContext(wb: WorkbenchStoreInstance): {
  mode: VoiceListeningMode;
  sessionId: string | null;
  workspaceId: string | null;
  locale: 'zh' | 'en';
  readOnly: boolean;
} {
  const state = wb.store.getState();
  const isSession = state.route === 'session';
  return {
    mode: isSession ? 'session' : 'canvas',
    sessionId: isSession ? (state.sessionModeSessionId ?? null) : null,
    workspaceId: isSession
      ? (state.sessionModeWorkspaceId ?? state.phytoryWorkspaceId ?? null)
      : (state.phytoryWorkspaceId ?? state.sessionModeWorkspaceId ?? null),
    locale: state.locale === 'en' ? 'en' : 'zh',
    readOnly: Boolean(state.readOnly),
  };
}

export function createLiveVoiceController(
  options: CreateLiveVoiceControllerOptions = {},
): LiveVoiceController {
  const orchestrator = options.orchestrator ?? voiceOrchestrator;
  const inkStore = options.inkStore ?? screenInkStore;
  const subtitleBridge = options.subtitleBridge ?? floatingSubtitleBridge;
  const wb = options.workbenchStore ?? defaultWorkbench;

  const listeners = new Set<() => void>();
  let mounted = false;
  let activeEnv: HostEnvironmentPort | null = null;
  let activeSession: LiveVoiceCaptureSession | null = null;
  let opEpoch = 0;

  const buildInitialSnapshot = (): LiveVoiceControllerSnapshot =>
    Object.freeze({
      capturing: false,
      starting: false,
      micPermissionDenied: false,
      activeMode: 'session',
      configuredProvider: 'auto',
      submitMode: orchestrator.getSnapshot().submitMode,
      lastError: null,
    });

  let snapshot: LiveVoiceControllerSnapshot = buildInitialSnapshot();

  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* isolate subscriber errors */
      }
    }
  };

  const patch = (next: Partial<LiveVoiceControllerSnapshot>) => {
    const merged: LiveVoiceControllerSnapshot = Object.freeze({
      ...snapshot,
      ...next,
    });
    if (
      merged.capturing === snapshot.capturing
      && merged.starting === snapshot.starting
      && merged.micPermissionDenied === snapshot.micPermissionDenied
      && merged.activeMode === snapshot.activeMode
      && merged.configuredProvider === snapshot.configuredProvider
      && merged.submitMode === snapshot.submitMode
      && merged.lastError === snapshot.lastError
    ) {
      return;
    }
    snapshot = merged;
    emit();
  };

  const resolveEnv = (override?: HostEnvironmentPort): HostEnvironmentPort =>
    override ?? activeEnv ?? getDefaultHostEnvironmentPort();

  const syncContextFromWorkbench = () => {
    const ctx = resolveRouteContext(wb);
    orchestrator.setLocale(ctx.locale);
    if (snapshot.capturing || orchestrator.getSnapshot().listening) {
      orchestrator.setContext({
        mode: ctx.mode,
        sessionId: ctx.sessionId,
        workspaceId: ctx.workspaceId,
      });
      patch({ activeMode: ctx.mode });
    }
  };

  const stopCapture = async (
    stopOptions: { disablePref?: boolean; env?: HostEnvironmentPort } = {},
  ): Promise<void> => {
    opEpoch += 1;
    const prev = activeSession;
    activeSession = null;
    patch({ capturing: false, starting: false });
    if (prev) {
      await prev.stop().catch(() => {});
    } else if (orchestrator.getSnapshot().listening) {
      orchestrator.stopListening();
    }
    if (stopOptions.disablePref) {
      const capBridge = resolveEnv(stopOptions.env).getDesktopBridge()?.capabilities;
      if (capBridge && typeof capBridge.update === 'function') {
        await capBridge.update({ voiceListeningEnabled: false }).catch(() => {});
      }
    }
  };

  const startCapture = async (
    startOptions: {
      mode?: VoiceListeningMode;
      sessionId?: string | null;
      workspaceId?: string | null;
      enablePrefIfNeeded?: boolean;
      env?: HostEnvironmentPort;
    } = {},
  ): Promise<LiveVoiceControllerStartResult> => {
    const env = resolveEnv(startOptions.env);
    const ctx = resolveRouteContext(wb);
    const isEn = ctx.locale === 'en';
    const mode = startOptions.mode ?? ctx.mode;
    const sessionId = startOptions.sessionId !== undefined ? startOptions.sessionId : ctx.sessionId;
    const workspaceId = startOptions.workspaceId !== undefined ? startOptions.workspaceId : ctx.workspaceId;

    if (ctx.readOnly && mode === 'session') {
      return { ok: false, code: 'START_FAILED', message: 'Read-only workbench' };
    }

    if (activeSession?.isActive()) {
      orchestrator.setContext({ mode, sessionId, workspaceId });
      patch({ capturing: true, starting: false, activeMode: mode, lastError: null });
      return { ok: true };
    }

    const myEpoch = ++opEpoch;
    patch({ starting: true, micPermissionDenied: false, lastError: null, activeMode: mode });
    orchestrator.setLocale(ctx.locale);

    let provider: DesktopVoiceAsrProvider = snapshot.configuredProvider;
    const capBridge = env.getDesktopBridge()?.capabilities;
    if (capBridge && typeof capBridge.get === 'function') {
      try {
        let cap = await capBridge.get();
        if (myEpoch !== opEpoch) {
          patch({ starting: false });
          return { ok: false, code: 'ABORTED', message: 'Voice start aborted' };
        }
        if (cap?.prefs?.voiceSubmitMode) {
          orchestrator.setSubmitMode(cap.prefs.voiceSubmitMode);
          patch({ submitMode: cap.prefs.voiceSubmitMode });
        }
        if (cap?.prefs?.voiceAsrProvider) {
          provider = cap.prefs.voiceAsrProvider;
          patch({ configuredProvider: provider });
        }
        if (cap && (cap.safeMode || !cap.prefs.experimentalDesktopCapabilitiesEnabled)) {
          const msg = isEn
            ? 'Enable experimental desktop capabilities in Settings before starting Live Voice Listening.'
            : '请先在「设置 → 桌面感知与受控操控」中开启实验总开关后再启用实时语音监听。';
          orchestrator.setError(msg);
          patch({ starting: false, capturing: false, lastError: msg });
          return { ok: false, code: 'EXPERIMENTAL_DISABLED', message: msg };
        }
        if (cap && !cap.effective.voiceListeningEnabled) {
          if (startOptions.enablePrefIfNeeded && typeof capBridge.update === 'function') {
            cap = await capBridge.update({ voiceListeningEnabled: true });
            if (myEpoch !== opEpoch) {
              patch({ starting: false });
              return { ok: false, code: 'ABORTED', message: 'Voice start aborted' };
            }
          } else {
            const msg = isEn
              ? 'Live Voice Listening is off. Enable it in Settings → Advanced → Desktop Perception.'
              : '实时语音监听尚未开启，请先前往「设置 → 高级与诊断 → 桌面感知与受控操控」开启开关。';
            orchestrator.setError(msg);
            patch({ starting: false, capturing: false, lastError: msg });
            return { ok: false, code: 'CAPABILITY_DISABLED', message: msg };
          }
        }
      } catch {
        /* ignore capability probe failure */
      }
    }

    if (myEpoch !== opEpoch) {
      patch({ starting: false });
      return { ok: false, code: 'ABORTED', message: 'Voice start aborted' };
    }

    const session = createLiveVoiceCaptureSession({
      orchestrator,
      hostClient: options.hostClient,
      env,
      mode,
      sessionId,
      workspaceId,
      provider,
      language: isEn ? 'en' : 'auto',
      audioCaptureFactory: options.audioCaptureFactory,
    });
    activeSession = session;

    const started: LiveVoiceStartResult = await session.start();
    if (myEpoch !== opEpoch) {
      if (activeSession === session) activeSession = null;
      await session.stop().catch(() => {});
      patch({ starting: false, capturing: false });
      return { ok: false, code: 'ABORTED', message: 'Voice start aborted' };
    }

    if (!started.ok) {
      if (activeSession === session) activeSession = null;
      if (started.code === 'MICROPHONE_PERMISSION_DENIED') {
        patch({
          starting: false,
          capturing: false,
          micPermissionDenied: true,
          lastError: started.message ?? null,
        });
        return { ok: false, code: 'MICROPHONE_PERMISSION_DENIED', message: started.message };
      }
      if (started.code === 'MODEL_NOT_PREPARED') {
        const msg = isEn
          ? 'Local SenseVoice model is not prepared yet. Download or import it in Settings → Live Voice Models.'
          : '本地 SenseVoice 模型尚未准备，请先前往「设置 → 实时语音模型与麦克风」按需下载或离线导入。';
        orchestrator.setError(msg);
        patch({ starting: false, capturing: false, lastError: msg });
        return { ok: false, code: 'MODEL_NOT_PREPARED', message: msg };
      }
      const msg = started.message
        || (isEn ? 'Unable to start Live Voice Listening.' : '无法启动实时语音监听，请检查麦克风与语音引擎状态。');
      orchestrator.setError(msg);
      patch({ starting: false, capturing: false, lastError: msg });
      return { ok: false, code: 'START_FAILED', message: msg };
    }

    patch({
      starting: false,
      capturing: true,
      micPermissionDenied: false,
      activeMode: mode,
      lastError: null,
    });
    return { ok: true };
  };

  const toggleCapture = async (
    toggleOptions: {
      mode?: VoiceListeningMode;
      sessionId?: string | null;
      workspaceId?: string | null;
      env?: HostEnvironmentPort;
    } = {},
  ): Promise<LiveVoiceControllerStartResult | { ok: true }> => {
    if (snapshot.capturing || snapshot.starting || activeSession?.isActive() || orchestrator.getSnapshot().listening) {
      await stopCapture({ env: toggleOptions.env });
      return { ok: true };
    }
    return startCapture(toggleOptions);
  };

  const setVoiceListeningEnabled = async (
    enabled: boolean,
    opts: { env?: HostEnvironmentPort } = {},
  ): Promise<LiveVoiceControllerStartResult | { ok: true }> => {
    if (!enabled) {
      await stopCapture({ disablePref: true, env: opts.env });
      return { ok: true };
    }
    return startCapture({ enablePrefIfNeeded: true, env: opts.env });
  };

  const setSubmitMode = async (
    mode: DesktopVoiceSubmitMode,
    opts: { env?: HostEnvironmentPort } = {},
  ): Promise<void> => {
    if (mode !== 'auto-countdown' && mode !== 'draft-only') return;
    orchestrator.setSubmitMode(mode);
    patch({ submitMode: mode });
    const capBridge = resolveEnv(opts.env).getDesktopBridge()?.capabilities;
    if (capBridge && typeof capBridge.update === 'function') {
      await capBridge.update({ voiceSubmitMode: mode }).catch(() => {});
    }
  };

  const start = (env: HostEnvironmentPort = getDefaultHostEnvironmentPort()): (() => void) => {
    activeEnv = env;
    mounted = true;
    const cleanups: Array<() => void> = [];

    orchestrator.setLocale(resolveRouteContext(wb).locale);
    orchestrator.setBeforeVoiceSubmitHandler(async () => {
      if (inkStore.getSnapshot().activeMode === 'capture') {
        await inkStore.commitActiveCaptureAndWait({ reason: 'voice-final' }, env);
      }
    });
    subtitleBridge.setVoiceStopHandler(() => stopCapture({ env }));

    cleanups.push(wb.store.subscribe(syncContextFromWorkbench));
    cleanups.push(
      orchestrator.subscribe(() => {
        const orchSnap = orchestrator.getSnapshot();
        const stillCapturing = Boolean(activeSession?.isActive() && orchSnap.listening);
        patch({
          capturing: stillCapturing,
          submitMode: orchSnap.submitMode,
          activeMode: orchSnap.mode,
        });
      }),
    );

    const capBridge = env.getDesktopBridge()?.capabilities;
    if (capBridge) {
      if (typeof capBridge.get === 'function') {
        void Promise.resolve(capBridge.get())
          .then((cap) => {
            if (!mounted || !cap) return;
            if (cap.prefs.voiceSubmitMode) {
              orchestrator.setSubmitMode(cap.prefs.voiceSubmitMode);
            }
            patch({
              configuredProvider: cap.prefs.voiceAsrProvider,
              submitMode: cap.prefs.voiceSubmitMode,
            });
          })
          .catch(() => {});
      }
      if (typeof capBridge.onChange === 'function') {
        cleanups.push(
          capBridge.onChange((cap) => {
            if (!cap) return;
            if (cap.prefs?.voiceSubmitMode && cap.prefs.voiceSubmitMode !== orchestrator.getSnapshot().submitMode) {
              orchestrator.setSubmitMode(cap.prefs.voiceSubmitMode);
            }
            patch({
              configuredProvider: cap.prefs?.voiceAsrProvider ?? snapshot.configuredProvider,
              submitMode: cap.prefs?.voiceSubmitMode ?? snapshot.submitMode,
            });
            if ((!cap.effective?.voiceListeningEnabled || cap.safeMode) && (snapshot.capturing || snapshot.starting || activeSession?.isActive())) {
              void stopCapture({ env });
            }
          }),
        );
      }
    }

    cleanups.push(
      subscribePerceptionEmergencyStop(() => {
        void stopCapture({ env });
      }),
    );

    return () => {
      mounted = false;
      for (const off of cleanups) {
        try {
          off();
        } catch {
          /* ignore cleanup errors */
        }
      }
      orchestrator.setBeforeVoiceSubmitHandler(null);
      subtitleBridge.setVoiceStopHandler(null);
      void stopCapture({ env });
      activeEnv = null;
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
    isMounted: () => mounted,
    isCapturing: () => Boolean(snapshot.capturing || activeSession?.isActive()),
    startCapture,
    stopCapture,
    toggleCapture,
    setVoiceListeningEnabled,
    setSubmitMode,
    clearMicPermissionDenied() {
      if (snapshot.micPermissionDenied) {
        patch({ micPermissionDenied: false });
      }
    },
    reset() {
      opEpoch += 1;
      const prev = activeSession;
      activeSession = null;
      if (prev) void prev.stop().catch(() => {});
      mounted = false;
      activeEnv = null;
      snapshot = buildInitialSnapshot();
      emit();
    },
  };
}

export const liveVoiceController: LiveVoiceController = createLiveVoiceController();

export function useLiveVoiceControllerSnapshot(
  controller: LiveVoiceController = liveVoiceController,
): LiveVoiceControllerSnapshot {
  return useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
}
