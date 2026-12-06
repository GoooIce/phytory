/**
 * First-party Phytory Electron 44 desktop shell (ADR 0039 / ADR 0040).
 * Single main window with native OS titlebar, isolated data dirs, OS credential vault,
 * privileged phytory-app:// protocol proxy, domain packs, and manual release information (ADR-0007).
 */
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { lstat, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DESKTOP_APP_DISPLAY_NAME_ZH,
  DESKTOP_APP_NAME,
  DESKTOP_APP_ORIGIN,
  DESKTOP_BUNDLE_ID,
  DESKTOP_HOST_CONTRACT_VERSION,
  DESKTOP_PRELOAD_CHANNELS,
  DESKTOP_PYTHON_MINOR,
  DESKTOP_SHELL_ORIGIN,
  toSafeCredentialInfo,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { CredentialVault, CredentialVaultUnavailableError } from './credential-vault.mjs';
import { createDomainPackController } from './domain-packs/controller.mjs';
import { resolveManagedFormaRuntime } from './forma-runtime.mjs';
import { DesktopHostSupervisor, locateDshNodeModules } from './host-supervisor.mjs';
import { buildDesktopMenuTemplate } from './menu.mjs';
import { resolveDesktopPaths } from './paths.mjs';
import {
  authenticateHostSession,
  createDesktopProtocolHandler,
  normalizeLoopbackDevOrigin,
  privilegedSchemeSpec,
} from './protocol-proxy.mjs';
import { resolveManagedPythonRuntime } from './python-runtime.mjs';
import { generateDesktopRuntimeConfig } from './runtime-overlay.mjs';
import {
  inspectDataCompatibility,
  maybeCreatePreMigrationSnapshot,
  quarantineAndRestore,
  SchemaDowngradeBlockedError,
} from './snapshots.mjs';
import { loadWindowState, MIN_WINDOW_BOUNDS, saveWindowState } from './window-state.mjs';
import { registerWizardSecretIpcHandlers } from './wizard-secret-ipc.mjs';
import { registerWorkspaceOpenIpcHandler } from './workspace-open-ipc.mjs';

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(__dirname, '..');
const REPO_ROOT = resolve(APP_ROOT, '..', '..');
const RELEASES_URL = 'https://github.com/GoooIce/phytory/releases';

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

export function isAllowedOriginSender(event, mainWindow) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (event?.sender !== mainWindow.webContents || event?.senderFrame !== mainWindow.webContents.mainFrame) {
    return false;
  }
  const frameUrl = event?.senderFrame?.url;
  if (!frameUrl) return false;
  try {
    const u = new URL(frameUrl);
    if (u.username || u.password || !u.host) return false;
    const origin = `${u.protocol}//${u.host}`.toLowerCase();
    return origin === DESKTOP_APP_ORIGIN || origin === DESKTOP_SHELL_ORIGIN;
  } catch {
    return false;
  }
}

export function resolveDesktopBootstrapOptions({
  argv = process.argv,
  env = process.env,
  resourcesPath = process.resourcesPath,
  isPackaged = false,
  appPath,
  dirs = null,
} = {}) {
  const safeModeFlag = argv.includes('--safe-mode') || env?.PHYTORY_SAFE_MODE === '1';
  const startupEnvSnapshot = { ...env };
  const workbenchDevOrigin = !isPackaged
    ? normalizeLoopbackDevOrigin(
      env?.PHYTORY_WORKBENCH_DEV_ORIGIN
      || (env?.PHYTORY_DEV_HMR === '1' ? 'http://127.0.0.1:5173' : null),
    )
    : null;
  const devHmrEnabled = !isPackaged && (env?.PHYTORY_DEV_HMR === '1' || Boolean(workbenchDevOrigin));
  const resolvedDirs = dirs ?? resolveDesktopPaths({
    env,
    resourcesPath: isPackaged ? resourcesPath : undefined,
    appPath,
  });
  return {
    safeModeFlag,
    startupEnvSnapshot,
    workbenchDevOrigin,
    devHmrEnabled,
    dirs: resolvedDirs,
  };
}

