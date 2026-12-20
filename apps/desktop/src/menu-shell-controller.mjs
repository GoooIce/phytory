/**
 * Desktop shell UI orchestration for native menus, Windows tray, restricted text
 * context menus, native About dialog, navigation surface classification, and
 * unified backend/Safe-Mode restart confirmation gates (ADR-0031).
 */
import {
  DEFAULT_DESKTOP_MENU_STATE,
  DESKTOP_APP_DISPLAY_NAME_ZH,
  DESKTOP_APP_NAME,
  DESKTOP_APP_ORIGIN,
  DESKTOP_HOST_CONTRACT_VERSION,
  DESKTOP_PRELOAD_CHANNELS,
  DESKTOP_PYTHON_MINOR,
  DESKTOP_SHELL_ORIGIN,
  isValidDesktopMenuCommandId,
  isValidDesktopMenuFallbackEditAction,
  parseDesktopMenuState,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { ABOUT_DIALOG_BUTTONS, buildDesktopAboutDialogContent } from './about-dialog.mjs';
import { loadDesktopPrefs, resolveOsLocale, saveDesktopPrefs } from './desktop-prefs.mjs';
import {
  buildDesktopContextMenuTemplate,
  buildDesktopMenuTemplate,
  buildDesktopTrayMenuTemplate,
  DESKTOP_RELEASES_URL,
  formatDesktopTrayPresentation,
} from './menu.mjs';

function parseCanonicalUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  try {
    const url = new URL(rawUrl);
    if (url.username || url.password || !url.host) return null;
    return {
      origin: `${url.protocol}//${url.host}`.toLowerCase(),
      pathname: url.pathname,
    };
  } catch {
    return null;
  }
}

export function extractCanonicalOrigin(rawUrl) {
  return parseCanonicalUrl(rawUrl)?.origin ?? null;
}

export function classifyDesktopSurface(rawUrl) {
  return extractCanonicalOrigin(rawUrl) === DESKTOP_APP_ORIGIN ? 'app' : 'shell';
}

export function isRecoveryShellUrl(rawUrl) {
  const parsed = parseCanonicalUrl(rawUrl);
  return parsed !== null && parsed.origin === DESKTOP_SHELL_ORIGIN && parsed.pathname === '/recovery.html';
}

