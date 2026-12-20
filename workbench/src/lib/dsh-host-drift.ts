export interface HostDriftState {
  drifted: boolean;
  dismissed: boolean;
  missingRoutes: string[];
  message: string;
}

const DISMISS_KEY = 'phytory.hostDriftDismissed.v1';
const missingRoutes = new Set<string>();
const listeners = new Set<() => void>();
let dismissed = false;
let dismissedHydrated = false;
let probeStarted = false;

function hydrateDismissed(): void {
  if (dismissedHydrated) return;
  dismissedHydrated = true;
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    dismissed = window.sessionStorage.getItem(DISMISS_KEY) === '1';
  } catch {
    dismissed = false;
  }
}

const DRIFT_MESSAGE = '当前界面与运行中的本地后端服务版本不一致；请重启应用后重试，或点击重新检测连接状态。';
const DRIFT_MESSAGE_EN = 'The interface is out of sync with the running local backend service. Restart the app to sync, or click to check again.';
const DRIFT_DEV_MESSAGE = '当前页面已热重载新版前端，但运行中的本地后端服务仍是旧实例；重启一次桌面端加载新版配置后即可同步。点击可重检或复制重启命令。';
const DRIFT_DEV_MESSAGE_EN = 'Frontend hot-reloaded, while the local backend service is still on an older instance. Restart once to sync, or click to recheck or copy the restart command.';

export function isHostDriftDevMode(options?: { devMode?: boolean }): boolean {
  if (typeof options?.devMode === 'boolean') return options.devMode;
  return Boolean(import.meta.env?.DEV);
}

export function formatHostDriftMessage(
  locale: 'zh' | 'en',
  options?: { devMode?: boolean },
): string {
  const devMode = isHostDriftDevMode(options);
  if (locale === 'en') {
    return devMode ? DRIFT_DEV_MESSAGE_EN : DRIFT_MESSAGE_EN;
  }
  return devMode ? DRIFT_DEV_MESSAGE : DRIFT_MESSAGE;
}
let cachedSnapshot: HostDriftState | null = null;

function resolveDefaultDriftLocale(): 'zh' | 'en' {
  if (typeof document !== 'undefined' && document.documentElement?.lang?.toLowerCase().startsWith('en')) {
    return 'en';
  }
  return 'zh';
}

function buildSnapshot(): HostDriftState {
  hydrateDismissed();
  const routes = [...missingRoutes];
  return {
    drifted: routes.length > 0,
    dismissed,
    missingRoutes: routes,
    message: formatHostDriftMessage(resolveDefaultDriftLocale()),
  };
}

function notify(): void {
  cachedSnapshot = buildSnapshot();
  for (const listener of listeners) {
    try { listener(); } catch { /* ignore */ }
  }
}

export function getHostDriftState(): HostDriftState {
  if (cachedSnapshot === null) {
    cachedSnapshot = buildSnapshot();
  }
  return cachedSnapshot;
}

export function reportHostRouteDrift(route: string, options?: { hasLiveHost?: boolean }): void {
  const hasLiveHost = options?.hasLiveHost
    ?? (typeof window !== 'undefined' && Boolean(window.__dshThoughtDagHost));
  if (!hasLiveHost) return;
  const clean = route.trim();
  if (!clean) return;
  if (clean === '/thoughtdag/api/skills') {
    probeStarted = true;
  }
  if (missingRoutes.has(clean)) return;
  missingRoutes.add(clean);
  notify();
}

export function clearHostRouteDrift(route: string): void {
  if (route === '/thoughtdag/api/skills') {
    probeStarted = true;
  }
  if (!missingRoutes.has(route)) return;
  missingRoutes.delete(route);
  notify();
}

export function dismissHostDrift(): void {
  hydrateDismissed();
  dismissed = true;
  if (typeof window !== 'undefined' && window.sessionStorage) {
    try { window.sessionStorage.setItem(DISMISS_KEY, '1'); } catch { /* ignore */ }
  }
  notify();
}

export function subscribeHostDrift(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

async function runHostDriftProbe(): Promise<boolean> {
  if (typeof window === 'undefined' || !window.__dshThoughtDagHost || typeof fetch !== 'function') {
    return false;
  }
  try {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(4000) : undefined;
    const res = await fetch('/thoughtdag/api/skills', {
      method: 'GET',
      credentials: 'same-origin',
      ...(signal ? { signal } : {}),
    });
    if (res.status === 404) {
      reportHostRouteDrift('/thoughtdag/api/skills');
      return true;
    }
    if (res.ok) {
      clearHostRouteDrift('/thoughtdag/api/skills');
    }
  } catch {
    /* ignore network/offline errors */
  }
  return missingRoutes.size > 0;
}

/** Quietly probe a new host route once per session when running inside live dsh. */
export async function probeHostDriftOnce(): Promise<boolean> {
  if (probeStarted) return missingRoutes.size > 0;
  probeStarted = true;
  return runHostDriftProbe();
}

/** Re-probe live host routes on demand (e.g., after HMR reload or manual dsh restart). */
export async function reprobeHostDrift(): Promise<boolean> {
  probeStarted = true;
  return runHostDriftProbe();
}

/** Build the dev-only host-side restart command matching the current port/origin, or null outside dev mode. */
export function buildDshRestartCommand(options?: { devMode?: boolean }): string | null {
  if (!isHostDriftDevMode(options)) return null;
  const loc = typeof window !== 'undefined' ? window.location : undefined;
  const rawPort = loc?.port && /^\d+$/.test(loc.port) ? loc.port : '3082';
  const host = loc?.hostname ?? '127.0.0.1';
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  return isLoopback ? `make web PORT=${rawPort}` : `make workbench-restart PORT=${rawPort}`;
}

export function resetHostDriftForTests(): void {
  missingRoutes.clear();
  dismissed = false;
  dismissedHydrated = true;
  probeStarted = false;
  if (typeof window !== 'undefined' && window.sessionStorage) {
    try { window.sessionStorage.removeItem(DISMISS_KEY); } catch { /* ignore */ }
  }
  notify();
}
