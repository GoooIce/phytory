/**
 * Headless Phytory Desktop Engine Session (zero Electron dependency).
 *
 * Owns the full desktop backend engine lifecycle independent of Electron GUI primitives:
 *   1. Isolated ADR-0039 directory preparation
 *   2. Forward-only schemaVersion downgrade guard (`inspectDataCompatibility`)
 *   3. Fail-closed OS CredentialVault initialization
 *   4. Managed Python & Forma CLI runtime resolution
 *   5. `@deepseek-ai/dsh` runtime discovery
 *   6. Dynamic desktop runtime overlay configuration
 *   7. Host supervisor startup and loopback session authentication
 *
 * Also manages clean teardown (`hostSupervisor.stop`), engine restart,
 * `@deepseek-ai/dsh-app-boot` `sanitizeProfile` recovery, secret-redacted recovery
 * context capture, active-task inspection, dynamic workspace root lookup,
 * and `createDesktopProtocolHandler` wiring.
 */
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_DESKTOP_CAPABILITIES_PREFS,
  DESKTOP_APP_DISPLAY_NAME_ZH,
  DESKTOP_APP_NAME,
  DESKTOP_BUNDLE_ID,
  DESKTOP_HOST_CONTRACT_VERSION,
  DESKTOP_PYTHON_MINOR,
  resolveEffectiveDesktopCapabilities,
  toSafeCredentialInfo,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { DESKTOP_PROFILE_BUNDLES } from '../../../packages/workbench-protocols/src/dsh-runtime-overlay.mjs';
import { isSessionArtifactScopeId } from '../../../packages/workbench-protocols/src/generative-artifact-contract.mjs';
import { CredentialVault, CredentialVaultUnavailableError } from './credential-vault.mjs';
import { loadDesktopPrefs } from './desktop-prefs.mjs';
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
  SchemaDowngradeBlockedError,
} from './schema-compatibility.mjs';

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
  summary: '可继续进入工作台或打开日志目录。',
});

