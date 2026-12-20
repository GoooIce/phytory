/**
 * Canonical Node-only ESM `dsh` Runtime Overlay Builder & Hardened File Writer
 * (ADR 0040 / ADR-0014 / ADR-0024 / ADR-0034).
 *
 * Single source of truth for Desktop runtime (`apps/desktop/src/runtime-overlay.mjs`).
 *
 * Enforces runtime security and telemetry invariants:
 *   - Always disables `ui-sidebar`, `desktop-product-telemetry`, and `product-analytics`
 *     (plus `hmr` / `client-hmr` unless `devHmr` is explicitly enabled).
 *   - Always preserves ADR-0014 DeepSeek OAuth account plugins (`deepseek-account`,
 *     `deepseek-auth`, `llm-deepseek-account`).
 *   - Always propagates `pythonArgs` (defaulting to `['-s', '-B', '-E']`) and `safeMode`
 *     gating (omitting `extraPatches` when `safeMode` is active).
 *   - Persists overlay and `desktop-profile/` (`package.json`, `cordis.patch.yml`)
 *     atomically with `0o600` file / `0o700` dir permissions via `hardened-local-fs.mjs`.
 *
 * IMPORTANT: Node-only module (`node:fs`, `node:path`, `node:url`, `hardened-local-fs.mjs`).
 * Do NOT import from browser-bundled `workbench/src/` UI code.
 */
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_TIMELINE_MAX_BYTES,
  DEFAULT_TIMELINE_RETENTION_DAYS,
  sanitizeDesktopCapabilitiesPatch,
} from './desktop-ipc-contract.mjs';
import {
  assertNoSymlinkFileTarget,
  atomicWriteFile,
  atomicWriteJsonFile,
} from './hardened-local-fs.mjs';

export const DSH_RUNTIME_MODES = Object.freeze({
  DESKTOP: 'desktop',
});

export const DEFAULT_MOUNT_PREFIX = '/thoughtdag';
export const DEFAULT_TRUSTED_HOSTS = Object.freeze(['127.0.0.1', 'localhost']);
export const DEFAULT_PYTHON_ARGS = Object.freeze(['-s', '-B', '-E']);
export const DESKTOP_PROFILE_BUNDLES = Object.freeze([
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
]);
export const VOICE_INPUT_PROFILE_BUNDLE = '@deepseek-ai/dsh-experimental-voice-input-bundle';
export const CUA_LOCKED_PROVIDER_IDS = Object.freeze(['cua-macos', 'cua-windows']);
export const CUA_DEFAULT_AGENT_PRESET = 'ptc';
export const PHYTORY_CUA_MACOS_APP_NAME = 'Phytory Computer Use.app';
export const PHYTORY_CUA_MACOS_DISPLAY_NAME = 'Phytory Computer Use';
export const PHYTORY_CUA_MACOS_BUNDLE_ID = 'org.phytory.computer-use';
export const VOICE_DEFAULT_AUTO_ORDER = Object.freeze(['deepseek-asr', 'sensevoice-local']);
const ALLOWED_VOICE_ASR_PROVIDERS = new Set(['auto', 'sensevoice-local', 'deepseek-asr']);
export const ALWAYS_DISABLED_PLUGIN_IDS = Object.freeze([
  'ui-sidebar',
  'desktop-product-telemetry',
  'product-analytics',
  'experimental-inspector',
]);
export const HMR_PLUGIN_IDS = Object.freeze(['hmr', 'client-hmr']);
export const PRESERVED_DEEPSEEK_ACCOUNT_PLUGIN_IDS = Object.freeze([
  'deepseek-account',
  'deepseek-auth',
  'llm-deepseek-account',
]);
export const AGENT_DEFAULT_MODEL_PLUGIN_ID = 'agent-default-model';
export const AGENT_DEFAULT_MODEL_PLUGIN_NAME = '@deepseek-ai/dsh-agent-default-model';

/**
 * Parse `<provider>:<model>` or `{ provider, model, reasoningEffort? }` into a
 * `@deepseek-ai/dsh-agent-default-model` config object.
 */
