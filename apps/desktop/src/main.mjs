/**
 * First-party Phytory Electron 44 desktop shell (ADR 0039 / ADR 0040).
 * Thin GUI & security boundary adapter: single-instance lock, BrowserWindow/Tray/Menu/dialogs,
 * IPC sender origin checks, and loopback WebSocket cookie injection — delegating headless
 * engine lifecycle, vault, recovery, and protocol proxy to DesktopEngineSession.
 */
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_DESKTOP_CAPABILITIES_PREFS,
  DESKTOP_APP_DISPLAY_NAME_ZH,
  DESKTOP_APP_NAME,
  DESKTOP_APP_ORIGIN,
  DESKTOP_BUNDLE_ID,
  DESKTOP_CUA_BLOCK_SYSTEM_INPUT,
  DESKTOP_PRELOAD_CHANNELS,
  DESKTOP_SHELL_ORIGIN,
  isValidDesktopPermissionSettingsTarget,
  normalizeDesktopCapabilitiesPrefs,
  resolveEffectiveDesktopCapabilities,
  sanitizeDesktopCapabilitiesPatch,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  isPermissionGuideTarget,
  normalizePermissionSettingsOpenRequest,
} from '../../../packages/workbench-protocols/src/permission-guide-contract.mjs';
import {
  createDesktopEngineSession,
  resolveDesktopBootstrapOptions,
  sanitizeRecoveryDetail,
} from './desktop-engine-session.mjs';
import { loadDesktopPrefs, saveDesktopPrefs } from './desktop-prefs.mjs';
import { createFloatingSubtitleController } from './floating-subtitle-controller.mjs';
import { DESKTOP_RELEASES_URL, hasEnabledDesktopPerception } from './menu.mjs';
import {
  classifyDesktopSurface,
  createDesktopMenuShellController,
  extractCanonicalOrigin,
  isRecoveryShellUrl,
} from './menu-shell-controller.mjs';
import { createPermissionGuideController } from './permission-guide-controller.mjs';
import { privilegedSchemeSpec } from './protocol-proxy.mjs';
import { createScreenInkOverlayController } from './screen-ink-overlay-controller.mjs';
import { loadWindowState, MIN_WINDOW_BOUNDS, saveWindowState } from './window-state.mjs';
import { registerWizardSecretIpcHandlers } from './wizard-secret-ipc.mjs';
import { registerWorkspaceOpenIpcHandler } from './workspace-open-ipc.mjs';

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(__dirname, '..');
const REPO_ROOT = resolve(APP_ROOT, '..', '..');
const RELEASES_URL = DESKTOP_RELEASES_URL;

export { classifyDesktopSurface, isRecoveryShellUrl, resolveDesktopBootstrapOptions };

export function resolveDesktopIconPath({
  preferIco = false,
  repoRoot = REPO_ROOT,
  appRoot = APP_ROOT,
  resourcesPath = process.resourcesPath,
} = {}) {
  const filenames = preferIco ? ['icon.ico', 'icon.png'] : ['icon.png', 'icon.ico'];
  const bases = [
    join(repoRoot, 'packaging', 'icons'),
    join(appRoot, 'packaging', 'icons'),
    ...(resourcesPath ? [join(resourcesPath, 'packaging', 'icons')] : []),
    join(appRoot, 'shell'),
  ];
  for (const filename of filenames) {
    for (const base of bases) {
      const candidate = join(base, filename);
      if (existsSync(candidate)) return candidate;
    }
  }
  const brandFallback = join(repoRoot, 'workbench', 'assets', 'brand', 'phytory-mark-v3.png');
  return existsSync(brandFallback) ? brandFallback : null;
}

function getMainWindowSenderOrigin(event, mainWindow) {
  if (!mainWindow || mainWindow.isDestroyed()) return null;
  if (event?.sender !== mainWindow.webContents || event?.senderFrame !== mainWindow.webContents.mainFrame) {
    return null;
  }
  return extractCanonicalOrigin(event?.senderFrame?.url);
}

export function isAllowedOriginSender(event, mainWindow) {
  const origin = getMainWindowSenderOrigin(event, mainWindow);
  return origin === DESKTOP_APP_ORIGIN || origin === DESKTOP_SHELL_ORIGIN;
}

export function isAllowedAppOriginSender(event, mainWindow) {
  return getMainWindowSenderOrigin(event, mainWindow) === DESKTOP_APP_ORIGIN;
}

