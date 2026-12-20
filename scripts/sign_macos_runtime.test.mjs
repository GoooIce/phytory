import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
  discoverNestedAppBundles,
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

  assert.deepEqual(res, { skipped: false, totalMachO: 1, signed: 1, cacheHits: 0, signedBundles: 0 });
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

test('signMacOSRuntimeTrees signs nested DSH Computer Use.app inside-out after standalone Mach-O, skips in-bundle cache, and deep-strict verifies bundles', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'phytory-sign-nested-app-'));
  t.after(() => {
    setTreeWritable(root);
    rmSync(root, { recursive: true, force: true });
  });

  const dshRoot = join(root, 'dsh-runtime');
  const cacheDir = join(root, 'codesign-cache');
  const standaloneNode = join(
    dshRoot,
    'node_modules',
    '@deepseek-ai',
    'libreoffice-kit',
    'frame-forwarding',
    'prebuilds',
    'darwin-arm64',
    'frame-forwarding.node',
  );
  const cuaApp = join(
    dshRoot,
    'node_modules',
    '@deepseek-ai',
    'dsh-cua-macos',
    'native',
    'bin',
    'darwin-arm64',
    'abc123',
    'DSH Computer Use.app',
  );
  const helperBin = join(cuaApp, 'Contents', 'Helpers', 'dsh-app-cast-helper');
  const mainBin = join(cuaApp, 'Contents', 'MacOS', 'dsh-cua-native');
  const codeResources = join(cuaApp, 'Contents', '_CodeSignature', 'CodeResources');
  const infoPlist = join(cuaApp, 'Contents', 'Info.plist');

  mkdirSync(join(standaloneNode, '..'), { recursive: true });
  mkdirSync(join(cuaApp, 'Contents', 'Helpers'), { recursive: true });
  mkdirSync(join(cuaApp, 'Contents', 'MacOS'), { recursive: true });
  mkdirSync(join(cuaApp, 'Contents', '_CodeSignature'), { recursive: true });

  writeFileSync(standaloneNode, Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from('standalone-node')]));
  writeFileSync(helperBin, Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from('cua-helper')]));
  writeFileSync(mainBin, Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from('cua-main')]));
  writeFileSync(codeResources, '<plist>upstream-signature</plist>', 'utf8');
  writeFileSync(infoPlist, '<plist>DSH Computer Use</plist>', 'utf8');
  if (process.platform !== 'win32') {
    chmodSync(standaloneNode, 0o755);
    chmodSync(helperBin, 0o755);
    chmodSync(mainBin, 0o755);
  }

  const calls = [];
  const fakeExecFile = async (cmd, args) => {
    calls.push({ cmd, args: [...args] });
    assert.equal(cmd, 'codesign');
    if (args.includes('--sign')) {
      const targetPath = args[args.length - 1];
      if (targetPath === cuaApp) {
        writeFileSync(codeResources, '<plist>phytory-resigned</plist>', 'utf8');
      } else {
        writeFileSync(targetPath, Buffer.concat([readFileSync(targetPath), Buffer.from('::signed')]));
      }
    }
    return { stdout: '', stderr: '' };
  };

  const identity = 'Developer ID Application: Phytory Test (TEAM123456)';
  const res = await signMacOSRuntimeTrees({
    trees: [dshRoot],
    identity,
    useCache: true,
    cacheDir,
    platform: 'darwin',
    execFileFn: fakeExecFile,
  });

  assert.deepEqual(res, { skipped: false, totalMachO: 3, signed: 3, cacheHits: 0, signedBundles: 1 });
  assert.equal(calls.length, 6);

  // Exact inside-out signing order: standalone -> helper -> main executable -> outer .app bundle
  assert.deepEqual(calls[0].args, ['--force', '--sign', identity, '--options', 'runtime', '--timestamp', standaloneNode]);
  assert.deepEqual(calls[1].args, ['--force', '--sign', identity, '--options', 'runtime', '--timestamp', helperBin]);
  assert.deepEqual(calls[2].args, ['--force', '--sign', identity, '--options', 'runtime', '--timestamp', mainBin]);
  assert.deepEqual(calls[3].args, ['--force', '--sign', identity, '--options', 'runtime', '--timestamp', cuaApp]);

  // Verification: standalone uses --strict; nested .app bundle uses --deep --strict
  assert.deepEqual(calls[4].args, ['--verify', '--strict', standaloneNode]);
  assert.deepEqual(calls[5].args, ['--verify', '--deep', '--strict', cuaApp]);

  // Only standalone Mach-O is cached; in-bundle Mach-Os skip single-file cache
  assert.equal(readdirSync(cacheDir).length, 1);
  assert.equal(readFileSync(codeResources, 'utf8'), '<plist>phytory-resigned</plist>');

  // Second pass: reset standaloneNode to pre-sign bytes to confirm standalone hits cache while bundle always re-signs cleanly
  writeFileSync(standaloneNode, Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from('standalone-node')]));
  calls.length = 0;
  const second = await signMacOSRuntimeTrees({
    trees: [dshRoot],
    identity,
    useCache: true,
    cacheDir,
    platform: 'darwin',
    execFileFn: fakeExecFile,
  });
  assert.deepEqual(second, { skipped: false, totalMachO: 3, signed: 2, cacheHits: 1, signedBundles: 1 });
  const signedTargetsSecond = calls.filter((c) => c.args.includes('--sign')).map((c) => c.args.at(-1));
  assert.deepEqual(signedTargetsSecond, [helperBin, mainBin, cuaApp]);
});

