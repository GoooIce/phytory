/**
 * Electron Main On-Demand Focus-Free Floating Subtitle Bar Controller
 * (ADR-0040 §5 / #314).
 *
 * Security & UX guarantees (`darwin-arm64` & `win32-x64`):
 * - Strictly lazy creation: NEVER constructs a `BrowserWindow` unless Live Voice
 *   Listening is enabled & active (not `safeMode`, on `'app'` surface) AND the main
 *   window is unfocused or hidden. Timeline Memory alone (with or without CUA) NEVER
 *   creates or displays any floating window.
 * - Zero focus stealing: `focusable: false`, `skipTaskbar: true`, macOS `type: 'panel'`
 *   with `floating` level + `visibleOnAllWorkspaces`, Windows `pop-up-menu` always-on-top
 *   without menu bar; ALWAYS uses `showInactive()`, NEVER calls `show()` or `focus()`.
 * - Isolated security boundary: loads ONLY `phytory-app://shell/subtitle-bar.html` with
 *   dedicated minimal `subtitle-bar-preload.cjs` and independent sender validation
 *   `isAllowedFloatingSubtitleSender(event, subtitleWindow)` (zero main preload IPC,
 *   zero loopback `dsh` WebSocket cookie, zero Runtime Host Approval answering).
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DESKTOP_SHELL_ORIGIN,
  FLOATING_SUBTITLE_OVERLAY_CHANNELS,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  FLOATING_SUBTITLE_PATHNAME,
  FLOATING_SUBTITLE_URL,
  computeFloatingSubtitleBounds,
  createDefaultSubtitleBarState,
  estimateFloatingSubtitleHeight,
  evaluateFloatingSubtitleVisibility,
  normalizeFloatingSubtitleAction,
  normalizeFloatingSubtitleLocale,
  normalizeFloatingSubtitleTheme,
  normalizeSubtitleBarSyncPayload,
} from '../../../packages/workbench-protocols/src/floating-subtitle-contract.mjs';
import { selectTargetDisplay } from '../../../packages/workbench-protocols/src/screen-ink-contract.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SUBTITLE_PRELOAD_PATH = join(__dirname, 'subtitle-bar-preload.cjs');

function parseCanonicalSubtitleUrl(rawUrl) {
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
 * Independent IPC sender guard exclusively bound to the Floating Subtitle Bar
 * BrowserWindow's mainFrame at `phytory-app://shell/subtitle-bar.html`.
 */
export function isAllowedFloatingSubtitleSender(event, subtitleWindow) {
  if (!subtitleWindow || subtitleWindow.isDestroyed?.()) return false;
  if (!event || event.sender !== subtitleWindow.webContents) return false;
  if (event.senderFrame !== subtitleWindow.webContents.mainFrame) return false;
  const parsed = parseCanonicalSubtitleUrl(event.senderFrame?.url);
  return parsed !== null && parsed.origin === DESKTOP_SHELL_ORIGIN && parsed.pathname === FLOATING_SUBTITLE_PATHNAME;
}

