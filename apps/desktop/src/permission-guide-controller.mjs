/**
 * Electron Main macOS Permission Drag Guide Controller.
 *
 * Displays a compact floating drag-to-authorize card right beside macOS System Settings
 * (Accessibility / Screen Recording) so the user can drag the `Phytory.app` icon directly
 * into the macOS permission list.
 *
 * Security & lifecycle guarantees:
 * - Strictly macOS (`platform === 'darwin'`) and strictly for `'accessibility' | 'screen'`.
 * - Isolated BrowserWindow boundary: loads ONLY `phytory-app://shell/permission-guide.html`
 *   with dedicated minimal `permission-guide-preload.cjs` and independent sender validation
 *   `isAllowedPermissionGuideSender(event, guideWindow)`.
 * - Zero Accessibility permission needed to locate System Settings: uses `CGWindowListCopyWindowInfo`
 *   layer-0 bounds lookup via built-in macOS `osascript` JXA (injectable for tests).
 * - Synchronous native file drag via `event.sender.startDrag({ file, icon })` backed by a
 *   pre-cached `NativeImage` icon so OS drag initiation never misses the pointer gesture.
 * - All background timers are `.unref?.()`'d and cleaned up on grant, Settings close, Esc/Close,
 *   or `dispose()`.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DESKTOP_SHELL_ORIGIN,
  PERMISSION_GUIDE_OVERLAY_CHANNELS,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  PERMISSION_GUIDE_DEFAULT_HEIGHT,
  PERMISSION_GUIDE_DEFAULT_WIDTH,
  PERMISSION_GUIDE_PATHNAME,
  PERMISSION_GUIDE_URL,
  computePermissionGuideBounds,
  createPermissionGuideState,
  isPermissionGuideTarget,
  normalizePermissionGuideLocale,
  normalizePermissionGuideTheme,
  resolveMacAppBundlePath,
} from '../../../packages/workbench-protocols/src/permission-guide-contract.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PERMISSION_GUIDE_PRELOAD_PATH = join(__dirname, 'permission-guide-preload.cjs');

const DEFAULT_POLL_INTERVAL_MS = 1000;
const DEFAULT_INITIAL_ALIGN_ATTEMPTS = 4;
const DEFAULT_INITIAL_ALIGN_DELAY_MS = 160;
const DEFAULT_GRANTED_CLOSE_DELAY_MS = 950;
const DEFAULT_MAX_GUIDE_LIFETIME_MS = 10 * 60 * 1000;
const SETTINGS_BOUNDS_QUERY_TIMEOUT_MS = 1500;

const JXA_SYSTEM_SETTINGS_BOUNDS_SCRIPT = [
  'ObjC.import("AppKit");',
  'ObjC.import("CoreGraphics");',
  'const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier($("com.apple.systempreferences"));',
  'if (!apps || apps.count === 0) { ""; } else {',
  '  const pid = apps.objectAtIndex(0).processIdentifier;',
  '  const raw = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, $.kCGNullWindowID);',
  '  const list = raw ? (ObjC.deepUnwrap(ObjC.castRefToObject(raw)) || []) : [];',
  '  let best = null;',
  '  let bestArea = 0;',
  '  for (let i = 0; i < list.length; i += 1) {',
  '    const w = list[i];',
  '    if (!w || w.kCGWindowLayer !== 0 || w.kCGWindowOwnerPID !== pid) continue;',
  '    const b = w.kCGWindowBounds;',
  '    if (!b || !(b.Width > 200) || !(b.Height > 200)) continue;',
  '    const area = b.Width * b.Height;',
  '    if (area > bestArea) { bestArea = area; best = { x: b.X, y: b.Y, width: b.Width, height: b.Height }; }',
  '  }',
  '  best ? JSON.stringify(best) : "";',
  '}',
].join('\n');

function parseCanonicalGuideUrl(rawUrl) {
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
 * Independent IPC sender guard exclusively bound to the Permission Guide
 * BrowserWindow's mainFrame at `phytory-app://shell/permission-guide.html`.
 */
export function isAllowedPermissionGuideSender(event, guideWindow) {
  if (!guideWindow || guideWindow.isDestroyed?.()) return false;
  if (!event || event.sender !== guideWindow.webContents) return false;
  if (event.senderFrame !== guideWindow.webContents.mainFrame) return false;
  const parsed = parseCanonicalGuideUrl(event.senderFrame?.url);
  return parsed !== null && parsed.origin === DESKTOP_SHELL_ORIGIN && parsed.pathname === PERMISSION_GUIDE_PATHNAME;
}

