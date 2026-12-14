/**
 * Canonical Node-only ESM `dsh` Runtime Overlay Builder & Hardened File Writer
 * (ADR 0040 / ADR-0014 / ADR-0022 / ADR-0024).
 *
 * Single source of truth shared by:
 *   - Desktop runtime (`apps/desktop/src/runtime-overlay.mjs`)
 *   - Isolated Domain-Pack Preview Web (`scripts/preview_domain_pack.mjs`)
 *
 * Enforces cross-mode security and telemetry parity:
 *   - Always disables `ui-sidebar`, `desktop-product-telemetry`, and `product-analytics`
 *     (plus `hmr` / `client-hmr` unless `devHmr` is explicitly enabled).
 *   - Always preserves ADR-0014 DeepSeek OAuth account plugins (`deepseek-account`,
 *     `llm-deepseek-account`, `account-controller`).
 *   - Always propagates `pythonArgs` (defaulting to `['-s', '-B', '-E']`), `safeMode`
 *     gating (`domainExtensions: []`, `domainPackBindings: {}`, omitting `extraPatches`),
 *     and `disabledDomainPackIds`.
 *   - Persists overlay and profile files atomically with `0o600` file / `0o700` dir
 *     permissions via `hardened-local-fs.mjs`.
 *
 * IMPORTANT: Node-only module (`node:fs`, `node:path`, `node:url`, `hardened-local-fs.mjs`).
 * Do NOT import from browser-bundled `workbench/src/` UI code.
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assertNoSymlinkFileTarget,
  atomicWriteFile,
  atomicWriteJsonFile,
} from './hardened-local-fs.mjs';

export const DSH_RUNTIME_MODES = Object.freeze({
  DESKTOP: 'desktop',
  PREVIEW_WEB: 'preview-web',
});

export const DEFAULT_MOUNT_PREFIX = '/thoughtdag';
export const DEFAULT_TRUSTED_HOSTS = Object.freeze(['127.0.0.1', 'localhost']);
export const DEFAULT_PYTHON_ARGS = Object.freeze(['-s', '-B', '-E']);
export const DESKTOP_PROFILE_BUNDLES = Object.freeze([
  '@deepseek-ai/dsh-base',
  '@deepseek-ai/dsh-web-app',
]);
export const ALWAYS_DISABLED_PLUGIN_IDS = Object.freeze([
  'ui-sidebar',
  'desktop-product-telemetry',
  'product-analytics',
]);
export const HMR_PLUGIN_IDS = Object.freeze(['hmr', 'client-hmr']);
export const PRESERVED_DEEPSEEK_ACCOUNT_PLUGIN_IDS = Object.freeze([
  'deepseek-account',
  'llm-deepseek-account',
  'account-controller',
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
  if (mode === DSH_RUNTIME_MODES.DESKTOP || mode === DSH_RUNTIME_MODES.PREVIEW_WEB) {
    return mode;
  }
  throw new TypeError(
    `Invalid dsh runtime overlay mode "${String(mode)}"; expected "${DSH_RUNTIME_MODES.DESKTOP}" or "${DSH_RUNTIME_MODES.PREVIEW_WEB}"`,
  );
}

function resolveNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/**
 * Pure builder for Phytory `dsh` runtime overlays (Desktop and Preview Web modes).
 */
