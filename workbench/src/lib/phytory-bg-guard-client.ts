/**
 * Shared browser HTTP + SSE client and lightweight external store for the background
 * guardrail & global emergency stop (`/thoughtdag/api/phytory-bg-guard/*`).
 *
 * Reused by Ticket #50 (`/loop-me`) and Ticket #51 (`/software-factory`).
 */
import {
  DEFAULT_BACKGROUND_CONCURRENCY_LIMIT,
  DEFAULT_CIRCUIT_BREAKER_FAILURES,
  PHYTORY_BG_GUARD_API_BASE,
  type BackgroundAlertRecord,
  type BackgroundGuardState,
} from '../../../packages/workbench-protocols/src/phytory-bg-guard-contract.mjs';

function defaultBgGuardState(): BackgroundGuardState {
  return {
    emergencyStopped: false,
    emergencyStoppedAt: null,
    emergencyReason: null,
    concurrencyLimit: DEFAULT_BACKGROUND_CONCURRENCY_LIMIT,
    failureThreshold: DEFAULT_CIRCUIT_BREAKER_FAILURES,
    activeCount: 0,
    queuedCount: 0,
    activeRuns: [],
    circuitBreakers: {},
    alerts: [],
  };
}

let snapshot: BackgroundGuardState = defaultBgGuardState();
const listeners = new Set<() => void>();
let activeEventSource: EventSource | null = null;
let subscriberCount = 0;

function notifyListeners(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Subscribers own their errors.
    }
  }
}

export function getBgGuardSnapshot(): BackgroundGuardState {
  return snapshot;
}

export function applyBgGuardSnapshot(next: BackgroundGuardState | null | undefined): void {
  if (!next || typeof next !== 'object') return;
  snapshot = {
    ...defaultBgGuardState(),
    ...next,
    activeRuns: Array.isArray(next.activeRuns) ? next.activeRuns : [],
    circuitBreakers: next.circuitBreakers && typeof next.circuitBreakers === 'object' ? next.circuitBreakers : {},
    alerts: Array.isArray(next.alerts) ? next.alerts : [],
  };
  notifyListeners();
}

export function resetBgGuardStoreForTest(): void {
  snapshot = defaultBgGuardState();
  notifyListeners();
}

export function getVisibleBgAlerts(state: BackgroundGuardState = snapshot): BackgroundAlertRecord[] {
  return state.alerts.filter((alert) => !alert.dismissed);
}

export function subscribeBgGuardStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

async function requestBgGuardJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${PHYTORY_BG_GUARD_API_BASE}${path}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    const message = typeof payload?.error === 'string'
      ? payload.error
      : `后台护栏请求失败（HTTP ${response.status}）`;
    throw new Error(message);
  }
  return payload as T;
}

export async function fetchBgGuardStateApi(): Promise<BackgroundGuardState> {
  const payload = await requestBgGuardJson<{ state: BackgroundGuardState }>('/state');
  applyBgGuardSnapshot(payload.state);
  return payload.state;
}

export async function triggerBgEmergencyStopApi(reason?: string): Promise<{ state: BackgroundGuardState }> {
  const payload = await requestBgGuardJson<{ state: BackgroundGuardState }>('/emergency-stop', {
    method: 'POST',
    body: JSON.stringify({
      ...(reason ? { reason } : {}),
      triggeredBy: 'toolbar',
    }),
  });
  applyBgGuardSnapshot(payload.state);
  return payload;
}

export async function resumeBgGuardApi(humanConfirmed: boolean): Promise<{ state: BackgroundGuardState }> {
  const payload = await requestBgGuardJson<{ state: BackgroundGuardState }>('/resume', {
    method: 'POST',
    body: JSON.stringify({ humanConfirmed }),
  });
  applyBgGuardSnapshot(payload.state);
  return payload;
}

export async function dismissBgAlertApi(alertId: string): Promise<{ state: BackgroundGuardState }> {
  const payload = await requestBgGuardJson<{ state: BackgroundGuardState }>(
    `/alerts/${encodeURIComponent(alertId)}/dismiss`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
  applyBgGuardSnapshot(payload.state);
  return payload;
}

/**
 * Subscribe to live SSE events from `/thoughtdag/api/phytory-bg-guard/events`.
 * Ref-counted so multiple toolbar/alert consumers share one connection.
 */
export function retainBgGuardSync(): () => void {
  subscriberCount += 1;
  if (subscriberCount === 1 && typeof window !== 'undefined') {
    void fetchBgGuardStateApi().catch(() => {});
    if (typeof EventSource === 'function' && !activeEventSource) {
      try {
        const es = new EventSource(`${PHYTORY_BG_GUARD_API_BASE}/events`);
        const handleEvent = (raw: MessageEvent) => {
          try {
            const parsed = JSON.parse(String(raw.data)) as { state?: BackgroundGuardState };
            if (parsed.state) applyBgGuardSnapshot(parsed.state);
          } catch {
            // Ignore malformed keepalive chunks.
          }
        };
        for (const evtName of [
          'snapshot',
          'bg-alert',
          'emergency-stop',
          'emergency-resumed',
          'run-started',
          'run-finished',
          'run-queued',
          'circuit-breaker-reset',
          'alert-dismissed',
        ]) {
          es.addEventListener(evtName, handleEvent as EventListener);
        }
        activeEventSource = es;
      } catch {
        // Fallback to HTTP fetch only when EventSource is unavailable.
      }
    }
  }

  return () => {
    subscriberCount = Math.max(0, subscriberCount - 1);
    if (subscriberCount === 0 && activeEventSource) {
      activeEventSource.close();
      activeEventSource = null;
    }
  };
}
