/**
 * First-party Phytory Electron 44 desktop shell (ADR 0039 / ADR 0040).
 * Thin GUI & security boundary adapter: single-instance lock, BrowserWindow/Tray/Menu/dialogs,
 * IPC sender origin checks, and loopback WebSocket cookie injection — delegating headless
 * engine lifecycle, vault, recovery, protocol proxy, and domain packs to DesktopEngineSession.
 */
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_DESKTOP_MENU_STATE,
  DESKTOP_APP_DISPLAY_NAME_ZH,
  DESKTOP_APP_NAME,
  DESKTOP_APP_ORIGIN,
  DESKTOP_BUNDLE_ID,
  DESKTOP_HOST_CONTRACT_VERSION,
  DESKTOP_PRELOAD_CHANNELS,
  DESKTOP_PYTHON_MINOR,
  DESKTOP_SHELL_ORIGIN,
  isValidDesktopMenuCommandId,
  isValidDesktopMenuFallbackEditAction,
  parseDesktopMenuState,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  createDesktopEngineSession,
  resolveDesktopBootstrapOptions,
} from './desktop-engine-session.mjs';
import { loadDesktopPrefs, resolveOsLocale, saveDesktopPrefs } from './desktop-prefs.mjs';
import { buildDesktopMenuTemplate, DESKTOP_RELEASES_URL } from './menu.mjs';
import { privilegedSchemeSpec } from './protocol-proxy.mjs';
import { loadWindowState, MIN_WINDOW_BOUNDS, saveWindowState } from './window-state.mjs';
import { registerWizardSecretIpcHandlers } from './wizard-secret-ipc.mjs';
import { registerWorkspaceOpenIpcHandler } from './workspace-open-ipc.mjs';

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(__dirname, '..');
const REPO_ROOT = resolve(APP_ROOT, '..', '..');
const RELEASES_URL = DESKTOP_RELEASES_URL;

export { resolveDesktopBootstrapOptions };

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

function extractCanonicalOrigin(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    if (u.username || u.password || !u.host) return null;
    return `${u.protocol}//${u.host}`.toLowerCase();
  } catch {
    return null;
  }
}

export function classifyDesktopSurface(rawUrl) {
  return extractCanonicalOrigin(rawUrl) === DESKTOP_APP_ORIGIN ? 'app' : 'shell';
}

export function isAllowedOriginSender(event, mainWindow) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (event?.sender !== mainWindow.webContents || event?.senderFrame !== mainWindow.webContents.mainFrame) {
    return false;
  }
  const origin = extractCanonicalOrigin(event?.senderFrame?.url);
  return origin === DESKTOP_APP_ORIGIN || origin === DESKTOP_SHELL_ORIGIN;
}

export function isAllowedAppOriginSender(event, mainWindow) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (event?.sender !== mainWindow.webContents || event?.senderFrame !== mainWindow.webContents.mainFrame) {
    return false;
  }
  return extractCanonicalOrigin(event?.senderFrame?.url) === DESKTOP_APP_ORIGIN;
}