export function createDesktopMenuShellController({
  app,
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  nativeImage,
  shell,
  Tray,
  argv = process.argv,
  platform = process.platform,
  packaged = false,
  appVersion = '0.0.0',
  resourcesPath = process.resourcesPath,
  dirs,
  engine,
  getMainWindow,
  loadMainWindowUrl,
  resolveDesktopIconPath,
  onSkipQuitConfirmation,
  getCapabilitiesSnapshot,
  onPauseAllPerception,
}) {
  let tray = null;
  let currentSurface = 'shell';
  let currentLocale = resolveOsLocale(typeof app.getLocale === 'function' ? app.getLocale() : '');
  let persistedLocale = null;
  let currentMenuState = Object.freeze({ ...DEFAULT_DESKTOP_MENU_STATE, locale: currentLocale });
  let currentCapabilitiesState = Object.freeze({
    voiceListeningEnabled: false,
    timelineMemoryEnabled: false,
    cuaEnabled: false,
    safeMode: Boolean(engine?.safeMode),
  });
  let lastAppliedMenuSignature = null;
  let prefsSaveChain = Promise.resolve();

  const BACKGROUND_TRAY_COMMANDS = new Set([
    'pause-all-perception',
    'toggle-voice-listening',
    'start-screen-ink',
  ]);

  function normalizeCapabilitiesSnapshot(snapshot) {
    const src = snapshot?.effective && typeof snapshot.effective === 'object' ? snapshot.effective : (snapshot ?? {});
    const safeMode = Boolean(snapshot?.safeMode ?? engine?.safeMode);
    const voiceCapabilityEnabled = !safeMode && src.voiceListeningEnabled === true;
    const hasExplicitVoiceActive = typeof snapshot?.voiceListeningActive === 'boolean'
      || typeof src.voiceListeningActive === 'boolean';
    const explicitVoiceActive = typeof snapshot?.voiceListeningActive === 'boolean'
      ? snapshot.voiceListeningActive
      : src.voiceListeningActive;
    return Object.freeze({
      voiceListeningEnabled: hasExplicitVoiceActive
        ? (voiceCapabilityEnabled && explicitVoiceActive === true)
        : voiceCapabilityEnabled,
      ...(hasExplicitVoiceActive ? { voiceListeningActive: explicitVoiceActive === true } : {}),
      timelineMemoryEnabled: !safeMode && src.timelineMemoryEnabled === true,
      cuaEnabled: !safeMode && src.cuaEnabled === true,
      safeMode,
    });
  }

  function getActiveMainWindow() {
    const win = getMainWindow();
    return win && !win.isDestroyed() ? win : null;
  }

  function dispatchMenuCommand(commandId) {
    if (!isValidDesktopMenuCommandId(commandId)) return false;
    if (currentSurface !== 'app') return false;
    const mainWindow = getActiveMainWindow();
    if (!mainWindow) return false;
    if (classifyDesktopSurface(mainWindow.webContents.mainFrame?.url) !== 'app') return false;
    try {
      mainWindow.webContents.send(DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND, commandId);
      return true;
    } catch {
      return false;
    }
  }

  function showAndFocusMainWindow() {
    const mainWindow = getActiveMainWindow();
    if (!mainWindow) return false;
    if (typeof mainWindow.isMinimized === 'function' && mainWindow.isMinimized()) {
      mainWindow.restore?.();
    }
    mainWindow.show?.();
    mainWindow.focus?.();
    return true;
  }

  function closeActiveOrMainWindow() {
    const focused = typeof BrowserWindow?.getFocusedWindow === 'function'
      ? BrowserWindow.getFocusedWindow()
      : null;
    const target = focused && !focused.isDestroyed() ? focused : getActiveMainWindow();
    if (target && !target.isDestroyed()) {
      target.close?.();
    }
  }

  async function showAboutDialog() {
    const mainWindow = getActiveMainWindow();
    const appInfo = engine.getAppInfo();
    const about = buildDesktopAboutDialogContent({
      locale: currentLocale,
      appVersion: appInfo?.version ?? appVersion,
      hostContractVersion: appInfo?.hostContractVersion ?? DESKTOP_HOST_CONTRACT_VERSION,
      pythonMinor: appInfo?.pythonMinor ?? DESKTOP_PYTHON_MINOR,
      pythonRuntime: engine.getPythonRuntimeInfo(),
      formaRuntime: engine.getFormaRuntimeInfo(),
      safeMode: Boolean(appInfo?.safeMode ?? engine.safeMode),
      platform,
      arch: process.arch,
      electronVersion: process.versions?.electron ?? null,
    });
    const res = await dialog.showMessageBox(mainWindow ?? undefined, about.messageBoxOptions);
    if (res?.response === ABOUT_DIALOG_BUTTONS.COPY_DIAGNOSTICS) {
      clipboard?.writeText?.(about.diagnosticText);
    } else if (res?.response === ABOUT_DIALOG_BUTTONS.OPEN_RELEASES) {
      void shell.openExternal(about.releasesUrl);
    }
  }

  function rebuildTrayMenu() {
    if (!tray) return;
    const presentation = formatDesktopTrayPresentation({
      platform,
      locale: currentLocale,
      capabilitiesState: currentCapabilitiesState,
    });
    tray.setToolTip(presentation.tooltip);
    if (platform === 'darwin' && typeof tray.setTitle === 'function') {
      tray.setTitle(presentation.title);
    }
    const trayTemplate = buildDesktopTrayMenuTemplate({
      platform,
      locale: currentLocale,
      surface: currentSurface,
      menuState: currentMenuState,
      capabilitiesState: currentCapabilitiesState,
      onShowWindow: () => {
        showAndFocusMainWindow();
      },
      onCommand: (commandId) => {
        if (currentSurface !== 'app') return;
        if (!BACKGROUND_TRAY_COMMANDS.has(commandId)) {
          showAndFocusMainWindow();
        }
        if (commandId === 'pause-all-perception' && typeof onPauseAllPerception === 'function') {
          void Promise.resolve(onPauseAllPerception())
            .catch(() => {})
            .finally(() => {
              dispatchMenuCommand(commandId);
            });
          return;
        }
        dispatchMenuCommand(commandId);
      },
      onRestartEngine: () => {
        triggerRestartBackendEngine();
      },
      onOpenLogsDir: () => {
        void shell.openPath(dirs.logsDir);
      },
      onQuit: () => {
        app.quit();
      },
    });
    tray.setContextMenu(Menu.buildFromTemplate(trayTemplate));
  }

  function rebuildApplicationMenu({ force = false } = {}) {
    const signature = JSON.stringify({
      platform,
      locale: currentLocale,
      isPackaged: packaged,
      surface: currentSurface,
      menuState: currentMenuState,
      capabilitiesState: currentCapabilitiesState,
    });
    if (!force && signature === lastAppliedMenuSignature) return false;
    lastAppliedMenuSignature = signature;

    const menuTemplate = buildDesktopMenuTemplate({
      platform,
      locale: currentLocale,
      isPackaged: packaged,
      surface: currentSurface,
      menuState: currentMenuState,
      capabilitiesState: currentCapabilitiesState,
      onCommand: (commandId) => {
        if (commandId === 'pause-all-perception' && typeof onPauseAllPerception === 'function') {
          void Promise.resolve(onPauseAllPerception())
            .catch(() => {})
            .finally(() => {
              dispatchMenuCommand(commandId);
            });
          return;
        }
        dispatchMenuCommand(commandId);
      },
      onAbout: () => {
        void showAboutDialog().catch(() => {});
      },
      onOpenReleases: () => {
        void shell.openExternal(DESKTOP_RELEASES_URL);
      },
      onOpenDataDir: () => {
        void shell.openPath(dirs.dataDir);
      },
      onOpenLogsDir: () => {
        void shell.openPath(dirs.logsDir);
      },
      onOpenBackupsDir: () => {
        void engine.ensureBackupsDir().then((backupsDir) => shell.openPath(backupsDir)).catch(() => {});
      },
      onReload: () => {
        const mainWindow = getActiveMainWindow();
        if (mainWindow) {
          mainWindow.webContents.reload?.();
        }
      },
      onRestartEngine: () => {
        triggerRestartBackendEngine();
      },
      onRestartSafeMode: () => {
        void restartInSafeMode().catch(() => {});
      },
      onCloseWindow: () => {
        closeActiveOrMainWindow();
      },
      onQuit: () => {
        app.quit();
      },
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate));
    rebuildTrayMenu();
    return true;
  }

  function updateSurfaceFromUrl(url) {
    const nextSurface = classifyDesktopSurface(url);
    if (nextSurface === currentSurface) return;
    currentSurface = nextSurface;
    rebuildApplicationMenu();
  }

  async function persistSyncedLocale(nextLocale) {
    if (nextLocale === persistedLocale || !dirs.desktopPrefsFile) return;
    persistedLocale = nextLocale;
    const writeTask = prefsSaveChain.then(() =>
      saveDesktopPrefs(dirs.desktopPrefsFile, { locale: nextLocale }).catch(() => false),
    );
    prefsSaveChain = writeTask.then(() => {}, () => {});
    await writeTask;
  }

  function syncCapabilitiesState(snapshot) {
    currentCapabilitiesState = normalizeCapabilitiesSnapshot(snapshot);
    return rebuildApplicationMenu();
  }

  async function syncMenuState(rawState) {
    const parsed = parseDesktopMenuState(rawState);
    if (!parsed) return false;
    currentMenuState = parsed;
    currentLocale = parsed.locale;
    rebuildApplicationMenu();
    await persistSyncedLocale(parsed.locale);
    return true;
  }

  function runFallbackEditAction(action) {
    if (!isValidDesktopMenuFallbackEditAction(action)) return false;
    const mainWindow = getActiveMainWindow();
    if (!mainWindow) return false;
    if (action === 'undo') {
      mainWindow.webContents.undo?.();
    } else {
      mainWindow.webContents.redo?.();
    }
    return true;
  }

  async function restartBackendEngine() {
    const inspectRes = await engine.inspectActiveTasks();
    if (inspectRes.activeTasks) {
      const isEn = currentLocale === 'en';
      const { response } = await dialog.showMessageBox(getActiveMainWindow() ?? undefined, {
        type: 'warning',
        title: isEn ? DESKTOP_APP_NAME : DESKTOP_APP_DISPLAY_NAME_ZH,
        message: isEn
          ? 'Research turns or statistical tasks are still running. Restart the backend engine anyway?'
          : '当前仍有运行中的研究轮次或统计计算任务，确定重启后台引擎吗？',
        detail: isEn
          ? 'Restarting the backend engine will interrupt active tasks and reconnect the workbench.'
          : '重启后台引擎将中断正在执行的任务并重新加载工作台连接。',
        buttons: isEn ? ['Cancel', 'Restart Anyway'] : ['取消', '仍要重启'],
        defaultId: 0,
        cancelId: 0,
      });
      if (response !== 1) return { ok: false, canceled: true };
    }
    if (getActiveMainWindow()) {
      await loadMainWindowUrl(`${DESKTOP_SHELL_ORIGIN}/loading.html`);
    }
    await engine.restart();
    if (getActiveMainWindow()) {
      await loadMainWindowUrl(`${DESKTOP_APP_ORIGIN}/`);
    }
    return { ok: true };
  }

  function triggerRestartBackendEngine() {
    void restartBackendEngine().catch(() => {
      if (getActiveMainWindow()) {
        void loadMainWindowUrl(`${DESKTOP_SHELL_ORIGIN}/recovery.html`).catch(() => {});
      }
    });
  }

  async function restartInSafeMode() {
    const mainWindow = getActiveMainWindow();
    const currentUrl = mainWindow ? mainWindow.webContents.mainFrame?.url : null;
    const onRecoveryShell = isRecoveryShellUrl(currentUrl);
    if (!onRecoveryShell) {
      const inspectRes = await engine.inspectActiveTasks();
      const isEn = currentLocale === 'en';
      const baseDetail = isEn
        ? 'Safe Mode temporarily suspends custom extensions and patches, starting only the MIT base workbench for troubleshooting.'
        : '安全模式将临时停用自定义扩展与补丁，仅以 MIT 基础工作台启动以便排查故障。';
      const activeTaskDetail = isEn
        ? '\n\nWarning: Research turns or statistical tasks are still running and will be interrupted by restarting.'
        : '\n\n警告：当前仍有运行中的研究轮次或统计计算任务，立即重启将中断这些任务。';
      const { response } = await dialog.showMessageBox(mainWindow ?? undefined, {
        type: 'warning',
        title: isEn ? DESKTOP_APP_NAME : DESKTOP_APP_DISPLAY_NAME_ZH,
        message: isEn
          ? 'Restart Phytory in Safe Mode?'
          : '确定以安全模式重启禾络（Phytory）吗？',
        detail: inspectRes.activeTasks ? `${baseDetail}${activeTaskDetail}` : baseDetail,
        buttons: isEn ? ['Cancel', 'Restart in Safe Mode'] : ['取消', '以安全模式重启'],
        defaultId: 0,
        cancelId: 0,
      });
      if (response !== 1) return { ok: false, canceled: true };
    }

    await engine.stop();
    app.relaunch({ args: [...argv.slice(1).filter((a) => a !== '--safe-mode'), '--safe-mode'] });
    onSkipQuitConfirmation?.();
    app.quit();
    return { ok: true };
  }

  function attachWebContentsListeners(win) {
    if (typeof win.webContents?.on !== 'function') return;
    // Electron 44 `did-start-navigation` passes `details: Event<WebContentsDidStartNavigationEventParams>`
    // (with deprecated positional args `(details, url, isInPlace, isMainFrame, ...)`).
    win.webContents.on('did-start-navigation', (details, legacyUrl, _legacyIsInPlace, legacyIsMainFrame) => {
      const isMainFrame = typeof details?.isMainFrame === 'boolean'
        ? details.isMainFrame
        : legacyIsMainFrame;
      if (isMainFrame !== true) return;
      const url = typeof details?.url === 'string' ? details.url : legacyUrl;
      updateSurfaceFromUrl(url);
    });
    win.webContents.on('did-navigate', (_event, url) => {
      updateSurfaceFromUrl(url);
    });
    // Electron 44 `did-navigate-in-page` passes `(event, url, isMainFrame, frameProcessId, frameRoutingId)`.
    win.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame !== true) return;
      updateSurfaceFromUrl(url);
    });
    win.webContents.on('context-menu', (_event, params = {}) => {
      const template = buildDesktopContextMenuTemplate({
        isEditable: Boolean(params.isEditable),
        selectionText: typeof params.selectionText === 'string' ? params.selectionText : '',
        isPackaged: packaged,
        locale: currentLocale,
        onInspectElement: () => {
          if (!win.isDestroyed()) {
            const x = typeof params.x === 'number' ? params.x : 0;
            const y = typeof params.y === 'number' ? params.y : 0;
            win.webContents.inspectElement?.(x, y);
          }
        },
      });
      if (template.length === 0) return;
      const contextMenu = Menu.buildFromTemplate(template);
      contextMenu?.popup?.({ window: win });
    });
  }

  async function initializeShellControls() {
    const loadedPrefs = await loadDesktopPrefs(dirs.desktopPrefsFile);
    persistedLocale = loadedPrefs.locale;
    currentLocale = persistedLocale
      ?? resolveOsLocale(typeof app.getLocale === 'function' ? app.getLocale() : '');
    currentMenuState = Object.freeze({ ...DEFAULT_DESKTOP_MENU_STATE, locale: currentLocale });
    currentCapabilitiesState = normalizeCapabilitiesSnapshot(
      typeof getCapabilitiesSnapshot === 'function' ? getCapabilitiesSnapshot() : loadedPrefs,
    );
    currentSurface = 'shell';

    if ((platform === 'win32' || platform === 'darwin') && typeof Tray === 'function') {
      const iconPath = resolveDesktopIconPath({ preferIco: platform === 'win32', resourcesPath });
      let trayIcon = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
      if (platform === 'darwin' && trayIcon) {
        if (typeof trayIcon.resize === 'function' && (typeof trayIcon.isEmpty !== 'function' || !trayIcon.isEmpty())) {
          trayIcon = trayIcon.resize({ width: 16, height: 16 });
        }
        if (typeof trayIcon.setTemplateImage === 'function') {
          trayIcon.setTemplateImage(true);
        }
      }
      tray = new Tray(trayIcon);
      if (platform === 'win32') {
        tray.on('double-click', () => {
          showAndFocusMainWindow();
        });
      }
    }

    rebuildApplicationMenu({ force: true });
  }

  return {
    getLocale: () => currentLocale,
    initializeShellControls,
    attachWebContentsListeners,
    updateSurfaceFromUrl,
    syncMenuState,
    syncCapabilitiesState,
    runFallbackEditAction,
    restartBackendEngine,
    restartInSafeMode,
    showAndFocusMainWindow,
  };
}