test('signMacOSRuntimeTrees signs nested-in-nested .app bundles deepest-first with ad-hoc identifiers and ignores non-bundle .app dirs', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'phytory-sign-deep-app-'));
  t.after(() => {
    setTreeWritable(root);
    rmSync(root, { recursive: true, force: true });
  });

  const tree = join(root, 'dsh-runtime');
  const outerApp = join(tree, 'node_modules', 'pkg', 'Outer.app');
  const innerApp = join(outerApp, 'Contents', 'Helpers', 'Inner.app');
  const fakeAppDir = join(tree, 'node_modules', 'pkg', 'docs', 'not-a-bundle.app');

  const innerBin = join(innerApp, 'Contents', 'MacOS', 'inner-bin');
  const outerBin = join(outerApp, 'Contents', 'MacOS', 'outer-bin');

  mkdirSync(join(innerApp, 'Contents', 'MacOS'), { recursive: true });
  mkdirSync(join(outerApp, 'Contents', 'MacOS'), { recursive: true });
  mkdirSync(fakeAppDir, { recursive: true });

  writeFileSync(join(innerApp, 'Contents', 'Info.plist'), '<plist>inner</plist>', 'utf8');
  writeFileSync(join(outerApp, 'Contents', 'Info.plist'), '<plist>outer</plist>', 'utf8');
  writeFileSync(join(fakeAppDir, 'README.md'), 'just docs', 'utf8');
  writeFileSync(innerBin, Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from('inner')]));
  writeFileSync(outerBin, Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from('outer')]));

  const discovered = discoverNestedAppBundles(tree);
  assert.deepEqual(
    discovered.map((b) => b.full),
    [innerApp, outerApp],
    'discoverNestedAppBundles must sort deepest-first and ignore non-bundle .app dirs',
  );

  const calls = [];
  const fakeExecFile = async (cmd, args) => {
    calls.push({ cmd, args: [...args] });
    return { stdout: '', stderr: '' };
  };

  const res = await signMacOSRuntimeTrees({
    trees: [tree],
    identity: '-',
    useCache: false,
    platform: 'darwin',
    execFileFn: fakeExecFile,
  });

  assert.deepEqual(res, { skipped: false, totalMachO: 2, signed: 2, cacheHits: 0, signedBundles: 2 });

  const signCalls = calls.filter((c) => c.args.includes('--sign'));
  assert.deepEqual(
    signCalls.map((c) => c.args.at(-1)),
    [innerBin, innerApp, outerBin, outerApp],
  );
  for (const call of signCalls) {
    assert.equal(call.args.includes('--timestamp'), false);
    assert.equal(call.args.includes('--identifier'), true);
    assert.equal(call.args.includes('--options'), true);
    assert.equal(call.args[call.args.indexOf('--options') + 1], 'runtime');
  }

  const verifyCalls = calls.filter((c) => c.args.includes('--verify'));
  assert.deepEqual(
    verifyCalls.map((c) => c.args),
    [
      ['--verify', '--deep', '--strict', innerApp],
      ['--verify', '--deep', '--strict', outerApp],
    ],
  );
});

