/**
 * Unified Live Voice Listening Orchestrator & Session Two-Stage Safe Interrupt Store
 * (ADR-0040 §2 / #309).
 *
 * Independent `useSyncExternalStore` store with ZERO external `useWorkbench.setState` calls.
 *
 * Enforces hard architectural boundaries:
 * 1. `partial` transcripts ONLY update transient visual captions; zero message send, tool
 *    dispatch, cancel, or graph write callbacks are ever invoked from partial events.
 * 2. Structurally isolated from Runtime Host Approval answering (`answerApproval` /
 *    `answerApprovalForm` do not exist on `VoiceSessionTurnPort`). When ANY approval is
 *    pending on the bound session (standard `confirm`/`approval` OR `form`/`question`
 *    including `cua-app-access`), spoken final utterances produce zero approval calls and
 *    zero implicit turn dispatch, surfacing a clear manual-action notice instead.
 * 3. Two-stage safe interrupt in Session Mode: sustained speech (>=300 ms) enters Stage 1
 *    soft-pause (holding undispatched client steps without killing running compute; short
 *    noise <300 ms or silence recovery restores seamlessly); confirmed non-empty final
 *    triggers Stage 2 `cancelTurn()` + explicit no-rollback warning before scheduling the
 *    new instruction.
 */
import { useSyncExternalStore } from 'react';
import type { DesktopVoiceSubmitMode } from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  VOICE_COUNTDOWN_DURATION_MS,
  VOICE_DEFAULT_MIN_SPEECH_MS,
  VOICE_SOFT_PAUSE_RECOVERY_MS,
  createNoopTtsPlaybackPort,
  hasPendingRuntimeHostApproval,
  isVoiceVerbalApprovalUtterance,
  type TtsPlaybackPort,
  type VoiceOrchestratorPhase,
} from '../../../packages/workbench-protocols/src/voice-runtime-contract.mjs';
import {
  getSessionComposerDraft,
  setSessionComposerDraft,
} from './session-draft-store.ts';
import {
  sessionTurnRegistry,
  type SendSessionTurnInput,
  type SendSessionTurnOutcome,
  type SessionTurnSnapshot,
} from './session-turn-registry.ts';

export type VoiceListeningMode = 'session' | 'canvas';

export interface VoiceVadEvent {
  readonly type: 'speech_onset' | 'speech_sustained' | 'silence' | 'noise_ignored';
  readonly durationMs?: number;
  readonly utteranceId?: string | null;
}

export interface VoicePendingAction {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly targetLabel: string | null;
  readonly targetNodeId?: string | null;
  readonly sessionId: string | null;
  readonly workspaceId: string | null;
  readonly text: string;
  readonly mode: VoiceListeningMode;
  readonly highImpact?: boolean;
  readonly payload?: Readonly<Record<string, unknown>>;
}

export interface VoiceInterruptNotice {
  readonly kind: 'external-no-rollback';
  readonly sessionId: string | null;
  readonly at: number;
}

export interface VoiceApprovalBlockedNotice {
  readonly sessionId: string | null;
  readonly approvalCount: number;
  readonly includesCuaAppAccess: boolean;
  readonly utterance: string;
  readonly verbalApprovalAttempt: boolean;
  readonly at: number;
}

export interface VoiceOrchestratorSnapshot {
  readonly listening: boolean;
  readonly mode: VoiceListeningMode;
  readonly phase: VoiceOrchestratorPhase;
  readonly submitMode: DesktopVoiceSubmitMode;
  readonly boundSessionId: string | null;
  readonly boundWorkspaceId: string | null;
  readonly partialText: string;
  readonly finalText: string | null;
  readonly countdownAction: VoicePendingAction | null;
  readonly countdownTotalMs: number;
  readonly countdownRemainingMs: number;
  readonly countdownStartedAt: number | null;
  readonly softPaused: boolean;
  readonly softPauseReason: 'speech_detected' | null;
  readonly heldClientStepsCount: number;
  readonly interruptNotice: VoiceInterruptNotice | null;
  readonly approvalBlockedNotice: VoiceApprovalBlockedNotice | null;
  readonly error: string | null;
  readonly providerId: string;
  readonly ttsActive: boolean;
}

/**
 * Narrow session turn port strictly OMITTING `answerApproval` and `answerApprovalForm`
 * so voice pipelines are structurally incapable of approving Runtime Host Approvals.
 */
export interface VoiceSessionTurnPort {
  getSessionSnapshot(sessionId: string | null | undefined): Pick<SessionTurnSnapshot, 'sending' | 'approvals'>;
  subscribeSession?(sessionId: string | null | undefined, listener: () => void): () => void;
  sendTurn(input: SendSessionTurnInput): Promise<SendSessionTurnOutcome>;
  cancelTurn(sessionId: string | null): Promise<void>;
}

