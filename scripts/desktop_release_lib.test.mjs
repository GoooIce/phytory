import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveManagedFormaRuntime } from '../apps/desktop/src/forma-runtime.mjs';
import { buildFormaRuntimeManifest } from './build_forma_runtime.mjs';
import { setTreeReadOnly, setTreeWritable, sha256File } from './build_python_runtime.mjs';
import {
  buildReleaseManifest,
  classifyReleaseArtifactPlatform,
  computeFileHashes,
  normalizeBuildVersion,
  rehashRuntimeManifests,
  rehashSingleRuntimeManifest,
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

test('classifyReleaseArtifactPlatform classifies Forma corresponding source archive as source and rejects unknown artifacts', () => {
  assert.equal(classifyReleaseArtifactPlatform('forma-v0.4.6-source.tar.gz'), 'source');
  assert.equal(classifyReleaseArtifactPlatform('/tmp/assets/forma-v0.4.6-source.tar.gz'), 'source');
  assert.equal(classifyReleaseArtifactPlatform('example-source.zip'), 'source');
  assert.equal(classifyReleaseArtifactPlatform('Phytory-0.2.0-mac-arm64.dmg'), 'darwin-arm64');
  assert.equal(classifyReleaseArtifactPlatform('Phytory-0.2.0-mac-arm64-unsigned.dmg'), 'darwin-arm64');
  assert.equal(classifyReleaseArtifactPlatform('Phytory-0.2.0-mac-arm64.zip'), 'darwin-arm64');
  assert.equal(classifyReleaseArtifactPlatform('Phytory-0.2.0-win-x64-setup.exe'), 'win32-x64');
  assert.equal(classifyReleaseArtifactPlatform('Phytory-0.2.0-win-x64-setup-unsigned.exe'), 'win32-x64');
  assert.throws(() => classifyReleaseArtifactPlatform('unknown-blob.bin'), /Unable to classify/i);
});

test('buildReleaseManifest records Forma toolchain metadata and source archive platform without breaking legacy callers', () => {
  const manifest = buildReleaseManifest({
    tag: 'v0.3.0',
    version: '0.3.0',
    channel: 'stable',
    commit: 'abc123',
    signingModeMac: 'mac-notarized',
    signingModeWin: 'win-signpath',
    standaloneTag: '20261101',
    pythonVersion: '3.13.18',
    formaVersion: '0.4.6',
    formaTag: 'v0.4.6',
    formaCommit: '8d9642ae39773206580db5689ce049fe3597339b',
    formaLicense: 'GPL-3.0-or-later',
    formaSourceArchive: 'forma-v0.4.6-source.tar.gz',
    artifacts: [
      {
        fileName: 'forma-v0.4.6-source.tar.gz',
        platform: classifyReleaseArtifactPlatform('forma-v0.4.6-source.tar.gz'),
        size: 1234,
        sha256: '30a4965a023214efc23f0b95497d6bcf5dcf02f41d74efc0b64fe62e69bf39ad',
        sha512: 'ZmFrZQ==',
      },
    ],
  });

  assert.deepEqual(manifest.toolchain, {
    standaloneTag: '20261101',
    pythonVersion: '3.13.18',
    formaVersion: '0.4.6',
    formaTag: 'v0.4.6',
    formaCommit: '8d9642ae39773206580db5689ce049fe3597339b',
    formaLicense: 'GPL-3.0-or-later',
    formaSourceArchive: 'forma-v0.4.6-source.tar.gz',
  });
  assert.equal(manifest.artifacts[0].name, 'forma-v0.4.6-source.tar.gz');
  assert.equal(manifest.artifacts[0].platform, 'source');
});

test('rehashRuntimeManifests updates both python and read-only forma runtime.json digests after core PE signing', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-rehash-'));
  t.after(() => {
    setTreeWritable(root);
    rmSync(root, { recursive: true, force: true });
  });

  const runtimeDir = join(root, 'runtime');
  const pyRoot = join(runtimeDir, 'python');
  const formaRoot = join(runtimeDir, 'forma');
  mkdirSync(pyRoot, { recursive: true });
  mkdirSync(formaRoot, { recursive: true });

  const pyExe = join(pyRoot, 'python.exe');
  writeFileSync(pyExe, 'pre-signed-python');
  writeFileSync(
    join(pyRoot, 'runtime.json'),
    JSON.stringify({ schemaVersion: 1, files: { 'python.exe': sha256File(pyExe) } }, null, 2),
  );

  const formaExe = join(formaRoot, 'forma.exe');
  writeFileSync(formaExe, 'MZ-pre-signed-forma');
  writeFileSync(join(formaRoot, 'LICENSE'), 'GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n', 'utf8');
  const formaManifest = buildFormaRuntimeManifest({
    formaRoot,
    target: 'win32-x64',
    version: '0.4.6',
    tag: 'v0.4.6',
    commit: '8d9642ae39773206580db5689ce049fe3597339b',
    license: 'GPL-3.0-or-later',
    distributionBoundary: 'aggregate-standalone-binary',
    executable: 'forma.exe',
    coreIntegrityFiles: ['forma.exe', 'LICENSE'],
    machOCount: 0,
    fatCount: 0,
  });
  writeFileSync(join(formaRoot, 'runtime.json'), `${JSON.stringify(formaManifest, null, 2)}\n`, 'utf8');

  // Simulate SignPath overlay replacing python.exe & forma.exe, with forma locked read-only
  writeFileSync(pyExe, 'post-signpath-python');
  writeFileSync(formaExe, 'MZ-post-signpath-forma');
  setTreeReadOnly(formaRoot);

  const summary = rehashRuntimeManifests(runtimeDir);
  assert.deepEqual(summary.map((s) => s.subdir), ['python', 'forma']);

  const updatedPy = JSON.parse(readFileSync(join(pyRoot, 'runtime.json'), 'utf8'));
  const updatedForma = JSON.parse(readFileSync(join(formaRoot, 'runtime.json'), 'utf8'));
  assert.equal(updatedPy.files['python.exe'], sha256File(pyExe));
  assert.ok(Number.isFinite(Date.parse(updatedPy.codesignedAt)));
  assert.equal(updatedForma.files['forma.exe'], sha256File(formaExe));
  assert.ok(Number.isFinite(Date.parse(updatedForma.codesignedAt)));

  if (process.platform !== 'win32') {
    assert.equal(statSync(formaRoot).mode & 0o222, 0, 'read-only forma tree should be restored read-only');
  }

  const verified = resolveManagedFormaRuntime({
    runtimeDir,
    allowDevFallback: false,
    verifyChecksums: true,
    platform: 'win32',
  });
  assert.equal(verified.available, true);
  assert.equal(verified.mode, 'bundled');

  // Direct rehashSingleRuntimeManifest returns null when manifest is absent
  assert.equal(rehashSingleRuntimeManifest(join(root, 'missing-runtime')), null);
});
