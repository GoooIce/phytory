import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { buildFormaRuntimeManifest } from './build_forma_runtime.mjs';
import { setTreeReadOnly, setTreeWritable } from './build_python_runtime.mjs';
import {
  canReuseStagedDshRuntime,
  computeDshLockfileHash,
  ensureManagedRuntimes,
  pruneNonTargetNativeDirs,
  rebrandMacosCuaHelperBundle,
  shouldCopyDesktopAsset,
} from './prepare_desktop_app.mjs';

test('desktop asset copies retain source assets but exclude Python caches and loose bytecode', t => {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-assets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const root of ['workbench/dsh', '.dsh/skills', 'pipeline']) {
    const source = join(dir, 'source', root);
    const destination = join(dir, 'staged', root);
    const assets = ['runtime.py', 'runtime.mjs', 'SKILL.md'];
    for (const name of [...assets, 'runtime.pyc', '__pycache__/runtime.cpython-313.pyc', '__pycache__/metadata.json']) {
      const path = join(source, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, 'fixture');
    }

    cpSync(source, destination, { recursive: true, filter: shouldCopyDesktopAsset });

    assert.deepEqual(readdirSync(destination).sort(), assets.sort(), root);
  }
  assert.equal(shouldCopyDesktopAsset('C:\\app\\workbench\\dsh\\__pycache__'), false);
  assert.equal(shouldCopyDesktopAsset('C:\\app\\.dsh\\skills\\runtime.pyc'), false);
  assert.equal(shouldCopyDesktopAsset('C:\\app\\pipeline\\runtime.py'), true);
});

test('desktop source staging succeeds without an optional config directory and retains runtime assets', async t => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-staging-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repoRoot = join(root, 'source');
  const appStageDir = join(root, 'staged');
  const files = [
    'apps/desktop/src/main.mjs', 'apps/desktop/shell/recovery.html',
    'apps/desktop/node_modules/ws/index.js', 'packages/workbench-protocols/src/desktop-ipc-contract.mjs',
    'workbench/dist/workbench.mjs', 'workbench/assets/icon.png', 'workbench/dsh/index.mjs',
    'vendor/thoughtdag/index.js', 'pipeline/stat_charts.py', '.dsh/skills/skill/SKILL.md',
    'packaging/icons/icon.png', 'apps/desktop/package.json', 'workbench/brand.json', 'workbench/package.json',
  ];
  for (const file of [...files, 'workbench/dsh/example.test.mjs', 'pipeline/__pycache__/stat_charts.pyc']) {
    const path = join(repoRoot, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file);
  }
  const { stageDesktopSources } = await import('./prepare_desktop_app.mjs');
  stageDesktopSources({ repoRoot, appStageDir });
  assert.equal(existsSync(join(appStageDir, 'apps/desktop/config')), false);
  for (const file of files) {
    const stagedFile = file.replace('apps/desktop/node_modules/', 'node_modules/');
    assert.equal(readFileSync(join(appStageDir, stagedFile), 'utf8'), file);
  }
  assert.equal(existsSync(join(appStageDir, 'workbench/dsh/example.test.mjs')), false);
  assert.equal(existsSync(join(appStageDir, 'pipeline/__pycache__')), false);
});

const THIN_MACHO = Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from('forma-stage-fixture')]);

function writePythonFixture(runtimeDir, target = 'darwin-arm64') {
  const pyRoot = join(runtimeDir, 'python');
  mkdirSync(pyRoot, { recursive: true });
  writeFileSync(join(pyRoot, 'runtime.json'), JSON.stringify({ schemaVersion: 1, target }, null, 2));
}

