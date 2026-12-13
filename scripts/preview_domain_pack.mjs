#!/usr/bin/env node
/**
 * Isolated live web preview runner for external `.phytorypack` Domain Packs.
 *
 * Imports one or more `.phytorypack` archives into a temporary isolated
 * `PHYTORY_DATA_DIR`, optionally binds read-only dataset slots, generates a
 * neutral `dsh` web overlay containing the pack's `domainExtensions`,
 * `domainPackBindings`, and `extraPatches`, and launches `dsh web` on a fresh
 * loopback port.
 *
 * Usage:
 *   node scripts/preview_domain_pack.mjs --pack <file.phytorypack> \
 *     [--bind <slotId>=<dir> | <packId>:<slotId>=<dir>] \
 *     [--port 3095] [--default-preset standard] [--overlay-only]
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDomainPackController } from '../apps/desktop/src/domain-packs/controller.mjs';
import { resolveDesktopPaths } from '../apps/desktop/src/paths.mjs';
import { hasConfinedAssetRouteCapability } from '../packages/workbench-protocols/src/confined-asset-resolver.mjs';
import {
  DSH_RUNTIME_MODES,
  buildDshRuntimeOverlay,
  parseDefaultModelSpec,
  writePreviewRuntimeOverlay,
} from '../packages/workbench-protocols/src/dsh-runtime-overlay.mjs';
import {
  DEFAULT_DSH_PACKAGE_FALLBACK,
  locateDshNodeModules,
  resolveDshCliCommand,
  resolveManagedPythonBin,
} from '../packages/workbench-protocols/src/host-runtime-env.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, '..');
const DEFAULT_MODEL_ENV = 'PHYTORY_TEST_DEFAULT_MODEL';
const DEFAULT_REASONING_EFFORT_ENV = 'PHYTORY_TEST_DEFAULT_REASONING_EFFORT';

export function printHelp() {
  process.stdout.write(
    [
      'Usage: node scripts/preview_domain_pack.mjs --pack <archive.phytorypack> [options]',
      '',
      'Options:',
      '  --pack <path>                      Path to .phytorypack archive (repeatable)',
      '  --bind <spec>                      Bind dataset slot: <slotId>=<dir> or <packId>:<slotId>=<dir> (repeatable)',
      '  --port <number>                    Loopback port for dsh web (default: 3095)',
      '  --host <addr>                      Bind host (default: 127.0.0.1)',
      '  --data-dir <dir>                   Isolated PHYTORY_DATA_DIR (default: fresh temp dir)',
      '  --default-preset <id>              Default agent preset (default: standard)',
      `  --default-model <provider:model>   Override dsh default model (env: ${DEFAULT_MODEL_ENV})`,
      `  --default-reasoning-effort <id>    Optional reasoningEffort for --default-model (env: ${DEFAULT_REASONING_EFFORT_ENV})`,
      '  --dsh-bin <path>                   Explicit dsh CLI executable path',
      '  --overlay-only                     Import packs, write overlay JSON, print metadata JSON, and exit',
      '  --keep-temp                        Keep temporary directory on exit',
      '  -h, --help                         Show this help message',
      '',
    ].join('\n'),
  );
}

export function parseBindSpec(rawSpec) {
  const text = String(rawSpec || '').trim();
  const eqIdx = text.indexOf('=');
  if (eqIdx <= 0 || eqIdx === text.length - 1) {
    throw new Error(`Invalid --bind spec "${rawSpec}": expected <slotId>=<dir> or <packId>:<slotId>=<dir>`);
  }
  const left = text.slice(0, eqIdx).trim();
  const directoryPath = resolve(text.slice(eqIdx + 1).trim());
  const colonIdx = left.indexOf(':');
  if (colonIdx >= 0) {
    const packId = left.slice(0, colonIdx).trim();
    const requirementId = left.slice(colonIdx + 1).trim();
    if (!packId || !requirementId) {
      throw new Error(`Invalid --bind spec "${rawSpec}": both packId and slotId must be non-empty`);
    }
    return { packId, requirementId, directoryPath };
  }
  return { packId: null, requirementId: left, directoryPath };
}

export function parsePreviewArgs(argv, env = process.env) {
  const opts = {
    packs: [],
    bindings: [],
    port: 3095,
    host: '127.0.0.1',
    dataDir: null,
    defaultPreset: 'standard',
    defaultModel: null,
    defaultReasoningEffort: null,
    dshBin: null,
    overlayOnly: false,
    keepTemp: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    if (arg === '--overlay-only') {
      opts.overlayOnly = true;
      continue;
    }
    if (arg === '--keep-temp') {
      opts.keepTemp = true;
      continue;
    }
    const readVal = (flag) => {
      if (arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1);
      const next = argv[++i];
      if (next === undefined) throw new Error(`${flag} requires a value`);
      return next;
    };
    if (arg === '--pack' || arg.startsWith('--pack=')) {
      const val = readVal('--pack').trim();
      if (!val) throw new Error('--pack requires a non-empty archive path');
      opts.packs.push(resolve(val));
      continue;
    }
    if (arg === '--bind' || arg.startsWith('--bind=')) {
      opts.bindings.push(parseBindSpec(readVal('--bind')));
      continue;
    }
    if (arg === '--port' || arg.startsWith('--port=')) {
      const parsed = Number(readVal('--port'));
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
        throw new Error(`Invalid --port value: ${parsed}`);
      }
      opts.port = parsed;
      continue;
    }
    if (arg === '--host' || arg.startsWith('--host=')) {
      const val = readVal('--host').trim();
      if (!val) throw new Error('--host requires a non-empty address');
      if (isIP(val) === 0) {
        throw new Error(
          `Invalid --host "${val}": dsh-host-webserver requires an IPv4 or IPv6 literal (e.g., 127.0.0.1)`,
        );
      }
      opts.host = val;
      continue;
    }
    if (arg === '--data-dir' || arg.startsWith('--data-dir=')) {
      const val = readVal('--data-dir').trim();
      if (!val) throw new Error('--data-dir requires a non-empty directory path');
      opts.dataDir = resolve(val);
      continue;
    }
    if (arg === '--default-preset' || arg.startsWith('--default-preset=')) {
      const val = readVal('--default-preset').trim();
      if (!val) throw new Error('--default-preset requires a non-empty preset id');
      opts.defaultPreset = val;
      continue;
    }
    if (arg === '--default-model' || arg.startsWith('--default-model=')) {
      const val = readVal('--default-model').trim();
      parseDefaultModelSpec(val);
      if (!val) throw new Error('--default-model requires a non-empty <provider>:<model> value');
      opts.defaultModel = val;
      continue;
    }
    if (arg === '--default-reasoning-effort' || arg.startsWith('--default-reasoning-effort=')) {
      const val = readVal('--default-reasoning-effort').trim();
      if (!val) throw new Error('--default-reasoning-effort requires a non-empty value');
      opts.defaultReasoningEffort = val;
      continue;
    }
    if (arg === '--dsh-bin' || arg.startsWith('--dsh-bin=')) {
      const val = readVal('--dsh-bin').trim();
      if (!val) throw new Error('--dsh-bin requires a non-empty path');
      opts.dshBin = resolve(val);
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  if (!opts.help && opts.packs.length === 0) {
    throw new Error('At least one --pack <archive.phytorypack> argument is required');
  }
  if (!opts.defaultModel && env && typeof env[DEFAULT_MODEL_ENV] === 'string' && env[DEFAULT_MODEL_ENV].trim()) {
    const envModel = env[DEFAULT_MODEL_ENV].trim();
    parseDefaultModelSpec(envModel);
    opts.defaultModel = envModel;
  }
  if (
    !opts.defaultReasoningEffort
    && env
    && typeof env[DEFAULT_REASONING_EFFORT_ENV] === 'string'
    && env[DEFAULT_REASONING_EFFORT_ENV].trim()
  ) {
    opts.defaultReasoningEffort = env[DEFAULT_REASONING_EFFORT_ENV].trim();
  }
  return opts;
}

export function buildPreviewOverlay({
  repoRoot = DEFAULT_REPO_ROOT,
  stateDir,
  dshNodeModulesDir = null,
  pythonBin = null,
  pythonArgs,
  safeMode = false,
  devHmr = false,
  domainExtensions = [],
  domainPackBindings = {},
  disabledDomainPackIds = [],
  extraPatches = [],
  defaultPreset = 'standard',
  defaultModel = null,
  defaultReasoningEffort = null,
} = {}) {
  return buildDshRuntimeOverlay({
    mode: DSH_RUNTIME_MODES.PREVIEW_WEB,
    repoRoot,
    requireHostEntry: true,
    stateDir,
    dshNodeModulesDir,
    pythonBin,
    pythonArgs,
    safeMode,
    devHmr,
    domainExtensions,
    domainPackBindings,
    disabledDomainPackIds,
    extraPatches,
    defaultPreset,
    defaultModel,
    defaultReasoningEffort,
  });
}

export function resolvePreviewDshCommand({
  repoRoot = DEFAULT_REPO_ROOT,
  dshBin = null,
  dshNodeModules = null,
  overlayFile,
  host = '127.0.0.1',
  port = 3095,
  env = process.env,
  platform = process.platform,
  existsSyncFn = existsSync,
  gitCommonDirResolver = null,
  execGitFn = null,
}) {
  const baseArgs = ['--profile', 'web', '--patch', resolve(overlayFile), '--host', host, '--port', String(port), '--no-open'];
  const resolved = resolveDshCliCommand({
    repoRoot,
    dshBin,
    dshNodeModules,
    args: baseArgs,
    fallbackPackage: DEFAULT_DSH_PACKAGE_FALLBACK,
    platform,
    env,
    existsSyncFn,
    gitCommonDirResolver,
    execGitFn,
  });
  return {
    command: resolved.command,
    args: resolved.args,
    dshNodeModules: resolved.dshNodeModules,
  };
}

export async function inspectPreviewEnvironment({
  repoRoot = DEFAULT_REPO_ROOT,
  domainExtensions = [],
} = {}) {
  const warnings = [];
  const workbenchBundlePath = resolve(repoRoot, 'workbench', 'dist', 'workbench.mjs');
  const hasWorkbenchBundle = existsSync(workbenchBundlePath);
  if (!hasWorkbenchBundle) {
    warnings.push(
      `Workbench bundle not found at ${workbenchBundlePath}; run "make worktree-deps && npm --prefix workbench run build" before opening the browser preview.`,
    );
  }

  const runtimePath = resolve(repoRoot, 'workbench', 'dsh', 'domain-pack-runtime.mjs');
  let hasConfinedPanelRoutes = false;
  if (existsSync(runtimePath)) {
    try {
      const runtimeModule = await import(pathToFileURL(runtimePath).href);
      hasConfinedPanelRoutes = hasConfinedAssetRouteCapability(runtimeModule);
    } catch {
      hasConfinedPanelRoutes = false;
    }
  }

  const isolatedPanelPacks = [];
  for (const ext of Array.isArray(domainExtensions) ? domainExtensions : []) {
    if (!ext || typeof ext !== 'object') continue;
    const hasIsolatedPreset = Array.isArray(ext.reportPresets)
      && ext.reportPresets.some((p) => p && typeof p === 'object' && p.mode === 'isolated-panel');
    const hasIsolatedLedger = Array.isArray(ext.ledgerRoutes)
      && ext.ledgerRoutes.some((r) => r && typeof r === 'object' && typeof r.isolatedPanelUrl === 'string' && r.isolatedPanelUrl.trim());
    if (hasIsolatedPreset || hasIsolatedLedger) {
      isolatedPanelPacks.push(ext.id || 'unknown-pack');
    }
  }

  if (isolatedPanelPacks.length > 0 && !hasConfinedPanelRoutes) {
    warnings.push(
      `Imported pack(s) [${isolatedPanelPacks.join(', ')}] declare isolatedPanels, but ${runtimePath} does not expose ADR-0022 confined /domain-packs/<packId>/* routes; preset/skills/quick-tasks will work, while embedded isolated-panel cards will render blank until previewed on an ADR-0022 host build.`,
    );
  }

  return {
    hasWorkbenchBundle,
    hasConfinedPanelRoutes,
    isolatedPanelPacks,
    warnings,
  };
}

export async function prepareDomainPackPreview({
  packs,
  bindings = [],
  dataDir = null,
  repoRoot = DEFAULT_REPO_ROOT,
  defaultPreset = 'standard',
  defaultModel = null,
  defaultReasoningEffort = null,
  env = process.env,
}) {
  const createdTempDir = !dataDir;
  const resolvedDataDir = dataDir
    ? resolve(dataDir)
    : await mkdtemp(join(tmpdir(), 'phytory-pack-preview-'));
  await mkdir(resolvedDataDir, { recursive: true });

  const dirs = resolveDesktopPaths({
    env: { ...env, PHYTORY_DATA_DIR: resolvedDataDir },
  });
  await Promise.all([
    mkdir(dirs.packagesDir, { recursive: true }),
    mkdir(dirs.dshHomeDir, { recursive: true }),
    mkdir(dirs.dataDir, { recursive: true }),
  ]);

  const ctrl = createDomainPackController({ dirs });
  await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });

  const importedPacks = [];
  for (const archivePath of packs) {
    if (!existsSync(archivePath)) {
      throw new Error(`Domain pack archive not found: ${archivePath}`);
    }
    const imp = await ctrl.importArchive({ archivePath, confirmed: true });
    if (!imp.ok) {
      throw new Error(`importArchive failed for ${archivePath}: ${imp.code || 'ERR'} ${imp.error || ''}`.trim());
    }
    importedPacks.push({
      packId: imp.packId,
      version: imp.activeVersion,
      archivePath,
    });
  }

  const boundSlots = [];
  for (const spec of bindings) {
    let targetPackId = spec.packId;
    if (!targetPackId) {
      if (importedPacks.length !== 1) {
        throw new Error(
          `Ambiguous --bind "${spec.requirementId}=..." with ${importedPacks.length} packs loaded; use <packId>:<slotId>=<dir>`,
        );
      }
      targetPackId = importedPacks[0].packId;
    }
    const res = await ctrl.bindDataset({
      packId: targetPackId,
      requirementId: spec.requirementId,
      directoryPath: spec.directoryPath,
    });
    if (!res.ok) {
      throw new Error(
        `bindDataset failed for ${targetPackId}:${spec.requirementId}: ${res.code || 'ERR'} ${res.error || ''}`.trim(),
      );
    }
    boundSlots.push({
      packId: targetPackId,
      requirementId: spec.requirementId,
      directoryPath: res.binding?.directoryPath || spec.directoryPath,
    });
  }

  const boot = await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
  const overlayContribution = ctrl.getOverlayContribution();

  const dshNodeModulesDir = locateDshNodeModules({
    repoRoot,
    env,
    includeNpxCache: false,
    requirePackageMarker: false,
    verifyExplicitEnv: false,
  });
  const pythonBin = resolveManagedPythonBin({
    repoRoot,
    env,
    allowGenericPythonEnv: true,
  });
  const overlay = buildPreviewOverlay({
    repoRoot,
    stateDir: dirs.dataDir,
    dshNodeModulesDir,
    pythonBin,
    safeMode: overlayContribution.safeMode,
    domainExtensions: overlayContribution.domainExtensions,
    domainPackBindings: overlayContribution.domainPackBindings,
    disabledDomainPackIds: overlayContribution.disabledDomainPackIds,
    extraPatches: overlayContribution.extraPatches,
    defaultPreset,
    defaultModel,
    defaultReasoningEffort,
  });

  const { overlayFile } = await writePreviewRuntimeOverlay({
    dshHomeDir: dirs.dshHomeDir,
    overlay,
  });
  const envCheck = await inspectPreviewEnvironment({
    repoRoot,
    domainExtensions: overlayContribution.domainExtensions,
  });

  return {
    dataDir: resolvedDataDir,
    createdTempDir,
    dirs,
    overlayFile,
    overlay,
    importedPacks,
    boundSlots,
    bootPacks: boot.packs,
    bootBanners: boot.banners,
    warnings: envCheck.warnings,
    dshNodeModulesDir,
    pythonBin,
  };
}

async function main() {
  const opts = parsePreviewArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  const prepared = await prepareDomainPackPreview({
    packs: opts.packs,
    bindings: opts.bindings,
    dataDir: opts.dataDir,
    repoRoot: DEFAULT_REPO_ROOT,
    defaultPreset: opts.defaultPreset,
    defaultModel: opts.defaultModel,
    defaultReasoningEffort: opts.defaultReasoningEffort,
  });

  const cleanupTemp = async () => {
    if (prepared.createdTempDir && !opts.keepTemp) {
      await rm(prepared.dataDir, { recursive: true, force: true }).catch(() => {});
    }
  };

  if (opts.overlayOnly) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: true,
          dataDir: prepared.dataDir,
          overlayFile: prepared.overlayFile,
          importedPacks: prepared.importedPacks,
          boundSlots: prepared.boundSlots,
          bootPacks: prepared.bootPacks,
          bootBanners: prepared.bootBanners,
          warnings: prepared.warnings,
        },
        null,
        2,
      )}\n`,
    );
    return;
  }

  const launch = resolvePreviewDshCommand({
    repoRoot: DEFAULT_REPO_ROOT,
    dshBin: opts.dshBin,
    dshNodeModules: prepared.dshNodeModulesDir,
    overlayFile: prepared.overlayFile,
    host: opts.host,
    port: opts.port,
  });

  process.stderr.write(
    `[preview-domain-pack] Imported ${prepared.importedPacks.map((p) => `${p.packId}@${p.version}`).join(', ')} into ${prepared.dataDir}\n`,
  );
  if (prepared.bootBanners.length > 0) {
    for (const banner of prepared.bootBanners) {
      process.stderr.write(`[preview-domain-pack] banner: ${JSON.stringify(banner)}\n`);
    }
  }
  if (Array.isArray(prepared.warnings) && prepared.warnings.length > 0) {
    for (const warning of prepared.warnings) {
      process.stderr.write(`[preview-domain-pack] WARN: ${warning}\n`);
    }
  }

  const child = spawn(launch.command, launch.args, {
    cwd: DEFAULT_REPO_ROOT,
    env: {
      ...process.env,
      PHYTORY_DSH_HOME: prepared.dirs.dshHomeDir,
      ...(prepared.dshNodeModulesDir ? { PHYTORY_DSH_NODE_MODULES: prepared.dshNodeModulesDir } : {}),
      ...(prepared.pythonBin ? { PHYTORY_PYTHON_BIN: prepared.pythonBin } : {}),
    },
    stdio: 'inherit',
  });

  let shuttingDown = false;
  const forwardSignal = (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    child.kill(sig);
  };
  process.on('SIGINT', () => forwardSignal('SIGINT'));
  process.on('SIGTERM', () => forwardSignal('SIGTERM'));

  await new Promise((resolveExit, rejectExit) => {
    child.on('error', rejectExit);
    child.on('exit', (code, signal) => {
      cleanupTemp().finally(() => {
        if (signal) {
          process.exitCode = 0;
        } else {
          process.exitCode = typeof code === 'number' ? code : 1;
        }
        resolveExit();
      });
    });
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    process.stderr.write(`[preview-domain-pack] ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