/**
 * 4-factor fail-closed Electron media permission whitelist (ADR-0040 §1):
 *   1. Request comes from `mainWindow.webContents` main frame (`isMainFrame !== false`)
 *   2. Canonical origin of both mainFrame and requestingUrl/securityOrigin === `phytory-app://app`
 *   3. Permission === `'media'` and `details.mediaTypes` is non-empty and strictly `['audio']` only (video always denied)
 *   4. Live Voice Listening is explicitly enabled
 */
export function isAllowedDesktopMediaPermissionRequest({
  webContents,
  permission,
  details = {},
  mainWindow,
  voiceListeningEnabled = false,
} = {}) {
  if (voiceListeningEnabled !== true) return false;
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (!webContents || webContents !== mainWindow.webContents) return false;
  if (details?.isMainFrame === false) return false;
  if (extractCanonicalOrigin(mainWindow.webContents.mainFrame?.url) !== DESKTOP_APP_ORIGIN) return false;
  if (typeof details?.requestingUrl === 'string' && details.requestingUrl.length > 0) {
    if (extractCanonicalOrigin(details.requestingUrl) !== DESKTOP_APP_ORIGIN) return false;
  }
  if (typeof details?.securityOrigin === 'string' && details.securityOrigin.length > 0) {
    if (extractCanonicalOrigin(details.securityOrigin) !== DESKTOP_APP_ORIGIN) return false;
  }
  if (permission !== 'media') return false;
  const mediaTypes = details?.mediaTypes;
  if (!Array.isArray(mediaTypes) || mediaTypes.length === 0) return false;
  return mediaTypes.every((mediaType) => mediaType === 'audio');
}

const SYSTEM_PERMISSION_SETTINGS_URLS = Object.freeze({
  darwin: Object.freeze({
    microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
    screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
    accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  }),
  win32: Object.freeze({
    microphone: 'ms-settings:privacy-microphone',
    screen: 'ms-settings:privacy-graphicscaptureprogrammatic',
    accessibility: 'ms-settings:easeofaccess',
  }),
});

