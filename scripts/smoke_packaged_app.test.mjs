import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { REPO_ROOT } from './build_python_runtime.mjs';
import { GLB_MAGIC, PNG_MAGIC } from './smoke_forma_runtime.mjs';
import {
  assertPackagedSkillsIncludeForma,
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

  const fakeForma = join(workDir, process.platform === 'win32' ? 'fake-forma.cmd' : 'fake-forma');
  if (process.platform === 'win32') {
    const jsHelper = join(workDir, 'fake-forma.mjs');
    writeFileSync(
      jsHelper,
      `import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const renderIdx = args.indexOf('--render');
const glb = Buffer.alloc(24, 0);
Buffer.from('glTF', 'ascii').copy(glb, 0);
glb.writeUInt32LE(2, 4);
glb.writeUInt32LE(24, 8);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8, 0)]);
writeFileSync(args[outIdx + 1], glb);
writeFileSync(args[renderIdx + 1], png);
process.stdout.write(JSON.stringify({ ok: true, parts: ['cube'] }));
`,
      'utf8',
    );
    writeFileSync(fakeForma, `@echo off\r\n"${process.execPath}" "${jsHelper}" %*\r\n`, 'utf8');
  } else {
    writeFileSync(
      fakeForma,
      `#!${process.execPath}
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const renderIdx = args.indexOf('--render');
const glb = Buffer.alloc(24, 0);
Buffer.from(${JSON.stringify(GLB_MAGIC.toString('ascii'))}, 'ascii').copy(glb, 0);
glb.writeUInt32LE(2, 4);
glb.writeUInt32LE(24, 8);
const png = Buffer.concat([Buffer.from(${JSON.stringify([...PNG_MAGIC])}), Buffer.alloc(8, 0)]);
writeFileSync(args[outIdx + 1], glb);
writeFileSync(args[renderIdx + 1], png);
process.stdout.write(JSON.stringify({ ok: true, parts: ['cube'] }));
`,
      'utf8',
    );
    chmodSync(fakeForma, 0o755);
  }

  const res = await verifyPackagedRunForma({
    appDir: REPO_ROOT,
    formaBin: fakeForma,
    tempDir: workDir,
  });

  assert.equal(res.ok, true);
  assert.deepEqual(res.exportedPaths, ['out/cube.glb', 'out/cube.png']);
  assert.ok(res.glbBytes >= 12);
  assert.ok(res.pngBytes >= 8);
});

test('smoke_packaged_app.mjs wires Forma read-only smoke, fail-closed resolver, runtime overlay, and DesktopHostSupervisor', () => {
  const src = readFileSync(join(REPO_ROOT, 'scripts', 'smoke_packaged_app.mjs'), 'utf8');
  assert.match(src, /runFormaRuntimeSmoke\(\{[\s\S]*restoreWritable:\s*false/);
  assert.match(src, /resolveManagedFormaRuntime\(\{[\s\S]*allowDevFallback:\s*false[\s\S]*verifyChecksums:\s*true/);
  assert.match(src, /generateDesktopRuntimeConfig\(\{[\s\S]*formaRuntime/);
  assert.match(src, /new DesktopHostSupervisor\(\{[\s\S]*formaBin:\s*formaRuntime\.executable/);
  assert.match(src, /assertPackagedSkillsIncludeForma\(/);
  assert.match(src, /verifyPackagedRunForma\(/);
});
