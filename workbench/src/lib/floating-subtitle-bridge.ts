/**
 * Cross-Window Floating Subtitle Bar Synchronization & Action Relay Bridge
 * (ADR-0040 §5 / #314).
 *
 * Independent `useSyncExternalStore` coordinator with ZERO external `useWorkbench.setState` calls.
 * - Pushes sanitized real-time voice captions, bound session/canvas labels, high-impact
 *   1.2 s countdown previews, Canvas target catalogs, pending Screen Ink snapshot counts,
 *   pending Runtime Host Approval alerts (`approval` + `question`/`cua-app-access`),
 *   three workbench themes, and zh/en locale to Electron Main (`overlays.syncSubtitleBar`).
 * - Subscribes to authoritative `overlays.onSubtitleBarEvent` updates so `InlineVoiceBar`
 *   yields cleanly whenever the floating bar is visible (zero duplicate subtitle bars) and
 *   relays allowlisted floating bar interactions back to `voiceOrchestrator` & canvas router.
 * - Halts active live voice capture synchronously upon mute, emergency pause-all, or capability
 *   disablement.
 */
import { useSyncExternalStore } from 'react';
import {
  normalizeFloatingSubtitleAction,
  type FloatingSubtitleAction,
} from '../../../packages/workbench-protocols/src/floating-subtitle-contract.mjs';
import { hasPendingRuntimeHostApproval } from '../../../packages/workbench-protocols/src/voice-runtime-contract.mjs';
import { defaultWorkbench, type WorkbenchStoreInstance } from '../store.ts';
import {
  buildCanvasVoiceCatalog,
  inspectCanvasPendingApprovals,
  overrideCanvasVoiceCountdownTarget,
  overrideCanvasVoiceCountdownToNote,
  overrideCanvasVoiceCountdownToThought,
} from './canvas-voice-router.ts';
import { cuaActivityStore, type CuaActivityStore } from './cua-activity-slice.ts';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
} from './host-environment-port.ts';
import { subscribePerceptionEmergencyStop } from './perception-emergency-stop.ts';
import { screenInkStore, type ScreenInkStore } from './screen-ink-store.ts';
import { sessionLabel } from './session-label.ts';
import { sessionTurnRegistry, type SessionTurnSnapshot } from './session-turn-registry.ts';
import { voiceOrchestrator, type VoiceOrchestrator } from './voice-orchestrator-store.ts';

export interface FloatingSubtitleBridgeSnapshot {
  readonly floatingVisible: boolean;
  readonly lastVisibilityReason: string;
}

export interface CreateFloatingSubtitleBridgeOptions {
  orchestrator?: VoiceOrchestrator;
  inkStore?: ScreenInkStore;
  cuaStore?: CuaActivityStore;
  workbenchStore?: WorkbenchStoreInstance;
  getSessionApprovals?: (sessionId: string | null) => SessionTurnSnapshot['approvals'];
  subscribeSessionTurns?: (listener: () => void) => () => void;
  onStopVoiceCapture?: () => Promise<void> | void;
}

export interface FloatingSubtitleSessionOption {
  readonly id: string;
  readonly title: string;
}

export interface FloatingSubtitleBridge {
  getSnapshot(): FloatingSubtitleBridgeSnapshot;
  subscribe(listener: () => void): () => void;
  start(env?: HostEnvironmentPort): () => void;
  syncNow(): void;
  setVoiceStopHandler(handler: (() => Promise<void> | void) | null): void;
  setBoundSessionTitleResolver(resolver: ((sessionId: string | null) => string) | null): void;
  setAvailableSessions(sessions: readonly FloatingSubtitleSessionOption[]): void;
  setSessionSwitchHandler(handler: ((sessionId: string) => void) | null): void;
  reset(): void;
}

