#!/usr/bin/env node
/**
 * Desktop packager for Phytory (#335 D8 / ADR 0043).
 *
 * Modes:
 *   - mac-all: builds macOS arm64 .app (`electron-builder --dir`), runs afterPack app-update.yml
 *              and codesign verification, notarizes & staples .app + ULMO .dmg, emits .zip/.dmg/<channel>-mac.yml.
 *              With PHYTORY_UNSIGNED=1, skips notarization/.zip and emits `-unsigned.dmg` only.
 *   - win-dir: builds `win-unpacked/` (`electron-builder --dir`, signAndEditExecutable=false),
 *              emits `win-core-pe-manifest.json` (<10 core PEs for SignPath).
 *   - win-nsis-prepackaged: seals signed/unsigned `win-unpacked/` into `Phytory-<ver>-win-x64-setup[-unsigned].exe`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from './build_python_runtime.mjs';
import {
  computeFileHashes,
  feedFileName,
  getArtifactNames,
  normalizeBuildVersion,
  renderAppUpdateYml,
  renderGenericUpdateFeed,
} from './desktop_release_lib.mjs';

const require = createRequire(join(REPO_ROOT, 'apps', 'desktop', 'package.json'));

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { stdio: 'inherit', ...opts });
}

function getBuildPaths({ unsigned = false } = {}) {
  const buildRoot = join(REPO_ROOT, '.build');
  return {
    buildRoot,
    appStageDir: join(buildRoot, 'app-stage'),
    dshStageDir: join(buildRoot, 'dsh-runtime'),
    pyRuntimeDir: join(buildRoot, 'runtime'),
    outputDir: join(buildRoot, unsigned ? 'dist-unsigned' : 'dist'),
  };
}

function createElectronBuilderConfig({
  mode,
  version,
  channel,
  signingMode,
  unsigned,
  identity,
  paths,
  prepackagedDir,
}) {
  const isMac = mode === 'mac-all';
  const isPrepackagedNsis = mode === 'win-nsis-prepackaged';
  const suffix = unsigned ? '-unsigned' : '';
  const electronPkgPath = join(REPO_ROOT, 'apps', 'desktop', 'node_modules', 'electron', 'package.json');
  const electronVersion = JSON.parse(readFileSync(electronPkgPath, 'utf8')).version;
  const electronDist = join(REPO_ROOT, 'apps', 'desktop', 'node_modules', 'electron', 'dist');
  const ebMacIdentity = unsigned
    ? '-'
    : String(identity || '').replace(/^Developer ID Application:\s*/i, '').trim();
  return {
    appId: 'org.phytory.desktop',
    productName: 'Phytory',
    electronVersion,
    ...(existsSync(electronDist) ? { electronDist } : {}),
    npmRebuild: false,
    artifactName: `Phytory-\${version}-\${os}-\${arch}${suffix}.\${ext}`,
    directories: {
      app: isPrepackagedNsis ? join(prepackagedDir, 'resources', 'app') : paths.appStageDir,
      output: paths.outputDir,
    },
    asar: false,
    files: ['**/*', '**/node_modules/**/*'],
    beforeBuild: async () => false,
    ...(isPrepackagedNsis
      ? {}
      : {
          extraResources: [
            { from: paths.pyRuntimeDir, to: 'runtime', filter: ['**/*'] },
            { from: paths.dshStageDir, to: 'dsh', filter: ['**/*'] },
            { from: join(paths.dshStageDir, 'node_modules'), to: 'dsh/node_modules', filter: ['**/*'] },
          ],
        }),
    electronFuses: {
      runAsNode: true,
    },
    mac: {
      icon: join(REPO_ROOT, 'packaging', 'icons', 'icon.png'),
      category: 'public.app-category.developer-tools',
      target: ['dir'],
      identity: ebMacIdentity,
      hardenedRuntime: true,
      gatekeeperAssess: false,
      entitlements: join(REPO_ROOT, 'packaging', 'macos', 'entitlements.mac.plist'),
      entitlementsInherit: join(REPO_ROOT, 'packaging', 'macos', 'entitlements.mac.plist'),
      signIgnore: [
        '/Contents/Resources/runtime/python(?:/|$)',
        '/Contents/Resources/dsh(?:/|$)',
        '\\.pak$',
      ],
      notarize: false,
      extendInfo: {
        CFBundleLocalizations: ['en', 'zh_CN'],
      },
    },
    win: {
      icon: join(REPO_ROOT, 'packaging', 'icons', 'icon.ico'),
      target: mode === 'win-nsis-prepackaged' ? ['nsis'] : ['dir'],
      signAndEditExecutable: false,
      verifyUpdateCodeSignature: signingMode === 'win-signpath',
    },
    nsis: {
      artifactName: `Phytory-\${version}-win-x64-setup${suffix}.\${ext}`,
      oneClick: false,
      allowToChangeInstallationDirectory: true,
      perMachine: false,
      deleteAppDataOnUninstall: false,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
    },
    afterPack: async (context) => {
      const resourcesDir = context.packager.getResourcesDir(context.appOutDir);
      const yml = renderAppUpdateYml({
        platform: isMac ? 'darwin' : 'win32',
        channel,
        signingMode,
      });
      writeFileSync(join(resourcesDir, 'app-update.yml'), yml, 'utf8');
    },
    afterSign: async (context) => {
      if (context.electronPlatformName !== 'darwin') return;
      const appPath = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
      const appUpdatePath = join(appPath, 'Contents', 'Resources', 'app-update.yml');
      if (!existsSync(appUpdatePath)) {
        throw new Error(`Missing sealed app-update.yml at ${appUpdatePath}`);
      }
      run('codesign', ['--verify', '--deep', '--strict', appPath]);
    },
  };
}

