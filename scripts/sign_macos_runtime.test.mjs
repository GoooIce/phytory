import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { resolveManagedFormaRuntime } from '../apps/desktop/src/forma-runtime.mjs';
import { buildFormaRuntimeManifest } from './build_forma_runtime.mjs';
import {
  REPO_ROOT,
  setTreeReadOnly,
  setTreeWritable,
  sha256File,
} from './build_python_runtime.mjs';
import {
  DEFAULT_MACOS_RUNTIME_TREES,
  signMacOSRuntimeTrees,
} from './sign_macos_runtime.mjs';

const THIN_ARM64_MACHO = Buffer.concat([
  Buffer.from([0xcf, 0xfa, 0xed, 0xfe]),
  Buffer.from('forma-unsigned-adhoc-payload'),
]);
const FAT_MACHO = Buffer.concat([
  Buffer.from([0xca, 0xfe, 0xba, 0xbe]),
  Buffer.from('fat-macho-payload'),
]);

test('DEFAULT_MACOS_RUNTIME_TREES includes python, forma, and dsh-runtime trees', () => {
  assert.deepEqual([...DEFAULT_MACOS_RUNTIME_TREES], [
    join(REPO_ROOT, '.build', 'runtime', 'python'),
    join(REPO_ROOT, '.build', 'runtime', 'forma'),
    join(REPO_ROOT, '.build', 'dsh-runtime'),
  ]);
});

test('signMacOSRuntimeTrees unlocks read-only runtime/forma, re-signs with Developer ID without Python entitlements, rehashes runtime.json, and restores read-only mode', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'phytory-sign-forma-'));
  t.after(() => {
    setTreeWritable(root);
    rmSync(root, { recursive: true, force: true });
  });

  const runtimeDir = join(root, 'runtime');
  const formaRoot = join(runtimeDir, 'forma');
  const cacheDir = join(root, 'codesign-cache');
  mkdirSync(formaRoot, { recursive: true });

  const formaBin = join(formaRoot, 'forma');
  const licensePath = join(formaRoot, 'LICENSE');
  writeFileSync(formaBin, THIN_ARM64_MACHO);
  if (process.platform !== 'win32') chmodSync(formaBin, 0o755);
  writeFileSync(licensePath, 'GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n', 'utf8');

  const preManifest = buildFormaRuntimeManifest({
    formaRoot,
    target: 'darwin-arm64',
    version: '0.4.6',
    tag: 'v0.4.6',
    commit: '8d9642ae39773206580db5689ce049fe3597339b',
    license: 'GPL-3.0-or-later',
    distributionBoundary: 'aggregate-standalone-binary',
    executable: 'forma',
    coreIntegrityFiles: ['forma', 'LICENSE'],
    machOCount: 1,
    fatCount: 0,
  });
  const preFormaSha = preManifest.files.forma;
  const preLicenseSha = preManifest.files.LICENSE;
  writeFileSync(join(formaRoot, 'runtime.json'), `${JSON.stringify(preManifest, null, 2)}\n`, 'utf8');

  // Simulate `build_forma_runtime.mjs` default read-only lock
  setTreeReadOnly(formaRoot);

  const calls = [];
  const fakeExecFile = async (cmd, args) => {
    calls.push({ cmd, args: [...args] });
    assert.equal(cmd, 'codesign');
    if (args.includes('--sign')) {
      const targetPath = args[args.length - 1];
      // Simulate codesign appending a Developer ID signature blob to the thin Mach-O
      const nextBytes = Buffer.concat([readFileSync(targetPath), Buffer.from('::dev-id-sig')]);
      writeFileSync(targetPath, nextBytes);
    }
    return { stdout: '', stderr: '' };
  };

  const identity = 'Developer ID Application: Phytory Test (TEAM123456)';
  const res = await signMacOSRuntimeTrees({
    trees: [formaRoot],
    identity,
    useCache: true,
    cacheDir,
    platform: 'darwin',
    execFileFn: fakeExecFile,
  });

  assert.deepEqual(res, { skipped: false, totalMachO: 1, signed: 1, cacheHits: 0 });
  assert.equal(calls.length, 2);

  // Verify sign invocation uses Developer ID + hardened runtime + timestamp and NO --entitlements
  assert.deepEqual(calls[0].args, [
    '--force',
    '--sign',
    identity,
    '--options',
    'runtime',
    '--timestamp',
    formaBin,
  ]);
  assert.equal(calls[0].args.includes('--entitlements'), false);

  // Verify strict verification invocation
  assert.deepEqual(calls[1].args, ['--verify', '--strict', formaBin]);

  // Verify runtime.json updated with post-signing SHA-256 + codesignedAt
  const postManifest = JSON.parse(readFileSync(join(formaRoot, 'runtime.json'), 'utf8'));
  const postFormaSha = sha256File(formaBin);
  assert.notEqual(postFormaSha, preFormaSha);
  assert.equal(postManifest.files.forma, postFormaSha);
  assert.equal(postManifest.files.LICENSE, preLicenseSha);
  assert.ok(Number.isFinite(Date.parse(postManifest.codesignedAt)));

  // Verify read-only permissions were restored because tree started read-only
  if (process.platform !== 'win32') {
    assert.equal(statSync(formaRoot).mode & 0o222, 0, 'formaRoot should be restored read-only');
    assert.equal(statSync(formaBin).mode & 0o222, 0, 'forma binary should be restored read-only');
    assert.equal(statSync(join(formaRoot, 'runtime.json')).mode & 0o222, 0, 'runtime.json should be restored read-only');
  }

  // Packaged fail-closed resolver must accept the post-signed read-only runtime
  const verified = resolveManagedFormaRuntime({
    runtimeDir,
    allowDevFallback: false,
    verifyChecksums: true,
  });
  assert.equal(verified.available, true);
  assert.equal(verified.mode, 'bundled');
});