export function parseDefaultModelSpec(spec, reasoningEffort = null) {
  if (spec === undefined || spec === null) return null;
  let provider = '';
  let model = '';
  let resolvedEffort = resolveNonEmptyString(reasoningEffort);

  if (typeof spec === 'string') {
    const trimmed = spec.trim();
    if (!trimmed) return null;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0 || colonIdx === trimmed.length - 1) {
      throw new Error(
        `Invalid defaultModel spec "${spec}": expected "<provider>:<model>" (e.g. "magpie:group/qwen4un")`,
      );
    }
    provider = trimmed.slice(0, colonIdx).trim();
    model = trimmed.slice(colonIdx + 1).trim();
    if (!provider || !model) {
      throw new Error(
        `Invalid defaultModel spec "${spec}": both provider and model must be non-empty`,
      );
    }
  } else if (typeof spec === 'object' && !Array.isArray(spec)) {
    provider = resolveNonEmptyString(spec.provider) ?? '';
    model = resolveNonEmptyString(spec.model) ?? '';
    if (!provider || !model) {
      throw new Error('defaultModel object must provide non-empty provider and model');
    }
    if (!resolvedEffort) {
      resolvedEffort = resolveNonEmptyString(spec.reasoningEffort);
    }
  } else {
    throw new TypeError('defaultModel must be a "<provider>:<model>" string, object, or null/undefined');
  }

  return resolvedEffort
    ? { provider, model, reasoningEffort: resolvedEffort }
    : { provider, model };
}

function normalizeMode(mode) {
  if (mode === DSH_RUNTIME_MODES.DESKTOP) {
    return mode;
  }
  throw new TypeError(
    `Invalid dsh runtime overlay mode "${String(mode)}"; expected "${DSH_RUNTIME_MODES.DESKTOP}"`,
  );
}

function resolveNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function resolveAbsolutePath(value) {
  const clean = resolveNonEmptyString(value);
  if (!clean || clean.includes('\0') || !isAbsolute(clean)) return null;
  return resolve(clean);
}

/**
 * Resolve the rebranded `Phytory Computer Use.app/Contents/MacOS/dsh-cua-native`
 * executable inside `dshNodeModulesDir` when present on macOS so `@deepseek-ai/dsh-cua-macos`
 * launches Phytory's branded helper instead of upstream `DSH Computer Use.app`.
 */
