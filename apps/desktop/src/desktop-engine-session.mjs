/**
 * Headless Phytory Desktop Engine Session (zero Electron dependency).
 *
 * Owns the full desktop backend engine lifecycle independent of Electron GUI primitives:
 *   1. Isolated ADR-0039 directory preparation
 *   2. Forward-only schemaVersion downgrade guard (`inspectDataCompatibility`)
 *   3. Pre-migration atomic snapshot (`maybeCreatePreMigrationSnapshot`)
 *   4. Domain pack boot prechecks & overlay contribution (`prepareForBoot`, honoring safeMode)
 *   5. Fail-closed OS CredentialVault initialization
 *   6. Managed Python runtime resolution
 *   7. `@deepseek-ai/dsh` runtime discovery
 *   8. Dynamic desktop runtime overlay configuration
 *   9. Host supervisor startup, loopback session authentication, and non-blocking sidecar launch
 *
 * Also manages reverse teardown (`stopAllSidecars` -> `hostSupervisor.stop`), engine restart,
 * secret-redacted recovery context capture, active-task inspection, dynamic workspace root lookup,
 * and `createDesktopProtocolHandler` wiring.
 */
import { existsSync } from 'node:fs';
import { lstat, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DESKTOP_APP_DISPLAY_NAME_ZH,
  DESKTOP_APP_NAME,
  DESKTOP_BUNDLE_ID,
  DESKTOP_HOST_CONTRACT_VERSION,
  DESKTOP_PYTHON_MINOR,
  toSafeCredentialInfo,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { CredentialVault, CredentialVaultUnavailableError } from './credential-vault.mjs';
import { createDomainPackController } from './domain-packs/controller.mjs';
import { resolveManagedFormaRuntime } from './forma-runtime.mjs';
import { DesktopHostSupervisor, locateDshNodeModules } from './host-supervisor.mjs';
import { resolveDesktopPaths } from './paths.mjs';
import {
  authenticateHostSession,
  createDesktopProtocolHandler,
  normalizeLoopbackDevOrigin,
} from './protocol-proxy.mjs';
import { resolveManagedPythonRuntime } from './python-runtime.mjs';
import { generateDesktopRuntimeConfig } from './runtime-overlay.mjs';
import {
  inspectDataCompatibility,
  maybeCreatePreMigrationSnapshot,
  quarantineAndRestore,
  SchemaDowngradeBlockedError,
} from './snapshots.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_APP_ROOT = resolve(__dirname, '..');
const DEFAULT_REPO_ROOT = resolve(DEFAULT_APP_ROOT, '..', '..');

export const DESKTOP_ENGINE_STATES = Object.freeze({
  IDLE: 'idle',
  BOOTING: 'booting',
  READY: 'ready',
  RESTARTING: 'restarting',
  RECOVERY: 'recovery',
  STOPPING: 'stopping',
  STOPPED: 'stopped',
});

export const DEFAULT_RECOVERY_STATUS = Object.freeze({
  inRecovery: false,
  title: '禾络（Phytory）恢复模式',
  detail: '当前未触发启动故障恢复。',
  summary: '可继续进入工作台或打开备份目录。',
});

const SECRET_QUERY_PARAM_RE = /([?&](?:t|token|auth|api[_-]?key|secret|access_token|password)=)([^&\s"'`<>]+)/gi;
const SESSION_COOKIE_RE = /(\bdsh_session=)([^;\s"'`<>]+)/gi;
const COOKIE_HEADER_RE = /(\bcookie\s*:\s*)([^\r\n]+)/gi;
const BEARER_TOKEN_RE = /(\b(?:authorization\s*:\s*)?bearer\s+)([A-Za-z0-9._~+/=-]{6,})/gi;
const SK_API_KEY_RE = /\bsk-[A-Za-z0-9_-]{8,}\b/g;
const SECRET_ENV_ASSIGNMENT_RE = /(\b[A-Z0-9_]*(?:API_KEY|GATEWAY_KEY|SECRET_KEY|SECRET|ACCESS_TOKEN|AUTH_TOKEN|PRIVATE_KEY)\s*=\s*)([^\s"'`<>]+)/g;

export function sanitizeRecoveryDetail(rawMessage) {
  const text = typeof rawMessage === 'string' ? rawMessage : String(rawMessage ?? '');
  return text
    .replace(SECRET_QUERY_PARAM_RE, '$1[REDACTED]')
    .replace(SESSION_COOKIE_RE, '$1[REDACTED]')
    .replace(COOKIE_HEADER_RE, '$1[REDACTED]')
    .replace(BEARER_TOKEN_RE, '$1[REDACTED]')
    .replace(SK_API_KEY_RE, 'sk-[REDACTED]')
    .replace(SECRET_ENV_ASSIGNMENT_RE, '$1[REDACTED]');
}

export function buildRecoveryContext(error, { step = null } = {}) {
  const isDowngrade = error instanceof SchemaDowngradeBlockedError;
  const code = typeof error?.code === 'string'
    ? error.code
    : isDowngrade
      ? 'ERR_SCHEMA_DOWNGRADE_BLOCKED'
      : 'ERR_ENGINE_BOOT_FAILED';

  return Object.freeze({
    inRecovery: true,
    code,
    ...(step ? { step } : {}),
    ...(isDowngrade
      ? {
          foundVersion: error.foundVersion,
          expectedVersion: error.expectedVersion,
        }
      : {}),
    title: isDowngrade ? '检测到更高版本的数据结构' : '禾络（Phytory）启动失败',
    detail: isDowngrade
      ? `发现高于当前支持版本的 schemaVersion（v${error.foundVersion} > v${error.expectedVersion}），为防止数据损坏已以只读安全页拦截。`
      : sanitizeRecoveryDetail(error instanceof Error ? error.message : String(error)),
    summary: '可使用“安全模式重启”排查扩展，或“隔离异常目录并恢复迁移前快照”。',
  });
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

export function createDesktopEngineSession({
  argv = process.argv,
  env = process.env,
  startupEnvSnapshot: providedStartupEnvSnapshot = null,
  resourcesPath = process.resourcesPath,
  isPackaged = false,
  appPath,
  appVersion = '0.0.0',
  dirs: providedDirs = null,
  safeMode: explicitSafeMode,
  devHmr: explicitDevHmr,
  workbenchDevOrigin: explicitWorkbenchDevOrigin,

  repoRoot = DEFAULT_REPO_ROOT,
  appRoot = null,
  desktopSrcDir = null,
  shellDir = null,
  electronBin = process.execPath,
  hostEntryPath = null,
  credentialsPluginPath = null,
  dshPluginPath = null,
  dshNodeModulesDir: explicitDshNodeModulesDir = null,
  homeDir = homedir(),
  readyTimeoutMs,
  verifyPythonChecksums = false,
  verifyFormaChecksums,

  cryptoAdapter = null,
  envFallback = null,
  domainPackController: providedDomainPackController = null,
  hostSupervisorFactory = null,
  createHostSupervisor = null,
  createCredentialVault = (opts) => new CredentialVault(opts),
  locateDshNodeModulesFn = locateDshNodeModules,
  resolvePythonRuntimeFn = resolveManagedPythonRuntime,
  resolveFormaRuntimeFn = resolveManagedFormaRuntime,
  generateRuntimeConfigFn = generateDesktopRuntimeConfig,
  authenticateHostSessionFn = authenticateHostSession,
  inspectDataCompatibilityFn = inspectDataCompatibility,
  maybeCreatePreMigrationSnapshotFn = maybeCreatePreMigrationSnapshot,
  quarantineAndRestoreFn = quarantineAndRestore,
  fetchFn = globalThis.fetch,

  onDomainPacksStatusChanged = null,
  onStateChanged = null,
} = {}) {
  const packaged = Boolean(isPackaged);
  const bootstrap = resolveDesktopBootstrapOptions({
    argv,
    env,
    resourcesPath,
    isPackaged: packaged,
    appPath,
    dirs: providedDirs,
  });

  const dirs = bootstrap.dirs;
  const resolvedEnvFallback = envFallback ?? providedStartupEnvSnapshot ?? bootstrap.startupEnvSnapshot;
  const resolvedWorkbenchDevOrigin = explicitWorkbenchDevOrigin !== undefined
    ? (packaged ? null : normalizeLoopbackDevOrigin(explicitWorkbenchDevOrigin))
    : bootstrap.workbenchDevOrigin;
  const resolvedDevHmr = typeof explicitDevHmr === 'boolean'
    ? (packaged ? false : explicitDevHmr)
    : bootstrap.devHmrEnabled;

  const effectiveRepoRootBase = resolve(repoRoot);
  const isDefaultRepoRoot = effectiveRepoRootBase === DEFAULT_REPO_ROOT;
  const effectiveAppRoot = appRoot
    ? resolve(appRoot)
    : isDefaultRepoRoot
      ? DEFAULT_APP_ROOT
      : join(effectiveRepoRootBase, 'apps', 'desktop');
  const effectiveDesktopSrcDir = desktopSrcDir
    ? resolve(desktopSrcDir)
    : isDefaultRepoRoot
      ? __dirname
      : join(effectiveAppRoot, 'src');
  const effectiveShellDir = shellDir
    ? resolve(shellDir)
    : join(effectiveAppRoot, 'shell');

  const resolvedHostEntryPath = hostEntryPath ?? join(effectiveDesktopSrcDir, 'host-entry.mjs');
  const resolvedCredentialsPluginPath =
    credentialsPluginPath ?? join(effectiveDesktopSrcDir, 'dsh-credentials-plugin.mjs');

  const makeHostSupervisor =
    hostSupervisorFactory ?? createHostSupervisor ?? ((opts) => new DesktopHostSupervisor(opts));
  const domainPackController = providedDomainPackController ?? createDomainPackController({ dirs });

  const stateListeners = new Set();
  if (typeof onStateChanged === 'function') {
    stateListeners.add(onStateChanged);
  }

  const domainPackUnsubscribers = [];
  if (typeof onDomainPacksStatusChanged === 'function' && typeof domainPackController?.onStatusChanged === 'function') {
    const unsub = domainPackController.onStatusChanged((payload) => {
      onDomainPacksStatusChanged(payload);
    });
    if (typeof unsub === 'function') {
      domainPackUnsubscribers.push(unsub);
    }
  }

  let state = DESKTOP_ENGINE_STATES.IDLE;
  let currentSafeMode = typeof explicitSafeMode === 'boolean' ? explicitSafeMode : bootstrap.safeModeFlag;
  let hostSupervisor = null;
  let hostSession = null;
  let credentialVault = null;
  let pythonRuntime = null;
  let formaRuntime = null;
  let recoveryContext = null;
  const resolvedVerifyFormaChecksums =
    typeof verifyFormaChecksums === 'boolean' ? verifyFormaChecksums : packaged;
  let lastSidecarStartResult = null;
  let activeStopPromise = null;

  function setState(nextState, extra = {}) {
    const previousState = state;
    state = nextState;
    const event = {
      state: nextState,
      previousState,
      safeMode: currentSafeMode,
      recovery: recoveryContext,
      ...extra,
    };
    for (const listener of stateListeners) {
      try {
        listener(event);
      } catch {
        /* isolate observer errors from engine lifecycle */
      }
    }
  }

  async function teardownRunningProcesses() {
    hostSession = null;
    try {
      await domainPackController?.stopAllSidecars?.();
    } finally {
      if (hostSupervisor) {
        const supervisor = hostSupervisor;
        hostSupervisor = null;
        await supervisor.stop?.();
      }
    }
  }

  async function runBootPipeline({ safeMode = currentSafeMode } = {}) {
    currentSafeMode = Boolean(safeMode);
    recoveryContext = null;
    lastSidecarStartResult = null;
    let currentStep = 'dirs';
    let startedSupervisor = null;

    setState(DESKTOP_ENGINE_STATES.BOOTING, { step: currentStep });

    try {
      // 1. Ensure isolated ADR-0039 directory skeleton exists with owner-only permissions
      currentStep = 'dirs';
      await mkdir(dirs.userCoreDir, { recursive: true, mode: 0o700 });
      await mkdir(dirs.dataDir, { recursive: true, mode: 0o700 });
      await mkdir(dirs.dshHomeDir, { recursive: true, mode: 0o700 });
      await mkdir(dirs.logsDir, { recursive: true, mode: 0o700 });

      // 2. Forward-only schemaVersion downgrade check
      currentStep = 'compatibility';
      await inspectDataCompatibilityFn({ dirs });

      // 3. Atomic pre-migration snapshot on version change (retains latest 3)
      currentStep = 'snapshot';
      await maybeCreatePreMigrationSnapshotFn({ dirs, appVersion });

      // 4. Domain pack boot prechecks & overlay contribution (honoring safeMode)
      currentStep = 'domain-packs-prepare';
      await domainPackController?.prepareForBoot?.({
        dirs,
        appVersion,
        safeMode: currentSafeMode,
      });

      // 5. OS-backed CredentialVault initialization (fail-closed)
      currentStep = 'credential-vault';
      credentialVault = null;
      const nextVault = createCredentialVault({
        filePath: dirs.secretsFile,
        cryptoAdapter,
        envFallback: resolvedEnvFallback,
      });
      await nextVault.initialize();
      credentialVault = nextVault;

      // 6. Managed Python & Forma CLI runtime resolution
      currentStep = 'python-runtime';
      pythonRuntime = resolvePythonRuntimeFn({
        runtimeDir: dirs.runtimeDir,
        repoRoot: packaged ? undefined : effectiveRepoRootBase,
        allowDevFallback: !packaged,
        verifyChecksums: verifyPythonChecksums,
        env,
      });

      currentStep = 'forma-runtime';
      formaRuntime = resolveFormaRuntimeFn({
        runtimeDir: dirs.runtimeDir,
        repoRoot: packaged ? undefined : effectiveRepoRootBase,
        allowDevFallback: !packaged,
        verifyChecksums: resolvedVerifyFormaChecksums,
        env,
      });

      // 7. @deepseek-ai/dsh runtime discovery
      currentStep = 'dsh-runtime';
      const dshNodeModulesDir = explicitDshNodeModulesDir || locateDshNodeModulesFn({
        resourcesPath: packaged ? resourcesPath : undefined,
        homeDir,
        isPackaged: packaged,
        env,
      });
      if (!dshNodeModulesDir) {
        throw new Error('Could not locate bundled or cached @deepseek-ai/dsh runtime');
      }

      // 8. Dynamic runtime overlay configuration
      currentStep = 'runtime-overlay';
      const packContribution = domainPackController?.getOverlayContribution?.() ?? {
        domainExtensions: [],
        extraPatches: [],
        domainPackBindings: {},
        disabledDomainPackIds: [],
      };
      const stagedPluginPath = join(effectiveRepoRootBase, 'workbench', 'dsh', 'index.mjs');
      const useRepoRoot = !packaged || existsSync(stagedPluginPath);
      const effectiveOverlayRepoRoot = useRepoRoot ? effectiveRepoRootBase : resourcesPath;
      const resolvedDshPluginPath = dshPluginPath ?? (
        useRepoRoot
          ? stagedPluginPath
          : join(resourcesPath, 'workbench', 'dsh', 'index.mjs')
      );

      const { profileDir, overlayFile } = await generateRuntimeConfigFn({
        dshHomeDir: dirs.dshHomeDir,
        repoRoot: effectiveOverlayRepoRoot,
        dshPluginPath: resolvedDshPluginPath,
        credentialsPluginPath: resolvedCredentialsPluginPath,
        dshNodeModulesDir,
        dataDir: dirs.dataDir,
        pythonRuntime,
        formaRuntime,
        safeMode: currentSafeMode,
        devHmr: resolvedDevHmr,
        domainExtensions: packContribution.domainExtensions,
        domainPackBindings: packContribution.domainPackBindings ?? {},
        disabledDomainPackIds: packContribution.disabledDomainPackIds ?? [],
        extraPatches: packContribution.extraPatches,
      });

      // 9. Host supervisor startup + loopback session authentication + non-blocking sidecar launch
      currentStep = 'host-start';
      const supervisor = makeHostSupervisor({
        electronBin,
        hostEntryPath: resolvedHostEntryPath,
        dshNodeModulesDir,
        profileDir,
        overlayFile,
        dshHomeDir: dirs.dshHomeDir,
        dataDir: dirs.dataDir,
        credentialVault,
        formaBin: formaRuntime?.executable || null,
        ...(readyTimeoutMs !== undefined ? { readyTimeoutMs } : {}),
        env,
      });
      startedSupervisor = supervisor;
      hostSupervisor = supervisor;

      const ready = await supervisor.start();

      currentStep = 'host-auth';
      const cookie = await authenticateHostSessionFn(ready.url, { fetchFn });
      hostSession = { baseUrl: ready.baseUrl, cookie };

      // Start enabled domain pack Python sidecars non-blockingly (failures circuit-break without blocking canvas)
      currentStep = 'domain-packs-sidecars';
      lastSidecarStartResult = (await domainPackController?.startSidecars?.({
        pythonRuntime,
        hostSupervisor,
      })) ?? null;

      setState(DESKTOP_ENGINE_STATES.READY, { ready });
      return ready;
    } catch (error) {
      hostSession = null;
      if (startedSupervisor) {
        await domainPackController?.stopAllSidecars?.().catch(() => {});
        await startedSupervisor.stop?.().catch(() => {});
        if (hostSupervisor === startedSupervisor) {
          hostSupervisor = null;
        }
      }
      recoveryContext = buildRecoveryContext(error, { step: currentStep });
      setState(DESKTOP_ENGINE_STATES.RECOVERY, { step: currentStep });
      throw error;
    }
  }

  async function boot({ safeMode = currentSafeMode } = {}) {
    if (hostSupervisor) {
      await teardownRunningProcesses();
    }
    return runBootPipeline({ safeMode });
  }

  async function restart({ safeMode = currentSafeMode } = {}) {
    setState(DESKTOP_ENGINE_STATES.RESTARTING);
    await teardownRunningProcesses();
    return runBootPipeline({ safeMode });
  }

  async function stop() {
    if (activeStopPromise) {
      return activeStopPromise;
    }
    activeStopPromise = (async () => {
      setState(DESKTOP_ENGINE_STATES.STOPPING);
      try {
        await teardownRunningProcesses();
      } finally {
        setState(DESKTOP_ENGINE_STATES.STOPPED);
      }
    })();
    try {
      return await activeStopPromise;
    } finally {
      activeStopPromise = null;
    }
  }

  async function inspectActiveTasks(timeoutMs) {
    if (!hostSupervisor?.isRunning || typeof hostSupervisor.quitInspection !== 'function') {
      return { activeTasks: false, scheduledTasks: false, tasks: [] };
    }
    try {
      const inspectRes = await hostSupervisor.quitInspection(timeoutMs);
      return {
        activeTasks: Boolean(inspectRes?.activeTasks),
        scheduledTasks: Boolean(inspectRes?.scheduledTasks),
        tasks: Array.isArray(inspectRes?.tasks) ? inspectRes.tasks : [],
      };
    } catch {
      return { activeTasks: false, scheduledTasks: false, tasks: [] };
    }
  }

  async function resolveWorkspaceRootById(workspaceId) {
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
  }

  async function fetchHost(pathOrUrl, init = {}) {
    if (!hostSession?.baseUrl || !hostSession?.cookie) {
      throw new Error('Desktop host session is not ready');
    }
    const targetUrl = new URL(pathOrUrl, hostSession.baseUrl);
    const headers = new Headers(init.headers);
    headers.set('cookie', hostSession.cookie);
    if (!headers.has('origin')) {
      headers.set('origin', hostSession.baseUrl);
    }
    return fetchFn(targetUrl, {
      ...init,
      headers,
    });
  }

  function createProtocolHandler({
    shellDir: overrideShellDir = effectiveShellDir,
    webRootDir = null,
    workbenchDevOrigin = resolvedWorkbenchDevOrigin,
    fetchFn: overrideFetchFn = fetchFn,
  } = {}) {
    return createDesktopProtocolHandler({
      shellDir: overrideShellDir,
      webRootDir,
      getHostSession: () => hostSession,
      confinedAssetLookup: domainPackController?.confinedAssetLookup ?? null,
      resolveWorkspaceRootById,
      workbenchDevOrigin,
      fetchFn: overrideFetchFn,
    });
  }

  function requireCredentialVault() {
    if (!credentialVault) {
      throw new CredentialVaultUnavailableError();
    }
    return credentialVault;
  }

  async function describeCredential(ref) {
    const vault = requireCredentialVault();
    return toSafeCredentialInfo(await vault.describe(ref));
  }

  async function setCredential(ref, value) {
    const vault = requireCredentialVault();
    await vault.set(ref, value);
    return toSafeCredentialInfo(await vault.describe(ref));
  }

  async function unsetCredential(ref) {
    const vault = requireCredentialVault();
    await vault.unset(ref);
    return toSafeCredentialInfo(await vault.describe(ref));
  }

  async function ensureBackupsDir() {
    await mkdir(dirs.backupsDir, { recursive: true, mode: 0o700 });
    return dirs.backupsDir;
  }

  async function runQuarantineAndRestore({ snapshotId = null } = {}) {
    if (hostSupervisor?.isRunning || state === DESKTOP_ENGINE_STATES.READY) {
      await stop();
    }
    return quarantineAndRestoreFn({ dirs, snapshotId });
  }

  async function callDomainPackMethod(method, arg) {
    if (!domainPackController || typeof domainPackController[method] !== 'function') {
      return { ok: false, error: 'Domain pack controller not attached' };
    }
    return domainPackController[method](arg);
  }

  async function importDomainPack(arg = {}) {
    if (!domainPackController || typeof domainPackController.importArchive !== 'function') {
      return { ok: false, error: 'Domain pack controller not attached' };
    }
    const archivePath = arg?.archivePath;
    if (typeof archivePath !== 'string' || !archivePath.trim()) {
      return { ok: false, code: 'ERR_ARCHIVE_PATH_INVALID', error: 'archivePath is required' };
    }
    const st = await lstat(archivePath);
    if (st.isSymbolicLink() || !st.isFile()) {
      return { ok: false, error: 'Archive path must be a regular non-symlink file' };
    }
    return domainPackController.importArchive({ ...arg, archivePath });
  }

  function getAppInfo() {
    return {
      name: DESKTOP_APP_NAME,
      displayNameZh: DESKTOP_APP_DISPLAY_NAME_ZH,
      bundleId: DESKTOP_BUNDLE_ID,
      version: appVersion,
      hostContractVersion: DESKTOP_HOST_CONTRACT_VERSION,
      pythonMinor: DESKTOP_PYTHON_MINOR,
      safeMode: currentSafeMode,
      dirs: {
        userCoreDir: dirs.userCoreDir,
        dataDir: dirs.dataDir,
        packagesDir: dirs.packagesDir,
        logsDir: dirs.logsDir,
      },
    };
  }

  function getPythonRuntimeInfo() {
    return pythonRuntime
      ? {
          mode: pythonRuntime.mode,
          pythonMinor: pythonRuntime.pythonMinor,
          pythonVersion: pythonRuntime.pythonVersion,
        }
      : null;
  }

  function getFormaRuntimeInfo() {
    return formaRuntime
      ? {
          available: Boolean(formaRuntime.available),
          mode: formaRuntime.mode,
          version: formaRuntime.version ?? null,
          commit: formaRuntime.commit ?? null,
        }
      : null;
  }

  function addStateListener(listener) {
    if (typeof listener !== 'function') return () => {};
    stateListeners.add(listener);
    return () => {
      stateListeners.delete(listener);
    };
  }

  function addDomainPacksStatusListener(listener) {
    if (typeof listener !== 'function' || typeof domainPackController?.onStatusChanged !== 'function') {
      return () => {};
    }
    const unsub = domainPackController.onStatusChanged(listener);
    if (typeof unsub === 'function') {
      domainPackUnsubscribers.push(unsub);
      return unsub;
    }
    return () => {};
  }

  function disposeListeners() {
    stateListeners.clear();
    while (domainPackUnsubscribers.length > 0) {
      const unsub = domainPackUnsubscribers.pop();
      try {
        unsub();
      } catch {
        /* ignore */
      }
    }
  }

  return {
    dirs,
    domainPackController,
    get safeMode() {
      return currentSafeMode;
    },
    get workbenchDevOrigin() {
      return resolvedWorkbenchDevOrigin;
    },
    get devHmrEnabled() {
      return resolvedDevHmr;
    },
    getState: () => state,
    getHostSession: () => (hostSession ? { ...hostSession } : null),
    getHostSupervisor: () => hostSupervisor,
    getCredentialVault: () => credentialVault,
    getPythonRuntime: () => pythonRuntime,
    getPythonRuntimeInfo,
    getFormaRuntime: () => formaRuntime,
    getFormaRuntimeInfo,
    getAppInfo,
    getRecoveryStatus: () => recoveryContext ?? DEFAULT_RECOVERY_STATUS,
    getLastSidecarStartResult: () => lastSidecarStartResult,
    boot,
    restart,
    stop,
    inspectActiveTasks,
    resolveWorkspaceRootById,
    fetchHost,
    createProtocolHandler,
    describeCredential,
    setCredential,
    unsetCredential,
    ensureBackupsDir,
    quarantineAndRestore: runQuarantineAndRestore,
    listDomainPacks: (arg) => callDomainPackMethod('list', arg),
    setDomainPackEnabled: (arg) => callDomainPackMethod('setEnabled', arg),
    setDomainPackMcpServerState: (arg) => callDomainPackMethod('setMcpServerState', arg),
    importDomainPack,
    bindDomainPackDataset: (arg) => callDomainPackMethod('bindDataset', arg),
    onStateChanged: addStateListener,
    onDomainPacksStatusChanged: addDomainPacksStatusListener,
    disposeListeners,
  };
}