const SECRET_QUERY_PARAM_RE = /([?&](?:t|token|auth|api[_-]?key|secret|access_token|password)=)([^&\s"'`<>]+)/gi;
const SESSION_COOKIE_RE = /(\b(?:dsh_session|dsh-auth-[A-Za-z0-9_-]+)=)([^;\s"'`<>]+)/gi;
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
    summary: '可选择「重新尝试启动」、「重置配置补丁并重启」或「打开日志目录」。',
  });
}

async function loadDshSanitizeProfile(dshNodeModulesDir) {
  const appBootEntry = join(dshNodeModulesDir, '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js');
  const mod = await import(pathToFileURL(appBootEntry).href);
  if (typeof mod?.sanitizeProfile !== 'function') {
    throw new Error('sanitizeProfile is not exported by @deepseek-ai/dsh-app-boot');
  }
  return mod.sanitizeProfile;
}

export function resolveDesktopBootstrapOptions({
  env = process.env,
  resourcesPath = process.resourcesPath,
  isPackaged = false,
  appPath,
  dirs = null,
} = {}) {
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
  hostSupervisorFactory = null,
  createHostSupervisor = null,
  createCredentialVault = (opts) => new CredentialVault(opts),
  locateDshNodeModulesFn = locateDshNodeModules,
  resolvePythonRuntimeFn = resolveManagedPythonRuntime,
  resolveFormaRuntimeFn = resolveManagedFormaRuntime,
  generateRuntimeConfigFn = generateDesktopRuntimeConfig,
  loadDesktopPrefsFn = loadDesktopPrefs,
  authenticateHostSessionFn = authenticateHostSession,
  inspectDataCompatibilityFn = inspectDataCompatibility,
  sanitizeProfileFn = null,
  fetchFn = globalThis.fetch,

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

  const stateListeners = new Set();
  if (typeof onStateChanged === 'function') {
    stateListeners.add(onStateChanged);
  }
  const screenInkCommandListeners = new Set();

  let state = DESKTOP_ENGINE_STATES.IDLE;
  let hostSupervisor = null;
  let hostSession = null;
  let credentialVault = null;
  let pythonRuntime = null;
  let formaRuntime = null;
  let bootedCapabilities = resolveEffectiveDesktopCapabilities(DEFAULT_DESKTOP_CAPABILITIES_PREFS);
  let recoveryContext = null;
  const resolvedVerifyFormaChecksums =
    typeof verifyFormaChecksums === 'boolean' ? verifyFormaChecksums : false;
  let activeStopPromise = null;
  let lifecycleQueue = Promise.resolve();

  function runLifecycleSerialized(fn) {
    const task = lifecycleQueue.then(fn, fn);
    lifecycleQueue = task.then(() => {}, () => {});
    return task;
  }

  function resolveDshNodeModulesDir() {
    const dshNodeModulesDir = explicitDshNodeModulesDir || locateDshNodeModulesFn({
      resourcesPath: packaged ? resourcesPath : undefined,
      homeDir,
      isPackaged: packaged,
      env,
    });
    if (!dshNodeModulesDir) {
      throw new Error('Could not locate bundled or cached @deepseek-ai/dsh runtime');
    }
    return dshNodeModulesDir;
  }

  function setState(nextState, extra = {}) {
    const previousState = state;
    state = nextState;
    const event = {
      state: nextState,
      previousState,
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
    if (hostSupervisor) {
      const supervisor = hostSupervisor;
      hostSupervisor = null;
      await supervisor.stop?.();
    }
  }

  async function runBootPipeline({ initialPrefs = null } = {}) {
    recoveryContext = null;
    let currentStep = 'dirs';
    let startedSupervisor = null;

    setState(DESKTOP_ENGINE_STATES.BOOTING, { step: currentStep });

    try {
      // 1. Ensure isolated ADR-0039 & ADR-0040 directory skeleton exists with owner-only permissions
      currentStep = 'dirs';
      await mkdir(dirs.userCoreDir, { recursive: true, mode: 0o700 });
      await mkdir(dirs.dataDir, { recursive: true, mode: 0o700 });
      await mkdir(dirs.dshHomeDir, { recursive: true, mode: 0o700 });
      await mkdir(dirs.logsDir, { recursive: true, mode: 0o700 });
      if (dirs.timelineMemoryDir) {
        await mkdir(dirs.timelineMemoryDir, { recursive: true, mode: 0o700 });
      }

      // 2. Forward-only schemaVersion downgrade check
      currentStep = 'compatibility';
      await inspectDataCompatibilityFn({ dirs });

      // 3. OS-backed CredentialVault initialization (fail-closed)
      currentStep = 'credential-vault';
      credentialVault = null;
      const nextVault = createCredentialVault({
        filePath: dirs.secretsFile,
        cryptoAdapter,
        envFallback: resolvedEnvFallback,
      });
      await nextVault.initialize();
      credentialVault = nextVault;

      // 4. Managed Python & Forma CLI runtime resolution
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

      // 5. @deepseek-ai/dsh runtime discovery
      currentStep = 'dsh-runtime';
      const dshNodeModulesDir = resolveDshNodeModulesDir();

      // 6. Dynamic runtime overlay configuration (load persisted prefs first so toggles survive restarts)
      currentStep = 'runtime-overlay';
      const persistedPrefs = initialPrefs && typeof initialPrefs === 'object'
        ? initialPrefs
        : await loadDesktopPrefsFn(dirs.desktopPrefsFile);
      const effectiveCapabilities = resolveEffectiveDesktopCapabilities(persistedPrefs);
      bootedCapabilities = effectiveCapabilities;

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
        timelineMemoryDir: dirs.timelineMemoryDir,
        pythonRuntime,
        formaRuntime,
        devHmr: resolvedDevHmr,
        cuaEnabled: effectiveCapabilities.cuaEnabled,
        voiceListeningEnabled: effectiveCapabilities.voiceListeningEnabled,
        timelineMemoryEnabled: effectiveCapabilities.timelineMemoryEnabled,
        timelineAppWhitelist: persistedPrefs.timelineAppWhitelist,
        timelineRetentionDays: persistedPrefs.timelineRetentionDays,
        timelineMaxBytes: persistedPrefs.timelineMaxBytes,
        voiceAsrProvider: persistedPrefs.voiceAsrProvider,
        voiceModelDirectory: persistedPrefs.voiceModelDirectory,
        voiceVadModelPath: persistedPrefs.voiceVadModelPath,
      });

      // 8. Host supervisor startup + loopback session authentication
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
      if (typeof supervisor.on === 'function') {
        supervisor.on('screen-ink-command', (command) => {
          for (const listener of [...screenInkCommandListeners]) {
            try {
              listener(command);
            } catch {
              /* isolate screen-ink command listener errors */
            }
          }
        });
      }

      const ready = await supervisor.start();

      currentStep = 'host-auth';
      const cookie = await authenticateHostSessionFn(ready.url, { fetchFn });
      hostSession = { baseUrl: ready.baseUrl, cookie };

      setState(DESKTOP_ENGINE_STATES.READY, { ready });
      return ready;
    } catch (error) {
      hostSession = null;
      if (startedSupervisor) {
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

  async function boot({ initialPrefs = null } = {}) {
    return runLifecycleSerialized(async () => {
      if (hostSupervisor) {
        await teardownRunningProcesses();
      }
      return runBootPipeline({ initialPrefs });
    });
  }

  async function restart() {
    return runLifecycleSerialized(async () => {
      setState(DESKTOP_ENGINE_STATES.RESTARTING);
      await teardownRunningProcesses();
      return runBootPipeline();
    });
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

  async function setCuaEnabled(enabled, timeoutMs) {
    const nextEnabled = Boolean(enabled);
    if (!hostSupervisor?.isRunning || typeof hostSupervisor.setCuaEnabled !== 'function') {
      return { ok: false, reason: 'host-unavailable' };
    }
    try {
      const res = await hostSupervisor.setCuaEnabled(nextEnabled, timeoutMs);
      if (res?.ok) {
        bootedCapabilities = Object.freeze({
          ...bootedCapabilities,
          cuaEnabled: nextEnabled,
        });
      }
      return res;
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async function revokeAllCua(timeoutMs) {
    if (!hostSupervisor?.isRunning || typeof hostSupervisor.revokeAllCua !== 'function') {
      return { ok: true, revokedIds: [], failedIds: [] };
    }
    try {
      return await hostSupervisor.revokeAllCua(timeoutMs);
    } catch (error) {
      return { ok: false, revokedIds: [], failedIds: [], error: error instanceof Error ? error.message : String(error) };
    }
  }

  async function resolveWorkspaceRootById(workspaceId) {
    if (!hostSession?.baseUrl || !workspaceId) return null;
    try {
      if (isSessionArtifactScopeId(workspaceId)) {
        const scopeUrl = new URL('/thoughtdag/api/workbench/generative-artifacts/scope', hostSession.baseUrl);
        scopeUrl.searchParams.set('scopeId', workspaceId);
        const scopeRes = await fetchFn(scopeUrl, {
          headers: hostSession.cookie ? { cookie: hostSession.cookie } : {},
        });
        if (!scopeRes.ok) return null;
        const scopePayload = await scopeRes.json().catch(() => null);
        return typeof scopePayload?.scopePath === 'string' && scopePayload.scopePath.trim()
          ? scopePayload.scopePath.trim()
          : null;
      }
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

  async function ensureLogsDir() {
    await mkdir(dirs.logsDir, { recursive: true, mode: 0o700 });
    return dirs.logsDir;
  }

  async function sanitizeProfileAndRestart() {
    return runLifecycleSerialized(async () => {
      setState(DESKTOP_ENGINE_STATES.RESTARTING);
      let backupPath;
      try {
        await teardownRunningProcesses();
        const sanitizeImpl = typeof sanitizeProfileFn === 'function'
          ? sanitizeProfileFn
          : await loadDshSanitizeProfile(resolveDshNodeModulesDir());
        const profileDir = join(dirs.dshHomeDir, 'desktop-profile');
        backupPath = await sanitizeImpl(DESKTOP_APP_NAME, profileDir, DESKTOP_PROFILE_BUNDLES);
      } catch (error) {
        recoveryContext = buildRecoveryContext(error, { step: 'sanitize-profile' });
        setState(DESKTOP_ENGINE_STATES.RECOVERY, { step: 'sanitize-profile' });
        throw error;
      }
      const ready = await runBootPipeline();
      return { backupPath: backupPath ?? null, ready };
    });
  }

  function getAppInfo() {
    return {
      name: DESKTOP_APP_NAME,
      displayNameZh: DESKTOP_APP_DISPLAY_NAME_ZH,
      bundleId: DESKTOP_BUNDLE_ID,
      version: appVersion,
      hostContractVersion: DESKTOP_HOST_CONTRACT_VERSION,
      pythonMinor: DESKTOP_PYTHON_MINOR,
      dirs: {
        userCoreDir: dirs.userCoreDir,
        dataDir: dirs.dataDir,
        timelineMemoryDir: dirs.timelineMemoryDir,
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

  function addScreenInkCommandListener(listener) {
    if (typeof listener !== 'function') return () => {};
    screenInkCommandListeners.add(listener);
    return () => {
      screenInkCommandListeners.delete(listener);
    };
  }

  function disposeListeners() {
    stateListeners.clear();
    screenInkCommandListeners.clear();
  }

  return {
    dirs,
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
    getBootedCapabilities: () => bootedCapabilities,
    getAppInfo,
    getRecoveryStatus: () => recoveryContext ?? DEFAULT_RECOVERY_STATUS,
    boot,
    restart,
    stop,
    inspectActiveTasks,
    setCuaEnabled,
    revokeAllCua,
    resolveWorkspaceRootById,
    fetchHost,
    createProtocolHandler,
    describeCredential,
    setCredential,
    unsetCredential,
    ensureLogsDir,
    sanitizeProfileAndRestart,
    onStateChanged: addStateListener,
    onScreenInkCommand: addScreenInkCommandListener,
    disposeListeners,
  };
}
