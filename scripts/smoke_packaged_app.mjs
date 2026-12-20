#!/usr/bin/env node
/**
 * ADR-0007 / ADR-0021 pre-release smoke verification for packaged Phytory desktop builds:
 *   1. Fresh PHYTORY_DATA_DIR isolated boot via DesktopEngineSession (ELECTRON_RUN_AS_NODE=1)
 *      + HTTP 200 checks on workbench bundle, skills catalog (including `/forma`), and canvases API.
 *   2. Packaged read-only CPython 3.13 & Forma CLI runtime smoke (stat_charts + DuckDB db-probe +
 *      0 .pyc writes; Forma eval `.glb`/`.png` magic validation + 0 runtime writes + packaged `run_forma`).
 *   Signed builds also require macOS codesign / spctl / stapler or Windows Authenticode verification.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDesktopEngineSession } from '../apps/desktop/src/desktop-engine-session.mjs';
import {
  PHYTORY_CUA_MACOS_APP_NAME,
  PHYTORY_CUA_MACOS_BUNDLE_ID,
  PHYTORY_CUA_MACOS_DISPLAY_NAME,
} from '../packages/workbench-protocols/src/dsh-runtime-overlay.mjs';
import { REPO_ROOT } from './build_python_runtime.mjs';
import { getArtifactNames, normalizeBuildVersion } from './desktop_release_lib.mjs';
import { parseCodesignIdentifier } from './sign_macos_runtime.mjs';
import {
  runFormaRuntimeSmoke,
  SMOKE_FORMA_SCRIPT,
  validateGlbFile,
  validatePngFile,
} from './smoke_forma_runtime.mjs';
import { runPythonRuntimeSmoke } from './smoke_python_runtime.mjs';

const FORBIDDEN_PACKAGED_BRAND_RE =
  /\b(?:DSH\s+Computer\s+Use|DeepSeek\s+Harness|MiniSkydive)\b|com\.deepseek\.harness\b/i;

function parsePlistStrings(xml) {
  const read = (key) => {
    const match = new RegExp(`<key>${key}<\\/key>\\s*<string>([^<]+)<\\/string>`, 'i').exec(xml);
    return match ? match[1].trim() : null;
  };
  return {
    bundleId: read('CFBundleIdentifier'),
    bundleName: read('CFBundleName'),
    displayName: read('CFBundleDisplayName'),
  };
}

/**
 * Verify every `.app` bundle inside packaged macOS `Phytory.app`:
 *   1. No upstream brand strings (`DSH Computer Use`, `DeepSeek Harness`, `com.deepseek.harness.*`,
 *      `MiniSkydive`) appear in `.app` bundle filenames or `Info.plist` identity fields.
 *   2. Bundled `dsh-cua-macos` helper (when present) is branded `Phytory Computer Use.app`
 *      (`org.phytory.computer-use`).
 *   3. Every `.app` bundle's `codesign -dv` `Identifier` matches `Info.plist`'s `CFBundleIdentifier`
 *      so macOS TCC (`AXIsProcessTrusted` / Screen Recording) matches user grants.
 */
