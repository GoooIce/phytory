import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { buildFormaRuntimeManifest } from './build_forma_runtime.mjs';
import { setTreeReadOnly, setTreeWritable } from './build_python_runtime.mjs';
import { ensureManagedRuntimes, shouldCopyDesktopAsset } from './prepare_desktop_app.mjs';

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