export interface VoiceDraftPort {
  getDraft(workspaceId: string | null, sessionId: string | null): string;
  setDraft(workspaceId: string | null, sessionId: string | null, text: string): void;
}

export interface VoiceClockPort {
  now(): number;
  setTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout> | number;
  clearTimeout(id: ReturnType<typeof setTimeout> | number): void;
}

export type VoiceTurnContextResolver = (input: {
  sessionId: string | null;
  workspaceId: string | null;
  text: string;
}) => SendSessionTurnInput | null;

export type VoiceCanvasRouterHook = (input: {
  text: string;
  workspaceId: string | null;
  sessionId: string | null;
}) => Promise<Omit<VoicePendingAction, 'id' | 'text' | 'mode' | 'sessionId' | 'workspaceId'>>
  | Omit<VoicePendingAction, 'id' | 'text' | 'mode' | 'sessionId' | 'workspaceId'>;

export interface VoiceCanvasApprovalCheck {
  readonly pending: boolean;
  readonly count: number;
  readonly includesCuaAppAccess: boolean;
  readonly sessionId?: string | null;
}

export type VoiceCanvasApprovalInspector = () => VoiceCanvasApprovalCheck;
export type VoiceCanvasRunningInspector = () => boolean;

export interface VoiceFinalOutcome {
  readonly outcome:
    | 'ignored_not_listening'
    | 'ignored_empty'
    | 'blocked_pending_approval'
    | 'filled_draft'
    | 'scheduled_countdown'
    | 'interrupted_and_scheduled'
    | 'interrupted_and_draft'
    | 'superseded';
  readonly actionId?: string;
}

export interface CreateVoiceOrchestratorOptions {
  sessionTurnPort?: VoiceSessionTurnPort;
  draftPort?: VoiceDraftPort;
  clock?: VoiceClockPort;
  ttsPort?: TtsPlaybackPort;
  countdownMs?: number;
  minSpeechMs?: number;
  softPauseRecoveryMs?: number;
  locale?: 'zh' | 'en';
  getLocale?: () => 'zh' | 'en';
  resolveTurnContext?: VoiceTurnContextResolver;
  canvasRouterHook?: VoiceCanvasRouterHook;
  canvasApprovalInspector?: VoiceCanvasApprovalInspector;
  canvasHasRunningTurn?: VoiceCanvasRunningInspector;
  onExecuteAction?: (action: VoicePendingAction) => Promise<void> | void;
  onDraftApplied?: (input: { workspaceId: string | null; sessionId: string | null; text: string }) => void;
  onOverlaySync?: (snapshot: VoiceOrchestratorSnapshot) => void;
  beforeVoiceSubmit?: (input: { mode: VoiceListeningMode; text: string }) => Promise<void> | void;
}

export interface VoiceOrchestrator {
  getSnapshot(): VoiceOrchestratorSnapshot;
  subscribe(listener: () => void): () => void;
  startListening(input: {
    mode: VoiceListeningMode;
    sessionId: string | null;
    workspaceId: string | null;
    providerId?: string;
  }): void;
  stopListening(): void;
  setContext(input: {
    mode: VoiceListeningMode;
    sessionId: string | null;
    workspaceId: string | null;
  }): void;
  bindSession(sessionId: string | null, workspaceId?: string | null): void;
  setSubmitMode(mode: DesktopVoiceSubmitMode): void;
  setLocale(locale: 'zh' | 'en'): void;
  setProviderId(providerId: string): void;
  setError(error: string | null): void;
  recordInterruptNotice(sessionId?: string | null): void;
  dismissNotices(): void;
  setTurnContextResolver(resolver: VoiceTurnContextResolver | null): void;
  setDraftAppliedHandler(
    handler: ((input: { workspaceId: string | null; sessionId: string | null; text: string }) => void) | null,
  ): void;
  setBeforeVoiceSubmitHandler(
    handler: ((input: { mode: VoiceListeningMode; text: string }) => Promise<void> | void) | null,
  ): void;
  setCanvasHooks(hooks: {
    router?: VoiceCanvasRouterHook | null;
    executor?: ((action: VoicePendingAction) => Promise<void> | void) | null;
    approvalInspector?: VoiceCanvasApprovalInspector | null;
    hasRunningTurn?: VoiceCanvasRunningInspector | null;
  }): void;
  handleVadEvent(event: VoiceVadEvent): void;
  handlePartialTranscript(text: string): void;
  handleFinalTranscript(text: string): Promise<VoiceFinalOutcome>;
  cancelCountdown(): void;
  commitCountdownNow(): Promise<void>;
  overrideCountdownAction(
    patch: Partial<Pick<VoicePendingAction, 'kind' | 'label' | 'targetLabel' | 'targetNodeId' | 'highImpact' | 'payload' | 'text'>>,
  ): void;
  runOrHoldClientStep(step: () => void): boolean;
  reset(): void;
}