export function verifyPackagedMacAppBrandAndSigning(
  appPath,
  { execFileSyncFn = execFileSync } = {},
) {
  const resolvedApp = resolve(appPath);
  const bundles = [resolvedApp];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.name.endsWith('.app')) {
        bundles.push(full);
      }
      walk(full);
    }
  };
  walk(resolvedApp);

  let verifiedCuaHelper = false;
  const checkedBundles = [];

  for (const bundle of bundles) {
    const name = basename(bundle);
    if (FORBIDDEN_PACKAGED_BRAND_RE.test(name)) {
      throw new Error(`Upstream brand leaked in packaged macOS bundle filename: ${bundle}`);
    }
    const plistPath = join(bundle, 'Contents', 'Info.plist');
    if (!existsSync(plistPath)) continue;

    const meta = parsePlistStrings(readFileSync(plistPath, 'utf8'));
    for (const [field, val] of Object.entries(meta)) {
      if (val && FORBIDDEN_PACKAGED_BRAND_RE.test(val)) {
        throw new Error(`Upstream brand leaked in ${plistPath} (${field}="${val}")`);
      }
    }

    if (bundle === resolvedApp && meta.bundleId !== 'org.phytory.desktop') {
      throw new Error(`Expected top-level CFBundleIdentifier="org.phytory.desktop", got "${String(meta.bundleId)}"`);
    }

    const posixPath = bundle.split('\\').join('/');
    if (posixPath.includes('/@deepseek-ai/dsh-cua-macos/native/bin/')) {
      if (name !== PHYTORY_CUA_MACOS_APP_NAME) {
        throw new Error(`Expected macOS CUA helper bundle "${PHYTORY_CUA_MACOS_APP_NAME}", got "${name}"`);
      }
      if (meta.bundleId !== PHYTORY_CUA_MACOS_BUNDLE_ID) {
        throw new Error(`Expected CUA helper CFBundleIdentifier="${PHYTORY_CUA_MACOS_BUNDLE_ID}", got "${String(meta.bundleId)}"`);
      }
      if (meta.displayName !== PHYTORY_CUA_MACOS_DISPLAY_NAME && meta.bundleName !== PHYTORY_CUA_MACOS_DISPLAY_NAME) {
        throw new Error(`Expected CUA helper display name "${PHYTORY_CUA_MACOS_DISPLAY_NAME}", got "${String(meta.displayName || meta.bundleName)}"`);
      }
      verifiedCuaHelper = true;
    }

    if (meta.bundleId) {
      let rawSig = '';
      try {
        const res = execFileSyncFn('codesign', ['-dv', '--verbose=1', bundle], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        rawSig = typeof res === 'string' ? res : `${res?.stdout ?? ''}\n${res?.stderr ?? ''}`;
      } catch (err) {
        rawSig = `${err?.stdout ?? ''}\n${err?.stderr ?? ''}`;
        if (!parseCodesignIdentifier(rawSig)) {
          throw new Error(`codesign -dv failed for ${bundle}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      // Note: `codesign -dv` writes metadata to stderr; execFileSync returns stdout only unless captured via wrapper/stdio.
      let actualId = parseCodesignIdentifier(rawSig);
      if (!actualId && execFileSyncFn === execFileSync) {
        const merged = execFileSync('/bin/sh', ['-c', 'codesign -dv --verbose=1 "$1" 2>&1', '_', bundle], {
          encoding: 'utf8',
        });
        actualId = parseCodesignIdentifier(merged);
      }
      if (actualId !== meta.bundleId) {
        throw new Error(
          `Packaged bundle codesign Identifier mismatch for ${bundle}: Info.plist="${meta.bundleId}", codesign="${actualId ?? 'missing'}"`,
        );
      }
    }

    checkedBundles.push({ name, bundleId: meta.bundleId });
  }

  return { checkedBundles, verifiedCuaHelper };
}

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

  // Gate 0 (macOS): Verify brand consistency + codesign Identifier === CFBundleIdentifier parity on all .app bundles
  let macBundleAudit = null;
  if (platform === 'darwin') {
    macBundleAudit = verifyPackagedMacAppBrandAndSigning(layout.appPath);
  }

  // Gate 0b (signed macOS): Verify codesign, Gatekeeper spctl, and stapler on .app & .dmg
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
  });

  try {
    // Gate 1: Boot packaged Electron binary as phytory-desktop-host in fresh PHYTORY_DATA_DIR
    await engine.boot();

    const formaRuntime = engine.getFormaRuntime();
    if (!formaRuntime?.available || formaRuntime.mode !== 'bundled' || !formaRuntime.executable) {
      throw new Error(`Expected bundled Forma runtime in packaged app, got mode=${String(formaRuntime?.mode)}`);
    }

    for (const routePath of [
      '/',
      '/thoughtdag/workbench.mjs',
      '/thoughtdag/api/skills',
      '/thoughtdag/api/cua/status',
      '/api/workbench/canvases',
    ]) {
      const res = await engine.fetchHost(routePath);
      if (res.status !== 200) {
        throw new Error(`Packaged host route ${routePath} returned HTTP ${res.status}`);
      }
      if (routePath === '/thoughtdag/api/skills') {
        const skillsPayload = await res.json();
        assertPackagedSkillsIncludeForma(skillsPayload, { appDir: layout.appDir });
      } else if (routePath === '/thoughtdag/api/cua/status') {
        const cuaStatus = await res.json();
        if (cuaStatus?.available !== false || cuaStatus?.blockSystemInput !== true || cuaStatus?.systemInputWritable !== false) {
          throw new Error(`Unexpected default packaged /thoughtdag/api/cua/status payload: ${JSON.stringify(cuaStatus)}`);
        }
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

    // Gate 3: Verify Confined Workspace Asset Route fails closed without loopback fallthrough
    const handleProtocol = engine.createProtocolHandler();
    const missingAssetRes = await handleProtocol(
      new Request('phytory-app://app/workspace-assets/missing-ws/media/probe.png'),
    );
    if (missingAssetRes.status !== 404) {
      throw new Error(`Expected 404 for unknown workspace confined asset route, got HTTP ${missingAssetRes.status}`);
    }
    await missingAssetRes.body?.cancel?.().catch(() => {});

    return {
      ok: true,
      platform,
      version,
      unsigned,
      pythonVersion: pythonSmoke.pythonVersion,
      formaVersion: formaSmoke.version,
      formaCommit: formaSmoke.commit,
      formaToolArtifacts: packagedFormaTool.exportedPaths,
      ...(macBundleAudit ? { macBundlesVerified: macBundleAudit.checkedBundles.length, verifiedCuaHelper: macBundleAudit.verifiedCuaHelper } : {}),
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