function writeFormaFixture(runtimeDir, { target = 'darwin-arm64', readOnly = false } = {}) {
  const formaRoot = join(runtimeDir, 'forma');
  const executable = target === 'win32-x64' ? 'forma.exe' : 'forma';
  mkdirSync(formaRoot, { recursive: true });
  writeFileSync(join(formaRoot, executable), target === 'win32-x64' ? Buffer.from('MZ-forma-win') : THIN_MACHO);
  writeFileSync(join(formaRoot, 'LICENSE'), 'GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n', 'utf8');
  const manifest = buildFormaRuntimeManifest({
    formaRoot,
    target,
    version: '0.4.6',
    tag: 'v0.4.6',
    commit: '8d9642ae39773206580db5689ce049fe3597339b',
    license: 'GPL-3.0-or-later',
    distributionBoundary: 'aggregate-standalone-binary',
    executable,
    coreIntegrityFiles: [executable, 'LICENSE'],
    machOCount: target === 'darwin-arm64' ? 1 : 0,
    fatCount: 0,
  });
  writeFileSync(join(formaRoot, 'runtime.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  if (readOnly) setTreeReadOnly(formaRoot);
  return { formaRoot, manifest };
}

test('ensureManagedRuntimes assembles both CPython and Forma runtimes when absent', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-runtimes-assemble-'));
  t.after(() => {
    setTreeWritable(root);
    rmSync(root, { recursive: true, force: true });
  });
  const runtimeDir = join(root, 'runtime');
  const calls = [];

  const result = await ensureManagedRuntimes({
    target: 'darwin-arm64',
    runtimeDir,
    skipRuntimeAssembly: false,
    assemblePythonFn: async ({ target, outDir }) => {
      calls.push(['python', target, outDir]);
      writePythonFixture(outDir, target);
    },
    assembleFormaFn: async ({ target, outDir }) => {
      calls.push(['forma', target, outDir]);
      writeFormaFixture(outDir, { target, readOnly: true });
    },
  });

  assert.deepEqual(calls, [
    ['python', 'darwin-arm64', runtimeDir],
    ['forma', 'darwin-arm64', runtimeDir],
  ]);
  assert.equal(result.pythonAssembled, true);
  assert.equal(result.formaAssembled, true);
  assert.equal(result.formaManifest.target, 'darwin-arm64');
  assert.equal(result.formaManifest.version, '0.4.6');
});

test('ensureManagedRuntimes honors --skip-runtime-assembly and fails closed on missing, tampered, or mismatched Forma runtime', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-runtimes-skip-'));
  t.after(() => {
    setTreeWritable(root);
    rmSync(root, { recursive: true, force: true });
  });
  const runtimeDir = join(root, 'runtime');
  let assemblerCalls = 0;
  const failIfCalled = async () => {
    assemblerCalls += 1;
    throw new Error('assembler must not run when skipRuntimeAssembly=true');
  };

  // Both missing -> fails closed without assembling
  await assert.rejects(
    () => ensureManagedRuntimes({
      target: 'darwin-arm64',
      runtimeDir,
      skipRuntimeAssembly: true,
      assemblePythonFn: failIfCalled,
      assembleFormaFn: failIfCalled,
    }),
    /Python runtime\.json missing/i,
  );
  assert.equal(assemblerCalls, 0);

  // Python present, Forma missing -> fails closed without assembling
  writePythonFixture(runtimeDir, 'darwin-arm64');
  await assert.rejects(
    () => ensureManagedRuntimes({
      target: 'darwin-arm64',
      runtimeDir,
      skipRuntimeAssembly: true,
      assemblePythonFn: failIfCalled,
      assembleFormaFn: failIfCalled,
    }),
    /Forma runtime\.json missing/i,
  );
  assert.equal(assemblerCalls, 0);

  // Target mismatch (win32-x64 staged for darwin-arm64) -> fails closed
  writeFormaFixture(runtimeDir, { target: 'win32-x64' });
  await assert.rejects(
    () => ensureManagedRuntimes({
      target: 'darwin-arm64',
      runtimeDir,
      skipRuntimeAssembly: true,
      assemblePythonFn: failIfCalled,
      assembleFormaFn: failIfCalled,
    }),
    /target mismatch/i,
  );

  // Matching pre-assembled read-only Forma runtime passes cleanly
  rmSync(join(runtimeDir, 'forma'), { recursive: true, force: true });
  writeFormaFixture(runtimeDir, { target: 'darwin-arm64', readOnly: true });
  const ok = await ensureManagedRuntimes({
    target: 'darwin-arm64',
    runtimeDir,
    skipRuntimeAssembly: true,
    assemblePythonFn: failIfCalled,
    assembleFormaFn: failIfCalled,
  });
  assert.equal(ok.pythonAssembled, false);
  assert.equal(ok.formaAssembled, false);
  assert.equal(ok.formaManifest.target, 'darwin-arm64');
  assert.equal(assemblerCalls, 0);

  // Stray forma-mcp inside pre-assembled Forma runtime fails closed via canonical resolver
  setTreeWritable(join(runtimeDir, 'forma'));
  writeFileSync(join(runtimeDir, 'forma', 'forma-mcp'), 'forbidden', 'utf8');
  await assert.rejects(
    () => ensureManagedRuntimes({
      target: 'darwin-arm64',
      runtimeDir,
      skipRuntimeAssembly: true,
      assemblePythonFn: failIfCalled,
      assembleFormaFn: failIfCalled,
    }),
    /forma-mcp/i,
  );
  rmSync(join(runtimeDir, 'forma', 'forma-mcp'));

  // Tampered Forma binary fails closed even with skipRuntimeAssembly=true
  writeFileSync(join(runtimeDir, 'forma', 'forma'), 'tampered-bytes', 'utf8');
  await assert.rejects(
    () => ensureManagedRuntimes({
      target: 'darwin-arm64',
      runtimeDir,
      skipRuntimeAssembly: true,
      assemblePythonFn: failIfCalled,
      assembleFormaFn: failIfCalled,
    }),
    /integrity mismatch/i,
  );
});

