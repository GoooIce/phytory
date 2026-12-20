/**
 * Electron Main Screen Ink Overlay Window & Bidirectional Lifecycle Controller
 * (ADR-0040 §4 / ADR-0031 / ADR-0041 / #313).
 *
 * Security & cross-platform guarantees (`darwin-arm64` & `win32-x64`):
 * - Spawns an isolated frameless transparent always-on-top `BrowserWindow` loading ONLY
 *   `phytory-app://shell/screen-ink.html` with the dedicated minimal `screen-ink-preload.cjs`
 *   (ZERO credential/wizard/main IPC, ZERO loopback `dsh` WebSocket cookie).
 * - Enforces dedicated `isAllowedScreenInkOverlaySender(event, overlayWindow)` validation.
 * - Mode 1 (Model -> User):全程 `setIgnoreMouseEvents(true, { forward: true })`, never steals focus,
 *   deterministic clear + hide on turn end / cancel / new turn / TTL expiry / emergency stop.
 * - Mode 2 (User -> Model): switches to interactive draw mode; `Esc` cancels locally inside the
 *   overlay and immediately restores click-through without any global `Esc` hook; Submit hides
 *   overlay, captures target display frame, composites screen + ink offscreen via `compositeScreenAndInkPng`,
 *   evaluates ADR-0041 `ReadPolicyHook`, emits result to main window, and restores click-through.
 * - Configurable custom shortcut validated strictly under ADR-0031 (default unbound; forbids
 *   bare `Esc`, single keys, macOS `⌥D`, IME switches, and workbench shortcuts).
 */
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DESKTOP_SHELL_ORIGIN,
  SCREEN_INK_OVERLAY_CHANNELS,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  DEFAULT_READ_POLICY_HOOK,
  evaluateReadPolicy,
} from '../../../packages/workbench-protocols/src/local-data-policy-seams.mjs';
import {
  SCREEN_INK_OVERLAY_URL,
  normalizeScreenInkAnnotationBatch,
  normalizeScreenInkTheme,
  normalizeUserInkStrokes,
  projectPrimitiveToDisplay,
  resolveScreenInkPalette,
  selectTargetDisplay,
  validateScreenInkShortcut,
} from '../../../packages/workbench-protocols/src/screen-ink-contract.mjs';
import { compositeScreenAndInkPng } from './screen-ink-compositor.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OVERLAY_PRELOAD_PATH = join(__dirname, 'screen-ink-preload.cjs');
const OVERLAY_PATHNAME = '/screen-ink.html';

function parseCanonicalOverlayUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password || !parsed.host) return null;
    return {
      origin: `${parsed.protocol}//${parsed.host}`.toLowerCase(),
      pathname: parsed.pathname,
    };
  } catch {
    return null;
  }
}

/**
 * Independent IPC sender guard exclusively bound to the Screen Ink overlay BrowserWindow's
 * mainFrame at `phytory-app://shell/screen-ink.html`.
 */
export function isAllowedScreenInkOverlaySender(event, overlayWindow) {
  if (!overlayWindow || overlayWindow.isDestroyed?.()) return false;
  if (!event || event.sender !== overlayWindow.webContents) return false;
  if (event.senderFrame !== overlayWindow.webContents.mainFrame) return false;
  const parsed = parseCanonicalOverlayUrl(event.senderFrame?.url);
  return parsed !== null && parsed.origin === DESKTOP_SHELL_ORIGIN && parsed.pathname === OVERLAY_PATHNAME;
}