/**
 * Query the largest on-screen macOS System Settings (`com.apple.systempreferences`)
 * layer-0 window bounds in Electron logical screen coordinates without requiring
 * Accessibility permission.
 */
export function queryMacSystemSettingsBounds({
  execFileFn = execFile,
  timeoutMs = SETTINGS_BOUNDS_QUERY_TIMEOUT_MS,
} = {}) {
  return new Promise((resolveBounds) => {
    try {
      execFileFn(
        '/usr/bin/osascript',
        ['-l', 'JavaScript', '-e', JXA_SYSTEM_SETTINGS_BOUNDS_SCRIPT],
        { timeout: timeoutMs, windowsHide: true },
        (err, stdout) => {
          if (err || typeof stdout !== 'string') {
            resolveBounds(null);
            return;
          }
          const trimmed = stdout.trim();
          if (!trimmed) {
            resolveBounds(null);
            return;
          }
          try {
            const parsed = JSON.parse(trimmed);
            if (
              parsed
              && typeof parsed.x === 'number'
              && typeof parsed.y === 'number'
              && typeof parsed.width === 'number'
              && typeof parsed.height === 'number'
              && parsed.width > 200
              && parsed.height > 200
            ) {
              resolveBounds({
                x: Math.round(parsed.x),
                y: Math.round(parsed.y),
                width: Math.round(parsed.width),
                height: Math.round(parsed.height),
              });
              return;
            }
          } catch {
            /* ignore malformed stdout */
          }
          resolveBounds(null);
        },
      );
    } catch {
      resolveBounds(null);
    }
  });
}