test('pruneNonTargetNativeDirs removes foreign platform/arch native dirs and optional packages for darwin-arm64 while preserving darwin-arm64 and JS packages', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-prune-native-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const writeFixture = (rel, content = 'fixture') => {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
    return abs;
  };

  // Kept darwin-arm64 native dirs & bundles
  const keptFiles = [
    'node_modules/@deepseek-ai/dsh-cua-macos/index.js',
    'node_modules/@deepseek-ai/dsh-cua-macos/native/bin/darwin-arm64/hash1/DSH Computer Use.app/Contents/Info.plist',
    'node_modules/@deepseek-ai/dsh-cua-macos/native/bin/darwin-arm64/hash1/DSH Computer Use.app/Contents/MacOS/dsh-cua-native',
    'node_modules/@deepseek-ai/libreoffice-kit/index.js',
    'node_modules/@deepseek-ai/libreoffice-kit/frame-forwarding/prebuilds/darwin-arm64/frame-forwarding.node',
    'node_modules/node-pty/prebuilds/darwin-arm64/pty.node',
    'node_modules/@deepseek-ai/libreoffice-kit-darwin-arm64/bin/libreoffice-kit',
    'node_modules/@img/sharp-libvips-darwin-arm64/lib/libvips.dylib',
    // Pure-JS packages whose names mention windows/win32 must remain intact
    'node_modules/@deepseek-ai/dsh-win32-process/index.js',
    'node_modules/@deepseek-ai/dsh-sandbox-windows-acl/index.js',
  ];

  // Pruned foreign-arch / foreign-platform dirs & optional packages
  const prunedDirs = [
    'node_modules/@deepseek-ai/dsh-cua-macos/native/bin/darwin-x64',
    'node_modules/@deepseek-ai/libreoffice-kit/frame-forwarding/prebuilds/darwin-x64',
    'node_modules/@deepseek-ai/libreoffice-kit/frame-forwarding/prebuilds/win32-arm64',
    'node_modules/@deepseek-ai/libreoffice-kit/frame-forwarding/prebuilds/win32-x64',
    'node_modules/node-pty/prebuilds/darwin-x64',
    'node_modules/node-pty/prebuilds/win32-ia32',
    'node_modules/node-pty/prebuilds/linux-x64',
    'node_modules/node-pty/prebuilds/linux-arm64',
    'node_modules/node-pty/prebuilds/linux-arm',
    'node_modules/node-pty/prebuilds/linux-x64-glibc',
    'node_modules/node-pty/prebuilds/linux-arm64-glibc',
    'node_modules/@deepseek-ai/libreoffice-kit-darwin-x64',
    'node_modules/@deepseek-ai/libreoffice-kit-win32-x64',
    'node_modules/@deepseek-ai/libreoffice-kit-linux-x64',
    'node_modules/@img/sharp-libvips-darwin-x64',
    'node_modules/@img/sharp-libvips-linux-x64',
  ];

  for (const rel of keptFiles) writeFixture(rel);
  writeFixture(
    'node_modules/@deepseek-ai/libreoffice-kit-darwin-arm64/package.json',
    JSON.stringify({ name: '@deepseek-ai/libreoffice-kit-darwin-arm64', os: ['darwin'], cpu: ['arm64'] }),
  );
  writeFixture(
    'node_modules/@deepseek-ai/libreoffice-kit-darwin-x64/package.json',
    JSON.stringify({ name: '@deepseek-ai/libreoffice-kit-darwin-x64', os: ['darwin'], cpu: ['x64'] }),
  );
  writeFixture(
    'node_modules/@deepseek-ai/libreoffice-kit-win32-x64/package.json',
    JSON.stringify({ name: '@deepseek-ai/libreoffice-kit-win32-x64', os: ['win32'], cpu: ['x64'] }),
  );
  for (const dir of prunedDirs) {
    writeFixture(`${dir}/native.bin`);
  }

  // Non-darwin-arm64 target is a no-op
  const noop = pruneNonTargetNativeDirs(root, 'win32-x64');
  assert.equal(noop.removedCount, 0);
  assert.deepEqual(noop.removedDirs, []);
  for (const dir of prunedDirs) {
    assert.equal(existsSync(join(root, dir)), true, `win32-x64 target must not prune ${dir}`);
  }

  // darwin-arm64 target prunes all foreign native dirs/packages and keeps darwin-arm64 + pure-JS
  const result = pruneNonTargetNativeDirs(root, 'darwin-arm64');
  assert.equal(result.removedCount, prunedDirs.length);
  assert.deepEqual(result.removedDirs, [...prunedDirs].sort());

  for (const dir of prunedDirs) {
    assert.equal(existsSync(join(root, dir)), false, `expected pruned dir to be removed: ${dir}`);
  }
  for (const rel of keptFiles) {
    assert.equal(existsSync(join(root, rel)), true, `expected kept file to remain: ${rel}`);
  }
});

