/**
 * First-party Phytory Electron 44 desktop shell (ADR 0039 / ADR 0040).
 * Single main window with native OS titlebar, isolated data dirs, OS credential vault,
 * privileged phytory-app:// protocol proxy, and pluggable D6/D7 extension hooks.
 */
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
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
import { createDomainPackController } from './domain-packs/index.mjs';
import { createExtensionHooks } from './extension-hooks.mjs';
import { DesktopHostSupervisor, locateDshNodeModules } from './host-supervisor.mjs';
import { buildDesktopMenuTemplate } from './menu.mjs';
import { resolveDesktopPaths } from './paths.mjs';
import {
  authenticateHostSession,
  createDesktopProtocolHandler,
  privilegedSchemeSpec,
} from './protocol-proxy.mjs';
import { resolveManagedPythonRuntime, RscriptDetector } from './python-runtime.mjs';
import { generateDesktopRuntimeConfig } from './runtime-overlay.mjs';
import {
  inspectDataCompatibility,
  maybeCreatePreMigrationSnapshot,
  quarantineAndRestore,
  SchemaDowngradeBlockedError,
} from './snapshots.mjs';
import { createUpdaterController } from './updater/index.mjs';
import { loadWindowState, MIN_WINDOW_BOUNDS, saveWindowState } from './window-state.mjs';
import { registerWizardSecretIpcHandlers } from './wizard-secret-ipc.mjs';
import { registerWorkspaceOpenIpcHandler } from './workspace-open-ipc.mjs';

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(__dirname, '..');
const REPO_ROOT = resolve(APP_ROOT, '..', '..');

function readBuildMetadata() {
  for (const pkgPath of [join(REPO_ROOT, 'package.json'), join(APP_ROOT, 'package.json')]) {
    if (!existsSync(pkgPath)) continue;
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      if (pkg?.phytorySigningMode || pkg?.phytoryUpdateChannel) {
        return {
          signingMode: typeof pkg.phytorySigningMode === 'string' ? pkg.phytorySigningMode : undefined,
          updateChannel: typeof pkg.phytoryUpdateChannel === 'string' ? pkg.phytoryUpdateChannel : undefined,
        };
      }
    } catch { /* ignore invalid package metadata */ }
  }
  return {};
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