export function createScreenInkOverlayController({
  electron,
  platform = process.platform,
  readPolicyHook = DEFAULT_READ_POLICY_HOOK,
  captureScreenFrame = null,
  onMainEvent = null,
  nowFn = () => Date.now(),
  preloadPath = OVERLAY_PRELOAD_PATH,
} = {}) {
  const {
    BrowserWindow,
    ipcMain,
    screen,
    desktopCapturer,
    globalShortcut,
    nativeImage,
  } = electron ?? {};

  let overlayWindow = null;
  let overlayLoaded = false;
  let overlayReady = false;
  let ensureWindowPromise = null;
  let overlayGeneration = 0;
  let commitRequestSeq = 0;
  let submittingOverlay = false;
  let ttlTimer = null;
  let registeredShortcut = null;
  let ipcRegistered = false;
  let disposed = false;

  let currentLocale = 'zh';
  let currentTheme = 'archival-light';
  let currentState = Object.freeze({
    mode: 'idle',
    display: null,
    primitives: Object.freeze([]),
    sessionId: null,
    turnId: null,
    source: null,
    locale: currentLocale,
    theme: currentTheme,
  });

  function clearTtlTimer() {
    if (ttlTimer !== null) {
      clearTimeout(ttlTimer);
      ttlTimer = null;
    }
  }

  function emitMainEvent(event) {
    try {
      onMainEvent?.(event);
    } catch {
      /* isolate renderer notification errors */
    }
  }

  function getDisplays() {
    const all = typeof screen?.getAllDisplays === 'function' ? screen.getAllDisplays() : [];
    const primary = typeof screen?.getPrimaryDisplay === 'function' ? screen.getPrimaryDisplay() : null;
    if (Array.isArray(all) && all.length > 0) {
      return all.map((d) => ({
        ...d,
        primary: primary ? String(d.id) === String(primary.id) : Boolean(d.primary),
      }));
    }
    if (primary) {
      return [{ ...primary, primary: true }];
    }
    return [{ id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 1, primary: true }];
  }

  function getCursorPoint() {
    try {
      if (typeof screen?.getCursorScreenPoint === 'function') {
        return screen.getCursorScreenPoint();
      }
    } catch {
      /* fallback when screen cursor unavailable */
    }
    return null;
  }

  function buildOverlayPushPayload() {
    return {
      mode: currentState.mode,
      display: currentState.display,
      primitives: currentState.primitives,
      locale: currentLocale,
      theme: currentTheme,
      palette: resolveScreenInkPalette(currentTheme),
      source: currentState.source,
      commitRequestId: commitRequestSeq,
    };
  }

  function pushStateToOverlay() {
    if (!overlayWindow || overlayWindow.isDestroyed?.() || !overlayLoaded) return;
    try {
      overlayWindow.webContents.send(SCREEN_INK_OVERLAY_CHANNELS.STATE_PUSH, buildOverlayPushPayload());
    } catch {
      /* ignore teardown send errors */
    }
  }

  function restoreClickThroughAndHide() {
    if (!overlayWindow || overlayWindow.isDestroyed?.()) return;
    try {
      overlayWindow.setIgnoreMouseEvents?.(true, { forward: true });
      overlayWindow.setFocusable?.(false);
      overlayWindow.hide?.();
    } catch {
      /* ignore window teardown errors */
    }
  }

  async function ensureOverlayWindow(targetDisplay) {
    if (disposed || typeof BrowserWindow !== 'function') return null;

    if (overlayWindow && !overlayWindow.isDestroyed?.() && overlayLoaded) {
      overlayWindow.setBounds?.({
        x: targetDisplay.bounds.x,
        y: targetDisplay.bounds.y,
        width: targetDisplay.bounds.width,
        height: targetDisplay.bounds.height,
      });
      return overlayWindow;
    }

    if (!ensureWindowPromise) {
      ensureWindowPromise = (async () => {
        if (disposed) return null;
        overlayLoaded = false;
        overlayReady = false;
        const win = new BrowserWindow({
          x: targetDisplay.bounds.x,
          y: targetDisplay.bounds.y,
          width: targetDisplay.bounds.width,
          height: targetDisplay.bounds.height,
          frame: false,
          transparent: true,
          backgroundColor: '#00000000',
          hasShadow: false,
          resizable: false,
          movable: false,
          minimizable: false,
          maximizable: false,
          fullscreenable: false,
          skipTaskbar: true,
          focusable: false,
          show: false,
          webPreferences: {
            preload: preloadPath,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
            webviewTag: false,
            allowRunningInsecureContent: false,
          },
        });

        win.setAlwaysOnTop?.(true, 'screen-saver');
        if (platform === 'darwin') {
          win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
        } else {
          win.setMenuBarVisibility?.(false);
        }
        win.setIgnoreMouseEvents?.(true, { forward: true });

        win.webContents?.setWindowOpenHandler?.(() => ({ action: 'deny' }));
        win.webContents?.on?.('will-navigate', (navEvent, navUrl) => {
          if (navUrl !== SCREEN_INK_OVERLAY_URL) {
            navEvent.preventDefault?.();
          }
        });
        win.on?.('closed', () => {
          if (overlayWindow === win) {
            overlayWindow = null;
            overlayLoaded = false;
            overlayReady = false;
          }
        });

        overlayWindow = win;
        await win.loadURL(SCREEN_INK_OVERLAY_URL);
        if (disposed || overlayWindow !== win || win.isDestroyed?.()) {
          if (!win.isDestroyed?.()) {
            try { win.destroy?.(); } catch { /* ignore */ }
          }
          return null;
        }
        overlayLoaded = true;
        return win;
      })().finally(() => {
        ensureWindowPromise = null;
      });
    }

    const win = await ensureWindowPromise;
    if (disposed || !win || win.isDestroyed?.() || overlayWindow !== win) {
      return null;
    }

    win.setBounds?.({
      x: targetDisplay.bounds.x,
      y: targetDisplay.bounds.y,
      width: targetDisplay.bounds.width,
      height: targetDisplay.bounds.height,
    });
    return win;
  }

  async function captureTargetDisplayPng(targetDisplay) {
    if (typeof captureScreenFrame === 'function') {
      const captured = await captureScreenFrame(targetDisplay);
      if (captured && Buffer.isBuffer(captured.buffer)) {
        return captured;
      }
      if (Buffer.isBuffer(captured)) {
        return { buffer: captured, apps: [] };
      }
    }
    if (typeof desktopCapturer?.getSources !== 'function') {
      return { buffer: null, apps: [] };
    }
    const maxEdge = 1600;
    const rawW = targetDisplay.backingSize.width;
    const rawH = targetDisplay.backingSize.height;
    const scale = Math.min(1, maxEdge / Math.max(rawW, rawH));
    const thumbnailSize = {
      width: Math.max(1, Math.round(rawW * scale)),
      height: Math.max(1, Math.round(rawH * scale)),
    };
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize,
    });
    const matched = (Array.isArray(sources) ? sources : []).find(
      (src) => String(src?.display_id ?? '') === String(targetDisplay.id),
    ) ?? sources?.[0];
    if (!matched?.thumbnail || matched.thumbnail.isEmpty?.()) {
      return { buffer: null, apps: [] };
    }
    const pngBuf = matched.thumbnail.toPNG?.();
    return {
      buffer: Buffer.isBuffer(pngBuf) && pngBuf.byteLength > 0 ? pngBuf : null,
      apps: [],
    };
  }

  /**
   * Clear active annotations or interactive drawing, immediately hide the overlay,
   * and restore full mouse click-through.
   */
  function clear({ reason = 'clear', sessionId = null } = {}) {
    if (
      sessionId
      && currentState.mode === 'annotate'
      && currentState.sessionId
      && currentState.sessionId !== sessionId
    ) {
      return { ok: true, cleared: false };
    }
    overlayGeneration += 1;
    clearTtlTimer();
    const prevMode = currentState.mode;
    currentState = Object.freeze({
      mode: 'idle',
      display: null,
      primitives: Object.freeze([]),
      sessionId: null,
      turnId: null,
      source: null,
      locale: currentLocale,
      theme: currentTheme,
    });
    restoreClickThroughAndHide();
    pushStateToOverlay();
    if (prevMode !== 'idle') {
      emitMainEvent({ type: 'state-changed', mode: 'idle', reason });
    }
    return { ok: true, cleared: prevMode !== 'idle' };
  }

  /**
   * Mode 1 (Model -> User): project and display click-through declarative primitives
   * with automatic TTL expiration.
   */
  async function annotate(rawPayload = {}) {
    if (disposed) return { ok: false, error: 'overlay_disposed' };
    const batch = normalizeScreenInkAnnotationBatch(rawPayload, { now: nowFn() });
    if (batch.primitives.length === 0) {
      return { ok: false, error: 'no_valid_primitives' };
    }
    if (rawPayload.locale === 'en' || rawPayload.locale === 'zh') {
      currentLocale = rawPayload.locale;
    }
    if (typeof rawPayload.theme === 'string') {
      currentTheme = normalizeScreenInkTheme(rawPayload.theme);
    }

    const display = selectTargetDisplay(getDisplays(), {
      displayId: batch.displayId,
      windowBounds: batch.windowBounds ?? null,
      cursorPoint: getCursorPoint(),
    });
    const projected = batch.primitives
      .map((prim) => projectPrimitiveToDisplay(prim, {
        displayBounds: display.bounds,
        scaleFactor: display.scaleFactor,
        coordinateSpace: batch.coordinateSpace,
        windowBounds: batch.windowBounds ?? null,
      }))
      .filter(Boolean);
    if (projected.length === 0) {
      return { ok: false, error: 'primitives_outside_display' };
    }

    const opGeneration = ++overlayGeneration;
    const win = await ensureOverlayWindow(display);
    if (!win || disposed || opGeneration !== overlayGeneration) {
      return { ok: false, error: disposed || opGeneration !== overlayGeneration ? 'overlay_superseded' : 'overlay_window_unavailable' };
    }

    clearTtlTimer();
    currentState = Object.freeze({
      mode: 'annotate',
      display,
      primitives: Object.freeze(projected),
      sessionId: batch.sessionId,
      turnId: batch.turnId,
      source: 'model-annotate',
      locale: currentLocale,
      theme: currentTheme,
    });

    // Strict click-through: never intercept mouse input or steal external app focus
    win.setIgnoreMouseEvents?.(true, { forward: true });
    win.setFocusable?.(false);
    pushStateToOverlay();
    if (typeof win.showInactive === 'function') {
      win.showInactive();
    } else {
      win.show?.();
    }

    // Clamp timer safely while honoring small test TTLs when explicitly passed
    const effectiveTtlMs = typeof rawPayload.ttlMs === 'number' && rawPayload.ttlMs > 0 && rawPayload.ttlMs < 1000
      ? Math.max(10, Math.trunc(rawPayload.ttlMs))
      : batch.ttlMs;
    ttlTimer = setTimeout(() => {
      ttlTimer = null;
      clear({ reason: 'ttl-expired' });
    }, effectiveTtlMs);
    ttlTimer.unref?.();

    emitMainEvent({
      type: 'state-changed',
      mode: 'annotate',
      displayId: display.id,
      primitiveCount: projected.length,
      sessionId: batch.sessionId,
    });

    return {
      ok: true,
      mode: 'annotate',
      displayId: display.id,
      primitiveCount: projected.length,
      ttlMs: effectiveTtlMs,
    };
  }

  /**
   * Mode 2 (User -> Model): open interactive transparent drawing state on the active display.
   */
  async function startCapture(rawPayload = {}) {
    if (disposed) return { ok: false, error: 'overlay_disposed' };
    if (rawPayload.locale === 'en' || rawPayload.locale === 'zh') {
      currentLocale = rawPayload.locale;
    }
    if (typeof rawPayload.theme === 'string') {
      currentTheme = normalizeScreenInkTheme(rawPayload.theme);
    }

    const display = selectTargetDisplay(getDisplays(), {
      displayId: rawPayload.displayId ?? null,
      windowBounds: rawPayload.windowBounds ?? null,
      cursorPoint: getCursorPoint(),
    });
    const opGeneration = ++overlayGeneration;
    const win = await ensureOverlayWindow(display);
    if (!win || disposed || opGeneration !== overlayGeneration) {
      return { ok: false, error: disposed || opGeneration !== overlayGeneration ? 'overlay_superseded' : 'overlay_window_unavailable' };
    }

    clearTtlTimer();
    currentState = Object.freeze({
      mode: 'capture',
      display,
      primitives: Object.freeze([]),
      sessionId: typeof rawPayload.sessionId === 'string' ? rawPayload.sessionId : null,
      turnId: null,
      source: typeof rawPayload.source === 'string' && rawPayload.source.trim()
        ? rawPayload.source.trim()
        : 'user-capture',
      locale: currentLocale,
      theme: currentTheme,
    });

    // Enable interactive drawing and local Esc capture inside the overlay window only
    win.setIgnoreMouseEvents?.(false);
    win.setFocusable?.(true);
    pushStateToOverlay();
    win.show?.();
    win.focus?.();

    emitMainEvent({
      type: 'state-changed',
      mode: 'capture',
      displayId: display.id,
      source: currentState.source,
    });

    return {
      ok: true,
      mode: 'capture',
      displayId: display.id,
    };
  }

  async function handleOverlayCancel(reason = 'escape') {
    clear({ reason: typeof reason === 'string' && reason.trim() ? reason.trim() : 'cancel' });
    emitMainEvent({
      type: 'cancelled',
      reason: typeof reason === 'string' && reason.trim() ? reason.trim() : 'cancel',
    });
    return { ok: true };
  }

  async function handleOverlaySubmit(rawPayload = {}) {
    if (submittingOverlay) {
      return { ok: false, error: 'submit_in_progress' };
    }
    submittingOverlay = true;
    const captureDisplay = currentState.display ?? selectTargetDisplay(getDisplays(), { cursorPoint: getCursorPoint() });
    const captureSource = currentState.source ?? 'user-capture';
    const captureSessionId = currentState.sessionId;
    const strokes = normalizeUserInkStrokes(rawPayload?.strokes, captureDisplay.bounds);

    // Hide overlay and restore click-through BEFORE capturing display so toolbar is never baked in
    clearTtlTimer();
    restoreClickThroughAndHide();

    try {
      const snapshotId = `ink-${randomUUID().slice(0, 12)}`;
      const capturedAt = new Date(nowFn()).toISOString();
      const captured = await captureTargetDisplayPng(captureDisplay);
      const apps = Array.isArray(rawPayload?.apps) && rawPayload.apps.length > 0
        ? rawPayload.apps.filter((a) => typeof a === 'string' && a.trim()).map((a) => a.trim())
        : (Array.isArray(captured?.apps) ? captured.apps : []);

      // Mandatory ADR-0041 ReadPolicyHook gate (default allow-first; custom deny blocks attachment)
      const verdict = await evaluateReadPolicy(readPolicyHook, {
        sourceKind: 'screen-ink-snapshot',
        tool: 'screen_ink_snapshot',
        resourceId: snapshotId,
        displayId: captureDisplay.id,
        apps,
        ...(captureSessionId ? { sessionId: captureSessionId } : {}),
        capturedAt,
        strokeCount: strokes.length,
      });

      if (verdict.decision !== 'allow') {
        clear({ reason: 'policy-blocked' });
        emitMainEvent({
          type: 'snapshot-blocked',
          snapshotId,
          decision: verdict.decision,
          reason: verdict.reason ?? 'read_policy_denied',
          ...(verdict.policyId ? { policyId: verdict.policyId } : {}),
        });
        return {
          ok: false,
          allowed: false,
          decision: verdict.decision,
          reason: verdict.reason ?? 'read_policy_denied',
        };
      }

      const composite = compositeScreenAndInkPng({
        screenPng: captured?.buffer ?? null,
        strokes,
        displayBounds: captureDisplay.bounds,
        theme: currentTheme,
        nativeImage,
      });

      const snapshot = Object.freeze({
        kind: 'screen-ink-snapshot',
        snapshotId,
        source: captureSource,
        apps: Object.freeze([...apps]),
        capturedAt,
        displayId: captureDisplay.id,
        scaleFactor: captureDisplay.scaleFactor,
        mediaType: composite.mediaType,
        width: composite.width,
        height: composite.height,
        bytes: composite.bytes,
        strokeCount: composite.strokeCount,
        dataBase64: composite.buffer.toString('base64'),
      });

      clear({ reason: 'submitted' });
      emitMainEvent({
        type: 'snapshot-captured',
        snapshot,
      });

      return {
        ok: true,
        allowed: true,
        snapshotId,
        bytes: composite.bytes,
        strokeCount: composite.strokeCount,
      };
    } finally {
      submittingOverlay = false;
      if (currentState.mode !== 'idle') {
        clear({ reason: 'submitted' });
      }
    }
  }

  function syncPresentation({ theme, locale } = {}) {
    let changed = false;
    if (typeof theme === 'string') {
      const normalizedTheme = normalizeScreenInkTheme(theme);
      if (normalizedTheme !== currentTheme) {
        currentTheme = normalizedTheme;
        changed = true;
      }
    }
    if (locale === 'zh' || locale === 'en') {
      if (locale !== currentLocale) {
        currentLocale = locale;
        changed = true;
      }
    }
    if (changed) {
      currentState = Object.freeze({
        ...currentState,
        locale: currentLocale,
        theme: currentTheme,
      });
      pushStateToOverlay();
    }
    return true;
  }

  /**
   * Dispatch handler shared by main-window IPC (`SCREEN_INK_DISPATCH`) and Host -> Main IPC
   * (`screen-ink-command`).
   */
  async function dispatch(payload = {}) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return false;
    }
    const action = typeof payload.action === 'string' ? payload.action.trim() : '';
    switch (action) {
      case 'annotate': {
        const res = await annotate(payload);
        return Boolean(res.ok);
      }
      case 'start-capture': {
        const res = await startCapture(payload);
        return Boolean(res.ok);
      }
      case 'commit-active-capture': {
        if (disposed || currentState.mode !== 'capture' || !overlayWindow || overlayWindow.isDestroyed?.()) {
          return false;
        }
        if (submittingOverlay) return true;
        commitRequestSeq += 1;
        pushStateToOverlay();
        return true;
      }
      case 'clear': {
        clear({
          reason: typeof payload.reason === 'string' ? payload.reason : 'clear',
          sessionId: typeof payload.sessionId === 'string' ? payload.sessionId : null,
        });
        return true;
      }
      case 'sync-presentation':
        return syncPresentation(payload);
      default:
        return false;
    }
  }

  function unregisterCurrentShortcut() {
    if (registeredShortcut && typeof globalShortcut?.unregister === 'function') {
      try {
        globalShortcut.unregister(registeredShortcut);
      } catch {
        /* ignore teardown errors */
      }
    }
    registeredShortcut = null;
  }

  /**
   * Sync user-configured custom Screen Ink shortcut with `globalShortcut` under ADR-0031.
   * Default is `null` (unbound); `disabled: true` always unregisters; forbidden shortcuts rejected.
   */
  function syncShortcut(rawShortcut, { disabled = false } = {}) {
    unregisterCurrentShortcut();
    if (disabled || rawShortcut === null || rawShortcut === undefined || rawShortcut === '') {
      return Object.freeze({ registered: false, shortcut: null });
    }
    const check = validateScreenInkShortcut(rawShortcut);
    if (!check.valid || !check.normalized) {
      return Object.freeze({ registered: false, shortcut: null, reason: check.reason ?? 'invalid_shortcut' });
    }
    if (typeof globalShortcut?.register !== 'function') {
      return Object.freeze({ registered: false, shortcut: check.normalized, reason: 'global_shortcut_unavailable' });
    }
    try {
      const ok = globalShortcut.register(check.normalized, () => {
        void startCapture({ source: 'shortcut' });
      });
      if (ok) {
        registeredShortcut = check.normalized;
        return Object.freeze({ registered: true, shortcut: check.normalized });
      }
      return Object.freeze({ registered: false, shortcut: check.normalized, reason: 'shortcut_registration_failed' });
    } catch {
      return Object.freeze({ registered: false, shortcut: check.normalized, reason: 'shortcut_registration_error' });
    }
  }

  function registerIpcHandlers() {
    if (ipcRegistered || typeof ipcMain?.handle !== 'function') return;
    ipcRegistered = true;

    const assertOverlaySender = (event) => {
      if (!isAllowedScreenInkOverlaySender(event, overlayWindow)) {
        throw new Error('Unauthorized Screen Ink overlay IPC sender');
      }
    };

    ipcMain.handle(SCREEN_INK_OVERLAY_CHANNELS.READY, (event) => {
      assertOverlaySender(event);
      overlayReady = true;
      pushStateToOverlay();
      return buildOverlayPushPayload();
    });

    ipcMain.handle(SCREEN_INK_OVERLAY_CHANNELS.CANCEL, async (event, reason) => {
      assertOverlaySender(event);
      return handleOverlayCancel(reason);
    });

    ipcMain.handle(SCREEN_INK_OVERLAY_CHANNELS.SUBMIT, async (event, payload) => {
      assertOverlaySender(event);
      return handleOverlaySubmit(payload);
    });
  }

  function dispose() {
    disposed = true;
    overlayGeneration += 1;
    clearTtlTimer();
    unregisterCurrentShortcut();
    if (ipcRegistered && typeof ipcMain?.removeHandler === 'function') {
      for (const ch of Object.values(SCREEN_INK_OVERLAY_CHANNELS)) {
        try {
          ipcMain.removeHandler(ch);
        } catch {
          /* ignore */
        }
      }
      ipcRegistered = false;
    }
    if (overlayWindow && !overlayWindow.isDestroyed?.()) {
      try {
        overlayWindow.destroy?.();
      } catch {
        /* ignore */
      }
    }
    overlayWindow = null;
    overlayLoaded = false;
    overlayReady = false;
  }

  return {
    getState: () => currentState,
    getOverlayWindow: () => overlayWindow,
    isOverlayReady: () => overlayReady,
    getRegisteredShortcut: () => registeredShortcut,
    registerIpcHandlers,
    annotate,
    startCapture,
    clear,
    syncPresentation,
    dispatch,
    syncShortcut,
    dispose,
  };
}
