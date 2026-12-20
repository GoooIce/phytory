import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  isValidHostToMainMessage,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { createActiveTasksRegistry } from '../../../workbench/dsh/active-tasks-registry.mjs';
import { buildFormaTool } from '../../../workbench/dsh/forma-tool.mjs';
import {
  FORMA_ASSEMBLY_HINT,
  FORMA_DISTRIBUTION_BOUNDARY,
  FORMA_RUNTIME_SUBDIR,
  resolveManagedFormaRuntime,
} from '../src/forma-runtime.mjs';

function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

async function createBundledFormaDir(
  baseDir,
  {
    executableName = 'forma',
    binaryContent = '#!/bin/sh\necho forma 0.4.6\n',
    licenseContent = 'Forma third-party notice fixture text\n',
    manifestOverrides = {},
    writeManifest = true,
  } = {},
) {
  const formaDir = join(baseDir, FORMA_RUNTIME_SUBDIR);
  await mkdir(formaDir, { recursive: true });
  const exePath = join(formaDir, executableName);
  const licensePath = join(formaDir, 'LICENSE');
  await writeFile(exePath, binaryContent);
  if (process.platform !== 'win32') {
    await chmod(exePath, 0o755);
  }
  await writeFile(licensePath, licenseContent);

  const manifest = {
    schemaVersion: 1,
    target: executableName.endsWith('.exe') ? 'win32-x64' : 'darwin-arm64',
    version: '0.4.6',
    tag: 'v0.4.6',
    commit: '8d9642ae39773206580db5689ce049fe3597339b',
    distributionBoundary: FORMA_DISTRIBUTION_BOUNDARY,
    executable: executableName,
    machOCount: executableName.endsWith('.exe') ? 0 : 1,
    fatCount: 0,
    symlinks: [],
    builtAt: '2026-12-06T00:00:00.000Z',
    files: {
      [executableName]: sha256(binaryContent),
      LICENSE: sha256(licenseContent),
    },
    ...manifestOverrides,
  };
  if (writeManifest) {
    await writeFile(join(formaDir, 'runtime.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  return { formaDir, exePath, licensePath, manifest };
}

test('resolveManagedFormaRuntime verifies bundled runtime.json and SHA-256 checksums in packaged mode', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-forma-pkg-ok-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const runtimeDir = join(root, 'runtime');
  const { formaDir, exePath, licensePath } = await createBundledFormaDir(runtimeDir);

  // Even if ambient PHYTORY_FORMA_BIN / PATH exist, packaged mode strictly returns bundled binary
  const externalBin = join(root, 'external-forma');
  await writeFile(externalBin, '#!/bin/sh\necho external\n');
  if (process.platform !== 'win32') await chmod(externalBin, 0o755);

  const resolved = resolveManagedFormaRuntime({
    runtimeDir,
    allowDevFallback: false,
    verifyChecksums: true,
    env: {
      PHYTORY_FORMA_BIN: externalBin,
      PATH: root,
    },
  });

  assert.equal(resolved.available, true);
  assert.equal(resolved.mode, 'bundled');
  assert.equal(resolved.executable, exePath);
  assert.equal(resolved.runtimeRoot, formaDir);
  assert.equal(resolved.licensePath, licensePath);
  assert.equal(resolved.version, '0.4.6');
  assert.equal(resolved.commit, '8d9642ae39773206580db5689ce049fe3597339b');
  assert.equal(resolved.hint, null);
  assert.equal(resolved.manifest.distributionBoundary, FORMA_DISTRIBUTION_BOUNDARY);

  // Windows executable layout (`forma.exe`) validates cleanly too
  const winRuntimeDir = join(root, 'win-runtime');
  const winBundle = await createBundledFormaDir(winRuntimeDir, {
    executableName: 'forma.exe',
    binaryContent: 'MZ-stub-forma-exe',
  });
  const winResolved = resolveManagedFormaRuntime({
    runtimeDir: winRuntimeDir,
    allowDevFallback: false,
    verifyChecksums: true,
    platform: 'win32',
    env: {},
  });
  assert.equal(winResolved.available, true);
  assert.equal(winResolved.mode, 'bundled');
  assert.equal(winResolved.executable, winBundle.exePath);
});

test('resolveManagedFormaRuntime degrades gracefully by default in packaged mode without throwing or falling back to ambient binaries, while strict:true fails closed for build scripts', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-forma-pkg-fail-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const decoyBinDir = join(root, 'decoy-path');
  await mkdir(decoyBinDir, { recursive: true });
  const decoyExe = join(decoyBinDir, 'forma');
  await writeFile(decoyExe, '#!/bin/sh\necho decoy\n');
  if (process.platform !== 'win32') await chmod(decoyExe, 0o755);
  const ambientEnv = { PHYTORY_FORMA_BIN: decoyExe, PATH: decoyBinDir };

  function assertDegradesAndStrictThrows(opts, pattern) {
    const degraded = resolveManagedFormaRuntime({ ...opts, env: ambientEnv });
    assert.equal(degraded.available, false);
    assert.equal(degraded.mode, 'unavailable');
    assert.equal(degraded.executable, null);
    assert.equal(degraded.runtimeRoot, null);
    assert.equal(degraded.licensePath, null);
    assert.equal(degraded.manifest, null);
    assert.equal(typeof degraded.hint, 'string');
    assert.match(degraded.hint, pattern);

    assert.throws(
      () => resolveManagedFormaRuntime({ ...opts, strict: true, env: ambientEnv }),
      pattern,
    );
  }

  // 1. Missing runtimeDir or missing runtime.json
  assertDegradesAndStrictThrows({ allowDevFallback: false, verifyChecksums: true }, /runtimeDir/);
  assertDegradesAndStrictThrows(
    { runtimeDir: join(root, 'absent-runtime'), allowDevFallback: false, verifyChecksums: true },
    /runtime\.json missing|Bundled Forma/,
  );

  // 2. Malformed JSON
  const badJsonDir = join(root, 'bad-json');
  await createBundledFormaDir(badJsonDir, { writeManifest: false });
  await writeFile(join(badJsonDir, FORMA_RUNTIME_SUBDIR, 'runtime.json'), '{not-json');
  assertDegradesAndStrictThrows(
    { runtimeDir: badJsonDir, allowDevFallback: false, verifyChecksums: true },
    /Invalid JSON/,
  );

  // 3. Unsupported schemaVersion or distributionBoundary
  const badSchemaDir = join(root, 'bad-schema');
  await createBundledFormaDir(badSchemaDir, { manifestOverrides: { schemaVersion: 2 } });
  assertDegradesAndStrictThrows(
    { runtimeDir: badSchemaDir, allowDevFallback: false, verifyChecksums: true },
    /schemaVersion/,
  );

  const badBoundaryDir = join(root, 'bad-boundary');
  await createBundledFormaDir(badBoundaryDir, { manifestOverrides: { distributionBoundary: 'linked-library' } });
  assertDegradesAndStrictThrows(
    { runtimeDir: badBoundaryDir, allowDevFallback: false, verifyChecksums: true },
    /distributionBoundary/,
  );

  // 4. Tampered executable bytes: default verifyChecksums=false skips cold-start sync SHA-256; verifyChecksums=true degrades (or throws with strict)
  const tamperedExeDir = join(root, 'tampered-exe');
  const tamperedExeBundle = await createBundledFormaDir(tamperedExeDir);
  await writeFile(tamperedExeBundle.exePath, '#!/bin/sh\necho tampered\n');
  const skippedChecksum = resolveManagedFormaRuntime({
    runtimeDir: tamperedExeDir,
    allowDevFallback: false,
    env: ambientEnv,
  });
  assert.equal(skippedChecksum.available, true, 'cold-start packaged resolve must skip synchronous SHA-256 by default');
  assert.equal(skippedChecksum.mode, 'bundled');
  assert.equal(skippedChecksum.executable, tamperedExeBundle.exePath);
  assertDegradesAndStrictThrows(
    { runtimeDir: tamperedExeDir, allowDevFallback: false, verifyChecksums: true },
    /integrity mismatch.*forma/,
  );

  // 5. Tampered LICENSE bytes
  const tamperedLicDir = join(root, 'tampered-lic');
  const tamperedLicBundle = await createBundledFormaDir(tamperedLicDir);
  await writeFile(tamperedLicBundle.licensePath, 'tampered notice text\n');
  assertDegradesAndStrictThrows(
    { runtimeDir: tamperedLicDir, allowDevFallback: false, verifyChecksums: true },
    /integrity mismatch.*LICENSE/,
  );

  // 6. Missing LICENSE entry in manifest.files
  const noLicEntryDir = join(root, 'no-lic-entry');
  await createBundledFormaDir(noLicEntryDir, {
    manifestOverrides: { files: { forma: sha256('#!/bin/sh\necho forma 0.4.6\n') } },
  });
  assertDegradesAndStrictThrows(
    { runtimeDir: noLicEntryDir, allowDevFallback: false, verifyChecksums: true },
    /LICENSE/,
  );

  // 7. Path escape in executable & manifest.files
  const outsideFile = join(root, 'outside-forma');
  await writeFile(outsideFile, '#!/bin/sh\necho escape\n');
  const escapeExeDir = join(root, 'escape-exe');
  await createBundledFormaDir(escapeExeDir, {
    manifestOverrides: {
      executable: '../../outside-forma',
      files: {
        '../../outside-forma': sha256('#!/bin/sh\necho escape\n'),
        LICENSE: sha256('Forma third-party notice fixture text\n'),
      },
    },
  });
  assertDegradesAndStrictThrows(
    { runtimeDir: escapeExeDir, allowDevFallback: false, verifyChecksums: true },
    /invalid|escapes/,
  );

  const escapeFilesDir = join(root, 'escape-files');
  await createBundledFormaDir(escapeFilesDir, {
    manifestOverrides: {
      files: {
        forma: sha256('#!/bin/sh\necho forma 0.4.6\n'),
        LICENSE: sha256('Forma third-party notice fixture text\n'),
        '../outside-forma': sha256('#!/bin/sh\necho escape\n'),
      },
    },
  });
  assertDegradesAndStrictThrows(
    { runtimeDir: escapeFilesDir, allowDevFallback: false, verifyChecksums: true },
    /invalid|escapes/,
  );

  // 8. Stray forma-mcp binary on disk or declared in manifest
  const strayMcpDir = join(root, 'stray-mcp');
  const strayMcpBundle = await createBundledFormaDir(strayMcpDir);
  await writeFile(join(strayMcpBundle.formaDir, 'forma-mcp'), 'forbidden');
  assertDegradesAndStrictThrows(
    { runtimeDir: strayMcpDir, allowDevFallback: false, verifyChecksums: true },
    /forma-mcp/,
  );

  const declaredMcpDir = join(root, 'declared-mcp');
  await createBundledFormaDir(declaredMcpDir, {
    executableName: 'forma-mcp',
  });
  assertDegradesAndStrictThrows(
    { runtimeDir: declaredMcpDir, allowDevFallback: false, verifyChecksums: true },
    /forma-mcp/,
  );

  // 9. Symlinks inside runtime/forma or symlinked runtime/forma root in packaged mode
  const symlinkInsideDir = join(root, 'symlink-inside');
  const symlinkInsideBundle = await createBundledFormaDir(symlinkInsideDir);
  await symlink(outsideFile, join(symlinkInsideBundle.formaDir, 'sneaky-link'));
  assertDegradesAndStrictThrows(
    { runtimeDir: symlinkInsideDir, allowDevFallback: false, verifyChecksums: true },
    /symbolic link|symlink/i,
  );

  const symlinkExeDir = join(root, 'symlink-exe');
  const symlinkExeBundle = await createBundledFormaDir(symlinkExeDir);
  await rm(symlinkExeBundle.exePath);
  await symlink(outsideFile, symlinkExeBundle.exePath);
  assertDegradesAndStrictThrows(
    { runtimeDir: symlinkExeDir, allowDevFallback: false, verifyChecksums: true },
    /symbolic link|symlink/i,
  );

  const realTargetRuntime = join(root, 'real-runtime');
  const realBundle = await createBundledFormaDir(realTargetRuntime);
  const symlinkRootRuntime = join(root, 'symlink-root-runtime');
  await mkdir(symlinkRootRuntime, { recursive: true });
  await symlink(realBundle.formaDir, join(symlinkRootRuntime, FORMA_RUNTIME_SUBDIR));
  assertDegradesAndStrictThrows(
    { runtimeDir: symlinkRootRuntime, allowDevFallback: false, verifyChecksums: true },
    /symbolic link|symlink/i,
  );

  // 10. Corrupt dev-bundled manifest also degrades cleanly without throwing when strict is false
  const corruptDevRepo = join(root, 'corrupt-dev-repo');
  await createBundledFormaDir(join(corruptDevRepo, '.build', 'runtime'), { writeManifest: false });
  await writeFile(join(corruptDevRepo, '.build', 'runtime', FORMA_RUNTIME_SUBDIR, 'runtime.json'), '{broken');
  const devDegraded = resolveManagedFormaRuntime({
    repoRoot: corruptDevRepo,
    allowDevFallback: true,
    env: {},
  });
  assert.equal(devDegraded.available, false);
  assert.equal(devDegraded.mode, 'unavailable');
  assert.match(devDegraded.hint, /Invalid JSON/);
});

test('resolveManagedFormaRuntime follows 4-tier dev fallback and returns unavailable without throwing when absent', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'phytory-forma-dev-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const repoRoot = join(root, 'repo');
  const buildRuntimeDir = join(repoRoot, '.build', 'runtime');
  const { exePath: builtExe } = await createBundledFormaDir(buildRuntimeDir);

  const envBin = join(root, 'env-bin', 'forma');
  await mkdir(join(root, 'env-bin'), { recursive: true });
  await writeFile(envBin, '#!/bin/sh\necho env-forma\n');
  if (process.platform !== 'win32') await chmod(envBin, 0o755);

  const pathDir = join(root, 'path-bin');
  await mkdir(pathDir, { recursive: true });
  const pathBinName = process.platform === 'win32' ? 'forma.exe' : 'forma';
  const pathBin = join(pathDir, pathBinName);
  await writeFile(pathBin, '#!/bin/sh\necho path-forma\n');
  if (process.platform !== 'win32') await chmod(pathBin, 0o755);

  // Tier 1: .build/runtime/forma/runtime.json wins over PHYTORY_FORMA_BIN and PATH
  const tier1 = resolveManagedFormaRuntime({
    runtimeDir: join(root, 'nonexistent-packaged-runtime'),
    repoRoot,
    allowDevFallback: true,
    env: { PHYTORY_FORMA_BIN: envBin, PATH: pathDir },
  });
  assert.equal(tier1.available, true);
  assert.equal(tier1.mode, 'dev-bundled');
  assert.equal(tier1.executable, builtExe);
  assert.equal(tier1.version, '0.4.6');

  // Tier 1 works cleanly across secondary worktree symlink for .build/runtime/forma
  const secondaryRepo = join(root, 'secondary-worktree');
  await mkdir(join(secondaryRepo, '.build', 'runtime'), { recursive: true });
  await symlink(join(buildRuntimeDir, FORMA_RUNTIME_SUBDIR), join(secondaryRepo, '.build', 'runtime', FORMA_RUNTIME_SUBDIR));
  const tier1Worktree = resolveManagedFormaRuntime({
    repoRoot: secondaryRepo,
    allowDevFallback: true,
    env: {},
  });
  assert.equal(tier1Worktree.available, true);
  assert.equal(tier1Worktree.mode, 'dev-bundled');
  assert.equal(await realpath(tier1Worktree.executable), await realpath(builtExe));

  // Tier 2: PHYTORY_FORMA_BIN wins over PATH when Tier 1 is absent
  const emptyRepo = join(root, 'empty-repo');
  await mkdir(emptyRepo, { recursive: true });
  const tier2 = resolveManagedFormaRuntime({
    repoRoot: emptyRepo,
    allowDevFallback: true,
    env: { PHYTORY_FORMA_BIN: envBin, PATH: pathDir },
  });
  assert.equal(tier2.available, true);
  assert.equal(tier2.mode, 'dev-env');
  assert.equal(tier2.executable, resolve(envBin));
  assert.equal(tier2.runtimeRoot, null);
  assert.equal(tier2.manifest, null);

  // Tier 3: system PATH wins when Tier 1 absent & PHYTORY_FORMA_BIN unset or stale
  const tier3 = resolveManagedFormaRuntime({
    repoRoot: emptyRepo,
    allowDevFallback: true,
    env: { PHYTORY_FORMA_BIN: join(root, 'does-not-exist', 'forma'), PATH: pathDir },
  });
  assert.equal(tier3.available, true);
  assert.equal(tier3.mode, 'system-path');
  assert.equal(tier3.executable, resolve(pathBin));

  // Tier 3 cross-platform win32 PATH resolution ignores .cmd/.bat (Node 22 EINVAL under shell:false) and picks forma.exe
  const winBatchDir = join(root, 'win-batch-path');
  await mkdir(winBatchDir, { recursive: true });
  await writeFile(join(winBatchDir, 'forma.cmd'), '@echo off\r\n');
  await writeFile(join(winBatchDir, 'forma.bat'), '@echo off\r\n');
  const tier3WinBatchOnly = resolveManagedFormaRuntime({
    repoRoot: emptyRepo,
    allowDevFallback: true,
    platform: 'win32',
    env: { PATH: winBatchDir },
  });
  assert.equal(tier3WinBatchOnly.available, false);
  assert.equal(tier3WinBatchOnly.mode, 'unavailable');

  const winPathDir = join(root, 'win-path');
  await mkdir(winPathDir, { recursive: true });
  const winExe = join(winPathDir, 'forma.exe');
  await writeFile(winExe, 'MZ-fake');
  const tier3Win = resolveManagedFormaRuntime({
    repoRoot: emptyRepo,
    allowDevFallback: true,
    platform: 'win32',
    env: { PATH: `${winBatchDir};${winPathDir}` },
  });
  assert.equal(tier3Win.available, true);
  assert.equal(tier3Win.mode, 'system-path');
  assert.equal(tier3Win.executable, resolve(winExe));

  const tier3WhichWinBatch = resolveManagedFormaRuntime({
    repoRoot: emptyRepo,
    allowDevFallback: true,
    platform: 'win32',
    env: {},
    whichFn: () => join(winBatchDir, 'forma.cmd'),
  });
  assert.equal(tier3WhichWinBatch.available, false);
  assert.equal(tier3WhichWinBatch.mode, 'unavailable');

  const tier3Which = resolveManagedFormaRuntime({
    repoRoot: emptyRepo,
    allowDevFallback: true,
    env: {},
    whichFn: (name) => (name === 'forma' || name === 'forma.exe' ? envBin : null),
  });
  assert.equal(tier3Which.available, true);
  assert.equal(tier3Which.mode, 'system-path');
  assert.equal(tier3Which.executable, resolve(envBin));

  // Tier 4: all missing (or non-executable POSIX file on PATH) -> non-throwing unavailable descriptor with build hint
  const nonExecDir = join(root, 'non-exec-path');
  await mkdir(nonExecDir, { recursive: true });
  if (process.platform !== 'win32') {
    await writeFile(join(nonExecDir, 'forma'), '#!/bin/sh\necho not-executable\n');
    await chmod(join(nonExecDir, 'forma'), 0o644);
  }
  const tier4 = resolveManagedFormaRuntime({
    repoRoot: emptyRepo,
    allowDevFallback: true,
    env: { PATH: nonExecDir },
  });
  assert.equal(tier4.available, false);
  assert.equal(tier4.mode, 'unavailable');
  assert.equal(tier4.executable, null);
  assert.equal(tier4.runtimeRoot, null);
  assert.equal(tier4.licensePath, null);
  assert.equal(tier4.manifest, null);
  assert.equal(typeof tier4.hint, 'string');
  assert.ok(tier4.hint.includes(FORMA_ASSEMBLY_HINT), `Expected build hint to mention ${FORMA_ASSEMBLY_HINT}`);
  assert.ok(tier4.hint.includes('PHYTORY_FORMA_BIN'));
});

