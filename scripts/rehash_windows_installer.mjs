#!/usr/bin/env node
/**
 * Re-generates Windows NSIS `.exe.blockmap` and `<channel>.yml` from the final
 * (SignPath-signed or unsigned) installer, and runs Authenticode verification
 * when `SIGNPATH_ENABLED=true` (#335 Stage 4 / ADR 0043).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from './build_python_runtime.mjs';
import {
  computeFileHashes,
  feedFileName,
  getArtifactNames,
  normalizeBuildVersion,
  renderGenericUpdateFeed,
} from './desktop_release_lib.mjs';

const require = createRequire(join(REPO_ROOT, 'apps', 'desktop', 'package.json'));

export async function rehashWindowsInstaller({
  distDir = join(REPO_ROOT, '.build', process.env.PHYTORY_UNSIGNED === '1' ? 'dist-unsigned' : 'dist'),
  version = normalizeBuildVersion(process.env.PHYTORY_BUILD_VERSION || process.env.GITHUB_REF_NAME),
  unsigned = process.env.PHYTORY_UNSIGNED === '1',
  signpathEnabled = process.env.SIGNPATH_ENABLED === 'true',
} = {}) {
  const resolvedDist = resolve(distDir);
  const channel = version.includes('-') ? 'beta' : 'stable';
  const tag = `v${version}`;
  const names = getArtifactNames(version, { unsigned });
  const exePath = join(resolvedDist, names.winExe);
  const blockmapPath = join(resolvedDist, names.winBlockmap);

  if (!existsSync(exePath)) {
    throw new Error(`Windows installer not found: ${exePath}`);
  }

  const { buildBlockMap } = require('app-builder-lib/out/targets/blockmap/blockmap');
  const parsedBm = await buildBlockMap(exePath, 'gzip', blockmapPath);

  if (!existsSync(blockmapPath)) {
    throw new Error(`app-builder did not produce blockmap at ${blockmapPath}`);
  }

  const exeHashes = computeFileHashes(exePath);
  const bmHashes = computeFileHashes(blockmapPath);
  const effectiveSha512 = parsedBm?.sha512 || exeHashes.sha512;
  const effectiveSize = Number.isFinite(parsedBm?.size) ? parsedBm.size : exeHashes.size;
  if (effectiveSha512 !== exeHashes.sha512 || effectiveSize !== exeHashes.size) {
    throw new Error('Blockmap metadata mismatch against final installer bytes');
  }

  const unpackedUpdateYml = join(resolvedDist, 'win-unpacked', 'resources', 'app-update.yml');
  if (!existsSync(unpackedUpdateYml)) {
    throw new Error(`Missing win-unpacked/resources/app-update.yml at ${unpackedUpdateYml}`);
  }
  const updateYmlText = readFileSync(unpackedUpdateYml, 'utf8');
  if (signpathEnabled && !updateYmlText.includes('SignPath Foundation')) {
    throw new Error('SIGNPATH_ENABLED=true requires publisherName: SignPath Foundation in app-update.yml');
  }
  if (!signpathEnabled && updateYmlText.includes('publisherName')) {
    throw new Error('win-unsigned mode must NOT write publisherName into app-update.yml');
  }

  if (signpathEnabled && process.platform === 'win32') {
    const psCmd = `
      $sig = Get-AuthenticodeSignature -LiteralPath '${exePath.replace(/'/g, "''")}';
      if ($sig.Status -ne 'Valid') { throw "Invalid signature status: $($sig.Status)" }
      if ($sig.SignerCertificate.Subject -notmatch 'SignPath Foundation') { throw "Unexpected signer: $($sig.SignerCertificate.Subject)" }
      Write-Output "Authenticode OK: $($sig.SignerCertificate.Subject)"
    `;
    execFileSync('powershell.exe', ['-NoProfile', '-Command', psCmd], { stdio: 'inherit' });
  }

  const feedName = feedFileName(channel === 'stable' ? 'latest' : 'beta', 'win32');
  const feedYaml = renderGenericUpdateFeed({
    tag,
    version,
    files: [
      {
        path: exePath,
        sha512: exeHashes.sha512,
        size: exeHashes.size,
        blockMapSize: bmHashes.size,
      },
    ],
  });
  const feedPath = join(resolvedDist, feedName);
  writeFileSync(feedPath, feedYaml, 'utf8');

  return {
    ok: true,
    exePath,
    blockmapPath,
    feedPath,
    sha512: exeHashes.sha512,
    size: exeHashes.size,
    blockMapSize: bmHashes.size,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  rehashWindowsInstaller()
    .then((res) => {
      console.log(
        `[rehash-win] exe=${res.exePath} size=${res.size} blockMapSize=${res.blockMapSize} feed=${res.feedPath}`,
      );
    })
    .catch((err) => {
      console.error(`[rehash-win] failed: ${err instanceof Error ? err.stack || err.message : String(err)}`);
      process.exit(1);
    });
}
