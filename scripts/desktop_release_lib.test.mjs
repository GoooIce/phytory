import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseGenericFeedYaml } from '../apps/desktop/src/updater/state-machine.mjs';
import {
  getArtifactNames,
  parseReleaseTag,
  renderAppUpdateYml,
  renderGenericUpdateFeed,
  REPO_ROOT,
  validatePolicyPayload,
} from './desktop_release_lib.mjs';

test('parseReleaseTag resolves stable vs beta tags and rejects invalid formats', () => {
  assert.deepEqual(parseReleaseTag('v0.1.0'), {
    tag: 'v0.1.0',
    version: '0.1.0',
    channel: 'stable',
    feedChannel: 'latest',
    prerelease: false,
  });
  assert.deepEqual(parseReleaseTag('v0.1.0-beta.1'), {
    tag: 'v0.1.0-beta.1',
    version: '0.1.0-beta.1',
    channel: 'beta',
    feedChannel: 'beta',
    prerelease: true,
  });
  assert.throws(() => parseReleaseTag('0.1.0'), /Invalid release tag/);
  assert.throws(() => parseReleaseTag('v0.1.0-alpha.1'), /Invalid release tag/);
});

test('getArtifactNames matches ADR 0043 naming and -unsigned suffix rules', () => {
  assert.deepEqual(getArtifactNames('0.1.0-beta.1', { unsigned: false }), {
    macZip: 'Phytory-0.1.0-beta.1-mac-arm64.zip',
    macDmg: 'Phytory-0.1.0-beta.1-mac-arm64.dmg',
    winExe: 'Phytory-0.1.0-beta.1-win-x64-setup.exe',
    winBlockmap: 'Phytory-0.1.0-beta.1-win-x64-setup.exe.blockmap',
  });
  assert.equal(
    getArtifactNames('0.1.0-beta.1', { unsigned: true }).macDmg,
    'Phytory-0.1.0-beta.1-mac-arm64-unsigned.dmg',
  );
});

test('renderAppUpdateYml omits publisherName when win-unsigned and includes SignPath Foundation only when win-signpath', () => {
  const unsignedWin = renderAppUpdateYml({ platform: 'win32', channel: 'beta', signingMode: 'win-unsigned' });
  assert.ok(unsignedWin.includes('channel: beta'));
  assert.ok(!unsignedWin.includes('publisherName'));

  const signedWin = renderAppUpdateYml({ platform: 'win32', channel: 'stable', signingMode: 'win-signpath' });
  assert.ok(signedWin.includes('channel: latest'));
  assert.ok(signedWin.includes('SignPath Foundation'));

  const macYml = renderAppUpdateYml({ platform: 'darwin', channel: 'beta', signingMode: 'mac-notarized' });
  assert.ok(macYml.includes('/feeds/mac-arm64/'));
  assert.ok(!macYml.includes('publisherName'));
});

test('renderGenericUpdateFeed emits YAML cleanly parseable by desktop updater parseGenericFeedYaml', () => {
  const fakeSha512 = 'A'.repeat(88);
  const yml = renderGenericUpdateFeed({
    tag: 'v0.1.0-beta.1',
    version: '0.1.0-beta.1',
    files: [
      { path: 'Phytory-0.1.0-beta.1-win-x64-setup.exe', sha512: fakeSha512, size: 123456, blockMapSize: 4096 },
    ],
    releaseDate: '2026-11-29T00:00:00.000Z',
  });
  const parsed = parseGenericFeedYaml(yml);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.manifest.version, '0.1.0-beta.1');
  assert.equal(parsed.manifest.sha512, fakeSha512);
  assert.equal(
    parsed.manifest.files[0].url,
    'https://github.com/GoooIce/phytory/releases/download/v0.1.0-beta.1/Phytory-0.1.0-beta.1-win-x64-setup.exe',
  );
  assert.equal(parsed.manifest.files[0].size, 123456);
});

test('validatePolicyPayload enforces allowedPageOrigins from mirrors.json', () => {
  const mirrors = JSON.parse(readFileSync(join(REPO_ROOT, 'apps', 'desktop', 'config', 'mirrors.json'), 'utf8'));
  const ok = validatePolicyPayload(
    {
      minSupportedVersion: '0.2.0',
      downloadUrl: 'https://github.com/GoooIce/phytory/releases/tag/v0.2.0',
    },
    mirrors.allowedPageOrigins,
  );
  assert.equal(ok.minSupportedVersion, '0.2.0');
  assert.throws(
    () => validatePolicyPayload({ downloadUrl: 'https://evil.example.com/dl' }, mirrors.allowedPageOrigins),
    /not in allowedPageOrigins/,
  );
});
