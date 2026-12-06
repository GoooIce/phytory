#!/usr/bin/env node
/**
 * ADR-0007 / ADR-0021 pre-release smoke verification for packaged Phytory desktop builds:
 *   1. Fresh PHYTORY_DATA_DIR isolated boot of packaged Electron host (ELECTRON_RUN_AS_NODE=1)
 *      + HTTP 200 checks on workbench bundle, skills catalog (including `/forma`), and canvases API.
 *   2. Packaged read-only CPython 3.13 & Forma CLI runtime smoke (stat_charts + DuckDB db-probe +
 *      0 .pyc writes; Forma eval `.glb`/`.png` magic validation + 0 runtime writes + packaged `run_forma`).
 *   3. Domain pack smoke using packaged Python runtime (fixtures/smoke-fixture-pack.phytorypack:
 *      import -> dataset bind -> live FastAPI /health 200 -> isolated panel -> disable/stop).
 *   Signed builds also require macOS codesign / spctl / stapler or Windows Authenticode verification.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDomainPackController } from '../apps/desktop/src/domain-packs/controller.mjs';
import { CredentialVault } from '../apps/desktop/src/credential-vault.mjs';
import { resolveManagedFormaRuntime } from '../apps/desktop/src/forma-runtime.mjs';
import { DesktopHostSupervisor } from '../apps/desktop/src/host-supervisor.mjs';
import { resolveDesktopPaths } from '../apps/desktop/src/paths.mjs';
import { authenticateHostSession } from '../apps/desktop/src/protocol-proxy.mjs';
import { resolveManagedPythonRuntime } from '../apps/desktop/src/python-runtime.mjs';
import { generateDesktopRuntimeConfig } from '../apps/desktop/src/runtime-overlay.mjs';
import { REPO_ROOT } from './build_python_runtime.mjs';
import { getArtifactNames, normalizeBuildVersion } from './desktop_release_lib.mjs';
import {
  runFormaRuntimeSmoke,
  SMOKE_FORMA_SCRIPT,
  validateGlbFile,
  validatePngFile,
} from './smoke_forma_runtime.mjs';
import { runPythonRuntimeSmoke } from './smoke_python_runtime.mjs';

export function assertPackagedSkillsIncludeForma(skillsPayload, { appDir } = {}) {
  const catalog = Array.isArray(skillsPayload?.catalog) ? skillsPayload.catalog : [];
  const formaEntry = catalog.find((entry) => entry && entry.name === 'forma');
  if (!formaEntry) {
    throw new Error('Packaged /thoughtdag/api/skills catalog is missing `forma` research-action skill');
  }
  if (formaEntry.role !== 'research-action') {
    throw new Error(`Expected packaged forma skill role="research-action", got ${String(formaEntry.role)}`);
  }
  if (formaEntry.invocationPolicy !== 'composable') {
    throw new Error(
      `Expected packaged forma skill invocationPolicy="composable", got ${String(formaEntry.invocationPolicy)}`,
    );
  }
  if (appDir) {
    const skillMd = join(resolve(appDir), '.dsh', 'skills', 'forma', 'SKILL.md');
    if (!existsSync(skillMd)) {
      throw new Error(`Packaged .dsh/skills/forma/SKILL.md missing at ${skillMd}`);
    }
  }
  return formaEntry;
}

export async function verifyPackagedRunForma({ appDir, formaBin, tempDir, execFileFn } = {}) {
  const formaToolUrl = pathToFileURL(join(resolve(appDir), 'workbench', 'dsh', 'forma-tool.mjs')).href;
  const { buildFormaTool } = await import(formaToolUrl);
  const smokeWsDir = join(resolve(tempDir), 'forma-smoke-ws');
  await mkdir(smokeWsDir, { recursive: true });

  const tool = buildFormaTool({
    formaBin,
    workspaceDir: smokeWsDir,
    ...(typeof execFileFn === 'function' ? { execFileFn } : {}),
  });
  const result = await tool.execute({
    subcommand: 'eval',
    code: SMOKE_FORMA_SCRIPT,
    out: 'out/cube.glb',
    render: 'out/cube.png',
    size: 128,
  });
  if (!result?.ok) {
    throw new Error(`Packaged run_forma eval failed: ${JSON.stringify(result)}`);
  }
  if (result.provenance?.binaryMode !== 'configured') {
    throw new Error(`Expected packaged run_forma binaryMode="configured", got ${String(result.provenance?.binaryMode)}`);
  }
  const exported = Array.isArray(result.exportedPaths) ? result.exportedPaths : [];
  if (!exported.includes('out/cube.glb') || !exported.includes('out/cube.png')) {
    throw new Error(`Packaged run_forma missing expected exportedPaths: ${JSON.stringify(exported)}`);
  }
  const glbBytes = validateGlbFile(join(smokeWsDir, 'out', 'cube.glb'));
  const pngBytes = validatePngFile(join(smokeWsDir, 'out', 'cube.png'));
  return {
    ok: true,
    exportedPaths: exported,
    glbBytes,
    pngBytes,
  };
}

function resolvePackagedLayout({ distDir, platform = process.platform } = {}) {
  const resolvedDist = resolve(distDir);
  if (platform === 'darwin') {
    const appPath = join(resolvedDist, 'mac-arm64', 'Phytory.app');
    const resourcesPath = join(appPath, 'Contents', 'Resources');
    const appDir = join(resourcesPath, 'app');
    const electronBin = join(appPath, 'Contents', 'MacOS', 'Phytory');
    return { appPath, resourcesPath, appDir, electronBin };
  }
  const unpackedDir = join(resolvedDist, 'win-unpacked');
  const resourcesPath = join(unpackedDir, 'resources');
  const appDir = join(resourcesPath, 'app');
  const electronBin = join(unpackedDir, 'Phytory.exe');
  return { appPath: unpackedDir, resourcesPath, appDir, electronBin };
}

export async function runPackagedAppSmoke({
  distDir = join(REPO_ROOT, '.build', process.env.PHYTORY_UNSIGNED === '1' ? 'dist-unsigned' : 'dist'),
  version = normalizeBuildVersion(process.env.PHYTORY_BUILD_VERSION || process.env.GITHUB_REF_NAME),
  unsigned = process.env.PHYTORY_UNSIGNED === '1',
  signpathEnabled = process.env.SIGNPATH_ENABLED === 'true',
  platform = process.platform,
} = {}) {
  const layout = resolvePackagedLayout({ distDir, platform });
  if (!existsSync(layout.electronBin)) {
    throw new Error(`Packaged executable missing: ${layout.electronBin}`);
  }
  // Gate 0 (signed macOS): Verify codesign, Gatekeeper spctl, and stapler on .app & .dmg
  const names = getArtifactNames(version, { unsigned });
  if (platform === 'darwin' && !unsigned) {
    const dmgPath = join(resolve(distDir), names.macDmg);
    execFileSync('codesign', ['--verify', '--deep', '--strict', layout.appPath], { stdio: 'inherit' });
    execFileSync('spctl', ['-a', '-vv', '--type', 'execute', layout.appPath], { stdio: 'inherit' });
    execFileSync('xcrun', ['stapler', 'validate', layout.appPath], { stdio: 'inherit' });
    execFileSync('spctl', ['-a', '-vv', '--type', 'open', '--context', 'context:primary-signature', dmgPath], {
      stdio: 'inherit',
    });
    execFileSync('xcrun', ['stapler', 'validate', dmgPath], { stdio: 'inherit' });
  }

  if (platform === 'win32' && signpathEnabled) {
    const installerPath = join(resolve(distDir), names.winExe);
    const escapedPath = installerPath.replace(/'/g, "''");
    execFileSync('powershell.exe', ['-NoProfile', '-Command', `
      $sig = Get-AuthenticodeSignature -LiteralPath '${escapedPath}';
      if ($sig.Status -ne 'Valid') { throw "Invalid signature status: $($sig.Status)" }
      if ($sig.SignerCertificate.Subject -notmatch 'SignPath Foundation') { throw "Unexpected signer: $($sig.SignerCertificate.Subject)" }
      Write-Output "Authenticode OK: $($sig.SignerCertificate.Subject)"
    `], { stdio: 'inherit' });
  }

  // Gate 2 (Python 3.13 & Forma CLI read-only): Validate packaged runtimes in-place
  const pythonSmoke = runPythonRuntimeSmoke({
    runtimeDir: join(layout.resourcesPath, 'runtime'),
    repoRoot: layout.appDir,
    restoreWritable: true,
  });
  const formaSmoke = runFormaRuntimeSmoke({
    runtimeDir: join(layout.resourcesPath, 'runtime'),
    restoreWritable: true,
  });

  const tempDataDir = await mkdtemp(join(tmpdir(), 'phytory-packaged-smoke-'));
  try {
    const dirs = resolveDesktopPaths({
      env: { ...process.env, PHYTORY_DATA_DIR: tempDataDir },
      resourcesPath: layout.resourcesPath,
    });
    await mkdir(dirs.userCoreDir, { recursive: true, mode: 0o700 });
    await mkdir(dirs.dataDir, { recursive: true, mode: 0o700 });
    await mkdir(dirs.dshHomeDir, { recursive: true, mode: 0o700 });
    await mkdir(dirs.logsDir, { recursive: true, mode: 0o700 });

    const pythonRuntime = resolveManagedPythonRuntime({
      runtimeDir: dirs.runtimeDir,
      allowDevFallback: false,
      verifyChecksums: true,
    });
    const formaRuntime = resolveManagedFormaRuntime({
      runtimeDir: dirs.runtimeDir,
      allowDevFallback: false,
      verifyChecksums: true,
    });
    if (!formaRuntime.available || formaRuntime.mode !== 'bundled' || !formaRuntime.executable) {
      throw new Error(`Expected bundled Forma runtime in packaged app, got mode=${String(formaRuntime.mode)}`);
    }

    // Gate 1: Boot packaged Electron binary as phytory-desktop-host in fresh PHYTORY_DATA_DIR
    const dshNodeModulesDir = join(layout.resourcesPath, 'dsh', 'node_modules');
    const hostEntryPath = join(layout.appDir, 'apps', 'desktop', 'src', 'host-entry.mjs');
    const credentialsPluginPath = join(layout.appDir, 'apps', 'desktop', 'src', 'dsh-credentials-plugin.mjs');
    const dshPluginPath = join(layout.appDir, 'workbench', 'dsh', 'index.mjs');

    const { profileDir, overlayFile } = await generateDesktopRuntimeConfig({
      dshHomeDir: dirs.dshHomeDir,
      repoRoot: layout.appDir,
      dshPluginPath,
      credentialsPluginPath,
      dshNodeModulesDir,
      dataDir: dirs.dataDir,
      pythonRuntime,
      formaRuntime,
      safeMode: false,
      devHmr: false,
    });

    const credentialVault = new CredentialVault({
      filePath: dirs.secretsFile,
      cryptoAdapter: {
        isEncryptionAvailable: () => true,
        encryptString: (plaintext) => Buffer.from(String(plaintext), 'utf8'),
        decryptString: (buf) => Buffer.from(buf).toString('utf8'),
      },
      envFallback: {},
    });
    await credentialVault.initialize();

    const supervisor = new DesktopHostSupervisor({
      electronBin: layout.electronBin,
      hostEntryPath,
      dshNodeModulesDir,
      profileDir,
      overlayFile,
      dshHomeDir: dirs.dshHomeDir,
      dataDir: dirs.dataDir,
      credentialVault,
      formaBin: formaRuntime.executable,
      readyTimeoutMs: 45_000,
    });

    let cookie;
    let baseUrl;
    try {
      const ready = await supervisor.start();
      baseUrl = ready.baseUrl;
      cookie = await authenticateHostSession(ready.url);

      const reqHeaders = { cookie, origin: baseUrl };
      for (const routePath of ['/', '/thoughtdag/workbench.mjs', '/thoughtdag/api/skills', '/api/workbench/canvases']) {
        const res = await fetch(`${baseUrl}${routePath}`, { headers: reqHeaders });
        if (res.status !== 200) {
          throw new Error(`Packaged host route ${routePath} returned HTTP ${res.status}`);
        }
        if (routePath === '/thoughtdag/api/skills') {
          const skillsPayload = await res.json();
          assertPackagedSkillsIncludeForma(skillsPayload, { appDir: layout.appDir });
        } else {
          await res.body?.cancel?.().catch(() => {});
        }
      }
    } finally {
      await supervisor.stop();
    }

    // Gate 2c: Verify packaged `run_forma` tool executes packaged `forma` binary end-to-end
    const packagedFormaTool = await verifyPackagedRunForma({
      appDir: layout.appDir,
      formaBin: formaRuntime.executable,
      tempDir: tempDataDir,
    });

    // Gate 3: Mount neutral smoke-fixture-pack.phytorypack with packaged Python runtime
    const smokePackPath = join(REPO_ROOT, 'fixtures', 'smoke-fixture-pack.phytorypack');
    const packCtrl = createDomainPackController({ dirs });
    const sidecarUpdates = [];
    const fakeHostSupervisor = {
      async updateSidecarEndpoint(payload) {
        sidecarUpdates.push(payload);
        return { ok: true };
      },
    };
    try {
      await packCtrl.prepareForBoot({ dirs, appVersion: version, safeMode: false });
      const imp = await packCtrl.importArchive({ archivePath: smokePackPath, confirmed: true });
      if (!imp.ok) throw new Error(`Smoke pack import failed: ${imp.error}`);
      await packCtrl.prepareForBoot({ dirs, appVersion: version, safeMode: false });
      const started = await packCtrl.startSidecars({ pythonRuntime, hostSupervisor: fakeHostSupervisor });
      if (!started.started.includes('smoke-fixture-pack')) {
        throw new Error(`Smoke sidecar failed to start: ${JSON.stringify(started)}`);
      }
      const readyEp = sidecarUpdates.find((u) => u.packId === 'smoke-fixture-pack' && u.status === 'ready');
      const healthRes = await fetch(`${readyEp.baseUrl}/health`);
      if (healthRes.status !== 200) {
        throw new Error(`Smoke sidecar /health returned HTTP ${healthRes.status}`);
      }
      await packCtrl.setEnabled({ packId: 'smoke-fixture-pack', enabled: false });
    } finally {
      await packCtrl.stopAllSidecars();
    }

    return {
      ok: true,
      platform,
      version,
      unsigned,
      pythonVersion: pythonSmoke.pythonVersion,
      formaVersion: formaSmoke.version,
      formaCommit: formaSmoke.commit,
      formaToolArtifacts: packagedFormaTool.exportedPaths,
    };
  } finally {
    await rm(tempDataDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runPackagedAppSmoke()
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
    })
    .catch((err) => {
      console.error(`[smoke-packaged] failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
      process.exit(1);
    });
}
