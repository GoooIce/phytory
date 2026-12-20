import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { execFormaSubprocess } from '../workbench/dsh/forma-tool.mjs';
import { REPO_ROOT } from './build_python_runtime.mjs';
import { GLB_MAGIC, PNG_MAGIC } from './smoke_forma_runtime.mjs';
import {
  assertPackagedSkillsIncludeForma,
  verifyPackagedMacAppBrandAndSigning,
  verifyPackagedRunForma,
} from './smoke_packaged_app.mjs';

test('assertPackagedSkillsIncludeForma verifies forma composable research-action catalog entry and staged SKILL.md', (t) => {
  const appDir = mkdtempSync(join(tmpdir(), 'phytory-smoke-skills-'));
  t.after(() => rmSync(appDir, { recursive: true, force: true }));

  const validPayload = {
    catalog: [
      { name: 'ask-phytory', role: 'methodology', invocationPolicy: 'user-only' },
      { name: 'forma', role: 'research-action', invocationPolicy: 'composable' },
    ],
    skills: [],
  };

  // Missing staged .dsh/skills/forma/SKILL.md fails closed
  assert.throws(
    () => assertPackagedSkillsIncludeForma(validPayload, { appDir }),
    /SKILL\.md/i,
  );

  mkdirSync(join(appDir, '.dsh', 'skills', 'forma'), { recursive: true });
  writeFileSync(join(appDir, '.dsh', 'skills', 'forma', 'SKILL.md'), '---\nname: forma\n---\n', 'utf8');

  const formaEntry = assertPackagedSkillsIncludeForma(validPayload, { appDir });
  assert.equal(formaEntry.name, 'forma');
  assert.equal(formaEntry.role, 'research-action');
  assert.equal(formaEntry.invocationPolicy, 'composable');

  // Missing forma from catalog fails closed
  assert.throws(
    () => assertPackagedSkillsIncludeForma({ catalog: [{ name: 'ask-phytory' }] }, { appDir }),
    /forma/i,
  );

  // Wrong policy fails closed
  assert.throws(
    () => assertPackagedSkillsIncludeForma({
      catalog: [{ name: 'forma', role: 'research-action', invocationPolicy: 'user-only' }],
    }, { appDir }),
    /composable/i,
  );
});