function sleepUnref(ms) {
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

export function createPermissionGuideController({
  electron,
  platform = process.platform,
  execPath = process.execPath,
  resolveIconPath = null,
  readPermissionStatus = null,
  findSystemSettingsBounds = null,
  fileExists = existsSync,
  onFocusMainWindow = null,
  onPermissionGranted = null,
  preloadPath = PERMISSION_GUIDE_PRELOAD_PATH,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  initialAlignAttempts = DEFAULT_INITIAL_ALIGN_ATTEMPTS,
  initialAlignDelayMs = DEFAULT_INITIAL_ALIGN_DELAY_MS,
  grantedCloseDelayMs = DEFAULT_GRANTED_CLOSE_DELAY_MS,
  maxLifetimeMs = DEFAULT_MAX_GUIDE_LIFETIME_MS,
} = {}) {
  const { app, BrowserWindow, ipcMain, nativeImage, screen, shell } = electron ?? {};

  let guideWindow = null;
  let guideLoaded = false;
  let ensureWindowPromise = null;
  let ipcRegistered = false;
  let disposed = false;

  let currentLocale = 'zh';
  let currentTheme = 'archival-light';
  let currentState = createPermissionGuideState();
  let currentVisible = false;
  let showGeneration = 0;

  let cachedBundlePath = undefined;
  let cachedDragIcon = null;

  let pollTimer = null;
  let grantedCloseTimer = null;
  let lifetimeTimer = null;
  let pollInFlight = false;
  let sawSettingsWindow = false;
  let lastSettingsBounds = null;
  let userMovedWindow = false;
  let programmaticMove = false;

  let startDragListener = null;

  function resolveAppBundlePath() {
    if (cachedBundlePath !== undefined) return cachedBundlePath;
    if (platform !== 'darwin') {
      cachedBundlePath = null;
      return null;
    }
    const candidate = resolveMacAppBundlePath(execPath);
    if (!candidate) {
      cachedBundlePath = null;
      return null;
    }
    try {
      cachedBundlePath = fileExists(candidate) ? candidate : null;
    } catch {
      cachedBundlePath = null;
    }
    return cachedBundlePath;
  }

  async function ensureDragIcon(bundlePath) {
    if (cachedDragIcon) return cachedDragIcon;
    const iconPath = typeof resolveIconPath === 'function' ? resolveIconPath() : null;
    if (iconPath && typeof nativeImage?.createFromPath === 'function') {
      try {
        const img = nativeImage.createFromPath(iconPath);
        const nonEmpty = img && (typeof img.isEmpty === 'function' ? !img.isEmpty() : true);
        if (nonEmpty) {
          cachedDragIcon = typeof img.resize === 'function'
            ? img.resize({ width: 56, height: 56 })
            : img;
          return cachedDragIcon;
        }
      } catch {
        /* fallback to app.getFileIcon */
      }
    }
    if (bundlePath && typeof app?.getFileIcon === 'function') {
      try {
        const fileImg = await app.getFileIcon(bundlePath, { size: 'large' });
        const nonEmpty = fileImg && (typeof fileImg.isEmpty === 'function' ? !fileImg.isEmpty() : true);
        if (nonEmpty) {
          cachedDragIcon = typeof fileImg.resize === 'function'
            ? fileImg.resize({ width: 56, height: 56 })
            : fileImg;
          return cachedDragIcon;
        }
      } catch {
        /* ignore icon fetch error */
      }
    }
    return null;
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
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
      primary: true,
    }];
  }

  function isTargetGranted(target) {
    if (typeof readPermissionStatus !== 'function') return false;
    try {
      return readPermissionStatus(target) === 'granted';
    } catch {
      return false;
    }
  }

  async function lookupSettingsBounds() {
    if (platform !== 'darwin') return null;
    try {
      if (typeof findSystemSettingsBounds === 'function') {
        return await findSystemSettingsBounds();
      }
      return await queryMacSystemSettingsBounds();
    } catch {
      return null;
    }
  }

  function clearTimers() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (grantedCloseTimer) {
      clearTimeout(grantedCloseTimer);
      grantedCloseTimer = null;
    }
    if (lifetimeTimer) {
      clearTimeout(lifetimeTimer);
      lifetimeTimer = null;
    }
    pollInFlight = false;
  }

  function pushStateToOverlay() {
    if (!guideWindow || guideWindow.isDestroyed?.() || !guideLoaded) return;
    try {
      guideWindow.webContents.send(PERMISSION_GUIDE_OVERLAY_CHANNELS.STATE_PUSH, currentState);
    } catch {
      /* ignore teardown errors */
    }
  }

  function applyWindowBounds(bounds) {
    if (!guideWindow || guideWindow.isDestroyed?.()) return;
    programmaticMove = true;
    try {
      guideWindow.setBounds?.({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
      });
    } catch {
      /* ignore teardown errors */
    } finally {
      programmaticMove = false;
    }
  }

  async function ensureGuideWindow(initialBounds) {
    if (disposed || typeof BrowserWindow !== 'function') return null;
    if (guideWindow && !guideWindow.isDestroyed?.()) {
      return guideWindow;
    }
    if (ensureWindowPromise) {
      return ensureWindowPromise;
    }

    ensureWindowPromise = (async () => {
      guideLoaded = false;
      const win = new BrowserWindow({
        x: initialBounds.x,
        y: initialBounds.y,
        width: initialBounds.width,
        height: initialBounds.height,
        frame: false,
        transparent: true,
        backgroundColor: '#00000000',
        hasShadow: false,
        resizable: false,
        movable: true,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        focusable: true,
        acceptFirstMouse: true,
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

      win.setAlwaysOnTop?.(true, 'floating');
      if (platform === 'darwin') {
        win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
      }
      win.webContents?.setWindowOpenHandler?.(() => ({ action: 'deny' }));
      win.webContents?.on?.('will-navigate', (navEvent, navUrl) => {
        if (navUrl !== PERMISSION_GUIDE_URL) {
          navEvent.preventDefault?.();
        }
      });
      win.on?.('moved', () => {
        if (!programmaticMove && currentVisible) {
          userMovedWindow = true;
        }
      });
      win.on?.('closed', () => {
        if (guideWindow === win) {
          guideWindow = null;
          guideLoaded = false;
          currentVisible = false;
          clearTimers();
        }
      });

      guideWindow = win;
      await win.loadURL(PERMISSION_GUIDE_URL);
      if (disposed || guideWindow !== win || win.isDestroyed?.()) {
        return null;
      }
      guideLoaded = true;
      return win;
    })().finally(() => {
      ensureWindowPromise = null;
    });

    return ensureWindowPromise;
  }

  function dismiss() {
    showGeneration += 1;
    clearTimers();
    currentVisible = false;
    sawSettingsWindow = false;
    lastSettingsBounds = null;
    userMovedWindow = false;
    if (guideWindow && !guideWindow.isDestroyed?.()) {
      try {
        guideWindow.hide?.();
      } catch {
        /* ignore teardown errors */
      }
    }
    return true;
  }

  function scheduleGrantedAutoClose(generation) {
    if (grantedCloseTimer) {
      clearTimeout(grantedCloseTimer);
      grantedCloseTimer = null;
    }
    const target = currentState.target;
    currentState = createPermissionGuideState({
      ...currentState,
      granted: true,
    });
    pushStateToOverlay();
    try {
      onPermissionGranted?.(target);
    } catch {
      /* isolate callback errors */
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    grantedCloseTimer = setTimeout(() => {
      if (disposed || generation !== showGeneration) return;
      dismiss();
    }, grantedCloseDelayMs);
    grantedCloseTimer.unref?.();
  }

  async function runPollTick(generation) {
    if (disposed || generation !== showGeneration || !currentVisible || pollInFlight) return;
    pollInFlight = true;
    try {
      if (isTargetGranted(currentState.target)) {
        scheduleGrantedAutoClose(generation);
        return;
      }

      const settingsBounds = await lookupSettingsBounds();
      if (disposed || generation !== showGeneration || !currentVisible) return;

      if (settingsBounds) {
        const moved = !lastSettingsBounds
          || lastSettingsBounds.x !== settingsBounds.x
          || lastSettingsBounds.y !== settingsBounds.y
          || lastSettingsBounds.width !== settingsBounds.width
          || lastSettingsBounds.height !== settingsBounds.height;
        sawSettingsWindow = true;
        lastSettingsBounds = settingsBounds;

        if (moved && !userMovedWindow) {
          const nextBounds = computePermissionGuideBounds({
            settingsBounds,
            displays: getDisplays(),
            panelSize: {
              width: PERMISSION_GUIDE_DEFAULT_WIDTH,
              height: PERMISSION_GUIDE_DEFAULT_HEIGHT,
            },
          });
          applyWindowBounds(nextBounds);
          if (nextBounds.placement !== currentState.placement) {
            currentState = createPermissionGuideState({
              ...currentState,
              placement: nextBounds.placement,
            });
            pushStateToOverlay();
          }
        }
      } else if (sawSettingsWindow) {
        // User closed System Settings after it had opened — dismiss the companion guide.
        dismiss();
      }
    } finally {
      pollInFlight = false;
    }
  }

  function startMonitoring(generation) {
    clearTimers();
    if (pollIntervalMs > 0) {
      pollTimer = setInterval(() => {
        void runPollTick(generation);
      }, pollIntervalMs);
      pollTimer.unref?.();
    }
    if (maxLifetimeMs > 0) {
      lifetimeTimer = setTimeout(() => {
        if (disposed || generation !== showGeneration) return;
        dismiss();
      }, maxLifetimeMs);
      lifetimeTimer.unref?.();
    }
  }

  async function showForTarget(target, { locale, theme } = {}) {
    if (disposed || platform !== 'darwin') return false;
    if (!isPermissionGuideTarget(target)) return false;

    if (locale === 'zh' || locale === 'en') {
      currentLocale = normalizePermissionGuideLocale(locale);
    }
    if (typeof theme === 'string' && theme.trim()) {
      currentTheme = normalizePermissionGuideTheme(theme);
    }

    // Already authorized: dismiss any stale guide instead of popping an unnecessary card.
    if (isTargetGranted(target)) {
      dismiss();
      return false;
    }

    const generation = ++showGeneration;
    clearTimers();
    sawSettingsWindow = false;
    lastSettingsBounds = null;
    userMovedWindow = false;

    const bundlePath = resolveAppBundlePath();
    const appName = bundlePath ? basename(bundlePath) : 'Phytory.app';

    const initialBounds = computePermissionGuideBounds({
      settingsBounds: null,
      displays: getDisplays(),
      panelSize: {
        width: PERMISSION_GUIDE_DEFAULT_WIDTH,
        height: PERMISSION_GUIDE_DEFAULT_HEIGHT,
      },
    });

    const [win, dragIcon, firstBounds] = await Promise.all([
      ensureGuideWindow(initialBounds),
      ensureDragIcon(bundlePath),
      lookupSettingsBounds(),
    ]);

    if (disposed || generation !== showGeneration || !win || win.isDestroyed?.()) {
      return false;
    }

    let settingsBounds = firstBounds;
    const maxRetries = Math.max(0, Number.isFinite(initialAlignAttempts) ? initialAlignAttempts : 0);
    for (let attempt = 0; !settingsBounds && attempt < maxRetries; attempt += 1) {
      await sleepUnref(initialAlignDelayMs);
      if (disposed || generation !== showGeneration || win.isDestroyed?.()) {
        return false;
      }
      if (isTargetGranted(target)) {
        dismiss();
        return false;
      }
      settingsBounds = await lookupSettingsBounds();
    }

    if (disposed || generation !== showGeneration || win.isDestroyed?.()) {
      return false;
    }

    if (settingsBounds) {
      sawSettingsWindow = true;
      lastSettingsBounds = settingsBounds;
    }

    const finalBounds = computePermissionGuideBounds({
      settingsBounds,
      displays: getDisplays(),
      panelSize: {
        width: PERMISSION_GUIDE_DEFAULT_WIDTH,
        height: PERMISSION_GUIDE_DEFAULT_HEIGHT,
      },
    });

    currentState = createPermissionGuideState({
      target,
      locale: currentLocale,
      theme: currentTheme,
      placement: finalBounds.placement,
      appName,
      draggable: Boolean(bundlePath && dragIcon),
      granted: false,
      showRevealInFinder: Boolean(bundlePath),
    });

    applyWindowBounds(finalBounds);
    pushStateToOverlay();
    currentVisible = true;

    if (typeof win.showInactive === 'function') {
      win.showInactive();
    } else {
      win.show?.();
    }

    startMonitoring(generation);
    return true;
  }

  function syncPresentation({ locale, theme } = {}) {
    let changed = false;
    if (locale === 'zh' || locale === 'en') {
      const nextLocale = normalizePermissionGuideLocale(locale);
      if (nextLocale !== currentLocale) {
        currentLocale = nextLocale;
        changed = true;
      }
    }
    if (typeof theme === 'string' && theme.trim()) {
      const nextTheme = normalizePermissionGuideTheme(theme);
      if (nextTheme !== currentTheme) {
        currentTheme = nextTheme;
        changed = true;
      }
    }
    if (changed && currentVisible) {
      currentState = createPermissionGuideState({
        ...currentState,
        locale: currentLocale,
        theme: currentTheme,
      });
      pushStateToOverlay();
    }
    return currentState;
  }

  function registerIpcHandlers() {
    if (ipcRegistered || !ipcMain) return;
    ipcRegistered = true;

    const assertGuideSender = (event) => {
      if (!isAllowedPermissionGuideSender(event, guideWindow)) {
        throw new Error('Unauthorized permission guide IPC sender');
      }
    };

    ipcMain.handle(PERMISSION_GUIDE_OVERLAY_CHANNELS.READY, (event) => {
      assertGuideSender(event);
      return currentState;
    });

    ipcMain.handle(PERMISSION_GUIDE_OVERLAY_CHANNELS.REVEAL_IN_FINDER, (event) => {
      assertGuideSender(event);
      const bundlePath = resolveAppBundlePath();
      if (!bundlePath || typeof shell?.showItemInFolder !== 'function') {
        return false;
      }
      shell.showItemInFolder(bundlePath);
      return true;
    });

    ipcMain.handle(PERMISSION_GUIDE_OVERLAY_CHANNELS.FOCUS_MAIN, (event) => {
      assertGuideSender(event);
      dismiss();
      try {
        onFocusMainWindow?.();
      } catch {
        /* isolate focus errors */
      }
      return true;
    });

    ipcMain.handle(PERMISSION_GUIDE_OVERLAY_CHANNELS.CLOSE, (event) => {
      assertGuideSender(event);
      dismiss();
      return true;
    });

    startDragListener = (event) => {
      if (!isAllowedPermissionGuideSender(event, guideWindow)) return;
      const bundlePath = resolveAppBundlePath();
      if (!bundlePath || !cachedDragIcon || typeof event.sender?.startDrag !== 'function') {
        return;
      }
      try {
        event.sender.startDrag({
          file: bundlePath,
          icon: cachedDragIcon,
        });
      } catch {
        /* ignore native drag cancellation */
      }
    };
    ipcMain.on?.(PERMISSION_GUIDE_OVERLAY_CHANNELS.START_DRAG, startDragListener);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    showGeneration += 1;
    clearTimers();
    currentVisible = false;
    if (ipcRegistered && ipcMain) {
      for (const ch of [
        PERMISSION_GUIDE_OVERLAY_CHANNELS.READY,
        PERMISSION_GUIDE_OVERLAY_CHANNELS.REVEAL_IN_FINDER,
        PERMISSION_GUIDE_OVERLAY_CHANNELS.FOCUS_MAIN,
        PERMISSION_GUIDE_OVERLAY_CHANNELS.CLOSE,
      ]) {
        ipcMain.removeHandler?.(ch);
      }
      if (startDragListener) {
        ipcMain.removeListener?.(PERMISSION_GUIDE_OVERLAY_CHANNELS.START_DRAG, startDragListener);
        startDragListener = null;
      }
      ipcRegistered = false;
    }
    if (guideWindow && !guideWindow.isDestroyed?.()) {
      try {
        guideWindow.destroy?.();
      } catch {
        /* ignore destroy errors */
      }
    }
    guideWindow = null;
    guideLoaded = false;
  }

  return {
    registerIpcHandlers,
    showForTarget,
    syncPresentation,
    dismiss,
    dispose,
    getState: () => currentState,
    isVisible: () => currentVisible,
    getWindow: () => guideWindow,
  };
}