export function startDesktopApp({
  electron = require('electron'),
  argv = process.argv,
  env = process.env,
  platform = process.platform,
  execPath = process.execPath,
  resourcesPath = process.resourcesPath,
  isPackaged,
  repoRoot = REPO_ROOT,
  dirs: providedDirs = null,
  createHostSupervisor,
  hostSupervisorFactory,
  createCredentialVault,
  loadDesktopPrefsFn = loadDesktopPrefs,
  saveDesktopPrefsFn = saveDesktopPrefs,
  findSystemSettingsBounds = null,
  fetchFn = globalThis.fetch,
} = {}) {
  const {
    app,
    BrowserWindow,
    clipboard,
    dialog,
    ipcMain,
    Menu,
    protocol,
    safeStorage,
    screen,
    session,
    shell,
    systemPreferences,
    Tray,
    nativeImage,
  } = electron;

  app.setName(DESKTOP_APP_NAME);
  if (platform === 'win32') {
    app.setAppUserModelId(DESKTOP_BUNDLE_ID);
  }
  protocol.registerSchemesAsPrivileged(privilegedSchemeSpec());

  const packaged = typeof isPackaged === 'boolean' ? isPackaged : Boolean(app.isPackaged);
  const appPath = app.getAppPath();
  const appVersion = app.getVersion();

  // Single instance lock: focus primary window on second launch
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return null;
  }

  let mainWindow = null;
  let quitting = false;
  let skipQuitConfirmation = false;
  let closeDecisionInFlight = false;
  let currentCapabilitiesPrefs = normalizeDesktopCapabilitiesPrefs(DEFAULT_DESKTOP_CAPABILITIES_PREFS);
  let capabilitiesSaveChain = Promise.resolve();

  const engine = createDesktopEngineSession({
    argv,
    env,
    resourcesPath,
    isPackaged: packaged,
    appPath,
    appVersion,
    dirs: providedDirs,
    repoRoot,
    appRoot: APP_ROOT,
    desktopSrcDir: __dirname,
    shellDir: join(APP_ROOT, 'shell'),
    cryptoAdapter: safeStorage,
    ...(hostSupervisorFactory ? { hostSupervisorFactory } : {}),
    ...(createHostSupervisor ? { createHostSupervisor } : {}),
    ...(createCredentialVault ? { createCredentialVault } : {}),
    loadDesktopPrefsFn,
    fetchFn,
  });

  const { dirs } = engine;

  function buildCapabilitiesSnapshot() {
    const effective = resolveEffectiveDesktopCapabilities(currentCapabilitiesPrefs);
    const booted = engine.getBootedCapabilities();
    const restartRequired =
      effective.cuaEnabled !== booted.cuaEnabled
      || effective.voiceListeningEnabled !== booted.voiceListeningEnabled;
    return Object.freeze({
      prefs: currentCapabilitiesPrefs,
      effective,
      blockSystemInput: DESKTOP_CUA_BLOCK_SYSTEM_INPUT,
      restartRequired,
    });
  }

  function broadcastCapabilitiesSnapshot(snapshot) {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (classifyDesktopSurface(mainWindow.webContents.mainFrame?.url) !== 'app') return;
    try {
      mainWindow.webContents.send(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_ON_CHANGE, snapshot);
    } catch {
      /* ignore transient IPC send errors during window teardown */
    }
  }

  let floatingSubtitle = null;
  let liveVoiceListeningActive = false;

  function syncMenuCapabilitiesWithLiveVoice(snapshot = buildCapabilitiesSnapshot()) {
    const activeVoice = Boolean(
      snapshot.effective?.voiceListeningEnabled
      && liveVoiceListeningActive,
    );
    menuShell?.syncCapabilitiesState({
      ...snapshot,
      voiceListeningActive: activeVoice,
    });
  }

  function broadcastSubtitleBarEvent(eventPayload) {
    if (eventPayload?.type === 'action' && eventPayload?.action?.kind === 'mute-voice') {
      liveVoiceListeningActive = false;
      syncMenuCapabilitiesWithLiveVoice();
    }
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (classifyDesktopSurface(mainWindow.webContents.mainFrame?.url) !== 'app') return;
    try {
      mainWindow.webContents.send(DESKTOP_PRELOAD_CHANNELS.SUBTITLE_BAR_ON_EVENT, eventPayload);
    } catch {
      /* ignore transient IPC send errors during window teardown */
    }
  }

  function broadcastScreenInkEvent(eventPayload) {
    if (eventPayload?.type === 'state-changed') {
      void floatingSubtitle?.setScreenInkCapturing?.(eventPayload.mode === 'capture');
    } else if (
      eventPayload?.type === 'snapshot-captured'
      || eventPayload?.type === 'cancelled'
      || eventPayload?.type === 'snapshot-blocked'
    ) {
      void floatingSubtitle?.setScreenInkCapturing?.(false);
    }
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (classifyDesktopSurface(mainWindow.webContents.mainFrame?.url) !== 'app') return;
    try {
      mainWindow.webContents.send(DESKTOP_PRELOAD_CHANNELS.SCREEN_INK_ON_EVENT, eventPayload);
    } catch {
      /* ignore transient IPC send errors during window teardown */
    }
  }

  const permissionGuide = createPermissionGuideController({
    electron,
    platform,
    execPath,
    resolveIconPath: () => resolveDesktopIconPath({ preferIco: false, resourcesPath }),
    readPermissionStatus: (target) => (
      target === 'accessibility' ? readAccessibilityStatus() : readMediaAccessStatus(target)
    ),
    ...(findSystemSettingsBounds ? { findSystemSettingsBounds } : {}),
    onFocusMainWindow: () => menuShell?.showAndFocusMainWindow?.(),
  });

  const screenInkOverlay = createScreenInkOverlayController({
    electron,
    platform,
    onMainEvent: broadcastScreenInkEvent,
  });

  floatingSubtitle = createFloatingSubtitleController({
    electron,
    platform,
    onMainEvent: broadcastSubtitleBarEvent,
    onStartScreenInk: (opts) => {
      const effective = resolveEffectiveDesktopCapabilities(currentCapabilitiesPrefs);
      return !effective.experimentalDesktopCapabilitiesEnabled
        ? false
        : screenInkOverlay.startCapture(opts);
    },
    onFocusMainWindow: () => menuShell?.showAndFocusMainWindow?.(),
  });

  engine.onScreenInkCommand((command) => {
    const effective = resolveEffectiveDesktopCapabilities(currentCapabilitiesPrefs);
    if (!effective.experimentalDesktopCapabilitiesEnabled && command?.action !== 'clear') return;
    void screenInkOverlay.dispatch(command).catch(() => {});
  });

  function applyLoadedCapabilitiesPrefs(loaded) {
    currentCapabilitiesPrefs = normalizeDesktopCapabilitiesPrefs(loaded);
    const snapshot = buildCapabilitiesSnapshot();
    screenInkOverlay.syncShortcut(snapshot.prefs.screenInkShortcut, {
      disabled: !snapshot.effective.experimentalDesktopCapabilitiesEnabled,
    });
    floatingSubtitle.syncCapabilities(snapshot);
    return snapshot;
  }

  async function refreshCapabilitiesPrefsFromDisk() {
    const loaded = await loadDesktopPrefsFn(dirs.desktopPrefsFile);
    return applyLoadedCapabilitiesPrefs(loaded);
  }

  async function syncScreenInkHostConfig(snapshot) {
    if (!engine.getHostSession()) return;
    try {
      await engine.fetchHost('/thoughtdag/api/screen-ink/config', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          experimentalDesktopCapabilitiesEnabled: snapshot.effective.experimentalDesktopCapabilitiesEnabled,
        }),
      });
    } catch {
      /* best-effort hot sync; persisted prefs also apply on next host boot */
    }
  }

  async function syncTimelineMemoryHostConfig(snapshot) {
    if (!engine.getHostSession()) return;
    try {
      await engine.fetchHost('/thoughtdag/api/timeline-memory/config', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          enabled: snapshot.effective.timelineMemoryEnabled,
          paused: !snapshot.effective.timelineMemoryEnabled,
          timelineAppWhitelist: [...snapshot.prefs.timelineAppWhitelist],
          timelineRetentionDays: snapshot.prefs.timelineRetentionDays,
          timelineMaxBytes: snapshot.prefs.timelineMaxBytes,
        }),
      });
    } catch {
      /* best-effort hot sync; persisted prefs also apply on next host boot */
    }
  }

  async function applyCapabilitiesPatch(rawPatch) {
    const sanitized = sanitizeDesktopCapabilitiesPatch(rawPatch);
    const task = capabilitiesSaveChain.then(async () => {
      if (Object.keys(sanitized).length > 0) {
        const saved = await saveDesktopPrefsFn(dirs.desktopPrefsFile, sanitized);
        if (saved) {
          currentCapabilitiesPrefs = normalizeDesktopCapabilitiesPrefs({
            ...currentCapabilitiesPrefs,
            ...sanitized,
          });
        }
      }
      const snapshot = buildCapabilitiesSnapshot();
      screenInkOverlay.syncShortcut(snapshot.prefs.screenInkShortcut, {
        disabled: !snapshot.effective.experimentalDesktopCapabilitiesEnabled,
      });
      if (!snapshot.effective.experimentalDesktopCapabilitiesEnabled) {
        screenInkOverlay.clear({ reason: 'experimental-disabled' });
      }
      if (!snapshot.effective.voiceListeningEnabled) {
        liveVoiceListeningActive = false;
      }
      floatingSubtitle.syncCapabilities(snapshot);
      await Promise.all([
        syncTimelineMemoryHostConfig(snapshot),
        syncScreenInkHostConfig(snapshot),
      ]);
      syncMenuCapabilitiesWithLiveVoice(snapshot);
      broadcastCapabilitiesSnapshot(snapshot);
      return snapshot;
    });
    capabilitiesSaveChain = task.then(() => {}, () => {});
    return task;
  }

  function readMediaAccessStatus(mediaType) {
    if (typeof systemPreferences?.getMediaAccessStatus !== 'function') {
      return 'unsupported';
    }
    try {
      const status = systemPreferences.getMediaAccessStatus(mediaType);
      return typeof status === 'string' && status ? status : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  function readAccessibilityStatus() {
    if (platform !== 'darwin') {
      return 'unsupported';
    }
    if (typeof systemPreferences?.isTrustedAccessibilityClient !== 'function') {
      return 'unsupported';
    }
    try {
      return systemPreferences.isTrustedAccessibilityClient(false) ? 'granted' : 'denied';
    } catch {
      return 'unknown';
    }
  }

  async function loadMainWindowUrl(url) {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (classifyDesktopSurface(url) === 'shell') {
      menuShell.updateSurfaceFromUrl(url);
      floatingSubtitle.setSurface('shell');
    }
    await mainWindow.loadURL(url);
    const loadedUrl = mainWindow.webContents.mainFrame?.url || url;
    menuShell.updateSurfaceFromUrl(loadedUrl);
    floatingSubtitle.setSurface(classifyDesktopSurface(loadedUrl));
  }

  async function pauseAllPerceptionAndControl(reason = 'pause-all-perception') {
    liveVoiceListeningActive = false;
    screenInkOverlay.clear({ reason });
    const [, , , , snapshot] = await Promise.all([
      floatingSubtitle.emergencyHide(reason),
      engine.fetchHost('/thoughtdag/api/voice/stop-all', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reason }),
      }).catch(() => {}),
      engine.fetchHost('/thoughtdag/api/cua/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ all: true }),
      }).catch(() => {}),
      engine.fetchHost('/thoughtdag/api/screen-ink/clear', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reason }),
      }).catch(() => {}),
      applyCapabilitiesPatch({
        voiceListeningEnabled: false,
        timelineMemoryEnabled: false,
        cuaEnabled: false,
      }),
    ]);
    return snapshot;
  }

  const menuShell = createDesktopMenuShellController({
    app,
    BrowserWindow,
    clipboard,
    dialog,
    Menu,
    nativeImage,
    shell,
    Tray,
    platform,
    packaged,
    appVersion,
    resourcesPath,
    dirs,
    engine,
    getMainWindow: () => mainWindow,
    loadMainWindowUrl,
    resolveDesktopIconPath,
    getCapabilitiesSnapshot: () => buildCapabilitiesSnapshot(),
    onPauseAllPerception: () => pauseAllPerceptionAndControl('pause-all-perception'),
  });

  app.on('second-instance', () => {
    menuShell.showAndFocusMainWindow();
  });

  function registerIpcHandlers() {
    const assertTrustedSender = (event) => {
      if (!isAllowedOriginSender(event, mainWindow)) {
        throw new Error('Unauthorized IPC sender');
      }
    };
    const assertTrustedAppSender = (event) => {
      if (!isAllowedAppOriginSender(event, mainWindow)) {
        throw new Error('Unauthorized IPC sender');
      }
    };

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.MENU_SYNC_STATE, async (event, rawState) => {
      assertTrustedAppSender(event);
      if (rawState?.locale === 'zh' || rawState?.locale === 'en') {
        screenInkOverlay.syncPresentation({ locale: rawState.locale });
        floatingSubtitle.syncPresentation({ locale: rawState.locale });
        permissionGuide.syncPresentation({ locale: rawState.locale });
      }
      return menuShell.syncMenuState(rawState);
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.MENU_FALLBACK_EDIT_ACTION, (event, action) => {
      assertTrustedAppSender(event);
      return menuShell.runFallbackEditAction(action);
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_GET, async (event) => {
      assertTrustedAppSender(event);
      return refreshCapabilitiesPrefsFromDisk();
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_UPDATE, async (event, rawPatch) => {
      assertTrustedAppSender(event);
      return applyCapabilitiesPatch(rawPatch);
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.CAPABILITIES_PAUSE_ALL, async (event) => {
      assertTrustedAppSender(event);
      return pauseAllPerceptionAndControl('pause-all-perception');
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.PERMISSIONS_MEDIA_STATUS, (event) => {
      assertTrustedAppSender(event);
      return Object.freeze({
        microphone: readMediaAccessStatus('microphone'),
        screen: readMediaAccessStatus('screen'),
        accessibility: readAccessibilityStatus(),
      });
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.PERMISSIONS_OPEN_SYSTEM_SETTINGS, async (event, rawTarget, rawOptions) => {
      assertTrustedAppSender(event);
      const request = normalizePermissionSettingsOpenRequest(rawTarget, rawOptions);
      if (!request || !isValidDesktopPermissionSettingsTarget(request.target)) return false;
      const platformUrls = SYSTEM_PERMISSION_SETTINGS_URLS[platform];
      const settingsUrl = platformUrls?.[request.target];
      if (!settingsUrl) return false;
      await shell.openExternal(settingsUrl);
      if (
        platform === 'darwin'
        && request.showDragGuide
        && isPermissionGuideTarget(request.target)
      ) {
        void permissionGuide.showForTarget(request.target, {
          ...(request.locale ? { locale: request.locale } : {}),
          ...(request.theme ? { theme: request.theme } : {}),
        }).catch(() => {});
      }
      return true;
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.SUBTITLE_BAR_SYNC, async (event, payload) => {
      assertTrustedAppSender(event);
      const visible = await floatingSubtitle.syncState(payload);
      const nextLive = Boolean(floatingSubtitle.getState()?.listening);
      if (nextLive !== liveVoiceListeningActive) {
        liveVoiceListeningActive = nextLive;
        syncMenuCapabilitiesWithLiveVoice();
      }
      return visible;
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.SCREEN_INK_DISPATCH, async (event, payload) => {
      assertTrustedAppSender(event);
      const isAlwaysAllowedAction = payload?.action === 'clear' || payload?.action === 'sync-presentation';
      const effective = resolveEffectiveDesktopCapabilities(currentCapabilitiesPrefs);
      if (!effective.experimentalDesktopCapabilitiesEnabled && !isAlwaysAllowedAction) {
        return false;
      }
      if (payload?.action === 'sync-presentation') {
        floatingSubtitle.syncPresentation(payload);
        permissionGuide.syncPresentation(payload);
      }
      return screenInkOverlay.dispatch(payload);
    });

    screenInkOverlay.registerIpcHandlers();
    floatingSubtitle.registerIpcHandlers();
    permissionGuide.registerIpcHandlers();

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RELEASE_INFO, (event) => {
      assertTrustedSender(event);
      return Object.freeze({
        currentVersion: appVersion,
        releasesUrl: RELEASES_URL,
      });
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RELEASE_OPEN_PAGE, async (event, url) => {
      assertTrustedSender(event);
      // Exact allowlist: renderer input cannot expand the scheme, origin or path.
      if (url !== RELEASES_URL) return false;
      await shell.openExternal(RELEASES_URL);
      return true;
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.APP_INFO, (event) => {
      assertTrustedSender(event);
      return engine.getAppInfo();
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RUNTIME_PYTHON_INFO, (event) => {
      assertTrustedSender(event);
      return engine.getPythonRuntimeInfo();
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_DESCRIBE, async (event, ref) => {
      assertTrustedSender(event);
      return engine.describeCredential(ref);
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_SET, async (event, ref, value) => {
      assertTrustedSender(event);
      return engine.setCredential(ref, value);
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_UNSET, async (event, ref) => {
      assertTrustedSender(event);
      return engine.unsetCredential(ref);
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RECOVERY_STATUS, (event) => {
      assertTrustedSender(event);
      return engine.getRecoveryStatus();
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RECOVERY_RETRY_BOOT, async (event) => {
      assertTrustedSender(event);
      if (mainWindow && !mainWindow.isDestroyed()) {
        await loadMainWindowUrl(`${DESKTOP_SHELL_ORIGIN}/loading.html`);
      }
      try {
        await engine.restart();
        if (mainWindow && !mainWindow.isDestroyed()) {
          await loadMainWindowUrl(`${DESKTOP_APP_ORIGIN}/`);
        }
        return { ok: true };
      } catch (error) {
        if (mainWindow && !mainWindow.isDestroyed()) {
          await loadMainWindowUrl(`${DESKTOP_SHELL_ORIGIN}/recovery.html`);
        }
        return {
          ok: false,
          error: sanitizeRecoveryDetail(error instanceof Error ? error.message : String(error)),
          recovery: engine.getRecoveryStatus(),
        };
      }
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RECOVERY_SANITIZE_AND_RETRY, async (event) => {
      assertTrustedSender(event);
      if (mainWindow && !mainWindow.isDestroyed()) {
        await loadMainWindowUrl(`${DESKTOP_SHELL_ORIGIN}/loading.html`);
      }
      try {
        const result = await engine.sanitizeProfileAndRestart();
        if (mainWindow && !mainWindow.isDestroyed()) {
          await loadMainWindowUrl(`${DESKTOP_APP_ORIGIN}/`);
        }
        return { ok: true, backupPath: result?.backupPath ?? null };
      } catch (error) {
        if (mainWindow && !mainWindow.isDestroyed()) {
          await loadMainWindowUrl(`${DESKTOP_SHELL_ORIGIN}/recovery.html`);
        }
        return {
          ok: false,
          error: sanitizeRecoveryDetail(error instanceof Error ? error.message : String(error)),
          recovery: engine.getRecoveryStatus(),
        };
      }
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RECOVERY_OPEN_LOGS_DIR, async (event) => {
      assertTrustedSender(event);
      const logsDir = await engine.ensureLogsDir();
      await shell.openPath(logsDir);
      return true;
    });

    registerWorkspaceOpenIpcHandler({
      ipcMain,
      isAllowedSender: (event) => isAllowedOriginSender(event, mainWindow),
      openPath: (targetPath) => shell.openPath(targetPath),
      resolveWorkspaceRootById: engine.resolveWorkspaceRootById,
    });

    registerWizardSecretIpcHandlers({
      ipcMain,
      isAllowedSender: (event) => isAllowedOriginSender(event, mainWindow),
      getCredentialVault: engine.getCredentialVault,
      openExternalUrl: (url) => shell.openExternal(url),
    });
  }

  async function createMainWindow() {
    const primaryDisplay = screen.getPrimaryDisplay();
    const initialBounds = await loadWindowState(dirs.windowStateFile, primaryDisplay.workArea);
    const windowIconPath = resolveDesktopIconPath({ preferIco: platform === 'win32', resourcesPath });

    const win = new BrowserWindow({
      x: initialBounds.x,
      y: initialBounds.y,
      width: initialBounds.width,
      height: initialBounds.height,
      minWidth: MIN_WINDOW_BOUNDS.width,
      minHeight: MIN_WINDOW_BOUNDS.height,
      title: DESKTOP_APP_DISPLAY_NAME_ZH,
      ...(windowIconPath ? { icon: windowIconPath } : {}),
      show: true,
      webPreferences: {
        preload: join(__dirname, 'preload.cjs'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        webviewTag: false,
      },
    });
    if (initialBounds.isMaximized) win.maximize();

    win.webContents.setWindowOpenHandler(({ url }) => {
      try {
        const parsed = new URL(url);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          void shell.openExternal(url);
        }
      } catch { /* ignore invalid URLs */ }
      return { action: 'deny' };
    });

    const persistBounds = () => {
      if (win.isDestroyed()) return;
      const b = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
      void saveWindowState(dirs.windowStateFile, { ...b, isMaximized: win.isMaximized() }).catch(() => {});
    };
    win.on('resized', persistBounds);
    win.on('moved', persistBounds);

    win.on('close', (event) => {
      if (quitting) return;
      event.preventDefault();
      if (platform === 'darwin') {
        win.hide();
        return;
      }
      if (!menuShell.hasTray()) {
        app.quit();
        return;
      }
      if (hasEnabledDesktopPerception(resolveEffectiveDesktopCapabilities(currentCapabilitiesPrefs))) {
        win.hide();
        return;
      }
      if (closeDecisionInFlight) return;
      closeDecisionInFlight = true;
      void engine.inspectActiveTasks()
        .catch(() => ({ activeTasks: false }))
        .then((inspectRes) => {
          closeDecisionInFlight = false;
          if (quitting || win.isDestroyed()) return;
          if (
            inspectRes?.activeTasks
            || hasEnabledDesktopPerception(resolveEffectiveDesktopCapabilities(currentCapabilitiesPrefs))
          ) {
            win.hide();
          } else {
            app.quit();
          }
        });
    });

    menuShell.attachWebContentsListeners(win);
    floatingSubtitle.attachMainWindow(win);

    mainWindow = win;
    await loadMainWindowUrl(`${DESKTOP_SHELL_ORIGIN}/loading.html`);
    return win;
  }

  app.on('before-quit', async (event) => {
    if (skipQuitConfirmation) {
      quitting = true;
      return;
    }
    if (quitting) return;
    event.preventDefault();

    const inspectRes = await engine.inspectActiveTasks();
    if (inspectRes.activeTasks) {
      const isEn = menuShell.getLocale() === 'en';
      const { response } = await dialog.showMessageBox(mainWindow ?? undefined, {
        type: 'warning',
        title: isEn ? DESKTOP_APP_NAME : DESKTOP_APP_DISPLAY_NAME_ZH,
        message: isEn
          ? 'Research turns or statistical tasks are still running. Quit anyway?'
          : '当前仍有运行中的研究轮次或统计计算任务，确定退出吗？',
        buttons: isEn ? ['Cancel', 'Quit Anyway'] : ['取消退出', '仍要退出'],
        defaultId: 0,
        cancelId: 0,
      });
      if (response === 0) return;
    }

    quitting = true;
    menuShell.dispose?.();
    permissionGuide.dispose();
    floatingSubtitle.dispose();
    screenInkOverlay.dispose();
    await engine.stop();
    skipQuitConfirmation = true;
    app.quit();
  });

  app.on('activate', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  void app.whenReady().then(async () => {
    const initialPrefs = await loadDesktopPrefsFn(dirs.desktopPrefsFile);
    applyLoadedCapabilitiesPrefs(initialPrefs);

    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      const effective = resolveEffectiveDesktopCapabilities(currentCapabilitiesPrefs);
      const allowed = isAllowedDesktopMediaPermissionRequest({
        webContents,
        permission,
        details,
        mainWindow,
        voiceListeningEnabled: effective.voiceListeningEnabled,
      });
      callback(allowed);
    });
    if (typeof session.defaultSession.setPermissionCheckHandler === 'function') {
      session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
        const effective = resolveEffectiveDesktopCapabilities(currentCapabilitiesPrefs);
        return isAllowedDesktopMediaPermissionRequest({
          webContents,
          permission,
          details: {
            ...(details && typeof details === 'object' ? details : {}),
            ...(requestingOrigin ? { securityOrigin: requestingOrigin } : {}),
            ...(details?.mediaType ? { mediaTypes: [details.mediaType] } : {}),
          },
          mainWindow,
          voiceListeningEnabled: effective.voiceListeningEnabled,
        });
      });
    }

    // Inject main-owned host authentication cookie on loopback WebSocket connections
    session.defaultSession.webRequest.onBeforeSendHeaders(
      { urls: ['ws://127.0.0.1/*', 'wss://127.0.0.1/*'] },
      (details, callback) => {
        const hostSession = engine.getHostSession();
        if (!hostSession || details.webContentsId !== mainWindow?.webContents.id) {
          callback({});
          return;
        }
        try {
          const target = new URL(hostSession.baseUrl);
          const requested = new URL(details.url);
          if (
            requested.host !== target.host ||
            requested.protocol !== (target.protocol === 'https:' ? 'wss:' : 'ws:')
          ) {
            callback({});
            return;
          }
          const headers = Object.fromEntries(
            Object.entries(details.requestHeaders).map(([name, value]) => [name.toLowerCase(), value]),
          );
          if (headers.origin !== DESKTOP_APP_ORIGIN) {
            callback({ cancel: true });
            return;
          }
          callback({
            requestHeaders: {
              ...headers,
              origin: target.origin,
              cookie: hostSession.cookie,
              'sec-fetch-site': 'same-origin',
            },
          });
        } catch {
          callback({});
        }
      },
    );

    registerIpcHandlers();

    protocol.handle('phytory-app', engine.createProtocolHandler());

    await menuShell.initializeShellControls({ initialPrefs });
    menuShell.syncCapabilitiesState(buildCapabilitiesSnapshot());

    if (
      platform === 'darwin' &&
      typeof app.dock?.setIcon === 'function' &&
      typeof nativeImage?.createFromPath === 'function'
    ) {
      const dockIconPath = resolveDesktopIconPath({ preferIco: false, resourcesPath });
      if (dockIconPath) {
        const dockImg = nativeImage.createFromPath(dockIconPath);
        if (dockImg && typeof dockImg.isEmpty === 'function' ? !dockImg.isEmpty() : Boolean(dockImg)) {
          app.dock.setIcon(dockImg);
        }
      }
    }

    await createMainWindow();

    try {
      await engine.boot({ initialPrefs });
      if (mainWindow && !mainWindow.isDestroyed()) {
        await loadMainWindowUrl(`${DESKTOP_APP_ORIGIN}/`);
      }
    } catch {
      if (mainWindow && !mainWindow.isDestroyed()) {
        await loadMainWindowUrl(`${DESKTOP_SHELL_ORIGIN}/recovery.html`);
      }
    }
  });

  return engine;
}

export function shouldAutoStartDesktopApp({
  argv = process.argv,
  env = process.env,
  versions = process.versions,
  defaultApp = Boolean(process.defaultApp),
  cwd = process.cwd(),
  entryPath = fileURLToPath(import.meta.url),
  appRoot = APP_ROOT,
  repoRoot = REPO_ROOT,
} = {}) {
  if (env?.PHYTORY_DISABLE_AUTOSTART === '1') return false;
  if (!versions?.electron || env?.ELECTRON_RUN_AS_NODE === '1') return false;
  if (!defaultApp) return true;

  const targetArg = argv.slice(1).find((arg) => typeof arg === 'string' && arg.length > 0 && !arg.startsWith('-'));
  if (!targetArg) return true;

  const resolvedTarget = resolve(cwd, targetArg);
  return resolvedTarget === resolve(entryPath) || resolvedTarget === resolve(appRoot) || resolvedTarget === resolve(repoRoot);
}

if (shouldAutoStartDesktopApp()) {
  startDesktopApp();
}