test('ADR-0040: signMacOSRuntimeTrees signs all sherpa-onnx-darwin-arm64 dylibs/node addon alongside nested DSH Computer Use.app', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'phytory-sign-adr0040-'));
  t.after(() => {
    setTreeWritable(root);
    rmSync(root, { recursive: true, force: true });
  });

  const dshRoot = join(root, 'dsh-runtime');
  const sherpaDir = join(dshRoot, 'node_modules', 'sherpa-onnx-darwin-arm64');
  const sherpaBins = [
    join(sherpaDir, 'libonnxruntime.dylib'),
    join(sherpaDir, 'libsherpa-onnx-c-api.dylib'),
    join(sherpaDir, 'libsherpa-onnx-cxx-api.dylib'),
    join(sherpaDir, 'sherpa-onnx.node'),
  ];
  const cuaApp = join(
    dshRoot,
    'node_modules',
    '@deepseek-ai',
    'dsh-cua-macos',
    'native',
    'bin',
    'darwin-arm64',
    'rev1',
    'DSH Computer Use.app',
  );
  const cuaHelper = join(cuaApp, 'Contents', 'Helpers', 'dsh-app-cast-helper');
  const cuaMain = join(cuaApp, 'Contents', 'MacOS', 'dsh-cua-native');

  mkdirSync(sherpaDir, { recursive: true });
  mkdirSync(join(cuaApp, 'Contents', 'Helpers'), { recursive: true });
  mkdirSync(join(cuaApp, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(join(cuaApp, 'Contents', 'Info.plist'), '<plist>DSH Computer Use</plist>', 'utf8');

  for (const bin of [...sherpaBins, cuaHelper, cuaMain]) {
    writeFileSync(bin, Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from(bin)]));
  }

  const calls = [];
  const res = await signMacOSRuntimeTrees({
    trees: [dshRoot],
    identity: 'Developer ID Application: Phytory Test (TEAM123456)',
    useCache: false,
    platform: 'darwin',
    execFileFn: async (cmd, args) => {
      calls.push({ cmd, args: [...args] });
      return { stdout: '', stderr: '' };
    },
  });

  assert.deepEqual(res, { skipped: false, totalMachO: 6, signed: 6, cacheHits: 0, signedBundles: 1 });
  const signedPaths = calls.filter((c) => c.args.includes('--sign')).map((c) => c.args.at(-1));
  for (const bin of sherpaBins) {
    assert.ok(signedPaths.includes(bin), `Expected sherpa-onnx Mach-O to be signed: ${bin}`);
  }
  const helperIdx = signedPaths.indexOf(cuaHelper);
  const mainIdx = signedPaths.indexOf(cuaMain);
  const bundleIdx = signedPaths.indexOf(cuaApp);
  assert.ok(helperIdx >= 0 && mainIdx > helperIdx && bundleIdx > mainIdx, 'nested DSH Computer Use.app must sign inside-out');

  const verifiedStrict = calls
    .filter((c) => c.args.includes('--verify') && !c.args.includes('--deep'))
    .map((c) => c.args.at(-1));
  for (const bin of sherpaBins) {
    assert.ok(verifiedStrict.includes(bin), `Expected --verify --strict for ${bin}`);
  }
  const verifiedDeep = calls
    .filter((c) => c.args.includes('--verify') && c.args.includes('--deep'))
    .map((c) => c.args.at(-1));
  assert.deepEqual(verifiedDeep, [cuaApp]);
});

test('ad-hoc codesign preserves nested .app Info.plist CFBundleIdentifier so macOS TCC AXIsProcessTrusted matches grants', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'phytory-sign-adhoc-tcc-'));
  t.after(() => {
    setTreeWritable(root);
    rmSync(root, { recursive: true, force: true });
  });

  const dshRoot = join(root, 'dsh-runtime');
  const cuaApp = join(
    dshRoot,
    'node_modules',
    '@deepseek-ai',
    'dsh-cua-macos',
    'native',
    'bin',
    'darwin-arm64',
    'rev1',
    'Phytory Computer Use.app',
  );
  const cuaHelper = join(cuaApp, 'Contents', 'Helpers', 'dsh-app-cast-helper');
  const cuaMain = join(cuaApp, 'Contents', 'MacOS', 'dsh-cua-native');

  mkdirSync(join(cuaApp, 'Contents', 'Helpers'), { recursive: true });
  mkdirSync(join(cuaApp, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(
    join(cuaApp, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>org.phytory.computer-use</string>
  <key>CFBundleExecutable</key><string>dsh-cua-native</string>
  <key>CFBundleName</key><string>Phytory Computer Use</string>
</dict></plist>`,
    'utf8',
  );
  writeFileSync(cuaHelper, Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from('helper')]));
  writeFileSync(cuaMain, Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from('main')]));

  const signCalls = [];
  await signMacOSRuntimeTrees({
    trees: [dshRoot],
    identity: '-',
    useCache: false,
    platform: 'darwin',
    execFileFn: async (_cmd, args) => {
      if (args.includes('--sign')) {
        signCalls.push([...args]);
      }
      if (args.includes('-dv')) {
        return { stdout: '', stderr: 'Identifier=org.phytory.computer-use\n' };
      }
      return { stdout: '', stderr: '' };
    },
  });

  const findIdentifierFor = (target) => {
    const args = signCalls.find((a) => a.at(-1) === target);
    assert.ok(args, `Missing sign call for ${target}`);
    const idx = args.indexOf('--identifier');
    assert.ok(idx >= 0, `Expected --identifier on ad-hoc sign call for ${target}`);
    return args[idx + 1];
  };

  assert.equal(findIdentifierFor(cuaMain), 'org.phytory.computer-use');
  assert.equal(findIdentifierFor(cuaApp), 'org.phytory.computer-use');
  assert.match(findIdentifierFor(cuaHelper), /^org\.phytory\.runtime\.[a-f0-9]{16}$/);

  // Mismatched codesign -dv Identifier fails verification immediately
  await assert.rejects(
    () => signMacOSRuntimeTrees({
      trees: [dshRoot],
      identity: '-',
      useCache: false,
      platform: 'darwin',
      execFileFn: async (_cmd, args) => {
        if (args.includes('-dv')) {
          return { stdout: '', stderr: 'Identifier=org.phytory.runtime.bundle.wronghash\n' };
        }
        return { stdout: '', stderr: '' };
      },
    }),
    /Identifier mismatch/i,
  );
});