export function createFloatingSubtitleController({
  electron,
  platform = process.platform,
  onMainEvent = null,
  onStartScreenInk = null,
  onFocusMainWindow = null,
  preloadPath = SUBTITLE_PRELOAD_PATH,
} = {}) {
  const { BrowserWindow, ipcMain, screen } = electron ?? {};

  let subtitleWindow = null;
  let subtitleLoaded = false;
  let subtitleReady = false;
  let ensureWindowPromise = null;
  let ipcRegistered = false;
  let disposed = false;

  let attachedMainWindow = null;
  let mainWindowCleanup = null;

  let safeMode = false;
  let surface = 'shell';
  let voiceCapabilityEnabled = false;
  let timelineMemoryEnabled = false;
  let cuaEnabled = false;
  let mainWindowFocused = true;
  let mainWindowVisible = true;
  let screenInkCapturing = false;
  let currentVisible = false;
  let lastVisibilityReason = 'initial';
  let lastBgThrottling = null;

  let currentState = createDefaultSubtitleBarState();

  function emitMainEvent(event) {
    try {
      onMainEvent?.(event);
    } catch {
      /* isolate main renderer dispatch errors */
    }
  }

  function syncBackgroundThrottling() {
    if (!attachedMainWindow || attachedMainWindow.isDestroyed?.()) return;
    const setThrottle = attachedMainWindow.webContents?.setBackgroundThrottling;
    if (typeof setThrottle !== 'function') return;
    // Keep Web Audio + 1.2 s countdown timers unthrottled while Live Voice Listening is active
    const shouldThrottle = !(voiceCapabilityEnabled && !safeMode && currentState.listening);
    if (lastBgThrottling === shouldThrottle) return;
    lastBgThrottling = shouldThrottle;
    try {
      setThrottle.call(attachedMainWindow.webContents, shouldThrottle);
    } catch {
      /* ignore teardown errors */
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
    return [{
      id: 1,
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      workArea: { x: 0, y: 0, width: 1440, height: 900 },
      scaleFactor: 1,
      primary: true,
    }];
  }

  function getCursorPoint() {
    try {
      if (typeof screen?.getCursorScreenPoint === 'function') {
        return screen.getCursorScreenPoint();
      }
    } catch {
      /* fallback to primary display */
    }
    return null;
  }

  function resolveTargetBounds() {
    const display = selectTargetDisplay(getDisplays(), { cursorPoint: getCursorPoint() });
    const height = estimateFloatingSubtitleHeight(currentState);
    return computeFloatingSubtitleBounds(display, { height });
  }

  function pushStateToOverlay() {
    if (!subtitleWindow || subtitleWindow.isDestroyed?.() || !subtitleLoaded) return;
    try {
      subtitleWindow.webContents.send(FLOATING_SUBTITLE_OVERLAY_CHANNELS.STATE_PUSH, currentState);
    } catch {
      /* ignore teardown send errors */
    }
  }

  async function ensureSubtitleWindow() {
    if (disposed || typeof BrowserWindow !== 'function') return null;
    if (subtitleWindow && !subtitleWindow.isDestroyed?.()) {
      return subtitleWindow;
    }
    if (ensureWindowPromise) {
      return ensureWindowPromise;
    }

    const bounds = resolveTargetBounds();
    ensureWindowPromise = (async () => {
      subtitleLoaded = false;
      subtitleReady = false;

      const win = new BrowserWindow({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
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
        alwaysOnTop: true,
        show: false,
        ...(platform === 'darwin' ? { type: 'panel' } : {}),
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

      win.setFocusable?.(false);
      // Use 'floating' on macOS / 'pop-up-menu' on Windows so Screen Ink ('screen-saver') stays above
      win.setAlwaysOnTop?.(true, platform === 'darwin' ? 'floating' : 'pop-up-menu');
      if (platform === 'darwin') {
        win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
      } else {
        win.setMenuBarVisibility?.(false);
      }

      win.webContents?.setWindowOpenHandler?.(() => ({ action: 'deny' }));
      win.webContents?.on?.('will-navigate', (navEvent, navUrl) => {
        if (navUrl !== FLOATING_SUBTITLE_URL) {
          navEvent.preventDefault?.();
        }
      });
      win.on?.('closed', () => {
        if (subtitleWindow === win) {
          subtitleWindow = null;
          subtitleLoaded = false;
          subtitleReady = false;
          currentVisible = false;
        }
      });

      subtitleWindow = win;
      await win.loadURL(FLOATING_SUBTITLE_URL);
      subtitleLoaded = true;
      return win;
    })().finally(() => {
      ensureWindowPromise = null;
    });

    return ensureWindowPromise;
  }

  function hideWindowNow(reason) {
    const wasVisible = currentVisible;
    currentVisible = false;
    lastVisibilityReason = reason;
    if (subtitleWindow && !subtitleWindow.isDestroyed?.()) {
      try {
        subtitleWindow.hide?.();
      } catch {
        /* ignore teardown errors */
      }
      pushStateToOverlay();
    }
    if (wasVisible) {
      emitMainEvent({
        type: 'visibility-changed',
        visible: false,
        reason,
      });
    }
    return false;
  }

  function computeVisibility() {
    return evaluateFloatingSubtitleVisibility({
      safeMode,
      surface,
      voiceCapabilityEnabled,
      voiceListeningActive: currentState.listening,
      mainWindowFocused,
      mainWindowVisible,
      screenInkCapturing,
      timelineMemoryEnabled,
      cuaEnabled,
    });
  }

  async function reconcileVisibility() {
    syncBackgroundThrottling();
    const verdict = computeVisibility();
    if (!verdict.visible) {
      return hideWindowNow(verdict.reason);
    }

    const win = await ensureSubtitleWindow();
    if (!win || win.isDestroyed?.()) {
      currentVisible = false;
      return false;
    }

    // Re-check after async loadURL in case main window refocused or voice stopped mid-load
    const postLoadVerdict = computeVisibility();
    if (!postLoadVerdict.visible) {
      return hideWindowNow(postLoadVerdict.reason);
    }

    const bounds = resolveTargetBounds();
    win.setFocusable?.(false);
    win.setBounds?.(bounds);
    pushStateToOverlay();

    const wasVisible = currentVisible;
    currentVisible = true;
    lastVisibilityReason = postLoadVerdict.reason;

    // HARD RED LINE: NEVER call win.show() or win.focus() — strictly non-activating showInactive()
    if (!wasVisible || !win.isVisible?.()) {
      win.showInactive?.();
    }

    if (!wasVisible) {
      emitMainEvent({
        type: 'visibility-changed',
        visible: true,
        reason: postLoadVerdict.reason,
      });
    }
    return true;
  }

  function detachMainWindow() {
    if (mainWindowCleanup) {
      try {
        mainWindowCleanup();
      } catch {
        /* ignore */
      }
      mainWindowCleanup = null;
    }
    attachedMainWindow = null;
  }

  function attachMainWindow(win) {
    detachMainWindow();
    if (!win) return;
    attachedMainWindow = win;
    mainWindowVisible = typeof win.isVisible === 'function' ? Boolean(win.isVisible()) : true;
    mainWindowFocused = typeof win.isFocused === 'function' ? Boolean(win.isFocused()) : mainWindowVisible;

    const onFocus = () => {
      mainWindowVisible = true;
      mainWindowFocused = true;
      void reconcileVisibility();
    };
    const onBlur = () => {
      mainWindowFocused = false;
      void reconcileVisibility();
    };
    const onHide = () => {
      mainWindowVisible = false;
      mainWindowFocused = false;
      void reconcileVisibility();
    };
    const onMinimize = () => {
      mainWindowVisible = false;
      mainWindowFocused = false;
      void reconcileVisibility();
    };
    const onShow = () => {
      mainWindowVisible = true;
      mainWindowFocused = typeof win.isFocused === 'function' ? Boolean(win.isFocused()) : true;
      void reconcileVisibility();
    };
    const onRestore = () => {
      mainWindowVisible = true;
      mainWindowFocused = typeof win.isFocused === 'function' ? Boolean(win.isFocused()) : true;
      void reconcileVisibility();
    };
    const onClosed = () => {
      mainWindowVisible = false;
      mainWindowFocused = false;
      void emergencyHide('main-closed');
    };

    win.on?.('focus', onFocus);
    win.on?.('blur', onBlur);
    win.on?.('hide', onHide);
    win.on?.('minimize', onMinimize);
    win.on?.('show', onShow);
    win.on?.('restore', onRestore);
    win.on?.('closed', onClosed);

    mainWindowCleanup = () => {
      win.removeListener?.('focus', onFocus);
      win.removeListener?.('blur', onBlur);
      win.removeListener?.('hide', onHide);
      win.removeListener?.('minimize', onMinimize);
      win.removeListener?.('show', onShow);
      win.removeListener?.('restore', onRestore);
      win.removeListener?.('closed', onClosed);
    };
    syncBackgroundThrottling();
  }

  function syncCapabilities(snapshot) {
    const eff = snapshot?.effective && typeof snapshot.effective === 'object'
      ? snapshot.effective
      : (snapshot ?? {});
    safeMode = Boolean(snapshot?.safeMode);
    voiceCapabilityEnabled = !safeMode && eff.voiceListeningEnabled === true;
    timelineMemoryEnabled = !safeMode && eff.timelineMemoryEnabled === true;
    cuaEnabled = !safeMode && eff.cuaEnabled === true;
    if (!voiceCapabilityEnabled || safeMode) {
      currentState = Object.freeze({
        ...createDefaultSubtitleBarState({
          theme: currentState.theme,
          locale: currentState.locale,
        }),
        listening: false,
      });
    }
    void reconcileVisibility();
  }

  function setSurface(nextSurface) {
    surface = nextSurface === 'app' ? 'app' : 'shell';
    void reconcileVisibility();
  }

  function syncPresentation({ theme, locale } = {}) {
    let changed = false;
    let nextTheme = currentState.theme;
    let nextLocale = currentState.locale;
    if (typeof theme === 'string') {
      const normalized = normalizeFloatingSubtitleTheme(theme);
      if (normalized !== currentState.theme) {
        nextTheme = normalized;
        changed = true;
      }
    }
    if (locale === 'zh' || locale === 'en') {
      const normalizedLocale = normalizeFloatingSubtitleLocale(locale);
      if (normalizedLocale !== currentState.locale) {
        nextLocale = normalizedLocale;
        changed = true;
      }
    }
    if (changed) {
      currentState = Object.freeze({
        ...currentState,
        theme: nextTheme,
        locale: nextLocale,
      });
      pushStateToOverlay();
    }
    return true;
  }

  async function setScreenInkCapturing(capturing) {
    const next = Boolean(capturing);
    if (next === screenInkCapturing) return currentVisible;
    screenInkCapturing = next;
    currentState = Object.freeze({
      ...currentState,
      screenInkActive: next,
    });
    return reconcileVisibility();
  }

  async function syncState(rawPayload) {
    if (disposed || !rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
      return false;
    }
    // Fail-closed: NEVER create or display when voice capability is off or safeMode active
    if (safeMode || !voiceCapabilityEnabled) {
      currentState = normalizeSubtitleBarSyncPayload(
        {
          ...rawPayload,
          listening: false,
          visible: false,
        },
        currentState,
      );
      return reconcileVisibility();
    }
    currentState = normalizeSubtitleBarSyncPayload(rawPayload, currentState);
    return reconcileVisibility();
  }

  async function emergencyHide(reason = 'pause-all-perception') {
    screenInkCapturing = false;
    currentState = Object.freeze({
      ...createDefaultSubtitleBarState({
        theme: currentState.theme,
        locale: currentState.locale,
      }),
      listening: false,
    });
    syncBackgroundThrottling();
    return hideWindowNow(reason);
  }

  async function handleOverlayAction(rawAction) {
    const action = normalizeFloatingSubtitleAction(rawAction);
    if (!action) {
      return { ok: false, error: 'invalid_action' };
    }

    if (action.kind === 'focus-main-window') {
      onFocusMainWindow?.();
      emitMainEvent({ type: 'action', action });
      return { ok: true, kind: action.kind };
    }

    if (action.kind === 'start-screen-ink') {
      if (safeMode) {
        return { ok: false, error: 'safe_mode' };
      }
      const started = await Promise.resolve(
        onStartScreenInk?.({
          source: 'floating-subtitle-bar',
          theme: currentState.theme,
          locale: currentState.locale,
          sessionId: currentState.boundSessionId,
        }),
      );
      return { ok: started !== false, kind: action.kind };
    }

    if (action.kind === 'mute-voice') {
      currentState = Object.freeze({
        ...createDefaultSubtitleBarState({
          theme: currentState.theme,
          locale: currentState.locale,
        }),
        listening: false,
      });
      syncBackgroundThrottling();
      hideWindowNow('muted-from-subtitle-bar');
      emitMainEvent({ type: 'action', action });
      return { ok: true, kind: action.kind };
    }

    emitMainEvent({ type: 'action', action });
    return { ok: true, kind: action.kind };
  }

  function registerIpcHandlers() {
    if (ipcRegistered || typeof ipcMain?.handle !== 'function') return;
    ipcRegistered = true;

    const assertOverlaySender = (event) => {
      if (!isAllowedFloatingSubtitleSender(event, subtitleWindow)) {
        throw new Error('Unauthorized Floating Subtitle overlay IPC sender');
      }
    };

    ipcMain.handle(FLOATING_SUBTITLE_OVERLAY_CHANNELS.READY, (event) => {
      assertOverlaySender(event);
      subtitleReady = true;
      pushStateToOverlay();
      return currentState;
    });

    ipcMain.handle(FLOATING_SUBTITLE_OVERLAY_CHANNELS.ACTION, async (event, rawAction) => {
      assertOverlaySender(event);
      return handleOverlayAction(rawAction);
    });
  }

  function dispose() {
    disposed = true;
    detachMainWindow();
    if (ipcRegistered && typeof ipcMain?.removeHandler === 'function') {
      for (const ch of Object.values(FLOATING_SUBTITLE_OVERLAY_CHANNELS)) {
        try {
          ipcMain.removeHandler(ch);
        } catch {
          /* ignore */
        }
      }
      ipcRegistered = false;
    }
    if (subtitleWindow && !subtitleWindow.isDestroyed?.()) {
      try {
        subtitleWindow.destroy?.();
      } catch {
        /* ignore */
      }
    }
    subtitleWindow = null;
    subtitleLoaded = false;
    subtitleReady = false;
    currentVisible = false;
  }

  return {
    getState: () => currentState,
    getSubtitleWindow: () => subtitleWindow,
    isVisible: () => currentVisible,
    isReady: () => subtitleReady,
    getLastVisibilityReason: () => lastVisibilityReason,
    registerIpcHandlers,
    attachMainWindow,
    syncCapabilities,
    setSurface,
    syncPresentation,
    setScreenInkCapturing,
    syncState,
    emergencyHide,
    dispose,
  };
}