function notarizeArtifact({
  artifactPath,
  notaryKeyPath,
  keyId,
  issuerId,
  timeout = process.env.APPLE_NOTARY_TIMEOUT || '120m',
}) {
  const stdout = execFileSync(
    'xcrun',
    [
      'notarytool',
      'submit',
      artifactPath,
      '--key',
      notaryKeyPath,
      '--key-id',
      keyId,
      '--issuer',
      issuerId,
      '--wait',
      '--timeout',
      timeout,
      '--output-format',
      'json',
    ],
    { encoding: 'utf8' },
  );
  const result = JSON.parse(stdout.trim());
  console.log(`[package-desktop] notary result id=${result.id} status=${result.status}`);
  if (result.status !== 'Accepted') {
    try {
      run('xcrun', [
        'notarytool',
        'log',
        result.id,
        '--key',
        notaryKeyPath,
        '--key-id',
        keyId,
        '--issuer',
        issuerId,
      ]);
    } catch {
      /* ignore log fetch failures */
    }
    throw new Error(`Apple notarization failed: status=${result.status} id=${result.id}`);
  }
  return result;
}

async function stapleArtifact(artifactPath, { retries = 1, retryDelayMs = 5000 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      run('xcrun', ['stapler', 'staple', artifactPath]);
      run('xcrun', ['stapler', 'validate', artifactPath]);
      return;
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        await delay(retryDelayMs);
      }
    }
  }
  throw lastError;
}

