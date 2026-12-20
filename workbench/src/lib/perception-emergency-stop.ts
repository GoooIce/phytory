/**
 * Unified Emergency Pause-All Coordinator for Desktop Perception & Controlled CUA
 * (ADR-0040 §5 / #311).
 *
 * Synchronously halts local voice/timeline listeners, calls Electron `capabilities.pauseAll()`
 * (disabling voiceListeningEnabled, timelineMemoryEnabled, cuaEnabled and revoking mic
 * permissions), dispatches Screen Ink clear + Floating Subtitle Bar hide, revokes all CUA
 * application grants, and cancels any active CUA sessions with full fault isolation.
 */
import { cuaActivityStore, type CuaActivityStore } from './cua-activity-slice.ts';
import type { ThoughtDagHost } from './host-bridge.ts';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
} from './host-environment-port.ts';
import { sessionTurnRegistry } from './session-turn-registry.ts';

export const PERCEPTION_EMERGENCY_STOP_EVENT = 'phytory:perception-emergency-stop';

export interface PerceptionEmergencyStopDetail {
  readonly reason: string;
  readonly timestamp: number;
}

export interface EmergencyPauseAllDeps {
  env?: HostEnvironmentPort;
  cuaStore?: CuaActivityStore;
  cancelSession?: (sessionId: string) => Promise<void>;
  stopVoiceCapture?: () => Promise<boolean | void> | boolean | void;
  fetchImpl?: typeof fetch;
  reason?: string;
}

export interface EmergencyPauseAllResult {
  readonly capabilitiesPaused: boolean;
  readonly voiceStopped: boolean;
  readonly timelinePaused: boolean;
  readonly cuaRevokedAppIds: readonly string[];
  readonly cuaCancelledSessionIds: readonly string[];
  readonly screenInkCleared: boolean;
  readonly subtitleHidden: boolean;
  readonly errors: readonly string[];
}

const emergencyListeners = new Set<(detail: PerceptionEmergencyStopDetail) => void>();

export function subscribePerceptionEmergencyStop(
  listener: (detail: PerceptionEmergencyStopDetail) => void,
): () => void {
  emergencyListeners.add(listener);
  return () => {
    emergencyListeners.delete(listener);
  };
}

function emitPerceptionEmergencyStop(detail: PerceptionEmergencyStopDetail): void {
  for (const listener of [...emergencyListeners]) {
    try {
      listener(detail);
    } catch {
      /* isolate subscriber errors */
    }
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(PERCEPTION_EMERGENCY_STOP_EVENT, { detail }));
    } catch {
      /* ignore non-DOM test environments */
    }
  }
}

async function defaultCancelSession(sessionId: string): Promise<void> {
  const tasks: Array<Promise<unknown>> = [
    sessionTurnRegistry.cancelTurn(sessionId),
  ];
  if (typeof window !== 'undefined') {
    const host = (window as unknown as { __dshThoughtDagHost?: ThoughtDagHost }).__dshThoughtDagHost;
    if (typeof host?.canvasExecution?.cancel === 'function') {
      tasks.push(host.canvasExecution.cancel(sessionId));
    }
  }
  await Promise.allSettled(tasks);
}

export interface SyncEmergencyPauseFromHostDeps {
  cuaStore?: CuaActivityStore;
  cancelSession?: (sessionId: string) => Promise<void>;
  stopVoiceCapture?: () => Promise<boolean | void> | boolean | void;
  reason?: string;
}

export interface SyncEmergencyPauseFromHostResult {
  readonly cuaCancelledSessionIds: readonly string[];
  readonly errors: readonly string[];
}

/**
 * Renderer-local post-pause sync after Electron main has already executed
 * `pause-all-perception` as the single authoritative owner.
 *
 * Emits the local emergency-stop signal, stops any active local voice capture,
 * cancels active CUA turns, and refreshes `cuaStore` — NEVER re-calling
 * `capabilities.pauseAll()`, overlay IPCs, `cuaStore.revokeAllApps()`, or host
 * HTTP stop/revoke endpoints.
 */