test('signMacOSRuntimeTrees applies Python entitlements only to bin/python3.13, preserves writable trees, and skips non-darwin', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'phytory-sign-py-'));
  t.after(() => {
    setTreeWritable(root);
    rmSync(root, { recursive: true, force: true });
  });

  const pyRoot = join(root, 'python');
  mkdirSync(join(pyRoot, 'bin'), { recursive: true });
  const pyBin = join(pyRoot, 'bin', 'python3.13');
  writeFileSync(pyBin, THIN_ARM64_MACHO);
  if (process.platform !== 'win32') chmodSync(pyBin, 0o755);

  const calls = [];
  const fakeExecFile = async (cmd, args) => {
    calls.push({ cmd, args: [...args] });
    return { stdout: '', stderr: '' };
  };

  // Non-darwin short-circuits
  const skipped = await signMacOSRuntimeTrees({
    trees: [pyRoot],
    identity: '-',
    platform: 'linux',
    execFileFn: fakeExecFile,
  });
  assert.deepEqual(skipped, { skipped: true, reason: 'non-darwin host' });
  assert.equal(calls.length, 0);

  // Darwin signs writable Python binary with entitlements and leaves tree writable
  const res = await signMacOSRuntimeTrees({
    trees: [pyRoot],
    identity: '-',
    useCache: false,
    platform: 'darwin',
    execFileFn: fakeExecFile,
  });
  assert.equal(res.skipped, false);
  assert.equal(res.signed, 1);
  assert.equal(calls[0].args.includes('--entitlements'), true);
  assert.equal(calls[0].args.includes('--timestamp'), false);
  if (process.platform !== 'win32') {
    assert.notEqual(statSync(pyRoot).mode & 0o200, 0, 'writable tree should remain writable');
  }

  // Fat Mach-O fails closed before calling codesign
  const fatRoot = join(root, 'fat');
  mkdirSync(fatRoot, { recursive: true });
  writeFileSync(join(fatRoot, 'forma'), FAT_MACHO);
  await assert.rejects(
    () => signMacOSRuntimeTrees({
      trees: [fatRoot],
      identity: '-',
      useCache: false,
      platform: 'darwin',
      execFileFn: fakeExecFile,
    }),
    /Fat Mach-O/i,
  );
});