const DEFAULT_CLOCK: VoiceClockPort = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>),
};

const DEFAULT_DRAFT_PORT: VoiceDraftPort = {
  getDraft: (wsId, sId) => getSessionComposerDraft(wsId, sId),
  setDraft: (wsId, sId, text) => setSessionComposerDraft(wsId, sId, text),
};

export function createVoiceOrchestrator(options: CreateVoiceOrchestratorOptions = {}): VoiceOrchestrator {
  const getSessionTurnPort = (): VoiceSessionTurnPort => options.sessionTurnPort ?? sessionTurnRegistry;
  const draftPort: VoiceDraftPort = options.draftPort ?? DEFAULT_DRAFT_PORT;
  const clock: VoiceClockPort = options.clock ?? DEFAULT_CLOCK;
  const ttsPort: TtsPlaybackPort = options.ttsPort ?? createNoopTtsPlaybackPort();
  const countdownMs = Math.max(100, options.countdownMs ?? VOICE_COUNTDOWN_DURATION_MS);
  const minSpeechMs = Math.max(50, options.minSpeechMs ?? VOICE_DEFAULT_MIN_SPEECH_MS);
  const softPauseRecoveryMs = Math.max(100, options.softPauseRecoveryMs ?? VOICE_SOFT_PAUSE_RECOVERY_MS);

  let resolveTurnContext: VoiceTurnContextResolver | null = options.resolveTurnContext ?? null;
  let canvasRouterHook: VoiceCanvasRouterHook | null = options.canvasRouterHook ?? null;
  let canvasApprovalInspector: VoiceCanvasApprovalInspector | null = options.canvasApprovalInspector ?? null;
  let canvasHasRunningTurn: VoiceCanvasRunningInspector | null = options.canvasHasRunningTurn ?? null;
  let onExecuteAction: ((action: VoicePendingAction) => Promise<void> | void) | null = options.onExecuteAction ?? null;
  let onDraftApplied: ((input: { workspaceId: string | null; sessionId: string | null; text: string }) => void) | null =
    options.onDraftApplied ?? null;
  let beforeVoiceSubmit: ((input: { mode: VoiceListeningMode; text: string }) => Promise<void> | void) | null =
    options.beforeVoiceSubmit ?? null;
  let currentLocale: 'zh' | 'en' = options.locale === 'en' ? 'en' : 'zh';
  const resolveLocale = (): 'zh' | 'en' => {
    const resolved = options.getLocale?.();
    return resolved === 'en' ? 'en' : (resolved === 'zh' ? 'zh' : currentLocale);
  };
  const defaultSessionSubmitLabel = () =>
    resolveLocale() === 'en' ? 'Send to current session' : '发送到当前会话';
  const defaultCanvasThoughtLabel = () =>
    resolveLocale() === 'en' ? 'New thought node' : '新建思维节点';

  const listeners = new Set<() => void>();
  let actionSeq = 0;
  let countdownEpoch = 0;
  let countdownTimer: ReturnType<typeof setTimeout> | number | null = null;
  let softPauseRecoveryTimer: ReturnType<typeof setTimeout> | number | null = null;
  let heldClientSteps: Array<() => void> = [];

  const buildInitialSnapshot = (): VoiceOrchestratorSnapshot =>
    Object.freeze({
      listening: false,
      mode: 'session',
      phase: 'idle',
      submitMode: 'auto-countdown',
      boundSessionId: null,
      boundWorkspaceId: null,
      partialText: '',
      finalText: null,
      countdownAction: null,
      countdownTotalMs: countdownMs,
      countdownRemainingMs: 0,
      countdownStartedAt: null,
      softPaused: false,
      softPauseReason: null,
      heldClientStepsCount: 0,
      interruptNotice: null,
      approvalBlockedNotice: null,
      error: null,
      providerId: 'sensevoice-local',
      ttsActive: ttsPort.isSpeaking(),
    });

  let snapshot: VoiceOrchestratorSnapshot = buildInitialSnapshot();

  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* isolate subscriber errors */
      }
    }
    try {
      options.onOverlaySync?.(snapshot);
    } catch {
      /* ignore overlay sync errors */
    }
  };

  const patchSnapshot = (patch: Partial<VoiceOrchestratorSnapshot>) => {
    snapshot = Object.freeze({
      ...snapshot,
      ...patch,
      ttsActive: ttsPort.isSpeaking(),
    });
    emit();
  };

  const clearCountdownTimer = () => {
    if (countdownTimer !== null) {
      clock.clearTimeout(countdownTimer);
      countdownTimer = null;
    }
  };

  const clearSoftPauseRecoveryTimer = () => {
    if (softPauseRecoveryTimer !== null) {
      clock.clearTimeout(softPauseRecoveryTimer);
      softPauseRecoveryTimer = null;
    }
  };

  const flushHeldClientSteps = () => {
    const queued = heldClientSteps;
    heldClientSteps = [];
    for (const step of queued) {
      try {
        step();
      } catch {
        /* isolate client step errors */
      }
    }
  };

  const dropHeldClientSteps = () => {
    heldClientSteps = [];
  };

  const invalidatePendingCountdown = ({ preserveDraft }: { preserveDraft: boolean }) => {
    countdownEpoch += 1;
    clearCountdownTimer();
    const pending = snapshot.countdownAction;
    if (preserveDraft && pending && pending.mode === 'session' && pending.text.trim()) {
      draftPort.setDraft(pending.workspaceId, pending.sessionId, pending.text);
      onDraftApplied?.({
        workspaceId: pending.workspaceId,
        sessionId: pending.sessionId,
        text: pending.text,
      });
    }
    return pending;
  };

  const exitSoftPauseAndResume = () => {
    clearSoftPauseRecoveryTimer();
    if (!snapshot.softPaused) return;
    flushHeldClientSteps();
    patchSnapshot({
      softPaused: false,
      softPauseReason: null,
      heldClientStepsCount: 0,
    });
  };

  const scheduleCountdown = (action: VoicePendingAction, extraPatch: Partial<VoiceOrchestratorSnapshot> = {}) => {
    countdownEpoch += 1;
    const myEpoch = countdownEpoch;
    clearCountdownTimer();
    const startedAt = clock.now();
    patchSnapshot({
      ...extraPatch,
      phase: 'countdown_pending',
      partialText: '',
      finalText: action.text,
      countdownAction: action,
      countdownTotalMs: countdownMs,
      countdownRemainingMs: countdownMs,
      countdownStartedAt: startedAt,
      error: null,
    });

    countdownTimer = clock.setTimeout(() => {
      if (myEpoch !== countdownEpoch) return;
      countdownTimer = null;
      void executePendingAction(action, myEpoch);
    }, countdownMs);
  };

  const executePendingAction = async (action: VoicePendingAction, expectedEpoch: number): Promise<void> => {
    if (expectedEpoch !== countdownEpoch) return;
    // Invalidate epoch immediately so neither duplicate click nor timer can run twice
    countdownEpoch += 1;
    clearCountdownTimer();

    // Final safety re-check before submission/execution: never run past a newly arrived Runtime Host Approval
    if (action.mode === 'session') {
      const liveSnap = getSessionTurnPort().getSessionSnapshot(action.sessionId);
      const approvalCheck = hasPendingRuntimeHostApproval(liveSnap.approvals);
      if (approvalCheck.pending) {
        patchSnapshot({
          phase: 'idle',
          countdownAction: null,
          countdownRemainingMs: 0,
          countdownStartedAt: null,
          approvalBlockedNotice: Object.freeze({
            sessionId: action.sessionId,
            approvalCount: approvalCheck.count,
            includesCuaAppAccess: approvalCheck.includesCuaAppAccess,
            utterance: action.text,
            verbalApprovalAttempt: isVoiceVerbalApprovalUtterance(action.text),
            at: clock.now(),
          }),
        });
        return;
      }
    } else if (action.mode === 'canvas' && canvasApprovalInspector) {
      const approvalCheck = canvasApprovalInspector();
      if (approvalCheck.pending) {
        patchSnapshot({
          phase: 'idle',
          countdownAction: null,
          countdownRemainingMs: 0,
          countdownStartedAt: null,
          approvalBlockedNotice: Object.freeze({
            sessionId: approvalCheck.sessionId ?? action.sessionId,
            approvalCount: approvalCheck.count,
            includesCuaAppAccess: approvalCheck.includesCuaAppAccess,
            utterance: action.text,
            verbalApprovalAttempt: isVoiceVerbalApprovalUtterance(action.text),
            at: clock.now(),
          }),
        });
        return;
      }
    }

    patchSnapshot({
      phase: 'executing',
      countdownAction: null,
      countdownRemainingMs: 0,
      countdownStartedAt: null,
      error: null,
    });

    try {
      if (beforeVoiceSubmit) {
        await Promise.resolve(beforeVoiceSubmit({ mode: action.mode, text: action.text })).catch(() => {});
      }
      if (action.mode === 'canvas' || (action.kind !== 'session_submit' && onExecuteAction)) {
        if (onExecuteAction) {
          await onExecuteAction(action);
        }
      } else {
        const turnInput = resolveTurnContext
          ? resolveTurnContext({
              sessionId: action.sessionId,
              workspaceId: action.workspaceId,
              text: action.text,
            })
          : null;
        if (turnInput) {
          // Clear draft when voice submits directly
          draftPort.setDraft(action.workspaceId, action.sessionId, '');
          const restoreDraftAndReportError = (message: string) => {
            if (!draftPort.getDraft(action.workspaceId, action.sessionId).trim()) {
              draftPort.setDraft(action.workspaceId, action.sessionId, action.text);
              onDraftApplied?.({
                workspaceId: action.workspaceId,
                sessionId: action.sessionId,
                text: action.text,
              });
            }
            patchSnapshot({
              phase: snapshot.phase === 'executing' ? 'idle' : snapshot.phase,
              error: message,
            });
          };
          const settled = Promise.resolve()
            .then(() => getSessionTurnPort().sendTurn(turnInput))
            .then(
              (outcome) => {
                if (outcome && outcome.ok === false && !outcome.cancelled) {
                  const fallbackMsg = resolveLocale() === 'en'
                    ? (outcome.reason === 'session_busy'
                      ? 'Session is busy; voice draft preserved.'
                      : 'Failed to send voice turn; draft preserved.')
                    : (outcome.reason === 'session_busy'
                      ? '当前会话仍在运行，已保留语音草稿。'
                      : '语音发送失败，已保留草稿。');
                  restoreDraftAndReportError(outcome.error ?? fallbackMsg);
                }
              },
              (err) => {
                restoreDraftAndReportError(err instanceof Error ? err.message : String(err));
              },
            );
          // Let immediate rejection / session_busy settle before returning without blocking long-running turns
          await Promise.race([
            settled,
            Promise.resolve().then(() => {}).then(() => {}).then(() => {}),
          ]);
        } else {
          draftPort.setDraft(action.workspaceId, action.sessionId, action.text);
          onDraftApplied?.({
            workspaceId: action.workspaceId,
            sessionId: action.sessionId,
            text: action.text,
          });
        }
      }
      patchSnapshot({
        phase: 'idle',
      });
    } catch (error) {
      if (action.mode === 'session' && action.text.trim()) {
        draftPort.setDraft(action.workspaceId, action.sessionId, action.text);
        onDraftApplied?.({
          workspaceId: action.workspaceId,
          sessionId: action.sessionId,
          text: action.text,
        });
      }
      patchSnapshot({
        phase: 'idle',
        error: error instanceof Error ? error.message : String(error),
      });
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
    startListening({ mode, sessionId, workspaceId, providerId }) {
      clearSoftPauseRecoveryTimer();
      dropHeldClientSteps();
      invalidatePendingCountdown({ preserveDraft: false });
      patchSnapshot({
        listening: true,
        mode,
        phase: 'idle',
        boundSessionId: sessionId,
        boundWorkspaceId: workspaceId,
        partialText: '',
        finalText: null,
        countdownAction: null,
        countdownRemainingMs: 0,
        countdownStartedAt: null,
        softPaused: false,
        softPauseReason: null,
        heldClientStepsCount: 0,
        approvalBlockedNotice: null,
        error: null,
        ...(providerId ? { providerId } : {}),
      });
    },
    stopListening() {
      clearSoftPauseRecoveryTimer();
      if (snapshot.softPaused) {
        flushHeldClientSteps();
      } else {
        dropHeldClientSteps();
      }
      invalidatePendingCountdown({ preserveDraft: true });
      patchSnapshot({
        listening: false,
        phase: 'idle',
        partialText: '',
        countdownAction: null,
        countdownRemainingMs: 0,
        countdownStartedAt: null,
        softPaused: false,
        softPauseReason: null,
        heldClientStepsCount: 0,
      });
    },
    setContext({ mode, sessionId, workspaceId }) {
      const modeChanged = mode !== snapshot.mode;
      const targetChanged = modeChanged
        || sessionId !== snapshot.boundSessionId
        || workspaceId !== snapshot.boundWorkspaceId;
      if (!targetChanged) return;
      if (snapshot.phase === 'countdown_pending') {
        invalidatePendingCountdown({ preserveDraft: false });
      }
      if (snapshot.softPaused) {
        exitSoftPauseAndResume();
      }
      patchSnapshot({
        mode,
        boundSessionId: sessionId,
        boundWorkspaceId: workspaceId,
        ...(snapshot.phase === 'countdown_pending'
          ? {
              phase: 'idle',
              countdownAction: null,
              countdownRemainingMs: 0,
              countdownStartedAt: null,
            }
          : {}),
      });
    },
    bindSession(sessionId, workspaceId) {
      const targetChanged = sessionId !== snapshot.boundSessionId;
      if (targetChanged && snapshot.phase === 'countdown_pending') {
        invalidatePendingCountdown({ preserveDraft: false });
      }
      if (targetChanged && snapshot.softPaused) {
        exitSoftPauseAndResume();
      }
      patchSnapshot({
        boundSessionId: sessionId,
        ...(workspaceId !== undefined ? { boundWorkspaceId: workspaceId } : {}),
        ...(targetChanged && snapshot.phase === 'countdown_pending'
          ? {
              phase: 'idle',
              countdownAction: null,
              countdownRemainingMs: 0,
              countdownStartedAt: null,
            }
          : {}),
      });
    },
    setSubmitMode(mode) {
      if (mode !== 'auto-countdown' && mode !== 'draft-only') return;
      if (mode === 'draft-only' && snapshot.phase === 'countdown_pending') {
        invalidatePendingCountdown({ preserveDraft: true });
        patchSnapshot({
          submitMode: mode,
          phase: 'idle',
          countdownAction: null,
          countdownRemainingMs: 0,
          countdownStartedAt: null,
        });
        return;
      }
      patchSnapshot({ submitMode: mode });
    },
    setLocale(locale) {
      currentLocale = locale === 'en' ? 'en' : 'zh';
    },
    setProviderId(providerId) {
      if (typeof providerId === 'string' && providerId.trim()) {
        patchSnapshot({ providerId: providerId.trim() });
      }
    },
    setError(error) {
      patchSnapshot({ error });
    },
    recordInterruptNotice(sessionId = null) {
      patchSnapshot({
        interruptNotice: Object.freeze({
          kind: 'external-no-rollback',
          sessionId: sessionId ?? snapshot.boundSessionId,
          at: clock.now(),
        }),
      });
    },
    dismissNotices() {
      patchSnapshot({
        interruptNotice: null,
        approvalBlockedNotice: null,
        error: null,
      });
    },
    setTurnContextResolver(resolver) {
      resolveTurnContext = resolver;
    },
    setDraftAppliedHandler(handler) {
      onDraftApplied = handler;
    },
    setBeforeVoiceSubmitHandler(handler) {
      beforeVoiceSubmit = handler;
    },
    setCanvasHooks({ router, executor, approvalInspector, hasRunningTurn }) {
      if (router !== undefined) canvasRouterHook = router;
      if (executor !== undefined) onExecuteAction = executor;
      if (approvalInspector !== undefined) canvasApprovalInspector = approvalInspector;
      if (hasRunningTurn !== undefined) canvasHasRunningTurn = hasRunningTurn;
    },
    handleVadEvent(event) {
      if (!snapshot.listening || !event) return;

      if (event.type === 'noise_ignored') {
        // Short cough / ambient spike (<300ms): ensure soft-pause is cleared and original turn continues unharmed
        if (snapshot.softPaused) {
          exitSoftPauseAndResume();
        }
        if (snapshot.phase === 'listening_partial' && !snapshot.partialText) {
          patchSnapshot({ phase: 'idle' });
        }
        return;
      }

      if (event.type === 'speech_onset') {
        const duration = typeof event.durationMs === 'number' ? event.durationMs : 0;
        if (duration < minSpeechMs) {
          // Below debounce threshold: do NOT enter soft pause or interrupt countdown
          return;
        }
      }

      if (event.type === 'speech_sustained' || (event.type === 'speech_onset' && (event.durationMs ?? 0) >= minSpeechMs)) {
        clearSoftPauseRecoveryTimer();

        // Race guard: new sustained speech supersedes any un-expired previous countdown cleanly!
        if (snapshot.phase === 'countdown_pending') {
          invalidatePendingCountdown({ preserveDraft: false });
          patchSnapshot({
            phase: 'listening_partial',
            countdownAction: null,
            countdownRemainingMs: 0,
            countdownStartedAt: null,
          });
        }

        // Stage 1 Soft Pause when bound session or active canvas node is running (and no pending approval)
        if (snapshot.mode === 'session') {
          const boundSnap = getSessionTurnPort().getSessionSnapshot(snapshot.boundSessionId);
          const approvalCheck = hasPendingRuntimeHostApproval(boundSnap.approvals);
          if (boundSnap.sending && !approvalCheck.pending && !snapshot.softPaused) {
            patchSnapshot({
              softPaused: true,
              softPauseReason: 'speech_detected',
            });
          }
        } else if (snapshot.mode === 'canvas') {
          const approvalPending = canvasApprovalInspector ? canvasApprovalInspector().pending : false;
          const canvasRunning = canvasHasRunningTurn ? canvasHasRunningTurn() : false;
          if (canvasRunning && !approvalPending && !snapshot.softPaused) {
            patchSnapshot({
              softPaused: true,
              softPauseReason: 'speech_detected',
            });
          }
        }
        return;
      }

      if (event.type === 'silence') {
        if (snapshot.softPaused && softPauseRecoveryTimer === null) {
          softPauseRecoveryTimer = clock.setTimeout(() => {
            softPauseRecoveryTimer = null;
            exitSoftPauseAndResume();
          }, softPauseRecoveryMs);
        }
      }
    },
    handlePartialTranscript(text) {
      if (!snapshot.listening) return;
      const clean = typeof text === 'string' ? text : '';
      // Race guard: if an unexpired countdown is still ticking while new partial speech arrives, supersede it
      if (snapshot.phase === 'countdown_pending') {
        invalidatePendingCountdown({ preserveDraft: false });
      }
      // HARD RED LINE: partial ONLY updates visual subtitle state — zero send/tool/cancel/graph writes!
      patchSnapshot({
        phase: 'listening_partial',
        partialText: clean,
        countdownAction: null,
        countdownRemainingMs: 0,
        countdownStartedAt: null,
      });
    },
    async handleFinalTranscript(rawText) {
      if (!snapshot.listening) {
        return { outcome: 'ignored_not_listening' };
      }

      clearSoftPauseRecoveryTimer();
      const text = typeof rawText === 'string' ? rawText.trim() : '';

      if (!text) {
        // Empty transcript (false alarm / cough): restore soft-pause seamlessly, never cancel turn
        if (snapshot.softPaused) {
          exitSoftPauseAndResume();
        }
        patchSnapshot({
          phase: 'idle',
          partialText: '',
        });
        return { outcome: 'ignored_empty' };
      }

      // Race guard: invalidate any previous unexpired countdown before processing the new final utterance
      if (snapshot.phase === 'countdown_pending') {
        invalidatePendingCountdown({ preserveDraft: false });
      }

      const mode = snapshot.mode;
      const targetSessionId = snapshot.boundSessionId;
      const targetWorkspaceId = snapshot.boundWorkspaceId;

      // HARD RED LINE: Zero verbal approval for ANY pending Runtime Host Approval
      // (covers BOTH `confirm`/`approval` AND `form`/`question` including `cua-app-access`).
      if (mode === 'session') {
        const boundSnap = getSessionTurnPort().getSessionSnapshot(targetSessionId);
        const approvalCheck = hasPendingRuntimeHostApproval(boundSnap.approvals);
        if (approvalCheck.pending) {
          if (snapshot.softPaused) {
            exitSoftPauseAndResume();
          }
          patchSnapshot({
            phase: 'idle',
            partialText: '',
            finalText: text,
            countdownAction: null,
            countdownRemainingMs: 0,
            countdownStartedAt: null,
            approvalBlockedNotice: Object.freeze({
              sessionId: targetSessionId,
              approvalCount: approvalCheck.count,
              includesCuaAppAccess: approvalCheck.includesCuaAppAccess,
              utterance: text,
              verbalApprovalAttempt: isVoiceVerbalApprovalUtterance(text),
              at: clock.now(),
            }),
          });
          return { outcome: 'blocked_pending_approval' };
        }

        // Session Mode Two-Stage Interrupt Stage 2:
        // Confirmed non-empty utterance landed while target session is running -> cancelTurn() + notice
        let interruptedRunningTurn = false;
        if (boundSnap.sending) {
          const interruptEpoch = ++countdownEpoch;
          dropHeldClientSteps();
          patchSnapshot({
            softPaused: false,
            softPauseReason: null,
            heldClientStepsCount: 0,
            partialText: '',
            finalText: text,
          });
          await getSessionTurnPort().cancelTurn(targetSessionId);
          if (
            interruptEpoch !== countdownEpoch
            || !snapshot.listening
            || snapshot.mode !== 'session'
            || snapshot.boundSessionId !== targetSessionId
          ) {
            return { outcome: 'superseded' };
          }
          interruptedRunningTurn = true;
        }

        const interruptNotice: VoiceInterruptNotice | null = interruptedRunningTurn
          ? Object.freeze({
              kind: 'external-no-rollback',
              sessionId: targetSessionId,
              at: clock.now(),
            })
          : snapshot.interruptNotice;

        if (beforeVoiceSubmit) {
          const preCommitEpoch = ++countdownEpoch;
          await Promise.resolve(beforeVoiceSubmit({ mode: 'session', text })).catch(() => {});
          if (
            preCommitEpoch !== countdownEpoch
            || !snapshot.listening
            || snapshot.mode !== 'session'
            || snapshot.boundSessionId !== targetSessionId
          ) {
            return { outcome: 'superseded' };
          }
        }

        if (snapshot.submitMode === 'draft-only') {
          draftPort.setDraft(targetWorkspaceId, targetSessionId, text);
          onDraftApplied?.({
            workspaceId: targetWorkspaceId,
            sessionId: targetSessionId,
            text,
          });
          patchSnapshot({
            phase: 'idle',
            partialText: '',
            finalText: text,
            approvalBlockedNotice: null,
            interruptNotice,
          });
          return { outcome: interruptedRunningTurn ? 'interrupted_and_draft' : 'filled_draft' };
        }

        const action: VoicePendingAction = Object.freeze({
          id: `va-${++actionSeq}`,
          kind: 'session_submit',
          label: defaultSessionSubmitLabel(),
          targetLabel: targetSessionId,
          sessionId: targetSessionId,
          workspaceId: targetWorkspaceId,
          text,
          mode: 'session',
          highImpact: false,
        });
        scheduleCountdown(action, {
          approvalBlockedNotice: null,
          interruptNotice,
        });
        return {
          outcome: interruptedRunningTurn ? 'interrupted_and_scheduled' : 'scheduled_countdown',
          actionId: action.id,
        };
      }

      // Canvas Mode unified pipeline (ADR-0040 §2 / #312)
      if (canvasApprovalInspector) {
        const approvalCheck = canvasApprovalInspector();
        if (approvalCheck.pending) {
          if (snapshot.softPaused) {
            exitSoftPauseAndResume();
          }
          patchSnapshot({
            phase: 'idle',
            partialText: '',
            finalText: text,
            countdownAction: null,
            countdownRemainingMs: 0,
            countdownStartedAt: null,
            approvalBlockedNotice: Object.freeze({
              sessionId: approvalCheck.sessionId ?? targetSessionId,
              approvalCount: approvalCheck.count,
              includesCuaAppAccess: approvalCheck.includesCuaAppAccess,
              utterance: text,
              verbalApprovalAttempt: isVoiceVerbalApprovalUtterance(text),
              at: clock.now(),
            }),
          });
          return { outcome: 'blocked_pending_approval' };
        }
      }

      const routingEpoch = ++countdownEpoch;
      patchSnapshot({
        phase: 'routing',
        partialText: '',
        finalText: text,
        approvalBlockedNotice: null,
      });

      if (beforeVoiceSubmit) {
        await Promise.resolve(beforeVoiceSubmit({ mode: 'canvas', text })).catch(() => {});
        if (routingEpoch !== countdownEpoch || !snapshot.listening || snapshot.mode !== 'canvas') {
          return { outcome: 'superseded' };
        }
      }

      let routed: Omit<VoicePendingAction, 'id' | 'text' | 'mode' | 'sessionId' | 'workspaceId'> = {
        kind: 'create_thought',
        label: defaultCanvasThoughtLabel(),
        targetLabel: null,
        highImpact: false,
      };
      if (canvasRouterHook) {
        try {
          routed = await canvasRouterHook({
            text,
            workspaceId: targetWorkspaceId,
            sessionId: targetSessionId,
          });
        } catch {
          // Safe deterministic fallback on router error
          routed = {
            kind: 'create_thought',
            label: defaultCanvasThoughtLabel(),
            targetLabel: null,
            highImpact: false,
          };
        }
      }

      if (routingEpoch !== countdownEpoch || !snapshot.listening) {
        return { outcome: 'superseded' };
      }

      const isInterruptAction = routed.kind === 'interrupt_node';
      if (snapshot.softPaused) {
        if (isInterruptAction) {
          clearSoftPauseRecoveryTimer();
          dropHeldClientSteps();
        } else {
          exitSoftPauseAndResume();
        }
      }

      const action: VoicePendingAction = Object.freeze({
        id: `va-${++actionSeq}`,
        ...routed,
        text,
        mode: 'canvas',
        sessionId: targetSessionId,
        workspaceId: targetWorkspaceId,
      });
      scheduleCountdown(action, isInterruptAction
        ? {
            softPaused: false,
            softPauseReason: null,
            heldClientStepsCount: 0,
          }
        : {});
      return { outcome: 'scheduled_countdown', actionId: action.id };
    },
    cancelCountdown() {
      if (snapshot.phase !== 'countdown_pending' && !snapshot.countdownAction) return;
      invalidatePendingCountdown({ preserveDraft: true });
      patchSnapshot({
        phase: 'idle',
        countdownAction: null,
        countdownRemainingMs: 0,
        countdownStartedAt: null,
      });
    },
    async commitCountdownNow() {
      const action = snapshot.countdownAction;
      if (!action || snapshot.phase !== 'countdown_pending') return;
      const activeEpoch = countdownEpoch;
      await executePendingAction(action, activeEpoch);
    },
    overrideCountdownAction(patch) {
      const current = snapshot.countdownAction;
      if (!current || snapshot.phase !== 'countdown_pending') return;
      const nextAction: VoicePendingAction = Object.freeze({
        ...current,
        ...patch,
      });
      scheduleCountdown(nextAction);
    },
    runOrHoldClientStep(step) {
      if (snapshot.softPaused) {
        heldClientSteps.push(step);
        patchSnapshot({ heldClientStepsCount: heldClientSteps.length });
        return false;
      }
      step();
      return true;
    },
    reset() {
      clearCountdownTimer();
      clearSoftPauseRecoveryTimer();
      countdownEpoch += 1;
      heldClientSteps = [];
      snapshot = buildInitialSnapshot();
      emit();
    },
  };
}

export const voiceOrchestrator = createVoiceOrchestrator();

export function useVoiceOrchestratorSnapshot(
  orchestrator: VoiceOrchestrator = voiceOrchestrator,
): VoiceOrchestratorSnapshot {
  return useSyncExternalStore(
    orchestrator.subscribe,
    orchestrator.getSnapshot,
    orchestrator.getSnapshot,
  );
}