function createUlmoDmg({ appPath, dmgPath, volumeName }) {
  const stageDir = mkdtempSync(join(REPO_ROOT, '.build', 'dmg-stage-'));
  try {
    run('ditto', [appPath, join(stageDir, basename(appPath))]);
    symlinkSync('/Applications', join(stageDir, 'Applications'));
    rmSync(dmgPath, { force: true });
    run('hdiutil', [
      'create',
      '-volname',
      volumeName,
      '-srcfolder',
      stageDir,
      '-ov',
      '-format',
      'ULMO',
      dmgPath,
    ]);
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}

export async function packageDesktop({
  mode,
  version = normalizeBuildVersion(process.env.PHYTORY_BUILD_VERSION || process.env.GITHUB_REF_NAME),
  unsigned = process.env.PHYTORY_UNSIGNED === '1',
  signpathEnabled = process.env.SIGNPATH_ENABLED === 'true',
  identity = process.env.MACOS_SIGN_IDENTITY || '-',
  notaryKeyPath = process.env.APPLE_API_KEY_PATH || '',
  notaryKeyId = process.env.APPLE_API_KEY_ID || '',
  notaryIssuerId = process.env.APPLE_API_ISSUER_ID || '',
} = {}) {
  process.chdir(REPO_ROOT);
  require('graceful-fs').gracefulify(require('node:fs'));
  const { build, Platform } = require('electron-builder');
  const paths = getBuildPaths({ unsigned });
  mkdirSync(paths.outputDir, { recursive: true });

  const channel = version.includes('-') ? 'beta' : 'stable';
  const tag = `v${version}`;
  const isMac = mode === 'mac-all';
  const signingMode = isMac
    ? unsigned
      ? 'mac-adhoc'
      : 'mac-notarized'
    : signpathEnabled
      ? 'win-signpath'
      : 'win-unsigned';

  const pkgMetaPath =
    mode === 'win-nsis-prepackaged'
      ? join(paths.outputDir, 'win-unpacked', 'resources', 'app', 'package.json')
      : join(paths.appStageDir, 'package.json');
  const pkgMeta = JSON.parse(readFileSync(pkgMetaPath, 'utf8'));
  if (pkgMeta.version !== version) {
    throw new Error(`Staged app version mismatch: expected ${version}, got ${pkgMeta.version}`);
  }

  if (mode === 'win-dir') {
    const config = createElectronBuilderConfig({
      mode,
      version,
      channel,
      signingMode,
      unsigned,
      identity,
      paths,
    });
    await build({
      targets: Platform.WINDOWS.createTarget('dir'),
      publish: 'never',
      config,
    });
    const unpackedDir = join(paths.outputDir, 'win-unpacked');
    const coreRelPaths = [
      'Phytory.exe',
      'resources/runtime/python/python.exe',
      'resources/runtime/python/python313.dll',
      'resources/runtime/python/python3.dll',
    ].filter((rel) => existsSync(join(unpackedDir, rel)));
    if (coreRelPaths.length === 0 || coreRelPaths.length >= 10) {
      throw new Error(`Unexpected Windows core PE count (${coreRelPaths.length}): must be 1..9`);
    }
    const manifestPath = join(paths.outputDir, 'win-core-pe-manifest.json');
    writeFileSync(
      manifestPath,
      `${JSON.stringify({ version, signingMode, coreRelPaths }, null, 2)}\n`,
      'utf8',
    );
    return { mode, outputDir: paths.outputDir, unpackedDir, manifestPath, coreRelPaths };
  }

  if (mode === 'win-nsis-prepackaged') {
    const unpackedDir = join(paths.outputDir, 'win-unpacked');
    if (!existsSync(unpackedDir)) {
      throw new Error(`Prepackaged win-unpacked missing at ${unpackedDir}`);
    }
    const config = createElectronBuilderConfig({
      mode,
      version,
      channel,
      signingMode,
      unsigned,
      identity,
      paths,
      prepackagedDir: unpackedDir,
    });
    await build({
      targets: Platform.WINDOWS.createTarget('nsis'),
      publish: 'never',
      config,
      prepackaged: unpackedDir,
    });
    const names = getArtifactNames(version, { unsigned });
    const exePath = join(paths.outputDir, names.winExe);
    if (!existsSync(exePath)) {
      throw new Error(`Expected NSIS installer not produced at ${exePath}`);
    }
    return { mode, outputDir: paths.outputDir, exePath };
  }

  if (mode === 'mac-all') {
    if (!unsigned) {
      if (!identity || identity === '-') {
        throw new Error('MACOS_SIGN_IDENTITY is required for signed macOS build');
      }
      if (!notaryKeyPath || !notaryKeyId || !notaryIssuerId) {
        throw new Error('APPLE_API_KEY_PATH, APPLE_API_KEY_ID, and APPLE_API_ISSUER_ID are required for notarization');
      }
    }

    const config = createElectronBuilderConfig({
      mode,
      version,
      channel,
      signingMode,
      unsigned,
      identity,
      paths,
    });
    await build({
      targets: Platform.MAC.createTarget('dir', require('electron-builder').Arch.arm64),
      publish: 'never',
      config,
    });

    const appPath = join(paths.outputDir, 'mac-arm64', 'Phytory.app');
    if (!existsSync(appPath)) {
      throw new Error(`Expected Phytory.app not found at ${appPath}`);
    }

    const names = getArtifactNames(version, { unsigned });
    const dmgPath = join(paths.outputDir, names.macDmg);
    const zipPath = join(paths.outputDir, names.macZip);

    if (unsigned) {
      createUlmoDmg({ appPath, dmgPath, volumeName: `Phytory ${version}` });
      return { mode, unsigned: true, outputDir: paths.outputDir, appPath, dmgPath };
    }

    // Single-pass notarization on signed ULMO .dmg (recursively notarizes inner Phytory.app),
    // then staple .dmg and inner .app and pack Squirrel.Mac update .zip from the stapled .app.
    createUlmoDmg({ appPath, dmgPath, volumeName: `Phytory ${version}` });
    run('codesign', ['--force', '--timestamp', '--sign', identity, dmgPath]);
    notarizeArtifact({
      artifactPath: dmgPath,
      notaryKeyPath,
      keyId: notaryKeyId,
      issuerId: notaryIssuerId,
    });
    await stapleArtifact(dmgPath);
    await stapleArtifact(appPath, { retries: 3, retryDelayMs: 5000 });

    rmSync(zipPath, { force: true });
    run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', appPath, zipPath]);

    // Gatekeeper + strict signature verification
    run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath]);
    run('spctl', ['-a', '-vv', '--type', 'execute', appPath]);
    run('spctl', ['-a', '-vv', '--type', 'open', '--context', 'context:primary-signature', dmgPath]);

    const zipHashes = computeFileHashes(zipPath);
    const dmgHashes = computeFileHashes(dmgPath);
    const macFeedName = feedFileName(channel === 'stable' ? 'latest' : 'beta', 'darwin');
    const feedYaml = renderGenericUpdateFeed({
      tag,
      version,
      files: [
        { path: zipPath, sha512: zipHashes.sha512, size: zipHashes.size },
        { path: dmgPath, sha512: dmgHashes.sha512, size: dmgHashes.size },
      ],
    });
    const feedPath = join(paths.outputDir, macFeedName);
    writeFileSync(feedPath, feedYaml, 'utf8');

    return { mode, unsigned: false, outputDir: paths.outputDir, appPath, zipPath, dmgPath, feedPath };
  }

  throw new Error(`Unknown packaging mode: ${mode}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let mode = '';
  let version;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--mode') mode = args[++i];
    else if (args[i] === '--version') version = normalizeBuildVersion(args[++i]);
  }
  if (!mode) {
    console.error('Usage: package_desktop.mjs --mode <mac-all|win-dir|win-nsis-prepackaged> [--version <ver>]');
    process.exit(1);
  }
  packageDesktop({ mode, ...(version ? { version } : {}) })
    .then((res) => {
      console.log(`[package-desktop] done mode=${res.mode} output=${res.outputDir}`);
    })
    .catch((err) => {
      console.error(`[package-desktop] failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
      process.exit(1);
    });
}