export function buildDshRuntimeOverlay({
  mode = DSH_RUNTIME_MODES.DESKTOP,
  repoRoot,
  dshPluginPath,
  credentialsPluginPath,
  requireHostEntry,
  dshNodeModulesDir = '',
  dataDir,
  stateDir,
  mountPrefix = DEFAULT_MOUNT_PREFIX,
  trustedHosts = DEFAULT_TRUSTED_HOSTS,
  taskControl = true,
  sharedCanvases,
  desktopPersistence,
  pythonRuntime,
  python,
  pythonBin,
  pythonArgs,
  formaRuntime = null,
  formaBin,
  safeMode = false,
  devHmr = false,
  domainExtensions = [],
  domainPackBindings = {},
  disabledDomainPackIds = [],
  extraPatches = [],
  defaultPreset,
  defaultModel,
  defaultReasoningEffort,
} = {}) {
  const normalizedMode = normalizeMode(mode);
  const isDesktop = normalizedMode === DSH_RUNTIME_MODES.DESKTOP;

  const resolvedPlugin = dshPluginPath
    ? resolve(dshPluginPath)
    : repoRoot
      ? join(resolve(repoRoot), 'workbench', 'dsh', 'index.mjs')
      : null;
  if (!resolvedPlugin) {
    throw new Error('Either dshPluginPath or repoRoot must be provided to buildDshRuntimeOverlay');
  }

  const mustVerifyHostEntry =
    typeof requireHostEntry === 'boolean' ? requireHostEntry : !isDesktop;
  if (mustVerifyHostEntry && !existsSync(resolvedPlugin)) {
    throw new Error(`Phytory workbench host entry not found: ${resolvedPlugin}`);
  }

  const resolvedCredPlugin = isDesktop
    ? credentialsPluginPath
      ? resolve(credentialsPluginPath)
      : repoRoot
        ? join(resolve(repoRoot), 'apps', 'desktop', 'src', 'dsh-credentials-plugin.mjs')
        : null
    : null;
  if (isDesktop && !resolvedCredPlugin) {
    throw new Error(
      'Either credentialsPluginPath or repoRoot must be provided in desktop overlay mode',
    );
  }

  const normalizedSafeMode = Boolean(safeMode);
  const normalizedDevHmr = Boolean(devHmr);
  const resolvedStateDir = stateDir !== undefined ? stateDir : dataDir;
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
  const normalizedDisabledPackIds = Array.isArray(disabledDomainPackIds)
    ? [...disabledDomainPackIds]
    : [];
  const normalizedExtensions = normalizedSafeMode
    ? []
    : (Array.isArray(domainExtensions) ? domainExtensions : []);
  const normalizedBindings = normalizedSafeMode
    ? {}
    : (domainPackBindings && typeof domainPackBindings === 'object' && !Array.isArray(domainPackBindings)
      ? domainPackBindings
      : {});

  const hostConfig = {
    mountPrefix: resolveNonEmptyString(mountPrefix) ?? DEFAULT_MOUNT_PREFIX,
    trustedHosts: normalizedTrustedHosts,
    taskControl: Boolean(taskControl),
    sharedCanvases: sharedCanvases !== undefined ? Boolean(sharedCanvases) : isDesktop,
    desktopPersistence: desktopPersistence !== undefined ? Boolean(desktopPersistence) : isDesktop,
    ...(resolvedStateDir !== undefined && resolvedStateDir !== null && resolvedStateDir !== ''
      ? { stateDir: resolvedStateDir }
      : {}),
    ...(isDesktop
      ? { dshNodeModulesDir: resolvedDshNodeModulesDir || '' }
      : (resolvedDshNodeModulesDir ? { dshNodeModulesDir: resolvedDshNodeModulesDir } : {})),
    ...(resolvedPythonBin ? { python: resolvedPythonBin, pythonBin: resolvedPythonBin } : {}),
    pythonArgs: resolvedPythonArgs,
    ...(resolvedFormaBin ? { formaBin: resolvedFormaBin } : {}),
    safeMode: normalizedSafeMode,
    domainExtensions: normalizedExtensions,
    domainPackBindings: normalizedBindings,
    disabledDomainPackIds: normalizedDisabledPackIds,
  };

  const overlay = ALWAYS_DISABLED_PLUGIN_IDS.map((id) => ({ id, disabled: true }));
  if (isDesktop) {
    overlay.push({ id: 'credentials', disabled: true });
  }
  if (!normalizedDevHmr) {
    for (const id of HMR_PLUGIN_IDS) {
      overlay.push({ id, disabled: true });
    }
  }

  const insertedPlugins = [];
  if (isDesktop) {
    insertedPlugins.push({
      id: 'phytory-credentials',
      name: pathToFileURL(resolvedCredPlugin).href,
      config: {
        dshNodeModulesDir: resolvedDshNodeModulesDir || '',
      },
    });
  }
  insertedPlugins.push({
    id: 'thoughtdag',
    name: pathToFileURL(resolvedPlugin).href,
    config: hostConfig,
  });
  overlay.push({ insert: insertedPlugins });

  if (!normalizedSafeMode && Array.isArray(extraPatches) && extraPatches.length > 0) {
    overlay.push(...extraPatches);
  }

  const resolvedDefaultPreset = resolveNonEmptyString(defaultPreset);
  if (!isDesktop && resolvedDefaultPreset) {
    overlay.push({
      insert: [
        {
          id: 'agent-preset-registry',
          name: '@deepseek-ai/dsh-agent-preset-registry',
          config: { default: resolvedDefaultPreset },
        },
      ],
    });
  }

  const resolvedDefaultModel = !isDesktop
    ? parseDefaultModelSpec(defaultModel, defaultReasoningEffort)
    : null;
  if (resolvedDefaultModel) {
    overlay.push({
      id: AGENT_DEFAULT_MODEL_PLUGIN_ID,
      name: AGENT_DEFAULT_MODEL_PLUGIN_NAME,
      config: resolvedDefaultModel,
    });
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
  pythonRuntime,
  python,
  pythonBin,
  pythonArgs,
  formaRuntime = null,
  formaBin,
  safeMode = false,
  devHmr = false,
  domainExtensions = [],
  domainPackBindings = {},
  disabledDomainPackIds = [],
  extraPatches = [],
} = {}) {
  if (typeof dshHomeDir !== 'string' || !dshHomeDir.trim()) {
    throw new TypeError('dshHomeDir must be a non-empty string in writeDesktopRuntimeConfig');
  }
  const resolvedHome = resolve(dshHomeDir.trim());
  const profileDir = join(resolvedHome, 'desktop-profile');
  const overlayFile = join(resolvedHome, 'runtime-overlay.json');

  await atomicWriteJsonFile({
    filePath: join(profileDir, 'package.json'),
    value: {
      name: 'phytory-desktop-profile',
      private: true,
      dsh: {
        profile: {
          bundles: [...DESKTOP_PROFILE_BUNDLES],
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
    dataDir,
    pythonRuntime,
    python,
    pythonBin,
    pythonArgs,
    formaRuntime,
    formaBin,
    safeMode,
    devHmr,
    domainExtensions,
    domainPackBindings,
    disabledDomainPackIds,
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

/**
 * Write the isolated Preview Web runtime overlay JSON atomically with hardened
 * `0o600` / `0o700` permissions.
 */
export async function writePreviewRuntimeOverlay({
  overlayFile,
  dshHomeDir,
  overlay: prebuiltOverlay,
  defaultPreset = 'standard',
  ...overlayOptions
} = {}) {
  const targetOverlayFile = overlayFile
    ? resolve(overlayFile)
    : dshHomeDir
      ? join(resolve(dshHomeDir), 'patches', 'domain-pack-preview.overlay.json')
      : null;
  if (!targetOverlayFile) {
    throw new TypeError('Either overlayFile or dshHomeDir must be provided to writePreviewRuntimeOverlay');
  }

  const overlay = Array.isArray(prebuiltOverlay)
    ? prebuiltOverlay
    : buildDshRuntimeOverlay({
        mode: DSH_RUNTIME_MODES.PREVIEW_WEB,
        defaultPreset,
        ...overlayOptions,
      });

  await atomicWriteJsonFile({
    filePath: targetOverlayFile,
    value: overlay,
    mode: 0o600,
    dirMode: 0o700,
  });

  return {
    overlayFile: targetOverlayFile,
    overlay,
  };
}