export function startDesktopApp({
  domainPackController = null,
  electron = require('electron'),
  argv = process.argv,
  env = process.env,
  platform = process.platform,
  resourcesPath = process.resourcesPath,
  isPackaged,
  repoRoot = REPO_ROOT,
  dirs: providedDirs = null,
  createHostSupervisor,
  hostSupervisorFactory,
  createCredentialVault,
  fetchFn = globalThis.fetch,
} = {}) {
  const {
    app,
    BrowserWindow,
    dialog,
    ipcMain,
    Menu,
    protocol,
    safeStorage,
    screen,
    session,
    shell,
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
  let tray = null;
  let trayNoticeShown = false;
  let quitting = false;
  let skipQuitConfirmation = false;
  let currentSurface = 'shell';
  let currentLocale = resolveOsLocale(typeof app.getLocale === 'function' ? app.getLocale() : '');
  let persistedLocale = null;
  let currentMenuState = Object.freeze({ ...DEFAULT_DESKTOP_MENU_STATE, locale: currentLocale });
  let lastAppliedMenuSignature = null;
  let prefsSaveChain = Promise.resolve();

  function pushDomainPacksStatusChanged(payload = {}) {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      mainWindow.webContents.send(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_STATUS_CHANGED, payload);
    } catch {
      /* ignore destroyed webContents */
    }
  }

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
    domainPackController,
    ...(hostSupervisorFactory ? { hostSupervisorFactory } : {}),
    ...(createHostSupervisor ? { createHostSupervisor } : {}),
    ...(createCredentialVault ? { createCredentialVault } : {}),
    fetchFn,
    onDomainPacksStatusChanged: pushDomainPacksStatusChanged,
  });

  const { dirs } = engine;

  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!mainWindow.isVisible()) mainWindow.show();
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  function dispatchMenuCommand(commandId) {
    if (!isValidDesktopMenuCommandId(commandId)) return false;
    if (currentSurface !== 'app') return false;
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    if (classifyDesktopSurface(mainWindow.webContents.mainFrame?.url) !== 'app') return false;
    try {
      mainWindow.webContents.send(DESKTOP_PRELOAD_CHANNELS.MENU_COMMAND, commandId);
      return true;
    } catch {
      return false;
    }
  }

  function showAboutDialog() {
    void dialog.showMessageBox(mainWindow ?? undefined, {
      type: 'info',
      title: `关于 ${DESKTOP_APP_DISPLAY_NAME_ZH}`,
      message: `${DESKTOP_APP_DISPLAY_NAME_ZH} v${appVersion}`,
      detail: `契约版本：hostContractVersion ${DESKTOP_HOST_CONTRACT_VERSION} / Python ${DESKTOP_PYTHON_MINOR}`,
    });
  }

  function closeActiveOrMainWindow() {
    const focused = typeof BrowserWindow?.getFocusedWindow === 'function'
      ? BrowserWindow.getFocusedWindow()
      : null;
    const target = focused && !focused.isDestroyed() ? focused : mainWindow;
    if (target && !target.isDestroyed()) {
      target.close?.();
    }
  }

  function rebuildApplicationMenu({ force = false } = {}) {
    const signature = JSON.stringify({
      platform,
      locale: currentLocale,
      isPackaged: packaged,
      surface: currentSurface,
      menuState: currentMenuState,
    });
    if (!force && signature === lastAppliedMenuSignature) return false;
    lastAppliedMenuSignature = signature;

    const menuTemplate = buildDesktopMenuTemplate({
      platform,
      locale: currentLocale,
      isPackaged: packaged,
      surface: currentSurface,
      menuState: currentMenuState,
      onCommand: (commandId) => {
        dispatchMenuCommand(commandId);
      },
      onAbout: () => {
        showAboutDialog();
      },
      onOpenReleases: () => {
        void shell.openExternal(RELEASES_URL);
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
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.reload?.();
        }
      },
      onRestartEngine: () => {
        void restartBackendEngine().catch(() => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            void loadMainWindowUrl(`${DESKTOP_SHELL_ORIGIN}/recovery.html`).catch(() => {});
          }
        });
      },
      onCloseWindow: () => {
        closeActiveOrMainWindow();
      },
      onQuit: () => {
        app.quit();
      },
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate));
    return true;
  }

  function updateDesktopSurfaceFromUrl(url) {
    const nextSurface = classifyDesktopSurface(url);
    if (nextSurface === currentSurface) return;
    currentSurface = nextSurface;
    rebuildApplicationMenu();
  }

  async function loadMainWindowUrl(url) {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (classifyDesktopSurface(url) === 'shell') {
      updateDesktopSurfaceFromUrl(url);
    }
    await mainWindow.loadURL(url);
    updateDesktopSurfaceFromUrl(mainWindow.webContents.mainFrame?.url || url);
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

  async function restartBackendEngine() {
    if (mainWindow && !mainWindow.isDestroyed()) {
      await loadMainWindowUrl(`${DESKTOP_SHELL_ORIGIN}/loading.html`);
    }
    await engine.restart();
    if (mainWindow && !mainWindow.isDestroyed()) {
      await loadMainWindowUrl(`${DESKTOP_APP_ORIGIN}/`);
    }
  }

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
      const parsed = parseDesktopMenuState(rawState);
      if (!parsed) return false;
      currentMenuState = parsed;
      currentLocale = parsed.locale;
      rebuildApplicationMenu();
      await persistSyncedLocale(parsed.locale);
      return true;
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.MENU_FALLBACK_EDIT_ACTION, (event, action) => {
      assertTrustedAppSender(event);
      if (!isValidDesktopMenuFallbackEditAction(action)) return false;
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      if (action === 'undo') {
        mainWindow.webContents.undo?.();
      } else {
        mainWindow.webContents.redo?.();
      }
      return true;
    });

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

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RECOVERY_QUARANTINE_AND_RESTORE, async (event, snapshotId) => {
      assertTrustedSender(event);
      const result = await engine.quarantineAndRestore({ snapshotId });
      app.relaunch();
      skipQuitConfirmation = true;
      app.quit();
      return { ok: true, ...result };
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RECOVERY_OPEN_BACKUP_DIR, async (event) => {
      assertTrustedSender(event);
      const backupsDir = await engine.ensureBackupsDir();
      await shell.openPath(backupsDir);
      return true;
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RECOVERY_RESTART_SAFE_MODE, (event) => {
      assertTrustedSender(event);
      app.relaunch({ args: [...argv.slice(1).filter((a) => a !== '--safe-mode'), '--safe-mode'] });
      skipQuitConfirmation = true;
      app.quit();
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

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_RESTART_ENGINE, async (event) => {
      assertTrustedSender(event);
      await restartBackendEngine();
      return { ok: true };
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_LIST, async (event, arg) => {
      assertTrustedSender(event);
      return engine.listDomainPacks(arg);
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_SET_ENABLED, async (event, arg) => {
      assertTrustedSender(event);
      return engine.setDomainPackEnabled(arg);
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_SET_MCP_SERVER_STATE, async (event, arg) => {
      assertTrustedSender(event);
      return engine.setDomainPackMcpServerState(arg);
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_IMPORT, async (event, arg) => {
      assertTrustedSender(event);
      let archivePath = arg?.archivePath;
      if (!archivePath) {
        const picked = await dialog.showOpenDialog(mainWindow ?? undefined, {
          title: '选择领域包归档 (.phytorypack)',
          properties: ['openFile'],
          filters: [{ name: 'Phytory Domain Pack', extensions: ['phytorypack', 'zip'] }],
        });
        if (picked.canceled || !picked.filePaths[0]) return { ok: false, canceled: true };
        archivePath = picked.filePaths[0];
      }
      return engine.importDomainPack({ ...arg, archivePath });
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_BIND_DATASET, async (event, arg) => {
      assertTrustedSender(event);
      let directoryPath = arg?.directoryPath;
      // Explicit `null` unbinds without opening a directory picker (ADR-0017)
      if (directoryPath === null) {
        return engine.bindDomainPackDataset({ ...arg, directoryPath: null });
      }
      if (directoryPath === undefined || directoryPath === '') {
        const picked = await dialog.showOpenDialog(mainWindow ?? undefined, {
          title: '选择只读科研数据集目录',
          properties: ['openDirectory'],
        });
        if (picked.canceled || !picked.filePaths[0]) return { ok: false, canceled: true };
        directoryPath = picked.filePaths[0];
      }
      return engine.bindDomainPackDataset({ ...arg, directoryPath });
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
      win.hide();
      if (platform === 'win32' && !trayNoticeShown) {
        trayNoticeShown = true;
        void dialog.showMessageBox(win, {
          type: 'info',
          title: DESKTOP_APP_DISPLAY_NAME_ZH,
          message: '禾络（Phytory）已最小化到系统托盘',
          detail: '关闭主窗口不会中断后台研究任务；右键托盘图标可重新打开或退出。',
        });
      }
    });

    if (typeof win.webContents?.on === 'function') {
      const handleMainFrameNavigation = (_event, url, _isInPlace, isMainFrame) => {
        if (isMainFrame === false) return;
        updateDesktopSurfaceFromUrl(url);
      };
      win.webContents.on('did-start-navigation', handleMainFrameNavigation);
      win.webContents.on('did-navigate', (_event, url) => updateDesktopSurfaceFromUrl(url));
      win.webContents.on('did-navigate-in-page', handleMainFrameNavigation);
    }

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
      const { response } = await dialog.showMessageBox(mainWindow ?? undefined, {
        type: 'warning',
        title: DESKTOP_APP_DISPLAY_NAME_ZH,
        message: '当前仍有运行中的研究轮次或统计计算任务，确定退出吗？',
        buttons: ['取消退出', '仍要退出'],
        defaultId: 0,
        cancelId: 0,
      });
      if (response === 0) return;
    }

    quitting = true;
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
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, callback) => {
      // Deny microphone, camera, notifications, etc. inside desktop shell
      callback(false);
    });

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

    const loadedPrefs = await loadDesktopPrefs(dirs.desktopPrefsFile);
    persistedLocale = loadedPrefs.locale;
    currentLocale = persistedLocale
      ?? resolveOsLocale(typeof app.getLocale === 'function' ? app.getLocale() : '');
    currentMenuState = Object.freeze({ ...DEFAULT_DESKTOP_MENU_STATE, locale: currentLocale });
    currentSurface = 'shell';
    rebuildApplicationMenu({ force: true });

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

    if (platform === 'win32' && typeof Tray === 'function') {
      const iconPath = resolveDesktopIconPath({ preferIco: true, resourcesPath });
      tray = new Tray(iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty());
      tray.setToolTip(DESKTOP_APP_DISPLAY_NAME_ZH);
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: `打开 ${DESKTOP_APP_DISPLAY_NAME_ZH}`, click: () => { mainWindow?.show(); mainWindow?.focus(); } },
          { label: '退出', click: () => app.quit() },
        ]),
      );
      tray.on('double-click', () => { mainWindow?.show(); mainWindow?.focus(); });
    }

    await createMainWindow();

    try {
      await engine.boot();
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