test('rebrandMacosCuaHelperBundle renames DSH Computer Use.app to Phytory Computer Use.app, updates Info.plist, and strips stale signatures', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-rebrand-cua-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const bundleKey = 'a'.repeat(64);
  const binDir = join(root, 'node_modules', '@deepseek-ai', 'dsh-cua-macos', 'native', 'bin', 'darwin-arm64');
  const upstreamApp = join(binDir, bundleKey, 'DSH Computer Use.app');
  mkdirSync(join(upstreamApp, 'Contents', 'MacOS'), { recursive: true });
  mkdirSync(join(upstreamApp, 'Contents', 'Resources'), { recursive: true });
  mkdirSync(join(upstreamApp, 'Contents', '_CodeSignature'), { recursive: true });

  writeFileSync(join(binDir, 'current.json'), JSON.stringify({ bundle: bundleKey }), 'utf8');
  writeFileSync(join(upstreamApp, 'Contents', 'MacOS', 'dsh-cua-native'), 'bin', 'utf8');
  writeFileSync(join(upstreamApp, 'Contents', 'CodeResources'), 'stale-ticket', 'utf8');
  writeFileSync(join(upstreamApp, 'Contents', '_CodeSignature', 'CodeResources'), 'stale-sig', 'utf8');
  writeFileSync(join(upstreamApp, 'Contents', 'Resources', 'DSHComputerUse.icns'), 'icns', 'utf8');
  writeFileSync(
    join(upstreamApp, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.deepseek.harness.computer-use</string>
  <key>CFBundleExecutable</key><string>dsh-cua-native</string>
  <key>CFBundleName</key><string>DSH Computer Use</string>
  <key>CFBundleDisplayName</key><string>DSH Computer Use</string>
  <key>CFBundleIconFile</key><string>DSHComputerUse.icns</string>
</dict></plist>`,
    'utf8',
  );

  const res = rebrandMacosCuaHelperBundle(root, {
    target: 'darwin-arm64',
    iconPngPath: join(root, 'nonexistent.png'),
  });
  assert.equal(res.rebranded, true);
  assert.equal(res.bundleId, 'org.phytory.computer-use');
  assert.equal(res.displayName, 'Phytory Computer Use');

  const phytoryApp = join(binDir, bundleKey, 'Phytory Computer Use.app');
  assert.equal(existsSync(upstreamApp), false);
  assert.equal(existsSync(phytoryApp), true);
  assert.equal(existsSync(join(phytoryApp, 'Contents', 'MacOS', 'dsh-cua-native')), true);
  assert.equal(existsSync(join(phytoryApp, 'Contents', '_CodeSignature')), false);
  assert.equal(existsSync(join(phytoryApp, 'Contents', 'CodeResources')), false);

  const plist = readFileSync(join(phytoryApp, 'Contents', 'Info.plist'), 'utf8');
  assert.match(plist, /<key>CFBundleIdentifier<\/key>\s*<string>org\.phytory\.computer-use<\/string>/);
  assert.match(plist, /<key>CFBundleName<\/key>\s*<string>Phytory Computer Use<\/string>/);
  assert.match(plist, /<key>CFBundleDisplayName<\/key>\s*<string>Phytory Computer Use<\/string>/);
  assert.match(plist, /<key>CFBundleExecutable<\/key>\s*<string>dsh-cua-native<\/string>/);

  // Idempotent on second call
  const second = rebrandMacosCuaHelperBundle(root, {
    target: 'darwin-arm64',
    iconPngPath: join(root, 'nonexistent.png'),
  });
  assert.equal(second.rebranded, true);
});

test('canReuseStagedDshRuntime matches lockfile hash and target and invalidates on lockfile or target drift', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-reuse-dsh-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const stageDir = join(root, 'dsh-runtime');
  const lockfilePath = join(root, 'package-lock.json');
  mkdirSync(join(stageDir, 'node_modules', '@deepseek-ai', 'dsh'), { recursive: true });
  writeFileSync(join(stageDir, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), '{"name":"@deepseek-ai/dsh"}', 'utf8');
  writeFileSync(lockfilePath, '{"lockfileVersion":3,"rev":1}\n', 'utf8');

  assert.equal(canReuseStagedDshRuntime(stageDir, { lockfilePath, target: 'darwin-arm64' }), false);

  writeFileSync(
    join(stageDir, '.phytory-dsh-stage.json'),
    JSON.stringify({ target: 'darwin-arm64', lockfileSha256: computeDshLockfileHash(lockfilePath) }),
    'utf8',
  );
  assert.equal(canReuseStagedDshRuntime(stageDir, { lockfilePath, target: 'darwin-arm64' }), true);
  assert.equal(canReuseStagedDshRuntime(stageDir, { lockfilePath, target: 'win32-x64' }), false);

  writeFileSync(lockfilePath, '{"lockfileVersion":3,"rev":2}\n', 'utf8');
  assert.equal(canReuseStagedDshRuntime(stageDir, { lockfilePath, target: 'darwin-arm64' }), false);
});