export function startDesktopApp({
  hooks = createExtensionHooks(),
} = {}) {
  const electron = require('electron');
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

  const safeModeFlag = process.argv.includes('--safe-mode') || process.env.PHYTORY_SAFE_MODE === '1';
  const startupEnvSnapshot = { ...process.env };
  const dirs = resolveDesktopPaths({
    resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
    appPath: app.getAppPath(),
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
  let rscriptDetector = null;
  let pythonRuntime = null;
  let recoveryContext = null;

  if (!hooks.getDomainPackController()) {
    hooks.registerDomainPackController(createDomainPackController({ dirs }));
  }
  if (!hooks.getUpdaterController()) {
    const buildMeta = readBuildMetadata();
    const inferredChannel = app.getVersion().includes('-') ? 'beta' : 'stable';
    hooks.registerUpdaterController(
      createUpdaterController({
        ...(buildMeta.signingMode ? { signingMode: buildMeta.signingMode } : {}),
        defaultChannel: buildMeta.updateChannel || inferredChannel,
        openExternal: (targetUrl) => shell.openExternal(targetUrl),
        onInstallHandoff: async ({ downloadedPath, signingMode } = {}) => {
          quitting = true;
          skipQuitConfirmation = true;
          await hooks.stopDomainSidecars();
          await hostSupervisor?.stop();
          hooks.getUpdaterController()?.dispose?.();
          if (downloadedPath && existsSync(downloadedPath)) {
            if (process.platform === 'win32') {
              const child = spawn(downloadedPath, ['/S'], {
                detached: true,
                stdio: 'ignore',
                windowsHide: false,
              });
              child.unref();
            } else if (process.platform === 'darwin' && signingMode !== 'mac-adhoc') {
              void shell.openPath(downloadedPath);
            }
          }
          app.quit();
        },
        onStateChanged: (nextState) => {
          if (!mainWindow || mainWindow.isDestroyed()) return;
          mainWindow.webContents.send(DESKTOP_PRELOAD_CHANNELS.UPDATER_STATE_CHANGED, nextState);
          if (nextState?.phase === 'recovery_window' && nextState.recoveryWindow) {
            const rw = nextState.recoveryWindow;
            recoveryContext = {
              title: rw.title || '升级启动恢复窗口已触发',
              detail: `检测到 v${rw.failedVersion} 连续 ${rw.bootAttempts} 次未就绪，已保护原有数据目录。`,
              summary: `可进入安全模式、恢复迁移前快照或下载上一稳定版 v${rw.previousVersion}。`,
              downloadUrl: rw.downloadUrl || null,
            };
            void mainWindow.loadURL(`${DESKTOP_SHELL_ORIGIN}/recovery.html`);
          }
        },
      }),
    );
  }

  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (!mainWindow.isVisible()) mainWindow.show();
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  function createWindowFlushBridge() {
    let nextFlushId = 1;
    const pendingFlushes = new Map();
    ipcMain.on(DESKTOP_PRELOAD_CHANNELS.DRAFTS_FLUSH_RESULT, (event, payload) => {
      if (!isAllowedOriginSender(event, mainWindow)) return;
      const entry = pendingFlushes.get(payload?.requestId);
      if (!entry) return;
      pendingFlushes.delete(payload.requestId);
      clearTimeout(entry.timer);
      entry.resolve({ ok: payload?.ok !== false, error: payload?.error });
    });
    return async function flushDirtyDrafts(timeoutMs = 5_000) {
      if (!mainWindow || mainWindow.isDestroyed()) return { ok: true };
      const requestId = nextFlushId++;
      return new Promise((resolveFlush) => {
        const timer = setTimeout(() => {
          pendingFlushes.delete(requestId);
          resolveFlush({ ok: false, error: 'flushDirtyDrafts timed out' });
        }, timeoutMs);
        timer.unref();
        pendingFlushes.set(requestId, { resolve: resolveFlush, timer });
        mainWindow.webContents.send(DESKTOP_PRELOAD_CHANNELS.DRAFTS_FLUSH_REQUEST, { requestId });
      });
    };
  }

  async function bootBackendEngine({ safeMode = safeModeFlag } = {}) {
    await mkdir(dirs.userCoreDir, { recursive: true, mode: 0o700 });
    await mkdir(dirs.dataDir, { recursive: true, mode: 0o700 });
    await mkdir(dirs.dshHomeDir, { recursive: true, mode: 0o700 });
    await mkdir(dirs.logsDir, { recursive: true, mode: 0o700 });

    const updaterPrecheck = await hooks.runUpdaterBootPrecheck({
      dirs,
      appVersion: app.getVersion(),
      safeMode,
    });
    if (updaterPrecheck?.recoveryWindow) {
      const rw = updaterPrecheck.recoveryWindow;
      const err = new Error(rw.title || '升级启动恢复窗口已触发');
      err.recoveryWindow = rw;
      throw err;
    }
    const effectiveSafeMode = Boolean(safeMode || updaterPrecheck?.safeMode);

    await inspectDataCompatibility({ dirs });
    await maybeCreatePreMigrationSnapshot({ dirs, appVersion: app.getVersion() });

    await hooks.runDomainPackBootPrecheck({
      dirs,
      appVersion: app.getVersion(),
      safeMode: effectiveSafeMode,
    });

    credentialVault = new CredentialVault({
      filePath: dirs.secretsFile,
      cryptoAdapter: safeStorage,
      envFallback: startupEnvSnapshot,
    });
    await credentialVault.initialize();

    pythonRuntime = resolveManagedPythonRuntime({
      runtimeDir: dirs.runtimeDir,
      repoRoot: app.isPackaged ? undefined : REPO_ROOT,
      allowDevFallback: !app.isPackaged,
    });

    rscriptDetector = new RscriptDetector({ settingsFile: dirs.desktopSettingsFile });
    void rscriptDetector.probeOnce();

    const dshNodeModulesDir = locateDshNodeModules({
      resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
      homeDir: homedir(),
      isPackaged: app.isPackaged,
    });
    if (!dshNodeModulesDir) {
      throw new Error('Could not locate bundled or cached @deepseek-ai/dsh runtime');
    }

    const packContribution = hooks.getDomainPackOverlayContribution();
    const stagedPluginPath = join(REPO_ROOT, 'workbench', 'dsh', 'index.mjs');
    const useRepoRoot = !app.isPackaged || existsSync(stagedPluginPath);
    const effectiveRepoRoot = useRepoRoot ? REPO_ROOT : process.resourcesPath;
    const { profileDir, overlayFile } = await generateDesktopRuntimeConfig({
      dshHomeDir: dirs.dshHomeDir,
      repoRoot: effectiveRepoRoot,
      dshPluginPath: useRepoRoot
        ? stagedPluginPath
        : join(process.resourcesPath, 'workbench', 'dsh', 'index.mjs'),
      credentialsPluginPath: join(__dirname, 'dsh-credentials-plugin.mjs'),
      dshNodeModulesDir,
      dataDir: dirs.dataDir,
      pythonRuntime,
      rscriptPath: rscriptDetector.getStatus().executable,
      safeMode: effectiveSafeMode,
      devHmr: !app.isPackaged && process.env.PHYTORY_DEV_HMR === '1',
      domainExtensions: packContribution.domainExtensions,
      extraPatches: packContribution.extraPatches,
    });

    hostSupervisor = new DesktopHostSupervisor({
      electronBin: process.execPath,
      hostEntryPath: join(__dirname, 'host-entry.mjs'),
      dshNodeModulesDir,
      profileDir,
      overlayFile,
      dshHomeDir: dirs.dshHomeDir,
      dataDir: dirs.dataDir,
      credentialVault,
    });

    const updaterController = hooks.getUpdaterController();
    if (updaterController?.attachHostSupervisor) {
      updaterController.attachHostSupervisor(hostSupervisor);
    }

    const ready = await hostSupervisor.start();
    const cookie = await authenticateHostSession(ready.url);
    hostSession = { baseUrl: ready.baseUrl, cookie };

    // Start enabled domain pack Python sidecars non-blockingly (failures circuit-break without blocking canvas)
    await hooks.getDomainPackController()?.startSidecars?.({ pythonRuntime, hostSupervisor });

    if (updaterController?.onHostReady) {
      await updaterController.onHostReady();
    }
    return ready;
  }

  async function restartBackendEngine() {
    hostSession = null;
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(`${DESKTOP_SHELL_ORIGIN}/loading.html`);
    }
    await hooks.stopDomainSidecars();
    if (hostSupervisor) {
      await hostSupervisor.stop();
      hostSupervisor = null;
    }
    await bootBackendEngine();
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(`${DESKTOP_APP_ORIGIN}/`);
    }
  }

  function registerIpcHandlers(flushDirtyDrafts) {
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

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RUNTIME_RSCRIPT_STATUS, (event) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      return rscriptDetector?.getStatus() ?? null;
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RUNTIME_SET_RSCRIPT_PATH, async (event, customPath) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      if (!rscriptDetector) throw new Error('RscriptDetector unavailable');
      return rscriptDetector.setCustomPath(customPath);
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RUNTIME_REPROBE_RSCRIPT, async (event) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      if (!rscriptDetector) throw new Error('RscriptDetector unavailable');
      return rscriptDetector.reprobe();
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
      app.relaunch({ args: [...process.argv.slice(1).filter((a) => a !== '--safe-mode'), '--safe-mode'] });
      skipQuitConfirmation = true;
      app.quit();
      return true;
    });

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.RECOVERY_OPEN_DOWNLOAD_PAGE, async (event, rawUrl) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      const updaterController = hooks.getUpdaterController();
      if (updaterController?.openWhitelistedUrl) {
        return updaterController.openWhitelistedUrl(rawUrl);
      }
      return false;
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
          const response = await fetch(url, {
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

    // Pluggable D6/D7 preload IPC delegation
    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_RESTART_ENGINE, async (event) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      await restartBackendEngine();
      return { ok: true };
    });

    const domainPackChannels = [
      [DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_LIST, 'list'],
      [DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_CHECK_UPDATE, 'checkUpdate'],
      [DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_APPLY_UPDATE, 'applyUpdate'],
      [DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_SET_ENABLED, 'setEnabled'],
      [DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_ROLLBACK, 'rollback'],
    ];
    for (const [channel, method] of domainPackChannels) {
      ipcMain.handle(channel, async (event, arg) => {
        if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
        const ctrl = hooks.getDomainPackController();
        if (!ctrl || typeof ctrl[method] !== 'function') {
          return { ok: false, error: 'Domain pack controller not attached' };
        }
        return ctrl[method](arg);
      });
    }

    ipcMain.handle(DESKTOP_PRELOAD_CHANNELS.DOMAIN_PACKS_IMPORT, async (event, arg) => {
      if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
      const ctrl = hooks.getDomainPackController();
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
      const ctrl = hooks.getDomainPackController();
      if (!ctrl) return { ok: false, error: 'Domain pack controller not attached' };
      let directoryPath = arg?.directoryPath;
      if (!directoryPath) {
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

    const updaterChannels = [
      [DESKTOP_PRELOAD_CHANNELS.UPDATER_GET_STATE, 'getState'],
      [DESKTOP_PRELOAD_CHANNELS.UPDATER_CHECK, 'check'],
      [DESKTOP_PRELOAD_CHANNELS.UPDATER_DOWNLOAD, 'download'],
      [DESKTOP_PRELOAD_CHANNELS.UPDATER_REQUEST_INSTALL, 'requestInstall'],
      [DESKTOP_PRELOAD_CHANNELS.UPDATER_CANCEL_SAFE_WINDOW, 'cancelSafeWindow'],
      [DESKTOP_PRELOAD_CHANNELS.UPDATER_SWITCH_CHANNEL, 'switchChannel'],
      [DESKTOP_PRELOAD_CHANNELS.UPDATER_RESPOND_EXPLICIT_QUIT, 'respondExplicitQuit'],
    ];
    for (const [channel, method] of updaterChannels) {
      ipcMain.handle(channel, async (event, arg) => {
        if (!isAllowedOriginSender(event, mainWindow)) throw new Error('Unauthorized IPC sender');
        const ctrl = hooks.getUpdaterController();
        if (!ctrl || typeof ctrl[method] !== 'function') {
          return { ok: false, error: 'Updater controller not attached' };
        }
        return ctrl[method](arg, { flushDirtyDrafts });
      });
    }
  }

  async function createMainWindow() {
    const primaryDisplay = screen.getPrimaryDisplay();
    const initialBounds = await loadWindowState(dirs.windowStateFile, primaryDisplay.workArea);

    const win = new BrowserWindow({
      x: initialBounds.x,
      y: initialBounds.y,
      width: initialBounds.width,
      height: initialBounds.height,
      minWidth: MIN_WINDOW_BOUNDS.width,
      minHeight: MIN_WINDOW_BOUNDS.height,
      title: DESKTOP_APP_DISPLAY_NAME_ZH,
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

    const updaterController = hooks.getUpdaterController();
    if (updaterController?.isInSafeWindow?.()) {
      const { response } = await dialog.showMessageBox(mainWindow ?? undefined, {
        type: 'question',
        title: DESKTOP_APP_DISPLAY_NAME_ZH,
        message: '更新安全窗口正在等待活跃任务完成',
        buttons: ['中止任务并立即安装更新', '中止任务仅退出不安装', '继续等待'],
        defaultId: 2,
        cancelId: 2,
      });
      if (response === 2) return;
      const choice = response === 0 ? 'abort_and_install' : 'abort_and_quit_only';
      await updaterController.respondExplicitQuit?.(choice);
      quitting = true;
      skipQuitConfirmation = true;
      await hooks.stopDomainSidecars();
      await hostSupervisor?.stop();
      app.quit();
      return;
    }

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
    await hooks.stopDomainSidecars();
    await hostSupervisor?.stop();
    hooks.getUpdaterController()?.dispose?.();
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

    const flushDirtyDrafts = createWindowFlushBridge();
    registerIpcHandlers(flushDirtyDrafts);

    protocol.handle(
      'phytory-app',
      createDesktopProtocolHandler({
        shellDir: join(APP_ROOT, 'shell'),
        getHostSession: () => hostSession,
        resolveDomainPackAsset: (packId, relPath) => hooks.resolveDomainPackAsset(packId, relPath),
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
      onCheckForUpdates: () => {
        void hooks.getUpdaterController()?.check?.({ manual: true });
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

    if (process.platform === 'win32' && typeof Tray === 'function') {
      const iconPath = [
        join(REPO_ROOT, 'packaging', 'icons', 'icon.ico'),
        join(REPO_ROOT, 'workbench/assets/brand/phytory-mark-v1.png'),
      ].find((candidate) => existsSync(candidate));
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
      const failRes = await hooks.getUpdaterController()?.onHostBootFailure?.(
        error instanceof Error ? error.message : String(error),
      ).catch(() => null);
      const rw = error?.recoveryWindow || failRes?.recoveryWindow || null;
      const isDowngrade = error instanceof SchemaDowngradeBlockedError;
      recoveryContext = {
        title: rw?.title || (isDowngrade ? '检测到更高版本的数据结构' : '禾络（Phytory）启动失败'),
        detail: isDowngrade
          ? `发现高于当前支持版本的 schemaVersion（v${error.foundVersion} > v${error.expectedVersion}），为防止数据损坏已以只读安全页拦截。`
          : error instanceof Error
            ? error.message
            : String(error),
        summary: rw
          ? `检测到 v${rw.failedVersion} 连续 ${rw.bootAttempts} 次启动异常，可进入安全模式、恢复快照或下载 v${rw.previousVersion}。`
          : '可使用“安全模式重启”排查扩展，或“隔离异常目录并恢复迁移前快照”。',
        downloadUrl: rw?.downloadUrl || null,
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