test('verifyPackagedRunForma exercises packaged forma-tool.mjs with configured binary and validates GLB + PNG outputs', async (t) => {
  const workDir = mkdtempSync(join(tmpdir(), 'phytory-smoke-run-forma-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));

  const jsHelper = join(workDir, 'fake-forma.mjs');
  const stubBody = [
    ...(process.platform === 'win32' ? [] : [`#!${process.execPath}`]),
    `import { writeFileSync } from 'node:fs';`,
    `const args = process.argv.slice(2);`,
    `const outIdx = args.indexOf('--out');`,
    `const renderIdx = args.indexOf('--render');`,
    `const glb = Buffer.alloc(24, 0);`,
    `Buffer.from(${JSON.stringify(GLB_MAGIC.toString('ascii'))}, 'ascii').copy(glb, 0);`,
    `glb.writeUInt32LE(2, 4);`,
    `glb.writeUInt32LE(24, 8);`,
    `const png = Buffer.concat([Buffer.from(${JSON.stringify([...PNG_MAGIC])}), Buffer.alloc(8, 0)]);`,
    `writeFileSync(args[outIdx + 1], glb);`,
    `writeFileSync(args[renderIdx + 1], png);`,
    `process.stdout.write(JSON.stringify({ ok: true, parts: ['cube'] }));`,
  ].join('\n');
  writeFileSync(jsHelper, `${stubBody}\n`, 'utf8');
  if (process.platform !== 'win32') {
    chmodSync(jsHelper, 0o755);
  }

  // On Windows, never spawn `.cmd`/shebang scripts with shell:false; inject execFileFn invoking process.execPath.
  const formaBin = process.platform === 'win32' ? join(workDir, 'forma.exe') : jsHelper;
  const res = await verifyPackagedRunForma({
    appDir: REPO_ROOT,
    formaBin,
    tempDir: workDir,
    ...(process.platform === 'win32'
      ? { execFileFn: (_bin, argv, opts) => execFormaSubprocess(process.execPath, [jsHelper, ...argv], opts) }
      : {}),
  });

  assert.equal(res.ok, true);
  assert.deepEqual(res.exportedPaths, ['out/cube.glb', 'out/cube.png']);
  assert.ok(res.glbBytes >= 12);
  assert.ok(res.pngBytes >= 8);
});

test('smoke_packaged_app.mjs wires Forma read-only smoke, DesktopEngineSession checksums/runtime, skills check, and run_forma', () => {
  const src = readFileSync(join(REPO_ROOT, 'scripts', 'smoke_packaged_app.mjs'), 'utf8');
  assert.match(src, /runFormaRuntimeSmoke\(\{[\s\S]*restoreWritable:\s*true/);
  assert.match(src, /createDesktopEngineSession\(\{[\s\S]*isPackaged:\s*true[\s\S]*verifyFormaChecksums:\s*true/);
  assert.match(src, /engine\.getFormaRuntime\(\)/);
  assert.match(src, /assertPackagedSkillsIncludeForma\(/);
  assert.match(src, /verifyPackagedRunForma\(/);
  assert.match(src, /verifyPackagedMacAppBrandAndSigning\(/);
  assert.doesNotMatch(src, /\/thoughtdag\/api\/cua\/status/);

  const engineSrc = readFileSync(
    join(REPO_ROOT, 'apps', 'desktop', 'src', 'desktop-engine-session.mjs'),
    'utf8',
  );
  assert.match(engineSrc, /resolveFormaRuntimeFn\s*=\s*resolveManagedFormaRuntime/);
  assert.match(engineSrc, /generateRuntimeConfigFn\(\{[\s\S]*formaRuntime/);
  assert.match(engineSrc, /makeHostSupervisor\(\{[\s\S]*formaBin:\s*formaRuntime\?\.executable \|\| null/);
});

test('verifyPackagedMacAppBrandAndSigning enforces Phytory bundle branding and codesign Identifier === CFBundleIdentifier parity', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'phytory-smoke-brand-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const appPath = join(root, 'Phytory.app');
  const cuaApp = join(
    appPath,
    'Contents',
    'Resources',
    'dsh',
    'node_modules',
    '@deepseek-ai',
    'dsh-cua-macos',
    'native',
    'bin',
    'darwin-arm64',
    'a'.repeat(64),
    'Phytory Computer Use.app',
  );
  mkdirSync(join(appPath, 'Contents'), { recursive: true });
  mkdirSync(join(cuaApp, 'Contents'), { recursive: true });

  writeFileSync(
    join(appPath, 'Contents', 'Info.plist'),
    '<plist><dict><key>CFBundleIdentifier</key><string>org.phytory.desktop</string><key>CFBundleName</key><string>Phytory</string></dict></plist>',
    'utf8',
  );
  writeFileSync(
    join(cuaApp, 'Contents', 'Info.plist'),
    '<plist><dict><key>CFBundleIdentifier</key><string>org.phytory.computer-use</string><key>CFBundleName</key><string>Phytory Computer Use</string><key>CFBundleDisplayName</key><string>Phytory Computer Use</string></dict></plist>',
    'utf8',
  );

  const matchingExec = (_cmd, args) => {
    const target = args.at(-1);
    if (target === appPath) return 'Identifier=org.phytory.desktop\n';
    if (target === cuaApp) return 'Identifier=org.phytory.computer-use\n';
    return '';
  };

  const okRes = verifyPackagedMacAppBrandAndSigning(appPath, { execFileSyncFn: matchingExec });
  assert.equal(okRes.verifiedCuaHelper, true);
  assert.equal(okRes.checkedBundles.length, 2);

  // Mismatched codesign Identifier fails closed
  assert.throws(
    () => verifyPackagedMacAppBrandAndSigning(appPath, {
      execFileSyncFn: (_cmd, args) => (
        args.at(-1) === appPath
          ? 'Identifier=org.phytory.desktop\n'
          : 'Identifier=org.phytory.runtime.bundle.stale\n'
      ),
    }),
    /Identifier mismatch/i,
  );

  // Upstream brand leak in nested .app Info.plist fails closed
  writeFileSync(
    join(cuaApp, 'Contents', 'Info.plist'),
    '<plist><dict><key>CFBundleIdentifier</key><string>com.deepseek.harness.computer-use</string><key>CFBundleName</key><string>DSH Computer Use</string></dict></plist>',
    'utf8',
  );
  assert.throws(
    () => verifyPackagedMacAppBrandAndSigning(appPath, { execFileSyncFn: matchingExec }),
    /Upstream brand leaked/i,
  );
});