test('run_forma active task flows through active-tasks-registry into valid quit-inspection IPC message and clears on exit', async (t) => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-forma-ipc-ws-'));
  t.after(() => rm(wsDir, { recursive: true, force: true }));

  const registry = createActiveTasksRegistry();
  let capturedIpcMessage = null;

  const tool = buildFormaTool({
    formaBin: '/virtual/forma',
    workspaceDir: wsDir,
    activeTasksRegistry: registry,
    execFileFn: async () => {
      const snap = registry.snapshot();
      capturedIpcMessage = {
        type: 'quit-inspection',
        requestId: 7,
        activeTasks: snap.tasks.length > 0,
        scheduledTasks: false,
        tasks: snap.tasks,
      };
      return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: '', timedOut: false, signal: null };
    },
  });

  const out = await tool.execute({ subcommand: 'eval', code: 'cube = box(1, 1, 1)\n' });
  assert.equal(out.ok, true);
  assert.ok(capturedIpcMessage, 'expected quit-inspection snapshot while run_forma was in flight');
  assert.equal(capturedIpcMessage.activeTasks, true);
  assert.equal(capturedIpcMessage.tasks.length, 1);
  assert.equal(capturedIpcMessage.tasks[0].kind, 'forma_tool');
  assert.equal(capturedIpcMessage.tasks[0].status, 'running');
  assert.equal(isValidHostToMainMessage(capturedIpcMessage), true);

  // Registry clears cleanly after completion
  assert.deepEqual(registry.snapshot(), { active: false, tasks: [] });
});
