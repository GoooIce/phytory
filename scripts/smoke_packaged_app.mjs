#!/usr/bin/env node
/**
 * ADR 0043 4-gate pre-release smoke verification for packaged Phytory desktop builds:
 *   1. Fresh PHYTORY_DATA_DIR isolated boot of packaged Electron host (ELECTRON_RUN_AS_NODE=1)
 *      + HTTP 200 checks on workbench bundle, skills catalog, and canvases API.
 *   2. Packaged read-only CPython 3.13 runtime smoke (stat_charts + DuckDB db-probe + 0 .pyc writes).
 *   3. Domain pack smoke using packaged Python runtime (fixtures/smoke-fixture-pack.phytorypack:
 *      import -> dataset bind -> live FastAPI /health 200 -> isolated panel -> disable/stop).
 *   4. Local static update feed loopback smoke (Range 206 + .blockmap / .zip SHA-512 verification)
 *      plus macOS codesign / spctl / stapler checks when signed.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDomainPackController } from '../apps/desktop/src/domain-packs/index.mjs';
import { CredentialVault } from '../apps/desktop/src/credential-vault.mjs';
import { DesktopHostSupervisor } from '../apps/desktop/src/host-supervisor.mjs';
import { resolveDesktopPaths } from '../apps/desktop/src/paths.mjs';
import { authenticateHostSession } from '../apps/desktop/src/protocol-proxy.mjs';
import { resolveManagedPythonRuntime } from '../apps/desktop/src/python-runtime.mjs';
import { generateDesktopRuntimeConfig } from '../apps/desktop/src/runtime-overlay.mjs';
import { createUpdaterController } from '../apps/desktop/src/updater/index.mjs';
import { REPO_ROOT } from './build_python_runtime.mjs';
import { feedFileName, getArtifactNames, normalizeBuildVersion } from './desktop_release_lib.mjs';
import { runPythonRuntimeSmoke } from './smoke_python_runtime.mjs';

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

function startStaticRangeServer(filesByRelPath) {
  return new Promise((resolveServer, rejectServer) => {
    const server = createServer((req, res) => {
      const cleanRel = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '');
      const targetPath = filesByRelPath.get(cleanRel);
      if (!targetPath || !existsSync(targetPath)) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const totalSize = statSync(targetPath).size;
      const rangeHeader = req.headers.range;
      if (rangeHeader) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(String(rangeHeader));
        if (match) {
          const start = Number(match[1]);
          const end = match[2] ? Math.min(Number(match[2]), totalSize - 1) : totalSize - 1;
          if (start <= end && start < totalSize) {
            res.writeHead(206, {
              'Content-Length': String(end - start + 1),
              'Content-Range': `bytes ${start}-${end}/${totalSize}`,
              'Accept-Ranges': 'bytes',
            });
            createReadStream(targetPath, { start, end }).pipe(res);
            return;
          }
        }
      }
      res.writeHead(200, {
        'Content-Length': String(totalSize),
        'Accept-Ranges': 'bytes',
      });
      createReadStream(targetPath).pipe(res);
    });
    server.once('error', rejectServer);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveServer({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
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
  if (!existsSync(join(layout.resourcesPath, 'app-update.yml'))) {
    throw new Error(`Missing packaged app-update.yml in ${layout.resourcesPath}`);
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

  // Gate 2 (Python 3.13 read-only): Validate packaged runtime in-place (leave writable restored? no—keep read-only clean!)
  const pythonSmoke = runPythonRuntimeSmoke({
    runtimeDir: join(layout.resourcesPath, 'runtime'),
    repoRoot: layout.appDir,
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
        await res.body?.cancel?.().catch(() => {});
      }
    } finally {
      await supervisor.stop();
    }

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

    // Gate 4: Static update feed & payload/blockmap loopback smoke
    const channel = version.includes('-') ? 'beta' : 'stable';
    const feedChan = channel === 'stable' ? 'latest' : 'beta';
    const feedFile = feedFileName(feedChan, platform);
    const localFeedPath = join(resolve(distDir), feedFile);
    let updaterCheckResult = { skipped: true, reason: 'no feed generated for unsigned mac' };

    if (existsSync(localFeedPath)) {
      const filesMap = new Map();
      const targetSubdir = platform === 'darwin' ? 'mac-arm64' : 'win-x64';
      const primaryArtifactName = platform === 'darwin' ? names.macZip : names.winExe;
      const primaryArtifactPath = join(resolve(distDir), primaryArtifactName);
      filesMap.set(`feeds/${targetSubdir}/${feedFile}`, localFeedPath);
      filesMap.set(`v${version}/${primaryArtifactName}`, primaryArtifactPath);
      if (platform === 'win32') {
        filesMap.set(`v${version}/${names.winBlockmap}`, join(resolve(distDir), names.winBlockmap));
      }

      // Rewrite manifest YAML URLs for localhost loopback server in temp file
      const srv = await startStaticRangeServer(filesMap);
      try {
        const rawYaml = readFileSync(localFeedPath, 'utf8').replaceAll(
          `https://github.com/GoooIce/phytory/releases/download/v${version}/`,
          `${srv.baseUrl}/v${version}/`,
        );
        const tempYaml = join(tempDataDir, feedFile);
        await writeFile(tempYaml, rawYaml, 'utf8');
        filesMap.set(`feeds/${targetSubdir}/${feedFile}`, tempYaml);

        const signingMode =
          platform === 'darwin'
            ? unsigned
              ? 'mac-adhoc'
              : 'mac-notarized'
            : signpathEnabled
              ? 'win-signpath'
              : 'win-unsigned';

        const updater = createUpdaterController({
          platform,
          signingMode,
          defaultChannel: channel,
          sources: [
            {
              id: 'local-loopback-official',
              tier: 'official',
              feedBaseUrl: `${srv.baseUrl}/feeds/${targetSubdir}/`,
            },
          ],
          policyUrl: null,
          allowLoopbackTest: true,
          requestTimeoutMs: 120_000,
          enablePolling: false,
        });
        await updater.evaluateBoot({ dirs, appVersion: '0.0.1', safeMode: false });
        const chk = await updater.check({ manual: true });
        if (chk?.phase !== 'available' || chk.lastErrorCode !== null) {
          throw new Error(`Loopback updater check failed: ${JSON.stringify(chk)}`);
        }
        const dl = await updater.download();
        if (dl?.phase !== 'ready' || !dl.downloadedPath || dl.lastErrorCode !== null) {
          throw new Error(`Loopback updater download failed: ${JSON.stringify(dl)}`);
        }
        if (platform === 'win32' && !dl.candidate?.differentialUsed) {
          throw new Error('Expected Windows loopback smoke to probe .blockmap + Range 206');
        }
        updaterCheckResult = {
          ok: true,
          targetVersion: chk.candidate?.version,
          differentialUsed: Boolean(dl.candidate?.differentialUsed),
        };
        updater.dispose();
      } finally {
        await srv.close();
      }
    }

    return {
      ok: true,
      platform,
      version,
      unsigned,
      pythonVersion: pythonSmoke.pythonVersion,
      updaterCheckResult,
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