export function resolvePhytoryMacosCuaHelperPath(
  dshNodeModulesDir,
  { platform = process.platform, arch = process.arch } = {},
) {
  if (platform !== 'darwin') return null;
  const resolvedModules = resolveAbsolutePath(dshNodeModulesDir);
  if (!resolvedModules) return null;
  const archDir = arch === 'x64' ? 'darwin-x64' : 'darwin-arm64';
  const binDir = join(
    resolvedModules,
    '@deepseek-ai',
    'dsh-cua-macos',
    'native',
    'bin',
    archDir,
  );
  const receiptPath = join(binDir, 'current.json');
  if (!existsSync(receiptPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(receiptPath, 'utf8'));
    if (typeof parsed?.bundle !== 'string' || !/^[a-f0-9]{64}$/.test(parsed.bundle)) {
      return null;
    }
    const candidate = join(
      binDir,
      parsed.bundle,
      PHYTORY_CUA_MACOS_APP_NAME,
      'Contents',
      'MacOS',
      'dsh-cua-native',
    );
    return existsSync(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

/**
 * Pure builder for Phytory Desktop `dsh` runtime overlays.
 */
export function buildDshRuntimeOverlay({
  mode = DSH_RUNTIME_MODES.DESKTOP,
  repoRoot,
  dshPluginPath,
  credentialsPluginPath,
  requireHostEntry = false,
  dshNodeModulesDir = '',
  dshHomeDir = null,
  dataDir,
  stateDir,
  timelineMemoryDir = null,
  mountPrefix = DEFAULT_MOUNT_PREFIX,
  trustedHosts = DEFAULT_TRUSTED_HOSTS,
  taskControl = true,
  sharedCanvases = true,
  desktopPersistence = true,
  pythonRuntime,
  python,
  pythonBin,
  pythonArgs,
  formaRuntime = null,
  formaBin,
  safeMode = false,
  devHmr = false,
  experimentalDesktopCapabilitiesEnabled = false,
  cuaEnabled = false,
  voiceListeningEnabled = false,
  timelineMemoryEnabled = false,
  timelineAppWhitelist = [],
  timelineRetentionDays = DEFAULT_TIMELINE_RETENTION_DAYS,
  timelineMaxBytes = DEFAULT_TIMELINE_MAX_BYTES,
  voiceAsrProvider = null,
  voiceModelDirectory = null,
  voiceVadModelPath = null,
  cuaMacosHelperPath = null,
  extraPatches = [],
} = {}) {
  normalizeMode(mode);

  const resolvedPlugin = dshPluginPath
    ? resolve(dshPluginPath)
    : repoRoot
      ? join(resolve(repoRoot), 'workbench', 'dsh', 'index.mjs')
      : null;
  if (!resolvedPlugin) {
    throw new Error('Either dshPluginPath or repoRoot must be provided to buildDshRuntimeOverlay');
  }

  if (Boolean(requireHostEntry) && !existsSync(resolvedPlugin)) {
    throw new Error(`Phytory workbench host entry not found: ${resolvedPlugin}`);
  }

  const resolvedCredPlugin = credentialsPluginPath
    ? resolve(credentialsPluginPath)
    : repoRoot
      ? join(resolve(repoRoot), 'apps', 'desktop', 'src', 'dsh-credentials-plugin.mjs')
      : null;
  if (!resolvedCredPlugin) {
    throw new Error(
      'Either credentialsPluginPath or repoRoot must be provided in desktop overlay mode',
    );
  }

  const normalizedSafeMode = Boolean(safeMode);
  const normalizedDevHmr = Boolean(devHmr);
  const effectiveCuaEnabled = !normalizedSafeMode && Boolean(cuaEnabled);
  const effectiveVoiceListeningEnabled = !normalizedSafeMode && Boolean(voiceListeningEnabled);
  const effectiveTimelineMemoryEnabled = !normalizedSafeMode && Boolean(timelineMemoryEnabled);
  const effectiveExperimentalDesktopCapabilitiesEnabled = !normalizedSafeMode && (
    Boolean(experimentalDesktopCapabilitiesEnabled)
    || effectiveCuaEnabled
    || effectiveVoiceListeningEnabled
    || effectiveTimelineMemoryEnabled
  );
  const resolvedStateDir = stateDir !== undefined ? stateDir : dataDir;
  const resolvedDshHomeDir = resolveAbsolutePath(dshHomeDir);
  const resolvedTimelineMemoryDir = resolveNonEmptyString(timelineMemoryDir);
  const sanitizedTimelinePrefs = sanitizeDesktopCapabilitiesPatch({
    timelineAppWhitelist,
    timelineRetentionDays,
    timelineMaxBytes,
  });
  const resolvedTimelineAppWhitelist = sanitizedTimelinePrefs.timelineAppWhitelist ?? [];
  const resolvedTimelineRetentionDays = sanitizedTimelinePrefs.timelineRetentionDays ?? DEFAULT_TIMELINE_RETENTION_DAYS;
  const resolvedTimelineMaxBytes = sanitizedTimelinePrefs.timelineMaxBytes ?? DEFAULT_TIMELINE_MAX_BYTES;
  const resolvedVoiceAsrProvider = ALLOWED_VOICE_ASR_PROVIDERS.has(voiceAsrProvider) ? voiceAsrProvider : null;
  const resolvedVoiceModelDir = resolveAbsolutePath(voiceModelDirectory);
  const resolvedVoiceVadPath = resolveAbsolutePath(voiceVadModelPath);
  const resolvedDshNodeModulesDir = resolveNonEmptyString(dshNodeModulesDir);
  const resolvedPythonBin =
    resolveNonEmptyString(pythonBin)
    ?? resolveNonEmptyString(python)
    ?? resolveNonEmptyString(pythonRuntime?.executable);
  const rawPythonArgs = pythonArgs !== undefined ? pythonArgs : pythonRuntime?.flags;
  const resolvedPythonArgs = Array.isArray(rawPythonArgs)
    ? rawPythonArgs.map((arg) => String(arg))
    : [...DEFAULT_PYTHON_ARGS];
  const resolvedFormaBin =
    resolveNonEmptyString(formaBin)
    ?? resolveNonEmptyString(formaRuntime?.executable);

  const normalizedTrustedHosts = Array.isArray(trustedHosts)
    ? trustedHosts.map((host) => String(host))
    : [...DEFAULT_TRUSTED_HOSTS];

  const hostConfig = {
    mountPrefix: resolveNonEmptyString(mountPrefix) ?? DEFAULT_MOUNT_PREFIX,
    trustedHosts: normalizedTrustedHosts,
    taskControl: Boolean(taskControl),
    sharedCanvases: Boolean(sharedCanvases),
    desktopPersistence: Boolean(desktopPersistence),
    ...(resolvedStateDir !== undefined && resolvedStateDir !== null && resolvedStateDir !== ''
      ? { stateDir: resolvedStateDir }
      : {}),
    ...(resolvedTimelineMemoryDir ? { timelineMemoryDir: resolvedTimelineMemoryDir } : {}),
    dshNodeModulesDir: resolvedDshNodeModulesDir || '',
    ...(resolvedPythonBin ? { python: resolvedPythonBin, pythonBin: resolvedPythonBin } : {}),
    pythonArgs: resolvedPythonArgs,
    ...(resolvedFormaBin ? { formaBin: resolvedFormaBin } : {}),
    safeMode: normalizedSafeMode,
    experimentalDesktopCapabilitiesEnabled: effectiveExperimentalDesktopCapabilitiesEnabled,
    desktopCapabilities: {
      voiceListeningEnabled: effectiveVoiceListeningEnabled,
      timelineMemoryEnabled: effectiveTimelineMemoryEnabled,
      cuaEnabled: effectiveCuaEnabled,
      blockSystemInput: true,
    },
    timelineMemory: {
      enabled: effectiveTimelineMemoryEnabled,
      whitelist: resolvedTimelineAppWhitelist,
      retentionDays: resolvedTimelineRetentionDays,
      maxBytes: resolvedTimelineMaxBytes,
    },
    ...(resolvedVoiceAsrProvider ? { voiceAsrProvider: resolvedVoiceAsrProvider } : {}),
    ...(resolvedVoiceModelDir ? { voiceModelDirectory: resolvedVoiceModelDir } : {}),
    ...(resolvedVoiceVadPath ? { voiceVadModelPath: resolvedVoiceVadPath } : {}),
  };

  const overlay = ALWAYS_DISABLED_PLUGIN_IDS.map((id) => ({ id, disabled: true }));
  overlay.push({ id: 'credentials', disabled: true });
  if (!normalizedDevHmr) {
    for (const id of HMR_PLUGIN_IDS) {
      overlay.push({ id, disabled: true });
    }
  }

  overlay.push({
    insert: [
      {
        id: 'phytory-credentials',
        name: pathToFileURL(resolvedCredPlugin).href,
        config: {
          dshNodeModulesDir: resolvedDshNodeModulesDir || '',
        },
      },
      {
        id: 'thoughtdag',
        name: pathToFileURL(resolvedPlugin).href,
        config: hostConfig,
      },
    ],
  });

  if (!normalizedSafeMode && Array.isArray(extraPatches) && extraPatches.length > 0) {
    overlay.push(...extraPatches);
  }

  // ADR-0040 §1: Applied last so neither upstream defaults nor extraPatches can
  // implicitly enable ui-cua or unlock blockSystemInput on native CUA providers.
  // Cordis patch `config` performs whole-object replacement, so `agentPreset: 'ptc'`
  // must be restated explicitly on `cua-macos` and `cua-windows`.
  overlay.push({
    id: 'ui-cua',
    config: {
      enabled: effectiveCuaEnabled,
      blockSystemInput: true,
    },
  });
  const resolvedCuaMacosHelperPath =
    resolveAbsolutePath(cuaMacosHelperPath)
    ?? resolvePhytoryMacosCuaHelperPath(resolvedDshNodeModulesDir);

  for (const providerId of CUA_LOCKED_PROVIDER_IDS) {
    overlay.push({
      id: providerId,
      config: {
        agentPreset: CUA_DEFAULT_AGENT_PRESET,
        blockSystemInput: true,
        offerSkill: effectiveCuaEnabled,
        ...(providerId === 'cua-macos' && resolvedCuaMacosHelperPath
          ? { helperPath: resolvedCuaMacosHelperPath }
          : {}),
      },
    });
  }

  if (effectiveVoiceListeningEnabled) {
    if (resolvedVoiceAsrProvider) {
      overlay.push({
        id: 'speech-to-text',
        config: {
          defaultProvider: resolvedVoiceAsrProvider,
          autoOrder: [...VOICE_DEFAULT_AUTO_ORDER],
        },
      });
    }
    if (resolvedDshHomeDir && (resolvedVoiceModelDir || resolvedVoiceVadPath)) {
      overlay.push({
        id: 'speech-to-text-sensevoice',
        config: {
          dataRoot: join(resolvedDshHomeDir, 'speech-to-text', 'sensevoice'),
          ...(resolvedVoiceModelDir ? { modelDirectory: resolvedVoiceModelDir } : {}),
          ...(resolvedVoiceVadPath ? { vadModelPath: resolvedVoiceVadPath } : {}),
        },
      });
    }
  }

  return overlay;
}

/**
 * Write the Desktop `desktop-profile/` (`package.json`, `cordis.patch.yml`) and
 * `runtime-overlay.json` atomically with hardened `0o600` / `0o700` permissions.
 */
export async function writeDesktopRuntimeConfig({
  dshHomeDir,
  repoRoot,
  dshPluginPath,
  credentialsPluginPath,
  dshNodeModulesDir,
  dataDir,
  timelineMemoryDir = null,
  pythonRuntime,
  python,
  pythonBin,
  pythonArgs,
  formaRuntime = null,
  formaBin,
  safeMode = false,
  devHmr = false,
  experimentalDesktopCapabilitiesEnabled = false,
  cuaEnabled = false,
  voiceListeningEnabled = false,
  timelineMemoryEnabled = false,
  timelineAppWhitelist = [],
  timelineRetentionDays = DEFAULT_TIMELINE_RETENTION_DAYS,
  timelineMaxBytes = DEFAULT_TIMELINE_MAX_BYTES,
  voiceAsrProvider = null,
  voiceModelDirectory = null,
  voiceVadModelPath = null,
  cuaMacosHelperPath = null,
  extraPatches = [],
} = {}) {
  if (typeof dshHomeDir !== 'string' || !dshHomeDir.trim()) {
    throw new TypeError('dshHomeDir must be a non-empty string in writeDesktopRuntimeConfig');
  }
  const resolvedHome = resolve(dshHomeDir.trim());
  const profileDir = join(resolvedHome, 'desktop-profile');
  const overlayFile = join(resolvedHome, 'runtime-overlay.json');
  const effectiveVoiceListeningEnabled = !Boolean(safeMode) && Boolean(voiceListeningEnabled);
  const profileBundles = effectiveVoiceListeningEnabled
    ? [...DESKTOP_PROFILE_BUNDLES, VOICE_INPUT_PROFILE_BUNDLE]
    : [...DESKTOP_PROFILE_BUNDLES];

  await atomicWriteJsonFile({
    filePath: join(profileDir, 'package.json'),
    value: {
      name: 'phytory-desktop-profile',
      private: true,
      dsh: {
        profile: {
          bundles: profileBundles,
        },
      },
    },
    mode: 0o600,
    dirMode: 0o700,
  });
  const patchFile = join(profileDir, 'cordis.patch.yml');
  const patchCheck = await assertNoSymlinkFileTarget(patchFile);
  if (!patchCheck.exists) {
    await atomicWriteFile({
      filePath: patchFile,
      content: '[]\n',
      mode: 0o600,
      dirMode: 0o700,
    });
  }

  const overlay = buildDshRuntimeOverlay({
    mode: DSH_RUNTIME_MODES.DESKTOP,
    repoRoot,
    dshPluginPath,
    credentialsPluginPath,
    dshNodeModulesDir,
    dshHomeDir: resolvedHome,
    dataDir,
    timelineMemoryDir,
    pythonRuntime,
    python,
    pythonBin,
    pythonArgs,
    formaRuntime,
    formaBin,
    safeMode,
    devHmr,
    experimentalDesktopCapabilitiesEnabled,
    cuaEnabled,
    voiceListeningEnabled,
    timelineMemoryEnabled,
    timelineAppWhitelist,
    timelineRetentionDays,
    timelineMaxBytes,
    voiceAsrProvider,
    voiceModelDirectory,
    voiceVadModelPath,
    cuaMacosHelperPath,
    extraPatches,
  });

  await atomicWriteJsonFile({
    filePath: overlayFile,
    value: overlay,
    mode: 0o600,
    dirMode: 0o700,
  });

  return {
    profileDir,
    overlayFile,
    overlay,
  };
}