export async function syncEmergencyPauseFromHost(
  deps: SyncEmergencyPauseFromHostDeps = {},
): Promise<SyncEmergencyPauseFromHostResult> {
  const cuaStore = deps.cuaStore ?? cuaActivityStore;
  const cancelSession = deps.cancelSession ?? defaultCancelSession;
  const reason = deps.reason?.trim() || 'desktop-menu';

  emitPerceptionEmergencyStop({ reason, timestamp: Date.now() });

  const errors: string[] = [];
  const cuaBefore = cuaStore.getSnapshot();
  const activeCuaSessionIds = [...new Set([
    ...cuaBefore.activeApps.filter((a) => a.status === 'running').map((a) => a.sessionId),
    ...cuaBefore.pendingApprovals.map((a) => a.sessionId),
  ])];
  const cuaCancelledSessionIds: string[] = [];

  const tasks: Array<Promise<unknown>> = [
    (async () => {
      if (typeof deps.stopVoiceCapture === 'function') {
        await deps.stopVoiceCapture();
      }
    })(),
    ...activeCuaSessionIds.map(async (sessionId) => {
      await cancelSession(sessionId);
      cuaCancelledSessionIds.push(sessionId);
    }),
    cuaStore.refresh(),
  ];

  const settledList = await Promise.allSettled(tasks);
  for (const settled of settledList) {
    if (settled.status === 'rejected') {
      errors.push(settled.reason instanceof Error ? settled.reason.message : String(settled.reason));
    }
  }

  return Object.freeze({
    cuaCancelledSessionIds: Object.freeze(cuaCancelledSessionIds),
    errors: Object.freeze(errors),
  });
}

