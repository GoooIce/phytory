#!/usr/bin/env node
/**
 * ADR-0007 / ADR-0021 pre-release smoke verification for packaged Phytory desktop builds:
 *   1. Fresh PHYTORY_DATA_DIR isolated boot via DesktopEngineSession (ELECTRON_RUN_AS_NODE=1)
 *      + HTTP 200 checks on workbench bundle, skills catalog (including `/forma`), and canvases API.
 *   2. Packaged read-only CPython 3.13 & Forma CLI runtime smoke (stat_charts + DuckDB db-probe +
 *      0 .pyc writes; Forma eval `.glb`/`.png` magic validation + 0 runtime writes + packaged `run_forma`).
 *   3. Domain pack smoke through real engine restart (fixtures/smoke-fixture-pack.phytorypack:
 *      import -> restart with real hostSupervisor -> live FastAPI /health 200 -> isolated panel -> disable/stop).
 *   Signed builds also require macOS codesign / spctl / stapler or Windows Authenticode verification.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDesktopEngineSession } from '../apps/desktop/src/desktop-engine-session.mjs';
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
  const packagedDshNodeModulesDir = join(layout.resourcesPath, 'dsh', 'node_modules');
  if (!existsSync(join(packagedDshNodeModulesDir, '@deepseek-ai', 'dsh', 'package.json'))) {
    throw new Error(`Packaged @deepseek-ai/dsh runtime missing: ${packagedDshNodeModulesDir}`);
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
  const sidecarUpdates = [];
  const engine = createDesktopEngineSession({
    env: { ...process.env, PHYTORY_DATA_DIR: tempDataDir },
    resourcesPath: layout.resourcesPath,
    appPath: layout.appDir,
    repoRoot: layout.appDir,
    isPackaged: true,
    appVersion: version,
    electronBin: layout.electronBin,
    dshNodeModulesDir: packagedDshNodeModulesDir,
    verifyPythonChecksums: true,
    verifyFormaChecksums: true,
    readyTimeoutMs: 45_000,
    envFallback: {},
    cryptoAdapter: {
      isEncryptionAvailable: () => true,
      encryptString: (plaintext) => Buffer.from(String(plaintext), 'utf8'),
      decryptString: (buf) => Buffer.from(buf).toString('utf8'),
    },
    onDomainPacksStatusChanged: (ev) => {
      if (ev?.source === 'sidecar') {
        sidecarUpdates.push(ev);
      }
    },
  });

  try {
    // Gate 1: Boot packaged Electron binary as phytory-desktop-host in fresh PHYTORY_DATA_DIR
    await engine.boot();

    const formaRuntime = engine.getFormaRuntime();
    if (!formaRuntime?.available || formaRuntime.mode !== 'bundled' || !formaRuntime.executable) {
      throw new Error(`Expected bundled Forma runtime in packaged app, got mode=${String(formaRuntime?.mode)}`);
    }

    for (const routePath of ['/', '/thoughtdag/workbench.mjs', '/thoughtdag/api/skills', '/api/workbench/canvases']) {
      const res = await engine.fetchHost(routePath);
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

    // Gate 2c: Verify packaged `run_forma` tool executes packaged `forma` binary end-to-end
    const packagedFormaTool = await verifyPackagedRunForma({
      appDir: layout.appDir,
      formaBin: formaRuntime.executable,
      tempDir: tempDataDir,
    });

    // Gate 3: Mount neutral smoke-fixture-pack.phytorypack via real engine restart + live hostSupervisor
    const smokePackPath = join(REPO_ROOT, 'fixtures', 'smoke-fixture-pack.phytorypack');
    const imp = await engine.importDomainPack({ archivePath: smokePackPath, confirmed: true });
    if (!imp.ok) throw new Error(`Smoke pack import failed: ${imp.error}`);

    sidecarUpdates.length = 0;
    await engine.restart();

    const started = engine.getLastSidecarStartResult();
    if (!started?.started?.includes('smoke-fixture-pack')) {
      throw new Error(`Smoke sidecar failed to start: ${JSON.stringify(started)}`);
    }
    const readyEp = sidecarUpdates.find((u) => u.packId === 'smoke-fixture-pack' && u.status === 'ready');
    if (!readyEp?.baseUrl) {
      throw new Error(`Smoke sidecar ready endpoint missing: ${JSON.stringify(sidecarUpdates)}`);
    }
    const healthRes = await fetch(`${readyEp.baseUrl}/health`);
    if (healthRes.status !== 200) {
      throw new Error(`Smoke sidecar /health returned HTTP ${healthRes.status}`);
    }
    await healthRes.body?.cancel?.().catch(() => {});

    // Verify isolated domain panel route via Confined Asset Route protocol handler
    const handleProtocol = engine.createProtocolHandler();
    const panelRes = await handleProtocol(
      new Request('phytory-app://app/domain-packs/smoke-fixture-pack/index.html'),
    );
    if (panelRes.status !== 200) {
      throw new Error(`Smoke isolated panel returned HTTP ${panelRes.status}`);
    }
    await panelRes.body?.cancel?.().catch(() => {});

    const disabled = await engine.setDomainPackEnabled({ packId: 'smoke-fixture-pack', enabled: false });
    if (!disabled.ok) {
      throw new Error(`Smoke pack disable failed: ${disabled.error}`);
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
    await engine.stop();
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
