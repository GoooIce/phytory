import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildReleaseManifest,
  computeFileHashes,
  normalizeBuildVersion,
  renderSha256Sums,
  getArtifactNames,
  parseReleaseTag,
  REPO_ROOT,
} from './desktop_release_lib.mjs';

test('parseReleaseTag resolves stable vs beta tags and rejects invalid formats', () => {
  assert.deepEqual(parseReleaseTag('v0.1.0'), {
    tag: 'v0.1.0',
    version: '0.1.0',
    channel: 'stable',
    prerelease: false,
  });
  assert.deepEqual(parseReleaseTag('v0.1.0-beta.1'), {
    tag: 'v0.1.0-beta.1',
    version: '0.1.0-beta.1',
    channel: 'beta',
    prerelease: true,
  });
  assert.throws(() => parseReleaseTag('0.1.0'), /Invalid release tag/);
  assert.throws(() => parseReleaseTag('v0.1.0-alpha.1'), /Invalid release tag/);
});

test('getArtifactNames matches ADR-0007 naming and -unsigned suffix rules', () => {
  assert.deepEqual(getArtifactNames('0.1.0-beta.1', { unsigned: false }), {
    macZip: 'Phytory-0.1.0-beta.1-mac-arm64.zip',
    macDmg: 'Phytory-0.1.0-beta.1-mac-arm64.dmg',
    winExe: 'Phytory-0.1.0-beta.1-win-x64-setup.exe',
  });
  assert.equal(
    getArtifactNames('0.1.0-beta.1', { unsigned: true }).macDmg,
    'Phytory-0.1.0-beta.1-mac-arm64-unsigned.dmg',
  );
});

test('normalizeBuildVersion accepts tags, versions, and local package metadata', () => {
  assert.equal(normalizeBuildVersion(' v0.2.0-rc.1 '), '0.2.0-rc.1');
  assert.equal(normalizeBuildVersion('0.2.0'), '0.2.0');
  assert.equal(normalizeBuildVersion(), JSON.parse(readFileSync(join(REPO_ROOT, 'apps/desktop/package.json'), 'utf8')).version);
  assert.equal(parseReleaseTag('v0.2.0-rc.1').prerelease, true);
  assert.equal(parseReleaseTag('v0.2.0-rc.1').version, '0.2.0-rc.1');
});

test('final artifact bytes drive SHA256SUMS and the signed or unsigned build manifest', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'Phytory-0.2.0-win-x64-setup.exe');
  writeFileSync(path, 'pre-signing fixture');
  const before = computeFileHashes(path);
  // Replace the pre-signing bytes as the signing stage does. "abc" has known SHA vectors.
  writeFileSync(path, 'abc');
  const hashes = computeFileHashes(path);
  const sha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const sha512 = Buffer.from('ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f', 'hex').toString('base64');
  assert.deepEqual(hashes, { size: 3, sha256, sha512 });
  assert.notEqual(hashes.sha256, before.sha256);
  const artifacts = [{ path, platform: 'win32-x64', ...hashes }];
  assert.equal(renderSha256Sums(artifacts), `${sha256}  Phytory-0.2.0-win-x64-setup.exe\n`);
  assert.equal(renderSha256Sums([{ fileName: 'mac/Phytory.dmg', sha256 }]), `${sha256}  Phytory.dmg\n`);
  for (const signingModeWin of ['win-signpath', 'win-unsigned']) {
    const manifest = buildReleaseManifest({
      tag: 'v0.2.0', version: '0.2.0', channel: 'stable', commit: 'release-commit',
      signingModeWin, signingModeMac: 'mac-notarized', artifacts,
      standaloneTag: '20261101', pythonVersion: '3.13.18',
    });
    assert.deepEqual(manifest.artifacts, [{ name: 'Phytory-0.2.0-win-x64-setup.exe', platform: 'win32-x64', size: 3, sha256, sha512 }]);
    assert.deepEqual(manifest.signing, { mac: 'mac-notarized', win: signingModeWin });
    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.repository, 'GoooIce/phytory');
    assert.equal(manifest.tag, 'v0.2.0');
    assert.equal(manifest.version, '0.2.0');
    assert.equal(manifest.channel, 'stable');
    assert.equal(manifest.commit, 'release-commit');
    assert.deepEqual(manifest.toolchain, { standaloneTag: '20261101', pythonVersion: '3.13.18' });
    assert.ok(Number.isFinite(Date.parse(manifest.builtAt)));
    assert.equal(JSON.stringify(manifest).includes(dir), false);
  }
});