export async function executeEmergencyPauseAllPerception(
  deps: EmergencyPauseAllDeps = {},
): Promise<EmergencyPauseAllResult> {
  const env = deps.env ?? getDefaultHostEnvironmentPort();
  const cuaStore = deps.cuaStore ?? cuaActivityStore;
  const cancelSession = deps.cancelSession ?? defaultCancelSession;
  const reason = deps.reason?.trim() || 'pause-all';

  // 1. Synchronous immediate local signal for any mounted voice mic / timeline capture loops
  emitPerceptionEmergencyStop({ reason, timestamp: Date.now() });

  const errors: string[] = [];
  const bridge = env.getDesktopBridge();
  const hasDesktopCapabilities = Boolean(bridge?.capabilities && typeof bridge.capabilities.pauseAll === 'function');
  const fetchFn: typeof fetch | undefined = deps.fetchImpl
    ?? env.runtime.fetch
    ?? (typeof window !== 'undefined' && typeof globalThis.fetch === 'function' ? globalThis.fetch : undefined);

  // Capture active CUA session IDs before revoking
  const cuaBefore = cuaStore.getSnapshot();
  const activeCuaSessionIds = [...new Set([
    ...cuaBefore.activeApps.filter((a) => a.status === 'running').map((a) => a.sessionId),
    ...cuaBefore.pendingApprovals.map((a) => a.sessionId),
  ])];

  let capabilitiesPaused = false;
  let voiceStopped = false;
  let timelinePaused = false;
  let screenInkCleared = false;
  let subtitleHidden = false;
  let cuaRevokedAppIds: string[] = [];
  const cuaCancelledSessionIds: string[] = [];

  const postHostFallback = async (path: string, body: Record<string, unknown>): Promise<boolean> => {
    if (!fetchFn) return false;
    const res = await fetchFn(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`POST ${path} failed (HTTP ${res.status})`);
    }
    return true;
  };

  const runIndividualFallbacks = async () => {
    const fallbackTasks: Array<Promise<unknown>> = [
      (async () => {
        if (bridge?.overlays && typeof bridge.overlays.dispatchScreenInk === 'function') {
          await bridge.overlays.dispatchScreenInk({ action: 'clear', reason });
          screenInkCleared = true;
        }
      })(),
      (async () => {
        if (bridge?.overlays && typeof bridge.overlays.syncSubtitleBar === 'function') {
          await bridge.overlays.syncSubtitleBar({ visible: false, reason });
          subtitleHidden = true;
        }
      })(),
      (async () => {
        const revoked = await cuaStore.revokeAllApps();
        cuaRevokedAppIds = [...revoked.revokedIds];
      })(),
    ];
    const fallbackResults = await Promise.allSettled(fallbackTasks);
    for (const settled of fallbackResults) {
      if (settled.status === 'rejected') {
        errors.push(settled.reason instanceof Error ? settled.reason.message : String(settled.reason));
      }
    }
  };

  const tasks: Array<Promise<unknown>> = hasDesktopCapabilities
    ? [
        // In Desktop mode, `bridge.capabilities.pauseAll()` atomically stops voice,
        // disables timeline memory, clears Screen Ink, hides Floating Subtitle,
        // revokes all CUA app grants, and sets `cuaEnabled: false` in main.mjs.
        // Only run renderer-side voice stop callback and CUA session cancels alongside it;
        // do NOT fire duplicate revokeAllApps / dispatchScreenInk / syncSubtitleBar IPCs
        // unless `pauseAll()` itself fails.
        (async () => {
          try {
            await bridge!.capabilities!.pauseAll!();
            capabilitiesPaused = true;
            voiceStopped = true;
            timelinePaused = true;
            screenInkCleared = true;
            subtitleHidden = true;
            if (typeof cuaStore.refresh === 'function') {
              await cuaStore.refresh();
            }
          } catch (error) {
            await runIndividualFallbacks();
            throw error;
          }
        })(),
        (async () => {
          if (typeof deps.stopVoiceCapture === 'function') {
            const res = await deps.stopVoiceCapture();
            if (res !== false) voiceStopped = true;
          }
        })(),
        ...activeCuaSessionIds.map(async (sessionId) => {
          await cancelSession(sessionId);
          cuaCancelledSessionIds.push(sessionId);
        }),
      ]
    : [
        (async () => {
          if (typeof deps.stopVoiceCapture === 'function') {
            const res = await deps.stopVoiceCapture();
            if (res !== false) voiceStopped = true;
          }
        })(),
        (async () => {
          if (bridge?.overlays && typeof bridge.overlays.dispatchScreenInk === 'function') {
            await bridge.overlays.dispatchScreenInk({ action: 'clear', reason });
            screenInkCleared = true;
          }
        })(),
        (async () => {
          if (bridge?.overlays && typeof bridge.overlays.syncSubtitleBar === 'function') {
            await bridge.overlays.syncSubtitleBar({ visible: false, reason });
            subtitleHidden = true;
          }
        })(),
        (async () => {
          const revoked = await cuaStore.revokeAllApps();
          cuaRevokedAppIds = [...revoked.revokedIds];
        })(),
        ...activeCuaSessionIds.map(async (sessionId) => {
          await cancelSession(sessionId);
          cuaCancelledSessionIds.push(sessionId);
        }),
      ];

  // When no desktop capabilities bridge exists (e.g. host-only/browser runtime),
  // fall back to host HTTP emergency stop endpoints so stop is actually enforced.
  if (!hasDesktopCapabilities && fetchFn) {
    tasks.push(
      (async () => {
        if (await postHostFallback('/thoughtdag/api/voice/stop-all', { reason })) {
          voiceStopped = true;
        }
      })(),
      (async () => {
        if (await postHostFallback('/thoughtdag/api/timeline-memory/config', { enabled: false, paused: true })) {
          timelinePaused = true;
        }
      })(),
      (async () => {
        if (!bridge?.overlays?.dispatchScreenInk) {
          if (await postHostFallback('/thoughtdag/api/screen-ink/clear', { reason })) {
            screenInkCleared = true;
          }
        }
      })(),
    );
  }

  const settledList = await Promise.allSettled(tasks);
  for (const settled of settledList) {
    if (settled.status === 'rejected') {
      errors.push(settled.reason instanceof Error ? settled.reason.message : String(settled.reason));
    }
  }

  return Object.freeze({
    capabilitiesPaused,
    voiceStopped,
    timelinePaused,
    cuaRevokedAppIds: Object.freeze(cuaRevokedAppIds),
    cuaCancelledSessionIds: Object.freeze(cuaCancelledSessionIds),
    screenInkCleared,
    subtitleHidden,
    errors: Object.freeze(errors),
  });
}
