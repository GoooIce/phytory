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

  // Capture active CUA session IDs before revoking
  const cuaBefore = cuaStore.getSnapshot();
  const activeCuaSessionIds = [...new Set([
    ...cuaBefore.activeApps.filter((a) => a.status === 'running').map((a) => a.sessionId),
    ...cuaBefore.pendingApprovals.map((a) => a.sessionId),
  ])];

  let capabilitiesPaused = false;
  let screenInkCleared = false;
  let subtitleHidden = false;
  let cuaRevokedAppIds: string[] = [];
  const cuaCancelledSessionIds: string[] = [];

  const [capRes, inkRes, subRes, revokeRes, ...cancelResults] = await Promise.allSettled([
    (async () => {
      if (bridge?.capabilities && typeof bridge.capabilities.pauseAll === 'function') {
        await bridge.capabilities.pauseAll();
        capabilitiesPaused = true;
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
  ]);

  for (const settled of [capRes, inkRes, subRes, revokeRes, ...cancelResults]) {
    if (settled.status === 'rejected') {
      errors.push(settled.reason instanceof Error ? settled.reason.message : String(settled.reason));
    }
  }

  return Object.freeze({
    capabilitiesPaused,
    voiceStopped: true,
    timelinePaused: true,
    cuaRevokedAppIds: Object.freeze(cuaRevokedAppIds),
    cuaCancelledSessionIds: Object.freeze(cuaCancelledSessionIds),
    screenInkCleared,
    subtitleHidden,
    errors: Object.freeze(errors),
  });
}