export function createFloatingSubtitleBridge(
  options: CreateFloatingSubtitleBridgeOptions = {},
): FloatingSubtitleBridge {
  const orchestrator = options.orchestrator ?? voiceOrchestrator;
  const inkStore = options.inkStore ?? screenInkStore;
  const cuaStore = options.cuaStore ?? cuaActivityStore;
  const wb = options.workbenchStore ?? defaultWorkbench;
  const getSessionApprovals = options.getSessionApprovals
    ?? ((sessionId: string | null) => sessionTurnRegistry.getSessionSnapshot(sessionId).approvals);
  const subscribeSessionTurns = options.subscribeSessionTurns
    ?? ((listener: () => void) => sessionTurnRegistry.subscribe(listener));

  const listeners = new Set<() => void>();
  let snapshot: FloatingSubtitleBridgeSnapshot = Object.freeze({
    floatingVisible: false,
    lastVisibilityReason: 'initial',
  });

  let activeEnv: HostEnvironmentPort | null = null;
  let lastSyncedSignature: string | null = null;
  let stopVoiceHandler: (() => Promise<void> | void) | null = options.onStopVoiceCapture ?? null;
  let sessionTitleResolver: ((sessionId: string | null) => string) | null = null;
  let availableSessions: readonly FloatingSubtitleSessionOption[] = Object.freeze([]);
  let sessionSwitchHandler: ((sessionId: string) => void) | null = null;

  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* isolate subscriber errors */
      }
    }
  };

  const setFloatingVisible = (visible: boolean, reason: string) => {
    if (snapshot.floatingVisible === visible && snapshot.lastVisibilityReason === reason) return;
    snapshot = Object.freeze({
      floatingVisible: visible,
      lastVisibilityReason: reason,
    });
    emit();
  };

  const stopActiveVoice = () => {
    try {
      const res = stopVoiceHandler?.();
      if (res && typeof (res as Promise<void>).catch === 'function') {
        void (res as Promise<void>).catch(() => {});
      }
    } catch {
      /* isolate capture teardown errors */
    }
    if (orchestrator.getSnapshot().listening) {
      orchestrator.stopListening();
    }
  };

  const buildSyncPayload = (): Record<string, unknown> => {
    const voiceSnap = orchestrator.getSnapshot();
    const inkSnap = inkStore.getSnapshot();
    const cuaSnap = cuaStore.getSnapshot();
    const wbState = wb.store.getState();
    const isEn = wbState.locale === 'en';

    const matchedSession = voiceSnap.boundSessionId
      ? availableSessions.find((item) => item.id === voiceSnap.boundSessionId)
      : undefined;
    const boundTargetLabel = voiceSnap.mode === 'canvas'
      ? (wbState.projectName || (isEn ? 'Active Canvas' : '当前画布'))
      : (matchedSession?.title
        || sessionTitleResolver?.(voiceSnap.boundSessionId)
        || (voiceSnap.boundSessionId
          ? sessionLabel({ id: voiceSnap.boundSessionId })
          : (isEn ? 'Active session' : '当前会话')));

    let pendingApprovalCount = 0;
    let pendingApprovalIncludesCua = false;

    if (voiceSnap.mode === 'canvas') {
      const canvasCheck = inspectCanvasPendingApprovals(wbState, {
        cuaPendingApprovals: cuaSnap.pendingApprovals,
      });
      pendingApprovalCount = canvasCheck.count;
      pendingApprovalIncludesCua = canvasCheck.includesCuaAppAccess;
    } else {
      const sessionCheck = hasPendingRuntimeHostApproval(getSessionApprovals(voiceSnap.boundSessionId));
      pendingApprovalCount = sessionCheck.count;
      pendingApprovalIncludesCua = sessionCheck.includesCuaAppAccess;
      for (const pending of cuaSnap.pendingApprovals) {
        if (!pending) continue;
        if (voiceSnap.boundSessionId && pending.sessionId && pending.sessionId !== voiceSnap.boundSessionId) {
          continue;
        }
        pendingApprovalCount += 1;
        if (pending.approvalType === 'cua-app-access' || pending.toolName === 'cua-app-access') {
          pendingApprovalIncludesCua = true;
        }
      }
    }

    if (voiceSnap.approvalBlockedNotice) {
      pendingApprovalCount = Math.max(pendingApprovalCount, voiceSnap.approvalBlockedNotice.approvalCount);
      if (voiceSnap.approvalBlockedNotice.includesCuaAppAccess) {
        pendingApprovalIncludesCua = true;
      }
    }

    const canvasTargets = voiceSnap.mode === 'canvas'
      ? buildCanvasVoiceCatalog(wbState).map((entry) => ({
          nodeId: entry.nodeId,
          title: entry.title,
        }))
      : [];

    return {
      listening: voiceSnap.listening,
      mode: voiceSnap.mode,
      phase: voiceSnap.phase,
      submitMode: voiceSnap.submitMode,
      boundTargetLabel,
      boundSessionId: voiceSnap.boundSessionId,
      availableSessions: voiceSnap.mode === 'session' ? availableSessions : [],
      providerId: voiceSnap.providerId,
      partialText: voiceSnap.partialText,
      finalText: voiceSnap.finalText,
      countdownAction: voiceSnap.countdownAction
        ? {
            id: voiceSnap.countdownAction.id,
            kind: voiceSnap.countdownAction.kind,
            label: voiceSnap.countdownAction.label,
            targetLabel: voiceSnap.countdownAction.targetLabel,
            targetNodeId: voiceSnap.countdownAction.targetNodeId ?? null,
            text: voiceSnap.countdownAction.text,
            highImpact: Boolean(voiceSnap.countdownAction.highImpact),
          }
        : null,
      countdownTotalMs: voiceSnap.countdownTotalMs,
      countdownRemainingMs: voiceSnap.countdownRemainingMs,
      countdownStartedAt: voiceSnap.countdownStartedAt,
      softPaused: voiceSnap.softPaused,
      hasInterruptNotice: Boolean(voiceSnap.interruptNotice),
      approvalBlocked: voiceSnap.approvalBlockedNotice
        ? {
            approvalCount: voiceSnap.approvalBlockedNotice.approvalCount,
            includesCuaAppAccess: voiceSnap.approvalBlockedNotice.includesCuaAppAccess,
            verbalApprovalAttempt: voiceSnap.approvalBlockedNotice.verbalApprovalAttempt,
          }
        : null,
      pendingApprovalCount,
      pendingApprovalIncludesCua,
      pendingInkCount: inkSnap.pendingSnapshots.length,
      screenInkActive: inkSnap.activeMode === 'capture',
      canvasTargets,
      error: voiceSnap.error,
      theme: wbState.theme,
      locale: wbState.locale,
    };
  };

  const syncNow = () => {
    const overlays = activeEnv?.getDesktopBridge()?.overlays;
    if (!overlays || typeof overlays.syncSubtitleBar !== 'function') return;
    const payload = buildSyncPayload();
    const signature = JSON.stringify(payload);
    if (signature === lastSyncedSignature) return;
    lastSyncedSignature = signature;
    void Promise.resolve(overlays.syncSubtitleBar(payload)).catch(() => {});
  };

  const handleAction = (rawAction: unknown) => {
    const action: FloatingSubtitleAction | null = normalizeFloatingSubtitleAction(rawAction);
    if (!action) return;

    switch (action.kind) {
      case 'cancel-countdown':
        orchestrator.cancelCountdown();
        return;
      case 'send-now':
        void orchestrator.commitCountdownNow();
        return;
      case 'toggle-submit-mode': {
        const nextMode = orchestrator.getSnapshot().submitMode === 'draft-only'
          ? 'auto-countdown'
          : 'draft-only';
        orchestrator.setSubmitMode(nextMode);
        const capBridge = activeEnv?.getDesktopBridge()?.capabilities;
        if (capBridge && typeof capBridge.update === 'function') {
          void capBridge.update({ voiceSubmitMode: nextMode }).catch(() => {});
        }
        return;
      }
      case 'mute-voice':
        stopActiveVoice();
        return;
      case 'switch-session':
        orchestrator.bindSession(action.sessionId);
        sessionSwitchHandler?.(action.sessionId);
        syncNow();
        return;
      case 'override-target-node':
        overrideCanvasVoiceCountdownTarget(orchestrator, wb, action.nodeId);
        return;
      case 'override-create-thought':
        overrideCanvasVoiceCountdownToThought(orchestrator, wb);
        return;
      case 'override-create-note':
        overrideCanvasVoiceCountdownToNote(orchestrator, wb);
        return;
      case 'dismiss-notices':
        orchestrator.dismissNotices();
        return;
      case 'focus-main-window':
      case 'start-screen-ink':
        // Main process handles focus-main-window & start-screen-ink directly; zero verbal approval allowed
        return;
      default:
        return;
    }
  };

  const start = (env: HostEnvironmentPort = getDefaultHostEnvironmentPort()): (() => void) => {
    activeEnv = env;
    lastSyncedSignature = null;

    const cleanups: Array<() => void> = [];
    cleanups.push(orchestrator.subscribe(syncNow));
    cleanups.push(inkStore.subscribe(syncNow));
    cleanups.push(cuaStore.subscribe(syncNow));
    cleanups.push(subscribeSessionTurns(() => {
      const voiceSnap = orchestrator.getSnapshot();
      if (!voiceSnap.listening && voiceSnap.phase === 'idle' && !snapshot.floatingVisible) return;
      syncNow();
    }));
    cleanups.push(wb.store.subscribe(() => {
      const voiceSnap = orchestrator.getSnapshot();
      if (!voiceSnap.listening && voiceSnap.phase === 'idle' && !snapshot.floatingVisible) return;
      syncNow();
    }));

    const desktop = env.getDesktopBridge();
    if (desktop?.overlays && typeof desktop.overlays.onSubtitleBarEvent === 'function') {
      cleanups.push(
        desktop.overlays.onSubtitleBarEvent((event) => {
          if (!event || typeof event !== 'object') return;
          if (event.type === 'visibility-changed') {
            setFloatingVisible(
              Boolean(event.visible),
              typeof event.reason === 'string' && event.reason ? event.reason : 'desktop-event',
            );
            return;
          }
          if (event.type === 'action') {
            handleAction(event.action);
          }
        }),
      );
    }

    if (desktop?.capabilities && typeof desktop.capabilities.onChange === 'function') {
      cleanups.push(
        desktop.capabilities.onChange((capSnap) => {
          if (!capSnap?.effective?.voiceListeningEnabled && orchestrator.getSnapshot().listening) {
            stopActiveVoice();
          }
        }),
      );
    }

    cleanups.push(
      subscribePerceptionEmergencyStop(() => {
        setFloatingVisible(false, 'emergency-stop');
        stopActiveVoice();
      }),
    );

    syncNow();

    return () => {
      for (const off of cleanups) {
        try {
          off();
        } catch {
          /* ignore cleanup errors */
        }
      }
      activeEnv = null;
      lastSyncedSignature = null;
      setFloatingVisible(false, 'stopped');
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
    syncNow,
    setVoiceStopHandler(handler) {
      stopVoiceHandler = handler;
    },
    setBoundSessionTitleResolver(resolver) {
      sessionTitleResolver = resolver;
      if (orchestrator.getSnapshot().listening || snapshot.floatingVisible) {
        syncNow();
      }
    },
    setAvailableSessions(sessions) {
      const seen = new Set<string>();
      const cleaned: FloatingSubtitleSessionOption[] = [];
      for (const item of sessions ?? []) {
        const id = typeof item?.id === 'string' ? item.id.trim() : '';
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const title = typeof item?.title === 'string' && item.title.trim() ? item.title.trim() : id;
        cleaned.push(Object.freeze({ id, title }));
      }
      availableSessions = Object.freeze(cleaned);
      if (orchestrator.getSnapshot().listening || snapshot.floatingVisible) {
        syncNow();
      }
    },
    setSessionSwitchHandler(handler) {
      sessionSwitchHandler = handler;
    },
    reset() {
      stopVoiceHandler = options.onStopVoiceCapture ?? null;
      sessionTitleResolver = null;
      availableSessions = Object.freeze([]);
      sessionSwitchHandler = null;
      lastSyncedSignature = null;
      setFloatingVisible(false, 'reset');
    },
  };
}

export const floatingSubtitleBridge: FloatingSubtitleBridge = createFloatingSubtitleBridge();

export function useFloatingSubtitleVisible(
  bridge: FloatingSubtitleBridge = floatingSubtitleBridge,
): boolean {
  return useSyncExternalStore(
    bridge.subscribe,
    () => bridge.getSnapshot().floatingVisible,
    () => bridge.getSnapshot().floatingVisible,
  );
}