export function startDesktopApp({
  domainPackController = null,
  electron = require('electron'),
  argv = process.argv,
  env = process.env,
  resourcesPath = process.resourcesPath,
  isPackaged,
  repoRoot = REPO_ROOT,
  dirs: providedDirs = null,
  createHostSupervisor = (opts) => new DesktopHostSupervisor(opts),
  createCredentialVault = (opts) => new CredentialVault(opts),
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
  if (process.platform === 'win32') {
    app.setAppUserModelId(DESKTOP_BUNDLE_ID);
  }
  protocol.registerSchemesAsPrivileged(privilegedSchemeSpec());

  const packaged = typeof isPackaged === 'boolean' ? isPackaged : Boolean(app.isPackaged);
  const {
    safeModeFlag,
    startupEnvSnapshot,
    workbenchDevOrigin,
    devHmrEnabled,
    dirs,
  } = resolveDesktopBootstrapOptions({
    argv,
    env,
    resourcesPath,
    isPackaged: packaged,
    appPath: app.getAppPath(),
    dirs: providedDirs,
  });

  // Single instance lock: focus primary window on second launch
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  let mainWindow = null;
  let tray = null;
  let trayNoticeShown = false;
  let quitting = false;
  let skipQuitConfirmation = false;
  let hostSupervisor = null;
  let hostSession = null;
  let credentialVault = null;
  let pythonRuntime = null;
  let recoveryContext = null;

  domainPackController ??= createDomainPackController({ dirs });

  function pushDomainPacksStatusChanged(payload = {}) {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      mainWindow.webContents.send(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_STATUS_CHANGED, payload);
    } catch {
      /* ignore destroyed webContents */
    }
  }

  domainPackController.onStatusChanged?.((payload) => {
    pushDomainPacksStatusChanged(payload);
  });

  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!mainWindow.isVisible()) mainWindow.show();
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  async function bootBackendEngine({ safeMode = safeModeFlag } = {}) {
    await mkdir(dirs.userCoreDir, { recursive: true, mode: 0o700 });
    await mkdir(dirs.dataDir, { recursive: true, mode: 0o700 });
    await mkdir(dirs.dshHomeDir, { recursive: true, mode: 0o700 });
    await mkdir(dirs.logsDir, { recursive: true, mode: 0o700 });

    await inspectDataCompatibility({ dirs });
    await maybeCreatePreMigrationSnapshot({ dirs, appVersion: app.getVersion() });

    await domainPackController.prepareForBoot?.({
      dirs,
      appVersion: app.getVersion(),
      safeMode,
    });

    credentialVault = createCredentialVault({
      filePath: dirs.secretsFile,
      cryptoAdapter: safeStorage,
      envFallback: startupEnvSnapshot,
    });
    await credentialVault.initialize();

    pythonRuntime = resolveManagedPythonRuntime({
      runtimeDir: dirs.runtimeDir,
      repoRoot: packaged ? undefined : repoRoot,
      allowDevFallback: !packaged,
      env,
    });

    const formaRuntime = resolveManagedFormaRuntime({
      runtimeDir: dirs.runtimeDir,
      repoRoot: packaged ? undefined : repoRoot,
      allowDevFallback: !packaged,
      verifyChecksums: packaged,
      env,
    });

    const dshNodeModulesDir = locateDshNodeModules({
      resourcesPath: packaged ? resourcesPath : undefined,
      homeDir: homedir(),
      isPackaged: packaged,
      env,
    });
    if (!dshNodeModulesDir) {
      throw new Error('Could not locate bundled or cached @deepseek-ai/dsh runtime');
    }

    const packContribution = domainPackController.getOverlayContribution?.() ?? {
      domainExtensions: [],
      extraPatches: [],
      domainPackBindings: {},
    };
    const stagedPluginPath = join(REPO_ROOT, 'workbench', 'dsh', 'index.mjs');
    const useRepoRoot = !packaged || existsSync(stagedPluginPath);
    const effectiveRepoRoot = useRepoRoot ? REPO_ROOT : resourcesPath;
    const { profileDir, overlayFile } = await generateDesktopRuntimeConfig({
      dshHomeDir: dirs.dshHomeDir,
      repoRoot: effectiveRepoRoot,
      dshPluginPath: useRepoRoot
        ? stagedPluginPath
        : join(resourcesPath, 'workbench', 'dsh', 'index.mjs'),
      credentialsPluginPath: join(__dirname, 'dsh-credentials-plugin.mjs'),
      dshNodeModulesDir,
      dataDir: dirs.dataDir,
      pythonRuntime,
      formaRuntime,
      safeMode,
      devHmr: devHmrEnabled,
      domainExtensions: packContribution.domainExtensions,
      domainPackBindings: packContribution.domainPackBindings ?? {},
      extraPatches: packContribution.extraPatches,
    });

    hostSupervisor = createHostSupervisor({
      electronBin: process.execPath,
      hostEntryPath: join(__dirname, 'host-entry.mjs'),
      dshNodeModulesDir,
      profileDir,
      overlayFile,
      dshHomeDir: dirs.dshHomeDir,
      dataDir: dirs.dataDir,
      credentialVault,
      formaBin: formaRuntime?.executable || null,
      env,
    });

    const ready = await hostSupervisor.start();
    const cookie = await authenticateHostSession(ready.url, { fetchFn });
    hostSession = { baseUrl: ready.baseUrl, cookie };

    // Start enabled domain pack Python sidecars non-blockingly (failures circuit-break without blocking canvas)
    await domainPackController?.startSidecars?.({ pythonRuntime, hostSupervisor });

    return ready;
  }

  async function restartBackendEngine() {
    hostSession = null;
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(`${DESKTOP_SHELL_ORIGIN}/loading.html`);
    }
    await domainPackController.stopAllSidecars?.();
    if (hostSupervisor) {
      await hostSupervisor.stop();
      hostSupervisor = null;
    }
    await bootBackendEngine();
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(`${DESKTOP_APP_ORIGIN}/`);
    }
  }

  function registerIpcHandlers() {
    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RELEASE_INFO, (event) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      return Object.freeze({
        currentVersion: app.getVersion(),
        releasesUrl: RELEASES_URL,
      });
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RELEASE_OPEN_PAGE, async (event, url) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      // Exact allowlist: renderer input cannot expand the scheme, origin or path.
      if (url !== RELEASES_URL) return false;
      await shell.openExternal(RELEASES_URL);
      return true;
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.APP_INFO, (event) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      return {
        name: DESKTOP_APP_NAME,
        displayNameZh: DESKTOP_APP_DISPLAY_NAME_ZH,
        bundleId: DESKTOP_BUNDLE_ID,
        version: app.getVersion(),
        hostContractVersion: DESKTOP_HOST_CONTRACT_VERSION,
        pythonMinor: DESKTOP_PYTHON_MINOR,
        safeMode: safeModeFlag,
        dirs: {
          userCoreDir: dirs.userCoreDir,
          dataDir: dirs.dataDir,
          packagesDir: dirs.packagesDir,
          logsDir: dirs.logsDir,
        },
      };
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RUNTIME_PYTHON_INFO, (event) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      return pythonRuntime
        ? { mode: pythonRuntime.mode, pythonMinor: pythonRuntime.pythonMinor, pythonVersion: pythonRuntime.pythonVersion }
        : null;
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_DESCRIBE, async (event, ref) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      if (!credentialVault) throw new CredentialVaultUnavailableError();
      return toSafeCredentialInfo(await credentialVault.describe(ref));
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_SET, async (event, ref, value) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      if (!credentialVault) throw new CredentialVaultUnavailableError();
      await credentialVault.set(ref, value);
      return toSafeCredentialInfo(await credentialVault.describe(ref));
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.CREDENTIALS_UNSET, async (event, ref) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      if (!credentialVault) throw new CredentialVaultUnavailableError();
      await credentialVault.unset(ref);
      return toSafeCredentialInfo(await credentialVault.describe(ref));
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RECOVERY_STATUS, (event) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      return recoveryContext ?? {
        title: '禾络（Phytory）恢复模式',
        detail: '当前未触发启动故障恢复。',
        summary: '可继续进入工作台或打开备份目录。',
      };
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RECOVERY_QUARANTINE_AND_RESTORE, async (event, snapshotId) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      const result = await quarantineAndRestore({ dirs, snapshotId });
      app.relaunch();
      skipQuitConfirmation = true;
      app.quit();
      return { ok: true, ...result };
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RECOVERY_OPEN_BACKUP_DIR, async (event) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      await mkdir(dirs.backupsDir, { recursive: true, mode: 0o700 });
      await shell.openPath(dirs.backupsDir);
      return true;
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RECOVERY_RESTART_SAFE_MODE, (event) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      app.relaunch({ args: [...argv.slice(1).filter((a) => a !== '--safe-mode'), '--safe-mode'] });
      skipQuitConfirmation = true;
      app.quit();
      return true;
    });

    registerWorkspaceOpenIpcHandler({
      ipcMain,
      isAllowedSender: (event) => isAllowedOriginSender(event, mainWindow),
      openPath: (targetPath) => shell.openPath(targetPath),
      resolveWorkspaceRootById: async (workspaceId) => {
        if (!hostSession?.baseUrl || !workspaceId) return null;
        try {
          const url = new URL('/thoughtdag/api/phytory/status', hostSession.baseUrl);
          url.searchParams.set('workspaceId', workspaceId);
          const response = await fetchFn(url, {
            headers: hostSession.cookie ? { cookie: hostSession.cookie } : {},
          });
          if (!response.ok) return null;
          const payload = await response.json().catch(() => null);
          return typeof payload?.workspacePath === 'string' && payload.workspacePath.trim()
            ? payload.workspacePath.trim()
            : null;
        } catch {
          return null;
        }
      },
    });

    registerWizardSecretIpcHandlers({
      ipcMain,
      isAllowedSender: (event) => isAllowedOriginSender(event, mainWindow),
      getCredentialVault: () => credentialVault,
      openExternalUrl: (url) => shell.openExternal(url),
    });

    // Domain pack preload IPC delegation
    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_RESTART_ENGINE, async (event) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      await restartBackendEngine();
      return { ok: true };
    });

    const domainPackChannels = [
      [DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_LIST, 'list'],
      [DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_SET_ENABLED, 'setEnabled'],
      [DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_SET_MCP_SERVER_STATE, 'setMcpServerState'],
    ];
    for (const [channel, method] of domainPackChannels) {
      ipcMain.handle(channel, async (event, arg) => {
        if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
        const ctrl = domainPackController;
        if (!ctrl || typeof ctrl[method] !== 'function') {
          return { ok: false, error: 'Domain pack controller not attached' };
        }
        return ctrl[method](arg);
      });
    }

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_IMPORT, async (event, arg) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      const ctrl = domainPackController;
      if (!ctrl) return { ok: false, error: 'Domain pack controller not attached' };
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
      const st = await lstat(archivePath);
      if (st.isSymbolicLink() || !st.isFile()) {
        return { ok: false, error: 'Archive path must be a regular non-symlink file' };
      }
      return ctrl.importArchive({ ...arg, archivePath });
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_BIND_DATASET, async (event, arg) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      const ctrl = domainPackController;
      if (!ctrl) return { ok: false, error: 'Domain pack controller not attached' };
      let directoryPath = arg?.directoryPath;
      // Explicit `null` unbinds without opening a directory picker (ADR-0017)
      if (directoryPath === null) {
        return ctrl.bindDataset({ ...arg, directoryPath: null });
      }
      if (directoryPath === undefined || directoryPath === '') {
        const picked = await dialog.showOpenDialog(mainWindow ?? undefined, {
          title: '选择只读科研数据集目录',
          properties: ['openDirectory'],
        });
        if (picked.canceled || !picked.filePaths[0]) return { ok: false, canceled: true };
        directoryPath = picked.filePaths[0];
      }
      const st = await lstat(directoryPath);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        return { ok: false, error: 'Dataset path must be a non-symlink directory' };
      }
      return ctrl.bindDataset({ ...arg, directoryPath });
    });

  }

  async function createMainWindow() {
    const primaryDisplay = screen.getPrimaryDisplay();
    const initialBounds = await loadWindowState(dirs.windowStateFile, primaryDisplay.workArea);
    const windowIconPath = resolveDesktopIconPath({ preferIco: process.platform === 'win32', resourcesPath });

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
      if (process.platform === 'win32' && !trayNoticeShown) {
        trayNoticeShown = true;
        void dialog.showMessageBox(win, {
          type: 'info',
          title: DESKTOP_APP_DISPLAY_NAME_ZH,
          message: '禾络（Phytory）已最小化到系统托盘',
          detail: '关闭主窗口不会中断后台研究任务；右键托盘图标可重新打开或退出。',
        });
      }
    });

    mainWindow = win;
    await win.loadURL(`${DESKTOP_SHELL_ORIGIN}/loading.html`);
    return win;
  }

  app.on('before-quit', async (event) => {
    if (skipQuitConfirmation) {
      quitting = true;
      return;
    }
    if (quitting) return;
    event.preventDefault();

    if (hostSupervisor?.isRunning) {
      try {
        const inspectRes = await hostSupervisor.quitInspection();
        if (inspectRes?.activeTasks) {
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
      } catch {
        /* proceed cleanly if inspection fails */
      }
    }

    quitting = true;
    await domainPackController.stopAllSidecars?.();
    await hostSupervisor?.stop();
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

    protocol.handle(
      'phytory-app',
      createDesktopProtocolHandler({
        shellDir: join(APP_ROOT, 'shell'),
        getHostSession: () => hostSession,
        resolveDomainPackAsset: (packId, relPath) => domainPackController.resolvePanelAsset?.(packId, relPath) ?? null,
        workbenchDevOrigin,
        fetchFn,
      }),
    );

    const menuTemplate = buildDesktopMenuTemplate({
      onAbout: () => {
        void dialog.showMessageBox(mainWindow ?? undefined, {
          type: 'info',
          title: `关于 ${DESKTOP_APP_DISPLAY_NAME_ZH}`,
          message: `${DESKTOP_APP_DISPLAY_NAME_ZH} v${app.getVersion()}`,
          detail: `契约版本：hostContractVersion ${DESKTOP_HOST_CONTRACT_VERSION} / Python ${DESKTOP_PYTHON_MINOR}`,
        });
      },
      onOpenDataDir: () => {
        void shell.openPath(dirs.dataDir);
      },
      onOpenLogsDir: () => {
        void shell.openPath(dirs.logsDir);
      },
      onRestartEngine: () => {
        void restartBackendEngine();
      },
      onQuit: () => {
        app.quit();
      },
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate));

    if (process.platform === 'darwin' && typeof app.dock?.setIcon === 'function' && typeof nativeImage?.createFromPath === 'function') {
      const dockIconPath = resolveDesktopIconPath({ preferIco: false, resourcesPath });
      if (dockIconPath) {
        const dockImg = nativeImage.createFromPath(dockIconPath);
        if (dockImg && typeof dockImg.isEmpty === 'function' ? !dockImg.isEmpty() : Boolean(dockImg)) {
          app.dock.setIcon(dockImg);
        }
      }
    }

    if (process.platform === 'win32' && typeof Tray === 'function') {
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
      await bootBackendEngine();
      if (mainWindow && !mainWindow.isDestroyed()) {
        await mainWindow.loadURL(`${DESKTOP_APP_ORIGIN}/`);
      }
    } catch (error) {
      const isDowngrade = error instanceof SchemaDowngradeBlockedError;
      recoveryContext = {
        title: isDowngrade ? '检测到更高版本的数据结构' : '禾络（Phytory）启动失败',
        detail: isDowngrade
          ? `发现高于当前支持版本的 schemaVersion（v${error.foundVersion} > v${error.expectedVersion}），为防止数据损坏已以只读安全页拦截。`
          : error instanceof Error
            ? error.message
            : String(error),
        summary: '可使用“安全模式重启”排查扩展，或“隔离异常目录并恢复迁移前快照”。',
      };
      if (mainWindow && !mainWindow.isDestroyed()) {
        await mainWindow.loadURL(`${DESKTOP_SHELL_ORIGIN}/recovery.html`);
      }
    }
  });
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
