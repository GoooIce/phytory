/**
 * ADR 0040 / ADR-0014 first-party desktop profile + dynamic runtime overlay generator.
 * Always declares ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] and
 * disables ui-sidebar, production hmr, telemetry, analytics, and plaintext
 * dsh-credentials-local (replaced by OS-encrypted phytory-credentials).
 * Per ADR-0014, deepseek-account / llm-deepseek-account / account-controller
 * remain enabled so optional DeepSeek browser OAuth works with OS CredentialVault.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { atomicWriteJson } from './fs-utils.mjs';

export async function generateDesktopRuntimeConfig({
  dshHomeDir,
  repoRoot,
  dshPluginPath,
  credentialsPluginPath,
  dshNodeModulesDir,
  dataDir,
  pythonRuntime,
  formaRuntime = null,
  safeMode = false,
  devHmr = false,
  domainExtensions = [],
  domainPackBindings = {},
  extraPatches = [],
}) {
  const profileDir = join(resolve(dshHomeDir), 'desktop-profile');
  const overlayFile = join(resolve(dshHomeDir), 'runtime-overlay.json');

  await mkdir(profileDir, { recursive: true, mode: 0o700 });
  await atomicWriteJson(join(profileDir, 'package.json'), {
    name: 'phytory-desktop-profile',
    private: true,
    dsh: {
      profile: {
        bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'],
      },
    },
  });
  await writeFile(join(profileDir, 'cordis.patch.yml'), '[]\n', { mode: 0o600 });

  const resolvedPlugin = dshPluginPath || join(resolve(repoRoot), 'workbench', 'dsh', 'index.mjs');
  const resolvedCredPlugin =
    credentialsPluginPath ||
    join(resolve(repoRoot), 'apps', 'desktop', 'src', 'dsh-credentials-plugin.mjs');

  const overlay = [
    { id: 'ui-sidebar', disabled: true },
    { id: 'desktop-product-telemetry', disabled: true },
    { id: 'product-analytics', disabled: true },
    { id: 'credentials', disabled: true },
  ];

  if (!devHmr) {
    overlay.push({ id: 'hmr', disabled: true });
    overlay.push({ id: 'client-hmr', disabled: true });
  }

  overlay.push({
    insert: [
      {
        id: 'phytory-credentials',
        name: pathToFileURL(resolve(resolvedCredPlugin)).href,
        config: {
          dshNodeModulesDir: dshNodeModulesDir || '',
        },
      },
      {
        id: 'thoughtdag',
        name: pathToFileURL(resolve(resolvedPlugin)).href,
        config: {
          mountPrefix: '/thoughtdag',
          trustedHosts: ['127.0.0.1', 'localhost'],
          taskControl: true,
          sharedCanvases: true,
          desktopPersistence: true,
          stateDir: dataDir,
          dshNodeModulesDir: dshNodeModulesDir || '',
          python: pythonRuntime?.executable,
          pythonBin: pythonRuntime?.executable,
          pythonArgs: pythonRuntime?.flags || ['-s', '-B', '-E'],
          formaBin: formaRuntime?.executable || undefined,
          formaRuntimeMode: formaRuntime?.mode || 'unavailable',
          domainExtensions: safeMode ? [] : domainExtensions,
          domainPackBindings: safeMode ? {} : domainPackBindings,
        },
      },
    ],
  });

  if (!safeMode && Array.isArray(extraPatches) && extraPatches.length > 0) {
    overlay.push(...extraPatches);
  }

  await atomicWriteJson(overlayFile, overlay);
  return {
    profileDir,
    overlayFile,
    overlay,
  };
}
